// Shatterbox's screen: programs, scenes, the step grid and each effect's knobs. Shares app.js's and
// tracks.js's state; the sound is in shatter.js.
'use strict';

const ShatterUI = (() => {
  const S = Shatter;
  let panel = null, track = null, fx = null, tab = 'retrigger', canvas = null, seedNow = 1;
  let clips = {}; // copied things, by what they are
  const prog = () => fx.params;
  const scene = () => prog().scenes[prog().scene] || (prog().scenes[prog().scene] = S.scene());
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const R = () => S.rng((seedNow = (seedNow * 48271 + (Date.now() % 100000)) % 2147483647));

  let waiting = null;
  // Heard as it is edited, without making the song again for every step of a drag.
  function changed() {
    if (waiting) return;
    waiting = setTimeout(() => { waiting = null; audioChanged(); }, 60);
  }
  const edit = () => { changed(); show(); };

  const button = (text, on, onclick, title = '') => make('button', { textContent: text, title, className: on ? 'on' : '', onclick });
  function choose(options, value, set, title = '') {
    const s = make('select', { title });
    for (const [v, text] of options) s.add(new Option(text, v));
    s.value = value;
    s.onchange = () => { set(s.value); edit(); };
    return s;
  }
  // A slider, which knobs.js shows as a knob.
  function slider(object, p, path = '') {
    const percent = p.unit === '' && p.max <= 2 && p.key !== 'curve';
    const show_ = (v) => (percent ? `${Math.round(v * 100)}%` : `${Number.isInteger(p.min) && p.max - p.min > 12 ? Math.round(v) : v.toFixed(2)}${p.unit}`);
    const input = make('input', { type: 'range', min: p.min, max: p.max, step: ['bits', 'range'].includes(p.key) ? 1 : (p.max - p.min) / 200 });
    input.value = object[p.key] ?? p.start;
    input.knobDefault = p.start;
    const out = make('output', { textContent: show_(Number(input.value)) });
    input.oninput = () => { object[p.key] = Number(input.value); out.textContent = show_(object[p.key]); changed(); };
    const row = make('label', { className: 'shatterKnob' }, p.label, input, out);
    row.autoShow = (v) => { input.value = v; out.textContent = show_(v); };
    if (typeof autoTarget === 'function') autoTarget(row, fx, { key: path + p.key, label: p.label, min: p.min, max: p.max, step: Number(input.step) });
    return row;
  }

  // ------------------------------------------------------------------ programs
  const KEEP = 'shatter-programs';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEEP)) || {}; } catch (e) { return {}; } };
  const write = (all) => { try { localStorage.setItem(KEEP, JSON.stringify(all)); return true; } catch (e) { return false; } };
  const names = () => [...S.FACTORY.map((f) => f.name), ...Object.keys(read())];
  const saved = () => { const { notes, bpm, offset, ...rest } = prog(); return rest; };
  function setProgram(made) {
    const { bpm, offset } = grid();
    fx.params = { ...S.fresh(), ...made, bpm, offset, notes: [] };
    edit();
  }
  function choosePreset(name) {
    const mine = read()[name], factory = S.FACTORY.find((f) => f.name === name);
    if (mine) setProgram(copy(mine));
    else if (factory) setProgram(factory.make());
  }
  function take(text) {
    try {
      const data = JSON.parse(text);
      if (!Array.isArray(data.scenes) || !data.scenes[0].cells) throw new Error('not a program');
      setProgram(data);
      status(`Loaded ${data.name}.`);
    } catch (e) { status('That is not a Shatterbox program.'); }
  }
  function presetBar() {
    const p = prog(), mine = read();
    const pick = make('select', { title: 'Programs' });
    for (const g of [...new Set(S.FACTORY.map((f) => f.group))]) pick.append(make('optgroup', { label: g }, ...S.FACTORY.filter((f) => f.group === g).map((f) => new Option(f.name, f.name))));
    if (Object.keys(mine).length) pick.append(make('optgroup', { label: 'Yours' }, ...Object.keys(mine).map((n) => new Option(n, n))));
    pick.value = p.name;
    pick.onchange = () => choosePreset(pick.value);
    const step = (by) => { const all = names(), i = all.indexOf(p.name); choosePreset(all[(i + by + all.length) % all.length]); };
    const file = make('input', { type: 'file', accept: '.json', hidden: true, async onchange() { if (this.files[0]) take(await this.files[0].text()); } });
    return [button('‹', false, () => step(-1)), pick, button('›', false, () => step(1)),
      button('🎲', false, () => { randomScene(); edit(); }, 'A random pattern and settings for this scene'),
      button('Save', false, () => {
        const name = prompt('Save this program as', S.FACTORY.some((f) => f.name === p.name) ? `${p.name} (mine)` : p.name);
        if (!name) return;
        p.name = name;
        status(write({ ...read(), [name]: saved() }) ? `Saved ${name}.` : 'The browser would not save it: use Export instead.');
        show();
      }),
      mine[p.name] ? button('Delete', false, () => { if (!confirm(`Delete your program ${p.name}?`)) return; const all = read(); delete all[p.name]; write(all); show(); }) : '',
      button('Export', false, () => { const a = make('a', { href: URL.createObjectURL(new Blob([JSON.stringify(saved())], { type: 'application/json' })), download: `${p.name}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }),
      button('Import', false, () => file.click()), file,
      button('Copy', false, () => navigator.clipboard.writeText(JSON.stringify(saved())).then(() => status('Program copied.'), () => status('The browser would not copy it.'))),
      button('Paste', false, () => navigator.clipboard.readText().then(take, () => status('The browser would not paste.')))];
  }

  // ------------------------------------------------------------------ scene, sequence, effects
  function randomScene() {
    const s = scene(), r = R();
    s.seed = 1 + Math.floor(r() * 99999999);
    randomSequence(r);
    for (const id of S.EFFECTS) s.params[id] = S.randomParams(id, r);
  }
  function randomSequence(r = R()) {
    const s = scene(), total = S.steps(s);
    for (const id of S.EFFECTS) s.cells[id] = r() < 0.55 ? S.randomCells(total, r, 0.18) : [];
    s.cells.randomizer = [];
  }
  const mutateSequence = (r = R()) => { const s = scene(); for (const id of S.EFFECTS) if (s.cells[id].length || r() < 0.15) s.cells[id] = S.mutateCells(s.cells[id], S.steps(s), r); };
  const note = (i) => noteName2(36 + i);
  const group = (title, ...children) => make('div', { className: 'shatterGroup' }, make('h4', { textContent: title }), make('div', { className: 'shatterRow' }, ...children));

  function sceneBar() {
    const p = prog(), s = scene(), total = S.steps(s);
    const used = (x) => x && Object.values(x.cells).some((c) => c.length);
    const scenes = Array.from({ length: S.SCENES }, (_, i) => [i, `${String(i + 1).padStart(2, '0')}: ${note(i)}${used(p.scenes[i]) ? ' ●' : ''}`]);
    // Scenes are made as they are first visited.
    const go = (i) => { while (p.scenes.length <= i) p.scenes.push(S.scene()); p.scene = i; };
    const seed = make('input', { type: 'text', inputMode: 'numeric', className: 'shatterSeed', value: s.seed, title: 'The same seed gives the same chances', onchange() { s.seed = Math.max(1, Math.floor(Number(this.value)) || 1); edit(); } });
    return make('div', { className: 'shatterBar' },
      group('Scene', button(p.lock ? '🔒' : '🔓', p.lock, () => { p.lock = !p.lock; edit(); }, 'Lock: notes do not change the scene while you edit'),
        button('‹', false, () => { go(Math.max(0, p.scene - 1)); edit(); }), choose(scenes, p.scene, (v) => go(Number(v))), button('›', false, () => { go(Math.min(S.SCENES - 1, p.scene + 1)); edit(); }),
        button('Copy', false, () => { clips.scene = copy(s); status('Scene copied.'); }),
        button('Paste', false, () => { if (clips.scene) { p.scenes[p.scene] = copy(clips.scene); edit(); } }),
        button('Init', false, () => { p.scenes[p.scene] = S.scene(); edit(); }),
        button('Rand', false, () => { randomScene(); edit(); }),
        button('Mutate', false, () => { const r = R(); mutateSequence(r); for (const id of S.EFFECTS) s.params[id] = S.mutateParams(id, s.params[id], r); edit(); }),
        make('label', {}, 'Seed ', seed), button('🎲', false, () => { s.seed = 1 + Math.floor(R()() * 99999999); edit(); }, 'A new seed')),
      group('Sequence', button('Copy', false, () => { clips.cells = copy(s.cells); status('Sequence copied.'); }),
        button('Paste', false, () => { if (clips.cells) { for (const id in s.cells) s.cells[id] = S.tidy(clips.cells[id].filter(([a]) => a < total), total); edit(); } }),
        button('Mix paste', false, () => { if (clips.cells) { for (const id in s.cells) s.cells[id] = S.tidy([...s.cells[id], ...clips.cells[id].filter(([a]) => a < total)], total); edit(); } }, 'Adds the copied blocks to these'),
        button('Mirror', false, () => { for (const id in s.cells) s.cells[id] = S.mirror(s.cells[id], total); edit(); }, 'Back to front'),
        button('Flip', false, () => { const rows = s.order.map((id) => s.cells[id]).reverse(); s.order.forEach((id, i) => { s.cells[id] = rows[i]; }); edit(); }, 'Top lane to bottom'),
        button('Init', false, () => { for (const id in s.cells) s.cells[id] = []; edit(); }),
        button('Rand', false, () => { randomSequence(); edit(); }),
        button('Mutate', false, () => { mutateSequence(); edit(); }),
        make('label', {}, 'Beats ', choose([1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 32, 64].map((n) => [n, n]), s.beats, (v) => { s.beats = Number(v); for (const id in s.cells) s.cells[id] = S.tidy(s.cells[id].filter(([a]) => a < S.steps(s)), S.steps(s)); })),
        make('label', {}, 'Divisions ', choose([1, 2, 3, 4, 6, 8].map((n) => [n, n]), s.divisions, (v) => {
          const by = Number(v) / s.divisions;
          s.divisions = Number(v);
          // Blocks stay where they are in time.
          for (const id in s.cells) s.cells[id] = S.tidy(s.cells[id].map(([a, n]) => [Math.round(a * by), Math.max(1, Math.round(n * by))]).filter(([a]) => a < S.steps(s)), S.steps(s));
        })),
        button('Loop', s.loop, () => { s.loop = !s.loop; edit(); }, 'Off: the pattern plays once')),
      group('Effects', button('Copy', false, () => { clips.all = copy(s.params); status('Effect settings copied.'); }),
        button('Paste', false, () => { if (clips.all) { s.params = copy(clips.all); edit(); } }),
        button('Init', false, () => { for (const id in s.params) s.params[id] = S.settings(id); edit(); }),
        button('Rand', false, () => { const r = R(); for (const id of S.EFFECTS) s.params[id] = S.randomParams(id, r); edit(); }),
        button('Mutate', false, () => { const r = R(); for (const id of S.EFFECTS) s.params[id] = S.mutateParams(id, s.params[id], r); edit(); })));
  }

  // ------------------------------------------------------------------ the grid
  const ROW = 24;
  const rows = () => ['randomizer', ...scene().order];
  function lanes() {
    const s = scene();
    const names_ = make('div', { className: 'shatterLanes' }, ...rows().map((id) => {
      const m = S.BY[id], fixed = id === 'randomizer';
      const name = make('button', { className: 'shatterName', textContent: fixed ? m.name : `✥ ${m.name}`, draggable: !fixed, title: fixed ? 'Picks one effect for each of its blocks' : 'Click for its knobs; drag to change the order the sound goes through', onclick: () => { tab = id; show(); } });
      name.style.background = m.colour;
      name.ondragstart = (e) => e.dataTransfer.setData('text/lane', id);
      name.ondragover = (e) => { if (!fixed && e.dataTransfer.types.includes('text/lane')) e.preventDefault(); };
      name.ondrop = (e) => {
        e.preventDefault();
        const from = e.dataTransfer.getData('text/lane');
        const order = s.order.filter((x) => x !== from);
        order.splice(s.order.indexOf(id), 0, from);
        s.order = order;
        edit();
      };
      return make('div', { className: 'shatterLane' }, name,
        button('S', s.solo === id, () => { s.solo = s.solo === id ? null : id; edit(); }, 'Solo'),
        button('🎲', false, () => { s.params[id] = S.randomParams(id, R()); tab = id; edit(); }, `Random ${m.name} settings`));
    }));
    canvas = make('canvas', { className: 'shatterGrid', title: 'Drag to draw a block; drag it to move it, its right edge to resize it; double-click or right-click to remove it' });
    canvas.style.height = `${rows().length * ROW}px`;
    wireGrid();
    return make('div', { className: 'shatterSeq' }, names_, canvas);
  }
  function wireGrid() {
    const spot = (e) => {
      const r = canvas.getBoundingClientRect(), s = scene(), total = S.steps(s);
      const x = ((e.clientX - r.left) / r.width) * total;
      return { x, step: Math.max(0, Math.min(total - 1, Math.floor(x))), row: Math.max(0, Math.min(rows().length - 1, Math.floor((e.clientY - r.top) / ROW))), width: r.width / total };
    };
    const hit = (p) => scene().cells[rows()[p.row]].find(([a, n]) => p.x >= a && p.x < a + n);
    const remove = (e) => {
      e.preventDefault();
      const p = spot(e), cell = hit(p), id = rows()[p.row];
      if (cell) { scene().cells[id] = scene().cells[id].filter((c) => c !== cell); changed(); paint(); }
    };
    canvas.oncontextmenu = remove;
    canvas.ondblclick = remove;
    canvas.onpointerdown = (down) => {
      if (down.button || down.detail > 1) return;
      const s = scene(), total = S.steps(s), p = spot(down);
      let id = rows()[p.row], cell = hit(p), kind;
      if (cell) kind = (cell[0] + cell[1] - p.x) * p.width < 8 ? 'size' : 'move';
      else { cell = [p.step, 1]; s.cells[id].push(cell); kind = 'draw'; }
      if (id !== 'randomizer') tab = id; else tab = 'randomizer';
      const [was, length] = cell, grab = p.step - was, others = () => s.cells[id].filter((c) => c !== cell);
      let moved = false;
      canvas.setPointerCapture(down.pointerId);
      canvas.onpointermove = (e) => {
        const q = spot(e);
        moved = true;
        if (kind === 'move') {
          const to = rows()[q.row];
          if (to !== id) { s.cells[id] = others(); id = to; s.cells[id].push(cell); }
          cell[0] = Math.max(0, Math.min(total - length, q.step - grab));
        } else {
          cell[1] = Math.max(1, Math.min(total - cell[0], Math.round(q.x - cell[0] + 0.3)));
        }
        paint();
        changed(); // (heard as it is dragged)
      };
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        // The block just handled wins over any it now lies on.
        const keep = others().filter(([a, n]) => a + n <= cell[0] || a >= cell[0] + cell[1]);
        s.cells[id] = [...keep, cell].sort((a, b) => a[0] - b[0]);
        if (moved || kind === 'draw') changed();
        show();
      };
      paint();
    };
  }
  function paint() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext('2d'), s = scene(), total = S.steps(s), sx = w / total;
    g.fillStyle = '#07080a';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#1d2129';
    for (let i = 0; i <= total; i++) g.fillRect(Math.round(i * sx), 0, i % s.divisions ? 0.5 : 1.5, h);
    rows().forEach((id, r) => {
      g.fillStyle = '#1d2129';
      g.fillRect(0, (r + 1) * ROW - 1, w, 1);
      g.globalAlpha = s.solo && s.solo !== id && id !== 'randomizer' ? 0.3 : 1;
      for (const [a, n] of s.cells[id]) {
        g.fillStyle = S.BY[id].colour;
        g.fillRect(a * sx + 1.5, r * ROW + 1.5, n * sx - 3, ROW - 4);
        g.fillStyle = 'rgba(255,255,255,.22)';
        g.fillRect(a * sx + 1.5, r * ROW + 1.5, n * sx - 3, ROW / 2 - 3);
      }
      g.globalAlpha = 1;
    });
    // Where the song is in the pattern.
    if (typeof source !== 'undefined' && source && prog().trigger === 'host') {
      let q = ((position() / state.sr - grid().offset) * s.divisions * grid().bpm) / 60;
      if (s.loop) q = ((q % total) + total) % total;
      if (q >= 0 && q < total) { g.fillStyle = '#fff'; g.fillRect(q * sx, 0, 2, h); }
    }
  }
  function animate() {
    if (!panel || panel.hidden) return;
    requestAnimationFrame(animate);
    paint();
    const playingNow = typeof source !== 'undefined' && !!source;
    const b = panel.querySelector('.shatterPlay');
    if (b && b.textContent !== (playingNow ? '■ Stop' : '▶ Play')) b.textContent = playingNow ? '■ Stop' : '▶ Play';
  }

  // ------------------------------------------------------------------ one effect's knobs
  function knobs() {
    const s = scene(), m = S.BY[tab], values = s.params[tab];
    const tabs = make('nav', { className: 'shatterTabs' }, ...rows().map((id) => {
      const b = button(S.BY[id].name, id === tab, () => { tab = id; show(); });
      b.style.borderTopColor = S.BY[id].colour;
      return b;
    }));
    const controls = m.params.map((p) => (p.names
      ? make('label', { className: 'shatterKnob' }, p.label, choose(p.names.map((n, i) => [i, n]), values[p.key] ?? p.start, (v) => { values[p.key] = Number(v); }))
      : slider(values, p, `scenes.${prog().scene}.params.${tab}.`)));
    const buttons = make('div', { className: 'shatterEdit' },
      button('Copy', false, () => { clips[tab] = copy(values); status(`${m.name} settings copied.`); }),
      button('Paste', false, () => { if (clips[tab]) { s.params[tab] = copy(clips[tab]); edit(); } }),
      button('Init', false, () => { s.params[tab] = S.settings(tab); edit(); }),
      button('Rand', false, () => { s.params[tab] = S.randomParams(tab, R()); edit(); }),
      button('Mutate', false, () => { s.params[tab] = S.mutateParams(tab, values, R()); edit(); }));
    return [tabs, make('div', { className: 'shatterKnobs' }, make('div', { className: 'shatterRow' }, ...controls), buttons)];
  }

  // ------------------------------------------------------------------ the screen
  function show() {
    if (!panel || panel.hidden) return;
    const p = prog();
    scene();
    const sources = [['', 'No MIDI track'], ...state.tracks.filter((t) => t.midi && t !== track).map((t) => [t.id || (t.id = newId()), t.name])];
    const master = ['mix', 'pan', 'volume'].map((key) => slider(p, { key, label: key[0].toUpperCase() + key.slice(1), min: key === 'pan' ? -1 : 0, max: key === 'volume' ? 2 : 1, start: key === 'pan' ? 0 : 1, unit: '' }));
    panel.replaceChildren(
      make('header', {}, make('strong', { textContent: 'SHATTERBOX' }), ...presetBar(),
        make('label', {}, 'Trigger ', choose([['host', 'Host'], ['gate', 'Gate'], ['latch', 'Latch']], p.trigger, (v) => { p.trigger = v; }, 'Host: follows the song. Gate: plays a scene while its note is held. Latch: until the next note.')),
        p.trigger === 'host' ? '' : make('label', {}, 'Notes from ', choose(sources, p.source, (v) => { p.source = v; }, 'C2 plays scene 1, C#2 scene 2, and so on')),
        p.trigger === 'host' ? '' : make('label', {}, 'Quantize ', choose([[0, 'Off'], [0.25, '1/16'], [1, '1 beat'], [4, '1 bar']], p.quantize, (v) => { p.quantize = Number(v); })),
        make('span', { className: 'grow' }), ...master,
        make('button', { className: 'shatterPlay', textContent: '▶ Play', onclick: () => (source ? stop() : play()) }),
        button('Close', false, close)),
      sceneBar(), lanes(), ...knobs());
    paint();
  }

  function close() { panel.hidden = true; showChain(); showRoll(); }
  function open(t, effect) {
    track = t;
    fx = effect;
    if (!panel) {
      panel = make('div', { id: 'shatterPanel', hidden: true });
      document.body.append(panel);
      window.addEventListener('keydown', (e) => {
        if (!FloatWin.keys(panel) || panel.hidden || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
        if (e.key === 'Escape') close();
        else if (e.key === ' ') { if (source) stop(); else play(); }
        else return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
    }
    panel.hidden = false;
    show();
    animate();
  }
  function controls(body, t, effect) {
    body.prepend(make('button', { textContent: 'Open the sequencer', onclick: () => open(t, effect) }), make('small', { textContent: effect.params.name }));
  }

  $('addShatter').onclick = () => {
    const t = state.selected || state.masterTrack;
    if (!state.tracks.length) return status('Load a sound or add a track first: Shatterbox works on what a track plays.');
    let effect = t.fx.find((f) => f.type === 'glitch');
    if (!effect) {
      effect = newEffect('glitch');
      effect.params = { ...S.FACTORY.find((f) => f.name === 'Careful Stutter').make(), ...{ bpm: grid().bpm, offset: grid().offset } };
      t.fx.push(effect);
      chainChanged();
    }
    open(t, effect);
  };

  return { current: () => (panel && !panel.hidden ? track : null), open, controls };
})();
