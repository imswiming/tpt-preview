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
  .sxGrid { grid-template-rows: repeat(var(--rows), minmax(17px, 1fr)); flex: 1 1 0; min-height: calc(var(--rows) * 18px); max-height: calc(var(--rows) * 31px); }
  .sxGrid button { height: auto; }
  #dock#dock:has(.device.simpler .sxLooper:not(.full)) { min-height: min(var(--loopNeed, 312px), 72vh); overflow-y: auto; }
  .device.sampler.simpler:has(.sxLooper) { min-height: max-content; }
  .device.sampler.simpler > .body.spBody:has(.sxLooper) { display: flex; flex-direction: column; overflow: visible; }
  .sp:has(> .sxLooper) { flex: 1 0 auto; grid-template-rows: 1fr; }
  .sxLooper .sxBar, .sxLooper .spLine { flex: none; }
  .sxHead { display: flex; gap: 1px; min-width: 0; border-left: 5px solid var(--shot); }
  .sxHead.on { outline: 1px solid var(--shot); }
  .sxGrid .sxHead button { flex: none; width: 17px; }
  .sxGrid .sxHead button.label { flex: 1; width: 0; text-align: left; padding: 0 3px; overflow: hidden; white-space: nowrap; }
  .sxGrid .sxHead button.muted { background: var(--accent); color: #000; }
  .sxLooper .sxLoops { width: 100%; height: 74px; flex: none; display: block; touch-action: none; border-radius: var(--radius-s); }
  .sxLooper .spLine { display: flex; gap: 10px; }
  .modMenu, .modGhost { z-index: 75; }
  .sxLooper.full { overflow-y: auto; }
  .sxLooper.full .sxGrid { flex: 1 1 0; min-height: calc(var(--rows) * 13px); max-height: none; grid-template-rows: repeat(var(--rows), minmax(12px, 1fr)); }
  .sxLooper.full .sxLoops { height: 28vh; }
  .sxGrid button.beat { background: #2b3038; }
  .sxGrid button.has { background: var(--shot); color: #000; }
  .sxGrid button.hit { position: relative; z-index: 1; justify-self: start; min-width: 6px; touch-action: none; cursor: grab; }
  .sxGrid button.hit::after { content: ''; position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: ew-resize; border-right: 2px solid rgba(0, 0, 0, .55); }
  .sxGrid .sxOwn { position: absolute; left: 1px; top: 0; font-size: 11px; line-height: 13px; padding: 0 2px; border-radius: 3px; background: #000a; color: #fff; cursor: pointer; }
  .sxGrid.long { overflow-x: auto; justify-content: start; }
  .sxGrid.long .sxHead { position: sticky; left: 0; z-index: 3; background: var(--panel, #1b1f27); }
  .sxBar button.sxRec.on { background: #d63a3a; color: #fff; }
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
  // [{ id, name, at, end, loop, loopStart, loopEnd, fade, semis, db, pan, decay, prob, rep, dir, mute,
  // lock }]. Each is a row of the grid and of the piano roll (LANE + id); the steps only place hits.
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
    return track.notes.find((n) => n.pitch === LANE + id && Math.floor((n.start - L.block * blockBeats(L)) / L.step + 0.5 - 1e-6) === i);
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

  // The part of the recording on show in the looper: { from, span }, as parts of the whole.
  const zooms = new WeakMap();
  const viewOf = (s) => zooms.get(s.data) || { from: 0, span: 1 };
  function zoomBy(s, factor, about) {
    const v = viewOf(s), span = Math.max(Math.min(1, 64 / s.data.length), Math.min(1, v.span * factor));
    zooms.set(s.data, { from: Math.max(0, Math.min(1 - span, about - ((about - v.from) / v.span) * span)), span });
  }
  // The tempo grid over the recording, counted from its start: the finest division of a beat (down to
  // 1/32 note) whose lines are at least 9 px apart at this zoom, as a part of the recording.
  function gridStep(s, width) {
    const beat = (60 / grid().bpm) * s.sr / s.data.length, across = width / viewOf(s).span;
    return beat * ([0.125, 0.25, 0.5, 1, 4, 16].find((d) => beat * d * across >= 9) || 16);
  }

  // The recording with every row's range over it, and flags where the chosen one starts, ends and
  // goes round. Dragging on the recording makes a slice; bars and flags move and resize. All of it
  // comes to rest on the tempo grid, or anywhere with Shift.
  function picture(track) {
    const s = track.sample, list = s.loops, TOP = 11, FLAG = 10;
    const canvas = make('canvas', { className: 'sxLoops', tabIndex: 0, title: 'Drag on the recording to set the chosen row\'s range (rows may overlap; + Row makes a new one). Drag the flags to set where the chosen row starts, ends and goes round; drag its name strip to move it; click a range to choose it. Lines snap to the beat; hold Shift for fine. Wheel zooms, Shift+wheel scrolls. Double-click the name strip to name it. Delete or right-click removes it.' });
    const flags = (l) => [['at', l.at, true], ['end', l.end, true],
      ...(l.loop ? [['loopStart', l.at + (l.end - l.at) * (l.loopStart || 0), false], ['loopEnd', l.at + (l.end - l.at) * (l.loopEnd ?? 1), false]] : [])];
    const paint = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight, d = window.devicePixelRatio || 1;
      if (!w) return;
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
      const g = canvas.getContext('2d');
      g.scale(d, d);
      const top = TOP, now = slice_(track), mid = top + (h - top) / 2, v = viewOf(s);
      const X = (f) => ((f - v.from) / v.span) * w;
      g.fillStyle = '#12151b';
      g.fillRect(0, 0, w, h);
      if (now) {
        g.fillStyle = `${hue(now)}40`;
        g.fillRect(X(now.at), top, X(now.end) - X(now.at), h - top);
      }
      const step = gridStep(s, w), beat = (60 / grid().bpm) * s.sr / s.data.length;
      beatShade(g, w, h, v.from / beat, (v.from + v.span) / beat, { top, lines: false });
      for (let k = Math.ceil(v.from / step); k * step <= v.from + v.span; k++) {
        const beats = (k * step) / beat;
        g.fillStyle = Math.abs(beats / 4 - Math.round(beats / 4)) < 1e-6 ? '#59626f' : Math.abs(beats - Math.round(beats)) < 1e-6 ? '#3a414c' : '#262b33';
        g.fillRect(Math.round(X(k * step)), top, 1, h - top);
      }
      let peak = 0.05;
      for (let i = 0; i < s.data.length; i += 11) peak = Math.max(peak, Math.abs(s.data[i]));
      g.fillStyle = Theme.name === 'light' ? 'rgba(120, 230, 160, .9)' : '#4cc2ff';
      const per = (v.span * s.data.length) / w;
      for (let x = 0; x < w; x++) {
        const from = Math.floor(v.from * s.data.length + x * per);
        let tall = 0;
        for (let i = from, end = from + Math.max(1, Math.ceil(per)); i < end && i < s.data.length; i++) tall = Math.max(tall, Math.abs(s.data[i]));
        const half = (tall / peak) * ((h - top) / 2 - 1);
        g.fillRect(x, mid - half, 1, Math.max(1, half * 2));
      }
      // The others faintly, each with its number; the chosen one's name over it.
      g.font = '9px system-ui';
      list.forEach((l, i) => {
        if (l === now) return;
        g.globalAlpha = 0.55;
        g.strokeStyle = hue(l);
        g.strokeRect(X(l.at) + 0.5, top + 0.5, Math.max(2, X(l.end) - X(l.at) - 1), h - top - 1);
        g.fillStyle = hue(l);
        g.fillText(String(i + 1), X(l.at) + 3, h - 3 - (i % 3) * 9);
        g.globalAlpha = 1;
      });
      if (now) {
        const x = X(now.at), len = Math.max(3, X(now.end) - x);
        g.fillStyle = hue(now);
        g.fillRect(x, 0, len, top - 1);
        g.fillStyle = '#000';
        g.fillText(`${list.indexOf(now) + 1} ${now.loop ? '⟳' : '→'} ${now.name}`, Math.max(3, x + 3), top - 3);
      }
      if (!now) return;
      // Flags: start and end at the top of the recording, the loop's at the bottom; each points inward.
      for (const [key, f, upper] of flags(now)) {
        const x = X(f), way = key === 'at' || key === 'loopStart' ? 1 : -1, y = upper ? top : h;
        g.fillStyle = upper ? hue(now) : '#fff';
        g.fillRect(x - 0.75, top, 1.5, h - top);
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + way * FLAG, y + (upper ? FLAG / 2 : -FLAG / 2));
        g.lineTo(x, y + (upper ? FLAG : -FLAG));
        g.fill();
      }
    };
    const place = (e) => {
      const r = canvas.getBoundingClientRect(), px = (e.clientX - r.left) / r.width, y = ((e.clientY - r.top) * canvas.clientHeight) / r.height, v = viewOf(s);
      return { x: Math.max(0, Math.min(1, v.from + px * v.span)), y, near: (7 / r.width) * v.span, free: e.shiftKey };
    };
    const snapped = (f, free) => {
      if (free) return f;
      const step = gridStep(s, canvas.clientWidth);
      return Math.max(0, Math.min(1, Math.round(f / step) * step));
    };
    const under = (x) => list.filter((l) => x >= l.at && x <= l.end).sort((a, b) => a.end - a.at - (b.end - b.at));
    canvas.onpointerdown = (down) => {
      if (down.button === 1) {
        down.preventDefault();
        return middleDrag(canvas, down, () => viewOf(s), (from, size) => {
          const span = Math.max(Math.min(1, 64 / s.data.length), Math.min(1, size));
          zooms.set(s.data, { from: Math.max(0, Math.min(1 - span, from)), span });
          paint();
        });
      }
      if (down.button) return;
      down.preventDefault();
      canvas.focus({ preventScroll: true });
      const p = place(down), now = slice_(track);
      // A click on another range's number chooses it.
      const label = list.find((x, i) => x !== now && p.x >= x.at && p.x <= x.at + 2 * p.near && Math.abs(canvas.clientHeight - 6 - (i % 3) * 9 - p.y) <= 5);
      if (label) {
        picked = { track: track.id, id: label.id };
        hear(track, label);
        showChain();
        return;
      }
      let l = null, part = null;
      // A flag of the chosen row first (the loop's are caught low down), then its name strip to move it.
      if (now && p.y >= TOP) {
        const low = p.y > canvas.clientHeight - FLAG - 4;
        const hit = flags(now).filter(([, f]) => Math.abs(f - p.x) < p.near).sort((a, b) => (a[2] === low) - (b[2] === low) || Math.abs(a[1] - p.x) - Math.abs(b[1] - p.x))[0];
        if (hit) { l = now; part = hit[0]; }
      } else if (now && p.x > now.at - p.near && p.x < now.end + p.near) {
        l = now;
        part = Math.abs(p.x - now.at) < p.near ? 'at' : Math.abs(p.x - now.end) < p.near ? 'end' : 'move';
      }
      if (p.y < TOP && !part) return;
      if (armed) {
        const least = 16 / s.data.length, own = l || now, start = { at: own?.at ?? 0, end: own?.end ?? 1, loopStart: own?.loopStart || 0, loopEnd: own?.loopEnd ?? 1 };
        record(track, canvas, down, (e) => {
          const q = place(e), to = snapped(q.x, q.free);
          if (!part) {
            if (Math.abs(e.clientX - down.clientX) < 3) return null;
            const a = snapped(p.x, q.free);
            return { at: Math.min(a, to), end: Math.min(1, Math.max(a, to, Math.min(a, to) + least)), loopStart: 0, loopEnd: 1 };
          }
          const r = { ...start }, len = start.end - start.at, within = (to - start.at) / len;
          if (part === 'at') r.at = Math.min(to, r.end - least);
          else if (part === 'end') r.end = Math.max(to, r.at + least);
          else if (part === 'loopStart') r.loopStart = Math.max(0, Math.min(r.loopEnd - 0.01, within));
          else if (part === 'loopEnd') r.loopEnd = Math.min(1, Math.max(r.loopStart + 0.01, within));
          else { r.at = Math.max(0, Math.min(1 - len, snapped(start.at + q.x - p.x, q.free))); r.end = r.at + len; }
          return r;
        }, paint);
        return;
      }
      const from = p.x, was = l ? { at: l.at, end: l.end } : null;
      let moved = false, round = null;
      if (l) picked = { track: track.id, id: l.id };
      const move = (e) => {
        const q = place(e);
        if (!moved && Math.abs(e.clientX - down.clientX) < 3) return;
        moved = true;
        const to = snapped(q.x, q.free), least = 16 / s.data.length;
        // Anywhere else on the recording: drag out the chosen row's range. Only + Row makes a row.
        if (!l) {
          l = now || under(from)[0];
          if (!l) return;
          picked = { track: track.id, id: l.id };
          part = 'range';
        }
        if (part === 'range') { const a = snapped(from, q.free); l.at = Math.min(a, to); l.end = Math.max(a, to, l.at + least); }
        else if (part === 'at') l.at = Math.min(to, l.end - least);
        else if (part === 'end') l.end = Math.max(to, l.at + least);
        else if (part === 'loopStart') l.loopStart = Math.max(0, Math.min((l.loopEnd ?? 1) - 0.01, (to - l.at) / (l.end - l.at)));
        else if (part === 'loopEnd') l.loopEnd = Math.min(1, Math.max((l.loopStart || 0) + 0.01, (to - l.at) / (l.end - l.at)));
        else {
          const len = was.end - was.at;
          l.at = Math.max(0, Math.min(1 - len, snapped(was.at + q.x - from, q.free)));
          l.end = l.at + len;
        }
        paint();
        instrumentMoved(track, LANE + l.id);
        (round ||= looping(track, () => l)).play();
      };
      canvas.setPointerCapture(down.pointerId);
      canvas.onpointermove = move;
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        round?.stop();
        if (moved) { if (l) changedNotes(track); }
        else if (l) hear(track, l);
        else {
          // A click: the row whose range is there (the shortest; again for the next).
          const there = under(p.x), i = there.indexOf(now), pick = there[(i + 1) % there.length];
          if (!pick) return;
          picked = { track: track.id, id: pick.id };
          hear(track, pick);
          showChain();
        }
      };
    };
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v = viewOf(s);
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) zooms.set(s.data, { from: Math.max(0, Math.min(1 - v.span, v.from + Math.sign(e.deltaX || e.deltaY) * v.span * 0.15)), span: v.span });
      else zoomBy(s, e.deltaY > 0 ? 1.3 : 1 / 1.3, place(e).x);
      paint();
    }, { passive: false });
    canvas.ondblclick = (e) => {
      if (place(e).y < TOP && slice_(track)) rename(track, slice_(track));
    };
    canvas.oncontextmenu = (e) => {
      e.preventDefault();
      const p = place(e), there = under(p.x), l = there.includes(slice_(track)) ? slice_(track) : there[0];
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

  // A hit heard as it will play, for as long as it is held; returns what stops it.
  let ringing = () => {}; // the hit last clicked, if it still sounds
  function sound(track, note) {
    const seconds = Math.min(12, (note.length * 60) / grid().bpm);
    const s = track.sample, shot = s.shots ? F().shotId(s, note) : undefined; // (an untagged note is the first snapshot's, as in the song)
    ringing(0.02);
    ringing = Instruments.press(track, { ...note, ...(shot === undefined ? {} : { shot }), start: 0, length: seconds * 2, cut: { ...note.cut, prob: 1, sure: true } }, Math.round((seconds + 0.02) * state.sr)) || (() => {});
    return ringing;
  }
  // ------------------------------------------------------------ recording what is dragged
  // Armed, a hold on the recording runs the clock: the range held is heard going round and written as
  // a held hit from the press; each new range gets a row of its own (an identical one is used again)
  // and the hit goes on there. The take is one step to undo.
  let armed = false, take = null, shown = null; // shown: the looper grid on the page, to refill during a take
  const gridAt = new Map(); // track -> how far its grid is scrolled
  // The columns of the grid: the pattern, and on to the last hit after it, in whole patterns.
  function columns(track, L) {
    const base = L.block * blockBeats(L);
    let end = 0;
    for (const n of track.notes) if (loopAt(track.sample, n.pitch)) end = Math.max(end, (n.start + n.length - base) / L.step);
    return Math.max(1, Math.ceil((end - 0.001) / L.steps)) * L.steps;
  }
  // `range(event)` is where the drag now has the range: { at, end, loopStart, loopEnd } or null.
  function record(track, canvas, down, range, paint) {
    const s = track.sample, L = looperOf(s), base = L.block * blockBeats(L), template = { ...(slice_(track) || {}) };
    window.Undo?.step();
    const wasPlaying = !!source, looped = $('loop').checked;
    const from = wasPlaying ? Math.max(base, sampleToBeats(position())) : base;
    if (!wasPlaying) { $('loop').checked = false; play(Math.max(0, Math.round(beatsToSample(from)))); }
    const t0 = performance.now(), bpm = grid().bpm;
    const now = () => (from + ((performance.now() - t0) / 60000) * bpm - base) / L.step; // in steps
    const first = Math.max(0, Math.round((from - base) / L.step));
    let cur = null, row = null, wanted = null, since = 0, round = null, last = null;
    const tile = () => shown?.track === track && [...shown.grid.querySelectorAll('button.hit')].find((b) => b.note === cur);
    const same = (l, r) => Math.abs(l.at - r.at) < 1e-6 && Math.abs(l.end - r.end) < 1e-6 && Math.abs((l.loopStart || 0) - r.loopStart) < 1e-6 && Math.abs((l.loopEnd ?? 1) - r.loopEnd) < 1e-6;
    const refill = () => { if (shown?.track === track) shown.fill(); paint(); drawRoll(); };
    const commit = () => {
      const r = wanted;
      wanted = null;
      let l = s.loops.find((x) => same(x, r));
      if (!l) {
        l = addLoop(track, r.at, r.end);
        if (!l) return;
        const { id, name, lock, mute, ...kept } = template;
        Object.assign(l, kept, r);
      }
      picked = { track: track.id, id: l.id };
      if (l === row) return;
      row = l;
      const k = cur ? Math.max(0, Math.floor(now() + 0.25)) : first;
      if (cur && k <= stepOf(L, cur)) cur.pitch = LANE + l.id; // changed within the step: it was never there
      else {
        if (cur) cur.length = startOf(L, k) - cur.start;
        cur = cellNote(track, L, l.id, k);
        track.notes.push(cur);
      }
      round ||= looping(track, () => row);
      round.play();
      refill();
    };
    const tick = () => {
      if (wanted && performance.now() - since >= 90) commit();
      if (!cur) return;
      const long = Math.max(1, Math.ceil(now() - stepOf(L, cur) - 0.05)) * L.step;
      if (long === cur.length) return;
      const before = shown ? shown.cols : 0;
      cur.length = long;
      const b = tile();
      if (!b || columns(track, L) !== before) refill();
      else {
        b.style.gridColumn = `${stepOf(L, cur) + 2} / span ${Math.max(1, Math.round(long / L.step))}`;
        b.style.width = '100%';
      }
    };
    const timer = setInterval(tick, 25);
    take = { track, step: () => Math.floor(now()) };
    const move = (e) => {
      const r = range(e);
      if (!r || (last && same(last, r))) return;
      last = r;
      wanted = r;
      since = performance.now();
    };
    canvas.setPointerCapture(down.pointerId);
    canvas.onpointermove = move;
    move(down);
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (wanted) commit();
      tick();
      clearInterval(timer);
      round?.stop();
      take = null;
      if (!wasPlaying) { stop(); $('loop').checked = looped; }
      if (cur) changedNotes(track);
    };
  }

  function randomLoops(track) {
    const s = track.sample, r = random(dice.seed++);
    const beat = ((60 / grid().bpm) * s.sr) / s.data.length, step = beat / 4; // (as fractions of the recording)
    let sizes = [0.25, 0.5, 1, 2, 4].map((v) => v * beat).filter((v) => v <= 1);
    if (!sizes.length) sizes = [0.125, 0.25, 0.5];
    const free = (s.loops || []).filter((l) => !l.lock);
    if (!free.length) { status('Every row is locked.'); return; }
    for (const l of free) {
      const len = sizes[Math.floor(r() * sizes.length)], places = Math.max(0, Math.floor((1 - len) / step + 1e-6));
      l.at = Math.floor(r() * (places + 1)) * step;
      l.end = Math.min(1, l.at + len);
    }
    changedNotes(track);
    if (!source) hear(track, slice_(track));
  }
  // The chosen row's range played round while it is dragged: begun again, over a short fade, as the
  // range changes. `play()` after each change, `stop()` on letting go.
  function looping(track, which) {
    let off = null, heard = '', last = 0, wait = 0;
    const begin = () => {
      wait = 0;
      const l = which();
      const now = [l.id, l.at, l.end, l.loopStart, l.loopEnd].join(' ');
      if (now === heard) return;
      heard = now;
      last = performance.now();
      const s = track.sample, was = off;
      off = Instruments.press(track, { pitch: LANE + l.id, start: 0, length: 120, ...(s.shots ? { shot: s.shot } : {}), cut: { seed: 1, prob: 1, sure: true, held: true } }, Math.round(60 * state.sr));
      was?.(0.03);
    };
    return {
      play: () => { if (!wait) wait = setTimeout(begin, Math.max(0, 90 - (performance.now() - last))); },
      stop: () => { clearTimeout(wait); wait = 0; off?.(0.03); off = null; },
    };
  }
  let tapped = null; // the hit last clicked and when: twice quickly takes it off
  function clickCell(track, l, i, erase) {
    const L = looperOf(track.sample), n = noteAt(track, L, l.id, i);
    picked = { track: track.id, id: l.id, step: i };
    if (erase) {
      if (!n) return;
      track.notes.splice(track.notes.indexOf(n), 1);
    } else if (!n) {
      const made = cellNote(track, L, l.id, i);
      track.notes.push(made);
      changedNotes(track);
      sound(track, made);
      return;
    } else { sound(track, n); showChain(); return; }
    changedNotes(track);
  }

  const stepOf = (L, note) => Math.floor((note.start - L.block * blockBeats(L)) / L.step + 0.5 - 1e-6);

  // A held note's block: its right end is pulled to hold it longer, the rest of it moves it.
  function hold(track, grid, block, note, l, i, down) {
    if (down.button) return;
    down.preventDefault();
    const L = looperOf(track.sample), r = block.getBoundingClientRect();
    const cell = grid.querySelector('button[data-row]').getBoundingClientRect(), wide_ = cell.width, high = cell.height;
    const end = down.clientX > r.right - Math.min(9, r.width / 3);
    const was = { start: note.start, length: note.length, row: track.sample.loops.indexOf(l) };
    // It is heard as it is pressed, for as long as the song holds it.
    const again = tapped && tapped.note === note && down.timeStamp - tapped.at < 400;
    tapped = again ? null : { note, at: down.timeStamp };
    const off = again ? () => {} : sound(track, note);
    let moved = false;
    block.setPointerCapture(down.pointerId);
    block.onpointermove = (e) => {
      const dx = (e.clientX - down.clientX) / wide_, dy = Math.round((e.clientY - down.clientY) / high);
      if (!moved && Math.abs(e.clientX - down.clientX) < 3 && !dy) return;
      if (!moved) off(0.02);
      moved = true;
      tapped = null;
      if (end) {
        let long = was.length / L.step + dx;
        long = e.shiftKey ? Math.max(0.1, long) : Math.max(1, Math.round(long));
        note.length = Math.min(columns(track, L) - i, long) * L.step;
        const span = Math.max(1, Math.ceil(note.length / L.step - 1e-6));
        block.style.gridColumn = `${i + 2} / span ${span}`;
        block.style.width = `${(note.length / L.step / span) * 100}%`;
      } else {
        const to = Math.max(0, Math.min(columns(track, L) - 1, Math.round(i + dx)));
        const row = Math.max(0, Math.min(track.sample.loops.length - 1, was.row + dy));
        note.start = e.shiftKey ? Math.max(0, was.start + dx * L.step) : startOf(L, to);
        note.pitch = LANE + track.sample.loops[row].id;
        block.style.gridRow = row + 1;
        block.style.gridColumn = `${to + 2} / span ${Math.max(1, Math.ceil(note.length / L.step - 1e-6))}`;
      }
      instrumentMoved(track, note.pitch);
      drawRoll();
    };
    block.onpointerup = block.onpointercancel = () => {
      block.onpointermove = block.onpointerup = block.onpointercancel = null;
      if (again && !moved) { ringing(0.02); clickCell(track, l, i, true); return; }
      if (!moved) { picked = { track: track.id, id: l.id, step: i }; showChain(); return; }
      const now = track.sample.loops.find((x) => LANE + x.id === note.pitch);
      picked = { track: track.id, id: now.id, step: stepOf(L, note) };
      changedNotes(track);
    };
  }

  // A press on an empty step, dragged along the row, draws one hit over the steps passed (Shift for
  // fine); it stops at the hits beside it. A plain click is one step.
  function draw_(track, grid, cell, l, i, row, down) {
    if (down.button) return;
    down.preventDefault();
    const L = looperOf(track.sample), r = cell.getBoundingClientRect(), pitch = r.width + 1, from0 = L.block * blockBeats(L), N = columns(track, L);
    // The room there is, in steps, between the row's other hits.
    let low = 0, high = N;
    for (const n of track.notes) {
      if (n.pitch !== LANE + l.id) continue;
      const at = stepOf(L, n);
      if (at > i) high = Math.min(high, at);
      else if (at < i) low = Math.max(low, Math.min(i, (n.start - from0 + n.length) / L.step));
    }
    let a = i, b = i + 1, moved = false, ghost = null;
    cell.setPointerCapture(down.pointerId);
    cell.onpointermove = (e) => {
      if (!moved && Math.abs(e.clientX - down.clientX) < 3) return;
      moved = true;
      const x = i + (e.clientX - r.left) / pitch, left = x < i;
      if (e.shiftKey) { a = left ? Math.max(low, x) : i; b = left ? i + 1 : Math.min(high, Math.max(i + 0.1, x)); }
      else { a = left ? Math.max(Math.ceil(low - 1e-6), Math.floor(x)) : i; b = left ? i + 1 : Math.min(high, Math.max(i + 1, Math.floor(x) + 1)); }
      if (!ghost) {
        ghost = make('button', { className: 'has hit' });
        ghost.style.setProperty('--shot', track.sample.shots ? colourOf(track.sample, track.sample.shot) : hue(l));
        ghost.style.pointerEvents = 'none';
        grid.append(ghost);
      }
      const first = Math.floor(a + 1e-6), span = Math.max(1, Math.ceil(b - 1e-6) - first);
      ghost.style.gridRow = row + 1;
      ghost.style.gridColumn = `${first + 2} / span ${span}`;
      ghost.style.marginLeft = `${((a - first) / span) * 100}%`;
      ghost.style.width = `${((b - a) / span) * 100}%`;
    };
    cell.onpointerup = cell.onpointercancel = (e) => {
      cell.onpointermove = cell.onpointerup = cell.onpointercancel = null;
      ghost?.remove();
      if (e.type === 'pointercancel') return;
      if (!moved) { clickCell(track, l, i, false); return; }
      const made = cellNote(track, L, l.id, Math.floor(a + 1e-6));
      if (a % 1) made.start = from0 + a * L.step;
      made.length = (b - a) * L.step;
      track.notes.push(made);
      picked = { track: track.id, id: l.id, step: stepOf(L, made) };
      changedNotes(track);
      sound(track, made);
    };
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

  function duplicate(track, l) {
    const made = addLoop(track, l.at, l.end);
    if (!made) return;
    const id = made.id;
    Object.assign(made, { ...l, id, name: `${l.name} copy`.slice(0, 20) });
    track.notes.push(...track.notes.filter((n) => n.pitch === LANE + l.id).map((n) => ({ ...n, pitch: LANE + id, cut: { ...n.cut } })));
    changedNotes(track);
  }
  // The chosen row's settings.
  const TWEAKS = ['semis', 'db', 'pan', 'decay', 'prob', 'rep', 'dir'];
  // What a step has of its own that makes it sound unlike its row, said in words.
  function differs(l, note) {
    const cut = note.cut || {}, arrows = ['→', '←', '↔'];
    const said = {
      semis: (v) => v && `pitch ${v > 0 ? '+' : ''}${v}`, db: (v) => v && `level ${v > 0 ? '+' : ''}${v} dB`, pan: (v) => v && `pan ${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`,
      decay: (v) => v && v !== (l.decay || 0) && `decay ${Math.round(v * 1000)}ms`, prob: (v) => v < 1 && `chance ${Math.round(v * 100)}%`,
      rep: (v) => v !== (l.rep ?? 1) && `repeat ×${v}`, dir: (v) => v !== (l.dir || 0) && `direction ${arrows[v]} (row ${arrows[l.dir || 0]})`,
    };
    return TWEAKS.map((k) => cut[k] !== undefined && said[k](cut[k])).filter(Boolean);
  }
  // A setting chosen for the row is its steps' too, whatever they had of their own.
  const followRow = (track, l, key) => { for (const n of track.notes) if (n.pitch === LANE + l.id && n.cut && n.cut[key] !== undefined) { n.cut = { ...n.cut }; delete n.cut[key]; } };
  const matchRow = (track, notes) => { for (const n of notes) { n.cut = { ...n.cut }; for (const k of TWEAKS) delete n.cut[k]; } changedNotes(track); };
  function rowKnobs(track, l, paint) {
    const knob = (label, key, min, max, step, home, show) => kit().knob(track, label, { mod: `loop:${l.id}:${key}`, get: () => l[key] ?? home, set: (v) => { l[key] = v; if (key === 'decay' || key === 'rep') followRow(track, l, key); paint(); }, min, max, step, home, show });
    const ms = (v) => `${Math.round(v * ((track.sample.data.length * 1000) / track.sample.sr))}ms`, pc = (v) => `${Math.round(v * 100)}%`;
    const name = kit().button(l.name, () => rename(track, l), false, 'Rename');
    name.style.borderLeft = `6px solid ${hue(l)}`;
    const tweaked = track.notes.filter((n) => n.pitch === LANE + l.id && differs(l, n).length);
    return make('div', { className: 'spGroup' }, name,
      kit().button(l.loop ? '⟳ Loop' : '→ One shot', () => { l.loop = l.loop ? 0 : 1; changedNotes(track); hear(track, l); }, !!l.loop, 'One shot rings once while its step is held; Loop goes round for as long'),
      knob('Start', 'at', 0, 0.999, 0.001, 0, ms), knob('End', 'end', 0.002, 1, 0.001, 1, ms),
      ...(l.loop ? [knob('Loop in', 'loopStart', 0, 0.98, 0.01, 0, pc), knob('Loop out', 'loopEnd', 0.02, 1, 0.01, 1, pc)] : []),
      knob('Fade', 'fade', 0, 500, 1, 5, (v) => `${v}ms`),
      knob('Pitch', 'semis', -24, 24, 1, 0, (v) => `${v > 0 ? '+' : ''}${v}`),
      knob('Level', 'db', -36, 12, 0.5, 0, (v) => `${v}dB`),
      knob('Pan', 'pan', -1, 1, 0.05, 0, (v) => (v ? `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}` : 'C')),
      knob('Decay', 'decay', 0, 2, 0.01, 0, (v) => (v ? `${Math.round(v * 1000)}ms` : 'off')),
      knob('Chance', 'prob', 0, 1, 0.05, 1, pc),
      knob('Repeat', 'rep', 1, 8, 1, 1, (v) => `×${v}`),
      kit().pick('', l.dir || 0, [[0, '→'], [1, '←'], [2, '↔']], (v) => { l.dir = Number(v); followRow(track, l, 'dir'); changedNotes(track); }, 'Direction'),
      kit().button('▶', () => hear(track, l), false, 'Play'),
      kit().button('🔒', () => { l.lock = !l.lock; changedNotes(track); }, !!l.lock, 'Randomising leaves a locked row alone'),
      ...(tweaked.length ? [kit().button('Reset steps', () => matchRow(track, tweaked), false, 'Steps marked ⟲ have settings of their own: make them all sound as the row does')] : []));
  }

  function looper(track) {
    const s = track.sample;
    adopt(track);
    const L = looperOf(s), n = chosen(track), now = slice_(track);
    s.loops = s.loops || [];
    const number = (value, options, apply, title) => kit().pick('', value, options, (v) => reshape(track, (x) => apply(x, Number(v))), title);
    const bar = make('div', { className: 'sxBar' },
      kit().button('+ Row', () => { const from = now ? Math.min(0.75, now.end) : 0; const l = addLoop(track, from, Math.min(1, from + 0.25)); if (l) changedNotes(track); }, false, 'A new loop: then drag on the recording to set its range'),
      number(L.steps, [8, 12, 16, 24, 32].map((v) => [v, `${v} steps`]), (x, v) => { x.steps = v; }),
      number(L.step, [[0.125, '1/32'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.5, '1/8'], [1, '1/4']], (x, v) => { x.step = v; }),
      number(L.swing, [0, 0.2, 0.33, 0.5, 0.66].map((v) => [v, `swing ${Math.round(v * 100)}%`]), (x, v) => { x.swing = v; }),
      kit().button('‹', () => { L.block = Math.max(0, L.block - 1); showChain(); }, false, 'The pattern before'),
      make('span', { textContent: `Pattern ${L.block + 1}` }),
      kit().button('›', () => { L.block++; showChain(); }, false, 'The pattern after (each is the next stretch of the song)'),
      kit().button('Copy on', () => copyOn(track), false, 'Copy this pattern over the next one and show it'),
      ...randomiser(track, 'grid'),
      kit().button('Randomise loops', () => randomLoops(track), false, 'Give every unlocked row a new start and end, on the tempo grid; the steps stay'),
      Object.assign(kit().button('● Rec', () => { armed = !armed; showChain(); }, armed, 'Record: hold on the recording and drag; what is held is written into the grid as it plays, a new row for each new range'), { className: `sxRec${armed ? ' on' : ''}` }),
      kit().button(wide ? 'Smaller' : 'Full screen', () => { wide = !wide; showChain(); }, wide));
    const view = picture(track);
    const grid = make('div', { className: 'sxGrid' });
    const here = shown = { track, grid, cols: L.steps };
    const fill = here.fill = () => {
    const N = here.cols = columns(track, L), now = slice_(track), n = chosen(track);
    grid.replaceChildren();
    grid.classList.toggle('long', N > L.steps);
    // (Past one pattern the cells keep their width and the grid scrolls.)
    grid.style.gridTemplateColumns = N > L.steps ? `138px repeat(${N}, calc((100% - ${138 + L.steps}px) / ${L.steps}))` : `138px repeat(${N}, 1fr)`;
    grid.style.setProperty('--rows', Math.max(1, s.loops.length));
    // The dock grows so that every row shows.
    document.documentElement.style.setProperty('--loopNeed', `${222 + Math.max(1, s.loops.length) * 18}px`);
    s.loops.forEach((l, row) => {
      const put = (el, column, span = 1) => { el.style.gridRow = row + 1; el.style.gridColumn = `${column} / span ${span}`; grid.append(el); return el; };
      const select = () => { picked = { track: track.id, id: l.id }; hear(track, l); showChain(); };
      const head = put(make('div', { className: `sxHead${now === l ? ' on' : ''}`, oncontextmenu: (e) => { e.preventDefault(); removeLoop(track, l); } },
        make('button', { textContent: `${row + 1} ${l.name}`, className: 'label', title: 'Choose this row (right-click deletes it)', onclick: select }),
        make('button', { textContent: 'M', className: l.mute ? 'muted' : '', title: 'Mute this row', onclick: () => { l.mute = !l.mute; changedNotes(track); } }),
        make('button', { textContent: '⧉', title: 'Duplicate this row and its steps', onclick: () => duplicate(track, l) }),
        make('button', { textContent: '×', title: 'Delete this row and its steps', onclick: () => removeLoop(track, l) })), 1);
      head.style.setProperty('--shot', hue(l));
      for (let i = 0; i < N; i++) {
        const cell = put(make('button', { className: Math.floor((i * L.step) + 1e-6) % 2 ? 'beat' : '', title: `${l.name}, step ${i + 1}: click to add, or drag along to draw a longer hit` }), i + 2);
        cell.dataset.step = i;
        cell.dataset.row = row;
        cell.onpointerdown = (e) => draw_(track, grid, cell, l, i, row, e);
        cell.onclick = (e) => { if (!e.detail) clickCell(track, l, i, false); }; // the keyboard
        cell.oncontextmenu = (e) => { e.preventDefault(); clickCell(track, l, i, true); };
      }
      // The pattern's notes on this row, each as long as it is held.
      for (const note of track.notes) {
        if (note.pitch !== LANE + l.id) continue;
        const i = stepOf(L, note);
        if (i < 0 || i >= N) continue;
        const long = note.length / L.step, span = Math.max(1, Math.min(N - i, Math.ceil(long - 1e-6)));
        const block = put(make('button', { className: 'has hit', title: 'Click to hear it; double-click or right-click to remove it. Drag the right end to hold it longer (Shift for fine), drag the middle to move it' }), i + 2, span);
        block.style.setProperty('--shot', s.shots ? colourOf(s, F().shotId(s, note)) : hue(l));
        block.style.width = `${(Math.min(long, N - i) / span) * 100}%`;
        block.note = note;
        block.textContent = ['', '←', '↔'][note.cut?.dir ?? l.dir ?? 0];
        const own = differs(l, note);
        if (own.length) {
          block.title = `Unlike its row: ${own.join(', ')}. ⟲ matches the row. ${block.title}`;
          const match = make('span', { className: 'sxOwn', textContent: '⟲', title: `Unlike its row: ${own.join(', ')}. Click to match the row` });
          match.onpointerdown = (e) => { e.preventDefault(); e.stopPropagation(); matchRow(track, [note]); };
          block.prepend(match);
        }
        if (n && note === n) block.classList.add('sel');
        block.dataset.step = i;
        block.onpointerdown = (e) => hold(track, grid, block, note, l, i, e);
        block.oncontextmenu = (e) => { e.preventDefault(); clickCell(track, l, i, true); };
      }
    });
    };
    fill();
    grid.onscroll = () => gridAt.set(track.id, grid.scrollLeft);
    grid.addEventListener('wheel', (e) => {
      if (!e.shiftKey || grid.scrollWidth <= grid.clientWidth) return;
      e.preventDefault();
      e.stopPropagation();
      grid.scrollLeft += e.deltaY || e.deltaX;
    }, { passive: false });
    requestAnimationFrame(() => { grid.scrollLeft = gridAt.get(track.id) || 0; });
    follow(track, grid);
    const below = now ? [rowKnobs(track, now, view.paint)]
      : [make('span', { textContent: '+ Row, then drag on the recording: any range, over others if you like.' })];
    return make('div', { className: `sxCurves sxLooper${wide ? ' full' : ''}` }, bar, view.canvas, grid, make('div', { className: 'spLine' }, ...below));
  }

  // The step being played is lit.
  function follow(track, grid) {
    let last = -1;
    const tick = () => {
      if (!grid.isConnected) return;
      const L = looperOf(track.sample);
      let step = -2;
      if (take?.track === track) step = take.step();
      else if (source) {
        const into = sampleToBeats(position()) - L.block * blockBeats(L);
        if (into >= 0 && into < columns(track, L) * L.step) step = Math.floor(into / L.step);
      }
      if (step !== last) {
        last = step;
        let at = null;
        for (const c of grid.children) if (c.classList.toggle('now', c.dataset.step !== undefined && Number(c.dataset.step) === step)) at = c;
        // The playhead is kept in sight.
        if (at && grid.scrollWidth > grid.clientWidth) {
          const x = at.offsetLeft, w = at.offsetWidth;
          if (x + w > grid.scrollLeft + grid.clientWidth || x < grid.scrollLeft + 138) grid.scrollLeft = Math.max(0, x - 138 - w);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------ randomise and morph

  const dice = { steps: true, per: false, pitch: true, start: true, play: true, shape: true, mix: false, amount: 0.5, scale: 'minor', seed: 1 };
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
    const locked = (key) => !!loopsOf(track.sample).find((l) => l.id === Number(key.split(':')[0]))?.lock;
    // (Single steps are varied only when asked for: otherwise every step of a row sounds as the row does.)
    for (const [key, n] of Object.entries(was)) now[key] = n.cut?.lock || locked(key) || !dice.per ? n : { ...n, cut: throwOne(r, n.cut || {}, L.steps) };
    // New steps too, each on any slice's row, thicker on the beats.
    const list = loopsOf(track.sample);
    if (list.length && (dice.steps || !Object.keys(was).length)) {
      for (const key of Object.keys(now)) if (!now[key].cut?.lock && !locked(key)) delete now[key];
      for (let i = 0; i < L.steps; i++) {
        if (r() >= (i % 4 === 0 ? 0.9 : 0.15 + dice.amount * 0.5)) continue;
        const { id, lock } = list[Math.floor(r() * list.length)], key = `${id}:${i}`;
        if (lock || now[key]) continue;
        const n = cellNote(track, L, id, i);
        now[key] = dice.per ? { ...n, cut: throwOne(r, n.cut, L.steps) } : n;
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
      const rows = F().copy(s.loops || []);
      s.loops = rows.map((l) => (l.lock ? l : throwOne(r, l, looperOf(s).steps)));
      s.morph = { what, a: F().copy(was), b: F().copy(now), t: 1, block: looperOf(s).block, ra: rows, rb: F().copy(s.loops) };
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
      // The rows' settings go along; a row added or removed since stays as it is.
      s.loops = s.loops.map((l) => {
        const a = (m.ra || []).find((x) => x.id === l.id), b = (m.rb || []).find((x) => x.id === l.id);
        if (!a || !b) return l;
        const out = { ...l };
        for (const k of TWEAKS) {
          if (a[k] === undefined && b[k] === undefined) continue;
          const home = k === 'prob' || k === 'rep' ? 1 : 0, v = (a[k] ?? home) + ((b[k] ?? home) - (a[k] ?? home)) * t;
          out[k] = k === 'dir' || k === 'semis' || k === 'rep' ? Math.round(v) : v;
        }
        return out;
      });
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
      return [...(what === 'grid' ? [tick('steps', 'Which steps'), tick('per', 'Vary single steps')] : []), tick('pitch', 'Pitch'), tick('play', what === 'grid' ? 'Direction' : 'Loop / direction'), tick('shape', 'Attack / decay'), tick('mix', 'Level / pan'),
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
    const of = (label, key, min, max, step, home, show) => kit().knob(track, label, { get: () => (s.spec.per || [])[n]?.[key] ?? home, set: (v) => { set()[key] = v; }, mod: `spec:${n}:${key}`, min, max, step, home, show });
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

  return { curves, curveOpen, LANE, tag, shots, tint, roll, looper, sliceTools, spectralGroup, heardKey, rows, name, recording: () => !!take };
})();
