// The library browser down the left side: everything the app has to offer (synth sounds, drums,
// instruments, effects, plug-ins, presets), and your own sounds. Pinned it sits beside the
// arrangement; unpinned it slides out when the pointer reaches the left edge.
// Click to hear, double-click to load into the selected track, or drag it where you want it.
'use strict';

const Browser = (() => {
  const TYPE = 'text/daw-library';
  const load = (key, other) => { try { return JSON.parse(localStorage.getItem(key)) ?? other; } catch { return other; } };
  const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or shut */ } };
  const ui = { pinned: false, width: 300, preview: true, volume: 0.7, ...load('daw.lib.ui', {}) };
  const keep = () => save('daw.lib.ui', ui);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

  // ------------------------------------------------------------------ what there is
  const rate = () => state.sr || 48000;
  const multi = () => { if (state.mode !== 'multi') setMode('multi'); };
  const drumTrack = (t) => t && t.midi && t.instrument === 'Eight drum';

  // A built-in sound is named by a recipe (see browserwork.js), which the worker can follow.
  const made_of = (kind, name) => ({ recipe: { kind, name }, audio: () => BrowserWork.render({ kind, name }, rate(), grid().bpm) });

  // The worker that makes sounds and listens to them, off the screen's thread. Without one, the page does it.
  let worker = null, jobs = 0;
  const waiting = new Map(), ready = new Map(); // job -> its promise's ends; recipe -> sound made
  function ask(job) {
    return new Promise((done, fail) => {
      try {
        if (!worker) {
          worker = new Worker('browserwork.js');
          worker.onmessage = ({ data }) => { const w = waiting.get(data.n); waiting.delete(data.n); if (w) (data.error ? w.fail(new Error(data.error)) : w.done(data.result)); };
          worker.onerror = (e) => { e.preventDefault(); for (const w of waiting.values()) w.fail(new Error(e.message)); waiting.clear(); };
        }
        const n = ++jobs;
        waiting.set(n, { done, fail });
        worker.postMessage({ ...job, n });
      } catch (e) { fail(e); }
    });
  }
  // An item's sound, without holding up the screen. The last few dozen are kept.
  async function sound(item) {
    if (!item.recipe) return item.audio();
    const key = `${item.recipe.kind}/${item.recipe.name}/${rate()}/${grid().bpm}`;
    let got = ready.get(key);
    if (got) ready.delete(key);
    else got = await ask({ recipe: item.recipe, sr: rate(), bpm: grid().bpm }).catch((e) => { console.error(e); return item.audio(); });
    ready.set(key, got);
    if (ready.size > 40) ready.delete(ready.keys().next().value);
    return got;
  }

  // A drum machine to put something on: the one aimed at, or a new one.
  function drumMachine(target) {
    if (drumTrack(target.track)) { select(target.track); return target.track; }
    multi();
    $('addBeat').click();
    return state.selected;
  }
  function addChannel(track, channel) {
    const k = (track.kit = track.kit || BeatSynth.fresh()), ch = k.channels.length;
    if (ch >= BeatSynth.MOST) { status('This kit is full.'); return; }
    k.channels.push(channel);
    k.mute[ch] = false;
    k.seq = { ...k.seq, patterns: k.seq.patterns.map((p) => BeatSynth.widen(p, ch + 1)) };
    select(track);
    notesChanged(track);
    showChain();
    showRoll();
    status(`${channel.name} is on ${track.name}.`);
  }

  async function asFile(item) {
    const { data, sr } = await sound(item);
    return new File([DSP.encodeWav(data, sr)], `${item.name}.wav`, { type: 'audio/wav' });
  }
  // A sound goes where the selected track (or the drop) can take it.
  async function useSound(item, target) {
    const track = target.track;
    if (drumTrack(track) && item.channel) { addChannel(track, item.channel()); return; }
    const file = item.file ? await item.file() : await asFile(item);
    if (track && track.midi) {
      if (track.instrument === 'Sampler') {
        if (!track.sample) track.sample = emptySampler();
        select(track);
        await loadSample(track, file, target.pad);
        return;
      }
      if (intoInstrument(track, [file])) return;
    } else if (track) {
      if (track.audio && track.audio[0].length > 1 && state.mode === 'multi') { await ontoTrack(track, target.at ?? Math.max(0, state.cursor), [file]); return; }
      select(track);
    }
    await addFiles([file]);
  }

  function setInstrument(name, target) {
    let track = target.track && target.track.midi ? target.track : null;
    if (!track) { multi(); addMidiTrack(); track = state.selected; }
    else select(track);
    const drums = track.instrument === 'Drum kit';
    track.instrument = name;
    if (drums !== (name === 'Drum kit')) { track.notes = []; track.subs = {}; track.subSel = null; }
    notesChanged(track);
    lanes();
    showChain();
    showRoll();
    status(`${track.name} now plays ${name}.`);
  }

  function addEffect(type, target) {
    const holder = target.holder || target.track || state.selected || state.masterTrack;
    holder.fx.push(newEffect(type));
    if (holder === state.masterTrack) { select(null); showMaster(false); } else select(holder);
    chainChanged();
    status(`${Engine.FX[type].name} added to ${holder.name}.`);
  }

  function useKit(make, target) {
    const track = drumMachine(target), channels = make();
    track.kit.channels = [...channels, ...track.kit.channels.slice(channels.length)];
    notesChanged(track);
    showChain();
    showRoll();
  }
  function usePattern(name, target) {
    const track = drumMachine(target), seq = track.kit.seq;
    seq.patterns[seq.at] = BeatSynth.widen(BeatSynth.PATTERNS[name](), track.kit.channels.length);
    track.notes = BeatSynth.notes(seq);
    notesChanged(track);
    showChain();
    showRoll();
  }
  function usePadKit(k) {
    const made = padKitTracks()[k];
    multi();
    addMidiTrack();
    const track = state.selected;
    Object.assign(track, { name: made.name, instrument: 'Sampler', sample: made.sample, notes: made.notes, keys: false });
    notesChanged(track);
    lanes();
    showChain();
    showRoll();
  }
  function usePatch(make, target) {
    let track = target.track && target.track.midi && target.track.instrument === 'Patch synth' ? target.track : null;
    if (!track) { multi(); $('addPatch').click(); track = state.selected; } else select(track);
    track.patch = make();
    notesChanged(track);
    showChain();
    showRoll();
  }

  const INSTRUMENTS = [
    ['addSampler', 'Sampler'], ['addBeat', 'Drum machine'], ['addPatch', 'Patch synth (modular)'], ['addPaint', 'Paint synth'], ['addGranular', 'Granular'],
    ['addSpectral', 'Spectral instrument'], ['addSlices', 'Slice sequencer'], ['addResynth', 'Sample to synth'], ['addNoteSynth', 'Note synth'], ['addMidi', 'MIDI track'],
  ];

  // Everything built in. Worked out when first looked at (the plug-in list comes later).
  let made = null, plugins = [];
  function builtIn() {
    if (made) return made;
    const out = [], B = BeatSynth;
    const add = (section, group, name, more) => out.push({ id: `${section}/${group}/${name}`, section, group, name, ...more });
    for (const name of Midi.instruments()) {
      if (!(Synth.PRESETS[name] || ['Sine', 'Triangle', 'Saw', 'Square'].includes(name))) continue;
      add('Sounds', 'Synth sounds', name, { ...made_of('synth', name), load: (t) => setInstrument(name, t) });
    }
    for (const [id, name] of INSTRUMENTS) {
      if (!$(id)) continue;
      add('Instruments', 'Instruments', name, { load: () => { multi(); $(id).click(); } });
    }
    for (const name of Object.keys(B.KITS)) {
      add('Drums', 'Drum machine kits', name, {
        ...made_of('kit', name),
        load: (t) => useKit(B.KITS[name], t),
      });
    }
    Demo.PAD_KITS.forEach((kit, k) => add('Drums', 'Sampler pad kits', kit.name, { load: () => usePadKit(k) }));
    for (const name of Object.keys(B.PATTERNS)) add('Presets', 'Drum grooves', name, { load: (t) => usePattern(name, t) });
    // The drum machine's sounds; the big percussion library has a section of its own.
    const library = new Set((typeof BeatLib !== 'undefined' && BeatLib.CATEGORIES) || []);
    for (const [category, list] of Object.entries(B.SOUNDS)) {
      for (const sound of list) {
        const channel = () => B.sound(sound.name);
        const item = { channel, ...made_of('drum', sound.name), sound: true };
        add(library.has(category) ? 'Percussion' : 'Drums', category, sound.name, { ...item, load(t) { return useSound(this, t); } });
      }
    }
    for (const name of Object.keys(DrumSynth.PRESETS)) {
      add('Drums', 'Drum designer sounds', name, { sound: true, ...made_of('designer', name), load(t) { return useSound(this, t); } });
    }
    for (const [group, list] of AddMenu.effectGroups(Engine.FX)) {
      for (const [type, name] of list) add('Effects', group, name, { effect: type, load: (t) => addEffect(type, t) });
    }
    for (const name of Object.keys(Modular.PRESETS.synth)) {
      const make = () => Modular.PRESETS.synth[name]();
      add('Presets', 'Patch synth', name, { ...made_of('patch', name), load: (t) => usePatch(make, t) });
    }
    for (const name of ['Piano chords', 'Drum and bass']) {
      add('Sounds', 'Demo loops', name, { sound: true, loop: true, ...made_of('loop', name), load(t) { return useSound(this, t); } });
    }
    return (made = out);
  }
  function pluginItems() {
    return plugins.map((p) => ({
      id: `Plug-ins/${p.id || p.name}`, section: 'Plug-ins', group: p.vendor || p.manufacturer || 'VST', name: p.name,
      effect: 'vst',
      load: (t) => { addEffect('vst', t); const holder = t.holder || t.track || state.selected || state.masterTrack; const fx = holder.fx[holder.fx.length - 1]; fx.params.plugin = p.id; chainChanged(); },
    }));
  }

  const SECTIONS = ['All', 'Sounds', 'Drums', 'Percussion', 'Instruments', 'Effects', 'Plug-ins', 'Presets'];
  const itemsIn = (where) => {
    for (const source of hooks.sources) { const found = source(where); if (found) return found; }
    const all = [...builtIn(), ...pluginItems()];
    return where === 'All' ? [...all, ...hooks.mine.flatMap((make) => make())] : all.filter((i) => i.section === where);
  };

  // ------------------------------------------------------------------ hearing one
  let context = null, playing = null, gain = null;
  let wanted = 0; // which sound was asked for last
  function stopPreview() { wanted++; try { playing?.stop(); } catch { /* ended */ } playing = null; }
  async function hear(item) {
    stopPreview();
    if (!item.audio && !item.file) return;
    const turn = wanted;
    try {
      context = context || new AudioContext();
      context.resume();
      let buffer;
      if (item.audio) {
        const { data, sr } = await sound(item);
        if (turn !== wanted) return;
        buffer = context.createBuffer(data.length, Math.max(1, data[0].length), sr);
        data.forEach((ch, c) => buffer.copyToChannel(ch, c));
      } else buffer = await context.decodeAudioData(await (await item.file()).arrayBuffer());
      if (!gain) { gain = context.createGain(); gain.connect(context.destination); }
      gain.gain.value = ui.volume;
      if (turn !== wanted) return;
      playing = context.createBufferSource();
      playing.buffer = buffer;
      playing.connect(gain);
      playing.start();
    } catch (e) { console.error(e); status(`Couldn't play ${item.name}.`); }
  }

  // ------------------------------------------------------------------ the panel
  let panel, edge, list, side, crumbs, above, picked = null, shown = [], dragged = null, leaving = 0, listed = '';
  let where = { section: 'Sounds', group: '' };
  const history = [where];
  let at = 0;
  const hooks = { sides: [], filters: [], rows: [], keys: [], redraw: [], picks: [], sources: [], mine: [], notes: [] }; // for browserplaces.js and browserfind.js

  function go(next, record = true) {
    where = next;
    if (record) { history.splice(at + 1); history.push(next); at = history.length - 1; }
    picked = null;
    draw();
  }
  function step(by) {
    const to = at + by;
    if (to < 0 || to >= history.length) return;
    at = to;
    go(history[at], false);
  }

  const targetSelected = () => ({ track: state.selected, holder: state.selected || state.masterTrack });
  async function use(item, target) {
    stopPreview();
    try { await item.load(target || targetSelected()); } catch (e) { console.error(e); status(`Couldn't load ${item.name}.`); }
  }

  const ROW = 21, SPARE = 8;
  let view = [], inner = null, drawn = '';
  // Marks one as picked and tries it out. The list is not made again.
  function choose(item, listen = true) {
    picked = item;
    for (const row of list.querySelectorAll('.libRow')) row.classList.toggle('picked', row.libItem.id === item.id);
    if (listen && ui.preview) hear(item);
    for (const more of hooks.picks) more(item);
  }
  // The next or last one from the picked, brought into view.
  function move(by) {
    const items = view.filter((v) => v.item);
    if (!items.length) return;
    const at = items.findIndex((v) => v.item.id === picked?.id);
    const next = items[Math.max(0, Math.min(items.length - 1, at < 0 ? 0 : at + by))];
    const top = view.indexOf(next) * ROW;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + ROW > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW - list.clientHeight;
    paintRows();
    choose(next.item);
  }
  function paintRows() {
    const from = Math.max(0, Math.floor(list.scrollTop / ROW) - SPARE);
    const to = Math.min(view.length, Math.ceil((list.scrollTop + (list.clientHeight || 800)) / ROW) + SPARE);
    if (drawn === `${from}:${to}`) return;
    drawn = `${from}:${to}`;
    const rows = [];
    for (let i = from; i < to; i++) rows.push(view[i].item ? rowFor(view[i].item) : el('div', { className: 'libHead', textContent: view[i].head }));
    inner.style.transform = `translateY(${from * ROW}px)`;
    inner.replaceChildren(...rows);
  }
  function rowFor(item) {
    const row = el('div', { className: 'libRow', draggable: true, title: item.effect ? 'Double-click or drag to add the effect' : 'Double-click or drag to load' },
      el('span', { className: 'libName', textContent: item.name }));
    row.libItem = item;
    row.classList.toggle('picked', picked?.id === item.id);
    row.onclick = () => choose(item);
    row.ondblclick = () => use(item);
    row.ondragstart = (e) => { dragged = item; e.dataTransfer.setData(TYPE, item.id); e.dataTransfer.effectAllowed = 'copy'; };
    row.ondragend = () => { dragged = null; };
    for (const more of hooks.rows) more(row, item);
    return row;
  }

  function draw() {
    if (!panel) return;
    for (const make of hooks.redraw) make();
    side.replaceChildren(...hooks.sides.flatMap((make) => make('top')), el('h4', { textContent: 'Library' }),
      ...SECTIONS.map((name) => el('button', { className: `libSide${where.section === name ? ' on' : ''}`, textContent: name, onclick: () => go({ section: name, group: '' }) })),
      ...hooks.sides.flatMap((make) => make('bottom')));
    let items = itemsIn(where.section);
    for (const filter of hooks.filters) items = filter(items, where);
    const groups = [...new Set(items.map((i) => i.group))];
    const group = el('select', { title: 'Only one group' }, new Option('Every group', ''), ...groups.map((g) => new Option(g, g)));
    group.value = where.group;
    group.onchange = () => go({ section: where.section, group: group.value });
    if (where.group) items = items.filter((i) => i.group === where.group);
    shown = items;
    crumbs.replaceChildren(
      el('button', { textContent: '◀', title: 'Back', disabled: at === 0, onclick: () => step(-1) }),
      el('button', { textContent: '▶', title: 'Forward', disabled: at >= history.length - 1, onclick: () => step(1) }),
      group);
    view = [];
    let heading = '';
    for (const item of items) {
      if (!where.group && item.group !== heading) view.push({ head: (heading = item.group) });
      view.push({ item });
    }
    if (!items.length) view.push({ head: where.section === 'Plug-ins' ? 'No plug-ins: they need the VST companion running.' : 'Nothing here.' });
    above.replaceChildren(...hooks.notes.flatMap((note) => note(where)));
    // (Back to the top for another list; the same list keeps its place.)
    const which = JSON.stringify(where);
    if (which !== listed) { listed = which; list.scrollTop = 0; }
    const tall = el('div', { className: 'libTall' }, (inner = el('div')));
    tall.style.height = `${view.length * ROW}px`;
    list.replaceChildren(tall);
    drawn = '';
    paintRows();
  }

  function keydown(e) {
    const typing = e.target.tagName === 'INPUT' && e.target.type === 'text' || e.target.tagName === 'SELECT';
    for (const more of hooks.keys) if (more(e, picked, typing)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === 'Escape') { e.stopPropagation(); stopPreview(); if (typing) e.target.blur(); else if (!ui.pinned) show(false); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // (What is typed is for the box, not for the song's keys.)
    if (typing && !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) { e.stopPropagation(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' && picked && !typing) {
      e.preventDefault(); e.stopPropagation(); use(picked);
    } else if (e.key !== ' ' && e.key !== 'Tab') e.stopPropagation(); // not a piano key or a track's Delete while in here
  }

  // ------------------------------------------------------------------ showing and pinning
  function place() {
    if (!panel) return;
    const header = document.querySelector('header');
    const top = header ? header.offsetTop + header.offsetHeight : 0;
    panel.style.top = edge.style.top = `${top}px`;
    panel.style.width = `${ui.width}px`;
    document.body.style.setProperty('--libW', `${ui.width}px`);
    document.body.classList.toggle('libPinned', ui.pinned);
  }
  let resizeLater = 0;
  // Lays the song out beside the panel, after the panel itself has been painted.
  function settle() {
    clearTimeout(resizeLater);
    const done = () => { clearTimeout(resizeLater); resizeLater = setTimeout(() => { place(); window.dispatchEvent(new Event('resize')); }); };
    requestAnimationFrame(done);
    resizeLater = setTimeout(done, 100); // (a window out of sight draws no frames)
  }
  function show(open) {
    clearTimeout(leaving);
    const was = !panel.hidden;
    panel.hidden = !(open || ui.pinned);
    if (!was && !panel.hidden) { panel.style.width = `${ui.width}px`; if (!panel.style.top) place(); draw(); }
    if (panel.hidden) stopPreview();
  }
  function pin(on) {
    ui.pinned = on;
    keep();
    panel.querySelector('.libPin').classList.toggle('on', on);
    $('libToggle')?.classList.toggle('on', on);
    show(on);
    settle();
  }
  function hoverOut() {
    clearTimeout(leaving);
    if (ui.pinned) return;
    leaving = setTimeout(() => {
      // (Not while something is being dragged out of it, typed into it or picked from a list in it.)
      if (dragged || panel.matches(':hover') || (panel.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName) && document.activeElement.type !== 'checkbox' && document.activeElement.type !== 'range')) return hoverOut();
      show(false);
    }, 350);
  }

  // ------------------------------------------------------------------ dropping
  function targetAt(e) {
    const t = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    const lane = t.closest('.lane');
    if (lane && !lane.closest('#library')) {
      const canvas = lane.querySelector('canvas[data-index]'), track = canvas && state.tracks[Number(canvas.dataset.index)];
      if (track) return { track, holder: track, at: t === canvas ? Math.max(0, snapAt(canvas, e)) : undefined };
      if (lane.querySelector('#output')) return { holder: state.masterTrack };
    }
    if (t.closest('#chain, #rollPanel')) return targetSelected();
    return { at: undefined };
  }
  function over(e) {
    if (!e.dataTransfer?.types.includes(TYPE)) return;
    if (panel.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  }
  async function drop(e) {
    if (!e.dataTransfer?.types.includes(TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    const item = dragged;
    dragged = null;
    if (!item || panel.contains(e.target)) return;
    const target = targetAt(e);
    // A sound is handed on as a dropped file, so pads, drum rows and the rest take it as they do one
    // from your folders. (The drum machine gets its own sounds as sounds it can still change.)
    const on = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    const drumRow = item.channel && (drumTrack(target.track) || on.closest('.drumDock'));
    // A track's own lane takes it into that track. Elsewhere a sound is handed on as a dropped file, so
    // pads, panels and the empty room below the tracks treat it as they do one from your folders.
    let pad = on;
    while (pad && pad !== document.body && !pad.ondrop) pad = pad.parentElement;
    const onPad = !!pad && pad !== document.body;
    const inLane = !!on.closest('.lane') && !!target.track;
    const inChain = !!on.closest('#chain, #rollPanel');
    if ((item.sound || item.file) && !drumRow && !inLane && (onPad || !inChain)) {
      const { clientX, clientY } = e;
      const carried = new DataTransfer();
      carried.items.add(item.file ? await item.file() : await asFile(item));
      on.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX, clientY, dataTransfer: carried }));
      return;
    }
    use(item, inChain || (drumRow && !target.track) ? targetSelected() : target);
  }

  // ------------------------------------------------------------------ building it
  function build() {
    document.head.append(el('style', { textContent: `
      #library { position: fixed; left: 0; bottom: 0; z-index: 260; display: flex; flex-direction: column; background: var(--panel); color: var(--text); border-right: 1px solid var(--line); box-shadow: 4px 0 18px #0006; font-size: 13px; outline: none; }
      #library[hidden] { display: none; }
      #library { contain: layout style; }
      body.libPinned #library { box-shadow: none; z-index: 40; }
      body.libPinned > #main, body.libPinned > #empty, body.libPinned > #dockTabs, body.libPinned > #rollPanel, body.libPinned > #dock, body.libPinned > #dockFoot, body.libPinned > #osk, body.libPinned > #notesView { margin-left: var(--libW); }
      #libEdge { position: fixed; left: 0; bottom: 0; width: 7px; z-index: 250; background: var(--line); cursor: pointer; opacity: .7; }
      #libEdge:hover { background: var(--accent); }
      body.libPinned #libEdge { display: none; }
      .libTop, .libCrumbs, .libFoot { display: flex; gap: 5px; align-items: center; padding: 5px 6px; border-bottom: 1px solid var(--line); flex: none; }
      .libTop b { flex: 1; }
      .libFoot { border-bottom: 0; border-top: 1px solid var(--line); }
      .libFoot input[type=range] { flex: 1; min-width: 40px; }
      #library button, #library select, #library input[type=text] { font: inherit; padding: 2px 7px; }
      .libCrumbs select { flex: 1; min-width: 0; }
      .libBody { flex: 1; min-height: 0; display: flex; }
      .libSides { width: 104px; flex: none; overflow-y: auto; border-right: 1px solid var(--line); padding: 2px 4px 8px; }
      .libSides h4 { margin: 8px 2px 3px; font-size: 11px; text-transform: uppercase; color: var(--dim); }
      #library .libSide { display: flex; gap: 5px; align-items: center; width: 100%; text-align: left; background: none; border-color: transparent; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      #library .libSide.on { background: var(--accent); color: #08121a; }
      .libMain { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .libList { flex: 1; min-height: 0; overflow-y: auto; contain: strict; }
      .libTall { position: relative; overflow: hidden; }
      .libTall .libHead { height: ${ROW}px; box-sizing: border-box; overflow: hidden; white-space: nowrap; }
      .libHead { padding: 6px 8px 2px; font-size: 11px; color: var(--dim); text-transform: uppercase; }
      .libRow { display: flex; gap: 6px; align-items: center; height: ${ROW}px; box-sizing: border-box; overflow: hidden; padding: 0 8px; cursor: default; user-select: none; white-space: nowrap; }
      .libRow:hover { background: color-mix(in srgb, var(--text) 9%, transparent); }
      .libRow.picked { background: color-mix(in srgb, var(--accent) 35%, transparent); }
      .libName { flex: 1; overflow: hidden; text-overflow: ellipsis; }
      .libRow small { color: var(--dim); overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
      .libSize { position: absolute; top: 0; bottom: 0; right: -3px; width: 7px; cursor: col-resize; }
    ` }));
    panel = el('aside', { id: 'library', hidden: true, tabIndex: -1 });
    panel.setAttribute('aria-label', 'Library browser');
    side = el('div', { className: 'libSides' });
    crumbs = el('div', { className: 'libCrumbs' });
    list = el('div', { className: 'libList' });
    above = el('div', { className: 'libAbove' });
    let scrolling = 0;
    list.onscroll = () => { if (!scrolling) scrolling = requestAnimationFrame(() => { scrolling = 0; paintRows(); }); };
    const pinButton = el('button', { className: `libPin${ui.pinned ? ' on' : ''}`, textContent: '📌', title: 'Pin beside the arrangement, or leave it to slide out when pointed at', onclick: () => pin(!ui.pinned) });
    const preview = el('input', { type: 'checkbox', checked: ui.preview, onchange: () => { ui.preview = preview.checked; keep(); if (!ui.preview) stopPreview(); } });
    const volume = el('input', { type: 'range', min: 0, max: 1, step: 0.01, value: ui.volume, title: 'How loud sounds are tried out', oninput: () => { ui.volume = Number(volume.value); keep(); if (gain) gain.gain.value = ui.volume; } });
    const size = el('div', { className: 'libSize', title: 'Drag to change the width' });
    size.onpointerdown = (down) => {
      down.preventDefault();
      size.setPointerCapture(down.pointerId);
      const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--zoom')) || 1;
      const from = ui.width - down.clientX / zoom;
      size.onpointermove = (e) => { ui.width = Math.round(Math.max(220, Math.min(620, from + e.clientX / zoom))); panel.style.width = `${ui.width}px`; };
      size.onpointerup = size.onpointercancel = () => { size.onpointermove = size.onpointerup = size.onpointercancel = null; keep(); settle(); };
    };
    panel.append(el('div', { className: 'libTop' }, el('b', { textContent: 'Library' }), pinButton),
      crumbs, el('div', { className: 'libBody' }, side, el('div', { className: 'libMain' }, above, list)),
      el('div', { className: 'libFoot' }, el('label', { title: 'Play a sound as soon as it is clicked' }, preview, ' Preview'), volume,
        el('button', { textContent: '■', title: 'Stop the preview', onclick: stopPreview })),
      size);
    edge = el('div', { id: 'libEdge', title: 'Library (Ctrl+Alt+B pins it)' });
    edge.onpointerenter = edge.onclick = () => show(true);
    edge.ondragenter = () => show(true);
    panel.onpointerenter = () => clearTimeout(leaving);
    panel.onpointerleave = edge.onpointerleave = hoverOut;
    panel.addEventListener('keydown', keydown);
    // (Keys go to the list once it has been clicked.)
    list.onpointerdown = () => panel.focus({ preventScroll: true });
    document.body.append(panel, edge);

    const toggle = el('button', { id: 'libToggle', textContent: 'Library', title: 'Pin or unpin the library browser (Ctrl+Alt+B)', className: ui.pinned ? 'on' : '', onclick: () => pin(!ui.pinned) });
    const header = document.querySelector('header');
    header?.insertBefore(toggle, header.children[1] || null);

    document.addEventListener('dragover', over, true);
    document.addEventListener('drop', drop, true);
    document.addEventListener('pointerdown', (e) => { if (!ui.pinned && !panel.hidden && !panel.contains(e.target) && e.target !== edge) show(false); }, true);
    addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === 'KeyB') { e.preventDefault(); e.stopPropagation(); pin(!ui.pinned); }
    }, true);
    addEventListener('resize', place);
    if (header && typeof ResizeObserver !== 'undefined') new ResizeObserver(place).observe(header);
    panel.hidden = !ui.pinned;
    place();
    if (ui.pinned) { draw(); settle(); }
    if (typeof Vst !== 'undefined') Vst.list().then((found) => { plugins = found || []; if (!panel.hidden) draw(); }).catch(() => {});
  }

  if (typeof document !== 'undefined' && document.addEventListener) addEventListener('DOMContentLoaded', build);

  return { el, load, save, hooks, builtIn, rowFor, targetSelected, move, sound, ask, itemsIn, draw: () => draw(), go, use, useSound, hear, stopPreview, pin, show, asFile,
    get where() { return where; }, get picked() { return picked; }, get shown() { return shown; }, get panel() { return panel; } };
})();
