// The drum machine's pitch envelope, drawn: semitones over milliseconds. Points are dragged, lines
// bent, a stroke drawn freehand, and any stretch turned into an LFO by right-clicking it.
'use strict';

const PitchUI = (() => {
  const kept = new Map(); // key -> { draw, chosen, view } (the panel is remade often)
  const NOTES = [[0, 'Free (Hz)'], [0.0625, '1/64'], [0.125, '1/32'], [1 / 6, '1/16 triplet'], [0.25, '1/16'], [0.375, '1/16 dotted'], [1 / 3, '1/8 triplet'], [0.5, '1/8'], [0.75, '1/8 dotted'], [1, '1/4'], [2, '1/2'], [4, '1 bar']];
  const round = (v) => Math.round(v * 10) / 10, clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function editor({ get, set, done, bpm, length, key }) {
    const state_ = kept.get(key) || { draw: false, chosen: 0, view: {} };
    kept.set(key, state_);
    const B = BeatSynth, view = state_.view;
    const el = make('div', { className: 'beatPitch' }), canvas = make('canvas', { title: 'Click: add a point. Drag a point to move it, a line to bend it. Right-click a line: make it an LFO (or a line again). Right-click or double-click a point: remove it. Wheel: zoom.' });
    let held = null; // what is shown, kept still while dragging
    const whole = () => held?.whole || Math.max(100, get()[get().length - 1][0] * 1.25, length() || 0);
    const reach = () => held?.reach || Math.max(24, Math.ceil(Math.max(...get().map((p) => Math.abs(p[1]) + (p[3] ? p[3].depth : 0))) / 12) * 12);
    const size = () => ({ w: canvas.clientWidth, h: canvas.clientHeight });
    const X = (ms) => { const v = CurveView.of(view, whole()); return 8 + ((ms - v.from) / v.span) * (size().w - 16); };
    const Y = (st) => size().h / 2 - (st / reach()) * (size().h / 2 - 14);
    const at = (e) => {
      const b = canvas.getBoundingClientRect(), v = CurveView.of(view, whole()), x = e.clientX - b.left, y = e.clientY - b.top;
      return { x, y, ms: Math.max(0, v.from + ((x - 8) / (b.width - 16)) * v.span), st: clamp(((size().h / 2 - y) / (size().h / 2 - 14)) * reach(), -96, 96) };
    };

    const paint = () => {
      if (!canvas.clientWidth) return;
      const ratio = window.devicePixelRatio || 1, { w, h } = size(), g = canvas.getContext('2d'), points = get(), v = CurveView.of(view, whole());
      if (canvas.width !== Math.round(w * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.fillStyle = '#12151b';
      g.fillRect(0, 0, w, h);
      g.font = '10px system-ui';
      const { step, text } = CurveView.ticks(v.span);
      for (let ms = Math.ceil(v.from / step) * step; ms < v.from + v.span; ms += step) {
        g.fillStyle = '#2a303a';
        g.fillRect(Math.round(X(ms)), 0, 1, h);
        g.fillStyle = '#98a0ab';
        g.fillText(text(ms), X(ms) + 3, h - 3);
      }
      for (let st = -reach(); st <= reach(); st += 12) {
        g.fillStyle = st ? '#232932' : '#46505f';
        g.fillRect(0, Math.round(Y(st)), w, 1);
        g.fillStyle = '#98a0ab';
        g.fillText(`${st > 0 ? '+' : ''}${st} st`, 2, Y(st) - 2);
      }
      // The pitch as it will be heard, looked at often enough in each pixel for a fast LFO to show.
      g.strokeStyle = '#ffb454';
      g.lineWidth = 1.4;
      g.beginPath();
      for (let x = 8; x <= w - 8; x += 0.2) {
        const y = Y(B.pitchAt(points, v.from + ((x - 8) / (w - 16)) * v.span, bpm()));
        if (x === 8) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      // The line each LFO swings about.
      g.strokeStyle = '#6fd3c1';
      g.setLineDash([4, 3]);
      points.forEach((p, i) => {
        if (!p[3]) return;
        const end = points[i + 1] ? points[i + 1][0] : v.from + v.span;
        g.beginPath();
        for (let n = 0; n <= 40; n++) { const ms = p[0] + ((end - p[0]) * n) / 40 - (n === 40 ? 1e-6 : 0); g[n ? 'lineTo' : 'moveTo'](X(ms), Y(line(points, i, ms))); }
        g.stroke();
      });
      g.setLineDash([]);
      if (!state_.draw) points.forEach((p) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(X(p[0]), Y(p[1]), 4, 0, 2 * Math.PI); g.fill(); });
    };
    // The stretch's own line, without any LFO on it.
    const line = (points, i, ms) => B.pitchAt([[points[i][0], points[i][1], points[i][2]], ...(points[i + 1] ? [points[i + 1]] : [])], ms);
    const segment = (ms) => { const points = get(); let i = points.length - 1; while (i > 0 && points[i][0] > ms) i--; return i; };
    const nearPoint = (p) => get().findIndex(([ms, st]) => Math.hypot(X(ms) - p.x, Y(st) - p.y) < 9);
    // The stretch under the pointer: close to its line, or inside an LFO's swing.
    const nearLine = (p) => {
      const points = get(), i = segment(p.ms), lfo = points[i][3];
      const far = Math.abs(Y(line(points, i, p.ms)) - p.y), room = lfo ? Math.max(10, Math.abs(Y(0) - Y(lfo.depth)) + 6) : 10;
      return far <= room ? i : -1;
    };
    const change = (i, more) => set(get().map((p, n) => (n === i ? more(p) : p)));
    const settled = () => { fill(); paint(); done(); };
    const toggle = (i) => {
      change(i, (p) => (p[3] ? [p[0], p[1], p[2]] : [p[0], p[1], p[2], { depth: 7, shape: 0, rate: 30, beats: 0 }]));
      state_.chosen = i;
      settled();
    };
    const remove = (i) => {
      if (i === 0 || get().length <= 1) return;
      set(get().filter((_, n) => n !== i));
      state_.chosen = Math.min(state_.chosen, get().length - 1);
      settled();
    };
    // Follows the pointer until it is let go.
    const drag = (move, end) => {
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); held = null; end(); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };

    canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      const p = at(down), n = state_.draw ? -1 : nearPoint(p);
      if (down.button === 2) {
        if (n >= 0) remove(n);
        else { const i = state_.draw ? segment(p.ms) : nearLine(p); if (i >= 0) toggle(i); }
        return;
      }
      if (down.button) return;
      if (n >= 0 && down.detail >= 2) return remove(n);
      held = { whole: whole(), reach: reach() };
      if (state_.draw) {
        // A stroke takes the place of whatever was over the same stretch of time.
        const before = get().map((q) => q.slice()), stroke = [[p.ms, p.st]];
        let last = p.x;
        const put = () => {
          const drawn = stroke.slice().sort((a, b) => a[0] - b[0]).map(([ms, st]) => [round(ms), round(st), 0]);
          const lo = drawn[0][0], hi = drawn[drawn.length - 1][0];
          const points = [...before.filter((q) => q[0] < lo), ...drawn, ...before.filter((q) => q[0] > hi)];
          if (points[0][0] > 0) points.unshift([0, points[0][1], 0]);
          set(points);
          paint();
        };
        put();
        drag((e) => {
          const q = at(e);
          if (Math.abs(q.x - last) < 4) return;
          last = q.x;
          stroke.push([q.ms, q.st]);
          put();
        }, settled);
        return;
      }
      const i = n >= 0 ? -1 : nearLine(p), from = i >= 0 ? get()[i].slice() : null, next = i >= 0 ? get()[i + 1]?.slice() : null;
      let moved = false, panned = down.clientX;
      drag((e) => {
        if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
        moved = true;
        const q = at(e), points = get();
        if (n >= 0) {
          const low = n ? points[n - 1][0] : 0, high = points[n + 1] ? points[n + 1][0] : 8000;
          change(n, (was) => [n ? round(clamp(q.ms, low, high)) : 0, round(q.st), was[2], ...(was[3] ? [was[3]] : [])]);
        } else if (i >= 0 && (from[3] || !next)) {
          // An LFO's line (or the level the curve ends on) is moved up and down: its pitch.
          const by = round(q.st - p.st);
          set(points.map((w, j) => (j === i ? [w[0], clamp(round(from[1] + by), -96, 96), w[2], ...(w[3] ? [w[3]] : [])] : j === i + 1 && next ? [w[0], clamp(round(next[1] + by), -96, 96), w[2], ...(w[3] ? [w[3]] : [])] : w)));
        } else if (i >= 0) {
          const bent = clamp((from[2] || 0) + ((e.clientY - down.clientY) / 60) * (next[1] < from[1] ? -1 : 1), -1, 1);
          change(i, (was) => [was[0], was[1], Math.round(bent * 100) / 100]);
        } else {
          CurveView.pan(view, whole(), ((panned - e.clientX) / Math.max(1, canvas.clientWidth)) * CurveView.of(view, whole()).span);
          panned = e.clientX;
        }
        paint();
      }, () => {
        if (moved) { if (n >= 0 || i >= 0) { if (i >= 0) state_.chosen = i; settled(); } return; }
        if (n >= 0) { state_.chosen = n; fill(); return; }
        if (i >= 0 && get()[i][3]) { state_.chosen = i; fill(); return; }
        // A click adds a point: on the line if it was near it, else where it was.
        const points = get(), ms = round(Math.min(8000, p.ms)), where = points.findIndex((q) => q[0] > ms);
        const point = [ms, round(i >= 0 ? line(points, i, ms) : p.st), 0];
        const grown = where < 0 ? [...points, point] : [...points.slice(0, where), point, ...points.slice(where)];
        set(grown);
        state_.chosen = grown.indexOf(point);
        settled();
      });
    };
    CurveView.wheel(canvas, view, whole, (e) => at(e).ms, paint);

    // The chosen stretch's settings.
    const row = make('div', { className: 'bar' });
    const slide = (label, value, min, max, step, show, write, log) => {
      const input = make('input', log ? { type: 'range', min: 0, max: 1, step: 0.001, value: Math.log(value / min) / Math.log(max / min) } : { type: 'range', min, max, step, value });
      const out = make('output', { textContent: show(value) });
      input.oninput = () => { const v = log ? round(min * (max / min) ** Number(input.value)) : Number(input.value); out.textContent = show(v); write(v); paint(); };
      input.onchange = () => done();
      return make('label', {}, label, input, out);
    };
    function fill() {
      const points = get(), i = Math.min(state_.chosen, points.length - 1), p = points[i], next = points[i + 1], lfo = p[3];
      const st = (v) => `${v > 0 ? '+' : ''}${v} st`;
      const lfoSet = (more) => change(i, (was) => [was[0], was[1], was[2], { ...was[3], ...more }]);
      const level = (j, v) => change(j, (was) => [was[0], v, was[2], ...(was[3] ? [was[3]] : [])]);
      const notes = make('select', { title: 'A rate in Hz, or a note value at the song’s BPM' }, ...NOTES.map(([v, name]) => new Option(name, v)));
      if (lfo) {
        notes.value = (NOTES.find(([v]) => Math.abs(v - lfo.beats) < 1e-6) || NOTES[0])[0];
        notes.onchange = () => { lfoSet({ beats: Number(notes.value) }); settled(); };
      }
      row.replaceChildren(
        make('strong', { textContent: `${lfo ? 'LFO' : next ? 'Line' : 'Held'} from ${round(p[0])} ms${next ? ` to ${round(next[0])} ms` : ''}` }),
        slide(next ? 'Start pitch' : 'Pitch', p[1], -96, 96, 0.1, st, (v) => level(i, v)),
        ...(next ? [slide('End pitch', next[1], -96, 96, 0.1, st, (v) => level(i + 1, v))] : []),
        ...(lfo ? [
          make('div', { className: 'seg' }, ...B.LFO_SHAPES.map((name, n) => make('button', { textContent: name, className: n === lfo.shape ? 'on' : '', onclick: () => { lfoSet({ shape: n }); settled(); } }))),
          make('label', {}, 'Rate ', notes),
          ...(lfo.beats ? [] : [slide('Hz', lfo.rate, 0.5, 5000, 0.1, (v) => `${v} Hz`, (v) => lfoSet({ rate: v }), true)]),
          slide('Swing', lfo.depth, 0, 48, 0.1, (v) => `±${v} st`, (v) => lfoSet({ depth: v })),
        ] : []),
        make('button', { textContent: lfo ? 'Back to a line' : 'Make it an LFO', onclick: () => toggle(i) }));
    }

    const mode = make('div', { className: 'seg' });
    const modes = () => mode.replaceChildren(...['Curves', 'Draw'].map((name, n) => make('button', { textContent: name, className: !!n === state_.draw ? 'on' : '', onclick: () => { state_.draw = !!n; modes(); paint(); } })));
    modes();
    el.append(
      make('div', { className: 'bar' }, make('strong', { textContent: 'PITCH ENVELOPE' }), mode, CurveView.buttons(view, whole, paint),
        make('button', { textContent: 'Reset', title: 'A plain falling pitch', onclick: () => { set(BeatSynth.startEnv({})); state_.chosen = 0; settled(); } })),
      canvas, row);
    fill();
    new ResizeObserver(paint).observe(canvas);
    return el;
  }

  return { editor };
})();
