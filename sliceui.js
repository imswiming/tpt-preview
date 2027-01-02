// The slice sequencer's panel: a recording, the places picked on it, how long each plays, and a
// shift that moves them all together. Its voice is in midi.js. Shares app.js's and tracks.js's state.
'use strict';

const SliceUI = (() => {
  const fresh = () => ({ data: null, sr: 48000, name: '', picks: [], shiftMs: 0, fadeMs: 3, root: 60, gainDb: 0, once: false });
  const COLOURS = ['#ffcd28', '#4cc2ff', '#7ee081', '#ff7f7f', '#c792ea', '#ff9f43'];
  const seconds = (s) => s.data.length / s.sr;
  const spread = (s, count) => Array.from({ length: count }, (_, i) => ({ at: (seconds(s) * i) / count, ms: s.picks[i]?.ms ?? Math.round(Math.min(500, Math.max(30, (seconds(s) * 1000) / count / 2))) }));

  // The settings are changed by replacing them, so what is playing and what is recorded notice.
  let settle = null;
  function changed(track, more) {
    track.sequence = { ...track.sequence, ...more };
    instrumentMoved(track);
    // Stopped, the track's sound is made again once the control comes to rest.
    clearTimeout(settle);
    if (!source) settle = setTimeout(() => { if (state.tracks.includes(track)) notesChanged(track); }, 200);
  }

  function setSound(track, data, sr, name) {
    const s = { ...(track.sequence || fresh()), data, sr, name, shiftMs: 0 };
    s.picks = spread(s, s.picks.length || 4);
    track.sequence = s;
    // A note to hear it with, if the track has none.
    if (!track.notes.length) track.notes = [{ pitch: s.root, start: 0, length: 8 }];
    notesChanged(track);
    showChain();
    showRoll();
  }

  async function load(track, file) {
    status(`Reading ${file.name}…`);
    try {
      const decoded = await decode(file);
      setSound(track, Synth.trim(DSP.mono(decoded.track), decoded.sr), decoded.sr, file.name.replace(/\.[^.]+$/, ''));
      status(`${file.name} is in the slice sequencer.`);
    } catch (e) {
      console.error(e);
      status(`Couldn't read ${file.name}.`);
    }
  }

  function draw(canvas, s) {
    if (!canvas.clientWidth) return;
    const { g, w: wide, h, ratio } = fit(canvas), v = waveView(s.data), w = wide / v.span, long = seconds(s), x = (t) => (t / long) * w;
    g.setTransform(1, 0, 0, 1, -v.from * w, 0); // (the part in view, slid into the canvas)
    g.fillStyle = laneColour();
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(152, 160, 171, .7)';
    for (let px = 0; px < w; px++) {
      let lo = 0, hi = 0;
      for (let i = Math.floor((px / w) * s.data.length), end = Math.floor(((px + 1) / w) * s.data.length); i < end; i += 2) { if (s.data[i] < lo) lo = s.data[i]; else if (s.data[i] > hi) hi = s.data[i]; }
      g.fillRect(px, (h / 2) * (1 - Math.min(1, hi)), 1, Math.max(1, (h / 2) * (Math.min(1, hi) - Math.max(-1, lo))));
    }
    g.font = `${11 * ratio}px system-ui`;
    s.picks.forEach((p, i) => {
      const start = (((p.at + s.shiftMs / 1000) % long) + long) % long, width = x(p.ms / 1000), colour = COLOURS[i % COLOURS.length];
      for (const left of [x(start), x(start - long)]) { // the part that runs off the end comes round
        g.fillStyle = colour + '40';
        g.fillRect(left, 0, width, h);
        g.fillStyle = colour;
        g.fillRect(left, 0, 2 * ratio, h);
        g.fillRect(left + width - ratio, h / 3, ratio, h / 3);
        g.fillText(String(i + 1), left + 4 * ratio, 12 * ratio);
      }
    });
  }

  // Click: add a place. Drag one: move it. Drag its right end: its length. Shift+drag: all of them.
  function handle(canvas, track, redraw) {
    const view = () => waveView(track.sequence.data);
    const time = (e) => Math.min(1, Math.max(0, view().from + ((e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth) * view().span)) * seconds(track.sequence);
    waveZoom(canvas, track.sequence.data, redraw);
    const under = (t) => {
      const s = track.sequence, long = seconds(s), near = (6 / canvas.clientWidth) * long * view().span;
      for (let i = s.picks.length - 1; i >= 0; i--) {
        const p = s.picks[i], into = ((((t - p.at - s.shiftMs / 1000) % long) + long + near) % long) - near;
        if (into >= -near && into <= p.ms / 1000 + near) return { i, into, edge: Math.abs(into - p.ms / 1000) < near };
      }
      return null;
    };
    canvas.ondblclick = (e) => {
      const found = under(time(e));
      if (found) { changed(track, { picks: track.sequence.picks.filter((_, i) => i !== found.i) }); showChain(); }
    };
    canvas.onpointerdown = (down) => {
      if (down.button) return;
      const s = track.sequence, t0 = time(down), found = under(t0), all = down.shiftKey;
      if (!found && !all) {
        if (down.detail > 1) return;
        const long = seconds(s);
        changed(track, { picks: [...s.picks, { at: (((t0 - s.shiftMs / 1000) % long) + long) % long, ms: s.picks.length ? s.picks[s.picks.length - 1].ms : 150 }] });
      }
      const i = found ? found.i : track.sequence.picks.length - 1, start = track.sequence.picks[i], shift = track.sequence.shiftMs;
      let moved = false;
      canvas.setPointerCapture(down.pointerId);
      canvas.onpointermove = (e) => {
        const by = time(e) - t0, long = seconds(track.sequence);
        moved = true;
        if (all) changed(track, { shiftMs: Math.round(shift + by * 1000) });
        else {
          const to = found && found.edge ? { ...start, ms: Math.round(Math.max(5, Math.min(long * 1000, start.ms + by * 1000))) }
            : { ...start, at: (((start.at + by) % long) + long) % long };
          changed(track, { picks: track.sequence.picks.map((p, k) => (k === i ? to : p)) });
        }
        redraw();
      };
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        if (moved || !found) showChain();
      };
      redraw();
    };
  }

  function device(track, pick) {
    const s = track.sequence || (track.sequence = fresh());
    const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true, onchange() { if (this.files[0]) load(track, this.files[0]); } });
    const actions = make('div', { className: 'actions' }, make('button', { textContent: 'Load a sample', onclick: () => file.click() }),
      make('button', { textContent: 'Try a demo drum loop', onclick: () => setSound(track, Demo.drums(48000, 2), 48000, 'Demo drums') }), file);
    const body = [make('label', {}, 'Sound ', pick), actions];
    if (!s.data) body.push(make('small', { textContent: 'Load a sound, or drop a file on this panel.' }));
    else {
      const canvas = make('canvas', { className: 'sampleWave', title: 'Click to add a slice. Drag to move it, drag its right edge for its length, double-click to remove it. Shift+drag moves them all.' });
      const redraw = () => Frame.ask(() => draw(canvas, track.sequence));
      handle(canvas, track, redraw);
      requestAnimationFrame(redraw);
      new ResizeObserver(redraw).observe(canvas);
      const dial = (label, value, min, max, step, show, set, title) => {
        const input = make('input', { type: 'range', min, max, step, value }), out = make('output', { textContent: show(value) });
        input.knobDefault = { 'Shift all': 0, Fade: fresh().fadeMs, Level: fresh().gainDb }[label] ?? (/length/i.test(label) ? 150 : undefined);
        input.oninput = () => { set(Number(input.value)); out.textContent = show(Number(input.value)); redraw(); };
        return make('label', { title }, label, input, out);
      };
      const long = Math.round(seconds(s) * 1000), ms = (v) => `${v} ms`;
      const shiftBy = (by) => { changed(track, { shiftMs: track.sequence.shiftMs + by }); showChain(); };
      const count = make('input', { type: 'number', min: 1, max: 64, step: 1, value: s.picks.length, style: 'width:56px' });
      count.onchange = () => { const n = Math.max(1, Math.min(64, Math.round(Number(count.value)) || 1)); changed(track, { picks: spread(track.sequence, n) }); showChain(); };
      const once = make('input', { type: 'checkbox', checked: !!s.once, onchange() { changed(track, { once: this.checked }); } });
      body.push(canvas,
        dial('Shift all', s.shiftMs, -long, long, 1, ms, (v) => changed(track, { shiftMs: v }), 'Moves every slice along the recording together'),
        make('div', { className: 'actions' },
          make('button', { textContent: '◀ 10 ms', onclick: () => shiftBy(-10) }), make('button', { textContent: '◀ 1 ms', onclick: () => shiftBy(-1) }),
          make('button', { textContent: '1 ms ▶', onclick: () => shiftBy(1) }), make('button', { textContent: '10 ms ▶', onclick: () => shiftBy(10) })),
        make('label', { title: 'Places that many slices evenly over the recording' }, 'Places ', count),
        ...s.picks.map((p, i) => dial(`Slice ${i + 1} length`, p.ms, 5, Math.max(50, Math.min(4000, long)), 1, ms,
          (v) => changed(track, { picks: track.sequence.picks.map((q, k) => (k === i ? { ...q, ms: v } : q)) }), 'How long this slice plays before the next')),
        dial('All lengths', s.picks[0]?.ms ?? 150, 5, Math.max(50, Math.min(4000, long)), 1, ms, (v) => changed(track, { picks: track.sequence.picks.map((q) => ({ ...q, ms: v })) }), 'Sets every slice to the same length'),
        dial('Fade', s.fadeMs, 0, 50, 0.5, ms, (v) => changed(track, { fadeMs: v }), 'Softens the start and end of each slice, against clicks'),
        dial('Level', s.gainDb, -36, 12, 0.5, (v) => `${v} dB`, (v) => changed(track, { gainDb: v })),
        make('label', {}, once, 'Play through once (not round and round)'),
        make('small', { textContent: 'Hold or draw a note to play it. Higher notes read each slice faster.' }));
    }
    return withModulators(track, make('section', { className: 'device sampler' },
      make('div', { className: 'title', textContent: 'Slice sequencer' }), make('div', { className: 'body' }, ...body)));
  }

  $('addSlices').onclick = () => {
    addMidiTrack();
    const track = state.selected;
    track.name = track.name.replace('MIDI', 'Slices');
    track.instrument = 'Slice sequencer';
    track.sequence = fresh();
    lanes();
    showChain();
    showRoll();
  };

  return { device, load, setSound, fresh };
})();
