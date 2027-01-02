// Undo and redo (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y): the project as it was before the last change.
// It covers what you edit: the notes on every MIDI track, instrument and sample settings, every
// effect and its settings (also the ones under a drum or note), the master chain and equalizer,
// macros, track volume, mute, solo, names and order, and tracks being added or removed. It does not
// cover the view or the playback bar. Audio tracks' clips (cut, moved, deleted, warped) are covered:
// the list of pieces is kept, and the audio made from it again.
//
// How: a copy of all of that is taken whenever things have been still for a moment after a change
// (so dragging a note is one step), and kept on a list. The recordings are not copied, only pointed at.
'use strict';

(() => {
  const LIMIT = 100, POLL = 250;
  const undos = [], redos = [];
  let current = null, currentSig = '', lastSeen = '', applying = false;

  const serials = new WeakMap();
  let serial = 0;
  const serialOf = (v) => { if (!serials.has(v)) serials.set(v, ++serial); return serials.get(v); };
  const signature = (snap) => JSON.stringify(snap.data, (k, v) => (ArrayBuffer.isView(v) ? `~${serialOf(v)}.${v.length}` : v)) + snap.tracks.map((t) => t.id).join();

  // A track that hasn't changed since the last copy shares that one, rather than having its own.
  const copies = new WeakMap(); // track -> [what it was, as text, the copy]
  const textOf = (v) => JSON.stringify(v, (k, x) => (ArrayBuffer.isView(x) ? `~${serialOf(x)}.${x.length}` : x));
  const copyOf = (t) => {
    const copy = window.ProjectPlain(t), text = textOf(copy), was = copies.get(t);
    if (was && was[0] === text) return was[1];
    copies.set(t, [text, copy]);
    return copy;
  };

  const take = () => {
    const plain = window.ProjectPlain, data = new Map();
    state.tracks.forEach((t) => data.set(t, copyOf(t)));
    return {
      tracks: state.tracks.slice(), reference: state.reference, selected: state.selected,
      data,
      clips: new Map(state.tracks.filter((t) => !t.midi).map((t) => [t, clipsNow(t)])),
      other: plain({ masterFx: state.masterTrack.fx, masterMods: state.masterTrack.modulators || [], masterLinks: state.masterTrack.modLinks || [], masterEq, macros: state.macros || [], regions: state.regions, ignored: state.ignored || [], bpm: $('bpm').value, offset: $('beatOffset').value }),
      get dataObject() { return Object.fromEntries([...data].map(([t, d]) => [t.id, d])); },
    };
  };
  const sigOf = (snap) => signature({ data: { t: snap.dataObject, o: snap.other }, tracks: snap.tracks }) + textOf([...snap.clips.values()]);
  // A track's clips (one never cut is its whole recording as one).
  // (A clip drawn on in the waveform editor is made again from its recording and layers, so each
  // step of history need not keep a whole copy of the sound.)
  const clipsNow = (t) => (t.clips || [{ src: t.audio, from: 0, len: t.audio[0].length, at: 0, name: t.name }]).map((c) => (c.wave ? { ...c, src: undefined } : { ...c }));

  // Called every moment; a change that has stopped moving is kept as a step.
  // (`now`: the change is complete, so it needn't be waited on to stop moving.)
  function poll(at) {
    if (applying || !state.tracks.length || typeof ProjectPlain === 'undefined') return;
    const now = take(), sig = sigOf(now);
    if (!current) { current = now; currentSig = sig; lastSeen = sig; return; }
    if (sig !== lastSeen && at !== true) { lastSeen = sig; return; } // still moving
    if (sig === currentSig) return;
    lastSeen = sig;
    undos.push(current);
    if (undos.length > LIMIT) undos.shift();
    redos.length = 0;
    current = now;
    currentSig = sig;
    buttons();
  }

  function restore(snap) {
    applying = true;
    try {
      const plain = window.ProjectPlain, was = new Map(state.tracks.map((t) => [t, JSON.stringify(plain(t), (k, v) => (ArrayBuffer.isView(v) ? `~${serialOf(v)}` : v))]));
      state.tracks = snap.tracks.slice();
      let recut = false;
      for (const [t, clips] of snap.clips) {
        if (textOf(clipsNow(t)) === textOf(clips)) continue;
        const made = new Map(), again = (wave) => made.get(wave) || made.set(wave, window.WaveEdit.bake(wave, state.sr)).get(wave);
        t.clips = clips.map((c) => (c.wave ? { ...c, src: again(c.wave) } : { ...c }));
        rebuildPatched(t); // (what is heard stays shown while the rest is worked out)
        recut = true;
      }
      if (recut) { clipUi.picked.clear(); clipUi.range = null; state.gridAuto = false; }
      for (const t of state.tracks) {
        const copy = plain(snap.data.get(t));
        for (const key of Object.keys(t)) if (!(key in copy) && !['audio', 'processed', 'info', 'hitsFor', 'hits', 'built', 'clips', 'job', 'waiting', 'levels', 'driven'].includes(key)) delete t[key];
        Object.assign(t, copy);
      }
      const other = plain(snap.other);
      state.masterTrack.fx = other.masterFx;
      state.masterTrack.modulators = other.masterMods || [];
      state.masterTrack.modLinks = other.masterLinks || [];
      for (const k of Object.keys(masterEq)) delete masterEq[k];
      Object.assign(masterEq, other.masterEq);
      state.macros = other.macros;
      state.regions = other.regions;
      state.ignored = other.ignored || [];
      $('bpm').value = other.bpm;
      $('beatOffset').value = other.offset;
      const retimed = retime(); // the loop and cursor go back to the same bars
      state.reference = Math.min(snap.reference, state.tracks.length - 1);
      state.selected = state.tracks.includes(snap.selected) ? snap.selected : null;
      if (typeof rollPicked !== 'undefined') rollPicked.clear();
      // MIDI tracks play their notes into their audio again where those changed.
      for (const t of state.tracks) {
        if (!t.midi) continue;
        const now = JSON.stringify(plain(t), (k, v) => (ArrayBuffer.isView(v) ? `~${serialOf(v)}` : v));
        if (was.get(t) !== now || retimed) renderMidi(t); // a tempo put back moves every note
      }
      if (typeof macroDraw === 'function') macroDraw();
      lanes();
      if (state.tracks.length) { setView(state.view.start, state.view.length); changed(recut); }
      if (state.selected) select(state.selected); else showSelected();
      showChain();
      if (typeof showRoll === 'function') showRoll();
      if (typeof PatchUI !== 'undefined') PatchUI.refresh();
      heard();
      retimed?.();
    } finally {
      current = take();
      currentSig = lastSeen = sigOf(current);
      applying = false;
      buttons();
    }
  }

  function undo() {
    poll(true); // a change just made is a step too
    if (!undos.length) { status('Nothing to undo.'); return; }
    redos.push(current);
    restore(undos.pop());
    status('Undone.');
  }
  function redo() {
    if (!redos.length) { status('Nothing to redo.'); return; }
    undos.push(current);
    restore(redos.pop());
    status('Redone.');
  }

  const buttons = () => {
    const u = document.getElementById('undoBtn'), r = document.getElementById('redoBtn');
    if (u) u.disabled = !undos.length;
    if (r) r.disabled = !redos.length;
  };

  addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const el = e.target, typing = el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['range', 'checkbox', 'button', 'radio'].includes(el.type)) || el.isContentEditable);
    if (typing) return; // a text box has its own undo
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
  });

  const make = (id, text, title, run) => Object.assign(document.createElement('button'), { id, textContent: text, title, disabled: true, onclick: run });
  const anchor = document.getElementById('macroOpen') || document.getElementById('status');
  anchor.before(make('undoBtn', 'Undo', 'Undo the last change (Ctrl+Z)', undo), make('redoBtn', 'Redo', 'Redo (Ctrl+Shift+Z)', redo));
  setInterval(() => { if (!clipUi.drag && !state.previewing && !(typeof SamplerXUI !== 'undefined' && SamplerXUI.recording?.())) poll(); }, POLL); // (a take being recorded is one step)
  window.Undo = { undo, redo, poll, step: () => poll(true) };
})();
