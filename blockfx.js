// Spectral Blocks: the sound is cut into long overlapping blocks, each block's spectrum is put through
// up to eight effects in a row, each over its own range of frequencies, and the blocks are added back
// together. No page code: the export and the audio thread both run this.
//
// Left and right are two signals to the stereo mixing effects (the second shapes the first).
// A stream is late by one block (`latency`); `apply` takes that off, and so does the live stage.
// Blocks sit on a fixed grid counted from the start of the song, and everything "random" comes from
// that grid, so playing and exporting make the same sound.
(function blockFxModule(root) {
  'use strict';

  const TAU = 2 * Math.PI;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const db = (v) => 10 ** (v / 20);
  const DSPof = () => root.DSP || require('./dsp.js');

  const SLOTS = 8, HARMONICS = 16;
  const BLOCKS = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536];
  const OVERLAPS = [2, 4, 8];
  const LOW = 20, HIGH = 20000; // a range end at (or past) these reaches to nothing, or to the top
  const DELAY_RING = 1 << 19;

  // Each effect: what its one knob is, where that knob starts, and what it reads besides.
  // `stereo` effects mix the two channels and take no mask.
  const T = (name, label, start, more = {}) => ({ name, label, start, ...more });
  const TYPES = {
    off: T('Off', '-', 0.5),
    eq: T('Precision EQ', 'Edge softness', 0),
    comb: T('Harmonic filter', 'Tooth width', 0.3, { f0: true, teeth: true }),
    contrast: T('Contrast', 'Contrast', 0.75),
    gate: T('Cut quiet', 'Threshold', 0.5),
    gateLoud: T('Cut loud', 'Threshold', 0),
    clip: T('Clip', 'Depth', 0.4),
    smear: T('Smear', 'Amount', 0.5),
    shift: T('Harmonic shift', 'Notes', 0.5),
    shiftHz: T('Frequency shift', 'Hz', 0.5),
    repitch: T('Repitch to note', 'Note', 0.5),
    follow: T('Left follows right pitch', 'Offset', 0.5, { left: true }),
    vocode: T('Vocode', 'Amount', 1, { stereo: true }),
    hvocode: T('Harmonic vocode', 'Amount', 1, { stereo: true, f0: true }),
    convolve: T('Convolve', 'Amount', 1, { stereo: true }),
    phase: T('Phase swap', 'Amount', 1, { stereo: true }),
    louder: T('Loudest wins', 'Amount', 1, { stereo: true }),
  };
  const MASKS = ['none', 'harmonic', 'between', 'loud', 'quiet'];

  // What the knob means, in the units it is shown in.
  const semisOf = (v) => Math.round((v - 0.5) * 48);
  const hzShiftOf = (v) => { const x = (v - 0.5) * 2; return Math.sign(x) * x * x * 4000; };
  const noteOf = (v) => Math.round(24 + v * 72);
  const noteHz = (n) => 440 * 2 ** ((n - 69) / 12);
  const thresholdDbOf = (type, v) => (type === 'gate' ? (v <= 0 ? -Infinity : -80 + 80 * v) : type === 'gateLoud' ? (v <= 0 ? Infinity : -60 * v) : -60 * v);
  const contrastOf = (v) => { const c = (v - 0.5) * 2; return c < 0 ? c * 0.9 : c * 2; };

  const slot = (type = 'off', more = {}) => ({ type, lo: LOW, hi: HIGH, amp: 0, value: TYPES[type].start, mask: 'none', maskDb: -24, f0: 110, track: false, floor: 0, teeth: Array(HARMONICS).fill(1), ...more });
  const fresh = () => ({ name: 'Init', mix: 1, delay: 0, sync: 'beats', block: 4, overlap: 4, powerMatch: 0, bpm: 120, slots: Array.from({ length: SLOTS }, () => slot()) });

  const blockOf = (p) => BLOCKS[clamp(Math.round(p.block ?? 4), 0, BLOCKS.length - 1)];
  const delayOf = (p, sr) => {
    const d = Math.max(0, p.delay || 0);
    return Math.min(DELAY_RING - 1, Math.round(p.sync === 'ms' ? (d / 1000) * sr : ((d * 60) / (p.bpm || 120)) * sr));
  };
  const latency = (p) => blockOf(p);
  // What the live player must have heard before its first sample is right, and how far it reads ahead.
  const reach = (p, sr) => ({ past: blockOf(p) + delayOf(p, sr), ahead: blockOf(p) });

  // ------------------------------------------------------------------ factory programs
  const FACTORY = [];
  const program = (group, name, settings, ...slots) => FACTORY.push({ group, name, make() {
    const p = { ...fresh(), name, ...settings };
    slots.forEach(([type, more], i) => { p.slots[i] = slot(type, { ...more, ...(more && more.teeth ? { teeth: [...more.teeth] } : null) }); });
    return p;
  } });
  const odd = Array.from({ length: HARMONICS }, (_, i) => (i % 2 ? 0 : 1));
  const falling = Array.from({ length: HARMONICS }, (_, i) => 1 / (1 + i * 0.25));
  program('Start', 'Init', {});
  program('EQ', 'Brick Wall Telephone', { block: 5 }, ['eq', { lo: 300, hi: 3400, amp: -96 }]);
  // (A range given high end first is everything outside it.)
  program('EQ', 'Surgical Hum Notch', { block: 7 }, ['eq', { lo: 48, hi: 52, amp: -96 }], ['eq', { lo: 98, hi: 102, amp: -96 }], ['eq', { lo: 148, hi: 152, amp: -60 }]);
  program('EQ', 'Smile Curve', {}, ['eq', { lo: 20, hi: 120, amp: 5, value: 0.5 }], ['eq', { lo: 6000, hi: 20000, amp: 5, value: 0.5 }]);
  program('Harmonic', 'Comb in A', { block: 5 }, ['comb', { f0: 110, value: 0.2 }]);
  program('Harmonic', 'Hollow Odd Harmonics', {}, ['comb', { f0: 130.81, value: 0.4, track: true, teeth: odd, lo: 40, hi: 5000 }]);
  program('Harmonic', 'Tracked Hum Cleaner', { block: 6 }, ['comb', { f0: 110, value: 0.25, track: true, teeth: falling, floor: 0.1, lo: 50, hi: 4000 }]);
  program('Noise', 'De-noise', {}, ['gate', { value: 0.35 }]);
  program('Noise', 'Only the Peaks', { block: 5, powerMatch: 1 }, ['contrast', { value: 0.95 }]);
  program('Noise', 'Flatten to Hiss', { powerMatch: 1 }, ['contrast', { value: 0.1 }]);
  program('Noise', 'Underwater Wash', { block: 6, overlap: 4 }, ['smear', { value: 1, lo: 300 }]);
  program('Noise', 'Squashed Spectrum', { powerMatch: 0.7 }, ['clip', { value: 0.7 }]);
  program('Shift', 'Octave Up Layer', { mix: 0.5 }, ['shift', { value: 0.75 }]);
  program('Shift', 'Fifth Down, Lows Kept', {}, ['shift', { value: 0.5 - 7 / 48, lo: 200, hi: 20000 }]);
  program('Shift', 'Metallic Slide', {}, ['shiftHz', { value: 0.66, lo: 80 }]);
  program('Shift', 'Loud Partials Up', {}, ['shift', { value: 0.5 + 12 / 48, mask: 'loud', maskDb: -18 }]);
  program('Shift', 'Retune to C3', { block: 5 }, ['repitch', { value: (48 - 24) / 72, lo: 50, hi: 4000 }]);
  program('Stereo', 'Talking Left', {}, ['vocode', { value: 1 }]);
  program('Stereo', 'Harmonic Voice', { block: 4 }, ['hvocode', { value: 1, lo: 50, hi: 8000 }]);
  program('Stereo', 'Blur Both Together', { block: 6, powerMatch: 1 }, ['convolve', { value: 1 }]);
  program('Stereo', 'Borrowed Phase', {}, ['phase', { value: 1 }]);
  program('Delay', 'Eighth Note Ghost', { mix: 0.45, delay: 0.5, block: 5 }, ['smear', { value: 0.7, lo: 500 }], ['shift', { value: 0.75 }]);
  program('Delay', 'Frozen Beat Echo', { mix: 0.5, delay: 1, block: 7 }, ['contrast', { value: 0.85 }], ['smear', { value: 1 }]);

  // ------------------------------------------------------------------ the spectrum
  const windows = new Map();
  function windowOf(n) { // the square root of a Hann, used going in and coming out
    let w = windows.get(n);
    if (!w) windows.set(n, (w = Float64Array.from({ length: n }, (_, i) => Math.sin((Math.PI * i) / n))));
    return w;
  }

  // Arrays for one block size.
  function workspace(n) {
    const h = (n >> 1) + 1, F = () => new Float64Array(h);
    return { n, h, re: new Float64Array(n), im: new Float64Array(n), L: [F(), F()], R: [F(), F()], w: F(), mag: F(), magR: F(), a: F(), b: F(), sum: new Float64Array(h + 1), sum2: new Float64Array(h + 1), peaks: new Int32Array(h), edges: new Int32Array(h + 1) };
  }

  const magnitudes = (X, into, h) => { for (let k = 0; k < h; k++) into[k] = Math.sqrt(X[0][k] * X[0][k] + X[1][k] * X[1][k]); return into; };
  const power = (X, w, from, to) => { let s = 0; for (let k = from; k < to; k++) s += w[k] * (X[0][k] * X[0][k] + X[1][k] * X[1][k]); return s; };

  // The pitch of the strongest set of harmonics between lo and hi Hz; 0 when there is none to speak of.
  function detectPitch(mag, binHz, lo, hi) {
    const h = mag.length, from = Math.max(2, Math.floor(lo / binHz)), to = Math.min(h - 2, Math.ceil(hi / binHz));
    const silent = (h - 1) * 2e-4; // about -80 dB
    const top = [];
    for (let k = from; k <= to; k++) {
      if (mag[k] > silent && mag[k] >= mag[k - 1] && mag[k] > mag[k + 1]) {
        if (top.length < 8) top.push(k);
        else { let least = 0; for (let i = 1; i < 8; i++) if (mag[top[i]] < mag[top[least]]) least = i; if (mag[k] > mag[top[least]]) top[least] = k; }
      }
    }
    const at = (k) => (k > 0 && k < h - 1 ? Math.max(mag[k - 1], mag[k], mag[k + 1]) : 0);
    const exact = (k) => {
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(mag[k] + 1e-12), c = Math.log(mag[k + 1] + 1e-12), d = a - 2 * b + c;
      return (k + (d ? clamp((0.5 * (a - c)) / d, -0.5, 0.5) : 0)) * binHz;
    };
    let best = 0, score = 0;
    for (const k of top) {
      const f = exact(k);
      for (let div = 1; div <= 4; div++) {
        const f0 = f / div;
        if (f0 < Math.max(lo, 2 * binHz) || f0 > hi) continue;
        let s = 0, weight = 1;
        for (let n = 1; n <= 8; n++) { s += weight * at(Math.round((n * f0) / binHz)); weight *= 0.8; }
        if (s > score) { score = s; best = f0; }
      }
    }
    return best;
  }

  // How much of each bin a slot's range covers (0 or 1), the range given high end first meaning outside.
  function rangeWeights(s, w, binHz, soft) {
    const h = w.length, outside = s.lo > s.hi;
    const a = Math.min(s.lo, s.hi), b = Math.max(s.lo, s.hi);
    const lo = a <= LOW ? -1 : a, hi = b >= HIGH ? Infinity : b;
    const oct = soft * 2; // the width of each edge, in octaves
    for (let k = 0; k < h; k++) {
      const f = k * binHz;
      let v;
      if (!oct) v = f >= lo && f <= hi ? 1 : 0;
      else {
        const rise = (edge) => { const t = clamp(Math.log2(Math.max(f, 1e-6) / edge) / oct + 0.5, 0, 1); return 0.5 - 0.5 * Math.cos(Math.PI * t); };
        v = (lo < 0 ? 1 : rise(lo)) * (hi === Infinity ? 1 : 1 - rise(hi));
      }
      w[k] = outside ? 1 - v : v;
    }
  }

  // Whether bin k is on a harmonic of f0: the harmonic's number, or 0 when it is between them.
  function harmonicAt(f, f0, half, binHz) {
    const n = Math.max(1, Math.round(f / f0));
    const off = f < f0 * 0.5 ? f / f0 : Math.abs(f / f0 - n);
    return off <= half || Math.abs(f - n * f0) <= binHz * 0.75 ? n : 0;
  }

  // Narrows a slot's weights to the bins its mask lets through.
  function applyMask(s, ws, X, binHz) {
    const { w, mag, h } = ws;
    if (s.mask === 'loud' || s.mask === 'quiet') {
      magnitudes(X, mag, h);
      let peak = 0;
      for (let k = 0; k < h; k++) if (w[k] && mag[k] > peak) peak = mag[k];
      const limit = peak * db(s.maskDb ?? -24), loud = s.mask === 'loud';
      for (let k = 0; k < h; k++) if (mag[k] >= limit !== loud) w[k] = 0;
    } else if (s.mask === 'harmonic' || s.mask === 'between') {
      const f0 = pitchFor(s, ws, X, binHz), wanted = s.mask === 'harmonic';
      for (let k = 0; k < h; k++) if (!!harmonicAt(k * binHz, f0, 0.12, binHz) !== wanted) w[k] = 0;
    }
  }

  // A slot's fundamental: the one set, or, tracking, the one heard in its range.
  function pitchFor(s, ws, X, binHz) {
    if (!s.track) return Math.max(10, s.f0 || 110);
    const lo = Math.max(30, Math.min(s.lo, s.hi)), hi = Math.min(2000, Math.max(s.lo, s.hi));
    return detectPitch(magnitudes(X, ws.mag, ws.h), binHz, lo, Math.max(lo * 2, hi)) || Math.max(10, s.f0 || 110);
  }

  // Moves the weighted part of a spectrum: by a ratio (each peak and its skirt as one piece, so tones
  // stay whole) and/or by a number of Hz. `start` is where the block is in the song: turning each piece
  // by it keeps the moved frequency continuous from one block to the next, with nothing to remember.
  function move(X, ws, w, ratio, hz, gain, start, sr) {
    const { h, n, a: outRe, b: outIm, mag, peaks, edges } = ws, binHz = sr / n;
    if (Math.abs(ratio - 1) < 1e-9) ratio = 1; // the same pitch, give or take the arithmetic
    if (ratio === 1 && !hz) {
      if (gain !== 1) for (let k = 0; k < h; k++) { const g = 1 + w[k] * (gain - 1); X[0][k] *= g; X[1][k] *= g; }
      return;
    }
    let count = 0;
    if (ratio !== 1) {
      magnitudes(X, mag, h);
      for (let k = 2; k < h - 2; k++) if (mag[k] > 0 && mag[k] > mag[k - 1] && mag[k] > mag[k - 2] && mag[k] >= mag[k + 1] && mag[k] >= mag[k + 2]) peaks[count++] = k;
    }
    edges[0] = 0;
    for (let i = 1; i < count; i++) {
      let low = peaks[i - 1];
      for (let k = low + 1; k < peaks[i]; k++) if (mag[k] < mag[low]) low = k;
      edges[i] = low;
    }
    const regions = Math.max(1, count);
    edges[regions] = h;
    outRe.fill(0);
    outIm.fill(0);
    for (let i = 0; i < regions; i++) {
      let f = 0;
      if (count) {
        const k = peaks[i], A = Math.log(mag[k - 1] + 1e-12), B = Math.log(mag[k] + 1e-12), C = Math.log(mag[k + 1] + 1e-12), d = A - 2 * B + C;
        f = (k + (d ? clamp((0.5 * (A - C)) / d, -0.5, 0.5) : 0)) * binHz;
      }
      const df = f * (ratio - 1) + hz, by = Math.round(df / binHz), turns = (df * start) / sr;
      const angle = TAU * (turns - Math.floor(turns)), c = Math.cos(angle) * gain, s = Math.sin(angle) * gain;
      for (let k = edges[i]; k < edges[i + 1]; k++) {
        const to = k + by;
        if (!w[k] || (by ? to < 1 || to >= h - 1 : to < 0 || to >= h)) continue;
        const re = X[0][k] * w[k], im = X[1][k] * w[k];
        outRe[to] += re * c - im * s;
        outIm[to] += re * s + im * c;
      }
    }
    for (let k = 0; k < h; k++) {
      X[0][k] = X[0][k] * (1 - w[k]) + outRe[k];
      X[1][k] = X[1][k] * (1 - w[k]) + outIm[k];
    }
  }

  const noise = (a, b, c) => {
    let t = (Math.imul(a ^ 0x5bd1e995, 1540483477) ^ Math.imul(b + 0x6d2b79f5, 461845907) ^ Math.imul(c + 0x27d4eb2f, 668265263)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // ------------------------------------------------------------------ one channel's effects
  function single(s, index, ws, X, start, sr) {
    const { h, w, mag, n } = ws, binHz = sr / n, gain = s.amp <= -96 ? 0 : db(s.amp), v = s.value;
    const scale = (k, g) => { const by = 1 + w[k] * (g - 1); X[0][k] *= by; X[1][k] *= by; };
    switch (s.type) {
      case 'eq':
        for (let k = 0; k < h; k++) if (w[k]) scale(k, gain);
        return;
      case 'comb': {
        const f0 = pitchFor(s, ws, X, binHz), half = clamp(v, 0, 1) * 0.5, floor = s.floor || 0, teeth = s.teeth || Array(HARMONICS).fill(1); // (not "levels": saved projects drop that name)
        for (let k = 0; k < h; k++) {
          if (!w[k]) continue;
          const on = harmonicAt(k * binHz, f0, half, binHz);
          scale(k, gain * (on ? teeth[Math.min(on, teeth.length) - 1] : floor));
        }
        return;
      }
      case 'contrast': {
        const c = contrastOf(v);
        magnitudes(X, mag, h);
        let before = 0, weight = 0, peak = 0;
        for (let k = 0; k < h; k++) if (w[k]) { before += w[k] * mag[k] * mag[k]; weight += w[k]; if (mag[k] > peak) peak = mag[k]; }
        if (!(peak > 0)) return;
        const least = peak * 1e-6;
        let after = 0;
        for (let k = 0; k < h; k++) if (w[k]) { mag[k] = Math.pow(Math.max(mag[k], least) / peak, c); after += w[k] * mag[k] * mag[k] * (X[0][k] ** 2 + X[1][k] ** 2); }
        const level = after > 0 ? Math.sqrt(before / after) : 0; // as loud as it was
        for (let k = 0; k < h; k++) if (w[k]) scale(k, c ? gain * level * mag[k] : gain);
        return;
      }
      case 'gate': case 'gateLoud': case 'clip': {
        magnitudes(X, mag, h);
        let peak = 0;
        for (let k = 0; k < h; k++) if (w[k] && mag[k] > peak) peak = mag[k];
        const limit = peak * db(thresholdDbOf(s.type, v));
        for (let k = 0; k < h; k++) {
          if (!w[k]) continue;
          const m = mag[k];
          scale(k, s.type === 'gate' ? (m >= limit ? gain : 0) : s.type === 'gateLoud' ? (m <= limit ? gain : 0) : gain * (m > limit ? limit / m : 1));
        }
        return;
      }
      case 'smear': {
        const block = Math.floor(start / 64);
        for (let k = 1; k < h - 1; k++) {
          if (!w[k]) continue;
          const angle = (noise(block, k, index) * 2 - 1) * Math.PI * v, c = Math.cos(angle), q = Math.sin(angle), re = X[0][k], im = X[1][k];
          const g = gain * w[k], keep = 1 - w[k];
          X[0][k] = re * keep + (re * c - im * q) * g;
          X[1][k] = im * keep + (re * q + im * c) * g;
        }
        for (const k of [0, h - 1]) if (w[k]) scale(k, gain);
        return;
      }
      case 'shift': return move(X, ws, w, 2 ** (semisOf(v) / 12), 0, gain, start, sr);
      case 'shiftHz': return move(X, ws, w, 1, hzShiftOf(v), gain, start, sr);
      case 'repitch': {
        const f = pitchIn(s, ws, X, binHz);
        return move(X, ws, w, f ? clamp(noteHz(noteOf(v)) / f, 0.25, 4) : 1, 0, gain, start, sr);
      }
    }
  }
  const pitchIn = (s, ws, X, binHz) => {
    const lo = Math.max(30, Math.min(s.lo, s.hi)), hi = Math.min(2000, Math.max(s.lo, s.hi));
    return detectPitch(magnitudes(X, ws.mag, ws.h), binHz, lo, Math.max(lo * 2, hi));
  };

  // ------------------------------------------------------------------ the two channels together
  // The smoothed level round each bin: over a twelfth of an octave or so each side.
  function envelope(mag, sum, into) {
    const h = mag.length;
    sum[0] = 0;
    for (let k = 0; k < h; k++) sum[k + 1] = sum[k] + mag[k] * mag[k];
    for (let k = 0; k < h; k++) {
      const half = Math.max(2, Math.round(k * 0.06)), a = Math.max(0, k - half), b = Math.min(h, k + half + 1);
      into[k] = Math.sqrt(Math.max(0, sum[b] - sum[a]) / (b - a));
    }
    return into;
  }

  function together(s, ws, sr) {
    const { h, w, L, R, mag, magR, a: outRe, b: outIm, n } = ws, binHz = sr / n;
    const gain = s.amp <= -96 ? 0 : db(s.amp), amount = clamp(s.value, 0, 1);
    magnitudes(L, mag, h);
    magnitudes(R, magR, h);
    if (s.type === 'vocode' || s.type === 'hvocode') {
      const f0 = s.type === 'hvocode' ? pitchIn(s, ws, L, binHz) || (s.track ? 0 : s.f0) : 0;
      if (s.type === 'hvocode' && f0) {
        // Each harmonic of the first is given the second's power round that frequency.
        const band = (k) => Math.max(1, Math.round((k * binHz) / f0));
        for (let k = 0; k < h;) {
          const harmonic = band(k);
          let end = k, pl = 0, pr = 0;
          while (end < h && band(end) === harmonic) { pl += mag[end] * mag[end]; pr += magR[end] * magR[end]; end++; }
          const g = pl > 0 ? Math.min(64, Math.sqrt(pr / pl)) : 0;
          for (; k < end; k++) { outRe[k] = L[0][k] * g; outIm[k] = L[1][k] * g; }
        }
      } else {
        const mine = envelope(mag, ws.sum, outRe), theirs = envelope(magR, ws.sum2, outIm);
        for (let k = 0; k < h; k++) {
          const g = mine[k] > 0 ? Math.min(64, theirs[k] / mine[k]) : 0;
          outRe[k] = L[0][k] * g;
          outIm[k] = L[1][k] * g;
        }
      }
    } else if (s.type === 'convolve') {
      let pl = 0, pr = 0, py = 0;
      for (let k = 0; k < h; k++) {
        outRe[k] = L[0][k] * R[0][k] - L[1][k] * R[1][k];
        outIm[k] = L[0][k] * R[1][k] + L[1][k] * R[0][k];
        pl += w[k] * mag[k] * mag[k];
        pr += w[k] * magR[k] * magR[k];
        py += w[k] * (outRe[k] * outRe[k] + outIm[k] * outIm[k]);
      }
      const g = py > 0 ? Math.sqrt(Math.sqrt(pl * pr) / py) : 0; // as loud as the two on average
      for (let k = 0; k < h; k++) { outRe[k] *= g; outIm[k] *= g; }
    } else if (s.type === 'phase') {
      for (let k = 0; k < h; k++) {
        const g = magR[k] > 0 ? mag[k] / magR[k] : 0;
        outRe[k] = magR[k] > 0 ? R[0][k] * g : L[0][k];
        outIm[k] = magR[k] > 0 ? R[1][k] * g : L[1][k];
      }
    } else if (s.type === 'louder') {
      for (let k = 0; k < h; k++) {
        const left = mag[k] >= magR[k];
        outRe[k] = left ? L[0][k] : R[0][k];
        outIm[k] = left ? L[1][k] : R[1][k];
      }
    }
    for (const X of [L, R]) {
      for (let k = 0; k < h; k++) {
        if (!w[k]) continue;
        const re = (X[0][k] + (outRe[k] - X[0][k]) * amount) * gain, im = (X[1][k] + (outIm[k] - X[1][k]) * amount) * gain;
        X[0][k] += (re - X[0][k]) * w[k];
        X[1][k] += (im - X[1][k]) * w[k];
      }
    }
  }

  // All the slots, on one block's two spectra.
  function process8(p, ws, start, sr, when) {
    const binHz = sr / ws.n, { L, R, w, h } = ws;
    const match = p.powerMatch || 0;
    const loud = () => { let t = 0; for (const X of [L, R]) for (let k = 0; k < h; k++) t += X[0][k] * X[0][k] + X[1][k] * X[1][k]; return t; };
    const before = match ? loud() : 0;
    // A band's mix: what it was given, blended with what it made of it.
    const bins = [L[0], L[1], R[0], R[1]];
    p.slots.forEach((set, i) => {
      const type = TYPES[set.type];
      if (!type || set.type === 'off' || set.on === false) return; // (switched off, its settings kept)
      // Its modulators move its settings, to where they are at this block's place in the song.
      const s = set.mods && set.mods.length ? { ...set, ...DSPof().modValues(set.mods, when, sr, set) } : set;
      const wet = clamp(s.mix ?? 1, 0, 1);
      if (wet < 1) {
        if (!ws.before) ws.before = bins.map((x) => new x.constructor(x.length));
        bins.forEach((x, c) => ws.before[c].set(x));
      }
      one(s, i, type);
      if (wet < 1) bins.forEach((x, c) => { const was = ws.before[c]; for (let k = 0; k < h; k++) x[k] = was[k] + (x[k] - was[k]) * wet; });
    });
    function one(s, i, type) {
      const soft = s.type === 'eq' ? s.value : 0;
      if (type.stereo) {
        rangeWeights(s, w, binHz, 0);
        together(s, ws, sr);
        return;
      }
      if (s.type === 'follow') {
        const f = pitchIn(s, ws, L, binHz), g = pitchIn(s, ws, R, binHz);
        rangeWeights(s, w, binHz, 0);
        applyMask(s, ws, L, binHz);
        move(L, ws, w, f && g ? clamp((g * 2 ** (semisOf(s.value) / 12)) / f, 0.25, 4) : 1, 0, s.amp <= -96 ? 0 : db(s.amp), start, sr);
        return;
      }
      for (const X of [L, R]) {
        rangeWeights(s, w, binHz, soft);
        applyMask(s, ws, X, binHz);
        single(s, i, ws, X, start, sr);
      }
    }
    if (match) {
      const after = loud();
      const g = after > 0 && before > 0 ? Math.min(32, Math.pow(before / after, 0.5 * match)) : 1;
      for (const X of [L, R]) for (let k = 0; k < h; k++) { X[0][k] *= g; X[1][k] *= g; }
    }
  }

  // ------------------------------------------------------------------ the stream
  // `at` is where in the song (in samples) the first sample given to it is.
  function stream(sr, at = 0) {
    const DSP = DSPof();
    let pos = at, n = 0, ws = null, inp = null, ola = null, mask = 0;
    const wet = [new Float32Array(DELAY_RING), new Float32Array(DELAY_RING)];
    let delayNow = null;
    function size(next) {
      n = next;
      ws = workspace(n);
      mask = 2 * n - 1;
      inp = [new Float64Array(2 * n), new Float64Array(2 * n)];
      ola = [new Float64Array(2 * n), new Float64Array(2 * n)];
    }

    // The block that ends with the newest sample.
    function frame(p, hop, overlap, when) {
      const start = pos + 1 - n, { re, im, L, R, h } = ws, window = windowOf(n);
      // (Both channels go through one transform, as its real and imaginary parts.)
      for (let i = 0; i < n; i++) {
        const k = (start + i) & mask;
        re[i] = inp[0][k] * window[i];
        im[i] = inp[1][k] * window[i];
      }
      DSP.fft(re, im);
      for (let k = 0; k < h; k++) {
        const j = (n - k) % n;
        L[0][k] = (re[k] + re[j]) / 2; L[1][k] = (im[k] - im[j]) / 2;
        R[0][k] = (im[k] + im[j]) / 2; R[1][k] = (re[j] - re[k]) / 2;
      }
      process8(p, ws, start, sr, when);
      L[1][0] = R[1][0] = L[1][h - 1] = R[1][h - 1] = 0;
      for (let k = 0; k < h; k++) {
        re[k] = L[0][k] - R[1][k]; im[k] = L[1][k] + R[0][k];
        if (k && k < h - 1) { re[n - k] = L[0][k] + R[1][k]; im[n - k] = R[0][k] - L[1][k]; }
      }
      DSP.fft(re, im, true);
      const scale = 2 / overlap; // the windows, squared, add up to overlap / 2
      for (let i = 0; i < n; i++) {
        const k = (start + i) & mask, g = window[i] * scale;
        ola[0][k] += re[i] * g;
        ola[1][k] += im[i] * g;
      }
    }

    // As many samples out as in, `latency(p)` samples late.
    // `here` is where in the song the first of them is, for the modulators (they go round with a loop;
    // left out, on from where the last ended).
    let clock = at;
    function process(p, left, right, out, here = clock) {
      clock = here + left.length;
      if (blockOf(p) !== n) size(blockOf(p));
      const overlap = OVERLAPS.includes(p.overlap) ? p.overlap : 4, hop = n / overlap, mix = p.mix ?? 1;
      const delay = delayOf(p, sr);
      if (delayNow === null) delayNow = delay;
      if (!out) out = [new Float32Array(left.length), new Float32Array(left.length)];
      for (let i = 0; i < left.length; i++) {
        const l = left[i], r = right[i], slotIn = pos & mask, slotOut = (pos - n) & mask;
        // What was here a block ago: the dry sound for the mix, then the new sample takes its place.
        const dryL = inp[0][slotOut], dryR = inp[1][slotOut];
        const wl = ola[0][slotOut], wr = ola[1][slotOut];
        ola[0][slotOut] = ola[1][slotOut] = 0;
        inp[0][slotIn] = l;
        inp[1][slotIn] = r;
        const d = pos & (DELAY_RING - 1);
        wet[0][d] = wl;
        wet[1][d] = wr;
        const from = (pos - delay) & (DELAY_RING - 1);
        let dl = wet[0][from], dr = wet[1][from];
        if (delayNow !== delay) { // a moved delay is faded to
          const t = Math.min(1, (i + 1) / Math.min(512, left.length)), old = (pos - delayNow) & (DELAY_RING - 1);
          dl = wet[0][old] + (dl - wet[0][old]) * t;
          dr = wet[1][old] + (dr - wet[1][old]) * t;
        }
        out[0][i] = dryL + (dl - dryL) * mix;
        out[1][i] = dryR + (dr - dryR) * mix;
        if (((pos + 1) & (hop - 1)) === 0) frame(p, hop, overlap, Math.max(0, here + i + 1 - n / 2));
        pos++;
      }
      delayNow = delay;
      return out;
    }
    return { process };
  }

  // A whole recording (one or two channels) through it, from its start and in time with it.
  function apply(track, sr, p) {
    const l = track[0], r = track[1] || track[0], total = l.length, late = latency(p), s = stream(sr);
    const out = [new Float32Array(total), new Float32Array(total)], PIECE = 4096;
    const a = new Float32Array(PIECE), b = new Float32Array(PIECE), made = [new Float32Array(PIECE), new Float32Array(PIECE)];
    for (let done = 0; done < total + late; done += PIECE) {
      a.fill(0);
      b.fill(0);
      if (done < total) { a.set(l.subarray(done, done + PIECE)); b.set(r.subarray(done, done + PIECE)); }
      s.process(p, a, b, made);
      for (let c = 0; c < 2; c++) {
        const from = Math.max(0, late - done), to = Math.min(PIECE, late + total - done);
        if (to > from) out[c].set(made[c].subarray(from, to), done + from - late);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ the transient designer, spectrally
  // The transient designer with "Spectral" on. Short blocks are put through the same windows and
  // ranges as the slots above, but only round each hit, which it finds itself: from `specBefore` ms
  // ahead of a hit to `specAfter` ms past it, fading in over `specAttack` ms and out over
  // `specRelease` ms. Inside that, the frequencies that jumped at the hit get `attackDb` and the
  // others `sustainDb`, each band adding its own. Outside it the sound is handed on untouched.
  const HIT_MARGIN = 0.002, HIT_BANDS = 8;
  const HIT_DEFAULTS = { specBefore: 5, specAfter: 60, specAttack: 2, specRelease: 30, specBlock: 1, specBands: 3 };
  function hitShape(p, sr) {
    const ms = (key, most) => Math.round((clamp(+(p[key] ?? HIT_DEFAULTS[key]) || 0, 0, most) / 1000) * sr);
    const n = BLOCKS[clamp(Math.round(p.specBlock ?? 1), 0, 3)], hop = n / 4;
    const before = ms('specBefore', 200), after = ms('specAfter', 1000), fadeIn = ms('specAttack', 200), fadeOut = ms('specRelease', 1000);
    const early = Math.ceil(before / hop) + 3; // blocks looked ahead of the one being made
    // (With a threshold, a hit's level is read for a moment before it is judged.)
    const margin = (p.trigDb ?? -60) > -60 ? 0.012 : HIT_MARGIN;
    const late = Math.max(n + early * hop, before + fadeIn + Math.round(margin * sr));
    return { n, hop, before, after, fadeIn, fadeOut, early, late };
  }
  const hitLatency = (p, sr) => hitShape(p, sr).late;
  const hitReach = (p, sr) => { const { late } = hitShape(p, sr); return { past: late + sr, ahead: late }; };
  const hitBandCount = (p) => clamp(Math.round(p.specBands ?? HIT_DEFAULTS.specBands), 1, HIT_BANDS);
  // The range of band i of `count`: equal shares of the octaves from 20 Hz to 20 kHz.
  const hitBandRange = (i, count) => [LOW * (HIGH / LOW) ** (i / count), LOW * (HIGH / LOW) ** ((i + 1) / count)];

  // `songOf` says where in the song a sample of the stream is (it goes round with a loop).
  function hitStream(sr, at = 0, songOf = (s) => s) {
    const DSP = DSPof();
    let pos = at, n = 0, early = -1, ws = null, frames = null, size = 0, mask = 0, made = 0;
    let inp = null, ola = null, slow = null, held = null, until = null, gain = null, rise = null, fall = null;
    let weights = null, bands = 0, strong = null;
    // Where hits are: a quick follower jumping well above a slower one, on the sound itself and on
    // its sample-to-sample changes (so a hat over a held bass is still seen).
    const followers = [0, 1].map(() => ({ fast: 0, slow: 0 }));
    const hits = [];
    let last = -1e9, latest = null, prevL = 0, prevR = 0;
    const fall30 = Math.exp(-1 / (0.03 * sr)), up = 1 - Math.exp(-1 / (0.03 * sr)), down = 1 - Math.exp(-1 / (0.08 * sr));

    function detect(l, r) {
      const x = [Math.max(Math.abs(l), Math.abs(r)), Math.max(Math.abs(l - prevL), Math.abs(r - prevR))];
      prevL = l; prevR = r;
      let found = false;
      for (let b = 0; b < 2; b++) {
        const f = followers[b];
        f.fast = Math.max(x[b], f.fast * fall30);
        if (f.fast > 2 * f.slow && f.fast > 0.005) found = true;
        f.slow += (f.fast - f.slow) * (f.fast > f.slow ? up : down);
      }
      if (found) {
        if (pos - last > 0.04 * sr) { latest = { at: pos - Math.round(0.001 * sr), peak: 0 }; hits.push(latest); }
        last = pos;
      }
      if (latest && pos - latest.at < 0.011 * sr) latest.peak = Math.max(latest.peak, x[0]);
    }

    function resize(p, shape) {
      n = shape.n; early = shape.early;
      ws = workspace(n);
      size = 1;
      while (size < shape.late + 2 * n + 16) size *= 2;
      mask = size - 1;
      inp = [new Float32Array(size), new Float32Array(size)];
      ola = [new Float64Array(size), new Float64Array(size)];
      const F = () => new Float32Array(ws.h);
      frames = Array.from({ length: early + 1 }, () => ({ X: [F(), F(), F(), F()], t: F() }));
      slow = F(); held = F(); strong = F(); gain = F(); rise = F(); fall = F();
      until = new Float64Array(ws.h);
      made = 0;
      bands = 0;
    }

    // Each band's share of each bin.
    function ranges(count) {
      bands = count;
      weights = Array.from({ length: count }, (_, i) => {
        const w = new Float64Array(ws.h), [lo, hi] = hitBandRange(i, count);
        rangeWeights({ lo: i ? lo : LOW, hi: i < count - 1 ? hi : HIGH }, w, sr / n, count > 1 ? 0.25 : 0);
        return w;
      });
    }

    // The block ending with the newest sample: its spectra, and how much each bin has just jumped.
    function analyse(frame, hop) {
      const start = pos + 1 - n, { re, im, h } = ws, window = windowOf(n), [Lr, Li, Rr, Ri] = frame.X;
      for (let i = 0; i < n; i++) {
        const k = (start + i) & mask;
        re[i] = inp[0][k] * window[i];
        im[i] = inp[1][k] * window[i];
      }
      DSP.fft(re, im);
      const sum = ws.sum;
      sum[0] = 0;
      for (let k = 0; k < h; k++) {
        const j = (n - k) % n;
        Lr[k] = (re[k] + re[j]) / 2; Li[k] = (im[k] - im[j]) / 2;
        Rr[k] = (im[k] + im[j]) / 2; Ri[k] = (re[j] - re[k]) / 2;
        sum[k + 1] = sum[k] + Lr[k] * Lr[k] + Li[k] * Li[k] + Rr[k] * Rr[k] + Ri[k] * Ri[k];
      }
      // Levels are read over a few neighbouring bins, so that noise does not count as a row of hits.
      const follow = 1 - Math.exp(-hop / (0.04 * sr)), floor = n * 5e-5;
      for (let k = 0; k < h; k++) {
        const half = Math.max(3, Math.round(k * 0.06)), a = Math.max(0, k - half), b = Math.min(h, k + half + 1);
        const m = Math.sqrt(Math.max(0, sum[b] - sum[a]) / (b - a));
        frame.t[k] = clamp((20 * Math.log10((m + 1e-12) / (slow[k] + floor)) - 3) / 9, 0, 1);
        slow[k] += (m - slow[k]) * follow;
      }
    }

    // The block `early` blocks back, with each bin turned up or down, added into what comes out.
    function synthesise(p, drive, shape) {
      const { n: N, hop } = shape, { re, im, h } = ws, window = windowOf(N);
      const j = made - early, frame = frames[j % (early + 1)];
      const start = pos + 1 - early * hop - N;
      const count = hitBandCount(p);
      if (count !== bands) ranges(count);
      const now = Math.max(0, start + N / 2), att = drive.attAt(now), sus = drive.susAt(now);
      rise.fill(0); fall.fill(0);
      for (let i = 0; i < count; i++) {
        const set = (p.specBandSet && p.specBandSet[i]) || {}, on = set.on !== false;
        const a = on ? att * db(set.attackDb || 0) : 1, s = on ? sus * db(set.sustainDb || 0) : 1, w = weights[i];
        for (let k = 0; k < h; k++) { rise[k] += w[k] * a; fall[k] += w[k] * s; }
      }
      // A bin counts as part of the hit if it jumps within the blocks ahead, and for `after` past it.
      strong.set(frame.t);
      for (let i = 1; i <= early; i++) {
        const t = frames[(j + i) % (early + 1)].t;
        for (let k = 0; k < h; k++) if (t[k] > strong[k]) strong[k] = t[k];
      }
      const stay = Math.ceil((shape.after + shape.fadeOut) / hop);
      for (let k = 0; k < h; k++) {
        if (frame.t[k] >= held[k] || j > until[k]) { held[k] = frame.t[k]; until[k] = j + stay; }
        const t = Math.max(strong[k], held[k]);
        gain[k] = fall[k] + (rise[k] - fall[k]) * t;
      }
      const [Lr, Li, Rr, Ri] = frame.X;
      for (let k = 0; k < h; k++) {
        const g = gain[k], lr = Lr[k] * g, li = k && k < h - 1 ? Li[k] * g : 0, rr = Rr[k] * g, ri = k && k < h - 1 ? Ri[k] * g : 0;
        re[k] = lr - ri; im[k] = li + rr;
        if (k && k < h - 1) { re[N - k] = lr + ri; im[N - k] = rr - li; }
      }
      DSP.fft(re, im, true);
      for (let i = 0; i < N; i++) {
        const k = (start + i) & mask, g = window[i] * 0.5; // four overlaps, windowed twice
        ola[0][k] += re[i] * g;
        ola[1][k] += im[i] * g;
      }
    }

    // How far into a hit's window sample s is: 0 outside, 1 from `before` to `after`.
    function open(s, p, shape) {
      const { before, after, fadeIn, fadeOut } = shape;
      const shapeAt = (x, o) => {
        const from = o - before, to = o + after;
        if (x < from - fadeIn || x >= to + fadeOut) return 0;
        return x < from ? (x - from + fadeIn + 1) / (fadeIn + 1) : x < to ? 1 : 1 - (x - to + 1) / (fadeOut + 1);
      };
      let most = 0;
      if (p.useHits) { // the markers it was given, in order
        const list = p.useHits, x = songOf(s);
        let lo = 0, hi = list.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] + after + fadeOut > x) hi = mid; else lo = mid + 1; }
        for (let i = lo; i < list.length && list[i] - before - fadeIn <= x; i++) most = Math.max(most, shapeAt(x, list[i]));
        return most;
      }
      // Those it found itself, but for the quiet ones and the places it is told to pass over.
      while (hits.length && s >= hits[0].at + after + fadeOut) hits.shift();
      const least = (p.trigDb ?? -60) > -60 ? db(p.trigDb) : 0;
      for (const hit of hits) {
        if (s < hit.at - before - fadeIn) break;
        if (hit.peak < least && least) continue;
        if (p.skipHits) { const x = songOf(hit.at); if (p.skipHits.some((o) => Math.abs(o - x) <= 0.02 * sr)) continue; }
        most = Math.max(most, shapeAt(s, hit.at));
      }
      return most;
    }

    // As many samples out as in, `hitLatency(p, sr)` samples late.
    function process(p, left, right, out) {
      const shape = hitShape(p, sr);
      if (shape.n !== n || shape.early !== early || shape.late + 2 * shape.n + 16 > size) resize(p, shape);
      const drive = DSP.transientDrive(p, sr, { mix: p.mix ?? 1, attackDb: p.attackDb || 0, sustainDb: p.sustainDb || 0, driveDb: 0, pitchAmount: 0, layerHz: 55, noiseHz: 6000 });
      if (!out) out = [new Float32Array(left.length), new Float32Array(left.length)];
      for (let i = 0; i < left.length; i++) {
        const l = left[i], r = right[i];
        inp[0][pos & mask] = l;
        inp[1][pos & mask] = r;
        detect(l, r);
        if (((pos + 1) & (shape.hop - 1)) === 0) {
          analyse(frames[made % (early + 1)], shape.hop);
          if (made >= early) synthesise(p, drive, shape);
          made++;
        }
        const s = pos - shape.late, k = s & mask;
        const dryL = inp[0][k], dryR = inp[1][k], wetL = ola[0][k], wetR = ola[1][k];
        ola[0][k] = ola[1][k] = 0;
        const e = open(s, p, shape), by = e > 0 ? e * drive.mixAt(Math.max(0, s)) : 0;
        out[0][i] = by ? dryL + (wetL - dryL) * by : dryL;
        out[1][i] = by ? dryR + (wetR - dryR) * by : dryR;
        pos++;
      }
      return out;
    }
    return { process };
  }

  // A whole recording through it, from its start and in time with it.
  function hitApply(track, sr, p) {
    const l = track[0], r = track[1] || track[0], total = l.length, late = hitLatency(p, sr), s = hitStream(sr);
    const out = [new Float32Array(total), new Float32Array(total)], PIECE = 4096;
    const a = new Float32Array(PIECE), b = new Float32Array(PIECE), made = [new Float32Array(PIECE), new Float32Array(PIECE)];
    for (let done = 0; done < total + late; done += PIECE) {
      a.fill(0);
      b.fill(0);
      if (done < total) { a.set(l.subarray(done, done + PIECE)); b.set(r.subarray(done, done + PIECE)); }
      s.process(p, a, b, made);
      for (let c = 0; c < 2; c++) {
        const from = Math.max(0, late - done), to = Math.min(PIECE, late + total - done);
        if (to > from) out[c].set(made[c].subarray(from, to), done + from - late);
      }
    }
    return track.length > 1 ? out : [out[0]];
  }

  const api = { HIT_DEFAULTS, HIT_BANDS, hitShape, hitLatency, hitReach, hitBandCount, hitBandRange, hitStream, hitApply, SLOTS, HARMONICS, BLOCKS, OVERLAPS, LOW, HIGH, TYPES, MASKS, FACTORY, fresh, slot, blockOf, delayOf, latency, reach, semisOf, hzShiftOf, noteOf, noteHz, thresholdDbOf, contrastOf, detectPitch, stream, apply };
  api.source = String(blockFxModule); // for the audio thread and the workers (after DSP's)
  if (typeof module !== 'undefined') module.exports = api;
  else root.BlockFx = api;
})(this);
