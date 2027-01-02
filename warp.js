// Warping a clip: markers pin places in the recording to beats, and a mode says how the sound
// between them is made longer or shorter. Everything here is pure sums on arrays, so it runs in a
// worker (which is made from this function's own text), and in node for the tests.
//   repitch  the recording is read faster or slower: pitch follows speed
//   beats    each piece between hits (or beat divisions) is played as recorded from its new place
//   tones    overlapping grains, each taken where it carries on best from the one before
//   texture  overlapping grains from about the right place, scattered by `flux`
//   complex  a phase vocoder (FFT), with each peak's neighbourhood kept in step with it
//   pro      the same, with the spectrum's outline (formants) held while the pitch moves
'use strict';

function warpKernel(root) {
  const MODES = ['beats', 'tones', 'texture', 'repitch', 'complex', 'pro'];
  const DEFAULTS = { on: false, mode: 'beats', preserve: 'transients', loop: 'forward', env: 100,
    grain: 30, texture: 65, flux: 25, formants: 100, envelope: 128, reverse: false, fade: true, gain: 0, st: 0, cents: 0,
    // `stretch`: pitch changes length too. `tape`: the whole clip's pitch in Re-pitch. `leadSt`: the
    // pitch of the slice before the first marker (the others carry theirs, `st`, on their marker).
    stretch: false, tape: 0, leadSt: 0 };
  const DIVISIONS = { '1 bar': 4, '1/2': 2, '1/4': 1, '1/8': 0.5, '1/16': 0.25, '1/32': 0.125 };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pitchRatio = (set) => (set.on && set.mode === 'repitch' ? 1 : 2 ** (((set.st || 0) + (set.cents || 0) / 100) / 12));
  // How far a warp slice with its own pitch of `st` semitones is pitched altogether.
  const sliceRatio = (set, st) => 2 ** (((set.mode === 'repitch' ? set.tape || 0 : (set.st || 0) + (set.cents || 0) / 100) + (st || 0)) / 12);
  // Whether a slice's pitch makes it longer or shorter: always as tape does, else if asked for.
  const ripples = (set) => set.on && (set.mode === 'repitch' || !!set.stretch);

  // ------------------------------------------------------------------- the time map

  // The anchor points {s: sample of the recording, t: sample of the result}. Without warping the
  // recording is only read faster or slower (by the pitch). `markers` are {s, b, st}, b in beats,
  // st the pitch of the slice that starts there. Where pitch changes length, each slice is as much
  // shorter or longer as it is higher or lower and all after it moves along (`.base`: as it was).
  function anchors(len, set, markers, sr, bpm, own) {
    if (!set.on) return [{ s: 0, t: 0 }, { s: len, t: len / pitchRatio(set) }];
    const spb = (sr * 60) / bpm, ownSpb = (sr * 60) / own;
    const list = markers.filter((m) => m.s >= 0 && m.s <= len).slice().sort((a, b) => a.s - b.s).map((m) => ({ s: m.s, t: m.b * spb, st: m.st || 0 }));
    if (!list.length) list.push({ s: 0, t: 0 });
    // Beyond the outermost markers the clip's own tempo carries on.
    const first = list[0], last = list[list.length - 1];
    if (first.s > 0) list.unshift({ s: 0, t: first.t - (first.s / ownSpb) * spb, st: set.leadSt || 0 });
    if (last.s < len) list.push({ s: len, t: last.t + ((len - last.s) / ownSpb) * spb, st: 0 });
    if (!ripples(set) || list.every((p, i) => i === list.length - 1 || Math.abs(sliceRatio(set, p.st) - 1) < 1e-9)) return list;
    let t = list[0].t;
    const moved = list.map((p, i) => {
      if (i) t += (p.t - list[i - 1].t) / sliceRatio(set, list[i - 1].st);
      return { ...p, t };
    });
    moved.base = list;
    return moved;
  }
  function along(list, from, to, x) {
    let i = 1;
    while (i < list.length - 1 && list[i][from] < x) i++;
    const a = list[i - 1], b = list[i];
    return a[to] + ((x - a[from]) * (b[to] - a[to])) / Math.max(1e-9, b[from] - a[from]);
  }
  const toOut = (list, s) => along(list, 's', 't', s);
  const toSource = (list, t) => along(list, 't', 's', t);

  // ------------------------------------------------------------------- the pieces to render

  // The result cut into pieces: at every marker, and every 8 s of the recording, so that moving a
  // marker only makes the pieces beside it again. Each piece: s0..s1 of the recording made n long,
  // starting at `at` in the result; `cuts` are where its beats-mode slices start, as [s, n].
  function plan(len, set, markers, sr, bpm, own, transients = []) {
    const list = anchors(len, set, markers, sr, bpm, own), t0 = list[0].t;
    const total = Math.max(1, Math.round(list[list.length - 1].t - t0));
    const at = (s) => Math.round(toOut(list, s) - t0);
    const edges = new Set([0, len]);
    for (const p of list) if (p.s > 0 && p.s < len) edges.add(Math.round(p.s));
    const step = 8 * sr, marked = [...edges];
    for (let s = step; s < len; s += step) if (!marked.some((m) => Math.abs(m - s) < sr / 2)) edges.add(s);
    const points = [...edges].sort((a, b) => a - b);
    // Where beats mode starts its slices.
    let cuts = [];
    if (set.on && set.mode === 'beats') {
      if (set.preserve === 'transients') cuts = transients.filter((s) => s > 0 && s < len).map((s) => [s, at(s)]);
      else {
        const spb = (sr * 60) / bpm, d = (DIVISIONS[set.preserve] || 0.5) * spb;
        // (Counted on the beats as they were before any slice's pitch moved them.)
        const beat = list.base || list, end = beat[beat.length - 1].t;
        for (let k = Math.ceil(t0 / d - 1e-6); k * d < end - 32; k++) {
          const s = Math.round(toSource(beat, k * d));
          if (s > 32 && s < len - 32) cuts.push([s, list.base ? at(s) : Math.round(k * d - t0)]);
        }
      }
    }
    const pieces = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const s0 = points[i], s1 = points[i + 1], a = at(s0), n = at(s1) - a;
      if (n <= 0 || s1 <= s0) continue;
      const inner = cuts.filter((c) => c[0] > s0 && c[0] < s1).map((c) => [c[0], c[1] - a]);
      let k = 0;
      while (k < list.length - 2 && list[k + 1].s <= s0 + 0.5) k++;
      pieces.push({ s0, s1, at: a, n, cuts: inner, p: set.on && set.mode !== 'repitch' ? sliceRatio(set, list[k].st) : pitchRatio(set) });
    }
    return { total, pieces, anchors: list, t0 };
  }
  // What a rendered piece depends on, as text: the same text means the same sound.
  const keyOf = (piece, set) => {
    const mode = set.on ? set.mode : 'repitch';
    const used = { beats: ['preserve', 'loop', 'env'], tones: ['grain'], texture: ['texture', 'flux'], pro: ['formants', 'envelope'] }[mode] || [];
    return [mode, (piece.p || pitchRatio(set)).toFixed(6), ...used.map((k) => set[k]), piece.s0, piece.s1, piece.n, mode === 'beats' ? piece.cuts.join(';') : ''].join(' ');
  };
  const tailOf = (set, sr) => (!set.on || set.mode === 'repitch' || set.mode === 'beats' ? 0 : Math.round(0.008 * sr));

  // ------------------------------------------------------------------- reading

  // The value between samples (four-point curve).
  function read(x, p) {
    const i = Math.floor(p), f = p - i;
    const a = i > 0 && i - 1 < x.length ? x[i - 1] : 0, b = i >= 0 && i < x.length ? x[i] : 0;
    if (!f) return b;
    const c = i + 1 >= 0 && i + 1 < x.length ? x[i + 1] : 0, d = i + 2 >= 0 && i + 2 < x.length ? x[i + 2] : 0;
    return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  }
  // `rate` samples of `x` for each one made, from `from`. Reading faster is filtered first (a
  // windowed sinc) so that what is too high to keep doesn't fold back.
  function resample(x, from, rate, n) {
    const out = new Float32Array(n);
    if (rate <= 1.001) {
      for (let i = 0; i < n; i++) out[i] = read(x, from + i * rate);
      return out;
    }
    const cut = 1 / rate, half = Math.ceil(8 * rate), size = 256, table = new Float32Array(half * size + 2);
    for (let i = 0; i <= half * size; i++) {
      const d = i / size, u = Math.PI * d * cut, w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
      table[i] = cut * (u ? Math.sin(u) / u : 1) * w;
    }
    for (let i = 0; i < n; i++) {
      const p = from + i * rate, lo = Math.ceil(p - half), hi = Math.floor(p + half);
      let sum = 0;
      for (let k = lo < 0 ? 0 : lo; k <= hi && k < x.length; k++) {
        const d = Math.abs(p - k) * size, j = d | 0;
        sum += x[k] * (table[j] + (table[j + 1] - table[j]) * (d - j));
      }
      out[i] = sum;
    }
    return out;
  }

  // ------------------------------------------------------------------- the modes

  function repitch(src, piece, set, sr, n) {
    const rate = (piece.s1 - piece.s0) / piece.n;
    return src.map((x) => resample(x, piece.s0, rate, n));
  }

  function beats(src, piece, set, sr) {
    const p = piece.p || pitchRatio(set), n = piece.n, out = src.map(() => new Float32Array(n));
    const marks = [[piece.s0, 0], ...piece.cuts.filter((c, i, all) => c[1] > (i ? all[i - 1][1] : 0) + 16 && c[1] < n - 16), [piece.s1, n]];
    const edge = Math.round(0.002 * sr);
    for (let k = 0; k + 1 < marks.length; k++) {
      const a = marks[k][0], A = marks[k][1], room = marks[k + 1][1] - A;
      const long = Math.max(1, Math.round((marks[k + 1][0] - a) / p)); // the slice as recorded
      const tail = Math.max(2, long >> 1), hold = (clamp(set.env, 0, 100) / 100) * room;
      const filled = set.loop === 'off' ? Math.min(long, room) : room;
      // Only joins that jump are eased, so a slice left where it was stays as it was.
      const short = long - room > 1, fills = room - long > 1;
      for (let i = 0; i < filled; i++) {
        let at = i;
        if (fills && i >= long) {
          let over = (i - long) % (set.loop === 'pingpong' ? 2 * tail : tail);
          if (set.loop === 'pingpong') over = over < tail ? tail - 1 - over : over - tail;
          at = long - tail + over;
        }
        let g = 1;
        if (short || fills) {
          if (k && i < edge) g = i / edge;
          if (filled - i < edge) g = Math.min(g, (filled - i) / edge);
        }
        if (i > hold && hold < room) g *= Math.max(0, 1 - (i - hold) / (room - hold));
        const q = a + at * p;
        for (let c = 0; c < src.length; c++) out[c][A + i] = read(src[c], q) * g;
      }
    }
    return out;
  }

  function mono(src) {
    if (src.length === 1) return src[0];
    const m = new Float32Array(src[0].length);
    for (const ch of src) for (let i = 0; i < m.length; i++) m[i] += ch[i] / src.length;
    return m;
  }

  // Tones (`search`) and texture (`flux`): windowed grains overlapped, then divided by the windows.
  function grains(src, piece, set, sr, n, ctx, texture) {
    const p = piece.p || pitchRatio(set), ms = texture ? clamp(set.texture, 10, 500) : clamp(set.grain, 5, 300);
    const size = Math.max(64, Math.round((ms / 1000) * sr)) & ~1, hop = size >> (texture ? 2 : 1);
    const rate = (piece.s1 - piece.s0) / piece.n; // recording per sample of the result
    const out = src.map(() => new Float32Array(n)), weight = new Float32Array(n);
    const window = new Float32Array(size);
    for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size);
    const mix = texture ? null : ctx.mix, seek = Math.round(Math.min(0.012, ms / 2000) * sr);
    let seed = (Math.round(piece.s0) * 2654435761 + 12345) >>> 0;
    const chance = () => { seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 374761393) >>> 0; return seed / 4294967296; };
    let prev = null;
    for (let o = -hop * (texture ? 3 : 1); o < n; o += hop) {
      const nominal = piece.s0 + o * rate;
      let from = nominal;
      if (texture) from = nominal + (chance() - 0.5) * 2 * (clamp(set.flux, 0, 100) / 100) * size;
      else if (prev !== null) {
        const expect = prev + hop * p;
        if (Math.abs(nominal - expect) < 1) from = expect;
        else {
          const score = (q, skip) => {
            let ab = 0, bb = 1e-12;
            for (let i = 0; i < hop; i += skip) {
              const j = Math.round(q + i * p), h = Math.round(expect + i * p);
              const b = j >= 0 && j < mix.length ? mix[j] : 0;
              ab += (h >= 0 && h < mix.length ? mix[h] : 0) * b;
              bb += b * b;
            }
            return ab / Math.sqrt(bb);
          };
          const base = Math.round(nominal);
          let top = -Infinity, best = base;
          for (let q = base - seek; q <= base + seek; q += 4) { const v = score(q, 4); if (v > top) { top = v; best = q; } }
          const near = best;
          top = -Infinity;
          for (let q = near - 3; q <= near + 3; q++) { const v = score(q, 2); if (v > top) { top = v; best = q; } }
          from = best;
        }
      }
      prev = from;
      for (let i = o < 0 ? -o : 0; i < size && o + i < n; i++) {
        const w = window[i], q = from + i * p;
        weight[o + i] += w;
        for (let c = 0; c < src.length; c++) out[c][o + i] += read(src[c], q) * w;
      }
    }
    for (let i = 0; i < n; i++) if (weight[i] > 1e-6) for (const ch of out) ch[i] /= weight[i];
    return out;
  }

  // ------------------------------------------------------------------- the phase vocoder

  function fftOf(size) {
    const rev = new Uint32Array(size), cos = new Float64Array(size / 2), sin = new Float64Array(size / 2);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) for (let b = 0; b < bits; b++) rev[i] |= ((i >> b) & 1) << (bits - 1 - b);
    for (let i = 0; i < size / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / size); sin[i] = Math.sin((2 * Math.PI * i) / size); }
    return (re, im, inverse) => {
      for (let i = 0; i < size; i++) {
        const j = rev[i];
        if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      const sign = inverse ? 1 : -1;
      for (let len = 2; len <= size; len <<= 1) {
        const half = len >> 1, step = size / len;
        for (let i = 0; i < size; i += len) {
          for (let k = 0; k < half; k++) {
            const wr = cos[k * step], wi = sign * sin[k * step], a = i + k, b = a + half;
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          }
        }
      }
      if (inverse) for (let i = 0; i < size; i++) { re[i] /= size; im[i] /= size; }
    };
  }

  // The outline of a magnitude spectrum: its log, smoothed by keeping only the slow waves in it.
  function outline(mag, size, keep, fft, re, im) {
    const half = size / 2;
    for (let k = 0; k <= half; k++) { re[k] = Math.log(mag[k] + 1e-9); im[k] = 0; }
    for (let k = 1; k < half; k++) { re[size - k] = re[k]; im[size - k] = 0; }
    fft(re, im, true);
    for (let i = keep; i <= size - keep; i++) { re[i] = 0; im[i] = 0; }
    fft(re, im, false);
    return Float64Array.from({ length: half + 1 }, (_, k) => re[k]);
  }

  // `piece` made `long` samples long at the same pitch.
  function vocoder(src, piece, set, sr, long, mix, pro) {
    const size = sr > 60000 ? 8192 : 4096, hop = size / 4, half = size / 2;
    const fft = fftOf(size), p = piece.p || pitchRatio(set);
    const window = new Float64Array(size);
    for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
    const rate = (piece.s1 - piece.s0) / long;
    const out = src.map(() => new Float32Array(long)), weight = new Float32Array(long);
    const take = (x, from, re, im) => {
      const a = Math.round(from);
      for (let i = 0; i < size; i++) { const j = a + i; re[i] = j >= 0 && j < x.length ? x[j] * window[i] : 0; im[i] = 0; }
      fft(re, im, false);
    };
    const nowR = new Float64Array(size), nowI = new Float64Array(size), befR = new Float64Array(size), befI = new Float64Array(size);
    const re = new Float64Array(size), im = new Float64Array(size), wr = new Float64Array(size), wi = new Float64Array(size);
    const mag = new Float64Array(half + 1), angle = new Float64Array(half + 1), sum = new Float64Array(half + 1), turn = new Float64Array(half + 1);
    let had = false;
    for (let o = -3 * hop; o < long; o += hop) {
      // The frame centred where this one lands.
      const at = piece.s0 + (o + half) * rate - half;
      take(mix, at, nowR, nowI);
      for (let k = 0; k <= half; k++) { mag[k] = Math.hypot(nowR[k], nowI[k]); angle[k] = Math.atan2(nowI[k], nowR[k]); }
      if (had) {
        // How far each bin really turns over one hop, measured in the recording itself.
        take(mix, at - hop, befR, befI);
        const peaks = [];
        for (let k = 0; k <= half; k++) {
          if ((k < 2 || (mag[k] >= mag[k - 1] && mag[k] >= mag[k - 2])) && (k > half - 2 || (mag[k] > mag[k + 1] && mag[k] > mag[k + 2]))) peaks.push(k);
        }
        let from = 0;
        for (let n = 0; n < peaks.length; n++) {
          const k = peaks[n];
          let to = half;
          if (n + 1 < peaks.length) {
            let low = k;
            for (let j = k + 1; j < peaks[n + 1]; j++) if (mag[j] < mag[low]) low = j;
            to = low;
          }
          const advance = angle[k] - Math.atan2(befI[k], befR[k]);
          const shift = sum[k] + advance - angle[k];
          const wrapped = shift - 2 * Math.PI * Math.round(shift / (2 * Math.PI));
          for (let j = from; j <= to; j++) turn[j] = wrapped;
          from = to + 1;
        }
      } else turn.fill(0);
      had = true;
      for (let k = 0; k <= half; k++) sum[k] = angle[k] + turn[k];
      // Formants: the pitch change to come would move the outline with it, so put it back.
      let gain = null;
      if (pro && Math.abs(p - 1) > 1e-4 && set.formants > 0) {
        const env = outline(mag, size, Math.max(4, Math.min(half, Math.round(set.envelope))), fft, wr, wi);
        const amount = clamp(set.formants, 0, 100) / 100;
        gain = new Float64Array(half + 1);
        for (let k = 0; k <= half; k++) {
          const q = Math.min(half, k * p), i = Math.floor(q), f = q - i;
          const moved = env[i] + ((env[Math.min(half, i + 1)] - env[i]) * f);
          gain[k] = Math.exp(clamp((moved - env[k]) * amount, -6, 4));
        }
      }
      for (let c = 0; c < src.length; c++) {
        take(src[c], at, re, im);
        for (let k = 0; k <= half; k++) {
          const g = gain ? gain[k] : 1, cr = Math.cos(turn[k]) * g, ci = Math.sin(turn[k]) * g;
          const r = re[k] * cr - im[k] * ci, i = re[k] * ci + im[k] * cr;
          re[k] = r; im[k] = i;
          if (k && k < half) { re[size - k] = r; im[size - k] = -i; }
        }
        im[0] = 0; im[half] = 0;
        fft(re, im, true);
        for (let i = o < 0 ? -o : 0; i < size && o + i < long; i++) out[c][o + i] += re[i] * window[i];
      }
      for (let i = o < 0 ? -o : 0; i < size && o + i < long; i++) weight[o + i] += window[i] * window[i];
    }
    for (let i = 0; i < long; i++) if (weight[i] > 1e-6) for (const ch of out) ch[i] /= weight[i];
    return out;
  }

  // One piece of the plan: n samples, plus `tail` more to cross-fade into the next.
  function render(src, piece, set, sr, mix = mono(src)) {
    const tail = tailOf(set, sr), n = piece.n + tail, p = piece.p || pitchRatio(set);
    if (!set.on || set.mode === 'repitch') return repitch(src, piece, set, sr, n);
    // Nothing to change: the recording itself.
    if (Math.abs(piece.s1 - piece.s0 - piece.n) <= 1 && Math.abs(p - 1) < 1e-6 && (set.mode !== 'texture') && (set.mode !== 'beats' || set.env >= 100)) {
      return src.map((x) => Float32Array.from({ length: n }, (_, i) => x[piece.s0 + i] || 0));
    }
    if (set.mode === 'beats') return beats(src, piece, set, sr);
    if (set.mode === 'tones' || set.mode === 'texture') return grains(src, piece, set, sr, n, { mix }, set.mode === 'texture');
    const long = Math.ceil(n * p) + 4;
    const made = vocoder(src, { p, s0: piece.s0, s1: piece.s0 + ((piece.s1 - piece.s0) * long) / (piece.n * p) }, set, sr, long, mix, set.mode === 'pro');
    return Math.abs(p - 1) < 1e-6 ? made.map((ch) => ch.slice(0, n)) : made.map((ch) => resample(ch, 0, p, n));
  }

  // The rendered pieces put together, with the clip's gain.
  function assemble(made, made_plan, channels, set, sr) {
    const out = Array.from({ length: channels }, () => new Float32Array(made_plan.total)), tail = tailOf(set, sr);
    made_plan.pieces.forEach((piece, i) => {
      const before = i ? made[i - 1] : null;
      for (let c = 0; c < channels; c++) {
        const x = made[i][c], room = Math.min(piece.n, made_plan.total - piece.at);
        out[c].set(x.subarray(0, Math.max(0, room)), piece.at);
        if (before && tail) {
          const was = made_plan.pieces[i - 1].n, ease = Math.min(tail, room);
          for (let j = 0; j < ease; j++) {
            const w = (j + 1) / (ease + 1);
            out[c][piece.at + j] = out[c][piece.at + j] * w + (before[c][was + j] || 0) * (1 - w);
          }
        }
      }
    });
    const gain = 10 ** ((set.gain || 0) / 20);
    if (Math.abs(gain - 1) > 1e-6) for (const ch of out) for (let i = 0; i < ch.length; i++) ch[i] *= gain;
    return out;
  }

  const api = { MODES, DEFAULTS, DIVISIONS, pitchRatio, sliceRatio, ripples, anchors, toOut, toSource, plan, keyOf, tailOf, mono, render, assemble, resample };
  if (root) root.Warp = api;
  return api;
}

if (typeof module !== 'undefined') module.exports = warpKernel(null);
else warpKernel(window);
