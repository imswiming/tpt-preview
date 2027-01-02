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
    if (entry && entry.off) menu.prepend(make('button', { textContent: 'Re-enable automation', onclick: () => { closeModMenu(); menu.remove(); followAgain(fx, track, entry); } }));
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
  const how = 'Automation is drawn over the track: click to add a point, drag to move, double-click to remove; drag clips by their title bars. Right-click any knob or switch to automate it.';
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
      if (c.entry.off) tools.append(make('button', { className: 'reenable', textContent: '↺', title: 'Re-enable: follow the curve again', onclick: () => followAgain(c.fx, track, c.entry) }));
    } else {
      const a = it.get();
      tools.append(make('button', { textContent: it.words[a.val ? 0 : 1], title: `What the switch is inside the blocks. Click to turn that round.`, onclick: () => OnOff.flip(it) }));
      if (a.off) tools.append(make('button', { className: 'reenable', textContent: '↺', title: 'Re-enable: follow the blocks again', onclick: () => OnOff.enable(it) }));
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

// Lays the chosen automation over a track's lane (`base` is its picture).
function autoOverlay(track, lane, base) {
  if (!track.autoOpen || track.fold) return;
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
    const { entry, now } = chosen.curve;
    canvas.title = `${chosen.label}: click to add a point, drag to move, double-click to remove`;
    const head = lane.querySelector('.autoHead');
    autoCanvases.set(canvas, { track, entry, now, others, over: true, readout: head?.querySelector('.readout'), knob: head?.querySelector('input') });
    editCurve(canvas, entry);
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
      row.querySelector('.what').append(close);
      laneHeight(row, row.querySelector('canvas'), onoff.get());
      panel.append(row);
      continue;
    }
    const { fx, entry, name, now } = curve;
    const readout = make('span', { className: 'readout' });
    const again = entry.off ? make('button', { className: 'reenable', textContent: 'Re-enable', title: 'It was set by hand: follow the curve again', onclick: () => followAgain(fx, track, entry) }) : '';
    const what = make('div', { className: 'what' }, make('b', {}, `${name} · ${entry.label}`), laneKnob(track, fx, entry, now), readout, again, close);
    const canvas = make('canvas', { title: 'Time runs along the same scale as the track above' });
    canvas.dataset.auto = '1';
    autoCanvases.set(canvas, { track, entry, readout, now, knob: what.querySelector('input') });
    editCurve(canvas, entry);
    const row = make('div', { className: 'autoRow' }, what, canvas);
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
` }));

function editCurve(canvas, entry) {
  const place = (event) => {
    const box = canvas.getBoundingClientRect();
    return { box, at: Math.max(0, Math.min(length(), snapAt(canvas, event))), v: Math.min(1, Math.max(0, 1 - (event.clientY - box.top - PAD) / (box.height - 2 * PAD))) };
  };
  const hitAt = (event) => {
    const { box } = place(event);
    let best = null, near = 10;
    for (const p of entry.points) {
      const x = ((p[0] - state.view.start) / state.view.length) * box.width, y = box.height - PAD - p[1] * (box.height - 2 * PAD);
      const d = Math.hypot(x - (event.clientX - box.left), y - (event.clientY - box.top));
      if (d < near) { near = d; best = p; }
    }
    return best;
  };
  canvas.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    let point = hitAt(event);
    if (!point) {
      const { at, v } = place(event);
      point = [at, v];
      entry.points.push(point);
      entry.points.sort((a, b) => a[0] - b[0]);
    }
    canvas.setPointerCapture(event.pointerId);
    const move = (e) => {
      const { at, v } = place(e);
      point[0] = at;
      point[1] = v;
      entry.points.sort((a, b) => a[0] - b[0]);
      audioChanged();
      draw();
    };
    canvas.onpointermove = move;
    canvas.onpointerup = () => { canvas.onpointermove = canvas.onpointerup = null; audioChanged(); draw(); };
    audioChanged();
    draw();
  };
  canvas.ondblclick = (event) => {
    const point = hitAt(event);
    if (!point) return;
    entry.points.splice(entry.points.indexOf(point), 1);
    audioChanged();
    draw();
  };
  canvas.oncontextmenu = (event) => { event.preventDefault(); canvas.ondblclick(event); };
}

function drawAuto() {
  OnOff.draw();
  follow();
  for (const [canvas, { entry, readout, now, knob, over, others }] of autoCanvases) {
    if (!canvas.isConnected) { autoCanvases.delete(canvas); continue; }
    const { g, w, h, ratio } = fit(canvas), pad = PAD * ratio;
    const yOf = (v) => h - pad - v * (h - 2 * pad), xs = (at) => xOf(at, w);
    const line = (points, flat) => {
      g.beginPath();
      if (!points.length) { g.moveTo(0, yOf(flat)); g.lineTo(w, yOf(flat)); return; }
      g.moveTo(0, yOf(points[0][1]));
      for (const [at, v] of points) g.lineTo(xs(at), yOf(v));
      g.lineTo(w, yOf(points[points.length - 1][1]));
    };
    if (over) {
      g.fillStyle = 'rgba(10, 12, 16, .35)'; // the clips under it, dimmed
      g.fillRect(0, 0, w, h);
      // The other automated settings, faintly.
      g.globalAlpha = 0.25;
      g.lineWidth = ratio;
      for (const other of others()) {
        if (other.curve) { g.strokeStyle = '#ffd08a'; line(other.curve.entry.points, normal(other.curve.entry, other.curve.now())); g.stroke(); }
        else { g.fillStyle = '#ff9d2e'; for (const [from, to] of other.onoff.get()?.blocks || []) g.fillRect(xs(from), h - 5 * ratio, Math.max(1, xs(to) - xs(from)), 5 * ratio); }
      }
      g.globalAlpha = 1;
      if (entry.points.length) {
        g.fillStyle = entry.off ? 'rgba(107, 115, 128, .25)' : 'rgba(255, 157, 46, .25)';
        line(entry.points, 0);
        g.lineTo(w, h);
        g.lineTo(0, h);
        g.fill();
      }
    } else {
      g.fillStyle = '#262b33';
      for (const v of [0, 0.5, 1]) g.fillRect(0, yOf(v), w, 1);
    }
    if (!entry.points.length) {
      // No curve yet: the setting as it stands, until a point is added.
      g.strokeStyle = over ? '#ff9d2e' : '#6b7380';
      g.lineWidth = ratio;
      g.setLineDash([6, 4]);
      line([], normal(entry, now()));
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = over ? '#ffd08a' : '#6b7380';
      g.font = `${11 * ratio}px system-ui`;
      g.fillText(`Click to add a point${over ? `: ${entry.label}` : ''}`, 8 * ratio, 14 * ratio);
    } else {
      g.strokeStyle = entry.off ? '#6b7380' : '#ff9d2e';
      g.lineWidth = 2 * ratio;
      line(entry.points);
      g.stroke();
      g.lineWidth = 1;
      g.fillStyle = '#ffd08a';
      for (const [at, v] of entry.points) {
        g.beginPath();
        g.arc(xs(at), yOf(v), 4 * ratio, 0, 2 * Math.PI);
        g.fill();
      }
    }
    g.fillStyle = '#fff';
    g.fillRect(xs(source ? position() : state.cursor), 0, 1, h);
    // What the setting is at the playback bar.
    const value = DSP.autoValues([entry], source ? position() : state.cursor)[entry.key];
    if (readout) readout.textContent = `${Number(Number(value === undefined ? now() : value).toFixed(2))}${entry.unit || ''}`;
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
      if (followed.has(row)) { followed.delete(row); if (!entry || !entry.off) { const v = storedOf(row, entry || { key: row.autoSpec.spec.key || row.autoSpec.spec }); if (v !== undefined) showOn(row, v, entry || { min: 0, max: 1 }); } }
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
  status(`${entry.label} is yours: use Re-enable in its lane, or right-click it, to follow the curve again.`);
  return true;
}
function followAgain(fx, track, entry) {
  delete entry.off;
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
  const v = normal(entry, value);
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
