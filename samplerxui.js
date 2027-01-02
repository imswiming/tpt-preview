// The sampler's extras: snapshots of its settings (and which notes play which), a grid that loops
// parts of the recording, randomising and morphing, slices played from their spectrum, and slices
// tuned to one note and given to keys by hand. The grid has nothing of its own to play: its cells are
// ordinary notes (with `cut`, the part they play), so the piano roll and the grid are one thing.
// The engine's side is in samplerfx.js and midi.js.
const SamplerXUI = (() => {
  const LANE = 96, LANES = 4; // the grid's rows in the piano roll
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
  .sxGrid button.beat { background: #2b3038; }
  .sxGrid button.has { background: var(--shot); color: #000; }
  .sxGrid button.sel { outline: 2px solid var(--text, #fff); outline-offset: -2px; }
  .sxGrid button.now { filter: brightness(1.7); border-color: var(--accent); }
  .sxTable { grid-column: 2; max-height: 120px; overflow: auto; font-size: 11px; border-collapse: collapse; }
  .sxTable td, .sxTable th { padding: 1px 6px; text-align: left; }
  .sxTable input { width: 52px; font-size: 11px; }
  .sp .spWave.short canvas { height: 66px; }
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
    if (!s || !s.shots) return;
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

  // ------------------------------------------------------------ the looping grid

  const looperOf = (s) => s.looper || (s.looper = { steps: 16, step: 0.25, swing: 0, block: 0 });
  let picked = null; // { track, lane, step }
  const blockBeats = (L) => L.steps * L.step;
  const startOf = (L, i) => L.block * blockBeats(L) + i * L.step + (i % 2 ? L.swing * L.step * 0.5 : 0);
  // The note in a cell, if any: notes are the truth, the grid only shows them.
  function noteAt(track, L, lane, i) {
    const from = startOf(L, i) - L.step * 0.4, to = startOf(L, i) + L.step * 0.4;
    return track.notes.find((n) => n.cut && n.pitch === LANE + lane && n.start >= from && n.start < to);
  }
  const newCut = (L, i) => ({ at: (i % L.steps) / L.steps, len: 1 / L.steps, loop: 0, dir: 0, semis: 0, db: 0, pan: 0, fade: 5, decay: 0, prob: 1, rep: 1, seed: i + 1 });
  function cellNote(track, L, lane, i) {
    const n = { pitch: LANE + lane, start: startOf(L, i), length: L.step, cut: newCut(L, i) };
    const s = track.sample;
    if (s.shots) n.shot = s.shot;
    return n;
  }
  const chosen = (track) => {
    if (!picked || picked.track !== track.id || !track.sample.looper) return null;
    return noteAt(track, looperOf(track.sample), picked.lane, picked.step) || null;
  };
  const changedNotes = (track) => { notesChanged(track); window.Undo?.step(); showChain(); showRoll(); };

  function clickCell(track, lane, i, erase) {
    const L = looperOf(track.sample), n = noteAt(track, L, lane, i);
    const mine = picked && picked.track === track.id && picked.lane === lane && picked.step === i;
    picked = { track: track.id, lane, step: i };
    if (n && (erase || mine)) track.notes.splice(track.notes.indexOf(n), 1);
    else if (!n && !erase) { track.notes.push(cellNote(track, L, lane, i)); audition(track, LANE + lane, track.notes.at(-1)); }
    changedNotes(track);
  }

  // Changing the shape of the grid takes the notes of the bar on show with it.
  function reshape(track, change) {
    const L = looperOf(track.sample), cells = [];
    for (let lane = 0; lane < LANES; lane++) for (let i = 0; i < L.steps; i++) { const n = noteAt(track, L, lane, i); if (n) cells.push([n, i]); }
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

  function cellKnobs(track, n) {
    const L = looperOf(track.sample), k = n.cut;
    const knob = (label, get, set, min, max, step, home, show) => kit().knob(track, label, { get, set, min, max, step, home, show });
    const of = (label, key, min, max, step, home, show) => knob(label, () => k[key] ?? home, (v) => { k[key] = v; }, min, max, step, home, show);
    const pc = (v) => `${Math.round(v * 100)}%`;
    return [
      of('Start', 'at', 0, 0.999, 0.001, 0, (v) => `${(v * 100).toFixed(1)}%`),
      of('Part', 'len', 0.002, 1, 0.001, 1 / L.steps, (v) => `${(v * 100).toFixed(1)}%`),
      knob('Steps', () => Math.round((n.length / L.step) * 4) / 4, (v) => { n.length = v * L.step; }, 0.25, L.steps, 0.25, 1, (v) => String(v)),
      of('Pitch', 'semis', -24, 24, 1, 0, (v) => `${v > 0 ? '+' : ''}${v}`),
      of('Level', 'db', -36, 12, 0.5, 0, (v) => `${v}dB`),
      of('Pan', 'pan', -1, 1, 0.05, 0, (v) => (v ? `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}` : 'C')),
      of('Fade', 'fade', 0, 200, 1, 5, (v) => `${v}ms`),
      of('Decay', 'decay', 0, 2, 0.01, 0, (v) => (v ? `${Math.round(v * 1000)}ms` : 'off')),
      of('Chance', 'prob', 0, 1, 0.05, 1, pc),
      of('Repeat', 'rep', 1, 8, 1, 1, (v) => `×${v}`),
      kit().button(k.loop ? 'Loop' : 'One shot', () => { k.loop = k.loop ? 0 : 1; changedNotes(track); }, !!k.loop, 'Go round the part for as long as the step lasts, or play it once'),
      kit().pick('', k.dir || 0, [[0, '→'], [1, '←'], [2, '↔']], (v) => { k.dir = Number(v); changedNotes(track); }, 'Direction'),
      kit().button('🔒', () => { k.lock = !k.lock; changedNotes(track); }, !!k.lock, 'Randomising leaves a locked step alone'),
    ];
  }

  function looper(track, wave) {
    const s = track.sample, L = looperOf(s), n = chosen(track);
    wave.classList.add('short');
    const number = (label, value, options, apply) => kit().pick(label, value, options, (v) => reshape(track, (x) => apply(x, Number(v))));
    const bar = make('div', { className: 'sxBar' },
      number('', L.steps, [8, 12, 16, 24, 32].map((v) => [v, `${v} steps`]), (x, v) => { x.steps = v; }),
      number('', L.step, [[0.125, '1/32'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.5, '1/8'], [1, '1/4']], (x, v) => { x.step = v; }),
      number('', L.swing, [0, 0.2, 0.33, 0.5, 0.66].map((v) => [v, `swing ${Math.round(v * 100)}%`]), (x, v) => { x.swing = v; }),
      kit().button('‹', () => { L.block = Math.max(0, L.block - 1); showChain(); }, false, 'The pattern before'),
      make('span', { textContent: `Pattern ${L.block + 1}` }),
      kit().button('›', () => { L.block++; showChain(); }, false, 'The pattern after (each is the next stretch of the song)'),
      kit().button('Copy on', () => copyOn(track), false, 'Copy this pattern over the next one and show it'),
      ...randomiser(track, 'grid'));
    const grid = make('div', { className: 'sxGrid' });
    grid.style.gridTemplateColumns = `repeat(${L.steps}, 1fr)`;
    for (let lane = 0; lane < LANES; lane++) {
      for (let i = 0; i < L.steps; i++) {
        const note = noteAt(track, L, lane, i);
        const cell = make('button', { className: `${Math.floor((i * L.step) + 1e-6) % 2 ? 'beat' : ''}${note ? ' has' : ''}`, title: `Row ${lane + 1}, step ${i + 1}: click to add or choose, click again or right-click to clear` });
        if (note) {
          cell.style.setProperty('--shot', s.shots ? colourOf(s, F().shotId(s, note)) : COLOURS[0]);
          cell.textContent = `${note.cut.loop ? '⟳' : ''}${['', '←', '↔'][note.cut.dir || 0]}`;
        }
        if (picked && picked.track === track.id && picked.lane === lane && picked.step === i) cell.classList.add('sel');
        cell.dataset.step = i;
        cell.onclick = () => clickCell(track, lane, i, false);
        cell.oncontextmenu = (e) => { e.preventDefault(); clickCell(track, lane, i, true); };
        grid.append(cell);
      }
    }
    follow(track, grid);
    return [wave, bar, grid, make('div', { className: 'spLine' }, ...(n ? cellKnobs(track, n) : [make('span', { textContent: 'Click a step. With one chosen, drag on the waveform to pick the part it plays.' })]))];
  }

  // The step being played is lit.
  function follow(track, grid) {
    let last = -1;
    const tick = () => {
      if (!grid.isConnected && last !== -1) return;
      const L = looperOf(track.sample);
      let step = -2;
      if (grid.isConnected && source) {
        const into = sampleToBeats(position()) - L.block * blockBeats(L);
        if (into >= 0 && into < blockBeats(L)) step = Math.floor(into / L.step);
      }
      if (step !== last) {
        last = step;
        for (const c of grid.children) c.classList.toggle('now', Number(c.dataset.step) === step);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(() => { if (grid.isConnected) { last = -3; tick(); } });
  }

  // On the waveform: the chosen step's part is shown, and dragging picks another.
  function overlay(track, g, w, h) {
    const n = SimplerUI.kit.tab() === 'loop' && chosen(track);
    if (!n) return;
    g.fillStyle = 'rgba(255, 157, 46, .35)';
    g.fillRect(n.cut.at * w, 0, Math.max(2, Math.min(1 - n.cut.at, n.cut.len) * w), h);
  }
  function drag(track, canvas, down, repaint) {
    const n = SimplerUI.kit.tab() === 'loop' && chosen(track);
    if (!n) return false;
    const at = (e) => { const r = canvas.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
    const from = at(down);
    let moved = false;
    canvas.setPointerCapture(down.pointerId);
    canvas.onpointermove = (e) => {
      const to = at(e);
      moved = true;
      n.cut.at = Math.min(0.999, Math.min(from, to));
      n.cut.len = Math.max(0.002, Math.abs(to - from));
      repaint();
      instrumentMoved(track, n.pitch);
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (!moved) n.cut.at = Math.min(0.999, from);
      audition(track, n.pitch, n);
      changedNotes(track);
    };
    return true;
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
      const loop = maybe() && r() < 0.5 ? 1 : 0;
      out.loop = loop;
      if (gridStep !== undefined) out.dir = maybe() ? Math.floor(r() * 3) : 0;
      else { out.reverse = maybe() && r() < 0.4 ? 1 : 0; out.pingpong = !out.reverse && maybe() && r() < 0.3 ? 1 : 0; }
    }
    if (dice.shape && maybe()) {
      out.decay = Math.round((0.05 + r() * 0.6) * 100) / 100;
      if (gridStep !== undefined) out.fade = Math.round(r() * 30);
      else { out.sustain = 0; out.attack = Math.round(r() * r() * 60) / 1000; }
    }
    if (dice.mix && maybe()) {
      out.pan = Math.round((r() * 2 - 1) * a * 20) / 20;
      if (gridStep !== undefined) out.db = Math.round((r() - 0.7) * 12 * a * 2) / 2;
      else out.volDb = Math.round((r() - 0.7) * 12 * a * 2) / 2;
    }
    if (dice.start && maybe() && gridStep !== undefined) out.at = Math.floor(r() * gridStep) / gridStep;
    return out;
  }
  const cellsOf = (track, L) => {
    const cells = {};
    for (let lane = 0; lane < LANES; lane++) for (let i = 0; i < L.steps; i++) { const n = noteAt(track, L, lane, i); if (n) cells[`${lane}:${i}`] = n; }
    return cells;
  };
  function throwGrid(track, r) {
    const L = looperOf(track.sample), was = cellsOf(track, L), now = {};
    for (const [key, n] of Object.entries(was)) now[key] = n.cut.lock ? n : { ...n, cut: throwOne(r, n.cut, L.steps) };
    // New steps too, on the first row, thicker on the beats.
    if (dice.steps || !Object.keys(was).length) {
      for (let i = 0; i < L.steps; i++) {
        const key = `0:${i}`, old = was[key];
        if (old && old.cut.lock) continue;
        if (r() < (i % 4 === 0 ? 0.9 : 0.15 + dice.amount * 0.5)) { const n = old ? now[key] : cellNote(track, L, 0, i); now[key] = old ? n : { ...n, cut: throwOne(r, n.cut, L.steps) }; }
        else delete now[key];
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
      return [...(what === 'grid' ? [tick('steps', 'Which steps'), tick('start', 'Start')] : []), tick('pitch', 'Pitch'), tick('play', 'Loop / direction'), tick('shape', 'Attack / decay'), tick('mix', 'Level / pan'),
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
  const laned = (track) => { const s = sampler(track); return !!s && (!!s.looper || track.notes.some((n) => n.cut)); };
  function rows(track, list) {
    const s = sampler(track);
    if (!s) return list;
    let out = list;
    if (s.map && s.slices) {
      const keys = new Set();
      for (const e of s.map) for (let p = e.low; p <= e.high; p++) keys.add(p);
      out = [...keys].sort((a, b) => b - a);
    }
    return laned(track) ? [...Array.from({ length: LANES }, (_, i) => LANE + LANES - 1 - i), ...out.filter((p) => p < LANE || p >= LANE + LANES)] : out;
  }
  function name(track, pitch) {
    const s = sampler(track);
    if (!s) return null;
    if (laned(track) && pitch >= LANE && pitch < LANE + LANES) return `Loop ${pitch - LANE + 1}`;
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

  return { curves, curveOpen, LANE, LANES, tag, shots, tint, roll, looper, overlay, drag, sliceTools, spectralGroup, heardKey, rows, name };
})();
