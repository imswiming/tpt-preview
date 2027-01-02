// Lights what is sounding, as it sounds: the slice or pad in a sampler (with a line moving through
// its recording), the slice of the slice sequencer, the rows and pads of the drum machine and step
// pads, and the rows of the piano roll. Notes come from the song while it plays and from keys, pads
// and clicks at any time; both are timed by the sound card's clock. Shares the page's state.
'use strict';

const Playhead = (() => {
  const LEAST = 0.09; // however short a hit is, it is lit long enough to be seen
  const wrap = (v, long) => ((v % long) + long) % long;

  // Where a note of `pitch`, held `held` seconds, has got to `t` seconds after it began: null once it
  // is over, else {from, to, at} as fractions of the recording (no more than {} where there is none).
  // `slice` gives a slice's own settings.
  function heard(instrument, sound, pitch, held, t, base, slice) {
    // The painted synth: where its head is across the canvas.
    if (instrument === 'Paint' && sound) {
      const P = typeof Paint !== 'undefined' ? Paint : require('./paint.js');
      const long = P.length(sound, typeof grid === 'function' ? grid().bpm : 120);
      if (!(t < Math.max(LEAST, sound.mode === 'loop' ? held + sound.release / 1000 : long))) return null;
      return { n: 0, from: 0, to: 1, at: P.canvasHead(sound, t, long) };
    }
    if (t < 0 || !(t < Infinity)) return null;
    if (instrument === 'Slice sequencer') return sequenced(sound, pitch, held, t);
    if (instrument === 'Sampler' && sound && sound.data) return sampled(sound, pitch, held, t, base, slice);
    return t < Math.max(LEAST, held) ? {} : null;
  }

  function sequenced(s, pitch, held, t) {
    const picks = s && s.data && s.picks;
    if (!picks || !picks.length) return null;
    const cycle = picks.reduce((n, p) => n + p.ms / 1000, 0);
    if (!(t < Math.max(LEAST, s.once ? Math.min(cycle, held) : held))) return null;
    let into = s.once ? Math.min(t, cycle - 1e-6) : t % cycle, n = 0;
    while (n < picks.length - 1 && into >= picks[n].ms / 1000) into -= picks[n++].ms / 1000;
    const long = s.data.length / (s.sr || 48000), start = wrap(picks[n].at + (s.shiftMs || 0) / 1000, long);
    const read = into * 2 ** ((pitch - (s.root ?? 60)) / 12);
    return { n, from: start / long, to: (start + picks[n].ms / 1000) / long, at: wrap(start + read, long) / long };
  }

  const SF = () => (typeof SamplerFx !== 'undefined' ? SamplerFx : require('./samplerfx.js'));

  function sampled(s, pitch, held, t, base, slice) {
    const pads = s.slicing === 'pads';
    let from = s.start ?? 0, to = s.end ?? 1, speed = 2 ** ((pitch - (s.root ?? 60)) / 12), n, natural, reverse = false, long = null;
    if (pads || s.slices) {
      n = pitch - base;
      if (pads) {
        const pad = s.pads && s.pads[n];
        if (!pad) return null;
        from = 0, to = 1, speed = 1, natural = pad.data.length / pad.sr;
      } else {
        const part = SF().span(s, n);
        if (!part) return null;
        [from, to] = part;
        const own = (slice && slice(n)) || {};
        speed = 2 ** ((own.semis || 0) / 12 + (own.fine || 0) / 1200);
        reverse = !!own.reverse;
        natural = ((to - from) * s.data.length) / s.sr;
        // (A slice stretched, or kept its length, lasts that long whatever its pitch.)
        if (own.keepLength || (own.stretch && own.stretch !== 1)) long = natural * (own.stretch || 1);
      }
    } else {
      natural = ((to - from) * s.data.length) / s.sr;
      if (s.natural) long = natural;
    }
    // Playback settings of its own: trimmed, turned round, looped.
    const set = pads ? s.pads[n].play : s.slices ? (slice && slice(n)) : s.play;
    if (set && s.slices && !pads) {
      const a = from, width = to - from;
      from = a + width * (set.from || 0), to = a + width * (set.to ?? 1);
    } else if (pads && set) from = set.start ?? 0, to = set.end ?? 1;
    const turns = set ? { dir: set.dir ?? (set.pingpong ? 2 : set.reverse ? 1 : 0), loop: s.mode === 'loop' || set.loop ? 1 : 0, loopStart: set.loopStart ?? 0, loopEnd: set.loopEnd ?? 1 } : null;
    if (turns && !s.slices || pads && set) {
      speed *= 2 ** ((set.semis || 0) / 12 + (set.fine || 0) / 1200);
      natural *= (pads ? to - from : 1) * (set.stretch || 1);
      if (set.keepLength) long = natural;
    } else if (turns && (set.from || set.to !== undefined)) natural = ((to - from) * s.data.length) / s.sr, long = long === null ? null : natural * (set.stretch || 1);
    long = long ?? natural / speed;
    // (Warped, it lasts its bars whatever the note.)
    if (!pads && s.warp && s.warp.on) long = natural * SF().warpRatio(s, s.tempo || (typeof grid === 'function' ? grid().bpm : 120));
    const tail = s.release ?? 0.05;
    const looping = s.mode === 'loop' || !!(turns && turns.loop), whole = turns && turns.dir === 2 && !looping ? 2 * long : long;
    const lasts = looping ? held + tail : s.mode === 'once' ? whole : Math.min(whole, held + tail);
    if (!(t < Math.max(LEAST, lasts))) return null;
    if (turns) {
      const SP = typeof SamplePlay !== 'undefined' ? SamplePlay : require('./sampleplay.js');
      return { n, from, to, at: from + (to - from) * SP.place(turns, long > 0 ? t / long : 0) };
    }
    let part = long > 0 ? (s.mode === 'loop' ? (t / long) % 1 : Math.min(1, t / long)) : 0;
    if (reverse) part = 1 - part;
    return { n, from, to, at: from + (to - from) * part };
  }

  if (typeof document === 'undefined') return { heard };

  // ------------------------------------------------------------ what is sounding

  const pressed = new Set(); // {track, pitch, began, held}: keys, pads and clicks
  const clock = () => (audioContext ? audioContext.currentTime - (audioContext.outputLatency || audioContext.baseLatency || 0) : 0);

  function press(track, pitch, held) {
    const note = { track, pitch, began: audioContext ? audioContext.currentTime : 0, held };
    pressed.add(note);
    return note;
  }
  if (typeof playNote === 'function') {
    const play = playNote;
    playNote = function (track, pitch, held, seconds, holding) {
      const stop = play.apply(this, arguments);
      const note = press(track, pitch, holding ? 1e9 : held / 2); // (held is in beats at 120 a minute)
      if (!holding || !stop) return stop;
      return (release) => { note.held = Math.max(0, (audioContext.currentTime - note.began)); stop(release); };
    };
  }
  if (typeof hitPad === 'function') {
    const hit = hitPad;
    hitPad = function (track, i) {
      const out = hit.apply(this, arguments), s = track.sample;
      const seconds = padded(s) ? s.pads[i].data.length / s.pads[i].sr : ((([a, b]) => b - a)(SamplerFx.span(s, i) || [0, 0]) * s.data.length) / s.sr;
      press(track, Midi.SLICE_BASE + i, Math.min(10, seconds));
      return out;
    };
  }

  const played = new WeakMap(); // track -> the notes as MIDI tools play them, looked at now and then
  function notesOf(track) {
    const kept = played.get(track), now = performance.now();
    if (kept && kept.from === track.notes && now - kept.when < 250) return kept.notes;
    const notes = typeof MidiTools === 'undefined' ? track.notes : MidiTools.played(track);
    played.set(track, { from: track.notes, when: now, notes });
    return notes;
  }

  const muted = (track, pitch) => (track.instrument === 'Eight drum' ? !!track.kit?.mute?.[pitch - BeatSynth.BASE]
    : track.instrument === 'Sampler' ? !!track.sample?.mute?.[pitch - Midi.SLICE_BASE] : false);

  function add(out, track, pitch, held, t) {
    const sound = track.instrument === 'Sampler' ? track.sample : track.instrument === 'Slice sequencer' ? track.sequence : track.instrument === 'Paint' ? track.paint : null;
    const at = heard(track.instrument, sound, pitch, held, t, Midi.SLICE_BASE, (n) => Midi.sliceSettings(sound, n));
    if (!at) return false;
    if (!out.has(track)) out.set(track, []);
    out.get(track).push({ pitch, ...at });
    return true;
  }

  // Where the song is as it is heard, in beats; null when it is stopped.
  const beatNow = () => {
    if (!source) return null;
    const late = audioContext.outputLatency || audioContext.baseLatency || 0;
    return sampleToBeats(position() - late * state.sr);
  };

  // track -> what is sounding on it.
  function sounding() {
    const out = new Map(), now = clock(), beat = beatNow();
    for (const note of pressed) {
      const t = now - note.began;
      // (A press not yet heard, because of the card's delay, is kept.)
      if (t >= 0 && !add(out, note.track, note.pitch, note.held, t)) pressed.delete(note);
      else if (!state.tracks.includes(note.track)) pressed.delete(note);
    }
    if (beat !== null) {
      const { bpm } = grid(), solo = state.tracks.some((t) => t.solo);
      for (const track of active()) {
        if (!track.midi || track.mute || (solo && !track.solo)) continue;
        for (const n of notesOf(track)) {
          if (n.start > beat || muted(track, n.pitch)) continue;
          // (The looping grid lights itself, and another snapshot's parts are not these.)
          if (n.cut || (n.shot !== undefined && track.sample?.shots && n.shot !== track.sample.shot)) continue;
          add(out, track, n.pitch, (n.length * 60) / bpm, ((beat - n.start) * 60) / bpm);
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ lighting

  const style = document.createElement('style');
  style.textContent = `
  .playMark { position: absolute; pointer-events: none; box-sizing: border-box; z-index: 2; background: rgba(255, 255, 255, .16); }
  .playLine { position: absolute; pointer-events: none; width: 2px; margin-left: -1px; z-index: 3; background: #fff; }
  .device .pads .pad.sounding, #beatPanel .beatCh.sounding button.name { background: #fff; color: #000; outline: 2px solid var(--accent); }
  #beatPanel .beatLine.sounding .beatRow span { color: #fff; font-weight: 700; }
  #beatPanel .beatLine.sounding .beatRow button.now.on { background: #fff; outline: 2px solid var(--accent); }
  #beatPanel .letters button.sounding { box-shadow: inset 0 -3px 0 #fff; }`;
  document.head.append(style);

  const marks = new Map(); // canvas -> its overlays, made again where the canvas was
  // Overlays over a canvas: boxes of {x, y, w, h} as fractions of it, and lines at {x}.
  function over(canvas, boxes, lines) {
    let made = marks.get(canvas);
    if (!made) {
      if (!boxes.length && !lines.length) return;
      marks.set(canvas, (made = []));
    }
    const host = canvas.parentElement;
    if (!host || !canvas.offsetWidth) boxes = lines = [];
    else if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const wanted = [...boxes.map((b) => ['playMark', b]), ...lines.map((x) => ['playLine', { x, y: 0, w: 0, h: 1 }])];
    wanted.forEach(([kind, b], i) => {
      const el = made[i] || (made[i] = document.createElement('div'));
      if (el.className !== kind) el.className = kind;
      if (el.parentElement !== host) host.append(el);
      Object.assign(el.style, { left: `${canvas.offsetLeft + b.x * canvas.offsetWidth}px`, top: `${canvas.offsetTop + b.y * canvas.offsetHeight}px`,
        width: kind === 'playLine' ? '' : `${b.w * canvas.offsetWidth}px`, height: `${b.h * canvas.offsetHeight}px` });
    });
    for (const el of made.splice(wanted.length)) el.remove();
    if (!made.length) marks.delete(canvas);
  }

  const light = (elements, on) => elements.forEach((el, i) => el.classList.toggle('sounding', on(i)));

  // The sampler or slice sequencer on show: the selected track's.
  function device(all) {
    const track = state.selected, list = (track && all.get(track)) || [];
    const base = Midi.SLICE_BASE;
    light(document.querySelectorAll('.device.sampler .pads .pad'), (i) => track?.instrument === 'Sampler' && list.some((s) => s.pitch - base === i));
    const canvas = document.querySelector('.device.sampler canvas.sampleWave');
    if (!canvas) return;
    const spans = list.filter((s) => s.from !== undefined);
    // (A slice sequencer's slice can run off the end and come round.)
    const boxes = spans.flatMap((s) => (s.to > 1 ? [[s.from, 1], [0, s.to - 1]] : [[s.from, s.to]]).map(([a, b]) => ({ x: a, y: 0, w: b - a, h: 1 })));
    over(canvas, boxes, spans.map((s) => s.at));
  }

  // The drum machine or a sampler's step pads.
  function machine(all, beat) {
    const panel = document.getElementById('beatPanel');
    if (!panel) return;
    // (A closed screen is still gone over, to put its lights out.)
    const track = state.tracks.find((t) => BeatUI.showing(t));
    const base = track?.instrument === 'Sampler' ? Midi.SLICE_BASE : BeatSynth.BASE;
    const rows = new Set((all.get(track) || []).map((s) => s.pitch - base));
    light(panel.querySelectorAll('.beatCh'), (i) => rows.has(i));
    light(panel.querySelectorAll('.beatLine'), (i) => rows.has(i));
    // The letter of the pattern being played.
    const seq = track?.instrument === 'Sampler' ? track.sample?.seq : track?.kit?.seq;
    let which = -1;
    if (seq && beat !== null) {
      const rate = BeatSynth.RATES[seq.rate][1];
      let left = beat;
      for (let n = 0; n < seq.loops * seq.chain.length && left >= 0; n++) {
        const w = seq.chain[n % seq.chain.length], long = seq.patterns[w].len * rate;
        if (left < long) { which = w; break; }
        left -= long;
      }
    }
    light(panel.querySelectorAll('.letters button'), (i) => i === which);
  }

  function roll(all) {
    const canvas = document.getElementById('rollCanvas'), track = rollTrack();
    if (!canvas) return;
    const list = (track && all.get(track)) || [];
    const pitches = list.length ? rollPitches(track) : [];
    const rows = [...new Set(list.map((s) => pitches.indexOf(s.pitch)))].filter((r) => r >= 0);
    over(canvas, rows.map((r) => ({ x: 0, y: r / pitches.length, w: 1, h: 1 / pitches.length })), []);
  }

  let lit = false;
  function tick() {
    if (!source && !pressed.size && !lit) return; // nothing to do, at no cost
    const all = sounding(), beat = beatNow();
    // (One more pass after the last note, to put the lights out.)
    lit = all.size > 0 || beat !== null;
    device(all);
    machine(all, beat);
    roll(all);
  }
  setInterval(tick, 30);

  return { heard, sounding };
})();

if (typeof module !== 'undefined') module.exports = Playhead;
