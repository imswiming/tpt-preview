// The rhythm generator: known drum patterns, and made-up ones (Euclidean, polyrhythm, polymeter,
// random), written into a MIDI track as notes. The first half works out hits and needs no page.
'use strict';

const Rhythm = (() => {
  // Voices, in the order pitched tracks, pads and slices take them.
  const VOICES = ['Kick', 'Snare', 'Clap', 'Closed hat', 'Open hat', 'Cymbal'];
  const PITCHES = [36, 38, 39, 42, 46, 49]; // of the drum kit

  // One bar each. A letter a step: x a hit, X a hard one, o a soft one. K kick, S snare, C clap,
  // H closed hat, O open hat, Y cymbal. `beats` is the bar's length (4 if not said); the number of
  // letters says how finely it is cut (16 is sixteenths, 12 is triplets).
  const STYLES = {
    'Rock': { K: 'x.......x.x.....', S: '....X.......X...', H: 'x.x.x.x.x.x.x.x.' },
    'Rock, driving': { K: 'x.....x.x.x.....', S: '....X.......X...', H: 'xoxoxoxoxoxoxoxo' },
    'Half time': { K: 'x.....x...x.....', S: '........X.......', H: 'x.x.x.x.x.x.x.x.' },
    'Punk': { K: 'x.....x.x.....x.', S: '....X.......X...', H: 'x.x.x.x.x.x.x.x.', Y: 'x...............' },
    'Disco': { K: 'x...x...x...x...', S: '....x.......x...', H: 'x...x...x...x...', O: '..x...x...x...x.' },
    'House': { K: 'x...x...x...x...', C: '....x.......x...', H: 'o.o.o.o.o.o.o.o.', O: '..x...x...x...x.' },
    'Deep house': { K: 'x...x...x...x...', C: '....x.......x...', H: '.o.x.o.o.o.x.o.o', O: '..x.......x.....' },
    'Techno': { K: 'X...X...X...X...', C: '....x.......x...', H: '..x...x...x...x.', O: '..............x.' },
    'Trance': { K: 'x...x...x...x...', C: '....x.......x...', H: '.xx..xx..xx..xx.', O: '..x...x...x...x.' },
    'Boom bap': { K: 'x......x.xx.....', S: '....X.......X...', H: 'x.x.x.x.x.x.x.x.' },
    'Trap': { K: 'x......x..x.....', C: '........X.......', H: 'x.x.x.x.x.xxx.x.', O: '..............x.' },
    'Lo-fi': { K: 'x.........x..o..', S: '....x.......x..o', H: 'x.o.x.o.x.o.x.o.' },
    'Funk': { K: 'x.x.......x..x..', S: '....X..o.o..X..o', H: 'xoxoxoxoxoxoxoxo' },
    'Funk break': { K: 'x.x...x...x..x..', S: '....X..o.o.oX..o', H: 'xxxxxxx.xxxxxx.x', O: '.......x......x.' },
    'Motown': { K: 'x.......x.......', S: 'x...x...x...x...', H: 'x.x.x.x.x.x.x.x.' },
    'Breakbeat': { K: 'x.........x.....', S: '....X..x.x..X...', H: 'x.x.x.x.x.x.x.x.' },
    'Jungle break': { K: 'x.x.......xx....', S: '....X..o.o..X..o', H: 'x.x.x.x.x.x.x.x.', Y: '..........x.....' },
    'Drum and bass': { K: 'x.........x.....', S: '....X.......X...', H: 'x.x.x.x.x.x.x.x.' },
    'UK garage': { K: 'x.........x.....', C: '....x.......x...', H: '..x..x....x..x..', O: '......x.......x.' },
    'Footwork': { K: 'x..x..x.x..x..x.', C: '............x...', H: '..x...x...x...x.' },
    'Gqom': { K: 'x..x..x...x.x...', C: '......x.......x.', H: '..o...o...o...o.' },
    'Reggae one drop': { K: '........X.......', S: '........X.......', H: '..x...x...x...x.' },
    'Dembow': { K: 'x...x...x...x...', S: '...x..x....x..x.', H: 'x.x.x.x.x.x.x.x.' },
    'Afrobeat': { K: 'x.....x...x..x..', S: '...o..o.x..o..o.', H: 'x.xxx.xxx.xxx.xx', O: '......x.......x.' },
    'Bossa nova': { K: 'x..xx..xx..xx..x', S: 'x..x..x...x..x..', H: 'xxxxxxxxxxxxxxxx' },
    'Samba': { K: 'x..xx..xx..xx..x', S: 'o.xo.ox.o.xo.ox.', H: 'x.x.x.x.x.x.x.x.' },
    'Cha-cha': { K: 'x.......x.....x.', S: '....x.......x.x.', H: 'x.x.x.x.x.x.x.x.' },
    'Second line': { K: 'x..x..x...x.x...', S: 'o.o.X.o.o.X.o.Xo', H: '....x.......x...' },
    'Tresillo': { K: 'x..x..x.x..x..x.', H: 'x.x.x.x.x.x.x.x.' },
    'Son clave 3-2': { beats: 8, S: 'x..x..x...x.x...', H: 'x.x.x.x.x.x.x.x.' },
    'Son clave 2-3': { beats: 8, S: '..x.x...x..x..x.', H: 'x.x.x.x.x.x.x.x.' },
    'Rumba clave': { beats: 8, S: 'x..x...x..x.x...', H: 'x.x.x.x.x.x.x.x.' },
    'Shuffle': { K: 'x.....x.....', S: '...X.....X..', H: 'x.xx.xx.xx.x' },
    'Jazz swing': { K: 'o..o..o..o..', H: '...x.....x..', Y: 'x..x.xx..x.x' },
    'Waltz': { beats: 3, K: 'x...........', S: '....x...x...', H: 'x.x.x.x.x.x.' },
    'African 6/8 bell': { beats: 4, K: 'x.....x.....', H: 'x.x.xx.x.x.x', S: '...x.....x..' },
    'Amapiano': { K: 'x...x...x...x..x', C: '....x.......x...', H: '.xx.xx.x.xx.xx.x', O: '..x.......x.....' },
  };
  const LETTERS = ['K', 'S', 'C', 'H', 'O', 'Y'];
  const FORCE = { x: 0.8, X: 1, o: 0.35 };

  // The same seed always gives the same numbers (mulberry32).
  const random = (seed) => () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // `hits` spread as evenly as they go over `steps`, turned round by `turn`: 3 over 8 is the
  // tresillo, 5 over 16 a bossa nova.
  const euclid = (hits, steps, turn = 0) => Array.from({ length: steps }, (_, i) => {
    const j = (((i - turn) % steps) + steps) % steps;
    return (j * Math.min(hits, steps)) % steps < Math.min(hits, steps);
  });

  // The hits of `o.mode` over `o.bars` bars of 4 beats: { voice, start, length (beats), velocity }.
  //  style: o.style, and o.vary (0 to 1) changes it here and there
  //  euclid: o.lanes[i] = { hits, steps, turn }, steps of a sixteenth, all from the start of each bar
  //  polymeter: the same, but each lane goes round at its own length
  //  polyrhythm: o.lanes[i].hits equal parts of a cycle of o.cycle beats (3 against 4, 5 against 7)
  //  random: o.density, more likely on the strong parts of the bar
  function make(o) {
    const bars = Math.max(1, Math.round(o.bars || 2)), beats = bars * 4, rnd = random(o.seed || 1);
    const out = [];
    const add = (voice, start, length, velocity) => {
      if (start < beats - 1e-6) out.push({ voice, start, length: Math.min(length, beats - start), velocity });
    };
    const lanes = (o.lanes || []).map((lane, voice) => ({ ...lane, voice })).filter((lane) => lane.hits > 0);

    if (o.mode === 'euclid' || o.mode === 'polymeter') {
      for (const lane of lanes) {
        const steps = Math.max(1, Math.round(lane.steps || 16)), pattern = euclid(Math.round(lane.hits), steps, Math.round(lane.turn || 0));
        for (let s = 0; s < bars * 16; s++) {
          const i = o.mode === 'polymeter' ? s % steps : s % 16;
          if (i < steps && pattern[i]) add(lane.voice, s / 4, 0.25, i === 0 ? 1 : 0.75);
        }
      }
    } else if (o.mode === 'polyrhythm') {
      const cycle = Math.max(1, o.cycle || 4);
      for (const lane of lanes) {
        const part = cycle / Math.round(lane.hits);
        for (let at = 0; at * part < beats - 1e-6; at++) add(lane.voice, at * part, Math.min(part, 0.25), at % Math.round(lane.hits) === 0 ? 1 : 0.7);
      }
    } else if (o.mode === 'random') {
      const density = o.density ?? 0.5;
      // Where each voice likes to be, sixteenth by sixteenth of a bar.
      const liking = [
        (i) => (i === 0 ? 1.8 : i % 8 === 0 ? 1.2 : i % 2 === 0 ? 0.35 : 0.15),
        (i) => (i === 4 || i === 12 ? 1.9 : i % 2 ? 0.22 : 0.08),
        (i) => (i === 4 || i === 12 ? 0.35 : 0.04),
        (i) => (i % 4 === 0 ? 1.6 : i % 2 === 0 ? 1.4 : 0.6),
        (i) => (i % 4 === 2 ? 0.45 : 0.03),
        (i) => (i === 0 ? 0.2 : 0),
      ];
      // One bar made, then repeated with small differences, so that it sounds like a rhythm.
      const bar = liking.map((like) => Array.from({ length: 16 }, (_, i) => rnd() < like(i) * density));
      for (let b = 0; b < bars; b++) {
        bar.forEach((row, voice) => row.forEach((on, i) => {
          if (b > 0 && rnd() < 0.05) on = rnd() < liking[voice](i) * density;
          if (on) add(voice, b * 4 + i / 4, 0.25, liking[voice](i) >= 1 ? 0.95 : 0.4 + 0.4 * rnd());
        }));
      }
    } else {
      const style = STYLES[o.style] || STYLES.Rock, long = style.beats || 4, vary = o.vary || 0;
      for (let from = 0; from < beats - 1e-6; from += long) {
        LETTERS.forEach((letter, voice) => {
          const row = style[letter];
          if (!row) return;
          const step = long / row.length;
          for (let i = 0; i < row.length; i++) {
            let force = FORCE[row[i]];
            if (vary) {
              // Hats and ghost notes come and go; the backbone mostly stays.
              if (force && !(voice < 3 && i % 4 === 0) && rnd() < vary * 0.3) force = 0;
              else if (!force && voice < 4 && rnd() < vary * 0.07) force = 0.35;
            }
            if (force) add(voice, from + i * step, Math.min(step, 0.5), force);
          }
        });
      }
    }

    // Swing puts the off sixteenths late; feel moves hits and their strength a little, by chance.
    const swing = o.swing || 0, feel = o.feel || 0, chance = random((o.seed || 1) + 99);
    for (const n of out) {
      const sixteenth = Math.round(n.start * 4);
      if (swing && Math.abs(n.start * 4 - sixteenth) < 1e-6 && sixteenth % 2) n.start += (swing * 0.25) / 3;
      if (feel) {
        n.start = Math.max(0, n.start + (chance() - 0.5) * feel * 0.06);
        n.velocity = Math.min(1, Math.max(0.1, n.velocity + (chance() - 0.5) * feel * 0.4));
      }
    }
    return out.sort((a, b) => a.start - b.start || a.voice - b.voice);
  }

  // Fresh settings for `mode`, by chance: what the Randomise button does.
  function randomise(mode, rnd = Math.random) {
    const pick = (list) => list[Math.floor(rnd() * list.length)], whole = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
    const seed = whole(1, 1e9);
    if (mode === 'style') return { seed, vary: whole(20, 80) / 100 }; // the chosen rhythm, changed here and there
    if (mode === 'random') return { seed, density: whole(25, 80) / 100 };
    if (mode === 'polyrhythm') {
      const pool = [2, 3, 4, 5, 6, 7, 9].sort(() => rnd() - 0.5);
      return { seed, cycle: pick([2, 4, 4, 4, 8]), lanes: VOICES.map((_, i) => ({ hits: i < 2 || i === 3 ? pool[i] : 0, steps: 16, turn: 0 })) };
    }
    const lanes = [
      { hits: whole(2, 5), steps: 16, turn: 0 }, { hits: whole(1, 4), steps: 16, turn: pick([4, 4, 2, 6]) },
      { hits: rnd() < 0.3 ? whole(1, 3) : 0, steps: 16, turn: whole(0, 15) }, { hits: whole(5, 13), steps: 16, turn: whole(0, 3) },
      { hits: rnd() < 0.4 ? whole(1, 4) : 0, steps: 16, turn: 2 }, { hits: 0, steps: 16, turn: 0 },
    ];
    if (mode === 'polymeter') for (const lane of lanes) { lane.steps = pick([5, 6, 7, 9, 11, 12, 13, 15, 16]); lane.hits = Math.min(lane.hits, lane.steps); }
    return { seed, lanes };
  }

  return { VOICES, PITCHES, STYLES, random, euclid, make, randomise };
})();

if (typeof module !== 'undefined') module.exports = Rhythm;

// ------------------------------------------------------------------ the panel
if (typeof document !== 'undefined') (() => {
  const SCALES = {
    'Minor pentatonic': [0, 3, 5, 7, 10], 'Major pentatonic': [0, 2, 4, 7, 9], 'Minor': [0, 2, 3, 5, 7, 8, 10], 'Major': [0, 2, 4, 5, 7, 9, 11], 'One note': [0],
  };
  const set = {
    mode: 'style', style: 'Rock', bars: 2, swing: 0, feel: 0, vary: 0, density: 0.5, cycle: 4, seed: 1, root: 48, scale: 'Minor pentatonic',
    lanes: [[4, 16, 0], [2, 16, 4], [0, 16, 0], [8, 16, 0], [0, 16, 2], [0, 16, 0]].map(([hits, steps, turn]) => ({ hits, steps, turn })),
  };

  // Which note each voice is, on this track.
  const pitchOf = (track, voice) => {
    if (track.instrument === 'Drum kit') return Rhythm.PITCHES[voice];
    if (sliced(track)) return Midi.SLICE_BASE + (voice % (padded(track.sample) ? PADS : track.sample.slices.length - 1));
    const scale = SCALES[set.scale];
    return set.root + scale[voice % scale.length] + 12 * Math.floor(voice / scale.length);
  };

  function write() {
    const track = rollTrack();
    if (!track) return;
    track.notes = Rhythm.make(set).map(({ voice, ...n }) => ({ ...n, pitch: pitchOf(track, voice) }));
    rollPicked.clear();
    notesChanged(track);
  }

  const panel = make('div', { id: 'rhythmPanel', hidden: true });
  document.head.append(make('style', { textContent: `
    #rhythmPanel { position: fixed; right: 12px; top: 110px; z-index: 40; width: 440px; overflow-x: hidden; max-height: calc(100vh - 130px); overflow: auto; background: #22262d; border: 1px solid #3a404a; border-radius: 8px; padding: 10px; box-shadow: 0 8px 24px #0009; display: flex; flex-direction: column; gap: 6px; }
    #rhythmPanel[hidden] { display: none; }
    #rhythmPanel .row { display: flex; align-items: center; gap: 6px; }
    #rhythmPanel .row > span:first-child { flex: 0 0 86px; }
    #rhythmPanel input[type=number] { width: 56px; }
    #rhythmPanel .row { flex-wrap: wrap; }
    #rhythmPanel select { flex: 1; min-width: 0; }
    #rhythmPanel small { opacity: .7; }
  ` }));
  document.body.append(panel);

  const row = (label, ...things) => make('div', { className: 'row' }, make('span', { textContent: label }), ...things);
  const number = (of, key, min, max, step, title = '') => {
    const input = make('input', { type: 'number', min, max, step, value: of[key], title });
    input.knobDefault = { vary: 0, density: 0.5, seed: 1, cycle: 4, bars: 2, swing: 0, feel: 0 }[key]; // (a lane's hits and steps have no one default)
    input.onchange = () => { of[key] = Math.min(max, Math.max(min, Number(input.value) || 0)); input.value = of[key]; write(); };
    return input;
  };
  const pick = (key, entries, redraw) => {
    const list = make('select');
    for (const [v, text] of entries) list.add(new Option(text, v));
    list.value = set[key];
    list.onchange = () => { set[key] = key === 'root' ? Number(list.value) : list.value; if (redraw) draw(); write(); };
    return list;
  };

  function draw() {
    const track = rollTrack(), mode = set.mode;
    const lanes = mode === 'euclid' || mode === 'polymeter' || mode === 'polyrhythm';
    panel.replaceChildren(
      row('Rhythm generator', make('span', { style: 'flex:1' }), make('button', { textContent: 'Close', onclick: () => { panel.hidden = true; } })),
      row('Kind', pick('mode', [['style', 'Known rhythms'], ['euclid', 'Euclidean'], ['polyrhythm', 'Polyrhythm'], ['polymeter', 'Polymeter'], ['random', 'Random']], true)),
      row('', make('button', { textContent: '🎲 Randomise', title: 'A new variation (of the chosen rhythm, for known ones)', onclick: () => { Object.assign(set, Rhythm.randomise(set.mode)); draw(); write(); } }),
        make('button', { textContent: 'Write notes', title: 'Replaces the notes on this track', onclick: write })),
      ...(mode === 'style' ? [row('Rhythm', pick('style', Object.keys(Rhythm.STYLES).map((s) => [s, s]))), row('Variation', number(set, 'vary', 0, 1, 0.05, 'Changes hats and soft hits here and there'))] : []),
      ...(mode === 'random' ? [row('Density', number(set, 'density', 0.05, 1, 0.05)), row('Seed', number(set, 'seed', 1, 1e9, 1, 'The same seed gives the same rhythm'))] : []),
      ...(mode === 'polyrhythm' ? [row('Cycle', number(set, 'cycle', 1, 16, 1, 'Beats in which every voice comes round once'), make('small', { textContent: 'beats' })), make('small', { textContent: 'How many equal hits each voice has in one cycle (3 against 4).' })] : []),
      ...(mode === 'euclid' ? [make('small', { textContent: 'Hits spread evenly over steps of 1/16; turn moves them round.' })] : []),
      ...(mode === 'polymeter' ? [make('small', { textContent: 'Each voice repeats at its own number of 1/16 steps.' })] : []),
      ...(lanes ? Rhythm.VOICES.map((name, i) => row(name,
        number(set.lanes[i], 'hits', 0, 32, 1, 'Hits (0 is silent)'),
        ...(mode === 'polyrhythm' ? [] : [make('small', { textContent: 'of' }), number(set.lanes[i], 'steps', 1, 32, 1, 'Steps'),
          make('small', { textContent: 'turn' }), number(set.lanes[i], 'turn', 0, 31, 1, 'Moves the pattern later by this many steps')]))) : []),
      row('Bars', number(set, 'bars', 1, 32, 1)),
      row('Swing', number(set, 'swing', 0, 1, 0.05, 'How late the off sixteenths are')),
      row('Human feel', number(set, 'feel', 0, 1, 0.05, 'Small changes of timing and strength')),
      ...(track && track.instrument !== 'Drum kit' && !sliced(track) ? [
        row('Lowest note', pick('root', Array.from({ length: 49 }, (_, i) => [24 + i, noteName2(24 + i)]))),
        row('Scale', pick('scale', Object.keys(SCALES).map((s) => [s, s])))] : []),
    );
  }

  const open = make('button', { id: 'rhythmOpen', textContent: 'Rhythm generator', title: 'Known drum patterns, Euclidean rhythms, polyrhythms and random ones, written into this track' });
  open.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) draw(); };
  $('rollClear').before(open);
})();
