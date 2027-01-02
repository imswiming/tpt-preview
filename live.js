// Playback that processes as it plays, so EQ, filters, limiters, gain, widener and mix are heard the
// moment they are changed. It runs in an AudioWorklet. The sound is the same as the export's: the
// same filters and the same sums, worked through a little at a time.
//
// A graph is plain data:
//   { stems: [{ key, id, gain, fx }], master: [fx], original: key, trim, wet, hear, mono, length }
// A stem that is an instrument track has `inst` in place of `key`: its notes and settings, played here
// a voice at a time (see Midi.player), with recordings named by { $buf: key }.
// where each fx is { type: 'duck' | 'gain' | 'sections' | ..., sid, ver, ...settings }. `sid` names the
// stage from one graph to the next, and `ver` changes when its settings do. A stage lives as long as
// its name is in the graph, keeping its echoes and filter memory; wires that change are crossfaded.
// Every stage is asked for samples and takes what it needs from the one before, so a stage that
// has to see ahead (the limiters) simply asks early and adds no delay.
//
// Delay compensation comes of that: sample k is the same moment of the song at every point in the
// graph, so parallel paths, other tracks and the playback position line up without anything being
// delayed. What a stage that looks ahead does cost is that a setting moved *before* it is heard that
// much later. Each such stage reports its reach (see REACH): how far ahead it reads, and how much it
// has to have heard before its first sample is right.
(function liveModule(root) {
  'use strict';

  // Recordings of unchanged tracks (tape.js): loaded before this in the page and its workers.
  const Tape = root.Tape || (typeof require === 'function' ? require('./tape.js') : null);
  const BLOCK = 128;
  const LONGEST_BUMP = 4096; // a half-wave longer than this (under 6 Hz) is limited in parts
  const FADE = 1024; // samples over which a wire comes in or goes out
  const GLIDE = 0.015; // seconds: how fast a moved setting is reached
  const HISTORY = 8192; // samples kept behind what is being read, over and above the stages' reach

  // Whether two lots of settings are the same. Recordings and level lists (typed arrays) are replaced
  // rather than changed, so they are only the same when they are the same one.
  function same(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a !== a && b !== b;
    if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b) || Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
      return true;
    }
    let count = 0;
    for (const k in a) { if (!(k in b) || !same(a[k], b[k])) return false; count++; }
    for (const k in b) count--;
    return count === 0;
  }
  function copy(v) {
    if (typeof v !== 'object' || !v || ArrayBuffer.isView(v)) return v;
    if (Array.isArray(v)) return v.map(copy);
    const out = {};
    for (const k in v) out[k] = copy(v[k]);
    return out;
  }
  // Numbers the versions of named things: the same number as long as the thing hasn't changed.
  function stamper() {
    const kept = new Map();
    let last = 0;
    return (name, value) => {
      let was = kept.get(name);
      if (!was || !same(was.value, value)) kept.set(name, (was = { value: copy(value), version: ++last }));
      return was.version;
    };
  }

  // The audio thread must not make new arrays while it plays: collecting them again stops it, and a
  // stop is a crackle. So each thing that makes sound owns the blocks it hands on. A block is good
  // until the same thing is next asked, and whoever is given it may change it in place.
  function scratch() {
    let held = null;
    return (n) => {
      if (!held || held[0].length !== n) held = [new Float32Array(n), new Float32Array(n)];
      return held;
    };
  }

  // A queue of samples for two channels.
  function queue() {
    let data = [new Float32Array(16384), new Float32Array(16384)], count = 0;
    const out = scratch();
    return {
      get count() { return count; },
      get data() { return data; },
      // All of `block`, or all of it from sample `from` on.
      push(block, from = 0) {
        const n = block[0].length - from;
        if (count + n > data[0].length) {
          data = data.map((ch) => { const bigger = new Float32Array(2 * (count + n)); bigger.set(ch.subarray(0, count)); return bigger; });
        }
        for (let c = 0; c < 2; c++) {
          const to = data[c], ch = block[c];
          if (!from) to.set(ch, count);
          else for (let i = 0; i < n; i++) to[count + i] = ch[from + i];
        }
        count += n;
      },
      take(n) {
        const taken = out(n);
        for (let c = 0; c < 2; c++) {
          const from = data[c], to = taken[c];
          for (let i = 0; i < n; i++) to[i] = from[i];
          from.copyWithin(0, n, count);
        }
        count -= n;
        return taken;
      },
    };
  }

  // The recording, from `at`, going round the loop if there is one. Past the end it is silent.
  function reader(track, at, loop) {
    let pos = at;
    const made = scratch();
    return (n) => {
      const out = made(n), L = out[0], R = out[1], left = track[0], right = track[track.length > 1 ? 1 : 0];
      for (let i = 0; i < n; i++) {
        if (loop && pos >= loop[1]) pos = loop[0];
        L[i] = left[pos] || 0;
        R[i] = right[pos] || 0;
        pos++;
      }
      return out;
    };
  }

  // Settings with their recordings swapped for names, and back: a recording is sent to the audio
  // thread once, not with every change. `name` gives each typed array its key.
  function pack(value, name, buffers) {
    if (typeof value !== 'object' || !value) return value;
    if (ArrayBuffer.isView(value)) { const key = name(value); buffers.set(key, value); return { $buf: key }; }
    if (Array.isArray(value)) return value.map((v) => pack(v, name, buffers));
    const out = {};
    for (const k in value) out[k] = pack(value[k], name, buffers);
    return out;
  }
  function unpack(value, buffers) {
    if (typeof value !== 'object' || !value || ArrayBuffer.isView(value)) return value;
    if (value.$buf !== undefined) return buffers.get(value.$buf);
    if (Array.isArray(value)) return value.map((v) => unpack(v, buffers));
    const out = {};
    for (const k in value) out[k] = unpack(value[k], buffers);
    return out;
  }

  // An instrument's voices from song position `at` on, going round the loop if there is one. When
  // notes or settings change, the old and the new play side by side for a moment and one is faded
  // into the other, so sounding notes change without a click.
  function voices(Midi, sr, buffers, at, loop) {
    const SWAP = 512;
    let pos = at, now = null, old = null, done = 0, pending = null;
    const made = scratch(), before = scratch(), memory = new Map(); // what these notes remember
    const make = (spec) => Midi.player(spec, sr, !!now, memory);
    // (Names are turned back into recordings as a change arrives: one waiting its turn may outlive them.)
    const change = (spec) => {
      if (!now) now = make(spec);
      else if (old) pending = spec;
      else {
        const next = make(spec);
        // One that carries straight on from where the last had got to takes its place at once: run
        // side by side, the two would be working the same oscillators and delays.
        if (!(next.carries && now.carries)) { old = now; done = 0; }
        now = next;
      }
    };
    const play = (unit, out, offset, from, n) => {
      const whole = !offset && n === out[0].length; // only a loop's end needs part of a block
      const L = whole ? out[0] : out[0].subarray(offset, offset + n), R = whole ? out[1] : out[1].subarray(offset, offset + n);
      unit.mix(L, R, from, n);
      if (!unit.stereo) R.set(L);
    };
    return {
      set: (spec) => change(unpack(spec, buffers)),
      pull(n) {
        const out = made(n), was = old && before(n);
        out[0].fill(0);
        out[1].fill(0);
        if (was) { was[0].fill(0); was[1].fill(0); }
        for (let filled = 0; filled < n;) {
          if (loop && pos >= loop[1]) pos = loop[0];
          const run = loop ? Math.min(n - filled, loop[1] - pos) : n - filled;
          play(now, out, filled, pos, run);
          if (old) play(old, was, filled, pos, run);
          filled += run;
          pos += run;
        }
        if (old) {
          out.forEach((ch, c) => { for (let i = 0; i < n; i++) ch[i] = was[c][i] + (ch[i] - was[c][i]) * Math.min(1, (done + i + 1) / SWAP); });
          done += n;
          if (done >= SWAP) {
            old = null;
            const next = pending;
            pending = null;
            if (next) change(next);
          }
        }
        return out;
      },
    };
  }

  // Notes played from the keyboard or a pad, over whatever else is going on. Each is a one-note
  // instrument: { id, spec, release } starts one (spec.notes holds the note, starting at 0), off()
  // lets it go, fading over `release` seconds, and set() changes the sound of those still going
  // (the instrument and its settings; each keeps its own note).
  // Past KEY_VOICES at once, the oldest is taken over, with a fade too short to be a wait.
  const KEY_VOICES = 24;
  function keyboard(Midi, sr, buffers) {
    let list = [];
    const made = scratch();
    const fadeOut = (v, seconds) => {
      if (v.fading) v.step = Math.max(v.step, 1 / Math.round(Math.max(0.005, seconds) * sr));
      else { v.fading = true; v.level = 1; v.step = 1 / Math.round(Math.max(0.005, seconds) * sr); }
    };
    return {
      on({ id, track, spec }) {
        const held = list.filter((v) => !v.fading);
        if (held.length >= KEY_VOICES) fadeOut(held[0], 0.005);
        const line = voices(Midi, sr, buffers, 0, null);
        line.set(spec);
        list.push({ id, track, line, spec, pos: 0, length: spec.length, fading: false, level: 1, step: 0 });
      },
      // A note already worked out, as a recording: it goes the same way as the rest. With `loop`
      // ([from, to], in samples) it goes round between those until it is let go.
      play({ id, track, data, loop }) {
        const held = list.filter((v) => !v.fading), own = scratch();
        if (held.length >= KEY_VOICES) fadeOut(held[0], 0.005);
        let pos = 0;
        const pull = (n) => {
          const out = own(n);
          out.forEach((ch, c) => {
            ch.fill(0);
            if (!loop) return ch.set(data[c].subarray(pos, pos + n));
            for (let i = 0, at = pos; i < n; i++, at++) ch[i] = data[c][at < loop[1] ? at : loop[0] + ((at - loop[0]) % (loop[1] - loop[0]))];
          });
          pos += n;
          return out;
        };
        list.push({ id, track, line: { set() {}, pull }, spec: {}, pos: 0, length: loop ? 3600 * sr : data[0].length, fading: false, level: 1, step: 0 });
      },
      off(id, release) {
        for (const v of list) if (v.id === id && !v.fading) fadeOut(v, Math.max(0.01, release));
      },
      // A knob of `track`'s instrument was turned.
      set(track, sound) {
        for (const v of list) if (v.track === track) v.line.set((v.spec = { ...v.spec, ...sound }));
      },
      get count() { return list.length; },
      render(n) {
        const out = made(n);
        out[0].fill(0);
        out[1].fill(0);
        for (const v of list) {
          const block = v.line.pull(n);
          if (v.fading) {
            for (let i = 0; i < n; i++) {
              const g = Math.max(0, v.level - v.step * i);
              block[0][i] *= g;
              block[1][i] *= g;
            }
            v.level -= v.step * n;
          }
          for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) out[c][i] += block[c][i];
          v.pos += n;
        }
        list = list.filter((v) => v.pos < v.length && !(v.fading && v.level <= 0));
        return out;
      },
    };
  }

  function createPlayer(DSP, sr, Midi = root.Midi) {
    const each = (block, change) => {
      block.forEach((ch) => { for (let i = 0; i < ch.length; i++) ch[i] = change(ch[i]); });
      return block;
    };
    const twice = (block) => block.map((ch) => Float32Array.from(ch));
    // How far of the way to a new setting `n` samples go.
    const share = (n) => 1 - Math.exp(-n / (sr * GLIDE));

    // Numbers that are moved to their new values a block at a time. `set(p, glide)` without `glide`
    // (a new stage, or a curve's own step) takes at once whatever it changes.
    function glider(keys) {
      let now = null, want = null;
      return {
        set(p, glide) {
          const next = { ...p };
          if (now && want) for (const k of keys) if (typeof p[k] === 'number' && typeof now[k] === 'number' && (glide || p[k] === want[k])) next[k] = now[k];
          now = next;
          want = p;
        },
        still: () => keys.every((k) => now[k] === want[k]),
        at(n) {
          for (const k of keys) {
            if (now[k] === want[k]) continue;
            now[k] += (want[k] - now[k]) * share(n);
            if (!(Math.abs(want[k] - now[k]) > 1e-4 * Math.max(1, Math.abs(want[k])))) now[k] = want[k];
          }
          return now;
        },
      };
    }

    // For what can't be moved bit by bit: the old and the new run side by side for a moment and one is
    // faded into the other. `make(previous)` builds a unit; `run(unit, block, ...)` changes a block in place.
    function crossfaded(run, length = 512) {
      let unit = null, old = null, done = 0, pending = null;
      const change = (make, glide) => {
        if (!unit || !glide) unit = make(unit);
        else if (old) pending = make;
        else { old = unit; unit = make(old); done = 0; }
      };
      return {
        set: change,
        process(block, ...rest) {
          if (!old) { run(unit, block, ...rest); return block; }
          const was = twice(block);
          run(old, was, ...rest);
          run(unit, block, ...rest);
          block.forEach((ch, c) => {
            for (let i = 0; i < ch.length; i++) ch[i] = was[c][i] + (ch[i] - was[c][i]) * Math.min(1, (done + i + 1) / length);
          });
          done += block[0].length;
          if (done >= length) {
            old = null;
            const next = pending;
            pending = null;
            if (next) change(next, true);
          }
          return block;
        },
      };
    }

    // A stream from dsp.js, with the settings it doesn't glide itself (`keys`) glided here.
    const streamed = (stream, keys) => {
      const moving = glider(keys), made = scratch();
      return (pull) => ({
        set: (p, glide) => moving.set(p, glide),
        pull(n) { const block = pull(n); return stream.process(moving.at(n), block[0], block[1], made(n)); },
      });
    };

    // A long filter run a piece at a time (partitioned convolution). `delay` is how far into the
    // filter its middle is: that much is read ahead, so the sound itself is not delayed. A new filter
    // of the same delay is faded in over one piece. Both channels go through one transform, as its
    // real and imaginary parts, which a real filter keeps apart.
    const PART = 512;
    function convolver(pull, delay, mirrored = false) {
      const size = 2 * PART, input = queue(), output = queue();
      const last = [new Float32Array(PART), new Float32Array(PART)];
      let heard = [], newest = 0; // the spectra of the pieces lately, round and round
      let filter = null, old = null, skip = delay, first = mirrored;
      const spectra = (kernel) => Array.from({ length: Math.ceil(kernel.length / PART) }, (_, p) => {
        const re = new Float64Array(size), im = new Float64Array(size);
        re.set(kernel.subarray(p * PART, Math.min(kernel.length, (p + 1) * PART)));
        DSP.fft(re, im);
        return { re, im };
      });
      const outRe = new Float64Array(size), outIm = new Float64Array(size);
      const made = scratch(), madeOld = scratch();
      const through = (parts, room) => {
        outRe.fill(0);
        outIm.fill(0);
        for (let p = 0; p < parts.length; p++) {
          const x = heard[(newest + heard.length - p) % heard.length], h = parts[p];
          if (!x) continue;
          const a = x.re, b = x.im, c = h.re, d = h.im;
          for (let k = 0; k < size; k++) {
            outRe[k] += a[k] * c[k] - b[k] * d[k];
            outIm[k] += a[k] * d[k] + b[k] * c[k];
          }
        }
        DSP.fft(outRe, outIm, true);
        const out = room(PART), L = out[0], R = out[1];
        for (let i = 0; i < PART; i++) { L[i] = outRe[PART + i]; R[i] = outIm[PART + i]; }
        return out;
      };
      const step = () => {
        if (first) { // the export mirrors the very start of a song, so there is something to settle on
          first = false;
          const start = pull(delay + 1);
          input.push(start.map((ch) => ch.slice(1).reverse()));
          input.push(start);
          skip += delay;
        }
        while (input.count < PART) input.push(pull(PART));
        const block = input.take(PART);
        newest = (newest + 1) % heard.length;
        const x = heard[newest] || (heard[newest] = { re: new Float64Array(size), im: new Float64Array(size) });
        for (let c = 0; c < 2; c++) {
          const to = c ? x.im : x.re;
          to.set(last[c]);
          to.set(block[c], PART);
          last[c].set(block[c]);
        }
        DSP.fft(x.re, x.im);
        const out = through(filter, made);
        if (old) {
          const was = through(old, madeOld);
          old = null;
          out.forEach((ch, c) => { for (let i = 0; i < PART; i++) ch[i] = was[c][i] + (ch[i] - was[c][i]) * ((i + 1) / PART); });
        }
        const drop = Math.min(skip, PART);
        skip -= drop;
        if (drop < PART) output.push(out, drop);
      };
      return {
        set(kernel, glide) {
          const next = spectra(kernel);
          if (filter && glide) old = old || filter;
          if (next.length > heard.length) {
            heard = Array.from({ length: next.length }, (_, p) => heard[(newest + heard.length - p) % (heard.length || 1)]).reverse();
            newest = heard.length - 1;
          }
          filter = next;
        },
        pull(n) {
          while (output.count < n) step();
          return output.take(n);
        },
      };
    }

    // An effect that works from the hit markers: its input is kept a while either side of where it
    // has got to, and `make(sr, settings)` (DSP.transientRun or shiftRun) works out stretches of it.
    const STRETCH = 512;
    const marked = (make) => (pull, at, loop) => {
      const input = queue(), output = queue();
      let pos = at, back = 0; // where in the song the next stretch starts, and where that is in `input`
      let unit = null, old = null, was = null;
      const step = () => {
        const run = loop ? Math.min(STRETCH, loop[1] - pos) : STRETCH;
        const ahead = old ? Math.max(unit.how.ahead, old.how.ahead) : unit.how.ahead;
        while (input.count < back + run + ahead) input.push(pull(BLOCK));
        const work = (u) => u.how.block(input.data, back, pos, run, u.p.onsets || [], u.p.length, u.state);
        const out = work(unit);
        if (old) { // a moved setting is faded in over the stretch
          const before = work(old);
          old = null;
          out.forEach((ch, c) => { for (let i = 0; i < run; i++) ch[i] = before[c][i] + (ch[i] - before[c][i]) * ((i + 1) / run); });
        }
        output.push(out);
        back += run;
        pos += run;
        if (back > unit.how.past) {
          input.take(back - unit.how.past);
          back = unit.how.past;
        }
        if (loop && pos >= loop[1]) {
          pos = loop[0];
          unit.state = {};
        }
      };
      return {
        set(p, glide) {
          if (was && same(was, p)) return;
          was = copy(p);
          const next = { p, how: make(sr, p), state: {} };
          if (unit && glide) old = old || unit;
          unit = next;
        },
        pull(n) {
          while (output.count < n) step();
          return output.take(n);
        },
      };
    };

    const noisy = (bands) => bands.some((b) => b.mode === 'noise');

    // A stage whose sound comes out `latency` samples late: they are read ahead and thrown away.
    function lateStage(pull, process, latency) {
      const q = queue(), made = scratch();
      let now = null, skip = null;
      return {
        set(p) { now = p; if (skip === null) skip = latency(p); },
        pull(n) {
          while (q.count < n) {
            const block = pull(BLOCK), out = process(now, block[0], block[1], made(BLOCK)), early = Math.min(skip, BLOCK);
            skip -= early;
            q.push(out, early);
          }
          return q.take(n);
        },
      };
    }

    // Where in the song a stage has got to: `run` hands on a block in the pieces the loop cuts it into.
    const clock = (at, loop) => {
      let pos = at || 0;
      return {
        run(n, piece) {
          for (let done = 0; done < n;) {
            const m = loop && pos < loop[1] ? Math.min(n - done, loop[1] - pos) : n - done;
            piece(done, m, pos);
            done += m;
            pos += m;
            if (loop && pos >= loop[1]) pos = loop[0] + ((pos - loop[0]) % (loop[1] - loop[0]));
          }
        },
      };
    };
    const STAGES = {
      // Passes the sound on untouched, keeping the latest of it for the Spectrum and Spectrogram devices.
      spectrum: (input) => {
        const ring = new Float32Array(16384);
        let at = 0, sid = '';
        return {
          set(settings) { sid = settings.sid; },
          pull(n) {
            const block = input(n);
            for (let i = 0; i < n; i++) {
              ring[at] = (block[0][i] + block[1][i]) / 2;
              at = (at + 1) & 16383;
            }
            return block;
          },
          tap() {
            const data = new Float32Array(ring.length);
            data.set(ring.subarray(at));
            data.set(ring.subarray(0, at), ring.length - at);
            return [sid, data];
          },
        };
      },
      // New harmonics of the tones in a range, a frame at a time on the export's grid of frames.
      harmonics(pull, at) {
        const { SIZE, HOP, hann, frame } = DSP.stft;
        const input = queue(), output = queue();
        const sum = [new Float64Array(SIZE), new Float64Array(SIZE)];
        const first = Math.floor(at / HOP) * HOP - (SIZE - HOP); // the frame the output begins in
        let skip = at - first, make = null, was = null;
        input.push([new Float32Array(skip), new Float32Array(skip)]);
        const step = () => {
          while (input.count < SIZE) input.push(pull(BLOCK));
          const out = [0, 1].map((c) => {
            const ch = input.data[c], made = make && make(frame(ch, 0)), ready = new Float32Array(HOP);
            if (made) for (let i = 0; i < SIZE; i++) sum[c][i] += made[i] * hann[i];
            for (let i = 0; i < HOP; i++) ready[i] = ch[i] + sum[c][i] / 1.5; // four frames, squared windows
            sum[c].copyWithin(0, HOP);
            sum[c].fill(0, SIZE - HOP);
            return ready;
          });
          input.take(HOP);
          const drop = Math.min(skip, HOP);
          skip -= drop;
          if (drop < HOP) output.push(out.map((ch) => ch.subarray(drop)));
        };
        return {
          set(p) {
            if (was && same(was, p)) return;
            was = copy(p);
            make = p.levels.some((v) => v > 0) ? DSP.harmonicMaker(sr, p) : null;
          },
          pull(n) {
            while (output.count < n) step();
            return output.take(n);
          },
        };
      },
      // The tone or noise a band adds: only the new sound comes out.
      add: marked((rate, p) => DSP.addedRun(rate, p)),
      transient: marked((rate, p) => DSP.transientRun(rate, p)),
      unmix: marked((rate, p) => (root.Unmix || require('./unmix.js')).run(rate, p)),
      shifter: marked((rate, p) => DSP.shiftRun(rate, p)),

      // One band of a band split: the export's zero-phase filters as one long symmetrical filter.
      bands(pull, at, loop, { hz }) {
        const line = convolver(pull, DSP.bandSpan(sr, hz), at === 0);
        let was = null, waiting = null, since = 0;
        return {
          set(p) {
            const next = [p.hz, p.hz2, p.count, p.band];
            if (was && same(was, next)) return;
            const first = !was;
            was = next;
            if (first) line.set(DSP.bandKernel(sr, { ...p, bands: p.count }), false);
            else waiting = p;
          },
          pull(n) {
            // A dragged crossover is followed every so often: each filter takes a moment to work out.
            if (waiting && since >= 4096) {
              line.set(DSP.bandKernel(sr, { ...waiting, bands: waiting.count }), true);
              waiting = null;
              since = 0;
            }
            since += n;
            return line.pull(n);
          },
        };
      },

      // The equalizer in linear phase: the export's filter, run as it plays.
      linear(pull) {
        const line = convolver(pull, DSP.LINEAR.HALF);
        let was = null, waiting = null, step = null;
        // Working a filter out takes longer than a block of sound lasts, so a moved band's is worked
        // out a part per block. One that is under way is finished before the next is begun, so that
        // a long drag is still heard as it goes.
        return {
          set(p) {
            if (was && same(was, p.bands)) return;
            const first = !was;
            was = copy(p.bands);
            if (first) line.set(DSP.linearPhaseFir(was, sr), false);
            else waiting = was;
          },
          pull(n) {
            if (waiting && !step) { step = DSP.linearPhaseDesign(waiting, sr); waiting = null; }
            if (step) {
              const fir = step();
              if (fir) { line.set(fir, true); step = null; }
            }
            return line.pull(n);
          },
        };
      },

      // Ducked by other tracks. No stage adds delay, so counting what passes says where in the sound it is.
      duck(pull, at, loop) {
        let pos = at, was = null;
        const fade = crossfaded((unit, block) => {
          let p = pos;
          for (let done = 0, n = block[0].length; done < n;) {
            if (loop && p >= loop[1]) p = loop[0];
            const run = loop ? Math.min(n - done, loop[1] - p) : n - done;
            DSP.duckBlock(block.map((ch) => ch.subarray(done, done + run)), p, unit.list, sr, unit.states);
            done += run;
            p += run;
          }
        });
        return {
          set(p, glide) {
            if (was && same(was, p.list)) return;
            was = p.list;
            fade.set((previous) => {
              const states = []; // the band filters, carried from block to block
              if (previous) for (const k in previous.states) states[k] = previous.states[k].slice();
              return { list: p.list, states };
            }, glide);
          },
          pull(n) {
            const block = fade.process(pull(n));
            for (let i = 0; i < n; i++) if (loop && ++pos >= loop[1]) pos = loop[0];
            if (!loop) pos += n;
            return block;
          },
        };
      },

      // The band frequency shifter: a block at a time, looking half a filter ahead and behind.
      fshift(pull, at, loop) {
        const { SIZE, HALF, BLOCK: LENGTH } = DSP.SHIFT;
        const input = queue(), output = queue();
        input.push([new Float32Array(HALF), new Float32Array(HALF)]);
        let now = null, old = null, pos = at;
        const run = (ch, places, { p, kernel }) => {
          const out = new Float32Array(LENGTH);
          if (DSP.shiftOf(p) || DSP.shiftTones(p).length) DSP.shiftStep(ch.subarray(0, SIZE), out, (i) => places[i], kernel, DSP.shiftOf(p), sr);
          else out.set(ch.subarray(HALF, HALF + LENGTH));
          return out;
        };
        const step = () => {
          while (input.count < SIZE) input.push(pull(BLOCK));
          const places = new Float64Array(LENGTH);
          for (let i = 0; i < LENGTH; i++) {
            if (loop && pos >= loop[1]) pos = loop[0];
            places[i] = pos++;
          }
          output.push(input.data.map((ch) => {
            const out = run(ch, places, now);
            // A moved setting is faded in over the block: a jump in the shift would jump its phase.
            if (old) run(ch, places, old).forEach((v, i) => { out[i] = v + (out[i] - v) * ((i + 1) / LENGTH); });
            return out;
          }));
          old = null;
          input.take(LENGTH);
        };
        return {
          set(p, glide) {
            if (now && same(now.p, p)) return;
            if (glide) old = old || now;
            now = { p, kernel: DSP.shiftKernel(sr, p.lowHz, p.highHz, p.tones) };
          },
          pull(n) {
            while (output.count < n) step();
            return output.take(n);
          },
        };
      },

      // (A level as it is, for a panel's volume modulation.)
      panelvol(pull) {
        let g = 1, was = null;
        return {
          set: (p) => { g = p.level; },
          pull(n) {
            const block = pull(n), from = was === null ? g : was;
            for (const ch of block) for (let i = 0; i < n; i++) ch[i] *= from + ((g - from) * (i + 1)) / n;
            was = g;
            return block;
          },
        };
      },
      gain(pull) {
        let g = 1, was = null;
        return {
          set: (p) => { g = 10 ** (p.db / 20); },
          // Glides to a new level across the block, so dragging it makes no clicks.
          pull(n) {
            const block = pull(n), from = was === null ? g : was;
            for (const ch of block) for (let i = 0; i < n; i++) ch[i] *= from + ((g - from) * (i + 1)) / n;
            was = g;
            return block;
          },
        };
      },

      // Equalizer bands with a compressor on them.
      dyneq(pull, at = 0, loop = null) {
        const units = [], bands = []; // bands: each one's moving settings and where they are headed
        const song = clock(at, loop), given = []; // (those moved by modulators are set by where the song is)
        let count = 0, fresh = true;
        return {
          set(p, glide) {
            count = p.bands.length;
            p.bands.forEach((band, i) => {
              let b = bands[i];
              if (!b) { b = bands[i] = { glide: glider(['freq', 'gain', 'q', 'level', 'ratio']) }; units[i] = DSP.dynamicBand(sr); }
              given[i] = DSP.isModulated(band) ? band : null;
              if (given[i]) { fresh = true; b.moving = false; return; }
              b.glide.set(band, glide);
              units[i].set(b.glide.at(0));
              b.moving = true;
            });
          },
          pull(n) {
            const block = pull(n);
            song.run(n, (from, m, pos) => {
              for (let u = 0; u < count; u++) {
                const b = bands[u];
                for (let j = 0; j < m; j++) {
                  const i = from + j, p = pos + j;
                  if (given[u]) { if (p % DSP.EQ_STEP === 0 || (fresh && j === 0)) units[u].set(DSP.bandAt(given[u], p - (p % DSP.EQ_STEP), sr)); }
                  // While it moves, in steps small enough not to be heard as steps.
                  else if (b.moving && i % 8 === 0) { units[u].set(b.glide.at(Math.min(8, n - i))); b.moving = !b.glide.still(); }
                  units[u].at(block[0], block[1], i);
                }
              }
              fresh = false;
            });
            return block;
          },
        };
      },
      // Transient bands without an FFT, as DSP.hitEq does them.
      hiteq(pull, at = 0, loop = null) {
        const units = [], glides = [], part = new Float64Array(2);
        const song = clock(at, loop);
        let bands = [], moving = [], fresh = true;
        return {
          set(p, glide) {
            bands = p.bands;
            bands.forEach((band, i) => {
              if (!units[i]) { units[i] = DSP.hitBand(sr); glides[i] = glider(['freq', 'gain', 'q', 'threshold', 'release']); }
              if (DSP.isModulated(band)) return;
              glides[i].set(band, glide);
              units[i].set(glides[i].at(0));
            });
            moving = bands.flatMap((b, u) => (DSP.isModulated(b) ? [u] : []));
            fresh = true;
          },
          pull(n) {
            const block = pull(n);
            song.run(n, (from, m, pos) => {
              for (let j = 0; j < m; j++) {
                const i = from + j, p = pos + j;
                if (moving.length && (p % DSP.EQ_STEP === 0 || fresh)) {
                  for (const u of moving) units[u].set(DSP.bandAt(bands[u], p - (p % DSP.EQ_STEP), sr));
                  fresh = false;
                }
                if (i % 8 === 0) for (let u = 0; u < bands.length; u++) if (!moving.includes(u) && !glides[u].still()) units[u].set(glides[u].at(Math.min(8, n - i)));
                DSP.hitSample(units, bands, block[0], block[1], i, part);
              }
            });
            return block;
          },
        };
      },
      // Filters in a row (the equalizer, and the filter effect).
      sections(pull, at = 0, loop = null) {
        // (With a band that moves, the export's own filters are run, by where the song is.)
        const runner = DSP.eqRunner(sr), song = clock(at, loop);
        let moves = false, had = null;
        // The filters move towards new settings over about 15 ms, a block at a time, so dragging a
        // band doesn't click.
        const UNITY = [1, 0, 0, 0, 0];
        let target = [], current = null;
        const state = [[], []], next = new Float64Array(5);
        return {
          set(p) {
            moves = p.bands.some(DSP.isModulated);
            if (moves) {
              if (!had || !same(had, p.bands)) runner.set((had = copy(p.bands)));
              return;
            }
            target = p.bands.flatMap((b) => DSP.eqSections(b, sr));
            if (current === null) current = target.map((c) => Float64Array.from(c));
          },
          pull(n) {
            const block = pull(n), rate = 1 - Math.exp(-n / (sr * 0.015));
            if (moves) {
              song.run(n, (from, m, pos) => runner.process(block, from, m, pos));
              return block;
            }
            song.run(n, () => {});
            if (current === null) return block;
            const count = Math.max(current.length, target.length);
            for (let s = 0; s < count; s++) {
              const to = target[s] || UNITY, from = current[s] || (current[s] = Float64Array.from(UNITY));
              let still = true;
              for (let k = 0; k < 5; k++) {
                next[k] = Math.abs(to[k] - from[k]) < 1e-9 ? to[k] : from[k] + (to[k] - from[k]) * rate;
                if (next[k] !== from[k]) still = false;
              }
              for (let c = 0; c < 2; c++) {
                const ch = block[c], z = state[c][s] || (state[c][s] = new Float64Array(2));
                let z1 = z[0], z2 = z[1];
                for (let i = 0; i < ch.length; i++) {
                  const t = still ? 0 : (i + 1) / ch.length;
                  const b0 = from[0] + (next[0] - from[0]) * t, b1 = from[1] + (next[1] - from[1]) * t, b2 = from[2] + (next[2] - from[2]) * t;
                  const a1 = from[3] + (next[3] - from[3]) * t, a2 = from[4] + (next[4] - from[4]) * t;
                  const x = ch[i], y = b0 * x + z1;
                  z1 = b1 * x - a1 * y + z2;
                  z2 = b2 * x - a2 * y;
                  ch[i] = y;
                }
                z[0] = z1;
                z[1] = z2;
              }
              for (let k = 0; k < 5; k++) from[k] = next[k];
            }
            // Sections that have faded to nothing are dropped.
            while (current.length > target.length && current[current.length - 1].every((v, k) => Math.abs(v - UNITY[k]) < 1e-6)) current.pop();
            return block;
          },
        };
      },

      // The waveform limiter: each half-wave that would pass the ceiling is scaled to touch it.
      limit(pull) {
        let drive = null, ceiling = null, wantDrive = 1, wantCeiling = 1;
        const q = queue();
        const done = [0, 0]; // samples of each channel that are finished
        const towards = (now, want) => (Math.abs(want - now) < 1e-5 ? want : now + (want - now) * share(BLOCK));
        return {
          set(p, glide) {
            wantDrive = 10 ** (p.driveDb / 20);
            wantCeiling = 10 ** (p.ceilingDb / 20);
            if (!glide || drive === null) { drive = wantDrive; ceiling = wantCeiling; }
          },
          pull(n) {
            while (done[0] < n || done[1] < n) {
              const block = pull(BLOCK), from = drive;
              drive = towards(drive, wantDrive);
              ceiling = towards(ceiling, wantCeiling);
              for (const ch of block) for (let i = 0; i < ch.length; i++) ch[i] *= from + ((drive - from) * (i + 1)) / ch.length;
              q.push(block);
              for (let c = 0; c < 2; c++) {
                const x = q.data[c];
                for (;;) {
                  const start = done[c];
                  if (start >= q.count) break;
                  const above = x[start] >= 0;
                  let end = start, peak = 0;
                  for (; end < q.count && x[end] >= 0 === above; end++) peak = Math.max(peak, Math.abs(x[end]));
                  if (end === q.count && end - start < LONGEST_BUMP) break; // the half-wave isn't over yet
                  if (peak > ceiling) for (let i = start; i < end; i++) x[i] *= ceiling / peak;
                  done[c] = end;
                }
              }
            }
            done[0] -= n;
            done[1] -= n;
            return q.take(n);
          },
        };
      },

      // The maximiser is the same code as in the export; its delay is taken up at the start.
      max(pull) {
        let was = '', skip = null, spare = null;
        const q = queue();
        const fade = crossfaded((made, block) => {
          for (let i = 0; i < block[0].length; i++) {
            const v = made.step(block[0][i], block[1][i]);
            block[0][i] = v[0];
            block[1][i] = v[1];
          }
        }, 1024);
        return {
          set(p, glide) {
            const now = `${p.driveDb} ${p.ceilingDb}`;
            if (now === was) return;
            was = now;
            fade.set(() => {
              const next = DSP.maximiser(sr, p);
              if (skip === null) skip = next.latency;
              else for (let i = 0; i < next.latency; i++) next.push(spare[0][i], spare[1][i]); // carry on without a gap
              if (!spare) spare = [new Float32Array(next.latency), new Float32Array(next.latency)];
              return next;
            }, glide);
          },
          pull(n) {
            while (q.count < n) {
              const block = pull(BLOCK);
              // What has just gone in, kept to fill a new maximiser with (before the block is changed).
              for (let c = 0; c < 2; c++) {
                const s = spare[c], ch = block[c], from = Math.max(0, BLOCK - s.length), to = Math.max(0, s.length - BLOCK);
                s.copyWithin(0, BLOCK);
                for (let i = from; i < BLOCK; i++) s[to + i - from] = ch[i];
              }
              const out = fade.process(block);
              const early = Math.min(skip, BLOCK);
              skip -= early;
              q.push(out, early);
            }
            return q.take(n);
          },
        };
      },

      // Echo and room: the same code as the export, worked through a block at a time.
      glitch(pull) {
        const stream = (root.Shatter || require('./shatter.js')).stream(sr), made = scratch();
        let now = null;
        return {
          set(p) { now = p; },
          pull(n) { const block = pull(n); return stream.process(now, block[0], block[1], made(n)); },
        };
      },
      // The transient designer's spectral mode: late by its look-ahead, which is read ahead instead.
      hitspec(pull, at, loop) {
        const round = (s) => (loop && s >= loop[1] ? loop[0] + ((s - loop[0]) % (loop[1] - loop[0])) : s);
        const Blocks = root.BlockFx || require('./blockfx.js'), stream = Blocks.hitStream(sr, at, round);
        return lateStage(pull, (p, l, r, made) => stream.process(p, l, r, made), (p) => Blocks.hitLatency(p, sr));
      },
      // Late by one block: that much is dropped at the start, so it is read ahead instead.
      blockfx(pull, at, loop) {
        const Blocks = root.BlockFx || require('./blockfx.js'), stream = Blocks.stream(sr, at), q = queue(), made = scratch();
        let now = null, skip = null, here = at;
        return {
          set(p) { now = p; if (skip === null) skip = Blocks.latency(p); },
          pull(n) {
            while (q.count < n) {
              const block = pull(BLOCK), out = stream.process(now, block[0], block[1], made(BLOCK), here);
              here += BLOCK;
              if (loop && here >= loop[1]) here = loop[0] + ((here - loop[0]) % (loop[1] - loop[0]));
              const early = Math.min(skip, BLOCK);
              skip -= early;
              q.push(out, early);
            }
            return q.take(n);
          },
        };
      },
      // Both are late by their look-ahead and filters: that much is dropped at the start.
      vise(pull, at) {
        const Vise = root.Vise || require('./vise.js'), stream = Vise.stream(sr, at);
        return lateStage(pull, (p, l, r, made) => stream.process(p, l, r, made), (p) => Vise.latency(p, sr));
      },
      ridgeline(pull) {
        const Ridge = root.Ridgeline || require('./ridgeline.js'), stream = Ridge.stream(sr);
        return lateStage(pull, (p, l, r, made) => { stream.process(p, l, r, made); return made; }, (p) => Ridge.latency(p, sr));
      },
      flanger: (pull) => streamed(DSP.flangerStream(sr), ['hiPassHz'])(pull),
      resonator: (pull) => streamed(DSP.resonatorStream(sr), [])(pull),
      body: (pull) => streamed(DSP.bodyStream(sr), [])(pull),
      formant: (pull) => streamed(DSP.formantStream(sr), [])(pull),
      sublevel: (pull) => streamed(DSP.subLevelStream(sr), ['freqHz'])(pull),
      patch: (pull) => streamed(root.Modular.stream(sr), ['mix'])(pull),
      multifilter(pull) {
        // (A curve or modulator on the filter's kind puts a number in "type": that wins.)
        const stream = root.Modular.filterStream(sr);
        return streamed({ process: (p, l, r, out) => stream.process(typeof p.type === 'number' ? p : { ...p, type: p.filterType }, l, r, out) }, ['mix'])(pull);
      },
      compressor: (pull) => streamed(DSP.compressorStream(sr), ['thresholdDb', 'ratio', 'kneeDb', 'makeupDb', 'mix'])(pull),
      clipper(pull) {
        let was = null;
        // DSP.clipper's sums, in place.
        const fade = crossfaded(({ thresholdDb = -6, softness = 0, makeup = 0, outDb = 0 }, block) => {
          const ceiling = 10 ** (thresholdDb / 20), gain = (makeup ? 1 / ceiling : 1) * 10 ** (outDb / 20);
          for (let c = 0; c < 2; c++) for (let i = 0, ch = block[c]; i < ch.length; i++) ch[i] = DSP.clipOne(ch[i], ceiling, softness) * gain;
        });
        return {
          set(next, glide) {
            if (was && same(was, next)) return;
            was = next;
            fade.set(() => next, glide);
          },
          pull: (n) => fade.process(pull(n)),
        };
      },
      multiband: (pull) => streamed(DSP.multibandStream(sr), ['lowHz', 'highHz', 'lowThr', 'lowGain', 'midThr', 'midGain', 'highThr', 'highGain', 'mix'])(pull),
      trash: (pull) => streamed(DSP.trashStream(sr), ['style', 'tilt', 'cutoff', 'scream'])(pull),
      delayfx: (pull) => streamed(DSP.delayStream(sr), ['toneHz'])(pull),
      reverb: (pull) => streamed(DSP.reverbStream(sr), [])(pull),

      widen(pull) {
        let p = null, filters = [], cutAt = null, allpass = null, oldAllpass = null, faded = 0, amount = 0;
        const q = queue(), made = scratch(), middles = scratch();
        // The middle of what is queued, to find its half-waves by.
        let mids = new Float64Array(16384), held = 0, done = 0;
        const keep = (mid) => {
          if (held === mids.length) { const bigger = new Float64Array(2 * held); bigger.set(mids); mids = bigger; }
          mids[held++] = mid;
        };
        const zs = [];
        const moving = glider(['amount', 'keepBelowHz']);
        const past = new Float32Array(Math.ceil(0.25 * sr)); // the middle lately, to fill a new spread with
        let pastAt = 0;
        const spread = (ms) => [1, 1.37, 1.91, 2.53].map((scale) => {
          const d = Math.max(1, Math.round((ms / 1000) * sr * scale));
          return { x: new Float32Array(d), y: new Float32Array(d), i: 0 };
        });
        const smear = (lines, mid) => {
          for (const a of lines) {
            for (let i = 0; i < mid.length; i++) {
              const x = mid[i], y = -0.5 * x + a.x[a.i] + 0.5 * a.y[a.i];
              a.x[a.i] = x;
              a.y[a.i] = y;
              mid[i] = a.y[a.i];
              a.i = (a.i + 1) % a.x.length;
            }
          }
          return mid;
        };
        return {
          set(next, glide) {
            if (!p || next.spreadMs !== p.spreadMs) {
              if (p && glide) { oldAllpass = allpass; faded = 0; }
              allpass = spread(next.spreadMs);
              // Started empty, its echoes of what is already playing would arrive one by one, as clicks.
              if (p) smear(allpass, Float32Array.from(past, (_, i) => past[(pastAt + i) % past.length]));
            }
            const first = !p;
            p = next;
            moving.set(next, glide);
            if (first || !glide) amount = next.amount;
          },
          pull(n) {
            while (done < n) {
              const [L, R] = pull(BLOCK), now = moving.at(L.length), from = amount;
              amount = now.amount;
              for (let i = 0; i < L.length; i++) { past[pastAt] = (L[i] + R[i]) / 2; pastAt = (pastAt + 1) % past.length; }
              if (!amount && !from) { q.push([L, R]); done = q.count; for (let i = 0; i < L.length; i++) keep(0); continue; }
              const [middle, copy] = middles(L.length);
              for (let i = 0; i < L.length; i++) middle[i] = copy[i] = (L[i] + R[i]) / 2;
              smear(allpass, copy);
              if (oldAllpass) {
                const old = smear(oldAllpass, middle);
                for (let i = 0; i < copy.length; i++) copy[i] = old[i] + (copy[i] - old[i]) * Math.min(1, (faded + i + 1) / FADE);
                if ((faded += copy.length) >= FADE) oldAllpass = null;
              }
              if (now.keepBelowHz !== cutAt) {
                cutAt = now.keepBelowHz;
                filters = DSP.eqSections({ type: 'lowcut', freq: cutAt, slope: 24, q: 0.71 }, sr);
              }
              filters.forEach(([b0, b1, b2, a1, a2], s) => {
                const z = zs[s] || (zs[s] = [0, 0]);
                for (let i = 0; i < copy.length; i++) {
                  const x = copy[i], y = b0 * x + z[0];
                  z[0] = b1 * x - a1 * y + z[1];
                  z[1] = b2 * x - a2 * y;
                  copy[i] = y;
                }
              });
              const out = made(L.length), outL = out[0], outR = out[1];
              for (let i = 0; i < L.length; i++) {
                const mid = (L[i] + R[i]) / 2, side = (L[i] - R[i]) / 2, much = from + ((amount - from) * (i + 1)) / L.length;
                keep(mid);
                outL[i] = mid + side + much * copy[i];
                outR[i] = mid - side - much * copy[i];
              }
              q.push(out);
              if (p.ceilingDb === undefined) { done = q.count; continue; }
              // Peaks come down by one gain for both sides, a half-wave of the middle at a time.
              const ceiling = 10 ** (p.ceilingDb / 20), [l, r] = q.data;
              for (;;) {
                if (done >= q.count) break;
                const above = mids[done] >= 0;
                let end = done, peak = 0;
                for (; end < q.count && mids[end] >= 0 === above; end++) peak = Math.max(peak, Math.abs(l[end]), Math.abs(r[end]));
                if (end === q.count && end - done < LONGEST_BUMP) break;
                if (peak > ceiling) for (let i = done; i < end; i++) { l[i] *= ceiling / peak; r[i] *= ceiling / peak; }
                done = end;
              }
            }
            done -= n;
            mids.copyWithin(0, n, held);
            held -= n;
            return q.take(n);
          },
        };
      },

      // The frequency limiter, as DSP.spectralLimit does it.
      spectral(pull) {
        const { SIZE, HOP, holdBack, ceilingCurve } = DSP.stft;
        let p = {}, ceiling = null, decay = 0, held = new Float64Array(SIZE / 2 + 1);
        return {
          set(next) {
            p = { smoothing: 0.5, ...next };
            ceiling = ceilingCurve(sr, p);
            decay = Math.exp(-HOP / (sr * (0.01 + 0.19 * p.smoothing)));
          },
          pull: framed(pull, (level) => {
            const now = holdBack(level, ceiling, p);
            held = held.map((h, k) => Math.max(now[k], h * decay));
            return held.map((h) => 10 ** (((p.driveDb || 0) - h) / 20));
          }),
        };
      },

      // The equalizer's spectral bands, as DSP.applyEq does them.
      // Harmonics from the tones in a band's range, as DSP.distortTones makes them.
      distort(pull) {
        const dry = queue(), remembered = {};
        const tones = framed((n) => { const block = pull(n); dry.push(block); return block; }, (level) => gains(level));
        const fade = crossfaded((channels, out, made) => made.forEach((ch, c) => channels[c](ch, out[c])));
        let gains = null, was = null;
        return {
          set(p, glide) {
            if (was && same(was, p.band)) return;
            was = copy(p.band);
            gains = DSP.toneGains(sr, p.band, remembered);
            fade.set(() => { const channel = DSP.distorter(sr, p.band); return [channel(), channel()]; }, glide);
          },
          pull(n) {
            const made = tones(n);
            return fade.process(dry.take(n), made);
          },
        };
      },
      spectralEq(pull, at, loop, { bands }) {
        const moving = []; // how far each band has moved each frequency; kept when a band is changed
        const kept = {}; // and what has been learned of the noise
        let gainsFor = null, was = null, made = 0;
        return {
          set(p) {
            if (was && same(was, p.bands)) return;
            was = copy(p.bands);
            while (moving.length < p.bands.length) moving.push(new Float64Array(DSP.stft.SIZE / 2 + 1));
            // (`first`: which of the song's frames comes next, for bands that move.)
            gainsFor = DSP.spectralEq(null, sr, p.bands, { live: true, moving, kept, loop, first: Math.floor((at || 0) / DSP.stft.HOP) + made });
          },
          pull: framed(pull, (level, looked) => (made++, gainsFor(level, looked)), at,
            noisy(bands) ? { measure: (level, silent) => gainsFor.measure(level, silent), look: (frames) => gainsFor.look(frames) } : null),
        };
      },
    };

    // Gain at each frequency, a frame at a time: what DSP's spectral effects do to a whole recording.
    // The frames lie where the export's do, from song position `at`. With `ahead`, each is measured
    // some way before it is made (see DSP.spectralEq).
    function framed(pull, gainsFor, at = 0, ahead = null) {
        const { SIZE, HOP, hann, frame, levels } = DSP.stft;
        // `input` begins where the next frame does: the first one starts before the sound, in silence.
        const input = queue(), output = queue();
        const sum = [new Float32Array(SIZE), new Float32Array(SIZE)], weight = new Float32Array(SIZE);
        let lead = SIZE - HOP + (at % HOP); // of the output, what lies before the sound starts
        input.push([new Float32Array(lead), new Float32Array(lead)]);
        const measured = []; // this frame and those after it, when looking ahead
        const used = []; // spectra of frames already made, to be written over
        // Written over at every frame.
        const spectra = [0, 1].map(() => ({ re: new Float64Array(SIZE), im: new Float64Array(SIZE) }));
        const level = new Float64Array(SIZE / 2 + 1), ready = scratch();
        let next = at - lead; // where in the song the next frame to be made begins
        const look = () => {
          const want = DSP.NOISE_AHEAD + 1;
          while (measured.length < want) {
            const from = measured.length * HOP, begins = next + from;
            if (measured.length && graph && begins >= graph.length) break; // the recording is over
            while (input.count < from + SIZE) input.push(pull(BLOCK));
            const again = used.pop();
            const spectra = input.data.map((ch, c) => frame(ch, from, again && again[c]));
            const silent = input.data.every((ch) => {
              for (let i = from; i < from + HOP; i++) if (Math.abs(ch[i]) >= 1e-5) return false;
              return true;
            });
            // (The spectra are kept for when the frame is made: it is the same sound then.)
            measured.push(Object.assign(ahead.measure(levels(spectra), silent), { spectra }));
          }
          return ahead.look(measured);
        };
        const step = () => {
          while (input.count < SIZE) input.push(pull(BLOCK));
          const looked = ahead ? look() : undefined;
          const known = ahead && measured[0];
          if (!known) for (let c = 0; c < 2; c++) frame(input.data[c], 0, spectra[c]);
          const own = known ? known.spectra : spectra;
          const gains = gainsFor(known ? known.level : levels(spectra, level), looked);
          if (ahead) used.push(measured.shift().spectra); // (written over only when next measured)
          next += HOP;
          for (let c = 0; c < 2; c++) {
            const { re, im } = own[c];
            for (let k = 0; k <= SIZE / 2; k++) {
              re[k] *= gains[k]; im[k] *= gains[k];
              if (k > 0 && k < SIZE / 2) { re[SIZE - k] = re[k]; im[SIZE - k] = -im[k]; }
            }
            DSP.fft(re, im, true);
            for (let i = 0; i < SIZE; i++) sum[c][i] += re[i] * hann[i];
          }
          for (let i = 0; i < SIZE; i++) weight[i] += hann[i] * hann[i];
          // The first HOP samples have had every frame that will touch them.
          const made = ready(HOP);
          for (let c = 0; c < 2; c++) {
            const ch = sum[c];
            for (let i = 0; i < HOP; i++) made[c][i] = ch[i] / (weight[i] || 1);
            ch.copyWithin(0, HOP);
            ch.fill(0, SIZE - HOP);
          }
          weight.copyWithin(0, HOP);
          weight.fill(0, SIZE - HOP);
          input.take(HOP);
          const skip = Math.min(lead, HOP);
          lead -= skip;
          if (skip < HOP) output.push(made, skip);
        };
        return (n) => {
          while (output.count < n) step();
          return output.take(n);
        };
    }

    // A plugin, played by the VST helper (see vstlive.js).
    STAGES.vst = (pull, at, loop, { sid, latency }) => root.VSTLive.stage(pull, { slot: sid.split('.')[0], latency }); // sid: "device.vst#1"

    // An instrument track: its notes, played as they come.
    STAGES.inst = (pull, at, loop) => {
      const line = voices(Midi, sr, tracks, at, loop);
      return { set: (p) => line.set(p.spec), pull: line.pull };
    };

    // Notes being played from the keyboard, a set for each track, as the source of its chain.
    const boards = new Map();
    const board = (id) => boards.get(id) || boards.set(id, keyboard(Midi, sr, tracks)).get(id);
    STAGES.keys = (pull, at, loop, { id }) => ({ set() {}, pull: (n) => board(id).render(n) });

    // A track's chain, or the recording of it while nothing on the track has changed.
    STAGES.deck = (pull, at, loop) => {
      const unit = Tape.deck({ Live: { createPlayer }, DSP, Midi, sr, at, loop, store, buffers: tracks,
        tell: { capture: (piece) => tell.capture(piece), mode: (id, on) => tell.mode(id, on) } });
      return { set: (p) => unit.set(p.stem), pull: unit.render, flush: unit.flush };
    };

    // The wait on the way round a feedback loop.
    STAGES.echo = (pull, at, loop, { ms }) => {
      const line = queue(), by = Math.round((ms / 1000) * sr);
      if (by) line.push([new Float32Array(by), new Float32Array(by)]);
      return { set() {}, pull: (n) => { line.push(pull(n)); return line.take(n); } };
    };

    // What a stage reads beyond the sample it is making (`ahead`), and what it must be given of the
    // sound before its first one (`past`). The player starts such a stage that much early and throws
    // away what it makes of it, and keeps enough of each node's output for one that joins late.
    // The effects from the fx_*.js files: worked as they go, their lateness dropped at the start.
    const More = root.MoreFx || (typeof require !== 'undefined' ? require('./morefx.js') : null);
    for (const [type, def] of Object.entries(More ? More.defs : {})) {
      STAGES[type] = (pull) => {
        const stream = def.stream(sr, DSP);
        return lateStage(pull, (p, l, r, made) => {
          const out = stream.process(p, l, r);
          made[0].set(out[0].subarray(0, l.length));
          made[1].set((out[1] || out[0]).subarray(0, l.length));
          return made;
        }, (p) => (def.latency ? def.latency(p, sr) : 0));
      };
    }

    const NONE = { past: 0, ahead: 0 };
    const REACH = {
      fshift: () => ({ past: DSP.SHIFT.HALF, ahead: DSP.SHIFT.HALF + DSP.SHIFT.BLOCK }),
      limit: () => ({ past: 0, ahead: LONGEST_BUMP }),
      widen: () => ({ past: 0, ahead: LONGEST_BUMP }),
      max: (p) => ({ past: 0, ahead: DSP.maximiser(sr, p).latency }),
      blockfx: (p) => (root.BlockFx || require('./blockfx.js')).reach(p, sr),
      vise: (p) => (root.Vise || require('./vise.js')).reach(p, sr),
      hitspec: (p) => (root.BlockFx || require('./blockfx.js')).hitReach(p, sr),
      ridgeline: (p) => ({ past: Math.round(2 * sr), ahead: (root.Ridgeline || require('./ridgeline.js')).latency(p, sr) }),
      spectral: () => ({ past: 0, ahead: DSP.stft.SIZE }),
      spectralEq: ({ bands }) => (noisy(bands)
        ? { past: DSP.stft.SIZE + 32 * DSP.stft.HOP, ahead: DSP.stft.SIZE + DSP.NOISE_AHEAD * DSP.stft.HOP }
        : { past: 0, ahead: DSP.stft.SIZE }),
      distort: () => ({ past: 0, ahead: DSP.stft.SIZE }),
      transient: (p) => DSP.transientRun(sr, p),
      unmix: (p) => (root.Unmix || require('./unmix.js')).run(sr, p),
      harmonics: () => ({ past: DSP.stft.SIZE, ahead: DSP.stft.SIZE }),
      add: ({ band }) => (band.follow === 'hits'
        ? { past: Math.ceil(((band.tail || 120) / 1000) * sr), ahead: Math.ceil(0.03 * sr) }
        : { past: 1 << 14, ahead: 0 }),
      shifter: (p) => DSP.shiftRun(sr, p),
      vst: (p) => ({ past: 0, ahead: p.latency + root.VSTLive.margin }),
      ...Object.fromEntries(Object.entries(More ? More.defs : {}).map(([type, def]) => [type, (p) => ({ past: Math.round((def.tail ? def.tail(p) : 0) * sr), ahead: def.latency ? def.latency(p, sr) : 0 })])),
      linear: () => ({ past: DSP.LINEAR.HALF, ahead: DSP.LINEAR.HALF + PART }),
      bands: ({ hz }) => ({ past: DSP.bandSpan(sr, hz) + 1, ahead: DSP.bandSpan(sr, hz) + PART }),
    };
    const reachOf = (spec) => (REACH[spec.type] ? REACH[spec.type](spec.settings) : NONE);

    // ------------------------------------------------------------------ the graph
    // The graph is laid out as nodes joined by wires: 'source' (a recording), 'sum' (wires added
    // together) and one for every stage. Each node keeps what it has made in a ring, so several can
    // read it, and a wire can be moved to it later, each at its own place. Sample `k` is the same
    // moment of the song everywhere; a stage that looks ahead has just read further.

    function flatten(g) {
      const specs = [], names = new Map();
      const add = (name, type, inputs, more) => {
        const nth = names.get(name) || 0;
        names.set(name, nth + 1);
        const key = nth ? `${name}'${nth}` : name;
        specs.push({ key, type, inputs, ...more });
        return key;
      };
      // The wires a chain ends with, starting from the wires `from`.
      const chain = (prefix, from, list) => {
        let end = from;
        const nth = {};
        for (const fx of list) {
          if (fx.type === 'map') { end = map(prefix, end, fx); continue; }
          nth[fx.type] = (nth[fx.type] || 0) + 1;
          // (A crossover moved far enough to need a filter of another length is another stage.)
          const size = fx.type === 'echo' ? `:${fx.ms}` : fx.type === 'bands' ? `:${DSP.bandSpan(sr, fx.hz)}`
            : fx.type === 'blockfx' ? `:${fx.block}` // (another block size is another stage)
            // (So is another delay: the look-ahead or the oversampling changed.)
            : fx.type === 'hitspec' ? `:${(root.BlockFx || require('./blockfx.js')).hitLatency(fx, sr)}:${fx.specBlock}`
            : fx.type === 'vise' ? `:${(root.Vise || require('./vise.js')).latency(fx, sr)}`
            : fx.type === 'ridgeline' ? `:${(root.Ridgeline || require('./ridgeline.js')).latency(fx, sr)}`
            : More?.defs[fx.type]?.latency ? `:${More.defs[fx.type].latency(fx, sr)}`
            : fx.type === 'spectralEq' && noisy(fx.bands) ? ':noise' : fx.type === 'vst' ? `:${fx.plugin}:${fx.latency}` : '';
          const name = `${prefix}/${fx.sid || `${fx.type}#${nth[fx.type]}`}${size}`;
          end = [{ key: add(name, fx.type, end, { settings: fx }), gain: 1 }];
        }
        return end;
      };
      // Stages wired into paths (see Engine.FX.map): split where one feeds several, added where paths meet.
      const map = (prefix, from, { nodes, out }) => {
        const ends = [];
        const meet = (wires) => {
          const sum = new Map();
          for (const [i, gain] of wires) for (const w of i < 0 ? from : ends[i]) sum.set(w.key, (sum.get(w.key) || 0) + w.gain * gain);
          return [...sum].map(([key, gain]) => ({ key, gain }));
        };
        // The same names as in a plain line, so wiring a chain up as a map keeps its stages.
        nodes.forEach((node, i) => { ends[i] = chain(prefix, meet(node.from), node.stages); });
        return meet(out);
      };
      const one = (key) => [{ key, gain: 1 }];
      // A stem others send to (a group or bus, see route.js) takes their ends in with its own sound,
      // so they are made first. Each stem's meter rides on one of the wires its sound leaves by.
      const made = new Map();
      const meterOn = (s) => (s.dry === false ? s.sends?.[0] : undefined);
      const build = (s) => {
        if (made.has(s)) return made.get(s);
        made.set(s, null);
        const name = s.id === undefined ? 'mix' : `t${s.id}`;
        // A stem played by a worker arrives already made, in a ring (see pool.js).
        const source = s.tape
          ? add(`deck ${name}`, 'deck', [], { settings: { stem: s } })
          : s.ring !== undefined
          ? add(`ring ${name} ${s.ring}`, 'ring', [], { ring: s.ring })
          : s.keys
          ? add(`keys ${name}`, 'keys', [], { settings: { id: s.id } })
          : s.inst
          ? add(`inst ${name} ${s.inst.spec.instrument}`, 'inst', [], { settings: s.inst })
          : add(`source ${name} ${s.key}`, 'source', [], { track: s.key });
        const from = s.silent ? [] : one(source);
        for (const other of g.stems) {
          for (const send of other.sends || []) {
            if (send.to !== s.id) continue;
            const key = build(other);
            if (key) from.push({ key, gain: other.gain * send.gain, meter: send === meterOn(other) ? other.id : undefined });
          }
        }
        const key = add(`${name} end`, 'sum', s.tape ? one(source) : chain(name, from, s.fx));
        made.set(s, key);
        return key;
      };
      const mixed = g.stems.map((s) => ({ key: build(s), gain: s.gain, meter: s.id, dry: s.dry })).filter((w) => w.dry !== false)
        .map(({ dry, ...w }) => w);
      const summed = add('sum', 'sum', mixed);
      add('out', 'sum', chain('master', one(summed), g.master));
      const original = add(`source original ${g.original}`, 'source', [], { track: g.original });
      add('original', 'sum', one(original));
      return specs;
    }

    const tracks = new Map(); // key -> the channels, as sent
    const store = Tape.newStore(); // the recordings of tracks that are replayed
    let tell = { capture() {}, mode() {} };
    const feeds = new Map(); // ring number -> a reader of it, given where to start
    let graph = null, loop = null, position = 0, origin = 0;
    let nodes = new Map(), out = null, original = null, dirty = false;
    let levels = null; // the mix controls as they were last heard
    let spare = new Float64Array(3);
    let peaks = { stems: {}, out: [0, 0] }; // the loudest of each since last asked, for the meters
    let later = []; // [sample, track, left, right]: levels read ahead of what is being heard
    let keep = HISTORY, ahead = 0; // samples each node keeps; the longest look-ahead in the graph
    // Where asked (the keys), each effect's own peak is kept too, for its meter: named by the
    // effect's id, or `inst:` and the track's for what comes out of its instrument.
    let watching = false;
    const watchedAs = (name) => {
      const inst = /^keys t(.+)$/.exec(name), stage = /\/([^/.]+)\.[^/]*$/.exec(name);
      return inst ? `inst:${inst[1]}` : stage ? stage[1] : undefined;
    };
    const loudest = (held, block) => {
      for (let c = 0; c < 2; c++) {
        const ch = block[c];
        let most = held[c];
        for (let i = 0; i < ch.length; i++) most = Math.max(most, Math.abs(ch[i]));
        held[c] = most;
      }
    };

    // Where in the song sample `k` of the graph is.
    const song = (k) => {
      const at = origin + k;
      return loop && at >= loop[1] ? loop[0] + ((at - loop[0]) % (loop[1] - loop[0])) : at;
    };

    // The next `n` samples coming in to a node.
    function mix(node, n) {
      const only = node.wires[0];
      if (node.wires.length === 1 && only.gain === 1 && only.fade === 1 && only.to && only.meter === undefined && (only.was === undefined || only.was === 1)) {
        const block = read(only.from, node.consumed, n, node);
        node.consumed += n;
        only.was = 1;
        return block;
      }
      let total = null; // what the wires add up to
      let gone = false;
      for (const w of node.wires) {
        const block = read(w.from, node.consumed, n, node), from = w.was === undefined ? w.gain : w.was, fade = w.fade;
        for (let c = 0; c < 2; c++) {
          for (let i = 0, ch = block[c]; i < n; i++) {
            const f = w.to ? Math.min(1, fade + (i + 1) / FADE) : Math.max(0, fade - (i + 1) / FADE);
            ch[i] *= (from + ((w.gain - from) * (i + 1)) / n) * f;
          }
        }
        w.fade = w.to ? Math.min(1, fade + n / FADE) : Math.max(0, fade - n / FADE);
        w.was = w.gain;
        if (!w.to && !w.fade) gone = true;
        if (w.meter !== undefined) {
          // A master stage that looks ahead reads the tracks early: their meters wait for the sound.
          if (node.consumed <= out.consumed) loudest(peaks.stems[w.meter] || (peaks.stems[w.meter] = [0, 0]), block);
          else {
            const held = [0, 0];
            loudest(held, block);
            later.push([node.consumed + n, w.meter, held[0], held[1]]);
          }
        }
        if (!total) {
          total = node.total(n);
          total[0].set(block[0]);
          total[1].set(block[1]);
        } else for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) total[c][i] += block[c][i];
      }
      node.consumed += n;
      if (gone) { node.wires = node.wires.filter((w) => w.to || w.fade); dirty = true; }
      if (total) return total;
      total = node.total(n);
      total[0].fill(0);
      total[1].fill(0);
      return total;
    }

    function produce(node, n) {
      const block = node.reader ? node.reader(n) : node.stage ? node.stage.pull(n) : mix(node, n);
      if (watching && node.of !== undefined) loudest(node.peak || (node.peak = [0, 0]), block);
      let size = node.ring[0].length;
      let low = node.produced;
      for (const reader of node.readers) low = Math.min(low, reader.consumed);
      if (node.produced + n - low + keep > size) { // someone is far behind: keep more
        const before = size;
        while (node.produced + n - low + keep > size) size *= 2;
        node.ring = node.ring.map((ch) => {
          const bigger = new Float32Array(size);
          for (let k = node.produced - before; k < node.produced; k++) bigger[k & (size - 1)] = ch[k & (before - 1)];
          return bigger;
        });
      }
      const at = node.produced & (size - 1), first = Math.min(n, size - at);
      for (let c = 0; c < 2; c++) {
        const ring = node.ring[c], ch = block[c];
        if (first === n && ch.length === n) ring.set(ch, at);
        else {
          for (let i = 0; i < first; i++) ring[at + i] = ch[i];
          for (let i = first; i < n; i++) ring[i - first] = ch[i];
        }
      }
      node.produced += n;
      return block;
    }

    // `n` samples of a node from sample `from` on, as a block `reader` may change.
    function read(node, from, n, reader) {
      // Just what is wanted and no one else to hear it (the usual case): handed straight on.
      if (node.produced === from && node.readers.length < 2) return produce(node, n);
      if (node.produced < from + n) produce(node, from + n - node.produced);
      const size = node.ring[0].length, at = from & (size - 1), first = Math.min(n, size - at);
      const out = reader.copy(n);
      for (let c = 0; c < 2; c++) {
        const ring = node.ring[c], piece = out[c];
        for (let i = 0; i < first; i++) piece[i] = ring[at + i];
        for (let i = first; i < n; i++) piece[i] = ring[i - first];
      }
      return out;
    }

    // Settings at one moment, with their curves and then their modulators applied.
    const drivenAt = (base, at) => {
      const set = base.curves ? DSP.withCurves(base, base.curves, at) : { ...base };
      return base.mods ? Object.assign(set, DSP.modValues(base.mods, at, sr, set)) : set;
    };

    // A stage whose settings follow curves is given the settings for each block as it goes.
    const curved = (stage, at) => {
      let base = null, pos = at, moved = false, joined = null;
      const fine = () => (base.bands ? base.bands.some((b) => DSP.quick(b.mods)) : DSP.quick(base.mods));
      // One block of the stage, with the settings for its middle.
      const piece = (n) => {
        const middle = !base.bands && !base.table && fine() ? pos + n : pos + n / 2; // (the end, as the export: see there)
        // Curves on an effect that takes only whole settings: the ones worked out for this level.
        if (base.table) {
          const { curves, levels, sets } = base.table;
          const key = curves.map((c) => Math.round(DSP.entryAt(c, middle) * levels)).join();
          if ((key !== level || moved) && sets[key]) {
            stage.set(sets[key], level !== null); // faded over, but for the first
            level = key;
            moved = false;
          }
          pos += n;
          if (loop && pos >= loop[1]) pos = loop[0] + ((pos - loop[0]) % (loop[1] - loop[0]));
          return stage.pull(n);
        }
        const set = base.bands ? { ...base, bands: base.bands.map((b) => (b.mods ? { ...b, ...DSP.modValues(b.mods, middle, sr, b) } : b)) }
          : drivenAt(base, middle);
        stage.set(base.type === 'patch' || base.type === 'glitch' ? { ...set, time: pos / sr } : set, moved);
        moved = false;
        pos += n;
        if (loop && pos >= loop[1]) pos = loop[0] + ((pos - loop[0]) % (loop[1] - loop[0]));
        return stage.pull(n);
      };
      let level = null; // which of a table's settings the stage has
      // (Bands that move are seen to by their own stage, sample by sample: see sections and the rest.)
      const follows = () => !!base.table || (!base.bands && !!(base.curves || base.mods));
      return {
        tap: stage.tap,
        set(settings, glide) {
          const first = !base;
          base = settings;
          if (base.table) moved = true; // (set as it is pulled, at the level where it has got to)
          else if (first || !follows()) {
            level = null;
            stage.set(settings, glide);
          } else moved = moved || glide;
        },
        pull(n) {
          if (!follows()) {
            // A patch is told where in the song it is (it may be listening to another track).
            if (base.type === 'patch' || base.type === 'glitch') stage.set({ ...base, time: pos / sr });
            pos += n;
            if (loop && pos >= loop[1]) pos = loop[0] + ((pos - loop[0]) % (loop[1] - loop[0]));
            return stage.pull(n);
          }
          if (!fine()) return piece(n);
          // Moved by hits: several short blocks, joined.
          if (!joined || joined[0].length !== n) joined = [new Float32Array(n), new Float32Array(n)];
          for (let i = 0; i < n; i += DSP.HIT_BLOCK) {
            const m = Math.min(DSP.HIT_BLOCK, n - i), got = piece(m);
            for (let c = 0; c < 2; c++) for (let k = 0; k < m; k++) joined[c][i + k] = got[c][k];
          }
          return joined;
        },
      };
    };

    // Whether what `node` hears comes, however far back, from `target`.
    const hears = (node, target, seen = new Set()) => node === target || (!seen.has(node) && !!seen.add(node) && node.wires.some((w) => hears(w.from, target, seen)));

    // Who reads each node, leaving out the nodes nobody hears any more.
    function connect() {
      const seen = new Set();
      const walk = (node) => {
        if (seen.has(node)) return;
        seen.add(node);
        node.wires.forEach((w) => walk(w.from));
      };
      walk(out);
      walk(original);
      seen.forEach((node) => { node.readers = []; });
      seen.forEach((node) => node.wires.forEach((w) => w.from.readers.push(node)));
      // One wired to nothing is not kept: it would fall behind the rest.
      for (const [key, node] of nodes) if (!seen.has(node)) nodes.delete(key);
      dirty = false;
    }

    // How far the longest way through the graph looks ahead, how far ahead and back together, and
    // how much the longest way has to have heard.
    function reaches(specs) {
      const depth = new Map();
      let ahead = 0, past = 0, furthest = 0;
      for (const spec of specs) {
        const reach = reachOf(spec);
        const [a, b] = spec.inputs.reduce(([x, y], i) => [Math.max(x, depth.get(i.key)[0]), Math.max(y, depth.get(i.key)[1])], [0, 0]);
        depth.set(spec.key, [a + reach.ahead, b + reach.past]);
        ahead = Math.max(ahead, a + reach.ahead);
        past = Math.max(past, b + reach.past);
        furthest = Math.max(furthest, a + reach.ahead + b + reach.past);
      }
      return { ahead, past, furthest };
    }

    // Make the nodes and wires match the graph, keeping every node whose name is still in it.
    function apply(g) {
      const specs = flatten(g), first = !out;
      const next = new Map(), made = [];
      const { ahead: longest, furthest } = reaches(specs);
      ahead = longest;
      keep = Math.max(keep, HISTORY + furthest);
      for (const spec of specs) {
        const inputs = spec.inputs.map((i) => ({ ...i, from: next.get(i.key) }));
        let node = nodes.get(spec.key);
        // A new wire that would go round in a circle (effects swapped over) needs a new node.
        if (node && (node.type !== spec.type || inputs.some((i) => !node.wires.some((w) => w.from === i.from) && hears(i.from, node)))) node = null;
        const fresh = !node;
        if (fresh) {
          node = { type: spec.type, of: watchedAs(spec.key), wires: [], readers: [], consumed: 0, produced: 0, ring: [new Float32Array(32768), new Float32Array(32768)], copy: scratch(), total: scratch() };
          made.push([node, spec]);
        }
        const claimed = new Set();
        for (const { from, gain, meter } of inputs) {
          let wire = node.wires.find((w) => w.from === from && !claimed.has(w));
          if (!wire) node.wires.push((wire = { from, fade: fresh ? 1 : 0 }));
          claimed.add(wire);
          Object.assign(wire, { gain, meter, to: 1 });
        }
        for (const w of node.wires) if (!claimed.has(w)) w.to = 0;
        next.set(spec.key, node);
      }
      // A new node starts where those listening to it have got to; the last first, so that is known.
      const listeners = new Map();
      for (const node of next.values()) for (const w of node.wires) if (w.to) (listeners.get(w.from) || listeners.set(w.from, []).get(w.from)).push(node);
      for (let i = made.length - 1; i >= 0; i--) {
        const [node, spec] = made[i];
        const after = listeners.get(node);
        // The two ends have no listeners: they carry on from what has been heard. The original's starts
        // at the sound's own place, not early.
        const heard = after ? Math.min(...after.map((x) => x.consumed)) : null;
        let start = heard !== null ? heard : spec.key === 'original' ? (first ? 0 : original.consumed) : first ? 0 : out.consumed;
        // (Before the start of the song there is only silence, which every stage begins from anyway.)
        node.prime = Math.max(0, Math.min(reachOf(spec).past, origin + start));
        start -= node.prime;
        node.from = start;
        node.consumed = node.produced = start;
        if (spec.type === 'source') node.reader = reader(tracks.get(spec.track), song(start), loop);
        else if (spec.type === 'ring') node.reader = feeds.get(spec.ring)(start);
        else if (spec.type === 'inst') node.stage = STAGES.inst(null, song(start), loop);
        else if (spec.type === 'deck') node.stage = STAGES.deck(null, song(start), loop);
        else if (spec.type !== 'sum') node.stage = curved(STAGES[spec.type]((n) => mix(node, n), song(start), loop, spec.settings), song(start));
      }
      nodes = next;
      out = next.get('out');
      original = next.get('original');
      connect();
      // Settings: all of them for a new stage, and only those that changed for one that is kept.
      for (const spec of specs) {
        const node = spec.settings && nodes.get(spec.key);
        if (!node) continue;
        const { ver } = spec.settings;
        if (!node.told || ver === undefined || node.ver !== ver) node.stage.set(spec.settings, !!node.told);
        node.ver = ver;
        node.told = true;
      }
      for (let i = made.length - 1; i >= 0; i--) {
        const [node] = made[i], to = node.from + node.prime;
        if (node.prime && node.readers.length && node.produced < to) produce(node, to - node.produced);
      }
    }

    // The mix control, "Difference" and "Hear in mono" come after everything.
    function output(n) {
      const block = mix(out, n), dry = mix(original, n);
      const { hear, mono, wet, trim } = graph;
      // How much of the processed sound and of the original, and whether in mono.
      const want = spare;
      want[0] = hear === 'processed' ? trim * wet : hear === 'difference' ? trim : 1;
      want[1] = hear === 'processed' ? 1 - wet : hear === 'difference' ? -1 : 0;
      want[2] = mono ? 1 : 0;
      // These glide across the block rather than jump.
      const was = levels || want;
      for (let i = 0; i < n; i++) {
        const t = (i + 1) / n;
        const a = was[0] + (want[0] - was[0]) * t, b = was[1] + (want[1] - was[1]) * t, m = was[2] + (want[2] - was[2]) * t;
        const l = block[0][i] * a + dry[0][i] * b, r = block[1][i] * a + dry[1][i] * b;
        block[0][i] = m ? l + (((l + r) / 2) - l) * m : l;
        block[1][i] = m ? r + (((l + r) / 2) - r) * m : r;
      }
      spare = levels || new Float64Array(3);
      levels = want;
      return block;
    }

    return {
      board,
      // How many keyboard notes are still sounding.
      sounding: () => [...boards.values()].reduce((sum, b) => sum + b.count, 0),
      release(id, seconds) { for (const b of boards.values()) b.off(id, seconds); },
      add(key, track) { tracks.set(key, track); },
      drop(key) { tracks.delete(key); },
      // Start at `at`; `range` is [from, to] to go round, or null to play to the end.
      start(at, range) { position = origin = at; loop = range; nodes = new Map(); out = original = levels = null; later = []; keep = HISTORY; },
      update(next) {
        graph = next;
        apply(next);
      },
      // Recordings of tracks: what the page holds of them, and who to give the new ones to.
      tape(list) { Tape.receive(store, list); },
      listen(to) { tell = to; },
      flush() { for (const node of nodes.values()) if (node.stage && node.stage.flush) node.stage.flush(); },
      feed(number, make) { feeds.set(number, make); },
      unfeed(number) { feeds.delete(number); },
      span: (next) => reaches(flatten(next)),
      // Up to where the tracks have been mixed.
      front: () => { const sum = nodes.get('sum'); return sum ? sum.consumed : 0; },
      // The longest look-ahead in the graph, in samples: how late a setting before it is heard.
      latency: () => ahead,
      watch() { watching = true; },
      levels() {
        const said = peaks;
        peaks = { stems: {}, out: [0, 0] };
        for (const node of nodes.values()) {
          if (node.peak) { (said.fx || (said.fx = {}))[node.of] = node.peak; node.peak = null; }
          if (!node.stage || !node.stage.tap) continue;
          const [sid, data] = node.stage.tap();
          (said.taps || (said.taps = {}))[sid] = data;
        }
        return said;
      },
      // The next `n` samples, or null when a sound that doesn't loop has finished.
      render(n) {
        if (!out || (!loop && position >= graph.length)) return null;
        const block = output(n);
        if (dirty) connect();
        loudest(peaks.out, block);
        while (later.length && later[0][0] <= out.consumed) {
          const [, id, l, r] = later.shift(), held = peaks.stems[id] || (peaks.stems[id] = [0, 0]);
          held[0] = Math.max(held[0], l);
          held[1] = Math.max(held[1], r);
        }
        for (let i = 0; i < n; i++) if (loop && ++position >= loop[1]) position = loop[0];
        if (!loop) position += n;
        return block;
      },
    };
  }

  // In the audio thread.
  if (typeof root.registerProcessor === 'function') {
    // Keyboard and pad notes, heard whether or not the song is playing, through their track's
    // effects and the master's: a player of its own, whose tracks come from the keys.
    root.registerProcessor('keys', class extends root.AudioWorkletProcessor {
      constructor() {
        super();
        const player = (this.player = createPlayer(root.DSP, root.sampleRate));
        player.add('silence', [new Float32Array(1), new Float32Array(1)]);
        player.start(0, null);
        player.watch();
        this.since = 0; // samples since the levels were last told
        this.quiet = Infinity; // samples of silence since the last note: past a few seconds, it rests
        this.port.onmessage = ({ data }) => {
          for (const [key, value] of data.add || []) player.add(key, value);
          if (data.graph) player.update(data.graph);
          if (data.set) player.board(data.set.track).set(data.set.track, data.set.sound);
          if (data.on) { player.board(data.on.track).on(data.on); this.quiet = 0; }
          if (data.ring) { player.board(data.ring.track).play(data.ring); this.quiet = 0; }
          if (data.off) player.release(data.off.id, data.off.release);
          for (const key of data.drop || []) player.drop(key);
        };
      }

      process(inputs, outputs) {
        const sounding = this.player.sounding();
        if (!sounding && this.quiet > 4 * root.sampleRate) return true;
        const n = outputs[0][0].length, block = this.player.render(n);
        if (!block) return true;
        let loud = sounding > 0;
        for (let c = 0; c < outputs[0].length; c++) {
          outputs[0][c].set(block[c]);
          for (let i = 0; !loud && i < n; i++) if (Math.abs(block[c][i]) > 1e-5) loud = true;
        }
        this.quiet = loud ? 0 : this.quiet + n;
        this.since += n;
        if (this.since >= 2048 && this.quiet < root.sampleRate / 2) {
          this.since = 0;
          this.port.postMessage({ levels: this.player.levels() });
        }
        return true;
      }
    });

    root.registerProcessor('live', class extends root.AudioWorkletProcessor {
      constructor() {
        super();
        const player = createPlayer(root.DSP, root.sampleRate);
        this.player = player;
        this.pool = root.Pool.host(player, root.sampleRate); // tracks may come from workers
        player.listen({
          capture: (piece) => this.port.postMessage({ capture: piece }, [piece.data[0].buffer, piece.data[1].buffer]),
          mode: (id, on) => this.port.postMessage({ mode: [id, on] }),
        });
        this.port.onmessage = ({ data }) => {
          for (const [key, track] of data.add || []) player.add(key, track);
          if (data.vst) root.VSTLive.link(data.vst);
          if (data.rings) this.pool.connect(data.rings, data.bell);
          if (data.pause) { this.paused = true; player.flush(); }
          if (data.tape) player.tape(data.tape);
          if (data.start) { this.paused = this.over = this.begun = false; this.pool.start(data.start.at, data.start.loop, data.start.epoch); }
          if (data.graph) { this.pool.update(data.graph); this.ready = true; }
          if (data.stop) this.stopped = true;
          for (const key of data.drop || []) player.drop(key);
        };
      }

      process(inputs, outputs) {
        if (this.paused) return !this.stopped; // kept, with its audio, for the next play
        // The audio thread has only a millisecond clock here, which is far coarser than a block, so
        // the time is added up over about a second before it means anything.
        const began = Date.now();
        const block = this.pool.render(outputs[0][0].length);
        // Waiting for the workers to fill their rings delays the start; the page is told when it came.
        if (this.ready && !this.begun && !this.pool.waiting) { this.begun = true; this.port.postMessage({ started: root.currentFrame }); }
        if (block) outputs[0].forEach((ch, c) => ch.set(block[c]));
        else if (this.ready && !this.over) { this.over = true; this.port.postMessage('ended'); } // never before the sound has arrived
        this.busy = (this.busy || 0) + Date.now() - began;
        this.timed = (this.timed || 0) + outputs[0][0].length;
        if (this.timed >= root.sampleRate) {
          this.port.postMessage({ cpu: this.busy / ((this.timed / root.sampleRate) * 1000), late: this.pool.late(), lead: this.pool.lead });
          this.busy = this.timed = 0;
        }
        // About thirty times a second.
        if (block && (this.counted = (this.counted || 0) + block[0].length) >= 1600) { this.counted = 0; this.port.postMessage({ levels: this.player.levels() }); }
        return !this.stopped;
      }
    });
    return;
  }

  // In the page. Resolves to whether the context can play this way.
  async function load(context, DSP) {
    try {
      // The instruments go with it: each module's own source, the ones it leans on first.
      const modules = [DSP, root.PhysSim, root.MoreFx, root.BlockFx, root.Modular, root.Synth, root.Shatter, root.Vise, root.Ridgeline, root.Unmix, root.Cloud, root.Spectral, root.SamplePlay, root.SamplerFx, root.BeatSynth, root.Midi, root.Tape, root.Pool, root.VSTLive].filter((m) => m && m.source);
      const code = `${modules.map((m) => `(${m.source})(globalThis);`).join('\n')}\n(${liveModule})(globalThis);`;
      // A blob address is refused to a page opened from a file; a data address isn't.
      for (const address of [() => URL.createObjectURL(new Blob([code], { type: 'text/javascript' })),
        () => `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`]) {
        try {
          await context.audioWorklet.addModule(address());
          return true;
        } catch (e) {
          console.info('AudioWorklet would not load that way.', e.message);
        }
      }
    } catch (e) {
      console.warn(e);
    }
    console.warn('No AudioWorklet; playing the worked-out mix instead.');
    return false;
  }

  // Everything a worker needs to play tracks as the audio thread does.
  const workerSource = () => [root.DSP, root.PhysSim, root.MoreFx, root.BlockFx, root.Modular, root.Synth, root.Shatter, root.Vise, root.Ridgeline, root.Unmix, root.Cloud, root.Spectral, root.SamplePlay, root.SamplerFx, root.BeatSynth, root.Midi, root.Tape, root.Pool, root.VSTLive].filter((m) => m && m.source)
    .map((m) => `(${m.source})(globalThis);`).join('\n') + `\n(${liveModule})(globalThis);`;

  // A worker that records tracks in the background (see Tape.renderer). It needs no shared memory,
  // so it works from a file and on one core too.
  function recorder() {
    const code = `${workerSource()}\nconst hear = Tape.renderer({ post: (m) => postMessage(m) }, { Live, DSP, Midi: globalThis.Midi });\nonmessage = (e) => hear(e.data);`;
    return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }

  // Workers to play tracks on the other cores, or null where the page may not share memory with
  // them (or has too few cores for it to be worth it): one is left to the audio thread and one to
  // the page. `?onecore` in the address keeps everything in the audio thread, to compare.
  // `failed` is called if a worker stops with an error.
  function pool(sr, failed) {
    const size = (root.navigator?.hardwareConcurrency || 1) - 2;
    if (!root.crossOriginIsolated || typeof SharedArrayBuffer !== 'function' || size < 1 || /[?&]onecore\b/.test(root.location.search)) return null;
    let address = null, made = null;
    const code = () => `${workerSource()}\nconst hear = Pool.serve({ post: (m) => postMessage(m) }, { Live, DSP, Midi: globalThis.Midi });\nonmessage = (e) => hear(e.data);`;
    try {
      made = root.Pool.create({
        size, sr,
        spawn(i) {
          address = address || URL.createObjectURL(new Blob([code()], { type: 'text/javascript' }));
          const worker = new Worker(address);
          worker.onmessage = (e) => made.heard(i, e.data);
          worker.onerror = (e) => { console.error('A sound worker stopped.', e.message); failed(); };
          return { post: (message) => worker.postMessage(message), end: () => worker.terminate() };
        },
      });
    } catch (e) {
      console.warn('Multi-core is off.', e);
      return null;
    }
    return made;
  }

  const api = { createPlayer, load, stamper, pack, keyboard, pool, recorder };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Live = api;
})(this);
