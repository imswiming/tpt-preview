// Vise's screen: programs, the curve (drag it to set the threshold), how a burst is squeezed, and the
// settings in groups. Shares app.js's and tracks.js's state; the sound is in vise.js.
// Settings are never changed in place: the player notices a change by being handed new ones.
'use strict';

const ViseUI = (() => {
  const V = Vise;
  let panel = null, fx = null, curveCanvas = null, burstCanvas = null, waiting = null;

  document.head.append(Object.assign(document.createElement('style'), { textContent: `
    #visePanel { position: fixed; inset: 0; z-index: 60; background: #16181d; overflow: auto; padding: 8px 12px; font-size: 12px; color: #cfd6e2; }
    #visePanel[hidden] { display: none; }
    #visePanel header { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; margin: 0 0 8px; padding: 0; background: none; border: 0; }
    #visePanel header strong { letter-spacing: 3px; color: #ffd23c; margin-right: 10px; }
    #visePanel .grow { flex: 1; }
    #visePanel label { display: flex; align-items: center; gap: 4px; margin: 0; }
    #visePanel button.on { background: #1f5d8f; border-color: #4db4ff; color: #fff; }
    .viseGraphs { display: flex; flex-wrap: wrap; gap: 8px; }
    .viseGraphs canvas { height: 220px; background: #07080a; border-radius: 6px; display: block; }
    .viseGraphs canvas.viseCurve { width: 220px; touch-action: none; cursor: ns-resize; }
    .viseGraphs canvas.viseBurst { flex: 1; min-width: 260px; }
    .viseGroups { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; align-items: flex-start; }
    .viseGroup { background: #23272f; border-radius: 6px; padding: 6px 8px; display: flex; flex-direction: column; gap: 5px; min-width: 170px; }
    .viseGroup b { color: #ffd23c; }
    #visePanel .viseGroup label { justify-content: space-between; }
    .viseBand { border-top: 1px solid #454c58; padding-top: 5px; display: flex; flex-direction: column; gap: 4px; }
  ` }));

  const copy = (p) => ({ ...p, eq: (p.eq || []).map((b) => ({ ...b })) });
  function changed() {
    if (waiting) return;
    waiting = setTimeout(() => { waiting = null; audioChanged(); }, 60);
  }
  function set(change, redraw) {
    const next = copy(fx.params);
    change(next);
    fx.params = next;
    changed();
    if (redraw) show();
    else paint();
  }

  const button = (text, onclick, title = '', on = false) => make('button', { textContent: text, title, className: on ? 'on' : '', onclick });
  function choose(label, options, value, pick, title = '') {
    const s = make('select', {});
    options.forEach((o, i) => s.add(Array.isArray(o) ? new Option(o[1], o[0]) : new Option(o, i)));
    s.value = value;
    s.onchange = () => pick(Number.isNaN(Number(s.value)) ? s.value : Number(s.value));
    return make('label', { title }, label, s);
  }
  // A slider (shown by knobs.js as a knob). `log` ones are turned on a logarithmic scale.
  function slider(label, value, min, max, step, text, move, { log, title = '', key, name = label, home } = {}) {
    const to = (v) => (log ? Math.log(v / min) / Math.log(max / min) : v);
    const from = (x) => (log ? min * (max / min) ** x : x);
    const input = make('input', log ? { type: 'range', min: 0, max: 1, step: 0.001 } : { type: 'range', min, max, step });
    input.value = to(value);
    if (home !== undefined) input.knobDefault = to(home);
    const out = make('output', { textContent: text(value) });
    input.oninput = () => { const v = from(Number(input.value)); out.textContent = text(v); move(v); };
    const row = make('label', { title }, label, input, out);
    row.autoShow = (v) => { input.value = to(v); out.textContent = text(v); };
    if (key && typeof autoTarget === 'function') autoTarget(row, fx, { key, label: name, min, max, step, log: !!log && min > 0 });
    return row;
  }
  const dB = (v) => `${v.toFixed(1)} dB`;
  const ms = (v) => `${v < 1 ? v.toFixed(3) : v < 100 ? v.toFixed(1) : v.toFixed(0)} ms`;
  const percent = (v) => `${Math.round(v * 100)}%`;
  const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(0)} Hz`);
  // A setting turned by a slider.
  const knob = (label, key, min, max, step, text, more) => slider(label, fx.params[key], min, max, step, text, (v) => set((p) => { p[key] = v; }), { home: V.fresh()[key], ...more, key });
  const pick = (label, key, options, title) => choose(label, options, fx.params[key], (v) => set((p) => { p[key] = v; }, true), title);
  const toggle = (label, key, title) => button(label, () => set((p) => { p[key] = p[key] ? 0 : 1; }, true), title, !!fx.params[key]);

  // ------------------------------------------------------------------ programs
  const KEEP = 'vise-programs';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEEP)) || {}; } catch (e) { return {}; } };
  const write = (all) => { try { localStorage.setItem(KEEP, JSON.stringify(all)); return true; } catch (e) { return false; } };
  function setProgram(made, name) {
    fx.params = copy({ ...V.fresh(), ...made, name, bpm: grid().bpm });
    changed();
    show();
  }
  function choosePreset(name) {
    const mine = read()[name];
    if (mine) setProgram(mine, name);
    else if (V.PRESETS[name]) setProgram(V.PRESETS[name], name);
  }
  function presetBar() {
    const p = fx.params, mine = read(), factory = Object.keys(V.PRESETS), all = [...factory, ...Object.keys(mine)];
    const list = make('select', { title: 'Programs' });
    list.append(make('optgroup', { label: 'Built in' }, ...factory.map((n) => new Option(n, n))));
    if (Object.keys(mine).length) list.append(make('optgroup', { label: 'Yours' }, ...Object.keys(mine).map((n) => new Option(n, n))));
    list.value = p.name;
    list.onchange = () => choosePreset(list.value);
    const step = (by) => choosePreset(all[(all.indexOf(fx.params.name) + by + all.length) % all.length]);
    return [button('‹', () => step(-1)), list, button('›', () => step(1)),
      button('Save', () => {
        const name = prompt('Save this program as', V.PRESETS[p.name] ? `${p.name} (mine)` : p.name);
        if (!name) return;
        set((q) => { q.name = name; });
        status(write({ ...read(), [name]: fx.params }) ? `Saved ${name}.` : 'The browser would not save it.');
        show();
      }),
      mine[p.name] ? button('Delete', () => { if (!confirm(`Delete your program ${p.name}?`)) return; const kept = read(); delete kept[p.name]; write(kept); show(); }) : ''];
  }

  // ------------------------------------------------------------------ the pictures
  const SPAN = 60; // the curve shows -60 to 0 dB
  function paintCurve() {
    const c = curveCanvas, w = (c.width = c.clientWidth), h = (c.height = c.clientHeight), g = c.getContext('2d');
    if (!w) return;
    const p = fx.params, style = V.styleOf(p), x = (v) => ((v + SPAN) / SPAN) * w, y = (v) => h - ((v + SPAN) / SPAN) * h;
    g.strokeStyle = '#2b3039';
    for (let v = -48; v < 0; v += 12) { g.beginPath(); g.moveTo(x(v), 0); g.lineTo(x(v), h); g.moveTo(0, y(v)); g.lineTo(w, y(v)); g.stroke(); }
    g.beginPath(); g.moveTo(x(-SPAN), y(-SPAN)); g.lineTo(x(0), y(0)); g.stroke();
    g.strokeStyle = '#ffd23c';
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i <= w; i++) {
      const level = (i / w) * SPAN - SPAN, out = level - V.curve(p, style, level);
      if (i) g.lineTo(i, y(out)); else g.moveTo(i, y(out));
    }
    g.stroke();
    g.lineWidth = 1;
    g.strokeStyle = '#ffd23c55';
    g.beginPath(); g.moveTo(x(p.thresholdDb), 0); g.lineTo(x(p.thresholdDb), h); g.stroke();
    g.fillStyle = '#cfd6e2';
    g.fillText(`Threshold ${dB(p.thresholdDb)}`, 6, 14);
  }
  // A tone that is quiet, then loud, then quiet, put through the current settings: the gain over time.
  function paintBurst() {
    const c = burstCanvas, w = (c.width = c.clientWidth), h = (c.height = c.clientHeight), g = c.getContext('2d');
    if (!w) return;
    const sr = 12000, n = sr, x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (i > sr * 0.15 && i < sr * 0.5 ? 0.7 : 0.03) * Math.sin((2 * Math.PI * 1000 * i) / sr);
    const out = V.apply([x, x], sr, { ...fx.params, audition: 0, source: 0, oversample: 0, character: 0, eq: [] })[0];
    const peaks = (s, i) => { let m = 1e-6; for (let k = Math.floor((i * n) / w); k < Math.floor(((i + 1) * n) / w) + 24 && k < n; k++) m = Math.max(m, Math.abs(s[k])); return 20 * Math.log10(m); };
    const line = (colour, value) => {
      g.strokeStyle = colour;
      g.beginPath();
      for (let i = 0; i < w; i++) { const v = value(i); if (i) g.lineTo(i, v); else g.moveTo(i, v); }
      g.stroke();
    };
    const y = (v) => (-v / SPAN) * (h - 20) + 16;
    line('#5a6270', (i) => y(peaks(x, i)));
    line('#4cc2ff', (i) => y(peaks(out, i)));
    line('#e8607a', (i) => h / 2 - (peaks(out, i) - peaks(x, i)) * (h / 48));
    g.fillStyle = '#cfd6e2';
    g.fillText('A test burst: grey in, blue out, red the change of gain (mid-height is none)', 6, 12);
  }
  function paint() {
    if (!panel || panel.hidden) return;
    paintCurve();
    paintBurst();
  }

  // ------------------------------------------------------------------ the groups
  const group = (name, ...kids) => make('div', { className: 'viseGroup' }, make('b', { textContent: name }), ...kids);
  function bandBox(b, i) {
    const change = (more, redraw) => set((p) => Object.assign(p.eq[i], more), redraw);
    const cut = b.type === 'Low cut' || b.type === 'High cut';
    return make('div', { className: 'viseBand' },
      choose('Shape', V.EQ_TYPES.map((t) => [t, t]), b.type, (v) => change({ type: v }, true)),
      slider('Freq', b.hz, 20, 20000, 1, hz, (v) => change({ hz: v }), { home: V.band().hz, log: true, key: `eq.${i}.hz`, name: `Band ${i + 1} Freq` }),
      cut ? choose('Slope', V.SLOPES.map((s) => [s, `${s} dB/oct`]), b.slope, (v) => change({ slope: v }))
        : slider('Gain', b.gainDb, -24, 24, 0.5, dB, (v) => change({ gainDb: v }), { home: V.band().gainDb, key: `eq.${i}.gainDb`, name: `Band ${i + 1} Gain` }),
      cut || b.type === 'Tilt' ? '' : slider('Q', b.q, 0.1, 30, 0.01, (v) => v.toFixed(2), (v) => change({ q: v }), { home: V.band().q, log: true, key: `eq.${i}.q`, name: `Band ${i + 1} Q` }),
      choose('On', V.PLACES.map((t) => [t, t]), b.place, (v) => change({ place: v })),
      button('Remove', () => set((p) => p.eq.splice(i, 1), true)));
  }
  function groups() {
    const p = fx.params;
    return make('div', { className: 'viseGroups' },
      group('Squeeze',
        pick('Style', 'style', V.STYLES.map((s) => s.name)),
        knob('Threshold', 'thresholdDb', -60, 0, 0.1, dB),
        toggle('Threshold follows the level', 'autoThreshold'),
        slider('Ratio', Math.min(p.ratio, V.INF_RATIO), 1, V.INF_RATIO, 0.1, (v) => (v >= V.INF_RATIO ? 'infinity' : `${v.toFixed(v < 10 ? 2 : 1)}:1`), (v) => set((q) => { q.ratio = v >= V.INF_RATIO * 0.99 ? V.INF_RATIO : v; }), { log: true, key: 'ratio', home: V.fresh().ratio }),
        knob('Knee', 'kneeDb', 0, 72, 0.5, dB),
        knob('Range', 'rangeDb', 0, 60, 0.5, dB, { title: 'The most the gain may change' })),
      group('Timing',
        knob('Attack', 'attackMs', 0.005, 250, 0.005, ms, { log: true }),
        knob('Release', 'releaseMs', 1, 2500, 1, ms, { log: true }),
        toggle('Release follows the material', 'autoRelease'),
        knob('Hold', 'holdMs', 0, 500, 1, ms),
        knob('Look ahead', 'lookaheadMs', 0, 20, 0.1, ms)),
      group('Levels',
        knob('In', 'inDb', -36, 36, 0.1, dB),
        knob('In balance', 'inPan', -1, 1, 0.01, percent),
        knob('Wet', 'wetDb', -36, 36, 0.1, dB),
        toggle('Auto make-up', 'autoGain'),
        knob('Dry', 'dryDb', -60, 36, 0.1, (v) => (v <= -60 ? 'off' : dB(v))),
        knob('Mix', 'mix', 0, 2, 0.01, percent),
        knob('Out', 'outDb', -36, 36, 0.1, dB),
        knob('Out balance', 'outPan', -1, 1, 0.01, percent)),
      group('Stereo and colour',
        knob('Link', 'link', 0, 2, 0.01, percent, { title: 'Past 100% it moves towards mid or side only' }),
        pick('Past 100%', 'linkMode', V.LINK_MODES),
        pick('Colour', 'character', V.CHARACTERS),
        knob('Drive', 'driveDb', -12, 36, 0.5, dB),
        pick('Colour is', 'routing', ['Before', 'After']),
        pick('Oversampling', 'oversample', ['Off', '2x', '4x'])),
      group('Trigger',
        pick('Listens to', 'source', [[0, V.SOURCES[0]], [2, V.SOURCES[2]]], 'An external side chain needs another track wired in, which the app does not offer yet'),
        p.source === 2 ? knob('Every (beats)', 'beats', 0.125, 4, 0.125, (v) => `${v}`) : '',
        p.source === 2 ? knob('Speed', 'offset', 0.5, 2, 0.01, percent) : '',
        p.source === 2 ? knob('Length', 'length', 0.01, 1, 0.01, percent) : '',
        knob('Trigger level', 'scDb', -36, 36, 0.5, dB),
        toggle('Hear the trigger', 'audition'),
        ...(p.eq || []).map(bandBox),
        (p.eq || []).length < 6 ? button('Add a trigger filter', () => set((q) => { q.eq.push(V.band()); }, true)) : ''));
  }

  // ------------------------------------------------------------------ the screen
  function show() {
    if (!panel || panel.hidden) return;
    const at = panel.scrollTop;
    if (!curveCanvas) {
      curveCanvas = make('canvas', { className: 'viseCurve', title: 'Level in (across) to level out (up). Drag to set the threshold.' });
      burstCanvas = make('canvas', { className: 'viseBurst' });
      let drag = null;
      curveCanvas.onpointerdown = (e) => { drag = { y: e.clientY, from: fx.params.thresholdDb }; curveCanvas.setPointerCapture(e.pointerId); };
      curveCanvas.onpointermove = (e) => { if (drag) set((p) => { p.thresholdDb = Math.max(-60, Math.min(0, Math.round((drag.from + (drag.y - e.clientY) * (SPAN / curveCanvas.clientHeight)) * 10) / 10)); }); };
      curveCanvas.onpointerup = curveCanvas.onpointercancel = () => { if (drag) { drag = null; show(); } };
    }
    panel.replaceChildren(
      make('header', {}, make('strong', { textContent: 'VISE' }), ...presetBar(), make('span', { className: 'grow' }),
        make('button', { textContent: '▶ / ■', title: 'Play or stop (Space)', onclick: () => (source ? stop() : play()) }),
        button('Close', close)),
      make('div', { className: 'viseGraphs' }, curveCanvas, burstCanvas),
      groups());
    panel.scrollTop = at;
    paint();
  }
  function close() { panel.hidden = true; showChain(); }
  function open(effect) {
    fx = effect;
    if (!panel) {
      panel = make('div', { id: 'visePanel', hidden: true });
      document.body.append(panel);
      window.addEventListener('keydown', (e) => {
        if (!FloatWin.keys(panel) || panel.hidden || (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range')) return;
        if (e.key === 'Escape') close();
        else if (e.key === ' ') { if (source) stop(); else play(); }
        else return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
    }
    panel.hidden = false;
    show();
  }
  // The effect's box in the chain.
  function controls(body, effect) {
    body.prepend(make('button', { textContent: 'Open Vise', onclick: () => open(effect) }),
      make('small', { textContent: `${effect.params.name}: ${V.STYLES[effect.params.style].name}` }));
  }

  if (typeof document !== 'undefined' && $('addVise')) {
    $('addVise').onclick = () => {
      const t = state.selected || state.masterTrack;
      if (!state.tracks.length) return status('Load a sound or add a track first: Vise works on what a track plays.');
      let effect = t.fx.find((f) => f.type === 'vise');
      if (!effect) {
        effect = newEffect('vise');
        effect.params = { ...effect.params, bpm: grid().bpm };
        t.fx.push(effect);
        chainChanged();
      }
      open(effect);
    };
  }

  return { current: () => (panel && !panel.hidden ? fx : null), open, controls };
})();
