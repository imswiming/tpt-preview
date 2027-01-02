// MIDI clips: named boxes of notes on the MIDI lanes.
// A track's notes stay in one list (track.notes, in beats from the start of the song): that is what
// plays, exports and goes to the native engine. A clip is a stretch of that list:
//   track.midiClips = [{ id, name, start, length, loop?, hidden?, phase? }]   (beats)
// Clips on a track never overlap: one put over another trims or replaces what it covers. A step
// pattern starts with its clip; `phase` is how far into it a clip cut from another one begins.
// A note belongs to the clip it starts in. A looped clip has `loop`, the length of what repeats: the
// repeats are ordinary notes marked `rep`, made again whenever the first time round changes. Notes
// a clip has been shortened past are kept on it (`hidden`, counted from its start), not played.
'use strict';

const MidiClips = (() => {
  const EPS = 0.002, BAR = 4, TITLE = 15, EDGE = 8; // beats; beats; screen pixels; screen pixels
  let picked = null; // { track, id }: the clip a key or a menu works on
  let board = null; // a copied clip
  let ghost = null; // { track, start, length, name }: where a dragged clip would go

  const end = (c) => c.start + c.length;
  const inside = (c, n) => n.start >= c.start - EPS && n.start < end(c) - EPS;
  const floorBar = (b) => Math.floor((b + EPS) / BAR) * BAR;
  const ceilBar = (b) => Math.ceil((b - EPS) / BAR) * BAR;
  // Whether a step pattern writes this track's notes.
  const patterned = (track) => !!((track.kit && track.kit.seq) || (track.sample && track.sample.seq));
  const freshId = () => `c${Math.random().toString(36).slice(2, 9)}`;
  const clipsOn = (track) => track.midiClips || [];
  const find = (track, id) => clipsOn(track).find((c) => c.id === id) || null;
  const chosen = () => (picked && state.tracks.includes(picked.track) ? find(picked.track, picked.id) : null);
  const nameFor = (track) => `${track.name} ${clipsOn(track).length + 1}`.slice(0, 40);
  const make1 = (track, start, length) => ({ id: freshId(), name: nameFor(track), start, length });

  // Every note is in a clip, and looped clips have their repeats. Safe to call at any time.
  function ensure(track) {
    if (!track.midi || !track.notes) return;
    if (!track.midiClips) {
      if (!track.notes.length) return;
      // Notes from before there were clips: one clip over all of them, on whole bars.
      const from = floorBar(Math.min(...track.notes.map((n) => n.start)));
      const to = ceilBar(Math.max(...track.notes.map((n) => n.start + n.length)));
      track.midiClips = [{ id: freshId(), name: track.name.slice(0, 40), start: from, length: Math.max(BAR, to - from) }];
    }
    const clips = track.midiClips;
    apart(track);
    putBy(track);
    const loose = track.notes.filter((n) => !n.rep && !clips.some((c) => inside(c, n))).sort((a, b) => a.start - b.start);
    const open = typeof NotesView === 'undefined' ? null : NotesView.editing(track);
    for (const n of loose) {
      if (clips.some((c) => inside(c, n))) continue;
      const before = clips.filter((c) => end(c) <= n.start + EPS).sort((a, b) => end(b) - end(a))[0];
      const after = clips.filter((c) => c.start > n.start).sort((a, b) => a.start - b.start)[0];
      const top = after ? after.start : Infinity;
      const mine = open && find(track, open);
      // Into the clip being edited if it can reach, else one that ends just before, else one of its own.
      if (mine && !mine.loop && mine === before) mine.length = Math.min(top, ceilBar(n.start + EPS * 2)) - mine.start;
      else if (mine && !mine.loop && mine === after) {
        const from = Math.max(before ? end(before) : 0, floorBar(n.start));
        mine.length += mine.start - from; mine.start = from;
      } else if (before && !before.loop && n.start - end(before) < BAR) {
        before.length = Math.min(top, ceilBar(n.start + EPS * 2)) - before.start;
      } else {
        const from = Math.max(before ? end(before) : 0, floorBar(n.start));
        clips.push(make1(track, from, Math.max(0.25, Math.min(top, from + BAR) - from)));
      }
    }
    clips.sort((a, b) => a.start - b.start);
    repeats(track);
  }

  // Clips that lie over one another (from older projects) are trimmed to stop where the next one
  // begins; no note is moved or shortened, so it sounds as it did.
  function apart(track) {
    const clips = track.midiClips;
    clips.sort((a, b) => a.start - b.start || b.length - a.length);
    for (let i = 1; i < clips.length; i++) {
      const before = clips[i - 1], c = clips[i];
      if (end(before) <= c.start + EPS) continue;
      if (before.loop) unloop(track, before);
      const over = end(before) - end(c);
      if (c.start <= before.start + EPS) { clips.splice(--i, 1); continue; } // the shorter one covers no more
      before.length = c.start - before.start;
      if (over > EPS) { // what stuck out past the later clip becomes a clip of its own
        clips.splice(i + 1, 0, { id: freshId(), name: before.name, start: end(c), length: over });
        clips.sort((a, b) => a.start - b.start || b.length - a.length);
      }
    }
  }

  // A step pattern writes all its notes again, also past an end that was pulled in (up to
  // `clip.cut`, where it was): those are put by with the clip, which keeps its length.
  function putBy(track) {
    if (!(track.kit && track.kit.seq) && !(track.sample && track.sample.seq)) return;
    for (const c of track.midiClips) {
      if (!c.cut) continue;
      const next = track.midiClips.reduce((n, x) => (x !== c && x.start >= end(c) - EPS ? Math.min(n, x.start) : n), c.cut);
      const past = track.notes.filter((n) => !n.rep && n.start >= end(c) - EPS && n.start < next - EPS);
      if (!past.length) continue;
      track.notes = track.notes.filter((n) => !past.includes(n));
      const fresh = past.map((n) => ({ ...n, start: n.start - c.start }));
      c.hidden = [...(c.hidden || []).filter((n) => n.start + c.start >= next - EPS), ...fresh];
    }
  }

  function repeats(track) {
    const want = [];
    for (const c of clipsOn(track)) {
      if (!c.loop) continue;
      const source = track.notes.filter((n) => !n.rep && n.start >= c.start - EPS && n.start < c.start + c.loop - EPS);
      for (let k = 1; k * c.loop < c.length - EPS; k++) {
        for (const n of source) {
          const start = n.start + k * c.loop;
          if (start < end(c) - EPS) want.push({ ...n, start, length: Math.min(n.length, end(c) - start), rep: true });
        }
      }
    }
    const key = (list) => JSON.stringify(list.map((n) => [n.pitch, n.start, n.length, n.velocity, n.glide, n.hold]).sort((a, b) => a[1] - b[1] || a[0] - b[0]));
    const have = track.notes.filter((n) => n.rep);
    if (key(have) === key(want)) return;
    track.notes = [...track.notes.filter((n) => !n.rep), ...want];
  }

  // The notes of a clip as they are kept away from it: counted from its start, without repeats.
  const notesOf = (track, c) => track.notes.filter((n) => !n.rep && inside(c, n)).map((n) => ({ ...n, start: n.start - c.start }));

  // ------------------------------------------------------------------- edits
  // Each takes the model from one whole state to the next; `done` makes the sound catch up.

  function done(...tracks) {
    rollPicked.clear();
    for (const t of new Set(tracks)) notesChanged(t);
    showRoll();
    draw();
    remember();
  }

  // Takes what is on `track` between two beats out of the way (but for `keep`).
  function clear(track, from, to, keep) {
    for (const c of [...clipsOn(track)]) {
      if (c === keep || end(c) <= from + EPS || c.start >= to - EPS) continue;
      if (c.start >= from - EPS && end(c) <= to + EPS) drop(track, c);
      else if (c.start < from && end(c) > to) { const middle = cut(track, c, from); cut(track, middle, to); drop(track, middle); }
      else if (c.start < from) setEnd(track, c, from);
      else setStart(track, c, to);
    }
  }

  function drop(track, c) {
    track.notes = track.notes.filter((n) => !inside(c, n));
    track.midiClips = clipsOn(track).filter((x) => x !== c);
  }

  // Repeats become notes of their own.
  function unloop(track, c) {
    for (const n of track.notes) if (n.rep && inside(c, n)) delete n.rep;
    delete c.loop;
  }

  // Cuts a clip in two at a beat; gives the right-hand one.
  function cut(track, c, at) {
    if (at <= c.start + EPS || at >= end(c) - EPS) return null;
    if (c.loop) unloop(track, c);
    const right = { id: freshId(), name: c.name, start: at, length: end(c) - at };
    const kept = (c.hidden || []).map((n) => ({ ...n, start: n.start + c.start - at }));
    if (kept.some((n) => n.start >= 0)) right.hidden = kept.filter((n) => n.start >= 0);
    delete c.hidden;
    if (c.cut) { right.cut = c.cut; delete c.cut; }
    if (c.phase !== undefined || patterned(track)) right.phase = (c.phase || 0) + at - c.start;
    // A note ringing over the cut stops there; on the other side it is a note of its own (a drum
    // hit is not struck again).
    const over = track.notes.filter((n) => !n.rep && inside(c, n) && n.start < at - EPS && n.start + n.length > at + EPS);
    for (const n of over) {
      if (!patterned(track)) {
        const rest = { ...n, start: at, length: n.start + n.length - at };
        delete rest.full; delete rest.short;
        track.notes.push(rest);
      }
      n.length = at - n.start;
      delete n.full; delete n.short;
    }
    c.length = at - c.start;
    track.midiClips.push(right);
    track.midiClips.sort((a, b) => a.start - b.start);
    return right;
  }

  // The clip's right end: what falls outside is put by, what was put by comes back.
  function setEnd(track, c, to) {
    const length = Math.max(0.25, to - c.start);
    if (length < c.length - EPS) c.cut = Math.max(c.cut || 0, end(c));
    else if (c.cut && c.start + length >= c.cut - EPS) delete c.cut;
    if (c.loop) { c.length = length; if (length <= c.loop + EPS) delete c.loop; }
    if (length < c.length || !c.loop) {
      const out = track.notes.filter((n) => inside(c, n) && n.start >= c.start + length - EPS);
      const kept = [...(c.hidden || []), ...out.filter((n) => !n.rep).map((n) => ({ ...n, start: n.start - c.start }))];
      track.notes = track.notes.filter((n) => !out.includes(n));
      c.length = length;
      const back = kept.filter((n) => n.start >= 0 && n.start < length - EPS);
      track.notes.push(...back.map((n) => ({ ...n, start: n.start + c.start })));
      const still = kept.filter((n) => !back.includes(n));
      if (still.length) c.hidden = still; else delete c.hidden;
    }
    // A note ringing past the end is stopped there, and gets its length back when there is room.
    for (const n of track.notes) {
      if (!inside(c, n)) continue;
      if (n.full && Math.abs(n.length - n.short) < EPS) n.length = n.full;
      if (n.start + n.length > end(c) + EPS) {
        n.full = n.full || n.length;
        n.length = n.short = end(c) - n.start;
      } else { delete n.full; delete n.short; }
    }
  }

  // The left end: the notes stay where they are in the song.
  function setStart(track, c, from) {
    const to = end(c), start = Math.max(0, Math.min(from, to - 0.25));
    if (c.loop) unloop(track, c);
    const all = [...(c.hidden || []).map((n) => ({ ...n, start: n.start + c.start })), ...track.notes.filter((n) => inside(c, n))];
    track.notes = track.notes.filter((n) => !inside(c, n));
    if (c.phase !== undefined) c.phase += start - c.start;
    c.start = start;
    c.length = to - start;
    track.notes.push(...all.filter((n) => inside(c, n)));
    const still = all.filter((n) => !inside(c, n)).map((n) => ({ ...n, start: n.start - start }));
    if (still.length) c.hidden = still; else delete c.hidden;
  }

  // A clip (with its notes, counted from its start) put on a track.
  function put(track, clip, notes, at) {
    const c = { ...clip, id: freshId(), start: Math.max(0, at) };
    track.midiClips = track.midiClips || [];
    clear(track, c.start, end(c));
    track.midiClips.push(c);
    track.midiClips.sort((a, b) => a.start - b.start);
    track.notes.push(...notes.map((n) => ({ ...n, start: n.start + c.start })));
    picked = { track, id: c.id };
    return c;
  }

  // What lies in a stretch of beats, as clips of their own: the clips are cut at its ends, and each
  // piece comes with its notes counted from its start. `away`: taken off the track (else the track
  // is left as it was).
  function pieces(track, a, b, away) {
    ensure(track);
    const copyOf = () => ({ ...track, midiClips: clipsOn(track).map((c) => ({ ...c, hidden: c.hidden && c.hidden.map((n) => ({ ...n })) })), notes: track.notes.map((n) => ({ ...n })) });
    const t = away ? track : copyOf();
    t.midiClips = t.midiClips || [];
    for (const c of [...t.midiClips]) {
      if (end(c) <= a + EPS || c.start >= b - EPS) continue;
      const middle = c.start < a - EPS ? cut(t, c, a) : c;
      if (end(middle) > b + EPS) cut(t, middle, b);
    }
    const whole = t.midiClips.filter((c) => c.start >= a - EPS && end(c) <= b + EPS);
    const out = whole.map((c) => ({ clip: { ...c }, notes: notesOf(t, c) }));
    if (away) for (const c of whole) drop(t, c);
    return out;
  }

  // Pieces laid on a track, `by` beats along from where they were cut.
  function lay(track, held, by) {
    for (const { clip, notes } of held) put(track, { ...clip, hidden: clip.hidden && clip.hidden.map((n) => ({ ...n })) }, notes, clip.start + by);
    picked = null;
  }

  function create(track, from, length) {
    ensure(track);
    track.midiClips = track.midiClips || [];
    // Only where there is room: after a clip that reaches in, and up to the next one.
    let at = Math.max(0, from);
    const until = at + length;
    for (const c of clipsOn(track)) if (c.start <= at + EPS && end(c) > at) at = end(c);
    const after = clipsOn(track).find((c) => c.start > at + EPS);
    if (after && after.start - at < 0.25 - EPS) return after;
    const c = make1(track, at, Math.max(0.25, Math.min(until - at, after ? after.start - at : until - at)));
    track.midiClips.push(c);
    track.midiClips.sort((a, b) => a.start - b.start);
    picked = { track, id: c.id };
    done(track);
    return c;
  }

  function move(from, c, to, at) {
    const notes = notesOf(from, c), copy = { ...c };
    drop(from, c);
    put(to, copy, notes, at);
    done(from, to);
  }

  function remove() {
    const c = chosen();
    if (!c) return false;
    const t = picked.track;
    drop(t, c);
    picked = null;
    done(t);
    return true;
  }

  function copy() {
    const c = chosen();
    if (c) board = { clip: { ...c }, notes: notesOf(picked.track, c), track: picked.track };
    return !!c;
  }

  function paste(track, at) {
    if (!board) return false;
    const t = track && track.midi ? track : board.track;
    if (!state.tracks.includes(t)) return false;
    put(t, { ...board.clip }, board.notes, at);
    done(t);
    return true;
  }

  function duplicate() {
    const c = chosen();
    if (!c) return false;
    const t = picked.track;
    put(t, { ...c }, notesOf(t, c), end(c));
    done(t);
    return true;
  }

  // At the selection's ends, else at the playback bar.
  function split() {
    const c = chosen();
    if (!c) return false;
    const t = picked.track, at = snapBeat(sampleToBeats(state.cursor));
    if (!cut(t, c, at)) { status('Put the playback bar inside the clip, then split.'); return true; }
    done(t);
    return true;
  }

  function loop() {
    const c = chosen();
    if (!c) return;
    const t = picked.track;
    if (c.loop) unloop(t, c);
    else {
      c.loop = c.length;
      c.length *= 2;
      const after = clipsOn(t).find((x) => x !== c && x.start >= c.start + c.loop - EPS && x.start < end(c) - EPS);
      if (after) c.length = Math.max(c.loop, after.start - c.start);
    }
    done(t);
    if (c.loop) status('Looped: pull its right end to repeat it further.');
  }

  function rename() {
    const c = chosen();
    if (!c) return;
    const name = prompt('Clip name', c.name);
    if (name === null) return;
    c.name = name.trim().slice(0, 40) || c.name;
    draw();
    remember();
  }

  // From the piano roll's clip bar: an end taken to a beat, or ('slip') the notes slid by `to`
  // beats under the clip, those that leave it put by.
  function reshape(track, c, edge, to) {
    if (edge === 'end') {
      const finish = Math.max(c.start + 0.25, to);
      if (Math.abs(finish - end(c)) < EPS) return;
      clear(track, end(c), finish, c);
      setEnd(track, c, finish);
    } else if (edge === 'start') {
      const start = Math.max(0, Math.min(end(c) - 0.25, to));
      if (Math.abs(start - c.start) < EPS) return;
      clear(track, start, c.start, c);
      setStart(track, c, start);
    } else {
      if (Math.abs(to) < EPS) return;
      if (c.loop) unloop(track, c);
      const all = [...(c.hidden || []).map((n) => ({ ...n, start: n.start + c.start })), ...track.notes.filter((n) => inside(c, n))];
      track.notes = track.notes.filter((n) => !inside(c, n));
      const moved = all.map((n) => ({ ...n, start: n.start + to }));
      track.notes.push(...moved.filter((n) => inside(c, n)));
      const out = moved.filter((n) => !inside(c, n)).map((n) => ({ ...n, start: n.start - c.start }));
      if (out.length) c.hidden = out; else delete c.hidden;
    }
    done(track);
  }

  function edit(track, c) {
    picked = { track, id: c.id };
    select(track);
    NotesView.open(track, c.id);
  }

  // ------------------------------------------------------------------- drawing

  function paint(g, w, h, track) {
    ensure(track);
    const ratio = window.devicePixelRatio || 1, bar = TITLE * ratio;
    const pitches = track.notes.map((n) => n.pitch), low = Math.min(...pitches), high = Math.max(...pitches, low + 11);
    const x = (beat) => xOf(beatsToSample(beat), w);
    const box = (c, alpha) => {
      const left = x(c.start), width = x(end(c)) - left;
      if (left > w || left + width < 0) return;
      const round = Math.min(5 * ratio, Math.max(0, width / 2));
      g.globalAlpha = alpha;
      g.fillStyle = '#222324';
      g.beginPath();
      g.roundRect(left, 0, Math.max(1, width - 1), h - 1, round);
      g.fill();
      g.strokeStyle = '#4b4c4d';
      g.lineWidth = ratio;
      g.stroke();
      g.fillStyle = '#343536';
      g.beginPath();
      g.roundRect(left, 0, Math.max(1, width - 1), Math.min(bar, h), [round, round, 0, 0]);
      g.fill();
      if (c.loop) for (let at = c.start + c.loop; at < end(c) - EPS; at += c.loop) g.fillRect(x(at), 0, ratio, h);
      g.fillStyle = '#d1d2d3';
      g.font = `${10 * ratio}px system-ui`;
      g.save();
      g.beginPath();
      g.rect(left, 0, Math.max(0, width - 3), bar);
      g.clip();
      g.fillText(`${c.loop ? '⟳ ' : ''}${c.name}`, Math.max(left, 0) + 4 * ratio, bar - 4 * ratio);
      g.restore();
      g.globalAlpha = 1;
    };
    for (const c of clipsOn(track)) box(c, 1);
    // The track's sound as it was last rendered, faint behind the notes, inside its clips.
    if (track.audio?.[0]?.length > 1) {
      g.save();
      g.beginPath();
      for (const c of clipsOn(track)) g.rect(x(c.start), Math.min(bar, h), x(end(c)) - x(c.start) - 1, Math.max(0, h - bar - 1));
      g.clip();
      g.globalAlpha = 0.5;
      wave(g, track.audio[0], w, h, 'rgba(76, 194, 255, .6)', track.offset, track.invert ? -1 : 1);
      g.restore();
    }
    const rows = high - low + 1, room = Math.max(1, h - bar - 4 * ratio), each = room / rows;
    g.save();
    for (const n of track.notes) {
      const left = x(n.start), wide = x(n.start + n.length) - left;
      if (left > w || left + wide < 0) continue;
      g.fillStyle = n.rep ? 'rgba(255, 157, 46, .55)' : Theme.noteFill(g, left, wide);
      g.fillRect(left, bar + 2 * ratio + (high - n.pitch) * each, Math.max(ratio, wide - ratio), Math.max(ratio, Math.min(6 * ratio, each)));
    }
    g.restore();
    if (ghost && ghost.track === track) box(ghost, 0.75);
    outline(g, w, h, track);
  }

  // The picked clip's ring, drawn last so the title bar and notes do not cover it.
  function outline(g, w, h, track) {
    const ratio = window.devicePixelRatio || 1;
    const chosen = clipsOn(track).filter((c) => picked && picked.track === track && picked.id === c.id);
    if (ghost && ghost.track === track) chosen.push(ghost);
    for (const c of chosen) {
      const left = xOf(beatsToSample(c.start), w), width = xOf(beatsToSample(end(c)), w) - left;
      if (left > w || left + width < 0) continue;
      g.strokeStyle = '#ff9d2e';
      g.lineWidth = 2 * ratio;
      g.beginPath();
      g.roundRect(left + ratio, ratio, Math.max(1, width - 1 - 2 * ratio), Math.max(1, h - 1 - 2 * ratio), Math.max(0, Math.min(4 * ratio, width / 2 - ratio)));
      g.stroke();
    }
  }

  // ------------------------------------------------------------------- pointer

  const beatAt = (canvas, e) => sampleToBeats(sampleAt(canvas, e));
  const gridBeats = () => ($('snapBeats').checked && $('ruler').clientWidth ? gridStep(($('ruler').clientWidth / state.view.length) * beatSamples()) : 0); // the grid's lines
  function snapBeat(b, e) {
    const step = gridBeats();
    return e && (e.altKey || e.shiftKey) ? b : step ? Math.round(b / step) * step : b;
  }

  // What is under the pointer: a clip, and which part of it.
  function hitAt(canvas, track, e) {
    ensure(track);
    const box = canvas.getBoundingClientRect(), at = beatAt(canvas, e);
    const near = (sampleToBeats((state.view.length / box.width) * EDGE) - sampleToBeats(0));
    // The nearest end within reach, one of the clip under the pointer first.
    let best = null;
    for (const x of clipsOn(track)) {
      const within = at >= x.start && at < end(x), reach = Math.min(near, x.length / 3);
      for (const [edge, where] of [['start', x.start], ['end', end(x)]]) {
        const far = Math.abs(at - where) + (within ? 0 : near);
        if (Math.abs(at - where) <= (within ? reach : near) && (!best || far < best.far)) best = { clip: x, edge, far, where };
      }
    }
    const c = best ? best.clip : clipsOn(track).find((x) => at >= x.start && at < end(x));
    if (!c) return { at, clip: null };
    return { at, clip: c, title: e.clientY - box.top < TITLE, edge: best && best.edge, where: best && best.where };
  }

  function menu(canvas, track, e) {
    const found = hitAt(canvas, track, e);
    e.preventDefault();
    closeModMenu();
    const item = (textContent, run) => make('button', { textContent, onclick: () => { closeModMenu(); run(); } });
    const at = Math.max(0, found.clip ? found.clip.start : floorBar(found.at));
    let items;
    if (found.clip) {
      picked = { track, id: found.clip.id };
      clipUi.range = null;
      items = [item('Edit notes', () => edit(track, found.clip)), item('Rename…', rename), item('Split at the playback bar (Ctrl+E)', split),
        item('Duplicate (Ctrl+D)', duplicate), item('Copy (Ctrl+C)', copy), item(found.clip.loop ? 'Stop looping' : 'Loop', loop),
        item('Delete (Del)', remove)];
    } else {
      items = [item('Create MIDI clip', () => create(track, at, BAR))];
      if (board) items.push(item('Paste clip', () => paste(track, snapBeat(found.at))));
    }
    modMenuBox = make('div', { className: 'modMenu' }, ...items);
    Object.assign(modMenuBox.style, { left: `${Math.min(e.clientX, innerWidth - 240)}px`, top: `${Math.min(e.clientY, innerHeight - 220)}px` });
    canvas.oncontextmenu = (ev) => ev.preventDefault();
    document.body.append(modMenuBox);
    draw();
  }

  // Where the clip end under the pointer is (as a sample of the song), or null.
  function edgeAt(canvas, track, e) {
    const found = hitAt(canvas, track, e);
    return found.edge ? beatsToSample(found.where) : null;
  }

  // A press on a MIDI lane. A clip's title bar picks it up (its ends stretch it); anywhere else is
  // the lane's own selecting of time. Says whether the press was used.
  function down(canvas, track, e) {
    if (e.button === 2) {
      if (onSelection(canvas, track, e)) return false;
      menu(canvas, track, e);
      return true;
    }
    if (e.button !== 0 || (e.shiftKey && !hitAt(canvas, track, e).edge)) return false;
    const found = hitAt(canvas, track, e);
    // A title bar over the selected stretch drags just that piece (clips.js does it).
    if (found.title && !found.edge && onSelection(canvas, track, e)) return false;
    if (!found.clip || (!found.title && !found.edge)) {
      if (picked) { picked = null; draw(); }
      return false;
    }
    const c = found.clip, copying = (ev) => ev.ctrlKey || ev.metaKey || e.ctrlKey || e.metaKey || e.altKey;
    let fresh = false;
    picked = { track, id: c.id };
    clipUi.range = null;
    clipUi.picked.clear();
    draw();
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const laneUnder = (ev) => {
      const under = [...document.querySelectorAll('#lanes canvas[data-index]')]
        .find((o) => { const r = o.getBoundingClientRect(); return ev.clientY >= r.top && ev.clientY < r.bottom; });
      const t = under && state.tracks[Number(under.dataset.index)];
      return t && t.midi ? t : null;
    };
    const go = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      const by = beatAt(canvas, ev) - found.at;
      if (found.edge === 'end') ghost = { ...c, track, length: Math.max(gridBeats() || 0.25, snapBeat(end(c) + by, ev) - c.start) };
      else if (found.edge === 'start') {
        const start = Math.max(0, Math.min(end(c) - (gridBeats() || 0.25), snapBeat(c.start + by, ev)));
        ghost = { ...c, track, start, length: end(c) - start, loop: 0 };
      } else {
        const start = Math.max(0, snapBeat(c.start + by, ev.altKey && !e.altKey ? ev : null));
        fresh = belowTracks(ev);
        ghost = { ...c, track: fresh ? null : laneUnder(ev) || ghost?.track || track, start };
        newLane(fresh && [[beatsToSample(start), beatsToSample(start + c.length)]]);
        canvas.style.cursor = copying(ev) ? 'copy' : 'grabbing';
      }
      draw();
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', go);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const g = ghost;
      ghost = null;
      newLane(null);
      canvas.style.cursor = '';
      if (!moved || !g || ev.type === 'pointercancel') return draw();
      if (fresh && !found.edge) g.track = TrackMenu.emptyCopy(track);
      if (found.edge === 'end') { clear(track, end(c), c.start + g.length, c); setEnd(track, c, c.start + g.length); done(track); }
      else if (found.edge === 'start') { clear(track, g.start, c.start, c); setStart(track, c, g.start); done(track); }
      else if (copying(ev)) { put(g.track, { ...c }, notesOf(track, c), g.start); done(g.track); select(g.track); }
      else if (g.track !== track || Math.abs(g.start - c.start) > EPS) { move(track, c, g.track, g.start); if (g.track !== track) select(g.track); }
      else draw();
    };
    window.addEventListener('pointermove', go);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return true;
  }

  // Double-click: the clip's notes, in the dock; on an empty spot a new clip (over the selection,
  // if the spot is in it).
  function open(canvas, track, e) {
    const found = hitAt(canvas, track, e);
    if (found.clip) return edit(track, found.clip);
    const range = clipUi.range && clipUi.range.track === track ? clipUi.range : null;
    let from = floorBar(found.at), length = BAR;
    const when = sampleAt(canvas, e);
    if (range && when >= range.from && when < range.to) {
      from = sampleToBeats(range.from);
      length = sampleToBeats(range.to) - from;
      clipUi.range = null;
    }
    const before = clipsOn(track).filter((c) => end(c) <= found.at + EPS).sort((a, b) => end(b) - end(a))[0];
    if (before && end(before) > from) from = end(before);
    edit(track, create(track, from, length));
  }

  // Keys work on the picked clip while no stretch of time is selected (that has its own: clips.js).
  document.addEventListener('keydown', (e) => {
    if (typingIn(e.target) || (e.target.closest && e.target.closest('#notesView'))) return;
    if (document.querySelector('#patchPanel:not([hidden])') && FloatWin.focused() === 'patchPanel') return;
    if (clipUi.range || clipUi.picked.size) return;
    const ctrl = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    let used = false;
    if (key === 'delete' || key === 'backspace') used = remove();
    else if (ctrl && key === 'c') used = copy();
    else if (ctrl && key === 'x') used = copy() && remove();
    else if (ctrl && key === 'd') used = duplicate();
    else if (ctrl && key === 'e') used = split();
    else if (ctrl && key === 'v' && board && !clipUi.notes) used = paste(state.selected, snapBeat(sampleToBeats(state.cursor)));
    else if (key === 'escape' && picked) { picked = null; draw(); }
    if (used) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // The clips a stretch of beats touches, and all of them made into one.
  const spanned = (track, a, b) => clipsOn(track).filter((c) => end(c) > a + EPS && c.start < b - EPS).sort((x, y) => x.start - y.start);
  function merge(track, a, b) {
    const list = spanned(track, a, b);
    if (list.length < 2) return null;
    const first = list[0], to = Math.max(...list.map(end));
    for (const c of list) if (c.loop) unloop(track, c);
    first.length = to - first.start;
    delete first.cut;
    for (const c of list.slice(1)) track.midiClips.splice(track.midiClips.indexOf(c), 1);
    picked = null;
    return first;
  }

  return { spanned, merge, reshape, ensure, paint, outline, down, edgeAt, open, find, create, pieces, lay, remove, copy, paste, duplicate, split, loop, move, cut, setStart, setEnd, clear, end, inside,
    pick: (track, id) => { picked = id ? { track, id } : null; }, picked: () => picked };
})();

if (typeof module !== 'undefined') module.exports = MidiClips;
