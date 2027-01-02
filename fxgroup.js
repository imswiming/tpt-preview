// Folding devices to a strip, and groups of neighbouring effects: a named, coloured box with one on/off
// switch that folds, unfolds and moves as one. A group is only a note on each of its effects
// (`fx.group = { id, name, colour, off, folded }`), and switching it off switches its effects off
// (`fx.own` remembers each one's own switch), so playing, exporting and the desktop engine need to know
// nothing of groups.
'use strict';

const FxGroup = (() => {
  const COLOURS = ['#ffb347', '#6fcf97', '#b08cff', '#ff7a90', '#4cc2ff', '#e0d25a'];
  const gid = (fx) => fx.group?.id;
  const members = (list, id) => list.filter((f) => gid(f) === id);
  const newGroupId = () => `g${Math.random().toString(36).slice(2, 8)}`;
  const isOn = (fx) => (fx.group?.off ? fx.own !== false : fx.on);
  const setOn = (fx, on) => { if (fx.group?.off) fx.own = on; else fx.on = on; };

  // Puts an effect in the group `g` (a member's note), or with none takes it out of its group.
  function setGroup(fx, g) {
    if (gid(fx) === g?.id) return false;
    const own = isOn(fx);
    delete fx.own;
    if (g) fx.group = { ...g }; else delete fx.group;
    if (g?.off) { fx.own = own; fx.on = false; } else fx.on = own;
    return true;
  }

  function group(list, picked) {
    const at = picked.map((f) => list.indexOf(f)).filter((i) => i >= 0).sort((a, b) => a - b);
    if (!at.length) return null;
    const used = new Set(list.map(gid).filter(Boolean)).size;
    const g = { id: newGroupId(), name: `Group ${used + 1}`, colour: COLOURS[used % COLOURS.length] };
    // Neighbours only: everything from the first picked to the last.
    for (let i = at[0]; i <= at[at.length - 1]; i++) setGroup(list[i], g);
    return g.id;
  }
  const ungroup = (list, id) => members(list, id).forEach((f) => setGroup(f, null));
  const change = (list, id, what) => members(list, id).forEach((f) => Object.assign(f.group, what));
  function switchGroup(list, id, on) {
    for (const f of members(list, id)) {
      if (!f.group.off === on) continue;
      if (on) { f.on = f.own !== false; delete f.own; delete f.group.off; } else { f.own = f.on; f.on = false; f.group.off = true; }
    }
  }

  // An effect just added or moved with the arrows: between two of a group it joins it, and away
  // from every other of its own it leaves.
  function placed(list, fx) {
    const i = list.indexOf(fx), before = list[i - 1]?.group, after = list[i + 1]?.group;
    if (before && after && before.id === after.id) setGroup(fx, before);
    else if (fx.group && before?.id !== fx.group.id && after?.id !== fx.group.id && members(list, fx.group.id).length > 1) setGroup(fx, null);
  }

  // A group is one run of neighbours: whatever has been parted from the rest leaves it. Says whether
  // any switch changed.
  function normalize(list) {
    let changed = false;
    const put = (f, g) => { const was = f.on; setGroup(f, g); changed = changed || was !== f.on; };
    const runs = new Map();
    list.forEach((f, i) => {
      if (!f.group) return;
      const all = runs.get(gid(f)) || runs.set(gid(f), []).get(gid(f));
      if (i && gid(list[i - 1]) === gid(f)) all[all.length - 1].push(f); else all.push([f]);
    });
    for (const all of runs.values()) {
      const keep = all.reduce((a, b) => (b.length > a.length ? b : a));
      for (const run of all) if (run !== keep) run.forEach((f) => put(f, null));
    }
    return changed;
  }

  // A copy of a group is a group of its own.
  const renew = (list) => { const id = newGroupId(); list.forEach((f) => { f.group = { ...f.group, id }; }); };

  const api = { isOn, setOn, setGroup, group, ungroup, change, switchGroup, placed, normalize, renew, members };
  if (typeof document === 'undefined') return api;

  // ------------------------------------------------------------------- the page
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

  // A fold button on a device's header; a double click on the header does the same. `obj[key]` keeps it.
  function foldable(section, obj, key) {
    const title = section.querySelector(':scope > .title');
    if (!title) return section;
    const folded = !!obj[key];
    const flip = () => { obj[key] = !folded; showChain(); };
    // (A header that is more than words needs its name again once the rest is hidden.)
    if (title.children.length && !title.querySelector(':scope > label')) {
      const name = title.querySelector('.spName, b, strong')?.textContent || [...title.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || 'Instrument';
      title.prepend(el('span', { className: 'foldName', textContent: name }));
    }
    title.prepend(el('button', { className: 'foldBtn', textContent: folded ? '▸' : '▾', title: folded ? 'Unfold' : 'Fold to a strip (or double-click the header)', onclick: flip }));
    // Only the box itself switches on and off, so the name can be double-clicked.
    title.addEventListener('click', (e) => { if (e.target.closest('label') && e.target.tagName !== 'INPUT') e.preventDefault(); });
    title.addEventListener('dblclick', (e) => { if (!e.target.closest('button, input, select') && (folded || !section.openWindow)) flip(); });
    section.classList.toggle('folded', folded);
    return section;
  }

  let picked = { list: null, set: new Set(), from: null };
  const marks = new WeakMap(); // effect -> its device
  const mark = () => { for (const s of document.querySelectorAll('.device.fx')) s.classList.remove('fxPicked'); for (const f of picked.set) marks.get(f)?.classList.add('fxPicked'); };
  function pick(list, fx, range) {
    if (!range || picked.list !== list || !picked.from) picked = { list, set: new Set([fx]), from: fx };
    else {
      const a = list.indexOf(picked.from), b = list.indexOf(fx);
      picked.set = new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1));
    }
    mark();
  }
  const unpick = () => { picked = { list: null, set: new Set(), from: null }; mark(); };

  let menu = null;
  const shut = () => { menu?.remove(); menu = null; };
  function popup(event, items) {
    shut();
    menu = el('div', { className: 'modMenu' }, ...items);
    document.body.append(menu);
    menu.style.left = `${Math.min(event.clientX, innerWidth - menu.offsetWidth - 4)}px`;
    menu.style.top = `${Math.max(4, Math.min(event.clientY, innerHeight - menu.offsetHeight - 4))}px`;
  }
  const item = (text, run) => el('button', { textContent: text, onclick: () => { shut(); run(); } });
  const done = (audio) => { unpick(); if (audio) chainChanged(); else showChain(); };

  function groupItems(list, id) {
    const g = members(list, id)[0].group;
    const name = el('input', { value: g.name, title: 'Name of the group' });
    name.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') name.onchange(); };
    name.onchange = () => { change(list, id, { name: name.value.trim() || g.name }); shut(); done(false); };
    return [name,
      item('Next colour', () => { change(list, id, { colour: COLOURS[(COLOURS.indexOf(g.colour) + 1) % COLOURS.length] }); done(false); }),
      item('Ungroup', () => { ungroup(list, id); done(true); })];
  }

  function groupHead(view, list, id) {
    const all = members(list, id), g = all[0].group;
    const on = el('input', { type: 'checkbox', checked: !g.off });
    on.onchange = () => { switchGroup(list, id, on.checked); chainChanged(); };
    const label = el('label', {}, on, `${g.name}${g.folded ? ` (${all.length})` : ''}`);
    if (typeof OnOff !== 'undefined') OnOff.group(label, list, id);
    const title = el('div', { className: 'title' }, label,
      el('button', { className: 'foldBtn', textContent: g.folded ? '▸' : '▾', title: g.folded ? 'Unfold the group' : 'Fold the group to this strip', onclick: () => { change(list, id, { folded: !g.folded }); showChain(); } }),
      el('button', { textContent: '⋯', title: 'Rename, colour, ungroup', onclick: (e) => { e.stopPropagation(); popup(e, groupItems(list, id)); } }));
    title.addEventListener('click', (e) => { if (e.target.closest('label') && e.target.tagName !== 'INPUT') e.preventDefault(); });
    title.addEventListener('dblclick', (e) => { if (!e.target.closest('button, input')) { change(list, id, { folded: !g.folded }); showChain(); } });
    title.oncontextmenu = (e) => { e.preventDefault(); popup(e, groupItems(list, id)); };
    const section = el('section', { className: `device fxGroupHead${g.off ? ' off' : ''}` }, title);
    FxDrag.device(section, title, view, all[0], id);
    section.meterOf = { view, fx: all[all.length - 1] }; // (the group puts out what its last does)
    title.title = 'A group: drag to move all of it, Ctrl or Alt drag copies it. Double-click folds it.';
    return section;
  }

  // The devices of a chain (`view.fx`, one each, in order) with their folding, and the groups' boxes.
  function arrange(view, devices) {
    const list = view.fx;
    if (normalize(list)) setTimeout(chainChanged);
    if (picked.list !== list) picked = { list: null, set: new Set(), from: null };
    const out = [];
    list.forEach((fx, i) => {
      const section = foldable(devices[i], fx, 'folded'), title = section.querySelector(':scope > .title');
      marks.set(fx, section);
      section.classList.toggle('fxPicked', picked.set.has(fx));
      title.addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); });
      title.addEventListener('click', (e) => { if (e.shiftKey && !e.target.closest('button, select')) { e.preventDefault(); pick(list, fx, true); } else if (!e.target.closest('button, input, select')) pick(list, fx, false); });
      title.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!picked.set.has(fx)) pick(list, fx, false);
        popup(e, [item(picked.set.size > 1 ? `Group ${picked.set.size} effects (Ctrl+G)` : 'Group (Ctrl+G)', () => { group(list, [...picked.set]); done(true); }),
          ...(fx.group ? [item('Take out of the group', () => { const id = gid(fx), all = members(list, id);
            // From the middle it goes to the end of the group.
            const last = list.indexOf(all[all.length - 1]); setGroup(fx, null); list.splice(last, 0, list.splice(list.indexOf(fx), 1)[0]); done(true); })] : []),
          item(fx.folded ? 'Unfold' : 'Fold', () => { fx.folded = !fx.folded; showChain(); })]);
      });
      if (fx.group) {
        const g = fx.group;
        if (gid(list[i - 1] || {}) !== g.id) { const head = groupHead(view, list, g.id); head.dataset.group = g.id; head.style.setProperty('--group', g.colour); out.push(head); }
        if (g.folded) return;
        section.dataset.group = g.id;
        section.style.setProperty('--group', g.colour);
        section.classList.add('inGroup');
        if (gid(list[i + 1] || {}) !== g.id) section.classList.add('groupEnd');
        if (view.owner) out[out.length - 1]?.classList.add('subFx');
      }
      out.push(section);
    });
    return out;
  }

  document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) shut(); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { shut(); return; }
    if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyG' || !picked.set.size) return;
    e.preventDefault();
    e.stopPropagation();
    const list = picked.list;
    if (e.shiftKey) new Set([...picked.set].map(gid).filter(Boolean)).forEach((id) => ungroup(list, id));
    else group(list, [...picked.set]);
    done(true);
  }, true);

  return { ...api, foldable, arrange };
})();

if (typeof module !== 'undefined') module.exports = FxGroup;
