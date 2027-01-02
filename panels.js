// Panels: instrument panels of your own. Each holds knobs, sliders, buttons, XY pads, modulators,
// scopes, spectrums and spectrograms; every control moves any number of settings, on any tracks and the
// Master at once. Panels stand in the Master's chain, in the chain map and beside a patch.
//
// They are kept in state.macros, so saving and Undo carry them:
//   { kind: 'panel', id, name, where: 'main' | 'patch', folded, pinned, targets: [] }
//   { kind: 'knob' | 'xy', panel, look: 'knob' | 'slider' | 'button' | 'xy' | 'mod', name, x, y, px, py, pw, ph, targets }
//   { kind: 'view', panel, look: 'scope' | 'spectrum' | 'spectrogram', src: 'master' | track id, px, py, pw, ph, targets: [] }
// A target is a macro's: { track, node, key, min, max, invert, axis }, where node 'path' is any other
// setting, found by `path` from the track (see macros.js).
'use strict';

const Panels = (() => {
  const SNAP = 10, NEAR = 6;
  const SIZES = { knob: [70, 100], slider: [60, 120], button: [70, 70], xy: [120, 130], mod: [120, 100], scope: [180, 120], spectrum: [180, 120], spectrogram: [180, 120] };
  const NAMES = { knob: 'Knob', slider: 'Slider', button: 'Button', xy: 'XY pad', mod: 'Mod', scope: 'Scope', spectrum: 'Spectrum', spectrogram: 'Spectrogram' };
  const RACK_KINDS = [['lfo', 'LFO (drawn)'], ['env', 'Envelope (ADSR or drawn)']];
  const MOD_KINDS = [ ['env', 'Envelope follower'], ['seq', 'Step sequencer'], ['physics', 'Physics'], ['hits', 'Transient (ducking)'], ['pitch', 'Note pitch'], ['vel', 'Note velocity'], ['resbank', 'Resonator bank']];
  let layout = false;
  let learn = null; // { id, axis }
  let probing = false;

  const all = () => state.macros || (state.macros = []);
  const panels = (where) => all().filter((m) => m.kind === 'panel' && (m.where || 'main') === where);
  const itemsOf = (p) => all().filter((m) => m.panel === p.id);
  const byId = (id) => all().find((m) => m.id === id);
  const holderOf = (key) => (key === 'master' ? state.masterTrack : state.tracks.find((t) => String(t.id) === String(key)));
  const keyOf = (holder) => (holder === state.masterTrack ? 'master' : holder.id);

  // ------------------------------------------------------------ changing
  function addPanel(where = 'main') {
    const p = { kind: 'panel', id: ++macroIds, name: `Panel ${all().filter((m) => m.kind === 'panel').length + 1}`, where, folded: false, targets: [] };
    all().push(p);
    render();
    return p;
  }
  // The first free place, left to right and then down.
  function placeFor(p, w, h) {
    const boxes = itemsOf(p).map((m) => [m.px, m.py, m.pw, m.ph]);
    for (let y = 0; y < 4000; y += SNAP) {
      for (let x = 0; x + w <= 720; x += SNAP) {
        if (boxes.every(([a, b, c, d]) => x + w <= a || a + c <= x || y + h <= b || b + d <= y)) return [x, y];
      }
    }
    return [0, 0];
  }
  function addItem(p, look, extra = {}) {
    const [w, h] = SIZES[look], [px, py] = placeFor(p, w, h);
    const view = ['scope', 'spectrum', 'spectrogram'].includes(look);
    const n = itemsOf(p).filter((m) => m.look === look).length + 1;
    const m = { id: ++macroIds, panel: p.id, look, kind: view ? 'view' : look === 'xy' ? 'xy' : 'knob', name: `${NAMES[look]} ${n}`, px, py, pw: w, ph: h, targets: [] };
    if (view) m.src = 'master';
    else Object.assign(m, { x: look === 'button' ? 0 : 0.5, y: 0.5 });
    Object.assign(m, extra);
    all().push(m);
    p.folded = false;
    render();
    return m;
  }
  function removeItem(m) {
    const at = all().indexOf(m);
    if (at >= 0) all().splice(at, 1);
    if (learn && learn.id === m.id) stopLearn();
    if (m.look === 'mod') audioChanged();
    render();
  }
  function removePanel(p) {
    for (const m of itemsOf(p)) all().splice(all().indexOf(m), 1);
    all().splice(all().indexOf(p), 1);
    audioChanged();
    render();
  }
  const move = (m) => { if (m.targets.length) macroPush(m); };

  // ------------------------------------------------------------ naming settings
  function labelOf(t) {
    const holder = holderOf(t.track);
    if (!holder) return 'A track that has gone';
    const who = String(t.track) === 'master' ? 'Master' : holder.name;
    if (t.node === 'gain') return `${who}: Volume`;
    if (t.node === 'bpm') return 'Tempo (BPM)';
    if (t.node === 'path') return `${who}: ${t.label || t.key}`;
    const found = macroFind(t);
    if (!found) return `${who}: a setting that has gone`;
    const c = Engine.FX[found.fx.type].controls.find((x) => x[0] === t.key);
    return `${who}: ${found.where}${Engine.FX[found.fx.type].name} · ${c ? c[1] : t.key}`;
  }

  // ------------------------------------------------------------ finding what a control sets
  const SKIP = new Set(['modGate', 'audio', 'processed', 'info', 'hits', 'hitsFor', 'built', 'clips', 'job', 'waiting', 'levels', 'driven', 'notes', 'midiClips', 'map', 'mapAt', 'modOpen', 'open', 'folded', 'modT', 'uiOpen']);
  function walk(words = false) {
    const out = new Map();
    const holders = [['master', state.masterTrack], ...state.tracks.map((t) => [t.id, t])];
    for (const [key, holder] of holders) {
      const seen = new Set();
      const go = (obj, path, depth) => {
        if (depth > 9 || seen.has(obj)) return;
        seen.add(obj);
        const isList = Array.isArray(obj);
        if (isList && obj.length > 600) return;
        for (const name of isList ? obj.keys() : Object.keys(obj)) {
          if (!isList && SKIP.has(name)) continue;
          const v = obj[name];
          let seg = name;
          if (isList && v && typeof v === 'object') seg = v.id !== undefined ? { id: v.id } : v.mid !== undefined ? { mid: v.mid } : name;
          if (typeof v === 'number' || typeof v === 'boolean' || (words && typeof v === 'string' && v.length < 40)) out.set(`${key}|${JSON.stringify([...path, seg])}`, { key, holder, path: [...path, seg], obj, name, value: v });
          else if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer) && !(v instanceof Node)) go(v, [...path, seg], depth + 1);
        }
      };
      go(holder, [], 0);
    }
    return out;
  }
  const changes = (before, after) => [...after].filter(([k, e]) => !before.has(k) || before.get(k).value !== e.value).map(([k, e]) => ({ id: k, ...e, was: before.get(k)?.value, had: before.has(k) }));
  function putBack(list) {
    for (const c of list) {
      if (c.had) c.obj[c.name] = c.was;
      else delete c.obj[c.name];
    }
  }
  const textNear = (el) => {
    const label = el.closest('label');
    const own = label ? [...label.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || label.querySelector('b')?.textContent.trim() : '';
    const box = el.closest('.device, .patchModule');
    const device = box && (box.querySelector('.title b') || box.querySelector('b'))?.textContent.trim();
    return [device, own || el.title?.split('.')[0] || (el.tagName === 'BUTTON' ? el.textContent.trim() : '')].filter((x, i, list) => x && list.indexOf(x) === i).join(' · ').replace(/[▾▸]/g, '').slice(0, 60);
  };

  // The control at `el`, if there is one.
  function controlOf(el) {
    if (!(el instanceof Element) || el.closest('.pnl, #panelLearn, .modMenu')) return null;
    // A mode button stands for its list.
    const mode = el.closest('.modeBtns button[data-value]');
    if (mode) { const list = mode.closest('.modeBtns').previousElementSibling; return list?.tagName === 'SELECT' ? list : null; }
    const dial = el.closest('.knob');
    if (dial) {
      const input = dial.parentElement && [...dial.parentElement.children].find((c) => c.matches('input.knobbed'));
      return input || null;
    }
    const direct = el.closest('input[type=range], input[type=number], input[type=checkbox], select');
    if (direct) return direct;
    const button = el.closest('button');
    if (button && ['M', 'S'].includes(button.textContent.trim())) return button;
    const row = el.closest('.modTarget, [data-knob]');
    if (row) return row.querySelector('input[type=range], input[type=number]');
    const label = el.closest('label');
    return label ? label.querySelector('input[type=range], input[type=number], input[type=checkbox]') : null;
  }

  // What the control sets, as a target: by how the effect names it, or else by moving it and seeing
  // which setting changed (then putting it back).
  function resolve(input) {
    const row = input.closest('.modTarget'), spec = row && row.modt;
    const label = textNear(input);
    if (input.id === 'bpm') { const now = Number(input.value) || 120; return { track: 'master', node: 'bpm', key: 'bpm', min: Math.max(20, now - 30), max: now + 30 }; }
    if (input.tagName === 'SELECT') return resolveList(input, label);
    if (spec && spec.where === 'fx' && spec.fx && spec.holder && !String(spec.key).startsWith('band:')) {
      spec.fx.mid = spec.fx.mid || macroNextMid();
      return { track: keyOf(spec.holder), node: spec.fx.mid, key: spec.key, min: spec.lo, max: spec.hi };
    }
    const before = walk();
    const fire = () => { input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); };
    let found = null;
    probing = true;
    try {
      if (input.tagName === 'BUTTON') {
        input.click();
        const diff = changes(before, walk()).filter((c) => typeof c.value === 'boolean');
        input.click();
        putBack(diff);
        const hit = diff.find((c) => c.path.length === 1) || diff[0];
        if (hit) found = { hit, min: 0, max: 1, bool: true };
      } else if (input.type === 'checkbox') {
        const was = input.checked;
        input.checked = !was;
        fire();
        const diff = changes(before, walk()).filter((c) => typeof c.value === 'boolean');
        input.checked = was;
        fire();
        putBack(diff);
        if (diff[0]) found = { hit: diff[0], min: 0, max: 1, bool: true };
      } else {
        const was = input.value;
        const lo = input.min === '' ? (input.type === 'range' ? '0' : String((Number(was) || 0) - 10)) : input.min;
        const hi = input.max === '' ? (input.type === 'range' ? '100' : String((Number(was) || 0) + 10)) : input.max;
        input.value = hi;
        fire();
        const top = walk();
        input.value = lo;
        fire();
        const bottom = walk();
        const moved = changes(top, bottom).filter((c) => typeof c.value === 'number');
        const touched = changes(before, bottom).concat(changes(before, top));
        input.value = was;
        fire();
        putBack(touched);
        moved.sort((a, b) => a.path.length - b.path.length);
        const hit = moved[0];
        if (hit) found = { hit: { ...hit, had: before.has(hit.id) }, min: hit.value, max: top.get(hit.id).value, step: Number(input.step) === 1 && Number.isInteger(hit.value) ? 1 : 0 };
      }
    } finally { probing = false; }
    if (!found) return null;
    const { hit, min, max, bool, step } = found, path = hit.path, track = hit.key === 'master' ? 'master' : hit.key;
    if (path.length === 1 && path[0] === 'gain') return { track, node: 'gain', key: 'gain', min, max };
    const mkey = spec?.where === 'inst' ? { mkey: spec.key } : {};
    // Which sound of a kit, and that a switch is one.
    const at = path.indexOf('channels'), sound = at >= 0 ? `sound ${path[at + 1] + 1}` : '';
    const named = [label, sound, bool ? (path[path.length - 1] === 'on' ? 'on/off' : path[path.length - 1]) : ''].filter(Boolean).join(' · ') || path.join('.');
    return { track, node: 'path', path, key: String(path[path.length - 1]), label: named, min, max, step: step || 0, ...(bool ? { bool: true } : {}), ...mkey };
  }

  // A list of modes or types: which setting it is, and what that is for each choice.
  function resolveList(list, label) {
    const was = list.value, options = [...list.options].filter((o) => !o.disabled);
    if (options.length < 2 || options.length > 60) return null;
    const fire = (v) => { list.value = v; list.dispatchEvent(new Event('input', { bubbles: true })); list.dispatchEvent(new Event('change', { bubbles: true })); };
    const before = walk(true), seen = [];
    probing = true;
    try {
      for (const o of options) { fire(o.value); seen.push(walk(true)); }
      fire(was);
    } finally { probing = false; }
    // The setting that took the most different values, nearest the top.
    const ids = new Set(seen.flatMap((s) => [...s.keys()]));
    const found = [...ids].map((id) => ({ id, entry: seen.find((s) => s.has(id)).get(id), values: seen.map((s) => s.get(id)?.value) }))
      .filter((x) => x.values.every((v) => v !== undefined) && new Set(x.values).size > 1)
      .sort((a, b) => new Set(b.values).size - new Set(a.values).size || a.entry.path.length - b.entry.path.length)[0];
    putBack(changes(before, walk(true)));
    if (!found) return null;
    const { path, key, name } = found.entry;
    return { track: key === 'master' ? 'master' : key, node: 'path', path, key: String(name), label: label || list.title || String(name), values: found.values, min: 0, max: options.length - 1, step: 1 };
  }

  const same = (a, b) => String(a.track) === String(b.track) && a.node === b.node && a.key === b.key && JSON.stringify(a.path) === JSON.stringify(b.path);
  function addTarget(m, target, axis = 'x') {
    if (m.targets.some((t) => same(t, target) && (t.axis || 'x') === axis)) { status(`${m.name} already moves ${labelOf(target)}.`); return; }
    m.targets.push({ ...target, invert: false, axis });
    status(`${m.name} now moves ${labelOf(target)}.`);
    if (m.look === 'mod') {
      if (PanelMod.way(target)) PanelMod.ready(target);
      else status(`${labelOf(target)} can’t follow a modulator as the song plays: it only moves when you turn ${m.name}.`);
      audioChanged();
    }
    render();
  }

  // ------------------------------------------------------------ learn
  function startLearn(m, axis = 'x') {
    learn = { id: m.id, axis };
    document.getElementById('panelLearn')?.remove();
    const bar = make('div', { id: 'panelLearn' },
      make('b', { textContent: `Assigning to ${m.name}${m.look === 'xy' ? ` ${axis.toUpperCase()}` : ''}: click any setting (change tracks as you like)` }),
      make('button', { textContent: 'Done', onclick: stopLearn }));
    document.body.append(bar);
    render();
  }
  function stopLearn() {
    learn = null;
    document.getElementById('panelLearn')?.remove();
    render();
  }
  function take(input) {
    const m = learn && byId(learn.id);
    if (!m) { stopLearn(); return; }
    const target = resolve(input);
    if (!target) status('That control can’t be moved by a panel (only settings of tracks and the Master).');
    else addTarget(m, target, learn.axis);
  }
  addEventListener('pointerdown', (e) => {
    if (!learn || probing || e.button) return;
    const input = controlOf(e.target);
    if (!input) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    take(input);
  }, true);
  for (const type of ['mousedown', 'click', 'dblclick', 'pointerup']) {
    addEventListener(type, (e) => {
      // (The probe's own clicks go through.)
      if (!learn || probing || !e.isTrusted || !controlOf(e.target)) return;
      if (type !== 'pointerup') e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && learn) { e.stopImmediatePropagation(); stopLearn(); } }, true);

  // Right-click on any setting: Add to panel. Where the setting has a menu already, it is added to that.
  addEventListener('contextmenu', (e) => {
    const input = controlOf(e.target);
    if (!input || input.tagName === 'BUTTON') return;
    const at = { x: e.clientX, y: e.clientY };
    const add = () => {
      const where = input.closest('#patchPanel') ? 'patch' : 'main';
      let menu = [...document.querySelectorAll('body > .modMenu')].pop();
      if (!menu) {
        menu = make('div', { className: 'modMenu' });
        document.body.append(menu);
        const away = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); removeEventListener('pointerdown', away, true); } };
        addEventListener('pointerdown', away, true);
      }
      const item = (text, run) => menu.append(make('button', { textContent: text, onclick: () => { menu.remove(); const t = resolve(input); if (t) run(t); else status('That control can’t be put on a panel.'); } }));
      menu.append(make('small', { textContent: 'Add to panel' }));
      for (const p of panels(where)) {
        for (const m of itemsOf(p).filter((x) => x.kind !== 'view')) {
          for (const axis of m.kind === 'xy' ? ['x', 'y'] : ['x']) item(`${p.name}: on ${m.name}${m.kind === 'xy' ? ` ${axis.toUpperCase()}` : ''}`, (t) => addTarget(m, t, axis));
        }
        item(`${p.name}: new knob`, (t) => addFrom(p, t, input));
      }
      item('New panel with a knob', (t) => addFrom(addPanel(where), t, input));
      Object.assign(menu.style, { left: `${Math.min(at.x, innerWidth - 260)}px`, top: `${Math.max(0, Math.min(at.y, innerHeight - menu.offsetHeight - 8))}px`, maxHeight: '80vh', overflowY: 'auto' });
    };
    e.preventDefault();
    setTimeout(add, 0);
  }, true);
  // A new control standing where the setting is now.
  function addFrom(p, t, input) {
    const bool = t.bool, value = bool ? 0 : Number(input.value);
    const m = addItem(p, bool ? 'button' : 'knob', { name: (t.node === 'path' ? t.label : labelOf(t).split(': ')[1]) || 'Knob' });
    const now = bool ? 0 : macroNow(t);
    m.x = now !== undefined && t.max !== t.min ? Math.max(0, Math.min(1, (now - t.min) / (t.max - t.min))) : bool ? 0 : Number.isFinite(value) ? 0.5 : 0.5;
    addTarget(m, t);
  }
  function macroNow(t) {
    const found = macroFind(t);
    if (!found) return undefined;
    if (found.gain) return found.holder.gain;
    if (found.bpm) return Number($('bpm').value);
    if (t.values) return t.values.indexOf(found.obj[found.last]);
    if (found.path) return found.obj[found.last];
    return found.fx.params[t.key];
  }

  // ------------------------------------------------------------ drawing
  function popover(anchor, ...content) {
    document.querySelector('.pnlPop')?.remove();
    const pop = make('div', { className: 'pnl pnlPop' }, make('button', { className: 'pnlShut', textContent: '✕', onclick: () => pop.remove() }), ...content);
    document.body.append(pop);
    const z = Number(getComputedStyle(document.documentElement).getPropertyValue('--zoom')) || 1;
    const box = anchor.getBoundingClientRect();
    // (Again once it is its full height: editors are drawn after they are put in.)
    const place = () => { pop.style.top = `${Math.max(4, Math.min(box.bottom + 4, innerHeight - pop.offsetHeight * z - 8)) / z}px`; };
    requestAnimationFrame(() => requestAnimationFrame(place));
    pop.style.left = `${Math.max(4, Math.min(box.left, innerWidth - pop.offsetWidth * z - 8)) / z}px`;
    pop.style.top = `${Math.max(4, Math.min(box.bottom + 4, innerHeight - pop.offsetHeight * z - 8)) / z}px`;
    return pop;
  }
  function targetList(m, anchor) {
    const rows = m.targets.map((t, i) => {
      const number = (key, title) => {
        const input = make('input', { type: 'text', inputMode: 'decimal', title, value: Number(Number(t[key]).toPrecision(5)) });
        input.onchange = () => { const v = Number(input.value); if (Number.isFinite(v)) { t[key] = v; move(m); if (m.look === 'mod') audioChanged(); render(); } };
        return input;
      };
      const invert = make('input', { type: 'checkbox', checked: !!t.invert });
      invert.onchange = () => { t.invert = invert.checked; move(m); if (m.look === 'mod') audioChanged(); };
      return make('div', { className: 'pnlTarget' }, make('span', { textContent: `${m.kind === 'xy' ? `${(t.axis || 'x').toUpperCase()} · ` : ''}${labelOf(t)}` }),
        m.look === 'mod' && !PanelMod.way(t) ? make('small', { textContent: '(only moves with the knob)' }) : '',
        t.bool || t.values ? make('small', { textContent: t.bool ? 'on / off' : 'through its modes' }) : make('span', {}, make('label', {}, 'from ', number('min', 'Value with the control at its lowest')), make('label', {}, ' to ', number('max', 'Value with the control at its highest'))),
        make('label', {}, invert, ' invert'),
        make('button', { textContent: 'Remove', onclick: () => { m.targets.splice(i, 1); if (m.look === 'mod') audioChanged(); render(); targetList(m, anchor); } }));
    });
    const learnButtons = (m.kind === 'xy' ? ['x', 'y'] : ['x']).map((axis) => make('button', { textContent: m.kind === 'xy' ? `Assign ${axis.toUpperCase()}` : 'Assign', onclick: () => { document.querySelector('.pnlPop')?.remove(); startLearn(m, axis); } }));
    popover(anchor, make('b', { textContent: `${m.name} moves` }), ...(rows.length ? rows : [make('small', { textContent: 'Nothing yet.' })]), make('div', {}, ...learnButtons));
  }
  function modEditor(m, anchor) {
    const mine = (m.mods || [])[0];
    if (mine) m.modOpen = true;
    const again = () => { audioChanged(); render(); const live = byId(m.id); if (live) modEditor(live, document.querySelector(`[data-item="${m.id}"] .pnlEdit`) || anchor); };
    const head = [make('b', { textContent: m.name })];
    if (!m.rack) {
      popover(anchor, ...head, modList(m, macroModInfo(m), state.masterTrack, again));
      return;
    }
    // An envelope or a drawn LFO: the same editor as a track's, started by the notes or hits of any track.
    const from = make('select', { title: 'Whose notes or hits start it' }, ...state.tracks.map((t) => new Option(t.name, t.id)), new Option('Master (the song’s hits)', 'master'));
    const holder = holderOf(m.src) || state.tracks.find((t) => t.midi) || state.masterTrack;
    from.value = String(keyOf(holder));
    from.onchange = () => { m.src = from.value; again(); };
    const pop = popover(anchor, ...head, make('label', { className: 'pnlFrom' }, 'Started by ', from), make('div', { className: 'modRack pnlRack' }, ...ModRack.editor(holder, m.rack)));
    // (Choices that change what is shown draw the editor afresh.)
    const redraw = () => setTimeout(() => { if (pop.isConnected) modEditor(m, anchor.isConnected ? anchor : document.querySelector(`[data-item="${m.id}"]`) || anchor); });
    pop.querySelector('.pnlRack').addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') redraw(); });
    pop.querySelector('.pnlRack').addEventListener('click', (e) => { if (e.target.closest('.modOptions > button')) redraw(); });
  }

  function valueControl(p, m) {
    if (m.look === 'button') {
      const b = make('button', { className: `pnlButton${m.x >= 0.5 ? ' on' : ''}`, textContent: m.x >= 0.5 ? 'On' : 'Off' });
      b.onclick = () => { m.x = m.x >= 0.5 ? 0 : 1; b.classList.toggle('on', m.x >= 0.5); b.textContent = m.x ? 'On' : 'Off'; move(m); };
      return b;
    }
    if (m.look === 'xy') {
      const pad = make('div', { className: 'pnlPad' }, make('i'));
      const paint = () => Object.assign(pad.firstChild.style, { left: `${m.x * 100}%`, top: `${(1 - m.y) * 100}%` });
      pad.onpointerdown = (down) => {
        if (down.button) return;
        const put = (e) => {
          const b = pad.getBoundingClientRect();
          m.x = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width));
          m.y = Math.max(0, Math.min(1, 1 - (e.clientY - b.top) / b.height));
          paint(); move(m);
        };
        pad.setPointerCapture(down.pointerId);
        put(down);
        pad.onpointermove = put;
        pad.onpointerup = pad.onpointercancel = () => { pad.onpointermove = null; };
      };
      paint();
      pad.shows = paint;
      return pad;
    }
    // Knob or slider: drag up and down (Shift: fine), wheel, double-click to the middle.
    const slider = m.look === 'slider';
    const el = make('div', { className: slider ? 'pnlSlider' : 'pnlKnob', title: 'Drag up or down (Shift: fine) · wheel · double-click: middle' }, make('i'));
    const paint = () => {
      if (slider) el.firstChild.style.height = `${m.x * 100}%`;
      else el.firstChild.style.transform = `rotate(${-135 + 270 * m.x}deg)`;
      el.style.setProperty('--turn', `${270 * m.x}deg`);
    };
    const set = (x) => { m.x = Math.max(0, Math.min(1, x)); paint(); move(m); };
    el.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      el.setPointerCapture(down.pointerId);
      let y = down.clientY;
      el.onpointermove = (e) => { set(m.x + (y - e.clientY) / (slider ? Math.max(40, el.getBoundingClientRect().height) : e.shiftKey ? 1200 : 180)); y = e.clientY; };
      el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
    };
    el.onwheel = (e) => { e.preventDefault(); e.stopPropagation(); set(m.x - Math.sign(e.deltaY) * (e.shiftKey ? 0.005 : 0.03)); };
    el.ondblclick = () => set(0.5);
    paint();
    el.shows = paint;
    return el;
  }

  function viewControl(m) {
    const canvas = make('canvas', { className: 'pnlView', width: Math.max(40, m.pw - 8), height: Math.max(30, m.ph - 30) });
    canvas.view = m.id;
    wake();
    return canvas;
  }

  // Edges that line up with the others, else the grid.
  function snapped(p, m, x, y, w, h) {
    const others = itemsOf(p).filter((o) => o.id !== m.id);
    const along = (at, size, starts, sizes) => {
      let best = null;
      for (let i = 0; i < starts.length; i++) {
        for (const edge of [starts[i], starts[i] + sizes[i]]) {
          for (const mine of [0, size]) {
            const d = edge - mine - at;
            if (Math.abs(d) <= NEAR && (best === null || Math.abs(d) < Math.abs(best))) best = d;
          }
        }
      }
      return best === null ? Math.round(at / SNAP) * SNAP : at + best;
    };
    return [Math.max(0, along(x, w, others.map((o) => o.px), others.map((o) => o.pw))), Math.max(0, along(y, h, others.map((o) => o.py), others.map((o) => o.ph)))];
  }
  function dragItem(p, m, el, down, size) {
    down.preventDefault();
    down.stopPropagation();
    const z = el.getBoundingClientRect().width / (el.offsetWidth || 1) || 1;
    const from = [down.clientX, down.clientY], was = [m.px, m.py, m.pw, m.ph];
    const moved = (e) => {
      const dx = (e.clientX - from[0]) / z, dy = (e.clientY - from[1]) / z;
      if (size) {
        m.pw = Math.max(50, Math.round((was[2] + dx) / SNAP) * SNAP);
        m.ph = Math.max(50, Math.round((was[3] + dy) / SNAP) * SNAP);
      } else [m.px, m.py] = snapped(p, m, was[0] + dx, was[1] + dy, m.pw, m.ph);
      Object.assign(el.style, { left: `${m.px}px`, top: `${m.py}px`, width: `${m.pw}px`, height: `${m.ph}px` });
    };
    const up = () => { removeEventListener('pointermove', moved); removeEventListener('pointerup', up); if ([m.px, m.py, m.pw, m.ph].some((v, i) => v !== was[i])) render(); };
    addEventListener('pointermove', moved);
    addEventListener('pointerup', up);
  }

  function item(p, m) {
    const el = make('div', { className: `pnlItem look-${m.look}` });
    el.dataset.item = m.id;
    Object.assign(el.style, { left: `${m.px}px`, top: `${m.py}px`, width: `${m.pw}px`, height: `${m.ph}px` });
    const name = make('div', { className: 'pnlName', textContent: m.name, title: `${m.name} (double-click to rename)` });
    name.ondblclick = () => {
      const input = make('input', { value: m.name });
      input.onchange = input.onblur = () => { m.name = input.value.trim() || m.name; render(); };
      input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); };
      name.replaceWith(input);
      input.focus();
    };
    el.append(name);
    if (m.kind === 'view') {
      const src = make('select', { title: 'What it shows' }, new Option('Master', 'master'), ...state.tracks.map((t) => new Option(t.name, t.id)));
      src.value = String(m.src);
      src.onchange = () => { m.src = src.value; };
      el.append(viewControl(m), src);
    } else {
      el.append(valueControl(p, m));
      const foot = make('div', { className: 'pnlFoot' });
      const learnOn = learn && learn.id === m.id;
      const list = make('button', { textContent: `${m.targets.length} ▾`, title: 'The settings it moves' });
      list.onclick = () => targetList(m, list);
      foot.append(make('button', { textContent: learnOn ? 'Done' : 'Assign', className: learnOn ? 'on' : '', title: 'Then click any setting, on any track', onclick: () => (learnOn ? stopLearn() : startLearn(m)) }), list);
      if (m.look === 'mod') { const edit = make('button', { textContent: 'Edit', className: 'pnlEdit', title: 'The modulator’s shape and speed' }); edit.onclick = () => modEditor(m, edit); foot.append(edit); }
      el.append(foot);
    }
    if (layout) {
      el.classList.add('moving');
      el.addEventListener('pointerdown', (e) => { if (!e.target.closest('button, .pnlGrip, input')) dragItem(p, m, el, e, false); }, true);
      const grip = make('span', { className: 'pnlGrip' });
      grip.onpointerdown = (e) => dragItem(p, m, el, e, true);
      const shut = make('button', { className: 'pnlShut', textContent: '✕', title: 'Remove', onclick: () => removeItem(m) });
      el.append(shut, grip);
    }
    return el;
  }

  function addChoices(p, anchor) {
    const plain = ['knob', 'slider', 'button', 'xy', 'scope', 'spectrum', 'spectrogram'].map((look) => make('button', { textContent: NAMES[look], onclick: () => { document.querySelector('.pnlPop')?.remove(); addItem(p, look); } }));
    const mods = MOD_KINDS.map(([kind, title]) => make('button', {
      textContent: title, onclick: () => {
        document.querySelector('.pnlPop')?.remove();
        const m = addItem(p, 'mod', { name: title, x: 0.5 });
        addMod(m, macroModInfo(m), 'x', kind, () => { audioChanged(); render(); });
      },
    }));
    mods.unshift(...RACK_KINDS.map(([type, title]) => make('button', {
      textContent: title, onclick: () => {
        document.querySelector('.pnlPop')?.remove();
        const m = addItem(p, 'mod', { name: title.split(' (')[0], x: 0.5 });
        m.rack = { ...ModRack.make(type), id: `panel${m.id}`, panel: true };
        audioChanged();
        render();
      },
    })));
    popover(anchor, make('b', { textContent: 'Add a control' }), make('div', { className: 'pnlChoices' }, ...plain), make('b', { textContent: 'Add a modulator' }), make('div', { className: 'pnlChoices' }, ...mods));
  }

  function card(p) {
    const items = itemsOf(p);
    const name = make('input', { className: 'pnlTitle', value: p.name, title: 'Name' });
    name.onchange = () => { p.name = name.value.trim() || p.name; render(); };
    name.onkeydown = (e) => e.stopPropagation();
    const add = make('button', { textContent: '+ Add', title: 'Add a knob, XY pad, scope, modulator…' });
    add.onclick = () => addChoices(p, add);
    const head = make('div', { className: 'pnlHead' },
      make('button', { textContent: p.folded ? '▸' : '▾', title: 'Fold', onclick: () => { p.folded = !p.folded; render(); } }), name,
      ...(p.folded ? [] : [add, make('button', { textContent: 'Layout', className: layout ? 'on' : '', title: 'Move and resize the controls', onclick: () => { layout = !layout; render(); } }),
        make('button', { textContent: '📌', className: p.pinned ? 'on' : '', title: 'Keep in view while the chain scrolls', onclick: () => { p.pinned = !p.pinned; render(); } })]),
      make('button', { textContent: '✕', title: 'Delete this panel', onclick: () => removePanel(p) }));
    const el = make('section', { className: `pnl pnlCard${p.folded ? ' folded' : ''}${p.pinned ? ' pinnedPanel' : ''}` }, head);
    if (!p.folded) {
      const body = make('div', { className: 'pnlBody' }, ...items.map((m) => item(p, m)));
      body.style.width = `${Math.max(230, ...items.map((m) => m.px + m.pw))}px`;
      body.style.height = `${Math.max(120, ...items.map((m) => m.py + m.ph))}px`;
      if (!items.length) body.append(make('small', { textContent: 'Press + Add, or right-click any setting and choose Add to panel.' }));
      el.append(body);
    }
    return el;
  }
  const newButton = (where) => make('button', { className: 'pnlNew', textContent: '+ Panel', title: 'A panel of knobs, XY pads, modulators and scopes of your own', onclick: () => addPanel(where) });

  // ------------------------------------------------------------ where they stand
  function mount() {
    const chain = document.getElementById('chain');
    if (!chain) return;
    // The Master's chain: as cards, before the "Add to the chain" one.
    const master = !state.selected && !(typeof devicesTab !== 'undefined' && devicesTab) && !(typeof mapOpen !== 'undefined' && mapOpen);
    const old = [...chain.querySelectorAll(':scope > .pnlCard, :scope > .pnlNewCard')];
    old.forEach((el) => el.remove());
    if (master) {
      const before = chain.querySelector(':scope > .device.add');
      const cards = [...panels('main').map(card), make('section', { className: 'pnl pnlNewCard' }, newButton('main'))];
      for (const c of cards) chain.insertBefore(c, before);
    }
    // The chain map: a column at its right.
    const map = chain.querySelector(':scope > .device.map');
    if (map) {
      map.querySelector(':scope > .pnlDock')?.remove();
      map.append(dock('main', 'mapDockShut'));
    }
    // Beside a patch.
    const patch = document.getElementById('patchPanel');
    if (patch) {
      patch.querySelector(':scope > .pnlDock')?.remove();
      if (!patch.hidden) patch.append(dock('patch', 'patchDockShut'));
    }
  }
  function dock(where, kept) {
    const shut = localStorage.getItem(`tpt.${kept}`) === '1';
    const toggle = make('button', { textContent: shut ? `Panels (${panels(where).length}) ◂` : 'Panels ▸', onclick: () => { localStorage.setItem(`tpt.${kept}`, shut ? '0' : '1'); render(); } });
    const el = make('div', { className: 'pnl pnlDock' }, make('div', { className: 'pnlDockHead' }, toggle, ...(shut ? [] : [newButton(where)])),
      ...(shut ? [] : panels(where).map(card)));
    // (The map and the patch take drags and the wheel for themselves otherwise.)
    for (const type of ['pointerdown', 'wheel', 'dblclick', 'contextmenu']) el.addEventListener(type, (e) => e.stopPropagation());
    return el;
  }

  let asked = false, watch = null;
  function render() {
    if (asked) return;
    asked = true;
    queueMicrotask(() => {
      asked = false;
      // (Not while a name is being typed.)
      if (document.activeElement?.closest?.('.pnlCard') && document.activeElement.matches('input[type=text], .pnlName + input, input.pnlTitle') && document.activeElement.isConnected) {
        document.activeElement.blur();
      }
      watch?.disconnect();
      mount();
      observe();
    });
  }
  function observe() {
    const chain = document.getElementById('chain'), patch = document.getElementById('patchPanel');
    if (chain) watch.observe(chain, { childList: true });
    if (patch) watch.observe(patch, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  }

  // ------------------------------------------------------------ scopes and spectrums
  const N = 2048;
  function fft(re, im) {
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
      for (let i = 0; i < N; i += len) {
        let cr = 1, ci = 0;
        for (let k = i; k < i + len / 2; k++) {
          const h = k + len / 2, xr = re[h] * cr - im[h] * ci, xi = re[h] * ci + im[h] * cr;
          re[h] = re[k] - xr; im[h] = im[k] - xi; re[k] += xr; im[k] += xi;
          [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
        }
      }
    }
  }
  function paintView(canvas, m) {
    const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
    const track = m.src === 'master' ? null : holderOf(m.src);
    const data = m.src === 'master' ? made.heard : track && (track.processed || track.audio);
    const at = Math.floor(position());
    const colour = getComputedStyle(canvas).color;
    const wave = new Float64Array(N);
    if (data) for (let i = 0; i < N; i++) wave[i] = data[0][at + i] || 0;
    if (m.look === 'scope') {
      g.clearRect(0, 0, w, h);
      g.strokeStyle = colour;
      g.beginPath();
      // (From a rising crossing, so that a steady tone stands still.)
      let from = 0;
      for (let i = 1; i < N / 2; i++) if (wave[i - 1] <= 0 && wave[i] > 0) { from = i; break; }
      for (let x = 0; x < w; x++) {
        const y = h / 2 - wave[from + Math.floor((x / w) * (N / 2))] * (h / 2 - 1);
        x ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.stroke();
      return;
    }
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = wave[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    fft(re, im);
    const level = (hz) => {
      const k = Math.max(1, Math.min(N / 2 - 1, Math.round((hz * N) / (state.sr || 44100))));
      return Math.max(0, Math.min(1, 1 + (20 * Math.log10((Math.hypot(re[k], im[k]) * 4) / N + 1e-9)) / 84));
    };
    g.fillStyle = colour;
    if (m.look === 'spectrum') {
      g.clearRect(0, 0, w, h);
      for (let x = 0; x < w; x++) { const v = level(20 * 1000 ** (x / w)) * h; g.fillRect(x, h - v, 1, v); }
      return;
    }
    if (canvas.last === at) return; // stopped: the picture stays
    canvas.last = at;
    g.drawImage(canvas, -2, 0);
    g.clearRect(w - 2, 0, 2, h);
    for (let y = 0; y < h; y += 2) {
      g.globalAlpha = level(20 * 1000 ** (1 - y / h)) ** 1.5;
      g.fillRect(w - 2, y, 2, 2);
    }
    g.globalAlpha = 1;
  }
  let running = false, ticks = 0;
  function wake() {
    if (running) return;
    running = true;
    const tick = () => {
      const views = document.querySelectorAll('canvas.pnlView');
      const moved = all().some((m) => m.panel && m.look === 'mod');
      if (!views.length && !moved) { running = false; return; }
      if (++ticks % 2 === 0) {
        for (const c of views) { const m = byId(c.view); if (m && c.offsetParent) paintView(c, m); }
        // A modulated control goes where the song has it.
        if (moved && state.sr) {
          for (const m of all()) {
            if (!m.panel || m.look !== 'mod') continue;
            const x = PanelMod.valueNow(m);
            for (const el of document.querySelectorAll(`[data-item="${m.id}"] .pnlKnob`)) el.firstChild.style.transform = `rotate(${-135 + 270 * x}deg)`;
          }
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------ start
  function start() {
    const style = make('style', { textContent: `
      .pnlCard { flex: none; display: flex; flex-direction: column; background: var(--panel, #1d2025); border: 1px solid #ffffff22; border-radius: var(--radius-s, 6px); min-width: 250px; max-height: 100%; overflow: auto; align-self: flex-start; }
      .pnlCard.folded { min-width: 0; }
      .pnlCard.pinnedPanel { position: sticky; right: 0; z-index: 4; box-shadow: -6px 0 14px #0008; }
      .pnlHead { display: flex; gap: 4px; padding: 4px 6px; align-items: center; position: sticky; top: 0; background: inherit; z-index: 2; }
      .pnlHead input.pnlTitle { flex: 1; min-width: 60px; font-weight: 600; background: none; border: none; color: inherit; }
      .pnl button { padding: 1px 7px; }
      .pnlBody { position: relative; margin: 6px; flex: none; }
      .pnlBody > small { display: block; padding: 8px; opacity: .7; max-width: 220px; }
      .pnlItem { position: absolute; display: flex; flex-direction: column; align-items: center; gap: 2px; overflow: hidden; font-size: 11px; }
      .pnlItem.moving { outline: 1px dashed #ff9d2e; cursor: move; touch-action: none; }
      .pnlName { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
      .pnlItem > input { width: 100%; }
      .pnlFoot { display: flex; gap: 2px; margin-top: auto; }
      .pnlFoot button { font-size: 10px; padding: 0 4px; }
      .pnlKnob { width: 42px; height: 42px; border-radius: 50%; position: relative; cursor: ns-resize; touch-action: none; flex: none;
        background: radial-gradient(closest-side, var(--panel, #1d2025) 70%, transparent 72%), conic-gradient(from -135deg, #ff9d2e var(--turn), #8884 var(--turn) 270deg, transparent 270deg); }
      .pnlKnob i { position: absolute; inset: 0; }
      .pnlKnob i::after { content: ''; position: absolute; left: 20px; top: 7px; width: 2px; height: 13px; background: currentColor; }
      .pnlSlider { flex: 1; width: 20px; min-height: 30px; border-radius: 4px; background: #8883; position: relative; cursor: ns-resize; touch-action: none; }
      .pnlSlider i { position: absolute; left: 0; right: 0; bottom: 0; background: #ff9d2e; border-radius: 4px; }
      .pnlButton { flex: 1; width: 90%; } .pnl button.on, #panelLearn button { background: #ff9d2e; color: #111; }
      .pnlPad { flex: 1; align-self: stretch; margin: 0 4px; border: 1px solid #8886; border-radius: 4px; position: relative; cursor: crosshair; touch-action: none; overflow: hidden; }
      .pnlPad i { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%; background: #ff9d2e; pointer-events: none; }
      .pnlView { flex: none; color: #4cc2ff; background: #8881; border-radius: 4px; }
      .pnlGrip { position: absolute; right: 0; bottom: 0; width: 12px; height: 12px; cursor: nwse-resize; background: linear-gradient(135deg, transparent 50%, #ff9d2e 50%); touch-action: none; }
      .pnlShut { position: absolute; right: 2px; top: 0; font-size: 10px; z-index: 3; }
      .pnlNewCard { flex: none; align-self: flex-start; }
      .pnlDock { position: absolute; right: 6px; top: 44px; z-index: 8; display: flex; flex-direction: column; gap: 6px; max-height: calc(100% - 52px); overflow: auto; align-items: flex-end; }
      .pnlDock .pnlCard { align-self: flex-end; max-height: none; overflow: visible; flex: none; box-shadow: 0 4px 16px #0008; }
      .pnlDockHead { display: flex; gap: 4px; }
      #patchPanel > .pnlDock { top: 90px; }
      .pnlPop { position: fixed; z-index: 120; background: var(--panel, #1d2025); border: 1px solid #ffffff33; border-radius: 6px; box-shadow: 0 6px 24px #000a; padding: 8px; padding-right: 26px; display: flex; flex-direction: column; gap: 6px; max-width: 560px; max-height: 70vh; overflow: auto; }
      .pnlTarget { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
      .pnlTarget input[type=text] { width: 68px; }
      .pnlRack { max-width: 520px; }
      .pnlChoices { display: flex; flex-wrap: wrap; gap: 4px; max-width: 300px; }
      #panelLearn { position: fixed; left: 50%; transform: translateX(-50%); top: 6px; z-index: 130; display: flex; gap: 10px; align-items: center; background: #ff9d2e; color: #111; padding: 5px 12px; border-radius: 6px; box-shadow: 0 4px 14px #0008; }
      #panelLearn button { background: #111; color: #fff; }
      .device.map { position: relative; }
    ` });
    document.head.append(style);
    watch = new MutationObserver(render);
    // Undo, and a project that comes back, draw the macros again: the panels with them.
    const drawn = macroDraw, restored = macrosRestored;
    macroDraw = () => { drawn(); render(); };
    macrosRestored = (list) => { restored(list); render(); };
    // (The patch's window is made when it is first opened.)
    new MutationObserver((_, self) => { if (document.getElementById('patchPanel')) { self.disconnect(); observe(); render(); } }).observe(document.body, { childList: true });
    observe();
    render();
    // (A project opened before this ran is heard with its panels too.)
    if (state.sr && all().some((m) => m.panel && m.look === 'mod')) audioChanged();
  }
  addEventListener('load', start);

  return { render, addPanel, addItem, addTarget, resolve, controlOf, startLearn, stopLearn, labelOf };
})();
