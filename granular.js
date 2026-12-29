// The granular instrument's engine: a note is a stream of short pieces (grains) of a recording,
// played over one another. No page code here. Everything "random" comes from the note itself, so
// the same notes and settings always give exactly the same audio.
(function granularModule(root) {
  'use strict';

  const DEFAULTS = {
    root: 60, position: 0.25, size: 0.09, density: 30, spray: 0.03, pitchSpread: 0.08, stereo: 0.5,
    shape: 'smooth', speed: 0.1, freeze: false, reverse: 0, attack: 0.02, release: 0.2, gainDb: 0,
    loop: 'whole', loopStart: 0.25, loopEnd: 0.6, // the last two as fractions of the recording
  };
  const LOOPS = [['whole', 'Whole sound'], ['region', 'A region'], ['pingpong', 'A region, back and forth'], ['once', 'Off: stop at the end']];

  // Where the scan has got to, in seconds, given how far it would be if nothing stopped it. It
  // runs from the position to the far side of the loop, and from there stays inside it.
  function place(x, s, seconds) {
    const wrap = (v, size) => ((v % size) + size) % size;
    if (s.loop === 'once') return Math.max(0, Math.min(seconds, x));
    if (s.loop !== 'region' && s.loop !== 'pingpong') return wrap(x, seconds);
    const a = Math.min(s.loopStart, s.loopEnd) * seconds, size = Math.max(0.005, Math.abs(s.loopEnd - s.loopStart) * seconds);
    if (s.speed >= 0 ? x <= a + size : x >= a) return x;
    if (s.loop === 'region') return a + wrap(x - a, size);
    const d = wrap(x - a, 2 * size);
    return a + (d <= size ? d : 2 * size - d);
  }
  const SHAPES = [['smooth', 'Smooth'], ['triangle', 'Triangle'], ['flat', 'Flat top'], ['pluck', 'Pluck'], ['swell', 'Swell']];

  // The built-in sound: three seconds of middle C whose brightest part climbs through its harmonics.
  let built = null;
  function defaultSound() {
    if (built) return built;
    const sr = 48000, data = new Float32Array(3 * sr);
    for (let h = 1; h <= 10; h++) {
      const w = (2 * Math.PI * 261.6256 * h) / sr;
      for (let i = 0; i < data.length; i++) {
        const centre = 1 + 7 * (i / data.length);
        const level = (0.25 + Math.exp(-((h - centre) ** 2) / 3)) / h;
        data[i] += level * (Math.sin(w * i) + 0.5 * Math.sin(w * 1.004 * i + h));
      }
    }
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < data.length; i++) data[i] *= 0.8 / peak;
    built = { data, sr, name: 'Built-in tone' };
    return built;
  }

  // An instrument with everything set.
  const fresh = (sound) => ({ ...DEFAULTS, ...(sound || defaultSound()) });

  function random(seed) { // mulberry32: 0 to 1
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), s | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // A grain's envelope, from nothing to nothing.
  function envelope(shape) {
    const n = 1024;
    return Float32Array.from({ length: n }, (_, i) => {
      const x = i / (n - 1);
      if (shape === 'triangle') return 1 - Math.abs(2 * x - 1);
      if (shape === 'flat') return x < 0.15 ? x / 0.15 : x > 0.85 ? (1 - x) / 0.15 : 1;
      if (shape === 'pluck' || shape === 'swell') {
        const t = shape === 'pluck' ? x : 1 - x;
        return Math.min(1, t / 0.02) * Math.exp(-5 * t) * Math.min(1, (1 - t) * 10);
      }
      return 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
    });
  }

  // What the notes of a part share: the settings as they are now, and for each note its grains, one
  // after another. `next()` gives the note's next grain (or null when there are no more), and
  // `draw()` adds the part of a grain that lies between samples `a` and `b` of the song into `left`
  // and `right`, whose first element is sample `origin`.
  // `links` are the modulator assignments by setting (see midi.js): a grain takes the settings as
  // the modulators have them when it starts; the volume is followed through the note.
  function grainer(sound, sr, length, links = null) {
    const DSP = links && (root.DSP || require('./dsp.js'));
    const s = { ...DEFAULTS, ...sound };
    const { data } = s, len = data.length, seconds = len / s.sr;
    const shape = envelope(s.shape), size = Math.max(2, Math.round(s.size * sr)), every = 1 / s.density;
    const rise = Math.max(1, s.attack * sr), fall = Math.max(1, Math.round(s.release * sr));
    // More grains on top of each other are each made quieter.
    const gain = (0.6 * 10 ** (s.gainDb / 20)) / Math.sqrt(Math.max(1, s.size * s.density));
    const speed = s.freeze ? 0 : s.speed;
    function note({ at, held, pitch, seed }) {
      const rand = random(seed), timing = { start: at, held };
      // The attack and release as this note takes them.
      const taken = (key, base) => {
        const link = links && links[key];
        if (!link) return base;
        const on = link.parts.reduce((v, p) => v + p.depth * DSP.sourceValue(p.src, at + (p.src.type === 'env' ? Math.min(held, Math.round((p.src.a + p.src.h) * sr)) : 0), sr, timing), 0);
        return DSP.back(link, Math.min(1, Math.max(0, DSP.along(link, Math.min(link.hi, Math.max(link.lo, base))) + on)));
      };
      const up = Math.max(1, taken('attack', s.attack) * sr), down = Math.max(1, Math.round(taken('release', s.release) * sr));
      const end = Math.min(length, at + held + down);
      const level = links && links.level;
      // Worked out every 32 samples of the note.
      let kept = -1, gain0 = 1;
      const loud = level && ((j) => {
        const q = j >> 5;
        if (q !== kept) {
          kept = q;
          gain0 = level.parts.reduce((g, p) => { const u = DSP.sourceValue(p.src, at + 32 * q + 16, sr, timing); return g * Math.max(0, p.depth >= 0 ? 1 + p.depth * (u - 1) : 1 + p.depth * u); }, 1);
        }
        return gain0;
      });
      let k = 0;
      return {
        at, held, end, up, down, loud,
        next() {
          // Always the same five numbers for a grain, so that turning one control leaves the rest alone.
          const when = rand(), where = rand() * 2 - 1, tune = rand() * 2 - 1, side = rand() * 2 - 1, back = rand();
          const t = (k + (k ? 0.5 * (when - 0.5) : 0)) * every; // not quite regular, or it buzzes
          k++;
          const from = at + Math.round(t * sr);
          if (from >= end) return null;
          // The settings as the modulators have them now.
          let g = s, bend = 0;
          if (links) {
            g = { ...s };
            for (const key of ['position', 'spray', 'pitchSpread', 'stereo', 'reverse', 'speed']) if (links[key]) g[key] = DSP.linkValue(links[key], s[key], from, sr, timing);
            if (links.pitch) bend = links.pitch.parts.reduce((v, p) => v + p.depth * DSP.sourceValue(p.src, from, sr, timing), 0);
          }
          const rate = (s.sr / sr) * 2 ** ((pitch - s.root + bend + tune * g.pitchSpread) / 12);
          const span = (size - 1) * rate;
          // The middle of the grain: the position, moved on by the scan and looped.
          const scan = s.freeze ? 0 : g.speed;
          const centre = scan ? place(g.position * seconds + scan * t, g, seconds) : g.position * seconds;
          const middle = (centre + where * g.spray) * s.sr;
          const start = Math.max(0, Math.min(len - 1 - span, middle - span / 2));
          const angle = ((side * g.stereo + 1) * Math.PI) / 4;
          const both = g.stereo > 0;
          return { from, rate, start, reversed: back < g.reverse, l: gain * (both ? Math.SQRT2 * Math.cos(angle) : 1), r: gain * Math.SQRT2 * Math.sin(angle) };
        },
      };
    }
    function draw({ at, held, end, up, down, loud }, { from, rate, start, reversed, l, r }, left, right, origin, a, b) {
      const last = Math.min(size, end - from, b - from);
      for (let i = Math.max(0, a - from); i < last; i++) {
        let p = start + (reversed ? size - 1 - i : i) * rate;
        if (p >= len - 1) p %= len - 1; // a grain longer than the recording
        const n = p | 0, f = p - n, j = from + i - at;
        const env = Math.min(1, (j < held ? j : held) / up) * (j < held ? 1 : 1 - (j - held) / down);
        let v = (data[n] * (1 - f) + data[n + 1] * f) * shape[((i * 1023) / (size - 1)) | 0] * env;
        if (loud) v *= loud(j);
        left[from - origin + i] += l * v;
        if (right) right[from - origin + i] += r * v;
      }
    }
    return { note, draw, size, fall, stereo: s.stereo > 0 || !!(links && links.stereo), silent: len < 2 };
  }

  // The notes, as grains want them.
  const listed = (notes, sr, bpm, offsetS) => {
    const beat = (60 / bpm) * sr;
    return notes.map((n) => ({
      at: Math.max(0, Math.round(offsetS * sr + n.start * beat)), held: Math.round(n.length * beat), pitch: n.pitch,
      seed: Math.imul(n.pitch + 1, 73856093) ^ Math.imul(Math.round(n.start * 960) + 1, 19349663),
    }));
  };

  // Makes the audio a grain at a time, pausing after each, so that a long one can be spread out.
  // Returns the channels: one, or two when the grains are spread across the sides.
  function* work(notes, sound, sr, bpm, offsetS, length, links) {
    // Taken now: the settings and notes may change while this is paused.
    const grains = grainer(sound, sr, length, links), list = listed(notes, sr, bpm, offsetS);
    const channels = Array.from({ length: grains.stereo ? 2 : 1 }, () => new Float32Array(length));
    const [left, right] = channels;
    if (grains.silent) return channels;
    for (const n of list) {
      const note = grains.note(n);
      for (let grain = note.next(); grain; grain = note.next()) {
        grains.draw(note, grain, left, right, 0, 0, length);
        yield;
      }
    }
    return channels;
  }

  // The same grains as voices for the live player (see midi.js): each note keeps the grains that are
  // sounding and makes the next as their time comes.
  function voices(notes, sound, sr, bpm, offsetS, length, links) {
    const grains = grainer(sound, sr, length, links);
    if (grains.silent) return [];
    return listed(notes, sr, bpm, offsetS).map((n) => {
      // (A modulated release may be longer: up to the longest it can be set.)
      const to = Math.min(length, n.at + n.held + (links && links.release ? Math.round(links.release.hi * sr) : grains.fall));
      let note = null, coming = null, sounding = [], done = -1;
      return {
        at: n.at, from: n.at, to,
        run(left, right, origin, a, b) {
          if (a !== done) { // begun part way in, or gone back: the grains before are passed over
            note = grains.note(n);
            coming = note.next();
            sounding = [];
          }
          const first = n.at + a, last = n.at + b;
          for (; coming && coming.from < last; coming = note.next()) if (coming.from + grains.size > first) sounding.push(coming);
          let kept = 0;
          for (const grain of sounding) {
            grains.draw(note, grain, left, right, origin, first, last);
            if (grain.from + grains.size > last) sounding[kept++] = grain;
          }
          sounding.length = kept;
          done = b;
        },
      };
    }).filter((v) => v.from < v.to);
  }

  // All in one go.
  function render(...args) {
    const job = work(...args);
    let step;
    do step = job.next(); while (!step.done);
    return step.value;
  }

  const api = { DEFAULTS, SHAPES, LOOPS, place, defaultSound, fresh, work, render, voices };
  api.source = String(granularModule); // for the audio thread
  if (typeof module !== 'undefined') module.exports = api;
  else root.Granular = api;
})(this);
