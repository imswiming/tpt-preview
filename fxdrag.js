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

  if (typeof document === 'undefined') return { transfer, clone };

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
  };

  // `view` is the track, or the stand-in for one sound under it (see subsDevices).
  function device(section, title, view, fx) {
    const place = view.owner ? { holder: view.owner, key: view.key } : { holder: view };
    devices.set(section, { place, fx });
    title.draggable = true;
    title.title = 'Drag onto another track, the Master, a drum or another place in the chain. Ctrl or Alt drag copies it.';
    title.ondragstart = start({ place, fx });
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

  const copying = (e) => e.ctrlKey || e.altKey || e.metaKey;
  const allowed = (type, place) => !(place.key !== undefined && ['map', 'bandsplit', 'duck'].includes(type));

  document.addEventListener('dragover', (event) => {
    if (!drag) return;
    const to = under(event.target);
    if (!to?.place || !allowed(drag.fx.type, to.place)) return mark(null);
    event.preventDefault();
    event.dataTransfer.dropEffect = copying(event) ? 'copy' : 'move';
    mark(to.el);
  });

  document.addEventListener('drop', (event) => {
    const what = drag, to = what && under(event.target);
    mark(null);
    drag = null;
    if (!what) return;
    event.preventDefault();
    if (!to?.place) return;
    const place = to.place, copy = copying(event);
    const fx = what.fx;
    if (!allowed(fx.type, place)) return status(`${Engine.FX[fx.type].name} can't go on one sound's own chain.`);
    const at = to.before ? listOf(place).indexOf(to.before) : undefined;
    const done = transfer(fx, what.place, place, { at: at < 0 ? undefined : at, copy, id: newId, macros: state.macros || [] });
    if (!done) return;
    const holders = new Set([place, what.place].map((p) => p.holder));
    if (what.place.holder.wires && what.place.key === undefined) tidyWires(what.place.holder);
    // Sounds' own chains are part of the instrument's audio, which has to be made again.
    for (const h of holders) if (h.midi && [place, what.place].some((p) => p.holder === h && p.key !== undefined)) renderMidi(h);
    chainChanged();
    lanes();
    const name = place.key === undefined ? place.holder.name : subLabel(place.holder, place.key);
    status(`${Engine.FX[done.fx.type].name} ${copy ? 'copied' : 'moved'} to ${name}.${done.lostMods ? ' Its modulators don’t reach one sound’s own chain.' : ''}`);
  });

  document.addEventListener('dragend', () => { drag = null; mark(null); });

  return { transfer, clone, device };
})();

if (typeof module !== 'undefined') module.exports = FxDrag;
