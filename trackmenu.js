// Right-click on a track's header: Duplicate and Delete.
'use strict';

const TrackMenu = (() => {
  // Worked out again from the settings, or handled by itself below.
  const RUNTIME = ['audio', 'built', 'clips', 'processed', 'info', 'hitsFor', 'hits', 'job', 'waiting', 'levels', 'driven'];

  // "Bass" -> "Bass copy" -> "Bass copy 2".
  function copyName(name, names) {
    const base = `${name.replace(/ copy( \d+)?$/, '')} copy`;
    let out = base;
    for (let n = 2; names.includes(out); n++) out = `${base} ${n}`;
    return out;
  }

  // `t` as a track of its own: `plain` is its settings (no functions or runtime state), `fresh`
  // makes effect and clip ids. Recordings are shared (an edit makes a new one, never changes one).
  function copyTrack(t, { plain, clone, id, name, fresh }) {
    const bare = { ...t };
    for (const key of RUNTIME) delete bare[key];
    // Settings are copied right through, drawn and sampled data too: some are changed where they lie.
    const copy = { ...structuredClone(plain(bare)), id, name, processed: null, info: '', audio: t.audio };
    // Pieces keep pointing at the very same recording, which is how joins are told from cuts.
    const waves = new Map();
    const wave = (w) => waves.get(w) || waves.set(w, { ...clone(w), src: w.src }).get(w);
    if (t.clips) copy.clips = t.clips.map((c) => (c.wave ? { ...c, wave: wave(c.wave) } : { ...c }));
    if (t.built) copy.built = t.built;
    if (t.hits) { copy.hits = t.hits; copy.hitsFor = t.hitsFor; }

    const ids = new Map();
    const chains = [copy.fx || [], ...Object.values(copy.subs || {}).map((s) => s.fx || [])];
    for (const fx of chains.flat()) {
      delete fx.mid; // a macro stays with the one it was set on
      if (fx.id) { const next = fresh(); ids.set(fx.id, next); fx.id = next; }
      for (const key of ['trigTracks', 'targets']) {
        if (fx.params && Array.isArray(fx.params[key])) fx.params[key] = fx.params[key].map((x) => (x === t.id ? id : x));
      }
    }
    const to = (x) => (ids.has(x) ? ids.get(x) : x);
    for (const w of copy.wires || []) { w.from = to(w.from); w.to = to(w.to); }
    if (copy.mapAt) copy.mapAt = Object.fromEntries(Object.entries(copy.mapAt).map(([k, v]) => [to(k), v]));
    for (const l of copy.modLinks || []) if (l.where === 'fx') l.fx = to(l.fx);
    for (const m of copy.modulators || []) if (m.source === t.id) m.source = id;
    for (const c of copy.midiClips || []) c.id = fresh();
    return copy;
  }

  if (typeof document === 'undefined') return { copyTrack, copyName };

  // ------------------------------------------------------------------- the page
  // A new track with the same instrument and effects and nothing on it, for clips dragged below
  // the tracks (the caller puts them on it and records the step).
  function emptyCopy(track) {
    const copy = copyTrack(track, { plain: window.ProjectPlain, clone: FxDrag.clone, fresh: newId, id: ++trackIds, name: copyName(track.name, state.tracks.map((t) => t.name)) });
    copy.notes = [];
    copy.midiClips = [];
    state.tracks.push(copy);
    if (state.mode !== 'multi') setMode('multi');
    return copy;
  }

  function duplicate(track) {
    const at = state.tracks.indexOf(track);
    if (at < 0) return;
    if (window.Undo) window.Undo.step(); // what was done just before stays a step of its own
    const how = { plain: window.ProjectPlain, clone: FxDrag.clone, fresh: newId };
    const names = state.tracks.map((t) => t.name);
    const copy = copyTrack(track, { ...how, id: ++trackIds, name: copyName(track.name, names) });
    // A group is copied with the tracks in it.
    const inside = Route.members(track, state.tracks), ids = new Map([[track.id, copy.id]]);
    const more = inside.map((m) => {
      const made = copyTrack(m, { ...how, id: ++trackIds, name: copyName(m.name, names) });
      names.push(made.name);
      ids.set(m.id, made.id);
      return made;
    });
    for (const made of more) {
      if (ids.has(made.group)) made.group = ids.get(made.group);
      if (ids.has(made.out)) made.out = ids.get(made.out);
    }
    // What ducks the track ducks its copy as well.
    for (const holder of [...state.tracks, state.masterTrack]) {
      for (const fx of [...holder.fx, ...Object.values(holder.subs || {}).flatMap((s) => s.fx)]) {
        if (fx.type === 'duck' && fx.params.targets.includes(track.id)) fx.params.targets = [...fx.params.targets, copy.id];
      }
    }
    // Only multi-track mode plays two at once; what was not being heard stays unheard.
    const single = state.mode !== 'multi';
    if (single) state.tracks.forEach((t, i) => { if (i !== state.reference) t.mute = true; });
    const end = at + inside.length;
    state.tracks.splice(end + 1, 0, copy, ...more);
    if (state.reference > end) state.reference += 1 + more.length;
    for (const made of [copy, ...more]) if (made.midi) renderMidi(made);
    state.stale = false;
    if (single) setMode('multi');
    else { lanes(); changed(true); }
    select(copy);
    if (window.Undo) window.Undo.step();
    status(`${track.name} duplicated as ${copy.name}.`);
  }

  function open(event, track) {
    event.preventDefault();
    closeModMenu();
    const item = (textContent, run) => make('button', { textContent, onclick: () => { closeModMenu(); run(); } });
    const index = state.tracks.indexOf(track);
    modMenuBox = make('div', { className: 'modMenu' },
      ...(state.mode === 'multi' && !track.bus ? [item(`${index === state.reference ? '✓ ' : ''}Set as reference`, () => { state.reference = index; lanes(); changed(true); })] : []),
      item('Duplicate', () => duplicate(track)),
      item(window.BusUI?.chosen(track).length > 1 ? `Delete ${BusUI.chosen(track).length} tracks` : 'Delete',
        () => (window.BusUI ? BusUI.chosen(track) : [track]).forEach((t) => remove(state.tracks.indexOf(t)))),
      ...(window.BusUI ? BusUI.items(track) : []));
    Object.assign(modMenuBox.style, { left: `${Math.min(event.clientX, innerWidth - 220)}px`, top: `${event.clientY}px` });
    document.body.append(modMenuBox);
  }

  return { open, duplicate, emptyCopy, copyTrack, copyName };
})();

if (typeof module !== 'undefined') module.exports = TrackMenu;
