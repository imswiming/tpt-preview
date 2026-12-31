// Spectral Blocks' screen: programs, the settings of the whole, a moving spectrogram with each slot's
// range drawn on it, and the eight slots. Shares app.js's and tracks.js's state; the sound is in
// blockfx.js. Settings are never changed in place: the player notices a change by being handed new ones.
'use strict';

const BlockFxUI = (() => {
  const B = BlockFx;
  const COLOURS = ['#ff9d2e', '#4cc2ff', '#7dd35f', '#e8607a', '#c38cff', '#ffd23c', '#3fd6c0', '#b8c2d4'];
  let panel = null, track = null, fx = null, canvas = null, gram = null, tap = null, waiting = null, drag = null;

  document.head.append(Object.assign(document.createElement('style'), { textContent: `
    #blockFxPanel { position: fixed; inset: 0; z-index: 60; background: #16181d; overflow: auto; padding: 8px 12px; font-size: 12px; color: #cfd6e2; }
    #blockFxPanel[hidden] { display: none; }
    #blockFxPanel header, .blockBar { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; margin: 0 0 6px; padding: 0; background: none; border: 0; }
    #blockFxPanel header strong { letter-spacing: 3px; color: #4cc2ff; margin-right: 10px; }
    #blockFxPanel .grow { flex: 1; }
    #blockFxPanel label { display: flex; align-items: center; gap: 4px; margin: 0; }
    #blockFxPanel button.on { background: #1f5d8f; border-color: #4db4ff; color: #fff; }
    #blockFxPanel canvas.blockGram { width: 100%; height: 200px; display: block; background: #07080a; border-radius: 6px; touch-action: none; cursor: ns-resize; }
    #blockFxPanel canvas.blockClear { width: 100%; height: 220px; display: block; background: #07080a; border-radius: 6px; margin-top: 6px; }
    .blockSlots { display: grid; grid-template-columns: repeat(auto-fill, minmax(185px, 1fr)); gap: 6px; margin-top: 8px; }
    .blockSlot { background: #23272f; border-top: 3px solid; border-radius: 4px 4px 8px 8px; padding: 6px; display: flex; flex-direction: column; gap: 5px; }
    .blockSlot.off { opacity: .6; }
    .blockSlot:has(.modPanel) { grid-column: span 2; }
    .blockChoices { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; }
    .blockChoices button { padding: 1px 6px; font-size: 11px; cursor: pointer; }
    .blockChoices small { opacity: .6; margin: 0 2px; }
    #blockFxPanel label:has(> .blockChoices) { flex-wrap: wrap; }
    #blockFxPanel ~ .modMenu, body > .modMenu { z-index: 100; }
    .blockSlot select { width: 100%; }
    #blockFxPanel .blockSlot label { justify-content: space-between; }
    #blockFxPanel canvas.blockLevels { width: 100%; height: 48px; display: block; background: #15171b; cursor: crosshair; touch-action: none; }
  ` }));

  const hzOf = (x) => B.LOW * (B.HIGH / B.LOW) ** x;
  const placeOf = (hz) => Math.max(0, Math.min(1, Math.log(Math.max(B.LOW, hz) / B.LOW) / Math.log(B.HIGH / B.LOW)));
  const hzText = (hz) => (hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${hz.toFixed(hz < 100 ? 1 : 0)} Hz`);
  const copy = (p) => ({ ...p, slots: p.slots.map((s) => ({ ...s, teeth: [...(s.teeth || Array(B.HARMONICS).fill(1))] })) });

  // Heard as it is edited, without making the song again for every step of a drag.
  function changed() {
    if (waiting) return;
    waiting = setTimeout(() => { waiting = null; audioChanged(); }, 60);
  }
  // A change: made to a copy, which then takes the old one's place.
  function set(change, redraw) {
    const next = copy(fx.params);
    change(next);
    fx.params = next;
    changed();
    if (redraw) show();
  }
  const setSlot = (i, more, redraw) => set((p) => Object.assign(p.slots[i], more), redraw);

  const button = (text, onclick, title = '', on = false) => make('button', { textContent: text, title, className: on ? 'on' : '', onclick });
  function choose(options, value, pick, title = '') {
    const s = make('select', { title });
    for (const [v, text] of options) s.add(new Option(text, v));
    s.value = value;
    s.onchange = () => pick(s.value);
    return s;
  }
  // A slider (shown by knobs.js as a knob) over 0..1 or a plain range.
  function slider(label, value, { min = 0, max = 1, step = 0.001, text }, move, title = '') {
    const input = make('input', { type: 'range', min, max, step });
    input.value = value;
    const out = make('output', { textContent: text(Number(input.value)) });
    input.oninput = () => { const v = Number(input.value); out.textContent = text(v); move(v); };
    return make('label', { title }, label, input, out);
  }
  const percent = (v) => `${Math.round(v * 100)}%`;

  // ------------------------------------------------------------------ programs
  const KEEP = 'blockfx-programs';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEEP)) || {}; } catch (e) { return {}; } };
  const write = (all) => { try { localStorage.setItem(KEEP, JSON.stringify(all)); return true; } catch (e) { return false; } };
  const names = () => [...B.FACTORY.map((f) => f.name), ...Object.keys(read())];
  const MOST = 24;
  // How many bands there are: new ones start off, and the ones taken away go from the end.
  function setCount(n) {
    set((p) => { p.slots = Array.from({ length: n }, (_, i) => p.slots[i] || B.slot()); }, true);
  }
  function bandCount() {
    const pick = make('select', { className: 'blockCount', title: 'How many bands (effects in a row), each with its own range' });
    for (let n = 1; n <= MOST; n++) pick.add(new Option(`${n} band${n > 1 ? 's' : ''}`, n));
    pick.value = fx.params.slots.length;
    pick.onchange = () => setCount(Number(pick.value));
    return pick;
  }
  function setProgram(made) {
    fx.params = copy({ ...B.fresh(), ...made, bpm: grid().bpm, slots: (made.slots && made.slots.length ? made.slots : B.fresh().slots).slice(0, MOST).map((s) => ({ ...B.slot(), ...s })) });
    changed();
    show();
  }
  function choosePreset(name) {
    const mine = read()[name], factory = B.FACTORY.find((f) => f.name === name);
    if (mine) setProgram(mine);
    else if (factory) setProgram(factory.make());
  }
  function take(text) {
    try {
      const data = JSON.parse(text);
      if (!Array.isArray(data.slots) || data.slots.some((s) => !B.TYPES[s.type])) throw new Error('not a program');
      setProgram(data);
      status(`Loaded ${data.name}.`);
    } catch (e) { status('That is not a Spectral Blocks program.'); }
  }
  function presetBar() {
    const p = fx.params, mine = read();
    const pick = make('select', { title: 'Programs' });
    for (const g of [...new Set(B.FACTORY.map((f) => f.group))]) pick.append(make('optgroup', { label: g }, ...B.FACTORY.filter((f) => f.group === g).map((f) => new Option(f.name, f.name))));
    if (Object.keys(mine).length) pick.append(make('optgroup', { label: 'Yours' }, ...Object.keys(mine).map((n) => new Option(n, n))));
    pick.value = p.name;
    pick.onchange = () => choosePreset(pick.value);
    const step = (by) => { const all = names(), i = all.indexOf(fx.params.name); choosePreset(all[(i + by + all.length) % all.length]); };
    const file = make('input', { type: 'file', accept: '.json', hidden: true, async onchange() { if (this.files[0]) take(await this.files[0].text()); } });
    return [button('‹', () => step(-1)), pick, button('›', () => step(1)),
      button('Save', () => {
        const name = prompt('Save this program as', B.FACTORY.some((f) => f.name === p.name) ? `${p.name} (mine)` : p.name);
        if (!name) return;
        set((q) => { q.name = name; });
        status(write({ ...read(), [name]: fx.params }) ? `Saved ${name}.` : 'The browser would not save it: use Export instead.');
        show();
      }),
      mine[p.name] ? button('Delete', () => { if (!confirm(`Delete your program ${p.name}?`)) return; const all = read(); delete all[p.name]; write(all); show(); }) : '',
      button('Export', () => { const a = make('a', { href: URL.createObjectURL(new Blob([JSON.stringify(fx.params, (k, v) => (['levels', 'hits', 'steps'].includes(k) ? undefined : v))], { type: 'application/json' })), download: `${p.name}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }),
      button('Import', () => file.click()), file];
  }

  // ------------------------------------------------------------------ the whole effect
  function globals() {
    const p = fx.params, sr = state.sr || 48000, inBeats = p.sync !== 'ms';
    const blocks = B.BLOCKS.map((n, i) => [i, `${n}: ${Math.round((1000 * n) / sr)} ms, ${(sr / n).toFixed(n > 4096 ? 2 : 0)} Hz`]);
    return make('div', { className: 'blockBar' },
      slider('Mix', p.mix, { text: percent }, (v) => set((q) => { q.mix = v; })),
      slider('Delay', p.delay, inBeats ? { max: 4, step: 0.125, text: (v) => `${v} beats` } : { max: 2000, step: 1, text: (v) => `${v} ms` }, (v) => set((q) => { q.delay = v; }), 'How late the processed sound is, for echoes against the dry sound'),
      choose([['beats', 'Beats'], ['ms', 'Milliseconds']], p.sync, (v) => set((q) => { q.sync = v; q.delay = 0; }, true)),
      make('label', { title: 'Long blocks tell close frequencies apart; short ones keep the timing' }, 'Block ', choose(blocks, p.block, (v) => set((q) => { q.block = Number(v); }, true))),
      make('label', { title: 'How much the blocks lie over each other' }, 'Overlap ', choose(B.OVERLAPS.map((n) => [n, `${n}x`]), p.overlap, (v) => set((q) => { q.overlap = Number(v); }))),
      slider('Power match', p.powerMatch, { text: percent }, (v) => set((q) => { q.powerMatch = v; }), 'Keeps the result as loud as what went in'));
  }

  // ------------------------------------------------------------------ one slot
  function knobText(type, v) {
    if (type === 'shift') return `${B.semisOf(v)} st`;
    if (type === 'follow') return `${B.semisOf(v)} st`;
    if (type === 'shiftHz') return `${B.hzShiftOf(v).toFixed(Math.abs(B.hzShiftOf(v)) < 100 ? 1 : 0)} Hz`;
    if (type === 'repitch') return noteName2(B.noteOf(v));
    if (type === 'contrast') return `${Math.round((v - 0.5) * 200)}%`;
    if (type === 'gate' || type === 'gateLoud' || type === 'clip') { const d = B.thresholdDbOf(type, v); return Number.isFinite(d) ? `${d.toFixed(0)} dB` : 'off'; }
    return percent(v);
  }
  function levelBars(i, teeth) {
    const c = make('canvas', { className: 'blockLevels', title: 'The level of each harmonic. Drag across to draw; double-click to reset.' });
    const paint = () => {
      const w = (c.width = c.clientWidth || 140), h = (c.height = 48), g = c.getContext('2d');
      g.fillStyle = COLOURS[i % COLOURS.length];
      fx.params.slots[i].teeth.forEach((v, k) => g.fillRect((k * w) / B.HARMONICS + 1, h - v * (h / 2), w / B.HARMONICS - 2, v * (h / 2)));
      g.fillStyle = '#454c58';
      g.fillRect(0, h / 2, w, 1);
    };
    const draw = (e) => {
      const r = c.getBoundingClientRect(), k = Math.max(0, Math.min(B.HARMONICS - 1, Math.floor(((e.clientX - r.left) / r.width) * B.HARMONICS)));
      const v = Math.max(0, Math.min(2, 2 * (1 - (e.clientY - r.top) / r.height)));
      set((p) => { p.slots[i].teeth[k] = Math.round(v * 20) / 20; });
      paint();
    };
    c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); c.onpointermove = draw; draw(e); };
    c.onpointerup = c.onpointercancel = () => { c.onpointermove = null; };
    c.ondblclick = () => { set((p) => p.slots[i].teeth.fill(1)); paint(); };
    requestAnimationFrame(paint);
    return c;
  }
  function slotCard(i) {
    const s = fx.params.slots[i], type = B.TYPES[s.type];
    const card = make('div', { className: `blockSlot${s.type === 'off' || s.on === false ? ' off' : ''}` },
      choose(Object.entries(B.TYPES).map(([id, t]) => [id, `${t.name}`]), s.type, (v) => setSlot(i, { type: v, value: B.TYPES[v].start }, true), `Slot ${i + 1}`));
    card.style.borderTopColor = COLOURS[i % COLOURS.length];
    if (s.type === 'off') return card;
    card.append(
      make('label', { title: 'Switch this band off and on again: its settings stay' }, `Band ${i + 1} on `,
        make('input', { type: 'checkbox', checked: s.on !== false, onchange() { setSlot(i, { on: this.checked }, true); } })),
      slider('From', placeOf(s.lo), { text: (v) => hzText(hzOf(v)) }, (v) => setSlot(i, { lo: hzOf(v) }), 'Put From above To to work on everything outside them'),
      slider('To', placeOf(s.hi), { text: (v) => hzText(hzOf(v)) }, (v) => setSlot(i, { hi: hzOf(v) })),
      slider('Amp', s.amp, { min: -96, max: 24, step: 0.5, text: (v) => (v <= -96 ? 'silent' : `${v} dB`) }, (v) => setSlot(i, { amp: v })),
      slider(type.label, s.value, { text: (v) => knobText(s.type, v) }, (v) => setSlot(i, { value: v })),
      slider('Mix', s.mix ?? 1, { text: percent }, (v) => setSlot(i, { mix: v }), 'How much of this band\u2019s work is kept: the rest is what it was given'));
    if (type.f0) {
      card.append(
        slider('Fundamental', Math.log2(s.f0 / 20) / 7, { text: (v) => hzText(20 * 2 ** (v * 7)) }, (v) => setSlot(i, { f0: 20 * 2 ** (v * 7) })),
        button('Track the pitch', () => setSlot(i, { track: !s.track }, true), 'Finds the fundamental in each block, between From and To', s.track));
    }
    if (type.teeth) card.append(levelBars(i, s.teeth), slider('Between', s.floor, { text: percent }, (v) => setSlot(i, { floor: v }), 'How much comes through between the harmonics'));
    if (!type.stereo) {
      card.append(make('label', { title: 'Only the bins the mask lets through are changed' }, 'Mask ',
        choose([['none', 'None'], ['harmonic', 'Harmonics'], ['between', 'Between harmonics'], ['loud', 'Loud bins'], ['quiet', 'Quiet bins']], s.mask, (v) => setSlot(i, { mask: v }, true))));
      if (s.mask === 'loud' || s.mask === 'quiet') card.append(slider('Mask level', s.maskDb, { min: -60, max: 0, step: 1, text: (v) => `${v} dB` }, (v) => setSlot(i, { maskDb: v }), 'Below the loudest bin in the range'));
      else if (s.mask !== 'none' && !type.f0) {
        card.append(slider('Mask pitch', Math.log2(s.f0 / 20) / 7, { text: (v) => hzText(20 * 2 ** (v * 7)) }, (v) => setSlot(i, { f0: 20 * 2 ** (v * 7) })),
          button('Track the pitch', () => setSlot(i, { track: !s.track }, true), '', s.track));
      }
    }
    card.append(...modulation(i, type));
    return card;
  }

  // What of a band a modulator can move: [name, lowest, highest, step, unit].
  const movable = (type) => ({
    lo: ['From', 20, 20000, 1, ' Hz'], hi: ['To', 20, 20000, 1, ' Hz'], amp: ['Amp', -96, 24, 0.5, ' dB'], value: [type.label, 0, 1, 0.001, ''], mix: ['Mix', 0, 1, 0.01, ''],
    ...(type.f0 ? { f0: ['Fundamental', 20, 2560, 1, ' Hz'] } : null), ...(type.teeth ? { floor: ['Between', 0, 1, 0.01, ''] } : null),
    ...(!type.stereo ? { maskDb: ['Mask level', -60, 0, 1, ' dB'] } : null),
  });
  // Its modulators: picking a setting offers the kinds (as right-clicking its knob does), and each
  // one added is listed under the band.
  function modulation(i, type) {
    const s = fx.params.slots[i], table = movable(type), info = (key) => table[key] || [key, 0, 1, 0.01, ''];
    if (s.mix === undefined) s.mix = 1; // (for a modulator's starting point)
    // (A knob turned replaces the band with a copy: this is always whichever it is now.)
    const at = () => fx.params.slots[i];
    const owner = {
      get mods() { return at().mods; }, set mods(v) { at().mods = v; },
      get modOpen() { return at().modOpen; }, set modOpen(v) { at().modOpen = v; },
      get params() { return at(); },
    };
    const refresh = () => { changed(); show(); };
    const pick = make('select', { className: 'blockMod', title: 'Put an LFO, a follower, a transient, pitch or velocity modulator on one of this band\u2019s settings' },
      new Option('+ Modulator on…', ''), ...Object.entries(table).map(([key, [name]]) => new Option(name, key)));
    pick.onchange = () => {
      const key = pick.value, box = (pick.anchor || pick).getBoundingClientRect();
      pick.value = '';
      if (key) modMenuFor({ preventDefault() {}, clientX: box.left, clientY: box.bottom }, owner, info, key, refresh);
    };
    const track = [...state.tracks, state.masterTrack].find((t) => t.fx.some((f) => f === fx));
    return s.mods && s.mods.length ? [pick, modList(owner, info, track, refresh)] : [pick];
  }

  // ------------------------------------------------------------------ the spectrogram
  const yOf = (hz, h) => h * (1 - placeOf(hz));
  // What is being heard, scrolling past (nothing moves while stopped).
  function listen() {
    if (typeof source === 'undefined' || !source || !source.fade) return;
    if (!tap || tap.source !== source) {
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;
      source.fade.connect(analyser);
      tap = { source, analyser, db: new Float32Array(analyser.frequencyBinCount) };
    }
    tap.analyser.getFloatFrequencyData(tap.db);
    const g = gram.getContext('2d'), w = gram.width, h = gram.height, binHz = audioContext.sampleRate / tap.analyser.fftSize;
    g.drawImage(gram, -2, 0);
    for (let y = 0; y < h; y++) {
      const from = Math.floor(hzOf(1 - (y + 1) / h) / binHz), to = Math.max(from + 1, Math.ceil(hzOf(1 - y / h) / binHz));
      let db = -200;
      for (let k = from; k < to && k < tap.db.length; k++) db = Math.max(db, tap.db[k]);
      const v = Math.max(0, Math.min(1, (db + 100) / 80));
      g.fillStyle = `rgb(${Math.round(255 * Math.min(1, v * v * 1.6))},${Math.round(230 * v * v)},${Math.round(255 * Math.min(1, v * 1.4) * (1 - v * 0.7))})`;
      g.fillRect(w - 2, y, 2, 1);
    }
  }
  // The same picture with nothing drawn over it but the frequencies.
  let clear = null;
  function paintClear() {
    const w = clear.clientWidth, h = clear.clientHeight;
    if (!w || !gram) return;
    if (clear.width !== w || clear.height !== h) { clear.width = w; clear.height = h; }
    const g = clear.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.drawImage(gram, 0, 0, w, h);
    g.font = '10px system-ui';
    for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      g.fillStyle = 'rgba(255,255,255,.55)';
      g.fillRect(0, Math.round(yOf(hz, h)), 6, 1);
      g.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, 8, yOf(hz, h) + 3);
    }
    g.fillText('What comes out (press Play)', 40, 12);
  }
  function paint() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (!gram || gram.width !== w || gram.height !== h) {
      gram = Object.assign(document.createElement('canvas'), { width: w, height: h });
      tap = null;
    }
    listen();
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.drawImage(gram, 0, 0);
    g.font = '10px system-ui';
    for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      g.fillStyle = 'rgba(255,255,255,.12)';
      g.fillRect(0, Math.round(yOf(hz, h)), w, 1);
      g.fillStyle = 'rgba(255,255,255,.55)';
      g.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, 2, yOf(hz, h) - 2);
    }
    const each = w / fx.params.slots.length;
    fx.params.slots.forEach((s, i) => {
      const x = i * each + 2, width = each - 4, top = yOf(Math.max(s.lo, s.hi), h), bottom = yOf(Math.min(s.lo, s.hi), h);
      const bands = s.lo > s.hi ? [[0, top], [bottom, h]] : [[top, bottom]];
      g.globalAlpha = s.type === 'off' || s.on === false ? 0.25 : 1;
      g.fillStyle = `${COLOURS[i % COLOURS.length]}44`;
      for (const [a, b] of bands) g.fillRect(x, a, width, b - a);
      g.fillStyle = COLOURS[i % COLOURS.length];
      g.fillRect(x, Math.min(h - 3, top), width, 3);
      g.fillRect(x, Math.max(0, bottom - 3), width, 3);
      g.fillText(`${i + 1} ${B.TYPES[s.type].name}`, x + 2, Math.min(h - 6, Math.max(12, top + 13)), width - 4);
      g.globalAlpha = 1;
    });
  }
  // Drag an edge of a slot's range to move it, or the middle to move the whole range.
  function wire() {
    const spot = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: e.clientY - r.top, h: r.height }; };
    canvas.onpointerdown = (e) => {
      const at = spot(e), count = fx.params.slots.length, i = Math.max(0, Math.min(count - 1, Math.floor(at.x * count))), s = fx.params.slots[i];
      const toLo = Math.abs(at.y - yOf(s.lo, at.h)), toHi = Math.abs(at.y - yOf(s.hi, at.h));
      drag = { i, kind: Math.min(toLo, toHi) < 9 ? (toLo < toHi ? 'lo' : 'hi') : 'both', from: 1 - at.y / at.h, lo: placeOf(s.lo), hi: placeOf(s.hi) };
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e) => {
      if (!drag) return;
      const at = spot(e), now = 1 - at.y / at.h, clamp = (v) => Math.max(0, Math.min(1, v));
      if (drag.kind !== 'both') return setSlot(drag.i, { [drag.kind]: hzOf(clamp(now)) });
      const by = Math.max(-Math.min(drag.lo, drag.hi), Math.min(1 - Math.max(drag.lo, drag.hi), now - drag.from));
      setSlot(drag.i, { lo: hzOf(drag.lo + by), hi: hzOf(drag.hi + by) });
    };
    canvas.onpointerup = canvas.onpointercancel = () => { if (drag) { drag = null; show(); } };
  }
  function animate() {
    if (!panel || panel.hidden) return;
    requestAnimationFrame(animate);
    paint();
    paintClear();
    const b = panel.querySelector('.blockPlay'), text = typeof source !== 'undefined' && source ? '■ Stop' : '▶ Play';
    if (b && b.textContent !== text) b.textContent = text;
  }

  // ------------------------------------------------------------------ choices as buttons
  // Every list on this screen is shown as a row of buttons. The list itself stays, unseen, and is
  // told what was picked, so whatever it did it still does.
  const TIPS = {
    'Off': 'Nothing: the band is left alone',
    'Precision EQ': 'Turn the range up or down, with edges as steep or soft as you like',
    'Harmonic filter': 'Keep the harmonics of a note and lower what is between them',
    'Contrast': 'Push loud and quiet parts further apart, or bring them together',
    'Cut quiet': 'Remove what is quieter than the threshold',
    'Cut loud': 'Remove what is louder than the threshold',
    'Clip': 'Hold the loudest parts of the spectrum down to a level',
    'Smear': 'Scatter the timing within each frequency, for a washed out sound',
    'Harmonic shift': 'Move the pitch up or down by semitones',
    'Frequency shift': 'Move every frequency by the same number of Hz, so tones turn metallic',
    'Repitch to note': 'Move the pitch it finds to one chosen note',
    'Left follows right pitch': 'The left channel is moved to the right channel’s pitch',
    'Vocode': 'The left channel takes on the shape of the right channel',
    'Harmonic vocode': 'The same, harmonic by harmonic of the left channel’s note',
    'Convolve': 'Multiply the two channels: only what they share rings out',
    'Phase swap': 'Left’s loudness with right’s timing',
    'Loudest wins': 'Each frequency comes from whichever channel is louder there',
    'None': 'No mask: the whole range is changed',
    'Harmonics': 'Only the harmonics of a note are changed',
    'Between harmonics': 'Only what lies between the harmonics is changed',
    'Loud bins': 'Only frequencies louder than the mask level are changed',
    'Quiet bins': 'Only frequencies quieter than the mask level are changed',
    'Beats': 'The delay is counted in beats of the song',
    'Milliseconds': 'The delay is counted in milliseconds',
  };
  function asButtons() {
    for (const list of panel.querySelectorAll('select')) {
      const about = list.title || list.closest('label')?.title || '';
      const row = make('div', { className: 'blockChoices' });
      const mark = () => row.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.value === String(list.value)));
      let group = null;
      for (const option of list.options) {
        if (option.value === '') { row.append(make('small', { textContent: option.text.replace('…', ':'), title: about })); continue; }
        const under = option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : null;
        if (under && under !== group) row.append(make('small', { textContent: (group = under) }));
        const button = make('button', {
          type: 'button', textContent: option.text, value: option.value,
          title: TIPS[option.text] || (under ? `Load the program “${option.text}” (${under})` : about ? `${option.text}. ${about}` : option.text),
          onclick: (e) => { e.preventDefault(); list.anchor = button; list.value = option.value; list.dispatchEvent(new Event('change')); mark(); },
        });
        row.append(button);
      }
      list.hidden = true;
      list.after(row);
      mark();
    }
  }

  // ------------------------------------------------------------------ the screen
  function show() {
    if (!panel || panel.hidden) return;
    const at = panel.scrollTop;
    canvas = canvas || make('canvas', { className: 'blockGram', title: 'Each column is a slot: drag its edges or its middle. The picture behind is what is playing.' });
    clear = clear || make('canvas', { className: 'blockClear', title: 'The spectrogram of what is playing, after the effects' });
    panel.replaceChildren(
      make('header', {}, make('strong', { textContent: 'SPECTRAL BLOCKS' }), ...presetBar(), bandCount(), make('span', { className: 'grow' }),
        make('button', { className: 'blockPlay', textContent: '▶ Play', onclick: () => (source ? stop() : play()) }),
        button('Close', close)),
      globals(), canvas, clear,
      make('div', { className: 'blockSlots' }, ...fx.params.slots.map((_, i) => slotCard(i))));
    asButtons();
    panel.scrollTop = at;
    wire();
    paint();
  }
  function close() { panel.hidden = true; showChain(); }
  function open(t, effect) {
    track = t;
    fx = effect;
    if (!panel) {
      panel = make('div', { id: 'blockFxPanel', hidden: true });
      document.body.append(panel);
      window.addEventListener('keydown', (e) => {
        if (panel.hidden || (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range')) return;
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
  // The effect's box in the chain.
  function controls(body, t, effect) {
    const used = effect.params.slots.filter((s) => s.type !== 'off' && s.on !== false).map((s) => B.TYPES[s.type].name);
    body.prepend(make('button', { textContent: 'Open Spectral Blocks', onclick: () => open(t, effect) }),
      make('small', { textContent: `${effect.params.name}${used.length ? `: ${used.join(', ')}` : ''}` }));
  }

  if (typeof document !== 'undefined' && $('addBlocks')) {
    $('addBlocks').onclick = () => {
      const t = state.selected || state.masterTrack;
      if (!state.tracks.length) return status('Load a sound or add a track first: Spectral Blocks works on what a track plays.');
      let effect = t.fx.find((f) => f.type === 'blockfx');
      if (!effect) {
        effect = newEffect('blockfx');
        effect.params = { ...effect.params, bpm: grid().bpm };
        t.fx.push(effect);
        chainChanged();
      }
      open(t, effect);
    };
  }

  return { open, controls };
})();
