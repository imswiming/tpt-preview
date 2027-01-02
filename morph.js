// The morph synth: a recording taken apart into partials (sine tracks), transients, noise and what is
// left over, and put back together with each part changed. No page code here: the page, its worker and
// the tests all run this file.
//
// With nothing changed the recording itself is what plays, and the four parts add up to it (the
// leftover is the recording less the other three). As settings move away the leftover, which cannot
// follow them, fades out.
(function (root) {
  'use strict';

  const Inst = () => root.MorphInst || require('./morphinst.js');
  const TAU = Math.PI * 2, N = 4096, HOP = 512, NN = 2048, NH = 512, BANDS = 64, MOST = 30; // seconds

  // ------------------------------------------------------------------ FFT
  const plans = new Map();
  function plan(n) {
    let p = plans.get(n);
    if (p) return p;
    const rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((TAU * i) / n); sin[i] = Math.sin((TAU * i) / n); }
    const win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / n));
    plans.set(n, (p = { rev, cos, sin, win }));
    return p;
  }
  function fft(re, im, inverse) {
    const n = re.length, { rev, cos, sin } = plan(n);
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let from = 0; from < n; from += size) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step], wi = sign * sin[k * step], a = from + k, b = a + half;
          const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  function random(seed) {
    let s = seed % 2147483646 || 1;
    return () => (s = (s * 48271) % 2147483647) / 2147483647;
  }

  // ------------------------------------------------------------------ analysis

  // The peaks of each frame: frequency (Hz), amplitude and phase at the frame's middle.
  function peaks(x, sr, progress) {
    const frames = Math.floor(x.length / HOP) + 2, { win } = plan(N), out = [];
    const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2);
    let sum = 0;
    for (const w of win) sum += w;
    let top = 1e-9;
    for (const v of x) top = Math.max(top, Math.abs(v));
    const floor = top * 10 ** (-70 / 20);
    for (let f = 0; f < frames; f++) {
      const centre = f * HOP;
      // (Turned so the middle of the window is at time 0: the phase read is the phase there.)
      for (let i = 0; i < N; i++) {
        const j = centre - N / 2 + i, v = j >= 0 && j < x.length ? x[j] * win[i] : 0;
        const to = (i + N / 2) % N;
        re[to] = v; im[to] = 0;
      }
      fft(re, im);
      for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
      const found = [];
      for (let k = 2; k < N / 2 - 2; k++) {
        const m = mag[k];
        if (m <= mag[k - 1] || m < mag[k + 1] || (2 * m) / sum < floor || m <= mag[k - 2] || m < mag[k + 2]) continue;
        const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m + 1e-12), c = Math.log(mag[k + 1] + 1e-12);
        const d = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * b + c || 1e-12)));
        found.push({ f: ((k + d) * sr) / N, a: (2 * Math.exp(b - 0.25 * (a - c) * d)) / sum, p: Math.atan2(im[k], re[k]) });
      }
      found.sort((p, q) => q.a - p.a);
      out.push(found.slice(0, 100).filter((p) => p.f > 25).sort((p, q) => p.f - q.f));
      if (progress && !(f & 63)) progress((0.5 * f) / frames);
    }
    return out;
  }

  // Peaks joined from frame to frame into tracks; those that only flicker are dropped (they are noise).
  function track(frames) {
    let next = 1, last = [];
    const length = new Map();
    for (const frame of frames) {
      const pairs = [];
      for (const p of frame) {
        for (const q of last) {
          const d = Math.abs(p.f - q.f), most = Math.max(12, q.f * 0.03);
          if (d <= most) pairs.push([d / most, p, q]);
        }
      }
      pairs.sort((a, b) => a[0] - b[0]);
      const taken = new Set();
      for (const [, p, q] of pairs) if (!p.id && !taken.has(q.id)) { p.id = q.id; taken.add(q.id); }
      for (const p of frame) { p.id = p.id || next++; length.set(p.id, (length.get(p.id) || 0) + 1); }
      last = frame;
    }
    return frames.map((frame) => {
      const kept = frame.filter((p) => length.get(p.id) >= 4);
      return {
        f: Float32Array.from(kept, (p) => p.f), a: Float32Array.from(kept, (p) => p.a),
        p: Float32Array.from(kept, (p) => p.p), id: Int32Array.from(kept, (p) => p.id),
      };
    });
  }

  // The partials as they were found: phase follows each track exactly (McAulay and Quatieri).
  function asFound(frames, length, sr) {
    const out = new Float32Array(length), w = TAU / sr;
    for (let i = 0; i < frames.length - 1; i++) {
      const A = frames[i], B = frames[i + 1], from = i * HOP, to = Math.min(length, from + HOP);
      if (from >= length) break;
      const there = new Map(), used = new Set();
      for (let k = 0; k < B.id.length; k++) there.set(B.id[k], k);
      for (let k = 0; k < A.id.length; k++) {
        const j = there.get(A.id[k]);
        const w1 = A.f[k] * w, p1 = A.p[k], a1 = A.a[k];
        const w2 = j === undefined ? w1 : B.f[j] * w, p2 = j === undefined ? p1 + w1 * HOP : B.p[j], a2 = j === undefined ? 0 : B.a[j];
        if (j !== undefined) used.add(j);
        const T = HOP, M = Math.round((p1 + w1 * T - p2 + ((w2 - w1) * T) / 2) / TAU), d = p2 - p1 - w1 * T + TAU * M;
        const al = (3 / (T * T)) * d - (w2 - w1) / T, be = (-2 / (T * T * T)) * d + (w2 - w1) / (T * T);
        for (let n = from, t = 0; n < to; n++, t++) out[n] += (a1 + ((a2 - a1) * t) / T) * Math.cos(p1 + t * (w1 + t * (al + t * be)));
      }
      for (let j = 0; j < B.id.length; j++) { // born here: fades in, running back from its phase
        if (used.has(j)) continue;
        const w2 = B.f[j] * w, p1 = B.p[j] - w2 * HOP, a2 = B.a[j];
        for (let n = from, t = 0; n < to; n++, t++) out[n] += ((a2 * t) / HOP) * Math.cos(p1 + w2 * t);
      }
    }
    return out;
  }

  // The note under a frame's partials, or 0.
  function fundamental(frame) {
    const { f, a } = frame;
    if (!f.length) return 0;
    const loud = [...f.keys()].sort((i, j) => a[j] - a[i]).slice(0, 5);
    let best = 0, score = 0;
    for (const i of loud) {
      for (let d = 1; d <= 5; d++) {
        const c = f[i] / d;
        if (c < 40) break;
        let s = 0;
        for (let k = 0; k < f.length; k++) {
          const h = f[k] / c, n = Math.round(h);
          if (n >= 1 && n <= 24 && Math.abs(h - n) < 0.03 * Math.min(n, 3)) s += a[k] / (1 + 0.08 * (n - 1));
        }
        s *= 1 - 0.04 * (d - 1);
        if (s > score) { score = s; best = c; }
      }
    }
    return best;
  }

  // Where things are struck.
  function onsetsOf(x, sr) {
    const n = 1024, hop = 256, { win } = plan(n), re = new Float64Array(n), im = new Float64Array(n);
    let last = new Float64Array(n / 2);
    const flux = [];
    for (let at = -n / 2; at < x.length - n / 2; at += hop) {
      for (let i = 0; i < n; i++) { const j = at + i; re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; im[i] = 0; }
      fft(re, im);
      const now = new Float64Array(n / 2);
      let up = 0;
      for (let k = 1; k < n / 2; k++) { now[k] = Math.log1p(20 * Math.hypot(re[k], im[k])); if (now[k] > last[k]) up += now[k] - last[k]; }
      flux.push(up);
      last = now;
    }
    const most = Math.max(1e-9, ...flux), found = [];
    for (let i = 0; i < flux.length; i++) {
      const near = flux.slice(Math.max(0, i - 24), i + 25).sort((a, b) => a - b), middle = near[near.length >> 1];
      if (flux[i] < middle * 1.7 + most * 0.08) continue;
      let peak = true;
      for (let j = Math.max(0, i - 8); j <= Math.min(flux.length - 1, i + 8); j++) if (flux[j] > flux[i] || (flux[j] === flux[i] && j < i)) { peak = false; break; }
      if (peak) found.push(Math.max(0, i * hop));
    }
    // The flux peaks as the window takes the attack in: the sample where it actually starts.
    return found.map((at) => {
      let best = at, rise = 0, before = 1e-6;
      for (let s = Math.max(0, at - 640); s < Math.min(x.length, at + 640); s += 64) {
        let e = 0;
        for (let i = s; i < Math.min(x.length, s + 64); i++) e += x[i] * x[i];
        const r = e - before;
        if (r > rise) { rise = r; best = s; }
        before = e;
      }
      return best;
    });
  }

  // How loud the noise is in each band, frame by frame (mean power of a Hann window's bins).
  const bandEdges = (() => {
    const edges = [1];
    for (let b = 1; b <= BANDS; b++) edges.push(Math.max(edges[b - 1] + 1, Math.round((NN / 2) ** (b / BANDS))));
    edges[BANDS] = NN / 2;
    return edges;
  })();
  function noiseBands(r) {
    const frames = Math.floor(r.length / NH) + 2, { win } = plan(NN), re = new Float64Array(NN), im = new Float64Array(NN);
    const out = new Float32Array(frames * BANDS);
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < NN; i++) { const j = f * NH - NN / 2 + i; re[i] = j >= 0 && j < r.length ? r[j] * win[i] : 0; im[i] = 0; }
      fft(re, im);
      for (let b = 0; b < BANDS; b++) {
        const lo = bandEdges[b], hi = Math.max(lo + 1, bandEdges[b + 1]);
        let p = 0;
        for (let k = lo; k < hi; k++) p += re[k] * re[k] + im[k] * im[k];
        out[f * BANDS + b] = p / (hi - lo);
      }
    }
    return out;
  }

  // Noise of those levels: `length` samples, where sample n is heard as the source is at time(n).
  function noiseFrom(bands, length, time, shape, seed) {
    const frames = bands.length / BANDS, out = new Float32Array(length), { win } = plan(NN);
    const re = new Float64Array(NN), im = new Float64Array(NN), rnd = random(seed || 7), level = new Float64Array(BANDS);
    for (let at = -NN + NH; at < length; at += NH) {
      const s = time(at + NN / 2);
      if (s === null) continue;
      const u = Math.max(0, Math.min(frames - 1, s / NH)), i = Math.floor(u), j = Math.min(frames - 1, i + 1), t = u - i;
      for (let b = 0; b < BANDS; b++) level[b] = bands[i * BANDS + b] * (1 - t) + bands[j * BANDS + b] * t;
      if (shape) shape(level, s);
      re.fill(0); im.fill(0);
      for (let b = 0; b < BANDS; b++) {
        const m = Math.sqrt(level[b]);
        if (!m) continue;
        for (let k = bandEdges[b]; k < bandEdges[b + 1]; k++) {
          const ph = rnd() * TAU;
          re[k] = m * Math.cos(ph); im[k] = m * Math.sin(ph);
          re[NN - k] = re[k]; im[NN - k] = -im[k];
        }
      }
      fft(re, im, true);
      // (Hann windows a quarter apart: this much keeps the level the analysis found.)
      for (let n = Math.max(0, -at); n < NN && at + n < length; n++) out[at + n] += re[n] * win[n] * 1.3333;
    }
    return out;
  }

  // The parts of one recording (one or two channels). The parts are of the middle (what both channels
  // share); the difference between the channels rides along beside them.
  function analyse(input, sr, progress = () => {}) {
    const most = Math.round(MOST * sr);
    const channels = input.slice(0, 2).map((c) => (c.length > most ? c.slice(0, most) : c)), length = channels[0].length;
    let x = channels[0], side = null;
    if (channels.length > 1) {
      const [l, r] = channels;
      x = Float32Array.from(l, (v, i) => (v + r[i]) / 2);
      side = Float32Array.from(l, (v, i) => (v - r[i]) / 2);
    }
    const frames = track(peaks(x, sr, progress));
    progress(0.55);
    const partials = asFound(frames, length, sr);
    progress(0.7);
    const onsets = onsetsOf(x, sr), trans = new Float32Array(length);
    const pre = Math.round(0.002 * sr), hold = Math.round(0.008 * sr), tail = Math.round(0.03 * sr);
    const window = new Float32Array(length);
    for (const at of onsets) {
      for (let i = -pre; i < hold + tail; i++) {
        const j = at + i;
        if (j < 0 || j >= length) continue;
        const w = i < 0 ? 1 + i / pre : i < hold ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (i - hold)) / tail);
        window[j] = Math.max(window[j], w);
      }
    }
    const rest = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      trans[i] = (x[i] - partials[i]) * window[i];
      rest[i] = x[i] - partials[i] - trans[i];
    }
    progress(0.8);
    const bands = noiseBands(rest);
    const noise = noiseFrom(bands, length, (n) => (n < length ? Math.max(0, n) : null), null, 11);
    const left = new Float32Array(length);
    let all = 0, noiseE = 0, transE = 0, partE = 0;
    for (let i = 0; i < length; i++) {
      left[i] = rest[i] - noise[i];
      all += x[i] * x[i]; noiseE += rest[i] * rest[i]; transE += trans[i] * trans[i]; partE += partials[i] * partials[i];
    }
    progress(0.9);
    const f0 = Float32Array.from(frames, fundamental);
    const steady = Float32Array.from(f0, (_, i) => { const near = [...f0.subarray(Math.max(0, i - 3), i + 4)].filter((v) => v).sort((a, b) => a - b); return near.length ? near[near.length >> 1] : 0; });
    const share = (e) => (all ? Math.round((100 * e) / all) : 0);
    const model = { sr, length, channels, data: x, side, frames, f0: steady, onsets, partials, trans, bands, noise, left, share: { partials: share(partE), transients: share(transE), noise: share(noiseE) } };
    progress(1);
    return model;
  }

  // How far below the recording the difference is when the four parts are added up again (dB).
  function nullTest(m) {
    let all = 0, off = 0;
    for (let i = 0; i < m.length; i++) {
      const made = Math.fround(m.partials[i] + m.trans[i] + m.noise[i] + m.left[i]);
      all += m.data[i] ** 2;
      off += (made - m.data[i]) ** 2;
    }
    return off ? 10 * Math.log10(off / all) : -Infinity;
  }

  // ------------------------------------------------------------------ settings
  // [key, label, group, min, max, default, step, unit]
  const P = [
    ['morph', 'A to B', 'Morph', 0, 1, 0, 0.001, ''],
    ['inst', 'New notes as an instrument', 'Instrument', 0, 1, 1, 1, ''],
    ['body', 'Body resonances', 'Instrument', 0, 2, 1, 0.01, ''],
    ['decayMul', 'Decay time', 'Instrument', 0.125, 8, 1, 0.001, '×', true],
    ['damping', 'High damping', 'Instrument', 0, 1.5, 0.35, 0.01, ''],
    ['inharm', 'Stiffness', 'Instrument', 0.125, 8, 1, 0.001, '×', true],
    ['vibKeep', 'Own vibrato', 'Instrument', 0, 1, 1, 0.01, ''],
    ['vibDepth', 'Added vibrato', 'Instrument', 0, 100, 0, 0.5, ' ct'],
    ['vibRate', 'Vibrato rate', 'Instrument', 1, 12, 5, 0.1, ' Hz'],
    ['velBright', 'Soft notes duller', 'Instrument', 0, 12, 5, 0.1, ' dB/oct'],
    ['wavetable', 'Use wavetable', 'Wavetable', 0, 1, 0, 0.01, ''],
    ['wtPos', 'Table position', 'Wavetable', 0, 1, 0.1, 0.001, ''],
    ['wtMove', 'Table travel', 'Wavetable', 0, 4, 0, 0.01, '/s'],
    ['transpose', 'Pitch', 'Partials', -36, 36, 0, 0.01, ' st'],
    ['formant', 'Formants', 'Partials', -24, 24, 0, 0.1, ' st'],
    ['keepForm', 'Keep formants', 'Partials', 0, 1, 1, 0.01, ''],
    ['stretch', 'Stretch', 'Partials', 0.7, 1.4, 1, 0.001, '×'],
    ['shift', 'Spacing shift', 'Partials', -500, 500, 0, 1, ' Hz'],
    ['odd', 'Odd', 'Partials', 0, 2, 1, 0.01, ''],
    ['even', 'Even', 'Partials', 0, 2, 1, 0.01, ''],
    ['wave', 'Wave (sine, tri, saw, square)', 'Partials', 0, 3, 0, 1, ''],
    ['waveAmt', 'Wave amount', 'Partials', 0, 1, 0, 0.01, ''],
    ['fm', 'FM depth', 'Partials', 0, 8, 0, 0.01, ''],
    ['fmRatio', 'FM ratio', 'Partials', 0.25, 8, 2, 0.01, ''],
    ['ring', 'Ring', 'Partials', 0, 1, 0, 0.01, ''],
    ['ringHz', 'Ring rate', 'Partials', 1, 2000, 200, 1, ' Hz'],
    ['voices', 'Unison voices', 'Partials', 1, 7, 1, 1, ''],
    ['detune', 'Detune', 'Partials', 0, 60, 15, 0.1, ' ct'],
    ['smear', 'Smear', 'Partials', 0, 1, 0, 0.01, ''],
    ['count', 'How many', 'Partials', 1, 100, 100, 1, ''],
    ['tilt', 'Brightness', 'Partials', -12, 12, 0, 0.1, ' dB/oct'],
    ['partLevel', 'Level', 'Partials', 0, 2, 1, 0.01, ''],
    ['noiseLevel', 'Level', 'Noise', 0, 4, 1, 0.01, ''],
    ['noiseColour', 'Colour', 'Noise', -12, 12, 0, 0.1, ' dB/oct'],
    ['noiseSmooth', 'Envelope smooth', 'Noise', 0, 1, 0, 0.01, ''],
    ['transLevel', 'Level', 'Transients', 0, 4, 1, 0.01, ''],
    ['transSharp', 'Sharpness', 'Transients', 0, 1, 0, 0.01, ''],
    ['transTime', 'Timing', 'Transients', -50, 200, 0, 1, ' ms'],
    ['transBright', 'Hardness', 'Transients', -18, 18, 0, 0.1, ' dB'],
    ['resLevel', 'Leftover', 'Leftover', 0, 1, 1, 0.01, ''],
    ['resAuto', 'Auto fade', 'Leftover', 0, 1, 1, 1, ''],
    ['speed', 'Speed (0 freezes)', 'Time', 0, 3, 1, 0.01, '×'],
    ['position', 'Position', 'Time', 0, 1, 0, 0.001, ''],
    ['fmBlend', 'FM instead of partials', 'FM approximation', 0, 1, 0, 0.01, ''],
    ['fmDepth', 'FM index', 'FM approximation', 0, 3, 1, 0.01, '×'],
    ['fmOp', 'Ratio (0 = fitted)', 'FM approximation', 0, 8, 0, 1, ''],
    ['attack', 'Attack', 'Amp', 0, 2, 0, 0.001, ' s'],
    ['release', 'Release', 'Amp', 0.005, 5, 0.08, 0.001, ' s'],
    ['gain', 'Volume', 'Amp', -36, 24, 0, 0.1, ' dB'],
    ['velSens', 'Velocity', 'Amp', 0, 1, 0.6, 0.01, ''],
    ['filtCut', 'Cutoff (20k = off)', 'Filter', 40, 20000, 20000, 1, ' Hz', true],
    ['filtRes', 'Resonance', 'Filter', 0, 1, 0, 0.01, ''],
    ['filtEnv', 'Follows brightness', 'Filter', -6, 6, 0, 0.1, ' oct'],
    ['resonMix', 'Amount', 'Body resonator', 0, 1, 0, 0.01, ''],
    ['resonDecay', 'Ring', 'Body resonator', 0.05, 6, 0.8, 0.01, ' s', true],
    ['resonTune', 'Tune', 'Body resonator', -24, 24, 0, 0.1, ' st'],
    ['dlyMix', 'Mix', 'Echo', 0, 1, 0, 0.01, ''],
    ['dlyTime', 'Time', 'Echo', 20, 1500, 320, 1, ' ms', true],
    ['dlyFb', 'Feedback', 'Echo', 0, 0.9, 0.35, 0.01, ''],
    ['revMix', 'Mix', 'Room', 0, 1, 0, 0.01, ''],
    ['revTime', 'Tail', 'Room', 0.2, 12, 2, 0.01, ' s', true],
    ['revTone', 'High cut', 'Room', 1000, 16000, 6000, 10, ' Hz', true],
  ].map(([key, label, group, min, max, def, step, unit, log]) => ({ key, label, group, min, max, def, step, unit, log: !!log }));
  const BY_KEY = Object.fromEntries(P.map((p) => [p.key, p]));
  // A stage switched off: parts of the sound are silenced, everything else goes back to doing nothing.
  const SILENCES = { Partials: 'partLevel', Noise: 'noiseLevel', Transients: 'transLevel', Leftover: 'resLevel' };
  // The settings for one note: its curves across the keyboard, stages switched off, and how hard it
  // was struck.
  function effective(set, semis, velocity = 1) {
    const v = valuesOf(set.values), note = (set.root ?? 60) + semis;
    for (const [key, points] of Object.entries(set.curves || {})) {
      const p = BY_KEY[key];
      if (!p || !points.length) continue;
      const add = Inst().curveAt(points, note);
      if (!add) continue;
      const to = p.log ? v[key] * 2 ** add : v[key] + add;
      v[key] = Math.max(p.min, Math.min(p.max, to));
    }
    for (const group of Object.keys(set.off || {})) {
      if (!set.off[group]) continue;
      if (SILENCES[group]) v[SILENCES[group]] = 0;
      else for (const p of P) if (p.group === group) v[p.key] = p.key === 'inst' ? 0 : p.def;
    }
    if (velocity !== 1) {
      const soft = Math.max(0, Math.min(1, velocity)) - 1;
      v.velTilt = v.velBright * soft; // (softer: duller above the fundamental, which keeps its place)
      v.transBright += v.velBright * soft * 2;
      v.gain += 20 * Math.log10(Math.max(0.02, 1 + v.velSens * soft));
    }
    return v;
  }
  const DEFAULTS = Object.fromEntries(P.map((p) => [p.key, p.def]));
  const valuesOf = (v) => ({ ...DEFAULTS, ...v });

  // How far the settings are from the recording as it is, for the leftover: 1 and over, none of it.
  function departure(v, semis) {
    return Math.min(1, Math.abs(v.transpose + semis)) + Math.abs(v.formant) / 3 + Math.abs(v.stretch - 1) / 0.05 + Math.abs(v.shift) / 30
      + Math.abs(v.odd - 1) + Math.abs(v.even - 1) + v.waveAmt * 2 + v.fm + v.ring * 2 + (v.voices > 1 ? v.detune / 10 : 0) + v.smear * 2
      + (100 - v.count) / 30 + Math.abs(v.tilt) / 3 + Math.abs(v.velTilt || 0) / 3 + v.fmBlend * 2 + Math.abs(v.speed - 1) * 20 + v.position * 20
      + Math.abs(v.noiseLevel - 1) + Math.abs(v.noiseColour) / 3 + v.noiseSmooth + Math.abs(v.partLevel - 1) + Math.abs(v.transLevel - 1) + v.transSharp + Math.abs(v.transTime) / 20;
  }
  // Nothing of the sound is changed (its loudness may be): the recording itself can be played.
  const untouched = (v, semis, mode) => (v.morph === 0 || v.morph === 1) && semis === 0 && v.resLevel === 1 && mode !== 'loop' && departure(v, 0) === 0
    && v.wavetable === 0 && v.vibKeep === 1 && !v.vibDepth && v.decayMul === 1 && v.inharm === 1 && !v.transBright && !Inst().hasEffects(v);
  // The partials are as they were found, so the found layer itself (with its phases) can be used.
  const partialsPlain = (v, semis) => v.transpose + semis === 0 && v.speed === 1 && v.position === 0 && !v.formant && v.stretch === 1 && !v.shift
    && v.odd === 1 && v.even === 1 && !v.waveAmt && !v.fm && (v.voices === 1 || !v.detune) && !v.smear && v.count === 100 && !v.tilt && !v.velTilt
    && v.wavetable === 0 && v.vibKeep === 1 && !v.vibDepth && v.decayMul === 1 && v.inharm === 1;

  // ------------------------------------------------------------------ FM approximation
  function bessel(k, x) {
    let term = 1;
    for (let i = 1; i <= k; i++) term *= x / 2 / i;
    let sum = term;
    for (let m = 1; m < 30; m++) { term *= -(x * x) / 4 / (m * (m + k)); sum += term; }
    return sum;
  }
  const HARMS = 16, RATIOS = [1, 2, 3, 4], INDEXES = 25; // indexes 0..6 in quarters
  let shapes = null;
  function fmShapes() {
    if (shapes) return shapes;
    shapes = [];
    for (const ratio of RATIOS) {
      for (let q = 0; q < INDEXES; q++) {
        const index = q / 4, s = new Float64Array(HARMS);
        for (let k = -14; k <= 14; k++) {
          const h = 1 + k * ratio, at = Math.abs(h);
          if (at < 1 || at > HARMS) continue;
          const j = bessel(Math.abs(k), index) * (k < 0 && k % 2 ? -1 : 1);
          s[at - 1] += h < 0 ? -j : j;
        }
        let size = 0;
        for (let i = 0; i < HARMS; i++) { s[i] = Math.abs(s[i]); size += s[i] * s[i]; }
        size = Math.sqrt(size) || 1;
        shapes.push({ ratio, index, s: s.map((x) => x / size) });
      }
    }
    return shapes;
  }
  // For each frame the two-operator pair whose spectrum is nearest the harmonics found there.
  function fmFit(m) {
    if (m.fm) return m.fm;
    const table = fmShapes();
    let prev = table[0];
    m.fm = m.frames.map((frame, i) => {
      const f0 = m.f0[i], harm = new Float64Array(HARMS);
      let power = 0;
      for (let k = 0; k < frame.f.length; k++) {
        power += frame.a[k] ** 2;
        const h = f0 ? Math.round(frame.f[k] / f0) : 0;
        if (h >= 1 && h <= HARMS) harm[h - 1] = Math.max(harm[h - 1], frame.a[k]);
      }
      let best = prev, score = -1;
      for (const s of table) {
        let d = 0;
        for (let h = 0; h < HARMS; h++) d += s.s[h] * harm[h];
        if (s.ratio === prev.ratio) d *= 1.05; // (no jumping about)
        if (d > score) { score = d; best = s; }
      }
      prev = best;
      return { f0, amp: Math.sqrt(power), ratio: best.ratio, index: best.index };
    });
    return m.fm;
  }

  // ------------------------------------------------------------------ synthesis

  // The frame's partials as the settings have them: [{ key, f, a }].
  function partialsAt(m, at, v, smear) {
    const i = Math.max(0, Math.min(m.frames.length - 1, Math.round(at))), frame = m.frames[i], f0 = m.f0[i];
    let f = frame.f, a = frame.a;
    if (smear) {
      const span = Math.round(smear * 24), sum = new Map();
      for (let j = Math.max(0, i - span); j <= Math.min(m.frames.length - 1, i + span); j++) {
        const g = m.frames[j];
        for (let k = 0; k < g.id.length; k++) { const s = sum.get(g.id[k]) || [0, 0]; s[0] += g.a[k]; s[1] += g.a[k] * g.f[k]; sum.set(g.id[k], s); }
      }
      const list = [...sum].map(([id, [amp, fa]]) => ({ id, f: fa / amp, a: amp / (2 * span + 1) })).sort((p, q) => q.a - p.a).slice(0, 100);
      return list.map((p) => ({ key: p.id, f: p.f, a: p.a, h: f0 ? Math.round(p.f / f0) : 0 }));
    }
    return Array.from(f, (hz, k) => ({ key: frame.id[k], f: hz, a: a[k], h: f0 ? Math.round(hz / f0) : 0 }));
  }

  // The two sounds' partials matched (by harmonic, else by nearness) and mixed.
  function between(A, B, t) {
    const out = [], used = new Set(), byH = new Map();
    B.forEach((p, i) => { if (p.h && (!byH.has(p.h) || B[byH.get(p.h)].a < p.a)) byH.set(p.h, i); });
    const done = new Set();
    for (const p of A) {
      let j = p.h && !done.has(p.h) ? byH.get(p.h) : undefined;
      if (p.h) done.add(p.h);
      if (j === undefined && !p.h) {
        let near = p.f * 0.06;
        B.forEach((q, i) => { if (!used.has(i) && !q.h && Math.abs(q.f - p.f) < near) { near = Math.abs(q.f - p.f); j = i; } });
      }
      if (j !== undefined && !used.has(j)) {
        used.add(j);
        const q = B[j];
        out.push({ key: p.h ? `h${p.h}` : `a${p.key}`, f: p.f ** (1 - t) * q.f ** t, a: p.a * (1 - t) + q.a * t, h: p.h });
      } else out.push({ key: `a${p.key}`, f: p.f, a: p.a * (1 - t), h: p.h });
    }
    B.forEach((q, i) => { if (!used.has(i)) out.push({ key: `b${q.key}`, f: q.f, a: q.a * t, h: q.h }); });
    return out;
  }

  // The spectrum's outline through a frame's partials.
  function outline(list) {
    const s = [...list].sort((p, q) => p.f - q.f);
    return (f) => {
      if (!s.length) return 0;
      if (f <= s[0].f) return s[0].a * Math.max(0, f / s[0].f);
      let lo = 0, hi = s.length - 1;
      if (f >= s[hi].f) return s[hi].a * Math.max(0, 1 - (f - s[hi].f) / (s[hi].f * 0.25));
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid].f <= f) lo = mid; else hi = mid; }
      const t = (f - s[lo].f) / (s[hi].f - s[lo].f || 1);
      return s[lo].a * (1 - t) + s[hi].a * t;
    };
  }

  // `played`: the instrument model has already moved the partials to their pitch and levels.
  function changed(list, v, ratio, played) {
    if (played) ratio = 1;
    const F = 2 ** (v.formant / 12), env = !played && (v.formant || (ratio !== 1 && v.keepForm)) ? outline(list) : null;
    let out = list;
    if (v.count < 100) out = [...list].sort((p, q) => q.a - p.a).slice(0, v.count);
    return out.map((p) => {
      let f = p.f * ratio;
      let a = p.a;
      if (env) {
        const plain = v.formant ? env(p.f / F) : p.a;
        const kept = env(f / F);
        const k = ratio !== 1 ? v.keepForm : 0;
        a = plain * (1 - k) + kept * k;
      }
      if (v.stretch !== 1) {
        const base = (p.h ? p.f / p.h : 110) * ratio;
        f = base * (f / base) ** v.stretch;
      }
      f += v.shift;
      if (p.h) a *= p.h % 2 ? v.odd : v.even;
      if (v.tilt) a *= 10 ** ((v.tilt * Math.log2(Math.max(20, f) / 1000)) / 20);
      if (v.velTilt) a *= 10 ** ((v.velTilt * Math.log2(p.h || Math.max(1, f / 200))) / 20);
      return { key: p.key, f, a: a * v.partLevel };
    });
  }

  const WAVE_PARTS = [null, [[3, -1 / 9], [5, 1 / 25], [7, -1 / 49]], [[2, 1 / 2], [3, 1 / 3], [4, 1 / 4], [5, 1 / 5], [6, 1 / 6], [7, 1 / 7]], [[3, 1 / 3], [5, 1 / 5], [7, 1 / 7], [9, 1 / 9]]];

  // Partials played from a list at each step. `at(n)` is the source sample heard at output sample n
  // (null: the sound has ended there).
  function additive(A, B, v, ratio, length, sr, at, played) {
    const out = new Float32Array(length), phases = new Map(), nyq = sr * 0.48;
    let old = new Map();
    const voices = Math.round(v.voices), spread = Array.from({ length: voices }, (_, k) => (voices === 1 ? 1 : 2 ** (((k / (voices - 1)) * 2 - 1) * v.detune / 1200)));
    const norm = 1 / Math.sqrt(voices), extra = v.waveAmt && WAVE_PARTS[Math.round(v.wave)];
    const rnd = random(23);
    for (let from = 0; from < length; from += HOP) {
      const s = at(from + HOP);
      let list = [];
      if (s !== null) {
        const ua = s / HOP, t = (from + HOP) / sr;
        const of = (m, u) => {
          let found = partialsAt(m, u, v, v.smear);
          if (!played && v.wavetable === 0) return found;
          const inst = Inst().estimate(m), f0 = m.f0[Math.max(0, Math.min(m.f0.length - 1, Math.round(u)))];
          if (v.wavetable) found = Inst().wavetable(inst, found, v, t, f0);
          // (Past the end of the recording, what is left goes on dying away.)
          const over = u - inst.last;
          if (played && !inst.sustains && over > 0) {
            found = partialsAt(m, inst.last, v, v.smear).map((p) => {
              const T = inst.harm[p.h]?.t60 ?? inst.t60;
              return { ...p, a: p.a * 10 ** (-3 * ((over * HOP) / m.sr) / (T === Infinity ? 0.5 : T)) };
            });
          }
          return played ? Inst().repitch(inst, found, v, ratio, t, f0) : found;
        };
        if (!B || v.morph <= 0) list = of(A, ua);
        else if (v.morph >= 1) list = of(B, (ua * B.length) / A.length);
        else list = between(of(A, ua), of(B, (ua * B.length) / A.length), v.morph);
        list = changed(list, v, ratio, played);
        if (v.vibDepth) {
          const bend = 2 ** ((v.vibDepth * Math.sin(TAU * v.vibRate * t) * Math.min(1, t * 3)) / 1200);
          for (const p of list) p.f *= bend;
        }
        if (extra && list.length > 50) list = list.sort((p, q) => q.a - p.a).slice(0, 50);
      }
      const now = new Map();
      for (const p of list) now.set(p.key, p);
      const to = Math.min(length, from + HOP), n = to - from;
      for (const key of new Set([...old.keys(), ...now.keys()])) {
        const p = old.get(key), q = now.get(key);
        const f1 = p ? p.f : q.f, f2 = q ? q.f : p.f, a1 = p ? p.a : 0, a2 = q ? q.a : 0;
        if (f2 > nyq || f2 < 10 || (a1 < 1e-6 && a2 < 1e-6)) continue;
        for (let u = 0; u < voices; u++) {
          const name = voices === 1 ? key : `${key}:${u}`;
          let ph = phases.get(name);
          if (ph === undefined) ph = voices === 1 ? 0 : rnd() * TAU;
          let w = (TAU * f1 * spread[u]) / sr, a = a1 * norm;
          const dw = ((TAU * f2 * spread[u]) / sr - w) / n, da = (a2 * norm - a) / n;
          const mod = v.fm ? v.fm : 0, R = v.fmRatio;
          for (let i = from; i < to; i++) {
            const x = mod ? ph + mod * Math.sin(ph * R) : ph;
            let y = Math.sin(x);
            if (extra) {
              for (const [k, amp] of extra) if (f2 * k < nyq) y += v.waveAmt * amp * Math.sin(x * k);
            }
            out[i] += a * y;
            ph += w; w += dw; a += da;
          }
          // (Kept within a turn that both the ratio and the harmonics come round on.)
          phases.set(name, ph % (TAU * 100));
        }
      }
      old = now;
    }
    return out;
  }

  function fmLayer(A, B, v, ratio, length, sr, at) {
    const out = new Float32Array(length), fitA = fmFit(A), fitB = B && fmFit(B);
    let pc = 0, pm = 0, f1 = 0, a1 = 0, i1 = 0;
    for (let from = 0; from < length; from += HOP) {
      const s = at(from + HOP);
      let f = f1, a = 0, index = i1, op = 1;
      if (s !== null) {
        const ua = s / HOP, pick = (fit, u) => fit[Math.max(0, Math.min(fit.length - 1, Math.round(u)))];
        const x = pick(fitA, ua), y = fitB ? pick(fitB, (ua * B.length) / A.length) : x, t = fitB ? v.morph : 0;
        const fx = x.f0 || y.f0, fy = y.f0 || x.f0;
        if (fx) f = fx ** (1 - t) * fy ** t * ratio;
        a = fx ? x.amp * (1 - t) + y.amp * t : 0;
        index = (x.index * (1 - t) + y.index * t) * v.fmDepth;
        op = v.fmOp || (t < 0.5 ? x.ratio : y.ratio);
      }
      const to = Math.min(length, from + HOP), n = to - from;
      if (!f1) { f1 = f; i1 = index; }
      for (let i = from; i < to; i++) {
        const t = (i - from) / n;
        out[i] = (a1 + (a - a1) * t) * v.partLevel * Math.sin(pc + (i1 + (index - i1) * t) * Math.sin(pm));
        const w = (TAU * (f1 + (f - f1) * t)) / sr;
        pc += w; pm += w * op;
      }
      pc %= TAU; pm %= TAU * 1000;
      f1 = f; a1 = a; i1 = index;
    }
    return out;
  }

  // The parts of one sound (weighted) added to `out`.
  function addParts(out, m, weight, v, semis, at, sr, dep, seed) {
    const length = out.length;
    // The noise.
    if (v.noiseLevel * weight > 0) {
      let prev = null;
      const noise = noiseFrom(m.bands, length, at, (level) => {
        for (let b = 0; b < BANDS; b++) {
          if (v.noiseColour) {
            const hz = (bandEdges[b] * m.sr) / NN;
            level[b] *= 10 ** ((v.noiseColour * Math.log2(Math.max(20, hz) / 1000)) / 10);
          }
          if (v.noiseSmooth && prev) level[b] = level[b] * (1 - v.noiseSmooth * 0.97) + prev[b] * v.noiseSmooth * 0.97;
        }
        prev = level.slice();
      }, seed);
      const g = v.noiseLevel * weight;
      for (let i = 0; i < length; i++) out[i] += g * noise[i];
    }
    // The transients: each at its time in the stretched sound, itself at its own speed.
    if (v.transLevel * weight > 0) {
      const g = v.transLevel * weight, move = Math.round((v.transTime / 1000) * sr);
      const pre = Math.round(0.002 * m.sr), most = Math.round(0.038 * m.sr), tau = (0.002 + (1 - v.transSharp) * 0.06) * m.sr;
      const speed = v.speed || 0, start = v.position * m.length;
      // An instrument's strike is not transposed; moving the recording, a higher note is struck higher.
      const pitch = v.inst ? 1 : 2 ** (semis / 48), hard = 10 ** (v.transBright / 20), k = 1 - Math.exp((-TAU * 2000) / m.sr);
      let low = 0;
      m.onsets.forEach((onset, n) => {
        if (onset < start - 1 || (!speed && onset > start + m.length * 0.02)) return;
        const end = n + 1 < m.onsets.length ? m.onsets[n + 1] - pre : m.length;
        const where = Math.round(speed ? (onset - start) / speed : 0) + move;
        for (let i = -pre; i < most && onset + i < end; i++) {
          const u = onset + i * pitch, j = Math.floor(u), to = where + i;
          if (to < 0 || to >= length || j < 0 || j + 1 >= m.length) continue;
          let y = m.trans[j] + (m.trans[j + 1] - m.trans[j]) * (u - j);
          if (v.transSharp && i > 0) y *= Math.exp(-i / tau);
          if (v.transBright) { low += k * (y - low); y = low + (y - low) * hard; }
          out[to] += g * y;
        }
      });
    }
    // The leftover.
    const keep = v.resLevel * (v.resAuto ? Math.max(0, 1 - dep) : 1) * weight;
    if (keep > 0) {
      const ratio = 2 ** ((v.transpose + semis) / 12);
      for (let i = 0; i < length; i++) {
        const s = at(i);
        if (s === null) continue;
        const u = v.resAuto ? s : s * (v.speed === 1 ? ratio : 1), j = Math.floor(u);
        if (j < 0 || j >= m.length) continue;
        out[i] += keep * m.left[j];
      }
    }
  }

  // One note. `A` and `B` are analysed sounds (B may be missing), `set` is { values, mode, loop },
  // `semis` the note's distance from the root, `held` how long it is held (samples).
  // Returns [left] or [left, right].
  function render(A, B, set, semis, held, sr, velocity = 1) {
    const v = effective(set, semis, velocity), mode = set.mode || 'once';
    const m = !B || v.morph < 0.5 ? A : B;
    if (untouched(v, semis, mode) && sr === m.sr && (mode === 'once' || held <= m.length + 2 || !Inst().estimate(m).sustains)) return finish(m.channels, null, v, mode, held, sr, m.length);
    const speed = v.speed, start = v.position * A.length;
    const rel = Math.round(v.release * sr);
    let natural = speed ? Math.ceil(((m.length - start) / speed) * (sr / A.sr)) : Math.round(A.sr ? m.length : sr);
    // Is this note made by the instrument model (another pitch, or the model asked to act)?
    const played = !!v.inst && (semis + v.transpose !== 0 || v.vibKeep < 1 || v.decayMul !== 1 || v.inharm !== 1);
    const inst = played || mode === 'gate' || Inst().hasEffects(v) ? Inst().estimate(m) : null;
    // A key held longer than a sustained recording goes back and forth over its steady part.
    const holds = mode === 'gate' && speed && inst && inst.sustains && held > natural;
    // A dying one slowed down (a low note) rings on past the end of the recording.
    if (played && !inst.sustains && v.decayMul > 1) natural = Math.round(natural * Math.min(4, v.decayMul));
    const most = 30 * sr;
    let length = mode === 'once' && speed ? natural : Math.min(most, held + rel);
    if (mode === 'gate' && speed && !holds) length = Math.min(length, natural);
    length = Math.max(1, Math.min(most, length));
    const [ls, le] = loopPoints(set, A);
    const at = (n) => {
      let s = start + n * speed * (A.sr / sr);
      if (mode === 'loop' && speed && s >= le && le > ls) s = ls + ((s - ls) % (le - ls));
      if (holds) {
        const [a, b] = inst.loop;
        if (s > b && b > a) { const over = (s - b) % (2 * (b - a)); s = over < b - a ? b - over : a + over - (b - a); }
      }
      if (played && !inst.sustains && s >= A.length && n < length) return s;
      return s < A.length ? Math.max(0, s) : null;
    };
    const out = new Float32Array(length);
    const ratio = 2 ** ((v.transpose + semis) / 12);
    const dep = departure(v, semis);
    if (v.fmBlend < 1) {
      const found = (!B || v.morph === 0 || v.morph === 1) && m.sr === sr && mode !== 'loop' && !holds && partialsPlain(v, semis);
      const y = found ? m.partials : additive(A, B, v, ratio, length, sr, at, played);
      const g = (1 - v.fmBlend) * (found ? v.partLevel : 1);
      for (let i = 0, n = Math.min(length, y.length); i < n; i++) out[i] += g * y[i];
    }
    if (v.fmBlend > 0) {
      const y = fmLayer(A, B, v, ratio, length, sr, at);
      for (let i = 0; i < length; i++) out[i] += v.fmBlend * y[i];
    }
    if (v.ring) {
      const w = (TAU * v.ringHz) / sr;
      for (let i = 0; i < length; i++) out[i] *= 1 - v.ring + v.ring * Math.sin(w * i);
    }
    // At the very start or end of the morph only that sound's other parts are heard.
    const t = B ? v.morph : 0;
    if (t < 1) addParts(out, A, 1 - t, v, semis, at, sr, dep + t * 4, 11);
    if (t > 0) addParts(out, B, t, v, semis, (n) => { const s = at(n); return s === null ? null : (s * B.length) / A.length; }, sr, dep + (1 - t) * 4, 13);
    let side = null;
    if (m.side) { // the stereo width goes where the sound's own time goes, and with the leftover
      const keep = Math.max(0, 1 - dep) * (v.resAuto ? 1 : v.resLevel);
      if (keep > 0) { side = new Float32Array(length); for (let i = 0; i < length; i++) { const s = at(i); if (s !== null && s < m.length) side[i] = keep * m.side[Math.floor(s)]; } }
    }
    const done = finish([out], side, v, mode, held, sr, length);
    if (!Inst().hasEffects(v)) return done;
    return Inst().effects(done, v, sr, inst, (i) => { const s = at(i); return inst.bright[Math.max(0, Math.min(inst.bright.length - 1, Math.round((s ?? A.length) / HOP)))] || 0; });
  }
  const loopPoints = (set, A) => {
    const [a, b] = set.loop || [0.3, 0.7];
    return [Math.round(Math.min(a, b) * A.length), Math.round(Math.max(a, b) * A.length)];
  };

  // Volume, attack, release and stereo.
  function finish(channels, side, v, mode, held, sr, length) {
    const gate = mode !== 'once', rel = Math.max(1, Math.round(v.release * sr)), att = Math.round(v.attack * sr);
    const n = gate ? Math.min(length, held + rel) : length, g = 10 ** (v.gain / 20);
    const shape = (ch) => {
      const out = Float32Array.from(ch.subarray(0, n));
      if (g !== 1) for (let i = 0; i < n; i++) out[i] *= g;
      for (let i = 0; i < Math.min(att, n); i++) out[i] *= i / att;
      if (gate) for (let i = held; i < n; i++) { const left = Math.max(0, 1 - (i - held) / rel); out[i] *= v.inst ? left * 10 ** (-1.5 * (1 - left)) : left; }
      return out;
    };
    if (!side) return channels.map(shape);
    const l = Float32Array.from(channels[0].subarray(0, n)), r = Float32Array.from(l);
    for (let i = 0; i < n; i++) { l[i] += side[i] || 0; r[i] -= side[i] || 0; }
    return [shape(l), shape(r)];
  }

  // ------------------------------------------------------------------ notes, and their cache
  // The page's settings are { a: { data: [channels], sr, name }, b, values, mode, loop, root }.
  const models = new WeakMap(), serials = new WeakMap(), made = new Map();
  let serial = 0, kept = 0;
  const idOf = (data) => { if (!serials.has(data)) serials.set(data, ++serial); return serials.get(data); };
  const modelOf = (src) => {
    let m = models.get(src.data[0]);
    if (!m) models.set(src.data[0], (m = analyse(src.data, src.sr)));
    return m;
  };
  function keyOf(set, semis, held, sr, velocity = 1) {
    const v = effective(set, semis, velocity), mode = set.mode || 'once';
    return [idOf(set.a.data[0]), set.b ? idOf(set.b.data[0]) : 0, set.root, JSON.stringify(v), mode, set.loop, semis, mode === 'once' && v.speed ? 0 : held, sr].join('|');
  }
  function put(key, channels) {
    if (made.has(key)) return;
    made.set(key, channels);
    kept += channels.reduce((n, c) => n + c.length, 0);
    for (const [k, c] of made) {
      if (kept < 40e6 || k === key) break;
      made.delete(k);
      kept -= c.reduce((n, x) => n + x.length, 0);
    }
  }
  // The channels of one note, or null when the page has still to have them made (api.onMiss).
  function note(set, semis, held, sr, velocity = 1) {
    if (!set || !set.a || !set.a.data[0].length) return null;
    velocity = Math.round(Math.max(0, Math.min(1, velocity)) * 16) / 16;
    const key = keyOf(set, semis, held, sr, velocity);
    const got = made.get(key);
    if (got) return got;
    const v = effective(set, semis, velocity), src = set.b && v.morph >= 0.5 ? set.b : set.a, mode = set.mode || 'once';
    let out = null;
    // The recording as it is needs no taking apart.
    if (untouched(v, semis, mode) && (v.morph < 0.5 || set.b) && src.sr === sr && (mode === 'once' || held <= src.data[0].length + 2)) out = finish(src.data, null, v, mode, held, sr, src.data[0].length);
    else if (typeof window === 'undefined' || !api.onMiss) out = render(modelOf(set.a), set.b ? modelOf(set.b) : null, set, semis, held, sr, velocity);
    else { api.onMiss({ set, semis, held, sr, key, velocity }); return null; }
    put(key, out);
    return out;
  }
  // A project keeps its settings; this is what a new morph synth starts with.
  const fresh = () => ({ a: null, b: null, values: {}, curves: {}, off: {}, mode: 'gate', loop: [0.3, 0.7], root: 60, snaps: [null, null, null, null], xy: [0.5, 0.5] });

  const api = { effective, P, DEFAULTS, valuesOf, analyse, render, nullTest, departure, untouched, note, keyOf, put, idOf, fresh, has: (key) => made.has(key), fmFit, MOST, onMiss: null };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Morph = api;
})(typeof self !== 'undefined' ? self : this);
