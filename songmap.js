// The whole song in miniature, in the row of maps under the dock: every track's notes or sound,
// and a box round the part in view. It moves and zooms the arrangement. Uses the page's state.
'use strict';

// A drag on a strip of map, going both ways at once: `step(dx, dy)` gets each move in the page's
// pixels. Once it is a drag the pointer is locked (where that is allowed), so it can go on for ever:
// the real cursor is put away and a stand-in goes round the strip.
function stripDrag(canvas, down, step) {
  let x = down.clientX, y = down.clientY, at = x, asked = false, mark = null;
  const locked = () => document.pointerLockElement === canvas;
  const move = (e) => {
    const dx = locked() ? e.movementX : e.clientX - x, dy = locked() ? e.movementY : e.clientY - y;
    x = e.clientX;
    y = e.clientY;
    if (!asked && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 3) {
      asked = true;
      try { canvas.requestPointerLock()?.catch(() => {}); } catch (error) { /* the drag goes on as it is */ }
    }
    if (locked()) {
      const box = canvas.getBoundingClientRect();
      at = box.left + ((((at + dx - box.left) % box.width) + box.width) % box.width);
      if (!mark) document.body.append((mark = Object.assign(document.createElement('div'), { className: 'stripMark', textContent: '✥' })));
      Object.assign(mark.style, { left: `${at}px`, top: `${box.top + box.height / 2}px` });
    } else at = e.clientX;
    if (dx || dy) step(dx, dy);
  };
  const end = () => {
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', end, true);
    removeEventListener('pointercancel', end, true);
    if (locked()) document.exitPointerLock();
    mark?.remove();
  };
  addEventListener('pointermove', move, true);
  addEventListener('pointerup', end, true);
  addEventListener('pointercancel', end, true);
}
// How much longer the stretch in view gets for a move up or down: up zooms out, down zooms in.
const stripZoom = (dy) => Math.exp(-dy * 0.008);

// The middle button on a view of time: sideways takes hold of the picture and pulls it (drag left
// and later comes into view), up and down about the point taken hold of. `view()` gives { from, span }; `set` puts them; `over` is
// what the time runs across.
const PAN_SPEED = 2; // how far the picture is pulled for the mouse's own movement
function middleDrag(element, down, view, set, over = element) {
  const box = over.getBoundingClientRect(), f = Math.max(0, Math.min(1, (down.clientX - box.left) / (box.width || 1)));
  stripDrag(element, down, (dx, dy) => {
    const v = view(), span = v.span * stripZoom(dy), at = v.from + (f - (PAN_SPEED * dx) / (box.width || 1)) * v.span;
    set(at - f * span, span);
  });
}

// A sampler's waveform zooms and pans too (the part in view is { from, span } of the sound, 0 to 1):
// the middle button as above, the wheel about the pointer, Shift+wheel along.
const waveViews = new WeakMap();
const waveView = (data) => waveViews.get(data) || { from: 0, span: 1 };
function setWaveView(data, from, size) {
  const span = Math.max(Math.min(1, Math.max(1 / 64, 64 / data.length)), Math.min(1, size));
  waveViews.set(data, { from: Math.max(0, Math.min(1 - span, from)), span });
}
function waveZoom(canvas, data, repaint) {
  const set = (from, span) => { setWaveView(data, from, span); repaint(); };
  canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  canvas.addEventListener('pointerdown', (down) => {
    if (down.button !== 1) return;
    down.preventDefault();
    down.stopPropagation();
    middleDrag(canvas, down, () => waveView(data), set);
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const v = waveView(data), box = canvas.getBoundingClientRect(), f = (e.clientX - box.left) / (box.width || 1);
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) set(v.from + Math.sign(e.deltaX || e.deltaY) * v.span * 0.15, v.span);
    else {
      const span = v.span * (e.deltaY > 0 ? 1.3 : 1 / 1.3);
      set(v.from + f * (v.span - span), span);
    }
  }, { passive: false });
}

(() => {
  const canvas = $('ovSong');
  const GRIP = 6; // pixels either side of the box's edge that take hold of it
  const peaks = new WeakMap(); // a sound -> its loudest sample in each of PEAKS pieces
  const PEAKS = 2048;
  let drawn = '';

  function peaksOf(data) {
    let kept = peaks.get(data);
    if (!kept) {
      kept = new Float32Array(PEAKS);
      for (let i = 0; i < data.length; i++) {
        const k = Math.floor((i / data.length) * PEAKS), v = Math.abs(data[i]);
        if (v > kept[k]) kept[k] = v;
      }
      peaks.set(data, kept);
    }
    return kept;
  }

  const ids = new WeakMap();
  let count = 0;
  const id = (o) => ids.get(o) || (ids.set(o, ++count), count);

  // What one track shows: its notes (MIDI) or its clips of sound.
  const content = (track) => (track.midi
    ? { notes: track.notes.map((n) => [beatsToSample(n.start) + track.offset, n.length * beatSamples(), n.pitch]) }
    : { clips: clipsOf(track).map((c) => ({ at: c.at + track.offset, from: c.from, len: c.len, data: c.src[0] })) });

  function paint() {
    const total = state.tracks.length ? songEnd() : 0;
    canvas.hidden = !total;
    if (!total) { drawn = ''; return; }
    // Something deleted or moved can leave the view out past the end: brought back.
    const [, latest] = viewStarts(state.view.length);
    if (!pointerHeld && (state.view.start > latest || state.view.length > widestView())) setView(state.view.start, state.view.length);
    const tracks = state.tracks.map(content), { start, length: span } = state.view;
    const key = JSON.stringify([total, start, span, canvas.clientWidth, document.documentElement.dataset.theme,
      tracks.map((t) => t.notes || t.clips.map((c) => [c.at, c.from, c.len, id(c.data)]))]);
    if (key === drawn) return;
    drawn = key;
    const { g, w, h } = fit(canvas);
    if (!w) { drawn = ''; return; }
    const styles = getComputedStyle(document.documentElement);
    const colour = (name, or) => styles.getPropertyValue(name).trim() || or;
    const row = (h - 4) / tracks.length;
    tracks.forEach((track, t) => {
      const top = 2 + t * row, tall = Math.max(1, row - 1);
      if (track.notes) {
        const pitches = track.notes.map((n) => n[2]);
        const low = Math.min(...pitches) - 1, high = Math.max(...pitches) + 1;
        g.fillStyle = '#ff9d2e';
        for (const [at, long, pitch] of track.notes) {
          g.fillRect((at / total) * w, top + ((high - pitch) / Math.max(1, high - low)) * Math.max(0, tall - 2), Math.max(1, (long / total) * w), Math.min(2, tall));
        }
        return;
      }
      g.fillStyle = colour('--wave', '#4cc2ff');
      for (const c of track.clips) {
        const p = peaksOf(c.data), from = Math.max(0, Math.floor((c.at / total) * w));
        const to = Math.min(w, Math.ceil(((c.at + c.len) / total) * w));
        for (let x = from; x < to; x++) {
          const a = c.from + Math.max(0, (x / w) * total - c.at), b = c.from + Math.min(c.len, ((x + 1) / w) * total - c.at);
          let v = 0;
          const end = Math.min(PEAKS - 1, Math.floor((b / c.data.length) * PEAKS));
          for (let k = Math.floor((a / c.data.length) * PEAKS); k <= end; k++) if (p[k] > v) v = p[k];
          const high = Math.max(1, Math.min(1, v) * tall);
          g.fillRect(x, top + (tall - high) / 2, 1, high);
        }
      }
    });
    g.strokeStyle = colour('--nv-cursor', '#fff');
    g.lineWidth = 2;
    // (The view may reach a little past either end; the box stays on the map.)
    const left = Math.max(0, (start / total) * w), right = Math.min(w, ((start + span) / total) * w);
    g.strokeRect(Math.min(w - 5, left + 1), 1, Math.max(4, right - left - 2), h - 2);
  }

  // The box's two edges, in pixels of the page.
  function edgeUnder(e) {
    const box = canvas.getBoundingClientRect(), total = songEnd();
    const l = Math.abs(e.clientX - box.left - (state.view.start / total) * box.width);
    const r = Math.abs(e.clientX - box.left - ((state.view.start + state.view.length) / total) * box.width);
    return Math.min(l, r) > GRIP ? '' : l < r ? 'from' : 'to';
  }

  canvas.addEventListener('pointermove', (e) => { if (!e.buttons) canvas.style.cursor = edgeUnder(e) ? 'ew-resize' : ''; });
  canvas.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const edge = edgeUnder(down);
    const at = (e) => {
      const box = canvas.getBoundingClientRect();
      return ((e.clientX - box.left) / box.width) * songEnd();
    };
    const { start, length: span } = state.view, press = at(down);
    if (edge) {
      const go = (e) => {
        const to = at(e), end = start + span;
        if (edge === 'from') { const from = Math.max(0, Math.min(end - 256, to)); setView(from, end - from); }
        else setView(start, Math.max(256, Math.min(songEnd(), to) - start));
        paint();
      };
      const end = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); };
      addEventListener('pointermove', go);
      addEventListener('pointerup', end);
      addEventListener('pointercancel', end);
      return;
    }
    // A press outside the box brings its middle there; a drag then moves it, and zooms about the
    // point that is held.
    if (press < start || press > start + span) { setView(press - span / 2, span); paint(); }
    let point = press;
    stripDrag(canvas, down, (dx, dy) => {
      const shift = (dx / canvas.getBoundingClientRect().width) * songEnd(), was = state.view.length;
      const size = Math.max(256, Math.min(widestView(), was * stripZoom(dy)));
      const keep = Math.max(0, Math.min(1, (point - state.view.start) / was));
      point = Math.max(0, Math.min(songEnd(), point + shift));
      setView(point - keep * size, size);
      paint();
    });
  });

  setInterval(paint, 100);
})();
