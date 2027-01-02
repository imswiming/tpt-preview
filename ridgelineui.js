// Ridgeline's screen. A skyline across the top shows what came in, what goes out under the ceiling
// and how much was taken off; below it the styles, and three groups that follow the sound:
// how hard it is pushed, how it is held, and how it leaves. No sound code: that is ridgeline.js.
'use strict';

const RidgelineUI = (() => {
  const R = Ridgeline;
  document.head.append(Object.assign(document.createElement('style'), { textContent: `
    .ridge { display: flex; flex-direction: column; gap: 8px; min-width: 520px; padding: 10px; border-radius: var(--radius); background: #1d2421; color: #dfe6da; }
    .ridge canvas { width: 100%; height: 90px; background: #141917; border-bottom: 2px solid #8fbf7a; }
    .ridge canvas.wave { height: 220px; border: 0; cursor: ns-resize; }
    .ridge .styles { display: flex; flex-wrap: wrap; gap: 4px; }
    .ridge .styles button { border: 1px solid #4a5a50; background: none; color: inherit; padding: 2px 10px; border-radius: var(--radius-s); cursor: pointer; }
    .ridge .styles button[aria-pressed="true"] { background: #8fbf7a; color: #141917; }
    .ridge .about { font-style: italic; opacity: .7; }
    .ridge .groups { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
    .ridge fieldset { border: 0; border-top: 1px solid #4a5a50; margin: 0; padding: 4px 0; display: flex; flex-direction: column; gap: 4px; }
    .ridge legend { padding: 0 6px 0 0; text-transform: uppercase; letter-spacing: .1em; font-size: 11px; color: #8fbf7a; }
    .ridge label { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  ` }));

  // [setting, name, unit, step, shown per unit held]
  const GROUPS = [
    ['Push', [['gain', 'Gain', 'dB', 0.1], ['ceiling', 'Ceiling', 'dB', 0.1], ['unity', 'Match the input level'], ['dcFilter', 'Remove DC']]],
    ['Hold', [['lookahead', 'Look ahead', 'ms', 0.05], ['attack', 'Attack', 'ms', 1], ['release', 'Release', 'ms', 5],
      ['linkTransient', 'Link peaks', '%', 1, 100], ['linkRelease', 'Link swells', '%', 1, 100]]],
    ['Leave', [['truePeak', 'Hold between samples'], ['oversampling', 'Oversampling', R.FACTORS, (v) => (v === 1 ? 'Off' : `${v} times`)],
      ['dither', 'Dither', R.DITHER, (v) => (v ? `${v} bit` : 'Off')], ['shaping', 'Shape the dither'], ['delta', 'Hear what is taken off']]],
  ];

  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };

  // Puts the screen in `host`. `params` is changed in place; `changed(params)` is told of each change.
  // Returns { show(inDb, outDb, reductionDb) } to move the skyline along.
  function create(host, params, changed = () => {}) {
    Object.assign(params, { ...R.fresh(), ...params });
    const set = (key, value) => { params[key] = value; changed(params); };
    const canvas = el('canvas', { width: 600, height: 90, title: 'Pale: going in. Green: going out. Amber, from the top: taken off.' });
    const about = el('span', { className: 'about' });
    const buttons = Object.entries(R.STYLES).map(([id, style]) => el('button', {
      type: 'button', textContent: style.name, title: style.about,
      onclick: () => { set('style', id); mark(); },
    }));
    function mark() {
      Object.keys(R.STYLES).forEach((id, i) => buttons[i].setAttribute('aria-pressed', String(id === params.style)));
      about.textContent = (R.STYLES[params.style] || R.STYLES.clear).about;
    }

    const control = ([key, name, kind, step, scale = 1]) => {
      let input, shown = '';
      if (Array.isArray(kind)) { // a list of choices; `step` names them
        input = el('select', {}, ...kind.map((v) => el('option', { value: String(v), textContent: step(v) })));
        input.value = String(params[key]);
        input.onchange = () => set(key, Number(input.value));
      } else if (!kind) {
        input = el('input', { type: 'checkbox', checked: !!params[key] });
        input.onchange = () => set(key, input.checked);
      } else {
        const [lo, hi] = R.RANGES[key];
        input = el('input', { type: 'range', min: lo * scale, max: hi * scale, step, value: params[key] * scale, title: `${name} (${kind})` });
        input.knobDefault = R.fresh()[key] * scale;
        shown = el('output', { textContent: `${input.value} ${kind}` });
        input.oninput = () => { shown.textContent = `${input.value} ${kind}`; set(key, Number(input.value) / scale); };
        input.dataset.autoKey = key;
        input.dataset.autoName = name;
      }
      return el('label', {}, el('span', { textContent: name }), input, shown);
    };

    const root = el('div', { className: 'ridge' }, canvas,
      el('div', { className: 'styles' }, ...buttons), about,
      el('div', { className: 'groups' }, ...GROUPS.map(([title, list]) => el('fieldset', {}, el('legend', { textContent: title }), ...list.map(control)))));
    host.append(root);
    mark();

    const history = [];
    function show(inDb, outDb, reductionDb) {
      history.push([inDb, outDb, reductionDb]);
      if (history.length > canvas.width / 2) history.shift();
      const g = canvas.getContext('2d'), { width, height } = canvas;
      const tall = (v) => Math.max(0, Math.min(1, (v + 36) / 36)) * height;
      g.clearRect(0, 0, width, height);
      history.forEach(([i, o, r], n) => {
        const x = width - (history.length - n) * 2;
        g.fillStyle = '#4a5a50';
        g.fillRect(x, height - tall(i), 2, tall(i));
        g.fillStyle = '#8fbf7a';
        g.fillRect(x, height - tall(o), 2, tall(o));
        g.fillStyle = '#e2a33c';
        g.fillRect(x, 0, 2, Math.min(height, (r / 36) * height));
      });
    }
    return { show, element: root };
  }

  // ------------------------------------------------------------------ in the app
  // A screen of its own, opened from the effect's box in the chain. Shares app.js's and tracks.js's state.
  let panel = null, track = null, fx = null, screen = null, view = null, drawn = null, timer = null, waiting = null;
  const changed = () => {
    if (!waiting) waiting = setTimeout(() => { waiting = null; audioChanged(); }, 60);
  };
  // The skyline shows the second of sound around the playback bar, as the effect's own picture does.
  function follow() {
    if (!panel || panel.hidden) return;
    timer = setTimeout(follow, 150);
    const result = fxWindow(view);
    if (!result || result === drawn) return;
    drawn = result;
    const columns = 300, n = result.into[0].length;
    const peak = (chs, from, to) => {
      let most = 1e-6;
      for (const ch of chs) for (let i = from; i < to; i++) if (Math.abs(ch[i]) > most) most = Math.abs(ch[i]);
      return 20 * Math.log10(most);
    };
    for (let k = 0; k < columns; k++) {
      const from = Math.floor((k * n) / columns), to = Math.floor(((k + 1) * n) / columns);
      const into = peak(result.into, from, to), out = peak(result.out, from, to);
      screen.show(into, out, into < -90 ? 0 : Math.max(0, into + (fx.params.unity ? 0 : fx.params.gain) - out)); // (nothing is taken off silence)
    }
  }
  // The waveform itself around the playback bar: amber is what the limiter took off, green what is left.
  let span = 0.08, frame = 0, painted = ''; // seconds across
  const seconds = (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v} s`);
  function wave(canvas, note) {
    if (!panel || panel.hidden || !canvas.isConnected) return;
    frame = requestAnimationFrame(() => wave(canvas, note));
    const result = view && view.result, sr = state.sr;
    if (!result) return;
    const ratio = window.devicePixelRatio || 1, w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
    const now = source ? position() : position() || state.onsets[0] || 0;
    const stamp = [result.from, now, span, w, h, fx.params.ceiling, fx.params.gain, fx.params.unity].join() + view.key;
    if (!w || !h || stamp === painted) return;
    painted = stamp;
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    const g = canvas.getContext('2d'), n = result.into[0].length, across = Math.max(16, Math.min(n, Math.round(span * sr)));
    const start = Math.max(0, Math.min(n - across, Math.round(now - result.from - across / 2)));
    const push = fx.params.unity ? 1 : 10 ** (fx.params.gain / 20), ceiling = 10 ** ((fx.params.ceiling - (fx.params.unity ? fx.params.gain : 0)) / 20);
    let top = ceiling;
    for (const ch of result.into) for (let i = start; i < start + across; i++) top = Math.max(top, Math.abs(ch[i]) * push);
    const y = (v) => h / 2 - (v / (top * 1.05)) * (h / 2);
    g.clearRect(0, 0, w, h);
    const trace = (chs, scale, colour) => {
      g.fillStyle = colour;
      for (let x = 0; x < w; x++) {
        const from = start + Math.floor((x / w) * across), to = Math.max(from + 1, start + Math.floor(((x + 1) / w) * across));
        let lo = Infinity, hi = -Infinity;
        // (One sample more, so the line joins up when zoomed right in.)
        for (const ch of chs) for (let i = from; i <= to && i < n; i++) { lo = Math.min(lo, ch[i]); hi = Math.max(hi, ch[i]); }
        if (lo <= hi) g.fillRect(x, y(hi * scale), 1, Math.max(ratio, y(lo * scale) - y(hi * scale)));
      }
    };
    trace(result.into, push, '#e2a33c');
    trace(result.out, 1, '#8fbf7a');
    g.fillStyle = '#dfe6da';
    for (const v of [ceiling, -ceiling]) for (let x = 0; x < w; x += 8 * ratio) g.fillRect(x, y(v), 4 * ratio, ratio);
    g.fillRect(Math.round(((now - result.from - start) / across) * w), 0, ratio, h);
    note.textContent = `${seconds(span)} across. Amber: taken off. Green: what comes out. Dashed: the ceiling. Scroll to zoom.`;
  }
  const SPANS = [0.005, 0.01, 0.02, 0.04, 0.08, 0.15, 0.3, 0.6, 1];

  function close() { panel.hidden = true; clearTimeout(timer); cancelAnimationFrame(frame); showChain(); }
  function open(t, effect) {
    track = t;
    fx = effect;
    view = { track, fx };
    drawn = null;
    if (!panel) {
      panel = el('div', { id: 'ridgelinePanel', hidden: true });
      panel.style.cssText = 'position: fixed; inset: 0; z-index: 60; background: #16181d; overflow: auto; padding: 8px 12px; font-size: 12px; color: #cfd6e2;';
      document.head.append(el('style', { textContent: '#ridgelinePanel[hidden] { display: none; }' }));
      document.body.append(panel);
      window.addEventListener('keydown', (e) => {
        if (panel.hidden || !FloatWin.keys(panel) || (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range')) return;
        if (e.key === 'Escape') close();
        else if (e.key === ' ') { if (source) stop(); else play(); }
        else return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
    }
    const bar = el('div', {}, el('strong', { textContent: 'RIDGELINE ' }),
      el('button', { textContent: '▶ / ■', title: 'Play or stop (Space)', onclick: () => (source ? stop() : play()) }),
      el('button', { textContent: 'Close', onclick: close }));
    bar.style.cssText = 'display: flex; gap: 8px; align-items: center; margin-bottom: 8px;';
    panel.replaceChildren(bar);
    screen = create(panel, fx.params, changed);
    for (const input of panel.querySelectorAll('[data-auto-key]')) {
      const [min, max] = R.RANGES[input.dataset.autoKey];
      autoTarget(input.closest('label'), fx, { key: input.dataset.autoKey, label: input.dataset.autoName, min, max, step: 0 });
    }
    const canvas = el('canvas', { className: 'wave' }), note = el('small', { textContent: 'Working out the waveform…' });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const at = SPANS.indexOf(span);
      span = SPANS[Math.max(0, Math.min(SPANS.length - 1, at + Math.sign(e.deltaY)))];
    }, { passive: false });
    screen.element.prepend(canvas, note);
    panel.hidden = false;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    painted = '';
    follow();
    wave(canvas, note);
  }
  // The effect's box in the chain.
  function controls(body, t, effect) {
    body.prepend(make('button', { textContent: 'Open Ridgeline', onclick: () => open(t, effect) }),
      make('small', { textContent: (R.STYLES[effect.params.style] || R.STYLES.clear).name }));
  }

  if (typeof document !== 'undefined' && document.getElementById && document.getElementById('addRidgeline')) {
    document.getElementById('addRidgeline').onclick = () => {
      const t = state.selected || state.masterTrack;
      if (!state.tracks.length) return status('Load a sound or add a track first: Ridgeline works on what a track plays.');
      let effect = t.fx.find((f) => f.type === 'ridgeline');
      if (!effect) {
        effect = newEffect('ridgeline');
        t.fx.push(effect);
        chainChanged();
      }
      open(t, effect);
    };
  }

  return { current: () => (panel && !panel.hidden ? track : null), create, open, controls };
})();
