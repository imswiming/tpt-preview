// The chain map: a track's effects as modules joined by cables on a canvas like patch mode's, so the
// sound can split into paths, meet again, and loop back on itself. The audio follows track.wires
// (see Engine.FX.map). Where the modules sit is track.mapAt.
'use strict';

let mapOpen = false;
let mapPick = null; // { fx: id } or { wire } — what is selected on the map
const mapPans = new Map(); // track id -> how far its canvas has been moved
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
  if (!track.wires) return track.fx;
  tidyWires(track);
  return [{ type: 'map', on: true, params: { nodes: track.fx, wires: track.wires } }];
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
const mapHue = (id, track) => {
  const type = track.fx.find((f) => f.id === id)?.type;
  return !type ? '#8b95a3' : MAP_HUES.find(([, list]) => list.split(' ').includes(type))?.[0] || '#6aa8ff';
};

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

function mapDevice(track) {
  wireUp(track);
  if (mapPick && mapPick.wire && !track.wires.includes(mapPick.wire)) mapPick = null;
  const world = make('div', { className: 'mapWorld' });
  const board = svg('svg', { class: 'mapBoard' });
  const bar = make('div', { className: 'mapBar' });
  const holder = make('div', { className: 'mapScroll' }, world);
  const section = make('section', { className: `device map${source ? ' playing' : ''}` }, bar, holder);
  section.tabIndex = -1;
  const pan = mapPans.get(track.id) || { x: 0, y: 0 };
  mapPans.set(track.id, pan);
  const panTo = (x, y) => {
    Object.assign(pan, { x, y });
    world.style.transform = `translate(${x}px, ${y}px)`;
    holder.style.backgroundPosition = `${x}px ${y}px`;
  };

  const shut = () => { mapOpen = false; mapPick = null; showChain(); };
  const marks = () => {
    for (const el of world.querySelectorAll('.mapModule')) el.classList.toggle('active', !!mapPick && mapPick.fx === el.dataset.id);
  };
  const changed = () => { drawCables(); drawBar(); audioChanged(); };
  const unwire = (wire) => { track.wires.splice(track.wires.indexOf(wire), 1); mapPick = null; changed(); };
  const remove = (id) => { track.fx.splice(track.fx.findIndex((f) => f.id === id), 1); if (track.mapAt) delete track.mapAt[id]; mapPick = null; chainChanged(); };
  const power = (fx) => { fx.on = !fx.on; chainChanged(); };
  section.mapKey = (e) => {
    const key = e.key.toLowerCase(), fx = mapPick && mapPick.fx && track.fx.find((f) => f.id === mapPick.fx);
    const mine = () => { e.preventDefault(); e.stopPropagation(); };
    // (Delete is never passed to the arrangement hidden underneath.)
    if (key === 'delete' || key === 'backspace') { mine(); if (mapPick && mapPick.wire) unwire(mapPick.wire); else if (fx) remove(fx.id); }
    else if (key === 'm' && fx && !e.ctrlKey && !e.metaKey && !e.repeat) { mine(); power(fx); }
    else if (key === 'escape' && !e.target.closest?.('.modMenu')) { mine(); shut(); }
  };

  // A new effect goes into the selected cable, between its two ends; on a loop's cable it goes on
  // the way back only; with no cable selected it is a loose module, to be cabled in.
  function insert(type) {
    const fx = newEffect(type), wire = mapPick && mapPick.wire;
    let kept = null;
    if (wire) {
      fx.id = newId();
      const places = track.mapAt || {}, [x1, y1] = places[wire.from] || [30, 30], [x2, y2] = places[wire.to] || [x1, y1];
      if (wire.back) { // after any already on the way back
        kept = { ...wire, from: fx.id };
        places[fx.id] = [x1, y1 + (world.querySelector(`[data-id="${wire.from}"]`)?.offsetHeight || 120) + 40];
        track.wires.splice(track.wires.indexOf(wire), 1, { from: wire.from, to: fx.id, level: 0 }, kept);
        mapRoom = { id: fx.id };
      } else {
        places[fx.id] = [Math.max(0, (x1 + x2) / 2), (y1 + y2) / 2];
        track.wires.splice(track.wires.indexOf(wire), 1, { from: wire.from, to: fx.id, level: wire.level || 0 }, { from: fx.id, to: wire.to, level: 0 });
        mapRoom = { id: fx.id, from: wire.from, to: wire.to };
      }
    }
    track.fx.push(fx);
    tidyWires(track);
    // A loop stays selected, so that the next one can be added to it.
    mapPick = kept ? { wire: kept } : { fx: fx.id };
    chainChanged();
  }

  // The effects to choose from, by the pointer; `at` is where on the canvas a free one is to go.
  function offer(e, at) {
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    AddMenu.open({ x: e.clientX / zoom, y: e.clientY / zoom, title: 'Add effect', kind: 'effect', groups: AddMenu.effectGroups(Engine.FX), pick: (type) => {
      insert(type);
      // (Put where it was asked for, not at the end of the row.)
      const added = !(mapPick && mapPick.wire) && mapPick && mapPick.fx;
      if (added && at && track.mapAt) {
        track.mapAt[added] = [Math.round(at[0]), Math.round(at[1])];
        showChain();
      }
    } });
  }

  function drawBar() {
    const add = AddMenu.effectButton(mapPick && mapPick.wire && mapPick.wire.back ? '+ Add to the loop’s chain…' : '+ Add effect…', Engine.FX, (type) => insert(type));
    const items = [add];
    const wire = mapPick && mapPick.wire;
    if (wire) {
      const slider = (label, min, max, step, value, show, set) => {
        const input = make('input', { type: 'range', min, max, step });
        input.value = value;
        // (As a new cable has them.)
        input.knobDefault = { 'Feeds back': REPEATS.indexOf(2), Level: -6, Delay: 0, 'Cable level': 0 }[label];
        const output = make('output', { textContent: show(value) });
        input.oninput = () => { set(Number(input.value)); output.textContent = show(Number(input.value)); drawCables(); audioChanged(); };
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
      } else items.push(slider('Cable level', -60, 12, 0.5, wire.level || 0, dbText, (v) => { wire.level = v; }));
      items.push(make('button', { textContent: 'Unplug', title: 'Remove this cable (Delete)', onclick: () => unwire(wire) }));
    }
    items.push(make('button', { textContent: 'Tidy', title: 'Put the boxes back in order', onclick: () => { delete track.map; delete track.mapAt; layout(); } }),
      make('button', { textContent: 'Straight chain', title: 'Undo all the wiring: one effect after another', onclick: () => { delete track.wires; delete track.map; delete track.mapAt; wireUp(track); mapPick = null; changed(); } }),
      make('small', { textContent: wire ? '' : 'Right-click the canvas to add an effect. Drag between sockets for a cable; a cable back to an earlier module is a feedback loop. Right-click a cable to unplug it.' }));
    bar.replaceChildren(make('strong', { textContent: `${track.name}: chain map` }), ...items,
      make('button', { textContent: source ? '■ Stop' : '▶ Play', title: 'Play or stop (Space)', className: 'mapPlay', onclick: () => $('play').click() }),
      make('button', { textContent: 'Close', title: 'Back to the arrangement (Esc)', onclick: shut }));
  }

  const point = (e) => { const r = world.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const moduleOf = (id) => world.querySelector(`.mapModule[data-id="${id}"]`);
  // The middle of a socket's dot, on the canvas.
  function port(id, side, which = -1) {
    const el = moduleOf(id);
    const dot = el && (el.querySelector(`.port[data-side="${side}"][data-n="${Math.max(0, which)}"] i`) || el.querySelector(`.port[data-side="${side}"] i`));
    if (!dot) return [0, 0];
    const r = dot.getBoundingClientRect(), w = world.getBoundingClientRect();
    return [r.left + r.width / 2 - w.left, r.top + r.height / 2 - w.top];
  }
  // Follows the pointer from a press until it is let go.
  const drag = (move, up) => {
    const done = (e) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', done); window.removeEventListener('pointercancel', done); up(e); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', done);
    window.addEventListener('pointercancel', done);
  };
  const connect = (from, to, which = 0) => {
    const multi = !!outputsOf(from), named = multi ? which : -1; // a band split's wires say which band
    if (to === 'in' || from === 'out' || track.wires.some((w) => w.from === from && w.to === to && (w.port ?? -1) === named)) return;
    const back = from === to || leadsTo(track.wires, to, from);
    const wire = back ? { from, to, back: true, times: 2, level: -6, delayMs: 0 } : { from, to, level: 0 };
    if (multi) wire.port = which;
    track.wires.push(wire);
    mapPick = { wire };
    marks();
    changed();
  };
  // A cable being drawn, from an output (`from`) or backwards from an input (`to`).
  const pull = (from, to, which = 0) => (down) => {
    if (down.button) return;
    down.stopPropagation();
    down.preventDefault();
    const loose = svg('path', { class: 'cable loose' });
    board.append(loose);
    drag((e) => loose.setAttribute('d', (from ? cablePath(port(from, 'out', which), point(e)) : cablePath(point(e), port(to, 'in'))).d), (e) => {
      loose.remove();
      // (Cables lie over the modules, so what is under one counts.)
      const target = document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest(from ? '[data-to]' : '[data-from]')).find((el) => el && world.contains(el));
      if (target) connect(from || target.dataset.from, to || target.dataset.to, from ? which : Number(target.dataset.port || 0));
    });
  };
  // A module is taken about by its name.
  const move = (id, el) => (down) => {
    if (down.button || down.target.closest('button')) return;
    down.preventDefault();
    section.focus({ preventScroll: true });
    mapPick = id === 'in' || id === 'out' ? null : { fx: id };
    marks();
    drawCables();
    drawBar();
    const start = point(down), was = track.mapAt?.[id] || [el.offsetLeft, el.offsetTop];
    drag((e) => {
      const now = point(e);
      (track.mapAt = track.mapAt || {})[id] = [Math.round(was[0] + now[0] - start[0]), Math.round(was[1] + now[1] - start[1])];
      el.style.left = `${track.mapAt[id][0]}px`;
      el.style.top = `${track.mapAt[id][1]}px`;
      drawCables();
    }, () => {});
  };
  // A box with several outputs (the band split) has one socket for each.
  function outputsOf(id) {
    const fx = track.fx.find((f) => f.id === id), def = fx && Engine.FX[fx.type];
    return def && def.outputs ? def.outputs(fx.params) : null;
  }
  // A socket: a dot and its name, as on a patch module.
  function socket(id, side, n, label) {
    const el = make('div', { className: `port${side === 'out' ? ' from' : ''}` }, make('i'), label);
    el.dataset.side = side;
    el.dataset.n = n;
    el.dataset[side === 'out' ? 'from' : 'to'] = id;
    if (side === 'out') el.dataset.port = n;
    el.onpointerdown = side === 'out' ? pull(id, null, n) : pull(null, id);
    return el;
  }
  const ports = (id, ins, outs) => make('div', { className: 'ports' },
    make('div', {}, ...ins.map((label, n) => socket(id, 'in', n, label))), make('div', {}, ...outs.map((label, n) => socket(id, 'out', n, label))));

  function terminal(id, label) {
    const name = make('div', { className: 'name' }, label);
    const el = make('div', { className: 'patchModule mapModule end' }, name, ports(id, id === 'out' ? ['in'] : [], id === 'in' ? ['out'] : []));
    el.dataset.id = id;
    el.dataset[id === 'in' ? 'from' : 'to'] = id;
    el.style.setProperty('--hue', '#e0556a');
    name.onpointerdown = move(id, el);
    return el;
  }
  function module(fx, index) {
    const def = Engine.FX[fx.type];
    const el = effectDevice(track, fx, index); // its controls, as on its card
    el.classList.add('patchModule', 'mapModule');
    el.classList.toggle('bypassed', !fx.on);
    el.ondragover = el.ondrop = null;
    el.dataset.id = el.dataset.to = el.dataset.from = fx.id;
    el.style.setProperty('--hue', mapHue(fx.id, track));
    const name = make('div', { className: 'name' }, make('span', { textContent: def.name }),
      make('button', { textContent: 'M', className: `bypass${fx.on ? '' : ' on'}`, title: fx.on ? 'Bypass (M)' : 'Bypassed: switch back on (M)', onclick: () => power(fx) }),
      make('button', { textContent: '✕', className: 'eye', title: 'Remove (Delete)', onclick: () => remove(fx.id) }));
    name.onpointerdown = move(fx.id, el);
    el.querySelector(':scope > .title').replaceWith(name);
    const outs = outputsOf(fx.id);
    name.after(ports(fx.id, ['in'], outs && outs.length > 1 ? outs : ['out']));
    // (The large equalizer is on the page under this one: the map makes way, and shows it.)
    el.addEventListener('click', (e) => {
      if (!e.target.closest('.eqLarge')) return;
      e.stopPropagation();
      shut();
      takeUp(fx);
      largeView(true);
    }, true);
    return el;
  }

  function drawCables() {
    const cables = track.wires.map((w) => {
      const low = w.back ? Math.max(...[w.from, w.to].map((id) => { const el = moduleOf(id); return el ? el.offsetTop + el.offsetHeight : 0; })) + 30 : 0;
      const { d, mid } = cablePath(port(w.from, 'out', w.port ?? -1), port(w.to, 'in'), w.back, low);
      const picked = mapPick && mapPick.wire === w;
      const g = svg('g', { class: `wire${w.back ? ' back' : ''}${picked ? ' picked' : ''}${!w.back && w.level <= -60 ? ' mute' : ''}`, style: `--hue:${w.from === 'in' ? '#e0556a' : mapHue(w.from, track)}` },
        svg('path', { class: 'hit', d }), svg('path', { class: 'glow', d }), svg('path', { class: 'cable', d }), svg('path', { class: 'flow', d }));
      if (w.back || w.level) {
        const label = svg('text', { x: mid[0], y: mid[1] + (w.back ? 16 : -9) });
        label.textContent = w.back ? loopText(w) : dbText(w.level);
        g.append(label);
      }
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
        g.append(button(-13, '+', w.back ? 'Add an effect to the way back' : 'Add an effect here', (e) => offer(e)),
          button(13, '✕', 'Delete this cable', () => unwire(w)));
      }
      g.onpointerdown = (e) => { e.preventDefault(); if (e.button) return; section.focus({ preventScroll: true }); mapPick = { wire: w }; marks(); drawCables(); drawBar(); if (e.detail >= 2) offer(e); };
      g.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); unwire(w); };
      return g;
    });
    board.replaceChildren(...cables);
  }

  // Puts the modules where they go (once their sizes can be measured) and runs the cables.
  function layout() {
    if (!section.isConnected) return;
    const els = [...world.querySelectorAll('.mapModule')];
    const sizes = new Map(els.map((el) => [el.dataset.id, { w: el.offsetWidth, h: el.offsetHeight }]));
    mapPlaces(track, sizes);
    if (mapRoom && track.mapAt[mapRoom.id]) { mapMakeRoom(track, sizes, mapRoom); mapRoom = null; }
    for (const el of els) [el.style.left, el.style.top] = track.mapAt[el.dataset.id].map((v) => `${v}px`);
    drawCables();
  }

  world.append(terminal('in', 'Track in'), ...track.fx.map(module), terminal('out', 'Mix out'), board);
  panTo(pan.x, pan.y);
  marks();
  drawBar();

  // The canvas has no edges: empty space is dragged, or scrolled by wheel or two fingers.
  const empty = (e) => e.target === holder || e.target === world || e.target === board;
  holder.addEventListener('pointerdown', (e) => {
    // A press on a socket is the socket's, though a cable lies over it.
    const cable = !e.button && e.target.closest('.wire') && !e.target.closest('.onCable');
    const under = cable && document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest('.port')).find(Boolean);
    if (under) { e.stopPropagation(); under.onpointerdown(e); return; }
    if (e.target.closest('.mapModule')) {
      const id = e.target.closest('.mapModule').dataset.id;
      if (id !== 'in' && id !== 'out') { mapPick = { fx: id }; marks(); }
      return;
    }
    if (!empty(e) || e.button > 1) return;
    e.preventDefault();
    section.focus({ preventScroll: true });
    const x = pan.x - e.clientX, y = pan.y - e.clientY, from = [e.clientX, e.clientY];
    drag((ev) => panTo(ev.clientX + x, ev.clientY + y), (ev) => {
      if (Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) < 4) { mapPick = null; marks(); drawCables(); drawBar(); }
    });
  }, true);
  holder.addEventListener('wheel', (e) => {
    // (A module's own list or scrolling part keeps the wheel.)
    const inner = e.target.closest('.mapModule select, .mapModule .knob, .mapModule input, .mapModule canvas');
    if (e.ctrlKey || inner || e.defaultPrevented) return;
    e.preventDefault();
    const by = e.deltaMode === 1 ? 32 : 1;
    panTo(pan.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * by, pan.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * by);
  }, { passive: false });
  holder.addEventListener('scroll', () => holder.scrollTo(0, 0));
  holder.addEventListener('contextmenu', (e) => {
    if (!empty(e)) return;
    e.preventDefault();
    mapPick = null;
    marks();
    drawCables();
    drawBar();
    offer(e, point(e));
  });

  // (Knobs and pictures change the modules' sizes after they are first on the page.)
  const sized = new ResizeObserver(() => layout());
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
  $('mapToggle').hidden = !state.selected;
  $('mapToggle').className = mapOpen ? 'on' : '';
}

$('mapToggle').onclick = () => { mapOpen = !mapOpen; mapPick = null; showChain(); };
// The cables flow while the sound plays.
new MutationObserver(() => document.querySelector('.device.map')?.classList.toggle('playing', !!source))
  .observe($('play'), { childList: true });
