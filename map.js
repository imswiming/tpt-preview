// The chain map: the mix as modules joined by cables on a canvas like patch mode's, every track's
// chain side by side, so a track's sound can split into paths, meet again, and loop back on itself.
// The audio follows track.wires
// (see Engine.FX.map). Where the modules sit is track.mapAt.
'use strict';

let mapOpen = false;
let mapPick = null; // { fx: id } or { wire } — what is selected on the map
let mapRoom = null; // { id, from, to }: a module just put into a cable, which the others make way for

const REPEATS = [1, 2, 3, 4, 6, 8, 16, 0]; // 0 is for ever
const newId = () => `f${Math.random().toString(36).slice(2, 8)}`;

// Whether `from` leads to `to` along wires that are not loops.
function leadsTo(wires, from, to) {
  const seen = new Set([from]);
  for (const id of seen) for (const w of wires) if (!w.back && w.from === id) seen.add(w.to);
  return seen.has(to);
}

// Keeps the wires right after effects are added or removed anywhere: a new one goes last, just
// before the output, and what fed a removed one feeds what it fed.
function tidyWires(track) {
  if (!track.wires) return;
  const ids = new Set(['in', 'out', ...track.fx.map((f) => f.id).filter(Boolean)]);
  const gone = new Set(track.wires.flatMap((w) => [w.from, w.to]).filter((id) => !ids.has(id)));
  for (const id of gone) {
    const ins = track.wires.filter((w) => w.to === id && !w.back), outs = track.wires.filter((w) => w.from === id);
    track.wires = track.wires.filter((w) => w.from !== id && w.to !== id);
    for (const a of ins) {
      for (const b of outs) {
        // A loop keeps its settings, now leaving from the box before.
        if (!track.wires.some((w) => w.from === a.from && w.to === b.to)) track.wires.push({ ...b, from: a.from, level: (a.level || 0) + (b.level || 0) });
      }
    }
  }
  for (const fx of track.fx.filter((f) => !f.id)) {
    fx.id = newId();
    track.wires.filter((w) => w.to === 'out').forEach((w) => { w.to = fx.id; });
    track.wires.push({ from: fx.id, to: 'out', level: 0 });
  }
  // A loop whose way round has been cut is an ordinary cable again.
  for (const w of track.wires) if (w.back && !leadsTo(track.wires, w.to, w.from)) { delete w.back; delete w.times; delete w.delayMs; }
}

// What the audio code is given: the effects in line, or all of them wired up as one.
function chainOf(track) {
  let chain = track.fx;
  if (track.wires) {
    tidyWires(track);
    chain = [{ type: 'map', on: true, params: { nodes: track.fx, wires: track.wires } }];
  }
  // (A mute that follows the song is worked at the end of the chain.)
  const mute = track.muteAuto;
  return DSP.autoLive(mute) ? [...chain, { type: 'onoff', on: true, params: {}, onAuto: mute }] : chain;
}

// The first time on the map, the chain is wired as it was: one after another.
function wireUp(track) {
  if (track.wires) { tidyWires(track); return; }
  track.fx.forEach((f) => { f.id = f.id || newId(); });
  const line = ['in', ...track.fx.map((f) => f.id), 'out'];
  track.wires = line.slice(1).map((to, i) => ({ from: line[i], to, level: 0 }));
}

// Where each module sits. Ones not placed yet go in columns by how far along the chain they are,
// as wide and as tall as the modules before them turn out to be.
function mapPlaces(track, sizes) {
  const at = (track.mapAt = track.mapAt || {});
  const depth = new Map([['in', 0]]);
  for (let pass = 0; pass <= track.fx.length; pass++) {
    for (const w of track.wires) if (!w.back && depth.has(w.from) && w.to !== 'out') depth.set(w.to, Math.max(depth.get(w.to) || 0, depth.get(w.from) + 1));
  }
  const ids = ['in', ...track.fx.map((f) => f.id)], last = Math.max(0, ...ids.map((id) => depth.get(id) || 1));
  depth.set('out', last + 1);
  ids.push('out');
  const width = (d) => Math.max(0, ...ids.filter((id) => (depth.get(id) ?? 1) === d).map((id) => sizes.get(id).w));
  const column = (d) => { let x = 30; for (let k = 0; k < d; k++) x += width(k) + 70; return x; };
  // (Rows keep the order they had on the old, small map.)
  const was = (id) => track.map?.[id]?.[1] ?? 0;
  for (const id of ids.slice().sort((a, b) => was(a) - was(b))) {
    if (at[id]) continue;
    const x = column(depth.get(id) ?? 1), size = sizes.get(id);
    let y = 30, over;
    const clash = () => ids.find((o) => o !== id && at[o] && at[o][0] < x + size.w && x < at[o][0] + sizes.get(o).w && at[o][1] < y + size.h + 16 && y < at[o][1] + sizes.get(o).h + 16);
    while ((over = clash())) y = at[over][1] + sizes.get(over).h + 24;
    at[id] = [x, y];
  }
  return at;
}

// After a module has gone into a cable: what the cable went on to (and everything from there
// rightwards) goes right, and anything still underneath goes down, so that nothing is covered.
function mapMakeRoom(track, sizes, { id, from, to }) {
  const GAP = 40, at = track.mapAt;
  const boxes = new Map(['in', ...track.fx.map((f) => f.id), 'out'].filter((k) => at[k]).map((k) => [k, { x: at[k][0], y: at[k][1], ...sizes.get(k) }]));
  const added = boxes.get(id), before = boxes.get(from), after = boxes.get(to);
  if (!added) return;
  if (before && after && after.x > before.x) {
    added.x = Math.max(added.x, before.x + before.w + GAP);
    const short = added.x + added.w + GAP - after.x, edge = after.x;
    if (short > 0) for (const b of boxes.values()) if (b !== added && b !== before && b.x >= edge) b.x += short;
  }
  const over = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const moved = [added];
  for (const b of [...boxes.values()].sort((a, c) => a.y - c.y)) {
    if (b === added) continue;
    let hit, under = false;
    while ((hit = moved.find((m) => over(m, b)))) { b.y = hit.y + hit.h + GAP / 2; under = true; }
    if (under) moved.push(b);
  }
  for (const [k, b] of boxes) at[k] = [Math.round(b.x), Math.round(b.y)];
}

const svg = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
};

// Each kind of effect has its colour, as the modules of patch mode do.
const MAP_HUES = [
  ['#4cd6d0', 'graph eq filter multifilter harmonics spectral blockfx bandsplit unmix'],
  ['#ffb454', 'compressor limiter maximiser multiband gain duck transient clipper sublevel'],
  ['#b08cff', 'reverb delayfx widener flanger resonator body formant'],
  ['#7ee28a', 'shifter fshift ridgeline vise'],
  ['#ff7a7a', 'trash glitch'],
];
const mapHue = (type) => MAP_HUES.find(([, list]) => list.split(' ').includes(type))?.[0] || '#6aa8ff';

const dbText = (db) => (db <= -60 ? 'off' : `${db > 0 ? '+' : ''}${db} dB`);
const loopText = (w) => `${w.times === 0 ? '∞' : `×${w.times}`} · ${dbText(w.level === undefined ? -6 : w.level)} · ${w.delayMs || 0} ms`;

// A cable from an output to an input; a loop dips underneath.
function cablePath([x1, y1], [x2, y2], back, under) {
  if (back) {
    const low = under || Math.max(y1, y2) + 74;
    return { d: `M${x1} ${y1} C${x1 + 60} ${y1} ${x1 + 60} ${low} ${x1} ${low} L${x2} ${low} C${x2 - 60} ${low} ${x2 - 60} ${y2} ${x2} ${y2}`, mid: [(x1 + x2) / 2, low] };
  }
  const bend = Math.max(36, Math.abs(x2 - x1) / 2);
  return { d: `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, mid: [(x1 + x2) / 2, (y1 + y2) / 2] };
}

// ---------------------------------------------------------------- the whole mix on one canvas
// Every track is a lane of its own, running beside the others: its source, its effects in order, and
// into the Mix, where the Master's chain takes it to the output. An instrument whose sounds have
// effects of their own fans out first: a branch for each such sound (and one for the rest together),
// meeting again ahead of the track's chain. A chain nobody has cabled stays a plain line (dragging a
// module along it reorders it); it is wired up the first time a cable is changed.

const mapView = { x: 20, y: 20, k: 1 };
let mapFocus = null; // the track to bring to the middle when the map next opens
const MAP_TOP = 30, MAP_GAP = 56;
// Global: every track at once. Track: one alone (mapTrack, or 'master'), and where it goes.
const MAP_MODE = 'tpt.mapMode';
let mapMode = 'global';
try { if (localStorage.getItem(MAP_MODE) === 'track') mapMode = 'track'; } catch { /* no storage */ }
let mapTrack = null, mapFit = false;
var mapMoving = false; // being panned or zoomed: the effects' pictures wait (see fxview.js)

const mapStyle = document.createElement('style');
mapStyle.textContent = `
  .mapWorld { inset: auto; left: 0; top: 0; width: 1px; height: 1px; transform-origin: 0 0; }
  .mapBoard { width: 1px; height: 1px; }
  .mapLane { position: absolute; border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--text) 3%, transparent); pointer-events: none; }
  .mapLane > b { position: absolute; left: 10px; top: 5px; font: 600 12px system-ui, sans-serif; color: var(--text); opacity: .75; white-space: nowrap; }
  .mapLane.current { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .mapLane.over { background: color-mix(in srgb, var(--accent) 14%, transparent); }
  .mapLane.quiet, .mapModule.quiet { opacity: .82; }
  .mapBoard .wire.quiet { opacity: .65; }
  .mapBar .modes { display: flex; } .mapBar .modes button { border-radius: 0; } .mapBar .modes button:first-child { border-radius: 5px 0 0 5px; } .mapBar .modes button:last-child { border-radius: 0 5px 5px 0; }
  /* The canvas and its grid each move as one picture: nothing on them is drawn again for a pan. */
  .mapScroll { background-image: none; }
  .mapGrid { position: absolute; left: 0; top: 0; pointer-events: none; will-change: transform; background-image: linear-gradient(#1d2026 1px, transparent 1px), linear-gradient(90deg, #1d2026 1px, transparent 1px); }
  .mapScroll.moving .mapWorld { will-change: transform; pointer-events: none; }
  .mapScroll.moving .mapWorld .flow { animation: none; display: none; }
  .mapScroll.moving .mapWorld .mapModule { box-shadow: none; }
  .device.patchModule.mapModule.end { width: 130px; min-width: 130px; }
  .mapModule.end .ms { display: flex; gap: 4px; padding: 2px 6px 5px; }
  .mapModule.end .ms button.on { background: var(--accent); color: #000; }
  .mapModule.end small { display: block; padding: 0 6px 4px; opacity: .7; }
  .device.patchModule.mapModule.mapDry { width: 190px; min-width: 190px; }
  .mapDry .chips { display: flex; flex-wrap: wrap; gap: 3px; padding: 3px 6px 6px; }
  .mapDry .chips button { font-size: 11px; padding: 1px 5px; }
  .mapDry .chips button.over { outline: 2px solid var(--accent); }
  .mapGroup { position: absolute; border: 1.5px solid var(--group); border-radius: 9px; background: color-mix(in srgb, var(--group) 10%, transparent); }
  .mapGroup > div { position: absolute; left: 6px; top: 2px; display: flex; gap: 5px; align-items: center; font-size: 11px; color: var(--text); white-space: nowrap; cursor: grab; }
  .mapGroup > div button { padding: 0 5px; }
  .mapGroup.off { opacity: .6; }
  .mapBoard .link .cable, .mapBoard .send .cable { cursor: default; }
  .mapBoard .link, .mapBoard .send { pointer-events: none; }
  .mapBoard .send .cable { stroke-dasharray: 3 6; stroke-width: 2; }
  .mapBar .zoom { min-width: 44px; text-align: center; font-variant-numeric: tabular-nums; }
`;
document.head.append(mapStyle);

// The sounds of an instrument that can have effects of their own.
const mapSounds = (track) => (subsFor(track) ? subEntries(track) : []);
const mapAllowed = (type, place) => !(place.key !== undefined && ['map', 'bandsplit', 'duck'].includes(type));

function mapDevice() {
  const world = make('div', { className: 'mapWorld' });
  const board = svg('svg', { class: 'mapBoard' });
  const bar = make('div', { className: 'mapBar' });
  const grid = make('div', { className: 'mapGrid' });
  const holder = make('div', { className: 'mapScroll' }, grid, world);
  const section = make('section', { className: `device map${source ? ' playing' : ''}` }, bar, holder);
  section.tabIndex = -1;
  const master = state.masterTrack;
  const solo = state.tracks.some((t) => t.solo);
  const heard = (t) => state.mode !== 'multi' || !(t.mute || (solo && !t.solo));
  const lanes = [], blocks = [];

  // ----------------------------------------------- the lanes
  function lane(key, track, sub) {
    const made = { key, track, sub, els: new Map(), place: sub === null ? { holder: track } : { holder: track, key: sub } };
    made.list = () => (made.sub === null ? track.fx : subFx(track, sub));
    made.view = () => (sub === null ? track : { fx: subFx(track, sub), owner: track, key: sub, name: subLabel(track, sub) });
    made.wired = () => sub === null && !!track.wires;
    made.name = () => (sub === null ? (track === master ? 'Master' : track.name) : `${track.name}: ${subLabel(track, sub)}`);
    // Where modules have been put by hand (or by the wiring's own tidying).
    made.at = (create) => {
      if (sub === null) return create ? (track.mapAt = track.mapAt || {}) : track.mapAt || {};
      if (!create) return track.subs?.[sub]?.mapAt || {};
      const own = ((track.subs = track.subs || {})[sub] = track.subs[sub] || { fx: [] });
      return (own.mapAt = own.mapAt || {});
    };
    lanes.push(made);
    return made;
  }
  let only = null; // the one track on show, in Track mode
  if (mapMode === 'track' && mapTrack !== 'master') only = state.tracks.find((t) => t.id === mapTrack) || state.selected || state.tracks[0] || null;
  if (only) mapTrack = only.id;
  for (const track of mapMode === 'track' ? [only].filter(Boolean) : state.tracks) {
    if (track.wires) tidyWires(track);
    const sounds = mapSounds(track), used = sounds.filter((k) => subFx(track, k).length);
    const block = { track, subs: used.map((k) => lane(`s${track.id}:${k}`, track, k)), dry: sounds.filter((k) => !subFx(track, k).length), fan: !!sounds.length };
    block.main = lane(`t${track.id}`, track, null);
    blocks.push(block);
  }
  if (master.wires) tidyWires(master);
  const out = lane('master', master, null);
  const laneOf = (key) => lanes.find((l) => l.key === key);
  const mainOf = (track) => lanes.find((l) => l.track === track && l.sub === null);
  const current = () => laneOf(mapPick?.lane) || (only && mainOf(only)) || (state.selected && mainOf(state.selected)) || out;
  const setMode = (mode, track) => {
    mapMode = mode;
    try { localStorage.setItem(MAP_MODE, mode); } catch { /* no storage */ }
    const id = !track ? null : track === master ? 'master' : track.id;
    if (mode === 'track') { mapTrack = id; mapFit = true; if (track && track !== master) state.selected = track; } else mapFocus = id;
    mapPick = null;
    showChain();
  };

  // A wire of a wired chain, or the one a plain chain implies.
  const wiresOf = (l) => {
    if (l.wired()) return l.track.wires;
    const ids = l.nodes;
    return ids.slice(1).map((to, i) => ({ from: ids[i], to, level: 0, plain: true }));
  };
  if (mapPick && mapPick.wire && !mapPick.wire.plain && !laneOf(mapPick.lane)?.track.wires?.includes(mapPick.wire)) mapPick = { lane: mapPick.lane };

  // ----------------------------------------------- panning and zooming
  const zoomText = make('span', { className: 'zoom' });
  let cell = 0, painting = false, still = 0, held = false;
  const show = () => {
    painting = false;
    world.style.transform = `translate(${mapView.x}px, ${mapView.y}px) scale(${mapView.k})`;
    const size = 20 * mapView.k;
    if (size !== cell) {
      cell = size;
      Object.assign(grid.style, { backgroundSize: `${size}px ${size}px`, width: `calc(100% + ${2 * size}px)`, height: `calc(100% + ${2 * size}px)` });
      zoomText.textContent = `${Math.round(mapView.k * 100)}%`;
    }
    grid.style.transform = `translate(${(mapView.x % size) - size}px, ${(mapView.y % size) - size}px)`;
  };
  // Once it has come to rest it is drawn sharp again, and what came into view is filled in.
  const settle = () => {
    if (held) return;
    mapMoving = false;
    holder.classList.remove('moving');
    if (typeof drawFxViews === 'function') drawFxViews();
  };
  const moving = () => {
    if (!mapMoving) { mapMoving = true; holder.classList.add('moving'); }
    clearTimeout(still);
    still = setTimeout(settle, 180);
  };
  // However fast the pointer reports, the canvas is moved once a frame.
  const panTo = (x, y) => {
    Object.assign(mapView, { x, y });
    moving();
    if (!painting) { painting = true; requestAnimationFrame(show); }
  };
  // Screen pixels for each of the canvas's, and of the holder's (the page itself is zoomed).
  const scale = () => world.getBoundingClientRect().width / (world.offsetWidth || 1) || 1;
  const pageZoom = () => holder.getBoundingClientRect().width / (holder.offsetWidth || 1) || 1;
  const zoomAt = (k, cx, cy) => {
    const r = holder.getBoundingClientRect(), z = pageZoom(), x = (cx - r.left) / z, y = (cy - r.top) / z;
    k = Math.max(0.15, Math.min(1.6, k));
    panTo(x - ((x - mapView.x) * k) / mapView.k, y - ((y - mapView.y) * k) / mapView.k);
    mapView.k = k;
  };
  const zoomMiddle = (by) => { const r = holder.getBoundingClientRect(); zoomAt(mapView.k * by, r.left + r.width / 2, r.top + r.height / 2); };
  let extent = { w: 1, h: 1 };
  const fit = () => {
    const w = holder.clientWidth, h = holder.clientHeight;
    mapView.k = Math.max(0.15, Math.min(1, (w - 30) / extent.w, (h - 30) / extent.h));
    panTo((w - extent.w * mapView.k) / 2, Math.max(10, (h - extent.h * mapView.k) / 2));
  };

  // ----------------------------------------------- changes
  const shut = () => {
    const track = laneOf(mapPick?.lane)?.track;
    if (track && track !== master) state.selected = track;
    mapOpen = false;
    mapPick = null;
    showSelected();
  };
  const marks = () => {
    for (const l of lanes) for (const [id, el] of l.els) el.classList.toggle('active', !!mapPick && mapPick.lane === l.key && mapPick.fx === id);
    const key = current().key;
    for (const b of blocks) b.frame?.classList.toggle('current', key === b.main.key || b.subs.some((l) => l.key === key));
    out.frame?.classList.toggle('current', key === out.key);
  };
  // The sounds' own chains are part of the instrument's audio, which has to be made again.
  const resound = (...some) => { for (const t of new Set(some.filter((l) => l.sub !== null).map((l) => l.track))) renderMidi(t); };
  const changed = () => { drawCables(); drawBar(); audioChanged(); };
  const done = (...some) => { for (const l of some) if (l.wired()) tidyWires(l.track); resound(...some); chainChanged(); };
  // The wire between the same two ends once the chain is wired: a folded group stands for its first and last.
  const sameWire = (l, wires, wire) => {
    const end = (id, i) => (id.startsWith('g:') ? l.list().filter((f) => `g:${f.group?.id}` === id).at(i).id : id);
    return wires.find((w) => w === wire) || wires.find((w) => w.from === end(wire.from, -1) && w.to === end(wire.to, 0));
  };
  const unwire = (l, wire) => {
    const wires = materialise(l);
    const real = sameWire(l, wires, wire);
    if (real) wires.splice(wires.indexOf(real), 1);
    mapPick = { lane: l.key };
    chainChanged();
  };
  // A plain chain becomes a wired one, with everything left where it is on screen.
  function materialise(l) {
    const track = l.track;
    if (track.wires) return track.wires;
    wireUp(track);
    const at = l.at(true);
    // (A folded group opens out on a wired chain: then everything is laid out afresh.)
    if (!l.nodes.some((id) => id.startsWith('g:'))) for (const id of l.nodes) { const el = l.els.get(id); if (!at[id]) at[id] = [el.offsetLeft - l.ox, el.offsetTop - l.oy]; }
    return track.wires;
  }
  const remove = (l, id) => {
    const list = l.list(), i = list.findIndex((f) => f.id === id);
    if (i < 0) return;
    list.splice(i, 1);
    delete l.at()[id];
    mapPick = { lane: l.key };
    done(l);
  };
  const power = (l, fx) => { FxGroup.setOn(fx, !FxGroup.isOn(fx)); done(l); };

  section.mapKey = (e) => {
    const key = e.key.toLowerCase(), l = laneOf(mapPick?.lane), fx = l && mapPick.fx && l.list().find((f) => f.id === mapPick.fx);
    const mine = () => { e.preventDefault(); e.stopPropagation(); };
    // (Delete is never passed to the arrangement hidden underneath.)
    if (key === 'delete' || key === 'backspace') { mine(); if (l && mapPick.wire) unwire(l, mapPick.wire); else if (fx) remove(l, fx.id); }
    else if (key === 'm' && fx && !e.ctrlKey && !e.metaKey && !e.repeat) { mine(); power(l, fx); }
    else if (key === 'escape' && !e.target.closest?.('.modMenu')) { mine(); shut(); }
    else if (key === 'f' && !e.ctrlKey && !e.metaKey) { mine(); fit(); }
  };

  // Where along a plain chain a module at `x` belongs: ahead of the first whose middle is past it.
  const indexAt = (l, x, skip = []) => {
    const list = l.list().filter((f) => !skip.includes(f));
    const i = list.findIndex((f) => { const el = l.els.get(f.id) || l.els.get(`g:${f.group?.id}`); return el && x < el.offsetLeft + el.offsetWidth / 2; });
    return i < 0 ? list.length : i;
  };

  // A new effect goes into the picked cable, between its two ends (on a loop's cable, on the way back
  // only). With none picked it goes where it was asked for along a plain chain, or loose on a wired one.
  function insert(l, type, at) {
    if (!mapAllowed(type, l.place)) { status(`${Engine.FX[type].name} can't go on one sound's own chain.`); return; }
    const fx = newEffect(type), track = l.track;
    const wire = mapPick && mapPick.lane === l.key && mapPick.wire;
    if (l.sub !== null) (track.subs = track.subs || {})[l.sub] = track.subs[l.sub] || { fx: [] };
    let pick = { lane: l.key, fx: fx.id };
    if (!l.wired()) {
      const list = l.list();
      let i = list.length;
      if (wire) { i = list.findIndex((f) => f.id === wire.to || `g:${f.group?.id}` === wire.to); if (i < 0) i = list.length; }
      else if (at) i = indexAt(l, at[0]);
      list.splice(i, 0, fx);
      FxGroup.placed(list, fx);
    } else {
      const places = l.at(true);
      if (wire) {
        const [x1, y1] = places[wire.from] || [30, 30], [x2, y2] = places[wire.to] || [x1, y1];
        if (wire.back) { // after any already on the way back
          const kept = { ...wire, from: fx.id };
          places[fx.id] = [x1, y1 + (l.els.get(wire.from)?.offsetHeight || 120) + 40];
          track.wires.splice(track.wires.indexOf(wire), 1, { from: wire.from, to: fx.id, level: 0 }, kept);
          mapRoom = { lane: l.key, id: fx.id };
          pick = { lane: l.key, wire: kept }; // a loop stays picked, so the next can be added to it
        } else {
          places[fx.id] = [Math.max(0, (x1 + x2) / 2), (y1 + y2) / 2];
          track.wires.splice(track.wires.indexOf(wire), 1, { from: wire.from, to: fx.id, level: wire.level || 0 }, { from: fx.id, to: wire.to, level: 0 });
          mapRoom = { lane: l.key, id: fx.id, from: wire.from, to: wire.to };
        }
      } else if (at) places[fx.id] = [Math.round(at[0] - l.ox), Math.round(Math.max(MAP_TOP, at[1] - l.oy))];
      track.fx.push(fx);
    }
    mapPick = pick;
    done(l);
  }

  // The effects to choose from, by the pointer.
  function offer(e, l, at) {
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    AddMenu.open({ x: e.clientX / zoom, y: e.clientY / zoom, title: `Add effect to ${l.name()}`, kind: 'effect', groups: AddMenu.effectGroups(Engine.FX), pick: (type) => insert(l, type, at) });
  }

  // Takes a module (or, with `gid`, a whole group) to another place, as a drag in the dock does.
  function transfer(from, to, fx, gid, before, copy, join) {
    const moved = gid ? from.list().filter((f) => f.group?.id === gid) : [fx];
    const barred = moved.find((f) => !mapAllowed(f.type, to.place));
    if (barred) { status(`${Engine.FX[barred.type].name} can't go on one sound's own chain.`); return showChain(); }
    const list = to.list().filter((f) => copy || !moved.includes(f));
    const i = before === undefined ? list.length : Math.min(before, list.length);
    const options = { at: i >= list.length ? undefined : to.list().indexOf(list[i]), copy, id: newId, macros: state.macros || [] };
    if (to.sub !== null) (to.track.subs = to.track.subs || {})[to.sub] = to.track.subs[to.sub] || { fx: [] };
    let result;
    if (gid) {
      result = FxDrag.transferGroup(gid, from.place, to.place, options);
      if (result && copy) FxGroup.renew(result.all);
    } else {
      result = FxDrag.transfer(fx, from.place, to.place, options);
      if (result) FxGroup.setGroup(result.fx, join || null);
    }
    if (!result) return showChain();
    if (!copy) for (const f of moved) delete from.at()[f.id];
    mapPick = { lane: to.key, fx: gid ? undefined : result.fx.id };
    done(from, to);
    status(`${gid ? 'Group' : Engine.FX[result.fx.type].name} ${copy ? 'copied' : 'moved'} to ${to.name()}.${result.lostMods ? ' Its modulators don’t reach one sound’s own chain.' : ''}`);
  }

  // ----------------------------------------------- the bar
  function drawBar() {
    const l = current(), wire = mapPick && mapPick.lane === l.key && mapPick.wire;
    const types = l.sub === null ? Engine.FX : Object.fromEntries(Object.entries(Engine.FX).filter(([t]) => mapAllowed(t, l.place)));
    const add = AddMenu.effectButton(wire && wire.back ? '+ Add to the loop’s chain…' : `+ Add effect to ${l.name()}…`, types, (type) => insert(l, type));
    const modes = make('span', { className: 'modes' }, ...[['global', 'Global', 'The whole mix'], ['track', 'Track', 'One track alone, and where it goes']].map(([mode, text, title]) =>
      make('button', { textContent: text, title, className: mapMode === mode ? 'on' : '', onclick: () => { if (mapMode !== mode) setMode(mode, l.track); } })));
    const items = [modes, add];
    if (mapMode === 'track') {
      const choose = make('select', { title: 'The track on show' });
      for (const t of state.tracks) choose.add(new Option(t.name, t.id));
      choose.add(new Option('Master', 'master'));
      choose.value = mapTrack;
      choose.onchange = () => setMode('track', choose.value === 'master' ? master : state.tracks.find((t) => String(t.id) === choose.value));
      items.splice(1, 0, choose);
    }
    if (wire) {
      let real = wire;
      // The first turn of a plain chain's cable wires the chain up.
      const held = () => { if (real.plain) { const ws = materialise(l); real = sameWire(l, ws, wire) || real; mapPick = { lane: l.key, wire: real }; } return real; };
      const slider = (label, min, max, step, value, text, set) => {
        const input = make('input', { type: 'range', min, max, step });
        input.value = value;
        // (As a new cable has them.)
        input.knobDefault = { 'Feeds back': REPEATS.indexOf(2), Level: -6, Delay: 0, 'Cable level': 0 }[label];
        const output = make('output', { textContent: text(value) });
        input.oninput = () => { set(Number(input.value)); output.textContent = text(Number(input.value)); drawCables(); audioChanged(); };
        return make('label', {}, label, input, output);
      };
      if (wire.back) {
        const name = (i) => (REPEATS[i] === 0 ? '∞' : REPEATS[i] === 1 ? 'Once' : REPEATS[i] === 2 ? 'Twice' : `${REPEATS[i]} times`);
        const times = slider('Feeds back', 0, REPEATS.length - 1, 1, Math.max(0, REPEATS.indexOf(wire.times)), name, (i) => {
          wire.times = REPEATS[i];
          if (!wire.times) wire.level = Math.min(wire.level, -1.5);
        });
        // For ever has a lower ceiling on the level, so the bar is redrawn once the knob is let go.
        times.querySelector('input').onchange = drawBar;
        items.push(times,
          slider('Level', -36, wire.times === 0 ? -1.5 : 6, 0.5, wire.level, dbText, (v) => { wire.level = v; }),
          slider('Delay', 0, 1000, 5, wire.delayMs || 0, (v) => `${v} ms`, (v) => { wire.delayMs = v; }),
          make('button', { className: wire.keepVolume ? 'on' : '', textContent: 'Keep volume', title: 'As loud as with no feedback, however many times it goes round. Heard once the track has been reworked.',
            onclick: () => { wire.keepVolume = !wire.keepVolume; changed(); } }));
      } else if (l.sub === null) items.push(slider('Cable level', -60, 12, 0.5, wire.level || 0, dbText, (v) => { held().level = v; }));
      if (l.sub === null) items.push(make('button', { textContent: 'Unplug', title: 'Remove this cable (Delete)', onclick: () => unwire(l, real) }));
    }
    items.push(make('button', { textContent: 'Tidy', title: 'Put all the boxes back in order', onclick: () => {
      for (const t of [...state.tracks, master]) { delete t.map; delete t.mapAt; for (const s of Object.values(t.subs || {})) delete s.mapAt; }
      showChain();
    } }));
    if (l.wired()) items.push(make('button', { textContent: 'Straight chain', title: `Undo all the wiring of ${l.name()}: one effect after another`, onclick: () => { delete l.track.wires; delete l.track.map; delete l.track.mapAt; mapPick = { lane: l.key }; chainChanged(); } }));
    items.push(make('button', { textContent: '−', title: 'Zoom out (Ctrl+wheel)', onclick: () => zoomMiddle(1 / 1.25) }), zoomText,
      make('button', { textContent: '+', title: 'Zoom in (Ctrl+wheel)', onclick: () => zoomMiddle(1.25) }),
      make('button', { textContent: 'Fit all', title: 'Show the whole mix (F)', onclick: fit }),
      make('small', { textContent: wire ? '' : 'Right-click a lane to add an effect. Drag a module along or onto another lane (Ctrl copies).' }));
    bar.replaceChildren(make('strong', { textContent: 'Chain map' }), ...items,
      make('button', { textContent: source ? '■ Stop' : '▶ Play', title: 'Play or stop (Space)', className: 'mapPlay', onclick: () => $('play').click() }),
      make('button', { textContent: 'Close', title: 'Back to the arrangement (Esc)', onclick: shut }));
  }

  // ----------------------------------------------- the modules
  const point = (e) => { const r = world.getBoundingClientRect(), k = scale(); return [(e.clientX - r.left) / k, (e.clientY - r.top) / k]; };
  // The middle of a socket's dot, on the canvas.
  function port(l, id, side, which = -1) {
    const el = l.els.get(id);
    const dot = el && (el.querySelector(`.port[data-side="${side}"][data-n="${Math.max(0, which)}"] i`) || el.querySelector(`.port[data-side="${side}"] i`));
    if (!dot) return el ? [el.offsetLeft + (side === 'out' ? el.offsetWidth : 0), el.offsetTop + el.offsetHeight / 2] : [0, 0];
    const r = dot.getBoundingClientRect(), w = world.getBoundingClientRect(), k = scale();
    return [(r.left + r.width / 2 - w.left) / k, (r.top + r.height / 2 - w.top) / k];
  }
  // Follows the pointer from a press until it is let go.
  const drag = (move, up) => {
    const end = (e) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); up(e); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const connect = (l, from, to, which = 0) => {
    const multi = !!outputsOf(l, from), named = multi ? which : -1; // a band split's wires say which band
    if (to === 'in' || from === 'out' || from.startsWith('g:') || to.startsWith('g:')) return;
    if (wiresOf(l).some((w) => w.from === from && w.to === to && (w.port ?? -1) === named)) return;
    const wires = materialise(l);
    const back = from === to || leadsTo(wires, to, from);
    const wire = back ? { from, to, back: true, times: 2, level: -6, delayMs: 0 } : { from, to, level: 0 };
    if (multi) wire.port = which;
    wires.push(wire);
    mapPick = { lane: l.key, wire };
    chainChanged();
  };
  // A cable being drawn, from an output (`from`) or backwards from an input (`to`), within one lane.
  const pull = (l, from, to, which = 0) => (down) => {
    if (down.button) return;
    down.stopPropagation();
    down.preventDefault();
    const loose = svg('path', { class: 'cable loose' });
    board.append(loose);
    drag((e) => loose.setAttribute('d', (from ? cablePath(port(l, from, 'out', which), point(e)) : cablePath(point(e), port(l, to, 'in'))).d), (e) => {
      loose.remove();
      // (Cables lie over the modules, so what is under one counts.)
      const target = document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest(from ? '[data-to]' : '[data-from]')).find((el) => el && world.contains(el));
      if (!target) return;
      if (target.dataset.lane !== l.key) { status('A cable stays within its own track. Drag the module to move it to another.'); return; }
      connect(l, from || target.dataset.from, to || target.dataset.to, from ? which : Number(target.dataset.port || 0));
    });
  };
  // A box with several outputs (the band split) has one socket for each.
  function outputsOf(l, id) {
    const fx = l.list().find((f) => f.id === id), def = fx && Engine.FX[fx.type];
    return def && def.outputs ? def.outputs(fx.params) : null;
  }
  // A socket: a dot and its name, as on a patch module.
  function socket(l, id, side, n, label) {
    const el = make('div', { className: `port${side === 'out' ? ' from' : ''}` }, make('i'), label);
    el.dataset.side = side;
    el.dataset.n = n;
    el.dataset.lane = l.key;
    el.dataset[side === 'out' ? 'from' : 'to'] = id;
    if (side === 'out') el.dataset.port = n;
    // (A sound's own chain is a plain line: nothing to cable.)
    if (l.sub === null && id !== 'source' && id !== 'dry') el.onpointerdown = side === 'out' ? pull(l, id, null, n) : pull(l, null, id);
    return el;
  }
  const ports = (l, id, ins, outs) => make('div', { className: 'ports' },
    make('div', {}, ...ins.map((label, n) => socket(l, id, 'in', n, label))), make('div', {}, ...outs.map((label, n) => socket(l, id, 'out', n, label))));

  // A module that only stands where it is put in the layout (a source, a sum, the mix).
  function box(l, id, label, hue, ins, outs, ...extra) {
    const name = make('div', { className: 'name' }, make('span', { textContent: label, title: label }));
    const el = make('div', { className: 'patchModule mapModule end' }, name, ports(l, id, ins, outs), ...extra);
    el.dataset.id = id;
    el.dataset.lane = l.key;
    if (l.sub === null && (id === 'in' || id === 'out')) el.dataset[id === 'in' ? 'from' : 'to'] = id;
    el.style.setProperty('--hue', hue);
    l.els.set(id, el);
    return el;
  }
  // Mute and solo, as on the track's head.
  const switches = (track) => (state.mode !== 'multi' ? make('small', { textContent: '' }) : make('div', { className: 'ms' }, ...[['M', 'mute', 'Mute this track (Shift for several)'], ['S', 'solo', 'Solo this track (Shift for several)']].map(([text, key, title]) =>
    make('button', { textContent: text, title, className: track[key] ? 'on' : '', onclick: (event) => {
      switched(state.tracks, track, (t) => t[key], event, key === 'mute').forEach((on, i) => { state.tracks[i][key] = on; });
      window.lanes();
      chainChanged();
    } }))));
  const sourceName = (track) => (track.midi ? track.instrument : 'Audio');

  // A module is taken about by its name: along its lane, or onto another.
  const take = (l, fx, el, gid) => (down) => {
    if (down.button || down.target.closest('button, input')) return;
    down.preventDefault();
    down.stopPropagation();
    section.focus({ preventScroll: true });
    mapPick = { lane: l.key, fx: gid ? undefined : fx.id };
    marks();
    drawCables();
    drawBar();
    const start = point(down), was = [el.offsetLeft, el.offsetTop];
    let moved = false, over = null;
    const under = (p) => lanes.find((o) => o.area && p[0] >= o.area.x && p[0] <= o.area.x + o.area.w && p[1] >= o.area.y && p[1] <= o.area.y + o.area.h);
    const chipAt = (e) => document.elementsFromPoint(e.clientX, e.clientY).map((n) => n.closest('.mapDry button')).find(Boolean);
    const light = (lane, chip) => {
      over?.classList.remove('over');
      over = chip || (lane && lane !== l ? lane.frame : null);
      over?.classList.add('over');
    };
    drag((e) => {
      const p = point(e);
      moved = moved || Math.hypot(p[0] - start[0], p[1] - start[1]) > 4;
      if (!moved) return;
      el.style.left = `${was[0] + p[0] - start[0]}px`;
      el.style.top = `${was[1] + p[1] - start[1]}px`;
      el.style.zIndex = 5;
      light(under(p), chipAt(e));
      drawCables();
    }, (e) => {
      const p = point(e), chip = moved && chipAt(e);
      light(null);
      if (!moved) return;
      const copy = e.ctrlKey || e.altKey || e.metaKey;
      let to = under(p) || l;
      if (chip) to = lane(`s${chip.dataset.track}:${chip.dataset.sound}`, state.tracks.find((t) => String(t.id) === chip.dataset.track), chip.dataset.sound);
      const middle = el.offsetLeft + el.offsetWidth / 2;
      if (to !== l || copy) {
        const before = to.wired() || chip ? undefined : indexAt(to, p[0], copy ? [] : gid ? l.list().filter((f) => f.group?.id === gid) : [fx]);
        return transfer(l, to, fx, gid, before, copy);
      }
      if (!l.wired()) {
        // Past a neighbour, it changes places in the chain and takes up its place in the line.
        const mine = gid ? l.list().filter((f) => f.group?.id === gid) : [fx];
        const was_ = l.list().indexOf(mine[0]), now = indexAt(l, middle, mine);
        if (now !== was_) {
          const rest = l.list().filter((f) => !mine.includes(f)), next = rest[now];
          const list = l.list();
          for (const f of mine) list.splice(list.indexOf(f), 1);
          list.splice(next ? list.indexOf(next) : list.length, 0, ...mine);
          if (!gid) FxGroup.placed(list, fx);
          for (const f of list) delete l.at()[f.id];
          return done(l);
        }
      }
      if (gid) return showChain();
      l.at(true)[fx.id] = [Math.round(Math.max(0, el.offsetLeft - l.ox)), Math.round(Math.max(MAP_TOP, el.offsetTop - l.oy))];
      layout();
    });
  };

  function module(l, view, fx, index) {
    const def = Engine.FX[fx.type];
    const el = effectDevice(view, fx, index); // its controls, as on its card
    el.classList.add('patchModule', 'mapModule');
    el.classList.toggle('bypassed', !fx.on);
    el.classList.remove('pinned');
    el.ondragover = el.ondrop = null;
    el.dataset.id = el.dataset.to = el.dataset.from = fx.id;
    el.dataset.lane = l.key;
    el.style.setProperty('--hue', mapHue(fx.type));
    const name = make('div', { className: 'name' }, make('span', { textContent: def.name }),
      make('button', { textContent: 'M', className: `bypass${fx.on ? '' : ' on'}`, title: fx.on ? 'Bypass (M)' : 'Bypassed: switch back on (M)', onclick: () => power(l, fx) }),
      make('button', { textContent: '✕', className: 'eye', title: 'Remove (Delete)', onclick: () => remove(l, fx.id) }));
    name.onpointerdown = take(l, fx, el);
    el.querySelector(':scope > .title').replaceWith(name);
    const outs = outputsOf(l, fx.id);
    name.after(ports(l, fx.id, ['in'], outs && outs.length > 1 ? outs : ['out']));
    // (A sound's knobs are heard once its part of the instrument has been made again.)
    if (l.sub !== null) for (const what of ['input', 'change', 'pointerup']) el.addEventListener(what, () => subsSchedule(l.track));
    // (The large equalizer is on the page under this one: the map makes way, and shows it.)
    el.addEventListener('click', (e) => {
      if (!e.target.closest('.eqLarge')) return;
      e.stopPropagation();
      shut();
      takeUp(fx);
      largeView(true);
    }, true);
    l.els.set(fx.id, el);
    return el;
  }

  // The modules of a lane in order (a folded group being one), and which of them make up each group.
  function chain(l) {
    const list = l.list(), view = l.view(), els = [];
    l.nodes = [];
    l.groups = new Map();
    list.forEach((fx) => { fx.id = fx.id || newId(); });
    list.forEach((fx, i) => {
      const g = fx.group;
      if (g) {
        if (!l.groups.has(g.id)) l.groups.set(g.id, { g, fx: [] });
        l.groups.get(g.id).fx.push(fx);
        if (g.folded && !l.wired()) {
          if (l.groups.get(g.id).fx.length > 1) return;
          const id = `g:${g.id}`, count = list.filter((f) => f.group?.id === g.id).length;
          const el = box(l, id, `${g.name} (${count})`, g.colour, ['in'], ['out'], groupSwitch(l, g, true));
          el.classList.toggle('bypassed', !!g.off);
          el.querySelector('.name').onpointerdown = take(l, fx, el, g.id);
          l.nodes.push(id);
          els.push(el);
          return;
        }
      }
      l.nodes.push(fx.id);
      els.push(module(l, view, fx, i));
    });
    return els;
  }
  function groupSwitch(l, g, folded) {
    const on = make('input', { type: 'checkbox', checked: !g.off, title: 'The whole group on or off' });
    on.onchange = () => { FxGroup.switchGroup(l.list(), g.id, on.checked); done(l); };
    const fold = make('button', { textContent: folded ? '▸' : '▾', title: folded ? 'Unfold the group' : 'Fold the group', onclick: () => { FxGroup.change(l.list(), g.id, { folded: !folded }); chainChanged(); } });
    return make('div', { className: 'ms' }, on, fold);
  }

  // ----------------------------------------------- making the page
  const els = [];
  for (const b of blocks) {
    const { track, main } = b, quiet = !heard(track);
    const mine = chain(main);
    if (b.fan) {
      b.source = box(main, 'source', track.name, '#e0556a', [], ['sounds'], make('small', { textContent: sourceName(track) }), switches(track));
      mine.unshift(box(main, 'in', 'Sounds together', '#8b95a3', ['in'], ['out']));
    } else mine.unshift(box(main, 'in', track.name, '#e0556a', [], ['out'], make('small', { textContent: sourceName(track) }), switches(track)));
    main.nodes.unshift('in');
    main.nodes.push('out');
    mine.push(box(main, 'out', `${track.name} out`, '#e0556a', ['in'], ['mix']));
    b.els = [...(b.source ? [b.source] : []), ...mine];
    for (const l of b.subs) {
      const own = chain(l);
      own.unshift(box(l, 'in', subLabel(track, l.sub), '#6aa8ff', ['in'], ['out']));
      l.nodes.unshift('in');
      b.els.push(...own);
    }
    if (b.fan && b.dry.length) {
      const name = make('div', { className: 'name' }, make('span', { textContent: b.subs.length ? `Dry sounds (${b.dry.length})` : `All sounds (${b.dry.length})` }));
      const chips = make('div', { className: 'chips' }, ...b.dry.map((k) => {
        const chip = make('button', { textContent: subLabel(track, k), title: 'Give this sound effects of its own',
          onclick: (e) => offer(e, laneOf(`s${track.id}:${k}`) || lane(`s${track.id}:${k}`, track, k)) });
        chip.dataset.track = track.id;
        chip.dataset.sound = k;
        return chip;
      }));
      b.dryEl = make('div', { className: 'patchModule mapModule mapDry' }, name, ports(main, 'dry', ['in'], ['out']), chips);
      b.dryEl.style.setProperty('--hue', '#8b95a3');
      main.els.set('dry', b.dryEl);
      b.els.push(b.dryEl);
    }
    b.els.forEach((el) => el.classList.toggle('quiet', quiet));
    b.frame = make('div', { className: `mapLane${quiet ? ' quiet' : ''}` }, make('b', { textContent: `${track.name}${quiet ? ' (muted)' : ''}` }));
    els.push(b.frame, ...b.els);
  }
  {
    const mine = chain(out);
    mine.unshift(box(out, 'in', 'Mix', '#e0556a', ['tracks'], ['out']));
    mine.push(box(out, 'out', 'Output', '#e0556a', ['in'], []));
    out.nodes.unshift('in');
    out.nodes.push('out');
    out.frame = make('div', { className: 'mapLane' }, make('b', { textContent: 'Master' }));
    els.push(out.frame, ...mine);
  }

  function groupFrames() {
    for (const el of world.querySelectorAll('.mapGroup')) el.remove();
    for (const l of lanes) {
      for (const { g, fx } of (l.groups || new Map()).values()) {
        if (g.folded && !l.wired()) continue;
        const inside = fx.map((f) => l.els.get(f.id)).filter(Boolean);
        if (!inside.length) continue;
        const x = Math.min(...inside.map((el) => el.offsetLeft)) - 8, y = Math.min(...inside.map((el) => el.offsetTop)) - 24;
        const head = make('div', {}, groupSwitch(l, g, false), g.name);
        head.firstChild.style.display = 'contents';
        head.onpointerdown = (e) => {
          // The group is moved by its name, its first module standing for it.
          take(l, fx[0], l.els.get(fx[0].id), g.id)(e);
        };
        const frame = make('div', { className: `mapGroup${g.off ? ' off' : ''}` }, head);
        frame.style.setProperty('--group', g.colour);
        Object.assign(frame.style, { left: `${x}px`, top: `${y}px`, width: `${Math.max(...inside.map((el) => el.offsetLeft + el.offsetWidth)) + 8 - x}px`, height: `${Math.max(...inside.map((el) => el.offsetTop + el.offsetHeight)) + 8 - y}px` });
        world.prepend(frame);
      }
    }
  }

  // ----------------------------------------------- cables
  function drawCables() {
    const made = [];
    const plainCable = (kind, a, b, hue, dim, label) => {
      const { d, mid } = cablePath(a, b);
      const g = svg('g', { class: `wire ${kind}${dim ? ' quiet' : ''}`, style: `--hue:${hue}` }, svg('path', { class: 'cable', d }), svg('path', { class: 'flow', d }));
      if (label) { const text = svg('text', { x: mid[0], y: mid[1] - 6 }); text.textContent = label; g.append(text); }
      made.push(g);
    };
    for (const l of lanes) {
      if (!l.nodes) continue;
      const dim = l !== out && !heard(l.track);
      for (const w of wiresOf(l)) {
        const low = w.back ? Math.max(...[w.from, w.to].map((id) => { const el = l.els.get(id); return el ? el.offsetTop + el.offsetHeight : 0; })) + 30 : 0;
        const { d, mid } = cablePath(port(l, w.from, 'out', w.port ?? -1), port(l, w.to, 'in'), w.back, low);
        const p = mapPick && mapPick.lane === l.key && mapPick.wire, picked = !!p && p.from === w.from && p.to === w.to && (p.port ?? -1) === (w.port ?? -1);
        const from = l.list().find((f) => f.id === w.from);
        const g = svg('g', { class: `wire${w.back ? ' back' : ''}${picked ? ' picked' : ''}${dim ? ' quiet' : ''}${!w.back && w.level <= -60 ? ' mute' : ''}`, style: `--hue:${from ? mapHue(from.type) : '#e0556a'}` },
          svg('path', { class: 'hit', d }), svg('path', { class: 'glow', d }), svg('path', { class: 'cable', d }), svg('path', { class: 'flow', d }));
        g.dataset.lane = l.key;
        if (w.back || w.level) {
          const label = svg('text', { x: mid[0], y: mid[1] + (w.back ? 16 : -9) });
          label.textContent = w.back ? loopText(w) : dbText(w.level);
          g.append(label);
        }
        const pick = () => { section.focus({ preventScroll: true }); mapPick = { lane: l.key, wire: w }; marks(); drawCables(); drawBar(); };
        // The picked cable carries its own buttons.
        if (picked) {
          const button = (dx, sign, title, click) => {
            const hint = svg('title');
            hint.textContent = title;
            const text = svg('text', { x: mid[0] + dx, y: mid[1] - 14 });
            text.textContent = sign;
            const b = svg('g', { class: 'onCable' }, hint, svg('circle', { cx: mid[0] + dx, cy: mid[1] - 18, r: 10 }), text);
            b.onpointerdown = (e) => { e.preventDefault(); e.stopPropagation(); click(e); };
            return b;
          };
          g.append(button(l.sub === null ? -13 : 0, '+', w.back ? 'Add an effect to the way back' : 'Add an effect here', (e) => offer(e, l)));
          if (l.sub === null) g.append(button(13, '✕', 'Delete this cable', () => unwire(l, w)));
        }
        g.onpointerdown = (e) => { e.preventDefault(); if (e.button) return; e.stopPropagation(); pick(); if (e.detail >= 2) offer(e, l); };
        g.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); if (l.sub === null) unwire(l, w); };
        made.push(g);
      }
    }
    // Between the lanes: sounds to their instrument, every track to the mix, and what ducks what.
    for (const b of blocks) {
      const dim = !heard(b.track), main = b.main;
      if (b.fan) {
        for (const l of b.subs) {
          plainCable('link', port(main, 'source', 'out'), port(l, 'in', 'in'), '#6aa8ff', dim);
          plainCable('link', port(l, l.nodes[l.nodes.length - 1], 'out'), port(main, 'in', 'in'), '#6aa8ff', dim);
        }
        if (b.dryEl) {
          plainCable('link', port(main, 'source', 'out'), port(main, 'dry', 'in'), '#8b95a3', dim);
          plainCable('link', port(main, 'dry', 'out'), port(main, 'in', 'in'), '#8b95a3', dim);
        }
      }
      plainCable('link', port(main, 'out', 'out'), port(out, 'in', 'in'), '#e0556a', dim);
    }
    for (const l of lanes) {
      if (l.sub !== null || l === out) continue;
      for (const fx of l.track.fx) {
        if (fx.type !== 'duck' || !fx.on) continue;
        const from = l.els.has(fx.id) ? fx.id : `g:${fx.group?.id}`;
        for (const id of fx.params.targets || []) {
          const target = mainOf(state.tracks.find((t) => t.id === id));
          if (target) plainCable('send', port(l, from, 'out'), port(target, 'out', 'in'), '#ffb454', false, 'ducks');
        }
      }
    }
    board.replaceChildren(...made);
  }

  // ----------------------------------------------- layout
  const size = (el) => ({ w: el.offsetWidth, h: el.offsetHeight });
  // Where each module of a lane sits, from the lane's own corner.
  function places(l) {
    const sizes = new Map(l.nodes.map((id) => [id, size(l.els.get(id))]));
    let at;
    if (l.wired()) {
      at = mapPlaces(l.track, sizes);
      if (mapRoom && mapRoom.lane === l.key && at[mapRoom.id]) { mapMakeRoom(l.track, sizes, mapRoom); mapRoom = null; }
    } else {
      const own = l.at();
      let x = 30;
      at = {};
      for (const id of l.nodes) {
        at[id] = own[id] || [x, MAP_TOP];
        x = at[id][0] + sizes.get(id).w + MAP_GAP;
      }
    }
    const all = l.nodes.map((id) => ({ id, x: at[id][0], y: at[id][1], ...sizes.get(id) }));
    return { at, left: Math.min(30, ...all.map((n) => n.x)), top: Math.min(MAP_TOP, ...all.map((n) => n.y)), right: Math.max(...all.map((n) => n.x + n.w)), bottom: Math.max(...all.map((n) => n.y + n.h)) };
  }
  // Puts a lane so that its first module's usual spot is at `x`, `y` of the canvas.
  function put(l, plan, x, y) {
    l.ox = x - plan.left;
    l.oy = y - plan.top;
    for (const id of l.nodes) {
      const el = l.els.get(id);
      el.style.left = `${l.ox + plan.at[id][0]}px`;
      el.style.top = `${l.oy + plan.at[id][1]}px`;
    }
    l.area = { x, y: y - 10, w: plan.right - plan.left, h: plan.bottom - plan.top + 20 };
  }
  const place = (el, x, y) => { el.style.left = `${x}px`; el.style.top = `${y}px`; };
  const frameAt = (el, x, y, w, h) => Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });

  let placed = false;
  function layout() {
    if (!section.isConnected) return;
    let y = 0, right = 0;
    for (const b of blocks) {
      const top = y + 30, main = b.main, plan = places(main);
      const tall = plan.bottom - plan.top;
      let x = 24, height = tall;
      if (b.fan) {
        const from = x + size(b.source).w + MAP_GAP + 14;
        let row = top, wide = from;
        for (const l of b.subs) {
          const own = places(l);
          put(l, own, from, row);
          wide = Math.max(wide, from + own.right - own.left);
          row += own.bottom - own.top + 26;
        }
        if (b.dryEl) { place(b.dryEl, from, row); wide = Math.max(wide, from + size(b.dryEl).w); row += size(b.dryEl).h + 26; }
        const fanned = row - 26 - top;
        height = Math.max(height, fanned, size(b.source).h);
        place(b.source, x, top + Math.max(0, (fanned - size(b.source).h) / 2));
        x = wide + MAP_GAP + 14;
        put(main, plan, x, top + Math.max(0, (fanned - tall) / 2));
        main.area = { x, y: top - 10, w: plan.right - plan.left, h: height + 20 };
      } else put(main, plan, x, top);
      const end = x + plan.right - plan.left;
      right = Math.max(right, end);
      b.box = { y, h: height + 44, end };
      y += height + 44 + 22;
    }
    for (const b of blocks) frameAt(b.frame, 8, b.box.y, b.box.end + 10, b.box.h);
    const plan = places(out), tall = plan.bottom - plan.top, total = Math.max(0, y - 22);
    const mixX = right + 150, mixY = Math.max(30, (total - tall) / 2);
    put(out, plan, mixX, mixY);
    frameAt(out.frame, mixX - 14, mixY - 30, plan.right - plan.left + 28, tall + 44);
    extent = { w: mixX + plan.right - plan.left + 30, h: Math.max(total, mixY + tall + 30) };
    groupFrames();
    marks();
    drawCables();
    if (!placed) {
      placed = true;
      // Opening from a track brings its lane to the middle.
      if (mapFocus !== null) {
        const b = blocks.find((o) => o.track.id === mapFocus);
        if (b) {
          const w = holder.clientWidth, h = holder.clientHeight;
          mapView.k = Math.max(0.5, Math.min(1, (w - 40) / (b.box.end + 20), (h - 40) / b.box.h));
          panTo(Math.max(10, (w - (b.box.end + 20) * mapView.k) / 2), h / 2 - (b.box.y + b.box.h / 2) * mapView.k);
        }
        mapFocus = null;
      }
      // One track alone: as large as fits, but never too small to read; a long chain starts at its beginning.
      if (mapFit) {
        const w = holder.clientWidth, h = holder.clientHeight;
        mapView.k = Math.max(0.6, Math.min(1, (w - 30) / extent.w, (h - 30) / extent.h));
        panTo(Math.max(10, (w - extent.w * mapView.k) / 2), Math.max(10, (h - extent.h * mapView.k) / 2));
        mapFit = false;
      }
    }
  }

  world.append(...els, board);
  mapMoving = false;
  show();
  drawBar();

  // The canvas has no edges: empty space is dragged, or scrolled by wheel or two fingers.
  const empty = (e) => e.target === holder || e.target === world || e.target === board || e.target.matches?.('.mapGroup');
  const laneAt = (p) => lanes.find((l) => l.area && p[0] >= l.area.x && p[0] <= l.area.x + l.area.w && p[1] >= l.area.y && p[1] <= l.area.y + l.area.h);
  // The lane at a point of the canvas: a chain's own row, or the track whose band it is.
  const bandAt = (p) => laneAt(p) || blocks.find((b) => b.box && p[1] >= b.box.y && p[1] <= b.box.y + b.box.h && p[0] <= b.box.end + 20)?.main;
  holder.addEventListener('pointerdown', (e) => {
    // A press on a socket is the socket's, though a cable lies over it.
    const cable = !e.button && e.target.closest('.wire') && !e.target.closest('.onCable');
    const socketUnder = cable && document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest('.port')).find(Boolean);
    if (socketUnder?.onpointerdown) { e.stopPropagation(); socketUnder.onpointerdown(e); return; }
    const mod = e.target.closest('.mapModule');
    if (mod) {
      const id = mod.dataset.id, key = mod.dataset.lane;
      if (key && !e.target.closest('.name')) {
        const was = current().key;
        mapPick = { lane: key, fx: id === 'in' || id === 'out' || id === 'source' || id.startsWith('g:') ? undefined : id };
        marks();
        // (The bar is only remade when it names another lane, so as not to take a press from it.)
        if (was !== key) drawBar();
      }
      return;
    }
    if (!empty(e) || e.button > 1) return;
    e.preventDefault();
    section.focus({ preventScroll: true });
    const z = pageZoom(), x = mapView.x - e.clientX / z, y = mapView.y - e.clientY / z, from = [e.clientX, e.clientY], at = point(e);
    held = true;
    drag((ev) => panTo(ev.clientX / z + x, ev.clientY / z + y), (ev) => {
      held = false;
      settle();
      if (Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) < 4) { mapPick = { lane: bandAt(at)?.key }; marks(); drawCables(); drawBar(); }
    });
  }, true);
  holder.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      zoomAt(mapView.k * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.06 : 0.002)), e.clientX, e.clientY);
      return;
    }
    // (A module's own list or scrolling part keeps the wheel.)
    const inner = e.target.closest('.mapModule select, .mapModule .knob, .mapModule input, .mapModule canvas');
    if (inner || e.defaultPrevented) return;
    e.preventDefault();
    const by = e.deltaMode === 1 ? 32 : 1;
    panTo(mapView.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * by, mapView.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * by);
  }, { passive: false });
  holder.addEventListener('scroll', () => holder.scrollTo(0, 0));
  holder.addEventListener('contextmenu', (e) => {
    if (!empty(e)) return;
    e.preventDefault();
    const at = point(e), l = bandAt(at) || current();
    mapPick = { lane: l.key };
    marks();
    drawCables();
    drawBar();
    offer(e, l, laneAt(at) === l ? at : undefined);
  });

  // (Knobs and pictures change the modules' sizes after they are first on the page.)
  let due = false;
  const later = () => { if (!due) { due = true; requestAnimationFrame(() => { due = false; layout(); }); } };
  const sized = new ResizeObserver(later);
  for (const el of world.querySelectorAll('.mapModule')) sized.observe(el);
  requestAnimationFrame(() => {
    layout();
    if (section.isConnected && document.activeElement === document.body) section.focus({ preventScroll: true });
  });
  return section;
}

// Keys go to the map while it is what is in front.
window.addEventListener('keydown', (e) => {
  const map = document.querySelector('.device.map');
  if (!map || e.target.matches?.('textarea, select, input:not([type=range]):not([type=checkbox])')) return;
  if ([...document.querySelectorAll('#patchPanel, #patchMenu, #shatterPanel, #beatPanel, #cloudPanel, #resynthPanel, #paintPanel, .spectrumFull')].some((el) => el.getClientRects().length)) return;
  map.mapKey(e);
}, true);

function showMapButton() {
  $('mapToggle').disabled = !state.tracks.length; // (it shows the whole mix)
  $('mapToggle').className = mapOpen ? 'on' : '';
}

$('mapToggle').title = 'The whole mix as boxes and cables: every track’s chain side by side into the Master';
$('mapToggle').onclick = () => { mapOpen = !mapOpen; mapPick = null; mapFocus = mapOpen && state.selected ? state.selected.id : null; mapTrack = state.selected?.id ?? null; mapFit = mapOpen && mapMode === 'track'; showChain(); };
// The cables flow while the sound plays.
new MutationObserver(() => document.querySelector('.device.map')?.classList.toggle('playing', !!source))
  .observe($('play'), { childList: true });
