// Deconstruct: splits a sound into transients, tones, resonances, reverb and noise. Every point of a
// short-time spectrum is shared out between the five with weights that add up to exactly 1, and both
// channels get the same weights, so the parts add back to the original and the stereo picture stays.
// Changes are made as a difference added to the input, so with every part at rest nothing moves at all.
// Everything a frame needs is within a few frames either side of it: a whole recording and the same
// recording played a block at a time come out alike. No page code here.
(function unmixModule(root) {
  'use strict';

  const DSP = root.DSP || require('./dsp.js');
  const TAU = Math.PI * 2;
  const N = 2048, HOP = 512, K = N / 2 + 1;
  const HALF_T = 8, HALF_F = 8; // median lengths either side, in frames and in bins
  const BACK = HALF_T, AHEAD = 10; // frames a frame's weights are worked out from
  const PARTS = ['transients', 'tones', 'resonances', 'reverb', 'noise'];
  const NAMES = { transients: 'Transients', tones: 'Tones', resonances: 'Resonances', reverb: 'Reverb', noise: 'Noise' };
  const COLOURS = { transients: '#ff5d5d', tones: '#4db4ff', resonances: '#ffd34d', reverb: '#b57bff', noise: '#8b95a5' };
  const NP = PARTS.length;
  // Square-root Hann going in and coming out: with four frames on every sample they add up to 2.
  const WINDOW = Float64Array.from({ length: N }, (_, i) => Math.sin((Math.PI * i) / N));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const ramp = (v, lo, hi) => clamp((v - lo) / (hi - lo), 0, 1);

  const freshPart = () => ({ level: 1, mid: 1, side: 1, mute: false, solo: false, lowHz: 0, highHz: 24000 });
  const fresh = () => ({
    sens: { transient: 0.5, tonal: 0.5, decay: 0.5, stereo: 0.5 },
    parts: Object.fromEntries(PARTS.map((id) => [id, freshPart()])),
  });
  const settingsOf = (p = {}) => ({
    sens: { ...fresh().sens, ...(p.sens || {}) },
    parts: Object.fromEntries(PARTS.map((id) => [id, { ...freshPart(), ...((p.parts || {})[id] || {}) }])),
  });

  // What each part is turned to at each frequency, for the middle and the sides; null if all rest.
  function gainsOf(sr, parts) {
    const solo = PARTS.some((id) => parts[id].solo);
    const mid = new Float64Array(NP * K), side = new Float64Array(NP * K);
    let moved = false;
    PARTS.forEach((id, p) => {
      const s = parts[id];
      for (let k = 0; k < K; k++) {
        const hz = (k * sr) / N, inside = hz >= s.lowHz && (hz <= s.highHz || s.highHz >= sr / 2);
        let m = 1, d = 1;
        if (solo) {
          const on = s.solo && !s.mute && inside ? s.level : 0;
          m = on * s.mid; d = on * s.side;
        } else if (inside) {
          const on = s.mute ? 0 : s.level;
          m = on * s.mid; d = on * s.side;
        }
        mid[p * K + k] = m - 1;
        side[p * K + k] = d - 1;
        if (m !== 1 || d !== 1) moved = true;
      }
    });
    return moved ? { mid, side } : null;
  }

  // ------------------------------------------------------------------ analysis

  function median(a, n) {
    for (let i = 1; i < n; i++) {
      const v = a[i];
      let j = i - 1;
      while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; }
      a[j + 1] = v;
    }
    return a[n >> 1];
  }

  // Frame `f` begins at sample f * HOP; `read(c, i)` gives the input there (silence outside).
  function spectrum(read, f) {
    const re = new Float64Array(N), im = new Float64Array(N), at = f * HOP;
    for (let j = 0; j < N; j++) { re[j] = read(0, at + j) * WINDOW[j]; im[j] = read(1, at + j) * WINDOW[j]; }
    DSP.fft(re, im, false); // both channels in one transform
    const s = {
      lr: new Float64Array(K), li: new Float64Array(K), rr: new Float64Array(K), ri: new Float64Array(K),
      amp: new Float32Array(K), across: new Float32Array(K), db: new Float32Array(K), peak: new Float32Array(K),
    };
    const power = new Float64Array(K);
    for (let k = 0; k < K; k++) {
      const m = (N - k) % N;
      s.lr[k] = (re[k] + re[m]) / 2; s.li[k] = (im[k] - im[m]) / 2;
      s.rr[k] = (im[k] + im[m]) / 2; s.ri[k] = (re[m] - re[k]) / 2;
      power[k] = s.lr[k] ** 2 + s.li[k] ** 2 + s.rr[k] ** 2 + s.ri[k] ** 2;
      s.amp[k] = Math.sqrt(power[k]);
    }
    const near = new Float32Array(2 * HALF_F + 1), peaks = new Float32Array(K);
    for (let k = 0; k < K; k++) {
      let n = 0;
      for (let j = Math.max(0, k - HALF_F); j <= Math.min(K - 1, k + HALF_F); j++) near[n++] = s.amp[j];
      s.across[k] = median(near, n); // the level across neighbouring pitches: what is broad
      let sum = 0, count = 0;
      // (Wide enough that a note with vibrato doesn't seem to die each time it moves over a bin.)
      for (let j = Math.max(0, k - 6); j <= Math.min(K - 1, k + 6); j++) { sum += power[j]; count++; }
      s.db[k] = 10 * Math.log10(sum / count + 1e-10);
      if (k > 0 && k < K - 1 && s.amp[k] >= s.amp[k - 1] && s.amp[k] >= s.amp[k + 1]) peaks[k] = ramp(s.amp[k] / (s.across[k] + 1e-9), 4, 8);
    }
    for (let k = 0; k < K; k++) for (let j = Math.max(0, k - 3); j <= Math.min(K - 1, k + 3); j++) if (peaks[j] > s.peak[k]) s.peak[k] = peaks[j];
    return s;
  }

  // The five weights for frame `f`, as one array of NP * K.
  function weights(frame, f, sr, sens) {
    const near = [];
    for (let t = f - BACK; t <= f + AHEAD; t++) near[t - f + BACK] = frame(t);
    const here = near[BACK], raw = new Float32Array(NP * K), along = new Float32Array(2 * HALF_T + 1);
    const hitFrom = 1.5 - sens.transient, toneFrom = 1.2 - sens.tonal, fallFrom = 34 - 30 * sens.decay; // dB a second
    // The slope of each bin's level, from a little before this frame to well after it.
    const FROM = -1, TO = 10, MID = (FROM + TO) / 2;
    let spread = 0;
    for (let t = FROM; t <= TO; t++) spread += (t - MID) ** 2;
    // How alike the two channels are around each point: less alike means more like a room.
    const xr = new Float64Array(K), xi = new Float64Array(K), pl = new Float64Array(K), pr = new Float64Array(K);
    for (let t = -3; t <= 3; t++) {
      const s = near[BACK + t];
      for (let k = 0; k < K; k++) {
        xr[k] += s.lr[k] * s.rr[k] + s.li[k] * s.ri[k];
        xi[k] += s.li[k] * s.rr[k] - s.lr[k] * s.ri[k];
        pl[k] += s.lr[k] ** 2 + s.li[k] ** 2;
        pr[k] += s.rr[k] ** 2 + s.ri[k] ** 2;
      }
    }
    const fall = new Float64Array(K); // how fast each bin is dying away, in dB a second
    for (let t = FROM; t <= TO; t++) {
      const db = near[BACK + t].db, by = (-(t - MID) * (sr / HOP)) / spread;
      for (let k = 0; k < K; k++) fall[k] += by * db[k];
    }
    for (let k = 0; k < K; k++) {
      for (let t = -HALF_T; t <= HALF_T; t++) along[t + HALF_T] = near[BACK + t].amp[k];
      const held = median(along, 2 * HALF_T + 1); // the level through time: what lasts
      const r = Math.log2((here.across[k] + 1e-7) / (held + 1e-7));
      const hit = ramp(r, hitFrom, hitFrom + 1);
      let tone = ramp(-r, toneFrom, toneFrom + 1);
      let moving = 0; // a peak that stays about here, even as it slides
      for (let t = -3; t <= 3; t++) moving += near[BACK + t].peak[k];
      tone = Math.max(tone, ramp(moving / 7, 0.6, 0.9));
      const falling = fall[k];
      let dying = ramp(falling, fallFrom, fallFrom + 30);
      let cr = 0, ci = 0, a = 0, b = 0;
      for (let j = Math.max(0, k - 2); j <= Math.min(K - 1, k + 2); j++) { cr += xr[j]; ci += xi[j]; a += pl[j]; b += pr[j]; }
      const apart = a > 1e-12 && b > 1e-12 ? clamp(1 - (cr * cr + ci * ci) / (a * b), 0, 1) : 0;
      const room = Math.min(1, dying * (1 + 2 * sens.stereo * apart));
      const rest = 1 - hit;
      raw[k] = hit;
      raw[K + k] = rest * tone * (1 - dying);
      raw[2 * K + k] = rest * tone * dying;
      raw[3 * K + k] = rest * (1 - tone) * room;
    }
    // Smoothed a little from bin to bin (less warbling); the last part is whatever is left, so the sum is 1.
    const out = new Float32Array(NP * K);
    for (let k = 0; k < K; k++) {
      let left = 1;
      for (let p = 0; p < NP - 1; p++) {
        const d = p * K, v = 0.25 * raw[d + Math.max(0, k - 1)] + 0.5 * raw[d + k] + 0.25 * raw[d + Math.min(K - 1, k + 1)];
        out[d + k] = v;
        left -= out[d + k];
      }
      out[(NP - 1) * K + k] = Math.max(0, left);
    }
    return out;
  }

  // Spectra made once each, and forgotten when the work has moved on.
  function cache(read) {
    const made = new Map();
    const frame = (f) => {
      let s = made.get(f);
      if (!s) made.set(f, (s = spectrum(read, f)));
      return s;
    };
    frame.drop = (before) => { for (const f of made.keys()) if (f < before) made.delete(f); };
    return frame;
  }

  // One inverse transform for both channels: fills `re` with the left and `im` with the right.
  function back(lr, li, rr, ri, re, im) {
    for (let k = 0; k < K; k++) {
      const edge = k === 0 || k === K - 1;
      const a = lr[k], b = edge ? 0 : li[k], c = rr[k], d = edge ? 0 : ri[k];
      re[k] = a - d; im[k] = b + c;
      if (!edge) { re[N - k] = a + d; im[N - k] = c - b; }
    }
    DSP.fft(re, im, true);
  }

  // ------------------------------------------------------------ playing and applying

  // For the player (see live.js `marked`) and for `apply`: a stretch of the song at a time.
  // `x` holds the input, with x[c][at] the sample at `from`.
  function run(sr, params) {
    const { sens, parts } = settingsOf(params), gains = gainsOf(sr, parts);
    return {
      past: N + (BACK + 1) * HOP,
      ahead: N + AHEAD * HOP,
      block(x, at, from, count, hits, length, state) {
        const out = [new Float32Array(count), new Float32Array(count)];
        for (let c = 0; c < 2; c++) for (let i = 0; i < count; i++) out[c][i] = x[c][at + i] || 0;
        if (!gains) return out;
        const read = (c, i) => x[c][at + i - from] || 0;
        if (state.next !== from) { state.spectra = null; state.changes = new Map(); }
        state.next = from + count;
        const spectra = state.spectra || (state.spectra = cache((c, i) => state.read(c, i)));
        state.read = read;
        const first = Math.floor((from - N) / HOP) + 1, last = Math.floor((from + count - 1) / HOP);
        for (let f = first; f <= last; f++) {
          let change = state.changes.get(f);
          if (!change) {
            const w = weights(spectra, f, sr, sens), s = spectra(f);
            const lr = new Float64Array(K), li = new Float64Array(K), rr = new Float64Array(K), ri = new Float64Array(K);
            for (let k = 0; k < K; k++) {
              let gm = 0, gs = 0;
              for (let p = 0; p < NP; p++) { gm += w[p * K + k] * gains.mid[p * K + k]; gs += w[p * K + k] * gains.side[p * K + k]; }
              const mr = ((s.lr[k] + s.rr[k]) / 2) * gm, mi = ((s.li[k] + s.ri[k]) / 2) * gm;
              const sr_ = ((s.lr[k] - s.rr[k]) / 2) * gs, si = ((s.li[k] - s.ri[k]) / 2) * gs;
              lr[k] = mr + sr_; li[k] = mi + si; rr[k] = mr - sr_; ri[k] = mi - si;
            }
            const re = new Float64Array(N), im = new Float64Array(N);
            back(lr, li, rr, ri, re, im);
            for (let j = 0; j < N; j++) { re[j] *= WINDOW[j] / 2; im[j] *= WINDOW[j] / 2; }
            state.changes.set(f, (change = [re, im]));
          }
          const begin = f * HOP;
          for (let i = Math.max(from, begin), stop = Math.min(from + count, begin + N); i < stop; i++) {
            out[0][i - from] += change[0][i - begin];
            out[1][i - from] += change[1][i - begin];
          }
        }
        for (const f of state.changes.keys()) if (f < first) state.changes.delete(f);
        spectra.drop(first - BACK);
        return out;
      },
    };
  }

  const both = (track) => [track[0], track[1] || track[0]];

  // A whole recording (one or two channels) with its parts turned as set.
  function apply(track, sr, params) {
    const x = both(track), n = x[0].length, how = run(sr, params), state = {};
    const out = [new Float32Array(n), new Float32Array(n)];
    const STEP = 4096;
    for (let from = 0; from < n; from += STEP) {
      const done = how.block(x, from, from, Math.min(STEP, n - from), [], n, state);
      out[0].set(done[0], from);
      out[1].set(done[1], from);
    }
    return out.slice(0, track.length);
  }

  // Every frame that touches the recording, with its weights.
  function everyFrame(track, sr, sens, each) {
    const x = both(track), n = x[0].length, spectra = cache((c, i) => x[c][i] || 0);
    for (let f = 1 - N / HOP; f * HOP < n; f++) {
      each(f, spectra(f), weights(spectra, f, sr, sens));
      spectra.drop(f - BACK);
    }
  }

  // The five parts as recordings of their own: { transients: [L, R], ... } (one channel for mono).
  // The last is the original less the others, so together they are the original to the last bit or so.
  function separate(track, sr, settings) {
    const { sens } = settingsOf(settings), n = track[0].length;
    const parts = PARTS.map(() => [new Float32Array(n), new Float32Array(n)]);
    const lr = new Float64Array(K), li = new Float64Array(K), rr = new Float64Array(K), ri = new Float64Array(K);
    const re = new Float64Array(N), im = new Float64Array(N);
    everyFrame(track, sr, sens, (f, s, w) => {
      const begin = f * HOP, lo = Math.max(0, begin), hi = Math.min(n, begin + N);
      for (let p = 0; p < NP - 1; p++) {
        for (let k = 0; k < K; k++) {
          const g = w[p * K + k];
          lr[k] = s.lr[k] * g; li[k] = s.li[k] * g; rr[k] = s.rr[k] * g; ri[k] = s.ri[k] * g;
        }
        back(lr, li, rr, ri, re, im);
        for (let i = lo; i < hi; i++) {
          const j = i - begin, v = WINDOW[j] / 2;
          parts[p][0][i] += re[j] * v;
          parts[p][1][i] += im[j] * v;
        }
      }
    });
    const x = both(track);
    for (let c = 0; c < 2; c++) {
      const rest = parts[NP - 1][c];
      for (let i = 0; i < n; i++) {
        let left = x[c][i];
        for (let p = 0; p < NP - 1; p++) left -= parts[p][c][i];
        rest[i] = left;
      }
    }
    return Object.fromEntries(PARTS.map((id, p) => [id, parts[p].slice(0, track.length)]));
  }

  // The picture: which part has most of each point, how loud it is there, and each part's share.
  function analyse(track, sr, settings, cols = 800, rows = 200) {
    const { sens } = settingsOf(settings), n = track[0].length;
    const energy = new Float32Array(cols * rows * NP), share = new Array(NP).fill(0);
    // Each row's bins, one at least, so the low rows (narrower than a bin) are not left empty.
    const hz = (row) => 30 * (sr / 2 / 30) ** (row / rows);
    const span = Array.from({ length: rows }, (_, row) => {
      const lo = clamp(Math.round((hz(row) * N) / sr), 1, K - 1);
      return [lo, Math.max(lo + 1, Math.min(K, Math.round((hz(row + 1) * N) / sr)))];
    });
    everyFrame(track, sr, sens, (f, s, w) => {
      const col = clamp(Math.floor(((f * HOP + N / 2) / n) * cols), 0, cols - 1);
      for (let k = 1; k < K; k++) {
        const power = s.amp[k] ** 2;
        for (let p = 0; p < NP; p++) share[p] += power * w[p * K + k];
      }
      span.forEach(([lo, hi], row) => {
        for (let k = lo; k < hi; k++) {
          const power = s.amp[k] ** 2;
          for (let p = 0; p < NP; p++) energy[(row * cols + col) * NP + p] += power * w[p * K + k];
        }
      });
    });
    const level = new Float32Array(cols * rows), part = new Uint8Array(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      let best = 0, total = 0;
      for (let p = 0; p < NP; p++) {
        total += energy[i * NP + p];
        if (energy[i * NP + p] > energy[i * NP + best]) best = p;
      }
      level[i] = total;
      part[i] = best;
    }
    for (let col = 1; col < cols; col++) {
      let empty = true;
      for (let row = 0; row < rows && empty; row++) empty = !level[row * cols + col];
      if (!empty) continue;
      for (let row = 0; row < rows; row++) { level[row * cols + col] = level[row * cols + col - 1]; part[row * cols + col] = part[row * cols + col - 1]; }
    }
    const all = share.reduce((a, b) => a + b, 0) || 1;
    return { cols, rows, level, part, share: share.map((v) => v / all) };
  }

  // ------------------------------------------------------------------- layers

  const silent = (audio) => audio.every((ch) => ch.every((v) => Math.abs(v) < 1e-6));

  // The middle and the sides of a sound as two sounds that add back to it.
  function midSide(track) {
    const [l, r] = both(track);
    const mid = Float32Array.from(l, (v, i) => (v + r[i]) / 2);
    const side = Float32Array.from(l, (v, i) => v - mid[i]);
    const other = Float32Array.from(r, (v, i) => v - mid[i]); // the right's own remainder, so it too adds back
    return { mid: [mid, mid.slice()], side: [side, other] };
  }

  // Parts (from `separate`) as a list of layers, the silent ones left out.
  function layers(parts, { sides = false } = {}) {
    const out = [];
    for (const id of PARTS) {
      const audio = parts[id];
      if (silent(audio)) continue;
      if (sides && audio.length > 1) {
        const two = midSide(audio);
        for (const which of ['mid', 'side']) if (!silent(two[which])) out.push({ part: id, side: which, name: `${NAMES[id]} (${which})`, audio: two[which] });
      } else out.push({ part: id, side: '', name: NAMES[id], audio });
    }
    return out;
  }

  // Sounds added together, each at its own volume.
  function combine(list) {
    const length = Math.max(...list.map((t) => t.audio[0].length)), channels = Math.max(...list.map((t) => t.audio.length));
    return Array.from({ length: channels }, (_, c) => {
      const out = new Float32Array(length);
      for (const { audio, gain = 1 } of list) {
        const ch = audio[Math.min(c, audio.length - 1)];
        for (let i = 0; i < ch.length; i++) out[i] += ch[i] * gain;
      }
      return out;
    });
  }

  const api = { N, HOP, PARTS, NAMES, COLOURS, fresh, settingsOf, run, apply, separate, analyse, midSide, layers, combine };
  api.source = String(unmixModule); // for the audio thread and the workers (after DSP's)
  if (typeof module !== 'undefined') module.exports = api;
  else root.Unmix = api;
})(this);
