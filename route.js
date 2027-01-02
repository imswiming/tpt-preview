// Where each track's sound goes: to the Master, into a group, or into another track (a bus).
//
// The data, all plain settings on a track (so saved, undone and copied with it):
//   bus: true        a group or bus track, with no recording of its own
//   group: id        the group it belongs to (its sound goes there unless `out` says otherwise)
//   out: id | 0      routed to that track, or (0) straight to the Master; absent: the group, or Master
//   send: 0…1.5      with `out`: keep going where it would, and send this much to `out` as well
// `Route.plan(tracks)` is what the players and the renderer follow; `Route.outputs(track, tracks)`
// says where one track goes. A project that routes nothing has no plan, and plays as it always did.
'use strict';

const Route = (() => {
  const index = (tracks) => new Map(tracks.map((t) => [t.id, t]));

  // Whether a track is left out, with nothing routed: while any is soloed those are heard, muted or
  // not, and the rest are not; otherwise the muted ones are left out.
  const silenced = (t, tracks) => (tracks.some((x) => x.solo) ? !t.solo : !!t.mute);

  // [{ to: track or null (the Master), gain }]
  function outputs(t, tracks, by = index(tracks)) {
    const group = (t.group !== t.id && by.get(t.group)) || null;
    const out = (t.out > 0 && t.out !== t.id && by.get(t.out)) || null;
    if (out && t.send !== undefined && t.send !== null) return [{ to: group, gain: 1 }, { to: out, gain: t.send }];
    if (t.out === 0) return [{ to: null, gain: 1 }];
    return [{ to: out || group, gain: 1 }];
  }

  // Whether `from`'s sound gets to `to`, directly or through others.
  function reaches(from, to, tracks, by = index(tracks), seen = new Set()) {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return outputs(from, tracks, by).some((e) => e.to && reaches(e.to, to, tracks, by, seen));
  }

  // Whether `from` may be sent to `to` (null: the Master) without the sound going round in a circle.
  const canRoute = (from, to, tracks) => !to || (from !== to && !reaches(to, from, tracks));

  // Map: track id -> { heard, own (its own sound is heard), dry (goes to the Master), sends: [{ to, gain }] },
  // or null when nothing is routed. Mute and solo are worked in, as in a mixer: soloing a track keeps
  // the groups and buses it goes through open, soloing a group or bus keeps what feeds it playing.
  function plan(tracks) {
    const by = index(tracks), edges = new Map(tracks.map((t) => [t, []]));
    const leads = (a, b, seen = new Set()) => a === b || (!seen.has(a) && !!seen.add(a) && edges.get(a).some((e) => e.to && leads(e.to, b, seen)));
    let routed = false;
    for (const t of tracks) {
      for (const e of outputs(t, tracks, by)) {
        if (e.to && leads(e.to, t)) continue; // (a circle, from a file edited by hand: dropped)
        edges.get(t).push(e);
        routed = routed || !!e.to;
      }
    }
    if (!routed) return null;
    // (Solo overrides mute, for the soloed track and the groups and buses it goes through.)
    const soloed = tracks.filter((t) => t.solo), down = new Set(), up = new Set(soloed);
    const walk = (t) => { if (!down.has(t)) { down.add(t); edges.get(t).forEach((e) => e.to && walk(e.to)); } };
    soloed.forEach(walk);
    for (let grew = true; grew;) {
      grew = false;
      for (const t of tracks) if (!up.has(t) && edges.get(t).some((e) => e.to && up.has(e.to))) { up.add(t); grew = true; }
    }
    const kept = new Map();
    const open = (t) => {
      if (!kept.has(t)) {
        kept.set(t, t.mute && !down.has(t) ? [] : edges.get(t).filter((e) => (!soloed.length || down.has(t) || (up.has(t) && !!e.to && up.has(e.to)))
          && (!e.to || open(e.to).length)));
      }
      return kept.get(t);
    };
    return new Map(tracks.map((t) => {
      const list = open(t);
      return [t.id, {
        heard: list.length > 0, own: !soloed.length || up.has(t), dry: list.some((e) => !e.to),
        sends: list.filter((e) => e.to).map((e) => ({ to: e.to.id, gain: e.gain })),
      }];
    }));
  }

  // The tracks in a group, and those in the groups inside it.
  function members(group, tracks) {
    const found = new Set([group]);
    for (let grew = true; grew;) {
      grew = false;
      for (const t of tracks) if (!found.has(t) && [...found].some((g) => g.id === t.group)) { found.add(t); grew = true; }
    }
    found.delete(group);
    return tracks.filter((t) => found.has(t));
  }

  // The list with every group's tracks right under it (the order otherwise kept).
  function arrange(tracks) {
    const by = index(tracks), out = [], done = new Set();
    const put = (t) => {
      if (done.has(t)) return;
      done.add(t);
      out.push(t);
      for (const m of tracks) if (m.group === t.id) put(m);
    };
    for (const t of tracks) if (!by.has(t.group)) put(t);
    for (const t of tracks) put(t);
    return out;
  }

  // Before `gone` is removed: its members move up to its own group, and what was sent to it goes
  // where it would have without that.
  function removed(gone, tracks) {
    for (const t of tracks) {
      if (t.group === gone.id) { if (gone.group && gone.group !== t.id) t.group = gone.group; else delete t.group; }
      if (t.out === gone.id) { delete t.out; delete t.send; }
    }
  }

  return { outputs, silenced, reaches, canRoute, plan, members, arrange, removed };
})();

if (typeof module !== 'undefined') module.exports = Route;
