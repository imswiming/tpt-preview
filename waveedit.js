// The sums of the waveform editor (waveeditview.js). A clip that has been drawn on keeps
// `wave`: { src: its recording as it was, layers }, and `src` is the two put together, so that
// everything that plays a clip plays the edit. Each layer holds, for each channel, the stretches
// drawn on it (the paint synth's waveform layers, from paint.js); the rest is the recording.
// `wave.original` ({ level, mute }), when there, is how loudly the recording itself is heard.
// Nothing here is ever changed in place, so the undo history can keep pointing at it.
'use strict';

(() => {
  const P = typeof module !== 'undefined' ? require('./paint.js') : window.Paint;
  const MODES = ['replace', 'add', 'subtract', 'fm'];
  const FM_MS = 4; // how far a full-scale FM layer moves the reading of what is below, in ms
  const FEATHER_MS = 1; // an edit's ends are eased over this, so they don't click
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const layer = (name, channels, mode = 'replace') => ({ name, mode, level: 1, mute: false, ch: Array.from({ length: channels }, () => P.waveLayer(name)) });
  const spans = (l, c) => l.ch[c].spans;
  const used = (l) => !l.mute && l.level > 0 && l.ch.some((c) => c.spans.length);
  // How far outside a stretch its samples can depend on (FM layers read to either side).
  const reach = (layers, sr) => layers.reduce((n, l) => n + (l.mode === 'fm' && used(l) ? Math.ceil((FM_MS / 1000) * sr * l.level) + 1 : 0), 0);

  // ---- shapes: lines and curves that stay editable
  // A layer's `shapes` are drawn curves as everywhere else (dsp.js, curves): each { pts } with points
  // [ms into the recording, value -1..1, bend, lfo?], lying on top of the layer's strokes.
  const C = () => (typeof module !== 'undefined' ? require('./dsp.js') : window.DSP).curves;
  const tempo = () => (typeof grid === 'function' ? grid().bpm : 120);
  // The samples a shape covers: [first, past the last].
  const extent = (shape, sr) => [Math.max(0, Math.floor((shape.pts[0][0] * sr) / 1000)), Math.ceil((shape.pts[shape.pts.length - 1][0] * sr) / 1000) + 1];
  // (Drawn waves may go past full scale: only a value that has run away is held back.)
  const LOUDEST = 64;
  const valueAt = (shape, ms, bpm = tempo(), warp = undefined) => clamp(C().at(shape.pts, ms, bpm, shape.pts[shape.pts.length - 1][0], 1, 0, warp), -LOUDEST, LOUDEST);

  // ---- lines: a layer's own volume, pitch and so on over the recording's time
  // `env` is { volume (dB), pitch (semitones), pan (-1..1), cutoff (octaves from fully open), res
  // (octaves of Q), noise (0..1) }, each a drawn curve [ms, value, bend, lfo?]. They shape what is
  // drawn on the layer, never the recording. A line lying flat at rest changes nothing.
  const LINE_REST = { volume: 0, pitch: 0, pan: 0, cutoff: 0, res: 0, noise: 0 };
  const moves = (points, rest) => !!points && points.some((p) => p[3] || Math.abs(p[1] - rest) > 1e-9);
  const lines = (l) => Object.fromEntries(Object.entries(l.env || {}).filter(([k, points]) => moves(points, LINE_REST[k])));
  // A line's value at each sample from a to b. (Looked at every 16th where no LFO is on it.)
  function sampled(points, a, b, sr, bpm) {
    const out = new Float32Array(b - a), end = points[points.length - 1][0];
    const at = (i) => C().at(points, (i * 1000) / sr, bpm, end);
    const step = points.some((p) => p[3]) ? 1 : 16;
    for (let i = a; i < b; i += step) {
      const j = Math.min(b - 1, i + step), u = at(i), v = step > 1 ? at(j) : u;
      for (let k = i; k < Math.min(b, i + step); k++) out[k - a] = j > i ? u + ((v - u) * (k - i)) / (j - i) : u;
    }
    return out;
  }
  // The time the drawn sound has reached at each moment, with the pitch line speeding it up and
  // slowing it down: ms -> ms.
  function warped(points, until, sr, bpm) {
    const STEP = 16, n = Math.ceil((((until / 1000) * sr) || 0) / STEP) + 2, sum = new Float64Array(n), ms = (STEP * 1000) / sr;
    const end = points[points.length - 1][0];
    for (let k = 1; k < n; k++) sum[k] = sum[k - 1] + ms * 2 ** (clamp(C().at(points, (k - 0.5) * ms, bpm, end), -120, 120) / 12);
    return (t) => {
      const x = Math.max(0, Math.min(n - 1.001, t / ms)), k = Math.floor(x);
      return sum[k] + (sum[k + 1] - sum[k]) * (x - k);
    };
  }
  // Drawn strokes read faster or slower (round again from their start where they run out).
  function repitch(channel, warp, sr) {
    return { ...channel, spans: channel.spans.map((s) => {
      const n = s.data.length, t0 = warp((s.at * 1000) / sr), data = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (((((warp(((s.at + i) * 1000) / sr) - t0) * sr) / 1000) % n) + n) % n, j = Math.floor(x);
        data[i] = s.data[j] + (s.data[(j + 1) % n] - s.data[j]) * (x - j);
      }
      return { ...s, data };
    }) };
  }
  // A resonant low-pass over `data` in place: `cutoff` (octaves from fully open) and `res` (octaves of
  // Q), each a value per sample or missing; its settings are worked out every 32 samples.
  function lowpass(data, cutoff, res, sr) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < data.length; i++) {
      if (!(i % 32)) {
        const hz = clamp(20000 * 2 ** (cutoff ? cutoff[i] : 0), 20, sr * 0.49), q = clamp(Math.SQRT1_2 * 2 ** (res ? res[i] : 0), 0.1, 24);
        const w = (2 * Math.PI * hz) / sr, alpha = Math.sin(w) / (2 * q), cos = Math.cos(w), a0 = 1 + alpha;
        b0 = (1 - cos) / 2 / a0; b1 = (1 - cos) / a0; b2 = b0; a1 = (-2 * cos) / a0; a2 = (1 - alpha) / a0;
      }
      const x = data[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      data[i] = y;
    }
  }
  // The other lines put on one channel's stretches: noise, filter, volume, pan.
  function shaped(channel, c, channels, env, sr, bpm) {
    return { ...channel, spans: channel.spans.map((s) => {
      const a = s.at, b = a + s.data.length, data = Float32Array.from(s.data);
      const line = (k) => (env[k] ? sampled(env[k], a, b, sr, bpm) : null);
      const noise = line('noise'), cutoff = line('cutoff'), res = line('res'), volume = line('volume'), pan = line('pan');
      if (noise) for (let i = 0; i < data.length; i++) data[i] += noise[i] * P.WAVE_SHAPES.noise((a + i) * 0.6180339887);
      if (cutoff || res) lowpass(data, cutoff, res, sr);
      if (volume) for (let i = 0; i < data.length; i++) data[i] *= volume[i] <= -60 ? 0 : 10 ** (volume[i] / 20);
      if (pan && channels > 1) for (let i = 0; i < data.length; i++) data[i] *= Math.max(0, Math.min(1, c ? 1 + pan[i] : 1 - pan[i]));
      return { ...s, data };
    }) };
  }
  // The layer with its shapes put into its strokes: what is heard.
  const made = new WeakMap();
  function effective(l, sr, length) {
    const env = lines(l), enveloped = Object.keys(env).length > 0;
    if ((!l.shapes || !l.shapes.length) && !enveloped) return l;
    const bpm = tempo();
    let kept = made.get(l);
    if (kept && kept.bpm === bpm && kept.sr === sr) return kept.layer;
    let ch = l.ch, warp;
    if (env.pitch) {
      warp = warped(env.pitch, (length * 1000) / sr, sr, bpm);
      ch = ch.map((c) => repitch(c, warp, sr));
    }
    for (const shape of l.shapes || []) {
      const [a, end] = extent(shape, sr), b = Math.min(length, end);
      if (b <= a) continue;
      const data = new Float32Array(b - a);
      for (let i = a; i < b; i++) data[i - a] = valueAt(shape, (i * 1000) / sr, bpm, warp);
      ch = ch.map((c) => P.write(c, sr, a, data, LOUDEST));
    }
    if (enveloped) ch = ch.map((c, i) => shaped(c, i, ch.length, env, sr, bpm));
    kept = { bpm, sr, layer: { ...l, ch, shapes: undefined, env: undefined } };
    made.set(l, kept);
    return kept.layer;
  }
  const heard = (layers, sr, length) => layers.map((l) => effective(l, sr, length));

  // One channel from `from` to `to`, with the layers put on in order.
  function bakeRange(wave, c, from, to, sr, layers = wave.layers) {
    const src = wave.src[c];
    layers = heard(layers, sr, src.length);
    const pad = reach(layers, sr);
    const a = Math.max(0, from - pad), b = Math.min(src.length, to + pad);
    let out = src.slice(a, b);
    const gain = wave.original ? (wave.original.mute ? 0 : wave.original.level) : 1;
    if (gain !== 1) for (let i = 0; i < out.length; i++) out[i] *= gain;
    for (const l of layers) {
      if (!used(l)) continue;
      const below = l.mode === 'fm' ? out.slice() : out;
      for (const s of spans(l, Math.min(c, l.ch.length - 1))) {
        const n = s.data.length, end = s.at + n;
        // Eased in and out; a few samples drawn one by one are left exactly as drawn.
        const ease = n < 16 ? 0 : Math.min(Math.round((FEATHER_MS / 1000) * sr), n >> 3);
        // A replacing layer at full is its own samples between the eased ends: copied in one go.
        let from = Math.max(a, s.at), to = Math.min(b, end), skip = to, resume = to;
        if (l.mode === 'replace' && l.level === 1) {
          const lo = Math.max(from, s.at + ease), hi = Math.min(to, end - ease);
          if (hi > lo) { out.set(s.data.subarray(lo - s.at, hi - s.at), lo - a); skip = lo; resume = hi; }
        }
        for (let i = from; i < to; i++) {
          if (i === skip) { i = resume; if (i >= to) break; }
          const k = i - s.at, edge = Math.min(s.at > 0 ? k : Infinity, end < src.length ? n - 1 - k : Infinity);
          const w = l.level * (edge < ease ? (edge + 0.5) / (ease + 0.5) : 1), v = s.data[k], o = i - a;
          if (l.mode === 'add') out[o] += w * v;
          else if (l.mode === 'subtract') out[o] -= w * v;
          else if (l.mode === 'replace') out[o] += w * (v - out[o]);
          else {
            const at = clamp(o + w * v * (FM_MS / 1000) * sr, 0, below.length - 1), j = at | 0;
            out[o] = below[j] + ((below[Math.min(below.length - 1, j + 1)] || 0) - below[j]) * (at - j);
          }
        }
      }
    }
    return out.subarray(from - a, to - a);
  }

  // The whole of every channel: what the clip plays.
  const bake = (wave, sr) => wave.src.map((ch, c) => bakeRange(wave, c, 0, ch.length, sr).slice());
  // `old` with only from..to worked out again (quicker than the whole of a long recording).
  function rebake(wave, sr, old, from, to) {
    const pad = reach(heard(wave.layers, sr, wave.src[0].length), sr), a = Math.max(0, from - pad), b = Math.min(wave.src[0].length, to + pad);
    return wave.src.map((ch, c) => {
      const out = old[c].slice();
      if (b > a) out.set(bakeRange(wave, c, a, b, sr), a);
      return out;
    });
  }

  // All the layers made into one replacing layer that sounds the same.
  function flattened(wave, sr) {
    const all = [];
    for (const l of heard(wave.layers, sr, wave.src[0].length)) if (used(l)) for (const c of l.ch) for (const s of c.spans) all.push([s.at, s.at + s.data.length]);
    // (Wide enough that easing the new layer's ends falls where nothing was changed.)
    const edge = Math.round((FEATHER_MS / 1000) * sr);
    for (const s of all) { s[0] = Math.max(0, s[0] - edge); s[1] = Math.min(wave.src[0].length, s[1] + edge); }
    all.sort((x, y) => x[0] - y[0]);
    const joined = [];
    for (const [a, b] of all) {
      const last = joined[joined.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else joined.push([a, b]);
    }
    const one = layer('Flattened', wave.src.length);
    one.ch = wave.src.map((ch, c) => ({ ...P.waveLayer('Flattened'), sr, spans: joined.map(([a, b]) => ({ at: a, data: bakeRange(wave, c, a, Math.min(b, ch.length), sr).slice() })) }));
    return { ...wave, layers: joined.length ? [one] : [] };
  }

  // One sample of a shape at `phase` cycles, `step` cycles to a sample. The corners of saw and
  // square are rounded over one sample (polyBLEP) so high notes don't fold back as false tones.
  function blep(t, step) {
    if (step <= 0) return 0;
    if (t < step) { const x = t / step; return x + x - x * x - 1; }
    if (t > 1 - step) { const x = (t - 1) / step; return x * x + x + x + 1; }
    return 0;
  }
  function shape(name, phase, step, i) {
    const t = phase - Math.floor(phase);
    if (name === 'saw') { const u = (t + 0.5) % 1; return 2 * u - 1 - blep(u, step); }
    if (name === 'square') return (t < 0.5 ? 1 : -1) + blep(t, step) - blep((t + 0.5) % 1, step);
    if (name === 'noise') return P.WAVE_SHAPES.noise(i * 0.6180339887);
    return P.WAVE_SHAPES[name](t);
  }

  const api = { LINE_REST, lines, sampled, lowpass, MODES, FM_MS, layer, bake, bakeRange, rebake, flattened, shape, effective, extent, valueAt };
  if (typeof module !== 'undefined') module.exports = api;
  else window.WaveEdit = api;
})();
