// The painted synth's screen: the canvas, brushes, layers and playback. Shares app.js's and
// tracks.js's state; the painting and the sound are in paint.js.
'use strict';

const PaintUI = (() => {
  const P = Paint, W = P.COLS, H = P.ROWS;
  let panel = null, track = null, canvas, over, tool = 'paint', chosen = 0, alone = false;
  const brush = { ...P.BRUSH };
  let undo = [], redo = [], player = null, started = 0, settle = null, redraw = 0;
  let wav = null; // the waveform view and the selections, in paintwave.js
  // Tools that pick part of the spectrogram rather than paint on it.
  const PICKERS = [['select', 'Select'], ['lasso', 'Lasso']];

  const spec = () => track.paint;
  const current = () => spec().layers[Math.min(chosen, spec().layers.length - 1)];
  // Settings are replaced rather than altered, so what was made before is known to be out of date.
  function commit(more) {
    track.paint = { ...track.paint, ...more };
    clearTimeout(settle);
    settle = setTimeout(() => { if (state.tracks.includes(track)) notesChanged(track); if (player) start(true); ready(); }, 120);
    picture();
  }
  // A looping sound's root note is made while nothing else is going on, so a key plays it at once.
  let readying = 0;
  function ready() {
    clearTimeout(readying);
    readying = setTimeout(() => { const s = track && track.paint; if (s && s.mode === 'loop' && state.tracks.includes(track)) Paint.loopBuffer(s, state.sr || 48000, grid().bpm, 0); }, 60);
  }
  const remember = () => { undo.push(spec()); if (undo.length > 40) undo.shift(); redo = []; };
  const setLayer = (more, keep) => { if (!keep) remember(); commit({ layers: spec().layers.map((l, n) => (n === chosen ? { ...l, ...more } : l)) }); };
  const step = (from, to) => { if (!from.length) return; to.push(spec()); track.paint = from.pop(); chosen = Math.min(chosen, spec().layers.length - 1); wav.reset(); commit({}); show(); };

  // ------------------------------------------------------------------ picture
  const RAMP = [[0, 12, 14, 20], [0.25, 45, 30, 110], [0.5, 170, 40, 120], [0.75, 250, 120, 40], [1, 255, 250, 200]];
  const COLOURS = Array.from({ length: 256 }, (_, i) => {
    const v = i / 255, n = Math.max(1, RAMP.findIndex((s) => s[0] >= v)), a = RAMP[n - 1], b = RAMP[n], t = (v - a[0]) / (b[0] - a[0]);
    return [1, 2, 3].map((c) => a[c] + (b[c] - a[c]) * t);
  });
  function picture() {
    if (redraw) return;
    redraw = requestAnimationFrame(() => {
      redraw = 0;
      if (!panel || panel.hidden) return;
      wav.later();
      const g = canvas.getContext('2d'), img = g.createImageData(W, H);
      const [tone, noise] = P.composite(alone ? [{ ...current(), visible: true, opacity: 1, blend: 'add' }] : spec().layers);
      for (let y = 0; y < H; y++) {
        const row = (H - 1 - y) * W;
        for (let x = 0; x < W; x++) {
          const t = tone[row + x], n = noise[row + x], c = COLOURS[Math.round(Math.max(t, n) * 255)], o = (y * W + x) * 4;
          // Noise shows green-blue, tones purple to yellow.
          img.data[o] = n > t ? c[2] * 0.4 : c[0]; img.data[o + 1] = n > t ? c[0] : c[1]; img.data[o + 2] = n > t ? c[1] : c[2]; img.data[o + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
      realLater();
    });
  }
  // The real thing, beside the painting: the spectrogram of the sound as it is made, through the
  // track's effects, on the same pitch and time scale and in the same colours.
  let realOn = true, realBox = null, realCanvas = null, realHead = null, realTimer = null, realRun = 0;
  function realLater() {
    clearTimeout(realTimer);
    realRun++; // (one still being worked out is of the sound as it was)
    if (realOn) realTimer = setTimeout(() => real().catch((e) => { console.error(e); realBox.dataset.note = 'Could not be worked out.'; }), 250);
  }
  // A few columns at a time, letting the mouse and keys be answered between them: all at once, it held
  // the page up after every stroke.
  async function real() {
    const run = realRun;
    if (!panel || panel.hidden || !realOn) return;
    const s = spec(), sr = state.sr || 48000, bpm = grid().bpm, L = Math.round(P.length(s, bpm) * sr);
    const own = P.bounded(s) ? P.loopBuffer(s, sr, bpm) : null;
    let sound = (own ? own.data : wav.soundFor(L)).slice(0, L);
    const chain = chainOf(track).filter((f) => f.on && Engine.FX[f.type] && f.type !== 'vst' && f.type !== 'duck');
    if (chain.length) sound = Engine.applyChain(DSP, [sound], sr, chain, [])[0];
    const N = 4096, level = 10 ** ((s.gainDb || 0) / 20), g = realCanvas.getContext('2d'), img = g.createImageData(W, H);
    const re = new Float64Array(N), im = new Float64Array(N), mag = new Float32Array(N / 2);
    let since = performance.now();
    for (let x = 0; x < W; x++) {
      if (performance.now() - since > 8) {
        await nextTask();
        if (run !== realRun || !panel || panel.hidden || !realOn) return;
        since = performance.now();
      }
      const from = Math.round(((x + 0.5) / W) * L) - N / 2;
      for (let i = 0; i < N; i++) { re[i] = (sound[from + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
      DSP.fft(re, im);
      for (let k = 0; k < mag.length; k++) mag[k] = (Math.hypot(re[k], im[k]) * 4 * level) / N;
      for (let y = 0; y < H; y++) {
        // The stretch of the spectrum this row stands for: its loudest, or between two of them.
        const row = H - 1 - y, a = (P.hzOfRow(row - 0.5) * N) / sr, b = (P.hzOfRow(row + 0.5) * N) / sr;
        let v = 0;
        if (b - a < 1) { const at = Math.min(mag.length - 2, (a + b) / 2), k = Math.floor(at); v = mag[k] + (mag[k + 1] - mag[k]) * (at - k); }
        else for (let k = Math.ceil(a); k < b && k < mag.length; k++) v = Math.max(v, mag[k]);
        const c = COLOURS[Math.round(Math.max(0, Math.min(1, 1 + (20 * Math.log10(v + 1e-9)) / 60)) * 255)], o = (y * W + x) * 4;
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    realBox.dataset.note = chain.length ? 'Real sound, with the track’s effects' : 'Real sound';
  }
  // Where the loop's marks are on the canvas (0 to 1): its bounds, the bound it wraps at and how far
  // the blend reaches from there.
  function loopMarks(s) {
    const a = Math.max(0, Math.min(0.98, s.loopStart || 0)), b = Math.max(a + 0.02, Math.min(1, s.loopEnd ?? 1)), back = s.direction === 'backward';
    const edge = back ? a : b, mark = edge + (back ? 1 : -1) * (((s.blend || 0) * (b - a)) / 2);
    return { a, b, edge, mark };
  }
  // Octave lines, beat lines, the brush outline and the playing head.
  let pointer = null, dragged = null;
  function guides() {
    if (!panel || panel.hidden) return;
    requestAnimationFrame(guides);
    const w = over.clientWidth, h = over.clientHeight;
    if (over.width !== w || over.height !== h) { over.width = w; over.height = h; }
    const s = spec(), [va, vb] = wav.shared(), sx = w / (W * (vb - va)), sy = h / H, left = va * W;
    // Cells and time (0 to 1) to pixels, at whatever stretch of time is in view.
    const X = (x) => (x - left) * sx, U = (u) => ((u - va) / (vb - va)) * w;
    const g = over.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.font = '10px sans-serif';
    for (let f = 55; f < 16000; f *= 2) {
      const y = h - (P.rowOfHz(f) + 0.5) * sy;
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(0, y, w, 1);
      g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillText(`A${Math.log2(f / 55) + 1}`, 3, y - 2);
    }
    // 50 Hz marked, and the bottom of the canvas.
    const low = h - (P.rowOfHz(50) + 0.5) * sy;
    g.fillStyle = 'rgba(127,255,212,0.35)'; g.fillRect(0, low, w, 1);
    g.fillStyle = 'rgba(127,255,212,0.9)'; g.fillText('50 Hz', 28, low + 10); g.fillText(`${Math.round(P.hzOfRow(0))} Hz`, 3, h - 3);
    const beats = s.sync ? s.beats : 8;
    g.fillStyle = 'rgba(255,255,255,0.1)';
    for (let i = 1; i < beats; i++) g.fillRect(U(i / beats), 0, 1, h);
    wav.paintGuides(g, (x) => X(x + 0.5), (y) => h - (y + 0.5) * sy, w, h);
    g.strokeStyle = '#fff';
    if (dragged) {
      const [a, b] = dragged;
      g.beginPath();
      if (tool === 'line') { g.moveTo(X(a[0]), h - a[1] * sy); g.lineTo(X(b[0]), h - b[1] * sy); }
      else if (tool === 'rect') g.rect(X(a[0]), h - a[1] * sy, (b[0] - a[0]) * sx, (a[1] - b[1]) * sy);
      else g.ellipse(X((a[0] + b[0]) / 2), h - ((a[1] + b[1]) / 2) * sy, Math.abs(b[0] - a[0]) * sx / 2, Math.abs(b[1] - a[1]) * sy / 2, 0, 0, 2 * Math.PI);
      g.stroke();
    } else if (pointer && tool !== 'move' && !picking()) {
      // The brush's edge, found from what it would paint.
      const rx = brush.width, ry = brush.height, r = Math.max(rx, ry);
      g.fillStyle = 'rgba(255,255,255,0.8)';
      for (let dy = -r; dy <= r; dy += 0.5) {
        for (let dx = -r; dx <= r; dx += 0.5) {
          if (P.weight(brush, dx, dy) > 0 && (!P.weight(brush, dx + 0.5, dy) || !P.weight(brush, dx - 0.5, dy) || !P.weight(brush, dx, dy + 0.5) || !P.weight(brush, dx, dy - 0.5))) g.fillRect(X(pointer[0] + dx), h - (pointer[1] + dy) * sy, 1.5, 1.5);
        }
      }
    }
    if (s.mode === 'loop') {
      // The loop's bounds, with a tab to drag each by, and the stretch it blends over.
      const { a, b, edge, mark } = loopMarks(s);
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(0, 0, U(a), h);
      g.fillRect(U(b), 0, w - U(b), h);
      g.fillStyle = 'rgba(255,200,60,0.22)';
      g.fillRect(Math.min(U(edge), U(mark)), 0, Math.abs(U(mark) - U(edge)), h);
      g.strokeStyle = 'rgba(255,200,60,0.9)';
      g.beginPath(); g.moveTo(U(edge), h); g.lineTo(U(mark), 0); g.stroke();
      g.fillStyle = '#ffc83c';
      for (const x of [a, b]) { g.fillRect(U(x) - 1, 0, 2, h); g.fillRect(Math.max(0, Math.min(w - 12, U(x) - 6)), 0, 12, 14); }
      g.beginPath(); g.arc(Math.max(7, Math.min(w - 7, U(mark))), 24, 6, 0, 2 * Math.PI); g.fill();
      g.fillText(`blend ${Math.round((s.blend || 0) * 100)}%`, Math.min(w - 70, U(mark) + 9), 28);
    }
    // The head: of the canvas being auditioned, else of the track's last note sounding (from the
    // song, a key or a click).
    const u = player ? P.canvasHead(s, audioContext.currentTime - started, P.length(s, grid().bpm))
      : Playhead.sounding().get(track)?.at(-1)?.at ?? -1;
    if (u >= 0) {
      g.fillStyle = '#7fffd4';
      g.fillRect(U(u) - 1, 0, 2, h);
    }
    wav.frame(u);
    // (A line of its own over the real sound, so that is not drawn again.)
    realHead.hidden = u < 0;
    if (u >= 0) realHead.style.left = `${((u - va) / (vb - va)) * 100}%`;
  }
  // Selecting, or drawing an envelope over a selection, takes the pointer from the brushes.
  const picking = () => PICKERS.some(([id]) => id === tool) || (wav.hasPaintSelection() && !!wav.envelope());
  // The spectrogram is stretched and slid to show the same stretch of time as the waveform.
  function place([va, vb]) {
    canvas.style.width = `${100 / (vb - va)}%`;
    canvas.style.left = `${(-va / (vb - va)) * 100}%`;
    realCanvas.style.width = canvas.style.width;
    realCanvas.style.left = canvas.style.left;
  }
  // A playing loop picks a change up while the pointer is still down.
  const hearNow = () => { if (player && player.loop) start(true); };

  // ------------------------------------------------------------------ playing
  function stopIt() { if (player) { player.onended = null; player.stop(); player = null; } if (panel) panel.querySelector('.playPaint').textContent = '▶ Play'; }
  // Plays the canvas at its own pitch, round and round if it loops. `keep` carries on from where it was.
  function start(keep) {
    const s = spec(), sr = state.sr || 48000, bpm = grid().bpm, L = Math.round(P.length(s, bpm) * sr);
    audioContext = audioContext || new AudioContext();
    audioContext.resume();
    const loops = s.mode === 'loop', period = loops && s.direction === 'ping-pong' ? 2 * L : L;
    const own = P.bounded(s) ? P.loopBuffer(s, sr, bpm) : null;
    const data = own ? own.data : wav.soundFor(loops ? period : L);
    const buffer = audioContext.createBuffer(1, loops && !own ? period : data.length, sr);
    buffer.copyToChannel(data.subarray(0, buffer.length), 0);
    let was = keep && player ? audioContext.currentTime - started : 0;
    if (own) { if (was * sr >= data.length) was = (own.intro + ((was * sr - own.intro) % own.period)) / sr; }
    else if (keep && player) was %= period / sr;
    if (player) { player.onended = null; player.stop(); }
    player = audioContext.createBufferSource();
    player.buffer = buffer;
    player.loop = loops;
    if (own) { player.loopStart = own.intro / sr; player.loopEnd = data.length / sr; }
    player.connect(audioContext.destination);
    player.onended = () => stopIt();
    player.start(0, loops ? was : Math.min(was, buffer.duration - 0.01));
    started = audioContext.currentTime - was;
    panel.querySelector('.playPaint').textContent = '■ Stop';
  }

  // ------------------------------------------------------------------ painting
  function wire() {
    const cell = (e) => { const r = over.getBoundingClientRect(), [va, vb] = wav.shared(); return [(va + ((e.clientX - r.left) / r.width) * (vb - va)) * W - 0.5, (1 - (e.clientY - r.top) / r.height) * H - 0.5]; };
    over.onpointerleave = () => { pointer = null; };
    // A loop's tabs and the blend's dot, at the top of the canvas.
    const grip = (e) => {
      const s = spec();
      if (s.mode !== 'loop') return null;
      const r = over.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, [va, vb] = wav.shared();
      const U = (u) => ((u - va) / (vb - va)) * r.width, { a, b, mark } = loopMarks(s), zoom = r.width / over.clientWidth || 1;
      if (y > 32 * zoom) return null;
      if (y > 16 * zoom) return Math.abs(x - Math.max(7, Math.min(r.width - 7, U(mark)))) < 10 * zoom ? 'blend' : null;
      const near = [['loopStart', a], ['loopEnd', b]].map(([key, u]) => [Math.abs(x - Math.max(6, Math.min(r.width - 6, U(u)))), key]).sort((p, q) => p[0] - q[0])[0];
      return near[0] < 9 * zoom ? near[1] : null;
    };
    const dragLoop = (down, what) => {
      const moveTo = (e) => {
        const r = over.getBoundingClientRect(), [va, vb] = wav.shared(), u = Math.max(0, Math.min(1, va + ((e.clientX - r.left) / r.width) * (vb - va)));
        const s = spec(), { a, b } = loopMarks(s);
        const more = what === 'loopStart' ? { loopStart: Math.min(u, b - 0.02) } : what === 'loopEnd' ? { loopEnd: Math.max(u, a + 0.02) }
          : { blend: Math.max(0, Math.min(1, (s.direction === 'backward' ? u - a : b - u) / ((b - a) / 2))) };
        commit(Object.fromEntries(Object.entries(more).map(([key, v]) => [key, Math.round(v * 1000) / 1000])));
      };
      const up = () => { window.removeEventListener('pointermove', moveTo); window.removeEventListener('pointerup', up); show(); };
      remember();
      window.addEventListener('pointermove', moveTo);
      window.addEventListener('pointerup', up);
    };
    over.onpointermove = (e) => { pointer = cell(e); over.style.cursor = grip(e) ? 'ew-resize' : ''; };
    over.onpointerdown = (down) => {
      down.preventDefault();
      const held = grip(down);
      if (held) return dragLoop(down, held);
      if (picking()) return wav.paintDown(down, cell, over);
      if (!current().visible) return status('That layer is hidden.');
      const from = cell(down), shaped = tool === 'line' || tool === 'rect' || tool === 'ellipse';
      remember();
      const original = current().data, data = original.slice();
      // The layer is altered in place while the pointer is down, so it can be seen at once.
      track.paint = { ...spec(), layers: spec().layers.map((l, n) => (n === chosen ? { ...l, data } : l)) };
      let last = from, heard = performance.now();
      if (!shaped && tool !== 'move') { P.dab(data, from[0], from[1], tool, brush); picture(); }
      const move = (e) => {
        const to = cell(e);
        pointer = to;
        if (shaped) dragged = [from, to];
        else if (tool === 'move') data.set(P.shift(original, Math.round(to[0] - from[0]), Math.round(to[1] - from[1])));
        else P.stroke(data, last, to, tool, brush);
        last = to;
        picture();
        // A loop that is playing picks the change up while the brush is still moving.
        if (player && player.loop && !shaped && performance.now() - heard > 350) { wav.forget(); start(true); heard = performance.now(); }
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        dragged = null;
        if (tool === 'line') P.stroke(data, from, last, tool, brush);
        else if (shaped) P.shape(data, from, last, tool, brush);
        commit({ layers: spec().layers.map((l, n) => (n === chosen ? { ...l, data: data.slice() } : l)) });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    over.onwheel = (e) => { e.preventDefault(); const by = e.deltaY < 0 ? 1.2 : 1 / 1.2; brush.width = Math.round(Math.max(1, Math.min(200, brush.width * by + (by > 1 ? 1 : 0)))); brush.height = Math.round(Math.max(1, Math.min(100, brush.height * by + (by > 1 ? 1 : 0)))); show(); };
  }

  // ------------------------------------------------------------------ controls
  // Where each knob starts, by its name.
  const HOMES = { 'Opacity ': 1, 'Loop blend ': 0, 'One pass ': Math.log10(P.fresh().seconds), '× ': 0, 'Level ': 0, 'Width ': P.BRUSH.width, 'Height ': P.BRUSH.height,
    'Hardness ': P.BRUSH.hardness, 'Strength ': P.BRUSH.strength, 'Harmonics ': P.BRUSH.harmonics, 'Fall-off ': P.BRUSH.falloff };
  const slider = (label, value, min, max, stepBy, text, set, title) => {
    const input = make('input', { type: 'range', min, max, step: stepBy, value }), out = make('output', { textContent: text(value) });
    input.knobDefault = HOMES[label];
    input.oninput = () => { const v = Number(input.value); out.textContent = text(v); set(v); };
    return make('label', { title: title || '' }, label, input, out);
  };
  const choice = (label, value, options, set, title) => {
    const el = make('select', { title: title || '' }, ...options.map(([v, t]) => new Option(t, v)));
    el.value = value;
    el.onchange = () => set(el.value);
    return make('label', { title: title || '' }, label, el);
  };
  const button = (text, title, click, cls) => make('button', { textContent: text, title, onclick: click, className: cls || '' });

  function layerList() {
    const layers = spec().layers;
    const rows = layers.map((l, n) => {
      const eye = make('input', { type: 'checkbox', checked: l.visible, title: 'Show and hear this layer' });
      eye.onclick = (e) => e.stopPropagation();
      eye.onchange = () => { remember(); commit({ layers: spec().layers.map((q, k) => (k === n ? { ...q, visible: eye.checked } : q)) }); };
      const row = make('div', { className: `paintLayer${n === chosen ? ' on' : ''}` }, eye, make('span', { textContent: l.name }), make('small', { textContent: `${l.kind}${l.blend === 'add' ? '' : `, ${l.blend}`}` }));
      row.onclick = () => { chosen = n; show(); };
      row.ondblclick = () => { const name = prompt('Layer name', l.name); if (name) { chosen = n; setLayer({ name }); show(); } };
      return row;
    }).reverse(); // the top layer is listed first
    const l = current();
    const swap = (by) => {
      const to = chosen + by;
      if (to < 0 || to >= spec().layers.length) return;
      remember();
      const next = spec().layers.slice();
      [next[chosen], next[to]] = [next[to], next[chosen]];
      chosen = to;
      commit({ layers: next });
      show();
    };
    const add = (made) => { remember(); const next = spec().layers.slice(); next.splice(chosen + 1, 0, made); chosen++; commit({ layers: next }); show(); };
    const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
    file.onchange = async () => {
      if (!file.files[0]) return;
      try {
        const read = await decode(file.files[0]), data = Synth.trim(DSP.mono(read.track), read.sr).slice(0, read.sr * 30);
        remember();
        add({ ...P.layer(file.files[0].name.replace(/\.[^.]+$/, '')), data: P.fromSound(data, read.sr) });
        commit({ seconds: Math.max(0.1, +(data.length / read.sr).toFixed(2)), sync: false });
        show();
      } catch (e) { console.error(e); status(`Couldn't read ${file.files[0].name}.`); }
    };
    return make('div', { className: 'paintLayers' },
      make('strong', { textContent: 'Layers' }),
      ...rows,
      make('div', { className: 'paintRow' },
        button('＋', 'New layer', () => add(P.layer(`Layer ${spec().layers.length + 1}`))),
        button('⧉', 'Duplicate', () => add({ ...current(), name: `${current().name} copy`, data: current().data.slice() })),
        button('▲', 'Move up', () => swap(1)), button('▼', 'Move down', () => swap(-1)),
        button('✕', 'Delete layer', () => { if (spec().layers.length < 2) return; remember(); const next = spec().layers.filter((_, n) => n !== chosen); chosen = Math.max(0, chosen - 1); commit({ layers: next }); show(); })),
      choice('Sounds as ', l.kind, [['tone', 'Tones'], ['noise', 'Noise']], (v) => { setLayer({ kind: v }); show(); }, 'Tones are clean pitches; noise is breathy, for drums and air'),
      choice('Blend ', l.blend, [['add', 'Add'], ['subtract', 'Subtract'], ['replace', 'Replace'], ['mask', 'Mask']], (v) => { setLayer({ blend: v }); show(); }, 'Subtract cuts into the layers below; replace is all that is heard where it is painted; mask keeps only what it covers'),
      slider('Opacity ', l.opacity, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => setLayer({ opacity: v }, true)),
      choice('Filter ', '', [['', 'Apply to this layer…'], ...P.FILTERS.map((f) => [f, f])], (v) => { if (v) { setLayer({ data: P.filter(current().data, v) }); show(); } }),
      button('Load a sound as a layer', 'Turns a recording into paint you can edit', () => file.click()), file);
  }

  function show() {
    if (!panel || panel.hidden) return;
    const s = spec(), set = (key) => (v) => { brush[key] = v; };
    const px = (v) => `${Math.round(v)}`, pct = (v) => `${Math.round(v * 100)}%`;
    panel.querySelector('.paintHead').replaceChildren(make('strong', { textContent: 'PAINT SYNTH' }),
      button('▶ Play', 'Space', () => (player ? stopIt() : start()), 'playPaint'),
      choice('Plays ', s.mode, [['once', 'One shot'], ['loop', 'Looping']], (v) => { commit({ mode: v }); show(); }),
      choice('Direction ', s.direction, [['forward', 'Forwards'], ['backward', 'Backwards'], ['ping-pong', 'Ping-pong']], (v) => commit({ direction: v })),
      ...(s.mode === 'loop' ? [slider('Loop blend ', s.blend || 0, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => commit({ blend: v }), 'How much of the loop its end and start are crossfaded over (drag the yellow dot on the canvas)')] : []),
      // Speed: free (a time for one pass, hurried or slowed) or a note value at the song's tempo.
      choice('Speed ', s.sync ? 'beats' : 'seconds', [['seconds', 'Free'], ['beats', 'Synced to BPM']], (v) => { commit({ sync: v === 'beats', speed: 1 }); show(); }),
      ...(s.sync ? [choice('One pass ', String(s.beats), [['1/16', 0.25], ['1/8 triplet', 1 / 3], ['1/8', 0.5], ['1/4 triplet', 2 / 3], ['1/4', 1], ['1/2', 2], ['1 bar', 4], ['2 bars', 8], ['4 bars', 16], ['8 bars', 32]].map(([name, beats]) => [String(beats), name]), (v) => commit({ beats: Number(v) }), 'The note value the head takes to cross the canvas')]
        : [slider('One pass ', Math.log10(s.seconds), -1.3, 1.5, 0.005, (v) => `${(10 ** v).toFixed(2)} s`, (v) => commit({ seconds: +(10 ** v).toFixed(3) }), 'How long the head takes to cross the canvas'),
          slider('× ', Math.log2(s.speed || 1), -3, 3, 0.05, (v) => `×${(2 ** v).toFixed(2)}`, (v) => commit({ speed: +(2 ** v).toFixed(3) }), 'Faster or slower, without changing the pitch')]),
      choice('Root ', String(s.root), Array.from({ length: 73 }, (_, i) => [String(24 + i), noteName2(24 + i)]), (v) => commit({ root: Number(v) }), 'The note that plays the canvas as painted'),
      slider('Level ', s.gainDb, -24, 24, 0.5, (v) => `${v} dB`, (v) => commit({ gainDb: v })),
      button('Undo', 'Ctrl+Z', () => step(undo, redo)), button('Redo', 'Ctrl+Y', () => step(redo, undo)),
      choice('Sound ', s.tones || 'textured', [['textured', 'Textured'], ['pure', 'Pure tone']], (v) => commit({ tones: v }), 'Textured: every row of a stroke is a tone of its own, beating together. Pure tone: each stroke is one smooth sine along its middle.'),
      button('Real view', 'Show the spectrogram of the sound itself beside the painting', () => { realOn = !realOn; realBox.hidden = !realOn; show(); }, realOn ? 'on' : ''),
      button('Close', 'Esc', close));
    if (player) panel.querySelector('.playPaint').textContent = '■ Stop';
    const only = make('input', { type: 'checkbox', checked: alone });
    only.onchange = () => { alone = only.checked; picture(); };
    panel.querySelector('.paintTools').replaceChildren(
      ...[...PICKERS, ...P.TOOLS].map(([id, name]) => button(name, '', () => { tool = id; show(); }, tool === id ? 'on' : '')));
    panel.querySelector('.paintBrush').replaceChildren(
      choice('Shape ', brush.shape, P.SHAPES.map((v) => [v, v]), (v) => { brush.shape = v; }),
      slider('Width ', brush.width, 1, 200, 1, px, set('width'), 'Along time (wheel over the canvas resizes)'),
      slider('Height ', brush.height, 1, 100, 1, px, set('height'), 'Up and down in pitch'),
      slider('Hardness ', brush.hardness, 0, 1, 0.05, pct, set('hardness'), 'Soft edge to hard edge'),
      slider('Strength ', brush.strength, 0.05, 1, 0.05, pct, set('strength'), 'How loud it paints, or how hard the tool works'),
      ...(tool === 'harmonics' ? [slider('Harmonics ', brush.harmonics, 2, 24, 1, px, set('harmonics')), slider('Fall-off ', brush.falloff, 0, 3, 0.1, (v) => v.toFixed(1), set('falloff'))] : []),
      make('label', {}, only, ' Show only this layer'));
    panel.querySelector('.paintSide').replaceChildren(layerList(), wav.layerList());
    wav.refresh();
    picture();
  }

  function close() { stopIt(); panel.hidden = true; showChain(); showRoll(); }

  function open(t) {
    if (t.paint) Paint.upgrade(t.paint.layers); // (before any brush touches it)
    if (!panel) {
      canvas = make('canvas', { width: W, height: H, className: 'paintCanvas' });
      over = make('canvas', { className: 'paintOver' });
      realCanvas = make('canvas', { width: W, height: H, className: 'paintCanvas' });
      realHead = make('div', { hidden: true });
      realHead.style.cssText = 'position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:#7fffd4;pointer-events:none';
      realBox = make('div', { className: 'paintStage paintReal' }, realCanvas, realHead);
      realBox.dataset.note = 'Real sound';
      wav = PaintWave({ P, make, button, choice, slider, spec, commit: () => commit({}), remember, place, picture, show, hear: hearNow,
        set: (next) => { track.paint = next; }, data: () => current().data, visible: () => current().visible, tool: () => tool,
        setData: (data) => { track.paint = { ...spec(), layers: spec().layers.map((l, n) => (n === chosen ? { ...l, data } : l)) }; } });
      panel = make('div', { id: 'paintPanel', hidden: true }, make('div', { className: 'paintHead beatHead' }), make('div', { className: 'paintBrush' }),
        make('div', { className: 'paintBody' }, make('div', { className: 'paintTools' }), make('div', { className: 'paintMain' }, make('div', { className: 'paintViews' }, make('div', { className: 'paintStage' }, canvas, over), realBox), wav.mount()), make('div', { className: 'paintSide' })));
      document.body.append(panel);
      wire();
      window.addEventListener('keydown', (e) => {
        if (panel.hidden || !FloatWin.keys(panel) || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && !['range', 'checkbox'].includes(e.target.type)) return;
        const key = e.key.toLowerCase();
        if (wav.key(e)) { /* used on the selection */ }
        else if (e.key === 'Escape') close();
        else if (e.key === ' ') { if (player) stopIt(); else start(); }
        else if ((e.ctrlKey || e.metaKey) && key === 'z') { if (e.shiftKey) step(redo, undo); else step(undo, redo); }
        else if ((e.ctrlKey || e.metaKey) && key === 'y') step(redo, undo);
        else return;
        // The song's own keys stay out of it while this screen is up.
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
    }
    if (track !== t) { undo = []; redo = []; chosen = 0; if (wav) wav.newTrack(); }
    track = t;
    soundOf(track);
    panel.hidden = false;
    show();
    guides();
  }
  function device(t, pick) {
    soundOf(t);
    return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Paint synth' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), make('button', { textContent: 'Open the canvas', onclick: () => open(t) }),
        make('small', { textContent: 'Paint a sound: time across, pitch up.' })));
  }

  $('addPaint').onclick = () => {
    addMidiTrack();
    const t = state.selected;
    t.name = t.name.replace('MIDI', 'Paint');
    t.instrument = 'Paint';
    t.paint = P.fresh();
    t.notes = [{ pitch: 60, start: 0, length: 4 }];
    lanes();
    showChain();
    showRoll();
    open(t);
  };

  return { current: () => (panel && !panel.hidden ? track : null), device, open };
})();
