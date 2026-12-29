// A live picture on each effect in a track's chain: what goes into it (grey) and what comes out
// (blue), as a spectrum above and a waveform below, for the second around the playback bar.
'use strict';

const fxViews = new Map(); // canvas -> { track, fx, key, result, busy }
const fxPieces = new Map(); // one piece through one list of effects, shared by the pictures that need it

// Effects that are off change nothing, so are left out: two pictures then ask for the same work once.
function fxPiece(input, list, from, lead, length) {
  const on = list.filter((f) => f.on);
  const piece = () => input.map((ch) => ch.slice(from - lead, from + length));
  if (!on.length) return Promise.resolve(piece());
  const key = JSON.stringify([on, from, length, input[0].length, state.onsets.length]);
  let kept = fxPieces.get(key);
  if (!kept || kept.input !== input) {
    const onsets = state.onsets.map((o) => o - (from - lead));
    kept = { input, value: previewEngine('chain', { track: piece(), sr: state.sr, fx: on, onsets }) };
    kept.value.catch(() => fxPieces.delete(key));
    fxPieces.set(key, kept);
    if (fxPieces.size > 24) fxPieces.delete(fxPieces.keys().next().value);
  }
  return kept.value;
}

// The band split's crossover lines: drag one along the spectrum to move it. Solo buttons choose
// which band is let through (the Output setting); "All" lets the whole sound through.
const bandEdges = (p) => (p.bands >= 3 ? [p.hz, Math.max(p.hz2, p.hz * 1.05)] : [p.hz]);
function bandSplitHandles(canvas, track, fx) {
  const freqAt = (e) => { const box = canvas.getBoundingClientRect(); return 20 * 1000 ** Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)); };
  const xOf = (f) => (Math.log(Math.max(20, Math.min(20000, f)) / 20) / Math.log(1000)) * canvas.clientWidth;
  canvas.title = 'Drag a line to move a crossover. Grey: what goes in. Blue: what is let through.';
  canvas.style.cursor = 'ew-resize';
  canvas.onpointerdown = (down) => {
    const edges = bandEdges(fx.params), box = canvas.getBoundingClientRect();
    const nearest = edges.map((f, i) => [Math.abs(xOf(f) - (down.clientX - box.left)), i]).sort((a, b) => a[0] - b[0])[0];
    const which = nearest && nearest[0] < 24 ? nearest[1] : nearest ? nearest[1] : 0;
    canvas.setPointerCapture(down.pointerId);
    const move = (e) => {
      const f = Math.round(freqAt(e)), p = fx.params;
      if (which === 0) p.hz = p.bands >= 3 ? Math.min(f, p.hz2 / 1.05) : f;
      else p.hz2 = Math.max(f, p.hz * 1.05);
      audioChanged();
      drawFxViews();
    };
    move(down);
    canvas.onpointermove = move;
    canvas.onpointerup = canvas.onpointercancel = () => { canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null; showChain(); };
  };
}
const BAND_COLOURS = ['#ff7a59', '#ffd23c', '#4cc2ff'];
function bandSolo(fx) {
  const names = fx.params.bands >= 3 ? ['Low', 'Mid', 'High'] : ['Low', 'High'], all = names.length;
  const buttons = [...names.map((n, i) => [n, i]), ['All', all]].map(([text, value]) => {
    const b = document.createElement('button');
    b.textContent = value === all ? 'All' : `Solo ${text}`;
    b.className = `bandSolo${(fx.params.band >= all ? all : fx.params.band) === value ? ' on' : ''}`;
    b.style.borderBottom = `3px solid ${value === all ? '#98a0ab' : BAND_COLOURS[fx.params.bands >= 3 ? value : value * 2]}`;
    b.title = value === all ? 'Let the whole sound through' : `Hear only the ${text.toLowerCase()} band`;
    b.onclick = () => { fx.params.band = value; chainChanged(); };
    return b;
  });
  const bar = document.createElement('div');
  bar.className = 'bandSoloBar';
  bar.append(...buttons);
  return bar;
}

function makeFxView(track, fx) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fxView';
  canvas.title = 'Grey: what goes into this effect. Blue: what comes out.';
  fxViews.set(canvas, { track, fx });
  if (fx.type === 'bandsplit') bandSplitHandles(canvas, track, fx);
  drawFxViews();
  return canvas;
}

// The piece of the track around the playback bar, before and after this effect, worked out in the
// background with everything ahead of it in the chain applied first.
function fxWindow(view) {
  const { track, fx } = view, input = track.processed, index = track.fx.indexOf(fx);
  if (!input || index < 0) return view.result;
  const sr = state.sr, length = sr, step = Math.round(0.1 * sr);
  const now = source ? position() : position() || state.onsets[0] || 0;
  const from = Math.max(0, Math.floor(now / step) * step - length / 2);
  // What comes before it: the effects ahead of it in line, or whatever is wired into it.
  const tap = (to) => [{ type: 'map', on: true, params: { nodes: track.fx, wires: [...track.wires.filter((w) => w.to !== 'out'), ...to] } }];
  const before = track.wires ? tap(track.wires.filter((w) => w.to === fx.id).map((w) => ({ ...w, to: 'out' }))) : track.fx.slice(0, index);
  const after = track.wires ? tap([{ from: fx.id, to: 'out', level: 0 }]) : [...before, fx];
  const key = JSON.stringify([before, fx, from, input[0].length, state.onsets.length]);
  if (view.key !== key && !view.busy && !patching) { // the change being heard comes first
    view.busy = true;
    const lead = Math.min(from, Math.round(0.25 * sr)); // for filters and envelopes to settle
    const run = (list) => fxPiece(input, list, from, lead, length);
    Promise.all([run(before), run(after)])
      .then(([into, out]) => {
        view.result = { from, into: into.map((ch) => ch.subarray(lead)), out: out.map((ch) => ch.subarray(lead)) };
        // The frequency shifter's new tones on their own, to draw apart from the rest.
        if (fx.type === 'fshift' && fx.on && DSP.shiftOf(fx.params)) view.result.moved = DSP.freqShift(into, sr, fx.params, true).map((ch) => ch.subarray(lead));
        view.key = key;
      })
      .catch((e) => console.error(e))
      .finally(() => { view.busy = false; drawFxViews(); });
  }
  return view.result;
}

// A Ducker changes other tracks, not this one: show how far down it turns them.
function duckEnvelope(track, fx, from, length) {
  const flat = [new Float32Array(length).fill(1)];
  const p = fx.params;
  const regions = DSP.duckRegions(track.processed, state.sr, p);
  return DSP.duckBlock(flat, from, [{ regions, amountDb: p.amountDb, fadeInMs: p.fadeInMs, fadeOutMs: p.fadeOutMs, band: null }], state.sr)[0];
}

const peakDb = (chs) => {
  let most = 0;
  for (const ch of chs) for (let i = 0; i < ch.length; i += 2) if (Math.abs(ch[i]) > most) most = Math.abs(ch[i]);
  return most > 1e-5 ? `${(20 * Math.log10(most)).toFixed(1)}` : 'silent';
};

const drawFxViews = () => Frame.ask(fxViewsNow);
function fxViewsNow() {
  for (const [canvas, view] of fxViews) {
    if (!canvas.isConnected) { fxViews.delete(canvas); continue; }
    Frame.ask(view.draw || (view.draw = () => fxViewNow(canvas, view)));
  }
}
function fxViewNow(canvas, view) {
  if (!canvas.isConnected || !canvas.clientWidth || !Frame.visible(canvas, drawFxViews)) return;
  const duck = view.fx.type === 'duck';
  const seen = duck ? null : fxWindow(view);
  const { g, w, h, ratio } = fit(canvas);
  g.font = `${10 * ratio}px system-ui`;
  const length = state.sr, tall = duck ? h : h * 0.4, middle = h - tall / 2;
  const trace = (data, colour) => {
    g.fillStyle = colour;
    for (let x = 0; x < w; x++) {
      let lo = 0, hi = 0;
      for (let i = Math.floor((x / w) * data.length), end = Math.floor(((x + 1) / w) * data.length); i < end; i += 4) {
        if (data[i] < lo) lo = data[i]; else if (data[i] > hi) hi = data[i];
      }
      g.fillRect(x, middle - Math.min(1, hi) * (tall / 2), 1, Math.max(1, (Math.min(1, hi) - Math.max(-1, lo)) * (tall / 2)));
    }
  };
  const bar = (from) => {
    g.fillStyle = '#fff';
    g.fillRect(((position() - from) / length) * w, 0, ratio, h);
  };

  if (duck) {
    const input = view.track.processed;
    if (!input) return;
    const step = Math.round(0.1 * state.sr);
    const from = Math.max(0, Math.floor((source ? position() : position() || state.onsets[0] || 0) / step) * step - length / 2);
    trace(input[0].subarray(from, from + length), 'rgba(152, 160, 171, .5)');
    const gain = duckEnvelope(view.track, view.fx, from, length);
    g.strokeStyle = view.fx.on ? '#ffcd28' : '#6b7380';
    g.lineWidth = 2 * ratio;
    g.beginPath();
    for (let x = 0; x < w; x++) {
      const y = 4 * ratio + (1 - gain[Math.floor((x / w) * length)]) * (h - 8 * ratio);
      if (x) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
    g.fillStyle = '#ffcd28';
    g.fillText(`Yellow: how far the ticked tracks are turned down (${view.fx.params.amountDb} dB)`, 4, h - 4);
    bar(from);
    return;
  }

  if (!seen) return;
  const spec = h - tall, yOf = (db) => Math.min(spec, ((6 - db) / 90) * spec);
  g.fillStyle = '#30353e';
  for (const f of [100, 1000, 10000]) g.fillRect((Math.log(f / 20) / Math.log(1000)) * w, 0, 1, spec);
  g.fillRect(0, spec, w, 1);
  const xOf = (f) => (Math.log(Math.max(20, Math.min(20000, f)) / 20) / Math.log(1000)) * w;
  const hz = (f) => (f >= 1000 ? `${Number((f / 1000).toFixed(2))}k` : `${Math.round(f)}`);
  const range = view.fx.type === 'fshift' ? [view.fx.params.lowHz, view.fx.params.highHz].sort((a, b) => a - b) : null;
  if (range) { // what is taken: From to To
    const [a, b] = range.map(xOf);
    g.fillStyle = 'rgba(255, 255, 255, .1)';
    g.fillRect(a, 0, b - a, spec);
    g.fillStyle = '#e8eaee';
    g.fillRect(a, 0, ratio, spec);
    g.fillRect(b - ratio, 0, ratio, spec);
    g.fillText(hz(range[0]), Math.min(a + 3 * ratio, w - 30 * ratio), spec - 4 * ratio);
    g.textAlign = 'right';
    g.fillText(hz(range[1]), Math.max(b - 3 * ratio, 60 * ratio), spec - 4 * ratio);
    g.textAlign = 'left';
  }
  const at = Math.max(0, Math.min(length - 1, (source ? position() : position() || state.onsets[0] || 0) - seen.from));
  for (const [data, fill, line] of [[seen.into, 'rgba(152, 160, 171, .28)', null], [seen.out, null, '#4cc2ff']]) {
    const levels = columnsOf(Frame.analyse(data, state.sr, at, 4096), w);
    g.beginPath();
    if (fill) g.moveTo(0, spec);
    levels.forEach((db, x) => (x || fill ? g.lineTo(x, yOf(db)) : g.moveTo(x, yOf(db))));
    if (fill) { g.lineTo(w, spec); g.fillStyle = fill; g.fill(); }
    else { g.strokeStyle = line; g.lineWidth = 1.5 * ratio; g.stroke(); }
  }
  trace(seen.into[0], 'rgba(152, 160, 171, .55)');
  trace(seen.out[0], 'rgba(76, 194, 255, .75)');
  const moved = view.fx.on && seen.moved;
  if (moved) {
    const levels = columnsOf(Frame.analyse(moved, state.sr, at, 4096), w);
    g.strokeStyle = '#ffcd28';
    g.lineWidth = 1.5 * ratio;
    g.beginPath();
    levels.forEach((db, x) => (x ? g.lineTo(x, yOf(db)) : g.moveTo(x, yOf(db))));
    g.stroke();
    trace(moved[0], 'rgba(255, 205, 40, .8)');
  }
  if (range) { // where it lands
    const by = DSP.shiftOf(view.fx.params), to = range.map((f) => f + by);
    g.fillStyle = '#ffcd28';
    if (by) g.fillRect(xOf(to[0]), spec - 2 * ratio, Math.max(ratio, xOf(to[1]) - xOf(to[0])), 2 * ratio);
  }
  if (view.fx.type === 'bandsplit') {
    const p = view.fx.params, edges = [20, ...bandEdges(p), 20000], count = edges.length - 1, solo = p.band >= count ? -1 : p.band;
    for (let i = 0; i < count; i++) {
      const a = xOf(edges[i]), b = xOf(edges[i + 1]), colour = BAND_COLOURS[count === 3 ? i : i * 2];
      g.globalAlpha = solo === i ? 0.28 : 0.1;
      g.fillStyle = colour;
      g.fillRect(a, 0, b - a, spec);
      g.globalAlpha = 1;
      g.fillStyle = colour;
      g.fillText(['Low', 'Mid', 'High'][count === 3 ? i : i * 2], a + 4 * ratio, 22 * ratio);
    }
    for (const f of edges.slice(1, -1)) {
      g.fillStyle = '#fff';
      g.fillRect(xOf(f) - ratio, 0, 2 * ratio, spec);
      g.textAlign = 'right';
      g.fillText(`${hz(f)} Hz`, xOf(f) - 4 * ratio, spec - 4 * ratio);
      g.textAlign = 'left';
    }
  }
  g.fillStyle = '#c8cdd6';
  g.fillText(`peak ${peakDb(seen.into)} → ${peakDb(seen.out)} dB${view.fx.on ? '' : ' (off)'}`, 4, 11 * ratio);
  bar(seen.from);
}

new ResizeObserver(() => drawFxViews()).observe($('dock'));
