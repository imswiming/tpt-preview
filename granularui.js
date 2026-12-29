// The granular instrument's controls: load a sound, then pick where the grains come from. The engine
// is granular.js.
'use strict';

function setGranular(track, data, sr, name) {
  // The key it sounds at, if it has a clear pitch.
  const found = Synth.fromSample(data, sr, name);
  const key = found.tonality > 0.25 && found.f0 > 0 ? Math.max(24, Math.min(96, Math.round(69 + 12 * Math.log2(found.f0 / 440)))) : 60;
  track.granular = { ...Granular.fresh(track.granular), data, sr, name, root: key };
  notesChanged(track);
  showChain();
}

async function loadGranular(track, file) {
  status(`Reading ${file.name}…`);
  try {
    const decoded = await decode(file);
    setGranular(track, Synth.trim(DSP.mono(decoded.track), decoded.sr), decoded.sr, file.name.replace(/\.[^.]+$/, ''));
    status(`${file.name} is in the granular synth.`);
  } catch (e) {
    console.error(e);
    status(`Couldn't read ${file.name}.`);
  }
}

// The grains frozen where the marker is, so dragging through the sound is heard.
let grainsHeard = 0;
function hearGrains(sound) {
  if (performance.now() - grainsHeard < 140) return;
  grainsHeard = performance.now();
  const length = Math.round(0.22 * state.sr);
  playOnce(Granular.render([{ pitch: sound.root, start: 0, length: 0.36 }], { ...sound, freeze: true, attack: 0.02, release: 0.04 }, state.sr, 120, 0, length));
}

// The recording, with where the grains start: the line, and as far as the spray takes them.
function drawGrains(canvas, sound) {
  if (!canvas.clientWidth) return;
  const { g, w, h } = fit(canvas);
  g.fillStyle = '#15181d';
  g.fillRect(0, 0, w, h);
  let peak = 1e-9;
  for (const v of sound.data) peak = Math.max(peak, Math.abs(v));
  g.fillStyle = '#4cc2ff';
  for (let x = 0; x < w; x++) {
    let top = 0;
    for (let i = Math.floor((x * sound.data.length) / w), end = Math.floor(((x + 1) * sound.data.length) / w); i < end; i++) {
      top = Math.max(top, Math.abs(sound.data[i]));
    }
    g.fillRect(x, h / 2 - (top / peak) * (h / 2), 1, Math.max(1, (top / peak) * h));
  }
  const seconds = sound.data.length / sound.sr, at = sound.position * w;
  const reach = ((sound.spray + sound.size / 2) / seconds) * w;
  g.fillStyle = 'rgba(255, 157, 46, .25)';
  g.fillRect(at - reach, 0, 2 * reach, h);
  g.fillStyle = '#ff9d2e';
  g.fillRect(Math.min(w - 2, at), 0, 2, h);
  if (!looped(sound)) return;
  // The loop: what is outside it dimmed, its ends in green.
  const [a, b] = [sound.loopStart, sound.loopEnd].sort((x, y) => x - y).map((v) => v * w);
  g.fillStyle = 'rgba(10, 11, 14, .55)';
  g.fillRect(0, 0, a, h);
  g.fillRect(b, 0, w - b, h);
  g.fillStyle = '#3fce6b';
  g.fillRect(a, 0, 2, h);
  g.fillRect(Math.min(w - 2, b - 2), 0, 2, h);
}

const looped = (sound) => sound.loop === 'region' || sound.loop === 'pingpong';

function granularControls(track) {
  const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
  file.onchange = () => { if (file.files[0]) loadGranular(track, file.files[0]); };
  const actions = make('div', { className: 'actions' },
    make('button', { textContent: 'Load a sound', title: 'Or drop a file on this panel', onclick: () => file.click() }),
    make('button', { textContent: 'Built-in tone', onclick: () => { track.granular = { ...soundOf(track), ...Granular.defaultSound(), root: 60 }; notesChanged(track); showChain(); } }),
    file);
  const sound = soundOf(track);
  for (const key of ['loop', 'loopStart', 'loopEnd']) sound[key] ??= Granular.DEFAULTS[key]; // made before there were loops
  const canvas = make('canvas', { className: 'sampleWave grains', title: 'Drag to choose where the grains come from, or a green line to move an end of the loop' });
  let marker = null, readout = null; // the Position slider, kept in step with the picture
  const settle = () => { notesChanged(track); audition(track, sound.root); };
  canvas.onpointerdown = (down) => {
    const at = (e) => Math.max(0, Math.min(1, (e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth));
    // Taken hold of near one of the loop's ends, that end moves.
    const near = 7 / canvas.clientWidth;
    const end = looped(sound) && ['loopStart', 'loopEnd'].find((key) => Math.abs(at(down) - sound[key]) < near);
    const move = (e) => {
      if (end) {
        sound[end] = at(e);
        const [slider, shown] = ends[end];
        slider.value = sound[end];
        shown.textContent = percent(sound[end]);
      } else {
        sound.position = at(e);
        marker.value = sound.position;
        readout.textContent = percent(sound.position);
        hearGrains(sound);
      }
      drawGrains(canvas, sound);
      instrumentMoved(track);
    };
    canvas.setPointerCapture(down.pointerId);
    move(down);
    canvas.onpointermove = move;
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      notesChanged(track);
    };
  };
  const row = (key, label, min, max, step, show, taste = true) => {
    const input = make('input', { type: 'range', min, max, step });
    input.value = sound[key];
    const output = make('output', { textContent: show(sound[key]) });
    input.oninput = () => { sound[key] = Number(input.value); output.textContent = show(sound[key]); drawGrains(canvas, sound); instrumentMoved(track, taste ? sound.root : undefined); };
    input.onchange = settle;
    const made = make('label', {}, label, input, output);
    made.dataset.mod = key;
    return made;
  };
  const ms = (v) => `${Math.round(v * 1000)} ms`;
  const slot = row('position', 'Position', 0, 1, 0.001, percent);
  [marker, readout] = slot.children;

  const loop = make('select');
  for (const [value, text] of Granular.LOOPS) loop.add(new Option(text, value));
  loop.value = sound.loop;
  loop.onchange = () => { sound.loop = loop.value; settle(); showChain(); };
  const ends = {}, loopRows = [];
  if (looped(sound)) {
    for (const [name, label] of [['loopStart', 'Loop start'], ['loopEnd', 'Loop end']]) {
      const made = row(name, label, 0, 1, 0.001, percent);
      ends[name] = [...made.children];
      loopRows.push(made);
    }
  }

  const key = make('select');
  for (let p = 24; p <= 96; p++) key.add(new Option(noteName2(p), p));
  key.value = sound.root;
  key.onchange = () => { sound.root = Number(key.value); settle(); };
  const shape = make('select');
  for (const [value, text] of Granular.SHAPES) shape.add(new Option(text, value));
  shape.value = sound.shape;
  shape.onchange = () => { sound.shape = shape.value; settle(); };
  const freeze = make('input', { type: 'checkbox', checked: sound.freeze });
  freeze.onchange = () => { sound.freeze = freeze.checked; settle(); };
  requestAnimationFrame(() => drawGrains(canvas, sound));
  return [actions, make('small', { textContent: sound.name }), canvas,
    slot, row('size', 'Grain size', 0.005, 0.5, 0.001, ms), row('density', 'Density', 1, 100, 1, (v) => `${v} /s`),
    row('spray', 'Spray', 0, 1, 0.005, ms), row('pitchSpread', 'Pitch spread', 0, 12, 0.01, (v) => `${v} st`), row('stereo', 'Stereo', 0, 1, 0.01, percent),
    row('speed', 'Scan speed', -2, 2, 0.05, (v) => (v === 0 ? 'still' : `${v}×`)),
    make('label', { className: 'check', title: 'Stays at the position instead of scanning' }, freeze, 'Freeze'),
    make('label', { title: 'What the scan does as it moves through the sound' }, 'Loop ', loop), ...loopRows,
    row('reverse', 'Reversed', 0, 1, 0.01, percent),
    make('label', {}, 'Grain shape ', shape), make('label', {}, 'Root note ', key), row('gainDb', 'Level', -36, 12, 0.5, (v) => `${v} dB`),
    row('attack', 'Attack', 0, 2, 0.005, ms), row('release', 'Release', 0.005, 4, 0.005, ms)];
}

function addGranular() {
  addMidiTrack();
  const track = state.selected;
  track.name = track.name.replace('MIDI', 'Granular');
  track.instrument = 'Granular';
  lanes();
  showChain();
  showRoll();
}
$('addGranular').onclick = addGranular;
