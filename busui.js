// Picking several tracks (Shift: a run of them, Ctrl: one more or less), groups, and sending tracks
// to a bus. What the sound does is in route.js; this is the page. Shares app.js's and tracks.js's state.
'use strict';

const BusUI = (() => {
  const COLOURS = ['#e0913a', '#4fb3d9', '#8fbf5a', '#c77dd1', '#d96a6a', '#d9c24f'];
  const picked = new Set(); // tracks
  let anchor = null, area = '';

  const byId = (id) => state.tracks.find((t) => t.id === id) || null;
  const inOrder = (set) => state.tracks.filter((t) => set.has(t));
  // The picked tracks if `track` is one of them, else `track` alone.
  const chosen = (track) => (picked.has(track) && picked.size > 1 ? inOrder(picked) : [track]);
  const show = () => document.querySelectorAll('#lanes canvas[data-index]').forEach((c) => c.parentElement.classList.toggle('picked', picked.has(state.tracks[Number(c.dataset.index)])));

  // Makes a change to where tracks go one step of undo, and has it heard.
  function change(run) {
    window.Undo?.step();
    const reference = state.tracks[state.reference];
    run();
    state.tracks = Route.arrange(state.tracks);
    state.reference = Math.max(0, state.tracks.indexOf(reference));
    if (state.mode !== 'multi') setMode('multi');
    else lanes();
    audioChanged();
    showChain();
    window.Undo?.step();
  }

  function newBus(name, isGroup) {
    const audio = [new Float32Array(1)];
    let n = 1;
    while (state.tracks.some((t) => t.name === `${name} ${n}`)) n++;
    return { ...newTrack(`${name} ${n}`, audio), bus: true, ...(isGroup ? { isGroup: true, colour: COLOURS[(n - 1) % COLOURS.length] } : {}), clips: [], built: audio };
  }

  function group(list) {
    // (One inside another that is being grouped goes with it.)
    const top = list.filter((t) => !list.some((g) => g !== t && Route.members(g, state.tracks).includes(t)));
    if (!top.length) return;
    let made;
    change(() => {
      made = newBus('Group', true);
      // A colour no other group has yet.
      made.colour = COLOURS.find((c) => !state.tracks.some((t) => t.isGroup && t.colour === c)) || made.colour;
      if (top.every((t) => t.group === top[0].group) && top[0].group) made.group = top[0].group;
      state.tracks.splice(state.tracks.indexOf(top[0]), 0, made);
      for (const t of top) { t.group = made.id; delete t.out; delete t.send; }
    });
    picked.clear();
    show();
    select(made);
    status(`${top.length} track${top.length === 1 ? '' : 's'} grouped. Effects on ${made.name} work on all of them together.`);
  }

  // A group is taken apart: its tracks move out, and the group's own row and effects go.
  function ungroup(groups) {
    if (!groups.length) return;
    change(() => {
      for (const g of groups) {
        if (g.fold) fold(g); // (its tracks come out as they were)
        Route.removed(g, state.tracks);
        state.tracks.splice(state.tracks.indexOf(g), 1);
      }
    });
    status('Ungrouped.');
  }
  // The group rows a Ctrl+Shift+G on `list` takes apart.
  const groupsOf = (list) => [...new Set(list.map((t) => (t.isGroup ? t : byId(t.group))).filter(Boolean))];

  // `to`: a track; 0, the Master; 'new', a new bus; undefined, as usual (the group, or the Master).
  function route(list, to) {
    let refused = 0;
    change(() => {
      let target = to;
      if (to === 'new') { target = newBus('Bus'); state.tracks.push(target); }
      for (const t of list) {
        if (target && !Route.canRoute(t, target, state.tracks)) { refused++; continue; }
        if (target === undefined) delete t.out;
        else t.out = target ? target.id : 0;
        if (!target) delete t.send;
      }
    });
    if (refused) status(`${refused === list.length ? 'Not routed' : 'Some were not routed'}: the sound would go round in a circle.`);
  }

  const targets = (list) => state.tracks.filter((to) => list.every((t) => Route.canRoute(t, to, state.tracks)));
  const usual = (t) => byId(t.group)?.name || 'Master';

  // Folding a group folds its own row and its tracks' to a line each; unfolding puts each back as it was.
  function fold(group) {
    const to = !group.fold;
    for (const t of Route.members(group, state.tracks)) {
      if (to) t.foldWas = { ...t.foldWas, [group.id]: !!t.fold };
      t.fold = to || !!t.foldWas?.[group.id];
      if (!to && t.foldWas) delete t.foldWas[group.id];
    }
    group.fold = to;
    lanes();
  }

  // What is fed to a group or bus, summed, for its lane. Worked out again only when that changes.
  const sums = new WeakMap(); // bus -> { parts, data }
  function paint(g, w, h, bus) {
    g.fillStyle = '#30353e';
    g.fillRect(0, h / 2, w, 1);
    const parts = state.tracks.filter((t) => t !== bus && !t.bus && !t.mute && t.processed && Route.reaches(t, bus, state.tracks))
      .map((t) => [t.processed[0], t.gain]);
    if (!parts.length) return;
    let kept = sums.get(bus);
    if (!kept || kept.parts.length !== parts.length || kept.parts.some(([data, gain], i) => data !== parts[i][0] || gain !== parts[i][1])) {
      const data = new Float32Array(length());
      for (const [from, gain] of parts) for (let i = 0, n = Math.min(data.length, from.length); i < n; i++) data[i] += from[i] * gain;
      sums.set(bus, (kept = { parts, data }));
    }
    wave(g, kept.data, w, h, 'rgba(76, 194, 255, .8)'); // (a group's colour is for its header)
  }

  // ---------------------------------------------------------------- the menu
  function items(track) {
    if (state.mode !== 'multi' && state.tracks.length < 2) return [];
    const list = chosen(track), out = [];
    const item = (textContent, run, title = '') => make('button', { textContent, title, onclick: () => { closeModMenu(); run(); } });
    const label = (textContent) => make('small', { className: 'menuLabel', textContent });
    const many = list.length > 1 ? ` ${list.length} tracks` : '';
    out.push(item(`Group${many} (Ctrl+G)`, () => group(list)));
    const groups = groupsOf(list);
    if (groups.length) out.push(item('Ungroup (Ctrl+Shift+G)', () => ungroup(groups)));
    if (list.some((t) => t.group)) out.push(item('Move out of group', () => change(() => list.forEach((t) => { const g = byId(t.group); if (g?.group) t.group = g.group; else delete t.group; }))));
    if (track.isGroup) {
      const colour = make('input', { type: 'color', value: track.colour || COLOURS[0] });
      colour.onchange = () => { closeModMenu(); change(() => { track.colour = colour.value; }); };
      out.push(item('Rename', () => rename(track)), make('label', { className: 'menuLabel' }, 'Colour ', colour));
    } else if (track.bus) out.push(item('Rename', () => rename(track)));
    out.push(label('Route to…'));
    if (list.some((t) => t.out !== undefined)) out.push(item(list.length > 1 ? 'As usual (group or Master)' : usual(track), () => route(list, undefined)));
    if (list.some((t) => t.group)) out.push(item('Master', () => route(list, 0)));
    for (const to of targets(list)) if (!list.every((t) => t.group === to.id && t.out === undefined)) out.push(item(to.name, () => route(list, to)));
    out.push(item('New bus track', () => route(list, 'new')));
    const routed = list.filter((t) => t.out > 0);
    if (routed.length) {
      const sending = routed.every((t) => t.send !== undefined);
      out.push(item(`${sending ? '✓ ' : ''}Send a copy (stays on ${usual(routed[0])})`, () => change(() => routed.forEach((t) => { if (sending) delete t.send; else t.send = 1; })),
        'The track still goes where it did, and a copy of it goes to the bus'));
      if (sending) {
        const level = make('input', { type: 'range', min: 0, max: 1.5, step: 0.05, value: routed[0].send, title: 'Send level' });
        level.oninput = () => { routed.forEach((t) => { t.send = Number(level.value); }); audioChanged(); };
        level.onchange = () => change(() => routed.forEach((t) => { t.send = Number(level.value); }));
        level.oninput = () => { routed.forEach((t) => { t.send = Number(level.value); }); audioChanged(); };
        out.push(make('label', { className: 'menuLabel' }, 'Send level ', level));
      }
    }
    return out;
  }

  function rename(track) {
    const el = document.querySelector(`#lanes canvas[data-index="${state.tracks.indexOf(track)}"]`)?.parentElement.querySelector('.head .name');
    if (!el) return;
    el.contentEditable = 'true';
    el.focus();
    document.getSelection().selectAllChildren(el);
    const done = (keep) => {
      el.onblur = el.onkeydown = null;
      el.contentEditable = 'false';
      const name = el.textContent.trim().slice(0, 60);
      if (keep && name && name !== track.name) change(() => { track.name = name; });
      else el.textContent = track.name;
    };
    el.onblur = () => done(true);
    el.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); done(e.key === 'Enter'); } };
  }

  // ---------------------------------------------------------------- each lane
  // Called by lanes() for every track, once its header is made.
  function head(track, headEl, lane) {
    if (picked.has(track)) lane.classList.add('picked');
    const parents = [];
    for (let g = byId(track.group); g && !parents.includes(g); g = byId(g.group)) parents.push(g);
    if (parents.length) {
      lane.classList.add('inGroup');
      lane.style.setProperty('--group', parents[0].colour || COLOURS[0]);
      lane.style.setProperty('--depth', parents.length);
    }
    if (track.isGroup) {
      lane.classList.add('groupLane');
      lane.style.setProperty('--group', track.colour || COLOURS[0]);
      headEl.querySelector('.foldBtn').title = `${track.fold ? 'Unfold this group and its tracks' : 'Fold this group and its tracks to a line each'} (Alt: all tracks)`;
    }
    if (track.bus) {
      const from = state.tracks.filter((t) => t !== track && Route.outputs(t, state.tracks).some((e) => e.to === track));
      const info = headEl.querySelector('small');
      info.textContent = info.title = from.length ? `From ${from.map((t) => t.name).join(', ')}` : 'Nothing is sent here';
      headEl.querySelector('.name').ondblclick = (e) => { e.stopPropagation(); rename(track); };
    }
    if (state.mode !== 'multi' || state.tracks.length < 2) return;
    const out = make('select', { className: 'outSel', title: 'Where this track’s sound goes' });
    const option = (value, text) => out.append(new Option(text, value));
    option('', `→ ${usual(track)}`);
    if (track.group) option('0', '→ Master');
    for (const to of targets([track])) if (to.id !== track.group) option(String(to.id), `→ ${to.name}`);
    option('new', '→ New bus…');
    out.value = track.out === undefined || (track.out === 0 && !track.group) ? '' : String(track.out);
    out.onchange = () => {
      const v = out.value;
      route([track], v === '' ? undefined : v === 'new' ? 'new' : v === '0' ? 0 : byId(Number(v)));
    };
    headEl.querySelector('small').before(out);
  }

  // ------------------------------------------------- picking and dragging titles
  const trackOf = (lane) => { const c = lane?.querySelector(':scope > canvas[data-index]'); return c ? state.tracks[Number(c.dataset.index)] : null; };
  const CONTROLS = 'button, input, select, label, .knob, canvas, [contenteditable="true"]';

  function pick(track, e) {
    if (e.shiftKey) {
      const from = state.tracks.indexOf(picked.size && anchor && state.tracks.includes(anchor) ? anchor : state.selected || track), to = state.tracks.indexOf(track);
      picked.clear();
      for (let i = Math.min(from < 0 ? to : from, to); i <= Math.max(from, to); i++) picked.add(state.tracks[i]);
    } else {
      if (!picked.size && state.selected && state.selected !== track) picked.add(state.selected);
      if (picked.has(track)) picked.delete(track); else picked.add(track);
      anchor = track;
    }
    show();
  }

  function drag(down, track) {
    const moving = new Set(chosen(track));
    for (const t of [...moving]) Route.members(t, state.tracks).forEach((m) => moving.add(m));
    let moved = false, drop = null;
    const clear = () => document.querySelectorAll('.dropBefore, .dropAfter, .dropInto').forEach((el) => el.classList.remove('dropBefore', 'dropAfter', 'dropInto'));
    const move = (e) => {
      moved = moved || Math.abs(e.clientY - down.clientY) > 8;
      if (!moved) return;
      document.body.style.cursor = 'grabbing';
      clear();
      drop = null;
      const lanesShown = [...document.querySelectorAll('#lanes .lane')].filter((l) => trackOf(l) && l.offsetHeight);
      for (const lane of lanesShown) {
        const box = lane.getBoundingClientRect(), at = (e.clientY - box.top) / box.height, t = trackOf(lane);
        if (at < 0 || at > 1 || moving.has(t)) continue;
        const how = t.isGroup && at > 0.25 && at < 0.75 ? 'dropInto' : at < 0.5 ? 'dropBefore' : 'dropAfter';
        lane.classList.add(how);
        drop = { t, how };
      }
    };
    const up = () => {
      removeEventListener('pointermove', move, true);
      removeEventListener('pointerup', up, true);
      removeEventListener('pointercancel', up, true);
      document.body.style.cursor = '';
      clear();
      if (moved && drop) place(moving, drop);
    };
    addEventListener('pointermove', move, true);
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', up, true);
  }

  // Puts the tracks dragged where they were let go; into a group if that is inside one.
  function place(moving, { t, how }) {
    const list = inOrder(moving), top = list.filter((x) => !list.some((g) => g.id === x.group));
    change(() => {
      const rest = state.tracks.filter((x) => !moving.has(x));
      let at = rest.indexOf(t) + (how === 'dropBefore' ? 0 : 1);
      if (how === 'dropInto') at += Route.members(t, rest).length;
      const above = rest[at - 1], below = rest[at];
      for (const x of top) {
        const to = how === 'dropInto' ? t.id : above?.isGroup ? above.id
          : below?.group || (above?.group && x.group === above.group ? above.group : undefined);
        const g = rest.find((y) => y.id === to);
        if (!to) delete x.group;
        else if (g && to !== x.group && Route.canRoute(x, g, state.tracks)) { x.group = to; delete x.out; delete x.send; }
      }
      rest.splice(at, 0, ...list);
      state.tracks = rest;
    });
  }

  addEventListener('pointerdown', (e) => {
    const headEl = e.target.closest?.('#lanes .lane > .head');
    area = headEl ? 'tracks' : e.target.closest?.('.autoOver, .autoRow, #autoStrip') ? 'curve' : e.target.closest?.('#chain') ? 'chain' : e.target.closest?.('.modMenu') ? area : '';
    const track = headEl && trackOf(headEl.parentElement);
    if (!track || e.target.closest(CONTROLS)) return;
    if (e.button === 2) { if (!picked.has(track) && picked.size) { picked.clear(); show(); } return; }
    if (e.button !== 0) return;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      pick(track, e);
      select(track);
      return;
    }
    if (!picked.has(track) && picked.size) { picked.clear(); show(); }
    anchor = track;
    if (e.target.closest('.name') && state.mode === 'multi' && state.tracks.length > 1) {
      e.preventDefault();
      e.stopPropagation(); // (a track's name moves the track, not the whole panel)
      select(track);
      drag(e, track);
    }
  }, true);

  // Delete takes away the tracks selected (their headers were pressed last), unless clips, notes
  // or a stretch of time are selected: those go first.
  addEventListener('keydown', (e) => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || area !== 'tracks' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'range') return;
    if (clipUi.range || clipUi.picked.size || (typeof MidiClips !== 'undefined' && MidiClips.picked())) return;
    const list = (picked.size ? [...picked] : [state.selected]).filter((t) => state.tracks.includes(t));
    if (!list.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    for (const t of list) remove(state.tracks.indexOf(t));
    picked.clear();
    show();
    if (window.Undo) window.Undo.step();
    status(list.length === 1 ? `${list[0].name} deleted.` : `${list.length} tracks deleted.`);
  }, true);

  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && picked.size) { picked.clear(); show(); return; }
    if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyG' || area !== 'tracks') return;
    if (e.target.isContentEditable || ['INPUT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
    const list = picked.size ? inOrder(picked) : state.selected ? [state.selected] : [];
    if (!list.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) ungroup(groupsOf(list));
    else group(list);
  }, true);

  return { head, items, picked, chosen, fold, paint };
})();

window.BusUI = BusUI;
