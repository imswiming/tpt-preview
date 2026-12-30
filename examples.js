// Two example arrangements in the Demos menu: a beat from the rhythm generator, and chords with
// the tracks that play them in other ways. Shares app.js's and tracks.js's state.
'use strict';

(() => {
  const midiTrack = (name, instrument, notes, more = {}) => ({ ...newTrack(name, [new Float32Array(1)]), midi: true, instrument, notes, keys: false, ...more });
  const beat = (o, voices) => Rhythm.make(o).filter((n) => voices.includes(n.voice)).map(({ voice, ...n }) => ({ ...n, pitch: Rhythm.PITCHES[voice] }));

  DEMOS.beat = {
    name: 'Example: a beat from the rhythm generator', mode: 'multi', bpm: 100,
    build: () => {
      const funk = { mode: 'style', style: 'Funk', bars: 4, swing: 0.3, feel: 0.2, seed: 4 };
      return [
        midiTrack('Kick and snare (Funk)', 'Drum kit', beat(funk, [0, 1]), { keys: true }),
        midiTrack('Hats (Funk)', 'Drum kit', beat(funk, [3, 4])),
        midiTrack('Clap, 3 against 4', 'Drum kit', beat({ mode: 'polyrhythm', bars: 4, cycle: 4, lanes: [{ hits: 0 }, { hits: 0 }, { hits: 3 }] }, [2])),
      ];
    },
  };

  DEMOS.chords = {
    name: 'Example: chords, bass, arpeggio and melody', mode: 'multi', bpm: 90,
    build: () => {
      const chords = midiTrack('Chords (open the Chord studio)', 'Triangle', [], { keys: true });
      const t = MidiTools.tools(chords);
      t.lanes = [['IVmaj7', 'V7', 'iii7', 'vi7'].map((r) => ({ chord: Harmony.roman(r, 0), beats: 4, inversion: 0 }))];
      chords.notes = MidiTools.notesFor(t, t.lanes[0]);
      t.writtenLane = 0;
      t.written = MidiTools.signature(t, t.lanes[0]);
      chords.gain = 0.5;
      const follower = (name, instrument, motion, more = {}) => {
        const track = midiTrack(name, instrument, []);
        const own = MidiTools.tools(track);
        Object.assign(own, { follows: chords.id, ...more });
        Object.assign(own.motion, { on: true, ...motion });
        track.notes = more.bass ? Harmony.chordsIn(chords.notes).map((c) => ({ pitch: c.pitches[0] - 12, start: c.start, length: c.end - c.start })) : chords.notes.map((n) => ({ ...n }));
        track.gain = 0.5;
        return track;
      };
      return [chords,
        follower('Bass', 'Sine', { kind: 'Arpeggio', shape: 'up', rhythm: 'Tresillo' }, { bass: true }),
        follower('Arpeggio', 'Square', { kind: 'Arpeggio', shape: 'up and down', rhythm: 'Straight 16ths', density: 0.8 }),
        follower('Melody', 'Saw', { kind: 'Melody', shape: 'arch', rhythm: 'Syncopated', seed: 7 }),
        midiTrack('Drums', 'Drum kit', beat({ mode: 'style', style: 'Lo-fi', bars: 4, swing: 0.4 }, [0, 1, 3]))];
    },
  };

  for (const id of ['beat', 'chords']) $('demoList').add(new Option(DEMOS[id].name, id));
})();
