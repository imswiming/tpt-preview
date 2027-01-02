// What a panel's modulator moves, as the song plays. Each modulator is one source (an envelope or a
// drawn LFO from modrack.js, or one of modulation.js's); each of its settings is given it in the way
// that setting can take it:
//   an effect's setting       as data the player reads (fx.driven), live and in the export
//   an instrument's setting   with the track's own modulators (ModRack.drive), as the notes are made
//   a track's volume          a level stage at the end of its chain
//   on / off, mute            switched over the song, worked out ahead like drawn blocks
'use strict';

const PanelMod = (() => {
  const items = () => (state.macros || []).filter((m) => m.panel && m.look === 'mod');
  const holderOf = (key) => (String(key) === 'master' ? state.masterTrack : state.tracks.find((t) => String(t.id) === String(key)));
  // Whose notes or hits start it.
  const sourceHolder = (m) => holderOf(m.src) || state.tracks.find((t) => t.midi) || state.masterTrack;

  function source(m) {
    if (!state.sr) return null;
    if (m.rack) return m.rack.on === false ? null : ModRack.source(sourceHolder(m), m.rack);
    return (m.mods || []).some((q) => q.on !== false) ? { type: 'item', mods: m.mods, x: m.x } : null;
  }
  const valueNow = (m) => {
    const src = source(m);
    return src ? DSP.sourceValue(src, position(), state.sr) : m.x;
  };

  const fxAt = (holder, seg) => holder.fx.find((f) => (seg.id !== undefined ? f.id === seg.id : f.mid === seg.mid));
  // The instrument's name for a setting, if it is one that can be modulated.
  function instKey(track, t) {
    if (!track.midi || t.node !== 'path') return null;
    const all = Midi.targets(track.instrument, soundOf(track)), has = (k) => all.some((x) => x.key === k);
    if (t.mkey) return t.mkey;
    const p = t.path;
    if (p[0] === 'fx' || p[0] === 'subs') return null;
    const ch = p.indexOf('channels'), layer = p.indexOf('layers');
    if (ch >= 0) {
      const key = `drum:${p[ch + 1]}:${layer > ch ? p[layer + 1] + 1 : 0}:${p[p.length - 1]}`;
      return has(key) ? key : null;
    }
    if (p[0] === 'patch') {
      const mod = p.find((s, i) => p[i - 1] === 'modules' && s && typeof s === 'object');
      return mod ? `knob:${mod.id}:${p[p.length - 1]}` : null;
    }
    const last = String(p[p.length - 1]);
    return has(last) ? last : null;
  }

  // How a setting can follow a modulator, or null if it only moves with the panel's control.
  function way(t) {
    const holder = holderOf(t.track);
    if (!holder || t.values || t.node === 'bpm') return null;
    if (t.node === 'gain') return { kind: 'volume', holder };
    if (t.node !== 'path') {
      const fx = holder.fx.find((f) => f.mid === t.node);
      return fx && Engine.modKeys(fx.type).includes(t.key) ? { kind: 'fx', holder, fx, key: t.key } : null;
    }
    const [a, b, c, d] = t.path;
    if (t.path.length === 1 && a === 'mute') return { kind: 'mute', holder };
    if (a === 'fx' && b && typeof b === 'object') {
      const fx = fxAt(holder, b);
      if (fx && fx.type === 'graph' && t.path[3] === 'bands' && ['freq', 'gain', 'q'].includes(t.path[5])) {
        const seg = t.path[4], band = typeof seg === 'object' ? fx.params.bands.find((x) => x.id === seg.id) : fx.params.bands[seg];
        return band ? { kind: 'band', holder, fx, band, key: t.path[5] } : null;
      }
      if (fx && t.path.length === 3 && c === 'on') return { kind: 'onoff', holder, fx };
      return fx && c === 'params' && t.path.length === 4 && Engine.modKeys(fx.type).includes(d) ? { kind: 'fx', holder, fx, key: d } : null;
    }
    const key = instKey(holder, t);
    return key ? { kind: 'inst', holder, key } : null;
  }

  // Every (modulator, setting, way) there is.
  const wired = () => items().flatMap((m) => m.targets.map((t) => ({ m, t, w: way(t) })).filter((x) => x.w));

  // A link that puts the setting at `from` when the modulator is at its bottom and `to` at its top.
  function link(key, src, range, base, from, to) {
    const at = (v) => DSP.along(range, Math.min(range.hi, Math.max(range.lo, v)));
    return { key, kind: 'link', ...range, base, min: Math.min(from, to), max: Math.max(from, to), parts: [{ src, offset: at(from) - at(base), depth: at(to) - at(from) }] };
  }
  const ends = (t) => (t.invert ? [t.max, t.min] : [t.min, t.max]);

  // Switched by a modulator: the stretches where `wanted` of its value holds.
  const blocksKept = new Map();
  function blocks(list, wanted) {
    const sr = state.sr, total = length(), step = 256;
    const key = JSON.stringify(list.map(({ m, t, src }) => [src, t.min, t.max, t.invert, m.id]), (k, v) => (ArrayBuffer.isView(v) ? `${v.length}:${v.reduce((a, b) => a + b, 0)}` : v)) + `|${total}|${sr}|${wanted}`;
    const name = list.map((x) => `${x.m.id}/${x.t.track}/${JSON.stringify(x.t.path)}`).join();
    if (blocksKept.get(name)?.key === key) return blocksKept.get(name).out;
    const out = [];
    let from = null;
    for (let at = 0; at < total + step; at += step) {
      const on = at < total && list.some(({ t, src }) => {
        const [lo, hi] = ends(t);
        return (lo + DSP.sourceValue(src, at, sr) * (hi - lo) >= 0.5) === wanted;
      });
      if (on && from === null) from = at;
      if (!on && from !== null) { out.push([from, at]); from = null; }
    }
    if (!out.length) out.push([total + sr, total + 2 * sr]); // (none at all, which is still a switching)
    blocksKept.set(name, { key, out });
    return out;
  }

  const withSource = (list) => list.map((x) => ({ ...x, src: source(x.m) })).filter((x) => x.src);

  // What an effect is handed, and whether it is switched (see ModRack.compile, which asks).
  function driven(fx) {
    const mine = withSource(wired().filter((x) => x.w.fx === fx));
    const gates = mine.filter((x) => x.w.kind === 'onoff');
    if (gates.length) fx.modGate = { val: 1, blocks: blocks(gates, true) };
    else delete fx.modGate;
    const out = [];
    for (const { t, w, src } of mine) {
      if (w.kind === 'band') {
        const [lo, hi] = w.key === 'freq' ? [20, 20000] : w.key === 'gain' ? [-48, 48] : [0.1, 30];
        w.band.id = w.band.id || newId();
        out.push({ ...link(w.key, src, { lo, hi, log: w.key !== 'gain' }, w.band[w.key], ...ends(t)), band: w.band.id });
      }
      if (w.kind !== 'fx') continue;
      const c = Engine.FX[fx.type].controls.find((x) => x[0] === w.key);
      if (!c) continue;
      const [, , lo, hi, , start] = c;
      out.push(link(w.key, src, { lo, hi, log: lo > 0 && hi / lo >= 50 }, fx.params[w.key] ?? start, ...ends(t)));
    }
    return out;
  }

  // What the instrument is handed, with the track's own modulators.
  function drive(track, targets) {
    const out = [];
    for (const { t, w, src } of withSource(wired().filter((x) => x.w.holder === track && x.w.kind === 'inst'))) {
      const found = targets.find((x) => x.key === w.key), knob = w.key.startsWith('knob:');
      if (!found && !knob) continue;
      const range = found ? { lo: found.lo, hi: found.hi, log: found.log } : { lo: Math.min(t.min, t.max), hi: Math.max(t.min, t.max), log: false };
      const now = macroFind(t), base = found ? found.base() : now ? now.obj[now.last] : t.min;
      // (An instrument times its modulators from each note.)
      out.push(link(w.key, src.trig ? { ...src, trig: [] } : src, range, base, ...ends(t)));
    }
    return out;
  }

  // Stages put after a track's own: its volume's modulators, and a mute that follows one.
  function stages(track) {
    const key = track === state.masterTrack ? 'master' : track.id;
    const mine = withSource(wired().filter((x) => x.w.holder === track && (x.w.kind === 'volume' || x.w.kind === 'mute')));
    const out = [];
    const volume = mine.filter((x) => x.w.kind === 'volume'), fader = Math.max(0.05, track.gain ?? 1);
    if (volume.length) {
      // (The fader is applied after the chain: this stage is what makes up the difference.)
      const range = { lo: 0, hi: 32, log: false };
      out.push({ id: `panelvol-${key}`, type: 'panelvol', on: true, params: { level: 1 },
        driven: volume.map(({ t, src }) => { const [a, b] = ends(t); return link('level', src, range, 1, a / fader, b / fader); }) });
    }
    const mutes = mine.filter((x) => x.w.kind === 'mute');
    if (mutes.length) out.push({ id: `panelmute-${key}`, type: 'onoff', on: true, params: {}, onAuto: { val: 0, blocks: blocks(mutes, true) } });
    return out;
  }

  // (A modulated switch has to be on for the switching to be heard.)
  function ready(t) {
    const w = way(t);
    if (w?.kind === 'onoff') w.fx.on = true;
    if (w?.kind === 'mute') w.holder.mute = false;
  }

  addEventListener('load', () => {
    const chain = chainOf, ofMacros = macroDriven;
    chainOf = (track) => [...chain(track), ...(state.sr ? stages(track) : [])];
    macroDriven = (fx) => [...ofMacros(fx), ...(state.sr ? driven(fx) : [])];
  });

  return { source, valueNow, way, drive, stages, ready };
})();
