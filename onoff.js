// Automation of switches: an effect's on/off, a group of effects', a track's mute (which is also its
// instrument's power) and a modulator's. Right-click the switch for "Create on/off automation": a lane
// opens under the track, where blocks are drawn, dragged, stretched, copied and deleted like clips.
// Inside a block the switch is one way, outside it the other (the lane's button says which). Throwing
// the switch by hand takes over until the automation is re-enabled.
//
// Kept on what is switched (fx.onAuto, fx.group.onAuto, track.muteAuto, modulator.onAuto) as
// { blocks: [[from, to]] in samples, val: on inside the blocks, off: taken over by hand }. While it has
// blocks and has not been taken over, the switch itself stays on, and dsp.js does the switching.
'use strict';

const OnOff = (() => {
  // Blocks in order, with those that overlap or touch made one.
  function merge(blocks) {
    const out = [];
    for (const [from, to] of blocks.map((b) => [Math.round(b[0]), Math.round(b[1])]).filter((b) => b[1] > b[0]).sort((a, b) => a[0] - b[0])) {
      const last = out[out.length - 1];
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else out.push([from, to]);
    }
    return out;
  }
  // The same bars at another tempo. `first` is where the grid starts.
  const retimed = (blocks, first, was, now) => blocks.map((b) => b.map((at) => Math.round(first + ((at - first) * was) / now)));

  if (typeof document === 'undefined') return { merge, retimed };

  const live = (a) => DSP.autoLive(a);
  const everyTrack = () => [...state.tracks, state.masterTrack];
  const chainsOf = (track) => [[null, track.fx || []], ...Object.entries(track.subs || {}).map(([key, s]) => [key, s.fx || []])];
  const under = (track, key) => (key === null || typeof subLabel !== 'function' ? '' : `${subLabel(track, key)} · `);

  // One switch that can be automated: how to read and set it and its automation. `ref` finds it again
  // (after an undo or a reload the things themselves are new).
  function item(ref) {
    const { kind, track } = ref;
    if (kind === 'mute') {
      return { ref, words: ['audible', 'muted'], name: 'Mute', get: () => track.muteAuto,
        put: (a) => { if (a) track.muteAuto = a; else delete track.muteAuto; }, on: () => !track.mute, set: (v) => { track.mute = !v; } };
    }
    if (kind === 'mod') {
      const m = (track.modulators || []).find((x) => x.id === ref.id);
      if (!m) return null;
      return { ref, words: ['on', 'off'], name: `Modulator ${String(m.type).toUpperCase()} ${(track.modulators || []).filter((x) => x.type === m.type).indexOf(m) + 1}`,
        get: () => m.onAuto, put: (a) => { if (a) m.onAuto = a; else delete m.onAuto; }, on: () => m.on !== false, set: (v) => { m.on = v; } };
    }
    const list = ref.key === null ? track.fx : track.subs?.[ref.key]?.fx;
    if (!list) return null;
    if (kind === 'fx') {
      const fx = list.find((f) => f.id === ref.id);
      if (!fx) return null;
      return { ref, words: ['on', 'off'], name: under(track, ref.key) + (Engine.FX[fx.type]?.name || fx.type), get: () => fx.onAuto,
        put: (a) => { if (a) fx.onAuto = a; else delete fx.onAuto; }, on: () => FxGroup.isOn(fx), set: (v) => FxGroup.setOn(fx, v) };
    }
    const members = list.filter((f) => f.group?.id === ref.id);
    if (!members.length) return null;
    return { ref, words: ['on', 'off'], name: under(track, ref.key) + members[0].group.name, get: () => members[0].group.onAuto,
      // (Each member carries the group's note, so all of them are written.)
      put: (a) => members.forEach((f) => { if (a) f.group.onAuto = a; else delete f.group.onAuto; }),
      on: () => !members[0].group.off, set: (v) => FxGroup.switchGroup(list, ref.id, v) };
  }

  // Every automated switch of a track.
  function itemsOf(track) {
    const out = [];
    if (track.muteAuto) out.push(item({ kind: 'mute', track }));
    for (const [key, list] of chainsOf(track)) {
      const groups = new Set();
      for (const fx of list) {
        if (fx.onAuto) out.push(item({ kind: 'fx', track, key, id: fx.id }));
        if (fx.group?.onAuto && !groups.has(fx.group.id)) { groups.add(fx.group.id); out.push(item({ kind: 'group', track, key, id: fx.group.id })); }
      }
    }
    for (const m of track.modulators || []) if (m.onAuto) out.push(item({ kind: 'mod', track, id: m.id }));
    return out.filter((i) => i && i.get());
  }
  const count = (track) => itemsOf(track).length;

  // Puts the switch itself where the automation needs it (see the top).
  function sync(it) {
    const a = it.get();
    if (!a || a.off) return;
    const want = a.blocks.length ? true : !a.val;
    if (it.on() !== want) it.set(want);
  }
  // A switch thrown some other way (a key, the chain map, a macro) takes over too.
  function check() {
    if (!state.tracks.length) return;
    for (const track of everyTrack()) {
      for (const it of itemsOf(track)) {
        const a = it.get();
        if (live(a) && !it.on()) it.put({ ...a, off: true });
      }
    }
  }

  // After its blocks or settings changed: make the sound and the page again.
  function commit(it, redraw) {
    sync(it);
    const { track, kind } = it.ref;
    if (kind === 'mod') {
      ModRack.compile();
      if (track.midi) Instruments.moved(track);
    }
    audioChanged();
    if (redraw) { lanes(); showChain(); }
    draw();
  }

  function create(ref) {
    let it = item(ref);
    if (!it) return;
    const { track } = ref;
    const made = !it.get();
    if (made) it.put({ blocks: [], val: !it.on(), off: false });
    track.autoOpen = true;
    track.fold = false;
    track.autoPick = itemKey(it.ref);
    lanes();
    showChain();
    for (const [canvas, drawn] of canvases) if (canvas.isConnected && drawn.track === track && drawn.name === it.name) canvas.scrollIntoView({ block: 'nearest' });
    const a = it.get();
    status(`On/off automation for ${it.name} is over ${track === state.masterTrack ? 'Master' : track.name}: drag on it to draw where it is ${it.words[a.val ? 0 : 1]}.`);
  }
  function enable(it) {
    it.put({ ...it.get(), off: false });
    commit(it, true);
  }
  function remove(it) {
    const a = it.get();
    if (live(a)) it.set(!a.val);
    it.put(null);
    commit(it, true);
  }

  // ------------------------------------------------------------------- the switches
  let controls = [];
  const isOn = (a, at) => DSP.onAt(a, at, state.sr) >= 0.5;
  const playhead = () => (source ? position() : state.cursor);

  // A switch on the page: right-click offers the automation, and using it by hand takes over.
  function control(el, find, kind) {
    el.dataset.onoff = kind;
    el.classList.add('autoable');
    el.onoffRef = find;
    const takeOver = () => {
      const ref = find(), it = ref && item(ref), a = it && it.get();
      if (!live(a)) return;
      // A button flips what is set, so set what is shown first; a tick box says what it wants.
      if (el.tagName === 'BUTTON') it.set(isOn(a, playhead()));
      it.put({ ...a, off: true });
      status(`${it.name} is yours: right-click it, or use its lane, to re-enable the automation.`);
    };
    el.addEventListener(el.tagName === 'BUTTON' ? 'click' : 'change', takeOver, true);
    controls.push({ el, find, kind, seen: false });
    return el;
  }
  const holderOf = (fx) => {
    for (const track of everyTrack()) for (const [key, list] of chainsOf(track)) if (list.includes(fx)) return { track, key };
    return null;
  };
  const fx = (el, effect) => {
    const def = Engine.FX[effect.type];
    if (!def || def.looks || effect.type === 'duck' || effect.type === 'vst') return el;
    effect.id = effect.id || newId();
    return control(el, () => { const at = holderOf(effect); return at && { kind: 'fx', ...at, id: effect.id }; }, 'fx');
  };
  const group = (el, list, id) => control(el, () => {
    const first = list.find((f) => f.group?.id === id), at = first && holderOf(first);
    return at && { kind: 'group', ...at, id };
  }, 'group');
  const mute = (el, track) => control(el, () => ({ kind: 'mute', track }), 'mute');
  const mod = (el, holder, m) => (everyTrack().includes(holder) ? control(el, () => ({ kind: 'mod', track: holder, id: m.id }), 'mod') : el);

  // The switches show where the automation has them at the playback bar.
  function drawControls() {
    controls = controls.filter((c) => c.el.isConnected || !c.seen);
    const at = playhead();
    for (const c of controls) {
      if (!c.el.isConnected) continue;
      c.seen = true;
      const ref = c.find(), it = ref && item(ref), a = it && it.get();
      c.el.classList.toggle('switched', live(a));
      if (!live(a)) continue;
      const now = isOn(a, at);
      if (c.el.tagName === 'BUTTON') c.el.classList.toggle('on', c.el.classList.contains('power') ? now : !now);
      else { const box = c.el.querySelector('input'); if (box) box.checked = now; }
    }
  }

  document.addEventListener('contextmenu', (event) => {
    const el = event.target.closest ? event.target.closest('[data-onoff]') : null;
    if (!el) return;
    const ref = el.onoffRef(), it = ref && item(ref);
    if (!it) return;
    event.preventDefault();
    const { clientX, clientY } = event;
    setTimeout(() => {
      let menu = document.querySelector('.modMenu');
      if (!menu) {
        closeModMenu();
        menu = modMenuBox = make('div', { className: 'modMenu' });
        document.body.append(menu);
        Object.assign(menu.style, { left: `${Math.min(clientX, innerWidth - 240)}px`, top: `${Math.min(clientY, innerHeight - 100)}px` });
      }
      const button = (textContent, run) => make('button', { textContent, onclick: () => { closeModMenu(); menu.remove(); run(); } });
      const a = it.get();
      menu.prepend(...(!a ? [button(ref.kind === 'mute' ? 'Create mute automation' : 'Create on/off automation', () => create(ref))]
        : [a.off ? button('Re-enable automation', () => enable(it)) : button('Show automation', () => create(ref)), button('Remove automation', () => remove(it))]));
    }, 0);
  }, true);

  // ------------------------------------------------------------------- the lanes
  const HOW = 'Drag to draw a block; drag it or its ends; Ctrl+drag copies; double-click or right-click removes; Ctrl+D repeats; Shift is free of the grid';
  const canvases = new Map(); // canvas -> the switch it draws
  let picked = null; // { canvas, from }: the block the keys work on

  const step = (canvas) => Math.max(1, gridStep((canvas.clientWidth / state.view.length) * beatSamples()) * beatSamples());
  const gridded = (canvas, at, event, how = Math.round) => {
    if (!$('snapBeats').checked || (event && (event.shiftKey || event.altKey))) return Math.max(0, Math.round(at));
    const s = step(canvas), first = grid().offset * state.sr;
    return Math.max(0, Math.round(first + how((at - first) / s + (how === Math.floor ? 1e-6 : how === Math.ceil ? -1e-6 : 0)) * s));
  };

  function edit(canvas, track, ref) {
    const now = () => item(ref);
    // A drag is heard as it goes (not more often than every 60 ms).
    let told = 0, later = 0;
    const hear = () => {
      told = performance.now();
      const it = now();
      if (!it || !it.get()) return;
      sync(it);
      if (ref.kind === 'mod') ModRack.compile();
      audioChanged();
    };
    const hearSoon = () => { clearTimeout(later); later = setTimeout(hear, Math.max(0, told + 60 - performance.now())); };
    const hit = (event) => {
      const it = now(), box = canvas.getBoundingClientRect(), x = event.clientX - box.left;
      for (const b of it.get().blocks) {
        const a = xOf(b[0], box.width), z = xOf(b[1], box.width);
        if (x >= a - 5 && x <= z + 5) return { block: b, part: x <= a + Math.min(6, (z - a) / 3) ? 'from' : x >= z - Math.min(6, (z - a) / 3) ? 'to' : 'body' };
      }
      return null;
    };
    const write = (blocks) => now().put({ ...now().get(), blocks });
    const done = (blocks, keep) => {
      const merged = merge(blocks);
      write(merged);
      const held = keep && merged.find((b) => b[0] <= keep[0] && b[1] >= keep[0]);
      picked = held ? { canvas, from: held[0] } : null;
      commit(now(), false);
    };
    const without = (block) => done(now().get().blocks.filter((b) => b !== block));
    canvas.tabIndex = 0;
    canvas.onpointerdown = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      const at = sampleAt(canvas, event), found = hit(event);
      let blocks = now().get().blocks.map((b) => b.slice()), block, part;
      if (found) {
        part = found.part;
        block = blocks.find((b) => b[0] === found.block[0] && b[1] === found.block[1]);
        // Ctrl drags a copy.
        if ((event.ctrlKey || event.metaKey) && part === 'body') blocks.push((block = block.slice()));
      } else {
        const from = gridded(canvas, at, event, Math.floor);
        blocks.push((block = [from, Math.round(from + step(canvas))]));
        part = 'new';
      }
      const was = block.slice(), least = Math.max(1, Math.round(step(canvas) / 8));
      picked = { canvas, from: block[0] };
      write(blocks);
      canvas.setPointerCapture(event.pointerId);
      const move = (e) => {
        const to = sampleAt(canvas, e);
        if (part === 'body') {
          const from = gridded(canvas, was[0] + (to - at), e);
          block[0] = from;
          block[1] = from + (was[1] - was[0]);
        } else if (part === 'from') block[0] = Math.min(gridded(canvas, to, e), block[1] - least);
        else if (part === 'to') block[1] = Math.max(gridded(canvas, to, e), block[0] + least);
        else if (Math.abs(to - at) > step(canvas) / 8) { // drawing it
          if (to >= was[0]) { block[0] = was[0]; block[1] = Math.max(gridded(canvas, to, e, Math.ceil), was[0] + least); }
          else { block[0] = gridded(canvas, to, e, Math.floor); block[1] = was[1]; }
        }
        picked.from = block[0];
        draw();
        hearSoon();
      };
      canvas.onpointermove = move;
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointerup = canvas.onpointercancel = null;
        canvas.onpointermove = hover;
        clearTimeout(later);
        done(blocks, block);
      };
      draw();
    };
    const hover = (event) => { const f = hit(event); canvas.style.cursor = !f ? 'crosshair' : f.part === 'body' ? 'grab' : 'ew-resize'; };
    canvas.onpointermove = hover;
    const drop = (event) => { event.preventDefault(); event.stopPropagation(); const f = hit(event); if (f) without(f.block); };
    canvas.ondblclick = drop;
    canvas.oncontextmenu = drop;
    canvas.onkeydown = (event) => {
      const block = picked?.canvas === canvas && now().get().blocks.find((b) => b[0] === picked.from);
      if (!block) return;
      if (event.key === 'Delete' || event.key === 'Backspace') without(block);
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
        const size = block[1] - block[0];
        done([...now().get().blocks, [block[1], block[1] + size]], [block[1]]);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
  }

  const flip = (it) => { it.put({ ...it.get(), val: !it.get().val }); commit(it, true); };
  // A lane of its own under the track.
  function row(track, it) {
    const a = it.get(), word = it.words[a.val ? 0 : 1];
    const which = make('button', { textContent: `Blocks: ${word}`, title: `What the switch is inside the blocks (outside them it is ${it.words[a.val ? 1 : 0]}). Click to turn that round.`, onclick: () => flip(it) });
    const again = a.off ? make('button', { className: 'reenable', textContent: 'Re-enable', title: 'It was switched by hand: follow the blocks again', onclick: () => enable(it) }) : '';
    const what = make('div', { className: 'what' }, make('b', {}, `${it.name} · on/off`), which, again);
    const canvas = make('canvas', { className: 'onoffLane', title: HOW });
    canvases.set(canvas, { track, ref: it.ref, name: it.name });
    edit(canvas, track, it.ref);
    return make('div', { className: 'autoRow onoffRow' }, what, canvas);
  }
  // Over the track's own lane. `others` are what else is automated there, drawn faintly.
  function attach(canvas, track, it, others) {
    canvas.title = HOW;
    canvases.set(canvas, { track, ref: it.ref, name: it.name, others });
    edit(canvas, track, it.ref);
  }

  function drawLanes() {
    for (const [canvas, { ref, others }] of canvases) {
      if (!canvas.isConnected) { canvases.delete(canvas); continue; }
      const it = item(ref), a = it && it.get();
      if (!a) continue;
      const { g, w, h, ratio } = fit(canvas);
      if (others) {
        g.fillStyle = 'rgba(10, 12, 16, .35)'; // the clips under it, dimmed
        g.fillRect(0, 0, w, h);
        g.globalAlpha = 0.25;
        g.strokeStyle = '#ffd08a';
        g.lineWidth = ratio;
        for (const other of others()) {
          if (!other.curve || !other.curve.entry.points.length) continue;
          g.beginPath();
          for (const [at, v] of other.curve.entry.points) g.lineTo(xOf(at, w), h - v * h);
          g.stroke();
        }
        g.globalAlpha = 1;
      } else beatLines(g, w, h);
      g.font = `${10 * ratio}px system-ui`;
      for (const [from, to] of a.blocks) {
        const x = xOf(from, w), wide = Math.max(2, xOf(to, w) - x);
        g.fillStyle = a.off ? '#6b738066' : '#ff9d2e99';
        g.fillRect(x, 2 * ratio, wide, h - 4 * ratio);
        g.strokeStyle = picked?.canvas === canvas && picked.from === from ? '#fff' : a.off ? '#6b7380' : '#ff9d2e';
        g.lineWidth = ratio;
        g.strokeRect(x + 0.5, 2 * ratio, wide - 1, h - 4 * ratio);
        const word = it.words[a.val ? 0 : 1];
        if (g.measureText(word).width + 8 * ratio < wide) { g.fillStyle = '#fff'; g.fillText(word, x + 4 * ratio, h / 2 + 3.5 * ratio); }
      }
      if (!a.blocks.length) { g.fillStyle = '#6b7380'; g.fillText(`Drag to draw where it is ${it.words[a.val ? 0 : 1]}`, 8 * ratio, h / 2 + 3.5 * ratio); }
      g.fillStyle = '#fff';
      g.fillRect(xOf(playhead(), w), 0, 1, h);
    }
  }
  function drawAll() { drawLanes(); drawControls(); }

  // A new tempo: the blocks stay on their bars.
  function retime(was, now) {
    if (was === now || !(was > 0) || !(now > 0)) return;
    const first = grid().offset * state.sr;
    for (const track of everyTrack()) {
      for (const it of itemsOf(track)) it.put({ ...it.get(), blocks: retimed(it.get().blocks, first, was, now) });
    }
  }

  document.head.append(Object.assign(document.createElement('style'), { textContent: `
    .autoRow.onoffRow canvas { min-height: 0; touch-action: none; }
    .autoRow.onoffRow .what { flex-direction: row; flex-wrap: wrap; align-items: center; padding: 2px 8px; }
    .onoffRow .what b { flex: 1 0 100%; }
    canvas.onoffLane:focus { outline: 1px solid #ff9d2e66; }
    .onoffRow button.reenable { color: #ff9d2e; }
    label.switched, button.switched { outline: 1px dashed #ff9d2e; outline-offset: 1px; }` }));

  return { merge, retimed, fx, group, mute, mod, count, itemsOf, check, retime, row, attach, flip, enable, remove, draw: drawAll, create };
})();
if (typeof module !== 'undefined') module.exports = OnOff;
