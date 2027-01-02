// The Notes view of the dock: the selected MIDI track's piano roll (the grid itself, and its
// editing, are in tracks.js) with a keyboard down the left, a bar and beat ruler carrying the loop,
// a velocity lane, and a column of things to do to the notes. It shares the arrangement's zoom.
'use strict';

const NotesView = (() => {
  const el = (id) => document.getElementById(id);
  let only = null; // { track, id }: the clip being edited (else all the track's notes)
  let mode = 'devices'; // what the dock shows for the selected MIDI track
  let shown; // the track it was last chosen for
  let fold = false, scale = false;
  let held = null; // the folded rows, kept still while notes are dragged
  const time = { start: 0, length: 44100 * 16 }; // the stretch of the song across the roll
  let wasInside = false;

  // ------------------------------------------------------------------- time across

  const view = () => time;
  const tx = (sample, w) => ((sample - time.start) / time.length) * w;
  const at = (canvas, event) => {
    const box = canvas.getBoundingClientRect();
    return Math.round(time.start + ((event.clientX - box.left) / box.width) * time.length);
  };
  const snapped = (canvas, event) => {
    const s = at(canvas, event);
    if (!el('snapBeats').checked) return Math.max(0, s);
    const beats = rollStep() || 1;
    return Math.max(0, Math.round(beatsToSample(Math.round(sampleToBeats(s) / beats) * beats)));
  };
  // How far it goes: the last note and a beat more, never less than a bar. (An open clip with no
  // notes yet is shown to its end.)
  function total() {
    const track = rollTrack(), c = clipNow(), notes = track ? track.notes : [];
    let last = notes.reduce((m, n) => Math.max(m, n.start + n.length), 0);
    if (c && !notes.some((n) => MidiClips.inside(c, n))) last = Math.max(last, c.start + c.length);
    return Math.max(beatsToSample(BAR), beatsToSample(last + 1));
  }
  function setTime(start, size = time.length) {
    const all = total();
    time.length = Math.max(beatSamples(), Math.min(all * 2, size));
    time.start = Math.max(0, Math.min(Math.max(0, all - time.length), start));
    drawRoll();
  }
  const zoomTime = (factor, about) => {
    const keep = (about - time.start) / time.length, size = Math.max(beatSamples(), Math.min(total() * 2, time.length * factor));
    setTime(about - keep * size, size);
  };
  // The notes in sight, from the bar the first is in.
  function frame(track) {
    const first = track.notes.length ? Math.min(...track.notes.map((n) => n.start)) : 0;
    const last = track.notes.reduce((m, n) => Math.max(m, n.start + n.length), 0);
    const from = Math.floor(first / BAR) * BAR, bars = Math.max(2, Math.min(16, Math.ceil((last - from) / BAR) + 1));
    time.length = bars * BAR * beatSamples();
    time.start = Math.max(0, beatsToSample(from));
  }
  // The scroll bar under the roll.
  function bar() {
    const box = el('nvTime'), all = Math.max(total(), time.start + time.length);
    box.firstElementChild.style.width = `${(all / time.length) * 100}%`;
    const left = (time.start / all) * box.scrollWidth;
    if (Math.abs(box.scrollLeft - left) > 1) { box.dataset.set = box.scrollLeft = left; }
  }
  function scrolled() {
    const box = el('nvTime'), all = Math.max(total(), time.start + time.length);
    const start = (box.scrollLeft / box.scrollWidth) * all;
    if (Math.abs((start - time.start) / time.length) * box.clientWidth < 2) return;
    time.start = start;
    Frame.ask(drawRoll);
  }

  const BLACK = [1, 3, 6, 8, 10];
  const css = (name, fallback) => getComputedStyle(el('notesView')).getPropertyValue(name).trim() || fallback;

  // ------------------------------------------------------------------- which view

  function apply() {
    const track = rollTrack(), notes = !!track && mode === 'notes';
    // The waveform editor (waveeditview.js) takes the dock's place while it is open.
    if (typeof WaveView !== 'undefined' && WaveView.shown()) {
      el('notesView').hidden = el('dock').hidden = true;
      el('dockNotes').hidden = true;
      el('dockDevices').hidden = false;
      el('dockNotes').className = el('dockDevices').className = '';
      return;
    }
    el('notesView').hidden = !notes;
    el('dock').hidden = notes;
    el('dockNotes').hidden = el('dockDevices').hidden = !track;
    el('dockNotes').className = notes ? 'on' : '';
    el('dockDevices').className = track && !notes ? 'on' : '';
  }

  // Choosing a track shows its devices; the notes are asked for.
  function selected() {
    if (state.selected !== shown) {
      only = null;
      shown = state.selected;
      mode = 'devices';
      held = null;
    }
    apply();
  }

  const clipNow = () => (only && only.track === rollTrack() && typeof MidiClips !== 'undefined' ? MidiClips.find(only.track, only.id) : null);
  // Whether a note is one the editor works on: in the clip (the first time round, if it loops).
  function inClip(n) {
    const c = clipNow();
    if (n.rep) return false;
    return !c || (n.start >= c.start - 0.002 && n.start < c.start + (c.loop || c.length) - 0.002);
  }
  const editing = (track) => (mode === 'notes' && only && only.track === track ? only.id : null);
  function open(track, id) {
    rollPicked.clear();
    mode = 'devices';
    show('notes', id);
  }

  function show(which, id) {
    if (which === 'notes') only = id ? { track: rollTrack(), id } : mode === 'notes' ? only : null;
    if (which === mode && which === 'devices') return;
    mode = which;
    apply();
    if (which !== 'notes') return draw();
    const track = rollTrack();
    if (track) {
      frame(track);
      const c = clipNow();
      if (c) { time.start = beatsToSample(c.start); time.length = beatsToSample(c.start + c.length + 1) - time.start; }
    }
    showRoll();
    requestAnimationFrame(centre);
  }

  // The rows with notes on are brought into sight.
  function centre() {
    const track = rollTrack(), box = el('rollScroll'), canvas = el('rollCanvas');
    if (!track || !canvas.clientHeight) return;
    const pitches = rollPitches(track), rows = track.notes.map((n) => pitches.indexOf(n.pitch)).filter((r) => r >= 0);
    const middle = rows.length ? (Math.min(...rows) + Math.max(...rows) + 1) / 2 : pitches.length / 2;
    box.scrollTop = (middle / pitches.length) * canvas.clientHeight - box.clientHeight / 2;
    drawRoll();
  }

  // ------------------------------------------------------------------- fold

  function rows(track, all) {
    if (!fold || !track.notes.length) return all;
    if (held && held.track === track) return held.rows;
    const used = new Set(track.notes.map((n) => n.pitch));
    const some = all.filter((p) => used.has(p));
    return some.length ? some : all;
  }

  // ------------------------------------------------------------------- drawing

  // Bars, beats and sixteenths, counted from 1 for a place and from 0 for a length.
  const text = (beats, from = 1) => {
    const six = Math.max(0, Math.round(beats * 4));
    return `${Math.floor(six / (BAR * 4)) + from}.${Math.floor((six % (BAR * 4)) / 4) + from}.${(six % 4) + from}`;
  };
  const beatsOf = (value, from = 1) => {
    const parts = value.trim().split(/[.:\s]+/).map(Number);
    if (!value.trim() || parts.some((p) => !Number.isFinite(p))) return null;
    const [bar, beat = from, six = from] = parts;
    return Math.max(0, (bar - from) * BAR + (beat - from) + (six - from) / 4);
  };

  function lines(g, w, h) {
    const step = Math.max(rollStep() || 0.25, 0.0625);
    if ((step * beatSamples() * w) / time.length <= 5) return;
    for (let b = Math.ceil(sampleToBeats(time.start) / step) * step; beatsToSample(b) < time.start + time.length; b += step) {
      const bar = Math.abs(b / BAR - Math.round(b / BAR)) < 1e-6, beat = Math.abs(b - Math.round(b)) < 1e-6;
      g.fillStyle = bar ? '#59626f' : beat ? '#3a414c' : '#2b3038';
      g.fillRect(Math.round(tx(beatsToSample(b), w)), 0, 1, h);
    }
  }

  function drawRuler() {
    const { g, w, h, ratio } = fit(el('rollRuler'));
    if (!w) return;
    const perBeat = (beatSamples() * w) / time.length;
    const step = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128].find((s) => s * perBeat > 44 * ratio) || 256;
    g.font = `${10 * ratio}px system-ui`;
    for (let b = Math.ceil(sampleToBeats(time.start) / step) * step; beatsToSample(b) < time.start + time.length; b += step) {
      if (b < -1e-6) continue;
      const x = Math.round(tx(beatsToSample(b), w));
      g.fillStyle = css('--nv-line', '#59626f');
      g.fillRect(x, h / 2, 1, h / 2);
      g.fillStyle = css('--dim', '#98a0ab');
      const bar = Math.floor(b / BAR + 1e-6) + 1, beat = Math.floor((b % BAR) + 1e-6) + 1, six = Math.round((b % 1) * 4) + 1;
      g.fillText(six > 1 ? `${bar}.${beat}.${six}` : beat > 1 ? `${bar}.${beat}` : `${bar}`, x + 3 * ratio, h - 4 * ratio);
    }
    if (state.loop) {
      const a = tx(state.loop[0], w), b = tx(state.loop[1], w);
      g.fillStyle = el('loop').checked ? '#ff9d2e' : '#6b7380';
      g.fillRect(a, 1, b - a, 6 * ratio);
      g.fillRect(a, 1, 2 * ratio, h - 1);
      g.fillRect(b - 2 * ratio, 1, 2 * ratio, h - 1);
    }
    g.fillStyle = css('--nv-cursor', '#fff');
    g.fillRect(tx(position(), w), 0, 1, h);
  }

  function inScale(track) {
    const t = MidiTools.tools(track);
    return { pcs: Harmony.scalePcs(t.key, t.mode), root: t.key };
  }

  // The keyboard (or, for drums and slices, the names), row for row with the grid; and the scale
  // shaded over the grid when asked for.
  function drawKeys(track) {
    const keys = el('rollKeys'), canvas = el('rollCanvas');
    keys.style.height = canvas.style.height;
    const { g, w, h, ratio } = fit(keys);
    if (!w) return;
    const pitches = rollPitches(track), rh = h / pitches.length, drums = named(track);
    const sc = scale && !drums ? inScale(track) : null;
    g.font = `${10 * ratio}px system-ui`;
    pitches.forEach((p, i) => {
      const y = i * rh, pc = p % 12;
      if (drums) {
        g.fillStyle = i % 2 ? css('--nv-name2', '#1a1d23') : css('--nv-name', '#232831');
        g.fillRect(0, y, w, rh - 1);
        g.fillStyle = css('--nv-text', '#d5dae2');
        g.fillText(rowName(track, p), 5 * ratio, y + rh / 2 + 3.5 * ratio);
        return;
      }
      const black = BLACK.includes(pc);
      g.fillStyle = css('--nv-white', '#dfe3e8');
      g.fillRect(0, y, w, rh - (pc === 0 || pc === 5 || fold ? 1 : 0));
      if (black) {
        g.fillStyle = css('--nv-black', '#262a31');
        g.fillRect(0, y, w * 0.64, rh - 1);
      }
      if (sc && sc.pcs.includes(pc)) {
        g.fillStyle = pc === sc.root ? '#ff9d2e' : '#4cc2ff';
        g.fillRect(w - 5 * ratio, y + 1, 5 * ratio, rh - 2);
      }
      if (pc === 0 || fold) {
        g.fillStyle = black ? '#e8ebf0' : '#39414d';
        g.fillText(noteName2(p), black ? 4 * ratio : w - 30 * ratio, y + rh / 2 + 3.5 * ratio);
      }
    });
    if (!sc) return;
    // A thin wash over the grid, light enough that notes still read through it.
    const over = canvas.getContext('2d'), each = canvas.height / pitches.length;
    pitches.forEach((p, i) => {
      const pc = p % 12;
      over.fillStyle = !sc.pcs.includes(pc) ? 'rgba(0,0,0,.38)' : pc === sc.root ? 'rgba(255,157,46,.12)' : 'rgba(76,194,255,.07)';
      over.fillRect(0, i * each, canvas.width, each - 1);
    });
  }

  function drawVelocity(track) {
    const { g, w, h, ratio } = fit(el('velCanvas'));
    if (!w) return;
    lines(g, w, h);
    for (const n of track.notes.filter(inClip)) {
      const x = Math.round(tx(beatsToSample(n.start), w)), y = h - 3 * ratio - (n.velocity ?? 1) * (h - 8 * ratio);
      g.fillStyle = rollPicked.has(n) ? '#ffe0ad' : '#ff9d2e';
      g.fillRect(x, y, 2 * ratio, h - y);
      g.beginPath();
      g.arc(x + ratio, y, 3.5 * ratio, 0, 2 * Math.PI);
      g.fill();
    }
    g.fillStyle = css('--nv-cursor', '#fff');
    g.fillRect(tx(position(), w), 0, 1, h);
  }

  // The notes a command works on: those selected, else all.
  function scope(track) {
    const picked = track.notes.filter((n) => rollPicked.has(n));
    const list = picked.length ? picked : track.notes.filter(inClip);
    const lo = list.length ? Math.min(...list.map((n) => n.start)) : 0;
    const hi = list.length ? Math.max(...list.map((n) => n.start + n.length)) : 0;
    return { list, picked: picked.length, lo, hi };
  }

  function fields(track) {
    const s = scope(track), put = (id, v) => { const box = el(id); if (document.activeElement !== box) box.value = v; };
    el('nvScope').textContent = s.picked ? `${s.picked} selected` : `All ${s.list.length} note${s.list.length === 1 ? '' : 's'}`;
    put('nvStart', s.list.length ? text(s.lo) : '');
    put('nvEnd', s.list.length ? text(s.hi) : '');
    put('nvLength', s.list.length ? text(s.hi - s.lo, 0) : '');
    put('nvLoopFrom', state.loop ? text(sampleToBeats(state.loop[0])) : '');
    put('nvLoopLength', state.loop ? text(sampleToBeats(state.loop[1]) - sampleToBeats(state.loop[0]), 0) : '');
    el('nvLoop').className = el('loop').checked ? 'on' : '';
    // Rows of drums and slices are sounds, not pitches.
    for (const b of document.querySelectorAll('#clipCol .pitched')) b.disabled = named(track);
  }

  // Called at the end of every drawing of the grid.
  function drawn() {
    const track = rollTrack();
    if (!track || el('notesView').hidden) return;
    // While playing, the next stretch is turned to as the playback bar leaves this one.
    const now = position(), inside = now >= time.start && now < time.start + time.length;
    if (source && wasInside && !inside) { time.start = now; wasInside = true; Frame.ask(drawRoll); return; }
    wasInside = inside;
    const canvas = el('rollCanvas'), tall = `${rollPitches(track).length * rowHeight(track)}px`;
    if (canvas.style.height !== tall) { canvas.style.height = tall; Frame.ask(drawRoll); return; } // folded rows came or went
    const box = el('rollScroll'), gap = `${box.offsetWidth - box.clientWidth}px`;
    el('rollRuler').style.width = el('velCanvas').style.width = el('nvRegion').style.width = `calc(100% - ${gap})`;
    el('nvTime').style.marginRight = gap;
    el('rollPanel').classList.toggle('named', named(track));
    el('nvScaleKey').hidden = el('nvScaleMode').hidden = !scale || named(track);
    if (scale) {
      const t = MidiTools.tools(track);
      if (document.activeElement !== el('nvScaleKey')) el('nvScaleKey').value = t.key;
      if (document.activeElement !== el('nvScaleMode')) el('nvScaleMode').value = t.mode;
    }
    shade(track);
    drawKeys(track);
    drawRuler();
    drawVelocity(track);
    fields(track);
    bar();
  }

  // The time outside the clip being edited, dimmed on the grid.
  function shade(track) {
    const c = clipNow();
    el('nvScope').title = c ? c.name : '';
    region(c);
    if (!c) return;
    const canvas = el('rollCanvas'), g = canvas.getContext('2d'), w = canvas.width;
    const a = tx(beatsToSample(c.start), w), b = tx(beatsToSample(c.start + (c.loop || c.length)), w);
    g.fillStyle = 'rgba(0,0,0,.42)';
    if (a > 0) g.fillRect(0, 0, a, canvas.height);
    if (b < w) g.fillRect(Math.max(0, b), 0, w - b, canvas.height);
    // Notes put by when the clip was shortened: faintly, where they would come back.
    const pitches = rollPitches(track), rh = canvas.height / pitches.length;
    g.fillStyle = 'rgba(255, 157, 46, .2)';
    g.strokeStyle = 'rgba(255, 157, 46, .7)';
    g.lineWidth = 1;
    for (const n of c.hidden || []) {
      const row = pitches.indexOf(n.pitch), left = tx(beatsToSample(c.start + n.start), w), wide = tx(beatsToSample(c.start + n.start + n.length), w) - left;
      if (row < 0 || left > w || left + wide < 0) continue;
      g.fillRect(left, row * rh, wide, rh - 1);
      g.strokeRect(left + 0.5, row * rh + 0.5, Math.max(1, wide - 1), Math.max(1, rh - 2));
    }
  }

  // The bar under the ruler for the clip being edited: its ends lengthen and shorten it, its middle
  // slides the notes under it.
  let shaping = null; // { start, length } while it is being dragged
  function region(c) {
    el('nvRegionRow').hidden = !c;
    if (!c) return;
    const { g, w, h, ratio } = fit(el('nvRegion'));
    if (!w) return;
    const shown = shaping || c;
    const a = tx(beatsToSample(shown.start), w), b = tx(beatsToSample(shown.start + shown.length), w);
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(255, 157, 46, .45)';
    g.fillRect(a, 0, Math.max(ratio, b - a), h);
    g.fillStyle = '#ff9d2e';
    g.fillRect(a, 0, 5 * ratio, h);
    g.fillRect(b - 5 * ratio, 0, 5 * ratio, h);
  }
  function regionDown(down) {
    const c = clipNow(), track = rollTrack(), canvas = el('nvRegion');
    if (!c || down.button !== 0) return;
    down.preventDefault();
    const box = canvas.getBoundingClientRect(), k = time.length / beatSamples() / box.width; // beats a pixel
    const at = (e) => sampleToBeats(time.start) + (e.clientX - box.left) * k;
    const press = at(down), a = c.start, b = c.start + c.length, near = 8 * k;
    const edge = Math.abs(press - a) <= near && Math.abs(press - a) <= Math.abs(press - b) ? 'start' : Math.abs(press - b) <= near ? 'end' : press > a && press < b ? 'slip' : '';
    if (!edge) return;
    const step = el('snapBeats').checked ? gridStep(1 / k) : 0, snapped = (v, e) => (step && !e.altKey ? Math.round(v / step) * step : v);
    let to = null;
    canvas.setPointerCapture(down.pointerId);
    canvas.onpointermove = (e) => {
      const by = at(e) - press;
      if (edge === 'slip') to = snapped(by, e);
      else to = snapped((edge === 'start' ? a : b) + by, e);
      shaping = edge === 'slip' ? null : edge === 'start' ? { start: Math.max(0, Math.min(b - 0.25, to)), length: b - Math.max(0, Math.min(b - 0.25, to)) } : { start: a, length: Math.max(0.25, to - a) };
      drawRoll();
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      shaping = null;
      if (to !== null) MidiClips.reshape(track, c, edge, to);
      drawRoll();
    };
  }

  // ------------------------------------------------------------------- commands

  function change(fn) {
    const track = rollTrack();
    if (!track || !track.notes.length) return;
    fn(track, scope(track));
    notesChanged(track);
  }

  const DOES = {
    double: (t, s) => { for (const n of s.list) { n.start = s.lo + (n.start - s.lo) * 2; n.length *= 2; } },
    halve: (t, s) => { for (const n of s.list) { n.start = s.lo + (n.start - s.lo) / 2; n.length /= 2; } },
    reverse: (t, s) => { for (const n of s.list) n.start = s.lo + s.hi - (n.start + n.length); },
    invert: (t, s) => {
      const low = Math.min(...s.list.map((n) => n.pitch)), high = Math.max(...s.list.map((n) => n.pitch));
      for (const n of s.list) n.pitch = low + high - n.pitch;
    },
    // Each note lasts up to the next one to start; the last, to the end.
    legato: (t, s) => {
      const starts = [...new Set(s.list.map((n) => n.start))].sort((a, b) => a - b);
      for (const n of s.list) n.length = (starts.find((x) => x > n.start + 1e-6) ?? s.hi) - n.start;
    },
    // A copy straight after, a whole number of bars along.
    duplicate: (t, s) => {
      const by = Math.max(1, Math.ceil((s.hi - Math.floor(s.lo / BAR + 1e-6) * BAR) / BAR - 1e-6)) * BAR;
      const copies = s.list.map((n) => ({ ...n, start: n.start + by }));
      t.notes.push(...copies);
      rollPicked.clear();
      copies.forEach((n) => rollPicked.add(n));
    },
    random: (t, s) => { for (const n of s.list) n.velocity = Math.round((0.35 + Math.random() * 0.65) * 100) / 100; },
    quantize: (t, s) => {
      const step = rollStep() || 0.25;
      for (const n of s.list) n.start = Math.max(0, Math.round(n.start / step) * step);
    },
  };
  const transpose = (by) => change((t, s) => { for (const n of s.list) n.pitch = Math.max(0, Math.min(127, n.pitch + by)); });

  // ------------------------------------------------------------------- the pointer

  // The ruler: pull the loop's ends or its middle, drag elsewhere to draw one, click to move the
  // playback bar.
  function rulerDown(down) {
    if (down.button !== 0) return;
    const canvas = el('rollRuler'), near = (time.length / canvas.clientWidth) * 7, pos = at(canvas, down);
    const loop = state.loop;
    let kind = 'new';
    if (loop && Math.abs(pos - loop[0]) < near) kind = 'from';
    else if (loop && Math.abs(pos - loop[1]) < near) kind = 'to';
    else if (loop && pos > loop[0] && pos < loop[1]) kind = 'move';
    const from = snapped(canvas, down);
    let range = loop, moved = false;
    canvas.setPointerCapture(down.pointerId);
    canvas.onpointermove = (e) => {
      moved = moved || Math.abs(e.clientX - down.clientX) > 3;
      if (!moved) return;
      const to = Math.max(0, Math.min(length(), snapped(canvas, e)));
      if (kind === 'move') {
        const by = Math.max(-loop[0], Math.min(length() - loop[1], to - from));
        range = [loop[0] + by, loop[1] + by];
      } else {
        const other = kind === 'from' ? loop[1] : kind === 'to' ? loop[0] : from;
        if (to === other) return;
        range = [Math.min(other, to), Math.max(other, to)];
      }
      state.loop = range;
      draw();
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (moved) return setLoop(range);
      state.cursor = Math.max(0, snapped(canvas, down));
      if (source) play(state.cursor);
      else draw();
    };
  }

  // The velocity lane: a stem pulled up or down takes the other selected ones with it; a drag
  // across empty lane paints the notes it passes.
  function velocityDown(down) {
    const track = rollTrack(), canvas = el('velCanvas');
    if (down.button !== 0 || !track) return;
    const box = () => canvas.getBoundingClientRect();
    const xFor = (n) => tx(beatsToSample(n.start), box().width);
    const value = (e) => Math.max(0.01, Math.min(1, (box().bottom - e.clientY - 2) / (box().height - 7)));
    const x0 = down.clientX - box().left;
    const under = track.notes.filter((n) => Math.abs(xFor(n) - x0) < 6);
    const grabbed = under.some((n) => rollPicked.has(n)) ? track.notes.filter((n) => rollPicked.has(n)) : under;
    let last = x0, changed = false;
    const move = (e) => {
      const v = Math.round(value(e) * 100) / 100, x = e.clientX - box().left;
      const hit = grabbed.length ? grabbed : track.notes.filter((n) => xFor(n) > Math.min(last, x) - 4 && xFor(n) < Math.max(last, x) + 4);
      for (const n of hit) { if ((n.velocity ?? 1) !== v) changed = true; n.velocity = v; }
      last = x;
      drawRoll();
    };
    canvas.setPointerCapture(down.pointerId);
    move(down);
    canvas.onpointermove = move;
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (changed) notesChanged(track);
    };
  }

  // A key pressed on the keyboard sounds its note.
  function keyDown(down) {
    const track = rollTrack(), canvas = el('rollKeys');
    if (down.button !== 0 || !track) return;
    const box = canvas.getBoundingClientRect(), pitches = rollPitches(track);
    const pitch = pitches[Math.max(0, Math.min(pitches.length - 1, Math.floor(((down.clientY - box.top) / box.height) * pitches.length)))];
    const stop = named(track) ? (audition(track, pitch), null) : sound(track, pitch);
    if (typeof stop === 'function') window.addEventListener('pointerup', stop, { once: true });
  }

  // The wheel scrolls the rows; sideways (or with Shift) it moves along in time, and with Ctrl (a
  // pinch) zooms.
  function wheel(event) {
    const canvas = el('rollCanvas');
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      zoomTime(event.deltaY > 0 ? 1.25 : 0.8, at(canvas, event));
    } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      event.preventDefault();
      setTime(time.start + ((event.deltaX || event.deltaY) / canvas.clientWidth) * time.length);
    }
  }
  function pan(down) {
    if (down.button !== 1 || !['rollCanvas', 'rollRuler', 'velCanvas'].includes(down.target.id)) return;
    down.preventDefault();
    down.stopPropagation();
    const canvas = down.target, begin = time.start, x0 = down.clientX;
    const move = (e) => setTime(begin - ((e.clientX - x0) / canvas.clientWidth) * time.length);
    const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  // ------------------------------------------------------------------- overviews
  // Two little maps under the dock, of the notes and of the devices, each with a box round what is
  // in sight. Pressing or dragging one moves along it, turning the dock to it first.

  let blocks = { track: undefined, list: [], from: 0, size: 1 }; // the devices as last measured
  const ovSeen = new Map(); // canvas -> what it was last drawn from

  function measure() {
    const dock = el('dock'), track = state.selected;
    if (dock.hidden || !dock.scrollWidth) {
      if (blocks.track !== track) {
        const n = 2 + (track?.fx?.length || 0);
        blocks = { track, list: Array.from({ length: n }, (_, i) => [i / n, 1 / n]), from: 0, size: 0 };
      }
      return blocks;
    }
    const box = dock.getBoundingClientRect(), all = dock.scrollWidth, list = [];
    for (const d of dock.querySelectorAll('.device')) {
      const r = d.getBoundingClientRect();
      // (Anything stuck to the edge does not scroll with the rest.)
      if (r.width && getComputedStyle(d).position !== 'sticky') list.push([(r.left - box.left + dock.scrollLeft) / all, r.width / all]);
    }
    return (blocks = { track, list, from: dock.scrollLeft / all, size: dock.clientWidth / all });
  }

  // The notes' map covers the whole of what the roll can scroll over.
  const ovTotal = () => total();

  function ovPaint(canvas, signature, paintIt) {
    const key = `${signature} ${canvas.clientWidth}`;
    if (ovSeen.get(canvas) === key) return;
    ovSeen.set(canvas, key);
    const { g, w, h } = fit(canvas);
    if (w) paintIt(g, w, h);
  }
  function ovBox(g, w, h, from, size) {
    g.strokeStyle = css('--nv-cursor', '#fff');
    g.lineWidth = 2;
    g.strokeRect(from * w + 1, 1, Math.max(4, Math.min(1 - from, size) * w - 2), h - 2);
  }

  function overviews() {
    const track = rollTrack();
    el('ovNotes').hidden = !track;
    if (track) {
      const all = ovTotal(), open = mode === 'notes';
      // Notes taken away can leave the view with nothing of them in sight: brought back.
      if (open && time.start > all - beatSamples()) setTime(time.start);
      const notes = track.notes.map((n) => [beatsToSample(n.start) / all, (n.length * beatSamples()) / all, n.pitch]);
      ovPaint(el('ovNotes'), JSON.stringify([notes, open && time.start / all, open && time.length / all]), (g, w, h) => {
        const pitches = notes.map((n) => n[2]), low = Math.min(...pitches) - 1, high = Math.max(...pitches) + 1;
        g.fillStyle = '#ff9d2e';
        for (const [a, wide, p] of notes) g.fillRect(a * w, 2 + ((high - p) / Math.max(1, high - low)) * (h - 6), Math.max(1, wide * w), 2);
        if (open) ovBox(g, w, h, time.start / all, time.length / all);
      });
    }
    const m = measure(), open = mode !== 'notes' || !track;
    ovPaint(el('ovChain'), JSON.stringify([m.list, open && m.from, open && m.size]), (g, w, h) => {
      g.fillStyle = css('--dim', '#98a0ab');
      for (const [a, wide] of m.list) g.fillRect(a * w + 1, 5, Math.max(2, wide * w - 2), h - 10);
      if (open && m.size) ovBox(g, w, h, m.from, m.size);
    });
  }

  function ovDown(which, down) {
    if (down.button !== 0) return;
    down.preventDefault();
    down.stopPropagation(); // not a press "away" from the notes
    const canvas = el(which);
    // Whatever is in the way goes: the waveform or clip editor, and a dock dragged down to a sliver.
    if (typeof WaveView !== 'undefined' && WaveView.shown()) WaveView.close();
    show(which === 'ovNotes' ? 'notes' : 'devices');
    if (which !== 'ovNotes') {
      if (!state.selected && $('dock').classList.contains('devices')) showMaster(false);
      if ($('dock').clientHeight < 200) {
        delete layout.dock;
        applySizes();
        keepLayout();
        draw();
      }
    }
    const go = (e) => {
      const box = canvas.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      if (which === 'ovNotes') setTime(f * ovTotal() - time.length / 2);
      else {
        const dock = el('dock');
        dock.scrollLeft = f * dock.scrollWidth - dock.clientWidth / 2;
      }
      overviews();
    };
    go(down);
    if (which === 'ovNotes') {
      // Sideways moves along; up and down zooms about the point held.
      const box = canvas.getBoundingClientRect();
      let point = ((down.clientX - box.left) / box.width) * ovTotal();
      stripDrag(canvas, down, (dx, dy) => {
        const was = time.length, size = Math.max(beatSamples(), Math.min(total() * 2, was * stripZoom(dy)));
        const keep = Math.max(0, Math.min(1, (point - time.start) / was));
        point = Math.max(0, Math.min(ovTotal(), point + (dx / box.width) * ovTotal()));
        setTime(point - keep * size, size);
        overviews();
      });
      return;
    }
    const end = () => { window.removeEventListener('pointermove', go); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
    window.addEventListener('pointermove', go);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  for (const id of ['ovNotes', 'ovChain']) el(id).addEventListener('pointerdown', (e) => ovDown(id, e));
  // With no scroll bar, the wheel moves along the devices (unless what is under it scrolls itself).
  el('dock').addEventListener('wheel', (e) => {
    const dock = el('dock');
    if (e.defaultPrevented || e.ctrlKey || e.shiftKey || !e.deltaY || dock.scrollWidth <= dock.clientWidth) return;
    for (let n = e.target; n && n !== dock; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return;
    }
    e.preventDefault();
    dock.scrollLeft += e.deltaY;
  }, { passive: false });
  setInterval(() => { if (state.tracks.length) overviews(); }, 150);

  // ------------------------------------------------------------------- wiring

  el('dockNotes').onclick = () => show('notes');
  el('dockDevices').onclick = () => show('devices');
  el('chainTrack').addEventListener('click', () => show('devices'));
  el('mapToggle').addEventListener('click', () => show('devices'));
  // Back to the devices: the button on the roll, or a click on the track's header.
  el('clipCol').prepend(Object.assign(document.createElement('button'), { id: 'nvClose', textContent: 'Close', title: 'Back to the devices', onclick: () => show('devices') }));
  el('lanes').addEventListener('click', (e) => { if (mode === 'notes' && e.target.closest('.head') && !e.target.closest('button, input, select, label')) show('devices'); });
  // Double-click on a MIDI lane opens its notes.
  el('lanes').addEventListener('dblclick', (e) => {
    const track = rollTrack();
    if (!e.target.matches('canvas[data-index]') || !track || state.tracks[e.target.dataset.index] !== track) return;
    if (track.fold) show('notes'); else MidiClips.open(e.target, track, e);
  });
  // A press on a track, or on empty room around the tracks, goes back to the devices. (The ruler,
  // the scroll bar and the buttons along the top are used while editing, and leave it open.)
  document.addEventListener('pointerdown', (e) => {
    if (mode !== 'notes' || e.button !== 0 || !(e.target instanceof Element)) return;
    // (The clip being edited is not "away".)
    const lane = e.target.closest('#lanes canvas[data-index]'), c = clipNow();
    if (lane && c && state.tracks[lane.dataset.index] === only.track) {
      const at = sampleToBeats(sampleAt(lane, e));
      if (at >= c.start && at < c.start + c.length) return;
    }
    const away = e.target.closest('#lanes, #outputLane, #spectrumLane, #gramLane, #empty, p.help') || ['main', 'editor'].includes(e.target.id);
    if (away && e.detail < 2) show('devices');
  }, true);

  el('nvRegion').onpointerdown = regionDown;
  el('nvFold').onclick = () => { fold = !fold; el('nvFold').className = fold ? 'on' : ''; showRoll(); requestAnimationFrame(centre); };
  el('nvScale').onclick = () => { scale = !scale; el('nvScale').className = scale ? 'on' : ''; drawRoll(); };
  el('nvScaleKey').append(...Harmony.NAMES.map((n, i) => new Option(n, i)));
  el('nvScaleMode').append(...Object.keys(Harmony.SCALES).map((n) => new Option(n, n)));
  for (const id of ['nvScaleKey', 'nvScaleMode']) {
    el(id).onchange = () => {
      const track = rollTrack();
      if (!track) return;
      const t = MidiTools.tools(track);
      t.key = Number(el('nvScaleKey').value);
      t.mode = el('nvScaleMode').value;
      changed(false);
      showChain();
      drawRoll();
    };
  }
  for (const b of document.querySelectorAll('#clipCol [data-do]')) b.onclick = () => change(DOES[b.dataset.do]);
  for (const b of document.querySelectorAll('#clipCol [data-transpose]')) b.onclick = () => transpose(Number(b.dataset.transpose));

  el('nvLoop').onclick = () => { el('loop').click(); draw(); };
  const setRange = (from, len) => {
    if (from === null || len === null || len <= 0) return drawRoll();
    setLoop([Math.max(0, Math.round(beatsToSample(from))), Math.round(beatsToSample(from + len))]);
    draw();
  };
  const loopBeats = () => (state.loop ? [sampleToBeats(state.loop[0]), sampleToBeats(state.loop[1])] : [0, BAR]);
  el('nvLoopFrom').onchange = () => { const [a, b] = loopBeats(); setRange(beatsOf(el('nvLoopFrom').value), b - a); };
  el('nvLoopLength').onchange = () => setRange(loopBeats()[0], beatsOf(el('nvLoopLength').value, 0));
  // Start moves the notes; End and Length stretch them to fit.
  const stretch = (len) => {
    if (len === null || len <= 0) return drawRoll();
    change((t, s) => { const k = len / (s.hi - s.lo); for (const n of s.list) { n.start = s.lo + (n.start - s.lo) * k; n.length *= k; } });
  };
  el('nvStart').onchange = () => {
    const to = beatsOf(el('nvStart').value);
    if (to === null) return drawRoll();
    change((t, s) => { for (const n of s.list) n.start += to - s.lo; });
  };
  el('nvEnd').onchange = () => {
    const to = beatsOf(el('nvEnd').value), track = rollTrack();
    stretch(to === null || !track ? null : to - scope(track).lo);
  };
  el('nvLength').onchange = () => stretch(beatsOf(el('nvLength').value, 0));
  for (const box of document.querySelectorAll('#clipCol input')) box.addEventListener('keydown', (e) => { if (e.key === 'Enter') box.blur(); });

  el('rollRuler').onpointerdown = rulerDown;
  el('rollRuler').oncontextmenu = (e) => { e.preventDefault(); setLoop(null); draw(); };
  el('velCanvas').onpointerdown = velocityDown;
  el('rollKeys').onpointerdown = keyDown;
  el('nvTime').addEventListener('scroll', scrolled);
  el('rollScroll').addEventListener('wheel', wheel, { passive: false });
  el('rollRuler').addEventListener('wheel', wheel, { passive: false });
  el('velCanvas').addEventListener('wheel', wheel, { passive: false });
  el('notesView').addEventListener('pointerdown', pan, true);
  el('notesView').addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  el('rollScroll').addEventListener('scroll', () => Frame.ask(drawRoll));
  el('rollCanvas').addEventListener('pointerdown', () => {
    const track = rollTrack();
    if (track && fold) held = { track, rows: rollPitches(track) };
  }, true);
  window.addEventListener('pointerup', () => { if (held) { held = null; Frame.ask(drawRoll); } });
  new ResizeObserver(() => { if (!el('notesView').hidden) Frame.ask(drawRoll); }).observe(el('notesView'));

  selected();
  return { selected, show, open, editing, inClip, rows, drawn, view };
})();
