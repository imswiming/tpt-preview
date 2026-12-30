// The patch bay's screen: modules to drag about, cables from output to input, and the examples.
// Edits the patch of a Patch synth track or a Patch effect in place. Shares app.js's and tracks.js's state.
'use strict';

const PatchUI = (() => {
  const { MODULES, PRESETS, defaults } = Modular;
  const HUES = { 'In / out': '#e0556a', Oscillators: '#e8c547', Phase: '#b78cf0', Random: '#8fd06c', 'LFO and time': '#4cc2ff', Data: '#5b8cff',
    Envelopes: '#ff9d2e', Filters: '#ff6f91', Shapers: '#f2784b', 'Delay / FX': '#4fd1c5', 'Mix and maths': '#a0a8b8', 'Triggers and chance': '#c7e05a' };
  const hue = (type) => HUES[MODULES[type].group];
  const svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

  let open = null; // { kind: 'synth' | 'effect', patch(), set(patch), changed() }
  let picked = null; // the port a cable is being run from: { id, out, i, el }
  let panel, world, cables;

  // The patch is replaced, not altered, so that what is playing and what is recorded notice.
  function edit(change, redraw = false) {
    const next = { ...open.patch(), modules: open.patch().modules.map((m) => ({ ...m, params: { ...m.params } })), cables: open.patch().cables.slice() };
    change(next);
    open.set(next);
    open.changed();
    if (redraw) show(); else wires();
  }

  function build() {
    if (panel) return;
    panel = make('div', { id: 'patchPanel', hidden: true });
    world = make('div', { id: 'patchWorld' });
    cables = svg('svg', { id: 'patchCables' });
    panel.append(make('div', { className: 'strip' }), make('div', { id: 'patchScroll' }, world));
    document.body.append(panel);
    world.addEventListener('pointerdown', (e) => { if (e.target === world) { picked = null; marks(); } });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { panel.hidden = true; showChain(); } });
  }

  function strip() {
    const patch = open.patch(), bar = panel.firstChild;
    const examples = make('select', { title: 'Replace the patch with an example' });
    examples.add(new Option('Examples…', ''));
    for (const name of Object.keys(PRESETS[open.kind])) examples.add(new Option(name, name));
    examples.onchange = () => {
      if (!examples.value) return;
      open.set({ ...PRESETS[open.kind][examples.value](), sample: patch.sample });
      open.changed();
      show();
    };
    const add = make('select', { title: 'Put a new module on the patch' });
    add.add(new Option('＋ Add module…', ''));
    for (const group of Object.keys(HUES)) {
      const set = make('optgroup', { label: group });
      for (const [type, def] of Object.entries(MODULES)) if (def.group === group && (open.kind === 'effect' || type !== 'audioin')) set.append(new Option(def.name, type));
      add.append(set);
    }
    add.onchange = () => {
      if (!add.value) return;
      const at = panel.querySelector('#patchScroll');
      edit((p) => p.modules.push({ id: `m${Date.now().toString(36)}${p.modules.length}`, type: add.value, x: at.scrollLeft + 40 + (p.modules.length % 5) * 24, y: at.scrollTop + 40 + (p.modules.length % 5) * 24, params: defaults(add.value) }), true);
    };
    const quality = make('select', { title: 'How many times faster than the track the patch runs. Higher keeps fast modulation clean; lower uses less CPU.' });
    for (const n of [1, 2, 4]) quality.add(new Option(`${n}× quality`, n));
    quality.value = patch.quality || 4;
    quality.onchange = () => edit((p) => { p.quality = Number(quality.value); });
    const parts = [make('strong', { textContent: open.kind === 'synth' ? 'Patch synth' : 'Patch effect' }), examples, add, quality];
    if (open.kind === 'synth') {
      patch.macros = patch.macros || [0, 0, 0, 0];
      patch.macros.forEach((v, n) => {
        const input = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: v });
        input.oninput = () => edit((p) => { p.macros = p.macros.slice(); p.macros[n] = Number(input.value); });
        parts.push(make('label', {}, `Macro ${n + 1}`, input));
      });
    }
    if (patch.modules.some((m) => m.type === 'sampler')) {
      const file = make('input', { type: 'file', accept: 'audio/*', hidden: true });
      file.onchange = async () => {
        if (!file.files[0]) return;
        try {
          const read = await decode(file.files[0]);
          const data = Synth.trim(DSP.mono(read.track), read.sr).slice(0, read.sr * 30);
          edit((p) => { p.sample = { data, sr: read.sr, name: file.files[0].name }; }, true);
        } catch (e) { console.error(e); status(`Couldn't read ${file.files[0].name}.`); }
      };
      parts.push(make('button', { textContent: patch.sample ? `Sample: ${patch.sample.name}` : 'Load a sample', onclick: () => file.click() }), file);
    }
    parts.push(make('button', { textContent: source ? 'Stop' : 'Play', onclick: () => { if (source) stop(); else play(); strip(); } }),
      make('button', { textContent: 'Close', onclick: () => { panel.hidden = true; showChain(); } }),
      make('small', { textContent: 'Drag from one port to another (or click both) to wire them. Click a cable to remove it. Several cables into one input add up.' }));
    bar.replaceChildren(...parts);
  }

  function marks() {
    for (const el of world.querySelectorAll('.port')) el.classList.toggle('pick', !!picked && el === picked.el);
  }

  function join(a, b) {
    if (a.out === b.out) return;
    const [from, to] = a.out ? [a, b] : [b, a];
    edit((p) => {
      if (!p.cables.some((c) => c.from[0] === from.id && c.from[1] === from.i && c.to[0] === to.id && c.to[1] === to.i)) p.cables.push({ from: [from.id, from.i], to: [to.id, to.i] });
    });
  }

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
      const up = (ev) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        line.remove();
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.port');
        if (over && over !== el) {
          const [oid, way, n] = over.dataset.port.split(':');
          join(me, { id: oid, out: way === 'o', i: Number(n) });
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

  function wires() {
    cables.replaceChildren();
    const patch = open.patch();
    patch.cables.forEach((c, n) => {
      const a = world.querySelector(`[data-port="${c.from[0]}:o:${c.from[1]}"]`), b = world.querySelector(`[data-port="${c.to[0]}:i:${c.to[1]}"]`);
      if (!a || !b) return;
      const type = patch.modules.find((m) => m.id === c.from[0]).type;
      const path = svg('path', { d: curve(centre(a), centre(b)), stroke: hue(type) });
      path.onclick = () => edit((p) => p.cables.splice(n, 1));
      cables.append(path);
    });
  }

  function control(m, c) {
    const value = m.params[c.key] === undefined ? c.start : m.params[c.key];
    const set = (v) => edit((p) => { p.modules.find((x) => x.id === m.id).params[c.key] = v; });
    if (c.names) {
      const pickOne = make('select');
      c.names.forEach((name, n) => pickOne.add(new Option(name, n)));
      pickOne.value = value;
      pickOne.onchange = () => set(Number(pickOne.value));
      return make('label', {}, c.label, pickOne);
    }
    // A control that spans a wide range moves by ratio.
    const whole = !c.log && Number.isInteger(c.min) && Number.isInteger(c.max) && c.max - c.min >= 4 && Number.isInteger(c.start);
    const input = make('input', c.log ? { type: 'range', min: 0, max: 1, step: 0.001 } : { type: 'range', min: c.min, max: c.max, step: whole ? 1 : (c.max - c.min) / 1000 });
    input.value = c.log ? Math.log(value / c.min) / Math.log(c.max / c.min) : value;
    const output = make('output', { textContent: c.text(value) });
    input.oninput = () => {
      const v = c.log ? c.min * (c.max / c.min) ** Number(input.value) : Number(input.value);
      output.textContent = c.text(v);
      set(v);
    };
    return make('label', {}, c.label, input, output);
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

  function show() {
    const patch = open.patch();
    strip();
    const boxes = patch.modules.filter((m) => MODULES[m.type]).map((m) => {
      const def = MODULES[m.type];
      const remove = make('button', { textContent: '✕', title: 'Remove this module', onclick: () => edit((p) => {
        p.modules = p.modules.filter((x) => x.id !== m.id);
        p.cables = p.cables.filter((c) => c.from[0] !== m.id && c.to[0] !== m.id);
      }, true) });
      const name = make('div', { className: 'name' }, def.name, remove);
      const box = make('div', { className: 'patchModule' }, name,
        make('div', { className: 'ports' },
          make('div', {}, ...def.inputs.map(([, label], i) => port(m.id, false, i, label))),
          make('div', {}, ...def.outputs.map((label, i) => port(m.id, true, i, label)))),
        make('div', { className: 'params' }, ...def.params.map((c) => control(m, c))));
      if (m.type === 'life') box.append(lifeGrid(m));
      Object.assign(box.style, { left: `${m.x}px`, top: `${m.y}px` });
      box.style.setProperty('--hue', hue(m.type));
      name.onpointerdown = (e) => {
        if (e.target === remove) return;
        e.preventDefault();
        const x = box.offsetLeft - e.clientX, y = box.offsetTop - e.clientY;
        const move = (ev) => {
          box.style.left = `${Math.max(0, ev.clientX + x)}px`;
          box.style.top = `${Math.max(0, ev.clientY + y)}px`;
          wires();
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          // Where it sits makes no difference to the sound, so nothing is played again.
          const now = open.patch().modules.find((x2) => x2.id === m.id);
          if (now) Object.assign(now, { x: box.offsetLeft, y: box.offsetTop });
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      };
      return box;
    });
    world.replaceChildren(cables, ...boxes);
    world.style.width = `${Math.max(1600, ...patch.modules.map((m) => m.x + 420))}px`;
    world.style.height = `${Math.max(900, ...patch.modules.map((m) => m.y + 420))}px`;
    wires();
  }
  function openPatch(what) {
    build();
    open = what;
    picked = null;
    panel.hidden = false;
    show();
  }

  let settle = null;
  const forTrack = (track) => ({
    kind: 'synth',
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
    body.prepend(make('button', { textContent: 'Open the patch', onclick: () => openPatch({
      kind: 'effect',
      patch: () => fx.params.patch,
      set: (patch) => { fx.params.patch = patch; },
      changed: () => audioChanged(),
    }) }));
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

  return { device, effectControls, open: openPatch, forTrack };
})();
