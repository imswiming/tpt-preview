// A sampler's note broken into what it holds (as "convert to notes" does for an audio clip): blue
// notes under the orange one. The orange note carries them along; each can be moved on its own.
//
// Kept on the orange note: parts [{ pitch, fine, at, length (beats from its start), src }] and spec
// { notes (the analysis), residual, sr, root (the orange note's pitch then), beats (its length then) }.
// Both are replaced, never altered, so that copies of a note can be changed apart.
'use strict';

const BlueNotes = (() => {
  const picked = new Set(); // the parts selected in the grid
  const has = (track) => !!track && (track.instrument === 'Sampler' || track.instrument === 'Note slices') && track.notes.some((n) => n.parts);

  // Where each of a note's parts is now: moved and stretched with it.
  const shown = (note) => {
    const k = note.length / note.spec.beats, move = note.pitch - note.spec.root;
    return note.parts.map((part) => ({ part, note, pitch: part.pitch + move, start: note.start + part.at * k, length: part.length * k }));
  };
  const all = (track) => track.notes.filter((n) => n.parts).flatMap(shown);

  // Breaks one note's sound into parts. Says how many were found.
  function convert(track, note) {
    const sr = state.sr, { bpm } = grid(), beat = 60 / bpm;
    const long = Math.round(sr * (Math.max(2, note.length * beat) + 0.5));
    const plain = { ...note, start: 0, parts: undefined, spec: undefined, glide: undefined };
    const data = Midi.channels([plain], track.instrument, sr, bpm, 0, long, soundOf(track))[0];
    let end = data.length;
    while (end > 1 && Math.abs(data[end - 1]) < 1e-4) end--;
    if (end <= 1) return 0;
    const found = Notes.analyse(data.slice(0, Math.min(data.length, end + Notes.N)), sr, noteSettings);
    if (!found.notes.length) return 0;
    note.spec = { notes: found.notes, residual: found.residual, sr, root: note.pitch, beats: note.length };
    note.parts = found.notes.map((n) => {
      const whole = Math.round(n.pitch);
      return { pitch: whole, fine: Math.round((n.pitch - whole) * 1000) / 1000, at: (n.u0 * Notes.HOP - Notes.HOP / 2) / sr / beat, length: ((n.u1 - n.u0 + 1) * Notes.HOP) / sr / beat, src: n.id };
    });
    return note.parts.length;
  }

  // Changes parts, each given where it should be shown.
  function place(wanted) {
    for (const note of new Set(wanted.map((w) => w.note))) {
      const k = note.length / note.spec.beats, move = note.pitch - note.spec.root;
      note.parts = note.parts.map((part) => {
        const w = wanted.find((x) => x.note === note && x.was === part);
        if (!w) return part;
        const next = { ...part, pitch: w.pitch - move, at: (w.start - note.start) / k, length: w.length / k };
        if (picked.delete(part)) picked.add(next);
        return next;
      });
    }
  }

  function draw(g, track, pitches, rh, w, ratio) {
    for (const s of all(track)) {
      const row = pitches.indexOf(s.pitch);
      if (row < 0) continue;
      const x = rollX(beatsToSample(s.start), w), wide = Math.max(3, (s.length * beatSamples() * w) / rollView().length - 1);
      g.fillStyle = picked.has(s.part) ? '#b8e6ff' : '#4cc2ff';
      // In the lower part of its row, so that an orange note on the same row can still be taken hold of.
      g.fillRect(x, row * rh + rh * 0.45, wide, rh * 0.55 - 1);
      g.fillStyle = '#16618a';
      g.fillRect(x + wide - 3 * ratio, row * rh + rh * 0.45, 3 * ratio, rh * 0.55 - 1);
    }
    // In the note synth, which slice each orange note plays.
    if (track.instrument !== 'Note slices') return;
    g.fillStyle = '#fff';
    g.font = `${10 * ratio}px sans-serif`;
    g.textBaseline = 'top';
    for (const n of track.notes) {
      const row = pitches.indexOf(n.pitch);
      if (row >= 0 && n.event !== undefined) g.fillText(String(n.event + 1), rollX(beatsToSample(n.start), w) + 2 * ratio, row * rh + 1);
    }
  }

  function under(track, p) {
    if (p.hit >= 0 && p.down < 0.45) return undefined; // the orange note's own part of the row
    const spare = 4 / ((beatSamples() * $('rollCanvas').getBoundingClientRect().width) / rollView().length);
    return all(track).reverse().find((s) => s.pitch === p.pitch && p.beats >= s.start && p.beats < s.start + Math.max(s.length, spare));
  }

  // A press on a blue note: select it, and drag the selected ones (or an end, for length).
  function press(down, p, hit) {
    const { track } = p, canvas = $('rollCanvas');
    if (down.button === 2) { remove(track, picked.has(hit.part) ? picked : new Set([hit.part])); return; }
    if (down.shiftKey) { picked[picked.has(hit.part) ? 'delete' : 'add'](hit.part); drawRoll(); return; }
    if (!picked.has(hit.part)) { picked.clear(); picked.add(hit.part); }
    rollPicked.clear();
    // Ctrl (or Cmd) and drag: the selected blue notes are copied, and the copies are what moves.
    let copies = null;
    if (down.ctrlKey || down.metaKey) {
      const made = new Map();
      for (const note of track.notes) {
        if (!note.parts) continue;
        const more = note.parts.filter((p) => picked.has(p)).map((p) => made.set(p, { ...p }).get(p));
        if (more.length) note.parts = [...note.parts, ...more];
      }
      copies = new Set(made.values());
      picked.clear();
      for (const p of copies) picked.add(p);
      hit = { ...hit, part: made.get(hit.part) };
    }
    const step = rollStep(), snap = (v) => (step ? Math.round(v / step) * step : v);
    const perBeat = (beatSamples() * canvas.getBoundingClientRect().width) / rollView().length;
    const resize = (hit.start + hit.length - p.beats) * perBeat < 7;
    const group = all(track).filter((s) => picked.has(s.part)).map((s) => ({ ...s, was: s.part }));
    let changed = false;
    hear(track, hit);
    drawRoll();
    canvas.setPointerCapture(down.pointerId);
    canvas.onpointermove = (e) => {
      const now = rollPoint(e), moved = now.beats - p.beats;
      const by = resize ? snap(hit.start + hit.length + moved) - (hit.start + hit.length) : snap(hit.start + moved) - hit.start;
      const semis = resize ? 0 : now.pitch - p.pitch;
      const current = all(track).filter((s) => picked.has(s.part));
      place(group.map((g, i) => ({ note: g.note, was: current[i].part, pitch: g.pitch + semis, start: resize ? g.start : g.start + by, length: resize ? Math.max(step || 0.05, g.length + by) : g.length })));
      changed = changed || by !== 0 || semis !== 0;
      drawRoll();
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      // Copies that were not moved anywhere would only sit on top of the originals.
      if (copies && !changed) { remove(track, copies); return; }
      if (changed) notesChanged(track);
    };
  }

  function remove(track, parts) {
    for (const note of track.notes) if (note.parts && note.parts.some((p) => parts.has(p))) note.parts = note.parts.filter((p) => !parts.has(p));
    picked.clear();
    notesChanged(track);
    drawRoll();
  }

  // One part by itself, as it will sound.
  function hear(track, s) {
    if (source) return;
    const note = { ...s.note, start: 0, parts: [{ ...s.part, at: 0 }], spec: { ...s.note.spec, residual: null } };
    preview(track, note);
  }
  function preview(track, note) {
    const sr = state.sr, { bpm } = grid(), long = Math.round(sr * Math.min(4, (note.length * 60) / bpm + 0.5));
    playOnce(Midi.channels([{ ...note, start: 0 }], track.instrument, sr, bpm, 0, long, soundOf(track)));
  }

  // The two buttons over the grid.
  $('rollSpectral').onclick = () => {
    const track = rollTrack();
    if (!track) return;
    const notes = track.notes.filter((n) => rollPicked.has(n) && !n.parts);
    if (!notes.length) { status('Click an orange note first, then Convert to notes.'); return; }
    const found = notes.reduce((sum, n) => sum + convert(track, n), 0);
    if (!found) { status('No notes found in that sound: try a longer note, or one with a pitch.'); return; }
    showRoll();
    notesChanged(track);
    status(`${found} blue note${found === 1 ? '' : 's'}: what the sound holds. Drag the orange note to move them all, or one of them on its own.`);
  };
  $('rollPlain').onclick = () => {
    const track = rollTrack();
    if (!track) return;
    const notes = track.notes.filter((n) => n.parts && (rollPicked.has(n) || n.parts.some((p) => picked.has(p))));
    if (!notes.length) { status('Click an orange note with blue notes first.'); return; }
    for (const n of notes) { delete n.parts; delete n.spec; }
    picked.clear();
    showRoll();
    notesChanged(track);
  };

  return { has, shown, all, draw, under, press, remove, preview, picked, convert, place };
})();
