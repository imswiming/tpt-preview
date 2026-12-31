// A recording taken apart into partials (sine waves whose pitch and strength move) and what is left
// over (noise, hits), and put together again with its parts changed. Also "natural pitch": how a
// sound changes from one real note to another, used to make the notes between and beyond. No page code.
(function resynthModule(root) {
  'use strict';

  const DSP = () => root.DSP || require('./dsp.js');
  const TAU = 2 * Math.PI, H = 256, BLOCK = 128, MOST = 120;
  // The fewest frames a partial must last, how much smoothness is asked of it, and the steps of the
  // two goes at finding its values.
  const SHORTEST = 6, SMOOTH = 0.01, ROUNDS = [9, 7];
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ------------------------------------------------------------------ analysis
  // Peaks are looked for through long windows for low pitches and shorter ones further up, as
  // [window, from Hz, to Hz]. Moving sounds (vibrato, sweeps) are best followed with the first set; steady
  // ones with tones close together (chords, detuned pads) are told apart better by the second.
  const QUICK = [[4096, 0, 900], [2048, 900, 4000], [1024, 4000, 1e9]];
  const FINE = [[4096, 0, 2500], [2048, 2500, 6000], [1024, 6000, 1e9]];
  // Then what those missed is looked through once more, low down, through a shorter window: a kick or
  // tom falls in pitch and strength too fast for the long one. (Higher up is left as noise.)
  const AGAIN = [[2048, 0, 1000]];
  function peaksOf(data, sr, frames, bands) {
    let top = 1e-9;
    for (let i = 0; i < data.length; i++) top = Math.max(top, Math.abs(data[i]));
    const floor = top * 10 ** (-75 / 20), found = Array.from({ length: frames }, () => []);
    for (const [N, lowest, highest] of bands) {
      const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2 + 1);
      const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / N));
          for (let f = 0; f < frames; f++) {
        const from = f * H - N / 2;
        for (let i = 0; i < N; i++) { const j = from + i; re[i] = j >= 0 && j < data.length ? data[j] * hann[i] : 0; im[i] = 0; }
        DSP().fft(re, im, false);
        let most = 0;
        for (let b = 0; b <= N / 2; b++) { mag[b] = Math.hypot(re[b], im[b]); if (mag[b] > most) most = mag[b]; }
        for (let b = 2; b < N / 2 - 5; b++) {
          if (!(mag[b] > mag[b - 1] && mag[b] >= mag[b + 1] && mag[b] > mag[b - 2] && mag[b] > mag[b + 2])) continue;
          const a = Math.log(mag[b - 1] + 1e-12), m = Math.log(mag[b] + 1e-12), c = Math.log(mag[b + 1] + 1e-12), d = (0.5 * (a - c)) / (a - 2 * m + c || 1);
          const freq = ((b + d) * sr) / N, amp = (4 * Math.exp(m - 0.25 * (a - c) * d)) / N;
          if (freq < lowest || freq >= highest || freq < 18 || freq > sr * 0.45) continue;
          // A steady sine stands well clear of its surroundings; noise does not.
          // (It falls well away on both sides, within a few bins: the next harmonic may be only nine off.)
          let below = mag[b], above = mag[b];
          for (let k = 1; k <= 5; k++) { const l = mag[Math.abs(b - k)]; if (l < below) below = l; if (mag[b + k] < above) above = mag[b + k]; }
          if (amp < floor || mag[b] < most * 0.001 || mag[b] < Math.max(below, above) * 3) continue;
          found[f].push({ freq, amp });
        }
      }
    }
    return found.map((list) => list.sort((x, y) => y.amp - x.amp).slice(0, MOST));
  }
  // The peaks joined up frame to frame into partials.
  function tracksOf(found, sr) {
    const tracks = [];
    let active = [];
    found.forEach((peaks, f) => {
      const taken = new Set(), next = [];
      for (const p of peaks) {
        let best = null, gap = Math.max((1.5 * sr) / 4096, p.freq * 0.03);
        for (const t of active) { const g = Math.abs(t.last - p.freq); if (!taken.has(t) && g < gap) { best = t; gap = g; } }
        if (!best) { best = { start: f, freq: [] }; tracks.push(best); }
        taken.add(best);
        best.freq.push(p.freq); best.last = p.freq;
        next.push(best);
      }
      active = next;
    });
    // (A low drum is over in a few frames. Higher up, anything that short is most likely noise.)
    return tracks.filter((t) => t.freq.length >= (t.freq[0] < 600 ? 3 : SHORTEST));
  }

  // A partial's wave: a steady turn from each frame to the next (rad per sample), and where the turn
  // has got to at each frame. Its strength and shift of phase at each frame sit on top of that.
  function carrier(p, sr) {
    const n = p.freq.length, turn = new Float64Array(n), phi = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      turn[i] = (Math.PI * (p.freq[i] + p.freq[Math.min(n - 1, i + 1)])) / sr;
      if (i) phi[i] = phi[i - 1] + turn[i - 1] * H;
    }
    return { turn, phi };
  }
  // Adds the partial (re, im at each frame, straight between them) to `out`; or, given `from`, adds to
  // gr and gi how much each frame's re and im would take up of `from` (the other way round).
  function walk(start, wave, re, im, out, from, gr, gi, length) {
    for (let i = 0; i + 1 < re.length; i++) {
      const at = (start + i) * H, end = Math.min(H, length - at);
      if (end <= 0) break;
      const c = Math.cos(wave.turn[i]), s = Math.sin(wave.turn[i]);
      let x = Math.cos(wave.phi[i]), y = Math.sin(wave.phi[i]);
      if (from) {
        let a0 = 0, a1 = 0, b0 = 0, b1 = 0;
        for (let j = 0; j < end; j++) {
          const v = from[at + j], w = j / H, p = v * x, q = v * y, next = x * c - y * s;
          a0 += p - p * w; a1 += p * w; b0 -= q - q * w; b1 -= q * w;
          y = x * s + y * c; x = next;
        }
        gr[i] += a0; gr[i + 1] += a1; gi[i] += b0; gi[i + 1] += b1;
      } else {
        let a = re[i], b = im[i];
        const da = (re[i + 1] - a) / H, db = (im[i + 1] - b) / H;
        for (let j = 0; j < end; j++) {
          out[at + j] += a * x - b * y;
          a += da; b += db;
          const next = x * c - y * s;
          y = x * s + y * c; x = next;
        }
      }
    }
  }

  // How strong and at what phase each partial is at each frame: the values that together leave the
  // least of the recording unexplained (least squares, by conjugate gradients), all partials at once, so
  // ones close together don't both claim the same sound. A little smoothness is asked of each, so that
  // noise is left as noise.
  function solve(data, sr, tracks, rounds) {
    const offsets = [];
    let size = 0;
    for (const t of tracks) { offsets.push(size); size += t.freq.length; }
    const z = new Float64Array(2 * size), free = new Uint8Array(size);
    tracks.forEach((t, n) => { for (let i = 0; i < t.freq.length; i++) free[offsets[n] + i] = (i > 0 || !t.fadeIn) && (i + 1 < t.freq.length || !t.fadeOut) ? 1 : 0; });
    const part = (v, n, side) => v.subarray(side * size + offsets[n], side * size + offsets[n] + tracks[n].freq.length);
    let waves = tracks.map((t) => carrier(t, sr));
    const made = new Float64Array(data.length);
    const forward = (v) => { made.fill(0); tracks.forEach((t, n) => walk(t.start, waves[n], part(v, n, 0), part(v, n, 1), made, null, null, null, data.length)); return made; };
    const back = (signal, g) => { g.fill(0); tracks.forEach((t, n) => walk(t.start, waves[n], part(g, n, 0), part(g, n, 1), null, signal, part(g, n, 0), part(g, n, 1), data.length)); };
    const own = H / 3, smooth = SMOOTH * own, small = 0.002 * own;
    const penalty = (v, g) => {
      tracks.forEach((t, n) => {
        for (let side = 0; side < 2; side++) {
          const x = part(v, n, side), y = part(g, n, side);
          for (let i = 1; i + 1 < x.length; i++) { const d = smooth * (x[i - 1] - 2 * x[i] + x[i + 1]); y[i - 1] += d; y[i] -= 2 * d; y[i + 1] += d; }
          for (let i = 0; i < x.length; i++) y[i] += small * x[i];
        }
      });
      for (let i = 0; i < size; i++) if (!free[i]) g[i] = g[i + size] = 0;
    };
    const r = new Float64Array(2 * size), d = new Float64Array(2 * size), q = new Float64Array(2 * size), diag = own + 6 * smooth + small;
    const descend = (times) => {
      // What is left to explain, seen from each value.
      const rest = forward(z);
      for (let i = 0; i < data.length; i++) rest[i] = data[i] - rest[i];
      back(rest, r);
      q.fill(0); penalty(z, q);
      let rho = 0;
      for (let i = 0; i < 2 * size; i++) { r[i] = free[i % size] ? r[i] - q[i] : 0; d[i] = r[i] / diag; rho += r[i] * d[i]; }
      for (let it = 0; it < times && rho > 1e-20; it++) {
        back(forward(d), q);
        penalty(d, q);
        let dq = 0;
        for (let i = 0; i < 2 * size; i++) dq += d[i] * q[i];
        const step = rho / (dq || 1);
        let next = 0;
        for (let i = 0; i < 2 * size; i++) { z[i] += step * d[i]; r[i] -= step * q[i]; next += (r[i] * r[i]) / diag; }
        for (let i = 0; i < 2 * size; i++) d[i] = r[i] / diag + (next / rho) * d[i];
        rho = next;
      }
    };
    rounds.forEach((times, round) => {
      descend(times);
      if (round === rounds.length - 1) return;
      // A phase that keeps turning means the pitch was a little out: the wave takes the turn over.
      tracks.forEach((t, n) => {
        const re = part(z, n, 0), im = part(z, n, 1), before = waves[n], freq = t.freq.slice();
        for (let i = 0; i < freq.length; i++) {
          const a = Math.max(0, i - 1), b = Math.min(freq.length - 1, i + 1);
          const turned = Math.atan2(im[b] * re[a] - re[b] * im[a], re[b] * re[a] + im[b] * im[a]) / (b - a || 1);
          freq[i] = clamp(t.freq[i] + clamp((turned * sr) / (TAU * H), -sr / H / 6, sr / H / 6), 1, sr * 0.47);
        }
        t.freq = freq;
        const after = (waves[n] = carrier(t, sr));
        for (let i = 0; i < freq.length; i++) {
          const by = before.phi[i] - after.phi[i], c = Math.cos(by), s = Math.sin(by), a = re[i], b = im[i];
          re[i] = a * c - b * s; im[i] = a * s + b * c;
        }
      });
    });
    return tracks.map((t, n) => ({ re: part(z, n, 0), im: part(z, n, 1) }));
  }

  // The partials of a model added back up, at the model's own rate, exactly as they play unchanged.
  function sines(model) {
    const out = new Float64Array(model.length);
    for (const p of model.partials) {
      const re = Float64Array.from(p.amp, (a, i) => a * Math.cos(p.ph[i])), im = Float64Array.from(p.amp, (a, i) => a * Math.sin(p.ph[i]));
      walk(p.start, carrier(p, model.sr), re, im, out, null, null, null, model.length);
    }
    return out;
  }

  // Whichever set of windows accounts for more of the loudest second and a half. (It takes a clear win
  // to pick the long ones, which would otherwise take more of any noise into the sines.)
  function bandsFor(data, sr) {
    const most = Math.round(1.5 * sr);
    let from = 0;
    if (data.length > most) {
      let best = -1;
      for (let at = 0; at + most <= data.length; at += most >> 2) {
        let e = 0;
        for (let i = at; i < at + most; i += 4) e += data[i] * data[i];
        if (e > best) { best = e; from = at; }
      }
    }
    const piece = data.subarray(from, from + most), frames = Math.ceil(piece.length / H) + 1;
    const missed = (bands) => {
      const made = sines({ sr, length: piece.length, partials: fit(piece, sr, frames, bands) });
      let e = 0;
      for (let i = 0; i < piece.length; i++) e += (piece[i] - made[i]) ** 2;
      return e;
    };
    return missed(FINE) < 0.7 * missed(QUICK) ? FINE : QUICK;
  }
  // The partials found through these windows, with their values fitted to `data`.
  function fit(data, sr, frames, bands) {
    const tracks = tracksOf(peaksOf(data, sr, frames, bands), sr);
    // Each is given a frame to fade in from nothing and one to fade out to it.
    for (const t of tracks) {
      t.fadeIn = t.start > 0;
      t.fadeOut = t.start + t.freq.length < frames;
      if (t.fadeIn) { t.start--; t.freq.unshift(t.freq[0]); }
      if (t.fadeOut) t.freq.push(t.freq[t.freq.length - 1]);
    }
    const values = solve(data, sr, tracks, ROUNDS);
    return tracks.map((t, n) => {
      const { re, im } = values[n];
      const amp = Float32Array.from(re, (a, i) => Math.hypot(a, im[i])), ph = Float32Array.from(re, (a, i) => Math.atan2(im[i], a));
      // (`phase` is where its wave is at its first frame, for making it afresh at another pitch.)
      return { start: t.start, phase: ph[Math.min(1, ph.length - 1)], freq: Float32Array.from(t.freq), amp, ph };
    });
  }

  function analyse(data, sr) {
    const frames = Math.ceil(data.length / H) + 1;
    const partials = [];
    let rest = data;
    for (const bands of [bandsFor(data, sr), AGAIN]) {
      const found = fit(rest, sr, frames, bands);
      partials.push(...found);
      // The leftover is what the partials, made just as they will be played, don't account for: added
      // back together they are the recording.
      const made = sines({ sr, length: data.length, partials: found }), before = rest;
      rest = Float32Array.from(before, (v, i) => v - made[i]);
    }
    // (The last subtraction is rounded once, so sines plus leftover is the recording to within a float.)
    return { v: 2, sr, length: data.length, frames, noise: rest, partials };
  }

  // The pitch (Hz) whose harmonics hold the most of the sound.
  function fundamental(model) {
    const weighed = model.partials.map((p) => {
      let e = 0, f = 0;
      for (let i = 0; i < p.amp.length; i++) { e += p.amp[i]; f += p.freq[i] * p.amp[i]; }
      return { f: f / (e || 1), e };
    });
    let best = 220, most = 0;
    for (const c of weighed) {
      for (let div = 1; div <= 5; div++) {
        const f0 = c.f / div;
        if (f0 < 28 || f0 > 4200) continue;
        let score = 0;
        for (const p of weighed) { const h = Math.round(p.f / f0); if (h >= 1 && h <= 30 && Math.abs(p.f / f0 - h) < 0.04 * Math.min(h, 3)) score += p.e / Math.sqrt(h); }
        if (score > most * 1.0001) { most = score; best = f0; }
      }
    }
    return best;
  }
  const midiOf = (hz) => 69 + 12 * Math.log2(hz / 440);

  // ------------------------------------------------------------------ settings
  // [key, label, least, most, start, unit, by ratio]
  const PARAMS = [['pitch', 'Pitch', -24, 24, 0, ' st'], ['stretch', 'Harmonic stretch', 0.8, 1.25, 1, ''], ['tone', 'Tone level', -48, 12, 0, ' dB'], ['noise', 'Noise level', -48, 18, 0, ' dB'],
    ['tilt', 'Brightness', -12, 12, 0, ' dB/oct'], ['odd', 'Even harmonics', -48, 6, 0, ' dB'], ['eqFreq', 'EQ frequency', 40, 16000, 1000, ' Hz', true], ['eqGain', 'EQ gain', -24, 24, 0, ' dB'],
    ['cutoff', 'Low-pass', 100, 22000, 22000, ' Hz', true], ['reverb', 'Reverb mix', 0, 1, 0, ''], ['delay', 'Delay mix', 0, 1, 0, ''], ['volume', 'Volume', -48, 12, 0, ' dB']];
  // Three ways of making the sound again. Each has settings of its own besides those above.
  const ENGINES = [['additive', 'Additive (sine waves and noise)'], ['granular', 'Granular (grains of the recording)'], ['physical', 'Physical model (struck or driven body)']];
  // [key, label, least, most, start, unit, by ratio]
  const EXTRA = {
    additive: [],
    granular: [['grain', 'Grain size', 5, 300, 90, ' ms', true], ['density', 'Grains at once', 1, 12, 4, ''], ['jitter', 'Position scatter', 0, 200, 0, ' ms'], ['detune', 'Pitch scatter', 0, 12, 0, ' st']],
    physical: [['ring', 'Ring time', 0.1, 8, 1, '×', true], ['damping', 'High damping', 0, 1, 0, ''], ['hardness', 'Striker hardness', 0, 1, 1, ''], ['strike', 'Strike position', 0, 0.5, 0, ''], ['drive', 'Bowed or blown', 0, 1, 0, '']],
  };
  const settingsOf = (engine) => [...PARAMS, ...(EXTRA[engine] || [])];
  const fresh = () => ({
    engine: 'additive', model: null, name: '', root: 60, mode: 'once', loopStart: 0.3, loopMs: 500, speed: 1, hold: false, position: 0, release: 120, delayMs: 300, size: 0.7,
    values: Object.fromEntries([...PARAMS, ...EXTRA.granular, ...EXTRA.physical].map((p) => [p[0], p[4]])), curves: {},
  });
  const unit = (spec, v) => (spec[6] ? Math.log(v / spec[2]) / Math.log(spec[3] / spec[2]) : (v - spec[2]) / (spec[3] - spec[2]));
  const fromUnit = (spec, u) => (spec[6] ? spec[2] * (spec[3] / spec[2]) ** u : spec[2] + (spec[3] - spec[2]) * u);
  // Heights along the sound, straight between [u, height] points.
  function along(points, u) {
    if (u <= points[0][0]) return points[0][1];
    for (let n = 1; n < points.length; n++) if (u < points[n][0]) return points[n - 1][1] + ((points[n][1] - points[n - 1][1]) * (u - points[n - 1][0])) / (points[n][0] - points[n - 1][0] || 1);
    return points[points.length - 1][1];
  }
  // A setting's value `u` (0 to 1) of the way through: its curve if it has one, or its knob.
  function valueAt(set, spec, u) {
    const curve = set.curves && set.curves[spec[0]];
    return curve && curve.length ? fromUnit(spec, along(curve, u)) : set.values[spec[0]] ?? spec[4];
  }

  // ----------------------------------------------------------------- synthesis
  // The leftover at the rate being played at (band-limited, so it still cancels with nothing it shouldn't).
  const resampled = new WeakMap(); // leftover -> rate -> the sound
  function leftover(model, sr) {
    if (sr === model.sr) return model.noise;
    let made = resampled.get(model.noise);
    if (!made) resampled.set(model.noise, (made = new Map()));
    let out = made.get(sr);
    if (out) return out;
    const src = model.noise, step = model.sr / sr, cut = Math.min(1, sr / model.sr), reach = 16 / cut;
    out = new Float32Array(Math.round(src.length / step));
    for (let i = 0; i < out.length; i++) {
      const x = i * step;
      let v = 0;
      for (let k = Math.max(0, Math.ceil(x - reach)); k <= Math.min(src.length - 1, x + reach); k++) {
        const d = x - k, a = Math.PI * d * cut;
        v += src[k] * (d === 0 ? cut : Math.sin(a) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos((Math.PI * d) / reach));
      }
      out[i] = v;
    }
    made.set(sr, out);
    return out;
  }

  // The partials of a model whose phases are known. Each is heard as recorded, plus however far its
  // wave has been moved from the recording's by the settings: nothing moved, nothing differs, and a
  // setting that is turned only moves it on from there, without a jump.
  // A voice is one reading through the recording: output samples i0..i1, reading `from` (samples of
  // the model) and moving `ds` of them a sample, faded in and out where a loop joins.
  function known(out, model, voices, sr, semis, get, f0) {
    const rate = sr / model.sr, parts = model.partials;
    const waves = parts.map((p) => carrier(p, model.sr));
    const reals = parts.map((p) => Float64Array.from(p.amp, (a, i) => a * Math.cos(p.ph[i])));
    const imags = parts.map((p) => Float64Array.from(p.amp, (a, i) => a * Math.sin(p.ph[i])));
    for (const voice of voices) {
      const { i0, i1, from, ds } = voice, blocks = new Map();
      // The settings as they are over one block of output.
      const settings = (b) => {
        let c = blocks.get(b);
        if (!c) {
          const u = clamp((from + (Math.max(i0, b * BLOCK) - i0) * ds) / model.length, 0, 1);
          blocks.set(b, (c = { ratio: 2 ** ((semis + get('pitch', u)) / 12), stretch: get('stretch', u), tone: 10 ** (get('tone', u) / 20), tilt: get('tilt', u), even: 10 ** (get('odd', u) / 20), eqF: get('eqFreq', u), eqG: get('eqGain', u), cutoff: get('cutoff', u) }));
        }
        return c;
      };
      parts.forEach((p, n) => {
        const begin = p.start * H, end = (p.start + p.freq.length - 1) * H;
        let first = i0, last = i1;
        if (ds > 0) { first = Math.max(i0, i0 + Math.ceil((begin - from) / ds - 1e-9)); last = Math.min(i1, i0 + Math.ceil((end - from) / ds - 1e-9)); }
        else if (from < begin || from >= end) return;
        const re = reals[n], im = imags[n], wave = waves[n];
        let moved = 0, gain = 0, before = null, inBlock = -1;
        for (let i = first; i < last;) {
          const s = from + (i - i0) * ds, k = clamp(Math.floor(s / H + 1e-9) - p.start, 0, p.freq.length - 2);
          const block = Math.floor(i / BLOCK), c = settings(block);
          let stop = Math.min(last, (block + 1) * BLOCK);
          if (ds > 0) stop = Math.min(stop, Math.max(i + 1, i0 + Math.ceil(((p.start + k + 1) * H - from) / ds - 1e-9)));
          const turn = wave.turn[k], here = (turn * model.sr) / TAU, h = here / f0;
          const mult = c.ratio * (c.stretch === 1 || !(h > 0) ? 1 : h ** (c.stretch - 1)), freq = here * mult;
          // (The gain moves over one block from where it was to where the settings now put it.)
          if (block !== inBlock) { inBlock = block; before = before === null ? null : gain; }
          gain = 0;
          if (freq > 0 && freq < sr * 0.49) {
            const oct = Math.log2(freq / 1000), near = Math.log2(freq / c.eqF) / 0.6, whole = Math.round(h);
            let db = c.tilt * oct + c.eqG * Math.exp(-near * near);
            if (freq > c.cutoff) db -= 24 * Math.log2(freq / c.cutoff);
            gain = c.tone * 10 ** (db / 20) * (whole > 1 && whole % 2 === 0 && Math.abs(h - whole) < 0.2 ? c.even : 1);
          }
          if (before === null) before = gain;
          const count = stop - i, step = (turn * mult) / rate, into = s - (p.start + k) * H;
          const phase = wave.phi[k] + turn * into + moved, cos = Math.cos(step), sin = Math.sin(step);
          const dg = (gain - before) / BLOCK;
          let x = Math.cos(phase), y = Math.sin(phase), g = before + dg * (i - block * BLOCK);
          const da = ((re[k + 1] - re[k]) / H) * ds, db2 = ((im[k + 1] - im[k]) / H) * ds;
          let a = re[k] + ((re[k + 1] - re[k]) * into) / H, b = im[k] + ((im[k + 1] - im[k]) * into) / H;
          for (let j = i; j < stop; j++) {
            g += dg;
            let v = (a * x - b * y) * g;
            if (voice.weight) v *= voice.weight(j);
            out[j] += v;
            a += da; b += db2;
            const next = x * cos - y * sin;
            y = x * sin + y * cos; x = next;
          }
          moved += count * turn * (mult / rate - ds);
          i = stop;
        }
      });
    }
  }
  // One note: `semis` away from the recording's own pitch, held for `held` samples.
  function render(model, set, semis, held, sr) {
    const rate = sr / model.sr, speed = Math.max(0.05, set.speed || 1), release = Math.max(64, Math.round(((set.release ?? 120) / 1000) * sr));
    const long = model.length * rate; // the recording's length at this sample rate
    const loop = set.mode === 'loop', frozen = !!set.hold;
    const rings = set.engine === 'physical';
    const reverbMost = Math.max(set.values.reverb || 0, ...((set.curves && set.curves.reverb) || []).map((p) => p[1]));
    const delayMost = Math.max(set.values.delay || 0, ...((set.curves && set.curves.delay) || []).map((p) => p[1]));
    // (A physical body may ring on well past where the recording stopped.)
    const longer = rings ? Math.min(30 * sr, Math.round((long / speed) * Math.max(1, set.values.ring || 1))) : Math.min(Math.round(long / speed), 30 * sr);
    const sounding = loop || frozen ? held + release : longer;
    const tail = Math.round(((reverbMost > 0.001 ? 2.5 : 0) + (delayMost > 0.001 ? (set.delayMs / 1000) * 4 : 0)) * sr);
    const total = sounding + tail, out = new Float32Array(total);
    const a = clamp(set.loopStart || 0, 0, 0.98) * long, size = clamp(((set.loopMs || 500) / 1000) * sr, 256, Math.max(256, long - a)), cross = Math.min(size / 3, 0.04 * sr);
    // Where in the recording is being read at output sample i: one place, or two while a loop joins.
    const heads = (i) => {
      if (frozen) return [[clamp(set.position, 0, 1) * long, 1]];
      const p = i * speed;
      if (!loop || p < a + size) return [[p, 1]];
      const into = (p - a) % size;
      if (into < cross) { const w = into / cross; return [[a + into, w], [a + size + into, 1 - w]]; }
      return [[a + into, 1]];
    };

    // Which partials are there in each frame.
    const at = Array.from({ length: model.frames + 1 }, () => []);
    model.partials.forEach((p, n) => { for (let i = 0; i < p.freq.length; i++) at[p.start + i].push(n); });
    const f0 = model.f0 || (model.f0 = fundamental(model));
    const phase = new Float64Array(model.partials.length), amp = new Float64Array(model.partials.length), step = new Float64Array(model.partials.length);
    const live = new Set();
    const noise = new Float32Array(total);
    const engine = set.engine || 'additive';
    const specs = Object.fromEntries(settingsOf(engine).map((p) => [p[0], p]));
    const get = (key, u) => valueAt(set, specs[key], u);

    // With the phases known (models made by this version), the partials are the recording's own waves.
    const exact = model.v === 2;
    if (engine === 'additive' && exact) {
      const voices = [];
      if (frozen) voices.push({ i0: 0, i1: sounding, from: (clamp(set.position, 0, 1) * long) / rate, ds: 0 });
      else if (!loop) voices.push({ i0: 0, i1: sounding, from: 0, ds: speed / rate });
      else {
        // Each time round the loop is a reading of its own, fading in as the one before fades out.
        for (let m = 0; !m || (a + m * size) / speed < sounding; m++) {
          const opens = m ? a + m * size : 0, closes = a + (m + 1) * size;
          const i0 = Math.ceil(opens / speed), i1 = Math.min(sounding, Math.ceil((closes + cross) / speed));
          const weight = (j) => { const p = j * speed; return p >= closes ? 1 - (p - closes) / cross : m && p < opens + cross ? (p - opens) / cross : 1; };
          if (i1 > i0) voices.push({ i0, i1, from: (i0 * speed - m * size) / rate, ds: speed / rate, weight });
        }
      }
      known(out, model, voices, sr, semis, get, f0);
    }
    for (let i0 = 0; engine === 'additive' && !exact && i0 < sounding; i0 += BLOCK) {
      const n = Math.min(BLOCK, sounding - i0), reading = heads(i0 + n), u = clamp(reading[0][0] / long, 0, 1);
      const ratio = 2 ** ((semis + get('pitch', u)) / 12), stretch = get('stretch', u), tone = 10 ** (get('tone', u) / 20), tilt = get('tilt', u), even = 10 ** (get('odd', u) / 20);
      const eqF = get('eqFreq', u), eqG = get('eqGain', u), cutoff = get('cutoff', u);
      const want = new Map();
      for (const [pos, w] of reading) {
        const frame = pos / rate / H, k = Math.floor(frame), t = frame - k;
        if (k < 0 || k >= model.frames) continue;
        for (const id of at[k]) {
          const p = model.partials[id], j = k - p.start, j2 = Math.min(j + 1, p.freq.length - 1);
          const freq = p.freq[j] + (p.freq[j2] - p.freq[j]) * t, strength = (p.amp[j] + ((j + 1 < p.amp.length ? p.amp[j2] : 0) - p.amp[j]) * t) * w;
          const had = want.get(id);
          if (had) had.amp += strength; else want.set(id, { freq, amp: strength, first: j === 0 });
        }
      }
      for (const id of want.keys()) live.add(id);
      for (const id of live) {
        const w = want.get(id);
        let target = 0, inc = step[id];
        if (w) {
          const h = w.freq / f0, f = f0 * (h > 0 ? h ** stretch : 0) * ratio;
          if (f > 0 && f < sr * 0.45) {
            const oct = Math.log2(f / 1000), near = Math.log2(f / eqF) / 0.6, whole = Math.round(h);
            let db = tilt * oct + eqG * Math.exp(-near * near);
            if (f > cutoff) db -= 24 * Math.log2(f / cutoff);
            target = w.amp * tone * 10 ** (db / 20) * (whole > 1 && whole % 2 === 0 && Math.abs(h - whole) < 0.2 ? even : 1);
          }
          inc = (TAU * f) / sr;
          // A partial starting where it starts in the recording starts at the same point of its wave.
          if (amp[id] === 0 && w.first) phase[id] = model.partials[id].phase - (inc * n) / 2;
        }
        let from = amp[id], ph = phase[id];
        const by = (target - from) / n;
        if (from !== 0 || target !== 0) for (let i = 0; i < n; i++) { from += by; out[i0 + i] += from * Math.cos(ph); ph += inc; }
        phase[id] = ph % TAU;
        amp[id] = target;
        step[id] = inc;
        if (!w && target === 0) live.delete(id);
      }
    }

    // The leftover, in overlapping pieces from wherever is being read.
    const G = 1024, hop = G / 4, rest = engine === 'additive' ? leftover(model, sr) : null;
    for (let g0 = -G + hop; engine === 'additive' && g0 < sounding; g0 += hop) {
      const middle = g0 + G / 2;
      for (const [pos, w] of heads(Math.max(0, middle))) {
        const u = clamp(pos / long, 0, 1), level = 10 ** (get('noise', u) / 20);
        // (Frozen, the pieces are taken from a little round the spot, so it does not buzz. A piece
        // centred before the start is lined up as if the reading had been going already.)
        const from = frozen ? pos - G / 2 + ((g0 * 7919) % (4 * G)) - 2 * G : pos + Math.min(0, middle) * speed - (G / 2) * speed;
        for (let i = Math.max(0, -g0); i < G; i++) {
          const j = g0 + i, s = from + i, k = Math.floor(s);
          if (j >= sounding || k < 0 || k >= rest.length) continue;
          noise[j] += (rest[k] + ((k + 1 < rest.length ? rest[k + 1] : 0) - rest[k]) * (s - k)) * (0.5 - 0.5 * Math.cos((TAU * i) / G)) * 0.5 * level * w;
        }
      }
    }
    if (engine === 'granular') grains(noise, model, set, semis, sounding, sr, heads, long, get);
    if (engine === 'physical') physical(noise, out, model, set, semis, held, sounding, sr, heads, long, get, f0);
    // The leftover (or the whole of a granular or physical sound) takes the equaliser, brightness and low-pass too.
    let z1 = 0, z2 = 0, lp1 = 0, lp2 = 0, dull = 0, c = null;
    for (let i = 0; i < sounding; i++) {
      if (i % BLOCK === 0) {
        const u = clamp(heads(i)[0][0] / long, 0, 1), eqG = get('eqGain', u), w = (TAU * clamp(get('eqFreq', u), 20, sr * 0.45)) / sr, A = 10 ** (eqG / 40), alpha = Math.sin(w) / 1.6, a0 = 1 + alpha / A;
        const cut = get('cutoff', u);
        // (Near the top of its range the low-pass fades out altogether, so reaching it is no jump.)
        let k = 1 - Math.exp((-TAU * cut) / sr);
        if (cut > 16000) k += (1 - k) * Math.min(1, (cut - 16000) / 6000);
        c = { b0: (1 + alpha * A) / a0, b1: (-2 * Math.cos(w)) / a0, b2: (1 - alpha * A) / a0, a2: (1 - alpha / A) / a0, k, tilt: 10 ** (get('tilt', u) / 20) };
      }
      const x = noise[i];
      let y = c.b0 * x + z1;
      z1 = c.b1 * x - c.b1 * y + z2;
      z2 = c.b2 * x - c.a2 * y;
      dull += 0.12 * (y - dull);
      y = dull + (y - dull) * c.tilt;
      lp1 += c.k * (y - lp1); lp2 += c.k * (lp1 - lp2);
      out[i] += lp2;
    }
    for (let i = 0; i < sounding; i++) {
      const u = clamp(heads(i - (i % BLOCK))[0][0] / long, 0, 1);
      const letGo = loop || frozen ? (i < held ? 1 : Math.max(0, 1 - (i - held) / release)) : 1;
      // (A sound cut off early is faded over its last moment. One that ends where the recording ends is left alone.)
      const cut = !(exact && !rings && !loop && !frozen && sounding >= Math.round(long / speed));
      out[i] *= 10 ** (get('volume', u) / 20) * letGo * (cut ? Math.min(1, (sounding - i) / 64) : 1);
    }
    // Delay, then reverb, each as much as its setting says at that point.
    for (const [key, most, make] of [['delay', delayMost, () => [DSP().delayStream(sr), { timeMs: set.delayMs, feedback: 0.4, toneHz: 6000, pingpong: 0, mix: 1 }]],
      ['reverb', reverbMost, () => [DSP().reverbStream(sr), { size: set.size, damping: 0.5, predelayMs: 10, width: 1, mix: 1 }]]]) {
      if (most <= 0.001) continue;
      const [stream, p] = make(), block = new Float32Array(512);
      for (let i0 = 0; i0 < total; i0 += 512) {
        block.fill(0);
        block.set(out.subarray(i0, Math.min(total, i0 + 512)));
        const wet = stream.process(p, block, block.slice())[0];
        const mix = clamp(get(key, clamp(heads(Math.min(i0, sounding - 1))[0][0] / long, 0, 1)), 0, 1);
        for (let i = 0; i < 512 && i0 + i < total; i++) out[i0 + i] += (wet[i] - out[i0 + i]) * mix;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ granular
  // The recording itself (partials and leftover added back up, once) cut into overlapping grains, read
  // from wherever the head is.
  function whole(model, set) {
    if (set.original && set.original.length === model.length) return set.original;
    if (!model.whole) model.whole = render(model, fresh(), 0, model.length, model.sr).subarray(0, model.length);
    return model.whole;
  }
  function grains(into, model, set, semis, sounding, sr, heads, long, get) {
    const data = whole(model, set), rate = sr / model.sr;
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // (Grains are under way before the note begins, so its attack is not faded in.)
    let start = Math.min(0, Math.round((set.values.grain || 90) * -0.00075 * sr));
    while (start < sounding) {
      const u = clamp(heads(Math.max(0, start))[0][0] / long, 0, 1);
      const size = Math.max(64, Math.round((get('grain', u) / 1000) * sr)), each = Math.max(1, get('density', u));
      const gap = Math.max(16, Math.round(size / each));
      const ratio = 2 ** ((semis + get('pitch', u) + (random() - 0.5) * 2 * get('detune', u)) / 12);
      const level = (10 ** (get('tone', u) / 20)) * Math.min(1, 2 / each);
      const scatter = (random() - 0.5) * 2 * (get('jitter', u) / 1000) * sr;
      for (const [pos, w] of heads(Math.max(0, start))) {
        const from = (start < 0 ? start * (set.speed || 1) : pos) + scatter;
        for (let i = Math.max(0, -start); i < size && start + i < sounding; i++) {
          const s = (from + i * ratio) / rate, k = Math.floor(s);
          if (k < 0 || k + 1 >= data.length) continue;
          into[start + i] += (data[k] + (data[k + 1] - data[k]) * (s - k)) * (0.5 - 0.5 * Math.cos((TAU * i) / size)) * level * w;
        }
      }
      start += gap;
    }
  }

  // ------------------------------------------------------------ physical model
  // The recording heard as a body with modes: each a pitch that rings and dies at its own rate, set
  // going by a strike (and, if wanted, kept going by a bow or breath).
  function modesOf(model) {
    if (model.modes) return model.modes;
    const step = H / model.sr;
    const modes = model.partials.map((p) => {
      let top = 0, peak = 0, sum = 0, weight = 0;
      for (let i = 0; i < p.amp.length; i++) { if (p.amp[i] > top) { top = p.amp[i]; peak = i; } sum += p.freq[i] * p.amp[i]; weight += p.amp[i]; }
      // Its fall, fitted as a straight line in dB from the loudest point on.
      let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = peak; i < p.amp.length; i++) {
        if (p.amp[i] < top * 0.02) break;
        const x = (i - peak) * step, y = Math.log(p.amp[i]);
        n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
      }
      const slope = n > 2 ? (n * sxy - sx * sy) / (n * sxx - sx * sx || 1) : -20;
      return { freq: sum / (weight || 1), amp: top, at: (p.start + peak) * step, tau: clamp(slope < -0.05 ? -1 / slope : 20, 0.005, 20) };
    }).filter((m) => m.amp > 0).sort((a, b) => b.amp - a.amp).slice(0, 80);
    return (model.modes = modes);
  }
  function physical(into, out, model, set, semis, held, sounding, sr, heads, long, get, f0) {
    const hardness = get('hardness', 0), strike = get('strike', 0), rate = sr / model.sr;
    const ratio0 = 2 ** ((semis + get('pitch', 0)) / 12), stretch = get('stretch', 0);
    const modes = modesOf(model);
    let seed = 3;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const m of modes) {
      const h = m.freq / f0, f = f0 * h ** stretch * ratio0;
      if (!(f > 0 && f < sr * 0.45)) continue;
      // A soft striker leaves the high modes quiet; where it strikes decides which are missed.
      const soft = (1 - hardness) * Math.log2(Math.max(1, f / 300));
      const where = strike > 0.001 ? Math.abs(Math.sin(Math.PI * Math.max(1, h) * strike)) * 1.4 : 1;
      const amp = m.amp * 10 ** ((-9 * soft) / 20) * where;
      if (amp < 1e-5) continue;
      const from = Math.min(sounding - 1, Math.round(m.at * sr)), attack = Math.max(8, Math.round((0.0005 + (1 - hardness) * 0.01) * sr));
      let re = Math.cos(random() * TAU), im = Math.sin(random() * TAU), env = 1, fall = 1, level = 1, push = 0;
      const turn = (TAU * f) / sr, c = Math.cos(turn), s = Math.sin(turn);
      for (let i = Math.max(0, from - attack); i < sounding; i++) {
        if (i % BLOCK === 0 || i === Math.max(0, from - attack)) {
          const u = clamp(heads(i)[0][0] / long, 0, 1), oct = Math.log2(f / 1000), near = Math.log2(f / get('eqFreq', u)) / 0.6;
          const tau = (m.tau * get('ring', u)) / (1 + get('damping', u) * Math.max(0, Math.log2(f / 200)) * 2);
          fall = Math.exp(-1 / (tau * sr));
          let db = get('tilt', u) * oct + get('eqGain', u) * Math.exp(-near * near);
          if (f > get('cutoff', u)) db -= 24 * Math.log2(f / get('cutoff', u));
          level = 10 ** ((db + get('tone', u)) / 20);
          push = get('drive', u);
        }
        const rise = i < from ? 1 - (from - i) / attack : 1;
        if (i >= from) { env *= fall; if (push > 0 && i < held) env += (push - env) * 0.00005 * (push > env ? 1 : 0); }
        out[i] += im * amp * level * env * rise;
        const next = re * c - im * s;
        im = re * s + im * c;
        re = next;
      }
    }
    // The strike itself: the leftover noise from the start of the recording, where it was.
    const click = Math.min(sounding, Math.round(0.08 * sr));
    for (let i = 0; i < click; i++) {
      const s = i / rate, k = Math.floor(s);
      if (k + 1 >= model.noise.length) break;
      into[i] += (model.noise[k] + (model.noise[k + 1] - model.noise[k]) * (s - k)) * (1 - i / click) * (0.3 + 0.7 * hardness) * 10 ** (get('noise', 0) / 20);
    }
  }

  // ------------------------------------------------------------- natural pitch
  // Each harmonic's strength (the loudest it gets) as [harmonic, Hz, log strength].
  function strengths(model, f0) {
    const most = new Map();
    for (const p of model.partials) {
      for (let i = 0; i < p.freq.length; i++) {
        const h = Math.round(p.freq[i] / f0);
        if (h < 1 || h > 80 || Math.abs(p.freq[i] / f0 - h) > 0.3) continue;
        if (!most.has(h) || p.amp[i] > most.get(h)[0]) most.set(h, [p.amp[i], p.freq[i]]);
      }
    }
    return [...most].map(([h, [a, f]]) => [h, f, Math.log(a + 1e-7)]);
  }
  // Takes several notes' harmonics apart into what goes with the harmonic's number (how the string or
  // reed moves) and what goes with its frequency (the body it sounds through, which stays put as the
  // note changes). Gives the body, as a log strength against Hz.
  function body(refs) {
    const seen = refs.map((r) => strengths(r.model, 440 * 2 ** ((r.pitch - 69) / 12)));
    const place = (f) => Math.log2(f / 30) * 12, curve = new Float64Array(121);
    const read = (c, f) => { const x = clamp(place(f), 0, 119.999), i = x | 0; return c[i] + (c[i + 1] - c[i]) * (x - i); };
    for (let round = 0; round < 40; round++) {
      // The source is taken to be a gentle curve over the harmonic number (a parabola against log h),
      // or it would claim the body's resonances too.
      const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
      for (const list of seen) {
        for (const [h, f, a] of list) {
          const x = Math.log2(h), row = [1, x, x * x], y = a - read(curve, f);
          for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) m[r][c] += row[r] * row[c]; m[r][3] += row[r] * y; }
        }
      }
      for (let r = 0; r < 3; r++) {
        m[r][r] += 1e-6;
        for (let o = 0; o < 3; o++) if (o !== r) { const k = m[o][r] / m[r][r]; for (let c = 0; c < 4; c++) m[o][c] -= k * m[r][c]; }
      }
      const fit = (h) => { const x = Math.log2(h); return m[0][3] / m[0][0] + (m[1][3] / m[1][1]) * x + (m[2][3] / m[2][2]) * x * x; };
      const sum = new Float64Array(121), weight = new Float64Array(121);
      for (const list of seen) {
        for (const [h, f, a] of list) {
          const x = place(f);
          for (let i = Math.max(0, Math.floor(x) - 4); i <= Math.min(120, Math.floor(x) + 5); i++) { const w = Math.exp(-(((i - x) / 1.5) ** 2)); sum[i] += w * (a - fit(h)); weight[i] += w; }
        }
      }
      for (let i = 0; i <= 120; i++) curve[i] = weight[i] > 1e-3 ? sum[i] / weight[i] : i ? curve[i - 1] : 0;
    }
    return (f) => read(curve, f);
  }

  // The sound's lasting colour: strength against frequency.
  function colour(model) {
    const bins = new Float64Array(96);
    const place = (f) => clamp(Math.round(Math.log2(f / 30) * 10), 0, 95);
    for (const p of model.partials) for (let i = 0; i < p.freq.length; i++) { const b = place(p.freq[i]); bins[b] = Math.max(bins[b], p.amp[i]); }
    return (f) => {
      const b = place(f);
      for (let d = 0; d < 96; d++) { const v = Math.max(bins[b - d] || 0, bins[b + d] || 0); if (v) return v; }
      return 1e-6;
    };
  }
  // How long until it has fallen to a tenth of its loudest.
  function lasts(model) {
    const level = new Float64Array(model.frames + 1);
    for (const p of model.partials) for (let i = 0; i < p.amp.length; i++) level[p.start + i] += p.amp[i];
    let top = 0, peak = 0, end = model.frames;
    level.forEach((v, k) => { if (v > top) { top = v; peak = k; } });
    for (let k = peak; k <= model.frames; k++) if (level[k] < top * 0.1) { end = k; break; }
    return Math.max(4, end - peak);
  }

  // The note `pitch` made from real notes: refs [{ pitch, model }]. The nearest one gives the sound and
  // its shape in time; each harmonic is made as much louder or quieter as the body learnt from them all
  // is at its new frequency. With only one note the body can't be told apart, so the colour is held part
  // way where it was. How fast notes die away is taken from the next nearest.
  function natural(refs, pitch) {
    const sorted = [...refs].sort((x, y) => Math.abs(x.pitch - pitch) - Math.abs(y.pitch - pitch));
    const near = sorted[0], other = sorted.find((r) => Math.abs(r.pitch - near.pitch) > 0.5);
    const semis = pitch - near.pitch, ratio = 2 ** (semis / 12), f0 = 440 * 2 ** ((near.pitch - 69) / 12);
    if (Math.abs(semis) < 0.01) return near.model;
    let shape, strength, faster = 2 ** (semis / 36);
    if (other) {
      const known = body(refs);
      shape = known; strength = 1;
      faster = (lasts(near.model) / lasts(other.model)) ** clamp(semis / (other.pitch - near.pitch), -0.6, 1);
    } else {
      const tone = colour(near.model);
      shape = (f) => Math.log(tone(f)); strength = 0.5;
    }
    const partials = near.model.partials.map((p) => ({
      start: p.start, phase: p.phase, freq: Float32Array.from(p.freq, (f) => f * ratio),
      amp: Float32Array.from(p.amp, (v, i) => v * clamp(Math.exp((shape(p.freq[i] * ratio) - shape(p.freq[i])) * strength), 0.05, 12)),
    }));
    // Sooner or later in time: frames are squeezed or spread.
    const squeeze = clamp(faster, 0.4, 2.5), frames = Math.ceil(near.model.frames / squeeze) + 1;
    const timed = squeeze === 1 ? partials : partials.map((p) => {
      const start = Math.round(p.start / squeeze), count = Math.max(1, Math.round(p.freq.length / squeeze));
      const pick = (a) => Float32Array.from({ length: count }, (_, i) => a[Math.min(a.length - 1, Math.round(i * squeeze))]);
      return { start, phase: p.phase, freq: pick(p.freq), amp: pick(p.amp) };
    }).filter((p) => p.start + p.freq.length <= frames);
    return { sr: near.model.sr, length: Math.round(near.model.length / squeeze), frames, noise: near.model.noise, partials: timed, f0: f0 * ratio };
  }

  const api = { ENGINES, EXTRA, settingsOf, analyse, fundamental, midiOf, render, natural, fresh, PARAMS, valueAt, unit, fromUnit, H };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Resynth = api;
})(this);
