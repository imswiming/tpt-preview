// The Sampler's front panel: how it plays (Classic, 1-Shot, Slice, Pads) down the side, the recording
// with its flags and slices, the settings of that way of playing, and the filter, LFO and envelope.
// The older list of every setting is its second tab. Page code only.
const SimplerUI = (() => {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = `
  #dock:has(.device.simpler .spBody) { min-height: min(312px, 55vh); }
  .device.sampler.simpler { width: max-content; min-width: 900px; max-width: none; }
  .device.sampler.simpler > .title { display: flex; align-items: center; gap: 6px; }
  .simpler .title button { padding: 0 7px; font-size: 11px; }
  .simpler .title .power.on { background: #ffb347; color: #15181d; }
  .simpler .title .spName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; text-transform: none; letter-spacing: 0; }
  .simpler .title button.on, .sp button.on { background: #ffb347; color: #15181d; }
  .simpler .title select { font-size: 11px; max-width: 110px; }
  .device.sampler.simpler > .body.spBody { display: block; padding: 4px 5px; overflow: auto; }
  .sp { display: grid; grid-template-columns: 58px minmax(0, 1fr); gap: 3px 6px; font-size: 11px; }
  .sp .spModes { grid-row: span 2; max-height: 206px; display: flex; flex-direction: column; gap: 3px; }
  .sp .spModes button { flex: 1; padding: 2px; font-size: 11px; line-height: 1.15; }
  .sp .spModes button b { display: block; font-size: 13px; font-weight: normal; }
  .sp canvas.sampleWave { grid-column: auto; width: 100%; height: 150px; display: block; touch-action: none; outline: none; border-radius: var(--radius-s); }
  .sp canvas.sampleWave:focus-visible { outline: 1px solid #ff9d2e; }
  .sp .spWave { position: relative; min-width: 0; contain: inline-size; }
  .sp .spLine { grid-column: 2; display: flex; flex-wrap: nowrap; align-items: center; gap: 0 4px; position: relative; background: #1d2129; border-radius: var(--radius-s); padding: 2px 5px; }
  .sp .spGroup { display: flex; flex-wrap: nowrap; align-items: center; gap: 0 3px; white-space: nowrap; }
  .sp .spGroup + .spGroup { border-left: 1px solid #5f697d; padding-left: 5px; }
  .sp .spPop { position: absolute; bottom: calc(100% + 3px); z-index: 6; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; max-width: 100%; box-sizing: border-box; padding: 5px 8px; background: #262a31; border: 1px solid #5f697d; border-radius: var(--radius-s); white-space: nowrap; }
  .sp .spMore { padding: 0 3px; }
  .sp .spLine .knob svg { width: 22px; height: 22px; }
  .sp .spLine label output { font-size: 9px; line-height: 10px; }
  .sp .spRow { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 5px; min-width: 0; }
  .sp select, .sp input[type=number] { width: auto; min-width: 0; margin: 0; }
  .sp button { margin: 0; }
  .sp .spBreak { flex-basis: 100%; height: 0; }
  .sp .spBox { display: flex; flex-wrap: wrap; align-content: flex-start; align-items: center; gap: 2px 5px; padding: 3px 5px; background: #1d2129; border-radius: var(--radius-s); min-width: 0; }
  .sp label { display: inline-flex; flex-direction: column; align-items: center; gap: 0; margin: 0; white-space: nowrap; }
  .sp label.inline { flex-direction: row; gap: 3px; }
  .sp label output { font-size: 10px; min-width: 0; text-align: center; font-variant-numeric: tabular-nums; }
  .sp label > span { font-size: 9px; text-transform: uppercase; color: var(--dim); }
  .sp .knob { gap: 0; }
  .sp .knob b { display: none; }
  .sp select, .sp button, .sp input[type=number] { font-size: 11px; padding: 1px 4px; }
  .sp input[type=number] { width: 66px; }
  .sp .spAsk { grid-column: 2; background: #3a2d20; padding: 3px 6px; border-radius: var(--radius-s); }
  .sp .pads { grid-column: auto; }
  .sp .spWave { position: relative; }
  .sp .spCurve { position: absolute; top: 14px; right: 6px; opacity: .85; }
  .sp .spEmpty { display: flex; align-items: center; justify-content: center; gap: 8px; height: 88px; border: 1px dashed #5f697d; border-radius: var(--radius-s); }`;

  let tab = 'sample', asking = null; // asking: { id, text, run } — something that would lose work
  let open = null; // which of the row's little panels is open
  let redraw = null, asked = 0; // draws the recording on show again, once a frame however often asked
  const repaint = () => { if (!asked) asked = requestAnimationFrame(() => { asked = 0; if (redraw) redraw(); }); };
  const group = (...items) => make('div', { className: 'spGroup' }, ...items);
  // A ▾ that shows the settings there is no room for on the line, above it.
  const more = (key, title, items, label = '') => {
    const arrow = button(`${label}${open === key ? '▴' : '▾'}`, () => { open = open === key ? null : key; showChain(); }, false, title);
    arrow.classList.add('spMore');
    if (open !== key) return [arrow];
    const pop = make('div', { className: 'spPop' }, ...items());
    // (Under its own button, kept inside the panel.)
    requestAnimationFrame(() => {
      const line = pop.parentElement?.closest('.spLine');
      if (line) pop.style.left = `${Math.max(0, Math.min(line.clientWidth - pop.offsetWidth, pop.parentElement.offsetLeft))}px`;
    });
    return [arrow, make('span', {}, pop)];
  };
  const W = () => SamplerFx.WARP;
  const pitchOf = (track) => (sliced(track) ? Midi.SLICE_BASE + (track.sample.sel || 0) : track.sample.root);
  const step = () => window.Undo && window.Undo.step();
  const changed = (track, hear = true) => { notesChanged(track); step(); if (hear) audition(track, pitchOf(track)); };
  const again = (track, hear) => { changed(track, hear); showChain(); };
  const guard = (track, needed, text, run) => {
    if (!needed) { asking = null; run(); return; }
    open = null; // (the little panel would cover the question)
    asking = { id: track.id, text, run };
    showChain();
  };

  // ------------------------------------------------------------ controls

  const button = (textContent, onclick, on = false, title = '') => make('button', { textContent, onclick, title, className: on ? 'on' : '' });
  const pick = (label, value, options, onchange, title = '') => {
    const select = make('select', { title });
    for (const [v, t] of options) select.add(new Option(t, v));
    select.value = value;
    select.onchange = () => onchange(select.value);
    return label ? make('label', {}, make('span', { textContent: label }), select) : select;
  };
  // A knob: get and set are the setting; `home` is what a double-click puts back.
  const knob = (track, label, { get, set, min, max, step: by, show, home, mod, title }) => {
    const input = make('input', { type: 'range', min, max, step: by, title: title || '' });
    input.value = get();
    input.knobDefault = home;
    const output = make('output', { textContent: show(get()) });
    input.oninput = () => { set(Number(input.value)); output.textContent = show(get()); repaint(); instrumentMoved(track, pitchOf(track)); };
    input.onchange = () => changed(track);
    const made = make('label', {}, make('span', { textContent: label }), input, output);
    if (mod) made.dataset.mod = mod;
    return made;
  };
  const plain = (track, label, key, home, min, max, by, show, extra = {}) =>
    knob(track, label, { get: () => track.sample[key] ?? home, set: (v) => { track.sample[key] = v; }, min, max, step: by, show, home, ...extra });
  const ms = (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
  const pc = (v) => `${Math.round(v * 100)}%`;
  const db = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  const hz = (v) => (v < 1000 ? `${Math.round(v)} Hz` : `${(v / 1000).toFixed(1)} kHz`);

  // A filter's or an LFO's settings, made when first touched.
  const part = (sample, name, fallback) => sample[name] || (sample[name] = { ...fallback });
  const of = (track, name, fallback, key, label, min, max, by, show) => {
    let woke = false;
    const made = knob(track, label, { get: () => (track.sample[name] || fallback)[key], min, max, step: by, show, home: fallback[key],
      ...(name === 'warp' ? {} : { mod: `${name}.${key}` }), set: (v) => {
        const own = part(track.sample, name, fallback);
        own[key] = v;
        if (name !== 'warp' && !own.on) own.on = woke = true;
      } });
    const input = made.querySelector('input'), let_go = input.onchange;
    input.onchange = () => { let_go(); if (woke) { woke = false; showChain(); } };
    return made;
  };

  function filterGroup(track) {
    const s = track.sample, F = SamplerFx.FILTER, f = { ...F, ...s.filter };
    const setF = (k, v) => { part(s, 'filter', F)[k] = v; again(track); };
    return group(button('Filter', () => setF('on', !f.on), f.on, 'A filter on every voice'),
      ...more('filter', 'Filter type and slope', () => [
        pick('', f.type, [['low', 'Low-pass'], ['high', 'High-pass'], ['band', 'Band-pass'], ['notch', 'Notch']], (v) => setF('type', v)),
        button('12', () => setF('slope', 12), f.slope === 12, '12 dB an octave'), button('24', () => setF('slope', 24), f.slope === 24, '24 dB an octave')]),
      of(track, 'filter', F, 'freq', 'Freq', 30, 22000, 1, hz), of(track, 'filter', F, 'res', 'Res', 0, 1, 0.01, pc),
      of(track, 'filter', F, 'drive', 'Drive', 0, 30, 0.1, (v) => `${v.toFixed(1)}dB`));
  }
  function lfoGroup(track) {
    const s = track.sample, L = SamplerFx.LFO, l = { ...L, ...s.lfo };
    const setL = (k, v) => { part(s, 'lfo', L)[k] = v; again(track); };
    return group(button('LFO', () => setL('on', !l.on), l.on, 'A slow wave that moves the pitch, level, filter or pan of every voice'),
      ...more('lfo', 'LFO rate, shape and what it moves', () => [
        button(l.sync ? 'Beats' : 'Hz', () => setL('sync', !l.sync), false, 'Rate in Hz, or in time with the project'),
        pick('', l.shape, [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Saw down'], ['square', 'Square'], ['random', 'Random']], (v) => setL('shape', v)),
        l.sync ? pick('', l.beats, [[0.125, '1/32'], [0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, '1 bar'], [8, '2 bars'], [16, '4 bars']], (v) => setL('beats', Number(v)))
          : of(track, 'lfo', L, 'rate', 'Rate', 0.05, 60, 0.05, (v) => `${v.toFixed(2)} Hz`),
        of(track, 'lfo', L, 'pitch', 'Pitch', 0, 24, 0.1, (v) => `${v.toFixed(1)} st`), of(track, 'lfo', L, 'volume', 'Level', 0, 1, 0.01, pc),
        of(track, 'lfo', L, 'cutoff', 'Filter', 0, 5, 0.05, (v) => `${v.toFixed(2)} oct`), of(track, 'lfo', L, 'pan', 'Pan', 0, 1, 0.01, pc)]));
  }
  function envelope(track) {
    const drawn = track.sample.env ? { title: 'A drawn envelope is in charge: see the Controls tab' } : {};
    return [group(plain(track, 'A', 'attack', 0.002, 0, 2, 0.001, ms, { mod: 'attack' }),
      plain(track, 'D', 'decay', 0.6, 0.005, 4, 0.005, ms, { ...drawn, mod: 'decay' }), plain(track, 'S', 'sustain', 1, 0, 1, 0.01, pc, { ...drawn, mod: 'sustain' }),
      plain(track, 'R', 'release', 0.05, 0.005, 4, 0.005, ms, { mod: 'release' })),
    group(plain(track, 'Vol', 'gainDb', 0, -36, 12, 0.5, db, { mod: 'gainDb' }))];
  }

  // Warp, the voice limit and retrigger: in every way of playing but pads (which keep only the last two).
  function playing(track, warpable = true) {
    const s = track.sample, bpm = grid().bpm;
    const voices = pick('Voices', s.voices || 0, [[0, '∞'], ...[1, 2, 3, 4, 6, 8, 12, 16, 24, 32].map((n) => [n, n])], (v) => { s.voices = Number(v); again(track); }, 'How many notes may sound at once; the oldest is cut');
    const retrig = button('Retrig', () => { s.retrig = !s.retrig; again(track); }, !!s.retrig, 'A note played again cuts the one still sounding');
    if (!warpable) return [voices, retrig];
    const w = { ...W(), ...s.warp }, on = !!w.on;
    const setW = (k, v) => { part(s, 'warp', W())[k] = v; again(track); };
    const warp = button('Warp', () => {
      const own = part(s, 'warp', W());
      if (!own.on && !own.set) Object.assign(own, { bars: SamplerFx.guessBars(((s.end - s.start) * s.data.length) / s.sr, bpm), set: 1 });
      setW('on', !on);
    }, on, 'Stretch the recording to last a number of bars at the project tempo');
    if (!on) return [voices, retrig, warp];
    const settings = () => {
    const bars = w.bars >= 1 ? `${w.bars} Bar${w.bars > 1 ? 's' : ''}` : `1/${1 / w.bars} Bar`;
    return [make('span', { textContent: `as ${bars}` }),
      button(':2', () => setW('bars', Math.max(0.25, w.bars / 2)), false, 'Half as many bars'), button('*2', () => setW('bars', Math.min(64, w.bars * 2)), false, 'Twice as many bars'),
      pick('', w.mode, [['beats', 'Beats'], ['tones', 'Tones']], (v) => setW('mode', v), 'Beats keeps each hit as it was; Tones stretches evenly'),
      ...(w.mode !== 'beats' ? [] : [
        pick('Preserve', w.preserve, [['transients', 'Transients'], ['1/4', '1/4'], ['1/8', '1/8'], ['1/16', '1/16']], (v) => setW('preserve', v)),
        pick('Fill', w.loop, [['off', 'Gap'], ['forward', 'Loop →'], ['pingpong', 'Loop ⇄']], (v) => setW('loop', v), 'What fills the time a piece is short of the next'),
        of(track, 'warp', W(), 'env', 'Env', 0, 100, 1, (v) => `${v}`),
      ])];
    };
    return [voices, retrig, warp, ...more('warp', 'Warp: bars and how it stretches', settings)];
  }

  // ------------------------------------------------------------ the recording

  const onsets = new WeakMap();
  const transients = (s) => {
    if (!onsets.has(s.data)) onsets.set(s.data, DSP.detectOnsets(s.data, s.sr, { sensitivity: 0.6, minGapMs: 40 }).map((o) => o / s.data.length));
    return onsets.get(s.data);
  };
  // Where a dragged edge comes to rest: on a hit, a beat or a zero crossing, as chosen.
  function snapped(s, x, width, how) {
    if (how === 'transient' || how === 'grid') {
      const beat = ((60 / grid().bpm) * s.sr) / s.data.length / 4, marks = how === 'transient' ? transients(s) : [(s.start || 0) + Math.round((x - (s.start || 0)) / beat) * beat];
      const best = marks.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a), Infinity);
      if (Math.abs(best - x) * width < 10) x = best;
    }
    if (how === 'zero' || how === 'transient') {
      const at = Math.round(x * s.data.length), far = Math.round(0.01 * s.sr);
      for (let d = 0; d < far; d++) {
        for (const i of [at - d, at + d]) if (i > 0 && i < s.data.length && (s.data[i - 1] < 0) !== (s.data[i] < 0)) return i / s.data.length;
      }
    }
    return Math.max(0, Math.min(1, x));
  }

  // What the settings do to the recording, for its picture: the recording filtered, and how loud each
  // place in it comes out. Null when nothing would show.
  const filteredCopy = new WeakMap(); // recording -> [settings, the copy]
  function soundOfIt(s) {
    const F = s.filter && s.filter.on ? { ...SamplerFx.FILTER, ...s.filter } : null, L = s.lfo && s.lfo.on ? { ...SamplerFx.LFO, ...s.lfo } : null;
    const gain = 10 ** (((s.gainDb || 0) + (s.preDb || 0)) / 20), a = s.attack ?? 0.002, r = s.release ?? 0.05, sus = s.sustain ?? 1, dec = s.decay ?? 0.6;
    if (!F && gain === 1 && sus >= 1 && a <= 0.005 && r <= 0.06 && !(L && L.volume)) return null;
    const hzL = L ? SamplerFx.lfoHz(L, grid().bpm) : 0;
    let data = s.data;
    if (F) {
      const key = JSON.stringify([F, L && L.cutoff ? [L.shape, hzL, L.cutoff] : 0]);
      let kept = filteredCopy.get(s.data);
      if (!kept || kept[0] !== key) {
        const out = new Float32Array(s.data.length), res = Math.max(0, Math.min(1, F.res)), k = Math.SQRT2 * (1 - res) + 0.06 * res;
        const push = 10 ** (Math.max(0, F.drive) / 20), calm = 1 / Math.sqrt(push), stages = F.slope === 24 ? 2 : 1, z = [0, 0, 0, 0];
        let a1 = 0, a2 = 0, a3 = 0;
        for (let i = 0; i < out.length; i++) {
          if (i % 64 === 0) {
            const hz = F.freq * (L && L.cutoff ? 2 ** (L.cutoff * SamplerFx.wave(L.shape, (i / s.sr) * hzL)) : 1);
            const gg = Math.tan(Math.PI * Math.max(20, Math.min(s.sr * 0.45, hz)) / s.sr);
            a1 = 1 / (1 + gg * (gg + k)); a2 = gg * a1; a3 = gg * a2;
          }
          let x = push > 1 ? Math.tanh(s.data[i] * push) * calm : s.data[i];
          for (let j = 0; j < stages; j++) {
            const v3 = x - z[2 * j + 1], v1 = a1 * z[2 * j] + a2 * v3, v2 = z[2 * j + 1] + a2 * z[2 * j] + a3 * v3;
            z[2 * j] = 2 * v1 - z[2 * j];
            z[2 * j + 1] = 2 * v2 - z[2 * j + 1];
            x = F.type === 'high' ? x - k * v1 - v2 : F.type === 'band' ? v1 * k : F.type === 'notch' ? x - k * v1 : v2;
          }
          out[i] = x;
        }
        filteredCopy.set(s.data, (kept = [key, out]));
      }
      data = kept[1];
    }
    const seconds = s.data.length / s.sr, spans = s.slices ? SamplerFx.ordered(s).map((o) => o.at) : [[s.start, s.end]];
    // The envelope at a place: the note is taken to last the part it plays.
    const level = (x, lineOnly) => {
      const part = spans.find(([from, to]) => x >= from && x <= to);
      if (!part) return lineOnly ? null : 1;
      const t = (x - part[0]) * seconds, long = (part[1] - part[0]) * seconds;
      let e = Math.min(1, t / Math.max(1e-4, a), (long - t) / Math.max(1e-4, Math.min(r, long / 2)));
      if (sus < 1 && t > a) e *= sus + (1 - sus) * Math.max(0, 1 - (t - a) / dec);
      if (L && L.volume) e *= 1 - L.volume * 0.5 * (1 - SamplerFx.wave(L.shape, t * hzL));
      return Math.max(0, e) * gain;
    };
    return { data, level };
  }

  function draw(canvas, track) {
    const s = track.sample;
    if (!canvas.clientWidth) return;
    const { g, w: wide, h } = fit(canvas), d = window.devicePixelRatio || 1, n = s.data.length, top = 13 * d, mid = (h + top) / 2, half = (h - top) / 2;
    // (Zoomed in, the whole sound is drawn wider than the canvas and the part in view slid into it.)
    const v = waveView(s.data), w = wide / v.span;
    g.setTransform(1, 0, 0, 1, -v.from * w, 0);
    g.fillStyle = laneColour();
    g.fillRect(0, 0, w, h);
    // Beats at the song's tempo, counted from where the sound starts.
    const oneBeat = ((60 / grid().bpm) * s.sr) / n, from = s.start || 0;
    beatShade(g, w, h, -from / oneBeat, (1 - from) / oneBeat, { top });
    let peak = 1e-9;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(s.data[i]));
    // (Waveforms are green in the light look and blue in the dark, as on the timeline.)
    // As recorded, faintly; and over it as the level, filter and envelope leave it.
    const shaped = soundOfIt(s);
    const columns = (data, height) => {
      for (let x = 0; x < w; x++) {
        let tall = 0;
        for (let i = Math.floor((x * n) / w), end = Math.max(i + 1, Math.floor(((x + 1) * n) / w)); i < end && i < n; i++) tall = Math.max(tall, Math.abs(data[i]));
        const high = Math.min(1, (tall / peak) * height(x)) * half;
        g.fillRect(x, mid - high, 1, Math.max(1, high * 2));
      }
    };
    const colour = Theme.name === 'light' ? 'rgba(120, 230, 160, .9)' : '#4cc2ff';
    g.fillStyle = colour;
    if (!shaped) columns(s.data, () => 1);
    else {
      g.globalAlpha = 0.28;
      columns(s.data, () => 1);
      g.globalAlpha = 1;
      columns(shaped.data, (x) => shaped.level((x + 0.5) / w));
      g.fillStyle = '#ff9d2e';
      for (let x = 0; x < w; x++) {
        const v = shaped.level((x + 0.5) / w, true);
        if (v !== null) g.fillRect(x, Math.max(top, mid - Math.min(1, v) * half), 1, 1.5 * d);
      }
    }
    g.fillStyle = colour;
    // The ruler: bars and beats from the start flag, at the tempo the recording plays at.
    const region = Math.max(1e-6, s.end - s.start);
    const beat = s.warp && s.warp.on ? region / (s.warp.bars * 4) : ((60 / grid().bpm) * s.sr) / n;
    const each = [1, 2, 4, 8, 16, 32, 64].find((k) => k * beat * w > 30 * d) || 128;
    g.font = `${9 * d}px system-ui`;
    for (let b = 0; s.start + b * beat <= 1; b += each) {
      const x = (s.start + b * beat) * w;
      g.fillStyle = 'rgba(142, 151, 168, .35)';
      g.fillRect(x, 0, 1, h);
      g.fillStyle = '#8e97a8';
      g.fillText(`${Math.floor(b / 4) + 1}${b % 4 ? `.${(b % 4) + 1}` : ''}`, x + 3 * d, 9 * d);
    }
    g.fillStyle = 'rgba(10, 11, 14, .7)';
    g.fillRect(0, top, s.start * w, h);
    g.fillRect(s.end * w, top, w - s.end * w, h);
    if (s.slices) {
      const list = SamplerFx.ordered(s);
      let at = s.start;
      for (const { n: k, at: [a, b] } of list) {
        if (a > at + 1e-6) { g.fillStyle = 'rgba(10, 11, 14, .6)'; g.fillRect(at * w, top, (a - at) * w, h); }
        at = Math.max(at, b);
        if (k === (s.sel || 0)) { g.fillStyle = 'rgba(255, 157, 46, .22)'; g.fillRect(a * w, top, (b - a) * w, h - top); }
        g.fillStyle = '#ffffff';
        g.fillRect(a * w, top, d, h);
        if ((b - a) * w > 12 * d) g.fillText(String(k + 1), a * w + 3 * d, top + 10 * d);
        g.fillStyle = k === (s.sel || 0) ? '#ff9d2e' : '#8e97a8';
        g.fillRect(b * w - 5 * d, h - 7 * d, 5 * d, 7 * d);
      }
      if (list.length && s.end > at + 1e-6) { g.fillStyle = 'rgba(10, 11, 14, .6)'; g.fillRect(at * w, top, (s.end - at) * w, h); }
    } else if (s.mode === 'loop') {
      const p = s.play || {}, a = s.start + region * (p.loopStart ?? 0), b = s.start + region * (p.loopEnd ?? 1);
      g.fillStyle = 'rgba(80, 220, 140, .18)';
      g.fillRect(a * w, top, (b - a) * w, h);
      g.fillStyle = '#50dc8c';
      g.fillRect(a * w, top, d, h);
      g.fillRect(b * w - d, top, d, h);
    }
    // Start and end flags.
    g.fillStyle = '#ff9d2e';
    for (const [x, way] of [[s.start * w, 1], [s.end * w, -1]]) {
      g.fillRect(x - (way < 0 ? 2 * d : 0), 0, 2 * d, h);
      g.beginPath();
      g.moveTo(x, 0); g.lineTo(x + way * 10 * d, 5 * d); g.lineTo(x, 10 * d);
      g.fill();
    }
  }

  const used = (track) => (n) => track.notes.some((note) => note.pitch === Midi.SLICE_BASE + n) || !!SamplerFx.span(track.sample, n);
  function addSlice(track, x) {
    const s = track.sample, n = SamplerFx.addAt(s, x, used(track));
    if (n === null) { status('There is no room for a slice there.'); return; }
    s.sel = n;
    again(track);
  }
  function removeSlice(track, n, merge) {
    const s = track.sample;
    SamplerFx.remove(s, n, merge);
    s.sel = SamplerFx.ordered(s)[0]?.n || 0;
    again(track, false);
  }

  function wave(track) {
    const s = track.sample, slicing = !!s.slices;
    const canvas = make('canvas', { className: 'sampleWave', tabIndex: 0,
      title: slicing ? 'Click a slice to hear and choose it. Drag a line to move it (Alt, or the foot of the line: only the end of the slice before). Double-click to add a slice; right-click or Delete removes it (Shift leaves a gap).' : 'Drag the flags to set where the sound starts and ends' });
    const again_ = () => draw(canvas, track);
    redraw = again_;
    const place = (e) => {
      const box = canvas.getBoundingClientRect(), v = waveView(s.data);
      return { x: Math.max(0, Math.min(1, v.from + ((e.clientX - box.left) / box.width) * v.span)), y: (e.clientY - box.top) / box.height, near: (7 / box.width) * v.span, width: box.width / v.span };
    };
    waveZoom(canvas, s.data, again_);
    const inside = (x) => SamplerFx.ordered(s).find((o) => x >= o.at[0] && x < o.at[1]);
    // The slice edge under the pointer: a start (which carries the end before it) or an end alone.
    const edgeAt = (x, y, near, alone) => {
      let best = null;
      for (const { n, at: [a, b] } of SamplerFx.ordered(s)) {
        for (const [edge, at] of [['start', a], ['end', b]]) {
          const far = Math.abs(at - x);
          if (far < near && (!best || far < best.far - 1e-9 || (Math.abs(far - best.far) < 1e-9 && edge === 'start'))) best = { n, edge, far, at };
        }
      }
      if (best && best.edge === 'start' && (alone || y > 0.75)) {
        const prev = SamplerFx.before(s, best.n);
        if (prev) return { n: prev.n, edge: 'end' };
      }
      return best;
    };
    canvas.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      canvas.focus({ preventScroll: true });
      const { x, y, near } = place(down);
      const flag = Math.abs(x - s.start) < near * 2 ? 'start' : Math.abs(x - s.end) < near * 2 ? 'end' : null;
      let grab = slicing && y > 0.16 ? edgeAt(x, y, near, down.altKey) : null;
      if (!grab) grab = flag && (y <= 0.16 || !slicing) ? { flag } : null;
      if (!grab && !slicing) grab = { flag: Math.abs(x - s.start) <= Math.abs(x - s.end) ? 'start' : 'end' };
      if (!grab) {
        const hit = inside(x);
        if (!hit) return;
        s.sel = hit.n;
        hitPad(track, hit.n);
        again_();
        showDetails(track);
        return;
      }
      let moved = false;
      const move = (e) => {
        const p = place(e), to = snapped(s, p.x, p.width, s.snap || 'zero');
        if (!moved && Math.abs(e.clientX - down.clientX) < 3) return;
        moved = true;
        if (grab.flag === 'start') s.start = Math.min(to, s.end - 0.002);
        else if (grab.flag === 'end') s.end = Math.max(to, s.start + 0.002);
        else if (grab.edge === 'start') { SamplerFx.moveStart(s, grab.n, to); s.sel = grab.n; }
        else { SamplerFx.moveEnd(s, grab.n, to); s.sel = grab.n; }
        if (grab.flag) cut(s);
        again_();
        instrumentMoved(track, pitchOf(track));
      };
      canvas.setPointerCapture(down.pointerId);
      canvas.onpointermove = move;
      canvas.onpointerup = canvas.onpointercancel = () => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        if (moved) { again(track); showRoll(); }
        else if (grab.n !== undefined) { s.sel = grab.n; again_(); showDetails(track); }
      };
    };
    canvas.ondblclick = (e) => {
      if (!slicing) return;
      const p = place(e);
      addSlice(track, snapped(s, p.x, p.width, s.snap || 'zero'));
    };
    canvas.oncontextmenu = (e) => {
      e.preventDefault();
      if (!slicing) return;
      const p = place(e), edge = edgeAt(p.x, 0.5, p.near, false), hit = edge && edge.edge === 'start' ? { n: edge.n } : inside(p.x);
      if (hit) removeSlice(track, hit.n, !e.shiftKey);
    };
    canvas.onkeydown = (e) => {
      if (!slicing || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
      e.preventDefault();
      e.stopPropagation();
      if (SamplerFx.span(s, s.sel || 0)) removeSlice(track, s.sel || 0, !e.shiftKey);
    };
    requestAnimationFrame(again_);
    new ResizeObserver(again_).observe(canvas);
    return make('div', { className: 'spWave' }, canvas);
  }

  // The chosen slice's start, end and length, in place (choosing must not remake the canvas, or a
  // double-click would never land).
  function details(track) {
    const s = track.sample, n = s.sel || 0, at = SamplerFx.span(s, n), long = (s.data.length * 1000) / s.sr;
    const box = make('span', { className: 'spRow spSlice' });
    if (!at) { box.append(make('span', { textContent: 'No slice chosen' })); return box; }
    const number = (label, value, set) => {
      const input = make('input', { type: 'number', step: 1, value: Math.round(value * 10) / 10 });
      input.dataset.plain = '';
      input.oninput = () => { if (input.value !== '' && document.activeElement !== input) { set(Number(input.value) / long); notesChanged(track); } }; // (the knob turning)
      input.onchange = () => { set(Number(input.value) / long); again(track); };
      return make('label', { className: 'inline' }, make('span', { textContent: label }), input);
    };
    box.append(make('b', { textContent: `Slice ${n + 1}` }),
      number('Start ms', at[0] * long, (x) => SamplerFx.moveStart(s, n, x)),
      number('End ms', at[1] * long, (x) => SamplerFx.moveEnd(s, n, x)),
      number('Length ms', (at[1] - at[0]) * long, (x) => SamplerFx.moveEnd(s, n, at[0] + x)),
      button('Split', () => addSlice(track, (at[0] + at[1]) / 2), false, 'Cut this slice in two'),
      button('Remove', () => removeSlice(track, n, true), false, 'The slice before takes its length'),
      button('Settings…', () => { tab = 'controls'; showChain(); }, false, 'Pitch, envelope, filter, pan and the rest for this slice'));
    return box;
  }
  function showDetails(track) {
    document.querySelector('.simpler .spSlice')?.replaceWith(details(track));
  }

  // ------------------------------------------------------------ the ways of playing

  const modeOf = (s) => (s.slicing === 'pads' ? 'pads' : s.slicing !== 'off' ? 'slice' : s.mode === 'once' ? 'oneshot' : 'classic');
  // Rows are slices in Slice and Pads and pitches otherwise, so each has notes of its own: the other
  // kind is put by, not lost, and comes back on the way back.
  function choose(track, mode) {
    const s = track.sample, was = modeOf(s);
    if (mode === was) return;
    asking = null;
    open = null;
    const how = mode === 'pads' ? 'pads' : mode === 'slice' ? 'hits' : 'off';
    // (The looping grid's notes are no kind's own: they stay.)
    const remap = (how === 'off') !== (s.slicing === 'off'), own = s.mode, looped = track.notes.filter((n) => n.cut), before = track.notes.filter((n) => !n.cut);
    if (how !== s.slicing) {
      if (!s.data.length && how !== 'pads' && !(s.pads || []).some(Boolean)) { status('Load a sound onto a pad first.'); return; }
      setSlicing(track, how);
    }
    let said = '';
    // One sound with only one hit in it is cut into equal parts, so that there is something to see.
    if (mode === 'slice' && s.slices.length <= 2) {
      s.slicing = '8';
      cut(s);
      said = 'Only one hit was found, so the sound is cut into 8 equal parts (change it under Slicing). ';
    }
    if (mode === 'classic') s.mode = own === 'loop' ? 'loop' : 'held';
    if (mode === 'oneshot') s.mode = 'once';
    if (remap) {
      const back = s.otherNotes;
      if (before.length) s.otherNotes = before; else delete s.otherNotes;
      if (back) { track.notes = back; if (before.length) said += 'This way of playing has its own notes back. '; }
      else if (how === 'off') track.notes = [];
      else {
        // Notes that played the whole sound become one for each slice, where it was: it sounds as before.
        const beats = (fraction) => ((fraction * s.data.length) / s.sr) * (grid().bpm / 60);
        const list = how === 'pads' ? [{ n: 0, at: [s.start, s.end] }] : SamplerFx.ordered(s);
        const whole = before.some((n) => n.pitch === s.root) ? before.filter((n) => n.pitch === s.root) : before;
        track.notes = whole.flatMap((n) => list.map(({ n: k, at: [a, b] }) => ({
          pitch: Midi.SLICE_BASE + k, start: n.start + beats(a - s.start), length: Math.max(1 / 32, Math.min(beats(b - a), n.length - beats(a - s.start))),
        })).filter((x) => x.start < n.start + n.length - 1e-6));
        if (before.length) said += 'The notes now play the slices in order; the old ones come back with Classic or 1-Shot.';
      }
      track.notes = [...track.notes, ...looped];
    }
    if (said) status(said.trim());
    again(track);
    showRoll();
  }

  function slicer(track) {
    const s = track.sample, how = /^\d+$/.test(s.slicing) ? 'equal' : s.slicing;
    const reslice = (slicing, more = {}) => {
      guard(track, !!s.ends, 'Slicing again replaces the slices you have moved, added or removed.', () => {
        Object.assign(s, more, { slicing });
        delete s.ends;
        delete s.per;
        delete s.mute;
        s.sel = 0;
        cut(s);
        again(track);
        showRoll();
      });
    };
    const every = (beats) => ({ beats, every: (beats * 60) / grid().bpm });
    return [
      pick('Slice by', how, [['hits', 'Transients'], ['beat', 'Beats'], ['equal', 'Equal parts'], ['manual', 'By hand']], (v) => reslice(v === 'equal' ? '8' : v, v === 'beat' ? every(s.beats || 1) : {})),
      ...(how === 'hits' ? [knob(track, 'Sensitivity', { get: () => s.sens ?? 0.6, set: (v) => { s.sensNext = v; }, min: 0.05, max: 1, step: 0.01, home: 0.6, show: () => pc(s.sensNext ?? s.sens ?? 0.6) })] : []),
      ...(how === 'beat' ? [pick('Every', s.beats || 1, [[0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, '1 bar']], (v) => reslice('beat', every(Number(v))))] : []),
      ...(how === 'equal' ? [pick('Parts', s.slicing, [2, 4, 8, 12, 16, 24, 32, 64].map((n) => [String(n), n]), (v) => reslice(v))] : []),
      ...(how === 'hits' ? [button('Slice', () => { const v = s.sensNext ?? s.sens ?? 0.6; delete s.sensNext; reslice('hits', { sens: v }); }, false, 'Slice again with this sensitivity')] : []),
      pick('Playback', s.mode === 'once' ? 'once' : 'held', [['once', 'Trigger'], ['held', 'Gate']], (v) => { s.mode = v; again(track); }, 'Trigger plays the whole slice; Gate stops with the note'),
    ];
  }

  function row(track, mode) {
    const s = track.sample;
    const gain = plain(track, 'Gain', 'preDb', 0, -24, 24, 0.5, db, { mod: 'preDb' });
    const snap = pick('Snap', s.snap || 'zero', mode === 'slice' ? [['off', 'Off'], ['zero', 'Zero'], ['transient', 'Hits'], ['grid', 'Grid']] : [['off', 'Off'], ['zero', 'Zero']], (v) => { s.snap = v; }, 'Where dragged lines come to rest: zero crossings, hits or the beat grid');
    if (mode === 'slice') {
      return [group(...more('slicing', 'How the recording is cut', () => slicer(track), 'Slicing ')),
        group(...more('slice', 'The chosen slice', () => [details(track),
          button('Undo', () => window.Undo && window.Undo.undo(), false, 'Take the last change back (Ctrl+Z)'),
          button(BeatUI.showing(track) ? 'Normal pads' : 'Step pads', () => (BeatUI.showing(track) ? BeatUI.close() : BeatUI.open(track))),
          button('To timeline', () => layOutSlices(track), false, 'Replaces the notes with one for each slice, in order')], 'Slice ')),
        group(...SamplerXUI.sliceTools(track)),
        group(gain, snap, ...playing(track))];
    }
    if (mode === 'pads') return [group(gain, ...playing(track, false))];
    const own = () => part(s, 'play', {});
    const looped = s.mode === 'loop';
    const flags = [
      gain,
      knob(track, 'Start', { mod: 'start', get: () => s.start, set: (v) => { s.start = Math.min(v, s.end - 0.002); }, min: 0, max: 0.998, step: 0.001, home: 0, show: (v) => `${(v * 100).toFixed(1)}%` }),
      knob(track, 'Length', { mod: 'length', get: () => s.end - s.start, set: (v) => { s.end = Math.min(1, s.start + Math.max(0.002, v)); }, min: 0.002, max: 1, step: 0.001, home: 1, show: (v) => `${(v * 100).toFixed(0)}%` }),
    ];
    if (mode === 'oneshot') return [group(...flags), group(snap, ...playing(track))];
    const onlyLooping = (label) => { label.querySelector('input').disabled = !looped; return label; };
    return [group(...flags, ...[
      knob(track, 'Loop', { mod: 'loop', get: () => 1 - (s.play?.loopStart ?? 0), set: (v) => { own().loopStart = 1 - v; own().loopEnd = 1; }, min: 0.01, max: 1, step: 0.01, home: 1, show: pc, title: 'How much of the end of the sound goes round' }),
      knob(track, 'Fade', { mod: 'fade', get: () => s.play?.xfadeMs ?? SamplePlay.DEFAULTS.xfadeMs, set: (v) => { own().xfadeMs = v; }, min: 0, max: 500, step: 1, home: SamplePlay.DEFAULTS.xfadeMs, show: (v) => `${v}ms`, title: 'Crossfade of the loop' })].map(onlyLooping),
      button('Loop', () => { s.mode = looped ? 'held' : 'loop'; again(track); }, looped, 'Go round while the note is held')),
      group(snap, ...playing(track))];
  }

  // ------------------------------------------------------------ the device

  function panel(track) {
    const s = track.sample;
    if (!s) {
      const file = make('input', { type: 'file', accept: 'audio/*,.wav', hidden: true });
      file.onchange = () => file.files[0] && loadSample(track, file.files[0]);
      return make('div', { className: 'sp' }, make('div', { className: 'spModes' }),
        make('div', { className: 'spEmpty' }, make('span', { textContent: 'Drop a sound here, or' }), button('Load a sample', () => file.click()),
          button('Try a demo clap', () => setSample(track, Synth.trim(Demo.claps(48000, 1), 48000), 48000, 'Demo clap')),
          button('Drum pads', () => { track.sample = emptySampler(); track.notes = []; notesChanged(track); showChain(); showRoll(); }), file));
    }
    // (A project saved long ago may lack some of these.)
    s.slicing = s.slicing || 'off';
    s.start = s.start ?? 0;
    s.end = s.end ?? 1;
    const mode = modeOf(s);
    const modes = make('div', { className: 'spModes' }, ...[['classic', '⟲', 'Classic'], ['oneshot', '→', '1-Shot'], ['slice', '┆┆', 'Slice'], ['pads', '▦', 'Pads']].map(([key, icon, label]) =>
      make('button', { className: mode === key ? 'on' : '', onclick: () => choose(track, key) }, make('b', { textContent: icon }), label)));
    const ask = asking && asking.id === track.id ? [make('div', { className: 'spAsk spRow' }, make('span', { textContent: asking.text }),
      button('Go ahead', () => { const { run } = asking; asking = null; run(); showChain(); }), button('Cancel', () => { asking = null; showChain(); }))] : [];
    const drawing = mode !== 'pads' && s.data.length && SamplerXUI.curves(track);
    if (drawing) return make('div', { className: 'sp' }, modes, drawing, ...ask);
    const picture = mode === 'pads' || !s.data.length ? drumPads(track) : wave(track);
    if (mode !== 'pads' && s.data.length) picture.append(Object.assign(SamplerXUI.curveOpen(track), { className: 'spCurve' }));
    return make('div', { className: 'sp' }, modes, picture, ...ask,
      // (Slices played from their spectrum have their own settings in place of the filter and envelope.)
      make('div', { className: 'spLine' }, ...(mode === 'slice' && s.spec && s.spec.on ? [...row(track, mode).slice(0, -1), SamplerXUI.spectralGroup(track)] : [...row(track, mode), filterGroup(track), lfoGroup(track), ...envelope(track)])));
  }

  function loopPanel(track) {
    return make('div', { className: 'sp' }, make('div', { className: 'spModes' }), SamplerXUI.looper(track));
  }

  // `rest()` makes the list of every setting, the second tab.
  function device(track, sound, rest) {
    const s = track.sample;
    const head = make('div', { className: 'title' },
      OnOff.mute(make('button', { className: `power${track.mute ? '' : ' on'}`, textContent: '⏻', title: 'Turn the instrument off or on (mutes the track)', onclick: () => { track.mute = !track.mute; notesChanged(track); lanes(); showChain(); } }), track),
      button('▶', () => s && audition(track, pitchOf(track)), false, 'Play'),
      make('span', { className: 'spName', textContent: `Sampler${s && s.name ? ` · ${s.name}` : ''}` }),
      SamplerXUI.shots(track),
      button('Sample', () => { tab = 'sample'; showChain(); }, tab === 'sample'), button('Looper', () => { tab = tab === 'loop' ? 'sample' : 'loop'; showChain(); }, tab === 'loop', 'A grid of steps, each looping or playing a part of the recording'),
      button('Controls', () => { tab = 'controls'; showChain(); }, tab === 'controls', 'Every other setting: pads, each slice’s own, drawn envelope, root note, pitch detection, stretch'),
      sound);
    const body = tab === 'loop' && s && s.data.length ? make('div', { className: 'body spBody' }, loopPanel(track))
      : tab === 'sample' || tab === 'loop' ? make('div', { className: 'body spBody' }, panel(track)) : make('div', { className: 'body' }, ...rest());
    return make('section', { className: 'device sampler simpler' }, head, body);
  }

  return { device, kit: { button, pick, knob, more, again, tab: () => tab } };
})();
