// Which hits set off the transient designer: where they come from (the usual markers, every track's,
// or chosen tracks'), how loud they must be, and the ones clicked to be ignored in the arrangement.
// The outcome is put with the effect's settings (`useHits`, `skipHits`), so playing and exporting are
// given the same. Left at the defaults, nothing is put there and the designer works as it always has.
(function triggersModule(root) {
  'use strict';

  const OFF_DB = -60; // a threshold this low lets every hit through
  const near = (list, at, within) => (list || []).some((o) => Math.abs(o - at) <= within);
  // `hits` without those within `within` samples of one to be ignored.
  const without = (hits, skip, within) => (skip && skip.length ? hits.filter((o) => !near(skip, o, within)) : hits);
  const merge = (lists) => [...new Set(lists.flat())].sort((a, b) => a - b);

  // The marks in `list` that are within reach of [from, to] are all taken out of use; if they all
  // already are, they are put back. Returns the new list of ignored places.
  function toggle(ignored, marks, from, to, within) {
    const inside = marks.filter((o) => o >= from - within && o <= to + within);
    if (!inside.length) return ignored || [];
    const all = inside.every((o) => near(ignored, o, within));
    const rest = (ignored || []).filter((o) => !near(inside, o, within));
    return all ? rest : [...rest, ...inside].sort((a, b) => a - b);
  }

  // A chain with its designers' lists moved back by `by` samples, for working a piece of the song.
  function shift(list, by) {
    const moved = (a) => a && a.map((o) => o - by);
    return list.map((fx) => {
      const p = fx.params;
      const block = (a) => a && { ...a, blocks: a.blocks.map(([from, to]) => [from - by, to - by]) };
      if (fx.onAuto) fx = { ...fx, onAuto: block(fx.onAuto) };
      // (Curves and on/off blocks keep their places in the song.)
      if (fx.auto) fx = { ...fx, auto: fx.auto.map((a) => (a.points ? { ...a, points: a.points.map(([at, ...rest]) => [at - by, ...rest]), ...(a.layers && { layers: a.layers.map((l) => ({ ...l, points: l.points.map(([at, ...rest]) => [at - by, ...rest]) })) }) } : a)) };
      if (fx.group && fx.group.onAuto) fx = { ...fx, group: { ...fx.group, onAuto: block(fx.group.onAuto) } };
      if (p && p.nodes) return { ...fx, params: { ...p, nodes: shift(p.nodes, by) } };
      if (fx.type !== 'transient' || !p || !(p.useHits || p.skipHits)) return fx;
      return { ...fx, params: { ...p, ...(p.useHits && { useHits: moved(p.useHits) }), ...(p.skipHits && { skipHits: moved(p.skipHits) }) } };
    });
  }

  // How loud a hit is, in dB of full scale: the recording's peak just there, or the note's velocity.
  function levelOf(tracks, at) {
    const sr = state.sr, beat = tracks.some((t) => t.midi) ? beatSamples() : 0, offset = beat ? grid().offset * sr : 0;
    let most = 0;
    for (const t of tracks) {
      if (t.midi) {
        for (const n of MidiTools.played(t)) {
          if (Math.abs(offset + n.start * beat - at) < 2) most = Math.max(most, n.velocity === undefined ? 1 : n.velocity);
        }
      } else if (t.audio) {
        const from = Math.max(0, at - (t.offset || 0) - Math.round(0.005 * sr));
        for (const ch of t.audio) for (let i = from, end = Math.min(ch.length, from + Math.round(0.035 * sr)); i < end; i++) most = Math.max(most, Math.abs(ch[i]));
      }
    }
    return 20 * Math.log10(most + 1e-9);
  }

  // The designers on a track or on the master, wherever they are wired.
  const designers = (holder) => (holder.fx || []).filter((f) => f.type === 'transient');
  const holders = () => [...state.tracks, state.masterTrack];
  const within = () => Math.round(0.02 * state.sr);

  function settle(holder, fx) {
    const p = fx.params, master = holder === state.masterTrack;
    const mode = p.trigger || 'default', db = p.trigDb ?? OFF_DB;
    // On the master, a hit ignored on any track's lane counts too (chosen tracks mind their own below).
    const lanes = !master ? [holder.ignored || []] : mode === 'default' ? state.tracks.map((t) => t.ignored || []) : [];
    const skip = merge([state.ignored || [], ...lanes]);
    let use = null;
    if (mode !== 'default' || (!p.spectral && (db > OFF_DB || skip.length))) {
      let from = master ? state.tracks : [holder], hits;
      if (mode === 'default') hits = master ? songHits() : hitsOf(holder);
      else {
        from = state.tracks.filter((t) => mode === 'all' || (p.trigTracks || []).includes(t.id));
        // A track's own markers only: never the whole song's standing in for a track without any.
        hits = merge(from.map((t) => without(t.midi ? noteHits([t]) : t.hits || [], t.ignored, within())));
        if (mode === 'all' && !hits.length) hits = songHits();
      }
      use = without(hits, skip, within());
      if (db > OFF_DB) use = use.filter((o) => levelOf(from, o) >= db);
    }
    if (use) p.useHits = use; else delete p.useHits;
    // Finding its own hits, the spectral mode is told which places to pass over.
    if (!use && p.spectral && skip.length) p.skipHits = skip; else delete p.skipHits;
  }

  // Called before anything is played or exported.
  function sync() {
    if (typeof state === 'undefined' || !state.masterTrack) return;
    for (const holder of holders()) for (const fx of designers(holder)) if (fx.params) settle(holder, fx);
  }

  // Ctrl+click or drag in the arrangement: `track` is the lane it was on (none for the ruler).
  function toggleMarks(track, marks, from, to, slack) {
    const lanes = track ? [track] : state.tracks;
    const out = merge([state.ignored || [], ...lanes.map((t) => t.ignored || [])]);
    const inside = marks.filter((o) => o >= from - slack && o <= to + slack);
    if (!inside.length) return false;
    if (inside.every((o) => near(out, o, slack))) { // back into use
      const keep = (list) => (list || []).filter((o) => !near(inside, o, slack));
      state.ignored = keep(state.ignored);
      for (const t of lanes) if (t.ignored) t.ignored = keep(t.ignored);
    } else {
      const holder = track || state;
      holder.ignored = merge([holder.ignored || [], inside.filter((o) => !near(out, o, slack))]);
    }
    return true;
  }

  const inUse = () => typeof state !== 'undefined' && !!state.masterTrack && holders().some((h) => designers(h).some((f) => f.on));
  const picked = () => merge(inUse() ? holders().flatMap((h) => designers(h).filter((f) => f.on).map((f) => f.params.useHits || [])) : []);

  const api = { OFF_DB, near, without, toggle, toggleMarks, shift, sync, settle, levelOf, inUse, picked };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Triggers = api;
})(this);
