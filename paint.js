// A sound painted on a spectrogram: time across, pitch up (by ratio), brightness for loudness. Layers
// like a picture editor's, brushes and filters, and the synthesis that turns it into sound. No page code.
(function paintModule(root) {
  'use strict';

  // The canvas was 240 rows from 30 Hz; `UNDER` more have since gone in below (to about 20 Hz), so
  // that 50 Hz is well clear of the bottom. The spacing is as it was, so paintings keep their pitches.
  const COLS = 512, WAS = 240, UNDER = 16, ROWS = WAS + UNDER, HIGH = 16000, TAU = 2 * Math.PI, RANGE = 60;
  const PER_OCTAVE = (WAS - 1) / Math.log2(HIGH / 30), LOW = 30 * 2 ** (-UNDER / PER_OCTAVE);
  // A painting saved on the shorter canvas is put where it was on this one.
  function upgrade(layers) {
    for (const l of layers) {
      if (!l.data || l.data.length !== COLS * WAS) continue;
      const data = new Float32Array(COLS * ROWS);
      data.set(l.data, COLS * UNDER);
      l.data = data;
    }
    return layers;
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hzOfRow = (r) => LOW * 2 ** (r / PER_OCTAVE);
  const rowOfHz = (f) => Math.log2(f / LOW) * PER_OCTAVE;
  // Brightness 0 to 1 is -60 to 0 dB.
  const ampOf = (v) => (v <= 0.001 ? 0 : 10 ** (((v - 1) * RANGE) / 20));

  const BLENDS = ['add', 'subtract', 'replace', 'mask'], KINDS = ['tone', 'noise'];
  const layer = (name, kind = 'tone') => ({ name, kind, blend: 'add', visible: true, opacity: 1, data: new Float32Array(COLS * ROWS) });
  const fresh = () => ({ layers: [layer('Layer 1')], seconds: 2, sync: false, beats: 4, mode: 'once', direction: 'forward', root: 60, release: 80, gainDb: 0, loopStart: 0, loopEnd: 1, blend: 0, speed: 1 });

  // What the layers add up to, bottom first: [tones, noise].
  function composite(layers) {
    upgrade(layers);
    const tone = new Float32Array(COLS * ROWS), noise = new Float32Array(COLS * ROWS);
    for (const l of layers) {
      if (!l.visible || !l.opacity) continue;
      const d = l.data, o = l.opacity;
      if (l.blend === 'subtract') for (let i = 0; i < d.length; i++) { tone[i] = Math.max(0, tone[i] - d[i] * o); noise[i] = Math.max(0, noise[i] - d[i] * o); }
      // Replace: where this layer has paint, it is all that is heard.
      else if (l.blend === 'replace') { const into = l.kind === 'noise' ? noise : tone, other = l.kind === 'noise' ? tone : noise; for (let i = 0; i < d.length; i++) if (d[i] > 0.001) { into[i] += (d[i] - into[i]) * o; other[i] *= 1 - o; } }
      else if (l.blend === 'mask') for (let i = 0; i < d.length; i++) { const k = 1 - o + d[i] * o; tone[i] *= k; noise[i] *= k; }
      else { const into = l.kind === 'noise' ? noise : tone; for (let i = 0; i < d.length; i++) into[i] = Math.min(1, into[i] + d[i] * o); }
    }
    return [tone, noise];
  }

  // ------------------------------------------------------------------ brushes
  const TOOLS = [['paint', 'Brush'], ['erase', 'Eraser'], ['spray', 'Spray'], ['harmonics', 'Harmonic brush'], ['line', 'Line'], ['rect', 'Rectangle'], ['ellipse', 'Ellipse'],
    ['blur', 'Blur'], ['smooth', 'Smooth (in time)'], ['sharpen', 'Sharpen'], ['smudge', 'Smudge'], ['lighten', 'Lighten'], ['darken', 'Darken'], ['grain', 'Roughen'], ['move', 'Move layer']];
  const SHAPES = ['round', 'square', 'diamond', 'flat bar', 'tall bar', 'slash'];
  const BRUSH = { shape: 'round', width: 12, height: 6, hardness: 0.3, strength: 0.8, harmonics: 8, falloff: 1 };

  // How much of the brush lands `dx`, `dy` cells from its middle.
  function weight(b, dx, dy) {
    let rx = Math.max(0.5, b.width / 2), ry = Math.max(0.5, b.height / 2);
    if (b.shape === 'flat bar') ry = Math.max(0.5, ry / 4);
    if (b.shape === 'tall bar') rx = Math.max(0.5, rx / 4);
    const x = dx / rx, y = dy / ry;
    const d = b.shape === 'square' || b.shape === 'flat bar' || b.shape === 'tall bar' ? Math.max(Math.abs(x), Math.abs(y))
      : b.shape === 'diamond' ? Math.abs(x) + Math.abs(y) : b.shape === 'slash' ? Math.max(Math.abs(x + y) * 3, Math.abs(x - y) / 1.4) : Math.hypot(x, y);
    if (d > 1) return 0;
    if (d <= b.hardness) return 1;
    const t = (1 - d) / (1 - b.hardness);
    return t * t * (3 - 2 * t);
  }

  const at = (d, x, y) => d[clamp(y, 0, ROWS - 1) * COLS + clamp(x, 0, COLS - 1)];
  function around(d, x, y, rx, ry) {
    let sum = 0, n = 0;
    for (let j = -ry; j <= ry; j++) for (let i = -rx; i <= rx; i++) { sum += at(d, x + i, y + j); n++; }
    return sum / n;
  }
  // What one tool does to one cell, `w` of the way.
  function touch(tool, data, before, x, y, w, b, move, random) {
    const i = y * COLS + x, v = data[i], k = w * b.strength;
    if (tool === 'paint' || tool === 'line' || tool === 'rect' || tool === 'ellipse' || tool === 'harmonics') { const want = w * b.strength; if (want > v) data[i] = want; }
    else if (tool === 'erase') data[i] = v * (1 - k);
    else if (tool === 'spray') { if (random() < 0.06 * w) data[i] = Math.max(v, b.strength * (0.5 + 0.5 * random())); }
    else if (tool === 'blur') data[i] = v + (around(before, x, y, 2, 2) - v) * k;
    else if (tool === 'smooth') data[i] = v + (around(before, x, y, 6, 0) - v) * k;
    else if (tool === 'sharpen') data[i] = clamp(v + (v - around(before, x, y, 2, 2)) * 1.5 * k, 0, 1);
    else if (tool === 'smudge') data[i] = v + (at(before, x - move[0], y - move[1]) - v) * k;
    else if (tool === 'lighten') { if (v > 0.001) data[i] = Math.min(1, v + 0.08 * k); }
    else if (tool === 'darken') data[i] = Math.max(0, v - 0.08 * k);
    else if (tool === 'grain') data[i] = clamp(v * (1 + (random() - 0.5) * 1.2 * k), 0, 1);
  }

  // One dab of the brush. `move` is how far the pointer came since the last one (for smudging).
  function dab(data, cx, cy, tool, brush, move = [0, 0], random = Math.random) {
    const copies = [[0, brush.strength]];
    if (tool === 'harmonics') for (let h = 2; h <= brush.harmonics; h++) copies.push([Math.log2(h) * PER_OCTAVE, brush.strength / h ** (brush.falloff * 0.35)]);
    const reads = tool === 'blur' || tool === 'smooth' || tool === 'sharpen' || tool === 'smudge';
    const before = reads ? data.slice() : data, mv = [Math.round(move[0]), Math.round(move[1])];
    for (const [up, strength] of copies) {
      const b = { ...brush, strength }, y0 = cy + up, rx = Math.ceil(b.width / 2) + 1, ry = Math.ceil(b.height / 2) + 1;
      const reach = b.shape === 'slash' ? Math.max(rx, ry) : 0;
      for (let y = Math.max(0, Math.floor(y0 - Math.max(ry, reach))); y <= Math.min(ROWS - 1, Math.ceil(y0 + Math.max(ry, reach))); y++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(COLS - 1, Math.ceil(cx + rx)); x++) {
          const w = weight(b, x - cx, y - y0);
          if (w > 0) touch(tool, data, before, x, y, w, b, mv, random);
        }
      }
    }
  }
  // Dabs from one point to the next, close enough to join.
  function stroke(data, from, to, tool, brush, random) {
    const dx = to[0] - from[0], dy = to[1] - from[1], gap = Math.max(0.7, Math.min(brush.width, brush.height) / 4);
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / gap));
    for (let k = 1; k <= n; k++) dab(data, from[0] + (dx * k) / n, from[1] + (dy * k) / n, tool, brush, [dx / n, dy / n], random);
  }
  // A filled rectangle or ellipse between two corners, its edge as soft as the brush.
  function shape(data, a, b, tool, brush) {
    const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
    const s = { ...brush, shape: tool === 'ellipse' ? 'round' : 'square', width: Math.max(1, Math.abs(b[0] - a[0])), height: Math.max(1, Math.abs(b[1] - a[1])) };
    dab(data, cx, cy, tool, s);
  }
  function shift(data, dx, dy) {
    const out = new Float32Array(data.length);
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) { const i = x - dx, j = y - dy; if (i >= 0 && i < COLS && j >= 0 && j < ROWS) out[y * COLS + x] = data[j * COLS + i]; }
    return out;
  }

  const FILTERS = ['Blur', 'Smooth in time', 'Smear in pitch', 'Sharpen', 'Brighter', 'Quieter', 'Invert', 'Harmonics up', 'Echo', 'Flip in time', 'Flip in pitch', 'Clear'];
  function filter(data, name) {
    const out = data.slice();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const i = y * COLS + x, v = data[i];
        if (name === 'Blur') out[i] = around(data, x, y, 2, 2);
        else if (name === 'Smooth in time') out[i] = around(data, x, y, 6, 0);
        else if (name === 'Smear in pitch') out[i] = around(data, x, y, 0, 4);
        else if (name === 'Sharpen') out[i] = clamp(v + (v - around(data, x, y, 2, 2)) * 1.2, 0, 1);
        else if (name === 'Brighter') out[i] = v > 0.001 ? Math.min(1, v + 0.1) : 0;
        else if (name === 'Quieter') out[i] = Math.max(0, v - 0.1);
        else if (name === 'Invert') out[i] = 1 - v;
        else if (name === 'Harmonics up') { let best = v; for (let h = 2; h <= 6; h++) { const from = Math.round(y - Math.log2(h) * PER_OCTAVE); if (from >= 0) best = Math.max(best, data[from * COLS + x] - 0.08 * (h - 1)); } out[i] = best; }
        else if (name === 'Echo') { let best = v; for (let n = 1; n <= 4; n++) if (x >= n * 40) best = Math.max(best, data[i - n * 40] - 0.18 * n); out[i] = best; }
        else if (name === 'Flip in time') out[i] = data[y * COLS + (COLS - 1 - x)];
        else if (name === 'Flip in pitch') out[i] = data[(ROWS - 1 - y) * COLS + x];
        else if (name === 'Clear') out[i] = 0;
      }
    }
    return out;
  }

  // A recording as a layer: how loud each pitch is in each slice of time.
  function fromSound(sound, sr) {
    const DSP = root.DSP || require('./dsp.js');
    const N = 4096, re = new Float64Array(N), im = new Float64Array(N), data = new Float32Array(COLS * ROWS);
    let top = 1e-9;
    const mags = [];
    for (let x = 0; x < COLS; x++) {
      const centre = Math.round(((x + 0.5) / COLS) * sound.length);
      for (let i = 0; i < N; i++) { const j = centre - N / 2 + i; re[i] = j >= 0 && j < sound.length ? sound[j] * (0.5 - 0.5 * Math.cos((TAU * i) / N)) : 0; im[i] = 0; }
      DSP.fft(re, im, false);
      const col = new Float64Array(ROWS);
      for (let r = 0; r < ROWS; r++) {
        const lo = Math.max(1, Math.floor((hzOfRow(r - 0.5) * N) / sr)), hi = Math.min(N / 2 - 1, Math.ceil((hzOfRow(r + 0.5) * N) / sr));
        let m = 0;
        for (let b = lo; b <= hi; b++) { const v = Math.hypot(re[b], im[b]); if (v > m && v >= Math.hypot(re[b - 1], im[b - 1]) * 0.999 && v >= Math.hypot(re[b + 1], im[b + 1]) * 0.999) m = v; }
        col[r] = m;
        if (m > top) top = m;
      }
      mags.push(col);
    }
    for (let x = 0; x < COLS; x++) for (let r = 0; r < ROWS; r++) data[r * COLS + x] = clamp(1 + (20 * Math.log10(mags[x][r] / top + 1e-9)) / RANGE, 0, 1);
    return data;
  }

  // ---------------------------------------------------------- drawn waveform
  // Layers of samples drawn on the waveform, bottom first, in `waves`: { name, mode, visible, level,
  // sr, spans: [{ at, data }] }, the spans sorted and not touching. `at` counts along one pass of the
  // canvas at the root pitch, so it sits under the paint it was drawn under. Where a layer has samples
  // it replaces what is below it, adds to it or is taken from it. Nothing here alters an array in place.
  const WAVE_MODES = ['add', 'subtract', 'replace'];
  const waveLayer = (name, mode = 'replace') => ({ name, mode, visible: true, level: 1, sr: 0, spans: [] });
  const spansAt = (layer, sr) => (!layer.sr || layer.sr === sr ? layer.spans : layer.spans.map((s) => {
    const k = layer.sr / sr;
    return { at: Math.round(s.at / k), data: resample(s.data, Math.max(1, Math.round(s.data.length / k))) };
  }));
  const withSpans = (layer, sr, spans) => ({ ...layer, sr, spans: spans.sort((a, b) => a.at - b.at) });
  // `values` drawn on a layer from sample `at` on.
  // (`limit`, here and below: how far a sample may go; the waveform editor draws past full scale.)
  function write(layer, sr, at, values, limit = 1) {
    if (at < 0) { values = values.subarray(Math.min(values.length, -at)); at = 0; }
    const old = spansAt(layer, sr), end = at + values.length;
    if (!values.length) return withSpans(layer, sr, old.slice());
    const joins = old.filter((s) => s.at <= end && s.at + s.data.length >= at);
    const from = Math.min(at, ...joins.map((s) => s.at)), to = Math.max(end, ...joins.map((s) => s.at + s.data.length));
    const data = new Float32Array(to - from);
    for (const s of joins) data.set(s.data, s.at - from);
    for (let i = 0; i < values.length; i++) data[at - from + i] = clamp(values[i], -limit, limit);
    return withSpans(layer, sr, [...old.filter((s) => !joins.includes(s)), { at: from, data }]);
  }
  // A layer with nothing from sample `from` up to (not including) `to`.
  function rub(layer, sr, from, to) {
    const out = [];
    for (const s of spansAt(layer, sr)) {
      const end = s.at + s.data.length;
      if (end <= from || s.at >= to) { out.push(s); continue; }
      if (s.at < from) out.push({ at: s.at, data: s.data.slice(0, from - s.at) });
      if (end > to) out.push({ at: to, data: s.data.slice(to - s.at) });
    }
    return withSpans(layer, sr, out);
  }
  // What a layer holds from `from` to `to`; where it has nothing, what `under` has (else silence).
  // `under` is the sound as heard, so it is brought back to the layer's own level.
  function content(layer, sr, from, to, under, limit = 1) {
    const out = new Float32Array(Math.max(0, to - from)), k = layer.level > 0.01 ? 1 / layer.level : 1;
    if (under) for (let i = 0; i < out.length; i++) out[i] = clamp((under[from + i] || 0) * k, -limit, limit);
    for (const s of spansAt(layer, sr)) {
      const a = Math.max(from, s.at), b = Math.min(to, s.at + s.data.length);
      if (b > a) out.set(s.data.subarray(a - s.at, b - s.at), a - from);
    }
    return out;
  }
  // Samples put onto samples: in place of them, added or taken away.
  const mixWave = (old, x, mode) => (mode === 'replace' ? x : x.map((v, i) => clamp((old[i] || 0) + (mode === 'subtract' ? -v : v), -1, 1)));
  // A brush swept from sample a to b: `values` (starting at sample `lo`) moved `strength` of the way to
  // `target`, fading out over the edge `radius` samples each side.
  function brushWave(values, lo, a, b, radius, hardness, strength, target, limit = 1) {
    const from = Math.min(a, b), to = Math.max(a, b), out = values.slice();
    for (let k = 0; k < out.length; k++) {
      const i = lo + k, far = i < from ? from - i : i > to ? i - to : 0;
      let w = 1;
      if (far > 0) {
        const d = far / (radius + 1);
        if (d >= 1) continue;
        if (d > hardness) { const t = (1 - d) / (1 - hardness); w = t * t * (3 - 2 * t); }
      }
      out[k] = clamp(out[k] + (target(i) - out[k]) * strength * w, -limit, limit);
    }
    return out;
  }
  // One cycle of a shape, `phase` in cycles.
  const WAVE_SHAPES = {
    sine: (p) => Math.sin(TAU * p), triangle: (p) => 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5),
    saw: (p) => 2 * ((p + 0.5) % 1) - 1, square: (p) => (p % 1 < 0.5 ? 1 : -1),
    noise: (p) => { const v = Math.sin(p * 91237.7) * 43758.5453; return 2 * (v - Math.floor(v)) - 1; },
  };

  // ------------------------------------------------------- work on a selection
  function resample(x, n) {
    const out = new Float32Array(n), k = n > 1 ? (x.length - 1) / (n - 1) : 0;
    for (let i = 0; i < n; i++) { const at = i * k, j = at | 0; out[i] = x[j] + ((x[Math.min(x.length - 1, j + 1)] || 0) - x[j]) * (at - j); }
    return out;
  }
  // An envelope is a list of values spread evenly over the selection.
  const along = (env, t) => { const at = clamp(t, 0, 1) * (env.length - 1), j = at | 0; return env[j] + (env[Math.min(env.length - 1, j + 1)] - env[j]) * (at - j); };
  const reverse = (x) => x.slice().reverse();
  // (Plain loops: these run over whole songs, where `map` is several times slower.)
  const gain = (x, by, limit = 1) => {
    const out = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) { const v = x[i] * by; out[i] = v > limit ? limit : v < -limit ? -limit : v; }
    return out;
  };
  const volume = (x, env) => x.map((v, i) => clamp(v * along(env, i / Math.max(1, x.length - 1)), -1, 1));
  const fadeWave = (x, out) => {
    const made = new Float32Array(x.length), last = Math.max(1, x.length - 1);
    for (let i = 0; i < x.length; i++) made[i] = x[i] * (out ? 1 - i / last : i / last);
    return made;
  };
  function smoothWave(x, half) {
    const out = new Float32Array(x.length), sum = new Float64Array(x.length + 1);
    for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i] + x[i];
    for (let i = 0; i < x.length; i++) { const a = Math.max(0, i - half), b = Math.min(x.length, i + half + 1); out[i] = (sum[b] - sum[a]) / (b - a); }
    return out;
  }
  const sharpenWave = (x, half, limit = 1) => { const soft = smoothWave(x, half); return x.map((v, i) => clamp(v + (v - soft[i]) * 0.8, -limit, limit)); };
  // Pitch moved without changing length; `semis` may be an envelope.
  function pitchWave(x, semis, sr) {
    const n = x.length, shifted = shifter(x, typeof semis === 'number' ? 2 ** (semis / 12) : (i) => 2 ** (along(semis, i / Math.max(1, n - 1)) / 12), sr);
    return Float32Array.from({ length: n }, (_, i) => clamp(shifted(i), -1, 1));
  }
  // To `n` samples long, keeping the pitch or (as tape would) letting it change.
  function stretchWave(x, n, keepPitch, sr) {
    const made = resample(x, n);
    return keepPitch && n !== x.length ? pitchWave(made, 12 * Math.log2(n / x.length), sr) : made;
  }

  // The same on the spectrogram. A region is { x, y, w, h, mask } in cells (mask only for a lasso); a
  // piece is a region with the brightness lifted from it.
  const inRegion = (r, x, y) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h && (!r.mask || !!r.mask[(y - r.y) * r.w + x - r.x]);
  const onCanvas = (x, y) => x >= 0 && y >= 0 && x < COLS && y < ROWS;
  function lasso(points) {
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys)), w = Math.ceil(Math.max(...xs)) - x + 1, h = Math.ceil(Math.max(...ys)) - y + 1;
    const mask = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      let inside = false;
      for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
        const p = points[a], q = points[b], py = y + j;
        if ((p[1] > py) !== (q[1] > py) && x + i < p[0] + ((py - p[1]) / (q[1] - p[1])) * (q[0] - p[0])) inside = !inside;
      }
      mask[j * w + i] = inside ? 1 : 0;
    }
    return { x, y, w, h, mask };
  }
  function grab(data, r) {
    const out = new Float32Array(r.w * r.h);
    for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) if (inRegion(r, r.x + i, r.y + j) && onCanvas(r.x + i, r.y + j)) out[j * r.w + i] = data[(r.y + j) * COLS + r.x + i];
    return { ...r, data: out };
  }
  function clearRegion(data, r) {
    const out = data.slice();
    for (let y = Math.max(0, r.y); y < Math.min(ROWS, r.y + r.h); y++) for (let x = Math.max(0, r.x); x < Math.min(COLS, r.x + r.w); x++) if (inRegion(r, x, y)) out[y * COLS + x] = 0;
    return out;
  }
  // The piece put onto what is there: in place of it (inside the lasso, if it had one), added or taken away.
  function putPiece(data, p, mode = 'replace') {
    const out = data.slice();
    for (let j = 0; j < p.h; j++) for (let i = 0; i < p.w; i++) {
      const x = p.x + i, y = p.y + j, k = j * p.w + i;
      if (!onCanvas(x, y) || (p.mask && !p.mask[k])) continue;
      const o = y * COLS + x, v = p.data[k];
      out[o] = mode === 'add' ? Math.min(1, out[o] + v) : mode === 'subtract' ? Math.max(0, out[o] - v) : v;
    }
    return out;
  }
  const remap = (p, w, h, from) => {
    const data = new Float32Array(w * h), mask = p.mask ? new Uint8Array(w * h) : null;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) from(i, j, data, mask, j * w + i);
    return { ...p, w, h, data, mask };
  };
  // Brightness is in decibels, so a gain is added to it.
  const lift = (v, by) => (v <= 0.001 || by <= 0 ? 0 : clamp(v + (20 * Math.log10(by)) / RANGE, 0, 1));
  const columns = (p, fn) => remap(p, p.w, p.h, (i, j, d, m, o) => { d[o] = fn(p.data[o], i, j); if (m) m[o] = p.mask[o]; });
  const pieceReverse = (p) => remap(p, p.w, p.h, (i, j, d, m, o) => { const s = j * p.w + p.w - 1 - i; d[o] = p.data[s]; if (m) m[o] = p.mask[s]; });
  const pieceVolume = (p, env) => columns(p, (v, i) => lift(v, along(env, i / Math.max(1, p.w - 1))));
  const pieceGain = (p, by) => columns(p, (v) => lift(v, by));
  const pieceFade = (p, out) => columns(p, (v, i) => { const t = (i + 0.5) / p.w; return lift(v, out ? 1 - t : t); });
  const softened = (p, i, j) => { let sum = 0, n = 0; for (let b = -1; b <= 1; b++) for (let a = -3; a <= 3; a++) { const x = i + a, y = j + b; if (x >= 0 && y >= 0 && x < p.w && y < p.h) { sum += p.data[y * p.w + x]; n++; } } return sum / n; };
  const pieceSmooth = (p) => columns(p, (v, i, j) => softened(p, i, j));
  const pieceSharpen = (p) => columns(p, (v, i, j) => clamp(v + (v - softened(p, i, j)) * 1.2, 0, 1));
  // Each column moved up or down by `semis` (a number, or an envelope).
  function piecePitch(p, semis) {
    // The same all the way along is a plain move by whole rows.
    if (typeof semis === 'number') return { ...p, y: p.y + Math.round((semis / 12) * PER_OCTAVE) };
    // A bent one covers only what was moved, not the whole of the taller box round it.
    const from = { ...p, mask: p.mask || new Uint8Array(p.w * p.h).fill(1) };
    const rows = Array.from({ length: p.w }, (_, i) => (along(semis, i / Math.max(1, p.w - 1)) / 12) * PER_OCTAVE);
    const low = Math.floor(Math.min(...rows)), h = p.h + Math.ceil(Math.max(...rows)) - low;
    const made = remap(from, p.w, h, (i, j, d, m, o) => {
      const at = j + low - rows[i], k = Math.floor(at), t = at - k, get = (a, q) => (q >= 0 && q < p.h ? a[q * p.w + i] : 0);
      d[o] = get(p.data, k) * (1 - t) + get(p.data, k + 1) * t;
      if (m) m[o] = get(from.mask, Math.round(at));
    });
    return { ...made, y: p.y + low };
  }
  // To `w` columns. A spectrogram keeps its pitch by nature; `keepPitch` off moves it as tape would.
  function pieceStretch(p, w, keepPitch) {
    const made = remap(p, w, p.h, (i, j, d, m, o) => {
      const at = clamp(((i + 0.5) / w) * p.w - 0.5, 0, p.w - 1), k = at | 0, row = j * p.w;
      d[o] = p.data[row + k] + (p.data[row + Math.min(p.w - 1, k + 1)] - p.data[row + k]) * (at - k);
      if (m) m[o] = p.mask[row + Math.round(at)];
    });
    return keepPitch || w === p.w ? made : piecePitch(made, 12 * Math.log2(p.w / w));
  }

  // ------------------------------------------------------- putting them together
  // Which sample of the canvas the head is on at sample i of a note.
  function headAt(p, i, once) {
    if (p.direction === 'ping-pong') { const m = i % (2 * once); return m < once ? m : 2 * once - 1 - m; }
    const q = i % once;
    return p.direction === 'backward' ? once - 1 - q : q;
  }
  // Puts `value(i, q)` into `out` wherever the canvas sample q under the head is marked. Beside each
  // marked stretch the step that made is faded out over 2 ms, so the samples inside stay exact and
  // nothing clicks.
  function lay(out, p, sr, once, marked, value) {
    const total = out.length, fade = Math.max(2, Math.round(0.002 * sr)), runs = [];
    for (let i = 0; i < total; i++) {
      const q = headAt(p, i, once);
      if (!marked[q]) continue;
      const v = clamp(value(i, q), -1, 1), step = v - out[i], last = runs[runs.length - 1];
      out[i] = v;
      if (last && last.to === i - 1) { last.to = i; last.out = step; } else runs.push({ from: i, to: i, in: step, out: step });
    }
    const ease = (x) => 0.5 + 0.5 * Math.cos(Math.PI * x);
    for (let n = 0; n <= runs.length; n++) {
      const a = runs[n - 1], b = runs[n];
      if (!a && !b) continue;
      const lo = a ? a.to + 1 : 0, hi = b ? b.from : total;
      // Two stretches close together: go straight from the one step to the other.
      if (a && b && hi - lo < 2 * fade) { for (let i = lo; i < hi; i++) { const t = (i - lo + 1) / (hi - lo + 1); out[i] += a.out * (1 - t) + b.in * t; } continue; }
      if (a) for (let i = lo, j = 1; i < hi && j < fade; i++, j++) out[i] += a.out * ease(j / fade);
      if (b) for (let i = hi - 1, j = 1; i >= lo && j < fade; i--, j++) out[i] += b.in * ease(j / fade);
    }
    return out;
  }
  const drawnLayers = (p) => (p.waves || []).filter((l) => l.visible && l.level > 0 && (l.spans.length || l.shapes?.length));
  // ---- lines: volume, pitch and so on over the canvas's time (the waveform editor's, waveedit.js)
  const edits = () => root.WaveEdit || require('./waveedit.js');
  // A drawn layer with its drawn lines and its own volume, pitch and other lines put into its samples.
  const worked = new WeakMap();
  function effective(layer, sr, once, bpm) {
    if (!layer.shapes?.length && !layer.env) return layer;
    const key = `${sr}|${once}|${bpm}`;
    let kept = worked.get(layer);
    if (!kept || kept.key !== key) {
      const made = edits().effective({ mute: false, ch: [{ ...layer, sr, spans: spansAt(layer, sr) }], shapes: layer.shapes, env: layer.env }, sr, once);
      worked.set(layer, (kept = { key, layer: { ...layer, sr, spans: made.ch[0].spans, shapes: undefined, env: undefined } }));
    }
    return kept.layer;
  }
  // The whole sound's lines (`p.env`) put onto `out` (altered here): where they are along the canvas
  // is where the head is. Pitch reads it faster or slower, round again from its start.
  function wholeLines(out, p, sr, once, bpm) {
    if (!p.env) return out;
    const E = edits(), env = E.lines(p);
    if (!Object.keys(env).length) return out;
    const n = out.length, line = (k) => {
      if (!env[k]) return null;
      const canvas = E.sampled(env[k], 0, once, sr, bpm);
      return Float32Array.from({ length: n }, (_, i) => canvas[headAt(p, i, once)]);
    };
    const pitch = line('pitch'), noise = line('noise'), cutoff = line('cutoff'), res = line('res'), volume = line('volume');
    if (pitch) {
      const src = out.slice();
      for (let i = 0, at = 0; i < n; i++) {
        const j = Math.floor(at);
        out[i] = src[j] + (src[(j + 1) % n] - src[j]) * (at - j);
        at = (at + 2 ** (clamp(pitch[i], -120, 120) / 12)) % n;
      }
    }
    if (noise) for (let i = 0; i < n; i++) out[i] += noise[i] * WAVE_SHAPES.noise(i * 0.6180339887);
    if (cutoff || res) E.lowpass(out, cutoff, res, sr);
    if (volume) for (let i = 0; i < n; i++) out[i] *= volume[i] <= -60 ? 0 : 10 ** (volume[i] / 20);
    for (let i = 0; i < n; i++) out[i] = clamp(out[i], -1, 1);
    return out;
  }
  // The drawn layers over the painted sound in `out`.
  function overlay(out, p, sr, once, bpm) {
    for (const drawn of drawnLayers(p)) {
      const layer = effective(drawn, sr, once, bpm);
      const value = new Float32Array(once), marked = new Uint8Array(once), sign = layer.mode === 'subtract' ? -1 : 1;
      for (const s of spansAt(layer, sr)) for (let i = 0, n = Math.min(s.data.length, once - s.at); i < n; i++) { value[s.at + i] = s.data[i] * layer.level * sign; marked[s.at + i] = 1; }
      lay(out, p, sr, once, marked, layer.mode === 'replace' ? (i, q) => value[q] : (i, q) => out[i] + value[q]);
    }
    return out;
  }

  // The sound `ratio` times higher (or lower) that keeps its timing: short grains, each read at the
  // new speed from round its own time, lined up with the one before so steady tones stay clean.
  // `ratio` may be a function of the time (in samples).
  function shifter(src, ratio, sr) {
    const hop = Math.max(32, Math.round(0.02 * sr)), search = Math.round(0.012 * sr), last = src.length - 1;
    const read = (x) => { const c = clamp(x, 0, last), k = c | 0; return src[k] + (src[Math.min(last, k + 1)] - src[k]) * (c - k); };
    const speed = typeof ratio === 'function' ? (k) => ratio(k * hop) : () => ratio;
    const offs = [];
    const offset = (k) => {
      for (let n = offs.length; n <= k; n++) {
        let off = 0;
        if (n > 0) {
          const before = offs[n - 1], c = n * hop, step = Math.max(1, hop >> 7), now = speed(n), was = speed(n - 1), want = [];
          for (let t = c - hop; t < c; t += step) want.push(read((n - 1) * hop + before + (t - (n - 1) * hop) * was));
          let least = Infinity;
          for (let d = -search; d <= search; d++) {
            let e = Math.abs(d) * 1e-7;
            for (let m = 0, t = c - hop; t < c && e < least; t += step, m++) { const diff = read(c + d + (t - c) * now) - want[m]; e += diff * diff; }
            if (e < least) { least = e; off = d; }
          }
        }
        offs.push(off);
      }
      return offs[k];
    };
    const grain = (i, k) => (0.5 + 0.5 * Math.cos((Math.PI * (i - k * hop)) / hop)) * read(k * hop + offset(k) + (i - k * hop) * speed(k));
    return (i) => { const k = Math.floor(i / hop); return grain(i, k) + grain(i, k + 1); };
  }

  // ----------------------------------------------------------------- synthesis
  // (`speed` hurries or slows the head across the canvas; the pitches stay where they are painted.)
  const length = (p, bpm) => (p.sync ? (p.beats * 60) / (bpm || 120) : p.seconds) / (p.speed || 1);

  // ------------------------------------------------------------ pure tones
  // With `tones: 'pure'` each stroke is one sine along its centre line, as loud as its brightest part:
  // however thick, it is not a cluster of rows that beat. Without it (and in paintings saved before
  // there was a choice) every row is a sine of its own. Noise layers are noise either way.
  const DIP = 0.15, FADE = 0.01; // how deep a dip makes two strokes of one; seconds to fade in or out
  // The strokes of the tone grid, as lines through the columns.
  function ridges(tone) {
    const lines = [];
    let open = [];
    for (let x = 0; x < COLS; x++) {
      const next = [], v = (y) => tone[y * COLS + x];
      // (Looked at a little blurred, so that grain in a stroke doesn't split it.)
      const soft = (y) => (v(Math.max(0, y - 1)) + 2 * v(y) + v(Math.min(ROWS - 1, y + 1))) / 4;
      const take = (lo, hi) => {
        let sum = 0, at = 0, top = 0;
        for (let y = lo; y <= hi; y++) {
          const w = v(y) ** 4;
          sum += w; at += w * y; top = Math.max(top, v(y));
        }
        if (!sum) return;
        const row = at / sum, amp = ampOf(top);
        // Carried on from the nearest stroke it touches in the column before.
        let from = -1;
        open.forEach((l, i) => { if (l && l.lo <= hi + 2 && l.hi >= lo - 2 && (from < 0 || Math.abs(l.row - row) < Math.abs(open[from].row - row))) from = i; });
        let line = from < 0 ? null : open[from];
        if (line) open[from] = null; else lines.push((line = { start: x, rows: [], amps: [] }));
        line.rows.push(row); line.amps.push(amp);
        Object.assign(line, { lo, hi, row });
        next.push(line);
      };
      for (let lo = 0; lo < ROWS; lo++) {
        if (!(v(lo) > 0.001)) continue;
        let hi = lo;
        while (hi + 1 < ROWS && v(hi + 1) > 0.001) hi++;
        // Cut at the bottom of every dip deep enough on both sides.
        let from = lo, peak = soft(lo), low = Infinity, where = lo;
        for (let y = lo + 1; y <= hi; y++) {
          const w = soft(y);
          if (w < low) { low = w; where = y; }
          if (peak - low > DIP && w - low > DIP) { take(from, where); from = where + 1; peak = w; low = Infinity; }
          else if (w > peak) { peak = w; low = Infinity; }
        }
        take(from, hi);
        lo = hi;
      }
      open = next;
    }
    return lines;
  }
  // Each line as one oscillator that glides: its phase never jumps.
  function sing(out, lines, cols, ratio, sr, BLOCK) {
    for (const line of lines) {
      const last = line.rows.length - 1;
      const amp = (c) => line.amps[c - line.start] || 0, row = (c) => line.rows[clamp(c - line.start, 0, last)];
      const most = line.amps.reduce((m, a) => Math.max(m, a), 0) * (BLOCK / (FADE * sr));
      let phase = 0, was = 0;
      for (let n = 0, i0 = 0; i0 < out.length; n++, i0 += BLOCK) {
        const x = cols[n], k = x | 0, t = x - k, k1 = Math.min(COLS - 1, k + 1);
        const want = amp(k) + (amp(k1) - amp(k)) * t, now = was + clamp(want - was, -most, most);
        if (!was && !now) { phase = 0; continue; }
        // (Where only one of the two columns has it, its pitch is that one's.)
        const a0 = amp(k) ? row(k) : row(k1), a1 = amp(k1) ? row(k1) : a0;
        const f = hzOfRow(a0 + (a1 - a0) * t) * ratio, count = Math.min(BLOCK, out.length - i0), step = (TAU * f) / sr;
        if (f < sr * 0.45) {
          const by = (now - was) / count;
          let a = was, s = Math.sin(phase), c = Math.cos(phase);
          const ds = Math.sin(step), dc = Math.cos(step);
          for (let i = 0, j = i0; i < count; i++, j++) { a += by; out[j] += a * s; const next = s * dc + c * ds; c = c * dc - s * ds; s = next; }
        }
        phase = (phase + step * count) % TAU;
        was = now;
      }
    }
  }

  // The painted part of one note: every row a sine wave (for noise, one whose pitch jitters) following
  // its brightness.
  function raw(p, semis, held, sr, bpm) {
    const [tone, noise] = composite(p.layers), once = Math.max(64, Math.round(length(p, bpm) * sr));
    const release = Math.max(64, Math.round((p.release / 1000) * sr)), loop = p.mode === 'loop';
    const total = loop ? held + release : once, out = new Float32Array(total), ratio = 2 ** (semis / 12);
    const BLOCK = 64;
    // Which column is under the playing head at sample i.
    const column = (i) => {
      let u = i / once;
      if (p.direction === 'ping-pong') { u %= 2; if (u > 1) u = 2 - u; } else { u = loop ? u % 1 : Math.min(u, 1); if (p.direction === 'backward') u = 1 - u; }
      return clamp(u * COLS - 0.5, 0, COLS - 1);
    };
    const cols = new Float32Array(Math.ceil(total / BLOCK) + 1).map((_, n) => column(n * BLOCK));
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pure = p.tones === 'pure';
    if (pure) sing(out, ridges(tone), cols, ratio, sr, BLOCK);
    for (const [grid, jitter] of pure ? [[noise, 1]] : [[tone, 0], [noise, 1]]) {
      for (let r = 0; r < ROWS; r++) {
        const row = grid.subarray(r * COLS, (r + 1) * COLS), f = hzOfRow(r) * ratio;
        if (f >= sr * 0.45 || !row.some((v) => v > 0.001)) continue;
        const inc = (TAU * f) / sr, spread = (hzOfRow(r + 1) - hzOfRow(r - 1)) * ratio * 2;
        let phase = TAU * random(), was = 0;
        for (let n = 0, i0 = 0; i0 < total; n++, i0 += BLOCK) {
          const x = cols[n], k = x | 0, t = x - k;
          const now = ampOf(row[k] + ((row[Math.min(COLS - 1, k + 1)] - row[k]) * t));
          const count = Math.min(BLOCK, total - i0), step = jitter ? inc + (TAU * (random() - 0.5) * spread * 6) / sr : inc;
          if (was || now) {
            const by = (now - was) / count;
            let a = was;
            // (The sine is turned round a step at a time: far quicker than working each one out.)
            let s = Math.sin(phase), c = Math.cos(phase);
            const ds = Math.sin(step), dc = Math.cos(step);
            for (let i = 0, j = i0; i < count; i++, j++) { a += by; out[j] += a * s; const next = s * dc + c * ds; c = c * dc - s * ds; s = next; }
            phase += step * count;
          } else phase += step * count;
          if (jitter) phase += (random() - 0.5) * 1.5;
          phase %= TAU;
          was = now;
        }
      }
    }
    const gain = 0.25 * 10 ** (p.gainDb / 20);
    for (let i = 0; i < total; i++) {
      let v = out[i] * gain;
      if (v > 0.7 || v < -0.7) v = Math.sign(v) * (0.7 + 0.3 * Math.tanh((Math.abs(v) - 0.7) / 0.3));
      out[i] = v;
    }
    return out;
  }

  // The drawn layers, then the fades at the ends, put onto `out` (from raw, and altered here). Away
  // from the root pitch the drawn stretches are the root sound, drawing and all, shifted without
  // changing length.
  const roots = new WeakMap();
  function finish(out, p, semis, held, sr, bpm) {
    const once = Math.max(64, Math.round(length(p, bpm) * sr)), release = Math.max(64, Math.round((p.release / 1000) * sr)), loop = p.mode === 'loop';
    const total = out.length, edge = Math.min(96, total >> 1), layers = drawnLayers(p);
    if (layers.length && !semis) overlay(out, p, sr, once, bpm);
    else if (layers.length) {
      let made = roots.get(p);
      if (!made) roots.set(p, (made = new Map()));
      const key = `${loop ? held : 0}|${sr}|${p.sync ? bpm : 0}`;
      let root = made.get(key);
      if (!root) made.set(key, (root = overlay(raw(p, 0, held, sr, bpm), p, sr, once, bpm)));
      const marked = new Uint8Array(once), shifted = shifter(root, 2 ** (semis / 12), sr);
      for (const layer of layers) for (const s of spansAt(effective(layer, sr, once, bpm), sr)) marked.fill(1, Math.min(once, s.at), Math.min(once, s.at + s.data.length));
      lay(out, p, sr, once, marked, shifted);
    }
    wholeLines(out, p, sr, once, bpm);
    for (let i = 0; i < total; i++) {
      const letGo = loop && i >= held ? Math.max(0, 1 - (i - held) / release) : 1;
      out[i] *= letGo * Math.min(1, i / edge, (total - i) / edge);
    }
    return out;
  }
  // ------------------------------------------------------------ loop bounds and blend
  // A loop with bounds of its own (or a blend) is made from one pass of the canvas: played from the
  // start to the far bound, then round between the two. `blend` (0 to 1) is how much of the loop, up
  // to half of it, the end and the start are crossfaded over.
  const bounded = (p) => p.mode === 'loop' && ((p.loopStart || 0) > 0 || (p.loopEnd ?? 1) < 1 || (p.blend || 0) > 0);
  // The bounds in the order they are played (backwards, the canvas is read from its right).
  function loopBounds(p) {
    const a = clamp(p.loopStart || 0, 0, 0.98), b = clamp(p.loopEnd ?? 1, a + 0.02, 1);
    const [lo, hi] = p.direction === 'backward' ? [1 - b, 1 - a] : [a, b];
    return { lo, hi, fade: p.direction === 'ping-pong' ? 0 : (clamp(p.blend || 0, 0, 1) * (hi - lo)) / 2 };
  }
  // Where the head is in one pass (0 to 1) after `t` passes' worth of time.
  function loopHead(p, t) {
    const { lo, hi, fade } = loopBounds(p), span = hi - lo;
    if (p.direction === 'ping-pong') { if (t <= hi) return t; const c = (t - hi) % (2 * span); return c < span ? hi - c : lo + c - span; }
    return t <= hi - fade ? t : lo + ((t - (hi - fade)) % (span - fade));
  }
  // Where on the canvas (0 to 1) the head is `t` seconds into a note whose one pass takes `L`.
  function canvasHead(p, t, L) {
    let u = t / L;
    if (bounded(p)) u = loopHead(p, u);
    else if (p.direction === 'ping-pong') { u %= 2; return u > 1 ? 2 - u : u; }
    else u = p.mode === 'loop' ? u % 1 : Math.min(1, u);
    return p.direction === 'backward' ? 1 - u : u;
  }
  const oncePass = (p) => ({ ...p, mode: 'once', direction: p.direction === 'backward' ? 'backward' : 'forward' });
  // `total` samples of the loop. Also: where WebAudio may repeat it from (`intro`), and how often.
  function loopSound(pass, p, total) {
    const n = pass.length, at = loopBounds(p), lo = Math.round(at.lo * n), hi = Math.round(at.hi * n), span = hi - lo, out = new Float32Array(total);
    if (p.direction === 'ping-pong') {
      for (let i = 0; i < total; i++) { const c = i < hi ? -1 : (i - hi) % (2 * span); out[i] = pass[c < 0 ? i : c < span ? hi - 1 - c : lo + c - span]; }
      return out;
    }
    // (Never quite a hard cut: a few samples are always crossfaded, or it clicks.)
    const f = Math.min(span >> 1, Math.max(64, Math.round(at.fade * n))), period = span - f;
    for (let i = 0; i < total; i++) {
      if (i < hi - f) { out[i] = pass[i]; continue; }
      const c = (i - (hi - f)) % period;
      if (c >= f) { out[i] = pass[lo + c]; continue; }
      const w = ((c + 0.5) / f) * (Math.PI / 2);
      out[i] = pass[hi - f + c] * Math.cos(w) + pass[lo + c] * Math.sin(w);
    }
    return out;
  }
  // The way in and one time round, and where the time round starts: what a player repeats. `semis`
  // from the root.
  const loops = new WeakMap(); // the painting -> pitch, rate and tempo -> its loop
  function loopBuffer(p, sr, bpm, semis = 0) {
    let kept = loops.get(p);
    if (!kept) loops.set(p, (kept = new Map()));
    const key = `${semis}|${sr}|${p.sync ? bpm : 0}`;
    if (!kept.has(key)) { if (kept.size > 40) kept.clear(); kept.set(key, makeLoop(p, sr, bpm, semis)); }
    return kept.get(key);
  }
  function makeLoop(p, sr, bpm, semis) {
    const pass = render(oncePass(p), semis, 0, sr, bpm), n = pass.length, at = loopBounds(p);
    const lo = Math.round(at.lo * n), hi = Math.round(at.hi * n), span = hi - lo, ping = p.direction === 'ping-pong';
    const f = ping ? 0 : Math.min(span >> 1, Math.max(64, Math.round(at.fade * n))), intro = ping ? hi : hi - f, period = ping ? 2 * span : span - f;
    return { data: loopSound(pass, p, intro + period), intro, period };
  }
  function render(p, semis, held, sr, bpm) {
    if (!bounded(p)) return finish(raw(p, semis, held, sr, bpm), p, semis, held, sr, bpm);
    const release = Math.max(64, Math.round((p.release / 1000) * sr));
    const out = loopSound(render(oncePass(p), semis, 0, sr, bpm), p, held + release);
    for (let i = 0; i < out.length; i++) out[i] *= Math.min(1, i / 96, (out.length - i) / 96) * (i < held ? 1 : Math.max(0, 1 - (i - held) / release));
    return out;
  }

  const api = { upgrade, bounded, loopBounds, loopHead, canvasHead, loopBuffer, COLS, ROWS, TOOLS, SHAPES, BRUSH, BLENDS, KINDS, FILTERS, layer, fresh, composite, weight, dab, stroke, shape, shift, filter, fromSound, raw, finish, render, length,
    WAVE_MODES, WAVE_SHAPES, effective, waveLayer, spansAt, write, rub, content, mixWave, brushWave, overlay, resample, reverse, gain, volume, fadeWave, smoothWave, sharpenWave, pitchWave, stretchWave,
    inRegion, lasso, grab, clearRegion, putPiece, pieceReverse, pieceVolume, pieceGain, pieceFade, pieceSmooth, pieceSharpen, piecePitch, pieceStretch, hzOfRow, rowOfHz, PER_OCTAVE };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Paint = api;
})(this);
