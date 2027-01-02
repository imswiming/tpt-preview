// The morph synth's device card and screen, and the page's side of its worker. The sound is in
// morph.js. A track's settings (track.morph) are replaced rather than altered, so undo, saving and
// what has already been made all stay right.
'use strict';

const MorphUI = (() => {
  const M = Morph;
  const PRESET_KEY = 'daw-morph-presets';
  const PRESETS = {
    'Neutral (the recording itself)': {},
    'Octave up, same voice': { transpose: 12, keepForm: 1 },
    'Giant': { transpose: -7, keepForm: 0, formant: -5, noiseColour: -2 },
    'Tiny': { transpose: 7, formant: 7 },
    'Bell': { stretch: 1.18, noiseLevel: 0.3 },
    'Metal': { stretch: 1.07, shift: 90, ring: 0.3, ringHz: 310 },
    'Hollow': { even: 0, odd: 1.3 },
    'Wide pad': { speed: 0.15, voices: 5, detune: 22, smear: 0.6, attack: 0.3, release: 1.2, transLevel: 0 },
    'Frozen': { speed: 0, position: 0.35, smear: 0.4, transLevel: 0, attack: 0.05, release: 0.5 },
    'Whisper': { partLevel: 0.1, noiseLevel: 3, noiseColour: 3 },
    'FM copy': { fmBlend: 1 },
    'Hard hit': { transLevel: 2, transSharp: 0.6, noiseSmooth: 0.4 },
  };
  let panel = null, track = null, shown = null, revision = Date.now() % 1e9, settle = 0, stop = null, waiting = null;

  // ------------------------------------------------------------------ the worker
  let worker = null;
  const sent = new Set(), infos = new Map(), jobs = new Map(), finished = new Map();
  let busy = null, dirty = false;
  function startWorker() {
    if (worker) return worker;
    worker = new Worker('morphwork.js');
    worker.onmessage = ({ data: m }) => {
      if (m.type === 'progress') { infos.set(m.id, { ...infos.get(m.id), progress: m.p }); info(); return; }
      if (m.type === 'ready') { infos.set(m.id, { ...m, progress: 1 }); analysed(m.id); info(); return; }
      if (m.type === 'done') { M.put(m.key, m.out); finished.set(m.key, Date.now()); dirty = true; }
      if (m.type === 'failed') { status(`The morph synth could not do that: ${m.message}`); finished.set(m.key, Date.now() + 1e9); }
      busy = null;
      pump();
    };
    worker.onerror = (e) => { status(`The morph synth's worker stopped: ${e.message}`); worker = null; sent.clear(); busy = null; jobs.clear(); };
    return worker;
  }
  // Sends a recording to be taken apart, once. Returns the number it goes by.
  function need(src) {
    const id = M.idOf(src.data[0]);
    if (!sent.has(id)) {
      startWorker().postMessage({ type: 'sound', id, data: src.data, sr: src.sr });
      sent.add(id);
      infos.set(id, { progress: 0 });
    }
    return id;
  }
  const current_ = (set) => state.tracks.some((t) => t.instrument === 'Morph' && t.morph && t.morph.a === set.a && t.morph.rev === set.rev);
  function pump() {
    if (busy) return;
    for (const [key, job] of jobs) {
      jobs.delete(key);
      if (!current_(job.set) || M.has(key)) continue;
      const a = need(job.set.a), b = job.set.b ? need(job.set.b) : 0;
      const { values, mode, loop } = job.set;
      busy = key;
      startWorker().postMessage({ type: 'render', key, a, b, set: { values, mode, loop }, semis: job.semis, held: job.held, sr: job.sr });
      info();
      return;
    }
    info();
    if (!dirty) return;
    dirty = false;
    // Everything asked for has been made: the tracks are played again with it.
    for (const t of state.tracks) if (t.instrument === 'Morph' && t.morph && t.morph.a) notesChanged(t);
    if (waiting) { const again = waiting; waiting = null; again(); }
  }
  M.onMiss = (job) => {
    // (Made a moment ago and already gone again: too much to hold; leave it.)
    if (Date.now() - (finished.get(job.key) || 0) < 3000 || job.key === busy) return;
    jobs.set(job.key, job);
    queueMicrotask(pump);
  };

  function analysed(id) {
    const found = infos.get(id);
    for (const t of state.tracks) {
      const s = t.instrument === 'Morph' && t.morph;
      if (!s || !s.a || M.idOf(s.a.data[0]) !== id) continue;
      if (!s.rooted) {
        const root = found.f0 ? Math.max(0, Math.min(127, Math.round(69 + 12 * Math.log2(found.f0 / 440)))) : 60;
        t.morph = { ...s, root, rooted: true, rev: ++revision };
        if (!t.notes.length) t.notes = [{ pitch: root, start: 0, length: Math.max(1, Math.round(found.seconds * grid().bpm / 60 * 4) / 4) }];
        notesChanged(t);
        showRoll();
      }
    }
    if (panel && !panel.hidden) show();
  }

  // ------------------------------------------------------------------ changing
  const spec = (t = track) => (t.morph = t.morph || M.fresh());
  const values = (t = track) => M.valuesOf(spec(t).values);
  function commit(more, t = track) {
    t.morph = { ...spec(t), ...more, rev: ++revision };
    if (t === track) shown = t.morph;
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (!state.tracks.includes(t)) return;
      notesChanged(t);
      const s = t.morph;
      if (s.a) M.note(s, 0, state.sr, state.sr); // the root key, ready for playing
    }, 180);
  }
  const set = (key, v, t = track) => commit({ values: { ...spec(t).values, [key]: v } }, t);

  function setSound(which, channels, sr, name, t = track) {
    const most = Math.round(M.MOST * sr);
    const data = channels.slice(0, 2).map((c) => c.slice(0, most));
    if (!data[0] || !data[0].length) { status('That sound is empty.'); return; }
    if (channels[0].length > most) status(`Only the first ${M.MOST} seconds are used.`);
    const src = { data, sr, name };
    commit(which === 'a' ? { a: src, rooted: false } : { b: src }, t);
    need(src);
    if (panel && !panel.hidden) show();
  }
  async function load(which, file) {
    const t = track;
    try { const got = await decode(file); setSound(which, got.track, got.sr, file.name.replace(/\.\w+$/, ''), t); }
    catch (e) { status(`Couldn't read ${file.name}.`); }
  }

  // Sounds already in the project: the selection, and every clip on every audio track.
  function projectSounds() {
    const out = [], range = clipUi.range;
    if (range && !range.track.midi && range.track.audio) {
      const from = Math.max(0, range.from - range.track.offset), to = range.to - range.track.offset;
      if (to > from) out.push([`Selection on ${range.track.name}`, () => range.track.audio.map((c) => c.slice(from, to))]);
    }
    for (const t of state.tracks) {
      if (t.midi) { if (t !== track && t.audio && t.audio[0].some((v) => v)) out.push([`${t.name}: what it plays`, () => t.audio]); continue; }
      if (!t.audio) continue;
      clipsOf(t).forEach((c, i) => out.push([`${t.name}: ${c.name || 'clip'} ${i + 1}`, () => c.src.map((ch) => ch.slice(c.from, c.from + c.len))]));
    }
    return out;
  }

  function play() {
    stopPlaying();
    const s = track.morph;
    if (!s || !s.a) { status('Load sound A first.'); return; }
    const made = M.note(s, 0, Math.round(state.sr * 2), state.sr);
    if (!made) { status('Working it out…'); const t = track; waiting = () => { if (track === t) play(); }; return; }
    stop = tryOut(track, { pitch: s.root, start: 0, length: 1 }, made);
  }
  function stopPlaying() { waiting = null; if (stop) stop(); stop = null; }

  // ------------------------------------------------------------------ pieces of the screen
  const text = (p, v) => (p.key === 'wave' ? ['Sine', 'Triangle', 'Saw', 'Square'][Math.round(v)] : `${Number(Number(v).toFixed(p.step < 0.01 ? 3 : p.step < 1 ? 2 : 0))}${p.unit}`);
  // One setting as a row. `automatable` rows are the device card's, which modulators and automation find.
  function row(p, t, automatable) {
    const input = make('input', { type: 'range', min: p.min, max: p.max, step: p.step, value: values(t)[p.key] });
    input.knobDefault = p.def;
    const out = make('output', { textContent: text(p, values(t)[p.key]) });
    const el = make('label', { className: 'morphRow', title: `${p.group}: ${p.label}` }, make('span', { textContent: p.label }), input, out);
    if (automatable) el.dataset.mod = p.key;
    input.oninput = () => { out.textContent = text(p, input.value); set(p.key, Number(input.value), t); };
    return el;
  }
  const groups = () => [...new Set(M.P.map((p) => p.group))];

  function styles() {
    if (document.getElementById('morphStyle')) return;
    document.head.append(make('style', { id: 'morphStyle', textContent: `
      #morphPanel { position: fixed; inset: 0; z-index: 60; background: #14161c; color: #e8eaee; overflow: auto; padding: 10px 14px; font-size: 12px; }
      #morphPanel[hidden] { display: none; }
      .morphHead { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
      .morphHead strong { color: #7fd6ff; font-size: 14px; }
      .morphHead label, .morphSound label { display: flex; gap: 4px; align-items: center; margin: 0; }
      .morphSounds { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
      .morphSound { flex: 1 1 320px; border: 1px dashed #4a5262; border-radius: var(--radius-s); padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
      .morphSound canvas { width: 100%; height: 56px; background: #0d0f14; border-radius: var(--radius-s); }
      .morphSound select { max-width: 190px; }
      .morphSound small { color: #9aa3b2; min-height: 1.3em; }
      .morphGroups { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; }
      .morphGroup { background: #1d222c; border-radius: var(--radius-s); padding: 6px 10px; }
      .morphGroup h4 { margin: 0 0 4px; font-size: 11px; text-transform: uppercase; color: #7fd6ff; }
      .morphGroup .morphCols { display: grid; grid-template-columns: repeat(2, minmax(190px, auto)); gap: 2px 14px; }
      .morphRow { display: flex; align-items: center; gap: 5px; margin: 0; }
      .morphRow span { width: 88px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .morphRow output { min-width: 4.5em; }
      .morphRow .knob b { display: none; }
      .morphXY { position: relative; width: 190px; height: 150px; background: #0d0f14; border-radius: var(--radius-s); touch-action: none; cursor: crosshair; }
      .morphXY i { position: absolute; width: 12px; height: 12px; margin: -6px; border-radius: 50%; background: #7fd6ff; pointer-events: none; }
      .morphXY button { position: absolute; padding: 1px 5px; font-size: 11px; }
      .morphCard details { margin: 0; } .morphCard summary { cursor: pointer; }
      .morphCard .body { max-height: 260px; overflow: auto; }
    ` }));
  }

  function picture(canvas, src) {
    const w = (canvas.width = 420), h = (canvas.height = 56), g = canvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!src) return;
    const x = src.data[0], per = x.length / w;
    g.fillStyle = '#7fd6ff';
    for (let i = 0; i < w; i++) {
      let lo = 0, hi = 0;
      for (let j = Math.floor(i * per), end = Math.floor((i + 1) * per); j < end; j += 4) { if (x[j] < lo) lo = x[j]; if (x[j] > hi) hi = x[j]; }
      g.fillRect(i, h / 2 - hi * h / 2, 1, Math.max(1, ((hi - lo) * h) / 2));
    }
  }

  function soundBox(which) {
    const s = track.morph, src = s[which];
    const file = make('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.flac,.ogg', hidden: true });
    file.onchange = () => { if (file.files[0]) load(which, file.files[0]); file.value = ''; };
    const from = make('select');
    from.add(new Option('From the project…', ''));
    const list = projectSounds();
    list.forEach(([name], i) => from.add(new Option(name, i)));
    // (Made again as it opens, so a selection or clip made since is there.)
    from.onpointerdown = () => {
      const now = projectSounds();
      list.length = 0; list.push(...now);
      from.length = 1;
      now.forEach(([name], i) => from.add(new Option(name, i)));
    };
    from.onchange = () => { const pick = list[from.value]; if (pick) setSound(which, pick[1](), state.sr, pick[0]); };
    const canvas = make('canvas'), note = make('small');
    note.dataset.which = which;
    const box = make('div', { className: 'morphSound' },
      make('div', { className: 'morphHead' }, make('strong', { textContent: which === 'a' ? 'Sound A' : 'Sound B (morph into)' }),
        make('button', { textContent: 'Load a file…', onclick: () => file.click() }), file, from,
        ...(which === 'b' && src ? [make('button', { textContent: '✕', title: 'Take sound B away', onclick: () => { commit({ b: null }); set('morph', 0); show(); } })] : []),
        make('span', { textContent: src ? src.name : 'Drop a sound here (a file, or one from the Library)' })),
      canvas, note);
    picture(canvas, src);
    return box;
  }
  function takeDrop(el, which) {
    el.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); } };
    el.ondrop = (e) => {
      const file = e.dataTransfer.files[0];
      if (!file) return;
      e.preventDefault();
      e.stopPropagation();
      load(which, file);
    };
  }

  // What is known of each sound, and whether anything is still being worked out.
  function info() {
    if (!panel || panel.hidden || !track.morph) return;
    for (const note of panel.querySelectorAll('small[data-which]')) {
      const src = track.morph[note.dataset.which], got = src && infos.get(M.idOf(src.data[0]));
      note.textContent = !got ? '' : !got.share ? `Taking it apart… ${Math.round(got.progress * 100)}%`
        : `${got.seconds.toFixed(2)} s · up to ${got.tracks} partials (${got.share.partials}% of the energy), noise ${got.share.noise}%, transients ${got.share.transients}% (${got.onsets} hits)`
          + ` · layers add back to within ${got.nulled === -Infinity ? '−∞' : Math.round(got.nulled)} dB; untouched playback is the recording itself`;
    }
    const s = panel.querySelector('.morphBusy');
    if (s) s.textContent = busy || jobs.size ? 'Working…' : '';
  }

  // Four snapshots at the corners of a square; dragging inside mixes their settings.
  const CORNERS = [['1', 0, 0], ['2', 1, 0], ['3', 0, 1], ['4', 1, 1]];
  function mixAt(x, y) {
    const snaps = track.morph.snaps || [], weights = [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y];
    const filled = snaps.map((s, i) => (s ? weights[i] : 0)), sum = filled.reduce((a, b) => a + b, 0);
    if (!snaps.some(Boolean)) return null;
    const out = {};
    for (const p of M.P) {
      let v = 0;
      snaps.forEach((s, i) => { if (s) v += (sum ? filled[i] / sum : 1 / snaps.filter(Boolean).length) * M.valuesOf(s)[p.key]; });
      out[p.key] = p.step >= 1 ? Math.round(v) : Number(v.toFixed(4));
    }
    return out;
  }
  function xyPad() {
    const [x, y] = track.morph.xy || [0.5, 0.5], dot = make('i');
    const pad = make('div', { className: 'morphXY', title: 'Drag to mix the snapshots in the corners' });
    const place = (a, b) => { dot.style.left = `${a * 100}%`; dot.style.top = `${b * 100}%`; };
    place(x, y);
    const drag = (e) => {
      const r = pad.getBoundingClientRect();
      const a = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), b = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      place(a, b);
      const mixed = mixAt(a, b);
      commit(mixed ? { xy: [a, b], values: mixed } : { xy: [a, b] });
    };
    pad.onpointerdown = (e) => {
      if (e.target.closest('button')) return;
      pad.setPointerCapture(e.pointerId);
      drag(e);
      pad.onpointermove = drag;
      pad.onpointerup = () => { pad.onpointermove = null; show(); };
    };
    CORNERS.forEach(([name, a, b], i) => {
      const has = track.morph.snaps?.[i];
      const button = make('button', { textContent: `${has ? '●' : '○'} ${name}`, title: has ? 'Click to hear these settings; shift+click to store the present ones instead' : 'Click to store the present settings here' });
      button.style.cssText = `${a ? 'right' : 'left'}:3px;${b ? 'bottom' : 'top'}:3px`;
      button.onclick = (e) => {
        const snaps = [...(track.morph.snaps || [null, null, null, null])];
        if (!snaps[i] || e.shiftKey) { snaps[i] = { ...values() }; commit({ snaps }); }
        else commit({ values: { ...snaps[i] }, xy: [a, b] });
        show();
      };
      pad.append(button);
    });
    pad.append(dot);
    return pad;
  }

  function randomise() {
    const out = { ...values() }, r = (a, b) => a + Math.random() * (b - a), some = (chance, key, v) => { out[key] = Math.random() < chance ? v : M.DEFAULTS[key]; };
    some(0.5, 'formant', Math.round(r(-8, 8)));
    some(0.35, 'stretch', Number(r(0.9, 1.2).toFixed(3)));
    some(0.2, 'shift', Math.round(r(-120, 120)));
    some(0.3, 'odd', Number(r(0, 1.6).toFixed(2)));
    some(0.3, 'even', Number(r(0, 1.6).toFixed(2)));
    some(0.3, 'wave', 1 + Math.floor(Math.random() * 3));
    out.waveAmt = out.wave ? Number(r(0.2, 0.8).toFixed(2)) : 0;
    some(0.25, 'fm', Number(r(0.2, 2.5).toFixed(2)));
    out.fmRatio = [0.5, 1, 2, 3, 4][Math.floor(Math.random() * 5)];
    some(0.35, 'voices', 3 + 2 * Math.floor(Math.random() * 2));
    some(0.25, 'smear', Number(r(0.2, 0.9).toFixed(2)));
    some(0.5, 'tilt', Number(r(-4, 4).toFixed(1)));
    some(0.5, 'noiseLevel', Number(r(0, 2.5).toFixed(2)));
    some(0.4, 'noiseColour', Number(r(-6, 6).toFixed(1)));
    some(0.4, 'transLevel', Number(r(0.3, 2).toFixed(2)));
    some(0.25, 'speed', Number(r(0.25, 1.6).toFixed(2)));
    if (track.morph.b) out.morph = Number(Math.random().toFixed(3));
    commit({ values: out });
    show();
  }

  const saved = () => { try { return JSON.parse(localStorage.getItem(PRESET_KEY)) || {}; } catch (e) { return {}; } };
  function presetPick() {
    const mine = saved(), pick = make('select');
    pick.add(new Option('Presets…', ''));
    for (const name of Object.keys(PRESETS)) pick.add(new Option(name, `f:${name}`));
    for (const name of Object.keys(mine)) pick.add(new Option(`★ ${name}`, `m:${name}`));
    pick.onchange = () => {
      const [kind, name] = [pick.value[0], pick.value.slice(2)];
      const got = kind === 'f' ? PRESETS[name] : mine[name];
      if (got) { commit({ values: { ...got } }); show(); }
    };
    return pick;
  }

  function show() {
    const s = spec();
    shown = s;
    const scroll = panel.scrollTop;
    const mode = make('select');
    for (const [v, name] of [['once', 'One shot (plays through)'], ['gate', 'While the key is held'], ['loop', 'Loop while held']]) mode.add(new Option(name, v));
    mode.value = s.mode;
    mode.onchange = () => { commit({ mode: mode.value }); show(); };
    const root = make('input', { type: 'number', min: 0, max: 127, value: s.root, title: 'The MIDI note that plays the sound at its own pitch' });
    root.style.width = '56px';
    root.onchange = () => commit({ root: Number(root.value), rooted: true });
    const name = make('span', { className: 'morphBusy' });
    const head = make('div', { className: 'morphHead' }, make('strong', { textContent: 'Morph synth' }), make('span', { textContent: track.name }),
      make('button', { textContent: '▶ Play', onclick: play }), make('button', { textContent: '■ Stop', onclick: stopPlaying }),
      make('label', {}, 'Keys ', mode), make('label', {}, 'Root note ', root),
      ...(s.mode === 'loop' ? [0, 1].map((i) => {
        const input = make('input', { type: 'number', min: 0, max: 100, value: Math.round(s.loop[i] * 100) });
        input.style.width = '56px';
        input.onchange = () => { const loop = [...spec().loop]; loop[i] = Number(input.value) / 100; commit({ loop }); };
        return make('label', {}, i ? 'Loop end % ' : 'Loop start % ', input);
      }) : []),
      presetPick(),
      make('button', { textContent: 'Save preset', onclick: () => {
        const called = prompt('Name this preset');
        if (!called) return;
        localStorage.setItem(PRESET_KEY, JSON.stringify({ ...saved(), [called]: spec().values }));
        show();
      } }),
      make('button', { textContent: 'Randomise', onclick: randomise }),
      make('button', { textContent: 'Reset all', onclick: () => { commit({ values: {} }); show(); } }),
      name, make('button', { textContent: 'Close', onclick: close }));
    const a = soundBox('a'), b = soundBox('b');
    takeDrop(a, 'a');
    takeDrop(b, 'b');
    const cards = groups().map((group) => {
      const rows = M.P.filter((p) => p.group === group).map((p) => row(p, track, false));
      const extra = group === 'FM approximation' ? [make('small', { textContent: 'A two-operator copy of the partials: close in character, not exact.' })] : [];
      return make('div', { className: 'morphGroup' }, make('h4', { textContent: group }), make('div', { className: 'morphCols' }, ...rows), ...extra);
    });
    cards.unshift(make('div', { className: 'morphGroup' }, make('h4', { textContent: 'Snapshots' }), xyPad()));
    panel.replaceChildren(head, make('div', { className: 'morphSounds' }, a, b), make('div', { className: 'morphGroups' }, ...cards));
    panel.scrollTop = scroll;
    info();
  }

  function close() { stopPlaying(); panel.hidden = true; showChain(); showRoll(); }

  function open(t) {
    styles();
    if (!panel) {
      panel = make('div', { id: 'morphPanel', hidden: true });
      takeDrop(panel, 'a');
      document.body.append(panel);
      // Undo, automation or another screen may change the settings while this one is up.
      setInterval(() => {
        if (panel.hidden || !track) return;
        if (!state.tracks.includes(track) || track.instrument !== 'Morph') { panel.hidden = true; return; }
        if (track.morph !== shown && !panel.matches(':active')) show();
      }, 400);
    }
    track = t;
    spec();
    for (const which of ['a', 'b']) if (t.morph[which]) need(t.morph[which]);
    panel.hidden = false;
    show();
  }

  function device(t, pick) {
    styles();
    spec(t);
    const s = t.morph;
    if (s.a) need(s.a); // (a saved project's sounds are taken apart again as they are looked at)
    if (s.b) need(s.b);
    const first = ['morph', 'transpose', 'formant', 'noiseLevel', 'transLevel', 'speed'];
    const rows = M.P.filter((p) => first.includes(p.key)).map((p) => row(p, t, true));
    const more = groups().map((group) => {
      const list = M.P.filter((p) => p.group === group && !first.includes(p.key));
      return list.length ? make('details', {}, make('summary', { textContent: group }), ...list.map((p) => row(p, t, true))) : '';
    });
    return make('section', { className: 'device morphCard' }, make('div', { className: 'title', textContent: 'Morph synth' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick),
        make('button', { textContent: 'Open the morph synth', onclick: () => open(t) }),
        make('small', { textContent: s.a ? s.a.name : 'No sound yet: open it and load one.' }), ...rows, ...more));
  }

  $('addMorph').onclick = () => {
    addMidiTrack();
    const t = state.selected;
    t.name = t.name.replace('MIDI', 'Morph');
    t.instrument = 'Morph';
    t.morph = M.fresh();
    t.notes = [];
    lanes();
    showChain();
    showRoll();
    open(t);
  };

  return { current: () => (panel && !panel.hidden ? track : null), device, open, setSound, load };
})();
