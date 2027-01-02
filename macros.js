// Macros: a knob or an XY pad that moves other settings together. Each one lists the settings it
// moves (an effect's setting on any track, or a track's volume): the range each is moved over, and
// whether it goes the other way. A pad has two directions, so each setting says which it follows.
// A macro is { id, name, kind: 'knob' | 'xy', x, y (0..1), open, targets: [{ track, node, key, min, max, invert, axis }] }
// where `track` is a track's id (or 'master') and `node` is 'gain' (its volume) or the `mid` of an effect.
'use strict';

state.macros = state.macros || [];
let macroIds = 0, macroPanel = null;

// Every effect that can be moved, found by the number it was given when first picked.
const macroHolders = () => [...state.tracks.map((t) => [t, String(t.id)]), [state.masterTrack, 'master']];
function macroFx(holder) {
  return [...holder.fx.map((fx) => ({ fx, where: '' })),
    ...Object.entries(holder.subs || {}).flatMap(([k, s]) => s.fx.map((fx) => ({ fx, where: `${subLabel(holder, k)}: `, sub: true })))];
}
const macroNextMid = () => 1 + Math.max(0, ...macroHolders().flatMap(([h]) => macroFx(h).map((e) => e.fx.mid || 0)));
function macroFind(target) {
  const hold = macroHolders().find(([, key]) => key === String(target.track));
  if (!hold) return null;
  const [holder] = hold;
  if (target.node === 'gain') return { holder, gain: true };
  if (target.node === 'bpm') return { holder, bpm: true };
  // Any other setting, by the way to it from the track: names, and { id } or { mid } in a list.
  if (target.node === 'path') {
    let obj = holder;
    for (let i = 0; i < target.path.length - 1; i++) {
      const seg = target.path[i];
      let next = typeof seg === 'object' ? (Array.isArray(obj) ? obj.find((x) => x && (seg.id !== undefined ? x.id === seg.id : x.mid === seg.mid)) : null) : obj[seg];
      if (!next && typeof seg === 'string' && !Array.isArray(obj)) next = obj[seg] = {};
      if (!next) return null;
      obj = next;
    }
    return { holder, path: true, obj, last: target.path[target.path.length - 1] };
  }
  const found = macroFx(holder).find((e) => e.fx.mid === target.node);
  return found ? { holder, ...found } : null;
}

// What a setting can be moved over.
function macroRange(target, found) {
  if (found.gain) return [0, 1.5, 0.05];
  if (found.path || found.bpm) return [target.min, target.max, target.step || 0];
  const c = Engine.FX[found.fx.type].controls.find((x) => x[0] === target.key);
  return c ? [c[2], c[3], c[4]] : [0, 1, 0.01];
}

const macroSubs = new Set();
// Instrument tracks whose own settings were moved: their notes are played again, not on every step.
const macroNotes = new Set();
let macroNotesDue = 0, macroPatched = false, macroBpm = null;
function macroPlayNotes() {
  macroNotesDue = 0;
  for (const track of macroNotes) {
    if (!state.tracks.includes(track)) continue;
    Instruments.moved(track);
    renderMidi(track);
  }
  macroNotes.clear();
  // (The patch's own knobs show where they have been put.)
  if (macroPatched && typeof PatchUI !== 'undefined') PatchUI.refresh();
  macroPatched = false;
}
// Rebuilding the track lanes and the effects' panel takes far longer than anything else here, so it
// waits until the knob or dot is let go.
let macroStale = false;
function macroRedraw() {
  macroStale = false;
  if (typeof lanes === 'function') lanes();
  showChain(); // the sliders on the devices follow
}
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { if (macroStale) Frame.ask(macroRedraw); if (macroBpm !== null) setTimeout(() => Frame.ask(macroApply)); }, true);
function macroApply() {
  // (The tempo is told only as it stands now: it re-times everything.)
  if (macroBpm !== null && !pointerHeld) {
    const input = $('bpm');
    input.value = Math.round(macroBpm * 10) / 10;
    macroBpm = null;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  audioChanged();
  for (const track of macroSubs) subsSchedule(track);
  macroSubs.clear();
  if ((macroNotes.size || macroPatched) && !macroNotesDue) macroNotesDue = setTimeout(macroPlayNotes, 120);
  if (pointerHeld) macroStale = true;
  else macroRedraw();
}
function macroPush(m) {
  for (const t of m.targets) {
    const found = macroFind(t);
    if (!found) continue;
    const u0 = m.kind === 'knob' ? m.x : t.axis === 'y' ? m.y : m.x, u = t.invert ? 1 - u0 : u0;
    const [, , step] = macroRange(t, found);
    let v = t.min + u * (t.max - t.min);
    if (step) v = Math.round(v / step) * step;
    v = Math.round(v * 1e6) / 1e6;
    if (found.gain) found.holder.gain = v;
    else if (found.bpm) { macroBpm = v; }
    else if (found.path) {
      // (A list of modes: the number picks one.)
      const group = t.path.includes('bands') && found.obj.group, was = found.obj[found.last];
      // (The rest of a band's group goes with it: frequency and Q by ratio, gain by as many dB.)
      if (group) {
        for (const other of t.path.slice(0, -2).reduce((o, s) => (typeof s === 'object' ? o.find((x) => (s.id !== undefined ? x.id === s.id : x.mid === s.mid)) : o[s]), found.holder)) {
          if (other !== found.obj && other.group === group) other[found.last] = found.last === 'gain' ? other.gain + v - was : (other[found.last] * v) / (was || 1);
        }
      }
      found.obj[found.last] = t.values ? t.values[Math.max(0, Math.min(t.values.length - 1, Math.round(v)))] : t.bool ? u >= 0.5 : v;
      if (found.holder.midi) macroNotes.add(found.holder);
      if (t.path[0] === 'patch') macroPatched = true;
      if (t.path.includes('subs')) macroSubs.add(found.holder);
    }
    else {
      found.fx.params[t.key] = v;
      if (found.sub) macroSubs.add(found.holder);
    }
  }
  Frame.ask(macroApply);
}

// A macro's knob or dot can have modulators of its own (m.mods, on 'x' or 'y'). What one of its
// settings then does over the song is handed to the effect as data (see ModRack.compile).
function macroDriven(fx) {
  const out = [];
  for (const m of state.macros || []) {
    // (Panels' modulators are handed out by panelmod.js.)
    if (m.panel || !(m.mods || []).some((q) => q.on !== false)) continue;
    for (const t of m.targets) {
      const axis = m.kind === 'knob' ? 'x' : t.axis || 'x';
      if (!m.mods.some((q) => q.key === axis && q.on !== false) || macroFind(t)?.fx !== fx || !Engine.modKeys(fx.type).includes(t.key)) continue;
      const [, , step] = macroRange(t, { fx });
      out.push({ kind: 'macro', key: t.key, axis, x: m.x, y: m.y, lo: t.min, hi: t.max, min: Math.min(t.min, t.max), max: Math.max(t.min, t.max), step, invert: !!t.invert, mods: m.mods });
    }
  }
  return out;
}
const macroModInfo = (m) => (key) => [`${m.name} ${m.kind === 'knob' ? '' : key.toUpperCase()}`.trim(), 0, 1, 0.001, ''];
const macroModMenu = (e, m, key) => { e.preventDefault(); e.stopPropagation(); modMenuFor(e, m, macroModInfo(m), key, () => { audioChanged(); macroDraw(); }); };

function macroTargetRows(m, card) {
  const box = make('div', { className: 'macroTargets' });
  const holderOptions = () => macroHolders().map(([h, key]) => new Option(key === 'master' ? 'Master' : h.name, key));
  m.targets.forEach((t, index) => {
    const row = make('div', { className: 'macroTarget' });
    const trackSel = make('select', { title: 'The track' });
    holderOptions().forEach((o) => trackSel.add(o));
    trackSel.value = String(t.track);
    const holder = () => (macroHolders().find(([, k]) => k === String(t.track)) || [])[0];
    const nodeSel = make('select', { title: 'The effect' }), keySel = make('select', { title: 'The setting' });
    const fillNodes = () => {
      nodeSel.replaceChildren();
      const h = holder();
      if (!h) return;
      nodeSel.add(new Option('Track volume', 'gain'));
      macroFx(h).forEach((e, i) => nodeSel.add(new Option(`${e.where}${Engine.FX[e.fx.type].name} ${i + 1}`, e.fx.mid || `new:${i}`)));
      nodeSel.value = t.node === 'gain' ? 'gain' : String(t.node);
      if (nodeSel.selectedIndex < 0) nodeSel.selectedIndex = 0;
    };
    const fillKeys = () => {
      keySel.replaceChildren();
      if (t.node === 'gain') { keySel.add(new Option('Volume', 'gain')); return; }
      const found = macroFind(t);
      if (!found) return;
      for (const c of Engine.FX[found.fx.type].controls) if (!(Engine.FX[found.fx.type].choices || {})[c[0]]) keySel.add(new Option(c[1], c[0]));
      keySel.value = t.key;
      if (keySel.selectedIndex < 0 && keySel.options.length) { keySel.selectedIndex = 0; t.key = keySel.value; }
    };
    const rangeOf = () => { const f = macroFind(t); return f ? macroRange(t, f) : [0, 1, 0.01]; };
    const lo = make('input', { type: 'number', title: 'Value when the control is at its lowest', value: t.min }), hi = make('input', { type: 'number', title: 'Value when the control is at its highest', value: t.max });
    [lo.knobDefault, hi.knobDefault] = rangeOf();
    const reset = () => { const [a, b] = rangeOf(); lo.knobDefault = a; hi.knobDefault = b; t.min = a; t.max = b; lo.value = a; hi.value = b; lo.step = hi.step = rangeOf()[2]; };
    fillNodes(); fillKeys();
    trackSel.onchange = () => { t.track = trackSel.value; t.node = 'gain'; t.key = 'gain'; fillNodes(); fillKeys(); reset(); macroPush(m); };
    nodeSel.onchange = () => {
      const h = holder();
      if (nodeSel.value === 'gain') { t.node = 'gain'; t.key = 'gain'; }
      else {
        const e = macroFx(h)[nodeSel.selectedIndex - 1];
        e.fx.mid = e.fx.mid || macroNextMid();
        t.node = e.fx.mid;
        t.key = Engine.FX[e.fx.type].controls[0][0];
      }
      fillNodes(); fillKeys(); reset(); macroPush(m);
    };
    keySel.onchange = () => { t.key = keySel.value; reset(); macroPush(m); };
    lo.onchange = () => { t.min = Number(lo.value); macroPush(m); };
    hi.onchange = () => { t.max = Number(hi.value); macroPush(m); };
    const invert = make('input', { type: 'checkbox', checked: !!t.invert });
    invert.onchange = () => { t.invert = invert.checked; macroPush(m); };
    const axis = m.kind === 'xy' ? make('select', { title: 'Which way on the pad moves it' }, new Option('Across (X)', 'x'), new Option('Up (Y)', 'y')) : null;
    if (axis) { axis.value = t.axis || 'x'; axis.onchange = () => { t.axis = axis.value; macroPush(m); }; }
    row.append(trackSel, nodeSel, keySel, ...(axis ? [axis] : []), make('label', {}, 'from', lo), make('label', {}, 'to', hi), make('label', { title: 'Goes the other way' }, invert, 'invert'),
      make('button', { textContent: '✕', title: 'Stop moving this setting', onclick: () => { m.targets.splice(index, 1); macroDraw(); } }));
    box.append(row);
  });
  box.append(make('button', {
    textContent: '＋ Add a setting', onclick: () => {
      const first = state.tracks.find((tr) => macroFx(tr).length) || state.tracks[0];
      if (!first) return;
      const e = macroFx(first)[0];
      if (e) e.fx.mid = e.fx.mid || macroNextMid();
      const target = e ? { track: first.id, node: e.fx.mid, key: Engine.FX[e.fx.type].controls[0][0] } : { track: first.id, node: 'gain', key: 'gain' };
      const found = macroFind(target);
      const [a, b] = macroRange(target, found);
      m.targets.push({ ...target, min: a, max: b, invert: false, axis: 'x' });
      macroDraw();
      macroPush(m);
    },
  }));
  return box;
}

function macroCard(m) {
  const card = make('div', { className: 'macroCard' });
  const name = make('input', { value: m.name, title: 'Name' });
  name.onchange = () => { m.name = name.value; };
  const head = make('div', { className: 'macroHead' }, name, make('button', { textContent: '✕', title: 'Delete this macro', onclick: () => { state.macros.splice(state.macros.indexOf(m), 1); macroDraw(); } }));
  let control, xyKnobs = null, show = () => {}, redraw = (set) => { control.value = set.x ?? m.x; };
  if (m.kind === 'knob') {
    control = make('input', { type: 'range', min: 0, max: 1, step: 0.005, value: m.x, className: 'macroKnob' });
    control.knobDefault = 0.5;
    control.oninput = () => { m.x = Number(control.value); macroPush(m); };
    control.oncontextmenu = (e) => macroModMenu(e, m, 'x');
    control.title = 'Right-click to modulate it';
  } else {
    control = make('canvas', { className: 'macroPad', width: 160, height: 160, title: 'Drag: across is X, up is Y. Right-click to modulate X or Y' });
    const paint = (x = m.x, y = m.y) => {
      const g = control.getContext('2d');
      g.fillStyle = '#15171b'; g.fillRect(0, 0, 160, 160);
      g.strokeStyle = '#2a2f38'; g.beginPath(); g.moveTo(80, 0); g.lineTo(80, 160); g.moveTo(0, 80); g.lineTo(160, 80); g.stroke();
      g.fillStyle = '#ff9d2e'; g.beginPath(); g.arc(x * 160, (1 - y) * 160, 8, 0, 7); g.fill();
    };
    const put = (e) => {
      const b = control.getBoundingClientRect();
      m.x = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width));
      m.y = Math.max(0, Math.min(1, 1 - (e.clientY - b.top) / b.height));
      paint(); show(); macroPush(m);
    };
    control.onpointerdown = (e) => { if (e.button) return; control.setPointerCapture(e.pointerId); put(e); control.onpointermove = put; control.onpointerup = () => { control.onpointermove = null; }; };
    control.oncontextmenu = (e) => {
      // Which way first, then which modulator.
      e.preventDefault(); e.stopPropagation(); closeModMenu();
      const at = { clientX: e.clientX, clientY: e.clientY };
      modMenuBox = make('div', { className: 'modMenu' }, ...['x', 'y'].map((key) => make('button', { textContent: `Modulate ${key.toUpperCase()}…`,
        onclick: () => modMenuFor({ ...at, preventDefault() {} }, m, macroModInfo(m), key, () => { audioChanged(); macroDraw(); }) })));
      Object.assign(modMenuBox.style, { left: `${at.clientX}px`, top: `${at.clientY}px` });
      document.body.append(modMenuBox);
    };
    // X and Y as knobs of their own, in step with the dot.
    const knobs = ['x', 'y'].map((key) => {
      const input = make('input', { type: 'range', min: 0, max: 1, step: 0.001, value: m[key] });
      input.knobDefault = 0.5;
      input.oninput = () => { m[key] = Number(input.value); paint(); macroPush(m); };
      input.oncontextmenu = (e) => macroModMenu(e, m, key);
      return input;
    });
    show = (x = m.x, y = m.y) => { knobs[0].value = x; knobs[1].value = y; };
    xyKnobs = make('div', { className: 'macroXy' }, ...knobs.map((input, i) => make('label', {}, i ? 'Y ' : 'X ', input)));
    redraw = (set) => { const x = set.x ?? m.x, y = set.y ?? m.y; paint(x, y); show(x, y); };
    requestAnimationFrame(() => paint());
  }
  // Modulated, the dot and knobs go where the song has them.
  if (m.mods && m.mods.length) {
    const follow = () => {
      if (!card.isConnected) return;
      if (state.sr) redraw(DSP.modValues(m.mods, position(), state.sr, m));
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  }
  const toggle = make('button', { className: 'macroToggle', textContent: `${m.open ? '▾' : '▸'} Settings it moves (${m.targets.length})`, onclick: () => { m.open = !m.open; macroDraw(); } });
  card.append(head, control, ...(xyKnobs ? [xyKnobs] : []), toggle);
  if (m.mods && m.mods.length) {
    m.modOpen = m.modOpen ?? true;
    card.append(modList(m, macroModInfo(m), state.masterTrack, () => { audioChanged(); macroDraw(); }));
  }
  if (m.open) card.append(macroTargetRows(m, card));
  return card;
}

// (Those on panels are shown on their panels: see panels.js.)
const macroOwn = (m) => !m.panel && (m.kind === 'knob' || m.kind === 'xy');
function macroDraw() {
  if (!macroPanel) return;
  macroPanel.querySelector('.macroList').replaceChildren(...state.macros.filter(macroOwn).map(macroCard),
    ...(state.macros.some(macroOwn) ? [] : [make('small', { textContent: 'Add a knob or an XY pad, then say which settings it moves.' })]));
}

function macroAdd(kind) {
  state.macros.push({ id: ++macroIds, name: kind === 'xy' ? `XY pad ${state.macros.filter(macroOwn).length + 1}` : `Macro ${state.macros.filter(macroOwn).length + 1}`, kind, x: 0.5, y: 0.5, open: true, targets: [] });
  macroDraw();
}

// Called when a saved project comes back.
function macrosRestored(list) {
  state.macros = list || [];
  macroIds = Math.max(0, ...state.macros.map((m) => m.id || 0));
  macroDraw();
}

(function () {
  const style = make('style', { textContent: `
    #macroPanel { position: fixed; right: 12px; top: 90px; width: min(640px, calc(94vw / var(--zoom, 1))); max-height: calc(75vh / var(--zoom, 1)); z-index: 49; display: flex; flex-direction: column; background: #15171b; border: 1px solid #000; border-radius: 6px; box-shadow: 0 6px 24px #000a; }
    #macroPanel[hidden] { display: none; }
    #macroPanel > div:first-child { display: flex; gap: 6px; padding: 6px; align-items: center; }
    #macroPanel > div:first-child b { flex: 1; }
    .macroList { overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 8px; }
    .macroCard { background: #1d2025; border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
    .macroHead { display: flex; gap: 6px; }
    .macroHead input { flex: 1; }
    .macroPad { width: 160px; height: 160px; border-radius: var(--radius-s); cursor: crosshair; touch-action: none; }
    .macroToggle { text-align: left; }
    .macroTargets { display: flex; flex-direction: column; gap: 4px; }
    .macroTarget { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .macroTarget input[type=number] { width: 70px; }
  ` });
  document.head.append(style);
  macroPanel = make('div', { id: 'macroPanel', hidden: true });
  macroPanel.innerHTML = '<div><b>Macros</b><button id="macroKnobAdd">＋ Knob</button><button id="macroXyAdd">＋ XY pad</button><button id="macroClose">Close</button></div><div class="macroList"></div>';
  document.body.append(macroPanel);
  const open = make('button', { id: 'macroOpen', textContent: 'Macros', title: 'Knobs and XY pads that move several settings at once' });
  open.onclick = () => { macroPanel.hidden = !macroPanel.hidden; if (!macroPanel.hidden) macroDraw(); };
  const anchor = document.getElementById('logOpen') || document.getElementById('status');
  anchor.before(open);
  macroPanel.querySelector('#macroKnobAdd').onclick = () => macroAdd('knob');
  macroPanel.querySelector('#macroXyAdd').onclick = () => macroAdd('xy');
  macroPanel.querySelector('#macroClose').onclick = () => { macroPanel.hidden = true; };
})();
