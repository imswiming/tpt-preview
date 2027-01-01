// Grain cloud: a granular synthesizer laid out like a subtractive synth. A recording (plus two analog-style
// oscillators and noise) is cut into grains; each voice goes through two filters; all voices share a chorus,
// a delay and a reverb. Envelopes, LFOs, sample-and-hold, macros and the keyboard can move almost any
// control. No page code: the export and the audio thread both run this. Everything "random" comes from the
// notes, so the same song always sounds the same.
(function cloudModule(root) {
  'use strict';

  const TAU = 2 * Math.PI, BLOCK = 32, MOST_VOICES = 15, MOST_GRAINS = 100;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const frac = (v) => v - Math.floor(v);

  // [key, label, least, most, start, unit, by ratio]
  const P = [];
  const add = (key, label, min, max, start, unit = '', log = false) => P.push({ key, label, min, max, start, unit, log });
  for (const n of [1, 2]) {
    add(`o${n}Shape`, 'Shape', 0, 1, n === 1 ? 0 : 0.5);
    add(`o${n}Pw`, 'Pulse width', 0.05, 0.95, 0.5);
    add(`o${n}Tune`, 'Tune', -24, 24, 0, ' st');
    add(`o${n}Fine`, 'Fine tune', -100, 100, 0, ' ct');
    add(`o${n}Level`, 'Level', 0, 1, 0);
  }
  add('nColor', 'Color', 0, 1, 1);
  add('nLevel', 'Level', 0, 1, 0);
  add('gTune', 'Tune', -2400, 2400, 0, ' ct');
  add('gFine', 'Fine tune', -100, 100, 0, ' ct');
  add('grains', 'Grains', 1, 100, 20, ' /s', true);
  add('length', 'Length', 1, 1000, 120, ' ms', true);
  add('position', 'Position', 0, 1, 0.25);
  add('gLevel', 'Level', 0, 1, 0.8);
  add('width', 'Width', 0, 1, 0.5);
  add('tuneRand', 'Tune rand', 0, 1, 0);
  add('grainsRand', 'Grains rand', 0, 1, 0.2);
  add('lengthRand', 'Length rand', 0, 1, 0);
  add('posRand', 'Position rand', 0, 1, 0.05);
  add('levelRand', 'Level rand', 0, 1, 0);
  add('inOsc1', 'Osc 1 in', 0, 1, 0);
  add('inOsc2', 'Osc 2 in', 0, 1, 0);
  add('inNoise', 'Noise in', 0, 1, 0);
  add('inSample', 'Sample in', 0, 1, 1);
  for (const n of [1, 2]) { add(`f${n}Freq`, `Filter ${n} freq`, 20, 20000, n === 1 ? 20000 : 20, ' Hz', true); add(`f${n}Res`, `Filter ${n} res`, 0, 1, 0); }
  add('amp', 'Voice level (needs an envelope)', 0, 1, 0);
  add('gain', 'Global level', 0, 2, 1);
  for (let n = 1; n <= 4; n++) { add(`eScale${n}`, 'Scale', 0.125, 8, 1, '×', true); add(`eLevel${n}`, 'Level', 0, 1, 1); }
  for (const n of [1, 2]) {
    add(`lFreq${n}`, 'Freq', 0.01, 10, n === 1 ? 2 : 0.3, ' Hz', true);
    add(`lShape${n}`, 'Shape', 0, 1, 0.3333);
    add(`lPhase${n}`, 'Phase', 0, 1, 0);
    add(`lSkew${n}`, 'Skew', 0, 1, 0.5);
    add(`lWarp${n}`, 'Warp', 0, 1, 0.5);
    add(`lLevel${n}`, 'Level', 0, 1, 1);
  }
  add('shFreq', 'Freq', 0.01, 10, 4, ' Hz', true);
  add('shSmooth', 'Smooth', 0, 1, 0);
  for (let n = 1; n <= 4; n++) add(`m${n}`, `Macro ${n}`, 0, 1, 0);
  add('wheel', 'Mod wheel', 0, 1, 0);
  add('pressure', 'Aftertouch', 0, 1, 0);
  add('slide', 'Slide (CC 74)', 0, 1, 0);
  add('bend', 'Pitch bend', -1, 1, 0);
  add('chRate', 'Rate', 0.05, 8, 0.8, ' Hz', true);
  add('chDepth', 'Depth', 0, 1, 0.4);
  add('chMix', 'Mix', 0, 1, 0.5);
  add('dTimeL', 'Time L', 1, 2000, 375, ' ms', true);
  add('dTimeR', 'Time R', 1, 2000, 500, ' ms', true);
  add('dFeedback', 'Feedback', 0, 1, 0.35);
  add('dColor', 'Color', -1, 1, 0);
  add('dWidth', 'Width', 0, 1, 1);
  add('dMix', 'Mix', 0, 1, 0.25);
  add('rDiff', 'Diffusion', 0, 1, 0.6);
  add('rDecay', 'Decay', 0.1, 10, 2.5, ' s', true);
  add('rSize', 'Size', 0, 1, 0.6);
  add('rColor', 'Color', -1, 1, 0);
  add('rMix', 'Mix', 0, 1, 0.3);
  const PARAMS = Object.fromEntries(P.map((p) => [p.key, p]));
  // The part of the synth a control is in, for lists of them.
  const sectionOf = (key) => [[/^o1/, 'Osc 1'], [/^o2/, 'Osc 2'], [/^n[CL]/, 'Noise'], [/^f1/, 'Filter 1'], [/^f2/, 'Filter 2'], [/^e/, 'FEG'], [/^l[A-Z]/, 'FLFO'], [/^sh/, 'S&H'], [/^m\d/, 'Macro'],
    [/^ch/, 'Chorus'], [/^d[A-Z]/, 'Delay'], [/^r[A-Z]/, 'Reverb'], [/^(gain|wheel|pressure|slide|bend)$/, 'Output']].find(([r]) => r.test(key))?.[1] || 'Grains';
  const FX_KEYS = P.map((p) => p.key).filter((k) => /^(ch|d[TFCWM]|r[DSCM])/.test(k));

  const SHAPES = ['Rectangle', 'Triangle', 'Trapezoid', 'Sine squared', 'Half sine', 'Rounded rectangle', 'Curved up', 'Curved down', 'Ramp up', 'Ramp down'];
  const DIRECTIONS = ['Forward', 'Reverse', 'Play dir', '-Play dir', 'Random'];
  const FILTERS = ['Off', 'Low pass', 'Band pass', 'High pass', 'Notch'];
  const SOURCES = [['env1', 'FEG 1'], ['env2', 'FEG 2'], ['env3', 'FEG 3'], ['env4', 'FEG 4'], ['lfo1', 'FLFO 1'], ['lfo2', 'FLFO 2'], ['sh', 'S&H'], ['key', 'Key'], ['velocity', 'Velocity'],
    ['pressure', 'Aftertouch'], ['bend', 'Pitch bend'], ['wheel', 'Mod wheel'], ['slide', 'CC 74'], ['trand', 'T-Rand'], ['m1', 'Macro 1'], ['m2', 'Macro 2'], ['m3', 'Macro 3'], ['m4', 'Macro 4']];
  const FX_SOURCES = ['m1', 'm2', 'm3', 'm4', 'wheel', 'pressure', 'slide', 'bend']; // the effects are shared by all voices
  const DIVISIONS = [['2/1', 8], ['1/1', 4], ['1/2 D', 3], ['1/2', 2], ['1/4 D', 1.5], ['1/2 T', 4 / 3], ['1/4', 1], ['1/8 D', 0.75], ['1/4 T', 2 / 3], ['1/8', 0.5], ['1/16 D', 0.375], ['1/8 T', 1 / 3], ['1/16', 0.25], ['1/16 T', 1 / 6], ['1/32', 0.125]];
  const beatsOf = (name) => (DIVISIONS.find((d) => d[0] === name) || DIVISIONS[6])[1];

  // ------------------------------------------------------------------ settings
  const ENV = () => ({ points: [{ t: 0, v: 0, c: 0 }, { t: 0.01, v: 1, c: 0 }, { t: 0.3, v: 0.75, c: 0.3 }, { t: 0.4, v: 0, c: 0.3 }], loopStart: 2, loopEnd: 2, mode: 'forward', sync: false });
  const MODS = () => [{ from: 'env1', to: 'amp', amount: 1 }, { from: 'key', to: 'gTune', amount: 1 }, { from: 'key', to: 'o1Tune', amount: 1 }, { from: 'key', to: 'o2Tune', amount: 1 },
    { from: 'bend', to: 'gTune', amount: 1 / 24 }, { from: 'bend', to: 'o1Tune', amount: 1 / 24 }, { from: 'bend', to: 'o2Tune', amount: 1 / 24 }];
  const fresh = () => ({
    name: 'Init', values: Object.fromEntries(P.map((p) => [p.key, p.start])), mods: MODS(), envs: [ENV(), ENV(), ENV(), ENV()],
    envShape: 3, direction: 0, quant: { on: false, notes: Array(12).fill(true) },
    f1Type: 0, f1Poles: 2, f2Type: 0, f2Poles: 2, routing: 'serial',
    lfos: [1, 2].map(() => ({ sync: false, div: '1/4', bipolar: true, retrig: true })), lfo2Reset: false,
    sh: { source: 'random', sync: false, div: '1/8', retrig: true },
    chOn: false, chMode: 0, dOn: false, dSyncL: false, dSyncR: false, dDivL: '1/8 D', dDivR: '1/4', rOn: false,
    unison: false, voices: 3, root: 60, a4: 440, tuning: null, bendOverride: false, bendRange: 2, sample: null,
  });

  // A patch with everything filled in. Settings saved by the granular synth this one replaced are carried over.
  function from(old) {
    const p = fresh();
    if (!old) return p;
    if (old.values) return { ...p, ...old, values: { ...p.values, ...old.values } };
    if (old.data) {
      p.sample = prepare(old.data, null, old.sr, old.name || 'Sound');
      p.name = p.sample.name;
    }
    const seconds = old.data ? old.data.length / old.sr : 3, v = p.values;
    p.root = old.root ?? p.root;
    Object.assign(v, { position: old.position ?? v.position, length: clamp((old.size ?? 0.09) * 1000, 1, 1000), grains: clamp(old.density ?? 30, 1, 100),
      posRand: clamp(((old.spray ?? 0.03) * 2) / seconds, 0, 1), width: old.stereo ?? 0.5, tuneRand: clamp((old.pitchSpread ?? 0) / 12, 0, 1), gain: clamp(10 ** ((old.gainDb || 0) / 20), 0, 2) });
    p.direction = old.reverse >= 0.75 ? 1 : old.reverse > 0 ? 4 : 0;
    const a = old.attack ?? 0.02, r = old.release ?? 0.2;
    p.envs[0] = { points: [{ t: 0, v: 0, c: 0 }, { t: Math.max(0.002, a), v: 1, c: 0 }, { t: Math.max(0.005, r), v: 0, c: 0.3 }], loopStart: 1, loopEnd: 1, mode: 'forward', sync: false };
    return p;
  }

  // ------------------------------------------------------------------ built-in sounds
  const built = {};
  const BUILT = {
    'Harmonic sweep': (t, sr, R) => { let v = 0; const c = 1 + 7 * (t / 3); for (let h = 1; h <= 10; h++) v += ((0.25 + Math.exp(-((h - c) ** 2) / 3)) / h) * Math.sin(TAU * 261.6256 * h * t); return v; },
    'Vowel pad': (t) => { let v = 0; const f1 = 500 + 300 * Math.sin(t * 1.7), f2 = 1500 + 700 * Math.sin(t * 1.1 + 1); for (let h = 1; h <= 24; h++) { const f = 261.6256 * h; v += (Math.exp(-(((f - f1) / 180) ** 2)) + 0.6 * Math.exp(-(((f - f2) / 260) ** 2)) + 0.08 / h) * Math.sin(TAU * f * t + 0.4 * h * Math.sin(TAU * 5 * t) * 0.02 + h); } return v; },
    'Glass bells': (t) => { let v = 0; for (let k = 0; k < 6; k++) { const at = k * 0.5, s = t - at; if (s < 0) continue; const f = 261.6256 * [1, 1.5, 2, 1.25, 3, 2.5][k]; v += Math.exp(-s * 2.2) * (Math.sin(TAU * f * s) + 0.5 * Math.sin(TAU * f * 2.76 * s) + 0.25 * Math.sin(TAU * f * 5.4 * s)); } return v; },
    'Breath and string': (t, sr, R) => { let v = 0; for (let h = 1; h <= 14; h++) v += (Math.sin(TAU * 261.6256 * h * t * (1 + 0.001 * Math.sin(TAU * 0.7 * t))) / h) * (1 + 0.4 * Math.sin(t * h)); return v + (R() - 0.5) * 0.7 * (0.5 + 0.5 * Math.sin(t * 2.3)); },
  };
  // A recording ready to be cut up: two channels, its loudest at full.
  function prepare(left, right, sr, name) {
    let peak = 1e-9;
    for (const ch of [left, right || left]) for (const v of ch) peak = Math.max(peak, Math.abs(v));
    const g = 0.98 / peak, l = Float32Array.from(left, (v) => v * g);
    return { l, r: right ? Float32Array.from(right, (v) => v * g) : l, sr, name };
  }
  function builtin(name = 'Harmonic sweep') {
    if (!BUILT[name]) name = 'Harmonic sweep';
    if (!built[name]) {
      const sr = 48000;
      let seed = 5;
      const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const data = Float32Array.from({ length: 3 * sr }, (_, i) => BUILT[name](i / sr, sr, R) * Math.min(1, i / 500, (3 * sr - i) / 2000));
      built[name] = { ...prepare(data, null, sr, name), builtin: true };
    }
    return built[name];
  }

  // The note a recording is at: listened to in four places, the surest wins; C4 if none is sure.
  function detectRoot(data, sr) {
    const d = Math.max(1, Math.floor(sr / 12000)), rate = sr / d;
    let best = { score: 0.2, note: 60 };
    for (const where of [0.1, 0.35, 0.6, 0.85]) {
      const from = Math.floor(where * data.length), x = Float32Array.from({ length: 2048 }, (_, i) => { let v = 0; for (let k = 0; k < d; k++) v += data[from + i * d + k] || 0; return v / d; });
      let running = 0, last = 1;
      for (let lag = 1; lag <= 600; lag++) {
        let diff = 0;
        for (let n = 0; n < 1024; n++) { const e = x[n] - x[n + lag]; diff += e * e; }
        running += diff;
        const score = (diff * lag) / (running || 1);
        if (lag > 6 && last < 0.2 && score > last) {
          if (last < best.score) best = { score: last, note: clamp(Math.round(69 + 12 * Math.log2(rate / (lag - 1) / 440)), 0, 127) };
          break;
        }
        last = score;
      }
    }
    return best.note;
  }

  // A .tun tuning file: the frequency of each of the 128 notes, or null.
  function parseTun(text) {
    const cents = [];
    let exact = false;
    for (const line of String(text).split(/\r?\n/)) {
      const head = line.match(/^\s*\[(.+)\]/);
      if (head) { exact = /tuning/i.test(head[1]); continue; }
      const m = exact && line.match(/^\s*note\s+(\d+)\s*=\s*(-?[\d.]+)/i);
      if (m && Number(m[1]) < 128) cents[Number(m[1])] = Number(m[2]);
    }
    if (cents.filter((v) => v !== undefined).length < 128) return null;
    return cents.map((c) => 8.1757989156437 * 2 ** (c / 1200));
  }

  // ------------------------------------------------------------------ modulators
  const hash = (a, b = 0) => { let t = (Math.imul(a ^ 0x5bd1e995, 1540483477) ^ Math.imul(b + 0x6d2b79f5, 461845907)) >>> 0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // An envelope's breakpoint times, in seconds.
  function times(env, bpm) {
    const unit = 60 / bpm / 32;
    let t = 0;
    return env.points.map((p, i) => (t += i ? (env.sync ? Math.max(1, Math.round(p.t / unit)) * unit : p.t) : 0));
  }
  const curveAt = (env, T, pos) => {
    const n = env.points.length;
    if (pos >= T[n - 1]) return 0;
    let i = 1;
    while (i < n - 1 && pos > T[i]) i++;
    const a = env.points[i - 1], b = env.points[i], u = clamp((pos - T[i - 1]) / (T[i] - T[i - 1] || 1e-9), 0, 1);
    return a.v + (b.v - a.v) * u ** (2 ** ((b.c || 0) * 3));
  };
  // Its level `t` seconds into a note let go at `held` seconds.
  function envAt(env, t, held, scale, bpm) {
    const T = times(env, bpm), at = t / scale, off = held / scale, n = T.length;
    if (env.mode === 'once') return curveAt(env, T, at);
    const a = T[clamp(env.loopStart, 0, n - 1)], b = Math.max(a, T[clamp(env.loopEnd, 0, n - 1)]);
    const looped = (x) => {
      if (x <= b) return x;
      if (b - a < 1e-6) return a;
      if (env.mode === 'bounce') { const m = (x - a) % (2 * (b - a)); return a + (m <= b - a ? m : 2 * (b - a) - m); }
      return a + ((x - a) % (b - a));
    };
    return curveAt(env, T, at < off ? looped(at) : looped(off) + (at - off));
  }
  const lasts = (env, bpm, scale) => times(env, bpm)[env.points.length - 1] * scale;

  // One cycle of an LFO, 0 to 1. Shape runs from a sine at twice the speed, through sine and triangle, to square.
  function wave(u, shape, skew, warp) {
    const s = clamp(skew, 0.02, 0.98), p = u < s ? (0.5 * u) / s : 0.5 + (0.5 * (u - s)) / (1 - s);
    const sine = Math.sin(TAU * p), shapes = [Math.sin(2 * TAU * p), sine, p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4, p < 0.5 ? 1 : -1];
    const x = clamp(shape, 0, 1) * 3, i = Math.min(2, Math.floor(x)), y = shapes[i] + (shapes[i + 1] - shapes[i]) * (x - i);
    return clamp((y + 1) / 2, 0, 1) ** (2 ** ((warp - 0.5) * 4));
  }
  // LFO `n` (0 or 1) at a moment. `c` is { patch, bpm, song (s), note (s), value(key) }.
  function lfoAt(c, n, song, note) {
    const set = c.patch.lfos[n], v = c.value, freq = (k) => (c.patch.lfos[k].sync ? c.bpm / 60 / beatsOf(c.patch.lfos[k].div) : v(`lFreq${k + 1}`));
    let t = set.retrig ? note : song;
    if (n === 1 && c.patch.lfo2Reset) t %= 1 / freq(0);
    const u = frac(t * freq(n) + v(`lPhase${n + 1}`)), y = wave(u, v(`lShape${n + 1}`), v(`lSkew${n + 1}`), v(`lWarp${n + 1}`));
    return (set.bipolar ? 2 * y - 1 : y) * v(`lLevel${n + 1}`);
  }
  function heldSample(c, song, note, held, seed) {
    const set = c.patch.sh, freq = set.sync ? c.bpm / 60 / beatsOf(set.div) : c.value('shFreq'), t = set.retrig ? note : song;
    const step = Math.floor(t * freq), smooth = c.value('shSmooth');
    const at = (k) => {
      const when = Math.max(0, k / freq), noteThen = set.retrig ? when : note - (t - when), songThen = song - (t - when);
      if (set.source === 'random') return hash(set.retrig ? seed : 77, k);
      if (set.source[0] === 'e') { const e = Number(set.source[3]) - 1; return envAt(c.patch.envs[e], Math.max(0, noteThen), held, c.value(`eScale${e + 1}`), c.bpm) * c.value(`eLevel${e + 1}`); }
      return lfoAt(c, Number(set.source[3]) - 1, songThen, Math.max(0, noteThen));
    };
    const now = at(step);
    if (smooth <= 0) return now;
    const before = at(step - 1), u = Math.min(1, frac(t * freq) / smooth);
    return before + (now - before) * u;
  }

  const toUnit = (p, v) => (p.log ? Math.log(v / p.min) / Math.log(p.max / p.min) : (v - p.min) / (p.max - p.min));
  const fromUnit = (p, u) => (p.log ? p.min * (p.max / p.min) ** u : p.min + (p.max - p.min) * u);
  // How many semitones a control's whole travel is, for the keyboard to follow one for one.
  const SPAN = { gTune: 48, o1Tune: 48, o2Tune: 48, gFine: 2, o1Fine: 2, o2Fine: 2, f1Freq: 12 * Math.log2(1000), f2Freq: 12 * Math.log2(1000) };

  // Every control as it is for one voice now. `src(name)` gives a source's value.
  function controls(patch, src, keySemis, only) {
    const out = {}, sums = {};
    for (const m of patch.mods) {
      const p = PARAMS[m.to];
      if (!p || (only && !only(m))) continue;
      let v;
      if (m.from === 'key') v = keySemis / (SPAN[m.to] || 60);
      else if (m.from === 'bend' && patch.bendOverride && SPAN[m.to] === 48) { sums[m.to] = (sums[m.to] || 0) + (src('bend') * patch.bendRange) / 48; continue; }
      else v = src(m.from);
      sums[m.to] = (sums[m.to] || 0) + m.amount * v;
    }
    for (const p of P) {
      const base = patch.values[p.key] ?? p.start, sum = sums[p.key];
      if (sum === undefined) { out[p.key] = base; continue; }
      const u = toUnit(p, base) + sum;
      // Pitches are not held to the knob's travel, or the keyboard would stop two octaves out.
      out[p.key] = fromUnit(p, SPAN[p.key] === 48 ? u : clamp(u, 0, 1));
    }
    return out;
  }

  // ------------------------------------------------------------------ grains
  const TABLE = 1024;
  const tables = SHAPES.map((name, s) => Float32Array.from({ length: TABLE + 1 }, (_, i) => {
    const x = i / TABLE, edge = Math.min(1, x / 0.1, (1 - x) / 0.1), round = Math.min(1, x / 0.25, (1 - x) / 0.25);
    return [1, 1 - Math.abs(2 * x - 1), edge, Math.sin(Math.PI * x) ** 2, Math.sin(Math.PI * x), Math.sin((Math.PI / 2) * round) ** 2,
      ((Math.exp(4 * x) - 1) / (Math.exp(4) - 1)) * Math.min(1, (1 - x) / 0.02), ((Math.exp(4 * (1 - x)) - 1) / (Math.exp(4) - 1)) * Math.min(1, x / 0.02),
      x * Math.min(1, (1 - x) / 0.02), (1 - x) * Math.min(1, x / 0.02)][s];
  }));
  const quantized = (midi, notes) => {
    for (let d = 0; d <= 6; d++) {
      const down = Math.round(midi) - d, up = Math.round(midi) + d;
      const fits = [down, up].filter((n) => notes[((n % 12) + 12) % 12]).sort((a, b) => Math.abs(a - midi) - Math.abs(b - midi));
      if (fits.length) return fits[0];
    }
    return midi;
  };

  // ------------------------------------------------------------------ the analog parts
  const blep = (t, dt) => (t < dt ? ((t /= dt), t + t - t * t - 1) : t > 1 - dt ? ((t = (t - 1) / dt), t * t + t + t + 1) : 0);
  function osc(phase, dt, shape, pw) {
    const sine = Math.sin(TAU * phase);
    const rect = (phase < pw ? 1 : -1) + blep(phase, dt) - blep(frac(phase - pw + 1), dt);
    const saw = 2 * phase - 1 - blep(phase, dt);
    return shape <= 0.5 ? sine + (rect - sine) * shape * 2 : rect + (saw - rect) * (shape - 0.5) * 2;
  }
  // One filter: up to two state-variable stages. `z` holds four numbers.
  function filterer() {
    let type = 0, poles = 2, g = 0, k = 2, a1 = 0, k2 = 1.414, b1 = 0;
    const stage = (z, o, x, kk, a) => {
      const v3 = x - z[o + 1], v1 = a * z[o] + g * a * v3, v2 = z[o + 1] + g * v1;
      z[o] = 2 * v1 - z[o]; z[o + 1] = 2 * v2 - z[o + 1];
      return type === 1 ? v2 : type === 2 ? v1 * kk : type === 3 ? x - kk * v1 - v2 : x - kk * v1;
    };
    return {
      set(t, p, freq, res, sr) {
        type = t; poles = p; g = Math.tan((Math.PI * clamp(freq, 16, sr * 0.45)) / sr); k = 2 - 1.96 * res; a1 = 1 / (1 + g * (g + k)); b1 = 1 / (1 + g * (g + k2));
      },
      run(z, x) {
        if (!type) return x;
        const y = stage(z, 0, x, k, a1);
        return poles === 4 ? stage(z, 2, y, k2, b1) : y;
      },
    };
  }

  // ------------------------------------------------------------------ one voice
  const RING = 1 << 17;
  function voice(E, spec) {
    const { patch, sr } = E, sample = patch.sample && patch.sample.l ? patch.sample : builtin(patch.sound), rate = sample.sr / sr;
    const n = spec.note, seed = spec.seed;
    let r = seed >>> 0;
    const rand = () => { r = (r + 0x6d2b79f5) >>> 0; let t = Math.imul(r ^ (r >>> 15), r | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const trand = hash(seed, 1), velocity = n.velocity === undefined ? 1 : n.velocity;
    const table = patch.tuning, pitch = n.pitch + (n.fine || 0) / 100;
    const keySemis = table ? 12 * Math.log2(table[n.pitch] / table[patch.root]) + (n.fine || 0) / 100 : pitch - patch.root;
    const rootHz = (table ? table[patch.root] : patch.a4 * 2 ** ((patch.root - 69) / 12));
    const ring = new Float32Array(RING);
    const sides = [0, 1].map((c) => ({ data: c ? sample.r : sample.l, grains: [], wait: c ? rand() * 0.3 : 0, seedless: true }));
    const filters = [filterer(), filterer()], z = [0, 1].map(() => [[0, 0, 0, 0], [0, 0, 0, 0]]);
    const direct = new Float32Array(BLOCK), mixed = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    const links = E.links, timing = { start: spec.at, held: spec.held, pitch, velocity };
    let phase1 = 0, phase2 = 0, write = 0, noise = 0, noisePhase = 1, amp = 0, lastPos = null, going = 1;
    const out = [0, 0];

    function run(L, R, offset, from, count) {
      const note = (from - spec.at) / sr, held = spec.held / sr, song = from / sr;
      // What the modulators say now. (An LFO's own knobs can be modulated by everything but itself.)
      const c = { patch, bpm: E.bpm, value: (k) => patch.values[k] ?? PARAMS[k].start };
      const cache = {};
      const src = (name) => {
        if (cache[name] !== undefined) return cache[name];
        cache[name] = 0;
        let v;
        if (name[0] === 'e') { const e = Number(name[3]) - 1; v = envAt(patch.envs[e], note, held, c.value(`eScale${e + 1}`), E.bpm) * c.value(`eLevel${e + 1}`); }
        else if (name[0] === 'l') v = lfoAt(c, Number(name[3]) - 1, song, note);
        else if (name === 'sh') v = heldSample(c, song, note, held, seed);
        else if (name === 'velocity') v = velocity;
        else if (name === 'trand') v = trand;
        else v = patch.values[name] ?? 0; // the macros and the performance controls
        return (cache[name] = v);
      };
      // Modulator knobs first, so the modulators run with them.
      if (patch.mods.some((m) => /^[el][A-Z]|^sh[A-Z]|^m\d/.test(m.to))) {
        const first = controls(patch, src, keySemis, (m) => /^[el][A-Z]|^sh[A-Z]|^m\d/.test(m.to));
        c.value = (k) => first[k];
        for (const k of Object.keys(cache)) delete cache[k];
        for (let m = 1; m <= 4; m++) cache[`m${m}`] = first[`m${m}`];
      }
      const v = controls(patch, src, keySemis);
      let level = patch.mods.some((m) => m.to === 'amp') ? clamp(v.amp, 0, 1.5) : note < held ? 1 : 0;
      // The app's own modulators (the panel beside the instrument).
      let bent = 0;
      if (links) {
        for (const key in links) if (PARAMS[key]) v[key] = E.DSP.linkValue(links[key], v[key], from, sr, timing);
        if (links.pitch) bent = links.pitch.parts.reduce((s, p) => s + E.DSP.partValue(p, from, sr, timing), 0);
        if (links.level) level *= links.level.parts.reduce((g, p) => { const u = E.DSP.windowed(p.from, E.DSP.sourceValue(p.src, from + count / 2, sr, timing)); return g * (1 + (Math.max(0, p.depth >= 0 ? 1 + p.depth * (u - 1) : 1 + p.depth * u) - 1) * E.DSP.lfoFade(p.src, from + count / 2, sr, timing)); }, 1);
        v.gTune += bent * 100; v.o1Tune += bent; v.o2Tune += bent;
      }

      // Oscillator, noise and filter settings for the block.
      const dt = (tune, fine) => clamp((rootHz * 2 ** ((tune + fine / 100) / 12)) / sr, 0, 0.45);
      const d1 = dt(v.o1Tune, v.o1Fine), d2 = dt(v.o2Tune, v.o2Fine);
      const nStep = clamp((200 * 200 ** v.nColor) / sr * (v.nColor > 0.999 ? 2 : 1), 0, 1);
      filters[0].set(patch.f1Type, patch.f1Poles, v.f1Freq, v.f1Res, sr);
      filters[1].set(patch.f2Type, patch.f2Poles, v.f2Freq, v.f2Res, sr);
      const live = v.inOsc1 > 0 || v.inOsc2 > 0 || v.inNoise > 0;

      // Grains due in this block.
      const moving = lastPos === null ? 1 : v.position > lastPos + 1e-5 ? 1 : v.position < lastPos - 1e-5 ? -1 : going;
      going = moving;
      lastPos = v.position;
      const gain = 1 / Math.sqrt(Math.max(1, (v.grains * v.length) / 1000));
      for (const side of sides) {
        while (side.wait * sr < count) {
          const start = Math.max(0, Math.round(side.wait * sr));
          const rs = [rand(), rand(), rand(), rand(), rand(), rand(), rand()];
          side.wait += Math.max(0.002, (1 / v.grains) * (1 + (rs[0] - 0.5) * 2 * v.grainsRand * 0.95));
          if (side.grains.length >= MOST_GRAINS) continue;
          const dur = Math.max(8, Math.round((v.length / 1000) * (1 + (rs[1] - 0.5) * 1.9 * v.lengthRand) * sr));
          let cents = v.gTune + v.gFine + (rs[2] - 0.5) * 2 * v.tuneRand * 1200;
          if (patch.quant.on) cents = (quantized(patch.root + cents / 100, patch.quant.notes) - patch.root) * 100;
          const ratio = 2 ** (cents / 1200) * (patch.a4 / 440);
          const reversed = patch.direction === 1 || (patch.direction === 2 && moving < 0) || (patch.direction === 3 && moving > 0) || (patch.direction === 4 && rs[3] < 0.5);
          const pos = clamp(v.position + (rs[4] - 0.5) * v.posRand, 0, 1) * (side.data.length - 1);
          const step = ratio * rate, span = (dur - 1) * step;
          // (A backwards grain covers the same stretch of the recording as a forwards one.)
          const grain = { at: start, age: 0, dur, p: reversed ? pos + span : pos, step: reversed ? -step : step, gain: gain * v.gLevel * (1 - rs[5] * v.levelRand), q: 0, qs: 0 };
          if (live) {
            // The oscillators already follow the keyboard, so their grains are not moved by it again.
            const own = 2 ** ((cents - keySemis * 100) / 1200);
            const back = clamp(dur * Math.max(1, own) + 4 + rs[6] * v.posRand * sr * 0.5, 4, RING - count - 4);
            grain.q = (write + start - back + 4 * RING) % RING;
            grain.qs = own;
          }
          side.grains.push(grain);
        }
        side.wait -= count / sr;
      }

      // The oscillators and noise: straight out, and into the ring the grains read.
      for (let i = 0; i < count; i++) {
        const a = v.o1Level > 0 || v.inOsc1 > 0 ? osc(phase1, d1, v.o1Shape, v.o1Pw) : 0;
        const b = v.o2Level > 0 || v.inOsc2 > 0 ? osc(phase2, d2, v.o2Shape, v.o2Pw) : 0;
        phase1 = frac(phase1 + d1); phase2 = frac(phase2 + d2);
        noisePhase += nStep;
        if (noisePhase >= 1) { noisePhase = frac(noisePhase); noise = rand() * 2 - 1; }
        direct[i] = (a * v.o1Level + b * v.o2Level + noise * v.nLevel) * 0.5;
        ring[(write + i) % RING] = (a * v.inOsc1 + b * v.inOsc2 + noise * v.inNoise) * 0.5;
      }

      const shape = tables[patch.envShape] || tables[3];
      mixed[0].set(direct); mixed[1].set(direct);
      sides.forEach((side, ch) => {
        const into = mixed[ch], data = side.data, len = data.length;
        let kept = 0;
        const inSample = v.inSample, last = len - 1;
        for (const g of side.grains) {
          // (Everything the loop needs in locals: this is where the time goes.)
          const from = g.at, end = Math.min(count, from + g.dur - g.age), dur = TABLE / g.dur, loud = g.gain, p0 = g.p, step = g.step;
          let age = g.age;
          if (!g.qs) {
            const amp = loud * inSample;
            for (let i = from; i < end; i++, age++) {
              const p = p0 + step * age;
              if (p >= 0 && p < last) { const k = p | 0; into[i] += (data[k] + (data[k + 1] - data[k]) * (p - k)) * shape[(age * dur) | 0] * amp; }
            }
          } else {
            const q0 = g.q, qs = g.qs;
            for (let i = from; i < end; i++, age++) {
              const p = p0 + step * age, q = (q0 + qs * age) % RING, j = q | 0;
              let s = ring[j] + (ring[(j + 1) % RING] - ring[j]) * (q - j);
              if (p >= 0 && p < last) { const k = p | 0; s += (data[k] + (data[k + 1] - data[k]) * (p - k)) * inSample; }
              into[i] += s * shape[(age * dur) | 0] * loud;
            }
          }
          g.age = age;
          g.at = 0;
          if (g.age < g.dur) side.grains[kept++] = g;
        }
        side.grains.length = kept;
      });
      write = (write + count) % RING;

      // Width, filters and the voice's level.
      const ramp = (level - amp) / count, serial = patch.routing !== 'parallel';
      for (let i = 0; i < count; i++) {
        const mid = (mixed[0][i] + mixed[1][i]) / 2;
        amp += ramp;
        for (let ch = 0; ch < 2; ch++) {
          const x = mid + (mixed[ch][i] - mid) * v.width;
          const y = serial ? filters[1].run(z[ch][1], filters[0].run(z[ch][0], x)) : filters[0].run(z[ch][0], x) + filters[1].run(z[ch][1], x);
          out[ch] = y * amp;
        }
        L[offset + i] += out[0] * 0.9;
        R[offset + i] += out[1] * 0.9;
      }
    }
    return { run, spec, level: () => amp };
  }

  // ------------------------------------------------------------------ effects
  function effects(sr) {
    const line = (s) => ({ d: new Float32Array(Math.ceil(s * sr) + 4), w: 0 });
    const write = (l, x) => { l.d[l.w] = x; l.w = (l.w + 1) % l.d.length; };
    const read = (l, back) => { let p = l.w - back; while (p < 0) p += l.d.length; const k = p | 0, f = p - k; return l.d[k % l.d.length] * (1 - f) + l.d[(k + 1) % l.d.length] * f; };
    const chorus = [line(0.05), line(0.05)], delays = [line(2.1), line(2.1)];
    let chPhase = 0, dLp = [0, 0], dHp = [0, 0];
    const diffusers = [0, 1].map((c) => [0.0047, 0.0036, 0.0127, 0.0093].map((t) => line(t * (1 + c * 0.07))));
    const TIMES = [0.0297, 0.0371, 0.0411, 0.0437, 0.0533, 0.0593, 0.0671, 0.0731];
    const tanks = TIMES.map((t) => line(t * 2.2)), damp = new Float64Array(8);
    const s = new Float64Array(8);
    return function run(patch, v, bpm, L, R, count) {
      if (patch.chOn) {
        const base = (patch.chMode ? 0.015 : 0.007) * sr, depth = (patch.chMode ? 0.007 : 0.0035) * v.chDepth * sr;
        for (let i = 0; i < count; i++) {
          chPhase = frac(chPhase + v.chRate / sr);
          const out = [L, R];
          for (let ch = 0; ch < 2; ch++) {
            const x = out[ch][i];
            write(chorus[ch], x);
            const wet = read(chorus[ch], base + depth * Math.sin(TAU * (chPhase + ch * (patch.chMode ? 0.25 : 0.5))) + 2);
            out[ch][i] = x + (wet - x) * v.chMix;
          }
        }
      }
      if (patch.dOn) {
        const time = (synced, div, ms) => clamp((synced ? (beatsOf(div) * 60) / bpm : ms / 1000) * sr, 8, delays[0].d.length - 4);
        const tl = time(patch.dSyncL, patch.dDivL, v.dTimeL), tr = time(patch.dSyncR, patch.dDivR, v.dTimeR);
        const lp = v.dColor < 0 ? 1 - Math.exp((-TAU * 18000 * (500 / 18000) ** -v.dColor) / sr) : 1;
        const hp = v.dColor > 0 ? 1 - Math.exp((-TAU * 20 * 100 ** v.dColor) / sr) : 0;
        for (let i = 0; i < count; i++) {
          const w = [read(delays[0], tl), read(delays[1], tr)], dry = [L[i], R[i]];
          for (let ch = 0; ch < 2; ch++) {
            dLp[ch] += (w[ch] - dLp[ch]) * lp;
            dHp[ch] += (dLp[ch] - dHp[ch]) * hp;
            const y = dLp[ch] - (hp ? dHp[ch] : 0);
            write(delays[ch], clamp(dry[ch] + y * v.dFeedback, -4, 4));
            w[ch] = y;
          }
          const mid = (w[0] + w[1]) / 2;
          L[i] = dry[0] + (mid + (w[0] - mid) * v.dWidth - dry[0]) * v.dMix;
          R[i] = dry[1] + (mid + (w[1] - mid) * v.dWidth - dry[1]) * v.dMix;
        }
      }
      if (patch.rOn) {
        const size = 0.4 + v.rSize * 1.7, g = 0.75 * v.rDiff;
        const fb = TIMES.map((t) => 10 ** ((-3 * t * size) / v.rDecay));
        const cut = v.rColor < 0 ? 16000 * (800 / 16000) ** -v.rColor : 16000;
        const lp = 1 - Math.exp((-TAU * cut) / sr), bright = Math.max(0, v.rColor);
        for (let i = 0; i < count; i++) {
          const dry = [L[i], R[i]], inn = [0, 0];
          for (let ch = 0; ch < 2; ch++) {
            let x = dry[ch];
            for (const a of diffusers[ch]) { const d = a.d[a.w], y = d - g * x; write(a, x + g * y); x = y; }
            inn[ch] = x;
          }
          let sum = 0;
          for (let k = 0; k < 8; k++) { const y = read(tanks[k], TIMES[k] * size * sr); damp[k] += (y - damp[k]) * lp; s[k] = damp[k] + (y - damp[k]) * bright; sum += s[k]; }
          // Each line fed from all the others (a Householder mix), so echoes multiply.
          for (let k = 0; k < 8; k++) write(tanks[k], inn[k & 1] * 0.6 + (s[k] - sum / 4) * fb[k]);
          const wl = (s[0] - s[2] + s[4] - s[6]) * 0.9, wr = (s[1] - s[3] + s[5] - s[7]) * 0.9;
          L[i] = dry[0] + (wl - dry[0]) * v.rMix;
          R[i] = dry[1] + (wr - dry[1]) * v.rMix;
        }
      }
    };
  }

  // How long (seconds) voices go on after their key is let go, and the effects after that.
  function tails(patch, bpm = 120) {
    let release = 0.02;
    for (const m of patch.mods) if (m.to === 'amp' && m.from[0] === 'e') { const e = Number(m.from[3]) - 1; release = Math.max(release, lasts(patch.envs[e], bpm, patch.values[`eScale${e + 1}`] || 1)); }
    const v = patch.values;
    const echo = patch.dOn ? Math.min(8, (Math.max(v.dTimeL, v.dTimeR) / 1000) * (v.dFeedback > 0.01 ? Math.log(0.01) / Math.log(Math.min(0.97, v.dFeedback)) : 1)) : 0;
    return { release, effects: echo + (patch.rOn ? v.rDecay : 0) };
  }

  // ------------------------------------------------------------------ the whole instrument
  const seedOf = (n, u) => (Math.imul(n.pitch + 1, 73856093) ^ Math.imul(Math.round(n.start * 960) + 1, 19349663) ^ Math.imul(u + 1, 83492791)) | 0;
  function engine(notes, patch, sr, bpm, offsetS, length, links = null) {
    patch = from(patch);
    const E = { patch, sr, bpm, links, DSP: links && (root.DSP || require('./dsp.js')) };
    const t = tails(patch, bpm), release = Math.round(t.release * sr), beat = (60 / bpm) * sr;
    const count = patch.unison ? clamp(patch.voices | 0, 1, MOST_VOICES) : 1;
    const specs = [];
    for (const n of notes) {
      const at = Math.max(0, Math.round(offsetS * sr + n.start * beat)), held = Math.round(n.length * beat);
      for (let u = 0; u < count; u++) specs.push({ note: n, at, held, to: at + held + release, seed: seedOf(n, u) });
    }
    specs.sort((a, b) => a.at - b.at);
    const fx = () => effects(sr);
    let playing = [], next = 0, run = fx(), pos = 0;
    const left = new Float32Array(BLOCK), right = new Float32Array(BLOCK);
    let used = BLOCK; // of the block already made
    const gainScale = count > 1 ? 1 / Math.sqrt(count) : 1;
    let outGain = null;

    function block() {
      left.fill(0); right.fill(0);
      while (next < specs.length && specs[next].at < pos + BLOCK) {
        const spec = specs[next++];
        if (spec.to <= pos) continue;
        if (playing.length >= MOST_VOICES) playing.shift();
        playing.push({ spec, v: null });
      }
      let kept = 0;
      for (const p of playing) {
        const skip = Math.max(0, p.spec.at - pos);
        if (!p.v) p.v = voice(E, p.spec);
        p.v.run(left, right, skip, pos + skip, BLOCK - skip);
        if (pos + BLOCK < p.spec.to) playing[kept++] = p;
      }
      playing.length = kept;
      for (let i = 0; i < BLOCK; i++) { left[i] *= gainScale; right[i] *= gainScale; }
      const src = (name) => patch.values[name] ?? 0;
      const v = controls(patch, src, 0, (m) => (FX_KEYS.includes(m.to) || m.to === 'gain') && FX_SOURCES.includes(m.from));
      if (links) for (const key of FX_KEYS) if (links[key]) v[key] = E.DSP.linkValue(links[key], v[key], pos, sr);
      run(patch, v, bpm, left, right, BLOCK);
      const g = v.gain;
      if (outGain === null) outGain = g;
      for (let i = 0; i < BLOCK; i++) {
        const k = outGain + ((g - outGain) * i) / BLOCK;
        for (const ch of [left, right]) { let y = ch[i] * k; if (y > 0.8 || y < -0.8) y = Math.sign(y) * (0.8 + 0.2 * Math.tanh((Math.abs(y) - 0.8) / 0.2)); ch[i] = y; }
      }
      outGain = g;
      pos += BLOCK;
      used = 0;
    }
    let at = 0; // the next sample the caller is expected to ask for
    function seek(to) {
      // Somewhere else in the song: the voices sounding there start afresh. The effects carry on, as a box would.
      playing = []; next = 0; used = BLOCK; outGain = null;
      pos = to;
      while (next < specs.length && specs[next].at < pos) { if (specs[next].to > pos) playing.push({ spec: specs[next], v: null }); next++; }
      if (playing.length > MOST_VOICES) playing = playing.slice(-MOST_VOICES);
      at = to;
    }
    return {
      // Adds what sounds in samples `from` to from + n of the song into L and R (R may be left out).
      mix(L, R, from, n) {
        if (from !== at) seek(from);
        for (let i = 0; i < n; i++) {
          if (used >= BLOCK) block();
          if (R) { L[i] += left[used]; R[i] += right[used]; } else L[i] += (left[used] + right[used]) / 2;
          used++;
        }
        at = from + n;
      },
      // A key let go: its notes end now.
      release(when) { for (const s of specs) if (s.at + s.held > when) { s.held = Math.max(1, when - s.at); s.to = s.at + s.held + release; } },
    };
  }

  // The notes as a recording of `length` samples, a piece at a time.
  function* work(notes, patch, sr, bpm, offsetS, length, links) {
    const e = engine(notes, patch, sr, bpm, offsetS, length, links), L = new Float32Array(length), R = new Float32Array(length), piece = 2048;
    for (let i = 0; i < length; i += piece) {
      const n = Math.min(piece, length - i);
      e.mix(L.subarray(i, i + n), R.subarray(i, i + n), i, n);
      yield;
    }
    return [L, R];
  }
  function render(...args) {
    const job = work(...args);
    let step;
    do step = job.next(); while (!step.done);
    return step.value;
  }

  // ------------------------------------------------------------------ factory presets
  // A preset: the recording it starts from, its knobs, its switches, and modulation on top of the usual.
  const adsr = (a, d, s, r) => ({ points: [{ t: 0, v: 0, c: 0 }, { t: a, v: 1, c: 0 }, { t: d, v: s, c: 0.3 }, { t: r, v: 0, c: 0.3 }], loopStart: 2, loopEnd: 2, mode: 'forward', sync: false });
  const sweep = (up, down) => ({ points: [{ t: 0, v: 0, c: 0 }, { t: up, v: 1, c: 0 }, { t: down, v: 0, c: 0 }], loopStart: 0, loopEnd: 2, mode: 'bounce', sync: false });
  const M = (from, to, amount) => ({ from, to, amount });
  const FACTORY = [];
  const preset = (group, name, sound, values, more = {}, mods = [], envs = []) => FACTORY.push({ group, name, make() {
    const p = fresh();
    Object.assign(p.values, values);
    Object.assign(p, JSON.parse(JSON.stringify(more)), { name, sound });
    p.mods.push(...mods.map((m) => ({ ...m })));
    envs.forEach((e, i) => { if (e) p.envs[i] = JSON.parse(JSON.stringify(e)); });
    return p;
  } });
  const space = { rOn: true }, wide = { rOn: true, chOn: true }, echo = { rOn: true, dOn: true };
  preset('Pads', 'Init', 'Harmonic sweep', {});
  preset('Pads', 'Late Sun', 'Harmonic sweep', { grains: 32, length: 690, grainsRand: 0.3, posRand: 0.12, position: 0.5, width: 0.8, o1Level: 0.35, o1Shape: 0, o1Tune: -12, rMix: 0.4, rDecay: 5 }, wide, [M('lfo2', 'position', 0.2)], [adsr(0.8, 1, 0.8, 1.8)]);
  preset('Pads', 'Choir in a Jar', 'Vowel pad', { grains: 40, length: 220, posRand: 0.2, tuneRand: 0.008, rMix: 0.45, rDecay: 6, chMix: 0.6 }, wide, [M('lfo1', 'position', 0.15)], [adsr(0.6, 0.8, 0.85, 1.5)]);
  preset('Pads', 'Slow Frost', 'Glass bells', { grains: 30, length: 500, grains: 24, position: 0.3, posRand: 0.25, f1Freq: 5000, rMix: 0.5, rDecay: 8, rColor: 0.3 }, { ...space, f1Type: 1, f1Poles: 4 }, [M('lfo2', 'f1Freq', 0.1), M('lfo1', 'position', 0.3)], [adsr(1.5, 1, 0.9, 3)]);
  preset('Pads', 'Unison Sky', 'Harmonic sweep', { grains: 25, length: 260, tuneRand: 0.006, width: 1, gFine: 0 }, { ...wide, unison: true, voices: 5 }, [M('trand', 'gFine', 0.12), M('trand', 'position', 0.3)], [adsr(0.5, 0.5, 0.8, 1.2)]);
  preset('Keys', 'Soft Mallet', 'Glass bells', { grains: 18, length: 240, position: 0.02, posRand: 0.01, rMix: 0.25 }, { ...space, envShape: 7 }, [], [adsr(0.002, 0.7, 0.15, 0.6)]);
  preset('Keys', 'Grain Piano', 'Breath and string', { grains: 60, length: 80, position: 0.2, posRand: 0.02, f1Freq: 900, rMix: 0.2 }, { ...space, f1Type: 1 }, [M('env2', 'f1Freq', 0.45), M('velocity', 'f1Freq', 0.2)], [adsr(0.003, 1.2, 0.2, 0.4), adsr(0.003, 0.5, 0.1, 0.3)]);
  preset('Keys', 'Dusty Organ', 'Harmonic sweep', { o1Level: 0.4, o1Shape: 0, o2Level: 0.2, o2Shape: 0, o2Tune: 12, grains: 35, length: 90, gLevel: 0.5, nLevel: 0.03, nColor: 0.4 }, { chOn: true }, [], [adsr(0.01, 0.1, 1, 0.1)]);
  preset('Bass', 'Sub Grain', 'Breath and string', { gTune: -1200, o1Level: 0.6, o1Tune: -12, o1Shape: 0, grains: 45, length: 60, posRand: 0.01, f1Freq: 700, f1Res: 0.2 }, { f1Type: 1, f1Poles: 4 }, [M('env2', 'f1Freq', 0.3)], [adsr(0.004, 0.3, 0.8, 0.15), adsr(0.001, 0.2, 0, 0.1)]);
  preset('Bass', 'Grit Reese', 'Harmonic sweep', { inSample: 0, inOsc1: 0.8, inOsc2: 0.8, o1Shape: 1, o2Shape: 1, o2Fine: 9, o1Tune: -12, o2Tune: -12, grains: 30, length: 150, f1Freq: 1200, f1Res: 0.35, width: 0.4 }, { f1Type: 1, f1Poles: 4 }, [M('lfo1', 'f1Freq', 0.12)], [adsr(0.01, 0.2, 0.9, 0.2)]);
  preset('Synth', 'Super Saw Cloud', 'Harmonic sweep', { inSample: 0, inOsc1: 1, o1Shape: 1, grains: 40, length: 180, tuneRand: 0.012, width: 1, gLevel: 0.7 }, wide, [], [adsr(0.05, 0.4, 0.8, 0.5)]);
  preset('Synth', 'Square Swarm', 'Harmonic sweep', { inSample: 0, inOsc2: 1, o2Shape: 0.5, grains: 70, length: 40, tuneRand: 0.03, f2Freq: 200 }, { f2Type: 3, dOn: true }, [M('lfo1', 'o2Pw', 0.3), M('lfo2', 'tuneRand', 0.02)], [adsr(0.01, 0.3, 0.6, 0.3)]);
  preset('Synth', 'Plucked Light', 'Glass bells', { grains: 12, length: 160, position: 0.01, o1Level: 0.3, o1Shape: 1, f1Freq: 600, f1Res: 0.3, dFeedback: 0.45 }, { ...echo, f1Type: 1, envShape: 7, dSyncL: true, dSyncR: true }, [M('env2', 'f1Freq', 0.6)], [adsr(0.001, 0.35, 0, 0.3), adsr(0.001, 0.2, 0, 0.2)]);
  preset('Textures', 'Weather Front', 'Breath and string', { inNoise: 0.7, nColor: 0.5, grains: 15, length: 800, posRand: 1, tuneRand: 0.3, width: 1, f1Freq: 1800, f1Res: 0.5, rMix: 0.6, rDecay: 9 }, { ...space, f1Type: 2, direction: 4 }, [M('lfo2', 'f1Freq', 0.25), M('lfo1', 'grains', 0.2)], [adsr(2, 1, 1, 3)]);
  preset('Textures', 'Backwards Garden', 'Glass bells', { grains: 10, length: 700, posRand: 0.6, position: 0.5, rMix: 0.5, rDecay: 6 }, { ...echo, direction: 1, envShape: 8 }, [M('lfo1', 'position', 0.4)], [adsr(0.4, 0.5, 0.9, 2)]);
  preset('Textures', 'In Key Rain', 'Glass bells', { grains: 22, length: 90, posRand: 0.8, tuneRand: 1, width: 1, rMix: 0.45, rDecay: 5, dFeedback: 0.5 }, { ...echo, envShape: 7, quant: { on: true, notes: [true, false, true, false, true, false, false, true, false, true, false, false] } }, [], [adsr(0.05, 0.5, 0.9, 1.5)]);
  preset('Textures', 'Shortwave', 'Vowel pad', { grains: 90, length: 14, posRand: 0.05, lengthRand: 0.5, f2Freq: 500, f1Freq: 4000, f1Res: 0.6 }, { f1Type: 2, f2Type: 3, envShape: 0, dOn: true }, [M('sh', 'position', 0.5), M('sh', 'f1Freq', 0.2)], []);
  preset('Textures', 'Orbit', 'Harmonic sweep', { grains: 35, length: 300, posRand: 0.03, width: 1, rMix: 0.4 }, { ...wide, direction: 2 }, [M('env2', 'position', 0.7)], [adsr(0.3, 0.5, 0.9, 1.5), sweep(3, 3)]);
  preset('Percussion', 'Tick Kit', 'Breath and string', { inNoise: 1, inSample: 0.4, grains: 8, length: 35, posRand: 0.7, gLevel: 1, rMix: 0.2 }, { ...space, envShape: 7 }, [M('velocity', 'length', 0.2)], [adsr(0.001, 0.12, 0, 0.08)]);
  preset('Percussion', 'Skin Hit', 'Breath and string', { nLevel: 0.5, nColor: 0.7, o1Level: 0.7, o1Shape: 0, o1Tune: -12, gLevel: 0.3, f1Freq: 300, f1Res: 0.3 }, { f1Type: 1 }, [M('env2', 'o1Tune', 0.4), M('env2', 'f1Freq', 0.5)], [adsr(0.001, 0.25, 0, 0.2), adsr(0.001, 0.07, 0, 0.05)]);
  preset('Rhythm', 'Pulse Bloom', 'Harmonic sweep', { grains: 40, length: 120, f1Freq: 500, f1Res: 0.4, lFreq1: 4 }, { ...echo, f1Type: 1, dSyncL: true, dSyncR: true, lfos: [{ sync: true, div: '1/8', bipolar: false, retrig: true }, { sync: true, div: '1/1', bipolar: true, retrig: false }] }, [M('lfo1', 'f1Freq', 0.5), M('lfo1', 'gLevel', -0.5), M('lfo2', 'position', 0.4)], []);
  preset('Rhythm', 'Step Stutter', 'Vowel pad', { grains: 50, length: 50, posRand: 0, shSmooth: 0 }, { dOn: true, sh: { source: 'random', sync: true, div: '1/16', retrig: true } }, [M('sh', 'position', 0.8), M('sh', 'gTune', 0.25)], [adsr(0.002, 0.1, 1, 0.1)]);

  const api = { FACTORY, from, sectionOf, PARAMS, P, SHAPES, DIRECTIONS, FILTERS, SOURCES, FX_SOURCES, FX_KEYS, DIVISIONS, fresh, ENV, MODS, BUILT: Object.keys(BUILT), builtin, prepare, detectRoot, parseTun,
    envAt, times, wave, controls, toUnit, fromUnit, tails, engine, work, render, quantized, tables };
  api.source = String(cloudModule); // for the audio thread
  if (typeof module !== 'undefined') module.exports = api;
  else root.Cloud = api;
})(this);
