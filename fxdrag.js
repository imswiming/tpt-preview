// Effects dragged by their headers: onto another track, the Master, a drum or slice's own chain, or
// another place in a chain. A plain drag moves; with Ctrl (or Alt) held it leaves a copy behind.
// A "place" is { holder, key }: a track or the Master, and `key` for one sound's own chain under it.
'use strict';

const FxDrag = (() => {
  const listOf = ({ holder, key }) => (key === undefined ? holder.fx : ((holder.subs = holder.subs || {})[key] = holder.subs[key] || { fx: [] }).fx);
  const same = (a, b) => a.holder === b.holder && a.key === b.key;
  // Recordings are pointed at rather than copied, and anything worked out from the settings is left behind.
  const clone = (v) => {
    if (Array.isArray(v)) return v.map(clone);
    if (!v || typeof v !== 'object' || (Object.getPrototypeOf(v) !== null && Object.getPrototypeOf(Object.getPrototypeOf(v)) !== null)) return v;
    return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function').map(([k, x]) => [k, clone(x)]));
  };
  const nextId = (list) => 1 + Math.max(0, ...list.map((x) => x.id || 0));

  // The modulators turning an effect's knobs go with it: to the same modulators on the same track,
  // or else to copies of them on the other one.
  function modsAlong(from, to, oldId, fx, moved) {
    const src = from.holder, dst = to.holder;
    const links = (src.modLinks || []).filter((l) => l.where === 'fx' && l.fx === oldId);
    if (!links.length) return false;
    if (moved) src.modLinks = src.modLinks.filter((l) => !links.includes(l));
    if (to.key !== undefined) return true; // one sound's own chain has no modulators
    const made = new Map();
    const bring = (id) => {
      if (src === dst) return id;
      if (made.has(id)) return made.get(id);
      const m = (src.modulators || []).find((x) => x.id === id);
      if (!m) return undefined;
      const copy = { ...clone(m), id: nextId(dst.modulators || []) };
      dst.modulators = [...(dst.modulators || []), copy];
      made.set(id, copy.id);
      // A modulator on this one's settings is part of it.
      for (const l of (src.modLinks || []).filter((x) => x.where === 'mod' && x.fx === id)) add(l, { fx: copy.id });
      return copy.id;
    };
    const add = (link, change) => {
      const mod = bring(link.mod);
      if (mod !== undefined) dst.modLinks = [...(dst.modLinks || []), { ...clone(link), ...change, mod, id: nextId(dst.modLinks || []) }];
    };
    links.forEach((l) => add(l, { fx: fx.id }));
    return false;
  }

  // Puts `fx` (out of `from`'s chain, or new when `from` is null) into `to`'s, before `at` or at the end.
  // Says what happened: null for nothing, else { fx, lostMods }.
  function transfer(fx, from, to, { at, copy, id, macros = [] }) {
    const source = from && listOf(from), target = listOf(to);
    const stays = from && same(from, to) && !copy;
    if (stays && (to.holder.wires && to.key === undefined)) return null; // there the cables say the order
    const index = source ? source.indexOf(fx) : -1;
    if (from && index < 0) return null;
    if (stays) {
      const end = at === undefined ? target.length - 1 : at;
      if (end === index) return null;
      target.splice(end, 0, target.splice(index, 1)[0]);
      return { fx };
    }
    const oldId = fx.id;
    let put = fx;
    if (copy) { put = clone(fx); delete put.mid; } // a macro stays with the one it was set on
    if (copy || !put.id) put.id = id();
    if (from && !copy) {
      source.splice(index, 1);
      for (const m of macros) for (const t of m.targets) if (put.mid && t.node === put.mid && t.track === String(from.holder.id ?? 'master')) t.track = String(to.holder.id ?? 'master');
    }
    const wired = to.holder.wires && to.key === undefined;
    target.splice(wired || at === undefined ? target.length : at, 0, put);
    // On a wired chain it goes last: what went to the output goes through it.
    if (wired) {
      const outs = to.holder.wires.filter((w) => w.to === 'out' && !w.back);
      outs.forEach((w) => { w.to = put.id; });
      if (!outs.length) to.holder.wires.push({ from: 'in', to: put.id, level: 0 });
      to.holder.wires.push({ from: put.id, to: 'out', level: 0 });
    }
    return { fx: put, lostMods: !!from && oldId !== undefined && modsAlong(from, to, oldId, put, !copy) };
  }

  // A whole group, in order, to before `at` of the other chain (counted without it when it is moved
  // along its own). Says what happened, as transfer does.
  function transferGroup(gid, from, to, { at, copy, id, macros }) {
    const source = listOf(from), all = source.filter((f) => f.group?.id === gid);
    if (!all.length) return null;
    if (same(from, to) && !copy) {
      if (to.holder.wires && to.key === undefined) return null;
      const rest = source.filter((f) => !all.includes(f)), end = at === undefined ? rest.length : at;
      if (end === source.indexOf(all[0])) return null;
      rest.splice(end, 0, ...all);
      source.splice(0, source.length, ...rest);
      return { fx: all[0], all };
    }
    let lostMods = false;
    const put = all.map((fx, i) => {
      const done = transfer(fx, from, to, { at: at === undefined ? undefined : at + i, copy: copy ? true : false, id, macros });
      lostMods = lostMods || done.lostMods;
      return done.fx;
    });
    return { fx: put[0], all: put, lostMods };
  }

  if (typeof document === 'undefined') return { transfer, transferGroup, clone };

  // ------------------------------------------------------------------- the page
  const devices = new WeakMap(); // a device on screen -> { place, fx }
  let drag = null, marked = null;
  const mark = (el) => {
    if (marked === el) return;
    marked?.classList.remove('fxDropAt');
    marked = el;
    el?.classList.add('fxDropAt');
  };
  const start = (what) => (event) => {
    drag = what;
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('text/fx', what.fx.type);
    // The whole device follows the pointer, not only the header it was taken by.
    const r = what.section.getBoundingClientRect();
    event.dataTransfer.setDragImage?.(what.section, event.clientX - r.left, event.clientY - r.top);
  };

  // `view` is the track, or the stand-in for one sound under it (see subsDevices).
  // (`gid`: the header of a whole group, `fx` being its first.)
  function device(section, title, view, fx, gid) {
    const place = view.owner ? { holder: view.owner, key: view.key } : { holder: view };
    devices.set(section, { place, fx, gid });
    title.draggable = true;
    title.title = 'Drag onto another track, the Master, a drum or another place in the chain. Ctrl or Alt drag copies it.';
    title.ondragstart = start({ place, fx, section, gid });
  }

  const here = () => state.selected || state.masterTrack;
  const soundAt = (i) => {
    const track = state.selected, key = track && subsFor(track) ? subEntries(track)[i] : undefined;
    return key === undefined ? null : { holder: track, key };
  };
  const indexIn = (el, selector) => [...el.parentElement.querySelectorAll(`:scope > ${selector}`)].indexOf(el);

  // What the pointer is over: { el (to light up), place, at (the effect to go in front of) }.
  function under(node) {
    if (!(node instanceof Element)) return null;
    const near = (selector) => node.closest(selector);
    let el;
    if ((el = near('.subRow'))) return { el, place: soundAt(indexIn(el, '.subRow')) };
    if ((el = near('.beatChannels > *'))) return { el, place: soundAt(indexIn(el, '*')) };
    if ((el = near('.beatLine'))) return { el, place: soundAt(indexIn(el, '.beatLine')) };
    for (let d = near('.device'); d; d = d.parentElement.closest('.device')) {
      const on = devices.get(d);
      if (on) return { el: d, place: on.place, before: on.fx };
    }
    if ((el = near('.device.add.subFx'))) return { el, place: state.selected && { holder: state.selected, key: String(state.selected.subSel) } };
    if ((el = near('#chain'))) return { el, place: { holder: here() } };
    if ((el = near('#chainMaster'))) return { el, place: { holder: state.masterTrack } };
    if ((el = near('#chainTrack, #dockDevices'))) return { el, place: state.selected && { holder: state.selected } };
    if ((el = near('#lanes .lane'))) {
      const canvas = el.querySelector('canvas[data-index]');
      return { el, place: { holder: canvas ? state.tracks[Number(canvas.dataset.index)] : state.masterTrack } };
    }
    if ((el = $('output').closest('.lane')) && el.contains(node)) return { el, place: { holder: state.masterTrack } };
    return null;
  }

  // ----------------------------------------------- the chain opening up under the drag
  // Everything is worked out from where things are laid out, never from where they have slid to,
  // so a gap opening under the pointer can't move the answer back and forth.
  let shifted = [];
  const closeUp = () => {
    for (const el of shifted) { el.classList.remove('fxSlide', 'fxGone'); el.style.transform = ''; }
    shifted = [];
  };
  const follows = (el, other) => !!(other.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  const scrollerOf = (el) => {
    let s = el.parentElement;
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowX)) s = s.parentElement;
    return s;
  };
  const samePlace = (a, b) => a.holder === b.holder && String(a.key) === String(b.key);
  const pinned = (el) => el.classList.contains('pinned');

  // What is on screen of the thing being dragged: a device, or a group's header and devices.
  const sources = (box) => (drag.gid ? [...box.children].filter((el) => el.dataset.group === drag.gid) : [drag.section])
    .filter((el) => el.parentElement === box);
  const gapOf = (box) => parseFloat(getComputedStyle(scrollerOf(box)).columnGap) || 3;
  // The width it leaves or needs.
  const room = (box) => {
    const all = drag.section.parentElement === box ? sources(box) : [drag.section];
    return all.reduce((w, el) => w + el.offsetWidth + gapOf(box), 0);
  };
  const takenFrom = (box, moving) => {
    const gone = moving ? sources(box).filter((el) => !pinned(el)) : [], gap = gone.length && gapOf(box);
    return (el) => gone.reduce((w, source) => w + (follows(el, source) ? source.offsetWidth + gap : 0), 0);
  };

  function slide(box, moving, anchor) {
    const back = takenFrom(box, moving), width = room(box), held = sources(box);
    for (const el of box.children) {
      if (pinned(el)) continue;
      const dx = (anchor && (el === anchor || follows(el, anchor)) ? width : 0) - back(el);
      el.classList.add('fxSlide');
      el.classList.toggle('fxGone', moving && held.includes(el));
      el.style.transform = dx ? `translateX(${dx}px)` : '';
      shifted.push(el);
    }
  }

  // The place in the chain on screen that the pointer is at, or null when it isn't over the chain.
  function inChain(event, moving) {
    const box = $('chain'), node = event.target;
    if (!(node instanceof Element) || node.closest('.subRow')) return null;
    const scroller = scrollerOf(box);
    if (!scroller?.contains(node) || getComputedStyle(box).display === 'none') return null;
    const frame = scroller.getBoundingClientRect(), zoom = frame.width / scroller.offsetWidth || 1;
    // Near an end of a long chain it scrolls on.
    const near = 50 * zoom;
    if (event.clientX < frame.left + near) scroller.scrollLeft -= 14;
    else if (event.clientX > frame.right - near) scroller.scrollLeft += 14;
    const x = (event.clientX - frame.left) / zoom + scroller.scrollLeft;
    const back = takenFrom(box, moving);
    const left = (el) => (el.offsetParent === scroller ? el.offsetLeft : el.offsetLeft - scroller.offsetLeft) - back(el);
    const kids = [...box.children];
    const subEnd = kids.find((el) => el.matches('.add.subFx'));
    const inSub = !!subEnd && x <= left(subEnd) + subEnd.offsetWidth;
    const end = inSub ? subEnd : kids.find((el) => el.matches('.device.add:not(.subFx)'));
    if (!end) return null; // (the chain map is open)
    const place = inSub ? { holder: state.selected, key: String(state.selected.subSel) } : { holder: here() };
    const wired = place.holder.wires && place.key === undefined;
    if (wired && moving && samePlace(place, drag.place)) return { blocked: true }; // the cables say the order
    const held = moving ? sources(box) : [];
    const here_ = kids.filter((el) => { const on = devices.get(el); return on && samePlace(on.place, place) && !pinned(el) && !held.includes(el); });
    // Groups don't go inside one another, so a group only goes between things.
    const inside = (el) => el.dataset.group && !devices.get(el).gid;
    const between = drag.gid ? here_.filter((el) => !inside(el)) : here_;
    const before = wired ? undefined : between.find((el) => x < left(el) + el.offsetWidth / 2);
    // In a group's box: in front of one of its devices, or on the further half of its last.
    let join = null;
    if (!drag.gid && !wired) {
      const prev = here_[(before ? here_.indexOf(before) : here_.length) - 1];
      const owner = before && inside(before) ? before : prev?.dataset.group && x <= left(prev) + prev.offsetWidth ? prev : null;
      join = owner && devices.get(owner).fx.group;
    }
    return { place, before: before && devices.get(before).fx, join, box, anchor: before || end };
  }

  const copying = (e) => e.ctrlKey || e.altKey || e.metaKey;
  const allowed = (type, place) => !(place.key !== undefined && ['map', 'bandsplit', 'duck'].includes(type));

  document.addEventListener('dragover', (event) => {
    if (!drag) return;
    const moving = !copying(event);
    const gap = inChain(event, moving), to = gap || under(event.target);
    if (!to?.place || !allowed(drag.fx.type, to.place)) { closeUp(); return mark(null); }
    event.preventDefault();
    event.dataTransfer.dropEffect = moving ? 'move' : 'copy';
    if (gap) {
      mark(null);
      shifted = [];
      slide(gap.box, moving, gap.anchor);
    } else {
      mark(to.el);
      // Somewhere else: the space it came from closes.
      const home = drag.section.parentElement;
      if (home) slide(home, moving, null);
    }
  });

  document.addEventListener('dragleave', (event) => { if (drag && !event.relatedTarget) { closeUp(); mark(null); } });

  document.addEventListener('drop', (event) => {
    const what = drag, to = what && (inChain(event, !copying(event)) || under(event.target));
    closeUp();
    mark(null);
    drag = null;
    if (!what) return;
    event.preventDefault();
    if (!to?.place) return;
    const place = to.place, copy = copying(event);
    const fx = what.fx;
    const moved = what.gid ? listOf(what.place).filter((f) => f.group?.id === what.gid) : [fx];
    const barred = moved.find((f) => !allowed(f.type, place));
    if (barred) return status(`${Engine.FX[barred.type].name} can't go on one sound's own chain.`);
    // (Moved along its own chain, places are counted as if it had been taken out.)
    const list = listOf(place).filter((f) => copy || !moved.includes(f));
    const at = to.before ? list.indexOf(to.before) : undefined;
    const options = { at: at < 0 ? undefined : at, copy, id: newId, macros: state.macros || [] };
    let done, regrouped = false;
    if (what.gid) {
      done = transferGroup(what.gid, what.place, place, options);
      if (done && copy) FxGroup.renew(done.all);
    } else {
      done = transfer(fx, what.place, place, options);
      const now = done ? done.fx : fx;
      regrouped = (!!done || !copy) && FxGroup.setGroup(now, to.join || null);
      if (!done && regrouped) done = { fx };
    }
    if (!done) return;
    const holders = new Set([place, what.place].map((p) => p.holder));
    if (what.place.holder.wires && what.place.key === undefined) tidyWires(what.place.holder);
    // Sounds' own chains are part of the instrument's audio, which has to be made again.
    for (const h of holders) if (h.midi && [place, what.place].some((p) => p.holder === h && p.key !== undefined)) renderMidi(h);
    chainChanged();
    lanes();
    const name = place.key === undefined ? place.holder.name : subLabel(place.holder, place.key);
    status(`${what.gid ? done.fx.group.name : Engine.FX[done.fx.type].name} ${copy ? 'copied' : 'moved'} to ${name}.${done.lostMods ? ' Its modulators don’t reach one sound’s own chain.' : ''}`);
  });

  document.addEventListener('dragend', () => { drag = null; closeUp(); mark(null); });

  return { transfer, transferGroup, clone, device };
})();

if (typeof module !== 'undefined') module.exports = FxDrag;
