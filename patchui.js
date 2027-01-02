// The patch bay's screen: modules to drag about, cables from output to input, and the examples.
// Edits the patch of a Patch synth track or a Patch effect in place. Shares app.js's and tracks.js's state.
'use strict';

const PatchUI = (() => {
  const { MODULES, PRESETS, defaults } = Modular;
  const HUES = { 'In / out': '#e0556a', Oscillators: '#e8c547', Phase: '#b78cf0', Random: '#8fd06c', 'LFO and time': '#4cc2ff', Data: '#5b8cff',
    Envelopes: '#ff9d2e', Filters: '#ff6f91', Shapers: '#f2784b', 'Delay / FX': '#4fd1c5', 'Mix and maths': '#a0a8b8', 'Triggers and chance': '#c7e05a', 'App effects': '#ff8fd0' };
  const hue = (type) => HUES[MODULES[type].group];
  const svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

  let open = null; // { kind: 'synth' | 'effect', patch(), set(patch), changed() }
  let picked = null; // the port a cable is being run from: { id, out, i, el }
  let panel, world, cables;

  // The patch is replaced, not altered, so that what is playing and what is recorded notice.
  function edit(change, redraw = false) {
    const next = { ...open.patch(), modules: open.patch().modules.map((m) => ({ ...m, params: { ...m.params } })), cables: open.patch().cables.slice() };
    change(next);
    // A knob whose last cable has gone forgets the range the cable moved it over, so that nothing of
    // the modulation stays behind, or comes back with the next cable.
    for (const c of open.patch().cables) {
      if (typeof c.to[1] !== 'string' || c.to[1] === 'lr' || next.cables.some((x) => x.to[0] === c.to[0] && x.to[1] === c.to[1])) continue;
      const m = next.modules.find((x) => x.id === c.to[0]);
      if (m) delete m.params[`~${c.to[1]}`];
    }
    const moved = follow(next);
    open.set(next);
    open.changed();
    if (redraw) show(); else wires();
    if (moved && chosen) rangeBar();
  }

  // Knobs set to follow their signal: its range is worked out again after every change, from the
  // settings where that can be done, and by listening (a moment after the last change) where not.
  let listening = 0;
  const round = (span) => span.map((v) => Number(v.toPrecision(4)));
  const followers = (p) => p.modules.flatMap((m) => Object.keys(m.params).filter((k) => k[0] === '~' && m.params[k]?.auto).map((k) => [m, k]));
  function take(m, key, span) {
    const range = m.params[key], from = span && span[1] - span[0] > 1e-6 ? round(span) : null;
    if (!from || String(from) === String(range.from)) return false;
    m.params[key] = { ...range, from };
    return true;
  }
  function follow(p) {
    let moved = false, unknown = false;
    for (const [m, key] of followers(p)) {
      const span = Modular.reach(p, m.id, key.slice(1));
      if (span) moved = take(m, key, span) || moved; else unknown = true;
    }
    clearTimeout(listening);
    if (unknown) listening = setTimeout(() => {
      if (panel.hidden) return;
      const now = open.patch();
      const heard = followers(now).filter(([m, key]) => !Modular.reach(now, m.id, key.slice(1))).map(([m, key]) => [m.id, key, Modular.inputSpan(now, m.id, key.slice(1))]);
      const next = { ...now, modules: now.modules.map((m) => ({ ...m, params: { ...m.params } })) };
      let any = false;
      for (const [id, key, span] of heard) any = take(next.modules.find((m) => m.id === id), key, span) || any;
      if (!any) return;
      open.set(next);
      open.changed();
      wires();
      if (chosen) rangeBar();
    }, 400);
    return moved;
  }

  const pan = { x: 0, y: 0 };
  // The modules boxed together (Shift and drag over empty space): moved, muted and removed as one.
  const many = new Set();
  const markMany = () => { for (const el of world.querySelectorAll('.patchModule')) el.classList.toggle('many', many.has(el.dataset.id)); };
  function boxSelect(down) {
    const from = [down.clientX, down.clientY], box = make('div', { id: 'patchBox' });
    const at = (x, y) => { const w = world.getBoundingClientRect(); return [x - w.left, y - w.top]; };
    world.append(box);
    select(null);
    active = null;
    marked();
    many.clear();
    markMany();
    const move = (ev) => {
      const [x0, y0] = at(...from), [x1, y1] = at(ev.clientX, ev.clientY);
      Object.assign(box.style, { left: `${Math.min(x0, x1)}px`, top: `${Math.min(y0, y1)}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
      many.clear();
      for (const el of world.querySelectorAll('.patchModule[data-id]')) {
        if (el.offsetLeft < Math.max(x0, x1) && el.offsetLeft + el.offsetWidth > Math.min(x0, x1) && el.offsetTop < Math.max(y0, y1) && el.offsetTop + el.offsetHeight > Math.min(y0, y1)) many.add(el.dataset.id);
      }
      markMany();
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); box.remove(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  function removeMany() {
    const patch = open.patch(), gone = new Set(many);
    // (A synth keeps one MIDI input.)
    const keys = patch.modules.filter((m) => m.type === 'midi');
    if (open.kind === 'synth' && keys.every((m) => gone.has(m.id))) gone.delete(keys[0]?.id);
    many.clear();
    edit((p) => {
      p.modules = p.modules.filter((x) => !gone.has(x.id));
      p.cables = p.cables.filter((c) => !gone.has(c.from[0]) && !gone.has(c.to[0]));
      if (p.assign) p.assign = p.assign.filter((a) => !gone.has(a.from) && !gone.has(a.to[0]));
    }, true);
  }
  function muteMany() {
    const can = (m) => many.has(m.id) && MODULES[m.type] && !MODULES[m.type].quiet && MODULES[m.type].outputs.length;
    // (Any still on: mute them all. All muted: switch them all back on.)
    const on = open.patch().modules.some((m) => can(m) && !m.off);
    edit((p) => { for (const m of p.modules) if (can(m)) { if (on) m.off = true; else delete m.off; } }, true);
  }
  function panTo(x, y) {
    Object.assign(pan, { x, y });
    world.style.transform = `translate(${x}px, ${y}px)`;
    world.parentNode.style.backgroundPosition = `${x}px ${y}px`;
  }

  function build() {
    if (panel) return;
    panel = make('div', { id: 'patchPanel', hidden: true });
    world = make('div', { id: 'patchWorld' });
    cables = svg('svg', { id: 'patchCables' });
    panel.append(make('div', { className: 'strip' }), make('div', { id: 'patchScroll' }, world));
    document.body.append(panel);
    // The canvas has no edges: it is moved under the window, by dragging empty space, by two fingers
    // on a touchpad or by the wheel.
    const view = panel.querySelector('#patchScroll');
    const empty = (e) => e.target === view || e.target === world || e.target === cables;
    view.addEventListener('pointerdown', (e) => {
      const hit = e.target.closest('.patchModule')?.dataset.id;
      const knob = e.target.closest('[data-knob]');
      if (knob) { const [id, key] = knob.dataset.knob.split(':'); lastKnob = { id, key }; }
      if (e.target.closest('.copies, .assignDots')) return; // (a dot is for dragging: selecting then would shift the canvas under it)
      // (Taking hold of a module by its name lets go of any cable, so Delete and M are about the module.)
      if ((chosenCable || chosenOutput) && e.target.closest('.patchModule > .name')) select(null);
      // (Pressing a module outside the box lets the boxed ones go.)
      if (hit && !many.has(hit) && many.size) { many.clear(); markMany(); }
      if (hit ? hit !== active : empty(e) && active && !e.shiftKey) { active = hit || null; marked(); }
    }, true);
    view.addEventListener('pointerdown', (e) => {
      if (!empty(e) || e.button > 1) return;
      e.preventDefault();
      picked = null;
      marks();
      if (e.shiftKey && !e.button) { boxSelect(e); return; }
      const began = [e.clientX, e.clientY];
      const x = pan.x - e.clientX, y = pan.y - e.clientY;
      const move = (ev) => panTo(ev.clientX + x, ev.clientY + y);
      const up = (ev) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        // A click on empty space (not a drag of it) lets the cable go.
        if (Math.hypot(ev.clientX - began[0], ev.clientY - began[1]) < 4) { select(null); many.clear(); markMany(); }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    view.addEventListener('wheel', (e) => {
      // (A module with a list of its own to scroll keeps the wheel.)
      if (e.ctrlKey || e.target.closest('select')) return;
      e.preventDefault();
      const by = e.deltaMode === 1 ? 32 : 1;
      panTo(pan.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * by, pan.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * by);
    }, { passive: false });
    // (A browser may still scroll the window to bring something into view.)
    view.addEventListener('scroll', () => view.scrollTo(0, 0));
    view.addEventListener('contextmenu', (e) => { if (empty(e)) offer(e); });
    // Cables lie over the modules, so one can cover a socket: a press on a socket's dot is the
    // socket's, whatever lies over it.
    const socket = (e) => (e.target.cable ? dotAt(e.clientX, e.clientY) : null);
    view.addEventListener('pointerdown', (e) => {
      const port_ = e.button ? null : socket(e);
      if (!port_) return;
      e.preventDefault();
      e.stopPropagation();
      port_.onpointerdown(e);
    }, true);
    view.addEventListener('pointermove', (e) => { if (e.target.cable) e.target.style.cursor = socket(e) ? 'crosshair' : ''; });
    window.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) shut(); }, true);
    window.addEventListener('keydown', (e) => {
      if (panel.hidden || !FloatWin.keys(panel)) return;
      // With a cable selected, Delete and Escape are about it, and nothing behind the panel gets them.
      const typing = e.target.matches?.('textarea, select, input:not([type=range]):not([type=checkbox])');
      if (chosenCable && !typing && (e.key === 'm' || e.key === 'M') && !e.ctrlKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        muteChosen();
        return;
      }
      if (chosenOutput && !chosenCable && !typing && e.key === 'Escape' && !menu) {
        e.preventDefault();
        e.stopImmediatePropagation();
        select(null);
        return;
      }
      if (chosenCable && !typing && (e.key === 'Delete' || e.key === 'Backspace' || (e.key === 'Escape' && !menu))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === 'Escape') select(null); else removeChosen();
        return;
      }
      // With a knob's range bar up (its socket or scope may not be what was last pressed), Delete
      // takes away what moves that knob.
      if (!many.size && !menu && !typing && chosen && (e.key === 'Delete' || e.key === 'Backspace') && moving(chosen.id, chosen.key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        unmodulate(chosen.id, chosen.key);
        return;
      }
      if (many.size && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && ['delete', 'backspace', 'm', 'escape'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const key = e.key.toLowerCase();
        if (key === 'escape') { many.clear(); markMany(); } else if (key === 'm') { if (!e.repeat) muteMany(); } else removeMany();
        return;
      }
      if (active && !typing && e.key.toLowerCase() === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
        e.preventDefault();
        e.stopImmediatePropagation();
        muteModule(active);
        return;
      }
      if (active && !typing && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        removeModule(active);
        return;
      }
      if (e.key === 'Escape') { if (menu) return shut(); panel.hidden = true; showChain(); }
    }, true);
  }

  function strip() {
    const patch = open.patch(), bar = panel.firstChild;
    const examples = make('select', { title: 'Replace the patch with an example' });
    examples.add(new Option('Examples…', ''));
    for (const name of Object.keys(PRESETS[open.kind])) examples.add(new Option(name, name));
    examples.onchange = () => {
      if (!examples.value) return;
      const made = PRESETS[open.kind][examples.value]();
      // A recording that was loaded stays; an example's own gives way to it.
      open.set({ ...made, sample: patch.sample && !patch.sample.demo ? patch.sample : made.sample });
      open.changed();
      show();
    };
    const add = make('select', { title: 'Put a new module on the patch' });
    add.add(new Option('＋ Add module…', ''));
    for (const group of Object.keys(HUES)) {
      const set = make('optgroup', { label: group });
      for (const [type, def] of Object.entries(MODULES)) if (def.group === group && !def.hidden && (open.kind === 'effect' || type !== 'audioin')) set.append(new Option(def.name, type));
      add.append(set);
    }
    add.onchange = () => {
      if (!add.value) return;
      const step = (open.patch().modules.length % 5) * 24;
      insert(add.value, 40 + step - pan.x, 40 + step - pan.y);
    };
    const quality = make('select', { title: 'How many times faster than the track the patch runs. Higher keeps fast modulation clean; lower uses less CPU.' });
    for (const n of [1, 2, 4]) quality.add(new Option(`${n}× quality`, n));
    quality.value = patch.quality || 4;
    quality.onchange = () => edit((p) => { p.quality = Number(quality.value); });
    const parts = [make('strong', { textContent: open.kind === 'synth' ? 'Patch synth' : 'Patch effect' }), examples, add, quality,
      make('button', { textContent: '🎲 Randomise knob', title: 'A chance setting for the knob you last clicked', onclick: randomKnob }),
      make('button', { textContent: '🎲 Randomise module', title: 'Chance settings for every knob of the module you clicked (levels stay)', onclick: randomModule })];
    if (open.kind === 'synth') {
      patch.macros = patch.macros || [0, 0, 0, 0];
      patch.macros.forEach((v, n) => {
        const input = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: v });
        input.knobDefault = 0;
        input.oninput = () => edit((p) => { p.macros = p.macros.slice(); p.macros[n] = Number(input.value); });
        parts.push(make('label', {}, `Macro ${n + 1}`, input));
      });
    }
    if (patch.modules.some((m) => m.type === 'sampler' || (m.type === 'grains' && !m.params.source))) {
      parts.push(sampleButton(patch.sample ? `Sample: ${patch.sample.name}` : 'Load a sample'));
    }
    parts.push(make('button', { textContent: 'Copy JSON', title: 'Copies this patch, with what Claude needs to know to build or change one', onclick: copyJson }),
      make('button', { textContent: 'Paste JSON', title: 'Replaces this patch with one on the clipboard (Ctrl+Z puts it back)', onclick: pasteJson }));
    parts.push(make('button', { textContent: source ? 'Stop' : 'Play', onclick: () => { if (source) stop(); else play(); strip(); } }),
      make('button', { textContent: 'Close', onclick: () => { panel.hidden = true; showChain(); } }),
      make('small', { textContent: 'Drag from one port to another (or click both) to wire them; drop a cable on a knob to have it turn that knob. Right-click empty space or a cable to add a module there. Click a cable to see its signal on a scope; Delete then removes it, M or a double-click mutes it. Shift and drag empty space to box several modules. Several cables into one input add up.' }));
    bar.replaceChildren(...parts);
  }

  // ------------------------------------------------------------ the patch as text
  // Recordings and other long runs of numbers are left out of the text and named instead; pasting
  // puts back the ones this patch (or the one last copied) has under those names.
  const kept = new Map();
  const long = (v) => ArrayBuffer.isView(v) || (Array.isArray(v) && v.length > 256 && typeof v[0] === 'number') || (Array.isArray(v) && ArrayBuffer.isView(v[0]));
  function lighten(v, path) {
    if (long(v)) { kept.set(path, v); return { $keep: path }; }
    if (Array.isArray(v)) return v.map((x, i) => lighten(x, `${path}.${x?.id ?? i}`));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lighten(x, path ? `${path}.${k}` : k)]));
  }
  function restore(v) {
    if (!v || typeof v !== 'object') return v;
    if (typeof v.$keep === 'string') {
      if (!kept.has(v.$keep)) throw new Error(`there is no recording called "${v.$keep}" here`);
      return kept.get(v.$keep);
    }
    if (Array.isArray(v)) return v.map(restore);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restore(x)]));
  }
  const HOW = [
    'A patch for DAW. Change "patch" and give back the whole JSON (or just the patch) to be pasted in with "Paste JSON".',
    'patch.modules: {id, type, x, y, params}. patch.cables: {from: [moduleId, output number], to: [moduleId, input number or knob name]}; several cables into one input add up.',
    'A cable onto a knob name moves that knob: params["~knob"] = {lo, hi, inv, from: [low, high]} with lo and hi as places 0..1 on the knob\u2019s travel and "from" the signal values that reach them.',
    'patch.assign: {from: macro knob, XY pad or XYZ cube id, axis: "value", "x", "y", "z", "x2".. , to: [moduleId, knob], lo, hi, inv}. Pitch signals count octaves from middle C. A synth needs a "midi" module (outputs pitch, gate, velocity) and an "out" module.',
    'Leave {"$keep": name} values as they are: they stand for recordings. "modules" below lists every module type, with its inputs, outputs and knobs [lowest, highest, usual] or choices.',
  ];
  const catalogue = () => Object.fromEntries(Object.entries(MODULES).filter(([type, def]) => !def.hidden && (open.kind === 'effect' ? type !== 'midi' : type !== 'audioin')).map(([type, def]) => [type, {
    name: def.name, inputs: def.inputs.map((i) => i[1]), outputs: def.quiet ? [] : def.outputs,
    knobs: Object.fromEntries(def.params.filter((c) => !/^s\d+$/.test(c.key)).map((c) => [c.key, c.names ? c.names : [c.min, c.max, c.start]])) }]));
  // Where the clipboard can't be reached, a box to copy from or paste into.
  function textBox(title, value, done) {
    const area = make('textarea', { value, spellcheck: false });
    const box = make('div', { className: 'jsonBox' }, make('b', { textContent: title }), area,
      make('div', {}, ...(done ? [make('button', { textContent: 'Use it', onclick: () => { box.remove(); done(area.value); } })] : []), make('button', { textContent: 'Close', onclick: () => box.remove() })));
    area.onkeydown = (e) => e.stopPropagation();
    panel.append(box);
    area.focus();
    area.select();
  }
  async function copyJson() {
    const patch = open.patch();
    kept.clear();
    const text = JSON.stringify({ format: 'tpt-patch', kind: open.kind, help: HOW, patch: lighten(patch, ''), modules: catalogue() });
    try { await navigator.clipboard.writeText(text); status('Patch copied: paste it to Claude with what you want made or changed.'); }
    catch { textBox('Copy this (Ctrl+C)', text); }
  }
  function usePaste(text) {
    try {
      const found = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
      if (!found) throw new Error('that is not JSON');
      const data = JSON.parse(found);
      lighten(open.patch(), '');
      const patch = restore(data.patch || data);
      SessionBridge.tidy(patch, { onlyPatch: true, MODULES });
      patch.assign = (patch.assign || []).filter((a) => patch.modules.some((m) => m.id === a.from) && patch.modules.some((m) => m.id === a.to?.[0]));
      chosen = null;
      chosenCable = null;
      chosenOutput = null;
      open.set(patch);
      open.changed();
      show();
      status('Patch pasted.');
    } catch (e) { status(`Could not paste that patch: ${e.message}`); }
  }
  async function pasteJson() {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { /* asked for in a box instead */ }
    if (text && text.includes('{')) usePaste(text);
    else textBox('Paste the patch here', '', usePaste);
  }

  // A wavetable module's own table, made from a recording; it is kept in the patch.
  async function useTable(id, file) {
    if (!file) return;
    try {
      const read = await decode(file);
      const cut = Modular.wavetableFrom(DSP.mono(read.track).slice(0, read.sr * 30), read.sr);
      const name = file.name.replace(/\.[^.]+$/, '');
      edit((p) => {
        Object.assign(p.modules.find((x) => x.id === id).params, { table: Modular.TABLE_NAMES.length - 1, position: 0, wt: { id: `${Date.now()}`, name, data: cut.data } });
      }, true);
      status(`${cut.frames} frames from ${file.name}${cut.cycle ? ', one cycle each' : ''}.`);
    } catch (e) { console.error(e); status(`Couldn't read ${file.name}.`); }
  }

  // The recording the patch's sample players play, from a file.
  async function useSample(file) {
    if (!file) return;
    try {
      const read = await decode(file);
      const data = Synth.trim(DSP.mono(read.track), read.sr).slice(0, read.sr * 30);
      edit((p) => { p.sample = { data, sr: read.sr, name: file.name }; }, true);
      status(`${file.name} is in the sample player.`);
    } catch (e) { console.error(e); status(`Couldn't read ${file.name}.`); }
  }
  function sampleButton(text) {
    const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true, onchange: () => useSample(file.files[0]) });
    return make('span', { className: 'sampleLoad' }, make('button', { textContent: text, title: 'Choose an audio file (or drop one on the Sample player)', onclick: () => file.click() }), file);
  }

  // A sound dropped on the canvas: into the patch's Sample player, one being put there if it has none.
  function dropSample(file, event) {
    if (!open.patch().modules.some((m) => m.type === 'sampler' || m.type === 'grains')) {
      const box = world.getBoundingClientRect();
      insert('sampler', event.clientX - box.left, event.clientY - box.top);
    }
    useSample(file);
    // (Grains told to use something else now use what was dropped.)
    if (open.patch().modules.some((m) => m.type === 'grains' && m.params.source)) edit((q) => q.modules.forEach((m) => { if (m.type === 'grains') m.params.source = 0; }), true);
  }

  // After a module has gone into a cable, the ones round it move so that nothing is covered: what
  // the cable went on to (and everything from there rightwards) goes right, and anything still
  // underneath goes down.
  function makeRoom(id, fromId, toId) {
    const GAP = 36, size = (m) => world.querySelector(`[data-port^="${m.id}:"]`)?.closest('.patchModule');
    const boxes = new Map(open.patch().modules.map((m) => [m.id, { id: m.id, x: m.x, y: m.y, w: size(m)?.offsetWidth || 160, h: size(m)?.offsetHeight || 120 }]));
    const added = boxes.get(id), before = boxes.get(fromId), after = boxes.get(toId);
    if (!added) return;
    if (after && (!before || after.x > before.x)) {
      added.x = before ? Math.max(added.x, before.x + before.w + GAP) : added.x;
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
    edit((p) => { for (const m of p.modules) { const b = boxes.get(m.id); m.x = Math.round(b.x); m.y = Math.round(b.y); } }, true);
  }

  // ---- stereo: a socket for left and right together, and the pair of cables it makes
  const sidesOf = (names) => { const l = names.indexOf('left'), r = names.indexOf('right'); return l >= 0 && r >= 0 ? [l, r] : null; };
  const sidesIn = (type) => sidesOf(MODULES[type].inputs.map((i) => i[0]));
  const sidesOut = (type) => sidesOf(MODULES[type].outputs);
  // The right-hand cable that goes with `c`, if `c` is the left of a pair running side to side.
  function twinOf(p, c) {
    const type = (id) => p.modules.find((m) => m.id === id)?.type;
    const a = type(c.from[0]), b = type(c.to[0]), out = a && sidesOut(a), into = b && sidesIn(b);
    if (!out || !into || c.from[1] !== out[0] || c.to[1] !== into[0]) return null;
    return p.cables.find((x) => x.from[0] === c.from[0] && x.from[1] === out[1] && x.to[0] === c.to[0] && x.to[1] === into[1]) || null;
  }
  // What an end of a cable stands for: one socket, or both of a stereo one.
  function ends(p, [id, i], out) {
    if (i !== 'lr') return [[id, i]];
    return (out ? sidesOut : sidesIn)(p.modules.find((m) => m.id === id).type).map((n) => [id, n]);
  }
  const pairs = (froms, tos) => Array.from({ length: Math.max(froms.length, tos.length) }, (_, k) => ({ from: froms[Math.min(k, froms.length - 1)], to: tos[Math.min(k, tos.length - 1)] }));
  // The right-hand cable of a pair a module has just gone into the left of: taken through the module's
  // right side, or (a module with one side) given the same as the left.
  function throughRight(p, id, type, twin) {
    if (!twin) return;
    const into = sidesIn(type), out = sidesOut(type);
    p.cables = p.cables.filter((c) => c !== twin);
    if (into) p.cables.push({ from: twin.from, to: [id, into[1]] });
    p.cables.push({ from: [id, out ? out[1] : 0], to: twin.to });
  }

  // ---- the module last pressed, and copying it
  let active = null;
  const elementOf = (id) => world.querySelector(`.patchModule[data-id="${id}"]`);
  // The input a signal goes through a module by, or -1 for one that only makes signals.
  const mainInput = (type) => ['in', 'left', 'a'].map((k) => MODULES[type].inputs.findIndex((i) => i[0] === k)).find((i) => i >= 0) ?? -1;

  // A copy of a module, with its settings: 'before' or 'after' it in series, or in 'parallel', fed
  // as it is and adding into what it feeds.
  function duplicate(id, how) {
    const patch = open.patch(), m = patch.modules.find((x) => x.id === id), el = elementOf(id);
    if (!m || !el) return;
    const params = Object.fromEntries(Object.entries(m.params).map(([k, v]) => [k, k[0] === '~' && typeof v === 'object' ? { ...v } : v]));
    const copy = { id: `m${Date.now().toString(36)}${patch.modules.length}`, type: m.type, params,
      x: how === 'after' ? m.x + el.offsetWidth + 36 : m.x, y: how === 'parallel' ? m.y + el.offsetHeight + 36 : m.y };
    const main = mainInput(m.type), into = patch.cables.filter((c) => c.to[0] === id), from = patch.cables.filter((c) => c.from[0] === id);
    const source = into.find((c) => c.to[1] === main)?.from[0], target = from[0]?.to[0];
    // (Two ins and two outs go across in pairs: left to left, right to right.)
    const right = MODULES[m.type].inputs.findIndex((i) => i[0] === 'right');
    const through = right >= 0 && MODULES[m.type].outputs.length > 1 ? [[0, main], [1, right]] : [[from[0]?.from[1] ?? 0, main]];
    const onMain = (c) => through.some(([, i]) => c.to[1] === i);
    edit((p) => {
      p.modules.push(copy);
      const again = (c, to) => ({ ...c, to: [to, c.to[1]] });
      if (how === 'parallel') {
        p.cables.push(...into.map((c) => again(c, copy.id)), ...from.map((c) => ({ ...c, from: [copy.id, c.from[1]] })));
      } else if (how === 'after') {
        p.cables = p.cables.map((c) => (c.from[0] === id ? { ...c, from: [copy.id, c.from[1]] } : c));
        p.cables.push(...through.map(([o, i]) => ({ from: [id, o], to: [copy.id, i] })), ...into.filter((c) => !onMain(c)).map((c) => again(c, copy.id)));
      } else {
        p.cables = p.cables.map((c) => (c.to[0] === id && onMain(c) ? again(c, copy.id) : c));
        p.cables.push(...through.map(([o, i]) => ({ from: [copy.id, o], to: [id, i] })), ...into.filter((c) => !onMain(c)).map((c) => again(c, copy.id)));
      }
    }, true);
    active = copy.id;
    if (how === 'after') makeRoom(copy.id, id, target);
    else if (how === 'before') makeRoom(copy.id, source, id);
    else makeRoom(copy.id);
    marked();
  }

  // The buttons over the module last pressed.
  function marked() {
    macroBar();
    for (const el of world.querySelectorAll('.patchModule.active')) el.classList.remove('active');
    for (const el of world.querySelectorAll('.copies')) el.remove();
    const m = active && open.patch().modules.find((x) => x.id === active), el = m && elementOf(active);
    if (!el || m.type === 'out' || m.type === 'midi') return;
    el.classList.add('active');
    if (MACROS.includes(m.type)) return; // nothing goes through it, so there is nothing to copy it beside
    const series = mainInput(m.type) >= 0 && MODULES[m.type].outputs.length > 0;
    const button = (text, how, title, can) => make('button', { textContent: text, title: can ? title : 'This module takes no signal in, so a copy can only go beside it', disabled: !can, onclick: (e) => { e.stopPropagation(); duplicate(m.id, how); } });
    el.append(make('div', { className: 'copies', onpointerdown: (e) => e.stopPropagation() },
      button('Copy before', 'before', 'A copy in series, ahead of this one', series), button('Copy after', 'after', 'A copy in series, following this one', series),
      button('Parallel', 'parallel', 'A copy beside this one: the same signal in, added to the same places', true)));
  }

  // A module dragged by its title. With Ctrl held a copy of it is dragged and it stays put. Let go
  // with the pointer on a cable, it goes into that cable.
  function carry(e, id, box) {
    e.preventDefault();
    const copying = e.ctrlKey || e.metaKey, began = [e.clientX, e.clientY];
    const x = box.offsetLeft - e.clientX, y = box.offsetTop - e.clientY, type = open.patch().modules.find((m) => m.id === id).type;
    // (There is only the one output and the one MIDI input.)
    if (copying && (type === 'out' || type === 'midi')) return;
    const splices = MODULES[type].inputs.length > 0 && MODULES[type].outputs.length > 0;
    let dragged = null, onto = null;
    // Boxed modules are carried together.
    if (!copying && many.has(id) && many.size > 1) {
      const held = [...world.querySelectorAll('.patchModule[data-id]')].filter((el) => many.has(el.dataset.id)).map((el) => ({ el, x: el.offsetLeft, y: el.offsetTop }));
      const move = (ev) => {
        for (const h of held) { h.el.style.left = `${h.x + ev.clientX - began[0]}px`; h.el.style.top = `${h.y + ev.clientY - began[1]}px`; }
        wires();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        for (const h of held) {
          const now = open.patch().modules.find((z) => z.id === h.el.dataset.id);
          if (now) Object.assign(now, { x: h.el.offsetLeft, y: h.el.offsetTop });
        }
        wires();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }
    const under = (ev) => splices && document.elementsFromPoint(ev.clientX, ev.clientY).find((el) => el.classList.contains('grip') && (copying || (el.cable.from[0] !== id && el.cable.to[0] !== id)));
    const move = (ev) => {
      if (!dragged) {
        if (Math.hypot(ev.clientX - began[0], ev.clientY - began[1]) < 4) return;
        dragged = box;
        if (copying) {
          dragged = box.cloneNode(true);
          dragged.querySelector('.copies')?.remove();
          delete dragged.dataset.id;
          for (const el of dragged.querySelectorAll('[data-port], [data-knob]')) { delete el.dataset.port; delete el.dataset.knob; delete el.dataset.assign; }
          dragged.style.opacity = 0.7;
          dragged.style.pointerEvents = 'none';
          world.append(dragged);
        }
      }
      dragged.style.left = `${ev.clientX + x}px`;
      dragged.style.top = `${ev.clientY + y}px`;
      if (!copying) wires();
      const grip = under(ev);
      onto = grip ? grip.cable : null;
      // The cable it would go into is picked out.
      for (const el of cables.querySelectorAll('.over')) el.classList.remove('over');
      if (grip) grip.previousSibling.classList.add('over'); // (a module that can't go into a cable has none)
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!dragged) return;
      const at = { x: dragged.offsetLeft, y: dragged.offsetTop };
      let put = id;
      if (copying) {
        dragged.remove();
        const patch = open.patch(), m = patch.modules.find((z) => z.id === id);
        const params = Object.fromEntries(Object.entries(m.params).map(([k, v]) => [k, k[0] === '~' && typeof v === 'object' ? { ...v } : v]));
        put = `m${Date.now().toString(36)}${patch.modules.length}`;
        active = put;
        edit((p) => p.modules.push({ id: put, type, params, ...at }), true);
      } else {
        // Where it sits makes no difference to the sound, so nothing is played again.
        const now = open.patch().modules.find((z) => z.id === id);
        if (now) Object.assign(now, at);
      }
      if (onto) splice(put, onto);
      else wires();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // The input of `type` that answers to the one a cable went to, else its main one.
  function inputFor(patch, type, cable) {
    const names = MODULES[type].inputs.map((i) => i[0]), end = patch.modules.find((m) => m.id === cable.to[0]);
    const wanted = typeof cable.to[1] === 'string' ? null : MODULES[end.type].inputs[cable.to[1]][0];
    return [wanted, 'in', 'left', 'phase'].map((k) => names.indexOf(k)).find((i) => i >= 0) ?? 0;
  }

  // Takes a module into a cable. If it was in the middle of a chain already, the chain it leaves is
  // joined up behind it. The others move to make room.
  function splice(id, cable) {
    const patch = open.patch(), m = patch.modules.find((z) => z.id === id), key = cableKey(cable);
    const into = inputFor(patch, m.type, cable), main = mainInput(m.type);
    const before = patch.modules.find((z) => z.id === cable.from[0]), after = patch.modules.find((z) => z.id === cable.to[0]);
    edit((p) => {
      const fed = p.cables.find((c) => c.to[0] === id && c.to[1] === main), out = p.cables.filter((c) => c.from[0] === id);
      if (fed && out.length) p.cables = p.cables.filter((c) => c !== fed).map((c) => (c.from[0] === id ? { ...c, from: fed.from } : c));
      else p.cables = p.cables.filter((c) => c.from[0] !== id && !(c.to[0] === id && c.to[1] === into));
      const at = p.cables.findIndex((c) => cableKey(c) === key);
      if (at < 0) return;
      const c = p.cables[at], twin = twinOf(p, c);
      p.cables = p.cables.filter((z) => !(z.to[0] === id && z.to[1] === into));
      p.cables.splice(p.cables.findIndex((z) => cableKey(z) === key), 1, { from: c.from, to: [id, into] }, { from: [id, 0], to: c.to });
      throughRight(p, id, m.type, twin);
      // Level with what is on each side of it.
      p.modules.find((z) => z.id === id).y = Math.round((before.y + after.y) / 2);
    }, true);
    makeRoom(id, cable.from[0], cable.to[0]);
  }

  // Puts a new module at x, y; with `cable` (its number), in the middle of that cable.
  function insert(type, x, y, cable) {
    const was = cable === undefined ? null : open.patch().cables[cable];
    const module = { id: `m${Date.now().toString(36)}${open.patch().modules.length}`, type, x: Math.round(x), y: Math.round(y), params: defaults(type) };
    edit((p) => {
      if (type === 'midi' && open.kind === 'synth') Object.assign(p, Modular.withMidi(p, module));
      else p.modules.push(module);
      const c = cable === undefined ? null : p.cables[cable];
      // A new module takes the keys as the others do: by a cable from the MIDI input, there to be removed.
      const keys = open.kind === 'synth' && type !== 'midi' && p.modules.find((m) => m.type === 'midi');
      const follow = () => { if (keys) Modular.wireKeys(p.modules, p.cables, keys.id, p.modules.findIndex((m) => m.id === module.id)); };
      if (!c) return follow();
      // In by the input that answers to the one the cable went to, else the main one.
      const names = MODULES[type].inputs.map((i) => i[0]), end = p.modules.find((m) => m.id === c.to[0]);
      const wanted = typeof c.to[1] === 'string' ? null : MODULES[end.type].inputs[c.to[1]][0];
      const into = [wanted, 'in', 'left', 'phase'].map((k) => names.indexOf(k)).find((i) => i >= 0) ?? 0;
      const twin = twinOf(p, c);
      p.cables.splice(cable, 1, { from: c.from, to: [module.id, into] }, { from: [module.id, 0], to: c.to });
      throughRight(p, module.id, type, twin);
      follow();
    }, true);
    if (was) makeRoom(module.id, was.from[0], was.to[0]);
  }

  let menu = null;
  const shut = () => { if (menu) menu.remove(); menu = null; };
  function offer(event, cable) {
    event.preventDefault();
    event.stopPropagation();
    shut();
    const box = world.getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top;
    const groups = Object.keys(HUES).map((group) => [group, Object.entries(MODULES).filter(([type, def]) => def.group === group && !def.hidden && (open.kind === 'effect' ? type !== 'midi' : type !== 'audioin')
      && (cable === undefined || (def.inputs.length && def.outputs.length && !def.quiet))).map(([type, def]) => [type, def.name])]);
    menu = AddMenu.open({
      x: event.clientX, y: event.clientY, parent: panel, kind: 'module', groups,
      title: cable === undefined ? 'Add here' : 'Insert into this cable',
      pick: (type) => { menu = null; insert(type, x, y, cable); },
    }).el;
  }

  function marks() {
    for (const el of world.querySelectorAll('.port')) el.classList.toggle('pick', !!picked && el === picked.el);
  }

  function join(a, b) {
    if (a.out === b.out) return;
    const [from, to] = a.out ? [a, b] : [b, a];
    const onKnob = typeof to.i === 'string' && to.i !== 'lr'; // its socket has to be drawn
    edit((p) => {
      let froms = ends(p, [from.id, from.i], true);
      if (onKnob) froms = froms.slice(0, 1); // (one knob takes one side)
      for (const add of pairs(froms, ends(p, [to.id, to.i], false))) if (!p.cables.some((c) => cableKey(c) === cableKey(add))) p.cables.push(add);
    }, onKnob);
  }

  // The socket whose dot is at a place on screen, through anything drawn over it.
  const dotAt = (x, y) => document.elementsFromPoint(x, y).find((el) => el.matches('.port > i'))?.parentElement || null;
  // The socket under the pointer (its name counts too), and the knob: cables don't hide either.
  const under_ = (x, y, what) => document.elementsFromPoint(x, y).map((el) => el.closest(what)).find(Boolean) || null;

  function port(id, out, i, label) {
    const el = make('span', { className: 'port' }, make('i'), label);
    el.dataset.port = `${id}:${out ? 'o' : 'i'}:${i}`;
    const me = { id, out, i, el };
    el.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (picked && picked.out !== out) { join(picked, me); picked = null; marks(); return; }
      picked = me;
      marks();
      const line = svg('path', { class: 'loose', stroke: '#fff' });
      cables.append(line);
      const move = (ev) => {
        const box = world.getBoundingClientRect();
        line.setAttribute('d', curve(centre(el), [ev.clientX - box.left, ev.clientY - box.top], out));
      };
      const began = [e.clientX, e.clientY];
      const up = (ev) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        line.remove();
        // A click on an output, not a drag: what comes out of it goes on the scope, cabled or not.
        if (out && Math.hypot(ev.clientX - began[0], ev.clientY - began[1]) < 5) {
          chosenCable = null;
          chosenOutput = [id, i];
          scope();
          return;
        }
        // A click on a knob's socket picks its cable, so that Delete is about it.
        if (!out && typeof i === 'string' && i !== 'lr' && Math.hypot(ev.clientX - began[0], ev.clientY - began[1]) < 5) {
          const cable = open.patch().cables.find((x) => x.to[0] === id && x.to[1] === i);
          if (cable) select(cable);
          return;
        }
        const over = under_(ev.clientX, ev.clientY, '.port');
        const onKnob = out && under_(ev.clientX, ev.clientY, '[data-knob]');
        if (!over && onKnob) {
          const [oid, key] = onKnob.dataset.knob.split(':');
          chosen = { id: oid, key };
          join(me, { id: oid, out: false, i: key });
          picked = null;
          marks();
        } else if (over && over !== el) {
          const [oid, way, n] = over.dataset.port.split(':');
          join(me, { id: oid, out: way === 'o', i: Number.isNaN(Number(n)) ? n : Number(n) });
          picked = null;
          marks();
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    return el;
  }

  const centre = (el) => {
    const a = el.querySelector('i').getBoundingClientRect(), b = world.getBoundingClientRect();
    return [a.left + a.width / 2 - b.left, a.top + a.height / 2 - b.top];
  };
  const curve = ([x1, y1], [x2, y2], fromOut = true) => {
    const bend = Math.max(40, Math.abs(x2 - x1) / 2) * (fromOut ? 1 : -1);
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
  };

  // ---- the selected cable, shown on the scope
  let chosenCable = null, chosenOutput = null; // (an output socket shown on the scope: [module id, output])
  const cableKey = (c) => JSON.stringify([c.from, c.to]);
  function select(cable) {
    chosenOutput = null;
    chosenCable = cable ? cableKey(cable) : null;
    wires();
  }
  // Switches the selected cable (both of a stereo pair) off, or back on.
  function muteChosen() {
    edit((p) => {
      const c = p.cables.find((x) => cableKey(x) === chosenCable);
      if (!c) return;
      const both = [c, twinOf(p, c)].filter(Boolean), on = !c.mute;
      p.cables = p.cables.map((x) => { if (!both.includes(x)) return x; const next = { ...x }; if (on) next.mute = true; else delete next.mute; return next; });
    });
  }
  let pressed = { key: null, at: 0 }; // the cable last clicked, for a double click
  function removeChosen() {
    const c = open.patch().cables.find((x) => cableKey(x) === chosenCable);
    chosenCable = null;
    if (c) edit((p) => {
      const gone = [c, twinOf(p, c)].filter(Boolean).map(cableKey);
      p.cables = p.cables.filter((x) => !gone.includes(cableKey(x)));
    }, typeof c.to[1] === 'string');
    wires();
  }
  // A cable taken hold of and dragged: the nearer end comes away and can be put on another socket
  // (or, for the end that goes in, a knob). Let go anywhere else and it stays as it was. A click
  // that doesn't move selects it.
  function dragCable(e, c, path, start, end) {
    if (e.button) return;
    e.preventDefault();
    e.stopPropagation();
    const began = [e.clientX, e.clientY], box = world.getBoundingClientRect();
    const at = [e.clientX - box.left, e.clientY - box.top];
    const input = Math.hypot(at[0] - end[0], at[1] - end[1]) <= Math.hypot(at[0] - start[0], at[1] - start[1]);
    let line = null;
    const move = (ev) => {
      if (!line) {
        if (Math.hypot(ev.clientX - began[0], ev.clientY - began[1]) < 5) return;
        line = svg('path', { class: 'loose', stroke: '#fff' });
        cables.append(line);
        path.style.opacity = 0.2;
      }
      const now = world.getBoundingClientRect(), p = [ev.clientX - now.left, ev.clientY - now.top];
      line.setAttribute('d', input ? curve(start, p) : curve(p, end));
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!line) {
        const key = cableKey(c), twice = pressed.key === key && performance.now() - pressed.at < 400;
        pressed = { key: twice ? null : key, at: performance.now() };
        select(c);
        if (twice) muteChosen();
        return;
      }
      line.remove();
      path.style.opacity = '';
      const port_ = under_(ev.clientX, ev.clientY, '.port'), knob = under_(ev.clientX, ev.clientY, '[data-knob]');
      let to = c.to, from = c.from;
      if (port_) {
        const [id, way, i] = port_.dataset.port.split(':'), n = Number.isNaN(Number(i)) ? i : Number(i);
        if (input && way === 'i') to = [id, n];
        if (!input && way === 'o') from = [id, n];
      } else if (input && knob) {
        const [id, key] = knob.dataset.knob.split(':');
        to = [id, key];
        chosen = { id, key };
      }
      if (to !== c.to || from !== c.from) move_(c, from, to);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  function move_(cable, from, to) {
    const patch = open.patch(), twin = twinOf(patch, cable), onKnob = typeof to[1] === 'string' && to[1] !== 'lr';
    let froms = from === cable.from ? [cable, twin].filter(Boolean).map((c) => c.from) : ends(patch, from, true);
    const tos = to === cable.to ? [cable, twin].filter(Boolean).map((c) => c.to) : ends(patch, to, false);
    if (onKnob) froms = froms.slice(0, 1);
    const next = pairs(froms, tos).map((c) => ({ ...c, ...(cable.as && from === cable.from ? { as: cable.as } : {}) }));
    const gone = [cable, twin].filter(Boolean).map(cableKey);
    if (String(next.map(cableKey)) === String(gone)) return;
    if (chosenCable === cableKey(cable)) chosenCable = cableKey(next[0]);
    edit((p) => {
      p.cables = p.cables.filter((x) => !gone.includes(cableKey(x)));
      for (const add of next) if (!p.cables.some((x) => cableKey(x) === cableKey(add))) p.cables.push(add);
    }, onKnob || (typeof cable.to[1] === 'string'));
  }

  function scope() {
    const patch = open.patch(), c = chosenCable && patch.cables.find((x) => cableKey(x) === chosenCable);
    // (Shutting a scope lets go of the cable it was showing, or it would come straight back.)
    const closed = (from) => { const on = open.patch().cables.find((x) => cableKey(x) === chosenCable); if (on && on.from[0] === from[0] && on.from[1] === from[1]) select(null); };
    if (!c) {
      chosenCable = null;
      const from = chosenOutput && patch.modules.find((m) => m.id === chosenOutput[0]);
      if (!from) { chosenOutput = null; PatchScope.sync(panel, open, null, '', closed); return; }
      const shut = (was) => { if (chosenOutput && was[0] === chosenOutput[0] && was[1] === chosenOutput[1]) select(null); };
      PatchScope.sync(panel, open, { from: chosenOutput.slice(), to: [from.id, null] }, `${MODULES[from.type].name} · ${MODULES[from.type].outputs[chosenOutput[1]]}`, shut);
      return;
    }
    const a = patch.modules.find((m) => m.id === c.from[0]), b = patch.modules.find((m) => m.id === c.to[0]);
    const into = typeof c.to[1] === 'string' ? MODULES[b.type].params.find((k) => k.key === c.to[1])?.label : MODULES[b.type].inputs[c.to[1]]?.[1];
    // A pitch can be sent on as itself, as a frequency or as a period.
    let units = null;
    if (MODULES[a.type].outputs[c.from[1]] === 'pitch') {
      units = make('span', { className: 'choice' }, 'Send as ', ...[[undefined, 'Pitch'], ['hz', 'Hz'], ['ms', 'ms']].map(([as, label]) =>
        make('button', { textContent: label, className: c.as === as ? 'on' : '', onclick: () => sendAs(c, as) })));
    }
    const extra = make('span', { className: 'choice' }, make('button', { textContent: c.mute ? 'Muted' : 'Mute', className: c.mute ? 'on' : '', title: 'Switch this cable off or back on (M, or double-click the cable)', onclick: muteChosen }), ...(units ? [units] : []), ...feedback(c, b));
    PatchScope.sync(panel, open, c, `${MODULES[a.type].name} · ${MODULES[a.type].outputs[c.from[1]]} → ${MODULES[b.type].name} · ${into || c.to[1]}${c.fb ? ' · after the last time round' : ''}`, closed, extra);
  }

  // Feedback on a cable: what the module it goes into makes comes back to the same input.
  function feedback(c, into) {
    if (typeof c.to[1] !== 'number' || into.type === 'loop' || !MODULES[into.type].outputs.length) return [];
    // (Set without redrawing, so a slider being dragged stays under the pointer.)
    const set = (fb) => {
      const p = open.patch(), at = p.cables.find((x) => cableKey(x) === cableKey(c));
      if (!at) return false;
      const both = [at, twinOf(p, at)].filter(Boolean);
      open.set({ ...p, cables: p.cables.map((x) => { if (!both.includes(x)) return x; const next = { ...x }; if (fb) next.fb = { ...fb }; else delete next.fb; return next; }) });
      open.changed();
      return true;
    };
    const toggle = make('button', { textContent: 'Feedback', className: c.fb ? 'on' : '', title: 'Feed what this goes into back to the same input', onclick: () => { if (set(c.fb ? null : { times: 1, mix: 0.5, delay: 0 })) wires(); } });
    if (!c.fb) return [toggle];
    const fb = { ...c.fb };
    const times = make('select', { title: 'How many times it is fed back' });
    for (const n of [1, 2, 3, 4, 5, 6, 8, 12, 16, 0]) times.add(new Option(n ? `×${n}` : '∞', n));
    times.value = fb.times;
    times.onchange = () => { fb.times = Number(times.value); set(fb); };
    const slider = (label, key, max, step, text) => {
      const shown = make('output', { textContent: text(fb[key]) }), input = make('input', { type: 'range', min: 0, max, step, value: fb[key] });
      input.knobDefault = { times: 1, mix: 0.5, delay: 0 }[key];
      input.oninput = () => { fb[key] = Number(input.value); shown.textContent = text(fb[key]); set(fb); };
      const all = make('label', { onpointerdown: (e) => e.stopPropagation() }, `${label} `, input, shown);
      return all;
    };
    return [toggle, times, slider('Mix', 'mix', 1, 0.01, (v) => `${Math.round(v * 100)}%`), slider('Delay', 'delay', 2000, 1, (v) => `${Math.round(v)} ms`)];
  }

  function sendAs(cable, as) {
    edit((p) => {
      const n = p.cables.findIndex((x) => cableKey(x) === cableKey(cable));
      if (n < 0) return;
      const next = { from: cable.from, to: cable.to, ...(as ? { as } : {}) };
      p.cables[n] = next;
      // On a knob, the range of the signal changes with it: taken as that of notes from C1 to C7.
      if (typeof cable.to[1] !== 'string') return;
      const m = p.modules.find((x) => x.id === cable.to[0]), key = `~${cable.to[1]}`;
      const range = Modular.rangeOf(p, m.id, cable.to[1]);
      if (as) range.from = as === 'hz' ? [32.7, 2093] : [0.478, 30.58];
      else delete range.from;
      m.params[key] = range;
    });
    rangeBar();
  }

  function wires() {
    cables.replaceChildren();
    const patch = open.patch();
    const twins = new Set(patch.cables.map((c) => twinOf(patch, c)).filter(Boolean));
    patch.cables.forEach((c, n) => {
      if (twins.has(c)) return; // drawn with its left
      if (patch.modules.find((m) => m.id === c.from[0])?.hideCables) return;
      const twin = twinOf(patch, c);
      const a = world.querySelector(`[data-port="${c.from[0]}:o:${twin ? 'lr' : c.from[1]}"]`), b = world.querySelector(`[data-port="${c.to[0]}:i:${twin ? 'lr' : c.to[1]}"]`);
      if (!a || !b) return;
      const type = patch.modules.find((m) => m.id === c.from[0]).type;
      // What is seen, and over it a much wider unseen line that is what the pointer finds.
      const d = curve(centre(a), centre(b));
      const path = svg('path', { d, stroke: hue(type) }), grip = svg('path', { d, class: 'grip', stroke: 'transparent' });
      if (cableKey(c) === chosenCable) path.classList.add('chosen');
      if (twin) path.classList.add('stereo');
      if (c.mute) path.classList.add('muted');
      if (c.fb) path.classList.add('fed');
      grip.onpointerenter = () => path.classList.add('over');
      grip.onpointerleave = () => path.classList.remove('over');
      grip.onpointerdown = (e) => dragCable(e, c, path, centre(a), centre(b));
      grip.oncontextmenu = (e) => offer(e, n);
      grip.cable = c;
      cables.append(path, grip);
      if (c.as) {
        const [p, q] = [centre(a), centre(b)];
        const label = svg('text', { x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2 - 4, class: 'unit' });
        label.textContent = c.as === 'hz' ? 'Hz' : 'ms';
        cables.append(label);
      }
    });
    links();
    marked();
    // A loop that can't go round as often as asked says so.
    scope();
    const notes = Modular.loopNotes(patch);
    for (const el of world.querySelectorAll('[data-loop]')) el.textContent = notes.get(el.dataset.loop) || '';
  }

  // Which knobs a macro knob or pad is on: a dashed line from its dot to the knob.
  const dotName = (axis) => (axis === 'value' ? '' : `${axis.slice(1)}${axis[0].toUpperCase()}`);
  const spot = (el) => { const a = el.getBoundingClientRect(), b = world.getBoundingClientRect(); return [a.left + a.width / 2 - b.left, a.top + a.height / 2 - b.top]; };
  function links() {
    const patch = open.patch();
    const used = new Set((patch.assign || []).map((a) => `${a.from}:${a.axis}`));
    for (const dot of world.querySelectorAll('[data-assign]')) dot.classList.toggle('used', used.has(dot.dataset.assign));
    for (const a of patch.assign || []) {
      const from = patch.modules.find((m) => m.id === a.from);
      if (!from || from.hideCables) continue;
      const dot = world.querySelector(`[data-assign="${a.from}:${a.axis}"]`) || world.querySelector(`[data-assign="${a.from}:${a.axis[0]}"]`);
      const cell = world.querySelector(`[data-knob="${a.to[0]}:${a.to[1]}"]`), knob = cell?.querySelector('.knob') || cell;
      if (!dot || !knob) continue;
      const [p, q] = [spot(dot), spot(knob)], d = `M ${p[0]} ${p[1]} C ${p[0]} ${p[1] + 60}, ${q[0]} ${q[1] + 60}, ${q[0]} ${q[1]}`;
      const path = svg('path', { d, stroke: hue(from.type), class: 'link' }), grip = svg('path', { d: offModules(d), class: 'grip', stroke: 'transparent' });
      grip.onpointerenter = () => path.classList.add('over');
      grip.onpointerleave = () => path.classList.remove('over');
      // A press on the line shows the knob's range; a right press offers to take it off.
      grip.onpointerdown = (e) => { if (e.button) return; e.preventDefault(); e.stopPropagation(); chosen = active === a.from ? null : { id: a.to[0], key: a.to[1] }; rangeBar(); };
      grip.oncontextmenu = (e) => assignMenu(e, a.to[0], a.to[1]);
      cables.append(path, grip);
    }
  }
  // The stretches of a line that lie clear of every module. Only those take the pointer: over a
  // module the line would lie on top of its knobs and take their drags.
  function offModules(d) {
    const line = svg('path', { d }), length = line.getTotalLength(), boxes = [...world.querySelectorAll('.patchModule')]
      .map((el) => [el.offsetLeft - 10, el.offsetTop - 10, el.offsetLeft + el.offsetWidth + 10, el.offsetTop + el.offsetHeight + 10]);
    let out = '', drawing = false;
    for (let s = 0; s <= length; s += 5) {
      const { x, y } = line.getPointAtLength(s), clear = !boxes.some(([a, b, c, e]) => x > a && x < c && y > b && y < e);
      if (clear) out += `${drawing ? 'L' : 'M'} ${x} ${y} `;
      drawing = clear;
    }
    return out || 'M 0 0';
  }
  // Drag from a dot and let go on a knob to put the knob on it.
  function dragLink(e, id, axis) {
    if (e.button) return;
    e.preventDefault();
    e.stopPropagation();
    const start = spot(e.currentTarget), type = open.patch().modules.find((m) => m.id === id).type;
    const line = svg('path', { class: 'link loose', stroke: hue(type) });
    cables.append(line);
    const move = (ev) => { const b = world.getBoundingClientRect(); line.setAttribute('d', `M ${start[0]} ${start[1]} L ${ev.clientX - b.left} ${ev.clientY - b.top}`); };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      line.remove();
      const knob = document.elementsFromPoint(ev.clientX, ev.clientY).map((el) => el.closest('[data-knob]')).find(Boolean); // (a cable may lie over it)
      if (!knob) return;
      const [to, key] = knob.dataset.knob.split(':');
      const m = open.patch().modules.find((x) => x.id === to);
      if (to === id || !Modular.knobOf(m.type, key)) return;
      if (cabled(open.patch(), to, key)) { status('That knob has a cable on it: take the cable off first.'); return; }
      chosen = active === id ? null : { id: to, key };
      assign(id, axis, to, key);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  function assignDots(m) {
    const count = m.type !== 'macroknob' && m.params.physics ? Math.round(m.params.dots ?? 3) : 1;
    const axes = m.type === 'macroknob' ? ['value'] : Array.from({ length: count }, (_, i) => axesOf(m.type).map((a) => (i ? a + (i + 1) : a))).flat();
    return make('div', { className: 'assignDots' }, ...axes.map((axis) => {
      const label = m.type === 'macroknob' ? '' : count > 1 ? dotName(axis.length > 1 ? axis : `${axis}1`) : axis.toUpperCase();
      return make('span', { title: `Drag onto a knob to put it on ${label || 'this'}` }, make('i', {}), label);
    }).map((el, i) => { el.firstChild.dataset.assign = `${m.id}:${axes[i]}`; el.firstChild.onpointerdown = (e) => dragLink(e, m.id, axes[i]); return el; }));
  }

  // The knob whose range is being set: { id, key }.
  let chosen = null;
  const ring = (cell) => {
    const [id, key] = cell.dataset.knob.split(':'), m = open.patch().modules.find((x) => x.id === id);
    const input = cell.querySelector('input[type=range]'), dial = input?.previousElementSibling;
    if (!m || !dial?.classList.contains('knob') || !input.knobAngle) return;
    const c = Modular.MODULES[m.type].params.find((p) => p.key === key);
    const on = !cabled(open.patch(), id, key) && assignOf(open.patch(), id, key), range = on || Modular.rangeOf(open.patch(), id, key);
    let line = dial.querySelector('.modRange');
    if (!line) { line = svg('path', { class: 'modRange' }); dial.querySelector('svg').append(line); }
    // The blue line round the knob, as on an effect's.
    const deg = (t) => input.knobAngle(c.log ? t : c.min + t * (c.max - c.min));
    const point = (d) => [14 + 14 * Math.sin((d * Math.PI) / 180), 14 - 14 * Math.cos((d * Math.PI) / 180)];
    const a = deg(Math.min(range.lo, range.hi)), b = deg(Math.max(range.lo, range.hi)), [p, q] = [point(a), point(b)];
    line.setAttribute('d', b - a < 0.5 ? '' : `M ${p[0]} ${p[1]} A 14 14 0 ${b - a > 180 ? 1 : 0} 1 ${q[0]} ${q[1]}`);
  };
  const rings = () => world.querySelectorAll('.knobCell.wired, .knobCell.assigned').forEach(ring);

  // A pad with physics on screen: where the sound has its dots, or, with nothing sounding, its own
  // run of the same physics. The knobs on the dots are turned to match.
  const idle = new Map(); // module id -> { world, time }
  function bounce(m, heard) {
    const pad = elementOf(m.id)?.querySelector('.macroPad');
    if (!pad) return;
    const deep = m.type === 'cube', dim = deep ? 3 : 2;
    const p = { ...defaults(m.type), ...m.params, deep }, count = Math.round(p.dots);
    let places = heard && heard.every(Number.isFinite) ? heard : null;
    let run = idle.get(m.id);
    if (!run) idle.set(m.id, (run = { world: Modular.padWorld(1), time: performance.now() }));
    const now = performance.now();
    if (places) run.time = now;
    else {
      for (let left = Math.min(0.1, (now - run.time) / 1000); left > 0 || !run.world.balls.length; left -= 0.004) Modular.padStep(run.world, p, Math.max(0, Math.min(0.004, left)));
      run.time = now;
      places = run.world.balls.flatMap((b, i) => { const r = Modular.radius(p, i); return (deep ? [b.x, b.y, b.z] : [b.x, b.y]).map((v) => Modular.reachOf(v, r)); });
    }
    while (pad.querySelectorAll('i').length < count) pad.append(make('i'));
    [...pad.querySelectorAll('i')].forEach((el, i) => {
      el.hidden = i >= count;
      if (el.hidden) return;
      const r = Modular.radius(p, i), [x, y, z] = [0, 1, 2].map((a) => (a < dim ? r + places[dim * i + a] * (1 - 2 * r) : 1));
      const s = deep ? scaleAt(z) : 1;
      el.dataset.z = z;
      el.textContent = i + 1;
      el.classList.add('ball');
      Object.assign(el.style, { left: `${(0.5 + (x - 0.5) * s) * 100}%`, top: `${(0.5 - (y - 0.5) * s) * 100}%`, width: `${r * 200 * s}%`, height: `${r * 200 * s}%` });
    });
    for (const a of open.patch().assign || []) {
      if (a.from !== m.id) continue;
      const to = open.patch().modules.find((q) => q.id === a.to[0]), c = to && Modular.knobOf(to.type, a.to[1]), n = MODULES[m.type].outputs.indexOf(a.axis);
      const cell = c && world.querySelector(`[data-knob="${a.to[0]}:${a.to[1]}"]`);
      if (!cell || places[n] === undefined) continue;
      const v = Modular.placed(c, a, places[n]);
      cell.querySelector('input').value = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : v;
      cell.querySelector('output').textContent = c.text(v);
    }
  }

  // The white dot on each of those lines: where the knob is at this moment, while something sounds.
  let dotting = 0;
  function dots() {
    dotting = 0;
    if (panel.hidden) return;
    const cells = [...world.querySelectorAll('.knobCell.wired')];
    const pads = open.patch().modules.filter((m) => (m.type === 'xypad' || m.type === 'cube') && m.params.physics);
    const banks = open.patch().modules.filter((m) => m.type === 'resbank');
    const sims = open.patch().modules.filter((m) => m.type === 'physics');
    const still = open.patch().modules.filter((m) => (m.type === 'xypad' || m.type === 'cube') && !m.params.physics);
    if (!cells.length && !pads.length && !banks.length && !sims.length && !still.length) return;
    let values = null;
    const probes = [...cells.map((cell) => cell.dataset.knob.split(':')), ...pads.flatMap((m) => MODULES[m.type].outputs.map((o, n) => [m.id, n])), ...banks.flatMap((m) => MODULES.resbank.outputs.map((o, n) => [m.id, n])), ...sims.map((m) => [m.id, '__sim'])];
    // Dots of pads without physics, and knobs standing on a macro, which something further up may move.
    const held = open.patch().assign || [];
    const moving = [...still.flatMap((m) => axesOf(m.type).map((a) => [m.id, a])), ...held.map((a) => a.to)];
    const first = probes.length;
    probes.push(...moving);
    // What comes into each resonator bank is listened to as well, for the spectrum behind its graph.
    const taps = banks.map((m) => open.patch().cables.filter((c) => !c.mute && c.to[0] === m.id && c.to[1] === 0).map((c) => probes.push(c.from) - 1));
    try { values = PatchScope.now(open, probes, taps); } catch (e) { console.error(e); return; }
    // (Between notes the last one heard stays up; before any, the patch is tried out silently.)
    let tried = null;
    banks.forEach((m, g) => {
      if (!taps[g].length) { incoming.delete(m.id); return; }
      if (values) { incoming.set(m.id, PatchScope.heard(g)); triedFor.delete(m.id); return; }
      const key = JSON.stringify(open.patch(), (k, v) => (k === 'data' ? v && v.length : k === 'x' || k === 'y' ? undefined : v));
      if (incoming.has(m.id) && (!triedFor.has(m.id) || triedFor.get(m.id) === key)) return;
      try { tried = tried || PatchScope.still(open, probes, taps); } catch (e) { console.error(e); return; }
      incoming.set(m.id, tried[g]);
      triedFor.set(m.id, key);
    });
    // (In silence the dots rest where the knobs are.)
    if (!values) {
      still.forEach((m) => padOf(m.id)?.paint());
      for (const m of still) if (held.some((a) => a.from === m.id)) heldKnobs(m.id);
    }
    else {
      for (const m of still) {
        const live = {};
        moving.forEach(([id, a], i) => { if (id === m.id && Number.isFinite(values[first + i])) live[a] = values[first + i]; });
        padOf(m.id)?.paint(live);
      }
      moving.forEach(([id, key], i) => {
        const v = values[first + i], q = open.patch().modules.find((x) => x.id === id), c = q && Modular.knobOf(q.type, key);
        // (A knob on a macro reads what the macro has it at; one on a cable keeps its own setting.)
        const cell = c && held.some((a) => a.to[0] === id && a.to[1] === key) && world.querySelector(`[data-knob="${id}:${key}"]`);
        if (!cell || cell.classList.contains('held') || !Number.isFinite(v)) return;
        cell.querySelector('input').value = c.log ? Modular.travelOf(c, v) : v;
        cell.querySelector('output').textContent = c.text(v);
      });
    }
    let from = cells.length;
    for (const m of pads) { const to = from + MODULES[m.type].outputs.length; bounce(m, values && values.slice(from, to)); from = to; }
    for (const m of banks) {
      const to = from + MODULES.resbank.outputs.length;
      elementOf(m.id)?.querySelector('.bankEditor')?.ringing(values ? values.slice(from + 1, to).map((v) => (Number.isFinite(v) ? v : 0)) : []);
      from = to;
    }
    sims.forEach((m, i) => physFrame(m, values && values[from + i]));
    cells.forEach((cell, i) => {
      const [id, key] = cell.dataset.knob.split(':'), m = open.patch().modules.find((x) => x.id === id);
      const input = cell.querySelector('input[type=range]'), dial = input?.previousElementSibling;
      if (!m || !dial?.classList.contains('knob') || !input.knobAngle) return;
      let dot = dial.querySelector('.modNow');
      if (!values || !Number.isFinite(values[i])) { dot?.remove(); return; }
      if (!dot) { dot = svg('circle', { class: 'modNow', r: 2.8 }); dial.querySelector('svg').append(dot); }
      const c = Modular.MODULES[m.type].params.find((p) => p.key === key), deg = input.knobAngle(c.log ? Modular.travelOf(c, values[i]) : values[i]);
      dot.setAttribute('cx', 14 + 14 * Math.sin((deg * Math.PI) / 180));
      dot.setAttribute('cy', 14 - 14 * Math.cos((deg * Math.PI) / 180));
    });
    dotting = requestAnimationFrame(dots);
  }

  // Over the canvas: the range of the chosen knob, from its lowest to its highest, as one slider with
  // two circles, and a button to turn the movement round.
  const assignOf = (patch, id, key) => (patch.assign || []).find((a) => a.to[0] === id && a.to[1] === key);
  const cabled = (patch, id, key) => patch.cables.some((x) => x.to[0] === id && x.to[1] === key);
  function rangeBar() {
    let bar = panel.querySelector('#patchRange');
    if (!bar) panel.querySelector('#patchScroll').before((bar = make('div', { id: 'patchRange', className: 'rangeRow' })));
    const patch = open.patch(), m = chosen && patch.modules.find((x) => x.id === chosen.id);
    bar.hidden = !m || !(cabled(patch, m.id, chosen.key) || assignOf(patch, m.id, chosen.key));
    if (bar.hidden) return;
    const def = Modular.MODULES[m.type], c = def.params.find((p) => p.key === chosen.key);
    bar.replaceChildren(make('strong', { textContent: `${def.name} · ${c.label}` }),
      ...rangeControls(m, c, cabled(patch, m.id, c.key) ? null : assignOf(patch, m.id, c.key)),
      make('button', { textContent: 'Remove', className: 'unmodulate', title: 'Stop this knob being moved: takes the cable, or the macro, off it (Delete)', onclick: () => unmodulate(m.id, c.key) }),
      make('button', { textContent: 'Close', title: 'Put this bar away; the knob goes on being moved', onclick: () => { chosen = null; rangeBar(); } }));
  }
  const moving = (id, key) => cabled(open.patch(), id, key) || !!assignOf(open.patch(), id, key);
  // Takes off a knob whatever moves it: its cables, and any macro knob or pad.
  function unmodulate(id, key) {
    chosen = null;
    chosenCable = null;
    edit((p) => {
      p.cables = p.cables.filter((x) => x.to[0] !== id || x.to[1] !== key);
      if (p.assign) p.assign = p.assign.filter((a) => a.to[0] !== id || a.to[1] !== key);
    }, true);
    rangeBar();
  }
  // The controls for how a knob is moved: by a cable's signal, or (`on`) by a macro knob or pad,
  // whose signal runs from 0 to 1.
  function rangeControls(m, c, on) {
    const patch = open.patch();
    let range = on ? { lo: on.lo, hi: on.hi, inv: on.inv, ...(on.input ? { from: on.input } : {}), ...(on.auto ? { auto: true } : {}) } : Modular.rangeOf(patch, m.id, c.key);
    const keep = () => {
      edit((p) => {
        if (!on) { p.modules.find((x) => x.id === m.id).params[`~${c.key}`] = { ...range }; return; }
        p.assign = p.assign.map((q) => (q.to[0] === m.id && q.to[1] === c.key ? { from: q.from, axis: q.axis, to: q.to, lo: range.lo, hi: range.hi, inv: !!range.inv, ...(range.from ? { input: range.from } : {}), ...(range.auto ? { auto: true } : {}) } : q));
      });
      if (on) heldKnobs(on.from);
      rings();
    };
    const measured = () => {
      if (on) return [0, 1];
      const span = Modular.inputSpan(open.patch(), m.id, c.key);
      if (span && span[1] - span[0] >= 1e-6) return span.map((v) => Number(v.toPrecision(4)));
      status('That signal does not move, so it has no range to measure.');
      return null;
    };
    return RangeUI.controls({ c, range, keep, measured, usual: on || Modular.upward(patch, m.id, c.key) ? [0, 1] : [-1, 1],
      reach: () => (on ? [0, 1] : Modular.reach(open.patch(), m.id, c.key)), valueAt: (t) => Modular.valueAt(c, t), travelOf: (v) => Modular.travelOf(c, c.log ? Math.max(c.min, v) : v) });
  }

  // ------------------------------------------------------------ macro knobs and XY pads
  const MACROS = ['macroknob', 'xypad', 'cube', 'snappad'];
  const axesOf = (type) => (type === 'cube' ? ['x', 'y', 'z'] : ['x', 'y']);
  // How large the far and near faces of the cube are drawn.
  const scaleAt = (z) => 0.6 + 0.4 * z;
  const macroName = (id) => {
    const m = open.patch().modules.find((x) => x.id === id);
    return m ? `${MODULES[m.type].name} ${open.patch().modules.filter((x) => x.type === m.type).indexOf(m) + 1}` : '';
  };
  const padOf = (id) => elementOf(id)?.querySelector('.macroPad:not(.snap)');
  // Whether macro `a` stands, directly or further up, on macro `b`.
  const leans = (a, b, depth = 0) => depth < 8 && (open.patch().assign || []).some((q) => q.to[0] === a && (q.from === b || leans(q.from, b, depth + 1)));
  // The knobs on a macro, as it now has them.
  function heldKnobs(from) {
    const patch = open.patch();
    for (const a of patch.assign || []) {
      if (a.from !== from) continue;
      const m = patch.modules.find((x) => x.id === a.to[0]), c = m && Modular.knobOf(m.type, a.to[1]);
      const cell = world.querySelector(`[data-knob="${a.to[0]}:${a.to[1]}"]`), v = Modular.assigned(patch, a);
      if (!cell || !c || v === undefined || cell.classList.contains('held')) continue;
      const input = cell.querySelector('input'), output = cell.querySelector('output');
      input.value = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : v;
      output.textContent = c.text(v);
      // (A pad or macro on a macro takes its own dot and knobs along.)
      if (MACROS.includes(m.type) && from !== m.id) { padOf(m.id)?.paint(); heldKnobs(m.id); }
    }
  }
  function assign(from, axis, id, key) {
    const m = open.patch().modules.find((x) => x.id === id), c = Modular.knobOf(m.type, key);
    // From where the knob is now, up; or, near the top, down: so nothing jumps with the macro at zero.
    const at = Modular.travelOf(c, m.params[key] ?? c.start), down = at > 0.6;
    edit((p) => { p.assign = [...(p.assign || []).filter((a) => a.to[0] !== id || a.to[1] !== key), { from, axis, to: [id, key], lo: down ? 0 : at, hi: down ? at : 1, inv: down }]; }, true);
  }
  function newModule(type, params) {
    // Under the modules at the left, where it covers nothing.
    const all = open.patch().modules, x = Math.min(...all.map((q) => q.x));
    // (Some modules are much wider than others: clear of all it would lie across.)
    const wide = ['shape', 'seq'].includes(type) ? 340 : 190;
    const y = Math.max(0, ...all.filter((q) => q.x < x + wide).map((q) => q.y + (elementOf(q.id)?.offsetHeight || 200))) + 20;
    return { id: `m${Date.now().toString(36)}${all.length}`, type, x, y, params: { ...defaults(type), ...params } };
  }
  function newMacro(type, id, key) {
    const made = newModule(type);
    chosen = { id, key };
    edit((p) => { p.modules = [...p.modules, made]; });
    assign(made.id, type === 'macroknob' ? 'value' : 'x', id, key);
  }
  // A new modulator cabled onto the knob. `source`, [type, output], is what it is fed from.
  function newModulator(type, params, id, key, source) {
    const made = newModule(type, params);
    const feeder = source && open.patch().modules.find((m) => m.type === source[0]);
    chosen = { id, key };
    edit((p) => {
      p.modules = [...p.modules, made];
      // (The knob can't be on a macro and a cable both.)
      p.assign = (p.assign || []).filter((a) => a.to[0] !== id || a.to[1] !== key);
      if (feeder) p.cables.push({ from: [feeder.id, source[1]], to: [made.id, 0] });
      p.cables.push({ from: [made.id, 0], to: [id, key] });
    }, true);
    rangeBar();
  }
  // Right-click on a knob: put it on a macro knob or pad.
  function assignMenu(e, id, key) {
    e.preventDefault();
    e.stopPropagation();
    document.querySelectorAll('.modMenu').forEach((el) => el.remove());
    const menu = make('div', { className: 'modMenu' });
    const item = (text, run) => menu.append(make('button', { textContent: text, onclick: () => { menu.remove(); run(); } }));
    if (cabled(open.patch(), id, key)) item('Remove the cable from this knob', () => unmodulate(id, key));
    const on = (open.patch().assign || []).find((a) => a.to[0] === id && a.to[1] === key);
    if (on) item(`Take off ${macroName(on.from)}`, () => edit((p) => { p.assign = p.assign.filter((a) => a.to[0] !== id || a.to[1] !== key); }, true));
    // A macro can't turn a knob that a cable is turning.
    const wired = cabled(open.patch(), id, key);
    for (const m of wired ? [] : open.patch().modules) {
      if (m.id === id || leans(m.id, id)) continue; // (not round in a circle)
      if (m.type === 'macroknob') item(`Assign to ${macroName(m.id)}`, () => assign(m.id, 'value', id, key));
      if (m.type === 'xypad' || m.type === 'cube') {
        const dots = m.params.physics ? Math.round(m.params.dots ?? 3) : 1;
        for (let d = 1; d <= dots; d++) for (const axis of axesOf(m.type)) item(`Assign to ${macroName(m.id)} · ${dots > 1 ? `dot ${d} ` : ''}${axis.toUpperCase()}`, () => assign(m.id, d > 1 ? axis + d : axis, id, key));
      }
    }
    menu.append(make('small', { textContent: 'Create and attach' }));
    if (!wired) {
      item('Macro knob', () => newMacro('macroknob', id, key));
      item('XY pad', () => newMacro('xypad', id, key));
      item('XYZ cube', () => newMacro('cube', id, key));
    }
    const add = (text, type, params, source) => item(text, () => newModulator(type, params, id, key, source));
    add('LFO', 'lfo');
    add('Random LFO', 'lfo', { shape: 6 });
    add('Drawn curve (looping)', 'shape', { mode: 1 });
    add('Step sequencer', 'seq', { own: 1 });
    // An envelope needs something to start it: the notes in a synth, the sound in an effect.
    if (open.kind === 'synth' && open.patch().modules.some((m) => m.type === 'midi')) add('Envelope (ADSR) on each note', 'adsr', {}, ['midi', 1]);
    if (open.kind === 'effect' && open.patch().modules.some((m) => m.type === 'audioin')) add('Follower of the input’s level', 'follower', {}, ['audioin', 0]);
    Object.assign(menu.style, { left: `${Math.min(e.clientX, innerWidth - 240)}px`, top: `${Math.max(0, Math.min(e.clientY, innerHeight - 30 * menu.childElementCount - 40))}px` });
    document.body.append(menu);
    const away = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); window.removeEventListener('pointerdown', away, true); } };
    window.addEventListener('pointerdown', away, true);
  }
  function xyPad(m) {
    const deep = m.type === 'cube', physics = !!m.params.physics, dot = make('i'), pad = make('div', { className: `macroPad${physics ? ' physics' : ''}${deep ? ' cube' : ''}`, title: physics ? 'Drag a dot to hold and throw it; wheel over one to size it' : deep ? 'Drag: across is X, up is Y. Two-finger scroll (or wheel, or Shift-drag up and down): Z, towards you' : 'Drag: across is X, up is Y' }, dot);
    if (deep) {
      // The box: its far face, its near face and the edges between.
      const far = (1 - scaleAt(0)) * 50;
      const box = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
      box.append(svg('path', { d: `M 0 0 H 100 V 100 H 0 Z M ${far} ${far} H ${100 - far} V ${100 - far} H ${far} Z M 0 0 L ${far} ${far} M 100 0 L ${100 - far} ${far} M 0 100 L ${far} ${100 - far} M 100 100 L ${100 - far} ${100 - far}` }));
      box.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;fill:none;stroke:#ffffff26;pointer-events:none';
      pad.prepend(box);
    }
    const at = () => open.patch().modules.find((x) => x.id === m.id)?.params || {};
    // The dot where the X and Y knobs have it: `live`, { x, y, z }, where something is moving them.
    const paint = (live = {}) => {
      // (With physics, the dots are the simulation's: see bounce.)
      if (at().physics) return;
      const place = (a) => {
        if (live[a] !== undefined) return live[a];
        const on = assignOf(open.patch(), m.id, a);
        return (on ? Modular.assigned(open.patch(), on) : at()[a]) || 0;
      };
      const z = deep ? place('z') : 0, s = deep ? scaleAt(z) : 1;
      dot.style.left = `${(0.5 + (place('x') - 0.5) * s) * 100}%`;
      dot.style.top = `${(0.5 - (place('y') - 0.5) * s) * 100}%`;
      if (deep) { const d = 8 + 16 * z; Object.assign(dot.style, { width: `${d}px`, height: `${d}px`, margin: `${-d / 2}px` }); }
    };
    pad.paint = paint;
    // Right-click: which way, and then what to put on it.
    pad.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.querySelectorAll('.modMenu').forEach((el) => el.remove());
      const where = { clientX: e.clientX, clientY: e.clientY, preventDefault() {}, stopPropagation() {} };
      const menu = make('div', { className: 'modMenu' }, ...axesOf(m.type).map((a) => make('button', { textContent: `Modulate ${a.toUpperCase()}…`, onclick: () => { menu.remove(); assignMenu(where, m.id, a); } })));
      Object.assign(menu.style, { left: `${e.clientX}px`, top: `${e.clientY}px` });
      document.body.append(menu);
      const away = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); window.removeEventListener('pointerdown', away, true); } };
      window.addEventListener('pointerdown', away, true);
    };
    const within = (v) => Math.max(0, Math.min(1, v));
    // The places moved to: the sound, the knobs on them and the sliders below follow.
    const place = (more) => {
      edit((p) => Object.assign(p.modules.find((q) => q.id === m.id).params, more));
      paint();
      heldKnobs(m.id);
      const under = pad.closest('.patchModule'), outs = under.querySelectorAll('.params output'), now = axesOf(m.type).map((a) => at()[a] || 0);
      under.querySelectorAll('.params input[type=range]').forEach((input, i) => {
        if (i >= now.length) return;
        input.value = now[i];
        if (outs[i]) outs[i].textContent = now[i].toFixed(2);
      });
    };
    // With physics on, a press takes hold of the nearest dot (let go to throw it), and the wheel
    // over one changes its own size.
    const inBox = (e) => { const box = pad.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)), Math.max(0, Math.min(1, 1 - (e.clientY - box.top) / box.height))]; };
    const nearest = (e) => {
      const [x, y] = inBox(e), balls = [...pad.querySelectorAll('i')].filter((c) => !c.hidden);
      let best = 0, far = Infinity;
      balls.forEach((el, i) => { const d = Math.hypot(parseFloat(el.style.left) / 100 - x, 1 - parseFloat(el.style.top) / 100 - y); if (d < far) { far = d; best = i; } });
      return best;
    };
    const put = (more) => edit((p) => Object.assign(p.modules.find((q) => q.id === m.id).params, more));
    pad.onwheel = (e) => {
      if (!at().physics && !deep) return;
      e.preventDefault();
      e.stopPropagation();
      if (!at().physics) return place({ z: within((at().z || 0) - (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 0.03 : 0.001)) });
      const i = nearest(e), sizes = [...(at().sizes || [1, 1, 1, 1])];
      sizes[i] = Math.max(0.3, Math.min(4, (sizes[i] || 1) * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      put({ sizes });
    };
    pad.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      pad.setPointerCapture(down.pointerId);
      if (at().physics) {
        const i = nearest(down), hold = (e) => {
          // (In the cube, the press is taken at the dot's own depth.)
          const s = deep ? scaleAt(Number(pad.querySelectorAll('i')[i]?.dataset.z ?? 1)) : 1;
          put({ hold: [i, ...inBox(e).map((v) => within(0.5 + (v - 0.5) / s))] });
        };
        hold(down);
        pad.onpointermove = hold;
        pad.onpointerup = pad.onpointercancel = () => { pad.onpointermove = pad.onpointerup = pad.onpointercancel = null; put({ hold: null }); };
        return;
      }
      let lastY = down.clientY;
      const move = (e) => {
        if (deep && e.shiftKey) { const by = (lastY - e.clientY) / pad.offsetHeight; lastY = e.clientY; return place({ z: within((at().z || 0) + by) }); }
        lastY = e.clientY;
        const s = deep ? scaleAt(at().z || 0) : 1, [x, y] = inBox(e).map((v) => within(0.5 + (v - 0.5) / s));
        place({ x, y });
      };
      move(down);
      pad.onpointermove = move;
      pad.onpointerup = pad.onpointercancel = () => { pad.onpointermove = pad.onpointerup = pad.onpointercancel = null; };
    };
    paint();
    return pad;
  }
  // A pad of snapshots: every knob's setting saved at a place, and the dot moved between them.
  function settingsNow(patch) {
    const values = {};
    for (const q of patch.modules) {
      if (MACROS.includes(q.type)) continue;
      for (const c of MODULES[q.type]?.params || []) {
        const v = q.params[c.key] ?? c.start;
        if (typeof v === 'number') values[`${q.id}:${c.key}`] = v;
      }
    }
    return values;
  }
  function snapPad(m) {
    const pad = make('div', { className: 'macroPad snap', title: 'Drag between snapshots. Right-click a number to remove it' }), dot = make('i');
    const at = () => open.patch().modules.find((x) => x.id === m.id)?.params || {};
    const points = () => at().points || [];
    const paint = () => {
      dot.style.left = `${(at().x ?? 0.5) * 100}%`;
      dot.style.top = `${(1 - (at().y ?? 0.5)) * 100}%`;
      pad.replaceChildren(...points().map((q, n) => {
        const mark = make('b', { textContent: n + 1 });
        mark.style.left = `${q.x * 100}%`;
        mark.style.top = `${(1 - q.y) * 100}%`;
        mark.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); keep({ points: points().filter((_, i) => i !== n) }); paint(); };
        return mark;
      }), dot);
    };
    const keep = (more) => edit((p) => Object.assign(p.modules.find((q) => q.id === m.id).params, more));
    const moveTo = (x, y) => {
      const turned = points().length > 1 ? Modular.blend(open.patch(), points(), x, y) : {};
      edit((p) => {
        Object.assign(p.modules.find((q) => q.id === m.id).params, { x, y });
        for (const [name, v] of Object.entries(turned)) {
          const [id, key] = name.split(':'), q = p.modules.find((r) => r.id === id);
          if (q) q.params[key] = v;
        }
      });
      paint();
      // The sliders on screen follow; buttons and pictures catch up when the dot is let go.
      for (const [name, v] of Object.entries(turned)) {
        const cell = world.querySelector(`[data-knob="${name}"]`), [id, key] = name.split(':');
        const c = cell && Modular.knobOf(open.patch().modules.find((q) => q.id === id).type, key), input = cell?.querySelector('input');
        if (!c || !input) continue;
        input.value = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : v;
        cell.querySelector('output').textContent = c.text(v);
      }
    };
    pad.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      down.stopPropagation();
      pad.setPointerCapture(down.pointerId);
      const move = (e) => {
        const box = pad.getBoundingClientRect(), within = (v) => Math.max(0, Math.min(1, v));
        moveTo(within((e.clientX - box.left) / box.width), within(1 - (e.clientY - box.top) / box.height));
      };
      move(down);
      pad.onpointermove = move;
      pad.onpointerup = pad.onpointercancel = () => { pad.onpointermove = pad.onpointerup = pad.onpointercancel = null; show(); };
    };
    const save = make('button', { className: 'sampleLoad', textContent: 'Save the knobs here', title: 'Keeps every knob as it is now at the dot. On a number already there, it replaces it', onclick: () => {
      const x = at().x ?? 0.5, y = at().y ?? 0.5;
      const others = points().filter((q) => Math.hypot(q.x - x, q.y - y) > 0.08);
      keep({ points: [...others, { x, y, values: settingsNow(open.patch()) }] });
      paint();
      status(points().length < 2 ? 'Saved. Move the dot elsewhere, turn some knobs and save again.' : 'Saved. Drag the dot between the numbers to blend them.');
    } });
    paint();
    return [pad, save];
  }

  // What is on the selected macro knob or pad: each knob's range and way round.
  function macroBar() {
    let bar = panel.querySelector('#patchMacro');
    if (!bar) panel.querySelector('#patchScroll').before((bar = make('div', { id: 'patchMacro' })));
    const patch = open.patch(), m = active && patch.modules.find((x) => x.id === active);
    bar.hidden = !m || !MACROS.includes(m.type) || m.type === 'snappad';
    if (bar.hidden) return;
    const rows = (patch.assign || []).filter((a) => a.from === m.id).map((a) => {
      const to = patch.modules.find((x) => x.id === a.to[0]), c = to && Modular.knobOf(to.type, a.to[1]);
      if (!c) return '';
      return make('div', { className: 'macroRow rangeRow' }, make('b', { textContent: `${a.axis === 'value' ? '' : `${a.axis.toUpperCase()}: `}${MODULES[to.type].name} · ${c.label}` }),
        ...rangeControls(to, c, a),
        make('button', { textContent: '✕', title: 'Take this knob off', onclick: () => { edit((p) => { p.assign = p.assign.filter((q) => q.to[0] !== a.to[0] || q.to[1] !== a.to[1]); }, true); } }));
    });
    bar.replaceChildren(make('strong', { textContent: macroName(m.id) }), ...(rows.length ? rows : [make('small', { textContent: 'Nothing on it yet: right-click a knob to assign it.' })]));
  }

  function control(m, c) {
    // A speed is set either in Hz or as a note value, not both.
    // (A sequencer's speed is only shown while it has its own clock.)
    const has = (key) => Modular.MODULES[m.type].params.find((p) => p.key === key), of = (key) => m.params[key] ?? has(key)?.start;
    if (['sync', 'beats', 'rate'].includes(c.key) && has('own') && !of('own')) return '';
    if ((c.key === 'rate' || c.key === 'beats') && has('sync') && (c.key === 'beats') !== !!of('sync')) return '';
    if ((m.type === 'xypad' || m.type === 'cube') && !['x', 'y', 'z', 'physics'].includes(c.key) && !of('physics')) return '';
    if (m.type === 'snappad') return ''; // its pad is the control
    const value = m.params[c.key] === undefined ? c.start : m.params[c.key];
    const set = (v) => {
      edit((p) => { p.modules.find((x) => x.id === m.id).params[c.key] = v; });
      // A pad's dot follows its knobs, however they are turned.
      if (m.type === 'xypad' || m.type === 'cube') padOf(m.id)?.paint();
    };
    // A short list is a row of buttons; a long one stays a menu.
    if (c.names && !c.tracks && !c.targets && c.names.length <= 12) {
      const redraws = c.key === 'sync' || c.key === 'own' || c.key === 'physics' || ((m.type === 'xypad' || m.type === 'cube') && c.key === 'dots');
      const row = make('div', { className: 'choices' }, ...c.names.map((name, n) => make('button', { textContent: name, className: n === Number(value) ? 'on' : '', onclick: () => {
        for (const [i, b] of [...row.children].entries()) b.className = i === n ? 'on' : '';
        set(n);
        if (redraws) return show();
        row.dispatchEvent(new Event('change', { bubbles: true })); // the pictures follow
      } })));
      return make('div', { className: 'chooser' }, make('span', { textContent: c.label }), row);
    }
    if (c.names) {
      const pickOne = make('select');
      if (c.tracks) {
        pickOne.add(new Option(!c.midi ? 'Choose a track…' : open.kind === 'synth' ? 'The note played' : 'None (middle C, held)', 0));
        for (const t of state.tracks) if (!(open.kind === 'synth' && t.patch === open.patch()) && (!c.midi || t.midi)) pickOne.add(new Option(t.name, t.id));
      } else c.names.forEach((name, n) => pickOne.add(new Option(name, n)));
      pickOne.value = value;
      pickOne.onchange = () => {
        // A modulation input's target is kept with its range, which is all the sound needs to know.
        if (c.targets) {
          const to = c.targets[Number(pickOne.value) - 1];
          change(m.id, { [c.key]: Number(pickOne.value), [`key${c.side}`]: to ? to.key : null, [`lo${c.side}`]: to ? to.min : 0, [`hi${c.side}`]: to ? to.max : 0 });
        } else set(Number(pickOne.value));
      };
      return make('label', {}, c.label, pickOne);
    }
    // A control that spans a wide range moves by ratio.
    const whole = !c.log && Number.isInteger(c.min) && Number.isInteger(c.max) && c.max - c.min >= 4 && Number.isInteger(c.start);
    const input = make('input', c.log ? { type: 'range', min: 0, max: 1, step: 0.001 } : { type: 'range', min: c.min, max: c.max, step: whole ? 1 : (c.max - c.min) / 1000 });
    input.value = c.log ? Math.log(value / c.min) / Math.log(c.max / c.min) : value;
    input.knobDefault = c.log ? Math.log(c.start / c.min) / Math.log(c.max / c.min) : c.start;
    const output = make('output', { textContent: c.text(value) });
    input.oninput = () => {
      const v = c.log ? c.min * (c.max / c.min) ** Number(input.value) : Number(input.value);
      output.textContent = c.text(v);
      // A range set by hand goes along with the knob.
      const now = open.patch().modules.find((x) => x.id === m.id), range = now.params[`~${c.key}`];
      if (range && typeof range === 'object') {
        // (An end pushed past the knob's stops there, and comes back as the knob does: so turning
        // always does something, even to a range that covers the whole knob.)
        const by = Modular.travelOf(c, v) - Modular.travelOf(c, now.params[c.key] ?? c.start);
        const raw = (range.raw || [range.lo, range.hi]).map((t) => t + by), [lo, hi] = raw.map((t) => Math.max(0, Math.min(1, t)));
        now.params[`~${c.key}`] = { ...range, lo, hi, raw };
      }
      // On a macro knob or pad: turning it moves the range the macro takes it over.
      const held = open.patch().assign || [], mine = held.find((a) => a.to[0] === m.id && a.to[1] === c.key);
      // (The range keeps its width: pushed to an end of the knob it is cut short there, and is as wide
      // again when the knob comes back.)
      const wide = mine && (mine.wide ?? mine.hi - mine.lo);
      const slid = mine && Modular.retarget(open.patch(), { ...mine, lo: 0, hi: wide }, v);
      if (slid) open.patch().assign = held.map((a) => (a === mine ? { ...a, ...slid, wide } : a));
      set(v);
      if (slid && chosen?.id === m.id && chosen.key === c.key) rangeBar();
      if (now.params[`~${c.key}`] !== undefined || cell?.classList.contains('wired')) { ring(cell); if (chosen?.id === m.id && chosen.key === c.key) rangeBar(); }
    };
    let cell = null;
    const knob = make('label', {}, c.label, input, output);
    knob.autoShow = (v) => { input.value = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : v; output.textContent = c.text(v); };
    if (!Modular.knobOf(m.type, c.key) || m.type === 'loop') return knob;
    const macro = MACROS.includes(m.type);
    if (m.type !== 'snappad') knob.oncontextmenu = (e) => assignMenu(e, m.id, c.key);
    // Right-click: an automation curve under the track.
    const spec = { key: `knob:${m.id}:${c.key}`, label: `${MODULES[m.type].name} ${c.label}`, min: c.min, max: c.max, step: 0, log: !!c.log };
    if (open.kind === 'effect') autoTarget(knob, open.fx(), spec);
    else { knob.classList.add('autoable'); knob.autoSpec = { fx: null, track: open.track(), spec }; }
    if (macro) input.addEventListener('input', () => heldKnobs(m.id));
    if (m.type === 'snappad') return knob;
    cell = make('div', { className: 'knobCell' }, knob);
    cell.dataset.knob = `${m.id}:${c.key}`;
    // On a macro knob or XY pad: it shows where that has it, and is turned from there.
    const on = (open.patch().assign || []).find((a) => a.to[0] === m.id && a.to[1] === c.key);
    if (on) {
      cell.classList.add('assigned');
      const v = Modular.assigned(open.patch(), on);
      if (v !== undefined) { input.value = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : v; output.textContent = c.text(v); }
      cell.title = `On ${macroName(on.from)}${on.axis === 'value' ? '' : ` ${on.axis.toUpperCase()}`}: click for its range`;
      cell.addEventListener('pointerdown', () => {
        // (While it is held it is the hand's: what is heard is a moment behind, and would pull at it.)
        cell.classList.add('held');
        window.addEventListener('pointerup', () => { cell.classList.remove('held'); chosen = { id: m.id, key: c.key }; rangeBar(); }, { once: true });
      }, true);
    }
    // A cable on this knob shows as a socket on it and a blue line round it. Pressing the knob brings
    // up its range.
    if (open.patch().cables.some((x) => x.to[0] === m.id && x.to[1] === c.key)) {
      cell.classList.add('wired');
      cell.prepend(port(m.id, false, c.key, ''));
      // Pressing it also puts the signal that drives it on the scope.
      cell.addEventListener('pointerdown', (e) => {
        const onPort = !!e.target.closest('.port');
        window.addEventListener('pointerup', () => {
          chosen = { id: m.id, key: c.key };
          rangeBar();
          const cable = !onPort && open.patch().cables.find((x) => x.to[0] === m.id && x.to[1] === c.key);
          if (cable && cableKey(cable) !== chosenCable) select(cable);
        }, { once: true });
      }, true);
    }
    return cell;
  }

  // The recording the grains are taken from, with where (and over how much of it) they start.
  function grainPicture(g, w, h, canvas, patch, p) {
    const source = MODULES.grains.params[0].names[p.source], live = p.source === MODULES.grains.params[0].names.length - 1;
    const at = clamp01(p.position) * w, spread = p.spray * 0.25 * w;
    if (!live) {
      const data = p.source ? Modular.grainBuilt(p.source - 1).data : Modular.sampleOf(patch).data, each = data.length / w;
      for (let x = 0; x < w; x++) {
        let lo = 0, hi = 0;
        for (let i = Math.floor(x * each); i < Math.floor((x + 1) * each); i++) { lo = Math.min(lo, data[i]); hi = Math.max(hi, data[i]); }
        g.fillRect(x, h / 2 - hi * (h / 2 - 2), 1, Math.max(1, (hi - lo) * (h / 2 - 2)));
      }
    } else {
      g.font = '12px sans-serif';
      g.fillText(`The last ${Number(p.buffer).toFixed(1)} s of what comes in${p.freeze ? ' (held)' : ''}`, 8, 16);
      g.fillText('oldest', 8, h - 6);
      g.fillText('newest', w - 48, h - 6);
    }
    g.fillStyle = '#ffe600';
    g.globalAlpha = 0.25;
    g.fillRect(at - spread, 0, spread * 2, h);
    g.globalAlpha = 1;
    g.fillRect(Math.round(at), 0, 2, h);
    // One grain, as long as it is beside the recording, in the shape it has.
    const long = live ? (p.length / 1000 / p.buffer) * w : (p.length / 1000 / 3) * w, wide = Math.max(8, Math.min(w, long));
    g.strokeStyle = '#ffe600';
    g.beginPath();
    for (let n = 0; n <= 40; n++) g[n ? 'lineTo' : 'moveTo'](Math.min(w - wide, at) + (n / 40) * wide, h - 3 - Modular.grainWindow(p.shape, n / 40.0001 + 1e-6) * (h * 0.4));
    g.stroke();
    canvas.title = `${live ? 'The live input' : source}: the yellow line is where grains start, the band how far they stray`;
  }
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  // A picture of what a module does: the wave it makes, the envelope's shape, the recording it plays.
  const PICTURED = ['osc', 'swarm', 'union', 'wavetable', 'reader', 'bend', 'shaper', 'lfo', 'adsr', 'ad', 'sampler', 'grains'];
  function picture(m) {
    const canvas = make('canvas', { width: 360, height: m.type === 'wavetable' ? 170 : 100, className: 'modPicture' });
    canvas.paint = () => {
      const patch = open.patch(), now = patch.modules.find((x) => x.id === m.id);
      if (!now) return;
      const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
      g.clearRect(0, 0, w, h);
      g.fillStyle = g.strokeStyle = hue(m.type);
      g.lineWidth = 2;
      if (m.type === 'wavetable') {
        // The table as hills, front to back, with the wave now playing picked out.
        const seen = Modular.wavetableView(now.params), rows = seen.frames.length, deep = h * 0.45, lean = w * 0.22;
        const trace = (wave, t, high) => {
          g.beginPath();
          wave.forEach((v, i) => { const x = 6 + t * lean + (i / (wave.length - 1)) * (w - lean - 12), y = h - 30 - t * deep - v * high; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
          g.stroke();
        };
        g.lineWidth = 1;
        for (let r = rows - 1; r >= 0; r--) { g.globalAlpha = 0.45 - 0.25 * (r / Math.max(1, rows - 1)); trace(seen.frames[r], r / Math.max(1, rows - 1), 22); }
        g.globalAlpha = 1;
        g.lineWidth = 2.5;
        g.strokeStyle = '#ffe600';
        trace(seen.cycle, seen.position, 26);
        g.fillStyle = '#9aa';
        g.font = '11px sans-serif';
        g.fillText(`frame ${1 + Math.round(seen.position * (seen.count - 1))} of ${seen.count}`, 6, 13);
        canvas.title = 'The table, frame behind frame; in yellow the wave at the position, with its warps';
        return;
      }
      if (m.type === 'grains') { grainPicture(g, w, h, canvas, patch, { ...defaults('grains'), ...now.params }); return; }
      if (m.type === 'sampler') {
        const { data, name } = Modular.sampleOf(patch), each = data.length / w;
        for (let x = 0; x < w; x++) {
          let lo = 0, hi = 0;
          for (let i = Math.floor(x * each); i < Math.floor((x + 1) * each); i++) { lo = Math.min(lo, data[i]); hi = Math.max(hi, data[i]); }
          g.fillRect(x, h / 2 - hi * (h / 2 - 2), 1, Math.max(1, (hi - lo) * (h / 2 - 2)));
        }
        if (now.params.slice) {
          g.fillStyle = '#7ee0ff';
          for (const at of Modular.slicesOf(data, Modular.sampleOf(patch).sr)) g.fillRect(Math.round((at / data.length) * w), 0, 1, h);
        }
        g.fillStyle = '#ffe600';
        g.fillRect(Math.round((now.params.start || 0) * w), 0, 2, h);
        canvas.title = `${name || 'The built-in sound'}: the yellow line is where it starts`;
        return;
      }
      const made = Modular.preview(patch, m.id, w);
      if (!made) return;
      const envelope = m.type === 'adsr' || m.type === 'ad';
      let most = 1e-6;
      for (const v of made.data) most = Math.max(most, Math.abs(v));
      // An envelope stands on the floor; a wave sits about the middle, filling the height.
      const at = (v) => (envelope ? h - 3 - v * (h - 6) : h / 2 - (v / Math.max(most, 0.5)) * (h / 2 - 3));
      g.globalAlpha = 0.25;
      g.fillRect(0, envelope ? h - 3 : h / 2, w, 1);
      if (envelope && made.off < w) g.fillRect(made.off, 0, 1, h); // the key is let go here
      g.globalAlpha = 1;
      g.beginPath();
      made.data.forEach((v, x) => (x ? g.lineTo(x, at(v)) : g.moveTo(x, at(v))));
      g.stroke();
    };
    canvas.paint();
    return canvas;
  }

  // The multi filter's response: how loud each pitch comes out, 20 Hz to 20 kHz. Dragging on it sets
  // the cutoff (across) and the resonance (up).
  function filterCurve(params, set, done) {
    const canvas = make('canvas', { width: 320, height: 130, className: 'filterCurve', title: 'Drag: cutoff left and right, resonance up and down' });
    const FREQS = Array.from({ length: 160 }, (_, i) => 20 * 1000 ** (i / 159)), TOP = 24, BOTTOM = -48;
    canvas.paint = () => {
      const p = { drive: 1, vary: 0.3, mix: 1, ...params() };
      const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
      const x = (f) => (Math.log(f / 20) / Math.log(1000)) * w, y = (db) => ((TOP - Math.max(BOTTOM, Math.min(TOP, db))) / (TOP - BOTTOM)) * h;
      g.clearRect(0, 0, w, h);
      g.font = '9px sans-serif';
      for (const f of [100, 1000, 10000]) { g.fillStyle = '#fff1'; g.fillRect(x(f), 0, 1, h); g.fillStyle = '#fff6'; g.fillText(f < 1000 ? '100' : `${f / 1000}k`, x(f) + 2, h - 3); }
      for (const db of [12, 0, -12, -24, -36]) { g.fillStyle = db ? '#fff1' : '#fff3'; g.fillRect(0, y(db), w, 1); g.fillStyle = '#fff6'; g.fillText(`${db} dB`, 2, y(db) - 2); }
      const db = Modular.filterResponse(p, state.sr || 48000, FREQS);
      g.beginPath();
      db.forEach((v, i) => (i ? g.lineTo(x(FREQS[i]), y(v)) : g.moveTo(x(FREQS[i]), y(v))));
      g.strokeStyle = '#ff9d2e';
      g.lineWidth = 2;
      g.stroke();
      g.lineTo(w, h);
      g.lineTo(0, h);
      g.fillStyle = '#ff9d2e33';
      g.fill();
      // Where the cutoff is, and the resonance.
      g.beginPath();
      g.arc(x(p.cutoff), h - 6 - p.res * (h - 12), 5, 0, 7);
      g.fillStyle = '#ffe600';
      g.fill();
    };
    const drag = (e) => {
      const box = canvas.getBoundingClientRect();
      const across = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)), up = Math.max(0, Math.min(1, 1 - (e.clientY - box.top) / box.height));
      set({ cutoff: Math.round(20 * 1000 ** across), res: Math.round(up * 100) / 100 });
      canvas.paint();
    };
    canvas.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      drag(e);
      const up = () => { window.removeEventListener('pointermove', drag); window.removeEventListener('pointerup', up); done?.(); };
      window.addEventListener('pointermove', drag);
      window.addEventListener('pointerup', up);
    };
    canvas.paint();
    return canvas;
  }

  // A step sequencer's steps as bars (on and off for Triggers): drag across them to draw. While a
  // note plays, the step it is on is lit.
  const STEPPED = ['seq', 'pitchseq', 'triggers'];
  // Chance settings. Levels are left as they are, so nothing jumps out louder.
  const KEPT = /^(gain|level|own|sync|source|quality)$/;
  function randomFor(c, type) {
    if (c.names) return Math.floor(Math.random() * c.names.length);
    const v = Modular.valueAt(c, Math.random());
    return type === 'pitchseq' && /^s\d+$/.test(c.key) ? Math.round(v) : Number(v.toPrecision(4));
  }
  const canRandom = (c) => c.node === undefined && !KEPT.test(c.key) && !c.tracks && !c.targets && Number.isFinite(c.min ?? (c.names ? 0 : NaN));
  function randomSteps(m) {
    edit((p) => {
      const q = p.modules.find((x) => x.id === m.id);
      for (const c of MODULES[m.type].params) if (/^[st]\d+$/.test(c.key)) q.params[c.key] = c.key[0] === 't' ? (Math.random() < 0.7 ? 1 : 0) : m.type === 'triggers' ? (Math.random() < 0.5 ? 1 : 0) : randomFor(c, m.type);
    }, true);
  }
  let lastKnob = null; // { id, key } of the knob last pressed
  function randomKnob() {
    const m = lastKnob && open.patch().modules.find((x) => x.id === lastKnob.id);
    const c = m && MODULES[m.type].params.find((q) => q.key === lastKnob.key);
    if (!c) return status('Click a knob first, then Randomise knob.');
    edit((p) => { p.modules.find((x) => x.id === m.id).params[c.key] = randomFor(c, m.type); }, true);
    status(`${MODULES[m.type].name} · ${c.label} randomised.`);
  }
  function randomModule() {
    const m = active && open.patch().modules.find((x) => x.id === active);
    if (!m || MACROS.includes(m.type) || m.type === 'out' || m.type === 'midi') return status('Click a module first, then Randomise module.');
    edit((p) => {
      const q = p.modules.find((x) => x.id === m.id);
      for (const c of MODULES[m.type].params) if (canRandom(c)) q.params[c.key] = randomFor(c, m.type);
    }, true);
    status(`${MODULES[m.type].name} randomised (Ctrl+Z puts it back).`);
  }
  // A muted module passes what comes into it straight on, as a cable would.
  function muteModule(id) {
    edit((p) => { const q = p.modules.find((x) => x.id === id); if (!q) return; if (q.off) delete q.off; else q.off = true; }, true);
  }

  function removeModule(id) {
    const m = open.patch().modules.find((x) => x.id === id);
    if (!m || (m.type === 'midi' && open.kind === 'synth' && open.patch().modules.filter((x) => x.type === 'midi').length === 1)) return;
    if (active === id) active = null;
    edit((p) => {
      p.modules = p.modules.filter((x) => x.id !== id);
      p.cables = p.cables.filter((c) => c.from[0] !== id && c.to[0] !== id);
      if (p.assign) p.assign = p.assign.filter((a) => a.from !== id && a.to[0] !== id);
    }, true);
  }

  // A physics module's picture. While sound runs it is the very simulation being heard; otherwise
  // one of its own moves with the same settings.
  const previews = new Map();
  function physFrame(m, heard) {
    const canvas = elementOf(m.id)?.querySelector('canvas.physView');
    if (!canvas) return;
    let sim = heard && heard.out ? heard : null;
    if (!sim) {
      let kept = previews.get(m.id);
      const now = performance.now();
      if (!kept) previews.set(m.id, (kept = { sim: PhysSim.create(1), last: now }));
      const p = { ...Modular.defaults('physics'), ...m.params }, string = p.sim === 1 || p.sim === 2;
      const dt = Math.min(0.05, (now - kept.last) / 1000);
      kept.last = now;
      // (The string and skin are shown slowed down, or they would only be a blur.)
      kept.sim.step(string ? { ...p, rate: Math.min(p.rate, 2) } : p, dt, 0, 0);
      sim = kept.sim;
    }
    PhysSim.draw(canvas.getContext('2d'), canvas.width, canvas.height, sim, Number(canvas.dataset.turn || 0.5));
  }
  function physView(m) {
    const canvas = make('canvas', { width: 320, height: 200, className: 'physView', title: 'Drag sideways to turn a 3D one' });
    const about = make('small', {});
    const el = make('div', { className: 'drawn' }, canvas, about);
    el.paint = () => {
      const now = open.patch().modules.find((q) => q.id === m.id);
      if (!now) return;
      const S = PhysSim.SIMS[Math.round(now.params.sim || 0)];
      about.textContent = `${S.about} Out a: ${S.outs[0]}, b: ${S.outs[1]}, c: ${S.outs[2]}, d: ${S.outs[3]}.`;
    };
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      down.stopPropagation();
      const from = Number(canvas.dataset.turn || 0.5);
      const move = (e) => { canvas.dataset.turn = from + (e.clientX - down.clientX) / 80; };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    el.paint();
    return el;
  }

  function stepEditor(m) {
    const def = MODULES[m.type], gates = m.type === 'triggers';
    const canvas = make('canvas', { width: 320, height: gates ? 70 : 120, className: 'stepBars', title: gates ? 'Click or drag to turn steps on and off' : 'Drag across the steps to draw them' });
    let playing = -1;
    const now = () => open.patch().modules.find((x) => x.id === m.id);
    const many = () => Math.round(now()?.params.steps ?? def.params[0].start);
    const param = (n) => def.params.find((c) => c.key === `s${n + 1}`);
    const value = (n) => now()?.params[`s${n + 1}`] ?? param(n).start;
    canvas.paint = () => {
      if (!now()) return;
      const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, n = many(), each = w / n;
      g.clearRect(0, 0, w, h);
      for (let i = 0; i < n; i++) {
        const c = param(i), v = gates ? value(i) : (value(i) - c.min) / (c.max - c.min);
        const top = gates ? (v ? 4 : h - 6) : h - Math.max(2, v * h);
        g.fillStyle = hue(m.type);
        g.globalAlpha = i === playing ? 0.95 : 0.5;
        g.fillRect(i * each + 0.5, top, each - 1, h - top);
        g.globalAlpha = 1;
        g.fillRect(i * each + 0.5, top, each - 1, 2);
        if (i === playing) {
          g.fillStyle = '#ffe600';
          g.fillRect(i * each, 0, 2, h);
        }
        g.fillStyle = '#fff2';
        g.fillRect(i * each, 0, 1, h);
      }
      // The middle of a pitch sequencer is the note played.
      g.fillStyle = '#fff4';
      if (m.type === 'pitchseq') g.fillRect(0, h / 2, w, 1);
    };
    let last = null, on = 1;
    const draw = (e) => {
      const box = canvas.getBoundingClientRect(), n = many();
      const at = Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) / box.width) * n)));
      const up = Math.max(0, Math.min(1, 1 - (e.clientY - box.top) / box.height));
      const c = param(at);
      let v = gates ? on : c.min + up * (c.max - c.min);
      if (m.type === 'pitchseq') v = Math.round(v); // whole semitones
      // A quick drag jumps over steps: those between are filled in along the way.
      const from = last || [at, v], span = at - from[0];
      const set = {};
      for (let i = Math.min(at, from[0]); i <= Math.max(at, from[0]); i++) {
        let between = span ? from[1] + ((v - from[1]) * (i - from[0])) / span : v;
        if (gates || m.type === 'pitchseq') between = Math.round(between);
        set[`s${i + 1}`] = between;
      }
      last = [at, v];
      edit((p) => Object.assign(p.modules.find((x) => x.id === m.id).params, set));
      canvas.title = gates ? canvas.title : `Step ${at + 1}: ${c.text(v)}`;
      canvas.paint();
    };
    canvas.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const box = canvas.getBoundingClientRect(), n = many();
      on = value(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) / box.width) * n)))) ? 0 : 1;
      last = null;
      draw(e);
      const up = () => { window.removeEventListener('pointermove', draw); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', draw);
      window.addEventListener('pointerup', up);
    };
    const follow = () => {
      if (!canvas.isConnected) return;
      const at = !panel.hidden && open.track ? Modular.stepAt(open.patch(), m.id, noteTime(open.track()), grid().bpm) : -1;
      if (at !== playing) { playing = at; canvas.paint(); }
      requestAnimationFrame(follow);
    };
    canvas.paint();
    requestAnimationFrame(follow);
    if (gates) return canvas;
    // Which steps send a trigger.
    const row = make('div', { className: 'trigRow', title: 'Which steps send a trigger out' });
    const paintRow = () => row.replaceChildren(...Array.from({ length: many() }, (_, n) => make('button', { className: (now()?.params[`t${n + 1}`] ?? 1) ? 'on' : '', textContent: '', onclick: () => {
      edit((p) => { const q = p.modules.find((x) => x.id === m.id).params; q[`t${n + 1}`] = (q[`t${n + 1}`] ?? 1) ? 0 : 1; });
      paintRow();
    } })));
    paintRow();
    return Object.assign(make('div', {}, canvas, row), { paint: () => { canvas.paint(); paintRow(); } });
  }

  // The game of life's grid: click or drag to draw what it starts as; "Watch" runs the rules here
  // (a look ahead at them, not in step with what is playing).
  function lifeGrid(m) {
    const canvas = make('canvas', { width: 160, height: 160, className: 'lifeGrid', title: 'Click or drag to draw the starting cells' });
    const p = { ...defaults('life'), ...m.params };
    let rows = Modular.lifeSeed(p), timer = null;
    const paint = () => {
      const g = canvas.getContext('2d');
      g.fillStyle = '#111';
      g.fillRect(0, 0, 160, 160);
      g.fillStyle = hue('life');
      rows.forEach((row, y) => { for (let x = 0; x < 16; x++) if ((row >> x) & 1) g.fillRect(x * 10 + 1, y * 10 + 1, 8, 8); });
    };
    const stopWatching = () => { clearInterval(timer); timer = null; watch.textContent = 'Watch'; };
    const watch = make('button', { textContent: 'Watch', onclick: () => {
      if (timer) { stopWatching(); rows = Modular.lifeSeed({ ...defaults('life'), ...open.patch().modules.find((x) => x.id === m.id)?.params }); paint(); return; }
      watch.textContent = 'Back to start';
      timer = setInterval(() => {
        if (!canvas.isConnected || panel.hidden) return stopWatching();
        const now = open.patch().modules.find((x) => x.id === m.id).params;
        rows = Modular.lifeStep(rows, Modular.bits(Modular.BIRTHS[now.birth || 0]), Modular.bits(Modular.SURVIVES[now.survive || 0]));
        paint();
      }, 120);
    } });
    canvas.onpointerdown = (e) => {
      e.preventDefault();
      if (timer) stopWatching();
      const now = open.patch().modules.find((x) => x.id === m.id).params;
      rows = Modular.lifeSeed({ ...defaults('life'), ...now });
      const at = (ev) => { const b = canvas.getBoundingClientRect(); return [Math.floor(((ev.clientX - b.left) / b.width) * 16), Math.floor(((ev.clientY - b.top) / b.height) * 16)]; };
      const [fx, fy] = at(e), on = !((rows[fy] >> fx) & 1);
      const set = (ev) => {
        const [x, y] = at(ev);
        if (x < 0 || y < 0 || x > 15 || y > 15) return;
        rows[y] = on ? rows[y] | (1 << x) : rows[y] & ~(1 << x);
        paint();
      };
      set(e);
      const up = (ev) => {
        window.removeEventListener('pointermove', set);
        window.removeEventListener('pointerup', up);
        edit((patch) => { Object.assign(patch.modules.find((x) => x.id === m.id).params, { seed: 6, cells: rows.slice() }); }, true);
      };
      window.addEventListener('pointermove', set);
      window.addEventListener('pointerup', up);
    };
    paint();
    return make('div', { className: 'life' }, canvas, watch);
  }

  // What a module's editor shows of it now.
  const settings = (id) => { const m = open.patch().modules.find((x) => x.id === id); return m && { ...defaults(m.type), ...m.params }; };
  const change = (id, more) => edit((p) => Object.assign(p.modules.find((x) => x.id === id).params, more));
  const views = new Map(); // module id -> what its shape's zoom is kept against

  // Follows a press until it is let go.
  function drag(move, done) {
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (done) done();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  const START = {
    'Pluck': Modular.PLUCK,
    'Ramp up': [[0, 0, 0], [1, 1, 0]],
    'Ramp down': [[0, 1, 0], [1, 0, 0]],
    'Triangle': [[0, 0, 0], [0.5, 1, 0], [1, 0, 0]],
    'Swell': [[0, 0, 0], [0.7, 1, 0.5], [1, 0, -0.4]],
    'Square': [[0, 1, 0], [0.5, 1, 0], [0.5, 0, 0], [1, 0, 0]],
    'Four steps': [[0, 1, 0], [0.25, 1, 0], [0.25, 0.33, 0], [0.5, 0.33, 0], [0.5, 0.66, 0], [0.75, 0.66, 0], [0.75, 0, 0], [1, 0, 0]],
  };

  // A Shape module's curve, in the editor every drawn curve has. Points are kept as [0..1 across,
  // height] and shown over the time one pass lasts. Nodes go to the note values picked under Snap
  // (Shift: anywhere).
  function shapeEditor(m) {
    const points = () => settings(m.id).points || Modular.PLUCK;
    const whole = () => Modular.shapeMs(settings(m.id), grid().bpm);
    const stepMs = () => (60000 / grid().bpm) * Modular.SNAPS[settings(m.id).snap][1];
    const start = make('select', { title: 'Start again from a ready-made shape' }, new Option('Shapes…', ''), ...Object.keys(START).map((name) => new Option(name, name)));
    const curve = PitchUI.editor({
      target: PitchUI.LEVEL, title: 'SHAPE', compact: true, pin: true, end: whole, bpm: () => grid().bpm, key: `patch:${m.id}:curve`,
      get: () => over(points(), whole()), set: (next) => change(m.id, { points: back(next, whole()) }), done: () => {},
      reset: () => change(m.id, { points: Modular.PLUCK.map((q) => q.slice()) }),
      snap: (ms, e) => { const step = stepMs(); return step && !e.shiftKey ? Math.round(ms / step) * step : ms; },
      lines: () => { const step = stepMs(); return step && whole() / step <= 128 ? Array.from({ length: Math.floor(whole() / step) + 1 }, (_, i) => i * step) : []; },
      extra: [start],
    });
    start.onchange = () => { if (START[start.value]) change(m.id, { points: START[start.value].map((q) => q.slice()) }); start.value = ''; curve.refresh(); };
    const el = make('div', { className: 'drawn' }, curve);
    el.paint = curve.repaint;
    return el;
  }
  // Points kept in a module's own units, as ms and back.
  const over = (points, per) => points.map(([u, v, c, l]) => (l ? [u * per, v, c || 0, l] : [u * per, v, c || 0]));
  const back = (points, per) => points.map(([ms, v, c, l]) => (l ? [ms / per, v, c, l] : [ms / per, v, c]));

  // The ADSR, AD, Slope and LFO modules can each have a curve drawn in place of what their knobs make.
  // `per`: how many ms one of the points' units is; `derived`: the knobs' own shape, to start from.
  const CYCLES = [
    [[0, 0, -0.294], [0.25, 1, 0.294], [0.5, 0, -0.294], [0.75, -1, 0.294]], // (a sine, as near as bent lines go)
    [[0, 0, 0], [0.25, 1, 0], [0.75, -1, 0]], [[0, -1, 0], [0.9999, 1, 0]], [[0, 1, 0], [0.9999, -1, 0]], [[0, 1, 0], [0.4999, 1, 0], [0.5, -1, 0], [0.9999, -1, 0]],
  ];
  const BIPOLAR = { name: 'Level', unit: '', min: -1, most: 1, reach: 1, depth: 0.5, swing: 1, step: 0.001, show: (v) => `${Math.round(v * 100)}%` };
  const CURVED = {
    adsr: { per: () => 1, derived: (p) => [[0, 0, 0], [p.a, 1, -0.4], [p.a + p.d, p.s, 0]] },
    ad: { per: () => 1, derived: (p) => [[0, 0, 0], [p.a, 1, -0.5], [p.a + p.d, 0, 0]] },
    slope: { per: (p) => p.rise + p.fall, derived: (p) => [[0, 0, 0], [p.rise / (p.rise + p.fall), 1, 0], [1, 0, 0]] },
    lfo: { per: (p) => 1000 / Math.max(0.02, p.rate), derived: (p) => (CYCLES[p.shape] || CYCLES[0]).map((q) => q.slice()) },
  };
  function moduleCurve(m) {
    const spec = CURVED[m.type], now = () => settings(m.id), drawn = () => !!now()?.points;
    const el = make('div', { className: 'drawn' });
    el.paint = () => {};
    if (!drawn()) {
      el.append(make('button', { className: 'sampleLoad', textContent: 'Draw the curve', title: m.type === 'lfo' ? 'Draw one cycle, in place of the shape' : 'Draw it, in place of what the knobs make (they can be had back)',
        onclick: () => edit((p) => { const q = p.modules.find((x) => x.id === m.id); q.params.points = spec.derived({ ...now() }); }, true) }));
      return el;
    }
    const per = () => spec.per(now());
    const points = () => now()?.points || spec.derived(now());
    const cycle = m.type === 'lfo', whole = cycle || m.type === 'slope';
    let stretched = false;
    const curve = PitchUI.editor({
      target: cycle ? BIPOLAR : PitchUI.LEVEL, compact: true, bpm: () => grid().bpm, key: `patch:${m.id}:curve`,
      title: cycle ? 'LFO CYCLE' : 'ENVELOPE', longest: 20000,
      ...(whole ? { end: per, wrap: cycle, pin: !cycle } : {}),
      // (An AD that loops goes round from its last point; one that doesn't holds there.)
      ...(m.type === 'adsr' ? { tail: { ms: () => now().r, set: (v) => { change(m.id, { r: Math.min(8000, v) }); stretched = true; }, bend: () => -0.6, setBend: () => {} } } : {}),
      get: () => over(points(), per()),
      set: (next) => { change(m.id, { points: back(next, per()) }); el.closest('.patchModule')?.querySelector('.modPicture')?.paint(); },
      done: () => { if (stretched) { stretched = false; show(); } }, // (the release knob shows the new length)
      reset: () => edit((p) => { delete p.modules.find((x) => x.id === m.id).params.points; }, true),
    });
    el.append(curve);
    el.paint = curve.repaint;
    return el;
  }

  // The graph equaliser's curve. Drag a node; wheel for its width; double-click to add or remove one;
  // the menu under it sets the shape of the one last touched.
  function eqEditor(m) {
    const canvas = make('canvas', { width: 326, height: 130, className: 'eqDraw', title: 'Drag a node. Wheel: width. Double-click: add or remove a node' });
    const bands = () => settings(m.id).bands || Modular.EQ_START;
    let picked = Math.min(bankPick.get(m.id) || 0, Math.max(0, bands().length - 1));
    const X = (f) => (Math.log(f / 20) / Math.log(1000)) * canvas.width, F = (x) => 20 * 1000 ** Math.max(0, Math.min(1, x / canvas.width));
    const Y = (db) => canvas.height / 2 - (db / 27) * (canvas.height / 2);
    const shape = make('select', { title: 'Shape of the chosen node' }, ...[...$('bandType').options].filter((o) => o.value !== 'full').map((o) => new Option(o.textContent, o.value)));
    const slope = make('select', { title: 'Steepness' }, ...[6, 12, 24, 48].map((v) => new Option(`${v} dB`, v)));
    const paint = () => {
      const g = canvas.getContext('2d'), sr = 192000, list = bands(), sections = list.flatMap((b) => DSP.eqSections(b, sr));
      g.fillStyle = '#15181d';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = '#2a303a';
      for (const f of [100, 1000, 10000]) g.fillRect(X(f), 0, 1, canvas.height);
      for (const db of [-12, 0, 12]) g.fillRect(0, Y(db), canvas.width, 1);
      g.strokeStyle = hue('fx_graph');
      g.beginPath();
      for (let px = 0; px <= canvas.width; px++) {
        const w = (2 * Math.PI * F(px)) / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
        let db = 0;
        for (const [b0, b1, b2, a1, a2] of sections) db += 20 * Math.log10((Math.hypot(b0 + b1 * c1 + b2 * c2, b1 * s1 + b2 * s2) + 1e-12) / (Math.hypot(1 + a1 * c1 + a2 * c2, a1 * s1 + a2 * s2) + 1e-12));
        if (px) g.lineTo(px, Y(db)); else g.moveTo(px, Y(db));
      }
      g.stroke();
      list.forEach((b, n) => { g.fillStyle = n === picked ? '#fff' : hue('fx_graph'); g.beginPath(); g.arc(X(b.freq), Y(b.gain || 0), 4, 0, 2 * Math.PI); g.fill(); });
      if (list[picked]) { shape.value = list[picked].type; slope.value = list[picked].slope; }
      for (const d of dials) d.show(list[picked]);
    };
    // The chosen node's own knobs.
    const dials = [['freq', 'Freq', 20, 20000, true, 1000, (v) => `${Math.round(v)} Hz`], ['gain', 'Level', -24, 24, false, 0, (v) => `${v.toFixed(1)} dB`], ['q', 'Q', 0.1, 40, true, 1, (v) => v.toFixed(2)]].map(([key, label, lo, hi, log, start, text]) => {
      const at = (v) => (log ? Math.log(v / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo));
      const input = make('input', { type: 'range', min: 0, max: 1, step: 0.001 }), output = make('output');
      input.knobDefault = at(start);
      input.oninput = () => { const t = Number(input.value); alter({ [key]: log ? lo * (hi / lo) ** t : lo + (hi - lo) * t }); };
      return { el: make('label', {}, label, input, output), show(b) { if (!b) return; const v = b[key] ?? start; input.value = at(v); output.textContent = text(v); } };
    });
    // (The shift knobs below the graph belong to the chosen node, so choosing another redraws.)
    const chose = () => { if ((bankPick.get(m.id) || 0) !== picked) { bankPick.set(m.id, picked); show(); } };
    const set = (next) => { change(m.id, { bands: next }); paint(); };
    const alter = (more) => set(bands().map((b, n) => (n === picked ? { ...b, ...more } : b)));
    const point = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * canvas.width, ((e.clientY - r.top) / r.height) * canvas.height]; };
    const near = (e) => { const [x, y] = point(e); return bands().findIndex((b) => Math.hypot(X(b.freq) - x, Y(b.gain || 0) - y) < 9); };
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      const n = near(down), [x, y] = point(down);
      if (down.detail >= 2) {
        if (n >= 0) { set(bands().filter((_, j) => j !== n)); picked = Math.max(0, n - 1); } else { picked = bands().length; set([...bands(), { type: 'bell', freq: F(x), gain: ((canvas.height / 2 - y) / (canvas.height / 2)) * 27, q: 1, slope: 12 }]); }
        bankPick.set(m.id, picked);
        show();
        return;
      }
      if (n < 0) return;
      picked = n;
      paint();
      let dragging = false;
      drag((e) => {
        const [px, py] = point(e);
        dragging = dragging || Math.hypot(px - x, py - y) > 3;
        if (dragging) alter({ freq: F(px), gain: Math.max(-24, Math.min(24, ((canvas.height / 2 - py) / (canvas.height / 2)) * 27)) });
      }, chose);
    };
    canvas.onwheel = (e) => { e.preventDefault(); e.stopPropagation(); const n = near(e); if (n >= 0) picked = n; const b = bands()[picked]; if (b) alter({ q: Math.max(0.1, Math.min(40, b.q * (e.deltaY < 0 ? 1.2 : 1 / 1.2))) }); };
    shape.onchange = () => alter({ type: shape.value, gain: bands()[picked]?.gain || (/comb|flange|phaser|vowel/.test(shape.value) ? 9 : 0) });
    slope.onchange = () => alter({ slope: Number(slope.value) });
    const el = make('div', { className: 'drawn' }, canvas, make('div', { className: 'curveZoom' }, shape, slope), make('div', { className: 'eqDials' }, ...dials.map((d) => d.el)));
    paint();
    el.paint = () => {};
    return el;
  }
  // Of a bank's shifting knobs, those of the chosen node show, and any with something on them.
  const bankPick = new Map(); // module id -> the chosen node
  const nodeShown = (m, c) => c.node === (bankPick.get(m.id) || 0) || cabled(open.patch(), m.id, c.key) || !!assignOf(open.patch(), m.id, c.key);
  // A resonator bank is the same graph the effects' modulator has.
  const incoming = new Map(); // bank id -> the latest of what comes into it
  const triedFor = new Map(); // bank id -> the patch its silent try-out was made from
  function bankEditor(m) {
    const el = ResBankUI.editor({
      sound: (w) => {
        const wave = incoming.get(m.id);
        return wave ? columnsOf(DSP.analyse([wave], state.sr || 48000, wave.length / 2, wave.length), w) : null;
      },
      get: () => settings(m.id).bands || Modular.BANK_START,
      most: Modular.BANK_MOST,
      picked: (n) => { if ((bankPick.get(m.id) || 0) !== n) { bankPick.set(m.id, n); show(); } },
      key: open.patch().modules.find((q) => q.id === m.id),
      set: (next, removed) => {
        if (removed === undefined) {
          const grew = next.length !== (settings(m.id).bands || Modular.BANK_START).length;
          change(m.id, { bands: next });
          if (grew) show();
          return;
        }
        // The outputs after it move up one, and its own cables go with it.
        edit((p) => {
          p.modules.find((q) => q.id === m.id).params.bands = next;
          p.cables = p.cables.filter((x) => x.from[0] !== m.id || x.from[1] !== removed + 1).map((x) => (x.from[0] === m.id && x.from[1] > removed + 1 ? { ...x, from: [m.id, x.from[1] - 1] } : x));
          // The cables on the shifting knobs go the same way.
          const of = (x) => (x.to[0] === m.id && /^[fql]\d+$/.test(x.to[1]) ? Number(x.to[1].slice(1)) - 1 : -1);
          p.cables = p.cables.filter((x) => of(x) !== removed).map((x) => (of(x) > removed ? { ...x, to: [m.id, x.to[1][0] + of(x)] } : x));
        }, true);
      },
    });
    el.paint = () => {};
    return el;
  }

  function show() {
    const patch = open.patch();
    strip();
    const boxes = patch.modules.filter((m) => MODULES[m.type]).map((m) => {
      const def = MODULES[m.type];
      const remove = make('button', { textContent: '✕', title: 'Remove this module', hidden: m.type === 'midi' && open.kind === 'synth' && patch.modules.filter((x) => x.type === 'midi').length === 1, onclick: () => edit((p) => {
        p.modules = p.modules.filter((x) => x.id !== m.id);
        p.cables = p.cables.filter((c) => c.from[0] !== m.id && c.to[0] !== m.id);
        if (p.assign) p.assign = p.assign.filter((a) => a.from !== m.id && a.to[0] !== m.id);
      }, true) });
      const sends = (MACROS.includes(m.type) && m.type !== 'snappad') || (!def.quiet && def.outputs.length > 0);
      const eye = make('button', { className: m.hideCables ? 'eye off' : 'eye', textContent: m.hideCables ? '○' : '●', hidden: !sends,
        title: m.hideCables ? 'Show the cables from this module' : 'Hide the cables from this module (they still work)',
        onclick: () => edit((p) => { const q = p.modules.find((x) => x.id === m.id); if (q.hideCables) delete q.hideCables; else q.hideCables = true; }, true) });
      const bypass = make('button', { className: m.off ? 'bypass on' : 'bypass', textContent: 'M', hidden: def.quiet || !def.outputs.length,
        title: m.off ? 'Switch this module back on (M)' : 'Mute this module: the signal passes straight through, as if it were a cable (M)',
        onclick: (e) => { e.stopPropagation(); muteModule(m.id); } });
      const name = make('div', { className: 'name' }, def.name, bypass, eye, remove);
      const box = make('div', { className: 'patchModule' }, name,
        make('div', { className: 'ports' },
          make('div', {}, ...(sidesIn(m.type) ? [port(m.id, false, 'lr', 'stereo')] : []), ...def.inputs.map(([, label], i) => port(m.id, false, i, label))),
          make('div', {}, ...(sidesOut(m.type) ? [port(m.id, true, 'lr', 'stereo')] : []), ...(def.quiet ? [] : def.outputs.slice(0, m.type === 'resbank' ? 1 + (m.params.bands || Modular.BANK_START).length : undefined).map((label, i) => port(m.id, true, i, label))))),
        make('div', { className: 'params' }, ...def.params.filter((c) => !(STEPPED.includes(m.type) && /^[st]\d+$/.test(c.key)) && (c.node === undefined || nodeShown(m, c))).map((c) => control(m, c))));
      box.dataset.id = m.id;
      if (m.off) box.classList.add('bypassed');
      if (PICTURED.includes(m.type)) {
        const seen = picture(m);
        box.querySelector('.params').before(seen);
        for (const type of ['input', 'change']) box.addEventListener(type, () => seen.paint());
      }
      if (m.type === 'multi') {
        const curve = filterCurve(() => ({ ...defaults('multi'), ...open.patch().modules.find((x) => x.id === m.id)?.params }),
          (values) => edit((p) => Object.assign(p.modules.find((x) => x.id === m.id).params, values)), show);
        box.querySelector('.params').before(curve);
        for (const type of ['input', 'change']) box.addEventListener(type, () => curve.paint());
      }
      if (m.type === 'grains') {
        box.classList.add('wavetable'); // (as wide as the wavetable's)
        box.querySelector('.params').before(sampleButton('Load a sample…'));
        box.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
        box.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); useSample(e.dataTransfer.files[0]); edit((q) => { q.modules.find((x) => x.id === m.id).params.source = 0; }, true); };
      }
      if (m.type === 'sampler') {
        box.querySelector('.params').before(sampleButton('Load a sample…'));
        box.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
        box.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); useSample(e.dataTransfer.files[0]); };
      }
      if (m.type === 'wavetable') {
        box.classList.add('wavetable');
        const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true, onchange: () => useTable(m.id, file.files[0]) });
        const held = m.params.wt;
        box.querySelector('.params').before(make('button', { className: 'sampleLoad', textContent: held ? `From: ${held.name} (${held.data.length / 2048} frames)` : 'Make a table from a sample…', title: 'Or drop a sound file on this module', onclick: () => file.click() }), file);
        box.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
        box.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); useTable(m.id, e.dataTransfer.files[0]); };
      }
      if (m.type === 'wavetable') {
        // Right-click on Position: blend between frames, or step from one to the next.
        const cell = box.querySelector(`[data-knob="${m.id}:position"]`);
        if (cell) cell.oncontextmenu = (e) => {
          e.preventDefault();
          e.stopPropagation();
          edit((p) => { const q = p.modules.find((x) => x.id === m.id).params; q.smooth = q.smooth === 0 ? 1 : 0; }, true);
        };
      }
      if (m.type === 'xypad' || m.type === 'cube') box.querySelector('.params').before(xyPad(m));
      if (m.type === 'snappad') box.querySelector('.params').before(...snapPad(m));
      if (MACROS.includes(m.type) && m.type !== 'snappad') box.append(assignDots(m));
      if (m.type === 'life') box.append(lifeGrid(m));
      if (m.type === 'loop') {
        const note = make('small', { title: 'Wire send through any modules back to return' });
        note.dataset.loop = m.id;
        box.append(note);
        box.addEventListener('change', wires);
      }
      const editor = STEPPED.includes(m.type) ? stepEditor(m) : m.type === 'shape' ? shapeEditor(m) : m.type === 'fx_graph' ? eqEditor(m) : m.type === 'resbank' ? bankEditor(m) : m.type === 'physics' ? physView(m) : CURVED[m.type] ? moduleCurve(m) : null;
      if (STEPPED.includes(m.type)) name.after(make('button', { className: 'sampleLoad randomise', textContent: '🎲 Randomise steps', onclick: () => randomSteps(m) }));
      if (editor) {
        box.classList.add(m.type);
        if (CURVED[m.type] && m.params.points) box.classList.add('curved');
        if (m.type === 'physics') name.nextSibling.after(editor); else box.append(editor); // (its picture goes above its many knobs)
        // The knobs above change what is drawn.
        box.addEventListener('input', editor.paint);
        box.addEventListener('change', editor.paint);
      }
      Object.assign(box.style, { left: `${m.x}px`, top: `${m.y}px` });
      box.style.setProperty('--hue', hue(m.type));
      name.onpointerdown = (e) => { if (e.target !== remove && e.target !== eye && !e.button) carry(e, m.id, box); };
      return box;
    });
    world.replaceChildren(cables, ...boxes);
    markMany();
    wires();
    requestAnimationFrame(() => { wires(); rings(); if (!dotting) dots(); }); // again once the knobs are in, which moves the sockets
    rangeBar();
  }
  function openPatch(what) {
    build();
    open = what;
    if (open.kind === 'synth') open.set(Modular.keyed(open.patch()));
    panTo(0, 0);
    picked = null;
    many.clear();
    chosenCable = null;
    chosenOutput = null;
    PatchScope.clear();
    panel.hidden = false;
    show();
  }

  let settle = null;
  const forTrack = (track) => ({
    kind: 'synth',
    track: () => track,
    patch: () => track.patch,
    set: (patch) => { track.patch = patch; },
    changed() {
      instrumentMoved(track);
      clearTimeout(settle);
      if (!source) settle = setTimeout(() => { if (state.tracks.includes(track)) notesChanged(track); }, 250);
    },
  });

  function device(track, pick) {
    soundOf(track);
    return make('section', { className: 'device' },
      make('div', { className: 'title', textContent: 'Patch synth' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick),
        make('button', { textContent: 'Open the patch', onclick: () => openPatch(forTrack(track)) }),
        make('small', { textContent: `${track.patch.modules.length} modules. Each note plays its own copy of the patch.` })));
  }

  function effectControls(body, track, fx) {
    body.prepend(make('button', { textContent: 'Open the patch', onclick: () => {
      // (Undo puts a fresh copy of the effect in its place in the chain, so it is looked up each time.)
      const at = track.fx?.indexOf(fx) ?? -1;
      const now = () => (at >= 0 && track.fx[at]?.type === 'patch' ? track.fx[at] : fx);
      openPatch({
        kind: 'effect',
        fx: () => now(),
        heard: () => track,
        patch: () => now().params.patch,
        set: (patch) => { now().params.patch = patch; },
        changed: () => audioChanged(),
      });
    } }));
  }

  // Draws the open patch again, after it was changed from outside (Undo, say).
  function refresh() {
    if (!panel || panel.hidden) return;
    if (open.kind === 'synth' && !state.tracks.includes(open.track())) { panel.hidden = true; return; }
    picked = null;
    show();
  }

  $('addPatch').onclick = () => {
    addMidiTrack();
    const track = state.selected;
    track.name = track.name.replace('MIDI', 'Patch');
    track.instrument = 'Patch synth';
    track.patch = PRESETS.synth['Plucked filter']();
    // A few notes to hear it with.
    track.notes = [48, 55, 60, 63].map((p, i) => ({ pitch: p, start: i, length: 1 }));
    notesChanged(track);
    lanes();
    showChain();
    showRoll();
    openPatch(forTrack(track));
  };

  return { current: () => (panel && !panel.hidden && open ? (open.kind === 'synth' ? open.track() : open.track?.() || null) : null), refresh, dropSample, filterCurve, device, effectControls, open: openPatch, forTrack };
})();
