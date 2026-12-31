// Recordings of unchanged tracks. A track's output (after its effects, before its fader) is kept as
// it plays, and played back with the effects switched off for as long as nothing on the track has
// changed. This file is the part that needs no page: the "deck" that stands where a track's chain
// would, in the audio thread or a worker, how long a chain rings on, and what a change makes out of
// date. The page's side (keeping, storing, showing) is replay.js.
//
// The rule throughout: a sample is only recorded when the chain that made it had heard everything
// that can still be ringing in it, with the settings it has now. When in doubt it is not recorded,
// or the recording is thrown away.
(function tapeModule(root) {
  'use strict';

  const CHUNK = 16384; // samples in a piece of a recording
  const XFADE = 512; // samples over which a recording and the live chain are swapped
  // Seconds the chain runs beside the recording before it is needed. All it takes to settle, so
  // that what follows the recording can be recorded too; for a chain that rings longer than the
  // most, only a few seconds, to sound right.
  const MOST_WARM = 20, SOME_WARM = 3;
  const warmUp = (settled, sr) => (settled <= MOST_WARM * sr ? settled : SOME_WARM * sr);

  // ------------------------------------------------------------- lists of [from, to)
  function addSpan(list, a, b) {
    const out = [];
    for (const [x, y] of list) {
      if (y < a || x > b) out.push([x, y]);
      else { a = Math.min(a, x); b = Math.max(b, y); }
    }
    out.push([a, b]);
    return out.sort((p, q) => p[0] - q[0]);
  }
  function cutSpan(list, a, b) {
    const out = [];
    for (const [x, y] of list) {
      if (x < a) out.push([x, Math.min(y, a)]);
      if (y > b) out.push([Math.max(x, b), y]);
    }
    return out;
  }
  // How far the list runs on without a gap from `at`: `at` itself when it isn't covered.
  function spanEnd(list, at) {
    for (let i = 0; i < list.length; i++) if (list[i][0] <= at && at < list[i][1]) return list[i][1];
    return at;
  }

  // Where a loop's join still rings, the sound going round is not the sound played straight through:
  // that stretch is recorded apart, for that loop.
  const wrapName = (loop) => `w${loop[0]}_${loop[1]}`;
  const zoneEnd = (loop, settle) => loop[0] + Math.min(settle, loop[1] - loop[0]);
  const layerAt = (q, loop, settle) => (loop && q >= loop[0] && q < zoneEnd(loop, settle) ? wrapName(loop) : 'm');

  // ------------------------------------------------------------- how long a chain rings
  const DB = 80; // a tail this far down counts as gone
  const passes = (gain) => (gain <= 0.0001 ? 1 : DB / (-20 * Math.log10(Math.min(0.9999, gain))) + 1);

  // The largest a setting gets, with its curves and modulation.
  function most(s, key, fallback) {
    let v = s[key] === undefined ? fallback : s[key];
    for (const a of s.curves || []) if (a.key === key) v = Math.max(v, a.max);
    for (const m of s.mods || []) if (m.key === key) v = Math.max(v, m.min, m.max);
    return v;
  }
  const longestRelease = (bands) => bands.reduce((n, b) => Math.max(n, ((b.attack || 10) + (b.release || 100)) / 1000), 0);
  const ringing = (bands) => bands.reduce((n, b) => n + (9.2 * Math.max(0.71, b.q || 0.71)) / (Math.PI * Math.max(10, b.freq || 1000)), 0);
  const noisy = (bands) => bands.some((b) => b.mode === 'noise');

  // Seconds each kind of stage goes on after what it was given stops (or, after a change, goes on
  // sounding of how it was). A kind not listed is never taken to have finished.
  const TAIL = {
    gain: () => 0.05,
    clipper: () => 0.05,
    compressor: (s) => 0.2 + (9.2 * most(s, 'releaseMs', 150)) / 1000,
    sections: (s) => 0.1 + ringing(s.bands),
    dyneq: (s) => 0.2 + ringing(s.bands) + 9.2 * longestRelease(s.bands),
    linear: () => 0.5,
    hiteq: (s) => 0.5 + 9.2 * longestRelease(s.bands),
    bands: () => 1.5,
    transient: (s) => 0.5 + (s.hitMs || 80) / 1000 + (s.layerMs || 180) / 100,
    shifter: () => 0.5,
    harmonics: () => 0.5,
    add: (s) => 1 + (s.band.tail || 120) / 100,
    limit: () => 0.5,
    max: () => 3,
    widen: () => 1.5,
    fshift: () => 1,
    spectral: () => 3,
    // The noise filter learns the noise from everything it has heard.
    spectralEq: (s) => (noisy(s.bands) ? Infinity : 1 + 9.2 * longestRelease(s.bands)),
    distort: () => 3,
    trash: () => 2,
    sublevel: (s) => 0.5 + (10 * most(s, 'speedMs', 100)) / 1000,
    flanger: (s) => 0.5 + (passes(Math.abs(most(s, 'feedback', 0.6))) * 2 * Math.max(43, most(s, 'delayMs', 2.5))) / 1000
      + (10 * most(s, 'envReleaseMs', 200)) / 1000,
    blockfx: (s) => 0.1 + 131072 / 44100 + (s.sync === 'ms' ? (s.delay || 0) / 1000 : ((s.delay || 0) * 60) / (s.bpm || 120)),
    // The slow part of its release, and the level it follows when the threshold moves by itself.
    vise: (s) => {
      const style = (root.Vise || require('./vise.js')).styleOf(s);
      return 0.5 + (s.autoThreshold ? 9.2 : 0) + (s.holdMs || 0) / 1000
        + (9.2 * most(s, 'releaseMs', 150) * style.release * (s.autoRelease ? 2 * style.slowness : style.slowness)) / 1000;
    },
    ridgeline: (s) => 0.5 + (18.4 * most(s, 'release', 300)) / 1000,
    delayfx: (s) => 0.2 + (passes(most(s, 'feedback', 0.4)) * most(s, 'timeMs', 375)) / 1000,
    // Its longest comb (36.7 ms) goes round at 0.7 + 0.28 * size.
    reverb: (s) => 0.5 + most(s, 'preMs', 20) / 1000 + 0.0367 * passes(0.7 + 0.28 * most(s, 'size', 0.6)),
    resonator: (s) => 0.5 + 1.7 * most(s, 'decay', 1.5),
    body: (s) => 0.5 + 1.7 * most(s, 'decay', 1.2),
    formant: () => 0.2,
    duck: () => 0.5,
    echo: (s) => s.ms / 1000,
  };

  // In samples; Infinity means only a recording made from the start of the song will do.
  function settle(stem, sr) {
    let seconds = 0.1; // settings glide, and wires fade
    const add = (list) => {
      for (const s of list) {
        if (s.type === 'map') { for (const node of s.nodes) add(node.stages); }
        else seconds += TAIL[s.type] ? TAIL[s.type](s) : Infinity;
      }
    };
    add(stem.fx);
    return Math.ceil(seconds * sr);
  }

  // ------------------------------------------------------------- the recordings a deck holds
  const newStore = () => ({ chunks: new Map(), held: new Set() }); // track id -> name -> chunk

  const nameOf = (layer, index) => `${layer}:${index}`;

  // Puts samples [from, from + data[0].length) of `layer` in; they lie within one piece.
  function put(chunks, { sig, layer, from, data }) {
    const index = Math.floor(from / CHUNK), at = from - index * CHUNK, name = nameOf(layer, index);
    let chunk = chunks.get(name);
    if (chunk && chunk.sig > sig) return;
    if (!chunk || chunk.sig !== sig) chunks.set(name, (chunk = { sig, has: [], data: [new Float32Array(CHUNK), new Float32Array(CHUNK)] }));
    for (let c = 0; c < 2; c++) chunk.data[c].set(data[c], at);
    chunk.has = addSpan(chunk.has, at, at + data[0].length);
  }

  // What the page sends: { id, reset, drop: [names], put: [{ sig, layer, from, data }], hold }.
  function receive(store, list) {
    for (const { id, reset, drop, put: pieces, hold } of list) {
      let chunks = store.chunks.get(id);
      if (!chunks || reset) store.chunks.set(id, (chunks = new Map()));
      for (const name of drop || []) chunks.delete(name);
      for (const piece of pieces || []) put(chunks, piece);
      if (hold !== undefined) store.held[hold ? 'add' : 'delete'](id);
    }
  }

  const chunkAt = (chunks, layer, q, sig) => {
    const chunk = chunks && chunks.get(nameOf(layer, Math.floor(q / CHUNK)));
    return chunk && chunk.sig === sig ? chunk : null;
  };

  // How many samples from song position `p` on (round the loop) are recorded, up to `want`.
  // `round`: playback has been round the loop, so its join sounds as recorded round it.
  function covered(chunks, sig, p, loop, settled, length, want, round) {
    let n = 0, q = p;
    while (n < want) {
      if (loop && q >= loop[1]) { q = loop[0]; round = true; }
      let run;
      if (q < 0 || q >= length) run = q < 0 ? -q : want - n; // silence, whatever is on the track
      else {
        const layer = round ? layerAt(q, loop, settled) : 'm', chunk = chunkAt(chunks, layer, q, sig), at = q % CHUNK;
        const end = chunk ? spanEnd(chunk.has, at) : at;
        if (end === at) break;
        run = Math.min(end - at, length - q);
        if (layer !== 'm') run = Math.min(run, zoneEnd(loop, settled) - q);
        else if (loop && q < loop[0]) run = Math.min(run, loop[0] - q);
      }
      if (loop) run = Math.min(run, loop[1] - q);
      n += run;
      q += run;
    }
    return Math.min(n, want);
  }

  // ------------------------------------------------------------- the deck
  // The stem's chain on its own: nothing but that track, at full level.
  const graphOf = (stem) => ({
    stems: [{ ...stem, tape: undefined, gain: 1 }], master: [], original: '$none', length: Infinity, trim: 1, wet: 1, hear: 'processed', mono: false,
  });

  // Where a track with `stem.tape` = { sig, settle, length } plays from, starting at song position
  // `at`. `tell` has capture(piece) and mode(id, fromRecording). render(n), add and drop as a player's.
  function deck({ Live, DSP, Midi, sr, at, loop, store, buffers, tell }) {
    const nothing = [new Float32Array(1)];
    let stem = null, sig = -1, settled = Infinity, length = 0;
    let sub = null, pos = loop && at >= loop[1] ? loop[0] + ((at - loop[0]) % (loop[1] - loop[0])) : at;
    let age = 0; // samples the chain has made since it was started or last changed
    let need = Infinity; // how many it has to have made before what it makes is recorded
    let clean = false; // it began at the start of the song, so has heard all there is
    let wrapped = false; // it has been round the loop since it was started
    let g = 0, onTape = false, first = true, said = null;
    let taking = null; // the piece being recorded
    const out = [new Float32Array(128), new Float32Array(128)];

    const flush = () => {
      if (!taking) return;
      const { layer, start, end, data } = taking;
      taking = null;
      const from = start % CHUNK;
      const piece = { id: stem.id, sig, layer, from: start, data: [data[0].slice(from, from + end - start), data[1].slice(from, from + end - start)] };
      let chunks = store.chunks.get(stem.id);
      if (!chunks) store.chunks.set(stem.id, (chunks = new Map()));
      put(chunks, piece);
      tell.capture(piece);
    };

    function startChain() {
      sub = Live.createPlayer(DSP, sr, Midi);
      sub.add('$none', nothing);
      for (const [key, value] of buffers) sub.add(key, value);
      sub.start(pos, loop);
      sub.update(graphOf(stem));
      age = 0;
      need = settled;
      clean = pos <= 0;
      wrapped = false;
    }

    // A note still sounding when the track was changed carries something of how it was until it
    // ends: nothing is recorded before then.
    function sounding(spec) {
      const beat = (60 / spec.bpm) * sr;
      let end = 0;
      for (const note of spec.notes) {
        const from = (spec.offset || 0) * sr + note.start * beat, to = from + note.length * beat + 5 * sr;
        if (from <= pos && to > pos) end = Math.max(end, to - pos);
      }
      return end;
    }

    function set(next) {
      const tape = next.tape, changed = stem && tape.sig !== sig;
      if (changed) taking = null; // (made partly before the change: not kept)
      else if (stem && taking && tape.settle !== settled) flush();
      stem = next;
      sig = tape.sig;
      settled = tape.settle;
      length = tape.length;
      const chunks = store.chunks.get(stem.id);
      if (chunks) for (const [name, chunk] of chunks) if (chunk.sig < sig) chunks.delete(name);
      if (changed && sub) {
        age = 0;
        clean = wrapped = false;
        need = stem.inst ? Math.max(settled, sounding(stem.inst.spec)) : settled;
      }
      if (sub) {
        for (const [key, value] of buffers) sub.add(key, value);
        sub.update(graphOf(stem));
      }
    }

    // Records what the chain has just made, sample by sample where it may be kept.
    function record(block, n) {
      const chunks = store.chunks.get(stem.id);
      let q = pos, round = wrapped;
      for (let i = 0; i < n;) {
        if (loop && q >= loop[1]) { q = loop[0]; round = true; }
        // A stretch that is all one answer: to the end of the piece, the loop or the block.
        let run = Math.min(n - i, CHUNK - (((q % CHUNK) + CHUNK) % CHUNK));
        if (loop) run = Math.min(run, loop[1] - q);
        const layer = round ? layerAt(q, loop, settled) : 'm';
        if (round && layer !== 'm') run = Math.min(run, zoneEnd(loop, settled) - q);
        const short = !(clean && !round) && age + i < need;
        if (short) run = Math.min(run, Math.max(1, need - (age + i)));
        const at = q - Math.floor(q / CHUNK) * CHUNK;
        const chunk = q >= 0 ? chunkAt(chunks, layer, q, sig) : null;
        const have = chunk ? spanEnd(chunk.has, at) - at : 0;
        if (have > 0) run = Math.min(run, have);
        if (q < 0) run = Math.min(run, -q);
        else if (q >= length) run = n - i;
        else run = Math.min(run, length - q);
        if (short || have > 0 || q < 0 || q >= length) flush();
        else {
          if (taking && (taking.layer !== layer || taking.end !== q || Math.floor(taking.start / CHUNK) !== Math.floor(q / CHUNK))) flush();
          if (!taking) taking = { layer, start: q, end: q, data: [new Float32Array(CHUNK), new Float32Array(CHUNK)] };
          for (let c = 0; c < 2; c++) {
            const to = taking.data[c], from = block[c];
            for (let k = 0; k < run; k++) to[at + k] = from[i + k];
          }
          taking.end = q + run;
          if (taking.end % CHUNK === 0 || taking.end >= length || (loop && taking.end === loop[1])) flush();
        }
        i += run;
        q += run;
      }
    }

    // The recording for the next `n` samples, silence where there is none.
    function play(n) {
      const chunks = store.chunks.get(stem.id);
      let q = pos, round = wrapped;
      for (let i = 0; i < n; i++, q++) {
        if (loop && q >= loop[1]) { q = loop[0]; round = true; }
        const chunk = q >= 0 && q < length ? chunkAt(chunks, round ? layerAt(q, loop, settled) : 'm', q, sig) : null;
        const at = q % CHUNK;
        const has = chunk && spanEnd(chunk.has, at) > at;
        out[0][i] = has ? chunk.data[0][at] : 0;
        out[1][i] = has ? chunk.data[1][at] : 0;
      }
    }

    function render(n) {
      const chunks = store.chunks.get(stem.id), held = store.held.has(stem.id);
      const warm = warmUp(settled, sr), enough = warm + XFADE + sr / 2;
      const ahead = covered(chunks, sig, pos, loop, settled, length, enough + n, wrapped);
      // A track being touched goes to its chain as soon as that has run a moment beside the
      // recording (at once if the touch changes something: then there is no recording).
      const touched = held && !!sub && age >= Math.min(warm, sr);
      // Off the recording a fade ahead of where it runs out; back onto it only for a good stretch.
      onTape = !touched && ahead >= (onTape || first ? XFADE + n : enough);
      if (first) { g = onTape ? 1 : 0; first = false; }
      const needed = !onTape || g < 1 || held || ahead < warm + XFADE + n;
      if (needed && !sub) startChain();
      if (!needed && sub) { flush(); sub = null; }
      const block = sub ? sub.render(n) : null;
      if (block) record(block, n);
      let result = block;
      if (onTape || g > 0) {
        if (out[0].length !== n) { out[0] = new Float32Array(n); out[1] = new Float32Array(n); }
        play(n);
        if (block && !(onTape && g === 1)) {
          const step = (onTape ? 1 : -1) / XFADE;
          for (let c = 0; c < 2; c++) {
            const to = out[c], from = block[c];
            for (let i = 0; i < n; i++) to[i] = from[i] + (to[i] - from[i]) * Math.min(1, Math.max(0, g + step * (i + 1)));
          }
          g = Math.min(1, Math.max(0, g + step * n));
        } else g = 1;
        result = out;
      }
      if (said !== onTape) tell.mode(stem.id, (said = onTape));
      age += n;
      pos += n;
      if (loop && pos >= loop[1]) {
        pos = loop[0] + ((pos - loop[0]) % (loop[1] - loop[0]));
        wrapped = true;
      }
      return result;
    }

    return {
      set, render, flush,
      add(key, value) { buffers.set(key, value); if (sub) sub.add(key, value); },
      drop(key) { buffers.delete(key); if (sub) sub.drop(key); },
      get running() { return !!sub; }, // whether the effects are being worked out
      get position() { return pos; },
    };
  }

  // ------------------------------------------------------------- what a change puts out of date
  // Copied, so that a list changed in place afterwards is still seen to be different. `ver` numbers
  // follow from the settings, so are left out. Recordings are kept as they are.
  function copy(v) {
    if (typeof v !== 'object' || !v || ArrayBuffer.isView(v)) return v;
    if (Array.isArray(v)) return v.map(copy);
    const to = {};
    for (const k in v) if (k !== 'ver') to[k] = copy(v[k]);
    return to;
  }
  function same(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a !== a && b !== b;
    if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b) || Array.isArray(a) !== Array.isArray(b)) return false;
    let count = 0;
    for (const k in a) { if (!(k in b) || !same(a[k], b[k])) return false; count++; }
    for (const k in b) count--;
    return count === 0;
  }

  // What is remembered of a stem (as the player is given it) and of its recording, `audio`.
  function snapshot(stem, audio, sr) {
    const curves = [];
    const strip = (list) => list.map((s) => {
      if (s.type === 'map') return { ...s, nodes: s.nodes.map((node) => ({ ...node, stages: strip(node.stages) })) };
      if (!s.curves) return s;
      curves.push(...s.curves.map((a) => ({ stage: s.sid || s.type, key: a.key, points: a.points })));
      return { ...s, curves: s.curves.map(({ points, ...a }) => a) };
    });
    const rest = { sr, fx: strip(stem.fx) };
    let notes = [], beat = 0, offset = 0;
    if (stem.inst) {
      const { notes: list, ...spec } = stem.inst.spec;
      notes = list;
      beat = (60 / spec.bpm) * sr;
      offset = (spec.offset || 0) * sr;
      rest.spec = spec;
    }
    return { rest: copy(rest), curves: copy(curves), notes: copy(notes), beat, offset, audio: stem.inst ? null : audio };
  }

  // The first and last sample at which two recordings differ, or null. A piece at a time: yields.
  function* difference(a, b) {
    if (a === b) return null;
    if (!a || !b || a.length !== b.length || a.some((ch, c) => ch.length !== b[c].length)) return [0, Infinity];
    let first = Infinity, last = -1;
    for (let c = 0; c < a.length; c++) {
      const x = a[c], y = b[c], n = x.length;
      for (let i = 0; i < Math.min(n, first);) {
        for (const stop = Math.min(n, first, i + (1 << 19)); i < stop; i++) if (x[i] !== y[i]) { first = i; break; }
        yield;
      }
      for (let i = n - 1; i > last;) {
        for (const stop = Math.max(last, i - (1 << 19)); i > stop; i--) if (x[i] !== y[i]) { last = i; break; }
        yield;
      }
    }
    return last < 0 ? null : [first, last + 1];
  }

  // What differs between two snapshots, but for their recordings (see difference): null when nothing
  // does, 'all', or a list of [from, to] in samples of what it was made from.
  function changes(was, now) {
    if (!was || !same(was.rest, now.rest)) return 'all';
    const spans = [];
    // A changed note can be heard from where it starts to the end (it may take a voice from another,
    // or be slid from by the next).
    const left = new Map();
    for (const note of was.notes) { const k = JSON.stringify(note); left.set(k, [(left.get(k) || [0])[0] + 1, note]); }
    let start = Infinity;
    for (const note of now.notes) {
      const k = JSON.stringify(note), had = left.get(k);
      if (had && had[0]) had[0]--;
      else start = Math.min(start, note.start);
    }
    for (const [count, note] of left.values()) if (count) start = Math.min(start, note.start);
    if (start < Infinity) spans.push([Math.max(0, Math.floor(now.offset + start * now.beat)), Infinity]);
    // A curve differs between the points either side of what was moved.
    if (was.curves.length !== now.curves.length) return 'all';
    for (let i = 0; i < now.curves.length; i++) {
      const a = was.curves[i], b = now.curves[i];
      if (a.stage !== b.stage || a.key !== b.key) return 'all';
      const p = a.points, q = b.points, n = Math.min(p.length, q.length);
      let head = 0, tail = 0;
      while (head < n && same(p[head], q[head])) head++;
      if (head === p.length && head === q.length) continue;
      while (tail < n - head && same(p[p.length - 1 - tail], q[q.length - 1 - tail])) tail++;
      if (!head || !tail) spans.push([head ? q[head - 1][0] : 0, tail ? q[q.length - tail][0] : Infinity]);
      else spans.push([q[head - 1][0], Math.max(q[q.length - tail][0], p[p.length - tail][0])]);
    }
    return spans.length ? spans : null;
  }

  // ------------------------------------------------------------- the background render's worker
  // A deck held live records as it goes: the same code, so the same sound, as playing it.
  //   { add: [[key, recording]], drop: [keys] }   { job: { n, stem, sr, start, loop, until } }
  //   { pace: ms to rest after each 10 ms of work, or -1 to wait }   { stop }
  // Sends { capture: piece, n }, { at: song position, n } and { done: n }.
  function renderer(port, { Live, DSP, Midi }, later = setTimeout) {
    const buffers = new Map();
    let run = null, pace = 0, timer = false;
    const BLOCK = 128;
    function turn() {
      timer = false;
      if (!run || pace < 0) return;
      const until = performance.now() + 10;
      do {
        run.deck.render(BLOCK);
        run.done += BLOCK;
      } while (run.done < run.total && performance.now() < until);
      if (run.done >= run.total) {
        run.deck.flush();
        port.post({ done: run.n });
        run = null;
        return;
      }
      port.post({ at: run.deck.position, n: run.n });
      wake(pace);
    }
    function wake(ms) {
      if (timer) return;
      timer = true;
      later(turn, ms);
    }
    return (data) => {
      for (const [key, value] of data.add || []) buffers.set(key, value);
      for (const key of data.drop || []) buffers.delete(key);
      if (data.stop) run = null;
      if (data.pace !== undefined) pace = data.pace;
      if (data.job) {
        const { n, stem, sr, start, loop, total } = data.job;
        const store = newStore();
        store.held.add(stem.id);
        const made = deck({
          Live, DSP, Midi, sr, at: start, loop, store, buffers: new Map(buffers),
          tell: { capture: (piece) => port.post({ capture: piece, n }), mode() {} },
        });
        made.set(stem);
        run = { n, deck: made, total, done: 0 };
      }
      if (run) wake(0);
    };
  }

  const api = {
    CHUNK, XFADE, warmUp, addSpan, cutSpan, spanEnd, wrapName, zoneEnd, layerAt, settle, newStore, receive, covered,
    deck, snapshot, difference, changes, renderer,
  };
  api.source = String(tapeModule); // for the audio thread and the workers
  if (typeof module !== 'undefined') module.exports = api;
  else root.Tape = api;
})(this);
