// Ridgeline: a loudness limiter. The sound is turned up, and two stages hold it under the ceiling:
// a quick one that looks ahead and catches each peak, and a slow one that settles in during long loud
// passages. It can work at 4 to 32 times the sample rate, hold the peaks between samples, link the two
// sides by separate amounts for each stage, and dither the result. No page code.
//
// A stream is late by `latency(p, sr)` samples; `apply` takes that off.
// Run directly with node it renders files for vsthost/ridgeline_measure.py (see the end).
(function ridgelineModule(root) {
  'use strict';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const db = (v) => 10 ** (v / 20);

  // What makes the styles differ.
  //   fast: recovery of the quick stage, ms.  slow: how much the slow stage takes, 0 to 1.
  //   atk, rel: multipliers on Attack and Release.  knee: soft knee, dB.
  //   lift: dB added to the start of each hit before limiting.  clip: dB of each peak left to clipping.
  //   passes: 1 turns down in a straight line, 2 in an S shape.
  const S = (name, about, fast, slow, atk, rel, knee, lift, clip, passes) =>
    ({ name, about, tune: { fast, slow, atk, rel, knee, lift, clip, passes } });
  const STYLES = {
    clear: S('Clear', 'Stays close to what went in', 60, 0.8, 1, 1, 1, 0, 0, 2),
    swell: S('Swell', 'Audibly breathes with the beat', 120, 1, 0.3, 0.8, 0, 0, 0, 1),
    snap: S('Snap', 'Sharpens hits before holding them', 40, 0.8, 1, 1, 1, 3, 0, 2),
    even: S('Even', 'Middle of the road', 50, 0.6, 1, 1, 2, 0, 0, 2),
    grit: S('Grit', 'Lets the tips clip for more loudness', 30, 0.5, 1, 0.7, 0, 0, 2, 1),
    tight: S('Tight', 'Loud and clean with little look-ahead', 25, 0.9, 0.6, 1, 2, 0, 0.3, 2),
    bind: S('Bind', 'Holds a drum group together', 180, 1, 0.15, 1.5, 6, 0, 0, 1),
    hush: S('Hush', 'Slow and careful, for bare instruments', 200, 1, 2, 2, 3, 0, 0, 2),
  };
  const FACTORS = [1, 4, 8, 16, 32];
  const DITHER = [0, 24, 22, 20, 18, 16];
  const RANGES = {
    gain: [0, 30], ceiling: [-30, 0], lookahead: [0, 5], attack: [1, 1000], release: [10, 2000],
    linkTransient: [0, 1], linkRelease: [0, 1],
  };

  const fresh = () => ({
    style: 'clear', gain: 0, ceiling: -0.3, lookahead: 1, attack: 80, release: 300,
    linkTransient: 0.75, linkRelease: 1, truePeak: true, oversampling: 1,
    ceilingMode: 'limit', // 'scale': limit at full scale, then turn the whole down to the ceiling
    unity: false, delta: false, dcFilter: false, dither: 0, shaping: false, tune: null,
  });

  function settingsOf(p = {}) {
    const out = { ...fresh(), ...p };
    const base = fresh();
    for (const [key, [lo, hi]] of Object.entries(RANGES)) out[key] = Number.isFinite(+out[key]) ? clamp(+out[key], lo, hi) : base[key];
    if (!STYLES[out.style]) out.style = base.style;
    if (!FACTORS.includes(out.oversampling)) out.oversampling = 1;
    if (!DITHER.includes(out.dither)) out.dither = 0;
    out.tune = { ...STYLES[out.style].tune, ...(p.tune || {}) };
    return out;
  }

  const TAPS = 32; // of the resampling filter, per step of the slow rate
  const TP_HALF = 16, TP_PHASES = 8;
  const lookOf = (p, sr) => Math.round((p.lookahead / 1000) * sr);
  const guardOn = (p) => p.truePeak || p.oversampling > 1;
  const guardLook = (sr) => Math.round(0.0015 * sr) + 1;
  function latency(params, sr) {
    const p = settingsOf(params);
    return (p.oversampling > 1 ? TAPS : 0) + lookOf(p, sr) + (guardOn(p) ? guardLook(sr) - 1 : 0) + (p.truePeak ? TP_HALF : 0);
  }

  // ------------------------------------------------------------------ pieces

  const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
  const windowAt = (t) => 0.42 + 0.5 * Math.cos(Math.PI * t) + 0.08 * Math.cos(2 * Math.PI * t); // t from -1 to 1

  // The low-pass used going up and coming down: linear phase, late by 16 slow samples each way.
  function kernel(factor) {
    const n = TAPS * factor + 1, h = new Float64Array(n), mid = (n - 1) / 2;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += h[i] = sinc(((i - mid) / factor) * 0.93) * windowAt((i - mid) / (mid + 1));
    for (let i = 0; i < n; i++) h[i] /= sum;
    return h;
  }

  // One slow sample in, `factor` fast ones into `out`.
  function upsampler(factor, h) {
    const kept = new Float64Array(TAPS + 1), size = TAPS + 1;
    let at = 0;
    return (v, out) => {
      at = (at + 1) % size;
      kept[at] = v;
      for (let ph = 0; ph < factor; ph++) {
        let sum = 0;
        for (let k = 0, j = at, i = ph; i < h.length; k++, i += factor) {
          sum += h[i] * kept[j];
          j = j === 0 ? size - 1 : j - 1;
        }
        out[ph] = sum * factor;
      }
    };
  }

  // Takes fast samples; `read` gives the filtered value at the last one pushed.
  function downsampler(h) {
    let size = 1;
    while (size < h.length) size *= 2;
    const kept = new Float64Array(size), mask = size - 1;
    let at = 0;
    return {
      push(v) { at = (at + 1) & mask; kept[at] = v; },
      read() {
        let sum = 0;
        for (let i = 0; i < h.length; i++) sum += h[i] * kept[(at - i) & mask];
        return sum;
      },
    };
  }

  function delayLine(length) {
    if (!length) return (v) => v;
    const kept = new Float64Array(length);
    let at = 0;
    return (v) => { const out = kept[at]; kept[at] = v; at = (at + 1) % length; return out; };
  }

  // The smallest of the last `width` values.
  function lowest(width) {
    const values = new Float64Array(width), held = new Float64Array(width + 1), size = width + 1;
    let n = 0, first = 0, count = 0;
    return (v) => {
      values[n % width] = v;
      while (count && values[held[(first + count - 1) % size] % width] >= v) count--;
      held[(first + count) % size] = n;
      count++;
      if (held[first] <= n - width) { first = (first + 1) % size; count--; }
      n++;
      return values[held[first] % width];
    };
  }

  // The mean of the last `width` values, which start out at 1. Summed afresh now and then against drift.
  function mean(width) {
    if (width <= 1) return (v) => v;
    const kept = new Float64Array(width).fill(1);
    let at = 0, sum = width;
    return (v) => {
      sum += v - kept[at];
      kept[at] = v;
      if (++at === width) { at = 0; sum = 0; for (let i = 0; i < width; i++) sum += kept[i]; }
      return sum / width;
    };
  }

  // Gain that starts down `width - 1` samples before it is needed and is never above what is needed
  // by the sample that went in that long ago. `recover` is the per-sample coefficient going back up.
  function rider(width, recover, passes) {
    const low = lowest(width);
    const a = passes > 1 ? Math.ceil((width + 1) / 2) : width, b = passes > 1 ? width + 1 - a : 1;
    const one = mean(a), two = mean(b);
    let held = 1;
    return (need) => {
      const least = low(need);
      held = least < held ? least : least + (held - least) * recover;
      return two(one(held));
    };
  }

  // Reduction in dB wanted for a sample of size `v` under a ceiling `c`; never less than the hard need.
  function reductionOf(v, c, knee, kneeFrom) {
    if (v <= kneeFrom) return 0;
    const over = 20 * Math.log10(v / c);
    if (knee <= 0 || over >= knee / 2) return Math.max(0, over);
    return (over + knee / 2) ** 2 / (2 * knee);
  }

  const TP_TAPS = Array.from({ length: TP_PHASES - 1 }, (_, k) => Float64Array.from({ length: 2 * TP_HALF }, (__, i) => {
    const x = i - (TP_HALF - 1) - (k + 1) / TP_PHASES;
    return sinc(x) * windowAt(x / (TP_HALF + 1));
  }));

  // ------------------------------------------------------------------ stream

  // Everything whose shape depends on the settings; made again when one of those changes.
  function build(sr, p) {
    const F = p.oversampling, rate = sr * F, t = p.tune;
    const look = lookOf(p, sr) * F, width = look + 1;
    const h = F > 1 ? kernel(F) : null;
    const coef = (ms, at = rate) => Math.exp(-1000 / (Math.max(0.01, ms) * at));
    const side = () => ({
      up: h && upsampler(F, h), keyUp: h && upsampler(F, h), down: h && downsampler(h), dryDown: h && downsampler(h),
      in: new Float64Array(F), key: new Float64Array(F),
      wet: delayLine(look), dry: delayLine(look),
      ride: rider(width, coef(t.fast), t.passes), ahead: lowest(width), slow: 0,
      quick: 0, usual: 0, dcIn: 0, dcOut: 0,
    });
    const gw = guardOn(p) ? guardLook(sr) : 1;
    return {
      F, coef, sides: [side(), side()],
      guard: guardOn(p) ? rider(gw, coef(60, sr), 2) : null,
      guarded: [0, 1].map(() => ({
        recent: new Float64Array(2 * TP_HALF), line: delayLine((p.truePeak ? TP_HALF : 0) + gw - 1),
        dry: delayLine((p.truePeak ? TP_HALF : 0) + gw - 1),
      })),
      n: 0, seed: 22222, error: [0, 0],
    };
  }

  function stream(sr) {
    let state = null, shape = '', reduction = 0;
    const x = new Float64Array(2), y = new Float64Array(2), dry = new Float64Array(2);
    const need = new Float64Array(2), peaks = new Float64Array(2);

    // In: `inL`, `inR` (and optionally `keyL`, `keyR` to listen to instead). Out: `made`, two channels.
    function process(params, inL, inR, made, keyL, keyR) {
      const p = settingsOf(params);
      const t = p.tune;
      const next = [p.oversampling, lookOf(p, sr), p.truePeak, t.fast, t.passes].join();
      if (next !== shape) { state = build(sr, p); shape = next; }
      const { F, coef, sides, guard, guarded } = state;
      const drive = db(p.gain), ceil = db(p.ceiling);
      const c = p.ceilingMode === 'scale' ? 1 : ceil;
      const after = (p.ceilingMode === 'scale' ? ceil : 1) / (p.unity ? drive : 1);
      const atk = 1 - coef(p.attack * t.atk), rel = coef(p.release * t.rel);
      const kneeFrom = c * db(-t.knee / 2);
      const clipped = t.clip > 0;
      const liftUp = 1 - coef(0.3), liftDown = coef(30), usualUp = 1 - coef(25), usualDown = 1 - coef(150);
      const dc = Math.exp((-2 * Math.PI * 5) / sr);
      const inputs = [inL, inR], keys = keyL ? [keyL, keyR || keyL] : null;
      let most = 0;

      for (let i = 0; i < inL.length; i++) {
        for (let k = 0; k < 2; k++) {
          const s = sides[k];
          let v = inputs[k][i];
          if (p.dcFilter) { s.dcOut = v - s.dcIn + dc * s.dcOut; s.dcIn = v; v = s.dcOut; }
          v *= drive;
          if (F > 1) {
            s.up(v, s.in);
            if (keys) s.keyUp(keys[k][i] * drive, s.key);
          } else {
            s.in[0] = v;
            if (keys) s.key[0] = keys[k][i] * drive;
          }
        }
        for (let ph = 0; ph < F; ph++) {
          for (let k = 0; k < 2; k++) {
            const s = sides[k];
            let v = s.in[ph], heard = keys ? s.key[ph] : v;
            if (t.lift > 0) {
              const size = Math.abs(heard);
              s.quick = size > s.quick ? s.quick + (size - s.quick) * liftUp : s.quick * liftDown;
              s.usual += (s.quick - s.usual) * (s.quick > s.usual ? usualUp : usualDown);
              const rise = s.quick > 1e-4 ? clamp(s.quick / (s.usual + 1e-4) - 1, 0, 1) : 0;
              const g = 1 + (db(t.lift) - 1) * rise;
              v *= g;
              heard *= g;
            }
            x[k] = v;
            need[k] = reductionOf(Math.abs(heard), c, t.knee, kneeFrom);
          }
          const both = Math.max(need[0], need[1]);
          for (let k = 0; k < 2; k++) {
            const s = sides[k];
            const quick = need[k] + p.linkTransient * (both - need[k]) - t.clip;
            const long = need[k] + p.linkRelease * (both - need[k]);
            const want = -s.ahead(-long); // the most wanted within the look-ahead
            s.slow = want > s.slow ? s.slow + (want - s.slow) * atk : want + (s.slow - want) * rel;
            let g = s.ride(quick > 0 ? db(-quick) : 1);
            const held = s.slow * t.slow;
            if (held > 1e-6) g = Math.min(g, db(-held));
            const late = s.wet(x[k]);
            let out = late * g;
            // Only clipping styles (and rounding) ever reach this; with keys the detector heard something else.
            if (!keys || clipped) out = clamp(out, -c, c);
            const was = s.dry(x[k]);
            if (Math.abs(was) > 1e-9) most = Math.max(most, -20 * Math.log10(Math.max(1e-9, Math.abs(out / was))));
            if (F > 1) {
              s.down.push(out);
              s.dryDown.push(was);
              if (ph === 0) { y[k] = s.down.read(); dry[k] = s.dryDown.read(); }
            } else { y[k] = out; dry[k] = was; }
          }
        }

        // The last stage, at the normal rate: what resampling overshot, and peaks between samples.
        if (guard) {
          const n = state.n;
          let peak = 0;
          for (let k = 0; k < 2; k++) {
            const q = guarded[k];
            if (p.truePeak) {
              const size = 2 * TP_HALF, recent = q.recent, oldest = (n + 1) % size;
              recent[n % size] = y[k];
              // The sample TP_HALF back, and the wave on both sides of it.
              let top = Math.abs(recent[(oldest + TP_HALF - 1) % size]);
              for (let f = 0; f < TP_PHASES - 1; f++) {
                const taps = TP_TAPS[f];
                let v = 0;
                for (let j = 0, at = oldest; j < size; j++) { v += recent[at] * taps[j]; at = at === size - 1 ? 0 : at + 1; }
                top = Math.max(top, Math.abs(v));
              }
              // The stretch before this sample was measured last time round; keep the larger.
              peak = Math.max(peak, top, peaks[k]);
              peaks[k] = top;
            } else peak = Math.max(peak, Math.abs(y[k]));
          }
          const limit = p.truePeak ? c * 0.992 : c;
          const g = guard(peak > limit ? limit / peak : 1);
          for (let k = 0; k < 2; k++) {
            const q = guarded[k];
            y[k] = clamp(q.line(y[k]) * g, -c, c);
            dry[k] = q.dry(dry[k]);
          }
          state.n = (n + 1) % (1 << 24);
        }

        for (let k = 0; k < 2; k++) {
          let v = p.delta ? (dry[k] - y[k]) / (p.unity ? drive : 1) : y[k] * after;
          if (p.dither) {
            const step = 2 ** (1 - p.dither);
            const random = () => (state.seed = (state.seed * 48271) % 2147483647) / 2147483647;
            const want = v - (p.shaping ? state.error[k] : 0);
            v = Math.round(want / step + random() - random()) * step;
            state.error[k] = v - want;
          }
          made[k][i] = v;
        }
      }
      reduction = most;
    }

    // `reduction`: the most that the last block was turned down, in dB.
    return { process, reduction: () => reduction };
  }

  // A whole recording (one or two channels) through it, in time with what went in.
  // `key`: another recording for the limiter to listen to instead.
  function apply(track, sr, params, key) {
    const l = track[0], r = track[1] || l, total = l.length, late = latency(params, sr), s = stream(sr);
    const out = [new Float32Array(total), new Float32Array(total)], PIECE = 4096;
    const a = new Float32Array(PIECE), b = new Float32Array(PIECE), made = [new Float32Array(PIECE), new Float32Array(PIECE)];
    const ka = key && new Float32Array(PIECE), kb = key && new Float32Array(PIECE);
    const piece = (into, from, done) => { into.fill(0); if (done < from.length) into.set(from.subarray(done, done + PIECE)); };
    for (let done = 0; done < total + late; done += PIECE) {
      piece(a, l, done);
      piece(b, r, done);
      if (key) { piece(ka, key[0], done); piece(kb, key[1] || key[0], done); }
      s.process(params, a, b, made, ka, kb);
      for (let c = 0; c < 2; c++) {
        const from = Math.max(0, late - done), to = Math.min(PIECE, late + total - done);
        if (to > from) out[c].set(made[c].subarray(from, to), done + from - late);
      }
    }
    return out.slice(0, track.length);
  }

  const api = { STYLES, FACTORS, DITHER, RANGES, fresh, settingsOf, latency, stream, apply };
  api.source = String(ridgelineModule); // for the audio thread and the workers
  if (typeof module !== 'undefined') module.exports = api;
  else root.Ridgeline = api;

  // node ridgeline.js jobs.json
  // jobs.json: [{ in, out, sr, channels, params }], the audio as raw float32, one channel after another.
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    const fs = require('fs');
    for (const job of JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))) {
      const bytes = fs.readFileSync(job.in);
      const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
      const frames = all.length / job.channels;
      const track = Array.from({ length: job.channels }, (_, c) => all.subarray(c * frames, (c + 1) * frames));
      const made = apply(track, job.sr, job.params);
      fs.writeFileSync(job.out, Buffer.concat(made.map((ch) => Buffer.from(ch.buffer, ch.byteOffset, ch.byteLength))));
    }
  }
})(this);
