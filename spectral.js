// Spectral instrument: a recording is analysed into short spectra, then played back from them at any
// pitch, from any point, at any rate of moving through it (0 freezes it). No page code here.
//
// The engine is a phase vocoder with the phases locked around each spectral peak. It first builds the
// sound at the wanted speed and at its original pitch, then resamples that to the wanted pitch, so
// pitch and time are independent. Hits are copied over sample for sample, so they stay sharp.
(function spectralModule(root) {
  'use strict';

  const DSP = root.DSP || require('./dsp.js');
  const TAU = Math.PI * 2;
  const PAD = 4; // frames centred before the first sample, so the very start rebuilds exactly
  const wrap = (a) => a - TAU * Math.round(a / TAU);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const windows = new Map();
  function hann(n) {
    if (!windows.has(n)) windows.set(n, Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / n)));
    return windows.get(n);
  }

  // ------------------------------------------------------------------ analysis

  // The note of a pitched sound (a fraction of a semitone included), or null. Several loud stretches
  // are measured by how well each repeats itself (the YIN method), and they have to agree.
  function findPitch(data, sr) {
    const span = 2048, maxLag = Math.ceil(sr / 30), minLag = Math.floor(sr / 2000);
    const need = span + maxLag;
    const starts = [];
    for (let s = 0; s === 0 || s + need <= data.length; s += span) {
      let e = 0;
      for (let i = s; i < s + span && i < data.length; i++) e += data[i] * data[i];
      starts.push({ s, e });
    }
    const loudest = Math.max(...starts.map((x) => x.e));
    if (!(loudest > 1e-9)) return null;
    const picked = starts.filter((x) => x.e > loudest * 0.05).sort((a, b) => b.e - a.e).slice(0, 12);
    const notes = [];
    const d = new Float64Array(maxLag + 1);
    for (const { s } of picked) {
      let sum = 0, found = 0;
      d[0] = 1;
      for (let lag = 1; lag <= maxLag; lag++) {
        let diff = 0;
        for (let i = s; i < s + span; i++) {
          const v = (data[i] || 0) - (data[i + lag] || 0);
          diff += v * v;
        }
        sum += diff;
        d[lag] = sum ? (diff * lag) / sum : 1;
        // Stop at the bottom of the first clear dip.
        if (lag > minLag + 1 && d[lag - 1] < 0.15 && d[lag] >= d[lag - 1]) { found = lag - 1; break; }
      }
      if (!found) continue;
      const a = d[found - 1], b = d[found], c = d[found + 1], curve = a - 2 * b + c;
      const lag = found + (curve > 0 ? clamp((0.5 * (a - c)) / curve, -0.5, 0.5) : 0);
      notes.push(69 + 12 * Math.log2(sr / lag / 440));
    }
    if (!notes.length || notes.length < picked.length * 0.5) return null;
    notes.sort((a, b) => a - b);
    const middle = notes[notes.length >> 1];
    return notes.filter((n) => Math.abs(n - middle) < 0.7).length >= notes.length * 0.6 ? middle : null;
  }

  function analyse(data, sr) {
    const size = sr > 64000 ? 4096 : 2048, hop = size / 8, half = size / 2, bins = half + 1;
    const length = data.length, frames = Math.ceil(length / hop) + 2 * PAD + 1;
    const mag = new Float32Array(frames * bins), phase = new Float32Array(frames * bins), freq = new Float32Array(frames * bins);
    const levels = new Float32Array(frames);
    const w = hann(size), re = new Float64Array(size), im = new Float64Array(size);
    for (let f = 0; f < frames; f++) {
      const start = (f - PAD) * hop - half;
      let energy = 0;
      for (let i = 0; i < size; i++) {
        const v = data[start + i] || 0;
        re[i] = v * w[i];
        im[i] = 0;
        energy += re[i] * re[i];
      }
      levels[f] = Math.sqrt(energy / (size * 0.375));
      fft(re, im);
      for (let k = 0; k < bins; k++) {
        mag[f * bins + k] = Math.hypot(re[k], im[k]);
        phase[f * bins + k] = Math.atan2(im[k], re[k]);
      }
    }
    // How fast each bin's phase is really turning (radians per sample), from one frame to the next.
    for (let f = 0; f < frames; f++) {
      const a = Math.min(f, frames - 2) * bins;
      for (let k = 0; k < bins; k++) {
        const usual = (TAU * k) / size;
        freq[f * bins + k] = usual + wrap(phase[a + bins + k] - phase[a + k] - usual * hop) / hop;
      }
    }
    const exact = findPitch(data, sr);
    const onsets = DSP.detectOnsets(data, sr, { sensitivity: 0.5, minGapMs: 60 });
    return {
      frames, hop, size, bins, pad: PAD, sr, length, duration: length / sr,
      root: exact === null ? 60 : Math.round(exact), pitched: exact !== null, exactRoot: exact === null ? 60 : exact,
      onsets, mag, phase, freq, levels,
    };
  }

  const fft = (re, im, inverse) => DSP.fft(re, im, inverse);

  // Running totals of power per bin, so any stretch of frames can be averaged at once.
  const totals = new WeakMap();
  function powerTotals(model) {
    let t = totals.get(model.mag);
    if (!t) {
      const { frames, bins, mag } = model;
      t = new Float64Array((frames + 1) * bins);
      for (let i = 0; i < frames * bins; i++) t[i + bins] = t[i] + mag[i] * mag[i];
      totals.set(model.mag, t);
    }
    return t;
  }

  // ----------------------------------------------------------------- synthesis

  // Where in the source each output frame reads from, and whether it can be copied exactly.
  // `rate` is source samples per built sample.
  function timeMap(model, start, rate, loop, blur) {
    const { length, size, hop, onsets } = model, half = size / 2, step = size / 4;
    const span = length - start;
    const frozen = Math.abs(rate) < 0.1;
    const lockReach = half + step;
    const locking = !blur && rate > 0.05 && Math.abs(rate - 1) > 1e-9;
    return (n) => {
      let moved = rate * n;
      // Before the loop's start is only the lead-in of the first frames, which isn't wrapped.
      if (loop && span > hop && !(rate >= 0 && moved < 0)) moved = ((moved % span) + span) % span;
      let s = start + moved;
      if (frozen) return { s: length > size ? clamp(s, half, length - half) : length / 2, exact: false };
      if (locking) {
        let near = null, away = Infinity;
        for (const o of onsets) {
          const d = Math.abs(s - o) / rate;
          if (d < away) { away = d; near = o; }
        }
        if (near !== null) {
          // Built time at which this hit falls; the frames around it read straight through it, moved
          // by a whole number of analysis hops.
          const at = n + (near - s) / rate;
          if (away <= lockReach) return { s: n + Math.round((near - at) / hop) * hop, exact: true };
          // Slowed down: keep the window clear of the hit, so it isn't heard twice.
          if (rate < 1 && Math.abs(s - near) < half) s = near + (s > near ? half : -half);
        }
      }
      return { s, exact: false };
    };
  }

  // The sound at its own pitch, moving through the source at `rate`: `count` samples, made a frame at
  // a time as far as they are asked for. upTo(k) finishes the first k of `out`. `join` begins with the
  // frames that reach sample `join`, taking their phases from the source rather than working through
  // all those before (for a sound changed while it plays).
  function builder(model, count, { start, rate, loop, blur, tilt, ratio }) {
    const { size, hop, bins, frames, mag, phase, freq, sr } = model;
    const half = size / 2, step = size / 4;
    const out = new Float32Array(count);
    const w = hann(size), re = new Float64Array(size), im = new Float64Array(size);
    const now = new Float64Array(bins), turned = new Float64Array(bins);
    const peaks = new Int32Array(bins);

    let bright = null;
    if (tilt) {
      bright = Float64Array.from({ length: bins },
        (_, k) => 10 ** ((tilt * Math.log2(Math.max(20, ((k * sr) / size) * ratio) / 1000)) / 20));
    }
    // Slow or frozen: noise gets fresh random phases (a repeated frame would buzz), and its spectrum
    // is averaged over a few frames so it holds steady.
    const loose = clamp((0.5 - Math.abs(rate)) / 0.4, 0, 1);
    const spread = Math.round((blur * 0.25 * sr) / hop) + Math.round(4 * loose);
    const total = spread ? powerTotals(model) : null;
    let seed = 20261;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;

    const read = timeMap(model, start, rate, loop, blur);
    let fresh = true, last = 0;
    const end = Math.ceil((count + half) / step);
    let m = -1;
    function frame(m) {
      const n = m * step;
      const { s, exact } = read(n);
      const p = s / hop + PAD;
      if (p < 0 || p > frames - 1) { fresh = true; return; }
      const near = Math.round(p), f0 = Math.floor(p), f1 = Math.min(frames - 1, f0 + 1), mix = p - f0;
      const straight = !spread && (exact
        || (Math.abs(rate - 1) < 1e-9 && Math.abs(p - near) < 1e-6 && (fresh || Math.abs(s - last - step) < 1e-3)));
      last = s;
      const at = near * bins;

      if (spread) {
        const lo = clamp(near - spread, 0, frames - 1), hi = clamp(near + spread, 0, frames - 1) + 1;
        for (let k = 0; k < bins; k++) now[k] = Math.sqrt(Math.max(0, total[hi * bins + k] - total[lo * bins + k]) / (hi - lo));
      } else if (straight) {
        for (let k = 0; k < bins; k++) now[k] = mag[at + k];
      } else {
        for (let k = 0; k < bins; k++) now[k] = mag[f0 * bins + k] * (1 - mix) + mag[f1 * bins + k] * mix;
      }

      if (straight || fresh) {
        for (let k = 0; k < bins; k++) turned[k] = phase[at + k];
      } else {
        let count2 = 0;
        for (let k = 0; k < bins; k++) {
          const v = now[k];
          if (v >= (k > 0 ? now[k - 1] : 0) && v > (k > 1 ? now[k - 2] : 0)
            && v >= (k + 1 < bins ? now[k + 1] : 0) && v > (k + 2 < bins ? now[k + 2] : 0)) peaks[count2++] = k;
        }
        // Each peak turns at its own speed; the bins around it keep their places relative to it.
        const early = clamp(near - 4, 0, frames - 1) * bins, late = clamp(near + 4, 0, frames - 1) * bins;
        let from = 0;
        for (let i = 0; i < count2; i++) {
          const q = peaks[i];
          let to = bins;
          if (i + 1 < count2) {
            let low = q + 1;
            for (let k = q + 2; k < peaks[i + 1]; k++) if (now[k] < now[low]) low = k;
            to = low + 1;
          }
          const lead = turned[q] + freq[at + q] * step - phase[at + q];
          // A steady tone turns at the same speed before and after; noise doesn't.
          const noisy = loose > 0 && (Math.abs(freq[late + q] - freq[early + q]) * size) / TAU > 0.2;
          for (let k = from; k < to; k++) {
            turned[k] = wrap(lead + phase[at + k]);
            if (noisy) {
              turned[k] += loose * Math.PI * random();
              now[k] *= 1 + loose; // makes up what frames with unrelated phases lose by overlapping
            }
          }
          from = to;
        }
        // No peaks at all means silence.
        if (!count2) now.fill(0);
      }
      fresh = false;

      re.fill(0); im.fill(0);
      let any = false;
      for (let k = 0; k < bins; k++) {
        const v = bright ? now[k] * bright[k] : now[k];
        if (v < 1e-7) continue;
        any = true;
        re[k] = v * Math.cos(turned[k]);
        im[k] = v * Math.sin(turned[k]);
        if (k > 0 && k < half) { re[size - k] = re[k]; im[size - k] = -im[k]; }
      }
      if (!any) { fresh = true; return; }
      im[0] = 0; im[half] = 0;
      fft(re, im, true);
      // Windows squared, a quarter apart, add up to 1.5.
      const begin = n - half;
      for (let i = Math.max(0, -begin); i < size && begin + i < count; i++) out[begin + i] += (re[i] * w[i]) / 1.5;
    }
    return {
      out,
      join(k) { m = Math.max(-1, Math.floor((k - half) / step)); fresh = true; },
      // Every frame that reaches back to before sample `k`.
      upTo(k) { while (m < end && m * step - half < k) frame(m++); },
    };
  }

  // Read `x` (of `length` samples) every `step` samples (above 1 raises the pitch), filtering out what
  // would alias. read(out, a, b) fills out[a] to out[b - 1]; `need(k)` is told how much of `x` that takes.
  function resampler(x, step, need) {
    if (Math.abs(step - 1) < 1e-9) {
      return (out, a, b) => { need(b); out.set(x.subarray(a, b), a); };
    }
    const cut = Math.min(1, 1 / step) * 0.95, crossings = 12, fine = 256;
    const table = new Float64Array(crossings * fine + 2);
    for (let i = 0; i < crossings * fine; i++) {
      const u = i / fine;
      table[i] = (i ? Math.sin(Math.PI * u) / (Math.PI * u) : 1) * (0.5 + 0.5 * Math.cos((Math.PI * u) / crossings));
    }
    const reach = crossings / cut, scale = cut * fine, last = x.length - 1;
    return (out, a, b) => {
      need(Math.min(x.length, Math.floor((b - 1) * step + reach) + 1));
      for (let n = a; n < b; n++) {
        const t = n * step;
        const to = Math.min(last, Math.floor(t + reach));
        let sum = 0;
        for (let i = Math.max(0, Math.ceil(t - reach)); i <= to; i++) {
          const u = Math.abs(t - i) * scale, j = u | 0;
          sum += x[i] * (table[j] + (table[j + 1] - table[j]) * (u - j));
        }
        out[n] = sum * cut;
      }
    };
  }

  // One note from an analysed sound. See the top of the file.
  //   pitch: MIDI note (model.root plays it as recorded).  length: samples to return, at rate `sr`.
  //   position: 0..1 where to start.  speed: 1 as recorded, 0 frozen, negative backwards.
  //   loop: cycle between position and the end.  attack, release: seconds.  held: samples before release.
  //   blur: 0..1 smears the spectra over up to half a second.  tilt: dB per octave around 1 kHz.
  // The same note made as far as it is asked for (by the live player): upTo(k) finishes the first k
  // of `out`. Only the first `sounding` of its `length` samples are ever anything but silence.
  // `join` starts at sample `join` without making what is before it.
  function note(model, {
    pitch = model.root, length, sr = model.sr, position = 0, speed = 1, loop = false,
    attack = 0.005, release = 0.05, held, blur = 0, tilt = 0, gainDb = 0,
  } = {}, join = 0) {
    if (length === undefined) length = Math.round(model.duration * sr);
    length = Math.max(0, Math.round(length));
    const fall = Math.max(0, release * sr), rise = Math.max(0, attack * sr);
    if (held === undefined) held = Math.max(0, length - Math.round(fall));
    const sounding = !model.length ? 0 : Math.min(length, Math.ceil(held + fall));
    if (!sounding) return { length, sounding: 0, out: new Float32Array(0), upTo() {} };
    const out = new Float32Array(sounding);

    const ratio = 2 ** ((pitch - model.root) / 12);
    const rate = speed / ratio; // source samples per built sample
    const step = (ratio * model.sr) / sr; // built samples per output sample
    let start = clamp(position, 0, 1) * model.length;
    if (Math.abs(rate - 1) < 1e-9) start = Math.round(start / model.hop) * model.hop;

    const count = Math.ceil(sounding * step) + Math.ceil(16 * Math.max(1, step));
    const built = builder(model, count, { start, rate, loop, blur: clamp(blur, 0, 1), tilt, ratio });
    const read = resampler(built.out, step, built.upTo);
    let done = 0;
    if (join > 0) {
      done = Math.min(join, sounding);
      built.join(Math.max(0, Math.floor(done * step - 16 * Math.max(1, step))));
    }

    const gain = 10 ** (gainDb / 20);
    // A note cut off by the end of `length` still gets a 2 ms fade, unless release is off.
    const edge = fall && held + fall > length ? 0.002 * sr : 0;
    return {
      length, sounding, out, from: done,
      upTo(k) {
        k = Math.min(k, sounding);
        if (k <= done) return;
        read(out, done, k);
        for (let i = done; i < k; i++) {
          let env = gain;
          if (i < rise) env *= i / rise;
          if (i >= held) env *= fall ? Math.max(0, 1 - (i - held) / fall) : 0;
          if (i > length - edge) env *= (length - i) / edge;
          out[i] *= env;
        }
        done = k;
      },
    };
  }

  // One note from an analysed sound. See the top of the file.
  //   pitch: MIDI note (model.root plays it as recorded).  length: samples to return, at rate `sr`.
  //   position: 0..1 where to start.  speed: 1 as recorded, 0 frozen, negative backwards.
  //   loop: cycle between position and the end.  attack, release: seconds.  held: samples before release.
  //   blur: 0..1 smears the spectra over up to half a second.  tilt: dB per octave around 1 kHz.
  function render(model, options = {}) {
    const made = note(model, options);
    made.upTo(made.sounding);
    const out = new Float32Array(made.length);
    out.set(made.out);
    return out;
  }

  const api = { analyse, render, note };
  api.source = String(spectralModule); // for a background worker (DSP has to be there first)
  if (typeof module !== 'undefined') module.exports = api;
  else root.Spectral = api;
})(this);
