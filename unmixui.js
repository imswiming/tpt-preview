// Deconstruct's screen, and the layers it makes: splitting a track into its parts, combining layers
// again, and sending the parts to the Paint synth. Shares app.js's and tracks.js's state; the sound is
// in unmix.js.
'use strict';

const UnmixUI = (() => {
  const U = Unmix;
  const picked = new Set(); // ids of tracks ticked to be combined
  let panel = null, track = null, view = 'split', draft = null, sides = false, picture = null, drawn = null, busy = false;

  // --------------------------------------------------- work, off the page's thread
  let worker = null, asked = 0;
  const waiting = new Map();
  function work(name, ...args) {
    if (worker === null) {
      try {
        const code = `(${DSP.source})(self);\n(${U.source})(self);\n` +
          'self.onmessage = ({ data }) => { try { self.postMessage({ n: data.n, result: self.Unmix[data.name](...data.args) }); } catch (e) { self.postMessage({ n: data.n, error: String((e && e.stack) || e) }); } };';
        worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        worker.onmessage = ({ data }) => {
          const job = waiting.get(data.n);
          waiting.delete(data.n);
          if (data.error) job.reject(new Error(data.error));
          else job.resolve(data.result);
        };
      } catch (e) {
        worker = false;
      }
    }
    if (!worker) return new Promise((resolve) => setTimeout(() => resolve(U[name](...args)), 0));
    return new Promise((resolve, reject) => {
      waiting.set(++asked, { resolve, reject });
      worker.postMessage({ n: asked, name, args });
    });
  }

  // ---------------------------------------------------------------- layers

  // The chain with Deconstruct's own settings left out (a split starts with every part at rest).
  const without = (chain) => chain.map((f) => (f.type === 'unmix' ? { ...f, on: false }
    : f.type === 'map' ? { ...f, params: { ...f.params, nodes: without(f.params.nodes) } } : f));

  // A track as it is heard before its volume: what it plays (notes are rendered), through its effects.
  async function soundOfTrack(t, { asSet = true } = {}) {
    await settled();
    const audio = t.processed || prepared(t);
    let fx = chainOf(t);
    if (!asSet) fx = without(fx);
    fx = fx.filter((f) => f.on);
    const ducks = ducksFor(t);
    const out = fx.length || ducks.length ? await engine('chain', { track: audio, sr: state.sr, fx: unsoloed(fx), onsets: hitsOf(t), ducks }) : audio;
    const total = length();
    return out.map((ch) => { const own = new Float32Array(total); own.set(ch.subarray(0, total)); return own; });
  }

  const layerTrack = (name, audio, more) => ({ ...newTrack(name, audio), processed: audio.map((ch) => ch.slice()), ...more });

  // Puts the new tracks in under `after`, and shows them.
  function place(made, after) {
    const at = state.tracks.indexOf(after);
    // Layers only play together in multi-track mode. What was not being heard stays unheard.
    if (state.mode !== 'multi') {
      state.tracks.forEach((t, i) => { if (i !== state.reference && !made.includes(t)) t.mute = true; });
    }
    state.tracks.splice(at + 1, 0, ...made);
    if (state.reference > at) state.reference += made.length;
    if (state.mode !== 'multi') setMode('multi');
    else { lanes(); changed(false); }
  }

  // Splits `t` into one track per part (or into middle and sides only). The source is muted, not
  // removed; Undo takes the layers away and unmutes it.
  async function split(t, { midSideOnly = false, sides: each = false, settings } = {}) {
    const audio = await soundOfTrack(t, { asSet: false });
    let list;
    if (midSideOnly) {
      if (audio.length < 2) { status('That is a mono sound: it has no sides to split off.'); return []; }
      const two = U.midSide(audio);
      list = ['mid', 'side'].map((side) => ({ part: '', side, name: side === 'mid' ? 'Mid' : 'Side', audio: two[side] }))
        .filter((l) => l.audio.some((ch) => ch.some((v) => Math.abs(v) >= 1e-6)));
    } else {
      list = U.layers(await work('separate', audio, state.sr, settings || settingsFor(t)), { sides: each });
    }
    if (!state.tracks.includes(t)) return [];
    if (!list.length) { status('There is no sound on that track to split.'); return []; }
    const made = list.map((l) => layerTrack(`${t.name} · ${l.name}`, l.audio,
      { gain: t.gain, mute: t.mute, solo: t.solo, layer: { group: t.id, of: t.name, part: l.part, side: l.side } }));
    t.mute = true;
    t.solo = false;
    place(made, t);
    status(`${made.length} layers of ${t.name}. ${t.name} is muted. Undo (Ctrl+Z) takes them away.`);
    return made;
  }

  // Adds tracks into one new layer: each with its effects and volume baked in. A muted one adds
  // nothing, as it is not heard. The originals are muted, not removed.
  async function combine(list) {
    const chosen = state.tracks.filter((t) => list.includes(t)), heard = chosen.filter((t) => !t.mute);
    if (chosen.length < 2) { status('Tick two or more tracks to combine.'); return null; }
    if (!heard.length) { status('All of those are muted: there is nothing to combine.'); return null; }
    const parts = [];
    for (const t of heard) parts.push({ audio: await soundOfTrack(t), gain: t.gain });
    if (!heard.every((t) => state.tracks.includes(t))) return null;
    const first = heard[0], same = first.layer && heard.every((t) => t.layer && t.layer.group === first.layer.group);
    const made = layerTrack(same ? `${first.layer.of} · combined` : `${heard.map((t) => t.name).join(' + ').slice(0, 60)}`, U.combine(parts),
      { solo: heard.some((t) => t.solo), layer: same ? { ...first.layer, part: '', side: '' } : { group: first.id, of: 'combined', part: '', side: '' } });
    const after = chosen[chosen.length - 1];
    for (const t of heard) { t.mute = true; t.solo = false; picked.delete(t.id); }
    for (const t of chosen) picked.delete(t.id);
    place([made], after);
    status(`Combined ${heard.length} tracks${heard.length < chosen.length ? ` (${chosen.length - heard.length} muted, left out)` : ''}. The originals are muted. Undo (Ctrl+Z) takes it back.`);
    return made;
  }

  // The parts as layers of one Paint synth track. The paint synth makes its sound afresh from a
  // picture, so this is only like the original, and the track starts muted.
  async function toPaint(t) {
    const audio = await soundOfTrack(t, { asSet: false });
    const list = U.layers(await work('separate', audio, state.sr, settingsFor(t)));
    if (!list.length) { status('There is no sound on that track.'); return null; }
    const seconds = Math.min(30, audio[0].length / state.sr), used = Math.round(seconds * state.sr);
    const made = list.map((l) => {
      const mono = DSP.mono(l.audio).subarray(0, used);
      return { l, data: Paint.fromSound(mono, state.sr), top: loudest(mono) };
    });
    const top = Math.max(...made.map((m) => m.top));
    const layers = made.map(({ l, data, top: own }) => {
      // Each picture is scaled to its own loudest point: put them back against one another.
      const by = (20 * Math.log10(own / top + 1e-9)) / 60;
      for (let i = 0; i < data.length; i++) data[i] = data[i] > 0 ? Math.max(0, data[i] + by) : 0;
      return { ...Paint.layer(l.name, ['tones', 'resonances'].includes(l.part) ? 'tone' : 'noise'), data };
    });
    addMidiTrack();
    const paint = state.selected, bpm = grid().bpm;
    paint.name = `${t.name} · paint (approximate)`;
    paint.instrument = 'Paint';
    paint.paint = { ...Paint.fresh(), layers, seconds };
    paint.notes = [{ pitch: 60, start: 0, length: (seconds * bpm) / 60 }];
    paint.mute = true;
    // As loud as the sound it is drawn from, as near as one level knob gets it.
    const rms = (x) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length) + 1e-9;
    const tried = Paint.render({ ...paint.paint, gainDb: -24 }, 0, used, state.sr, bpm);
    paint.paint.gainDb = Math.round(2 * Math.max(-24, Math.min(24, -24 + 20 * Math.log10(rms(DSP.mono(audio).subarray(0, used)) / rms(tried))))) / 2;
    renderMidi(paint);
    lanes();
    showChain();
    showRoll();
    status(`Paint synth track added, muted: it resynthesises the parts, so it is only like the original.${audio[0].length > used ? ' Only the first 30 s.' : ''}`);
    return paint;
  }

  // The strongest point of the spectrum, measured where Paint.fromSound measures.
  function loudest(sound) {
    const N = 4096, re = new Float64Array(N), im = new Float64Array(N);
    let top = 1e-9;
    for (let x = 0; x < Paint.COLS; x++) {
      const centre = Math.round(((x + 0.5) / Paint.COLS) * sound.length);
      for (let i = 0; i < N; i++) { const j = centre - N / 2 + i; re[i] = j >= 0 && j < sound.length ? sound[j] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)) : 0; im[i] = 0; }
      DSP.fft(re, im, false);
      for (let k = 1; k < N / 2; k++) top = Math.max(top, Math.hypot(re[k], im[k]));
    }
    return top;
  }

  // ---------------------------------------------------------------- settings

  const effectOf = (t) => t.fx.find((f) => f.type === 'unmix');
  const settingsFor = (t) => U.settingsOf(effectOf(t)?.params || (t === track && draft) || {});
  const current = () => settingsFor(track);
  let later = null;
  // Settings are replaced, never changed in place, so the player sees them move. The effect joins
  // the chain the first time something is changed.
  function set(next) {
    let fx = effectOf(track);
    if (!fx) {
      fx = newEffect('unmix');
      fx.params = next;
      track.fx.push(fx);
      chainChanged();
    } else fx.params = next;
    draft = next;
    if (!later) later = setTimeout(() => { later = null; audioChanged(); }, 60);
  }
  const setPart = (id, key, value) => { const s = current(); set({ ...s, parts: { ...s.parts, [id]: { ...s.parts[id], [key]: value } } }); paint(); };
  const setParts = (id, key, event) => {
    switched(U.PARTS, id, (p) => current().parts[p][key], event).forEach((on, i) => { if (!!current().parts[U.PARTS[i]][key] !== on) setPart(U.PARTS[i], key, on); });
  };
  const setSens = (key, value) => { const s = current(); set({ ...s, sens: { ...s.sens, [key]: value } }); analyseSoon(); };

  // ------------------------------------------------------------------ the screen

  let again = null;
  const analyseSoon = () => { clearTimeout(again); again = setTimeout(look, 400); };
  async function look() {
    const t = track;
    if (!panel || panel.hidden || view !== 'split' || !t) return;
    panel.querySelector('.unmixNote').textContent = 'Listening…';
    const audio = await soundOfTrack(t, { asSet: false });
    const found = await work('analyse', audio, state.sr, settingsFor(t), 800, 200);
    if (t !== track) return;
    picture = found;
    drawn = null;
    paint();
  }

  // Each point in the colour of the part that has most of it; parts turned off are left dim.
  function paint() {
    if (!panel || panel.hidden || view !== 'split') return;
    const canvas = panel.querySelector('canvas');
    if (!canvas || !picture) return;
    const s = current(), solo = U.PARTS.some((id) => s.parts[id].solo);
    const heard = U.PARTS.map((id) => (s.parts[id].mute || (solo && !s.parts[id].solo) ? 0.15 : 1));
    const rgb = U.PARTS.map((id) => [1, 3, 5].map((i) => parseInt(U.COLOURS[id].slice(i, i + 2), 16)));
    const { cols, rows, level, part } = picture;
    if (!drawn) drawn = level.reduce((m, v) => Math.max(m, v), 1e-20);
    canvas.width = cols;
    canvas.height = rows;
    const g = canvas.getContext('2d'), image = g.createImageData(cols, rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = (rows - 1 - y) * cols + x, to = (y * cols + x) * 4, p = part[i];
        const light = Math.max(0, Math.min(1, (10 * Math.log10(level[i] / drawn + 1e-12) + 75) / 75)) * heard[p];
        for (let c = 0; c < 3; c++) image.data[to + c] = rgb[p][c] * light;
        image.data[to + 3] = 255;
      }
    }
    g.putImageData(image, 0, 0);
    panel.querySelector('.unmixNote').textContent = 'Time across, pitch up (30 Hz at the bottom). Colour: the part that has most of that point.';
    U.PARTS.forEach((id, p) => { const el = panel.querySelector(`[data-share="${id}"]`); if (el) el.textContent = `${(100 * picture.share[p]).toFixed(1)}%`; });
  }

  const button = (text, onclick, title = '', on = false) => make('button', { textContent: text, onclick, title, className: on ? 'on' : '' });
  function slider(label, value, max, apply, title = '', key = '') {
    const show_ = (v) => `${Math.round(v * 100)}%`;
    const input = make('input', { type: 'range', min: 0, max, step: 0.01, title });
    input.value = value;
    input.knobDefault = max / 2; // levels start at 1 of 2, what counts as what at 0.5 of 1
    const out = make('output', { textContent: show_(value) });
    input.oninput = () => { out.textContent = show_(Number(input.value)); apply(Number(input.value)); };
    const row = make('label', { title }, label, input, out);
    row.autoShow = (v) => { input.value = v; out.textContent = show_(v); };
    const fx = key && effectOf(track);
    if (fx && typeof autoTarget === 'function') autoTarget(row, fx, { key, label: `${label.trim()} (${key.split('.')[1]})`, min: 0, max, step: 0.01 });
    return row;
  }
  function hertz(label, value, apply) {
    const input = make('input', { type: 'number', min: 0, max: 24000, step: 10, value: Math.round(value) });
    input.dataset.live = '';
    input.onchange = () => apply(Math.max(0, Math.min(24000, Number(input.value) || 0)));
    return make('label', {}, label, input);
  }
  // One thing at a time: a split of a long song takes a while.
  const run = (what, job) => async () => {
    if (busy) return;
    busy = true;
    status(what);
    try { await job(); } catch (e) { console.error(e); status('That did not work: see the console.'); }
    busy = false;
    show();
  };

  function partRow(id) {
    const s = current().parts[id];
    return make('div', { className: 'unmixPart', style: `border-left-color:${U.COLOURS[id]}` },
      make('strong', { textContent: U.NAMES[id] }), make('span', { className: 'unmixShare' }),
      button('S', (event) => { setParts(id, 'solo', event); show(); }, 'Hear only this part; Shift+click for several', s.solo),
      button('M', (event) => { setParts(id, 'mute', event); show(); }, 'Mute only this part; Shift+click for several', s.mute),
      slider('Level ', s.level, 2, (v) => setPart(id, 'level', v), '', `parts.${id}.level`),
      slider('Mid ', s.mid, 2, (v) => setPart(id, 'mid', v), 'The middle of the stereo picture', `parts.${id}.mid`),
      slider('Side ', s.side, 2, (v) => setPart(id, 'side', v), 'The sides (stereo only)', `parts.${id}.side`),
      hertz('From Hz ', s.lowHz, (v) => setPart(id, 'lowHz', v)), hertz('to ', s.highHz, (v) => setPart(id, 'highHz', v)));
  }

  function splitView() {
    const s = current(), check = make('input', { type: 'checkbox', checked: sides });
    check.onchange = () => { sides = check.checked; };
    const rows = U.PARTS.map((id) => { const row = partRow(id); row.querySelector('.unmixShare').setAttribute('data-share', id); return row; });
    return [
      make('canvas', { className: 'unmixPicture' }),
      make('small', { className: 'unmixNote' }),
      ...rows,
      make('div', { className: 'unmixRow' }, make('strong', { textContent: 'Detection' }),
        slider('Transients ', s.sens.transient, 1, (v) => setSens('transient', v), 'Higher: more counts as a hit'),
        slider('Tones ', s.sens.tonal, 1, (v) => setSens('tonal', v), 'Higher: more counts as a pitch'),
        slider('Dying away ', s.sens.decay, 1, (v) => setSens('decay', v), 'Higher: slower falls count as ringing or reverb'),
        slider('Stereo room ', s.sens.stereo, 1, (v) => setSens('stereo', v), 'How much unlike left and right count towards reverb')),
      make('div', { className: 'unmixRow' },
        button('Split into layers', run('Splitting into layers…', async () => { if ((await split(track, { sides })).length) close(); }), 'One track per part, with effect chains of their own; together they are the original. This track is muted.'),
        make('label', {}, check, ' Mid and side as separate layers'),
        button('Split into mid / side only', run('Splitting…', async () => { if ((await split(track, { midSideOnly: true })).length) close(); })),
        button('Send parts to Paint synth (approximate)', run('Painting the parts…', async () => { if (await toPaint(track)) close(); }), 'The paint synth resynthesises from a picture: close to the original, not the same')),
      make('small', { textContent: 'Layers are made from this track with its other effects applied (they are kept on the original, which is muted); the Level, Mid and Side settings above are not baked in. An effect on every layer at once goes on the Master chain.' }),
    ];
  }

  function combineView() {
    const rows = state.tracks.map((t) => {
      const box = make('input', { type: 'checkbox', checked: picked.has(t.id) });
      box.onchange = () => { if (box.checked) picked.add(t.id); else picked.delete(t.id); lanes(); };
      return make('label', { className: 'unmixTrack' }, box, ` ${t.name}${t.mute ? ' (muted)' : ''}`);
    });
    return [
      make('small', { textContent: 'The ticked tracks become one new layer: their sum as heard, with each one’s effects and volume baked in. The Master chain is not baked in. Muted ones add nothing. The originals are muted, not removed.' }),
      ...rows,
      make('div', { className: 'unmixRow' }, button('Combine into one layer', run('Combining…', async () => { if (await combine(state.tracks.filter((t) => picked.has(t.id)))) close(); }))),
    ];
  }

  function show() {
    if (!panel || panel.hidden) return;
    if (view === 'split' && !state.tracks.includes(track)) { close(); return; }
    panel.replaceChildren(
      make('header', {}, make('strong', { textContent: view === 'split' ? `DECONSTRUCT: ${track.name}` : 'COMBINE LAYERS' }),
        make('span', { className: 'grow' }),
        button('▶ Play / Stop', () => (source ? stop() : play())), button('Close', close)),
      ...(view === 'split' ? splitView() : combineView()));
    paint();
  }

  function close() { if (panel) panel.hidden = true; showChain(); showRoll(); }

  function ready() {
    if (panel) return;
    document.head.append(make('style', { textContent: `
      #unmixPanel { position: fixed; inset: 0; z-index: 60; background: #16181d; overflow: auto; padding: 8px 12px; font-size: 12px; color: #cfd6e2; }
      #unmixPanel[hidden] { display: none; }
      #unmixPanel header, #unmixPanel .unmixRow, #unmixPanel .unmixPart { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 0 0 6px; }
      #unmixPanel header { padding: 0; background: none; border: 0; }
      #unmixPanel .grow { flex: 1; }
      #unmixPanel label { display: flex; align-items: center; gap: 4px; margin: 0; }
      #unmixPanel button.on { background: #1f5d8f; border-color: #4db4ff; color: #fff; }
      #unmixPanel input[type=number] { width: 70px; }
      #unmixPanel .unmixPicture { width: 100%; height: calc(42vh / var(--zoom, 1)); display: block; background: #000; }
      #unmixPanel .unmixNote { display: block; margin: 2px 0 8px; }
      #unmixPanel .unmixPart { border-left: 5px solid; padding-left: 8px; }
      #unmixPanel .unmixPart strong { width: 90px; }
      #unmixPanel .unmixShare { width: 44px; text-align: right; }
      #unmixPanel .unmixTrack { margin: 3px 0; }` }));
    panel = make('div', { id: 'unmixPanel', hidden: true });
    document.body.append(panel);
    window.addEventListener('keydown', (e) => {
      if (panel.hidden || !FloatWin.keys(panel) || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
      if (e.key === 'Escape') close();
      else if (e.key === ' ') { if (source) stop(); else play(); }
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  function open(t) {
    ready();
    if (t !== track) { draft = null; picture = null; }
    track = t;
    view = 'split';
    panel.hidden = false;
    show();
    look();
  }
  function openCombine() {
    ready();
    view = 'combine';
    panel.hidden = false;
    show();
  }

  // The effect's box in the chain.
  function controls(body, t) {
    body.prepend(make('button', { textContent: 'Open Deconstruct', onclick: () => open(t) }),
      make('small', { textContent: 'Transients, tones, resonances, reverb and noise: levels per part, or split into layers.' }));
  }

  // On a track's head: what it is a layer of, and a tick for combining.
  function lane(head, t) {
    if (t.layer) {
      head.style.borderLeft = `5px solid ${U.COLOURS[t.layer.part] || '#7dd35f'}`;
      head.append(make('small', { textContent: `Layer of ${t.layer.of}` }));
    }
    const box = make('input', { type: 'checkbox', checked: picked.has(t.id) });
    box.onchange = () => { if (box.checked) picked.add(t.id); else picked.delete(t.id); };
    head.append(make('label', { title: 'Tick two or more, then Combine layers' }, box, ' Combine'));
  }

  if (typeof document !== 'undefined' && document.getElementById && document.getElementById('addShatter')) {
    const after = document.getElementById('addShatter');
    after.after(
      Object.assign(document.createElement('button'), { id: 'deconstruct', textContent: 'Deconstruct', title: 'Split the selected track into transients, tones, resonances, reverb and noise', onclick: () => (state.selected ? open(state.selected) : status('Click a track first, then Deconstruct.')) }),
      Object.assign(document.createElement('button'), { id: 'combineLayers', textContent: 'Combine layers', title: 'Add tracks together into one layer', onclick: () => (state.tracks.length > 1 ? openCombine() : status('Combining needs two or more tracks.')) }));
  }

  return { current: () => (panel && !panel.hidden ? track : null), open, openCombine, controls, lane, split, combine, toPaint, picked };
})();
