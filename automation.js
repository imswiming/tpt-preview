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
    menu.prepend(make('button', { textContent: 'Create automation', onclick: () => { menu.remove(); createAutomation(track, fx, spec); } }));
  }, 0);
}, true);

// "Create automation": the curve's lane under the track, opened and brought into view.
function createAutomation(track, fx, spec) {
  const entry = curveFor(fx, spec, track);
  track.autoOpen = true;
  entry.folded = false;
  lanes();
  for (const [canvas, drawn] of autoCanvases) if (canvas.isConnected && drawn.entry === entry) canvas.scrollIntoView({ block: 'nearest' });
  status(`Automation for ${entry.label} is under ${track.name}: click the line to add points.`);
}

// The track's volume knob is automated with a Gain effect at the end of its chain.
function automateVolume(track) {
  let fx = track.fx.find((f) => f.type === 'gain' && (f.auto || []).some((a) => a.key === 'db'));
  if (!fx) { fx = newEffect('gain'); track.fx.push(fx); chainChanged(); }
  createAutomation(track, fx, 'db');
}

// The button in a track's header that opens its curves under it.
function autoToggle(track) {
  const open = !!track.autoOpen, curves = curvesOf(track), count = curves.length + OnOff.count(track);
  const usable = track.fx.filter((fx) => automatable(track, fx) && Engine.FX[fx.type].controls.length);
  // (How it works is only said on hover.)
  const how = usable.length ? 'In a curve: click to add a point, drag to move, double-click a point to remove.'
    : 'Right-click any knob of an effect or the instrument to create its curve.';
  const fold = make('button', { className: 'autoToggle', textContent: `${open ? '▾' : '▸'} Auto${count ? ` (${count})` : ''}`, title: `Automation: fold the curves under the track open or shut. ${how}` });
  fold.onclick = () => {
    track.autoOpen = !track.autoOpen;
    lanes();
    if (track.autoOpen && !usable.length && !count) status(how);
  };
  return fold;
}

// The curves themselves, under the track; nothing while they are shut.
function autoPanel(track) {
  const curves = curvesOf(track);
  const usable = track.fx.filter((fx) => automatable(track, fx) && Engine.FX[fx.type].controls.length);
  if (!track.autoOpen || !(usable.length || curves.length || OnOff.count(track))) return '';
  const panel = make('div', { className: 'autoPanel' });
  if (usable.length) {
    const bar = make('div', { className: 'autoBar' });
    panel.append(bar);
    const add = make('select', { title: 'Choose a setting to move over time' });
    add.add(new Option('＋ Add a curve for…', ''));
    for (const fx of usable) {
      for (const [key, label] of Engine.FX[fx.type].controls) {
        if (!(fx.auto || []).some((a) => a.key === key)) add.add(new Option(`${Engine.FX[fx.type].name} · ${label}`, `${track.fx.indexOf(fx)}:${key}`));
      }
    }
    add.onchange = () => {
      if (!add.value) return;
      const [index, key] = add.value.split(':');
      curveFor(track.fx[Number(index)], key);
      lanes();
    };
    bar.append(add);
  }
  for (const { fx, entry, list, name, now } of curves) {
    const readout = make('span', { className: 'readout' });
    const remove = make('button', { textContent: '✕', title: 'Remove this curve', onclick: () => {
      list.splice(list.indexOf(entry), 1);
      lanes();
      audioChanged();
      if (!fx) Instruments.moved(track);
    } });
    // Each curve also folds on its own, to just its name.
    const folded = !!entry.folded;
    const one = make('button', { textContent: folded ? '▸' : '▾', title: folded ? 'Show this curve' : 'Fold this curve away', onclick: () => { entry.folded = !folded; lanes(); } });
    const title = make('b', {}, one, ` ${name} · ${entry.label}`);
    if (folded) { panel.append(make('div', { className: 'autoRow folded' }, make('div', { className: 'what' }, title))); continue; }
    const what = make('div', { className: 'what' }, title, readout, remove);
    const canvas = make('canvas', { title: 'Time runs along the same scale as the track above' });
    canvas.dataset.auto = '1';
    autoCanvases.set(canvas, { track, entry, readout, now });
    editCurve(canvas, entry);
    panel.append(make('div', { className: 'autoRow' }, what, canvas));
  }
  panel.append(...OnOff.rows(track));
  return panel;
}

function editCurve(canvas, entry) {
  const place = (event) => {
    const box = canvas.getBoundingClientRect();
    return { box, at: Math.max(0, Math.min(length(), sampleAt(canvas, event))), v: Math.min(1, Math.max(0, 1 - (event.clientY - box.top - PAD) / (box.height - 2 * PAD))) };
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
  for (const [canvas, { entry, readout, now }] of autoCanvases) {
    if (!canvas.isConnected) { autoCanvases.delete(canvas); continue; }
    const { g, w, h, ratio } = fit(canvas), pad = PAD * ratio;
    const yOf = (v) => h - pad - v * (h - 2 * pad), xs = (at) => xOf(at, w);
    g.fillStyle = '#262b33';
    for (const v of [0, 0.5, 1]) g.fillRect(0, yOf(v), w, 1);
    if (!entry.points.length) {
      // No curve yet: the setting as it stands, until a point is added.
      g.strokeStyle = '#6b7380';
      g.setLineDash([6, 4]);
      g.beginPath();
      g.moveTo(0, yOf(normal(entry, now())));
      g.lineTo(w, yOf(normal(entry, now())));
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = '#6b7380';
      g.font = `${11 * ratio}px system-ui`;
      g.fillText('Click to add a point', 8 * ratio, 14 * ratio);
    } else {
      g.strokeStyle = '#ff9d2e';
      g.lineWidth = 2 * ratio;
      g.beginPath();
      g.moveTo(0, yOf(entry.points[0][1]));
      for (const [at, v] of entry.points) g.lineTo(xs(at), yOf(v));
      g.lineTo(w, yOf(entry.points[entry.points.length - 1][1]));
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
    readout.textContent = `${Number(Number(value === undefined ? now() : value).toFixed(2))}${entry.unit || ''}`;
  }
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
