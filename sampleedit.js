// The editor for how a sound is played (see sampleplay.js), the same wherever a recording is used:
// its waveform with the start, end and loop to drag, the same as numbers, direction, stretch and tuning.
// Page code only.
const SampleEdit = (() => {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = `
  .sampleEdit { display: grid; gap: 4px; min-width: 0; grid-column: 1 / -1; width: 100%; }
  .sampleEdit canvas { width: 100%; height: 96px; display: block; cursor: ew-resize; touch-action: none; }
  .sampleEdit .row { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; }
  .sampleEdit label { display: flex; gap: 4px; align-items: center; white-space: nowrap; }
  .sampleEdit input[type=number] { width: 68px; }`;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // o: data, sr; get(key) and set(key, value) for `start`, `end` (0 to 1 of the data) and the settings
  // of SamplePlay.DEFAULTS; moved() as something is dragged or typed, done() once it is let go;
  // loop: { get(), set(on) }; pitch: 'root' (with o.root { get, set }), 'tune' (semitones) or nothing;
  // className for the canvas.
  function panel(o) {
    const D = SamplePlay.DEFAULTS, long = (o.data.length * 1000) / o.sr; // ms
    const get = (k) => o.get(k) ?? (k === 'start' ? 0 : k === 'end' ? 1 : D[k]);
    const set = (k, v) => { o.set(k, v); o.set('tight', 1); };
    const span = () => Math.max(1e-9, get('end') - get('start'));
    const least = Math.min(1, Math.max(2 / o.data.length, 1 / long)); // 1 ms
    const moved = () => { draw(); show(); if (o.moved) o.moved(); };
    const done = () => { draw(); show(); o.done(); };
    const reversed = () => get('dir') === 1;

    const canvas = make('canvas', { className: o.className || '', title: 'Drag the orange ends to trim; with Loop on, the green markers set the loop and the dot its crossfade' });
    // Where a place in the loop (0 to 1 of the trimmed part, as played) is on the waveform.
    const onWave = (f) => get('start') + span() * (reversed() ? 1 - f : f);
    const ofWave = (x) => { const f = clamp((x - get('start')) / span(), 0, 1); return reversed() ? 1 - f : f; };
    const fadeAt = () => onWave(Math.max(get('loopStart'), get('loopEnd') - Math.min(get('xfadeMs') / Math.max(1e-6, span() * long * (get('stretch') || 1)), (get('loopEnd') - get('loopStart')) / 2)));
    let peak = 0;
    function draw() {
      if (!canvas.clientWidth) return;
      const { g, w: wide, h } = fit(canvas), n = o.data.length;
      const v = waveView(o.data), w = wide / v.span; // (the part in view, slid into the canvas)
      g.setTransform(1, 0, 0, 1, -v.from * w, 0);
      if (!peak) { peak = 1e-9; for (const v of o.data) peak = Math.max(peak, Math.abs(v)); }
      g.fillStyle = laneColour();
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#4cc2ff';
      for (let x = 0; x < w; x++) {
        let top = 0;
        for (let i = Math.floor((x * n) / w), end = Math.max(i + 1, Math.floor(((x + 1) * n) / w)); i < end && i < n; i++) top = Math.max(top, Math.abs(o.data[i]));
        g.fillRect(x, h / 2 - (top / peak) * (h / 2), 1, Math.max(1, (top / peak) * h));
      }
      const a = get('start') * w, b = get('end') * w, d = window.devicePixelRatio || 1;
      g.fillStyle = 'rgba(10, 11, 14, .7)';
      g.fillRect(0, 0, a, h);
      g.fillRect(b, 0, w - b, h);
      g.fillStyle = '#ff9d2e';
      for (const [x, left] of [[a, 0], [b - 2 * d, 1]]) { g.fillRect(x, 0, 2 * d, h); g.fillRect(x - (left ? 6 * d : 0), h - 10 * d, 8 * d, 10 * d); }
      if (o.loop.get()) {
        const ls = onWave(get('loopStart')) * w, le = onWave(get('loopEnd')) * w, xf = fadeAt() * w;
        g.fillStyle = 'rgba(80, 220, 140, .16)';
        g.fillRect(Math.min(ls, le), 0, Math.abs(le - ls), h);
        if (get('dir') !== 2) {
          g.fillStyle = 'rgba(80, 220, 140, .35)';
          g.beginPath(); g.moveTo(xf, h); g.lineTo(le, 0); g.lineTo(le, h); g.fill();
        }
        g.fillStyle = '#50dc8c';
        for (const x of [ls, le]) { g.fillRect(x - d, 0, 2 * d, h); g.fillRect(x - 5 * d, 0, 10 * d, 9 * d); }
        if (get('dir') !== 2) { g.beginPath(); g.arc(xf, h / 2, 5 * d, 0, 2 * Math.PI); g.fill(); }
      }
    }

    waveZoom(canvas, o.data, draw);
    canvas.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      const box = canvas.getBoundingClientRect();
      const v = waveView(o.data);
      const at = (e) => clamp(v.from + ((e.clientX - box.left) / (canvas.clientWidth || box.width)) * v.span, 0, 1);
      const x = at(down), near = (9 / (canvas.clientWidth || box.width)) * v.span, y = (down.clientY - box.top) / (box.height || 1);
      let what = null;
      if (o.loop.get() && y < 0.75) {
        const marks = [['loopStart', onWave(get('loopStart'))], ['loopEnd', onWave(get('loopEnd'))]];
        if (get('dir') !== 2 && y > 0.3 && y < 0.7) marks.unshift(['xfadeMs', fadeAt()]);
        const hit = marks.filter((m) => Math.abs(m[1] - x) < near).sort((p, q) => Math.abs(p[1] - x) - Math.abs(q[1] - x))[0];
        if (hit) what = hit[0];
      }
      if (!what) what = Math.abs(x - get('start')) <= Math.abs(x - get('end')) ? 'start' : 'end';
      let dragged = false;
      const move = (e) => {
        dragged = true;
        const x = at(e);
        if (what === 'start') set('start', clamp(x, 0, get('end') - least));
        else if (what === 'end') set('end', clamp(x, get('start') + least, 1));
        else if (what === 'loopStart') set('loopStart', clamp(ofWave(x), 0, get('loopEnd') - 0.001));
        else if (what === 'loopEnd') set('loopEnd', clamp(ofWave(x), get('loopStart') + 0.001, 1));
        else set('xfadeMs', Math.round(clamp((get('loopEnd') - ofWave(x)) * span() * long * (get('stretch') || 1), 0, 2000)));
        moved();
      };
      canvas.setPointerCapture(down.pointerId);
      move(down);
      canvas.onpointermove = move;
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        if (dragged) done();
      };
    };

    // The numbers. Each reads and writes what the markers do.
    const fields = [];
    // `mod` is [the key a modulator knows this setting by, the box's units for one of its own].
    const number = (label, title, read, write, min, max, step = 0.1, mod = null) => {
      const input = make('input', { type: 'number', min, max, step, title });
      input.knobDefault = read();
      const shown = () => { if (document.activeElement !== input) input.value = Math.round(read() * 100) / 100; };
      input.oninput = () => { if (input.value !== '' && document.activeElement !== input) { write(Number(input.value)); moved(); } }; // (the knob turning)
      input.onchange = () => { if (input.value !== '') { write(Number(input.value)); moved(); done(); } else shown(); };
      fields.push(shown);
      const made = make('label', { title }, label, input);
      if (mod && o.mods) {
        made.dataset.mod = mod[0];
        made.modScale = { toInput: (v) => v * mod[1], fromInput: (v) => v / mod[1] };
      }
      return made;
    };
    const loopMs = () => span() * long;
    const pick = make('select', { title: 'Which way it plays' }, new Option('Forward', 0), new Option('Reverse', 1), new Option('Ping-pong', 2));
    pick.value = get('dir');
    pick.onchange = () => { set('dir', Number(pick.value)); done(); };
    const tick = (label, title, on, change) => {
      const box = make('input', { type: 'checkbox', checked: !!on });
      box.onchange = () => { change(box.checked); done(); };
      return make('label', { title }, box, label);
    };
    const pitch = [];
    if (o.pitch === 'root') {
      const root = make('select', { title: 'The note the recording sounds at: that key plays it as it is' });
      for (let p = 0; p <= 127; p++) root.add(new Option(noteName2(p), p));
      root.onchange = () => { o.root.set(Number(root.value)); done(); };
      fields.push(() => { root.value = o.root.get(); });
      pitch.push(make('label', {}, 'Root note', root));
    }
    if (o.pitch === 'tune') pitch.push(number('Tune st', 'Semitones up or down', () => get('semis'), (v) => set('semis', clamp(v, -48, 48)), -48, 48, 1));
    if (o.pitch) {
      pitch.push(number('Fine ct', 'Hundredths of a semitone', () => get('fine'), (v) => set('fine', clamp(Math.round(v), -100, 100)), -100, 100, 1, ['fine', 1]));
      const found = make('small');
      pitch.push(make('button', { textContent: 'Detect pitch', title: o.pitch === 'root' ? 'Listens for the note it sounds at and sets the root and fine tune to it' : 'Listens for its note and tunes it to the nearest semitone',
        onclick: () => {
          const from = Math.floor(get('start') * o.data.length), heard = SamplePlay.detectPitch(o.data.subarray(from, Math.ceil(get('end') * o.data.length)), o.sr);
          if (!heard) { found.textContent = 'No clear pitch.'; return; }
          if (o.root) o.root.set(clamp(heard.note, 0, 127));
          set('fine', clamp(-heard.cents, -100, 100));
          found.textContent = `${noteName2(heard.note)} ${heard.cents >= 0 ? '+' : ''}${heard.cents} ct`;
          done();
        } }), found);
    }

    const wrap = make('div', { className: 'sampleEdit' }, canvas,
      make('div', { className: 'row' },
        number('Start ms', 'Where it begins', () => get('start') * long, (v) => set('start', clamp(v / long, 0, get('end') - least)), 0, long, 0.1, ['start', long]),
        number('End ms', 'Where it ends', () => get('end') * long, (v) => set('end', clamp(v / long, get('start') + least, 1)), 0, long, 0.1, ['end', long]),
        number('Length ms', 'From start to end, down to 1 ms', () => span() * long, (v) => set('end', clamp(get('start') + v / long, get('start') + least, 1)), 1, long, 0.1, ['length', long]),
        make('label', {}, 'Direction', pick)),
      make('div', { className: 'row' },
        tick('Loop', 'Repeats the loop for as long as it is held', o.loop.get(), (on) => { o.loop.set(on); o.set('tight', 1); }),
        number('from ms', 'Where the loop begins, from the start, as played', () => get('loopStart') * loopMs(), (v) => set('loopStart', clamp(v / loopMs(), 0, get('loopEnd') - 0.001)), 0, long, 0.1, ['loopStart', loopMs()]),
        number('to ms', 'Where the loop ends', () => get('loopEnd') * loopMs(), (v) => set('loopEnd', clamp(v / loopMs(), get('loopStart') + 0.001, 1)), 0, long, 0.1, ['loopEnd', loopMs()]),
        number('Crossfade ms', 'How long the end of the loop is blended into its start', () => get('xfadeMs'), (v) => set('xfadeMs', clamp(Math.round(v), 0, 2000)), 0, 2000, 1, ['fade', 1])),
      make('div', { className: 'row' },
        number('Stretch ×', 'Longer or shorter, at the same pitch', () => get('stretch'), (v) => set('stretch', clamp(v || 1, 0.25, 4)), 0.25, 4, 0.01, ['stretch', 1]),
        tick('Keep length when pitched', 'Pitch changes without the sound getting shorter or longer', get('keepLength'), (on) => set('keepLength', on ? 1 : 0)),
        ...pitch));
    function show() { for (const f of fields) f(); }
    show();
    requestAnimationFrame(draw);
    return wrap;
  }

  return { panel };
})();
