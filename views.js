// The spectrogram and the equalizer. They share the page's state (app.js).
'use strict';

// ---------------------------------------------------------------- spectrogram

// The picture on show, and the one being worked out: { canvas, source, start, length, key }.
let gramImage = null, gramNext = null, gramTimer = 0;

// Black through blue and orange to white, for -90 dB up to 0 dB.
const gramColours = (() => {
  const stops = [[0, 8, 10, 16], [0.35, 30, 40, 130], [0.6, 160, 40, 130], [0.8, 245, 130, 40], [1, 255, 250, 220]];
  return Array.from({ length: 256 }, (_, i) => {
    const x = i / 255;
    const n = stops.findIndex((s) => s[0] >= x);
    const b = stops[Math.max(1, n)], a = stops[Math.max(1, n) - 1];
    const mixAt = (x - a[0]) / (b[0] - a[0]);
    return [1, 2, 3].map((c) => a[c] + (b[c] - a[c]) * mixAt);
  });
})();

// Twice as long a window as the other displays use, so the picture still has detail when tall.
const GRAM_SIZE = 4096;

// The work of one column. The background worker is made from the source of this too.
function gramMaker(DSP, colours, size) {
  const shape = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const re = new Float64Array(size), im = new Float64Array(size), db = new Float64Array(size / 2);

  // The spectrum for one column, starting a little before `at`: levels in dB, a full-scale sine at 0.
  function spectrum(sound, at) {
    const from = Math.round(at) - size / 2;
    for (let i = 0; i < size; i++) { re[i] = (sound[from + i] || 0) * shape[i]; im[i] = 0; }
    DSP.fft(re, im);
    for (let k = 0; k < db.length; k++) db[k] = 20 * Math.log10((Math.hypot(re[k], im[k]) * 4) / size + 1e-9);
    return db;
  }

  // One column of the picture: the loudest bin in each row's slice of the frequencies, or, where a
  // row is finer than the bins, the level between the two nearest.
  function column(data, stride, x, rows, levels, sr) {
    const binHz = sr / size, last = levels.length - 1;
    for (let y = 0; y < rows; y++) {
      const lo = (20 * 1000 ** ((rows - 1 - y) / rows)) / binHz, hi = (20 * 1000 ** ((rows - y) / rows)) / binHz;
      let level = -200;
      if (hi - lo < 1) {
        const p = Math.min(last, (lo + hi) / 2), k = Math.floor(p);
        level = levels[k] + (levels[Math.min(last, k + 1)] - levels[k]) * (p - k);
      } else for (let k = Math.round(lo); k < Math.round(hi) && k <= last; k++) level = Math.max(level, levels[k]);
      const colour = colours[Math.max(0, Math.min(255, Math.round(((level + 90) / 90) * 255)))];
      data.set([colour[0], colour[1], colour[2], 255], (y * stride + x) * 4);
    }
  }

  return { spectrum, column };
}
const gram = gramMaker(DSP, gramColours, GRAM_SIZE);

// While playing, what is being heard is painted in just behind the playhead, so a change shows
// at once there without waiting for the whole picture to be worked out again. Every column gets
// its own spectrum, the same as the rest of the picture.
let gramTap = null;
function followGram() {
  if (!source || !source.fade || !gramImage) return;
  if (!gramTap || gramTap.source !== source) {
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 32768; // enough of the recent past to fill in any columns a slow frame missed
    source.fade.connect(analyser);
    gramTap = { source, analyser, sound: new Float32Array(analyser.fftSize), last: null };
  }
  const { analyser, sound } = gramTap;
  const { canvas, start, length: span } = gramImage;
  const now = position(), each = span / canvas.width;
  // The newest column whose whole window has been heard.
  const newest = Math.min(canvas.width - 1, Math.floor((now - GRAM_SIZE / 2 - start) / each - 0.5));
  if (newest < 0) { gramTap.last = null; return; }
  const last = gramTap.last;
  let from = last !== null && newest >= last ? last + 1 : newest;
  // No further back than the analyser remembers.
  from = Math.max(from, Math.ceil((now - sound.length + GRAM_SIZE / 2 - start) / each), 0);
  gramTap.last = newest;
  if (from > newest) return;
  analyser.getFloatTimeDomainData(sound);
  const columns = newest - from + 1, image = new ImageData(columns, canvas.height);
  for (let x = 0; x < columns; x++) {
    const at = start + (from + x + 0.5) * each;
    gram.column(image.data, columns, x, canvas.height, gram.spectrum(sound, sound.length - (now - at)), state.sr);
  }
  canvas.getContext('2d').putImageData(image, from, 0);
}

// The picture is made once for the whole track, whatever the view, and drawn scaled to fit it.
// It is slow to work out, so it is built a few columns at a time, starting at the playhead (or the
// middle of the view) and working outwards, so what you are looking at fills in first. While a new
// one is being made, the old one stays on show underneath. A background worker does the columns
// (it is started from the page's own source, which works from a file too); where one can't be
// started, the page does them between frames.
const GRAM_ROWS = 512, GRAM_COLUMNS = 16384;

// In the worker: one picture at a time, the newest asked for.
function gramWorkerMain(scope, gram) {
  let job = null, waiting = false;
  const step = () => {
    waiting = false;
    const { id, mono, order, rows, sr } = job, until = Date.now() + 50, at = [], made = [];
    while (job.n < order.length && at.length < 64 && Date.now() < until) {
      const x = order[job.n++], data = new Uint8ClampedArray(rows * 4);
      gram.column(data, 1, 0, rows, gram.spectrum(mono, (x + 0.5) * job.step), sr);
      at.push(x);
      made.push(data);
    }
    scope.postMessage({ id, at, made, done: job.n >= order.length }, made.map((d) => d.buffer));
    if (job.n < order.length) next();
  };
  const next = () => { if (!waiting) { waiting = true; setTimeout(step, 0); } };
  scope.onmessage = ({ data }) => { job = { ...data, n: 0 }; next(); };
}

let gramWorker, gramJobs = 0; // undefined: not tried yet; null: not to be had
function gramHelper() {
  if (gramWorker !== undefined) return gramWorker;
  try {
    const code = `(${DSP.source})(self);\n(${gramWorkerMain})(self, (${gramMaker})(self.DSP, ${JSON.stringify(gramColours)}, ${GRAM_SIZE}));`;
    gramWorker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    gramWorker.onmessage = ({ data }) => {
      const next = gramNext;
      if (!next || next.id !== data.id) return; // the sound has moved on
      data.at.forEach((x, i) => next.ctx.putImageData(new ImageData(data.made[i], 1, GRAM_ROWS), x, 0));
      gramShow(next, data.done);
    };
    gramWorker.onerror = (e) => {
      console.warn('No spectrogram worker; working in the page instead.', e.message);
      gramWorker = null;
      if (gramNext) buildSpectrogram(gramNext);
    };
  } catch (e) {
    console.warn('No spectrogram worker; working in the page instead.', e);
    gramWorker = null;
  }
  return gramWorker;
}

// Show what has been made so far a few times a second, and once more at the end.
function gramShow(next, done) {
  if (done || performance.now() - next.shown > 120) { next.shown = performance.now(); drawSpectrogram(); }
  if (done) { gramNext = null; if (gramImage && gramImage.building === next) delete gramImage.building; }
}

// The channels mixed to one (as DSP.mono does), a piece at a time so a long song doesn't stop the page.
function gramMix(next) {
  if (next !== gramNext) return;
  const { source: heard } = next, until = performance.now() + 6;
  const mono = next.mixed || (next.mixed = new Float32Array(heard[0].length));
  while (next.done < mono.length && performance.now() < until) {
    const end = Math.min(mono.length, next.done + 65536);
    for (const ch of heard) for (let i = next.done; i < end; i++) mono[i] += ch[i] / heard.length;
    next.done = end;
  }
  if (next.done < mono.length) { gramTimer = setTimeout(() => gramMix(next), 0); return; }
  const worker = gramHelper();
  if (!worker) { next.mono = mono; buildSpectrogram(next); return; }
  // The worker is given the mix outright; a copy is only needed if it then fails.
  worker.postMessage({ id: next.id, mono, step: next.step, order: next.order, rows: GRAM_ROWS, sr: state.sr }, [mono.buffer]);
}

function startGram(heard) {
  clearTimeout(gramTimer);
  const total = heard[0].length, step = Math.max(1024, Math.ceil(total / GRAM_COLUMNS)), columns = Math.max(1, Math.ceil(total / step));
  const store = document.createElement('canvas');
  store.width = columns;
  store.height = GRAM_ROWS;
  const ctx = store.getContext('2d');
  // The last picture, if it is as long, shows through until each column is replaced.
  if (gramImage && gramImage.canvas.width === columns) ctx.drawImage(gramImage.canvas, 0, 0);
  const centre = Math.max(0, Math.min(columns - 1, Math.round(((source ? position() : state.view.start + state.view.length / 2)) / step)));
  const order = Int32Array.from({ length: columns }, (_, i) => i).sort((p, q) => Math.abs(p - centre) - Math.abs(q - centre));
  const next = gramNext = { id: ++gramJobs, source: heard, mixed: null, done: 0, mono: null, step, columns, order, n: 0, ctx, column: new ImageData(1, GRAM_ROWS), shown: 0 };
  gramImage = { canvas: store, source: heard, start: 0, length: columns * step, building: next };
  gramTimer = setTimeout(() => gramMix(next), 30);
}

// Without the worker: in the page, between frames.
function buildSpectrogram(next) {
  if (next !== gramNext) return; // the sound has moved on
  if (!next.mono || !next.mono.length) next.mono = DSP.mono(next.source); // the worker took it and failed
  const until = performance.now() + 8;
  for (; next.n < next.columns && performance.now() < until; next.n++) {
    const x = next.order[next.n];
    gram.column(next.column.data, 1, 0, GRAM_ROWS, gram.spectrum(next.mono, (x + 0.5) * next.step), state.sr);
    next.ctx.putImageData(next.column, x, 0);
  }
  gramShow(next, next.n >= next.columns);
  if (gramNext === next) gramTimer = setTimeout(() => buildSpectrogram(next), 0);
}

// Time runs along the same scale as the waveforms; 20 Hz to 20 kHz upwards.
const drawSpectrogram = () => Frame.ask(spectrogramNow);
function spectrogramNow() {
  if (!$('gramOn').checked) return;
  const canvas = $('gram');
  const { g, w, h } = fit(canvas);
  const heard = made.heard;
  if (!heard) return;
  if (!gramImage || gramImage.source !== heard) startGram(heard);
  followGram();
  g.imageSmoothingEnabled = true;
  g.drawImage(gramImage.canvas, xOf(gramImage.start, w), 0, (gramImage.length / state.view.length) * w, h);
  g.fillStyle = '#fff';
  g.font = `${11 * (window.devicePixelRatio || 1)}px system-ui`;
  for (const f of [100, 1000, 10000]) {
    const y = h - (Math.log(f / 20) / Math.log(1000)) * h;
    g.fillText(f < 1000 ? `${f} Hz` : `${f / 1000} kHz`, 4, y);
    g.fillRect(0, y, 40, 1);
  }
  g.fillRect(xOf(position(), w), 0, 1, h);
}

// ------------------------------------------------------------------- spectrum

const SPEC_TOP = 6, SPEC_RANGE = 102; // dB
let peaks = null; // highest level seen per bin while peak hold is on
let pointer = null; // mouse position over the spectrum, 0..1

const noteName = (f) => {
  const n = Math.round(69 + 12 * Math.log2(f / 440));
  return ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
};

// One value per pixel: the loudest bin under it, or a smooth line between bins
// where the bins are wider than the pixels (the low end).
function columnsOf({ db, binHz }, w) {
  return Float64Array.from({ length: w }, (_, x) => {
    const from = (20 * 1000 ** (x / w)) / binHz, to = (20 * 1000 ** ((x + 1) / w)) / binHz;
    if (to - from < 1) {
      const k = Math.floor(from), t = from - k;
      // A curve through the four nearest bins.
      const [a, b, c, d] = [db[Math.max(0, k - 1)], db[k], db[k + 1], db[Math.min(db.length - 1, k + 2)]];
      return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    }
    let top = -200;
    for (let k = Math.floor(from); k < Math.ceil(to) && k < db.length; k++) top = Math.max(top, db[k]);
    return top;
  });
}

// While an equalizer band is being dragged, the equalizer is run on just the moment being
// looked at (not the whole mix), so the spectrum follows the edit, spectral bands included.
// It has a worker of its own, so the whole mix being made doesn't hold it up.
const previewEngine = Engine.start(DSP);
let eqLive = false, eqPreviewKey = '', eqPreviewValue = null, eqPreviewBusy = false;
function eqPreview(at, size) {
  const sr = state.sr, input = eqInput();
  at = Math.round(at / (0.05 * sr)) * 0.05 * sr; // steps of 50 ms, so playback doesn't redo it every frame
  const limit = !eq.fx && $('spectral').checked ? spectral() : null; // the limiter follows the master's only
  const key = JSON.stringify([eq.bands, at, size, eq.linear, limit, input[0].length]);
  if (key === eqPreviewKey || eqPreviewBusy) return eqPreviewValue;
  const settle = eq.bands.some((x) => x.on && x.spectral && x.mode === 'noise') ? 1.6 : 0.2; // noise floors need time to be learned
  const a = Math.max(0, Math.round(at - settle * sr - size)), b = Math.min(input[0].length, Math.round(at + 2 * size));
  const onsets = state.onsets.filter((o) => o >= a && o < b).map((o) => o - a);
  const slice = input.map((ch) => ch.slice(a, b));
  eqPreviewBusy = true;
  previewEngine('preview', { track: slice, sr, bands: eq.bands, linear: eq.linear, onsets, spectral: limit })
    .then((out) => {
      eqPreviewKey = key;
      eqPreviewValue = { ...out, at: at - a, input: { track: slice, at: at - a } };
      if (eqPreviewing()) scheduleEqDraw();
    })
    .catch((e) => console.error(e))
    .finally(() => { eqPreviewBusy = false; });
  return eqPreviewValue;
}
const eqPreviewing = () => eqLive && eqIsOn() && eq.bands.length && eqInput();

const drawSpectrum = () => Frame.ask(spectrumNow);
function spectrumNow() {
  if (!$('specOn').checked) return;
  if (!$('specPeak').checked && !Frame.visible($('spectrum'), drawSpectrum)) return; // peak hold listens unseen
  const { g, w, h, ratio } = fit($('spectrum'));
  // A note played by hand is shown as it comes out, in place of the song at the playhead.
  const now = LiveTap.live() ? LiveTap.sound() : null;
  if (!(made.equalised || now) || !w) return;
  const at = !source && !position() ? state.onsets[0] || 0 : position();
  const size = Number($('specBlock').value);
  const pre = !now && !eq.fx && eqPreviewing() ? eqPreview(at, size) : null;
  const on = !now && $('spectral').checked && (pre ? pre.shaped : made.shaped);
  const eqTrack = now ? [now] : pre ? pre.track : made.equalised, eqAt = now ? now.length - size / 2 : pre ? pre.at : at;
  const before = Frame.analyse(eqTrack, state.sr, eqAt, size);
  const after = on
    ? Frame.analyse(pre ? pre.shaped : made.shaped, state.sr, eqAt, size)
    : null;
  const xAt = (f) => (Math.log(f / 20) / Math.log(1000)) * w;
  const yAt = (db) => ((SPEC_TOP - db) / SPEC_RANGE) * h;

  g.font = `${11 * ratio}px system-ui`;
  g.fillStyle = '#262a31';
  for (const f of [30, 40, 50, 60, 70, 80, 90, 200, 300, 400, 500, 600, 700, 800, 900, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]) {
    g.fillRect(xAt(f), 0, 1, h);
  }
  g.fillStyle = '#3a404a';
  for (const f of [100, 1000, 10000]) g.fillRect(xAt(f), 0, 1, h);
  for (let db = 0; db >= -84; db -= 12) g.fillRect(0, yAt(db), w, 1);
  g.fillStyle = '#98a0ab';
  for (const f of [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000]) g.fillText(f < 1000 ? `${f}` : `${f / 1000}k`, xAt(f) + 3, h - 4);
  for (let db = 0; db >= -84; db -= 12) g.fillText(`${db}`, w - 24 * ratio, yAt(db) - 2);

  const trace = (values) => {
    g.beginPath();
    values.forEach((db, x) => (x ? g.lineTo(x, Math.min(h, yAt(db))) : g.moveTo(x, Math.min(h, yAt(db)))));
  };
  const plot = (values, line, fill) => {
    if (fill) {
      trace(values);
      g.lineTo(w, h);
      g.lineTo(0, h);
      g.fillStyle = fill;
      g.fill();
    }
    trace(values);
    g.strokeStyle = line;
    g.lineWidth = ratio;
    g.stroke();
  };
  const main = columnsOf(after || before, w);
  // What goes into the equalizer, so the change it makes can be seen.
  if (pre) plot(columnsOf(Frame.analyse(pre.input.track, state.sr, pre.input.at, size), w), '#8a7a4a');
  if (after) plot(columnsOf(before, w), '#6b7380');
  const shade = g.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, 'rgba(76, 194, 255, .55)');
  shade.addColorStop(1, 'rgba(76, 194, 255, .06)');
  plot(main, '#4cc2ff', shade);

  if ($('specPeak').checked) {
    if (!peaks || peaks.length !== w) peaks = Float64Array.from(main);
    main.forEach((v, x) => { peaks[x] = Math.max(peaks[x], v); });
    plot(peaks, 'rgba(255, 255, 255, .55)');
  } else peaks = null;

  if (on) {
    const { ceiling, binHz } = DSP.spectrumAt(eqTrack, state.sr, eqAt, spectral());
    g.setLineDash([6, 4]);
    plot(columnsOf({ db: ceiling, binHz }, w), '#ff6b6b');
    g.setLineDash([]);
  }

  if (pointer) {
    const x = pointer[0] * w, y = pointer[1] * h;
    const f = 20 * 1000 ** pointer[0];
    g.fillStyle = 'rgba(255, 255, 255, .35)';
    g.fillRect(x, 0, 1, h);
    g.fillRect(0, y, w, 1);
    const level = main[Math.max(0, Math.min(w - 1, Math.round(x)))];
    const text = `${f < 1000 ? `${f.toFixed(f < 100 ? 1 : 0)} Hz` : `${(f / 1000).toFixed(2)} kHz`}  ${noteName(f)}  ` +
      `${level < -120 ? 'silent' : `${level.toFixed(1)} dB`}`;
    const wide = g.measureText(text).width + 10;
    const left = x + wide + 8 > w ? x - wide - 6 : x + 6;
    g.fillStyle = 'rgba(10, 11, 14, .9)';
    g.fillRect(left, 6, wide, 18 * ratio);
    g.fillStyle = '#fff';
    g.fillText(text, left + 5, 6 + 13 * ratio);
  }
  g.lineWidth = 1;
}

$('spectrum').onpointermove = (event) => {
  const box = $('spectrum').getBoundingClientRect();
  pointer = [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
  if (state.tracks.length) drawSpectrum();
};
$('spectrum').onpointerleave = () => {
  pointer = null;
  if (state.tracks.length) drawSpectrum();
};
// Click to start the peak hold again.
$('spectrum').onpointerdown = () => {
  peaks = null;
  if (state.tracks.length) drawSpectrum();
};
for (const id of ['specBlock', 'specPeak']) {
  $(id).onchange = () => {
    peaks = null;
    if (state.tracks.length) drawSpectrum();
  };
}

// ------------------------------------------------------------------ equalizer

// The graph shows one equalizer at a time: one in the Master's chain, or one in the selected track's.
// `masterEq` is what stands in while the Master has none: it is never heard itself. A band put on it
// (or saved in it, by a project from when the Master had a fixed equalizer) becomes an equalizer at
// the end of the Master's chain.
const masterEq = { bands: [], selected: -1, linear: false };
// Whether the large graph above the tracks is wanted (see minieq.js).
let eqBig = (() => { try { return localStorage.getItem('eq-large') !== 'off'; } catch (e) { return true; } })();
let eq = masterEq;
const trackEqs = new WeakMap(); // a track's equalizer effect -> what the graph needs of it
let openedEq = null; // the one asked for, when a track has several
// What goes into an equalizer: a track's own sound, or for one in the Master's chain the whole mix.
const inputOf = (holder) => (holder.fx && holder.track !== state.masterTrack ? holder.track.processed : made.processed);
const eqInput = () => inputOf(eq);
const eqIsOn = () => (eq.fx ? eq.fx.on : true);
const isMasterEq = () => !eq.fx || eq.track === state.masterTrack;

function adoptMasterEq() {
  if (!masterEq.bands.length) return;
  const held = eq === masterEq, selected = masterEq.selected;
  // (`off`: saved with the fixed equalizer switched off.)
  const fx = { id: newId(), type: 'graph', on: !masterEq.off, params: { bands: masterEq.bands, linear: masterEq.linear } };
  masterEq.bands = [];
  masterEq.selected = -1;
  masterEq.linear = false;
  delete masterEq.off;
  FxDrag.transfer(fx, null, { holder: state.masterTrack }, { id: newId }); // last, on a wired chain too
  openedEq = fx;
  if (held) holderFor(state.masterTrack, fx).selected = selected;
  showChain();
  showEq();
}

// "All tracks": every equalizer drawn over the others, and any of them edited from here.
let allEqs = false, eqPick = null; // the track being edited in that view; null is the master
const trackColours = ['#4cc2ff', '#7ee28a', '#ff8ad0', '#ffb454', '#b08cff', '#4cd6d0', '#f2e35c', '#ff7a7a'];
const colourOf = (track) => (track && track !== state.masterTrack ? trackColours[state.tracks.indexOf(track) % trackColours.length] : '#ffffff');
const graphOf = (track) => {
  const all = track.fx.filter((f) => f.type === 'graph');
  return all.includes(openedEq) ? openedEq : all[0];
};

function holderFor(track, fx) {
  if (!trackEqs.has(fx)) {
    trackEqs.set(fx, {
      fx, track, bands: fx.params.bands, selected: -1,
      get linear() { return fx.params.linear; }, set linear(v) { fx.params.linear = v; },
    });
  }
  return trackEqs.get(fx);
}

// Every equalizer in the scene, the master's first.
const everyEq = () => {
  const found = [state.masterTrack, ...state.tracks].flatMap((t) => t.fx.filter((f) => f.type === 'graph').map((f) => holderFor(t, f)));
  return found.some((h) => h.track === state.masterTrack) ? found : [masterEq, ...found];
};

// Edit this track's equalizer (the master's for null), adding one to its chain if it has none.
function pickEq(track) {
  eqPick = track;
  if (track && !graphOf(track)) {
    track.fx.push(newEffect('graph'));
    chainChanged();
  }
  showEq();
  drawEq();
}

let tabsShown = '';
function eqTabs() {
  const names = [null, ...state.tracks];
  const sign = JSON.stringify([allEqs, allEqs && names.map((t) => t && [t.id, t.name]), eq.fx ? eq.track.id : 0]);
  if (sign === tabsShown) return;
  tabsShown = sign;
  $('eqTabs').replaceChildren(...(allEqs ? names : []).map((t) => {
    const tab = document.createElement('button');
    tab.textContent = t ? t.name : 'Master';
    tab.style.borderColor = colourOf(t);
    tab.className = (isMasterEq() ? null : eq.track) === t ? 'on' : '';
    tab.onclick = () => pickEq(t);
    return tab;
  }));
}

function showEq() {
  let track = !allEqs ? state.selected : state.tracks.includes(eqPick) ? eqPick : null;
  let fx = track ? graphOf(track) : null;
  // No track's: the Master chain's, if it has one. (Beside a selected track with none, only one that
  // is switched on.)
  const master = graphOf(state.masterTrack);
  if (!fx && master && (allEqs || !state.selected || master.on)) { track = state.masterTrack; fx = master; }
  const next = fx ? holderFor(track, fx) : masterEq;
  const changed = next !== eq;
  eq = next;
  eqTabs();
  // The master's is always there to add a band to when the Master is selected.
  $('eqPanel').hidden = !eqBig || (!eq.fx && !!state.selected);
  $('eqWho').textContent = isMasterEq() ? 'Master equalizer' : `${eq.track.name}: equalizer`;
  $('eqLinear').checked = eq.linear;
  if (!changed) return;
  reductionKey = '';
  reductionValue = null;
  eqPreviewKey = '';
  eqPreviewValue = null;
  fitEqRange();
  showBand();
  scheduleEqDraw();
}
// dB above and below zero. Dragging a band to the top or bottom edge opens it out, 12 dB at a time.
const EQ_RANGE = 24, EQ_MOST = 48;
let eqRange = EQ_RANGE, eqWidenedAt = 0;
function fitEqRange() {
  const most = (allEqs ? everyEq().flatMap((e) => e.bands) : eq.bands).reduce((m, b) => (usesGain(b) ? Math.max(m, Math.abs(b.gain)) : m), 0);
  eqRange = Math.min(EQ_MOST, Math.max(EQ_RANGE, Math.ceil(most / 12) * 12));
}
const eqColours = ['#ff7a7a', '#ffb454', '#f2e35c', '#7ee28a', '#4cd6d0', '#6aa8ff', '#b08cff', '#ff8ad0'];

const eqX = (f, w) => (Math.log(f / 20) / Math.log(1000)) * w;
const eqF = (x, w) => 20 * 1000 ** (x / w);
const eqY = (db, h) => h / 2 - (db / eqRange) * (h / 2);
// What a node turned into one of these starts at, if it had no gain to show the shape with.
const SHAPE_GAIN = { comb: 9, combodd: 9, flange: -12, phaser: -18, vowela: 12, vowele: 12, voweli: 12, vowelo: 12 };
const hasGain = (type) => ['bell', 'lowshelf', 'highshelf', 'tilt'].includes(type) || type in SHAPE_GAIN;
// A spectral band uses its gain as the most it may move, whatever its shape.
const adds = (band) => !!band.add && band.add !== 'off';
// A distortion band's gain is how loud its harmonics are, not a lift: its range is drawn at a fixed height.
const drawnGain = (band) => (DSP.isDistort(band) ? 6 : band.gain);

// The spectrum of just the harmonics the distortion bands are adding around sample `at`.
let harmonicsKey = '', harmonicsValue = null;
function harmonicsNow(bands, input, at) {
  const distort = bands.filter((b) => b.on !== false && DSP.isDistort(b));
  if (!distort.length) return null;
  const from = Math.max(0, Math.round(at / 1024) * 1024 - 8192);
  const key = JSON.stringify([distort, from, input[0].length]);
  if (key !== harmonicsKey) {
    const piece = input.map((ch) => ch.slice(from, from + 16384));
    const each = distort.map((b) => DSP.distortTones(piece, state.sr, b, true));
    const sum = each[0].map((ch, c) => ch.map((v, i) => each.reduce((total, e) => total + e[c][i], 0)));
    harmonicsValue = DSP.analyse(sum, state.sr, Math.round(at) - from, 4096);
    harmonicsKey = key;
  }
  return harmonicsValue;
}

const usesGain = (band) => hasGain(band.type) || band.spectral || adds(band) || band.mode === 'compress';
// A bell may be as narrow or as wide as you like; the other shapes misbehave outside this.
const qLimits = (band) => (band.type === 'bell' ? [0.01, 10000] : [0.1, 30]);
// Switches a band's compressor on or off. Its gain becomes make-up, so starts at nothing.
function setCompressor(band, on) {
  if (on) {
    Object.assign(band, { gain: 0, ratio: band.ratio || 4, mode: 'compress' });
    const input = eqInput();
    // Start where it can be heard working: a little under the loudest the range gets.
    if (band.level === undefined) band.level = band.spectral || !input ? -30 : Math.round(DSP.dynamicPeak(input, state.sr, band) - 9);
  } else {
    band.mode = band.spectral ? 'peaks' : undefined;
    if (band.spectral && Math.abs(band.gain) < 1) band.gain = -12;
  }
}

// How much the spectral bands are pulling each frequency down at the playhead. It is worked out
// in the background, so dragging a band never waits for it; the line follows a moment behind.
let reductionKey = '', reductionValue = null, reductionBusy = false;
function eqReduction(at) {
  const sr = state.sr, input = eqInput();
  at = Math.round(at / (0.03 * sr)) * 0.03 * sr;
  const key = JSON.stringify([eq.bands, at, $('eqLinear').checked, input[0].length]);
  if (key === reductionKey || reductionBusy) return reductionValue;
  const noise = eq.bands.some((x) => x.on && x.spectral && x.mode === 'noise');
  const a = Math.max(0, Math.round(at - (noise ? 1.6 : 0.25) * sr)), b = Math.min(input[0].length, Math.round(at + 4096));
  reductionBusy = true;
  previewEngine('reduction', {
    track: input.map((ch) => ch.slice(a, b)), sr, bands: eq.bands, linear: $('eqLinear').checked, at: at - a, lead: noise ? 1500 : 200,
  })
    .then((value) => {
      reductionKey = key;
      reductionValue = value;
      scheduleEqDraw();
    })
    .catch((e) => console.error(e))
    .finally(() => { reductionBusy = false; });
  return reductionValue;
}

// Between the analysis bins, so the line is smooth even where bins are far apart.
function reductionAt(red, f) {
  const p = Math.max(0, Math.min(red.db.length - 1, f / red.binHz)), k = Math.floor(p);
  return red.db[k] + (red.db[Math.min(red.db.length - 1, k + 1)] - red.db[k]) * (p - k);
}

let eqDrawn = 0;
const drawEq = () => Frame.ask(eqNow);
function eqNow() {
  // While playing, a dozen times a second is plenty: more leaves no time for clicks.
  if (source) {
    const now = performance.now();
    if (now - eqDrawn < 80) return;
    eqDrawn = now;
  }
  if (typeof drawMiniEqs === 'function') drawMiniEqs(); // minieq.js loads after this
  if (typeof drawFxViews === 'function') drawFxViews();
  if ($('eqPanel').hidden) return;
  const { g, w, h, ratio } = fit($('eq'));
  g.font = `${11 * ratio}px system-ui`;
  g.fillStyle = '#30353e';
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) g.fillRect(eqX(f, w), 0, 1, h);
  const marks12 = Array.from({ length: (2 * eqRange) / 12 - 1 }, (_, i) => 12 - eqRange + 12 * i);
  for (const db of marks12) g.fillRect(0, eqY(db, h), w, 1);
  g.fillStyle = '#98a0ab';
  for (const f of [100, 1000, 10000]) g.fillText(f < 1000 ? `${f} Hz` : `${f / 1000} kHz`, eqX(f, w) + 4, h - 4);
  for (const db of marks12) g.fillText(`${db > 0 ? '+' : ''}${db} dB`, 4, eqY(db, h) - 3);

  // The sound going into the equalizer, behind the curve.
  const input = eqInput();
  if (input) {
    const at = !source && !position() ? state.onsets[0] || 0 : position();
    const shown = columnsOf(Frame.analyse(input, state.sr, at, 8192), w);
    g.beginPath();
    g.moveTo(0, h);
    shown.forEach((db, x) => g.lineTo(x, Math.min(h, ((6 - db) / 96) * h)));
    g.lineTo(w, h);
    g.fillStyle = 'rgba(152, 160, 171, .18)';
    g.fill();
    // While dragging: the sound as it comes out of the equalizer.
    const pre = eqPreviewing() ? eqPreview(at, 8192) : null;
    if (pre) {
      const out = columnsOf(Frame.analyse(pre.track, state.sr, pre.at, 8192), w);
      g.beginPath();
      out.forEach((db, x) => (x ? g.lineTo(x, Math.min(h, ((6 - db) / 96) * h)) : g.moveTo(x, Math.min(h, ((6 - db) / 96) * h))));
      g.strokeStyle = 'rgba(76, 194, 255, .9)';
      g.lineWidth = ratio;
      g.stroke();
    }
  }

  // Each spectral band's range in green, and what it is doing right now in yellow.
  g.setLineDash([]);
  eq.bands.forEach((band) => {
    if (!band.on || !band.spectral || !drawnGain(band)) return;
    g.beginPath();
    g.moveTo(0, eqY(0, h));
    const shape = Frame.shape(band, state.sr, w);
    for (let x = 0; x <= w; x += 2) g.lineTo(x, eqY(drawnGain(band) * shape[x], h));
    g.lineTo(w, eqY(0, h));
    g.fillStyle = 'rgba(70, 210, 90, .16)';
    g.fill();
  });
  const extra = input && eqIsOn() ? harmonicsNow(eq.bands, input, !source && !position() ? state.onsets[0] || 0 : position()) : null;
  if (extra) { // the harmonics the distortion is adding, on the scale of the sound behind
    g.beginPath();
    columnsOf(extra, w).forEach((db, x) => (x ? g.lineTo(x, Math.min(h, ((6 - db) / 96) * h)) : g.moveTo(x, Math.min(h, ((6 - db) / 96) * h))));
    g.strokeStyle = '#ffcd28';
    g.lineWidth = 1.5 * ratio;
    g.stroke();
  }
  if (input && eqIsOn() && eq.bands.some((b) => b.on && b.spectral && !DSP.isDistort(b) && (b.gain || b.mode === 'compress'))) {
    const at = !source && !position() ? state.onsets[0] || 0 : position();
    const red = eqReduction(at);
    if (red) {
      g.beginPath();
      g.moveTo(0, eqY(0, h));
      for (let x = 0; x <= w; x += 1) {
        g.lineTo(x, eqY(clamp(reductionAt(red, eqF(x, w)), -eqRange, eqRange), h));
      }
      g.lineTo(w, eqY(0, h));
      g.fillStyle = 'rgba(255, 205, 40, .22)';
      g.fill();
      g.beginPath();
      for (let x = 0; x <= w; x += 1) {
        const y = eqY(clamp(reductionAt(red, eqF(x, w)), -eqRange, eqRange), h);
        if (x) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.strokeStyle = '#ffcd28';
      g.lineWidth = 2 * ratio;
      g.stroke();
    }
  }

  // A compressor's threshold, on the same scale as the sound behind: what pokes above it is turned
  // down. The figure is how far that is being done at this moment.
  eq.bands.forEach((band, i) => {
    if (!band.on || !band.spectral || band.mode !== 'compress') return; // (ordinary bands: below)
    const level = band.level === undefined ? -30 : band.level, y = ((6 - level) / 96) * h;
    g.strokeStyle = eqColours[i % 8];
    g.lineWidth = 1.5 * ratio;
    g.setLineDash([3, 4]);
    g.beginPath();
    let open = false, most = 0;
    const red = reductionValue;
    for (let x = 0; x <= w; x += 2) {
      const shape = DSP.bandShape(band, state.sr, eqF(x, w));
      if (red) most = Math.min(most, reductionAt(red, eqF(x, w)) - band.gain * shape);
      if (shape < 0.5) { open = false; continue; }
      if (open) g.lineTo(x, y); else g.moveTo(x, y);
      open = true;
    }
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = eqColours[i % 8];
    g.fillText(`threshold ${level} dB, pulling ${most.toFixed(1)} dB`, clamp(eqX(band.freq, w) - 60 * ratio, 4, w - 190 * ratio), y - 4 * ratio);
  });
  // A compressor on an ordinary band: its shape as it is this moment.
  eq.bands.forEach((band) => {
    if (!band.on || !DSP.isDynamic(band) || !input) return;
    const pulling = Frame.bandNow('dynamicNow', input, state.sr, band, source ? position() : position() || (state.onsets[0] || 0) + 0.05 * state.sr);
    const shape = Frame.shape(band, state.sr, w);
    const yAt = (x) => eqY(clamp((band.gain - pulling) * shape[x], -eqRange, eqRange), h);
    g.beginPath();
    g.moveTo(0, eqY(0, h));
    for (let x = 0; x <= w; x += 2) g.lineTo(x, yAt(x));
    g.lineTo(w, eqY(0, h));
    g.fillStyle = 'rgba(255, 205, 40, .25)';
    g.fill();
    g.strokeStyle = '#ffcd28';
    g.lineWidth = 2 * ratio;
    g.stroke();
    g.fillStyle = '#ffcd28';
    g.fillText(`threshold ${band.level} dB, pulling ${(-pulling).toFixed(1)} dB`, clamp(eqX(band.freq, w) - 60 * ratio, 4, w - 190 * ratio), eqY(0, h) - 14 * ratio);
  });
  g.lineWidth = 1;

  const curve = (bands, colour, width) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.beginPath();
    const total = Frame.responses(bands, state.sr, w);
    for (let x = 0; x <= w; x += 2) {
      const y = eqY(total(x), h);
      if (x) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  };
  eq.bands.forEach((band, i) => {
    if (!band.on) return;
    // Dashed: spectral (the most it can do). Dotted: new sound added in this range.
    g.setLineDash(adds(band) ? [2, 4] : band.spectral ? [6, 5] : []);
    if (band.spectral && !adds(band)) {
      // The most it can move each frequency: its gain, weighted by its shape.
      g.strokeStyle = `${eqColours[i % 8]}dd`;
      g.lineWidth = ratio;
      g.beginPath();
      const shape = Frame.shape(band, state.sr, w);
      for (let x = 0; x <= w; x += 2) {
        const y = eqY(drawnGain(band) * shape[x], h);
        if (x) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
      return;
    }
    const shown = adds(band) ? { ...band, add: 'off', type: 'bell' } : band;
    curve([shown], `${eqColours[i % 8]}${adds(band) ? 'dd' : '66'}`, ratio);
  });
  g.setLineDash([]);
  curve(eq.bands.filter((b) => !b.spectral), allEqs ? colourOf(eq.fx ? eq.track : null) : '#fff', 2.5 * ratio);
  // The other equalizers in the scene, each in its track's colour, with small dots to pick them by.
  if (allEqs) {
    for (const other of everyEq()) {
      if (other === eq) continue;
      const colour = colourOf(other.fx ? other.track : null), on = other.bands.filter((b) => b.on !== false);
      g.setLineDash([]);
      curve(on.filter((b) => !b.spectral), colour, 1.5 * ratio);
      g.setLineDash([6, 5]);
      on.filter((b) => b.spectral && (b.gain || b.mode === 'compress')).forEach((band) => {
        g.beginPath();
        const shape = Frame.shape(band, state.sr, w);
        for (let x = 0; x <= w; x += 2) {
          const y = eqY(band.gain * shape[x], h);
          if (x) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.stroke();
      });
      g.setLineDash([]);
      g.fillStyle = colour;
      for (const band of other.bands) {
        g.beginPath();
        g.arc(eqX(band.freq, w), eqY(usesGain(band) ? band.gain : 0, h), 5 * ratio, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  eqTabs();
  eq.bands.forEach((band, i) => {
    g.beginPath();
    g.arc(eqX(band.freq, w), eqY(usesGain(band) ? band.gain : 0, h), 8 * ratio, 0, Math.PI * 2);
    g.fillStyle = band.on ? eqColours[i % 8] : '#555';
    g.fill();
    if (i === eq.selected) { g.strokeStyle = '#fff'; g.lineWidth = 2 * ratio; g.stroke(); }
    g.fillStyle = '#000';
    g.fillText(String(i + 1), eqX(band.freq, w) - 3 * ratio, eqY(usesGain(band) ? band.gain : 0, h) + 4 * ratio);
  });
  g.lineWidth = 1;
}

function showBand() {
  const band = eq.bands[eq.selected];
  $('bandControls').hidden = !band;
  if (!band) return;
  $('bandType').value = band.type;
  $('bandFreq').value = Math.round(band.freq);
  $('bandGain').value = band.gain.toFixed(1);
  $('bandGain').disabled = !usesGain(band);
  [$('bandQ').min, $('bandQ').max] = qLimits(band);
  $('bandQ').value = band.q.toFixed(2);
  $('bandComp').checked = band.mode === 'compress';
  $('bandComp').closest('label').hidden = adds(band) || band.type === 'allpass';
  $('bandOn').checked = band.on;
  $('bandSlope').value = band.slope;
  $('bandSlope').disabled = band.type === 'notch' && band.spectral;
  $('bandSpectral').checked = band.spectral;
  $('bandSpectral').disabled = adds(band) || band.type === 'allpass';
  for (const [id, key] of [['bandThreshold', 'threshold'], ['bandAttack', 'attack'], ['bandRelease', 'release']]) $(id).value = band[key];
  showSpectralBand(band);
  showBandMods(band);
  // A band of an equalizer in a chain can have curves drawn for it. (The master's own equalizer is
  // not an effect, so can't.)
  for (const [id, key, name, min, max] of [['bandFreq', 'freq', 'Freq', 20, 20000], ['bandGain', 'gain', 'Gain', -48, 48], ['bandQ', 'q', 'Q', 0.1, 30]]) {
    const row = $(id).closest('label');
    if (eq.fx) autoTarget(row, eq.fx, { key: `bands.${eq.selected}.${key}`, label: `Band ${eq.selected + 1} ${name}`, min, max, step: 0, log: key !== 'gain' });
    else row.autoSpec = null;
  }
  // Only the master's bands can be handed to a track.
  const to = state.selected;
  $('bandToTrack').hidden = !isMasterEq();
  $('bandToTrack').disabled = !to;
  $('bandToTrack').textContent = to ? `Make on track: ${to.name}` : 'Make on track (select one first)';
}

// LFOs and envelope followers on the band's frequency, gain and Q: right-click one of them.
function showBandMods(band) {
  $('bandMods').replaceChildren(modList(band, bandInfo, state.selected, () => { showBand(); audioChanged(); }));
}
// (As a newly added band has them. A band's frequency has no one default.)
for (const [id, value] of Object.entries({ bandGain: 0, bandQ: 1, bandThreshold: 6, bandAttack: 10, bandRelease: 100, bandDrive: 12, bandLevel: -30, bandRatio: 4, bandSharpness: 5 })) $(id).knobDefault = value;
for (const [id, key] of [['bandFreq', 'freq'], ['bandGain', 'gain'], ['bandQ', 'q']]) {
  $(id).closest('label').oncontextmenu = (e) => {
    const band = eq.bands[eq.selected];
    if (band && !band.spectral) modMenuFor(e, band, bandInfo, key, () => { showBand(); audioChanged(); });
  };
}

function showSpectralBand(band) {
  document.querySelectorAll('.spectralOnly').forEach((el) => { el.hidden = !band.spectral || adds(band); });
  $('bandMode').value = band.mode || 'peaks';
  const compress = band.mode === 'compress';
  document.querySelectorAll('.compressOnly').forEach((el) => { el.hidden = !compress || adds(band); });
  if (compress) document.querySelectorAll('.timing').forEach((el) => { el.hidden = adds(band); });
  // The compressor has its own threshold, and always uses it.
  for (const id of ['bandGate', 'bandThreshold']) $(id).closest('label').hidden = $(id).closest('label').hidden || compress;
  const distort = band.mode === 'distort';
  document.querySelectorAll('.distortOnly').forEach((el) => { el.hidden = !distort || !band.spectral || adds(band); });
  if (distort) {
    document.querySelectorAll('.timing').forEach((el) => { el.hidden = true; });
    for (const id of ['bandGate', 'bandThreshold']) $(id).closest('label').hidden = true;
  }
  // A hit has no attack to set: only how long it takes to die away.
  const transient = band.mode === 'transient';
  document.querySelectorAll('.transientOnly').forEach((el) => { el.hidden = !transient || !band.spectral || adds(band); });
  if (transient) for (const id of ['bandTimingOn', 'bandAttack']) $(id).closest('label').hidden = true;
  $('bandSharpness').value = band.sharpness === undefined ? 5 : band.sharpness;
  $('bandSolo').checked = !!band.solo;
  $('bandNoFft').checked = !!band.noFft;
  if (band.noFft) $('bandSharpness').closest('label').hidden = true; // (nothing to be sharp about)
  $('releaseName').textContent = transient ? 'Decay' : 'Release';
  $('bandShaper').value = band.shaper || 'tube';
  $('bandDrive').value = band.drive === undefined ? 12 : band.drive;
  $('bandLevel').value = band.level === undefined ? -30 : band.level;
  $('bandRatio').value = band.ratio || 4;
  $('gateName').textContent = band.mode === 'noise' ? 'Noise margin' : transient ? 'Hit threshold' : 'Threshold';
  $('bandGate').checked = band.gated !== false;
  $('bandThreshold').disabled = band.gated === false;
  $('bandTimingOn').checked = band.timing !== false;
  $('bandAttack').disabled = $('bandRelease').disabled = !transient && band.timing === false;
}

// `done` is false while dragging, so the audio is only rebuilt on release.
function eqChanged(done) {
  adoptMasterEq();
  showBand();
  eqLive = !done;
  if (done && rendering) { eqLive = true; rendering.then(() => { eqLive = false; draw(); }); }
  if (done) {
    audioChanged();
    draw();
  } else scheduleEqDraw();
}

// Dragging fires far more events than the screen can show: each picture is drawn once a frame at most.
function scheduleEqDraw() {
  if (state.tracks.length) drawSpectrum();
  drawEq();
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function eqPoint(event) {
  const box = $('eq').getBoundingClientRect();
  const x = event.clientX - box.left, y = event.clientY - box.top;
  const hit = eq.bands.findIndex((b) =>
    Math.hypot(eqX(b.freq, box.width) - x, eqY(usesGain(b) ? b.gain : 0, box.height) - y) < 11);
  return { box, x, y, hit, freq: clamp(eqF(x, box.width), 20, 20000), gain: clamp(((box.height / 2 - y) / (box.height / 2)) * eqRange, -eqRange, eqRange) };
}

// In "All tracks", a press on another equalizer's dot turns to that equalizer.
function reachFor(event) {
  const p = eqPoint(event);
  if (!allEqs || p.hit >= 0) return p;
  for (const other of everyEq()) {
    const hit = other === eq ? -1 : other.bands.findIndex((b) =>
      Math.hypot(eqX(b.freq, p.box.width) - p.x, eqY(usesGain(b) ? b.gain : 0, p.box.height) - p.y) < 8);
    if (hit < 0) continue;
    if (other.fx) openedEq = other.fx;
    pickEq(other.fx ? other.track : null);
    eq.selected = hit;
    return eqPoint(event);
  }
  return p;
}

function removeBand() {
  eq.bands.splice(eq.selected, 1);
  eq.selected = -1;
  eqChanged(true);
}

$('eq').ondblclick = (event) => {
  const p = reachFor(event);
  if (p.hit >= 0) {
    eq.selected = p.hit;
    return removeBand();
  }
  // The type suits where it was added: cuts at the far ends, shelves near them.
  const type = p.freq < 40 ? 'lowcut' : p.freq < 120 ? 'lowshelf' : p.freq > 14000 ? 'highcut' : p.freq > 7000 ? 'highshelf' : 'bell';
  eq.bands.push({
    type, freq: p.freq, gain: hasGain(type) ? p.gain : 0, q: type === 'bell' ? 1 : 0.71, slope: 12, on: true,
    spectral: false, threshold: 6, attack: 10, release: 100,
  });
  eq.selected = eq.bands.length - 1;
  eqChanged(true);
};

// Click a band on the master equalizer and then click a track: the band moves to that track.
let carried = null;
document.addEventListener('pointerdown', (event) => {
  const band = carried;
  if (event.target === $('eq') || !event.target.closest) return;
  carried = null;
  const lane = event.target.closest('#lanes .lane');
  const from = graphOf(state.masterTrack)?.params.bands;
  if (!band || !lane || !from?.includes(band)) return;
  const track = state.tracks[[...$('lanes').children].indexOf(lane)];
  if (!track) return;
  from.splice(from.indexOf(band), 1);
  holderFor(state.masterTrack, graphOf(state.masterTrack)).selected = -1;
  if (!graphOf(track)) track.fx.push(newEffect('graph'));
  const to = holderFor(track, graphOf(track));
  to.bands.push(band);
  to.selected = to.bands.length - 1;
  state.selected = track;
  if (allEqs) eqPick = track;
  chainChanged();
  showSelected();
  showEq();
  drawEq();
  event.stopPropagation();
  event.preventDefault();
  status(`Band moved to ${track.name}.`);
}, true);

$('eq').onpointerdown = (event) => {
  const p = reachFor(event);
  eq.selected = p.hit;
  carried = isMasterEq() && p.hit >= 0 ? eq.bands[p.hit] : null;
  if (carried) status('Click a track to move this band to it.');
  eqChanged(false);
  if (p.hit < 0) return;
  const canvas = $('eq'), band = eq.bands[p.hit];
  let moved = false;
  canvas.setPointerCapture(event.pointerId);
  canvas.onpointermove = (e) => {
    let now = eqPoint(e);
    // At the edge: open the range by another 12 dB, at most twice a second while held there.
    if (usesGain(band) && (now.y < 12 || now.y > now.box.height - 12) && eqRange < EQ_MOST && performance.now() - eqWidenedAt > 500) {
      eqRange += 12;
      eqWidenedAt = performance.now();
      now = eqPoint(e);
    }
    moved = true;
    band.freq = now.freq;
    if (usesGain(band)) band.gain = now.gain;
    eqChanged(false);
    live(audioChanged);
  };
  canvas.onpointerup = () => {
    canvas.onpointermove = canvas.onpointerup = null;
    fitEqRange(); // back in, as far as the bands allow
    if (moved) eqChanged(true);
    else { eqLive = false; draw(); }
    drawEq();
  };
};

let wheelTimer;
$('eq').addEventListener('wheel', (event) => {
  const p = eqPoint(event);
  const band = eq.bands[p.hit]; // only over a band's dot, so the wheel otherwise scrolls
  if (!band || event.ctrlKey) return;
  event.preventDefault();
  band.q = clamp(band.q * (event.deltaY > 0 ? 0.87 : 1.15), ...qLimits(band));
  eqChanged(false);
  live(audioChanged);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => eqChanged(true), 250);
}, { passive: false });

for (const [id, key] of [['bandType', 'type'], ['bandSlope', 'slope'], ['bandFreq', 'freq'], ['bandGain', 'gain'], ['bandQ', 'q'],
  ['bandOn', 'on'], ['bandSpectral', 'spectral'], ['bandGate', 'gated'], ['bandTimingOn', 'timing'], ['bandMode', 'mode'], ['bandThreshold', 'threshold'], ['bandAttack', 'attack'], ['bandRelease', 'release'], ['bandLevel', 'level'], ['bandRatio', 'ratio'], ['bandShaper', 'shaper'], ['bandDrive', 'drive'], ['bandSharpness', 'sharpness'], ['bandSolo', 'solo'], ['bandNoFft', 'noFft']]) {
  $(id).onchange = () => {
    const band = eq.bands[eq.selected];
    if (!band) return;
    if (key === 'on' || key === 'spectral' || key === 'gated' || key === 'timing' || key === 'solo' || key === 'noFft') {
      band[key] = $(id).checked;
      // A spectral band with no range would do nothing, so give it a cut.
      if (key === 'spectral' && band.spectral && Math.abs(band.gain) < 1) band.gain = -12;
    } else if (key === 'type') {
      band.type = $(id).value;
      if (band.type === 'allpass') band.spectral = false; // it moves timing, not level
      if (band.type in SHAPE_GAIN && Math.abs(band.gain) < 1) band.gain = SHAPE_GAIN[band.type];
    } else if (key === 'mode') {
      // A compressor's gain is make-up, so it starts at nothing; the others need a range to work in.
      if ($(id).value === 'compress') setCompressor(band, true);
      else if ($(id).value === 'distort') Object.assign(band, { gain: 0, drive: band.drive === undefined ? 12 : band.drive, shaper: band.shaper || 'tube' });
      else if ((band.mode === 'compress' || band.mode === 'distort') && Math.abs(band.gain) < 1) band.gain = -12;
      // A hit dies away in moments, and needs less of a rise than a peak needs to stand out.
      // The band keeps its shape and place: only how it reacts changes.
      if ($(id).value === 'transient') Object.assign(band, { release: 30, threshold: 0, sharpness: 0, gated: true });
      else if (band.mode === 'transient') Object.assign(band, { release: 100, threshold: 6 });
      band.mode = $(id).value;
      // Noise is turned down gently and released at once; peaks the other way round.
      if (band.mode === 'noise' && band.attack === 10 && band.release === 100) { band.attack = 70; band.release = 5; }
      if (band.mode === 'peaks' && band.attack === 70 && band.release === 5) { band.attack = 10; band.release = 100; }
    }
    else if (key === 'slope') band.slope = Number($(id).value);
    else if (key === 'shaper') band.shaper = $(id).value;
    else {
      const [lo, hi] = {
        freq: [20, 20000], gain: [-EQ_MOST, EQ_MOST], q: qLimits(band), threshold: [0, 36], attack: [0, 500], release: [0, 2000],
        level: [-80, 0], ratio: [1, 100], drive: [0, 36], sharpness: [0, 10],
      }[key];
      band[key] = clamp(Number($(id).value) || 0, lo, hi);
    }
    fitEqRange();
    eqChanged(true);
  };
}
$('bandRemove').onclick = removeBand;
$('bandToTrack').onclick = () => {
  const band = eq.bands[eq.selected], track = state.selected;
  if (!band || !isMasterEq() || !track) return;
  eq.bands.splice(eq.selected, 1);
  eq.selected = -1;
  // The equalizer at the end of the chain takes it; if something else is last, one is added there.
  let fx = track.fx[track.fx.length - 1];
  if (!fx || fx.type !== 'graph') track.fx.push((fx = newEffect('graph')));
  fx.on = true;
  openedEq = fx;
  const holder = holderFor(track, fx);
  holder.bands.push(band);
  holder.selected = holder.bands.length - 1;
  if (allEqs) eqPick = track;
  chainChanged();
  showEq();
  showBand();
  drawEq();
  status(`Band moved to the end of ${track.name}’s effects.`);
};
$('bandComp').onchange = () => {
  const band = eq.bands[eq.selected];
  if (!band) return;
  setCompressor(band, $('bandComp').checked);
  fitEqRange();
  eqChanged(true);
};
$('eqAddNoise').onclick = () => {
  eq.bands.push({
    type: 'highshelf', freq: 400, gain: -24, q: 0.71, slope: 12, on: true, spectral: true, mode: 'noise',
    threshold: 6, attack: 70, release: 5, // clamp down gently, let go at once when something arrives
  });
  eq.selected = eq.bands.length - 1;
  eqChanged(true);
};
$('eqAll').onchange = () => {
  allEqs = $('eqAll').checked;
  eqPick = eq.fx ? eq.track : state.selected;
  if (eqPick && !graphOf(eqPick)) eqPick = null;
  showEq();
  fitEqRange();
  drawEq();
};
$('eqLinear').onchange = () => { eq.linear = $('eqLinear').checked; eqChanged(true); };

$('specOn').onchange = () => {
  $('spectrumLane').hidden = !$('specOn').checked;
  peaks = null;
  draw();
};
$('gramOn').onchange = () => {
  $('gramLane').hidden = !$('gramOn').checked;
  draw();
};
$('gram').onpointerdown = (event) => {
  state.cursor = Math.min(length(), Math.max(0, snapAt($('gram'), event)));
  if (source) play(state.cursor);
  else draw();
};
window.addEventListener('resize', drawEq);
drawEq();
