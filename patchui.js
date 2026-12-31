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
    // (The layer of cables covers the world, so a click on empty space may land on it.)
    world.addEventListener('contextmenu', (e) => { if (e.target === world || e.target === cables) offer(e); });
    window.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) shut(); }, true);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { if (menu) return shut(); panel.hidden = true; showChain(); } });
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
      for (const [type, def] of Object.entries(MODULES)) if (def.group === group && (open.kind === 'effect' || type !== 'audioin')) set.append(new Option(def.name, type));
      add.append(set);
    }
    add.onchange = () => {
      if (!add.value) return;
      const at = panel.querySelector('#patchScroll'), step = (open.patch().modules.length % 5) * 24;
      insert(add.value, at.scrollLeft + 40 + step, at.scrollTop + 40 + step);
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
      make('small', { textContent: 'Drag from one port to another (or click both) to wire them; drop a cable on a knob to have it turn that knob. Right-click empty space or a cable to add a module there. Click a cable to remove it. Several cables into one input add up.' }));
    bar.replaceChildren(...parts);
  }

  // Puts a new module at x, y; with `cable` (its number), in the middle of that cable.
  function insert(type, x, y, cable) {
    const module = { id: `m${Date.now().toString(36)}${open.patch().modules.length}`, type, x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)), params: defaults(type) };
    edit((p) => {
      if (type === 'midi' && open.kind === 'synth') Object.assign(p, Modular.withMidi(p, module));
      else p.modules.push(module);
      const c = cable === undefined ? null : p.cables[cable];
      if (!c) return;
      // In by the input that answers to the one the cable went to, else the main one.
      const names = MODULES[type].inputs.map((i) => i[0]), end = p.modules.find((m) => m.id === c.to[0]);
      const wanted = typeof c.to[1] === 'string' ? null : MODULES[end.type].inputs[c.to[1]][0];
      const into = [wanted, 'in', 'left', 'phase'].map((k) => names.indexOf(k)).find((i) => i >= 0) ?? 0;
      p.cables.splice(cable, 1, { from: c.from, to: [module.id, into] }, { from: [module.id, 0], to: c.to });
    }, true);
  }

  let menu = null;
  const shut = () => { if (menu) menu.remove(); menu = null; };
  function offer(event, cable) {
    event.preventDefault();
    event.stopPropagation();
    shut();
    const box = world.getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top;
    menu = make('div', { id: 'patchMenu' }, make('b', { textContent: cable === undefined ? 'Add here' : 'Insert into this cable' }));
    for (const group of Object.keys(HUES)) {
      const list = Object.entries(MODULES).filter(([type, def]) => def.group === group && (open.kind === 'effect' ? type !== 'midi' : type !== 'audioin')
        && (cable === undefined || (def.inputs.length && def.outputs.length)));
      if (!list.length) continue;
      menu.append(make('small', { textContent: group }), ...list.map(([type, def]) => make('button', { textContent: def.name, onclick: () => { shut(); insert(type, x, y, cable); } })));
    }
    panel.append(menu);
    // Kept on the screen.
    menu.style.left = `${Math.max(4, Math.min(event.clientX, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(event.clientY, innerHeight - menu.offsetHeight - 4))}px`;
  }

  function marks() {
    for (const el of world.querySelectorAll('.port')) el.classList.toggle('pick', !!picked && el === picked.el);
  }

  function join(a, b) {
    if (a.out === b.out) return;
    const [from, to] = a.out ? [a, b] : [b, a];
    const onKnob = typeof to.i === 'string'; // its socket has to be drawn
    edit((p) => {
      if (!p.cables.some((c) => c.from[0] === from.id && c.from[1] === from.i && c.to[0] === to.id && c.to[1] === to.i)) p.cables.push({ from: [from.id, from.i], to: [to.id, to.i] });
    }, onKnob);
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
        const under = document.elementFromPoint(ev.clientX, ev.clientY), over = under?.closest('.port');
        const onKnob = out && under?.closest('[data-knob]');
        if (!over && onKnob) {
          const [oid, key] = onKnob.dataset.knob.split(':');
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

  function wires() {
    cables.replaceChildren();
    const patch = open.patch();
    patch.cables.forEach((c, n) => {
      const a = world.querySelector(`[data-port="${c.from[0]}:o:${c.from[1]}"]`), b = world.querySelector(`[data-port="${c.to[0]}:i:${c.to[1]}"]`);
      if (!a || !b) return;
      const type = patch.modules.find((m) => m.id === c.from[0]).type;
      const path = svg('path', { d: curve(centre(a), centre(b)), stroke: hue(type) });
      path.onclick = () => edit((p) => { p.cables.splice(n, 1); }, typeof c.to[1] === 'string');
      path.oncontextmenu = (e) => offer(e, n);
      cables.append(path);
    });
    // A loop that can't go round as often as asked says so.
    const notes = Modular.loopNotes(patch);
    for (const el of world.querySelectorAll('[data-loop]')) el.textContent = notes.get(el.dataset.loop) || '';
  }

  function control(m, c) {
    const value = m.params[c.key] === undefined ? c.start : m.params[c.key];
    const set = (v) => edit((p) => { p.modules.find((x) => x.id === m.id).params[c.key] = v; });
    // A short list is a row of buttons; a long one stays a menu.
    if (c.names && !c.tracks && !c.targets && c.names.length <= 12) {
      const row = make('div', { className: 'choices' }, ...c.names.map((name, n) => make('button', { textContent: name, className: n === Number(value) ? 'on' : '', onclick: () => {
        for (const [i, b] of [...row.children].entries()) b.className = i === n ? 'on' : '';
        set(n);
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
    const output = make('output', { textContent: c.text(value) });
    input.oninput = () => {
      const v = c.log ? c.min * (c.max / c.min) ** Number(input.value) : Number(input.value);
      output.textContent = c.text(v);
      set(v);
    };
    const knob = make('label', {}, c.label, input, output);
    if (!Modular.knobOf(m.type, c.key) || m.type === 'loop') return knob;
    const cell = make('div', { className: 'knobCell' }, knob);
    cell.dataset.knob = `${m.id}:${c.key}`;
    // A cable on this knob shows as a socket on it, with how far the cable turns it (less than 0: the other way).
    if (open.patch().cables.some((x) => x.to[0] === m.id && x.to[1] === c.key)) {
      const depth = m.params[`~${c.key}`] ?? Modular.DEPTH;
      const slider = make('input', { type: 'range', min: -1, max: 1, step: 0.005, value: depth });
      const shown = make('output', { textContent: `${Math.round(depth * 100)}%` });
      slider.oninput = () => {
        const v = Number(slider.value);
        shown.textContent = `${Math.round(v * 100)}%`;
        edit((p) => { p.modules.find((x) => x.id === m.id).params[`~${c.key}`] = v; });
      };
      cell.classList.add('wired');
      cell.prepend(port(m.id, false, c.key, ''));
      cell.append(make('label', { className: 'depth', title: 'How far the cable turns this knob' }, 'Depth', slider, shown));
    }
    return cell;
  }

  // A picture of what a module does: the wave it makes, the envelope's shape, the recording it plays.
  const PICTURED = ['osc', 'swarm', 'union', 'wavetable', 'reader', 'bend', 'shaper', 'lfo', 'adsr', 'ad', 'sampler'];
  function picture(m) {
    const canvas = make('canvas', { width: 360, height: 100, className: 'modPicture' });
    canvas.paint = () => {
      const patch = open.patch(), now = patch.modules.find((x) => x.id === m.id);
      if (!now) return;
      const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
      g.clearRect(0, 0, w, h);
      g.fillStyle = g.strokeStyle = hue(m.type);
      g.lineWidth = 2;
      if (m.type === 'sampler') {
        const { data, name } = Modular.sampleOf(patch), each = data.length / w;
        for (let x = 0; x < w; x++) {
          let lo = 0, hi = 0;
          for (let i = Math.floor(x * each); i < Math.floor((x + 1) * each); i++) { lo = Math.min(lo, data[i]); hi = Math.max(hi, data[i]); }
          g.fillRect(x, h / 2 - hi * (h / 2 - 2), 1, Math.max(1, (hi - lo) * (h / 2 - 2)));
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

  // Click: a node. Drag a node to move it, a line to bend it; double-click or right-click a node to
  // remove it. The wheel zooms. Nodes go to the note values picked under Snap (Shift: anywhere).
  function shapeEditor(m) {
    const canvas = make('canvas', { className: 'shapeDraw', title: 'Click for a node, drag a line to bend it, double-click a node to remove it, wheel to zoom. Shift turns snapping off.' });
    if (!views.has(m.id)) views.set(m.id, {});
    const key = views.get(m.id);
    const points = () => settings(m.id).points || Modular.PLUCK;
    const whole = () => Modular.shapeMs(settings(m.id), grid().bpm);
    const view = () => CurveView.of(key, whole());
    const stepMs = () => (60000 / grid().bpm) * Modular.SNAPS[settings(m.id).snap][1];
    const box = () => canvas.getBoundingClientRect();
    const msAt = (e) => view().from + ((e.clientX - box().left) / box().width) * view().span;
    const heightAt = (e) => { const r = box(); return Math.max(0, Math.min(1, 1 - (((e.clientY - r.top) / r.height) * canvas.height - 6) / (canvas.height - 22))); };
    const across = (e) => {
      const long = whole(), step = stepMs();
      let t = msAt(e);
      if (step && !e.shiftKey) t = Math.round(t / step) * step;
      return Math.max(0, Math.min(1, t / long));
    };
    const paint = () => {
      const w = canvas.width, h = canvas.height, g = canvas.getContext('2d'), v = view(), long = whole(), pts = points();
      const x = (ms) => ((ms - v.from) / v.span) * w, y = (u) => 6 + (1 - u) * (h - 22);
      g.fillStyle = '#15181d';
      g.fillRect(0, 0, w, h);
      g.font = '10px system-ui';
      const beat = 60000 / grid().bpm, step = stepMs();
      // Snap lines, and brighter ones on the beats (every bar's, when there are many).
      if (step && (step / v.span) * w > 4) for (let t = Math.ceil(v.from / step) * step; t < v.from + v.span; t += step) { g.fillStyle = '#242a33'; g.fillRect(Math.round(x(t)), 0, 1, h - 12); }
      const every = (beat / v.span) * w > 12 ? beat : beat * 4;
      for (let t = Math.ceil(v.from / every) * every; t <= v.from + v.span; t += every) { g.fillStyle = '#414b5a'; g.fillRect(Math.round(x(t)), 0, 1, h - 12); }
      const { step: tick, text } = CurveView.ticks(v.span);
      g.fillStyle = '#98a0ab';
      for (let t = Math.ceil(v.from / tick) * tick; t < v.from + v.span; t += tick) g.fillText(text(t), x(t) + 3, h - 2);
      g.strokeStyle = hue('shape');
      g.lineWidth = 1.5;
      g.beginPath();
      for (let px = 0; px <= w; px++) {
        const u = (v.from + (px / w) * v.span) / long;
        if (u > 1) break;
        if (px) g.lineTo(px, y(Modular.shapeAt(pts, u))); else g.moveTo(px, y(Modular.shapeAt(pts, u)));
      }
      g.stroke();
      g.fillStyle = '#fff';
      for (const [u, height] of pts) g.fillRect(x(u * long) - 3, y(height) - 3, 6, 6);
    };
    const near = (e) => {
      const r = box(), v = view(), long = whole();
      return points().findIndex(([u, height]) => Math.hypot(r.left + ((u * long - v.from) / v.span) * r.width - e.clientX,
        r.top + ((6 + (1 - height) * (canvas.height - 22)) / canvas.height) * r.height - e.clientY) < (e.pointerType === 'touch' ? 20 : 8));
    };
    const set = (next) => { change(m.id, { points: next }); paint(); };
    const remove = (n) => { const pts = points(); if (n > 0 && n < pts.length - 1) set(pts.filter((_, j) => j !== n)); };
    canvas.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); };
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      const pts = points(), n = near(down);
      if (n >= 0 && (down.button === 2 || down.detail >= 2)) return remove(n);
      if (down.button === 2) return;
      const u0 = msAt(down) / whole(), r = box();
      const lineY = r.top + ((6 + (1 - Modular.shapeAt(pts, u0)) * (canvas.height - 22)) / canvas.height) * r.height;
      const seg = n < 0 && u0 >= 0 && u0 <= 1 && Math.abs(lineY - down.clientY) < 8 ? pts.findIndex((p, j) => j + 1 < pts.length && u0 >= p[0] && u0 <= pts[j + 1][0]) : -1;
      const bent = seg >= 0 ? pts[seg][2] || 0 : 0;
      let moved = false, panned = down.clientX;
      drag((e) => {
        if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
        moved = true;
        if (n >= 0) {
          const low = n ? pts[n - 1][0] : 0, high = n + 1 < pts.length ? pts[n + 1][0] : 1;
          // The first and last nodes stay at the two ends.
          const u = n === 0 ? 0 : n === pts.length - 1 ? 1 : Math.max(low, Math.min(high, across(e)));
          set(pts.map((p, j) => (j === n ? [u, heightAt(e), p[2] || 0] : p)));
        } else if (seg >= 0) {
          const falls = pts[seg + 1][1] < pts[seg][1];
          set(pts.map((p, j) => (j === seg ? [p[0], p[1], Math.max(-1, Math.min(1, bent + ((e.clientY - down.clientY) / 60) * (falls ? -1 : 1)))] : p)));
        } else {
          CurveView.pan(key, whole(), ((panned - e.clientX) / box().width) * view().span);
          panned = e.clientX;
          paint();
        }
      }, () => {
        if (moved || n >= 0) return;
        const u = across(down), at = pts.findIndex((p) => p[0] > u);
        if (u <= 0 || u >= 1 || at < 1) return;
        set([...pts.slice(0, at), [u, seg >= 0 ? Modular.shapeAt(pts, u) : heightAt(down), 0], ...pts.slice(at)]);
      });
    };
    CurveView.wheel(canvas, key, whole, msAt, paint);
    canvas.width = 326;
    canvas.height = 120;
    paint();
    const start = make('select', { title: 'Start again from a ready-made shape' }, new Option('Shapes…', ''), ...Object.keys(START).map((name) => new Option(name, name)));
    start.onchange = () => { if (START[start.value]) set(START[start.value].map((p) => p.slice())); start.value = ''; };
    const el = make('div', { className: 'drawn' }, canvas, make('div', { className: 'curveZoom' }, start, ...CurveView.buttons(key, whole, paint).children));
    el.paint = paint;
    return el;
  }

  // The graph equaliser's curve. Drag a node; wheel for its width; double-click to add or remove one;
  // the menu under it sets the shape of the one last touched.
  function eqEditor(m) {
    const canvas = make('canvas', { width: 326, height: 130, className: 'eqDraw', title: 'Drag a node. Wheel: width. Double-click: add or remove a node' });
    const bands = () => settings(m.id).bands || Modular.EQ_START;
    let picked = 0;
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
    };
    const set = (next) => { change(m.id, { bands: next }); paint(); };
    const alter = (more) => set(bands().map((b, n) => (n === picked ? { ...b, ...more } : b)));
    const point = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * canvas.width, ((e.clientY - r.top) / r.height) * canvas.height]; };
    const near = (e) => { const [x, y] = point(e); return bands().findIndex((b) => Math.hypot(X(b.freq) - x, Y(b.gain || 0) - y) < 9); };
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      const n = near(down), [x, y] = point(down);
      if (down.detail >= 2) {
        if (n >= 0) set(bands().filter((_, j) => j !== n)); else { picked = bands().length; set([...bands(), { type: 'bell', freq: F(x), gain: ((canvas.height / 2 - y) / (canvas.height / 2)) * 27, q: 1, slope: 12 }]); }
        return;
      }
      if (n < 0) return;
      picked = n;
      paint();
      drag((e) => { const [px, py] = point(e); alter({ freq: F(px), gain: Math.max(-24, Math.min(24, ((canvas.height / 2 - py) / (canvas.height / 2)) * 27)) }); });
    };
    canvas.onwheel = (e) => { e.preventDefault(); e.stopPropagation(); const n = near(e); if (n >= 0) picked = n; const b = bands()[picked]; if (b) alter({ q: Math.max(0.1, Math.min(40, b.q * (e.deltaY < 0 ? 1.2 : 1 / 1.2))) }); };
    shape.onchange = () => alter({ type: shape.value, gain: bands()[picked]?.gain || (/comb|flange|phaser|vowel/.test(shape.value) ? 9 : 0) });
    slope.onchange = () => alter({ slope: Number(slope.value) });
    paint();
    const el = make('div', { className: 'drawn' }, canvas, make('div', { className: 'curveZoom' }, shape, slope));
    el.paint = () => {};
    return el;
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
      if (PICTURED.includes(m.type)) {
        const seen = picture(m);
        box.querySelector('.params').before(seen);
        for (const type of ['input', 'change']) box.addEventListener(type, () => seen.paint());
      }
      if (m.type === 'life') box.append(lifeGrid(m));
      if (m.type === 'loop') {
        const note = make('small', { title: 'Wire send through any modules back to return' });
        note.dataset.loop = m.id;
        box.append(note);
        box.addEventListener('change', wires);
      }
      const editor = m.type === 'shape' ? shapeEditor(m) : m.type === 'fx_graph' ? eqEditor(m) : null;
      if (editor) {
        box.classList.add(m.type);
        box.append(editor);
        // The knobs above change what is drawn.
        box.addEventListener('input', editor.paint);
        box.addEventListener('change', editor.paint);
      }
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
    requestAnimationFrame(wires); // again once the knobs are in, which moves the sockets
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
