// LFOs and envelope followers. Right-click a setting of an effect (Gain, Clipper, Trash, Flanger,
// Delay, Reverb, Sub leveler: the ones that can be worked a block at a time) to attach one. Each
// effect then has a fold-out "Modulation" list under its sliders: the range the setting travels
// between, whether that is turned upside down, and the shape and speed of the LFO or what the
// follower listens to (this track, or any other) and how fast it reacts. The modulators belong to
// the effect (fx.mods) and travel with it.
'use strict';

const ENV_DEFAULTS = { source: 'self', floorDb: -48, ceilDb: -6, attack: 10, release: 120 };
// Speeds as note lengths: triplets and dotted ones too, and "Fraction of a beat" for anything in between.
const BEAT_LENGTHS = [[0, 'Free (Hz)'], [-1, 'Any fraction of a beat…'], [0.125, '1/32'], [0.1667, '1/16 triplet'], [0.25, '1/16'], [0.375, '1/16 dotted'], [0.3333, '1/8 triplet'], [0.5, '1/8'], [0.75, '1/8 dotted'],
  [0.6667, '1/4 triplet'], [1, '1/4'], [1.5, '1/4 dotted'], [1.3333, '1/2 triplet'], [2, '1/2'], [3, '1/2 dotted'], [4, '1 bar'], [6, '1.5 bars'], [8, '2 bars'], [16, '4 bars'], [32, '8 bars']];

// The loudness of the track each follower listens to, made ahead of the render (and again when the
// track changes), so the player and the export read the same thing.
function feedMods() {
  const holders = [...state.tracks, state.masterTrack].filter(Boolean), total = length(), bpm = typeof grid === 'function' ? grid().bpm : 120;
  const eqBands = (holder) => [...(holder.fx || []).filter((f) => f.type === 'graph').flatMap((f) => f.params.bands || []),
    ...(holder === state.masterTrack && typeof masterEq !== 'undefined' ? masterEq.bands : [])];
  for (const holder of holders) {
    for (const fx of holder.fx || []) followNotes(fx);
    for (const fx of [...(holder.fx || []), ...eqBands(holder).map((b) => ({ mods: b.mods }))]) {
      for (const m of fx.mods || []) {
        m.bpm = bpm;
        if (m.kind !== 'env') continue;
        const from = !m.source || m.source === 'self' ? holder : state.tracks.find((t) => t.id === m.source);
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
  const [label, min, max, step] = info(key);
  owner.mods = (owner.mods || []).filter((m) => m.key !== key); // one for each setting
  owner.mods.push({ key, label, kind, on: true, min, max, step, invert: false, log: min > 0 && max / min >= 50, ...(kind === 'lfo' ? { shape: 0, rateHz: 1, beats: 0, phase: 0 } : ENV_DEFAULTS) });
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
    item(have && have.kind === 'env' ? 'Envelope follower on this (reset)' : 'Add an envelope follower to this', () => addMod(owner, info, key, 'env', refresh)),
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
function modList(fx, info, track, refresh) {
  const mods = (fx.mods || []).filter((m) => !m.hidden);
  const head = make('button', { className: 'modHead', textContent: `${fx.modOpen ? '▾' : '▸'} Modulation${mods.length ? ` (${mods.length})` : ''}`,
    title: 'Right-click a setting to add an LFO or an envelope follower to it', onclick: () => { fx.modOpen = !fx.modOpen; refresh(); } });
  const panel = make('div', { className: 'modPanel' }, head);
  if (!fx.modOpen) return panel;
  if (!mods.length) panel.append(make('small', { textContent: 'Right-click a setting to add an LFO, or an envelope follower that follows how loud a track is.' }));
  const other = state.tracks.filter((t) => t !== track);
  for (const m of mods) {
    const [, lo, hi, step, unit] = info(m.key);
    const dial = (label, key, min, max, stepBy, show, title) => {
      const input = make('input', { type: 'range', min, max, step: stepBy, value: m[key] ?? min });
      const out = make('output', { textContent: show(Number(input.value)) });
      input.oninput = () => { m[key] = Number(input.value); out.textContent = show(m[key]); audioChanged(); };
      return make('label', { title }, label, input, out);
    };
    const pick = (key, entries, change) => {
      const list = make('select');
      for (const [v, text] of entries) list.add(new Option(text, v));
      list.value = m[key];
      list.onchange = () => { m[key] = isNaN(Number(list.value)) ? list.value : Number(list.value); if (change) change(); audioChanged(); };
      return list;
    };
    const on = make('input', { type: 'checkbox', checked: m.on !== false, onchange() { m.on = this.checked; audioChanged(); } });
    const invert = make('input', { type: 'checkbox', checked: !!m.invert, onchange() { m.invert = this.checked; audioChanged(); } });
    const preview = make('canvas', { className: 'modPreview', title: m.kind === 'lfo' ? 'The shape and the range it moves through; the dot is where it is now' : 'How loud the track is now, between Quiet and Loud' });
    modPreviews.set(preview, { fx, m });
    const row = make('div', { className: 'mod' },
      make('div', { className: 'modTitle' }, make('label', {}, on, `${m.label} · ${m.kind === 'lfo' ? 'LFO' : 'Envelope follower'}`),
        make('label', { title: 'Turns the direction upside down' }, invert, 'Invert'),
        make('button', { textContent: '✕', title: 'Remove', onclick: () => { fx.mods = fx.mods.filter((x) => x !== m); refresh(); } })),
      dial('From', 'min', lo, hi, step, (v) => `${v}${unit}`, 'The setting at the bottom of the modulation'),
      dial('To', 'max', lo, hi, step, (v) => `${v}${unit}`, 'The setting at the top of the modulation'), preview);
    if (m.kind === 'lfo') {
      row.append(make('label', {}, 'Shape ', pick('shape', DSP.MOD_SHAPES.map((n, i) => [i, n]))),
        make('label', {}, 'Speed ', pick('beats', BEAT_LENGTHS, () => { refresh(); })),
        ...(m.beats < 0 ? [dial('Beats', 'beatsCustom', 0.0625, 32, 0.0625, (v) => `${v} beat${v === 1 ? '' : 's'} a cycle`, 'Length of one cycle in beats at the project BPM: any fraction')] : []),
        ...(m.beats ? [] : [dial('Rate', 'rateHz', 0.02, 20, 0.01, (v) => `${v} Hz`, 'Cycles a second')]),
        dial('Phase', 'phase', 0, 360, 1, (v) => `${v}°`, 'Where in its cycle it starts'));
    } else {
      row.append(make('label', {}, 'Listens to ', pick('source', [['self', 'This track'], ...other.map((t) => [t.id, t.name])])),
        dial('Attack', 'attack', 0.5, 500, 0.5, (v) => `${v} ms`, 'How fast it rises with the sound'), dial('Release', 'release', 5, 3000, 5, (v) => `${v} ms`, 'How slowly it falls back'),
        dial('Quiet', 'floorDb', -90, -10, 1, (v) => `${v} dB`, 'At or below this level the follower is at its bottom'), dial('Loud', 'ceilDb', -30, 0, 1, (v) => `${v} dB`, 'At or above this level it is at its top'));
    }
    panel.append(row);
  }
  return panel;
}

// ------------------------------------------------------------------ pictures
// Under each modulator a small picture of what it does (an LFO's shape over one cycle, a follower's
// level now), and on the knob it moves a blue ring for the range with a dot where it is right now.
const modPreviews = new Map(); // canvas -> { fx, m }

function modNow(m) {
  const at = typeof position === 'function' ? position() : 0;
  return DSP.modValues([{ ...m, on: true }], at, state.sr)[m.key];
}

function drawModPreviews() {
  const at = position();
  for (const [canvas, { m }] of modPreviews) {
    if (!canvas.isConnected) { modPreviews.delete(canvas); continue; }
    if (!canvas.clientWidth) continue;
    const { g, w, h, ratio } = fit(canvas), pad = 5 * ratio, top = pad, bottom = h - pad;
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
      const p = DSP.lfoCycles(m, at, state.sr), now = DSP.lfoShape(m, p - Math.floor(p), Math.floor(p));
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
