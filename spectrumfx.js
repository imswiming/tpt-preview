// The Spectrum and Spectrogram devices: pass-throughs that show the sound at their place in a
// chain, as it is now or scrolling by over time.
// While playing, the live player hands over what goes through it (see STAGES.spectrum in live.js).
// Otherwise, and where that part of the chain is worked out ahead, it is worked out round the
// playback bar, as the other effects' pictures are (fxWindow in fxview.js). Either can be pinned to
// the right-hand end of the chain, where it stays while the chain scrolls, or opened full screen.
'use strict';

const SpectrumFx = (() => {
  const kept = new Map(); // fx.id -> { view, peaks, dry, dryFor, drawn }
  const SIZES = [2048, 4096, 8192, 16384], RANGES = [48, 60, 84, 102, 120], TOP = 6;
  let timer = 0, opens = 0; const bigs = new Map(); // bigs: effect -> its window
  const HOLDS = [1, 3, 10, 0], FALL = 20; // seconds a peak is held (0: for ever), then dB a second
  // (One saved with its peaks on, from before there was a choice, keeps them as it did.)
  const holdOf = (p) => p.hold ?? (p.hold = p.peak ? 0 : 3);

  // The held peaks brought up to `now` (in seconds) with the levels just heard: each spectrum heard is
  // kept whole for `hold` seconds (0: for ever), then sinks as one, and the trace is the highest of
  // them at each place. So it falls keeping the shapes they had; a timer for each pixel by itself
  // left steps and walls. By the clock, not by how often this is asked. Says if any is still to fall.
  const SLICE = 0.1, GONE = 160; // seconds to each spectrum kept; dB fallen before one is let go
  function holdPeaks(mine, levels, hold, now) {
    if (!mine.peaks || mine.peaks.length !== levels.length) {
      mine.peaks = Float64Array.from(levels);
      mine.past = [];
    } else if (!hold) {
      for (let x = 0; x < levels.length; x++) mine.peaks[x] = Math.max(mine.peaks[x], levels[x]);
      mine.past = [];
      return false;
    } else if (!mine.past.length) mine.past.push({ at: now, top: Float64Array.from(mine.peaks) }); // (held for ever till now)
    if (!hold) return false;
    const last = mine.past[mine.past.length - 1];
    if (last && now - last.began < SLICE) {
      for (let x = 0; x < levels.length; x++) last.top[x] = Math.max(last.top[x], levels[x]);
      last.at = now;
    } else mine.past.push({ began: now, at: now, top: Float64Array.from(levels) });
    while (mine.past.length && (now - mine.past[0].at - hold) * FALL > GONE) mine.past.shift();
    mine.peaks.set(levels);
    let falling = false;
    for (const { at, top } of mine.past) {
      const down = Math.max(0, now - at - hold) * FALL;
      for (let x = 0; x < levels.length; x++) {
        if (top[x] - down > mine.peaks[x]) { mine.peaks[x] = top[x] - down; falling = true; }
      }
    }
    return falling;
  }

  const of = (fx) => kept.get(fx.id) || (kept.set(fx.id, { view: { fx }, peaks: null }), kept.get(fx.id));

  // A chain under one drum, slice or pad is worked into the track's audio, so what goes into it is
  // that sound's own notes, played apart (as renderSubs does).
  function subDry(owner, key, mine) {
    if (mine.dryFor === owner.audio && mine.key === key) return mine.dry;
    const { bpm, offset } = grid(), noteEdit = owner.instrument === 'Note edit', sound = soundOf(owner);
    const notes = owner.notes.filter((n) => subKeyOf(owner, n) === key);
    const drive = noteEdit || typeof ModRack === 'undefined' ? undefined : ModRack.drive(owner);
    const dry = Midi.channels(notes, owner.instrument, state.sr, bpm, offset, midiLength(owner), noteEdit ? { ...sound, keepResidual: false } : sound, drive);
    Object.assign(mine, { dry, dryFor: owner.audio, key });
    return dry;
  }

  // The sound at the device: { sound: [channels], at, live }, or null if not known yet.
  const finished = () => (made.heard ? { sound: made.heard, at: position(), live: false } : null);
  // What has just come out, as a signal to draw.
  const just = (data, size) => (data ? { sound: [data], at: data.length - size / 2, live: true } : null);
  function signal(track, fx, mine, size) {
    // The one that shows the Master's output listens to the finished mix: what you hear.
    if (fx === output) return (LiveTap.live() && just(LiveTap.sound(), size)) || finished();
    // Notes played by hand: what the keys' own stage here hears, else (stopped) the speakers.
    const keys = fx.on && Instruments.live();
    const held = keys && Object.keys(keys.taps || {}).find((sid) => sid.startsWith(`${fx.id}.spectrum`));
    if (held) return just(keys.taps[held], size);
    if (!keys && !source && LiveTap.live()) return just(LiveTap.sound(), size);
    const taps = !track.owner && typeof source !== 'undefined' && source && source.live && source.levels && source.levels.taps;
    if (taps && fx.on) {
      const name = Object.keys(taps).find((sid) => sid.startsWith(`${fx.id}.spectrum`));
      if (name) return { sound: [taps[name]], at: taps[name].length - size / 2, live: true };
    }
    const view = mine.view;
    view.fx = fx;
    view.track = track.owner
      ? { fx: track.fx, processed: subDry(track.owner, track.key, mine), hits: [], offset: 0 }
      : track;
    const made = fxWindow(view);
    if (!made) return null;
    const now = source ? position() : position() || state.onsets[0] || 0, length = made.into[0].length;
    const at = Math.max(size / 2, Math.min(length - size / 2, now - made.from));
    return { sound: made.into, at, live: false };
  }

  const hz = (f) => (f < 1000 ? `${f.toFixed(0)} Hz` : `${(f / 1000).toFixed(2)} kHz`);
  const say = (canvas, f, db) => {
    const text = db < -120 ? 'silent' : `${hz(f)}  ${noteName(f)}  ${db.toFixed(1)} dB`;
    if (canvas.readout.textContent !== text) canvas.readout.textContent = text;
  };

  // The Spectrogram: COLS moments across, ROWS pitches up (20 Hz to 20 kHz), kept as levels in dB.
  const COLS = 480, ROWS = 256;
  let colours = null;
  function palette() {
    if (colours) return colours;
    const stops = [[21, 23, 27], [45, 32, 92], [130, 40, 130], [220, 80, 70], [255, 170, 50], [255, 250, 200]];
    colours = Array.from({ length: 256 }, (_, i) => {
      const at = (i / 255) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(at)), t = at - k;
      return stops[k].map((v, c) => Math.round(v + (stops[k + 1][c] - v) * t));
    });
    return colours;
  }

  function column(mine, x, sound, at, size) {
    const values = columnsOf(DSP.analyse(sound, state.sr, at, size), ROWS);
    for (let y = 0; y < ROWS; y++) mine.levels[(ROWS - 1 - y) * COLS + x] = values[y];
  }

  function drawGram(canvas, width, height) {
    const { track, fx } = canvas.spectrum, mine = of(fx), p = fx.params;
    mine.levels = mine.levels || new Float32Array(COLS * ROWS).fill(-200);
    let heard = null, changed = false;
    if (!p.freeze) heard = signal(track, fx, mine, p.size);
    if (heard && heard.live) {
      // Playing: what has just been heard comes in at the right, the rest moves along.
      if (heard.sound[0] !== mine.last) {
        if (!mine.scrolling) { mine.levels.fill(-200); mine.scrolling = true; }
        for (let y = 0; y < ROWS; y++) mine.levels.copyWithin(y * COLS, y * COLS + 1, (y + 1) * COLS);
        column(mine, COLS - 1, heard.sound, heard.at, p.size);
        mine.last = heard.sound[0];
        changed = true;
      }
    } else if (heard && (mine.scrolling || heard.sound[0] !== mine.last || p.size !== mine.size || (big && mine.stride > 1))) {
      // Stopped: the second or so round the playback bar, laid out whole.
      const length = heard.sound[0].length, first = p.size / 2, span = Math.max(0, length - p.size);
      // (Every other moment will do for the small picture.)
      const stride = big ? 1 : 2;
      for (let x = 0; x < COLS; x += stride) {
        column(mine, x, heard.sound, first + (span * x) / (COLS - 1), p.size);
        for (let y = 0; stride > 1 && y < ROWS; y++) mine.levels[y * COLS + x + 1] = mine.levels[y * COLS + x];
      }
      Object.assign(mine, { scrolling: false, last: heard.sound[0], size: p.size, length, stride });
      changed = true;
    }
    const mark = heard && !heard.live ? (heard.at - p.size / 2) / Math.max(1, mine.length - p.size) : null;
    const sign = [mine.last, mine.stride, mark, p.range, canvas.pointer && canvas.pointer.join(), width, height];
    if (!changed && canvas.drawn && sign.every((v, i) => v === canvas.drawn[i])) return;
    canvas.drawn = sign;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (!mine.picture) {
      mine.picture = document.createElement('canvas');
      mine.picture.width = COLS;
      mine.picture.height = ROWS;
    }
    const small = mine.picture.getContext('2d'), image = mine.image || (mine.image = small.createImageData(COLS, ROWS)), lut = palette();
    for (let i = 0; i < COLS * ROWS; i++) {
      const c = lut[Math.max(0, Math.min(255, Math.round((1 + (mine.levels[i] - TOP) / p.range) * 255)))];
      image.data.set(c, i * 4);
      image.data[i * 4 + 3] = 255;
    }
    small.putImageData(image, 0, 0);
    const g = canvas.getContext('2d'), ratio = window.devicePixelRatio || 1;
    g.drawImage(mine.picture, 0, 0, width, height);
    g.font = `${10 * ratio}px system-ui`;
    for (const f of height > 400 * ratio ? [50, 100, 200, 500, 1000, 2000, 5000, 10000] : [100, 1000, 10000]) {
      const y = height * (1 - Math.log(f / 20) / Math.log(1000));
      g.fillStyle = 'rgba(255, 255, 255, .25)';
      g.fillRect(0, y, 8 * ratio, 1);
      g.fillStyle = '#c3c9d2';
      g.fillText(f < 1000 ? `${f}` : `${f / 1000}k`, 10 * ratio, y + 3 * ratio);
    }
    if (mark !== null) { g.fillStyle = 'rgba(255, 255, 255, .55)'; g.fillRect(Math.round(mark * (width - 1)), 0, 1, height); }
    if (canvas.pointer) {
      const [px, py] = canvas.pointer;
      g.fillStyle = 'rgba(255, 255, 255, .35)';
      g.fillRect(px * width, 0, 1, height);
      g.fillRect(0, py * height, width, 1);
      const x = Math.max(0, Math.min(COLS - 1, Math.floor(px * COLS))), y = Math.max(0, Math.min(ROWS - 1, Math.floor(py * ROWS)));
      say(canvas, 20 * 1000 ** (1 - (y + 0.5) / ROWS), mine.levels[y * COLS + x]);
    } else canvas.readout.textContent = p.freeze ? 'Frozen' : '';
  }

  function draw(canvas) {
    const { track, fx } = canvas.spectrum, mine = of(fx), p = fx.params;
    const ratio = window.devicePixelRatio || 1, width = Math.round(canvas.clientWidth * ratio), height = Math.round(canvas.clientHeight * ratio);
    if (!width || !height) return;
    if (fx.type === 'spectrogram') return drawGram(canvas, width, height);
    const heard = signal(track, fx, mine, p.size);
    const sign = [heard && heard.sound[0], heard && Math.round(heard.at), p.range, p.size, p.peak, canvas.pointer && canvas.pointer.join(), width, height, fx.on];
    if (!mine.falling && canvas.drawn && sign.every((v, i) => v === canvas.drawn[i])) return;
    mine.falling = false;
    canvas.drawn = sign;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const g = canvas.getContext('2d'), w = width, h = height, range = p.range;
    const xAt = (f) => (Math.log(f / 20) / Math.log(1000)) * w, yAt = (db) => ((TOP - db) / range) * h;
    g.clearRect(0, 0, w, h);
    g.font = `${10 * ratio}px system-ui`;
    g.fillStyle = '#262a31';
    for (const f of [50, 200, 500, 2000, 5000]) g.fillRect(xAt(f), 0, 1, h);
    g.fillStyle = '#3a404a';
    for (const f of [100, 1000, 10000]) g.fillRect(xAt(f), 0, 1, h);
    const step = range > 72 ? 24 : 12;
    for (let db = 0; db > TOP - range; db -= step) g.fillRect(0, yAt(db), w, 1);
    g.fillStyle = '#98a0ab';
    for (const f of w > 700 * ratio ? [50, 100, 200, 500, 1000, 2000, 5000, 10000] : [100, 1000, 10000]) g.fillText(f < 1000 ? `${f}` : `${f / 1000}k`, xAt(f) + 3, h - 4);
    for (let db = 0; db > TOP - range; db -= step) g.fillText(`${db}`, w - 22 * ratio, yAt(db) - 2);
    if (!heard) { canvas.drawn = null; return; }

    const levels = columnsOf(Frame.analyse(heard.sound, state.sr, heard.at, p.size), w);
    const trace = (values) => {
      g.beginPath();
      values.forEach((db, x) => (x ? g.lineTo(x, Math.min(h, yAt(db))) : g.moveTo(x, Math.min(h, yAt(db)))));
    };
    g.lineWidth = ratio;
    trace(levels);
    g.lineTo(w, h);
    g.lineTo(0, h);
    g.fillStyle = 'rgba(76, 194, 255, .25)';
    g.fill();
    trace(levels);
    g.strokeStyle = fx.on ? '#4cc2ff' : '#6b7380';
    g.stroke();
    if (p.peak) {
      mine.falling = holdPeaks(mine, levels, holdOf(p), performance.now() / 1000);
      trace(mine.peaks);
      g.strokeStyle = 'rgba(255, 255, 255, .55)';
      g.stroke();
    } else mine.peaks = null;

    // The frequency under the pointer, else the loudest one.
    const shown = p.peak ? mine.peaks : levels;
    let x = 0;
    if (canvas.pointer) x = Math.max(0, Math.min(w - 1, Math.round(canvas.pointer[0] * w)));
    else shown.forEach((v, i) => { if (v > shown[x]) x = i; });
    const f = 20 * 1000 ** ((x + 0.5) / w), db = shown[x];
    if (canvas.pointer) { g.fillStyle = 'rgba(255, 255, 255, .35)'; g.fillRect(x, 0, 1, h); }
    say(canvas, f, db);
  }

  function tick() {
    timer = 0;
    const all = [...document.querySelectorAll('canvas.spectrumFx')];
    if (!all.length) return;
    layout();
    const began = performance.now();
    if (!document.hidden) {
      for (const canvas of all) {
        const box = canvas.getBoundingClientRect();
        if (box.width && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight) {
          try { draw(canvas); } catch (e) { console.error(e); }
        }
      }
    }
    const took = performance.now() - began;
    // (Never more than a fifth of the time, however many there are.)
    timer = setTimeout(tick, Math.max(typeof source !== 'undefined' && (source || LiveTap.live()) ? 33 : 150, took * 4));
  }
  const wake = () => { if (!timer) timer = setTimeout(tick, 0); };

  // Pinned devices stand side by side at the right-hand end.
  function layout() {
    let right = 0;
    const pinned = [...document.querySelectorAll('#dock .device.pinned:not(.mapModule)')];
    for (let i = pinned.length - 1; i >= 0; i--) {
      const el = pinned[i];
      el.style.right = `${right}px`;
      el.style.marginLeft = i ? '0' : 'auto';
      right += el.offsetWidth + 8;
    }
  }

  function controls(track, fx) {
    const p = fx.params, mine = of(fx);
    const canvas = document.createElement('canvas'), readout = document.createElement('output');
    canvas.className = 'spectrumFx';
    const gram = fx.type === 'spectrogram';
    if (gram) canvas.dataset.theme = 'keep'; // its picture is dark in either look
    canvas.title = gram ? 'The sound at this place in the chain: time across, pitch up, brighter is louder. Click to freeze.'
      : 'The spectrum of the sound at this place in the chain. Click to clear the held peaks.';
    canvas.spectrum = { track, fx };
    canvas.readout = readout;
    readout.className = 'spectrumRead';
    canvas.onpointermove = (e) => {
      const box = canvas.getBoundingClientRect();
      canvas.pointer = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    };
    canvas.onpointerleave = () => { canvas.pointer = null; };
    canvas.onpointerdown = () => {
      if (gram) { hold.checked = !hold.checked; p.freeze = hold.checked; } else mine.peaks = null;
      canvas.drawn = null;
    };
    // (The two clicks of a double click cancel each other's freezing.)
    canvas.ondblclick = (e) => { e.stopPropagation(); if (!big) open(track, fx); };
    const pick = (label, values, key, text) => {
      const el = make('select');
      for (const v of values) el.add(new Option(text(v), v));
      el.value = p[key];
      el.onchange = () => { p[key] = Number(el.value); canvas.drawn = null; };
      return make('label', {}, label, el);
    };
    const hold = make('input', { type: 'checkbox', checked: !!(gram ? p.freeze : p.peak) });
    if (!gram) holdOf(p); // (before the box is touched)
    hold.onchange = () => { p[gram ? 'freeze' : 'peak'] = hold.checked; canvas.drawn = null; };
    wake();
    return [canvas, readout, make('div', { className: 'spectrumRow' },
      pick('Range', RANGES, 'range', (v) => `${v} dB`), pick('Block', SIZES, 'size', (v) => `${v}`),
      make('label', { className: 'check' }, hold, gram ? ' Freeze' : ' Peak hold'),
      ...(gram ? [] : [pick('for', HOLDS, 'hold', (v) => (v ? `${v} s` : 'Forever'))]),
      make('button', { textContent: 'Window', className: 'spectrumOpen', title: 'Open it in a window (or double-click the picture)', onclick: () => open(track, fx) }))];
  }

  // The spectrum of what comes out at the very end, kept at the right of whichever chain is shown.
  // It is no device of the Master's and changes nothing in the sound; only how it is set is kept.
  const KEPT = 'daw-master-spectrum';
  let output = null;
  function master() {
    const box = document.getElementById('chain'), button = document.getElementById('masterSpec');
    if (!box || !button) return;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEPT)) || {}; } catch (e) { /* as new */ }
    output = { id: 'masterOut', type: 'spectrum', on: true, params: { range: 84, size: 4096, peak: false, hold: 3, ...saved.params } };
    let shownNow = !!saved.shown, card = null;
    const keep = () => localStorage.setItem(KEPT, JSON.stringify({ shown: shownNow, params: output.params }));
    const build = () => {
      const close = make('button', { textContent: '✕', title: 'Hide', onclick: () => toggle(false) });
      const section = make('section', { className: 'device fx spectrumDevice pinned masterSpectrum' },
        make('div', { className: 'title' }, make('b', { textContent: 'Master output' }), make('span', { className: 'order' }, close)),
        make('div', { className: 'body' }, ...controls(state.masterTrack, output)));
      grip(section, output);
      section.addEventListener('change', keep);
      section.addEventListener('pointerup', keep);
      return section;
    };
    const place = () => {
      button.className = shownNow ? 'on' : '';
      if (!shownNow) { card?.remove(); card = null; return; }
      if (card?.isConnected && card === box.lastElementChild) return;
      card = card || build();
      box.append(card);
      layout();
      wake();
    };
    const toggle = (on) => { shownNow = on; keep(); place(); };
    button.onclick = () => toggle(!shownNow);
    new MutationObserver(place).observe(box, { childList: true });
    addEventListener('pagehide', keep);
    place();
  }
  addEventListener('load', master);

  // An edge to pull the card wider by: the left one where it is pinned at the right.
  function grip(section, fx) {
    const handle = make('div', { className: 'spectrumGrip', title: 'Drag to make this wider or narrower' });
    if (fx.params.wide) section.style.setProperty('--wide', `${fx.params.wide}px`);
    handle.onpointerdown = (down) => {
      down.preventDefault();
      const from = section.offsetWidth, sign = section.classList.contains('pinned') ? -1 : 1;
      const zoom = section.getBoundingClientRect().width / from || 1;
      handle.setPointerCapture(down.pointerId);
      handle.onpointermove = (e) => {
        fx.params.wide = Math.round(Math.max(260, Math.min(1600, from + (sign * (e.clientX - down.clientX)) / zoom)));
        section.style.setProperty('--wide', `${fx.params.wide}px`);
      };
      handle.onpointerup = () => { handle.onpointermove = handle.onpointerup = null; };
    };
    section.append(handle);
  }

  function open(track, fx) {
    const name = Engine.FX[fx.type].name;
    if (bigs.has(fx)) { FloatWin.front(bigs.get(fx).dataset.winKey); return; }
    let big = null;
    const shut = () => {
      window.removeEventListener('keydown', keys, true);
      big.remove();
      bigs.delete(fx);
      showChain(); // (the device's own controls take up what was changed here)
      wake();
    };
    // Esc closes this alone, not what is under it; undo closes it too, as it remakes the effects.
    const keys = (e) => {
      if (e.key === 'Escape' && !FloatWin.keys(big)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); shut(); }
      else if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) shut();
    };
    big = make('div', { className: 'spectrumFull device' });
    big.tabIndex = -1;
    big.dataset.winKey = `spectrum:${++opens}`;
    big.dataset.winTitle = `${name} – ${track.name}`;
    big.shut = shut;
    bigs.set(fx, big);
    big.append(make('div', { className: 'spectrumHead' }, make('b', { textContent: name }), make('button', { textContent: 'Close', title: 'Close (Esc)', onclick: shut })),
      ...controls(track, fx));
    document.body.append(big);
    window.addEventListener('keydown', keys, true);
    big.focus();
  }

  function pinButton(fx) {
    return make('button', {
      textContent: fx.pin ? 'Unpin' : 'Pin', className: fx.pin ? 'on' : '',
      title: fx.pin ? 'Put it back in its place in the chain' : 'Keep it at the right-hand end while the chain scrolls',
      onclick: () => { if (fx.pin) delete fx.pin; else fx.pin = true; showChain(); },
    });
  }

  return { controls, grip, open, pinButton, layout, wake };
})();
