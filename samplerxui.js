// The sampler's extras: snapshots of its settings (and which notes play which), a grid that loops
// parts of the recording, randomising and morphing, slices played from their spectrum, and slices
// tuned to one note and given to keys by hand. The grid has nothing of its own to play: its cells are
// ordinary notes (with `cut`, the part they play), so the piano roll and the grid are one thing.
// The engine's side is in samplerfx.js and midi.js.
const SamplerXUI = (() => {
  const LANE = 96; // the looper slices' rows in the piano roll start here
  const COLOURS = ['#ff9d2e', '#b57bff', '#ff5d8f', '#f2d13d', '#4fd08a', '#ff6b4a', '#9aa7ff', '#2fc9b0'];
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (p) => `${NAMES[((p % 12) + 12) % 12]}${Math.floor(p / 12) - 1}`;
  const SCALES = { any: null, major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], pentatonic: [0, 3, 5, 7, 10], octaves: [0] };
  const style = document.createElement('style');
  style.textContent = `
  .sx { display: inline-flex; align-items: center; gap: 2px; }
  .sx button { font-size: 11px; padding: 1px 6px; }
  .sx .shot { border-left: 4px solid var(--shot); }
  .sxBar { display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; grid-column: 2; min-width: 0; }
  .sxGrid { grid-column: 2; display: grid; gap: 1px; user-select: none; }
  .sxGrid button { height: 15px; min-width: 0; padding: 0; border-radius: 2px; font-size: 9px; line-height: 1; border: 1px solid var(--line, #39404d); background: #20242b; }
  .sxGrid { max-height: 64px; overflow-y: auto; grid-auto-rows: 15px; }
  .sxGrid button.label { text-align: left; padding: 0 3px; overflow: hidden; white-space: nowrap; }
  .sxLooper .sxLoops { width: 100%; flex: none; display: block; touch-action: none; border-radius: var(--radius-s); }
  .sxLooper .spLine { display: flex; gap: 10px; }
  .sxLooper.full .sxGrid { max-height: none; flex: 1; align-content: start; grid-auto-rows: 24px; }
  .sxLooper.full .sxLoops { height: 45vh !important; }
  .sxGrid button.beat { background: #2b3038; }
  .sxGrid button.has { background: var(--shot); color: #000; }
  .sxGrid button.sel { outline: 2px solid var(--text, #fff); outline-offset: -2px; }
  .sxGrid button.now { filter: brightness(1.7); border-color: var(--accent); }
  .sxTable { grid-column: 2; max-height: 120px; overflow: auto; font-size: 11px; border-collapse: collapse; }
  .sxTable td, .sxTable th { padding: 1px 6px; text-align: left; }
  .sxTable input { width: 52px; font-size: 11px; }
  .sxCurves { grid-column: 2; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .sxCurves .beatPitch { display: flex; flex-direction: column; gap: 2px; margin: 0; }
  .sxCurves .beatPitch canvas { height: 78px; width: 100%; }
  .sxCurves .beatPitch .bar { flex-wrap: nowrap; gap: 4px; margin: 0; font-size: 11px; white-space: nowrap; }
  .sxCurves .beatPitch .bar button { font-size: 11px; padding: 1px 5px; }
  .sxCurves.full { position: fixed; inset: 8px; z-index: 60; background: var(--panel, #1b1f27); border: 1px solid var(--line, #39404d); border-radius: 8px; padding: 10px; }
  .sxCurves.full .beatPitch { flex: 1; min-height: 0; }
  .sxCurves.full .beatPitch canvas { flex: 1; height: auto; min-height: 0; }
  #rollShots { display: inline-flex; align-items: center; gap: 4px; }
  #rollShots .shot { border-left: 6px solid var(--shot); }`;
  document.head.append(style);

  const kit = () => SimplerUI.kit;
  const F = () => SamplerFx;
  const sampler = (track) => track && track.instrument === 'Sampler' && track.sample;
  const colourOf = (sample, id) => COLOURS[Math.max(0, (sample.shots || []).findIndex((s) => s.id === id)) % COLOURS.length];
  const again = (track) => { kit().again(track); showRoll(); };

  // ------------------------------------------------------------ snapshots

  // Every note says which snapshot it plays; one just made takes the snapshot in use.
  function tag(track) {
    const s = sampler(track);
    if (!s) return;
    // (A note drawn on a looper slice's row is a step like the grid's own.)
    if (s.loops) for (const n of track.notes) if (!n.cut && s.loops.some((l) => n.pitch === LANE + l.id)) n.cut = {};
    if (!s.shots) return;
    for (const n of track.notes) if (n.shot === undefined || !s.shots.some((x) => x.id === n.shot)) n.shot = s.shot;
  }
  function add(track) {
    const s = track.sample;
    if (!s.shots) for (const n of track.notes) n.shot = 1; // what is there already plays the first
    F().addShot(s);
    again(track);
  }
  function use(track, id) {
    if (F().switchShot(track.sample, id)) again(track);
  }
  function remove(track, id) {
    const s = track.sample;
    if (!F().removeShot(s, id)) return;
    for (const n of track.notes) if (n.shot === id) n.shot = s.shot;
    again(track);
  }
  function rename(track, shot, chip) {
    const input = make('input', { value: shot.name, style: 'width:90px;font-size:11px' });
    input.onchange = () => { shot.name = input.value.trim().slice(0, 24) || shot.name; again(track); };
    input.onblur = () => showChain();
    chip.replaceWith(input);
    input.focus();
  }
  function shots(track) {
    const s = sampler(track);
    if (!s) return make('span');
    const list = s.shots || [];
    return make('span', { className: 'sx' }, ...list.flatMap((shot, i) => {
      const chip = kit().button(String(i + 1), () => use(track, shot.id), shot.id === s.shot, `${shot.name} (double-click to rename)`);
      chip.classList.add('shot');
      chip.style.setProperty('--shot', colourOf(s, shot.id));
      chip.ondblclick = () => rename(track, shot, chip);
      return shot.id === s.shot ? [chip, kit().button('×', () => remove(track, shot.id), false, `Delete ${shot.name}; its notes play the one shown next`)] : [chip];
    }), kit().button('+ Snapshot', () => add(track), false, 'Keep these settings, and work on a copy of them'));
  }

  // The piano roll: which colour a note is, and the bar that picks and reassigns.
  let dim = false;
  function tint(track, note) {
    const s = sampler(track);
    if (!s || !s.shots || s.shots.length < 2) return null;
    const id = F().shotId(s, note);
    return { colour: colourOf(s, id), alpha: dim && id !== s.shot ? 0.25 : 1 };
  }
  function roll(track) {
    let bar = document.getElementById('rollShots');
    if (!bar) { bar = make('span', { id: 'rollShots' }); $('rollTitle').after(bar); }
    const s = sampler(track);
    bar.replaceChildren();
    if (!s || !s.shots || s.shots.length < 2) return;
    const tick = make('input', { type: 'checkbox', checked: dim });
    tick.onchange = () => { dim = tick.checked; drawRoll(); };
    bar.append(...s.shots.map((shot) => {
      const chip = kit().button(shot.name, () => use(track, shot.id), shot.id === s.shot, 'New notes play this one');
      chip.classList.add('shot');
      chip.style.setProperty('--shot', colourOf(s, shot.id));
      return chip;
    }), kit().button('Give to selected', () => {
      let count = 0;
      for (const n of track.notes) if (rollPicked.has(n)) { n.shot = s.shot; count++; }
      if (!count) { status('Select some notes first.'); return; }
      again(track);
    }, false, 'The selected notes play the snapshot in use'), make('label', {}, tick, ' Dim others'));
  }

  // ------------------------------------------------------------ the looper

  // A looper slice is any range of the recording, whatever the others cover: sample.loops =
  // [{ id, name, at, end, loop, loopStart, loopEnd, fade }]. Each has a row of the grid and of the
  // piano roll (LANE + id).
  const HUES = ['#ff9d2e', '#b57bff', '#ff5d8f', '#f2d13d', '#4fd08a', '#ff6b4a', '#9aa7ff', '#2fc9b0'];
  const hue = (l) => HUES[l.id % HUES.length];
  const loopsOf = (s) => s.loops || (s.loops = []);
  const loopAt = (s, pitch) => (s.loops || []).find((l) => LANE + l.id === pitch) || null;
  const looperOf = (s) => s.looper || (s.looper = { steps: 16, step: 0.25, swing: 0, block: 0 });
  let picked = null; // { track, id, step }: the slice chosen, and the step if one is
  let wide = false;
  const blockBeats = (L) => L.steps * L.step;
  const startOf = (L, i) => L.block * blockBeats(L) + i * L.step + (i % 2 ? L.swing * L.step * 0.5 : 0);
  // The note in a cell, if any: notes are the truth, the grid only shows them.
  function noteAt(track, L, id, i) {
    const from = startOf(L, i) - L.step * 0.4, to = startOf(L, i) + L.step * 0.4;
    return track.notes.find((n) => n.pitch === LANE + id && n.start >= from && n.start < to);
  }
  function cellNote(track, L, id, i) {
    const n = { pitch: LANE + id, start: startOf(L, i), length: L.step, cut: { seed: i + 1 } };
    const s = track.sample;
    if (s.shots) n.shot = s.shot;
    return n;
  }
  const slice_ = (track) => {
    const list = track.sample.loops || [];
    return (picked && picked.track === track.id && list.find((l) => l.id === picked.id)) || list[0] || null;
  };
  const chosen = (track) => {
    if (!picked || picked.track !== track.id || picked.step === undefined || !track.sample.looper) return null;
    return noteAt(track, looperOf(track.sample), picked.id, picked.step) || null;
  };
  const changedNotes = (track) => { notesChanged(track); window.Undo?.step(); showChain(); showRoll(); };
  const hear = (track, l) => audition(track, LANE + l.id, { pitch: LANE + l.id, cut: { prob: 1 } });

  function addLoop(track, at, end) {
    const list = loopsOf(track.sample);
    let id = 0;
    while (list.some((l) => l.id === id)) id++;
    if (id > 31) { status('32 looper slices is the most.'); return null; }
    const made = { id, name: `Loop ${id + 1}`, at, end, loop: 1, loopStart: 0, loopEnd: 1, fade: 5 };
    list.push(made);
    picked = { track: track.id, id };
    return made;
  }
  function removeLoop(track, l) {
    const s = track.sample;
    s.loops = s.loops.filter((x) => x !== l);
    track.notes = track.notes.filter((n) => n.pitch !== LANE + l.id);
    picked = null;
    changedNotes(track);
  }
  // Steps made by the first looper (a part named on each note) become slices of their own.
  function adopt(track) {
    const s = track.sample;
    if (s.loops) return;
    const made = new Map();
    for (const n of track.notes) {
      if (!n.cut || n.cut.at === undefined) continue;
      const key = `${n.cut.at} ${n.cut.len} ${n.cut.loop ? 1 : 0}`;
      if (!made.has(key)) {
        const l = addLoop(track, n.cut.at, Math.min(1, n.cut.at + (n.cut.len || 0.1)));
        if (!l) break;
        l.loop = n.cut.loop ? 1 : 0;
        made.set(key, l);
      }
      n.pitch = LANE + made.get(key).id;
      delete n.cut.at;
      delete n.cut.len;
      delete n.cut.loop;
    }
    loopsOf(s);
    if (made.size) notesChanged(track);
  }

  // The recording with a lane above it for each slice. Dragging on the recording makes a slice; a
  // bar or an edge of the chosen one is dragged to move or resize it.
  function picture(track) {
    const s = track.sample, list = s.loops, LANEH = 11, WAVE = 52;
    const height = list.length * LANEH + WAVE;
    const canvas = make('canvas', { className: 'sxLoops', tabIndex: 0, title: 'Drag on the recording for a new slice (they may overlap). Drag a bar to move it, its ends to resize it. Double-click a bar to name it. Delete or right-click removes it.' });
    canvas.style.height = `${height}px`;
    const paint = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight, d = window.devicePixelRatio || 1;
      if (!w) return;
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
      const g = canvas.getContext('2d');
      g.scale(d, d);
      const top = list.length * LANEH, now = slice_(track), mid = top + (h - top) / 2;
      g.fillStyle = '#12151b';
      g.fillRect(0, 0, w, h);
      if (now) {
        g.fillStyle = `${hue(now)}40`;
        g.fillRect(now.at * w, top, (now.end - now.at) * w, h - top);
      }
      let peak = 0.05;
      for (let i = 0; i < s.data.length; i += 11) peak = Math.max(peak, Math.abs(s.data[i]));
      g.fillStyle = Theme.name === 'light' ? 'rgba(120, 230, 160, .9)' : '#4cc2ff';
      for (let x = 0; x < w; x++) {
        let tall = 0;
        for (let i = Math.floor((x * s.data.length) / w), end = Math.floor(((x + 1) * s.data.length) / w); i <= end && i < s.data.length; i++) tall = Math.max(tall, Math.abs(s.data[i]));
        const half = (tall / peak) * ((h - top) / 2 - 1);
        g.fillRect(x, mid - half, 1, Math.max(1, half * 2));
      }
      g.font = '9px system-ui';
      list.forEach((l, i) => {
        const x = l.at * w, len = Math.max(3, (l.end - l.at) * w);
        g.fillStyle = hue(l);
        g.globalAlpha = l === now ? 1 : 0.6;
        g.fillRect(x, i * LANEH + 1, len, LANEH - 2);
        g.globalAlpha = 1;
        g.fillStyle = '#000';
        g.fillText(`${l.loop ? '⟳ ' : '→ '}${l.name}`, x + 3, i * LANEH + LANEH - 2.5);
        if (l === now) {
          g.strokeStyle = '#fff';
          g.strokeRect(x + 0.5, i * LANEH + 1.5, len - 1, LANEH - 3);
          g.fillStyle = hue(l);
          g.fillRect(x, top, 1.5, h - top);
          g.fillRect(l.end * w - 1.5, top, 1.5, h - top);
          // Where it goes round.
          if (l.loop) {
            g.fillStyle = '#fff';
            for (const f of [l.loopStart, l.loopEnd]) g.fillRect((l.at + (l.end - l.at) * f) * w - 0.5, h - 8, 1, 8);
          }
        }
      });
    };
    const place = (e) => {
      const r = canvas.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = ((e.clientY - r.top) * canvas.clientHeight) / r.height;
      return { x: Math.max(0, Math.min(1, x)), y, near: 6 / r.width, lane: Math.floor(y / LANEH) };
    };
    canvas.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      canvas.focus({ preventScroll: true });
      const p = place(down), now = slice_(track);
      let l = list[p.lane] || null, part = null;
      const edgeOf = (x) => x && (Math.abs(p.x - x.at) < p.near ? 'at' : Math.abs(p.x - x.end) < p.near ? 'end' : null);
      if (l) part = edgeOf(l) || (p.x > l.at && p.x < l.end ? 'move' : null);
      else if (p.lane >= list.length) { l = now; part = edgeOf(l); if (!part) l = null; }
      if (p.lane < list.length && !part) return;
      const from = p.x, was = l ? { at: l.at, end: l.end } : null;
      let moved = false, made = false;
      if (l) picked = { track: track.id, id: l.id };
      const move = (e) => {
        const q = place(e);
        if (!moved && Math.abs(e.clientX - down.clientX) < 3) return;
        moved = true;
        if (!l) {
          l = addLoop(track, Math.min(from, q.x), Math.max(from, q.x, from + 0.002));
          if (!l) return;
          made = true;
          part = 'new';
        }
        if (part === 'new') { l.at = Math.min(from, q.x); l.end = Math.max(from, q.x, l.at + 0.002); }
        else if (part === 'at') l.at = Math.min(q.x, l.end - 0.002);
        else if (part === 'end') l.end = Math.max(q.x, l.at + 0.002);
        else {
          const len = was.end - was.at;
          l.at = Math.max(0, Math.min(1 - len, was.at + q.x - from));
          l.end = l.at + len;
        }
        paint();
        instrumentMoved(track, LANE + l.id);
      };
      canvas.setPointerCapture(down.pointerId);
      canvas.onpointermove = move;
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        if (made || moved) { changedNotes(track); if (l) hear(track, l); }
        else if (l) { hear(track, l); if (!now || now !== l) showChain(); }
      };
    };
    canvas.ondblclick = (e) => {
      const l = list[place(e).lane];
      if (l) rename(track, l);
    };
    canvas.oncontextmenu = (e) => {
      e.preventDefault();
      const p = place(e), l = list[p.lane] || (p.lane >= list.length && slice_(track));
      if (l) removeLoop(track, l);
    };
    canvas.onkeydown = (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault();
      e.stopPropagation();
      const l = slice_(track);
      if (l) removeLoop(track, l);
    };
    requestAnimationFrame(paint);
    new ResizeObserver(paint).observe(canvas);
    return { canvas, paint };
  }
  function rename(track, l) {
    const name = window.prompt('Name of this looper slice', l.name);
    if (name === null) return;
    l.name = name.trim().slice(0, 20) || l.name;
    changedNotes(track);
  }

  function clickCell(track, l, i, erase) {
    const L = looperOf(track.sample), n = noteAt(track, L, l.id, i);
    const mine = picked && picked.track === track.id && picked.id === l.id && picked.step === i;
    picked = { track: track.id, id: l.id, step: i };
    if (n && (erase || mine)) track.notes.splice(track.notes.indexOf(n), 1);
    else if (!n && !erase) { track.notes.push(cellNote(track, L, l.id, i)); hear(track, l); }
    changedNotes(track);
  }

  // Changing the shape of the grid takes the notes of the bar on show with it.
  function reshape(track, change) {
    const L = looperOf(track.sample), cells = [];
    for (const l of loopsOf(track.sample)) for (let i = 0; i < L.steps; i++) { const n = noteAt(track, L, l.id, i); if (n) cells.push([n, i]); }
    const was = L.step;
    change(L);
    for (const [n, i] of cells) {
      if (i >= L.steps) continue;
      n.start = startOf(L, i);
      n.length *= L.step / was;
    }
    changedNotes(track);
  }
  function copyOn(track) {
    const L = looperOf(track.sample), size = blockBeats(L), from = L.block * size;
    const here = track.notes.filter((n) => n.cut && n.start >= from - 1e-6 && n.start < from + size - 1e-6);
    if (!here.length) { status('This bar of the grid is empty.'); return; }
    track.notes = track.notes.filter((n) => !(n.cut && n.start >= from + size - 1e-6 && n.start < from + 2 * size - 1e-6));
    track.notes.push(...here.map((n) => ({ ...n, start: n.start + size, cut: { ...n.cut } })));
    L.block++;
    changedNotes(track);
  }

  // The chosen slice's own settings, then the chosen step's.
  function loopKnobs(track, l, paint) {
    const knob = (label, key, min, max, step, home, show) => kit().knob(track, label, { get: () => l[key] ?? home, set: (v) => { l[key] = v; paint(); }, min, max, step, home, show });
    const ms = (v) => `${Math.round(v * ((track.sample.data.length * 1000) / track.sample.sr))}ms`, pc = (v) => `${Math.round(v * 100)}%`;
    const name = kit().button(l.name, () => rename(track, l), false, 'Rename');
    name.style.borderLeft = `6px solid ${hue(l)}`;
    return make('div', { className: 'spGroup' }, name,
      kit().button(l.loop ? '⟳ Loop' : '→ One shot', () => { l.loop = l.loop ? 0 : 1; changedNotes(track); hear(track, l); }, !!l.loop, 'One shot plays the range through; Loop goes round for as long as the step or note'),
      knob('Start', 'at', 0, 0.999, 0.001, 0, ms), knob('End', 'end', 0.002, 1, 0.001, 1, ms),
      ...(l.loop ? [knob('Loop in', 'loopStart', 0, 0.98, 0.01, 0, pc), knob('Loop out', 'loopEnd', 0.02, 1, 0.01, 1, pc), knob('Xfade', 'fade', 0, 500, 1, 5, (v) => `${v}ms`)] : []),
      kit().button('▶', () => hear(track, l), false, 'Play'),
      kit().button('×', () => removeLoop(track, l), false, 'Delete this slice and its steps'));
  }
  function cellKnobs(track, n) {
    const L = looperOf(track.sample), k = n.cut || (n.cut = {});
    const knob = (label, get, set, min, max, step, home, show) => kit().knob(track, label, { get, set, min, max, step, home, show });
    const of = (label, key, min, max, step, home, show) => knob(label, () => k[key] ?? home, (v) => { k[key] = v; }, min, max, step, home, show);
    return make('div', { className: 'spGroup' }, make('b', { textContent: 'Step' }),
      knob('Steps', () => Math.round((n.length / L.step) * 4) / 4, (v) => { n.length = v * L.step; }, 0.25, L.steps, 0.25, 1, (v) => String(v)),
      of('Pitch', 'semis', -24, 24, 1, 0, (v) => `${v > 0 ? '+' : ''}${v}`),
      of('Level', 'db', -36, 12, 0.5, 0, (v) => `${v}dB`),
      of('Pan', 'pan', -1, 1, 0.05, 0, (v) => (v ? `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}` : 'C')),
      of('Decay', 'decay', 0, 2, 0.01, 0, (v) => (v ? `${Math.round(v * 1000)}ms` : 'off')),
      of('Chance', 'prob', 0, 1, 0.05, 1, (v) => `${Math.round(v * 100)}%`),
      of('Repeat', 'rep', 1, 8, 1, 1, (v) => `×${v}`),
      kit().pick('', k.dir || 0, [[0, '→'], [1, '←'], [2, '↔']], (v) => { k.dir = Number(v); changedNotes(track); }, 'Direction'),
      kit().button('🔒', () => { k.lock = !k.lock; changedNotes(track); }, !!k.lock, 'Randomising leaves a locked step alone'));
  }

  function looper(track) {
    const s = track.sample;
    adopt(track);
    const L = looperOf(s), n = chosen(track), now = slice_(track);
    const number = (value, options, apply, title) => kit().pick('', value, options, (v) => reshape(track, (x) => apply(x, Number(v))), title);
    const bar = make('div', { className: 'sxBar' },
      kit().button('+ Slice', () => { const l = addLoop(track, 0, 0.25); if (l) changedNotes(track); }, false, 'Or drag on the recording'),
      number(L.steps, [8, 12, 16, 24, 32].map((v) => [v, `${v} steps`]), (x, v) => { x.steps = v; }),
      number(L.step, [[0.125, '1/32'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.5, '1/8'], [1, '1/4']], (x, v) => { x.step = v; }),
      number(L.swing, [0, 0.2, 0.33, 0.5, 0.66].map((v) => [v, `swing ${Math.round(v * 100)}%`]), (x, v) => { x.swing = v; }),
      kit().button('‹', () => { L.block = Math.max(0, L.block - 1); showChain(); }, false, 'The pattern before'),
      make('span', { textContent: `Pattern ${L.block + 1}` }),
      kit().button('›', () => { L.block++; showChain(); }, false, 'The pattern after (each is the next stretch of the song)'),
      kit().button('Copy on', () => copyOn(track), false, 'Copy this pattern over the next one and show it'),
      ...randomiser(track, 'grid'),
      kit().button(wide ? 'Smaller' : 'Full screen', () => { wide = !wide; showChain(); }, wide));
    const view = picture(track);
    const grid = make('div', { className: 'sxGrid' });
    grid.style.gridTemplateColumns = `90px repeat(${L.steps}, 1fr)`;
    for (const l of s.loops) {
      const label = make('button', { textContent: l.name, className: 'label', onclick: () => { picked = { track: track.id, id: l.id }; hear(track, l); showChain(); } });
      label.style.borderLeft = `5px solid ${hue(l)}`;
      grid.append(label);
      for (let i = 0; i < L.steps; i++) {
        const note = noteAt(track, L, l.id, i);
        const cell = make('button', { className: `${Math.floor((i * L.step) + 1e-6) % 2 ? 'beat' : ''}${note ? ' has' : ''}`, title: `${l.name}, step ${i + 1}: click to add or choose, click again or right-click to clear` });
        if (note) {
          cell.style.setProperty('--shot', s.shots ? colourOf(s, F().shotId(s, note)) : hue(l));
          cell.textContent = ['', '←', '↔'][note.cut?.dir || 0];
        }
        if (n && note === n) cell.classList.add('sel');
        cell.dataset.step = i;
        cell.onclick = () => clickCell(track, l, i, false);
        cell.oncontextmenu = (e) => { e.preventDefault(); clickCell(track, l, i, true); };
        grid.append(cell);
      }
    }
    follow(track, grid);
    const below = now ? [loopKnobs(track, now, view.paint), ...(n ? [cellKnobs(track, n)] : [])]
      : [make('span', { textContent: 'Drag on the recording to make a slice: any range, over others if you like.' })];
    return make('div', { className: `sxCurves sxLooper${wide ? ' full' : ''}` }, bar, view.canvas, grid, make('div', { className: 'spLine' }, ...below));
  }

  // The step being played is lit.
  function follow(track, grid) {
    let last = -1;
    const tick = () => {
      if (!grid.isConnected) return;
      const L = looperOf(track.sample);
      let step = -2;
      if (source) {
        const into = sampleToBeats(position()) - L.block * blockBeats(L);
        if (into >= 0 && into < blockBeats(L)) step = Math.floor(into / L.step);
      }
      if (step !== last) {
        last = step;
        for (const c of grid.children) c.classList.toggle('now', c.dataset.step !== undefined && Number(c.dataset.step) === step);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------ randomise and morph

  const dice = { steps: false, pitch: true, start: true, play: true, shape: true, mix: false, amount: 0.5, scale: 'minor', seed: 1 };
  let showing = false;
  function random(seed) {
    let a = (seed * 2654435761) >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pitched(r, scale, amount) {
    const reach = Math.max(1, Math.round(12 * amount)), list = [];
    for (let v = -reach; v <= reach; v++) if (!SCALES[scale] || SCALES[scale].includes(((v % 12) + 12) % 12)) list.push(v);
    return list.length ? list[Math.floor(r() * list.length)] : 0;
  }
  // One set of per-part settings (a step's `cut`, or a slice's `per`), thrown again.
  function throwOne(r, set, gridStep) {
    const a = dice.amount, out = { ...set };
    const maybe = () => r() < a;
    if (dice.pitch && maybe()) out.semis = pitched(r, dice.scale, a);
    if (dice.play) {
      if (gridStep !== undefined) out.dir = maybe() ? Math.floor(r() * 3) : 0;
      else {
        out.loop = maybe() && r() < 0.5 ? 1 : 0; out.reverse = maybe() && r() < 0.4 ? 1 : 0; out.pingpong = !out.reverse && maybe() && r() < 0.3 ? 1 : 0; }
    }
    if (dice.shape && maybe()) {
      out.decay = Math.round((0.05 + r() * 0.6) * 100) / 100;
      if (gridStep === undefined) { out.sustain = 0; out.attack = Math.round(r() * r() * 60) / 1000; }
    }
    if (dice.mix && maybe()) {
      out.pan = Math.round((r() * 2 - 1) * a * 20) / 20;
      if (gridStep !== undefined) out.db = Math.round((r() - 0.7) * 12 * a * 2) / 2;
      else out.volDb = Math.round((r() - 0.7) * 12 * a * 2) / 2;
    }
    return out;
  }
  const cellsOf = (track, L) => {
    const cells = {};
    for (const { id } of loopsOf(track.sample)) for (let i = 0; i < L.steps; i++) { const n = noteAt(track, L, id, i); if (n) cells[`${id}:${i}`] = n; }
    return cells;
  };
  function throwGrid(track, r) {
    const L = looperOf(track.sample), was = cellsOf(track, L), now = {};
    for (const [key, n] of Object.entries(was)) now[key] = n.cut?.lock ? n : { ...n, cut: throwOne(r, n.cut || {}, L.steps) };
    // New steps too, each on any slice's row, thicker on the beats.
    const list = loopsOf(track.sample);
    if (list.length && (dice.steps || !Object.keys(was).length)) {
      for (const key of Object.keys(now)) if (!now[key].cut?.lock) delete now[key];
      for (let i = 0; i < L.steps; i++) {
        if (r() >= (i % 4 === 0 ? 0.9 : 0.15 + dice.amount * 0.5)) continue;
        const { id } = list[Math.floor(r() * list.length)], key = `${id}:${i}`;
        if (now[key]) continue;
        const n = cellNote(track, L, id, i);
        now[key] = { ...n, cut: throwOne(r, n.cut, L.steps) };
      }
    }
    return { was, now };
  }
  function putCells(track, cells) {
    const L = looperOf(track.sample), old = new Set(Object.values(cellsOf(track, L)));
    track.notes = track.notes.filter((n) => !old.has(n));
    track.notes.push(...Object.values(cells).filter(Boolean).map((n) => ({ ...n, cut: { ...n.cut } })));
  }
  function randomise(track, what) {
    const s = track.sample, r = random(dice.seed++);
    if (what === 'grid') {
      const { was, now } = throwGrid(track, r);
      s.morph = { what, a: F().copy(was), b: F().copy(now), t: 1, block: looperOf(s).block };
      putCells(track, now);
      changedNotes(track);
    } else {
      const count = s.slices.length - 1, was = [], now = [];
      for (let n = 0; n < count; n++) {
        was[n] = { ...(s.per || [])[n] };
        now[n] = was[n].lock ? was[n] : throwOne(r, was[n]);
      }
      s.morph = { what, a: F().copy(was), b: F().copy(now), t: 1 };
      s.per = now;
      again(track);
    }
  }
  function morph(track, t) {
    const s = track.sample, m = s.morph;
    if (!m) return;
    m.t = t;
    // (A setting one side lacks is what it is when unset.)
    const homes = { semis: 0, loop: 0, dir: 0, reverse: 0, pingpong: 0, decay: 0, fade: 5, attack: 0, sustain: 1, pan: 0, db: 0, volDb: 0 };
    const filled = (x, y) => { const out = { ...x }; for (const k of Object.keys(y || {})) if (out[k] === undefined && k in homes) out[k] = homes[k]; return out; };
    if (m.what === 'grid') {
      if (m.block !== looperOf(s).block) { status('Show the pattern that was randomised to morph it.'); return; }
      const now = {};
      for (const key of new Set([...Object.keys(m.a), ...Object.keys(m.b)])) {
        const a = m.a[key], b = m.b[key];
        now[key] = a && b ? F().between({ ...a, cut: filled(a.cut, b.cut) }, { ...b, cut: filled(b.cut, a.cut) }, t, key) : F().between(a, b, t, key);
        if (now[key]?.cut) now[key].cut.dir = Math.round(now[key].cut.dir || 0);
      }
      putCells(track, now);
    } else s.per = m.a.map((a, i) => F().between(filled(a, m.b[i]), filled(m.b[i], a), t, `per${i}`));
  }
  function randomiser(track, what) {
    const s = track.sample;
    const panel = kit().more(`random-${what}`, 'Randomise, and morph between before and after', () => {
      const tick = (key, label) => {
        const box = make('input', { type: 'checkbox', checked: dice[key] });
        box.onchange = () => { dice[key] = box.checked; };
        return make('label', { className: 'inline' }, box, ` ${label}`);
      };
      const amount = make('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: dice.amount, title: 'How much' });
      amount.dataset.plain = '';
      amount.onchange = () => { dice.amount = Number(amount.value); };
      return [...(what === 'grid' ? [tick('steps', 'Which steps')] : []), tick('pitch', 'Pitch'), tick('play', what === 'grid' ? 'Direction' : 'Loop / direction'), tick('shape', 'Attack / decay'), tick('mix', 'Level / pan'),
        make('label', { className: 'inline' }, make('span', { textContent: 'Amount' }), amount),
        kit().pick('', dice.scale, Object.keys(SCALES).map((v) => [v, v]), (v) => { dice.scale = v; }, 'Pitches are kept to this scale'),
        ...(what === 'slice' ? [kit().button((s.per || [])[s.sel || 0]?.lock ? 'Slice locked' : 'Lock slice', () => { (s.per || (s.per = []))[s.sel || 0] = { ...s.per[s.sel || 0], lock: !s.per[s.sel || 0]?.lock }; again(track); }, !!(s.per || [])[s.sel || 0]?.lock, 'Randomising leaves the chosen slice alone')] : [])];
    }, 'Options ');
    const slide = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: s.morph && s.morph.what === what ? s.morph.t : 1, disabled: !(s.morph && s.morph.what === what), title: 'Morph: left is before randomising, right is after' });
    slide.dataset.plain = '';
    slide.style.width = '70px';
    slide.oninput = () => { morph(track, Number(slide.value)); notesChanged(track); };
    slide.onchange = () => { window.Undo?.step(); showChain(); showRoll(); };
    return [kit().button('🎲 Randomise', () => randomise(track, what), false, 'Throw the chosen settings again'), ...panel, slide];
  }

  // ------------------------------------------------------------ spectral slices, and slices as notes

  function spectralKnobs(track) {
    const s = track.sample, n = s.sel || 0;
    const set = () => ((s.spec.per || (s.spec.per = []))[n] || (s.spec.per[n] = {}));
    const of = (label, key, min, max, step, home, show) => kit().knob(track, label, { get: () => (s.spec.per || [])[n]?.[key] ?? home, set: (v) => { set()[key] = v; }, min, max, step, home, show });
    const loop = !!(s.spec.per || [])[n]?.loop;
    return [make('b', { textContent: `Slice ${n + 1}` }),
      of('Pitch', 'semis', -36, 36, 0.1, 0, (v) => v.toFixed(1)),
      of('Speed', 'speed', -2, 2, 0.01, 1, (v) => `×${v.toFixed(2)}`),
      of('Position', 'position', 0, 1, 0.01, 0, (v) => `${Math.round(v * 100)}%`),
      of('Blur', 'blur', 0, 1, 0.01, 0, (v) => `${Math.round(v * 100)}%`),
      of('Tilt', 'tilt', -12, 12, 0.5, 0, (v) => `${v}dB`),
      of('Level', 'db', -36, 12, 0.5, 0, (v) => `${v}dB`),
      kit().button('Loop', () => { set().loop = !loop; again(track); }, loop, 'Go round for as long as the note')];
  }

  // Each slice's own pitch is found, and it is tuned to the note chosen.
  let target = 60, learning = null;
  const found = new WeakMap(); // sample -> the pitch of each slice, or null where none was heard
  function tune(track) {
    const s = track.sample, list = [];
    for (const { n, at: [a, b] } of F().ordered(s)) {
      const p = SamplePlay.detectPitch(s.data.subarray(Math.floor(a * s.data.length), Math.ceil(b * s.data.length)), s.sr);
      list[n] = p ? p.note + p.cents / 100 : null;
      if (list[n] !== null) (s.per || (s.per = []))[n] = { ...s.per[n], semis: Math.round((target - list[n]) * 100) / 100 };
    }
    found.set(s, list);
    const missed = list.filter((v) => v === null).length;
    status(`Slices tuned to ${noteName(target)}${missed ? `; ${missed} had no clear pitch and were left as they are` : ''}.`);
    again(track);
  }
  function mapOf(s) {
    if (!s.map) s.map = F().ordered(s).map(({ n }) => ({ n, low: Midi.SLICE_BASE + n, high: Midi.SLICE_BASE + n, root: Midi.SLICE_BASE + n }));
    return s.map;
  }
  function assign(track, entry, low, high = low) {
    entry.low = Math.max(0, Math.min(127, low));
    entry.high = Math.max(entry.low, Math.min(127, high));
    entry.root = entry.low;
    again(track);
  }
  // A key was played: one being learnt takes it.
  function heardKey(pitch) {
    if (!learning) return;
    const { track, entry } = learning;
    learning = null;
    assign(track, entry, pitch);
  }
  function noteMap(track) {
    const s = track.sample, pitches = found.get(s) || [];
    const number = (value, apply) => {
      const input = make('input', { type: 'number', min: 0, max: 127, value });
      input.dataset.plain = '';
      input.onchange = () => apply(Number(input.value));
      return input;
    };
    const rows = mapOf(s).map((e) => make('tr', {}, make('td', { textContent: `Slice ${e.n + 1}` }),
      make('td', { textContent: pitches[e.n] === null ? 'unpitched' : pitches[e.n] === undefined ? '' : noteName(Math.round(pitches[e.n])) }),
      make('td', {}, number(e.low, (v) => assign(track, e, v, Math.max(v, e.high))), ` ${noteName(e.low)}`),
      make('td', {}, number(e.high, (v) => assign(track, e, e.low, v)), ` ${noteName(e.high)}`),
      make('td', {}, kit().button(learning && learning.entry === e ? 'Play a key…' : 'Learn', () => { learning = { track, entry: e }; showChain(); }, learning?.entry === e))));
    return make('table', { className: 'sxTable' }, make('tr', {}, ...['Slice', 'Heard', 'From key', 'To key', ''].map((t) => make('th', { textContent: t }))), ...rows);
  }

  // More for the chosen slice, under the Slice mode's line.
  function sliceTools(track) {
    const s = track.sample, spectral = !!(s.spec && s.spec.on);
    return [
      kit().button('Spectral', () => { s.spec = { per: [], ...s.spec, on: !spectral }; again(track); }, spectral, 'Play each slice from its spectrum, with pitch and speed apart; off plays the recording as before'),
      ...kit().more('tune', 'Tune every slice to one note, and choose which keys play which', () => [
        kit().pick('Note', target, Array.from({ length: 49 }, (_, i) => [36 + i, noteName(36 + i)]), (v) => { target = Number(v); }),
        kit().button('Tune slices', () => tune(track), false, 'Find each slice’s pitch and retune it to this note'),
        ...(s.map ? [kit().button('Keys as before', () => { delete s.map; again(track); }, false, 'Each slice back on its own row')] : []),
        noteMap(track)], 'To notes '),
      ...randomiser(track, 'slice'),
    ];
  }
  const spectralGroup = (track) => make('div', { className: 'spGroup' }, ...spectralKnobs(track));

  // The roll's rows: the grid's, when it is in use; and keys given to slices by hand.
  const laned = (track) => !!sampler(track)?.loops?.length;
  function rows(track, list) {
    const s = sampler(track);
    if (!s) return list;
    let out = list;
    if (s.map && s.slices) {
      const keys = new Set();
      for (const e of s.map) for (let p = e.low; p <= e.high; p++) keys.add(p);
      out = [...keys].sort((a, b) => b - a);
    }
    if (!laned(track)) return out;
    const own = s.loops.map((l) => LANE + l.id).sort((a, b) => b - a);
    return [...own, ...out.filter((p) => !own.includes(p))];
  }
  function name(track, pitch) {
    const s = sampler(track);
    if (!s) return null;
    const loop = loopAt(s, pitch);
    if (loop) return loop.name;
    const e = s.map && s.map.find((x) => pitch >= x.low && pitch <= x.high);
    return e ? `Slice ${e.n + 1} ${noteName(pitch)}` : null;
  }

  // ------------------------------------------------------------ curves drawn over the recording

  let curve = null, scope = 'slice', full = false; // which is being drawn, and for what
  const TARGETS = () => ({
    amp: PitchUI.LEVEL,
    pitch: { name: 'Pitch', unit: 'st', reach: 24, most: 96, depth: 7, swing: 48 },
    cutoff: { name: 'Cutoff', unit: 'oct', reach: 4, most: 10, depth: 1, swing: 6 },
    res: { name: 'Resonance', unit: '', min: -1, most: 1, reach: 1, depth: 0.25, swing: 1, step: 0.01 },
    pan: { name: 'Pan', unit: '', min: -1, most: 1, reach: 1, depth: 0.5, swing: 1, step: 0.01 },
  });
  const CURVE_NAMES = [['amp', 'Amplitude'], ['pitch', 'Pitch'], ['cutoff', 'Cutoff'], ['res', 'Resonance'], ['pan', 'Pan']];
  const drawing = (s) => !!curve && s.slicing !== 'pads';

  function curveOpen(track) {
    return kit().button('✎ Curves', () => { curve = 'amp'; showChain(); }, false, 'Draw the envelope and other curves over the waveform');
  }

  // The chosen curve's editor, with the part of the recording it runs over behind it.
  function curves(track) {
    const s = track.sample;
    if (!drawing(s)) return null;
    const sliced_ = !!s.slices, mine = sliced_ && scope === 'slice', n = s.sel || 0;
    const span = (mine && F().span(s, n)) || (sliced_ ? [0, 1] : [s.start ?? 0, s.end ?? 1]);
    const a = Math.floor(span[0] * s.data.length), long = Math.max(1, ((span[1] - span[0]) * s.data.length * 1000) / s.sr);
    const holder = () => (mine ? (s.per || (s.per = []))[n] || (s.per[n] = {}) : s);
    const read = () => (mine ? (s.per || [])[n] : s);
    const stored = () => (curve === 'amp' ? read()?.env : read()?.curves?.[curve]);
    const store = (points) => {
      const h = holder();
      if (curve === 'amp') { if (points) h.env = points; else delete h.env; return; }
      if (points) (h.curves || (h.curves = {}))[curve] = points;
      else if (h.curves) { delete h.curves[curve]; if (!Object.keys(h.curves).length) delete h.curves; }
    };
    // What is there before anything is drawn: the knobs' envelope, or a flat line at nothing.
    const start = () => {
      if (curve !== 'amp') return [[0, 0, 0], [Math.round(long), 0, 0]];
      const att = Math.min(long / 2, Math.max(1, (s.attack ?? 0.002) * 1000)), out = [[0, 0, 0], [att, 1, 0]], sus = s.sustain ?? 1;
      if (sus < 1) out.push([Math.min(long - 1, att + (s.decay ?? 0.6) * 1000), sus, 0]);
      return [...out, [Math.round(long), sus, 0]];
    };
    const note = mine ? Midi.SLICE_BASE + n : s.slices ? Midi.SLICE_BASE : s.root;
    const underlay = (g, w, h, view) => {
      const d = s.data, per = (view.span * s.sr) / 1000 / Math.max(1, w - 16);
      let peak = 0.05;
      for (let i = a; i < Math.min(d.length, a + (long * s.sr) / 1000); i += 7) peak = Math.max(peak, Math.abs(d[i]));
      g.fillStyle = Theme.name === 'light' ? 'rgba(120, 230, 160, .55)' : 'rgba(76, 194, 255, .38)';
      for (let x = 8; x < w - 8; x++) {
        const from = a + Math.floor((view.from * s.sr) / 1000 + (x - 8) * per);
        if (from >= d.length || (from - a) * 1000 / s.sr > long) break;
        let tall = 0;
        for (let i = from, end = Math.min(d.length, from + Math.max(1, Math.ceil(per))); i < end; i++) tall = Math.max(tall, Math.abs(d[i]));
        const half = (tall / peak) * (h / 2 - 14);
        g.fillRect(x, h / 2 - half, 1, Math.max(1, half * 2));
      }
    };
    const editor = PitchUI.editor({
      target: TARGETS()[curve], key: `sampler:${track.id}:${curve}:${mine ? n : 'all'}`, compact: true, title: '', bpm: () => grid().bpm,
      end: () => Math.max(long, ...(stored() || []).map((p) => p[0])), underlay,
      get: () => (stored() || start()).map((p) => p.slice()),
      set: (points) => { store(points); instrumentMoved(track, note); },
      done: () => { kit().again(track); },
      reset: () => { store(null); kit().again(track); },
      extra: [],
    });
    const picks = make('div', { className: 'sxBar' },
      ...CURVE_NAMES.map(([key, label]) => kit().button(`${label}${(key === 'amp' ? read()?.env : read()?.curves?.[key]) ? ' •' : ''}`, () => { curve = key; showChain(); }, curve === key)),
      ...(sliced_ ? [kit().button(`Slice ${n + 1}`, () => { scope = 'slice'; showChain(); }, mine, 'The curve of the chosen slice'), kit().button('All slices', () => { scope = 'all'; showChain(); }, !mine, 'One curve for every slice without its own'),
        kit().button('‹', () => step_(-1), false, 'The slice before'), kit().button('›', () => step_(1), false, 'The slice after')] : []),
      kit().button(full ? 'Smaller' : 'Full screen', () => { full = !full; showChain(); }, full),
      kit().button('Close', () => { curve = null; full = false; showChain(); }));
    function step_(by) {
      const list = F().ordered(s), i = list.findIndex((o) => o.n === n);
      s.sel = list[(i + by + list.length) % list.length].n;
      scope = 'slice';
      showChain();
    }
    return make('div', { className: `sxCurves${full ? ' full' : ''}` }, picks, editor);
  }

  return { curves, curveOpen, LANE, tag, shots, tint, roll, looper, sliceTools, spectralGroup, heardKey, rows, name };
})();
