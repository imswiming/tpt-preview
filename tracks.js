// Picking a track, its effect chain along the bottom, and MIDI tracks. Shares app.js's state.
'use strict';

// ----------------------------------------------------------------- which track

// The track whose chain is shown; null shows the master: its own chain, or (on the Mix devices
// tab) the devices that work on the whole mix.
let devicesTab = false;
function showMaster(devices) {
  devicesTab = devices;
  if (state.selected) select(null);
  else showSelected();
}
function select(track) {
  if (state.selected === track) return;
  state.selected = track;
  if (allEqs) eqPick = track;
  showSelected();
}

function showSelected() {
  if (state.selected && !state.tracks.includes(state.selected)) state.selected = null;
  const track = state.selected;
  document.querySelectorAll('#lanes .lane').forEach((lane, i) => lane.classList.toggle('selected', state.tracks[i] === track));
  $('dock').classList.toggle('onTrack', !!track);
  $('dock').classList.toggle('devices', !track && devicesTab);
  $('chainMaster').className = !track && !devicesTab ? 'on' : '';
  $('chainDevices').className = !track && devicesTab ? 'on' : '';
  $('chainTrack').hidden = !track;
  $('chainTrack').className = track ? 'on' : '';
  $('chainTrack').textContent = track ? track.name : '';
  showChain();
  if (typeof NotesView !== 'undefined') NotesView.selected();
  showRoll();
  draw();
}

// ----------------------------------------------------------------------- chain

const newEffect = (type) => {
  const def = Engine.FX[type];
  return { id: newId(), type, on: true, params: def.params ? def.params() : Object.fromEntries(def.controls.map((c) => [c[0], c[5]])) };
};

function chainChanged() {
  showChain();
  audioChanged();
}

function moveEffect(track, from, to) {
  if (to < 0 || to >= track.fx.length || from === to) return;
  track.fx.splice(to, 0, track.fx.splice(from, 1)[0]);
  FxGroup.placed(track.fx, track.fx[to]);
  chainChanged();
}

const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};

function instrumentDevice(track) {
  const pick = make('select');
  for (const name of Midi.instruments()) pick.add(new Option(name, name));
  pick.value = track.instrument;
  pick.onchange = () => {
    const drums = track.instrument === 'Drum kit';
    track.instrument = pick.value;
    // Drum hits and pitched notes don't mean the same thing on each other's rows.
    if (drums !== (pick.value === 'Drum kit')) { track.notes = []; track.subs = {}; track.subSel = null; }
    notesChanged(track);
    showChain();
  };
  const sampler = track.instrument === 'Sampler', spectral = track.instrument === 'Spectral';
  if (track.instrument === 'Note edit') return noteEditDevice(track);
  if (track.instrument === 'Note slices') return NoteSlices.device(track);
  if (track.instrument === 'Drum synth') return DrumUI.device(track, pick);
  if (track.instrument === 'Slice sequencer') return SliceUI.device(track, pick);
  if (track.instrument === 'Patch synth') return PatchUI.device(track, pick);
  if (track.instrument === 'Eight drum' || track.instrument === 'Drum sound') return BeatUI.device(track, pick);
  if (track.instrument === 'Resynth') return ResynthUI.device(track, pick);
  if (track.instrument === 'Paint') return PaintUI.device(track, pick);
  if (track.instrument === 'Morph') return MorphUI.device(track, pick);
  if (track.instrument === 'Granular') return CloudUI.device(track, pick);
  if (sampler) return withModulators(track, SimplerUI.device(track, pick, () => samplerControls(track)));
  return withModulators(track, make('section', { className: `device${sampler || spectral ? ' sampler' : ''}` },
    make('div', { className: 'title', textContent: sampler ? 'Sampler' : spectral ? 'Spectral instrument' : 'Instrument' }),
    make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), ...(sampler ? samplerControls(track) : spectral ? spectralControls(track) : [
      make('small', { textContent: 'Double-click this track\u2019s lane to edit its notes. The effects to the right work on what this plays.' })]))));
}

// Gives an instrument's device its modulators: the settings with a control there can have one dropped
// on it, the others have a chip in the panel.
function withModulators(track, device) {
  const all = ModRack.ofInstrument(track), chips = [], targets = [];
  // The sampler has far more settings than a list can hold: those with a knob on show, the pitch and
  // volume, and whatever is already assigned.
  const linked = new Set((track.modLinks || []).filter((l) => l.where === 'inst').map((l) => l.key));
  for (const spec of all) {
    const row = device.querySelector(`[data-mod="${spec.key}"]`);
    if (row) {
      ModRack.target(row, { ...spec, ...row.modScale, holder: track, device: 'instrument' });
      autoInstrument(row, track, spec);
    }
    else if (track.instrument !== 'Sampler' || ['pitch', 'level'].includes(spec.key) || linked.has(spec.key)) chips.push({ ...spec });
    else continue;
    targets.push(spec);
  }
  device.append(ModRack.panel(track, 'instrument', targets, chips));
  device.classList.add('hasMods');
  return device;
}

// --------------------------------------------------------------------- sampler

const PADS = 16;
const padded = (sample) => sample.slicing === 'pads';
const emptySampler = () => ({ data: new Float32Array(0), sr: state.sr, name: '', root: 60, start: 0, end: 1, attack: 0.002, release: 0.05, gainDb: 0, mode: 'once', slicing: 'pads', pads: Array(PADS).fill(null), slices: null });

// Puts a sound on a pad: the one given, or the first empty one.
function setPad(track, data, sr, name, i) {
  const { pads } = track.sample;
  if (i === undefined) i = pads.findIndex((p) => !p);
  if (i < 0) { status('Every pad is full. Right-click one to empty it.'); return; }
  pads[i] = { data, sr, name };
  notesChanged(track);
  showChain();
  showRoll();
}

function setSample(track, data, sr, name) {
  if (track.sample && padded(track.sample)) { setPad(track, data, sr, name); return; }
  // The key it sounds at, if it has a clear pitch.
  const found = Synth.fromSample(data, sr, name);
  const root = found.tonality > 0.25 && found.f0 > 0 ? Math.max(24, Math.min(96, Math.round(69 + 12 * Math.log2(found.f0 / 440)))) : 60;
  const slicing = track.sample ? track.sample.slicing : 'off';
  track.sample = { data, sr, name, root, start: 0, end: 1, attack: 0.002, release: 0.05, gainDb: 0, mode: slicing === 'off' ? 'held' : 'once', slicing };
  cut(track.sample);
  notesChanged(track);
  showChain();
  showRoll();
}

// `pad` is which drum pad to fill, when there are pads.
async function loadSample(track, file, pad) {
  status(`Reading ${file.name}…`);
  try {
    const decoded = await decode(file);
    const data = Synth.trim(DSP.mono(decoded.track), decoded.sr), name = file.name.replace(/\.[^.]+$/, '');
    if (track.sample && padded(track.sample)) setPad(track, data, decoded.sr, name, pad);
    else setSample(track, data, decoded.sr, name);
    status(`${file.name} is in the sampler.`);
  } catch (e) {
    status(`Couldn't read ${file.name}.`);
  }
}

// Whether the sampler's rows are slices or pads rather than keys.
const sliced = (track) => track.instrument === 'Sampler' && !!(track.sample && (track.sample.slices || padded(track.sample)));

function cut(sample) {
  // (Slices moved or removed by hand stay as they are until sliced again.)
  if (sample.ends && sample.slices && sample.slicing !== 'off' && !padded(sample)) return;
  delete sample.ends;
  sample.slices = sample.slicing === 'off' || padded(sample) ? null : Midi.slicesFor(sample, sample.slicing);
}

function setSlicing(track, how) {
  const sample = track.sample, was = sliced(track);
  // Going to pads, each takes a slice (or the first takes the whole sound), so the notes still fit.
  if (how === 'pads' && (!sample.pads || sample.pads.every((p) => !p))) {
    const at = sample.slices || [sample.start, sample.end];
    const part = (i) => (sample.slices ? SamplerFx.span(sample, i) : i < at.length - 1 && [at[i], at[i + 1]]);
    sample.pads = Array.from({ length: PADS }, (_, i) => (sample.data.length && part(i)
      ? { data: sample.data.slice(Math.floor(part(i)[0] * sample.data.length), Math.floor(part(i)[1] * sample.data.length)), sr: sample.sr, name: sample.slices ? `${sample.name} ${i + 1}` : sample.name }
      : null));
  }
  sample.slicing = how;
  delete sample.ends;
  // A sampler that began as pads takes its first sound as the one to play or slice.
  const first = how !== 'pads' && !sample.data.length && sample.pads.find((p) => p);
  if (first) Object.assign(sample, { data: first.data, sr: first.sr, name: first.name });
  cut(sample);
  // Rows mean slices or keys, never both, so notes don't carry over between the two.
  // (Nor do the step pads' steps and mutes.)
  delete sample.seq;
  delete sample.mute;
  if (was !== sliced(track)) {
    track.notes = [];
    sample.mode = sliced(track) ? 'once' : 'held';
  }
  notesChanged(track);
  showChain();
  showRoll();
}

// One note for each slice, where it was in the recording: together they play it as it was.
function layOutSlices(track) {
  const sample = track.sample, { slices } = sample;
  const beatsIn = (fraction) => (((fraction - slices[0]) * sample.data.length) / sample.sr) * (grid().bpm / 60);
  track.notes = SamplerFx.ordered(sample).map(({ n, at: [from, to] }) => ({ pitch: Midi.SLICE_BASE + n, start: beatsIn(from), length: beatsIn(to) - beatsIn(from) }));
  notesChanged(track);
}

// The recording, with the part that plays lit. Drag either edge of it.
function drawSample(canvas, sample) {
  if (!canvas.clientWidth) return;
  const { g, w, h } = fit(canvas);
  g.fillStyle = '#15181d';
  g.fillRect(0, 0, w, h);
  let peak = 1e-9;
  for (const v of sample.data) peak = Math.max(peak, Math.abs(v));
  g.fillStyle = '#4cc2ff';
  for (let x = 0; x < w; x++) {
    let top = 0;
    for (let i = Math.floor((x * sample.data.length) / w), end = Math.floor(((x + 1) * sample.data.length) / w); i < end; i++) {
      top = Math.max(top, Math.abs(sample.data[i]));
    }
    g.fillRect(x, h / 2 - (top / peak) * (h / 2), 1, Math.max(1, (top / peak) * h));
  }
  g.fillStyle = 'rgba(10, 11, 14, .7)';
  g.fillRect(0, 0, sample.start * w, h);
  g.fillRect(sample.end * w, 0, w - sample.end * w, h);
  if (sample.slices) {
    g.fillStyle = '#fff';
    g.font = `${10 * (window.devicePixelRatio || 1)}px system-ui`;
    for (const { n, at: [a, b] } of SamplerFx.ordered(sample)) {
      g.fillRect(a * w, 0, 1, h);
      if ((b - a) * w > 14) g.fillText(String(n + 1), a * w + 3, 11);
    }
  }
  g.fillStyle = '#ff9d2e';
  g.fillRect(sample.start * w, 0, 2, h);
  g.fillRect(sample.end * w - 2, 0, 2, h);
}

// Plays what a pad holds, over whatever else is playing.
function hitPad(track, i) {
  const sample = track.sample, pitch = Midi.SLICE_BASE + i;
  const seconds = padded(sample) ? sample.pads[i].data.length / sample.pads[i].sr
    : ((([a, b]) => b - a)(SamplerFx.span(sample, i) || [0, 0]) * sample.data.length) / sample.sr;
  if (!seconds) return null;
  // (At the song's rate, so that the hit can go through the track's effects.)
  audioContext = audioContext || new AudioContext({ sampleRate: state.sr });
  audioContext.resume();
  const length = Math.max(1, Math.round(Math.min(10, seconds) * state.sr));
  hitDown(track, pitch, length / beatSamples());
  if (!Instruments.press(track, { pitch, start: 0, length: (length / state.sr) * 2 }, length)) {
    tryOut(track, { pitch }, Midi.channels([{ pitch, start: 0, length: (length / state.sr) * 2 }], 'Sampler', state.sr, 120, 0, length, sample));
  }
}

// One button for each slice, or sixteen that each hold a sound.
function drumPads(track) {
  const sample = track.sample, multi = padded(sample);
  const count = multi ? PADS : sample.slices.length - 1;
  const grid = make('div', { className: `pads${count > 16 ? ' many' : ''}` });
  // The pad or slice last clicked is the one whose settings are shown. The panel is made again for
  // it, left scrolled where it was.
  const choose = (i) => {
    if ((sample.sel || 0) === i) return false;
    const at = grid.closest('.body')?.scrollTop;
    sample.sel = i;
    showChain();
    const body = document.querySelector('.device.sampler .body');
    if (body) body.scrollTop = at;
    return true;
  };
  for (let i = 0; i < count; i++) {
    const held = multi ? sample.pads[i] : !!SamplerFx.span(sample, i);
    const pick = make('input', { type: 'file', accept: 'audio/*,.wav', multiple: true, hidden: true });
    const load = async (files) => { for (const [n, f] of [...files].entries()) await loadSample(track, f, n ? undefined : i); };
    pick.onchange = () => load(pick.files);
    const pad = make('button', { className: (held ? 'pad' : 'pad empty') + ((sample.sel || 0) === i ? ' picked' : '') },
      make('b', { textContent: i + 1 }), multi ? make('span', { textContent: held ? held.name : '+' }) : '');
    pad.title = !multi ? (held ? `Plays slice ${i + 1}` : `Slice ${i + 1} was removed`) : held ? `${held.name}. Click to play, drop a sound to replace it, right-click to empty it.` : 'Click to load a sound, or drop one here';
    // Sounds as it goes down, like a real pad.
    pad.onpointerdown = (e) => {
      if (e.button || !held) return;
      const made = choose(i) ? document.querySelectorAll('.device.sampler .pads .pad')[i] || pad : pad;
      hitPad(track, i);
      made.classList.add('hit');
      setTimeout(() => made.classList.remove('hit'), 120);
    };
    if (multi) {
      // (An empty pad is picked on the click, not the press: remaking the panel would lose the click.)
      pad.onclick = () => { if (!held) { choose(i); pick.click(); } };
      pad.oncontextmenu = (e) => { e.preventDefault(); if (held) { sample.pads[i] = null; notesChanged(track); showChain(); showRoll(); } };
      pad.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); };
      pad.ondrop = (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); load(e.dataTransfer.files); } };
    }
    grid.append(pad, pick);
  }
  return grid;
}

// A loudness envelope drawn in place of an instrument's attack (and hold, decay, sustain), in the editor
// every drawn curve has. `get`/`set` are the points ([ms, 0..1, bend, lfo]; undefined takes it away),
// `derived` what the knobs make now, to start from, and `release` how its release is read and set.
function drawnEnvelope({ title, key, get, set, derived, release, moved, done }) {
  if (!get()) return make('button', { className: 'sampleLoad drawEnvelope', textContent: 'Draw the envelope', title: `${title}: drawn, in place of the attack knobs (they can be had back)`, onclick: () => { set(derived()); done(); showChain(); } });
  const points = () => (get() || derived()).map(([ms, v, c, l]) => (l ? [ms, v, c || 0, l] : [ms, v, c || 0]));
  let stretched = false;
  const curve = PitchUI.editor({
    target: PitchUI.LEVEL, title: title.toUpperCase(), compact: true, key, bpm: () => grid().bpm, longest: 60000,
    get: points, set: (next) => { set(next); moved(); },
    done: () => { done(); if (stretched) { stretched = false; showChain(); } },
    reset: () => { set(undefined); done(); showChain(); },
    tail: { ms: release.ms, set: (v) => { release.set(v); stretched = true; moved(); }, bend: () => 0, setBend: () => {} },
  });
  return make('div', { className: 'drawn drawnEnvelope' }, curve, make('small', { textContent: 'Reset goes back to the knobs.' }));
}

function samplerControls(track) {
  const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true, multiple: true });
  file.onchange = async () => { for (const f of padded(track.sample || {}) ? file.files : [file.files[0]]) await loadSample(track, f); };
  const actions = make('div', { className: 'actions' },
    make('button', { textContent: 'Load a sample', onclick: () => file.click() }),
    make('button', { textContent: 'Try a demo clap', onclick: () => setSample(track, Synth.trim(Demo.claps(48000, 1), 48000), 48000, 'Demo clap') }),
    file);
  const sample = track.sample;
  if (!sample) {
    actions.append(make('button', { className: 'usePads', textContent: 'Drum pads (multisample)', title: 'Sixteen pads, each with a sound of its own', onclick: () => { track.sample = emptySampler(); track.notes = []; notesChanged(track); showChain(); showRoll(); } }));
    return [actions, make('small', { textContent: 'Load a sound, or drop a file on this panel. Then double-click in the grid to add notes: higher rows play it higher.' })];
  }
  const canvas = make('canvas', { className: 'sampleWave', title: 'Drag to set where the sound starts and ends' });
  canvas.onpointerdown = (down) => {
    const at = (e) => Math.max(0, Math.min(1, (e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth));
    const edge = Math.abs(at(down) - sample.start) <= Math.abs(at(down) - sample.end) ? 'start' : 'end';
    const move = (e) => {
      sample[edge] = edge === 'start' ? Math.min(at(e), sample.end - 0.005) : Math.max(at(e), sample.start + 0.005);
      cut(sample);
      drawSample(canvas, sample);
      instrumentMoved(track, sample.slices ? Midi.SLICE_BASE : sample.root);
    };
    canvas.setPointerCapture(down.pointerId);
    move(down);
    canvas.onpointermove = move;
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      notesChanged(track);
      showRoll();
      audition(track, sample.slices ? Midi.SLICE_BASE : sample.root);
    };
  };
  const one = !padded(sample) && !sample.slices;
  if (!padded(sample) && !one) requestAnimationFrame(() => drawSample(canvas, sample));

  const root = make('select');
  for (let p = 24; p <= 96; p++) root.add(new Option(noteName2(p), p));
  root.value = sample.root;
  root.onchange = () => { sample.root = Number(root.value); notesChanged(track); };
  const mode = make('select');
  for (const [value, text] of [['held', 'While the note lasts'], ['once', 'All the way through'], ['loop', 'Loop while held']]) mode.add(new Option(text, value));
  mode.value = sample.mode;
  mode.onchange = () => { sample.mode = mode.value; notesChanged(track); };
  const chop = make('select', { className: 'chop' });
  for (const [value, text] of [['off', 'One sound across the keys'], ['hits', 'Transient: slice at each hit'], ['beat', 'Slice by beats'], ['manual', 'Slices by hand'], ['8', 'Slice into 8'], ['16', 'Slice into 16'], ['32', 'Slice into 32'], ['pads', 'Multisample: a sound per pad']]) chop.add(new Option(text, value));
  chop.value = sample.slicing;
  chop.onchange = () => setSlicing(track, chop.value);
  // With one sound across the keys, its playback editor stands in place of the plain waveform.
  const wholeEdit = () => {
    const own = () => (sample.play = sample.play || {});
    return SampleEdit.panel({
      data: sample.data, sr: sample.sr, className: 'sampleWave', pitch: 'root', mods: true,
      get: (k) => (k === 'start' || k === 'end' ? sample[k] : sample.play?.[k]),
      set: (k, v) => { if (k === 'start' || k === 'end') sample[k] = v; else own()[k] = v; },
      loop: { get: () => sample.mode === 'loop', set: (on) => { sample.mode = on ? 'loop' : 'held'; } },
      root: { get: () => sample.root, set: (v) => { sample.root = v; } },
      moved: () => instrumentMoved(track, sample.root),
      done: () => { notesChanged(track); audition(track, sample.root); root.value = sample.root; mode.value = sample.mode; },
    });
  };
  const slider = (key, label, min, max, step, show) => {
    const input = make('input', { type: 'range', min, max, step });
    input.value = sample[key];
    input.knobDefault = emptySampler()[key];
    const output = make('output', { textContent: show(sample[key]) });
    input.oninput = () => { sample[key] = Number(input.value); output.textContent = show(sample[key]); instrumentMoved(track, sliced(track) ? Midi.SLICE_BASE : sample.root); };
    input.onchange = () => { notesChanged(track); audition(track, sliced(track) ? Midi.SLICE_BASE : sample.root); };
    const made = make('label', {}, label, input, output);
    made.dataset.mod = key;
    return made;
  };
  const ms = (v) => `${Math.round(v * 1000)} ms`;
  if (sample.slices) {
    actions.append(make('button', { className: 'layOut', textContent: 'Put the slices on the timeline', title: 'Replaces the notes with one for each slice, in order, so it plays as recorded. Then move them around.', onclick: () => layOutSlices(track) }));
  }
  // Slices each have a sound of their own: the one picked on the pads is the one shown here.
  const perSlice = () => {
    if (!sample.slices || padded(sample)) return [];
    const i = Math.min(sample.sel || 0, sample.slices.length - 2), D = Midi.SLICE_DEFAULTS;
    const mine = () => (sample.per = sample.per || [])[i] || (sample.per[i] = {});
    const get = (key) => ((sample.per || [])[i] || {})[key] ?? D[key];
    const change = (key, v) => { mine()[key] = v; };
    const done = () => { notesChanged(track); audition(track, Midi.SLICE_BASE + i); };
    const dial = (key, label, min, max, step, show, fallback) => {
      const input = make('input', { type: 'range', min, max, step });
      const shown = () => { const v = get(key); return v === null || v === undefined ? fallback : v; };
      input.value = shown();
      input.knobDefault = D[key] ?? fallback;
      const output = make('output', { textContent: show(shown()) });
      input.oninput = () => { change(key, Number(input.value)); output.textContent = show(Number(input.value)); instrumentMoved(track, Midi.SLICE_BASE + i); };
      input.onchange = done;
      return make('label', {}, label, input, output);
    };
    const tick = (key, label, title) => {
      const box = make('input', { type: 'checkbox', checked: !!get(key), title });
      box.onchange = () => { change(key, box.checked ? 1 : 0); done(); };
      return make('label', { title }, label, box);
    };
    const fit = make('select', { title: 'Stretches or squeezes the slice to fill this many beats at the project BPM, keeping its pitch' });
    for (const [v, t] of [[0, 'Stretch by the slider'], [0.25, 'Fit to 1/4 beat'], [0.5, 'Fit to 1/2 beat'], [1, 'Fit to 1 beat'], [2, 'Fit to 2 beats'], [4, 'Fit to 4 beats']]) fit.add(new Option(t, v));
    fit.value = get('fitBeats');
    fit.onchange = () => { change('fitBeats', Number(fit.value)); done(); };
    const randomise = make('button', { className: 'randomAll', textContent: '🎲 Randomise all slices', title: 'Gives every slice new pitch, stretch, envelope, filter, level and pan, and sometimes plays it backwards. Press again for another go.',
      onclick: () => {
        const r = (a, b) => a + Math.random() * (b - a), some = (p, v, other) => (Math.random() < p ? v : other);
        sample.per = Array.from({ length: sample.slices.length - 1 }, () => ({
          semis: some(0.6, Math.round(r(-12, 12)), 0), fine: some(0.4, Math.round(r(-40, 40)), 0), stretch: some(0.4, +r(0.6, 1.6).toFixed(2), 1), keepLength: 0,
          reverse: some(0.2, 1, 0), attack: some(0.4, +r(0.002, 0.04).toFixed(3), null), hold: 0, decay: some(0.4, +r(0.05, 0.6).toFixed(2), 0), sustain: +r(0.2, 1).toFixed(2),
          release: +r(0.03, 0.4).toFixed(2), lowpass: some(0.4, Math.round(Math.exp(r(Math.log(800), Math.log(16000)))), 20000), highpass: some(0.3, Math.round(Math.exp(r(Math.log(60), Math.log(1500)))), 20),
          volDb: +r(-8, 0).toFixed(1), pan: +r(-0.8, 0.8).toFixed(2),
        }));
        notesChanged(track);
        showChain();
        audition(track, Midi.SLICE_BASE + i);
      } });
    const reset = make('button', { textContent: 'Reset this slice', onclick: () => { if (sample.per) delete sample.per[i]; notesChanged(track); showChain(); } });
    const st = (v) => `${v > 0 ? '+' : ''}${v}`;
    const note = () => Midi.SLICE_BASE + i;
    const drawn = drawnEnvelope({
      title: `Slice ${i + 1} envelope`, key: `sampler:${track.id}:${i}`,
      get: () => ((sample.per || [])[i] || {}).env, set: (v) => { if (v) mine().env = v; else delete mine().env; },
      derived: () => {
        const a = Math.max(1, (get('attack') ?? sample.attack ?? 0.002) * 1000), h = a + get('hold') * 1000, d = get('decay') * 1000, out = [[0, 0, 0], [a, 1, 0]];
        if (h > a) out.push([h, 1, 0]);
        out.push([h + Math.max(1, d), get('sustain'), 0]);
        return out;
      },
      release: { ms: () => (get('release') ?? sample.release ?? 0.05) * 1000, set: (v) => change('release', Math.min(2, Math.max(0.005, v / 1000))) },
      moved: () => instrumentMoved(track, note()), done,
    });
    return [make('div', { className: 'actions' }, randomise, reset),
      make('small', { textContent: `Slice ${i + 1}: click a pad to choose another.` }),
      sliceEdit(i, mine, done),
      dial('semis', 'Pitch', -24, 24, 1, (v) => `${st(v)} st`), dial('fine', 'Fine tune', -100, 100, 1, (v) => `${st(v)} ct`),
      make('label', {}, 'Time', fit),
      dial('attack', 'Attack', 0, 0.5, 0.001, ms, sample.attack ?? 0.002), dial('hold', 'Hold', 0, 1, 0.005, ms), dial('decay', 'Decay', 0, 2, 0.005, ms),
      dial('sustain', 'Sustain', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`), dial('release', 'Release', 0.005, 2, 0.005, ms, sample.release ?? 0.05),
      dial('highpass', 'High-pass', 20, 4000, 1, (v) => `${v} Hz`), dial('lowpass', 'Low-pass', 200, 20000, 1, (v) => `${v} Hz`),
      dial('volDb', 'Volume', -36, 12, 0.5, (v) => `${v} dB`), dial('pan', 'Pan', -1, 1, 0.01, (v) => (v === 0 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)), drawn];
  };
  // One slice's playback: trimmed inside the slice, turned, looped, stretched.
  const sliceEdit = (i, mine, done) => {
    const part = SamplerFx.span(sample, i) || [0, 0];
    const first = Math.floor(part[0] * sample.data.length), last = Math.max(first + 2, Math.floor(part[1] * sample.data.length));
    const own = () => (sample.per || [])[i] || {};
    const names = { start: 'from', end: 'to' };
    return SampleEdit.panel({
      data: sample.data.subarray(first, last), sr: sample.sr, className: 'sliceWave',
      get: (k) => (k === 'dir' ? (own().pingpong ? 2 : own().reverse ? 1 : 0) : own()[names[k] || k] ?? (k === 'xfadeMs' ? Midi.SLICE_DEFAULTS.xfadeMs : undefined)),
      set: (k, v) => {
        if (k === 'dir') Object.assign(mine(), { reverse: v === 1 ? 1 : 0, pingpong: v === 2 ? 1 : 0 });
        else mine()[names[k] || k] = v;
      },
      loop: { get: () => !!own().loop, set: (on) => { mine().loop = on ? 1 : 0; } },
      moved: () => instrumentMoved(track, Midi.SLICE_BASE + i), done,
    });
  };
  // A pad's: its tuning too, as each plays its own recording.
  const padEdit = () => {
    const i = sample.sel || 0, pad = padded(sample) ? sample.pads[i] : null;
    if (!pad) return [];
    const own = () => (pad.play = pad.play || {});
    const played = () => Midi.SLICE_BASE + i;
    return [make('small', { textContent: `Pad ${i + 1} playback: click a pad to choose another.` }), SampleEdit.panel({
      data: pad.data, sr: pad.sr, className: 'padWave', pitch: 'tune',
      get: (k) => pad.play?.[k], set: (k, v) => { own()[k] = v; },
      loop: { get: () => !!pad.play?.loop, set: (on) => { own().loop = on ? 1 : 0; } },
      moved: () => instrumentMoved(track, played()), done: () => { notesChanged(track); audition(track, played()); },
    })];
  };
  const sensitivity = sample.slicing === 'hits' ? [make('label', { title: 'How easily a hit is found: higher cuts more slices' }, 'Sensitivity ',
    Object.assign(make('input', { type: 'range', min: 0.05, max: 1, step: 0.01 }), { knobDefault: 0.6, value: sample.sens ?? 0.6, onchange(e) { sample.sens = Number(e.target.value); sample.per = null; cut(sample); notesChanged(track); showChain(); showRoll(); } }))] : [];
  const about = padded(sample) ? 'Each pad plays its own sound, on its own row of the grid.'
    : sample.slices ? `${sample.name}: ${sample.slices.length - 1} slices, one on each pad and row of the grid.` : sample.name;
  const played = () => (sliced(track) ? Midi.SLICE_BASE : sample.root);
  const whole = drawnEnvelope({
    title: padded(sample) ? 'Envelope of every pad' : sample.slices ? 'Envelope of every slice' : 'Envelope', key: `sampler:${track.id}`,
    get: () => sample.env, set: (v) => { if (v) sample.env = v; else delete sample.env; },
    derived: () => {
      const a = Math.max(1, sample.attack * 1000), long = !padded(sample) && sample.data ? ((sample.end - sample.start) * sample.data.length * 1000) / sample.sr : 500;
      return [[0, 0, 0], [a, 1, 0], [Math.max(a + 1, Math.round(long)), 1, 0]];
    },
    release: { ms: () => sample.release * 1000, set: (v) => { sample.release = Math.min(2, Math.max(0.005, v / 1000)); } },
    moved: () => instrumentMoved(track, played()), done: () => { notesChanged(track); audition(track, played()); },
  });
  return [actions, make('small', { textContent: about }), ...(padded(sample) ? [] : one ? [wholeEdit()] : [canvas]), ...(sliced(track) ? [make('button', { className: 'stepPads', textContent: BeatUI.showing(track) ? 'Normal pads' : 'Step pads', title: 'The slices as drum machine sounds, with a step sequencer', onclick: () => (BeatUI.showing(track) ? BeatUI.close() : BeatUI.open(track)) }), drumPads(track)] : []),
    make('label', {}, 'Mode ', chop), ...(sliced(track) || one ? [] : [make('label', {}, 'Root note ', root)]), make('label', {}, 'Plays ', mode),
    slider('attack', 'Attack', 0, 0.5, 0.001, ms), slider('release', 'Release', 0.005, 2, 0.005, ms),
    slider('gainDb', 'Level', -36, 12, 0.5, (v) => `${v} dB`), ...(sample.natural ? [] : [whole]), ...sensitivity, ...perSlice(), ...padEdit(),
    ...(padded(sample) || sample.slices ? [] : [ResynthUI.samplerControls(track)])];
}

function addSampler() {
  addMidiTrack();
  const track = state.selected;
  track.name = track.name.replace('MIDI', 'Sampler');
  track.instrument = 'Sampler';
  lanes();
}

// A sound file an effect works with (a room's impulse response): its first seconds, kept in the settings.
function fileSetting(fx, { label, key, seconds = 3 }) {
  const input = make('input', { type: 'file', accept: 'audio/*', hidden: true });
  const button = make('button', { textContent: fx.params[key] ? `${label} (loaded)` : label, onclick: () => input.click() });
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const sound = await new OfflineAudioContext(1, 1, state.sr).decodeAudioData(await file.arrayBuffer());
      const side = (c) => Array.from(sound.getChannelData(Math.min(c, sound.numberOfChannels - 1)).subarray(0, Math.round(seconds * sound.sampleRate)));
      fx.params[key] = { sr: sound.sampleRate, l: side(0), r: side(1) };
      button.textContent = `${label} (${file.name})`;
      audioChanged();
    } catch {
      button.textContent = `${label} (that file could not be read)`;
    }
  };
  return make('div', {}, button, input);
}

function effectDevice(track, fx, index) {
  const def = Engine.FX[fx.type];
  const on = make('input', { type: 'checkbox', checked: FxGroup.isOn(fx) });
  on.onchange = () => { FxGroup.setOn(fx, on.checked); chainChanged(); };
  const button = (text, title, click) => make('button', { textContent: text, title, onclick: click });
  // A ＋ that turns into a list of effects; the one picked goes in at `where`.
  const addNext = (title, where, placeholder) => {
    const plus = button('＋', title, () => {
      const list = make('select', { title: 'Choose the effect to add' });
      list.add(new Option(placeholder, ''));
      for (const [type, d] of Object.entries(Engine.FX)) if (!d.hidden) list.add(new Option(d.name, type));
      list.onchange = () => {
        if (!list.value) return;
        const added = newEffect(list.value);
        track.fx.splice(where, 0, added);
        FxGroup.placed(track.fx, added);
        chainChanged();
        if (added.type === 'graph') openGraph(added);
      };
      list.onblur = () => list.replaceWith(plus);
      plus.replaceWith(list);
      list.focus();
      if (list.showPicker) try { list.showPicker(); } catch (err) { /* opens on a click instead */ }
    });
    return plus;
  };
  const label = make('label', {}, on, def.name);
  if (typeof OnOff !== 'undefined') OnOff.fx(label, fx);
  const title = make('div', { className: 'title' },
    label,
    make('span', { className: 'order' },
      // On a wired chain the cables say what comes first.
      // Left of the arrows adds an effect before this one, right of them adds one after it.
      ...(track.wires ? [] : [addNext('Add an effect before this one', index, 'Add before…'),
        button('◀', 'Earlier in the chain', () => moveEffect(track, index, index - 1)),
        button('▶', 'Later in the chain', () => moveEffect(track, index, index + 1)),
        addNext('Add an effect after this one', index + 1, 'Add after…')]),
      ...(def.looks ? [SpectrumFx.pinButton(fx)] : []),
      button('✕', 'Remove', () => { track.fx.splice(index, 1); chainChanged(); })));
  const body = make('div', { className: 'body' });
  // What of this effect modulators can move.
  fx.id = fx.id || newId();
  const targets = track.owner ? [] : ModRack.ofEffect(fx), device = `fx ${fx.id}`;
  // (A reverb saved before it was rebuilt keeps its sound as near as these settings can.)
  if (fx.type === 'reverb') fx.params = DSP.reverbUpgrade(fx.params);
  for (const [key, label, min, max, step, start, unit, scale] of def.controls) {
    const names = def.choices && def.choices[key];
    if (names) { // a list of names, the value being the place in it
      if (fx.params[key] === undefined) fx.params[key] = start;
      const list = make('select');
      names.forEach((name, i) => list.add(new Option(name, i)));
      list.value = fx.params[key];
      list.onchange = () => { fx.params[key] = Number(list.value); audioChanged(); };
      body.append(make('label', {}, label, list));
      continue;
    }
    // (A control spanning a wide range, such as a frequency, moves by ratio.)
    const log = scale === 'log', input = make('input', log ? { type: 'range', min: 0, max: 1, step: 0.001 } : { type: 'range', min, max, step });
    // An effect made before a control existed takes its starting value.
    if (fx.params[key] === undefined) fx.params[key] = start;
    input.value = log ? Math.log(fx.params[key] / min) / Math.log(max / min) : fx.params[key];
    input.knobDefault = log ? Math.log(start / min) / Math.log(max / min) : start;
    const output = make('output', { textContent: `${fx.params[key]}${unit}` });
    input.oninput = () => {
      fx.params[key] = log ? Number((min * (max / min) ** Number(input.value)).toFixed(step < 1 ? 2 : 0)) : Number(input.value);
      output.textContent = `${fx.params[key]}${unit}`;
      if (typeof recordAuto === 'function' && !track.owner) recordAuto(track, fx, key, fx.params[key]); // when recording
      audioChanged();
    };
    input.addEventListener('change', () => { if (typeof endRecording === 'function') endRecording(); });
    const moved = (fx.mods || []).some((m) => m.key === key);
    const row = make('label', { className: moved ? 'modulated' : '', title: def.stream ? 'Right-click to add an LFO or envelope follower' : '' }, label + (moved ? ' 〰' : ''), input, output);
    if (def.stream) { row.oncontextmenu = (e) => modMenu(e, track, fx, key); row.modRef = { fx, key }; }
    if (!track.owner) autoTarget(row, fx, { key, label, min, max, step, unit, log });
    const movable = !track.owner && targets.find((t) => t.key === key);
    if (movable) ModRack.target(row, { ...movable, holder: track, device });
    body.append(row);
  }
  if (fx.type === 'graph') body.append(...makeMiniEq(fx));
  else if (def.looks) body.append(...SpectrumFx.controls(track, fx));
  else body.prepend(makeFxView(track, fx));
  if (fx.type === 'flanger') { body.prepend(flangerPad(track, fx)); body.append(flangerFollow(track, fx)); }
  if (fx.type === 'resonator' || fx.type === 'body') body.append(flangerFollow(track, fx));
  if (fx.type === 'bandsplit') body.prepend(bandSolo(fx));
  if (fx.type === 'trash') body.prepend(trashShape(track, fx));
  if (fx.type === 'transient') transientSpectral(body, fx, track);
  if (fx.type === 'duck') duckControls(body, track, fx);
  if (fx.type === 'vst') vstControls(body, fx);
  if (fx.type === 'patch') PatchUI.effectControls(body, track, fx);
  if (fx.type === 'blockfx') BlockFxUI.controls(body, track, fx);
  if (fx.type === 'vise') ViseUI.controls(body, fx);
  if (fx.type === 'reverb') ReverbUI.controls(body, fx);
  if (fx.type === 'ridgeline') RidgelineUI.controls(body, track, fx);
  if (fx.type === 'glitch') ShatterUI.controls(body, track, fx);
  if (fx.type === 'unmix') UnmixUI.controls(body, track);
  if (fx.type === 'fshift') { typedControls(body, fx); toneList(body, fx); }
  if (def.more?.load) body.append(fileSetting(fx, def.more.load));
  const modules = modPanel(track, fx);
  if (modules) body.append(modules);
  const rack = targets.length ? ModRack.panel(track, device, targets) : null;
  const section = make('section', { className: `device fx${fx.type === 'duck' || fx.type === 'vst' || fx.type === 'flanger' || fx.type === 'bandsplit' || fx.type === 'trash' || fx.type === 'transient' || fx.type === 'multiband' || fx.type === 'compressor' || fx.type === 'fshift' ? ' wide' : fx.type === 'reverb' ? ' reverbDevice' : fx.type === 'graph' ? ' graphDevice' : def.looks ? ` spectrumDevice${fx.pin ? ' pinned' : ''}` : ''}${fx.on ? '' : ' off'}` }, title, body);
  if (rack) { section.append(rack); section.classList.add('hasMods'); }
  FxDrag.device(section, title, track, fx);
  if (typeof FloatWin !== 'undefined') FloatWin.deviceButton(section, title, track, fx);
  if (!def.looks) section.meterOf = { view: track, fx };
  if (def.looks) SpectrumFx.grip(section, fx);
  return section;
}

// Which hits set the designer off, and how loud they have to be.
function transientTriggers(fx, track, changed) {
  const p = fx.params, mode = p.trigger || 'default';
  // Audio tracks have markers of their own only once theirs have been looked for.
  const look = () => { if (state.tracks.some((t) => !t.midi && t.audio && !t.hits)) detectTrackHits(); };
  const pick = (value) => { p.trigger = value; if (value !== 'default') look(); changed(true); };
  const own = p.spectral ? 'Listen' : 'Markers';
  const row = make('div', { className: 'hitRow' }, make('small', { textContent: 'Hits from' }),
    ...[['default', own, p.spectral ? 'Finds the hits in the sound coming in' : 'The usual hit markers'], ['all', 'All tracks', 'Every track’s hits and note starts'], ['chosen', 'Chosen', 'Only the ticked tracks’ hits']]
      .map(([value, text, title]) => make('button', { textContent: text, title, className: value === mode ? 'on' : '', onclick: () => pick(value) })));
  const ticks = mode !== 'chosen' ? [] : state.tracks.map((t) => {
    const box = make('input', { type: 'checkbox', checked: (p.trigTracks || []).includes(t.id) });
    box.onchange = () => { p.trigTracks = box.checked ? [...(p.trigTracks || []), t.id] : (p.trigTracks || []).filter((i) => i !== t.id); look(); changed(false); };
    return make('label', { className: 'check' }, box, ` ${t.name}`);
  });
  const least = make('input', { type: 'range', min: -60, max: 0, step: 1 });
  least.value = p.trigDb ?? -60;
  least.knobDefault = -60;
  const text = (v) => (v <= -60 ? 'All' : `${v} dB`);
  const output = make('output', { textContent: text(p.trigDb ?? -60) });
  least.oninput = () => { p.trigDb = Number(least.value); output.textContent = text(p.trigDb); changed(false); };
  return make('div', { className: 'hitFrom' }, row, ...ticks,
    make('label', { title: 'Hits quieter than this are left alone' }, 'Loud enough', least, output),
    make('small', { textContent: 'Ctrl+click a hit mark in the arrangement (or Ctrl+drag the ruler) to ignore or use it.' }));
}

// The transient designer's Spectral mode: on, it finds the hits itself and only acts round each one,
// per frequency, so what works from the markers (hit length, drive, the added sounds) is put away.
function transientSpectral(body, fx, track) {
  const p = fx.params, on = !!p.spectral, Blocks = BlockFx;
  const changed = (redraw) => { audioChanged(); if (redraw) showChain(); };
  const toggle = make('input', { type: 'checkbox', checked: on });
  toggle.onchange = () => {
    p.spectral = toggle.checked ? 1 : 0;
    if (p.spectral) for (const [key, value] of Object.entries(Blocks.HIT_DEFAULTS)) if (p[key] === undefined) p[key] = value;
    changed(true);
  };
  const head = make('label', { className: 'check', title: 'Find the hits by itself and raise or lower them per frequency, only round each hit. Off: the whole sound, from the hit markers.' }, toggle, ' Spectral');
  const from = transientTriggers(fx, track, changed);
  if (!on) { body.prepend(head, from, pitchEnvelope(fx)); return; }
  const used = new Set(['mix', 'attackDb', 'sustainDb']);
  Engine.FX.transient.controls.forEach(([key, label]) => {
    if (used.has(key)) return;
    for (const row of body.querySelectorAll(':scope > label')) if (row.textContent.startsWith(label)) row.style.display = 'none';
  });
  const slide = (holder, key, label, min, max, step, start, unit, title) => {
    const input = make('input', { type: 'range', min, max, step });
    input.value = holder[key] ?? start;
    input.knobDefault = start;
    const output = make('output', { textContent: `${holder[key] ?? start}${unit}` });
    input.oninput = () => { holder[key] = Number(input.value); output.textContent = `${holder[key]}${unit}`; changed(false); };
    return make('label', { title }, label, input, output);
  };
  const buttons = (label, title, values, now, pick) => make('div', { className: 'hitRow', title }, make('small', { textContent: label }),
    ...values.map(([text, value]) => make('button', { textContent: text, className: value === now ? 'on' : '', onclick: () => { pick(value); changed(true); } })));
  const count = Blocks.hitBandCount(p);
  p.specBandSet = p.specBandSet || [];
  const hz = (f) => (f >= 1000 ? `${+(f / 1000).toFixed(1)}k` : `${Math.round(f)}`);
  const bands = Array.from({ length: count }, (_, i) => {
    const set = (p.specBandSet[i] = p.specBandSet[i] || { on: true, attackDb: 0, sustainDb: 0 });
    const tick = make('input', { type: 'checkbox', checked: set.on !== false });
    tick.onchange = () => { set.on = tick.checked; changed(false); };
    const [lo, hi] = Blocks.hitBandRange(i, count);
    return make('div', { className: 'hitBand' },
      make('label', { className: 'check', title: 'Off: this range is left as it is' }, tick, ` ${hz(lo)}–${hz(hi)} Hz`),
      slide(set, 'attackDb', 'Attack +', -18, 18, 0.5, 0, ' dB', 'Added to Attack in this band'),
      slide(set, 'sustainDb', 'Sustain +', -18, 18, 0.5, 0, ' dB', 'Added to Sustain in this band'));
  });
  body.prepend(head, from);
  body.append(
    make('small', { textContent: 'Round each hit: Attack turns the frequencies that jump, Sustain the rest. Nothing else is touched.' }),
    slide(p, 'specBefore', 'Before', 0, 200, 1, Blocks.HIT_DEFAULTS.specBefore, ' ms', 'How far ahead of a hit it starts'),
    slide(p, 'specAfter', 'After', 0, 1000, 1, Blocks.HIT_DEFAULTS.specAfter, ' ms', 'How long past a hit it stays'),
    slide(p, 'specAttack', 'Attack time', 0, 200, 0.5, Blocks.HIT_DEFAULTS.specAttack, ' ms', 'Fade in, ahead of Before'),
    slide(p, 'specRelease', 'Release time', 0, 1000, 1, Blocks.HIT_DEFAULTS.specRelease, ' ms', 'Fade out, after After'),
    buttons('Block', 'Shorter: tighter hits. Longer: finer in frequency, but more smeared.', [['256', 0], ['512', 1], ['1024', 2], ['2048', 3]], p.specBlock ?? 1, (v) => { p.specBlock = v; }),
    buttons('Bands', 'How many spectral block ranges have their own settings', [1, 2, 3, 4, 5, 6, 7, 8].map((i) => [String(i), i]), count, (v) => { p.specBands = v; }),
    ...bands);
}

// The transient designer's pitch envelope: across is the length of a hit, up is how many semitones
// the added thump (and the pitched copy of the hit) are above or below their own pitch. Click to add
// a point, drag one to move it, double-click (or right-click) one to take it away.
function pitchEnvelope(fx) {
  const canvas = make('canvas', { className: 'pitchEnv', title: 'Pitch over the length of a hit (semitones). Click to add a point, drag to move it, double-click to remove it.' });
  const RANGE = 36;
  fx.params.pitchEnv = fx.params.pitchEnv || [[0, 24], [0.2, 0], [1, 0]];
  const points = () => fx.params.pitchEnv;
  const place = (e) => { const b = canvas.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), Math.round(Math.max(-RANGE, Math.min(RANGE, (0.5 - (e.clientY - b.top) / b.height) * 2 * RANGE)))]; };
  const paint = () => {
    if (!canvas.isConnected) return;
    const { g, w, h, ratio } = fit(canvas), Y = (s) => h / 2 - (s / RANGE) * (h / 2 - 4 * ratio);
    g.fillStyle = '#15171b';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#2a2f38';
    for (const s of [-24, -12, 0, 12, 24]) g.fillRect(0, Y(s), w, s ? ratio : 2 * ratio);
    g.fillStyle = '#6b7380';
    g.font = `${10 * ratio}px system-ui`;
    for (const s of [-24, 0, 24]) g.fillText(`${s > 0 ? '+' : ''}${s}`, 3 * ratio, Y(s) - 2 * ratio);
    const list = points().slice().sort((a, b) => a[0] - b[0]);
    g.strokeStyle = '#ffd23c';
    g.lineWidth = 2 * ratio;
    g.beginPath();
    for (let x = 0; x <= 120; x++) { const v = DSP.curveAt ? null : null; void v; const at = x / 120; let s = list[0] ? list[0][1] : 0; for (let i = 1; i < list.length; i++) if (at >= list[i - 1][0]) { const [a, va] = list[i - 1], [b, vb] = list[i]; s = at >= b ? vb : va + ((vb - va) * (at - a)) / Math.max(1e-9, b - a); } if (x) g.lineTo(at * w, Y(s)); else g.moveTo(0, Y(s)); }
    g.stroke();
    g.fillStyle = '#ffd23c';
    for (const [t, s] of list) { g.beginPath(); g.arc(t * w, Y(s), 4 * ratio, 0, 2 * Math.PI); g.fill(); }
    g.fillStyle = '#98a0ab';
    g.fillText(`hit length ${fx.params.hitMs} ms`, w - 90 * ratio, h - 4 * ratio);
  };
  const near = (e) => {
    const b = canvas.getBoundingClientRect();
    return points().findIndex(([t, s]) => Math.hypot(t * b.width - (e.clientX - b.left), (0.5 - s / (2 * RANGE)) * b.height - (e.clientY - b.top)) < 9);
  };
  canvas.onpointerdown = (down) => {
    down.preventDefault();
    let i = near(down);
    if (down.button === 2) { if (i >= 0 && points().length > 1) { points().splice(i, 1); audioChanged(); paint(); } return; }
    canvas.setPointerCapture(down.pointerId);
    if (i < 0) { points().push(place(down)); i = points().length - 1; }
    const move = (e) => { points()[i] = place(e); audioChanged(); paint(); };
    move(down);
    canvas.onpointermove = move;
    canvas.onpointerup = canvas.onpointercancel = () => { canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null; };
  };
  canvas.ondblclick = (e) => { const i = near(e); if (i >= 0 && points().length > 1) { points().splice(i, 1); audioChanged(); paint(); } };
  canvas.oncontextmenu = (e) => e.preventDefault();
  trashPads.add({ canvas, paint });
  requestAnimationFrame(paint);
  return make('div', { className: 'pitchTop' }, make('small', { textContent: 'Pitch envelope of the hit (drawn per hit marker)' }), canvas);
}

// The flanger's delay can follow the notes of a MIDI track: each note's pitch becomes a delay time (its
// period, 1 / frequency), so with feedback the flanger rings at the pitch of the notes played.
function flangerFollow(track, fx) {
  const p = fx.params, tuned = fx.type !== 'flanger';
  const from = make('select', { title: tuned ? 'A MIDI track whose notes it is tuned to' : 'A MIDI track whose notes set the delay time' });
  from.add(new Option(tuned ? 'Off: use the tuning above' : 'Off: use the delay time above', 0));
  for (const t of state.tracks) if (t.midi && t.instrument !== 'Drum kit' && !(t.instrument === 'Sampler' && t.sample && (t.sample.slices || t.sample.slicing === 'pads'))) from.add(new Option(t.name, t.id));
  from.value = p.followTrack || 0;
  const octave = make('select', { title: 'Shift the pitch it rings at' });
  for (let o = -2; o <= 3; o++) octave.add(new Option(o ? `${o > 0 ? '+' : ''}${o} octave${Math.abs(o) > 1 ? 's' : ''}` : 'Same pitch', o));
  octave.value = p.followOctave || 0;
  const hold = make('input', { type: 'checkbox', checked: p.followHold !== 0 });
  const marked = make('input', { type: 'checkbox', checked: p.followMarked === 1 });
  marked.onchange = () => { p.followMarked = marked.checked ? 1 : 0; audioChanged(); };
  const changed = () => { audioChanged(); };
  from.onchange = () => { p.followTrack = Number(from.value); chainChanged(); };
  octave.onchange = () => { p.followOctave = Number(octave.value); changed(); };
  hold.onchange = () => { p.followHold = hold.checked ? 1 : 0; changed(); };
  const picked = Number(p.followTrack) > 0;
  return make('div', { className: 'flangeFollow' }, make('label', { title: tuned ? 'It rings at the notes being played, chords included' : 'Each note sets the delay to the length of one cycle of its pitch' }, 'Follow the notes of ', from),
    ...(picked ? [make('label', {}, 'Rings ', octave), make('label', { title: 'When no note is sounding, the last one goes on' }, hold, 'Hold the last note'),
      make('label', { title: 'Only the notes marked with the Flanger button on the piano roll count' }, marked, 'Only notes marked on the roll'),
      make('small', { textContent: tuned ? 'Every note being played has a voice of its own, up to eight, with the chord above added to each.' : 'The delay time follows the notes while they play. Turn the feedback up to hear the pitch.' })] : []));
}

// Trash's waveshape: what comes out (up) for each level that goes in (across), after the drive. The
// line is the shape in use; drag across it to draw your own (the shape you started from is copied
// first, so you reshape it). The faint diagonal is no change at all.
const trashPads = new Set(); // the pictures drawn again as the other settings move
setInterval(() => { for (const pad of trashPads) { if (pad.canvas.isConnected) pad.paint(); else trashPads.delete(pad); } }, 150);
function trashShape(track, fx) {
  const canvas = make('canvas', { className: 'trashShape', title: 'The waveshape: input level across, output level up. Drag on it to draw your own shape.' });
  const p = fx.params, custom = () => Math.round(p.shape) === DSP.TRASH_CUSTOM;
  const table = () => (custom() && p.curve ? p.curve : DSP.trashCurve(p.shape, p.style ?? 0.5));
  const paint = () => {
    if (!canvas.isConnected) return;
    const { g, w, h, ratio } = fit(canvas), pad = 6 * ratio, X = (u) => pad + ((u + 1) / 2) * (w - 2 * pad), Y = (v) => h / 2 - (Math.max(-1.3, Math.min(1.3, v)) / 1.3) * (h / 2 - pad);
    g.fillStyle = '#15171b';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#2a2f38';
    g.fillRect(0, h / 2, w, ratio);
    g.fillRect(w / 2, 0, ratio, h);
    for (const f of [-0.5, 0.5]) { g.fillRect(X(f), 0, ratio, h); g.fillRect(0, Y(f), w, ratio); }
    g.strokeStyle = '#3a404a';
    g.setLineDash([4 * ratio, 4 * ratio]);
    g.beginPath(); g.moveTo(X(-1), Y(-1)); g.lineTo(X(1), Y(1)); g.stroke();
    g.setLineDash([]);
    const t = table();
    g.strokeStyle = custom() ? '#ffd23c' : '#4cc2ff';
    g.lineWidth = 2 * ratio;
    g.beginPath();
    for (let x = 0; x <= 160; x++) { const u = -1 + (2 * x) / 160, v = custom() ? DSP.curveRead(t, u) : DSP.curveRead(t, u); if (x) g.lineTo(X(u), Y(v)); else g.moveTo(X(u), Y(v)); }
    g.stroke();
    if (custom()) { g.fillStyle = '#ffd23c'; t.forEach((v, i) => { g.beginPath(); g.arc(X(-1 + (2 * i) / (t.length - 1)), Y(v), 2.5 * ratio, 0, 2 * Math.PI); g.fill(); }); }
  };
  const toCustom = () => { if (!custom()) { p.curve = DSP.trashCurve(p.shape, p.style ?? 0.5); p.shape = DSP.TRASH_CUSTOM; } };
  canvas.onpointerdown = (down) => {
    down.preventDefault();
    canvas.setPointerCapture(down.pointerId);
    toCustom();
    let before = null;
    const put = (e) => {
      const box = canvas.getBoundingClientRect(), n = p.curve.length, pad = 6;
      const at = (e.clientX - box.left - pad) / (box.width - 2 * pad), value = -((e.clientY - box.top - box.height / 2) / (box.height / 2 - pad)) * 1.3;
      const i = Math.max(0, Math.min(n - 1, Math.round(at * (n - 1)))), v = Math.round(Math.max(-1.3, Math.min(1.3, value)) * 1000) / 1000;
      // Points skipped by a quick drag are filled in along the way.
      const from = before === null ? i : before.i;
      for (let k = Math.min(from, i); k <= Math.max(from, i); k++) {
        const f = from === i ? 1 : (k - from) / (i - from);
        p.curve[k] = Math.round(((before ? before.v : v) + (v - (before ? before.v : v)) * f) * 1000) / 1000;
      }
      before = { i, v };
      audioChanged();
      paint();
    };
    put(down);
    canvas.onpointermove = put;
    canvas.onpointerup = canvas.onpointercancel = () => { canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null; chainChanged(); };
  };
  const tidy = (title, run) => make('button', { textContent: title, onclick: () => { toCustom(); run(p.curve); audioChanged(); chainChanged(); } });
  const mirror = tidy('Mirror', (c) => { for (let i = 0; i < c.length / 2; i++) c[i] = -c[c.length - 1 - i]; });
  mirror.title = 'Makes the left half the upside-down mirror of the right, for odd harmonics only';
  const smooth = tidy('Smooth', (c) => { const o = c.slice(); for (let i = 1; i < c.length - 1; i++) c[i] = Math.round(((o[i - 1] + 2 * o[i] + o[i + 1]) / 4) * 1000) / 1000; });
  const straight = tidy('Straight', (c) => { for (let i = 0; i < c.length; i++) c[i] = Math.round((-1 + (2 * i) / (c.length - 1)) * 1000) / 1000; });
  trashPads.add({ canvas, paint });
  requestAnimationFrame(paint);
  return make('div', { className: 'trashTop' }, canvas, make('div', { className: 'trashTools' }, mirror, smooth, straight, make('small', { textContent: 'Drag on the graph to draw a shape' })));
}

// The flanger's pad: delay time across (a log scale), feedback up, and the ＋/− that turns the
// feedback over (＋ rings brightly, − is hollow and metallic). Dragging it sets both at once.
const FLANGE_DELAY = [0.1, 20];
function flangerPad(track, fx) {
  const pad = make('canvas', { className: 'flangePad', title: 'Drag: delay time across, feedback up' });
  const sign = make('button', { className: 'flangeSign', title: 'Polarity of the feedback: ＋ or −' });
  const showSign = () => { sign.textContent = fx.params.negative ? '−' : '＋'; };
  showSign();
  sign.onclick = () => { fx.params.negative = fx.params.negative ? 0 : 1; showSign(); audioChanged(); draw(); };
  const logRange = Math.log(FLANGE_DELAY[1] / FLANGE_DELAY[0]);
  const xOf2 = (ms) => Math.log(ms / FLANGE_DELAY[0]) / logRange, msOf = (x) => FLANGE_DELAY[0] * Math.exp(x * logRange);
  const paint = () => {
    if (!pad.isConnected) return;
    const { g, w, h, ratio } = fit(pad);
    g.fillStyle = '#15171b';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#2a2f38';
    for (const f of [0.25, 0.5, 0.75]) { g.fillRect(f * w, 0, 1, h); g.fillRect(0, f * h, w, 1); }
    const x = xOf2(fx.params.delayMs) * w, y = (1 - fx.params.feedback / 0.95) * h;
    g.strokeStyle = fx.params.negative ? '#6ac7ff' : '#ffd23c';
    g.lineWidth = 2.5 * ratio;
    g.beginPath();
    g.arc(x, y, 7 * ratio, 0, 2 * Math.PI);
    g.stroke();
  };
  const heard = () => audioChanged(); // once a frame, however fast the mouse reports
  const set = (e) => {
    const box = pad.getBoundingClientRect();
    const fxn = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)), fyn = Math.min(1, Math.max(0, 1 - (e.clientY - box.top) / box.height));
    fx.params.delayMs = Math.round(msOf(fxn) * 20) / 20;
    fx.params.feedback = Math.round(fyn * 0.95 * 100) / 100;
    if (typeof recordAuto === 'function') { recordAuto(track, fx, 'delayMs', fx.params.delayMs); recordAuto(track, fx, 'feedback', fx.params.feedback); }
    paint();
    Frame.ask(heard);
  };
  pad.onpointerdown = (e) => {
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    set(e);
    pad.onpointermove = set;
    pad.onpointerup = () => { pad.onpointermove = pad.onpointerup = null; if (typeof endRecording === 'function') endRecording(); chainChanged(); }; // the sliders follow
  };
  requestAnimationFrame(paint);
  return make('div', { className: 'flangeTop' }, pad, make('div', { className: 'flangeLabels' }, make('span', { textContent: 'Delay time →' }), make('span', { textContent: '↑ Feedback' }), sign));
}

// The frequencies are easier typed than found on a slider.
function typedControls(body, fx) {
  [...body.querySelectorAll('input[type=range]')].forEach((slider, i) => {
    const [key, , min, max, step, start, unit] = Engine.FX[fx.type].controls[i];
    const box = make('input', { type: 'number', min, max, step, value: fx.params[key] });
    box.knobDefault = start;
    box.dataset.live = '';
    box.onchange = () => {
      fx.params[key] = Math.max(min, Math.min(max, Number(box.value) || 0));
      box.value = fx.params[key];
      audioChanged();
    };
    slider.nextElementSibling.textContent = unit;
    slider.replaceWith(box);
  });
}

// The tones repitched on their own, with the pitch each one goes to typed exactly.
function toneList(body, fx) {
  const tones = fx.params.tones || [];
  if (!tones.length) return;
  const list = make('div', { className: 'toneList' });
  for (const t of tones) {
    const by = DSP.shiftOf(fx.params);
    const box = make('input', { type: 'number', min: 20, max: 20000, step: 0.1, value: Math.round((t.hz + by + t.move) * 10) / 10 });
    const move = () => moveTone(fx, t.hz, Math.round((Math.max(20, Math.min(20000, Number(box.value) || 0)) - t.hz - DSP.shiftOf(fx.params)) * 10) / 10);
    box.oninput = () => { if (!box.classList.contains('typing') && document.activeElement !== box) move(); }; // (the knob turning)
    box.onchange = () => { move(); showChain(); };
    const back = make('button', { textContent: '×', title: 'Put this tone back with the others' });
    back.onclick = () => { moveTone(fx, t.hz, 0); showChain(); };
    list.append(make('label', {}, `${t.hz.toFixed(1)} Hz →`, box, back));
  }
  const all = make('button', { textContent: 'Reset all tones' });
  all.onclick = () => { fx.params.tones = []; audioChanged(); showChain(); };
  list.append(all);
  body.append(list);
}

let vstList = null; // the plugins the helper found
const vstInfo = new Map(); // plugin id -> its parameters

// Choosing a plugin and setting it up. Only the page served by the helper can reach it.
function vstControls(body, fx) {
  const note = make('small', { textContent: 'Looking for your plugins…' });
  body.append(note);
  const absent = () => {
    note.textContent = 'To use VSTs, run  python vsthost/vsthost.py  in the app\'s folder and open the address it shows (http://127.0.0.1:8766/). See vsthost/README.md.';
  };
  const changed = () => audioChanged();
  // A plugin playing live hears a knob as it is moved, before the export's copy is worked out.
  const turn = (key, v) => { fx.params.values = { ...fx.params.values, [key]: v }; syncPlugins(); };
  const shown = new Map(); // parameter -> shows its value, as the plugin's window changes it
  const setting = (p) => {
    const value = fx.params.values[p.key] ?? p.value;
    const keep = (v) => { fx.params.values = { ...fx.params.values, [p.key]: v }; changed(); };
    if (p.type === 'bool') {
      const tick = make('input', { type: 'checkbox', checked: !!value });
      tick.onchange = () => keep(tick.checked);
      shown.set(p.key, (v) => { tick.checked = !!v; });
      return make('label', { className: 'check' }, tick, p.name);
    }
    if (p.type === 'choice') {
      const pick = make('select');
      for (const c of p.choices) pick.add(new Option(c, c));
      pick.value = value;
      pick.onchange = () => keep(pick.value);
      shown.set(p.key, (v) => { pick.value = v; });
      return make('label', {}, p.name, pick);
    }
    const input = make('input', { type: 'range', min: p.min ?? 0, max: p.max ?? 1, step: p.step || 'any' });
    input.value = value;
    input.knobDefault = p.default;
    const show = (v) => `${Number(Number(v).toFixed(2))} ${p.unit || ''}`;
    const output = make('output', { textContent: show(value) });
    input.oninput = () => { output.textContent = show(input.value); turn(p.key, Number(input.value)); };
    input.onchange = () => keep(Number(input.value)); // the export's copy is worked out when let go
    shown.set(p.key, (v) => { input.value = v; output.textContent = show(v); });
    return make('label', {}, p.name, input, output);
  };
  const fill = async () => {
    if (!window.VST) return absent();
    vstList = vstList || await VST.list();
    if (!vstList.length) { note.textContent = 'No VST3 plugins were found on this computer.'; return; }
    const pick = make('select');
    pick.add(new Option('Choose a plugin…', ''));
    for (const p of vstList) pick.add(new Option(p.name, p.id));
    pick.value = fx.params.id;
    pick.onchange = () => {
      fx.params = { id: pick.value, name: pick.value ? pick.selectedOptions[0].text : '', values: {} };
      chainChanged();
    };
    note.replaceWith(make('label', {}, 'Plugin', pick));
    if (!fx.params.id) return;
    if (!vstInfo.has(fx.params.id)) vstInfo.set(fx.params.id, await VST.params(fx.params.id));
    const open = make('button', { textContent: 'Open the plugin window' });
    open.onclick = async () => {
      open.disabled = true;
      try {
        // The window of the copy that is playing, so that what is changed in it is heard at once.
        fx.params.values = VSTLive.has(fx.id) ? await VSTLive.editor(fx.id, (values) => {
          fx.params.values = values;
          for (const [key, v] of Object.entries(values)) shown.get(key)?.(v);
          VSTLive.adopt(fx.id, values);
        }) : (await VST.editor(fx.params.id, fx.params.values)).params;
        chainChanged();
      } catch (e) {
        status(e.message);
        open.disabled = false;
      }
    };
    body.append(open, ...vstInfo.get(fx.params.id).params.map(setting));
    const trouble = VSTLive.status(fx.id);
    if (trouble) body.append(make('small', { textContent: trouble }));
  };
  fill().catch((e) => { absent(); if (location.port === '8766') note.textContent = e.message; });
}

// Which tracks this one turns down, and whether by its hits or by its level. The tracks are picked
// from a dropdown list; it stays open while ticking, even though the chain is drawn again.
let duckListOpen = false;
function duckControls(body, track, fx) {
  const tick = (text, checked, change) => {
    const input = make('input', { type: 'checkbox', checked });
    input.onchange = () => { change(input.checked); chainChanged(); };
    return make('label', { className: 'check' }, input, text);
  };
  const others = state.tracks.filter((t) => t !== track);
  // Sliders that don't apply to the switches as they stand are greyed.
  const sliders = [...body.querySelectorAll('input[type=range]')];
  const slider = (key) => sliders[Engine.FX.duck.controls.findIndex((c) => c[0] === key)];
  slider('thresholdDb').disabled = !fx.params.useThreshold;
  slider('widthOct').disabled = !fx.params.bandOnly;
  // A frequency is easier typed than found on a slider.
  const hz = make('input', { type: 'number', min: 20, max: 16000, value: fx.params.freqHz, disabled: !fx.params.bandOnly });
  hz.dataset.live = '';
  hz.onchange = () => { fx.params.freqHz = Math.max(20, Math.min(16000, Number(hz.value) || 100)); hz.value = fx.params.freqHz; audioChanged(); };
  slider('freqHz').nextElementSibling.textContent = 'Hz';
  slider('freqHz').replaceWith(hz);
  const chosen = others.filter((t) => fx.params.targets.includes(t.id)).map((t) => t.name);
  const list = make('details', { className: 'pick', open: duckListOpen && !!others.length },
    make('summary', { textContent: chosen.length ? chosen.join(', ') : 'Choose tracks to duck…', title: 'The tracks this one turns down' }),
    make('div', { className: 'list' }, ...others.map((t) => tick(t.name, fx.params.targets.includes(t.id), (on) => {
      duckListOpen = true;
      fx.params.targets = on ? [...fx.params.targets, t.id] : fx.params.targets.filter((i) => i !== t.id);
    }))));
  list.ontoggle = () => { duckListOpen = list.open; };
  body.prepend(
    make('small', { textContent: others.length ? 'Duck these tracks when this one sounds:' : 'Add another track for this one to duck.' }),
    ...(others.length ? [list] : []),
    tick('Transient trigger (duck at each hit)', fx.params.transient, (on) => { fx.params.transient = on; }),
    tick('Volume threshold (only above the level)', fx.params.useThreshold, (on) => { fx.params.useThreshold = on; }),
    tick('Only duck one frequency band', fx.params.bandOnly, (on) => { fx.params.bandOnly = on; }));
}

function openGraph(fx) {
  openedEq = fx;
  largeView(true);
}

function showChain() {
  // The master has a chain of its own, ahead of its devices.
  const box = $('chain'), track = state.selected || state.masterTrack;
  showEq();
  if (typeof parkBandControls === 'function') parkBandControls();
  if (typeof showMapButton === 'function') showMapButton();
  if (typeof mapDevice === 'function' && mapOpen && !state.tracks.length) { mapOpen = false; showMapButton(); }
  if (typeof mapDevice === 'function' && mapOpen) { box.replaceChildren(mapDevice()); return; }
  const add = AddMenu.effectButton('+ Add effect…', Engine.FX, (type) => {
    const fx = newEffect(type);
    track.fx.push(fx);
    chainChanged();
    if (fx.type === 'graph') openGraph(fx);
  });
  box.replaceChildren(
    ...(track.midi ? [...[MidiTools.device(track)].filter(Boolean), Object.assign(FxGroup.foldable(typeof FloatWin !== 'undefined' ? FloatWin.instrumentCard(instrumentDevice(track), track) : instrumentDevice(track), track, 'instFolded'), { meterOf: { view: track } }), ...(track.instrument === 'Sampler' && track.sample && padded(track.sample) && !track.instFolded ? [PadUI.device(track)] : [])] : (track !== state.masterTrack && track.audio && track.audio[0].length > 1 ? [notesDevice(track), DrumUI.fitDevice(track)] : [])),
    // (A folded instrument takes everything of its own in with it: its sounds and their effects too.)
    ...(subsFor(track) && !(track.midi && track.instFolded) ? subsDevices(track) : []),
    ...FxGroup.arrange(track, track.fx.map((fx, i) => effectDevice(track, fx, i))),
    make('section', { className: 'device add' },
      make('div', { className: 'title', textContent: 'Add to the chain' }),
      make('div', { className: 'body' }, add, make('small', {
        textContent: track === state.masterTrack
          ? 'The whole mix goes through this chain from left to right, then on to the master devices.'
          : 'Sound goes through the chain from left to right, then into the mix, where the master devices work on it.',
      }))));
}

// ----------------------------------------------------------------- notes from a recording
// An audio track is broken into the notes it holds: a MIDI track is made whose notes are those, on the
// piano roll. Move a note up or down to retune it, drag its end to stretch it, delete it, copy it. A
// note that is not touched plays exactly what was recorded.
const noteSettings = { voices: 4, sensitivity: 0.5, minMs: 80 };
const NOTE_DEFAULTS = { ...noteSettings };

function notesDevice(track) {
  const slider = (key, label, min, max, step, unit = '') => {
    const input = make('input', { type: 'range', min, max, step, value: noteSettings[key] });
    const out = make('output', { textContent: `${noteSettings[key]}${unit}` });
    input.knobDefault = NOTE_DEFAULTS[key];
    input.oninput = () => { noteSettings[key] = Number(input.value); out.textContent = `${noteSettings[key]}${unit}`; };
    return make('label', {}, label, input, out);
  };
  const go = make('button', { textContent: 'Break into notes', title: 'Makes a MIDI track from the notes in this recording, to edit on the piano roll' });
  go.onclick = () => { go.disabled = true; status('Looking for the notes…'); setTimeout(() => { try { addNoteTrack(track); } finally { go.disabled = false; } }, 30); };
  const drums = make('button', { textContent: 'Convert to drum sampler', title: 'Finds the transients, slices there and puts the slices on pads. Right-click a clip to do just that clip.', onclick: () => toDrumSampler(track) });
  return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Notes in this recording' }),
    make('div', { className: 'body' }, drums, slider('voices', 'Notes at once', 1, 8, 1), slider('sensitivity', 'Sensitivity', 0, 1, 0.05), slider('minMs', 'Shortest note', 40, 400, 10, ' ms'), go,
      make('small', { textContent: 'Finds the notes (chords too) and puts them on a new MIDI track. Breath, noise and hits stay as they were.' })));
}

// An audio clip (or, with none given, the whole of an audio track) on a new sampler, cut at its
// transients, a pad for each piece, with notes that play them back where they were.
function toDrumSampler(source, clip) {
  const audio = clip ? clip.src.map((ch) => ch.subarray(clip.from, clip.from + clip.len)) : source.audio;
  let data = DSP.mono(audio), first = 0, last = data.length;
  while (first < last && Math.abs(data[first]) < 1e-4) first++;
  while (last > first && Math.abs(data[last - 1]) < 1e-4) last--;
  if (last - first < 256) { status('There is no sound there to slice.'); return; }
  data = data.slice(first, last);
  const sr = state.sr, at = (clip ? clip.at : 0) + source.offset + first; // where it starts in the song
  const name = (clip && clip.name) || source.name;
  const sample = { data, sr, name, root: 60, start: 0, end: 1, attack: 0.001, release: 0.02, gainDb: 0, mode: 'once', slicing: 'hits' };
  cut(sample);
  addMidiTrack();
  const track = state.selected;
  track.name = `Drums from ${name}`.slice(0, 30);
  track.instrument = 'Sampler';
  track.sample = sample;
  const { bpm, offset } = grid(), beats = (samples) => (samples / sr) * (bpm / 60);
  const start = beats(at) - beats(offset * sr);
  track.notes = sample.slices.slice(0, -1).map((from, i) => ({
    pitch: Midi.SLICE_BASE + i, start: Math.max(0, start + beats(from * data.length)), length: beats((sample.slices[i + 1] - from) * data.length),
  }));
  // The original would play on top of the pads; with other clips on its track it is left to you.
  const alone = !clip || (source.clips || []).length <= 1;
  if (alone) source.mute = true;
  notesChanged(track);
  lanes();
  showChain();
  showRoll();
  status(`${sample.slices.length - 1} slices on pads.${alone ? ' The audio track is muted.' : ' Mute or delete the clip to hear only the pads.'}`);
}

function addNoteTrack(source) {
  const sr = state.sr, began = performance.now();
  const data = DSP.mono(source.audio), found = Notes.analyse(data, sr, noteSettings);
  if (!found.notes.length) { status('No notes found: try more sensitivity or a shorter shortest note.'); return; }
  const { bpm, offset } = grid(), beat = 60 / bpm, shiftSec = (source.offset || 0) / sr - offset;
  const nominal = (n) => (n.u0 * Notes.HOP - Notes.HOP / 2) / sr + shiftSec;
  const lowest = Math.min(shiftSec, ...found.notes.map(nominal)) / beat, push = lowest < 0 ? Math.ceil(-lowest) : 0;
  const notes = found.notes.map((n) => {
    const whole = Math.round(n.pitch);
    return { pitch: whole, fine: Math.round((n.pitch - whole) * 1000) / 1000, start: nominal(n) / beat + push, length: ((n.u1 - n.u0 + 1) * Notes.HOP) / sr / beat, src: n.id };
  });
  const number = state.tracks.filter((t) => t.midi).length + 1;
  const sample = { sr, notes: found.notes, residual: found.residual, residualAt: shiftSec / beat + push, residualDb: 0, keepResidual: true, formant: false, gainDb: 0 };
  const track = { ...newTrack(`${source.name} notes`, [new Float32Array(1)]), midi: true, notes, instrument: 'Note edit', sample };
  source.mute = true; // the notes (and the leftover sound) are the recording now
  state.tracks.push(track);
  renderMidi(track);
  state.stale = false;
  if (state.mode !== 'multi') setMode('multi');
  else { lanes(); changed(false); }
  select(track);
  status(`${found.notes.length} notes found (${Math.round(performance.now() - began)} ms).`);
}

function noteEditDevice(track) {
  const sample = track.sample;
  const tick = (key, label, title, rerender = true, off = false) => {
    const box = make('input', { type: 'checkbox', checked: off ? sample[key] === true : sample[key] !== false });
    box.onchange = () => { sample[key] = box.checked; if (rerender) { renderMidi(track); heard(); } };
    return make('label', { title }, box, label);
  };
  const level = make('input', { type: 'range', min: -36, max: 6, step: 0.5, value: sample.residualDb || 0 });
  level.oninput = () => { sample.residualDb = Number(level.value); instrumentMoved(track); };
  level.onchange = () => { renderMidi(track); heard(); };
  return make('section', { className: 'device sampler' }, make('div', { className: 'title', textContent: 'Sample notes' }),
    make('div', { className: 'body' },
      make('small', { textContent: `${sample.notes.length} notes found in the recording. Move a note up or down to change its pitch, drag its end to stretch it, delete it to take it out. Notes you leave alone play as recorded.` }),
      tick('formant', 'Keep the tone colour (formants) when a note moves', 'For voices and instruments with a body: the strength of each harmonic is read from the original sound at its new frequency. Leave it off for basses and synths, where the whole sound should move with the note', true, true),
      tick('keepResidual', 'Leftover sound (breath, noise, hits)', 'Everything that is not a note, left where it was'),
      make('label', {}, 'Leftover level ', level)));
}

// ------------------------------------------------- tracks under a drum kit or sliced sampler
// Each slice, pad or drum has a track of its own under the instrument: `track.subs[pitch].fx` is a
// chain that only that sound goes through, before the track's own chain. They are made when the
// notes are played into the track's audio (renderMidi), so they are heard everywhere the track is.

const subsFor = (track) => track.midi && (track.instrument === 'Drum kit' || track.instrument === 'Eight drum' || track.instrument === 'Note edit' || (track.instrument === 'Sampler' && !!track.sample && !!(track.sample.slices || track.sample.pads && track.sample.slicing === 'pads')));
const subFx = (track, key) => ((track.subs || {})[key] || { fx: [] }).fx;
const subHasFx = (track) => Object.values(track.subs || {}).some((s) => s.fx.some((f) => f.on && !Engine.FX[f.type]?.looks));
// A sound under an instrument is known by a key: its pitch (a drum, slice or pad), or which note of the recording it is.
const subKeyOf = (track, note) => (track.instrument === 'Note edit' ? `n${note.src}` : String(note.pitch));
const noteLabel = (src) => `${noteName2(Math.round(src.pitch))} · ${((src.u0 * Notes.HOP) / (state.sr || 48000)).toFixed(2)} s`;
function subLabel(track, key) {
  if (track.instrument === 'Note edit') { const src = (track.sample.notes || []).find((s) => `n${s.id}` === key); return src ? noteLabel(src) : key; }
  return rowName(track, Number(key));
}
// The sounds listed: every row for a drum kit or slicer, the notes there are for a recording.
const subEntries = (track) => (track.instrument === 'Note edit'
  ? [...new Set(track.notes.map((n) => n.src))].map((id) => `n${id}`).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
  : rollPitches(track).slice().reverse().map(String));

function subsDevices(track) {
  track.subs = track.subs || {};
  const keys = subEntries(track), picked = track.subSel == null ? null : String(track.subSel);
  const list = make('div', { className: 'subList' });
  for (const k of keys) {
    const fx = subFx(track, k), used = fx.filter((f) => f.on).length;
    const row = make('button', { className: `subRow${k === picked ? ' picked' : ''}${used ? ' used' : ''}`, title: 'Effects for this sound only' },
      make('span', { textContent: subLabel(track, k) }), make('b', { textContent: used ? `${used} fx` : '' }));
    row.onclick = () => { track.subSel = k === track.subSel ? null : k; showChain(); };
    list.append(row);
  }
  const device = make('section', { className: 'device subs' }, make('div', { className: 'title', textContent: track.instrument === 'Note edit' ? 'Notes' : 'Tracks in this instrument' }),
    make('div', { className: 'body' }, list, make('small', { textContent: 'Pick one to give that sound effects of its own. The chain to the right is the whole instrument.' })));
  // (The drum machine's card has a row for each sound: no list beside it.)
  const listed = BeatUI.compactFor(track) ? [] : [device];
  if (picked === null || !keys.includes(picked)) return listed;
  const sub = track.subs[picked] = track.subs[picked] || { fx: [] };
  const view = { fx: sub.fx, owner: track, key: picked, name: subLabel(track, picked) };
  const add = AddMenu.effectButton(`+ Add effect to ${view.name}…`, Engine.FX, (type) => { sub.fx.push(newEffect(type)); chainChanged(); }, ['map', 'bandsplit', 'duck']);
  return [...listed, ...FxGroup.arrange(view, sub.fx.map((fx, i) => { const d = effectDevice(view, fx, i); d.classList.add('subFx'); return d; })),
    make('section', { className: 'device add subFx' }, make('div', { className: 'title', textContent: `Effects for ${view.name}` }), make('div', { className: 'body' }, add))];
}

// A change on a sound's own chain is worked into the track's audio soon after.
let subTimer = null, subBusy = false;
function subsTouched() {
  const track = state.selected;
  if (!track || !track.midi || track.subSel === null || track.subSel === undefined || !subHasFx(track)) return;
  subsSchedule(track);
}
function subsSchedule(track) {
  if (subBusy || !subHasFx(track)) return;
  clearTimeout(subTimer);
  subTimer = setTimeout(() => {
    if (!state.tracks.includes(track)) return;
    subBusy = true;
    const before = track.audio;
    try { renderMidi(track); if (track.audio !== before) audioChanged(); } finally { subBusy = false; }
  }, 120);
}

// Taking hold of a note of a slice or drum makes that sound the one shown in the sampler and under
// the instrument, so its settings and effects are the ones to edit.
function activateSound(track, note) {
  if (!subsFor(track)) return;
  const key = subKeyOf(track, note), i = note.pitch - Midi.SLICE_BASE, sample = track.sample;
  const sameSlice = track.instrument !== 'Sampler' || !sample || (sample.sel || 0) === i;
  if (track.subSel === key && sameSlice) return;
  track.subSel = key;
  if (track.instrument === 'Sampler' && sample && i >= 0) sample.sel = i;
  showChain();
}

// The notes as the channels of a track: the sounds with effects of their own are made apart, put
// through those effects, and mixed back in. Long reverbs take seconds to work out, so this is done
// out of the way: the dry notes a slice at a time, the effects in a worker of their own, and what has
// not changed is kept. The old sound stays till the new one is ready.
const subCache = new WeakMap(); // track -> { parts: key -> { sig, audio }, sig, out, job, line }
let subEngine = null;
const arrayIds = new WeakMap();
let arrayCount = 0;
const subStamp = (value) => JSON.stringify(value, (k, v) => (ArrayBuffer.isView(v) ? `a${arrayIds.get(v) || (arrayIds.set(v, ++arrayCount), arrayCount)}` : v));

// The parts of an instrument's sound that some notes are played from, so that a knob turned on one
// drum or pad does not have the others worked out again.
function soundFor(track, sound, notes) {
  const used = new Set(notes.map((n) => n.pitch - (track.instrument === 'Eight drum' ? BeatSynth.BASE : Midi.SLICE_BASE)));
  if (track.instrument === 'Eight drum') {
    return { ...sound, channels: sound.channels.map((c, i) => (used.has(i) ? c : null)), seq: sound.seq?.patterns.map((p) => p.sounds && [...used].map((i) => p.sounds[i])) };
  }
  if (track.instrument === 'Sampler' && sound?.pads) return { ...sound, sel: 0, seq: 0, pads: sound.pads.map((p, i) => (used.has(i) ? p : null)) };
  return sound;
}

function mixParts(groups, parts, length) {
  let mix = null;
  for (const g of groups) {
    const part = parts.get(g.key).audio;
    if (!mix) { mix = part; continue; }
    const count = Math.max(mix.length, part.length), sum = [];
    for (let c = 0; c < count; c++) {
      const a = mix[Math.min(c, mix.length - 1)], b = part[Math.min(c, part.length - 1)], out = new Float32Array(length);
      for (let i = 0; i < length; i++) out[i] = (i < a.length ? a[i] : 0) + (i < b.length ? b[i] : 0);
      sum.push(out);
    }
    mix = sum;
  }
  return mix;
}

// A part's effects: in the worker, but for plug-ins, ducking and wired maps, which stay in the page.
async function subEffects(dry, fx, onsets) {
  const here = () => Engine.applyChain(DSP, dry, state.sr, fx, onsets);
  if (fx.some((f) => f.type === 'vst' || f.type === 'duck' || f.type === 'map')) return here();
  subEngine = subEngine || Engine.start(DSP);
  try { return await subEngine('chain', { track: dry, sr: state.sr, fx, onsets }); }
  catch (e) { console.warn(e); return here(); }
}

function renderSubs(track, bpm, offset, length) {
  const sound = soundOf(track), noteEdit = track.instrument === 'Note edit';
  const drive = noteEdit || typeof ModRack === 'undefined' ? undefined : ModRack.drive(track);
  if (typeof ModRack !== 'undefined') ModRack.note(track, drive);
  const subs = subsFor(track) ? Object.entries(track.subs || {}).filter(([, s]) => s.fx.some((f) => f.on && !Engine.FX[f.type]?.looks)) : [];
  const own = new Set(subs.map(([k]) => k));
  // (The first group is everything without effects of its own; only it has a recording's leftover.)
  const groups = [{ key: '', notes: track.notes.filter((n) => !own.has(subKeyOf(track, n))), fx: [], sound }];
  for (const [key, s] of subs) {
    const notes = track.notes.filter((n) => subKeyOf(track, n) === key);
    if (notes.length) groups.push({ key, notes, fx: s.fx, sound: noteEdit ? { ...sound, keepResidual: false } : sound });
  }
  for (const g of groups) {
    g.onsets = g.notes.map((n) => Math.round(offset * state.sr + n.start * beatSamples()));
    g.sig = subStamp([g.notes, soundFor(track, g.sound, g.notes), g.fx.map(({ id, ...f }) => f), bpm, offset, length, drive, state.sr]);
  }
  const cache = subCache.get(track) || { parts: new Map(), line: Promise.resolve() };
  subCache.set(track, cache);
  const sig = groups.map((g) => g.sig).join();
  // Nothing has changed: what is there, or what is being worked out, stands.
  if (cache.sig === sig && (track.audio === cache.out || (track.waiting && track.job === cache.job))) return;
  cache.sig = sig;
  const done = (g) => cache.parts.get(g.key)?.sig === g.sig;
  const finish = () => {
    cache.out = mixParts(groups, cache.parts, length);
    setAudio(track, cache.out);
  };
  const job = cache.job = track.job = {};
  track.waiting = null;
  if (groups.every(done)) return finish();
  const work = async () => {
    for (const g of groups) {
      if (track.job !== job) return false;
      if (done(g)) continue;
      const making = Midi.work(g.notes.slice(), track.instrument, state.sr, bpm, offset, length, g.sound, drive);
      let step, since = performance.now();
      while (!(step = making.next()).done) {
        if (performance.now() - since < 8) continue;
        await nextTask();
        if (track.job !== job) return false;
        since = performance.now();
      }
      const audio = g.fx.length ? await subEffects(step.value, g.fx, g.onsets) : step.value;
      cache.parts.set(g.key, { sig: g.sig, audio, dry: step.value }); // (dry: for the level meters)
    }
    return track.job === job;
  };
  // (One at a time, so that a knob being dragged does not pile work up behind itself.)
  track.waiting = cache.line = cache.line.then(work).then((ready) => {
    if (!ready) return;
    finish();
    track.waiting = null;
    if (!state.tracks.includes(track)) return;
    subBusy = true; // (or being heard would ask for it all again)
    try { heard(); } finally { subBusy = false; }
  }).catch((e) => { console.error(e); if (track.job === job) { track.waiting = null; cache.sig = null; } });
  // A track that has never been this long needs something of the right length meanwhile.
  if (track.audio[0].length < length) setAudio(track, track.audio.map((ch) => { const a = new Float32Array(length); a.set(ch); return a; }));
}

// ----------------------------------------------------------------- MIDI tracks

const BAR = 4; // beats
const beatsToSample = (beats) => grid().offset * state.sr + beats * beatSamples();
const sampleToBeats = (sample) => (sample - grid().offset * state.sr) / beatSamples();

// Long enough for the other recordings and for the last note, in whole bars.
function midiLength(track) {
  const recorded = state.tracks.reduce((n, t) => (t.midi || t.bus ? n : clipsOf(t).reduce((m, c) => Math.max(m, c.at + c.len + Math.max(0, t.offset)), n)), 0);
  // (Its clips count too: one pulled out longer makes room after the last note.)
  const last = [...track.notes, ...(track.midiClips || [])].reduce((n, x) => Math.max(n, x.start + x.length), 0);
  const bars = Math.max(recorded ? 1 : 4, Math.ceil(last / BAR));
  return Math.max(recorded, Math.round(beatsToSample(bars * BAR)));
}

// What the instrument plays from, if it plays a recording.
const soundOf = (track) => (track.instrument === 'Granular' ? (track.granular = track.granular && track.granular.values ? track.granular : Cloud.from(track.granular))
  : track.instrument === 'Spectral' ? track.spectral : track.instrument === 'Slice sequencer' ? track.sequence
    : track.instrument === 'Morph' ? (track.morph = track.morph || Morph.fresh())
    : track.instrument === 'Paint' ? (track.paint = track.paint || Paint.fresh())
    : track.instrument === 'Resynth' ? (track.resynth = track.resynth || Resynth.fresh())
    : track.instrument === 'Eight drum' ? (track.kit = track.kit || BeatSynth.fresh())
    : track.instrument === 'Drum sound' ? (track.drum = track.drum || BeatSynth.single(BeatSynth.fresh(), 0))
    : track.instrument === 'Patch synth' ? (track.patch = track.patch || Modular.PRESETS.synth['Simple saw']()) : track.sample);

const setAudio = (track, audio) => {
  track.audio = audio;
  track.processed = audio;
};

// Play the notes into the track's audio again. A long part takes a while, so it is worked out a
// slice at a time, with `waiting` set until it is done; the old sound stays till then. (Note edit and
// sounds with effects of their own are still made in one go.)
function renderMidi(track) {
  const { bpm, offset } = grid(), length = midiLength(track);
  const grains = track.instrument === 'Granular';
  if (!grains && (track.instrument === 'Note edit' || (subsFor(track) && subHasFx(track)))) return renderSubs(track, bpm, offset, length);
  track.job = track.waiting = null; // whatever was being worked out is out of date
  // (A copy of the notes: one added or taken away meanwhile starts again, rather than upsetting this.)
  const drive = ModRack.drive(track);
  ModRack.note(track, drive);
  const notes = MidiTools.played(track);
  const job = grains ? Cloud.work(notes, soundOf(track), state.sr, bpm, offset, length, Midi.linksOf(drive))
    : Midi.work(notes.slice(), track.instrument, state.sr, bpm, offset, length, soundOf(track), drive);
  let made = null;
  const slice = () => {
    const until = performance.now() + 5;
    let step;
    do step = job.next(); while (!step.done && performance.now() < until);
    if (step.done) made = step.value;
    return step.done;
  };
  track.job = job;
  if (slice()) return setAudio(track, made);
  // A track that has never been this long needs something of the right length meanwhile.
  if (track.audio[0].length < length) {
    setAudio(track, track.audio.map((ch) => { const longer = new Float32Array(length); longer.set(ch); return longer; }));
  }
  status(grains ? 'Working out the grains…' : 'Playing the notes into the track…');
  track.waiting = (async () => {
    do await nextTask(); while (track.job === job && !slice());
    if (track.job !== job) return;
    await Peaks.prepare(made); // for its picture, a piece at a time
    if (track.job !== job) return;
    setAudio(track, made);
    track.waiting = null;
    status(grains ? 'Grains done.' : 'Done.');
    if (state.tracks.includes(track)) heard();
  })();
}

// A tempo change moves every note.
const tempoMoved = () => state.tracks.filter((t) => t.midi).forEach(renderMidi);

// A knob being turned is heard as it turns: while playing, the track is made again a few times a
// second (less often when that takes long); when stopped, a taste of it is played.
let turning = null, turnTook = 0, settling = null;
function instrumentMoved(track, taste) {
  Instruments.moved(track); // notes already sounding follow
  if (source && source.live && Instruments.playing(track)) {
    // Played from its notes: the player is told at once, and the track's picture is made again
    // when the knob has come to rest.
    updateLive();
    clearTimeout(settling);
    settling = setTimeout(() => { if (state.tracks.includes(track)) { renderMidi(track); audioChanged(); } }, 250);
    return;
  }
  if (turning) return;
  turning = setTimeout(() => {
    turning = null;
    if (!state.tracks.includes(track)) return;
    // One still being worked out is left to finish, or a long one would never be heard until let go.
    if (track.waiting && source) { instrumentMoved(track, taste); return; }
    const began = performance.now();
    if (source) { renderMidi(track); audioChanged(); }
    else if (taste !== undefined) audition(track, taste);
    turnTook = performance.now() - began;
  }, Math.max(source ? 80 : 220, turnTook * 2));
}

function notesChanged(track) {
  if (typeof MidiClips !== 'undefined') MidiClips.ensure(track);
  SamplerXUI.tag(track);
  if (track.instrument === 'Note slices' && track.sample) NoteSlices.dress(track, grid().bpm);
  Instruments.moved(track); // (keys being held take a change of sound too)
  renderMidi(track);
  heard();
}

// Shows and plays what the tracks are now.
function heard() {
  if (state.view.length > widestView() || !state.view.length) state.view = wholeView();
  drawRoll();
  draw();
  audioChanged();
}

// An audio track with nothing on it yet: clips can be dragged to it, and with it selected
// "Add audio" puts the file on it.
function addAudioTrack() {
  state.sr = state.sr || 48000;
  const number = state.tracks.filter((t) => !t.midi && t.clips && !t.clips.length).length + 1;
  const audio = [new Float32Array(state.tracks.length ? length() : 8 * state.sr)];
  const track = { ...newTrack(`Audio ${number}`, audio), clips: [], built: audio };
  const first = !state.tracks.length;
  state.tracks.push(track);
  state.stale = false;
  if (state.mode !== 'multi') setMode('multi');
  else { lanes(); changed(false); }
  if (first) state.view = wholeView();
  select(track);
}

function addMidiTrack() {
  state.sr = state.sr || 48000;
  const number = state.tracks.filter((t) => t.midi).length + 1;
  const track = { ...newTrack(`MIDI ${number}`, [new Float32Array(1)]), midi: true, notes: [], instrument: 'Drum kit' };
  const first = !state.tracks.length;
  state.tracks.push(track);
  renderMidi(track);
  state.stale = false;
  // MIDI plays along with the other tracks, which only multi-track mode does.
  if (state.mode !== 'multi') setMode('multi');
  else { lanes(); changed(false); }
  if (first) state.view = wholeView();
  select(track);
}

// A folded track's notes, small: rows of hits for drums, a little piano roll for keys.
function drawFolded(g, w, h, track) {
  const { rows, notes } = Midi.foldRows(track.notes, named(track));
  const each = (h - 2) / rows;
  g.fillStyle = '#ff9d2e';
  g.save();
  for (const [start, length, row, velocity] of notes) {
    const x = xOf(beatsToSample(start), w), end = xOf(beatsToSample(start + length), w);
    if (end < 0 || x > w) continue;
    g.globalAlpha = 0.45 + 0.55 * velocity;
    g.fillStyle = Theme.noteFill(g, x, end - x);
    g.fillRect(x, 1 + row * each, Math.max(2, end - x - 1), Math.max(2, Math.min(each - 1, 14 * (window.devicePixelRatio || 1))));
  }
  g.restore();
}


// ------------------------------------------------------------------ piano roll

const ROW = 14;
const rollTrack = () => (state.selected && state.selected.midi ? state.selected : null);
// Top row first: the drums by name, or four octaves of keys.
// Rows with names (drums, slices) rather than keys.
const named = (track) => track.instrument === 'Drum kit' || track.instrument === 'Eight drum' || (sliced(track) && !BlueNotes.has(track)) || (track.instrument === 'Sampler' && !!track.sample?.loops?.length);
// (The Notes view can fold away the rows with no notes.)
const rollPitches = (track) => { const list = SamplerXUI.rows(track, allPitches(track)); return typeof NotesView === 'undefined' ? list : NotesView.rows(track, list); };
const editable = (n) => typeof NotesView === 'undefined' || NotesView.inClip(n);
function allPitches(track) {
  if (track.instrument === 'Note slices') return Array.from({ length: 72 }, (_, i) => 96 - i);
  // With blue notes the rows are keys, far enough to hold them and the slices.
  if (BlueNotes.has(track)) {
    const used = [...track.notes.map((n) => n.pitch), ...BlueNotes.all(track).map((s) => s.pitch)];
    const low = Math.max(0, Math.min(...used) - 6), high = Math.min(127, Math.max(Math.max(...used) + 6, low + 23));
    return Array.from({ length: high - low + 1 }, (_, i) => high - i);
  }
  if (track.instrument === 'Drum kit') return [...Midi.DRUMS].reverse().map((d) => d.pitch);
  if (track.instrument === 'Eight drum') return Array.from({ length: soundOf(track).channels.length }, (_, i, all) => BeatSynth.BASE + soundOf(track).channels.length - 1 - i);
  if (sliced(track)) return Array.from({ length: padded(track.sample) ? PADS : track.sample.slices.length - 1 }, (_, i) => Midi.SLICE_BASE + i).reverse();
  if (track.instrument === 'Note edit') return Array.from({ length: 72 }, (_, i) => 96 - i);
  return Array.from({ length: 48 }, (_, i) => 83 - i);
}
const rowHeight = (track) => (track.instrument === 'Drum kit' ? ROW * 2 : named(track) ? ROW * 1.5 : ROW);
const rowName = (track, p) => {
  const own = SamplerXUI.name(track, p);
  if (own) return own;
  if (track.instrument === 'Eight drum') return `${p - BeatSynth.BASE + 1} ${soundOf(track).channels[p - BeatSynth.BASE]?.name || ''}`;
  if (!sliced(track)) return Midi.DRUMS.find((d) => d.pitch === p)?.name ?? noteName2(p);
  const i = p - Midi.SLICE_BASE;
  return padded(track.sample) ? `${i + 1} ${(track.sample.pads[i]?.name || '').slice(0, 9)}` : `Slice ${i + 1}`;
};
const noteName2 = (p) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][p % 12]}${Math.floor(p / 12) - 1}`;
// In beats; on "auto" it follows the zoom.
const rollStep = () => ($('rollGrid').value !== 'auto' ? Number($('rollGrid').value)
  : gridStep((($('rollCanvas').clientWidth || 600) / rollView().length) * beatSamples()));

// The glide and velocity boxes show the first selected note's; typing sets it on all the selected.
function updateRollTools(track) {
  const first = track.notes.find((n) => rollPicked.has(n));
  const show = (id, v) => { const box = $(id); if (box && document.activeElement !== box) box.value = v; };
  show('rollGlide', first ? first.glide || 0 : 0);
  show('rollVelocity', Math.round((first?.velocity ?? 1) * 100));
}
$('rollVelocity').onchange = () => {
  const track = rollTrack();
  if (!track) return;
  const v = Math.max(1, Math.min(100, Number($('rollVelocity').value) || 100)) / 100;
  for (const n of track.notes) if (rollPicked.has(n)) n.velocity = v;
  notesChanged(track);
};
$('rollGlide').onchange = () => {
  const track = rollTrack();
  if (!track) return;
  const ms = Math.max(0, Number($('rollGlide').value) || 0);
  for (const n of track.notes) if (rollPicked.has(n)) { if (ms) n.glide = ms; else delete n.glide; }
  notesChanged(track);
};
$('rollFollow').onclick = () => {
  const track = rollTrack();
  if (!track) return;
  const picked = track.notes.filter((n) => rollPicked.has(n));
  const on = picked.some((n) => !n.follow); // mixed or none marked: mark them all
  for (const n of picked) { if (on) n.follow = true; else delete n.follow; }
  audioChanged();
  drawRoll();
};

function showRoll() {
  const track = rollTrack();
  $('rollPanel').hidden = !track;
  if (!track) return;
  $('rollCanvas').style.height = `${rollPitches(track).length * rowHeight(track)}px`;
  $('rollCanvas').className = `roll-${named(track) ? 'named' : 'keys'}`;
  $('rollTitle').textContent = `${track.name}: ${track.instrument}`;
  $('rollSpectral').hidden = track.instrument !== 'Sampler';
  $('rollPlain').hidden = !BlueNotes.has(track) || track.instrument !== 'Sampler';
  SamplerXUI.roll(track);
  drawRoll();
}

// The stretch of time across the roll: the Notes view's own, which scrolls apart from the arrangement.
const rollView = () => (typeof NotesView === 'undefined' ? state.view : NotesView.view());
const rollX = (sample, w) => ((sample - rollView().start) / rollView().length) * w;

const rollPicked = new Set(); // the notes selected in the grid
let rollBox = null; // the selection rectangle being dragged, as fractions of the grid
// The box last drawn round notes, its ends on the grid: Ctrl+D repeats the notes by its length.
// (It stands only while the same notes are selected.)
let rollSel = null; // { track, from, to (beats), top, bottom (rows), notes }
const selBox = (track) => (rollSel && rollSel.track === track && rollSel.notes.length === rollPicked.size && rollSel.notes.every((n) => rollPicked.has(n)) ? rollSel : null);

function drawRoll() {
  const track = rollTrack();
  if (!track || $('rollPanel').hidden) return;
  const { g, w, h, ratio } = fit($('rollCanvas'));
  if (!w) return;
  const pitches = rollPitches(track), rh = h / pitches.length, drums = named(track);
  pitches.forEach((p, i) => {
    const black = !drums && [1, 3, 6, 8, 10].includes(p % 12);
    // The arrangement's own colour; the black keys' rows (or every other drum) a little darker.
    g.fillStyle = laneColour();
    g.fillRect(0, i * rh, w, rh - 1);
    if (black || (drums && i % 2)) {
      g.fillStyle = 'rgba(0, 0, 0, .14)';
      g.fillRect(0, i * rh, w, rh - 1);
    }
  });
  // Shaded beats and the grid's lines.
  const left = sampleToBeats(rollView().start);
  beatShade(g, w, h, left, left + rollView().length / beatSamples(), { first: sampleToBeats(0) });
  g.font = `${10 * ratio}px system-ui`;
  for (const note of track.notes) {
    const row = pitches.indexOf(note.pitch);
    if (row < 0 || (!editable(note) && !note.rep)) continue;
    const x = rollX(beatsToSample(note.start), w), wide = (note.length * beatSamples() * w) / rollView().length;
    const tint = SamplerXUI.tint(track, note);
    g.fillStyle = rollPicked.has(note) ? '#ffe0ad' : tint ? tint.colour : '#ff9d2e';
    g.globalAlpha = (0.4 + 0.6 * (note.velocity ?? 1)) * (editable(note) ? 1 : 0.4) * (tint ? tint.alpha : 1); // a softer note is fainter, a repeat more so
    g.save();
    if (!tint && !rollPicked.has(note) && typeof Theme !== 'undefined') g.fillStyle = Theme.noteFill(g, x, wide);
    g.fillRect(x, row * rh + 1, Math.max(2, wide - 1), rh - 2);
    g.restore();
    g.globalAlpha = 1;
    if (rollPicked.has(note)) {
      g.strokeStyle = '#fff';
      g.lineWidth = 2 * ratio;
      g.strokeRect(x, row * rh + 2, Math.max(2, wide - 1), rh - 4);
    }
    g.fillStyle = '#7a4a10';
    g.fillRect(x + Math.max(2, wide - 1) - 3 * ratio, row * rh + 1, 3 * ratio, rh - 2);
    if (note.follow) { g.fillStyle = '#4cc2ff'; g.beginPath(); g.arc(x + 5 * ratio, row * rh + rh / 2, 2.5 * ratio, 0, 2 * Math.PI); g.fill(); }
    // A glide is drawn as the slide from where the note before was.
    const gl = note.glide ? Midi.glideOf(track.notes, note) : null;
    if (gl) {
      const from = pitches.indexOf(Math.round(note.pitch + (note.fine || 0) + gl.semis));
      const ms = (gl.ms / 1000) * state.sr, reach = Math.min((ms * w) / rollView().length, Math.max(2, wide));
      g.strokeStyle = '#4cc2ff';
      g.lineWidth = 2 * ratio;
      g.beginPath();
      g.moveTo(x, (from < 0 ? (gl.semis > 0 ? 0 : pitches.length) : from + 0.5) * rh);
      g.lineTo(x + reach, (row + 0.5) * rh);
      g.stroke();
    }
  }
  if (BlueNotes.has(track)) BlueNotes.draw(g, track, pitches, rh, w, ratio);
  updateRollTools(track);
  const kept = !rollBox && selBox(track);
  if (kept) {
    const x = (b) => ((beatsToSample(b) - rollView().start) / rollView().length) * w;
    g.strokeStyle = '#4cc2ff';
    g.lineWidth = ratio;
    g.strokeRect(x(kept.from), kept.top * rh, x(kept.to) - x(kept.from), (kept.bottom - kept.top + 1) * rh);
  }
  if (rollBox) {
    const { x0, y0, x1, y1 } = rollBox, box = [Math.min(x0, x1) * w, Math.min(y0, y1) * h, Math.abs(x1 - x0) * w, Math.abs(y1 - y0) * h];
    g.fillStyle = 'rgba(76, 194, 255, .18)';
    g.fillRect(...box);
    g.strokeStyle = '#4cc2ff';
    g.lineWidth = ratio;
    g.strokeRect(...box);
  }
  g.fillStyle = '#46c8ff';
  g.fillRect(rollX(position(), w), 0, 1, h);
  if (typeof NotesView !== 'undefined') NotesView.drawn();
}

// Plays a sound (one channel or two) straight to the speakers. Returns what lets it go early,
// fading over `release` seconds.
function playOnce(channels, loop) {
  audioContext = audioContext || new AudioContext();
  audioContext.resume();
  const buffer = audioContext.createBuffer(channels.length, channels[0].length, state.sr);
  channels.forEach((data, c) => buffer.copyToChannel(data, c));
  const node = audioContext.createBufferSource();
  node.buffer = buffer;
  if (loop) Object.assign(node, { loop: true, loopStart: loop[0] / state.sr, loopEnd: loop[1] / state.sr });
  const level = audioContext.createGain();
  node.connect(level).connect(audioContext.destination);
  node.start();
  return (release) => {
    const now = audioContext.currentTime, fade = Math.max(0.01, release);
    level.gain.setValueAtTime(1, now);
    level.gain.linearRampToValueAtTime(0, now + fade);
    node.stop(now + fade);
  };
}

// How long one note of a track's instrument is heard for, when it is played by itself: held `held`
// beats (at 120 BPM) within `seconds`. A slow granular attack or long release needs longer than the
// others to be heard properly.
function noteTimes(track, held, seconds) {
  const sound = soundOf(track);
  if (track.instrument === 'Resynth' && sound.model) seconds = Math.min(8, Math.max(seconds, sound.model.length / sound.model.sr + 2));
  if (track.instrument === 'Morph' && sound.a) seconds = Math.min(30, Math.max(seconds, sound.a.data[0].length / sound.a.sr + 0.2));
  if (track.instrument === 'Paint') seconds = Math.min(12, Math.max(seconds, Paint.length(sound, grid().bpm) + 0.5));
  if (track.instrument === 'Granular') {
    const tail = Cloud.tails(sound, 120);
    seconds = Math.min(10, held / 2 + tail.release + Math.min(3, tail.effects));
  }
  return { held, length: Math.round(state.sr * seconds) };
}

// That note as a recording.
function oneNote(track, pitch, held, seconds) {
  const times = noteTimes(track, held, seconds);
  return Midi.channels([{ pitch, start: 0, length: times.held, ...patOf(track) }], track.instrument, state.sr, 120, 0, times.length, soundOf(track));
}
// A key tried while the drum machine shows a pattern is heard as that pattern has it.
const patOf = (track) => { const pat = typeof BeatUI === 'undefined' ? undefined : BeatUI.patFor(track); return pat === undefined ? {} : { pat }; };

// Plays one note now: in the audio thread if this instrument can be, else worked out here. What is
// returned lets it go.
function playNote(track, pitch, held, seconds, holding) {
  SamplerXUI.heardKey(pitch);
  const times = noteTimes(track, held, seconds);
  // (The limits on length are for a note tried out; a held one gets all of it.)
  if (holding) times.length = Math.max(times.length, Math.round(state.sr * seconds));
  const let_go = holding
    ? Instruments.press(track, { pitch, start: 0, length: LONGEST * 2, ...patOf(track) }, LONGEST * state.sr) // (beats at 120 a minute)
    : Instruments.press(track, { pitch, start: 0, length: times.held, ...patOf(track) }, times.length);
  if (let_go) return let_go;
  // A looping painted sound held down goes round till the key comes up, however long that is.
  const painted = holding && track.instrument === 'Paint' ? soundOf(track) : null;
  const round = painted?.mode === 'loop' ? Paint.loopBuffer(painted, state.sr, grid().bpm, pitch - painted.root) : null;
  const made = round ? [round.data] : holding ? Midi.channels([{ pitch, start: 0, length: held }], track.instrument, state.sr, 120, 0, times.length, soundOf(track)) : oneNote(track, pitch, held, seconds);
  const loop = round ? [round.intro, round.data.length] : undefined;
  const stop = tryOut(track, { pitch }, made, loop);
  if (track.instrument !== 'Resynth') return stop;
  // Its screen shows how far through the sound the note is.
  const released = ResynthUI.heard(track, times.held / 2);
  return (release) => { released(); stop(release); };
}

// The effects of its own that a sound under an instrument has on, as playback applies them.
const ownFx = (track, note) => (subsFor(track) ? subFx(track, subKeyOf(track, note)).filter((f) => f.on && !Engine.FX[f.type]?.looks) : []);
// (A sound tried by itself is not on the song, so nothing switches it.)
const unswitched = ({ onAuto, group, ...f }) => f;

// A sound tried by itself, put through those: by the player as it goes, where every one of them can
// be (nothing to wait for, and the tails ring on); else worked out in the worker first. Returns what
// lets it go early.
function tryOut(track, note, made, loop) {
  const fx = ownFx(track, note).map(unswitched);
  if (!fx.length) return Instruments.ring(track, made, loop) || playOnce(made, loop);
  if (fx.every(playableLive)) {
    const stop = Instruments.ring(track, made, loop, subKeyOf(track, note));
    if (stop) return stop;
  }
  let stop = null, gone = false;
  const room = made.map((ch) => { const a = new Float32Array(ch.length + state.sr * 4); a.set(ch); return a; });
  subEffects(room, fx, [0]).then((out) => { if (!gone) stop = Instruments.ring(track, out) || playOnce(out); });
  return (release) => { gone = true; stop?.(release); };
}

// A short taste of the note being placed.
function audition(track, pitch, note) {
  if (source) return;
  if (note && note.parts) { BlueNotes.preview(track, note); return; }
  // A note of a recording is heard as it will play: at its new pitch and length.
  if (track.instrument === 'Note edit') {
    if (!note || note.src === undefined) return;
    const bpm = grid().bpm, seconds = Math.min(3, (note.length * 60) / bpm + 0.25);
    tryOut(track, note, Midi.channels([{ ...note, start: 0 }], 'Note edit', state.sr, bpm, 0, Math.round(state.sr * seconds), { ...soundOf(track), keepResidual: false }));
    return;
  }
  // (A step of a sampler's grid is heard as itself, whatever its chance.)
  if (note && note.cut) { // (a looper slice or step)
    const off = Instruments.press(track, { ...note, start: 0, length: 1.2, cut: { ...note.cut, prob: 1, sure: true } }, state.sr * 2);
    if (off) setTimeout(() => off(0.02), 700);
    return;
  }
  playNote(track, pitch, 0.5, track.instrument === 'Drum sound' ? 3 : 0.6);
}

// The computer keyboard plays every instrument track with its MIDI button on, laid out as in Ableton: the middle row are the
// white keys from C, the row above the black ones, and Z and X go down and up an octave.
const KEYS = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon'];
let keyOctave = 4;

function playKey(track, step) {
  // Drums, slices and pads are rows rather than pitches: the keys run through them in order.
  if (track.instrument === 'Drum kit') return Midi.DRUMS[step] && sound(track, Midi.DRUMS[step].pitch);
  if (track.instrument === 'Eight drum') return step < soundOf(track).channels.length ? sound(track, BeatSynth.BASE + step) : null;
  if (sliced(track)) {
    const i = step + 12 * (keyOctave - 4), count = padded(track.sample) ? PADS : track.sample.slices.length - 1;
    return i >= 0 && i < count && (!padded(track.sample) || track.sample.pads[i]) ? hitPad(track, i) : null;
  }
  return sound(track, MidiTools.locked(track, 12 * (keyOctave + 1) + step));
}

const HOLD = 30; // how long a held note lasts, where it has to be made whole before it can be heard
const LONGEST = 600; // and where it is made as it plays: till it is let go

// ---------------------------------------------------------------- recording what is played

// A key or pad has gone down. With Record on and the song playing, this returns what writes the note
// into the track once its length is known: how long the key was held, unless a length (in beats)
// is given. Otherwise null.
function noteDown(track, pitch) {
  if (!state.recording || !source) return null;
  // (What is heard is a little behind where the player has got to.)
  const late = audioContext.outputLatency || audioContext.baseLatency || 0;
  const at = Math.max(0, sampleToBeats(position() - late * state.sr));
  const began = performance.now(), bpm = grid().bpm, end = source.loop ? sampleToBeats(playRange[1]) : Infinity;
  let done = false;
  return (beats) => {
    if (done || !state.tracks.includes(track)) return;
    done = true;
    const length = Math.max(1 / 16, Math.min(end - at, beats ?? ((performance.now() - began) * bpm) / 60000));
    writeNote(track, { pitch, start: at, length });
  };
}

// A hit on the drum machine is also put on the nearest step of the pattern playing there, so it is
// still there after the pattern is edited (and plays each time the pattern comes round).
function writeNote(track, note) {
  let notes = null;
  if (track.instrument === 'Eight drum' && track.kit) {
    const seq = track.kit.seq, rate = BeatSynth.RATES[seq.rate][1], row = note.pitch - BeatSynth.BASE;
    let beats = note.start + rate / 2;
    for (let n = 0; n < seq.loops * seq.chain.length; n++) {
      const which = seq.chain[n % seq.chain.length], long = seq.patterns[which].len * rate;
      if (beats >= long) { beats -= long; continue; }
      const step = Math.floor(beats / rate);
      const patterns = seq.patterns.map((p, i) => (i !== which ? p : { len: p.len, rows: p.rows.map((r, ch) => (ch === row ? { ...r, t: r.t | (1 << step) } : r)) }));
      const next = { ...seq, patterns }, key = (x) => `${x.pitch} ${x.start.toFixed(4)}`;
      // Only what the new step adds: notes drawn or moved by hand are left as they are.
      const had = new Set(BeatSynth.notes(seq).map(key));
      const clips = track.midiClips || [];
      const fresh = BeatSynth.notes(next).filter((x) => !had.has(key(x)) && (!clips.length || clips.some((c) => x.start >= c.start - 0.002 && x.start < c.start + c.length - 0.002)));
      notes = fresh.length ? [...track.notes, ...fresh] : null;
      track.kit = { ...track.kit, seq: next };
      break;
    }
  }
  track.notes = notes || [...track.notes, note];
  notesChanged(track);
  if (state.selected === track) showRoll();
}

// A hit is written a moment after it is heard, so the player, told of it, doesn't sound it again.
function hitDown(track, pitch, beats) {
  const written = noteDown(track, pitch);
  if (written) setTimeout(() => written(beats), 200);
}

// How far into the note now sounding on a track, in seconds (a held key, else the song), or null.
const heldSince = new WeakMap(), heldPitch = new WeakMap();
function noteTime(track) {
  if (heldSince.has(track)) return (performance.now() - heldSince.get(track)) / 1000;
  if (!source) return null;
  const beat = sampleToBeats(position()), note = track.notes?.find((n) => beat >= n.start && beat < n.start + n.length);
  return note ? ((beat - note.start) * 60) / grid().bpm : null;
}

// The pitch of that note.
function notePitch(track) {
  if (heldSince.has(track)) return heldPitch.get(track);
  if (!source) return null;
  const beat = sampleToBeats(position());
  return track.notes?.find((n) => beat >= n.start && beat < n.start + n.length)?.pitch ?? null;
}

// One note, heard over whatever else is playing. A drum is hit; anything else sounds until the
// function returned is called.
function sound(track, pitch) {
  if (track.instrument === 'Drum kit' || track.instrument === 'Eight drum') {
    hitDown(track, pitch, 0.25);
    playNote(track, pitch, 0.8, 1.5);
    return null;
  }
  // (A drum sound is struck too, and rings out however soon the key comes up; lower notes ring longer.)
  if (track.instrument === 'Drum sound') {
    hitDown(track, pitch, 0.25);
    playNote(track, pitch, 0.8, 8);
    return null;
  }
  const written = noteDown(track, pitch);
  const let_go = playNote(track, pitch, HOLD * 2, HOLD + 0.5, true);
  heldSince.set(track, performance.now());
  heldPitch.set(track, pitch);
  return () => {
    heldSince.delete(track);
    written?.();
    const release = soundOf(track)?.release ?? 0.1;
    let_go(track.instrument === 'Paint' ? release / 1000 : release); // (the paint synth's is in milliseconds)
  };
}

const keysDown = new Map(); // key -> what lets its notes go
function letGo(code) {
  for (const stop of keysDown.get(code) || []) stop();
  keysDown.delete(code);
}
document.addEventListener('keyup', (event) => letGo(event.code));
addEventListener('blur', () => [...keysDown.keys()].forEach(letGo)); // the release would be missed

document.addEventListener('keydown', (event) => {
  const played = state.tracks.filter((t) => t.midi && t.keys !== false);
  if (!played.length || event.ctrlKey || event.metaKey || event.altKey || typingIn(event.target)) return;
  if (event.code === 'KeyZ' || event.code === 'KeyX') {
    keyOctave = Math.max(0, Math.min(8, keyOctave + (event.code === 'KeyZ' ? -1 : 1)));
    status(`Keyboard octave: C${keyOctave}`);
  } else if (KEYS.includes(event.code)) {
    if (!event.repeat) {
      letGo(event.code);
      keysDown.set(event.code, played.map((track) => playKey(track, KEYS.indexOf(event.code))).filter((stop) => typeof stop === 'function'));
    }
  } else return;
  event.preventDefault(); // or a focused menu would jump to the letter
});

function rollPoint(event) {
  const track = rollTrack(), canvas = $('rollCanvas'), box = canvas.getBoundingClientRect();
  const pitches = rollPitches(track), x = event.clientX - box.left;
  const row = Math.max(0, Math.min(pitches.length - 1, Math.floor(((event.clientY - box.top) / box.height) * pitches.length)));
  const beats = sampleToBeats(rollView().start + (x / box.width) * rollView().length);
  const perBeat = (beatSamples() * box.width) / rollView().length; // pixels
  const pitch = pitches[row];
  let hit = -1;
  track.notes.forEach((n, i) => {
    if (editable(n) && n.pitch === pitch && beats >= n.start && beats < n.start + Math.max(n.length, 4 / perBeat)) hit = i;
  });
  const edge = hit >= 0 && (track.notes[hit].start + track.notes[hit].length - beats) * perBeat < 7;
  const down = Math.max(0, ((event.clientY - box.top) / box.height) * pitches.length - row); // how far down the row
  return { track, pitch, beats, hit, edge, down };
}

function removeNotes(track, which) {
  track.notes = track.notes.filter((n) => !which.has(n));
  rollPicked.clear();
  notesChanged(track);
}

// Dragging an empty spot selects what the rectangle touches. A plain click there moves the
// playback bar.
let rollMove = 0; // the playback bar's move, held back for a moment
function selectNotes(down, p) {
  const { track } = p, canvas = $('rollCanvas');
  const base = new Set(down.shiftKey || down.ctrlKey || down.metaKey ? rollPicked : []);
  const at = (e) => {
    const box = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)), Math.max(0, Math.min(1, (e.clientY - box.top) / box.height))];
  };
  const [x0, y0] = at(down), pitches = rollPitches(track);
  let dragged = false;
  canvas.onpointermove = (e) => {
    if (!dragged && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
    dragged = true;
    const [x1, y1] = at(e);
    rollBox = { x0, y0, x1, y1 };
    rollSel = null;
    const beatsAt = (x) => sampleToBeats(rollView().start + x * rollView().length);
    const from = beatsAt(Math.min(x0, x1)), to = beatsAt(Math.max(x0, x1));
    const top = Math.floor(Math.min(y0, y1) * pitches.length), bottom = Math.floor(Math.max(y0, y1) * pitches.length);
    rollPicked.clear();
    for (const n of track.notes) {
      const row = pitches.indexOf(n.pitch);
      if (base.has(n) || (editable(n) && row >= top && row <= bottom && n.start < to && n.start + n.length > from)) rollPicked.add(n);
    }
    const step = rollStep() || 0, grid = (v, round) => (step ? round(v / step + (round === Math.floor ? 1e-6 : -1e-6)) * step : v);
    if (rollPicked.size) rollSel = { track, from: grid(from, Math.floor), to: grid(to, Math.ceil), top: Math.max(0, top), bottom: Math.min(pitches.length - 1, bottom), notes: [...rollPicked] };
    drawRoll();
  };
  canvas.onpointerup = canvas.onpointercancel = (e) => {
    canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
    rollBox = null;
    if (!dragged && e.type === 'pointerup') {
      rollPicked.clear();
      // The playback bar moves once it is clear this is not the first half of a double-click
      // (which adds a note and should leave playback where it is).
      const to = Math.max(0, Math.round(rollView().start + x0 * rollView().length));
      clearTimeout(rollMove);
      rollMove = setTimeout(() => {
        state.cursor = to;
        if (source) play(state.cursor);
        else draw();
      }, 260);
    }
    drawRoll();
  };
}

$('rollCanvas').onpointerdown = (down) => {
  if (down.button === 1 || !rollTrack()) return;
  const p = rollPoint(down), { track } = p, canvas = $('rollCanvas');
  canvas.focus({ preventScroll: true }); // so Delete means these notes
  const blue = BlueNotes.has(track) && BlueNotes.under(track, p);
  if (blue) return BlueNotes.press(down, p, blue);
  BlueNotes.picked.clear();
  let under = track.notes[p.hit];
  if (down.button === 2) {
    if (under) removeNotes(track, rollPicked.has(under) ? rollPicked : new Set([under]));
    return;
  }
  canvas.setPointerCapture(down.pointerId);
  if (!under) { selectNotes(down, p); return; }
  if (down.shiftKey) {
    rollPicked[rollPicked.has(under) ? 'delete' : 'add'](under);
    drawRoll();
    return;
  }
  if (!rollPicked.has(under)) { rollPicked.clear(); rollPicked.add(under); }
  activateSound(track, under);
  // Ctrl (or Cmd) and drag: what is taken hold of is copied, and the copies are what moves.
  let copies = null;
  if (down.ctrlKey || down.metaKey) {
    const made = new Map([...rollPicked].map((n) => [n, { ...n }]));
    copies = [...made.values()];
    track.notes.push(...copies);
    under = made.get(under);
    rollPicked.clear();
    copies.forEach((n) => rollPicked.add(n));
  }
  // Every selected note moves, or is lengthened, with the one that was taken hold of.
  const step = rollStep(), snapped = (v) => (step ? Math.round(v / step) * step : v);
  const pitches = rollPitches(track), resize = p.edge;
  const group = track.notes.filter((n) => rollPicked.has(n)).map((note) => ({ note, start: note.start, length: note.length, row: pitches.indexOf(note.pitch) }));
  const held = group.find((g) => g.note === under);
  const earliest = Math.min(...group.map((g) => g.start));
  // With one clip open, its notes stay in it: dragged past an end they would join the next one.
  const clip = typeof NotesView !== 'undefined' && typeof MidiClips !== 'undefined' && MidiClips.find(track, NotesView.editing(track));
  const first = clip ? clip.start : 0, last = clip ? clip.start + (clip.loop || clip.length) - 0.01 : Infinity;
  const latest = Math.max(...group.map((g) => g.start));
  const rows = group.map((g) => g.row), up = -Math.min(...rows), down2 = pitches.length - 1 - Math.max(...rows);
  let changed = false;
  audition(track, under.pitch, under);
  drawRoll();
  canvas.onpointermove = (e) => {
    const now = rollPoint(e), moved = now.beats - p.beats;
    if (resize) {
      const by = snapped(held.start + held.length + moved) - (held.start + held.length);
      for (const g of group) g.note.length = Math.max(step || 0.05, g.length + by);
      // (A drum hit stretched by hand is held for that long; the others ring as they will.)
      if (track.instrument === 'Eight drum' || track.instrument === 'Drum sound') for (const g of group) g.note.hold = true;
    } else {
      const by = Math.min(Math.max(0, last - latest), Math.max(first - earliest, snapped(held.start + moved) - held.start));
      const shift = Math.max(up, Math.min(down2, pitches.indexOf(now.pitch) - held.row));
      const was = under.pitch;
      for (const g of group) {
        g.note.start = g.start + by;
        if (g.row >= 0) g.note.pitch = pitches[g.row + shift];
      }
      if (under.pitch !== was) audition(track, under.pitch, under);
    }
    changed = group.some((g) => g.note.start !== g.start || g.note.length !== g.length || pitches.indexOf(g.note.pitch) !== g.row);
    drawRoll();
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
    // Copies that were not moved anywhere would only sit on top of the originals.
    if (copies && !changed) { track.notes = track.notes.filter((n) => !copies.includes(n)); rollPicked.clear(); drawRoll(); return; }
    if (changed || copies) notesChanged(track);
  };
};
// Double-click: a new note on an empty spot, or takes the one there away.
$('rollCanvas').ondblclick = (event) => {
  if (!rollTrack()) return;
  clearTimeout(rollMove); // a double-click doesn't move the playback bar
  const p = rollPoint(event), { track } = p;
  const blue = BlueNotes.has(track) && BlueNotes.under(track, p);
  if (blue) return BlueNotes.remove(track, new Set([blue.part]));
  if (p.hit >= 0) { removeNotes(track, new Set([track.notes[p.hit]])); return; }
  const step = rollStep();
  // (In the note synth a new note is as long as its slice was.)
  const long = track.instrument === 'Note slices' && NoteSlices.beats(track.sample, grid().bpm);
  const note = { pitch: p.pitch, start: Math.max(0, step ? Math.floor(p.beats / step) * step : p.beats), length: long || step || 0.25 };
  track.notes.push(note);
  rollPicked.clear();
  rollPicked.add(note);
  audition(track, note.pitch);
  notesChanged(track);
};
$('rollCanvas').tabIndex = 0;

// Copy, cut and paste of the selected notes. They are pasted at the playback bar (the same pitches,
// the same spacing), into whichever MIDI track is open.
let noteClipboard = [];
function copyNotes(track, cut) {
  const picked = track.notes.filter((n) => rollPicked.has(n));
  if (!picked.length) return;
  const first = Math.min(...picked.map((n) => n.start));
  noteClipboard = picked.map((n) => ({ ...n, start: n.start - first }));
  status(`${picked.length} note${picked.length === 1 ? '' : 's'} ${cut ? 'cut' : 'copied'}.`);
  if (cut) removeNotes(track, rollPicked);
}
function pasteNotes(track) {
  if (!noteClipboard.length) return;
  const step = rollStep(), here = Math.max(0, sampleToBeats(source ? position() : state.cursor));
  const at = step ? Math.round(here / step) * step : here;
  const added = noteClipboard.map((n) => ({ ...n, start: n.start + at }));
  track.notes.push(...added);
  rollPicked.clear();
  added.forEach((n) => rollPicked.add(n));
  notesChanged(track);
  status(`${added.length} note${added.length === 1 ? '' : 's'} pasted at the playback bar.`);
}
document.addEventListener('keydown', (event) => {
  const track = rollTrack(), key = event.key.toLowerCase();
  if (!track || !(event.ctrlKey || event.metaKey) || event.altKey || typingIn(event.target) || !['c', 'v', 'x'].includes(key)) return;
  // With a stretch of a lane selected (or copied from one) these are for that: see clips.js.
  if (event.target !== $('rollCanvas') && ((clipUi.range && clipUi.range.track.midi) || (key === 'v' && clipUi.notes))) return;
  if (key === 'v') pasteNotes(track); else copyNotes(track, key === 'x');
  event.preventDefault();
});
// Ctrl+D: the selected notes again, straight after: by the length of the box round them (its empty
// room too), or of the grid steps they cover. The copies are selected, so pressing again goes on.
function duplicateNotes(track) {
  const list = [...rollPicked];
  if (!list.length) return false;
  const step = rollStep() || 0, box = selBox(track);
  const first = Math.min(...list.map((n) => n.start)), last = Math.max(...list.map((n) => n.start + n.length));
  const from = box ? box.from : step ? Math.floor(first / step + 1e-6) * step : first;
  const to = box ? box.to : step ? Math.ceil(last / step - 1e-6) * step : last;
  const span = to - from, copies = list.map((n) => ({ ...n, start: n.start + span }));
  if (!(span > 0)) return false;
  // The clip grows to hold them.
  const clip = (track.midiClips || []).find((c) => first >= c.start - 1e-6 && first < MidiClips.end(c));
  if (clip && to + span > MidiClips.end(clip) + 1e-6) {
    const end = Math.max(...copies.map((n) => n.start + n.length));
    if (end > MidiClips.end(clip) + 1e-6) {
      MidiClips.clear(track, MidiClips.end(clip), end, clip);
      MidiClips.setEnd(track, clip, end);
    }
  }
  track.notes.push(...copies);
  rollPicked.clear();
  copies.forEach((n) => rollPicked.add(n));
  rollSel = box ? { ...box, from: to, to: to + span, notes: copies } : null;
  notesChanged(track);
  if (window.Undo) window.Undo.step();
  return true;
}
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.code !== 'KeyD' || typingIn(event.target)) return;
  const track = rollTrack();
  // (A stretch or a clip selected on the lanes has Ctrl+D first, unless the grid has the keys.)
  if (!track || !$('rollCanvas').clientWidth || !rollPicked.size) return;
  if (event.target !== $('rollCanvas') && (clipUi.range || clipUi.picked.size || MidiClips.picked())) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  duplicateNotes(track);
}, true);
$('rollCanvas').addEventListener('keydown', (event) => {
  const track = rollTrack(), key = event.key.toLowerCase();
  if (!track) return;
  if ((key === 'delete' || key === 'backspace') && BlueNotes.picked.size) BlueNotes.remove(track, BlueNotes.picked);
  else if (key === 'delete' || key === 'backspace') removeNotes(track, rollPicked);
  else if (key === 'escape') { rollPicked.clear(); drawRoll(); }
  else if (key === 'a' && (event.ctrlKey || event.metaKey)) { for (const n of track.notes) if (editable(n)) rollPicked.add(n); drawRoll(); }
  else return;
  event.preventDefault();
});
$('rollCanvas').oncontextmenu = (event) => event.preventDefault();
$('rollGrid').onchange = drawRoll;
$('rollClear').onclick = () => {
  const track = rollTrack();
  if (track) { track.notes = track.notes.filter((n) => !editable(n)); notesChanged(track); }
};

// -------------------------------------------------------------------- controls

$('addMidi').onclick = addMidiTrack;
$('addTrack').onclick = addAudioTrack;
$('addSampler').onclick = addSampler;
// ---------------------------------------------------------------- files dragged in
// A sound dropped on anything that loads one goes into it (as if chosen with its button). Dropped on
// the arrangement it lands on the track where it was let go, or on a track of its own.
const AUDIO_PICK = 'input[type=file][accept*="audio"]';
const isAudio = (file) => /^audio\//.test(file.type) || /\.(wav|mp3|ogg|flac|aif|aiff|m4a|aac|opus|webm)$/i.test(file.name);

function give(input, files) {
  const carried = new DataTransfer();
  for (const file of input.multiple ? files : files.slice(0, 1)) carried.items.add(file);
  input.files = carried.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
// The picker of the thing under the pointer: looked for outwards, as far as the device or panel.
function pickerAt(target) {
  for (let el = target; el && el !== document.body && !['chain', 'lanes', 'editor'].includes(el.id); el = el.parentElement) {
    const found = [...el.querySelectorAll(AUDIO_PICK)].filter((i) => i.parentElement.getClientRects().length); // (not ones out of sight)
    if (found.length) return found.find((i) => i.multiple) || found[0];
    if (el.classList.contains('device')) break;
  }
  return null;
}
// Into a MIDI track's instrument, if it is one that plays a recording.
function intoInstrument(track, files) {
  if (!track || !track.midi) return false;
  select(track);
  // Instruments with a screen of their own load there, so it is opened.
  if (track.instrument === 'Granular') { CloudUI.open(track); CloudUI.load(track, files[0]); return true; }
  if (track.instrument === 'Patch synth') {
    PatchUI.open(PatchUI.forTrack(track));
    PatchUI.dropSample(files[0], { clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 });
    return true;
  }
  const screen = { Resynth: [ResynthUI, 'resynthPanel'], Paint: [PaintUI, 'paintPanel'], Morph: [MorphUI, 'morphPanel'] }[track.instrument];
  if (screen) {
    screen[0].open(track);
    const input = $(screen[1]).querySelector(AUDIO_PICK);
    if (input) give(input, files);
    return !!input;
  }
  const found = [...$('chain').querySelectorAll(AUDIO_PICK)];
  const input = found.find((i) => i.multiple) || found[0];
  if (input) give(input, files);
  return !!input;
}
// Onto an audio track at `at`, where there is room; what would cover something goes on a new track.
async function ontoTrack(track, at, files) {
  const over = [];
  for (const file of files) {
    status(`Reading ${file.name}…`);
    try {
      const read = await decode(file), src = read.track.slice(0, 2), len = src[0].length;
      const clips = clipsOf(track);
      if (read.sr !== state.sr || clips.some((c) => at < c.at + c.len && at + len > c.at)) { over.push(file); continue; }
      remember();
      track.clips = [...clips, { src, from: 0, len, at, name: file.name }];
      commit([track]);
      at += len;
      status(`${file.name} is on ${track.name}.`);
    } catch (e) { console.error(e); status(`Couldn't read ${file.name}.`); }
  }
  if (over.length) await addFiles(over);
}

const carriesFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
// (Without this the browser would leave the page to show the file.)
window.addEventListener('dragover', (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return;
  const taken = e.defaultPrevented; // by a pad, a module or a panel of its own
  e.preventDefault();
  if (taken) return;
  const files = [...e.dataTransfer.files].filter(isAudio);
  if (!files.length) { status('That is not a sound file.'); return; }
  const target = e.target.nodeType === 1 ? e.target : e.target.parentElement;
  if (target.closest('#patchScroll')) { PatchUI.dropSample(files[0], e); return; }
  const input = pickerAt(target);
  if (input) { give(input, files); return; }
  // The piano roll and the chain belong to the selected track's instrument.
  if (target.closest('#rollPanel, #chain')) {
    if (intoInstrument(rollTrack(), files)) return;
  } else if (target.closest('.lane')) {
    const canvas = target.closest('.lane').querySelector('canvas[data-index]'), track = canvas && state.tracks[Number(canvas.dataset.index)];
    if (intoInstrument(track, files)) return;
    if (track && !track.midi) {
      if (target === canvas && track.audio && track.audio[0].length > 1) { ontoTrack(track, Math.max(0, snapAt(canvas, e)), files); return; }
      select(track); // (an empty one takes the sound)
    }
  }
  // Below the tracks: new ones, with the sound starting where it was let go.
  const lane = document.querySelector('#lanes canvas[data-index]');
  if (lane && state.mode === 'multi' && belowTracks(e)) {
    const at = Math.max(0, snapAt(lane, e)), had = new Set(state.tracks);
    Promise.resolve(addFiles(files)).then(() => {
      const made = state.tracks.filter((t) => !had.has(t) && !t.midi);
      if (!made.length || !at) return;
      for (const t of made) for (const c of clipsOf(t)) c.at += at;
      commit(made);
    });
    return;
  }
  addFiles(files);
});
$('chainMaster').onclick = () => showMaster(false);
$('chainDevices').onclick = () => showMaster(true);
// The output lane stands for the whole mix.
$('output').closest('.lane').querySelector('.head').addEventListener('pointerdown', () => select(null));
window.addEventListener('resize', drawRoll);
