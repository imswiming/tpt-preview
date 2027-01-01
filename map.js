// The chain map: a track's effects as boxes joined by cables, so the sound can split into paths,
// meet again, and loop back on itself. The audio follows track.wires (see Engine.FX.map).
'use strict';

let mapOpen = false;
let mapPick = null; // { fx: id } or { wire } — what is selected on the map

const NODE_W = 128, NODE_H = 58;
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

// Where each box sits. Ones not placed yet go by how far along the chain they are.
function mapPlaces(track) {
  track.map = track.map || {};
  const depth = new Map([['in', 0]]);
  for (let pass = 0; pass <= track.fx.length; pass++) {
    for (const w of track.wires) if (!w.back && depth.has(w.from) && w.to !== 'out') depth.set(w.to, Math.max(depth.get(w.to) || 0, depth.get(w.from) + 1));
  }
  const taken = Object.values(track.map);
  for (const fx of track.fx) {
    if (track.map[fx.id]) continue;
    const x = 80 + ((depth.get(fx.id) || 1) - 1) * (NODE_W + 56);
    let y = 34;
    while (taken.some(([tx, ty]) => Math.abs(tx - x) < NODE_W && Math.abs(ty - y) < NODE_H + 8)) y += NODE_H + 22;
    track.map[fx.id] = [x, y];
    taken.push(track.map[fx.id]);
  }
  const right = Math.max(80, ...track.fx.map((f) => track.map[f.id][0] + NODE_W));
  return { ...track.map, in: track.map.in || [12, 34], out: track.map.out || [right + 56, 34] };
}

const svg = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
};

// A small picture of what each effect does.
const GLYPHS = {
  graph: 'M0 10 C6 10 7 2 11 2 S16 16 21 14 S26 8 30 8', eq: 'M0 8 H30 M7 3 V13 M15 1 V9 M23 6 V16',
  gain: 'M2 14 L28 14 L28 2 Z', filter: 'M0 14 C6 14 6 4 10 4 H20 C24 4 24 14 30 14',
  shifter: 'M2 4 H16 M12 1 L16 4 L12 7 M28 12 H14 M18 9 L14 12 L18 15', harmonics: 'M3 16 V2 M11 16 V7 M19 16 V10 M27 16 V13',
  spectral: 'M0 6 H30 M4 16 V8 M10 16 V6 M16 16 V11 M22 16 V6 M28 16 V9', maximiser: 'M0 3 H30 M0 15 L6 4 L10 3 L15 14 L20 3 L24 3 L30 15',
  limiter: 'M0 4 H30 M0 12 Q5 -2 9 4 H13 Q17 22 21 8 T30 10', fshift: 'M2 16 V8 M8 16 V4 M12 9 H24 M20 5 L24 9 L20 13',
  vst: 'M6 6 H24 V15 H6 Z M11 6 V1 M19 6 V1', duck: 'M0 4 H8 C12 4 11 15 15 15 S19 4 30 4', widener: 'M12 4 L3 9 L12 14 M18 4 L27 9 L18 14 M3 9 H27',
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
function cablePath([x1, y1], [x2, y2], back) {
  if (back) {
    const low = Math.max(y1, y2) + 74;
    return { d: `M${x1} ${y1} C${x1 + 60} ${y1} ${x1 + 60} ${low} ${x1} ${low} L${x2} ${low} C${x2 - 60} ${low} ${x2 - 60} ${y2} ${x2} ${y2}`, mid: [(x1 + x2) / 2, low] };
  }
  const bend = Math.max(36, Math.abs(x2 - x1) / 2);
  return { d: `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, mid: [(x1 + x2) / 2, (y1 + y2) / 2] };
}

function mapDevice(track) {
  wireUp(track);
  if (mapPick && mapPick.wire && !track.wires.includes(mapPick.wire)) mapPick = null;
  const board = svg('svg', { class: 'mapBoard' });
  const bar = make('div', { className: 'mapBar' });
  const holder = make('div', { className: 'mapScroll' }, board);
  const section = make('section', { className: `device map${source ? ' playing' : ''}` },
    make('div', { className: 'title', textContent: `${track.name}: chain map` }), bar, holder);
  section.tabIndex = 0;

  const changed = () => { drawBoard(); drawBar(); audioChanged(); };
  const unwire = (wire) => { track.wires.splice(track.wires.indexOf(wire), 1); mapPick = null; changed(); };
  section.onkeydown = (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && mapPick && mapPick.wire && e.target === section) { e.preventDefault(); e.stopPropagation(); unwire(mapPick.wire); }
  };

  // A new effect goes into the selected cable, between its two ends; on a loop's cable it goes on
  // the way back only; with no cable selected it goes last.
  function insert(type) {
    const fx = newEffect(type), wire = mapPick && mapPick.wire;
    let kept = null;
    if (wire) {
      fx.id = newId();
      const places = mapPlaces(track), [x1, y1] = places[wire.from], [x2, y2] = places[wire.to];
      if (wire.back) { // after any already on the way back
        kept = { ...wire, from: fx.id };
        track.map[fx.id] = [x1, y1 + NODE_H + 30];
        track.wires.splice(track.wires.indexOf(wire), 1, { from: wire.from, to: fx.id, level: 0 }, kept);
      } else {
        // Between the two boxes, dropping below if there isn't room.
        const x = Math.max(0, (x1 + x2) / 2), crowded = Math.abs(x2 - x1) < 2 * NODE_W;
        track.map[fx.id] = [x, (y1 + y2) / 2 + (crowded ? NODE_H + 26 : 0)];
        track.wires.splice(track.wires.indexOf(wire), 1, { from: wire.from, to: fx.id, level: wire.level || 0 }, { from: fx.id, to: wire.to, level: 0 });
      }
    }
    track.fx.push(fx);
    tidyWires(track);
    // A loop stays selected, so that the next one can be added to it.
    mapPick = kept ? { wire: kept } : { fx: fx.id };
    chainChanged();
  }

  // The effects to choose from, at a place on the board.
  function menu([x, y]) {
    closeMenu();
    const list = make('div', { className: 'mapMenu' },
      ...Object.entries(Engine.FX).filter(([, def]) => !def.hidden).map(([type, def]) => make('button', { textContent: def.name, onclick: () => insert(type) })));
    holder.append(list);
    list.style.left = `${Math.max(holder.scrollLeft, Math.min(x, holder.scrollLeft + holder.clientWidth - list.offsetWidth - 4))}px`;
    list.style.top = `${Math.max(holder.scrollTop, Math.min(y, holder.scrollTop + holder.clientHeight - list.offsetHeight - 4))}px`;
  }
  const closeMenu = () => holder.querySelector('.mapMenu')?.remove();

  function drawBar() {
    const add = make('select');
    add.add(new Option(mapPick && mapPick.wire && mapPick.wire.back ? '+ Add to the loop’s chain…' : '+ Add effect…', ''));
    for (const [type, def] of Object.entries(Engine.FX)) if (!def.hidden) add.add(new Option(def.name, type));
    add.onchange = () => { if (add.value) insert(add.value); };
    const items = [add];
    const wire = mapPick && mapPick.wire;
    if (wire) {
      const slider = (label, min, max, step, value, show, set) => {
        const input = make('input', { type: 'range', min, max, step });
        input.value = value;
        const output = make('output', { textContent: show(value) });
        input.oninput = () => { set(Number(input.value)); output.textContent = show(Number(input.value)); drawBoard(); audioChanged(); };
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
    items.push(make('button', { textContent: 'Tidy', title: 'Put the boxes back in order', onclick: () => { track.map = {}; drawBoard(); } }),
      make('button', { textContent: 'Straight chain', title: 'Undo all the wiring: one effect after another', onclick: () => { delete track.wires; delete track.map; wireUp(track); mapPick = null; changed(); } }),
      make('small', { textContent: wire ? '' : 'Drag between dots to draw a cable. Click one for + (add an effect in it) and ✕ (delete). A cable back to an earlier box is a feedback loop.' }));
    bar.replaceChildren(...items);
  }

  function drawBoard() {
    const at = mapPlaces(track);
    // A box with several outputs (the band split) has one socket for each, down its right side.
    const outputsOf = (id) => {
      const fx = track.fx.find((f) => f.id === id), def = fx && Engine.FX[fx.type];
      return def && def.outputs ? def.outputs(fx.params) : null;
    };
    const port = (id, side, which = -1) => {
      if (id === 'in' || id === 'out') return [at[id][0] + (id === 'in' ? 44 : 0), at[id][1] + NODE_H / 2];
      const outs = side === 'out' && which >= 0 && outputsOf(id);
      if (outs && outs.length > 1) return [at[id][0] + NODE_W, at[id][1] + 22 + ((NODE_H - 28) * (Math.min(which, outs.length - 1) + 0.5)) / outs.length];
      return [at[id][0] + (side === 'out' ? NODE_W : 0), at[id][1] + NODE_H / 2];
    };
    const point = (e) => { const r = board.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

    // Follows the pointer from a press until it is let go.
    const drag = (move, up) => {
      const done = (e) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', done); up(e); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', done);
    };
    const connect = (from, to, which = 0) => {
      closeMenu();
      const multi = !!outputsOf(from), named = multi ? which : -1; // a band split's wires say which band
      if (to === 'in' || from === 'out' || track.wires.some((w) => w.from === from && w.to === to && (w.port ?? -1) === named)) return;
      const back = from === to || leadsTo(track.wires, to, from);
      const wire = back ? { from, to, back: true, times: 2, level: -6, delayMs: 0 } : { from, to, level: 0 };
      if (multi) wire.port = which;
      track.wires.push(wire);
      mapPick = { wire };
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
        const under = document.elementFromPoint(e.clientX, e.clientY);
        const target = under?.closest(from ? '[data-to]' : '[data-from]');
        if (target && board.contains(target)) connect(from || target.dataset.from, to || target.dataset.to, from ? which : Number(target.dataset.port || 0));
      });
    };
    const move = (id) => (down) => {
      if (down.button) return;
      down.preventDefault();
      const start = point(down), was = at[id];
      let moved = false;
      drag((e) => {
        const now = point(e);
        if (!moved && Math.hypot(now[0] - start[0], now[1] - start[1]) < 4) return;
        moved = true;
        track.map[id] = [Math.max(0, was[0] + now[0] - start[0]), Math.max(0, was[1] + now[1] - start[1])];
        drawBoard();
      }, () => {
        if (moved || id === 'in' || id === 'out') return;
        mapPick = { fx: id };
        showChain();
      });
    };

    const cables = track.wires.map((w) => {
      const { d, mid } = cablePath(port(w.from, 'out', w.port ?? -1), port(w.to, 'in'), w.back);
      const picked = mapPick && mapPick.wire === w;
      const g = svg('g', { class: `wire${w.back ? ' back' : ''}${picked ? ' picked' : ''}${!w.back && w.level <= -60 ? ' mute' : ''}`, style: `--hue:${mapHue(w.from, track)}` },
        svg('path', { class: 'hit', d }), svg('path', { class: 'glow', d }), svg('path', { class: 'cable', d }), svg('path', { class: 'flow', d }),
        svg('path', { class: 'arrow', d: 'M-5 -5 L5 0 L-5 5 Z', transform: `translate(${mid[0]} ${mid[1]}) rotate(${w.back ? 180 : 0})` }));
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
          b.onpointerdown = (e) => { e.preventDefault(); e.stopPropagation(); click(); };
          return b;
        };
        g.append(button(-13, '+', w.back ? 'Add an effect to the way back' : 'Add an effect here', () => menu([mid[0] - 80, mid[1]])),
          button(13, '✕', 'Delete this cable', () => unwire(w)));
      }
      g.onpointerdown = (e) => { e.preventDefault(); closeMenu(); section.focus(); mapPick = { wire: w }; drawBoard(); drawBar(); };
      g.ondblclick = (e) => menu(point(e));
      g.oncontextmenu = (e) => { e.preventDefault(); unwire(w); };
      return g;
    });

    const end = (id, label) => {
      const [x, y] = at[id];
      const text = svg('text', { x: x + 22, y: y + NODE_H / 2 + 34 });
      text.textContent = label;
      const g = svg('g', { class: 'end', 'data-to': id },
        svg('rect', { x, y: y + 7, width: 44, height: 44, rx: 22 }),
        svg('path', { d: 'M-9 0 H7 M1 -7 L9 0 L1 7', transform: `translate(${x + 22} ${y + NODE_H / 2})` }), text);
      g.onpointerdown = move(id);
      const [px, py] = port(id, id === 'in' ? 'out' : 'in');
      const dot = svg('circle', { class: `port${id === 'in' ? ' from' : ''}`, cx: px, cy: py, r: 7, [id === 'in' ? 'data-from' : 'data-to']: id });
      dot.onpointerdown = id === 'in' ? pull('in') : pull(null, 'out');
      return [g, dot];
    };

    const boxes = track.fx.flatMap((fx) => {
      const [x, y] = at[fx.id], def = Engine.FX[fx.type];
      const name = svg('text', { class: 'name', x: x + 24, y: y + 15 });
      name.textContent = def.name.replace(/ \(.*\)/, '').slice(0, 17);
      const power = svg('circle', { class: 'power', cx: x + 12, cy: y + 11, r: 4.5 });
      power.onpointerdown = (e) => { e.stopPropagation(); fx.on = !fx.on; chainChanged(); };
      const box = svg('g', { class: `node${fx.on ? '' : ' off'}${mapPick && mapPick.fx === fx.id ? ' picked' : ''}`, 'data-to': fx.id, 'data-from': fx.id, style: `--hue:${mapHue(fx.id, track)}` },
        svg('rect', { class: 'body', x, y, width: NODE_W, height: NODE_H, rx: 5 }),
        svg('path', { class: 'head', d: `M${x} ${y + 22} V${y + 7} Q${x} ${y} ${x + 7} ${y} H${x + NODE_W - 7} Q${x + NODE_W} ${y} ${x + NODE_W} ${y + 7} V${y + 22} Z` }),
        svg('path', { class: 'stripe', d: `M${x + 3} ${y + 1.5} H${x + NODE_W - 3}` }),
        name, power,
        svg('path', { class: 'glyph', d: GLYPHS[fx.type] || GLYPHS.gain, transform: `translate(${x + NODE_W / 2 - 24} ${y + 29}) scale(1.6 1.3)` }));
      box.onpointerdown = move(fx.id);
      const into = svg('circle', { class: 'port', cx: x, cy: y + NODE_H / 2, r: 6.5, 'data-to': fx.id, style: `--hue:${mapHue(fx.id, track)}` });
      into.onpointerdown = pull(null, fx.id);
      const outs = outputsOf(fx.id);
      if (outs && outs.length > 1) {
        const sockets = outs.flatMap((label, k) => {
          const [px, py] = port(fx.id, 'out', k);
          const socket = svg('circle', { class: 'port from', cx: px, cy: py, r: 6, 'data-from': fx.id, 'data-port': k, style: `--hue:${mapHue(fx.id, track)}` });
          socket.onpointerdown = pull(fx.id, null, k);
          const tag = svg('text', { class: 'portTag', x: px - 10, y: py + 4, 'text-anchor': 'end' });
          tag.textContent = label;
          return [tag, socket];
        });
        return [box, into, ...sockets];
      }
      const from = svg('circle', { class: 'port from', cx: x + NODE_W, cy: y + NODE_H / 2, r: 6.5, 'data-from': fx.id, style: `--hue:${mapHue(fx.id, track)}` });
      from.onpointerdown = pull(fx.id);
      return [box, into, from];
    });

    const places = Object.values(at);
    board.setAttribute('width', Math.max(...places.map(([x]) => x)) + NODE_W + 20);
    board.setAttribute('height', Math.max(...places.map(([, y]) => y)) + NODE_H + (track.wires.some((w) => w.back) ? 56 : 20));
    board.replaceChildren(...cables, ...end('in', 'Track'), ...end('out', 'Mix'), ...boxes);
  }

  board.onpointerdown = (e) => { if (e.target === board) closeMenu(); };
  drawBar();
  drawBoard();
  return section;
}

function showMapButton() {
  $('mapToggle').hidden = !state.selected;
  $('mapToggle').className = mapOpen ? 'on' : '';
  $('dock').classList.toggle('mapping', mapOpen && !!state.selected);
}

$('mapToggle').onclick = () => { mapOpen = !mapOpen; mapPick = null; showChain(); };
// The cables flow while the sound plays.
new MutationObserver(() => document.querySelector('.device.map')?.classList.toggle('playing', !!source))
  .observe($('play'), { childList: true });
