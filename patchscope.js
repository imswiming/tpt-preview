// The scope under the patch: what comes out of the cable that is selected. The patch is worked here
// by itself, as the player works it: from the start of a note of C4 while nothing plays, and along
// with the note (or the song, for an effect) while it does.
'use strict';

const PatchScope = (() => {
  const SPANS = [[0.005, '5 ms'], [0.02, '20 ms'], [0.1, '100 ms'], [0.5, '500 ms'], [2, '2 s'], [8, '8 s']];
  const el = (tag, props = {}, ...children) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
  };

  // One scope: what comes out of one output, with a window of its own.
  function scopeOf(open, cable, name, closed) {
    let span = 0.02, run = null, made = null, data = null;
    const from = cable.as ? [...cable.from, cable.as] : cable.from.slice();
    const marks = () => [...box.querySelectorAll('.spans button')].forEach((b, i) => { b.className = SPANS[i][0] === span ? 'on' : ''; });
    const spans = el('span', { className: 'spans' }, ...SPANS.map(([s, label]) => el('button', { textContent: label, onclick: () => { span = s; run = data = null; marks(); } })));
    const title = el('b', { textContent: name }), info = el('small'), canvas = el('canvas');
    const me = { open, from, pinned: false };
    const pin = el('button', { className: 'pin', textContent: 'Pin', title: 'Keep this scope; the next cable you click gets one of its own', onclick: () => {
      me.pinned = !me.pinned;
      pin.classList.toggle('on', me.pinned);
      pin.textContent = me.pinned ? 'Pinned' : 'Pin';
      if (!me.pinned) for (const other of scopes.filter((x) => x !== me && !x.pinned)) drop(other);
    } });
    const shut = el('button', { textContent: '✕', title: 'Close this scope', onclick: () => { drop(me); closed(from); } });
    const box = el('div', { className: 'patchScope' }, el('div', { className: 'bar' }, title, spans, pin, shut), canvas, info);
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
    r.compile = () => { r.tick = Modular.compile(r.patch, env, r.states, from); };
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
    const patch = open.patch(), sr = state.sr || 48000, over = span > 0.5 ? 1 : patch.quality === 1 || patch.quality === 2 ? patch.quality : 4;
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

  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !data) return;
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
      for (let x = 0; x < w; x++) {
        let a = Infinity, b = -Infinity;
        for (let i = Math.floor(x * per), end = Math.min(out.length, Math.floor((x + 1) * per) + 1); i < end; i++) { if (out[i] < a) a = out[i]; if (out[i] > b) b = out[i]; }
        if (b >= a) { g.moveTo(x + 0.5, y(b)); g.lineTo(x + 0.5, y(a) + 1); }
      }
    }
    g.stroke();
    g.fillStyle = '#8b93a3';
    g.font = '10px sans-serif';
    g.fillText(Number(top.toFixed(2)), 3, 11);
    g.fillText(Number(bottom.toFixed(2)), 3, h - 3);
    const from_ = open.kind === 'effect' ? (data.live ? 'the track as it plays' : 'the track from the playback marker') : data.live ? 'the note now sounding' : 'from the start of a C4 note';
    info.textContent = `${from_} · ${lo.toFixed(2)} to ${hi.toFixed(2)}`;
  }

  me.box = box;
    me.tick = () => {
      try {
        const next = read();
        if (next) { data = next; draw(); }
      } catch (e) { console.error(e); info.textContent = 'This signal could not be worked out.'; }
    };
    me.named = (label) => { title.textContent = label; };
    return me;
  }

  let scopes = [], dock = null, frame = 0;
  const same = (scope, cable) => scope.from[0] === cable.from[0] && scope.from[1] === cable.from[1] && scope.from[2] === cable.as;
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
  function now(open, probes) {
    const sr = state.sr || 48000, effect = open.kind === 'effect';
    const time = effect ? (source ? position() / sr : null) : noteTime(open.track());
    if (time === null || !probes.length) { dial = null; return null; }
    const patch = open.patch(), pitch = effect ? 60 : notePitch(open.track()) ?? 60, key = `${pitch} ${probes}`;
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
    for (const end = Math.max(1, Math.min(goal, dial.done + 100000)); dial.done < end; dial.done++) dial.run();
    return probes.map((_, i) => dial.run.probe(i));
  }

  return { sync, clear, now };
})();
