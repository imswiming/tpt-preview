// The band curve editor: a stack of volume-over-time curves, one per frequency range,
// for a chosen window. Curves can be moved, stretched, turned up and redrawn.
'use strict';

const curves = {
  region: null, // { start, end, bands: [edit per range] }
  parts: null, // the window split into ranges, before any edit
  source: null, // the audio `parts` came from
  selected: -1,
  mode: 'move',
  sums: [], // per range: { was, now } running energy, for quick levels at any zoom
  shown: [], // per range: the dB values last drawn, one per column
};
const REACH = 1.25; // curves run a quarter past the window, to show what moved later
const FLOOR = -66; // dB at a curve's baseline
const MAX_WINDOW_S = 10;

const bandCount = DSP.SPLITS.length + 1;
const hz = (f) => (f >= 1000 ? `${+(f / 1000).toFixed(1)}k` : `${Math.round(f)}`);
const bandName = (n) => (n === 0 ? `below ${hz(DSP.SPLITS[0])} Hz`
  : n === bandCount - 1 ? `above ${hz(DSP.SPLITS[n - 1])} Hz`
    : `${hz(DSP.SPLITS[n - 1])}–${hz(DSP.SPLITS[n])} Hz`);
const bandColour = (n, alpha = 1) => `hsla(${Math.round((n / bandCount) * 290)}, 85%, 62%, ${alpha})`;

// Lows at the bottom. Curves rise over the rows above, like a mountain range.
// The ranges from 50 to 200 Hz get rows two and a half times as tall.
const rowSize = Array.from({ length: bandCount }, (_, n) =>
  (DSP.SPLITS[n - 1] >= 50 && DSP.SPLITS[n] <= 200 ? 2.5 : 1));
const rowsBelow = rowSize.map((_, n) => rowSize.slice(0, n).reduce((a, b) => a + b, 0));
const rowUnit = (h) => h / (rowSize.reduce((a, b) => a + b, 0) + 3.5);
const rowGap = (h, n) => rowUnit(h) * rowSize[n];
const baseline = (n, h) => h - rowUnit(h) * (rowsBelow[n] + 0.6);
const peakHeight = (h, n) => rowUnit(h) * (rowSize[n] > 1 ? 4.5 : 3.2);
const heightOf = (db, h, n) => Math.max(0, (db - FLOOR) / -FLOOR) * peakHeight(h, n);
const windowLength = () => curves.region.end - curves.region.start;

async function chooseWindow(start, end) {
  if (!state.tracks.length) return;
  await settled();
  start = Math.max(0, Math.round(start));
  end = Math.min(length(), Math.round(end), start + MAX_WINDOW_S * state.sr);
  if (end - start < 0.02 * state.sr) return;
  const same = state.regions.find((r) => r.start === start && r.end === end);
  curves.region = same || flatRegion(start, end);
  curves.source = null;
  curves.selected = -1;
  $('curvesPanel').hidden = false;
  const step = rulerStep($('ruler').clientWidth);
  $('curvesTitle').textContent = `Beat ${beatText(start, Math.min(step, 0.25))} to ${beatText(end, Math.min(step, 0.25))}`;
  showCurveControls();
  showSmooth();
  state.selection = [start, end];
  // Zoom to the window; the usual zoom controls work from there.
  setView(start - (end - start) * 0.05, (end - start) * 1.15);
  made.parts = null;
  audioChanged(); // the engine splits the window into its ranges
}

// Take up the engine's split of the window when the audio feeding it has changed.
function measureCurves() {
  if (!curves.region || !made.parts) return false;
  if (curves.source === made.parts) return true;
  curves.source = curves.parts = made.parts;
  for (let n = 0; n < bandCount; n++) measureBand(n);
  return true;
}

const BLOCK = 16;

// Running total of energy, in blocks of samples.
function runningEnergy(x) {
  const sum = new Float64Array(Math.ceil(x.length / BLOCK) + 1);
  for (let i = 0; i < x.length; i++) sum[((i / BLOCK) | 0) + 1] += x[i] * x[i];
  for (let i = 1; i < sum.length; i++) sum[i] += sum[i - 1];
  return sum;
}

function measureBand(n) {
  const x = curves.parts[n];
  const edit = curves.region.bands[n];
  const smooth = curves.region.smooth || 0;
  const changed = edit.shiftMs || edit.stretch !== 1 || edit.gainDb || edit.curve || smooth;
  const was = runningEnergy(x);
  const now = changed ? runningEnergy(DSP.editBand(x, edit, state.sr, n, Math.round(windowLength() * REACH), smooth)) : was;
  curves.sums[n] = { was, now };
}

// The level in each of `columns` across the view, at the same times as the waveform.
function levelsInView(sum, columns, n) {
  const step = state.view.length / columns;
  // Average at least a whole cycle of the range's lowest note (and 2 ms), or the
  // curve follows each swing of a low note instead of its volume.
  const least = state.sr * Math.max(0.002, 1 / (DSP.SPLITS[n - 1] || 30));
  return Array.from({ length: columns }, (_, p) => {
    const middle = state.view.start + (p + 0.5) * step - curves.region.start;
    const half = Math.max(step, least) / 2;
    const a = Math.max(0, Math.round((middle - half) / BLOCK)), b = Math.min(sum.length - 1, Math.round((middle + half) / BLOCK) + 1);
    if (b <= a || middle < 0) return FLOOR;
    return 10 * Math.log10((sum[b] - sum[a]) / ((b - a) * BLOCK) + 1e-9);
  });
}

const drawCurves = () => Frame.ask(curvesNow);
function curvesNow() {
  if ($('curvesPanel').hidden || !measureCurves() || !Frame.visible($('curves'), drawCurves)) return;
  const { g, w, h, ratio } = fit($('curves'));
  if (!w) return;
  const columns = Math.max(1, Math.round(w / (ratio * 2)));
  const xAt = (p) => ((p + 0.5) / columns) * w;
  const from = xOf(curves.region.start, w), to = xOf(curves.region.end, w);
  g.fillStyle = 'rgba(76, 194, 255, .06)';
  g.fillRect(from, 0, to - from, h);
  // The waveform, faint, exactly as the lanes above place it.
  if (made.heard) wave(g, made.heard[0], w, h, 'rgba(160, 170, 185, .22)');
  const path = (values, n) => {
    const base = baseline(n, h);
    g.beginPath();
    g.moveTo(0, base);
    values.forEach((db, p) => g.lineTo(xAt(p), base - heightOf(db, h, n)));
    g.lineTo(w, base);
  };
  // Back (highs) first, so the lows stand in front.
  for (let n = bandCount - 1; n >= 0; n--) {
    const on = n === curves.selected;
    curves.shown[n] = levelsInView(curves.sums[n].now, columns, n);
    path(curves.shown[n], n);
    g.fillStyle = 'rgba(20, 22, 26, .6)';
    g.fill();
    g.fillStyle = bandColour(n, on ? 0.35 : 0.12);
    g.fill();
    g.strokeStyle = bandColour(n);
    g.lineWidth = (on ? 2.5 : 1) * ratio;
    g.stroke();
  }
  if (curves.selected >= 0) {
    // Where the chosen range was before it was edited.
    path(levelsInView(curves.sums[curves.selected].was, columns, curves.selected), curves.selected);
    g.strokeStyle = '#fff';
    g.lineWidth = ratio;
    g.setLineDash([4 * ratio, 4 * ratio]);
    g.stroke();
    g.setLineDash([]);
  }
  g.lineWidth = 1;
  g.font = `${10 * ratio}px system-ui`;
  for (let n = 0; n < bandCount; n++) {
    const label = bandName(n), y = baseline(n, h) - 2;
    g.fillStyle = 'rgba(20, 22, 26, .75)';
    g.fillRect(2, y - 9 * ratio, g.measureText(label).width + 4, 11 * ratio);
    g.fillStyle = n === curves.selected ? '#fff' : bandColour(n);
    g.fillText(label, 4, y);
  }
  marks(g, w, h);
}

function showCurveControls() {
  const edit = curves.region && curves.region.bands[curves.selected];
  document.querySelectorAll('.bandEdit').forEach((el) => { el.hidden = !edit; });
  $('curveBand').value = curves.selected;
  if (!edit) return;
  $('curveShift').value = Math.round(edit.shiftMs);
  $('curveShiftKnob').value = edit.shiftMs;
  $('curveShiftKnob').parentElement.querySelector('output').textContent = `${Math.round(edit.shiftMs)} ms`;
  $('curveStretch').value = Math.round(edit.stretch * 100);
  $('curveGain').value = edit.gainDb.toFixed(1);
}

// Smooths the volume curve of every range in the window together.
const showSmooth = () => {
  const smooth = curves.region ? curves.region.smooth || 0 : 0;
  $('curveSmooth').value = smooth;
  $('curveSmooth').parentElement.querySelector('output').textContent = `${Math.round(smooth * 100)}%`;
};
// All the ranges are measured again for the picture: a few at a time, so as not to hold the page up.
let measuring = 0;
function smoothNow() {
  const mine = ++measuring;
  let n = 0;
  const some = () => {
    if (mine !== measuring || !curves.region || !curves.parts) return; // moved on: start again
    for (const began = performance.now(); n < bandCount && performance.now() - began < 25;) measureBand(n++);
    drawCurves();
    if (n < bandCount) setTimeout(some, 0);
  };
  some();
}
function smoothChanged(done) {
  if (!curves.region || !curves.parts) return;
  curves.region.smooth = Number($('curveSmooth').value);
  showSmooth();
  keepRegion();
  if (done) {
    Frame.done(smoothNow);
    curveChanged(true, -1);
    smoothNow();
  } else Frame.ask(smoothNow);
}
$('curveSmooth').oninput = () => {
  smoothChanged(false);
  live(audioChanged);
};
$('curveSmooth').onchange = () => smoothChanged(true);

// A window is an edit only while it changes something: curves put back flat cost nothing.
function keepRegion() {
  const at = state.regions.indexOf(curves.region);
  if (!DSP.bandEdited(curves.region)) { if (at >= 0) state.regions.splice(at, 1); } else if (at < 0) state.regions.push(curves.region);
  showBandCount();
}
const flatRegion = (start, end) => ({ start, end, smooth: 0, bands: Array.from({ length: bandCount }, DSP.emptyBand) });
function showBandCount() {
  const n = state.regions.filter(DSP.bandEdited).length;
  for (const id of ['curveRemoveAll', 'bandsRemoveAll']) {
    $(id).hidden = !n;
    $(id).textContent = `Remove all band edits (${n})`;
  }
}
// Called on every change: flat windows (older sessions kept them) are dropped, and the editor is
// kept pointing at what is there after an undo.
function bandsSync() {
  if (!state.regions.every(DSP.bandEdited)) state.regions = state.regions.filter(DSP.bandEdited);
  showBandCount();
  const was = curves.region;
  if (!was) return;
  const now = state.regions.find((r) => r.start === was.start && r.end === was.end)
    || (DSP.bandEdited(was) ? flatRegion(was.start, was.end) : was);
  if (now === was) return;
  curves.region = now;
  showCurveControls();
  showSmooth();
  smoothNow();
  drawCurves();
}
function removeAllBands() {
  if (!state.regions.length) return;
  state.regions = [];
  bandsSync();
  audioChanged();
  draw();
  status('Band edits removed. Undo brings them back.');
}
$('curveRemoveAll').onclick = removeAllBands;
$('bandsRemoveAll').onclick = removeAllBands;

// Redraw one range while it is dragged; rebuild the audio when `done`.
const curvesDirty = new Set();
function measureDirty() {
  Frame.done(measureDirty);
  curvesDirty.forEach(measureBand);
  curvesDirty.clear();
  drawCurves();
}
function curveChanged(done, n = curves.selected) {
  keepRegion();
  if (n >= 0) curvesDirty.add(n);
  showCurveControls();
  if (done) {
    measureDirty();
    audioChanged();
    draw();
  } else Frame.ask(measureDirty);
}

const limitTo = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

$('curves').onpointerdown = (down) => {
  if (!measureCurves()) return;
  const canvas = $('curves');
  const box = canvas.getBoundingClientRect();
  const at = (e) => ({ x: e.clientX - box.left, y: e.clientY - box.top });
  const first = at(down);
  // The range whose baseline is just under the pointer.
  let n = 0;
  while (n < bandCount - 1 && first.y <= baseline(n, box.height)) n++;
  // Dragging with a range already chosen keeps it, even over its neighbours.
  const keep = curves.selected >= 0 && first.y <= baseline(curves.selected, box.height) + 4
    && first.y >= baseline(curves.selected, box.height) - peakHeight(box.height, curves.selected) - 4;
  if (!keep) curves.selected = n;
  showCurveControls();
  drawCurves();
  const edit = curves.region.bands[curves.selected];
  const begin = { ...edit };
  const seconds = state.view.length / state.sr; // across the canvas
  let moved = false, lastPoint = null;

  const paint = (p) => {
    const sample = state.view.start + (p.x / box.width) * state.view.length;
    const point = Math.floor(((sample - curves.region.start) / windowLength()) * DSP.CURVE_POINTS);
    if (point < 0 || point >= DSP.CURVE_POINTS) return;
    edit.curve = edit.curve || new Array(DSP.CURVE_POINTS).fill(0);
    // The level under the pointer, against what this moment has without any drawing.
    const height = baseline(curves.selected, box.height) - p.y;
    const want = FLOOR + limitTo(height / peakHeight(box.height, curves.selected), 0, 1) * -FLOOR;
    const shown = curves.shown[curves.selected];
    const column = limitTo(Math.floor((p.x / box.width) * shown.length), 0, shown.length - 1);
    const has = shown[column] - edit.curve[point];
    const gain = has < FLOOR ? 0 : limitTo(want - has, -60, 24);
    const from = lastPoint === null ? point : lastPoint;
    const old = edit.curve[from];
    for (let i = Math.min(from, point); i <= Math.max(from, point); i++) {
      edit.curve[i] = from === point ? gain : old + (gain - old) * ((i - from) / (point - from));
    }
    lastPoint = point;
  };

  canvas.setPointerCapture(down.pointerId);
  canvas.onpointermove = (e) => {
    const now = at(e), dx = now.x - first.x, dy = now.y - first.y;
    if (!moved && Math.hypot(dx, dy) < 3) return;
    moved = true;
    if (curves.mode === 'move') edit.shiftMs = limitTo(begin.shiftMs + (dx / box.width) * seconds * 1000, -1000, 2000);
    else if (curves.mode === 'stretch') edit.stretch = limitTo(begin.stretch * 2 ** (dx / (box.width / 3)), 0.25, 4);
    else if (curves.mode === 'volume') edit.gainDb = limitTo(begin.gainDb - dy / 4, -60, 24);
    else paint(now);
    curveChanged(false);
    live(audioChanged);
  };
  canvas.onpointerup = () => {
    canvas.onpointermove = canvas.onpointerup = null;
    if (curves.mode === 'draw' && !moved) paint(first);
    if (moved || curves.mode === 'draw') curveChanged(true);
  };
};

for (let n = bandCount - 1; n >= 0; n--) $('curveBand').add(new Option(bandName(n), n));
$('curveBand').add(new Option('Click a curve', -1), 0);
$('curveBand').value = -1;
$('curveBand').onchange = () => {
  curves.selected = Number($('curveBand').value);
  showCurveControls();
  drawCurves();
};
document.querySelectorAll('[data-curve]').forEach((b) => {
  b.onclick = () => {
    curves.mode = b.dataset.curve;
    document.querySelectorAll('[data-curve]').forEach((o) => { o.className = o === b ? 'on' : ''; });
  };
});
for (const [id, key, lo, hi, scale] of [['curveShift', 'shiftMs', -1000, 2000, 1], ['curveStretch', 'stretch', 25, 400, 0.01],
  ['curveGain', 'gainDb', -60, 24, 1]]) {
  $(id).onchange = () => {
    const edit = curves.region && curves.region.bands[curves.selected];
    if (!edit) return;
    edit[key] = limitTo(Number($(id).value) || 0, lo, hi) * scale;
    curveChanged(true);
  };
}
// The shift slider edits the chosen range only; each range keeps its own value.
$('curveShiftKnob').oninput = () => {
  const edit = curves.region && curves.region.bands[curves.selected];
  if (!edit) return;
  edit.shiftMs = Number($('curveShiftKnob').value);
  curveChanged(false);
  live(audioChanged);
};
$('curveShiftKnob').onchange = () => curveChanged(true);
const shiftToZero = () => {
  const edit = curves.region && curves.region.bands[curves.selected];
  if (!edit) return;
  edit.shiftMs = 0;
  curveChanged(true);
};
$('curveShiftKnob').ondblclick = shiftToZero;
$('curveShiftZero').onclick = shiftToZero;
$('curveReset').onclick = () => {
  if (curves.selected < 0) return;
  curves.region.bands[curves.selected] = DSP.emptyBand();
  curveChanged(true);
};
$('curveResetAll').onclick = () => {
  if (!curves.region) return;
  curves.region.bands = curves.region.bands.map(DSP.emptyBand);
  curves.region.smooth = 0;
  showSmooth();
  curveChanged(true, -1);
  smoothNow();
};
$('curveClose').onclick = () => {
  $('curvesPanel').hidden = true;
  state.selection = null;
  draw();
};
$('curvesOpen').onclick = () => chooseWindow(state.view.start, state.view.start + state.view.length);

// Dragging along the output waveform picks the window.
$('output').onpointerdown = (down) => {
  if (!state.tracks.length) return;
  const canvas = $('output'), from = snapAt(canvas, down);
  let to = from;
  canvas.setPointerCapture(down.pointerId);
  canvas.onpointermove = (e) => {
    to = snapAt(canvas, e);
    state.selection = [Math.min(from, to), Math.max(from, to)];
    draw();
  };
  canvas.onpointerup = () => {
    canvas.onpointermove = canvas.onpointerup = null;
    if (Math.abs(to - from) > state.view.length / 100) chooseWindow(Math.min(from, to), Math.max(from, to));
    else {
      state.selection = null;
      state.cursor = Math.max(0, from);
      if (source) play(state.cursor);
      else draw();
    }
  };
};
window.addEventListener('resize', drawCurves);
