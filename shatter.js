// Shatterbox: a glitch effect worked from a step sequencer. Each effect has a lane; where a block sits in
// its lane, the sound goes through that effect. Scenes hold a whole pattern and its settings. No page code:
// the export and the audio thread both run this, and everything "random" comes from the scene's seed.
(function shatterModule(root) {
  'use strict';

  const TAU = 2 * Math.PI;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hash = (a, b = 0, c = 0) => {
    let t = (Math.imul((a | 0) ^ 0x5bd1e995, 1540483477) ^ Math.imul((b | 0) + 0x6d2b79f5, 461845907) ^ Math.imul((c | 0) + 0x27d4eb2f, 668265263)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = (seed) => { let k = 0; return () => hash(seed, k++, 9); };

  // Note lengths, in beats.
  const LENGTHS = [['1/1', 4], ['1/2', 2], ['1/4', 1], ['1/8 D', 0.75], ['1/4 T', 2 / 3], ['1/8', 0.5], ['1/16 D', 0.375], ['1/8 T', 1 / 3], ['1/16', 0.25], ['1/16 T', 1 / 6], ['1/32', 0.125], ['1/64', 0.0625], ['1/128', 0.03125]];
  const at = (name) => LENGTHS.findIndex((l) => l[0] === name);
  const beatsOf = (i) => LENGTHS[clamp(Math.round(i), 0, LENGTHS.length - 1)][1];

  // A setting: [key, label, least, most, start, unit] or, with a list of names, [key, label, names, start].
  const K = (key, label, min, max, start, unit = '') => ({ key, label, min, max, start, unit });
  const C = (key, label, names, start = 0) => ({ key, label, names, min: 0, max: names.length - 1, start, unit: '' });
  const NOTES = LENGTHS.map((l) => l[0]);
  const DIST = ['Soft', 'Hard', 'Razor', 'Fold', 'Shift', 'Rectify'], MODS = ['Chorus', 'Flanger', 'Phaser', 'FM', 'Ring'], STOPS = ['Stop', 'Start', 'Stop then start'], FILTERS = ['Off', 'Low pass', 'Band pass', 'High pass'];
  // Every effect has these after its own.
  const SHARED = [C('filter', 'Filter', FILTERS), K('cutoff', 'Cutoff', 0, 1, 0.7), K('res', 'Resonance', 0, 1, 0.2), K('mix', 'Mix', 0, 1, 1), K('pan', 'Pan', -1, 1, 0), K('level', 'Level', 0, 2, 1)];
  const MODULES = [
    ['randomizer', 'Randomizer', '#8b8f99', []],
    ['distortion', 'Distortion', '#d23c34', [C('mode', 'Mode', DIST), K('drive', 'Drive', 0, 1, 0.5), K('tone', 'Tone', 0, 1, 0.8)]],
    ['shuffler', 'Shuffler', '#d8651a', [C('slice', 'Slice', NOTES, at('1/8')), K('range', 'Reach back', 1, 16, 4), K('chance', 'Chance', 0, 1, 0.8), K('repeat', 'Repeats', 0, 1, 0.3), K('reverse', 'Reverses', 0, 1, 0.2)]],
    ['stretcher', 'Stretcher', '#c4a11c', [K('grain', 'Grain size', 5, 200, 60, ' ms'), K('speed', 'Speed', 0, 1, 0.25), K('jitter', 'Jitter', 0, 1, 0.1), K('pitch', 'Pitch', -12, 12, 0, ' st')]],
    ['reverser', 'Reverser', '#73941f', [C('length', 'Length', NOTES, at('1/4')), K('pitch', 'Pitch', -12, 12, 0, ' st')]],
    ['retrigger', 'Retrigger', '#149c4c', [C('slice', 'Slice', NOTES, at('1/16')), K('pitch', 'Pitch per repeat', -12, 12, 0, ' st'), K('speedup', 'Speed up', -1, 1, 0), K('decay', 'Fade per repeat', 0, 1, 0)]],
    ['gater', 'Gater', '#0f9a8a', [C('rate', 'Step', NOTES, at('1/16')), K('depth', 'Depth', 0, 1, 1), K('smooth', 'Smooth', 0, 1, 0.1), ...Array.from({ length: 8 }, (_, i) => K(`s${i + 1}`, `Step ${i + 1}`, 0, 1, i % 2 ? 0 : 1))]],
    ['delay', 'Delay', '#1191b8', [C('time', 'Time', NOTES, at('1/8 D')), K('feedback', 'Feedback', 0, 0.95, 0.45), K('damp', 'Damping', 0, 1, 0.3), K('pingpong', 'Ping pong', 0, 1, 0), K('smooth', 'Smoothing', 0, 1, 0.3), K('wet', 'Echo level', 0, 1, 0.7)]],
    ['lofi', 'Lofi', '#5c66b8', [K('bits', 'Bits', 1, 16, 8), K('rate', 'Sample rate', 0, 1, 0.45), K('fm', 'FM amount', 0, 1, 0), K('fmRate', 'FM rate', 0, 1, 0.3), K('noise', 'Noise', 0, 1, 0)]],
    ['tapestop', 'Tape Stop', '#8b46b8', [C('mode', 'Mode', STOPS), K('down', 'Down time', 0.05, 4, 1), K('up', 'Up time', 0.05, 1, 0.3), K('curve', 'Curve', 0.25, 4, 1)]],
    ['modulator', 'Modulator', '#b82f62', [C('mode', 'Mode', MODS), K('rate', 'Rate', 0, 1, 0.3), K('depth', 'Depth', 0, 1, 0.6), K('feedback', 'Feedback', 0, 0.95, 0.4)]],
  ].map(([id, name, colour, own]) => ({ id, name, colour, params: own.concat(id === 'randomizer' ? [] : SHARED) }));
  const BY = Object.fromEntries(MODULES.map((m) => [m.id, m]));
  const EFFECTS = MODULES.slice(1).map((m) => m.id);
  BY.randomizer.params = EFFECTS.map((id) => K(id, BY[id].name, 0, 1, 0.5));

  // ------------------------------------------------------------------ programs
  const settings = (id) => Object.fromEntries(BY[id].params.map((p) => [p.key, p.start]));
  const scene = () => ({ seed: 1, beats: 8, divisions: 2, loop: true, cells: Object.fromEntries(MODULES.map((m) => [m.id, []])), params: Object.fromEntries(MODULES.map((m) => [m.id, settings(m.id)])), order: [...EFFECTS], solo: null });
  const SCENES = 16;
  const fresh = () => ({ name: 'Init', mix: 1, pan: 0, volume: 1, trigger: 'host', quantize: 0, scene: 0, lock: false, source: '', scenes: [scene()], notes: [], bpm: 120, offset: 0 });
  const steps = (s) => Math.max(1, Math.round(s.beats * s.divisions));

  // ------------------------------------------------------------------ random, mutate
  function randomParams(id, R) {
    return Object.fromEntries(BY[id].params.map((p) => {
      if (p.names) return [p.key, p.key === 'filter' ? (R() < 0.7 ? 0 : 1 + Math.floor(R() * 3)) : Math.floor(R() * p.names.length)];
      if (p.key === 'mix') return [p.key, 0.7 + 0.3 * R()];
      if (p.key === 'level') return [p.key, 1];
      if (p.key === 'pan') return [p.key, R() < 0.8 ? 0 : (R() - 0.5)];
      return [p.key, p.min + (p.max - p.min) * R()];
    }));
  }
  function mutateParams(id, values, R, amount = 0.15) {
    return Object.fromEntries(BY[id].params.map((p) => {
      const v = values[p.key] ?? p.start;
      if (p.names) return [p.key, R() < amount / 2 ? Math.floor(R() * p.names.length) : v];
      return [p.key, clamp(v + (R() - 0.5) * 2 * amount * (p.max - p.min), p.min, p.max)];
    }));
  }
  // Blocks for one lane: about `fill` of it, in pieces of one to four steps that don't overlap.
  function randomCells(total, R, fill = 0.2) {
    const out = [];
    for (let i = 0; i < total;) {
      const length = Math.min(total - i, R() < 0.55 ? 1 : R() < 0.75 ? 2 : 4);
      if (R() < fill) out.push([i, length]);
      i += length;
    }
    return out;
  }
  function mutateCells(cells, total, R) {
    let out = cells.map((c) => [...c]).filter(() => R() > 0.1);
    out = out.map(([a, n]) => (R() < 0.2 ? [clamp(a + (R() < 0.5 ? -1 : 1), 0, total - n), n] : [a, n]));
    if (R() < 0.35) out.push([Math.floor(R() * total), 1]);
    return tidy(out, total);
  }
  // Blocks in order, inside the lane, the later one cutting the earlier where they would overlap.
  function tidy(cells, total) {
    const out = [];
    for (const [a, n] of cells.map(([a, n]) => [clamp(a, 0, total - 1), n]).sort((x, y) => x[0] - y[0])) {
      const last = out[out.length - 1];
      if (last && last[0] + last[1] > a) last[1] = a - last[0];
      if (last && last[1] < 1) out.pop();
      out.push([a, clamp(n, 1, total - a)]);
    }
    return out;
  }
  const mirror = (cells, total) => tidy(cells.map(([a, n]) => [total - a - n, n]), total);

  // ------------------------------------------------------------------ factory programs
  // A lane is written as text: x starts a block, - carries it on, anything else is a gap.
  function lane(text) {
    const out = [];
    [...text.replace(/\|/g, '')].forEach((ch, i) => {
      if (ch === 'x') out.push([i, 1]);
      else if (ch === '-' && out.length) out[out.length - 1][1]++;
    });
    return out;
  }
  function build(spec) {
    const s = scene();
    s.seed = spec.seed || 1;
    s.beats = spec.beats || 8;
    s.divisions = spec.divisions || 2;
    for (const [id, text] of Object.entries(spec.lanes || {})) s.cells[id] = tidy(lane(text), steps(s));
    for (const [id, values] of Object.entries(spec.set || {})) Object.assign(s.params[id], values);
    return s;
  }
  const FACTORY = [];
  const program = (group, name, ...specs) => FACTORY.push({ group, name, make() { return { ...fresh(), name, scenes: specs.map(build) }; } });
  program('Start', 'Init', {});
  program('Start', 'Tour of Effects', { lanes: {
    tapestop: 'x-..............', modulator: '..x-............', distortion: '....x-..........', shuffler: '......x-........', stretcher: '........x.......', reverser: '.........x......', retrigger: '..........x-....', gater: '............x...', delay: '.............x..', lofi: '..............x-' } });
  program('Breaks', 'Careful Stutter', { lanes: { randomizer: '......x.....x-..', retrigger: '..........xx--..', tapestop: 'x-......x-....x.', modulator: 'x.x-....x.......', shuffler: '....x.....x.....', distortion: '....x....x..x-..', reverser: '...x............', delay: '..............x-' } },
    { seed: 7, lanes: { retrigger: 'x.x.x.x.x.x.x-x-', gater: '....x---....x---', lofi: '........x-------' }, set: { retrigger: { slice: at('1/32'), pitch: 2 } } });
  program('Breaks', 'Shuffle Feet', { seed: 3, lanes: { shuffler: 'x---x---x---x---', reverser: '......x-......x-', gater: '........x.x.....' }, set: { shuffler: { slice: at('1/16'), range: 8 } } });
  program('Breaks', 'Last Bar Fill', { seed: 5, beats: 16, divisions: 1, lanes: { retrigger: '............x-..', tapestop: '..............x-', delay: '...........x....', stretcher: '.......x........' }, set: { retrigger: { slice: at('1/16'), speedup: 0.6 } } });
  program('Stutter', 'Machine Gun', { seed: 2, beats: 4, divisions: 4, lanes: { retrigger: '....x---....x-x-', gater: 'x-------........' }, set: { retrigger: { slice: at('1/64'), decay: 0.05 }, gater: { rate: at('1/32'), smooth: 0.02 } } });
  program('Stutter', 'Ratchet Up', { seed: 8, beats: 8, divisions: 2, lanes: { retrigger: 'x-------x-------' }, set: { retrigger: { slice: at('1/8'), speedup: 0.8, pitch: 1 } } });
  program('Stutter', 'Falling Pitch', { seed: 9, lanes: { retrigger: '....x---....x---', reverser: 'x-......x-......' }, set: { retrigger: { slice: at('1/16'), pitch: -2, decay: 0.08 } } });
  program('Space', 'Echo Throws', { seed: 4, lanes: { delay: '...x.......x..x.', reverser: '.......x-.......', modulator: 'x-------x-------' }, set: { delay: { feedback: 0.65, pingpong: 1, wet: 0.8 }, modulator: { mode: 0, mix: 0.6 } } });
  program('Space', 'Frozen Halls', { seed: 6, lanes: { stretcher: '....x---....x---', delay: '......x-......x-' }, set: { stretcher: { speed: 0.05, grain: 110, jitter: 0.25 } } });
  program('Lofi', 'Broken Radio', { seed: 11, lanes: { lofi: 'x---------------', gater: '......x.....x.x.', distortion: '....x-......x-..' }, set: { lofi: { bits: 6, rate: 0.3, noise: 0.08, filter: 2, cutoff: 0.55 }, distortion: { mode: 4, drive: 0.35 } } });
  program('Lofi', 'Eight Bit Mouth', { seed: 12, lanes: { lofi: 'x---x---x---x---', modulator: '..x-..x-..x-..x-' }, set: { lofi: { bits: 4, rate: 0.35, fm: 0.35, fmRate: 0.45 }, modulator: { mode: 4, rate: 0.55, mix: 0.5 } } });
  program('Lofi', 'Crunch Drop', { seed: 13, lanes: { distortion: '........x-------', tapestop: '......x-........' }, set: { distortion: { mode: 3, drive: 0.6, filter: 1, cutoff: 0.6, res: 0.5, level: 0.8 } } });
  program('Motion', 'Jet Lanes', { seed: 14, lanes: { modulator: 'x-------x-------', gater: '........x-------' }, set: { modulator: { mode: 1, rate: 0.25, depth: 0.9, feedback: 0.75 }, gater: { depth: 0.8, s1: 1, s2: 0.2, s3: 0.7, s4: 0, s5: 1, s6: 0, s7: 1, s8: 0.3 } } });
  program('Motion', 'Trance Gate', { seed: 15, beats: 4, divisions: 1, lanes: { gater: 'x---', delay: 'x---' }, set: { gater: { s1: 1, s2: 0, s3: 1, s4: 1, s5: 0, s6: 1, s7: 1, s8: 0 }, delay: { wet: 0.35, mix: 0.7 } } });
  program('Motion', 'Phase Sweep', { seed: 16, lanes: { modulator: 'x---------------', reverser: '......x-......x-' }, set: { modulator: { mode: 2, rate: 0.15, depth: 1, feedback: 0.6 } } });
  program('Chaos', 'Dice Roll', { seed: 21, beats: 8, divisions: 2, lanes: { randomizer: 'xxxxxxxxxxxxxxxx' } });
  program('Chaos', 'Sometimes', { seed: 34, lanes: { randomizer: '..x...x-..x..x-.' } });
  program('Chaos', 'Total Loss', { seed: 55, beats: 4, divisions: 4, lanes: { randomizer: 'x-xxx-x-xx--xxxx', shuffler: 'x---------------', gater: '........x---....' } });
  program('Tape', 'Power Cut', { seed: 17, beats: 8, divisions: 1, lanes: { tapestop: '...x...x' }, set: { tapestop: { down: 1 } } });
  program('Tape', 'Spin Back Up', { seed: 18, beats: 8, divisions: 1, lanes: { tapestop: '..x-..x-' }, set: { tapestop: { mode: 2, down: 0.6, up: 0.4 } } });

  // ------------------------------------------------------------------ the sound
  const RING = 1 << 19; // samples of each effect's input that are kept
  const MASK = RING - 1;

  // The blocks of a scene sounding at step `pos` (which may be part way through a step), by effect.
  function playing(s, pos, loopNumber) {
    const out = {}, total = steps(s);
    const find = (id) => (s.cells[id] || []).find(([a, n]) => pos >= a && pos < a + n && a < total);
    for (const id of EFFECTS) { const c = find(id); if (c) out[id] = c; }
    const dice = find('randomizer');
    if (dice) {
      // The randomizer picks one effect for each of its blocks, by their chances.
      const weights = s.params.randomizer, all = EFFECTS.reduce((t, id) => t + (weights[id] ?? 0.5), 0);
      let r = hash(s.seed, dice[0], loopNumber) * all;
      const id = EFFECTS.find((e) => (r -= weights[e] ?? 0.5) < 0) || EFFECTS[0];
      if (all > 0 && !out[id]) out[id] = dice;
    }
    if (s.solo && s.solo !== 'randomizer') for (const id in out) if (id !== s.solo) delete out[id];
    return out;
  }

  // One effect's state: what it has been fed, and what it is doing.
  function unit(id, sr) {
    const u = { id, ring: [new Float32Array(RING), new Float32Array(RING)], on: false, fade: 0, start: 0, lenS: 1, key: -1,
      read: 0, speed: 1, hold: [0, 0], phase: 0, fm: 0, lp: [0, 0], z: [[0, 0], [0, 0]], shuffle: null, ap: [new Float32Array(6), new Float32Array(6)], last: [0, 0], n: 0 };
    if (id === 'delay') { u.line = [new Float32Array(RING), new Float32Array(RING)]; u.time = 0; u.tone = [0, 0]; u.quiet = true; }
    if (id === 'modulator') u.line = [new Float32Array(1 << 14), new Float32Array(1 << 14)];
    return u;
  }
  const tap = (buf, i) => { const k = Math.floor(i), f = i - k; return buf[k & MASK] * (1 - f) + buf[(k + 1) & MASK] * f; };

  // What one effect makes of a sample. `w` is where this sample sits in the ring; x the input pair.
  function effect(u, v, x, w, sr, beat, seed, y) {
    const tau = w - u.start, ring = u.ring;
    switch (u.id) {
      case 'distortion': {
        const g = 1 + 30 * v.drive * v.drive, lp = 1 - Math.exp((-TAU * 200 * 100 ** v.tone) / sr), mode = Math.round(v.mode);
        for (let c = 0; c < 2; c++) {
          const d = x[c] * g;
          let o = mode === 0 ? Math.tanh(d) : mode === 1 ? clamp(d, -1, 1)
            : mode === 2 ? (Math.abs(d) < 0.3 ? d : Math.sign(d) * (1 - ((Math.abs(d) * 7) % 1) * 0.5))
              : mode === 3 ? Math.sin((d * Math.PI) / 2)
                : mode === 4 ? ((((d + 0.5 * v.drive + 1) % 2) + 2) % 2) - 1 : Math.abs(Math.tanh(d)) * 2 - 0.6;
          if (!x[c]) o = 0;
          u.lp[c] += (o / Math.sqrt(1 + v.drive * 2) - u.lp[c]) * lp;
          y[c] = u.lp[c];
        }
        return;
      }
      case 'shuffler': {
        const len = Math.max(64, Math.round(beatsOf(v.slice) * beat)), k = Math.floor(tau / len), into = tau % len;
        if (!u.shuffle || u.shuffle.k !== k) {
          const before = u.shuffle, roll = hash(seed, u.start / 16, k);
          let back = 0, reverse = false;
          if (before && roll < v.repeat) { back = before.back + 1; reverse = before.reverse; }
          else if (hash(seed, k, 3) < v.chance) back = 1 + Math.floor(hash(seed, k, 5) * Math.round(v.range));
          if (hash(seed, k, 7) < v.reverse) { reverse = true; back = Math.max(1, back); }
          u.shuffle = { k, back: Math.min(back, Math.floor((RING - len) / len) - 1), reverse };
        }
        const { back, reverse } = u.shuffle, from = u.start + k * len - back * len, edge = Math.min(1, into / 96, (len - into) / 96);
        const p = reverse ? from + len - 1 - into : from + into;
        for (let c = 0; c < 2; c++) y[c] = ring[c][p & MASK] * (back ? edge : 1);
        return;
      }
      case 'stretcher': {
        const size = Math.max(64, Math.round((v.grain / 1000) * sr)), hop = size >> 1, ratio = 2 ** (v.pitch / 12);
        y[0] = y[1] = 0;
        for (let g = 0; g < 2; g++) {
          const n = Math.floor((tau - g * hop) / size), age = tau - g * hop - n * size;
          // (The sound it stretches begins one grain before the block, so it is all there to be read.)
          const from = u.start - size * Math.max(1, ratio) + (n * size + g * hop) * v.speed - hash(seed, n, g) * v.jitter * size * 4;
          const env = Math.sin((Math.PI * age) / size) ** 2, p = Math.min(w, from + age * ratio);
          for (let c = 0; c < 2; c++) y[c] += tap(ring[c], p + RING) * env;
        }
        return;
      }
      case 'reverser': {
        const len = Math.max(64, Math.round(beatsOf(v.length) * beat)), k = Math.floor(tau / len), into = tau % len, ratio = 2 ** (v.pitch / 12);
        const p = u.start + k * len - 1 - ((into * ratio) % len), edge = Math.min(1, into / 96, (len - into) / 96);
        for (let c = 0; c < 2; c++) y[c] = tap(ring[c], p + RING) * edge;
        return;
      }
      case 'retrigger': {
        const base = Math.max(32, beatsOf(v.slice) * beat);
        if (tau === 0) { u.n = 0; u.read = 0; u.hold[0] = base; }
        const len = u.hold[0], rate = 2 ** ((v.pitch * u.n) / 12);
        const edge = Math.min(1, u.n ? u.read / 48 : 1, (len - u.read) / 48), gain = (1 - v.decay) ** u.n;
        for (let c = 0; c < 2; c++) {
          // The first time round is the sound itself; after that, the slice again.
          const p = u.n ? u.start + ((u.read * rate) % base) : w;
          y[c] = tap(ring[c], p) * edge * gain;
        }
        u.read++;
        if (u.read >= len) { u.read = 0; u.n++; u.hold[0] = Math.max(32, len * (1 - v.speedup * 0.25)); }
        return;
      }
      case 'gater': {
        const len = Math.max(32, beatsOf(v.rate) * beat), k = Math.floor(tau / len);
        const want = 1 - v.depth * (1 - v[`s${(k % 8) + 1}`]);
        if (tau === 0) u.hold[1] = want;
        u.hold[1] += (want - u.hold[1]) * (1 - Math.exp(-1 / (sr * (0.0005 + v.smooth * 0.03))));
        for (let c = 0; c < 2; c++) y[c] = x[c] * u.hold[1];
        return;
      }
      case 'lofi': {
        const every = sr / (500 * 90 ** v.rate), levels = 2 ** (v.bits - 1);
        u.phase += 1;
        u.fm += (20 * 250 ** v.fmRate) / sr;
        const wobble = v.fm ? v.fm * 200 * (1 + Math.sin(TAU * u.fm)) : 0;
        if (tau === 0 || u.phase >= every) {
          u.phase = tau === 0 ? 0 : u.phase - every;
          const noise = (hash(seed, w, 1) * 2 - 1) * v.noise * 0.3;
          for (let c = 0; c < 2; c++) u.hold[c] = Math.round((tap(ring[c], w - wobble + RING) + noise) * levels) / levels;
        }
        y[0] = u.hold[0]; y[1] = u.hold[1];
        return;
      }
      case 'tapestop': {
        const len = u.lenS, mode = Math.round(v.mode), down = v.down * len, up = v.up * len;
        if (tau === 0) u.read = w;
        let speed = 1;
        if (mode === 0) speed = Math.max(0, 1 - tau / down) ** v.curve;
        else if (mode === 1) speed = Math.min(1, tau / up) ** v.curve;
        else speed = tau > len - up ? clamp((tau - (len - up)) / up, 0, 1) ** v.curve : Math.max(0, 1 - tau / Math.min(down, len - up)) ** v.curve;
        const quiet = Math.min(1, speed * 8);
        for (let c = 0; c < 2; c++) y[c] = tap(ring[c], u.read) * quiet;
        u.read = Math.min(w, u.read + speed);
        return;
      }
      case 'modulator': {
        const mode = Math.round(v.mode);
        u.phase += (mode === 3 || mode === 4 ? 20 * 100 ** v.rate : 0.05 * 160 ** v.rate) / sr;
        u.phase %= 1;
        for (let c = 0; c < 2; c++) {
          const osc = Math.sin(TAU * (u.phase + c * 0.25)), line = u.line[c], size = line.length - 1;
          if (mode === 4) { y[c] = x[c] * osc * (0.5 + v.depth) + x[c] * (1 - v.depth) * 0.3; continue; }
          if (mode === 2) {
            const f = 200 * 2 ** (v.depth * 4 * (0.5 + 0.5 * osc)), a = (1 - Math.tan((Math.PI * f) / sr)) / (1 + Math.tan((Math.PI * f) / sr));
            let s = x[c] + u.last[c] * v.feedback;
            for (let k = 0; k < 6; k++) { const o = -a * s + u.ap[c][k]; u.ap[c][k] = s + a * o; s = o; }
            u.last[c] = s;
            y[c] = (x[c] + s) * 0.6;
            continue;
          }
          const ms = mode === 0 ? 15 + 6 * v.depth * osc : mode === 1 ? 0.3 + 4 * v.depth * (1 + osc) : 0.2 + 1.5 * v.depth * (1 + Math.sin(TAU * u.phase));
          const p = w - (ms / 1000) * sr + line.length * 64, k = Math.floor(p), f = p - k;
          const wet = line[k & size] * (1 - f) + line[(k + 1) & size] * f;
          line[w & size] = x[c] + (mode === 1 ? wet * v.feedback : mode === 0 ? wet * v.feedback * 0.3 : 0);
          y[c] = mode === 3 ? wet : (x[c] + wet) * 0.65;
        }
        return;
      }
    }
  }

  function stream(sr) {
    const units = new Map(), y = [0, 0], x = [0, 0], wet = [0, 0];
    let pos = 0, master = null;
    const unitOf = (id) => units.get(id) || units.set(id, unit(id, sr)).get(id);
    // Which scene is sounding at time t (seconds), and where its pattern began.
    function sceneAt(p, t) {
      if (p.trigger === 'host' || !p.trigger) return { s: p.scenes[clamp(p.scene | 0, 0, p.scenes.length - 1)], from: p.offset || 0 };
      let found = null;
      for (const n of p.notes || []) {
        if (n.at > t) break;
        if (p.trigger === 'latch' || t < n.end) found = n;
      }
      if (!found) return null;
      return { s: p.scenes[clamp(p.lock ? p.scene : found.scene, 0, p.scenes.length - 1)], from: found.at };
    }
    function process(p, l, r, made) {
      if (p.time !== undefined) {
        const to = Math.round(p.time * sr);
        if (Math.abs(to - pos) > 2) { units.clear(); pos = to; }
      }
      const out = made || [new Float32Array(l.length), new Float32Array(l.length)];
      const beat = (60 / (p.bpm || 120)) * sr;
      for (let from = 0; from < l.length; from += 32) {
        const n = Math.min(32, l.length - from), t = pos / sr, now = sceneAt(p, t);
        let cells = {}, s = null, step = 0;
        if (now && now.s) {
          s = now.s;
          step = beat / s.divisions;
          const total = steps(s);
          let q = (pos - now.from * sr) / step;
          const round = Math.floor(q / total);
          if (s.loop) q -= round * total;
          if (q >= 0 && q < total) {
            cells = playing(s, q, s.loop ? round : 0);
            for (const id in cells) cells[id] = { cell: cells[id], began: pos - Math.round((q - cells[id][0]) * step), key: cells[id][0] + total * 4096 * (s.loop ? round : 0) };
          }
        }
        // Every effect the program uses keeps listening, so it has something to reach back into.
        const wanted = new Set();
        for (const each of p.scenes) {
          for (const id of EFFECTS) if (each.cells[id] && each.cells[id].length) wanted.add(id);
          if (each.cells.randomizer && each.cells.randomizer.length) for (const id of EFFECTS) wanted.add(id);
        }
        const order = (s ? s.order : EFFECTS).filter((id) => wanted.has(id));
        for (const id of order) {
          const u = unitOf(id), on = cells[id];
          if (on) {
            if (!u.on || u.key !== on.key) { u.start = Math.max(0, on.began); u.key = on.key; u.lenS = Math.max(64, Math.round(on.cell[1] * step)); u.lp[0] = u.lp[1] = 0; u.shuffle = null; u.phase = 0; u.begun = false; }
            u.on = true;
            u.v = s.params[id];
            u.seed = s.seed + EFFECTS.indexOf(id) * 101;
          } else u.on = false;
        }
        const rise = 1 / (sr * 0.003);
        for (let i = 0; i < n; i++) {
          const w = pos + i, k = from + i;
          x[0] = l[k]; x[1] = r[k];
          for (const id of order) {
            const u = unitOf(id);
            u.ring[0][w & MASK] = x[0]; u.ring[1][w & MASK] = x[1];
            const live = u.on && w >= u.start;
            if (!live && u.fade <= 0 && !(u.line && id === 'delay' && !u.quiet)) continue;
            u.fade = clamp(u.fade + (live ? rise : -rise), 0, 1);
            const v = u.v;
            if (id === 'delay') {
              // Fed while its block lasts; the echoes go on after it.
              const want = clamp(beatsOf(v.time) * beat, 16, RING - 2);
              u.time = u.time ? u.time + (want - u.time) * (1 - Math.exp(-1 / (sr * (0.001 + v.smooth * 0.3)))) : want;
              const a = tap(u.line[0], w - u.time + RING), b = tap(u.line[1], w - u.time + RING);
              const lp = 1 - Math.exp((-TAU * 18000 * (600 / 18000) ** v.damp) / sr);
              u.tone[0] += (a - u.tone[0]) * lp; u.tone[1] += (b - u.tone[1]) * lp;
              const into = [x[0] * u.fade, x[1] * u.fade], cross = v.pingpong >= 0.5;
              u.line[0][w & MASK] = (cross ? (into[0] + into[1]) / 2 + u.tone[1] * v.feedback : into[0] + u.tone[0] * v.feedback);
              u.line[1][w & MASK] = (cross ? u.tone[0] * v.feedback : into[1] + u.tone[1] * v.feedback);
              if (live) u.quiet = false;
              else if ((w & 4095) === 0) u.quiet = u.line[0].every((q) => Math.abs(q) < 1e-4) && u.line[1].every((q) => Math.abs(q) < 1e-4);
              y[0] = a * v.wet; y[1] = b * v.wet;
              shared(u, v, y, sr);
              x[0] += y[0] * v.mix; x[1] += y[1] * v.mix;
              continue;
            }
            if (live && !u.begun) { u.begun = true; u.start = w; }
            effect(u, v, x, w, sr, beat, u.seed, y);
            shared(u, v, y, sr);
            const m = v.mix * u.fade;
            x[0] += (y[0] - x[0]) * m; x[1] += (y[1] - x[1]) * m;
          }
          // The whole program's mix, pan and volume.
          if (!master) master = [p.mix, p.pan, p.volume];
          master[0] += (p.mix - master[0]) * 0.002; master[1] += (p.pan - master[1]) * 0.002; master[2] += (p.volume - master[2]) * 0.002;
          const pan = master[1], vol = master[2];
          wet[0] = l[k] + (x[0] - l[k]) * master[0]; wet[1] = r[k] + (x[1] - r[k]) * master[0];
          out[0][k] = wet[0] * vol * Math.min(1, 1 - pan);
          out[1][k] = wet[1] * vol * Math.min(1, 1 + pan);
        }
        pos += n;
      }
      return out;
    }
    return { process };
  }

  // Each effect's own filter, pan and level, on what it made.
  function shared(u, v, y, sr) {
    const type = Math.round(v.filter);
    if (type) {
      const g = Math.tan((Math.PI * Math.min(sr * 0.45, 40 * 450 ** v.cutoff)) / sr), k = 2 - 1.9 * v.res, a = 1 / (1 + g * (g + k));
      for (let c = 0; c < 2; c++) {
        const z = u.z[c], v3 = y[c] - z[1], v1 = a * z[0] + g * a * v3, v2 = z[1] + g * v1;
        z[0] = 2 * v1 - z[0]; z[1] = 2 * v2 - z[1];
        y[c] = type === 1 ? v2 : type === 2 ? v1 * k : y[c] - k * v1 - v2;
      }
    }
    y[0] *= v.level * Math.min(1, 1 - v.pan);
    y[1] *= v.level * Math.min(1, 1 + v.pan);
  }

  // A whole recording (one or two channels) through a program, from its start.
  function apply(track, sr, p) {
    const l = track[0], r = track[1] || track[0], out = stream(sr).process({ ...p, time: undefined }, l, r);
    return out;
  }

  const api = { MODULES, EFFECTS, BY, LENGTHS, SCENES, FACTORY, fresh, scene, settings, steps, tidy, mirror, lane, randomParams, mutateParams, randomCells, mutateCells, rng, playing, stream, apply };
  api.source = String(shatterModule); // for the audio thread
  if (typeof module !== 'undefined') module.exports = api;
  else root.Shatter = api;
})(this);
