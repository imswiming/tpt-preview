// Clips on the track lanes: select, move, trim, split, copy and warp them.
// A track's clips each play a piece of some recording at some time; track.audio is what they add up to.
// A drag along a lane (audio or MIDI) also selects a stretch of time, which can be deleted, dragged
// (with Ctrl or Alt: copied) and made into an instrument or slices.
'use strict';

const clipUi = { picked: new Set(), range: null, drag: null, board: [], notes: null };
const CLIP_BAR = 15; // height of a clip's title bar, in screen pixels
const clipBar = (track) => (track.fold ? 5 : CLIP_BAR); // (a sliver on a folded track)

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
  // (A piece drawn on in the waveform editor still follows on if the join itself is as recorded.)
  const base = (c) => (c.wave ? c.wave.src : c.src), plain = (c, i) => c.src.every((ch, n) => ch[i] === base(c)[n][i]);
  const follows = (a, b) => base(a) === base(b) && a.at + a.len === b.at && a.from + a.len === b.from
    && (a.src === b.src || (plain(a, a.from + a.len - 1) && plain(b, b.from)));
  const out = Array.from({ length: count }, () => new Float32Array(total));
  // Crossfades: at a join both pieces play on past it (as far as their recordings go), equal power.
  const into = new Map(), outOf = new Map();
  for (const a of clips) {
    if (!a.xfade) continue;
    const b = clips.find((o) => o !== a && o.at === a.at + a.len);
    const span = b && crossSpan(a, b);
    if (!span) continue;
    const x = { from: b.at - span.back, len: span.back + span.on, bend: a.xfade.bend, on: span.on, back: span.back };
    outOf.set(a, x);
    into.set(b, x);
  }
  // The gain of one clip at a time on the track.
  const gainAt = (clip, s, fadeIn, fadeOut) => {
    let g = 1;
    const i = s - clip.at, left = clip.at + clip.len - 1 - s;
    const x = into.get(clip), y = outOf.get(clip);
    if (x && s < x.from + x.len) g *= Math.sin((Math.PI / 2) * fadeShape((s - x.from) / x.len, x.bend));
    if (y && s >= y.from) g *= Math.cos((Math.PI / 2) * fadeShape((s - y.from) / y.len, y.bend));
    if (clip.fadeIn && i < clip.fadeIn.len) g *= fadeShape(i / Math.min(clip.fadeIn.len, clip.len), clip.fadeIn.bend);
    if (clip.fadeOut && left < clip.fadeOut.len) g *= fadeShape(left / Math.min(clip.fadeOut.len, clip.len), clip.fadeOut.bend);
    if (fadeIn && i >= 0 && i < fade) g *= i / fade;
    if (fadeOut && left >= 0 && left < fade) g *= left / fade;
    return g;
  };
  const extra = [];
  for (const clip of clips) {
    const soft = !(clip.wx && clip.wx.set.fade === false);
    const fadeIn = soft && !into.has(clip) && clip.from > 0 && !clips.some((o) => follows(o, clip));
    const fadeOut = soft && !outOf.has(clip) && clip.from + clip.len < clip.src[0].length && !clips.some((o) => follows(clip, o));
    const end = clip.at + clip.len;
    // Only the stretches that fade are gone over sample by sample.
    const head = Math.min(end, clip.at + Math.max(fadeIn ? fade : 0, clip.fadeIn ? clip.fadeIn.len : 0, into.has(clip) ? into.get(clip).on : 0));
    const tail = Math.max(head, end - Math.max(fadeOut ? fade : 0, clip.fadeOut ? clip.fadeOut.len : 0, outOf.has(clip) ? outOf.get(clip).back : 0));
    out.forEach((ch, c) => {
      const src = clip.src[Math.min(c, clip.src.length - 1)];
      ch.set(src.subarray(clip.from, clip.from + clip.len), clip.at);
      for (let s = clip.at; s < head; s++) ch[s] *= gainAt(clip, s, fadeIn, fadeOut);
      for (let s = tail; s < end; s++) ch[s] *= gainAt(clip, s, fadeIn, fadeOut);
    });
    if (outOf.has(clip)) extra.push([clip, end, end + outOf.get(clip).on]);
    if (into.has(clip)) extra.push([clip, clip.at - into.get(clip).back, clip.at]);
  }
  for (const [clip, a, b] of extra) {
    out.forEach((ch, c) => {
      const src = clip.src[Math.min(c, clip.src.length - 1)];
      for (let s = Math.max(0, a); s < Math.min(b, total); s++) ch[s] += src[clip.from + s - clip.at] * gainAt(clip, s, false, false);
    });
  }
  return out;
}

// A fade's rise from 0 to 1; `bend` from -1 to 1 bows it down or up.
const fadeShape = (t, bend) => Math.pow(Math.max(0, Math.min(1, t)), Math.pow(4, -(bend || 0)));

// How far either side of a join the two pieces can run on into each other: as long as asked for,
// as far as each has sound past its edge.
function crossSpan(a, b) {
  const half = Math.round(a.xfade.len / 2);
  const on = Math.max(0, Math.min(half, a.src[0].length - a.from - a.len, b.len));
  const back = Math.max(0, Math.min(half, b.from, a.len));
  return on + back ? { on, back } : null;
}

function rebuild(track) {
  track.clips.sort((a, b) => a.at - b.at);
  track.audio = track.built = flatten(track.clips, track.audio.length, track.audio[0].length);
  track.processed = null;
  originals.delete(track);
}

// The piece of a clip between two times on its track.
// (A fade stays with the end it was set on.)
const piece = (clip, from, to) => {
  const part = { ...clip, from: clip.from + (from - clip.at), at: from, len: to - from };
  if (from !== clip.at) delete part.fadeIn;
  if (to !== clip.at + clip.len) { delete part.fadeOut; delete part.xfade; }
  return part;
};
const splitAt = (clips, at) => clips.flatMap((c) => (at > c.at && at < c.at + c.len ? [piece(c, c.at, at), piece(c, at, c.at + c.len)] : [c]));
// Takes the time from `from` to `to` out of the clips.
const clearSpan = (clips, from, to) => splitAt(splitAt(clips, from), to).filter((c) => c.at + c.len <= from || c.at >= to);
const lay = (clips, added) => added.reduce((all, c) => [...clearSpan(all, c.at, c.at + c.len), c], clips);

// The first and last-but-one samples between `lo` and `hi` that differ between two takes.
function changedStretch(was, now, lo, hi) {
  let from = hi, to = lo;
  now.forEach((ch, c) => {
    const old = was[c];
    let a = lo;
    while (a < from && ch[a] === old[a]) a++;
    from = Math.min(from, a);
    let b = hi;
    while (b > to && ch[b - 1] === old[b - 1]) b--;
    to = Math.max(to, b);
  });
  return [from, to];
}

// A track's sound made again from its pieces when only what is inside them has changed (drawn on
// in the waveform editor): what was heard and shown as processed is patched over the changed stretch
// at once, so nothing waits for the whole song to be worked over again.
// (`within`: where on the track the change must be, if the caller knows.)
function rebuildPatched(track, within) {
  const was = track.audio, processed = track.processed;
  rebuild(track);
  const now = track.audio;
  if (now.length !== was.length || now[0].length !== was[0].length) return false;
  const end = now[0].length;
  const [from, to] = changedStretch(was, now, Math.max(0, within ? within[0] : 0), Math.min(end, within ? within[1] : end));
  if (to <= from) { track.processed = processed; return true; }
  now.forEach((ch, c) => Peaks.patched(was[c], ch, from, to));
  if (!processed || processed.length !== now.length) return false;
  // A track the alignment left where it was is heard as it is: nothing more to copy.
  const same = !track.offset && !track.invert && processed.every((p, c) => {
    if (p.length !== now[c].length) return false;
    // (A shift or a flip shows anywhere: samples here and there are enough to tell.)
    for (let i = from; i < to; i += 97) if (p[i] !== was[c][i]) return false;
    for (let i = 0; i < p.length; i += 997) if (p[i] !== was[c][i]) return false;
    return true;
  });
  if (same) { track.processed = now.slice(); return true; }
  const sign = track.invert ? -1 : 1, a = Math.max(0, from + track.offset), b = Math.min(processed[0].length, to + track.offset);
  track.processed = processed.map((p, c) => {
    const out = p.slice(), ch = now[c], old = was[c];
    for (let i = a; i < b; i++) out[i] += sign * (ch[i - track.offset] - old[i - track.offset]);
    if (b > a) Peaks.patched(p, out, a, b);
    return out;
  });
  return true;
}

// After drawing on a clip. The change shows and plays at once; the hits and the alignment, which
// take seconds on a long song, are looked at again once the edits pause.
let waveLater = 0;
function commitWave(track, within) {
  const patched = rebuildPatched(track, within);
  state.gridAuto = false;
  forgetCurves();
  lanes();
  draw();
  clearTimeout(waveLater);
  if (!patched) changed(true);
  else {
    state.stale = true; // (whatever waits for finished results works them out first)
    updateLive();
    if (source && !source.live) audioChanged();
    waveLater = setTimeout(() => changed(true), 2500);
  }
  remember();
}

// ---- history (undo.js keeps it: here each edit is only marked off as a step of its own)

const remember = () => { if (window.Undo) window.Undo.step(); };

// After any edit: make the audio again and let everything else catch up.
function commit(tracks) {
  if (!tracks.length) return;
  tracks.forEach(rebuild);
  state.gridAuto = false; // moving clips about must not change the tempo
  forgetCurves();
  lanes();
  setView(state.view.start, state.view.length);
  changed(true);
  // A warp that follows the tempo belongs to the tempo change.
  if (!following) remember();
}

// ---- notes in a stretch of time (MIDI tracks)

const EPS = 0.002; // beats: what rounding to whole samples can be out by
const rangeBeats = (range) => [sampleToBeats(range.from), sampleToBeats(range.to)];
// A note is in the stretch if it starts there.
const notesIn = (track, a, b) => track.notes.filter((n) => n.start >= a - EPS && n.start < b - EPS);
// Takes them out; one that starts before and rings into the stretch stops at it.
const withoutNotes = (notes, a, b) => notes.filter((n) => !(n.start >= a - EPS && n.start < b - EPS))
  .map((n) => (n.start < a - EPS && n.start + n.length > a + EPS ? { ...n, length: a - n.start } : n));
const addNotes = (notes, added) => [...notes.filter((n) => !added.some((m) => m.pitch === n.pitch && Math.abs(m.start - n.start) < EPS)), ...added]
  .sort((a, b) => a.start - b.start);
function commitNotes(tracks) {
  if (typeof rollPicked !== 'undefined') rollPicked.clear();
  tracks.forEach(notesChanged);
  showRoll();
  draw();
  remember();
}

// The pieces of an audio track's clips in a stretch of song time, without cutting the track.
const piecesIn = (track, from, to) => {
  const a = from - track.offset, b = to - track.offset;
  return splitAt(splitAt(clipsOf(track), a), b).filter((c) => c.at >= a && c.at + c.len <= b);
};

// ---- drawing

// The selection's border, and the stretch of title bar over it: darker, as it is what the selected
// piece is picked up by. Drawn after the clips, over them.
function selectionOver(g, w, h, track) {
  const ratio = window.devicePixelRatio || 1, drag = clipUi.drag, range = clipUi.range;
  const spans = [range && range.track === track && [range.from, range.to], drag && drag.span && drag.to === track && drag.span].filter(Boolean);
  const bar = (track.midi ? CLIP_BAR : clipBar(track)) * ratio;
  // (theme.js turns these into each look's own darker shade.)
  const dark = document.documentElement.dataset.theme === 'light' ? 'rgba(158, 158, 158, .6)' : 'rgba(0, 0, 0, .55)';
  for (const [from, to] of spans) {
    const x = xOf(from, w), wide = Math.max(2 * ratio, xOf(to, w) - x);
    g.fillStyle = dark;
    g.fillRect(x, 0, wide, bar);
    g.fillStyle = 'rgba(255, 190, 70, .9)';
    g.fillRect(x, bar, wide, ratio);
    g.strokeStyle = 'rgba(255, 190, 70, .9)';
    g.lineWidth = 2 * ratio;
    g.strokeRect(x + ratio, ratio, Math.max(0, wide - 2 * ratio), h - 2 * ratio);
  }
}

function drawClips(g, w, h, track) {
  showSelTools();
  const range = clipUi.range, drag = clipUi.drag;
  const shade = (from, to, top, fill) => {
    g.fillStyle = fill;
    g.fillRect(xOf(from, w), top, xOf(to, w) - xOf(from, w), h - top);
  };
  const top = track.midi ? 0 : CLIP_BAR * (window.devicePixelRatio || 1);
  if (range && range.track === track) shade(range.from, range.to, top, 'rgba(255, 190, 70, .22)');
  if (drag && drag.span && drag.to === track) shade(drag.span[0], drag.span[1], top, 'rgba(255, 190, 70, .35)');
  const grip = clipUi.hover;
  const drawGrip = () => {
    if (!grip || grip.track !== track) return;
    const wide = 4 * (window.devicePixelRatio || 1);
    g.fillStyle = '#ff9d2e';
    g.fillRect(Math.max(0, Math.min(w - wide, xOf(grip.at, w) - wide / 2)), 0, wide, h);
  };
  if (track.midi) return drawGrip();
  const ratio = window.devicePixelRatio || 1, bar = clipBar(track) * ratio, shift = track.offset;
  const box = (clip, at, alpha, chosen) => {
    const x = xOf(at + shift, w), width = xOf(at + shift + clip.len, w) - x;
    if (x > w || x + width < 0) return;
    g.globalAlpha = alpha;
    g.fillStyle = '#343536';
    const round = Math.min(6 * ratio, Math.max(0, width / 2));
    g.beginPath();
    g.roundRect(x, 0, Math.max(1, width - 1), bar, [round, round, 0, 0]);
    g.fill();
    g.fillRect(x, bar, ratio, h - bar);
    g.fillRect(x + width - 2 * ratio, bar, ratio, h - bar);
    // The picked ones are outlined, not filled.
    if (chosen) {
      g.strokeStyle = '#ff9d2e';
      g.lineWidth = 2 * ratio;
      // Rounded as the title bar is, and drawn over it.
      g.beginPath();
      const r = Math.max(0, round - ratio);
      g.roundRect(x + ratio, ratio, Math.max(1, width - 1 - 2 * ratio), Math.max(1, h - 2 * ratio), [r, r, 0, 0]);
      g.stroke();
    }
    if (width > 40 * ratio && !track.fold) {
      g.fillStyle = '#d1d2d3';
      g.font = `${10 * ratio}px system-ui`;
      g.save();
      g.beginPath();
      g.rect(x, 0, width - 3, bar);
      g.clip();
      g.fillText(`${clip.raw ? '⇿ ' : ''}${clip.name || track.name}`, x + 4 * ratio, bar - 4 * ratio);
      g.restore();
    }
    g.globalAlpha = 1;
  };
  for (const clip of clipsOf(track)) box(clip, clip.at, 0.85, clipUi.picked.has(clip));
  if (drag) {
    for (const m of drag.moving) {
      if (m.to !== track) continue;
      wave(g, m.ghost, w, h, 'rgba(255, 190, 70, .8)', m.at + shift);
      box(m.clip, m.at, 0.6, true);
    }
  }
  if (!drag && !track.fold) drawFades(g, w, h, track);
  drawGrip();
}

// ---- fades and crossfades: dots at a picked clip's ends, an X under them where two clips meet

const FADE_INSET = 9; // a dot rests this far in from the edge, clear of the edge's own grip
const joinedAfter = (track, a) => clipsOf(track).find((b) => b !== a && Math.abs(b.at - (a.at + a.len)) <= Math.round(state.sr * 0.03));

// Where everything is, in screen pixels of the lane.
function fadeSpots(track, width) {
  const x = (at) => xOf(at + track.offset, width), out = [];
  const top = clipBar(track);
  for (const clip of clipsOf(track)) {
    const x0 = x(clip.at), x1 = x(clip.at + clip.len), next = joinedAfter(track, clip);
    if (clipUi.picked.has(clip) && x1 - x0 > FADE_INSET * 3) {
      out.push({ kind: 'fadeIn', clip, x: Math.max(x0 + FADE_INSET, x(clip.at + (clip.fadeIn?.len || 0))), y: top + 7 });
      out.push({ kind: 'fadeOut', clip, x: Math.min(x1 - FADE_INSET, x(clip.at + clip.len - (clip.fadeOut?.len || 0))), y: top + 7 });
    }
    if (next && (clipUi.picked.has(clip) || clipUi.picked.has(next))) out.push({ kind: 'cross', clip, next, on: !!clip.xfade, x: x(next.at), y: top + 24 });
  }
  return out;
}

// The height of a fade's curve at a pixel, and the stretch it covers.
function fadeLine(track, clip, kind, width, height) {
  const x = (at) => xOf(at + track.offset, width), top = clipBar(track);
  const len = Math.min(clip[kind]?.len || 0, clip.len);
  if (!len) return null;
  const from = x(kind === 'fadeIn' ? clip.at : clip.at + clip.len - len), to = x(kind === 'fadeIn' ? clip.at + len : clip.at + clip.len);
  const y = (px) => {
    const t = (px - from) / (to - from || 1);
    return height - (height - top) * fadeShape(kind === 'fadeIn' ? t : 1 - t, clip[kind].bend);
  };
  return { from, to, y };
}

function crossLines(track, clip, next, width, height) {
  const span = clip.xfade && crossSpan(clip, next);
  if (!span) return null;
  const x = (at) => xOf(at + track.offset, width), top = clipBar(track);
  const from = x(next.at - span.back), to = x(next.at + span.on);
  const at = (px) => (Math.PI / 2) * fadeShape((px - from) / (to - from || 1), clip.xfade.bend);
  return { from, to, up: (px) => height - (height - top) * Math.sin(at(px)), down: (px) => height - (height - top) * Math.cos(at(px)) };
}

function drawFades(g, w, h, track) {
  const ratio = window.devicePixelRatio || 1, width = w / ratio, height = h / ratio;
  const path = (from, to, y) => {
    g.beginPath();
    for (let px = from; px < to; px += 2) g.lineTo(px * ratio, y(px) * ratio);
    g.lineTo(to * ratio, y(to) * ratio);
    g.stroke();
  };
  g.save();
  g.lineWidth = 1.5 * ratio;
  g.strokeStyle = '#ff9d2e';
  for (const clip of clipsOf(track)) {
    for (const kind of ['fadeIn', 'fadeOut']) {
      const line = fadeLine(track, clip, kind, width, height);
      if (line) path(line.from, line.to, line.y);
    }
    const next = clip.xfade && joinedAfter(track, clip);
    const cross = next && crossLines(track, clip, next, width, height);
    if (cross) {
      g.fillStyle = 'rgba(255, 157, 46, .14)';
      g.fillRect(cross.from * ratio, clipBar(track) * ratio, (cross.to - cross.from) * ratio, h - clipBar(track) * ratio);
      path(cross.from, cross.to, cross.up);
      path(cross.from, cross.to, cross.down);
    }
  }
  for (const spot of fadeSpots(track, width)) {
    const x = spot.x * ratio, y = spot.y * ratio, r = 3 * ratio;
    g.fillStyle = spot.kind === 'cross' && !spot.on ? '#343536' : '#ff9d2e';
    g.strokeStyle = '#d1d2d3';
    g.beginPath();
    g.arc(x, y, (spot.kind === 'cross' ? 7 : 4.5) * ratio, 0, 7);
    g.fill();
    g.stroke();
    if (spot.kind !== 'cross') continue;
    g.beginPath();
    g.moveTo(x - r, y - r); g.lineTo(x + r, y + r);
    g.moveTo(x + r, y - r); g.lineTo(x - r, y + r);
    g.stroke();
  }
  g.restore();
}

// What of the above is under the pointer.
function fadeAt(canvas, track, event) {
  if (track.midi || track.fold) return null;
  const box = canvas.getBoundingClientRect(), px = event.clientX - box.left, py = event.clientY - box.top;
  const spot = fadeSpots(track, box.width).find((s) => Math.hypot(s.x - px, s.y - py) <= (s.kind === 'cross' ? 9 : 7));
  if (spot) return spot;
  if (py <= clipBar(track)) return null;
  const on = (line, y) => line && px > line.from + 5 && px < line.to - 5 && Math.abs(y(px) - py) <= 6;
  for (const clip of clipsOf(track)) {
    for (const kind of ['fadeIn', 'fadeOut']) {
      const line = fadeLine(track, clip, kind, box.width, box.height);
      if (on(line, line?.y)) return { kind, clip, bend: true };
    }
    const next = clip.xfade && joinedAfter(track, clip);
    const cross = next && crossLines(track, clip, next, box.width, box.height);
    if (on(cross, cross?.up) || on(cross, cross?.down)) return { kind: 'cross', clip, next, bend: true };
  }
  return null;
}

// A press on a fade or a crossfade: drag it (heard as it moves), right-click to take it away.
function fadeDown(canvas, track, down) {
  if (down.button !== 0 && down.button !== 2) return false;
  const found = fadeAt(canvas, track, down);
  if (!found) return false;
  down.preventDefault();
  let clip = found.clip, moved = false, frame = 0;
  const key = found.kind === 'cross' ? 'xfade' : found.kind;
  const set = (value, more) => {
    const next = { ...clip, ...more, [key]: value };
    if (!value) delete next[key];
    track.clips = clipsOf(track).map((c) => (c === clip ? next : c));
    if (clipUi.picked.delete(clip)) clipUi.picked.add(next);
    clip = next;
  };
  if (down.button === 2) {
    canvas.oncontextmenu = (e) => e.preventDefault();
    if (clip[key]) { set(null); commitWave(track); }
    return true;
  }
  const was = clip[key], x0 = down.clientX, y0 = down.clientY;
  // Making a crossfade closes any sliver of a gap first, then needs sound past the join.
  const cross = () => {
    const gap = found.next.at - (clip.at + clip.len);
    const more = gap ? { len: clip.len + gap } : {};
    const value = { len: Math.round(beatSamples() / 2), bend: 0 };
    if (clip.from + clip.len + gap > clip.src[0].length || !crossSpan({ ...clip, ...more, xfade: value }, found.next)) {
      status('Neither clip has sound past the join to crossfade with: pull one of the edges back to leave some.');
      return false;
    }
    set(value, more);
    return true;
  };
  const apply = () => { frame = 0; rebuildPatched(track); updateLive(); draw(); };
  const go = (e) => {
    if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < 3) return;
    if (!moved) { moved = true; state.previewing = true; if (key === 'xfade' && !clip.xfade) cross(); }
    const now = clip[key] || (key !== 'xfade' && { len: 0, bend: 0 });
    if (!now) return;
    if (found.bend) set({ ...now, bend: Math.max(-1, Math.min(1, (was.bend || 0) + (y0 - e.clientY) / 60)) });
    else if (key === 'xfade') set({ ...now, len: Math.max(64, 2 * Math.abs(sampleAt(canvas, e) - track.offset - found.next.at)) });
    else {
      const at = sampleAt(canvas, e) - track.offset;
      const len = Math.round(Math.max(0, Math.min(clip.len, key === 'fadeIn' ? at - clip.at : clip.at + clip.len - at)));
      set(len > (state.view.length / canvas.clientWidth) * FADE_INSET ? { ...now, len } : null);
    }
    frame = frame || requestAnimationFrame(apply);
  };
  const up = () => {
    window.removeEventListener('pointermove', go);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    cancelAnimationFrame(frame);
    state.previewing = false;
    // A click on the X puts a crossfade there, or takes it away.
    if (!moved) {
      if (key !== 'xfade' || found.bend) return;
      if (clip.xfade) set(null); else if (!cross()) return;
    }
    commitWave(track);
  };
  window.addEventListener('pointermove', go);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  return true;
}

// ---- several pieces made into one

// What Combine would work on: on each track, the pieces under the selection, or the picked ones.
function combinable() {
  const range = clipUi.range && state.tracks.includes(clipUi.range.track) ? clipUi.range : null;
  if (range) {
    const t = range.track, a = range.from - t.offset, b = range.to - t.offset;
    const count = t.midi ? MidiClips.spanned(t, ...rangeBeats(range)).length : clipsOf(t).filter((c) => c.at < b && c.at + c.len > a).length;
    return count > 1 ? [{ t, a: Math.max(0, Math.round(a)), b: Math.round(b) }] : [];
  }
  return audioTracks().map((t) => ({ t, list: pickedOn(t) })).filter((x) => x.list.length > 1)
    .map(({ t, list }) => ({ t, a: Math.min(...list.map((c) => c.at)), b: Math.max(...list.map((c) => c.at + c.len)) }));
}

function combine() {
  const jobs = combinable();
  if (!jobs.length) return false;
  remember();
  const made = new Set(), audio = [];
  let notes = false;
  for (const { t, a, b } of jobs) {
    if (t.midi) {
      MidiClips.merge(t, ...rangeBeats(clipUi.range));
      notesChanged(t);
      notes = true;
      continue;
    }
    // What is heard of the pieces (fades, crossfades, warping and gain as they are), not the effects.
    const whole = flatten(clipsOf(t), t.audio.length, t.audio[0].length);
    const src = whole.map((ch) => { const out = new Float32Array(b - a); out.set(ch.subarray(a, Math.min(b, ch.length))); return out; });
    const first = clipsOf(t).find((c) => c.at + c.len > a);
    const one = { src, from: 0, len: b - a, at: a, name: first ? first.name : t.name };
    t.clips = lay(clipsOf(t), [one]);
    made.add(one);
    audio.push(t);
  }
  clipUi.picked = made;
  if (audio.length) commit(audio);
  if (notes) { lanes(); showRoll(); changed(true); remember(); }
  draw();
  status('Combined into one clip.');
  return true;
}

// ---- a clip's window onto its sound, moved from the editors in the dock

// The clip with its start or end taken to `to`, a sample of its recording, or ('slip') with the
// window beginning there at the same place in the song. It stops at the clips either side.
function windowed(track, clip, edge, to) {
  const others = clipsOf(track).filter((o) => o !== clip), total = clip.src[0].length;
  const before = others.filter((o) => o.at + o.len <= clip.at).reduce((n, o) => Math.max(n, o.at + o.len), 0);
  const after = others.filter((o) => o.at >= clip.at + clip.len).reduce((n, o) => Math.min(n, o.at), Infinity);
  const within = (v, a, b) => Math.round(Math.max(a, Math.min(b, v)));
  let { from, len, at } = clip;
  if (edge === 'slip') from = within(to, 0, total - len);
  else if (edge === 'start') {
    const start = within(to, Math.max(0, from - (at - before)), from + len - 64);
    at += start - from;
    len -= start - from;
    from = start;
  } else len = within(to - from, 64, Math.min(total - from, after - at));
  return { ...clip, from, len, at };
}

// Puts `next` in the clip's place.
function rewindow(track, clip, next) {
  if (next.from === clip.from && next.len === clip.len && next.at === clip.at) return clip;
  delete next.raw; delete next.warp; delete next.to; // (the toolbar's Warp was for the old window)
  remember();
  track.clips = clipsOf(track).map((c) => (c === clip ? next : c));
  commitWave(track);
  return next;
}

// ---- dragging into the empty space under the tracks, for a track of its own

// Whether the pointer is below the last track (over the empty space or the Master lane).
function belowTracks(e) {
  const lanes = [...document.querySelectorAll('#lanes canvas[data-index]')];
  if (!lanes.length) return false;
  const dock = $('dock')?.getBoundingClientRect(), master = $('output')?.closest('.lane').getBoundingClientRect();
  if (dock?.height && e.clientY >= dock.top) return false;
  return e.clientY >= lanes[lanes.length - 1].closest('.lane').getBoundingClientRect().bottom || (!!master?.height && e.clientY >= master.top);
}

// The lane that letting go would make, with what would be on it. `spans` in song samples; none takes it away.
function newLane(spans) {
  let lane = $('newLane');
  if (!spans) { lane?.remove(); return; }
  if (!lane) {
    lane = make('div', { id: 'newLane', className: 'lane' }, make('div', { className: 'head' }, make('div', { className: 'name', textContent: 'New track' })), make('canvas', {}));
    $('lanes').append(lane);
    lane.scrollIntoView({ block: 'nearest' });
  }
  const canvas = lane.querySelector('canvas');
  const { g, w, h, ratio } = fit(canvas);
  g.fillStyle = 'rgba(255, 157, 46, .25)';
  g.strokeStyle = '#ff9d2e';
  g.lineWidth = 2 * ratio;
  for (const [from, to] of spans) {
    g.beginPath();
    g.roundRect(xOf(from, w), ratio, Math.max(2 * ratio, xOf(to, w) - xOf(from, w)), h - 2 * ratio, 4 * ratio);
    g.fill();
    g.stroke();
  }
}

// An empty audio track for clips that are about to be put on it (the caller commits).
function trackFor(clip) {
  const names = new Set(state.tracks.map((t) => t.name));
  let name = clip.name || 'Audio', n = 2;
  while (names.has(name)) name = `${clip.name || 'Audio'} ${n++}`;
  const audio = clip.src.map(() => new Float32Array(1));
  const track = { ...newTrack(name, audio), clips: [], built: audio };
  state.tracks.push(track);
  if (state.mode !== 'multi') setMode('multi');
  return track;
}

// ---- the mouse

function hit(canvas, track, event) {
  const rect = canvas.getBoundingClientRect(), at = sampleAt(canvas, event) - track.offset;
  const near = (state.view.length / rect.width) * 8;
  const clips = clipsOf(track);
  // The nearest end within reach, one of the clip under the pointer first.
  let edge = null, best = Infinity;
  for (const c of clips) {
    const within = at >= c.at && at < c.at + c.len;
    for (const [side, where] of [['left', c.at], ['right', c.at + c.len]]) {
      const off = Math.abs(at - where), far = off + (within ? 0 : near);
      if (off < (within ? Math.min(near, c.len / 3) : near) && far < best) { edge = [c, side]; best = far; }
    }
  }
  return { at, clip: edge ? edge[0] : clips.find((c) => at >= c.at && at < c.at + c.len), edge: edge && edge[1], bar: event.clientY - rect.top < clipBar(track) };
}

// Right-click on the selection or on a clip.
function clipMenu(canvas, track, event) {
  const selected = onSelection(canvas, track, event);
  const clip = !selected && !track.midi && hit(canvas, track, event).clip;
  if (!selected && !clip) return;
  event.preventDefault();
  closeModMenu();
  const item = (textContent, run) => make('button', { textContent, onclick: () => { closeModMenu(); run(); } });
  modMenuBox = make('div', { className: 'modMenu' }, ...(selected
    ? [...(combinable().length ? [item('Combine', combine)] : []), ...(track.midi ? [item('Create MIDI clip', () => { const [a, b] = rangeBeats(clipUi.range); clipUi.range = null; MidiClips.create(track, a, b - a); })] : [item('Edit waveform', () => WaveView.openRange(clipUi.range))]),
      item('Delete selection', removePicked), item('Convert to instrument (sampler)', () => convertRange('instrument')),
      item('Convert to slices (pads)', () => convertRange('slices'))]
    : [...(combinable().length ? [item('Combine', combine)] : []), item('Edit waveform', () => WaveView.open(track, clip)), item('Draw on waveform here', () => WaveView.arrange(track, clip, Math.max(0, (clip.wave?.layers.length || 0) - 1))), item('Convert to drum sampler', () => toDrumSampler(track, clip))]));
  Object.assign(modMenuBox.style, { left: `${Math.min(event.clientX, innerWidth - 220)}px`, top: `${event.clientY}px` });
  canvas.oncontextmenu = (e) => e.preventDefault(); // or the browser's own menu would cover this one
  document.body.append(modMenuBox);
}

// Whether a press is on the selected stretch or one of its edges (then it is for the selection,
// whatever keys are held).
function onSelection(canvas, track, event) {
  const range = clipUi.range;
  if (!range || range.track !== track) return false;
  const when = sampleAt(canvas, event), near = (state.view.length / canvas.getBoundingClientRect().width) * 6;
  const inBar = !track.midi && event.clientY - canvas.getBoundingClientRect().top < clipBar(track);
  return !inBar && when >= range.from - near && when < range.to + near;
}

// Whether a press is on the title bar of a clip, over the selected stretch: dragging from there
// takes just the selected piece, cut out of its clip.
function onSelectedBar(canvas, track, event) {
  const range = clipUi.range;
  if (!range || range.track !== track || track.midi) return false;
  const found = hit(canvas, track, event), when = sampleAt(canvas, event);
  return !!found.clip && found.bar && !found.edge && when >= range.from && when < range.to;
}

function clipDown(canvas, track, down) {
  const found = track.midi ? { at: sampleAt(canvas, down) - track.offset, clip: null, edge: null, bar: false } : hit(canvas, track, down);
  const when = found.at + track.offset;
  const onIt = onSelection(canvas, track, down), byBar = onSelectedBar(canvas, track, down), range = onIt || byBar ? clipUi.range : null;
  const near = (state.view.length / canvas.getBoundingClientRect().width) * 6;
  // An end of the selection being pulled (the nearer one, when it is very short).
  const end = range && !byBar && (Math.abs(when - range.from) < near || Math.abs(when - range.to) < near)
    ? (Math.abs(when - range.from) < Math.abs(when - range.to) ? 'from' : 'to') : null;
  const inRange = !!range && !end && when >= range.from && when < range.to;
  const free = (e) => (e.altKey ? sampleAt(canvas, e) : snap(sampleAt(canvas, e), canvas.clientWidth));
  // Ctrl at any time, or Alt from the press, copies; Alt pressed during a drag leaves the grid.
  const copying = (e) => e.ctrlKey || e.metaKey || down.altKey;
  const loose = (e) => e.altKey && !down.altKey;
  let moved = false, finish = null, drag = null;
  canvas.setPointerCapture(down.pointerId);

  const laneUnder = (e) => {
    const under = [...document.querySelectorAll('#lanes canvas[data-index]')]
      .find((c) => { const r = c.getBoundingClientRect(); return e.clientY >= r.top && e.clientY < r.bottom; });
    return under && state.tracks[Number(under.dataset.index)];
  };

  const startMove = () => {
    remember();
    if (inRange) {
      const moving = track.midi ? [] : piecesIn(track, range.from, range.to)
        .map((c) => ({ clip: c, from: track, to: track, at: c.at, ghost: c.src[0].slice(c.from, c.from + c.len) }));
      drag = clipUi.drag = { moving, to: track, span: [range.from, range.to], by: 0 };
      return;
    }
    if (!clipUi.picked.has(found.clip)) clipUi.picked = new Set([found.clip]);
    const moving = audioTracks().flatMap((t) => clipsOf(t).filter((c) => clipUi.picked.has(c))
      .map((c) => ({ clip: c, from: t, to: t, at: c.at, ghost: c.src[0].slice(c.from, c.from + c.len) })));
    drag = clipUi.drag = { moving };
  };

  // The selection dragged along, and onto another track of its own kind, or below them all.
  const moveRange = (e) => {
    const target = laneUnder(e);
    drag.fresh = belowTracks(e);
    let start = range.from + (sampleAt(canvas, e) - sampleAt(canvas, down));
    start = Math.max(0, loose(e) ? Math.round(start) : snap(start, canvas.clientWidth));
    let by = start - range.from;
    if (drag.moving.length) by = Math.max(by, -Math.min(...drag.moving.map((m) => m.clip.at)));
    if (target && !!target.midi === !!track.midi) drag.to = target;
    drag.by = by;
    drag.span = [range.from + by, range.to + by];
    // On another track it stays at the same time in the song, whatever that track's nudge.
    for (const m of drag.moving) { m.to = drag.to; m.at = Math.max(0, m.clip.at + by + track.offset - drag.to.offset); }
    newLane(drag.fresh && [drag.span]);
  };

  const move = (e) => {
    const target = laneUnder(e);
    const lead = drag.moving.find((m) => m.clip === found.clip) || drag.moving[0];
    if (!lead) return;
    // Snap where the dragged clip starts; everything picked moves by the same amount.
    const moved = lead.clip.at + lead.from.offset + (sampleAt(canvas, e) - sampleAt(canvas, down));
    const start = loose(e) ? Math.round(moved) : snap(moved, canvas.clientWidth);
    const earliest = Math.min(...drag.moving.map((m) => m.clip.at));
    const by = Math.max(-earliest, start - lead.from.offset - lead.clip.at);
    const rows = audioTracks();
    let down2 = target && !target.midi ? rows.indexOf(target) - rows.indexOf(track) : 0;
    down2 = Math.max(-Math.min(...drag.moving.map((m) => rows.indexOf(m.from))), Math.min(rows.length - 1 - Math.max(...drag.moving.map((m) => rows.indexOf(m.from))), down2));
    drag.fresh = belowTracks(e);
    for (const m of drag.moving) { m.at = m.clip.at + by; m.to = drag.fresh ? m.from : rows[rows.indexOf(m.from) + down2]; }
    newLane(drag.fresh && drag.moving.map((m) => [m.at + m.from.offset, m.at + m.from.offset + m.clip.len]));
  };

  // A clip's edge may be drawn out over its neighbours, as far as its recording goes: what it
  // covers is trimmed or taken away (shown as it will be while dragging).
  let beside = null;
  const trim = (e) => {
    const c = found.clip, to = (e.shiftKey ? Math.round(sampleAt(canvas, e)) : free(e)) - track.offset;
    beside = beside || clipsOf(track).filter((o) => o !== c);
    if (found.edge === 'left') {
      const end = c.at + c.len;
      const at = Math.max(0, c.at - c.from, Math.min(end - 64, to));
      c.from += at - c.at;
      c.len = end - at;
      c.at = at;
    } else {
      const highest = c.at + c.src[0].length - c.from;
      c.len = Math.max(64, Math.min(highest, to) - c.at);
    }
    track.clips = [...clearSpan(beside, c.at, c.at + c.len), c].sort((a, b) => a.at - b.at);
  };

  const pick = (a, b) => {
    clipUi.range = a === b ? null : { track, from: Math.max(0, Math.min(a, b)), to: Math.max(a, b) };
    clipUi.picked.clear();
  };

  canvas.onpointermove = (e) => {
    if (!moved && Math.abs(e.clientX - down.clientX) < 4 && Math.abs(e.clientY - down.clientY) < 8) return;
    if (!moved) {
      moved = true;
      if (end) finish = 'resize';
      else if (inRange) { startMove(); finish = 'range'; }
      else if (found.edge) { remember(); clipUi.picked = new Set([found.clip]); finish = 'trim'; }
      else if (found.clip && found.bar) { startMove(); finish = 'move'; }
      else finish = 'select';
    }
    if (finish === 'trim') trim(e);
    else if (finish === 'move') { move(e); canvas.style.cursor = copying(e) || copying(down) ? 'copy' : 'grabbing'; }
    else if (finish === 'range') { moveRange(e); canvas.style.cursor = copying(e) || copying(down) ? 'copy' : 'grabbing'; }
    else if (finish === 'resize') pick(end === 'from' ? range.to : range.from, free(e));
    else pick(free(down), free(e));
    draw();
  };

  canvas.onpointerup = canvas.onpointercancel = (up) => {
    canvas.onpointermove = hoverLane(canvas, track);
    canvas.onpointerup = canvas.onpointercancel = null;
    canvas.style.cursor = '';
    if (!moved) {
      // A plain click: put the cursor there and pick the clip.
      if (down.altKey && !track.midi) return toggleTrackHit(canvas, track, down);
      if (down.ctrlKey || down.metaKey) {
        const at = sampleAt(canvas, down), slack = (state.view.length / canvas.clientWidth) * 5;
        if (onIt && Triggers.near(hitsOf(track), at, slack)) {
          if (Triggers.toggleMarks(track, hitsOf(track), at, at, slack)) audioChanged();
        } else if (found.clip) clipUi.picked[clipUi.picked.has(found.clip) ? 'delete' : 'add'](found.clip);
      } else {
        clipUi.picked = new Set(found.clip && found.bar ? [found.clip] : []);
        clipUi.range = null;
        state.cursor = Math.min(length(), Math.max(0, snapAt(canvas, down)));
        if (source) play(state.cursor);
      }
      return draw();
    }
    clipUi.drag = null;
    newLane(null);
    if (finish === 'trim') return commit([track]);
    if (finish === 'range') {
      if (up.type === 'pointercancel') return draw();
      if (drag.fresh) {
        if (!track.midi && !drag.moving.length) return draw();
        const to = track.midi ? TrackMenu.emptyCopy(track) : trackFor(drag.moving[0].clip);
        drag.to = to;
        for (const m of drag.moving) { m.to = to; m.at = Math.max(0, m.clip.at + drag.by + track.offset); }
      }
      dropRange(range, drag, copying(up) || copying(down));
      return;
    }
    if (finish !== 'move') return draw();
    if (up.type === 'pointercancel') return draw();
    const touched = new Set(), copy = copying(up) || copying(down);
    // Below the tracks: one new track for each track the clips come from.
    if (drag.fresh) {
      const made = new Map();
      for (const m of drag.moving) {
        if (!made.has(m.from)) made.set(m.from, trackFor(m.clip));
        m.at = Math.max(0, m.at + m.from.offset);
        m.to = made.get(m.from);
      }
    }
    for (const m of drag.moving) {
      if (!copy) { m.from.clips = m.from.clips.filter((c) => c !== m.clip); touched.add(m.from); }
      touched.add(m.to);
    }
    const placed = drag.moving.map((m) => ({ to: m.to, clip: { ...m.clip, at: m.at } }));
    for (const p of placed) p.to.clips = lay(clipsOf(p.to), [p.clip]);
    clipUi.picked = new Set(placed.map((p) => p.clip));
    clipUi.range = null;
    commit([...touched]);
  };
}

// Lets go of a dragged selection: it moves there (or a copy does), and stays selected.
function dropRange(range, drag, copy) {
  const from = range.track, to = drag.to;
  if (!drag.by && to === from) return draw();
  clipUi.range = { track: to, from: drag.span[0], to: drag.span[1] };
  select(to);
  if (from.midi) {
    const [a, b] = rangeBeats(range), by = sampleToBeats(drag.span[0]) - a;
    const held = MidiClips.pieces(from, a, b, !copy);
    if (!held.length) return draw();
    MidiClips.lay(to, held, by);
    return commitNotes(to === from || copy ? [to] : [from, to]);
  }
  const added = drag.moving.map((m) => ({ ...m.clip, at: m.at }));
  if (!added.length) return draw();
  if (!copy) from.clips = clearSpan(clipsOf(from), range.from - from.offset, range.to - from.offset);
  to.clips = lay(clipsOf(to), added);
  commit(to === from || copy ? [to] : [from, to]);
}

// The pointer shows what a drag from here would do to the selection.
const hoverLane = (canvas, track) => (event) => {
  const range = clipUi.range;
  let cursor = '';
  if (onSelectedBar(canvas, track, event)) cursor = 'grab';
  else if (onSelection(canvas, track, event)) {
    const when = sampleAt(canvas, event), near = (state.view.length / canvas.clientWidth) * 6;
    cursor = Math.abs(when - range.from) < near || Math.abs(when - range.to) < near ? 'ew-resize' : 'grab';
  }
  const over = !track.midi && event.type !== 'pointerleave' && fadeAt(canvas, track, event);
  if (over) cursor = over.bend ? 'ns-resize' : over.kind === 'cross' ? 'pointer' : 'ew-resize';
  // A clip's end under the pointer shows a grip.
  let grip = null;
  if (!cursor && event.type !== 'pointerleave') {
    if (track.midi) {
      const at = !track.fold && MidiClips.edgeAt(canvas, track, event);
      if (at !== false && at !== null) grip = { track, at };
    } else {
      const found = hit(canvas, track, event);
      if (found.edge) grip = { track, at: found.clip.at + track.offset + (found.edge === 'right' ? found.clip.len : 0) };
    }
    if (grip) cursor = 'ew-resize';
  }
  canvas.style.cursor = cursor;
  canvas.onpointerleave = () => { if (clipUi.hover) { clipUi.hover = null; draw(); } };
  const was = clipUi.hover;
  clipUi.hover = grip;
  if ((was && was.at) !== (grip && grip.at) || (was && was.track) !== (grip && grip.track)) draw();
};

// ---- the selection made into something to play

// What a track sounds like (before its effects) over a stretch of song time.
function heardIn(track, range) {
  const a = Math.round(range.from) - track.offset, b = Math.round(range.to) - track.offset, sign = track.invert ? -1 : 1;
  return track.audio.map((ch) => {
    const out = new Float32Array(b - a);
    for (let i = Math.max(0, a); i < Math.min(b, ch.length); i++) out[i - a] = sign * ch[i];
    return out;
  });
}

// `how` is 'instrument' (the stretch as one sound on a sampler) or 'slices' (cut at its hits, on
// pads). The stretch is taken off its track, and the new one plays it where it was.
function convertRange(how) {
  const range = clipUi.range;
  if (!range || !state.tracks.includes(range.track)) return;
  const from = range.track, audio = heardIn(from, range), len = audio[0].length;
  if (len < 256 || !audio.some((ch) => ch.some((v) => Math.abs(v) >= 1e-4))) { status('There is no sound in the selection.'); return; }
  remember();
  const name = from.name, muted = from.mute, count = state.tracks.length;
  if (how === 'slices') {
    toDrumSampler(from, { src: audio, from: 0, len, at: Math.round(range.from) - from.offset, name });
    from.mute = muted;
    if (state.tracks.length === count) return;
  } else {
    const data = DSP.mono(audio).slice(), sr = state.sr;
    addMidiTrack();
    const made2 = state.selected;
    made2.name = `Sample of ${name}`.slice(0, 30);
    made2.instrument = 'Sampler';
    made2.sample = { data, sr, name, root: 60, start: 0, end: 1, attack: 0, release: 0.002, gainDb: 0, mode: 'once', slicing: 'off', slices: null };
    const [a, b] = rangeBeats(range);
    made2.notes = [{ pitch: 60, start: Math.max(0, a), length: b - a }];
  }
  const track = state.selected;
  // It sounds through the same effects at the same level.
  track.fx = window.ProjectPlain(from.fx);
  if (from.wires) track.wires = window.ProjectPlain(from.wires);
  track.gain = from.gain;
  clipUi.range = null;
  clipUi.picked.clear();
  notesChanged(track);
  if (from.midi) {
    MidiClips.pieces(from, ...rangeBeats(range), true);
    notesChanged(from);
  } else {
    from.clips = clearSpan(clipsOf(from), range.from - from.offset, range.to - from.offset);
    rebuild(from);
    forgetCurves();
  }
  lanes();
  setView(state.view.start, state.view.length);
  showChain();
  showRoll();
  changed(true);
  remember();
  status(how === 'slices' ? `${track.sample.slices.length - 1} slices of the selection are on pads.` : 'The selection is on a new sampler track.');
}

// A little bar of buttons while a stretch is selected.
let selTools = null;
function showSelTools() {
  const range = clipUi.range, want = !clipUi.drag && (range ? state.tracks.includes(range.track) : combinable().length > 0);
  if (!selTools) {
    if (!want) return;
    const button = (textContent, title, onclick) => make('button', { textContent, title, onclick });
    selTools = make('div', { id: 'selTools' }, make('span', { textContent: 'Selection' }),
      button('Edit waveform', 'Draw on the samples of the selection', () => WaveView.openRange(clipUi.range)),
      button('Delete', 'Remove what is selected (Delete)', () => removePicked()),
      button('Combine', 'Make the clips under the selection into one (Ctrl+J)', () => combine()),
      button('To instrument', 'Put the selected sound on a new sampler, playing where it was', () => convertRange('instrument')),
      button('To slices', 'Cut the selected sound at its hits onto pads, playing where it was', () => convertRange('slices')),
      button('✕', 'Deselect (Esc)', () => { clipUi.range = null; draw(); }));
    selTools.style.cssText = 'color:#d1d2d3;position:fixed;left:50%;transform:translateX(-50%);bottom:10px;z-index:40;display:flex;gap:6px;align-items:center;padding:6px 10px;background:#22262d;border:1px solid #ffbe46;border-radius:6px;box-shadow:0 6px 18px #0008';
    document.body.append(selTools);
  }
  selTools.style.display = want ? 'flex' : 'none';
  if (!want) return;
  for (const i of [1, 2, 4, 5, 6]) selTools.children[i].hidden = !range; // (picked clips: only Combine)
  if (range) selTools.children[1].hidden = !!range.track.midi; // no waveform to edit on a MIDI track
  selTools.children[3].hidden = !combinable().length;
}
$('rollCanvas').addEventListener('pointerdown', () => { if (clipUi.range && clipUi.range.track.midi) { clipUi.range = null; draw(); } });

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
  const range = clipUi.range && state.tracks.includes(clipUi.range.track) ? clipUi.range : null;
  if (!clipUi.picked.size && !range) return false;
  remember();
  if (range && range.track.midi) {
    const [a, b] = rangeBeats(range), t = range.track;
    clipUi.range = null;
    if (MidiClips.pieces(t, a, b, true).length) commitNotes([t]);
    else draw();
    return true;
  }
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
  clipUi.notes = null;
  if (range && range.track.midi) {
    const [a, b] = rangeBeats(range);
    clipUi.board = [];
    clipUi.notes = { track: range.track, span: b - a, first: a, list: MidiClips.pieces(range.track, a, b, false) };
    return;
  }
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
// Copied notes, put in at `at` beats on the selected MIDI track (else their own).
function pasteRange(at) {
  const held = clipUi.notes, t = state.selected && state.selected.midi ? state.selected : held.track;
  if (!state.tracks.includes(t) || !held.list.length) return;
  remember();
  MidiClips.lay(t, held.list, at - held.first);
  commitNotes([t]);
}

function paste(when) {
  if (clipUi.notes) return pasteRange(sampleToBeats(when));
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
  // In a patch these keys are about the patch, not what is selected behind it.
  if (document.querySelector('#patchPanel:not([hidden])') && FloatWin.focused() === 'patchPanel') return;
  const ctrl = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
  let used = true;
  if (key === 'delete' || key === 'backspace') used = removePicked();
  else if (ctrl && key === 'j') combine();
  else if (ctrl && key === 'e') splitHere();
  else if (ctrl && key === 'd') {
    const range = clipUi.range;
    copyPicked();
    if (clipUi.notes) { state.selected = range.track; pasteRange(clipUi.notes.first + clipUi.notes.span); }
    else if (clipUi.board.length) paste(clipUi.board.first + clipUi.board.span);
    if (range) { clipUi.range = { track: range.track, from: range.to, to: 2 * range.to - range.from }; draw(); }
  }
  else if (ctrl && key === 'c') copyPicked();
  else if (ctrl && key === 'x') { copyPicked(); removePicked(); }
  else if (ctrl && key === 'v') paste(state.cursor);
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
  if (!clip.raw) return { src: clip.src, from: clip.from, len: clip.len, wave: clip.wave };
  const scale = clip.raw.len / clip.src[0].length;
  return { src: clip.raw.src, wave: clip.raw.wave, from: clip.raw.from + Math.round(clip.from * scale), len: Math.max(1, Math.round(clip.len * scale)) };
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
    made2.push({ t, clip, next: { ...clip, wave: undefined, src, from: 0, len: src[0].length, raw, warp: own, to: bpm } });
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
  if (window.ClipView?.toolbar(list)) return; // (clips warped in the clip view)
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
    await window.ClipView?.follow(); // clips warped in the clip view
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
