// LFOs and envelope followers. Right-click a setting of an effect (Gain, Clipper, Trash, Flanger,
// Delay, Reverb, Sub leveler: the ones that can be worked a block at a time) to attach one. Each
// effect then has a fold-out "Modulation" list under its sliders: the range the setting travels
// between, whether that is turned upside down, and the shape and speed of the LFO or what the
// follower listens to (this track, or any other) and how fast it reacts. The modulators belong to
// the effect (fx.mods) and travel with it.
'use strict';

const ENV_DEFAULTS = { source: 'self', floorDb: -48, ceilDb: -6, attack: 10, release: 120 };
const HIT_DEFAULTS = { source: 'self', shift: 0, attack: 1, hold: 20, release: 120 };
const PITCH_DEFAULTS = { source: 'self', shift: 0, glide: 0, lowNote: 36, highNote: 84 };
const VEL_DEFAULTS = { source: 'self', shift: 0, glide: 0, lowNote: 0, highNote: 1 };
const BANK_DEFAULTS = { source: 'self', node: 0, attack: 3, release: 120, amount: 4, bands: [150, 500, 1600, 5000].map((freq) => ({ type: 'bell', freq, gain: 0, q: 8, slope: 12, on: true })) };
const PHYS_DEFAULTS = { sim: 0, deep: 0, rate: 1, force: 0.5, stiff: 0.5, damp: 0.2, pos: 0.7, strike: 0.3, extra: 0.5, touch: 0, mute: 0, count: 5, every: 1.5, drive: 1, out: 0, restart: 0, source: 'self' };
const KIND_DEFAULTS = { physics: PHYS_DEFAULTS, resbank: BANK_DEFAULTS, env: ENV_DEFAULTS, hits: HIT_DEFAULTS, pitch: PITCH_DEFAULTS, vel: VEL_DEFAULTS, lfo: { shape: 0, rateHz: 1, beats: 0, phase: 0, fadeIn: 0, fadeOut: 0, runFor: 0, fadeBeats: 0 },
  seq: { steps: 8, values: [0, 0.58, 0.25, 0.83, 0, 1, 0.42, 0.58, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], trig: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], beats: 0.25, rateHz: 8, phase: 0, glide: 0 } };
const KIND_NAMES = { env: 'Envelope follower', hits: 'Transient', pitch: 'Pitch', vel: 'Velocity', lfo: 'LFO', seq: 'Step sequencer', resbank: 'Resonator bank', physics: 'Physics simulation' };

// The pitch over time of what a modulator listens to: the notes of an instrument, else what is heard
// in the recording.
const heardPitches = new WeakMap(); // recording -> its steps
function pitchesOf(from) {
  if (!from) return [];
  if (from.midi && from.instrument !== 'Drum kit' && !sliced(from)) {
    const { bpm, offset } = grid(), beat = (60 / bpm) * state.sr, at = new Map();
    for (const n of MidiTools.played(from)) {
      const start = Math.round(offset * state.sr + n.start * beat); // of notes together, the highest
      at.set(start, Math.max(at.get(start) ?? 0, n.pitch + (n.fine || 0)));
    }
    return [...at].sort((a, b) => a[0] - b[0]).flat();
  }
  const audio = from.audio && from.audio[0];
  if (!audio) return [];
  if (!heardPitches.has(audio)) heardPitches.set(audio, DSP.pitchSteps(audio, state.sr));
  return heardPitches.get(audio).map((v, i) => (i % 2 ? v : v + (from.offset || 0)));
}
// Speeds as note lengths: triplets and dotted ones too, and "Fraction of a beat" for anything in between.
const BEAT_LENGTHS = [[0, 'Free (Hz)'], [-1, 'Any fraction of a beat…'], [0.125, '1/32'], [0.1667, '1/16 triplet'], [0.25, '1/16'], [0.375, '1/16 dotted'], [0.3333, '1/8 triplet'], [0.5, '1/8'], [0.75, '1/8 dotted'],
  [0.6667, '1/4 triplet'], [1, '1/4'], [1.5, '1/4 dotted'], [1.3333, '1/2 triplet'], [2, '1/2'], [3, '1/2 dotted'], [4, '1 bar'], [6, '1.5 bars'], [8, '2 bars'], [16, '4 bars'], [32, '8 bars']];

// The step sequencers on a track's effects, as things a transient modulator can take triggers from.
function stepSources(holder) {
  return (holder?.fx || []).flatMap((fx) => (fx.mods || []).filter((m) => m.kind === 'seq').map((m) => ({ id: `seq:${fx.id}:${m.key}`, name: `Step sequencer on ${m.label}`, m })));
}

// The lowest and highest a modulator's signal goes over the song (or its first half minute), or
// null if it stays put: what "Auto" stretches onto the setting's range.
function modSpan(m) {
  const end = Math.min(state.sr * 30, Math.max(state.sr * 8, length()));
  let lo = Infinity, hi = -Infinity;
  for (let at = 0; at < end; at += 64) { const u = DSP.modSignal(m, at, state.sr); if (u < lo) lo = u; if (u > hi) hi = u; }
  return hi - lo > 1e-6 ? [Number(lo.toPrecision(4)), Number(hi.toPrecision(4))] : null;
}

// The loudness of the track each follower listens to, made ahead of the render (and again when the
// track changes), so the player and the export read the same thing.
// The track a follower hears. The master chain has no recording of its own, so there "self" is the
// first track that has one.
function listened(holder, m) {
  if (m.source && m.source !== 'self') return state.tracks.find((t) => t.id === m.source);
  return holder === state.masterTrack ? state.tracks.find((t) => t.audio) : holder;
}

// A simulation run over the song ahead of time, as a follower's levels are: one value for each
// ENV_BLOCK samples, its signal's -1..1 taken as 0..1. The track it listens to pushes it, and each
// hit in it strikes it.
function physLevels(audio, offset, total, m, starts = []) {
  const blocks = Math.ceil(total / DSP.ENV_BLOCK), out = new Float32Array(blocks), dt = DSP.ENV_BLOCK / state.sr;
  let sim = PhysSim.create(1), held = 0, next = 0;
  for (let b = 0; b < blocks; b++) {
    let peak = 0;
    if (audio) for (let i = b * DSP.ENV_BLOCK - offset, end = i + DSP.ENV_BLOCK; i < end; i++) if (i >= 0 && i < audio[0].length) peak = Math.max(peak, Math.abs(audio[0][i]));
    const hit = peak > 0.15 && peak > held * 2 ? Math.min(1, peak) : 0;
    held = Math.max(peak, held * Math.exp(-dt / 0.08));
    // (Set to restart on notes: a fresh simulation as each one starts.)
    if (next < starts.length && starts[next] < (b + 1) * DSP.ENV_BLOCK) {
      while (next < starts.length && starts[next] < (b + 1) * DSP.ENV_BLOCK) next++;
      sim = PhysSim.create(1);
    }
    sim.step(m, dt, peak, hit);
    out[b] = (sim.out[m.out || 0] + 1) / 2;
  }
  return out;
}

function feedMods() {
  feedPatches();
  const holders = [...state.tracks, state.masterTrack].filter(Boolean), total = length(), bpm = typeof grid === 'function' ? grid().bpm : 120;
  const eqBands = (holder) => [...(holder.fx || []).filter((f) => f.type === 'graph').flatMap((f) => f.params.bands || []),
    ...(holder === state.masterTrack && typeof masterEq !== 'undefined' ? masterEq.bands : [])];
  // Spectral Blocks' bands have their own modulators too.
  const blockBands = (holder) => (holder.fx || []).filter((f) => f.type === 'blockfx').flatMap((f) => f.params.slots || []);
  // (Those set to follow their signal have its window worked out once they have been fed.)
  // (Modulators on modulators are fed like any other; those on a macro listen as the master's do.)
  const deep = (list) => list.flatMap((o) => [o, ...deep((o.mods || []).filter((m) => m.mods && m.mods.length))]);
  const owners = (holder) => deep([...(holder.fx || []), ...eqBands(holder), ...blockBands(holder),
    ...(holder === state.masterTrack ? state.macros || [] : [])]);
  queueMicrotask(() => {
    for (const holder of holders) for (const fx of owners(holder)) for (const m of fx.mods || []) {
      const span = m.auto && modSpan(m);
      if (span) m.from = span;
    }
  });
  for (const holder of holders) {
    for (const fx of holder.fx || []) followNotes(fx);
    for (const fx of owners(holder)) {
      for (const m of fx.mods || []) {
        m.bpm = bpm;
        if (m.kind === 'hits') { // the hits of the track it listens to: its notes, for an instrument
          const from = !m.source || m.source === 'self' ? holder : state.tracks.find((t) => t.id === m.source);
          const sequenced = String(m.source).startsWith('seq:') ? stepSources(holder).find((x) => x.id === m.source) : null;
          if (sequenced) sequenced.m.bpm = bpm;
          const hits = sequenced ? DSP.seqHits(sequenced.m, total, state.sr) : !from ? [] : from === state.masterTrack ? songHits() : hitsOf(from);
          const key = hits.join();
          if (m.hitsKey !== key) { m.hits = hits.slice(); Object.defineProperty(m, 'hitsKey', { value: key, enumerable: false, writable: true, configurable: true }); }
          continue;
        }
        if (m.kind === 'pitch') {
          const from = !m.source || m.source === 'self' ? holder : state.tracks.find((t) => t.id === m.source);
          const steps = pitchesOf(from === state.masterTrack ? null : from), key = steps.join();
          if (m.stepsKey !== key) { m.steps = steps; Object.defineProperty(m, 'stepsKey', { value: key, enumerable: false, writable: true, configurable: true }); }
          continue;
        }
        if (m.kind === 'vel') { // how hard the notes of a MIDI track are struck
          const from = !m.source || m.source === 'self' ? holder : state.tracks.find((t) => t.id === m.source);
          const steps = from && from.midi ? DSP.noteSteps(MidiTools.played(from), state.sr, bpm, grid().offset, 'vel') : [], key = steps.join();
          if (m.stepsKey !== key) { m.steps = steps; Object.defineProperty(m, 'stepsKey', { value: key, enumerable: false, writable: true, configurable: true }); }
          continue;
        }
        if (m.kind === 'physics') {
          const from = listened(holder, m), audio = from && from.audio;
          // The notes of the track it is pushed by, else of its own.
          const played = m.restart ? (from && from.midi ? from : holder.midi ? holder : null) : null;
          const starts = played ? DSP.noteSteps(MidiTools.played(played), state.sr, bpm, grid().offset, 'vel').filter((_, i) => !(i % 2)) : [];
          const key = [from && from.id, from && from.offset, total, starts.join(' '), ...Object.keys(PHYS_DEFAULTS).map((k) => m[k])].join();
          if (m.fed && m.fed.audio === audio && m.fed.key === key && m.levels) continue;
          m.levels = physLevels(audio, (from && from.offset) || 0, total, m, starts);
          m.rev = (m.rev || 0) + 1;
          Object.defineProperty(m, 'fed', { value: { audio, key }, enumerable: false, writable: true, configurable: true });
          continue;
        }
        if (m.kind === 'resbank') {
          const from = listened(holder, m);
          const audio = from && from.audio, key = [from && from.id, from && from.offset, total, m.node, m.attack, m.release, m.amount, JSON.stringify(m.bands)].join();
          if (m.fed && m.fed.audio === audio && m.fed.key === key && m.levels) continue;
          m.levels = audio ? DSP.bankLevels(audio, state.sr, from.offset || 0, total, m) : new Float32Array(0);
          m.rev = (m.rev || 0) + 1;
          Object.defineProperty(m, 'fed', { value: { audio, key }, enumerable: false, writable: true, configurable: true });
          continue;
        }
        if (m.kind !== 'env') continue;
        const from = listened(holder, m);
        const audio = from && from.audio, key = [from && from.id, from && from.offset, total, m.floorDb, m.ceilDb, m.attack, m.release].join();
        const fed = m.fed;
        if (fed && fed.audio === audio && fed.key === key && m.levels) continue;
        m.levels = audio ? DSP.envelopeLevels(audio, state.sr, from.offset || 0, total, m) : new Float32Array(0);
        m.rev = (m.rev || 0) + 1; // so a render that used the old levels is not kept
        Object.defineProperty(m, 'fed', { value: { audio, key }, enumerable: false, writable: true, configurable: true });
      }
    }
  }
}

// The patch bay's "Other track" modules are given what they listen to: how loud that track is, where
// its hits are and what pitch it is at, all against the song's clock. Patches are replaced, not
// altered, so that what is playing notices.
const heardTracks = new WeakMap(); // recording -> { key, data }
function heardFrom(from) {
  const audio = from.audio && from.audio[0];
  if (!audio) return null;
  const sr = state.sr, block = 256, offset = from.offset || 0;
  const hitList = from.midi ? hitsOf(from) : null, steps = pitchesOf(from);
  const key = [offset, hitList && hitList.join(), from.midi ? steps.join() : ''].join('|');
  const had = heardTracks.get(audio);
  if (had && had.key === key) return had.data;
  const levels = new Float32Array(Math.max(0, Math.ceil((audio.length + offset) / block)));
  for (let b = 0; b < levels.length; b++) {
    let sum = 0, count = 0;
    for (const ch of from.audio) for (let i = Math.max(0, b * block - offset), end = Math.min(ch.length, (b + 1) * block - offset); i < end; i++) { sum += ch[i] * ch[i]; count++; }
    levels[b] = count ? Math.min(1, Math.max(0, (10 * Math.log10(sum / count + 1e-12) + 48) / 42)) : 0; // -48 to -6 dB
  }
  // An instrument's hits are its notes; a recording's are where it suddenly gets louder.
  let hits = hitList ? hitList.map((h) => h / sr) : [];
  if (!hitList) {
    let slow = 0, last = -1e9;
    for (let b = 0; b < levels.length; b++) {
      if (levels[b] > slow + 0.12 && b - last > (0.05 * sr) / block) { hits.push((b * block) / sr); last = b; }
      slow += (levels[b] - slow) * 0.2;
    }
  }
  const data = { step: block / sr, levels, hits: Float64Array.from(hits), steps: Float64Array.from(steps, (v, i) => (i % 2 ? v : v / sr)) };
  data.rev = (heardTracks.rev = (heardTracks.rev || 0) + 1);
  heardTracks.set(audio, { key, data });
  return data;
}
// The Note module's MIDI track: [on, off (seconds), pitch, velocity, ...] in order.
function notesFrom(from) {
  if (!from.midi) return null;
  const { bpm, offset } = grid(), beat = 60 / bpm;
  const notes = [...MidiTools.played(from)].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    .flatMap((n) => [offset + n.start * beat, offset + (n.start + n.length) * beat, n.pitch + (n.fine || 0) / 100, n.velocity ?? 1]);
  return { notes: Float64Array.from(notes), rev: notes.join() };
}
function feedPatches() {
  const fed = (patch, holder, synth) => {
    const listens = (m) => m.type === 'track' || m.type === 'note';
    if (!patch || !patch.modules || !patch.modules.some(listens)) return patch;
    let changed = false;
    const modules = patch.modules.map((m) => {
      if (!listens(m)) return m;
      const from = state.tracks.find((t) => t.id === Number(m.params.source));
      const data = from && !(synth && from === holder) ? (m.type === 'note' ? notesFrom(from) : heardFrom(from)) : null;
      if ((data ? data.rev : 0) === (m.params.data ? m.params.data.rev : 0)) return m;
      changed = true;
      return { ...m, params: { ...m.params, data, rev: data ? data.rev : 0 } };
    });
    return changed ? { ...patch, modules } : patch;
  };
  for (const holder of [...state.tracks, state.masterTrack].filter(Boolean)) {
    const visit = (node) => {
      if (!node || typeof node !== 'object' || ArrayBuffer.isView(node)) return;
      if (node.type === 'patch' && node.params && node.params.patch) {
        const next = fed(node.params.patch, holder, false);
        if (next !== node.params.patch) node.params = { ...node.params, patch: next };
        return;
      }
      Object.values(node).forEach(visit);
    };
    visit(holder.fx);
    if (holder.patch) {
      const next = fed(holder.patch, holder, true);
      if (next !== holder.patch) { holder.patch = next; if (typeof notesChanged === 'function') setTimeout(() => notesChanged(holder), 0); }
    }
  }
}

// A flanger that follows a MIDI track: its delay time is the period of the note sounding, so the
// feedback rings at that pitch. This is kept as a hidden modulator (kind 'notes') on the delay time,
// made again whenever the notes move, so the offline render and the live player both use it.
function followNotes(fx) {
  // (The resonators are tuned to every note sounding: `held`, rather than one delay time.)
  const tuned = fx.type === 'resonator' || fx.type === 'body';
  if (fx.type !== 'flanger' && !tuned) return;
  const mods = (fx.mods || []).filter((m) => m.kind !== 'notes');
  const from = fx.params.followTrack ? state.tracks.find((t) => t.id === Number(fx.params.followTrack) && t.midi) : null;
  if (!from) { if (mods.length !== (fx.mods || []).length) fx.mods = mods; return; }
  const beat = beatSamples(), start = grid().offset * state.sr;
  const marked = fx.params.followMarked === 1;
  const notes = from.notes.filter((n) => !marked || n.follow).map((n) => [Math.round(start + n.start * beat), Math.round(start + (n.start + n.length) * beat), n.pitch + (n.fine || 0)]).sort((a, b) => a[0] - b[0]);
  const octave = Number(fx.params.followOctave || 0), hold = fx.params.followHold !== 0;
  const key = JSON.stringify([notes, octave, hold, tuned]), have = (fx.mods || []).find((m) => m.kind === 'notes');
  if (have && have.key2 === key) return;
  fx.mods = [...mods, { ...(tuned ? { key: 'held', poly: true } : { key: 'delayMs', min: 0.1, max: 43 }), kind: 'notes', hidden: true, on: true, notes, octave, hold, key2: key, rev: (have ? have.rev || 0 : 0) + 1 }];
}

// What an effect's setting looks like: [label, min, max, step, unit].
const effectInfo = (fx) => (key) => { const [, label, min, max, step, , unit] = Engine.FX[fx.type].controls.find((c) => c[0] === key); return [label, min, max, step, unit]; };
// The settings of an equalizer band that can be moved.
const BAND_INFO = { freq: ['Frequency', 20, 20000, 1, ' Hz'], gain: ['Gain', -48, 48, 0.5, ' dB'], q: ['Q', 0.1, 30, 0.1, ''] };
const bandInfo = (key) => BAND_INFO[key];

// A modulator for one setting of `owner` (an effect or an equalizer band: anything with a mods list).
function addMod(owner, info, key, kind, refresh) {
  let [label, min, max, step] = info(key);
  if (kind === 'hits') {
    // It rests where the setting is now. A level in dB starts by ducking 12 dB at each hit.
    const now = (owner.params || owner)[key];
    if (typeof now === 'number') {
      if (label !== 'Threshold' && min < 0 && max <= 48 && now - 12 >= min) max = now - 12;
      min = now;
    }
  }
  owner.mods = (owner.mods || []).filter((m) => m.key !== key); // one for each setting
  owner.mods.push({ key, label, kind, on: true, min, max, step, invert: false, log: min > 0 && max / min >= 50, ...JSON.parse(JSON.stringify(KIND_DEFAULTS[kind])) });
  // A second bank on the same effect starts as a copy of the first.
  const bank = kind === 'resbank' && owner.mods.find((m) => m.kind === 'resbank' && m.key !== key);
  if (bank) owner.mods[owner.mods.length - 1].bands = JSON.parse(JSON.stringify(bank.bands));
  owner.modOpen = true;
  refresh();
}
function addModulator(track, fx, key, kind) { addMod(fx, effectInfo(fx), key, kind, chainChanged); }

let modMenuBox = null;
function closeModMenu() { if (modMenuBox) { modMenuBox.remove(); modMenuBox = null; } }
document.addEventListener('pointerdown', (e) => { if (modMenuBox && !modMenuBox.contains(e.target)) closeModMenu(); }, true);

// The menu on right-clicking a slider (of an effect) or a band's setting (of an equalizer).
function modMenu(event, track, fx, key) {
  if (!Engine.FX[fx.type].stream) return;
  modMenuFor(event, fx, effectInfo(fx), key, chainChanged);
}
function modMenuFor(event, owner, info, key, refresh) {
  event.preventDefault();
  closeModMenu();
  const have = (owner.mods || []).find((m) => m.key === key);
  const item = (text, run) => make('button', { textContent: text, onclick: () => { closeModMenu(); run(); } });
  modMenuBox = make('div', { className: 'modMenu' },
    item(have && have.kind === 'lfo' ? 'LFO on this (reset)' : 'Add an LFO to this', () => addMod(owner, info, key, 'lfo', refresh)),
    item(have && have.kind === 'resbank' ? 'Resonator bank on this (reset)' : 'Add a resonator bank to this', () => addMod(owner, info, key, 'resbank', refresh)),
    item(have && have.kind === 'physics' ? 'Physics simulation on this (reset)' : 'Add a physics simulation to this', () => addMod(owner, info, key, 'physics', refresh)),
    item(have && have.kind === 'seq' ? 'Step sequencer on this (reset)' : 'Add a step sequencer to this', () => addMod(owner, info, key, 'seq', refresh)),
    item(have && have.kind === 'env' ? 'Envelope follower on this (reset)' : 'Add an envelope follower to this', () => addMod(owner, info, key, 'env', refresh)),
    item(have && have.kind === 'hits' ? 'Transient modulator on this (reset)' : 'Add a transient modulator to this (ducking style)', () => addMod(owner, info, key, 'hits', refresh)),
    item(have && have.kind === 'pitch' ? 'Pitch modulator on this (reset)' : 'Add a pitch modulator to this', () => addMod(owner, info, key, 'pitch', refresh)),
    item(have && have.kind === 'vel' ? 'MIDI velocity on this (reset)' : 'Add MIDI velocity to this', () => addMod(owner, info, key, 'vel', refresh)),
    ...(have ? [item('Remove the modulation', () => { owner.mods = owner.mods.filter((m) => m !== have); refresh(); })] : []));
  Object.assign(modMenuBox.style, { left: `${event.clientX}px`, top: `${event.clientY}px` });
  document.body.append(modMenuBox);
}

// The fold-out list under an effect's sliders.
function modPanel(track, fx) {
  if (!Engine.FX[fx.type].stream) return null;
  return modList(fx, effectInfo(fx), track, chainChanged);
}
// The list for any owner of modulators: `info(key)` says what a setting is called and how far it goes;
// `refresh` draws the owner again after a change of structure.
// The settings of each kind of modulator that are read as the song goes (so can be modulated).
const MOVED_KEYS = { lfo: ['rateHz', 'beatsCustom', 'phase'], seq: ['rateHz', 'beatsCustom', 'glide'], hits: ['shift', 'attack', 'hold', 'release'],
  pitch: ['shift', 'lowNote', 'highNote', 'glide'], vel: ['shift', 'glide'] };
function modList(fx, info, track, refresh) {
  const mods = (fx.mods || []).filter((m) => !m.hidden);
  const head = make('button', { className: 'modHead', textContent: `${fx.modOpen ? '▾' : '▸'} Modulation${mods.length ? ` (${mods.length})` : ''}`,
    title: 'Right-click a setting to add an LFO or an envelope follower to it', onclick: () => { fx.modOpen = !fx.modOpen; refresh(); } });
  const panel = make('div', { className: 'modPanel' }, head);
  if (!fx.modOpen) return panel;
  if (!mods.length) panel.append(make('small', { textContent: 'Right-click a setting to add an LFO, or an envelope follower that follows how loud a track is.' }));
  const other = state.tracks.filter((t) => t !== track);
  for (const m of mods) {
    const [, lo, hi, step, unit] = info(m.key), own = {};
    const dial = (label, key, min, max, stepBy, show, title, log = false) => {
      // (`log`: the travel goes by ratio, so slow rates stay fine to set.)
      const at = (v) => (log ? Math.log(Math.max(min, v) / min) / Math.log(max / min) : v), of = (x) => (log ? Number((min * (max / min) ** x).toPrecision(3)) : Number(x));
      const input = make('input', { type: 'range', min: log ? 0 : min, max: log ? 1 : max, step: log ? 0.001 : stepBy, value: at(m[key] ?? min) });
      const out = make('output', { textContent: show(m[key] ?? min) });
      const usual = { amp: 1, ...KIND_DEFAULTS[m.kind || 'lfo'] }[key];
      input.knobDefault = usual === undefined ? usual : at(usual);
      input.oninput = () => { m[key] = of(input.value); out.textContent = show(m[key]); audioChanged(); };
      const box = make('label', { title }, label, input, out);
      // A setting read as the song goes can be modulated in its turn.
      if ((MOVED_KEYS[m.kind || 'lfo'] || []).includes(key) || key === 'amp') {
        own[key] = [`${m.label} ${label}`, Number(min), Number(max), Number(stepBy), ''];
        box.oncontextmenu = (e) => { e.stopPropagation(); modMenuFor(e, m, (k) => own[k], key, refresh); };
      }
      return box;
    };
    const pick = (key, entries, change) => {
      const list = make('select');
      for (const [v, text] of entries) list.add(new Option(text, v));
      list.value = m[key];
      list.onchange = () => { m[key] = isNaN(Number(list.value)) ? list.value : Number(list.value); if (change) change(); audioChanged(); };
      return list;
    };
    const on = make('input', { type: 'checkbox', checked: m.on !== false, onchange() { m.on = this.checked; audioChanged(); } });
    const hits = m.kind === 'hits', tuned = m.kind === 'pitch', struck = m.kind === 'vel';
    const preview = make('canvas', { className: 'modPreview', title: m.kind === 'lfo' ? 'The shape and the range it moves through; the dot is where it is now' : hits ? 'Grey: the track whose hits it follows. White marks: the hits. Yellow: what the setting does. Wheel to zoom.' : 'How loud the track is now, between Quiet and Loud' });
    if (tuned) preview.title = 'Grey: what it listens to. Yellow: the pitch, as it moves the setting. Wheel to zoom.';
    if (struck) preview.title = 'Grey: the track whose notes it takes. Yellow: their velocity, as it moves the setting. Wheel to zoom.';
    modPreviews.set(preview, { fx, m, track });
    if (hits || tuned || struck) {
      preview.style.cssText = 'height: 96px; width: 100%; grid-column: 1 / -1';
      preview.onwheel = (e) => { e.preventDefault(); e.stopPropagation(); m.viewMs = Math.max(20, Math.min(4000, (m.viewMs || 1000) * (e.deltaY < 0 ? 0.7 : 1.4))); drawModPreviews(); };
    }
    const row = make('div', { className: 'mod' },
      make('div', { className: 'modTitle' }, make('label', {}, on, `${m.label} · ${KIND_NAMES[m.kind]}`),
        make('button', { textContent: '✕', title: 'Remove', onclick: () => { fx.mods = fx.mods.filter((x) => x !== m); refresh(); } })),
      modRange(m, { lo, hi, step, unit }), preview);
    if (m.kind === 'seq') {
      preview.style.cssText = 'height: 110px; width: 100%; grid-column: 1 / -1; touch-action: none; cursor: crosshair';
      preview.title = 'Drag across the steps to draw them; the squares underneath are the triggers each step sends';
      stepDrawing(preview, m);
      row.append(make('button', { className: 'randomise', textContent: '🎲 Randomise', title: 'New values and triggers for the steps', style: 'grid-column: 1 / -1', onclick: () => {
        m.values = m.values.map(() => Math.round(Math.random() * 100) / 100);
        m.trig = m.trig.map(() => (Math.random() < 0.7 ? 1 : 0));
        audioChanged();
      } }));
      row.append(dial('Steps', 'steps', 1, 16, 1, (v) => `${v}`), make('label', {}, 'Speed ', pick('beats', BEAT_LENGTHS, () => { refresh(); })),
        ...(m.beats < 0 ? [dial('Beats', 'beatsCustom', 0.0625, 32, 0.0625, (v) => `${v} beat${v === 1 ? '' : 's'} a step`, 'Length of one step in beats at the project BPM')] : []),
        ...(m.beats ? [] : [dial('Rate', 'rateHz', 0.1, 200, 0.1, (v) => `${v} Hz`, 'Steps a second')]),
        dial('Glide', 'glide', 0, 500, 1, (v) => `${v} ms`, 'Slides from one step to the next; 0 jumps'));
    } else if (m.kind === 'resbank') {
      preview.style.display = 'none';
      // The same detector the modulator is worked out with, followed along behind the playback bar
      // (started a little way back whenever the bar jumps or a setting changes).
      let heard = null;
      const sensed = () => {
        const from = listened(track, m);
        if (!from || !from.audio) return null;
        const offset = from.offset || 0, size = DSP.ENV_BLOCK, back = Math.round((2 * state.sr) / size), now = Math.floor(position() / size);
        const made = [offset, m.attack, m.release, m.amount, JSON.stringify(m.bands)].join();
        if (!heard || heard.audio !== from.audio || heard.made !== made || now < heard.next - 1 || now > heard.next + back) {
          heard = { audio: from.audio, made, detector: DSP.bankDetector(state.sr, m), next: Math.max(0, now - back), levels: [] };
        }
        for (; heard.next <= now; heard.next++) heard.levels = heard.detector.run(from.audio, heard.next * size - offset).map((v) => Math.min(1, v * (m.amount ?? 4)));
        return heard.levels;
      };
      const editor = ResBankUI.editor({
        get: () => m.bands, most: 12, key: m, sensed,
        set: (next, removed) => {
          // (The node listened to keeps its place when one before it goes.)
          if (removed !== undefined && m.node) m.node = m.node === removed + 1 ? 0 : m.node > removed + 1 ? m.node - 1 : m.node;
          const grew = next.length !== m.bands.length;
          m.bands = next;
          audioChanged();
          if (grew) refresh();
        },
        sound: (w) => {
          const from = listened(track, m);
          return from && from.audio ? columnsOf(Frame.analyse(from.audio, state.sr, Math.max(0, position() - (from.offset || 0)), 4096), w) : null;
        },
      });
      editor.style.gridColumn = '1 / -1';
      row.append(editor,
        make('label', {}, 'Listens to ', pick('source', [['self', track === state.masterTrack ? 'The first track' : 'This track'], ...other.map((t) => [t.id, t.name])])),
        make('label', { title: 'Which resonator turns this setting' }, 'Sends ', pick('node', [[0, 'The loudest node'], ...m.bands.map((b, i) => [i + 1, `Node ${i + 1}`])])),
        dial('Attack', 'attack', 0.5, 500, 0.5, (v) => `${v} ms`, 'How fast it rises'), dial('Release', 'release', 5, 3000, 5, (v) => `${v} ms`, 'How slowly it falls back'),
        dial('Amount', 'amount', 0.5, 32, 0.5, (v) => `×${v}`, 'How much ringing it takes to reach the top'));
    } else if (m.kind === 'physics') {
      preview.style.display = 'none';
      const S = PhysSim.SIMS, canvas = make('canvas', { width: 320, height: 180, className: 'physView', title: 'Drag sideways to turn a 3D one' });
      const about = make('small', { textContent: S[m.sim].about });
      let sim = PhysSim.create(1), last = performance.now(), seen = false, turn = 0.5;
      // (Moves for as long as it is on screen.)
      const frame = () => {
        if (!canvas.isConnected && seen) return;
        seen = seen || canvas.isConnected;
        const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        sim.step(m.sim === 1 || m.sim === 2 ? { ...m, rate: Math.min(m.rate, 2) } : m, dt, 0, 0);
        PhysSim.draw(canvas.getContext('2d'), canvas.width, canvas.height, sim, turn);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      canvas.onpointerdown = (down) => {
        down.preventDefault();
        const from = turn;
        const move = (e) => { turn = from + (e.clientX - down.clientX) / 80; };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      };
      const stage = make('div', {}, canvas, about);
      stage.style.gridColumn = '1 / -1';
      const chosen = pick('sim', S.map((s, i) => [i, s.name]));
      chosen.addEventListener('change', () => refresh()); // (its outputs have other names)
      row.append(stage,
        make('label', {}, 'Simulation ', chosen),
        make('label', {}, 'Space ', pick('deep', [[0, '2D'], [1, '3D']])),
        make('label', {}, 'Sends ', pick('out', S[m.sim].outs.map((o, i) => [i, o]))),
        make('label', { title: 'Restart: the simulation starts afresh at every note of the track it is pushed by (or of this one)' }, 'On a new note ', pick('restart', [[0, 'Carry on'], [1, 'Restart']])),
        make('label', { title: 'What pushes and strikes it' }, 'Pushed by ', pick('source', [['self', track === state.masterTrack ? 'The first track' : 'This track'], ...other.map((t) => [t.id, t.name])])),
        dial('Rate', 'rate', 0.05, 20, 0.05, (v) => `×${v}`, 'How fast it moves'), dial('Force', 'force', 0, 1, 0.01, (v) => v, 'Wind, gravity or pull'),
        dial('Stiffness', 'stiff', 0, 1, 0.01, (v) => v, ''), dial('Damping', 'damp', 0, 1, 0.01, (v) => v, '0 loses no energy at all; 1 stops it dead'),
        dial('Sensor', 'pos', 0, 1, 0.01, (v) => v, 'Where it is listened to'), dial('Strike', 'strike', 0, 1, 0.01, (v) => v, 'Where it is struck'),
        dial('Extra', 'extra', 0, 1, 0.01, (v) => v, ''), dial('Touch', 'touch', 0, 1, 0.01, (v) => v, 'String: a finger resting there leaves overtones'),
        dial('Mute', 'mute', 0, 1, 0.01, (v) => v, 'String: a palm on it'), dial('Count', 'count', 1, 8, 1, (v) => v, 'Bodies or particles'),
        dial('Strike every', 'every', 0, 8, 0.05, (v) => (Number(v) ? `${v} s` : 'on hits only'), ''), dial('Push amount', 'drive', 0, 4, 0.05, (v) => `×${v}`, 'How hard the track pushes it'));
    } else if (m.kind === 'lfo') {
      row.append(make('label', {}, 'Shape ', pick('shape', DSP.MOD_SHAPES.map((n, i) => [i, n]))),
        make('label', {}, 'Speed ', pick('beats', BEAT_LENGTHS, () => { refresh(); })),
        ...(m.beats < 0 ? [dial('Beats', 'beatsCustom', 0.0625, 32, 0.0625, (v) => `${v} beat${v === 1 ? '' : 's'} a cycle`, 'Length of one cycle in beats at the project BPM: any fraction')] : []),
        ...(m.beats ? [] : [dial('Rate', 'rateHz', 0.02, 5000, 0.01, (v) => `${v} Hz`, 'Cycles a second', true)]),
        dial('Phase', 'phase', 0, 360, 1, (v) => `${v}°`, 'Where in its cycle it starts'));
      const beats = !!m.fadeBeats, long = (v) => `${v} ${beats ? 'beats' : 'ms'}`, most = beats ? 64 : 20000, by = beats ? 0.25 : 10;
      row.append(dial('Fade in', 'fadeIn', 0, most, by, long, 'Its swing grows from nothing, from the start of the song'),
        dial('Runs for', 'runFor', 0, beats ? 256 : 120000, beats ? 1 : 100, (v) => (v ? long(v) : 'no end'), 'How long after the start of the song it stops; 0 never does'),
        dial('Fade out', 'fadeOut', 0, most, by, long, 'Its swing dies away into the end set by “Runs for” (without one there is nothing to fade into)'),
        make('label', {}, 'Fades in ', pick('fadeBeats', [[0, 'ms'], [1, 'beats']], () => { m.fadeIn = m.fadeOut = m.runFor = 0; refresh(); })));
    } else if (tuned) {
      const note = (v) => `${Harmony.NAMES[v % 12]}${Math.floor(v / 12) - 1}`;
      row.append(make('label', { title: 'An instrument gives its notes; a recording is listened to for its pitch' }, 'Pitch of ', pick('source', [['self', 'This track'], ...other.map((t) => [t.id, t.name])])),
        dial('Shift', 'shift', -200, 200, 0.5, (v) => `${v} ms`, 'Moves the changes earlier (negative) or later than where the pitch is found'),
        dial('Low note', 'lowNote', 0, 127, 1, note, 'This pitch and under give the first setting'),
        dial('High note', 'highNote', 0, 127, 1, note, 'This pitch and over give the second'),
        dial('Glide', 'glide', 0, 500, 1, (v) => `${v} ms`, 'Slides from one pitch to the next; 0 jumps'));
    } else if (struck) {
      row.append(make('label', { title: 'A MIDI track: each note’s velocity is held until the next note' }, 'Velocity of ', pick('source', [['self', 'This track'], ...other.filter((t) => t.midi).map((t) => [t.id, t.name])])),
        dial('Shift', 'shift', -200, 200, 0.5, (v) => `${v} ms`, 'Moves the changes earlier (negative) or later than the notes'),
        dial('Glide', 'glide', 0, 500, 1, (v) => `${v} ms`, 'Slides from one velocity to the next; 0 jumps'));
    } else if (hits) {
      row.append(make('label', {}, 'Hits of ', pick('source', [['self', 'This track'], ...other.map((t) => [t.id, t.name]), ...stepSources(track).map((x) => [x.id, x.name])])),
        dial('Shift', 'shift', -200, 200, 0.5, (v) => `${v} ms`, 'When it starts: before the hit (negative) or after it'),
        dial('Attack', 'attack', 0, 200, 0.5, (v) => `${v} ms`, 'How long it takes to get there'),
        dial('Hold', 'hold', 0, 500, 1, (v) => `${v} ms`, 'How long it stays'),
        dial('Release', 'release', 0, 2000, 1, (v) => `${v} ms`, 'How long it takes to come back'));
    } else {
      row.append(make('label', {}, 'Listens to ', pick('source', [['self', 'This track'], ...other.map((t) => [t.id, t.name])])),
        dial('Attack', 'attack', 0.5, 500, 0.5, (v) => `${v} ms`, 'How fast it rises with the sound'), dial('Release', 'release', 5, 3000, 5, (v) => `${v} ms`, 'How slowly it falls back'),
        dial('Quiet', 'floorDb', -90, -10, 1, (v) => `${v} dB`, 'At or below this level the follower is at its bottom'), dial('Loud', 'ceilDb', -30, 0, 1, (v) => `${v} dB`, 'At or above this level it is at its top'));
    }
    m.amp = m.amp ?? 1;
    row.append(dial('Amplitude', 'amp', 0, 4, 0.01, (v) => `×${v}`, 'Multiplies what this modulator sends'));
    if (m.mods && m.mods.length) {
      m.modOpen = m.modOpen ?? true;
      // (A setting whose dial is not showing just now still has its name and range.)
      const about = (k) => own[k] || [`${m.label} ${k}`, 0, 1, 0.01, ''];
      const inner = modList(m, about, track, refresh);
      inner.style.gridColumn = '1 / -1';
      inner.classList.add('modNested');
      row.append(inner);
    }
    panel.append(row);
  }
  return panel;
}

// ------------------------------------------------------------------ pictures
// Under each modulator a small picture of what it does (an LFO's shape over one cycle, a follower's
// level now), and on the knob it moves a blue ring for the range with a dot where it is right now.
const modPreviews = new Map(); // canvas -> { fx, m }

// The range of one modulator: the same controls as a patch cable's.
function modRange(m, { lo, hi, step, unit }) {
  const c = { min: lo, max: hi, log: !!m.log && lo > 0, text: (v) => `${Number(v.toPrecision(4))}${unit}` };
  const valueAt = (t) => { const v = c.log ? lo * (hi / lo) ** t : lo + (hi - lo) * t; return step ? Number((Math.round(v / step) * step).toPrecision(8)) : v; };
  const travelOf = (v) => Math.max(0, Math.min(1, c.log ? Math.log(Math.max(lo, v) / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo || 1)));
  const [a, b] = [travelOf(Math.min(m.min, m.max)), travelOf(Math.max(m.min, m.max))];
  const range = { lo: a, hi: b, inv: !!m.invert !== m.min > m.max, ...(m.from ? { from: m.from } : {}), ...(m.auto ? { auto: true } : {}) };
  const keep = () => {
    Object.assign(m, { min: valueAt(range.lo), max: valueAt(range.hi), invert: !!range.inv });
    if (range.from) m.from = range.from; else delete m.from;
    if (range.auto) m.auto = true; else delete m.auto;
    audioChanged();
  };
  const measured = () => { const span = modSpan(m); if (!span) status('That signal does not move, so it has no range to measure.'); return span; };
  return make('div', { className: 'rangeRow' }, ...RangeUI.controls({ c, range, keep, measured, valueAt, travelOf }));
}

// Drawing on a sequencer's picture: the bars are the steps' values, the strip under them its triggers.
const TRIG_STRIP = 18;
function stepDrawing(canvas, m) {
  const steps = () => Math.max(1, Math.round(m.steps || 8));
  canvas.onpointerdown = (down) => {
    down.preventDefault();
    const box = canvas.getBoundingClientRect(), tall = box.height * (1 - TRIG_STRIP / 110);
    const at = (e) => Math.max(0, Math.min(steps() - 1, Math.floor(((e.clientX - box.left) / box.width) * steps())));
    if (down.clientY - box.top > tall) {
      const k = at(down);
      m.trig = m.trig.map((v, i) => (i === k ? (v ? 0 : 1) : v));
      audioChanged();
      return;
    }
    let last = null;
    const draw = (e) => {
      const k = at(e), v = Math.max(0, Math.min(1, 1 - (e.clientY - box.top) / tall));
      const from = last || [k, v], values = m.values.slice();
      // (A quick drag jumps over steps: those between are filled in along the way.)
      for (let i = Math.min(k, from[0]); i <= Math.max(k, from[0]); i++) values[i] = k === from[0] ? v : from[1] + ((v - from[1]) * (i - from[0])) / (k - from[0]);
      m.values = values;
      last = [k, v];
      audioChanged();
    };
    const up = () => { window.removeEventListener('pointermove', draw); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', draw);
    window.addEventListener('pointerup', up);
    draw(down);
  };
}
function drawSteps(g, w, h, m, at) {
  const n = Math.max(1, Math.round(m.steps || 8)), each = w / n, strip = (h * TRIG_STRIP) / 110, tall = h - strip;
  const playing = ((Math.floor(DSP.lfoCycles(m, at, state.sr)) % n) + n) % n;
  g.fillStyle = '#15171b';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const v = m.values[i] ?? 0;
    g.fillStyle = i === playing ? '#ffe600' : '#4cc2ff';
    g.globalAlpha = i === playing ? 0.95 : 0.6;
    g.fillRect(i * each + 1, tall - Math.max(2, v * tall), each - 2, Math.max(2, v * tall));
    g.globalAlpha = 1;
    g.fillStyle = m.trig[i] ? '#ff9d2e' : '#2f343d';
    g.fillRect(i * each + 2, tall + 3, each - 4, strip - 5);
  }
}

function modNow(m) {
  const at = typeof position === 'function' ? position() : 0;
  return DSP.modValues([{ ...m, on: true }], at, state.sr)[m.key];
}

function drawModPreviews() {
  const at = position();
  for (const [canvas, { m, track }] of modPreviews) {
    if (!canvas.isConnected) { modPreviews.delete(canvas); continue; }
    if (!canvas.clientWidth) continue;
    const now_ = DSP.moved(m, at, state.sr); // (as its own modulators have it just now)
    const { g, w, h, ratio } = fit(canvas), pad = 5 * ratio, top = pad, bottom = h - pad;
    if (m.kind === 'hits' || m.kind === 'pitch' || m.kind === 'vel') { drawHitView(g, w, h, ratio, m, track, at); continue; }
    if (m.kind === 'seq') { drawSteps(g, w, h, now_, at); continue; }
    if (m.kind === 'resbank' || m.kind === 'physics') continue;
    g.fillStyle = '#15171b';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#242830';
    g.fillRect(0, top, w, bottom - top);
    const y = (u) => bottom - (m.invert ? 1 - u : u) * (bottom - top);
    g.strokeStyle = '#4cc2ff';
    g.lineWidth = 1.5 * ratio;
    g.beginPath();
    if (m.kind === 'lfo') {
      for (let x = 0; x <= w; x++) { const u = DSP.lfoShape(m, x / w, 0); if (x) g.lineTo(x, y(u)); else g.moveTo(x, y(u)); }
      g.stroke();
      const p = DSP.lfoCycles(now_, at, state.sr), now = DSP.lfoShape(m, p - Math.floor(p), Math.floor(p));
      g.fillStyle = '#fff';
      g.fillRect((p - Math.floor(p)) * w - ratio / 2, 0, ratio, h);
      g.beginPath();
      g.arc((p - Math.floor(p)) * w, y(now), 3.5 * ratio, 0, 2 * Math.PI);
      g.fill();
    } else {
      const u = m.levels && m.levels.length ? Math.min(1, Math.max(0, (() => {
        const x = Math.max(0, at / DSP.ENV_BLOCK - 0.5), i = Math.min(m.levels.length - 1, Math.floor(x));
        return m.levels[i];
      })())) : 0;
      g.fillStyle = 'rgba(76, 194, 255, .55)';
      const level = m.invert ? 1 - u : u;
      g.fillRect(0, y(m.invert ? 1 - u : u), w * 0.0 + w, bottom - y(m.invert ? 1 - u : u));
      g.fillStyle = '#fff';
      g.fillRect(0, y(u) - ratio, w, 2 * ratio);
      void level;
    }
  }
}

// As the ducker's picture: the sound whose hits are followed, with what they do to the setting
// drawn over it. A second of it around the playback bar; zoomed in, around the hit nearest the bar.
function drawHitView(g, w, h, ratio, m, track, at) {
  const from = !m.source || m.source === 'self' ? track : state.tracks.find((t) => t.id === m.source);
  const audio = from && (from.processed || from.audio), ms = m.viewMs || 1000, length = Math.round((ms / 1000) * state.sr);
  const tuned = m.kind === 'pitch' || m.kind === 'vel', hits = tuned ? (m.steps || []).filter((_, i) => !(i % 2)) : m.hits || [];
  const valueAt = tuned ? DSP.pitchAt : DSP.hitAt;
  let start;
  if (ms >= 500) start = Math.floor(at / (length / 2)) * (length / 2) - (at % length < length / 2 ? length / 2 : 0);
  else {
    let near = hits[0] || 0;
    for (const o of hits) if (o <= at + length * 0.2) near = o;
    start = near - length * 0.2 + Math.min(0, m.shift || 0) * (state.sr / 1000);
  }
  start = Math.max(0, Math.round(start));
  const x = (i) => ((i - start) / length) * w;
  g.fillStyle = '#15171b';
  g.fillRect(0, 0, w, h);
  if (audio) {
    const ch = audio[0];
    g.fillStyle = 'rgba(152, 160, 171, .55)';
    for (let px = 0; px < w; px++) {
      const a = start + Math.floor((px / w) * length), b = Math.min(ch.length, start + Math.floor(((px + 1) / w) * length) + 1);
      let lo = 0, hi = 0;
      for (let i = a; i < b; i++) { if (ch[i] < lo) lo = ch[i]; if (ch[i] > hi) hi = ch[i]; }
      g.fillRect(px, h / 2 - Math.min(1, hi) * (h / 2), 1, Math.max(1, (Math.min(1, hi) - Math.max(-1, lo)) * (h / 2)));
    }
  }
  g.fillStyle = 'rgba(255, 255, 255, .5)';
  for (const o of hits) if (o >= start && o < start + length) g.fillRect(x(o), 0, ratio, h);
  // Higher up is a higher value of the setting: ducking goes down.
  const flipped = (m.max < m.min) !== !!m.invert, pad = 4 * ratio;
  g.strokeStyle = m.on === false ? '#6b7380' : '#ffcd28';
  g.lineWidth = 2 * ratio;
  g.beginPath();
  for (let px = 0; px <= w; px++) {
    const u = valueAt(m, start + (px / w) * length, state.sr), line = pad + (flipped ? u : 1 - u) * (h - 2 * pad);
    if (px) g.lineTo(px, line); else g.moveTo(px, line);
  }
  g.stroke();
  g.fillStyle = '#fff';
  g.fillRect(x(at), 0, ratio, h);
  g.fillStyle = '#c8cdd6';
  g.font = `${10 * ratio}px system-ui`;
  g.textAlign = 'right';
  g.fillText(`${Math.round(ms)} ms`, w - 4 * ratio, h - 4 * ratio);
  g.textAlign = 'left';
}

function drawModRings() {
  const geometry = window.KnobGeometry;
  if (!geometry) return;
  for (const row of document.querySelectorAll('label.modulated')) {
    const ref = row.modRef, input = row.querySelector('input[type=range]'), dial = input && input.previousElementSibling;
    if (!ref || !dial || !dial.classList.contains('knob') || !input.knobAngle) continue;
    const m = (ref.fx.mods || []).find((x) => x.key === ref.key);
    const svg = dial.querySelector('svg');
    let range = svg.querySelector('.modRange'), dot = svg.querySelector('.modNow');
    if (!m) { if (range) range.remove(); if (dot) dot.remove(); continue; }
    if (!range) {
      range = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      range.setAttribute('class', 'modRange');
      dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('class', 'modNow');
      dot.setAttribute('r', 2.4);
      svg.append(range, dot);
    }
    const polar = (deg, r) => [14 + r * Math.sin((deg * Math.PI) / 180), 14 - r * Math.cos((deg * Math.PI) / 180)];
    const a = input.knobAngle(Math.min(m.min, m.max)), b = input.knobAngle(Math.max(m.min, m.max)), r = 14;
    const [p, q] = [polar(a, r), polar(b, r)];
    range.setAttribute('d', b - a < 0.5 ? '' : `M ${p[0]} ${p[1]} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${q[0]} ${q[1]}`);
    const now = polar(input.knobAngle(modNow(m)), r);
    dot.setAttribute('cx', now[0]);
    dot.setAttribute('cy', now[1]);
  }
}

setInterval(() => { try { drawModPreviews(); drawModRings(); } catch (e) { /* a picture must not stop anything */ } }, 60);
