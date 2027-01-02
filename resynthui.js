// The sample-to-synth screen, and the sampler's "natural pitch" controls. Shares app.js's and
// tracks.js's state; the sound itself is in resynth.js.
'use strict';

const ResynthUI = (() => {
  const R = Resynth;
  let panel = null, track = null, settle = null;

  // Settings are replaced rather than altered, so what was made before is known to be out of date.
  function change(more, hearIt) {
    track.resynth = { ...track.resynth, ...more };
    clearTimeout(settle);
    settle = setTimeout(() => { if (state.tracks.includes(track)) { notesChanged(track); drawGram(); if (hearIt) hear(); } }, 150);
  }
  function playOriginal() {
    const s = track.resynth;
    audioContext = audioContext || new AudioContext();
    audioContext.resume();
    const buffer = audioContext.createBuffer(1, s.original.length, s.model.sr);
    buffer.copyToChannel(s.original, 0);
    const node = audioContext.createBufferSource();
    node.buffer = buffer;
    node.connect(audioContext.destination);
    node.start();
    last = { track, began: performance.now(), original: true };
  }

  // ------------------------------------------------- the playback marker and the spectrogram
  let last = null; // what was last played by hand: { track, began, held, off, original }
  let area = null, gram = null, line = null, following = false, drawn = '';
  // A note of `t`'s has been started by hand, to last `held` seconds. Returns what says it was let go.
  function heard(t, held) {
    const note = (last = { track: t, began: performance.now(), held });
    return () => { note.off = performance.now(); };
  }
  // How far along the sound (0 to 1) a note `t` seconds old is, or null once it has ended.
  function along(s, t, held) {
    const long = s.model.length / s.model.sr, speed = Math.max(0.05, s.speed || 1), loop = s.mode === 'loop';
    if (t < 0 || t > (loop || s.hold ? held + (s.release ?? 120) / 1000 : long / speed)) return null;
    if (s.hold) return Math.max(0, Math.min(1, s.position));
    let p = t * speed;
    const a = Math.min(0.98, Math.max(0, s.loopStart || 0)) * long, size = Math.max(0.005, Math.min((s.loopMs || 500) / 1000, long - a));
    if (loop && p >= a + size) p = a + ((p - a) % size);
    return Math.min(1, p / long);
  }
  // Where the song or the hand-played note is in the sound.
  function playing() {
    const s = track.resynth;
    if (!s.model) return null;
    if (source) {
      const { bpm, offset } = grid(), now = position() / state.sr - offset;
      let found = null;
      for (const n of track.notes) {
        const u = along(s, now - (n.start * 60) / bpm, (n.length * 60) / bpm);
        if (u !== null && (!found || n.start > found.start)) found = { u, start: n.start };
      }
      return found && found.u;
    }
    if (!last || last.track !== track || (last.off && performance.now() - last.off > 120)) return null;
    const t = (performance.now() - last.began) / 1000;
    if (!last.original) return along(s, t, last.held);
    const long = s.original.length / s.model.sr;
    return t <= long ? t / long : null;
  }
  function follow() {
    if (!panel || panel.hidden) { following = false; return; }
    requestAnimationFrame(follow);
    const u = line && line.isConnected ? playing() : null, canvas = gram;
    if (!line) return;
    line.hidden = u === null || !canvas;
    if (!line.hidden) line.style.transform = `translateX(${canvas.offsetLeft + u * canvas.clientWidth}px)`;
  }
  // The sound as it is set, laid out along the same run as the rows under it.
  function drawGram() {
    const s = track.resynth, canvas = gram;
    if (!canvas || !canvas.isConnected || !s.model) return;
    const key = JSON.stringify([s.name, s.model.length, s.engine, s.values, s.curves, s.delayMs, s.size]);
    if (key === drawn && canvas.dataset.done) return;
    drawn = key;
    setTimeout(() => {
      if (canvas !== gram || key !== drawn) return;
      const sr = s.model.sr, long = s.model.length;
      // At its own speed and played once through, so that left to right is the way along the sound.
      const data = R.render(s.model, { ...s, speed: 1, mode: 'once', hold: false }, 0, long, sr);
      const N = 2048, w = canvas.width, h = canvas.height, g = canvas.getContext('2d'), image = g.createImageData(w, h);
      const window_ = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      const re = new Float64Array(N), im = new Float64Array(N), top = Math.min(20000, sr / 2);
      const bins = Array.from({ length: h + 1 }, (_, y) => (30 * (top / 30) ** (1 - y / h) * N) / sr);
      for (let x = 0; x < w; x++) {
        const from = Math.round((x / w) * long) - N / 2;
        for (let i = 0; i < N; i++) { re[i] = (data[from + i] || 0) * window_[i]; im[i] = 0; }
        DSP.fft(re, im, false);
        for (let y = 0; y < h; y++) {
          const lo = Math.max(0, Math.floor(bins[y + 1])), hi = Math.min(N / 2, Math.max(lo + 1, Math.ceil(bins[y])));
          let most = 0;
          for (let k = lo; k < hi; k++) most = Math.max(most, re[k] * re[k] + im[k] * im[k]);
          // 0 at 80 dB below a full-level sine, 1 at it.
          const v = Math.max(0, Math.min(1, 1 + (10 * Math.log10(most / ((N / 4) * (N / 4)) + 1e-12)) / 80)), at = 4 * (y * w + x);
          image.data[at] = 255 * Math.min(1, v * 1.8);
          image.data[at + 1] = 255 * Math.max(0, v * 1.5 - 0.45);
          image.data[at + 2] = 255 * (v < 0.5 ? v : Math.max(0, 1.5 - 2 * v) + Math.max(0, v - 0.8) * 3);
          image.data[at + 3] = 255;
        }
      }
      g.putImageData(image, 0, 0);
      g.fillStyle = 'rgba(255,255,255,.7)';
      g.font = '10px system-ui';
      for (const hz of [100, 1000, 10000]) if (hz < top) g.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, 3, h * (1 - Math.log(hz / 30) / Math.log(top / 30)) + 3);
      canvas.dataset.done = '1';
    }, 30);
  }
  function hear() {
    const s = track.resynth;
    if (s.model && !source) playNote(track, s.root, 2, Math.min(8, s.model.length / s.model.sr + 2));
  }
  function take(data, sr, name) {
    status(`Taking ${name} apart…`);
    setTimeout(() => {
      const model = R.analyse(data, sr);
      model.f0 = R.fundamental(model);
      const root = Math.max(12, Math.min(108, Math.round(R.midiOf(model.f0))));
      track.resynth = { ...R.fresh(), model, name, root, original: data };
      track.notes = [{ pitch: root, start: 0, length: Math.max(1, (data.length / sr) * (grid().bpm / 60)) }];
      notesChanged(track);
      showRoll();
      show();
      status(`${name}: ${model.partials.length} partials and the leftover noise.`);
    }, 20);
  }
  // A sound saved by an earlier version is taken apart afresh from its recording; the settings stay.
  function again() {
    const t = track, s = t.resynth;
    status(`Taking ${s.name} apart…`);
    setTimeout(() => {
      const model = R.analyse(s.original, s.model.sr);
      model.f0 = R.fundamental(model);
      t.resynth = { ...t.resynth, model };
      notesChanged(t);
      show();
      status(`${s.name}: taken apart again.`);
    }, 20);
  }
  // How much of the recording is not in the sine waves, by energy.
  function left(s) {
    let e = 0, all = 0;
    for (const v of s.model.noise) e += v * v;
    for (const v of s.original || []) all += v * v;
    return all ? Math.round((100 * e) / all) : 0;
  }
  async function load(file) {
    try {
      const read = await decode(file);
      take(Synth.trim(DSP.mono(read.track), read.sr).slice(0, read.sr * 20), read.sr, file.name.replace(/\.[^.]+$/, ''));
    } catch (e) { console.error(e); status(`Couldn't read ${file.name}.`); }
  }
  // Two sounds to try it with: a struck drum, and a slow swelling chord that changes as it goes.
  const DEMOS = {
    'Demo drum': (sr) => Demo.drums(sr, 1).slice(Math.round(sr * 0.1), Math.round(sr * 0.45)),
    'Demo evolving tone': (sr) => Float32Array.from({ length: sr * 3 }, (_, i) => {
      const t = i / sr;
      let v = 0;
      for (let h = 1; h <= 14; h++) v += (Math.exp(-(((h - 2 - t * 3.5) / 1.6) ** 2)) + 0.3 / h) * Math.sin(2 * Math.PI * 130.81 * h * t + 0.3 * h * Math.sin(2 * Math.PI * 4 * t) * (t / 3));
      return v * 0.18 * Math.min(1, t / 0.15, (3 - t) / 0.4);
    }),
  };

  // One setting's run along the sound. Click: a point. Drag it. Double-click: remove it.
  function lane(spec) {
    const [key, label] = spec, s = () => track.resynth;
    const canvas = make('canvas', { width: 1200, height: 44, className: 'laneDraw', title: 'Click to add a point, drag it, double-click to remove it' });
    const out = make('output');
    const knob = make('input', { type: 'range', min: 0, max: 1, step: 0.002 });
    const text = (v) => `${Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(2)}${spec[5]}`;
    const paint = () => {
      const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, curve = s().curves[key];
      g.fillStyle = curve ? '#1d2733' : '#171a20';
      g.fillRect(0, 0, w, h);
      g.strokeStyle = curve ? '#7fd6ff' : '#4a5566';
      g.beginPath();
      for (let px = 0; px <= w; px += 2) { const y = h - 3 - R.unit(spec, R.valueAt(s(), spec, px / w)) * (h - 6); if (px) g.lineTo(px, y); else g.moveTo(px, y); }
      g.stroke();
      g.fillStyle = '#fff';
      for (const [u, v] of curve || []) g.fillRect(u * w - 3, h - 3 - v * (h - 6) - 3, 6, 6);
      g.fillStyle = '#ffb454';
      g.fillRect(s().position * w, 0, 1, h);
      out.textContent = text(R.valueAt(s(), spec, s().position));
    };
    const setCurve = (points) => {
      const curves = { ...s().curves };
      if (points && points.length) curves[key] = points; else delete curves[key];
      change({ curves });
      paint();
    };
    // The knob sets the whole setting, or, with a curve, moves all of it up or down.
    knob.value = R.unit(spec, R.valueAt(s(), spec, s().position));
    knob.oninput = () => {
      const curve = s().curves[key];
      if (curve) {
        const by = Number(knob.value) - R.unit(spec, R.valueAt(s(), spec, s().position));
        setCurve(curve.map(([u, v]) => [u, Math.max(0, Math.min(1, v + by))]));
      } else { change({ values: { ...s().values, [key]: R.fromUnit(spec, Number(knob.value)) } }); paint(); }
    };
    knob.onchange = hear;
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      const r = canvas.getBoundingClientRect();
      const at = (e) => [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (((e.clientY - r.top) / r.height) * canvas.height - 3) / (canvas.height - 6)))];
      const [u, v] = at(down);
      let points = (s().curves[key] || []).map((p) => p.slice());
      let n = points.findIndex((p) => Math.abs(p[0] - u) * r.width < 8 && Math.abs(p[1] - v) * r.height < 10);
      if (down.detail >= 2) { if (n >= 0) { points.splice(n, 1); setCurve(points); hear(); } return; }
      if (n < 0) {
        // A first point keeps the knob's value at both ends, so only the new one stands out.
        if (!points.length) { const base = R.unit(spec, s().values[key]); points = [[0, base], [1, base]]; }
        const added = [u, v];
        points.push(added);
        points.sort((a, b) => a[0] - b[0]);
        n = points.indexOf(added);
        setCurve(points);
      }
      const move = (e) => {
        const [x, y] = at(e), low = n ? points[n - 1][0] : 0, high = n + 1 < points.length ? points[n + 1][0] : 1;
        points = points.map((p, j) => (j === n ? [Math.max(low, Math.min(high, x)), y] : p));
        setCurve(points);
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); knob.value = R.unit(spec, R.valueAt(s(), spec, s().position)); hear(); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    paint();
    const row = make('div', { className: 'lane2' }, make('span', { textContent: label }), knob, out, canvas,
      make('button', { textContent: '✕', title: 'Remove this curve', onclick: () => { setCurve(null); hear(); } }));
    row.paint = () => { knob.value = R.unit(spec, R.valueAt(s(), spec, s().position)); knob.dispatchEvent(new Event('knobset')); paint(); };
    return row;
  }

  function show() {
    if (!panel || panel.hidden) return;
    const s = track.resynth;
    const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
    file.onchange = () => { if (file.files[0]) load(file.files[0]); };
    const head = make('div', { className: 'beatHead' }, make('strong', { textContent: 'SAMPLE TO SYNTH' }),
      make('button', { textContent: 'Load a sample', onclick: () => file.click() }), file,
      ...Object.keys(DEMOS).map((name) => make('button', { textContent: name, onclick: () => take(DEMOS[name](48000), 48000, name) })),
      make('button', { textContent: 'Close', onclick: () => { panel.hidden = true; showChain(); showRoll(); } }));
    if (!s.model) { panel.replaceChildren(head, make('p', { textContent: 'Load a recording (a drum hit, a note, a pad): it is taken apart into moving sine waves and leftover noise, which you can then change.' })); return; }
    const f = R.fresh(), HOMES = { 'Loop from': f.loopStart, 'Loop length': f.loopMs, Speed: f.speed, Release: f.release, 'Delay time': f.delayMs, 'Reverb size': f.size, Position: f.position };
    const slider = (label, value, min, max, step, text, set, title) => {
      const input = make('input', { type: 'range', min, max, step, value }), out = make('output', { textContent: text(value) });
      input.knobDefault = HOMES[label];
      input.oninput = () => { const v = Number(input.value); out.textContent = text(v); set(v); };
      input.onchange = hear;
      return make('label', { title }, label, input, out);
    };
    const mode = make('select', {}, new Option('One hit', 'once'), new Option('Loop', 'loop'));
    mode.value = s.mode;
    mode.onchange = () => { change({ mode: mode.value }, true); };
    const hold = make('input', { type: 'checkbox', checked: s.hold });
    hold.onchange = () => change({ hold: hold.checked }, true);
    const engine = make('select', { className: 'engine', title: 'How the sound is made again' }, ...R.ENGINES.map(([v, t]) => new Option(t, v)));
    engine.value = s.engine || 'additive';
    engine.onchange = () => { change({ engine: engine.value }, true); show(); };
    const lanes = R.settingsOf(s.engine || 'additive').map(lane);
    const bar = make('div', { className: 'beatBar' },
      make('button', { textContent: '▶ Hear it', onclick: hear }),
      make('button', { textContent: '▶ Original', onclick: playOriginal }),
      make('label', {}, 'Mode ', engine),
      make('label', {}, 'Plays ', mode),
      slider('Loop from', s.loopStart, 0, 0.95, 0.005, (v) => `${Math.round(v * 100)}%`, (v) => change({ loopStart: v })),
      slider('Loop length', s.loopMs, 20, 4000, 10, (v) => `${v} ms`, (v) => change({ loopMs: v })),
      slider('Speed', s.speed, 0.1, 3, 0.05, (v) => `${v.toFixed(2)}×`, (v) => change({ speed: v }), 'How fast it moves through the recording, without changing pitch'),
      slider('Release', s.release, 5, 3000, 5, (v) => `${v} ms`, (v) => change({ release: v })),
      slider('Delay time', s.delayMs, 10, 1500, 5, (v) => `${v} ms`, (v) => change({ delayMs: v })),
      slider('Reverb size', s.size, 0, 1, 0.01, (v) => v.toFixed(2), (v) => change({ size: v })));
    const sweep = make('div', { className: 'beatBar sweep' },
      slider('Position', s.position, 0, 1, 0.001, (v) => `${Math.round(v * 100)}%`, (v) => { change({ position: v }); for (const l of lanes) l.paint(); }, 'Sweeps through the sound: the settings below show what they are there'),
      make('label', { title: 'Stay at this position while a note is held, so the knob sweeps what you hear' }, hold, ' Hold here'));
    const about = `${s.name}: ${s.model.partials.length} partials, root ${noteName2(s.root)}. ${s.model.v === 2 && s.original ? `The leftover (noise and hits, which Noise level turns) holds ${left(s)}% of the sound. ` : ''}Click in a row below to draw how that setting changes along the sound.`;
    const older = s.model.v !== 2 && s.original ? [make('button', { textContent: 'Analyse again (closer to the original)', onclick: again })] : [];
    gram = make('canvas', { width: 700, height: 170, className: 'gram', title: 'Spectrogram of the sound as it is set: low notes at the bottom' });
    line = make('div', { className: 'playhead', hidden: true });
    area = make('div', { className: 'sweepArea' },
      make('div', { className: 'lane2' }, make('span', { textContent: 'Spectrogram' }), make('span'), make('span'), gram, make('span')), ...lanes, line);
    panel.replaceChildren(head, make('small', { textContent: about }), ...older, bar, sweep, area);
    drawGram();
    if (!following) { following = true; requestAnimationFrame(follow); }
  }

  function open(t) {
    if (!panel) {
      panel = make('div', { id: 'resynthPanel', hidden: true });
      document.body.append(panel);
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && FloatWin.keys(panel)) { panel.hidden = true; showChain(); } });
    }
    track = t;
    soundOf(track);
    panel.hidden = false;
    show();
  }
  function device(t, pick) {
    soundOf(t);
    return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Sample to synth' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), make('button', { textContent: 'Open', onclick: () => open(t) }),
        make('small', { textContent: t.resynth.model ? `${t.resynth.name}, rebuilt.` : 'Load a recording and change what it is made of.' })));
  }

  // ------------------------------------------------------------ natural pitch in the sampler
  const note = (data, sr, name) => {
    const model = R.analyse(data, sr);
    model.f0 = R.fundamental(model);
    return { pitch: Math.round(R.midiOf(model.f0)), name, model };
  };
  function samplerControls(t) {
    const s = t.sample;
    const set = (more) => { t.sample = { ...t.sample, ...more }; notesChanged(t); showChain(); };
    const tick = make('input', { type: 'checkbox', checked: !!s.natural });
    tick.onchange = () => {
      if (!tick.checked) return set({ natural: false });
      if (!s.data || !s.data.length) { tick.checked = false; return status('Load a sample first.'); }
      status('Learning the sound…');
      setTimeout(() => { const cut = s.data.slice(Math.floor((s.start || 0) * s.data.length), Math.ceil((s.end ?? 1) * s.data.length)); const own = note(cut.slice(0, s.sr * 10), s.sr, s.name); set({ natural: true, refs: [{ ...own, pitch: s.root }, ...(s.refs || []).slice(1)] }); status('Natural pitch is on. Add the same instrument at another pitch to teach it more.'); }, 20);
    };
    const parts = [make('label', { title: 'New notes are made as the instrument would sound at that pitch, not by speeding the recording up or down' }, tick, ' Natural pitch')];
    if (s.natural) {
      const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
      file.onchange = async () => {
        if (!file.files[0]) return;
        try {
          const read = await decode(file.files[0]);
          const made = note(Synth.trim(DSP.mono(read.track), read.sr).slice(0, read.sr * 10), read.sr, file.files[0].name.replace(/\.[^.]+$/, ''));
          set({ refs: [...t.sample.refs, made] });
          status(`${made.name} heard as ${noteName2(made.pitch)}. Correct it if that is wrong.`);
        } catch (e) { console.error(e); status(`Couldn't read ${file.files[0].name}.`); }
      };
      s.refs.forEach((r, n) => {
        const pitch = make('input', { type: 'number', min: 12, max: 108, value: r.pitch, style: 'width:56px', title: 'MIDI note number (60 is middle C)' });
        pitch.onchange = () => set({ refs: t.sample.refs.map((q, k) => (k === n ? { ...q, pitch: Number(pitch.value) || q.pitch } : q)), ...(n ? {} : { root: Number(pitch.value) || t.sample.root }) });
        parts.push(make('div', { className: 'actions' }, `${r.name || 'Note'} is ${noteName2(r.pitch)} `, pitch,
          ...(n ? [make('button', { textContent: '✕', onclick: () => set({ refs: t.sample.refs.filter((_, k) => k !== n) }) })] : [])));
      });
      parts.push(make('button', { textContent: 'Add the same instrument at another pitch', onclick: () => file.click() }), file);
    }
    return make('div', { className: 'natural' }, ...parts);
  }

  $('addResynth').onclick = () => {
    addMidiTrack();
    const t = state.selected;
    t.name = t.name.replace('MIDI', 'Resynth');
    t.instrument = 'Resynth';
    t.resynth = R.fresh();
    lanes();
    showChain();
    showRoll();
    open(t);
  };

  return { current: () => (panel && !panel.hidden ? track : null), device, open, heard, samplerControls, take: (t, data, sr, name) => { open(t); take(data, sr, name); } };
})();
