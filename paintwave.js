// The paint synth's waveform view, the layers drawn on it, and selecting and reshaping a stretch of
// either picture. paintui.js owns the screen and passes in what is shared; the sums are in paint.js.
'use strict';

const PaintWave = (host) => {
  const { P, make, button, choice, slider } = host;
  // A knob with where double-click puts it back to (the builder's own go by the paint brush's).
  const homed = (home, row) => { row.querySelector('input').knobDefault = home; return row; };
  const BRUSH_START = { size: 1, strength: 1, hardness: 0.5 };
  const spec = () => host.spec();
  const rate = () => state.sr || 48000;
  const samples = () => Math.max(64, Math.round(P.length(spec(), grid().bpm) * rate()));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  let canvas, over, root;
  let tool = 'pencil', chosen = 0, view = [0, 1], linked = true, shapeNote = 57;
  const brush = { ...BRUSH_START };
  // The selection: { kind: 'wave', a, b } in samples, or { kind: 'paint', region } in cells.
  let sel = null, clip = null, keepPitch = true, semis = 2, pasteMode = 'replace';
  // An envelope being drawn over the selection ('pitch' or 'volume'); `session` holds what it started from.
  let envelope = null, session = null, curve = null, outline = null;

  const MODES = [['replace', 'Replace'], ['add', 'Add'], ['subtract', 'Subtract']];
  const DOES = { replace: 'replaces', add: 'adds', subtract: 'subtracts' };
  const TOOLS = [['select', 'Select', 'Drag over a stretch of time. Drag inside it to move it, or its edges to stretch it'],
    ['pencil', 'Pencil', 'Sets the samples you draw over. Zoom in to draw single samples'], ['line', 'Line', 'A straight line from where you press to where you let go'],
    ['curve', 'Curve', 'Drag from one end to the other, then move to bend it and click'],
    ['sine', 'Sine', 'Paints a sine wave: how far you are from the middle line is how loud'], ['triangle', 'Triangle', 'Paints a triangle wave'], ['saw', 'Saw', 'Paints a saw wave'],
    ['square', 'Square', 'Paints a square wave'], ['noise', 'Noise', 'Paints noise'], ['smooth', 'Smooth', 'Rounds off what you go over'], ['sharpen', 'Sharpen', 'Brings out the edges of what you go over'],
    ['gain', 'Gain', 'Draw the loudness: the middle line is silent, halfway out leaves it as it is, the edge doubles it'],
    ['erase', 'Erase', 'Takes this layer\'s drawing away']];

  // ------------------------------------------------------------------ layers
  const layers = () => spec().waves || [];
  const current = () => layers()[Math.min(chosen, layers().length - 1)];
  const withLayers = (waves) => ({ ...spec(), waves });
  const setCurrent = (layer) => { const at = current(); host.set(withLayers(layers().map((l) => (l === at ? layer : l)))); };
  const newLayer = (mode = 'replace') => P.waveLayer(`Wave ${layers().length + 1}`, mode);
  // Drawing needs a layer to go on.
  function ensure() {
    if (layers().length) return;
    host.set(withLayers([newLayer()]));
    chosen = 0;
    host.show();
  }

  // ------------------------------------------------------------------ the sound shown
  // The painted part takes a while to work out, so it is kept until the painting changes; the drawn
  // layers go on top of a copy, which is quick.
  let made = new Map(), madeFrom = [], shown = null, shownFrom = [], pending = null;
  const painting = () => { const s = spec(); return [s.layers, s.seconds, s.sync, s.beats, s.mode, s.direction, s.gainDb, s.release, s.tones, grid().bpm, rate()]; };
  const stale = () => painting().some((v, i) => v !== madeFrom[i]);
  function rawFor(held) {
    if (stale()) { made = new Map(); madeFrom = painting(); }
    if (!made.has(held)) made.set(held, P.raw(spec(), 0, held, rate(), grid().bpm));
    return made.get(held);
  }
  const soundFor = (held) => P.finish(rawFor(held).slice(), spec(), 0, held, rate(), grid().bpm);
  // One pass of the sound, laid out as the canvas is (so a backwards one is turned round).
  function shownNow() {
    const n = samples(), raw = rawFor(n), from = [raw, spec().waves, spec().env];
    if (from.some((v, i) => v !== shownFrom[i])) {
      shownFrom = from;
      shown = soundFor(n).subarray(0, n);
      if (spec().direction === 'backward') shown.reverse();
    }
    return shown;
  }
  // What a layer holds from a to b; a replacing layer starts from the sound as it is.
  const contentOf = (a, b, layer = current()) => P.content(layer, rate(), a, b, layer.mode === 'replace' ? shownNow() : null);
  // Draws the waveform soon: at once if only the drawing changed.
  function later() {
    clearTimeout(pending);
    pending = setTimeout(() => { if (root && root.isConnected) draw(); }, stale() ? 80 : 0);
  }

  // ------------------------------------------------------------------ picture
  const Y = (v, h) => h / 2 - v * (h / 2 - 4);
  function fit(c) {
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return [c.getContext('2d'), w, h];
  }
  function trace(g, data, first, from, per, w, h) {
    const n = data.length;
    if (per > 1) {
      // Many samples to a pixel: from the lowest to the highest of each.
      for (let x = 0; x < w; x++) {
        const a = Math.max(0, Math.floor(from + x * per) - first), b = Math.min(n, Math.floor(from + (x + 1) * per) + 1 - first);
        if (a >= b) continue;
        let lo = data[a], hi = data[a];
        for (let i = a + 1; i < b; i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
        g.fillRect(x, Y(hi, h), 1, Math.max(1, Y(lo, h) - Y(hi, h)));
      }
      return;
    }
    const a = Math.max(0, Math.floor(from) - 1 - first), b = Math.min(n, Math.ceil(from + w * per) + 2 - first);
    g.beginPath();
    for (let i = a; i < b; i++) g.lineTo((first + i + 0.5 - from) / per, Y(data[i], h));
    g.stroke();
    if (per < 0.2) for (let i = a; i < b; i++) g.fillRect((first + i + 0.5 - from) / per - 2, Y(data[i], h) - 2, 4, 4);
  }
  function draw() {
    if (!canvas) return;
    const [g, w, h] = fit(canvas);
    if (!w) return;
    const data = shownNow(), n = data.length, [va, vb] = view, from = va * n, per = ((vb - va) * n) / w, s = spec();
    const X = (i) => (i - from) / per;
    g.fillStyle = '#0c0e14';
    g.fillRect(0, 0, w, h);
    const layer = current(), spans = layer ? P.spansAt(layer, rate()) : [];
    g.fillStyle = 'rgba(127,212,255,0.13)';
    for (const span of spans) g.fillRect(X(span.at), 0, Math.max(1, span.data.length / per), h);
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.fillRect(0, h / 2, w, 1);
    const beats = s.sync ? s.beats : 8;
    g.fillStyle = 'rgba(255,255,255,0.1)';
    for (let i = 1; i < beats; i++) g.fillRect(X((i / beats) * n), 0, 1, h);
    g.strokeStyle = g.fillStyle = '#ff9c6b';
    trace(g, data, 0, from, per, w, h);
    // What an adding or subtracting layer holds by itself (a replacing one is the sound where it is).
    if (layer && layer.visible && layer.mode !== 'replace') {
      g.strokeStyle = g.fillStyle = 'rgba(127,212,255,0.8)';
      for (const span of spans) if (span.at < vb * n && span.at + span.data.length > from) trace(g, span.data, span.at, from, per, w, h);
    }
    const span = (vb - va) * n;
    root.querySelector('.waveInfo').textContent = span >= rate() ? `${(span / rate()).toFixed(2)} s in view` : span >= 1000 ? `${((span / rate()) * 1000).toFixed(1)} ms in view` : `${Math.round(span)} samples in view`;
    const scroll = root.querySelector('.waveScroll');
    scroll.disabled = vb - va >= 1;
    scroll.value = vb - va >= 1 ? 0 : va / (1 - (vb - va));
    lines.faint(g, w, h);
    lines.repaint();
    marks = null;
  }
  // Drawn every frame over the waveform: the selection, its envelope, a curve being bent, the playing head.
  let marks = null;
  function frame(u) {
    if (!over) return;
    const [g, w, h] = fit(over), n = samples();
    const x = u < 0 ? -1 : ((u - view[0]) / (view[1] - view[0])) * w;
    const now = [x, sel, envelope, session && session.changed, curve && curve.bend, view, w, h];
    if (marks && now.every((v, i) => v === marks[i])) return;
    marks = now;
    g.clearRect(0, 0, w, h);
    const X = (i) => ((i / n - view[0]) / (view[1] - view[0])) * w;
    if (sel && sel.kind === 'wave') {
      g.fillStyle = 'rgba(255,255,255,0.14)';
      g.fillRect(X(sel.a), 0, X(sel.b) - X(sel.a), h);
      g.fillStyle = '#fff';
      g.fillRect(X(sel.a), 0, 1, h);
      g.fillRect(X(sel.b) - 1, 0, 1, h);
      if (envelope) envelopeLine(g, X(sel.a), X(sel.b), h);
    }
    if (curve) {
      g.strokeStyle = '#7fd4ff';
      g.beginPath();
      curve.points.forEach(([i, v]) => g.lineTo(X(i), Y(v, h)));
      g.stroke();
    }
    if (u >= 0) { g.fillStyle = '#7fffd4'; g.fillRect(x - 1, 0, 2, h); }
  }
  const ENV = 128;
  function envelopeLine(g, x0, x1, h) {
    const flat = envelope === 'pitch' ? 0 : 1, top = envelope === 'pitch' ? 24 : 2, low = envelope === 'pitch' ? -24 : 0;
    g.strokeStyle = '#ffe066';
    g.lineWidth = 2;
    g.beginPath();
    for (let k = 0; k < ENV; k++) g.lineTo(x0 + ((x1 - x0) * k) / (ENV - 1), h - (((session ? session.env[k] : flat) - low) / (top - low)) * (h - 2) - 1);
    g.stroke();
    g.lineWidth = 1;
    g.fillStyle = '#ffe066';
    g.font = '10px sans-serif';
    g.fillText(envelope === 'pitch' ? 'pitch: middle is unchanged, top and bottom ±2 octaves' : 'volume: middle is unchanged, top is double', Math.max(2, x0 + 4), 11);
  }
  // Marks on the spectrogram. X and Yc turn cells into pixels of its overlay.
  function paintGuides(g, X, Yc, w, h) {
    const n = samples();
    g.fillStyle = '#7fd4ff';
    for (const layer of layers()) {
      if (!layer.visible) continue;
      for (const span of P.spansAt(layer, rate())) g.fillRect(X((span.at / n) * P.COLS - 0.5), h - 4, Math.max(1, X((span.data.length / n) * P.COLS) - X(0)), 4);
    }
    if (!linked && view[1] - view[0] < 1) { g.strokeStyle = '#7fd4ff'; g.strokeRect(view[0] * w, 0.5, (view[1] - view[0]) * w, h - 1); }
    g.strokeStyle = '#fff';
    if (outline) { g.beginPath(); outline.forEach(([x, y]) => g.lineTo(X(x), Yc(y))); g.stroke(); }
    if (!sel || sel.kind !== 'paint') return;
    const r = sel.region, x0 = X(r.x - 0.5), x1 = X(r.x + r.w - 0.5), y0 = Yc(r.y + r.h - 0.5), y1 = Yc(r.y - 0.5);
    g.setLineDash([5, 3]);
    g.strokeRect(x0, y0, x1 - x0, y1 - y0);
    g.setLineDash([]);
    if (r.mask) {
      const cw = X(1) - X(0), ch = Yc(0) - Yc(1);
      g.fillStyle = 'rgba(255,255,255,0.18)';
      for (let j = 0; j < r.h; j++) for (let i = 0, run = 0; i <= r.w; i++) {
        if (i < r.w && r.mask[j * r.w + i]) run++;
        else if (run) { g.fillRect(X(r.x + i - run - 0.5), Yc(r.y + j + 0.5), run * cw, ch); run = 0; }
      }
    }
    if (envelope) envelopeLine(g, x0, x1, h);
  }

  // ------------------------------------------------------------------ zooming
  // The spectrogram is stretched and slid to show the same stretch of time.
  const shared = () => (linked ? view : [0, 1]);
  function look(from, span) {
    span = clamp(span, Math.min(1, 32 / samples()), 1);
    from = clamp(from, 0, 1 - span);
    view = [from, from + span];
    host.place(shared());
    draw();
  }
  // Zooms by `by` keeping what is at `at` (0 to 1 across the view) where it is.
  const zoom = (by, at = 0.5) => { const span = view[1] - view[0], next = clamp(span * by, Math.min(1, 32 / samples()), 1); look(view[0] + at * (span - next), next); };

  // ------------------------------------------------------------------ selection
  function select(next) {
    sel = next;
    session = null;
    if (!sel) envelope = null;
    marks = null;
    bar();
  }
  // The stretch or region, lifted: a wave chunk, or a spectrogram piece.
  const lifted = () => (sel.kind === 'wave' ? { kind: 'wave', data: contentOf(sel.a, sel.b), a: sel.a } : { kind: 'paint', piece: P.grab(host.data(), sel.region) });
  const cleared = () => (sel.kind === 'wave' ? P.rub(current(), rate(), sel.a, sel.b) : P.clearRegion(host.data(), sel.region));
  // Puts `what` onto `base` (a wave layer or spectrogram data) and returns the new one and its selection.
  function place(base, what, mode = 'replace') {
    if (what.kind === 'paint') {
      const { data, ...region } = what.piece;
      return [P.putPiece(base, what.piece, mode), { kind: 'paint', region }];
    }
    const n = samples(), a = clamp(what.a, 0, n - 1), data = what.data.subarray(0, n - a);
    const mixed = mode === 'replace' ? data : P.mixWave(contentOf(a, a + data.length, base), data, mode);
    return [P.write(base, rate(), a, mixed), { kind: 'wave', a, b: a + data.length }];
  }
  const store = (kind, base) => (kind === 'wave' ? setCurrent(base) : host.setData(base));
  const usable = () => {
    if (!sel) return false;
    if (sel.kind === 'wave') { ensure(); return true; }
    if (!host.visible()) { status('That layer is hidden.'); return false; }
    return true;
  };
  function finished() { host.commit(); bar(); }

  // One of the operations on the selection, as a single undo step.
  function operate(name) {
    if (name === 'paste') return paste();
    if (name === 'deselect') return select(null);
    if (!usable()) return;
    if (name === 'copy') { clip = lifted(); status('Copied.'); return bar(); }
    host.remember();
    if (sel.kind === 'wave') settle();
    const what = lifted();
    session = null;
    if (name === 'cut') clip = what;
    let base = cleared(), next = sel;
    if (name !== 'cut' && name !== 'delete') {
      if (sel.kind === 'wave') {
        const x = what.data, half = Math.max(2, Math.round(rate() / 8000));
        what.data = name === 'reverse' ? P.reverse(x) : name === 'fadeIn' ? P.fadeWave(x, false) : name === 'fadeOut' ? P.fadeWave(x, true)
          : name === 'louder' ? P.gain(x, 10 ** (3 / 20)) : name === 'quieter' ? P.gain(x, 10 ** (-3 / 20)) : name === 'smooth' ? P.smoothWave(x, half)
            : name === 'sharpen' ? P.sharpenWave(x, half) : name === 'pitchUp' ? P.pitchWave(x, semis, rate()) : name === 'pitchDown' ? P.pitchWave(x, -semis, rate())
              : P.stretchWave(x, Math.max(2, Math.round(x.length * (name === 'longer' ? 2 : 0.5))), keepPitch, rate());
      } else {
        const x = what.piece;
        what.piece = name === 'reverse' ? P.pieceReverse(x) : name === 'fadeIn' ? P.pieceFade(x, false) : name === 'fadeOut' ? P.pieceFade(x, true)
          : name === 'louder' ? P.pieceGain(x, 10 ** (3 / 20)) : name === 'quieter' ? P.pieceGain(x, 10 ** (-3 / 20)) : name === 'smooth' ? P.pieceSmooth(x)
            : name === 'sharpen' ? P.pieceSharpen(x) : name === 'pitchUp' ? P.piecePitch(x, semis) : name === 'pitchDown' ? P.piecePitch(x, -semis)
              : P.pieceStretch(x, Math.max(1, Math.round(x.w * (name === 'longer' ? 2 : 0.5))), keepPitch);
      }
      [base, next] = place(base, what);
    }
    store(sel.kind, base);
    sel = next;
    finished();
  }
  function paste() {
    if (!clip) return status('Nothing copied yet.');
    const what = { ...clip };
    if (what.kind === 'wave') {
      ensure();
      what.a = sel && sel.kind === 'wave' ? sel.a : Math.round(view[0] * samples());
    } else {
      if (!host.visible()) return status('That layer is hidden.');
      const at = sel && sel.kind === 'paint' ? sel.region : { x: Math.round(view[0] * P.COLS), y: what.piece.y };
      what.piece = { ...what.piece, x: at.x, y: at.y };
    }
    host.remember();
    const [base, next] = place(what.kind === 'wave' ? current() : host.data(), what, pasteMode);
    store(what.kind, base);
    select(next);
    finished();
  }

  // ------------------------------------------------------------ envelopes
  // `from` and `to` are [where along the selection 0 to 1, height 0 to 1]. Each change is made again
  // from what was there when the envelope was started, so it never piles up on itself.
  function shape(from, to) {
    if (!session) {
      const what = lifted();
      session = { what, base: cleared(), kind: sel.kind, env: new Array(ENV).fill(envelope === 'pitch' ? 0 : 1), changed: 0 };
    }
    const value = (h) => (envelope === 'pitch' ? Math.round((h * 48 - 24) * 4) / 4 : h * 2);
    const k0 = Math.round(clamp(from[0], 0, 1) * (ENV - 1)), k1 = Math.round(clamp(to[0], 0, 1) * (ENV - 1));
    const env = session.env.slice();
    for (let k = Math.min(k0, k1); k <= Math.max(k0, k1); k++) env[k] = value(clamp(k1 === k0 ? to[1] : from[1] + ((to[1] - from[1]) * (k - k0)) / (k1 - k0), 0, 1));
    session.env = env;
    session.changed++;
  }
  function applyEnvelope() {
    if (!session) return;
    const what = { ...session.what }, env = session.env;
    if (what.kind === 'wave') what.data = envelope === 'pitch' ? P.pitchWave(what.data, env, rate()) : P.volume(what.data, env);
    else what.piece = envelope === 'pitch' ? P.piecePitch(what.piece, env) : P.pieceVolume(what.piece, env);
    // The selection stays on what was lifted, so the envelope keeps its place.
    store(session.kind, place(session.base, what)[0]);
    host.commit();
  }

  // Follows the pointer until it is let go.
  function drag(move, up) {
    const done = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', done);
      if (up) up();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', done);
  }

  // Selecting, moving and stretching, on either picture. `at(e)` is the pointer along time (samples or
  // columns) and across (ignored for the waveform). `el` is where it was pressed.
  function selecting(down, at, kind, el) {
    const first = at(down), r = sel && sel.kind === kind ? (kind === 'wave' ? { x: sel.a, w: sel.b - sel.a } : sel.region) : null;
    const box = el.getBoundingClientRect();
    if (envelope && r) {
      host.remember();
      const point = (e) => [(at(e)[0] - r.x) / r.w, 1 - (e.clientY - box.top) / box.height];
      let last = point(down);
      shape(last, last);
      marks = null;
      return drag((e) => { const to = point(e); shape(last, to); last = to; }, () => { applyEnvelope(); bar(); });
    }
    const unit = ((kind === 'wave' ? samples() : P.COLS) * (shared()[1] - shared()[0])) / box.width; // per pixel
    const uw = kind === 'wave' ? ((view[1] - view[0]) * samples()) / box.width : unit;
    const level = r && (kind === 'wave' || (first[1] >= r.y - 1 && first[1] <= r.y + r.h));
    const edge = level && (Math.abs(first[0] - r.x) < 7 * uw ? 'left' : Math.abs(first[0] - r.x - r.w) < 7 * uw ? 'right' : '');
    const inside = level && first[0] > r.x && first[0] < r.x + r.w;
    if (edge) {
      if (!usable()) return;
      host.remember();
      const what = lifted(), base = cleared(), was = sel;
      let length = r.w, start = r.x;
      const show = (e) => {
        const x = Math.round(at(e)[0]);
        length = Math.max(2, edge === 'right' ? x - r.x : r.x + r.w - x);
        start = edge === 'right' ? r.x : r.x + r.w - length;
        sel = kind === 'wave' ? { kind, a: start, b: start + length } : { kind, region: { ...was.region, x: start, w: length, mask: null } };
        marks = null;
      };
      return drag(show, () => {
        if (kind === 'wave') { what.data = P.stretchWave(what.data, length, keepPitch, rate()); what.a = start; }
        else what.piece = { ...P.pieceStretch(what.piece, length, keepPitch), x: start };
        const [next, chosenNow] = place(base, what);
        store(kind, next);
        session = null;
        sel = chosenNow;
        finished();
      });
    }
    if (inside) {
      if (!usable()) return;
      const what = lifted(), base = cleared();
      let moved = false;
      return drag((e) => {
        const to = at(e), dx = Math.round(to[0] - first[0]), dy = kind === 'wave' ? 0 : Math.round(to[1] - first[1]);
        if (!moved && !dx && !dy) return;
        if (!moved) { host.remember(); moved = true; }
        const moving = kind === 'wave' ? { ...what, a: clamp(what.a + dx, 0, Math.max(0, samples() - what.data.length)) }
          : { kind, piece: { ...what.piece, x: what.piece.x + dx, y: what.piece.y + dy } };
        const [next, chosenNow] = place(base, moving, pasteMode);
        store(kind, next);
        session = null;
        sel = chosenNow;
        marks = null;
        if (kind === 'wave') draw(); else host.picture();
      }, () => { if (moved) finished(); });
    }
    // A new selection.
    if (kind === 'paint' && host.tool() === 'lasso') {
      select(null);
      outline = [first];
      return drag((e) => outline.push(at(e)), () => {
        const region = outline.length > 2 ? P.lasso(outline) : null;
        outline = null;
        select(region && region.mask.some((v) => v) ? { kind, region } : null);
      });
    }
    select(null);
    let next = null;
    drag((e) => {
      const to = at(e);
      if (kind === 'wave') {
        const n = samples(), a = clamp(Math.round(Math.min(first[0], to[0])), 0, n), b = clamp(Math.round(Math.max(first[0], to[0])), 0, n);
        next = b - a > 1 ? { kind, a, b } : null;
      } else {
        const col = (v) => clamp(Math.round(v), 0, P.COLS - 1), row = (v) => clamp(Math.round(v), 0, P.ROWS - 1);
        const x = col(Math.min(first[0], to[0])), y = row(Math.min(first[1], to[1]));
        const w = col(Math.max(first[0], to[0])) - x + 1, h = row(Math.max(first[1], to[1])) - y + 1;
        next = w > 1 ? { kind, region: { x, y, w, h, mask: null } } : null;
      }
      sel = next;
      marks = null;
    }, () => select(next));
  }
  // The spectrogram's part of it: `cell(e)` gives columns and rows.
  const paintDown = (down, cell, el) => selecting(down, cell, 'paint', el);

  // ------------------------------------------------------------------ drawing
  function where(e) {
    const r = over.getBoundingClientRect();
    return [(view[0] + ((e.clientX - r.left) / r.width) * (view[1] - view[0])) * samples(), clamp((r.height / 2 - (e.clientY - r.top)) / (r.height / 2 - 4), -1, 1)];
  }
  const perPixel = () => ((view[1] - view[0]) * samples()) / over.clientWidth;
  const radius = () => (brush.size <= 1 ? 0 : (brush.size / 2) * perPixel());
  const line = (p, q) => (i) => (q[0] === p[0] ? q[1] : p[1] + (q[1] - p[1]) * clamp((i - p[0]) / (q[0] - p[0]), 0, 1));
  // Brushes `target` over samples a to b of the current layer (starting from what `from` holds).
  function stroke(a, b, target, from = current()) {
    const n = samples(), r = Math.round(radius()), lo = Math.max(0, Math.min(a, b) - r), hi = Math.min(n, Math.max(a, b) + r + 1);
    if (hi <= lo) return;
    const old = contentOf(lo, hi, from);
    setCurrent(P.write(from, rate(), lo, P.brushWave(old, lo, a, b, r, brush.hardness, brush.strength, target)));
  }
  function waveDown(down) {
    down.preventDefault();
    // The middle or right button drags the view along.
    if (down.button) {
      const x0 = down.clientX, from = view[0], span = view[1] - view[0];
      return drag((e) => look(from - ((e.clientX - x0) / over.clientWidth) * span, span));
    }
    if (curve) return; // being bent: the click that ends it is handled there
    if (tool === 'select' || envelope) return selecting(down, where, 'wave', over);
    // (Where it was pressed, before a first layer moves anything.)
    const first = where(down);
    ensure();
    if (!current().visible) return status('That layer is hidden.');
    // A line stays a line: a curve of its own, to be moved, bent and swung under 'Drawn lines'.
    if (tool === 'line') {
      host.remember();
      const before = current(), n = samples(), ms = (i) => (clamp(i, 0, n) * 1000) / rate();
      return drag((e) => {
        const to = where(e), [p, q] = first[0] <= to[0] ? [first, to] : [to, first];
        if (q[0] - p[0] < 2) return;
        setCurrent({ ...before, shapes: [...(before.shapes || []), { pts: [[ms(p[0]), p[1], 0], [ms(q[0]), q[1], 0]] }] });
        draw();
      }, () => host.commit());
    }
    settle();
    if (tool === 'curve') return bend(first);
    host.remember();
    const before = current(), base = tool === 'gain' ? contentOf(0, samples()) : null, sr = rate();
    let last = first, heard = performance.now();
    const apply = (to) => {
      const a = Math.floor(last[0]), b = Math.floor(to[0]), per = perPixel();
      if (tool === 'pencil') stroke(a, b, line([a, last[1]], [b, to[1]]));
      else if (P.WAVE_SHAPES[tool]) {
        const period = sr / (440 * 2 ** ((shapeNote - 69) / 12)), wave = P.WAVE_SHAPES[tool], loud = line([a, Math.abs(last[1])], [b, Math.abs(to[1])]);
        // A shape brush is at least a few pixels wide, so one click leaves something.
        const r = brush.size <= 1 ? Math.round(per * 3) : 0;
        stroke(Math.min(a, b) - r, Math.max(a, b) + r, (i) => wave(i / period) * loud(i));
      } else if (tool === 'erase') {
        const r = Math.round(Math.max(per * 4, radius()));
        if (brush.strength >= 1) setCurrent(P.rub(current(), sr, Math.min(a, b) - r, Math.max(a, b) + r + 1));
        else { const data = shownNow(), replaces = current().mode === 'replace'; stroke(a, b, replaces ? (i) => data[i] : () => 0); }
      } else if (tool === 'smooth' || tool === 'sharpen') {
        const half = Math.max(2, Math.min(256, Math.round(per * 3))), reach = Math.max(4, Math.round(Math.max(per * 8, radius())));
        const lo = Math.max(0, Math.min(a, b) - reach), hi = Math.min(samples(), Math.max(a, b) + reach);
        const old = contentOf(lo, hi), done = tool === 'smooth' ? P.smoothWave(old, half) : P.sharpenWave(old, half);
        stroke(a, b, (i) => (i >= lo && i < hi ? done[i - lo] : 0));
      } else {
        const r = brush.size <= 1 ? Math.round(per * 3) : 0, gain = line([a, Math.abs(last[1]) * 2], [b, Math.abs(to[1]) * 2]);
        stroke(Math.min(a, b) - r, Math.max(a, b) + r, (i) => (base[i] || 0) * gain(i));
      }
      draw();
    };
    apply(first);
    drag((e) => {
      const to = where(e);
      apply(to);
      last = to;
      if (performance.now() - heard > 350) { host.hear(); heard = performance.now(); }
    }, () => host.commit());
  }
  // A curve: drag from end to end, then move to bend it and click.
  function bend(from) {
    let to = from;
    const points = (mid) => {
      // Through `mid` halfway, evenly along time.
      const cy = mid === null ? (from[1] + to[1]) / 2 : 2 * mid - (from[1] + to[1]) / 2;
      return Array.from({ length: 65 }, (_, k) => { const t = k / 64; return [from[0] + (to[0] - from[0]) * t, clamp((1 - t) * (1 - t) * from[1] + 2 * t * (1 - t) * cy + t * t * to[1], -1, 1)]; });
    };
    curve = { points: points(null), bend: 0 };
    drag((e) => { to = where(e); curve.points = points(null); curve.bend++; }, () => {
      if (Math.abs(to[0] - from[0]) < 1) { curve = null; marks = null; return; }
      const move = (e) => { if (curve) { curve.points = points(where(e)[1]); curve.bend++; } };
      const set = (e) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerdown', set, true);
        const bent = !!curve;
        curve = null;
        marks = null;
        // A click anywhere else, or another button, gives the curve up.
        if (!bent || e.button || e.target !== over) return;
        e.preventDefault();
        e.stopPropagation();
        const mid = points(where(e)[1]);
        host.remember();
        const at = (i) => { const t = clamp((i - from[0]) / (to[0] - from[0] || 1), 0, 1) * 64, k = Math.min(63, t | 0); return mid[k][1] + (mid[k + 1][1] - mid[k][1]) * (t - k); };
        stroke(Math.floor(from[0]), Math.floor(to[0]), at);
        host.commit();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerdown', set, true);
    });
  }

  // Brushes work on samples: a layer's drawn lines become samples before one touches it.
  function settle() {
    const l = current();
    if (!l?.shapes?.length) return;
    const flat = P.effective({ ...l, env: undefined }, rate(), samples(), grid().bpm);
    setCurrent({ ...flat, env: l.env, shapes: undefined });
  }

  // ------------------------------------------------------------------ controls
  function bar() {
    if (!root) return;
    const only = make('input', { type: 'checkbox', checked: linked });
    only.onchange = () => { linked = only.checked; host.place(shared()); };
    const notes = Array.from({ length: 73 }, (_, i) => [String(24 + i), noteName2(24 + i)]);
    root.querySelector('.waveBar').replaceChildren(make('strong', { textContent: 'Waveform' }),
      ...TOOLS.map(([id, name, title]) => button(name, title, () => { tool = id; envelope = null; session = null; marks = null; bar(); }, tool === id && !envelope ? 'on' : '')),
      button('−', 'Zoom out (wheel)', () => zoom(2)), button('+', 'Zoom in (wheel)', () => zoom(0.5)), button('Fit', 'The whole sound', () => look(0, 1)),
      make('label', { title: 'Keep the spectrogram showing the same stretch of time' }, only, ' Zoom spectrogram too'),
      make('small', { className: 'waveInfo' }));
    root.querySelector('.waveBrush').replaceChildren(
      homed(BRUSH_START.size, slider('Size ', brush.size, 1, 200, 1, (v) => (v <= 1 ? 'exact' : `${v} px`), (v) => { brush.size = v; }, 'How wide the brush is on screen; 1 draws exact samples')),
      homed(BRUSH_START.strength, slider('Strength ', brush.strength, 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => { brush.strength = v; }, 'How far towards what you draw each pass goes')),
      homed(BRUSH_START.hardness, slider('Hardness ', brush.hardness, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => { brush.hardness = v; }, 'Soft edge to hard edge')),
      choice('Shape pitch ', String(shapeNote), notes, (v) => { shapeNote = Number(v); }, 'The pitch the sine, triangle, saw and square brushes paint'));
    const op = (text, name, title) => button(text, title || '', () => operate(name));
    const toggle = (text, kind, title) => button(text, title, () => { envelope = envelope === kind ? null : kind; session = null; marks = null; bar(); }, envelope === kind ? 'on' : '');
    const keep = make('input', { type: 'checkbox', checked: keepPitch });
    keep.onchange = () => { keepPitch = keep.checked; };
    const by = make('input', { type: 'number', min: 1, max: 36, step: 1, value: semis });
    by.onchange = () => { semis = clamp(Number(by.value) || 1, 1, 36); };
    const how = () => choice('Paste and move: ', pasteMode, MODES, (v) => { pasteMode = v; }, 'Whether what you paste or drag replaces what is there, is added to it or is taken from it');
    const selBar = root.querySelector('.selBar');
    selBar.hidden = !sel && !clip;
    selBar.replaceChildren(...(!sel ? [op('Paste', 'paste', 'Ctrl+V'), how()] : [
      make('strong', { textContent: sel.kind === 'wave' ? 'Waveform selection' : 'Spectrogram selection' }),
      op('Copy', 'copy', 'Ctrl+C'), op('Cut', 'cut', 'Ctrl+X'), op('Paste', 'paste', 'Ctrl+V'), how(), op('Delete', 'delete', 'Delete key'),
      op('Reverse', 'reverse'), op('Fade in', 'fadeIn'), op('Fade out', 'fadeOut'), op('−3 dB', 'quieter'), op('+3 dB', 'louder'), op('Smooth', 'smooth'), op('Sharpen', 'sharpen'),
      op('Pitch ↓', 'pitchDown'), op('Pitch ↑', 'pitchUp'), make('label', {}, by, ' semitones'),
      op('½ length', 'shorter'), op('2× length', 'longer'), make('label', { title: 'Off: stretching moves the pitch, as slowing a tape would' }, keep, ' Keep pitch'),
      toggle('Pitch envelope', 'pitch', 'Draw over the selection to bend its pitch'), toggle('Volume envelope', 'volume', 'Draw over the selection to shape its loudness'),
      op('Deselect', 'deselect', 'Esc')]));
    marks = null;
    draw();
    lines.show();
  }

  // (Drawing does not make the list again, so its buttons look at the layers as they are when used.)
  function layerList() {
    const change = (next, to) => { host.remember(); if (to !== undefined) chosen = to; session = null; host.set(withLayers(next)); host.commit(); host.show(); };
    const set = (n, more) => change(layers().map((q, k) => (k === n ? { ...q, ...more } : q)), n);
    const l = current(), at = layers().indexOf(l);
    const rows = layers().map((q, n) => {
      const eye = make('input', { type: 'checkbox', checked: q.visible, title: 'Hear this layer' });
      eye.onclick = (e) => e.stopPropagation();
      eye.onchange = () => set(n, { visible: eye.checked });
      const row = make('div', { className: `paintLayer${q === l ? ' on' : ''}` }, eye, make('span', { textContent: q.name }), make('small', { textContent: DOES[q.mode] }));
      row.onclick = () => { chosen = n; session = null; host.show(); };
      row.ondblclick = () => { const name = prompt('Layer name', q.name); if (name) set(n, { name }); };
      return row;
    }).reverse();
    const swap = (by) => { const to = at + by, next = layers().slice(); if (to < 0 || to >= next.length) return; [next[at], next[to]] = [next[to], next[at]]; change(next, to); };
    const add = (layer) => { const next = layers().slice(); next.splice(at + 1, 0, layer); change(next, at + 1); };
    return make('div', { className: 'paintLayers waveLayers' },
      make('strong', { textContent: 'Waveform layers' }),
      ...(rows.length ? rows : [make('small', { textContent: 'Draw on the waveform to make one.' })]),
      make('div', { className: 'paintRow' }, ...MODES.map(([mode, name]) => button(`＋ ${name}`, `New layer that ${DOES[mode]} where you draw`, () => add(newLayer(mode))))),
      ...(!l ? [] : [make('div', { className: 'paintRow' },
        button('⧉', 'Duplicate', () => add({ ...current(), name: `${current().name} copy` })),
        button('▲', 'Move up', () => swap(1)), button('▼', 'Move down', () => swap(-1)),
        button('✕', 'Delete layer', () => change(layers().filter((_, n) => n !== at), Math.max(0, at - 1))),
        button('Clear', 'Remove everything drawn on this layer', () => set(at, { spans: [] }))),
      choice('Blend ', l.mode, MODES, (v) => set(at, { mode: v }), 'Replace what is below, add to it or take from it'),
      homed(1, slider('Level ', l.level, 0, 2, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => { setCurrent({ ...current(), level: v }); host.commit(); }, 'How loud this layer\'s drawing is'))]));
  }

  // Keys for the selection; true if one was used.
  function key(e) {
    if (lines.key(e)) return true;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape' && (sel || curve)) { curve = null; select(null); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) operate('delete');
    else if (ctrl && k === 'c' && sel) operate('copy');
    else if (ctrl && k === 'x' && sel) operate('cut');
    else if (ctrl && k === 'v' && clip) operate('paste');
    else if (ctrl && k === 'a') select({ kind: 'wave', a: 0, b: samples() });
    else return false;
    return true;
  }

  const lines = PaintLines({
    make, spec, samples, rate, view: () => view, wheel: (e) => over.dispatchEvent(new WheelEvent('wheel', e)), pan: waveDown,
    layer: () => current(), hear: () => host.hear(), remember: () => host.remember(), commit: () => host.commit(), redraw: () => draw(),
    stage: () => over, set: (next) => host.set(next),
    setLayer: (l) => { ensure(); setCurrent(l); },
  });

  function mount() {
    canvas = make('canvas', { className: 'waveCanvas' });
    over = make('canvas', { className: 'waveOver' });
    const scroll = make('input', { type: 'range', className: 'waveScroll', min: 0, max: 1, step: 'any', value: 0, title: 'Move along the sound' });
    scroll.oninput = () => { const span = view[1] - view[0]; look(Number(scroll.value) * (1 - span), span); };
    over.onpointerdown = waveDown;
    over.oncontextmenu = (e) => e.preventDefault();
    over.onwheel = (e) => {
      e.preventDefault();
      const r = over.getBoundingClientRect();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) look(view[0] + (view[1] - view[0]) * 0.15 * Math.sign(e.deltaX || e.deltaY), view[1] - view[0]);
      else zoom(e.deltaY < 0 ? 1 / 1.5 : 1.5, (e.clientX - r.left) / r.width);
    };
    window.addEventListener('resize', () => { if (root.isConnected) later(); });
    root = make('div', { className: 'wavePane' }, make('div', { className: 'selBar waveRow', hidden: true }), make('div', { className: 'waveBar waveRow' }),
      make('div', { className: 'waveBrush waveRow' }), lines.row, lines.env, make('div', { className: 'waveStage' }, canvas, over), scroll);
    return root;
  }

  return {
    mount, later, layerList, paintGuides, paintDown, key, soundFor, shared, frame,
    // (The screen has been made again, perhaps for another layer: an envelope starts afresh.)
    refresh() { session = null; marks = null; bar(); host.place(shared()); },
    // The painting was changed in place (a brush still moving), or undone.
    forget() { made = new Map(); },
    reset() { session = null; curve = null; outline = null; marks = null; },
    newTrack() { lines.leave(); sel = null; envelope = null; session = null; chosen = 0; view = [0, 1]; },
    envelope: () => envelope,
    hasPaintSelection: () => !!sel && sel.kind === 'paint',
  };
};
