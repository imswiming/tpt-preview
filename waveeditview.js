// The waveform editor in the dock: drawing on the samples of an audio clip, in layers, over the
// recording (which is kept). Double-click a clip, or "Edit waveform" on a selection. The sums are in
// waveedit.js and paint.js; a finished stroke gives the clip a new recording and goes to commit()
// (clips.js), so it plays, exports, saves and undoes like any other clip edit.
'use strict';

const WaveView = (() => {
  const E = WaveEdit, P = Paint;
  const el = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const TOOLS = [['select', 'Select', 'Drag over a stretch; drawing and the buttons then keep inside it'], ['pencil', 'Pencil', 'Draw the samples (zoom right in for single ones)'],
    ['line', 'Line', 'A straight line from press to release. It stays editable: drag its nodes, drag it to bend it, double-click to add or remove a node'], ['curve', 'Curve', 'Drag from end to end, then move to bend it and click. It stays editable, like Line'], ['erase', 'Eraser', 'Takes this layer’s drawing away, showing the recording again'],
    ['smooth', 'Smooth', 'Rounds off what you go over'], ['sharpen', 'Sharpen', 'Brings out the edges'], ['nudge', 'Nudge', 'Pushes the wave up or down'], ['volume', 'Volume', 'Draw the loudness: middle is unchanged, top is double, bottom is silent'],
    ['sine', 'Sine', 'Paint a sine wave; distance from the middle is how loud'], ['triangle', 'Triangle', 'Paint a triangle wave'], ['saw', 'Saw', 'Paint a saw wave'], ['square', 'Square', 'Paint a square wave'], ['noise', 'Noise', 'Paint noise']];
  const SHAPES = ['sine', 'triangle', 'saw', 'square', 'noise'];
  const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  let box = null, canvas, over, mini, strip;
  let on = null; // { track, clip, at, from, len }
  let tool = 'pencil', chosen = 0, sel = null, size = 12, strength = 1, note = 57, fill = 'sine';
  let view = [0, 1]; // samples of the recording across the editor
  let draft = null, pending = null, inside = false, seen = '';

  // ------------------------------------------------------------------- the clip

  // The clip being edited; after an undo or a redo it is another object in the same place.
  function find() {
    if (!on || !state.tracks.includes(on.track)) return null;
    const list = clipsOf(on.track);
    const c = list.includes(on.clip) ? on.clip : list.find((x) => x.at === on.at && x.from === on.from && x.len === on.len) || list.find((x) => x.at < on.at + on.len && x.at + x.len > on.at);
    if (c) Object.assign(on, { clip: c, at: c.at, from: c.from, len: c.len });
    return c || null;
  }
  const waveOf = (c) => c.wave || { src: c.src, layers: [] };
  // The whole recording: the clip is a window onto it, and it can be drawn on outside that.
  const total = () => on.clip.src[0].length;
  const limits = () => (sel ? [sel[0], sel[1]] : [0, total()]); // for drawing
  const chosenStretch = () => (sel ? [sel[0], sel[1]] : [on.from, on.from + on.len]); // for the buttons
  const current = (wave) => wave.layers[clamp(chosen, 0, wave.layers.length - 1)];

  // Where on the track two takes of a clip can differ: no further than their layers' stretches
  // reach (an FM layer reads a few ms to either side).
  function touched(was, now) {
    // The recording itself turned up or down: all of the clip is different.
    const own = (c) => JSON.stringify((c.wave && c.wave.original) || null);
    if (own(was) !== own(now)) return [now.at, now.at + now.len];
    let lo = Infinity, hi = -Infinity;
    for (const c of [was, now]) for (const l of c.wave ? c.wave.layers.map((x) => E.effective(x, state.sr, c.src[0].length)) : []) for (const ch of l.ch) for (const s of ch.spans) {
      lo = Math.min(lo, s.at);
      hi = Math.max(hi, s.at + s.data.length);
    }
    const pad = Math.ceil(state.sr * 0.02);
    if (hi < lo) return null;
    const a = Math.max(lo - pad, now.from), b = Math.max(a + 1, Math.min(hi + pad, now.from + now.len));
    return [now.at + a - now.from, now.at + b - now.from];
  }

  // The clip takes on `wave` (with `src` what it makes, if already worked out).
  function give(wave, src) {
    endPreview();
    // The picture grows to take in what was drawn past its top or bottom.
    const peak = Math.max(0, ...wave.layers.flatMap((l) => (l.shapes || []).flatMap((s) => s.pts.map((p) => Math.abs(p[1]) + (p[3] ? Math.max(p[3].depth, p[3].depthTo || 0) : 0)))));
    if (peak > tall) tall = Math.min(LOUDEST, peak * 1.05);
    const clip = find();
    if (!clip) return;
    const track = on.track, next = { ...clip };
    if (wave.layers.length || wave.original) Object.assign(next, { wave, src: src || E.bake(wave, state.sr) });
    else { next.src = wave.src; delete next.wave; }
    remember();
    track.clips = clipsOf(track).map((c) => (c === clip ? next : c));
    on.clip = next;
    const changed = touched(clip, next);
    commitWave(track, changed);
    status(changed && changed[1] - changed[0] <= 1 ? 'Drawn outside the clip: heard once the clip is lengthened over it.' : 'Waveform edited.');
    panel();
    render();
  }
  // With a layer to draw on.
  function layered(wave) {
    if (wave.layers.length) return wave;
    chosen = 0;
    return { ...wave, layers: [E.layer('Layer 1', wave.src.length)] };
  }

  // ------------------------------------------------------------------- shapes
  // Lines and curves stay as they were drawn: nodes to drag, stretches to bend or turn into LFOs.

  let picked = null; // { i: which shape of the layer, node or seg: which point of it }
  let tall = 1; // the amplitude at the top of the picture (times 1 / 0.94): Ctrl+wheel, or drawing past it
  const LOUDEST = 64, DIAMOND = '#d98cff';
  const toMs = (s) => (s * 1000) / state.sr, toS = (ms) => (ms * state.sr) / 1000;
  const shapesOf = (wave) => (wave.layers.length && current(wave).shapes) || [];
  const withShapes = (wave, list) => { const l = current(wave); return { ...wave, layers: wave.layers.map((x) => (x === l ? { ...x, shapes: list } : x)) }; };
  // `d` with shape `i` made `shape` (none: taken away; i past the end: added), its sound worked out
  // again over where it was and where it is.
  function setShape(d, i, shape) {
    const list = shapesOf(d.base).slice(), was = list[i];
    if (shape) list[i] = shape; else list.splice(i, 1);
    const both = [was, shape, d.last].filter(Boolean).map((x) => E.extent(x, state.sr));
    d.last = shape;
    d.wave = withShapes(d.base, list);
    refresh(d, Math.min(...both.map((x) => x[0])), Math.max(...both.map((x) => x[1])));
  }
  // The same in one step, as a button or a click does it.
  function changeShape(i, shape) {
    if (!find()) return;
    const d = begin();
    setShape(d, i, shape);
    give(d.wave, d.src);
  }
  // ------------------------------------------------------------------- the layer's lines
  // Each drawing layer's own volume, pitch and other lines, over the recording's time, edited with
  // the envelope editor of the drum machine laid over the picture. They shape what is drawn there.
  const LINES = {
    volume: { name: 'Volume', colour: '#ffb454', target: { name: 'Volume', unit: 'dB', reach: 24, most: 60, depth: 6 } },
    pitch: { name: 'Pitch', colour: '#7ee081', target: { name: 'Pitch', unit: 'st', reach: 24, most: 96, depth: 7, swing: 48 } },
    pan: { name: 'Pan', colour: '#d98cff', target: { name: 'Pan', unit: '', reach: 1, most: 1, depth: 0.7 } },
    cutoff: { name: 'Filter cutoff', colour: '#ff7b9c', target: { name: 'Filter cutoff', unit: 'oct', reach: 8, most: 12, depth: 1 } },
    res: { name: 'Resonance', colour: '#f2e266', target: { name: 'Resonance', unit: 'oct', reach: 4, most: 5, depth: 1 } },
    noise: { name: 'Noise', colour: '#aab4c4', target: { name: 'Noise', unit: '', min: 0, most: 1, reach: 1, depth: 0.25, swing: 0.5, step: 0.01, show: (v) => `${Math.round(v * 100)}%` } },
  };
  let line = 'draw', lineEditor = null, lineCanvas = null, sliding = null, lineLayer = 0;
  const flatLine = (kind) => [[0, E.LINE_REST[kind], 0], [toMs(total()), E.LINE_REST[kind], 0]];
  const lineWave = () => (sliding ? sliding.wave : waveOf(find()));
  const lineOf = (wave, kind) => (wave.layers.length && current(wave).env && current(wave).env[kind]) || null;
  const withLine = (wave, kind, points) => {
    const l = current(wave), env = { ...l.env };
    if (points) env[kind] = points; else delete env[kind];
    return { ...wave, layers: wave.layers.map((x) => (x === l ? { ...x, env } : x)) };
  };
  function setLine(kind, points) {
    if (!find()) return;
    if (!sliding) { sliding = begin(); draft = sliding; }
    const d = sliding;
    d.wave = withLine(d.base, kind, points);
    // Only where something is drawn on the layer can the sound differ.
    const l = current(d.base), spans = [...l.ch.flatMap((c) => c.spans.map((s) => [s.at, s.at + s.data.length])), ...(l.shapes || []).map((s) => E.extent(s, state.sr))];
    if (spans.length) refresh(d, Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1])));
    else status('Draw something on this layer first: its lines shape what is drawn.');
    render();
    preview(d);
  }
  function lineDone() {
    const d = sliding;
    if (!d) return;
    sliding = null;
    draft = null;
    give(d.wave, d.src);
  }
  function dropLines() {
    lineCanvas?.remove();
    lineCanvas = lineEditor = null;
    el('wvEnv')?.replaceChildren();
  }
  // The tabs, and the editor of the line picked laid over the picture.
  function showLines() {
    if (!box) return;
    const tab = (id, name, title) => button(name, title, () => {
      if (pending) { pending = null; endPreview(); draft = null; }
      picked = null;
      line = id;
      shapeBar();
      showLines();
      panel();
      render();
    }, id === line ? 'on' : '');
    el('wvLines').replaceChildren(make('small', { textContent: 'Lines' }), tab('draw', 'Drawing', 'Draw the sound itself'),
      ...Object.entries(LINES).map(([id, x]) => tab(id, x.name, `This layer’s ${x.name.toLowerCase()} over time`)));
    dropLines();
    if (line === 'draw' || !find()) return;
    const kind = line, what = LINES[kind];
    // (A layer to carry the line.)
    if (!waveOf(find()).layers.length) give(layered(waveOf(find())));
    lineCanvas = make('canvas', { className: 'wvOver wvLine', title: 'Double-click: add or remove a point. Click a line or point to pick it (Shift adds), drag to move it. Alt-drag a line to bend it; right-click it for an LFO. Delete and arrows work on what is picked.' });
    lineLayer = chosen;
    lineEditor = PitchUI.editor({
      picks: { nodes: new Set(), segs: new Set() },
      get: () => lineOf(lineWave(), kind) || flatLine(kind),
      set: (points) => setLine(kind, points),
      done: lineDone,
      reset: () => { sliding = null; draft = null; endPreview(); give(withLine(waveOf(find()), kind, null)); },
      bpm: () => grid().bpm, key: `wave-${kind}`, target: what.target, title: what.name.toUpperCase(),
      end: () => toMs(total()), pin: true, rest: E.LINE_REST[kind], bare: true, canvas: lineCanvas,
      view: () => ({ from: toMs(view[0]), span: toMs(view[1] - view[0]) }), color: () => ({ line: what.colour }),
    });
    el('wvEnv').replaceChildren(lineEditor);
    lineCanvas.addEventListener('wheel', (e) => {
      if (e.ctrlKey && what.target.min === undefined) return; // (the editor's own: up and down)
      if (!arr) return wheel(e);
      e.preventDefault();
      e.stopPropagation();
      canvas.closest('.lane')?.querySelector('canvas[data-index]')?.dispatchEvent(new WheelEvent('wheel', e));
    }, { passive: false });
    lineCanvas.addEventListener('pointerdown', (e) => { if (e.button === 1) down(e); });
    placeLines();
    requestAnimationFrame(() => lineEditor?.repaint());
  }
  function placeLines() {
    if (!lineCanvas) return;
    if (arr) { lineCanvas.style.top = arr.canvas.style.top; lineCanvas.style.height = arr.canvas.style.height; }
    canvas.after(lineCanvas);
  }
  // The other lines of the layer, faintly.
  function faintLines(g, wave, w, h, ratio) {
    for (const [kind, what] of Object.entries(LINES)) {
      const points = kind !== line && lineOf(wave, kind);
      if (!points) continue;
      const pad = 6 * ratio, t = what.target;
      g.strokeStyle = what.colour;
      g.globalAlpha = 0.45;
      g.lineWidth = ratio;
      g.beginPath();
      for (let x = 0; x <= w; x += 2) {
        const ms = toMs(view[0] + (x / w) * (view[1] - view[0]));
        if (ms < 0 || ms > toMs(total())) continue;
        const v = DSP.curves.at(points, ms, grid().bpm, toMs(total()));
        g.lineTo(x, t.min !== undefined ? h - pad - clamp(v / t.most, 0, 1) * (h - 2 * pad) : h / 2 - clamp(v / t.reach, -1, 1) * (h / 2 - pad));
      }
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  // Brushes work on samples: a shape they touch becomes strokes first.
  function settle(d, a, b) {
    const list = shapesOf(d.wave);
    const touched = list.filter((x) => { const [from, to] = E.extent(x, state.sr); return from < b && to > a; });
    if (!touched.length) return;
    // (The layer's lines stay lines: they are not worked into the strokes.)
    const l = current(d.wave), flat = E.effective({ ...l, shapes: touched, env: undefined }, state.sr, d.src[0].length);
    const rest = { ...flat, env: l.env, shapes: list.filter((x) => !touched.includes(x)) };
    d.wave = { ...d.wave, layers: d.wave.layers.map((x) => (x === l ? rest : x)) };
    picked = null;
  }
  // Where things are on the picture, in its own screen pixels.
  function screen() {
    const r = canvas.getBoundingClientRect(), half = r.height / 2;
    return { r, X: (s) => ((s - view[0]) / (view[1] - view[0])) * r.width, Y: (v) => half - (v / tall) * half * 0.94 };
  }
  // What of a shape is under the pointer: a node first, else the stretch.
  function shapeAt(e) {
    const clip = find();
    if (!clip || !clip.wave) return null;
    const list = shapesOf(clip.wave), { r, X, Y } = screen(), x = e.clientX - r.left, y = e.clientY - r.top, ms = toMs(view[0] + (x / r.width) * (view[1] - view[0]));
    for (let i = list.length - 1; i >= 0; i--) {
      const node = list[i].pts.findIndex((p) => Math.hypot(X(toS(p[0])) - x, Y(p[1]) - y) < 8);
      if (node >= 0) return { i, node };
    }
    for (let i = list.length - 1; i >= 0; i--) {
      const pts = list[i].pts;
      if (ms < pts[0][0] || ms > pts[pts.length - 1][0]) continue;
      let seg = pts.length - 2;
      while (seg > 0 && pts[seg][0] > ms) seg--;
      const lfo = pts[seg][3], away = Math.abs(Y(E.valueAt(list[i], ms)) - y);
      if (away < 8 || (lfo && away < Math.abs(Y(0) - Y(lfo.depth)) * 2 + 8)) return { i, seg };
    }
    return null;
  }
  // A node dragged, or a stretch bent (an LFO's: its swing).
  function dragShape(hit, down) {
    const d = begin(), shape = shapesOf(d.base)[hit.i], { r, Y } = screen();
    let moved = false;
    picked = hit;
    shapeBar();
    render();
    draft = d;
    drag((e) => {
      if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 3) return;
      moved = true;
      const pts = shape.pts.map((p) => p.slice()), dv = (-(e.clientY - down.clientY) / ((r.height / 2) * 0.94)) * tall;
      if (hit.node !== undefined) {
        const p = point(e), n = hit.node;
        let s = p.s;
        if (!e.altKey) s = snapBy(inSong(s), per()) - inSong(0);
        const low = n ? pts[n - 1][0] + toMs(1) : 0, high = n < pts.length - 1 ? pts[n + 1][0] - toMs(1) : toMs(total());
        pts[n][0] = clamp(toMs(s), low, high);
        pts[n][1] = p.v;
      } else {
        const a = pts[hit.seg], b = pts[hit.seg + 1];
        if (a[3]) a[3] = { ...a[3], depth: clamp(shape.pts[hit.seg][3].depth + dv, 0, LOUDEST) };
        else if (Math.abs(b[1] - a[1]) > 0.01) a[2] = clamp((shape.pts[hit.seg][2] || 0) - (dv / Math.sign(b[1] - a[1])) * 1.5, -50, 50);
        else { a[1] = clamp(shape.pts[hit.seg][1] + dv, -LOUDEST, LOUDEST); b[1] = clamp(shape.pts[hit.seg + 1][1] + dv, -LOUDEST, LOUDEST); }
      }
      setShape(d, hit.i, { ...shape, pts });
      render();
      preview(d);
    }, () => {
      draft = null;
      if (moved) give(d.wave, d.src);
      shapeBar();
      render();
    });
  }
  // Double-click: a node where there was none, or the node under the pointer taken out.
  function twice(event) {
    const hit = shapeAt(event);
    if (!hit) return;
    const shape = shapesOf(find().wave)[hit.i];
    let pts = shape.pts.slice();
    if (hit.node !== undefined) {
      pts.splice(hit.node, 1);
      picked = null;
    } else {
      const ms = toMs(point(event).s), a = pts[hit.seg];
      pts.splice(hit.seg + 1, 0, [ms, E.valueAt({ pts: pts.map((p) => p.slice(0, 3)) }, ms), a[2] || 0, ...(a[3] ? [{ ...a[3], cont: 1 }] : [])]);
      picked = { i: hit.i, node: hit.seg + 1 };
    }
    changeShape(hit.i, pts.length > 1 ? { ...shape, pts } : null);
    shapeBar();
  }
  function deletePicked() {
    const clip = find(), shape = clip && clip.wave && picked && shapesOf(clip.wave)[picked.i];
    if (!shape) return false;
    const pts = shape.pts.slice(), i = picked.i;
    if (picked.node !== undefined) pts.splice(picked.node, 1);
    else if (pts.length > 2) pts.splice(picked.seg ? picked.seg : picked.seg + 1, 1);
    else pts.length = 0;
    picked = null;
    changeShape(i, pts.length > 1 ? { ...shape, pts } : null);
    shapeBar();
    return true;
  }
  // The settings of the picked stretch, in the row under the tools.
  function shapeBar() {
    const row = el('wvShape');
    const clip = find(), shape = clip && clip.wave && picked && shapesOf(clip.wave)[picked.i];
    row.hidden = !shape;
    if (!shape) return;
    const seg = Math.min(picked.seg ?? picked.node, shape.pts.length - 2), a = shape.pts[seg], lfo = a[3];
    const put = (value) => { // the stretch's start with an LFO of `value`, or none
      const pts = shape.pts.map((p, n) => (n === seg ? (value ? [p[0], p[1], p[2] || 0, value] : [p[0], p[1], p[2] || 0]) : p));
      changeShape(picked.i, { ...shape, pts });
      shapeBar();
    };
    // The picked stretch with `value` for its LFO (none: a plain line).
    const withLfo = (value) => ({ ...shape, pts: shape.pts.map((p, n) => (n === seg ? (value ? [p[0], p[1], p[2] || 0, value] : [p[0], p[1], p[2] || 0]) : p)) });
    // A slider is heard as it moves; letting go makes the change.
    const at = picked.i;
    let sliding = null;
    const range = (title, position, show, value) => {
      const out = make('output', { textContent: show(position) });
      const input = make('input', { type: 'range', min: 0, max: 1000, value: Math.round(position), title });
      input.oninput = () => {
        out.textContent = show(Number(input.value));
        if (!sliding) { sliding = begin(); draft = sliding; }
        setShape(sliding, at, withLfo(value(Number(input.value))));
        render();
        preview(sliding);
      };
      input.onchange = () => { sliding = null; draft = null; put(value(Number(input.value))); };
      return make('label', { title }, `${title} `, input, out);
    };
    // The LFO's controls are there as soon as a stretch is picked: changing any of them makes it one.
    const start = { depth: 0.3, shape: 0, rate: 110, beats: 0, phase: 0, fadeIn: 0, fadeOut: 0 };
    const now = { ...start, ...lfo }, change = (more) => {
      const made = { ...now, ...more };
      if (made.rateTo !== undefined && !made.beats && Math.abs(made.rateTo - made.rate) < 0.05) delete made.rateTo;
      if (made.depthTo !== undefined && Math.abs(made.depthTo - made.depth) < 0.005) delete made.depthTo;
      return made;
    };
    const kids = [button(lfo ? 'Back to a line' : 'Make it an LFO', 'Swing about this stretch (or stop)', () => put(lfo ? null : start), lfo ? 'on' : '')];
    const pickOne = (title, options, value, chosenOne) => {
      const s = make('select', { title }, ...options);
      s.value = value;
      s.onchange = () => chosenOne(Number(s.value));
      return make('label', { title }, `${title} `, s);
    };
    // A rate in time with the tempo, as the beats one swing takes.
    const NOTES_LONG = [['Free (Hz)', 0], ['1 bar', 4], ['1/2', 2], ['1/4.', 1.5], ['1/4', 1], ['1/4 triplet', 2 / 3], ['1/8.', 0.75], ['1/8', 0.5], ['1/8 triplet', 1 / 3], ['1/16', 0.25], ['1/16 triplet', 1 / 6], ['1/32', 0.125], ['1/64', 0.0625]];
    const hzAt = (p) => Math.round(0.5 * 10000 ** (p / 1000) * 10) / 10, hzPos = (v) => (Math.log(Math.max(0.5, v) / 0.5) / Math.log(10000)) * 1000;
    const pace = now.beats ? grid().bpm / (60 * now.beats) : now.rate;
    const long = Math.max(1, Math.round(shape.pts[seg + 1][0] - a[0]));
    const percent = (p) => `${Math.round(p / 2.5)}%`;
    // Any depth at all can be typed (the sliders reach 400%).
    const typed = make('input', { type: 'number', min: 0, step: 10, value: Math.round(now.depth * 100), title: 'Depth in percent of full scale: any number' });
    typed.onchange = () => { if (Number.isFinite(Number(typed.value))) put(change({ depth: clamp(Number(typed.value) / 100, 0, LOUDEST) })); };
    kids.push(pickOne('Shape', DSP.curves.SHAPES.map((n, i) => new Option(n, i)), now.shape, (v) => put(change({ shape: v }))),
      pickOne('Sync', NOTES_LONG.map(([name, beats]) => new Option(name, beats)), now.beats, (v) => put(change({ beats: v }))));
    if (!now.beats) kids.push(range('Rate', hzPos(now.rate), (p) => `${hzAt(p)} Hz`, (p) => change({ rate: hzAt(p) })));
    kids.push(
      range('Pitch sweep to', hzPos(now.rateTo || pace), (p) => `${hzAt(p)} Hz`, (p) => change({ rateTo: hzAt(p) })),
      range('Depth', now.depth * 250, percent, (p) => change({ depth: p / 250 })), typed,
      range('Amp sweep to', (now.depthTo ?? now.depth) * 250, percent, (p) => change({ depthTo: p / 250 })),
      range('Phase', (now.phase / 360) * 1000, (p) => `${Math.round((p / 1000) * 360)}\u00b0`, (p) => change({ phase: Math.round((p / 1000) * 360) })));
    const inBeats = !!now.fadeBeats, most = inBeats ? 16 : long;
    const fadeValue = (p) => (inBeats ? Math.round((p / 1000) * most * 16) / 16 : Math.round((p / 1000) * most));
    for (const [title, key] of [['Fade in', 'fadeIn'], ['Fade out', 'fadeOut']]) kids.push(range(title, ((now[key] || 0) / most) * 1000, (p) => `${fadeValue(p)} ${inBeats ? 'beats' : 'ms'}`, (p) => change({ [key]: fadeValue(p) })));
    kids.push(button(inBeats ? 'Fades in beats' : 'Fades in ms', 'Time the fades in milliseconds or in beats', () => put(change({ fadeBeats: inBeats ? 0 : 1, fadeIn: 0, fadeOut: 0 }))));
    kids.push(button(picked.node !== undefined ? 'Delete node' : 'Delete stretch', 'Delete key does the same', deletePicked),
      button('Delete shape', 'The whole line or curve', () => { const i = picked.i; picked = null; changeShape(i, null); shapeBar(); }));
    row.replaceChildren(...kids);
  }
  // The shapes of the layer being drawn on, over the wave.
  function drawShapes(g, wave, w, h, ratio) {
    const list = shapesOf(wave);
    const X = (ms) => ((toS(ms) - view[0]) / (view[1] - view[0])) * w, Y = (v) => h / 2 - (v / tall) * (h / 2) * 0.94;
    list.forEach((shape, i) => {
      const first = shape.pts[0][0], last = shape.pts[shape.pts.length - 1][0];
      if (X(last) < 0 || X(first) > w) return;
      g.strokeStyle = picked && picked.i === i ? '#ffb454' : '#ffe066';
      g.lineWidth = 1.5 * ratio;
      g.beginPath();
      const from = Math.max(0, X(first)), to = Math.min(w, X(last));
      for (let x = from; ; x += 1) {
        const at = Math.min(x, to), ms = toMs(view[0] + (at / w) * (view[1] - view[0]));
        g.lineTo(at, Y(E.valueAt(shape, Math.max(first, Math.min(last, ms)))));
        if (x >= to) break;
      }
      g.stroke();
      shape.pts.forEach((p, n) => {
        g.fillStyle = picked && picked.i === i && picked.node === n ? '#ff9d2e' : '#ffffff';
        g.beginPath();
        g.arc(X(p[0]), Y(p[1]), 4 * ratio, 0, 2 * Math.PI);
        g.fill();
        g.stroke();
      });
    });
    // The fades' handles, as on the drum envelopes: purple diamonds at the top of each swing.
    g.fillStyle = g.strokeStyle = DIAMOND;
    for (const f of fades(list)) {
      for (const [ms, k] of [[f.start + f.in, 'fadeIn'], [f.stop - f.out, 'fadeOut']]) {
        const x = X(ms), y = clamp(Y(f.line(ms) + f.depth), 7 * ratio, h - 7 * ratio), r = 6 * ratio;
        if (x < -r || x > w + r) continue;
        g.beginPath();
        g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y);
        g.closePath();
        g.fill();
        g.beginPath();
        g.moveTo(x, Y(f.line(ms))); g.lineTo(x, y);
        g.lineWidth = ratio;
        g.stroke();
      }
    }
  }
  // Each LFO of the layer (over all the stretches it has): where it runs from and to, and its fades, in ms.
  function fades(list) {
    const C = DSP.curves, out = [];
    list.forEach((shape, i) => {
      const pts = shape.pts;
      for (let first = 0; first < pts.length - 1; first++) {
        if (!pts[first][3]) continue;
        const last = C.run(pts, first)[1], head = pts[first][3], unit = head.fadeBeats ? 60000 / grid().bpm : 1;
        const start = pts[first][0], stop = pts[Math.min(pts.length - 1, last + 1)][0];
        const line = (ms) => { let n = pts.length - 2; while (n > 0 && pts[n][0] > ms) n--; return C.line(pts, n, ms); };
        out.push({ i, first, last, start, stop, unit, depth: head.depth, line, in: Math.min(stop - start, (head.fadeIn || 0) * unit), out: Math.min(stop - start, (pts[last][3].fadeOut || 0) * unit) });
        first = last;
      }
    });
    return out;
  }
  // The fade handle under the pointer. (Where both are on one spot, the side pressed says which.)
  function gripAt(e) {
    const clip = find();
    if (!clip || !clip.wave) return null;
    const { r, X, Y } = screen(), x = e.clientX - r.left, y = e.clientY - r.top;
    return fades(shapesOf(clip.wave)).flatMap((f) => [['fadeIn', f.start + f.in], ['fadeOut', f.stop - f.out]].map(([k, ms]) => ({ f, k, ms, x: X(toS(ms)), y: clamp(Y(f.line(ms) + f.depth), 7, r.height - 7) })))
      .filter((h) => Math.hypot(h.x - x, h.y - y) < 10)
      .sort((a, b) => Math.abs(a.x + (a.k === 'fadeIn' ? 3 : -3) - x) - Math.abs(b.x + (b.k === 'fadeIn' ? 3 : -3) - x))[0] || null;
  }
  // Sideways a handle sets its fade; up and down the LFO's swing.
  function dragGrip(grip, down) {
    const d = begin(), f = grip.f, shape = shapesOf(d.base)[f.i];
    let moved = false, upDown = false;
    picked = { i: f.i, seg: f.first };
    shapeBar();
    draft = d;
    drag((e) => {
      moved = true;
      upDown = upDown || Math.abs(e.clientY - down.clientY) > 4;
      const q = point(e), room = f.stop - f.start - (grip.k === 'fadeIn' ? f.out : f.in);
      const long = clamp(grip.k === 'fadeIn' ? toMs(q.s) - f.start : f.stop - toMs(q.s), 0, Math.max(0, room));
      const value = f.unit === 1 ? Math.round(long) : Math.floor((long / f.unit) * 16) / 16;
      const swing = upDown ? clamp(q.v - f.line(grip.ms), 0, LOUDEST) : null;
      const pts = shape.pts.map((p, n) => (n >= f.first && n <= f.last && p[3] ? [p[0], p[1], p[2] || 0, { ...p[3], [grip.k]: value, ...(swing === null ? {} : { depth: swing }) }] : p));
      setShape(d, f.i, { ...shape, pts });
      render();
      preview(d);
      status(`Fade ${grip.k === 'fadeIn' ? 'in' : 'out'} ${value} ${f.unit === 1 ? 'ms' : 'beats'}${swing === null ? '' : `, depth ${Math.round(swing * 100)}%`}`);
    }, () => {
      draft = null;
      if (moved) give(d.wave, d.src);
      shapeBar();
      render();
    });
  }

  // ------------------------------------------------------------------- heard while it is drawn
  // While something is being dragged the clip takes on the sound so far, once a frame: the lanes
  // show it and playback takes it up. It is put back before the change itself is made (one undo).
  let trial = null, trialFrame = 0, trialNext = null, heardAt = 0, heardSource = null, replayedAt = 0;
  function preview(d) {
    if (!d.dirty) return;
    trialNext = d;
    if (!trialFrame) trialFrame = requestAnimationFrame(() => { trialFrame = 0; tryOut(trialNext); });
  }
  function tryOut(d) {
    const began = performance.now();
    if (!find()) return;
    const track = on.track, was = on.clip, first = trial ? trial.first : was;
    const next = { ...first, wave: d.wave, src: d.src.map((ch) => ch.slice()) };
    track.clips = clipsOf(track).map((c) => (c === was ? next : c));
    on.clip = next;
    const now = touched(first, next), before = trial && trial.range;
    const range = now && before ? [Math.min(now[0], before[0]), Math.max(now[1], before[1])] : now || before;
    trial = { first, range, track };
    state.previewing = true;
    const patched = rebuildPatched(track, range);
    state.stale = true;
    if (patched) updateLive();
    if (source && !source.live && began - replayedAt > 150) { replayedAt = began; audioChanged(); }
    else if (!source) audition(next, now, began);
    draw();
    state.previewMs = performance.now() - began;
  }
  // Stopped: the changed stretch is sounded, a few times a second at most.
  function audition(clip, range, now) {
    if (!range || now - heardAt < 220) return;
    heardAt = now;
    const a = clamp(range[0] - clip.at + clip.from, 0, clip.src[0].length - 1), b = clamp(range[1] - clip.at + clip.from, a + 1, Math.min(clip.src[0].length, a + state.sr));
    audioContext = audioContext || new AudioContext({ sampleRate: state.sr });
    const buffer = audioContext.createBuffer(clip.src.length, b - a, state.sr);
    clip.src.forEach((ch, c) => buffer.getChannelData(c).set(ch.subarray(a, b)));
    heardSource?.stop();
    heardSource = audioContext.createBufferSource();
    heardSource.buffer = buffer;
    heardSource.connect(audioContext.destination);
    heardSource.start();
  }
  function endPreview() {
    cancelAnimationFrame(trialFrame);
    trialFrame = 0;
    if (!trial) return;
    const { first, range, track } = trial;
    trial = null;
    track.clips = clipsOf(track).map((c) => (c === on.clip ? first : c));
    on.clip = first;
    rebuildPatched(track, range);
    state.previewing = false;
    updateLive();
  }

  // ------------------------------------------------------------------- a stroke

  // `base` is the clip as it was when the stroke began; `src` is what it sounds like now.
  function begin() {
    const clip = find(), base = layered(waveOf(clip));
    const src = clip.src.map((ch) => ch.slice());
    clip.src.forEach((ch, c) => { const p = cache.get(ch); if (p) cache.set(src[c], { lo: p.lo.slice(), hi: p.hi.slice() }); });
    return { base, wave: base, was: clip.src, src, dirty: false };
  }
  // The chosen layer with each channel put through `fn(channel, index)`.
  function edit(d, from, fn) {
    const l = current(from);
    const made = { ...l, ch: l.ch.map((c, i) => fn(c, i)) };
    d.wave = { ...from, layers: from.layers.map((x) => (x === l ? made : x)) };
  }
  function refresh(d, a, b) {
    const pad = Math.ceil(state.sr * 0.01), lo = Math.max(0, Math.floor(a) - pad), hi = Math.min(d.src[0].length, Math.ceil(b) + pad);
    if (hi <= lo) return;
    d.src.forEach((ch, c) => { ch.set(E.bakeRange(d.wave, c, lo, hi, state.sr), lo); patch(ch, lo, hi); });
    d.dirty = true;
  }
  // What the chosen layer holds from a to b; a replacing layer starts from the sound as it was.
  const holds = (d, wave, c, a, b) => {
    const l = current(wave);
    return P.content(l.ch[c], state.sr, a, b, l.mode === 'replace' ? d.was[c] : null, LOUDEST);
  };
  const put = (d, from, at, make) => edit(d, from, (layer, c) => P.write(layer, state.sr, at, make(c), LOUDEST));

  // Values running in a straight line between two points, kept inside the limits.
  function span(p, q) {
    const [lo, hi] = limits(), [x, y] = p.s <= q.s ? [p, q] : [q, p];
    const a = Math.max(lo, Math.floor(x.s)), b = Math.min(hi, Math.floor(y.s) + 1);
    if (b <= a) return null;
    return { a, b, v: (i) => (y.s - x.s < 1e-6 ? y.v : x.v + (y.v - x.v) * clamp((i - x.s) / (y.s - x.s), 0, 1)) };
  }
  const values = (a, b, fn) => { const out = new Float32Array(b - a); for (let i = a; i < b; i++) out[i - a] = fn(i); return out; };
  const radius = () => Math.max(1, Math.round((size / 2) * per()));
  const hz = () => 440 * 2 ** ((note - 69) / 12);

  function segment(d, prev, now, anchor) {
    const [lo, hi] = limits(), sr = state.sr;
    if (tool === 'pencil' || SHAPES.includes(tool)) {
      const s = span(prev, now);
      if (!s) return;
      settle(d, s.a, s.b);
      const step = hz() / sr;
      const data = values(s.a, s.b, tool === 'pencil' ? s.v : (i) => Math.abs(s.v(i)) * strength * E.shape(tool, (i - anchor) * step, step, i));
      put(d, d.wave, s.a, () => data);
      return refresh(d, s.a, s.b);
    }
    const r = radius(), a = Math.max(lo, Math.floor(Math.min(prev.s, now.s)) - r), b = Math.min(hi, Math.ceil(Math.max(prev.s, now.s)) + r + 1);
    if (b <= a) return;
    settle(d, a, b);
    if (tool === 'erase') {
      edit(d, d.wave, (layer) => P.rub(layer, sr, a, b));
    } else {
      const half = clamp(Math.round(r / 4), 2, Math.round(sr / 500));
      put(d, d.wave, a, (c) => {
        const wide = holds(d, d.wave, c, a - half, b + half), x = wide.subarray(half, half + b - a);
        const soft = tool === 'nudge' ? null : tool === 'smooth' ? P.smoothWave(wide, half) : P.sharpenWave(wide, half, LOUDEST);
        const target = soft ? (i) => soft[i - a + half] : (i) => x[i - a] + (now.v - prev.v);
        return P.brushWave(x, a, Math.round(prev.s), Math.round(now.s), r, 0.4, soft ? strength * 0.6 : strength, target, LOUDEST);
      });
    }
    refresh(d, a, b);
  }

  // Volume: the gain drawn so far, put on the sound as it was at the start.
  function loudness(d, points) {
    const [lo, hi] = limits();
    const a = Math.max(lo, Math.floor(Math.min(...points.keys()))), b = Math.min(hi, Math.floor(Math.max(...points.keys())) + 1);
    if (b <= a) return;
    const sorted = [...points].sort((x, y) => x[0] - y[0]);
    const gains = new Float32Array(b - a);
    for (let i = a, k = 0; i < b; i++) {
      while (k < sorted.length - 2 && sorted[k + 1][0] < i) k++;
      const [x0, y0] = sorted[k], [x1, y1] = sorted[Math.min(k + 1, sorted.length - 1)];
      const g = x1 - x0 < 1e-6 ? y1 : y0 + (y1 - y0) * clamp((i - x0) / (x1 - x0), 0, 1);
      // Eased in and out over 2 ms, so the ends of the stroke don't step.
      const ease = Math.min(1, Math.min(i - a, b - 1 - i) / (state.sr * 0.002));
      gains[i - a] = 1 + (g - 1) * ease;
    }
    settle(d, a, b);
    d.base = d.wave;
    put(d, d.base, a, (c) => { const x = holds(d, d.base, c, a, b); for (let i = 0; i < x.length; i++) x[i] *= gains[i]; return x; });
    refresh(d, a, b);
  }

  // A button's work on the selection (or the whole clip).
  function operate(name) {
    if (!find()) return;
    const d = begin(), [a, b] = chosenStretch(), sr = state.sr, half = Math.max(2, Math.round(sr / 8000));
    settle(d, a, b);
    d.base = d.wave;
    if (name === 'erase') edit(d, d.wave, (layer) => P.rub(layer, sr, a, b));
    else if (name === 'fill') {
      const step = hz() / sr, data = values(a, b, (i) => 0.5 * strength * E.shape(fill, (i - a) * step, step, i));
      put(d, d.wave, a, () => data);
    } else {
      put(d, d.wave, a, (c) => {
        const x = holds(d, d.base, c, a, b);
        return name === 'reverse' ? P.reverse(x) : name === 'fadeIn' ? P.fadeWave(x, false) : name === 'fadeOut' ? P.fadeWave(x, true)
          : name === 'louder' ? P.gain(x, 10 ** (3 / 20), LOUDEST) : name === 'quieter' ? P.gain(x, 10 ** (-3 / 20), LOUDEST) : name === 'smooth' ? P.smoothWave(x, half) : P.sharpenWave(x, half, LOUDEST);
      });
    }
    give(d.wave);
  }

  // ------------------------------------------------------------------- the pointer

  const per = () => (view[1] - view[0]) / Math.max(1, canvas.getBoundingClientRect().width);
  function point(e) {
    const r = canvas.getBoundingClientRect(), half = r.height / 2;
    return { s: view[0] + ((e.clientX - r.left) / r.width) * (view[1] - view[0]), v: clamp(((half - (e.clientY - r.top)) / (half * 0.94)) * tall, -LOUDEST, LOUDEST), x: e.clientX };
  }
  const drag = (move, up) => {
    const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); up(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  function down(event) {
    const clip = find();
    if (!clip) return;
    if (event.button === 1) {
      event.preventDefault();
      return middleDrag(canvas, event, () => ({ from: view[0], span: view[1] - view[0] }), look);
    }
    if (event.button !== 0) return;
    event.preventDefault();
    const first = point(event);
    if (pending) { const p = pending; pending = null; draft = p.d; return p.done(); } // the click that sets a curve
    if (['select', 'pencil', 'line', 'curve'].includes(tool)) {
      const hit = shapeAt(event), grip = gripAt(event);
      if (grip && hit?.node === undefined) return dragGrip(grip, event);
      if (hit) return dragShape(hit, event);
    }
    if (picked) { picked = null; shapeBar(); render(); }
    if (tool === 'select') {
      const near = per() * 7;
      const fixed = sel && Math.abs(first.s - sel[0]) < near ? sel[1] : sel && Math.abs(first.s - sel[1]) < near ? sel[0] : first.s;
      sel = fixed === first.s ? null : sel;
      return drag((e) => {
        const s = point(e).s, a = Math.round(clamp(Math.min(s, fixed), 0, total())), b = Math.round(clamp(Math.max(s, fixed), 0, total()));
        sel = b - a > 1 ? [a, b] : null;
        render();
      }, () => { panel(); render(); });
    }
    const l = clip.wave && current(clip.wave);
    if (l && l.mute) return status('That layer is muted.');
    draft = begin();
    const d = draft;
    let prev = first;
    const done = () => { draft = null; if (d.dirty) give(d.wave, d.src); else render(); };
    if (tool === 'line' || tool === 'curve') {
      const i = shapesOf(d.base).length, [lo, hi] = limits();
      let end = first;
      const ends = (to) => {
        const p = { s: clamp(first.s, lo, hi), v: first.v }, q = { s: clamp(to.s, lo, hi), v: to.v };
        return p.s <= q.s ? [p, q] : [q, p];
      };
      // A line is two nodes; a curve has a third at its middle, drawn to where the pointer is.
      const line = (to, middle) => {
        const [p, q] = ends(to);
        if (q.s - p.s < 2) return;
        const pts = middle === undefined ? [[toMs(p.s), p.v, 0], [toMs(q.s), q.v, 0]]
          : [[toMs(p.s), p.v, -0.35], [toMs((p.s + q.s) / 2), middle, 0.35], [toMs(q.s), q.v, 0]];
        setShape(d, i, { pts });
        end = to;
      };
      return drag((e) => { line(point(e)); render(); preview(d); }, () => {
        const finish = () => { draft = null; if (d.dirty) { picked = { i, seg: 0 }; give(d.wave, d.src); shapeBar(); } else render(); };
        if (tool === 'line' || !d.dirty) return finish();
        draft = null;
        pending = { d, move: (e) => { line(end, point(e).v); render(); preview(d); }, done: finish };
        status('Move to bend the curve, then click. Esc gives it up.');
      });
    }
    if (tool === 'volume') {
      const points = new Map([[first.s, first.v + 1]]);
      return drag((e) => {
        const now = point(e);
        for (const k of [...points.keys()]) if (k > Math.min(prev.s, now.s) && k < Math.max(prev.s, now.s)) points.delete(k);
        points.set(now.s, Math.max(0, now.v + 1));
        prev = now;
        d.gains = points;
        loudness(d, points);
        render();
        preview(d);
      }, done);
    }
    segment(d, first, first, first.s);
    render();
    drag((e) => { const now = point(e); segment(d, prev, now, first.s); prev = now; render(); preview(d); }, done);
  }

  // ------------------------------------------------------------------- looking about

  function look(from, length) {
    if (!on) return;
    length = clamp(length, Math.min(24, total()), total());
    from = clamp(from, 0, total() - length);
    view = [from, from + length];
    render();
  }
  function zoom(factor, at = 0.5) {
    const length = view[1] - view[0], next = clamp(length * factor, Math.min(24, total()), total());
    look(view[0] + at * (length - next), next);
  }
  const fitClip = () => look(on.from - on.len * 0.04, on.len * 1.08);
  // The wheel zooms about the pointer; sideways (or with Shift) it moves along.
  function wheel(event) {
    event.preventDefault(); // (so neither the dock nor the page scrolls)
    if (!on) return;
    const r = canvas.getBoundingClientRect();
    const dots = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? r.height : 1;
    const dx = event.deltaX * dots, dy = event.deltaY * dots;
    // With Ctrl the picture is stretched or shrunk up and down, as on the envelopes.
    if (event.ctrlKey || event.metaKey) { tall = clamp(tall * (dy > 0 ? 1.25 : 0.8), 1 / 16, LOUDEST); return render(); }
    if (event.shiftKey || Math.abs(dx) > Math.abs(dy)) look(view[0] + ((dx || dy) / r.width) * (view[1] - view[0]), view[1] - view[0]);
    // By as much as the wheel turned (a pinch sends small steps).
    else zoom(Math.exp(clamp(dy, -240, 240) * 0.002), clamp((event.clientX - r.left) / r.width, 0, 1));
  }

  // Where a sample of the recording falls in the song, and back.
  const inSong = (s) => on.at + on.track.offset + s - on.from;
  let win = null; // the clip's window as it is being dragged
  const shownClip = () => win || find();

  // The bar over the picture: the part of the recording the clip plays. Its ends lengthen and
  // shorten the clip, its middle slides the recording under it.
  function regionDown(down) {
    const clip = find();
    if (!clip || down.button !== 0) return;
    down.preventDefault();
    const r = strip.getBoundingClientRect(), k = (view[1] - view[0]) / r.width, at = (e) => view[0] + (e.clientX - r.left) * k;
    const press = at(down), near = 8 * k, a = clip.from, b = clip.from + clip.len;
    const edge = Math.abs(press - a) <= near && Math.abs(press - a) <= Math.abs(press - b) ? 'start' : Math.abs(press - b) <= near ? 'end' : press > a && press < b ? 'slip' : '';
    if (!edge) return;
    const track = on.track, shift = inSong(0); // (held still while the ends move)
    drag((e) => {
      let to;
      if (edge === 'slip') {
        const by = at(e) - press;
        to = a + (e.altKey ? by : snapBy(shift + a + by, k) - (shift + a));
      } else {
        to = (edge === 'start' ? a : b) + at(e) - press;
        if (!e.altKey) to = snapBy(shift + to, k) - shift;
      }
      win = windowed(track, clip, edge, to);
      render();
    }, () => {
      const next = win;
      win = null;
      if (next) { on.clip = rewindow(track, clip, next); find(); panel(); }
      render();
    });
  }
  function region() {
    const clip = shownClip();
    if (!clip) return;
    const { g, w, h, ratio } = fit(strip);
    if (!w) return;
    const X = (s) => ((s - view[0]) / (view[1] - view[0])) * w;
    g.clearRect(0, 0, w, h);
    const a = X(clip.from), b = X(clip.from + clip.len);
    g.fillStyle = 'rgba(255, 157, 46, .45)';
    g.fillRect(a, 0, Math.max(ratio, b - a), h);
    g.fillStyle = '#ff9d2e';
    g.fillRect(a, 0, 5 * ratio, h);
    g.fillRect(b - 5 * ratio, 0, 5 * ratio, h);
  }

  // The whole recording in miniature under the picture, with a box round the part in view.
  function overview() {
    const clip = find();
    if (!clip) return;
    const { g, w, h, ratio } = fit(mini);
    if (!w) return;
    const data = (draft ? draft.src : pending ? pending.d.src : clip.src)[0];
    g.fillStyle = '#4cc2ff';
    const step = total() / w, p = step > BLOCK * 2 ? peaks(data) : null;
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, Math.floor(x * step)), b = Math.min(data.length, Math.floor((x + 1) * step) + 1);
      let v = 0;
      if (p) for (let k = Math.floor(a / BLOCK), end = Math.ceil(b / BLOCK); k < end; k++) v = Math.max(v, p.hi[k], -p.lo[k]);
      else for (let i = a; i < b; i++) v = Math.max(v, Math.abs(data[i]));
      const tall = Math.max(ratio, Math.min(1, v) * (h - 4 * ratio));
      g.fillRect(x, (h - tall) / 2, 1, tall);
    }
    const part = shownClip();
    g.fillStyle = 'rgba(128, 128, 128, .45)';
    g.fillRect(0, 0, (part.from / total()) * w, h);
    g.fillRect(((part.from + part.len) / total()) * w, 0, w, h);
    const left = (view[0] / total()) * w, wide = ((view[1] - view[0]) / total()) * w;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2 * ratio;
    g.strokeRect(Math.min(w - 5 * ratio, left + ratio), ratio, Math.max(4 * ratio, wide - 2 * ratio), h - 2 * ratio);
  }
  // Pressing or dragging the miniature moves the view; an edge of its box zooms.
  function miniDown(down) {
    if (down.button !== 0 && down.button !== 1) return;
    down.preventDefault();
    if (!on) return;
    const at = (e) => { const r = mini.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * total(); };
    const press = at(down), near = (6 / mini.getBoundingClientRect().width) * total(), [a, b] = view;
    const edge = Math.min(Math.abs(press - a), Math.abs(press - b)) > near ? '' : Math.abs(press - a) < Math.abs(press - b) ? 'from' : 'to';
    const least = Math.min(24, total()), box = mini.getBoundingClientRect(), left = down.button === 0;
    const f = clamp((press - a) / (b - a || 1), 0, 1);
    // A press outside the box brings the box there; then, like the Song's strip, sideways moves it
    // and up and down zooms (either button). The box's own edges are pulled with the left one.
    if (left && !edge && (press < a || press > b)) look(press - (b - a) / 2, b - a);
    stripDrag(mini, down, (dx, dy) => {
      const per = total() / (box.width || 1), [from, to] = view, span = to - from;
      if (left && edge === 'from') look(clamp(from + dx * per, 0, to - least), to - clamp(from + dx * per, 0, to - least));
      else if (left && edge === 'to') look(from, Math.max(least, Math.min(total(), to + dx * per) - from));
      else {
        const next = span * stripZoom(dy);
        look(from + f * span + dx * per - f * next, next);
      }
    });
  }

  // ------------------------------------------------------------------- picture

  // The highest and lowest of each block, so a long recording is quick to draw.
  const BLOCK = 256, cache = new WeakMap();
  function patch(data, a, b) {
    const p = cache.get(data);
    if (!p) return;
    for (let k = Math.floor(a / BLOCK); k * BLOCK < b; k++) {
      let lo = Infinity, hi = -Infinity;
      for (let i = k * BLOCK, end = Math.min(data.length, i + BLOCK); i < end; i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
      p.lo[k] = lo; p.hi[k] = hi;
    }
  }
  function peaks(data) {
    if (!cache.has(data)) {
      const n = Math.ceil(data.length / BLOCK);
      cache.set(data, { lo: new Float32Array(n), hi: new Float32Array(n) });
      patch(data, 0, data.length);
    }
    return cache.get(data);
  }
  // `first` is the sample of the recording that data[0] is.
  function trace(g, data, first, w, h, colour, ratio) {
    const step = (view[1] - view[0]) / w, Y = (v) => h / 2 - (v / tall) * (h / 2) * 0.94;
    g.strokeStyle = g.fillStyle = colour;
    if (step > 1) {
      const p = step > BLOCK * 2 && !first ? peaks(data) : null;
      let was = null;
      for (let x = 0; x < w; x++) {
        const a = Math.max(0, Math.floor(view[0] + x * step) - first), b = Math.min(data.length, Math.floor(view[0] + (x + 1) * step) + 1 - first);
        if (a >= b) { was = null; continue; }
        let lo = Infinity, hi = -Infinity;
        if (p) for (let k = Math.floor(a / BLOCK), end = Math.ceil(b / BLOCK); k < end; k++) { if (p.lo[k] < lo) lo = p.lo[k]; if (p.hi[k] > hi) hi = p.hi[k]; }
        else for (let i = a; i < b; i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
        // Joined to the column before.
        const top = was && was[1] < lo ? was[1] : hi, low = was && was[0] > hi ? was[0] : lo;
        const y0 = Y(Math.max(hi, top)), y1 = Y(Math.min(lo, low));
        g.fillRect(x, y0, 1, Math.max(ratio, y1 - y0));
        was = [lo, hi];
      }
      return;
    }
    const a = Math.max(0, Math.floor(view[0]) - 1 - first), b = Math.min(data.length, Math.ceil(view[1]) + 2 - first);
    g.lineWidth = 1.5 * ratio;
    g.beginPath();
    for (let i = a; i < b; i++) g.lineTo((first + i + 0.5 - view[0]) / step, Y(data[i]));
    g.stroke();
    if (step < 0.15) for (let i = a; i < b; i++) g.fillRect((first + i + 0.5 - view[0]) / step - 2.5 * ratio, Y(data[i]) - 2.5 * ratio, 5 * ratio, 5 * ratio);
  }

  const css = (name, fallback) => getComputedStyle(box).getPropertyValue(name).trim() || fallback;
  function render() {
    if (arr) return renderArr();
    const clip = box && !box.hidden && find();
    if (!clip) return;
    const { g, w, h, ratio } = fit(canvas);
    if (!w) return;
    const src = draft ? draft.src : pending ? pending.d.src : clip.src;
    const wave = draft ? draft.wave : pending ? pending.d.wave : waveOf(clip);
    const X = (s) => ((s - view[0]) / (view[1] - view[0])) * w;
    g.fillStyle = laneColour();
    g.fillRect(0, 0, w, h);
    // The song's beats, as they fall on the recording.
    beatShade(g, w, h, sampleToBeats(inSong(view[0])), sampleToBeats(inSong(view[1])));
    if (sel) { g.fillStyle = 'rgba(255,190,70,.2)'; g.fillRect(X(sel[0]), 0, X(sel[1]) - X(sel[0]), h); }
    g.fillStyle = '#30353e';
    g.fillRect(0, h / 2, w, ratio);
    g.fillRect(0, h / 2 - (h / 2 / tall) * 0.94, w, ratio); // full scale
    g.fillRect(0, h / 2 + (h / 2 / tall) * 0.94, w, ratio);
    if (wave.layers.length || wave.original) wave.src.forEach((ch) => trace(g, ch, 0, w, h, 'rgba(140,150,165,.45)', ratio));
    src.forEach((ch, c) => trace(g, ch, 0, w, h, c ? 'rgba(76,194,255,.55)' : '#4cc2ff', ratio));
    // What an adding, subtracting or FM layer holds by itself.
    const l = wave.layers.length && current(wave);
    if (l && l.mode !== 'replace') {
      for (const s of l.ch[0].spans) if (s.at < view[1] && s.at + s.data.length > view[0]) trace(g, s.data, s.at, w, h, 'rgba(255,157,46,.85)', ratio);
    }
    drawShapes(g, wave, w, h, ratio);
    faintLines(g, wave, w, h, ratio);
    lineEditor?.repaint();
    if (draft && draft.gains) {
      g.strokeStyle = '#ffe066';
      g.lineWidth = 2 * ratio;
      g.beginPath();
      for (const [s, gain] of [...draft.gains].sort((a, b) => a[0] - b[0])) g.lineTo(X(s), h / 2 - ((gain - 1) / tall) * (h / 2) * 0.94);
      g.stroke();
    }
    // Outside the clip's window, dimmed.
    const part = shownClip();
    g.fillStyle = 'rgba(128, 128, 128, .22)';
    g.fillRect(0, 0, Math.max(0, X(part.from)), h);
    g.fillRect(X(part.from + part.len), 0, Math.max(0, w - X(part.from + part.len)), h);
    g.fillStyle = '#ff9d2e';
    g.fillRect(X(part.from), 0, ratio, h);
    g.fillRect(X(part.from + part.len) - ratio, 0, ratio, h);
    region();
    const length = (view[1] - view[0]) / state.sr;
    el('wvInfo').textContent = view[1] - view[0] < 2000 ? `${Math.round(view[1] - view[0])} samples in view` : length < 1 ? `${(length * 1000).toFixed(0)} ms in view` : `${length.toFixed(2)} s in view`;
    overview();
    head();
  }
  // ------------------------------------------------------------------- in the arrangement
  // A layer drawn on straight over its clip in the lane: the same tools and pointer handling, on a
  // see-through canvas there, with the toolbar in a strip above the devices.
  let arr = null; // { canvas, strip, main (the dock editor's own canvas), moved (the tool rows) }
  const active = () => !!arr || shown();

  function renderArr() {
    const clip = find();
    if (!clip || !canvas.isConnected || !canvas.clientWidth) return;
    const from = state.view.start - on.track.offset - clip.at + clip.from;
    view = [from, from + state.view.length];
    const { g, w, h, ratio } = fit(canvas);
    if (!w) return;
    g.clearRect(0, 0, w, h);
    const X = (s) => ((s - view[0]) / (view[1] - view[0])) * w;
    // The clip being drawn on stands out from the rest of the lane.
    g.fillStyle = 'rgba(0, 0, 0, .25)';
    g.fillRect(0, 0, Math.max(0, X(clip.from)), h);
    g.fillRect(X(clip.from + clip.len), 0, Math.max(0, w - X(clip.from + clip.len)), h);
    if (sel) { g.fillStyle = 'rgba(255,190,70,.2)'; g.fillRect(X(sel[0]), 0, X(sel[1]) - X(sel[0]), h); }
    const wave = draft ? draft.wave : waveOf(clip);
    drawShapes(g, wave, w, h, ratio);
    faintLines(g, wave, w, h, ratio);
    lineEditor?.repaint();
  }

  // Draws on `track`'s clip (`layer`: its number, or 'new') in the arrangement.
  function arrange(track, clip, layer) {
    if (!box) build();
    close();
    on = { track, clip, at: clip.at, from: clip.from, len: clip.len };
    sel = null; picked = null; pending = draft = null; tall = 1;
    const over2 = make('canvas', { className: 'wvOver', title: 'Drawing on this clip’s layer. Esc or Done to finish; clips still move by their title bars.' });
    const tools = el('wvTools'), shapeRow = el('wvShape'), brushRow = shapeRow.nextElementSibling;
    const linesRow = el('wvLines'), envRow = el('wvEnv');
    const strip2 = make('div', { id: 'layerStrip' }, make('div', { id: 'wvArr', className: 'wvRow' }), linesRow, envRow, tools, shapeRow, brushRow);
    ($('dock') || box).before(strip2);
    dropLines();
    arr = { canvas: over2, strip: strip2, main: canvas, moved: [linesRow, envRow, tools, shapeRow, brushRow] };
    canvas = over2;
    over2.addEventListener('pointerdown', down);
    over2.addEventListener('dblclick', twice);
    over2.addEventListener('pointermove', (e) => { if (pending) pending.move(e); });
    over2.addEventListener('contextmenu', (e) => { e.preventDefault(); const hit = shapeAt(e); if (!hit) return; picked = hit; shapeBar(); render(); });
    // The wheel does what it does over the lane.
    over2.addEventListener('wheel', (e) => {
      const lane = over2.closest('.lane')?.querySelector('canvas[data-index]');
      if (!lane) return;
      e.preventDefault();
      e.stopPropagation();
      lane.dispatchEvent(new WheelEvent('wheel', e));
    }, { passive: false });
    inside = true;
    select(track);
    track.autoOpen = false;
    const wave = waveOf(clip);
    if (layer === 'new' || !wave.layers.length) {
      chosen = wave.layers.length;
      give({ ...wave, layers: [...wave.layers, E.layer(`Layer ${wave.layers.length + 1}`, wave.src.length, wave.layers.length ? 'add' : 'replace')] });
    } else chosen = layer;
    lanes();
    shapeBar();
    showLines();
    panel();
    render();
  }
  // Puts the overlay on its lane, which has just been made (app.js).
  function attach(track, lane, base) {
    if (!arr || track !== on.track || track.fold) return;
    const bar = typeof clipBar === 'function' ? clipBar(track) : 0;
    arr.canvas.style.top = `${bar}px`;
    arr.canvas.style.height = `calc(100% - ${bar}px)`;
    lane.classList.add('automating');
    lane.append(make('div', { className: 'autoOverWrap wvOverWrap' }, arr.canvas));
    placeLines();
    requestAnimationFrame(render);
  }
  // The arrangement was painted again (scrolled, zoomed): the overlay goes along.
  const painted = () => { if (arr) render(); };

  function leaveArr() {
    const { strip: strip2, main, moved, canvas: over2 } = arr;
    endPreview();
    pending = draft = null;
    picked = null;
    // The tool rows go back into the dock editor, where they were.
    const inMain = box.querySelector('.wvMain');
    moved.slice().reverse().forEach((row) => inMain.prepend(row));
    strip2.remove();
    over2.parentElement?.remove();
    canvas = main;
    arr = null;
    inside = false;
    sliding = null;
    showLines();
    lanes();
  }

  // The layer being drawn on: which, heard or not, how it goes on and how strongly.
  function arrBar(wave) {
    const row = el('wvArr');
    const i = clamp(chosen, 0, wave.layers.length - 1), l = wave.layers[i];
    const set = (next) => give({ ...wave, layers: wave.layers.map((x) => (x === l ? next : x)) });
    const which = make('select', { title: 'The layer being drawn on' }, ...wave.layers.map((x, n) => new Option(x.name, n)).reverse());
    which.value = i;
    which.onchange = () => { chosen = Number(which.value); picked = null; shapeBar(); panel(); render(); };
    const add = () => {
      const number = 1 + Math.max(0, ...wave.layers.map((x) => Number((/^Layer (\d+)$/.exec(x.name) || [])[1]) || 0));
      chosen = wave.layers.length;
      give({ ...wave, layers: [...wave.layers, E.layer(`Layer ${number}`, wave.src.length, wave.layers.length ? 'add' : 'replace')] });
    };
    const kids = [make('b', { textContent: `Drawing on ${on.clip.name || on.track.name}` }), which, button('+ Layer', 'A new layer on top', add)];
    if (l) {
      const heard = make('input', { type: 'checkbox', checked: !l.mute });
      heard.onchange = () => set({ ...l, mute: !heard.checked });
      const mode = make('select', { title: 'How the layer goes on' }, ...E.MODES.map((m) => new Option(m === 'fm' ? 'FM' : m[0].toUpperCase() + m.slice(1), m)));
      mode.value = l.mode;
      mode.onchange = () => set({ ...l, mode: mode.value });
      const level = make('input', { type: 'range', min: 0, max: 100, value: Math.round(l.level * 100), title: 'Level' });
      level.onchange = () => set({ ...l, level: level.value / 100 });
      kids.push(make('label', {}, heard, ' Heard'), mode, make('label', {}, 'Level ', level), resetButton(wave, l, i));
    }
    kids.push(button('Done', 'Stop drawing here (Esc)', close));
    row.replaceChildren(...kids);
  }

  // The playback bar, on its own canvas over the picture.
  function head() {
    const clip = find();
    if (!clip) return;
    const { g, w, h, ratio } = fit(over);
    if (!w) return;
    g.clearRect(0, 0, w, h);
    const s = position() - on.track.offset - on.at + on.from;
    if (s >= view[0] && s <= view[1]) { g.fillStyle = '#ffffff'; g.fillRect(((s - view[0]) / (view[1] - view[0])) * w, 0, ratio, h); }
  }

  // ------------------------------------------------------------------- panel

  const button = (textContent, title, onclick, className = '') => make('button', { textContent, title, onclick, className });

  // A layer as it was made: nothing drawn, no lines, heard in full, going on as a new one would.
  const usualMode = (i) => (i ? 'add' : 'replace');
  const pristine = (l, i) => l.mode === usualMode(i) && l.level === 1 && !l.mute && !(l.shapes && l.shapes.length)
    && !Object.keys(l.env || {}).length && !l.ch.some((c) => c.spans.length);
  function resetButton(wave, l, i) {
    const b = button('↺', 'Reset this layer: clear its drawing and lines, and put its mode and level back', () => {
      picked = null;
      lineLayer = -1; // (its lines are made again, with nothing picked on them)
      give({ ...wave, layers: wave.layers.map((x) => (x === l ? E.layer(l.name, wave.src.length, usualMode(i)) : x)) });
      shapeBar();
    });
    b.disabled = pristine(l, i);
    b.className = 'wvReset';
    return b;
  }

  function layerRow(wave, l, i) {
    const set = (next) => give({ ...wave, layers: wave.layers.map((x) => (x === l ? next : x)) });
    const move = (by) => {
      const list = wave.layers.slice(), j = i + by;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      chosen = j;
      give({ ...wave, layers: list });
    };
    const mode = make('select', { title: 'Replace the sound where drawn, add to it, take from it, or bend its timing with it (FM)' }, ...E.MODES.map((m) => new Option(m === 'fm' ? 'FM' : m[0].toUpperCase() + m.slice(1), m)));
    mode.value = l.mode;
    mode.onchange = () => set({ ...l, mode: mode.value });
    const level = make('input', { type: 'range', min: 0, max: 100, value: Math.round(l.level * 100), title: `Opacity ${Math.round(l.level * 100)}%` });
    level.onchange = () => set({ ...l, level: level.value / 100 });
    const heard = make('input', { type: 'checkbox', checked: !l.mute, title: 'Heard' });
    heard.onchange = () => set({ ...l, mute: !heard.checked });
    const name = button(l.name, 'Draw on this layer', () => { chosen = i; panel(); render(); }, i === clamp(chosen, 0, wave.layers.length - 1) ? 'on' : '');
    return make('div', { className: 'wvLayer' }, make('div', {}, heard, name, button('↑', 'Move up (applied later)', () => move(1)), button('↓', 'Move down (applied earlier)', () => move(-1)), resetButton(wave, l, i),
      button('✕', 'Delete this layer', () => { chosen = Math.max(0, i - 1); give({ ...wave, layers: wave.layers.filter((x) => x !== l) }); })), make('div', {}, mode, level));
  }

  // The recording itself, always at the bottom: heard or not and how loudly, never drawn on or deleted.
  function originalRow(wave) {
    const own = wave.original || { level: 1, mute: false };
    const set = (change) => {
      const next = { ...own, ...change }, out = { ...wave };
      if (next.level === 1 && !next.mute) delete out.original;
      else out.original = next;
      give(out);
    };
    const heard = make('input', { type: 'checkbox', checked: !own.mute, title: 'Heard' });
    heard.onchange = () => set({ mute: !heard.checked });
    const level = make('input', { type: 'range', min: 0, max: 100, value: Math.round(own.level * 100), title: `Level ${Math.round(own.level * 100)}%` });
    level.onchange = () => set({ level: level.value / 100 });
    const reset = button('↺', 'Reset the recording: heard, at full level', () => set({ level: 1, mute: false }));
    reset.disabled = !wave.original;
    reset.className = 'wvReset';
    return make('div', { className: 'wvLayer' }, make('div', {}, heard, make('span', { textContent: 'Original', title: 'The recording. What is drawn goes on layers above it.' }), reset), make('div', {}, level));
  }

  function panel() {
    const clip = box && find();
    if (!clip) return;
    const wave = waveOf(clip);
    if (arr) arrBar(wave);
    // (Another layer's line is another line: nothing stays picked on it.)
    if (lineEditor && lineLayer !== chosen) showLines();
    else lineEditor?.refresh();
    // The newest on top, as it is applied: from the bottom up, starting at the recording.
    const add = () => {
      const number = 1 + Math.max(0, ...wave.layers.map((l) => Number((/^Layer (\d+)$/.exec(l.name) || [])[1]) || 0));
      chosen = wave.layers.length;
      give({ ...wave, layers: [...wave.layers, E.layer(`Layer ${number}`, wave.src.length, wave.layers.length ? 'add' : 'replace')] });
    };
    el('wvLayers').replaceChildren(make('small', { textContent: 'Layers, applied from the bottom up' }), button('+ Layer', 'A new layer on top, to draw on', add),
      ...wave.layers.map((l, i) => layerRow(wave, l, i)).reverse(), originalRow(wave),
      button('Flatten', 'Make the layers into one', () => { chosen = 0; give(E.flattened(wave, state.sr)); }),
      button('Restore original', 'Reset all: take every layer off and put the recording back as it was', () => { chosen = 0; give({ src: wave.src, layers: [] }); }));
    for (const b of document.querySelectorAll('#wvTools [data-tool]')) b.className = b.dataset.tool === tool ? 'on' : '';
    el('wvSel').textContent = sel ? `On the selection (${((sel[1] - sel[0]) / state.sr).toFixed(3)} s)` : 'Buttons work on the clip';
    el('wvName').textContent = `${clip.name || on.track.name} · ${on.track.name}`;
  }

  function build() {
    const select = (id, title, options, value, onchange) => {
      const s = make('select', { id, title }, ...options);
      s.value = value;
      s.onchange = () => { onchange(s.value); s.blur(); };
      return s;
    };
    const slider = (title, min, max, value, oninput) => {
      const input = make('input', { type: 'range', min, max, value });
      input.oninput = () => oninput(Number(input.value));
      return make('label', { title }, `${title} `, input);
    };
    const notes = [];
    for (let m = 24; m <= 108; m++) notes.push(new Option(`${NOTES[m % 12]}${Math.floor(m / 12) - 1}`, m));
    canvas = make('canvas', {});
    over = make('canvas', { className: 'wvHead' });
    strip = make('canvas', { className: 'wvRegion', title: 'The part the clip plays: drag an end to lengthen or shorten it, the middle to slide the sound under it (Alt: off the grid). What is drawn outside it is heard once the clip reaches it.' });
    mini = make('canvas', { className: 'wvMini', title: 'The whole recording. Press or drag to move along it; drag an edge of the box to zoom. Mouse wheel zooms, Shift+wheel scrolls.' });
    const op = (text, name, title) => button(text, title, () => operate(name));
    box = make('div', { id: 'waveView', hidden: true },
      make('div', { id: 'wvLayers' }),
      make('div', { className: 'wvMain' },
        make('div', { id: 'wvLines', className: 'wvRow' }),
        make('div', { id: 'wvEnv', className: 'wvRow' }),
        make('div', { id: 'wvTools', className: 'wvRow' }, ...TOOLS.map(([id, text, title]) => {
          const b = button(text, title, () => { tool = id; if (pending) { pending = null; endPreview(); draft = null; } picked = null; if (line !== 'draw') { line = 'draw'; showLines(); } shapeBar(); panel(); render(); });
          b.dataset.tool = id;
          return b;
        })),
        make('div', { id: 'wvShape', className: 'wvRow', hidden: true }),
        make('div', { className: 'wvRow' },
          slider('Brush', 1, 120, size, (v) => { size = v; }), slider('Strength', 1, 100, 100, (v) => { strength = v / 100; }),
          make('label', { title: 'Pitch of the painted waves' }, 'Pitch ', select('wvPitch', 'Pitch of the painted waves', notes, note, (v) => { note = Number(v); })),
          make('span', { id: 'wvSel' }),
          op('Reverse', 'reverse'), op('Fade in', 'fadeIn'), op('Fade out', 'fadeOut'), op('Louder', 'louder', '+3 dB'), op('Quieter', 'quieter', '−3 dB'),
          op('Smooth all', 'smooth'), op('Sharpen all', 'sharpen'), op('Revert', 'erase', 'Take this layer’s drawing off the stretch'),
          select('wvFill', 'Wave to fill with', SHAPES.map((s) => new Option(s, s)), fill, (v) => { fill = v; }), op('Fill', 'fill', 'Fill the stretch with this wave'),
          ...[button('−', 'Zoom out (mouse wheel)', () => zoom(2)), button('+', 'Zoom in (mouse wheel)', () => zoom(0.5)), button('Fit', 'The clip', fitClip), button('All', 'The whole recording', () => look(0, total())),
            make('span', { id: 'wvInfo' }), make('b', { id: 'wvName' }), button('Close', 'Back to the devices (Esc)', close)].map((x) => { x.classList.add('wvOnly'); return x; })),
        strip, make('div', { className: 'wvStage' }, canvas, over), mini));
    el('dock').before(box);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('dblclick', twice);
    canvas.addEventListener('contextmenu', (e) => { const hit = shapeAt(e); if (!hit) return; e.preventDefault(); picked = hit; shapeBar(); render(); });
    canvas.addEventListener('pointermove', (e) => { if (pending) pending.move(e); });
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    strip.addEventListener('pointerdown', regionDown);
    strip.addEventListener('wheel', wheel, { passive: false });
    mini.addEventListener('pointerdown', miniDown);
    mini.addEventListener('wheel', wheel, { passive: false });
    mini.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    new ResizeObserver(() => { if (!box.hidden) Frame.ask(render); }).observe(box);
  }

  // ------------------------------------------------------------------- open and shut

  const shown = () => !!box && !box.hidden;

  // `range`: a stretch of song time to start with selected.
  function open(track, clip, range) {
    if (!box) build();
    const same = on && on.clip === clip;
    on = { track, clip, at: clip.at, from: clip.from, len: clip.len };
    if (!same) { chosen = 0; picked = null; }
    const fresh = !same;
    win = null;
    sel = null;
    if (range) {
      const a = clamp(Math.round(range.from) - track.offset - clip.at, 0, clip.len), b = clamp(Math.round(range.to) - track.offset - clip.at, 0, clip.len);
      if (b - a > 1) {
        sel = [clip.from + a, clip.from + b];
        view = [sel[0], sel[1]];
        tool = 'pencil';
      }
    }
    pending = draft = null;
    box.hidden = false;
    el('dockWave').hidden = false;
    inside = true;
    seen = '';
    NotesView.selected(); // hides the devices and the notes
    sliding = null;
    showLines();
    if (fresh && !sel) { const n = clip.src[0].length, len = Math.min(n, clip.len * 1.08), from = clamp(clip.from - clip.len * 0.04, 0, n - len); view = [from, from + len]; }
    panel();
    render();
    window.ClipView?.opened(track, clip, range); // the warp view, its other tab (warpview.js)
  }
  function close() {
    if (arr) return leaveArr();
    if (!shown()) return;
    box.hidden = true;
    el('dockWave').hidden = true;
    pending = draft = null;
    inside = false;
    window.ClipView?.closed();
    NotesView.selected();
    draw();
  }

  // Keeps up with undo, the theme and the playback bar.
  setInterval(() => {
    if (!active() || draft || pending) return;
    // (Undo can leave nothing selected; that is no reason to shut.)
    const clip = (arr || !state.selected || state.selected === on.track) && find();
    if (!clip) return close();
    const key = `${css('--bg', '')}|${clip.at}|${clip.from}|${clip.len}`;
    if (clip !== seen.clip || clip.src !== seen.src || key !== seen.key) {
      if (view[1] > clip.src[0].length || view[0] < 0) view = [0, clip.src[0].length];
      if (sel && sel[1] > clip.src[0].length) sel = null;
      seen = { clip, src: clip.src, key };
      panel();
      shapeBar();
      render();
    } else head();
  }, 120);

  for (const id of ['chainMaster', 'dockDevices', 'chainTrack', 'mapToggle']) el(id).addEventListener('click', close);
  // The clip is found at the first press: selecting a track can move the lanes under the pointer
  // before the second click lands.
  let pressed = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (pressed && e.timeStamp - pressed.time < 600 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < 6)) return;
    const canvas = e.target instanceof Element && e.target.closest('#lanes canvas[data-index]'), track = canvas && state.tracks[Number(canvas.dataset.index)];
    pressed = track && !track.midi ? { track, at: sampleAt(canvas, e) - track.offset, x: e.clientX, y: e.clientY, time: e.timeStamp } : null;
  }, true);
  document.addEventListener('dblclick', (e) => {
    if (!pressed || e.timeStamp - pressed.time > 1000 || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) >= 6) return;
    const { track, at } = pressed, clip = clipsOf(track).find((c) => at >= c.at && at < c.at + c.len);
    pressed = null;
    if (!clip) return;
    clipUi.range = null;
    state.selected = track;
    open(track, clip);
    draw();
  }, true);
  // A press on a track, or on empty room around the tracks, goes back to the devices.
  document.addEventListener('pointerdown', (e) => {
    if (!active() || !(e.target instanceof Element)) return;
    inside = !!e.target.closest('#waveView, #layerStrip, .wvOver');
    if (arr) return; // drawing in the arrangement: the lanes are where the work is (Done or Esc ends it)
    const away = e.target.closest('#lanes, #outputLane, #spectrumLane, #gramLane, #empty, p.help') || ['main', 'editor'].includes(e.target.id);
    if (away && e.button === 0 && e.detail < 2) close();
  }, true);
  // Delete and Esc are the editor's while it is the thing being worked in.
  window.addEventListener('keydown', (e) => {
    if (!active() || typingIn(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === 'escape') {
      if (pending) { pending = null; endPreview(); draft = null; render(); }
      else if (sel) { sel = null; panel(); render(); }
      else close();
    } else if (line !== 'draw') { if (!inside || !lineEditor?.key?.(e)) return; }
    else if ((key === 'delete' || key === 'backspace') && inside) { if (!deletePicked()) operate('erase'); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  // The clip that a stretch of a lane falls on, for "Edit waveform".
  function openRange(range) {
    const track = range.track, a = range.from - track.offset, b = range.to - track.offset;
    const clip = clipsOf(track).find((c) => c.at < b && c.at + c.len > a);
    if (!clip) return status('There is no clip in the selection.');
    clipUi.range = null;
    state.selected = track;
    open(track, clip, range);
    draw();
  }

  return { open, openRange, close, shown, arrange, attach, painted };
})();
