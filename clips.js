// Clips on the track lanes: select, move, trim, split, copy and warp them.
// A track's clips each play a piece of some recording at some time; track.audio is what they add up to.
'use strict';

const clipUi = { picked: new Set(), range: null, drag: null, board: [], past: [], future: [] };
const CLIP_BAR = 15; // height of a clip's title bar, in screen pixels

// The clips of a track, made from its recording the first time they are needed.
function clipsOf(track) {
  if (!track.clips) {
    track.clips = [{ src: track.audio, from: 0, len: track.audio[0].length, at: 0, name: track.name }];
    track.built = track.audio;
  }
  return track.clips;
}
const audioTracks = () => state.tracks.filter((t) => !t.midi);

// Lays the clips onto one recording. Cut ends get a 2 ms fade; pieces that still follow on from
// each other are left exactly as they were.
function flatten(clips, channels, least) {
  const total = Math.max(1, clips.length ? clips.reduce((n, c) => Math.max(n, c.at + c.len), 0) : least);
  const count = clips.reduce((n, c) => Math.max(n, c.src.length), channels);
  const fade = Math.round(0.002 * state.sr);
  const follows = (a, b) => a.src === b.src && a.at + a.len === b.at && a.from + a.len === b.from;
  const out = Array.from({ length: count }, () => new Float32Array(total));
  for (const clip of clips) {
    const fadeIn = clip.from > 0 && !clips.some((o) => follows(o, clip));
    const fadeOut = clip.from + clip.len < clip.src[0].length && !clips.some((o) => follows(clip, o));
    out.forEach((ch, c) => {
      const src = clip.src[Math.min(c, clip.src.length - 1)];
      ch.set(src.subarray(clip.from, clip.from + clip.len), clip.at);
      for (let i = 0; i < Math.min(fade, clip.len); i++) {
        if (fadeIn) ch[clip.at + i] *= i / fade;
        if (fadeOut) ch[clip.at + clip.len - 1 - i] *= i / fade;
      }
    });
  }
  return out;
}

function rebuild(track) {
  track.clips.sort((a, b) => a.at - b.at);
  track.audio = track.built = flatten(track.clips, track.audio.length, track.audio[0].length);
  track.processed = null;
  originals.delete(track);
}

// The piece of a clip between two times on its track.
const piece = (clip, from, to) => ({ ...clip, from: clip.from + (from - clip.at), at: from, len: to - from });
const splitAt = (clips, at) => clips.flatMap((c) => (at > c.at && at < c.at + c.len ? [piece(c, c.at, at), piece(c, at, c.at + c.len)] : [c]));
// Takes the time from `from` to `to` out of the clips.
const clearSpan = (clips, from, to) => splitAt(splitAt(clips, from), to).filter((c) => c.at + c.len <= from || c.at >= to);
const lay = (clips, added) => added.reduce((all, c) => [...clearSpan(all, c.at, c.at + c.len), c], clips);

// ---- history

const snapshot = () => audioTracks().map((t) => ({ t, clips: clipsOf(t).map((c) => ({ ...c })) }));
function remember() {
  clipUi.past.push(snapshot());
  if (clipUi.past.length > 50) clipUi.past.shift();
  clipUi.future = [];
}
function travel(from, to) {
  const then = from.pop();
  if (!then) return;
  to.push(snapshot());
  const changedTracks = [];
  for (const { t, clips } of then) {
    if (!state.tracks.includes(t)) continue;
    t.clips = clips;
    changedTracks.push(t);
  }
  clipUi.picked.clear();
  commit(changedTracks);
}

// After any edit: make the audio again and let everything else catch up.
function commit(tracks) {
  if (!tracks.length) return;
  tracks.forEach(rebuild);
  state.gridAuto = false; // moving clips about must not change the tempo
  forgetCurves();
  lanes();
  setView(state.view.start, state.view.length);
  changed(true);
}

// ---- drawing

function drawClips(g, w, h, track) {
  if (track.midi) return;
  const ratio = window.devicePixelRatio || 1, bar = CLIP_BAR * ratio, shift = track.offset;
  const box = (clip, at, alpha, chosen) => {
    const x = xOf(at + shift, w), width = xOf(at + shift + clip.len, w) - x;
    if (x > w || x + width < 0) return;
    g.fillStyle = chosen ? `rgba(255, 190, 70, ${alpha})` : `rgba(120, 140, 170, ${alpha * 0.7})`;
    g.fillRect(x, 0, Math.max(1, width - 1), bar);
    g.fillRect(x, 0, ratio, h);
    g.fillRect(x + width - 2 * ratio, 0, ratio, h);
    if (width > 40 * ratio) {
      g.fillStyle = '#111';
      g.font = `${10 * ratio}px system-ui`;
      g.save();
      g.beginPath();
      g.rect(x, 0, width - 3, bar);
      g.clip();
      g.fillText(`${clip.raw ? '⇿ ' : ''}${clip.name || track.name}`, x + 4 * ratio, bar - 4 * ratio);
      g.restore();
    }
  };
  for (const clip of clipsOf(track)) box(clip, clip.at, 0.85, clipUi.picked.has(clip));
  const range = clipUi.range;
  if (range && range.track === track) {
    g.fillStyle = 'rgba(255, 190, 70, .22)';
    g.fillRect(xOf(range.from, w), bar, xOf(range.to, w) - xOf(range.from, w), h - bar);
  }
  const drag = clipUi.drag;
  if (drag) {
    for (const m of drag.moving) {
      if (m.to !== track) continue;
      wave(g, m.ghost, w, h, 'rgba(255, 190, 70, .8)', m.at + shift);
      box(m.clip, m.at, 0.6, true);
    }
  }
}

// ---- the mouse

function hit(canvas, track, event) {
  const rect = canvas.getBoundingClientRect(), at = sampleAt(canvas, event) - track.offset;
  const near = (state.view.length / rect.width) * 6;
  const clips = clipsOf(track);
  const edge = clips.map((c) => [c, Math.abs(at - c.at) < near ? 'left' : Math.abs(at - c.at - c.len) < near ? 'right' : null]).find((e) => e[1]);
  return { at, clip: edge ? edge[0] : clips.find((c) => at >= c.at && at < c.at + c.len), edge: edge && edge[1], bar: event.clientY - rect.top < CLIP_BAR };
}

// Right-click on a clip.
function clipMenu(canvas, track, event) {
  const { clip } = hit(canvas, track, event);
  if (!clip) return;
  event.preventDefault();
  closeModMenu();
  modMenuBox = make('div', { className: 'modMenu' },
    make('button', { textContent: 'Convert to drum sampler', onclick: () => { closeModMenu(); toDrumSampler(track, clip); } }));
  Object.assign(modMenuBox.style, { left: `${Math.min(event.clientX, innerWidth - 220)}px`, top: `${event.clientY}px` });
  canvas.oncontextmenu = (e) => e.preventDefault(); // or the browser's own menu would cover this one
  document.body.append(modMenuBox);
}

function clipDown(canvas, track, down) {
  const found = hit(canvas, track, down), when = found.at + track.offset;
  const range = clipUi.range;
  const inRange = range && range.track === track && when >= range.from && when < range.to;
  const free = (e) => (e.altKey ? sampleAt(canvas, e) : snap(sampleAt(canvas, e), canvas.clientWidth));
  let moved = false, finish = null, drag = null;
  canvas.setPointerCapture(down.pointerId);

  const startMove = () => {
    remember();
    if (inRange && !found.edge) {
      // Cut the selected stretch free first.
      track.clips = splitAt(splitAt(clipsOf(track), range.from - track.offset), range.to - track.offset);
      clipUi.picked = new Set(track.clips.filter((c) => c.at >= range.from - track.offset && c.at + c.len <= range.to - track.offset));
    } else if (!clipUi.picked.has(found.clip)) clipUi.picked = new Set([found.clip]);
    const moving = audioTracks().flatMap((t) => clipsOf(t).filter((c) => clipUi.picked.has(c))
      .map((c) => ({ clip: c, from: t, to: t, at: c.at, ghost: c.src[0].slice(c.from, c.from + c.len) })));
    drag = clipUi.drag = { moving };
  };

  const move = (e) => {
    const lanesNow = [...document.querySelectorAll('#lanes canvas[data-index]')];
    const under = lanesNow.find((c) => { const r = c.getBoundingClientRect(); return e.clientY >= r.top && e.clientY < r.bottom; });
    const target = under && state.tracks[Number(under.dataset.index)];
    const lead = drag.moving.find((m) => m.clip === found.clip) || drag.moving[0];
    if (!lead) return;
    // Snap where the dragged clip starts; everything picked moves by the same amount.
    let start = lead.clip.at + lead.from.offset + (sampleAt(canvas, e) - sampleAt(canvas, down));
    if (!e.altKey) start = snap(start, canvas.clientWidth);
    const earliest = Math.min(...drag.moving.map((m) => m.clip.at));
    const by = Math.max(-earliest, start - lead.from.offset - lead.clip.at);
    const rows = audioTracks();
    let down2 = target && !target.midi ? rows.indexOf(target) - rows.indexOf(track) : 0;
    down2 = Math.max(-Math.min(...drag.moving.map((m) => rows.indexOf(m.from))), Math.min(rows.length - 1 - Math.max(...drag.moving.map((m) => rows.indexOf(m.from))), down2));
    for (const m of drag.moving) { m.at = m.clip.at + by; m.to = rows[rows.indexOf(m.from) + down2]; }
  };

  const trim = (e) => {
    const c = found.clip, to = free(e) - track.offset;
    const others = clipsOf(track).filter((o) => o !== c);
    if (found.edge === 'left') {
      const end = c.at + c.len;
      const lowest = Math.max(0, c.at - c.from, ...others.filter((o) => o.at + o.len <= c.at).map((o) => o.at + o.len));
      const at = Math.max(lowest, Math.min(end - 64, to));
      c.from += at - c.at;
      c.len = end - at;
      c.at = at;
    } else {
      const highest = Math.min(c.at + c.src[0].length - c.from, ...others.filter((o) => o.at >= c.at + c.len).map((o) => o.at));
      c.len = Math.max(64, Math.min(highest, to) - c.at);
    }
  };

  canvas.onpointermove = (e) => {
    if (!moved && Math.abs(e.clientX - down.clientX) < 4 && Math.abs(e.clientY - down.clientY) < 8) return;
    if (!moved) {
      moved = true;
      if (found.edge) { remember(); clipUi.picked = new Set([found.clip]); finish = 'trim'; }
      else if (found.clip && (found.bar || inRange)) { startMove(); finish = 'move'; }
      else finish = 'select';
    }
    if (finish === 'trim') trim(e);
    else if (finish === 'move') move(e);
    else {
      const a = free(down), b = free(e);
      clipUi.range = a === b ? null : { track, from: Math.max(0, Math.min(a, b)), to: Math.max(a, b) };
      clipUi.picked.clear();
    }
    draw();
  };

  canvas.onpointerup = canvas.onpointercancel = (up) => {
    canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
    if (!moved) {
      // A plain click: put the cursor there and pick the clip.
      if (down.ctrlKey || down.metaKey) {
        if (found.clip) clipUi.picked[clipUi.picked.has(found.clip) ? 'delete' : 'add'](found.clip);
      } else {
        clipUi.picked = new Set(found.clip && found.bar ? [found.clip] : []);
        clipUi.range = null;
        state.cursor = Math.max(0, snapAt(canvas, down));
        if (source) play(state.cursor);
      }
      return draw();
    }
    clipUi.drag = null;
    if (finish === 'trim') return commit([track]);
    if (finish !== 'move') return draw();
    if (up.type === 'pointercancel') return draw();
    const touched = new Set();
    for (const m of drag.moving) {
      m.from.clips = m.from.clips.filter((c) => c !== m.clip);
      touched.add(m.from).add(m.to);
    }
    const placed = drag.moving.map((m) => ({ to: m.to, clip: { ...m.clip, at: m.at } }));
    for (const p of placed) p.to.clips = lay(clipsOf(p.to), [p.clip]);
    clipUi.picked = new Set(placed.map((p) => p.clip));
    clipUi.range = null;
    commit([...touched]);
  };
}

// ---- keys and buttons

const pickedOn = (t) => clipsOf(t).filter((c) => clipUi.picked.has(c));
// What an edit applies to: the picked clips, else every clip of the selected track.
function targets() {
  const chosen = audioTracks().flatMap((t) => pickedOn(t).map((clip) => ({ t, clip })));
  if (chosen.length) return chosen;
  const t = state.selected && !state.selected.midi ? state.selected : audioTracks()[0];
  return t ? clipsOf(t).map((clip) => ({ t, clip })) : [];
}

function removePicked() {
  const range = clipUi.range;
  if (!clipUi.picked.size && !range) return false;
  remember();
  const touched = audioTracks().filter((t) => pickedOn(t).length || (range && range.track === t));
  for (const t of touched) {
    t.clips = range && range.track === t ? clearSpan(t.clips, range.from - t.offset, range.to - t.offset) : t.clips.filter((c) => !clipUi.picked.has(c));
  }
  clipUi.picked.clear();
  clipUi.range = null;
  commit(touched);
  return true;
}

function splitHere() {
  const range = clipUi.range;
  const t = range ? range.track : state.selected;
  if (!t || t.midi) return;
  remember();
  for (const at of range ? [range.from, range.to] : [state.cursor]) t.clips = splitAt(clipsOf(t), at - t.offset);
  commit([t]);
}

function copyPicked() {
  const range = clipUi.range;
  const found = range
    ? splitAt(splitAt(clipsOf(range.track), range.from - range.track.offset), range.to - range.track.offset)
      .filter((c) => c.at >= range.from - range.track.offset && c.at + c.len <= range.to - range.track.offset).map((clip) => ({ t: range.track, clip }))
    : audioTracks().flatMap((t) => pickedOn(t).map((clip) => ({ t, clip })));
  if (!found.length) return;
  const first = range ? range.from : Math.min(...found.map((f) => f.clip.at + f.t.offset));
  const span = range ? range.to - range.from : Math.max(...found.map((f) => f.clip.at + f.clip.len + f.t.offset)) - first;
  clipUi.board = found.map(({ t, clip }) => ({ t, clip: { ...clip }, after: clip.at + t.offset - first }));
  clipUi.board.first = first;
  clipUi.board.span = span;
}

// Puts the copied clips at `when`, on their own tracks (or all on the selected one, if from one).
function paste(when) {
  const board = clipUi.board;
  if (!board.length) return;
  remember();
  const one = board.every((b) => b.t === board[0].t);
  const touched = new Set(), added = [];
  for (const b of board) {
    const t = one && state.selected && !state.selected.midi ? state.selected : b.t;
    if (!state.tracks.includes(t)) continue;
    const clip = { ...b.clip, at: Math.max(0, when + b.after - t.offset) };
    t.clips = lay(clipsOf(t), [clip]);
    added.push(clip);
    touched.add(t);
  }
  clipUi.picked = new Set(added);
  clipUi.range = null;
  commit([...touched]);
}

document.addEventListener('keydown', (event) => {
  if (typingIn(event.target) || (event.target.closest && event.target.closest('#rollPanel'))) return;
  const ctrl = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
  let used = true;
  if (key === 'delete' || key === 'backspace') used = removePicked();
  else if (ctrl && key === 'e') splitHere();
  else if (ctrl && key === 'd') { const range = clipUi.range; copyPicked(); if (clipUi.board.length) paste(clipUi.board.first + clipUi.board.span); if (range) clipUi.range = { track: range.track, from: range.to, to: 2 * range.to - range.from }; }
  else if (ctrl && key === 'c') copyPicked();
  else if (ctrl && key === 'x') { copyPicked(); removePicked(); }
  else if (ctrl && key === 'v') paste(state.cursor);
  else if (ctrl && key === 'z' && !event.shiftKey) travel(clipUi.past, clipUi.future);
  else if (ctrl && (key === 'y' || key === 'z')) travel(clipUi.future, clipUi.past);
  else if (key === 'escape') { clipUi.picked.clear(); clipUi.range = null; draw(); }
  else used = false;
  if (used) event.preventDefault();
});

$('splitHits').onclick = () => {
  const list = targets();
  if (!list.length) return;
  remember();
  const t = list[0].t, lead = Math.round(0.004 * state.sr);
  const hits = DSP.detectOnsets(DSP.mono(t.audio), state.sr);
  for (const at of hits) t.clips = splitAt(clipsOf(t), Math.max(0, at - lead));
  commit([t]);
  status(`${t.name}: ${t.clips.length} clips.`);
};

// ---- tempo and warping

const tempos = new WeakMap(); // recording -> its own tempo
function tempoOf(clip) {
  const raw = clip.raw ? clip.raw.src : clip.src;
  if (!tempos.has(raw)) tempos.set(raw, DSP.detectTempo(DSP.detectOnsets(DSP.mono(raw), state.sr), state.sr));
  return tempos.get(raw);
}

$('detectBpm').onclick = () => {
  const list = targets();
  const bpm = list.length && tempoOf(list[0].clip);
  if (!bpm) return status('Not enough hits in this sample to find a tempo.');
  $('bpm').value = $('bpmTop').value = bpm;
  state.gridAuto = false;
  gridChanged();
  status(`${list[0].t.name}: ${bpm} BPM.`);
};

// The piece of the original recording that a clip (warped or not) plays.
function original(clip) {
  if (!clip.raw) return { src: clip.src, from: clip.from, len: clip.len };
  const scale = clip.raw.len / clip.src[0].length;
  return { src: clip.raw.src, from: clip.raw.from + Math.round(clip.from * scale), len: Math.max(1, Math.round(clip.len * scale)) };
}

// Stretches each clip from its original to `bpm`. Never from an earlier stretch.
async function warpClips(list, bpm) {
  const done = new Map(); // pieces that play the same thing are worked out once
  const made2 = [];
  for (const { t, clip } of list) {
    const own = clip.warp || tempoOf(clip);
    if (!own) { status(`Not enough hits in ${t.name} to know its tempo.`); continue; }
    const raw = original(clip);
    // A clip that hasn't been warped is stretched around its track's own hits (as shown on the lane,
    // and as edited there); one being warped again goes back to its recording and finds them there.
    const mine = !clip.raw && t.hits && t.hits.length
      ? t.hits.map((h) => h - t.offset - clip.at).filter((p) => p >= 0 && p < raw.len) : null;
    const key = `${raw.from} ${raw.len} ${mine ? mine.join(',') : ''}`;
    let cache = done.get(raw.src);
    if (!cache) done.set(raw.src, (cache = new Map()));
    if (!cache.has(key)) {
      const part = raw.src.map((ch) => ch.slice(raw.from, raw.from + raw.len));
      const hits = mine && mine.length ? mine : DSP.detectOnsets(DSP.mono(part), state.sr);
      cache.set(key, engine('warp', { track: part, sr: state.sr, ratio: own / bpm, hits }));
    }
    const src = await cache.get(key);
    made2.push({ t, clip, next: { ...clip, src, from: 0, len: src[0].length, raw, warp: own, to: bpm } });
  }
  return made2;
}

async function applyWarp(results) {
  const touched = new Set();
  const added = [];
  for (const { t, clip, next } of results) {
    if (!t.clips.includes(clip)) continue;
    t.clips = t.clips.filter((c) => c !== clip);
    added.push({ t, next });
    touched.add(t);
  }
  for (const t of touched) {
    // Whole beats stay whole: clips keep their place in beats, and their ends never overlap.
    const mine = added.filter((a) => a.t === t).map((a) => a.next).sort((a, b) => a.at - b.at);
    t.clips = lay(t.clips, mine);
  }
  clipUi.picked = new Set(clipUi.picked.size ? added.map((a) => a.next) : []);
  commit([...touched]);
}

$('warp').onclick = async () => {
  const list = targets();
  if (!list.length) return;
  const bpm = grid().bpm;
  $('warp').disabled = true;
  try {
    remember();
    if (list.every((l) => l.clip.raw)) {
      // Back to how they were.
      applyWarp(list.map(({ t, clip }) => {
        const raw = original(clip);
        const next = { ...clip, ...raw, at: Math.round((clip.at * clip.to) / clip.warp) };
        delete next.raw; delete next.warp; delete next.to;
        return { t, clip, next };
      }));
      status('Warp removed.');
    } else {
      status('Warping…');
      const results = await warpClips(list, bpm);
      for (const r of results) r.next.at = Math.round((r.clip.at * (r.clip.to || r.next.warp)) / bpm);
      if (results.length) {
        await applyWarp(results);
        status(`Warped from ${results[0].next.warp} to ${bpm} BPM.`);
      }
    }
  } finally {
    $('warp').disabled = false;
  }
};

// Warped clips keep to the tempo when it changes.
let following = false;
async function followTempo() {
  if (following) return;
  following = true;
  try {
    for (;;) {
      const bpm = grid().bpm;
      const list = audioTracks().flatMap((t) => (t.clips || []).filter((c) => c.raw && c.to !== bpm).map((clip) => ({ t, clip })));
      if (!list.length) break;
      const results = await warpClips(list, bpm);
      for (const r of results) r.next.at = Math.round((r.clip.at * r.clip.to) / bpm);
      if (!results.length) break;
      await applyWarp(results);
    }
  } finally {
    following = false;
  }
}
