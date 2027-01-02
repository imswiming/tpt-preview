// Instrument tracks and key presses played in the audio thread: what the page tells it. The voices
// themselves are in midi.js, which the export runs too. Shares app.js's and tracks.js's state.
'use strict';

const Instruments = (() => {
  // A track whose notes can be played as they come. A sound under an instrument with effects of its
  // own (see renderSubs) is still worked into the track's audio first.
  const recorded = ['Eight drum', 'Drum sound', 'Sampler', 'Slice sequencer', 'Patch synth', 'Spectral', 'Granular'];
  const plays = (track) => !!(track.midi && Midi.playable(track.instrument) && (!recorded.includes(track.instrument) || soundOf(track)) && !(subsFor(track) && subHasFx(track)) && !BlueNotes.has(track) && !(track.instrument === 'Sampler' && track.sample && track.sample.natural));

  // Slices with settings of their own are cut and stretched here, once, rather than in the audio thread.
  const cut = new WeakMap(); // recording -> settings -> the piece
  function pieces(sample, bpm) {
    if (!sample || sample.slicing === 'pads' || !sample.slices || !sample.per) return undefined;
    let made = cut.get(sample.data);
    if (!made) cut.set(sample.data, (made = new Map()));
    const out = {};
    sample.per.forEach((mine, n) => {
      const part = mine && SamplerFx.span(sample, n);
      if (!part) return;
      const name = JSON.stringify([mine, part, sample.sr, bpm, sample.warp && sample.warp.on ? [sample.warp, sample.start, sample.end] : 0]);
      if (!made.has(name)) { if (made.size > 200) made.clear(); made.set(name, Midi.slicePiece(sample, n, bpm)); }
      out[n] = made.get(name);
    });
    return out;
  }

  // The instrument and its settings, with recordings swapped for names (see Live.pack).
  // What the player is told about an instrument: its sound and what modulators are assigned to it.
  function sound(track, bpm, buffers, notes, sr) {
    const drive = typeof ModRack !== 'undefined' ? ModRack.drive(track) : undefined;
    const out = bare(track, bpm, buffers, notes, sr, drive);
    if (drive) out.drive = Live.pack(drive, idOf, buffers);
    return out;
  }
  function bare(track, bpm, buffers, notes, sr, drive) {
    const { instrument } = track;
    // A drum synth's hits are worked out here, one for each pitch wanted, and played there.
    if (instrument === 'Drum synth') {
      const voice = (soundOf(track) || {}).voice, hits = {};
      // (Where modulators move the blocks, a note has the hit they make of it.)
      const links = Midi.linksOf(drive), beat = (60 / bpm) * sr, start = grid().offset * sr;
      for (const n of notes) {
        const timing = Midi.timingOf(n, Math.max(0, Math.round(start + n.start * beat)), Math.round(n.length * beat));
        const made = Midi.drumHitKey(n, links, voice, sr, timing);
        if (!(made.key in hits)) hits[made.key] = Midi.drumHit(made.voice, made.semis, sr);
      }
      return Live.pack({ instrument, bpm, sample: { voice, hits } }, idOf, buffers);
    }
    // The drum machine's hits are made here too; the audio thread only plays them.
    if (instrument === 'Eight drum' || instrument === 'Drum sound') {
      const kit = soundOf(track), hits = {}, rate = sr || state.sr;
      const links = Midi.linksOf(drive), beat = (60 / bpm) * rate, start = grid().offset * rate;
      // (Where a hit depends on the note's pattern or on modulators, the player is told enough to name it.)
      let named = !!links;
      for (const n of notes) {
        // (A drum sound is the one sound at every pitch.)
        const ch = kit.root !== undefined ? 0 : n.pitch - BeatSynth.BASE;
        if (ch < 0 || ch >= kit.channels.length) continue;
        const made = Midi.beatHit(kit, n, links, rate, Midi.timingOf(n, Math.max(0, Math.round(start + n.start * beat)), Math.round(n.length * beat)));
        const plain = BeatSynth.hitKey(kit.root !== undefined ? { ...n, pitch: BeatSynth.BASE } : n), velocity = Number(plain.split(':')[1]);
        if (made.key !== plain) named = true;
        if (!hits[made.key]) hits[made.key] = BeatSynth.cached(made.channel, velocity, rate, kit.seed || ch + 1, bpm);
        if (n.hold) {
          const speed = kit.root !== undefined ? 2 ** ((n.pitch + (n.fine || 0) / 100 - kit.root) / 12) : 1;
          const seconds = (Math.max(1, Math.round(n.length * beat)) / rate) * speed;
          hits[Midi.heldKey(made.key, seconds)] = BeatSynth.cached(made.channel, velocity, rate, kit.seed || ch + 1, bpm, seconds);
        }
      }
      return Live.pack({ instrument, bpm, sample: { hits, mute: kit.mute, master: kit.master, chokes: kit.channels.map((c) => c.choke), ...(kit.root !== undefined ? { root: kit.root, seed: kit.seed } : {}), ...(named ? { channels: kit.channels, seq: kit.seq } : {}) } }, idOf, buffers);
    }
    if (instrument === 'Sampler') {
      const sample = soundOf(track);
      // (A key played is timed at 120 BPM; warping and a synced LFO go by the project's tempo.)
      const tempo = grid().bpm;
      return Live.pack({ instrument, bpm, sample: { ...sample, tempo, pieces: pieces(sample, tempo) } }, idOf, buffers);
    }
    if (instrument === 'Slice sequencer' || instrument === 'Patch synth' || instrument === 'Granular' || instrument === 'Spectral') return Live.pack({ instrument, bpm, sample: soundOf(track) }, idOf, buffers);
    // A synth sound goes by value: one read from a recording is only known to the page.
    const preset = Synth.PRESETS[instrument];
    return { instrument, bpm, preset: preset && { ...preset, audio: undefined } };
  }
  const notesOf = (track) => MidiTools.played(track).map(({ pitch, start, length, fine, velocity, glide, pat, shot, cut }) => ({ pitch, start, length, fine, velocity, glide, ...(pat === undefined ? {} : { pat }), ...(shot === undefined ? {} : { shot }), ...(cut ? { cut } : {}) }));

  // What the player needs to play a track: see Midi.player. Its recordings go into `buffers`.
  function spec(track, buffers) {
    const { bpm, offset } = grid();
    const notes = notesOf(track);
    return { ...sound(track, bpm, buffers, notes, state.sr), notes, offset, length: midiLength(track) };
  }

  // Whether the song that is playing has this track coming from its notes.
  const pressed = new Map(); // track -> the notes that have been pressed on it
  const keyed = new Map(); // track -> the key presses a sampler's voice limit counts
  const playing = (track) => {
    const plan = playablePlan();
    return !!plan && plan.graph.stems.some((s) => s.inst && s.id === track.id);
  };

  // ------------------------------------------------------------------ keys and pads

  const nodes = new WeakMap(); // sound context -> the node that plays key presses
  let presses = 0;
  function keys() {
    if (!audioContext) audioContext = new AudioContext(state.sr ? { sampleRate: state.sr } : undefined);
    audioContext.resume();
    if (!liveIn.has(audioContext)) loadLive(audioContext);
    if (!liveIn.get(audioContext)) return null;
    let made = nodes.get(audioContext);
    if (!made) {
      const node = new AudioWorkletNode(audioContext, 'keys', { numberOfInputs: 0, outputChannelCount: [2] });
      node.connect(audioContext.destination);
      node.port.onmessage = ({ data }) => { if (data.levels) told = { ...data.levels, when: performance.now() }; };
      nodes.set(audioContext, (made = { node, sent: new Set(), used: new Map(), routed: new Set() }));
    }
    return made;
  }

  // What the keys are putting out now ({ stems, out, fx, taps }), or null if they are quiet.
  let told = null;
  const live = () => (told && performance.now() - told.when < 150 && Math.max(...told.out) > 1e-4 ? told : null);

  // Sends a message, with any recording the node doesn't have yet, and forgets those no longer used.
  function tell(to, track, buffers, message) {
    const add = [...buffers].filter(([key]) => !to.sent.has(key));
    to.routed.add(track.id);
    add.forEach(([key]) => to.sent.add(key));
    to.used.set(track.id, new Set(buffers.keys()));
    const wanted = new Set([...to.used.values()].flatMap((set) => [...set]));
    const drop = [...to.sent].filter((key) => !wanted.has(key));
    drop.forEach((key) => to.sent.delete(key));
    to.node.port.postMessage({ add, drop, graph: keysGraph(to.routed), ...message });
  }

  // An effect was changed: the played notes go through it as it is now.
  function route() {
    const to = audioContext && nodes.get(audioContext);
    if (to && to.routed.size) to.node.port.postMessage({ graph: keysGraph(to.routed) });
  }

  // Note on. `note` starts at 0 (in beats at 120 BPM) and is heard for `length` samples at most.
  // Returns the note off, taking the seconds to fade over; or null if it can't be played this way
  // (the caller then works it out itself).
  function press(track, note, length) {
    if (!plays(track)) return null;
    // (A key played by hand takes the sampler snapshot in use.)
    if (track.instrument === 'Sampler' && track.sample?.shots && note.shot === undefined) note = { ...note, shot: track.sample.shot };
    const to = keys();
    if (!to) return null;
    const buffers = new Map(), id = ++presses, sr = audioContext.sampleRate;
    if (!pressed.has(track.id)) pressed.set(track.id, new Map());
    pressed.get(track.id).set(`${note.pitch} ${note.fine || 0}`, note);
    // (`length` is in samples of the song's rate, which the sound card may not be running at.)
    const spec = { ...sound(track, 120, buffers, [note], sr), notes: [note], offset: 0, length: Math.round((length * sr) / (state.sr || sr)) };
    tell(to, track, buffers, { on: { id, track: track.id, spec } });
    const off = (release) => to.node.port.postMessage({ off: { id, release } });
    // A sampler's limit on notes at once, and retrig, hold for keys too.
    const sample = track.instrument === 'Sampler' && track.sample;
    if (sample && SamplerFx.limited(sample)) {
      let held = keyed.get(track.id) || [];
      const pitch = note.pitch + (note.fine || 0) / 100, now = audioContext.currentTime;
      held = held.filter((k) => k.until > now && !(sample.retrig && k.pitch === pitch && (k.off(0.005), true)));
      while (sample.voices > 0 && held.length >= sample.voices) held.shift().off(0.005);
      held.push({ pitch, off, until: now + length / (state.sr || sr) });
      keyed.set(track.id, held);
    }
    return off;
  }

  // A note that had to be worked out on the page is sent to the same place as the ones played as
  // they go, so it too goes through the effects. Returns its note off, or null if it can't.
  // With 'key', it first goes through the effects of that sound under the instrument.
  function ring(track, channels, loop, key) {
    const to = keys();
    if (!to || audioContext.sampleRate !== state.sr) return null;
    const id = ++presses, through = key === undefined ? track.id : `${key}|${track.id}`;
    tell(to, { id: through }, new Map(), { ring: { id, track: through, data: [channels[0], channels[1] || channels[0]], loop } });
    return (release) => to.node.port.postMessage({ off: { id, release } });
  }

  // A knob was turned: notes still sounding take the new sound.
  function moved(track) {
    const to = audioContext && nodes.get(audioContext);
    if (!to || !pressed.has(track.id) || !plays(track)) return;
    const buffers = new Map(), now = sound(track, 120, buffers, [...pressed.get(track.id).values()], audioContext.sampleRate);
    tell(to, track, buffers, { set: { track: track.id, sound: now } });
  }

  // The audio thread is got ready at the first click or key once there is an instrument track, so
  // that the first note played on it is prompt.
  const ready = () => {
    if (state.sr && state.tracks.some((t) => t.midi)) keys();
  };
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, ready, true);

  return { plays, spec, playing, press, ring, moved, route, live };
})();
