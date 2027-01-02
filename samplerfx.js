// What the Sampler does to a voice beyond reading the recording: a filter, an LFO, decay and sustain,
// a limit on how many notes sound at once, warping to the project's tempo, and slices that have been
// moved, added or removed. All of it is absent until asked for, so older projects sound as they did.
// Used by midi.js, on the page, in the workers and in the audio thread alike.
(function samplerFxModule(root) {
  'use strict';

  const Play = () => root.SamplePlay || require('./sampleplay.js');
  const Dsp = () => root.DSP || require('./dsp.js');

  const FILTER = { on: false, type: 'low', slope: 12, freq: 22000, res: 0, drive: 0 };
  const LFO = { on: false, shape: 'sine', sync: false, rate: 1, beats: 1, pitch: 0, volume: 0, cutoff: 0, pan: 0 };
  const WARP = { on: false, bars: 1, mode: 'beats', preserve: 'transients', loop: 'forward', env: 100 };

  // ---------------------------------------------------------------- slices

  // Slices are numbered by the note that plays them. Until one is edited, slice n runs from
  // slices[n] to slices[n + 1]. After, `ends[n]` says where it stops (null: it was removed), the
  // starts need not be in order, and the numbers never move, so notes keep their sounds.
  function span(sample, n) {
    const { slices, ends } = sample;
    if (!slices || !(n >= 0 && n < slices.length - 1)) return null;
    if (!ends) return [slices[n], slices[n + 1]];
    return ends[n] === null || ends[n] === undefined ? null : [slices[n], ends[n]];
  }
  const ordered = (sample) => Array.from({ length: Math.max(0, (sample.slices || []).length - 1) }, (_, n) => ({ n, at: span(sample, n) }))
    .filter((s) => s.at).sort((a, b) => a.at[0] - b.at[0]);
  const ensure = (sample) => { if (!sample.ends) sample.ends = sample.slices.slice(1); };
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const leastOf = (sample) => Math.min(0.5, 32 / Math.max(64, sample.data.length));
  // The slice that ends where slice n starts.
  const before = (sample, n) => { const at = span(sample, n); return at && ordered(sample).find((s) => s.n !== n && near(s.at[1], at[0])); };

  // A slice's start moved to x; one that ran up to it still does.
  function moveStart(sample, n, x) {
    ensure(sample);
    const at = span(sample, n), prev = before(sample, n), least = leastOf(sample);
    const others = ordered(sample).filter((s) => s.n !== n && s.at[0] < at[0]);
    const low = prev ? prev.at[0] + least : Math.max(0, ...others.map((s) => s.at[1]));
    const to = Math.max(low, Math.min(at[1] - least, x));
    sample.slices[n] = to;
    if (prev) sample.ends[prev.n] = to;
    return to;
  }
  // A slice's end alone, which may leave a gap after it but not run into the next.
  function moveEnd(sample, n, x) {
    ensure(sample);
    const at = span(sample, n), after = ordered(sample).filter((s) => s.n !== n && s.at[0] >= at[1] - 1e-9);
    const high = after.length ? after[0].at[0] : 1;
    return (sample.ends[n] = Math.max(at[0] + leastOf(sample), Math.min(high, x)));
  }
  // A new slice starting at x: the one x falls in is cut in two, or the gap is filled. `used(n)` says
  // whether any note plays number n; a removed number nothing plays is taken again. Returns its number.
  function addAt(sample, x, used = () => true, limit = 128) {
    ensure(sample);
    const least = leastOf(sample), list = ordered(sample);
    const inside = list.find((s) => x > s.at[0] + least && x < s.at[1] - least);
    if (!inside && list.some((s) => x >= s.at[0] - least && x < s.at[1])) return null;
    const next = list.find((s) => s.at[0] > x);
    const end = inside ? inside.at[1] : next ? next.at[0] : Math.max(sample.end ?? 1, x + least);
    let n = sample.ends.findIndex((e, i) => (e === null || e === undefined) && !used(i));
    if (n < 0) {
      n = sample.slices.length - 1;
      if (n >= limit) return null;
      sample.slices.splice(n, 0, x);
      sample.ends.push(end);
    } else { sample.slices[n] = x; sample.ends[n] = end; }
    if (inside) sample.ends[inside.n] = x;
    if (sample.per) {
      if (inside && sample.per[inside.n]) sample.per[n] = { ...sample.per[inside.n] };
      else delete sample.per[n];
    }
    if (sample.mute) sample.mute[n] = false;
    return n;
  }
  // A slice taken away. Its number stays empty; with `merge`, the one before takes its length.
  function remove(sample, n, merge = true) {
    ensure(sample);
    const at = span(sample, n);
    if (!at) return;
    const prev = merge && before(sample, n);
    if (prev) sample.ends[prev.n] = at[1];
    sample.ends[n] = null;
    if (sample.per) delete sample.per[n];
  }
  const snapshot = (sample) => JSON.stringify([sample.slices, sample.ends || null, sample.per || null, sample.slicing, sample.mute || null]);
  function restore(sample, text) {
    const [slices, ends, per, slicing, mute] = JSON.parse(text);
    Object.assign(sample, { slices, slicing });
    if (ends) sample.ends = ends; else delete sample.ends;
    if (per) sample.per = per; else delete sample.per;
    if (mute) sample.mute = mute; else delete sample.mute;
  }

  // ---------------------------------------------------------------- snapshots

  // A sampler can keep several sets of its settings. The live fields are the one in use (sample.shot);
  // the others are in sample.shots. A note plays the one it is tagged with, an untagged one the first.
  const OWN = ['shots', 'shot', 'tempo', 'pieces', 'morph', 'looper'];
  // Copied all the way down, but for recordings, which are never written over and so are shared.
  function copy(v) {
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
    if (Array.isArray(v)) return v.map(copy);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
  }
  const stateOf = (sample) => Object.fromEntries(Object.entries(sample).filter(([k]) => !OWN.includes(k)).map(([k, v]) => [k, copy(v)]));
  function addShot(sample) {
    if (!sample.shots) { sample.shots = [{ id: 1, name: 'Snapshot 1' }]; sample.shot = 1; }
    const id = 1 + Math.max(...sample.shots.map((s) => s.id));
    sample.shots.find((s) => s.id === sample.shot).state = stateOf(sample);
    sample.shots.push({ id, name: `Snapshot ${id}` });
    sample.shot = id;
    return id;
  }
  function switchShot(sample, id) {
    const to = (sample.shots || []).find((s) => s.id === id);
    if (!to || id === sample.shot) return false;
    sample.shots.find((s) => s.id === sample.shot).state = stateOf(sample);
    for (const k of Object.keys(sample)) if (!OWN.includes(k)) delete sample[k];
    Object.assign(sample, to.state);
    delete to.state;
    sample.shot = id;
    return true;
  }
  function removeShot(sample, id) {
    if (!sample.shots || sample.shots.length < 2) return false;
    if (id === sample.shot) switchShot(sample, sample.shots.find((s) => s.id !== id).id);
    sample.shots = sample.shots.filter((s) => s.id !== id);
    return true;
  }
  const shotId = (sample, note) => (sample.shots ? note.shot ?? sample.shots[0].id : undefined);
  // The settings a note is played with.
  function shotOf(sample, note) {
    const id = shotId(sample, note);
    if (id === undefined || id === sample.shot) return sample;
    const found = sample.shots.find((s) => s.id === id) || sample.shots[0];
    return found.state ? { ...found.state, tempo: sample.tempo } : sample;
  }
  const states = (sample) => [sample, ...(sample.shots || []).map((s) => s.state).filter(Boolean)];
  const anyLimited = (sample) => !!sample && states(sample).some((s) => s.voices > 0 || s.retrig);
  const stereo = (sample, notes = []) => states(sample).some((s) => (s.lfo && s.lfo.on && s.lfo.pan) || (s.slices && (s.per || []).some((p) => p && p.pan)) || curvedPan(s))
    || states(sample).some((s) => (s.loops || []).some((l) => l.pan)) || notes.some((n) => n.cut && n.cut.pan);

  // A number from 0 to 1 that is the same for the same two numbers.
  const chance = (a, b) => (hash(Math.round(a * 960) ^ Math.imul(b | 0, 2654435761)) + 1) / 2;

  // Partway (t, 0 to 1) from one set of settings to another: numbers slide, anything else changes over
  // at its own point along the way.
  function between(a, b, t, path = '') {
    if (t <= 0) return copy(a);
    if (t >= 1) return copy(b);
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
    if (a && b && typeof a === 'object' && typeof b === 'object' && !ArrayBuffer.isView(a)) {
      const out = Array.isArray(a) ? [] : {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out[k] = between(a[k], b[k], t, `${path}.${k}`);
      return out;
    }
    let h = 0;
    for (let i = 0; i < path.length; i++) h = Math.imul(h ^ path.charCodeAt(i), 16777619);
    return copy(t > 0.15 + 0.7 * ((hash(h) + 1) / 2) ? b : a);
  }

  // The spectrum of one part of a recording, worked out once.
  const models = new WeakMap();
  function model(data, sr, a, b) {
    let kept = models.get(data);
    if (!kept) models.set(data, (kept = new Map()));
    const key = `${a}:${b}`;
    if (!kept.has(key)) {
      if (kept.size > 70) kept.clear();
      kept.set(key, (root.Spectral || require('./spectral.js')).analyse(data.slice(a, b), sr));
    }
    return kept.get(key);
  }

  // ---------------------------------------------------------------- warp

  const warping = (sample) => !!(sample.warp && sample.warp.on);
  // How much longer the sample's trimmed part has to be to last its number of bars at this tempo.
  function warpRatio(sample, bpm) {
    const w = { ...WARP, ...sample.warp };
    const seconds = ((sample.end ?? 1) - (sample.start ?? 0)) * sample.data.length / sample.sr;
    return Math.max(0.1, Math.min(10, (w.bars * 4 * 60) / bpm / Math.max(1e-3, seconds)));
  }
  const guessBars = (seconds, bpm) => Math.max(0.25, Math.min(64, 2 ** Math.round(Math.log2(Math.max(1e-3, seconds * bpm / 240)))));

  // `data` made `ratio` times as long. 'tones' stretches evenly; 'beats' keeps each piece between hits
  // (or beat divisions) as it was and only moves where it starts.
  function warped(data, sr, ratio, settings, bpm) {
    const w = { ...WARP, ...settings };
    if (Math.abs(ratio - 1) < 1e-4) return data.slice();
    if (w.mode === 'tones') return Play().stretched(data, sr, ratio);
    const out = new Float32Array(Math.max(2, Math.round(data.length * ratio)));
    let cuts;
    if (w.preserve === 'transients') cuts = Dsp().detectOnsets(data, sr, { sensitivity: 0.6, minGapMs: 60 });
    else {
      const beats = { '1/4': 1, '1/8': 0.5, '1/16': 0.25 }[w.preserve] || 0.5, step = Math.max(64, (beats * 60 / bpm) * sr / ratio);
      cuts = [];
      for (let x = step; x < data.length; x += step) cuts.push(Math.round(x));
    }
    const marks = [0, ...cuts.filter((c) => c > 64 && c < data.length - 64), data.length];
    const edge = Math.round(0.003 * sr);
    for (let s = 0; s + 1 < marks.length; s++) {
      const a = marks[s], long = marks[s + 1] - a, A = Math.round(a * ratio), room = Math.min(out.length, Math.round(marks[s + 1] * ratio)) - A;
      const tail = Math.max(2, long >> 1), hold = (Math.max(0, Math.min(100, w.env)) / 100) * room;
      const filled = w.loop === 'off' ? Math.min(long, room) : room;
      for (let i = 0; i < filled; i++) {
        let at = i;
        if (i >= long) { // the piece ran out before the next one starts
          let over = (i - long) % (w.loop === 'pingpong' ? 2 * tail : tail);
          if (w.loop === 'pingpong') over = over < tail ? tail - 1 - over : over - tail;
          at = long - tail + over;
        }
        let g = Math.min(1, a ? i / edge : 1, (filled - i) / edge);
        if (i > hold && hold < room) g *= Math.max(0, 1 - (i - hold) / (room - hold));
        out[A + i] = data[a + at] * g;
      }
    }
    return out;
  }
  const warpCache = new WeakMap(); // recording -> settings -> the warped part
  function warpedPart(data, sr, from, to, ratio, settings, bpm) {
    let kept = warpCache.get(data);
    if (!kept) warpCache.set(data, (kept = new Map()));
    const key = JSON.stringify([from, to, ratio, sr, bpm, settings]);
    let made = kept.get(key);
    if (!made) {
      if (kept.size > 80) kept.clear();
      kept.set(key, (made = warped(data.subarray(from, to), sr, ratio, settings, bpm)));
    }
    return made;
  }

  // ---------------------------------------------------------------- the LFO, filter and envelope

  const hash = (n) => { let x = Math.imul(n ^ 0x5bd1e995, 0x27d4eb2d); x ^= x >>> 15; return ((x >>> 0) / 4294967295) * 2 - 1; };
  function wave(shape, phase) {
    const f = phase - Math.floor(phase);
    if (shape === 'triangle') return f < 0.25 ? 4 * f : f < 0.75 ? 2 - 4 * f : 4 * f - 4;
    if (shape === 'saw') return 1 - 2 * f;
    if (shape === 'square') return f < 0.5 ? 1 : -1;
    if (shape === 'random') return hash(Math.floor(phase));
    return Math.sin(2 * Math.PI * f);
  }
  const lfoHz = (l, bpm) => (l.sync ? bpm / 60 / Math.max(1 / 64, l.beats) : l.rate);

  const filtering = (s) => !!(s.filter && s.filter.on);
  const wobbling = (s) => !!(s.lfo && s.lfo.on);
  const dressed = (s) => filtering(s) || wobbling(s) || !!s.preDb || (s.sustain !== undefined && s.sustain < 1);

  // Curves drawn over the recording (pitch in semitones, cutoff in octaves, resonance and pan added):
  // a slice's own, else the whole sampler's; only those that move anything.
  const CURVES = ['pitch', 'cutoff', 'res', 'pan'];
  function curvesOf(sample, n) {
    const own = (sample.slices && sample.per && sample.per[n] && sample.per[n].curves) || null;
    if (!own && !sample.curves) return null;
    let found = null;
    for (const key of CURVES) {
      const points = (own && own[key]) || (sample.curves && sample.curves[key]);
      if (points && points.some((p) => p[1] || (p[3] && p[3].depth))) (found || (found = {}))[key] = points;
    }
    return found;
  }
  const curvedPan = (sample) => [sample.curves, ...(sample.per || []).map((p) => p && p.curves)].some((c) => c && c.pan && c.pan.some((p) => p[1] || (p[3] && p[3].depth)));

  // The pitch bend with the LFO's and the drawn curve's added to it, in semitones at sample i of the note.
  function bend(gl, sample, sr, bpm, drawn) {
    const l = wobbling(sample) && sample.lfo.pitch ? { ...LFO, ...sample.lfo } : null, curve = drawn && drawn.pitch;
    if (!l && !curve) return gl;
    const step = l ? lfoHz(l, bpm) / sr : 0;
    const made = (i) => (gl ? gl(i) : 0) + (l ? l.pitch * wave(l.shape, i * step) : 0) + (curve ? curve(i) : 0);
    made.low = (gl ? gl.low : 0) - (l ? Math.abs(l.pitch) : 0) + (curve ? curve.low : 0);
    made.modulated = true;
    return made;
  }

  // The voice put through the filter and shaped. The filter remembers what it has heard, so a run that
  // starts part way in works through the note from its beginning first.
  function dress(voice, c, sample, drawn = null) {
    const cutting = drawn && drawn.cutoff, ringing = drawn && drawn.res, placed = drawn && drawn.pan;
    const sr = c.sr, f = filtering(sample) || cutting || ringing ? { ...FILTER, ...(filtering(sample) ? sample.filter : { type: (sample.filter || {}).type || FILTER.type }) } : null, l = wobbling(sample) ? { ...LFO, ...sample.lfo } : null;
    const sustain = sample.env ? 1 : sample.sustain ?? 1; // (a drawn envelope has its own)
    const rise = Math.max(1, (sample.attack ?? 0.002) * sr), sink = Math.max(1, (sample.decay ?? 0.6) * sr);
    const before = 10 ** ((sample.preDb || 0) / 20); // the gain ahead of the filter's drive
    if (!f && !(l && (l.volume || l.pan)) && sustain >= 1 && before === 1 && !placed) return voice;
    const step = l ? lfoHz(l, c.bpm) / sr : 0;
    const stages = f ? (f.slope === 24 ? 2 : 1) : 0;
    const res = f ? Math.max(0, Math.min(1, f.res)) : 0;
    let k = Math.SQRT2 * (1 - res) + 0.06 * res;
    const push = f ? 10 ** (Math.max(0, f.drive) / 20) : 1, calm = 1 / Math.sqrt(push);
    const states = new Float64Array(8); // two stages for each side
    let done = 0, a1 = 0, a2 = 0, a3 = 0, tuned = -1, aside = null, right = null;
    const tune = (i) => {
      const hz = f.freq * (l && l.cutoff ? 2 ** (l.cutoff * wave(l.shape, i * step)) : 1) * (cutting ? 2 ** cutting(i) : 1);
      if (ringing) { const r = Math.max(0, Math.min(1, res + ringing(i))); k = Math.SQRT2 * (1 - r) + 0.06 * r; }
      const g = Math.tan(Math.PI * Math.max(20, Math.min(sr * 0.45, hz)) / sr);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    };
    const filter = (x, side) => {
      if (push > 1) x = Math.tanh(x * push) * calm;
      for (let s = 0; s < stages; s++) {
        const at = 4 * side + 2 * s, v3 = x - states[at + 1], v1 = a1 * states[at] + a2 * v3, v2 = states[at + 1] + a2 * states[at] + a3 * v3;
        states[at] = 2 * v1 - states[at];
        states[at + 1] = 2 * v2 - states[at + 1];
        x = f.type === 'high' ? x - k * v1 - v2 : f.type === 'band' ? v1 * k : f.type === 'notch' ? x - k * v1 : v2;
      }
      return x;
    };
    // Samples a to b of the note, added to outL and outR from index j (nowhere when outL is null).
    const chunk = (outL, outR, j, a, b, stereo) => {
      const n = b - a;
      if (!aside || aside.length < n) { aside = new Float32Array(n); right = new Float32Array(n); }
      aside.fill(0, 0, n);
      right.fill(0, 0, n);
      voice.run(aside, stereo ? right : null, voice.at + a, a, b);
      for (let i = a, m = 0; i < b; i++, m++) {
        let x = aside[m] * before, y = right[m] * before;
        if (f) {
          const block = i >> 4;
          if (block !== tuned) { tuned = block; tune(block << 4); }
          x = filter(x, 0);
          if (stereo) y = filter(y, 1);
        }
        let g = 1;
        if (sustain < 1 && i > rise) g = sustain + (1 - sustain) * Math.max(0, 1 - (i - rise) / sink);
        let gl = g, gr = g;
        if (l && (l.volume || l.pan)) {
          const v = wave(l.shape, i * step);
          if (l.volume) { gl *= 1 - l.volume * 0.5 * (1 - v); gr = gl; }
          if (l.pan && stereo) { gl *= Math.min(1, 1 - l.pan * v); gr *= Math.min(1, 1 + l.pan * v); }
        }
        if (placed && stereo) { const v = placed(i); gl *= Math.max(0, Math.min(1, 1 - v)); gr *= Math.max(0, Math.min(1, 1 + v)); }
        if (outL) { outL[j + m] += x * gl; if (stereo) outR[j + m] += y * gr; }
      }
    };
    return {
      at: voice.at, from: voice.from, to: voice.to, pitch: voice.pitch,
      run(outL, outR, base, a, b) {
        const stereo = !!outR;
        if (a < done) { done = 0; tuned = -1; states.fill(0); }
        while (done < a) { const next = Math.min(a, done + 512); chunk(null, null, 0, done, next, stereo); done = next; }
        chunk(outL, outR, voice.at + a - base, a, b, stereo);
        done = b;
      },
    };
  }

  // ---------------------------------------------------------------- how many at once

  const limited = (s) => !!(s && (s.voices > 0 || s.retrig));

  // Notes over the limit cut the oldest; with retrig a note cuts the one of its pitch still sounding.
  // `voices` carry `pitch`; `shape(voice, gain)` applies the quick fade that ends a cut one.
  function limit(voices, sample, sr, shape) {
    const fade = Math.max(1, Math.round(0.005 * sr)), cuts = new Map();
    let sounding = [];
    const order = voices.map((v, i) => i).sort((a, b) => voices[a].at - voices[b].at || a - b);
    const cut = (i, at) => { cuts.set(i, at); sounding = sounding.filter((j) => j !== i); };
    for (const i of order) {
      const v = voices[i];
      sounding = sounding.filter((j) => voices[j].to > v.at);
      if (sample.retrig) for (const j of sounding.filter((j) => voices[j].pitch === v.pitch)) cut(j, v.at);
      if (sample.voices > 0) while (sounding.length >= sample.voices) cut(sounding[0], v.at);
      sounding.push(i);
    }
    return voices.map((v, i) => {
      const at = cuts.get(i);
      if (at === undefined) return v;
      if (at <= v.at) return null;
      const rel = at - v.at, made = shape(v, (n) => (n < rel ? 1 : Math.max(0, 1 - (n - rel) / fade)));
      return { ...made, to: Math.min(v.to, at + fade) };
    }).filter((v) => v && v.from < v.to);
  }

  const api = { LOOP_BASE: 96, copy, stateOf, addShot, switchShot, removeShot, shotId, shotOf, curvesOf, anyLimited, stereo, chance, between, model, FILTER, LFO, WARP, span, ordered, moveStart, moveEnd, addAt, remove, snapshot, restore, before,
    warping, warpRatio, warped, warpedPart, guessBars, wave, lfoHz, filtering, wobbling, dressed, bend, dress, limited, limit };
  api.source = String(samplerFxModule); // for the audio thread
  if (typeof module !== 'undefined') module.exports = api;
  else root.SamplerFx = api;
})(this);
