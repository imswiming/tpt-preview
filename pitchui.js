// The editor of every drawn curve: a drum layer's pitch and other settings, a modulator's envelope
// or LFO cycle, a patch module's shape, an instrument's envelope. Points are dragged, lines bent, a
// stroke drawn freehand, brushed over (eraser, smooth, nudge), and any stretch turned into an LFO by
// right-clicking it. It works in milliseconds; the owner turns its own units into them.
'use strict';

const PitchUI = (() => {
  // A bend pulled `by` further (a unit is 60 px of drag): as fine as ever near straight, then faster
  // and faster, up to where the line is all but a square corner.
  const BEND = 50, FINE = 0.6, EASE = 0.4;
  const bendBy = (from, by) => {
    const size = Math.abs(from), u = Math.sign(from) * (size <= FINE ? size : FINE + EASE * Math.log(size / FINE)) + by, far = Math.abs(u);
    return Math.round(Math.sign(u) * Math.min(BEND, far <= FINE ? far : FINE * Math.exp((far - FINE) / EASE)) * 100) / 100;
  };
  const kept = new Map(); // key -> { draw, chosen, view } (the panel is remade often)
  const NOTES = [[0, 'Free (Hz)'], [0.0625, '1/64'], [0.125, '1/32'], [1 / 6, '1/16 triplet'], [0.25, '1/16'], [0.375, '1/16 dotted'], [1 / 3, '1/8 triplet'], [0.5, '1/8'], [0.75, '1/8 dotted'], [1, '1/4'], [2, '1/2'], [4, '1 bar']];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const PITCH = { name: 'Pitch', unit: 'st', reach: 24, most: 96, depth: 7, swing: 48 };
  const TOOLS = [['curves', 'Curves'], ['draw', 'Draw'], ['erase', 'Eraser'], ['smooth', 'Smooth'], ['nudge', 'Nudge']];

  // The target of a curve that goes from nothing to full (an envelope, an LFO's cycle, a shape).
  const LEVEL = { name: 'Level', unit: '', min: 0, most: 1, reach: 1, depth: 0.25, swing: 0.5, step: 0.001, show: (v) => `${Math.round(v * 1000) / 10}%` };

  // `target`: what the values are (see BeatSynth.ENV_TARGETS; pitch when left out), `min` for one that
  // doesn't swing about zero. `reset` gives the curve to go back to. Of `opts`:
  //   end()    the curve is this long in ms (a shape, a cycle)     pin    its two ends stay there
  //   wrap     it is a cycle: the last stretch runs round to the first point
  //   tail     the release after the last point: { ms(), set(ms), bend(), setBend(c) }
  //   height(ms)  what to draw while nothing is drawn yet (an ADSR's or a preset's own shape)
  //   snap(ms, e) where a point goes in time          longest   the furthest a point can be, ms
  //   mark()   where it is now, ms, or null           title     in place of "NAME ENVELOPE"
  //   extra    more buttons for the top bar           compact   a lower graph
  function editor({ get: read, set: write, done, bpm, length, key, target = PITCH, reset, ...opts }) {
    const C = DSP.curves;
    // (Nothing that is no number is ever shown or saved: see DSP.curves.clean.)
    const get = () => C.clean(read()), set = (points) => write(opts.free && !points.length ? [] : C.clean(points));
    const state_ = kept.get(key) || { tool: 'curves', size: 30, strength: 0.5, chosen: 0, view: {} };
    // A curve that goes from nothing to full (`single`) has those ends. One that moves a pitch or a
    // setting has none: this is only so far that no number can run away (the sound saturates well before).
    const unit = target.unit ? ` ${target.unit}` : '', single = target.min !== undefined;
    const most = single ? target.most : target.unit === 'dB' ? 240 : target.unit === 'oct' ? 100 : 1200;
    const least = single ? target.min : -most, fine = target.step || (target.most <= 8 ? 0.01 : 0.1);
    const widest = single ? target.swing || most / 2 : most; // an LFO's swing
    const neat = (v) => Math.round(v / fine) / Math.round(1 / fine);
    const value = (v) => (target.show ? target.show(v) : `${v > 0 ? '+' : ''}${neat(v)}${unit}`);
    kept.set(key, state_);
    const B = BeatSynth, view = state_.view;
    const picks = opts.picks;
    // What a change to stretch `i` goes to: every picked line, if it is one of them.
    const alike = (i) => (picks?.segs.has(i) ? [...picks.segs] : [i]);
    // Laid over the arrangement (`bare`): the song's own view (`view`), no grid of its own, no ends
    // that have to stay (`free`), and a canvas of the owner's.
    const px = opts.bare ? 0 : 8, py = opts.bare ? 6 : 14;
    const el = make('div', { className: `beatPitch${opts.compact ? ' compact' : ''}` }), canvas = opts.canvas || make('canvas', { title: 'Double-click: add a point, or remove the one there. Click: pick a point or stretch. Drag a point to move it, a line to bend it, an LFO up or down, a purple diamond sideways for a fade and up or down for the swing. Right-click a stretch: make it an LFO (or a line again). Wheel: zoom (with Ctrl: up and down). Middle button: pan. Drag past the top or bottom to go further.' });
    const shownView = () => (opts.view ? opts.view() : CurveView.of(view, whole()));
    const wrap = () => (opts.wrap ? opts.end() : 0);
    const ending = () => (opts.end ? opts.end() : length ? length() || undefined : undefined); // ms, or open
    const longest = () => (opts.end ? opts.end() * (opts.wrap ? 0.9999 : 1) : opts.longest || 8000);
    // A time as it is kept: to a tenth of a ms, or finer where the whole curve is short.
    const round = (ms) => { const step = opts.end ? Math.min(0.1, opts.end() / 2000) : 0.1; return Math.round(ms / step) * step; };
    const snapped = (ms, e) => (opts.snap && e ? opts.snap(ms, e) : ms);
    let held = null; // what is shown, kept still while dragging
    const lastMs = () => { const points = get(); return points[points.length - 1][0]; };
    const whole = () => held?.whole || (opts.end ? opts.end()
      : Math.max(100, lastMs() * 1.25, opts.tail ? (lastMs() + opts.tail.ms()) * 1.12 : 0, ending() || 0));
    // How far up and down is shown: enough for all of the curve, or as zoomed to (Ctrl+wheel).
    const needed = () => Math.max(target.reach, Math.ceil(Math.max(0, ...get().map((p) => Math.abs(p[1] || 0) + ((p[3] && p[3].depth) || 0))) / (target.reach / 2)) * (target.reach / 2));
    // While dragging, the scale only opens out (past the edge); what the pointer means stays as it was.
    const reach = () => (held?.reach ? Math.max(held.reach, state_.reach ? 0 : needed()) : state_.reach || needed());
    const range = () => (single ? [least, most] : [-reach(), reach()]);
    const pointed = () => (single ? [least, most] : [-(held?.reach || reach()), held?.reach || reach()]);
    const size = () => ({ w: canvas.clientWidth, h: canvas.clientHeight });
    const X = (ms) => { const v = shownView(); return px + ((ms - v.from) / v.span) * (size().w - 2 * px); };
    const Y = (v) => { const [lo, hi] = range(); return size().h - py - ((v - lo) / (hi - lo)) * (size().h - 2 * py); };
    const at = (e) => {
      // (The panel may be drawn scaled, as patch mode is when zoomed: everything is in the canvas's own pixels.)
      const b = canvas.getBoundingClientRect(), v = shownView(), w = size().w || b.width, h = size().h || b.height;
      const x = ((e.clientX - b.left) * w) / (b.width || 1), y = ((e.clientY - b.top) * h) / (b.height || 1), [lo, hi] = pointed();
      if (held && (y < 0 || y > h)) held.past = true;
      return { x, y, ms: Math.max(0, v.from + ((x - px) / (w - 2 * px)) * v.span), st: clamp(lo + ((h - py - y) / (h - 2 * py)) * (hi - lo), least, most) };
    };
    // The curve as it will be heard, at `ms`.
    const heard = (points, ms) => {
      const plain = opts.height?.(ms);
      if (plain !== undefined) return plain;
      const v = C.at(points, ms, bpm(), ending(), 1, wrap());
      return single ? clamp(v, least, most) : v;
    };
    // The same with the release after it.
    const shown = (points, ms) => {
      if (!opts.tail) return heard(points, ms);
      const from = points[points.length - 1][0], r = Math.max(1e-6, opts.tail.ms());
      return ms <= from ? heard(points, ms) : ms - from >= r ? 0 : heard(points, ms) * (1 - C.bend((ms - from) / r, opts.tail.bend()));
    };

    let still = null; // the picture but for the playback bar, kept while nothing in it changes
    const mark = (g, h) => { const now = opts.mark?.(); if (now !== null && now !== undefined) { g.fillStyle = '#fff'; g.fillRect(Math.round(X(now)), 0, 1, h); } };
    const paint = () => {
      if (!canvas.clientWidth || (opts.bare && window.sizingTracks)) return;
      // (Redrawing a long curve took tens of ms a lane, on every frame of anything being dragged.)
      let key = null;
      if (opts.stamp) {
        const { w, h } = size();
        key = JSON.stringify([w, h, window.devicePixelRatio, shownView(), state_, get(), opts.selection?.get(), picks && [[...picks.nodes], [...picks.segs]], pulling, opts.stamp()]);
        if (still?.key === key) {
          const g = canvas.getContext('2d');
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.clearRect(0, 0, canvas.width, canvas.height);
          g.drawImage(still.copy, 0, 0);
          g.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
          mark(g, h);
          return;
        }
      }
      const ratio = window.devicePixelRatio || 1, { w, h } = size(), g = canvas.getContext('2d'), points = get(), v = shownView();
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (opts.bare) g.clearRect(0, 0, w, h);
      else { g.fillStyle = '#12151b'; g.fillRect(0, 0, w, h); }
      opts.underlay?.(g, w, h, v); // (what the curve is drawn over, e.g. the recording)
      g.font = '10px system-ui';
      const { step, text } = CurveView.ticks(v.span);
      for (let ms = Math.ceil(v.from / step) * step; !opts.bare && ms < v.from + v.span; ms += step) {
        g.fillStyle = '#2a303a';
        g.fillRect(Math.round(X(ms)), 0, 1, h);
        g.fillStyle = '#98a0ab';
        g.fillText(text(ms), X(ms) + 3, h - 3);
      }
      for (const ms of opts.lines?.() || []) { g.fillStyle = '#3a4250'; g.fillRect(Math.round(X(ms)), 0, 1, h - 12); }
      const [lo, hi] = range();
      let gap = single ? (hi - lo) / 4 : target.reach / 2;
      while (!single && (hi - lo) / gap > 10) gap *= 2;
      while (!single && (hi - lo) / gap < 3) gap /= 2;
      for (let st = single ? lo : Math.ceil(lo / gap) * gap; !opts.bare && st <= hi + gap / 1000; st += gap) {
        g.fillStyle = !single && Math.abs(st) < gap / 2 ? '#46505f' : '#232932';
        g.fillRect(0, Math.round(Y(st)), w, 1);
        g.fillStyle = '#98a0ab';
        g.fillText(value(st), 2, Y(st) - 2);
      }
      // The pitch as it will be heard, looked at often enough in each pixel for a fast LFO to show.
      const ink = opts.color?.() || { line: '#ffb454' };
      g.strokeStyle = ink.line;
      g.lineWidth = opts.bare ? 2 : 1.4;
      g.beginPath();
      const fine = opts.height || points.some((p) => p[3]) ? 0.2 : 1; // (only an LFO needs looking at that closely)
      for (let x = px; x <= w - px; x += fine) {
        const y = Y(shown(points, v.from + ((x - px) / (w - 2 * px)) * v.span));
        if (x === px) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      if (ink.fill) {
        g.lineTo(w - px, h);
        g.lineTo(px, h);
        g.fillStyle = ink.fill;
        g.fill();
      }
      const chosenSpan = opts.selection?.get();
      if (chosenSpan) { g.fillStyle = opts.rangeFill || 'rgba(111, 211, 193, .22)'; g.fillRect(X(chosenSpan[0]), 0, Math.max(1, X(chosenSpan[1]) - X(chosenSpan[0])), h); }
      // The line each LFO swings about.
      g.strokeStyle = '#6fd3c1';
      g.setLineDash([4, 3]);
      points.forEach((p, i) => {
        if (!p[3]) return;
        const end = points[i + 1] ? points[i + 1][0] : wrap() ? wrap() : v.from + v.span;
        g.beginPath();
        for (let n = 0; n <= 40; n++) { const ms = p[0] + ((end - p[0]) * n) / 40 - (n === 40 ? 1e-6 : 0); g[n ? 'lineTo' : 'moveTo'](X(ms), Y(line(points, i, ms))); }
        g.stroke();
      });
      g.setLineDash([]);
      // The fades' ramps, and what to pull them by.
      if (state_.tool === 'curves') {
        const all = handles();
        g.strokeStyle = '#d98cff';
        g.fillStyle = '#d98cff';
        g.lineWidth = 1;
        for (const h of all) {
          const from = h.k === 'fadeIn' ? h.f.start : h.f.stop, base = line(points, h.k === 'fadeIn' ? h.f.first : h.f.last, h.k === 'fadeIn' ? h.f.start : h.f.stop - 1e-6);
          for (const way of [1, -1]) { g.beginPath(); g.moveTo(X(from), Y(base)); g.lineTo(h.x, Y(line(points, Math.max(h.f.first, Math.min(h.f.last, segment(h.ms))), h.ms) + way * h.f.depth)); g.stroke(); }
          g.beginPath();
          g.moveTo(h.x, h.y - 6); g.lineTo(h.x + 6, h.y); g.lineTo(h.x, h.y + 6); g.lineTo(h.x - 6, h.y);
          g.fill();
          if (pulling && pulling.k === h.k && pulling.f.first === h.f.first) g.fillText(`${h.k === 'fadeIn' ? 'Fade in' : 'Fade out'} ${pulling.value} ${h.f.unit === 1 ? 'ms' : 'beats'}${pulling.swing === null ? '' : `, swing ±${pulling.swing}${unit}`}`, clamp(h.x + 8, 2, size().w - 200), h.y + 14);
        }
      }
      if (state_.tool !== 'draw') points.forEach((p) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(X(p[0]), Y(p[1]), 4, 0, 2 * Math.PI); g.fill(); });
      if (opts.tail && state_.tool === 'curves') { // what the release is pulled by
        g.strokeStyle = '#9fdcff';
        g.lineWidth = 1.5;
        g.strokeRect(X(lastMs() + opts.tail.ms()) - 4, Y(0) - 4, 8, 8);
      }
      if (picks) {
        g.strokeStyle = '#ffffff';
        g.lineWidth = 3.5;
        for (const i of picks.segs) {
          const p = points[i], next = points[i + 1];
          if (!p) continue;
          const to = next ? next[0] : v.from + v.span;
          g.beginPath();
          for (let k = 0; k <= 60; k++) { const ms = p[0] + ((to - p[0]) * k) / 60; g[k ? 'lineTo' : 'moveTo'](X(ms), Y(line(points, i, ms))); }
          g.stroke();
        }
        const inRange = chosenSpan ? points.flatMap((p, i) => (p[0] >= chosenSpan[0] - 1 && p[0] <= chosenSpan[1] + 1 ? [i] : [])) : [];
        const lit = new Set([...picks.nodes, ...inRange, ...[...picks.segs].flatMap((i) => [i, i + 1])]);
        g.lineWidth = 2;
        for (const i of lit) {
          const p = points[i];
          if (!p) continue;
          g.fillStyle = '#6fd3c1';
          g.beginPath();
          g.arc(X(p[0]), Y(p[1]), 6, 0, 2 * Math.PI);
          g.fill();
          g.stroke();
        }
      }
      if (key && canvas.width && canvas.height) {
        const copy = still?.copy || document.createElement('canvas');
        if (copy.width !== canvas.width || copy.height !== canvas.height) { copy.width = canvas.width; copy.height = canvas.height; }
        const c = copy.getContext('2d');
        c.clearRect(0, 0, copy.width, copy.height);
        c.drawImage(canvas, 0, 0);
        still = { key, copy };
      }
      mark(g, h);
    };
    // The stretch's own line, without any LFO on it.
    const line = (points, i, ms) => C.line(points, i, wrap() && ms < points[0][0] ? ms + wrap() : ms, wrap());
    // Each LFO (over all the stretches it has) and its fades: where it runs from and to, and how long
    // each fade is, in ms. The last one fades into the end of the hit.
    const fades = () => {
      const points = get(), out = [];
      for (let first = 0; first < points.length; first++) {
        if (!points[first][3]) continue;
        const last = C.run(points, first)[1], head = points[first][3], unit = head.fadeBeats ? 60000 / bpm() : 1;
        // (`open`: it runs on with no end of its own, so there is nothing to fade out into.)
        const start = points[first][0], open = !points[last + 1] && ending() === undefined;
        const stop = points[last + 1] ? points[last + 1][0] : Math.max(start, ending() ?? whole());
        out.push({ first, last, start, stop, open, unit, depth: head.depth, in: Math.min(stop - start, (head.fadeIn || 0) * unit), out: open ? 0 : Math.min(stop - start, (points[last][3].fadeOut || 0) * unit) });
        first = last;
      }
      return out;
    };
    // The handle of each fade: at the top of the swing, where the fade has finished (or starts).
    const handles = () => fades().flatMap((f) => [['fadeIn', f.start + f.in], ...(f.open ? [] : [['fadeOut', f.stop - f.out]])].map(([k, ms]) => {
      const points = get(), i = Math.max(f.first, Math.min(f.last, segment(ms)));
      return { f, k, x: X(ms), y: clamp(Y(line(points, i, ms) + f.depth), 7, size().h - 7), ms };
    }));
    let pulling = null; // the handle being dragged
    // Sideways a handle sets its fade; up and down (`depth`, null to leave it) the LFO's swing.
    const setFade = (f, k, ms, depth) => {
      const room = f.stop - f.start - (k === 'fadeIn' ? f.out : f.in), long = clamp(ms, 0, Math.max(0, room));
      const value = f.unit === 1 ? Math.round(long) : Math.floor((long / f.unit) * 16) / 16;
      const swing = depth === null ? null : neat(clamp(depth, 0, widest));
      set(get().map((w, n) => (n >= f.first && n <= f.last && w[3] ? [w[0], w[1], w[2], { ...w[3], [k]: value, ...(swing === null ? {} : { depth: swing }) }] : w)));
      pulling = { f, k, value, swing };
    };
    const segment = (ms) => { const points = get(); if (wrap() && ms < points[0][0]) return points.length - 1; let i = points.length - 1; while (i > 0 && points[i][0] > ms) i--; return i; };
    const nearPoint = (p) => get().findIndex(([ms, st]) => Math.hypot(X(ms) - p.x, Y(st) - p.y) < 9);
    // The stretch under the pointer: close to its line. An LFO's is its whole time, wherever the
    // pointer is up or down in it (its wiggle goes all over).
    const nearLine = (p) => {
      const points = get(), i = segment(p.ms);
      return points[i][3] || Math.abs(Y(line(points, i, p.ms)) - p.y) <= 10 ? i : -1;
    };
    const change = (i, more) => set(get().map((p, n) => (n === i ? more(p) : p)));
    const settled = () => { fill(); paint(); done(); };
    // A new point: on the line if the press was near it, else where it was. In an LFO's stretch it is on
    // the line the LFO swings about, and the new stretch carries the same LFO on.
    const add = (p, e) => {
      const points = get(), i = nearLine(p), ms = round(clamp(snapped(p.ms, e), 0, longest())), where = points.findIndex((q) => q[0] > ms);
      const lfo = i >= 0 && ms > points[i][0] ? points[i][3] : null;
      const point = [ms, neat(i >= 0 ? line(points, i, ms) : p.st), lfo ? points[i][2] : 0, ...(lfo ? [{ ...lfo, cont: 1 }] : [])];
      const grown = where < 0 ? [...points, point] : [...points.slice(0, where), point, ...points.slice(where)];
      picks?.nodes.clear();
      picks?.segs.clear();
      set(grown);
      state_.chosen = grown.indexOf(point);
      settled();
    };
    const toggle = (i) => {
      const has = !!get()[i][3], those = alike(i);
      set(get().map((p, n) => (!those.includes(n) ? p : has ? [p[0], p[1], p[2]] : p[3] ? p : [p[0], p[1], p[2] || 0, { depth: target.depth, shape: 0, rate: 30, beats: 0 }])));
      state_.chosen = i;
      settled();
    };
    // (The first and last points stay; a cycle needs only two of any.)
    const stays = (i) => (opts.free ? false : opts.wrap ? get().length <= 2 : i === 0 || i >= get().length - 1);
    const remove = (i) => {
      if (stays(i)) return;
      picks?.nodes.clear();
      picks?.segs.clear();
      set(get().filter((_, n) => n !== i));
      state_.chosen = Math.max(0, Math.min(state_.chosen, get().length - 1));
      settled();
    };
    // Follows the pointer until it is let go.
    const drag = (move, end) => {
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); if (held?.past) delete state_.reach; held = null; end(); paint(); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };

    canvas.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); };
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      // The middle button pans, with any tool, and touches nothing (no autoscroll: see preventDefault).
      if (down.button === 1) {
        if (opts.view) return; // (the arrangement pans itself)
        const box = canvas.getBoundingClientRect(), f = (down.clientX - box.left) / (box.width || 1);
        stripDrag(canvas, down, (dx, dy) => {
          const now = CurveView.of(view, whole());
          CurveView.zoom(view, whole(), stripZoom(dy), now.from + f * now.span);
          CurveView.pan(view, whole(), ((-PAN_SPEED * dx) / (box.width || 1)) * now.span);
          paint();
        });
        return;
      }
      // Shift and drag picks a stretch of time, for the owner to work on (on a line or node, see below).
      if (opts.selection && down.shiftKey && !down.button && !(picks && state_.tool === 'curves' && (nearPoint(at(down)) >= 0 || nearLine(at(down)) >= 0))) {
        const from = snapped(at(down).ms, down);
        picks?.nodes.clear();
        picks?.segs.clear();
        drag((e) => { const to = snapped(at(e).ms, e); opts.selection.set(to === from ? null : [Math.min(from, to), Math.max(from, to)]); paint(); }, () => {});
        opts.selection.set(null);
        paint();
        return;
      }
      // (The other tools remake the points: nothing stays picked.)
      if (state_.tool !== 'curves') { picks?.nodes.clear(); picks?.segs.clear(); }
      const draw = state_.tool === 'draw', p = at(down), n = state_.tool === 'curves' ? nearPoint(p) : -1;
      // The release: its end is pulled sideways, its line up and down to bend it.
      if (opts.tail && state_.tool === 'curves' && !down.button && n < 0) {
        const from = lastMs(), r = opts.tail.ms();
        const end = Math.hypot(X(from + r) - p.x, Y(0) - p.y) < 10;
        if (end || (p.ms > from && p.ms < from + r && Math.abs(Y(shown(get(), p.ms)) - p.y) < 10)) {
          held = { whole: whole(), reach: reach() };
          const bent = opts.tail.bend();
          let moved = false;
          drag((e) => {
            if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
            moved = true;
            if (end) opts.tail.set(Math.round(clamp(at(e).ms - from, 1, 10000)));
            else opts.tail.setBend(bendBy(bent, -(e.clientY - down.clientY) / 60));
            paint();
          }, () => { if (moved) settled(); });
          return;
        }
      }
      if (down.button === 2) {
        if (n >= 0) remove(n);
        else { const i = state_.tool === 'curves' ? nearLine(p) : segment(p.ms); if (i >= 0) toggle(i); }
        return;
      }
      if (down.button) return;
      // A fade's handle is pulled sideways. (Where both are on one spot, the side pressed says which.)
      const grip = state_.tool === 'curves' && n < 0 ? handles().filter((h) => Math.hypot(h.x - p.x, h.y - p.y) < 10)
        .sort((a, b) => Math.abs(a.x + (a.k === 'fadeIn' ? 3 : -3) - p.x) - Math.abs(b.x + (b.k === 'fadeIn' ? 3 : -3) - p.x))[0] : null;
      if (grip) {
        held = { whole: whole(), reach: reach() };
        let moved = false, upDown = false;
        state_.chosen = grip.f.first;
        drag((e) => {
          const q = at(e);
          moved = true;
          // (The depth moves only once the pointer has gone up or down, so a sideways pull leaves it.)
          upDown = upDown || Math.abs(e.clientY - down.clientY) > 4;
          const points = get(), i = Math.max(grip.f.first, Math.min(grip.f.last, segment(grip.ms)));
          setFade(grip.f, grip.k, grip.k === 'fadeIn' ? q.ms - grip.f.start : grip.f.stop - q.ms, upDown ? q.st - line(points, i, grip.ms) : null);
          paint();
        }, () => { pulling = null; if (moved) settled(); else { fill(); paint(); } });
        return;
      }
      // Twice in one place: a point there goes, and elsewhere one is made.
      if (state_.tool === 'curves' && down.detail >= 2) return n >= 0 ? remove(n) : add(p, down);
      held = { whole: whole(), reach: reach() };
      if (['erase', 'smooth', 'nudge'].includes(state_.tool)) {
        // One stroke of a brush: its size on the screen, in ms here.
        const reachMs = () => (state_.size / Math.max(1, canvas.clientWidth - 2 * px)) * shownView().span;
        const before = get().map((q) => q.slice()), r = reachMs();
        const stroke = (q) => {
          if (state_.tool === 'erase') {
            // An LFO whose line is brushed goes back to a line.
            const was = get(), end = was[was.length - 1];
            let points = C.brush.erase(was, q.ms, r);
            if (opts.pin && points[points.length - 1] !== end) points = [...points, end];
            if (points.length < 2 && opts.wrap) points = was.slice(0, 2);
            points = points.map((w, i) => (w[3] && w[0] <= q.ms && (!points[i + 1] || points[i + 1][0] > q.ms) && Math.abs(Y(line(points, i, q.ms)) - q.y) < 8 ? [w[0], w[1], w[2]] : w));
            set(points);
          } else if (state_.tool === 'smooth') set(C.brush.smooth(get(), q.ms, r, state_.strength));
          else {
            set(C.brush.nudge(before, p.ms, r, q.ms - p.ms, q.st - p.st).map((w, i) => [opts.pin && i === before.length - 1 ? w[0] : round(clamp(w[0], 0, longest())), clamp(neat(w[1]), least, most), ...w.slice(2)]));
          }
          state_.chosen = Math.min(state_.chosen, get().length - 1);
          paint();
        };
        stroke(p);
        drag((e) => stroke(at(e)), settled);
        return;
      }
      if (draw) {
        // A stroke takes the place of whatever was over the same stretch of time.
        const before = get().map((q) => q.slice()), stroke = [[p.ms, p.st]];
        let last = p.x;
        const put = () => {
          const drawn = stroke.slice().sort((a, b) => a[0] - b[0]).map(([ms, st]) => [round(clamp(ms, 0, longest())), neat(st), 0]);
          const lo = drawn[0][0], hi = drawn[drawn.length - 1][0];
          const ahead = before.filter((q) => q[0] < lo), after = before.filter((q) => q[0] > hi);
          // (With a value it rests at: the stroke starts and ends there, where nothing else is drawn.)
          const from = opts.rest !== undefined && lo > 1 && (!ahead.length || ahead[ahead.length - 1][1] === opts.rest) ? [[lo - 1, opts.rest, 0]] : [];
          const to = opts.rest !== undefined && !after.length ? [[hi + 1, opts.rest, 0]] : [];
          const points = [...ahead, ...from, ...drawn, ...to, ...after];
          if (points[0][0] > 0 && !opts.wrap && !opts.free) points.unshift([0, points[0][1], 0]);
          if (opts.pin && points[points.length - 1][0] < opts.end()) points.push([opts.end(), points[points.length - 1][1], 0]);
          if (opts.wrap && points.length < 2) points.push([Math.min(longest(), points[0][0] + 1), points[0][1], 0]);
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
      // A press inside the stretch picked takes hold of that piece of the curve (the owner's to move).
      const range = opts.selection?.get();
      if (picks && opts.piece && state_.tool === 'curves' && range && p.ms >= range[0] && p.ms <= range[1]) {
        const i = n >= 0 ? -1 : nearLine(p);
        return opts.piece(down, range, () => { // (only a click after all: what is under it is picked)
          opts.selection.set(null);
          picks.nodes.clear();
          picks.segs.clear();
          if (n >= 0) picks.nodes.add(n); else if (i >= 0) picks.segs.add(i);
          state_.chosen = Math.max(0, n >= 0 ? n : i);
          fill();
          paint();
        });
      }
      if (picks && state_.tool === 'curves') return pickDrag(down, p, n);
      const i = n >= 0 ? -1 : nearLine(p), from = i >= 0 ? get()[i].slice() : null, next = i >= 0 ? get()[i + 1]?.slice() : null;
      let moved = false, panned = down.clientX;
      drag((e) => {
        if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
        moved = true;
        const q = at(e), points = get();
        if (n >= 0) {
          const low = n ? points[n - 1][0] : 0, high = points[n + 1] ? points[n + 1][0] : longest();
          const last = n === points.length - 1;
          const ms = !n && !opts.wrap && !opts.free ? 0 : opts.pin && last ? points[n][0] : round(clamp(snapped(q.ms, e), low, high));
          change(n, (was) => [ms, neat(q.st), was[2], ...(was[3] ? [was[3]] : [])]);
        } else if (i >= 0 && (from[3] || !next)) {
          // An LFO's line (or the level the curve ends on) is moved up and down: its pitch.
          const by = neat(q.st - p.st);
          set(points.map((w, j) => (j === i ? [w[0], clamp(neat(from[1] + by), least, most), w[2], ...(w[3] ? [w[3]] : [])] : j === i + 1 && next ? [w[0], clamp(neat(next[1] + by), least, most), w[2], ...(w[3] ? [w[3]] : [])] : w)));
        } else if (i >= 0) {
          const bent = bendBy(from[2] || 0, ((e.clientY - down.clientY) / 60) * (next[1] < from[1] ? -1 : 1));
          change(i, (was) => [was[0], was[1], bent]);
        } else {
          CurveView.pan(view, whole(), ((panned - e.clientX) / Math.max(1, canvas.clientWidth)) * CurveView.of(view, whole()).span);
          panned = e.clientX;
        }
        paint();
      }, () => {
        if (moved) { if (n >= 0 || i >= 0) { if (i >= 0) state_.chosen = i; settled(); } return; }
        // A single click only picks: the point, or the stretch.
        if (n >= 0 || i >= 0) { state_.chosen = n >= 0 ? n : i; fill(); }
      });
    };
    // Nodes and lines are picked (click; Shift adds or takes away) and what is picked moves together:
    // lines up and down, nodes both ways, Shift for fine. Alt and drag on a line bends it. A drag
    // from empty room picks a stretch of time.
    function pickDrag(down, p, n) {
      const i = n >= 0 ? -1 : nearLine(p), shift = down.shiftKey;
      let moved = false;
      const far = (e) => Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= 4;
      opts.selection?.set(null);
      if (n < 0 && i < 0) { // empty room
        picks.nodes.clear();
        picks.segs.clear();
        const from = snapped(p.ms, down);
        drag((e) => {
          if (!moved && !far(e)) return;
          moved = true;
          const to = snapped(at(e).ms, e);
          opts.selection?.set(to === from ? null : [Math.min(from, to), Math.max(from, to)]);
          paint();
        }, () => { fill(); paint(); });
        paint();
        return;
      }
      const set_ = n >= 0 ? picks.nodes : picks.segs, k = n >= 0 ? n : i, had = set_.has(k);
      if (!had) {
        if (!shift) { picks.nodes.clear(); picks.segs.clear(); }
        set_.add(k);
      }
      state_.chosen = k;
      const before = get().map((q) => q.slice()), bent = i >= 0 ? before[i][2] || 0 : 0;
      const ids = [...new Set([...picks.nodes, ...[...picks.segs].flatMap((s) => [s, s + 1])])].filter((j) => before[j]);
      drag((e) => {
        if (!moved && !far(e)) return;
        moved = true;
        const q = at(e), fine_ = e.shiftKey ? 0.2 : 1;
        if (i >= 0 && e.altKey) { // bent
          const next = before[i + 1];
          if (next) set(before.map((w, j) => (j === i ? [w[0], w[1], bendBy(bent, ((e.clientY - down.clientY) / 60) * (next[1] < w[1] ? -1 : 1)), ...(w[3] ? [w[3]] : [])] : w)));
        } else {
          const dv = (q.st - p.st) * fine_;
          let dt = 0;
          if (n >= 0 && before[n]) {
            dt = e.shiftKey ? (q.ms - p.ms) * fine_ : snapped(before[n][0] + q.ms - p.ms, e) - before[n][0];
            // (Nodes don't pass the ones that are not moving.)
            let least_ = -Infinity, most_ = Infinity;
            for (const j of ids) {
              if (!ids.includes(j - 1)) least_ = Math.max(least_, (j ? before[j - 1][0] : 0) - before[j][0]);
              if (!ids.includes(j + 1)) most_ = Math.min(most_, (before[j + 1] ? before[j + 1][0] : longest()) - before[j][0]);
            }
            dt = clamp(dt, least_, most_);
          }
          set(before.map((w, j) => (ids.includes(j) ? [round(w[0] + dt), clamp(neat(w[1] + dv), least, most), ...w.slice(2)] : w)));
        }
        paint();
      }, () => {
        if (moved) return settled();
        if (had && shift) set_.delete(k); // (Shift+click on a picked one lets it go)
        else if (had && !shift) { picks.nodes.clear(); picks.segs.clear(); set_.add(k); }
        fill();
        paint();
      });
      paint();
    }
    // Delete and the arrow keys, on what is picked (the owner says when the keys are the curve's).
    function key_(e) {
      const points = get();
      const ids = [...new Set([...picks.nodes, ...[...picks.segs].flatMap((s) => [s, s + 1])])].filter((j) => points[j]);
      if (!ids.length) return false;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        set(points.filter((_, j) => !ids.includes(j)));
        picks.nodes.clear();
        picks.segs.clear();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const by = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.002 : 0.01) * (most - least);
        set(points.map((w, j) => (ids.includes(j) ? [w[0], clamp(neat(w[1] + by), least, most), ...w.slice(2)] : w)));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const step = (e.key === 'ArrowRight' ? 1 : -1) * (shownView().span / Math.max(1, size().w)) * (e.shiftKey ? 1 : 8);
        let least_ = -Infinity, most_ = Infinity;
        for (const j of ids) {
          if (!ids.includes(j - 1)) least_ = Math.max(least_, (j ? points[j - 1][0] : 0) - points[j][0]);
          if (!ids.includes(j + 1)) most_ = Math.min(most_, (points[j + 1] ? points[j + 1][0] : longest()) - points[j][0]);
        }
        const dt = clamp(step, least_, most_);
        set(points.map((w, j) => (ids.includes(j) ? [round(w[0] + dt), ...w.slice(1)] : w)));
      } else return false;
      settled();
      return true;
    }

    // Ctrl+wheel (a pinch on a touchpad) zooms up and down.
    if (!single) canvas.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      state_.reach = clamp(reach() * (e.deltaY > 0 ? 1.25 : 0.8), target.reach / 16, most);
      paint();
    }, { passive: false, capture: true });
    if (!opts.view) CurveView.wheel(canvas, view, whole, (e) => at(e).ms, paint);

    // The chosen stretch's settings.
    const row = make('div', { className: 'bar' });
    const slide = (label, value, min, max, step, show, write, log) => {
      const input = make('input', log ? { type: 'range', min: 0, max: 1, step: 0.001, value: Math.log(value / min) / Math.log(max / min) } : { type: 'range', min, max, step, value });
      const out = make('output', { textContent: show(value) });
      input.oninput = () => { const v = log ? round(min * (max / min) ** Number(input.value)) : Number(input.value); out.textContent = show(v); write(v); paint(); };
      input.onchange = () => done();
      return make('label', {}, label, input, out);
    };
    // A value of a curve with no ends: a knob over what is on show, and any number can be typed.
    const number = (label, value, from, to, write) => {
      const span = Math.max(to, Math.abs(value) * 1.5);
      const input = make('input', { type: 'number', min: from < 0 ? -span : 0, max: span, step: fine, value: neat(value), title: `${label}: drag, or double-click to type any number` });
      input.oninput = () => { if (input.value === '' || !Number.isFinite(Number(input.value))) return; write(clamp(Number(input.value), from, from < 0 ? most : widest)); paint(); };
      input.onchange = () => { done(); fill(); };
      return make('label', {}, unit ? `${label} (${unit.trim()})` : label, input);
    };
    function fill() {
      const points = get(), i = Math.min(state_.chosen, points.length - 1), p = points[i], next = points[i + 1], lfo = p[3];
      const st = value, run = lfo ? C.run(points, i) : null, open = run && !points[run[1] + 1] && ending() === undefined;
      const lfoSet = (more) => { const those = alike(i); set(get().map((was, n) => (those.includes(n) && was[3] ? [was[0], was[1], was[2], { ...was[3], ...more }] : was))); };
      // The fades are the whole LFO's, over however many stretches it now has.
      const lfoAll = (more) => {
        const [first, last] = C.run(get(), i);
        set(get().map((was, n) => (n >= first && n <= last && was[3] ? [was[0], was[1], was[2], { ...was[3], ...more }] : was)));
      };
      const fade = (label, k) => slide(label, lfo[k] || 0, 0, lfo.fadeBeats ? 16 : 3000, lfo.fadeBeats ? 0.0625 : 1, (v) => `${v} ${lfo.fadeBeats ? 'beats' : 'ms'}`, (v) => lfoAll({ [k]: v }));
      const level = (j, v) => change(j, (was) => [was[0], v, was[2], ...(was[3] ? [was[3]] : [])]);
      const notes = make('select', { title: 'A rate in Hz, or a note value at the song’s BPM' }, ...NOTES.map(([v, name]) => new Option(name, v)));
      if (lfo) {
        notes.value = (NOTES.find(([v]) => Math.abs(v - lfo.beats) < 1e-6) || NOTES[0])[0];
        notes.onchange = () => { lfoSet({ beats: Number(notes.value) }); settled(); };
      }
      row.replaceChildren(
        // (Two points at one time are a step, not a line from there to there.)
        make('strong', { textContent: opts.where ? (next && next[0] - p[0] < 1 ? `Step at ${opts.where(p[0])}` : `${lfo ? 'LFO' : next ? 'Line' : 'Held'} ${opts.where(p[0])}${next ? ` – ${opts.where(next[0])}` : ''}`)
          : `${lfo ? 'LFO' : next ? 'Line' : 'Held'} from ${+round(p[0]).toFixed(3)} ms${next ? ` to ${+round(next[0]).toFixed(3)} ms` : ''}` }),
        ...[[next ? 'Start' : 'Value', p[1], i], ...(next ? [['End', next[1], i + 1]] : [])].map(([label, v, j]) => (single ? slide(label, v, least, most, fine, st, (x) => level(j, x)) : number(label, v, least, reach(), (x) => level(j, x)))),
        ...(lfo ? [
          make('div', { className: 'seg' }, ...B.LFO_SHAPES.map((name, n) => make('button', { textContent: name, className: n === lfo.shape ? 'on' : '', onclick: () => { lfoSet({ shape: n }); settled(); } }))),
          make('label', {}, 'Rate ', notes),
          ...(lfo.beats ? [] : [slide('Hz', lfo.rate, 0.5, 5000, 0.1, (v) => `${v} Hz`, (v) => lfoSet({ rate: v }), true)]),
          single ? slide('Swing', lfo.depth, 0, widest, fine, (v) => `±${target.swingShow ? target.swingShow(v) : target.show ? target.show(v) : v + unit}`, (v) => lfoSet({ depth: v })) : number('Swing ±', lfo.depth, 0, Math.max(target.swing || 0, reach()), (v) => lfoSet({ depth: v })),
          fade('Fade in', 'fadeIn'), ...(open ? [] : [fade('Fade out', 'fadeOut')]),
          make('button', { textContent: lfo.fadeBeats ? 'Fades in beats' : 'Fades in ms', title: 'Time the fades in milliseconds or in beats at the song’s BPM', onclick: () => { lfoAll({ fadeBeats: lfo.fadeBeats ? 0 : 1, fadeIn: 0, fadeOut: 0 }); settled(); } }),
        ] : []),
        make('button', { textContent: lfo ? 'Back to a line' : 'Make it an LFO', onclick: () => toggle(i) }));
    }

    function zoomButtons() {
      const row = CurveView.buttons(view, whole, paint), fit = row.lastChild, all = fit.onclick;
      fit.onclick = () => { delete state_.reach; all(); };
      if (!single) fit.title = 'Show all of it (Ctrl+wheel zooms up and down)';
      return row;
    }

    const mode = make('div', { className: 'seg' });
    // The brush's size and, for smoothing, how hard it works.
    const extras = make('span', {});
    const modes = () => {
      mode.replaceChildren(...TOOLS.map(([id, name]) => make('button', { textContent: name, className: id === state_.tool ? 'on' : '', onclick: () => { state_.tool = id; modes(); paint(); } })));
      const brushed = ['erase', 'smooth', 'nudge'].includes(state_.tool);
      extras.replaceChildren(...(brushed ? [slide('Brush', state_.size, 5, 150, 1, (v) => `${v} px`, (v) => { state_.size = v; })] : []),
        ...(state_.tool === 'smooth' ? [slide('Strength', state_.strength, 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => { state_.strength = v; })] : []));
      for (const input of extras.querySelectorAll('input')) input.onchange = null; // (nothing of the sound changed)
    };
    modes();
    el.append(
      make('div', { className: 'bar' }, make('strong', { textContent: opts.title ?? `${target.name.toUpperCase()} ENVELOPE` }), mode, extras, ...(opts.view ? [] : [zoomButtons()]),
        make('button', { textContent: 'Reset', title: opts.resetTitle ? opts.resetTitle : reset ? 'Take the drawn curve away' : 'A plain falling pitch', onclick: () => { if (reset) reset(); else set(BeatSynth.startEnv({})); state_.chosen = 0; settled(); } }), ...(opts.extra || [])),
      ...(opts.canvas ? [] : [canvas]), row);
    fill();
    new ResizeObserver(paint).observe(canvas);
    el.repaint = paint;
    el.refresh = () => { fill(); paint(); };
    if (picks) el.key = key_;
    el.canvas = canvas;
    return el;
  }

  return { editor, LEVEL };
})();
