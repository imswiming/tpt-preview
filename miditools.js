// The MIDI tools that sit before the instrument on a MIDI track: a motion that plays held chords as
// strums, arpeggios and so on, keys lock with chords on the number keys, and the chord studio. The
// theory is in harmony.js. Shares app.js's and tracks.js's state.
'use strict';

const MidiTools = (() => {
  const H = Harmony;
  const fresh = () => ({ key: 0, mode: 'major', sevenths: false, voicing: 'close', octave: 3, beats: 4, lead: true, motion: { on: false, kind: 'Arpeggio', shape: 'up', rhythm: 'Straight 8ths', swing: 0, density: 1, quantize: 0, rate: 1, seed: 1 }, lock: { on: false, follow: 'scale' }, lanes: [[]], lane: 0 });
  const tools = (track) => track.tools || (track.tools = fresh());
  const melodic = (track) => !!track.midi && track.instrument !== 'Drum kit' && track.instrument !== 'Note edit' && !sliced(track);

  // The notes the instrument is given: the track's own, as the motion plays them.
  const played = (track) => {
    const t = track.tools;
    return t && t.motion.on && melodic(track) ? H.motion(track.notes, { ...t.motion, key: t.key, mode: t.mode }) : track.notes;
  };
  const changed = (track) => { notesChanged(track); };

  // ---------------------------------------------------------------- playing keys

  let lastChord = null;
  // The pitch a key gives with the lock on.
  function locked(track, pitch) {
    const t = track.tools;
    if (!t || !t.lock.on || !melodic(track)) return pitch;
    return H.snap(pitch, t.lock.follow === 'chord' && lastChord ? H.chordScale(lastChord, t.key, t.mode) : H.scalePcs(t.key, t.mode));
  }
  // The chords the number keys (and the pads) play: the current lane's, else the key's own.
  const bound = (track) => { const t = tools(track), lane = t.lanes[t.lane]; return lane.length ? lane.map((c) => c.chord) : H.diatonic(t.key, t.mode, t.sevenths); };
  function playChord(track, chord, notes) {
    lastChord = chord;
    const t = tools(track);
    const stops = (notes || H.voicing(chord, { octave: t.octave, style: t.voicing })).map((p) => sound(track, p)).filter((s) => typeof s === 'function');
    return () => stops.forEach((s) => s());
  }
  const held = new Map();
  document.addEventListener('keydown', (e) => {
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (!digit || e.repeat || e.ctrlKey || e.metaKey || e.altKey || typingIn(e.target)) return;
    const stops = state.tracks.filter((t) => t.keys !== false && t.tools && t.tools.lock.on && melodic(t)).map((t) => {
      const chord = bound(t)[digit[1] - 1];
      return chord && playChord(t, chord);
    }).filter(Boolean);
    if (!stops.length) return;
    held.set(e.code, stops);
    e.preventDefault();
  });
  document.addEventListener('keyup', (e) => { for (const stop of held.get(e.code) || []) stop(); held.delete(e.code); });

  // ---------------------------------------------------------------- the card before the instrument

  const choose = (value, entries, set, title = '') => {
    const list = make('select', { title });
    for (const [v, text] of entries) list.add(new Option(text, v));
    list.value = value;
    list.onchange = () => set(list.value);
    return list;
  };
  const names = (list) => list.map((v) => [v, v]);
  const keyList = (t, after) => [
    choose(t.key, H.NAMES.map((n, i) => [i, n]), (v) => { t.key = Number(v); after(); }, 'Key'),
    choose(t.mode, names(Object.keys(H.SCALES)), (v) => { t.mode = v; after(); }, 'Scale')];
  const tick = (label, on, set, title) => make('label', { title }, make('input', { type: 'checkbox', checked: on, onchange() { set(this.checked); } }), ` ${label}`);
  const dial = (label, value, min, max, step, show, set, title) => {
    const input = make('input', { type: 'range', min, max, step, value }), out = make('output', { textContent: show(value) });
    input.knobDefault = { Swing: fresh().motion.swing, Density: fresh().motion.density }[label];
    input.oninput = () => { set(Number(input.value)); out.textContent = show(Number(input.value)); };
    return make('label', { title }, label, input, out);
  };

  function device(track) {
    const t = tools(track), m = t.motion;
    const title = make('div', { className: 'title', textContent: 'MIDI tools → instrument' });
    if (!melodic(track)) return make('section', { className: 'device' }, title, make('div', { className: 'body' }, make('small', { textContent: 'Chords and motions need notes with pitches: pick a melodic instrument.' })));
    let settle = null;
    const move = (more) => { Object.assign(m, more); clearTimeout(settle); settle = setTimeout(() => changed(track), 150); };
    const body = [
      make('button', { textContent: 'Chord studio…', title: 'Suggestions, chord sets, sketch lanes and key changes', onclick: () => studio(track) }),
      tick('Motion (play held chords as…)', m.on, (v) => { m.on = v; changed(track); showChain(); }, 'The written notes stay; the instrument plays them this way'),
      ...(m.on ? [
        make('label', {}, 'Kind ', choose(m.kind, names(H.KINDS), (v) => { m.kind = v; m.shape = H.SHAPES[v][0]; changed(track); showChain(); })),
        make('label', {}, 'Shape ', choose(m.shape, names(H.SHAPES[m.kind]), (v) => move({ shape: v }))),
        make('label', {}, 'Rhythm ', choose(m.rhythm, names(Object.keys(H.RHYTHMS)), (v) => move({ rhythm: v }))),
        make('button', { textContent: '🎲 Randomise motion', onclick: () => {
          const any = (list) => list[Math.floor(Math.random() * list.length)];
          m.shape = any(H.SHAPES[m.kind]); m.rhythm = any(Object.keys(H.RHYTHMS)); m.seed = 1 + Math.floor(Math.random() * 1e9); changed(track); showChain();
        } }),
        dial('Swing', m.swing, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => move({ swing: v })),
        dial('Density', m.density, 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => move({ density: v }), 'How many of the rhythm’s hits play'),
        make('label', {}, 'Speed ', choose(m.rate, [[0.5, 'Half'], [1, 'Normal'], [2, 'Double']], (v) => move({ rate: Number(v) }))),
        make('label', {}, 'Quantise ', choose(m.quantize, [[0, 'Off'], [0.25, '1/16'], [0.5, '1/8'], [1, '1 beat']], (v) => move({ quantize: Number(v) }))),
      ] : []),
      tick('Keys lock', t.lock.on, (v) => { t.lock.on = v; showChain(); }, 'Keys you play stay in the scale; number keys 1–9 play chords'),
      ...(t.lock.on ? [
        make('label', {}, 'Stay in ', choose(t.lock.follow, [['scale', 'the key’s scale'], ['chord', 'the last chord’s scale']], (v) => { t.lock.follow = v; })),
        make('div', { className: 'actions' }, ...bound(track).slice(0, 9).map((c, i) => {
          const button = make('button', { textContent: `${i + 1} ${H.name(c)}` });
          let stop = null;
          button.onpointerdown = () => { stop = playChord(track, c); };
          button.onpointerup = button.onpointerleave = () => { if (stop) stop(); stop = null; };
          return button;
        })),
        make('small', { textContent: 'Number keys 1–9 play these: the current sketch lane’s chords, or the key’s own.' }),
      ] : []),
      make('label', {}, 'Key ', ...keyList(t, () => { changed(track); showChain(); })),
    ];
    return make('section', { className: 'device' }, title, make('div', { className: 'body' }, ...body));
  }

  // ---------------------------------------------------------------- the chord studio

  const panel = make('div', { id: 'studio', hidden: true });
  document.head.append(make('style', { textContent: `
    #studio { position: fixed; inset: 60px 40px auto 40px; max-height: calc(100vh - 100px); overflow: auto; z-index: 45; background: #1d2026; border: 1px solid #3a404a; border-radius: 8px; padding: 12px; box-shadow: 0 10px 32px #000b; display: flex; flex-direction: column; gap: 8px; }
    #studio[hidden] { display: none; }
    #studio .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    #studio .row > b { min-width: 92px; }
    #studio .picked { outline: 2px solid #ff9d2e; }
    #studio .lane2 { border: 1px solid #333943; border-radius: 6px; padding: 4px 6px; }
    #studio small { opacity: .7; }
  ` }));
  document.body.append(panel);
  let current = null, tab = 'Suggest', picked = -1, genre = 'Pop', to = { key: 7, mode: 'major' }, playing = [];

  function silence() {
    for (const { timer, stop } of playing) { clearTimeout(timer); if (stop) stop(); }
    playing = [];
  }
  // Plays chords one after another, `beats` each.
  function audition(chords, voicings) {
    silence();
    const track = current, t = tools(track), each = (60 / grid().bpm) * Math.min(t.beats, 2) * 1000;
    const v = voicings || (t.lead ? H.voiceLead(chords, { octave: t.octave, style: t.voicing }) : chords.map((c) => H.voicing(c, { octave: t.octave, style: t.voicing })));
    chords.forEach((c, i) => {
      const entry = {};
      entry.timer = setTimeout(() => {
        entry.stop = playChord(track, c, v[i]);
        entry.timer = setTimeout(() => { entry.stop(); entry.stop = null; }, each * 0.95);
      }, i * each);
      playing.push(entry);
    });
  }

  const lane = () => { const t = tools(current); return t.lanes[t.lane]; };
  const item = (chord) => ({ chord, beats: tools(current).beats, inversion: 0 });
  const voiced = (t, list) => {
    const chords = list.map((x) => x.chord), options = { octave: t.octave, style: t.voicing };
    const led = t.lead ? H.voiceLead(chords, options) : chords.map((c) => H.voicing(c, options));
    return list.map((x, i) => (x.inversion ? H.voicing(x.chord, { ...options, inversion: x.inversion }) : led[i]));
  };
  // A sketch's chords as notes.
  function notesFor(t, list) {
    const v = voiced(t, list);
    let at = 0;
    return list.flatMap((x, i) => { const start = at; at += x.beats; return v[i].map((pitch) => ({ pitch, start, length: x.beats })); });
  }
  const signature = (t, list) => JSON.stringify([list, t.voicing, t.octave, t.lead]);
  // Tracks that play another track's chords take them again when they are written.
  function follow(source) {
    for (const other of state.tracks) {
      if (other === source || !other.tools || other.tools.follows !== source.id) continue;
      let notes = source.notes.map((n) => ({ ...n }));
      if (other.tools.bass) notes = H.chordsIn(notes).map((c) => ({ pitch: c.pitches[0] - 12, start: c.start, length: c.end - c.start }));
      other.notes = notes;
      changed(other);
    }
  }
  // The lane written into the track, in place of what was there. From then on, changes to that
  // sketch are written as they are made.
  function commit(list, n = tools(current).lane) {
    const t = tools(current);
    current.notes = notesFor(t, list);
    t.writtenLane = n;
    t.written = signature(t, list);
    rollPicked.clear();
    changed(current);
    follow(current);
    status(`${list.length} chords written to ${current.name}.`);
  }

  const button = (text, run, title = '') => make('button', { textContent: text, title, onclick: run });
  const chordButton = (c, run, title) => button(H.name(c), run, title);
  const row = (label, ...things) => make('div', { className: 'row' }, make('b', { textContent: label }), ...things);
  const add = (chord) => { const at = picked >= 0 ? picked + 1 : lane().length; lane().splice(at, 0, item(chord)); picked = at; audition([chord]); draw(); };

  function draw() {
    const t = tools(current), l = lane();
    if (picked >= l.length) picked = l.length - 1;
    if (t.writtenLane === t.lane && l.length && t.written !== signature(t, l)) commit(l);
    const sel = l[picked];
    const change = (chord) => { if (!chord) return; sel.chord = chord; audition([chord]); draw(); };
    const out = [
      row('Chord studio', make('span', { textContent: current.name }), ...keyList(t, () => { changed(current); draw(); showChain(); }),
        make('label', {}, 'Voicing ', choose(t.voicing, names(H.VOICINGS), (v) => { t.voicing = v; draw(); })),
        make('label', {}, 'Octave ', choose(t.octave, [2, 3, 4, 5].map((o) => [o, o]), (v) => { t.octave = Number(v); draw(); })),
        make('label', {}, 'Beats ', choose(t.beats, [1, 2, 4, 8].map((o) => [o, o]), (v) => { t.beats = Number(v); for (const x of lane()) x.beats = t.beats; draw(); })),
        tick('Sevenths', t.sevenths, (v) => { t.sevenths = v; draw(); }, 'Suggest four-note chords'),
        tick('Voice leading', t.lead, (v) => { t.lead = v; draw(); }, 'Each chord moves as little as it can from the one before'),
        make('span', { style: 'flex:1' }), button('■ Stop', silence), button('Close', () => { silence(); panel.hidden = true; })),
      row(`Sketch ${t.lane + 1}`, ...l.map((x, i) => {
        const b = button(`${H.name(x.chord)}  ${H.numeralOf(x.chord, t.key)}`, () => { picked = i; audition([x.chord], [voiced(t, l)[i]]); draw(); });
        if (i === picked) b.className = 'picked';
        return b;
      }), ...(l.length ? [button('▶ Play', () => audition(l.map((x) => x.chord), voiced(t, l))), button('Write to track', () => commit(l), 'Replaces the notes on this track; edit them on the piano roll')] : [make('small', { textContent: 'Add chords from below.' })])),
    ];
    if (sel) {
      out.push(row('This chord', make('label', {}, 'Type ', choose(sel.chord.type, Object.keys(H.TYPES).map((k) => [k, H.name({ root: sel.chord.root, type: k })]), (v) => change(H.chord(sel.chord.root, v)))),
        button('Inversion −', () => { sel.inversion--; audition([sel.chord], [voiced(t, l)[picked]]); draw(); }), button('Inversion +', () => { sel.inversion++; audition([sel.chord], [voiced(t, l)[picked]]); draw(); }),
        button('Negative', () => change(H.negative(sel.chord, t.key)), 'Negative harmony: mirrored in the key'),
        button('P', () => change(H.neo(sel.chord, 'P')), 'Parallel'), button('L', () => change(H.neo(sel.chord, 'L')), 'Leading-tone exchange'), button('R', () => change(H.neo(sel.chord, 'R')), 'Relative'),
        button('◀ move', () => { if (picked > 0) { l.splice(picked - 1, 0, ...l.splice(picked, 1)); picked--; draw(); } }), button('move ▶', () => { if (picked < l.length - 1) { l.splice(picked + 1, 0, ...l.splice(picked, 1)); picked++; draw(); } }),
        button('✕ Remove', () => { l.splice(picked, 1); draw(); })));
    }
    out.push(row('', ...['Suggest', 'Explore', 'Sketches', 'Change key'].map((name) => { const b = button(name, () => { tab = name; draw(); }); if (tab === name) b.className = 'picked'; return b; })));
    if (tab === 'Suggest') {
      const s = H.suggest(t.key, t.mode, sel?.chord, t.sevenths);
      for (const [label, list] of [['In key', s.diatonic], ['Borrowed', s.borrowed], ['Adventurous', s.adventurous]]) out.push(row(label, ...list.map((x) => chordButton(x.chord, () => add(x.chord), x.why))));
      out.push(make('small', { textContent: 'Click a chord to hear it and add it after the picked one. Hover to see where it comes from.' }));
    } else if (tab === 'Explore') {
      out.push(row('Style', choose(genre, names(Object.keys(H.PROGRESSIONS)), (v) => { genre = v; draw(); })));
      for (const text of H.PROGRESSIONS[genre]) {
        const chords = H.progression(text, t.key);
        out.push(row('', button('▶', () => audition(chords)), button('Use', () => { t.lanes[t.lane] = chords.map(item); picked = 0; draw(); }), make('span', { textContent: chords.map(H.name).join('  ') }), make('small', { textContent: text })));
      }
    } else if (tab === 'Sketches') {
      t.lanes.forEach((list, n) => {
        const r = row(`Sketch ${n + 1}`, make('span', { textContent: list.map((x) => H.name(x.chord)).join('  ') || '(empty)' }), make('span', { style: 'flex:1' }),
          button('▶', () => audition(list.map((x) => x.chord), voiced(t, list))), button('Edit', () => { t.lane = n; picked = -1; draw(); showChain(); }),
          ...[-1, 1].map((by) => button(by < 0 ? '♭ down' : '♯ up', () => { for (const x of list) x.chord = H.chord(x.chord.root + by, x.chord.type); draw(); })),
          button('Write to track', () => { if (list.length) { t.lane = n; commit(list, n); draw(); } }),
          button('Copy', () => { if (t.lanes.length < 8) { t.lanes.push(list.map((x) => ({ ...x }))); draw(); } }),
          button('✕', () => { if (t.lanes.length > 1) t.lanes.splice(n, 1); else t.lanes[0] = []; t.lane = Math.min(t.lane, t.lanes.length - 1); draw(); showChain(); }));
        r.classList.add('lane2');
        if (n === t.lane) r.classList.add('picked');
        out.push(r);
      });
      if (t.lanes.length < 8) out.push(row('', button('+ New sketch', () => { t.lanes.push([]); t.lane = t.lanes.length - 1; picked = -1; draw(); })));
    } else {
      out.push(row('Go to', choose(to.key, H.NAMES.map((n, i) => [i, n]), (v) => { to.key = Number(v); draw(); }), choose(to.mode, names(Object.keys(H.SCALES)), (v) => { to.mode = v; draw(); }),
        make('small', { textContent: `from ${H.NAMES[t.key]} ${t.mode}` })));
      out.push(row('Fifths', ...Array.from({ length: 12 }, (_, i) => button(H.NAMES[(i * 7) % 12], () => { to.key = (i * 7) % 12; draw(); }, 'The circle of fifths'))));
      for (const p of H.pathways(t.key, t.mode, to.key, to.mode)) {
        out.push(row('', button('▶', () => audition(p.chords)), button('Add to sketch', () => { lane().push(...p.chords.map(item)); draw(); }), make('span', { textContent: p.chords.map(H.name).join('  →  ') }), make('small', { textContent: p.title })));
      }
    }
    panel.replaceChildren(...out);
  }

  function studio(track) {
    current = track;
    picked = tools(track).lanes[tools(track).lane].length - 1;
    panel.hidden = false;
    draw();
  }

  return { device, played, locked, studio, tools, notesFor, signature };
})();
