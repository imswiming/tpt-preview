// Modulators: envelopes, LFOs, volume followers and MIDI notes' pitch and velocity, that belong to a
// track (or the master) and can be assigned to settings of its instrument and effects, each assignment with its own depth.
//
//   holder.modulators  [{ id, type: 'env' | 'lfo' | 'follow' | 'pitch' | 'vel', ...settings }]
//   holder.modLinks    [{ id, mod (a modulator's id), where: 'inst' | 'fx', fx (an effect's id), key, depth }]
//
// The page compiles them into plain data (see "modulators" in dsp.js): an effect gets `fx.driven`, an
// instrument gets the list returned by ModRack.drive(track). The player, the workers and the export
// all work from that, so they agree. A track with no assignments is given nothing at all.
//
// The same panel (ModRack.panel) sits in every device that has something to modulate; a tab's handle
// is dragged onto a knob, or the knob is right-clicked, or "Assign to" picks it from a list.
//
// Shares app.js's and tracks.js's state.
'use strict';

const ModRack = (() => {
  const MOST = 3; // of each type, on one track
  const TYPES = { env: { name: 'ENV', title: 'Envelope', colour: '#4cc2ff' }, lfo: { name: 'LFO', title: 'LFO', colour: '#7ee28a' }, follow: { name: 'FOL', title: 'Volume follower', colour: '#b08cff' },
    pitch: { name: 'NOTE', title: 'Note pitch', colour: '#ffcd28' }, vel: { name: 'VEL', title: 'Note velocity', colour: '#ff8fd0' } };
  const DEFAULTS = {
    env: () => ({ a: 5, h: 0, d: 400, s: 0.5, r: 300, ca: -0.35, cd: -0.6, cr: -0.6, trigger: 'auto', sens: 0.5, gate: 120 }),
    lfo: () => ({ shape: 0, points: null, rateHz: 2, beats: 1, beatsCustom: 1, phase: 0, retrig: 'off', sens: 0.5, fadeIn: 0, fadeOut: 0, runFor: 0, fadeBeats: 0 }),
    follow: () => ({ source: 'self', attack: 10, release: 150, gain: 0 }),
    pitch: () => ({ source: 'self', lowNote: 36, highNote: 84, glide: 0 }),
    vel: () => ({ source: 'self', glide: 0 }),
  };
  const fromNotes = (m) => m.type === 'pitch' || m.type === 'vel';
  // The shapes offered, as points [x, y, bend] that can then be dragged about.
  const SHAPES = {
    Triangle: [[0, 0, 0], [0.5, 1, 0]], 'Saw up': [[0, 0, 0], [0.9999, 1, 0]], 'Saw down': [[0, 1, 0], [0.9999, 0, 0]],
    Square: [[0, 1, 0], [0.4999, 1, 0], [0.5, 0, 0], [0.9999, 0, 0]], Ramp: [[0, 0, 0.6], [0.9999, 1, 0]], Pulse: [[0, 1, -0.6], [0.5, 0, 0]],
  };

  const list = (holder) => holder.modulators || [];
  const links = (holder) => holder.modLinks || [];
  const holders = () => [...state.tracks, state.masterTrack].filter(Boolean);
  const nameOf = (holder, m) => `${TYPES[m.type].name} ${list(holder).filter((x) => x.type === m.type).indexOf(m) + 1}`;
  const fresh = (all) => 1 + Math.max(0, ...all.map((x) => x.id || 0));

  // ------------------------------------------------------------------ targets
  // What of an effect can be moved: [key, label, lo, hi, step, start, unit] rows of its controls.
  // The graph equalizer's are its bands' frequency, gain and Q, each band known by an id of its own.
  const BAND_KEYS = [['freq', 'Freq', 20, 20000], ['gain', 'Gain', -48, 48], ['q', 'Q', 0.1, 30]];
  const bandTargets = (fx) => (fx.params.bands || []).flatMap((band, i) => BAND_KEYS.map(([k, name, lo, hi]) => {
    band.id = band.id || newId();
    return { key: `band:${band.id}:${k}`, label: `Band ${i + 1} ${name}`, lo, hi, step: 0, unit: '', log: k !== 'gain', base: () => band[k] };
  }));
  const fxTargets = (fx) => (fx.type === 'graph' ? bandTargets(fx) : Engine.modKeys(fx.type).map((key) => {
    const [, label, lo, hi, step, start, unit] = Engine.FX[fx.type].controls.find((c) => c[0] === key);
    return { key, label, lo, hi, step, unit, log: lo > 0 && hi / lo >= 50, base: () => fx.params[key] ?? start };
  }));
  const instTargets = (track) => (track && track.midi ? Midi.targets(track.instrument, soundOf(track)) : []).map((t) => ({ ...t, base: () => baseOf(track, t.key) }));
  // The setting's own value, where the instrument has one.
  function baseOf(track, key) {
    const sound = soundOf(track) || {};
    if (key === 'pitch') return 0;
    if (key === 'level') return 1;
    if (track.instrument === 'Morph') return sound.values?.[key] ?? Morph.DEFAULTS[key] ?? 0;
    const knob = track.instrument === 'Sampler' && Midi.samplerKnob(key);
    if (knob) return knob.get(sound) ?? knob.home;
    if (key.startsWith('drum:')) {
      const [, ch, i, k] = key.split(':'), channel = sound.channels?.[ch], part = Number(i) ? channel?.layers?.[i - 1] : channel;
      return part?.[k] ?? BeatSynth.PLAIN[k] ?? 0;
    }
    if (track.instrument === 'Drum synth') {
      const [kind, a, b] = key.split(':'), voice = sound.voice;
      const owner = kind === 'whole' ? voice : voice && voice.blocks.find((x) => x.uid === a);
      const k = kind === 'whole' ? a : b;
      if (owner && owner[k] !== undefined) return owner[k];
      return k === 'stretch' ? 1 : k === 'transientMs' ? 12 : 0;
    }
    if (track.instrument === 'Granular' && sound.values && sound.values[key] !== undefined) return sound.values[key];
    if (sound[key] !== undefined) return sound[key];
    const preset = Synth.PRESETS[track.instrument];
    if (preset && preset[key] !== undefined) return preset[key];
    return { position: 0, speed: 1, attack: 0.005, release: 0.05 }[key] ?? 0;
  }

  // ------------------------------------------------------------------ loops
  // A follower that moves an instrument changes what that track sounds like, and so what another
  // follower hears of it. A link that would close a circle (A follows B follows A, or a track
  // following itself) is left out. (A follower moving an effect can't loop: followers hear a
  // track before its effects.)
  const sourceOf = (holder, m) => (m.source === 'self' || m.source === undefined ? holder : state.tracks.find((t) => t.id === m.source));
  function wiring() {
    const after = new Map(), blocked = new Set();
    const reaches = (from, to, seen = new Set()) => from === to || (!seen.has(from) && !!seen.add(from) && (after.get(from) || []).some((n) => reaches(n, to, seen)));
    for (const holder of state.tracks) {
      for (const link of links(holder)) {
        const m = link.where === 'inst' && list(holder).find((x) => x.id === link.mod);
        const from = m && m.type === 'follow' && sourceOf(holder, m);
        if (!from) continue;
        if (reaches(from, holder)) { blocked.add(link); continue; }
        (after.get(holder) || after.set(holder, []).get(holder)).push(from);
      }
    }
    return { blocked, reaches };
  }

  // ----------------------------------------------------------------- compiling
  // Each compiled modulator is kept, and the same one handed out, until what it is made from
  // changes: the player, the workers and the recordings (tape.js) tell a change by that.
  const made = new Map(); // holder, modulator and trigger -> { key, audio, src }
  const hitsKept = new WeakMap(); // recording -> sensitivity -> its hits

  function hitsIn(audio, sens) {
    let kept = hitsKept.get(audio);
    if (!kept) hitsKept.set(audio, (kept = new Map()));
    if (!kept.has(sens)) kept.set(sens, DSP.detectOnsets(DSP.mono(audio), state.sr, { sensitivity: sens }));
    return kept.get(sens);
  }

  // [on, off, on, off...] in samples of the song, for a trigger of 'notes' or 'hits'.
  function triggers(holder, how, m) {
    const sr = state.sr;
    if (how === 'notes') {
      const beat = beatSamples(), start = grid().offset * sr;
      const spans = (holder.notes || []).map((n) => { const on = Math.max(0, Math.round(start + n.start * beat)); return [on, on + Math.round(n.length * beat)]; }).sort((a, b) => a[0] - b[0]);
      return Float64Array.from(spans.flat());
    }
    // The hits in the track's own sound (before its effects); for the master, the song's hit markers.
    const audio = holder.audio, shift = holder.offset || 0;
    const hits = audio ? hitsIn(audio, m.sens ?? 0.5) : state.onsets || [];
    const gate = Math.round(((m.gate ?? 120) / 1000) * sr);
    return Float64Array.from(hits.flatMap((o) => [o + shift, o + shift + gate]));
  }
  const triggerKind = (holder, m) => (m.type === 'env' ? (m.trigger === 'auto' || !m.trigger ? (holder.midi ? 'notes' : 'hits') : m.trigger)
    : m.type === 'lfo' && m.retrig && m.retrig !== 'off' ? m.retrig : null);

  // ---------------------------------------------------- modulators on modulators
  // A link with `where: 'mod'` puts a modulator on a setting of another one (`fx` is its id). These
  // are the settings read as the song goes, with ranges as the compiled data has them (`scale`).
  const MOD_KEYS = {
    lfo: [['rateHz', 'rate', 0.02, 5000, 2], ['beatsCustom', 'beats', 0.0625, 32, 1], ['phase', 'phase', 0, 360, 0]],
    env: [['a', 'attack', 0, 10000, 5, 0.001], ['h', 'hold', 0, 10000, 0, 0.001], ['d', 'decay', 1, 10000, 400, 0.001], ['s', 'sustain', 0, 1, 0.5], ['r', 'release', 1, 10000, 300, 0.001]],
    follow: [], pitch: [['glide', 'glide', 0, 500, 0], ['lowNote', 'low note', 0, 127, 36], ['highNote', 'high note', 0, 127, 84]], vel: [['glide', 'glide', 0, 500, 0]],
  };
  const modKeysOf = (m) => [...MOD_KEYS[m.type], ['amp', 'amount', 0, 4, 1]];
  // Whether `a` is moved, directly or through others, by `b`.
  const movedBy = (holder, a, b, seen = new Set()) => a === b || (!seen.has(a) && !!seen.add(a) &&
    links(holder).some((l) => l.where === 'mod' && l.fx === a && movedBy(holder, l.mod, b, seen)));
  function modsOnMod(holder, m, byNote, above) {
    const wanted = links(holder).filter((l) => l.where === 'mod' && l.fx === m.id && !above.has(l.mod));
    if (!wanted.length) return null;
    const targets = modKeysOf(m).map(([key, , lo, hi, start, scale = 1]) => ({ key, lo: lo * scale, hi: hi * scale, log: lo > 0 && hi / lo >= 50, base: () => (m[key] ?? start) * scale }));
    const made = compiled(holder, wanted, targets, new Set(), byNote, above);
    return made.length ? made : null;
  }

  function compileSource(holder, m, above = new Set()) {
    above = new Set([...above, m.id]);
    const bpm = grid().bpm, sr = state.sr;
    const how = triggerKind(holder, m);
    let audio = null, key, notes = null, own = false;
    if (fromNotes(m)) {
      const from = sourceOf(holder, m);
      // (As the instrument plays them, motion and all.)
      notes = !from || !from.midi ? [] : typeof MidiTools === 'undefined' ? from.notes : MidiTools.played(from);
      own = from === holder;
      key = JSON.stringify([m, own, sr, bpm, grid().offset, notes.map((n) => [n.start, n.pitch, n.fine, n.velocity])]);
    } else if (m.type === 'follow') {
      const from = sourceOf(holder, m);
      audio = from && from.audio;
      key = JSON.stringify([from && from.id, from && from.offset, length(), m.attack, m.release, m.gain, sr]);
    } else {
      if (how === 'hits') audio = holder.audio || state.onsets;
      key = JSON.stringify([m, how, sr, m.type === 'lfo' || DSP.curves.drawn(m.points) ? bpm : 0,
        how === 'notes' ? [(holder.notes || []).map((n) => [n.start, n.length]), bpm, grid().offset] : how === 'hits' ? [holder.offset] : 0]);
    }
    const mods = modsOnMod(holder, m, false, above);
    if (mods) key += textOf(mods);
    const name = `${holder.id ?? 'master'}/${m.id}`;
    const kept = made.get(name);
    if (kept && kept.key === key && kept.audio === audio) return kept.src;
    let src;
    if (notes) {
      const vel = m.type === 'vel';
      src = { type: 'note', of: m.type, own, lowNote: vel ? 0 : m.lowNote, highNote: vel ? 1 : m.highNote, glide: m.glide, steps: Float64Array.from(DSP.noteSteps(notes, sr, bpm, grid().offset, m.type)) };
    } else if (m.type === 'follow') {
      const from = sourceOf(holder, m);
      const levels = audio ? DSP.envelopeLevels(audio, sr, from.offset || 0, length(), { floorDb: -48 - m.gain, ceilDb: -6 - m.gain, attack: m.attack, release: m.release }) : new Float32Array(0);
      src = { type: 'follow', levels };
    } else if (m.type === 'env') {
      src = { type: 'env', a: m.a / 1000, h: m.h / 1000, d: m.d / 1000, s: m.s, r: m.r / 1000, ca: m.ca, cd: m.cd, cr: m.cr, trig: triggers(holder, how, m) };
      if (m.points) {
        src.points = m.points.map(([ms, v, c, l]) => (l ? [ms / 1000, v, c, l] : [ms / 1000, v, c]));
        if (DSP.curves.drawn(m.points)) src.bpm = bpm; // (an LFO or a fade on it may go by beats)
      }
    } else {
      src = {
        type: 'lfo', shape: m.shape, points: m.points && m.points.map((p) => p.slice()).sort((a, b) => a[0] - b[0]),
        rateHz: m.rateHz, beats: m.beats, beatsCustom: m.beatsCustom, bpm, phase: m.phase, trig: how ? triggers(holder, how, m) : null,
      };
      for (const k of ['fadeIn', 'fadeOut', 'runFor', 'fadeBeats']) if (m[k]) src[k] = m[k];
    }
    if (mods) src.mods = mods;
    if (m.amp !== undefined && m.amp !== 1) src.amp = m.amp;
    made.set(name, { key, audio, src });
    return src;
  }

  // The compiled assignments to one destination, one entry for each setting.
  // The lowest and highest a modulator goes (over half a minute), or null if it stays put.
  function spanOf(src) {
    let lo = Infinity, hi = -Infinity;
    for (let at = 0; at < state.sr * 30; at += 64) { const u = DSP.sourceValue(src, at, state.sr); if (u < lo) lo = u; if (u > hi) hi = u; }
    return hi - lo > 1e-6 ? [Number(lo.toPrecision(4)), Number(hi.toPrecision(4))] : null;
  }

  function compiled(holder, wanted, targets, blocked, byNote = false, above = new Set()) {
    const out = new Map();
    for (const link of wanted) {
      const m = list(holder).find((x) => x.id === link.mod), target = targets.find((t) => t.key === link.key);
      if (!m || m.on === false || !target || (!link.depth && !link.offset) || blocked.has(link)) continue;
      let entry = out.get(link.key);
      if (!entry) {
        const base = target.base();
        out.set(link.key, (entry = { key: link.key, kind: 'link', lo: target.lo, hi: target.hi, log: target.log, base, min: base, max: base, parts: [] }));
      }
      let src = compileSource(holder, m, above);
      if (DSP.autoLive(m.onAuto)) src = { ...src, gate: m.onAuto };
      // An instrument times its modulators from each note, so has no use for the list of them (and a
      // note moved would otherwise look like a change to every note).
      if (byNote && src.trig) src = { ...src, trig: [] };
      // (The granular instrument's own effects are not a note's, so they go by the written notes.)
      if (byNote && src.own && holder.instrument !== 'Granular') src = { ...src, steps: [] };
      if (link.auto) link.from = spanOf(compileSource(holder, m, above)) || link.from;
      entry.parts.push({ depth: link.depth, src, ...(link.offset ? { offset: link.offset } : null), ...(link.from ? { from: link.from } : null) });
      // How far it can reach, for what has to allow for the extremes (echo tails, hit shifts).
      const at = DSP.along(entry, Math.min(entry.hi, Math.max(entry.lo, entry.base)));
      const ends = entry.parts.map((p) => [p.offset || 0, (p.offset || 0) + p.depth]);
      const up = ends.reduce((v, e) => v + Math.max(0, ...e), 0), down = ends.reduce((v, e) => v + Math.min(0, ...e), 0);
      entry.min = DSP.back(entry, Math.max(0, at + down));
      entry.max = DSP.back(entry, Math.min(1, at + up));
    }
    // (Pitch and volume have depths of their own kind, not shares of a range.)
    return [...out.values()];
  }

  // The assignments to a track's instrument, or undefined.
  function drive(track, wired = null) {
    const curves = (track.instAuto || []).filter((a) => !a.off && a.points.length);
    const targets = instTargets(track);
    const panel = typeof PanelMod !== 'undefined' && state.sr ? PanelMod.drive(track, targets) : [];
    if (!curves.length && !panel.length && !links(track).some((l) => l.where === 'inst')) return undefined;
    const made = compiled(track, links(track).filter((l) => l.where === 'inst'), targets, (wired || wiring()).blocked, true);
    made.push(...panel);
    for (const a of curves) {
      // (A patch synth's knobs carry their own range.)
      const t = a.key.startsWith('knob:') ? { lo: a.min, hi: a.max, log: a.log, base: () => a.min } : targets.find((x) => x.key === a.key);
      if (!t) continue;
      let entry = made.find((x) => x.key === a.key);
      if (!entry) made.push((entry = { key: a.key, kind: 'link', lo: t.lo, hi: t.hi, log: t.log, base: t.base(), parts: [] }));
      entry.curve = a.points.map((p) => p.slice());
      Object.assign(entry, { per: a.per, bpm: a.bpm, layers: a.layers, span: a.lo === undefined && a.hi === undefined ? undefined : [a.lo ?? 0, a.hi ?? 1] });
      entry.min = t.lo;
      entry.max = t.hi;
    }
    return made.length ? made : undefined;
  }

  // Sets every effect's `driven` to what is assigned to it now.
  function compile() {
    if (!state.sr) return;
    let wired = null;
    for (const holder of holders()) {
      for (const fx of holder.fx || []) {
        const wanted = links(holder).filter((l) => l.where === 'fx' && l.fx === fx.id);
        let made = wanted.length && (fx.type === 'graph' || Engine.modKeys(fx.type).length) ? compiled(holder, wanted, fxTargets(fx), (wired = wired || wiring()).blocked) : [];
        // (A band's setting is named for the band; the equalizer is handed each with whose it is.)
        if (fx.type === 'graph') made = made.map((e) => { const [, id, key] = e.key.split(':'); return { ...e, band: id, key }; });
        if (typeof macroDriven === 'function') made.push(...macroDriven(fx));
        if (made.length) fx.driven = made;
        else if (fx.driven) delete fx.driven;
      }
    }
  }

  // ------------------------------------------- instrument tracks worked out again
  // A track's sound is worked out from its notes. What it was worked out with is noted, and when a
  // modulator it uses changes (or what a follower hears does) it is worked out again.
  const rendered = new WeakMap(); // track -> the drive it was worked out with, as text
  const serials = new WeakMap();
  let serial = 0;
  const serialOf = (v) => { if (!serials.has(v)) serials.set(v, ++serial); return serials.get(v); };
  const textOf = (d) => (d ? JSON.stringify(d, (k, v) => (ArrayBuffer.isView(v) ? `~${serialOf(v)}` : v)) : '');
  const note = (track, d) => rendered.set(track, textOf(d));
  function refresh() {
    if (!state.sr) return;
    // (A source before its follower: one pass for each track at most, as there are no circles.)
    for (let pass = 0; pass < state.tracks.length; pass++) {
      let again = false;
      for (const track of state.tracks) {
        if (!track.midi || track.waiting) continue;
        const now = textOf(drive(track));
        if (now === (rendered.get(track) || '')) continue;
        renderMidi(track);
        again = true;
      }
      if (!again) break;
    }
  }

  // ------------------------------------------------------------------ changing
  // After a change to a track's modulators or assignments. `final`: the drag or choice is over.
  function changed(holder, final = true) {
    compile();
    const inst = holder.midi && ((holder.instAuto || []).length || links(holder).some((l) => l.where === 'inst') || rendered.get(holder));
    if (inst && !final) instrumentMoved(holder);
    else if (inst) Instruments.moved(holder);
    if (final) refresh();
    audioChanged();
    if (final) { drawRoll(); draw(); }
  }

  function add(holder, type) {
    if (list(holder).filter((m) => m.type === type).length >= MOST) return null;
    const m = { id: fresh(list(holder)), type, ...DEFAULTS[type]() };
    // A follower listens to another track where there is one.
    if (type === 'follow') m.source = (state.tracks.find((t) => t !== holder) || {}).id ?? 'self';
    // Notes come from the track itself where it has them, else from the first MIDI track.
    if (fromNotes(m) && !holder.midi) m.source = (state.tracks.find((t) => t.midi) || {}).id ?? 'self';
    holder.modulators = [...list(holder), m];
    ui(holder).tab = m.id;
    return m;
  }
  function remove(holder, m) {
    holder.modulators = list(holder).filter((x) => x !== m);
    holder.modLinks = links(holder).filter((l) => l.mod !== m.id && !(l.where === 'mod' && l.fx === m.id));
    changed(holder);
    showChain();
  }

  // Assigns a modulator to a setting. `target`: { where, fx, key, lo, hi, log, base() }.
  function assign(holder, m, target) {
    const fx = target.where === 'inst' ? null : target.fx;
    if (fx) fx.id = fx.id || newId();
    if (target.where === 'mod' && movedBy(holder, m.id, fx.id)) {
      status(m.id === fx.id ? 'A modulator cannot move itself.' : `That would loop: ${nameOf(holder, fx)} already moves ${nameOf(holder, m)}.`);
      return;
    }
    const { key } = target;
    if (links(holder).some((l) => l.mod === m.id && l.where === target.where && l.key === key && (!fx || l.fx === fx.id))) {
      status(`${nameOf(holder, m)} is already on ${target.label}.`);
      return;
    }
    if (target.where === 'inst' && m.type === 'follow') {
      const from = sourceOf(holder, m);
      if (from && wiring().reaches(from, holder)) {
        status(from === holder ? 'A track cannot follow its own volume into its instrument: it would loop.' : `That would loop: ${from.name} already follows this track.`);
        return;
      }
    }
    let depth = 0.5;
    if (key === 'pitch') depth = 12;
    else if (key === 'level') depth = 1;
    else {
      const base = target.base(), at = DSP.along(target, Math.min(target.hi, Math.max(target.lo, base)));
      if (at > 0.6) depth = -0.5;
    }
    holder.modLinks = [...links(holder), { id: fresh(links(holder)), mod: m.id, where: target.where, ...(fx ? { fx: fx.id } : null), key, depth }];
    ui(holder).tab = m.id;
    changed(holder);
    showChain();
    status(`${nameOf(holder, m)} now moves ${target.label}.`);
  }
  function unassign(holder, link) {
    holder.modLinks = links(holder).filter((l) => l !== link);
    changed(holder);
    showChain();
  }

  // -------------------------------------------------------------------- the UI
  const uiOf = new WeakMap(); // holder -> { open: Set of device names, tab }
  const ui = (holder) => { if (!uiOf.has(holder)) uiOf.set(holder, { shown: new Set(), tab: null }); return uiOf.get(holder); };
  const pictures = new Set(); // { canvas, paint(live) }
  const rows = new Set(); // control rows that can take a modulator

  // A control that modulators can be assigned to. `target`: { holder, where, fx, key, label, lo, hi, log, base() }.
  function target(row, spec) {
    row.classList.add('modTarget');
    row.modt = spec;
    rows.add(row);
    const before = row.oncontextmenu;
    row.oncontextmenu = (event) => {
      event.preventDefault();
      menu(event, spec, before && (() => before.call(row, event)));
    };
    return row;
  }

  let box = null;
  function closeMenu() { if (box) { box.remove(); box = null; } }
  document.addEventListener('pointerdown', (e) => { if (box && !box.contains(e.target)) closeMenu(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  // The menu on right-clicking (or holding) a control. `older` opens the effect's own LFO menu.
  function menu(event, spec, older) {
    closeMenu();
    const { holder, key } = spec;
    const item = (text, run, colour) => { const b = make('button', { textContent: text, onclick: () => { closeMenu(); run(); } }); if (colour) b.style.color = colour; return b; };
    const items = list(holder).map((m) => item(`Modulate with ${nameOf(holder, m)}`, () => assign(holder, m, spec), TYPES[m.type].colour));
    for (const [type, info] of Object.entries(TYPES)) {
      if (list(holder).filter((m) => m.type === type).length < MOST) items.push(item(`New ${info.title.toLowerCase()} on this`, () => { const m = add(holder, type); if (m) { ui(holder).shown.add(`${spec.device}:${m.id}`); assign(holder, m, spec); } }));
    }
    for (const link of links(holder).filter((l) => l.where === spec.where && l.key === key && (spec.where === 'inst' || l.fx === spec.fx.id))) {
      const m = list(holder).find((x) => x.id === link.mod);
      if (m) items.push(item(`Remove ${nameOf(holder, m)}`, () => unassign(holder, link)));
    }
    if (older && spec.fx && Engine.FX[spec.fx.type]?.stream) items.push(item('Resonator bank on this', () => addMod(spec.fx, effectInfo(spec.fx), key, 'resbank', chainChanged)));
    if (older && spec.fx && Engine.FX[spec.fx.type]?.stream) items.push(item('Physics simulation on this', () => addMod(spec.fx, effectInfo(spec.fx), key, 'physics', chainChanged)));
    if (older && spec.fx && Engine.FX[spec.fx.type]?.stream) items.push(item('Step sequencer on this', () => addMod(spec.fx, effectInfo(spec.fx), key, 'seq', chainChanged)));
    if (older && spec.fx && Engine.FX[spec.fx.type]?.stream) items.push(item('Transient modulator on this (ducking style)', () => addMod(spec.fx, effectInfo(spec.fx), key, 'hits', chainChanged)));
    if (older && spec.fx && Engine.FX[spec.fx.type]?.stream) items.push(item('Pitch modulator on this (notes or heard pitch)', () => addMod(spec.fx, effectInfo(spec.fx), key, 'pitch', chainChanged)));
    if (older) items.push(item('This effect’s own LFO or follower (from and to)…', older));
    box = make('div', { className: 'modMenu' }, ...items);
    Object.assign(box.style, { left: `${Math.min(event.clientX, innerWidth - 270)}px`, top: `${Math.min(event.clientY, innerHeight - 30 * items.length - 12)}px` });
    document.body.append(box);
    box.querySelector('button')?.focus();
  }

  // Dragging a modulator's handle onto a control.
  function dragFrom(handle, holder, m) {
    handle.onpointerdown = (down) => {
      down.preventDefault();
      down.stopPropagation();
      const ghost = make('div', { className: 'modGhost', textContent: `✥ ${nameOf(holder, m)}` });
      ghost.style.borderColor = TYPES[m.type].colour;
      document.body.append(ghost);
      let over = null, pointer = null;
      // A device is often taller than the dock: held near its top or bottom, it scrolls along.
      const scroller = setInterval(() => {
        const body = pointer && handle.closest('.device')?.querySelector(':scope > .body');
        if (!body) return;
        const b = body.getBoundingClientRect(), near = 28;
        if (pointer.clientX < b.left || pointer.clientX > b.right) return;
        const step = pointer.clientY < b.top + near ? -14 : pointer.clientY > b.bottom - near ? 14 : 0;
        if (step) { body.scrollTop += step; move(pointer); }
      }, 40);
      const at = (e) => {
        const row = document.elementFromPoint(e.clientX, e.clientY)?.closest('.modTarget');
        return row && row.modt && row.modt.holder === holder ? row : null;
      };
      const move = (e) => {
        pointer = e;
        ghost.style.left = `${e.clientX + 10}px`;
        ghost.style.top = `${e.clientY + 6}px`;
        const row = at(e);
        if (row !== over) { over?.classList.remove('modOver'); row?.classList.add('modOver'); over = row; }
      };
      const end = (e) => {
        clearInterval(scroller);
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', end);
        removeEventListener('pointercancel', end);
        ghost.remove();
        over?.classList.remove('modOver');
        const row = e.type === 'pointerup' && at(e);
        if (row) assign(holder, m, row.modt);
      };
      move(down);
      addEventListener('pointermove', move);
      addEventListener('pointerup', end);
      addEventListener('pointercancel', end);
    };
  }

  // A canvas drawn at the screen's resolution.
  function surface(className, title) {
    const canvas = make('canvas', { className, title });
    const picture = { canvas, paint: () => {} };
    pictures.add(picture);
    return picture;
  }

  // A knob of a modulator that another modulator can be put on, as on any setting.
  let drawing = ''; // the device whose panel is being built
  function movable(holder, m, key, el) {
    const k = modKeysOf(m).find((x) => x[0] === key);
    if (!k) return el;
    const [, name, lo, hi, start] = k;
    return target(el, { holder, where: 'mod', fx: m, key, device: drawing, label: `${nameOf(holder, m)} ${name}`, lo, hi, log: lo > 0 && hi / lo >= 50, base: () => m[key] ?? start });
  }
  // (`log`: the travel goes by ratio, so the low end of a wide range stays fine to set.)
  function knob(holder, m, key, label, min, max, step, show, log = false) {
    const at = (v) => (log ? Math.log(Math.max(min, v) / min) / Math.log(max / min) : v), of = (x) => (log ? Number((min * (max / min) ** x).toPrecision(3)) : Number(x));
    const input = make('input', { type: 'range', min: log ? 0 : min, max: log ? 1 : max, step: log ? 0.001 : step, value: at(m[key] ?? 0) });
    const usual = DEFAULTS[m.type]?.()[key];
    input.knobDefault = usual === undefined ? usual : at(usual);
    const out = make('output', { textContent: show(m[key] ?? 0) });
    input.oninput = () => { m[key] = of(input.value); out.textContent = show(m[key]); changed(holder, false); };
    input.onchange = () => changed(holder, true);
    const el = make('label', { className: 'modKnob' }, out, input, make('span', { textContent: label }));
    movable(holder, m, key, el);
    return { el, set() { input.value = at(m[key]); out.textContent = show(m[key]); } };
  }
  const time = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
  const pick = (holder, m, key, entries, after) => {
    const select = make('select');
    for (const [v, text] of entries) select.add(new Option(text, v));
    select.value = m[key];
    select.onchange = () => { m[key] = isNaN(Number(select.value)) ? select.value : Number(select.value); changed(holder); after?.(); };
    return select;
  };

  // ------------------------------------------------------------ the envelope
  function envelopeEditor(holder, m) {
    const knobs = [
      knob(holder, m, 'a', 'ATTACK', 0, 10000, 1, time), knob(holder, m, 'h', 'HOLD', 0, 10000, 1, time), knob(holder, m, 'd', 'DECAY', 1, 10000, 1, time),
      knob(holder, m, 's', 'SUSTAIN', 0, 1, 0.001, (v) => `${(v * 100).toFixed(1)}%`), knob(holder, m, 'r', 'RELEASE', 1, 10000, 1, time),
    ];
    // The attack, hold, decay and sustain as points, until something is drawn over them.
    const derived = () => [[0, 0, m.ca], [m.a, 1, m.h ? 0 : m.cd], ...(m.h ? [[m.a + m.h, 1, m.cd]] : []), [m.a + m.h + m.d, m.s, 0]];
    const own = () => { if (!m.points) m.points = derived(); };
    const curve = PitchUI.editor({
      target: PitchUI.LEVEL, title: 'ENVELOPE', compact: true, longest: 20000, bpm: () => grid().bpm, key: `${holder.id ?? 'master'}:${m.id}:env`,
      get: () => m.points || derived(), set: (points) => { m.points = points; changed(holder, false); }, done: () => changed(holder),
      reset: () => { delete m.points; },
      tail: { ms: () => m.r, set: (v) => { m.r = v; knobs[4].set(); changed(holder, false); }, bend: () => m.cr, setBend: (c) => { m.cr = c; changed(holder, false); } },
    });
    for (const k of knobs) k.el.addEventListener('input', () => curve.repaint());
    // The drawn curve as an LFO, which repeats in Hz or in time with the BPM. Its links are kept.
    const toLfo = () => {
      own();
      const length = Math.max(1, m.points[m.points.length - 1][0] + m.r), seconds = length / 1000;
      const beats = (seconds * grid().bpm) / 60;
      const nearest = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16].reduce((best, b) => (Math.abs(Math.log(b / beats)) < Math.abs(Math.log(best / beats)) ? b : best), 1);
      const points = [...m.points.map(([ms, v, c, l], i) => [Math.min(0.9999, ms / length), v, i === m.points.length - 1 ? m.cr : c, ...(l ? [l] : [])]), [0.9999, 0, 0]];
      const made = { ...DEFAULTS.lfo(), type: 'lfo', id: m.id, on: m.on, shape: 0, points, beats: nearest, beatsCustom: nearest, rateHz: Math.round(100 / seconds) / 100 };
      holder.modulators[holder.modulators.indexOf(m)] = made;
      changed(holder);
      showChain();
    };
    const hits = triggerKind(holder, m) === 'hits';
    const row = make('div', { className: 'modOptions' },
      m.panel ? '' : make('button', { textContent: 'Make it an LFO', title: 'Repeat this curve over and over, at a rate in Hz or in time with the BPM', onclick: toLfo }),
      make('button', { textContent: 'Back to ADSR', title: 'Forget the drawn curve; the knobs shape it again', onclick: () => { delete m.points; changed(holder); showChain(); } }),
      make('label', { title: 'What starts the envelope for effects. An instrument is always started by its notes.' }, 'Effects start at ',
        pick(holder, m, 'trigger', [['auto', holder.midi ? 'each note (automatic)' : 'each hit (automatic)'], ['notes', 'each note'], ['hits', 'each hit in the sound']], showChain)),
      ...(hits ? [make('label', { title: 'How easily a hit is found' }, 'Sensitivity ', number(holder, m, 'sens', 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`)),
        make('label', { title: 'How long each hit holds the envelope open' }, 'Held ', number(holder, m, 'gate', 1, 2000, 1, time))] : []));
    return [curve, make('div', { className: 'modKnobs' }, ...knobs.map((k) => k.el)), row];
  }
  function number(holder, m, key, min, max, step, show) {
    const input = make('input', { type: 'range', min, max, step, value: m[key] ?? 0 });
    input.knobDefault = DEFAULTS[m.type]?.()[key];
    const out = make('output', { textContent: show(m[key] ?? 0) });
    input.oninput = () => { m[key] = Number(input.value); out.textContent = show(m[key]); };
    input.onchange = () => changed(holder);
    return make('span', { className: 'modNumber' }, input, out);
  }

  // ----------------------------------------------------------------- the LFO
  function lfoEditor(holder, m) {
    // How long one cycle lasts, in ms: what its points are drawn over.
    const cycle = () => {
      const beats = m.beats < 0 ? m.beatsCustom || 1 : m.beats;
      return beats ? (beats * 60000) / grid().bpm : 1000 / Math.max(0.001, m.rateHz);
    };
    // A preset as points, until something is drawn over it.
    const derived = () => (SHAPES[DSP.MOD_SHAPES[m.shape]] || Array.from({ length: 8 }, (_, i) => [i / 8, 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 8), 0]));
    const sorted = () => (m.points || derived()).slice().sort((p, q) => p[0] - q[0]);
    const own = () => { if (!m.points) m.points = derived().map((p) => p.slice()); };
    const timed = (scale) => ([x, v, c, l]) => (l ? [x * scale, v, c || 0, l] : [x * scale, v, c || 0]);
    const curve = PitchUI.editor({
      target: PitchUI.LEVEL, title: 'LFO CYCLE', compact: true, wrap: true, end: cycle, bpm: () => grid().bpm, key: `${holder.id ?? 'master'}:${m.id}:lfo`,
      get: () => sorted().map(timed(cycle())),
      set: (points) => { const per = cycle(); m.points = points.map(([ms, v, c, l]) => { const x = Math.max(0, Math.min(0.9999, ms / per)); return l ? [x, v, c, l] : [x, v, c]; }); changed(holder, false); preset.value = 'drawn'; },
      done: () => changed(holder), reset: () => { m.points = null; preset.value = m.shape; },
      // (A shape not yet drawn on is shown as it sounds.)
      height: (ms) => (m.points ? undefined : DSP.lfoHeight({ shape: m.shape }, Math.min(0.99999, ms / cycle()), 0)),
      mark: () => {
        if (!state.sr) return null;
        const at = position(), src = DSP.moved(compileSource(holder, m), at, state.sr), c = DSP.lfoCycles(src, at, state.sr);
        return (c - Math.floor(c)) * cycle();
      },
    });
    pictures.add({ canvas: curve.canvas, paint: curve.repaint }); // (to show where it is as the song plays)

    const preset = make('select');
    for (const [v, text] of [...DSP.MOD_SHAPES.map((n, i) => [i, n]), ...Object.keys(SHAPES).filter((n) => !DSP.MOD_SHAPES.includes(n)).map((n) => [n, n]), ['drawn', 'Drawn']]) preset.add(new Option(text, v));
    preset.value = m.points ? 'drawn' : m.shape;
    preset.onchange = () => {
      if (preset.value === 'drawn') own();
      else if (isNaN(Number(preset.value))) m.points = SHAPES[preset.value].map((p) => p.slice());
      else { m.shape = Number(preset.value); m.points = null; }
      changed(holder);
      curve.refresh();
    };
    const knobs = [
      ...(m.beats ? [] : [knob(holder, m, 'rateHz', 'RATE', 0.02, 5000, 0.01, (v) => `${v} Hz`, true)]),
      ...(m.beats < 0 ? [knob(holder, m, 'beatsCustom', 'BEATS', 0.0625, 32, 0.0625, (v) => `${v}`)] : []),
      knob(holder, m, 'phase', 'PHASE', 0, 360, 1, (v) => `${v}°`),
    ];
    // Fades: from the note or hit when it retriggers (out once that is let go), else from the start.
    const beats = !!m.fadeBeats, long = (v) => `${v} ${beats ? 'b' : 'ms'}`, most = beats ? 64 : 20000, by = beats ? 0.25 : 10;
    knobs.push(knob(holder, m, 'fadeIn', 'FADE IN', 0, most, by, long), knob(holder, m, 'fadeOut', 'FADE OUT', 0, most, by, long),
      knob(holder, m, 'runFor', 'RUNS FOR', 0, beats ? 256 : 120000, beats ? 1 : 100, (v) => (v ? long(v) : 'no end')));
    for (const k of knobs) k.el.addEventListener('input', () => curve.refresh());
    return [curve, make('div', { className: 'modKnobs' }, ...knobs.map((k) => k.el)),
      make('div', { className: 'modOptions' }, make('label', {}, 'Shape ', preset), make('label', {}, 'Speed ', pick(holder, m, 'beats', BEAT_LENGTHS, showChain)),
        make('label', { title: 'Start the cycle again at each note or hit, rather than running with the song' }, 'Retrigger ',
          pick(holder, m, 'retrig', [['off', 'off'], ['notes', 'at each note'], ['hits', 'at each hit']], showChain)),
        make('button', { textContent: m.fadeBeats ? 'Fades in beats' : 'Fades in ms', title: 'Time the fades in milliseconds or in beats', onclick: () => { Object.assign(m, { fadeBeats: m.fadeBeats ? 0 : 1, fadeIn: 0, fadeOut: 0, runFor: 0 }); changed(holder); showChain(); } }))];
  }

  // ------------------------------------------------------------ the follower
  // What a follower or a note modulator says: a few seconds round now, and the level now.
  function history(holder, m, title) {
    const view = surface('modGraph', title);
    const { canvas } = view;
    view.paint = () => {
      if (!canvas.clientWidth) return;
      const { g, ratio } = fit(canvas);
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      const w = canvas.clientWidth, h = canvas.clientHeight, meter = 14;
      g.fillStyle = '#12151b';
      g.fillRect(0, 0, w, h);
      const src = compileSource(holder, m), at = position(), seconds = 4;
      g.fillStyle = `${TYPES[m.type].colour}73`;
      for (let x = 0; x < w - meter - 4; x++) {
        const t = at - (seconds / 2) * state.sr + (x / (w - meter - 4)) * seconds * state.sr;
        const v = t < 0 ? 0 : DSP.sourceValue(src, t, state.sr);
        g.fillRect(x, h - v * h, 1, v * h);
      }
      g.fillStyle = '#fff';
      g.fillRect((w - meter - 4) / 2, 0, 1, h);
      const now = DSP.sourceValue(src, at, state.sr);
      g.fillStyle = '#20242b';
      g.fillRect(w - meter, 0, meter, h);
      g.fillStyle = TYPES[m.type].colour;
      g.fillRect(w - meter, h - now * h, meter, now * h);
    };
    return view;
  }
  function followEditor(holder, m) {
    const view = history(holder, m, 'What the follower reads: the last few seconds, and the level now.');
    const { canvas } = view;
    const knobs = [
      knob(holder, m, 'attack', 'ATTACK', 0.5, 500, 0.5, time), knob(holder, m, 'release', 'RELEASE', 5, 3000, 5, time),
      knob(holder, m, 'gain', 'GAIN', -24, 36, 0.5, (v) => `${v} dB`),
    ];
    const from = pick(holder, m, 'source', [['self', 'This track'], ...state.tracks.filter((t) => t !== holder).map((t) => [t.id, t.name])], showChain);
    const loop = links(holder).some((l) => l.mod === m.id && wiring().blocked.has(l));
    return [view.canvas, make('div', { className: 'modKnobs' }, ...knobs.map((k) => k.el)),
      make('div', { className: 'modOptions' }, make('label', {}, 'Listens to ', from),
        make('small', { textContent: 'It reads that track’s own sound, before its effects and fader, so muting or turning it down changes nothing.' }),
        ...(loop ? [make('small', { className: 'modWarn', textContent: 'An assignment to the instrument is switched off: it would loop.' })] : []))];
  }

  // ------------------------------------------------------- note pitch, velocity
  function noteEditor(holder, m) {
    const pitch = m.type === 'pitch';
    const view = history(holder, m, pitch ? 'Where the written notes put the pitch between the low and high note.' : 'How hard the written notes are struck.');
    const noteName = (v) => `${Harmony.NAMES[v % 12]}${Math.floor(v / 12) - 1}`;
    const knobs = [
      ...(pitch ? [knob(holder, m, 'lowNote', 'LOW NOTE', 0, 127, 1, noteName), knob(holder, m, 'highNote', 'HIGH NOTE', 0, 127, 1, noteName)] : []),
      knob(holder, m, 'glide', 'GLIDE', 0, 1000, 1, time),
    ];
    const midi = state.tracks.filter((t) => t.midi && t !== holder);
    const from = pick(holder, m, 'source', [...(holder.midi || !midi.length ? [['self', 'This track']] : []), ...midi.map((t) => [t.id, t.name])], showChain);
    const none = !(sourceOf(holder, m) || {}).midi;
    return [view.canvas, make('div', { className: 'modKnobs' }, ...knobs.map((k) => k.el)),
      make('div', { className: 'modOptions' }, make('label', {}, 'Notes of ', from),
        make('small', { textContent: `${pitch ? 'At the low note or under it adds nothing; at the high note or over, the whole depth.' : 'It adds the depth times the note’s velocity (set it with Velocity above the note grid).'} This track’s instrument takes each note’s own, without the glide; effects and other tracks go by the written notes, not keys played live.` }),
        ...(none ? [make('small', { className: 'modWarn', textContent: 'There are no notes to take: choose a MIDI track.' })] : []))];
  }

  // --------------------------------------------------------------- the panel
  const describe = (holder, link) => {
    if (link.where === 'mod') {
      const on = list(holder).find((x) => x.id === link.fx);
      const k = on && modKeysOf(on).find((x) => x[0] === link.key);
      // (In the units its knob shows.)
      const target = k && { key: k[0], lo: k[2], hi: k[3], log: k[2] > 0 && k[3] / k[2] >= 50, base: () => on[k[0]] ?? k[4] };
      return { label: on ? `${nameOf(holder, on)}: ${k ? k[1] : link.key}` : 'a removed modulator', target };
    }
    if (link.where === 'inst') {
      const t = instTargets(holder).find((x) => x.key === link.key);
      return { label: t ? t.label : `${link.key} (not on this instrument)`, target: t };
    }
    const fx = (holder.fx || []).find((f) => f.id === link.fx);
    const t = fx && fxTargets(fx).find((x) => x.key === link.key);
    return { label: fx ? `${Engine.FX[fx.type].name}: ${t ? t.label : link.key}` : 'a removed effect', target: t };
  };

  // How one assignment moves its setting: the same controls as a patch cable's. The range is kept
  // as a distance from where the knob is (`offset`, then `depth` more), so it goes along with it.
  function rangeFor(holder, m, link, target) {
    const pitch = link.key === 'pitch', scale = pitch ? 96 : 1;
    const c = pitch ? { min: -48, max: 48, log: false, text: (v) => `${Number(v.toFixed(1))} st` }
      : target ? { min: target.lo, max: target.hi, log: !!target.log, text: (v) => `${Number(v.toPrecision(4))}${target.unit || ''}` }
        : { min: 0, max: 1, log: false, text: (v) => String(v) };
    const clip = (t) => Math.max(0, Math.min(1, t));
    const base = pitch ? 0.5 : target ? clip(DSP.along(target, target.base())) : 0;
    const a = base + (link.offset || 0) / scale, b = a + link.depth / scale;
    const range = { lo: clip(Math.min(a, b)), hi: clip(Math.max(a, b)), inv: link.depth < 0, ...(link.from ? { from: link.from } : {}), ...(link.auto ? { auto: true } : {}) };
    let turned = range.inv;
    const keep = () => {
      if (target || pitch) {
        link.offset = ((range.inv ? range.hi : range.lo) - base) * scale;
        link.depth = (range.inv ? range.lo - range.hi : range.hi - range.lo) * scale;
      } else if (turned !== range.inv) link.depth = -link.depth;
      turned = range.inv;
      if (range.from) link.from = range.from; else delete link.from;
      if (range.auto) link.auto = true; else delete link.auto;
      changed(holder, false);
    };
    const measured = () => { const span = spanOf(compileSource(holder, m)); if (!span) status('That signal does not move, so it has no range to measure.'); return span; };
    return RangeUI.controls({ c, range, keep, measured, knob: !!target || pitch });
  }
  function rangeAssign(holder, m, link, target, label) {
    return make('div', { className: 'modAssign ranged rangeRow' }, make('span', { textContent: label }), ...rangeFor(holder, m, link, target),
      make('button', { textContent: '✕', title: `Remove from ${label}`, onclick: () => unassign(holder, link) }));
  }

  // The assignments of one modulator, each with its depth.
  function assignments(holder, m) {
    const mine = links(holder).filter((l) => l.mod === m.id);
    const blocked = wiring().blocked;
    return make('div', { className: 'modAssigns' }, ...mine.map((link) => {
      const { label, target } = describe(holder, link);
      const pitch = link.key === 'pitch';
      if (target && link.key !== 'level') return rangeAssign(holder, m, link, target, label + (blocked.has(link) ? ' (off: would loop)' : ''));
      const input = make('input', { type: 'range', min: pitch ? -48 : -1, max: pitch ? 48 : 1, step: pitch ? 0.5 : 0.01, value: link.depth });
      input.knobDefault = { pitch: 12, level: 1 }[link.key] ?? 0.5; // (as a new assignment has it)
      const show = (v) => (pitch ? `${v > 0 ? '+' : ''}${v} st` : `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`);
      const out = make('output', { textContent: show(link.depth) });
      input.oninput = () => { link.depth = Number(input.value); out.textContent = show(link.depth); changed(holder, false); };
      input.onchange = () => changed(holder, true);
      // (Loudness has no travel of its own: its depth, and the signal's window.)
      const extra = link.key === 'level' ? make('div', { className: 'rangeRow' }, ...rangeFor(holder, m, link, null)) : '';
      return make('div', { className: 'modAssign' }, make('span', { textContent: label + (blocked.has(link) ? ' (off: would loop)' : '') }), input, out,
        extra, make('button', { textContent: '✕', title: `Remove from ${label}`, onclick: () => unassign(holder, link) }));
    }));
  }

  // The panel for a device. `device` names it (for folding); `targets` are what of this device can
  // be modulated, offered as a list and, for those in `chips`, as places to drop a handle on.
  // A device's modulators: a column inside its box, to the right of its settings. It holds those at
  // work on this device (and any picked to look at), one card each; folded it is a narrow tab.
  function panel(holder, device, targets, chips = []) {
    drawing = device;
    const state_ = ui(holder);
    for (const t of targets) Object.assign(t, { holder, device });
    const mine = links(holder).filter((l) => targets.some((t) => t.key === l.key && t.where === l.where && (t.where === 'inst' || t.fx.id === l.fx)));
    const all = list(holder), used = all.filter((m) => mine.some((l) => l.mod === m.id));
    // (Kept on the effect, or the track for its instrument, so it is saved and copied with it.)
    const keeper = device === 'instrument' ? holder : targets[0]?.fx || holder, key = device === 'instrument' ? 'instModsOpen' : 'modsOpen';
    const open = keeper[key] ?? used.length > 0;
    const head = make('button', { className: 'modHead', textContent: open ? `▾ Modulators${used.length ? ` (${used.length})` : ''}` : `▸ Mods ${used.length || '+'}`,
      title: 'Envelopes, LFOs, volume followers, note pitch and velocity for this track, to move the settings here', onclick: () => { keeper[key] = !open; showChain(); } });
    const root = make('div', { className: `modRack${open ? '' : ' shut'}` }, head);
    if (!open) return root;
    const named = (m) => `${device}:${m.id}`;
    const shown = all.filter((m) => used.includes(m) || state_.shown.has(named(m)));
    const handleOf = (m) => {
      const handle = make('span', { className: 'modHandle', textContent: '✥', title: 'Drag onto a knob to assign' });
      dragFrom(handle, holder, m);
      return handle;
    };
    const tabOf = (m, extra, click) => {
      const count = links(holder).filter((l) => l.mod === m.id).length, handle = handleOf(m);
      const tab = make('div', { className: 'modTab on', role: 'button', tabIndex: 0 }, handle, nameOf(holder, m), count ? make('b', { textContent: count }) : '', extra);
      tab.style.setProperty('--mod', TYPES[m.type].colour);
      tab.onclick = (e) => { if (e.target !== handle) click(); };
      tab.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); click(); } };
      return tab;
    };
    const adds = make('div', { className: 'modTabs' });
    for (const m of all.filter((x) => !shown.includes(x))) {
      const tab = tabOf(m, '', () => { state_.shown.add(named(m)); showChain(); });
      tab.classList.remove('on');
      tab.title = 'On this track: show it here';
      adds.append(tab);
    }
    for (const type of Object.keys(TYPES)) {
      if (all.filter((m) => m.type === type).length >= MOST) continue;
      adds.append(make('button', { className: 'modAdd', textContent: `＋${TYPES[type].name}`, title: `Add ${TYPES[type].title.toLowerCase()}`, onclick: () => {
        const made = add(holder, type);
        if (made) state_.shown.add(named(made));
        keeper[key] = true;
        changed(holder);
        showChain();
      } }));
    }
    // (Beside the cards: what can be added, and the settings that have no knob to drop one on.)
    const side = make('div', { className: 'modSide' }, head, adds);
    root.append(side);
    if (chips.length) {
      side.append(make('div', { className: 'modChips' }, ...chips.map((t) => {
        Object.assign(t, { holder, device });
        return target(make('label', { className: 'modChip', textContent: t.label, title: 'Drop a modulator here, or right-click' }), t);
      })));
    }
    if (!shown.length) side.append(make('small', { textContent: 'Add a modulator, then drag its ✥ handle onto a knob (or right-click the knob).' }));
    for (const m of shown) {
      const card = make('div', { className: `modCard${m.folded ? ' folded' : ''}` }, tabOf(m, make('i', { textContent: m.folded ? '▸' : '▾' }), () => { m.folded = !m.folded; showChain(); }));
      root.append(card);
      if (m.folded) continue;
      const editor = m.type === 'env' ? envelopeEditor(holder, m) : m.type === 'lfo' ? lfoEditor(holder, m) : fromNotes(m) ? noteEditor(holder, m) : followEditor(holder, m);
      const to = make('select', { title: 'Assign this modulator to a setting here' });
      to.add(new Option('Assign to…', ''));
      targets.forEach((t, i) => to.add(new Option(t.label, i)));
      to.onchange = () => { if (to.value !== '') assign(holder, m, targets[Number(to.value)]); };
      const on = make('input', { type: 'checkbox', checked: m.on !== false, onchange() { m.on = this.checked; changed(holder); } });
      m.amp = m.amp ?? 1;
      const amount = knob(holder, m, 'amp', 'AMOUNT', 0, 4, 0.01, (v) => `×${v}`);
      amount.el.querySelector('input').knobDefault = 1;
      const [view, ...rest] = editor;
      const onLabel = make('label', {}, on, 'On');
      if (typeof OnOff !== 'undefined') OnOff.mod(onLabel, holder, m);
      card.append(make('div', { className: 'modView' }, view), make('div', { className: 'modSet' }, ...rest, make('div', { className: 'modKnobs' }, amount.el), make('div', { className: 'modOptions' }, onLabel, to,
        make('button', { textContent: 'Remove', title: `Remove ${nameOf(holder, m)} and its assignments`, onclick: () => remove(holder, m) })), assignments(holder, m)));
    }
    requestAnimationFrame(() => pictures.forEach((p) => p.canvas.isConnected && p.paint()));
    return root;
  }

  // The targets of an effect device and of an instrument device.
  const ofEffect = (fx) => fxTargets(fx).map((t) => ({ ...t, where: 'fx', fx }));
  const ofInstrument = (track) => instTargets(track).map((t) => ({ ...t, where: 'inst' }));

  // ------------------------------------------------- the rings on the knobs
  function ring(row) {
    const spec = row.modt, input = row.querySelector('input[type=range], input[type=number]'), dial = row.querySelector('.knob');
    const mine = links(spec.holder).filter((l) => l.where === spec.where && l.key === spec.key && (spec.where === 'inst' || l.fx === spec.fx.id));
    row.classList.toggle('modded', mine.length > 0);
    if (mine.length) row.style.setProperty('--mod', TYPES[(list(spec.holder).find((m) => m.id === mine[0].mod) || { type: 'env' }).type].colour);
    const svg = dial && dial.querySelector('svg');
    if (!svg || !input || !input.knobAngle) return;
    let range = svg.querySelector('.linkRange'), dot = svg.querySelector('.linkNow');
    if (!mine.length) { range?.remove(); dot?.remove(); return; }
    if (!range) {
      range = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      range.setAttribute('class', 'linkRange');
      dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('class', 'linkNow');
      dot.setAttribute('r', 2.2);
      svg.append(range, dot);
    }
    const polar = (deg, r) => [14 + r * Math.sin((deg * Math.PI) / 180), 14 - r * Math.cos((deg * Math.PI) / 180)];
    // (On the knob the ring covers the depth from where the knob is.)
    const from = input.knobAngle(Number(input.value));
    const at = DSP.along(spec, (spec.fromInput || Number)(Number(input.value)));
    const angle = (add) => input.knobAngle((spec.toInput || Number)(DSP.back(spec, Math.max(0, Math.min(1, at + add)))));
    const depth = mine.reduce((v, l) => v + l.depth, 0), offset = mine.reduce((v, l) => v + (l.offset || 0), 0);
    const to = angle(offset + depth), start = offset ? angle(offset) : from;
    const [a, b] = [Math.min(start, to), Math.max(start, to)], p = polar(a, 14), q = polar(b, 14);
    range.setAttribute('d', b - a < 0.5 ? '' : `M ${p[0]} ${p[1]} A 14 14 0 ${b - a > 180 ? 1 : 0} 1 ${q[0]} ${q[1]}`);
    const m = list(spec.holder).find((x) => x.id === mine[0].mod);
    const u = m ? DSP.sourceValue(compileSource(spec.holder, m), position(), state.sr) : 0;
    const now = polar(angle(offset + depth * DSP.windowed(mine[0].from, u)), 14);
    dot.setAttribute('cx', now[0]);
    dot.setAttribute('cy', now[1]);
  }

  setInterval(() => {
    try {
      if (!state.sr) return;
      for (const row of rows) { if (row.isConnected) ring(row); else rows.delete(row); }
      for (const p of pictures) {
        if (!p.canvas.isConnected) { if (p.shown) pictures.delete(p); continue; }
        p.shown = true;
        if (source && !p.canvas.onpointermove) p.paint();
      }
    } catch (e) { /* a picture must not stop anything */ }
  }, 80);

  // For panels: a modulator of their own, compiled as a track's are, and its editor.
  const source = (holder, m) => compileSource(holder, m);
  const editor = (holder, m) => (m.type === 'env' ? envelopeEditor(holder, m) : lfoEditor(holder, m));
  const fresh_ = (type) => ({ type, ...DEFAULTS[type]() });

  return { compile, drive, note, refresh, changed, panel, target, ofEffect, ofInstrument, add, assign, unassign, remove, nameOf, wiring, source, editor, make: fresh_, MOST };
})();
