// The morph synth's instrument model: what is estimated from a recording so that other notes are made
// as an instrument would make them, not by speeding the recording up. From one note these are estimates.
//  - body: resonances that stay at their own frequencies whatever the note (the source is a smooth
//    slope over the harmonics; what stands out from it belongs to the body);
//  - damping: how fast each harmonic dies, stiffness (inharmonicity), vibrato, where it can be held;
//  - how each setting changes across the keyboard (curves, which the user can redraw);
//  - the stages after the note: filter, resonator, echo, room.
// No page code: the page, the worker and the tests all run it.
(function (root) {
  'use strict';

  const TAU = Math.PI * 2, HOP = 512, HARMS = 64;
  const Dsp = () => root.DSP || require('./dsp.js');
  const median = (list) => { const s = list.filter((x) => x > 0).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
  // Least squares line through weighted points: [at 0, slope].
  function line(points) {
    let w = 0, x = 0, y = 0, xx = 0, xy = 0;
    for (const [a, b, c = 1] of points) { w += c; x += c * a; y += c * b; xx += c * a * a; xy += c * a * b; }
    const d = w * xx - x * x;
    if (!w) return [0, 0];
    if (Math.abs(d) < 1e-9) return [y / w, 0];
    const slope = (w * xy - x * y) / d;
    return [(y - slope * x) / w, slope];
  }

  // ------------------------------------------------------------------ estimating
  function estimate(m) {
    if (m.inst) return m.inst;
    const n = m.frames.length, fps = m.sr / HOP;
    const level = Float64Array.from(m.frames, (f) => Math.sqrt(f.a.reduce((s, a) => s + a * a, 0)));
    let peak = 0;
    for (let i = 0; i < n; i++) if (level[i] > level[peak]) peak = i;
    const top = level[peak] || 1e-9;
    let last = n - 1;
    while (last > peak && level[last] < top * 0.03) last--;
    const f0 = median([...m.f0].filter((f, i) => level[i] > top * 0.1));

    const series = Array.from({ length: HARMS + 1 }, () => null), freqs = [];
    let B = 0, base = f0;
    // Which harmonic a partial is, allowing for a stiff string's stretch.
    const which = (f, frame) => {
      const r = f / ((frame && base ? base * (frame / f0) : base) || 1), h = Math.max(1, Math.round(r / Math.sqrt(1 + B * r * r)));
      const want = h * Math.sqrt(1 + B * h * h);
      return Math.abs(r - want) <= Math.min(0.45, 0.04 * h + 0.03) ? h : 0;
    };
    if (f0) {
      // Pitch and stiffness together, from the low harmonics up: (f / h)² = f0² (1 + B h²).
      for (const upTo of [10, 18, 32]) {
        const points = [];
        m.frames.forEach((frame, i) => {
          if (level[i] < top * 0.1) return;
          for (let k = 0; k < frame.f.length; k++) {
            const h = which(frame.f[k], m.f0[i]);
            if (h && h <= upTo) points.push([h * h, (frame.f[k] / h) ** 2, frame.a[k] ** 2 * h]);
          }
        });
        const [at, rise] = line(points);
        if (at > 0) { base = Math.sqrt(at); B = Math.max(0, Math.min(0.002, rise / at)); }
      }
      m.frames.forEach((frame, i) => {
        for (let k = 0; k < frame.f.length; k++) {
          const h = which(frame.f[k], m.f0[i]);
          if (!h || h > HARMS) continue;
          const s = series[h] || (series[h] = new Float32Array(n));
          if (frame.a[k] > s[i]) s[i] = frame.a[k];
          const w = frame.a[k] ** 2, at = freqs[h] || (freqs[h] = [0, 0]);
          at[0] += w * frame.f[k]; at[1] += w;
        }
      });
    }

    // Each harmonic's strongest level, frequency and time to fall 60 dB.
    const harm = [];
    for (let h = 1; h <= HARMS; h++) {
      const s = series[h];
      if (!s) continue;
      let at = 0;
      for (let i = 0; i < n; i++) if (s[i] > s[at]) at = i;
      if (s[at] < top * 0.002) continue;
      const fall = [];
      for (let i = at; i <= last; i++) {
        if (s[i] < s[at] * 0.01) continue;
        fall.push([(i - at) / fps, 20 * Math.log10(s[i])]);
      }
      const slope = fall.length > 8 ? line(fall)[1] : 0;
      harm.push({ h, a: s[at], f: freqs[h][0] / freqs[h][1], t60: slope < -4 ? Math.max(0.05, -60 / slope) : Infinity });
    }

    // The source's slope over the harmonics, and what the body adds on top of it at each frequency.
    const slopeFit = line(harm.map((x) => [Math.log2(x.h), 20 * Math.log10(x.a), Math.sqrt(x.a)]));
    const slope = Math.min(0, Math.max(-18, slopeFit[1]));
    const offset = line(harm.map((x) => [0, 20 * Math.log10(x.a) - slope * Math.log2(x.h), Math.sqrt(x.a)]))[0];
    const body = harm.map((x) => [x.f, Math.max(-18, Math.min(18, 20 * Math.log10(x.a) - offset - slope * Math.log2(x.h)))]).sort((a, b) => a[0] - b[0]);
    let modes = body.filter(([, d], i) => d > 2 && d >= (body[i - 1]?.[1] ?? -99) && d >= (body[i + 1]?.[1] ?? -99)).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f, d]) => [f, d]);
    if (!modes.length) {
      const strongest = m.frames[peak];
      modes = [...strongest.f.keys()].sort((i, j) => strongest.a[j] - strongest.a[i]).slice(0, 6).map((k) => [strongest.f[k], 6]);
    }

    // Dying or sustained, and the stretch that can be gone over while a key is held.
    const from = Math.min(last, peak + Math.round(0.15 * fps));
    let to = from;
    while (to < last && level[to + 1] > top * 0.3) to++;
    to = Math.max(from, to - Math.round(0.05 * fps));
    const drop = to > from ? 20 * Math.log10((level[to] + 1e-9) / (level[from] + 1e-9)) / ((to - from) / fps) : -60;
    const sustains = to - from > 0.3 * fps && drop > -6;
    const late = [];
    for (let i = peak; i <= last; i++) if (level[i] > 0) late.push([i / fps, 20 * Math.log10(level[i])]);
    const overall = line(late)[1];
    const t60 = overall < -4 ? -60 / overall : Infinity;
    const tail = line(late.slice(Math.floor(late.length * 0.66)))[1];

    // Vibrato: how the pitch goes about its own average where the sound holds.
    let vibRate = 5, vibCents = 0;
    if (f0 && to - from > fps * 0.5) {
      const cents = [];
      for (let i = from; i < to; i++) if (m.f0[i] > 0) cents.push(1200 * Math.log2(m.f0[i] / f0));
      const w = Math.round(fps * 0.2), wave = cents.map((c, i) => { const near = cents.slice(Math.max(0, i - w), i + w + 1); return c - near.reduce((a, b) => a + b, 0) / near.length; });
      let crossings = 0, sum = 0;
      for (let i = 1; i < wave.length; i++) { if (wave[i - 1] < 0 && wave[i] >= 0) crossings++; sum += wave[i] ** 2; }
      const rate = crossings / (wave.length / fps), depth = Math.sqrt((2 * sum) / Math.max(1, wave.length));
      if (rate > 3 && rate < 9 && depth > 5 && depth < 150) { vibRate = rate; vibCents = depth; }
    }

    // Brightness over time (for the filter), and any echo that repeats.
    const centroid = Float32Array.from(m.frames, (f) => { let s = 0, w = 0; for (let k = 0; k < f.f.length; k++) { s += f.f[k] * f.a[k]; w += f.a[k]; } return w ? s / w : 0; });
    const brightest = Math.max(1, ...centroid.subarray(0, last + 1));
    const bright = Float32Array.from(centroid, (c) => c / brightest);
    const rise = Float64Array.from(level, (v, i) => (i ? Math.max(0, v - level[i - 1]) : v));
    const energy = rise.reduce((s, v) => s + v * v, 0) || 1;
    let echoMs = 0, echo = 0.25;
    for (let lag = Math.round(0.08 * fps); lag < Math.min(n - 1, Math.round(1.2 * fps)); lag++) {
      let s = 0;
      for (let i = lag; i < n; i++) s += rise[i] * rise[i - lag];
      if (s / energy > echo) { echo = s / energy; echoMs = Math.round((1000 * lag) / fps); }
    }

    // A wavetable: the harmonics at sixteen moments.
    const table = Array.from({ length: 16 }, (_, k) => {
      const i = Math.round(peak + ((last - peak) * k) / 15), row = new Float32Array(HARMS + 1);
      for (let h = 1; h <= HARMS; h++) if (series[h]) row[h] = series[h][i];
      let size = 0;
      for (const a of row) size += a * a;
      size = Math.sqrt(size) || 1;
      return row.map((a) => a / size);
    });

    const byH = [];
    for (const x of harm) byH[x.h] = x;
    m.inst = {
      f0, B, slope, harm: byH, count: harm.length, body, modes, level, peak, last, sustains,
      sustain: [from / Math.max(1, n - 1), to / Math.max(1, n - 1)], loop: [from * HOP, to * HOP],
      t60, tailT60: tail < -4 ? Math.min(12, -60 / tail) : 2, vibRate, vibCents, bright, echoMs, table,
      highest: body.length ? body[body.length - 1][0] : 8000,
    };
    return m.inst;
  }

  // The body's boost (dB) at a frequency: between the points found; nothing well above them.
  function bodyDb(points, f) {
    if (!points.length) return 0;
    if (f <= points[0][0]) return points[0][1];
    let lo = 0, hi = points.length - 1;
    if (f >= points[hi][0]) return points[hi][1] * Math.max(0, 1 - Math.log2(f / points[hi][0]));
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][0] <= f) lo = mid; else hi = mid; }
    const t = Math.log(f / points[lo][0]) / (Math.log(points[hi][0] / points[lo][0]) || 1);
    return points[lo][1] * (1 - t) + points[hi][1] * t;
  }

  // The partials of one frame ([{ key, f, a, h }], as recorded) as the instrument would sound them
  // `ratio` away from the recorded pitch, with settings `v`, `t` seconds after the note began.
  function repitch(inst, list, v, ratio, t, frameF0) {
    const { B, slope, harm } = inst, B2 = B * v.inharm, move = 2 ** (v.formant / 12);
    const straighten = v.vibKeep < 1 && frameF0 && inst.f0 ? (inst.f0 / frameF0) ** (1 - v.vibKeep) : 1;
    const out = [];
    let highestH = 0;
    const byH = new Map();
    const one = (p, h, a, f, fOld) => {
      // Body resonances stay where they are: the level follows the place, not the harmonic number.
      let db = v.body * (bodyDb(inst.body, f / move) - bodyDb(inst.body, fOld));
      const m = harm[h] || null, T = m ? m.t60 : inst.t60;
      // Higher up dies sooner.
      if (T !== Infinity) {
        const slower = v.decayMul * (fOld / f) ** v.damping;
        db += -60 * (t / T) * (1 / slower - 1);
      }
      return a * 10 ** (Math.max(-60, Math.min(36, db)) / 20);
    };
    for (const p of list) {
      let f = p.f * ratio * straighten;
      if (p.h && B !== B2) f *= Math.sqrt((1 + B2 * p.h * p.h) / (1 + B * p.h * p.h));
      out.push({ key: p.key, h: p.h, f, a: one(p, p.h, p.a, f, p.f) });
      if (p.h) { byH.set(p.h, p); if (p.h > highestH) highestH = p.h; }
    }
    // A lower note has more harmonics under the same ceiling: each borrows the life of the one that
    // was at its frequency, at the level the source's slope gives it.
    if (ratio < 0.85 && inst.f0 && highestH > 3) {
      const base = (frameF0 || inst.f0) * straighten, ceiling = Math.min(inst.highest, highestH * base);
      for (let h = highestH + 1; h <= 160; h++) {
        const f = h * base * ratio * Math.sqrt((1 + B2 * h * h) / (1 + B));
        if (f > ceiling) break;
        let like = Math.max(1, Math.round(h * ratio));
        while (like > 1 && !byH.has(like)) like--;
        const p = byH.get(like);
        if (!p) continue;
        const a = p.a * 10 ** ((slope * Math.log2(h / like)) / 20);
        out.push({ key: `x${h}`, h, f, a: one(p, h, a, f, p.f) });
      }
    }
    return out;
  }

  // Sixteen harmonic spectra gone through instead of the measured partials.
  function wavetable(inst, list, v, t, f0) {
    const base = f0 || inst.f0;
    if (!base) return list;
    const total = Math.sqrt(list.reduce((s, p) => s + p.a * p.a, 0));
    const at = Math.min(15, Math.max(0, (v.wtPos + v.wtMove * t) % 1.0001 * 15)), i = Math.floor(at), j = Math.min(15, i + 1), u = at - i;
    const mix = v.wavetable, out = list.map((p) => ({ ...p, a: p.a * (1 - mix) }));
    const have = new Map(out.map((p, k) => [p.h, k]));
    for (let h = 1; h < inst.table[0].length; h++) {
      const a = (inst.table[i][h] * (1 - u) + inst.table[j][h] * u) * total * mix;
      if (a < 1e-6) continue;
      const k = have.get(h);
      if (k !== undefined) out[k].a += a;
      else out.push({ key: `w${h}`, h, f: h * base, a });
    }
    return out;
  }

  // ------------------------------------------------------------------ across the keyboard
  // A curve is [[note, offset], ...]: added to the setting at that note (for a setting that goes by
  // ratio, the offset is in octaves).
  function curveAt(points, note) {
    if (!points || !points.length) return 0;
    if (note <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i], [px, py] = points[i - 1];
      if (note <= x) return py + ((y - py) * (note - px)) / (x - px || 1);
    }
    return points[points.length - 1][1];
  }
  // Starting points, per octave below and above the recorded note.
  const LAWS = {
    Piano: { decayMul: [0.7, -0.7], tilt: [1.2, -2], inharm: [0.5, 1.2], transBright: [-2, 2], noiseLevel: [0.15, -0.15], release: [0.4, -0.5] },
    'Bowed string': { tilt: [0.7, -1.2], noiseLevel: [-0.1, 0.1], attack: [0.03, -0.015], vibDepth: [-2, 3] },
    'Plucked string': { decayMul: [0.6, -0.6], tilt: [1, -1.5], inharm: [0.3, 0.5], transBright: [-1.5, 1.5] },
    Wind: { tilt: [1.5, -2], noiseLevel: [-0.2, 0.35], attack: [0.02, -0.01] },
    Voice: { tilt: [0.5, -1], vibDepth: [-1, 2], formant: [-0.5, 1] },
    Drum: { decayMul: [0.5, -0.5], transBright: [-2, 2], noiseLevel: [0.1, -0.1] },
    'Same everywhere': {},
  };
  function guess(inst) {
    if (!inst.f0) return 'Drum';
    if (inst.sustains) return inst.vibCents > 25 && inst.body.length > 6 ? 'Voice' : 'Bowed string';
    return inst.B > 0.00008 ? 'Piano' : 'Plucked string';
  }
  function laws(type, root_) {
    const law = LAWS[type] || {}, out = {};
    for (const [key, [below, above]] of Object.entries(law)) {
      out[key] = [-3, -2, -1, 0, 1, 2, 3].map((o) => [root_ + 12 * o, Number((o < 0 ? -o * below : o * above).toFixed(3))])
        .filter(([note]) => note >= 0 && note <= 127);
    }
    return out;
  }

  // ------------------------------------------------------------------ after the note
  function filtered(ch, v, sr, env) {
    const out = new Float32Array(ch.length), k = 2 - 1.9 * v.filtRes;
    let low = 0, band = 0, g = 0;
    for (let i = 0; i < ch.length; i++) {
      if (!(i & 63)) {
        const cut = Math.max(20, Math.min(sr * 0.45, v.filtCut * 2 ** (v.filtEnv * (env(i) - 1))));
        g = Math.tan((Math.PI * cut) / sr);
      }
      // (A two-pole low-pass that stays steady while its cutoff moves.)
      const high = (ch[i] - low - (k + g) * band) / (1 + g * (g + k));
      const b = band + g * high, l = low + g * b;
      band = b + g * high; low = l + g * b;
      out[i] = l;
    }
    return out;
  }
  // Resonators at the body's frequencies, rung by the note.
  function resonated(ch, v, sr, modes) {
    const wet = new Float64Array(ch.length), tune = 2 ** (v.resonTune / 12);
    for (const [hz, db] of modes) {
      const f = hz * tune;
      if (f > sr * 0.45) continue;
      const r = Math.exp(-6.9 / (v.resonDecay * sr)), c = 2 * r * Math.cos((TAU * f) / sr), gain = (1 - r) * Math.sin((TAU * f) / sr) * 2 * 10 ** (db / 40);
      let a = 0, b = 0;
      for (let i = 0; i < ch.length; i++) { const y = gain * ch[i] + c * a - r * r * b; b = a; a = y; wet[i] += y; }
    }
    let dry = 0, rung = 0;
    for (let i = 0; i < ch.length; i++) { dry += ch[i] ** 2; rung += wet[i] ** 2; }
    const level = rung ? Math.sqrt(dry / rung) : 0;
    return Float32Array.from(ch, (x, i) => x * (1 - v.resonMix) + wet[i] * level * v.resonMix);
  }
  const hasEffects = (v) => v.filtCut < 20000 || v.resonMix > 0 || v.dlyMix > 0 || v.revMix > 0;
  // `channels` with the stages on; longer where the echo or the room goes on after the note.
  function effects(channels, v, sr, inst, envAt) {
    let out = channels;
    const ring = Math.min(8, (v.revMix > 0 ? v.revTime : 0) + (v.dlyMix > 0 ? (v.dlyTime / 1000) * 5 : 0) + (v.resonMix > 0 ? v.resonDecay : 0));
    if (ring) out = out.map((c) => { const long = new Float32Array(c.length + Math.round(ring * sr)); long.set(c); return long; });
    if (v.filtCut < 20000) out = out.map((c) => filtered(c, v, sr, envAt));
    if (v.resonMix > 0) out = out.map((c) => resonated(c, v, sr, inst.modes));
    if (v.dlyMix > 0) out = Dsp().delayEcho(out, sr, { timeMs: v.dlyTime, feedback: v.dlyFb, mix: v.dlyMix, toneHz: 6000, pingPong: 0 }).map((c) => Float32Array.from(c));
    if (v.revMix > 0) out = Dsp().reverbFx(out, sr, { blend: v.revMix * 100, decay: v.revTime, hiCut: v.revTone, preMs: 10, width: out.length > 1 ? 1 : 0 }).map((c) => Float32Array.from(c));
    return out;
  }

  const api = { estimate, bodyDb, repitch, wavetable, curveAt, laws, LAWS, guess, effects, hasEffects };
  if (typeof module !== 'undefined') module.exports = api;
  else root.MorphInst = api;
})(typeof self !== 'undefined' ? self : this);
