// The scope under the patch: what comes out of the cable that is selected. The patch is worked here
// by itself, as the player works it: from the start of a note of C4 while nothing plays, and along
// with the note (or the song, for an effect) while it does.
'use strict';

const PatchScope = (() => {
  const SPANS = [[0.005, '5 ms'], [0.02, '20 ms'], [0.1, '100 ms'], [0.5, '500 ms'], [2, '2 s'], [8, '8 s']];
  // Which views a scope shows, and in what order, as last chosen.
  const VIEWS = [['wave', 'Waveform'], ['spec', 'Spectrum'], ['gram', 'Spectrogram']];
  const kept = () => { try { return JSON.parse(localStorage.getItem('tpt.scopeViews')) || {}; } catch { return {}; } };
  const keepViews = (more) => localStorage.setItem('tpt.scopeViews', JSON.stringify({ ...kept(), ...more }));
  // Follows a press until it is let go.
  function held(move) {
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  // A scope dragged by its title comes loose as a window of its own, to be put anywhere and sized by
  // its corner; a double click on the title puts it back under the patch.
  function movable(box, bar) {
    bar.title = 'Drag to move this scope anywhere; drag its corner to size it; double-click to dock it';
    bar.onpointerdown = (e) => {
      if (e.button || e.target.closest('button')) return;
      e.preventDefault();
      const rect = box.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top, began = [e.clientX, e.clientY];
      held((ev) => {
        if (!box.classList.contains('floating')) {
          if (Math.hypot(ev.clientX - began[0], ev.clientY - began[1]) < 4) return;
          box.classList.add('floating');
          Object.assign(box.style, { width: `${Math.min(rect.width, 560)}px`, height: `${rect.height}px` });
        }
        box.style.left = `${Math.max(0, Math.min(innerWidth - 80, ev.clientX - x))}px`;
        box.style.top = `${Math.max(0, Math.min(innerHeight - 30, ev.clientY - y))}px`;
      });
    };
    bar.ondblclick = (e) => {
      if (e.target.closest('button')) return;
      box.classList.remove('floating');
      box.removeAttribute('style');
    };
  }

  const el = (tag, props = {}, ...children) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
  };

  // One scope: what comes out of one output, with a window of its own.
  function scopeOf(open, cable, name, closed) {
    let span = 0.5, run = null, made = null, data = null;
    const from = cable.as ? [...cable.from, cable.as] : cable.from.slice();
    const marks = () => [...box.querySelectorAll('.spans button')].forEach((b, i) => { b.className = SPANS[i][0] === span ? 'on' : ''; });
    const spans = el('span', { className: 'spans' }, ...SPANS.map(([s, label]) => el('button', { textContent: label, onclick: () => { span = s; run = data = null; marks(); } })));
    const title = el('b', { textContent: name }), info = el('small');
    // The views: each with its own height, and dragged by its name to change their order.
    const shown = { wave: true, spec: false, gram: false, ...kept().shown }, canvases = {}, panes = {};
    const body = el('div', { className: 'views' });
    for (const key of [...new Set([...(kept().order || []), ...VIEWS.map((v) => v[0])])].filter((k) => VIEWS.some((v) => v[0] === k))) {
      const label = el('span', { className: 'viewName', textContent: VIEWS.find((v) => v[0] === key)[1], title: 'Drag onto another view to move this one there' });
      canvases[key] = el('canvas');
      const pane = (panes[key] = el('div', { className: 'view' }, canvases[key], label));
      pane.dataset.view = key;
      pane.hidden = !shown[key];
      if (kept()[key]) pane.style.height = `${kept()[key]}px`;
      pane.onpointerup = () => { if (pane.offsetHeight) keepViews({ [key]: pane.offsetHeight }); };
      label.onpointerdown = (e) => {
        e.preventDefault();
        held((ev) => {
          const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.view');
          if (!over || over === pane || over.parentNode !== body) return;
          const order = [...body.children];
          body.insertBefore(pane, order.indexOf(over) > order.indexOf(pane) ? over.nextSibling : over);
          keepViews({ order: [...body.children].map((v) => v.dataset.view) });
        });
      };
      body.append(pane);
    }
    const toggles = el('span', { className: 'viewToggles' }, ...VIEWS.map(([key, text]) => el('button', { textContent: text, className: shown[key] ? 'on' : '', title: `Show or hide the ${text.toLowerCase()}`, onclick: (e) => {
      shown[key] = !shown[key];
      panes[key].hidden = !shown[key];
      e.target.className = shown[key] ? 'on' : '';
      keepViews({ shown });
      if (data) draw();
    } })));
    const canvas = canvases.wave;
    const me = { open, from, pinned: false, into: cable.to, fed: !!cable.fb };
    const pin = el('button', { className: 'pin', textContent: 'Pin', title: 'Keep this scope; the next cable you click gets one of its own', onclick: () => {
      me.pinned = !me.pinned;
      pin.classList.toggle('on', me.pinned);
      pin.textContent = me.pinned ? 'Pinned' : 'Pin';
      if (!me.pinned) for (const other of scopes.filter((x) => x !== me && !x.pinned)) drop(other);
    } });
    const shut = el('button', { textContent: '✕', title: 'Close this scope', onclick: () => { drop(me); closed(from); } });
    const bar = el('div', { className: 'bar' }, title, toggles, spans, pin, shut);
    const box = el('div', { className: 'patchScope' }, bar, body, info);
    movable(box, bar);
    new ResizeObserver(() => { if (data) draw(); }).observe(body);
    marks();

  // The patch worked from a note's start (or from `begin` seconds into the song).
  function start(patch, sr, over, begin) {
    const track = open.kind === 'effect' ? open.heard() : open.track();
    const audio = open.kind === 'effect' ? track?.audio : null, at = Math.round(begin * sr);
    const r = { patch, over, rate: sr * over, done: 0, states: new Map(), pitch: 60, begin };
    const env = {
      sr: sr * over, over, bpm: grid().bpm || 120, seed: 1,
      pitch: () => r.pitch, gate: () => 1, velocity: () => 1,
      left: () => (audio ? audio[0][at + Math.floor(r.done / over)] || 0 : 0),
      right: () => (audio ? audio[audio.length - 1][at + Math.floor(r.done / over)] || 0 : 0),
      macro: (w) => (r.patch.macros || [])[w] || 0,
      time: () => begin + r.done / r.rate,
    };
    r.env = env;
    r.compile = () => { r.tick = Modular.compile(r.patch, env, r.states, cable.fb ? Modular.feedbackProbe(r.patch, from, cable.to) : from); };
    r.compile();
    r.ring = new Float32Array(Math.ceil(span * r.rate * 2) + 2);
    return r;
  }
  function advance(r, to) {
    const ring = r.ring;
    for (; r.done < to; r.done++) { r.tick(); ring[r.done % ring.length] = r.tick.probe(); }
  }

  // The samples to draw, and what they are of.
  function read() {
    const patch = open.patch(), sr = state.sr || 48000, playing = open.kind === 'effect' ? !!source : noteTime(open.track()) !== null;
    // (While it plays it is worked at 1x: a quarter of the work, for what is only a picture.)
    const over = playing || span > 0.5 ? 1 : patch.quality === 1 || patch.quality === 2 ? patch.quality : 4;
    let time = null, pitch = 60;
    if (open.kind === 'effect') time = source ? position() / sr : null;
    else {
      time = noteTime(open.track());
      if (time !== null) pitch = notePitch(open.track()) ?? 60;
    }
    const live = time !== null, length = Math.round(span * sr * over);
    const begin = open.kind === 'effect' ? (live ? Math.max(0, time - span) : (state.cursor || 0) / sr) : 0;
    const target = live ? Math.round((time - (open.kind === 'effect' ? run?.begin ?? begin : 0)) * sr * over) : length;
    // A new note, a new window or a jump starts it again; turning a knob carries on from where it is.
    const again = !run || run.live !== live || run.over !== over || run.pitch !== pitch || target < run.done - length / 4 || (live && open.kind === 'effect' && target - run.done > run.rate * 2);
    if (again) {
      run = start(patch, sr, over, begin);
      run.live = live;
      run.pitch = pitch;
    } else if (run.patch !== patch || made !== patch) {
      run.patch = patch;
      if (live) run.compile(); else { run = start(patch, sr, over, begin); run.live = false; }
    } else if (!live && data) return null; // nothing has moved
    made = patch;
    const goal = live ? Math.round((time - (open.kind === 'effect' ? run.begin : 0)) * run.rate) : length;
    // (Far behind, on a patch too heavy to keep up with, it jumps on: only a window of it is drawn.)
    if (live && goal - run.done > length * 2) run.done = goal - length;
    // (No more than a moment's work a frame: after a long gap it catches up over the next ones.)
    advance(run, Math.min(goal, run.done + Math.max(length, 250000)));
    const n = Math.min(length, run.done), ring = run.ring;
    let first = run.done - n;
    if (live && span <= 0.1) {
      // Held still on a rising edge, if there is one in the span before.
      let lo = Infinity, hi = -Infinity;
      for (let i = first; i < run.done; i++) { const v = ring[i % ring.length]; if (v < lo) lo = v; if (v > hi) hi = v; }
      const mid = (lo + hi) / 2;
      for (let i = first; i > Math.max(1, run.done - 2 * n); i--) {
        if (ring[(i - 1) % ring.length] < mid && ring[i % ring.length] >= mid) { first = i; break; }
      }
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = ring[(first + i) % ring.length];
    return { out, length, rate: run.rate, live, pitch };
  }

  // How loud each frequency is in `size` samples from `from`, in dB (a full-scale sine at 0).
  function levels(out, from, size) {
    const re = new Float64Array(size), im = new Float64Array(size), db = new Float32Array(size / 2);
    for (let i = 0; i < size; i++) re[i] = (out[from + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    DSP.fft(re, im);
    for (let k = 0; k < db.length; k++) db[k] = 20 * Math.log10((Math.hypot(re[k], im[k]) * 4) / size + 1e-9);
    return db;
  }
  // The loudest of the frequencies between two, from one set of levels.
  function between(db, binHz, lo, hi) {
    const a = lo / binHz, b = hi / binHz;
    if (b - a < 1) { const p = Math.min(db.length - 2, (a + b) / 2), k = p | 0; return db[k] + (db[k + 1] - db[k]) * (p - k); }
    let most = -200;
    for (let k = Math.round(a); k < b && k < db.length; k++) most = Math.max(most, db[k]);
    return most;
  }
  const power = (n, most) => 2 ** Math.floor(Math.log2(Math.max(64, Math.min(most, n))));

  // The surface of one view, ready to draw on, or null while it is hidden.
  function surface(c) {
    const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !h) return null;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    return { g, w, h };
  }
  function drawSpectrum() {
    const s = surface(canvases.spec);
    if (!s) return;
    const { g, w, h } = s, { out, rate } = data, size = power(out.length, 16384), db = levels(out, Math.max(0, out.length - size), size);
    const hz = (x) => 20 * 1000 ** (x / w), y = (v) => ((6 - Math.max(-96, Math.min(6, v))) / 102) * h;
    g.fillStyle = '#8b93a3';
    g.font = '10px sans-serif';
    for (const f of [100, 1000, 10000]) { const x = (Math.log(f / 20) / Math.log(1000)) * w; g.fillText(f < 1000 ? '100 Hz' : `${f / 1000} kHz`, x + 3, h - 3); g.fillRect(x, 0, 0.5, h); }
    g.beginPath();
    for (let x = 0; x <= w; x++) { const v = y(between(db, rate / size, hz(x), hz(x + 1))); if (x) g.lineTo(x, v); else g.moveTo(x, v); }
    g.strokeStyle = '#5ad1ff';
    g.lineWidth = 1.5;
    g.stroke();
    g.lineTo(w, h);
    g.lineTo(0, h);
    g.fillStyle = '#5ad1ff30';
    g.fill();
  }
  let painted = 0;
  function drawGram() {
    const s = surface(canvases.gram);
    if (!s) return;
    const { g, w } = s, c = canvases.gram, { out, rate } = data;
    const columns = Math.min(240, Math.round(w)), rows = 96, size = power(out.length / 4, 4096);
    const image = new ImageData(columns, rows);
    for (let x = 0; x < columns; x++) {
      const db = levels(out, Math.round((x / columns) * Math.max(0, out.length - size)), size);
      for (let row = 0; row < rows; row++) {
        const lo = 20 * 1000 ** ((rows - 1 - row) / rows), level = between(db, rate / size, lo, lo * 1000 ** (1 / rows));
        const colour = gramColours[Math.max(0, Math.min(255, Math.round(((level + 90) / 90) * 255)))];
        image.data.set([colour[0], colour[1], colour[2], 255], (row * columns + x) * 4);
      }
    }
    const small = document.createElement('canvas');
    small.width = columns;
    small.height = rows;
    small.getContext('2d').putImageData(image, 0, 0);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(small, 0, 0, c.width, c.height);
  }

  function draw() {
    if (!data) return;
    drawWave();
    drawSpectrum();
    // (The slowest of the three: a few times a second is enough.)
    if (performance.now() - painted > 90) { painted = performance.now(); drawGram(); }
    else if (!data.live) drawGram();
    const { out } = data;
    let lo = Infinity, hi = -Infinity;
    for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!out.length) lo = hi = 0;
    const from_ = open.kind === 'effect' ? (data.live ? 'the track as it plays' : 'the track from the playback marker') : data.live ? 'the note now sounding' : 'from the start of a C4 note';
    info.textContent = `${from_} · ${lo.toFixed(2)} to ${hi.toFixed(2)}`;
  }

  function drawWave() {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !h) return;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d'), { out, length } = data;
    g.scale(dpr, dpr);
    let lo = Infinity, hi = -Infinity;
    for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!out.length) lo = hi = 0;
    // -1..1 as a rule; a signal outside that (a pitch in semitones) gets a scale of its own.
    // (One that never goes below nothing, a frequency say, stands on the floor.)
    const top = Math.max(1, hi), bottom = lo >= 0 && hi > 1 ? 0 : Math.min(-1, lo), y = (v) => 4 + ((top - v) / (top - bottom)) * (h - 8);
    g.strokeStyle = '#2b3039';
    g.beginPath();
    for (let i = 0; i <= 10; i++) { g.moveTo((i / 10) * w, 0); g.lineTo((i / 10) * w, h); }
    g.moveTo(0, y(0)); g.lineTo(w, y(0));
    g.stroke();
    g.strokeStyle = g.fillStyle = '#5ad1ff';
    g.lineWidth = 1.5;
    g.beginPath();
    const per = length / w;
    if (per <= 2) {
      for (let i = 0; i < out.length; i++) { const x = (i / length) * w; if (i) g.lineTo(x, y(out[i])); else g.moveTo(x, y(out[i])); }
    } else {
      // More samples than pixels: each column shows how high and how low they went.
      let low = Infinity, high = -Infinity; // the column before, which each one reaches to
      for (let x = 0; x < w; x++) {
        let a = Infinity, b = -Infinity;
        for (let i = Math.floor(x * per), end = Math.min(out.length, Math.floor((x + 1) * per) + 1); i < end; i++) { if (out[i] < a) a = out[i]; if (out[i] > b) b = out[i]; }
        if (b >= a) { g.moveTo(x + 0.5, y(Math.max(b, low))); g.lineTo(x + 0.5, y(Math.min(a, high)) + 1); low = a; high = b; }
      }
    }
    g.stroke();
    g.fillStyle = '#8b93a3';
    g.font = '10px sans-serif';
    g.fillText(Number(top.toFixed(2)), 3, 11);
    g.fillText(Number(bottom.toFixed(2)), 3, h - 3);
  }

  me.box = box;
    let after = 0;
    me.tick = () => {
      const began = performance.now();
      if (began < after) return;
      try {
        const next = read();
        if (next) { data = next; draw(); }
      } catch (e) { console.error(e); info.textContent = 'This signal could not be worked out.'; }
      // A scope that is slow to work out is drawn less often, so the rest stays quick.
      const done = performance.now();
      after = done + (done - began) * 3;
    };
    me.named = (label) => { title.textContent = label; };
    return me;
  }

  let scopes = [], dock = null, frame = 0;
  // (A cable with feedback has a scope of its own: it shows the far side of the last time round.)
  const same = (scope, cable) => scope.from[0] === cable.from[0] && scope.from[1] === cable.from[1] && scope.from[2] === cable.as
    && scope.fed === !!cable.fb && (!scope.fed || (scope.into[0] === cable.to[0] && scope.into[1] === cable.to[1]));
  function drop(scope) {
    scope.box.remove();
    scopes = scopes.filter((x) => x !== scope);
    if (!scopes.length) { dock?.remove(); cancelAnimationFrame(frame); frame = 0; }
  }
  function loop() {
    if (!scopes.length || !dock.isConnected || dock.parentNode.hidden) { frame = 0; return; }
    for (const scope of scopes) scope.tick();
    frame = requestAnimationFrame(loop);
  }

  // Keeps the scopes to what the patch editor `panel` has now: the pinned ones, and one for the
  // selected `cable` (or none). `closed(from)` is told when a scope is shut by its own button.
  // `extra` is something to show in that cable's title bar.
  function sync(panel, open, cable, name, closed, extra) {
    const patch = open.patch();
    for (const scope of scopes.filter((x) => x.open !== open || !patch.modules.some((m) => m.id === x.from[0]))) drop(scope);
    const loose = scopes.find((x) => !x.pinned);
    const held = cable && scopes.find((x) => same(x, cable));
    if (loose && loose !== held) drop(loose);
    if (cable && !held) {
      if (!dock) dock = el('div', { id: 'patchScopes' });
      const scope = scopeOf(open, cable, name, closed);
      scopes.push(scope);
      dock.append(scope.box);
    }
    for (const scope of scopes) scope.box.querySelector('.choice')?.remove();
    if (cable && extra) scopes.find((x) => same(x, cable))?.box.querySelector('.bar b').after(extra);
    if (!scopes.length) return;
    if (dock.parentNode !== panel) panel.append(dock);
    if (!frame) frame = requestAnimationFrame(loop);
  }
  function clear() { for (const scope of scopes.slice()) drop(scope); }

  // Where each of `probes` ([module id, knob key]) is in the note (or song) now sounding, or null
  // while nothing sounds: the dots on the knobs that are being moved.
  let dial = null;
  // (`taps`: groups of places in `probes`; the sum of each group is kept, its latest samples being
  // there for the asking afterwards, to draw a spectrum from.)
  const HEARD = 4096;
  const heard = (g) => {
    const ring = dial?.rings?.[g];
    if (!ring) return null;
    const out = new Float32Array(HEARD), from = dial.done % HEARD;
    out.set(ring.subarray(from));
    out.set(ring.subarray(0, from), HEARD - from);
    return out;
  };
  function now(open, probes, taps = []) {
    const sr = state.sr || 48000, effect = open.kind === 'effect';
    const time = effect ? (source ? position() / sr : null) : noteTime(open.track());
    if (time === null || !probes.length) { dial = null; return null; }
    const patch = open.patch(), pitch = effect ? 60 : notePitch(open.track()) ?? 60, key = `${pitch} ${probes}`;
    const began = performance.now();
    if (dial && dial.open === open && dial.key === key && dial.patch === patch && began < dial.after) return dial.last;
    let goal = Math.round((time - (effect ? dial?.begin ?? time : 0)) * sr);
    if (!dial || dial.open !== open || dial.key !== key || goal < dial.done - sr / 20 || (effect && goal - dial.done > sr * 2)) {
      const d = (dial = { open, key, patch: null, done: 0, states: new Map(), begin: effect ? time : 0 });
      const audio = effect ? open.heard()?.audio : null, at = Math.round(d.begin * sr);
      d.env = {
        sr, over: 1, bpm: grid().bpm || 120, seed: 1,
        pitch: () => pitch, gate: () => 1, velocity: () => 1,
        left: () => (audio ? audio[0][at + d.done] || 0 : 0),
        right: () => (audio ? audio[audio.length - 1][at + d.done] || 0 : 0),
        macro: (w) => (d.patch.macros || [])[w] || 0,
        time: () => d.begin + d.done / sr,
      };
      goal = effect ? 0 : Math.round(time * sr);
    }
    if (dial.patch !== patch) { dial.patch = patch; dial.run = Modular.compile(patch, dial.env, dial.states, probes); }
    // (No more than a moment's work a frame: after a long gap it catches up over the next ones.)
    dial.rings = dial.rings || [];
    for (const end = Math.max(1, Math.min(goal, dial.done + 100000)); dial.done < end; dial.done++) {
      dial.run();
      for (let g = 0; g < taps.length; g++) {
        let v = 0;
        for (const i of taps[g]) v += dial.run.probe(i) || 0;
        (dial.rings[g] || (dial.rings[g] = new Float32Array(HEARD)))[dial.done % HEARD] = v;
      }
    }
    const ended = performance.now();
    dial.after = ended + (ended - began) * 3;
    return (dial.last = probes.map((_, i) => dial.run.probe(i)));
  }

  // With nothing sounding, what would come into those taps: the patch run a moment on a middle C
  // (an effect's, on its track from `at` seconds), for a spectrum to show before anything is played.
  function still(open, probes, taps, at = 0) {
    const sr = state.sr || 48000, audio = open.kind === 'effect' ? open.heard()?.audio : null, from = Math.round(at * sr), patch = open.patch();
    let done = 0;
    const env = {
      sr, over: 1, bpm: grid().bpm || 120, seed: 1,
      pitch: () => 60, gate: () => 1, velocity: () => 1,
      left: () => (audio ? audio[0][from + done] || 0 : 0),
      right: () => (audio ? audio[audio.length - 1][from + done] || 0 : 0),
      macro: (w) => (patch.macros || [])[w] || 0,
      time: () => at + done / sr,
    };
    const run = Modular.compile(patch, env, new Map(), probes), rings = taps.map(() => new Float32Array(HEARD));
    for (; done < 2 * HEARD; done++) {
      run();
      for (let g = 0; g < taps.length; g++) {
        let v = 0;
        for (const i of taps[g]) v += run.probe(i) || 0;
        rings[g][done % HEARD] = v;
      }
    }
    return rings;
  }
  return { sync, clear, now, heard, still };
})();
