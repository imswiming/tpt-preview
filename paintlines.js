// Lines over the paint synth's waveform: volume, pitch and so on over the canvas's time, and the
// drawn lines, all edited as arrangement automation is (pitchui.js's editor, DSP.curves). paintwave.js
// owns the waveform and passes in what is shared; what the lines do to the sound is in paint.js.
'use strict';

const PaintLines = (host) => {
  const { make } = host;
  const E = WaveEdit;
  const LINES = {
    volume: { name: 'Volume', colour: '#ffb454', target: { name: 'Volume', unit: 'dB', reach: 24, most: 60, depth: 6 } },
    pitch: { name: 'Pitch', colour: '#7ee081', target: { name: 'Pitch', unit: 'st', reach: 24, most: 96, depth: 7, swing: 48 } },
    pan: { name: 'Pan', off: 'The paint synth’s sound is mono: pan its track instead' },
    cutoff: { name: 'Filter cutoff', colour: '#ff7b9c', target: { name: 'Filter cutoff', unit: 'oct', reach: 8, most: 12, depth: 1 } },
    res: { name: 'Resonance', colour: '#f2e266', target: { name: 'Resonance', unit: 'oct', reach: 4, most: 5, depth: 1 } },
    noise: { name: 'Noise', colour: '#aab4c4', target: { name: 'Noise', unit: '', min: 0, most: 1, reach: 1, depth: 0.25, swing: 0.5, step: 0.01, show: (v) => `${Math.round(v * 100)}%` } },
  };
  const DRAWN = { name: 'Drawn lines', colour: '#7fd4ff', target: { name: 'Line', unit: '', min: -1, most: 1, reach: 1, depth: 0.25, swing: 1, step: 0.001, show: (v) => `${Math.round(v * 100)}%` } };

  // Which line is up ('off': drawing the samples), whose (the whole sound's or the waveform layer's)
  // and, of the drawn lines, which one.
  let kind = 'off', whose = 'all', which = 0;
  let editor = null, canvas = null, touched = false, heard = 0;
  const row = make('div', { className: 'waveRow waveLines' }), env = make('div', { className: 'waveEnv' });
  const picks = new Map(), ranges = new Map(); // by line: what is picked on it
  let clip = null; // a piece of a line copied: { list, reach }

  const total = () => (host.samples() * 1000) / host.rate();
  const drawnKind = () => kind === 'drawn';
  const what = () => (drawnKind() ? DRAWN : LINES[kind]);
  const onLayer = () => drawnKind() || whose === 'layer';
  const holder = () => (onLayer() ? host.layer() : host.spec());
  const shapes = () => host.layer()?.shapes || [];
  const key = () => `${kind}|${onLayer() ? host.spec().waves?.indexOf(host.layer()) : 'all'}|${drawnKind() ? 'drawn' : ''}`;
  const mine = () => { const k = key(); if (!picks.has(k)) picks.set(k, { nodes: new Set(), segs: new Set() }); return picks.get(k); };
  const rest = () => E.LINE_REST[kind];
  const read = () => {
    if (drawnKind()) return shapes()[which]?.pts || [[0, 0, 0], [total(), 0, 0]];
    return holder()?.env?.[kind] || [[0, rest(), 0], [total(), rest(), 0]];
  };
  // One change to the painting: its undo step is made at the first of a run of them.
  function put(points) {
    if (!touched) { host.remember(); touched = true; }
    if (drawnKind()) {
      const list = shapes().slice();
      if (points && points.length > 1) list[which] = { pts: points }; else list.splice(which, 1);
      host.setLayer({ ...host.layer(), shapes: list.length ? list : undefined });
    } else {
      const h = holder(), made = { ...h?.env };
      if (points) made[kind] = points; else delete made[kind];
      const next = Object.keys(made).length ? made : undefined;
      if (onLayer()) host.setLayer({ ...host.layer(), env: next });
      else host.set({ ...host.spec(), env: next });
    }
    host.redraw();
    if (performance.now() - heard > 250) { heard = performance.now(); host.hear(); }
  }
  function done() {
    if (!touched) return;
    touched = false;
    host.commit();
  }

  // ---- a stretch of time picked, or lines and points: copy, paste, repeat, clear, move
  const range = () => ranges.get(key()) || null;
  const selection = { get: range, set: (span) => (span ? ranges.set(key(), span) : ranges.delete(key())) };
  const letGo = () => { const m = mine(); m.nodes.clear(); m.segs.clear(); };
  function spans() {
    const points = read(), m = mine(), end = (i) => points[i + 1]?.[0] ?? total();
    let list = range() ? [range()] : [...m.segs].filter((i) => points[i]).map((i) => [points[i][0], end(i)]);
    if (!list.length && m.nodes.size > 1) { const ts = [...m.nodes].filter((i) => points[i]).map((i) => points[i][0]); list = [[Math.min(...ts), Math.max(...ts)]]; }
    list = list.filter(([a, b]) => b - a >= 0.5).sort((a, b) => a[0] - b[0]);
    if (!list.length) status('Pick a line first: click it (Shift adds), or drag a stretch from empty room.');
    return list;
  }
  const whole = () => { const s = spans(); return s.length ? [s[0][0], s[s.length - 1][1]] : null; };
  const taken = (a, b) => ({ list: DSP.curves.take(read(), a, b), reach: what().target.reach });
  function laid(piece, a) {
    // (Pasted onto another kind of line, a value keeps its place between that line's ends.)
    const by = what().target.reach / piece.reach, long = piece.list[piece.list.length - 1][0];
    const list = piece.list.map((p) => [p[0], p[1] * by, p[2] || 0, ...(p[3] ? [{ ...p[3], depth: p[3].depth * by }] : [])]);
    const points = DSP.curves.lay(read(), a, list).filter((p) => p[0] <= total() + 0.01);
    put(points);
    letGo();
    selection.set([a, Math.min(total(), a + long)]);
    changed();
  }
  const changed = () => { done(); editor?.refresh(); };
  const copy = () => { const s = whole(); if (!s) return false; clip = taken(...s); status('Line copied.'); return true; };
  const paste = () => { if (!clip) return false; laid(clip, range()?.[0] ?? spans()[0]?.[0] ?? 0); return true; };
  const repeat = () => { const s = whole(); if (!s) return false; laid(taken(...s), s[1]); return true; };
  const clear = () => { const r = range(); if (!r) return; put(DSP.curves.flat(read(), ...r)); letGo(); changed(); };
  function keys(e) {
    if (!editor) return false;
    const ctrl = e.ctrlKey || e.metaKey, letter = (e.key || '').toLowerCase(), m = mine(), any = range() || m.segs.size || m.nodes.size > 1;
    if (ctrl) {
      if (letter === 'v') return paste();
      if (!any) return false;
      if (letter === 'c') return copy();
      if (letter === 'x') { if (copy() && range()) clear(); return true; }
      if (letter === 'd') return repeat();
      return false;
    }
    if (range() && (letter === 'delete' || letter === 'backspace')) { clear(); return true; }
    if (range() && letter === 'escape') { selection.set(null); editor.repaint(); return true; }
    if (!/^(delete|backspace|arrow)/.test(letter) || !editor.key(e)) return false;
    changed();
    return true;
  }
  // The stretch picked, dragged: it moves (Ctrl: a copy does). `click` when it was not dragged.
  function piece(down, [a, b], click) {
    const box = canvas.getBoundingClientRect(), points = read(), held = taken(a, b), long = b - a, [va, vb] = host.view();
    const msAt = (e) => (va + ((e.clientX - box.left) / (box.width || 1)) * (vb - va)) * total();
    const grab = msAt(down) - a;
    let moved = false;
    const move = (e) => {
      if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
      moved = true;
      const to = Math.max(0, Math.min(total() - long, msAt(e) - grab));
      put(DSP.curves.lay(down.ctrlKey || down.metaKey ? points : DSP.curves.flat(points, a, b), to, held.list));
      selection.set([to, to + long]);
      letGo();
      editor.repaint();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!moved) return click();
      changed();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // ---- the screen
  const button = (text, title, onclick, on, off) => make('button', { textContent: text, title, onclick, className: on ? 'on' : '', disabled: !!off });
  // The drawn line under a press becomes the one worked on.
  function nearest(e) {
    const r = canvas.getBoundingClientRect(), [va, vb] = host.view();
    const ms = (va + ((e.clientX - r.left) / r.width) * (vb - va)) * total(), v = 1 - (2 * (e.clientY - r.top - 6)) / (r.height - 12);
    let best = -1, far = Infinity;
    shapes().forEach((s, i) => {
      const end = s.pts[s.pts.length - 1][0];
      if (ms < s.pts[0][0] || ms > end) return;
      const d = Math.abs(DSP.curves.at(s.pts, ms, grid().bpm, end) - v) * (r.height / 2);
      if (d < far) { far = d; best = i; }
    });
    return far < 14 ? best : -1;
  }
  function show() {
    const pick = (id) => { kind = id; which = Math.max(0, shapes().length - 1); show(); host.redraw(); };
    const scope = make('select', { title: 'Whose line: one over the whole sound, painted and drawn, or one over what is drawn on the waveform layer picked' },
      new Option('of the whole sound', 'all'), new Option('of this waveform layer', 'layer'));
    scope.value = whose;
    scope.onchange = () => { whose = scope.value; show(); host.redraw(); };
    row.replaceChildren(make('strong', { textContent: 'Lines' }),
      button('Samples', 'Draw the samples themselves', () => pick('off'), kind === 'off'),
      button(DRAWN.name, 'The lines made with the Line tool', () => pick('drawn'), drawnKind()),
      ...Object.entries(LINES).map(([id, x]) => button(x.name, x.off || `${x.name} over time`, () => pick(id), kind === id, x.off)),
      ...(kind === 'off' || drawnKind() ? [] : [scope]));
    canvas?.remove();
    canvas = editor = null;
    env.replaceChildren();
    if (kind === 'off') return;
    if (drawnKind()) {
      if (!shapes().length) return void env.replaceChildren(make('small', { textContent: 'No lines on this layer yet: pick Samples, then the Line tool, and drag on the waveform.' }));
      which = Math.min(which, shapes().length - 1);
    } else if (onLayer() && !host.layer()) return void env.replaceChildren(make('small', { textContent: 'Draw on the waveform to make a layer first.' }));
    const line = what();
    canvas = make('canvas', { className: 'waveOver paintLine', title: 'Double-click: add or remove a point. Click a line or point to pick it (Shift adds), drag to move it. Drag from empty room to pick a stretch of time: drag inside it to move it (Ctrl: copy); Ctrl+D repeats it, Ctrl+C/V copy and paste, Delete flattens it. Alt-drag a line to bend it; right-click it for an LFO.' });
    // (Before the editor's own press, which then works on it: the drawn line under the pointer.)
    if (drawnKind()) canvas.addEventListener('pointerdown', (e) => {
      const i = nearest(e);
      if (i >= 0 && i !== which) { which = i; letGo(); selection.set(null); host.redraw(); }
    });
    editor = PitchUI.editor({
      key: `paint-${kind}`, get: read, set: put, done, target: line.target, canvas, title: line.name.toUpperCase(), bare: true,
      bpm: () => grid().bpm, end: total, pin: !drawnKind(), free: drawnKind(), rest: drawnKind() ? undefined : rest(),
      selection, picks: mine(), piece, rangeFill: 'rgba(255, 190, 70, .22)',
      view: () => { const [va, vb] = host.view(); return { from: va * total(), span: (vb - va) * total() }; },
      color: () => ({ line: line.colour }),
      reset: () => { put(null); selection.set(null); letGo(); done(); show(); },
      resetTitle: 'Take this line away',
      extra: [
        button('LFO', 'Make the picked lines (or the stretch picked) an LFO', () => {
          const chosen = spans();
          if (!chosen.length) return;
          for (const [a, b] of chosen.slice().reverse()) put(DSP.curves.lfoOver(read(), a, b, { depth: line.target.depth, shape: 0, rate: 30, beats: 0 }));
          letGo();
          read().forEach((p, i) => { if (chosen.some(([a, b]) => p[0] >= a - 1 && p[0] < b - 1)) mine().segs.add(i); });
          changed();
        }),
        button('Copy', 'Copy the picked stretch (Ctrl+C)', copy), button('Paste', 'Paste at the picked stretch, or at the start (Ctrl+V)', paste),
        button('Repeat', 'Repeat the picked stretch right after itself (Ctrl+D)', repeat),
      ],
    });
    env.replaceChildren(editor);
    canvas.addEventListener('wheel', (e) => { if (e.ctrlKey && line.target.min === undefined) return; e.preventDefault(); e.stopPropagation(); host.wheel(e); }, { passive: false });
    canvas.addEventListener('pointerdown', (e) => { if (e.button === 1) host.pan(e); });
    host.stage().after(canvas);
    requestAnimationFrame(() => editor?.repaint());
  }
  // The other lines, faintly, over the waveform.
  function faint(g, w, h) {
    const [va, vb] = host.view(), long = total(), layer = host.layer();
    const trace = (points, colour, t) => {
      g.strokeStyle = colour;
      g.globalAlpha = 0.5;
      g.lineWidth = 1;
      g.beginPath();
      let on = false;
      for (let x = 0; x <= w; x += 2) {
        const ms = (va + (x / w) * (vb - va)) * long;
        if (ms < points[0][0] || ms > points[points.length - 1][0]) { on = false; continue; }
        const v = DSP.curves.at(points, ms, grid().bpm, points[points.length - 1][0]);
        g[on ? 'lineTo' : 'moveTo'](x, t.min === 0 ? h - 6 - Math.max(0, Math.min(1, v / t.most)) * (h - 12) : h / 2 - Math.max(-1, Math.min(1, v / t.reach)) * (h / 2 - 6));
        on = true;
      }
      g.stroke();
      g.globalAlpha = 1;
    };
    for (const [id, x] of Object.entries(LINES)) {
      if (x.off) continue;
      for (const [from, own] of [[host.spec(), whose === 'all'], [layer, whose === 'layer']]) if (from?.env?.[id] && !(kind === id && own)) trace(from.env[id], x.colour, x.target);
    }
    for (const [i, s] of (layer?.shapes || []).entries()) if (!(drawnKind() && i === which)) trace(s.pts, DRAWN.colour, DRAWN.target);
  }

  const leave = () => { kind = 'off'; whose = 'all'; which = 0; picks.clear(); ranges.clear(); };
  return { row, env, show, faint, key: keys, repaint: () => editor?.repaint(), leave };
};
