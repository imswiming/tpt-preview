// The editor page. All processing is in dsp.js, run in the background by engine.js.
'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  mode: 'single',
  sr: 48000,
  tracks: [], // { name, audio, gain, mute, solo, invert, offset, processed, info }
  onsets: [],
  reference: 0,
  hear: 'processed',
  view: { start: 0, length: 0 }, // in samples
  cursor: 0,
  stale: true,
  fix: false, // auto-fix cancellation
  find: false, // show what was found
  findings: [], // { name, before, after, spots, track }
  regions: [], // band curve edits, one per window
  selection: null, // [from, to] dragged on the output
  loop: null, // [from, to] dragged on the ruler: what playback repeats, instead of what is on screen
  selected: null, // the track whose chain is shown; null for the master devices
  masterTrack: { name: 'Master', fx: [] }, // the master's own effect chain, like a track's
};
let audioContext, source, startedAt, playRange, timer;
const engine = Engine.start(DSP);
// The latest results from the engine. They stay on screen until newer ones arrive.
const made = { headKey: '', excited: null, original: null, processed: null, unbanded: null, equalised: null, shaped: null, heard: null, parts: null, trim: 1, widened: '' };
// The engine only sends what has changed, so it has to be told when the page no longer has the rest.
let resend = false;
function forgetResults() {
  resend = true;
  Object.assign(made, { headKey: '', excited: null, original: null, processed: null, unbanded: null, equalised: null, shaped: null, heard: null, parts: null, trim: 1, widened: '' });
}

const status = (text) => { $('status').textContent = text; };
const length = () => state.tracks.reduce((n, t) => Math.max(n, t.audio[0].length + Math.max(0, t.offset)), 0);
// Where the song's content ends: the last clip, note or automation point (four bars if none).
// (The buffers can be longer: silence left by a deleted clip, an empty track made at full length.)
function songEnd() {
  let end = 0;
  const point = (list) => { for (const a of list || []) for (const p of a.points) if (p[0] > end) end = p[0]; };
  for (const t of state.tracks) {
    if (t.midi) {
      const held = (t.midiClips && t.midiClips.length ? t.midiClips : t.notes) || [];
      for (const x of held) end = Math.max(end, beatsToSample(x.start + x.length) + Math.max(0, t.offset));
    } else if (!t.bus) for (const c of clipsOf(t)) end = Math.max(end, c.at + c.len + t.offset);
    point(t.instAuto);
    for (const f of t.fx) point(f.auto);
  }
  for (const f of state.masterTrack.fx) point(f.auto);
  return Math.round(end) || (state.tracks.length ? Math.round(beatsToSample(16)) : 0);
}

// The tracks this mode works on: single-track mode only ever uses the selected one.
const active = () => (state.mode === 'single' ? state.tracks.slice(state.reference, state.reference + 1) : state.tracks);

// A track as the user has set it up: moved and flipped, padded to the project length.
function prepared(track, total = length()) {
  return track.audio.map((ch) => {
    const out = new Float32Array(total);
    const sign = track.invert ? -1 : 1;
    for (let i = Math.max(0, track.offset); i < total && i - track.offset < ch.length; i++) out[i] = sign * ch[i - track.offset];
    return out;
  });
}

// The same, a piece at a time: copying minutes of sound for every track in one go holds the page up.
async function preparedSoon(track, total = length()) {
  const { offset, invert, audio } = track, out = [];
  for (const ch of audio) {
    const copy = new Float32Array(total), end = Math.min(total, ch.length + offset);
    for (let a = Math.max(0, offset); a < end; a += 1 << 19) {
      const b = Math.min(end, a + (1 << 19));
      if (invert) for (let i = a; i < b; i++) copy[i] = -ch[i - offset];
      else copy.set(ch.subarray(a - offset, b - offset), a);
      await nextTask();
    }
    out.push(copy);
  }
  return out;
}

// ----------------------------------------------------------------- beat grid

const grid = () => ({ bpm: Number($('bpm').value) || 120, offset: Number($('beatOffset').value) || 0 });
const beatSamples = () => (60 / grid().bpm) * state.sr;

// The steps the ruler can count in, in beats; the finest one that still leaves room for a label.
const BEAT_STEPS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32, 64, 128];
function rulerStep(width, minPx = 64) {
  const px = (width / state.view.length) * beatSamples(); // pixels in one beat
  return BEAT_STEPS.find((s) => s * px >= minPx) || BEAT_STEPS[BEAT_STEPS.length - 1];
}

// "2.3" is bar 2, beat 3; "2.3.2" is the second quarter of that beat.
function beatText(sample, step) {
  const b = (sample - grid().offset * state.sr) / beatSamples();
  const whole = Math.floor(b + 1e-9), bar = Math.floor(whole / 4) + 1, inBar = ((whole % 4) + 4) % 4 + 1;
  if (step >= 4) return `${bar}`;
  if (step >= 1) return `${bar}.${inBar}`;
  return `${bar}.${inBar}.${Math.round((b - whole) * 4 + 1e-9) + 1}`;
}

// The grid's step in beats at this zoom, for the lines that are drawn and for what snaps to them:
// bars, beats, then down to 1/64 notes; 0 where zoomed so far in that nothing snaps.
const GRID_STEPS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 4, 16, 64, 256];
const gridStep = (pxPerBeat) => (pxPerBeat / 16 > 48 ? 0 : GRID_STEPS.find((s) => s * pxPerBeat >= 12) || 256);

// Alternate beats (or bars, or quarters of a beat, as the zoom has it) shaded, with the grid's lines,
// over a picture that shows beats `left` to `right`. Nothing before beat `first`.
function beatShade(g, w, h, left, right, { top = 0, lines = true, first = -Infinity } = {}) {
  const px = w / (right - left);
  if (!(px > 0 && px < 1e7)) return;
  const band = [0.25, 1, 4, 16, 64, 256].find((b) => b * px >= 40) || 1024;
  const X = (beat) => (beat - left) * px, from = Math.max(left, first);
  g.fillStyle = 'rgba(128, 140, 170, .075)';
  for (let k = Math.floor(from / band); k * band < right; k++) {
    if (!(k & 1)) continue;
    const a = X(Math.max(k * band, first));
    g.fillRect(a, top, X((k + 1) * band) - a, h - top);
  }
  if (!lines) return;
  const step = gridStep(px) || 1 / 16;
  for (let k = Math.ceil(from / step - 1e-9); k * step < right; k++) {
    const beat = k * step, bar = Math.abs(beat / 4 - Math.round(beat / 4)) < 1e-9, whole = Math.abs(beat - Math.round(beat)) < 1e-9;
    g.fillStyle = bar ? 'rgba(120, 160, 255, .3)' : whole ? 'rgba(120, 160, 255, .15)' : 'rgba(120, 160, 255, .08)';
    g.fillRect(Math.round(X(beat)), top, 1, h - top);
  }
}

// The nearest grid line, when snapping is on.
function snap(sample, width = $('ruler').clientWidth) {
  return width ? snapBy(sample, state.view.length / width) : sample;
}
// The same for a picture of its own, showing `perPx` samples of the song to a pixel.
function snapBy(sample, perPx) {
  if (!$('snapBeats').checked) return sample;
  const step = gridStep(beatSamples() / perPx) * beatSamples(), first = grid().offset * state.sr;
  if (!step) return Math.round(sample);
  return Math.max(0, Math.round(first + Math.round((sample - first) / step) * step));
}
// (Alt held: exactly where the pointer is.)
const snapAt = (canvas, event) => (event.altKey ? Math.round(sampleAt(canvas, event)) : snap(sampleAt(canvas, event), canvas.clientWidth));

// What is behind the arrangement's lanes, and so behind every editor of sound and notes: --bg as it
// is written (theme.js turns it into the theme's own, for canvases as for the style sheet).
const laneColour = () => '#14161a';

// The shaded beats and grid lines, in every view of the song.
function beatLines(g, w, h) {
  const left = sampleToBeats(state.view.start);
  beatShade(g, w, h, left, left + state.view.length / beatSamples(), { first: sampleToBeats(0) });
}

function settings() {
  const value = (id) => Number($(id).value);
  return {
    sensitivity: value('sensitivity'), minGapMs: value('minGapMs'), strength: value('strength'),
    lowHz: value('lowHz'), highHz: value('highHz'), windowMs: value('windowMs'), targetMs: value('targetMs'),
    preMs: value('preMs'), maxMs: value('maxMs'), auto: $('auto').checked, perHit: $('perHit').checked,
  };
}

// ------------------------------------------------------------------ processing

// Jobs run one at a time. However often something changes while one runs, only the newest
// version is worked out next, so dragging never builds a queue.
let analysing = null, analyseAgain = null, rendering = null, renderAgain = false;

function process(redetect = false) {
  clearTimeout(timer);
  analyseAgain = { redetect: redetect || !!(analyseAgain && analyseAgain.redetect) };
  analysing = analysing || (async () => {
    try {
      while (analyseAgain) {
        const { redetect: detect } = analyseAgain;
        analyseAgain = null;
        await analyse(detect);
      }
    } catch (e) {
      console.error(e);
      status('Something went wrong while processing.');
    } finally {
      analysing = null;
    }
  })();
  return analysing;
}

// ---------------------------------------------------------------- hits on each track

// A track's own hits, found from its own sound (the first track's still drive the alignment). They
// are shown on its lane, can be added and removed there with Alt+click, and are what Warp and the
// track's own effects follow. A track with none found falls back to the shared hits.
// An instrument track's hits are where its notes start: there is no recording to find them in.
const noteHits = (tracks) => {
  const { offset } = grid(), beat = beatSamples(), at = new Set();
  for (const t of tracks) for (const n of (t.notes ? MidiTools.played(t) : [])) at.add(Math.round(offset * state.sr + n.start * beat));
  return [...at].sort((a, b) => a - b);
};
const hitsOf = (track) => (track.hits && track.hits.length ? track.hits : track.midi ? noteHits([track]) : state.onsets);
// The whole song's, for the master: those found in the recordings, else every instrument's notes.
const songHits = () => (state.onsets.length ? state.onsets : noteHits(active().filter((t) => t.midi)));

async function detectTrackHits() {
  const options = { sensitivity: Number($('sensitivity').value), minGapMs: Number($('minGapMs').value) };
  const list = state.tracks.filter((t) => !t.midi && !t.bus && t.audio);
  await Promise.all(list.map(async (t) => {
    const same = t.hitsFor && t.hitsFor.audio === t.audio && t.hitsFor.offset === t.offset &&
      t.hitsFor.sensitivity === options.sensitivity && t.hitsFor.minGapMs === options.minGapMs;
    if (same) return;
    const found = await engine('hits', { track: t.audio, sr: state.sr, options });
    if (!state.tracks.includes(t)) return;
    t.hitsFor = { audio: t.audio, offset: t.offset, ...options };
    t.hits = found.map((o) => o + t.offset);
  }));
  lanes();
  audioChanged();
}

// Alt+click on a track adds a hit there, or takes away the one that is there.
function toggleTrackHit(canvas, track, event) {
  const at = sampleAt(canvas, event);
  const near = (state.view.length / canvas.clientWidth) * 6;
  const hits = (track.hits || []).slice();
  const found = hits.findIndex((o) => Math.abs(o - at) < near);
  if (found >= 0) hits.splice(found, 1);
  else hits.push(Math.round(at)), hits.sort((a, b) => a - b);
  track.hits = hits;
  audioChanged();
  draw();
}

async function analyse(redetect) {
  if (!state.tracks.length) return;
  const worked = active().filter((t) => !t.midi && !t.bus);
  const chosen = state.tracks[state.reference];
  const ref = chosen && !chosen.midi && !chosen.bus ? chosen : worked[0];
  if (!worked.length) {
    state.onsets = [];
    state.findings = [];
    state.stale = false;
    status('Draw notes, or add audio.');
    lanes();
    audioChanged();
    return;
  }
  const at = Math.max(0, worked.indexOf(ref)), tracks = [];
  for (const t of worked) tracks.push(await preparedSoon(t));
  const whole = redetect && ref ? await preparedSoon(ref) : null;
  const reply = await engine('align', {
    sr: state.sr, mode: state.mode, fix: state.fix, find: state.find, options: settings(),
    reference: at, index: state.tracks.indexOf(ref),
    tracks, names: worked.map((t) => t.name),
    onsets: redetect ? null : state.onsets, ref: whole,
  });
  await Peaks.prepare(reply.result.flat()); // for their pictures, a piece at a time
  // A newer change is waiting, or the tracks have changed under this one.
  if (analyseAgain || worked.some((t) => !state.tracks.includes(t))) return;
  state.onsets = reply.onsets;
  state.findings = reply.findings.map((f) => ({ ...f, track: state.mode === 'multi' ? state.tracks.indexOf(worked[f.track]) : f.track }));
  state.tracks.forEach((t) => { if (!t.midi) t.processed = null; t.info = ''; });
  worked.forEach((t, i) => {
    t.processed = t.layer ? tracks[i] : state.mode === 'multi' && t.slide ? reply.result[i].map((ch) => slid(ch, t.slide)) : reply.result[i];
  });
  for (const r of reply.report) {
    if (worked[r.track].layer) continue;
    worked[r.track].info =
      `${Math.abs(r.delayMs).toFixed(2)} ms ${r.delayMs >= 0 ? 'late' : 'early'}${r.inverted ? ', flipped' : ''}. ` +
      `Match ${percent(r.before)} → ${percent(r.after)}`;
  }
  for (const r of reply.fixes) {
    if (!r.done && !worked[r.track].layer) worked[r.track].info = 'Left as it was: no change measured better.';
  }
  state.stale = false;
  detectTrackHits();
  showFindings();
  const single = state.mode === 'single';
  status(`${state.onsets.length} hits. ${single || worked.length > 1 ? 'Processed.' : 'Add a second track to align.'}`);
  if (state.gridAuto && state.onsets.length > 2) {
    state.gridAuto = false;
    if (reply.grid) { $('bpm').value = reply.grid.bpm; $('beatOffset').value = reply.grid.offset; tempoIs(); tempoMoved(); }
  }
  lanes();
  audioChanged();
}

// When reworking everything is slow (a long song), the stretch around the playback bar is done first
// and put into what is on show, while the rest catches up behind it.
let patching = false, patchAgain = false, renders = 0;
async function patchAhead() {
  if (renderMs <= 120 && length() < 30 * state.sr) return;
  if (patching) { patchAgain = true; return; }
  patching = true;
  try {
    do {
      const started = performance.now();
      patchAgain = false;
      const tracks = active(), fx = fxNow(), sr = state.sr, began = renders;
      // Only for what a short piece can be worked out from: the tracks' chains, the transient lab,
      // band curves (each has a window of its own) and the equalizer.
      const slow = [['Beat grid & align', fx.quantize], ['De-flange', fx.deflange], ['Band shift', fx.shift],
        ['Harmonics', fx.harm], ['Spectral limiter', fx.spectral], ['Limiter', fx.limit], ['Widener', fx.widen]].filter(([, on]) => on).map(([name]) => name);
      if (slow.length) AppLog.add(`the whole song has to be reworked before this is heard, because of: ${slow.join(', ')}`);
      if (!made.heard || state.hear !== 'processed' || Number($('wet').value) < 1 || $('monoCheck').checked
        || !tracks.every((t) => t.processed) || slow.length) return;
      // What is about to be heard when playing, else what is on screen.
      const total = made.heard[0].length, shown = !source && state.view.length <= 20 * sr;
      const at = position();
      const from = Math.max(0, Math.round(shown ? state.view.start : at - (source ? sr / 2 : 2 * sr)));
      const to = Math.min(total, Math.round(shown ? state.view.start + state.view.length : at + 8 * sr));
      if (to <= from) return;
      let start = Math.max(0, from - sr / 2), end = Math.min(total, to + sr / 2);
      // A band window heard in this stretch is worked from the whole of it, and as far as it reaches.
      const regions = fx.regions.filter((r) => r.start < to && r.start + DSP.bandReach(r, sr) > from);
      for (const r of regions) {
        start = Math.max(0, Math.min(start, r.start - sr / 2));
        end = Math.min(total, Math.max(end, r.end, r.start + DSP.bandReach(r, sr)));
      }
      const onsets = songHits().map((o) => o - start);
      const mix = [new Float32Array(end - start), new Float32Array(end - start)];
      for (const t of tracks.filter((x) => !Route.silenced(x, tracks))) {
        const ducks = ducksFor(t).map((d) => ({ ...d, regions: d.regions.map(([a, b]) => [a - start, b - start]) }));
        const out = await previewEngine('chain', { track: t.processed.map((ch) => ch.slice(start, end)), sr, fx: Triggers.shift(chainOf(t), start), onsets: hitsOf(t).map((o) => o - start), ducks });
        mix.forEach((ch, c) => {
          const src = out[Math.min(c, out.length - 1)];
          for (let i = 0; i < src.length && i < ch.length; i++) ch[i] += src[i] * t.gain;
        });
      }
      // (The lab needs to know the hits inside this piece only.)
      const hits = onsets.filter((o) => o >= 0 && o < end - start);
      const early = fx.lab ? DSP.remakeHits(mix, sr, hits, fx.lab) : mix;
      const banded = regions.length ? await previewEngine('bands', {
        track: early, sr, regions: regions.map((r) => ({ ...r, start: r.start - start, end: r.end - start })),
      }) : early;
      // (With band windows, the master's own chain too, as the whole mix has it.)
      const chained = fx.regions.length && fx.master ? await previewEngine('chain', { track: banded, sr, onsets, fx: Triggers.shift(fx.master, start) }) : banded;
      const master = fx.eq ? await previewEngine('chain', {
        track: chained, sr, onsets, fx: [{ type: 'graph', on: true, params: { bands: fx.eq.bands, linear: fx.eq.linear } }],
      }) : chained;
      // A full result that arrived meanwhile is newer than this.
      if (renders !== began || !made.heard || made.heard[0].length !== total) continue;
      // A long recording is copied a piece at a time, so as not to hold the page up.
      const put = async (whole, piece) => {
        const out = [];
        for (const [c, ch] of whole.entries()) {
          const next = new Float32Array(ch.length);
          for (let a = 0; a < ch.length; a += 1 << 19) {
            next.set(ch.subarray(a, a + (1 << 19)), a);
            await nextTask();
          }
          next.set(piece[Math.min(c, piece.length - 1)].subarray(from - start, to - start), from);
          Peaks.patched(ch, next, from, to);
          out.push(next);
        }
        return out;
      };
      const heard = await put(made.heard, master);
      // And into what the player is playing from, so it is heard now.
      const head = source && source.live ? (livePlan(true) || {}).head : null;
      const name = (head === 'processed' || head === 'equalised') && made[head] && made[head][0].length === total ? head : null;
      const played = name && await put(made[name], name === 'processed' ? banded : master);
      if (renders !== began || !made.heard || made.heard[0].length !== total) continue;
      made.heard = heard;
      if (source && source.live) {
        if (played) {
          made[name] = played;
          made.headKey = livePlan(true).key;
        }
        updateLive();
      } else if (source) play(position());
      draw();
      drawEq();
      AppLog.add('updated around the playback bar first', performance.now() - started);
    } while (patchAgain);
  } catch (e) {
    console.error(e);
  } finally {
    patching = false;
  }
}

// Make the mix again. A playing sound is swapped for the new one when it is ready.
// A patch effect's clocks and shapes run to the tempo, which it is told with its settings (wherever
// in a chain it sits). Says whether any had to be told.
function tempoToPatches() {
  const { bpm, offset } = grid();
  let told = false;
  const visit = (node) => {
    if (!node || typeof node !== 'object' || ArrayBuffer.isView(node)) return;
    // The glitch sequencer is told the tempo, where bar one is, and the notes that choose its scenes.
    if (node.type === 'glitch' && node.params && node.params.scenes) {
      const from = node.params.trigger !== 'host' && state.tracks.find((t) => t.id === node.params.source);
      const step = node.params.quantize || 0, beat = 60 / bpm;
      const notes = !from ? [] : MidiTools.played(from).map((n) => {
        const start = step ? Math.ceil(n.start / step - 1e-6) * step : n.start;
        return { at: offset + start * beat, end: offset + Math.max(start, n.start + n.length) * beat, scene: n.pitch - 36 };
      }).filter((n) => n.scene >= 0 && n.scene < 16).sort((a, b) => a.at - b.at);
      if (node.params.bpm !== bpm || node.params.offset !== offset || JSON.stringify(node.params.notes) !== JSON.stringify(notes)) {
        node.params = { ...node.params, bpm, offset, notes };
        told = true;
      }
    }
    if (node.type === 'blockfx' && node.params && node.params.slots && node.params.bpm !== bpm) { node.params = { ...node.params, bpm }; told = true; }
    if (node.type === 'vise' && node.params && node.params.bpm !== bpm) { node.params = { ...node.params, bpm }; told = true; }
    if (node.type === 'patch' && node.params && node.params.patch && node.params.bpm !== bpm) { node.params = { ...node.params, bpm }; told = true; }
    Object.values(node).forEach(visit);
  };
  for (const track of [...state.tracks, state.masterTrack]) visit(track.fx);
  return told;
}

function audioChanged() {
  if (typeof OnOff !== 'undefined') OnOff.check(); // a switch thrown by hand takes over from its blocks
  if (typeof stampCurves === 'function') stampCurves();
  if (typeof bandsSync === 'function') bandsSync(); // flat band curves are dropped
  if (typeof reenableShown === 'function') reenableShown();
  if (typeof adoptMasterEq === 'function') adoptMasterEq();
  tempoToPatches();
  Triggers.sync();
  if (typeof Replay !== 'undefined') Replay.changed();
  if (typeof feedMods === 'function') feedMods();
  if (typeof ModRack !== 'undefined') { if (!pointerHeld) ModRack.refresh(); ModRack.compile(); }
  if (typeof subsTouched === 'function') subsTouched();
  renderAgain = true;
  updateLive(); // what can be done while playing is heard at once
  // Playing a finished mix when the change can be made as it plays: switch over now.
  if (source && !source.live && liveIn.get(audioContext) && playablePlan()) play(position());
  // The pictures on the effects follow their knobs at once.
  if (typeof drawFxViews === 'function') drawFxViews();
  // (With every track ready for the player, nothing needs patching in ahead of the full rework.)
  if (livePlan()?.key !== 'banded') patchAhead();
  rendering = rendering || (async () => {
    try {
      await nextTask(); // let the rest of this change happen first, and the page answer the mouse
      while (renderAgain) {
        // While something is being dragged, don't keep reworking the whole file if the player
        // already has the change, or if it is slow to do: once, when it is let go.
        if (pointerHeld && (renderMs > 600 || (source && source.live && fresh(livePlan())))) { heldBack = true; renderAgain = false; break; }
        renderAgain = false;
        await readyOriginals();
        const job = renderJob();
        if (!job) continue;
        const { key } = livePlan() || {}, quickKey = (livePlan(true) || {}).key;
        const began = performance.now();
        let said = false; // a long wait should not look like nothing happening
        const slow = setTimeout(() => { said = true; status('Processing the change…'); }, 1000);
        const reply = await engine('render', job).finally(() => clearTimeout(slow));
        if (said) status('Processed.');
        if (reply.trouble) status(reply.trouble);
        // Kept even if this reply turns out to be out of date: the engine sends each one only once.
        for (const [key, chain, audio] of reply.ownStems || []) ownStems.set(key, { fx: chain, audio });
        renderMs = performance.now() - began;
        if (reply.heard) await Peaks.prepare(reply.heard); // for its picture, a piece at a time
        if (!active().every((t) => t.processed)) { resend = true; continue; } // the tracks changed underneath
        renders++;
        for (const [what, ms] of reply.took || []) AppLog.add(`  of which ${what}`, ms);
        const newSound = 'heard' in reply;
        Object.assign(made, reply);
        made.headKey = key;
        made.quickKey = quickKey;
        updateLive();
        showTrim();
        $('wReadout').textContent = made.widened;
        draw();
        if (newSound && source && !source.live) play(position());
      }
    } catch (e) {
      console.error(e);
      status('Something went wrong while processing.');
    } finally {
      rendering = null;
    }
  })();
  return rendering;
}

let pointerHeld = false, heldBack = false, renderMs = 0;
addEventListener('pointerdown', () => { pointerHeld = true; }, true);
for (const type of ['pointerup', 'pointercancel', 'contextmenu', 'dragend']) { // a menu or a drag swallows the release
  addEventListener(type, () => {
    pointerHeld = false;
    setTimeout(() => { if (heldBack) { heldBack = false; audioChanged(); } }, 0); // after the control's own handling
  }, true);
}

// Wait until the results match the settings.
async function settled() {
  if (state.stale) process(true);
  for (;;) {
    // Granular tracks still being worked out, then everything that follows from them.
    const busy = state.tracks.map((t) => t.waiting).find(Boolean) || analysing || rendering;
    if (!busy) break;
    await busy;
  }
}

// Audio goes to the engine once; jobs then name it by number.
let audioKeys = new WeakMap(), originals = new WeakMap(), lastKey = 0, held = new Set();
const ownStems = new Map(); // audio key -> { fx, audio }: a track after its effects

// Each track as recorded, moved and flipped, as renderJob sends it: kept until that changes.
const originalTag = (t, total) => `${t.offset} ${t.invert} ${total}`;
async function readyOriginals() {
  const total = length();
  for (const t of active()) {
    const tag = originalTag(t, total);
    if (originals.get(t)?.tag !== tag) originals.set(t, { tag, audio: await preparedSoon(t, total) });
  }
}

function renderJob() {
  Triggers.sync();
  const tracks = active();
  busSound(tracks);
  if (!tracks.length || !tracks.every((t) => t.processed)) return null;
  const total = length(), routes = Route.plan(tracks);
  const add = [], used = new Set();
  const key = (audio) => {
    if (!audioKeys.has(audio)) audioKeys.set(audio, ++lastKey);
    const k = audioKeys.get(audio);
    used.add(k);
    if (!held.has(k)) { held.add(k); add.push([k, audio]); }
    return k;
  };
  const original = (t) => {
    const tag = originalTag(t, total);
    let kept = originals.get(t);
    if (!kept || kept.tag !== tag) originals.set(t, (kept = { tag, audio: prepared(t, total) }));
    return kept.audio;
  };
  // The engine keeps every track's audio and finished effects, heard or not, so that unmuting or
  // ending a solo doesn't have to work them all out again.
  tracks.forEach((t) => { key(original(t)); key(t.processed); });
  const heardTracks = tracks.filter((t) => (routes ? routes.get(t.id).heard : !Route.silenced(t, tracks)))
    .map((t) => ({ original: key(original(t)), processed: key(t.processed), gain: t.gain, fx: chainOf(t), ducks: ducksFor(t), onsets: hitsOf(t), ...routeOf(t, routes) }));
  const again = resend;
  resend = false;
  const drop = [...held].filter((k) => !used.has(k));
  drop.forEach((k) => { held.delete(k); ownStems.delete(k); });
  return {
    resend: again, vstStreams: VSTLive.possible(), add, drop, tracks: heardTracks, sr: state.sr, total, onsets: songHits(),
    hear: state.hear, wet: Number($('wet').value), mono: $('monoCheck').checked,
    window: curves.region && !$('curvesPanel').hidden ? { start: curves.region.start, end: curves.region.end } : null,
    fx: fxNow(),
  };
}

// What the players and the renderer are told of a routed track (see route.js).
const routeOf = (t, routes) => {
  const r = routes && routes.get(t.id);
  return r ? { id: t.id, dry: r.dry, sends: r.sends, silent: !r.own } : null;
};
// A group or bus track has no recording: its sound before what feeds it is silence, as long as the song.
function busSound(tracks) {
  for (const t of tracks) {
    if (t.bus && (!t.processed || (t.silentFor !== length() && !(t.clips && t.clips.length)))) { t.processed = prepared(t); t.silentFor = length(); }
  }
}

// What turns this track down: the Duckers on other tracks that name it.
function ducksFor(track) {
  return state.tracks.flatMap((from) => (from === track || !from.processed ? [] : from.fx
    .filter((f) => f.on && f.type === 'duck' && f.params.targets.includes(track.id))
    .map(({ params }) => ({
      regions: DSP.duckRegions(from.processed, state.sr, params), amountDb: params.amountDb, fadeInMs: params.fadeInMs, fadeOutMs: params.fadeOutMs,
      band: params.bandOnly ? { freqHz: params.freqHz, widthOct: params.widthOct } : null,
    }))));
}

// The master devices as they are set.
function fxNow() {
  return {
      deflange: $('deflange').checked ? deflangeSettings() : null,
      quantize: $('quantize').checked ? { grid: grid(), strength: Number($('qStrength').value) } : null,
      lab: $('lab').checked ? labSettings() : null,
      // Switched on with every setting at nothing, it would only hold everything else up.
      shift: $('shifter').checked && Object.values(shifts()).some((v) => v) ? shifts() : null,
      regions: state.regions.filter(DSP.bandEdited),
      // The master's effect chain; none when it is empty or all switched off.
      master: (() => { const on = chainOf(state.masterTrack).filter((f) => f.on); return on.length ? on : null; })(),
      eq: null, // (the Master's equalizers are effects in its chain)
      harm: $('harm').checked ? harmSettings() : null,
      spectral: $('spectral').checked ? spectral() : null,
      limit: $('limiter').checked ? limiter() : null,
      widen: $('widen').checked ? widenSettings() : null,
      keepVolume: $('keepVolume').checked,
  };
}

// -------------------------------------------------------------- live playback

const liveKeys = new WeakMap();
const idOf = (thing) => {
  if (!liveKeys.has(thing)) liveKeys.set(thing, ++lastKey);
  return liveKeys.get(thing);
};

// Numbers the versions of the things the player and the plan are made from (see Live.stamper).
const versionOf = Live.stamper();

// Each stage is named (the effects' own stages already are) and given a version, which changes only
// when its settings do, so the player leaves the rest alone.
// The level of the noise a band adds, as the export measures it over the whole recording. It is
// made a piece at a time, so as not to hold the page up: the first piece is near enough to play,
// and the player is told again when the whole has been measured.
const addedLevels = new Map();
function addedLevel(band, n) {
  const name = `${band.add} ${band.type} ${band.freq} ${band.q} ${state.sr} ${n}`;
  let kept = addedLevels.get(name);
  if (!kept) {
    const more = DSP.addedLevel(state.sr, band, n), first = more(1 << 17);
    addedLevels.set(name, (kept = { rms: first.rms }));
    const step = () => {
      if (addedLevels.get(name) !== kept) return;
      const now = more(1 << 17);
      if (now.done) { kept.rms = now.rms; updateLive(); } else setTimeout(step, 0);
    };
    if (!first.done) setTimeout(step, 0);
    if (addedLevels.size > 50) addedLevels.delete(addedLevels.keys().next().value);
  }
  return kept.rms;
}

// The effects that work from the hit markers are given those, and the length of the song.
// `span` gives how much of the song the export works this chain over (asked only if it matters).
function versioned(list, where, onsets = songHits(), span = length) {
  const nth = {};
  return list.map((s) => {
    if (s.type === 'map') return { ...s, nodes: s.nodes.map((node) => ({ ...node, stages: versioned(node.stages, where, onsets, span) })) };
    const name = s.sid || s.type;
    nth[name] = (nth[name] || 0) + 1;
    const sid = `${name}#${nth[name]}`;
    if (s.type === 'transient' || s.type === 'shifter') s = { ...s, onsets: s.useHits || onsets, length: length() };
    if (s.type === 'add') {
      const n = span();
      s = { ...s, onsets, length: n, rms: addedLevel(s.band, n) };
    }
    return { ...s, sid, ver: versionOf(`${where}/${sid}`, s) };
  });
}

// Tells the VST bridge which plugin devices there are and how they are set (see vstlive.js).
function syncPlugins() {
  const seen = new Set(), list = [];
  for (const track of [...state.tracks, state.masterTrack]) {
    for (const fx of track?.fx || []) {
      if (fx.type !== 'vst' || !fx.params.id) continue;
      if (!fx.id || seen.has(fx.id)) fx.id = newId(); // (a copied track's devices need their own)
      seen.add(fx.id);
      list.push({ slot: fx.id, id: fx.params.id, params: fx.params.values });
    }
  }
  VSTLive.sync(list, state.sr);
}
VSTLive.listen(() => audioChanged(), (message) => status(message));

// Splits the work in two: a "head" the engine has to work out first (moving hits about, spectral
// EQ and so on), and everything after it, which the player does as it plays. `key` names the head.
function livePlan(quick = false) {
  Triggers.sync();
  if (typeof feedMods === 'function') feedMods();
  if (typeof ModRack !== 'undefined') ModRack.compile();
  syncPlugins();
  const tracks = active();
  busSound(tracks);
  if (!tracks.length || !tracks.every((t) => t.processed) || !made.original) return null;
  const fx = fxNow();
  const routes = Route.plan(tracks);
  const heard = tracks.filter((t) => (routes ? routes.get(t.id).heard : !Route.silenced(t, tracks)));
  const fed = new Set(heard.flatMap((t) => (routes ? routes.get(t.id).sends.map((s) => s.to) : [])));
  const bands = fx.eq ? fx.eq.bands.filter((b) => b.on !== false) : [];
  // Added harmonics are shaped by the whole recording, so are made before they can be played.
  const unplayable = (b) => b.add === 'harmonics';
  const eqLive = !fx.eq || quick || !bands.some(unplayable);
  const earlier = fx.deflange || fx.quantize || fx.lab || fx.shift || fx.regions.length;
  const chainLive = (t) => chainOf(t).filter((f) => f.on).every((f) => Engine.canLive(f, quick));
  // A chain is the effects that can't be played as they go, then those that can (see the engine's
  // splitAt): the first part is worked out and kept, the rest is played live over it.
  const splitChain = (t) => {
    const on = chainOf(t).filter((f) => f.on);
    let cut = 0;
    on.forEach((f, i) => { if (!Engine.canLive(f)) cut = i + 1; });
    return { head: on.slice(0, cut), tail: on.slice(cut) };
  };
  // A track whose first part has been worked out already can be played from there.
  const finished = (t) => {
    if (fed.has(t.id)) return null; // (its first part would need what comes into it)
    const kept = ownStems.get(audioKeys.get(t.processed));
    if (!kept) return null;
    // The engine names what it worked out as text: only written out again when the effects change.
    const { head } = splitChain(t), version = versionOf(`first part ${t.id}`, head);
    if (kept.version !== version) Object.assign(kept, { version, matches: kept.fx === JSON.stringify(head) });
    return kept.matches ? kept.audio : null;
  };
  // The master's effects are worked out with the engine, so the mix is played from after them.
  // The master chain is played as it goes too, when every effect in it can be.
  // (With hits moved onto the beat, only the engine knows where the master's effects find them.)
  const masterLive = !fx.master || (!(fx.quantize && fx.master.some((f) => f.type === 'transient' || f.type === 'shifter' || f.type === 'map'))
    && fx.master.every((f) => Engine.canLive(f, quick)));
  const head = !eqLive || !masterLive ? 'equalised' : !earlier && heard.every((t) => chainLive(t) || finished(t)) ? 'tracks' : 'processed';
  // With band edits and nothing else ahead of the player, tracks already made ready (see stems.js)
  // are added up by the player while the mix is still being reworked: mute and solo are heard at once.
  const banded = head === 'processed' && typeof Stems !== 'undefined' ? Stems.of(fx, tracks, heard) : null;
  if (head === 'processed' && typeof Stems !== 'undefined') Stems.later(); // (also after a load)
  const headHasEq = head === 'equalised';

  const key = head === 'tracks' ? 'tracks' : `${head} ${versionOf(`head ${head}`, [length(), songHits(), heard.map(hitsOf),
    heard.map((t) => [idOf(t.processed), t.gain, chainOf(t).filter((f) => f.on), ducksFor(t)]),
    fx.deflange, fx.quantize, fx.lab && { ...fx.lab, sample: fx.lab.sample && idOf(fx.lab.sample) }, fx.shift, fx.regions, fx.master, headHasEq && fx.eq,
      ...(routes ? [heard.map((t) => routeOf(t, routes))] : [])])}`;

  const buffers = new Map();
  const use = (audio) => { buffers.set(idOf(audio), audio); return idOf(audio); };
  const original = state.hear === 'original';
  const exact = made.headKey === key; // (the full rework has arrived)
  const stems = original ? [{ key: use(made.original), gain: 1, fx: [] }]
    : banded && !exact ? heard.map((t, i) => ({ key: use(banded[i]), id: t.id, gain: t.gain, fx: [] }))
    : head === 'tracks' ? heard.map((t) => {
      const ducks = ducksFor(t), done = !chainLive(t) && finished(t);
      const own = (done ? splitChain(t).tail : chainOf(t).filter((f) => f.on)).flatMap((f) => Engine.liveStages(f, quick));
      const span = () => Engine.chainSpan(t.processed, state.sr, chainOf(t).filter((f) => f.on));
      const r = routeOf(t, routes);
      const stem = { id: t.id, gain: t.gain, fx: versioned(ducks.length ? [...own, { type: 'duck', list: ducks }] : own, `track ${t.id}`, hitsOf(t), span),
        ...(r && { dry: r.dry, sends: r.sends, silent: r.silent, fed: fed.has(t.id) }) };
      // An instrument track is played from its notes, unless an earlier part of it had to be worked out.
      if (!done && Instruments.plays(t)) {
        const spec = Instruments.spec(t, buffers);
        return { ...stem, inst: { spec, ver: versionOf(`instrument ${t.id}`, spec) } };
      }
      return { key: use(done || t.processed), ...stem };
    })
      : made[head] ? [{ key: use(made[head]), gain: 1, fx: [] }] : null;
  if (!stems) return null;
  const master = original ? [] : masterStages(fx, !headHasEq && fx.master, !headHasEq && fx.eq, quick);
  const graph = {
    stems, master: versioned(master, 'master'), original: use(made.original), length: length(), trim: !original && fx.keepVolume ? made.trim : 1,
    wet: Number($('wet').value), hear: state.hear, mono: $('monoCheck').checked,
  };
  return banded && !exact ? { head: 'tracks', key: 'banded', graph, buffers, quick } : { head, key, graph, buffers, quick };
}

const fresh = (plan) => !!plan && (plan.head === 'tracks' || plan.key === made.headKey || (plan.quick && plan.key === made.quickKey));

// The plan to play now: the exact one if the engine has caught up, else a quick one if there is
// one, else null (the player carries on as it was).
function playablePlan() {
  const plan = livePlan();
  if (fresh(plan)) return plan;
  const quick = livePlan(true);
  return fresh(quick) ? quick : null;
}

// The master's devices, as stages for a player.
const masterStages = (fx, list, eq, quick) => [
  ...(list || []).flatMap((f) => Engine.liveStages(f, quick)),
  ...(eq ? Engine.eqStages(eq, quick) : []),
  fx.harm && { type: 'harmonics', ...fx.harm },
  fx.spectral && { type: 'spectral', ...fx.spectral },
  fx.limit && { type: 'limit', ...fx.limit },
  fx.widen && { type: 'widen', ...fx.widen },
].filter(Boolean);

// Whether an effect can work on sound as it goes, with nothing else to listen to.
const playableLive = (f) => f.type !== 'duck' && f.type !== 'vst' && !DSP.autoLive(f.onAuto) && !DSP.autoLive(f.group?.onAuto) && !!Engine.FX[f.type]?.live && Engine.FX[f.type].live(f.params, true) !== null;

// What notes played from the keyboard go through: their track's effects, then the master's. Those
// that can't work as the sound goes are left out, as are ducking and plug-ins.
function keysGraph(ids) {
  const fx = fxNow();
  const playable = (f) => f.on && playableLive(f);
  // (Automation follows the song, which these notes are not on.)
  const still = (f) => ({ ...f, auto: undefined, onAuto: undefined, group: undefined });
  const named = (list, where) => versioned(list.map(({ curves, ...f }) => f), where, [], () => state.sr);
  // (An id is a track's, or `sound|track` for one sound under an instrument, which goes through its
  // own effects before the track's.)
  const stems = [...ids].flatMap((id) => {
    const [key, of] = String(id).includes('|') ? String(id).split('|') : [null, id];
    const t = state.tracks.find((x) => String(x.id) === String(of));
    if (!t) return [];
    const own = key === null ? [] : subFx(t, key).filter((f) => !Engine.FX[f.type]?.looks);
    // (Then through the chains of the groups or buses it goes into, one after the other.)
    const above = [];
    for (let at = t; (at = Route.outputs(at, state.tracks)[0].to) && !above.includes(at) && above.length < 8;) above.push(at);
    const list = [...own, ...chainOf(t), ...above.flatMap(chainOf)];
    return [{ id, keys: true, gain: above.reduce((g, b) => g * b.gain, t.gain), fx: named(list.filter((f) => f.type !== 'onoff').map(still).filter(playable).flatMap((f) => Engine.liveStages(f, true)), `keys track ${id}`) }];
  });
  const master = masterStages(fx, fx.master && fx.master.map(still).filter(playable), fx.eq, true);
  return { stems, master: named(master, 'keys master'), original: 'silence', length: Number.MAX_SAFE_INTEGER, trim: 1, wet: 1, hear: 'processed', mono: $('monoCheck').checked };
}

// Send the player what it needs for the current settings.
function updateLive() {
  if (typeof Instruments !== 'undefined') Instruments.route();
  if (!source || !source.live) return;
  const plan = playablePlan();
  if (plan) source.update(plan);
}

const liveIn = new WeakMap(); // sound context -> whether it can play live (null: on its way)
const loading = new WeakMap(); // sound context -> the promise of that
let playQueued = false;
function loadLive(context) {
  if (!loading.has(context)) {
    liveIn.set(context, null);
    loading.set(context, Live.load(context, DSP).then((ok) => { liveIn.set(context, ok); return ok; }));
  }
  return loading.get(context);
}

let parked = null; // the live player last stopped

// Workers on the other cores, where the page may have them (see pool.js). Made at the first play,
// and kept: there is only ever one live player for them to work for.
let cores;
const corePool = (sr) => {
  if (cores === undefined || (cores && cores.sr !== sr)) {
    cores?.close();
    const made = Live.pool(sr, oneCore);
    cores = made && Object.assign(made, { sr });
    cores?.listen(Replay);
  }
  return cores;
};
// A worker failed: everything goes back to the audio thread, until the page is loaded again.
function oneCore() {
  cores?.close();
  cores = null;
  status('A sound worker stopped: playing on one core.');
  if (source && source.live) play(position());
}

// The audio thread repeats silence for a track its worker was late with: say which.
function overload(list) {
  Replay.late();
  const [id, samples] = list.reduce((a, b) => (b[1] > a[1] ? b : a));
  const track = state.tracks.find((t) => t.id === id);
  status(`Overload: ${track ? track.name : 'a track'} was ${Math.round((samples / state.sr) * 1000)} ms late.`);
}

function livePlayer(from, range, plan) {
  if (parked && parked.node.context === audioContext) {
    const player = parked;
    parked = null;
    player.wake(plan, from, range);
    return player;
  }
  if (parked) { parked.close(); parked = null; }
  const node = new AudioWorkletNode(audioContext, 'live', { numberOfInputs: 0, outputChannelCount: [2] });
  const held = new Set();
  let resting = 0;
  const player = {
    live: true, loop: !!range, node,
    update(made, start) {
      // With "Replay unchanged tracks" on, tracks are marked for it and their recordings go along.
      const plan = Replay.wrap(made, start);
      const pool = corePool(state.sr);
      const vst = VSTLive.links(); // the plugins' rings, to whichever thread plays each one
      if (vst) pool?.vst(vst);
      const { graph, buffers, tapes, ...shared } = pool ? pool.update(plan, start) : plan;
      const { rings, bell, epoch } = shared;
      if (start && pool) start = { ...start, epoch };
      const add = [...buffers].filter(([key]) => !held.has(key));
      const drop = [...held].filter((key) => !buffers.has(key));
      add.forEach(([key]) => held.add(key));
      drop.forEach((key) => held.delete(key));
      node.port.postMessage({ add, start, graph, drop, ...(vst ? { vst } : null), ...(pool ? { rings, bell } : null), ...(tapes && tapes.length ? { tape: tapes } : null) });
    },
    // Recordings for the decks (see replay.js), to whichever thread plays the tracks.
    tape(list) {
      if (cores) cores.tape(list);
      else node.port.postMessage({ tape: list });
    },
    // Stopping only pauses it: it keeps the audio it was sent, so playing again (or from somewhere
    // else) doesn't have to send a long song all over again.
    stop(when = 0) {
      parked = player;
      resting = setTimeout(() => {
        node.port.postMessage({ pause: true });
        node.disconnect();
        if (parked === player) cores?.pause();
      }, Math.max(0, when - audioContext.currentTime) * 1000);
    },
    wake(plan, from, loop) {
      clearTimeout(resting);
      node.disconnect();
      player.loop = !!loop;
      player.levels = player.cpu = null;
      player.update(plan, { at: from, loop });
    },
    close() { clearTimeout(resting); node.port.postMessage({ stop: true }); node.disconnect(); cores?.pause(); },
  };
  node.port.onmessage = ({ data }) => {
    if (data.capture) Replay.capture(data.capture);
    else if (data.mode) Replay.mode(...data.mode);
    else if (data.levels) player.levels = data.levels;
    else if (data.cpu !== undefined) {
      // With workers, the readout is the busiest thread: any one of them running out is a dropout.
      player.threads = { audio: data.cpu, workers: cores ? cores.load() : 0 };
      player.cpu = Math.max(player.threads.audio, player.threads.workers);
      if (data.late) overload(data.late);
    } else if (data.started !== undefined) {
      // Filling the rings held the start back: count from when sound began.
      if (source === player) { player.began = data.started / audioContext.sampleRate; hush(); }
    } else if (source === player) stop();
  };
  player.update(plan, { at: from, loop: range });
  return player;
}

// `ch` moved `by` samples later (earlier if negative).
function slid(ch, by) {
  const out = new Float32Array(ch.length);
  for (let i = Math.max(0, by); i < ch.length && i - by < ch.length; i++) out[i] = ch[i - by];
  return out;
}

const percent = (v) => `${Math.round(v * 100)}%`;

function showFindings() {
  const box = $('findings');
  box.hidden = !state.find && !state.fix;
  if (box.hidden) return;
  box.replaceChildren();
  if (!state.findings.length) {
    box.textContent = state.mode === 'single'
      ? 'This file is mono, so there is nothing to cancel against. Use multi-track mode to compare recordings.'
      : 'Add at least two tracks to compare.';
    return;
  }
  const table = document.createElement('table');
  const row = (cells, tag = 'td') => {
    const tr = table.insertRow();
    for (const [text, bad] of cells) {
      const cell = document.createElement(tag);
      cell.textContent = text;
      if (bad) cell.className = 'bad';
      tr.append(cell);
    }
  };
  const hz = (f) => (f >= 1000 ? `${f / 1000}k` : f);
  const db = (v) => (v === null ? ['–'] : [`${v > 0 ? '+' : ''}${v.toFixed(1)} dB`, v <= -1.5]);
  row([['Level change when summed'], ['Overall'],
    ...state.findings[0].before.bands.map((b) => [`${hz(b.lo)}–${hz(b.hi)} Hz`])], 'th');
  for (const f of state.findings) {
    row([[`${f.name}, as recorded`], db(f.before.overall), ...f.before.bands.map((b) => db(b.db))]);
    row([['   after processing'], db(f.after.overall), ...f.after.bands.map((b) => db(b.db))]);
  }
  const note = document.createElement('div');
  note.textContent = 'Red means cancellation. +3 dB is a perfect match, 0 dB is unrelated sound. ' +
    'Red shading on a waveform marks where it happens.';
  box.append(table, note);
}

// Run shortly after the last change, leaving time for "Working…" to appear.
let redetectNext = false;
function changed(redetect) {
  if (!state.tracks.length) return;
  state.stale = true;
  status('Working…');
  clearTimeout(timer);
  redetectNext = redetectNext || redetect;
  timer = setTimeout(() => {
    const detect = redetectNext;
    redetectNext = false;
    process(detect);
  }, 250);
}

// ------------------------------------------------------------------- playback

const limiter = () => ({ driveDb: Number($('driveDb').value), ceilingDb: Number($('ceilingDb').value) });

const spectral = () => ({
  driveDb: Number($('sDriveDb').value), ceilingDb: Number($('sCeilingDb').value),
  slope: Number($('slope').value), smoothing: Number($('smoothing').value),
});

const shifts = () => ({ lowMs: Number($('lowMs').value), midMs: Number($('midMs').value), highMs: Number($('highMs').value) });

let labSample = null; // { data, sr } chosen for the transient lab

const labSettings = () => ({
  source: $('labSource').value, amount: Number($('labAmount').value), lengthMs: Number($('labLength').value),
  pitch: Number($('labPitch').value), fromHz: Number($('labFrom').value), toHz: Number($('labTo').value),
  ringHz: Number($('labRing').value), fold: Number($('labFold').value), bits: Number($('labBits').value),
  levelDb: Number($('labLevel').value), reverse: $('labReverse').checked, sample: labSample && labSample.data,
});

const harmSettings = () => ({
  lowHz: Number($('hLow').value), highHz: Number($('hHigh').value), amountDb: Number($('hLevel').value),
  levels: [2, 3, 4, 5, 6, 7, 8].map((n) => Number($('h' + n).value)),
});
const widenSettings = () => ({
  amount: Number($('wAmount').value), spreadMs: Number($('wSpread').value), keepBelowHz: Number($('wLow').value),
  ceilingDb: $('limiter').checked ? Number($('ceilingDb').value) : undefined,
});

function showTrim() {
  const on = $('keepVolume').checked && made.heard;
  $('trim').textContent = on ? `(${(20 * Math.log10(made.trim)).toFixed(1)} dB)` : '';
}

const deflangeSettings = () => ({
  amount: Number($('deAmount').value), maxBoostDb: Number($('deBoost').value),
  lowHz: Number($('deLow').value), highHz: Number($('deHigh').value),
});

const position = () => {
  if (!source) return state.cursor;
  let at = startedAt + Math.round((audioContext.currentTime - source.began) * state.sr);
  // (Before the loop it hasn't gone round yet: it plays into it.)
  if (source.loop && at >= playRange[1]) at = playRange[0] + ((at - playRange[0]) % (playRange[1] - playRange[0]));
  return Math.min(at, length());
};

function stop(fadeMs = 0) {
  if (!source) return;
  source.onended = null;
  hush();
  if (fadeMs && source.fade) {
    // Fade out instead of cutting, so a replacement can slide in underneath.
    const now = audioContext.currentTime;
    source.fade.gain.cancelScheduledValues(now);
    source.fade.gain.setValueAtTime(source.fade.gain.value, now);
    source.fade.gain.linearRampToValueAtTime(0, now + fadeMs / 1000);
    source.stop(now + fadeMs / 1000 + 0.01);
  } else source.stop();
  source = null;
  $('play').textContent = 'Play';
  draw();
}

// While playing, a slider being dragged re-renders the sound as it moves. Rendering takes one
// job at a time, so this can be asked for as often as the slider moves.
function live(apply) {
  if (source) apply();
}

function play(from = state.cursor, waited = false) {
  if (!state.tracks.length) { playWhenLoaded = loadingAudio; stop(); return; }
  // Live playback needs the sound card to run at the sound's own rate.
  if (!audioContext || audioContext.sampleRate !== state.sr) {
    stop();
    audioContext = new AudioContext({ sampleRate: state.sr });
  }
  audioContext.resume();
  const context = audioContext;
  if (!liveIn.has(context)) loadLive(context);
  const canPlayLive = liveIn.get(context);
  if (canPlayLive === null) { // still on its way for a key that was pressed
    if (!playQueued) { playQueued = true; loadLive(context).then(() => { playQueued = false; play(from); }); }
    return;
  }
  // Nothing made yet: play as soon as it is.
  const data = made.heard;
  if (!data) {
    showWaiting(true);
    settled().then(() => { showWaiting(false); if (made.heard && !source) play(from); });
    return;
  }
  const plan = canPlayLive ? playablePlan() : null;
  // The head is still being worked out: play as soon as it is, unless something is playing already.
  // (Where that takes a while, the last finished mix is played at once, and faded over when it is done.)
  if (canPlayLive && !plan && !waited && !(renderMs > 500)) {
    if (!source) {
      showWaiting(true);
      settled().then(() => { showWaiting(false); if (!source) play(from, true); });
      return;
    }
  }
  const was = source;
  // (A player takes a moment to start where a finished mix was playing: that is faded out the slower.)
  if (was) { was.onended = null; stop(plan && !was.live ? 80 : 15); } else heardAt = null; // starting from stopped: nothing to move
  // A few milliseconds of fade-in so restarting while a slider moves doesn't click.
  const fade = audioContext.createGain();
  fade.gain.setValueAtTime(0, audioContext.currentTime);
  fade.gain.linearRampToValueAtTime(1, audioContext.currentTime + 0.015);
  fade.connect(audioContext.destination);
  const [first, last] = state.loop || [Math.max(0, state.view.start), state.view.start + state.view.length];
  playRange = [Math.min(first, data[0].length - 1), Math.min(last, data[0].length)];
  if (from >= data[0].length) from = 0;
  // Started past the loop's end, it plays straight on; anywhere before, into the loop and round.
  const loop = $('loop').checked && from < playRange[1];
  let node;
  // The sample rate has to be the sound card's to process live; otherwise the mix is played as made.
  if (plan) {
    node = livePlayer(from, loop ? playRange : null, plan);
    node.node.connect(fade);
  } else {
    const buffer = audioContext.createBuffer(2, data[0].length, state.sr);
    data.forEach((ch, c) => buffer.copyToChannel(ch, c));
    node = audioContext.createBufferSource();
    node.buffer = buffer;
    if (loop) {
      node.loop = true;
      node.loopStart = playRange[0] / state.sr;
      node.loopEnd = playRange[1] / state.sr;
    }
    node.onended = () => { source = null; $('play').textContent = 'Play'; draw(); };
    node.connect(fade);
    node.start(0, from / state.sr);
  }
  node.fade = fade;
  node.began = audioContext.currentTime;
  startedAt = from;
  source = node;
  $('play').textContent = 'Stop';
  const tick = () => {
    if (source !== node) return;
    paint();
    Frame.flush(); // in this same frame, as far as there is time
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ------------------------------------------------------------------- metronome

// Clicks are booked a little ahead on the sound card's clock, so they stay in time however busy
// the page is. They go straight to the speakers: never into the mix or an export.
let metronome = false, clickedTo = 0, clickedFor = null, clicks = [];

function click(when, first) {
  const tone = audioContext.createOscillator(), level = audioContext.createGain();
  tone.frequency.value = first ? 1760 : 1175;
  level.gain.setValueAtTime(first ? 0.5 : 0.3, when);
  level.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  tone.connect(level);
  level.connect(audioContext.destination);
  tone.start(when);
  tone.stop(when + 0.06);
  clicks.push(tone);
  tone.onended = () => { clicks = clicks.filter((c) => c !== tone); };
}

function hush() {
  clicks.forEach((c) => c.stop());
  clickedFor = null;
}

function bookClicks() {
  if (!metronome || !source) return;
  if (clickedFor !== source) { clickedFor = source; clickedTo = source.began; }
  const until = audioContext.currentTime + 0.15, beat = beatSamples(), first = grid().offset * state.sr;
  while (clickedTo < until) {
    // Where the playhead will be then, and how far it can run before the loop jumps back.
    let at = startedAt + (clickedTo - source.began) * state.sr, end = Infinity;
    if (source.loop) {
      if (at >= playRange[1]) at = playRange[0] + ((at - playRange[0]) % (playRange[1] - playRange[0]));
      end = playRange[1];
    }
    const span = Math.max(1, Math.min(end - at, (until - clickedTo) * state.sr));
    for (let n = Math.ceil((at - first - 0.5) / beat); first + n * beat < at + span - 0.5; n++) {
      click(clickedTo + Math.max(0, first + n * beat - at) / state.sr, ((n % 4) + 4) % 4 === 0);
    }
    clickedTo += span / state.sr;
  }
}
setInterval(bookClicks, 25);

$('metro').onclick = () => {
  metronome = !metronome;
  $('metro').className = metronome ? 'on' : '';
  hush();
  if (metronome && source) { clickedFor = source; clickedTo = audioContext.currentTime; }
};
$('bpmTop').onchange = () => {
  const bpm = Math.max(30, Math.min(300, Number($('bpmTop').value) || 120));
  $('bpm').value = $('bpmTop').value = bpm;
  state.gridAuto = false; // a tempo typed in is not to be replaced by a guess
  gridChanged();
};

// ---------------------------------------------------------------------- view

const sampleAt = (canvas, event) => {
  const box = canvas.getBoundingClientRect();
  // (Nothing goes before the start: a press in the margin there is a press at 0.)
  return Math.max(0, Math.round(state.view.start + ((event.clientX - box.left) / box.width) * state.view.length));
};

// There is a little empty time to see before the start and after the end, so that what sits
// at either can be taken hold of. Both margins are parts of what is in view.
const viewStarts = (size) => { // the least and most a view of this size can start at
  const from = -Math.round(size * 0.04);
  return [from, Math.max(from, songEnd() + Math.round(size * 0.25) - size)];
};
const widestView = () => Math.max(256, Math.round(songEnd() * 1.3));
const wholeView = () => ({ start: -Math.round(songEnd() * 0.03), length: Math.max(256, Math.round(songEnd() * 1.06)) }); // all of it

function setView(start, size) {
  size = Math.max(256, Math.min(widestView(), Math.round(size)));
  const [from, to] = viewStarts(size);
  start = Math.max(from, Math.min(to, Math.round(start)));
  state.view = { start, length: size };
  $('scroll').value = to > from ? (start - from) / (to - from) : 0;
  draw();
}

function zoom(factor, around = state.view.start + state.view.length / 2) {
  const keep = (around - state.view.start) / state.view.length;
  const size = Math.max(256, Math.min(widestView(), state.view.length * factor));
  setView(around - keep * size, size);
}

function fit(canvas) {
  const ratio = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, w, h);
  return { g, w, h, ratio };
}

const xOf = (sample, w) => ((sample - state.view.start) / state.view.length) * w;

// The highest and lowest sample under each pixel, kept until the view changes, so that a
// moving playhead doesn't read the whole recording again every frame.
const columnCache = new WeakMap();
function columnsIn(data, w, from, sign) {
  const key = `${state.view.start} ${state.view.length} ${from} ${sign}`;
  let kept = columnCache.get(data);
  if (!kept) columnCache.set(data, (kept = new Map()));
  let cols = kept.get(w);
  if (cols && cols.key === key) return cols;
  cols = { key, lo: new Float32Array(w), hi: new Float32Array(w), some: new Uint8Array(w) };
  const step = state.view.length / w;
  for (let x = 0; x < w; x++) {
    const a = Math.floor(state.view.start + x * step) - from;
    const b = Math.max(a + 1, Math.floor(state.view.start + (x + 1) * step) - from);
    if (b <= 0 || a >= data.length) continue;
    const [lo, hi] = Peaks.range(data, Math.max(0, a), Math.min(b, data.length));
    cols.lo[x] = sign < 0 ? -hi : lo;
    cols.hi[x] = sign < 0 ? -lo : hi;
    cols.some[x] = 1;
  }
  kept.set(w, cols);
  return cols;
}

function wave(g, data, w, h, colour, from = 0, sign = 1) {
  g.strokeStyle = colour;
  g.lineWidth = 1;
  const cols = columnsIn(data, w, from, sign), { lo, hi, some } = cols;
  // The outline is kept with the columns: a moving playhead only strokes it again.
  if (cols.h !== h) {
    cols.h = h;
    cols.path = new Path2D();
    cols.dots = null;
    const per = state.view.length / w, y = (v) => (h / 2) * (1 - v);
    if (per < 1) {
      // Zoomed in past a sample a pixel: one line through the samples, each marked when far apart.
      const a = Math.max(0, Math.floor(state.view.start - from) - 1), b = Math.min(data.length, Math.ceil(state.view.start + state.view.length - from) + 1);
      if (per < 0.125) cols.dots = new Path2D();
      for (let i = a; i < b; i++) {
        const x = (i + from + 0.5 - state.view.start) / per, at = y(sign * data[i]);
        cols.path[i === a ? 'moveTo' : 'lineTo'](x, at);
        cols.dots?.rect(x - 2, at - 2, 4, 4);
      }
    } else {
      // Each column reaches to the one before it, so a fast wave stays one unbroken trace.
      for (let x = 0; x < w; x++) {
        if (!some[x]) continue;
        const joined = x && some[x - 1];
        cols.path.moveTo(x + 0.5, y(joined ? Math.max(hi[x], lo[x - 1]) : hi[x]));
        cols.path.lineTo(x + 0.5, y(joined ? Math.min(lo[x], hi[x - 1]) : lo[x]) + 1);
      }
    }
  }
  g.stroke(cols.path);
  if (cols.dots) { g.fillStyle = colour; g.fill(cols.dots); }
}

const merged = (a, b) => (b && b.length ? [...(a || []), ...b] : a);

// The hit markers can be put out of sight (the hits themselves are found and used as ever).
let hitMarks = (() => { try { return localStorage.getItem('hit-marks') !== 'off'; } catch (e) { return true; } })();

// The beat lines, loop ends and playback bar through the empty room under the tracks.
function drawGap() {
  const canvas = $('gapLines');
  if (!canvas || !canvas.clientHeight) return;
  const { g, w, h } = fit(canvas);
  marks(g, w, h, [], []);
}

// Where a lane's clip title bars are, as [left, width, height]: they are solid, so no grid line is
// drawn over them.
function headsOf(track, w) {
  const ratio = window.devicePixelRatio || 1;
  if (track.fold) return [];
  const across = (from, to, tall) => [xOf(from, w), xOf(to, w) - xOf(from, w) - 1, tall * ratio];
  if (track.midi) return (track.midiClips || []).map((c) => across(beatsToSample(c.start), beatsToSample(c.start + c.length), 15));
  return clipsOf(track).map((c) => across(c.at + track.offset, c.at + c.len + track.offset, clipBar(track)));
}

function marks(g, w, h, hits = state.onsets, ignored = state.ignored, heads = []) {
  g.save();
  if (heads.length) {
    g.beginPath();
    g.rect(0, 0, w, h);
    for (const [x, wide, tall] of heads) g.rect(x, 0, Math.max(0, wide), tall);
    g.clip('evenodd');
  }
  beatLines(g, w, h);
  // The loop: only its two ends, so the lanes keep their own colour (the ruler shows its length).
  if (state.loop) {
    g.fillStyle = 'rgba(255, 157, 46, .6)';
    for (const at of state.loop) g.fillRect(Math.round(xOf(at, w)), 0, 1, h);
  }
  // (One clicked out of the transient designer's use is a faint dashed line.)
  const slack = 0.02 * state.sr;
  for (const o of hitMarks ? hits : []) {
    const x = xOf(o, w);
    if (!Triggers.near(ignored, o, slack)) { g.fillStyle = 'rgba(255, 190, 70, .55)'; g.fillRect(x, 0, 1, h); continue; }
    g.fillStyle = 'rgba(150, 160, 175, .6)';
    for (let y = 0; y < h; y += 7) g.fillRect(x, y, 1, 3);
  }
  g.restore(); // (the playback bar does cross the title bars)
  g.fillStyle = '#46c8ff';
  g.fillRect(xOf(position(), w), 0, 1, h);
}

// However many things ask, the page is drawn at most once per frame (see frame.js).
function draw() {
  Frame.ask(paint);
}

const differences = new WeakMap(); // processed track -> what differs from the recording

// Everything that runs along the song's time is drawn in one go: spread over several frames, the
// ruler, the lanes and the Master showed different places while the view was panned or zoomed.
// The other pictures are jobs of their own, so that their drawing can be spread over more tasks.
function paintTimeline() {
  const pictures = [paintRuler, ...(state.tracks.length ? [paintLanes, drawGap, drawOutput, drawCurves, drawSpectrogram, typeof drawAuto === 'function' && drawAuto] : [])];
  for (const picture of pictures.filter(Boolean)) {
    Frame.done(picture);
    try { picture(); } catch (e) { console.error(e); }
  }
  if (state.tracks.length && typeof WaveView !== 'undefined') WaveView.painted();
}
function paint() {
  if (window.sizingTracks) return; // (the lanes are only stretched: layout.js draws when they stop)
  // With nothing loaded there is only the tempo to show. (A frame can come before every script has.)
  if (state.tracks.length) for (const picture of [drawSpectrum, drawEq, drawRoll]) Frame.ask(picture);
  Frame.ask(paintTimeline);
}

// The marks along the top: with a transient designer in use, the notes' starts where nothing was detected.
const rulerHits = () => (state.onsets.length || !Triggers.inUse() ? state.onsets : songHits());

// Ctrl+drag (or click) on the ruler or a lane takes the marks in that stretch out of the transient
// designer's use, or puts them back.
function pickMarks(canvas, track, down) {
  const marked = () => (track ? hitsOf(track) : merged(rulerHits(), ...state.tracks.map((t) => (t.midi ? noteHits([t]) : t.hits || []))));
  const merged = (...lists) => [...new Set(lists.flat())].sort((a, b) => a - b);
  const from = sampleAt(canvas, down), slack = (state.view.length / canvas.clientWidth) * 5;
  canvas.setPointerCapture(down.pointerId);
  const end = (up) => {
    canvas.removeEventListener('pointerup', end);
    canvas.removeEventListener('pointercancel', end);
    if (up.type === 'pointercancel') return;
    const to = sampleAt(canvas, up);
    if (!Triggers.toggleMarks(track, marked(), Math.min(from, to), Math.max(from, to), slack)) return;
    audioChanged();
    draw();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

function paintRuler() {
  // The tempo at the top shows the beat grid's, however that was set. Only written when that
  // changes: while playing this runs every frame, and would undo a knob being turned.
  if ($('bpm').value !== tempoShown) tempoShown = $('bpmTop').value = $('bpm').value;
  if (!state.tracks.length) return;
  const ruler = fit($('ruler'));
  marks(ruler.g, ruler.w, ruler.h);
  { // the playhead's marker
    const x = xOf(position(), ruler.w), s = 5 * ruler.ratio;
    ruler.g.fillStyle = '#46c8ff';
    ruler.g.beginPath();
    ruler.g.moveTo(x - s, 0);
    ruler.g.lineTo(x + s, 0);
    ruler.g.lineTo(x + 0.5, s * 1.4);
    ruler.g.fill();
  }
  if (state.loop) { // a bar with ends, along the foot of the ruler
    const a = xOf(state.loop[0], ruler.w), b = xOf(state.loop[1], ruler.w), r = ruler.ratio;
    ruler.g.fillStyle = $('loop').checked ? '#ff9d2e' : '#6b7380';
    ruler.g.fillRect(a, ruler.h - 4 * r, b - a, 4 * r);
    for (const x of [a, b - 2 * r]) ruler.g.fillRect(x, 0, 2 * r, ruler.h);
  }
  for (const o of hitMarks ? rulerHits() : []) {
    const out = Triggers.near(state.ignored, o, 0.02 * state.sr), x = xOf(o, ruler.w) - 3 * ruler.ratio, size = 7 * ruler.ratio;
    ruler.g.fillStyle = out ? '#6b7380' : '#ffbe46';
    ruler.g.fillRect(x, 0, size, size);
    if (out) ruler.g.clearRect(x + ruler.ratio, ruler.ratio, size - 2 * ruler.ratio, size - 2 * ruler.ratio);
  }
  ruler.g.fillStyle = '#4ade80'; // the hits a transient designer has been given
  for (const o of hitMarks ? Triggers.picked() : []) ruler.g.fillRect(xOf(o, ruler.w) - ruler.ratio, 8 * ruler.ratio, 2 * ruler.ratio, 5 * ruler.ratio);
  ruler.g.fillStyle = '#98a0ab';
  ruler.g.font = `${11 * ruler.ratio}px system-ui`;
  // Beat numbers instead of seconds: bar.beat, with quarters of a beat when zoomed in.
  const step = rulerStep(ruler.w), beat = beatSamples(), first = grid().offset * state.sr;
  const lo = Math.ceil((Math.max(0, state.view.start) - first) / (beat * step)), hi = Math.floor((state.view.start + state.view.length - first) / (beat * step));
  for (let i = lo; i <= hi; i++) {
    const at = first + i * beat * step, x = xOf(at, ruler.w);
    ruler.g.fillStyle = '#4a5568';
    ruler.g.fillRect(x, ruler.h - 8 * ruler.ratio, 1, 8 * ruler.ratio);
    ruler.g.fillStyle = '#98a0ab';
    ruler.g.fillText(beatText(at, step), x + 3, ruler.h - 4);
  }
}

// (`only`: just that lane's canvas.)
function paintLanes(only) {
  if (!state.tracks.length) return;
  (only ? [only] : document.querySelectorAll('#lanes canvas[data-index]')).forEach((canvas) => {
    const track = state.tracks[Number(canvas.dataset.index)];
    if (!Frame.visible(canvas, draw)) return;
    const { g, w, h } = fit(canvas);
    // A group or bus shows what is fed to it.
    if (track.bus) {
      BusUI.paint(g, w, h, track);
      marks(g, w, h, []);
      return;
    }
    // A folded instrument track shows its notes instead of its sound.
    if (track.fold && track.midi) {
      drawFolded(g, w, h, track);
      if (typeof MidiClips !== 'undefined') MidiClips.outline(g, w, h, track);
      drawClips(g, w, h, track);
      marks(g, w, h, []);
      selectionOver(g, w, h, track);
      return;
    }
    // A MIDI lane shows its clips and their notes.
    if (track.midi && typeof MidiClips !== 'undefined') {
      MidiClips.paint(g, w, h, track);
      drawClips(g, w, h, track);
      marks(g, w, h, hitsOf(track), merged(state.ignored, track.ignored), headsOf(track, w)), selectionOver(g, w, h, track);
      return;
    }
    // Only where there is sound: between the clips the lane is as empty as the space below.
    g.save();
    g.beginPath();
    for (const c of clipsOf(track)) {
      const left = xOf(c.at + track.offset, w);
      g.rect(left, 0, xOf(c.at + c.len + track.offset, w) - left, h);
    }
    g.clip();
    if (document.documentElement.dataset.theme !== 'light') {
      g.fillStyle = 'rgba(76, 194, 255, .13)';
      g.fillRect(0, 0, w, h);
    }
    g.fillStyle = '#30353e';
    g.fillRect(0, h / 2, w, 1);
    // Grey is the original; blue is what you hear in Processed; pink is the difference.
    wave(g, track.audio[0], w, h, '#6b7380', track.offset, track.invert ? -1 : 1);
    if (track.processed && state.hear !== 'original') {
      let shown = track.processed[0];
      if (state.hear === 'difference') {
        const tag = `${track.offset} ${track.invert}`;
        let kept = differences.get(shown);
        if (!kept || kept.tag !== tag) {
          const was = prepared(track)[0];
          differences.set(shown, (kept = { tag, data: shown.map((v, i) => v - (was[i] || 0)) }));
        }
        shown = kept.data;
      }
      wave(g, shown, w, h, state.hear === 'difference' ? '#ff7ab0' : 'rgba(76, 194, 255, .8)');
    } else if (!track.processed && state.stale && !track.mute && state.hear === 'processed') {
      // Still being worked out (a long song, just opened): the recording stands in.
      wave(g, track.audio[0], w, h, 'rgba(76, 194, 255, .8)', track.offset, track.invert ? -1 : 1);
    }
    g.restore();
    const found = state.findings.find((f) => f.track === Number(canvas.dataset.index));
    if (found) {
      g.fillStyle = 'rgba(255, 80, 80, .22)';
      const shown = state.hear === 'original' ? found.before : found.after;
      for (const [a, b] of shown.spots) g.fillRect(xOf(a, w), 0, Math.max(1, xOf(b, w) - xOf(a, w)), h);
    }
    drawClips(g, w, h, track);
    marks(g, w, h, hitsOf(track), merged(state.ignored, track.ignored), headsOf(track, w)), selectionOver(g, w, h, track);
    Replay.strip(g, w, h, track);
  });
}

// (The mix drawn last, kept on screen while an edit is worked out again: without it the Master went
// blank for a moment after every change.)
let mixShown = null;
function drawOutput() {
  const { g, w, h } = fit($('output'));
  if (made.heard || !state.tracks.length) mixShown = made.heard;
  g.fillStyle = '#30353e';
  g.fillRect(0, h / 2, w, 1);
  if (mixShown) mixShown.forEach((ch) => wave(g, ch, w, h, Theme.name === 'light' ? 'rgba(120, 230, 160, .7)' : 'rgba(76, 194, 255, .8)'));
  if ($('limiter').checked && state.hear === 'processed' && made.heard) {
    const at = 10 ** (limiter().ceilingDb / 20) * made.trim;
    g.strokeStyle = '#ff6b6b';
    g.setLineDash([6, 4]);
    g.beginPath();
    for (const y of [(h / 2) * (1 - at) + 1, (h / 2) * (1 + at) - 1]) { g.moveTo(0, y); g.lineTo(w, y); }
    g.stroke();
    g.setLineDash([]);
  }
  if (state.selection) {
    const [a, b] = state.selection;
    g.fillStyle = 'rgba(76, 194, 255, .18)';
    g.fillRect(xOf(a, w), 0, xOf(b, w) - xOf(a, w), h);
  }
  marks(g, w, h);
}

// What the switches of `list` (solo, mute, played by the keyboard) should be after `item`'s is
// clicked: a plain click leaves only that one on, or none if it already was the only one; with Shift
// it is turned over and the others stay.
// (`own`: each switches by itself with no Shift, as Mute does.)
function switched(list, item, isOn, event, own) {
  const was = list.map((x) => !!isOn(x)), at = list.indexOf(item);
  if (own || event.shiftKey) return was.map((v, i) => (i === at ? !v : v));
  const only = was[at] && was.filter(Boolean).length === 1;
  return was.map((v, i) => i === at && !only);
}

// The lanes made again are painted before the browser shows them: a new canvas is blank, and drawing
// left for a later frame showed as a flash after every edit.
function lanes() {
  buildLanes();
  if (!state.tracks.length) return;
  try {
    paintTimeline();
  } catch (e) { console.error(e); } // (the scheduled drawing tries again)
}

function buildLanes() {
  $('editor').hidden = !state.tracks.length;
  $('empty').hidden = !!state.tracks.length;
  const multi = state.mode === 'multi';
  $('lanes').replaceChildren(...state.tracks.map((track, index) => {
    const lane = document.createElement('div');
    lane.className = `lane ${track.midi ? 'midiLane' : 'audioLane'}`;
    const head = document.createElement('div');
    head.className = 'head';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = name.title = track.name;
    const row = document.createElement('div');
    row.className = 'row';
    const button = (label, on, click, title) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.title = title;
      b.className = on ? 'on' : '';
      b.onclick = click;
      row.append(b);
      return b;
    };
    // Folding: this track, or with Alt all of them, as this one goes.
    const fold = (all) => {
      if (track.isGroup && !all) return BusUI.fold(track); // (a group folds with its tracks)
      const to = !track.fold;
      for (const t of all ? state.tracks : [track]) t.fold = to;
      lanes();
    };
    const foldButton = button(track.fold ? '▸' : '▾', false, (event) => fold(event.altKey), `${track.fold ? 'Unfold this track' : 'Fold this track to one line'} (also double-click the header; Alt: all tracks)`);
    foldButton.className = 'foldBtn';
    const refresh = () => { lanes(); audioChanged(); };
    // (With several playing, the one the others line up with is picked in the track's right-click menu.)
    if (!multi && !track.bus) button('Use', index === state.reference, () => { state.reference = index; lanes(); changed(true); }, 'Work on this track');
    if (multi) {
      const flip = (key) => (event) => { switched(state.tracks, track, (t) => t[key], event, key === 'mute').forEach((on, i) => { state.tracks[i][key] = on; }); refresh(); };
      const muteButton = button('M', track.mute, flip('mute'), 'Mute this track (any number can be muted)');
      muteButton.classList.add('keep');
      if (track.mute && track.solo) { muteButton.classList.add('overridden'); muteButton.title = 'Muted, but heard while soloed'; }
      if (typeof OnOff !== 'undefined') OnOff.mute(muteButton, track);
      button('S', track.solo, flip('solo'), 'Solo only this track; Shift+click for several').classList.add('keep');
    }
    if (multi && !track.midi && !track.bus && index !== state.reference) {
      button('⇆', false, () => findPositions(index), 'Find positions that change the tone without cancelling');
    }
    // Every track with this on is played by the computer keyboard.
    if (track.midi) button('MIDI', track.keys !== false, (event) => {
      const midi = state.tracks.filter((t) => t.midi);
      switched(midi, track, (t) => t.keys !== false, event).forEach((on, i) => { midi[i].keys = on; });
      lanes();
    }, 'Play only this track from the computer keyboard (Shift+click for several): A to ; for notes, Z and X for the octave');
    if (track.midi && typeof FloatWin !== 'undefined') {
      const opener = button('⧉', FloatWin.instrumentOpen(track), () => FloatWin.instrument(track), 'Open this track’s instrument in a window');
      opener.classList.add('keep', 'instOpen');
      opener.dataset.inst = track.id;
    }
    if (!track.midi && !track.bus) button('Ø', track.invert, () => { track.invert = !track.invert; lanes(); changed(index === state.reference); }, 'Flip polarity');
    const removeButton = button('✕', false, () => remove(index), 'Remove');
    const gain = document.createElement('input');
    gain.type = 'range';
    gain.knobDefault = 1;
    gain.min = 0;
    gain.max = 1.5;
    gain.step = 0.05;
    gain.value = track.gain;
    gain.title = 'Volume';
    gain.dataset.volume = track.id;
    gain.oninput = () => live(() => { track.gain = Number(gain.value); audioChanged(); });
    gain.onchange = () => { track.gain = Number(gain.value); audioChanged(); };
    const info = document.createElement('small');
    const moved = track.offset ? `Moved ${((track.offset / state.sr) * 1000).toFixed(2)} ms. ` : '';
    const after = multi && track.slide ? `Shifted ${((track.slide / state.sr) * 1000).toFixed(2)} ms. ` : '';
    const hitCount = track.hits && track.hits.length ? `${track.hits.length} hits. ` : '';
    info.textContent = moved + after + hitCount + (track.info || '');
    info.title = info.textContent; // (cut off when long)
    const side = make('div', { className: 'side' }, foldButton, removeButton, gain);
    head.append(side, name, row, info, ...(typeof autoToggle === 'function' ? [autoToggle(track)] : []));
    head.ondblclick = (event) => { if (!event.target.closest('button, input, label, select, .knob')) fold(event.altKey); };
    head.oncontextmenu = (event) => {
      if (!event.target.closest('.knob') && event.target !== gain) {
        if (!event.defaultPrevented) TrackMenu.open(event, track);
        return;
      }
      event.preventDefault();
      closeModMenu();
      modMenuBox = make('div', { className: 'modMenu' }, make('button', { textContent: 'Create automation', onclick: () => { closeModMenu(); automateVolume(track); } }));
      Object.assign(modMenuBox.style, { left: `${event.clientX}px`, top: `${event.clientY}px` });
      document.body.append(modMenuBox);
    };
    Replay.head(track, head);
    if (typeof UnmixUI !== 'undefined' && !track.bus) UnmixUI.lane(head, track);
    const combine = head.querySelector(':scope > label');
    if (combine) side.append(combine);

    const canvas = document.createElement('canvas');
    canvas.dataset.index = index;
    canvas.onpointerdown = (event) => {
      if (fadeDown(canvas, track, event)) return;
      select(track);
      // On the selected stretch a drag moves it (Ctrl or Alt: copies it); Ctrl+Shift and Shift do as ever.
      if (event.button === 0 && !event.shiftKey && onSelection(canvas, track, event)) return clipDown(canvas, track, event);
      // On a clip's title bar Ctrl or Alt drags a copy of it (a click still does what it did).
      if (!track.midi && event.button === 0 && !event.shiftKey && (event.ctrlKey || event.metaKey || event.altKey)) {
        const found = hit(canvas, track, event);
        if (found.clip && found.bar && !found.edge) return clipDown(canvas, track, event);
      }
      if (event.altKey && event.button === 0 && !track.midi) return toggleTrackHit(canvas, track, event);
      // Ctrl on a mark (or Ctrl+Shift anywhere, to drag over several): out of the designer's use, or back.
      if ((event.ctrlKey || event.metaKey) && event.button === 0) {
        const at = sampleAt(canvas, event), slack = (state.view.length / canvas.clientWidth) * 5;
        if (event.shiftKey || Triggers.near(hitsOf(track), at, slack)) return pickMarks(canvas, track, event);
      }
      // (Shift on a clip's edge drags the edge, off the grid; elsewhere it slides the whole track.)
      if (event.shiftKey && multi && !track.midi && !hit(canvas, track, event).edge) return nudge(canvas, track, event);
      if (track.midi && !track.fold && MidiClips.down(canvas, track, event)) return;
      if (event.button === 2) return clipMenu(canvas, track, event);
      if (event.button === 0) return clipDown(canvas, track, event);
      state.cursor = Math.min(length(), Math.max(0, snapAt(canvas, event)));
      if (source) play(state.cursor);
      else draw();
    };
    canvas.onpointermove = hoverLane(canvas, track);
    if (track === state.selected) lane.classList.add('selected');
    if (track.fold) lane.classList.add('folded');
    head.addEventListener('pointerdown', () => select(track));
    lane.append(head, canvas);
    if (typeof BusUI !== 'undefined') BusUI.head(track, head, lane);
    // (A height of its own, set with Ctrl+wheel on the header.)
    if (track.height && !track.fold) {
      canvas.style.setProperty('height', `${track.height}px`, 'important');
      lane.style.setProperty('--track-h', `${track.height}px`);
    }
    if (typeof autoPanel === 'function' && !track.fold) { autoOverlay(track, lane, canvas); lane.append(autoPanel(track, index)); }
    if (typeof WaveView !== 'undefined') WaveView.attach(track, lane, canvas);
    return lane;
  }));
  masterAutomation();
  if (typeof reenableShown === 'function') reenableShown();
  showSelected();
  draw();
}

// The master has the one row, on the dock: once it has curves, their button, the chosen curve over
// its waveform and any lanes of their own are all in it.
function masterAutomation() {
  const lane = $('outputLane'), master = state.masterTrack;
  lane.querySelectorAll('.autoToggle, .autoHead, .autoOverWrap, .autoPanel').forEach((el) => el.remove());
  lane.classList.remove('automating');
  if (typeof autoPanel !== 'function' || !(curvesOf(master).length || OnOff.count(master))) return;
  lane.querySelector('.head').append(autoToggle(master));
  autoOverlay(master, lane, $('output'));
  lane.append(autoPanel(master));
}

function nudge(canvas, track, down) {
  const from = track.offset, first = sampleAt(canvas, down);
  canvas.setPointerCapture(down.pointerId);
  canvas.onpointermove = (event) => {
    track.offset = from + sampleAt(canvas, event) - first;
    track.processed = null;
    draw();
  };
  canvas.onpointerup = () => {
    canvas.onpointermove = canvas.onpointerup = null;
    lanes();
    changed(state.tracks[state.reference] === track);
  };
}

// Offer positions for one track against the reference.
function findPositions(index) {
  status('Working…');
  (async () => {
    await settled();
    const track = state.tracks[index], ref = state.tracks[state.reference];
    const found = await engine('positions', { ref: ref.processed, track: track.processed, sr: state.sr, onsets: state.onsets });
    const box = $('positions');
    box.hidden = false;
    // The move is kept apart from the recording, so Original still plays it untouched.
    const move = (slide) => {
      track.slide = slide;
      box.hidden = true;
      changed(false);
    };
    const note = document.createElement('small');
    note.textContent = found.clean
      ? `${track.name}: positions without noticeable cancellation.`
      : `${track.name}: every position cancels somewhere. These are the least bad.`;
    box.replaceChildren(note, ...found.positions.map((p) => {
      const b = document.createElement('button');
      const change = (i) => p.tone[i] - found.now.tone[i];
      const part = (name, ...bands) => {
        const v = bands.reduce((s, i) => s + change(i), 0) / bands.length;
        return `${name} ${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
      };
      b.textContent = `${p.ms > 0 ? '+' : ''}${p.ms} ms: ${part('lows', 0, 1)}, ${part('mids', 2, 3)}, ${part('highs', 4, 5)} dB`;
      b.onclick = () => move((track.slide || 0) + Math.round((p.ms / 1000) * state.sr));
      return b;
    }));
    if (track.slide) {
      const reset = document.createElement('button');
      reset.textContent = 'Undo the move';
      reset.onclick = () => move(0);
      box.append(reset);
    }
    status('Pick a position to try it.');
  })();
}

function remove(index) {
  stop();
  forgetResults();
  Route.removed(state.tracks[index], state.tracks);
  state.tracks.splice(index, 1);
  if (state.reference >= index && state.reference > 0) state.reference--;
  lanes();
  if (state.tracks.length) {
    setView(state.view.start, state.view.length);
    changed(true);
  } else {
    state.onsets = [];
    state.findings = [];
    forgetCurves();
    $('findings').hidden = true;
    status('Add audio or load the demo.');
    showSelected();
  }
}

// --------------------------------------------------------------------- files

let trackIds = 0;
const newTrack = (name, audio) => ({ id: ++trackIds, name, audio, gain: 1, mute: false, solo: false, invert: false, offset: 0, processed: null, info: '', fx: [] });

async function decode(file) {
  const began = performance.now();
  const read = await readAudio(file);
  AppLog.add(`read an audio file (${Math.round(read.track[0].length / read.sr)} s of audio)`, performance.now() - began);
  return read;
}

async function readAudio(file) {
  const bytes = await file.arrayBuffer();
  const wav = DSP.parseWav(bytes);
  // A WAV at the project's rate is read exactly; anything else is converted to that rate.
  if (wav && (!state.tracks.length || wav.sr === state.sr)) return wav;
  const rate = state.tracks.length ? state.sr : 48000;
  const buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes);
  const track = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c).slice());
  return { track, sr: rate };
}

// A long recording takes a while to read and work through; say so on the Play button.
let loadingAudio = false, playWhenLoaded = false; // Play pressed before there was anything to play
function showWaiting(waiting) {
  if (!source) $('play').textContent = waiting ? 'Loading…' : 'Play';
}

async function addFiles(files) {
  stop();
  loadingAudio = true;
  showWaiting(true);
  for (const file of files) {
    status(`Reading ${file.name}…`);
    try {
      const { track, sr } = await decode(file);
      state.sr = sr;
      // An empty audio track that is selected takes the sound; otherwise it gets a track of its own.
      const into = state.selected;
      if (into && state.tracks.includes(into) && !into.midi && into.clips && !into.clips.length) {
        Object.assign(into, { name: file.name, audio: track.slice(0, 2), clips: null, built: null, processed: null });
        originals.delete(into);
      } else state.tracks.push(newTrack(file.name, track.slice(0, 2)));
    } catch (e) {
      alert(`Couldn't read ${file.name}.`);
    }
  }
  loaded();
  if (state.tracks.length) status('Processing…');
  await settled();
  loadingAudio = false;
  showWaiting(false);
  if (playWhenLoaded) { playWhenLoaded = false; play(); }
}

// Band edits belong to the audio they were made on.
function forgetCurves() {
  state.regions = [];
  state.selection = null;
  curves.region = null;
  curves.source = null;
  $('curvesPanel').hidden = true;
  forgetResults();
}

function loaded() {
  if (!state.tracks.length) return;
  state.tracks.filter((t) => t.midi).forEach(renderMidi);
  forgetCurves();
  state.view = wholeView();
  state.cursor = 0;
  state.loop = null;
  state.gridAuto = true; // set the tempo from the hits once they are found
  lanes();
  changed(true);
}

function findTempo() {
  const found = DSP.estimateGrid(state.onsets, state.sr);
  if (!found) { status('Not enough hits to find a tempo.'); return; }
  $('bpm').value = found.bpm;
  $('beatOffset').value = found.offset;
  state.gridAuto = false;
  gridChanged();
  status(`Tempo ${found.bpm} BPM, first beat at ${found.offset} s.`);
}

// The loop, the cursor and the selection are places in the music, not times: they stay on their
// bars and beats when the tempo changes. Their sample positions were set at `tempoAt`; `heardAt` is
// the tempo of the sound still playing, until the remade one is in.
let tempoShown, tempoAt = 120, heardAt = null, retimes = 0;
const tempoIs = () => { tempoAt = grid().bpm; heardAt = null; }; // positions and tempo loaded together
function retime() {
  const { bpm, offset } = grid(), was = tempoAt;
  tempoAt = bpm;
  if (bpm === was || !state.tracks.length) return null;
  const first = offset * state.sr;
  const moved = (at, from = was) => Math.max(0, Math.round(first + ((at - first) * from) / grid().bpm));
  if (state.loop) state.loop = state.loop.map((at) => moved(at));
  state.cursor = moved(state.cursor);
  const range = clipUi.range;
  if (range) clipUi.range = { ...range, from: moved(range.from), to: moved(range.to) };
  hush(); // clicks booked at the old tempo, and the new ones from now on (not from where it began)
  if (source) { clickedFor = source; clickedTo = audioContext.currentTime; }
  if (source) heardAt ??= was;
  const mine = ++retimes, view = { ...state.view };
  // Once everything that follows the tempo has been made again. A recording that isn't warped keeps
  // its speed, so with nothing else the playing sound just carries on (with the loop moved).
  return async (warped) => {
    const bound = state.tracks.some((t) => t.midi || (t.clips || []).some((c) => c.raw));
    await warped;
    await settled();
    if (mine !== retimes) return;
    if (bound) setView(moved(view.start), Math.round((view.length * was) / grid().bpm));
    const from = heardAt;
    heardAt = null;
    if (source && (bound ? from : state.loop)) {
      let at = bound ? moved(position(), from) : position();
      // Sound that keeps its speed can be left behind as the loop moves: if it was going round, it
      // still does.
      const round = !bound && source.loop && position() >= playRange[0];
      if (round && state.loop && (at < state.loop[0] || at >= state.loop[1])) at = state.loop[0];
      play(at);
    } else draw();
  };
}

function gridChanged() {
  const was = tempoAt, retimed = retime();
  if (typeof OnOff !== 'undefined') OnOff.retime(was, tempoAt); // on/off blocks stay on their bars
  if (!state.tracks.length) return;
  tempoMoved();
  const warped = followTempo();
  if (tempoToPatches() || retimed || $('quantize').checked || state.tracks.some((t) => t.midi)) audioChanged();
  draw();
  retimed?.(warped);
}
for (const id of ['bpm', 'beatOffset', 'qStrength']) {
  $(id).onchange = gridChanged;
}
$('qStrength').oninput = () => {
  $('qStrength').parentElement.querySelector('output').textContent = percent(Number($('qStrength').value));
  live(gridChanged);
};
$('quantize').onchange = () => { audioChanged(); draw(); };
$('findTempo').onclick = findTempo;
$('qStrength').parentElement.querySelector('output').textContent = percent(Number($('qStrength').value));

function setMode(mode) {
  stop();
  state.mode = mode;
  document.body.classList.toggle('multi', mode === 'multi');
  $('modeSingle').className = mode === 'single' ? 'on' : '';
  $('modeMulti').className = mode === 'multi' ? 'on' : '';
  lanes();
  changed(true);
}

function save(name, track) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([DSP.encodeWav(track, state.sr)], { type: 'audio/wav' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

const baseName = (name) => name.replace(/\.[^.]+$/, '');

// ------------------------------------------------------------------- controls

$('files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
// The demos, all made in the page (no files), so they open from the web site as they do here.
// To add one: a name, the mode it needs, and a function that returns [name, audio] tracks.
const DEMOS = {
  drums: { name: 'Drums, one track (softened)', mode: 'single', make: () => [['Demo drums (softened)', Demo.single(48000)]] },
  stems: { name: 'Drum kit on separate tracks, with a room mic', mode: 'multi', make: () => Demo.stems(48000) },
  dnb: { name: 'Drum & bass, 174 BPM, with a reese bass', mode: 'multi', make: () => Demo.dnb(48000), bpm: Demo.DNB.bpm },
  piano: { name: 'Piano, chords with a tune (to break into notes)', mode: 'multi', make: () => Demo.piano(48000), bpm: Demo.PIANO.bpm },
  pads: { name: 'Drum pads: six kits, a sound on every sampler pad', mode: 'multi', build: () => padKitTracks(), bpm: 96 },
};
// A sampler track for each kit, its pads filled from the drum designer's sounds. Only the first is
// unmuted and played by the keyboard, so the kits don't all sound at once.
function padKitTracks() {
  return Demo.PAD_KITS.map((kit, k) => {
    const sample = emptySampler();
    sample.gainDb = -4;
    sample.pads = kit.sounds.map((name) => {
      const data = DrumSynth.render(DrumSynth.voiceOf(name), state.sr);
      const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-9);
      // Cymbals, hats and shakers sit under the drums.
      const level = (/hat|ride|crash|splash|china|shaker|cabasa|maracas|tamb|triangle|cymbal|sleigh/i.test(name) ? 0.3 : 0.6) / peak;
      return { data: data.map((v) => v * level), sr: state.sr, name };
    });
    const notes = kit.pattern.flatMap(([pad, steps]) => [0, 8].flatMap((at) => steps.map((step) => ({ pitch: Midi.SLICE_BASE + pad, start: at + step / 4, length: 0.25 }))));
    return { ...newTrack(kit.name, [new Float32Array(1)]), midi: true, notes, instrument: 'Sampler', sample, mute: k > 0, keys: k === 0 };
  });
}
function loadDemo(id) {
  const demo = DEMOS[id];
  if (!demo) return;
  if (state.mode !== demo.mode) setMode(demo.mode);
  stop();
  state.sr = 48000;
  state.reference = 0;
  // Different sounds aren't copies of one performance, so there is nothing to line up.
  if (demo.mode === 'multi') $('auto').checked = false;
  state.tracks = demo.build ? demo.build() : demo.make().map(([name, audio]) => newTrack(name, audio));
  loaded();
  if (demo.build) select(state.tracks[0]);
  if (demo.bpm) {
    $('bpm').value = demo.bpm;
    $('beatOffset').value = 0;
    state.gridAuto = false;
    tempoIs(); // a new song: there is nothing of the last one to move
    gridChanged();
  }
}
for (const [id, demo] of Object.entries(DEMOS)) $('demoList').add(new Option(demo.name, id));
$('demoList').onchange = () => {
  loadDemo($('demoList').value);
  $('demoList').value = ''; // back to the title, so picking the same demo again loads it again
};
$('modeSingle').onclick = () => setMode('single');
$('modeMulti').onclick = () => setMode('multi');
$('play').onclick = () => (source ? stop() : play());
document.querySelectorAll('[data-hear]').forEach((b) => {
  b.onclick = () => {
    state.hear = b.dataset.hear;
    document.querySelectorAll('[data-hear]').forEach((o) => { o.className = o === b ? 'on' : ''; });
    audioChanged();
    draw();
  };
});
$('find').onclick = () => { state.find = !state.find; $('find').className = state.find ? 'on' : ''; changed(false); };
$('fix').onclick = () => {
  state.fix = !state.fix;
  $('fix').className = state.fix ? 'on' : '';
  $('findHelp').textContent = state.fix ? 'Auto-fix sets timing and polarity itself.' : '';
  changed(false);
};
// Mix: how much of the processed sound against the original, for everything at once.
const wetChanged = () => {
  $('wet').parentElement.querySelector('output').textContent = percent(Number($('wet').value));
  audioChanged();
};
$('wet').oninput = () => {
  $('wet').parentElement.querySelector('output').textContent = percent(Number($('wet').value));
  live(wetChanged);
};
$('wet').onchange = wetChanged;
$('keepVolume').onchange = () => audioChanged();

// The limiter sits after the processing, so it redraws as the knob moves.
function limiterChanged() {
  for (const id of ['driveDb', 'ceilingDb']) {
    $(id).parentElement.querySelector('output').textContent = `${Number($(id).value).toFixed(1)} dB`;
  }
  draw();
}
for (const id of ['limiter', 'driveDb', 'ceilingDb']) {
  $(id).oninput = () => {
    if (id !== 'limiter') $('limiter').checked = true;
    limiterChanged();
    live(audioChanged);
  };
  $(id).onchange = () => { limiterChanged(); audioChanged(); };
}
limiterChanged();

const labSliders = ['labAmount', 'labLength', 'labPitch', 'labFrom', 'labTo', 'labRing', 'labFold', 'labBits', 'labLevel'];
function showLab() {
  for (const id of labSliders) {
    const input = $(id);
    input.parentElement.querySelector('output').textContent =
      input.dataset.unit ? input.value + input.dataset.unit : percent(Number(input.value));
  }
}
function labChanged() {
  showLab();
  audioChanged();
}
for (const id of ['lab', 'labSource', 'labReverse', ...labSliders]) {
  $(id).oninput = () => {
    if (id !== 'lab') $('lab').checked = true;
    showLab();
    live(labChanged);
  };
  $(id).onchange = () => {
    if (id !== 'lab') $('lab').checked = true;
    if (id === 'labSource' && $(id).value === 'sample' && !labSample) $('labFile').click();
    labChanged();
  };
}
$('labFile').onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const { track, sr } = await decode(file);
    // Kept at the project's rate so it plays at its own pitch.
    const mono = DSP.mono(track);
    const data = sr === state.sr ? mono : Float32Array.from({ length: Math.floor((mono.length * state.sr) / sr) },
      (_, i) => mono[Math.floor((i * sr) / state.sr)]);
    labSample = { data };
    $('labSource').value = 'sample';
    $('lab').checked = true;
    status(`Using ${file.name} in the transient lab.`);
    labChanged();
  } catch (e) {
    alert(`Couldn't read ${file.name}.`);
  }
};
$('labRandom').onclick = () => {
  const pick = (id, lo, hi) => {
    const input = $(id), step = Number(input.step);
    input.value = Math.round((lo + Math.random() * (hi - lo)) / step) * step;
  };
  const sources = ['hit', 'tone', 'noise', 'metal', ...(labSample ? ['sample'] : [])];
  $('labSource').value = sources[Math.floor(Math.random() * sources.length)];
  pick('labLength', 20, 150);
  pick('labPitch', -12, 12);
  pick('labFrom', 100, 5000);
  pick('labTo', 40, 2000);
  pick('labRing', 0, Math.random() < 0.4 ? 1500 : 0);
  pick('labFold', 0, Math.random() < 0.4 ? 0.8 : 0);
  pick('labBits', Math.random() < 0.25 ? 4 : 16, 16);
  $('labReverse').checked = Math.random() < 0.2;
  $('labAmount').value = 1;
  $('lab').checked = true;
  labChanged();
};
showLab();

function showDeflange() {
  for (const id of ['deAmount', 'deBoost', 'deLow', 'deHigh']) {
    const input = $(id);
    input.parentElement.querySelector('output').textContent =
      input.dataset.unit ? input.value + input.dataset.unit : percent(Number(input.value));
  }
}
function deflangeChanged() {
  showDeflange();
  audioChanged();
}
for (const id of ['deflange', 'deAmount', 'deBoost', 'deLow', 'deHigh']) {
  $(id).oninput = () => {
    if (id !== 'deflange') $('deflange').checked = true;
    showDeflange();
    live(deflangeChanged);
  };
  $(id).onchange = () => {
    if (id !== 'deflange') $('deflange').checked = true;
    deflangeChanged();
  };
}
showDeflange();

function showHarm() {
  for (const input of $('harm').closest('.device').querySelectorAll('input[type=range]')) {
    input.parentElement.querySelector('output').textContent =
      input.dataset.unit ? input.value + input.dataset.unit : percent(Number(input.value));
  }
}
function harmChanged() {
  showHarm();
  audioChanged();
}
for (const input of $('harm').closest('.device').querySelectorAll('input')) {
  input.oninput = () => {
    if (input.id !== 'harm') $('harm').checked = true;
    showHarm();
    live(harmChanged);
  };
  input.onchange = () => {
    if (input.id !== 'harm') $('harm').checked = true;
    harmChanged();
  };
}
showHarm();

function showWidener() {
  for (const id of ['wAmount', 'wSpread', 'wLow']) {
    const input = $(id);
    input.parentElement.querySelector('output').textContent =
      input.dataset.unit ? input.value + input.dataset.unit : percent(Number(input.value));
  }
}
function widenerChanged() {
  showWidener();
  audioChanged();
}
for (const id of ['widen', 'wAmount', 'wSpread', 'wLow']) {
  $(id).oninput = () => {
    if (id !== 'widen') $('widen').checked = true;
    showWidener();
    live(widenerChanged);
  };
  $(id).onchange = () => {
    if (id !== 'widen') $('widen').checked = true;
    widenerChanged();
  };
}
$('monoCheck').onchange = () => audioChanged();
showWidener();

function showShifts() {
  for (const id of ['lowMs', 'midMs', 'highMs']) {
    const v = Number($(id).value);
    $(id).parentElement.querySelector('output').textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)} ms`;
  }
}
function shiftChanged() {
  showShifts();
  audioChanged();
}
for (const id of ['shifter', 'lowMs', 'midMs', 'highMs']) {
  $(id).oninput = () => {
    if (id !== 'shifter') $('shifter').checked = true;
    showShifts();
    live(shiftChanged);
  };
  $(id).onchange = shiftChanged;
}
showShifts();

// While a frequency control is dragged only the spectrum follows; the rest on release.
const showSpectral = () => {
  for (const id of ['sDriveDb', 'sCeilingDb', 'slope', 'smoothing']) {
    const input = $(id);
    input.parentElement.querySelector('output').textContent =
      input.dataset.unit ? input.value + input.dataset.unit : percent(Number(input.value));
  }
};
function spectralChanged() {
  audioChanged();
}
for (const id of ['spectral', 'sDriveDb', 'sCeilingDb', 'slope', 'smoothing']) {
  $(id).oninput = () => {
    if (id !== 'spectral') $('spectral').checked = true;
    showSpectral();
    if (state.tracks.length) draw();
    live(spectralChanged);
  };
  $(id).onchange = spectralChanged;
}
showSpectral();
$('loop').onchange = () => { if (source) play(position()); };
$('zoomIn').onclick = () => zoom(0.5);
$('zoomOut').onclick = () => zoom(2);
$('zoomAll').onclick = () => setView(wholeView().start, wholeView().length);
$('scroll').oninput = () => {
  const [from, to] = viewStarts(state.view.length);
  setView(from + Number($('scroll').value) * (to - from), state.view.length);
};
// An export is of the sound itself, whatever is soloed for listening.
const unsoloed = (v) => {
  if (Array.isArray(v)) return v.map(unsoloed);
  if (!v || Object.getPrototypeOf(v) !== Object.prototype) return v;
  const copy = Object.fromEntries(Object.entries(v).map(([key, value]) => [key, unsoloed(value)]));
  if (copy.mode === 'transient') copy.solo = false;
  return copy;
};
$('exportMix').onclick = async () => {
  if (!state.tracks.length) return;
  await settled();
  const job = renderJob();
  if (job) save('processed-mix.wav', await engine('exportMix', unsoloed({ ...job, hear: 'processed' })));
};
$('exportTracks').onclick = async () => {
  await settled();
  Triggers.sync();
  const tracks = active(), routes = Route.plan(tracks.map((t) => ({ ...t, mute: false, solo: false })));
  busSound(tracks);
  for (const t of tracks) {
    // A group or bus is saved with what feeds it.
    const feeds = (x) => routes && routes.get(x.id).sends.some((s) => s.to === t.id);
    const out = tracks.some(feeds)
      ? await engine('bus', { id: t.id, sr: state.sr, total: length(), onsets: songHits(), tracks: tracks.map((x) => ({
        id: x.id, audio: x.processed, gain: x.mute && !x.solo ? 0 : x.gain, fx: unsoloed(chainOf(x)), onsets: hitsOf(x), ducks: ducksFor(x), sends: routes.get(x.id).sends })) })
      : await engine('chain', { track: t.processed, sr: state.sr, fx: unsoloed(chainOf(t)), onsets: hitsOf(t), ducks: ducksFor(t) });
    save(`${baseName(t.name)}-aligned.wav`, out.map((ch) => ch.map((v) => v * made.trim)));
  }
};

// The detect and align controls re-run the analysis; the other devices have their own handlers.
document.querySelectorAll('.detect input[type=range], .detect input[type=checkbox]').forEach((input) => {
  const show = () => {
    const out = input.parentElement.querySelector('output');
    if (out) out.textContent = input.dataset.unit ? input.value + input.dataset.unit : percent(Number(input.value));
  };
  show();
  const redetect = input.id === 'sensitivity' || input.id === 'minGapMs';
  // While playing, the sound is re-made as the slider moves.
  input.oninput = () => {
    show();
    live(() => process(redetect));
  };
  input.onchange = () => changed(redetect);
});

function setLoop(range) {
  state.loop = range;
  if (range) $('loop').checked = true;
  draw();
  if (source) play(position()); // the playhead stays where it is, in the new loop or not
}

// Which end of the loop is under the pointer: 0, 1 or -1.
function loopEnd(event) {
  if (!state.loop) return -1;
  const ruler = $('ruler'), at = sampleAt(ruler, event), near = (state.view.length / ruler.clientWidth) * 7;
  const [a, b] = state.loop.map((s) => Math.abs(s - at));
  return Math.min(a, b) > near ? -1 : a < b ? 0 : 1;
}
const hoverRuler = (event) => { $('ruler').style.cursor = loopEnd(event) < 0 ? '' : 'ew-resize'; };

// Dragging along the ruler sets the loop, snapped to its markers, and dragging either end of it
// resizes it. A click moves the playback bar there; Alt+click adds or removes a hit.
$('ruler').onpointerdown = (down) => {
  if (down.button !== 0) return;
  if (down.ctrlKey || down.metaKey) return pickMarks($('ruler'), null, down);
  const ruler = $('ruler'), end = loopEnd(down);
  const from = end < 0 ? snapAt(ruler, down) : state.loop[1 - end]; // the end that stays put
  let range = state.loop, moved = false;
  ruler.setPointerCapture(down.pointerId);
  ruler.onpointermove = (e) => {
    moved = moved || Math.abs(e.clientX - down.clientX) > (end < 0 ? 4 : 1);
    if (!moved) return;
    const to = Math.max(0, Math.min(length(), snapAt(ruler, e)));
    // Resizing never closes the loop up: it stays as it was until the ends are apart again.
    if (to === from) { if (end >= 0) return; range = null; }
    else range = [Math.max(0, Math.min(from, to)), Math.max(from, to)];
    state.loop = range;
    draw();
  };
  ruler.onpointerup = ruler.onpointercancel = () => {
    ruler.onpointermove = hoverRuler;
    ruler.onpointerup = ruler.onpointercancel = null;
    if (moved) setLoop(range);
    else if (down.altKey) toggleHit(down);
    else {
      state.cursor = Math.min(length(), Math.max(0, snapAt(ruler, down)));
      if (source) play(state.cursor);
      else draw();
    }
  };
};
$('ruler').onpointermove = hoverRuler;
// Right-click takes the loop away again.
$('ruler').oncontextmenu = (event) => { event.preventDefault(); setLoop(null); };

function toggleHit(event) {
  const at = sampleAt($('ruler'), event);
  const near = (state.view.length / $('ruler').clientWidth) * 6;
  const hit = state.onsets.findIndex((o) => Math.abs(o - at) < near);
  if (hit >= 0) state.onsets.splice(hit, 1);
  else state.onsets = [...state.onsets, at].sort((a, b) => a - b);
  draw();
  changed(false);
}

// Middle-button drag on any of the time views (their empty room too): sideways moves along the
// song, up and down zooms.
const panable = (el) => el instanceof Element && !['spectrum', 'eq'].includes(el.id) && !el.closest('button, input, select, label, .head');
// (The Master's lane sits below the editor, over the dock.)
const timeViews = [$('editor'), $('outputLane')];
const onTimeViews = (type, listener, options) => timeViews.forEach((el) => el.addEventListener(type, listener, options));
onTimeViews('mousedown', (e) => { if (e.button === 1 && panable(e.target)) e.preventDefault(); }, true);
onTimeViews('pointerdown', (down) => {
  if (down.button !== 1 || !panable(down.target) || !state.tracks.length) return;
  down.preventDefault();
  down.stopPropagation();
  middleDrag($('editor'), down, () => ({ from: state.view.start, span: state.view.length }), setView, $('ruler'));
}, true);

// The wheel scrolls the page; with Ctrl (or a pinch on a touch pad) it zooms the timeline.
onTimeViews('wheel', (event) => {
  if (!(event.ctrlKey || event.metaKey)) {
    // Sideways (or with Shift) it moves along the song.
    if (!(event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) || !state.tracks.length) return;
    event.preventDefault();
    const wide = event.target.clientWidth || 1000;
    setView(state.view.start + ((event.deltaX || event.deltaY) / wide) * state.view.length, state.view.length);
    return;
  }
  event.preventDefault(); // or the whole page would be zoomed
  const canvas = event.target instanceof HTMLCanvasElement ? event.target : null;
  zoom(event.deltaY > 0 ? 1.25 : 0.8, canvas && panable(canvas) ? sampleAt(canvas, event) : undefined);
}, { passive: false });

// Space plays and stops wherever the last click was, except while typing.
const typingIn = (el) => el instanceof HTMLTextAreaElement
  || (el instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button', 'file'].includes(el.type));
document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey || typingIn(event.target)) return;
  event.preventDefault(); // or the button or menu last used would be pressed instead
  if (!event.repeat) $('play').click();
});
// A focused button is pressed when Space is let go.
document.addEventListener('keyup', (event) => {
  if (event.code === 'Space' && !typingIn(event.target)) event.preventDefault();
});
window.addEventListener('resize', draw);
