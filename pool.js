// More than one processor core. Each track that has work to do (instrument voices, effects) is played
// by a player of its own in a worker, a little ahead of what is being heard, into a ring of shared
// memory. The audio thread reads the rings, mixes them and runs the master effects. It needs
// SharedArrayBuffer, so a cross-origin isolated page (serve.py, the VST companion, coi.js); without
// that, as from file://, everything is played in the audio thread as before.
//
// A group or bus track (see route.js) is fed by others' live sound, so it is played by the audio
// thread where they are mixed. No other track's is (ducking is worked out beforehand, and a chain
// map is wired within its own chain), so each of those can be worked out on its own, in any order.
//
// Three parts, all here: `host` in the audio thread, `serve` in each worker, `create` in the page.
(function poolModule(root) {
  'use strict';

  const Tape = root.Tape || (typeof require === 'function' ? require('./tape.js') : null);
  const BLOCK = 128;
  const RING = 1 << 18; // samples in a ring (about 5 s): more than any look-ahead and lead together
  // A ring's header. Sample positions are the player's own count since it started, the same number
  // for the same moment in the audio thread and the worker.
  const WRITTEN = 0; // the worker has made everything before this
  const EPOCH = 1; // ...of this start of playback
  const FROM = 2; // and nothing before this
  const READ = 3; // the audio thread has read everything before this
  const ASKED = 4; // ...of this start
  const WANT = 5; // at least this far is wanted at once (to fill up before a start)
  const HEAD = 16; // numbers in the header
  // The bell: one for all, rung by the audio thread after each block.
  const TICK = 0; // counts the blocks
  const LEAD = 1; // how far ahead of what is read the workers work, in samples
  // Added to the lead while a master effect looks ahead: such an effect takes what it needs a lump at
  // a time (four blocks, for a spectral one), and the lead has to outlast the lump.
  const LUMP = 2;
  const MASTER_LUMP = 512;
  // The lead is what a moved setting waits on top of the audio thread's own delay, so it starts
  // small (13 ms at 48 kHz) and grows where a worker is found to be late; each new start gives back
  // some of what it grew.
  const FIRST_LEAD = 640, MOST_LEAD = 4096;
  const PARTING = 4096; // samples made ahead for a track that is leaving a worker
  const PATIENCE = 0.5; // seconds the audio thread waits for a ring to fill before going on without it

  const ringBytes = () => HEAD * 4 + 2 * RING * 4;
  const views = (buffer) => ({
    head: new Int32Array(buffer, 0, HEAD),
    data: [new Float32Array(buffer, HEAD * 4, RING), new Float32Array(buffer, HEAD * 4 + RING * 4, RING)],
  });
  const newBell = () => {
    const bell = new Int32Array(new SharedArrayBuffer(16));
    bell[LEAD] = FIRST_LEAD;
    return bell;
  };

  // ------------------------------------------------------------------ the audio thread
  // Stands between the worklet and the player: `update` and `render` as the player's own. A graph's
  // stems with `ring: number` are read from the ring of that number.
  function host(player, sr) {
    const rings = new Map(); // number -> ring
    let bell = null, epoch = 0, origin = 0;
    let pending = null, applied = null, waited = 0, silent = null, grew = 0, clock = 0;

    function reader(ring) {
      return (start) => {
        let k = start, out = null;
        return (n) => {
          if (!out || out[0].length !== n) out = [new Float32Array(n), new Float32Array(n)];
          const { head, data } = ring;
          if (Atomics.load(head, EPOCH) === epoch && Atomics.load(head, WRITTEN) - (k + n) >= 0 && k - Atomics.load(head, FROM) >= 0) {
            for (let c = 0; c < 2; c++) for (let i = 0, to = out[c], from = data[c]; i < n; i++) to[i] = from[(k + i) & (RING - 1)];
          } else {
            out[0].fill(0);
            out[1].fill(0);
            // Late: silence for this track alone, noted, and the workers told to work further ahead.
            ring.late += n;
            if (bell && clock - grew > sr / 10) {
              grew = clock;
              Atomics.store(bell, LEAD, Math.min(MOST_LEAD, bell[LEAD] + 256));
            }
          }
          k += n;
          Atomics.store(head, READ, k);
          return out;
        };
      };
    }

    // Whether the rings `graph` reads are filled far enough for it to take over, asking for that.
    function ready(graph) {
      const wanted = [];
      for (const s of graph.stems) if (s.ring !== undefined && rings.has(s.ring)) wanted.push(rings.get(s.ring));
      if (!wanted.length) return true;
      const span = player.span(graph);
      // A new track is read from where the mix has got to; at the start, from as far back as the
      // master effects want to have heard.
      const first = applied ? player.front() : -Math.min(span.past, origin);
      const grows = applied ? Math.max(0, span.ahead - player.latency()) : span.ahead;
      // What the next block takes, and the lead on top: starting with less, the first blocks would
      // eat it all before the workers had woken again.
      const lumps = span.ahead ? MASTER_LUMP : 0;
      Atomics.store(bell, LUMP, lumps);
      const need = (applied ? first : 0) + grows + bell[LEAD] + lumps;
      let all = true;
      for (const ring of wanted) {
        const { head } = ring;
        if (!ring.heard) {
          Atomics.store(head, READ, first);
          Atomics.store(head, ASKED, epoch);
        }
        Atomics.store(head, WANT, need);
        // (One already playing is only waited for if more of it is wanted than before: a worker that
        // is behind must not hold up a moved setting.)
        if (ring.heard && !grows) continue;
        if (Atomics.load(head, EPOCH) !== epoch || Atomics.load(head, WRITTEN) - need < 0) all = false;
      }
      return all;
    }

    return {
      // [number, track id, SharedArrayBuffer] for each new ring, and the bell.
      connect(list, shared) {
        if (shared) bell = shared;
        for (const [number, id, buffer] of list) {
          const ring = { id, ...views(buffer), late: 0, heard: false };
          rings.set(number, ring);
          player.feed(number, reader(ring));
        }
      },
      start(at, loop, count) {
        epoch = count || 0;
        origin = at;
        pending = applied = null;
        waited = clock = grew = 0;
        for (const ring of rings.values()) ring.heard = false;
        player.start(at, loop);
      },
      update(graph) { if (!pending) waited = 0; pending = graph; },
      // True until the first graph has been taken up: nothing has been played yet.
      get waiting() { return !applied || !clock; },
      render(n) {
        if (pending && (ready(pending) || waited >= PATIENCE * sr)) {
          player.update(pending);
          applied = pending;
          pending = null;
          const used = new Set(applied.stems.map((s) => s.ring));
          for (const [number, ring] of rings) {
            if (used.has(number)) ring.heard = true;
            else if (ring.heard) { rings.delete(number); player.unfeed(number); }
          }
        } else if (pending) waited += n;
        let block = null;
        // (A plugin's first answer is waited for before anything is played, but not for ever.)
        if (applied && !(!clock && (waited += n) < PATIENCE * sr && root.VSTLive?.holding())) {
          block = player.render(n);
          clock += n;
        } else { // still filling: nothing is played, and no time goes by in the song
          if (!silent || silent[0].length !== n) silent = [new Float32Array(n), new Float32Array(n)];
          block = silent;
        }
        if (bell) {
          Atomics.add(bell, TICK, 1);
          Atomics.notify(bell, TICK);
        }
        return block;
      },
      // [[track id, samples missed]] since last asked, or null.
      late() {
        let said = null;
        for (const ring of rings.values()) {
          if (ring.late) (said || (said = [])).push([ring.id, ring.late]);
          ring.late = 0;
        }
        return said;
      },
      get lead() { return bell ? bell[LEAD] : 0; },
    };
  }

  // ------------------------------------------------------------------ a worker
  // What one worker does with the messages it gets (in order, each part optional):
  //   { sr, bell }  { add: [[key, recording]] }  { jobs: [{ number, stem, ring }] } (all of its jobs)
  //   { drop: [keys] }  { start: { epoch, at, loop } }  { pause }
  // `port.post` sends back { load, cost: [[track id, ms a block]] } about once a second.
  function serve(port, { Live, DSP, Midi }) {
    const buffers = new Map(), jobs = new Map(); // ring number -> job
    const nothing = [new Float32Array(1)];
    const store = Tape.newStore(); // recordings of the tracks this worker replays
    let sr = 48000, bell = null, epoch = 0, origin = 0, loop = null, running = false, waiting = false, busy = 0, since = 0;
    const now = () => performance.now();

    // The job's stem as a whole graph: nothing but that track, at full level.
    const graphOf = (stem) => ({
      stems: [{ ...stem, tape: undefined, gain: 1, dry: undefined, sends: undefined }], master: [], original: '$none', length: Infinity, trim: 1, wet: 1, hear: 'processed', mono: false,
    });

    function begin(job) {
      const { head } = job;
      const k = Atomics.load(head, READ);
      let at = origin + k;
      if (loop && at >= loop[1]) at = loop[0] + ((at - loop[0]) % (loop[1] - loop[0]));
      job.player = make(job, at);
      job.made = k;
      Atomics.store(head, FROM, k);
      Atomics.store(head, WRITTEN, k);
      Atomics.store(head, EPOCH, epoch);
    }

    // What plays a job from song position `at`: a player of its own, or a deck where the track
    // may be replayed from a recording (see tape.js).
    function make(job, at) {
      job.deck = !!job.stem.tape;
      let player;
      if (job.deck) {
        player = Tape.deck({
          Live, DSP, Midi, sr, at, loop, store, buffers: new Map([['$none', nothing], ...buffers]),
          tell: { capture: (piece) => port.post({ capture: piece }), mode: (id, on) => port.post({ mode: [id, on] }) },
        });
        player.set(job.stem);
      } else {
        player = Live.createPlayer(DSP, sr, Midi);
        player.add('$none', nothing);
        for (const [key, value] of buffers) player.add(key, value);
        player.start(at, loop);
        player.update(graphOf(job.stem));
      }
      return player;
    }

    // How many samples a job is short of where it should be.
    function short(job) {
      const { head } = job, read = Atomics.load(head, READ), want = Atomics.load(head, WANT);
      const lead = read + bell[LEAD] + bell[LUMP];
      return (want - lead > 0 ? want : lead) - job.made;
    }

    // The job with the least made ahead of what has been read, if any has room for more.
    function mostUrgent() {
      let best = null, least = Infinity;
      for (const job of jobs.values()) {
        if (Atomics.load(job.head, ASKED) !== epoch) continue;
        if (!job.player) begin(job);
        const ahead = job.made - Atomics.load(job.head, READ);
        if (short(job) > 0 && ahead < least) { best = job; least = ahead; }
      }
      return best;
    }

    // The next block of a job into its ring.
    function write(job) {
      const began = now();
      const block = job.player.render(BLOCK), at = job.made & (RING - 1);
      for (let c = 0; c < 2; c++) {
        // (A ring holds a whole number of blocks, but a job may start in the middle of one.)
        if (at + BLOCK <= RING) job.data[c].set(block[c], at);
        else for (let i = 0; i < BLOCK; i++) job.data[c][(at + i) & (RING - 1)] = block[c][i];
      }
      job.made += BLOCK;
      Atomics.store(job.head, WRITTEN, job.made);
      const took = now() - began;
      busy += took;
      job.took += took;
      job.blocks++;
    }

    function report() {
      const t = now();
      if (t - since < 1000) return;
      const cost = [];
      for (const job of jobs.values()) {
        if (job.blocks) cost.push([job.stem.id, job.took / job.blocks]);
        job.took = job.blocks = 0;
      }
      port.post({ load: busy / (t - since), cost });
      busy = 0;
      since = t;
    }

    // Messages are only heard between turns, so a turn is short even when there is more to do.
    const again = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    if (again) again.port1.onmessage = () => { waiting = false; pump(); };
    function pump() {
      if (waiting || !running || !bell) return;
      const tick = Atomics.load(bell, TICK);
      let job = null;
      for (let turn = 0; turn < 24; turn++) {
        job = mostUrgent();
        if (!job) break;
        write(job);
      }
      report();
      waiting = true;
      if (job && again) return void again.port2.postMessage(0);
      const nap = Atomics.waitAsync(bell, TICK, tick, 100);
      if (nap.async) nap.value.then(() => { waiting = false; pump(); });
      else if (again) again.port2.postMessage(0);
      else setTimeout(() => { waiting = false; pump(); }, 0);
    }

    return (data) => {
      if (data.sr) sr = data.sr;
      if (data.bell) bell = data.bell;
      if (data.vst) root.VSTLive.link(data.vst);
      if (data.tape) Tape.receive(store, data.tape);
      for (const [key, value] of data.add || []) {
        buffers.set(key, value);
        for (const job of jobs.values()) if (job.player) job.player.add(key, value);
      }
      if (data.jobs) {
        const kept = new Set();
        for (const { number, stem, ring } of data.jobs) {
          kept.add(number);
          let job = jobs.get(number);
          if (!job) jobs.set(number, (job = { ...views(ring), player: null, made: 0, took: 0, blocks: 0 }));
          job.stem = stem;
          if (!job.player) continue;
          // (Replaying switched on or off while playing: the other kind carries on from here.)
          if (job.deck !== !!stem.tape) {
            let at = origin + job.made;
            if (loop && at >= loop[1]) at = loop[0] + ((at - loop[0]) % (loop[1] - loop[0]));
            job.player.flush?.();
            job.player = make(job, at);
          } else if (job.deck) job.player.set(stem);
          else job.player.update(graphOf(stem));
        }
        for (const [number, job] of jobs) {
          if (kept.has(number)) continue;
          // The audio thread fades a track out of its ring: there has to be that much of it there.
          // (Not when starting afresh: the ring may be another worker's by now.)
          if (job.player && running && data.start?.epoch === epoch) while (job.made < Atomics.load(job.head, READ) + PARTING) write(job);
          job.player?.flush?.();
          jobs.delete(number);
        }
      }
      for (const key of data.drop || []) {
        buffers.delete(key);
        for (const job of jobs.values()) if (job.player) job.player.drop(key);
      }
      // Sent with every message while playing, so that a worker first needed part way through knows
      // where the song began; only a new start begins the tracks again.
      if (data.start && (data.start.epoch !== epoch || !running)) {
        ({ epoch, at: origin, loop } = data.start);
        for (const job of jobs.values()) job.player = null;
        running = true;
        busy = 0;
        since = now();
      }
      if (data.pause) {
        running = false;
        for (const job of jobs.values()) job.player?.flush?.();
      }
      pump();
    };
  }

  // ------------------------------------------------------------------ the page
  // A first guess at what a track costs, until it has been timed.
  const WEIGHT = { spectralEq: 8, spectral: 8, distort: 8, trash: 6, max: 4, maximiser: 4, reverb: 3, harmonics: 6, linear: 4, bands: 4, fshift: 3, inst: 3 };
  const guess = (stem) => {
    const weigh = (list) => list.reduce((sum, f) => sum + (f.type === 'map' ? f.nodes.reduce((s, n) => s + weigh(n.stages), 0) : WEIGHT[f.type] || 1), 0);
    return 0.005 * (1 + weigh(stem.fx) + (stem.inst ? WEIGHT.inst : 0));
  };

  // The names of the recordings a stem or a list of effects refers to.
  function named(value, into) {
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return into;
    if (value.$buf !== undefined) into.add(value.$buf);
    else if (Array.isArray(value)) for (const v of value) named(v, into);
    else for (const k in value) named(value[k], into);
    return into;
  }
  const keysOf = (stem, into = new Set()) => {
    if (!stem.inst) into.add(stem.key);
    return named(stem, into);
  };

  // `spawn(n)` makes the n'th worker, something with `post(message, transfer)` that calls
  // `heard(n, message)` with what comes back.
  function create({ size, sr, spawn }) {
    const bell = newBell();
    const workers = []; // { port, held: keys it has, jobs: [ids] }
    const jobs = new Map(); // track id -> { number, buffer, worker }
    const cost = new Map(), loads = [];
    let numbers = 0, epoch = 0, playing = false, began = null;
    let tell = null; // told of what the workers record, and which tracks they replay
    let plugins = null; // the rings of the VST devices (see vstlive.js)

    const worker = (i) => {
      if (!workers[i]) {
        workers[i] = { port: spawn(i), held: new Set() };
        workers[i].port.post({ sr, bell, ...(plugins ? { vst: plugins } : null) });
      }
      return workers[i];
    };
    const lightest = (weights) => weights.reduce((best, v, i) => (v < weights[best] ? i : best), 0);

    // Splits a plan between the workers and the audio thread. Returns what the audio thread is to be
    // told: { graph, buffers, rings: the new ones, epoch, bell }. `start` is { at, loop } when playing
    // begins (or begins again somewhere else).
    function update({ graph, buffers, tapes = [] }, start) {
      if (start) {
        epoch++;
        playing = true;
        began = { epoch, at: start.at, loop: start.loop };
        Atomics.store(bell, LEAD, Math.max(FIRST_LEAD, bell[LEAD] - 256));
      }
      // (A stem others send to is worked where they are mixed: in the audio thread.)
      const heavy = graph.stems.filter((s) => s.id !== undefined && !s.fed && (s.inst || s.fx.length));
      const rings = [], weights = Array(size).fill(0);
      const costOf = (stem) => cost.get(stem.id) || guess(stem);
      // Tracks stay where they are while playing (their echoes are there); a start deals them afresh.
      if (start) for (const job of jobs.values()) { job.was = job.worker; job.worker = -1; }
      const ids = new Set(heavy.map((s) => s.id));
      for (const id of jobs.keys()) if (!ids.has(id)) jobs.delete(id);
      for (const stem of heavy) {
        const job = jobs.get(stem.id);
        if (job && job.worker >= 0) weights[job.worker] += costOf(stem);
      }
      for (const stem of [...heavy].sort((a, b) => costOf(b) - costOf(a))) {
        let job = jobs.get(stem.id);
        if (!job) {
          jobs.set(stem.id, (job = { number: ++numbers, buffer: new SharedArrayBuffer(ringBytes()), worker: -1 }));
          job.fresh = true;
        }
        if (job.worker < 0) {
          job.worker = lightest(weights);
          weights[job.worker] += costOf(stem);
          // A track that moves gets a new ring: two workers must never write in one.
          if (job.was !== undefined && job.was >= 0 && job.was !== job.worker) Object.assign(job, { number: ++numbers, buffer: new SharedArrayBuffer(ringBytes()) });
        }
        // (On a start, all are sent: a new audio node has none of them.)
        if (job.fresh || start) rings.push([job.number, stem.id, job.buffer]);
        job.fresh = false;
        job.was = undefined;
      }
      // Each worker is sent its jobs and the recordings they need that it hasn't got.
      for (let i = 0; i < size; i++) {
        const mine = heavy.filter((s) => jobs.get(s.id).worker === i);
        if (!mine.length && !workers[i]) continue;
        const to = worker(i);
        const need = new Set();
        for (const stem of mine) keysOf(stem, need);
        const add = [...need].filter((key) => !to.held.has(key) && buffers.has(key)).map((key) => [key, buffers.get(key)]);
        const drop = [...to.held].filter((key) => !need.has(key));
        add.forEach(([key]) => to.held.add(key));
        drop.forEach((key) => to.held.delete(key));
        const tape = tapes.filter((t) => mine.some((s) => s.id === t.id));
        to.port.post({
          add, drop, start: playing ? began : undefined, ...(tape.length ? { tape } : null),
          jobs: mine.map((stem) => ({ number: jobs.get(stem.id).number, stem, ring: jobs.get(stem.id).buffer })),
        });
        to.jobs = mine.length;
      }
      // What is left for the audio thread.
      const here = new Set([graph.original]);
      const stems = graph.stems.map((s) => {
        const job = s.id !== undefined && jobs.get(s.id);
        if (job) return { id: s.id, ring: job.number, gain: s.gain, fx: [], dry: s.dry, sends: s.sends };
        keysOf(s, here);
        return s;
      });
      named(graph.master, here);
      return {
        graph: { ...graph, stems }, buffers: new Map([...buffers].filter(([key]) => here.has(key))),
        rings, epoch, bell,
      };
    }

    return {
      update,
      vst(links) {
        plugins = links;
        for (const w of workers) if (w) w.port.post({ vst: links });
      },
      pause() {
        playing = false;
        for (const w of workers) if (w) w.port.post({ pause: true });
      },
      listen(to) { tell = to; },
      // Recordings (see tape.js) to the workers that play those tracks.
      tape(list) {
        for (const entry of list) {
          const job = jobs.get(entry.id);
          if (job && workers[job.worker]) workers[job.worker].port.post({ tape: [entry] });
        }
      },
      heard(i, data) {
        if (data.capture) return void tell?.capture(data.capture);
        if (data.mode) return void tell?.mode(...data.mode);
        loads[i] = data.load;
        for (const [id, ms] of data.cost) cost.set(id, ms);
      },
      close() {
        playing = false;
        for (const w of workers) if (w) w.port.end?.();
      },
      // How many workers are playing tracks now.
      work: () => (playing ? workers.reduce((sum, w, i) => sum + ((w && w.jobs && loads[i]) || 0), 0) : 0),
      busy: () => (playing ? workers.filter((w) => w && w.jobs).length : 0),
      // The busiest worker's share of its time, or 0.
      load: () => (playing ? Math.max(0, ...workers.map((w, i) => (w && w.jobs && loads[i]) || 0)) : 0),
      get lead() { return bell[LEAD]; },
    };
  }

  const api = { RING, FIRST_LEAD, ringBytes, views, newBell, host, serve, create, keysOf };
  api.source = String(poolModule); // for the audio thread and the workers
  if (typeof module !== 'undefined') module.exports = api;
  else root.Pool = api;
})(this);
