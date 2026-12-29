// VST plugins that play as the song plays, through vsthost/vsthost.py.
//
// An audio thread can't open a connection, so a bridge worker does. Each device in a chain has a
// piece of shared memory with a ring going to the plugin and one coming back. The stage in the chain
// (in the audio thread or a sound worker) reads its input early, by the plugin's own delay plus a
// margin for the round trip, writes it to the first ring, and takes the answer from the second when
// the time comes. So the delay is made up for like any other look-ahead: tracks stay in time, and a
// knob of the plugin is heard about that much later.
//
// If the answer isn't there (the program has stopped, say) the sound passes through unchanged.
//
// `stage`, `link` and `holding` are for the threads that play; the rest is for the page.
(function vstLiveModule(root) {
  'use strict';

  const SIZE = 1 << 17; // samples in a ring (2.7 s at 48 kHz)
  const MASK = SIZE - 1;
  const BLOCK = 128;
  const HEAD = 8; // numbers in a ring's header
  const GEN = 0; // the stage counts its starts
  const IN = 1; // samples the stage has written, of this start
  const OUTGEN = 2; // the start the answers belong to
  const OUT = 3; // samples the bridge has written
  const STATE = 4; // 0 not ready yet, 1 ready, 2 gone
  const DRY = 5; // samples passed through because no answer was in time
  const READY = 1, GONE = 2;
  // How early the input is read, beyond the plugin's own delay. A sound worker can wait for a late
  // answer and runs ahead anyway; the audio thread can't, and is called in bursts.
  const WORKER_MARGIN = 384, AUDIO_MARGIN = 1024;
  const FADE = 256; // between the plugin's sound and the sound passed through
  const WAIT = 200; // ms a sound worker waits for an answer before going on without it

  const ringBytes = () => HEAD * 4 + 4 * SIZE * 4;
  const views = (buffer) => ({
    head: new Int32Array(buffer, 0, HEAD),
    in: [0, 1].map((c) => new Float32Array(buffer, HEAD * 4 + c * SIZE * 4, SIZE)),
    out: [2, 3].map((c) => new Float32Array(buffer, HEAD * 4 + c * SIZE * 4, SIZE)),
  });

  // ------------------------------------------------------------------ the threads that play
  const canWait = typeof root.WorkerGlobalScope === 'function';
  const margin = canWait ? WORKER_MARGIN : AUDIO_MARGIN;
  const links = new Map(); // device id -> its rings
  const starting = new Set(); // stages in the audio thread still waiting for their first answer
  let bell = null; // rung when there is something for the bridge

  function link({ bell: shared, list }) {
    bell = new Int32Array(shared);
    const kept = new Set();
    for (const [slot, buffer] of list) {
      kept.add(slot);
      if (links.get(slot)?.buffer !== buffer) links.set(slot, { buffer, ...views(buffer) });
    }
    for (const slot of links.keys()) if (!kept.has(slot)) links.delete(slot);
  }

  // Whether the start of playback should wait a moment longer.
  function holding() {
    for (const ready of starting) if (ready()) starting.delete(ready);
    return starting.size > 0;
  }

  // The stage for one device. `pull(n)` gives its input; `spec` is { slot, latency }.
  function stage(pull, spec) {
    let at = null, gen = 0, fed = 0, given = 0, wet = null, stuck = false, out = null;
    const ahead = spec.latency + margin;

    const feed = (until) => {
      const { head } = at;
      while (fed < until) {
        const block = pull(BLOCK);
        for (let c = 0; c < 2; c++) for (let i = 0, from = block[c], to = at.in[c]; i < BLOCK; i++) to[(fed + i) & MASK] = from[i];
        fed += BLOCK;
        Atomics.store(head, IN, fed);
      }
      Atomics.add(bell, 0, 1);
      Atomics.notify(bell, 0);
    };
    const answered = (until) => Atomics.load(at.head, OUTGEN) === gen && Atomics.load(at.head, OUT) >= until;

    // Takes the device's rings once they are there.
    const begin = () => {
      at = links.get(spec.slot) || null;
      if (!at) return false;
      // (The count goes to nothing before the start is named, so the bridge never reads an old one.)
      Atomics.store(at.head, IN, 0);
      gen = Atomics.add(at.head, GEN, 1) + 1;
      return true;
    };

    return {
      set() {
        if (at || !begin()) return;
        // In the audio thread the input is sent off now, so the answer is there for the first block.
        // A plugin still loading is given the same short while.
        if (!canWait && Atomics.load(at.head, STATE) !== GONE) {
          feed(ahead + BLOCK);
          // (All of what was sent off: the sound card asks for several blocks at once as it starts.)
          const mine = at, my = gen, all = fed - spec.latency;
          starting.add(() => Atomics.load(mine.head, GEN) !== my || Atomics.load(mine.head, STATE) === GONE || answered(all));
        }
      },
      pull(n) {
        // No rings, or another stage has taken them over (this one is being faded out): pass the
        // sound through, and leave the rings alone.
        if ((!at && !(given === 0 && fed === 0 && begin())) || Atomics.load(at.head, GEN) !== gen) {
          given += n;
          return pull(n);
        }
        feed(given + n + ahead);
        const { head } = at, need = given + n;
        // (At the start a plugin still loading is waited for too.)
        const due = () => { const s = Atomics.load(head, STATE); return s === READY || (s !== GONE && given === 0); };
        if (canWait && !stuck && !answered(need) && due()) {
          const until = performance.now() + WAIT;
          while (!answered(need) && due() && performance.now() < until) {
            const now = Atomics.load(head, OUT);
            if (!answered(need)) Atomics.wait(head, OUT, now, 5);
          }
          stuck = !answered(need); // then don't wait again until it has caught up
        }
        const ok = answered(need);
        if (ok) stuck = false;
        else if (Atomics.load(head, STATE) === READY) Atomics.add(head, DRY, n);
        if (wet === null) wet = ok ? 1 : 0;
        if (!out || out[0].length !== n) out = [new Float32Array(n), new Float32Array(n)];
        let w = ok ? wet : 0;
        for (let i = 0; i < n; i++) {
          if (ok && w < 1) w = Math.min(1, w + 1 / FADE);
          const k = (given + i) & MASK;
          for (let c = 0; c < 2; c++) {
            const dry = at.in[c][k];
            out[c][i] = ok ? dry + (at.out[c][k] - dry) * w : dry;
          }
        }
        wet = w;
        given += n;
        return out;
      },
    };
  }

  // ------------------------------------------------------------------ the bridge worker
  // Messages in: { bell }, { open: { slot, sab, id, params, sr } }, { params: { slot, params } },
  // { close: slot }, { editor: slot }. Out: { opened, latency }, { error, message }, { values },
  // { closed }, { up: true | false }, { trip: ms }.
  function bridge(address) {
    const slots = new Map(); // device id -> { number, ... }
    const byNumber = new Map();
    let socket = null, up = false, numbers = 0, shared = null, trips = [], since = 0;
    const tell = (slot, message) => { if (up) socket.send(JSON.stringify({ ...message, slot: slot.number })); };

    const state = (slot, value) => {
      Atomics.store(slot.head, STATE, value);
      Atomics.notify(slot.head, OUT);
    };
    const open = (slot) => {
      slot.gen = -1;
      slot.ready = false;
      tell(slot, { op: 'open', id: slot.id, params: slot.params, sr: slot.sr });
    };

    function connect() {
      socket = new WebSocket(address);
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => { up = true; postMessage({ up: true }); for (const slot of slots.values()) open(slot); };
      socket.onclose = () => {
        up = false;
        for (const slot of slots.values()) { slot.ready = false; state(slot, 2); }
        postMessage({ up: false });
        setTimeout(connect, 2000);
      };
      socket.onmessage = ({ data }) => {
        if (typeof data !== 'string') return void answer(data);
        const message = JSON.parse(data), slot = byNumber.get(message.slot);
        if (!slot) return;
        if (message.op === 'opened') {
          slot.ready = true;
          slot.gen = -1;
          state(slot, READY);
          postMessage({ opened: slot.key, latency: message.latency });
          pump();
        } else if (message.op === 'latency') postMessage({ opened: slot.key, latency: message.latency });
        else if (message.op === 'error') {
          slot.ready = false;
          state(slot, 2);
          postMessage({ error: slot.key, message: message.error });
        } else if (message.op === 'complaint') postMessage({ complaint: slot.key, message: message.error });
        else if (message.op === 'values') postMessage({ values: slot.key, params: message.params });
        else if (message.op === 'closed') postMessage({ closed: slot.key, params: message.params, message: message.error });
      };
    }

    function answer(data) {
      const [number, gen, frames] = new Uint32Array(data, 0, 3), slot = byNumber.get(number);
      if (!slot || gen !== slot.gen) return;
      for (let c = 0; c < 2; c++) {
        const from = new Float32Array(data, 12 + c * frames * 4, frames), to = slot.out[c];
        for (let i = 0; i < frames; i++) to[(slot.got + i) & MASK] = from[i];
      }
      slot.got += frames;
      Atomics.store(slot.head, OUT, slot.got);
      Atomics.store(slot.head, OUTGEN, gen);
      Atomics.notify(slot.head, OUT);
      // How long the oldest block still waited for took to come back.
      while (slot.times.length && slot.times[0][0] <= slot.got) trips.push(performance.now() - slot.times.shift()[1]);
      if (performance.now() - since > 1000 && trips.length) {
        trips.sort((a, b) => a - b);
        postMessage({ trip: { median: trips[trips.length >> 1], worst: trips[trips.length - 1], count: trips.length } });
        trips = [];
        since = performance.now();
      }
    }

    // Sends off whatever the stages have written since last time.
    function pump() {
      if (!up || socket.bufferedAmount > 1 << 22) return;
      for (const slot of slots.values()) {
        if (!slot.ready) continue;
        const gen = Atomics.load(slot.head, GEN);
        let written = Atomics.load(slot.head, IN);
        if (!gen) continue;
        if (gen !== slot.gen) {
          slot.gen = gen;
          // (What fell out of the ring while the plugin was loading is left out.)
          slot.sent = slot.got = written > SIZE / 2 ? written - SIZE / 4 : 0;
          slot.times = [];
          Atomics.store(slot.head, OUT, slot.got);
        }
        while (written > slot.sent) {
          const frames = Math.min(4096, written - slot.sent);
          const message = new ArrayBuffer(12 + frames * 8);
          new Uint32Array(message, 0, 3).set([slot.number, gen, frames]);
          for (let c = 0; c < 2; c++) {
            const to = new Float32Array(message, 12 + c * frames * 4, frames), from = slot.in[c];
            for (let i = 0; i < frames; i++) to[i] = from[(slot.sent + i) & MASK];
          }
          socket.send(message);
          slot.sent += frames;
          if (slot.times.length < 64) slot.times.push([slot.sent, performance.now()]);
        }
      }
    }

    function listen() {
      const seen = Atomics.load(shared, 0);
      pump();
      const nap = Atomics.waitAsync(shared, 0, seen, 100);
      if (nap.async) nap.value.then(listen);
      else setTimeout(listen, 0);
    }

    onmessage = ({ data }) => {
      if (data.bell) { shared = new Int32Array(data.bell); connect(); listen(); }
      if (data.open) {
        const { slot: key, sab, id, params, sr } = data.open;
        const slot = { key, id, params, sr, number: ++numbers, ...views(sab), sent: 0, got: 0, gen: -1, ready: false, times: [] };
        slots.set(key, slot);
        byNumber.set(slot.number, slot);
        open(slot);
      }
      if (data.params) {
        const slot = slots.get(data.params.slot);
        if (slot) { slot.params = data.params.params; tell(slot, { op: 'params', params: slot.params }); }
      }
      if (data.editor !== undefined) {
        const slot = slots.get(data.editor);
        if (slot?.ready) tell(slot, { op: 'editor' });
        else postMessage({ closed: data.editor, message: 'The plugin is not ready.' });
      }
      if (data.close !== undefined) {
        const slot = slots.get(data.close);
        if (!slot) return;
        tell(slot, { op: 'close' });
        state(slot, 2);
        slots.delete(data.close);
        byNumber.delete(slot.number);
      }
    };
  }

  // ------------------------------------------------------------------ the page
  const devices = new Map(); // device id -> { id (plugin), sr, buffer, params (as text), latency, error }
  const latencies = new Map(); // plugin id -> its own delay in samples
  const editors = new Map(); // device id -> { moved, done, fail }
  let worker = null, bellBuffer = null, available = null, up = false;
  let changed = () => {}, say = () => {};
  const listening = { trip: null };

  // Sharing memory with the audio takes an isolated page, which the helper's address gives.
  const possible = () => !!root.document && root.crossOriginIsolated === true && typeof root.SharedArrayBuffer === 'function'
    && typeof root.Worker === 'function' && !!root.location && /^https?:/.test(root.location.protocol);

  function start() {
    if (worker) return;
    bellBuffer = new SharedArrayBuffer(4);
    const code = `const SIZE=${SIZE},MASK=${MASK},HEAD=${HEAD},GEN=${GEN},IN=${IN},OUTGEN=${OUTGEN},OUT=${OUT},STATE=${STATE},READY=${READY};\n`
      + `const views=${views};\n(${bridge})(${JSON.stringify(`${root.location.origin.replace(/^http/, 'ws')}/vst/stream`)});`;
    worker = new root.Worker(root.URL.createObjectURL(new root.Blob([code], { type: 'text/javascript' })));
    worker.onmessage = ({ data }) => heard(data);
    worker.postMessage({ bell: bellBuffer });
  }

  function heard(data) {
    if (data.up !== undefined) {
      if (up && !data.up) say('The VST host has stopped: VST devices are passing the sound through.');
      up = data.up;
    } else if (data.opened !== undefined) {
      const device = devices.get(data.opened);
      if (!device) return;
      const was = latencies.get(device.id) || 0;
      device.latency = data.latency;
      device.error = null;
      latencies.set(device.id, data.latency);
      if (was !== data.latency) changed();
    } else if (data.error !== undefined || data.complaint !== undefined) {
      const device = devices.get(data.error ?? data.complaint);
      if (device && data.error !== undefined) device.error = data.message;
      say(`VST: ${data.message}`);
    } else if (data.values !== undefined) editors.get(data.values)?.moved(data.params);
    else if (data.closed !== undefined) {
      const editor = editors.get(data.closed);
      editors.delete(data.closed);
      if (!editor) return;
      if (data.message) editor.fail(new Error(data.message));
      else editor.done(data.params);
    } else if (data.trip) listening.trip = data.trip;
  }

  const stable = (values) => JSON.stringify(Object.keys(values).sort().map((k) => [k, values[k]]));

  // The devices in the project, as they are now: [{ slot, id (of the plugin), params }].
  function sync(list, sr) {
    if (!possible()) return;
    if (!list.length && !devices.size) return;
    if (available === null) {
      available = false;
      // (Not the helper's page: asked again in a while, in case it is started.)
      root.VST.list().then(() => { available = true; changed(); }, () => { setTimeout(() => { available = null; }, 5000); });
      return;
    }
    if (!available) return;
    start();
    const kept = new Set();
    for (const { slot, id, params } of list) {
      kept.add(slot);
      const text = stable(params);
      let device = devices.get(slot);
      if (device && (device.id !== id || device.sr !== sr)) { worker.postMessage({ close: slot }); device = null; }
      if (!device) {
        devices.set(slot, (device = { id, sr, buffer: new SharedArrayBuffer(ringBytes()), params: text, latency: 0, error: null }));
        worker.postMessage({ open: { slot, sab: device.buffer, id, params, sr } });
      } else if (device.params !== text) {
        device.params = text;
        worker.postMessage({ params: { slot, params } });
      }
    }
    for (const slot of devices.keys()) {
      if (!kept.has(slot)) { worker.postMessage({ close: slot }); devices.delete(slot); }
    }
  }

  const api = {
    link, holding, stage, margin, ringBytes, views,
    // For the page.
    sync,
    possible: () => possible() && available === true,
    listen(onChange, onMessage) { changed = onChange; say = onMessage; },
    // What the player is told for a device with plugin settings `p`, or null if it can't play live.
    live: (p) => (available ? { type: 'vst', plugin: p.id, latency: latencies.get(p.id) || 0 } : null),
    links: () => (worker ? { bell: bellBuffer, list: [...devices].map(([slot, d]) => [slot, d.buffer]) } : null),
    has: (slot) => up && devices.has(slot),
    // Whether the device's plugin has loaded and is playing.
    ready: (slot) => up && devices.has(slot) && Atomics.load(views(devices.get(slot).buffer).head, STATE) === READY,
    // Settings the plugin has already (changed in its window): noted, so they aren't sent back to it.
    adopt(slot, values) { const device = devices.get(slot); if (device) device.params = stable(values); },
    status: (slot) => (devices.has(slot) && !up ? 'The VST host is not running: the sound passes through.' : devices.get(slot)?.error || ''),
    // Opens the device's own window; `moved(values)` as things are changed in it. Resolves to the values.
    editor: (slot, moved) => new Promise((done, fail) => {
      editors.set(slot, { moved, done, fail });
      worker.postMessage({ editor: slot });
    }),
    // For measuring: the round trip to the helper, and how much was passed through for want of an answer.
    stats: () => ({ trip: listening.trip, dry: [...devices].map(([slot, d]) => [slot, Atomics.load(views(d.buffer).head, DRY), Array.from(views(d.buffer).head)]) }),
  };
  api.source = String(vstLiveModule); // for the audio thread and the sound workers
  if (typeof module !== 'undefined') module.exports = api;
  else root.VSTLive = api;
})(this);
