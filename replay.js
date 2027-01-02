// "Replay unchanged tracks from recordings": the page's side. It keeps what the decks record (see
// tape.js), works out what each change puts out of date, sends the audio thread or the workers what
// they are about to play, and shows what is recorded. With the option off it does nothing: plans
// pass through it untouched. Shares app.js's and tracks.js's state.
'use strict';

const Replay = (() => {
  const { CHUNK } = Tape;
  const BYTES = CHUNK * 2 * 4; // of one piece
  const LOOKAHEAD = 2; // seconds before a change that it may already be heard (effects that look ahead)
  const HOLD = 4000; // ms a touched track stays live

  // track id -> what is known and recorded of it
  const tracks = new Map();
  let clock = 0, total = 0, inMemory = 0; // bytes of recordings held, and of them in memory
  const MEMORY = 384 * 1024 * 1024; // the most kept in memory when the rest can be on disk
  let lastEdit = 0, lateAt = -1e9;
  const QUIET = 3000; // ms without a change before anything is rendered in the background

  const on = () => !!$('replay').checked;
  // The most that may be held. Without the browser's storage, it all has to be in memory.
  const limit = () => Math.min(Number($('replayLimit').value) * 1024 * 1024, disk ? room : MEMORY);

  const recordOf = (id) => {
    let rec = tracks.get(id);
    if (!rec) {
      tracks.set(id, (rec = {
        id, sig: 0, snap: null, base: null, settle: Infinity, length: 0, stem: null, usable: false,
        chunks: new Map(), sent: new Map(), suspect: false, checking: 0, until: 0, held: false, replaying: false,
      }));
    }
    return rec;
  };

  // ------------------------------------------------------------- on disk
  // Recordings go to the browser's own file system (the origin private one), a file for each piece,
  // and only those lately wanted stay in memory. A folder for each open page, emptied of the ones
  // that have closed: nothing is read back after a reload. Where the browser gives a page no
  // storage (some do not to one opened from a file), everything stays in memory.
  let disk = null, opening = null, files = 0, writing = false, full = false;
  let room = Infinity; // what the browser will still take, as last asked

  async function openDisk() {
    try {
      const root = await navigator.storage.getDirectory();
      const all = await root.getDirectoryHandle('replay', { create: true });
      const name = `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      // Held for as long as the page is open, so that other pages know the folder is in use.
      await new Promise((held) => { navigator.locks.request(`replay-${name}`, () => { held(); return new Promise(() => {}); }); });
      const used = new Set((await navigator.locks.query()).held.map((lock) => lock.name));
      for await (const other of all.keys()) if (!used.has(`replay-${other}`)) await all.removeEntry(other, { recursive: true }).catch(() => {});
      const dir = await all.getDirectoryHandle(name, { create: true });
      const probe = await dir.getFileHandle('probe', { create: true });
      const out = await probe.createWritable();
      await out.write(new Uint8Array(4));
      await out.close();
      await dir.removeEntry('probe');
      disk = dir;
      await measure();
    } catch (e) {
      console.info('Recordings are kept in memory only:', e.message);
      disk = null;
    }
    showUse();
  }

  // What the browser's quota still allows, counting what is already held.
  async function measure() {
    if (!disk) return;
    try {
      const { quota, usage } = await navigator.storage.estimate();
      room = Math.max(0, total + (quota - usage) - 32 * 1024 * 1024);
      full = room < Math.min(Number($('replayLimit').value) * 1024 * 1024, total + 16 * BYTES);
      if (full) trim();
    } catch (e) { /* not told: a write that fails will say */ }
  }

  const erase = (name) => { if (disk && name) disk.removeEntry(name).catch(() => {}); };

  // Writes what has come in since it last did, one file at a time.
  async function flush() {
    if (!disk || writing) return;
    writing = true;
    try {
      for (const rec of tracks.values()) {
        for (const [name, chunk] of rec.chunks) {
          if (!disk || !chunk.data || chunk.saved === chunk.version || clock - chunk.used < 8) continue;
          const version = chunk.version, file = String(++files);
          try {
            const out = await (await disk.getFileHandle(file, { create: true })).createWritable();
            await out.write(chunk.data[0]);
            await out.write(chunk.data[1]);
            await out.close();
          } catch (e) {
            erase(file);
            if (e.name !== 'QuotaExceededError') throw e;
            full = true;
            room = total * 0.9;
            status('The browser has no more storage for recordings: the oldest are being dropped.');
            trim();
            return;
          }
          // Changed or dropped while it was being written: not that one.
          if (rec.chunks.get(name) !== chunk || chunk.version !== version) { erase(file); continue; }
          erase(chunk.file);
          chunk.file = file;
          chunk.saved = version;
        }
      }
      evict();
    } catch (e) {
      console.warn('Recordings are kept in memory from now on:', e);
      // (What is only on disk is gone with it.)
      for (const rec of tracks.values()) for (const [name, chunk] of [...rec.chunks]) if (!chunk.data) forget(rec, name);
      disk = null;
      trim();
    } finally {
      writing = false;
    }
  }

  // Lets the oldest written pieces out of memory.
  function evict() {
    if (inMemory <= MEMORY) return;
    const all = [];
    for (const rec of tracks.values()) for (const chunk of rec.chunks.values()) if (chunk.data && chunk.saved === chunk.version) all.push(chunk);
    all.sort((a, b) => a.used - b.used);
    for (const chunk of all) {
      if (inMemory <= MEMORY * 0.9) break;
      chunk.data = null;
      inMemory -= BYTES;
    }
  }

  // Brings a piece back into memory; one that can't be read is forgotten.
  function load(rec, name, chunk) {
    chunk.loading = chunk.loading || (async () => {
      try {
        const bytes = await (await (await disk.getFileHandle(chunk.file)).getFile()).arrayBuffer();
        if (bytes.byteLength !== BYTES) throw new Error('a short file');
        if (rec.chunks.get(name) === chunk && !chunk.data) {
          chunk.data = [new Float32Array(bytes, 0, CHUNK), new Float32Array(bytes, CHUNK * 4, CHUNK)];
          chunk.used = ++clock;
          inMemory += BYTES;
        }
      } catch (e) {
        if (rec.chunks.get(name) === chunk) forget(rec, name);
      }
      chunk.loading = null;
    })();
    return chunk.loading;
  }

  // ------------------------------------------------------------- the store
  const forget = (rec, name) => {
    const chunk = rec.chunks.get(name);
    if (!chunk) return;
    rec.chunks.delete(name);
    total -= BYTES;
    if (chunk.data) inMemory -= BYTES;
    erase(chunk.file);
  };
  const forgetAll = (rec) => { for (const name of [...rec.chunks.keys()]) forget(rec, name); };

  // Puts out of date what samples [from, to) of the track's input (or notes) reach.
  function invalidate(rec, from, to) {
    const lo = from - LOOKAHEAD * state.sr, hi = to + rec.settle;
    for (const [name, chunk] of rec.chunks) {
      // (What is recorded of a loop's join has the loop's end in it: any change takes it.)
      if (chunk.layer !== 'm') { forget(rec, name); continue; }
      const start = chunk.index * CHUNK;
      if (start + CHUNK <= lo || start >= hi) continue;
      chunk.has = Tape.cutSpan(chunk.has, lo - start, hi - start);
      chunk.version++;
      if (!chunk.has.length) forget(rec, name);
    }
  }

  // A new recording of the track's sound: the old parts stand once they are known to be unchanged,
  // and nothing is played from the store until then.
  async function compare(rec, audio) {
    const mine = ++rec.checking;
    rec.suspect = true;
    const work = Tape.difference(rec.base, audio);
    let step, began = performance.now();
    for (;;) {
      step = work.next();
      if (mine !== rec.checking) return;
      if (step.done) break;
      if (performance.now() - began > 4) { await nextTask(); began = performance.now(); if (mine !== rec.checking) return; }
    }
    rec.base = audio;
    rec.suspect = false;
    if (step.value) invalidate(rec, ...step.value);
    rec.sent.clear();
    draw();
  }

  // Looks at the stem the player is about to be given; anything different puts recordings out of date.
  function look(rec, stem, plan) {
    const sr = state.sr, audio = stem.inst ? null : plan.buffers.get(stem.key);
    const snap = Tape.snapshot(stem, audio, sr), settle = Tape.settle(stem, sr), length = plan.graph.length;
    const was = rec.snap;
    let change = was ? Tape.changes(was, snap) : null;
    if (was && (rec.length !== length || rec.settle !== settle)) change = 'all';
    const moved = was && was.audio !== snap.audio;
    rec.snap = snap;
    rec.stem = stem;
    rec.sr = sr;
    rec.buffers = new Map([...Pool.keysOf(stem)].filter((key) => plan.buffers.has(key)).map((key) => [key, plan.buffers.get(key)]));
    rec.length = length;
    rec.settle = settle;
    if (!was) { rec.base = snap.audio; lastEdit = performance.now(); return false; }
    if (!change && !moved) return false;
    rec.sig++;
    rec.sent.clear();
    lastEdit = performance.now();
    if (change === 'all') {
      forgetAll(rec);
      rec.checking++;
      rec.suspect = false;
      rec.base = snap.audio;
    } else {
      if (change) for (const [from, to] of change) invalidate(rec, from, to);
      if (moved) compare(rec, snap.audio);
    }
    return true;
  }

  // ------------------------------------------------------------- what the decks are sent
  // The names of the pieces wanted from song position `from` for `span` samples, round the loop.
  function wanted(rec, from, span, loop) {
    const names = new Set();
    let q = Math.max(0, from);
    for (let n = 0; n < span;) {
      if (loop && q >= loop[1]) q = loop[0];
      const layer = Tape.layerAt(q, loop, rec.settle), index = Math.floor(q / CHUNK);
      names.add(`${layer}:${index}`);
      if (layer !== 'm') names.add(`m:${index}`); // the first time through, before it has looped
      let next = (index + 1) * CHUNK;
      if (layer !== 'm') next = Math.min(next, Tape.zoneEnd(loop, rec.settle));
      if (loop) next = Math.min(next, loop[1], q < loop[0] ? loop[0] : loop[1]);
      n += next - q;
      q = next;
      if (!loop && q >= rec.length) break;
    }
    return names;
  }

  // How far ahead the deck looks, and a while more so that it is there in time.
  const span = (rec) => Tape.warmUp(rec.settle, state.sr) + 6 * state.sr;

  // What to tell the deck of this track now, or null.
  function entry(rec, from, loop, reset) {
    const names = rec.suspect ? new Set() : wanted(rec, from - CHUNK, span(rec), loop), put = [], drop = [];
    if (reset) rec.sent.clear();
    for (const name of names) {
      const chunk = rec.chunks.get(name);
      if (!chunk) continue;
      chunk.used = ++clock;
      if (rec.sent.get(name) === chunk.version) continue;
      // (Only on disk: read now, and sent next time round.)
      if (!chunk.data) { load(rec, name, chunk); continue; }
      rec.sent.set(name, chunk.version);
      const start = chunk.index * CHUNK;
      for (const [a, b] of chunk.has) put.push({ sig: rec.sig, layer: chunk.layer, from: start + a, data: [chunk.data[0].slice(a, b), chunk.data[1].slice(a, b)] });
    }
    // What is behind or far off is taken back, so the audio thread holds only a window.
    for (const name of rec.sent.keys()) {
      if (names.has(name)) continue;
      rec.sent.delete(name);
      drop.push(name);
    }
    if (!reset && !put.length && !drop.length) return null;
    return { id: rec.id, reset, put, drop, hold: rec.held };
  }

  // The plan as the player is to be given it: each track with something to switch off is marked as
  // one that may be replayed, and `tapes` is what its deck needs. With the option off, the plan
  // itself.
  function wrap(plan, start) {
    if (!on()) return plan;
    const tapes = [];
    const here = new Set();
    const stems = plan.graph.stems.map((stem) => {
      // (A plugin playing live keeps state no recording can stand in for: its track is left to run.)
      // (Nor is a group or bus: its recording would miss changes to what feeds it.)
      if (plan.head !== 'tracks' || stem.id === undefined || stem.fed || stem.dry === false || stem.sends?.length || !(stem.inst || stem.fx.length) || JSON.stringify(stem.fx).includes('"type":"vst"')) return stem;
      const rec = recordOf(stem.id), changed = look(rec, stem, plan);
      rec.usable = true;
      here.add(stem.id);
      const from = start ? start.at : position(), loop = start ? start.loop : source && source.loop ? playRange : null;
      const told = entry(rec, from, loop, !!start || changed);
      if (told) tapes.push(told);
      return { ...stem, tape: { sig: rec.sig, settle: rec.settle, length: plan.graph.length } };
    });
    // (One not in the plan can't be checked, so is not shown as recorded until it is again.)
    for (const rec of tracks.values()) if (!here.has(rec.id)) rec.usable = false;
    draw();
    return { ...plan, graph: { ...plan.graph, stems }, tapes };
  }

  // Looks for changes while nothing is playing, so that the strips are right at once.
  function check() {
    if (!on()) return;
    const ids = new Set(state.tracks.map((t) => t.id));
    for (const rec of tracks.values()) if (!ids.has(rec.id)) { forgetAll(rec); tracks.delete(rec.id); }
    if (source && source.live) return; // the plans to the player are looked at as they go
    const plan = livePlan();
    if (plan) wrap(plan);
    else for (const rec of tracks.values()) rec.usable = false;
    for (const rec of tracks.values()) rec.sent.clear(); // nothing was sent
  }
  let checking = false;
  function changed() {
    if (!on() || checking) return;
    checking = true;
    queueMicrotask(() => { checking = false; check(); });
  }

  // ------------------------------------------------------------- what comes back
  function capture({ id, sig, layer, from, data }, fromDeck = true) {
    const rec = tracks.get(id);
    // Made before the last change (or not yet known to be good): not kept.
    if (!on() || !rec || rec.sig !== sig || rec.suspect) return;
    const index = Math.floor(from / CHUNK), at = from - index * CHUNK, name = `${layer}:${index}`;
    let chunk = rec.chunks.get(name);
    if (chunk && !chunk.data) return void load(rec, name, chunk).then(() => capture({ id, sig, layer, from, data }, fromDeck));
    // The deck that made it has it, if it had all the rest of the piece.
    const has = fromDeck && (!chunk || rec.sent.get(name) === chunk.version);
    if (!chunk) {
      rec.chunks.set(name, (chunk = { layer, index, has: [], data: [new Float32Array(CHUNK), new Float32Array(CHUNK)], version: 0, used: 0, saved: -1, file: null, loading: null }));
      total += BYTES;
      inMemory += BYTES;
    }
    for (let c = 0; c < 2; c++) chunk.data[c].set(data[c], at);
    chunk.has = Tape.addSpan(chunk.has, at, at + data[0].length);
    chunk.version++;
    chunk.used = ++clock;
    if (has) rec.sent.set(name, chunk.version);
    trim();
    drawSoon();
  }

  // Oldest first, until within the limit.
  function trim() {
    if (total <= limit()) return;
    const all = [];
    for (const rec of tracks.values()) for (const [name, chunk] of rec.chunks) all.push([chunk.used, rec, name]);
    all.sort((a, b) => a[0] - b[0]);
    for (const [, rec, name] of all) {
      if (total <= limit() * 0.95) break;
      forget(rec, name);
    }
    drawSoon();
  }

  function mode(id, replaying) {
    const rec = tracks.get(id);
    if (!rec) return;
    rec.replaying = replaying;
    showState(rec);
  }

  // ------------------------------------------------------------- rendering in the background
  // One worker, one stretch of one track at a time, at what is left over: it waits while anything
  // is being changed, stops while playback is near its limit, and goes slowly while playing.
  let worker = null, job = null, jobs = 0, broken = false;
  const sentKeys = new Set(); // recordings (of sound) the worker has
  const useless = new Set(); // places where rendering recorded nothing: not tried again

  // Off to begin with where the sound has random movement, which another run would not repeat.
  const bgOn = (track) => (track.bg !== undefined ? track.bg : !track.fx.some((f) => f.on && f.type === 'flanger' && f.params.shape === 5));

  // The loop playback goes round (or would), within the song.
  const loopNow = (length) => {
    if (!$('loop').checked) return null;
    const [a, b] = source && source.live && source.loop ? playRange : state.loop || [Math.max(0, state.view.start), state.view.start + state.view.length];
    return b > a && a < length ? [a, Math.min(b, length)] : null;
  };

  // The first position in [from, to) not recorded, and the next one after it that is.
  function gap(rec, layer, from, to) {
    let p = -1;
    for (let q = from; q < to;) {
      const index = Math.floor(q / CHUNK), start = index * CHUNK, chunk = rec.chunks.get(`${layer}:${index}`);
      const end = start + (chunk ? Tape.spanEnd(chunk.has, q - start) : q - start);
      if (p < 0) {
        if (end > q) q = end;
        else if (useless.has(`${rec.id}:${rec.sig}:${layer}:${q}`)) q = start + CHUNK;
        else p = q;
        continue;
      }
      if (end > q) return [p, q];
      const next = chunk && chunk.has.find(([a]) => start + a > q);
      if (next) return [p, Math.min(to, start + next[0])];
      q = start + CHUNK;
    }
    return p < 0 ? null : [p, to];
  }

  // What to render next: the loop, then ahead of the playback bar, then the rest.
  function pick() {
    const ready = [];
    for (const track of state.tracks) {
      const rec = tracks.get(track.id);
      if (rec && rec.usable && !rec.suspect && rec.buffers && bgOn(track)) ready.push(rec);
    }
    if (!ready.length) return null;
    const sr = state.sr;
    const main = (rec, from, to) => {
      const found = gap(rec, 'm', from, Math.min(to, rec.length));
      if (!found) return null;
      const [p, end] = found, long = rec.settle > 10 * sr;
      // (A long tail is costly to run up to, so goes on to the end once it is run up.)
      const until = long ? rec.length : Math.min(end, p + 30 * sr);
      const start = Math.max(0, p - rec.settle);
      return { rec, layer: 'm', from: p, to: until, start, loop: null, total: until - start };
    };
    const join = (rec) => {
      const loop = loopNow(rec.length);
      if (!loop || rec.settle > 60 * sr) return null;
      const zone = Tape.zoneEnd(loop, rec.settle), found = gap(rec, Tape.wrapName(loop), loop[0], zone);
      if (!found) return null;
      const long = loop[1] - loop[0];
      return { rec, layer: Tape.wrapName(loop), from: found[0], to: zone, start: loop[0], loop, total: Math.ceil(rec.settle / long) * long + zone - loop[0] };
    };
    const at = Math.floor(position());
    for (const find of [
      (rec) => { const loop = loopNow(rec.length); return loop && main(rec, loop[0], loop[1]); },
      join,
      (rec) => (loopNow(rec.length) ? null : main(rec, at, rec.length)),
      (rec) => main(rec, 0, rec.length),
    ]) {
      for (const rec of ready) {
        const found = find(rec);
        if (found) return found;
      }
    }
    return null;
  }

  // How hard the background may work: ms of rest after each 10, or -1 to wait.
  function pace() {
    if (analysing || rendering) return -1;
    if (!source) return 0;
    if ((navigator.hardwareConcurrency || 1) <= 2 || source.cpu > 0.6 || performance.now() - lateAt < 5000) return -1;
    return 20;
  }

  function stopJob() {
    if (!job) return;
    worker.postMessage({ stop: true });
    job = null;
    draw();
  }

  function heard({ data }) {
    if (!job) return;
    if (data.capture && data.n === job.n) capture(data.capture, false);
    if (data.at !== undefined && data.n === job.n) drawSoon();
    if (data.done === job.n) {
      const chunk = job.rec.chunks.get(`${job.layer}:${Math.floor(job.from / CHUNK)}`), at = job.from % CHUNK;
      if (!chunk || Tape.spanEnd(chunk.has, at) === at) useless.add(`${job.id}:${job.sig}:${job.layer}:${job.from}`);
      job = null;
      drawSoon();
      schedule();
    }
  }

  function start(found) {
    const { rec, loop, start: from, total } = found;
    if (!worker) {
      worker = Live.recorder();
      worker.onmessage = heard;
      worker.onerror = (e) => {
        console.error('The background render stopped.', e.message);
        broken = true;
        job = null;
        status('Rendering in the background stopped with an error; recording goes on as you play.');
      };
    }
    const add = [...rec.buffers].filter(([key]) => !sentKeys.has(key));
    const drop = [...sentKeys].filter((key) => !rec.buffers.has(key));
    add.forEach(([key]) => sentKeys.add(key));
    drop.forEach((key) => sentKeys.delete(key));
    job = { ...found, n: ++jobs, id: rec.id, sig: rec.sig };
    const stem = { ...rec.stem, gain: 1, tape: { sig: rec.sig, settle: rec.settle, length: rec.length } };
    worker.postMessage({ add, drop, pace: pace(), job: { n: job.n, stem, sr: rec.sr, start: from, loop, total } });
  }

  function schedule() {
    if (broken) return;
    if (!on()) return stopJob();
    const quiet = performance.now() - lastEdit >= QUIET;
    if (job) {
      const rec = tracks.get(job.id), track = state.tracks.find((t) => t.id === job.id);
      if (!quiet || !rec || rec.sig !== job.sig || !rec.usable || !track || !bgOn(track)) return stopJob();
      worker.postMessage({ pace: pace() });
    } else if (quiet && pace() >= 0 && total < limit() * 0.9) {
      const found = pick();
      if (found) start(found);
    }
  }

  // ------------------------------------------------------------- touching a track
  function touch(track) {
    if (!on() || !track) return;
    const rec = recordOf(track.id);
    rec.until = performance.now() + HOLD;
    lastEdit = performance.now();
    if (rec.held) return;
    rec.held = true;
    if (source && source.live) source.tape([{ id: rec.id, hold: true }]);
  }
  function release() {
    const now = performance.now();
    for (const rec of tracks.values()) {
      if (!rec.held || now < rec.until || pointerHeld) continue;
      rec.held = false;
      if (source && source.live) source.tape([{ id: rec.id, hold: false }]);
    }
  }

  // While playing: what the decks are about to need.
  function pump() {
    if (!on()) return;
    release();
    if (!source || !source.live) return;
    const at = position(), loop = source.loop ? playRange : null, tapes = [];
    for (const rec of tracks.values()) {
      if (!rec.usable) continue;
      const told = entry(rec, at, loop, false);
      if (told) tapes.push(told);
    }
    if (tapes.length) source.tape(tapes);
  }

  // ------------------------------------------------------------- what is shown
  let soon = null;
  function drawSoon() {
    if (soon) return;
    soon = setTimeout(() => { soon = null; draw(); }, 200);
  }

  function showState(rec) {
    const el = document.querySelector(`#lanes .tapeState[data-id="${rec.id}"]`);
    if (!el) return;
    const playing = !!source && source.live && rec.usable;
    el.textContent = !playing ? '' : rec.replaying ? 'Recording' : 'Live';
    el.className = `tapeState${playing && rec.replaying ? ' replaying' : ''}`;
  }

  // Whether there is anything on the track to switch off, and so anything to record.
  const taped = (track) => !!track.midi || track.fx.some((f) => f.on);

  // In each track's head.
  function head(track, parent) {
    if (!on()) return;
    const bg = document.createElement('button');
    bg.textContent = 'BG';
    bg.dataset.id = track.id;
    bg.hidden = !taped(track);
    bg.className = `tapeBg${bgOn(track) ? ' on' : ''}`;
    bg.title = 'Render the parts of this track not yet played, in the background';
    bg.onclick = () => { track.bg = !bgOn(track); lanes(); };
    parent.querySelector('.row').append(bg);
    const el = document.createElement('small');
    el.className = 'tapeState';
    el.dataset.id = track.id;
    el.title = 'Recording: playing from what was recorded, effects off. Live: the effects are being worked out.';
    parent.append(el);
  }

  // What is recorded of a track, as spans of the song, for the view's loop.
  function spansOf(rec) {
    const loop = $('loop').checked && state.loop ? state.loop : source && source.live && source.loop ? playRange : null;
    let spans = [];
    for (const chunk of rec.chunks.values()) {
      const start = chunk.index * CHUNK, wrap = chunk.layer !== 'm';
      if (wrap && (!loop || chunk.layer !== Tape.wrapName(loop))) continue;
      for (const [a, b] of chunk.has) {
        let from = start + a, to = start + b;
        // (Round a loop, its join plays from what was recorded of the join.)
        if (!wrap && loop) {
          const zone = Tape.zoneEnd(loop, rec.settle);
          if (to > loop[0] && from < zone) {
            if (from < loop[0]) spans = Tape.addSpan(spans, from, loop[0]);
            if (to <= zone) continue;
            from = zone;
          }
        }
        spans = Tape.addSpan(spans, from, to);
      }
    }
    return spans;
  }

  // The coloured strip along the foot of a track's lane.
  function strip(g, w, h, track) {
    const rec = on() && tracks.get(track.id);
    if (!rec || !rec.usable || rec.suspect) return;
    const ratio = window.devicePixelRatio || 1, high = 5 * ratio;
    const bar = (a, b, colour) => {
      g.fillStyle = colour;
      g.fillRect(xOf(a, w), h - high, Math.max(1, xOf(b, w) - xOf(a, w)), high);
    };
    // Being rendered in the background: the second shade, filled in green as it comes.
    if (job && job.id === track.id) bar(job.from, job.to, 'rgba(76, 194, 255, .55)');
    for (const [a, b] of spansOf(rec)) bar(a, b, '#3fce6b');
  }

  function showUse() {
    const use = $('replayUse'), mb = (v) => Math.round(v / 1048576);
    use.textContent = !on() ? '' : `${mb(total)} MB${disk ? '' : ', in memory only'}${full ? ' (browser storage full: the oldest are dropped)' : total >= limit() * 0.9 ? ' (full: the oldest are dropped)' : ''}`;
    use.title = disk ? `${mb(inMemory)} MB of it in memory, the rest in the browser's file storage`
      : `The browser gives this page no file storage, so recordings are kept in memory, up to ${mb(MEMORY)} MB`;
  }

  function switched() {
    $('replayLimit').hidden = $('replayUse').hidden = !on();
    if (!on()) {
      stopJob();
      for (const rec of tracks.values()) forgetAll(rec);
      tracks.clear();
    } else opening = opening || openDisk();
    lanes();
    audioChanged();
    showUse();
  }

  $('replay').onchange = switched;
  $('replayLimit').onchange = () => { trim(); showUse(); };
  setInterval(pump, 150);
  setInterval(schedule, 250);
  setInterval(flush, 1000);
  setInterval(measure, 10000);
  // (A plan may only become possible some time after the change that asked for one.)
  setInterval(() => { if (on() && !source && !analysing && !rendering) check(); }, 1000);
  setInterval(() => {
    showUse();
    for (const rec of tracks.values()) showState(rec);
    // (A first effect added or a last one removed does not always redraw the track's head.)
    for (const el of document.querySelectorAll('#lanes .tapeBg')) {
      const track = state.tracks.find((t) => t.id === Number(el.dataset.id));
      if (track) el.hidden = !taped(track);
    }
  }, 500);

  // A pointer on a track's lane, or on its devices, is a touch.
  const touched = (event) => {
    if (!on() || !(event.target instanceof Element)) return;
    const lane = event.target.closest('#lanes .lane');
    if (lane) return touch(state.tracks[[...$('lanes').children].indexOf(lane)]);
    if (event.target.closest('#dock, #rollPanel')) touch(state.selected);
  };
  for (const type of ['pointerdown', 'input', 'keydown']) addEventListener(type, touched, true);

  return {
    wrap, changed, capture: (piece) => capture(piece), mode, touch, head, strip, invalidate, tracks, on,
    late() { lateAt = performance.now(); },
    get stored() { return { onDisk: !!disk, total, inMemory, full }; },
    flush,
    // For checks: lets go of everything that is safely on disk.
    drop() { for (const rec of tracks.values()) for (const c of rec.chunks.values()) if (c.data && c.saved === c.version) { c.data = null; inMemory -= BYTES; } },
    get bytes() { return total; },
    get job() { return job; },
  };
})();
