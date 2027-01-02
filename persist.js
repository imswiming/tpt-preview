// Remembers the project between visits, so a reload carries on where it left off: the tracks and
// their sound, every effect and setting, the master chain, the band curve edits, the view, the
// selected tab. It is kept in this browser (IndexedDB, which can hold long recordings) and saved
// a moment after anything changes. `?fresh` on the address, or the Forget button, starts empty.
'use strict';

(() => {
  const NAME = 'transient-phase-tool', LAST = 'last';
  // Worked out again from what is saved, so there is no point keeping them.
  const SKIP = new Set(['processed', 'info', 'hitsFor', 'hits', 'built', 'clips', 'job', 'waiting', 'audio', 'levels', 'driven']);

  // --------------------------------------------------------------- storage
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('project'); request.result.createObjectStore('audio'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let dbPromise = null;
  const db = () => dbPromise || (dbPromise = open());
  const run = async (store, mode, make) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(store, mode), request = make(tx.objectStore(store));
      tx.oncomplete = () => resolve(request && request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  };
  const get = (store, key) => run(store, 'readonly', (s) => s.get(key));
  const put = (store, key, value) => run(store, 'readwrite', (s) => s.put(value, key));
  const keys = (store) => run(store, 'readonly', (s) => s.getAllKeys());
  const drop = (store, key) => run(store, 'readwrite', (s) => s.delete(key));
  const wipe = async () => { await run('project', 'readwrite', (s) => s.clear()); await run('audio', 'readwrite', (s) => s.clear()); };

  // Writing or reading a long recording in one go holds the page up (tens of milliseconds for a few
  // minutes of sound). So each is kept in pieces: `id` says where they are, one record each, and is
  // written after them, so what it points at is always whole.
  const PIECE = 1 << 19;
  let writes = 0;
  async function putAudio(id, audio) {
    const stamp = `${id}/${Date.now()}.${++writes}`, lengths = audio.map((ch) => ch.length);
    for (const [c, ch] of audio.entries()) {
      for (let at = 0; at < ch.length; at += PIECE) await put('audio', `${stamp}/${c}/${at}`, ch.slice(at, at + PIECE));
    }
    await put('audio', id, { stamp, lengths });
  }
  async function getAudio(id) {
    const kept = await get('audio', id);
    if (!kept || Array.isArray(kept)) return kept; // (saved whole by an earlier version)
    const audio = [];
    for (const [c, length] of kept.lengths.entries()) {
      const ch = new Float32Array(length);
      for (let at = 0; at < length; at += PIECE) {
        const part = await get('audio', `${kept.stamp}/${c}/${at}`);
        if (!part) return undefined;
        ch.set(part, at);
      }
      audio.push(ch);
    }
    return audio;
  }
  // Removes what no track uses any more: recordings that have gone, and pieces since replaced.
  async function sweep(live) {
    const now = new Map();
    for (const id of live) now.set(id, (await get('audio', id))?.stamp);
    for (const key of await keys('audio')) {
      const [id, stamp] = String(key).split('/');
      if (!now.has(id) || (stamp !== undefined && `${id}/${stamp}` !== now.get(id))) await drop('audio', key);
    }
  }

  // ----------------------------------------------------------- what to save

  // A copy of `value` that can be stored: no functions, nothing that points back at itself, and
  // none of the SKIP keys. Typed arrays (recordings, samples) are kept as they are.
  function plain(value, path = new Set(), depth = 0) {
    if (value === null || typeof value !== 'object') return typeof value === 'function' ? undefined : value;
    if (ArrayBuffer.isView(value)) return value;
    if (path.has(value) || depth > 16 || (typeof Node !== 'undefined' && value instanceof Node)) return undefined;
    path.add(value);
    let out;
    if (Array.isArray(value)) out = value.map((v) => { const p = plain(v, path, depth + 1); return p === undefined ? null : p; });
    else {
      out = {};
      for (const [k, v] of Object.entries(value)) {
        // (A number by one of these names is a setting, such as a rhythm's count of hits.)
        if (SKIP.has(k) && typeof v !== 'number') continue;
        const p = plain(v, path, depth + 1);
        if (p !== undefined) out[k] = p;
      }
    }
    path.delete(value);
    return out;
  }

  // Every control on the page that has an id: its value, or whether it is ticked.
  function controls() {
    const out = {};
    document.querySelectorAll('input[id], select[id], textarea[id]').forEach((el) => {
      if (el.type === 'file' || el.type === 'button') return;
      out[el.id] = el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value;
    });
    return out;
  }

  window.ProjectPlain = plain; // for Undo
  const serials = new WeakMap();
  let serial = 0;
  const serialOf = (thing) => { if (!serials.has(thing)) serials.set(thing, ++serial); return serials.get(thing); };

  const snapshot = () => ({
    version: 1,
    controls: controls(),
    mode: state.mode, sr: state.sr, reference: state.reference, hear: state.hear,
    view: { ...state.view }, cursor: state.cursor, loop: state.loop && [...state.loop],
    regions: plain(state.regions),
    ignored: plain(state.ignored || []),
    selected: state.selected ? state.tracks.indexOf(state.selected) : -1,
    devices: typeof devicesTab !== 'undefined' && devicesTab,
    masterFx: plain(state.masterTrack.fx),
    masterMods: plain(state.masterTrack.modulators), masterLinks: plain(state.masterTrack.modLinks),
    masterEq: plain(masterEq),
    macros: plain(state.macros),
    trackIds: typeof trackIds !== 'undefined' ? trackIds : 0,
    tracks: state.tracks.map((t) => ({ ...plain(t), audioId: t.midi ? null : serialOf(t.audio), ...(drawnOn(t) ? { waved: true } : {}) })),
  });

  // A track with a clip drawn on in the waveform editor keeps its pieces here too, so the recording
  // as it was and the layers come back. (The edited sound is made again from them.)
  const drawnOn = (t) => !t.midi && !!t.clips && t.clips.some((c) => c.wave || c.wx);
  const waves = new Map(); // track id -> which pieces are stored
  // The recordings behind those pieces are written once each, by name, not again with every stroke.
  const recordings = new WeakMap(); // a recording's first channel -> the name it is stored under
  async function putRecording(id, src) {
    let name = recordings.get(src[0]);
    if (name) return name;
    name = `rec/${id}/${Date.now()}.${++writes}`;
    for (const [c, ch] of src.entries()) {
      for (let at = 0; at < ch.length; at += PIECE) await put('project', `${name}/${c}/${at}`, ch.slice(at, at + PIECE));
    }
    await put('project', name, src.map((ch) => ch.length));
    recordings.set(src[0], name);
    return name;
  }
  async function getRecording(name) {
    const src = [];
    for (const [c, length] of (await get('project', name)).entries()) {
      const ch = new Float32Array(length);
      for (let at = 0; at < length; at += PIECE) ch.set(await get('project', `${name}/${c}/${at}`), at);
      src.push(ch);
    }
    recordings.set(src[0], name);
    return src;
  }
  // Stored pieces with the recordings they name put back (each read once, so pieces share it).
  async function withRecordings(list) {
    const read = new Map();
    const of = async (src) => {
      if (!src || !src.rec) return src;
      if (!read.has(src.rec)) read.set(src.rec, await getRecording(src.rec));
      return read.get(src.rec);
    };
    const out = [];
    for (const c of list) out.push(c.wave ? { ...c, wave: { ...c.wave, src: await of(c.wave.src) } } : { ...c, src: await of(c.src) });
    // (A clip warped in the clip view keeps what it is made from, too.)
    for (const c of out) if (c.wx) c.wx = { ...c.wx, src: await of(c.wx.src) };
    return out;
  }
  async function putWaves(t) {
    if (!drawnOn(t)) return;
    const sig = signature(t.clips.map((c) => (c.wave ? { ...c, src: undefined } : c)));
    if (waves.get(t.id) === sig) return;
    const list = [], used = new Set();
    for (const c of t.clips) {
      const rec = await putRecording(t.id, c.wave ? c.wave.src : c.src);
      used.add(rec);
      const kept = c.wave ? { ...c, src: undefined, wave: { ...c.wave, src: { rec } } } : { ...c, src: { rec } };
      if (c.wx) {
        const from = await putRecording(t.id, c.wx.src);
        used.add(from);
        kept.wx = { ...c.wx, src: { rec: from } };
      }
      list.push(kept);
    }
    await put('project', `waves/${t.id}`, list);
    waves.set(t.id, sig);
    await dropRecordings((name, id) => id !== String(t.id) || used.has(name));
  }
  async function dropRecordings(keep) {
    for (const key of await keys('project')) {
      const parts = String(key).split('/');
      if (parts[0] === 'rec' && !keep(parts.slice(0, 3).join('/'), parts[1])) await drop('project', key);
    }
  }

  // What changed, without comparing every sample: recordings count by which one they are.
  const signature = (snap) => JSON.stringify(snap, (k, v) => (ArrayBuffer.isView(v) ? `~${serialOf(v)}.${v.length}` : v));

  // ------------------------------------------------------------------ saving
  let ready = false, saving = false, lastSignature = '';
  const written = new Map(); // track id -> which recording of it is stored
  let swept = false;

  async function save() {
    if (!ready || saving) return;
    if (!state.tracks.length) {
      if (lastSignature) { lastSignature = ''; written.clear(); await wipe().catch(() => {}); }
      return;
    }
    const snap = snapshot(), sig = signature(snap);
    if (sig === lastSignature) return;
    saving = true;
    try {
      let replaced = !swept;
      for (const t of state.tracks) {
        if (t.midi || written.get(t.id) === serialOf(t.audio)) continue;
        // (A drawn-on track is made again from its pieces: one copy of its sound is enough.)
        if (drawnOn(t) && written.has(t.id)) continue;
        const serial = serialOf(t.audio);
        await putAudio(String(t.id), t.audio);
        written.set(t.id, serial);
        replaced = true;
      }
      for (const t of state.tracks) await putWaves(t);
      await put('project', LAST, snap);
      const live = new Set(state.tracks.map((t) => String(t.id)));
      for (const id of written.keys()) if (!live.has(String(id))) { written.delete(id); replaced = true; }
      if (replaced) { await sweep(live); await dropRecordings((name, id) => live.has(id)); swept = true; }
      lastSignature = sig;
    } catch (e) {
      console.warn('Could not save the project:', e);
    } finally {
      saving = false;
    }
  }

  // ---------------------------------------------------------------- restoring
  function setControl(id, value) {
    const el = document.getElementById(id);
    if (!el || (el.type === 'file')) return;
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!value;
    else if (el.tagName === 'SELECT') { if (![...el.options].some((o) => o.value === value)) return; el.value = value; }
    else el.value = value;
    // The knobs and the readouts beside them follow these events.
    for (const type of ['input', 'change']) {
      try { el.dispatchEvent(new Event(type, { bubbles: true })); } catch (e) { /* a handler that needs the tracks */ }
    }
  }

  async function restore() {
    if (/[?&]fresh\b/.test(location.search)) { await wipe().catch(() => {}); return false; }
    const snap = await get('project', LAST).catch(() => null);
    if (!snap || snap.version !== 1 || !snap.tracks.length) return false;

    // The mix devices always start switched off (their settings come back, they are just not
    // running), as a fresh page does; each one switches itself on when its controls are touched.
    const OFF = ['quantize', 'deflange', 'lab', 'shifter', 'spectral', 'limiter', 'harm', 'widen'];
    // (An imported file is put back exactly: there they stay as they were saved.)
    for (const [id, value] of Object.entries(snap.controls)) setControl(id, OFF.includes(id) ? false : value);
    // Putting a device's slider back switches the device on, so they are switched off after.
    for (const id of OFF) { const box = document.getElementById(id); if (box && box.checked) { box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); } }
    if (snap.imported) for (const id of OFF) { const box = document.getElementById(id); if (box && snap.controls[id]) { box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); } }

    const tracks = [];
    for (const saved of snap.tracks) {
      const t = { ...newTrack(saved.name, [new Float32Array(1)]), ...saved, processed: null, info: '' };
      delete t.audioId;
      delete t.clipList;
      delete t.waved;
      if (!t.midi) {
        const audio = await getAudio(String(saved.id));
        if (!audio) continue; // its recording is gone: leave the track out
        t.audio = audio;
        await Peaks.prepare(audio); // for its picture, a piece at a time
        // A saved file also holds the pieces the recording was cut into.
        const list = saved.clipList || (saved.waved && await get('project', `waves/${saved.id}`).catch(() => null));
        if (list) {
          const made = new Map(), again = (wave) => made.get(wave) || made.set(wave, window.WaveEdit.bake(wave, snap.sr)).get(wave);
          const clips = (saved.clipList ? list : await withRecordings(list)).map((c) => (c.wave && !c.src ? { ...c, src: again(c.wave) } : c));
          Object.assign(t, { clips, built: audio });
          // The stored sound may be from before the last strokes: the pieces are what count.
          if (saved.waved) { t.audio = t.built = flatten(clips, audio.length, audio[0].length); await Peaks.prepare(t.audio); }
        }
      }
      tracks.push(t);
    }
    if (!tracks.length) return false;

    state.sr = snap.sr;
    state.mode = snap.mode;
    state.reference = Math.min(snap.reference, tracks.length - 1);
    document.body.classList.toggle('multi', snap.mode === 'multi');
    $('modeSingle').className = snap.mode === 'single' ? 'on' : '';
    $('modeMulti').className = snap.mode === 'multi' ? 'on' : '';
    state.tracks = tracks;
    trackIds = Math.max(snap.trackIds || 0, ...tracks.map((t) => t.id || 0));
    // Delay was first saved under a name the wiring editor also uses.
    const rename = (list) => (list || []).forEach((f) => { if (f.type === 'delay' && f.params && f.params.timeMs !== undefined) f.type = 'delayfx'; });
    tracks.forEach((t) => rename(t.fx));
    rename(snap.masterFx);
    state.masterTrack.fx = snap.masterFx || [];
    state.masterTrack.modulators = snap.masterMods || [];
    state.masterTrack.modLinks = snap.masterLinks || [];
    Object.assign(masterEq, snap.masterEq || {});
    delete masterEq.off;
    if (snap.controls?.eqOn === false && masterEq.bands.length) masterEq.off = true;
    if (typeof macrosRestored === 'function') macrosRestored(snap.macros);

    loaded();
    // loaded() starts from the top with the tempo set from the hits: put back what was there.
    state.gridAuto = false;
    state.regions = snap.regions || [];
    state.ignored = snap.ignored || [];
    state.cursor = snap.cursor || 0;
    state.loop = snap.loop || null;
    tempoIs();
    setView(snap.view.start, snap.view.length);
    if (snap.hear && snap.hear !== state.hear) document.querySelector(`[data-hear="${snap.hear}"]`)?.click();
    if (snap.selected >= 0 && state.tracks[snap.selected]) select(state.tracks[snap.selected]);
    else showMaster(!!snap.devices);
    tracks.forEach((t) => { if (!t.midi) written.set(t.id, serialOf(t.audio)); });
    lastSignature = signature(snapshot());
    if (snap.imported) lastSignature = ''; // save it again without what only the file needed
    audioChanged(); // the first picture was made before every setting was back
    status(`${snap.imported ? 'Scene imported.' : 'Your last session is back.'}${state.stale ? ' Preparing the sound…' : ''}`);
    return true;
  }

  // The snapshot with the recordings and their pieces in it, as a file holds them.
  function wholeSnapshot() {
    const snap = snapshot();
    snap.tracks.forEach((saved, i) => {
      const t = state.tracks[i];
      if (t.midi) return;
      saved.audio_ = t.audio;
      if (t.clips) saved.clipList = plain(t.clips);
    });
    return snap;
  }

  // -------------------------------------------------------- a file on the drive
  async function saveFile() {
    if (!state.tracks.length) { status('There is nothing to save yet.'); return; }
    const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
    const name = `scene ${stamp}.tptscene`;
    try {
      // Where the browser can, ask where to put it; otherwise it goes with the downloads.
      const target = window.showSaveFilePicker
        ? await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Scene', accept: { 'application/octet-stream': ['.tptscene'] } }] }) : null;
      status('Saving the scene…');
      const snap = wholeSnapshot();
      const blob = new Blob(SceneFile.pack(snap), { type: 'application/octet-stream' });
      if (target) {
        const out = await target.createWritable();
        await out.write(blob);
        await out.close();
      } else {
        const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      }
      status(`Scene saved (${(blob.size / 1048576).toFixed(1)} MB).`);
    } catch (e) {
      if (e.name === 'AbortError') return; // the choice of place was cancelled
      console.warn('Could not save the scene:', e);
      status(`Could not save the scene: ${e.message}`);
    }
  }

  async function importFile(file) {
    try {
      status('Reading the scene…');
      const snap = SceneFile.unpack(await file.arrayBuffer());
      if (!snap || snap.version !== 1 || !Array.isArray(snap.tracks) || !snap.tracks.length) throw new Error('There are no tracks in this file.');
      if (state.tracks.length && !confirm('Import replaces the scene you have open. Carry on?')) { status('Import cancelled.'); return; }
      // Put where the browser keeps the session, then load it as a reload does.
      ready = false; // nothing of the old scene is to be saved over it
      while (saving) await new Promise((done) => setTimeout(done, 50));
      await wipe();
      for (const saved of snap.tracks) {
        if (saved.audio_) await putAudio(String(saved.id), saved.audio_);
        delete saved.audio_;
      }
      await put('project', LAST, { ...snap, imported: true });
      location.href = location.pathname;
    } catch (e) {
      ready = true;
      console.warn('Could not import the scene:', e);
      status(`Could not import: ${e.message}`);
    }
  }
  $('saveScene').onclick = saveFile;
  $('importScene').onclick = () => $('sceneFile').click();
  $('sceneFile').onchange = () => { const file = $('sceneFile').files[0]; $('sceneFile').value = ''; if (file) importFile(file); };
  window.Scene = { saveFile, importFile, snapshot: wholeSnapshot };

  // ------------------------------------------------------------------- go
  $('forget').onclick = async () => {
    ready = false;
    await wipe().catch(() => {});
    location.href = location.pathname + '?fresh';
  };
  setInterval(save, 2000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  addEventListener('pagehide', save);

  // (bridge.js waits for this before it compares the session with its file.)
  window.Scene.ready = restore().catch((e) => console.warn('Could not restore the project:', e)).finally(() => { ready = true; });
})();
