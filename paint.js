// A sound painted on a spectrogram: time across, pitch up (by ratio), brightness for loudness. Layers
// like a picture editor's, brushes and filters, and the synthesis that turns it into sound. No page code.
(function paintModule(root) {
  'use strict';

  const COLS = 512, ROWS = 240, LOW = 30, HIGH = 16000, TAU = 2 * Math.PI, RANGE = 60;
  const PER_OCTAVE = (ROWS - 1) / Math.log2(HIGH / LOW);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hzOfRow = (r) => LOW * 2 ** (r / PER_OCTAVE);
  const rowOfHz = (f) => Math.log2(f / LOW) * PER_OCTAVE;
  // Brightness 0 to 1 is -60 to 0 dB.
  const ampOf = (v) => (v <= 0.001 ? 0 : 10 ** (((v - 1) * RANGE) / 20));

  const BLENDS = ['add', 'subtract', 'mask'], KINDS = ['tone', 'noise'];
  const layer = (name, kind = 'tone') => ({ name, kind, blend: 'add', visible: true, opacity: 1, data: new Float32Array(COLS * ROWS) });
  const fresh = () => ({ layers: [layer('Layer 1')], seconds: 2, sync: false, beats: 4, mode: 'once', direction: 'forward', root: 60, release: 80, gainDb: 0 });

  // What the layers add up to, bottom first: [tones, noise].
  function composite(layers) {
    const tone = new Float32Array(COLS * ROWS), noise = new Float32Array(COLS * ROWS);
    for (const l of layers) {
      if (!l.visible || !l.opacity) continue;
      const d = l.data, o = l.opacity;
      if (l.blend === 'subtract') for (let i = 0; i < d.length; i++) { tone[i] = Math.max(0, tone[i] - d[i] * o); noise[i] = Math.max(0, noise[i] - d[i] * o); }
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

  // ----------------------------------------------------------------- synthesis
  const length = (p, bpm) => (p.sync ? (p.beats * 60) / (bpm || 120) : p.seconds);

  // One note: every row a sine wave (for noise, one whose pitch jitters) following its brightness.
  function render(p, semis, held, sr, bpm) {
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
    for (const [grid, jitter] of [[tone, 0], [noise, 1]]) {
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
            for (let i = 0; i < count; i++) { a += by; out[i0 + i] += a * Math.sin(phase); phase += step; }
          } else phase += step * count;
          if (jitter) phase += (random() - 0.5) * 1.5;
          phase %= TAU;
          was = now;
        }
      }
    }
    const gain = 0.25 * 10 ** (p.gainDb / 20), edge = Math.min(96, total >> 1);
    for (let i = 0; i < total; i++) {
      let v = out[i] * gain;
      if (v > 0.7 || v < -0.7) v = Math.sign(v) * (0.7 + 0.3 * Math.tanh((Math.abs(v) - 0.7) / 0.3));
      const letGo = loop && i >= held ? Math.max(0, 1 - (i - held) / release) : 1;
      out[i] = v * letGo * Math.min(1, i / edge, (total - i) / edge);
    }
    return out;
  }

  const api = { COLS, ROWS, TOOLS, SHAPES, BRUSH, BLENDS, KINDS, FILTERS, layer, fresh, composite, weight, dab, stroke, shape, shift, filter, fromSound, render, length, hzOfRow, rowOfHz, PER_OCTAVE };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Paint = api;
})(this);
