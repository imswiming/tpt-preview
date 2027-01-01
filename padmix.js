// Several sounds stacked on one sampler pad, made into the one sound the pad plays. Each layer has its
// own shift, level, pitch, fades and drawn envelopes; all of it is worked into the samples here, so
// nothing that plays or exports a pad needs to know about layers.
(function (root) {
  'use strict';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // What an envelope can move. `v` is the curve's height, 0 to 1.
  const TARGETS = {
    volume: { name: 'Volume', start: 1 },
    pitch: { name: 'Pitch', start: 0, amount: 12, unit: 'semitones' },
    lowpass: { name: 'Low-pass', start: 1 },
    highpass: { name: 'High-pass', start: 0 },
    drive: { name: 'Distortion', start: 0 },
  };
  const hzAt = (v) => 20 * 1000 ** clamp(v, 0, 1); // 20 Hz to 20 kHz

  const newLayer = (data, sr, name) => ({ data, sr, name, shift: 0, gainDb: 0, semis: 0, fadeIn: 0, hold: null, fadeOut: 0, envs: [] });
  // An envelope starts as a fall (or rise) across the layer, ready to be dragged about.
  function newEnvelope(target, ms) {
    const start = TARGETS[target].start;
    return { target, amount: TARGETS[target].amount || 0, points: [[0, start === 0 ? 1 : start], [Math.round(ms), start === 0 ? 0 : 0]] };
  }

  // A segment's bend, as in the envelopes elsewhere: 0 is straight, above it slow to start.
  const bendAt = (x, c) => (x <= 0 ? 0 : x >= 1 ? 1 : !c || Math.abs(c) < 1e-3 ? x : Math.expm1(6 * c * x) / Math.expm1(6 * c));

  // An envelope that repeats: how long one cycle lasts in ms, or 0 if it plays once. `loop` is
  // { mode: 'hz', hz } or { mode: 'beats', beats }.
  const period = (loop, bpm) => (!loop ? 0 : loop.mode === 'hz' ? 1000 / Math.max(0.01, loop.hz) : (60000 / Math.max(1, bpm)) * Math.max(1 / 128, loop.beats));

  // An envelope's height `ms` after the layer starts. Repeating, the whole curve fits one cycle.
  function value(env, ms, bpm) {
    const cycle = period(env.loop, bpm), points = env.points;
    if (env.own) { // one with LFO stretches in it (see `prepared`): read as every drawn curve is
      const length = points[points.length - 1][0] || 1;
      return clamp(env.own.at(points, cycle ? ((ms % cycle) / cycle) * length : ms, bpm, cycle ? length : undefined, cycle ? cycle / length : 1), 0, 1);
    }
    if (!cycle || !points.length) return at(points, ms);
    const length = points[points.length - 1][0] || 1;
    return at(points, ((ms % cycle) / cycle) * length);
  }

  // The curve's height `ms` after the layer starts: lines (bent as drawn) between points, held outside them.
  function at(points, ms) {
    if (!points.length) return 1;
    if (ms <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      if (ms <= points[i][0]) {
        const [a, va, bend] = points[i - 1], [b, vb] = points[i];
        return va + (vb - va) * bendAt((ms - a) / Math.max(1e-9, b - a), bend);
      }
    }
    return points[points.length - 1][1];
  }

  // Fade in, hold, fade out. With no hold the sound runs to its end and the fade out finishes there.
  function fades(layer, ms, total) {
    const fadeIn = layer.fadeIn || 0, out = layer.fadeOut || 0;
    const rise = fadeIn > 0 ? Math.min(1, ms / fadeIn) : 1;
    const from = layer.hold === null || layer.hold === undefined ? total - out : fadeIn + layer.hold;
    if (ms < from) return rise;
    if (out <= 0) return layer.hold === null || layer.hold === undefined ? rise : 0;
    return rise * clamp(1 - (ms - from) / out, 0, 1);
  }

  // An envelope with an LFO stretch in it, made sound and put in order, once for each time it is mixed.
  function prepared(env) {
    if (!env.points.some((p) => p[3])) return env;
    const C = (root.DSP || require('./dsp.js')).curves;
    return { ...env, own: C, points: C.clean(env.points).slice().sort((a, b) => a[0] - b[0]) };
  }

  // One layer by itself, at `sr`, before its shift.
  function renderLayer(layer, sr, bpm = 120) {
    const envs = (layer.envs || []).filter((e) => e.points.length).map(prepared);
    const of = (target) => envs.find((e) => e.target === target);
    const volume = of('volume'), pitch = of('pitch'), low = of('lowpass'), high = of('highpass'), drive = of('drive');
    const src = layer.data, step = (layer.sr / sr) * 2 ** ((layer.semis || 0) / 12);
    const most = sr * 20;
    // Where each output sample reads from: the pitch envelope speeds up and slows down on the way.
    let out;
    if (!pitch) {
      const n = Math.min(most, Math.ceil(src.length / step));
      out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = i * step, k = Math.floor(p);
        out[i] = k + 1 < src.length ? src[k] + (src[k + 1] - src[k]) * (p - k) : src[k] || 0;
      }
    } else {
      const made = [];
      let p = 0;
      while (p < src.length - 1 && made.length < most) {
        const k = Math.floor(p);
        made.push(src[k] + (src[k + 1] - src[k]) * (p - k));
        p += step * 2 ** ((pitch.amount * value(pitch, (made.length * 1000) / sr, bpm)) / 12);
      }
      out = Float32Array.from(made);
    }
    const total = (out.length * 1000) / sr, gain = 10 ** ((layer.gainDb || 0) / 20);
    let lp = 0, lp2 = 0, hp = 0, hp2 = 0;
    for (let i = 0; i < out.length; i++) {
      const ms = (i * 1000) / sr;
      let v = out[i];
      if (drive) { const d = 1 + clamp(value(drive, ms, bpm), 0, 1) * 24; if (d > 1.001) v = Math.tanh(v * d) / Math.tanh(d); }
      if (low) { // two gentle poles, 12 dB an octave
        const k = 1 - Math.exp((-2 * Math.PI * Math.min(hzAt(value(low, ms, bpm)), sr * 0.45)) / sr);
        if (value(low, ms, bpm) < 0.999) { lp += k * (v - lp); lp2 += k * (lp - lp2); v = lp2; } else lp = lp2 = v;
      }
      if (high && value(high, ms, bpm) > 0.001) {
        const k = 1 - Math.exp((-2 * Math.PI * Math.min(hzAt(value(high, ms, bpm)), sr * 0.45)) / sr);
        hp += k * (v - hp); v -= hp; hp2 += k * (v - hp2); v -= hp2;
      }
      out[i] = v * gain * fades(layer, ms, total) * (volume ? clamp(value(volume, ms, bpm), 0, 1) : 1);
    }
    return out;
  }

  // The sum. A layer shifted later starts that much later; shifted earlier, that much is cut off its
  // front. Returns each layer as it sits in the pad too, for drawing.
  function mix(layers, sr, bpm) {
    const placed = layers.map((layer) => {
      const made = renderLayer(layer, sr, bpm), shift = Math.round(((layer.shift || 0) * sr) / 1000);
      if (shift >= 0) { const out = new Float32Array(shift + made.length); out.set(made, shift); return out; }
      return made.slice(Math.min(made.length, -shift));
    });
    const data = new Float32Array(Math.max(1, ...placed.map((x) => x.length)));
    for (const x of placed) for (let i = 0; i < x.length; i++) data[i] += x[i];
    return { data, placed };
  }

  // Where a sound's hit begins: the first sample that reaches a quarter of its loudest.
  function onset(x) {
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) >= peak * 0.25 && peak > 0) return i;
    return 0;
  }

  // Shifts that put every layer's hit at the same moment: that of the earliest one, so that only the
  // quiet lead-in of the others is cut.
  function align(layers, sr, bpm) {
    const onsets = layers.map((layer) => (onset(renderLayer(layer, sr, bpm)) * 1000) / sr);
    const to = Math.min(...onsets);
    return onsets.map((ms) => Math.round((to - ms) * 100) / 100);
  }

  const api = { TARGETS, hzAt, newLayer, newEnvelope, at, value, period, bendAt, fades, renderLayer, mix, onset, align };
  if (typeof module !== 'undefined') module.exports = api;
  else root.PadMix = api;
})(this);
