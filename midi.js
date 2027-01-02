// MIDI tracks: notes played by an instrument into ordinary audio. No page code here.
// A note is { pitch, start, length }: a MIDI note number, and times in beats.
(function midiModule(root) {
  'use strict';

  const Synth = () => root.Synth || require('./synth.js');
  const Cloud = () => root.Cloud || require('./cloud.js');
  const DrumSynth = () => root.DrumSynth || require('./drumsynth.js');
  const Dsp = () => root.DSP || require('./dsp.js');
  const Modular = () => root.Modular || require('./modular.js');

  const DRUMS = [ // bottom row first
    { pitch: 36, name: 'Kick' }, { pitch: 38, name: 'Snare' }, { pitch: 39, name: 'Clap' },
    { pitch: 42, name: 'Closed hat' }, { pitch: 46, name: 'Open hat' }, { pitch: 49, name: 'Cymbal' },
  ];
  const WAVES = ['Sine', 'Triangle', 'Saw', 'Square'];
  const Beat = () => root.BeatSynth || require('./beatsynth.js');
  const instruments = () => ['Drum kit', 'Drum synth', 'Eight drum', 'Drum sound', 'Resynth', 'Paint', 'Morph', 'Sampler', 'Slice sequencer', 'Patch synth', 'Spectral', 'Granular', ...WAVES, ...Object.keys(Synth().PRESETS)];
  const Morphing = () => root.Morph || require('./morph.js');
  const hzOf = (pitch) => 440 * 2 ** ((pitch - 69) / 12);

  // The same "random" numbers every time, so a render never changes by itself.
  function noiseSource(seed) {
    let s = seed % 2147483646 || 1;
    return () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1;
  }
  // The seed that gives the numbers from the `count`th on: 48271 to that power, without the sums in
  // between (in two halves, so that no product is too big to be exact).
  function skipNoise(seed, count) {
    const M = 2147483647, times = (a, b) => (((a * Math.floor(b / 65536)) % M) * 65536 + a * (b % 65536)) % M;
    let s = seed % 2147483646 || 1;
    for (let by = 48271, n = count; n > 0; n = Math.floor(n / 2), by = times(by, by)) if (n % 2) s = times(s, by);
    return s;
  }

  // --------------------------------------------------------------- modulators
  // `drive` (made by the page, see modrack.js) is the track's assignments to its instrument:
  // [{ key, lo, hi, log, base, parts: [{ depth, src }] }]. 'pitch' has depths in semitones, 'level'
  // shapes the loudness; any other key is a setting of the instrument (see targets below). Every
  // modulator is timed from the note: an envelope opens with it and closes when it ends.
  const linksOf = (drive) => (drive && drive.length ? Object.fromEntries(drive.map((l) => [l.key, l])) : null);
  // A value worked out every 32 samples of the note, and straight between; every sample when `fine`
  // (a modulator at audio rate).
  function eased(f, fine = false) {
    if (fine) return f;
    let k = -1, a = 0, b = 0;
    return (i) => {
      const at = i >> 5;
      if (at !== k) { a = at === k + 1 ? b : f(at * 32); b = f(at * 32 + 32); k = at; }
      return a + ((b - a) * (i - at * 32)) / 32;
    };
  }
  const sum = (link, at, sr, voice) => {
    let v = 0;
    for (const p of link.parts) v += Dsp().partValue(p, at, sr, voice);
    return v;
  };
  // The loudness of a note: depth 1 makes it follow the modulator, -1 turns that upside down.
  const levelOf = (link, sr, voice) => eased((i) => link.parts.reduce((g, p) => {
    const u = Dsp().windowed(p.from, Dsp().sourceValue(p.src, voice.start + i, sr, voice));
    const by = Math.max(0, p.depth >= 0 ? 1 + p.depth * (u - 1) : 1 + p.depth * u);
    const on = p.src.gate ? Dsp().onAt(p.src.gate, voice.start + i, sr) : 1;
    return g * (1 + (by - 1) * on * Dsp().lfoFade(p.src, voice.start + i, sr, voice));
  }, 1), Dsp().fastLink(link));
  // A setting taken once for a whole note: an envelope as it is at the top of its attack and hold (or
  // as far as it has got when the note ends), the others as they are when the note starts.
  function once(link, base, sr, voice) {
    if (!link) return base;
    const DSP = Dsp();
    if (link.curve) base = DSP.back(link, DSP.curveAt(link.curve, voice.start));
    let add = 0;
    for (const p of link.parts) {
      const at = voice.start + (p.src.type === 'env' ? Math.min(voice.held, Math.round((p.src.a + p.src.h) * sr)) : 0);
      add += DSP.partValue(p, at, sr, voice);
    }
    if (!add) return base;
    return DSP.back(link, Math.min(1, Math.max(0, DSP.along(link, Math.min(link.hi, Math.max(link.lo, base))) + add)));
  }
  // A setting that moves while the note sounds.
  const moving = (link, base, sr, voice) => eased((i) => Dsp().linkValue(link, base, voice.start + i, sr, voice), Dsp().fastLink(link));
  // The note's pitch over time, in semitones: its glide and what modulates it. Null when neither.
  function bendOf(gl, link, sr, voice) {
    if (!gl && !link) return null;
    const mod = link && eased((i) => sum(link, voice.start + i, sr, voice), Dsp().fastLink(link));
    const bend = (i) => (gl ? glideAt(gl, i, sr) : 0) + (mod ? mod(i) : 0);
    bend.low = (gl ? Math.min(0, gl.semis) : 0) + (link ? link.parts.reduce((v, p) => v + Math.min(0, p.offset || 0, (p.offset || 0) + p.depth), 0) : 0);
    return bend;
  }
  // Where a recording read at `step` samples a sample, bent in pitch, has got to at sample `i`.
  function travel(bend, step) {
    let done = 0, gone = 0;
    return (i) => {
      if (i < done) done = gone = 0;
      for (; done < i; done++) gone += step * 2 ** (bend(done) / 12);
      return gone;
    };
  }
  // A voice with its loudness shaped: made aside, then added in.
  function levelled(voice, gain) {
    let aside = null, right = null;
    return {
      at: voice.at, from: voice.from, to: voice.to,
      run(out, R, origin, a, b) {
        const n = b - a, to = voice.at + a - origin;
        if (!aside || aside.length < n) { aside = new Float32Array(n); right = new Float32Array(n); }
        aside.fill(0);
        if (R) right.fill(0);
        voice.run(aside, R ? right : null, voice.at + a, a, b);
        for (let i = 0; i < n; i++) {
          const g = gain(a + i);
          out[to + i] += aside[i] * g;
          if (R) R[to + i] += right[i] * g;
        }
      },
    };
  }

  // What of each instrument can be modulated. `when` says how it is applied: 'live' moves while the
  // note sounds, 'note' is taken once for each note, 'hit' re-renders the drum hit for each value.
  const T = (key, label, lo, hi, unit, when, log) => ({ key, label, lo, hi, unit, when, log: !!log });
  const PITCH = T('pitch', 'Pitch', -48, 48, ' st', 'live'), LEVEL = T('level', 'Volume', 0, 1, '', 'live');
  const TIMES = [T('attack', 'Attack', 0, 1, ' s', 'note'), T('release', 'Release', 0.005, 2, ' s', 'note', true)];
  // The Sampler's settings beyond those: every knob on its panel. Each is read once as a note starts.
  // [label, lowest, highest, unit, log, value when not set]
  const KNOBS = {
    gainDb: ['Vol', -36, 12, ' dB', 0, 0], preDb: ['Gain', -24, 24, ' dB', 0, 0], decay: ['Decay', 0.005, 4, ' s', 1, 0.6], sustain: ['Sustain', 0, 1, '', 0, 1],
    start: ['Start', 0, 0.998, '', 0, 0], length: ['Length', 0.002, 1, '', 0, 1], loop: ['Loop length', 0.01, 1, '', 0, 1], fade: ['Loop fade', 0, 500, ' ms', 0, 15],
    'filter.freq': ['Filter Freq', 30, 22000, ' Hz', 1, 22000], 'filter.res': ['Filter Res', 0, 1, '', 0, 0], 'filter.drive': ['Filter Drive', 0, 30, ' dB', 0, 0],
    'lfo.rate': ['LFO Rate', 0.05, 60, ' Hz', 1, 1], 'lfo.pitch': ['LFO Pitch', 0, 24, ' st', 0, 0], 'lfo.volume': ['LFO Level', 0, 1, '', 0, 0],
    'lfo.cutoff': ['LFO Filter', 0, 5, ' oct', 0, 0], 'lfo.pan': ['LFO Pan', 0, 1, '', 0, 0],
    end: ['End', 0.002, 1, '', 0, 1], loopStart: ['Loop from', 0, 0.999, '', 0, 0], loopEnd: ['Loop to', 0.001, 1, '', 0, 1], stretch: ['Stretch', 0.25, 4, '×', 1, 1], fine: ['Fine tune', -100, 100, ' ct', 0, 0],
  };
  const ROW = { at: ['Start', 0, 0.999, '', 0, 0], end: ['End', 0.002, 1, '', 0, 1], loopStart: ['Loop in', 0, 0.98, '', 0, 0], loopEnd: ['Loop out', 0.02, 1, '', 0, 1],
    fade: ['Fade', 0, 500, ' ms', 0, 5], semis: ['Pitch', -24, 24, ' st', 0, 0], db: ['Level', -36, 12, ' dB', 0, 0], pan: ['Pan', -1, 1, '', 0, 0],
    decay: ['Decay', 0, 2, ' s', 0, 0], prob: ['Chance', 0, 1, '', 0, 1], rep: ['Repeat', 1, 8, '', 0, 1] };
  const SPEC = { semis: ['Pitch', -36, 36, ' st', 0, 0], speed: ['Speed', -2, 2, '×', 0, 1], position: ['Position', 0, 1, '', 0, 0],
    blur: ['Blur', 0, 1, '', 0, 0], tilt: ['Tilt', -12, 12, ' dB', 0, 0], db: ['Level', -36, 12, ' dB', 0, 0] };
  // A setting by its key: 'decay', 'filter.freq', 'loop:<row's id>:<key>' or 'spec:<slice>:<key>'.
  function samplerKnob(key) {
    const [a, b, c] = key.split(':');
    const made = (spec, get, set, name = '') => spec && { label: name + spec[0], lo: spec[1], hi: spec[2], unit: spec[3], log: !!spec[4], home: spec[5], get, set };
    if (a === 'loop' && c) {
      const row = (s) => (s.loops || []).find((l) => String(l.id) === b);
      return made(ROW[c], (s) => row(s)?.[c], (s, v) => { s.loops = (s.loops || []).map((l) => (String(l.id) === b ? { ...l, [c]: v } : l)); });
    }
    if (a === 'spec' && c) {
      return made(SPEC[c], (s) => s.spec?.per?.[b]?.[c], (s, v) => { const per = (s.spec?.per || []).slice(); per[b] = { ...per[b], [c]: v }; s.spec = { ...s.spec, per }; }, `Slice ${Number(b) + 1}: `);
    }
    const spec = KNOBS[a];
    if (a === 'start') return made(spec, (s) => s.start, (s, v) => { s.start = Math.min(v, (s.end ?? 1) - 0.002); });
    if (a === 'length') return made(spec, (s) => (s.end ?? 1) - (s.start ?? 0), (s, v) => { s.end = Math.min(1, (s.start ?? 0) + Math.max(0.002, v)); });
    if (a === 'loop') return made(spec, (s) => s.play && 1 - (s.play.loopStart ?? 0), (s, v) => { s.play = { ...s.play, loopStart: 1 - v, loopEnd: 1 }; });
    if (a === 'fade') return made(spec, (s) => s.play?.xfadeMs, (s, v) => { s.play = { ...s.play, xfadeMs: v }; });
    if (a === 'end') return made(spec, (s) => s.end, (s, v) => { s.end = Math.max(v, (s.start ?? 0) + 0.002); });
    if (['loopStart', 'loopEnd', 'stretch', 'fine'].includes(a)) return made(spec, (s) => s.play?.[a], (s, v) => { s.play = { ...s.play, [a]: v }; });
    const [part, own] = a.split('.');
    if (own) return made(spec, (s) => s[part]?.[own], (s, v) => { s[part] = { ...Sfx()[part === 'lfo' ? 'LFO' : 'FILTER'], ...s[part], on: true, [own]: v }; });
    return made(spec, (s) => s[a], (s, v) => { s[a] = v; });
  }
  function samplerKeys(sample) {
    if (!sample) return [];
    const keys = Object.keys(KNOBS);
    for (const l of sample.loops || []) for (const k of Object.keys(ROW)) keys.push(`loop:${l.id}:${k}`);
    if (sample.spec && sample.spec.on && sample.slices) for (let n = 0; n < sample.slices.length - 1; n++) for (const k of Object.keys(SPEC)) keys.push(`spec:${n}:${k}`);
    return keys;
  }
  // These move while a note sounds; the rest are read once as it starts.
  const movesLive = (key) => key === 'gainDb' || key === 'filter.freq' || key === 'filter.res' || /^loop:\d+:db$/.test(key);
  // The sampler as one note finds it, with what is modulated set. `tag` names those settings, so that
  // pieces made from them are kept apart ('' when nothing moves). Values go in steps of a 128th of the
  // range, so that a slow LFO makes a few dozen pieces and not one for every note.
  function moddedSampler(sample, links, sr, timing) {
    const wanted = links ? Object.keys(links).filter((k) => !['pitch', 'level', 'attack', 'release'].includes(k) && !movesLive(k)) : [];
    if (!wanted.length) return { sample, tag: '' };
    const out = { ...sample, pieces: null }, tag = [], DSP = Dsp();
    for (const key of wanted.sort((a, b) => (b === 'start') - (a === 'start'))) {
      const knob = samplerKnob(key), link = links[key];
      if (!knob) continue;
      const row = key.startsWith('loop:') ? (sample.loops || []).some((l) => `loop:${l.id}` === key.slice(0, key.lastIndexOf(':'))) : true;
      if (!row) continue;
      const base = knob.get(sample) ?? knob.home, v = once(link, base, sr, timing);
      if (v === base) continue;
      const u = Math.round(DSP.along(link, Math.min(link.hi, Math.max(link.lo, v))) * 128);
      knob.set(out, DSP.back(link, u / 128));
      tag.push(`${key}=${u}`);
    }
    return tag.length ? { sample: out, tag: tag.join(',') } : { sample, tag: '' };
  }
  // Whether anything modulated can put a sound to one side.
  const movesPan = (drive) => !!drive && drive.some((l) => /(^|\.|:)pan$/.test(l.key));

  function targets(instrument, sample) {
    if (instrument === 'Note edit') return [];
    if (instrument === 'Eight drum' || instrument === 'Drum sound') {
      const list = [];
      ((sample && sample.channels) || []).forEach((channel, ch) => [channel, ...(channel.layers || [])].forEach((part, i) => {
        for (const [key, label, lo, hi, unit, log] of part.sample ? DRUM_SAMPLE : DRUM_SYNTH) {
          list.push(T(`drum:${ch}:${i}:${key}`, `${ch + 1} ${channel.name}${i ? `, layer ${i + 1}` : ''}: ${label}`, lo, hi, unit, 'hit', log));
        }
      }));
      return list;
    }
    const common = [PITCH, LEVEL];
    if (instrument === 'Morph') return [...common, ...Morphing().P.map((p) => T(p.key, `${p.group}: ${p.label}`, p.min, p.max, p.unit, 'note'))];
    if (instrument === 'Sampler') {
      return [...common, ...TIMES, ...samplerKeys(sample).map((key) => {
        const k = samplerKnob(key), row = key.startsWith('loop:') && sample.loops.findIndex((l) => key.startsWith(`loop:${l.id}:`));
        return T(key, row !== false ? `${row + 1} ${sample.loops[row].name}: ${k.label}` : k.label, k.lo, k.hi, k.unit, movesLive(key) ? 'live' : 'note', k.log);
      })];
    }
    if (instrument === 'Spectral') {
      return [...common, T('position', 'Position', 0, 1, '', 'note'), T('speed', 'Speed', -2, 2, '×', 'note'), T('blur', 'Blur', 0, 1, '', 'note'),
        T('tilt', 'Brightness', -6, 6, ' dB/oct', 'note'), ...TIMES];
    }
    if (instrument === 'Granular') {
      return [...common, ...Cloud().P.filter((p) => p.key !== 'amp').map((p) => T(p.key, `${Cloud().sectionOf(p.key)}: ${p.label}`, p.min, p.max, p.unit, 'live', p.log))];
    }
    if (instrument === 'Drum kit' || WAVES.includes(instrument)) return common;
    if (instrument === 'Drum synth') {
      const DS = DrumSynth(), voice = sample && sample.voice;
      const list = [...common];
      for (const b of (voice && voice.blocks) || []) {
        if (!b.uid) continue;
        for (const [key, label, lo, hi, step, , unit, log] of DS.BLOCKS[b.type].controls) {
          if (step >= 1 && hi - lo <= 6) continue; // a choice (wave, filter type, bursts), not a setting
          list.push(T(`blocks:${b.uid}:${key}`, `${DS.BLOCKS[b.type].label}: ${label}`, lo, hi, unit, 'hit', log));
        }
      }
      for (const [key, label, lo, hi, , , unit, log] of DS.WHOLE) if (key !== 'transient') list.push(T(`whole:${key}`, label, lo, hi, unit, 'hit', log));
      return list;
    }
    return [...common, T('cutoff', 'Cutoff', 60, 18000, ' Hz', 'live', true), T('res', 'Resonance', 0.5, 16, '', 'live', true), T('noise', 'Noise', 0, 1.5, '', 'live'),
      ...TIMES, T('decay', 'Decay', 0.01, 3, ' s', 'note', true), T('sustain', 'Sustain', 0, 1, '', 'note')];
  }

  // The drum synth's sound as one note has it: the block settings that are modulated, set. `tag` names
  // that sound among the hits ('' when nothing is moved). Values go in steps of a 64th of the range,
  // so that a slow LFO re-renders a few dozen hits rather than one for every note.
  function drumVariant(voice, links, sr, timing) {
    const wanted = links ? Object.values(links).filter((l) => l.key.startsWith('blocks:') || l.key.startsWith('whole:')) : [];
    if (!voice || !wanted.length) return { voice, tag: '' };
    const copy = JSON.parse(JSON.stringify(voice)), DSP = Dsp(), tag = [];
    for (const link of wanted) {
      const [kind, a, b] = link.key.split(':');
      const owner = kind === 'whole' ? copy : copy.blocks.find((x) => x.uid === a);
      if (!owner) continue;
      const key = kind === 'whole' ? a : b, base = owner[key] ?? link.base;
      const u = Math.round(DSP.along(link, Math.min(link.hi, Math.max(link.lo, once(link, base, sr, timing)))) * 64);
      owner[key] = DSP.back(link, u / 64);
      tag.push(`${link.key}=${u}`);
    }
    return { voice: copy, tag: tag.join(',') };
  }
  // The name, among an instrument track's ready-made hits, of the one a note wants.
  function drumHitKey(n, links, voice, sr, timing) {
    const made = drumVariant(voice, links, sr, timing), semis = drumSemis(n);
    return { key: made.tag ? `${semis}|${made.tag}` : String(semis), semis, voice: made.voice };
  }

  const kit = new Map(); // the hits of the drum kit, made once: they are always the same
  function kitHit(pitch, sr) {
    const name = `${sr}|${pitch}`;
    let hit = kit.get(name);
    if (hit) return hit;
    const noise = noiseSource(pitch * 977 + 1);
    const length = { 36: 0.35, 38: 0.25, 39: 0.25, 42: 0.07, 46: 0.35, 49: 1.6 }[pitch] || 0.2;
    let phase = 0, low = 0, band = 0;
    hit = new Float32Array(Math.ceil(length * sr));
    for (let i = 0; i < hit.length; i++) {
      const t = i / sr, fade = 1 - i / (length * sr);
      let v;
      if (pitch === 36) {
        phase += (2 * Math.PI * (48 + 110 * Math.exp(-t * 35))) / sr;
        v = Math.sin(phase) * Math.exp(-t * 11);
      } else if (pitch === 38) {
        phase += (2 * Math.PI * 190) / sr;
        v = 0.5 * Math.sin(phase) * Math.exp(-t * 25) + 0.6 * noise() * Math.exp(-t * 18);
      } else if (pitch === 39) {
        const n = noise();
        low += 0.25 * (n - low);
        band += 0.6 * (n - band);
        const burst = t < 0.03 ? Math.exp(-(t % 0.01) * 400) : Math.exp(-(t - 0.03) * 22);
        v = (band - low) * burst;
      } else { // hats and cymbal: noise with the lows taken out
        const n = noise();
        low += 0.45 * (n - low);
        v = (n - low) * 0.55 * Math.exp(-t * (pitch === 42 ? 60 : pitch === 46 ? 11 : 3));
      }
      hit[i] = 0.8 * v * Math.min(1, fade * 8);
    }
    kit.set(name, hit);
    return hit;
  }

  // Portamento: a note with `glide` (ms) slides to its pitch from the note before it, over that time. The
  // note before is, of those that ended just ahead of this one (within a beat), the one that ended last and,
  // among those, the nearest in pitch: so with chords every note slides from the nearest note of the chord
  // before, each one on its own. Gives { semis, ms } (how far below or above it starts), or null.
  function glideOf(notes, n) {
    if (!n.glide) return null;
    let best = null;
    for (const m of notes) {
      if (m === n) continue;
      const end = m.start + m.length;
      if (end > n.start + 0.02 || n.start - end > 1) continue;
      const pitch = m.pitch + (m.fine || 0), here = n.pitch + (n.fine || 0);
      if (!best || end > best.end + 1e-6 || (Math.abs(end - best.end) < 1e-6 && Math.abs(pitch - here) < Math.abs(best.pitch - here))) best = { end, pitch };
    }
    return best ? { semis: best.pitch - (n.pitch + (n.fine || 0)), ms: n.glide } : null;
  }
  // How many semitones off the note is `i` samples in.
  const glideAt = (gl, i, sr) => (gl ? gl.semis * Math.max(0, 1 - i / ((gl.ms / 1000) * sr)) : 0);

  // A drum sound built from blocks (see drumsynth.js), played at the note's pitch (60 plays it as made).
  // The whole hit is made at once: the page makes them and sends them to the audio thread.
  const drumCache = new Map();
  function drumHit(voice, semis, sr) {
    const DS = DrumSynth();
    voice = voice || DS.voiceOf('Kick');
    const key = `${sr}|${semis}|${JSON.stringify(voice)}`;
    let hit = drumCache.get(key);
    if (!hit) {
      hit = DS.render(DS.transposed(voice, semis), sr);
      if (drumCache.size > 200) drumCache.delete(drumCache.keys().next().value);
      drumCache.set(key, hit);
    }
    return hit;
  }
  const drumSemis = (n) => n.pitch - 60 + (n.fine || 0);

  // A note of the spectral instrument: the sound rebuilt at this pitch, for as long as it is held.
  // It is rebuilt as far as it has been played, and kept, so going round a loop costs nothing. Begun
  // far into a note whose sound has just been changed (`c.changed`), it takes its phases from the
  // recording there instead of rebuilding all that went before.
  const CATCH_UP = 0.25; // seconds that are always rebuilt, so as to sound exactly as the export
  function spectralVoice(c, at, held, pitch, sound) {
    const Spectral = root.Spectral || require('./spectral.js');
    const length = Math.min(c.length - at, held + Math.round((sound.release || 0.08) * c.sr));
    const own = drawnEnv(sound.env, c.sr, c.bpm);
    const options = { ...sound, ...(own ? { attack: 0.0001 } : {}), pitch, sr: c.sr, length, held };
    const to = at + length;
    let note = null;
    return {
      at, from: at, to,
      run(out, R, origin, a, b) {
        if (!note || a < note.from) note = Spectral.note(sound.model, options, !note && c.changed && a > CATCH_UP * c.sr ? a : 0);
        note.upTo(b);
        for (let i = a, j = at + a - origin; i < Math.min(b, note.sounding); i++, j++) out[j] += 0.8 * note.out[i] * (own ? own(i, held) : 1);
      },
    };
  }

  // A hit played once through, at the level its velocity gives it.
  function hitVoice(c, at, hit, gain, bend) {
    if (bend) { // read faster or slower: the hit's pitch and length move together
      const where = travel(bend, 1);
      return {
        at, from: at, to: Math.min(c.length, at + Math.ceil(hit.length * 2 ** (-bend.low / 12))),
        run(out, R, origin, a, b) {
          for (let i = a, j = at + a - origin; i < b; i++, j++) {
            const p = where(i), k = Math.floor(p), f = p - k;
            if (k < hit.length) out[j] += (hit[k] * (1 - f) + (hit[k + 1] || 0) * f) * gain;
          }
        },
      };
    }
    return {
      at, from: at, to: Math.min(c.length, at + hit.length),
      run(out, R, origin, a, b) {
        for (let i = a, j = at + a - origin; i < b; i++, j++) out[j] += hit[i] * gain;
      },
    };
  }

  // The slice sequencer: the chosen places of one recording, played one after another for as long as
  // the note lasts. Each plays for its own length; `shiftMs` moves every place along the recording
  // together (round from the end to the start). Keys away from `root` read faster or slower, the
  // lengths staying as set.
  function sequenceVoice(c, at, held, pitch, sample) {
    const { data, picks = [], shiftMs = 0, fadeMs = 3, root = 60, gainDb = 0, once = false } = sample;
    if (!data || data.length < 2 || !picks.length) return null;
    const sr = c.sr, from = sample.sr || sr, whole = data.length;
    const lengths = picks.map((p) => Math.max(8, Math.round((p.ms / 1000) * sr)));
    const ends = [];
    lengths.reduce((n, len) => { ends.push(n + len); return n + len; }, 0);
    const cycle = ends[ends.length - 1], step = (from / sr) * 2 ** ((pitch - root) / 12), gain = 10 ** (gainDb / 20);
    const fade = Math.max(1, Math.round((fadeMs / 1000) * sr)), release = Math.round(0.005 * sr);
    const lasts = once ? Math.min(cycle, held + release) : held + release;
    return {
      at, from: at, to: Math.min(c.length, at + lasts),
      run(out, R, origin, a, b) {
        for (let i = a, j = at + a - origin; i < b; i++, j++) {
          const t = once ? i : i % cycle;
          if (t >= cycle) break;
          let n = 0;
          while (t >= ends[n]) n++;
          const len = lengths[n], into = t - (ends[n] - len);
          let p = ((picks[n].at + shiftMs / 1000) * from + into * step) % whole;
          if (p < 0) p += whole;
          const k = Math.floor(p), f = p - k;
          const edge = Math.min(1, into / fade, (len - into) / fade), tail = i > held ? Math.max(0, 1 - (i - held) / release) : 1;
          out[j] += (data[k] * (1 - f) + data[(k + 1) % whole] * f) * edge * tail * gain;
        }
      },
    };
  }

  // A plain wave. A gliding one keeps the sum of where its pitch has been.
  function waveVoice(c, at, held, pitch, wave, gl) {
    const sr = c.sr, base = hzOf(pitch), attack = 0.004 * sr, release = Math.round(0.08 * sr);
    const hzAt = (i) => (gl ? base * 2 ** (gl(i) / 12) : base);
    let done = 0, phase = 0;
    return {
      at, from: at, to: Math.min(c.length, at + held + release),
      run(out, R, origin, a, b) {
        if (gl && a !== done) {
          if (a < done) done = phase = 0;
          for (; done < a; done++) phase += hzAt(done) / sr;
        }
        for (let i = a, j = at + a - origin; i < b; i++, j++) {
          const hz = hzAt(i);
          phase += hz / sr;
          const p = gl ? phase % 1 : ((base * i) / sr) % 1;
          let v;
          if (wave === 'Sine') v = Math.sin(2 * Math.PI * p);
          else if (wave === 'Triangle') v = 1 - 4 * Math.abs(p - 0.5);
          else {
            // Saw and square, with their jumps rounded off so high notes don't alias.
            const d = hz / sr;
            const step = (q) => (q < d ? (q / d) * 2 - (q / d) ** 2 - 1 : q > 1 - d ? ((q - 1) / d) ** 2 + 2 * ((q - 1) / d) + 1 : 0);
            v = wave === 'Saw' ? 2 * p - 1 - step(p) : (p < 0.5 ? 1 : -1) + step(p) - step((p + 0.5) % 1);
            v *= 0.6;
          }
          const env = Math.min(1, i / attack) * (i < held ? 1 : 1 - (i - held) / release);
          out[j] += 0.3 * v * env;
        }
        done = b;
      },
    };
  }

  // One of the synth's sounds: its partials added up, with its envelope.
  function synthVoice(c, at, held, pitch, sound, gl, timbre) {
    const synth = Synth(), sr = c.sr, hz = hzOf(pitch), levels = synth.spectrum(sound, hz);
    const shift = 2 ** (sound.transpose / 12);
    const attack = Math.max(0.002, sound.attack) * sr, decay = (Math.max(0.01, sound.decay) / 3) * sr;
    const release = Math.max(0.02, sound.release) * sr, total = Math.round(held + release * 1.2);
    const on = (j) => (j < attack ? j / attack : sound.sustain + (1 - sound.sustain) * Math.exp(-(j - attack) / decay));
    const level = (i) => (i < held ? on(i) : on(held) * Math.exp((-4 * (i - held)) / release));
    // A rotating point is much cheaper than a sine for every sample.
    const turn = (g, ratio) => (2 * Math.PI * hz * 2 ** (g / 12) * ratio * shift) / sr;
    const partials = [];
    // (A moved filter can bring up any partial, so then all that the sound has are kept.)
    const has = [...sound.harmonics, ...sound.inharmonic];
    synth.RATIOS.forEach((ratio, k) => { if (timbre ? has[k] : !(levels[k] < 0.002)) partials.push({ ratio, k, amp: 0.3 * levels[k], c: 0, s: 0, x: 1, y: 0 }); });
    let hiss = levels[synth.NOISE_SLOT], keep = Math.min(1, (2 * Math.PI * sound.cutoff) / sr), shaped = -1;
    const noisy = !!timbre || !(hiss < 0.002), seed = pitch * 31 + 7;
    // The spectrum as the filter is `i` samples into the note.
    const reshape = (i) => {
      const now = { ...sound };
      for (const key in timbre) now[key] = timbre[key](i);
      const made = synth.spectrum(now, hz);
      for (const p of partials) p.amp = 0.3 * made[p.k];
      hiss = made[synth.NOISE_SLOT];
      keep = Math.min(1, (2 * Math.PI * now.cutoff) / sr);
    };
    let done = -1, noise = null, low = 0, env = new Float32Array(0);
    // Stands the points and the noise where they are `a` samples into the note.
    const seek = (a) => {
      for (const p of partials) {
        let angle = 0, w = turn(0, p.ratio);
        if (gl) {
          for (let k = 0; k < a; k += 32) {
            w = turn(gl(k), p.ratio);
            angle += w * Math.min(32, a - k);
          }
        } else angle = w * a;
        p.c = Math.cos(w);
        p.s = Math.sin(w);
        p.x = a ? Math.cos(angle) : 1;
        p.y = a ? Math.sin(angle) : 0;
      }
      if (!noisy) return;
      // The filter forgets: only what came just before has to be gone through.
      const back = Math.max(0, a - 16384);
      noise = noiseSource(skipNoise(seed, back));
      low = 0;
      for (let i = back; i < a; i++) low += keep * (noise() - low);
    };
    return {
      at, from: at, to: Math.min(c.length, at + total),
      run(out, R, origin, a, b) {
        if (a !== done) seek(a);
        const n = b - a, start = at + a - origin;
        if (env.length < n) env = new Float32Array(n);
        for (let i = 0; i < n; i++) env[i] = level(a + i);
        // One run, or runs of 64 samples of the note each with its own filter.
        for (let off = 0; off < n;) {
          let end = n;
          if (timbre) {
            const k = Math.floor((a + off) / 64);
            if (k !== shaped) { reshape(64 * k); shaped = k; }
            end = Math.min(n, 64 * (k + 1) - a);
          }
          for (const p of partials) {
            let { c: cos, s: sin, x, y } = p;
            for (let i = off; i < end; i++) {
              if (gl && (a + i) % 32 === 0) { const w = turn(gl(a + i), p.ratio); cos = Math.cos(w); sin = Math.sin(w); }
              out[start + i] += p.amp * y * env[i];
              const nx = x * cos - y * sin;
              y = x * sin + y * cos;
              x = nx;
            }
            p.c = cos; p.s = sin; p.x = x; p.y = y;
          }
          if (noisy) {
            for (let i = off; i < end; i++) {
              low += keep * (noise() - low);
              out[start + i] += 0.3 * hiss * low * env[i];
            }
          }
          off = end;
        }
        done = b;
      },
    };
  }

  const SLICE_BASE = 36; // the note that plays the first slice
  const MAX_SLICES = 64;

  // Where to cut the trimmed part of a sample, as fractions of the whole, both ends included.
  // how: 'hits' (at each drum hit or new note) or a number of equal parts.
  function slicesFor({ data, sr, start = 0, end = 1 }, how) {
    if (how === 'manual') return [start, end];
    if (how === 'beat') { // every `every` seconds
      const step = Math.max(0.02, arguments[0].every || 0.5) * sr / data.length, out = [start];
      for (let x = start + step; x < end - step / 4 && out.length < MAX_SLICES; x += step) out.push(x);
      return [...out, end];
    }
    if (how !== 'hits') return Array.from({ length: Number(how) + 1 }, (_, i) => start + ((end - start) * i) / Number(how));
    const DSP = root.DSP || require('./dsp.js');
    const first = Math.floor(start * data.length), part = data.subarray(first, Math.floor(end * data.length));
    const gap = 0.03 * data.length; // no slivers next to the two ends
    const cuts = DSP.detectOnsets(part, sr, { sensitivity: arguments[0].sens ?? 0.6, minGapMs: 60 })
      .map((o) => first + o)
      .filter((o) => o - first > Math.min(gap, 0.03 * sr) && end * data.length - o > Math.min(gap, 0.03 * sr))
      .slice(0, MAX_SLICES - 1);
    return [start, ...cuts.map((o) => o / data.length), end];
  }

  // What each slice can be given of its own (sample.per[n]); anything left out is as the whole sampler has it.
  const SLICE_DEFAULTS = { semis: 0, fine: 0, keepLength: 0, stretch: 1, fitBeats: 0, reverse: 0, attack: null, hold: 0, decay: 0, sustain: 1, release: null, lowpass: 20000, highpass: 20, volDb: 0, pan: 0, loop: 0, loopStart: 0, loopEnd: 1, xfadeMs: 15 };
  const sliceSettings = (sample, n) => ({ ...SLICE_DEFAULTS, ...((sample.per || [])[n] || {}) });
  const hasPan = (sample) => !!(sample.slices && (sample.per || []).some((s) => s && s.pan));

  const Play = () => root.SamplePlay || require('./sampleplay.js');
  const Sfx = () => root.SamplerFx || require('./samplerfx.js');

  // Two poles of low-pass or high-pass, run over the piece in place.
  function filtered(data, sr, kind, hz) {
    const w = 2 * Math.PI * Math.min(hz, sr * 0.45) / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + al;
    const b = kind === 'low' ? [(1 - cs) / 2, 1 - cs, (1 - cs) / 2] : [(1 + cs) / 2, -(1 + cs), (1 + cs) / 2];
    const [b0, b1, b2, a1, a2] = [b[0] / a0, b[1] / a0, b[2] / a0, (-2 * cs) / a0, (1 - al) / a0];
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      data[i] = y;
    }
  }

  // A voice is one note being played: { at, from, to, run(L, R, base, a, b) }. It sounds from sample
  // `from` of the song up to `to`; run() adds its samples `a` to `b` (counted from `at`) into L, whose
  // first element is sample `base` of the song, and into R when there are two sides. The export runs
  // each voice from end to end; the live player runs it a block at a time, and may begin part way in.
  // Both are the same sums, so both give the same sound.

  // The piece of a slice with settings of its own: reversed, stretched and filtered, ready to be
  // read at the note's speed.
  function slicePiece(sample, n, bpm) {
    const s = sliceSettings(sample, n), [from, to] = Sfx().span(sample, n) || [0, 0];
    const width = to - from, a = from + width * (s.from || 0), b = from + width * (s.to ?? 1);
    const first = Math.floor(a * sample.data.length), span = Math.max(2, Math.floor(b * sample.data.length) - first);
    const ratio = 2 ** ((s.semis + s.fine / 100) / 12);
    let piece = sample.data.slice(first, first + span);
    if (s.reverse) piece.reverse();
    const beat = (60 / bpm) * sample.sr;
    let longer = s.fitBeats ? (s.fitBeats * beat) / span : s.stretch;
    if (s.keepLength) longer *= ratio;
    if (Sfx().warping(sample)) piece = Sfx().warped(piece, sample.sr, longer * Sfx().warpRatio(sample, bpm) * (s.keepLength ? 1 : ratio), sample.warp, bpm);
    else piece = Play().stretched(piece, sample.sr, longer);
    if (s.highpass > 25) filtered(piece, sample.sr, 'high', s.highpass);
    if (s.lowpass < 19000) filtered(piece, sample.sr, 'low', s.lowpass);
    return s.pingpong && !s.loop ? Play().thereAndBack(piece) : piece;
  }

  // A loudness curve drawn in place of an attack and what follows it: [ms, level 0 to 1, bend, lfo].
  // Returns the level at sample `i` of a note let go at sample `stop`, or null with nothing drawn.
  // After that an LFO it was in swings on; the release is the caller's.
  function drawnEnv(points, sr, bpm) {
    if (!Array.isArray(points) || points.length < 2) return null;
    const C = Dsp().curves, pts = C.clean(points.filter(Array.isArray)).slice().sort((a, b) => a[0] - b[0]), ms = 1000 / sr;
    const level = (v) => Math.max(0, Math.min(1, v || 0));
    let from = -1, n = 0, held = 0, swung = 0;
    return (i, stop) => {
      if (i <= stop) return level(C.at(pts, i * ms, bpm));
      if (stop !== from) {
        from = stop;
        n = C.stretch(pts, stop * ms);
        held = C.at(pts, stop * ms, bpm);
        swung = pts[n][3] ? C.swing(pts, n, stop * ms, bpm) : 0;
      }
      return level(held + (pts[n][3] ? C.swing(pts, n, i * ms, bpm) - swung : 0));
    };
  }

  // One note of a slice with settings of its own: pitched, shaped by an attack-hold-decay-sustain-
  // release envelope, then given its level and place between the speakers.
  function slicedVoice(c, at, held, n, bend) {
    const { sample, sr } = c;
    const s = sliceSettings(sample, n);
    const ratio = 2 ** ((s.semis + s.fine / 100) / 12);
    let piece = (sample.pieces && sample.pieces[n]) || c.made.get(n);
    if (!piece) c.made.set(n, (piece = slicePiece(sample, n, c.bpm)));
    const step = (sample.sr / sr) * ratio, once = Math.floor((piece.length - 1) / step);
    let rise = Math.max(1, Math.round((s.attack ?? sample.attack ?? 0.002) * sr));
    const keep = Math.round(s.hold * sr), sink = Math.max(1, Math.round(s.decay * sr));
    const fall = Math.max(1, Math.round((s.release ?? sample.release ?? 0.05) * sr));
    // A looping slice goes on for as long as the note is held, whatever the mode.
    const mode = s.loop ? 'loop' : sample.mode || 'once', total = s.loop ? held + fall : mode === 'once' ? once : Math.min(once, held + fall);
    const stop = mode === 'once' ? total : Math.min(held, Math.max(0, total - fall));
    const where = bend && travel(bend, step);
    const own = drawnEnv(s.env || sample.env, sr, c.bpm);
    const read = Play().reader(piece, sample.sr, s, !!s.pingpong);
    // A very short piece keeps its level: its ramps take no more than a quarter of it each.
    const edge = s.tight ? Math.max(1, Math.min(fall, 0.005 * sr, total >> 2)) : Math.min(fall, 0.005 * sr);
    if (s.tight) rise = Math.max(1, Math.min(rise, total >> 2));
    const gain = 10 ** (((sample.gainDb || 0) + s.volDb) / 20);
    const angle = ((s.pan + 1) * Math.PI) / 4, left = gain * Math.SQRT2 * Math.cos(angle), right = gain * Math.SQRT2 * Math.sin(angle);
    return {
      at, from: at, to: Math.min(c.length, at + total),
      run(outL, outR, base, a, b) {
        for (let i = a, j = at + a - base; i < b; i++, j++) {
          const v = s.loop ? read(where ? where(i) : i * step) : (() => { const p = where ? where(i) : i * step, k = Math.floor(p), f = p - k; return (piece[k] || 0) * (1 - f) + (piece[k + 1] || 0) * f; })();
          let env = Math.min(1, own ? 1 : i / rise, (total - i) / edge);
          if (own) env *= own(i, stop);
          else if (i >= keep + rise) env *= s.sustain + (1 - s.sustain) * Math.max(0, 1 - (i - keep - rise) / sink);
          if (i >= stop) env *= Math.max(0, 1 - (i - stop) / fall);
          if (outR) { outL[j] += left * v * env; outR[j] += right * v * env; }
          else outL[j] += gain * v * env;
        }
      },
    };
  }

  // A whole sound (or a pad's) with playback settings of its own, `sample.play`: played as a slice
  // with those settings, which is pitched from the root note.
  const playedPieces = new WeakMap(); // recording -> settings -> the piece made from it
  function playedVoice(c, at, held, pitch, sample, gl) {
    const p = { ...Play().DEFAULTS, ...sample.play };
    const per = { loopStart: p.loopStart, loopEnd: p.loopEnd, xfadeMs: p.xfadeMs, stretch: p.stretch, keepLength: p.keepLength, tight: 1,
      semis: pitch - sample.root + p.semis, fine: p.fine, reverse: p.dir === 1 ? 1 : 0, pingpong: p.dir === 2 ? 1 : 0, loop: sample.mode === 'loop' ? 1 : 0 };
    let kept = playedPieces.get(sample.data);
    if (!kept) playedPieces.set(sample.data, (kept = new Map()));
    const key = [sample.start, sample.end, sample.sr, per.reverse, per.pingpong, per.loop, per.stretch, per.keepLength ? `${per.semis}/${per.fine}/${per.stretch}` : ''].join('|');
    let made = kept.get(key);
    const as = { ...sample, slicing: 'off', ends: null, warp: null, slices: [sample.start, sample.end], per: [per], pieces: null, play: null };
    if (!made) {
      if (kept.size > 60) kept.clear();
      kept.set(key, (made = slicePiece(as, 0, c.bpm)));
    }
    return slicedVoice({ ...c, sample: as, made: new Map([[0, made]]) }, at, held, 0, gl);
  }

  // A recording played back faster or slower to reach the note.
  // sample: { data, sr, root (the note it sounds at), start and end (0 to 1), attack and release (s),
  //           gainDb, mode: 'held' (stops with the note) | 'once' (plays through) | 'loop' }
  function samplerVoice(c, at, held, pitch, sample, gl) {
    const Fx = Sfx();
    if (sample.tempo) c = { ...c, bpm: sample.tempo };
    const drawn = curvesAt(c, sample, pitch);
    if (!Fx.dressed(sample) && !drawn) return bareVoice(c, at, held, pitch, sample, gl);
    const voice = bareVoice(c, at, held, pitch, sample, Fx.bend(gl, sample, c.sr, c.bpm, drawn));
    return voice && Fx.dress(voice, c, sample, drawn);
  }

  // The curves a note is played with, each as its value at sample i of the note; null for none.
  function curvesAt(c, sample, pitch) {
    let n = pitch - SLICE_BASE;
    if (sample.map) n = (sample.map.find((e) => pitch >= e.low && pitch <= e.high) || {}).n ?? n;
    const found = Sfx().curvesOf(sample, n);
    const live = c.live;
    if (!found && !live) return null;
    const C = Dsp().curves, ms = 1000 / c.sr;
    const drawn = Object.fromEntries(Object.entries(found || {}).map(([key, points]) => {
      const clean = C.clean(points.filter(Array.isArray)).slice().sort((a, b) => a[0] - b[0]);
      const fn = (i) => C.at(clean, i * ms, c.bpm);
      fn.low = Math.min(0, ...clean.map((p) => p[1] - ((p[3] && p[3].depth) || 0)));
      return [key, fn];
    }));
    if (!live) return drawn;
    // A filter that is modulated moves while the note sounds, on top of any curve drawn for it.
    const add = (key, more) => {
      const was = drawn[key];
      drawn[key] = Object.assign(was ? (i) => was(i) + more(i) : more, { low: was ? was.low : 0 });
    };
    const on = sample.filter && sample.filter.on ? sample.filter : null;
    for (const [name, key, fallback] of [['filter.freq', 'cutoff', 22000], ['filter.res', 'res', 0]]) {
      const link = live.links[name];
      if (!link) continue;
      const base = (on && on[name.slice(7)]) ?? fallback, at = moving(link, base, c.sr, live.timing);
      add(key, key === 'cutoff' ? (i) => Math.log2(at(i) / base) : (i) => at(i) - base);
    }
    return Object.keys(drawn).length ? drawn : null;
  }

  // A voice with one side only, heard in the middle where there are two (a panned slice or row
  // elsewhere gives the track two).
  function centred(voice) {
    if (!voice) return voice;
    let aside = null;
    return { ...voice, run(L, R, base, a, b) {
      if (!R) { voice.run(L, null, base, a, b); return; }
      const n = b - a;
      if (!aside || aside.length < n) aside = new Float32Array(n);
      aside.fill(0, 0, n);
      voice.run(aside, null, voice.at + a, a, b);
      for (let i = 0, j = voice.at + a - base; i < n; i++, j++) { L[j] += aside[i]; R[j] += aside[i]; }
    } };
  }

  function bareVoice(c, at, held, pitch, sample, gl) {
    // (A muted slice or pad makes no sound.)
    if (sample.mute && sample.mute[pitch - SLICE_BASE] && (sample.slices || sample.slicing === 'pads')) return null;
    const sr = c.sr;
    let { data, root = 60, start = 0, end = 1, attack = 0.002, release = 0.05, gainDb = 0, mode = 'held' } = sample;
    if (sample.slicing === 'pads') { // each note has a sound of its own, at its own speed
      const pad = sample.pads[pitch - SLICE_BASE];
      if (!pad) return null;
      const own = pad.play || {};
      return bareVoice(c, at, held, pitch, { ...sample, slicing: 'off', slices: null, warp: null, data: pad.data, sr: pad.sr, root: pitch, start: own.start ?? 0, end: own.end ?? 1,
        play: pad.play, mode: own.loop ? 'loop' : sample.mode });
    }
    if (sample.slices) { // each note has its own piece, at its own speed
      let n = pitch - SLICE_BASE, shift = 0;
      if (sample.map) { // notes are given to slices by hand: which one, and how far from its own key
        const entry = sample.map.find((e) => pitch >= e.low && pitch <= e.high);
        if (!entry) return null;
        n = entry.n;
        shift = pitch - entry.root;
      }
      const part = Sfx().span(sample, n);
      if (!part) return null;
      if (sample.spec && sample.spec.on) return centred(spectralSlice(c, at, held, n, sample, shift));
      if (shift) {
        const per = (sample.per || []).slice(), key = `shift ${n} ${shift}`;
        per[n] = { ...per[n], semis: ((per[n] || {}).semis || 0) + shift };
        if (!c.made.has(key)) c.made.set(key, new Map());
        return slicedVoice({ ...c, sample: { ...sample, per, pieces: null }, made: c.made.get(key) }, at, held, n, gl && gl.modulated ? gl : null);
      }
      if ((sample.per || [])[n] || Sfx().warping(sample)) return slicedVoice(c, at, held, n, gl && gl.modulated ? gl : null);
      [start, end] = part;
      root = pitch;
    }
    if (!sample.slices && Sfx().warping(sample)) {
      // The trimmed part made to last its bars at this tempo, whatever note it is played at.
      const semis = pitch - root + ((sample.play && (sample.play.semis || 0) + (sample.play.fine || 0) / 100) || 0);
      const from = Math.floor(start * data.length), to = Math.max(from + 2, Math.floor(end * data.length));
      data = Sfx().warpedPart(data, sample.sr, from, to, Sfx().warpRatio(sample, c.bpm) * 2 ** (semis / 12), sample.warp, c.bpm);
      [start, end] = [0, 1];
      sample = { ...sample, data, start, end, warp: null };
    }
    if (!sample.slices && !Play().plain(sample.play)) return playedVoice(c, at, held, pitch, { ...sample, data, root, start, end, attack, release, gainDb, mode }, gl);
    const first = Math.floor(start * data.length), span = Math.max(2, Math.floor(end * data.length) - first);
    const step = (sample.sr / sr) * 2 ** ((pitch - root) / 12);
    // How long one pass lasts (bent down in pitch, as much longer as it could be).
    const once = Math.floor((span - 1) / (step * (gl ? 2 ** (Math.min(0, gl.low) / 12) : 1)));
    const rise = Math.max(1, attack * sr), fall = Math.max(1, Math.round(release * sr)), gain = 10 ** (gainDb / 20);
    const total = mode === 'once' ? once : mode === 'loop' ? held + fall : Math.min(once, held + fall);
    // Where the note is cut short, the release starts there; a pass that runs out fades at its end.
    const stop = mode === 'once' ? total : Math.min(held, Math.max(0, total - fall));
    const own = drawnEnv(sample.env, sr, c.bpm);
    let done = 0, travelled = 0; // how far into the recording a gliding note has got, at sample `done`
    return {
      at, from: at, to: Math.min(c.length, at + total),
      run(outL, outR, base, a, b) {
        if (gl && a !== done) {
          if (a < done) done = travelled = 0;
          for (; done < a; done++) travelled += step * 2 ** (gl(done) / 12);
        }
        for (let i = a, j = at + a - base; i < b; i++, j++) {
          let p = gl ? travelled : i * step;
          if (gl) travelled += step * 2 ** (gl(i) / 12);
          if (p >= span - 1 && mode !== 'loop') continue;
          if (mode === 'loop') p %= span - 1;
          const k = Math.floor(p), f = p - k;
          const v = data[first + k] * (1 - f) + data[first + k + 1] * f;
          const env = Math.min(1, own ? 1 : i / rise, (total - i) / Math.min(fall, 0.005 * sr)) * (own ? own(i, stop) : 1) * (i < stop ? 1 : Math.max(0, 1 - (i - stop) / fall));
          const put = gain * v * env;
          outL[j] += put;
          if (outR) outR[j] += put; // (in the middle, beside slices that are panned)
        }
        done = b;
      },
    };
  }

  // A step of the looper: a part of the recording of the note's own choosing (n.cut), for as long as
  // the note lasts. { at, len (0 to 1), loop, dir (1 backwards, 2 there and back), semis, db, pan,
  // fade (ms), decay (s), prob, seed, rep (times within the note) }
  function cutVoice(c, at, held, n, sample, gl) {
    if (sample.tempo) c = { ...c, bpm: sample.tempo }; // (a hit clicked: the synced LFO and curves as the song has them)
    const Fx = Sfx(), slice = (sample.loops || []).find((l) => Fx.LOOP_BASE + l.id === n.pitch);
    // A looper slice's range and way of playing are the slice's; the rest is the step's own.
    // A looper row's settings, with anything a step has of its own on top: pitch, level and pan add up.
    const k = slice ? { ...n.cut, at: slice.at, len: slice.end - slice.at, loop: slice.loop, fade: slice.fade, ls: slice.loopStart, le: slice.loopEnd,
      semis: (slice.semis || 0) + (n.cut.semis || 0), db: (slice.db || 0) + (n.cut.db || 0), pan: Math.max(-1, Math.min(1, (slice.pan || 0) + (n.cut.pan || 0))),
      decay: n.cut.decay || slice.decay || 0, prob: n.cut.sure ? 1 : (slice.prob ?? 1) * (n.cut.prob ?? 1), rep: n.cut.rep ?? slice.rep, dir: n.cut.dir ?? slice.dir } : n.cut;
    if (k.at === undefined || (slice && slice.mute && !n.cut.sure)) return null;
    if (n.cut.held) Object.assign(k, { loop: 1, decay: 0, rep: 1 }); // a range being dragged: round and round until let go
    if (k.prob !== undefined && k.prob < 1 && Fx.chance(n.start, k.seed || 0) >= k.prob) return null;
    const from = Math.max(0, Math.min(0.999, k.at || 0)), to = Math.max(from + 16 / Math.max(32, sample.data.length), Math.min(1, from + (k.len || 0.1)));
    const per = { semis: k.semis || 0, fine: k.fine || 0, reverse: k.dir === 1 ? 1 : 0, pingpong: k.dir === 2 ? 1 : 0, loop: k.loop ? 1 : 0, loopStart: k.ls ?? 0, loopEnd: k.le ?? 1,
      xfadeMs: k.fade ?? 5, volDb: k.db || 0, pan: k.pan || 0, tight: 1, release: 0.01, decay: k.decay || 0, sustain: k.decay ? 0 : 1 };
    const as = { ...sample, slicing: 'off', slices: [from, to], ends: null, warp: null, map: null, spec: null, pieces: null, play: null, per: [per], mode: 'held' }; // (held as long as the note; a one shot stops by itself at its end)
    const key = `cut ${from} ${to} ${k.dir || 0} ${k.loop ? 1 : 0} ${k.semis || 0} ${per.loopStart} ${per.loopEnd} ${per.xfadeMs}`;
    if (!c.made.has(key)) c.made.set(key, new Map());
    const own = { ...c, sample: as, made: c.made.get(key) };
    const one = (start, long) => {
      const drawn = curvesAt(c, as, SLICE_BASE - 1), v = slicedVoice(own, start, long, 0, Fx.bend(gl, as, c.sr, c.bpm, drawn));
      return Fx.dressed(as) || drawn ? Fx.dress(v, own, as, drawn) : v;
    };
    const times = Math.max(1, Math.round(k.rep || 1));
    if (times === 1) return one(at, held);
    const parts = Array.from({ length: times }, (_, i) => one(at + Math.round((i * held) / times), Math.round(held / times)));
    return {
      at, from: at, to: Math.max(...parts.map((p) => p.to)),
      run(outL, outR, base, a, b) {
        for (const p of parts) {
          const off = p.at - at, x = Math.max(a - off, 0), y = Math.min(b - off, p.to - p.at);
          if (x < y) p.run(outL, outR, base, x, y);
        }
      },
    };
  }

  // A slice played from its spectrum (see spectral.js): its pitch and how fast it is moved through
  // are apart from each other.
  function spectralSlice(c, at, held, n, sample, shift) {
    const part = Sfx().span(sample, n), set = (sample.spec.per || [])[n] || {};
    const a = Math.floor(part[0] * sample.data.length), b = Math.max(a + 64, Math.floor(part[1] * sample.data.length));
    const model = Sfx().model(sample.data, sample.sr, a, b), speed = set.speed ?? 1;
    const long = sample.mode === 'once' && !set.loop && Math.abs(speed) > 0.05 ? Math.round((((b - a) / sample.sr) / Math.abs(speed)) * c.sr) : held;
    return spectralVoice(c, at, long, model.root + (set.semis || 0) + shift, { model, position: set.position || 0, speed, blur: set.blur || 0, tilt: set.tilt || 0,
      loop: !!set.loop, env: ((sample.per || [])[n] || {}).env || sample.env, attack: sample.attack ?? 0.002, release: sample.release ?? 0.05, gainDb: (sample.gainDb || 0) + (set.db || 0) });
  }

  // A note of a recording broken into notes (see notes.js): played as it was if it has not been touched,
  // or rebuilt at its new pitch and length if it has. `n.src` says which of the recording's notes it is,
  // and `n.fine` is the part of a semitone the note was off by, which stays when it is moved.
  const rebuilt2 = new WeakMap(); // a recording's note -> the versions already made
  function fromRecording(out, sr, at, held, n, sample, gl) {
    const Notes = root.Notes || require('./notes.js');
    const src = (sample.notes || []).find((s) => s.id === n.src);
    if (!src || sample.sr !== sr) return;
    const shift = n.pitch + (n.fine || 0) - src.pitch, ratio = held / ((src.u1 - src.u0 + 1) * Notes.HOP);
    const gain = 10 ** ((sample.gainDb || 0) / 20);
    let data, from;
    if (!gl && Math.abs(shift) < 0.004 && Math.abs(ratio - 1) < 0.02) { data = src.buf; from = at - (Notes.N / 2 - Notes.HOP / 2); }
    else {
      const key = `${shift.toFixed(3)}|${ratio.toFixed(3)}|${sample.formant === true}|${gl ? `${gl.semis.toFixed(3)}/${gl.ms}` : ''}`, made = rebuilt2.get(src) || rebuilt2.set(src, new Map()).get(src);
      if (!made.has(key)) { if (made.size > 40) made.clear(); made.set(key, Notes.synth(src, sr, shift, ratio, sample.formant === true, gl)); }
      data = made.get(key);
      from = at - Math.round((Notes.HOP / 2) * Math.max(0.05, ratio));
    }
    for (let i = 0; i < data.length; i++) { const j = from + i; if (j >= 0 && j < out.length) out[j] += gain * data[i]; }
  }

  // A sampler's note broken into what it holds (see bluenotes.js): the parts, rebuilt where they have
  // been put, and what was left over. `n.pitch` moves them all from where the note was (`spec.root`),
  // and its length stretches them.
  function partsVoice(c, at, n, gainDb) {
    const { spec } = n, sr = c.sr, Notes = root.Notes || require('./notes.js');
    if (spec.sr !== sr) return null;
    const beat = (60 / c.bpm) * sr, k = n.length / spec.beats, move = n.pitch - spec.root, pad = Notes.N;
    const long = Math.max(spec.residual ? spec.residual.length : 0, ...n.parts.map((p) => Math.ceil((p.at + p.length) * k * beat)), 0) + 2 * pad;
    let made = null;
    const build = () => {
      made = new Float32Array(pad + long);
      if (spec.residual) made.set(spec.residual.subarray(0, long), pad);
      const sample = { sr, notes: spec.notes, formant: false, gainDb: 0 };
      for (const p of n.parts) fromRecording(made, sr, pad + Math.round(p.at * k * beat), Math.round(p.length * k * beat), { pitch: p.pitch + move, fine: p.fine, src: p.src }, sample, null);
    };
    const gain = 10 ** (gainDb / 20), from = at - pad;
    return {
      at: from, from: Math.max(0, from), to: Math.min(c.length, from + pad + long),
      run(out, R, origin, a, b) {
        if (!made) build();
        for (let i = a, j = from + a - origin; i < b; i++, j++) out[j] += gain * made[i];
      },
    };
  }

  // The notes as the channels of a recording: the granular instrument can be stereo, the rest are mono.
  function channels(notes, instrument, sr, bpm, offsetS, length, sample, drive) {
    if (instrument !== 'Granular') {
      const out = render(notes, instrument, sr, bpm, offsetS, length, sample, drive);
      return out.right ? [out, out.right] : [out];
    }
    return Cloud().render(notes, sample, sr, bpm, offsetS, length, linksOf(drive));
  }

  // channels() in slices, for any instrument but the granular one.
  function* work(notes, instrument, sr, bpm, offsetS, length, sample, drive) {
    const out = yield* rendering(notes, instrument, sr, bpm, offsetS, length, sample, drive);
    return out.right ? [out, out.right] : [out];
  }

  // The drum machine's settings that modulators can move: [key, label, lowest, highest, unit, log].
  const DRUM_SYNTH = [['freq', 'Frequency', 20, 20000, ' Hz', true], ['modAmt', 'Pitch moves by', -96, 96, ' st'], ['modRate', 'Pitch time or rate', 1, 2000, '', true], ['oA', 'Attack', 0, 1500, ' ms'], ['oD', 'Decay', 10, 3000, ' ms', true],
    ['nFreq', 'Noise filter', 40, 18000, ' Hz', true], ['nQ', 'Noise Q', 0.3, 30, '', true], ['nA', 'Noise attack', 0, 1500, ' ms'], ['nD', 'Noise decay', 5, 3000, ' ms', true],
    ['mix', 'Oscillator to noise', 0, 1, ''], ['dist', 'Distortion', 0, 1, ''], ['eqF', 'EQ frequency', 30, 16000, ' Hz', true], ['eqG', 'EQ gain', -24, 24, ' dB'], ['level', 'Level', -36, 12, ' dB'], ['pan', 'Pan', -1, 1, ''],
    ['fm', 'FM amount', 0, 20, ''], ['fmRatio', 'FM ratio', 0.25, 16, ''], ['fmHz', 'FM modulator', 1, 8000, ' Hz', true], ['fmA', 'FM attack', 0, 1500, ' ms'], ['fmD', 'FM decay', 5, 5000, ' ms', true], ['fmFb', 'FM feedback', 0, 1, ''], ['fmFromAmt', 'FM from layer', 0, 20, '']];
  const DRUM_SAMPLE = [['tune', 'Tune', -36, 36, ' st'], ['start', 'Start', 0, 0.99, ''], ['attack', 'Attack', 0, 1500, ' ms'], ['decay', 'Decay', 0, 5000, ' ms'], ['level', 'Level', -36, 12, ' dB'], ['pan', 'Pan', -1, 1, '']];

  // Which sound a drum machine note plays, and the name its hit is known by: its pattern's own where
  // that has one, with modulated settings moved (in steps of a 64th of the range, as drumVariant).
  // A 'Drum sound' (one with a `root`) has one sound for every pitch: it is made as it is, and the
  // note only sets how fast it is read.
  const asHit = (sample, n) => (sample && sample.root !== undefined ? { ...n, pitch: Beat().BASE } : n);

  function beatHit(sample, note, links, sr, timing) {
    const B = Beat(), n = asHit(sample, note), ch = n.pitch - B.BASE, own = B.ownSound(sample.seq, ch, n.pat);
    let channel = own || (sample.channels && sample.channels[ch]), key = own ? `${B.hitKey(n)}:p${n.pat}` : B.hitKey(n);
    const wanted = links && channel ? Object.values(links).filter((l) => l.key.startsWith(`drum:${ch}:`)) : [];
    if (wanted.length) {
      const DSP = Dsp(), tag = [];
      channel = { ...channel, ...(channel.layers ? { layers: channel.layers.map((l) => ({ ...l })) } : {}) };
      for (const link of wanted) {
        const [, , i, k] = link.key.split(':');
        const part = Number(i) ? channel.layers && channel.layers[i - 1] : channel;
        if (!part) continue;
        const base = part[k] ?? link.base;
        const u = Math.round(DSP.along(link, Math.min(link.hi, Math.max(link.lo, once(link, base, sr, timing)))) * 64);
        part[k] = DSP.back(link, u / 64);
        tag.push(`${link.key}=${u}`);
      }
      key += `|${tag.join(',')}`;
    }
    return { key, channel };
  }

  const heldKey = (key, seconds) => `${key}|h${Math.round(seconds * 1000)}`;

  // One hit of the drum machine. A channel in the choke group is cut off by the next one of the group.
  // Reading a hit at another speed: a windowed sinc, its cut-off brought down when reading faster so
  // that nothing folds back.
  const ZEROS = 8, FINE = 512;
  let sincTable = null;
  function between(data, at, cut) {
    if (!sincTable) {
      sincTable = new Float32Array(ZEROS * FINE + 2);
      for (let i = 0; i <= ZEROS * FINE; i++) {
        const x = (Math.PI * i) / FINE;
        sincTable[i] = (i ? Math.sin(x) / x : 1) * (0.5 + 0.5 * Math.cos(x / ZEROS));
      }
    }
    const half = ZEROS / cut, last = Math.min(data.length - 1, Math.floor(at + half));
    let sum = 0;
    for (let k = Math.max(0, Math.ceil(at - half)); k <= last; k++) sum += data[k] * sincTable[Math.round(Math.abs(k - at) * cut * FINE)];
    return sum * cut;
  }

  function beatVoice(c, at, note, sample) {
    const B = Beat(), n = asHit(sample, note), ch = n.pitch - B.BASE, key = B.hitKey(n);
    const speed = sample && sample.root !== undefined ? 2 ** ((note.pitch + (note.fine || 0) / 100 - sample.root) / 12) : 1;
    if (!sample || ch < 0 || ch >= Beat().MOST || (sample.mute && sample.mute[ch])) return null;
    const made = beatHit(sample, note, c.links, c.sr, timingOf(note, at, Math.round(note.length * (60 / c.bpm) * c.sr)));
    // A hit stretched by hand is held for the note's length and no longer; others ring as they will.
    const held = note.hold ? Math.max(1, Math.round(note.length * (60 / c.bpm) * c.sr)) : 0;
    const seconds = held ? (held / c.sr) * speed : 0, longKey = held ? heldKey(made.key, seconds) : made.key;
    const hit = (sample.hits && sample.hits[longKey])
      || (made.channel && B.cached(made.channel, Number(key.split(':')[1]), c.sr, sample.seed || ch + 1, c.bpm, seconds))
      || (sample.hits && sample.hits[made.key]);
    if (!hit) return null;
    const choke = sample.chokes || sample.channels.map((x) => x.choke);
    const whole = speed === 1 ? hit.l.length : Math.ceil(hit.l.length / speed), cut = Math.min(1, 1 / speed);
    let end = at + (held ? Math.min(whole, held) : whole);
    if (choke[ch]) {
      for (const o of c.notes) {
        const other = o.pitch - B.BASE;
        if (o.start > n.start + 1e-6 && choke[other] && !(sample.mute && sample.mute[other])) end = Math.min(end, Math.round(c.offsetS * c.sr + o.start * (60 / c.bpm) * c.sr) + Math.round(0.004 * c.sr));
      }
    }
    const fade = Math.round(0.004 * c.sr), long = end - at, gain = 10 ** ((sample.master || 0) / 20);
    return {
      at, from: at, to: Math.min(c.length, end),
      run(out, R, origin, a, b) {
        for (let i = a, j = at + a - origin; i < b; i++, j++) {
          const g = gain * (long < whole ? Math.min(1, (long - i) / fade) : 1);
          const l = speed === 1 ? hit.l[i] : between(hit.l, i * speed, cut), r = speed === 1 ? hit.r[i] : between(hit.r, i * speed, cut);
          if (R) { out[j] += g * l; R[j] += g * r; } else out[j] += g * (l + r) * 0.5;
        }
      },
    };
  }

  // A note rebuilt from a recording (see resynth.js): the sample-to-synth instrument, or a sampler
  // making new pitches as the instrument itself would sound.
  const rebuiltNotes = new WeakMap(); // settings -> pitch and length -> the sound
  function resynthVoice(c, at, held, n, sample) {
    const R = root.Resynth || require('./resynth.js'), natural = !!sample.natural;
    if (natural ? !(sample.refs && sample.refs.length) : !sample.model) return null;
    // (The sampler's sliders alter it in place, so they are part of what a made note is filed under.)
    const owner = natural ? sample.refs : sample;
    let made = rebuiltNotes.get(owner);
    if (!made) rebuiltNotes.set(owner, (made = new Map()));
    const pitch = n.pitch + (n.fine || 0), key = `${pitch}|${held}|${c.sr}${natural ? `|${sample.mode}|${sample.release}|${sample.gainDb}` : ''}`;
    let data = made.get(key);
    if (!data) {
      data = natural
        ? R.render(R.natural(sample.refs, pitch), { ...R.fresh(), release: (sample.release || 0.05) * 1000, mode: sample.mode === 'once' ? 'once' : 'loop', loopStart: 0.3, loopMs: 600, values: { ...R.fresh().values, volume: sample.gainDb || 0 } }, 0, held, c.sr)
        : R.render(sample.model, sample, pitch - sample.root, held, c.sr);
      if (natural && sample.mode === 'held') {
        const release = Math.max(64, Math.round((sample.release || 0.05) * c.sr));
        data = data.slice(0, Math.min(data.length, held + release));
        for (let i = held; i < data.length; i++) data[i] *= 1 - (i - held) / release;
      }
      if (made.size > 40) made.clear();
      made.set(key, data);
    }
    return {
      at, from: at, to: Math.min(c.length, at + data.length),
      run(out, R2, origin, a, b) { for (let i = a, j = at + a - origin; i < b; i++, j++) out[j] += data[i]; },
    };
  }

  // A note of a painted sound (see paint.js).
  const paintedNotes = new WeakMap(); // the painting -> pitch and length -> the sound
  function paintVoice(c, at, held, n, painting) {
    const P = root.Paint || require('./paint.js');
    let made = paintedNotes.get(painting);
    if (!made) paintedNotes.set(painting, (made = new Map()));
    const semis = n.pitch + (n.fine || 0) - painting.root, key = `${semis}|${painting.mode === 'loop' ? held : 0}|${c.sr}|${painting.sync ? c.bpm : 0}`;
    let data = made.get(key);
    if (!data) {
      if (made.size > 40) made.clear();
      made.set(key, (data = P.render(painting, semis, held, c.sr, c.bpm)));
    }
    return {
      at, from: at, to: Math.min(c.length, at + data.length),
      run(out, R2, origin, a, b) { for (let i = a, j = at + a - origin; i < b; i++, j++) out[j] += data[i]; },
    };
  }

  // The morph synth's note is made by morph.js (on the page: by its worker, and silent till it is).
  function morphVoice(c, at, held, n, set, links, taken) {
    const M = Morphing();
    let values = set.values, semis = n.pitch + (n.fine || 0) / 100 - set.root;
    if (links) {
      const now = M.valuesOf(values);
      let moved = null;
      for (const p of M.P) if (links[p.key]) (moved = moved || { ...values })[p.key] = Math.round(taken(p.key, now[p.key]) / p.step) * p.step;
      if (moved) values = moved;
      if (links.pitch) semis += Math.round(taken('pitch', 0) * 100) / 100;
    }
    const data = M.note(values === set.values ? set : { ...set, values }, semis, held, c.sr);
    if (!data) return null;
    const sense = M.valuesOf(values).velSens, gain = 1 - sense * (1 - (n.velocity === undefined ? 1 : n.velocity));
    const left = data[0], right = data[1] || left;
    return {
      at, from: at, to: Math.min(c.length, at + left.length),
      run(out, R, origin, a, b) {
        for (let i = a, j = at + a - origin; i < b; i++, j++) {
          if (R) { out[j] += gain * left[i]; R[j] += gain * right[i]; } else out[j] += gain * (left === right ? left[i] : (left[i] + right[i]) / 2);
        }
      },
    };
  }

  const twoSided = (instrument, sample, notes) => instrument === 'Morph' && !!sample && [sample.a, sample.b].some((s) => s && s.data.length > 1) || instrument === 'Eight drum' || instrument === 'Drum sound' || !!sample && ((instrument === 'Sampler' && (hasPan(sample) || Sfx().stereo(sample, notes))) || (instrument === 'Patch synth' && Modular().stereo(sample)));

  // Which instruments can be played a note at a time, as live voices.
  const playable = (instrument) => ['Eight drum', 'Drum sound', 'Sampler', 'Slice sequencer', 'Patch synth', 'Spectral', 'Granular', 'Drum kit', 'Drum synth'].includes(instrument) || WAVES.includes(instrument) || !!Synth().PRESETS[instrument];

  // The voice of one note, or null when it makes no sound. `c` is what all the notes share.
  function voiceOfNote(c, n) {
    const at = Math.max(0, Math.round(c.offsetS * c.sr + n.start * (60 / c.bpm) * c.sr));
    const held = Math.round(n.length * (60 / c.bpm) * c.sr);
    if (at >= c.length) return null;
    const links = c.links;
    const voice = makeVoice(c, n, at, held, links);
    if (!voice || !links || !links.level) return voice;
    return levelled(voice, levelOf(links.level, c.sr, timingOf(n, at, held)));
  }
  // What modulators are told of the note a voice plays.
  const timingOf = (n, at, held) => ({ start: at, held, pitch: n.pitch + (n.fine || 0) / 100, velocity: n.velocity === undefined ? 1 : n.velocity });

  function makeVoice(c, n, at, held, links) {
    const { instrument, sr } = c, timing = timingOf(n, at, held);
    let { sample } = c;
    // The pitch over the note: null when it just stays where it is.
    const bend = (gl) => {
      const made = bendOf(gl, links && links.pitch, sr, timing);
      if (made && links && links.pitch) made.modulated = true;
      return made;
    };
    const taken = (key, base) => once(links && links[key], base, sr, timing);
    // The instrument's settings as this note takes them.
    const settings = (of, keys) => {
      if (!links || !of) return of;
      const out = { ...of };
      for (const [key, fallback] of keys) if (links[key]) out[key] = taken(key, of[key] ?? fallback);
      return out;
    };
    if (instrument === 'Eight drum' || instrument === 'Drum sound') return beatVoice(c, at, n, sample);
    if (instrument === 'Paint') return sample ? paintVoice(c, at, held, n, sample) : null;
    if (instrument === 'Morph') return sample ? morphVoice(c, at, held, n, sample, links, taken) : null;
    if (instrument === 'Resynth' || (instrument === 'Sampler' && sample && sample.natural && !n.parts)) return sample ? (instrument === 'Sampler' ? centred(resynthVoice(c, at, held, n, sample)) : resynthVoice(c, at, held, n, sample)) : null;
    if (instrument === 'Sampler' && n.parts) return centred(partsVoice(c, at, n, (sample && sample.gainDb) || 0));
    if (instrument === 'Note slices') {
      // A note not yet dressed (a key being played) takes the chosen slice, at its own speed.
      const made = n.parts ? n : (root.NoteSlices || require('./noteslices.js')).dressed(sample, n, c.bpm);
      if (!made) return null;
      const whole = n.parts ? made : { ...made, length: made.spec.beats };
      return partsVoice(c, at, sample && sample.leftover === false ? { ...whole, spec: { ...whole.spec, residual: null } } : whole, (sample && sample.gainDb) || 0);
    }
    if (instrument === 'Sampler') {
      if (!sample) return null;
      // (A note tagged with another snapshot is played with that one's settings.)
      const own = Sfx().shotOf(sample, n);
      if (own !== sample) {
        const key = `shot ${n.shot}`;
        if (!c.made.has(key)) c.made.set(key, new Map());
        c = { ...c, sample: own, made: c.made.get(key) };
      }
      const moved = moddedSampler(settings(own, [['attack', 0.002], ['release', 0.05]]), links, sr, timing), set = moved.sample;
      if (moved.tag) {
        const key = `mod ${n.shot ?? ''} ${moved.tag}`;
        if (!c.made.has(key)) c.made.set(key, new Map());
        c = { ...c, sample: set, made: c.made.get(key) };
      }
      if (links && (links['filter.freq'] || links['filter.res'])) c = { ...c, live: { links, timing } };
      const row = (set.loops || []).find((l) => Sfx().LOOP_BASE + l.id === n.pitch);
      let voice = n.cut || row ? cutVoice(c, at, held, n.cut ? n : { ...n, cut: {} }, set, bend(null)) : samplerVoice(c, at, held, n.pitch, set, bend(glideOf(c.notes, n)));
      // The volume knobs that are modulated, as they move.
      for (const [key, base] of [['gainDb', set.gainDb || 0], ...(row ? [[`loop:${row.id}:db`, row.db || 0]] : [])]) {
        if (!voice || !links || !links[key]) continue;
        const now = moving(links[key], base, sr, timing), whole = voice;
        voice = levelled(whole, (i) => 10 ** ((now(i) - base) / 20));
      }
      return voice && Object.assign(voice, { own });
    }
    if (instrument === 'Slice sequencer') return sample ? sequenceVoice(c, at, held, n.pitch, sample) : null;
    if (instrument === 'Patch synth') return Modular().voice(sample, c, at, held, n);
    if (instrument === 'Spectral') {
      if (!sample || !sample.model) return null;
      const set = settings(sample, [['position', 0], ['speed', 1], ['blur', 0], ['tilt', 0], ['attack', 0.005], ['release', 0.08]]);
      return spectralVoice(c, at, held, n.pitch + (links && links.pitch ? sum(links.pitch, at + Math.min(held, Math.round(0.02 * sr)), sr, timing) : 0), set);
    }
    if (instrument === 'Drum kit') return hitVoice(c, at, kitHit(n.pitch, sr), 1, bend(null));
    if (instrument === 'Drum synth') {
      const made = drumHitKey(n, links, sample && sample.voice, sr, timing);
      const hit = (sample && sample.hits && sample.hits[made.key]) || drumHit(made.voice, made.semis, sr);
      return hitVoice(c, at, hit, 0.5 + 0.5 * (n.velocity === undefined ? 1 : n.velocity), bend(null));
    }
    if (WAVES.includes(instrument)) return waveVoice(c, at, held, n.pitch, instrument, bend(glideOf(c.notes, n)));
    let sound = c.preset || Synth().PRESETS[instrument] || Synth().PRESETS.Pluck, timbre = null;
    if (links) {
      sound = settings(sound, [['attack', 0], ['decay', 0], ['sustain', 0], ['release', 0]]);
      for (const key of ['cutoff', 'res', 'noise']) if (links[key]) (timbre = timbre || {})[key] = moving(links[key], sound[key], sr, timing);
    }
    return synthVoice(c, at, held, n.pitch, sound, bend(glideOf(c.notes, n)), timbre);
  }

  // The Sampler's limit on notes at once, and its cutting off of a note played again.
  function fewer(c, voices, notes) {
    const made = voices.map((v, i) => v && v.from < v.to && Object.assign(v, { pitch: notes[i].pitch + (notes[i].fine || 0) / 100 })).filter(Boolean);
    if (c.instrument !== 'Sampler' || !Sfx().anyLimited(c.sample)) return made;
    // Each snapshot's notes are counted by its own limit.
    const groups = new Map();
    for (const v of made) (groups.get(v.own) || groups.set(v.own, []).get(v.own)).push(v);
    return [...groups].flatMap(([own, list]) => (own && Sfx().limited(own) ? Sfx().limit(list, own, c.sr, levelled) : list));
  }

  // An instrument ready to play its notes a stretch at a time: spec is { notes, instrument, bpm,
  // offset (s), length (samples), sample, preset (a synth sound the audio thread may not have) }. mix() adds what sounds in samples `from` to from + n
  // into L and R (cleared by the caller); only L is written unless it is `stereo`.
  function player(spec, sr, changed = false, memory = null) {
    const { notes, instrument, bpm, offset, length, sample, preset, drive } = spec;
    const c = { notes, instrument, bpm, offsetS: offset, length, sample, preset, sr, changed, memory, links: linksOf(drive), made: new Map() };
    // The granular instrument is a whole synthesizer of its own, in cloud.js.
    if (instrument === 'Granular') {
      const cloud = Cloud().engine(notes, sample, sr, bpm, offset, length, c.links);
      return { stereo: true, mix(L, R, from, n) { cloud.mix(L, R, from, Math.max(0, Math.min(n, length - from))); } };
    }
    const voices = fewer(c, notes.map((n) => voiceOfNote(c, n)), notes);
    return {
      stereo: twoSided(instrument, sample, notes) || (instrument === 'Sampler' && movesPan(drive)),
      carries: instrument === 'Patch synth', // a changed one goes on where the last one was
      mix(L, R, from, n) {
        for (const v of voices) {
          const a = Math.max(from, v.from), b = Math.min(from + n, v.to);
          if (a < b) v.run(L, this.stereo ? R : null, from, a - v.at, b - v.at);
        }
      },
    };
  }

  // The notes as a mono recording of `length` samples (any instrument but the granular one).
  function render(notes, instrument, sr, bpm, offsetS, length, sample, drive) {
    const steps = rendering(notes, instrument, sr, bpm, offsetS, length, sample, drive);
    let step;
    do step = steps.next(); while (!step.done);
    return step.value;
  }

  // The same a note at a time, for the page to do in slices: yields between notes.
  function* rendering(notes, instrument, sr, bpm, offsetS, length, sample, drive) {
    const out = new Float32Array(length), beat = (60 / bpm) * sr;
    if (twoSided(instrument, sample, notes) || (instrument === 'Sampler' && movesPan(drive))) out.right = new Float32Array(length);
    // What the recording held that is not a note (breath, noise, the hits) stays where it was.
    if (instrument === 'Note edit' && sample && sample.residual && sample.keepResidual !== false) {
      const from = Math.round(offsetS * sr + (sample.residualAt || 0) * beat), g = 10 ** ((sample.residualDb || 0) / 20);
      for (let i = 0; i < sample.residual.length; i++) { const j = from + i; if (j >= 0 && j < length) out[j] += g * sample.residual[i]; }
    }
    if (instrument !== 'Note edit') {
      const c = { notes, instrument, bpm, offsetS, length, sample, sr, links: linksOf(drive), made: new Map() };
      if (instrument === 'Sampler' && Sfx().anyLimited(sample)) { // which notes are cut depends on all of them
        for (const v of fewer(c, notes.map((n) => voiceOfNote(c, n)), notes)) { v.run(out, out.right || null, 0, v.from - v.at, v.to - v.at); yield; }
        return out;
      }
      for (const n of notes) {
        const v = voiceOfNote(c, n);
        if (v && v.from < v.to) v.run(out, out.right || null, 0, v.from - v.at, v.to - v.at);
        yield;
      }
      return out;
    }
    for (const n of notes) {
      const at = Math.max(0, Math.round(offsetS * sr + n.start * beat));
      const held = Math.round(n.length * beat);
      if (at < length && sample) fromRecording(out, sr, at, held, n, sample, glideOf(notes, n));
      yield;
    }
    return out;
  }

  // A folded track's picture: each note as [start, length, row, velocity], rows counted from the top.
  // Drum hits and slices have a row each for those used; keys keep their distances apart.
  function foldRows(notes, named) {
    const used = [...new Set(notes.map((n) => n.pitch))].sort((a, b) => b - a);
    const top = used.length ? used[0] : 0, span = used.length ? top - used[used.length - 1] + 1 : 1;
    const rows = named ? Math.max(1, used.length) : Math.max(12, span), over = named ? 0 : Math.floor((rows - span) / 2);
    return { rows, notes: notes.map((n) => [n.start, n.length, named ? used.indexOf(n.pitch) : top - n.pitch + over, n.velocity === undefined ? 1 : n.velocity]) };
  }

  const api = { foldRows, beatHit, heldKey, targets, samplerKnob, linksOf, timingOf, drumHit, drumSemis, drumHitKey, player, playable, slicePiece, hasPan, glideOf, DRUMS, SLICE_BASE, instruments, slicesFor, render, channels, work, SLICE_DEFAULTS, sliceSettings };
  api.source = String(midiModule); // for the audio thread
  if (typeof module !== 'undefined') module.exports = api;
  else root.Midi = api;
})(this);
