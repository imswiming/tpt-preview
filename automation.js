// Modulation curves. Under each track is a fold-out lane with one curve for each setting you have
// chosen to move over time (Gain, Clipper, Trash, Delay and Reverb settings, which can be worked
// through a block at a time). Click a curve to add a point, drag a point to move it, double-click a
// point (or right-click) to take it away. The curves belong to the effect, so they travel with it.
//
// Record: press ● Rec, play, and move a control on one of those effects. What you do is written into
// its curve at the playback bar, replacing the curve over the stretch you move it through.
'use strict';

const streamable = (fx) => !!(Engine.FX[fx.type] && Engine.FX[fx.type].stream);
// Every curve of a track: its effects' and its instrument's, each with where it is kept and what the
// setting is without it.
// A patch's knob, named "knob:module:key", as it is set.
const knobSet = (patch, name) => {
  const [, id, key] = name.split(':'), m = patch && patch.modules.find((x) => x.id === id);
  return m ? m.params[key] ?? Modular.knobOf(m.type, key)?.start : undefined;
};
const curvesOf = (track) => [
  ...track.fx.flatMap((fx) => (fx.auto || []).map((entry) => ({ fx, entry, list: fx.auto, name: Engine.FX[fx.type].name,
    now: () => (entry.key.startsWith('knob:') ? knobSet(fx.params.patch, entry.key) : entry.key.split('.').reduce((o, k) => (o ? o[k] : undefined), fx.params)) }))),
  ...(track.instAuto || []).map((entry) => ({ fx: null, entry, list: track.instAuto, name: track.instrument,
    now: () => {
      if (entry.key.startsWith('knob:')) return knobSet(track.patch, entry.key);
      const t = ModRack.ofInstrument(track).find((x) => x.key === entry.key);
      return t ? t.base() : entry.min;
    } })),
];
const normal = (entry, value) => {
  if (entry.max === entry.min || !Number.isFinite(value)) return 0;
  const u = entry.log && entry.min > 0 ? Math.log(value / entry.min) / Math.log(entry.max / entry.min) : (value - entry.min) / (entry.max - entry.min);
  return Math.min(1, Math.max(0, u || 0));
};
const autoCanvases = new Map(); // canvas -> what it draws
const PAD = 6;

// Everything set by hand over its automation, on all tracks and the Master ("frozen": it does not
// follow): the button by the transport lights while there is any, and the headers and lanes of it are
// marked. (Muted automation is not among them.)
const takenOver = (a) => !!(a && a.off && !a.muted);
const frozenOf = (track) => ({
  curves: curvesOf(track).filter((c) => takenOver(c.entry)).map((c) => ({ ...c, track })),
  switches: OnOff.itemsOf(track).filter((it) => takenOver(it.get())),
});
function overridden() {
  const all = [...state.tracks, state.masterTrack].map(frozenOf);
  return { curves: all.flatMap((f) => f.curves), switches: all.flatMap((f) => f.switches) };
}
function reenableShown() {
  const { curves, switches } = overridden(), count = curves.length + switches.length, button = $('reenableAll');
  button.disabled = !count;
  button.classList.toggle('frozen', !!count);
  button.textContent = count ? `↺ Re-enable (${count})` : '↺ Re-enable';
  button.title = count ? `Re-enable automation: ${count} set by hand and not following ${count === 1 ? 'its' : 'their'} curve or blocks (muted ones stay muted)` : 'Re-enable automation: lights when something with automation has been set by hand';
  for (const toggle of document.querySelectorAll('.autoToggle')) {
    const lane = toggle.closest('.lane'), canvas = lane?.querySelector('canvas[data-index]');
    const track = canvas ? state.tracks[Number(canvas.dataset.index)] : state.masterTrack;
    const frozen = !!track && Object.values(frozenOf(track)).some((list) => list.length);
    toggle.classList.toggle('frozen', frozen);
  }
}
$('reenableAll').onclick = () => {
  const { curves, switches } = overridden();
  for (const it of switches) OnOff.enable(it);
  for (const { entry } of curves) delete entry.off;
  lanes();
  audioChanged();
  for (const { fx, track } of curves) if (!fx) Instruments.moved(track);
  if (curves.some((c) => c.fx)) showChain();
  draw();
  status('Automation re-enabled.');
};

// Curves with bends or LFOs count time in ms, and LFOs may keep to the tempo: kept with each curve.
function stampCurves() {
  for (const track of [...state.tracks, state.masterTrack]) {
    for (const entry of [...track.fx.flatMap((f) => f.auto || []), ...(track.instAuto || [])]) {
      if (entry.layers?.length || entry.points.some((p) => p.length > 2)) Object.assign(entry, { per: 1000 / state.sr, bpm: Number($('bpm').value) || 120 });
    }
  }
}
// The setting at `u` of the curve's height, and the height a value is at.
const spanOfCurve = (entry) => [entry.lo ?? 0, entry.hi ?? 1];
const settingAt = (entry, u) => {
  const [lo, hi] = spanOfCurve(entry), t = lo + u * (hi - lo);
  let v = entry.log && entry.min > 0 ? entry.min * (entry.max / entry.min) ** t : entry.min + t * (entry.max - entry.min);
  if (entry.step) v = Math.round(v / entry.step) * entry.step;
  return Math.min(entry.max, Math.max(entry.min, v));
};
const curveHeight = (entry, value) => {
  const [lo, hi] = spanOfCurve(entry);
  return hi === lo ? 0 : Math.min(1, Math.max(0, (normal(entry, value) - lo) / (hi - lo)));
};
const settingText = (entry, v) => `${Number(Number(v).toFixed(2))}${entry.unit || ''}`;

// Muted: the curve stays, greyed, and does nothing; the control is free.
function muteButton(what, toggle) {
  return make('button', { textContent: 'M', className: what.muted ? 'on' : '', title: what.muted ? 'Muted: click to have the automation act again' : 'Mute this automation (the curve stays)', onclick: toggle });
}
function muteCurve(track, fx, entry) {
  if (entry.muted) delete entry.off;
  else entry.off = true;
  entry.muted = !entry.muted;
  if (!entry.muted) delete entry.muted;
  lanes();
  audioChanged();
  if (!fx) Instruments.moved(track);
  draw();
}
function muteOnOff(it) {
  const a = it.get();
  if (a.muted) { delete a.muted; OnOff.enable(it); return; }
  a.off = a.muted = true;
  lanes();
  audioChanged();
  draw();
}

// The part of the setting's range the curve moves over: two dots on a line.
function rangeDots(entry) {
  const line = make('span', { className: 'autoRange', title: 'The part of the setting the curve moves over: drag the dots. Double-click: all of it.' });
  const between = make('i'), low = make('b'), high = make('b'), from = make('output'), to = make('output');
  line.append(between, low, high);
  const show = () => {
    const [lo, hi] = spanOfCurve(entry);
    low.style.left = `${lo * 100}%`;
    high.style.left = `${hi * 100}%`;
    between.style.left = `${Math.min(lo, hi) * 100}%`;
    between.style.width = `${Math.abs(hi - lo) * 100}%`;
    from.textContent = settingText(entry, settingAt({ ...entry, lo: 0, hi: 1 }, lo));
    to.textContent = settingText(entry, settingAt({ ...entry, lo: 0, hi: 1 }, hi));
  };
  const set = (key, u) => {
    if (u === (key === 'lo' ? 0 : 1)) delete entry[key];
    else entry[key] = u;
    show();
    audioChanged();
    draw();
  };
  line.onpointerdown = (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    down.stopPropagation();
    const at = (e) => { const box = line.getBoundingClientRect(); return Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * 1000) / 1000; };
    const [lo, hi] = spanOfCurve(entry), u = at(down);
    const key = down.target === low ? 'lo' : down.target === high ? 'hi' : Math.abs(u - lo) <= Math.abs(u - hi) ? 'lo' : 'hi';
    line.setPointerCapture(down.pointerId);
    if (down.target !== low && down.target !== high) set(key, u);
    line.onpointermove = (e) => set(key, at(e));
    line.onpointerup = line.onpointercancel = () => { line.onpointermove = line.onpointerup = line.onpointercancel = null; };
  };
  line.ondblclick = () => { delete entry.lo; delete entry.hi; show(); audioChanged(); draw(); };
  show();
  return make('span', { className: 'autoRangeBox' }, from, line, to);
}

// The curve for one setting of an effect (or, with no effect, of the track's instrument), made when
// there is none yet. `spec` is the name of one of the effect's controls, or { key, label, min, max,
// step, unit, log } for any other setting.
function curveFor(fx, spec, track) {
  const list = fx ? (fx.auto = fx.auto || []) : (track.instAuto = track.instAuto || []);
  const key = typeof spec === 'string' ? spec : spec.key;
  let entry = list.find((a) => a.key === key);
  if (!entry) {
    let of = spec;
    if (typeof spec === 'string') {
      const [, label, min, max, step, , unit, scale] = Engine.FX[fx.type].controls.find((c) => c[0] === key);
      of = { label, min, max, step, unit, log: scale === 'log' };
    }
    entry = { key, label: of.label, min: of.min, max: of.max, step: of.step, unit: of.unit, log: !!of.log, points: [] };
    list.push(entry);
  }
  return entry;
}

// Curves can be drawn for effects on a track or on the master (not for ducking or a plugin, which are
// worked elsewhere).
const automatable = (track, fx) => !!(track && (!fx || (track.fx.includes(fx) && fx.type !== 'duck' && fx.type !== 'vst')));

// A control that offers "Create automation" when right-clicked.
function autoTarget(row, fx, spec) {
  row.classList.add('autoable');
  row.autoSpec = { fx, spec };
}
function autoInstrument(row, track, t) {
  if (t.key === 'pitch' || t.key === 'level') return;
  row.classList.add('autoable');
  row.autoSpec = { fx: null, track, spec: { key: t.key, label: t.label, min: t.lo, max: t.hi, step: t.step || 0, unit: t.unit, log: t.log } };
}
// (Added to whatever menu the control opens of its own, or given one.)
document.addEventListener('contextmenu', (event) => {
  let row = event.target.closest ? event.target.closest('.autoable') : null;
  if (!row || !row.autoSpec) return;
  const { fx, spec, track: own } = row.autoSpec;
  const track = own || [...state.tracks, state.masterTrack].find((t) => t.fx.includes(fx));
  if (!automatable(track, fx)) return;
  event.preventDefault();
  const { clientX, clientY } = event;
  setTimeout(() => {
    let menu = document.querySelector('.modMenu');
    if (!menu) {
      closeModMenu();
      menu = modMenuBox = make('div', { className: 'modMenu' });
      document.body.append(menu);
      Object.assign(menu.style, { left: `${Math.min(clientX, innerWidth - 220)}px`, top: `${Math.min(clientY, innerHeight - 60)}px` });
    }
    const entry = entryOf(row);
    if (entry && drawnAuto(entry)) menu.prepend(make('button', { textContent: entry.muted ? 'Unmute automation' : 'Mute automation', onclick: () => { closeModMenu(); menu.remove(); muteCurve(track, fx, entry); } }));
    if (entry && entry.off && !entry.muted) menu.prepend(make('button', { textContent: 'Re-enable automation', onclick: () => { closeModMenu(); menu.remove(); followAgain(fx, track, entry); } }));
    menu.prepend(make('button', { textContent: 'Create automation', onclick: () => { menu.remove(); createAutomation(track, fx, spec); } }));
  }, 0);
}, true);

// "Create automation": the curve's lane under the track, opened and brought into view.
function createAutomation(track, fx, spec) {
  const entry = curveFor(fx, spec, track);
  track.autoOpen = true;
  entry.folded = false;
  track.autoPick = curveKey(fx, entry);
  lanes();
  for (const [canvas, drawn] of autoCanvases) if (canvas.isConnected && drawn.entry === entry) canvas.scrollIntoView({ block: 'nearest' });
  status(`Automation for ${entry.label} is drawn over ${track.name}: click to add points.`);
}

// The track's volume knob is automated with a Gain effect at the end of its chain.
function automateVolume(track) {
  let fx = track.fx.find((f) => f.type === 'gain' && (f.auto || []).some((a) => a.key === 'db'));
  if (!fx) { fx = newEffect('gain'); track.fx.push(fx); chainChanged(); }
  createAutomation(track, fx, 'db');
}

// ------------------------------------------------------ over the track, or in lanes
// With a track's Auto on, one setting (its curve, or its on/off blocks) is drawn and edited over the
// track's own lane; the header's list says which, and the others show faintly. Any of them can also
// be given a lane of its own under the track.
const curveKey = (fx, entry) => `c:${fx ? (fx.id = fx.id || newId()) : 'inst'}:${entry.key}`;
const itemKey = (ref) => `o:${ref.kind}:${ref.key ?? ''}:${ref.id ?? ''}`;
// Everything automated on a track: { key, label, curve } or { key, label, onoff }.
const automationsOf = (track) => [
  ...curvesOf(track).map((c) => ({ key: curveKey(c.fx, c.entry), label: `${c.name} · ${c.entry.label}`, curve: c })),
  ...OnOff.itemsOf(track).map((it) => ({ key: itemKey(it.ref), label: `${it.name} · on/off`, onoff: it })),
];
const pickedOf = (track, all) => all.find((a) => a.key === track.autoPick) || all[0];
const usableOn = (track) => track.fx.filter((fx) => automatable(track, fx) && Engine.FX[fx.type].controls.length);
const inLane = (track, key) => (track.autoLanes || []).includes(key);

// The clip a layer picked in the header is on: the picked one, else the one at the playback bar, else the first.
function layerClip(track) {
  const list = clipsOf(track), at = state.cursor - track.offset;
  return list.find((c) => clipUi.picked.has(c)) || list.find((c) => at >= c.at && at < c.at + c.len) || list[0];
}

// The button in a track's header that turns automation editing on and off.
function autoToggle(track) {
  const open = !!track.autoOpen, count = curvesOf(track).length + OnOff.count(track);
  const how = 'Automation is drawn over the track: double-click to add or remove a point, drag points and lines, right-click a line for an LFO; drag clips by their title bars. Right-click any knob or switch to automate it.';
  const fold = make('button', { className: `autoToggle${open ? ' on' : ''}`, textContent: `Auto${count ? ` (${count})` : ''}`, title: open ? 'Hide automation and edit clips again' : how });
  fold.onclick = () => {
    track.autoOpen = !track.autoOpen;
    lanes();
    if (track.autoOpen && !count) status(how);
  };
  if (!open) return fold;
  const all = automationsOf(track), chosen = pickedOf(track, all);
  const list = make('select', { title: 'The setting drawn over the track' });
  if (!all.length) list.add(new Option('Choose a setting…', ''));
  for (const a of all) list.add(new Option(a.label, a.key, false, a === chosen));
  const more = make('optgroup', { label: 'Add a curve for…' });
  for (const fx of usableOn(track)) {
    for (const [key, label] of Engine.FX[fx.type].controls) {
      if (!(fx.auto || []).some((a) => a.key === key)) more.append(new Option(`${Engine.FX[fx.type].name} · ${label}`, `+${track.fx.indexOf(fx)}:${key}`));
    }
  }
  if (more.children.length) list.append(more);
  // The clip's drawing layers can be drawn on here too (waveeditview.js).
  const drawOn = !track.midi && track !== state.masterTrack && track.audio && typeof WaveView !== 'undefined' && layerClip(track);
  if (drawOn) {
    const group = make('optgroup', { label: 'Waveform layer' });
    (drawOn.wave?.layers || []).forEach((l, i) => group.append(new Option(`Waveform layer: ${l.name}`, `w${i}`)));
    group.append(new Option('Waveform layer: new', 'wnew'));
    list.append(group);
  }
  list.onchange = () => {
    if (list.value[0] === 'w') return WaveView.arrange(track, drawOn, list.value === 'wnew' ? 'new' : Number(list.value.slice(1)));
    if (list.value[0] === '+') {
      const [index, key] = list.value.slice(1).split(':');
      const fx = track.fx[Number(index)];
      track.autoPick = curveKey(fx, curveFor(fx, key));
    } else track.autoPick = list.value;
    lanes();
  };
  const tools = make('div', { className: 'autoTools' });
  if (chosen) {
    const c = chosen.curve, it = chosen.onoff;
    if (c) {
      const readout = make('span', { className: 'readout' });
      tools.append(laneKnob(track, c.fx, c.entry, c.now), readout);
      tools.append(muteButton(c.entry, () => muteCurve(track, c.fx, c.entry)));
      if (c.entry.off && !c.entry.muted) tools.append(make('button', { className: 'reenable', textContent: '↺', title: 'Re-enable: follow the curve again', onclick: () => followAgain(c.fx, track, c.entry) }));
    } else {
      const a = it.get();
      tools.append(make('button', { textContent: it.words[a.val ? 0 : 1], title: `What the switch is inside the blocks. Click to turn that round.`, onclick: () => OnOff.flip(it) }));
      tools.append(muteButton(a, () => muteOnOff(it)));
      if (a.off && !a.muted) tools.append(make('button', { className: 'reenable', textContent: '↺', title: 'Re-enable: follow the blocks again', onclick: () => OnOff.enable(it) }));
    }
    tools.append(make('button', { textContent: '⧉', className: inLane(track, chosen.key) ? 'on' : '', title: 'Also show it in a lane of its own under the track', onclick: () => {
      track.autoLanes = inLane(track, chosen.key) ? track.autoLanes.filter((k) => k !== chosen.key) : [...(track.autoLanes || []), chosen.key];
      lanes();
    } }), make('button', { textContent: '✕', title: 'Remove this automation', onclick: () => (it ? OnOff.remove(it) : removeCurve(track, c)) }));
  }
  tools.append(fold);
  return make('div', { className: 'autoHead' }, list, tools);
}

function removeCurve(track, { fx, entry, list }) {
  list.splice(list.indexOf(entry), 1);
  lanes();
  audioChanged();
  if (!fx) Instruments.moved(track);
}

// The tools of one track's automation stand in a strip above the devices: the track last drawn on,
// else the selected one.
const bars = new WeakMap(); // track -> its editor's tools, as last made
let focused = null;
function placeStrip() {
  const all = [...state.tracks, state.masterTrack].filter((t) => t.autoOpen && !t.fold && bars.get(t));
  const track = all.includes(focused) ? focused : all.includes(state.selected) ? state.selected : all[0];
  const bar = track && bars.get(track);
  let strip = $('autoStrip');
  if (!bar) { strip?.remove(); return; }
  if (!strip) {
    strip = make('div', { id: 'autoStrip' });
    strip.addEventListener('wheel', (e) => { if (!e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.target.closest('.knob, input, select')) strip.scrollLeft += e.deltaY; }, { passive: true });
    $('dock').before(strip);
  }
  if (strip.firstChild !== bar) strip.replaceChildren(bar);
}

// Lays the chosen automation over a track's lane (`base` is its picture).
function autoOverlay(track, lane, base) {
  if (!track.autoOpen || track.fold) { bars.delete(track); queueMicrotask(placeStrip); return; }
  const all = automationsOf(track), chosen = pickedOf(track, all);
  lane.classList.add('automating');
  if (!chosen) return;
  const canvas = make('canvas', { className: 'autoOver' });
  canvas.dataset.auto = '1';
  // (The clips' title bars are left clear, so that clips can still be moved by them.)
  const bar = track !== state.masterTrack && typeof clipBar === 'function' ? clipBar(track) : 0;
  const wrap = make('div', { className: 'autoOverWrap' }, canvas);
  canvas.style.top = `${bar}px`;
  canvas.style.height = `calc(100% - ${bar}px)`;
  lane.append(wrap);
  const others = () => all.filter((a) => a !== chosen);
  if (chosen.curve) {
    const { fx, entry, now } = chosen.curve;
    const head = lane.querySelector('.autoHead');
    const drawn = { track, entry, now, others, over: true, readout: head?.querySelector('.readout'), knob: head?.querySelector('input') };
    autoCanvases.set(canvas, drawn);
    drawn.editor = editCurve(canvas, drawn);
    // The tools go under the lane, so that none of the curve is hidden.
    const bar = drawn.editor.querySelector('.bar');
    bar.prepend(make('b', { textContent: chosen.label }), rangeDots(entry));
    drawn.editor.classList.add('autoBar');
    bars.set(track, drawn.editor);
    queueMicrotask(placeStrip);
    canvas.addEventListener('pointerdown', () => { if (focused !== track) { focused = track; placeStrip(); } }, true);
  } else OnOff.attach(canvas, track, chosen.onoff, others);
}

// How tall a lane is, as a part of a track's height: dragged by its bottom edge.
function laneHeight(row, canvas, kept) {
  const set = () => { canvas.style.height = `calc(var(--track-h, 120px) * ${kept.size || 1})`; };
  set();
  const edge = make('div', { className: 'autoEdge', title: 'Drag to make this lane taller or shorter' });
  edge.onpointerdown = (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    down.stopPropagation();
    edge.setPointerCapture(down.pointerId);
    const from = canvas.offsetHeight, track = from / (kept.size || 1);
    edge.onpointermove = (e) => {
      kept.size = Math.round(Math.max(24, Math.min(1200, from + e.clientY - down.clientY)) / track * 1000) / 1000;
      set();
      draw();
    };
    edge.onpointerup = edge.onpointercancel = () => { edge.onpointermove = edge.onpointerup = edge.onpointercancel = null; };
  };
  row.append(edge);
}

// The lanes of their own, under the track.
function autoPanel(track) {
  if (!track.autoOpen) return '';
  const shown = automationsOf(track).filter((a) => inLane(track, a.key));
  if (!shown.length) return '';
  const panel = make('div', { className: 'autoPanel' });
  for (const { key, curve, onoff } of shown) {
    const close = make('button', { textContent: '⧉', className: 'on', title: 'Close this lane (the automation stays)', onclick: () => { track.autoLanes = track.autoLanes.filter((k) => k !== key); lanes(); } });
    if (onoff) {
      const row = OnOff.row(track, onoff);
      row.querySelector('.what').append(muteButton(onoff.get() || {}, () => muteOnOff(onoff)), close);
      laneHeight(row, row.querySelector('canvas'), onoff.get());
      panel.append(row);
      continue;
    }
    const { fx, entry, name, now } = curve;
    const readout = make('span', { className: 'readout' });
    const again = entry.off && !entry.muted ? make('button', { className: 'reenable', textContent: 'Re-enable', title: 'It was set by hand: follow the curve again', onclick: () => followAgain(fx, track, entry) }) : '';
    const what = make('div', { className: 'what' }, make('b', {}, `${name} · ${entry.label}`), laneKnob(track, fx, entry, now), readout, again, muteButton(entry, () => muteCurve(track, fx, entry)), close, rangeDots(entry));
    const canvas = make('canvas', { title: 'Time runs along the same scale as the track above' });
    canvas.dataset.auto = '1';
    const drawn = { track, entry, readout, now, knob: what.querySelector('input') };
    autoCanvases.set(canvas, drawn);
    drawn.editor = editCurve(canvas, drawn);
    const row = make('div', { className: `autoRow${takenOver(entry) ? ' frozen' : ''}` }, what, canvas);
    laneHeight(row, canvas, entry);
    panel.append(row);
  }
  return panel;
}

document.head.append(Object.assign(document.createElement('style'), { textContent: `
  #lanes > .lane { position: relative; }
  .lane.automating > .head { grid-area: 1 / 1; }
  .lane.automating > canvas { grid-area: 1 / 2; }
  .autoOverWrap { grid-area: 1 / 2; position: relative; min-width: 0; pointer-events: none; z-index: 2; }
  .autoOverWrap > canvas.autoOver { position: absolute; left: 0; width: 100%; pointer-events: auto; cursor: crosshair; touch-action: none; }
  .autoOver:focus { outline: none; }
  .lane.automating > .autoPanel { grid-row: 2; }
  body:has(#layerStrip) #autoStrip { display: none; } /* (a clip being drawn on has the tools) */
  /* One line, whatever is picked: it scrolls sideways where the window is too narrow. */
  #autoStrip { flex: none; height: 36px; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; padding: 0 6px; background: var(--panel); border-top: 1px solid var(--line); }
  #autoStrip .autoBar { width: max-content; min-width: 100%; height: 100%; margin: 0; padding: 0; background: none; font-size: 11px; display: flex; flex-direction: row; align-items: center; justify-content: flex-start; gap: 12px; white-space: nowrap; }
  #autoStrip .autoBar > .bar { flex: none; flex-wrap: nowrap; justify-content: flex-start; margin: 0; }
  #autoStrip .autoBar .seg { flex-wrap: nowrap; }
  #autoStrip .autoBar .knob, #autoStrip .autoBar .knob svg { width: 20px; height: 20px; }
  .autoBar > .bar.autoLayers { min-height: 0; }
  .autoBar > .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; margin: 0; }
  .autoBar button, .autoBar select { font-size: 11px; padding: 0 5px; }
  .autoBar label { display: inline-flex; align-items: center; gap: 3px; }
  .autoBar input[type=range] { width: 70px; }
  .autoRangeBox { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-variant-numeric: tabular-nums; }
  .autoRange { position: relative; width: 100px; height: 14px; cursor: ew-resize; touch-action: none; }
  .autoRange::before, .autoRange > i { content: ''; position: absolute; left: 0; right: 0; top: 6px; height: 2px; background: #39414d; }
  .autoRange > i { right: auto; background: #ff9d2e; }
  .autoRange > b { position: absolute; top: 2px; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: #ffd08a; }
  .lane.automating > .head > small { display: none; }
  .lane.automating > .head > .name { flex: none; }
  .autoRow:not(.onoffRow) .what > button { align-self: flex-start; }
  .autoHead { order: 9; margin-top: auto; display: flex; flex-direction: column; gap: 2px; flex: none; min-width: 0; }
  .autoHead > select { width: 100%; font-size: 11px; padding: 0 2px; }
  .autoTools { display: flex; align-items: center; gap: 3px; justify-content: flex-end; }
  .autoTools .readout { color: var(--accent); font-size: 11px; font-variant-numeric: tabular-nums; flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; }
  .head .autoTools button { padding: 0 4px; font-size: 11px; }
  .autoTools .knob svg { width: 20px; height: 20px; }
  .lane.folded .autoHead { display: none; }
  .autoRow { position: relative; }
  .autoRow > canvas { min-height: 0; }
  .autoEdge { position: absolute; left: 0; right: 0; bottom: 0; height: 5px; cursor: row-resize; z-index: 3; }
  .autoRow button.reenable, .autoTools button.reenable { color: #ff9d2e; }
  #reenableAll:disabled { opacity: .45; }
  #reenableAll.frozen, .autoToggle.frozen, .head button.autoToggle.frozen { background: var(--accent); color: #000; font-weight: 600; }
  .autoRow.frozen > .what, .lane:has(.autoToggle.frozen) > .head .autoHead > select { box-shadow: inset 3px 0 0 var(--accent); }
` }));

// The drawn curve's editor (see pitchui.js), over the song's own view: points are [sample, 0..1] with,
// where there are any, a bend and an LFO.
const picked = new WeakMap(); // curve -> the stretch picked with shift, ms
let copied = null; // a piece of a curve (DSP.curves.take), and whether it came off a layer
const picks = new WeakMap(); // curve or layer -> { nodes, segs } picked on it
let keysFor = null; // the curve (its entry) the keys go to
addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.autoOver, #autoStrip, .autoRow')) keysFor = null; }, true);
addEventListener('keydown', (e) => {
  if (!keysFor || typingIn(e.target)) return;
  const drawn = [...autoCanvases].find(([canvas, d]) => canvas.isConnected && d.entry === keysFor)?.[1];
  if (!drawn?.key(e)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
// The curve's editor at (x, y), for a piece dropped there: a lane of its own, or a track's lane (its
// automation shown first, if it has one). A string says why there is none.
function curveAtPoint(x, y) {
  const under = document.elementFromPoint(x, y);
  if (!under) return '';
  if (autoCanvases.has(under)) return autoCanvases.get(under);
  const row = under.closest('.autoRow');
  const lane = under.closest('.lane');
  const canvas = row ? row.querySelector('canvas[data-auto]') : lane?.querySelector('canvas.autoOver');
  if (canvas) return autoCanvases.get(canvas) || 'Only a curve can take a curve.';
  if (!lane) return '';
  const own = lane.querySelector('canvas[data-index]'), track = own ? state.tracks[Number(own.dataset.index)] : state.masterTrack;
  const chosen = track && pickedOf(track, automationsOf(track));
  if (!chosen?.curve) return `${track?.name || 'That track'} has no automation curve: right-click one of its knobs and choose Create automation first.`;
  track.autoOpen = true;
  lanes();
  return [...autoCanvases].find(([c, d]) => c.isConnected && d.entry === chosen.curve.entry)?.[1] || '';
}
const layerOn = new WeakMap(); // curve -> the layer being drawn on (none: the base)
const layerOf = (entry) => { const i = layerOn.get(entry) ?? -1; return entry.layers && i < entry.layers.length ? i : -1; };
function editCurve(canvas, drawn) {
  const { entry, now } = drawn, C = DSP.curves;
  const per = () => 1000 / state.sr, view = () => ({ from: state.view.start * per(), span: state.view.length * per() });
  // The base curve, or the layer being drawn on (which swings about nothing, -1..1).
  const at = layerOf(entry), layer = at >= 0 ? entry.layers[at] : null, holder = layer || entry;
  const read = () => (holder.points.length ? holder.points.map(([s, v, bend, lfo]) => [s * per(), v, bend || 0, ...(lfo ? [lfo] : [])]) : [[0, layer ? 0 : curveHeight(entry, now()), 0]]);
  let asked = false;
  const heard = () => { // (once a frame, however fast the pointer goes)
    if (asked) return;
    asked = true;
    requestAnimationFrame(() => { asked = false; audioChanged(); draw(); });
  };
  const write = (points) => {
    holder.points = points.map(([ms, v, bend, lfo]) => {
      const at = Math.max(0, Math.round(ms / per()));
      return lfo ? [at, v, bend || 0, lfo] : bend ? [at, v, bend] : [at, v];
    }).sort((a, b) => a[0] - b[0]);
    stampCurves();
    heard();
  };
  const selection = { get: () => picked.get(holder), set: (span) => (span ? picked.set(holder, span) : picked.delete(holder)) };
  if (!picks.has(holder)) picks.set(holder, { nodes: new Set(), segs: new Set() });
  const mine = picks.get(holder);
  const letGo_ = () => { mine.nodes.clear(); mine.segs.clear(); };
  // What the buttons work on: a stretch picked, else the lines picked, else what lies between the
  // picked nodes. Nothing picked, nothing changed.
  const spans = () => {
    const points = read(), end = (i) => points[i + 1]?.[0] ?? view().from + view().span;
    let list = selection.get() ? [selection.get()] : [...mine.segs].filter((i) => points[i]).map((i) => [points[i][0], end(i)]);
    if (!list.length && mine.nodes.size > 1) { const ts = [...mine.nodes].filter((i) => points[i]).map((i) => points[i][0]); list = [[Math.min(...ts), Math.max(...ts)]]; }
    list = list.filter(([a, b]) => b - a >= 1).sort((a, b) => a[0] - b[0]);
    const joined = [];
    for (const [a, b] of list) { const last = joined[joined.length - 1]; if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else joined.push([a, b]); }
    if (!joined.length) status('Pick a line first: click it (Shift adds), or drag a stretch from empty room.');
    return joined;
  };
  // A piece taken off this curve; laid on one, its values keep their place between the ends of the
  // setting (a layer's run -1 to 1 for the curve's 0 to 1).
  const taken = (a, b) => ({ list: C.take(read(), a, b), layer: !!layer });
  const fitted = (piece) => {
    if (piece.layer === !!layer) return piece.list;
    const v = layer ? (x) => 2 * x - 1 : (x) => (x + 1) / 2, k = layer ? 2 : 0.5;
    return piece.list.map((p) => [p[0], v(p[1]), p[2] || 0, ...(p[3] ? [{ ...p[3], depth: p[3].depth * k }] : [])]);
  };
  const laid = (piece, a) => {
    write(C.lay(read(), a, fitted(piece)));
    letGo_();
    selection.set([a, a + piece.list[piece.list.length - 1][0]]);
  };
  const changed = () => { audioChanged(); draw(); el.refresh(); };
  const copy = () => {
    const chosen = spans();
    if (!chosen.length) return false;
    copied = taken(chosen[0][0], chosen[chosen.length - 1][1]);
    status('Curve copied.');
    return true;
  };
  const paste = () => {
    if (!copied) return false;
    const a = selection.get()?.[0] ?? (mine.segs.size || mine.nodes.size > 1 ? spans()[0]?.[0] : undefined) ?? (source ? position() : state.cursor) * per();
    laid(copied, a);
    changed();
    return true;
  };
  const clear = () => {
    const [a, b] = selection.get();
    write(C.flat(read(), a, b));
    letGo_();
    changed();
  };
  // The keys, on what is picked here.
  const key = (e) => {
    const ctrl = e.ctrlKey || e.metaKey, letter = (e.key || '').toLowerCase(), range = selection.get();
    if (ctrl) {
      if (letter === 'v') return paste();
      if (!range && !mine.segs.size && mine.nodes.size < 2) return false;
      if (letter === 'c') return copy();
      if (letter === 'x' && range) { copy(); clear(); return true; }
      if (letter === 'd') {
        const chosen = spans();
        if (!chosen.length) return false;
        const a = chosen[0][0], b = chosen[chosen.length - 1][1];
        laid(taken(a, b), b);
        changed();
        return true;
      }
      return false;
    }
    if (range && (letter === 'delete' || letter === 'backspace')) { clear(); return true; }
    if (range && letter === 'escape') { selection.set(null); el.repaint(); return true; }
    return /^(delete|backspace|arrow)/.test(letter) && !!el.key(e);
  };
  // The piece picked, dragged: along this lane it moves (Ctrl: a copy does), over another curve's
  // lane a copy is dropped there. Shift: off the grid. `click` when it was not dragged after all.
  const piece = (down, [a, b], click) => {
    const box = canvas.getBoundingClientRect(), before = holder.points, points = read(), held = taken(a, b), len = b - a;
    const msAt = (e) => view().from + ((e.clientX - box.left) / (box.width || 1)) * view().span;
    const grab = msAt(down) - a;
    const startAt = (e) => { const t = Math.max(0, msAt(e) - grab); return e.shiftKey ? t : snap(t / per(), box.width) * per(); };
    let moved = false, over = null, to = a;
    const lit = (el_) => { if (over !== el_) { if (over) over.style.outline = ''; over = el_; if (over) over.style.outline = '2px solid rgba(255, 190, 70, .9)'; } };
    const away = (e) => e.clientY < box.top - 8 || e.clientY > box.bottom + 8;
    const move = (e) => {
      if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
      moved = true;
      to = startAt(e);
      if (away(e)) { // (over another lane: this curve as it was)
        holder.points = before;
        selection.set([a, b]);
        const under = document.elementFromPoint(e.clientX, e.clientY);
        lit(under?.closest('.autoRow, .lane') || null);
        heard();
      } else {
        lit(null);
        write(C.lay(down.ctrlKey || down.metaKey ? points : C.flat(points, a, b), to, held.list));
        selection.set([to, to + len]);
      }
      letGo_();
      el.repaint();
    };
    const up = (e) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      lit(null);
      if (!moved) return click();
      if (e.type === 'pointerup' && away(e)) {
        const there = curveAtPoint(e.clientX, e.clientY);
        if (typeof there === 'string') { if (there) status(there); } else if (there.entry !== entry) { there.drop(held, to); selection.set(null); keysFor = there.entry; }
      }
      changed();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  drawn.key = key;
  drawn.drop = (dropped, at) => { laid(dropped, at); changed(); };
  const lineAt = (points, ms) => (ms < points[0][0] ? points[0][1] : C.line(points, C.stretch(points, ms), ms));
  const SHAPES = {
    'Ramp up': [[0, 0], [1, 1]], 'Ramp down': [[0, 1], [1, 0]], 'Flat, full': [[0, 1], [1, 1]], 'Flat, middle': [[0, 0.5], [1, 0.5]],
    Triangle: [[0, 0], [0.5, 1], [1, 0]], Square: [[0, 1], [0.4999, 1], [0.5, 0], [1, 0]],
    Sine: Array.from({ length: 25 }, (_, i) => [i / 24, 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 24)]), Noise: null,
  };
  const shapes = make('select', { title: 'Put a shape on the picked lines, or on a stretch Shift-dragged' }, new Option('Shape…', ''), ...Object.keys(SHAPES).map((k) => new Option(k, k)));
  shapes.onchange = () => {
    const name = shapes.value;
    shapes.value = '';
    const shape = name === 'Noise' ? Array.from({ length: 65 }, (_, i) => [i / 64, Math.random()]) : SHAPES[name];
    if (!shape) return;
    for (const [a, b] of spans().reverse()) write(C.put(read(), a, b, shape.map(([t, v]) => [a + t * (b - a), layer ? 2 * v - 1 : v, 0]))); // (a layer swings about nothing)
    letGo_();
    el.refresh();
  };
  const button = (textContent, title, onclick) => make('button', { textContent, title, onclick });
  const extra = [shapes,
    button('LFO', 'Make the picked lines (or the stretch Shift-dragged) an LFO', () => {
      const chosen = spans();
      if (!chosen.length) return;
      for (const [a, b] of chosen.slice().reverse()) write(C.lfoOver(read(), a, b, { depth: 0.25, shape: 0, rate: 4, beats: 1 }));
      // (The same stretches stay picked.)
      letGo_();
      read().forEach((p, i) => { if (chosen.some(([a, b]) => p[0] >= a - 1 && p[0] < b - 1)) mine.segs.add(i); });
      el.refresh();
    }),
    button('Copy', 'Copy the picked stretch (Ctrl+C)', copy),
    button('Paste', 'Paste at the picked stretch, or at the playback bar (Ctrl+V)', paste),
    button('Delete', 'Delete the picked points (a line: both its ends), or flatten a picked stretch', () => {
      if (selection.get()) clear(); else if (!el.key({ key: 'Delete' })) status('Pick a line or points first.');
    })];
  const target = layer ? { name: layer.name, unit: '', min: -1, most: 1, reach: 1, depth: 0.25, swing: 1, step: 0.001, show: (u) => `${Math.round(u * 100)}%`, swingShow: (d) => `${Math.round(d * 100)}%` } : { name: entry.label, unit: '', min: 0, most: 1, reach: 1, depth: 0.25, swing: 1, step: 0.001,
    show: (u) => settingText(entry, settingAt(entry, u)), swingShow: (d) => `${Math.round(d * 100)}%` };
  const el = PitchUI.editor({
    key: 'automation', get: read, set: write, target, canvas, view, bare: true, free: true, selection, picks: mine, title: '', compact: true, extra,
    done: () => { audioChanged(); draw(); },
    // Places in the song, as bar.beat.
    where: (ms) => { const beats = sampleToBeats(ms / per()); return `${Math.floor(beats / 4) + 1}.${Math.floor((beats % 4) * 100) / 100 + 1}`; },
    bpm: () => Number($('bpm').value) || 120,
    longest: Math.max(1, length() * per()),
    snap: (ms, e) => (e.shiftKey ? ms : snapAt(canvas, e) * per()), piece, rangeFill: 'rgba(255, 190, 70, .22)',
    reset: () => { holder.points = []; },
    resetTitle: layer ? 'Take what is drawn on this layer away' : 'Take the curve away',
    ...(layer ? { rest: 0 } : null),
    color: () => (layer ? { line: '#6fd3c1' } : entry.layers?.length ? { line: 'rgba(255, 157, 46, .45)' } : entry.off ? { line: '#6b7380', fill: drawn.over ? 'rgba(107, 115, 128, .25)' : null } : { line: '#ff9d2e', fill: drawn.over ? 'rgba(255, 157, 46, .25)' : null }),
    underlay: (g, w, h) => underCurve(g, w, h, drawn, layer),
    mark: () => (source ? position() : state.cursor) * per(),
    // Everything else the picture shows.
    stamp: () => [entry, layerOf(entry), state.view.start, state.view.length, grid(), state.sr, Theme.name, drawn.over && drawn.others().map((a) => (a.curve ? a.curve.entry.points : a.onoff.get()?.blocks))],
  });
  el.querySelector('.bar').after(layerBar(entry, now));
  // Delete and the arrows are the curve's after a press on it (or on its tools), until one elsewhere.
  for (const part of [canvas, el]) part.addEventListener('pointerdown', () => { keysFor = entry; }, true);
  canvas.title = `${entry.label}: double-click adds or removes a point. Click a line or point to pick it (Shift adds), drag picked ones to move them (Shift: fine). Drag from empty room to pick a stretch of time (Shift: off the grid): drag inside it to move it (Ctrl: copy), also onto another track’s curve; Ctrl+D repeats it, Ctrl+C/V copy and paste, Delete flattens it. Alt-drag a line to bend it; right-click it for an LFO`;
  return el;
}

// The layers over a curve: which is drawn on, how it goes on and how strongly.
function layerBar(entry, now) {
  const at = layerOf(entry), layer = at >= 0 ? entry.layers[at] : null, list = entry.layers || [];
  const made = () => { stampCurves(); lanes(); audioChanged(); draw(); };
  const button = (textContent, title, onclick, off) => make('button', { textContent, title, onclick, disabled: !!off });
  const which = make('select', { title: 'What is drawn on: the base curve, or a layer over it' }, ...list.map((l, i) => new Option(l.name, i)).reverse(), new Option('Base', -1));
  which.value = at;
  which.onchange = () => { layerOn.set(entry, Number(which.value)); lanes(); draw(); };
  const add = button('+ Layer', 'A new layer on top, added to the curve', () => {
    if (!entry.points.length) entry.points = [[0, curveHeight(entry, now())]];
    const number = 1 + Math.max(0, ...list.map((l) => Number((/^Layer (\d+)$/.exec(l.name) || [])[1]) || 0));
    entry.layers = [...list, { name: `Layer ${number}`, mode: 'add', amount: 1, points: [] }];
    layerOn.set(entry, entry.layers.length - 1);
    made();
  });
  const row = make('div', { className: 'bar autoLayers' }, which, add);
  if (!layer) return row;
  const mode = make('select', { title: 'How the layer goes on' }, new Option('Add', 'add'), new Option('Subtract', 'sub'), new Option('Multiply', 'mul'));
  mode.value = layer.mode;
  mode.onchange = () => { layer.mode = mode.value; made(); };
  const amount = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: layer.amount ?? 1, title: 'How strongly' });
  amount.oninput = () => { layer.amount = Number(amount.value); audioChanged(); draw(); };
  const heard = make('input', { type: 'checkbox', checked: !layer.mute });
  heard.onchange = () => { if (heard.checked) delete layer.mute; else layer.mute = true; made(); };
  const move = (by) => () => {
    const next = list.slice();
    [next[at], next[at + by]] = [next[at + by], next[at]];
    entry.layers = next;
    layerOn.set(entry, at + by);
    made();
  };
  row.append(mode, make('label', {}, 'Amount ', amount), make('label', {}, heard, ' Heard'), button('▲', 'Apply later (on top)', move(1), at === list.length - 1), button('▼', 'Apply sooner', move(-1), at === 0),
    button('✕', 'Delete this layer', () => {
      entry.layers = list.filter((l) => l !== layer);
      if (!entry.layers.length) delete entry.layers;
      layerOn.delete(entry);
      made();
    }));
  return row;
}

// What is behind a curve: the clips dimmed and the other curves faintly, or a lane's guides.
function underCurve(g, w, h, { entry, now, others, over }, layer) {
  const yOf = (v) => h - PAD - v * (h - 2 * PAD), xs = (at) => xOf(at, w);
  const line = (points) => {
    g.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const v = DSP.curveAt(points, state.view.start + (x / w) * state.view.length, 1000 / state.sr, Number($('bpm').value) || 120);
      g[x ? 'lineTo' : 'moveTo'](x, yOf(v));
    }
    g.stroke();
  };
  if (over) {
    g.fillStyle = 'rgba(10, 12, 16, .35)';
    g.fillRect(0, 0, w, h);
    g.globalAlpha = 0.25;
    g.lineWidth = 1;
    for (const other of others()) {
      if (other.curve) { g.strokeStyle = '#ffd08a'; if (other.curve.entry.points.length) line(other.curve.entry.points); }
      else { g.fillStyle = '#ff9d2e'; for (const [from, to] of other.onoff.get()?.blocks || []) g.fillRect(xs(from), h - 5, Math.max(1, xs(to) - xs(from)), 5); }
    }
    g.globalAlpha = 1;
  } else {
    g.fillStyle = '#262b33';
    for (const v of [0, 0.5, 1]) g.fillRect(0, yOf(v), w, 1);
  }
  // With layers: the base faintly (the editor's own line when it is the base), the sum of it all bright.
  if (entry.layers?.length && entry.points.length) {
    if (layer) { g.strokeStyle = 'rgba(255, 157, 46, .45)'; g.lineWidth = 1; line(entry.points); }
    g.strokeStyle = entry.off ? '#6b7380' : '#ffd08a';
    g.lineWidth = 2;
    g.beginPath();
    for (let x = 0; x <= w; x++) g[x ? 'lineTo' : 'moveTo'](x, yOf(DSP.entryAt(entry, state.view.start + (x / w) * state.view.length)));
    g.stroke();
    if (layer) { g.fillStyle = 'rgba(111, 211, 193, .35)'; g.fillRect(0, h / 2, w, 1); } // where a layer adds nothing
  }
  if (!entry.points.length) {
    g.fillStyle = over ? '#ffd08a' : '#6b7380';
    g.font = '11px system-ui';
    g.fillText(`Double-click to add a point${over ? `: ${entry.label}` : ''}`, 8, 14);
  }
}

function drawAuto() {
  OnOff.draw();
  follow();
  for (const [canvas, { entry, readout, now, knob, editor }] of autoCanvases) {
    if (!canvas.isConnected) { autoCanvases.delete(canvas); continue; }
    if (Frame.visible(canvas, draw)) editor.repaint();
    // What the setting is at the playback bar.
    const value = DSP.autoValues([entry], source ? position() : state.cursor)[entry.key];
    if (readout) readout.textContent = settingText(entry, value === undefined ? now() : value);
    // The lane's own knob turns with it.
    if (knob && handOn !== knob.parentNode) {
      const to = String(normal(entry, value === undefined ? now() : value));
      if (knob.value !== to) knob.value = to;
    }
  }
}

// ---------------------------------------------------------------------- follow
// Every control with a curve shows what the curve has it at, at the playback bar. Setting one by hand
// takes over (the curve turns grey) until it is re-enabled.
const drawnAuto = (entry) => !!(entry && entry.points && entry.points.length);
const entryOf = (row) => {
  const { fx, spec, track } = row.autoSpec || {};
  const list = fx ? fx.auto : track && track.instAuto, key = typeof spec === 'string' ? spec : spec && spec.key;
  return (list && list.find((a) => a.key === key)) || null;
};
const ownerOf = (row) => row.autoSpec.track || [...state.tracks, state.masterTrack].find((t) => t.fx.includes(row.autoSpec.fx));
const volumeCurve = (track) => {
  for (const fx of track.fx) {
    const entry = fx.type === 'gain' && (fx.auto || []).find((a) => a.key === 'db');
    if (drawnAuto(entry)) return { fx, entry };
  }
  return null;
};

// Puts `value` on a control without setting anything.
function showOn(row, value, entry) {
  if (row.autoShow) return row.autoShow(value);
  const input = row.querySelector('input[type=range], input[type=number]');
  if (!input) return;
  // (A slider over 0..1 for a setting with a wider range goes by ratio or in proportion.)
  const unit = input.type === 'range' && Number(input.min) === 0 && Number(input.max) === 1 && !(entry.min === 0 && entry.max === 1);
  const to = String(unit ? normal(entry, value) : value);
  if (input.value !== to) input.value = to;
  const out = row.querySelector('output');
  if (out) out.textContent = `${Number(Number(value).toFixed(2))}${entry.unit || ''}`;
}
const storedOf = (row, entry) => {
  const { fx, track } = row.autoSpec;
  if (entry.key.startsWith('knob:')) return knobSet(fx ? fx.params.patch : track.patch, entry.key);
  if (fx) return entry.key.split('.').reduce((o, k) => (o ? o[k] : undefined), fx.params);
  return ModRack.ofInstrument(track).find((t) => t.key === entry.key)?.base();
};

let handOn = null; // the control the mouse is on
const followed = new WeakSet();
const visible = (el) => {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
};
function follow() {
  const at = source ? position() : state.cursor;
  const moved = new Set(); // effects whose pictures change with it
  for (const row of document.querySelectorAll('.autoable')) {
    if (!row.autoSpec || row === handOn) continue;
    const entry = entryOf(row), on = drawnAuto(entry) && !entry.off;
    if (!on) {
      // (The curve is gone: back to what is set. One taken over by hand already shows it.)
      if (followed.has(row)) { followed.delete(row); if (!entry || !entry.off || entry.muted) { const v = storedOf(row, entry || { key: row.autoSpec.spec.key || row.autoSpec.spec }); if (v !== undefined) showOn(row, v, entry || { min: 0, max: 1 }); } }
      continue;
    }
    if (!visible(row)) continue;
    followed.add(row);
    const value = DSP.autoValues([entry], at)[entry.key];
    showOn(row, value, entry);
    if (row.autoSpec.fx) moved.add(row.autoSpec.fx);
  }
  // The track headers' volume knobs.
  for (const gain of document.querySelectorAll('input[data-volume]')) {
    const track = state.tracks.find((t) => String(t.id) === gain.dataset.volume);
    if (!track || gain.parentNode === handOn) continue;
    const curve = volumeCurve(track), on = curve && !curve.entry.off && curve.fx.on;
    if (!on && !gain.autoFollowed) continue;
    gain.autoFollowed = !!on;
    const to = String(on ? Math.min(1.5, track.gain * 10 ** (DSP.autoValues([curve.entry], at).db / 20)) : track.gain);
    if (gain.value !== to) gain.value = to;
  }
  // Effects' pictures, drawn as if the settings stood where the curves have them.
  if (moved.size && typeof fxViews !== 'undefined') {
    for (const [canvas, view] of fxViews) {
      if (!moved.has(view.fx) || !canvas.isConnected || !visible(canvas)) continue;
      const kept = view.fx.params;
      view.fx.params = DSP.withCurves(kept, view.fx.auto.filter((a) => !a.off), at);
      try { fxViewNow(canvas, view); } finally { view.fx.params = kept; }
    }
  }
}

function takeOver(entry) {
  if (!drawnAuto(entry) || entry.off) return false;
  entry.off = true;
  reenableShown();
  status(`${entry.label} is yours: use Re-enable in its lane, or right-click it, to follow the curve again.`);
  return true;
}
function followAgain(fx, track, entry) {
  delete entry.off;
  delete entry.muted;
  lanes();
  audioChanged();
  if (!fx) Instruments.moved(track);
  draw();
}
// (While recording, moving a control writes its curve instead.)
const writes = (fx) => state.recording && source && fx && streamable(fx);
let taken = false;
document.addEventListener('input', (event) => {
  const el = event.target;
  if (!el.closest) return;
  if (el.dataset.volume !== undefined) {
    const track = state.tracks.find((t) => String(t.id) === el.dataset.volume), curve = track && volumeCurve(track);
    if (curve && takeOver(curve.entry)) taken = true;
    return;
  }
  const row = el.closest('.autoable');
  if (row && row.autoSpec && !writes(row.autoSpec.fx) && takeOver(entryOf(row))) taken = true;
}, true);
// (The lanes are made again once the hand lets go, to show Re-enable.)
const handOff = () => { handOn = null; if (taken) { taken = false; setTimeout(() => { lanes(); audioChanged(); }, 0); } };
document.addEventListener('change', handOff);
document.addEventListener('pointerup', handOff, true);
document.addEventListener('pointercancel', handOff, true);
document.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.target.closest) return;
  const row = event.target.closest('.autoable');
  const knob = event.target.closest('.knob, input[type=range], .cloudKnob');
  if (!knob) return;
  handOn = row || knob.parentNode;
  // (A dial with no slider behind it says nothing when turned, so touching it takes over.)
  if (row && row.autoSpec && knob.classList.contains('cloudKnob') && takeOver(entryOf(row))) taken = true;
}, true);
// (Devices made again while stopped show their curves at once.)
new MutationObserver((changes) => {
  if (changes.some((c) => [...c.addedNodes].some((n) => n.nodeType === 1 && (n.matches('.autoable, .device') || n.querySelector('.autoable'))))) Frame.ask(follow);
}).observe(document.body, { childList: true, subtree: true });

// The knob at a lane's head: it turns with the curve, and turning it takes over.
function laneKnob(track, fx, entry, now) {
  const input = make('input', { type: 'range', min: 0, max: 1, step: 0.001, title: `${entry.label}: turns with the curve; drag to set it by hand` });
  input.value = normal(entry, drawnAuto(entry) && !entry.off ? DSP.autoValues([entry], source ? position() : state.cursor)[entry.key] : now());
  input.knobDefault = Number(input.value);
  const rowNow = () => [...document.querySelectorAll('.autoable')].find((r) => r.autoSpec && entryOf(r) === entry);
  input.oninput = () => {
    takeOver(entry);
    const u = Number(input.value);
    let v = entry.log && entry.min > 0 ? entry.min * (entry.max / entry.min) ** u : entry.min + u * (entry.max - entry.min);
    if (entry.step) v = Number((Math.round(v / entry.step) * entry.step).toFixed(6));
    if (entry.key.startsWith('knob:')) {
      const [, id, key] = entry.key.split(':'), patch = fx ? fx.params.patch : track.patch, m = patch && patch.modules.find((x) => x.id === id);
      if (m) m.params[key] = v;
    } else if (fx) {
      const keys = entry.key.split('.'), last = keys.pop(), to = keys.reduce((o, k) => (o ? o[k] : undefined), fx.params);
      if (to) to[last] = v;
    } else {
      // An instrument's setting is set through its own control (shown first, if it isn't).
      if (!rowNow()) { state.selected = track; showChain(); }
      const row = rowNow(), own = row && row.querySelector('input[type=range], input[type=number]');
      if (own) {
        showOn(row, v, entry);
        own.dispatchEvent(new Event('input', { bubbles: true }));
        own.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
    const row = rowNow();
    if (row) showOn(row, v, entry);
    audioChanged();
  };
  input.onchange = () => { lanes(); if (fx) showChain(); else Instruments.moved(track); audioChanged(); };
  return input;
}

// ---------------------------------------------------------------------- record
state.recording = false;
let recording = null; // the stretch of one curve being written
$('recAuto').onclick = () => {
  state.recording = !state.recording;
  $('recAuto').className = state.recording ? 'on' : '';
  recording = null;
  status(state.recording ? 'Recording: press Play, then play keys or pads, or move a Gain, Clipper, Trash, Delay or Reverb control.' : 'Recording off.');
};

function recordAuto(track, fx, key, value) {
  if (!state.recording || !source || !streamable(fx)) return;
  const known = (fx.auto || []).some((a) => a.key === key), entry = curveFor(fx, key), now = Math.round(position());
  // A new stretch starts with a new setting, or when the loop has gone round.
  if (!recording || recording.entry !== entry || now < recording.last - state.sr / 2) recording = { entry, start: now, last: now, v: null, own: [] };
  const v = curveHeight(entry, value);
  if (recording.v === null || now - recording.last > state.sr * 0.02 || Math.abs(v - recording.v) > 0.005) {
    // What was on the curve where this take has passed is replaced; the take's own points stay.
    entry.points = entry.points.filter((p) => p[0] < recording.start || p[0] > now || recording.own.includes(p));
    const point = [now, v];
    recording.own.push(point);
    entry.points.push(point);
    entry.points.sort((a, b) => a[0] - b[0]);
    recording.last = now;
    recording.v = v;
  }
  if (!known || !track.autoOpen) { track.autoOpen = true; lanes(); }
}
function endRecording() { recording = null; }
