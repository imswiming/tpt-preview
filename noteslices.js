// The note synth: a recording is cut into its notes (each a whole sound, a chord included), and every
// one is tuned to the key that plays it, so any of them sounds at the pitch of the note drawn. A note
// on the piano roll carries what its slice is made of as blue notes (see bluenotes.js).
//
// track.sample = { sr, name, events, pick, gainDb, leftover }
// event = { root (the key it is tuned from), name, seconds, notes (analysis), residual,
//           parts: [{ pitch, fine, at, length (seconds), src }] }
'use strict';

(function noteSlicesModule(root) {
  const Notes = () => root.Notes || require('./notes.js');
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (p) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
  const MOST = 96; // slices kept from one recording

  const loud = (buf) => { let q = 0; for (let i = 0; i < buf.length; i++) q += buf[i] * buf[i]; return Math.sqrt(q / Math.max(1, buf.length)); };

  // A recording cut where its notes start.
  function analyse(data, sr, opts) {
    const N = Notes(), found = N.analyse(data, sr, opts);
    const starts = [];
    for (const n of [...found.notes].sort((a, b) => a.u0 - b.u0)) {
      const last = starts[starts.length - 1];
      // Notes that begin together (a chord) are one slice.
      if (last && n.u0 - last.u0 <= 4) last.notes.push(n);
      else starts.push({ u0: n.u0, notes: [n] });
    }
    const at = (u) => Math.max(0, Math.round(u * N.HOP - N.HOP / 2));
    const events = [];
    for (let e = 0; e < starts.length && events.length < MOST; e++) {
      const from = at(starts[e].u0), ringing = Math.max(...starts[e].notes.map((n) => at(n.u1 + 1)));
      const to = Math.min(data.length, ringing, e + 1 < starts.length ? at(starts[e + 1].u0) : Infinity);
      if (to - from < sr * 0.03) continue;
      const piece = data.slice(from, to), fade = Math.min(piece.length, Math.round(sr * 0.005));
      for (let i = 0; i < fade; i++) piece[piece.length - 1 - i] *= i / fade;
      const inside = N.analyse(piece, sr, opts);
      if (!inside.notes.length) continue;
      // What it is tuned by: the lowest of the notes that begin here (not one still ringing from
      // before) that is not just faint.
      const most = Math.max(...starts[e].notes.map((n) => loud(n.buf)));
      const base = Math.min(...starts[e].notes.filter((n) => loud(n.buf) >= most * 0.35).map((n) => n.pitch));
      const own = inside.notes.reduce((a, b) => (Math.abs(b.pitch - base) < Math.abs(a.pitch - base) ? b : a));
      const tuned = Math.abs(own.pitch - base) < 0.6 ? own.pitch : base;
      const key = Math.round(tuned), off = tuned - key;
      events.push({
        root: key, name: noteName(key), seconds: piece.length / sr, notes: inside.notes, residual: inside.residual,
        parts: inside.notes.map((n) => {
          const exact = n.pitch - off, whole = Math.round(exact);
          return { pitch: whole, fine: Math.round((exact - whole) * 1000) / 1000, at: (n.u0 * N.HOP - N.HOP / 2) / sr, length: ((n.u1 - n.u0 + 1) * N.HOP) / sr, src: n.id };
        }),
      });
    }
    return events;
  }

  // A note given the chosen slice: the parts it is made of, placed as they were.
  function dressed(sample, note, bpm) {
    const event = sample && sample.events[Math.min(sample.pick || 0, sample.events.length - 1)];
    if (!event) return null;
    const perSecond = bpm / 60, beats = event.seconds * perSecond;
    return {
      ...note, event: sample.events.indexOf(event),
      spec: { notes: event.notes, residual: event.residual, sr: sample.sr, root: event.root, beats },
      // (They move with the note from the slice's own key.)
      parts: event.parts.map((p) => ({ ...p, at: p.at * perSecond, length: p.length * perSecond })),
    };
  }
  // Notes just drawn, recorded or pasted in from elsewhere get the chosen slice.
  function dress(track, bpm) {
    for (const note of track.notes) if (!note.parts) Object.assign(note, dressed(track.sample, note, bpm));
  }
  const beats = (sample, bpm) => {
    const event = sample && sample.events[sample.pick || 0];
    return event ? (event.seconds * bpm) / 60 : 0;
  };

  const api = { analyse, dressed, dress, beats, noteName };
  api.source = String(noteSlicesModule);
  if (typeof module !== 'undefined') module.exports = api;
  else root.NoteSlices = api;

  // ------------------------------------------------------------------ the page
  if (typeof document === 'undefined' || !document.getElementById || !document.getElementById('addNoteSynth')) return;
  const $ = (id) => document.getElementById(id);

  // Cuts `data` up into the track's slices. Says whether any were found.
  function fill(track, data, name) {
    const events = analyse(data, state.sr, noteSettings);
    if (!events.length) { status('No notes found: try more sensitivity or a shorter shortest note.'); return false; }
    track.sample = { sr: state.sr, name, events, pick: 0, gainDb: 0, leftover: true };
    // Notes already drawn take the new recording's slices.
    for (const note of track.notes) { delete note.parts; delete note.spec; }
    notesChanged(track);
    showChain();
    showRoll();
    status(`${events.length} notes from ${name}. Pick one, then double-click the grid to place it.`);
    return true;
  }

  async function load(track, file) {
    status(`Reading ${file.name}…`);
    try {
      const read = await readAudio(file);
      // (A file read at another rate than the project's is not usable: readAudio converts the rest.)
      fill(track, DSP.mono(read.track), file.name.replace(/\.[^.]+$/, ''));
    } catch (e) {
      console.error(e);
      status(`Couldn't read ${file.name}.`);
    }
  }

  function device(track) {
    const sample = track.sample;
    const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
    file.onchange = () => file.files[0] && load(track, file.files[0]);
    const open = make('button', { textContent: 'Load a recording', title: 'Cuts a recording into its notes', onclick: () => file.click() });
    const list = make('div', { className: 'noteSliceList' }, ...((sample && sample.events) || []).map((event, i) => make('button', {
      textContent: `${i + 1} · ${event.name}`,
      title: `${event.seconds.toFixed(2)} s, ${event.parts.length} note${event.parts.length === 1 ? '' : 's'} inside, recorded at ${event.name}. Click to hear it at C4 and to place it next`,
      className: i === (sample.pick || 0) ? 'on' : '',
      onclick: () => {
        sample.pick = i;
        for (const [n, b] of [...list.children].entries()) b.className = n === i ? 'on' : '';
        audition(track, 60);
      },
    })));
    const rest = make('input', { type: 'checkbox', checked: !sample || sample.leftover !== false });
    rest.onchange = () => { sample.leftover = rest.checked; notesChanged(track); };
    return make('section', { className: 'device sampler noteSynth' }, make('div', { className: 'title', textContent: 'Note synth' }),
      make('div', { className: 'body' }, open, file,
        make('small', { textContent: `${sample ? `${sample.events.length} notes from ${sample.name}. ` : ''}Every one plays at the key you press or draw. Blue notes are what it is made of: move, stretch, or Ctrl-drag to copy them.` }),
        list,
        make('label', { title: 'What is in a slice that is not a note: the attack’s click, breath, noise' }, rest, 'Attack and noise')));
  }

  $('addNoteSynth').onclick = () => {
    const chosen = state.selected;
    const from = chosen && !chosen.midi && chosen !== state.masterTrack && chosen.audio && chosen.audio[0].length > 1 ? chosen : null;
    addMidiTrack();
    const track = state.selected;
    track.name = track.name.replace('MIDI', 'Notes');
    track.instrument = 'Note slices';
    status('Looking for the notes…');
    setTimeout(() => {
      const data = DSP.mono(from ? from.audio : Demo.piano(state.sr)[0][1]);
      fill(track, data, from ? from.name : 'the example piano');
    }, 30);
  };

  api.device = device;
  api.load = load;
})(this);
