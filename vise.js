// Vise: a compressor with styles, a shaped side chain, parallel mixing and optional saturation.
// No page code: the export and the audio thread both run this.
//
// The order of things:  in gain/balance -> (saturation "before") -> detector: side chain -> EQ ->
// level -> curve -> timing -> gain on the delayed sound -> (saturation "after") -> wet/dry -> out.
// A stream is late by `latency(p, sr)` (look-ahead plus the oversampling filters); `apply` takes
// that off again.
//
// The constants in STYLES are first guesses by design, not measurements of any other product.
// `p.tune` overrides any of them, which is what vsthost/vise_fit.js adjusts.
(function viseModule(root) {
  'use strict';

  const TAU = 2 * Math.PI;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const gainOf = (v) => 10 ** (v / 20);
  const dbOf = (v) => 20 * Math.log10(v + 1e-12);

  const FLOOR_DB = -70; // lifting styles leave anything quieter than this alone
  const OS_HALF = 16; // each oversampling filter delays this many samples of the song
  const INF_RATIO = 100; // a ratio at or above this is "infinity"

  // knee: added to the knob. attack/release: how much the knobs' times are stretched. rms: how long
  // the detector averages (0 = each peak). back: listens to its own output. program: how much of the
  // reduction lets go slowly. slowness: how much slower that part is. ratio: scales the ratio's
  // slope. grow: the ratio rises the further over the threshold the sound is.
  const S = (name, more) => ({ name, mode: 'down', knee: 0, attack: 1, release: 1, rms: 0, back: 0, program: 0, slowness: 6, ratio: 1, grow: 0, offset: 0, ...more });
  const STYLES = [
    S('Neutral', { program: 0.15 }),
    S('Flex', { rms: 1, attack: 0.8, program: 0.3 }),
    S('Glide', { rms: 8, knee: 6, program: 0.5 }),
    S('Snap', { attack: 1.3, release: 0.8 }),
    S('Lift', { mode: 'up', rms: 3 }),
    S('Two-way three band', { mode: 'both', rms: 3 }),
    S('Light cell', { rms: 10, knee: 12, program: 0.6, slowness: 10, grow: 0.015 }),
    S('Bias tube', { back: 1, rms: 2, knee: 10, program: 0.3, grow: 0.04 }),
    S('Old desk', { back: 1, program: 0.55 }),
    S('Slow lamp', { rms: 12, knee: 18, attack: 3, release: 2, program: 0.25 }),
    S('Singer', { rms: 5, knee: 24, program: 0.5, autoRatio: 4 }),
    S('Transparent', { rms: 0.5, knee: 3, program: 0.35, slowness: 4 }),
    S('Glue', { rms: 6, knee: 4, program: 0.4, back: 0.5 }),
    S('Breathe', { attack: 0.5, release: 1.8, ratio: 1.6 }),
  ];
  const CHARACTERS = ['Off', 'Warm valve', 'Diode', 'Bright'];
  const LINK_MODES = ['Mid', 'Side', 'Mid triggers side', 'Side triggers mid'];
  const SOURCES = ['This sound', 'External', 'Tempo pulses'];
  const EQ_TYPES = ['Bell', 'Low cut', 'High cut', 'Low shelf', 'High shelf', 'Notch', 'Band pass', 'Tilt', 'All pass'];
  const PLACES = ['Stereo', 'Mid', 'Side'];
  const SLOPES = [6, 12, 18, 24, 36, 48, 72, 96];

  const fresh = () => ({
    name: 'Init', style: 0,
    thresholdDb: -18, autoThreshold: 0, ratio: 4, kneeDb: 6, rangeDb: 60,
    attackMs: 10, releaseMs: 150, autoRelease: 0, holdMs: 0, lookaheadMs: 0,
    inDb: 0, inPan: 0, wetDb: 0, autoGain: 0, dryDb: -60, mix: 1, outDb: 0, outPan: 0,
    source: 0, scDb: 0, audition: 0, eq: [], beats: 1, offset: 1, length: 0.5, bpm: 120,
    link: 1, linkMode: 0,
    character: 0, driveDb: 6, routing: 1, // 0 before the compressor, 1 after
    oversample: 1,
  });
  const band = (more) => ({ type: 'Bell', hz: 1000, gainDb: 0, q: 0.71, slope: 12, place: 'Stereo', on: true, ...more });

  const PRESETS = {
    Init: {},
    'Kick holds still': { style: 3, thresholdDb: -16, ratio: 5, attackMs: 18, releaseMs: 90 },
    'Room smasher': { style: 13, thresholdDb: -32, ratio: 12, attackMs: 0.3, releaseMs: 180, mix: 0.45, wetDb: 8 },
    'Mix adhesive': { style: 12, thresholdDb: -20, ratio: 2, kneeDb: 9, attackMs: 30, releaseMs: 200, autoRelease: 1, autoGain: 1, eq: [band({ type: 'Low cut', hz: 90 })] },
    'Level a singer': { style: 10, thresholdDb: -28, attackMs: 4, releaseMs: 120, autoGain: 1 },
    'Sidechain pump': { style: 13, source: 2, beats: 1, length: 0.25, thresholdDb: -24, ratio: 8, attackMs: 2, releaseMs: 220 },
    'Quiet detail up': { style: 4, thresholdDb: -30, ratio: 2, rangeDb: 12, attackMs: 15, releaseMs: 120 },
  };

  const styleOf = (p) => ({ ...STYLES[clamp(Math.round(p.style || 0), 0, STYLES.length - 1)], ...p.tune });
  const factorOf = (p) => (p.oversample >= 2 ? 4 : p.oversample >= 1 ? 2 : 1);
  const lookOf = (p, sr) => Math.round((clamp(p.lookaheadMs || 0, 0, 20) / 1000) * sr);
  const latency = (p, sr) => lookOf(p, sr) + (factorOf(p) > 1 ? 2 * OS_HALF : 0);
  const reach = (p, sr) => ({ past: Math.round(sr * 2), ahead: latency(p, sr) });

  // ------------------------------------------------------------------ the curve
  // How far past the threshold, rounded over `knee` dB.
  const past = (over, knee) => (2 * over <= -knee ? 0 : 2 * over >= knee ? over : (over + knee / 2) ** 2 / (2 * knee));
  // dB taken off (negative: added) for a detector level. `thr` is the threshold in force.
  function curve(p, style, level, thr = p.thresholdDb) {
    const knee = clamp((p.kneeDb || 0) + style.knee, 0, 96), ratio = style.autoRatio || p.ratio || 1;
    const base = ratio >= INF_RATIO ? 1 : 1 - 1 / Math.max(1, ratio);
    const over = level - thr - style.offset, range = p.rangeDb ?? 60;
    const slope = (x) => clamp(base * style.ratio * (1 + style.grow * Math.max(0, x)), 0, 1);
    let red = 0;
    if (style.mode !== 'up') red += past(over, knee) * slope(over);
    if (style.mode !== 'down' && level > FLOOR_DB) red -= past(-over, knee) * slope(0) * clamp((level - FLOOR_DB) / 10, 0, 1);
    return clamp(red, -range, range);
  }
  // What the curve alone would take off a full-scale sound, partly given back.
  const autoGainDb = (p, style) => (style.mode === 'down'
    ? curve(p, style, 0) * (style.autoAmount ?? 0.5) * (1 - 0.3 * clamp((p.attackMs || 0) / 250, 0, 1)) : 0);

  // ------------------------------------------------------------------ filters
  // [b0, b1, b2, a1, a2], from the usual audio-EQ formulas.
  function biquad(type, hz, q, gainDb, sr) {
    const w = (TAU * clamp(hz, 10, sr * 0.49)) / sr, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Math.max(0.025, q)), A = 10 ** (gainDb / 40), sq = 2 * Math.sqrt(A) * alpha;
    let b, a;
    if (type === 'Low cut') { b = [(1 + c) / 2, -1 - c, (1 + c) / 2]; a = [1 + alpha, -2 * c, 1 - alpha]; }
    else if (type === 'High cut') { b = [(1 - c) / 2, 1 - c, (1 - c) / 2]; a = [1 + alpha, -2 * c, 1 - alpha]; }
    else if (type === 'Notch') { b = [1, -2 * c, 1]; a = [1 + alpha, -2 * c, 1 - alpha]; }
    else if (type === 'Band pass') { b = [alpha, 0, -alpha]; a = [1 + alpha, -2 * c, 1 - alpha]; }
    else if (type === 'All pass') { b = [1 - alpha, -2 * c, 1 + alpha]; a = [1 + alpha, -2 * c, 1 - alpha]; }
    else if (type === 'Low shelf') {
      b = [A * (A + 1 - (A - 1) * c + sq), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - sq)];
      a = [A + 1 + (A - 1) * c + sq, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - sq];
    } else if (type === 'High shelf') {
      b = [A * (A + 1 + (A - 1) * c + sq), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - sq)];
      a = [A + 1 - (A - 1) * c + sq, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - sq];
    } else { b = [1 + alpha * A, -2 * c, 1 - alpha * A]; a = [1 + alpha / A, -2 * c, 1 - alpha / A]; }
    return [b[0] / a[0], b[1] / a[0], b[2] / a[0], a[1] / a[0], a[2] / a[0]];
  }
  function onePole(type, hz, sr) {
    const k = Math.tan((Math.PI * clamp(hz, 10, sr * 0.49)) / sr), a1 = (k - 1) / (k + 1);
    return type === 'Low cut' ? [1 / (1 + k), -1 / (1 + k), 0, a1, 0] : [k / (1 + k), k / (1 + k), 0, a1, 0];
  }
  // The filters one side-chain band is made of.
  function sections(b, sr) {
    if (b.type === 'Low cut' || b.type === 'High cut') {
      const order = Math.round((b.slope || 12) / 6), out = [];
      for (let k = 0; k < order >> 1; k++) out.push(biquad(b.type, b.hz, 1 / (2 * Math.sin((Math.PI * (2 * k + 1)) / (2 * order))), 0, sr));
      if (order % 2) out.push(onePole(b.type, b.hz, sr));
      return out;
    }
    if (b.type === 'Tilt') return [biquad('Low shelf', b.hz, 0.5, -(b.gainDb || 0) / 2, sr), biquad('High shelf', b.hz, 0.5, (b.gainDb || 0) / 2, sr)];
    return [biquad(b.type, b.hz, b.q || 0.71, b.gainDb || 0, sr)];
  }
  // Transposed direct form II; `z` holds two numbers per section from `at`.
  function filter(c, z, at, x) {
    const y = c[0] * x + z[at];
    z[at] = c[1] * x - c[3] * y + z[at + 1];
    z[at + 1] = c[2] * x - c[4] * y;
    return y;
  }

  // ------------------------------------------------------------------ saturation
  // Every shape has a slope of 1 at silence, so quiet sound keeps its level.
  const SHAPES = [
    (x) => x,
    (x) => { const b = 0.25, t = Math.tanh(b); return (Math.tanh(x + b) - t) / (1 - t * t); },
    (x) => x / (1 + Math.abs(x) ** 2.5) ** 0.4,
    (x) => Math.tanh(x),
  ];
  function saturate(kind, drive, x, state, at, lift) {
    if (!kind) return x;
    if (kind === 3) { // bright: the highs are pushed harder into the curve
      const low = (state[at] += lift * (x - state[at]));
      x += 0.5 * (x - low);
    }
    return SHAPES[kind](x * drive) / drive;
  }

  // ------------------------------------------------------------------ oversampling
  const kernels = new Map();
  // A windowed-sinc low-pass for `f` times the rate: 2*OS_HALF*f + 1 points, unity at 0 Hz when summed.
  function kernel(f) {
    let k = kernels.get(f);
    if (k) return k;
    const half = OS_HALF * f, n = 2 * half + 1;
    k = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const t = (i - half) / f;
      const win = 0.42 - 0.5 * Math.cos((TAU * i) / (n - 1)) + 0.08 * Math.cos((2 * TAU * i) / (n - 1));
      k[i] = (t ? Math.sin(Math.PI * t) / (Math.PI * t) : 1) * win;
      sum += k[i];
    }
    for (let i = 0; i < n; i++) k[i] /= sum;
    kernels.set(f, k);
    return k;
  }
  // One channel: `run(x)` is done at `f` times the rate. Delays by 2 * OS_HALF samples of the song.
  function oversampler(f) {
    const k = kernel(f), up = new Float64Array(2 * OS_HALF + 1), down = new Float64Array(k.length);
    let u = 0, d = 0;
    return (x, run) => {
      up[u] = x;
      let out = 0;
      for (let ph = 0; ph < f; ph++) {
        let v = 0;
        for (let j = ph, m = u; j < k.length; j += f, m = m ? m - 1 : up.length - 1) v += k[j] * up[m];
        down[d] = run(v * f, ph);
        if (ph === 0) for (let j = 0, m = d; j < k.length; j++, m = m ? m - 1 : down.length - 1) out += k[j] * down[m];
        d = d + 1 === down.length ? 0 : d + 1;
      }
      u = u + 1 === up.length ? 0 : u + 1;
      return out;
    };
  }

  // ------------------------------------------------------------------ one band's gain
  // Turns a detector level into dB of reduction: peak hold over the look-ahead, hold, then attack and
  // a release in two speeds.
  function timing(sr) {
    const SIZE = 2 + Math.ceil(0.021 * sr);
    const values = new Float64Array(SIZE), when = new Float64Array(SIZE); // the largest of the last few
    let head = 0, count = 0, t = 0, held = 0, holding = 0, fast = 0, slow = 0;
    return {
      value: 0,
      step(want, c) {
        // The biggest reduction (or lift) asked for within the look-ahead, so it is in place in time.
        while (count && Math.abs(values[(head + count - 1) % SIZE]) <= Math.abs(want)) count--;
        values[(head + count) % SIZE] = want;
        when[(head + count) % SIZE] = t;
        count++;
        while (when[head] < t - c.look) { head = (head + 1) % SIZE; count--; }
        t++;
        let target = values[head];
        if (target >= held) { held = target; holding = c.hold; }
        else if (holding > 0) { holding--; target = held; }
        else held = target;
        const k = c.limit;
        fast += (target - fast) * Math.min(k, target > fast ? c.attack : c.release);
        slow += (target - slow) * Math.min(k, target > slow ? c.slowAttack : c.slowRelease);
        // The slow part only shows where it is still holding on after the quick one has let go.
        const value = Math.abs(slow) > Math.abs(fast) ? fast * (1 - c.program) + slow * c.program : fast;
        this.value = value;
        return value;
      },
    };
  }

  // ------------------------------------------------------------------ the stream
  // `at`: where in the song the first sample is, for the tempo pulses.
  function stream(sr, at = 0) {
    const RING = 1 << 13; // longer than any latency
    const dry = [new Float32Array(RING), new Float32Array(RING)], wet = [new Float32Array(RING), new Float32Array(RING)];
    const gains = [new Float32Array(RING), new Float32Array(RING)];
    const main = [timing(sr), timing(sr)];
    const three = [0, 1, 2].map(() => [timing(sr), timing(sr)]);
    const eqState = new Float64Array(2 * 6 * 16 * 2), satState = new Float64Array(16), split = new Float64Array(2 * 24);
    const power = new Float64Array(8), fed = new Float64Array(2), osGain = new Float64Array(2);
    let over = null, overOf = 0, w = 0, count = at, slowPower = 10 ** (-18 / 10), eqKey = null, eq = [];
    let was = null;
    const one = (ms) => (ms > 0 ? 1 - Math.exp(-1000 / (ms * sr)) : 1);
    const crossovers = [
      biquad('Low cut', 90, Math.SQRT1_2, 0, sr), biquad('High cut', 90, Math.SQRT1_2, 0, sr),
      biquad('Low cut', 2500, Math.SQRT1_2, 0, sr), biquad('High cut', 2500, Math.SQRT1_2, 0, sr),
    ];
    const [hp1, lp1, hp2, lp2] = crossovers;
    const parts = [0, 1].map(() => new Float64Array(3));
    // Three bands that add back to an all-pass of the sound. `z` has 24 numbers per channel.
    function bands(x, c, out) {
      const o = c * 24;
      const low = filter(lp1, split, o + 2, filter(lp1, split, o, x));
      const rest = filter(hp1, split, o + 6, filter(hp1, split, o + 4, x));
      out[1] = filter(lp2, split, o + 10, filter(lp2, split, o + 8, rest));
      out[2] = filter(hp2, split, o + 14, filter(hp2, split, o + 12, rest));
      // The low band takes the same turn of phase as the two above it.
      out[0] = filter(lp2, split, o + 18, filter(lp2, split, o + 16, low)) + filter(hp2, split, o + 22, filter(hp2, split, o + 20, low));
    }
    const chain = {
      reduction: 0, // dB at the end of the last block, the larger side
      process(p, left, right, out, scLeft, scRight) {
        const n = left.length, made = out || [new Float32Array(n), new Float32Array(n)];
        const style = styleOf(p), mode = style.mode, f = factorOf(p);
        const look = lookOf(p, sr), late = latency(p, sr);
        if (f !== overOf) { overOf = f; over = f > 1 ? [oversampler(f), oversampler(f)] : null; }
        const key = JSON.stringify(p.eq || []);
        if (key !== eqKey) {
          eqKey = key;
          eq = (p.eq || []).slice(0, 6).filter((b) => b.on !== false).map((b) => ({ place: b.place, list: sections(b, sr) }));
          eqState.fill(0);
        }
        const attack = (p.attackMs ?? 10) * style.attack, release = (p.releaseMs ?? 150) * style.release;
        const program = clamp(p.autoRelease ? Math.max(0.6, style.program) : style.program, 0, 1);
        const c = {
          look, hold: Math.round(((p.holdMs || 0) / 1000) * sr),
          attack: one(attack), release: one(release),
          slowAttack: one(Math.max(attack, 80) * 2), slowRelease: one(release * (p.autoRelease ? 2 * style.slowness : style.slowness)),
          program,
          // (Listening to its own output, a step bigger than this would ring.)
          limit: style.back ? Math.min(1, 1 / (1 + style.back * Math.min(40, (p.ratio || 4) - 1))) : 1,
        };
        const rms = style.rms > 0 ? one(style.rms) : 1, long = one(1000);
        const inGain = gainOf(p.inDb || 0), scGain = gainOf(p.scDb || 0);
        const pan = (v) => [Math.min(1, 1 - (v || 0)), Math.min(1, 1 + (v || 0))];
        const inPan = pan(p.inPan), outPan = pan(p.outPan);
        // Up to 100 % the mix fades between dry and wet; past it, the gain changes themselves grow.
        const mix = Math.min(1, p.mix ?? 1), more = Math.max(1, p.mix ?? 1);
        const now = {
          wet: gainOf(((p.wetDb || 0) + (p.autoGain ? autoGainDb(p, style) : 0)) * more),
          dry: (p.dryDb ?? -60) <= -60 ? 0 : gainOf(p.dryDb),
          out: gainOf(p.outDb || 0),
        };
        if (!was) was = now;
        const character = clamp(Math.round(p.character || 0), 0, 3), drive = gainOf(p.driveDb ?? 6);
        const before = character && !p.routing, after = character && p.routing;
        const lift = 1 - Math.exp((-TAU * 2000) / sr), liftOver = 1 - Math.exp((-TAU * 2000) / (sr * f));
        const link = clamp(p.link ?? 1, 0, 2), linked = Math.min(1, link), sideways = Math.max(0, link - 1);
        const linkMode = p.linkMode || 0;
        const period = Math.max(1, ((p.beats || 1) * 60 * sr) / ((p.bpm || 120) * (p.offset || 1)));
        const pulse = period * clamp(p.length ?? 0.5, 0.01, 1);
        // The level a channel's detector reads, in dB.
        const read = (i, x) => {
          power[i] += rms * (x * x - power[i]);
          // (An averaged level is 3 dB under a sine's peak; it is put back so styles agree on tones.)
          return style.rms > 0 ? 10 * Math.log10(2 * power[i] + 1e-24) : dbOf(Math.abs(x));
        };
        const det = [0, 0], heard = [0, 0], red = [0, 0], x = [0, 0];
        for (let i = 0; i < n; i++, count++) {
          const t = (i + 1) / n;
          x[0] = left[i] * inGain * inPan[0];
          x[1] = right[i] * inGain * inPan[1];
          const dryIn0 = x[0], dryIn1 = x[1];
          if (before) for (let ch = 0; ch < 2; ch++) x[ch] = saturate(character, drive, x[ch], satState, ch, lift);
          // ---- what the detector hears
          if (p.source === 2) det[0] = det[1] = (count % period) < pulse ? 1 : 0;
          else if (p.source === 1) { det[0] = scLeft ? scLeft[i] : 0; det[1] = scRight ? scRight[i] : det[0]; }
          else {
            det[0] = style.back ? x[0] * (1 - style.back) + fed[0] * style.back : x[0];
            det[1] = style.back ? x[1] * (1 - style.back) + fed[1] * style.back : x[1];
          }
          det[0] *= scGain;
          det[1] *= scGain;
          for (let b = 0; b < eq.length; b++) {
            const { list, place } = eq[b];
            let mid = (det[0] + det[1]) / 2, side = (det[0] - det[1]) / 2;
            for (let ch = 0; ch < (place === 'Stereo' ? 2 : 1); ch++) {
              let v = place === 'Stereo' ? det[ch] : place === 'Mid' ? mid : side;
              for (let s = 0; s < list.length; s++) v = filter(list[s], eqState, ((b * 16 + s) * 2 + ch) * 2, v);
              if (place === 'Stereo') det[ch] = v;
              else if (place === 'Mid') mid = v;
              else side = v;
            }
            if (place !== 'Stereo') { det[0] = mid + side; det[1] = mid - side; }
          }
          let thr = p.thresholdDb ?? -18;
          if (p.autoThreshold) {
            // Follows the level of the material (holding still in silence), -18 dB counting as usual.
            const pw = (det[0] * det[0] + det[1] * det[1]) / 2;
            if (pw > 1e-6) slowPower += long * (pw - slowPower);
            thr += 10 * Math.log10(slowPower) + 18;
          }
          heard[0] = det[0];
          heard[1] = det[1];
          // Past 100 % linking, the detector (and below, the gain) moves over to mid or side.
          if (sideways) {
            const mid = (det[0] + det[1]) / 2, side = (det[0] - det[1]) / 2;
            const from = linkMode === 1 || linkMode === 3 ? side : mid;
            det[0] += (from - det[0]) * sideways;
            det[1] += (from - det[1]) * sideways;
          }
          let apply0 = 1, apply1 = 1;
          if (mode === 'both') {
            bands(x[0], 0, parts[0]);
            bands(x[1], 1, parts[1]);
            let sum0 = 0, sum1 = 0, most = 0;
            for (let b = 0; b < 3; b++) {
              const a = read(2 + 2 * b, parts[0][b] * scGain), d = read(3 + 2 * b, parts[1][b] * scGain), top = Math.max(a, d);
              const r0 = three[b][0].step(curve(p, style, a + (top - a) * linked, thr), c);
              const r1 = three[b][1].step(curve(p, style, d + (top - d) * linked, thr), c);
              const at0 = (w - look + RING) % RING;
              // Each band's gain waits for the look-ahead along with the sound.
              const key0 = b * 2;
              bandGain[key0][w] = gainOf(-r0);
              bandGain[key0 + 1][w] = gainOf(-r1);
              bandSound[key0][w] = parts[0][b];
              bandSound[key0 + 1][w] = parts[1][b];
              sum0 += bandSound[key0][at0] * bandGain[key0][w];
              sum1 += bandSound[key0 + 1][at0] * bandGain[key0 + 1][w];
              if (Math.abs(r0) > Math.abs(most)) most = r0;
              if (Math.abs(r1) > Math.abs(most)) most = r1;
            }
            red[0] = red[1] = most;
            wet[0][w] = sum0;
            wet[1][w] = sum1;
          } else {
            let l0 = read(0, det[0]), l1 = read(1, det[1]);
            const top = Math.max(l0, l1);
            l0 += (top - l0) * linked;
            l1 += (top - l1) * linked;
            red[0] = main[0].step(curve(p, style, l0, thr), c);
            red[1] = main[1].step(curve(p, style, l1, thr), c);
            apply0 = gainOf(-red[0]);
            apply1 = gainOf(-red[1]);
            wet[0][w] = x[0];
            wet[1][w] = x[1];
          }
          fed[0] = x[0] * apply0;
          fed[1] = x[1] * apply1;
          gains[0][w] = apply0;
          gains[1][w] = apply1;
          dry[0][w] = dryIn0;
          dry[1][w] = dryIn1;
          // ---- the gain, on the sound as it was `look` samples ago
          const back = (w - look + RING) % RING;
          let s0 = mode === 'both' ? wet[0][w] : wet[0][back], s1 = mode === 'both' ? wet[1][w] : wet[1][back];
          let g0 = gains[0][w], g1 = gains[1][w];
          if (sideways) {
            // Mid or side only: that part is turned down, the other passes.
            let mid = (s0 + s1) / 2, side = (s0 - s1) / 2;
            const onSide = linkMode === 1 || linkMode === 2, g = (g0 + g1) / 2;
            const m = onSide ? mid : mid * g, sd = onSide ? side * g : side;
            s0 = s0 * g0 * (1 - sideways) + (m + sd) * sideways;
            s1 = s1 * g1 * (1 - sideways) + (m - sd) * sideways;
            g0 = g1 = 1;
          }
          if (more > 1) { g0 **= more; g1 **= more; }
          if (over) {
            const from0 = osGain[0], from1 = osGain[1];
            s0 = over[0](s0, (v, ph) => { const y = v * (from0 + ((g0 - from0) * (ph + 1)) / f); return after ? saturate(character, drive, y, satState, 2, liftOver) : y; });
            s1 = over[1](s1, (v, ph) => { const y = v * (from1 + ((g1 - from1) * (ph + 1)) / f); return after ? saturate(character, drive, y, satState, 3, liftOver) : y; });
            osGain[0] = g0;
            osGain[1] = g1;
          } else {
            s0 *= g0;
            s1 *= g1;
            if (after) { s0 = saturate(character, drive, s0, satState, 2, lift); s1 = saturate(character, drive, s1, satState, 3, lift); }
          }
          // ---- mix
          const when = (w - late + RING) % RING;
          const d0 = dry[0][when], d1 = dry[1][when];
          const wetGain = was.wet + (now.wet - was.wet) * t, dryGain = was.dry + (now.dry - was.dry) * t, outGain = was.out + (now.out - was.out) * t;
          let y0 = d0 + mix * (s0 * wetGain - d0) + dryGain * d0, y1 = d1 + mix * (s1 * wetGain - d1) + dryGain * d1;
          if (p.audition) { y0 = heard[0]; y1 = heard[1]; }
          made[0][i] = y0 * outGain * outPan[0];
          made[1][i] = y1 * outGain * outPan[1];
          w = w + 1 === RING ? 0 : w + 1;
        }
        was = now;
        this.reduction = Math.abs(red[0]) > Math.abs(red[1]) ? red[0] : red[1];
        return made;
      },
    };
    const bandSound = Array.from({ length: 6 }, () => new Float32Array(RING));
    const bandGain = Array.from({ length: 6 }, () => new Float32Array(RING));
    return chain;
  }

  // The whole of a track (one or two channels), back in time. `side` is an external side chain.
  function apply(track, sr, p, side) {
    const n = track[0].length, late = latency(p, sr);
    const pad = (ch) => { const y = new Float32Array(n + late); if (ch) y.set(ch.subarray(0, n)); return y; };
    const left = pad(track[0]), right = track[1] ? pad(track[1]) : left;
    const out = stream(sr).process(p, left, right, null, side && pad(side[0]), side && pad(side[1] || side[0]));
    const cut = out.map((ch) => ch.slice(late, late + n));
    return track.length > 1 ? cut : [cut[0]];
  }

  const api = { STYLES, CHARACTERS, LINK_MODES, SOURCES, EQ_TYPES, PLACES, SLOPES, PRESETS, INF_RATIO, fresh, band, styleOf, curve, autoGainDb, sections, latency, reach, stream, apply };
  api.source = String(viseModule);
  if (typeof module !== 'undefined') module.exports = api;
  else root.Vise = api;
})(this);
