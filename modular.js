// Patch bay: a modular synth and effect. Modules are wired output to input; every signal is a
// number per sample, so anything can be plugged into anything. A patch is
// { modules: [{ id, type, x, y, params }], cables: [{ from: [id, output], to: [id, input] }] }.
// Cables into one input add up. A loop of cables is heard a sample later (the Feedback loop module
// goes round a set number of times instead: see expand). The instrument plays one copy of the
// patch per note; the effect plays one copy on the track's sound. No page code here.
(function modularModule(root) {
  'use strict';

  const TAU = 2 * Math.PI;
  const C4 = 261.6255653;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const show = (unit, digits = 0) => (v) => `${Number(v).toFixed(digits)}${unit}`;
  const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(v < 10 ? 2 : 0)} Hz`);
  const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(v < 10 ? 1 : 0)} ms`);

  // A control: [key, label, min, max, start, show, log] (log: the knob moves by ratio).
  const DEPTH = 0.5; // how far a cable turns a knob until told otherwise
  const k = (key, label, min, max, start, text = show('', 2), log = false) => ({ key, label, min, max, start, text, log });
  const list = (key, label, names, start = 0) => ({ key, label, names, start, min: 0, max: names.length - 1 });
  const amount = (label = 'Amount', start = 0, max = 1) => k('amount', label, -max, max, start, show('', 2));

  // The rounded-off step that keeps saws and squares from aliasing.
  const blep = (q, d) => (q < d ? (q / d) * 2 - (q / d) ** 2 - 1 : q > 1 - d ? ((q - 1) / d) ** 2 + 2 * ((q - 1) / d) + 1 : 0);
  function wave(shape, p, d, width) {
    if (shape === 0) return Math.sin(TAU * p);
    if (shape === 1) return 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5);
    if (shape === 2) return 2 * p - 1 - blep(p, d);
    return (p < width ? 1 : -1) + blep(p, d) - blep((p - width + 1) % 1, d);
  }
  const frac = (v) => v - Math.floor(v);
  // A number made from two others: the same one every time.
  const hash = (a, b) => { let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35); x ^= x >>> 13; x = Math.imul(x, 0x27d4eb2f); return ((x >>> 0) / 4294967296) * 2 - 1; };

  const WAVES = ['Sine', 'Triangle', 'Saw', 'Pulse'];
  const LFO_SHAPES = ['Sine', 'Triangle', 'Saw up', 'Saw down', 'Square', 'Random steps', 'Random glide'];
  const SCALES = [['Semitones', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]], ['Major', [0, 2, 4, 5, 7, 9, 11]], ['Minor', [0, 2, 3, 5, 7, 8, 10]], ['Pentatonic', [0, 3, 5, 7, 10]], ['Octaves', [0]], ['Fifths', [0, 7]]];

  // ----------------------------------------------------------------- tables
  // A wavetable is up to 256 frames of one cycle, 2048 samples each. Each frame is kept several times
  // over with fewer harmonics, so a high note can take one whose top stays under the ceiling.
  const FRAMES = 8, SIZE = 2048, MOST = 256, LIMITS = [256, 96, 32, 12, 4], FINE_LIMITS = [1023, 512, 256, 96, 32, 12, 4];
  // [name, how loud harmonic h is in frame f (0..1 through the table), frames]
  const noise = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
  const TABLES = [
    ['Sine to saw', (f, h) => (h === 1 ? 1 : (f / (FRAMES - 1)) / h)],
    ['Square to thin', (f, h) => (Math.sin(Math.PI * h * (0.5 - (0.44 * f) / (FRAMES - 1))) * 1) / h],
    ['Vowels', (f, h) => { const at = [3, 4, 6, 8, 11, 14, 18, 24][f]; return (Math.exp(-(((h - at) / 1.6) ** 2)) + 0.5 * Math.exp(-(((h - at * 3) / 3) ** 2)) + (h === 1 ? 0.5 : 0)) * 0.8; }],
    ['Odd sweep', (f, h) => (h === 1 ? 1 : h % 2 && h <= 3 + f * 6 ? 1.4 / h : 0)],
    ['Harmonic climb', (t, h) => (h === 1 ? 0.6 : Math.exp(-(((h - 2 - t * 46) / 2.5) ** 2))), 64],
    ['Choir', (t, h) => (Math.exp(-(((h - 3 - 6 * t) / 2) ** 2)) + 0.7 * Math.exp(-(((h - 20 + 9 * t) / 3) ** 2)) + 0.3 * Math.exp(-(((h - 30) / 5) ** 2))) / Math.sqrt(h) * 2, 64],
    ['Organ stops', (t, h) => ([1, 2, 3, 4, 6, 8, 10, 12, 16].indexOf(h) >= 0 ? noise(h, Math.floor(t * 7.99)) : 0), 8],
    ['Metal', (t, h) => (noise(h, 3) < 0.12 + 0.3 * t ? noise(h, 9) / h ** 0.35 : 0), 64],
    ['Comb sweep', (t, h) => Math.abs(Math.cos(Math.PI * h * (0.02 + 0.45 * t))) / h, 128],
    ['Pulse stack', (t, h) => (Math.sin(Math.PI * h * (0.5 - 0.47 * t)) + Math.sin(Math.PI * h * 0.25 * t)) / h, 128],
    ['Growl', (t, h) => (1 + Math.sin(h * 0.9 + t * 25)) * Math.exp(-h / (6 + 30 * Math.abs(Math.sin(t * 9)))) / Math.sqrt(h), 256],
    ['Spectral drift', (t, h) => { const x = t * 12, i = Math.floor(x), m = x - i; return (noise(h, i) * (1 - m) + noise(h, i + 1) * m) ** 3 / h ** 0.6; }, 256],
  ];
  // The entry after the made ones: the frames taken from a recording (params.wt).
  const YOURS = TABLES.length, TABLE_NAMES = [...TABLES.map((t) => t[0]), 'From your sample'];

  // In place, both ways, on lengths that are powers of two.
  function fft(re, im, back) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = ((back ? TAU : -TAU) / len), wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let j = i, k = i + len / 2; j < i + len / 2; j++, k++) {
          const vr = re[k] * cr - im[k] * ci, vi = re[k] * ci + im[k] * cr;
          re[k] = re[j] - vr; im[k] = im[j] - vi;
          re[j] += vr; im[j] += vi;
          const next = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = next;
        }
      }
    }
  }
  // One frame at each limit, from the sine and cosine strengths of its harmonics.
  function levels(sines, cosines, limits) {
    let peak = 0;
    return limits.map((limit) => {
      const re = new Float64Array(SIZE), im = new Float64Array(SIZE), top = Math.min(limit, SIZE / 2 - 1);
      for (let h = 1; h <= top; h++) {
        const c = cosines ? cosines[h] : 0, s = sines[h] || 0;
        re[h] = re[SIZE - h] = c / 2;
        im[h] = -s / 2;
        im[SIZE - h] = s / 2;
      }
      fft(re, im, true);
      const out = new Float32Array(SIZE + 1);
      for (let i = 0; i < SIZE; i++) out[i] = re[i];
      if (!peak) for (const v of out) peak = Math.max(peak, Math.abs(v));
      for (let i = 0; i < SIZE; i++) out[i] /= peak || 1;
      out[SIZE] = out[0];
      return out;
    });
  }
  const made = (count, limits, build) => { const kept = []; return { count, limits, frame: (f) => kept[f] || (kept[f] = build(f)) }; };
  const tables = [], imported = new WeakMap();
  function table(n, wt) {
    if (n === YOURS) {
      if (!wt || !wt.data || wt.data.length < SIZE) return table(0);
      let t = imported.get(wt.data);
      if (!t) {
        t = made(Math.min(MOST, Math.floor(wt.data.length / SIZE)), FINE_LIMITS, (f) => {
          const re = Float64Array.from(wt.data.subarray(f * SIZE, (f + 1) * SIZE)), im = new Float64Array(SIZE);
          fft(re, im, false);
          const sines = new Float64Array(SIZE / 2), cosines = new Float64Array(SIZE / 2);
          for (let h = 1; h < SIZE / 2; h++) { cosines[h] = (2 * re[h]) / SIZE; sines[h] = (-2 * im[h]) / SIZE; }
          return levels(sines, cosines, FINE_LIMITS);
        });
        imported.set(wt.data, t);
      }
      return t;
    }
    if (tables[n]) return tables[n];
    const [, loud, count = FRAMES] = TABLES[n] || TABLES[0];
    return (tables[n] = made(count, LIMITS, (f) => {
      const sines = new Float64Array(LIMITS[0] + 1), at = count === FRAMES && n < 4 ? f : f / (count - 1);
      for (let h = 1; h <= LIMITS[0]; h++) sines[h] = loud(at, h) || 0;
      return levels(sines, null, LIMITS);
    }));
  }
  // `smooth` blends between neighbouring frames; without it the position takes the nearest one.
  function readTable(t, pos, p, cycles, smooth = true) {
    const { limits, count } = t;
    let level = 0;
    while (level < limits.length - 1 && limits[level] * cycles > 22000) level++;
    let x = clamp(pos, 0, 1) * (count - 1);
    if (!smooth) x = Math.round(x);
    const f = Math.max(0, Math.min(count - 2, x | 0)), mix = count > 1 ? x - f : 0;
    const at = p * SIZE, i = at | 0, r = at - i, a = t.frame(f)[level];
    const va = a[i] + (a[i + 1] - a[i]) * r;
    if (!mix) return va;
    const b = t.frame(f + 1)[level];
    return va + (b[i] + (b[i + 1] - b[i]) * r - va) * mix;
  }

  // A recording cut into frames: by its own cycles where it holds a pitch, so that each frame is one
  // turn of the wave; else in plain pieces of 2048. Returns { data, frames, cycle } (cycle 0: pieces).
  function wavetableFrom(sound, sr) {
    let first = 0;
    while (first < sound.length && Math.abs(sound[first]) < 1e-3) first++;
    const x = sound.subarray(first), N = Math.min(4096, x.length >> 1);
    // The period, by how well the sound matches itself a little later (the first good match).
    let cycle = 0;
    const lo = Math.floor(sr / 2000), hi = Math.min(Math.floor(sr / 30), x.length - N - 1);
    const from = Math.max(0, Math.min(x.length - N - hi - 1, x.length >> 3));
    if (N > 256 && hi > lo) {
      const fit = new Float64Array(hi + 2);
      for (let lag = lo; lag <= hi + 1; lag++) {
        let ab = 0, aa = 0, bb = 0;
        for (let i = from; i < from + N; i++) { const a = x[i], b = x[i + lag] || 0; ab += a * b; aa += a * a; bb += b * b; }
        fit[lag] = ab / Math.sqrt(aa * bb || 1);
      }
      let best = 0;
      for (let lag = lo + 1; lag <= hi; lag++) if (fit[lag] > fit[lag - 1] && fit[lag] >= fit[lag + 1] && fit[lag] > best) best = fit[lag];
      if (best > 0.7) {
        for (let lag = lo + 1; lag <= hi; lag++) if (fit[lag] > fit[lag - 1] && fit[lag] >= fit[lag + 1] && fit[lag] >= best * 0.93) {
          const a = fit[lag - 1], b = fit[lag], c = fit[lag + 1];
          cycle = lag + (0.5 * (a - c)) / (a - 2 * b + c || 1);
          break;
        }
      }
    }
    const step = cycle || SIZE, whole = Math.max(1, Math.floor((x.length - 1) / step)), frames = Math.min(MOST, whole);
    const data = new Float32Array(frames * SIZE);
    for (let f = 0; f < frames; f++) {
      const begin = Math.floor(frames > 1 ? (f * (whole - 1)) / (frames - 1) : 0) * step;
      const out = data.subarray(f * SIZE, (f + 1) * SIZE);
      for (let i = 0; i < SIZE; i++) {
        const at = begin + (i / SIZE) * step, j = Math.floor(at), r = at - j;
        out[i] = (x[j] || 0) * (1 - r) + (x[j + 1] || 0) * r;
      }
      // About the middle, the two ends meeting, and every frame as loud as the others.
      let mean = 0;
      for (let i = 0; i < SIZE; i++) mean += out[i];
      const gap = out[SIZE - 1] - out[0];
      for (let i = 0; i < SIZE; i++) out[i] -= mean / SIZE + gap * (i / SIZE - 0.5);
      let peak = 0;
      for (const v of out) peak = Math.max(peak, Math.abs(v));
      if (peak > 1e-4) for (let i = 0; i < SIZE; i++) out[i] /= peak;
    }
    return { data, frames, cycle };
  }

  // ----------------------------------------------------------------- warps
  // Two in a row. Some bend where in the cycle is read, some change what comes out; those marked
  // "FM in" take the signal on the FM input.
  const WARPS = ['Off', 'Sync', 'Window sync', 'Bend +', 'Bend −', 'Bend ±', 'Pulse width', 'Asym', 'Mirror', 'Quantize', 'PD (FM in)', 'FM (FM in)', 'Ring mod (FM in)', 'AM (FM in)', 'Fold', 'Clip', 'Low-pass', 'High-pass'];
  const TAKES_INPUT = [10, 11, 12, 13];
  function warpPhase(mode, a, p, mod) {
    switch (mode) {
      case 1: case 2: return frac(p * (1 + a * 7));
      case 3: return p ** (1 + 3 * a);
      case 4: return p ** (1 / (1 + 3 * a));
      case 5: { const q = 2 * p - 1; return (Math.sign(q) * Math.abs(q) ** (1 + 3 * a) + 1) / 2; }
      case 6: return Math.min(0.999999, p / (1 - 0.95 * a));
      case 7: { const knee = 0.5 + 0.48 * a; return p < knee ? (0.5 * p) / knee : 0.5 + (0.5 * (p - knee)) / (1 - knee); }
      case 8: return Math.min(0.999999, p + ((p < 0.5 ? 2 * p : 2 - 2 * p) - p) * a);
      case 9: { if (a <= 0) return p; const n = Math.max(2, Math.round(2 ** (8 - 7 * a))); return Math.floor(p * n) / n; }
      case 10: return frac(p + mod * a);
      default: return p;
    }
  }
  // `at`: where in the cycle the voice is, before warping.
  function warpOut(mode, a, v, at, mod) {
    switch (mode) {
      case 2: return v * (1 - a + a * Math.sin(Math.PI * at));
      case 12: return v * (1 - a + a * mod);
      case 13: return v * (1 - a + a * (0.5 + 0.5 * mod));
      case 14: return a > 0 ? v * (1 - Math.min(1, a * 8)) + Math.sin(v * (1 + a * 7) * Math.PI / 2) * Math.min(1, a * 8) : v;
      case 15: return clamp(v * (1 + a * 15), -1, 1);
      default: return v;
    }
  }
  // How much higher the top of the wave is for a warp, for choosing how many harmonics to keep.
  const warpReach = (mode, a) => (mode === 1 || mode === 2 ? 1 + a * 7 : mode >= 3 && mode <= 8 ? 1 + 3 * a : 1);

  // How the voices of a stack are spread in pitch: where voice n of `many` sits, -1..1.
  const SPREADS = ['Linear', 'Super', 'Exponential', 'Inverted', 'Random'];
  function detuneAt(mode, n, many) {
    if (many < 2) return 0;
    const s = (n / (many - 1)) * 2 - 1, a = Math.abs(s), sign = Math.sign(s);
    if (mode === 1) return sign * a ** 1.5 * (a === 1 ? 1 : 0.85 + 0.3 * noise(n, 5));
    if (mode === 2) return (sign * (8 ** a - 1)) / 7;
    if (mode === 3) return sign * (1 - (1 - a) ** 2.5);
    if (mode === 4) return noise(n, 11) * 2 - 1;
    return s;
  }

  // The position's frame and `count` frames along the table, for the module's picture; `cycle` is the
  // one now playing, with its warps.
  function wavetableView(params, count = 24, points = 120) {
    const p = { ...defaults('wavetable'), ...params }, t = table(p.table, p.wt), shown = Math.min(count, t.count);
    const read = (pos) => Array.from({ length: points }, (_, i) => readTable(t, pos, i / points, 50, !!p.smooth));
    const cycle = Array.from({ length: points }, (_, i) => {
      const at = i / points;
      let q = warpPhase(p.warp1, p.w1, at, 0);
      q = warpPhase(p.warp2, p.w2, q, 0);
      return warpOut(p.warp2, p.w2, warpOut(p.warp1, p.w1, readTable(t, p.position, q, 50, !!p.smooth), at, 0), at, 0);
    });
    return { frames: Array.from({ length: shown }, (_, i) => read(shown > 1 ? i / (shown - 1) : 0)), cycle, position: clamp(p.position, 0, 1), count: t.count };
  }

  // What the sample player plays when nothing has been loaded: a short sung-like note.
  let builtIn = null;
  function defaultSample() {
    if (builtIn) return builtIn;
    const sr = 48000, data = new Float32Array(sr);
    for (let h = 1; h <= 20; h++) {
      const a = (Math.exp(-(((h - 3) / 1.5) ** 2)) + 0.4 * Math.exp(-(((h - 9) / 2) ** 2)) + 0.3 / h) * 0.6;
      for (let i = 0; i < sr; i++) data[i] += a * Math.sin((TAU * C4 * h * i) / sr) * Math.exp((-i / sr) * (1 + h * 0.3)) * Math.min(1, i / 200);
    }
    return (builtIn = { data, sr });
  }

  const CHORDS = [['Major', [0, 4, 7]], ['Minor', [0, 3, 7]], ['Major 7', [0, 4, 7, 11]], ['Minor 7', [0, 3, 7, 10]], ['Sus 4', [0, 5, 7]], ['Fifths', [0, 7, 12]]];
  // The partials of struck things: ratios to the lowest.
  const BODIES = [['String', [1, 2, 3, 4, 5, 6, 7, 8]], ['Bar', [1, 2.756, 5.404, 8.933, 13.34, 18.64]], ['Bell', [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011]], ['Drum head', [1, 1.594, 2.136, 2.296, 2.653, 2.918, 3.156, 3.501]], ['Glass', [1, 2.32, 4.25, 6.63, 9.38]]];

  // ----------------------------------------------------------- the many-typed filter
  // [name, how it is worked, poles or stages or sign]
  const FILTERS = [
    ...[6, 12, 18, 24, 48].map((db) => [`Low ${db}`, 'low', db / 6]), ...[6, 12, 18, 24, 48].map((db) => [`High ${db}`, 'high', db / 6]),
    ['Band 12', 'band', 1], ['Band 24', 'band', 2], ['Peak', 'peak', 1], ['Notch 12', 'notch', 1], ['Notch 24', 'notch', 2], ['All-pass', 'all', 1],
    ['Ladder 12', 'ladder', 2], ['Ladder 18', 'ladder', 3], ['Ladder 24', 'ladder', 4], ['Acid ladder', 'acid', 4],
    ['Low → High', 'morph', 0], ['Low → Band', 'morph', 1], ['Band → Notch', 'morph', 2],
    ['Comb +', 'comb', 1], ['Comb −', 'comb', -1], ['Flange +', 'flange', 1], ['Flange −', 'flange', -1],
    ['Phaser 4', 'phaser', 4], ['Phaser 8', 'phaser', 8], ['Phaser 12', 'phaser', 12], ['Vowels', 'vowel', 3], ['Diffuser', 'diffuse', 4],
    ['Ring mod', 'ring', 1], ['Sample & hold', 'hold', 1],
  ];
  const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010], [570, 840, 2410], [300, 870, 2240]];
  // What Var does, for the types that use it: morph, damping (comb), spread (phaser), vowel, size.
  function multiFilter(x, s) {
    const z = (s.z = s.z || new Float64Array(16)), buf = (s.buf = s.buf || new Float32Array(Math.ceil(x.sr / 15)));
    s.w = s.w || 0; s.p = s.p || 0;
    let low = 0, band = 0, high = 0;
    // One two-pole stage, its state at z[n] and z[n + 1].
    const two = (v, g, q, n) => {
      const a1 = 1 / (1 + g * (g + q)), v3 = v - z[n + 1];
      band = a1 * z[n] + a1 * g * v3;
      low = z[n + 1] + g * band;
      z[n] = 2 * band - z[n];
      z[n + 1] = 2 * low - z[n + 1];
      high = v - q * band - low;
    };
    const one = (v, g, n) => { const d = ((v - z[n]) * g) / (1 + g), y = d + z[n]; z[n] = y + d; return y; };
    const delayed = (d) => { let at = s.w - d; while (at < 0) at += buf.length; const n = Math.floor(at), f = at - n; return buf[n % buf.length] * (1 - f) + buf[(n + 1) % buf.length] * f; };
    const keep = (v) => { buf[s.w] = v; s.w = (s.w + 1) % buf.length; };
    return (i, out) => {
      const p = x.p, [, kind, many] = FILTERS[p.type];
      const dry = i(0), res = clamp(p.res + i(2) * p.resIn, 0, 1), vary = clamp(p.vary + i(3) * p.varIn, 0, 1);
      const f = clamp(p.cutoff * 2 ** (i(1) * p.amount) * x.fm, 16, Math.min(x.sr * 0.45, 22000));
      const v = p.drive > 1 ? Math.tanh(dry * p.drive) : dry * p.drive;
      let y = v;
      if (kind === 'low' || kind === 'high' || kind === 'band' || kind === 'peak' || kind === 'notch' || kind === 'all' || kind === 'morph') {
        const g = Math.tan((Math.PI * f) / x.sr), q = 2 - 1.96 * res;
        if (kind === 'low' || kind === 'high') {
          if (many % 2) { const l = one(y, g, 14); y = kind === 'low' ? l : y - l; }
          for (let n = 0, stages = many >> 1; n < stages; n++) { two(y, g, n === stages - 1 ? q : 1.414, n * 2); y = kind === 'low' ? low : high; }
        } else if (kind === 'band') for (let n = 0; n < many; n++) { two(y, g, q, n * 2); y = band * q; } else if (kind === 'notch') for (let n = 0; n < many; n++) { two(y, g, q, n * 2); y -= q * band; } else {
          two(v, g, kind === 'peak' ? 0.5 : q, 0);
          if (kind === 'peak') y = v + band * res * 4;
          else if (kind === 'all') y = v - 2 * q * band;
          else {
            const from = many === 2 ? band * q : low, to = many === 0 ? high : many === 1 ? band * q : v - q * band;
            y = from + (to - from) * vary;
          }
        }
      } else if (kind === 'ladder' || kind === 'acid') {
        const g = 1 - Math.exp((-TAU * f) / x.sr), acid = kind === 'acid';
        let u = Math.tanh(v - (acid ? 4.6 : 3.8) * res * z[3]);
        for (let n = 0; n < 4; n++) { z[n] += g * (u - z[n]); u = acid ? Math.tanh(z[n] * 1.2) : z[n]; }
        y = (acid ? Math.tanh(z[3] * 1.5) : z[many - 1]) * (1 + res);
      } else if (kind === 'comb' || kind === 'flange') {
        const heard = delayed(clamp(x.sr / f, 2, buf.length - 2));
        z[0] += (heard - z[0]) * (1 - vary * 0.9);
        const fb = many * res * 0.98;
        keep(v + z[0] * fb);
        y = kind === 'comb' ? (v + z[0] * fb) * (1 - res * 0.5) : (v + many * z[0]) * 0.6;
      } else if (kind === 'phaser') {
        let u = v + z[15] * res * 0.93;
        for (let n = 0; n < many; n++) {
          const at = Math.min(f * 2 ** (vary * 4 * (n / many - 0.5)), x.sr * 0.45), g = Math.tan((Math.PI * at) / x.sr);
          u = 2 * one(u, g, n) - u;
        }
        z[15] = u;
        y = (v + u) * 0.6;
      } else if (kind === 'vowel') {
        const at = vary * (VOWELS.length - 1), a = Math.min(VOWELS.length - 2, at | 0), t = at - a, q = 0.35 - 0.31 * res;
        let sum = 0;
        for (let n = 0; n < 3; n++) {
          const centre = (VOWELS[a][n] + (VOWELS[a + 1][n] - VOWELS[a][n]) * t) * (f / 1000);
          two(v, Math.tan((Math.PI * Math.min(centre, x.sr * 0.45)) / x.sr), q, n * 2);
          sum += band * q * [2.6, 1.8, 0.9][n];
        }
        y = sum;
      } else if (kind === 'diffuse') {
        // Short all-passes one after another, sharing one delay line.
        const part = Math.floor(buf.length / many);
        let u = v;
        for (let n = 0; n < many; n++) {
          const d = clamp(Math.round((x.sr / f) * (1 + n * (0.37 + vary))), 2, part - 2);
          const at = n * part + ((s.w - d + part) % part), heard = buf[at], g = 0.3 + 0.6 * res, store = u + g * heard;
          u = heard - g * store;
          buf[n * part + s.w] = store;
        }
        s.w = (s.w + 1) % part;
        y = u;
      } else if (kind === 'ring') {
        s.p = frac(s.p + f / x.sr);
        y = v * Math.sin(TAU * s.p) * (1 + res);
      } else { // sample and hold
        s.p += (f * 2) / x.sr;
        if (s.p >= 1) { s.p = frac(s.p); z[0] = v + (z[0] - v) * res * 0.6; }
        y = z[0];
      }
      out[0] = dry + (clamp(y, -8, 8) - dry) * p.mix;
    };
  }

  // ------------------------------------------------------------ the game of life
  // Sixteen by sixteen, the edges joined. A grid is sixteen rows, each a number with a bit a cell.
  const BIRTHS = ['3', '36', '2', '3678', '1357', '34', '35'], SURVIVES = ['23', '125', '', '34678', '1357', '12345', '45678'];
  const SEEDS = ['Glider', 'R-pentomino', 'Acorn', 'Spaceship', 'Pentadecathlon', 'Random', 'Drawn'];
  const SHAPED = [['.#.', '..#', '###'], ['.##', '##.', '.#.'], ['.#.....', '...#...', '##..###'], ['.#..#', '#....', '#...#', '####.'], ['########', '#.####.#', '########']];
  const bits = (digits) => [...digits].reduce((m, d) => m | (1 << Number(d)), 0);
  function lifeSeed(p) {
    if (p.seed === 6 && p.cells) return p.cells.slice();
    const rows = new Array(16).fill(0);
    if (p.seed >= 5) {
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if ((hash(Math.round(p.variation) + 101, y * 16 + x) + 1) / 2 < p.density) rows[y] |= 1 << x;
      return rows;
    }
    const shape = SHAPED[p.seed], top = 8 - (shape.length >> 1), left = 8 - (shape[0].length >> 1);
    shape.forEach((line, y) => [...line].forEach((c, x) => { if (c === '#') rows[top + y] |= 1 << (left + x); }));
    return rows;
  }
  // The next generation. `born` is filled with the cells that have just come to life.
  function lifeStep(rows, birth, survive, born) {
    const next = new Array(16).fill(0);
    for (let y = 0; y < 16; y++) {
      const near = [rows[(y + 15) % 16], rows[y], rows[(y + 1) % 16]];
      for (let x = 0; x < 16; x++) {
        let n = 0;
        for (let r = 0; r < 3; r++) for (let d = 15; d <= 17; d++) if (r !== 1 || d !== 16) n += (near[r] >> ((x + d) % 16)) & 1;
        const alive = (rows[y] >> x) & 1;
        if (((alive ? survive : birth) >> n) & 1) next[y] |= 1 << x;
      }
      if (born) born[y] = next[y] & ~rows[y];
    }
    return next;
  }
  const PENTA = [0, 3, 5, 7, 10];
  function lifeModule(x, s) {
    const born = new Array(16).fill(0);
    s.phase = s.phase || new Float64Array(16); s.amp = s.amp || new Float64Array(16); s.want = s.want || new Float64Array(16); s.pan = s.pan || new Float64Array(16);
    s.clock = s.clock || 0; s.wp = s.wp || 0; s.pulse = s.pulse || 0; s.still = s.still || 0;
    const read = (rows) => {
      let total = 0, sx = 0, sy = 0;
      for (let y = 0; y < 16; y++) {
        let count = 0, at = 0;
        for (let c = 0; c < 16; c++) if ((rows[y] >> c) & 1) { count++; at += c; }
        s.want[y] = Math.min(1, count / 4);
        s.pan[y] = count ? at / count / 7.5 - 1 : 0;
        total += count; sx += at; sy += y * count;
      }
      s.density = total / 256;
      s.pitch = total ? (PENTA[Math.round(sy / total) % 5] + 12 * Math.floor(Math.round(sy / total) / 5) + Math.round(sx / total / 4)) / 12 - 1 : 0;
    };
    const fresh = () => { s.rows = lifeSeed(x.p); s.from = JSON.stringify([x.p.seed, x.p.variation, x.p.density, x.p.cells]); s.old = s.rows; s.fade = 1; s.still = 0; read(s.rows); };
    if (!s.rows || s.from !== JSON.stringify([x.p.seed, x.p.variation, x.p.density, x.p.cells])) fresh();
    const advance = () => {
      const next = lifeStep(s.rows, bits(BIRTHS[x.p.birth]), bits(SURVIVES[x.p.survive]), born);
      s.still = next.every((r, y) => r === s.rows[y]) ? s.still + 1 : 0;
      s.old = s.rows;
      s.rows = next;
      s.fade = 0;
      read(next);
      if (born.some((r) => r)) s.pulse = Math.round(x.sr * 0.005);
      if (x.p.revive && (s.density === 0 || s.still > 3)) fresh();
    };
    return (i, out) => {
      const p = x.p, clock = i(0), reset = i(1);
      if (reset > 0.5 && !(s.r > 0.5)) fresh();
      s.r = reset;
      if (x.wired(0)) { if (clock > 0.5 && !(s.was > 0.5)) advance(); s.was = clock; } else {
        s.clock += p.rate / x.sr;
        if (s.clock >= 1) { s.clock = frac(s.clock); advance(); }
      }
      // Each row is a note: up the pentatonic scale from the key, to the side its cells are on.
      const glide = 1 - Math.exp(-1 / (0.004 * x.sr)), base = C4 * 2 ** ((x.pitch() - 72 + p.semi) / 12 + i(2));
      let l = 0, r = 0;
      for (let y = 0; y < 16; y++) {
        const a = (s.amp[y] += (s.want[y] - s.amp[y]) * glide);
        const note = 15 - y, f = base * 2 ** ((PENTA[note % 5] + 12 * Math.floor(note / 5)) / 12);
        s.phase[y] = frac(s.phase[y] + (f / x.sr) * x.fm);
        if (a < 1e-4 || f > 18000) continue;
        const v = a * Math.sin(TAU * s.phase[y]) / (1 + note * 0.12);
        l += v * (1 - s.pan[y] * 0.8);
        r += v * (1 + s.pan[y] * 0.8);
      }
      out[0] = l * 0.45;
      out[1] = r * 0.45;
      // The whole grid read row by row as one cycle of a wave, crossfaded between generations.
      const d = clamp((C4 * 2 ** ((x.pitch() - 60 + p.semi) / 12 + i(2))) / x.sr, 0, 0.49);
      s.wp = frac(s.wp + (x.fm === 1 ? d : clamp(d * x.fm, -0.49, 0.49)));
      const at = s.wp * 256, n = at | 0, t = at - n;
      const cell = (rows, k) => ((rows[(k >> 4) & 15] >> (k & 15)) & 1 ? 1 : -1);
      const wavetone = (rows) => cell(rows, n) * (1 - t) + cell(rows, (n + 1) & 255) * t;
      s.fade = Math.min(1, s.fade + 1 / (0.01 * x.sr));
      out[2] = (wavetone(s.old) * (1 - s.fade) + wavetone(s.rows) * s.fade) * 0.5;
      out[3] = s.pulse > 0 ? 1 : 0;
      if (s.pulse > 0) s.pulse--;
      out[4] = s.pitch;
      out[5] = Math.min(1, s.density * 4);
    };
  }

  // ------------------------------------------------------------ drawn shapes
  // A shape is points [across 0..1, height 0..1, bend], as in the drum layers' envelopes: a bend
  // above 0 starts slowly. Lengths and snapping are in beats.
  const BEATS = [['1/64', 1 / 16], ['1/32', 1 / 8], ['1/16 triplet', 1 / 6], ['1/16', 1 / 4], ['1/8 triplet', 1 / 3], ['1/8', 1 / 2], ['1/4 triplet', 2 / 3], ['1/4', 1], ['1/2', 2], ['1 bar', 4], ['2 bars', 8], ['4 bars', 16]];
  const SNAPS = [['Off', 0], ['1/4', 1], ['1/8', 1 / 2], ['1/8 triplet', 1 / 3], ['1/16', 1 / 4], ['1/16 triplet', 1 / 6], ['1/32', 1 / 8], ['1/64', 1 / 16]];
  const PLUCK = [[0, 0, 0], [0.02, 1, 0], [1, 0, -0.6]];
  const bendAt = (v, c) => (v <= 0 ? 0 : v >= 1 ? 1 : !c || Math.abs(c) < 1e-3 ? v : Math.expm1(6 * c * v) / Math.expm1(6 * c));
  function shapeAt(points, u) {
    const last = points.length - 1;
    if (u <= points[0][0]) return points[0][1];
    for (let n = 1; n <= last; n++) {
      if (u < points[n][0]) {
        const a = points[n - 1], b = points[n];
        return a[1] + (b[1] - a[1]) * bendAt((u - a[0]) / (b[0] - a[0]), a[2]);
      }
    }
    return points[last][1];
  }
  // A curve drawn on a module (`points` in its settings): made sound and put in order once, and kept
  // until the settings hold another list.
  function drawnOf(x, s) {
    const p = x.p.points;
    if (p !== s.src) {
      s.src = p;
      const ok = Array.isArray(p) && p.length > 1 && p.every(Array.isArray);
      s.pts = ok ? (root.DSP || require('./dsp.js')).curves.clean(p).slice().sort((a, b) => a[0] - b[0]) : null;
    }
    return s.pts;
  }
  // How long one pass of a Shape module lasts, in ms.
  const shapeMs = (p, bpm) => (p.timing === 1 ? (60000 / Math.max(1, bpm)) * BEATS[p.beats][1] : p.time);
  function shapeModule(x, s) {
    s.pos = s.pos || 0; s.pulse = s.pulse || 0;
    return (i, out) => {
      const p = x.p, trig = i(0), points = p.points && p.points.length > 1 ? p.points : PLUCK;
      if (trig > 0.5 && !(s.was > 0.5)) { s.pos = 0; s.done = false; }
      s.was = trig;
      // Something plugged into "at" reads the shape there instead: a phasor makes it a wave.
      let u;
      if (x.wired(2)) u = i(2) === 1 ? 1 : frac(i(2)); else u = s.pos;
      // (An LFO drawn on it is timed by how long the pass lasts.)
      const own = drawnOf(x, s);
      const v = own && dsp().curves.drawn(own) ? clamp(dsp().curves.at(own, u, x.bpm || 120, 1, shapeMs(p, x.bpm)), 0, 1) : shapeAt(points, u);
      out[0] = v;
      out[1] = v * 2 - 1;
      out[2] = s.pulse > 0 ? 1 : 0;
      if (s.pulse > 0) s.pulse--;
      if (s.done && p.mode === 0) return;
      s.pos += (1000 / (Math.max(0.05, shapeMs(p, x.bpm)) * x.sr)) * (x.wired(1) ? 2 ** (i(1) * p.amount) : 1) * x.fm;
      if (s.pos < 0) s.pos = p.mode === 1 ? frac(s.pos) : 0;
      if (s.pos >= 1) {
        s.pulse = Math.round(x.sr * 0.002);
        if (p.mode === 1) s.pos = frac(s.pos); else { s.pos = 1; s.done = true; }
      }
    };
  }

  // Each module: inputs [key, label, what it takes when nothing is plugged in], outputs (names), params,
  // and make(), which returns the function worked once a sample: (in, out) with in(i) reading input i.
  // ------------------------------------------------------------------ grains
  const GRAIN_BUILT = ['Harmonic sweep', 'Vowel pad', 'Glass bells', 'Breath and string']; // (cloud.js's)
  const GRAIN_SOURCES = ['Loaded sample', ...GRAIN_BUILT, 'Input (live)'];
  const GRAIN_LIVE = GRAIN_SOURCES.length - 1, GRAINS_MOST = 96;
  const GRAIN_SHAPES = ['Smooth', 'Triangle', 'Struck', 'Swell', 'Flat'];
  const grainWindow = (shape, u) => {
    if (u <= 0 || u >= 1) return 0;
    if (shape === 1) return 1 - Math.abs(2 * u - 1);
    if (shape === 2 || shape === 3) { const t = shape === 2 ? u : 1 - u; return t < 0.03 ? t / 0.03 : ((1 - t) / 0.97) ** 3; }
    if (shape === 4) { const edge = Math.min(u, 1 - u) / 0.1; return edge >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * edge); }
    return 0.5 - 0.5 * Math.cos(TAU * u);
  };
  // A recording with its top taken off, for grains that play it fast (2, 4 or 8 times), so that what
  // would fold back down is not there: a windowed-sinc low-pass, made when first asked for.
  const grainCopies = new WeakMap();
  function grainCopy(data, level) {
    if (!level) return data;
    let made = grainCopies.get(data);
    if (!made) grainCopies.set(data, (made = []));
    if (made[level]) return made[level];
    const cut = 0.45 / 2 ** level, half = 8 << level, taps = new Float64Array(half * 2 + 1);
    let sum = 0;
    for (let n = -half; n <= half; n++) {
      const t = n + half, w = 0.42 - 0.5 * Math.cos((TAU * t) / (2 * half)) + 0.08 * Math.cos((2 * TAU * t) / (2 * half));
      sum += taps[t] = (n ? Math.sin(TAU * cut * n) / (Math.PI * n) : 2 * cut) * w;
    }
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      let v = 0;
      for (let t = Math.max(0, half - i), end = Math.min(taps.length, data.length - i + half); t < end; t++) v += data[i + t - half] * taps[t];
      out[i] = v / sum;
    }
    return (made[level] = out);
  }
  // Four points round `at` (a Hermite curve); `data` goes round from its end to its start.
  function grainRead(data, at) {
    const size = data.length, i = Math.floor(at), f = at - i;
    const n = ((i % size) + size) % size;
    const a = data[n ? n - 1 : size - 1], b = data[n], c = data[(n + 1) % size], d = data[(n + 2) % size];
    return ((((3 * (b - c) + d - a) * f + (2 * a - 5 * b + 4 * c - d)) * f + (c - a)) * f) * 0.5 + b;
  }
  // The built-in sounds, each three seconds at middle C. (Made here, not taken from cloud.js, as
  // this file runs by itself on the audio thread and in the workers.)
  const grainMade = [];
  const GRAIN_MAKE = [
    // A sweep: a bump of loud harmonics climbing from the 1st to the 8th.
    (t) => { let v = 0; for (let h = 1; h <= 10; h++) v += ((0.25 + Math.exp(-((h - 1 - (7 * t) / 3) ** 2) / 3)) / h) * Math.sin(TAU * C4 * h * t); return v; },
    // A voice whose vowel keeps changing.
    (t) => { let v = 0; const a = 500 + 300 * Math.sin(t * 1.7), b = 1500 + 700 * Math.sin(t * 1.1 + 1); for (let h = 1; h <= 24; h++) { const f = C4 * h; v += (Math.exp(-(((f - a) / 140) ** 2)) + 0.6 * Math.exp(-(((f - b) / 220) ** 2)) + 0.25 / h) / (1 + h * 0.08) * Math.sin(TAU * f * t + h * h); } return v; },
    // Six bells, one each half second.
    (t) => { let v = 0; for (let n = 0; n < 6; n++) { const since = t - n * 0.5; if (since < 0) continue; const f = C4 * [1, 1.5, 2, 1.25, 3, 2.5][n]; v += Math.exp(-since * 2.2) * Math.min(1, since * 400) * (Math.sin(TAU * f * since) + 0.5 * Math.sin(TAU * f * 2.76 * since) + 0.25 * Math.sin(TAU * f * 5.4 * since)); } return v; },
    // A bowed string with some breath in it.
    (t, i) => { let v = 0; for (let h = 1; h <= 14; h++) v += (Math.sin(TAU * C4 * h * t * (1 + 0.001 * Math.sin(TAU * 0.7 * t))) / h) * (1 + 0.4 * Math.sin(t * h)); return v + hash(i, 7) * 0.15 * (1 + Math.sin(t * 2.3)); },
  ];
  function grainBuilt(n) {
    if (!grainMade[n]) {
      const sr = 48000, data = Float32Array.from({ length: 3 * sr }, (_, i) => GRAIN_MAKE[n](i / sr, i) * Math.min(1, i / 500, (3 * sr - i) / 2000));
      let most = 1e-9;
      for (const v of data) most = Math.max(most, Math.abs(v));
      for (let i = 0; i < data.length; i++) data[i] *= 0.9 / most;
      grainMade[n] = { data, sr };
    }
    return grainMade[n];
  }
  const grainSound = (x, source) => (source > 0 ? grainBuilt(source - 1) : x.sample());
  function grainModule(x, s) {
    s.grains = s.grains || [];
    s.count = s.count || 0;
    s.wait = s.wait === undefined ? 0 : s.wait;
    s.scan = s.scan || 0;
    s.written = s.written || 0;
    s.head = s.head || 0;
    const rand = (which) => hash(s.count, which); // -1 to 1, the same every time the note is rendered
    const start = (p, i, live, frozen) => {
      const sound = live ? { data: s.ring, sr: x.sr } : grainSound(x, p.source), { data, sr } = sound;
      if (!data || data.length < 8 || (live && s.written < 8)) return;
      const semi = p.semi + i(0) * p.depth + (p.track ? x.pitch() - 60 : 0) + rand(3) * p.scatter;
      const back = p.direction === 1 || (p.direction === 2 && rand(4) < 0);
      const speed = Math.max(-16, Math.min(16, (sr / x.sr) * 2 ** (semi / 12) * x.fm)) * (back ? -1 : 1);
      const fast = Math.abs(speed);
      let long = Math.max(16, Math.round((clamp(p.length, 5, 1000) / 1000) * x.sr));
      const spot = p.position + i(1) * p.amount + s.scan + rand(1) * p.spray * 0.5;
      let at;
      if (live) {
        const size = data.length, kept = Math.min(s.written, size);
        long = Math.min(long, Math.max(16, Math.floor((kept - 8) / (fast + 1))));
        // How far behind the writing a grain starts, so that it neither catches it up nor is caught.
        const least = speed > 0 ? Math.max(4, long * (frozen ? fast : Math.max(0, fast - 1)) + 4) : 4;
        const most = Math.max(least, kept - 4 - (speed > 0 ? (frozen ? 0 : long * Math.max(0, 1 - fast)) : long * (fast + (frozen ? 0 : 1))));
        const where = spot - Math.floor(spot);
        at = s.head - (least + (1 - (spot === 1 ? 1 : where)) * (most - least));
      } else at = (spot === 1 ? 1 : spot - Math.floor(spot)) * (data.length - 1);
      // (Played fast, a recording is read from a copy without its top.)
      const level = live || fast <= 1.2 ? 0 : fast <= 2.4 ? 1 : fast <= 4.8 ? 2 : 3;
      const many = Math.max(1, clamp(p.density, 0.5, 200) * (long / x.sr) * 0.5), pan = clamp(rand(5) * p.width, -1, 1);
      if (s.grains.length >= GRAINS_MOST) return;
      s.grains.push({ data: grainCopy(data, level), at, speed, n: 0, long, shape: p.shape, live,
        l: Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2 / Math.sqrt(many), r: Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2 / Math.sqrt(many) });
    };
    return (i, out) => {
      const p = x.p, live = p.source === GRAIN_LIVE, frozen = p.freeze === 1 || i(4) > 0.5;
      if (live) {
        const size = Math.max(64, Math.round(clamp(p.buffer, 0.2, 10) * x.sr));
        if (!s.ring || s.ring.length !== size) { s.ring = new Float32Array(size); s.head = 0; s.written = 0; s.grains = s.grains.filter((g) => !g.live); }
        if (!frozen) { s.ring[s.head] = i(3); s.head = (s.head + 1) % size; s.written++; }
      } else if (!frozen && p.scan) s.scan = (s.scan + p.scan / Math.max(1, (grainSound(x, p.source).data.length / grainSound(x, p.source).sr) * x.sr)) % 1;
      if (s.wait <= 0) {
        s.count++;
        start(p, i, live, frozen);
        const rate = clamp(p.density * (x.wired(2) ? 2 ** (i(2) * p.dens) : 1), 0.25, 400);
        s.wait += (x.sr / rate) * Math.max(0.05, 1 + rand(2) * p.jitter);
      }
      s.wait -= 1;
      let left = 0, right = 0, kept = 0;
      for (let n = 0; n < s.grains.length; n++) {
        const g = s.grains[n];
        let v = grainRead(g.data, g.at) * grainWindow(g.shape, g.n / g.long);
        // (A grain reading what is still coming in fades out rather than run into the writing.)
        if (g.live) { const size = g.data.length, behind = (((s.head - g.at) % size) + size) % size; v *= Math.min(1, Math.min(behind, size - behind) / 32); }
        left += v * g.l;
        right += v * g.r;
        g.at += g.speed;
        if (++g.n < g.long) s.grains[kept++] = g;
      }
      s.grains.length = kept;
      out[0] = left * p.level;
      out[1] = right * p.level;
      p.playhead = p.position;
    };
  }

  // A module that steps on a clock or trigger keeps its own when nothing is cabled there, so it is
  // heard as soon as its output is: `per` steps a beat, in time with the song.
  function ownClock(x, s, i, input, per = 2) {
    if (x.wired(input)) return i(input);
    s.own = (s.own === undefined ? 0 : s.own + (x.bpm * per * x.fm) / (60 * x.sr));
    const at = s.own % 1; // (frequency modulation can run it backwards)
    return (at < 0 ? at + 1 : at) < 0.5 ? 1 : 0;
  }
  const MODULES = {
    // ------------------------------------------------------------ in and out
    // Where the keys come into the patch. With one of these in it, the other modules no longer take
    // the note's pitch and gate by themselves: they get them from the cables.
    midi: { name: 'MIDI input', group: 'In / out', inputs: [], outputs: ['pitch', 'gate', 'velocity'], params: [],
      make: (x) => (i, out) => { out[0] = (x.pitch() - 60) / 12; out[1] = x.gate(); out[2] = x.velocity(); } },
    // The note being played; or, with a MIDI track chosen (a patch effect has no note of its own),
    // that track's, which the page hands over: see feedPatches in modulation.js.
    note: { name: 'Note', group: 'In / out', inputs: [], outputs: ['pitch', 'gate', 'velocity'],
      params: [{ ...list('source', 'MIDI track', ['none']), tracks: true, midi: true, max: 1e9 }],
      make: (x) => (i, out) => {
        const d = x.p.data;
        if (!d) { out[0] = (x.pitch() - 60) / 12; out[1] = x.gate(); out[2] = x.velocity(); return; }
        const n = d.notes, t = x.time();
        let lo = 0, hi = n.length / 4 - 1, found = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (n[4 * mid] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1; }
        // The latest note still held (the gate dips for the last 2 ms of each, so the next one
        // strikes again); with none, the last one played.
        let now = found;
        while (now >= 0 && found - now < 32 && !(t < n[4 * now + 1] - 0.002)) now--;
        const held = now >= 0 && found - now < 32;
        if (!held) now = found;
        out[0] = now < 0 ? 0 : (n[4 * now + 2] - 60) / 12;
        out[1] = held ? 1 : 0;
        out[2] = now < 0 ? 0 : n[4 * now + 3];
      } },
    audioin: { name: 'Audio in', group: 'In / out', inputs: [], outputs: ['left', 'right'], params: [],
      make: (x) => (i, out) => { out[0] = x.left(); out[1] = x.right(); } },
    out: { name: 'Output', group: 'In / out', inputs: [['left', 'left'], ['right', 'right']], outputs: [], params: [k('gain', 'Level', 0, 2, 1)],
      make: (x) => (i) => { const g = x.p.gain; const l = i(0) * g; x.emit(l, x.wired(1) ? i(1) * g : l); } },
    macro: { name: 'Macro', group: 'In / out', inputs: [], outputs: ['value'], params: [list('which', 'Macro', ['1', '2', '3', '4'])],
      make: (x) => (i, out) => { out[0] = x.macro(Math.round(x.p.which)); } },

    // ------------------------------------------------------------ sources
    osc: { name: 'Oscillator', group: 'Oscillators', inputs: [['pitch', 'pitch'], ['phase', 'phase'], ['sync', 'sync'], ['fm', 'FM']], outputs: ['out'],
      params: [list('wave', 'Wave', WAVES, 2), k('semi', 'Semitones', -48, 48, 0, show(' st')), k('fine', 'Fine', -100, 100, 0, show(' ct')),
        k('width', 'Width', 0.02, 0.98, 0.5), k('depth', 'Pitch in ×', -48, 48, 12, show(' st')), k('fm', 'Phase in ×', 0, 4, 0.5), k('lin', 'FM in ×', 0, 16, 1), list('track', 'Follows keys', ['No', 'Yes'], 1)],
      make(x, s) {
        s.p = s.p || 0;
        return (i, out) => {
          const p = x.p, sync = i(2);
          if (sync > 0.5 && !(s.was > 0.5)) s.p = 0;
          s.was = sync;
          const semi = p.semi + p.fine / 100 + i(0) * p.depth + (p.track ? x.pitch() - 60 : 0);
          const d = clamp((C4 * 2 ** (semi / 12)) / x.sr, 0, 0.49);
          out[0] = wave(p.wave, p.fm ? frac(s.p + i(1) * p.fm) : s.p, d, p.width);
          // Linear FM may take the frequency below zero: the phase then runs backwards.
          s.p = frac(s.p + (x.wired(3) ? d * (1 + i(3) * p.lin) : d));
        };
      } },
    swarm: { name: 'Swarm', group: 'Oscillators', inputs: [['pitch', 'pitch']], outputs: ['left', 'right'],
      params: [k('semi', 'Semitones', -48, 48, 0, show(' st')), k('spread', 'Spread', 0, 1, 0.3), k('depth', 'Pitch in ×', -48, 48, 12, show(' st'))],
      make(x, s) {
        s.p = s.p || Array.from({ length: 7 }, (_, n) => frac(n * 0.381));
        return (i, out) => {
          const p = x.p, semi = p.semi + i(0) * p.depth + x.pitch() - 60;
          let l = 0, r = 0;
          for (let n = 0; n < 7; n++) {
            const d = clamp((C4 * 2 ** ((semi + (n - 3) * 0.14 * p.spread) / 12)) / x.sr, 0, 0.49);
            const step = x.fm === 1 ? d : clamp(d * x.fm, -0.49, 0.49);
            const v = wave(2, s.p[n], d, 0.5);
            s.p[n] = frac(s.p[n] + step);
            l += v * (n % 2 ? 0.25 : 0.75);
            r += v * (n % 2 ? 0.75 : 0.25);
          }
          out[0] = l * 0.4;
          out[1] = r * 0.4;
        };
      } },
    wavetable: { name: 'Wavetable', group: 'Oscillators', inputs: [['pitch', 'pitch'], ['position', 'position'], ['phase', 'phase'], ['fm', 'FM']], outputs: ['left', 'right'],
      params: [list('table', 'Table', TABLE_NAMES), list('smooth', 'Between frames', ['Stepped', 'Smooth'], 1),
        k('oct', 'Octave', -4, 4, 0, show('')), k('semi', 'Semitones', -48, 48, 0, show(' st')), k('fine', 'Fine', -100, 100, 0, show(' ct', 0)), k('coarse', 'Coarse', -64, 64, 0, show(' st', 2)),
        k('position', 'Position', 0, 1, 0.3), k('unison', 'Unison', 1, 16, 1, show('')), k('detune', 'Detune', 0, 1, 0.2), k('blend', 'Blend', 0, 1, 0.5),
        list('spreadMode', 'Detune mode', SPREADS), k('range', 'Range', 0, 24, 0.5, show(' st', 2)), k('spread', 'Width', 0, 1, 0.7), k('startPhase', 'Phase', 0, 360, 0, show('°', 0)), k('rand', 'Random phase', 0, 100, 100, show(' %', 0)),
        list('warp1', 'Warp 1', WARPS), k('w1', 'Warp 1 amount', 0, 1, 0), list('warp2', 'Warp 2', WARPS), k('w2', 'Warp 2 amount', 0, 1, 0),
        k('pan', 'Pan', -1, 1, 0), k('level', 'Level', 0, 1.5, 1),
        k('depth', 'Pitch in ×', -48, 48, 12, show(' st')), amount('Position in ×', 0.5), k('pm', 'Phase in ×', 0, 4, 0.5), k('lin', 'FM in ×', 0, 16, 1), list('track', 'Follows keys', ['No', 'Yes'], 1)],
      make(x, s) {
        // Where each voice is in its cycle; what is added to that for its start is set by the knobs.
        s.p = s.p && s.p.length === 16 ? s.p : new Array(16).fill(0);
        s.lp = s.lp || [0, 0];
        const gains = new Float64Array(16), pitches = new Float64Array(16);
        let was = '';
        return (i, out) => {
          const p = x.p, frames = table(p.table, p.wt), many = Math.max(1, Math.min(16, Math.round(p.unison)));
          const semi = p.semi + p.oct * 12 + p.fine / 100 + p.coarse + i(0) * p.depth + (p.track ? x.pitch() - 60 : 0), pos = p.position + i(1) * p.amount;
          const m1 = p.warp1, m2 = p.warp2, a1 = clamp(p.w1, 0, 1), a2 = clamp(p.w2, 0, 1);
          const wired = x.wired(3), mod = wired ? i(3) : 0, taken = TAKES_INPUT.includes(m1) || TAKES_INPUT.includes(m2);
          // (The FM input bends the frequency unless a warp has taken it.)
          let bend = wired && !taken ? 1 + mod * p.lin : 1;
          if (m1 === 11) bend *= 1 + mod * a1 * 8;
          if (m2 === 11) bend *= 1 + mod * a2 * 8;
          const shift = i(2) * p.pm + p.startPhase / 360, rand = p.rand / 100;
          // The stack only needs working out again when one of its knobs has moved.
          const now = `${many} ${p.spreadMode} ${p.blend} ${p.detune} ${p.range}`;
          if (now !== was) {
            was = now;
            let sum = 0;
            for (let n = 0; n < many; n++) {
              const middle = many < 3 || Math.abs((n / (many - 1)) * 2 - 1) <= 1 / (many - 1) + 1e-9;
              gains[n] = many < 3 ? 1 : Math.min(1, 2 * (middle ? 1 - p.blend : p.blend));
              pitches[n] = detuneAt(p.spreadMode, n, many) * p.detune * p.range;
              sum += gains[n] * gains[n];
            }
            const g = 0.8 / Math.sqrt(sum || 1);
            for (let n = 0; n < many; n++) gains[n] *= g;
          }
          const reach = warpReach(m1, a1) * warpReach(m2, a2), base = C4 * 2 ** (semi / 12), smooth = !!p.smooth;
          let l = 0, r = 0;
          for (let n = 0; n < many; n++) {
            const side = many > 1 ? (n / (many - 1)) * 2 - 1 : 0;
            const freq = pitches[n] ? base * 2 ** (pitches[n] / 12) : base;
            const offset = shift + rand * frac(n * 0.618), at = offset ? frac(s.p[n] + offset) : s.p[n];
            let q = m1 ? warpPhase(m1, a1, at, mod) : at;
            if (m2) q = warpPhase(m2, a2, q, mod);
            let v = readTable(frames, pos, q, freq * Math.max(1, Math.abs(bend)) * reach, smooth);
            if (m1) v = warpOut(m1, a1, v, at, mod);
            if (m2) v = warpOut(m2, a2, v, at, mod);
            s.p[n] = frac(s.p[n] + clamp((freq / x.sr) * bend, -0.49, 0.49));
            v *= gains[n];
            l += v * (1 - side * p.spread);
            r += v * (1 + side * p.spread);
          }
          // The two filtering warps work on the whole stack.
          for (const [mode, a] of [[m1, a1], [m2, a2]]) {
            if ((mode !== 16 && mode !== 17) || !a) continue;
            const hzAt = mode === 16 ? 20000 * (1 / 500) ** a : 20 * 500 ** a, c = 1 - Math.exp((-TAU * hzAt) / x.sr);
            s.lp[0] += c * (l - s.lp[0]);
            s.lp[1] += c * (r - s.lp[1]);
            l = mode === 16 ? s.lp[0] : l - s.lp[0];
            r = mode === 16 ? s.lp[1] : r - s.lp[1];
          }
          out[0] = l * p.level * Math.min(1, 1 - p.pan);
          out[1] = r * p.level * Math.min(1, 1 + p.pan);
        };
      } },
    union: { name: 'Analog union', group: 'Oscillators', inputs: [['pitch', 'pitch']], outputs: ['out'],
      params: [k('saw', 'Saw', 0, 1, 0.8), k('pulse', 'Pulse', 0, 1, 0.4), k('tri', 'Triangle', 0, 1, 0), k('sub', 'Sub', 0, 1, 0.4), k('width', 'Width', 0.05, 0.95, 0.5),
        k('drift', 'Drift', 0, 1, 0.25), k('semi', 'Semitones', -48, 48, 0, show(' st')), k('depth', 'Pitch in ×', -48, 48, 12, show(' st'))],
      make(x, s) {
        s.p = s.p || 0; s.sub = s.sub || 0; s.t = s.t || 0;
        return (i, out) => {
          const p = x.p;
          s.t += 1 / x.sr;
          const wander = (Math.sin(TAU * 0.31 * s.t + x.seed) + Math.sin(TAU * 0.83 * s.t + x.seed * 2)) * 0.06 * p.drift;
          const d = clamp((C4 * 2 ** ((p.semi + wander + i(0) * p.depth + x.pitch() - 60) / 12)) / x.sr, 0, 0.49);
          out[0] = (wave(2, s.p, d, 0.5) * p.saw + wave(3, s.p, d, p.width) * p.pulse + wave(1, s.p, d, 0.5) * p.tri + wave(3, s.sub, d / 2, 0.5) * p.sub) * 0.6;
          const step = x.fm === 1 ? d : clamp(d * x.fm, -0.49, 0.49);
          s.p = frac(s.p + step);
          s.sub = frac(s.sub + step / 2);
        };
      } },
    // Position is where it is playing: moved (by hand, a cable, a curve, a macro) it jumps there,
    // the old place fading out over "Jump release" and the new one in over "Jump attack".
    sampler: { name: 'Sample player', group: 'Oscillators', inputs: [['pitch', 'pitch'], ['trig', 'trig', 'gate'], ['start', 'start']], outputs: ['out'],
      params: [k('position', 'Position', 0, 1, 0), list('slice', 'Slices', ['No', 'Yes']), k('jumpA', 'Jump attack', 0, 500, 5, ms), k('jumpR', 'Jump release', 0, 500, 5, ms),
        k('semi', 'Semitones', -48, 48, 0, show(' st')), k('start', 'Start', 0, 0.99, 0), list('loop', 'Loop', ['No', 'Yes']), k('depth', 'Pitch in ×', -48, 48, 12, show(' st')),
        amount('Start in ×', 0.5), list('track', 'Follows keys', ['No', 'Yes'], 1)],
      make(x, s) {
        s.at = s.at === undefined ? -1 : s.at;
        s.gain = s.gain === undefined ? 1 : s.gain;
        s.old = s.old === undefined ? -1 : s.old;
        const read = (data, at) => {
          if (at < 0 || at >= data.length - 1) return 0;
          const n = at | 0;
          return data[n] + (data[n + 1] - data[n]) * (at - n);
        };
        return (i, out) => {
          const p = x.p, { data, sr } = x.sample(), trig = i(1);
          if (trig > 0.5 && !(s.was > 0.5)) { s.at = clamp(p.start + i(2) * p.amount, 0, 0.99) * data.length; s.gain = 1; s.old = -1; }
          s.was = trig;
          // Where Position now asks for: a place, or the start of one of the slices.
          let want = clamp(p.position, 0, 1), slices = null;
          if (p.slice) { slices = slicesOf(data, sr); want = Math.min(slices.length - 1, Math.floor(want * slices.length)); }
          const key = p.slice ? -1 - want : want;
          if (s.seen === undefined) s.seen = key;
          // (A move made while the last one is still fading waits for it.)
          if (key !== s.seen && s.old < 0 && s.gain >= 1) {
            s.seen = key;
            if (p.jumpR > 0 && s.at >= 0 && s.at < data.length - 1) { s.old = s.at; s.fade = 1; }
            s.at = Math.min(data.length - 2, slices ? slices[want] : want * (data.length - 1));
            s.gain = p.jumpA > 0 ? 0 : 1;
          }
          const rate = (sr / x.sr) * 2 ** ((p.semi + i(0) * p.depth + (p.track ? x.pitch() - 60 : 0)) / 12) * x.fm;
          let v = read(data, s.at) * s.gain;
          if (s.gain < 1) s.gain = p.jumpA > 0 ? Math.min(1, s.gain + 1000 / (p.jumpA * x.sr)) : 1;
          if (s.old >= 0) {
            v += read(data, s.old) * s.fade;
            s.old += rate;
            s.fade -= p.jumpR > 0 ? 1000 / (p.jumpR * x.sr) : 1;
            if (s.fade <= 0 || s.old >= data.length - 1) s.old = -1;
          }
          out[0] = v;
          p.playhead = s.at < 0 ? p.start : Math.min(1, s.at / data.length);
          if (s.at < 0) return;
          if (s.at >= data.length - 1) { if (p.loop) s.at = p.start * data.length; return; }
          const next = s.at + rate;
          // (Run backwards past the beginning, a loop goes round to its end.)
          s.at = next >= 0 ? next : p.loop ? Math.max(0, data.length - 1 + next) : 0;
        };
      } },
    // ------------------------------------------------------------ grains
    // Short overlapping pieces of a recording: the patch's loaded sample, a built-in sound, or what
    // is cabled into "in", kept for a few seconds (Freeze holds what has been taken). Everything a
    // grain is (where it starts, how fast, how long, where in the stereo) is settled as it starts.
    grains: { name: 'Grains', group: 'Oscillators', inputs: [['pitch', 'pitch'], ['position', 'position'], ['density', 'density'], ['in', 'in'], ['freeze', 'freeze']], outputs: ['left', 'right'],
      params: [list('source', 'Source', GRAIN_SOURCES, 1), list('shape', 'Envelope', GRAIN_SHAPES), list('direction', 'Direction', ['Forward', 'Backward', 'Random']), list('freeze', 'Freeze', ['No', 'Yes']),
        k('position', 'Position', 0, 1, 0.3), k('spray', 'Spray', 0, 1, 0.05), k('scan', 'Scan', -2, 2, 0, show('×', 2)),
        k('density', 'Density', 0.5, 200, 25, (v) => `${v.toFixed(v < 10 ? 1 : 0)} /s`, true), k('jitter', 'Jitter', 0, 1, 0.3), k('length', 'Length', 5, 1000, 120, ms, true),
        k('semi', 'Semitones', -48, 48, 0, show(' st', 2)), k('scatter', 'Pitch spray', 0, 12, 0, show(' st', 2)), k('width', 'Width', 0, 1, 0.6), k('buffer', 'Live buffer', 0.2, 10, 2, show(' s', 1), true),
        k('level', 'Level', 0, 2, 1), k('depth', 'Pitch in ×', -48, 48, 12, show(' st')), amount('Position in ×', 0.5), k('dens', 'Density in × oct', -6, 6, 2),
        list('track', 'Follows keys', ['No', 'Yes'], 1)],
      make: grainModule },
    shape: { name: 'Shape', group: 'LFO and time', inputs: [['trig', 'restart'], ['rate', 'rate'], ['at', 'at']], outputs: ['out', '± out', 'end'],
      params: [list('mode', 'Play', ['Once', 'Loop']), list('timing', 'Length in', ['Time', 'BPM']), k('time', 'Time', 1, 20000, 500, ms, true), list('beats', 'Note value', BEATS.map((b) => b[0]), 7),
        list('snap', 'Snap', SNAPS.map((n) => n[0]), 4), amount('Rate in × oct', 0, 6)],
      make: shapeModule },
    slope: { name: 'Slope', group: 'LFO and time', inputs: [['trig', 'trig'], ['rate', 'rate']], outputs: ['slope', 'end'],
      params: [k('rise', 'Rise', 0.2, 5000, 80, ms, true), k('fall', 'Fall', 0.2, 5000, 300, ms, true), k('curve', 'Curve', -1, 1, 0.3), list('loop', 'Free-runs', ['No', 'Yes'], 1), amount('Rate in × oct', 0, 6)],
      make(x, s) {
        s.p = s.p || 0; s.up = s.up === undefined ? true : s.up; s.idle = s.idle || false;
        return (i, out) => {
          const p = x.p, t = i(0), own = drawnOf(x, s);
          if (t > 0.5 && !(s.was > 0.5)) { s.up = true; s.idle = false; s.p = 0; }
          s.was = t;
          let end = 0;
          if (own) { // a drawn curve over the rise and fall together: [0..1 across, level, bend, lfo]
            const long = p.rise + p.fall;
            const v = clamp(dsp().curves.at(own, s.idle ? 1 : s.p, x.bpm || 120, 1, long), 0, 1);
            if (!s.idle) {
              s.p += (((x.wired(1) ? 2 ** (i(1) * p.amount) : 1) * 1000) / (long * x.sr)) * x.fm;
              if (s.p >= 1) { end = 1; if (p.loop) s.p -= Math.floor(s.p); else { s.p = 1; s.idle = true; } } else if (s.p < 0) s.p = p.loop ? s.p - Math.floor(s.p) : 0;
            }
            out[0] = v;
            out[1] = end;
            return;
          }
          if (!s.idle) {
            const step = ((x.wired(1) ? 2 ** (i(1) * p.amount) : 1) * 1000) / ((s.up ? p.rise : p.fall) * x.sr);
            s.p += (s.up ? step : -step) * x.fm;
            // (Run backwards by frequency modulation, it stops at the end it set out from.)
            if (s.up && s.p < 0) s.p = 0; else if (!s.up && s.p > 1) s.p = 1;
            if (s.p >= 1) { s.p = 1; s.up = false; } else if (s.p <= 0 && !s.up) { s.p = 0; s.up = true; end = 1; s.idle = !p.loop; }
          }
          out[0] = p.curve >= 0 ? s.p + (s.p * s.p * s.p - s.p) * p.curve : s.p + ((1 - (1 - s.p) ** 3) - s.p) * -p.curve;
          out[1] = end || (s.p < 0.02 && s.up ? 1 : 0);
        };
      } },
    triggers: { name: 'Triggers', group: 'Triggers and chance', inputs: [['clock', 'clock'], ['reset', 'reset']], outputs: ['trig'],
      params: [k('steps', 'Steps', 1, 16, 8, show('')), ...[1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((v, n) => list(`s${n + 1}`, `${n + 1}`, ['–', '●'], v))],
      make(x, s) {
        s.n = s.n === undefined ? -1 : s.n;
        return (i, out) => {
          const clock = ownClock(x, s, i, 0, 4), reset = i(1);
          if (reset > 0.5 && !(s.r > 0.5)) s.n = -1;
          s.r = reset;
          if (clock > 0.5 && !(s.was > 0.5)) s.n = (s.n + 1) % Math.round(x.p.steps);
          s.was = clock;
          out[0] = clock > 0.5 && x.p[`s${Math.max(0, s.n) + 1}`] ? 1 : 0;
        };
      } },
    euclid: { name: 'Euclidean gates', group: 'Triggers and chance', inputs: [['clock', 'clock']], outputs: ['trig'],
      params: [k('hits', 'Hits', 0, 16, 3, show('')), k('steps', 'Steps', 1, 16, 8, show('')), k('turn', 'Turn', 0, 15, 0, show(''))],
      make(x, s) {
        s.n = s.n === undefined ? -1 : s.n;
        return (i, out) => {
          const clock = ownClock(x, s, i, 0, 4), steps = Math.round(x.p.steps), hits = Math.min(steps, Math.round(x.p.hits));
          if (clock > 0.5 && !(s.was > 0.5)) s.n++;
          s.was = clock;
          const at = (((s.n + Math.round(x.p.turn)) % steps) + steps) % steps;
          out[0] = clock > 0.5 && (at * hits) % steps < hits ? 1 : 0;
        };
      } },
    chance: { name: 'Probability', group: 'Triggers and chance', inputs: [['trig', 'trig'], ['chance', 'chance']], outputs: ['yes', 'no'],
      params: [k('chance', 'Chance', 0, 1, 0.5), amount('Chance in ×', 0.5)],
      make(x, s) {
        s.n = s.n || 0;
        return (i, out) => {
          const t = ownClock(x, s, i, 0);
          if (t > 0.5 && !(s.was > 0.5)) s.yes = (hash(x.seed + 11, s.n++) + 1) / 2 < x.p.chance + i(1) * x.p.amount;
          s.was = t;
          out[0] = s.yes && t > 0.5 ? 1 : 0;
          out[1] = !s.yes && t > 0.5 ? 1 : 0;
        };
      } },
    arp: { name: 'Arpeggiator', group: 'Data', inputs: [['clock', 'clock'], ['root', 'root']], outputs: ['pitch', 'gate'],
      params: [list('chord', 'Chord', CHORDS.map((c) => c[0]), 1), list('order', 'Order', ['Up', 'Down', 'Up and down', 'Random']), k('octaves', 'Octaves', 1, 4, 2, show(''))],
      make(x, s) {
        s.n = s.n === undefined ? -1 : s.n;
        return (i, out) => {
          const clock = ownClock(x, s, i, 0), tones = CHORDS[x.p.chord][1], many = tones.length * Math.round(x.p.octaves);
          if (clock > 0.5 && !(s.was > 0.5)) {
            s.n++;
            const o = x.p.order, round = Math.max(1, 2 * many - 2);
            const at = o === 0 ? s.n % many : o === 1 ? many - 1 - (s.n % many) : o === 2 ? (s.n % round < many ? s.n % round : round - (s.n % round)) : Math.floor(((hash(x.seed + 5, s.n) + 1) / 2) * many) % many;
            s.semi = tones[at % tones.length] + 12 * Math.floor(at / tones.length);
          }
          s.was = clock;
          out[0] = (x.pitch() - 60 + (s.semi || 0)) / 12 + i(1);
          out[1] = clock > 0.5 ? 1 : 0;
        };
      } },
    multi: { name: 'Multi filter', group: 'Filters', inputs: [['in', 'in'], ['cutoff', 'cutoff'], ['res', 'res'], ['vary', 'var']], outputs: ['out'],
      params: [list('type', 'Type', FILTERS.map((f) => f[0]), 3), k('cutoff', 'Cutoff', 20, 20000, 1000, hz, true), k('res', 'Resonance', 0, 1, 0.3), k('drive', 'Drive', 0.2, 10, 1),
        k('vary', 'Var', 0, 1, 0.3), k('mix', 'Mix', 0, 1, 1), amount('Cutoff in × oct', 0, 8), k('resIn', 'Res in ×', -1, 1, 0.5), k('varIn', 'Var in ×', -1, 1, 0.5)],
      make: multiFilter },
    life: { name: 'Game of life', group: 'Triggers and chance', inputs: [['clock', 'clock'], ['reset', 'reset'], ['root', 'root']], outputs: ['notes L', 'notes R', 'grid wave', 'births', 'pitch', 'crowd'],
      params: [list('seed', 'Starts as', SEEDS), list('birth', 'Born with', BIRTHS), list('survive', 'Lives on', SURVIVES.map((d) => d || 'none')), k('rate', 'Generations', 0.5, 200, 8, hz, true),
        k('variation', 'Variation', 0, 99, 1, show('')), k('density', 'Density', 0.05, 0.9, 0.35), k('semi', 'Semitones', -36, 36, 0, show(' st')), list('revive', 'When it stops', ['Stay', 'Start again'], 1)],
      make: lifeModule },
    resonator: { name: 'Resonator', group: 'Filters', inputs: [['in', 'hit'], ['pitch', 'pitch']], outputs: ['out'],
      params: [list('body', 'Body', BODIES.map((b) => b[0]), 2), k('semi', 'Semitones', -36, 48, 0, show(' st')), k('decay', 'Decay', 0.05, 12, 1.5, show(' s'), true),
        k('bright', 'Brightness', 0, 1, 0.6), list('track', 'Follows keys', ['No', 'Yes'], 1)],
      make(x, s) {
        s.y1 = s.y1 || new Float64Array(8); s.y2 = s.y2 || new Float64Array(8);
        s.re = s.re || new Float64Array(8); s.im = s.im || new Float64Array(8);
        return (i, out) => {
          const p = x.p, ratios = BODIES[p.body][1], base = C4 * 2 ** ((p.semi + i(1) * 12 + (p.track ? x.pitch() - 60 : 0)) / 12);
          const v = i(0);
          let sum = 0;
          for (let m = 0; m < ratios.length; m++) {
            const f = base * ratios[m];
            if (f > 20000) break;
            const w = (TAU * f) / x.sr, r = Math.exp(-6.9 / ((p.decay / (1 + m * (1 - p.bright))) * x.sr));
            if (x.fmOn) {
              // The same ringing, kept as a turning point: it stays steady however fast it is bent.
              const turn = clamp(w * x.fm, -3, 3), c = Math.cos(turn), n = Math.sin(turn);
              const re = r * (c * s.re[m] - n * s.im[m]) + v * p.bright ** (m * 0.35), im = r * (n * s.re[m] + c * s.im[m]);
              s.re[m] = re;
              s.im[m] = im;
              sum += re * n + im * c;
              continue;
            }
            const y = 2 * r * Math.cos(w) * s.y1[m] - r * r * s.y2[m] + v * Math.sin(w) * p.bright ** (m * 0.35);
            s.y2[m] = s.y1[m];
            s.y1[m] = y;
            sum += y;
          }
          out[0] = sum * 0.5;
        };
      } },
    phasor: { name: 'Phasor', group: 'Phase', inputs: [['pitch', 'pitch'], ['sync', 'sync']], outputs: ['phase'],
      params: [k('semi', 'Semitones', -48, 48, 0, show(' st')), k('depth', 'Pitch in ×', -48, 48, 12, show(' st'))],
      make(x, s) {
        s.p = s.p || 0;
        return (i, out) => {
          const sync = i(1);
          if (sync > 0.5 && !(s.was > 0.5)) s.p = 0;
          s.was = sync;
          out[0] = s.p;
          const d = clamp((C4 * 2 ** ((x.p.semi + i(0) * x.p.depth + x.pitch() - 60) / 12)) / x.sr, 0, 0.49);
          s.p = frac(s.p + (x.fm === 1 ? d : clamp(d * x.fm, -0.49, 0.49)));
        };
      } },
    bend: { name: 'Phase bend', group: 'Phase', inputs: [['phase', 'phase'], ['mod', 'mod']], outputs: ['phase'],
      params: [k('bend', 'Bend', -0.95, 0.95, 0), k('times', 'Times', 0.5, 8, 1), amount('Mod ×', 0.5)],
      make: (x) => (i, out) => {
        const knee = clamp(0.5 + (x.p.bend + i(1) * x.p.amount) / 2, 0.02, 0.98), p = frac(i(0));
        out[0] = frac((p < knee ? (0.5 * p) / knee : 0.5 + (0.5 * (p - knee)) / (1 - knee)) * x.p.times);
      } },
    reader: { name: 'Wave reader', group: 'Phase', inputs: [['phase', 'phase']], outputs: ['out'], params: [list('wave', 'Wave', WAVES, 0)],
      make: (x) => (i, out) => { out[0] = wave(x.p.wave, frac(i(0)), 0.001, 0.5); } },
    noise: { name: 'Noise', group: 'Random', inputs: [], outputs: ['white', 'soft'], params: [],
      make(x, s) {
        s.n = s.n || 0; s.low = s.low || 0;
        return (i, out) => {
          const v = hash(x.seed, Math.floor(s.n++ / x.over));
          s.low += (v - s.low) * (0.04 / x.over);
          out[0] = v;
          out[1] = clamp(s.low * 4, -1, 1);
        };
      } },
    random: { name: 'Sample & hold', group: 'Random', inputs: [['in', 'in'], ['trig', 'trig']], outputs: ['out'], params: [],
      make(x, s) {
        s.n = s.n || 0; s.v = s.v || 0;
        return (i, out) => {
          const t = ownClock(x, s, i, 1);
          if (t > 0.5 && !(s.was > 0.5)) s.v = x.wired(0) ? i(0) : hash(x.seed + 7, s.n++);
          s.was = t;
          out[0] = s.v;
        };
      } },

    // ------------------------------------------------------------ time and data
    lfo: { name: 'LFO', group: 'LFO and time', inputs: [['rate', 'rate'], ['reset', 'reset']], outputs: ['out'],
      // (The fades run from the note's start, or a reset, to its being let go; an effect's from the
      // start of the song. "Runs for" ends it after that long.)
      params: [list('shape', 'Shape', LFO_SHAPES), k('rate', 'Rate', 0.02, 5000, 2, hz, true), amount('Rate in ×', 0, 6),
        k('fadeIn', 'Fade in', 0, 20000, 0, (v) => `${Math.round(v)}`), k('fadeOut', 'Fade out', 0, 20000, 0, (v) => `${Math.round(v)}`), k('runFor', 'Runs for', 0, 60000, 0, (v) => (v ? `${Math.round(v)}` : 'no end')),
        list('fadeBeats', 'Fades in', ['ms', 'beats'])],
      make(x, s) {
        s.p = s.p || 0; s.n = s.n || 0; s.t = s.t || 0; s.off = s.off || 0;
        const faded = () => {
          const p = x.p;
          if (!(p.fadeIn > 0 || p.fadeOut > 0 || p.runFor > 0)) return 1;
          // (Beats: the three are read as beats, on the same knobs.)
          const unit = p.fadeBeats ? (60 / (x.bpm || 120)) * x.sr : x.sr / 1000;
          const since = x.song && !s.reset ? x.time() * x.sr : s.t, out = p.fadeOut * unit;
          let g = p.fadeIn > 0 ? Math.min(1, since / (p.fadeIn * unit)) : 1;
          if (p.runFor > 0) { const left = p.runFor * unit - since; g *= out > 0 ? clamp(left / out, 0, 1) : left > 0 ? 1 : 0; }
          if (s.off > 0 && out > 0) g *= Math.max(0, 1 - s.off / out);
          return g;
        };
        return (i, out) => {
          const reset = i(1);
          if (reset > 0.5 && !(s.was > 0.5)) { s.p = 0; s.t = 0; s.off = 0; s.reset = true; }
          s.was = reset;
          const p = s.p, shape = x.p.shape;
          const own = drawnOf(x, s);
          out[0] = own ? clamp(dsp().curves.at(own, p, x.bpm || 120, 1, 1000 / Math.max(0.001, x.p.rate), 1), -1, 1)
            : shape === 0 ? Math.sin(TAU * p) : shape === 1 ? 1 - 4 * Math.abs(frac(p + 0.25) - 0.5) : shape === 2 ? 2 * p - 1
            : shape === 3 ? 1 - 2 * p : shape === 4 ? (p < 0.5 ? 1 : -1) : shape === 5 ? hash(x.seed + 3, s.n)
              : hash(x.seed + 3, s.n) * (1 - p) + hash(x.seed + 3, s.n + 1) * p;
          out[0] *= faded();
          s.t++;
          if (x.gate && x.gate() < 0.5) s.off++; else s.off = 0;
          s.p += (x.p.rate * (x.wired(0) ? 2 ** (i(0) * x.p.amount) : 1) * x.fm) / x.sr;
          if (s.p >= 1) { s.p = frac(s.p); s.n++; } else if (s.p < 0) { s.p = frac(s.p); s.n--; }
        };
      } },
    clock: { name: 'Clock', group: 'LFO and time', inputs: [['reset', 'reset']], outputs: ['gate'],
      params: [list('per', 'Every', ['1 bar', '1/2', '1/4', '1/8', '1/8 triplet', '1/16', '1/32'], 5), k('width', 'Gate length', 0.05, 0.95, 0.5)],
      make(x, s) {
        s.p = s.p || 0;
        return (i, out) => {
          const reset = i(0);
          if (reset > 0.5 && !(s.was > 0.5)) s.p = 0;
          s.was = reset;
          out[0] = s.p < x.p.width ? 1 : 0;
          s.p = frac(s.p + (x.bpm / 60 / [4, 2, 1, 0.5, 1 / 3, 0.25, 0.125][x.p.per] / x.sr) * x.fm);
        };
      } },
    seq: { name: 'Step sequencer', group: 'Data', inputs: [['clock', 'clock'], ['reset', 'reset']], outputs: ['value', 'gate'],
      params: [k('steps', 'Steps', 1, 16, 8, show('')), ...[0, 0.58, 0.25, 0.83, 0, 1, 0.42, 0.58, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5].map((v, n) => k(`s${n + 1}`, `${n + 1}`, 0, 1, v))],
      make(x, s) {
        s.n = s.n === undefined ? -1 : s.n;
        return (i, out) => {
          const clock = ownClock(x, s, i, 0), reset = i(1);
          if (reset > 0.5 && !(s.r > 0.5)) s.n = -1;
          s.r = reset;
          if (clock > 0.5 && !(s.was > 0.5)) s.n = (s.n + 1) % Math.round(x.p.steps);
          s.was = clock;
          out[0] = x.p[`s${Math.max(0, s.n) + 1}`];
          out[1] = clock > 0.5 ? 1 : 0;
        };
      } },
    pitchseq: { name: 'Pitch sequencer', group: 'Data', inputs: [['clock', 'clock'], ['reset', 'reset']], outputs: ['pitch', 'gate'],
      params: [k('steps', 'Steps', 1, 16, 16, show('')), ...[0, 0, 12, 0, 7, 0, 3, 5, 0, 0, 12, 0, 10, 7, 3, -2].map((v, n) => k(`s${n + 1}`, `${n + 1}`, -12, 12, v, show(' st')))],
      make(x, s) {
        s.n = s.n === undefined ? -1 : s.n;
        return (i, out) => {
          const clock = ownClock(x, s, i, 0, 4), reset = i(1);
          if (reset > 0.5 && !(s.r > 0.5)) s.n = -1;
          s.r = reset;
          if (clock > 0.5 && !(s.was > 0.5)) s.n = (s.n + 1) % Math.round(x.p.steps);
          s.was = clock;
          out[0] = Math.round(x.p[`s${Math.max(0, s.n) + 1}`]) / 12;
          out[1] = clock > 0.5 ? 1 : 0;
        };
      } },
    constant: { name: 'Value', group: 'Data', inputs: [], outputs: ['value'], params: [k('value', 'Value', -1, 1, 0.5)],
      make: (x) => (i, out) => { out[0] = x.p.value; } },
    quantize: { name: 'Quantize', group: 'Data', inputs: [['in', 'in']], outputs: ['out'], params: [list('scale', 'To', SCALES.map((s) => s[0]), 1)],
      make: (x) => (i, out) => {
        // Pitches are in octaves, so a semitone is a twelfth.
        const semi = i(0) * 12, oct = Math.floor(semi / 12), within = semi - 12 * oct, notes = SCALES[x.p.scale][1];
        let best = 12 + notes[0];
        for (const n of notes) if (Math.abs(n - within) < Math.abs(best - within)) best = n;
        out[0] = (12 * oct + best) / 12;
      } },

    // ------------------------------------------------------------ envelopes
    adsr: { name: 'ADSR', group: 'Envelopes', inputs: [['gate', 'gate', 'gate'], ['in', 'in']], outputs: ['envelope', 'in × envelope'],
      params: [k('a', 'Attack', 0.5, 5000, 5, ms, true), k('d', 'Decay', 1, 5000, 200, ms, true), k('s', 'Sustain', 0, 1, 0.7), k('r', 'Release', 1, 8000, 250, ms, true)],
      make(x, s) {
        s.v = s.v || 0;
        const step = (t) => 1 - Math.exp(-1 / ((t / 1000) * x.sr * 0.3));
        // A drawn curve in place of attack, decay and sustain: [ms, level, bend, lfo]. Letting go fades
        // from where it was, over the release, with any LFO there swinging on.
        const drawn = (open, p, points) => {
          const C = dsp().curves, bpm = x.bpm || 120;
          if (open && !s.open) { s.t = 0; s.from = s.v; s.fall = 1; }
          s.open = open;
          if (s.t === undefined) return 0;
          const now = (s.t++ * 1000) / x.sr;
          if (open) {
            let v = C.at(points, now, bpm);
            // (Struck again while still sounding, it moves onto the curve from where it was.)
            if (now < points[1][0] && s.from > points[0][1]) v += (s.from - points[0][1]) * (1 - now / points[1][0]);
            s.gate = now;
            s.held = s.v = clamp(v, 0, 1);
            return s.v;
          }
          s.fall -= s.fall * step(p.r);
          const n = C.stretch(points, s.gate || 0), lfo = points[n][3] ? C.swing(points, n, now, bpm) - C.swing(points, n, s.gate || 0, bpm) : 0;
          return (s.v = clamp((s.held || 0) + lfo, 0, 1) * s.fall);
        };
        return (i, out) => {
          const open = i(0) > 0.5, p = x.p, own = drawnOf(x, s);
          if (own) {
            out[0] = drawn(open, p, own);
            out[1] = i(1) * out[0];
            return;
          }
          if (open && !s.open) s.rising = true;
          s.open = open;
          if (!open) s.v -= s.v * step(p.r);
          else if (s.rising) { s.v += 1 / ((p.a / 1000) * x.sr); if (s.v >= 1) { s.v = 1; s.rising = false; } } else s.v += (p.s - s.v) * step(p.d);
          out[0] = s.v;
          out[1] = i(1) * s.v;
        };
      } },
    ad: { name: 'AD', group: 'Envelopes', inputs: [['trig', 'trig', 'gate'], ['in', 'in']], outputs: ['envelope', 'in × envelope'],
      params: [k('a', 'Attack', 0.2, 2000, 1, ms, true), k('d', 'Decay', 1, 8000, 180, ms, true), list('loop', 'Loop', ['No', 'Yes'])],
      make(x, s) {
        s.v = s.v || 0;
        return (i, out) => {
          const t = i(0), p = x.p, own = drawnOf(x, s);
          if (own) { // a drawn curve in place of attack and decay, played once (or round and round)
            if (t > 0.5 && !(s.was > 0.5)) s.t = 0;
            s.was = t;
            if (s.t === undefined) s.v = 0;
            else {
              let now = (s.t++ * 1000) / x.sr;
              if (p.loop && now >= own[own.length - 1][0]) { s.t = 1; now = 0; }
              s.v = clamp(dsp().curves.at(own, now, x.bpm || 120), 0, 1);
            }
            out[0] = s.v;
            out[1] = i(1) * s.v;
            return;
          }
          if (t > 0.5 && !(s.was > 0.5)) s.rising = true;
          s.was = t;
          if (s.rising) { s.v += 1 / ((p.a / 1000) * x.sr); if (s.v >= 1) { s.v = 1; s.rising = false; } } else {
            s.v -= s.v * (1 - Math.exp(-1 / ((p.d / 1000) * x.sr * 0.3)));
            if (p.loop && s.v < 0.001) s.rising = true;
          }
          out[0] = s.v;
          out[1] = i(1) * s.v;
        };
      } },
    follower: { name: 'Follower', group: 'Envelopes', inputs: [['in', 'in']], outputs: ['level'],
      params: [k('a', 'Attack', 0.2, 500, 5, ms, true), k('r', 'Release', 1, 2000, 120, ms, true), k('gain', 'Gain', 0.5, 16, 2)],
      make(x, s) {
        s.v = s.v || 0;
        return (i, out) => {
          const v = Math.abs(i(0));
          s.v += (v - s.v) * (1 - Math.exp(-1 / (((v > s.v ? x.p.a : x.p.r) / 1000) * x.sr)));
          out[0] = Math.min(1, s.v * x.p.gain);
        };
      } },

    // ------------------------------------------------------------ filters
    filter: { name: 'Filter', group: 'Filters', inputs: [['in', 'in'], ['cutoff', 'cutoff']], outputs: ['out'],
      params: [list('mode', 'Type', ['Low-pass', 'High-pass', 'Band-pass', 'Notch']), k('cutoff', 'Cutoff', 20, 20000, 1200, hz, true), k('res', 'Resonance', 0, 1, 0.2), amount('Cutoff in × oct', 0, 8)],
      make(x, s) {
        s.a = s.a || 0; s.b = s.b || 0;
        return (i, out) => {
          const p = x.p, f = clamp(p.cutoff * 2 ** (i(1) * p.amount) * x.fm, 16, x.sr * 0.45);
          const g = Math.tan((Math.PI * f) / x.sr), q = 2 - 1.96 * p.res, a1 = 1 / (1 + g * (g + q));
          const v = i(0), v3 = v - s.b, band = a1 * s.a + a1 * g * v3, low = s.b + g * band;
          s.a = 2 * band - s.a;
          s.b = 2 * low - s.b;
          out[0] = p.mode === 0 ? low : p.mode === 1 ? v - q * band - low : p.mode === 2 ? band : v - q * band;
        };
      } },
    ladder: { name: 'Ladder low-pass', group: 'Filters', inputs: [['in', 'in'], ['cutoff', 'cutoff']], outputs: ['out'],
      params: [k('cutoff', 'Cutoff', 20, 20000, 900, hz, true), k('res', 'Resonance', 0, 1, 0.3), k('drive', 'Drive', 0.5, 6, 1), amount('Cutoff in × oct', 0, 8)],
      make(x, s) {
        s.z = s.z || [0, 0, 0, 0];
        return (i, out) => {
          const p = x.p, z = s.z, f = clamp(p.cutoff * 2 ** (i(1) * p.amount) * x.fm, 16, x.sr * 0.4);
          const g = 1 - Math.exp((-TAU * f) / x.sr);
          let v = Math.tanh(i(0) * p.drive - 3.8 * p.res * z[3]);
          for (let n = 0; n < 4; n++) { z[n] += g * (v - z[n]); v = z[n]; }
          out[0] = v * (1 + p.res);
        };
      } },
    comb: { name: 'Comb', group: 'Filters', inputs: [['in', 'in'], ['pitch', 'pitch']], outputs: ['out'],
      params: [k('semi', 'Semitones', -36, 48, 0, show(' st')), k('fb', 'Feedback', -0.99, 0.99, 0.95), k('damp', 'Damping', 0, 0.95, 0.2), list('track', 'Follows keys', ['No', 'Yes'], 1)],
      make(x, s) {
        s.buf = s.buf || new Float32Array(Math.ceil(x.sr / 16));
        s.w = s.w || 0; s.low = s.low || 0;
        return (i, out) => {
          const p = x.p, size = s.buf.length, semi = p.semi + i(1) * 12 + (p.track ? x.pitch() - 60 : 0);
          const d = clamp(x.sr / (C4 * 2 ** (semi / 12) * Math.abs(x.fm)), 2, size - 2);
          let at = s.w - d;
          if (at < 0) at += size;
          const n = Math.floor(at), f = at - n, heard = s.buf[n] * (1 - f) + s.buf[(n + 1) % size] * f;
          s.low += (heard - s.low) * (1 - p.damp);
          const v = i(0) + s.low * p.fb;
          s.buf[s.w] = v;
          s.w = (s.w + 1) % size;
          out[0] = v;
        };
      } },

    // ------------------------------------------------------------ shapers, delays, maths
    shaper: { name: 'Shaper', group: 'Shapers', inputs: [['in', 'in'], ['drive', 'drive']], outputs: ['out'],
      params: [list('mode', 'Shape', ['Soft clip', 'Hard clip', 'Wavefold', 'Rectify']), k('drive', 'Drive', 0.5, 20, 2), amount('Drive in ×', 0, 10)],
      make: (x) => (i, out) => {
        const v = i(0) * Math.max(0, x.p.drive + i(1) * x.p.amount), m = x.p.mode;
        out[0] = m === 0 ? Math.tanh(v) : m === 1 ? clamp(v, -1, 1) : m === 2 ? Math.sin(v * 1.5708) : Math.abs(clamp(v, -1, 1));
      } },
    crush: { name: 'Crush', group: 'Shapers', inputs: [['in', 'in']], outputs: ['out'], params: [k('bits', 'Bits', 1, 16, 8, show('', 1)), k('rate', 'Rate', 200, 48000, 12000, hz, true)],
      make(x, s) {
        s.p = s.p === undefined ? 1 : s.p; s.v = s.v || 0;
        return (i, out) => {
          s.p += (x.p.rate / x.sr) * x.fm;
          if (s.p >= 1 || s.p < 0) { s.p = frac(s.p); const q = 2 ** (x.p.bits - 1); s.v = Math.round(i(0) * q) / q; }
          out[0] = s.v;
        };
      } },
    delay: { name: 'Delay', group: 'Delay / FX', inputs: [['in', 'in'], ['time', 'time']], outputs: ['out'],
      params: [k('time', 'Time', 0.1, 2000, 250, ms, true), k('fb', 'Feedback', -0.98, 0.98, 0.35), k('mix', 'Mix', 0, 1, 0.35), amount('Time in ×', 0)],
      make(x, s) {
        s.buf = s.buf || new Float32Array(Math.ceil(x.sr * 2.05));
        s.w = s.w || 0;
        return (i, out) => {
          const p = x.p, size = s.buf.length;
          const want = clamp((p.time / 1000) * x.sr * (1 + i(1) * p.amount), 1, size - 2);
          // A turned knob glides; a plugged-in modulation is followed exactly.
          s.d = s.d === undefined || x.wired(1) ? want : s.d + (want - s.d) * (0.002 / x.over);
          let at = s.w - s.d;
          if (at < 0) at += size;
          const n = Math.floor(at), f = at - n, heard = s.buf[n] * (1 - f) + s.buf[(n + 1) % size] * f, v = i(0);
          s.buf[s.w] = v + heard * p.fb;
          s.w = (s.w + 1) % size;
          out[0] = v * (1 - p.mix) + heard * p.mix;
        };
      } },
    chorus: { name: 'Chorus', group: 'Delay / FX', inputs: [['in', 'in']], outputs: ['left', 'right'],
      params: [k('rate', 'Rate', 0.05, 8, 0.7, hz, true), k('depth', 'Depth', 0, 1, 0.5), k('mix', 'Mix', 0, 1, 0.5)],
      make(x, s) {
        s.buf = s.buf || new Float32Array(Math.ceil(x.sr * 0.05));
        s.w = s.w || 0; s.p = s.p || 0;
        const read = (d) => { let at = s.w - d; if (at < 0) at += s.buf.length; const n = Math.floor(at), f = at - n; return s.buf[n] * (1 - f) + s.buf[(n + 1) % s.buf.length] * f; };
        return (i, out) => {
          const v = i(0), p = x.p;
          s.buf[s.w] = v;
          for (let c = 0; c < 2; c++) out[c] = v * (1 - p.mix / 2) + (read(x.sr * (0.012 + 0.008 * p.depth * Math.sin(TAU * (s.p + c * 0.25)))) * p.mix) / 2;
          s.w = (s.w + 1) % s.buf.length;
          s.p = frac(s.p + (p.rate / x.sr) * x.fm);
        };
      } },
    mixer: { name: 'Mixer', group: 'Mix and maths', inputs: [['a', '1'], ['b', '2'], ['c', '3'], ['d', '4']], outputs: ['out'],
      params: [k('l1', 'Level 1', 0, 2, 0.8), k('l2', 'Level 2', 0, 2, 0.8), k('l3', 'Level 3', 0, 2, 0.8), k('l4', 'Level 4', 0, 2, 0.8)],
      make: (x) => (i, out) => { out[0] = i(0) * x.p.l1 + i(1) * x.p.l2 + i(2) * x.p.l3 + i(3) * x.p.l4; } },
    vca: { name: 'Amplifier', group: 'Mix and maths', inputs: [['in', 'in'], ['cv', 'level']], outputs: ['out'],
      params: [k('level', 'Level', 0, 4, 1), amount('Level in ×', 1, 2)],
      make: (x) => (i, out) => { out[0] = i(0) * (x.wired(1) ? Math.max(0, i(1) * x.p.amount) : 1) * x.p.level; } },
    scale: { name: 'Scale and offset', group: 'Mix and maths', inputs: [['in', 'in']], outputs: ['out'], params: [k('mul', 'Times', -4, 4, 1), k('add', 'Plus', -2, 2, 0)],
      make: (x) => (i, out) => { out[0] = i(0) * x.p.mul + x.p.add; } },
    math: { name: 'Maths', group: 'Mix and maths', inputs: [['a', 'a'], ['b', 'b']], outputs: ['out'],
      params: [list('op', 'Does', ['a × b (ring)', 'a + b', 'a − b', 'smaller', 'larger'])],
      make: (x) => (i, out) => { const a = i(0), b = i(1), o = x.p.op; out[0] = o === 0 ? a * b : o === 1 ? a + b : o === 2 ? a - b : o === 3 ? Math.min(a, b) : Math.max(a, b); } },
    logic: { name: 'Logic', group: 'Mix and maths', inputs: [['a', 'a'], ['b', 'b']], outputs: ['gate'], params: [list('op', 'Gate', ['AND', 'OR', 'XOR', 'NOT a', 'a > b'])],
      make: (x) => (i, out) => { const a = i(0) > 0.5, b = i(1) > 0.5, o = x.p.op; out[0] = (o === 0 ? a && b : o === 1 ? a || b : o === 2 ? a !== b : o === 3 ? !a : i(0) > i(1)) ? 1 : 0; } },
    slew: { name: 'Glide', group: 'Mix and maths', inputs: [['in', 'in']], outputs: ['out'], params: [k('time', 'Time', 0.1, 3000, 60, ms, true)],
      make(x, s) {
        return (i, out) => { const v = i(0); s.v = s.v === undefined ? v : s.v + (v - s.v) * (1 - Math.exp(-1 / ((x.p.time / 1000) * x.sr))); out[0] = s.v; };
      } },
    pan: { name: 'Pan', group: 'Mix and maths', inputs: [['in', 'in'], ['pan', 'pan']], outputs: ['left', 'right'], params: [k('pan', 'Pan', -1, 1, 0), amount('Pan in ×', 1)],
      make: (x) => (i, out) => { const a = ((clamp(x.p.pan + i(1) * x.p.amount, -1, 1) + 1) * Math.PI) / 4, v = i(0) * Math.SQRT2; out[0] = v * Math.cos(a); out[1] = v * Math.sin(a); } },
  };

  // ------------------------------------------------------------ the app's own effects
  // The same code as on a track, worked through a little block at a time (a third of a millisecond at
  // 4×, so that much late). Two inputs can each move one of its controls.
  const dsp = () => root.DSP || require('./dsp.js');
  const BLOCK = 64;
  const More = root.MoreFx || (typeof require !== 'undefined' && typeof module !== 'undefined' ? require('./morefx.js') : null);
  const APP = { flanger: 'flangerStream', resonator: 'resonatorStream', body: 'bodyStream', formant: 'formantStream', sublevel: 'subLevelStream', compressor: 'compressorStream',
    multiband: 'multibandStream', trash: 'trashStream', delayfx: 'delayStream', reverb: 'reverbStream', clipper: 'clipper',
    ...Object.fromEntries(Object.keys(More ? More.defs : {}).map((type) => [type, type])) };
  // Takes samples in and gives the last block's back; `work(in, out)` is called each time one is full.
  function blocked(x, s, work) {
    if (!s.in) { s.in = [new Float32Array(BLOCK), new Float32Array(BLOCK)]; s.out = [new Float32Array(BLOCK), new Float32Array(BLOCK)]; s.at = 0; }
    return (i, out) => {
      const l = i(0);
      out[0] = s.out[0][s.at];
      out[1] = s.out[1][s.at];
      s.in[0][s.at] = l;
      s.in[1][s.at] = x.wired(1) ? i(1) : l;
      if (++s.at === BLOCK) { s.at = 0; work(i, s.in, s.out); }
    };
  }
  // While something moves one of its knobs an effect is worked a sample at a time, so that every
  // sample has its own settings: a fast or random signal is followed exactly, not sampled once a block.
  function fine(x, s, moving, work) {
    const slow = blocked(x, s, work);
    const from = [new Float32Array(1), new Float32Array(1)], to = [new Float32Array(1), new Float32Array(1)];
    return (i, out) => {
      if (!moving()) return slow(i, out);
      from[0][0] = i(0);
      from[1][0] = x.wired(1) ? i(1) : from[0][0];
      work(i, from, to);
      out[0] = to[0][0];
      out[1] = to[1][0];
    };
  }
  const appEffect = (type) => (x, s) => {
    let made = null;
    const p = {};
    return fine(x, s, () => x.moving || x.wired(2) || x.wired(3), (i, from, to) => {
      Object.assign(p, x.p);
      for (const [n, side] of [[2, 'A'], [3, 'B']]) {
        const key = p[`key${side}`];
        if (key && x.wired(n)) p[key] = clamp((p[key] ?? 0) + i(n) * p[`by${side}`] * (p[`hi${side}`] - p[`lo${side}`]), p[`lo${side}`], p[`hi${side}`]);
      }
      if (type === 'clipper') {
        const ceiling = 10 ** ((p.thresholdDb ?? -6) / 20), gain = (p.makeup ? 1 / ceiling : 1) * 10 ** ((p.outDb || 0) / 20);
        for (let c = 0; c < 2; c++) for (let n = 0; n < from[c].length; n++) to[c][n] = dsp().clipOne(from[c][n], ceiling, p.softness || 0) * gain;
        return;
      }
      made = made || (s.effect = s.effect || (More?.defs[type] ? More.defs[type].stream(x.sr, dsp()) : dsp()[APP[type]](x.sr)));
      const res = made.process(p, from[0], from[1]);
      to[0].set(res[0]);
      to[1].set(res[1] || res[0]);
    });
  };
  // The graph equaliser: its fixed bands (not the spectral or compressing ones), all swept together.
  const EQ_START = [{ type: 'lowshelf', freq: 120, gain: 0, q: 0.71, slope: 12 }, { type: 'bell', freq: 1000, gain: 0, q: 1, slope: 12 }, { type: 'highshelf', freq: 6000, gain: 0, q: 0.71, slope: 12 }];
  function graphEq(x, s) {
    let bands = null, sweep = null, sections = [], shifted = '';
    s.z = s.z || [[], []];
    return fine(x, s, () => x.moving || x.wired(2), (i, from, to) => {
      const now = x.p.bands || EQ_START, moved = x.wired(2) ? Math.round(i(2) * x.p.sweep * 96) / 96 : 0;
      // Each node's own shifts, for cables, in small steps.
      const shifts = now.slice(0, 12).map((b, n) => [Math.round((x.p[`f${n + 1}`] || 0) * 96) / 96, Math.round((x.p[`q${n + 1}`] || 0) * 48) / 48, Math.round((x.p[`l${n + 1}`] || 0) * 10) / 10]);
      const key = shifts.join();
      if (now !== bands || moved !== sweep || key !== shifted) {
        bands = now;
        sweep = moved;
        shifted = key;
        sections = bands.flatMap((b, n) => {
          const [f, q, l] = shifts[n] || [0, 0, 0];
          return dsp().eqSections({ ...b, freq: clamp(b.freq * 2 ** (moved + f), 10, x.sr * 0.45), q: (b.q || 1) * 2 ** q, gain: (b.gain || 0) + l }, x.sr);
        });
      }
      for (let c = 0; c < 2; c++) {
        to[c].set(from[c]);
        sections.forEach(([b0, b1, b2, a1, a2], n) => {
          const z = s.z[c][n] || (s.z[c][n] = [0, 0]), data = to[c];
          for (let k = 0; k < data.length; k++) {
            const v = data[k], y = b0 * v + z[0];
            z[0] = b1 * v - a1 * y + z[1];
            z[1] = b2 * v - a2 * y;
            data[k] = y;
          }
        });
      }
    });
  }
  MODULES.fx_graph = { name: 'Equalizer (graph)', group: 'App effects', inputs: [['left', 'left'], ['right', 'right'], ['sweep', 'sweep']], outputs: ['left', 'right'],
    params: [k('sweep', 'Sweep in × oct', -5, 5, 2),
      ...Array.from({ length: 12 }, (_, n) => [k(`f${n + 1}`, `${n + 1}: freq shift (oct)`, -4, 4, 0), k(`q${n + 1}`, `${n + 1}: Q shift (oct)`, -4, 4, 0), k(`l${n + 1}`, `${n + 1}: level shift (dB)`, -24, 24, 0)].map((c) => ({ ...c, node: n }))).flat()], make: graphEq };

  // A bank of resonators drawn as an equaliser: each node listens at its own frequency and width, and
  // sends how loud it is ringing as a signal of its own, to turn knobs with.
  const BANK_MOST = 12;
  const BANK_START = [150, 500, 1600, 5000].map((freq) => ({ type: 'bell', freq, gain: 0, q: 8, slope: 12 }));
  const bankSections = (b, sr) => dsp().bankSections(b, sr);
  MODULES.resbank = { name: 'Resonator bank', group: 'Filters', inputs: [['in', 'in'], ['sweep', 'sweep']],
    outputs: ['out', ...Array.from({ length: BANK_MOST }, (_, n) => `node ${n + 1}`)],
    params: [k('sweep', 'Sweep in × oct', -5, 5, 2), k('a', 'Attack', 0.1, 500, 3, ms, true), k('r', 'Release', 1, 4000, 120, ms, true), k('amount', 'Amount', 0.1, 32, 4, show('×', 1), true), k('level', 'Out level', 0, 2, 1),
      // Each node's own shifts, for cables: added to where the node is on the graph.
      ...Array.from({ length: BANK_MOST }, (_, n) => [k(`f${n + 1}`, `${n + 1}: freq shift (oct)`, -4, 4, 0), k(`q${n + 1}`, `${n + 1}: Q shift (oct)`, -4, 4, 0), k(`l${n + 1}`, `${n + 1}: level shift (dB)`, -48, 48, 0)].map((c) => ({ ...c, node: n }))).flat()],
    make(x, s) {
      const shifts = new Float64Array(BANK_MOST * 3);
      s.nodes = s.nodes || [];
      let bands = null, moved = null, sr = 0, sets = [];
      return (i, out) => {
        const p = x.p, now = p.bands || BANK_START, sweep = x.wired(1) ? Math.round(i(1) * p.sweep * 96) / 96 : 0;
        // (A shift is taken in small steps, so the filters aren't worked out afresh for nothing.)
        const all = now !== bands || sweep !== moved || x.sr !== sr;
        if (all) { bands = now; moved = sweep; sr = x.sr; }
        for (let n = 0; n < BANK_MOST && n < bands.length; n++) {
          const f = Math.round((p[`f${n + 1}`] || 0) * 96) / 96, q = Math.round((p[`q${n + 1}`] || 0) * 48) / 48, l = p[`l${n + 1}`] || 0;
          if (!all && f === shifts[n * 3] && q === shifts[n * 3 + 1] && l === shifts[n * 3 + 2]) continue;
          shifts[n * 3] = f; shifts[n * 3 + 1] = q; shifts[n * 3 + 2] = l;
          const b = bands[n];
          sets[n] = { gain: 10 ** (((b.gain || 0) + l) / 20), sections: bankSections({ ...b, freq: b.freq * 2 ** (moved + f), q: (b.q || 1) * 2 ** q }, sr) };
        }
        sets.length = Math.min(BANK_MOST, bands.length);
        const input = i(0), up = 1 - Math.exp(-1 / ((p.a / 1000) * x.sr)), down = 1 - Math.exp(-1 / ((p.r / 1000) * x.sr));
        let sum = 0;
        for (let n = 0; n < BANK_MOST; n++) {
          const set = now[n]?.on === false ? null : sets[n];
          if (!set) { out[n + 1] = 0; continue; }
          const node = s.nodes[n] || (s.nodes[n] = { z: [], level: 0 });
          let v = input;
          for (let j = 0; j < set.sections.length; j++) {
            const c = set.sections[j], z = node.z[j] || (node.z[j] = [0, 0]);
            const y = c[0] * v + z[0];
            z[0] = c[1] * v - c[3] * y + z[1];
            z[1] = c[2] * v - c[4] * y;
            v = y;
          }
          if (!Number.isFinite(v)) { v = 0; node.z = []; }
          v *= set.gain;
          const loud = Math.abs(v);
          node.level += (loud - node.level) * (loud > node.level ? up : down);
          out[n + 1] = Math.min(1, node.level * p.amount);
          sum += v;
        }
        out[0] = sum * p.level;
      };
    } };
  // Their controls are the ones the effects have on a track (only the page needs them).
  const trackFx = root.Engine ? root.Engine.FX : typeof require !== 'undefined' && typeof module !== 'undefined' ? require('./engine.js').FX : null;
  for (const type of Object.keys(APP)) {
    const def = trackFx && trackFx[type];
    const params = [], targets = [];
    if (def) {
      const starts = def.params ? def.params() : {};
      // (Settings that are not knobs go with the module as they are.)

      for (const [key, label, min, max, step, start, unit] of def.controls) {
        const names = def.choices && def.choices[key], first = starts[key] ?? start;
        if (names && names.length) params.push({ ...list(key, label, names, first), min: 0 });
        else { params.push(k(key, label, min, max, first, show(unit || '', step >= 1 ? 0 : step >= 0.1 ? 1 : 2))); targets.push({ key, label, min, max }); }
      }
      for (const side of ['A', 'B']) params.push({ ...list(`to${side}`, `Mod ${side} moves`, ['nothing', ...targets.map((t) => t.label)]), targets, side }, k(`by${side}`, `Mod ${side} ×`, -1, 1, 0.5));
    }
    MODULES[`fx_${type}`] = { name: def ? def.name : type, group: 'App effects', inputs: [['left', 'left'], ['right', 'right'], ['modA', 'mod A'], ['modB', 'mod B']], outputs: ['left', 'right'], params, make: appEffect(type) };
  }

  // One block of Spectral Blocks, by itself. It works on frames of the sound, so its spectral settings
  // take hold once a frame (a quarter or an eighth of the block); Mix acts on every sample.
  const blocks = () => root.BlockFx || require('./blockfx.js');
  const BF = root.BlockFx || (typeof require !== 'undefined' && typeof module !== 'undefined' ? require('./blockfx.js') : null);
  if (BF) {
    const types = Object.keys(BF.TYPES), sizes = BF.BLOCKS.slice(0, 6);
    MODULES.fx_block = { name: 'Spectral block', group: 'App effects', inputs: [['left', 'left'], ['right', 'right']], outputs: ['left', 'right'],
      params: [list('type', 'Effect', types.map((t) => BF.TYPES[t].name), types.indexOf('contrast')), k('value', 'Amount', 0, 1, 0.75), k('lo', 'From', 20, 20000, 20, hz, true), k('hi', 'To', 20, 20000, 20000, hz, true),
        k('amp', 'Level', -36, 24, 0, show(' dB', 1)), k('mix', 'Mix', 0, 1, 1), list('mask', 'Mask', BF.MASKS), k('maskDb', 'Mask level', -60, 0, -24, show(' dB', 0)), k('f0', 'Note', 20, 2000, 110, hz, true),
        list('size', 'Block', sizes.map(String), 2), list('overlap', 'Overlap', BF.OVERLAPS.map(String), 1)],
      make(x, s) {
        const p = blocks().fresh(), one = [new Float32Array(1), new Float32Array(1)], out2 = [new Float32Array(1), new Float32Array(1)];
        const slot = p.slots[0];
        return (i, out) => {
          const q = x.p, type = types[q.type];
          slot.type = type;
          slot.value = q.value; slot.lo = q.lo; slot.hi = q.hi; slot.amp = q.amp; slot.mask = BF.MASKS[q.mask]; slot.maskDb = q.maskDb; slot.f0 = q.f0;
          p.mix = q.mix; p.block = q.size; p.overlap = BF.OVERLAPS[q.overlap]; p.bpm = x.bpm;
          one[0][0] = i(0);
          one[1][0] = x.wired(1) ? i(1) : one[0][0];
          s.stream = s.stream || blocks().stream(x.sr);
          s.stream.process(p, one[0], one[1], out2);
          out[0] = out2[0][0];
          out[1] = out2[1][0];
        };
      } };
  }
  // Level, and the two dynamics units, with their knobs open to cables like the rest.
  MODULES.fx_gain = { name: 'Gain', group: 'App effects', inputs: [['left', 'left'], ['right', 'right']], outputs: ['left', 'right'], params: [k('db', 'Level', -36, 24, 0, show(' dB', 1))],
    make: (x) => (i, out) => { const g = 10 ** (x.p.db / 20), l = i(0); out[0] = l * g; out[1] = (x.wired(1) ? i(1) : l) * g; } };
  for (const [type, name, file, global, controls] of [
    ['vise', 'Vise (compressor with styles)', './vise.js', 'Vise', [k('thresholdDb', 'Threshold', -60, 0, -18, show(' dB', 1)), k('mix', 'Mix', 0, 2, 1)]],
    ['ridgeline', 'Ridgeline (loudness limiter)', './ridgeline.js', 'Ridgeline', [k('gain', 'Gain', 0, 30, 0, show(' dB', 1)), k('ceiling', 'Ceiling', -30, 0, -0.3, show(' dB', 1))]],
  ]) {
    MODULES[`fx_${type}`] = { name, group: 'App effects', inputs: [['left', 'left'], ['right', 'right']], outputs: ['left', 'right'], params: controls,
      make(x, s) {
        const lib = () => root[global] || require(file);
        const p = lib().fresh(), one = [new Float32Array(1), new Float32Array(1)], made = [new Float32Array(1), new Float32Array(1)];
        return (i, out) => {
          Object.assign(p, x.p);
          one[0][0] = i(0);
          one[1][0] = x.wired(1) ? i(1) : one[0][0];
          s.stream = s.stream || lib().stream(x.sr, 0);
          const res = s.stream.process(p, one[0], one[1], made) || made;
          out[0] = res[0][0];
          out[1] = res[1][0];
        };
      } };
  }

  // ------------------------------------------------------------ listening
  // A hit's shape: up over `attack`, held, then down over `release` (all ms).
  const hitShape = (since, p) => (since < 0 ? 0 : since < p.attack ? since / (p.attack || 1) : since < p.attack + p.hold ? 1 : Math.max(0, 1 - (since - p.attack - p.hold) / (p.release || 1)));
  const hitParams = [k('attack', 'Attack', 0, 500, 1, ms), k('hold', 'Hold', 0, 1000, 20, ms), k('release', 'Release', 1, 2000, 150, ms)];

  MODULES.transient = { name: 'Transient detector', group: 'Envelopes', inputs: [['in', 'in']], outputs: ['trig', 'envelope'],
    params: [k('sens', 'Sensitivity', 0, 1, 0.6), ...hitParams],
    make(x, s) {
      s.fast = s.fast || 0; s.slow = s.slow || 0; s.since = s.since === undefined ? 1e9 : s.since;
      return (i, out) => {
        const v = Math.abs(i(0)), sr = x.sr;
        s.fast += (v - s.fast) * (1 - Math.exp(-1 / ((v > s.fast ? 0.0002 : 0.012) * sr)));
        s.slow += (s.fast - s.slow) * (1 - Math.exp(-1 / (0.03 * sr)));
        s.since++;
        // A hit: suddenly well above what it has been lately, and not just after another.
        if (s.fast > s.slow * (1.25 + 2.5 * (1 - x.p.sens)) + 0.01 && s.since > 0.04 * sr) s.since = 0;
        const after = (s.since * 1000) / sr;
        out[0] = after < 2 ? 1 : 0;
        out[1] = hitShape(after, x.p);
      };
    } };

  // The pitch of what is wired in, as octaves from middle C (what the Note module gives).
  // With Look ahead the sound comes out of "sound" that much late, and the pitch and gate with it: what
  // has been heard by then is written back to where the note began, so that they change as the note
  // starts there, not once it has been recognised.
  MODULES.pitch = { name: 'Pitch detector', group: 'Data', inputs: [['in', 'in']], outputs: ['pitch', 'gate', 'sound'],
    params: [k('glide', 'Glide', 0, 500, 5, ms), k('floor', 'Quietest', -60, -12, -40, show(' dB', 0)), k('look', 'Look ahead', 0, 250, 0, ms)],
    make(x, s) {
      const SIZE = 1024, HALF_SIZE = 512;
      s.ring = s.ring || new Float32Array(SIZE); s.at = s.at || 0; s.sum = 0; s.n = 0; s.since = 0;
      s.want = s.want || 0; s.v = s.v || 0; s.gate = s.gate || 0;
      // What has been heard, what was made of it, and where the last attack was.
      const size = Math.ceil(0.26 * x.sr) + 2;
      if (!s.past || s.past.length !== size) { s.past = new Float32Array(size); s.pitches = new Float32Array(size); s.gates = new Uint8Array(size); s.t = 0; s.onset = 0; s.fast = 0; s.slow = 0; s.cand = null; s.left = null; s.armed = true; }
      const ahead = () => Math.min(size - 2, Math.round((x.p.look / 1000) * x.sr));
      // A note recognised: written back to the start of the note, as far as has not yet come out.
      const settle = (pitch) => {
        const fresh = !s.gate || Math.abs(pitch - s.want) > 0.5 / 12;
        if (!fresh) s.left = null;
        else if (s.gate && s.left === null) s.left = s.t; // it has begun to sound like something else
        // (While listening ahead, a jump is believed once it has been heard twice.)
        if (fresh && ahead() && (s.cand === null || Math.abs(pitch - s.cand) > 0.5 / 12)) { s.cand = pitch; return; }
        s.cand = null;
        s.want = pitch;
        s.gate = 1;
        if (!fresh) return;
        // From the attack, if this is the note it began (or a second thought about it); else from
        // where the old pitch was last heard.
        const back = s.t - s.onset <= ahead() ? s.onset : (s.left ?? s.t) - Math.round(0.048 * x.sr);
        const from = Math.max(0, s.t - ahead(), back);
        s.left = null;
        for (let j = from; j <= s.t; j++) { s.pitches[j % size] = pitch; s.gates[j % size] = 1; }
      };
      const work = new Float32Array(SIZE), score = new Float64Array(HALF_SIZE + 1);
      const listen = (rate) => {
        for (let n = 0; n < SIZE; n++) work[n] = s.ring[(s.at + n) % SIZE];
        let power = 0;
        for (let n = HALF_SIZE; n < SIZE; n++) power += work[n] * work[n];
        if (10 * Math.log10(power / HALF_SIZE + 1e-12) < x.p.floor) { s.gate = 0; return; }
        // (Listening ahead there is time to wait until there is sound all through what is compared:
        // with half of it silence the first guess at a note is often wild.)
        if (ahead()) {
          let early = 0;
          for (let n = 0; n < HALF_SIZE / 2; n++) early += work[n] * work[n];
          if (10 * Math.log10((early * 2) / HALF_SIZE + 1e-12) < x.p.floor) return;
        }
        // YIN: the shortest delay at which the sound matches itself.
        let running = 0, best = 0;
        for (let lag = 1; lag <= HALF_SIZE; lag++) {
          let d = 0;
          for (let n = 0; n < HALF_SIZE; n++) { const e = work[n] - work[n + lag]; d += e * e; }
          running += d;
          score[lag] = (d * lag) / (running || 1);
          if (lag > 8 && !best && score[lag - 1] < 0.15 && score[lag] >= score[lag - 1]) { best = lag - 1; break; }
        }
        if (!best) { if (s.gate && s.left === null) s.left = s.t; s.gate = 0; return; }
        const a = score[best - 1], b = score[best], c = score[best + 1], bend = a - 2 * b + c;
        const lag = best + (bend ? (0.5 * (a - c)) / bend : 0);
        settle(Math.log2(rate / lag / C4));
      };
      return (i, out) => {
        // Listened to at about 12 kHz, every few milliseconds.
        const every = Math.max(1, Math.round(x.sr / 12000)), heard = i(0);
        // An attack: the level leaping above where it has lately been.
        const level = Math.abs(heard);
        s.fast = Math.max(level, s.fast * (1 - 1 / (0.01 * x.sr)));
        if (s.armed && s.fast > 2 * s.slow && s.fast > 10 ** (x.p.floor / 20)) { s.onset = s.t; s.armed = false; }
        else if (!s.armed && s.fast < 1.25 * s.slow) s.armed = true;
        s.slow += (s.fast - s.slow) / (0.03 * x.sr);
        s.past[s.t % size] = heard;
        s.pitches[s.t % size] = s.want;
        s.gates[s.t % size] = s.gate;
        s.sum += heard;
        if (++s.n >= every) {
          s.ring[s.at] = s.sum / every;
          s.at = (s.at + 1) % SIZE;
          s.sum = s.n = 0;
          if (++s.since >= 96) { s.since = 0; listen(x.sr / every); }
        }
        const then = Math.max(0, s.t - ahead()) % size, want = s.pitches[then], gate = s.gates[then];
        if (gate && !s.was) s.v = want; // no slide into the first note heard
        s.was = gate;
        s.v += (want - s.v) * (x.p.glide < 1 ? 1 : 1 - Math.exp(-3 / ((x.p.glide / 1000) * x.sr)));
        out[0] = s.v;
        out[1] = gate;
        out[2] = s.t >= ahead() ? s.past[then] : 0;
        s.t++;
      };
    } };

  // Another track, known ahead of time (the page works it out: see feedPatches in modulation.js), so it can
  // be answered before it happens: `shift` earlier or later.
  MODULES.track = { name: 'Other track', group: 'In / out', inputs: [], outputs: ['level', 'hit', 'trig', 'pitch', 'gate'],
    params: [{ ...list('source', 'Track', ['none']), tracks: true, max: 1e9 }, k('shift', 'Shift', -500, 500, 0, ms), ...hitParams, k('glide', 'Glide', 0, 500, 0, ms), k('gain', 'Level gain', 0.25, 8, 1)],
    make(x, s) {
      s.level = s.level || 0; s.v = s.v || 0;
      // The last place in a rising list that is no later than `t`.
      const last = (a, t, step) => { let lo = 0, hi = a.length / step - 1, found = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (a[step * mid] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1; } return found; };
      return (i, out) => {
        const d = x.p.data;
        if (!d) { out[0] = out[1] = out[2] = out[3] = out[4] = 0; return; }
        const t = x.time() - x.p.shift / 1000;
        const at = t / d.step, k0 = Math.floor(at);
        const level = k0 < 0 || k0 + 1 >= d.levels.length ? 0 : d.levels[k0] + (d.levels[k0 + 1] - d.levels[k0]) * (at - k0);
        out[0] = Math.min(1, level * x.p.gain);
        const h = last(d.hits, t, 1), since = h < 0 ? 1e9 : (t - d.hits[h]) * 1000;
        out[1] = hitShape(since, x.p);
        out[2] = since < 2 ? 1 : 0;
        const n = d.steps.length ? Math.max(0, last(d.steps, t, 2)) : -1, want = n < 0 ? 0 : (d.steps[2 * n + 1] - 60) / 12;
        s.v += (want - s.v) * (x.p.glide < 1 ? 1 : 1 - Math.exp(-3 / ((x.p.glide / 1000) * x.sr)));
        out[3] = s.v;
        out[4] = level > 0.05 ? 1 : 0;
      };
    } };

  // ------------------------------------------------------------ the feedback loop
  // Wire "send" through any modules back to "return". Each round is the last one's output put through
  // those modules again, then turned by Level and held by Delay; "out" is what came in with every round
  // added. A counted loop is laid out when the patch is compiled: the modules between send and return
  // are copied once per round, each copy with its own memory. ∞ is a true feedback path, one copy of
  // the modules, heard a sample later.
  const TIMES = [1, 2, 3, 4, 5, 6, 8, 12, 16, 0]; // 0 is for ever
  MODULES.loop = { name: 'Feedback loop', group: 'Delay / FX', inputs: [['in', 'in'], ['return', 'return']], outputs: ['out', 'send'],
    params: [list('times', 'Times round', TIMES.map((n) => (n ? String(n) : '∞')), 2), k('level', 'Level', -48, 12, -6, show(' dB', 0)),
      k('delay', 'Delay a round', 0, 2000, 0, ms), list('keep', 'Keep volume', ['No', 'Yes'])] };
  const MOST_COPIES = 64; // modules copied for one loop, at most

  const defaults = (type) => Object.fromEntries(MODULES[type].params.map((p) => [p.key, p.start]));
  const timesOf = (m) => TIMES[{ ...defaults('loop'), ...m.params }.times] ?? 1;

  // For each loop: the modules between its send and its return, how many rounds it gets, and why
  // that is fewer than asked for.
  function loopPlan(modules, cables) {
    const loops = modules.filter((m) => m.type === 'loop');
    const known = new Set(modules.map((m) => m.id)), loopIds = new Set(loops.map((m) => m.id)), taken = new Set();
    const good = cables.filter((c) => known.has(c.from[0]) && known.has(c.to[0]));
    const reach = (starts, self, next) => {
      const found = new Set(starts.filter((id) => id !== self));
      for (const id of found) for (const c of good) { const [a, b] = next(c); if (a === id && b !== self) found.add(b); }
      return found;
    };
    return loops.map((m) => {
      const down = reach(good.filter((c) => c.from[0] === m.id && c.from[1] === 1).map((c) => c.to[0]), m.id, (c) => [c.from[0], c.to[0]]);
      const up = reach(good.filter((c) => c.to[0] === m.id && c.to[1] === 1).map((c) => c.from[0]), m.id, (c) => [c.to[0], c.from[0]]);
      const body = [...down].filter((id) => up.has(id));
      const times = timesOf(m);
      let rounds = times, note = '';
      if (times > 1) {
        if (body.some((id) => loopIds.has(id))) { rounds = 1; note = 'Goes round once: a loop inside a counted loop can’t be repeated.'; }
        else if (body.some((id) => taken.has(id))) { rounds = 1; note = 'Goes round once: it shares modules with another loop.'; }
        else if (body.length * (times - 1) > MOST_COPIES) { rounds = 1 + Math.floor(MOST_COPIES / body.length); note = `Goes round ${rounds} times: more would be too much to work out.`; }
        if (rounds > 1) for (const id of body) taken.add(id);
      }
      return { id: m.id, times, rounds, note, body: new Set(rounds > 1 ? body : []) };
    });
  }

  // A round is kept in hand: untouched up to 2, never past 4, and never anything but a number.
  const hold = (v) => (v > 2 ? 2 + 2 * Math.tanh((v - 2) / 2) : v < -2 ? -2 + 2 * Math.tanh((v + 2) / 2) : v || 0);
  // Level and delay: what one round goes through on its way back.
  function roundTrip(x, s) {
    return (v) => {
      const p = x.p, most = timesOf({ params: p }) === 0 ? -1.5 : 12;
      const y = hold(v * 10 ** (Math.min(most, p.level) / 20));
      const want = (p.delay / 1000) * x.sr;
      // A turned knob glides.
      s.d = s.d === undefined ? want : s.d + (want - s.d) * (0.002 / x.over);
      if (s.d <= 0.5 && !s.buf) return y;
      if (!s.buf || s.buf.length < s.d + 2) {
        let size = 1024;
        while (size < s.d + 2) size *= 2;
        const bigger = new Float32Array(size), old = s.buf;
        if (old) for (let n = 0; n < old.length; n++) bigger[n] = old[(s.w + n) % old.length];
        s.w = old ? old.length : 0;
        s.buf = bigger;
      }
      const size = s.buf.length;
      s.buf[s.w] = y;
      let at = s.w - s.d;
      if (at < 0) at += size;
      const n = Math.floor(at), f = at - n;
      s.w = (s.w + 1) % size;
      return s.buf[n % size] * (1 - f) + s.buf[(n + 1) % size] * f;
    };
  }
  // Keep volume: as loud as what came in. Measured only while something is coming in, so that the
  // rounds ringing on afterwards are not turned down.
  function keeper(x, s) {
    return (dry, wet) => {
      if (!x.p.keep) return wet;
      if (Math.abs(dry) > 0.001) s.quiet = 0; else s.quiet = (s.quiet || 0) + 1;
      if (s.quiet < 0.02 * x.sr) {
        const a = 1 / (0.3 * x.sr);
        s.had = (s.had || 0) + (dry * dry - (s.had || 0)) * a;
        s.got = (s.got || 0) + (wet * wet - (s.got || 0)) * a;
      }
      return wet * (s.got > 1e-12 ? clamp(Math.sqrt(s.had / s.got), 0.05, 4) : 1);
    };
  }
  const LOOP_PARTS = {
    // What goes to the first round (and, for ever, the rounds already made).
    start: { inputs: [['in']], outputs: ['send'], make: () => (i, out) => { out[0] = i(0); } },
    again: { inputs: [['in']], outputs: ['send'], make: (x, s) => (i, out) => { out[0] = i(0) + (s.y || 0); } },
    // The end of a counted round, which is what the next one is sent.
    round: { inputs: [['return']], outputs: ['send'], make(x, s) { const trip = roundTrip(x, s); return (i, out) => { out[0] = trip(i(0)); }; } },
    sum: { inputs: [['in'], ['rounds']], outputs: ['out'], make(x, s) { const keep = keeper(x, s); return (i, out) => { const dry = i(0); out[0] = keep(dry, dry + i(1)); }; } },
    // For ever: what comes back is kept for the next sample's send. (The third input only puts
    // this after the send.)
    back: { inputs: [['in'], ['return'], ['send']], outputs: ['out'], make(x, s) { const trip = roundTrip(x, s), keep = keeper(x, s); return (i, out) => { const dry = i(0); s.y = trip(i(1)); out[0] = keep(dry, dry + s.y); }; } },
  };

  // The patch as the parts to be worked: each { key (what its memory is kept under), type, def,
  // params, seed, wires (for each input, the [part, output] that feed it) }.
  function expand(modules, cables) {
    const plans = new Map(loopPlan(modules, cables).map((p) => [p.id, p]));
    const byId = new Map(modules.map((m) => [m.id, m]));
    const nodes = [], copies = new Map(), loops = new Map(), ownerOf = new Map();
    const add = (key, type, def, params, seed) => nodes.push({ key, type, def, params, seed, wires: def.inputs.map(() => []) }) - 1;
    for (const plan of plans.values()) for (const id of plan.body) ownerOf.set(id, plan);
    // Feedback on a cable ({ times, mix, delay }): what the module it goes into makes comes back to
    // the same input, `times` over (0: for ever). Counted, that is a copy of the module each time,
    // every one of them heard by whatever listens to it.
    const again = new Map();
    for (const c of cables) {
      const to = c.fb && byId.get(c.to[0]);
      if (!to || to.type === 'loop' || typeof c.to[1] !== 'number' || ownerOf.has(to.id) || !MODULES[to.type].inputs[c.to[1]] || !MODULES[to.type].outputs.length) continue;
      (again.get(to.id) || again.set(to.id, []).get(to.id)).push(c);
    }
    const timesFor = (id) => again.get(id)?.reduce((most, c) => Math.max(most, Math.min(16, Math.round(c.fb.times) || 0)), 0) || 0;
    modules.forEach((m, n) => {
      const plan = plans.get(m.id);
      if (!plan) {
        const rounds = ownerOf.get(m.id)?.rounds || 1 + timesFor(m.id);
        copies.set(m.id, Array.from({ length: rounds }, (_, r) => add(r ? `${m.id}~${r}` : m.id, m.type, MODULES[m.type], m.params, n)));
        return;
      }
      const part = (name, key, type) => add(key, type, LOOP_PARTS[name], m.params, n);
      if (plan.times === 0) {
        const send = part('again', m.id, 'loop'), tail = part('back', m.id, 'loop');
        nodes[tail].wires[2].push([send, 0]);
        loops.set(m.id, { sends: [send], tail, forever: true });
      } else {
        const sends = [part('start', `${m.id}~in`, 'loopin')];
        for (let r = 0; r < plan.rounds; r++) sends.push(part('round', `${m.id}~round${r}`, 'loopround'));
        const tail = part('sum', m.id, 'loop');
        for (let r = 1; r <= plan.rounds; r++) nodes[tail].wires[1].push([sends[r], 0]);
        loops.set(m.id, { sends, tail, forever: false });
      }
    });
    // Where an output is taken from, by a listener in round `r` of the loop `plan` (null: in none).
    const sources = ([id, output], plan, r) => {
      const loop = loops.get(id);
      if (loop) {
        if (output === 0) return [[loop.tail, 0]];
        // A loop's own modules hear the send of their round; anything else hears the first.
        return [[loop.sends[plan && plan.id === id && !loop.forever ? r : 0], 0]];
      }
      const mine = copies.get(id), owner = ownerOf.get(id);
      // From inside a loop to outside it: every round's, added together.
      return owner && owner === plan ? [[mine[r], output]] : mine.map((at) => [at, output]);
    };
    const fbCables = new Set([...again.values()].flat());
    for (const c of cables) {
      const from = byId.get(c.from[0]), to = byId.get(c.to[0]), input = c.to[1];
      if (!from || !to || !(c.from[1] < MODULES[from.type].outputs.length)) continue;
      // A cable onto a knob: the input is the knob's name.
      if (typeof input === 'string') {
        if (loops.get(to.id) || !knobOf(to.type, input)) continue;
        const owner = ownerOf.get(to.id) || null;
        copies.get(to.id).forEach((at, r) => { const mods = (nodes[at].mods = nodes[at].mods || {}); (mods[input] = mods[input] || []).push(...sources(c.from, owner, r)); });
        continue;
      }
      if (!MODULES[to.type].inputs[input]) continue;
      const loop = loops.get(to.id);
      if (!loop) {
        const owner = ownerOf.get(to.id) || null;
        // The signal fed back goes into the first copy only; the others get what the one before made.
        copies.get(to.id).forEach((at, r) => { if (!fbCables.has(c) || !r) nodes[at].wires[input].push(...sources(c.from, owner, r)); });
        continue;
      }
      const plan = plans.get(to.id);
      if (input === 0) {
        const heard = sources(c.from, null, 0);
        nodes[loop.sends[0]].wires[0].push(...heard);
        nodes[loop.tail].wires[0].push(...heard);
      } else if (loop.forever) nodes[loop.tail].wires[1].push(...sources(c.from, null, 0));
      else for (let r = 0; r < plan.rounds; r++) nodes[loop.sends[r + 1]].wires[0].push(...sources(c.from, plan, r));
    }
    for (const [id, fed] of again) {
      const m = byId.get(id), def = MODULES[m.type], mine = copies.get(id);
      for (const c of fed) {
        const input = c.to[1], forever = !timesFor(id);
        // (A right-hand input is fed from the right-hand output.)
        const output = def.inputs[input][0] === 'right' && def.outputs.length > 1 ? 1 : 0;
        const mix = Math.max(0, Math.min(1, c.fb.mix ?? 0.5));
        const params = { times: TIMES.indexOf(forever ? 0 : 1), level: mix > 0 ? 20 * Math.log10(mix) : -200, delay: c.fb.delay || 0 };
        for (let r = 0; r < (forever ? 1 : mine.length - 1); r++) {
          const trip = add(`${id}~fb${r}:${input}`, 'loop', LOOP_PARTS.round, params, modules.indexOf(m));
          nodes[trip].wires[0].push([mine[r], output]);
          nodes[mine[forever ? r : r + 1]].wires[input].push([trip, 0]);
        }
      }
    }
    return nodes;
  }

  // What a scope on a cable with feedback shows: what comes out after the last time round.
  function feedbackProbe(patch, from, into) {
    const c = (patch.cables || []).find((x) => x.fb && x.from[0] === from[0] && x.from[1] === from[1] && x.to[0] === into[0] && x.to[1] === into[1]);
    const m = c && patch.modules.find((x) => x.id === into[0]), def = m && MODULES[m.type];
    if (!def || !def.outputs.length || typeof into[1] !== 'number') return from;
    const times = Math.max(0, Math.min(16, Math.round(c.fb.times) || 0));
    return [times ? `${m.id}~${times}` : m.id, def.inputs[into[1]][0] === 'right' && def.outputs.length > 1 ? 1 : 0];
  }

  // What the page says under each loop that can't do all it was asked.
  const loopNotes = (patch) => new Map(loopPlan((patch?.modules || []).filter((m) => MODULES[m.type]), patch?.cables || []).filter((p) => p.note).map((p) => [p.id, p.note]));

  // How long (seconds) the patch's loops go on ringing because of their delays.
  function ringing(patch) {
    let t = 0;
    // Grains of what came in go on as long as it is kept.
    for (const m of (patch?.modules || []).filter((x) => x.type === 'grains')) { const p = { ...defaults('grains'), ...m.params }; if (p.source === GRAIN_LIVE) t = Math.max(t, p.buffer + p.length / 1000); }
    for (const m of (patch?.modules || []).filter((x) => x.type === 'loop')) {
      const p = { ...defaults('loop'), ...m.params }, times = timesOf(m);
      t += ((times || Math.min(40, Math.ceil(60 / -Math.min(-1.5, p.level)))) * p.delay) / 1000;
    }
    for (const c of (patch?.cables || []).filter((x) => x.fb?.delay)) t += ((c.fb.times || 40) * c.fb.delay) / 1000;
    return t;
  }

  // A patch ready to run. `env` is what the modules can ask: sr, bpm, pitch(), gate(), velocity(),
  // left(), right(), macro(n), seed. `states` (by module id) lasts across changes to the patch.
  // A knob a cable can turn (lists and track choosers aren't knobs).
  const knobOf = (type, key) => MODULES[type]?.params.find((c) => c.key === key && !c.names);
  // A place along a knob's travel, 0 to 1, and the knob's value there.
  const travelOf = (c, v) => Math.max(0, Math.min(1, c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min)));
  const valueAt = (c, t) => {
    const v = c.log ? c.min * (c.max / c.min) ** t : c.min + t * (c.max - c.min);
    return wholeKnob(c) ? Math.round(v) : v;
  };
  // Signals that run from 0 up; the rest swing both ways about 0.
  const UPWARD = ['adsr', 'ad', 'follower', 'clock', 'triggers', 'euclid', 'seq', 'macro', 'transient'];
  const upward = (patch, id, key) => patch.cables.filter((c) => c.to[0] === id && c.to[1] === key).every((c) => {
    const from = patch.modules.find((m) => m.id === c.from[0]);
    return from && (UPWARD.includes(from.type) || (from.type === 'resbank' && c.from[1] > 0) || ((from.type === 'midi' || from.type === 'note') && c.from[1] > 0) || (from.type === 'shape' && c.from[1] === 0));
  });
  // Where a knob stands for a macro at `v`.
  function placed(c, a, v) {
    let u = Math.max(0, Math.min(1, v));
    // (`input`, [low, high]: the stretch of the macro's travel that covers the knob's range.)
    if (a.input && a.input[1] !== a.input[0]) u = Math.max(0, Math.min(1, (u - a.input[0]) / (a.input[1] - a.input[0])));
    return valueAt(c, a.lo + (a.hi - a.lo) * (a.inv ? 1 - u : u));
  }
  // The letter of a pad's knob that a dot's axis starts from ('x2' starts at X), or a macro's 'value'.
  const knobAxis = (axis) => (axis === 'value' ? 'value' : String(axis)[0]);
  // Where a knob on a macro stands (with the macro at `at`, else where it is set). The macro's own
  // knob may itself be on another macro.
  function assigned(patch, a, at, depth = 0) {
    const from = patch.modules.find((x) => x.id === a.from), to = patch.modules.find((x) => x.id === a.to[0]);
    const c = from && to && knobOf(to.type, a.to[1]);
    if (!c) return undefined;
    // (A second dot's place, without physics, is the pad's own.)
    const above = at === undefined && depth < 8 && (patch.assign || []).find((q) => q.to[0] === a.from && q.to[1] === knobAxis(a.axis));
    return placed(c, a, at ?? (above ? assigned(patch, above, undefined, depth + 1) : undefined) ?? from.params[a.axis] ?? from.params[knobAxis(a.axis)] ?? 0);
  }
  // A knob on a macro, turned by hand to `v`: the range it now needs, so that it stands there with the
  // macro where it is. The range slides along; at an end of the knob it narrows instead.
  function retarget(patch, a, v) {
    const from = patch.modules.find((x) => x.id === a.from), to = patch.modules.find((x) => x.id === a.to[0]);
    const c = from && to && knobOf(to.type, a.to[1]);
    if (!c) return null;
    const above = (patch.assign || []).find((q) => q.to[0] === a.from && q.to[1] === knobAxis(a.axis));
    let u = (above ? assigned(patch, above) : undefined) ?? from.params[a.axis] ?? from.params[knobAxis(a.axis)] ?? 0;
    u = Math.max(0, Math.min(1, u));
    if (a.input && a.input[1] !== a.input[0]) u = Math.max(0, Math.min(1, (u - a.input[0]) / (a.input[1] - a.input[0])));
    const t = a.inv ? 1 - u : u, want = travelOf(c, v), wide = a.hi - a.lo, clip = (x) => Math.max(0, Math.min(1, x));
    let lo = want - wide * t, hi = lo + wide;
    if (lo < 0 || lo > 1) {
      lo = clip(lo);
      hi = t > 0 ? clip((want - lo * (1 - t)) / t) : clip(hi);
    }
    if (hi < 0 || hi > 1) {
      hi = clip(hi);
      lo = t < 1 ? clip((want - hi * t) / (1 - t)) : clip(lo);
    }
    return { lo, hi };
  }
  // The stretch of the knob a cable moves it over: as set by hand, else what its depth amounts to.
  function rangeOf(patch, id, key) {
    const m = patch.modules.find((x) => x.id === id), c = knobOf(m.type, key), set = m.params[`~${key}`];
    if (set && typeof set === 'object') return { ...set };
    const depth = set ?? DEPTH, d = Math.abs(depth), at = travelOf(c, m.params[key] ?? c.start), inv = depth < 0;
    const one = upward(patch, id, key), clip = (t) => Math.max(0, Math.min(1, t));
    return { lo: clip(one && !inv ? at : at - d), hi: clip(one && inv ? at : at + d), inv };
  }

  // Where a knob is with a signal of `v` on it: `depth` of its whole travel for a signal of 1, or
  // (a range set by hand) from one end of the range to the other as the signal runs its course.
  // `depth.from`, [low, high], says what that course is for a signal of another size: 20 to 300, say.
  function turned(c, at, v, depth, one) {
    if (typeof depth === 'object') {
      const from = depth.from;
      let u = Math.max(0, Math.min(1, from && from[1] !== from[0] ? (v - from[0]) / (from[1] - from[0]) : one ? v : (v + 1) / 2));
      if (depth.inv) u = 1 - u;
      return valueAt(c, depth.lo + u * (depth.hi - depth.lo));
    }
    if (c.log) return Math.max(c.min, Math.min(c.max, at * (c.max / c.min) ** (v * depth)));
    const to = Math.max(c.min, Math.min(c.max, at + v * depth * (c.max - c.min)));
    return wholeKnob(c) ? Math.round(to) : to;
  }
  const wholeKnob = (c) => !c.log && Number.isInteger(c.min) && Number.isInteger(c.max) && c.max - c.min >= 4 && Number.isInteger(c.start);
  // A pitch signal counts octaves from middle C. A cable with `as` sends it on as a frequency ('hz')
  // or as the time one cycle takes ('ms') instead.
  const UNITS = { hz: (v) => C4 * 2 ** v, ms: (v) => 1000 / (C4 * 2 ** v) };
  // The patch with a converter put in each such cable.
  function converted(patch) {
    const modules = patch.modules.slice(), cables = [], made = new Set();
    for (const c of patch.cables) {
      if (!UNITS[c.as]) { cables.push(c); continue; }
      const id = `${c.from[0]}~${c.from[1]}~${c.as}`;
      if (!made.has(id)) {
        made.add(id);
        modules.push({ id, type: 'pitchunit', params: { as: c.as } });
        cables.push({ from: c.from, to: [id, 0] });
      }
      cables.push({ from: [id, 0], to: c.to });
    }
    return { ...patch, modules, cables };
  }
  // A muted module is a piece of cable: what comes into it goes straight on. The input its `output`
  // passes on, if any: left to left and right to right, else its signal input. (A sound source, or a
  // module with nothing coming in, is silent.)
  function passes(def, output) {
    if (def.quiet) return -1;
    const ins = def.inputs.map(([key]) => key), name = def.outputs[output];
    // (The resonator bank's node outputs are measurements, not the signal going through.)
    if (def === MODULES.resbank && output > 0) return -1;
    if (ins.includes('left')) return ins.indexOf(name === 'right' ? 'right' : 'left');
    for (const key of ['in', 'a', 'phase']) if (ins.includes(key)) return ins.indexOf(key);
    return -1;
  }
  // The patch with its muted modules taken out and their cables joined up.
  function bypassed(patch) {
    const off = new Map(patch.modules.filter((m) => m.off && MODULES[m.type]).map((m) => [m.id, m]));
    // What is on a muted module's output: the cables that feed it through (or none).
    const behind = (id, output, seen) => {
      const m = off.get(id), def = MODULES[m.type], side = output === 'lr' ? 0 : output, input = passes(def, side);
      if (input < 0 || seen.has(`${id}:${side}`)) return [];
      seen.add(`${id}:${side}`);
      // (A stereo cable into the module carries both sides: 'lr'.)
      const feeding = patch.cables.filter((c) => c.to[0] === id && (c.to[1] === input || (c.to[1] === 'lr' && input < 2)));
      const found = feeding.flatMap((c) => {
        const from = c.to[1] === 'lr' && c.from[1] === 'lr' ? [c.from[0], input] : c.from;
        const through = off.has(from[0]) ? behind(from[0], from[1], seen) : [{ from, as: c.as }];
        return through;
      });
      seen.delete(`${id}:${side}`);
      return found;
    };
    const cables = patch.cables.flatMap((c) => {
      if (off.has(c.to[0])) return [];
      if (!off.has(c.from[0])) return [c];
      const outs = c.from[1] === 'lr' ? [0, 1] : [c.from[1]];
      return outs.flatMap((output, side) => behind(c.from[0], output, new Set()).map((f) => ({
        ...c, from: f.from, as: c.as || f.as, to: c.from[1] === 'lr' && c.to[1] === 'lr' ? [c.to[0], side] : c.to,
      })));
    });
    return { ...patch, modules: patch.modules.filter((m) => !off.has(m.id)), cables };
  }
  // (`probe`, [module id, output] or a list of them: the run has probe(n) giving what is on that
  // output, for a scope. With a knob's key for the output, it is where the knob is just then.)
  function compile(patch, env, states, probe) {
    // (A muted cable is there to be seen and switched back on, and carries nothing.)
    if (patch?.cables?.some((c) => c.mute)) patch = { ...patch, cables: patch.cables.filter((c) => !c.mute) };
    // (A muted MIDI input still keeps the oscillators from playing themselves.)
    const hasMidi = !!patch?.modules?.some((m) => m.type === 'midi');
    if (patch?.modules?.some((m) => m.off)) patch = bypassed(patch);
    // Knobs put on a macro knob or XY pad stand where it has them.
    // (Those on a pad with its physics running move as it does, sample by sample.)
    // So do those on a macro or pad that a cable turns (or one further up): it moves them too.
    const bouncing = physical(patch);
    const turning = (id, axis, depth = 0) => bouncing.has(id) || depth < 8 && (patch.cables.some((c) => !c.mute && c.to[0] === id && c.to[1] === knobAxis(axis))
      || (patch.assign || []).some((q) => q.to[0] === id && q.to[1] === knobAxis(axis) && turning(q.from, q.axis, depth + 1)));
    const riding = (patch?.assign || []).filter((a) => turning(a.from, a.axis));
    const assigns = (patch?.assign || []).filter((a) => !riding.includes(a));
    if (assigns.length) {
      const whole = patch;
      patch = { ...patch, modules: patch.modules.map((m) => {
        const mine = assigns.filter((a) => a.to[0] === m.id);
        if (!mine.length) return m;
        const params = { ...m.params };
        for (const a of mine) { const v = assigned(whole, a); if (v !== undefined) params[a.to[1]] = v; }
        return { ...m, params };
      }) };
    }
    if (patch?.cables?.some((c) => UNITS[c.as])) patch = converted(patch);
    const nodes = expand((patch?.modules || []).filter((m) => MODULES[m.type]), patch?.cables || []);
    const base = [];
    let size = 2; // value 0 is silence, 1 is the note's gate
    for (const node of nodes) { base.push(size); size += node.def.outputs.length; }
    const values = new Float64Array(size);
    // What was on the cables goes over to a recompiled patch too: a loop hears the sample before.
    const before = states && states.get('~cables');
    if (before && before.length === size) values.set(before);
    if (states) states.set('~cables', values);
    const into = nodes.map((node) => node.wires.map((w) => w.map(([from, output]) => base[from] + output)));
    const feeds = nodes.map((node) => [...node.wires.flat(), ...Object.values(node.mods || {}).flat()].map(([from]) => from));
    for (const a of riding) {
      const pad = nodes.findIndex((node) => node.key === a.from);
      if (pad >= 0) nodes.forEach((node, n) => { if (n !== pad && String(node.key).split('~')[0] === a.to[0]) feeds[n].push(pad); });
    }
    // Each module after what feeds it; in a loop, one of them hears the sample before.
    const order = [], seen = new Set();
    const visit = (n) => { if (seen.has(n)) return; seen.add(n); feeds[n].forEach(visit); order.push(n); };
    nodes.forEach((node, n) => visit(n));
    let left = 0, right = 0;
    const keyed = hasMidi;
    const settings = []; // each module's knobs as they are now, for the probes
    const steps = order.map((n) => {
      const m = nodes[n], def = m.def, wires = into[n];
      const x = {
        p: { ...defaults(MODULES[m.type] ? m.type : 'loop'), ...m.params },
        get sr() { return env.sr; }, get over() { return env.over || 1; }, sample: () => (patch.sample && patch.sample.data && patch.sample.data.length > 1 ? patch.sample : defaultSample()), get bpm() { return env.bpm; }, time: () => (env.time ? env.time() : 0), get seed() { return env.seed + m.seed * 101; },
        get song() { return !!env.song; }, pitch: () => (keyed && m.type !== 'midi' && m.type !== 'note' ? 60 : env.pitch()), gate: () => env.gate(), velocity: () => env.velocity(), left: () => env.left(), right: () => env.right(), macro: (w) => env.macro(w),
        wired: (i) => wires[i].length > 0,
        emit: (l, r) => { left += l; right += r; },
      };
      let state = states && states.get(m.key);
      if (!state || state.type !== m.type) { state = { type: m.type }; if (states) states.set(m.key, state); }
      settings[n] = x.p;
      const tick = def.make(x, state);
      const sources = wires.map((w, i) => (w.length ? w : def.inputs[i][2] === 'gate' && !keyed ? [1] : [0]));
      const read = (i) => { const w = sources[i]; let v = values[w[0]]; for (let j = 1; j < w.length; j++) v += values[w[j]]; return v; };
      const out = values.subarray(base[n], base[n] + def.outputs.length);
      const mods = Object.entries(m.mods || {}).map(([key, w]) => ({
        key, c: knobOf(m.type, key), at: x.p[key] ?? knobOf(m.type, key).start,
        depth: m.params?.[`~${key}`] ?? DEPTH, one: upward(patch, m.id, key), from: w.map(([node, output]) => base[node] + output),
      }));
      const dots = riding.filter((a) => a.to[0] === String(m.key).split('~')[0]).map((a) => {
        const pad = nodes.findIndex((node) => node.key === a.from), c = knobOf(m.type, a.to[1]);
        if (pad < 0 || !c) return null;
        // A dot with physics is where the simulation has it; else the macro's knob is read as it stands.
        const at = bouncing.has(a.from) ? base[pad] + nodes[pad].def.outputs.indexOf(a.axis) : null;
        return { a, c, key: a.to[1], read: at === null ? () => settings[pad][knobAxis(a.axis)] ?? 0 : () => values[at], was: NaN };
      }).filter(Boolean);
      const ride = () => {
        for (const d of dots) {
          const v = d.read();
          if (v === d.was) continue;
          d.was = v;
          x.p[d.key] = placed(d.c, d.a, v);
          for (const q of mods) if (q.key === d.key) q.at = x.p[d.key];
        }
      };
      x.moving = mods.length > 0 || dots.length > 0;
      // Automation curves turn knobs as the song goes: `env.knobs` is { "knob:module:key": value },
      // replaced each time it moves.
      const own = `knob:${String(m.key).split('~')[0]}:`;
      let seen;
      const curved = () => {
        seen = env.knobs;
        // (An automated macro takes the knobs on it with it.)
        for (const a of assigns) {
          const at = seen && seen[`knob:${a.from}:${a.axis}`];
          if (at === undefined || a.to[0] !== String(m.key).split('~')[0]) continue;
          const v = assigned(patch, a, at);
          if (v === undefined) continue;
          x.p[a.to[1]] = v;
          for (const d of mods) if (d.key === a.to[1]) d.at = v;
        }
        for (const name in seen) {
          if (!name.startsWith(own)) continue;
          const key = name.slice(own.length);
          x.p[key] = seen[name];
          for (const d of mods) if (d.key === key) d.at = seen[name];
        }
      };
      if (!mods.length && !dots.length) return () => { if (env.knobs !== seen) curved(); tick(read, out); };
      return () => {
        if (env.knobs !== seen) curved();
        ride();
        for (const d of mods) {
          let v = 0;
          for (let j = 0; j < d.from.length; j++) v += values[d.from[j]];
          x.p[d.key] = turned(d.c, d.at, v, d.depth, d.one);
        }
        tick(read, out);
      };
    });
    const sample = [0, 0];
    const run = () => {
      values[1] = env.gate();
      left = right = 0;
      for (let n = 0; n < steps.length; n++) steps[n]();
      // (A loop that runs away is stopped here rather than at the speakers.)
      sample[0] = left > 4 ? 4 : left < -4 ? -4 : left || 0;
      sample[1] = right > 4 ? 4 : right < -4 ? -4 : right || 0;
      return sample;
    };
    if (probe) {
      const reads = (Array.isArray(probe[0]) ? probe : [probe]).map(([id, what, as]) => {
        let n = nodes.findIndex((node) => node.key === id);
        if (n < 0) n = nodes.findIndex((node) => String(node.key).startsWith(id));
        if (typeof what === 'string') return n < 0 ? () => 0 : () => settings[n][what];
        const at = n < 0 ? 0 : base[n] + what, unit = UNITS[as];
        return unit ? () => unit(values[at]) : () => values[at];
      });
      run.probe = (i = 0) => reads[i]();
    }
    return run;
  }

  // Which step a sequencer is on, `seconds` into a note: known where a Clock module drives it.
  const CLOCKS = [4, 2, 1, 0.5, 1 / 3, 0.25, 0.125]; // beats in one of the Clock's steps
  function stepAt(patch, id, seconds, bpm) {
    const m = patch.modules.find((x) => x.id === id), cable = patch.cables.find((c) => c.to[0] === id && c.to[1] === 0);
    if (m && m.params.own && seconds !== null && seconds >= 0) {
      const p = { ...defaults(m.type), ...m.params };
      return Math.floor(seconds * (p.sync ? bpm / 60 / BEATS[p.beats][1] : p.rate)) % Math.round(p.steps);
    }
    const clock = cable && patch.modules.find((x) => x.id === cable.from[0]);
    if (!m || !clock || clock.type !== 'clock' || seconds === null || !(seconds >= 0)) return -1;
    const per = CLOCKS[clock.params.per ?? 5];
    return Math.floor((seconds * bpm) / 60 / per) % Math.round(m.params.steps ?? defaults(m.type).steps);
  }

  // What a module makes, for its picture: `n` samples of its own working, run by itself. Returns
  // { data, off } (`off`: where an envelope's key is let go), or null if it has no picture.
  function preview(patch, id, n = 360) {
    const m = patch.modules.find((x) => x.id === id);
    if (!m || !MODULES[m.type]) return null;
    const p = { ...defaults(m.type), ...m.params };
    const out = { id: '~out', type: 'out', params: { gain: 1 } }, mine = { ...m, params: p };
    const phasor = { id: '~ph', type: 'phasor', params: {} };
    let modules = [mine, out], cables = [{ from: [id, 0], to: ['~out', 0] }], sr = 48000, off = n;
    const C4 = 261.6256;
    if (['osc', 'swarm', 'union', 'wavetable'].includes(m.type)) sr = C4 * 2 ** (((p.semi || 0) + 12 * Math.round(p.oct || 0) + (p.fine || 0) / 100) / 12) * (n / 2); // two cycles
    else if (m.type === 'lfo') sr = (p.sync ? 2 / BEATS[p.beats][1] : p.rate) * n; // one cycle
    else if (m.type === 'reader' || m.type === 'bend') {
      modules = [phasor, mine, out];
      cables.push({ from: ['~ph', 0], to: [id, 0] });
      sr = C4 * (n / (m.type === 'reader' ? 2 : 1));
    } else if (m.type === 'shaper') {
      // What comes out for every level going in, from full down to full up.
      modules = [phasor, { id: '~sweep', type: 'scale', params: { mul: 2, add: -1 } }, mine, out];
      cables.push({ from: ['~ph', 0], to: ['~sweep', 0] }, { from: ['~sweep', 0], to: [id, 0] });
      sr = C4 * n;
    } else if (m.type === 'adsr') {
      const body = p.points && p.points.length > 1 ? p.points[p.points.length - 1][0] : p.a + p.d;
      const held = body + Math.max(100, (body + p.r) * 0.25), all = held + p.r;
      sr = (n / all) * 1000;
      off = Math.round((held / all) * n);
    } else if (m.type === 'ad') sr = (n / ((p.points && p.points.length > 1 ? p.points[p.points.length - 1][0] : p.a + p.d) * 1.4)) * 1000;
    else return null;
    let k = 0;
    const env = { sr, over: 1, bpm: 120, seed: 1, pitch: () => 60, gate: () => (k < off ? 1 : 0), velocity: () => 1, left: () => 0, right: () => 0, macro: () => 0, time: () => 0 };
    const run = compile({ modules, cables, sample: patch.sample }, env, new Map());
    const data = new Float32Array(n);
    for (; k < n; k++) data[k] = run()[0];
    return { data, off };
  }

  // The multi filter on its own, as an effect in a track's chain: a patch of one filter a side.
  function filterPatch(p) {
    const params = { type: p.type, cutoff: p.cutoff, res: p.res, drive: p.drive, vary: p.vary, mix: 1 };
    return {
      modules: [{ id: 'in', type: 'audioin', params: {} }, { id: 'l', type: 'multi', params }, { id: 'r', type: 'multi', params }, { id: 'z', type: 'out', params: { gain: 1 } }],
      cables: [{ from: ['in', 0], to: ['l', 0] }, { from: ['in', 1], to: ['r', 0] }, { from: ['l', 0], to: ['z', 0] }, { from: ['r', 0], to: ['z', 1] }],
      quality: 1,
    };
  }
  function filterStream(sr) {
    const inner = stream(sr);
    let key = null, patch = null;
    return {
      process(p, left, right, out) {
        const now = [p.type, p.cutoff, p.res, p.drive, p.vary].join();
        if (now !== key) { key = now; patch = filterPatch(p); }
        return inner.process({ patch, mix: p.mix === undefined ? 1 : p.mix }, left, right, out);
      },
    };
  }
  // How loud each of `freqs` comes out of the filter, in dB, found by sending a click through it.
  function filterResponse(p, sr, freqs) {
    // (This is drawn on every movement of a knob, so it has to be quick: 4096 samples of what comes
    // out of a click, and one transform of them rather than a sum for each frequency drawn.)
    const n = 4096, hit = new Float32Array(n);
    hit[0] = 0.1; // small, so the drive doesn't flatten it
    const [out] = filterStream(sr).process(p, hit, hit);
    const re = Float64Array.from(out), im = new Float64Array(n);
    dsp().fft(re, im);
    const at = (k) => Math.hypot(re[k], im[k]);
    return freqs.map((f) => {
      const x = Math.min(n / 2 - 1.001, (f * n) / sr), k = x | 0;
      return 20 * Math.log10(Math.max(1e-6, (at(k) + (at(k + 1) - at(k)) * (x - k)) / 0.1));
    });
  }

  // The recording a patch's sample player plays.
  const sampleOf = (patch) => (patch.sample && patch.sample.data && patch.sample.data.length > 1 ? patch.sample : defaultSample());
  // Where the slices of a sample start: at its hits, or in sixteen equal parts where it has none.
  const sliced = new WeakMap();
  function slicesOf(data, sr) {
    let found = sliced.get(data);
    if (!found) {
      const hits = dsp().detectOnsets(data, sr);
      if (hits.length && hits[0] < sr * 0.03) hits[0] = 0;
      else hits.unshift(0);
      found = hits.length > 1 ? hits : Array.from({ length: 16 }, (_, n) => Math.floor((n * data.length) / 16));
      sliced.set(data, found);
    }
    return found;
  }

  // Wires module number `n` to what comes from the keys (the MIDI input `keys`), wherever it would
  // have taken them by itself. `cables` and `modules` are added to.
  function wireKeys(modules, cables, keys, n) {
    const m = modules[n], def = MODULES[m.type];
    if (!def || m.type === 'midi') return;
    def.inputs.forEach(([key, , kind], i) => {
      const wired = cables.some((c) => c.to[0] === m.id && c.to[1] === i);
      if (kind === 'gate') { if (!wired) cables.push({ from: [keys, 1], to: [m.id, i] }); return; }
      if (key === 'root') { if (!wired) cables.push({ from: [keys, 0], to: [m.id, i] }); return; }
      if (key !== 'pitch' || !(m.params.track ?? def.params.find((c) => c.key === 'track')?.start ?? 1)) return;
      // A signal of 1 is an octave of keys where the input moves by 12 semitones for 1.
      const has = def.params.some((c) => c.key === 'depth'), depth = has ? m.params.depth ?? 12 : 12;
      if (!wired || depth === 12) {
        cables.push({ from: [keys, 0], to: [m.id, i] });
        if (has && !wired) modules[n] = { ...m, params: { ...m.params, depth: 12 } };
      } else if (depth) {
        // Something else already moves this pitch by another amount: the keys are scaled to suit.
        const by = { id: `${keys}-${m.id}`, type: 'scale', x: Math.max(0, (m.x || 0) - 60), y: (m.y || 0) + 190, params: { mul: 12 / depth, add: 0 } };
        modules.push(by);
        cables.push({ from: [keys, 0], to: [by.id, 0] }, { from: [by.id, 0], to: [m.id, i] });
      }
    });
  }

  // `patch` with a MIDI input module added. The first one is wired to everything that was taking the
  // keys by itself, so it sounds as it did and the cables show where the keys go.
  function withMidi(patch, module) {
    const first = !patch.modules.some((m) => m.type === 'midi');
    const modules = [...patch.modules, module], cables = patch.cables.slice();
    if (first) for (let n = 0; n < patch.modules.length; n++) wireKeys(modules, cables, module.id, n);
    return { ...patch, modules, cables };
  }

  // A synth patch as every one is shown: with its MIDI input at the far left.
  function keyed(patch) {
    if (patch.modules.some((m) => m.type === 'midi')) return patch;
    const move = patch.modules.some((m) => m.x < 224) ? 224 : 0;
    const moved = { ...patch, modules: patch.modules.map((m) => ({ ...m, x: m.x + move })) };
    return withMidi(moved, { id: 'midi', type: 'midi', x: 20, y: 20, params: {} });
  }

  const uses = (patch, type) => (patch?.modules || []).filter((m) => m.type === type);
  // Whether anything goes to the right of the output on its own.
  const stereo = (patch) => uses(patch, 'out').some((o) => (patch.cables || []).some((c) => c.to[0] === o.id && c.to[1] === 1));

  // How long (seconds) a note goes on after its key is let go.
  function tail(patch, bpm = 120) {
    const of = (m) => ({ ...defaults(m.type), ...m.params });
    let t = 0.01;
    for (const m of uses(patch, 'adsr')) t = Math.max(t, (of(m).r / 1000) * 1.8);
    for (const m of uses(patch, 'shape')) {
      const level = (patch.cables || []).some((c) => c.from[0] === m.id && c.to[1] === 1 && uses(patch, 'vca').some((v) => v.id === c.to[0]));
      if (level && of(m).mode === 0) t = Math.max(t, shapeMs(of(m), bpm) / 1000);
    }
    for (const type of ['fx_delayfx', 'fx_reverb', 'fx_resonator', 'fx_body']) if (uses(patch, type).length) t = Math.max(t, 4);
    const drawnMs = (points) => (Array.isArray(points) && points.length > 1 ? points[points.length - 1][0] || 0 : 0);
    for (const m of uses(patch, 'ad')) t = Math.max(t, (drawnMs(of(m).points) || of(m).a + of(m).d * 1.8) / 1000);
    for (const m of [...uses(patch, 'delay'), ...uses(patch, 'comb')]) {
      const p = of(m), round = m.type === 'comb' ? 0.01 : p.time / 1000;
      t = Math.max(t, Math.min(5, round * Math.ceil(Math.log(0.002) / Math.log(Math.min(0.98, Math.max(0.05, Math.abs(p.fb)))))));
    }
    return Math.min(8, t + Math.min(6, ringing(patch)));
  }

  // The patch runs several times faster than the track (`quality`: 1, 2 or 4), so what fast
  // modulation makes above hearing is filtered off instead of folding back down. This is the filter:
  // `taps * over` either side, flat to about 18 kHz.
  const overOf = (patch) => (patch.quality === 1 || patch.quality === 2 ? patch.quality : 4);
  const HALF = 16; // the filter's delay in the track's samples
  const filters = {};
  function filterFor(over) {
    if (filters[over]) return filters[over];
    const mid = HALF * over, h = new Float64Array(2 * mid + 1);
    const bessel = (v) => { let sum = 1, term = 1; for (let n = 1; n < 30; n++) { term *= (v / (2 * n)) ** 2; sum += term; } return sum; };
    let total = 0;
    for (let n = 0; n <= 2 * mid; n++) {
      const t = n - mid, cut = 0.92 / over;
      h[n] = (t ? Math.sin(Math.PI * cut * t) / (Math.PI * t) : cut) * bessel(7 * Math.sqrt(1 - (t / mid) ** 2));
      total += h[n];
    }
    for (let n = 0; n < h.length; n++) h[n] /= total;
    return (filters[over] = h);
  }
  // Takes the fast samples in one at a time and gives a track sample when asked.
  function lowerer(over) {
    if (over === 1) { const last = [0, 0]; return { push(l, r) { last[0] = l; last[1] = r; }, read: () => last }; }
    const h = filterFor(over), size = h.length, a = new Float64Array(size), b = new Float64Array(size), out = [0, 0];
    let w = 0;
    return {
      push(l, r) { a[w] = l; b[w] = r; w = w + 1 === size ? 0 : w + 1; },
      read() {
        let l = 0, r = 0;
        for (let n = 0, at = w; n < size; n++, at = at + 1 === size ? 0 : at + 1) { l += h[n] * a[at]; r += h[n] * b[at]; }
        out[0] = l;
        out[1] = r;
        return out;
      },
    };
  }

  // Notes that are sounding, so that a knob turned while they play carries on where they were.
  const sounding = new Map();

  // One note of the instrument: `at` and `held` in samples of the track, `c` what the notes share.
  function voice(patch, c, at, held, n) {
    if (!patch || !patch.modules || !patch.modules.length) return null;
    const end = held + Math.round(tail(patch, c.bpm) * c.sr);
    const declick = Math.round(0.004 * c.sr), over = overOf(patch);
    const lead = over === 1 ? 0 : HALF * over - (over - 1); // fast samples run ahead for the filter
    const velocity = n.velocity === undefined ? 1 : n.velocity, pitch = n.pitch + (n.fine || 0) / 100;
    const key = `${patch.id}:${n.pitch}:${n.start}:${c.sr}`;
    let done = 0, run = null, low = null, k = 0;
    // (What modulators know of this note: an envelope or a retriggered LFO follows it.)
    const note = { start: at, held, pitch, velocity };
    const bent = c.links && c.links.pitch;
    let bend = 0;
    const env = {
      sr: c.sr * over, over, bpm: c.bpm, seed: (n.pitch * 977 + Math.round(n.start * 96)) | 0,
      pitch: () => pitch + bend, gate: () => (k < held * over ? 1 : 0), velocity: () => velocity, left: () => 0, right: () => 0,
      macro: (w) => (patch.macros || [])[w] || 0,
      time: () => (at + k / over) / c.sr,
    };
    const turns = Object.values(c.links || {}).filter((l) => l.key.startsWith('knob:'));
    // (Every 64 samples; every sample where something in it moves at audio rate.)
    const every = over * ([...turns, ...(bent ? [bent] : [])].some((l) => dsp().fastLink(l)) ? 1 : 64);
    const fast = () => {
      if (turns.length && k % every === 0) env.knobs = Object.fromEntries(turns.map((l) => [l.key, dsp().linkValue(l, l.base, at + Math.floor(k / over), c.sr, note)]));
      if (bent && k % every === 0) bend = bent.parts.reduce((sum, p) => sum + dsp().partValue(p, at + Math.floor(k / over), c.sr, note), 0);
      const s = run(); low.push(s[0], s[1]); k++;
    };
    const start = (a) => {
      // (Each note held on the keyboard has a memory of its own: two of one pitch don't share.)
      const store = c.memory || sounding;
      const was = c.changed && store.get(key);
      const on = was && Math.abs(was.done - a) < c.sr / 2;
      // At another quality everything runs at another rate, so nothing is carried over.
      const states = on && was.over === over ? was.states : new Map();
      const carried = on && was.over === over;
      run = compile(patch, env, states);
      env.knobs = undefined;
      // The filter goes over too, with what was in it, so the sound has no step in it.
      low = carried ? was.low : lowerer(over);
      // A note taken over after a change, or joined a long way in, starts from where it is.
      done = on || (c.changed && a > 0) || a > 4 * c.sr ? a : 0;
      k = done * over + (carried ? lead : 0);
      if (!carried) for (let j = 0; j < lead; j++) fast();
      const kept = { states, done, low, over };
      store.delete(key);
      store.set(key, kept);
      if (store.size > 64) store.delete(store.keys().next().value);
      return kept;
    };
    let kept = null;
    return {
      at, from: at, to: Math.min(c.length, at + end),
      run(out, R, origin, a, b) {
        // The patch remembers what it has done, so a jump back means starting it again.
        if (!run || a < done) kept = start(a);
        for (; done < a; done++) for (let j = 0; j < over; j++) fast();
        for (let i = a, j = at + a - origin; i < b; i++, j++) {
          for (let f = 0; f < over; f++) fast();
          const s = low.read();
          const g = 0.3 * Math.min(1, i / 32, Math.max(0, (end - i) / declick));
          if (R) { out[j] += g * s[0]; R[j] += g * s[1]; } else out[j] += g * (s[0] + s[1]) * 0.5;
        }
        done = kept.done = b;
      },
    };
  }

  // The effect: blocks of the track's sound through one copy of the patch. p: { patch, m1..m4, mix }.
  // It is HALF samples late when it runs faster than the track, and the dry sound is held to match.
  function stream(sr) {
    let curvedNames = '';
    const states = new Map(), dry = [new Float32Array(HALF), new Float32Array(HALF)];
    let run = null, made = null, last = null, was = null, over = 4, low = null, w = 0, al = 0, ar = 0, bl = 0, br = 0, f = 0;
    let clock = 0; // samples into the song: counted, unless the player says
    const env = {
      sr: sr * 4, over: 4, bpm: 120, seed: 1,
      song: true, pitch: () => 60, gate: () => 1, velocity: () => 1,
      // (The input climbs from the sample before to this one.)
      left: () => al + ((bl - al) * (f + 1)) / over, right: () => ar + ((br - ar) * (f + 1)) / over,
      macro: (m) => (last ? last[`m${m + 1}`] || 0 : 0),
      time: () => (clock + f / over) / sr,
    };
    return {
      process(p, left, right, out) {
        last = p;
        env.bpm = p.bpm || 120;
        if (p.time !== undefined) clock = p.time * sr;
        let knobs, names = '';
        for (const name in p) if (name.startsWith('knob:')) { (knobs || (knobs = {}))[name] = p[name]; names += name; }
        // (A curve taken away: its knob goes back to where it is set.)
        if (names !== curvedNames) { curvedNames = names; made = was = null; }
        env.knobs = knobs;
        if (p.patch !== was) {
          was = p.patch;
          const text = JSON.stringify(p.patch, (key, v) => (key === 'data' ? v && v.length : v));
          if (text !== made) {
            const faster = overOf(p.patch || {});
            if (faster !== over || !low) { over = env.over = faster; env.sr = sr * over; states.clear(); low = lowerer(over); }
            made = text;
            run = compile(p.patch, env, states);
          }
        }
        const size = left.length, res = out || [new Float32Array(size), new Float32Array(size)], mix = p.mix === undefined ? 1 : p.mix;
        for (let n = 0; n < size; n++) {
          if (n) clock++;
          al = bl; ar = br;
          bl = left[n]; br = right[n];
          for (f = 0; f < over; f++) { const s = run(); low.push(s[0], s[1]); }
          const s = low.read();
          let dl = bl, dr = br;
          if (over > 1) { dl = dry[0][w]; dr = dry[1][w]; dry[0][w] = bl; dry[1][w] = br; w = w + 1 === HALF ? 0 : w + 1; }
          res[0][n] = dl * (1 - mix) + s[0] * mix;
          res[1][n] = dr * (1 - mix) + s[1] * mix;
        }
        clock++;
        return res;
      },
    };
  }

  // ----------------------------------------------------------------- patches

  // Written as [type, column, row, params] and [from, output, to, input] by place in the list.
  // (Modules in a column are stacked in row order, by about how tall each is drawn.)
  // (Those with a picture of what they make are that much taller.)
  const DRAWN = { shape: 190, fx_graph: 180, resbank: 180, ...Object.fromEntries(['osc', 'swarm', 'union', 'reader', 'bend', 'shaper', 'lfo', 'adsr', 'ad'].map((t) => [t, 54])), wavetable: 150, multi: 84, grains: 110, sampler: 80, seq: 130, pitchseq: 130, triggers: 80 }, WIDTH = { wavetable: 320, shape: 340, fx_graph: 340, resbank: 340, seq: 340, pitchseq: 340, triggers: 340, grains: 340 };
  const STEP = /^s\d+$/; // (a sequencer's steps are bars, not knobs)
  const tall = (type) => {
    const { inputs, outputs } = MODULES[type];
    const params = DRAWN[type] ? MODULES[type].params.filter((c) => !STEP.test(c.key)) : MODULES[type].params;
    const lists = params.filter((c) => c.names && !c.tracks && !c.targets && c.names.length <= 12); // rows of buttons
    return 40 + 19 * Math.max(inputs.length, outputs.length) + 56 * Math.ceil((params.length - lists.length) / 2) + lists.reduce((all, c) => all + 16 + 18 * Math.ceil(c.names.length / 2.4), 0) + (DRAWN[type] || 0);
  };
  function build(modules, cables) {
    const place = [], foot = {};
    modules.map((m, n) => n).sort((a, b) => modules[a][1] - modules[b][1] || modules[a][2] - modules[b][2]).forEach((n) => {
      const [type, col] = modules[n];
      place[n] = foot[col] || 20;
      foot[col] = place[n] + tall(type) + 16;
    });
    const across = [];
    for (const [type, col] of modules) across[col] = Math.max(across[col] || 0, (WIDTH[type] || 184) + 40);
    const left = (col) => Array.from({ length: col }, (_, n) => across[n] || 224).reduce((a, b) => a + b, 20);
    return {
      modules: modules.map(([type, col, , params], n) => ({ id: `m${n + 1}`, type, x: left(col), y: place[n], params: { ...defaults(type), ...params } })),
      cables: cables.map(([a, ao, b, bi]) => ({ from: [`m${a + 1}`, ao], to: [`m${b + 1}`, bi] })),
      macros: [0, 0, 0, 0],
      quality: 1,
      id: Math.random().toString(36).slice(2, 10),
    };
  }

  // Six sine operators, wired into one another by phase (FM). Each is an oscillator and its own
  // envelope; each route is an amplifier whose level is the depth, in cycles of the phase moved (an
  // operator routed to itself is feedback, heard a sample later). `ops`: [ratio to the note, attack,
  // decay, sustain, release]; `routes`: [from, to, depth, velocity moves it]; `carriers`: [op, level];
  // operators are counted from 1.
  function sixOperators({ ops, routes, carriers, filter, gain = 1 }) {
    // Columns: an operator to the left of what it modulates.
    const far = ops.map(() => 0);
    for (let pass = 0; pass < ops.length; pass++) for (const [a, b] of routes) if (a !== b) far[a - 1] = Math.max(far[a - 1], far[b - 1] + 1);
    const deepest = Math.max(...far), modules = [], cables = [];
    const add = (type, col, row, params) => modules.push([type, col, row, params]) - 1;
    const osc = [], env = [];
    ops.forEach(([ratio, a, d, s, r], n) => {
      const semis = 12 * Math.log2(ratio), semi = Math.round(semis), col = (deepest - far[n]) * 3;
      osc[n] = add('osc', col, n, { wave: 0, semi, fine: (semis - semi) * 100, fm: 1 });
      env[n] = add('adsr', col + 1, n, { a, d, s, r });
      cables.push([osc[n], 0, env[n], 1]);
    });
    const velocity = routes.some((route) => route[3]) ? add('note', 0, 99) : -1;
    for (const [a, b, depth, touch] of routes) {
      const amp = add('vca', (deepest - far[a - 1]) * 3 + 2, a, { level: depth, amount: 1 });
      cables.push([env[a - 1], 1, amp, 0], [amp, 0, osc[b - 1], 1]);
      if (touch) cables.push([velocity, 2, amp, 1]);
    }
    let col = (deepest + 1) * 3;
    const mix = add('mixer', col, 0, Object.fromEntries(carriers.map(([, level], n) => [`l${n + 1}`, level])));
    carriers.forEach(([op], n) => cables.push([env[op - 1], 1, mix, n]));
    let last = mix;
    if (filter) {
      const { by, ...params } = filter;
      last = add('filter', ++col, 0, params);
      cables.push([mix, 0, last, 0], [env[by - 1], 0, last, 1]);
    }
    const end = add('out', col + 1, 0, { gain });
    cables.push([last, 0, end, 0]);
    return build(modules, cables);
  }

  const PRESETS = {
    synth: {
      // Grains (see the Grains module): each over its own built-in sound, so they play as they are.
      'Grains: slow vowel cloud': () => build([['grains', 0, 0, { source: 2, position: 0.25, scan: 0.08, spray: 0.08, density: 35, length: 260, width: 1, level: 0.8 }], ['lfo', 0, 4, { rate: 0.13 }],
        ['adsr', 1, 0, { a: 500, d: 900, s: 0.85, r: 1600 }], ['adsr', 1, 2, { a: 500, d: 900, s: 0.85, r: 1600 }], ['out', 2, 0]],
        [[1, 0, 0, 1], [0, 0, 2, 1], [0, 1, 3, 1], [2, 1, 4, 0], [3, 1, 4, 1]]),
      'Grains: glass rain': () => build([['grains', 0, 0, { source: 3, position: 0.1, spray: 0.9, density: 14, jitter: 1, length: 90, shape: 2, semi: 12, width: 1, level: 1 }],
        ['adsr', 1, 0, { a: 5, d: 500, s: 0.9, r: 900 }], ['adsr', 1, 2, { a: 5, d: 500, s: 0.9, r: 900 }], ['out', 2, 0]],
        [[0, 0, 1, 1], [0, 1, 2, 1], [1, 1, 3, 0], [2, 1, 3, 1]]),
      'Grains: backwards swells': () => build([['grains', 0, 0, { source: 4, position: 0.6, spray: 0.25, density: 6, jitter: 0.4, length: 700, shape: 3, direction: 1, semi: -12, scatter: 0.08, width: 0.9 }],
        ['adsr', 1, 0, { a: 200, d: 900, s: 0.8, r: 1200 }], ['adsr', 1, 2, { a: 200, d: 900, s: 0.8, r: 1200 }], ['out', 2, 0]],
        [[0, 0, 1, 1], [0, 1, 2, 1], [1, 1, 3, 0], [2, 1, 3, 1]]),
      'Grains: buzzing pulse': () => build([['grains', 0, 0, { source: 1, position: 0.5, spray: 0, density: 110, jitter: 0, length: 14, shape: 1, width: 0.15 }], ['lfo', 0, 4, { rate: 0.4, shape: 1 }], ['filter', 1, 0, { cutoff: 2600, res: 0.45, amount: 2 }],
        ['adsr', 2, 0, { a: 3, d: 400, s: 0.6, r: 150 }], ['out', 3, 0]],
        [[1, 0, 0, 1], [0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 1], [3, 1, 4, 0]]),
      'Grains: your sample, scrubbed': () => build([['grains', 0, 0, { source: 0, position: 0.2, scan: 0.35, spray: 0.02, density: 45, jitter: 0.1, length: 110, width: 0.5, level: 0.55 }],
        ['adsr', 1, 0, { a: 20, d: 500, s: 0.8, r: 400 }], ['adsr', 1, 2, { a: 20, d: 500, s: 0.8, r: 400 }], ['out', 2, 0]],
        [[0, 0, 1, 1], [0, 1, 2, 1], [1, 1, 3, 0], [2, 1, 3, 1]]),
      'Grains: saws broken up (live input)': () => build([['osc', 0, 0, { wave: 2, semi: -12 }], ['osc', 0, 2, { wave: 2, semi: -12, fine: 11 }], ['grains', 1, 0, { source: 5, position: 0.85, spray: 0.35, density: 30, length: 130, scatter: 0.1, buffer: 1.5, track: 0, width: 1, level: 0.45 }],
        ['adsr', 2, 0, { a: 30, d: 600, s: 0.8, r: 700 }], ['adsr', 2, 2, { a: 30, d: 600, s: 0.8, r: 700 }], ['out', 3, 0]],
        [[0, 0, 2, 3], [1, 0, 2, 3], [2, 0, 3, 1], [2, 1, 4, 1], [3, 1, 5, 0], [4, 1, 5, 1]]),
      'Six-operator FM: electric piano': () => sixOperators({
        ops: [[1, 1, 3200, 0, 220], [1.001, 1, 1500, 0.1, 220], [1.003, 1, 2600, 0, 220], [13, 0.5, 90, 0, 80], [0.998, 2, 3600, 0, 260], [1, 1, 900, 0.15, 220]],
        routes: [[2, 1, 0.2, true], [4, 3, 0.11, true], [6, 5, 0.14, true], [6, 6, 0.07]],
        carriers: [[1, 0.5], [3, 0.3], [5, 0.35]] }),
      'Six-operator FM: glass bell': () => sixOperators({
        ops: [[1, 1, 5000, 0, 2500], [3.53, 1, 3000, 0, 2000], [2.01, 1, 3500, 0, 1800], [5.19, 1, 900, 0, 900], [0.5, 4, 5000, 0, 2500], [7.07, 1, 500, 0, 500]],
        routes: [[2, 1, 0.28], [4, 3, 0.2], [6, 5, 0.16], [6, 6, 0.06]],
        carriers: [[1, 0.45], [3, 0.25], [5, 0.3]] }),
      'Six-operator FM: growl bass': () => sixOperators({
        ops: [[0.5, 1, 900, 0.7, 90], [0.5, 1, 420, 0.35, 90], [1.5, 1, 220, 0.2, 90], [1, 1, 160, 0.25, 90], [0.5, 1, 700, 0.8, 90], [2, 1, 70, 0, 60]],
        routes: [[2, 1, 0.3, true], [3, 2, 0.16], [4, 3, 0.2], [4, 4, 0.12], [6, 5, 0.1]],
        carriers: [[1, 0.6], [5, 0.4]], filter: { mode: 0, cutoff: 500, res: 0.25, amount: 3, by: 2 } }),
      'Simple saw': () => build([['osc', 0, 0], ['adsr', 1, 0], ['out', 2, 0]], [[0, 0, 1, 1], [1, 1, 2, 0]]),
      'Plucked filter': () => build([['osc', 0, 0, { wave: 2 }], ['osc', 0, 2, { wave: 3, semi: -12 }], ['mixer', 1, 1], ['ad', 1, 3, { d: 260 }],
        ['ladder', 2, 1, { cutoff: 300, res: 0.45, amount: 4.5 }], ['adsr', 3, 1, { a: 2, d: 500, s: 0.3 }], ['out', 4, 1]],
      [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 4, 0], [3, 0, 4, 1], [4, 0, 5, 1], [5, 1, 6, 0]]),
      'FM bell': () => build([['osc', 0, 0, { wave: 0, semi: 19 }], ['ad', 0, 2, { d: 900 }], ['vca', 1, 0, { level: 0.6 }], ['osc', 2, 0, { wave: 0, fm: 0.5 }],
        ['adsr', 3, 0, { a: 1, d: 2500, s: 0, r: 900 }], ['out', 4, 0]], [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 1], [3, 0, 4, 1], [4, 1, 5, 0]]),
      'Wide swarm pad': () => build([['swarm', 0, 0, { spread: 0.45 }], ['lfo', 0, 2, { rate: 0.25 }], ['filter', 1, 0, { cutoff: 1800, amount: 1.5 }], ['filter', 1, 2, { cutoff: 1800, amount: 1.5 }],
        ['adsr', 2, 0, { a: 600, d: 800, s: 0.8, r: 1200 }], ['adsr', 2, 2, { a: 600, d: 800, s: 0.8, r: 1200 }], ['out', 3, 1]],
      [[0, 0, 2, 0], [0, 1, 3, 0], [1, 0, 2, 1], [1, 0, 3, 1], [2, 0, 4, 1], [3, 0, 5, 1], [4, 1, 6, 0], [5, 1, 6, 1]]),
      'Step bass (hold a note)': () => build([['clock', 0, 0, { per: 5 }], ['seq', 1, 0], ['scale', 2, 0, { mul: 1 }], ['quantize', 3, 0, { scale: 3 }], ['osc', 4, 0, { semi: -24, wave: 2 }],
        ['ad', 2, 2, { d: 110 }], ['ladder', 5, 0, { cutoff: 180, res: 0.6, amount: 4, drive: 2 }], ['out', 6, 0], ['vca', 5, 2]],
      [[0, 0, 1, 0], [1, 0, 2, 0], [2, 0, 3, 0], [3, 0, 4, 0], [1, 1, 5, 0], [4, 0, 6, 0], [5, 0, 6, 1], [6, 0, 8, 0], [5, 0, 8, 1], [8, 0, 7, 0]]),
      'Struck string': () => build([['noise', 0, 0], ['ad', 1, 0, { a: 0.2, d: 8 }], ['comb', 2, 0, { fb: 0.985, damp: 0.35 }], ['out', 3, 0, { gain: 0.6 }]], [[0, 0, 1, 1], [1, 1, 2, 0], [2, 0, 3, 0]]),
      'Warped wavetable lead': () => build([['wavetable', 0, 0, { table: 10, position: 0.2, unison: 7, spreadMode: 1, detune: 0.35, warp1: 1, w1: 0.25, warp2: 14, w2: 0.15 }], ['lfo', 1, 2, { rate: 0.2 }], ['adsr', 1, 0, { a: 8, d: 500, s: 0.7, r: 350 }], ['out', 2, 0]],
        [[0, 0, 2, 0], [0, 1, 2, 1], [1, 0, 0, 1], [2, 1, 3, 0]]),
      'Unison wavetable lead': () => build([['wavetable', 0, 0, { table: 0, position: 0.55, unison: 7, detune: 0.3, amount: 0.4 }], ['lfo', 0, 4, { rate: 0.3 }], ['adsr', 1, 0, { a: 10, d: 400, s: 0.7, r: 400 }], ['adsr', 1, 2, { a: 10, d: 400, s: 0.7, r: 400 }], ['out', 2, 1]],
        [[1, 0, 0, 1], [0, 0, 2, 1], [0, 1, 3, 1], [2, 1, 4, 0], [3, 1, 4, 1]]),
      'Analog bass': () => build([['union', 0, 0, { semi: -12, drift: 0.35 }], ['ad', 0, 3, { d: 220 }], ['ladder', 1, 0, { cutoff: 220, res: 0.35, amount: 3.5, drive: 2 }], ['adsr', 2, 0, { a: 1, d: 300, s: 0.6, r: 120 }], ['out', 3, 0]],
        [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 1], [3, 1, 4, 0]]),
      'Electric piano (FM)': () => build([['osc', 0, 0, { wave: 0, semi: 0 }], ['ad', 0, 2, { d: 700 }], ['vca', 1, 0, { level: 0.35 }], ['osc', 2, 0, { wave: 0, fm: 0.5 }], ['adsr', 3, 0, { a: 1, d: 1800, s: 0.15, r: 300 }], ['out', 4, 0]],
        [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 1], [3, 0, 4, 1], [4, 1, 5, 0]]),
      'FM into wavetable pitch': () => build([['osc', 0, 0, { wave: 0, semi: 7 }], ['osc', 1, 0, { wave: 0, fm: 0.6 }], ['wavetable', 2, 0, { table: 2, position: 0.4, depth: 5 }], ['adsr', 3, 0, { a: 5, d: 500, s: 0.6, r: 500 }], ['out', 4, 0]],
        [[0, 0, 1, 1], [1, 0, 2, 0], [2, 0, 3, 1], [3, 1, 4, 0]]),
      'Sample with slow sweep': () => build([['sampler', 0, 0], ['lfo', 0, 3, { rate: 3, shape: 0 }], ['filter', 1, 0, { cutoff: 2500, amount: 2, res: 0.5 }], ['adsr', 2, 0, { a: 3, d: 900, s: 0.5, r: 500 }], ['out', 3, 0]],
        [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 1], [3, 1, 4, 0]]),
      'Drum: kick (C3)': () => build([['ad', 0, 0, { a: 0.2, d: 60 }], ['osc', 1, 0, { wave: 0, track: 0, semi: -33, depth: 36 }], ['ad', 1, 2, { a: 0.5, d: 420 }], ['shaper', 2, 0, { drive: 1.4 }], ['out', 3, 0, { gain: 1.4 }]],
        [[0, 0, 1, 0], [1, 0, 2, 1], [2, 1, 3, 0], [3, 0, 4, 0]]),
      'Drum: snare': () => build([['noise', 0, 0], ['filter', 1, 0, { mode: 1, cutoff: 1800 }], ['ad', 1, 2, { d: 160 }], ['osc', 0, 3, { wave: 1, track: 0, semi: -7 }], ['ad', 1, 4, { d: 90 }], ['mixer', 2, 1], ['out', 3, 1]],
        [[0, 0, 1, 0], [1, 0, 2, 1], [3, 0, 4, 1], [2, 1, 5, 0], [4, 1, 5, 1], [5, 0, 6, 0]]),
      'Drum: hi-hat': () => build([['noise', 0, 0], ['filter', 1, 0, { mode: 1, cutoff: 8000, res: 0.4 }], ['ad', 2, 0, { a: 0.2, d: 55 }], ['out', 3, 0]], [[0, 0, 1, 0], [1, 0, 2, 1], [2, 1, 3, 0]]),
      'Self-playing percussion (hold a note)': () => build([['clock', 0, 1, { per: 5 }], ['euclid', 1, 0, { hits: 5, steps: 16 }], ['triggers', 1, 2, { s1: 0, s3: 1, s4: 0, s7: 1 }], ['chance', 2, 2, { chance: 0.6 }],
        ['ad', 2, 0, { d: 180 }], ['osc', 3, 0, { wave: 0, track: 0, semi: -26, depth: 0 }], ['noise', 2, 4], ['ad', 3, 2, { d: 45 }], ['filter', 4, 2, { mode: 2, cutoff: 6000 }], ['mixer', 5, 1], ['out', 6, 1], ['ad', 4, 0, { d: 200 }]],
      [[0, 0, 1, 0], [0, 0, 2, 0], [2, 0, 3, 0], [1, 0, 11, 0], [5, 0, 11, 1], [3, 0, 7, 0], [6, 0, 7, 1], [7, 1, 8, 0], [11, 1, 9, 0], [8, 0, 9, 1], [9, 0, 10, 0]]),
      'West coast drift (hold a note)': () => build([['slope', 0, 0, { rise: 900, fall: 1700 }], ['slope', 0, 2, { rise: 130, fall: 420 }], ['random', 1, 2], ['quantize', 2, 2, { scale: 3 }], ['osc', 3, 0, { wave: 1, depth: 12 }],
        ['shaper', 4, 0, { mode: 2, drive: 1, amount: 3 }], ['vca', 5, 0], ['delay', 6, 0, { time: 330, fb: 0.5 }], ['out', 7, 0]],
      [[1, 1, 2, 1], [0, 0, 2, 0], [2, 0, 3, 0], [3, 0, 4, 0], [4, 0, 5, 0], [0, 0, 5, 1], [5, 0, 6, 0], [1, 0, 6, 1], [6, 0, 7, 0], [7, 0, 8, 0]]),
      'Modal bells': () => build([['noise', 0, 0], ['ad', 1, 0, { a: 0.2, d: 4 }], ['resonator', 2, 0, { body: 2, decay: 3 }], ['out', 3, 0, { gain: 0.35 }]], [[0, 0, 1, 1], [1, 1, 2, 0], [2, 0, 3, 0]]),
      'Arpeggiator (hold a note)': () => build([['clock', 0, 0, { per: 5 }], ['arp', 1, 0, { chord: 3, order: 2 }], ['slew', 2, 0, { time: 8 }], ['wavetable', 3, 0, { table: 3, position: 0.4, track: 0, depth: 12 }], ['ad', 3, 4, { d: 160 }], ['vca', 4, 0], ['delay', 5, 0, { time: 250, fb: 0.4 }], ['out', 6, 0]],
        [[0, 0, 1, 0], [1, 0, 2, 0], [2, 0, 3, 0], [1, 1, 4, 0], [3, 0, 5, 0], [4, 0, 5, 1], [5, 0, 6, 0], [6, 0, 7, 0]]),
      'Talking bass (multi filter)': () => build([['union', 0, 0, { semi: -24 }], ['lfo', 0, 4, { rate: 2.5, shape: 1 }], ['multi', 1, 0, { type: 30, cutoff: 1000, res: 0.6, vary: 0.4, varIn: 0.5 }], ['adsr', 2, 0, { a: 3, d: 400, s: 0.8, r: 150 }], ['out', 3, 0, { gain: 1.3 }]],
        [[0, 0, 2, 0], [1, 0, 2, 3], [2, 0, 3, 1], [3, 1, 4, 0]]),
      'Life: glider chimes (hold a note)': () => ({ ...build([['life', 0, 0, { seed: 0, rate: 8 }], ['delay', 1, 0, { time: 330, fb: 0.4 }], ['delay', 1, 2, { time: 250, fb: 0.4 }], ['adsr', 2, 0, { a: 20, s: 1, r: 800 }], ['adsr', 2, 2, { a: 20, s: 1, r: 800 }], ['out', 3, 1, { gain: 1.3 }]],
        [[0, 0, 1, 0], [0, 1, 2, 0], [1, 0, 3, 1], [2, 0, 4, 1], [3, 1, 5, 0], [4, 1, 5, 1]]), quality: 2 }),
      'Life: acorn drone (hold a note)': () => ({ ...build([['life', 0, 0, { seed: 2, rate: 12, semi: -12 }], ['ladder', 1, 0, { cutoff: 250, res: 0.5, amount: 4 }], ['slew', 1, 3, { time: 120 }], ['adsr', 2, 0, { a: 300, s: 1, r: 900 }], ['out', 3, 0]],
        [[0, 2, 1, 0], [0, 5, 2, 0], [2, 0, 1, 1], [1, 0, 3, 1], [3, 1, 4, 0]]), quality: 2 }),
      'Life: births play a string (hold a note)': () => ({ ...build([['life', 0, 0, { seed: 1, rate: 7 }], ['noise', 0, 4], ['ad', 1, 0, { a: 0.2, d: 6 }], ['slew', 1, 3, { time: 0.5 }], ['comb', 2, 0, { fb: 0.97, damp: 0.4 }], ['out', 3, 0, { gain: 0.6 }]],
        [[0, 3, 2, 0], [1, 0, 2, 1], [0, 4, 3, 0], [2, 1, 4, 0], [3, 0, 4, 1], [4, 0, 5, 0]]), quality: 2 }),
      // The slice sequencer made of the grid's own parts. A looping square shape is the clock; one
      // row of steps says where each slice starts and another how long it lasts (the clock runs 2 to
      // the power of twice the step faster: 0 is 500 ms, 0.5 is 250, 1 is 125). "Plus" on Scale and
      // offset shifts every start together.
      'Slice sampler (hold a note)': () => {
        const long = { steps: 6, s1: 0.5, s2: 1, s3: 0.21, s4: 1, s5: 1, s6: 0.5 };
        const from = { steps: 6, s1: 0.05, s2: 0.55, s3: 0.3, s4: 0.175, s5: 0.675, s6: 0.8 };
        const timed = { timing: 0, time: 500, amount: 2 };
        const made = build([['shape', 1, 0, { ...timed, mode: 1, points: [[0, 1, 0], [0.5, 1, 0], [0.5, 0, 0], [1, 0, 0]] }], ['seq', 0, 0, long],
          ['seq', 2, 0, from], ['scale', 2, 1], ['sampler', 3, 0, { track: 0, amount: 1 }], ['shape', 3, 1, { ...timed, mode: 0, points: [[0, 0, 0], [0.01, 1, 0], [0.6, 0.8, 0], [1, 0, -0.5]] }],
          ['vca', 4, 0], ['out', 4, 1, { gain: 1.4 }]],
        [[0, 0, 1, 0], [1, 0, 0, 1], [0, 0, 2, 0], [2, 0, 3, 0], [0, 0, 4, 1], [3, 0, 4, 2], [0, 0, 5, 0], [1, 0, 5, 1], [4, 0, 6, 0], [5, 0, 6, 1], [6, 0, 7, 0]]);
        const demo = typeof Demo !== 'undefined' ? Demo.drums(48000, 2) : null;
        return demo ? { ...made, sample: { data: demo, sr: 48000, name: 'Demo drums', demo: true } } : made;
      },
      'Drawn gate (hold a note)': () => build([['swarm', 0, 0, { spread: 0.4 }], ['shape', 1, 0, { mode: 1, timing: 1, beats: 9, points: [[0, 1, 0], [0.11, 0, 0], [0.125, 0, 0], [0.126, 1, 0], [0.18, 0, 0], [0.25, 0, 0], [0.251, 1, 0], [0.45, 0, 0.5], [0.5, 0, 0], [0.501, 1, 0], [0.56, 0, 0], [0.625, 0, 0], [0.626, 1, 0], [0.74, 0, 0], [0.75, 0, 0], [0.751, 1, 0], [1, 0, -0.5]] }],
        ['vca', 2, 0], ['vca', 2, 2], ['out', 3, 0]],
      [[1, 0, 2, 1], [1, 0, 3, 1], [0, 0, 2, 0], [0, 1, 3, 0], [2, 0, 4, 0], [3, 0, 4, 1]]),
      'Phase bend lead': () => build([['phasor', 0, 0], ['lfo', 0, 2, { rate: 0.6 }], ['bend', 1, 0, { bend: 0.3, amount: 0.6 }], ['reader', 2, 0], ['adsr', 3, 0], ['chorus', 4, 0], ['out', 5, 0]],
        [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 0], [3, 0, 4, 1], [4, 1, 5, 0], [5, 0, 6, 0], [5, 1, 6, 1]]),
    },
    effect: {
      'Straight through': () => build([['audioin', 0, 0], ['out', 2, 0]], [[0, 0, 1, 0], [0, 1, 1, 1]]),
      'Grains: cloud over the sound': () => build([['audioin', 0, 0], ['grains', 1, 0, { source: 5, position: 0.8, spray: 0.4, density: 28, length: 200, track: 0, width: 1, buffer: 3 }], ['out', 2, 0]],
        [[0, 0, 1, 3], [1, 0, 2, 0], [1, 1, 2, 1], [0, 0, 2, 0], [0, 1, 2, 1]]),
      'Grains: octave-up shimmer': () => build([['audioin', 0, 0], ['grains', 1, 0, { source: 5, position: 0.7, spray: 0.15, density: 40, length: 140, semi: 12, track: 0, width: 1, level: 0.6, buffer: 1.5 }], ['fx_reverb', 2, 0], ['out', 3, 0]],
        [[0, 0, 1, 3], [1, 0, 2, 0], [1, 1, 2, 1], [2, 0, 3, 0], [2, 1, 3, 1], [0, 0, 3, 0], [0, 1, 3, 1]]),
      // The input is taken for a second, then held and played over for the next.
      'Grains: catch and hold': () => build([['audioin', 0, 0], ['lfo', 0, 2, { shape: 4, rate: 0.5 }], ['scale', 0, 4, { mul: -1 }], ['grains', 1, 0, { source: 5, position: 0.6, spray: 0.12, scan: 0, density: 24, length: 180, track: 0, width: 0.8, buffer: 1 }], ['out', 2, 0]],
        [[0, 0, 3, 3], [1, 0, 2, 0], [2, 0, 3, 4], [3, 0, 4, 0], [3, 1, 4, 1]]),
      // Each echo goes through the filter once more than the one before.
      'Feedback loop: darkening echoes': () => build([['audioin', 0, 0], ['loop', 1, 0, { times: 3, delay: 220, level: -4 }], ['filter', 2, 0, { mode: 0, cutoff: 1400, res: 0.35 }], ['out', 3, 0]],
        [[0, 0, 1, 0], [1, 1, 2, 0], [2, 0, 1, 1], [1, 0, 3, 0]]),
      'Envelope filter': () => build([['audioin', 0, 0], ['follower', 1, 2, { gain: 3 }], ['ladder', 2, 0, { cutoff: 200, res: 0.5, amount: 5 }], ['out', 3, 0]],
        [[0, 0, 1, 0], [0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 0]]),
      'Ring wobble': () => build([['audioin', 0, 0], ['osc', 0, 2, { wave: 0, track: 0, semi: -24 }], ['lfo', 0, 4, { rate: 0.4 }], ['math', 1, 1], ['out', 2, 1]],
        [[2, 0, 1, 0], [0, 0, 3, 0], [1, 0, 3, 1], [3, 0, 4, 0]]),
      'App effects in a row': () => build([['audioin', 0, 0], ['lfo', 0, 2, { rate: 0.2 }], ['fx_graph', 1, 0, { bands: [{ type: 'comb', freq: 500, gain: 9, q: 2, slope: 12 }], sweep: 1.5 }], ['fx_flanger', 2, 0], ['fx_delayfx', 3, 0], ['fx_reverb', 4, 0, { blend: 25 }], ['out', 5, 0]],
        [[0, 0, 2, 0], [0, 1, 2, 1], [1, 0, 2, 2], [2, 0, 3, 0], [2, 1, 3, 1], [3, 0, 4, 0], [3, 1, 4, 1], [4, 0, 5, 0], [4, 1, 5, 1], [5, 0, 6, 0], [5, 1, 6, 1]]),
      'Drawn tempo gate': () => build([['audioin', 0, 0], ['shape', 1, 0, { mode: 1, timing: 1, beats: 7, points: [[0, 1, 0], [0.45, 1, 0], [0.5, 0, 0], [0.75, 0, 0], [0.751, 1, 0], [1, 0, 0.4]] }], ['vca', 2, 0], ['vca', 2, 2], ['out', 3, 0]],
        [[0, 0, 2, 0], [0, 1, 3, 0], [1, 0, 2, 1], [1, 0, 3, 1], [2, 0, 4, 0], [3, 0, 4, 1]]),
      'Stutter gate': () => build([['audioin', 0, 0], ['clock', 0, 2, { per: 5 }], ['seq', 1, 2, { s1: 1, s2: 0, s3: 1, s4: 1, s5: 0, s6: 1, s7: 0, s8: 1 }], ['math', 2, 2], ['slew', 3, 2, { time: 2 }],
        ['vca', 4, 0], ['delay', 5, 0, { time: 180, mix: 0.25 }], ['out', 6, 0]], [[1, 0, 2, 0], [2, 0, 3, 0], [2, 1, 3, 1], [3, 0, 4, 0], [0, 0, 5, 0], [4, 0, 5, 1], [5, 0, 6, 0], [6, 0, 7, 0]]),
      'Sweeping phaser (multi filter)': () => build([['audioin', 0, 0], ['lfo', 0, 2, { rate: 0.3 }], ['multi', 1, 0, { type: 28, cutoff: 900, res: 0.6, amount: 2.5 }], ['out', 2, 0]], [[0, 0, 2, 0], [1, 0, 2, 1], [2, 0, 3, 0]]),
      'Lo-fi space': () => build([['audioin', 0, 0], ['crush', 1, 0, { bits: 9, rate: 9000 }], ['chorus', 2, 0], ['out', 3, 0]], [[0, 0, 1, 0], [1, 0, 2, 0], [2, 0, 3, 0], [2, 1, 3, 1]]),
    },
  };

  // (The examples as they were drawn are kept for the tests.)
  const BARE = { ...PRESETS.synth };
  for (const [name, make] of Object.entries(BARE)) PRESETS.synth[name] = () => keyed(make());

  // The step sequencers can run from a clock of their own instead of one cabled in: a note value at
  // the song's tempo, or so many steps a second.
  // The value sequencers send a trigger of their own at each step that has it switched on, and their
  // steps can be spread over any range.
  const TRIG_MS = 5;
  for (const type of ['seq', 'pitchseq']) {
    const def = MODULES[type], make = def.make, at = def.outputs.length;
    def.outputs = [...def.outputs, 'trig'];
    def.params = [...def.params, ...(type === 'seq' ? [k('from', 'Lowest', -10, 10, 0), k('to', 'Highest', -10, 10, 1)] : [k('range', 'Range', 1, 48, 12, show(' st'))]),
      ...Array.from({ length: 16 }, (_, n) => list(`t${n + 1}`, `Trigger ${n + 1}`, ['–', '●'], 1))];
    def.make = (x, state) => {
      const tick = make(x, state);
      let was = state.n, left = 0;
      return (i, out) => {
        tick(i, out);
        const p = x.p;
        if (type === 'seq') out[0] = p.from + out[0] * (p.to - p.from);
        else if (p.range !== 12) out[0] = Math.round((out[0] * 12 * p.range) / 12) / 12;
        if (state.n !== was) { was = state.n; left = p[`t${state.n + 1}`] ? Math.ceil((TRIG_MS / 1000) * x.sr) : 0; }
        out[at] = left > 0 ? 1 : 0;
        if (left > 0) left--;
      };
    };
  }

  const SIXTEENTH = BEATS.findIndex((b) => b[0] === '1/16');
  for (const type of ['seq', 'pitchseq', 'triggers']) {
    const def = MODULES[type], make = def.make;
    def.params = [list('own', 'Clock', ['Cable', 'Own']), list('sync', 'Speed in', ['Hz', 'BPM'], 1),
      list('beats', 'Every', BEATS.map((b) => b[0]), SIXTEENTH), k('rate', 'Rate', 0.1, 200, 8, show(' Hz', 1), true), ...def.params];
    def.make = (x, state) => {
      const tick = make(x, state);
      state.phase = state.phase || 0;
      let reset = 0;
      return (i, out) => {
        if (!x.p.own) return tick(i, out);
        const now = i(1);
        if (now > 0.5 && !(reset > 0.5)) { state.phase = 0; state.was = 0; }
        reset = now;
        const gate = state.phase < 0.5 ? 1 : 0;
        state.phase = frac(state.phase + ((x.p.sync ? x.bpm / 60 / BEATS[x.p.beats][1] : x.p.rate) / x.sr) * x.fm);
        return tick((n) => (n === 0 ? gate : i(n)), out);
      };
    };
  }

  // Front-panel controls, like the face of a synth: no sockets, nothing cabled. Knobs elsewhere are
  // put on them (patch.assign: { from: module, axis, to: [module, knob], lo, hi, inv }, lo and hi
  // being places on the knob's travel).
  MODULES.macroknob = { name: 'Macro knob', group: 'In / out', inputs: [], outputs: [], params: [k('value', 'Value', 0, 1, 0)], make: () => () => {} };
  // The XY pad, and its physics: up to four dots in the box that fall, bounce off the walls and each
  // other, and are pushed by whatever is cabled in. It is worked out in the sound engine every
  // PAD_BLOCK samples (straight lines between), from the start of the note, so knobs on the dots move
  // exactly as they are heard; the pad on screen runs the same working.
  const PAD_DOTS = 4, PAD_BLOCK = 32;
  function padWorld(seed = 1) {
    let n = (seed * 2654435761) >>> 0 || 1;
    const random = () => { n ^= n << 13; n >>>= 0; n ^= n >>> 17; n ^= n << 5; n >>>= 0; return n / 4294967296; };
    return { balls: [], level: 0, random, x: null, y: null };
  }
  const radius = (p, i) => Math.max(0.01, Math.min(0.3, p.size * ((p.sizes && p.sizes[i]) || 1)));
  // A dot's place as the knobs on it see it: 0..1 over all it can reach.
  const reachOf = (v, r) => Math.max(0, Math.min(1, (v - r) / (1 - 2 * r)));
  function padStep(world, p, dt, kick = 0, pushX = 0, pushY = 0) {
    const count = Math.max(1, Math.min(PAD_DOTS, Math.round(p.dots))), balls = world.balls, { random } = world;
    while (balls.length < count) {
      const i = balls.length, r = radius(p, i), a = random() * 2 * Math.PI;
      const x = i ? 0.15 + 0.7 * random() : r + p.x * (1 - 2 * r), y = i ? 0.15 + 0.7 * random() : r + p.y * (1 - 2 * r);
      const ball = { x, y, vx: Math.cos(a) * p.speed, vy: Math.sin(a) * p.speed, home: [x, y], turn: random() * 2 * Math.PI };
      // (In a cube there is a third way to go: p.deep.)
      if (p.deep) Object.assign(ball, { z: i ? 0.15 + 0.7 * random() : r + p.z * (1 - 2 * r), vz: (random() * 2 - 1) * p.speed });
      if (p.deep) ball.home.push(ball.z);
      balls.push(ball);
    }
    balls.length = count;
    // (Turning the X or Y knob puts the first dot there.)
    if (world.x !== null && (world.x !== p.x || world.y !== p.y)) {
      const r = radius(p, 0);
      Object.assign(balls[0], { x: r + p.x * (1 - 2 * r), y: r + p.y * (1 - 2 * r) });
      balls[0].home = [balls[0].x, balls[0].y];
    }
    if (p.deep && world.z !== undefined && world.z !== p.z) {
      const r = radius(p, 0);
      balls[0].z = balls[0].home[2] = r + p.z * (1 - 2 * r);
    }
    world.x = p.x;
    world.y = p.y;
    world.z = p.z;
    // The kick input: how loud it is pushes the dots up, and each rise in it throws them.
    const was = world.level;
    world.level = Math.max(Math.min(4, kick), was * Math.exp(-dt / 0.08));
    const rise = Math.max(0, world.level - was);
    const gx = Math.sin((p.tilt * Math.PI) / 180), gy = -Math.cos((p.tilt * Math.PI) / 180);
    const drag = Math.exp(-p.damping * dt), lift = p.push * world.level;
    for (let i = 0; i < count; i++) {
      const b = balls[i];
      b.vx += (gx * p.gravity - gx * lift + p.push * pushX + p.pull * (b.home[0] - b.x)) * dt + rise * p.push * 0.4 * Math.cos(b.turn);
      b.vy += (gy * p.gravity - gy * lift + p.push * pushY + p.pull * (b.home[1] - b.y)) * dt + rise * p.push * 0.4 * Math.sin(b.turn);
      b.vx *= drag;
      b.vy *= drag;
      const fast = Math.hypot(b.vx, b.vy);
      if (fast > 12) { b.vx *= 12 / fast; b.vy *= 12 / fast; }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (p.deep) {
        b.vz = (b.vz + p.pull * (b.home[2] - b.z) * dt) * drag;
        b.vz = Math.max(-12, Math.min(12, b.vz));
        b.z += b.vz * dt;
      }
      if (p.hold && p.hold[0] === i) { // held by the pointer, and thrown when let go
        b.vx = Math.max(-6, Math.min(6, (p.hold[1] - b.x) * 20));
        b.vy = Math.max(-6, Math.min(6, (p.hold[2] - b.y) * 20));
        b.x = p.hold[1];
        b.y = p.hold[2];
      }
    }
    const walls = (b, r) => {
      if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) * p.bounce; }
      if (b.x > 1 - r) { b.x = 1 - r; b.vx = -Math.abs(b.vx) * p.bounce; }
      if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) * p.bounce; }
      if (b.y > 1 - r) { b.y = 1 - r; b.vy = -Math.abs(b.vy) * p.bounce; }
      if (!p.deep) return;
      if (b.z < r) { b.z = r; b.vz = Math.abs(b.vz) * p.bounce; }
      if (b.z > 1 - r) { b.z = 1 - r; b.vz = -Math.abs(b.vz) * p.bounce; }
    };
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count && p.collide !== 0; j++) {
        const a = balls[i], b = balls[j], ra = radius(p, i), rb = radius(p, j);
        let dx = b.x - a.x, dy = b.y - a.y, dz = p.deep ? b.z - a.z : 0, d = Math.hypot(dx, dy, dz);
        if (d >= ra + rb) continue;
        if (d < 1e-9) { dx = 1; dy = 0; dz = 0; d = 1e-9; }
        const long = Math.hypot(dx, dy, dz), nx = dx / long, ny = dy / long, nz = dz / long;
        const ma = ra * ra, mb = rb * rb, over = ra + rb - d, closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (p.deep ? (b.vz - a.vz) * nz : 0);
        a.x -= (nx * over * mb) / (ma + mb); a.y -= (ny * over * mb) / (ma + mb);
        b.x += (nx * over * ma) / (ma + mb); b.y += (ny * over * ma) / (ma + mb);
        if (p.deep) { a.z -= (nz * over * mb) / (ma + mb); b.z += (nz * over * ma) / (ma + mb); }
        if (closing >= 0) continue;
        const hit = (-(1 + p.bounce) * closing) / (1 / ma + 1 / mb);
        a.vx -= (hit / ma) * nx; a.vy -= (hit / ma) * ny;
        b.vx += (hit / mb) * nx; b.vy += (hit / mb) * ny;
        if (p.deep) { a.vz -= (hit / ma) * nz; b.vz += (hit / mb) * nz; }
      }
    }
    balls.forEach((b, i) => walls(b, radius(p, i)));
  }
  MODULES.xypad = { name: 'XY pad', group: 'In / out', quiet: true,
    inputs: [['kick', 'kick'], ['pushx', 'push X'], ['pushy', 'push Y']],
    // (Not shown as sockets: the dots' places, for the knobs on them and the screen.)
    outputs: ['x', 'y', 'x2', 'y2', 'x3', 'y3', 'x4', 'y4'],
    params: [k('x', 'X', 0, 1, 0), k('y', 'Y', 0, 1, 0), list('physics', 'Physics', ['Off', 'On']), k('dots', 'Dots', 1, PAD_DOTS, 3, (v) => `${Math.round(v)}`), k('size', 'Dot size', 0.02, 0.2, 0.07),
      k('gravity', 'Gravity', -5, 5, 1), k('tilt', 'Gravity angle', -180, 180, 0, (v) => `${Math.round(v)}°`), k('bounce', 'Elasticity', 0, 1, 0.9), k('damping', 'Damping', 0, 5, 0.2),
      k('pull', 'Spring home', 0, 40, 0), k('push', 'Input force', 0, 20, 4), k('speed', 'Start speed', 0, 4, 0.8), list('collide', 'Collisions', ['Off', 'On'], 1)],
    make: (x, state) => padMake(x, state, 2) };
  // The sound of a pad (two ways to move) or a cube (three): each dot's place, dot after dot.
  function padMake(x, state, dim) {
      const size = PAD_DOTS * dim, world = state.pad || (state.pad = padWorld(x.seed)), from = new Float64Array(size), to = new Float64Array(size);
      let n = 0, peak = 0;
      const places = (p, into) => { for (let i = 0; i < PAD_DOTS; i++) { const b = world.balls[i] || world.balls[0], r = radius(p, world.balls[i] ? i : 0); into[dim * i] = reachOf(b.x, r); into[dim * i + 1] = reachOf(b.y, r); if (dim === 3) into[dim * i + 2] = reachOf(b.z, r); } };
      return (i, out) => {
        const p = dim === 3 ? { ...x.p, deep: true } : x.p;
        if (!p.physics) { for (let d = 0; d < size; d++) out[d] = [p.x, p.y, p.z][d % dim]; return; }
        peak = Math.max(peak, Math.abs(i(0)));
        if (n === 0) {
          if (!world.balls.length) { padStep(world, p, 0); places(p, to); }
          from.set(to);
          padStep(world, p, PAD_BLOCK / x.sr, peak, i(1), i(2));
          places(p, to);
          peak = 0;
        }
        const t = (n + 1) / PAD_BLOCK;
        for (let d = 0; d < size; d++) out[d] = from[d] + (to[d] - from[d]) * t;
        n = (n + 1) % PAD_BLOCK;
      };
  }
  MODULES.cube = { ...MODULES.xypad, name: 'XYZ cube',
    outputs: Array.from({ length: PAD_DOTS }, (_, i) => ['x', 'y', 'z'].map((a) => (i ? a + (i + 1) : a))).flat(),
    params: [...MODULES.xypad.params.slice(0, 2), k('z', 'Z', 0, 1, 0), ...MODULES.xypad.params.slice(2)],
    make: (x, state) => padMake(x, state, 3) };
  // Physics simulations (see physsim.js): worked every PAD_BLOCK samples with straight lines
  // between, except the string and skin, whose modes are exact and are worked every sample.
  const phys = () => (typeof globalThis !== 'undefined' && globalThis.PhysSim) || require('./physsim.js');
  MODULES.physics = { name: 'Physics', group: 'LFO and time', inputs: [['drive', 'push'], ['hit', 'strike']],
    outputs: ['a', 'b', 'c', 'd'],
    params: (() => {
      const S = phys(), D = S.DEFAULTS;
      return [list('sim', 'Simulation', S.SIMS.map((s) => s.name)), list('deep', 'Space', ['2D', '3D']), k('rate', 'Rate', 0.05, 200, D.rate, undefined, true),
        k('force', 'Force', 0, 1, D.force), k('stiff', 'Stiffness', 0, 1, D.stiff), k('damp', 'Damping', 0, 1, D.damp), k('pos', 'Sensor', 0, 1, D.pos), k('strike', 'Strike', 0, 1, D.strike),
        k('extra', 'Extra', 0, 1, D.extra), k('touch', 'Touch', 0, 1, D.touch), k('mute', 'Mute', 0, 1, D.mute), k('count', 'Count', 1, 8, D.count, (v) => `${Math.round(v)}`),
        k('every', 'Strike every', 0, 8, D.every, (v) => (v ? `${v.toFixed(2)} s` : 'only when told')), k('drive', 'Push amount', 0, 4, D.drive),
        list('note', 'On a new note', ['Restart', 'Carry on'])];
    })(),
    make: (x, state) => {
      const from = new Float64Array(4), to = new Float64Array(4);
      let n = 0, drive = 0, hit = 0, sim = state.sim;
      // Each note has its own copy of the patch, so a simulation starts again with it. To carry on
      // instead, it is first run up to where the note is in the song (the last minute of it at
      // most), so that every note joins the one motion.
      const begin = () => {
        const carry = x.p.note === 1;
        sim = state.sim = phys().create(carry ? 1 : x.seed || 1);
        if (!carry) return;
        const dt = (4 * PAD_BLOCK) / x.sr;
        for (let t = Math.min(60, x.time()); t >= dt; t -= dt) sim.step(x.p, dt, 0, 0);
      };
      return (i, out) => {
        if (!sim) begin();
        x.p.__sim = sim; // (for the picture of it on screen)
        const p = x.p, kind = Math.round(p.sim);
        const push = i(0), struck = i(1);
        if (kind === 1 || kind === 2) {
          const rate = p.rate;
          p.rate = rate * Math.abs(x.fm);
          sim.step(p, 1 / x.sr, push, struck);
          p.rate = rate;
          for (let d = 0; d < 4; d++) out[d] = sim.out[d];
          return;
        }
        drive = Math.max(drive, Math.abs(push));
        hit = Math.max(hit, struck);
        if (n === 0) {
          from.set(to);
          sim.step(p, PAD_BLOCK / x.sr, drive, hit);
          to.set(sim.out);
          drive = hit = 0;
        }
        const t = (n + 1) / PAD_BLOCK;
        for (let d = 0; d < 4; d++) out[d] = from[d] + (to[d] - from[d]) * t;
        n = (n + 1) % PAD_BLOCK;
      };
    } };
  // Saved settings placed round a pad; moving the dot turns the knobs between them. The knobs are
  // really turned (by the screen), so the sound engine has nothing to do.
  MODULES.snappad = { name: 'Snapshot pad', group: 'In / out', inputs: [], outputs: [], params: [k('x', 'X', 0, 1, 0.5), k('y', 'Y', 0, 1, 0.5)], make: () => () => {} };
  // What each saved knob stands at with the dot at (x, y): the nearer a snapshot, the more of it.
  // Only knobs that differ between snapshots are moved, so the rest stay free to turn.
  function blend(patch, points, x, y) {
    const weights = points.map((q) => 1 / (((q.x - x) ** 2 + (q.y - y) ** 2) ** 2 + 1e-9));
    const nearest = weights.indexOf(Math.max(...weights)), out = {};
    for (const name of Object.keys(points[nearest]?.values || {})) {
      const [id, key] = name.split(':'), m = patch.modules.find((q) => q.id === id);
      const c = m && MODULES[m.type]?.params.find((q) => q.key === key);
      if (!c) continue;
      const has = points.map((q, i) => [q.values[name], weights[i]]).filter(([v]) => v !== undefined);
      if (has.every(([v]) => v === has[0][0])) continue;
      // A choice can't be half made: it is the nearest snapshot's.
      if (c.names) { out[name] = points[nearest].values[name]; continue; }
      let sum = 0, all = 0;
      for (const [v, w] of has) { sum += travelOf(c, v) * w; all += w; }
      const v = valueAt(c, sum / all);
      out[name] = wholeKnob(c) ? Math.round(v) : v;
    }
    return out;
  }
  const physical = (patch) => new Set((patch?.modules || []).filter((m) => (m.type === 'xypad' || m.type === 'cube') && m.params.physics).map((m) => m.id));

  // Whole octaves up or down, beside the semitones. (The wavetable has had its own all along.)
  for (const type of ['osc', 'swarm', 'union', 'sampler']) {
    const def = MODULES[type], make = def.make, at = def.params.findIndex((c) => c.key === 'semi');
    def.params = [...def.params.slice(0, at), k('oct', 'Octave', -4, 4, 0, (v) => `${Math.round(v) > 0 ? '+' : ''}${Math.round(v)}`), ...def.params.slice(at)];
    def.make = (x, state) => {
      const tick = make(x, state);
      return (i, out) => {
        const p = x.p, octaves = Math.round(p.oct);
        if (!octaves) return tick(i, out);
        const semi = p.semi;
        p.semi = semi + 12 * octaves;
        tick(i, out);
        p.semi = semi;
      };
    };
  }

  // Every source of sound has a level of its own (1 is as it was).
  for (const type of ['osc', 'swarm', 'union', 'sampler', 'noise']) {
    const def = MODULES[type], make = def.make, count = def.outputs.length;
    def.params = [...def.params, k('level', 'Level', 0, 1, 1)];
    def.make = (x, state) => {
      const tick = make(x, state);
      return (i, out) => {
        tick(i, out);
        const level = x.p.level;
        if (level !== 1) for (let n = 0; n < count; n++) out[n] *= level;
      };
    };
  }

  // Every knob that sets a speed can instead keep time: a note value at the song's tempo.
  for (const type of ['lfo', 'chorus', 'life']) {
    const def = MODULES[type], make = def.make, at = def.params.findIndex((c) => c.key === 'rate');
    def.params = def.params.slice();
    def.params.splice(at, 0, list('sync', 'Speed in', ['Hz', 'BPM']), list('beats', 'Every', BEATS.map((b) => b[0]), 7));
    def.make = (x, state) => {
      const p = x.p;
      let own = p.rate;
      // (Read as it is used, so that the tempo can change under a held note.)
      Object.defineProperty(p, 'rate', { configurable: true, enumerable: true, get: () => (p.sync ? x.bpm / 60 / BEATS[p.beats][1] : own), set: (v) => { own = v; } });
      return make(x, state);
    };
  }

  // The lowest and highest the signal on a knob goes in the first `seconds` of a note of C4, or null
  // if nothing comes: what "Auto" sets the input range to.
  // The furthest a knob's signal could go, [lowest, highest], worked out from the settings of what
  // makes it, without playing anything: null where that can't be known (a filter, a loop, audio
  // from outside), and it has to be listened to instead. Keys are taken as C1 to C7.
  function reach(patch, id, key) {
    const seen = new Set();
    const into = (to, i) => {
      const found = patch.cables.filter((c) => c.to[0] === to && c.to[1] === i && !c.mute);
      let lo = 0, hi = 0;
      for (const c of found) {
        let r = from(c.from[0], c.from[1]);
        if (!r) return null;
        if (c.as) r = r.map(UNITS[c.as]).sort((a, b) => a - b);
        lo += r[0];
        hi += r[1];
      }
      return [lo, hi];
    };
    const from = (source, out) => {
      const m = patch.modules.find((x) => x.id === source);
      // (A module with a knob of its own on a cable can reach anywhere that knob takes it.)
      if (!m || seen.has(source) || patch.cables.some((c) => c.to[0] === source && typeof c.to[1] === 'string')) return null;
      if (m.type === 'midi' || (m.type === 'note' && !m.params.data)) return out === 0 ? [-3, 3] : [0, 1];
      if (m.type === 'lfo' || m.type === 'noise') return [-1, 1];
      if (m.type === 'macro' || m.type === 'logic' || ((m.type === 'adsr' || m.type === 'ad') && out === 0)) return [0, 1];
      if (m.type !== 'scale' && m.type !== 'math') return null;
      seen.add(source);
      const p = { ...defaults(m.type), ...m.params }, a = into(source, 0), b = m.type === 'math' ? into(source, 1) : null;
      seen.delete(source);
      if (!a) return null;
      if (m.type === 'scale') return [a[0] * p.mul + p.add, a[1] * p.mul + p.add].sort((x, y) => x - y);
      if (!b) return null;
      if (p.op === 0) { const all = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]; return [Math.min(...all), Math.max(...all)]; }
      if (p.op === 1) return [a[0] + b[0], a[1] + b[1]];
      if (p.op === 2) return [a[0] - b[1], a[1] - b[0]];
      const pick = p.op === 3 ? Math.min : Math.max;
      return [pick(a[0], b[0]), pick(a[1], b[1])];
    };
    return patch.cables.some((c) => c.to[0] === id && c.to[1] === key) ? into(id, key) : null;
  }
  function inputSpan(patch, id, key, seconds = 8) {
    const sources = patch.cables.filter((c) => c.to[0] === id && c.to[1] === key).map((c) => (c.as ? [...c.from, c.as] : c.from));
    if (!sources.length) return null;
    const sr = 48000;
    let n = 0, lo = Infinity, hi = -Infinity;
    const env = { sr, over: 1, bpm: 120, seed: 1, pitch: () => 60, gate: () => 1, velocity: () => 1, left: () => 0, right: () => 0, macro: (w) => (patch.macros || [])[w] || 0, time: () => n / sr };
    const run = compile(patch, env, new Map(), sources);
    for (; n < seconds * sr; n++) {
      run();
      let v = 0;
      for (let i = 0; i < sources.length; i++) v += run.probe(i);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : null;
  }

  // (Not in any menu: it is what a converted cable is made of.)
  MODULES.pitchunit = { name: 'Pitch unit', group: 'Data', hidden: true, inputs: [['in', 'pitch']], outputs: ['out'], params: [],
    make: (x) => (i, out) => { out[0] = UNITS[x.p.as](i(0)); } };

  // Every module that makes a signal to modulate with has an Amplitude knob: what it sends, times
  // that. (The resonator bank's own sound, its first output, is left as it is.)
  const AMPED = ['lfo', 'random', 'seq', 'pitchseq', 'adsr', 'ad', 'shape', 'slope', 'follower', 'constant', 'macro', 'xypad', 'cube', 'physics', 'resbank', 'transient', 'pitch', 'track',
    'clock', 'triggers', 'euclid', 'chance', 'arp', 'noise', 'phasor'];
  for (const type of AMPED) {
    const def = MODULES[type];
    if (!def || def.params.some((c) => c.key === 'amp')) continue;
    // (A gate beside a value stays a gate. The detector's "sound" is audio, not a control.)
    const gates = def.outputs.map((name) => /gate|trig|^end$/.test(name));
    const skip = gates.map((g, i) => (g && !gates.every(Boolean)) || (type === 'resbank' && i === 0) || (type === 'pitch' && def.outputs[i] === 'sound'));
    const make = def.make;
    def.params.push(k('amp', 'Amplitude', 0, 4, 1, show('×', 2)));
    def.make = (x, s) => {
      const tick = make(x, s), raw = new Float64Array(def.outputs.length);
      return (read, out) => {
        tick(read, raw);
        const gain = x.p.amp ?? 1;
        for (let i = 0; i < raw.length; i++) out[i] = skip[i] ? raw[i] : raw[i] * gain;
      };
    };
  }
  // Every module with a frequency or a speed of its own has an "FM" socket, as the oscillators do:
  // linear, worked every sample, the speed times (1 + signal × amount), through zero. Nothing plugged
  // in leaves it exactly as it was. (The socket is the last one, so older cables still fit.)
  const FMS = ['swarm', 'union', 'sampler', 'phasor', 'lfo', 'shape', 'slope', 'clock', 'triggers', 'euclid', 'chance', 'arp', 'seq', 'pitchseq',
    'random', 'filter', 'ladder', 'multi', 'comb', 'resonator', 'chorus', 'crush', 'life', 'physics', 'grains'];
  for (const type of FMS) {
    const def = MODULES[type], make = def.make, at = def.inputs.length;
    def.inputs = [...def.inputs, ['fm', 'FM']];
    def.params = [...def.params, k('lin', 'FM in ×', 0, 16, 1)];
    def.make = (x, state) => {
      x.fm = 1;
      const tick = make(x, state);
      return (i, out) => {
        x.fmOn = x.wired(at);
        x.fm = x.fmOn ? 1 + i(at) * x.p.lin : 1;
        tick(i, out);
      };
    };
  }
  const api = { grainWindow, grainBuilt, blend, bankSections, BANK_START, BANK_MOST, padWorld, padStep, radius, reachOf, placed, retarget, PAD_DOTS, slicesOf, feedbackProbe, assigned, inputSpan, reach, upward, wavetableFrom, wavetableView, WARPS, SPREADS, TABLE_NAMES, rangeOf, travelOf, valueAt, filterStream, filterResponse, BARE, keyed, wireKeys, stepAt, preview, sampleOf, withMidi, DEPTH, turned, knobOf, EQ_START, BEATS, SNAPS, PLUCK, shapeAt, shapeMs, lifeSeed, lifeStep, bits, BIRTHS, SURVIVES, FILTERS, MODULES, PRESETS, TIMES, loopNotes, ringing, defaults, compile, voice, stream, stereo, tail };
  api.source = String(modularModule); // for the audio thread and the workers
  if (typeof module !== 'undefined') module.exports = api;
  else root.Modular = api;
})(this);
