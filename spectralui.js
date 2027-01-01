// The spectral instrument's controls: load a sound, then move through it. The engine is spectral.js.
'use strict';

const SPECTRAL_MOST = 12; // seconds of a recording that are analysed

function setSpectral(track, data, sr, name) {
  const clip = data.slice(0, Math.round(SPECTRAL_MOST * sr));
  const model = Spectral.analyse(clip, sr);
  track.spectral = {
    data: clip, sr, name, model, root: model.root, position: 0, speed: 1, loop: false,
    attack: 0.005, release: 0.08, blur: 0, tilt: 0, gainDb: 0,
  };
  notesChanged(track);
  showChain();
}

async function loadSpectral(track, file) {
  status(`Analysing ${file.name}…`);
  try {
    const decoded = await decode(file);
    setSpectral(track, Synth.trim(DSP.mono(decoded.track), decoded.sr), decoded.sr, file.name.replace(/\.[^.]+$/, ''));
    status(`${file.name} is in the spectral instrument.`);
  } catch (e) {
    console.error(e);
    status(`Couldn't read ${file.name}.`);
  }
}

// The sound frozen where the marker is, so dragging through it is heard.
let scrubbed = 0;
function hearStage(sound) {
  if (performance.now() - scrubbed < 140) return;
  scrubbed = performance.now();
  audioContext = audioContext || new AudioContext();
  audioContext.resume();
  const sr = sound.sr, length = Math.round(0.2 * sr);
  const data = Spectral.render(sound.model, { ...sound, pitch: sound.root, sr, length, held: length, speed: 0, loop: false, attack: 0.02, release: 0.05 });
  const buffer = audioContext.createBuffer(1, data.length, sr);
  buffer.copyToChannel(data, 0);
  const node = audioContext.createBufferSource(), fade = audioContext.createGain();
  node.buffer = buffer;
  fade.gain.setValueAtTime(1, audioContext.currentTime + 0.14);
  fade.gain.linearRampToValueAtTime(0, audioContext.currentTime + 0.2);
  node.connect(fade);
  fade.connect(audioContext.destination);
  node.start();
}

// The sound as a picture, time across and pitch up, with the starting point marked.
const pictures = new WeakMap();
function drawStages(canvas, sound) {
  if (!canvas.clientWidth) return;
  const { g, w, h } = fit(canvas);
  let picture = pictures.get(sound.data);
  if (!picture) {
    const columns = 400, rows = 80, image = new ImageData(columns, rows);
    for (let x = 0; x < columns; x++) {
      const { db, binHz } = DSP.analyse([sound.data], sound.sr, ((x + 0.5) / columns) * sound.data.length, 2048);
      for (let y = 0; y < rows; y++) {
        const lo = 40 * 400 ** ((rows - 1 - y) / rows), hi = 40 * 400 ** ((rows - y) / rows);
        let top = -200;
        for (let k = Math.round(lo / binHz), end = Math.max(k + 1, Math.round(hi / binHz)); k < end && k < db.length; k++) top = Math.max(top, db[k]);
        const colour = gramColours[Math.max(0, Math.min(255, Math.round(((top + 90) / 90) * 255)))];
        image.data.set([colour[0], colour[1], colour[2], 255], (y * columns + x) * 4);
      }
    }
    picture = document.createElement('canvas');
    picture.width = columns;
    picture.height = rows;
    picture.getContext('2d').putImageData(image, 0, 0);
    pictures.set(sound.data, picture);
  }
  g.drawImage(picture, 0, 0, w, h);
  g.fillStyle = '#fff';
  g.fillRect(Math.min(w - 2, sound.position * w), 0, 2, h);
}

function spectralControls(track) {
  const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
  file.onchange = () => { if (file.files[0]) loadSpectral(track, file.files[0]); };
  const actions = make('div', { className: 'actions' },
    make('button', { textContent: 'Load a sound', onclick: () => file.click() }),
    make('button', { textContent: 'Try a demo cymbal', onclick: () => setSpectral(track, Synth.trim(Demo.cymbal(48000, 2), 48000), 48000, 'Demo cymbal') }),
    file);
  const sound = track.spectral;
  if (!sound) return [actions, make('small', { textContent: `Load a sound, or drop a file here. It is rebuilt from its spectrum (up to ${SPECTRAL_MOST} s), so you can move through it, freeze it and play it at any pitch.` })];

  const canvas = make('canvas', { className: 'sampleWave stages', title: 'Drag to move through the sound and hear each stage' });
  let marker = null, readout = null; // the Position slider, kept in step with the picture
  const moved = () => {
    drawStages(canvas, sound);
    marker.value = sound.position;
    readout.textContent = percent(sound.position);
  };
  const settle = () => notesChanged(track);
  canvas.onpointerdown = (down) => {
    const move = (e) => {
      sound.position = Math.max(0, Math.min(1, (e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth));
      moved();
      hearStage(sound);
      instrumentMoved(track);
    };
    canvas.setPointerCapture(down.pointerId);
    move(down);
    canvas.onpointermove = move;
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      settle();
    };
  };
  const row = (key, label, min, max, step, show, during) => {
    const input = make('input', { type: 'range', min, max, step });
    input.value = sound[key];
    input.knobDefault = { position: 0, speed: 1, attack: 0.005, release: 0.08, blur: 0, tilt: 0, gainDb: 0 }[key];
    const output = make('output', { textContent: show(sound[key]) });
    input.oninput = () => { sound[key] = Number(input.value); output.textContent = show(sound[key]); if (during) during(); instrumentMoved(track, during ? undefined : sound.root); };
    input.onchange = () => { settle(); audition(track, sound.root); };
    const made = make('label', {}, label, input, output);
    made.dataset.mod = key;
    return made;
  };
  const slot = row('position', 'Position', 0, 1, 0.001, percent, () => { drawStages(canvas, sound); hearStage(sound); });
  [marker, readout] = slot.children;

  const root = make('select');
  for (let p = 24; p <= 96; p++) root.add(new Option(noteName2(p), p));
  root.value = sound.root;
  root.onchange = () => { sound.root = sound.model.root = Number(root.value); settle(); };
  const loop = make('input', { type: 'checkbox', checked: sound.loop });
  loop.onchange = () => { sound.loop = loop.checked; settle(); };
  requestAnimationFrame(() => drawStages(canvas, sound));
  const ms = (v) => `${Math.round(v * 1000)} ms`;
  return [actions, make('small', { textContent: sound.name }), canvas, slot,
    row('speed', 'Speed', -2, 2, 0.05, (v) => (v === 0 ? 'frozen' : `${v}×`)),
    make('label', {}, 'Root note ', root),
    make('label', { className: 'check' }, loop, 'Loop from the position'),
    row('blur', 'Blur', 0, 1, 0.01, percent), row('tilt', 'Brightness', -6, 6, 0.25, (v) => `${v} dB/oct`),
    row('attack', 'Attack', 0, 1, 0.005, ms), row('release', 'Release', 0.01, 3, 0.01, ms),
    drawnEnvelope({
      title: 'Envelope', key: `spectral:${track.id}`,
      get: () => sound.env, set: (v) => { if (v) sound.env = v; else delete sound.env; },
      derived: () => [[0, 0, 0], [Math.max(1, sound.attack * 1000), 1, 0], [Math.max(1, sound.attack * 1000) + 500, 1, 0]],
      release: { ms: () => sound.release * 1000, set: (v) => { sound.release = Math.min(3, Math.max(0.01, v / 1000)); } },
      moved: () => instrumentMoved(track, sound.root), done: () => settle(),
    }),
    row('gainDb', 'Level', -36, 12, 0.5, (v) => `${v} dB`)];
}

function addSpectral() {
  addMidiTrack();
  const track = state.selected;
  track.name = track.name.replace('MIDI', 'Spectral');
  track.instrument = 'Spectral';
  lanes();
}
$('addSpectral').onclick = addSpectral;
