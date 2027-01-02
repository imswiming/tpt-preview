// The eight-channel drum machine's sounds, patterns and presets. Every hit is made from scratch: an
// oscillator (with its pitch moved) and filtered noise, mixed, driven, equalised and panned. No
// recordings and no page code here.
(function beatSynthModule(root) {
  'use strict';

  const TAU = 2 * Math.PI, BASE = 36, OVER = 4, MOST = 32; // (a kit starts with eight sounds and takes up to MOST)
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const WAVES = ['Sine', 'Triangle', 'Saw', 'Square'], MODS = ['Falling', 'Wobble', 'Random', 'Envelope'], FILTERS = ['Low-pass', 'Band-pass', 'High-pass'], ENVS = ['Curved', 'Straight', 'Bursts'];

  const PLAIN = { wave: 0, freq: 110, mod: 0, modAmt: 0, modRate: 60, oA: 0, oD: 300, filt: 0, nFreq: 6000, nQ: 0.7, stereo: 0, nEnv: 0, nA: 0, nD: 200,
    mix: 0, dist: 0, eqF: 1000, eqG: 0, level: 0, pan: 0, choke: 0, vOsc: 0.5, vNoise: 0.5, vMod: 0, pitchEnv: 0, envs: 0,
    fm: 0, fmMode: 0, fmRatio: 2, fmHz: 200, fmA: 0, fmD: 300, fmWave: 0, fmFb: 0, fmFrom: 0, fmFromAmt: 3,
    // Starting late, and over again: `wait` ms before it sounds, `reps` times `gap` ms apart, getting
    // louder (`swell` above 0) or quieter (below) on the way. Rolls, ratchets, flams and rattles.
    wait: 0, reps: 1, gap: 60, swell: 0 };

  // -------------------------------------------------------------- a drawn pitch
  // `pitchEnv` is the points of a curve, [ms, semitones, bend, lfo], each starting the stretch up to
  // the next one (the last holds its pitch). An `lfo` swings about the stretch's line: { depth (st),
  // shape (an index of LFO_SHAPES), rate (Hz), beats (a note value instead, 0 for Hz) }.
  // (How a curve is read is dsp.js's `curves`, the same for every drawn curve there is.)
  const C = (root.DSP || require('./dsp.js')).curves;
  const { SHAPES: LFO_SHAPES, clean, brush, run: lfoRun, at: curveAt } = C;
  // Where the curve starts from for a sound that has none: its falling pitch, drawn.
  const startEnv = (c) => [[0, c.modAmt || 24, -0.5], [Math.max(5, Math.round(c.modRate || 60)), 0, 0]];
  // The other settings that can be drawn over a hit (pitch is `pitchEnv`). A curve is points as the
  // pitch's are, its values added to the knob (0 leaves it as set): channel.envs = { amp: points, ... }.
  // (`reach`: how far the drawing area shows to start with. A curve can go as far as it is drawn;
  // `most` only sets how finely the values of a small one are kept.)
  const ENV_TARGETS = [
    { key: 'amp', name: 'Amplitude', unit: 'dB', reach: 24, most: 60, depth: 6 },
    { key: 'noise', name: 'Noise level', unit: 'dB', reach: 24, most: 60, depth: 6 },
    { key: 'fm', name: 'FM amount', unit: '', reach: 10, most: 20, depth: 3 },
    { key: 'filter', name: 'Filter freq', unit: 'oct', reach: 4, most: 8, depth: 1 },
    { key: 'res', name: 'Filter Q', unit: 'oct', reach: 4, most: 5, depth: 1 },
    { key: 'drive', name: 'Distortion', unit: '', reach: 1, most: 1, depth: 0.3 },
    { key: 'pan', name: 'Pan', unit: '', reach: 1, most: 2, depth: 0.7 },
  ];
  // A layer with its drawn curves made sound.
  function cleaned(c) {
    const envs = c.envs && Object.fromEntries(Object.entries(c.envs).map(([k, v]) => [k, clean(v)]));
    return { ...c, ...(c.pitchEnv ? { pitchEnv: clean(c.pitchEnv) } : {}), ...(envs ? { envs } : {}) };
  }
  // Semitones `ms` into a hit. (`end`, ms: where the hit stops, for a last stretch's fade out.)
  const pitchAt = (points, ms, bpm = 120, end = undefined) => curveAt(points, ms, bpm, end);
  // Whether a sound's pitch moves in time with the BPM.
  const timed = (points) => !!points && points.some((p) => p[3] && (p[3].beats || (p[3].fadeBeats && (p[3].fadeIn || p[3].fadeOut))));
  const synced = (c) => (c.mod === 3 && timed(c.pitchEnv)) || Object.values(c.envs || {}).some(timed) || !!(c.layers && c.layers.some((l) => !l.sample && synced(l)));

  // -------------------------------------------------------------------- one hit
  // Halves the rate twice over, without what was above the new ceiling folding back.
  let taps = null;
  function lower(data) {
    if (!taps) {
      const mid = 48;
      taps = new Float64Array(2 * mid + 1);
      let sum = 0;
      for (let n = 0; n <= 2 * mid; n++) {
        const t = n - mid, cut = 0.9 / OVER, w = 0.42 - 0.5 * Math.cos((Math.PI * n) / mid) + 0.08 * Math.cos((TAU * n) / mid);
        sum += (taps[n] = (t ? Math.sin(Math.PI * cut * t) / (Math.PI * t) : cut) * w);
      }
      for (let n = 0; n <= 2 * mid; n++) taps[n] /= sum;
    }
    const mid = (taps.length - 1) / 2, out = new Float32Array(Math.floor(data.length / OVER));
    for (let i = 0; i < out.length; i++) {
      let s = 0;
      for (let n = 0, j = i * OVER - mid; n < taps.length; n++, j++) if (j >= 0 && j < data.length) s += taps[n] * data[j];
      out[i] = s;
    }
    return out;
  }

  // An envelope's height `t` seconds in: up over `a`, then away over `d` (ms).
  function envelope(kind, t, a, d) {
    const A = a / 1000, D = Math.max(0.001, d / 1000);
    if (kind === 2) { // three short bursts `a` ms apart, then the tail: a clap
      const gap = Math.max(0.002, A);
      return t < 3 * gap ? Math.exp((-(t % gap) / gap) * 4) : Math.exp((-(t - 3 * gap) / D) * 6.9);
    }
    if (t < A) return t / A;
    return kind === 1 ? Math.max(0, 1 - (t - A) / D) : Math.exp((-(t - A) / D) * 6.9);
  }

  const seconds = (c) => clamp(Math.max(c.mix < 1 ? (c.oA + c.oD) / 1000 : 0, c.mix > 0 ? (c.nA * (c.nEnv === 2 ? 3 : 1) + c.nD) / 1000 : 0) + 0.01, 0.02, 4);
  // A hit held longer than it rings stays at its peak for the difference (`extra` seconds), then
  // falls as it always does: time stands still at the end of the attack.
  const heldTime = (t, attack, extra) => (!extra || t <= attack ? t : Math.max(attack, t - extra));
  const holding = (channel, hold) => (hold ? clamp(hold - seconds(cleaned({ ...PLAIN, ...channel })), 0, 10) : 0);

  // The two sides of one hit of a channel, struck at `velocity` (0 to 1).
  // -------------------------------------------------------------- layers
  // A pad can hold several sounds at once. Its own settings are the first; `layers` are the rest:
  // synth ones (the same settings) and samples ({ sample: true, name, data, rate, tune (st),
  // start (0 to 1), attack and decay (ms, decay 0 for all of it), level (dB), pan }). `off` mutes
  // one, and `gone` says the first has been deleted.
  const SAMPLE = { sample: true, tune: 0, start: 0, attack: 0, decay: 0, level: 0, pan: 0 };
  function sampleHit(layer, velocity, sr, hold = 0) {
    const c = { ...SAMPLE, ...layer }, data = c.data || new Float32Array(0), soft = 1 - clamp(velocity, 0, 1);
    const SP = root.SamplePlay || require('./sampleplay.js');
    const extra = hold && c.decay > 0 ? clamp(hold - ((c.attack + c.decay) / 1000 + 0.01), 0, 10) : 0;
    if (!SP.plain(c) || (c.end ?? 1) < 1) return playedHit(SP, c, data, velocity, sr, extra, hold);
    const from = clamp(c.start, 0, 1) * data.length, step = (c.rate / sr) * 2 ** (c.tune / 12);
    const whole = Math.max(0, Math.floor((data.length - from) / step));
    const long = Math.max(1, Math.min(whole, 10 * sr, c.decay > 0 ? Math.round(((c.attack + c.decay) / 1000 + 0.01 + extra) * sr) : Infinity));
    const L = new Float32Array(long), R = new Float32Array(long), gain = 10 ** (c.level / 20) * (1 - 0.5 * soft);
    const left = Math.min(1, 1 - c.pan), right = Math.min(1, 1 + c.pan), fade = Math.round(0.004 * sr);
    for (let i = 0; i < long; i++) {
      const at = from + i * step, j = Math.floor(at), a = data[j] || 0, t = i / sr;
      const shape = c.decay > 0 ? envelope(0, heldTime(t, c.attack / 1000, extra), c.attack, c.decay) : Math.min(1, c.attack > 0 ? (t * 1000) / c.attack : 1);
      const v = (a + ((data[j + 1] ?? a) - a) * (at - j)) * shape * gain * Math.min(1, (long - i) / fade);
      L[i] = v * left;
      R[i] = v * right;
    }
    return { l: L, r: R };
  }
  // A sample layer with playback settings of its own. Looped, it goes on for as long as its attack and
  // decay (a second where the decay is all of it).
  function playedHit(SP, c, data, velocity, sr, extra = 0, hold = 0) {
    const s = { ...SP.DEFAULTS, ...c }, soft = 1 - clamp(velocity, 0, 1), ratio = 2 ** (c.tune / 12 + s.fine / 1200);
    const piece = data.length > 1 ? SP.piece(data, c.rate, clamp(c.start, 0, 1), clamp(c.end ?? 1, 0, 1), s, ratio) : new Float32Array(2);
    const read = SP.reader(piece, c.rate, s), step = (c.rate / sr) * ratio;
    const whole = s.loop ? (c.decay > 0 ? Infinity : Math.max(sr, Math.round(hold * sr))) : Math.max(1, Math.floor((piece.length - 1) / step));
    const long = Math.max(1, Math.min(whole, 10 * sr, c.decay > 0 ? Math.round(((c.attack + c.decay) / 1000 + 0.01 + extra) * sr) : Infinity));
    const L = new Float32Array(long), R = new Float32Array(long), gain = 10 ** (c.level / 20) * (1 - 0.5 * soft);
    const left = Math.min(1, 1 - c.pan), right = Math.min(1, 1 + c.pan);
    const fade = Math.max(1, Math.min(Math.round(0.004 * sr), long >> 2)), rise = s.tight ? Math.max(1, Math.min(Math.round(0.001 * sr), long >> 2)) : 1;
    for (let i = 0; i < long; i++) {
      const t = i / sr;
      const shape = c.decay > 0 ? envelope(0, heldTime(t, c.attack / 1000, extra), c.attack, c.decay) : Math.min(1, c.attack > 0 ? (t * 1000) / c.attack : 1);
      const v = read(i * step) * shape * gain * Math.min(1, (long - i) / fade, (i + 1) / rise);
      L[i] = v * left;
      R[i] = v * right;
    }
    return { l: L, r: R };
  }
  const layered = (c) => !!((c.layers && c.layers.length) || c.off || c.gone);
  function hit(channel, velocity, sr, seed = 1, bpm = 120, hold = 0) {
    if (!layered(channel)) return synthHit(channel, velocity, sr, seed, bpm, [], hold);
    const all = [channel, ...(channel.layers || [])], sources = all.filter((l) => !l.sample && !l.gone); // (a muted layer still modulates)
    const parts = all.map((l, i) => (l.off || l.gone ? null
      : l.sample ? sampleHit(l, velocity, sr, hold) : synthHit(l, velocity, sr, seed + i * 101, bpm, sources, hold))).filter(Boolean);
    const long = parts.reduce((n, p) => Math.max(n, p.l.length), 1), l = new Float32Array(long), r = new Float32Array(long);
    for (const p of parts) for (let i = 0; i < p.l.length; i++) { l[i] += p.l[i]; r[i] += p.r[i]; }
    return { l, r };
  }

  // (`dt`: how far round it goes in a sample, for rounding off the square's two jumps.)
  const round = (u, dt) => (u < dt ? u / dt + u / dt - (u / dt) ** 2 - 1 : u > 1 - dt ? ((u - 1) / dt) ** 2 + (u - 1) / dt + (u - 1) / dt + 1 : 0);
  const wave = (kind, p, dt) => {
    const u = p - Math.floor(p);
    if (kind === 3) return (u < 0.5 ? 1 : -1) + (dt > 0 ? round(u, dt) - round((u + 0.5) % 1, dt) : 0);
    return kind === 0 ? Math.sin(TAU * u) : kind === 1 ? 1 - 4 * Math.abs(((u + 0.25) % 1) - 0.5) : 2 * ((u + 0.5) % 1) - 1;
  };
  // A layer's oscillator, `long` samples' worth at OVER times the rate. It can be frequency
  // modulated (by moving its phase) by an oscillator of its own (`fm`) and by another layer's
  // (`fmFrom`, that layer's `lid`), which is worked out at the same rate, sample for sample.
  function oscillate(c, velocity, sr, bpm, long, next, sources, seen, over = OVER) {
    const soft = 1 - clamp(velocity, 0, 1), env = c.mod === 3 ? c.pitchEnv || startEnv(c) : null, envGain = 1 - c.vMod * soft;
    const fast = sr * over, raw = new Float32Array(long * over), amount = c.modAmt * (1 - c.vMod * soft);
    const source = c.fmFrom ? sources.find((l) => l.lid === c.fmFrom && !seen.has(l)) : null;
    let from = null;
    if (source) {
      let random = 17;
      const own = () => ((random = (random * 48271) % 2147483647) / 2147483647) * 2 - 1;
      from = oscillate({ ...cleaned({ ...PLAIN, ...source }), extra: c.extra }, velocity, sr, bpm, long, own, sources, new Set([...seen, source]));
    }
    let phase = 0, wobble = 0, target = 0, every = 0, modPhase = 0, last = 0;
    const fmEnv = c.envs && c.envs.fm;
    for (let i = 0; i < raw.length; i++) {
      const t = i / fast;
      let semis = 0;
      if (env) semis = envGain * pitchAt(env, t * 1000, bpm, (long * 1000) / sr);
      else if (c.mod === 0) semis = amount * Math.exp((-t / Math.max(0.001, c.modRate / 1000)) * 3);
      else if (c.mod === 1) semis = amount * Math.sin(TAU * c.modRate * t);
      else { if (i >= every) { target = next(); every += fast / Math.max(1, c.modRate); } wobble += (target - wobble) * Math.min(1, (TAU * c.modRate) / fast); semis = amount * wobble; }
      const step = clamp((semis ? c.freq * 2 ** (semis / 12) : c.freq) / fast, 0, 0.49);
      const p = phase;
      let shift = from ? (c.fmFromAmt * from[i]) / TAU : 0;
      if (c.fm > 0 || fmEnv) {
        const amount = fmEnv ? clamp(c.fm + pitchAt(fmEnv, t * 1000, bpm, (long * 1000) / sr), 0, 2000) : c.fm;
        // (Its own feedback goes round smoothed over two samples, or it breaks into noise.)
        const turn = c.fmMode ? clamp(c.fmHz / fast, 0, 0.49) : Math.min(0.49, step * c.fmRatio);
        const m = wave(c.fmWave, modPhase + (c.fmFb * 1.2 * last) / TAU, turn);
        last = (last + m) / 2;
        shift += (amount * m * envelope(0, heldTime(t, c.fmA / 1000, c.extra), c.fmA, c.fmD)) / TAU;
        modPhase = (modPhase + turn) % 1;
      }
      raw[i] = wave(c.wave, p + shift, step) * envelope(0, heldTime(t, c.oA / 1000, c.extra), c.oA, c.oD);
      phase = (p + step) % 1;
    }
    return raw;
  }

  // A sine that nothing modulates but a slow change of pitch has nothing to fold back, so it can be
  // made at the ordinary rate (several times quicker, and the same to hear).
  function plainSine(c, sr) {
    if (c.wave !== 0 || c.fm > 0 || c.fmFrom || (c.envs && c.envs.fm)) return false;
    let up = Math.abs(c.modAmt);
    if (c.mod === 3) up = Math.max(0, ...(c.pitchEnv || startEnv(c)).map((p) => p[1] + (p[3] ? Math.abs(p[3].depth) : 0)));
    else if (c.mod === 1 && c.modAmt && c.modRate > 40) return false;
    return c.freq * 2 ** (up / 12) < sr * 0.4;
  }

  function synthHit(channel, velocity, sr, seed, bpm, sources = [], hold = 0) {
    const c = { ...cleaned({ ...PLAIN, ...channel }), extra: holding(channel, hold) }, soft = 1 - clamp(velocity, 0, 1);
    const long = Math.round((seconds(c) + c.extra) * sr), L = new Float32Array(long), R = new Float32Array(long);
    const oscGain = Math.cos((c.mix * Math.PI) / 2) * (1 - c.vOsc * soft), noiseGain = Math.sin((c.mix * Math.PI) / 2) * (1 - c.vNoise * soft);
    let random = seed * 7919 + Math.round(c.freq * 13) + 17;
    const next = () => ((random = (random * 48271) % 2147483647) / 2147483647) * 2 - 1;
    // A drawn curve's value at sample i, or null where the setting has none.
    const ms = (long * 1000) / sr;
    const drawn = (key) => {
      const points = c.envs && c.envs[key];
      return points ? (i) => pitchAt(points, (i * 1000) / sr, bpm, ms) : null;
    };

    if (c.mix < 0.999) {
      const made = plainSine(c, sr) ? oscillate(c, velocity, sr, bpm, long, next, sources, new Set([channel]), 1)
        : lower(oscillate(c, velocity, sr, bpm, long, next, sources, new Set([channel])));
      for (let i = 0; i < long; i++) L[i] = R[i] = made[i] * oscGain;
    }

    if (c.mix > 0.001) {
      const g = Math.tan((Math.PI * Math.min(c.nFreq, sr * 0.45)) / sr), q = 1 / clamp(c.nQ, 0.3, 30), a1 = 1 / (1 + g * (g + q));
      // Louder when narrow, as a ringing filter is, but not without limit.
      const makeUp = c.filt === 1 ? Math.min(6, Math.sqrt(c.nQ) + 1) : 1;
      const sides = c.stereo ? [L, R] : [L];
      const loud = drawn('noise'), cut = drawn('filter'), ring = drawn('res');
      for (let side = 0; side < sides.length; side++) {
        let z1 = 0, z2 = 0;
        let g2 = g, q2 = q, a2 = a1, up = makeUp;
        for (let i = 0; i < long; i++) {
          if (cut || ring) {
            const Q = clamp(ring ? c.nQ * 2 ** ring(i) : c.nQ, 0.3, 30);
            g2 = Math.tan((Math.PI * clamp(cut ? c.nFreq * 2 ** cut(i) : c.nFreq, 10, sr * 0.45)) / sr);
            q2 = 1 / Q;
            a2 = 1 / (1 + g2 * (g2 + q2));
            if (c.filt === 1) up = Math.min(6, Math.sqrt(Q) + 1);
          }
          const x = next(), v3 = x - z2, band = a2 * z1 + a2 * g2 * v3, low = z2 + g2 * band;
          z1 = 2 * band - z1;
          z2 = 2 * low - z2;
          const y = (c.filt === 0 ? low : c.filt === 1 ? band * q2 * up : x - q2 * band - low) * envelope(c.nEnv, heldTime(i / sr, (c.nEnv === 2 ? 3 * Math.max(2, c.nA) : c.nA) / 1000, c.extra), c.nA, c.nD) * (loud ? noiseGain * 10 ** (loud(i) / 20) : noiseGain);
          sides[side][i] += y;
          if (!c.stereo) R[i] += y;
        }
      }
    }

    const drive = 1 + clamp(c.dist, 0, 1) ** 2 * 40, shape = drive > 1.001 ? (v) => Math.tanh(v * drive) / Math.tanh(drive) : (v) => v;
    // A bell for the equaliser.
    const w = (TAU * clamp(c.eqF, 20, sr * 0.45)) / sr, amp = 10 ** (c.eqG / 40), alpha = Math.sin(w) / 1.8;
    const a0 = 1 + alpha / amp, b0 = (1 + alpha * amp) / a0, b1 = (-2 * Math.cos(w)) / a0, b2 = (1 - alpha * amp) / a0, a2 = (1 - alpha / amp) / a0;
    const gain = 0.55 * 10 ** (c.level / 20), side = [Math.min(1, 1 - c.pan), Math.min(1, 1 + c.pan)], fade = Math.round(0.004 * sr);
    const amped = drawn('amp'), panned = drawn('pan'), driven = drawn('drive');
    const at = (v, i) => {
      if (!driven) return shape(v);
      const by = 1 + clamp(c.dist + driven(i), 0, 1) ** 2 * 40;
      return by > 1.001 ? Math.tanh(v * by) / Math.tanh(by) : v;
    };
    [L, R].forEach((data, s) => {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < long; i++) {
        const x = at(data[i], i), y = b0 * x + b1 * x1 + b2 * x2 - b1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        const across = panned ? clamp(s ? 1 + c.pan + panned(i) : 1 - c.pan - panned(i), 0, 1) : side[s];
        data[i] = y * gain * across * (amped ? 10 ** (amped(i) / 20) : 1) * Math.min(1, (long - i) / fade);
      }
    });
    return repeated(c, { l: L, r: R }, sr);
  }

  // A hit put off and gone over again, as `wait`, `reps`, `gap` and `swell` say (8 s at most).
  function repeated(c, one, sr) {
    const times = Math.round(clamp(c.reps, 1, 64)), start = Math.round((clamp(c.wait, 0, 2000) / 1000) * sr);
    if (times === 1 && !start) return one;
    const every = Math.round((clamp(c.gap, 1, 2000) / 1000) * sr), n = one.l.length;
    const long = Math.min(8 * sr, start + (times - 1) * every + n), l = new Float32Array(long), r = new Float32Array(long), fade = Math.round(0.004 * sr);
    for (let k = 0; k < times; k++) {
      const u = times > 1 ? k / (times - 1) : 1, g = c.swell >= 0 ? 1 - c.swell * (1 - u) : 1 + c.swell * u, at = start + k * every;
      for (let i = 0; i < n && at + i < long; i++) {
        const v = g * Math.min(1, (long - at - i) / fade);
        l[at + i] += v * one.l[i];
        r[at + i] += v * one.r[i];
      }
    }
    return { l, r };
  }

  // Hits already made, by what they were made from.
  const made = new Map();
  // (A layer's recording is told apart by which one it is.)
  const serials = new WeakMap();
  let serial = 0;
  const serialOf = (data) => { if (!serials.has(data)) serials.set(data, ++serial); return serials.get(data); };
  function cached(channel, velocity, sr, seed, bpm = 120, hold = 0) {
    const extra = layered(channel) ? JSON.stringify([channel.off, channel.gone, channel.lid, channel.layers], (k, v) => (ArrayBuffer.isView(v) ? `~${serialOf(v)}` : v)) : '';
    const key = `${sr}|${velocity}|${seed}|${synced(channel) ? bpm : ''}|${Object.keys(PLAIN).map((k) => (k === 'pitchEnv' || k === 'envs' ? JSON.stringify(channel[k]) : channel[k])).join(',')}|${extra}${hold ? `|h${Math.round(hold * 1000)}` : ''}`;
    let found = made.get(key);
    if (!found) {
      if (made.size > 160) made.delete(made.keys().next().value);
      made.set(key, (found = hit(channel, velocity, sr, seed, bpm, hold)));
    }
    return found;
  }
  const hitKey = (note) => `${note.pitch - BASE}:${Math.round((note.velocity === undefined ? 1 : note.velocity) * 10) / 10}`;

  // --------------------------------------------------------------------- sounds
  const SOUNDS = {};
  // [name, settings] by category.
  function add(category, rows) { SOUNDS[category] = rows.map(([name, set]) => ({ ...PLAIN, name, ...set })); }

  const kick = (freq, modAmt, modRate, oD, more) => ({ freq, modAmt, modRate, oD, ...more });
  add('Kicks', [
    ['Deep kick', kick(48, 30, 60, 480)], ['Punch kick', kick(55, 36, 35, 300, { dist: 0.25 })], ['Boom kick', kick(41, 24, 90, 1400)], ['Tight kick', kick(62, 40, 22, 160, { dist: 0.2 })],
    ['Driven kick', kick(50, 34, 45, 420, { dist: 0.75, eqF: 90, eqG: 4 })], ['Click kick', kick(58, 60, 9, 240, { mix: 0.12, filt: 2, nFreq: 3000, nD: 12 })],
    ['Sub kick', kick(36, 12, 120, 900)], ['Acoustic kick', kick(72, 14, 30, 260, { wave: 1, mix: 0.18, nFreq: 900, nD: 40 })], ['Techno kick', kick(46, 42, 55, 380, { dist: 0.55, eqF: 120, eqG: 5 })],
    ['Soft kick', kick(52, 18, 40, 320, { level: -3 })], ['Zap kick', kick(50, 72, 70, 350)], ['Lo-fi kick', kick(64, 28, 40, 220, { wave: 1, dist: 0.5, mix: 0.2, nFreq: 1500, nD: 60 })],
    ['Rumble kick', kick(44, 26, 50, 700, { mix: 0.3, filt: 0, nFreq: 180, nD: 650, dist: 0.3 })], ['Hard kick', kick(52, 48, 80, 520, { dist: 1, eqF: 1800, eqG: 6, level: -3 })],
  ]);
  const snare = (freq, mix, nFreq, nD, oD, more) => ({ freq, mix, filt: 2, nFreq, nD, oD, modAmt: 8, modRate: 20, ...more });
  add('Snares', [
    ['Tight snare', snare(190, 0.6, 2000, 160, 110)], ['Fat snare', snare(160, 0.55, 900, 300, 200, { dist: 0.3, eqF: 220, eqG: 4 })], ['Crack snare', snare(240, 0.7, 3500, 180, 70, { dist: 0.4 })],
    ['Brush snare', snare(180, 0.85, 4500, 320, 90, { nA: 25, filt: 1, nQ: 0.8, stereo: 1 })], ['Rim snare', snare(330, 0.35, 5000, 60, 60, { wave: 1 })],
    ['Trap snare', snare(210, 0.72, 1600, 260, 90, { stereo: 1, eqF: 6000, eqG: 4 })], ['Lo-fi snare', snare(175, 0.5, 1200, 170, 120, { filt: 1, nQ: 1.2, dist: 0.6 })],
    ['Big snare', snare(185, 0.66, 1100, 620, 180, { stereo: 1, nEnv: 1 })], ['Piccolo snare', snare(310, 0.6, 3000, 130, 90)], ['Noise snare', snare(200, 0.95, 1500, 220, 80)],
    ['Gated snare', snare(170, 0.6, 1000, 260, 180, { nEnv: 1, stereo: 1, dist: 0.5 })], ['Synth snare', snare(220, 0.45, 2500, 200, 180, { modAmt: 24, modRate: 45 })],
  ]);
  const clap = (nFreq, nD, more) => ({ mix: 1, filt: 1, nFreq, nQ: 1.4, nEnv: 2, nA: 11, nD, stereo: 1, ...more });
  add('Claps and snaps', [
    ['Room clap', clap(1200, 280)], ['Dry clap', clap(1500, 110, { stereo: 0 })], ['Wide clap', clap(1000, 420, { nA: 16 })], ['Sharp clap', clap(2400, 160, { nQ: 2 })],
    ['Dirty clap', clap(900, 220, { dist: 0.55 })], ['Finger snap', clap(2600, 70, { nA: 3, nQ: 4 })], ['Hand slap', clap(700, 90, { nA: 5 })], ['Crowd clap', clap(1400, 650, { nA: 24, nQ: 0.7 })],
  ]);
  const hat = (nFreq, nD, more) => ({ mix: 1, filt: 2, nFreq, nQ: 0.9, nD, choke: 1, level: -5, ...more });
  add('Closed hats', [
    ['Closed hat', hat(8000, 55)], ['Tick hat', hat(10000, 22)], ['Soft hat', hat(6000, 70, { nA: 3, level: -8 })], ['Metal hat', hat(9000, 70, { mix: 0.75, wave: 2, freq: 3180, oD: 60, mod: 1, modAmt: 30, modRate: 1400, eqF: 9000, eqG: 4 })],
    ['Thin hat', hat(11500, 45, { nQ: 2 })], ['Dirty hat', hat(5000, 60, { dist: 0.6 })], ['Wide hat', hat(8500, 65, { stereo: 1 })], ['Shaker hat', hat(7000, 90, { nA: 18, filt: 1, nQ: 1.5 })],
    ['Pedal hat', hat(4500, 80, { filt: 1, nQ: 1 })], ['Digital hat', hat(7000, 40, { mix: 0.6, wave: 2, freq: 5200, oD: 40, mod: 2, modAmt: 36, modRate: 2000 })],
  ]);
  add('Open hats and cymbals', [
    ['Open hat', hat(7500, 450, { nEnv: 1 })], ['Long hat', hat(8000, 900, { stereo: 1 })], ['Sizzle hat', hat(9500, 650, { nQ: 1.8, stereo: 1, eqF: 11000, eqG: 4 })],
    ['Metal open hat', hat(8000, 500, { mix: 0.7, wave: 2, freq: 2930, oD: 450, mod: 1, modAmt: 30, modRate: 1150 })],
    ['Crash', hat(4000, 2200, { choke: 0, stereo: 1, nA: 3, eqF: 8000, eqG: 3 })], ['Ride', hat(6000, 1400, { choke: 0, mix: 0.6, wave: 1, freq: 3400, oD: 900, mod: 1, modAmt: 7, modRate: 640, level: -8 })],
    ['Splash', hat(5500, 700, { choke: 0, stereo: 1 })], ['China', hat(3000, 1100, { choke: 0, stereo: 1, mix: 0.8, wave: 2, freq: 510, oD: 900, mod: 2, modAmt: 40, modRate: 1700, dist: 0.4 })],
    ['Reverse cymbal', hat(5000, 30, { choke: 0, stereo: 1, nA: 1100, level: -6 })], ['Ride bell', { freq: 1250, wave: 1, oD: 900, mod: 1, modAmt: 9, modRate: 1870, level: -9 }],
  ]);
  const tom = (freq, oD, more) => ({ freq, modAmt: 10, modRate: 90, oD, mix: 0.08, nFreq: 1200, filt: 0, nD: 60, ...more });
  add('Toms', [
    ['Floor tom', tom(75, 600)], ['Low tom', tom(105, 500)], ['Mid tom', tom(150, 420)], ['High tom', tom(210, 340)], ['Synth tom', tom(120, 450, { modAmt: 22, modRate: 160, mix: 0 })],
    ['Driven tom', tom(95, 450, { dist: 0.55 })], ['Tri tom', tom(130, 380, { wave: 1 })], ['Falling tom', tom(90, 800, { modAmt: 36, modRate: 420, mix: 0 })],
  ]);
  add('Percussion', [
    ['Rimshot', { freq: 440, wave: 1, oD: 45, mix: 0.3, filt: 1, nFreq: 2200, nD: 25 }], ['Cowbell', { wave: 2, freq: 560, oD: 280, mod: 1, modAmt: 6, modRate: 270, mix: 0.02, eqF: 900, eqG: 9, level: -6 }],
    ['Clave', { freq: 2400, oD: 70 }], ['Wood block', { freq: 900, wave: 1, oD: 70, modAmt: 6, modRate: 8 }], ['High conga', { freq: 330, oD: 220, modAmt: 5, modRate: 25 }], ['Low conga', { freq: 210, oD: 300, modAmt: 5, modRate: 30 }],
    ['High bongo', { freq: 520, oD: 140, modAmt: 7, modRate: 18 }], ['Low bongo', { freq: 380, oD: 170, modAmt: 7, modRate: 20 }], ['Triangle', { freq: 4200, oD: 1200, mod: 1, modAmt: 2, modRate: 1130, level: -10 }],
    ['Agogo', { freq: 850, wave: 1, oD: 300, mod: 1, modAmt: 5, modRate: 1320, level: -6 }], ['Cabasa', { mix: 1, filt: 1, nFreq: 6500, nQ: 2.5, nA: 12, nD: 70 }], ['Shaker', { mix: 1, filt: 2, nFreq: 6000, nA: 30, nD: 80, level: -6 }],
    ['Guiro', { mix: 1, filt: 1, nFreq: 3200, nQ: 6, nEnv: 2, nA: 28, nD: 120 }], ['Vibraslap', { mix: 1, filt: 1, nFreq: 2800, nQ: 12, nEnv: 2, nA: 45, nD: 500, stereo: 1 }],
    ['Timbale', { freq: 430, oD: 350, mix: 0.3, filt: 1, nFreq: 1800, nD: 120 }], ['Tabla', { freq: 180, oD: 380, modAmt: -7, modRate: 140, mix: 0.05, nFreq: 900, nD: 30 }],
  ]);
  add('Effects', [
    ['Laser', { freq: 180, modAmt: 60, modRate: 250, oD: 400, wave: 2, level: -6 }], ['Riser', { mix: 1, filt: 1, nFreq: 2500, nQ: 3, nA: 1500, nD: 40, stereo: 1 }], ['Downer', { freq: 60, modAmt: 48, modRate: 900, oD: 1400 }],
    ['Blip', { freq: 1200, oD: 60, wave: 1 }], ['Zap', { freq: 80, modAmt: 84, modRate: 60, oD: 160, dist: 0.3 }], ['Wobble', { freq: 160, mod: 1, modAmt: 18, modRate: 14, oD: 800 }],
    ['Static', { mix: 1, filt: 1, nFreq: 3000, nQ: 9, nD: 300, stereo: 1, dist: 0.7, level: -8 }], ['Vinyl tick', { mix: 1, filt: 2, nFreq: 2000, nD: 6, level: -6 }],
    ['Sonar', { freq: 900, oD: 1600, level: -8 }], ['Glitch', { freq: 420, mod: 2, modAmt: 48, modRate: 90, oD: 260, wave: 2, dist: 0.5, level: -8 }],
    ['Impact', { freq: 34, modAmt: 24, modRate: 200, oD: 2200, mix: 0.45, nFreq: 700, nD: 1500, stereo: 1, dist: 0.4 }], ['Air', { mix: 1, filt: 0, nFreq: 900, nA: 250, nD: 700, stereo: 1 }],
  ]);

  // A copy of a sound, its layers and drawn pitch its own, so that changing it leaves the list alone.
  const copy = (s) => ({ ...s, ...(s.pitchEnv ? { pitchEnv: JSON.parse(JSON.stringify(s.pitchEnv)) } : {}), ...(s.envs ? { envs: JSON.parse(JSON.stringify(s.envs)) } : {}), ...(s.layers ? { layers: s.layers.map((l) => (l.sample ? { ...l } : copy(l))) } : {}) });
  const sound = (name) => { for (const list of Object.values(SOUNDS)) { const found = list.find((s) => s.name === name); if (found) return copy(found); } return { ...PLAIN, name }; };
  // Kits: kick, snare, closed hat, open hat, clap, tom, percussion, effect.
  const KITS = Object.fromEntries(Object.entries({
    'Starter': 'Deep kick|Tight snare|Closed hat|Open hat|Room clap|Low tom|Rimshot|Blip',
    'Classic machine': 'Boom kick|Tight snare|Tick hat|Open hat|Room clap|Synth tom|Cowbell|Clave',
    'House': 'Punch kick|Big snare|Closed hat|Open hat|Wide clap|Mid tom|Shaker|Ride',
    'Techno': 'Techno kick|Noise snare|Metal hat|Metal open hat|Dry clap|Driven tom|Cabasa|Sonar',
    'Hard': 'Hard kick|Gated snare|Dirty hat|China|Dirty clap|Driven tom|Zap|Impact',
    'Trap': 'Boom kick|Trap snare|Tick hat|Long hat|Sharp clap|Falling tom|Finger snap|Riser',
    'Boom bap': 'Lo-fi kick|Lo-fi snare|Soft hat|Open hat|Hand slap|Low tom|Vinyl tick|Air',
    'Drum and bass': 'Tight kick|Crack snare|Thin hat|Sizzle hat|Sharp clap|High tom|Ride bell|Downer',
    'Acoustic': 'Acoustic kick|Fat snare|Pedal hat|Ride|Hand slap|Floor tom|Rimshot|Crash',
    'Brushes': 'Soft kick|Brush snare|Shaker hat|Ride|Finger snap|Low tom|Wood block|Splash',
    'Latin': 'Soft kick|Rimshot|Shaker hat|Cabasa|High conga|Low conga|Agogo|Guiro',
    'World hands': 'Sub kick|Tabla|Shaker hat|Triangle|High bongo|Low bongo|Timbale|Vibraslap',
    'Electro': 'Zap kick|Synth snare|Digital hat|Sizzle hat|Dry clap|Synth tom|Cowbell|Laser',
    'Lo-fi': 'Lo-fi kick|Lo-fi snare|Dirty hat|Open hat|Dirty clap|Tri tom|Vinyl tick|Static',
    'Minimal': 'Click kick|Rim snare|Tick hat|Metal open hat|Finger snap|Tri tom|Blip|Glitch',
    'Deep': 'Rumble kick|Rim snare|Soft hat|Long hat|Wide clap|Floor tom|Shaker|Air',
    'Glitch': 'Click kick|Noise snare|Digital hat|Reverse cymbal|Sharp clap|Falling tom|Wobble|Glitch',
    'Cinematic': 'Rumble kick|Big snare|Shaker hat|Crash|Crowd clap|Floor tom|Impact|Riser',
  }).map(([name, list]) => [name, () => list.split('|').map(sound)]));

  // ------------------------------------------------------------------- patterns
  // One string a channel, a character a step: x a hit, X an accented one, f a fill (several quick ones).
  const blankRow = () => ({ t: 0, a: 0, f: 0 });
  const blank = () => ({ len: 16, rows: Array.from({ length: 8 }, blankRow) });
  function pattern(lines) {
    const p = blank();
    lines.forEach((line, ch) => [...(line || '')].forEach((c, i) => {
      if (c === '.' || c === ' ') return;
      p.rows[ch].t |= 1 << i;
      if (c === 'X') p.rows[ch].a |= 1 << i;
      if (c === 'f') p.rows[ch].f |= 1 << i;
    }));
    if (lines[0]) p.len = lines[0].length;
    return p;
  }
  // kick | snare | closed hat | open hat | clap | tom | percussion | effect
  const PATTERNS = Object.fromEntries(Object.entries({
    'Four on the floor': ['X...X...X...X...', '................', '..x...x...x...x.', '................', '....X.......X...'],
    'House': ['X...X...X...X...', '................', 'x.x...x.x.x...x.', '..x...x...x...x.', '....X.......X...', '', '.x.x..x..x.x..x.'],
    'Techno drive': ['X...X...X...X...', '................', 'xx.xxx.xxx.xxx.x', '..x...x...x...x.', '....x.......x...', '..........x.....', '...x..x....x..x.'],
    'Electro': ['X......x..x.....', '....X.......X...', 'x.x.x.x.x.x.x.x.', '..............x.', '....x.......x..x', '', '..x.....x.......'],
    'Boom bap': ['X......x.x......', '....X.......X..x', 'x.x.x.x.x.x.x.x.', '', '....x.......x...'],
    'Trap': ['X......x..x.....', '........X.......', 'xxxxxxfxxxxxxfxf', '', '........x.......', '', '...x.......x....'],
    'Drum and bass': ['X.........x.....', '....X..x.x..X...', 'x.x.x.x.x.x.x.x.', '..............x.'],
    'Breakbeat': ['X.x.......xx....', '....X..x.x..X..x', 'x.x.x.x.x.x.x.x.', '', '', '', '.......x.......x'],
    'Funk': ['X..x....x.x..x..', '....X..x.x..X..x', 'xxxxxxxxxxxxxxxx', '.......x........'],
    'Disco': ['X...X...X...X...', '....X.......X...', 'x...x...x...x...', '..x...x...x...x.', '....x.......x...'],
    'Two step': ['X......x..x.....', '....X.......X...', '..x..x..x.x..x..', '', '....x.......x...'],
    'Reggaeton': ['X...X...X...X...', '...X..X....X..X.', 'x.x.x.x.x.x.x.x.'],
    'Afro': ['X.....x.X.....x.', '', 'x.xx.xx.x.xx.xx.', '', '....x.......x...', '..x..x....x..x..', 'x..x..x...x.x...'],
    'Half time': ['X.........x..x..', '........X.......', 'x.x.x.x.x.x.x.x.', '', '........x.......'],
    'Rock': ['X.......X.x.....', '....X.......X...', 'x.x.x.x.x.x.x.x.'],
    'Latin clave': ['X.......X.......', 'x..x..x...x.x...', 'x.x.x.x.x.x.x.x.', '', 'x...x.x...x..x..', '..x...xx..x...xx', 'x.x..x.x.x..x.x.'],
    'Minimal': ['X...X...X...X...', '', '..x...x...x...x.', '', '....x.......x...', '', '.......x......x.', '...........x....'],
    'Build up': ['X.X.X.X.XXXXffff', '....x...x.x.xfff', 'xxxxxxxxxxxxxxxx', '', '', '', '', 'x...............'],
    'Fill': ['X.....x.X.......', '....X...X.X.ffXX', 'x.x.x.x.........', '', '', '........x.x.x.x.'],
  }).map(([name, lines]) => [name, () => pattern(lines)]));

  const RATES = [['1/8', 0.5], ['1/8 triplet', 1 / 3], ['1/16', 0.25], ['1/16 triplet', 1 / 6], ['1/32', 0.125]];
  const fresh = () => ({
    channels: KITS.Starter(), mute: Array(8).fill(false), master: 0,
    seq: { patterns: Array.from({ length: 12 }, (_, i) => (i === 0 ? PATTERNS.House() : blank())), at: 0, chain: [0], rate: 2, swing: 0, fill: 4, loops: 4 },
  });

  // The notes the pattern chain makes, gone round `loops` times: channel n is MIDI note 36 + n.
  function notes(seq) {
    const rate = RATES[seq.rate][1], out = [];
    let at = 0;
    for (let loop = 0; loop < seq.loops; loop++) {
      for (const which of seq.chain) {
        const p = seq.patterns[which];
        for (let i = 0; i < p.len; i++) {
          const start = at + i * rate + (i % 2 ? seq.swing * rate * 0.5 : 0);
          p.rows.forEach((row, ch) => {
            if (!((row.t >> i) & 1)) return;
            // (A step stretched by hand is one hit held for that many steps.)
            const held = row.l && row.l[i];
            const many = !held && (row.f >> i) & 1 ? seq.fill : 1;
            for (let n = 0; n < many; n++) out.push({ pitch: BASE + ch, start: start + (n * rate) / many, length: held ? held * rate : (rate / many) * 0.9, velocity: (row.a >> i) & 1 ? 1 : 0.7, pat: which, ...(held ? { hold: true } : {}) });
          });
        }
        at += p.len * rate;
      }
    }
    return out;
  }

  // Part way from one set of sounds to another. What can't be part way changes in the middle.
  const RATIO = new Set(['freq', 'modRate', 'nFreq', 'nQ', 'eqF', 'oD', 'nD']), PICKED = new Set(['wave', 'mod', 'filt', 'stereo', 'nEnv', 'choke', 'pitchEnv', 'envs', 'fmMode', 'fmWave', 'fmFrom', 'reps']);
  const morph = (from, to, u) => from.map((a, ch) => {
    const b = to[ch] || a, out = { ...a, name: u < 0.5 ? a.name : b.name };
    for (const k of Object.keys(PLAIN)) {
      const x = a[k] ?? PLAIN[k], y = b[k] ?? PLAIN[k];
      out[k] = PICKED.has(k) ? (u < 0.5 ? x : y) : RATIO.has(k) ? x * (y / x) ** u : x + (y - x) * u;
    }
    // (Its other layers can't be slid between: they go with the nearer kit.)
    const near = u < 0.5 ? a : b;
    for (const k of ['layers', 'off', 'gone']) if (near[k] !== undefined) out[k] = near[k]; else delete out[k];
    return out;
  });

  // A new sound near `channel`, `far` 0 to 1 away. `rnd` gives 0 to 1.
  function vary(channel, far, rnd = Math.random) {
    const c = { ...channel }, by = () => (rnd() * 2 - 1) * far;
    for (const k of ['freq', 'modRate', 'nFreq', 'oD', 'nD', 'eqF']) c[k] = clamp(c[k] * 2 ** (by() * 1.5), 6, k === 'freq' ? 8000 : 16000);
    c.modAmt = clamp(c.modAmt + by() * 24, -96, 96);
    c.mix = clamp(c.mix + by() * 0.4, 0, 1);
    c.dist = clamp(c.dist + by() * 0.4, 0, 1);
    c.oD = Math.min(c.oD, 2500);
    c.nD = Math.min(c.nD, 2500);
    return c;
  }
  // Some steps of a pattern changed: hits added, taken away and accented.
  function alter(p, rnd = Math.random) {
    const out = { ...p, rows: p.rows.map((r) => ({ ...r })) };
    const used = out.rows.map((r, i) => (r.t ? i : -1)).filter((i) => i >= 0);
    const some = used.length ? used : [0, 1, 2];
    for (let n = 0; n < 5; n++) {
      const row = out.rows[some[Math.floor(rnd() * some.length)]], step = Math.floor(rnd() * p.len), bit = 1 << step;
      if (n === 4) row.a ^= bit; else if (step % 4 !== 0) row.t ^= bit;
    }
    return out;
  }

  // ------------------------------------------------------ a pattern's own sounds
  // A pattern with `own` on keeps changes to its sounds to itself, in `sounds` ({ channel: sound }).
  // Notes say which pattern made them (`pat`), so each is played with that pattern's.
  const ownSound = (seq, ch, pat) => { const p = seq && seq.patterns[pat]; return (p && p.own && p.sounds && p.sounds[ch]) || null; };

  // Every pattern with a row for each of `many` sounds.
  const widen = (p, many) => (p.rows.length >= many ? p : { ...p, rows: [...p.rows, ...Array.from({ length: many - p.rows.length }, blankRow)] });
  // The rows of a pattern from what its grid shows (`cells`, one list a sound): nothing past its
  // length, and nothing of a step whose note has since been taken out.
  const rowsShown = (cells) => cells.map((row) => {
    const out = blankRow(), held = {};
    row.forEach((c, i) => {
      if (!c.hit) return;
      out.t |= 1 << i;
      if (c.accent) out.a |= 1 << i;
      if (c.fill) out.f |= 1 << i;
      if (c.long > 1) held[i] = c.long;
    });
    if (Object.keys(held).length) out.l = held;
    return out;
  });
  // The drum notes of one time round a pattern, counted from its start.
  const inWindow = (notes, many, w) => notes.filter((n) => n.pitch >= BASE && n.pitch < BASE + many && n.start >= w.at - 1e-3 && n.start < w.at + w.size - 1e-3);
  const takeShown = (notes, many, w) => inWindow(notes, many, w).map(({ rep, ...n }) => ({ ...n, start: n.start - w.at }));
  // `notes` with each time round in `windows` holding `shown` and no other drum note.
  function putShown(notes, many, windows, shown, pat, allowed = () => true) {
    const gone = new Set(windows.flatMap((w) => inWindow(notes, many, w)));
    const added = windows.flatMap((w) => shown.filter((n) => n.start < w.size - 1e-3).map((n) => ({ ...n, start: w.at + n.start, pat })).filter((n) => allowed(n.start)));
    return [...notes.filter((n) => !gone.has(n)), ...added];
  }

  // The kit without sound `ch`, and the notes with it gone: those above move down one.
  function without(kit, notes, ch) {
    const keep = (list) => list.filter((_, i) => i !== ch);
    return {
      kit: { ...kit, channels: keep(kit.channels), mute: keep(kit.channels.map((_, i) => !!kit.mute[i])), seq: { ...kit.seq, patterns: kit.seq.patterns.map((p) => ({ ...p, rows: keep(widen(p, kit.channels.length).rows),
        ...(p.sounds ? { sounds: Object.fromEntries(Object.entries(p.sounds).filter(([n]) => Number(n) !== ch).map(([n, s]) => [Number(n) > ch ? n - 1 : n, s])) } : {}) })) } },
      notes: notes.filter((n) => n.pitch !== BASE + ch).map((n) => (n.pitch > BASE + ch && n.pitch < BASE + MOST ? { ...n, pitch: n.pitch - 1 } : n)),
    };
  }

  // ------------------------------------------------------- one sound, played by pitch
  // Sound `ch` of a kit as an instrument of its own (the 'Drum sound' instrument): as it is at `root`,
  // higher and shorter or lower and longer with the note. It keeps its number as the noise's seed, so
  // that it sounds at the root just as it did in the kit, and what each pattern changed in it.
  function single(kit, ch, root = 60) {
    const alone = (s) => ({ ...copy(s), choke: 0 });
    const from = kit.seq.patterns;
    const patterns = from.map((p) => ({ ...blank(), ...(p.own ? { own: true, sounds: p.sounds && p.sounds[ch] ? { 0: alone(p.sounds[ch]) } : {} } : {}) }));
    const plain = patterns.findIndex((p) => !p.own);
    return { root, seed: ch + 1, channels: [alone(kit.channels[ch])], mute: [false], master: kit.master || 0, seq: { ...kit.seq, patterns, at: Math.max(0, plain), chain: [0] } };
  }

  const api = { single, addSounds: add, ownSound, LFO_SHAPES, ENV_TARGETS, brush, clean, startEnv, pitchAt, lfoRun, seconds, synced, MOST, widen, rowsShown, takeShown, putShown, without, BASE, WAVES, MODS, FILTERS, ENVS, PLAIN, SAMPLE, SOUNDS, KITS, PATTERNS, RATES, sound, hit, cached, hitKey, seconds, blank, pattern, fresh, notes, morph, vary, alter };
  api.source = String(beatSynthModule);
  if (typeof module !== 'undefined') module.exports = api;
  else root.BeatSynth = api;
})(this);
