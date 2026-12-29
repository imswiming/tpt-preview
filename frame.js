// One frame scheduler for the pictures, and what they share: each asks to be drawn and is drawn once
// on the next frame, however many things asked. Also the waveform peaks, and results that several
// pictures would otherwise work out again.
'use strict';

// Lets the browser do what is waiting (input, painting) before carrying on. (setTimeout waits at
// least 4 ms once nested, which adds up over many pieces.)
const nextTask = (() => {
  const waiting = [], channel = new MessageChannel();
  channel.port1.onmessage = () => waiting.shift()();
  return () => new Promise((resolve) => { waiting.push(resolve); channel.port2.postMessage(0); });
})();

const Frame = (() => {
  const dirty = new Set();
  let queued = 0, flushing = false, carrying = false, frame = -1;
  // Drawing that would hold the page longer than this (ms) is carried on in a task of its own, so
  // that the mouse and the keys are answered in between. The task of a new frame has less: the
  // browser lays out and paints the page at the end of it.
  const FIRST = 2, LATER = 4;
  const drawn = new Set(); // what has been drawn in this frame
  const schedule = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; flush(); }); };

  // Draw what is waiting, in the order asked. Anything asked for by a drawing is drawn in the same
  // frame, unless it has been drawn in it already: then it waits for the next. What is not reached
  // keeps its place in the line.
  function flush(budget = FIRST) {
    if (flushing) return;
    flushing = true;
    if (document.timeline.currentTime !== frame) { frame = document.timeline.currentTime; drawn.clear(); }
    const until = performance.now() + budget;
    let over = false;
    for (const draw of dirty) {
      if (drawn.has(draw)) continue;
      drawn.add(draw);
      dirty.delete(draw);
      try { draw(); } catch (e) { console.error(e); }
      if (performance.now() >= until) { over = true; break; }
    }
    flushing = false;
    if (over) {
      if (!carrying) { carrying = true; nextTask().then(() => { carrying = false; flush(LATER); }); }
    } else if (dirty.size) schedule();
    else if (queued) { cancelAnimationFrame(queued); queued = 0; }
  }
  const ask = (draw) => { dirty.add(draw); if (!flushing) schedule(); };
  const done = (draw) => dirty.delete(draw); // it is being drawn now

  // Whether any of a canvas is in (or near) the window. One that wasn't is drawn by `again` when it
  // comes into view.
  const watched = new WeakMap(); // canvas -> { again, seen }
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const kept = watched.get(entry.target);
      if (entry.isIntersecting && kept.seen === false) kept.again();
      kept.seen = entry.isIntersecting;
    }
  });
  function visible(canvas, again) {
    if (!watched.has(canvas)) { watched.set(canvas, { again, seen: null }); watcher.observe(canvas); }
    const box = canvas.getBoundingClientRect();
    return box.bottom > -100 && box.top < window.innerHeight + 100;
  }

  // A result that depends only on some audio (never changed in place once made) and `key`.
  const memos = new WeakMap(); // first channel -> key -> [second channel, result]
  function memo(track, key, work) {
    let kept = memos.get(track[0]);
    if (!kept) memos.set(track[0], (kept = new Map()));
    const found = kept.get(key);
    if (found && found[0] === track[1]) return found[1];
    const result = work();
    if (kept.size >= 8) kept.delete(kept.keys().next().value);
    kept.set(key, [track[1], result]);
    return result;
  }
  const analyse = (track, sr, at, size) =>
    memo(track, `${sr} ${Math.round(at)} ${size}`, () => DSP.analyse(track, sr, at, size));
  const bandNow = (name, track, sr, band, at) =>
    memo(track, `${name} ${sr} ${Math.round(at)} ${JSON.stringify(band)}`, () => DSP[name](track, sr, band, at));

  // What an equalizer band does at each whole pixel of a graph `w` wide, kept while it is unchanged,
  // so that dragging one band doesn't work the others out again.
  const lines = new Map();
  function line(key, w, at) {
    let values = lines.get(key);
    if (!values) {
      values = new Float64Array(w + 1);
      for (let x = 0; x <= w; x++) values[x] = at(20 * 1000 ** (x / w));
      if (lines.size >= 200) lines.delete(lines.keys().next().value);
      lines.set(key, values);
    }
    return values;
  }
  const response = (band, sr, w) =>
    line(`r ${sr} ${w} ${JSON.stringify(band)}`, w, (f) => DSP.eqResponse([band], sr, f));
  const shape = (band, sr, w) =>
    line(`s ${sr} ${w} ${band.type} ${band.freq} ${band.q} ${band.slope} ${band.spectral} ${band.add}`, w, (f) => DSP.bandShape(band, sr, f));
  const responses = (bands, sr, w) => {
    const each = bands.map((band) => response(band, sr, w));
    return (x) => each.reduce((sum, values) => sum + values[x], 0);
  };

  return { ask, done, flush, visible, analyse, bandNow, response, responses, shape };
})();

// The lowest and highest sample of data[from..to): the same answer as reading them all. Each long
// recording is summed up into blocks, a little at a time after it is first drawn (so the first
// picture of it costs no more than reading it), and zooming then never reads it all again.
const Peaks = (() => {
  const SIZES = [32, 256, 2048, 16384];
  const kept = new WeakMap(); // recording -> [lows, highs] for each block size; null while being made
  const waiting = []; // recordings still to be summed up
  let making = null;

  // Sums up `making` until `until` (in performance.now() time); true when it is finished.
  function carryOn(making, until) {
    const { data, levels } = making;
    while (making.level < SIZES.length) {
      const l = making.level;
      const per = l ? SIZES[l] / SIZES[l - 1] : SIZES[0];
      const [fromLows, fromHighs] = l ? levels[l - 1] : [data, data];
      const count = Math.floor(fromLows.length / per);
      if (!levels[l]) levels[l] = [new Float32Array(count), new Float32Array(count)];
      const [lows, highs] = levels[l];
      for (let b = making.block; b < count;) {
        for (const stop = Math.min(count, b + 4096); b < stop; b++) {
          let lo = Infinity, hi = -Infinity;
          for (let i = b * per, end = i + per; i < end; i++) {
            const low = fromLows[i], high = l ? fromHighs[i] : low;
            if (low < lo) lo = low;
            if (high > hi) hi = high;
          }
          lows[b] = lo;
          highs[b] = hi;
        }
        making.block = b;
        if (b < count && performance.now() > until) return false;
      }
      making.level++;
      making.block = 0;
    }
    kept.set(data, levels);
    return true;
  }

  function work() {
    const until = performance.now() + 4;
    do {
      if (!making) making = { data: waiting.pop(), levels: [], level: 0, block: 0 }; // the newest first
      if (!carryOn(making, until)) break;
      making = null;
    } while (waiting.length && performance.now() < until);
    if (making || waiting.length) setTimeout(work, 0);
  }

  // Sums up these recordings now, a piece at a time: for new audio, before it is put on show.
  async function prepare(list) {
    for (const data of list) {
      if (data.length <= 1 << 18 || kept.get(data)) continue;
      const job = { data, levels: [], level: 0, block: 0 };
      while (!carryOn(job, performance.now() + 3)) await nextTask();
      await nextTask();
    }
  }

  // `next` is `data` with samples from..to changed: only those blocks are summed up again.
  function patched(data, next, from, to) {
    const was = kept.get(data);
    if (!was) return;
    const levels = was.map(([lows, highs]) => [lows.slice(), highs.slice()]);
    let below = [next, next], a = from, b = to;
    levels.forEach(([lows, highs], l) => {
      const per = l ? SIZES[l] / SIZES[l - 1] : SIZES[0];
      a = Math.floor(a / per);
      b = Math.min(lows.length, Math.ceil(b / per));
      for (let n = a; n < b; n++) {
        let lo = Infinity, hi = -Infinity;
        for (let i = n * per, end = i + per; i < end; i++) {
          if (below[0][i] < lo) lo = below[0][i];
          if (below[1][i] > hi) hi = below[1][i];
        }
        lows[n] = lo;
        highs[n] = hi;
      }
      below = levels[l];
    });
    kept.set(next, levels);
  }

  function sumUp(data) {
    kept.set(data, null);
    waiting.push(data);
    if (waiting.length > 64) kept.delete(waiting.shift()); // long replaced; asked for again if not
    if (!making && waiting.length === 1) setTimeout(work, 30);
  }

  // Reading every sample: kept apart so that it stays as quick as it can be.
  function read(data, from, to) {
    let lo = Infinity, hi = -Infinity;
    for (let i = from; i < to; i++) {
      const v = data[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [lo, hi];
  }

  // [lowest, highest] with 0 <= from and to <= data.length.
  function range(data, from, to) {
    if (to - from < 2 * SIZES[0]) return read(data, from, to);
    const levels = kept.get(data);
    if (levels === undefined && data.length > 1 << 18) sumUp(data);
    if (!levels) return read(data, from, to);
    let lo = Infinity, hi = -Infinity;
    let lows = data, highs = data;
    const scan = (a, b) => {
      for (let i = a; i < b; i++) {
        if (lows[i] < lo) lo = lows[i];
        if (highs[i] > hi) hi = highs[i];
      }
    };
    // Up through the block sizes, reading only the ragged ends at each.
    for (let l = 0; l < SIZES.length; l++) {
      const per = l ? SIZES[l] / SIZES[l - 1] : SIZES[0], first = Math.ceil(from / per), last = Math.floor(to / per);
      if (first >= last) break;
      scan(from, first * per);
      scan(last * per, to);
      [lows, highs] = levels[l];
      from = first;
      to = last;
    }
    scan(from, to);
    return [lo, hi];
  }

  return { range, prepare, patched, ready: (data) => !!kept.get(data) };
})();
