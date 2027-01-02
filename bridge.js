// The session as readable JSON: "Export JSON" and "Import JSON" (they work anywhere), and, when the
// page is served by bridge/bridge.py, a live link to bridge/session/session.json: an edit made to
// that file is applied to the open page without a reload, and what is changed in the page is written
// back to it. Without the bridge nothing here does anything until a button is pressed.
// See bridge/CLAUDE_SESSIONS.md.
'use strict';

(function bridgeModule(root) {
  const FORMAT = 'transient-phase-session';
  const HELP = 'How to edit this file: bridge/CLAUDE_SESSIONS.md. Leave "rev" as you found it.';
  const TYPES = { f32: 'Float32Array', f64: 'Float64Array', i32: 'Int32Array', u32: 'Uint32Array', i16: 'Int16Array', u16: 'Uint16Array', i8: 'Int8Array', u8: 'Uint8Array', c8: 'Uint8ClampedArray' };
  const SHORT = Object.fromEntries(Object.entries(TYPES).map(([short, name]) => [name, short]));
  const LONG_LIST = 512; // a plain list of numbers longer than this is kept aside, as audio is
  // Controls that only say what is on screen (or are kept elsewhere in the file).
  const VIEW_ONLY = /^(bpm$|beatOffset$|bpmTop$|scroll$|demoList$|files$|sceneFile$|jsonFile$|roll|band|curve|gate|spec(Block|Peak)$|eqAll$|eqLinear$|gramOn$|replay)/;

  // --------------------------------------------------------------- recordings, kept aside

  function hashBytes(bytes) {
    let a = 0x811c9dc5, b = 0x01000193;
    const words = bytes.byteOffset % 4 ? 0 : bytes.byteLength >> 2;
    const w = words ? new Uint32Array(bytes.buffer, bytes.byteOffset, words) : [];
    for (let i = 0; i < words; i++) { a = Math.imul(a ^ w[i], 16777619); b = Math.imul(b ^ ((w[i] << 13) | (w[i] >>> 19)), 0x85ebca6b); }
    for (let i = words * 4; i < bytes.byteLength; i++) { a = Math.imul(a ^ bytes[i], 16777619); b = Math.imul(b ^ bytes[i], 0x85ebca6b); }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  }
  const bytesOf = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

  // Names each typed array by what is in it, and remembers it, so the same name gives the same array
  // back (the page tells one recording from another by which array it is).
  function makeStore() {
    const names = new WeakMap(), arrays = new Map();
    return {
      name(a) {
        let id = names.get(a);
        if (!id) {
          const type = a.constructor.name;
          if (!SHORT[type]) throw new Error(`Cannot keep a ${type}.`);
          id = `${SHORT[type]}-${a.length}-${hashBytes(bytesOf(a))}`;
          names.set(a, id);
        }
        if (!arrays.has(id)) arrays.set(id, a);
        return id;
      },
      get: (id) => arrays.get(id),
      has: (id) => arrays.has(id),
      // The array back from its name and its bytes.
      add(id, bytes) {
        if (arrays.has(id)) return arrays.get(id);
        const m = /^([a-z0-9]+)-(\d+)-[0-9a-f]{16}$/.exec(id), Type = m && root[TYPES[m[1]]] || (m && globalThis[TYPES[m[1]]]);
        if (!Type || bytes.byteLength !== Number(m[2]) * Type.BYTES_PER_ELEMENT) throw new Error(`The audio ${id} is damaged.`);
        const copy = bytes.slice(); // (its own buffer, lined up)
        const a = new Type(copy.buffer, 0, Number(m[2]));
        names.set(a, id);
        arrays.set(id, a);
        return a;
      },
    };
  }

  const isNumbers = (v) => v.length > LONG_LIST && v.every((x) => typeof x === 'number' && Number.isFinite(x));

  function encode(v, store) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : { $num: String(v) };
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return { $audio: store.name(v) };
    if (Array.isArray(v)) return isNumbers(v) ? { $list: store.name(Float64Array.from(v)) } : v.map((x) => encode(x, store));
    const out = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined && typeof x !== 'function') out[k] = encode(x, store);
    return out;
  }

  function decode(v, store) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x) => decode(x, store));
    if (typeof v.$num === 'string') return Number(v.$num);
    const id = v.$audio || v.$list;
    if (id) {
      const a = store.get(id);
      if (!a) throw new Error(`There is no audio called ${id}. Use only names already in the file.`);
      return v.$list ? Array.from(a) : a;
    }
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = decode(x, store);
    return out;
  }

  // Every recording a document points at.
  function references(v, found = new Set()) {
    if (v && typeof v === 'object') {
      const id = v.$audio || v.$list;
      if (typeof id === 'string') found.add(id);
      else for (const x of Object.values(v)) references(x, found);
    }
    return found;
  }

  // ------------------------------------------------------------------- the document

  // From the snapshot persist.js takes (with each track's `audio_` and `clipList`) to what is written.
  function toDoc(snap, store, rev = 0) {
    const controls = Object.fromEntries(Object.entries(snap.controls || {}).filter(([id]) => !VIEW_ONLY.test(id)));
    const bpm = Number(snap.controls?.bpm) || 120, beatOffset = Number(snap.controls?.beatOffset) || 0;
    const sr = snap.sr || 48000, beat = (60 / bpm) * sr;
    const loopBeats = snap.loop ? snap.loop.map((at) => Math.round(((at - beatOffset * sr) / beat) * 1e6) / 1e6) : null;
    const tracks = snap.tracks.map((t) => {
      const { id, name, midi, instrument, audio_, clipList, audioId, notes, fx, ...rest } = t;
      return encode({
        id, name, ...(midi ? { midi, instrument } : {}), ...rest, fx: fx || [],
        ...(midi ? { notes: notes || [] } : { audio: audio_ || [], ...(clipList ? { clips: clipList } : {}) }),
      }, store);
    });
    return {
      format: FORMAT, rev, help: HELP,
      bpm, beatOffset, loopBeats, sr, mode: snap.mode || 'single', reference: snap.reference || 0, hear: snap.hear || 'processed',
      tracks,
      master: encode({ fx: snap.masterFx || [], modulators: snap.masterMods || [], modLinks: snap.masterLinks || [], eq: { bands: snap.masterEq?.bands || [], linear: !!snap.masterEq?.linear, ...(snap.masterEq?.off ? { off: true } : {}) } }, store),
      macros: encode(snap.macros || [], store),
      regions: encode(snap.regions || [], store),
      ignored: encode(snap.ignored || [], store),
      controls,
    };
  }

  function fromDoc(doc, store) {
    if (!doc || typeof doc !== 'object' || doc.format !== FORMAT) throw new Error(`This is not a session file ("format" should be "${FORMAT}").`);
    if (!Array.isArray(doc.tracks)) throw new Error('"tracks" should be a list.');
    const bpm = Number(doc.bpm ?? 120), beatOffset = Number(doc.beatOffset ?? 0), sr = Number(doc.sr) || 48000;
    if (!(bpm >= 30 && bpm <= 300)) throw new Error('"bpm" should be a number from 30 to 300.');
    if (!(beatOffset >= 0)) throw new Error('"beatOffset" should be a number of seconds, 0 or more.');
    const beat = (60 / bpm) * sr;
    let loop = null;
    if (doc.loopBeats) {
      const [a, b] = doc.loopBeats.map(Number);
      if (!(b > a)) throw new Error('"loopBeats" should be [start, end] with end after start, or null.');
      loop = [a, b].map((at) => Math.max(0, Math.round(beatOffset * sr + at * beat)));
    }
    const master = decode(doc.master || {}, store);
    const tracks = doc.tracks.map((t, i) => {
      if (!t || typeof t !== 'object') throw new Error(`tracks[${i}] should be an object.`);
      const { audio, clips, ...rest } = decode(t, store);
      return rest.midi ? rest : { ...rest, audio_: audio || [], ...(clips ? { clipList: clips } : {}) };
    });
    return {
      version: 1, sr, mode: doc.mode === 'multi' ? 'multi' : 'single', reference: Number(doc.reference) || 0, hear: doc.hear || 'processed', loop,
      controls: { ...(doc.controls || {}), bpm: String(bpm), beatOffset: String(beatOffset) },
      tracks, masterFx: master.fx || [], masterMods: master.modulators || [], masterLinks: master.modLinks || [],
      masterEq: { bands: master.eq?.bands || [], linear: !!master.eq?.linear, off: !!master.eq?.off },
      macros: decode(doc.macros || [], store), regions: decode(doc.regions || [], store), ignored: decode(doc.ignored || [], store),
    };
  }

  // --------------------------------------------------------- checking and filling in

  // Checks a decoded session, fills in what was left out (ids, default settings), and throws with a
  // message naming the place if it can't be applied. `env`: { FX, MODULES, instruments, newId, modKinds }.
  // Returns the warnings.
  function tidy(snap, env) {
    const warnings = [];
    const fail = (where, what) => { throw new Error(`${where}: ${what}`); };
    const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    const list = (v, where) => { if (!Array.isArray(v)) fail(where, 'should be a list'); return v; };
    const number = (v, where) => { if (typeof v !== 'number' || Number.isNaN(v)) fail(where, `should be a number, not ${JSON.stringify(v)}`); };
    const fxIds = new Set(), added = new Set();

    function patch(p, where) {
      if (!object(p)) fail(where, 'should be an object with "modules" and "cables"');
      const ids = new Map();
      list(p.modules, `${where}.modules`).forEach((m, i) => {
        const at = `${where}.modules[${i}]`;
        if (!object(m) || !env.MODULES[m.type]) fail(at, `there is no module type ${JSON.stringify(m && m.type)}`);
        if (typeof m.id !== 'string' || !m.id) fail(at, 'needs an "id" (a short string)');
        if (ids.has(m.id)) fail(at, `the id "${m.id}" is used twice`);
        ids.set(m.id, m);
        m.params = m.params || {};
        if (typeof m.x !== 'number') m.x = 20 + 230 * (i % 5);
        if (typeof m.y !== 'number') m.y = 20 + 320 * Math.floor(i / 5);
        for (const c of env.MODULES[m.type].params) {
          const v = m.params[c.key];
          if (v === undefined || c.tracks) continue;
          number(v, `${at}.params.${c.key}`);
          if (v < c.min || v > c.max) warnings.push(`${at}.params.${c.key} is ${v}, outside ${c.min} to ${c.max}`);
        }
      });
      p.cables = p.cables || [];
      list(p.cables, `${where}.cables`).forEach((c, i) => {
        const at = `${where}.cables[${i}]`;
        if (!object(c) || !Array.isArray(c.from) || !Array.isArray(c.to)) fail(at, 'should be {"from": [moduleId, output], "to": [moduleId, input]}');
        const from = ids.get(c.from[0]), to = ids.get(c.to[0]);
        if (!from) fail(at, `no module "${c.from[0]}"`);
        if (!to) fail(at, `no module "${c.to[0]}"`);
        const outputs = env.MODULES[from.type].outputs, def = env.MODULES[to.type];
        if (typeof c.from[1] === 'string') c.from = [c.from[0], outputs.indexOf(c.from[1])];
        if (!(c.from[1] >= 0 && c.from[1] < outputs.length)) fail(at, `${from.type} has outputs 0 to ${outputs.length - 1} (${outputs.join(', ')})`);
        // A number is an input socket; a name is a knob of the module, turned by the cable.
        if (typeof c.to[1] === 'string') {
          if (!def.params.some((k) => k.key === c.to[1] && !k.names)) fail(at, `${to.type} has no knob "${c.to[1]}" (input sockets are numbers)`);
        } else if (!(c.to[1] >= 0 && c.to[1] < def.inputs.length)) fail(at, `${to.type} has inputs 0 to ${def.inputs.length - 1}`);
      });
      p.macros = p.macros || [0, 0, 0, 0];
      p.quality = p.quality || 4;
      p.id = p.id || env.newId();
    }
    // (A patch on its own, as the patch screen pastes one.)
    if (env.onlyPatch) { patch(snap, 'patch'); return warnings; }

    function chain(fx, where) {
      list(fx, where).forEach((f, i) => {
        const at = `${where}[${i}]`;
        if (!object(f) || !env.FX[f.type]) fail(at, `there is no effect type ${JSON.stringify(f && f.type)}`);
        const def = env.FX[f.type];
        if (!f.id || fxIds.has(f.id)) { f.id = env.newId(); added.add(f); }
        fxIds.add(f.id);
        f.on = f.on !== false;
        const given = f.params || {};
        if (!object(given)) fail(`${at}.params`, 'should be an object');
        const start = def.params ? def.params() : Object.fromEntries(def.controls.map((c) => [c[0], c[5]]));
        f.params = { ...start, ...given };
        for (const [key, , min, max] of def.controls) {
          const v = f.params[key];
          if (v === undefined || typeof v === 'boolean') continue;
          number(v, `${at}.params.${key}`);
          if (v < min || v > max) warnings.push(`${at}.params.${key} is ${v}, outside ${min} to ${max}`);
        }
        if (f.type === 'patch') patch(f.params.patch, `${at}.params.patch`);
        // An LFO or follower on one setting (modulation.js): the rest of it is filled in.
        if (f.mods) f.mods = list(f.mods, `${at}.mods`).map((m, j) => {
          if (m.kind === 'notes') return m; // (made by the page)
          const c = def.controls.find((x) => x[0] === m.key), kind = (env.modKinds || {})[m.kind];
          if (!c) fail(`${at}.mods[${j}]`, `${f.type} has no setting "${m.key}"`);
          if (env.modKinds && !kind) fail(`${at}.mods[${j}].kind`, `should be one of ${Object.keys(env.modKinds).join(', ')}`);
          const [, label, min, max, step] = c, lo = m.min ?? min, hi = m.max ?? max;
          return { label, on: true, invert: false, min: lo, max: hi, step, log: lo > 0 && hi / lo >= 50, ...kind, ...m };
        });
        if (f.auto) list(f.auto, `${at}.auto`).forEach((a, j) => {
          const c = def.controls.find((x) => x[0] === a.key);
          // A setting that isn't one of the listed controls is a path into the params, and carries its own range.
          if (!c && !(typeof a.key === 'string' && typeof a.min === 'number' && typeof a.max === 'number')) fail(`${at}.auto[${j}]`, `${f.type} has no setting "${a.key}"`);
          if (c) Object.assign(a, { label: a.label ?? c[1], min: a.min ?? c[2], max: a.max ?? c[3], step: a.step ?? c[4], unit: a.unit ?? c[6] });
          list(a.points, `${at}.auto[${j}].points`).forEach((p) => { if (!Array.isArray(p) || !(p[0] >= 0) || !(p[1] >= 0 && p[1] <= 1)) fail(`${at}.auto[${j}].points`, 'each is [sample, value from 0 to 1]'); });
          a.points.sort((x, y) => x[0] - y[0]);
        });
      });
    }

    let top = Math.max(0, ...snap.tracks.map((t) => (Number.isInteger(t.id) ? t.id : 0)));
    const ids = new Set();
    snap.tracks.forEach((t, i) => {
      const where = `tracks[${i}]`;
      if (!Number.isInteger(t.id) || t.id < 1 || ids.has(t.id)) t.id = ++top;
      ids.add(t.id);
      t.name = String(t.name ?? `Track ${t.id}`);
      t.gain = t.gain ?? 1;
      number(t.gain, `${where}.gain`);
      t.mute = !!t.mute;
      t.solo = !!t.solo;
      t.invert = !!t.invert;
      t.offset = t.offset ?? 0;
      if (!Number.isInteger(t.offset)) fail(`${where}.offset`, 'should be a whole number of samples');
      t.fx = t.fx || [];
      chain(t.fx, `${where}.fx`);
      // On a wired chain (the chain map), an effect just added goes last, before the output.
      if (t.wires) for (const f of t.fx.filter((x) => added.has(x))) {
        t.wires.filter((w) => w.to === 'out').forEach((w) => { w.to = f.id; });
        t.wires.push({ from: f.id, to: 'out', level: 0 });
      }
      for (const [key, sub] of Object.entries(t.subs || {})) chain((sub.fx = sub.fx || []), `${where}.subs.${key}.fx`);
      if (t.midi) {
        t.instrument = t.instrument || 'Drum kit';
        if (!env.instruments.includes(t.instrument)) fail(`${where}.instrument`, `there is no instrument "${t.instrument}"`);
        t.notes = t.notes || [];
        list(t.notes, `${where}.notes`).forEach((n, j) => {
          if (!object(n) || !(n.pitch >= 0 && n.pitch <= 127) || !(n.start >= 0) || !(n.length > 0)) fail(`${where}.notes[${j}]`, 'needs "pitch" (0 to 127), "start" (beats, 0 or more) and "length" (beats, more than 0)');
        });
        if (t.patch) patch(t.patch, `${where}.patch`);
      } else if (t.audio_ && !t.audio_.every((ch) => ch instanceof Float32Array || ArrayBuffer.isView(ch))) fail(`${where}.audio`, 'should be a list of {"$audio": name}');
    });
    // Several tracks, or an instrument, are only heard together in multi-track mode.
    if (snap.tracks.length > 1 || snap.tracks.some((t) => t.midi)) snap.mode = 'multi';
    snap.reference = Math.max(0, Math.min(snap.tracks.length - 1, snap.reference | 0));
    chain(snap.masterFx, 'master.fx');
    list(snap.macros, 'macros');
    list(snap.masterEq.bands, 'master.eq.bands');
    return warnings;
  }

  // JSON laid out to be read and edited: anything short stays on one line.
  function format(value, indent = '') {
    const short = JSON.stringify(value);
    if (value === null || typeof value !== 'object' || (indent && short.length <= 110)) return short;
    const inner = `${indent} `;
    const parts = Array.isArray(value) ? value.map((v) => format(v, inner)) : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${format(v, inner)}`);
    const [open, close] = Array.isArray(value) ? '[]' : '{}';
    return parts.length ? `${open}\n${inner}${parts.join(`,\n${inner}`)}\n${indent}${close}` : open + close;
  }

  const signature = (doc) => hashBytes(new TextEncoder().encode(JSON.stringify({ ...doc, rev: 0, help: 0, $blobs: 0 })));

  const api = { FORMAT, makeStore, encode, decode, references, toDoc, fromDoc, tidy, format, signature };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ===================================================================== the page

  const store = makeStore();
  const env = () => ({ FX: Engine.FX, MODULES: Modular.MODULES, instruments: [...Midi.instruments(), 'Note edit', 'Note slices'], newId, modKinds: typeof KIND_DEFAULTS === 'undefined' ? undefined : KIND_DEFAULTS });
  const pageDoc = (rev = 0) => toDoc(Scene.snapshot(), store, rev);
  // What the page keeps about a track that is worked out from the rest, so is left alone.
  const RUNTIME = new Set(['id', 'audio', 'processed', 'info', 'hits', 'hitsFor', 'built', 'clips', 'job', 'waiting', 'levels', 'driven', 'fx', 'subs']);
  // Changes to these need nothing played again.
  const QUIET = new Set(['name', 'gain', 'mute', 'solo', 'keys', 'autoOpen', 'fx']);
  const text = (v) => JSON.stringify(encode(v ?? null, store));
  const same = (a, b) => text(window.ProjectPlain(a)) === text(b);

  // Which "Open the patch" button was last used, to open the same patch again after a change.
  const patchButtons = () => [...document.querySelectorAll('#chain button')].filter((b) => b.textContent === 'Open the patch');
  let patchOpened = null;
  addEventListener('click', (e) => {
    const index = patchButtons().indexOf(e.target);
    if (index >= 0) patchOpened = { track: state.selected, index };
  }, true);

  function setControl(id, value) {
    const el = document.getElementById(id);
    if (!el || el.type === 'file' || el.type === 'button') return;
    const box = el.type === 'checkbox' || el.type === 'radio';
    if (box ? el.checked === !!value : el.value === String(value)) return;
    if (box) el.checked = !!value;
    else if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === String(value))) return;
    else el.value = value;
    for (const type of ['input', 'change']) {
      try { el.dispatchEvent(new Event(type, { bubbles: true })); } catch (e) { /* a handler that needs the tracks */ }
    }
  }

  // A chain, keeping the effects that were there as the same objects, so that anything open on one
  // goes on editing the one in use.
  function keepChain(old, next) {
    const byId = new Map((old || []).map((f) => [f.id, f]));
    return next.map((n) => {
      const o = byId.get(n.id);
      if (!o || o.type !== n.type) return n;
      for (const k of Object.keys(o)) if (!(k in n) && k !== 'driven') delete o[k];
      for (const k of Object.keys(n)) if (!same(o[k], n[k])) o[k] = n[k];
      return o;
    });
  }

  // Makes the open session into `snap` (a decoded, tidied one), without a reload.
  async function put(snap, replace) {
    const before = pageDoc(), had = state.tracks.length;
    // (A session brought in whole may have another kind of track under a number: that one just goes.)
    const kinds = new Map(snap.tracks.map((t) => [t.id, !!t.midi]));
    const old = new Map(state.tracks.filter((t) => !replace || kinds.get(t.id) === !!t.midi).map((t) => [t.id, t]));
    for (const saved of snap.tracks) {
      const t = old.get(saved.id);
      if (t && !!t.midi !== !!saved.midi) throw new Error(`Track ${saved.id}: an audio track can't become an instrument track or the other way. Add a new track instead.`);
      // Recordings are got ready before anything changes, so the change is made all at once.
      if (!saved.midi && saved.audio_.length && (!t || saved.audio_.some((ch, i) => ch !== t.audio[i]))) await Peaks.prepare(saved.audio_);
    }
    const stopped = ['patchPanel'].map((id) => document.getElementById(id)).find((p) => p && !p.hidden);
    const oldBpm = grid().bpm, oldOffset = grid().offset;

    // Tick boxes last: moving a device's slider switches the device on.
    const controls = Object.entries(snap.controls).filter(([id]) => id !== 'bpm' && id !== 'beatOffset' && !VIEW_ONLY.test(id));
    const isBox = ([, v]) => typeof v === 'boolean';
    for (const [id, v] of controls.filter((c) => !isBox(c))) setControl(id, v);
    for (const [id, v] of controls.filter(isBox)) setControl(id, v);
    $('bpm').value = snap.controls.bpm;
    if ($('bpmTop')) $('bpmTop').value = snap.controls.bpm;
    $('beatOffset').value = snap.controls.beatOffset;
    const retimed = grid().bpm !== oldBpm || grid().offset !== oldOffset;
    tempoIs(); // what comes in is already placed at its own tempo: nothing of it is to be moved

    state.sr = snap.sr;
    state.gridAuto = false;
    let analyse = false, newAudio = false, patches = false;
    const render = [];
    const tracks = snap.tracks.map((saved) => {
      const { audio_, clipList, fx, subs, ...fields } = saved;
      let t = old.get(saved.id), fresh = !t;
      if (fresh) {
        const silent = fields.midi ? [new Float32Array(1)] : [new Float32Array(state.sr * 8)];
        t = newTrack(fields.name, silent);
        t.id = fields.id;
        if (!fields.midi && !audio_.length && !clipList) Object.assign(t, { clips: [], built: silent });
        analyse = true;
      }
      trackIds = Math.max(trackIds, t.id);
      if (fields.instrument === 'Sampler' && fields.sample) {
        const s = fields.sample;
        fields.sample = { ...emptySampler(), slicing: s.data && s.data.length ? 'off' : 'pads', ...s };
      }
      const was = window.ProjectPlain(t);
      let sounds = fresh;
      for (const k of Object.keys(was)) if (!RUNTIME.has(k) && !(k in fields)) { delete t[k]; sounds = sounds || !QUIET.has(k); }
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'id' || same(t[k], v)) continue;
        if (k === 'patch' && !fresh) patches = true;
        if (k === 'offset' || k === 'invert') analyse = true;
        sounds = sounds || !QUIET.has(k);
        t[k] = v;
      }
      if (!same(t.fx, fx) && fx.some((f) => f.type === 'patch')) patches = true;
      t.fx = keepChain(t.fx, fx);
      if (!same(t.subs, subs)) {
        sounds = true;
        if (!subs) delete t.subs;
        else t.subs = Object.fromEntries(Object.entries(subs).map(([k, s]) => [k, { ...s, fx: keepChain(t.subs?.[k]?.fx, s.fx) }]));
      }
      if (t.instrument === 'Sampler' && t.sample && sounds && t.sample.slicing !== 'off' && t.sample.slicing !== 'pads' && !t.sample.slices) cut(t.sample);
      if (!t.midi) {
        const changedAudio = audio_.length && (audio_.length !== t.audio.length || audio_.some((ch, i) => ch !== t.audio[i]));
        if (changedAudio) { t.audio = audio_; t.processed = null; analyse = newAudio = true; }
        if (!same(t.clips, clipList)) {
          analyse = true;
          if (clipList) {
            t.clips = clipList;
            if (!changedAudio) t.audio = flatten(t.clips, t.audio.length, t.audio[0].length);
            t.built = t.audio;
            t.processed = null;
          } else { delete t.clips; delete t.built; }
        } else if (changedAudio && t.clips) t.built = t.audio;
      } else if (sounds || retimed) render.push(t);
      return t;
    });

    const gone = state.tracks.some((t) => !tracks.includes(t));
    const reordered = tracks.some((t, i) => state.tracks[i] !== t);
    const moded = state.mode !== snap.mode || state.reference !== snap.reference;
    state.tracks = tracks;
    state.mode = snap.mode;
    state.reference = snap.reference;
    document.body.classList.toggle('multi', snap.mode === 'multi');
    $('modeSingle').className = snap.mode === 'single' ? 'on' : '';
    $('modeMulti').className = snap.mode === 'multi' ? 'on' : '';
    if (!state.tracks.includes(state.selected)) state.selected = null;
    state.masterTrack.fx = keepChain(state.masterTrack.fx, snap.masterFx);
    state.masterTrack.modulators = snap.masterMods;
    state.masterTrack.modLinks = snap.masterLinks;
    if (!same(masterEq.bands, snap.masterEq.bands)) { masterEq.bands = snap.masterEq.bands; masterEq.selected = -1; }
    masterEq.linear = snap.masterEq.linear;
    if (snap.masterEq.off) masterEq.off = true; else delete masterEq.off;
    if (!same(state.ignored || [], snap.ignored)) state.ignored = snap.ignored;
    if (typeof macrosRestored === 'function' && !same(state.macros, snap.macros)) macrosRestored(snap.macros);
    if (!same(state.regions, snap.regions)) state.regions = snap.regions;
    state.loop = snap.loop;
    if (snap.hear !== state.hear) document.querySelector(`[data-hear="${snap.hear}"]`)?.click();
    if (typeof rollPicked !== 'undefined') rollPicked.clear();

    if (!had && tracks.length) { forgetCurves(); state.view = { start: 0, length: 0 }; state.cursor = 0; }
    for (const t of render) { Instruments.moved(t); renderMidi(t); }
    if (!tracks.length) { if (had) stop(); state.onsets = []; state.findings = []; }
    lanes();
    if (tracks.length) {
      if (!state.view.length) state.view = wholeView();
      setView(state.view.start, state.view.length);
      if (retimed) gridChanged();
      if (analyse || gone || reordered || moded || !had) changed(newAudio || !had);
      else heard();
    }
    showSelected(); // the chain, the piano roll and the picture
    if (stopped && (patches || gone)) {
      // The patch editor holds what it drew: open it again on what is there now.
      stopped.hidden = true;
      if (patchOpened && patchOpened.track === state.selected) patchButtons()[patchOpened.index]?.click();
    }
    if (window.Undo) window.Undo.poll();
    return before;
  }

  // Checks and applies a document. If it can't be applied, the session is left as it was.
  async function apply(doc, replace) {
    const snap = fromDoc(doc, store);
    const warnings = tidy(snap, env());
    const before = pageDoc();
    try {
      await put(snap, replace);
    } catch (e) {
      console.error(e);
      try { const back = fromDoc(before, store); tidy(back, env()); await put(back, true); } catch (again) { console.error(again); }
      throw e;
    }
    return warnings;
  }

  // ------------------------------------------------------------ export and import

  const toBase64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  const MOST_COPIED = 32 * 1048576;
  async function exportJson() {
    const doc = pageDoc();
    const blobs = [...references(doc)].map((id) => ` ${JSON.stringify(id)}: "${toBase64(bytesOf(store.get(id)))}"`);
    // The recordings go last, one a line, so the rest of the file reads as it does without them.
    const readable = format(doc);
    const body = readable.replace(/\n\}$/, `,\n"$blobs": {\n${blobs.join(',\n')}\n}\n}\n`);
    // Copied at once: a browser only allows it just after the click. Very large sessions are copied
    // without their recordings, which the file has.
    const whole = body.length <= MOST_COPIED, copy = whole ? body : readable;
    const copied = navigator.clipboard ? navigator.clipboard.writeText(copy).then(() => true, () => false) : Promise.resolve(false);
    const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([body], { type: 'application/json' })), download: `session ${stamp}.json` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    const size = (text) => `${(text.length / 1048576).toFixed(1)} MB`;
    status(!(await copied) ? `The browser would not copy it: the arrangement is in the saved file (${size(body)}).`
      : whole ? `Whole arrangement copied (${size(body)}) and saved as a file.`
        : `Copied without its audio (too big with it: ${size(body)}). The saved file has everything: use that to restore.`);
  }

  async function importText(source) {
    try {
      const doc = JSON.parse((await source()).replace(/^\uFEFF/, '').trim());
      for (const [id, data] of Object.entries(doc.$blobs || {})) store.add(id, fromBase64(data));
      delete doc.$blobs;
      if (state.tracks.length && !confirm('Import replaces the session you have open. Carry on? (Ctrl+Z brings it back.)')) return;
      await link.fetchAudio(doc);
      const warnings = await apply(doc, true);
      status(warnings.length ? `Imported, with ${warnings.length} settings out of range (see the console).` : 'Session imported.');
      if (warnings.length) console.warn(warnings.join('\n'));
    } catch (e) {
      console.warn('Could not import the session:', e);
      status(`Could not import: ${e.message}`);
    }
  }
  const importJson = (file) => importText(() => file.text());
  const pasteJson = () => importText(() => navigator.clipboard.readText());

  // ------------------------------------------------------------------ the bridge

  const link = { on: false, rev: 0, synced: '', last: '', uploaded: new Set(), busy: false, noteSeq: 0, fetchAudio: async () => {} };
  let badge = null, badgeText = '';

  function show(message, bad = false, button = null) {
    const key = `${message}|${bad}`;
    if (key === badgeText) return;
    badgeText = key;
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'bridgeBadge';
      badge.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:200;max-width:460px;padding:5px 10px;border-radius:5px;font:12px system-ui;color:#fff;border:1px solid #000;box-shadow:0 2px 10px #0008';
      document.body.append(badge);
    }
    badge.style.background = bad ? '#8a2432' : '#1d2a3a';
    badge.replaceChildren(message);
    if (button) badge.append(' ', Object.assign(document.createElement('button'), button));
  }

  const call = async (path, body) => {
    const reply = await fetch(`/bridge/${path}`, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bridge': '1' }, body: JSON.stringify(body) });
    const data = await reply.json();
    return { ...data, status: reply.status };
  };

  link.fetchAudio = async (doc) => {
    if (!link.on) return;
    for (const id of references(doc)) {
      if (store.has(id)) continue;
      const reply = await fetch(`/bridge/blob/${encodeURIComponent(id)}`);
      if (!reply.ok) continue; // (decoding then says which is missing)
      store.add(id, new Uint8Array(await reply.arrayBuffer()));
      link.uploaded.add(id);
    }
  };

  async function upload(doc) {
    for (const id of references(doc)) {
      if (link.uploaded.has(id)) continue;
      const reply = await fetch(`/bridge/blob/${id}`, { method: 'PUT', headers: { 'X-Bridge': '1' }, body: bytesOf(store.get(id)) });
      if (!reply.ok) throw new Error(`could not store audio (${reply.status})`);
      link.uploaded.add(id);
    }
  }

  const remember = () => { try { localStorage.setItem('bridge-sync', JSON.stringify({ rev: link.rev, sig: link.synced })); } catch (e) { /* no storage */ } };

  async function push(doc, more = {}) {
    await upload(doc);
    const reply = await call('state', { baseRev: link.rev, text: format(doc), ...more });
    if (reply.status === 200) {
      link.rev = reply.rev;
      link.synced = signature(doc);
      remember();
      show(`Bridge: in step with session.json (rev ${link.rev})`);
    }
    return reply;
  }

  // The file is newer: apply it, or say why not and leave the session as it is.
  async function take(reply) {
    let warnings = [];
    try {
      const doc = JSON.parse(reply.text.replace(/^\uFEFF/, ''));
      await link.fetchAudio(doc);
      warnings = await apply(doc);
      link.synced = signature(doc);
      link.rev = reply.rev;
      remember();
      await call('applied', { rev: reply.rev, warnings });
      status(warnings.length ? `Applied session.json; ${warnings.length} settings are out of range.` : 'Applied the change from session.json.');
      show(`Bridge: applied session.json (rev ${link.rev})`);
    } catch (e) {
      link.rev = reply.rev;
      console.warn('Could not apply session.json:', e);
      await call('reject', { rev: reply.rev, error: e.message });
    }
  }

  const keepMine = {
    textContent: 'Keep what is on the page',
    title: 'Writes the open session over session.json. The file as it is now is kept in bridge/session/rejected.',
    onclick: async () => { badgeText = ''; try { await push(pageDoc(), { force: true }); } catch (e) { show(`Bridge: ${e.message}`, true); } },
  };

  async function tick() {
    if (link.busy || (typeof pointerHeld !== 'undefined' && pointerHeld)) return;
    link.busy = true;
    try {
      const reply = await call(`state?have=${link.rev}`);
      if (reply.noteSeq > link.noteSeq) {
        link.noteSeq = reply.noteSeq;
        if (reply.note) status(reply.note);
      }
      if (reply.error) { show(`session.json was not applied: ${reply.error}. The session on the page is unchanged.`, true, keepMine); return; }
      if (badge && badge.style.background.includes('138, 36, 50')) show(`Bridge: connected (rev ${reply.rev})`);
      const doc = pageDoc(), sig = signature(doc);
      if (reply.text !== undefined && reply.rev !== link.rev) {
        // Changed on the page and in the file since they last agreed: the file is taken, and what
        // was on the page is kept as a backup.
        if (link.synced && sig !== link.synced && sig === link.last) {
          await upload(doc);
          await call('backup', { text: format(doc), why: 'page' });
          status('session.json and the page both changed: the file was applied; the page as it was is in bridge/session/backups.');
        }
        await take(reply);
      } else if (sig !== link.synced && sig === link.last && !state.tracks.some((t) => t.waiting)) {
        // (Only once it has stopped moving.)
        const pushed = await push(doc);
        if (pushed.status !== 200 && pushed.status !== 409) show(`Bridge: could not write (${pushed.error})`, true);
      }
      link.last = sig;
    } catch (e) {
      show(`Bridge: not answering (${e.message}). Is bridge/bridge.py still running?`, true);
    } finally {
      link.busy = false;
    }
  }

  async function connect() {
    if (!/^https?:$/.test(location.protocol) || !['127.0.0.1', 'localhost'].includes(location.hostname)) return;
    try {
      const hello = await (await fetch('/bridge/hello', { cache: 'no-store' })).json();
      if (hello.bridge !== 1) return;
    } catch (e) { return; } // an ordinary server: nothing to do
    await Scene.ready; // the last session is back first
    if (Scene.broken?.()) return; // (it isn't whole: the file is not to be matched to it)
    link.on = true;
    link.busy = true;
    try {
      const reply = await call('state?have=-1');
      link.noteSeq = reply.noteSeq;
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem('bridge-sync')) || {}; } catch (e) { /* first time */ }
      const fresh = /[?&]fresh\b/.test(location.search);
      link.rev = reply.rev;
      if (reply.error) { /* the tick says so */ } else if (reply.text === undefined || fresh) {
        if (state.tracks.length || fresh) await push(pageDoc(), { backup: true });
      } else {
        const file = JSON.parse(reply.text), doc = pageDoc(), sig = signature(doc);
        await link.fetchAudio(file);
        if (!state.tracks.length || sig === saved.sig) await take(reply);
        else if (sig === signature(file)) { link.synced = sig; remember(); } else if (saved.rev === reply.rev) await push(doc, { backup: true });
        else {
          await upload(doc);
          await call('backup', { text: format(doc), why: 'page' });
          await take(reply);
          status('session.json was newer than the page: it was applied; the page as it was is in bridge/session/backups.');
        }
      }
      if (!badge) show(`Bridge: connected (rev ${link.rev})`);
    } catch (e) {
      show(`Bridge: ${e.message}`, true);
    } finally {
      link.busy = false;
    }
    // A timer in a worker keeps time while the tab is behind other windows.
    try {
      new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 600);'], { type: 'text/javascript' }))).onmessage = tick;
    } catch (e) {
      setInterval(tick, 600);
    }
  }

  const exportButton = document.getElementById('exportJson'), importButton = document.getElementById('importJson'), picker = document.getElementById('jsonFile');
  const pasteButton = document.getElementById('pasteJson');
  if (pasteButton) pasteButton.onclick = () => pasteJson();
  if (exportButton) exportButton.onclick = () => exportJson().catch((e) => status(`Could not export: ${e.message}`));
  if (importButton && picker) {
    importButton.onclick = () => picker.click();
    picker.onchange = () => { const file = picker.files[0]; picker.value = ''; if (file) importJson(file); };
  }
  root.SessionBridge = { ...api, apply, exportJson, importJson, pageDoc, link };
  connect();
})(this);
