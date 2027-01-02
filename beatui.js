// The drum machine's screen: eight channels, their sound, and a pattern sequencer that writes the
// track's notes. Shares app.js's and tracks.js's state.
'use strict';

const BeatUI = (() => {
  const B = BeatSynth;
  let panel = null, track = null, chosen = 0, morphing = null, timer = null, shownStep = -1;
  let settle = null;

  // (And a 'Drum sound': one sound of a kit, played by pitch, with no sequencer.)
  const single = () => track.instrument === 'Drum sound';
  const kit = () => (single() ? track.drum : track.kit);
  const setKit = (k) => { if (single()) track.drum = k; else track.kit = k; };
  // The screen serves the drum machine, and a Sampler's slices or pads (its "step pads"), which have
  // the same sequencer. These say which is which.
  const sampled = () => track.instrument === 'Sampler';
  const count = () => (!sampled() ? kit().channels.length : track.sample.slicing === 'pads' ? track.sample.pads.length : Math.min(B.MOST, track.sample.slices.length - 1));
  // The sounds as the pattern shown has them: its own where it keeps some.
  const chans = () => kit().channels.map((c, i) => B.ownSound(kit().seq, i, kit().seq.at) || c);
  const ownNow = () => !!kit().seq.patterns[kit().seq.at].own;
  const serials = new WeakMap();
  let serial = 0;
  const stamp = (c) => JSON.stringify(c, (k, v) => { if (!ArrayBuffer.isView(v)) return v; if (!serials.has(v)) serials.set(v, ++serial); return serials.get(v); });
  const nameOf = (i) => (!sampled() ? chans()[i].name : track.sample.slicing === 'pads' ? track.sample.pads[i]?.name || '(empty)' : `Slice ${i + 1}`);
  const picked = () => (sampled() ? Math.min(track.sample.sel || 0, count() - 1) : chosen);
  const muted = (i) => !!(sampled() ? track.sample.mute?.[i] : kit().mute[i]);
  const blankSeq = () => ({ ...B.fresh().seq, patterns: Array.from({ length: 12 }, B.blank) });
  const seqNow = () => (sampled() ? track.sample.seq || blankSeq() : kit().seq);
  // The notes a sequence makes for this track.
  const written = (seq) => (sampled() ? B.notes(seq).filter((n) => n.pitch - B.BASE < count()).map((n) => ({ ...n, pitch: n.pitch - B.BASE + Midi.SLICE_BASE })) : B.notes(seq));
  // A change to the sounds: heard as it plays, and the track is made again once it comes to rest.
  function sounds(change) {
    const was = chans(), shared = kit().channels, own = ownNow();
    const next = { ...kit(), channels: was.map((c) => ({ ...c })), mute: kit().mute.slice() };
    change(next);
    if (own) {
      // What changed goes to this pattern alone; the shared sounds stay as they were.
      const at = next.seq.at, kept = { ...next.seq.patterns[at].sounds };
      next.channels.forEach((c, i) => { if (i < was.length && stamp(c) !== stamp(was[i])) kept[i] = c; });
      next.seq = { ...next.seq, patterns: next.seq.patterns.map((p, n) => (n === at ? { ...p, sounds: kept } : p)) };
      next.channels = [...shared, ...next.channels.slice(shared.length)];
    }
    setKit(next);
    instrumentMoved(track);
    clearTimeout(settle);
    if (!source) settle = setTimeout(() => { if (state.tracks.includes(track)) notesChanged(track); }, 200);
  }
  // A change to the patterns: the track's notes are written again from them.
  function steps(change) {
    const old = seqNow();
    const seq = { ...old, patterns: old.patterns.map((p) => ({ ...p, rows: p.rows.map((r) => ({ ...r })) })), chain: old.chain.slice() };
    change(seq);
    seq.patterns = seq.patterns.map((p) => B.widen(p, count()));
    // (A step that is taken out takes its held length with it.)
    seq.patterns = seq.patterns.map((p) => ({ ...p, rows: p.rows.map((r) => (r.l ? { ...r, l: Object.fromEntries(Object.entries(r.l).filter(([i]) => (r.t >> i) & 1)) } : r)) }));
    if (!sampled()) {
      track.kit = { ...kit(), seq };
      rewrite(old, seq);
      notesChanged(track);
      if (state.selected === track) showRoll();
      seen.sig = noteSig();
    }
    else {
      // (Notes drawn by hand stay until an edit changes what the steps themselves make.)
      track.sample.seq = seq;
      if (JSON.stringify(written(old)) === JSON.stringify(written(seq))) { /* nothing new */ }
      // (Several clips keep their own notes: only what the change is about is touched.)
      else if ((track.midiClips || []).length > 1) { rewrite(old, seq); notesChanged(track); if (state.selected === track) showRoll(); }
      else write(seq);
    }
    show();
  }
  function write(seq) {
    track.notes = written(seq);
    notesChanged(track);
    if (state.selected === track) showRoll();
  }
  // A row's title or a pad: that sound is picked, heard, and its settings brought into view.
  function choose(i) {
    if (!sampled()) {
      chosen = i;
      playNote(track, B.BASE + i, 0.5, 1.5);
      show();
      panel.querySelector('.beatKnobs').scrollIntoView({ block: 'nearest' });
      return;
    }
    if (track.sample.slicing === 'pads' && !track.sample.pads[i]) return;
    track.sample.sel = i;
    devicesTab = false;
    state.selected = track;
    showSelected();
    hitPad(track, i);
    show();
    (document.querySelector('.device.sampler .randomAll') || chains).scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------ the grid and the notes
  // The drum machine's grid shows the track's notes, so what is drawn, moved or stretched in the
  // piano roll is there too. The patterns are laid along the song in chain order from the start of
  // each clip, and a change to the grid touches only the notes it is about.
  const NEAR = 1e-3;
  let occ = 0; // which time round of the pattern shown the grid has in view
  const rateOf = (seq) => B.RATES[seq.rate][1];
  const swungBy = (seq, i) => (i % 2 ? seq.swing * rateOf(seq) * 0.5 : 0);
  const anchors = () => {
    const clips = (track.midiClips || []).slice().sort((a, b) => a.start - b.start);
    return clips.length ? clips.map((c) => ({ at: c.start - (c.phase || 0), from: c.start, end: c.start + c.length, cut: !!c.cut })) : [{ at: 0, from: 0, end: Infinity }];
  };
  // Whether the pattern may write a note at a beat: in a clip (or past an end that was pulled in,
  // where it is put by). Nothing is written between clips, which would join or bring them back.
  function allowed(start) {
    const clips = track.midiClips || [];
    return !clips.length || clips.some((c) => start >= c.start - NEAR && start < c.start + c.length - NEAR)
      || clips.some((c) => c.cut && start >= c.start + c.length - NEAR && start < c.cut - NEAR);
  }
  // The stretches of the song that are pattern `which`.
  function windows(seq, which) {
    const out = [], rate = rateOf(seq), total = seq.loops * seq.chain.reduce((n, w) => n + seq.patterns[w].len * rate, 0);
    for (const a of anchors()) {
      let t = a.at;
      const stop = a.end < Infinity ? a.end : a.at + total;
      for (let n = 0; n < 512 && t < stop - NEAR; n++) {
        const idx = seq.chain[n % seq.chain.length], size = seq.patterns[idx].len * rate;
        if (idx === which && t + size > a.from + NEAR && !out.some((w) => Math.abs(w.at - t) < NEAR)) out.push({ at: t, size });
        t += size;
      }
    }
    return out.sort((x, y) => x.at - y.at);
  }
  const notesIn = (w, seq, ch, i) => {
    const rate = rateOf(seq);
    return track.notes.filter((n) => n.pitch === B.BASE + ch && n.start >= w.at - NEAR && n.start < w.at + w.size - NEAR && Math.floor((n.start - w.at + NEAR) / rate) === i);
  };
  // What each step of the pattern shown holds.
  function gridView() {
    const seq = seqNow(), p = B.widen(seq.patterns[seq.at], count()), rate = rateOf(seq);
    const all = sampled() ? [] : windows(seq, seq.at);
    occ = Math.max(0, Math.min(occ, all.length - 1));
    const w = all[occ];
    const cells = Array.from({ length: count() }, (_, ch) => Array.from({ length: p.len }, (_, i) => {
      const row = p.rows[ch];
      // (A pattern the chain does not play has no notes: its steps are what there is.)
      if (!w) {
        const hit = !!((row.t >> i) & 1);
        return { hit, long: (hit && row.l && row.l[i]) || 1, off: 0, fill: !!((row.f >> i) & 1), accent: !!((row.a >> i) & 1), notes: [] };
      }
      const notes = notesIn(w, seq, ch, i), n = notes[0];
      if (!n) return { hit: false, long: 1, off: 0, notes };
      const off = (n.start - w.at - i * rate - swungBy(seq, i)) / rate;
      return { hit: true, long: n.hold ? n.length / rate : 1, off: Math.abs(off) > 0.02 ? off : 0, fill: notes.length > 1, accent: n.velocity === undefined || n.velocity > 0.99, notes };
    }));
    return { seq, p, cells, all, w };
  }
  // Which step covers this one (itself, or a hit held over it), or -1.
  const headOf = (row, i) => {
    for (let h = i; h >= 0; h--) if (row[h].hit) return h === i || h + Math.ceil(row[h].long - 0.02) > i ? h : -1;
    return -1;
  };

  function setRow(ch, change) {
    const seq = seqNow();
    const patterns = seq.patterns.map((p, n) => {
      if (n !== seq.at) return p;
      const rows = B.widen(p, count()).rows.map((r) => ({ ...r }));
      rows[ch].l = { ...rows[ch].l };
      change(rows[ch]);
      if (!Object.keys(rows[ch].l).length) delete rows[ch].l;
      return { ...p, rows };
    });
    track.kit = { ...kit(), seq: { ...seq, patterns } };
  }
  function notesEdited() {
    notesChanged(track);
    if (state.selected === track) showRoll();
    seen.sig = noteSig();
    show();
  }
  const holdNote = (n, rate, long) => {
    if (long > 1) { n.length = long * rate; n.hold = true; } else { n.length = rate * 0.9; delete n.hold; }
  };
  // A hit at a step, every time the pattern comes round.
  function addHit(ch, i, long = 1) {
    const seq = seqNow(), rate = rateOf(seq);
    setRow(ch, (r) => { r.t |= 1 << i; if (long > 1) r.l[i] = long; else delete r.l[i]; });
    for (const w of windows(seq, seq.at)) {
      const there = notesIn(w, seq, ch, i);
      if (there.length) { if (long > 1) holdNote(there[0], rate, long); continue; }
      const note = { pitch: B.BASE + ch, start: w.at + i * rate + swungBy(seq, i), length: rate * 0.9, velocity: 0.7, pat: seq.at };
      holdNote(note, rate, long);
      if (allowed(note.start)) track.notes.push(note);
    }
    notesEdited();
  }
  // The notes at the same places in every time round as those shown at a step.
  function alike(ch, cell, view) {
    if (!view.w) return [];
    const places = cell.notes.map((n) => n.start - view.w.at);
    return view.all.map((w) => track.notes.filter((n) => n.pitch === B.BASE + ch && places.some((o) => Math.abs(n.start - w.at - o) < NEAR)));
  }
  function dropHit(ch, i, view) {
    const gone = new Set(alike(ch, view.cells[ch][i], view).flat());
    setRow(ch, (r) => { r.t &= ~(1 << i); r.a &= ~(1 << i); r.f &= ~(1 << i); delete r.l[i]; });
    track.notes = track.notes.filter((n) => !gone.has(n));
    notesEdited();
  }
  // A hit made longer, or (at one step) left to ring again.
  function stretchHit(ch, i, long, view) {
    const rate = rateOf(view.seq), over = new Set();
    setRow(ch, (r) => { r.t |= 1 << i; if (long > 1) r.l[i] = long; else delete r.l[i]; });
    for (const notes of alike(ch, view.cells[ch][i], view)) {
      if (!notes.length) continue;
      holdNote(notes[0], rate, long);
      // (A fill held is one hit.)
      if (long > 1) notes.slice(1).forEach((n) => over.add(n));
    }
    track.notes = track.notes.filter((n) => !over.has(n));
    notesEdited();
  }

  // A change to the patterns as a whole (length, swing, chain and so on): the notes it makes
  // differently are changed, and those drawn or moved by hand are left where they are.
  function rewrite(old, seq) {
    const clips = anchors(), at = (n) => `${n.pitch}|${n.start.toFixed(3)}`, whole = (n) => `${at(n)}|${n.length.toFixed(3)}|${n.velocity}`;
    const timing = JSON.stringify(old.patterns.map((p) => p.rows.map((r) => [r.t, r.a, r.f]))) === JSON.stringify(seq.patterns.map((p) => p.rows.map((r) => [r.t, r.a, r.f])));
    const index = new Map(track.notes.map((n) => [at(n), n])), gone = new Set(), added = [];
    clips.forEach((a, k) => {
      const generated = (s) => written(s).map((n) => ({ ...n, start: n.start + a.at }));
      const had = generated(old), want = generated(seq);
      const total = had.reduce((n, x) => Math.max(n, x.start + x.length), a.at);
      const stop = clips[k + 1] ? clips[k + 1].from : a.cut || a.end < total - NEAR ? a.end : Infinity;
      const inside = (n) => n.start >= a.from - NEAR && n.start < stop - NEAR && allowed(n.start);
      const sorted = (l) => l.filter(inside).sort((x, y) => x.pitch - y.pitch || x.start - y.start);
      const was = sorted(had), now = sorted(want);
      if (timing && was.length === now.length && was.every((n, j) => n.pitch === now[j].pitch)) {
        // The same hits at other times: each takes its note along, if it is still where it was put.
        const moved = was.map((n) => index.get(at(n)));
        moved.forEach((note, j) => {
          if (!note) return;
          if (Math.abs(was[j].start - now[j].start) > NEAR) note.start += now[j].start - was[j].start;
          if (Math.abs(was[j].length - now[j].length) > NEAR && Math.abs(note.length - was[j].length) < NEAR) note.length = now[j].length;
        });
        return;
      }
      const keep = new Set(now.map(whole)), before = new Set(was.map(whole));
      for (const n of was) if (!keep.has(whole(n)) && index.has(at(n))) gone.add(index.get(at(n)));
      for (const n of now) if (!before.has(whole(n))) added.push(n);
    });
    const notes = track.notes.filter((n) => !gone.has(n)), taken = new Set(notes.map(at));
    track.notes = [...notes, ...added.filter((n) => !taken.has(at(n)))];
  }
  function clearPattern() {
    const seq = seqNow(), spans = sampled() ? [] : windows(seq, seq.at);
    if (spans.length) track.notes = track.notes.filter((n) => n.pitch - B.BASE >= count() || !spans.some((w) => n.start >= w.at - NEAR && n.start < w.at + w.size - NEAR));
    steps((s) => { s.patterns[s.at] = B.blank(); });
  }

  // Notes changed elsewhere (the piano roll, a clip moved): the grid goes to the time round they
  // are in and is drawn again.
  const noteSig = () => track.notes.map((n) => `${n.pitch},${n.start.toFixed(3)},${n.length.toFixed(3)},${n.hold ? 1 : 0}`);
  const seen = { sig: [], track: null };
  function notesMoved() {
    if (sampled() || single()) return false;
    const now = noteSig();
    if (seen.track !== track) { seen.track = track; seen.sig = now; return false; }
    if (now.length === seen.sig.length && now.every((x, i) => x === seen.sig[i])) return false;
    const old = new Set(seen.sig), changed = track.notes.filter((n, i) => !old.has(now[i])), fresh = changed[0];
    seen.sig = now;
    // (A few notes edited are shown; a whole clip moved leaves the view where it is.)
    if (fresh && changed.length <= 8) {
      const seq = seqNow(), i = windows(seq, seq.at).findIndex((w) => fresh.start >= w.at - NEAR && fresh.start < w.at + w.size - NEAR);
      if (i >= 0) occ = i;
    }
    return true;
  }
  function roundPicker(view) {
    const beat = (w) => `${Math.floor(w.at / 4) + 1}.${Math.floor(w.at % 4) + 1}`;
    const el = make('select', { title: 'Which time the pattern comes round is shown; a change to a step is made to them all' }, ...view.all.map((w, i) => new Option(`bar ${beat(w)}`, i)));
    el.value = occ;
    el.onchange = () => { occ = Number(el.value); show(); };
    return el;
  }

  // ------------------------------------------------------------ pressing and dragging steps
  // Press an empty step and drag for a held hit; drag the right end of a hit to stretch it; click a
  // hit to hear it, twice to take it out.
  function wire(cells, ch, view, pick) {
    const row = view.cells[ch];
    cells.forEach((cell, i) => {
      const head = headOf(row, i);
      cell.classList.toggle('has', head === i);
      cell.classList.toggle('on', head === i);
      cell.classList.toggle('held', head >= 0 && head !== i);
      cell.classList.toggle('long', head >= 0 && row[head].long > 1.02);
      if (head === i && row[i].off) { cell.classList.add('off'); cell.style.setProperty('--off', `${Math.round(row[i].off * 100)}%`); }
      cell.title = head >= 0 ? 'Click to hear it, double-click or right-click to remove it; drag its right end to stretch it' : 'Click to add a hit, or drag to add a held one';
      const end = head >= 0 ? head + Math.max(1, Math.ceil(row[head].long - 0.02)) - 1 : -1;
      const click = () => {
        pick(ch);
        if (head < 0) { addHit(ch, i); audition(ch); return; }
        if (again(ch, head)) { dropHit(ch, head, view); return; }
        show();
        audition(ch);
      };
      cell.onclick = (e) => { if (!e.detail) click(); }; // (a key press)
      cell.oncontextmenu = (e) => { e.preventDefault(); if (head >= 0) { pick(ch); dropHit(ch, head, view); } };
      cell.onpointerdown = (down) => {
        if (down.button !== 0) return;
        down.preventDefault();
        cell.setPointerCapture(down.pointerId);
        const box = cell.getBoundingClientRect();
        const stretching = head >= 0 && i === end && down.clientX > box.right - Math.min(7, box.width / 3);
        const from = head >= 0 ? head : i;
        let to = from, dragged = false;
        const under = (x) => {
          let at = from;
          cells.forEach((c, n) => { if (n >= from && x >= c.getBoundingClientRect().left) at = n; });
          return at;
        };
        cell.onpointermove = (e) => {
          if (head >= 0 && !stretching) return;
          to = under(e.clientX);
          dragged = dragged || (stretching ? to !== end : to !== i);
          if (!dragged) return;
          cells.forEach((c, n) => c.classList.toggle('drag', n >= from && n <= to));
        };
        const done = (e) => {
          cell.onpointermove = cell.onpointerup = cell.onpointercancel = null;
          cells.forEach((c) => c.classList.remove('drag'));
          if (e.type === 'pointercancel') return;
          if (!dragged) { click(); return; }
          pick(ch);
          if (head >= 0) stretchHit(ch, head, to - head + 1, view);
          else { addHit(ch, from, to - from + 1); }
          audition(ch);
        };
        cell.onpointerup = cell.onpointercancel = done;
      };
    });
  }

  // ------------------------------------------------------------ playing the chain
  // Play here goes round the pattern chain of this track alone, and puts the loop, the cursor and the
  // solos back when it stops.
  let run = null;
  function chainRange() {
    const seq = seqNow(), { bpm, offset } = grid(), a = Math.max(0, Math.round(offset * state.sr));
    const beats = seq.chain.reduce((n, w) => n + seq.patterns[w].len * B.RATES[seq.rate][1], 0);
    return [a, a + Math.round((beats * 60 * state.sr) / bpm)];
  }
  function playChain() {
    if (run) { endChain(); show(); return; }
    if (source) stop();
    const range = chainRange();
    run = { loop: $('loop').checked, range: state.loop, cursor: state.cursor, solo: state.tracks.map((t) => [t, t.solo]), heard: false, at: range.join() };
    // (Sounds taken out of this kit into tracks of their own play along with it.)
    for (const t of state.tracks) t.solo = t === track || t.splitFrom === track.id;
    lanes();
    audioChanged();
    $('loop').checked = true;
    state.loop = range;
    state.cursor = range[0];
    play(range[0]);
    show();
  }
  function endChain() {
    if (!run) return;
    const was = run;
    run = null;
    if (source) stop();
    for (const [t, solo] of was.solo) t.solo = solo;
    $('loop').checked = was.loop;
    state.loop = was.range;
    state.cursor = was.cursor;
    lanes();
    audioChanged();
    draw();
  }
  // Keeps the loop on the chain as it is edited, and notices playing being stopped from elsewhere.
  function keepChain() {
    if (!run) return;
    if (source) run.heard = true;
    else if (run.heard) { endChain(); show(); return; }
    const range = chainRange();
    if (range.join() === run.at) return;
    run.at = range.join();
    setLoop(range);
  }

  let held = false; // a pointer is down
  window.addEventListener('pointerdown', () => { held = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { held = false; }, true);
  // A click on a hit already there plays it; a second one straight after takes it out.
  let lastHit = null;
  function again(ch, i) {
    const key = `${track.id}:${seqNow().at}:${ch}:${i}`, twice = !!lastHit && lastHit.key === key && performance.now() - lastHit.at < 400;
    lastHit = twice ? null : { key, at: performance.now() };
    return twice;
  }
  const audition = (ch) => playNote(track, B.BASE + ch, 0.5, 1.5);

  function hear(ch) {
    if (sampled()) return;
    if (!source) playNote(track, single() ? kit().root : B.BASE + ch, 0.5, single() ? 3 : 1.5);
  }

  const slider = (label, value, min, max, set, { log = false, show: text = (v) => v.toFixed(0), done, home } = {}) => {
    const at = log ? Math.log(value / min) / Math.log(max / min) : value;
    const input = make('input', log ? { type: 'range', min: 0, max: 1, step: 0.001, value: at } : { type: 'range', min, max, step: (max - min) / 200, value: at });
    if (home !== undefined) input.knobDefault = log ? Math.log(home / min) / Math.log(max / min) : home;
    const out = make('output', { textContent: text(value) });
    input.oninput = () => { const v = log ? min * (max / min) ** Number(input.value) : Number(input.value); out.textContent = text(v); set(v); };
    input.onchange = () => { if (done) done(); };
    return make('label', {}, label, input, out);
  };
  const choice = (label, names, value, set) => {
    const pick = make('div', { className: 'seg' }, ...names.map((name, n) => make('button', { textContent: name, className: n === value ? 'on' : '', onclick: () => { set(n); } })));
    return make('div', { className: 'choice' }, make('span', { textContent: label }), pick);
  };

  // ------------------------------------------------------------ layers
  // A pad's sounds: the first is the pad's own settings, the others are in its `layers`.
  let layerAt = 0;
  const layersOf = (c) => [c, ...(c.layers || [])].map((l, i) => ({ l, i })).filter(({ l }) => !l.gone);
  // The layer being worked on, by its number (0 is the pad's own).
  const current = () => { const list = layersOf(chans()[chosen]); return (list.find((x) => x.i === layerAt) || list[0]).i; };
  const layer = () => { const c = chans()[chosen], i = current(); return i ? c.layers[i - 1] : c; };
  // Changes one layer of sound `ch`, leaving every other object as it was.
  function editLayer(ch, i, change) {
    sounds((k) => {
      const c = k.channels[ch];
      if (!i) change(c);
      else { c.layers = c.layers.map((l, n) => (n === i - 1 ? { ...l } : l)); change(c.layers[i - 1]); }
    });
  }
  // The drawn curves of a synth layer: which one is on show is picked in a row of buttons (a dot on
  // those that have a curve). Pitch is there when its pitch moves by an envelope.
  let curveShown = 'pitch';
  function envelopes(ch, at, sound) {
    const targets = [{ key: 'pitch', name: 'Pitch' }, ...B.ENV_TARGETS], shown = curveShown;
    const drawn = (key) => (key === 'pitch' ? sound.mod === 3 : !!(layer().envs && layer().envs[key]));
    const pick = make('div', { className: 'bar' }, make('strong', { textContent: 'Curves' }), make('div', { className: 'seg' },
      ...targets.map((t) => make('button', { textContent: `${t.name}${drawn(t.key) ? ' •' : ''}`, className: t.key === shown ? 'on' : '', onclick: () => { curveShown = t.key; show(); } }))));
    const target = targets.find((t) => t.key === shown);
    // The pitch follows a drawn curve only when its "Pitch moves" is set to Envelope.
    if (shown === 'pitch' && sound.mod !== 3) {
      return [pick, make('div', { className: 'bar' }, make('button', { textContent: 'Draw the pitch envelope', title: 'Sets Pitch moves to Envelope, in place of what moves it now',
        onclick: () => { editLayer(ch, at, (x) => { x.mod = 3; if (!x.pitchEnv) x.pitchEnv = B.startEnv(layer()); }); hear(ch); show(); } }))];
    }
    const shared = { done: () => { hear(ch); wave(); }, bpm: () => grid().bpm, length: () => B.seconds(layer()) * 1000, key: `${track.id}:${ch}:${at}:${shown}` };
    if (shown === 'pitch') {
      return [pick, PitchUI.editor({ ...shared, get: () => layer().pitchEnv || B.startEnv(layer()), set: (points) => editLayer(ch, at, (x) => { x.pitchEnv = points; }) })];
    }
    const put = (points) => editLayer(ch, at, (x) => {
      const envs = { ...x.envs };
      if (points) envs[shown] = points; else delete envs[shown];
      if (Object.keys(envs).length) x.envs = envs; else delete x.envs;
    });
    return [pick, PitchUI.editor({ ...shared, target, get: () => (layer().envs && layer().envs[shown]) || [[0, 0, 0]], set: put, reset: () => put(null) })];
  }
  // The sound as a whole is changed, and the screen made again.
  function relayer(ch, change) {
    sounds((k) => { k.channels[ch] = change(k.channels[ch]); });
    notesChanged(track);
    hear(ch);
    show();
  }
  const synthLayer = (l) => { const { layers, off, gone, choke, ...own } = l; return own; };
  // A layer that modulates another is known by a number of its own.
  // Right-clicking a knob offers the modulators, as everywhere else.
  function modulable(row, spec) {
    if (!spec) return row;
    ModRack.target(row, { ...spec, holder: track, device: 'instrument' });
    autoInstrument(row, track, spec);
    const menu = row.oncontextmenu;
    // (The track's devices are shown first, that the modulator can be seen and set below.)
    row.oncontextmenu = (event) => { if (state.selected !== track) { devicesTab = false; select(track); chainRow(); } menu.call(row, event); };
    return row;
  }
  // Modulation of the sounds follows them as sounds or layers are taken away.
  function rekey(change) {
    const moved = (key) => { if (!key.startsWith('drum:')) return key; const [, ch, i, k] = key.split(':'); const to = change(Number(ch), Number(i)); return to && `drum:${to[0]}:${to[1]}:${k}`; };
    if (track.modLinks) track.modLinks = track.modLinks.flatMap((l) => { if (l.where !== 'inst') return [l]; const key = moved(l.key); return key ? [{ ...l, key }] : []; });
    if (track.instAuto) track.instAuto = track.instAuto.flatMap((a) => { const key = moved(a.key); return key ? [{ ...a, key }] : []; });
  }
  const newLid = (c) => 1 + Math.max(0, ...[c, ...(c.layers || [])].map((l) => l.lid || 0));
  function addLayer(ch, made) {
    layerAt = (chans()[ch].layers || []).length + 1;
    relayer(ch, (c) => ({ ...c, layers: [...(c.layers || []), made] }));
  }
  async function addSample(ch, file) {
    status(`Reading ${file.name}…`);
    try {
      const decoded = await decode(file);
      const data = Synth.trim(DSP.mono(decoded.track), decoded.sr).slice(0, 10 * decoded.sr);
      addLayer(ch, { ...B.SAMPLE, name: file.name.replace(/\.[^.]+$/, ''), data, rate: decoded.sr });
      status(`${file.name} is a layer of sound ${ch + 1}.`);
    } catch (e) {
      status(`Couldn't read ${file.name}.`);
    }
  }
  function removeLayer(ch, i) {
    layerAt = 0;
    const next = i ? -1 : (chans()[ch].layers || []).findIndex((l) => !l.sample);
    rekey((c, l) => (c !== ch ? [c, l] : l === i ? null : i ? [c, l > i ? l - 1 : l] : next < 0 ? [c, l] : [c, l === next + 1 ? 0 : l > next + 1 ? l - 1 : l]));
    relayer(ch, (c) => {
      if (i) return { ...c, layers: c.layers.filter((_, n) => n !== i - 1) };
      // The first goes: another synth layer takes its place, or it is left out.
      const next = (c.layers || []).findIndex((l) => !l.sample);
      if (next < 0) return { ...c, gone: 1 };
      return { ...synthLayer(c.layers[next]), name: c.name, choke: c.choke, off: c.layers[next].off, layers: c.layers.filter((_, n) => n !== next) };
    });
  }
  // Files dropped on an element become sample layers of sound `ch`.
  function takesFiles(el, ch) {
    el.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); } };
    el.ondrop = async (e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      chosen = ch;
      for (const file of [...e.dataTransfer.files]) await addSample(ch, file);
    };
    return el;
  }
  function layerTabs() {
    const ch = chosen, c = chans()[ch], list = layersOf(c), at = current();
    const pick = make('input', { type: 'file', accept: 'audio/*,.wav', multiple: true, hidden: true });
    pick.onchange = async () => { for (const file of [...pick.files]) await addSample(ch, file); };
    return takesFiles(make('div', { className: 'beatLayers', title: 'Layers sound together. Drop a sound file here to add it as one.' },
      make('strong', { textContent: 'Layers' }),
      ...list.map(({ l, i }, n) => make('span', { className: 'layer' },
        make('button', { textContent: `${n + 1} ${l.sample ? l.name : 'Synth'}`, className: i === at ? 'on' : '', onclick: () => { layerAt = i; show(); } }),
        make('button', { textContent: 'M', title: 'Mute only this layer; Shift+click for several', className: l.off ? 'muted' : '', onclick: (event) => {
          const next = switched(list.map((x) => x.i), i, (j) => list.find((x) => x.i === j).l.off, event);
          list.forEach((x, n) => { if (!!x.l.off !== next[n]) editLayer(ch, x.i, (y) => { y.off = next[n]; }); });
          notesChanged(track);
          show();
        } }))),
      make('button', { textContent: '+ Synth', onclick: () => addLayer(ch, { ...B.PLAIN, name: 'Synth' }) }),
      make('button', { textContent: '+ Sample', onclick: () => pick.click() }),
      make('button', { textContent: 'Duplicate', title: 'Adds a copy of the layer shown', onclick: () => { const { lid, ...copy } = synthLayer(layer()); addLayer(ch, copy); } }),
      ...(list.length > 1 ? [make('button', { textContent: 'Delete', title: 'Takes the layer shown off this pad', onclick: () => removeLayer(ch, at) })] : []),
      pick), ch);
  }
  // A sample layer's playback editor: the same one the sampler has.
  function layerEdit(c) {
    const ch = chosen, at = current(), part = () => (at ? chans()[ch].layers[at - 1] : chans()[ch]);
    const after = () => { hear(ch); wave(); };
    return SampleEdit.panel({
      data: c.data, sr: c.rate, className: 'layerWave', pitch: 'tune',
      get: (k) => (k === 'semis' ? part().tune : part()[k]),
      set: (k, v) => editLayer(ch, at, (x) => { x[k === 'semis' ? 'tune' : k] = v; }),
      loop: { get: () => !!part().loop, set: (on) => editLayer(ch, at, (x) => { x.loop = on ? 1 : 0; }) },
      done: () => { after(); show(); },
    });
  }

  function sampleKnobs(c, s, group) {
    const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(0)} ms`);
    return [group(`Sample: ${c.name}`, s('Tune', 'tune', -36, 36, { show: (v) => `${v.toFixed(1)} st` }), ...(c.data && c.data.length > 1 ? [layerEdit(c)] : []),
      s('Attack', 'attack', 0, 1500, { show: ms }), s('Decay', 'decay', 0, 5000, { show: (v) => (v ? ms(v) : 'All') }),
      s('Level', 'level', -36, 12, { show: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB` }), s('Pan', 'pan', -1, 1, { show: (v) => (v ? `${v < 0 ? 'L' : 'R'} ${Math.round(Math.abs(v) * 100)}` : 'C') }))];
  }

  function fmKnobs(c, s, group, pick) {
    const ch = chosen, at = current(), sound = chans()[ch];
    const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(0)} ms`);
    const others = layersOf(sound).map(({ l, i }, n) => ({ l, i, name: `Layer ${n + 1}` })).filter(({ l, i }) => !l.sample && i !== at);
    const by = others.findIndex(({ l }) => l.lid && l.lid === c.fmFrom);
    return group('FM', s('Amount', 'fm', 0, 20, { show: (v) => (v ? v.toFixed(1) : 'Off') }), choice('Tuned', ['Ratio', 'Fixed Hz'], c.fmMode || 0, pick('fmMode')),
      c.fmMode ? s('Modulator Hz', 'fmHz', 1, 8000, { log: true, show: (v) => `${v.toFixed(0)} Hz` }) : s('Ratio', 'fmRatio', 0.25, 16, { show: (v) => v.toFixed(2) }),
      s('Mod attack', 'fmA', 0, 1500, { show: ms }), s('Mod decay', 'fmD', 5, 5000, { log: true, show: ms }), choice('Mod wave', B.WAVES, c.fmWave || 0, pick('fmWave')),
      s('Feedback', 'fmFb', 0, 1, { show: (v) => `${Math.round(v * 100)}%` }),
      ...(others.length ? [choice('Modulated by', ['None', ...others.map((o) => o.name)], by + 1, (n) => {
        sounds((k) => {
          const all = k.channels[ch] = { ...k.channels[ch], layers: (k.channels[ch].layers || []).map((l) => ({ ...l })) };
          const part = (i) => (i ? all.layers[i - 1] : all);
          const source = n ? part(others[n - 1].i) : null;
          if (source && !source.lid) source.lid = newLid(all);
          part(at).fmFrom = source ? source.lid : 0;
        });
        hear(ch);
        show();
      }), ...(by < 0 ? [] : [s('Depth', 'fmFromAmt', 0, 20, { show: (v) => v.toFixed(1) })])] : []));
  }

  function knobs() {
    const ch = chosen, at = current(), c = layer();
    const set = (key) => (v) => editLayer(ch, at, (x) => { x[key] = v; });
    const after = () => { hear(chosen); wave(); };
    const pick = (key) => (n) => { set(key)(n); after(); show(); };
    const targets = new Map(ModRack.ofInstrument(track).map((t) => [t.key, t]));
    const s = (label, key, min, max, opts = {}) => modulable(slider(label, c[key] ?? B.PLAIN[key], min, max, set(key), { home: (c.sample ? B.SAMPLE : B.sound(c.name))[key], ...opts, done: after }), targets.get(`drum:${ch}:${at}:${key}`));
    const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(0)} Hz`), ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(0)} ms`);
    const pct = (v) => `${Math.round(v * 100)}%`, db = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`, st = (v) => `${v.toFixed(0)} st`;
    const group = (title, ...parts) => make('section', {}, make('h4', { textContent: title }), ...parts);
    if (c.sample) return sampleKnobs(c, s, group);
    return [
      group('Oscillator', choice('Wave', B.WAVES, c.wave, pick('wave')), s('Frequency', 'freq', 20, 20000, { log: true, show: hz }), choice('Pitch moves', B.MODS, c.mod, (n) => {
        // (A sound taking up the envelope starts from the fall it had.)
        if (n === 3 && !c.pitchEnv) set('pitchEnv')(B.startEnv(c));
        pick('mod')(n);
      }),
        ...(c.mod === 3 ? [] : [s('By', 'modAmt', -96, 96, { show: st }), s(c.mod === 0 ? 'Over (ms)' : 'Rate (Hz)', 'modRate', 1, 2000, { log: true })]), s('Attack', 'oA', 0, 1500, { show: ms }), s('Decay', 'oD', 10, 3000, { log: true, show: ms })),
      group('Noise', choice('Filter', B.FILTERS, c.filt, pick('filt')), s('Filter freq', 'nFreq', 40, 18000, { log: true, show: hz }), s('Filter Q', 'nQ', 0.3, 30, { log: true, show: (v) => v.toFixed(1) }),
        choice('Envelope', B.ENVS, c.nEnv, pick('nEnv')), s(c.nEnv === 2 ? 'Burst gap' : 'Attack', 'nA', 0, 1500, { show: ms }), s('Decay', 'nD', 5, 3000, { log: true, show: ms }), choice('Stereo', ['Off', 'On'], c.stereo, pick('stereo'))),
      fmKnobs(c, s, group, pick),
      group('Mix and shape', s('Oscillator ↔ noise', 'mix', 0, 1, { show: pct }), s('Distortion', 'dist', 0, 1, { show: pct }), s('EQ freq', 'eqF', 30, 16000, { log: true, show: hz }),
        s('EQ gain', 'eqG', -24, 24, { show: db }), s('Level', 'level', -36, 12, { show: db }), s('Pan', 'pan', -1, 1, { show: (v) => (v ? `${v < 0 ? 'L' : 'R'} ${Math.round(Math.abs(v) * 100)}` : 'C') }),
        ...(single() ? [] : [choice('Choke group', ['Off', 'On'], chans()[ch].choke, (n) => { sounds((k) => { k.channels[ch].choke = n; }); after(); show(); })])),
      group('Velocity and repeats', s('Oscillator', 'vOsc', 0, 1, { show: pct }), s('Noise', 'vNoise', 0, 1, { show: pct }), s('Pitch mod', 'vMod', 0, 1, { show: pct }),
        s('Delay', 'wait', 0, 1000, { show: ms }), s('Repeats', 'reps', 1, 64, { show: (v) => `${Math.round(v)}` }), s('Every', 'gap', 5, 500, { log: true, show: ms }), s('Swell', 'swell', -1, 1, { show: pct })),
    ];
  }

  // ------------------------------------------------------------ a sound to MIDI notes
  // Sound `ch` leaves the kit's steps for a track of its own, whose notes play it at any pitch: what
  // was hit becomes notes at the pitch that sounds as before.
  function toNotes(ch) {
    const from = track, pitch = sampled() ? Midi.SLICE_BASE + ch : B.BASE + ch, root = 60;
    const mine = from.notes.filter((n) => n.pitch === pitch);
    if (!mine.length) { status(`Sound ${ch + 1} has no hits to turn into notes: put some steps in first.`); return; }
    const label = nameOf(ch), wasMuted = muted(ch), copyOfIt = (v) => ProjectPlain(v);
    const fx = [...(from.subs?.[pitch]?.fx || []), ...from.fx].map((f) => ({ ...copyOfIt(f), id: newId() }));
    const made = { ...newTrack(`${label} notes`, [new Float32Array(1)]), midi: true, splitFrom: from.id, gain: from.gain, mute: from.mute || wasMuted, solo: from.solo, fx };
    if (!sampled()) {
      made.instrument = 'Drum sound';
      made.drum = B.single(kit(), ch, root);
      // What modulates this sound's knobs, or is drawn for them, goes with it.
      const prefix = `drum:${ch}:`, here = (key) => `drum:0:${key.slice(prefix.length)}`;
      const links = (from.modLinks || []).filter((l) => l.where === 'inst' && l.key.startsWith(prefix));
      if (links.length) {
        made.modulators = copyOfIt(from.modulators || []);
        made.modLinks = links.map((l) => ({ ...copyOfIt(l), key: here(l.key) }));
      }
      const drawn = (from.instAuto || []).filter((a) => a.key.startsWith(prefix));
      if (drawn.length) made.instAuto = drawn.map((a) => ({ ...copyOfIt(a), key: here(a.key) }));
      made.notes = mine.map((n) => ({ ...n, pitch: root }));
    } else {
      const s = from.sample, pad = s.slicing === 'pads' ? s.pads[ch] : null;
      const set = pad ? null : Midi.sliceSettings(s, ch);
      const data = pad ? pad.data : Midi.slicePiece(s, ch, grid().bpm);
      made.instrument = 'Sampler';
      made.sample = { data, sr: pad ? pad.sr : s.sr, name: label, root: root - Math.round((set && set.semis) || 0), start: 0, end: 1, attack: s.attack ?? 0.002, release: s.release ?? 0.05,
        gainDb: (s.gainDb || 0) + ((set && set.level) || 0), mode: 'once', slicing: 'off', slices: null, pads: Array(PADS).fill(null) };
      made.notes = mine.map(({ pat, ...n }) => ({ ...n, pitch: root }));
    }
    close();
    // Nothing is to sound twice: the hits leave this track, and the steps that made them.
    from.notes = from.notes.filter((n) => n.pitch !== pitch);
    const old = from.instrument === 'Sampler' ? from.sample.seq : from.kit.seq;
    if (old) {
      const seq = { ...old, patterns: old.patterns.map((p, i) => (!old.chain.includes(i) || !p.rows[ch] ? p : { ...p, rows: p.rows.map((r, n) => (n === ch ? { t: 0, a: 0, f: 0 } : { ...r })) })) };
      if (from.instrument === 'Sampler') from.sample.seq = seq; else from.kit = { ...from.kit, seq };
    }
    const at = state.tracks.indexOf(from) + 1;
    state.tracks.splice(at, 0, made);
    if (state.reference >= at) state.reference++;
    notesChanged(from);
    notesChanged(made);
    lanes();
    select(made);
    showChain();
    showRoll();
    status(`${label} is now notes on the track “${made.name}”.`);
  }
  const notesButton = (ch) => make('button', { className: 'toNotes', textContent: `Sound ${ch + 1} to MIDI notes`, title: 'Moves this sound’s hits to a track of their own, as notes that repitch it. Undo brings them back.', onclick: () => toNotes(ch) });

  // The header of a drum sound's screen: its sound, and which pattern's version where they differ.
  function singleHeader(groups) {
    const seq = kit().seq, owns = seq.patterns.map((p, i) => (p.own ? i : -1)).filter((i) => i >= 0), plain = seq.patterns.findIndex((p) => !p.own);
    const show_ = (i) => { setKit({ ...kit(), seq: { ...seq, at: i } }); show(); };
    return [
      make('strong', { textContent: 'DRUM SOUND' }), make('span', { textContent: track.name }),
      picker('Change the sound these notes play', 'Sounds…', groups, (name) => {
        const at = current();
        if (at) editLayer(0, at, (x) => { if (!x.sample) Object.assign(x, B.sound(name)); });
        else sounds((k) => { const { layers, off, gone, lid } = k.channels[0]; k.channels[0] = { ...B.sound(name), ...(lid ? { lid } : {}), ...(layers ? { layers } : {}), ...(off ? { off } : {}), ...(gone ? { gone } : {}) }; });
        hear(0);
        show();
      }),
      make('button', { textContent: 'Vary sound', title: 'A new sound near this one', onclick: () => { editLayer(0, current(), (x) => { if (!x.sample) Object.assign(x, B.vary(x, 0.25)); }); hear(0); show(); } }),
      ...(owns.length && plain >= 0 ? [make('div', { className: 'seg', title: 'Notes from patterns with sounds of their own play those' },
        ...[plain, ...owns].map((i) => make('button', { textContent: i === plain ? 'Shared' : `Pattern ${'abcdefghijkl'[i]}`, className: seq.at === i ? 'on' : '', onclick: () => show_(i) })))] : []),
      slider('Master', kit().master, -36, 12, (v) => sounds((k) => { k.master = v; }), { home: 0, show: (v) => `${v.toFixed(1)} dB` }),
      make('button', { textContent: 'Close', onclick: close }),
    ];
  }

  // The chosen channel's hit, drawn.
  function wave() {
    const canvas = panel.querySelector('.beatWave');
    if (!canvas) return;
    const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, data = B.cached(chans()[chosen], 1, state.sr || 48000, chosen + 1, grid().bpm).l;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#ffb454';
    for (let px = 0; px < w; px++) {
      let low = 0, high = 0;
      for (let i = Math.floor((px / w) * data.length), end = Math.floor(((px + 1) / w) * data.length); i < end; i++) { if (data[i] < low) low = data[i]; else if (data[i] > high) high = data[i]; }
      g.fillRect(px, (h / 2) * (1 - high), 1, Math.max(1, (h / 2) * (high - low)));
    }
    g.fillStyle = '#8fa8ac';
    g.font = '11px system-ui';
    g.fillText(`${(data.length / (state.sr || 48000)).toFixed(2)} s`, w - 42, h - 4);
  }

  const picker = (title, label, names, take) => {
    const select = make('select', { title }, new Option(label, ''), ...names.map((n) => (typeof n === 'string' ? new Option(n, n) : n)));
    select.onchange = () => { if (select.value) take(select.value); };
    return select;
  };

  let addUnder = null; // the "+" under the step grid: the same list as "+ Add sound…"
  const soundGroups = () => Object.entries(B.SOUNDS).map(([category, list]) => {
    const set = make('optgroup', { label: category });
    set.append(...list.map((s) => new Option(s.name, s.name)));
    return set;
  });
  function addSound(name) {
    const ch = kit().channels.length;
    if (ch >= B.MOST) return;
    sounds((k) => {
      k.channels.push(B.sound(name));
      k.mute[ch] = false;
      k.seq = { ...k.seq, patterns: k.seq.patterns.map((p) => B.widen(p, ch + 1)) };
    });
    morphing = null;
    chosen = ch;
    if (track.subSel != null) track.subSel = String(B.BASE + ch);
    notesChanged(track);
    show();
    showRoll();
    hear(ch);
  }
  function removeSound(gone) {
    rekey((c, l) => (c === gone ? null : [c > gone ? c - 1 : c, l]));
    const left = B.without(kit(), track.notes, gone);
    morphing = null;
    track.kit = left.kit;
    track.notes = left.notes;
    // (The effects chains of the sounds after it move up with them.)
    if (track.subs) {
      track.subs = Object.fromEntries(Object.entries(track.subs).filter(([key]) => Number(key) !== B.BASE + gone)
        .map(([key, v]) => [Number(key) > B.BASE + gone ? String(Number(key) - 1) : key, v]));
    }
    chosen = Math.min(chosen > gone ? chosen - 1 : chosen, left.kit.channels.length - 1);
    if (track.subSel != null) track.subSel = String(B.BASE + chosen);
    notesChanged(track);
    show();
    showRoll();
  }
  function header() {
    addUnder = null;
    const groups = soundGroups();
    if (single()) return singleHeader(groups);
    // (A kit of eight leaves any sounds added beyond them as they are.)
    const newKit = (channels) => { morphing = null; sounds((k) => { k.channels = [...channels, ...k.channels.slice(channels.length)]; }); notesChanged(track); show(); };
    const add = addSound;
    if (kit().channels.length < B.MOST) addUnder = () => picker('Add another sound to the kit', '+', groups.map((g) => g.cloneNode(true)), add);
    const remove = () => removeSound(chosen);
    const morph = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: morphing ? morphing.at : 0, disabled: !morphing });
    morph.knobDefault = 0;
    morph.oninput = () => { morphing.at = Number(morph.value); sounds((k) => { k.channels = B.morph(morphing.from, morphing.to, morphing.at); }); };
    morph.onchange = () => { show(); hear(chosen); };
    return [
      make('strong', { textContent: 'DRUM MACHINE' }),
      picker(kit().channels.length >= B.MOST ? `A kit holds ${B.MOST} sounds` : 'Add another sound to the kit', '+ Add sound…', kit().channels.length >= B.MOST ? [] : groups.map((g) => g.cloneNode(true)), add),
      ...(kit().channels.length > 1 ? [make('button', { textContent: `Remove sound ${chosen + 1}`, title: 'Takes this sound, its steps and its notes out of the kit', onclick: remove })] : []),
      notesButton(chosen),
      picker('Load a whole kit', 'Kits…', Object.keys(B.KITS), (name) => newKit(B.KITS[name]())),
      // (On a pad with layers, these work on the synth layer shown.)
      picker(`Put one sound on channel ${chosen + 1}`, 'Sounds…', groups, (name) => {
        const at = current();
        if (at) editLayer(chosen, at, (x) => { if (!x.sample) Object.assign(x, B.sound(name)); });
        else sounds((k) => { const { layers, off, gone, lid } = k.channels[chosen]; k.channels[chosen] = { ...B.sound(name), ...(lid ? { lid } : {}), ...(layers ? { layers } : {}), ...(off ? { off } : {}), ...(gone ? { gone } : {}) }; });
        hear(chosen);
        show();
      }),
      make('button', { textContent: 'Vary sound', title: 'A new sound near this one', onclick: () => { editLayer(chosen, current(), (x) => { if (!x.sample) Object.assign(x, B.vary(x, 0.25)); }); hear(chosen); show(); } }),
      make('button', { textContent: 'Randomise kit', onclick: () => newKit(chans().map((c) => B.vary(c, 0.45))) }),
      picker('Choose a second kit, then slide towards it', 'Morph to…', Object.keys(B.KITS), (name) => { morphing = { from: chans().map((c) => ({ ...c })), to: B.KITS[name](), at: 0, name }; show(); }),
      make('label', { title: morphing ? `This kit ↔ ${morphing.name}` : 'Pick a kit under “Morph to” first' }, 'Morph', morph),
      slider('Master', kit().master, -36, 12, (v) => sounds((k) => { k.master = v; }), { home: 0, show: (v) => `${v.toFixed(1)} dB` }),
      ...transport('Close'),
    ];
  }
  const transport = (leave) => [
    make('button', { className: 'chainPlay', textContent: run ? 'Stop' : 'Play', title: 'Goes round this track’s pattern chain', onclick: playChain }),
    make('button', { textContent: leave, onclick: close }),
  ];

  function strip() {
    const pad = (el, ch) => (sampled() ? el : takesFiles(el, ch));
    return Array.from({ length: count() }, (_, ch) => pad(make('div', { className: `beatCh${ch === picked() ? ' on' : ''}` },
      make('button', { className: 'name', onclick: () => { if (sampled()) choose(ch); else { chosen = ch; hear(ch); show(); } } }, make('b', { textContent: ch + 1 }), nameOf(ch)),
      muteButton(ch)), ch));
  }
  const muteButton = (ch) => make('button', { textContent: 'M', title: 'Mute only this channel; Shift+click for several', className: muted(ch) ? 'muted' : '', onclick: (event) => {
    const all = Array.from({ length: count() }, (_, i) => i), next = switched(all, ch, muted, event);
    if (sampled()) { const mute = (track.sample.mute || []).slice(); next.forEach((on, i) => { mute[i] = on; }); track.sample.mute = mute; }
    else sounds((k) => { next.forEach((on, i) => { k.mute[i] = on; }); });
    notesChanged(track);
    show();
  } });

  // The pattern shown, put over another letter's: exactly what its grid shows. The steps come from the
  // cells, and the notes of the time round in view (drawn or moved ones too) replace the other's.
  function copyPattern(to, change) {
    const view = gridView(), seq = view.seq, rows = B.rowsShown(view.cells);
    if (sampled()) { steps((s) => change(s, rows)); return; }
    const shown = view.w ? B.takeShown(track.notes, count(), view.w) : null;
    // (The other's notes go first, from where it lies before its length changes.)
    track.notes = B.putShown(track.notes, count(), windows(seq, to), [], to);
    steps((s) => change(s, rows));
    const now = seqNow();
    // (Repeats of a looped clip are made again from its first time round.)
    const repeated = (at) => (track.midiClips || []).some((c) => c.loop && at >= c.start + c.loop - NEAR && at < c.start + c.length - NEAR);
    track.notes = B.putShown(track.notes, count(), windows(now, to), shown || B.notes({ ...now, chain: [to], loops: 1 }), to, (at) => allowed(at) && !repeated(at));
    notesEdited();
  }
  function copyPicker(seq) {
    const others = [...'abcdefghijkl'].map((name, i) => new Option(`${name}${seq.patterns[i].rows.some((r) => r.t) ? ' (has steps)' : ''}`, String(i))).filter((_, i) => i !== seq.at);
    // (A pattern with sounds of its own can take them along; else the other keeps whatever it has.)
    const mine = !sampled() && seq.patterns[seq.at].own;
    const options = mine ? others.flatMap((o) => [o, new Option(`${o.text[0]}, with these sounds`, `${o.value}+`)]) : others;
    return picker('Copies this pattern over another, ready to be edited there', 'Copy pattern to…', options, (to) => copyPattern(parseInt(to, 10), (s, rows) => {
      const n = parseInt(to, 10), from = s.patterns[s.at], { own, sounds: theirs } = s.patterns[n];
      s.patterns[n] = { ...from, rows, own, sounds: theirs };
      if (to.endsWith('+')) Object.assign(s.patterns[n], { own: true, sounds: { ...from.sounds } });
    }));
  }

  function ownToggle(seq) {
    const box = make('input', { type: 'checkbox', checked: !!seq.patterns[seq.at].own });
    box.onchange = () => { morphing = null; steps((s) => { s.patterns[s.at].own = box.checked; }); };
    return make('label', { className: 'ownSounds', title: `On: changes to the sounds while pattern ${'abcdefghijkl'[seq.at]} is shown are its own. Off: it uses the shared sounds (its own are kept for later).` }, box, `Own sounds for ${'abcdefghijkl'[seq.at]}`);
  }

  function sequencer() {
    const seq = seqNow(), p = B.widen(seq.patterns[seq.at], count());
    const letters = seq.patterns.map((q, i) => make('button', { textContent: 'abcdefghijkl'[i], className: `${i === seq.at ? 'on' : ''}${q.rows.some((r) => r.t) ? ' used' : ''}${q.own ? ' own' : ''}`, onclick: () => steps((s) => {
      // (Playing a chain that is just the pattern shown, it goes with the one picked.)
      if (run && s.chain.length === 1 && s.chain[0] === s.at) s.chain = [i];
      s.at = i;
    }) }));
    const view = gridView();
    const row = (ch, key, label) => {
      const cells = Array.from({ length: 16 }, (_, i) => {
        const bit = (p.rows[ch][key] >> i) & 1;
        return make('button', {
          className: `${key !== 't' && bit ? 'on' : ''}${i >= p.len ? ' past' : ''}${i % 4 === 0 ? ' beat' : ''}`,
          onclick: key === 't' && !sampled() && i < p.len ? null : () => steps((s) => {
            const r = s.patterns[s.at].rows[ch];
            r[key] ^= 1 << i;
            if (key !== 't' && (r[key] >> i) & 1) r.t |= 1 << i; // an accent or a fill needs its hit
            if (key === 't' && !((r.t >> i) & 1)) { r.a &= ~(1 << i); r.f &= ~(1 << i); }
          }),
        });
      });
      if (key === 't') {
        if (sampled()) cells.forEach((c, i) => c.classList.toggle('on', !!((p.rows[ch].t >> i) & 1)));
        else wire(cells.slice(0, p.len), ch, view, (n) => { chosen = n; });
      }
      return make('div', { className: `beatRow ${key}` },
        make('span', key === 't' ? { textContent: label, className: 'pick', title: 'Show this sound’s settings, and play it', onclick: () => choose(ch) } : { textContent: label }), ...cells);
    };
    const num = (label, value, min, max, set, title) => {
      const input = make('input', { type: 'number', min, max, value, style: 'width:56px' });
      input.knobDefault = { 'Times ': 4, 'Steps ': 16, 'Fill ×': 4 }[label];
      input.onchange = () => { const v = Math.max(min, Math.min(max, Math.round(Number(input.value)) || min)); steps((s) => set(s, v)); };
      return make('label', { title }, label, input);
    };
    const chain = make('input', { value: seq.chain.map((i) => 'abcdefghijkl'[i]).join(''), style: 'width:120px' });
    chain.onchange = () => { const list = [...chain.value.toLowerCase()].map((c) => 'abcdefghijkl'.indexOf(c)).filter((i) => i >= 0); steps((s) => { s.chain = list.length ? list.slice(0, 32) : [s.at]; }); };
    const rate = make('select', {}, ...B.RATES.map(([name], i) => new Option(name, i)));
    rate.value = seq.rate;
    rate.onchange = () => steps((s) => { s.rate = Number(rate.value); });
    return [
      make('div', { className: 'beatBar' }, make('div', { className: 'seg letters' }, ...letters),
        picker('Put a ready-made groove in this pattern', 'Grooves…', Object.keys(B.PATTERNS), (name) => steps((s) => { s.patterns[s.at] = B.PATTERNS[name](); })),
        make('button', { textContent: 'Alter', title: 'Change a few steps of this pattern', onclick: () => steps((s) => { s.patterns[s.at] = B.alter(s.patterns[s.at]); }) }),
        make('button', { textContent: 'Clear', onclick: clearPattern }),
        copyPicker(seq),
        ...(!sampled() && view.all.length > 1 ? [roundPicker(view)] : []),
        ...(sampled() ? [] : [ownToggle(seq)]),
        make('label', { title: 'The patterns played, one after another, by their letters (aabc)' }, 'Chain ', chain),
        num('Times ', seq.loops, 1, 64, (s, v) => { s.loops = v; }, 'How many times round the chain is written to the track'),
        num('Steps ', p.len, 1, 16, (s, v) => { s.patterns[s.at].len = v; }, 'This pattern’s length'),
        make('label', {}, 'Step ', rate),
        slider('Swing', seq.swing, 0, 1, () => {}, { home: 0, show: (v) => `${Math.round(v * 100)}%` }),
        num('Fill ×', seq.fill, 2, 8, (s, v) => { s.fill = v; }, 'How many quick hits a fill step makes')),
      make('div', { className: 'beatGrid' },
        ...Array.from({ length: count() }, (_, ch) => make('div', { className: `beatLine${ch === picked() ? ' on' : ''}` }, row(ch, 't', `${ch + 1} ${nameOf(ch)}`), ...(ch === picked() ? [row(ch, 'a', 'accent'), row(ch, 'f', 'fill')] : [])))),
      ...(!sampled() && addUnder ? [make('div', { className: 'bar', style: 'justify-content:flex-end' }, addUnder())] : []),
    ];
  }

  function show() {
    if (!panel || panel.hidden) { if (card && card.isConnected) showChain(); return; }
    const head = make('div', { className: 'beatHead' }, ...(sampled() ? [make('strong', { textContent: 'STEP PADS' }), make('span', { textContent: track.name }), notesButton(picked()), ...transport('Normal pads')] : header()));
    const bars = single() ? [] : sequencer();
    // (The swing slider only takes effect once let go, or the screen would be remade under the pointer.)
    const swing = [...(bars[0]?.querySelectorAll('label') || [])].find((l) => l.textContent.startsWith('Swing'))?.querySelector('input');
    if (swing) swing.onchange = () => steps((s) => { s.swing = Number(swing.value); });
    const top = panel.scrollTop;
    const ch = chosen, at = sampled() ? 0 : current(), sound = sampled() ? null : layer();
    body.replaceChildren(head, ...(single() ? [] : [make('div', { className: 'beatChannels' }, ...strip())]),
      ...(sampled() ? [] : [make('canvas', { className: 'beatWave', width: 1000, height: 70 }), layerTabs(), make('div', { className: `beatKnobs${sound.sample ? ' one' : ''}` }, ...knobs())]),
      ...(sound && !sound.sample ? envelopes(ch, at, sound) : []),
      ...bars);
    chainRow();
    panel.scrollTop = top;
    shownStep = -1;
    shown = look();
    if (!sampled()) wave();
  }
  // What the strip shows of a sampler, which its device (below) can change.
  const look = () => (sampled() ? `${picked()}|${Array.from({ length: count() }, (_, i) => nameOf(i)).join('|')}` : '');
  let shown = '';

  // The step of the pattern shown that is being played, or -1.
  function stepNow(seq) {
    if (!source) return -1;
    const rate = B.RATES[seq.rate][1], { bpm, offset } = grid();
    const beats = (position() / state.sr - offset) * (bpm / 60);
    // (Wherever the pattern's notes lie: a clip moved or copied takes the light with it.)
    const w = windows(seq, seq.at).find((x) => beats >= x.at && beats < x.at + x.size);
    return w ? Math.floor((beats - w.at) / rate) : -1;
  }

  // Lights the step being played.
  function follow() {
    if (!panel || panel.hidden) return;
    if (!state.tracks.includes(track) || (sampled() && !sliced(track)) || !['Eight drum', 'Drum sound', 'Sampler'].includes(track.instrument)) { close(); return; }
    if (single()) return;
    keepChain();
    if (look() !== shown || notesMoved()) { show(); return; }
    const step = stepNow(seqNow());
    if (step === shownStep) return;
    shownStep = step;
    for (const row of panel.querySelectorAll('.beatRow')) [...row.querySelectorAll('button')].forEach((b, i) => b.classList.toggle('now', i === step));
  }

  // ------------------------------------------------------------ the FX chains
  // The drum machine's own chain, under the sequencer: the page's chain strip is brought up here
  // while the drum machine is open, and put back when it closes.
  let body, tabs, chains, moved = [], before = null, shownSound = '';
  // In a window the chain stays where it is, below; only filling the screen brings it up here.
  function room() {
    if (!panel || panel.hidden) return;
    const full = FloatWin.maximised('beatPanel');
    if (full && !moved.length) bring();
    else if (!full && moved.length) putBack();
    shownSound = '';
    show();
  }
  let cardLater = null;
  // (What is changed on the card below shows in the window too.)
  const fromCard = (e) => { if (panel && !panel.hidden && !moved.length && e.target.closest?.('#dock .device.drumDock')) setTimeout(() => { if (panel && !panel.hidden) show(); }); };
  document.addEventListener('change', fromCard);
  document.addEventListener('click', fromCard);

  function chainRow() {
    // The sound clicked in the pattern: its own chain stands beside the whole machine's.
    const key = subsFor(track) ? subEntries(track)[chosen] : undefined;
    tabs.hidden = chains.hidden = !moved.length;
    if (!moved.length) {
      // (Only when another sound is picked: a track chosen behind the window is left chosen.)
      const sound = `${track.id}:${key}`;
      if (sound !== shownSound) {
        shownSound = sound;
        if (key !== undefined) track.subSel = key;
        devicesTab = false;
        state.selected = track;
        showSelected();
      }
      clearTimeout(cardLater);
      cardLater = setTimeout(() => { if (card && card.isConnected) showChain(); }, 250);
      return;
    }
    tabs.replaceChildren(make('strong', { textContent: 'FX chain' }), make('small', { textContent: key === undefined ? track.name : `${track.name} · ${subLabel(track, key)}` }));
    const moved_ = state.selected !== track, picked = `${track.id}:${key}:${key === undefined ? '' : subLabel(track, key)}`;
    if (moved_) {
      devicesTab = false;
      state.selected = track;
      if (allEqs) eqPick = track;
    }
    // (Only when another sound is clicked: one picked in the chain's own list stays.)
    // (A sound swapped for another in its row, or renamed, remakes the strip too: its name is in `picked`.)
    if (key !== undefined && shownSound !== picked) { if (shownSound.split(':')[1] !== String(key) || shownSound.split(':')[0] !== String(track.id)) track.subSel = key; }
    else if (!moved_) return;
    shownSound = picked;
    showSelected();
  }
  function bring() {
    before = { selected: state.selected, devices: devicesTab };
    moved = [$('eqPanel'), $('dock')].map((el) => ({ el, mark: el.parentNode.insertBefore(document.createComment('moved'), el) }));
    chains.append(...moved.map((m) => m.el));
    document.body.classList.add('beatOpen');
  }
  function putBack() {
    for (const { el, mark } of moved) mark.replaceWith(el);
    moved = [];
    document.body.classList.remove('beatOpen');
    if (before) { state.selected = state.tracks.includes(before.selected) ? before.selected : null; devicesTab = before.devices; before = null; }
    showSelected();
  }

  function close() { if (!panel || panel.hidden) return; endChain(); panel.hidden = true; clearInterval(timer); putBack(); }

  function open(t) {
    if (!panel) {
      body = make('div');
      tabs = make('div', { className: 'beatChains' });
      chains = make('div');
      panel = make('div', { id: 'beatPanel', hidden: true }, body, tabs, chains);
      document.body.append(panel);
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && FloatWin.keys(panel)) close(); });
    }
    endChain();
    track = t;
    if (!sampled()) soundOf(track);
    // (The screen may last have shown another kit with more sounds.)
    if (!sampled()) chosen = Math.min(chosen, kit().channels.length - 1);
    morphing = null;
    shownSound = '';
    if (panel.hidden && FloatWin.maximised('beatPanel')) bring();
    panel.hidden = false;
    select(track);
    showChain(); // (its button reads the other way now)
    clearInterval(timer);
    timer = setInterval(follow, 40);
    show();
  }

  // ------------------------------------------------------------ the card in the dock
  // The drum machine in small: the same kit and patterns as the full screen, one row a sound.
  let card = null;
  const LETTERS = 'abcdefghijkl';
  function compact(t, pick) {
    if (!panel || panel.hidden) endChain();
    track = t;
    const n = kit().channels.length;
    if (t.subSel != null && Number(t.subSel) >= B.BASE && Number(t.subSel) < B.BASE + n) chosen = Number(t.subSel) - B.BASE;
    chosen = Math.max(0, Math.min(chosen, n - 1));
    const seq = seqNow(), p = B.widen(seq.patterns[seq.at], n);
    const select = (title, value, options, take) => {
      const el = make('select', { title }, ...options.map(([v, text]) => new Option(text, v)));
      el.value = value;
      el.onchange = () => take(Number(el.value));
      return el;
    };
    const button = (textContent, title, onclick, className = '') => make('button', { textContent, title, onclick, className });
    const chooseRow = (ch) => { chosen = ch; t.subSel = String(B.BASE + ch); showChain(); audition(ch); };
    const view = gridView();
    notesMoved();
    const pickRow = (ch) => { chosen = ch; t.subSel = String(B.BASE + ch); };
    const lengths = [...new Set([4, 6, 8, 12, 16, p.len])].sort((a, b) => a - b);
    const turn = (by) => steps((s) => { s.at = (s.at + by + 12) % 12; });
    const add = picker('Add a sound from any preset as a new row', '+ Row', n >= B.MOST ? [] : soundGroups(), addSound);
    const bar = make('div', { className: 'sxBar' }, pick,
      select('Steps in this pattern', p.len, lengths.map((v) => [v, `${v} steps`]), (v) => steps((s) => { s.patterns[s.at].len = v; })),
      select('Length of a step', seq.rate, B.RATES.map(([name], i) => [i, name]), (v) => steps((s) => { s.rate = v; })),
      select('Swing', seq.swing, [...new Set([0, 0.2, 0.33, 0.5, 0.66, seq.swing])].sort().map((v) => [v, `swing ${Math.round(v * 100)}%`]), (v) => steps((s) => { s.swing = v; })),
      button('‹', 'The pattern before', () => turn(-1)),
      make('span', { textContent: `Pattern ${LETTERS[seq.at]}${seq.chain.includes(seq.at) ? '' : ' (not in chain)'}` }),
      button('›', 'The pattern after', () => turn(1)),
      ...(view.all.length > 1 ? [roundPicker(view)] : []),
      button('Copy on', 'Copy this pattern over the next one and show it', () => {
        const next = (seq.at + 1) % 12;
        copyPattern(next, (s, rows) => {
          s.patterns[next] = { ...s.patterns[next], len: s.patterns[s.at].len, rows };
          s.at = next;
        });
      }),
      button('🎲 Randomise', 'Change a few steps of this pattern', () => steps((s) => { s.patterns[s.at] = B.alter(s.patterns[s.at]); })),
      add,
      button('Open the drum machine', 'The full screen: every setting, layers, accents and fills', () => open(t)));
    const rows = make('div', { className: 'sxGrid' });
    rows.style.gridTemplateColumns = `110px 18px 18px repeat(${p.len}, minmax(0, 1fr))`;
    for (let ch = 0; ch < n; ch++) {
      const name = button(`${ch + 1} ${nameOf(ch)}`, 'Pick and hear this sound; its own effects show to the right', () => chooseRow(ch), `label${ch === chosen ? ' picked' : ''}`);
      takesFiles(name, ch);
      const gone = button('×', 'Delete this row: the sound, its steps and its notes', () => removeSound(ch), 'gone');
      gone.disabled = n < 2;
      rows.append(name, muteButton(ch), gone);
      const cells = view.cells[ch].map((c, i) => {
        const cell = button(c.fill ? '≡' : '', '', null, `${Math.floor(i / 4) % 2 ? 'beat' : ''}${c.accent ? ' acc' : ''}`);
        cell.dataset.step = i;
        return cell;
      });
      wire(cells, ch, view, pickRow);
      rows.append(...cells);
    }

    // The main settings of the sound picked (of its layer last shown in the full screen).
    const ch = chosen, at = current(), c = layer();
    const targets = new Map(ModRack.ofInstrument(t).map((x) => [x.key, x]));
    const s = (label, key, min, max, opts = {}) => modulable(slider(label, c[key] ?? B.PLAIN[key], min, max, (v) => editLayer(ch, at, (x) => { x[key] = v; }), { home: (c.sample ? B.SAMPLE : B.sound(c.name))[key], ...opts, done: () => hear(ch) }), targets.get(`drum:${ch}:${at}:${key}`));
    const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v.toFixed(0)}`), ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${v.toFixed(0)}ms`);
    const pct = (v) => `${Math.round(v * 100)}%`, db = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`;
    const pan = s('Pan', 'pan', -1, 1, { show: (v) => (v ? `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}` : 'C') });
    const level = s('Level', 'level', -36, 12, { show: db });
    const knobRow = make('div', { className: 'drumKnobs' }, ...(c.sample
      ? [s('Tune', 'tune', -48, 48, { show: (v) => `${v.toFixed(0)}st` }), s('Start', 'start', 0, 1, { show: pct }), s('End', 'end', 0, 1, { show: pct }), s('Attack', 'sA', 0, 2000, { show: ms }), s('Decay', 'decay', 0, 6000, { show: (v) => (v ? ms(v) : 'off') }), level, pan]
      : [s('Freq', 'freq', 20, 20000, { log: true, show: hz }), s('Attack', 'oA', 0, 1500, { show: ms }), s('Decay', 'oD', 10, 3000, { log: true, show: ms }), s('Noise Hz', 'nFreq', 40, 18000, { log: true, show: hz }),
        s('Noise dec', 'nD', 5, 3000, { log: true, show: ms }), s('Osc/noise', 'mix', 0, 1, { show: pct }), s('Dist', 'dist', 0, 1, { show: pct }), level, pan]));

    card = make('section', { className: 'device drumDock' }, make('div', { className: 'title', textContent: 'Drum machine' }),
      make('div', { className: 'body' }, bar, rows, knobRow));
    card.append(ModRack.panel(t, 'instrument', ModRack.ofInstrument(t), []));
    card.classList.add('hasMods');
    // The step being played is lit; steps written from elsewhere (a recorded hit) are taken up.
    const mine = card, drawn = kit().seq;
    let last = -1, waited = false;
    // (A timer, not the frames, so that it is seen to while the window is behind others too.)
    const watch = setInterval(() => {
      if (card !== mine || (waited && !mine.isConnected)) { clearInterval(watch); return; }
      // (Not while something is being dragged, here or in the piano roll.)
      if (mine.isConnected && track === t && !held && (t.kit.seq !== drawn || notesMoved())) showChain();
    }, 120);
    const tick = () => {
      if (!mine.isConnected) { if (!waited) requestAnimationFrame(tick); waited = true; return; }
      waited = true;
      if (card !== mine || track !== t) return;
      const step = stepNow(t.kit.seq);
      if (step !== last) {
        last = step;
        for (const cell of rows.children) cell.classList.toggle('now', cell.dataset.step !== undefined && Number(cell.dataset.step) === step);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return card;
  }

  function device(t, pick) {
    soundOf(t);
    if (t.instrument === 'Drum sound') {
      return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Drum sound' }),
        make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), make('button', { textContent: 'Edit the sound', onclick: () => open(t) }),
          make('small', { textContent: `${t.drum.channels[0].name}, higher or lower with each note: as it was at middle C.` }),
          ModRack.panel(t, 'instrument', ModRack.ofInstrument(t), [])));
    }
    if (!panel || panel.hidden || (!moved.length && t === track)) return compact(t, pick);
    // (Under the full screen the card would only say again what is above it.)
    return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Drum machine' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), make('button', { textContent: 'Open the drum machine', onclick: () => open(t) }),
        make('small', { textContent: `${t.kit.channels.length} synthesised drums and a pattern sequencer, which writes this track’s notes. Right-click a drum’s knob to modulate it.` }),
        ModRack.panel(t, 'instrument', ModRack.ofInstrument(t), [])));
  }

  $('addBeat').onclick = () => {
    addMidiTrack();
    const t = state.selected;
    t.name = t.name.replace('MIDI', 'Drums');
    t.instrument = 'Eight drum';
    t.kit = B.fresh();
    t.notes = B.notes(t.kit.seq);
    notesChanged(t);
    lanes();
    showChain();
    showRoll();
    open(t);
  };

  return { device, open, close, room, current: () => (panel && !panel.hidden ? track : null), compactFor: (t) => t.instrument === 'Eight drum' && (!panel || panel.hidden || (!moved.length && t === track)), patFor: (t) => (panel && !panel.hidden && track === t && !sampled() ? kit().seq.at : undefined), showing: (t) => !!panel && !panel.hidden && track === t };
})();
