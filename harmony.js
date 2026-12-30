// Chords, scales and movement for the MIDI tools: suggestions, voicings, key changes, progressions
// and the patterns that play held chords. No page needed. Pitch classes are 0 (C) to 11 (B).
'use strict';

const Harmony = (() => {
  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const SCALES = {
    major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
    lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], locrian: [0, 1, 3, 5, 6, 8, 10],
    'harmonic minor': [0, 2, 3, 5, 7, 8, 11], 'melodic minor': [0, 2, 3, 5, 7, 9, 11],
  };
  const TYPES = {
    maj: ['', [0, 4, 7]], min: ['m', [0, 3, 7]], dim: ['dim', [0, 3, 6]], aug: ['aug', [0, 4, 8]], sus2: ['sus2', [0, 2, 7]], sus4: ['sus4', [0, 5, 7]],
    6: ['6', [0, 4, 7, 9]], m6: ['m6', [0, 3, 7, 9]], 7: ['7', [0, 4, 7, 10]], maj7: ['maj7', [0, 4, 7, 11]], m7: ['m7', [0, 3, 7, 10]],
    mMaj7: ['m(maj7)', [0, 3, 7, 11]], m7b5: ['m7b5', [0, 3, 6, 10]], dim7: ['dim7', [0, 3, 6, 9]], add9: ['add9', [0, 4, 7, 14]], madd9: ['m(add9)', [0, 3, 7, 14]],
    9: ['9', [0, 4, 7, 10, 14]], maj9: ['maj9', [0, 4, 7, 11, 14]], m9: ['m9', [0, 3, 7, 10, 14]], '7sus4': ['7sus4', [0, 5, 7, 10]],
    11: ['11', [0, 7, 10, 14, 17]], m11: ['m11', [0, 3, 7, 10, 14, 17]], 13: ['13', [0, 4, 10, 14, 21]], '7b9': ['7b9', [0, 4, 7, 10, 13]], '7#9': ['7#9', [0, 4, 7, 10, 15]],
  };
  const mod = (n) => ((n % 12) + 12) % 12;
  const chord = (root, type = 'maj') => ({ root: mod(root), type });
  const name = (c) => NAMES[c.root] + TYPES[c.type][0];
  const pcs = (c) => TYPES[c.type][1].map((i) => mod(c.root + i));
  const scalePcs = (key, mode) => SCALES[mode].map((i) => mod(key + i));
  const inScale = (c, key, mode) => { const s = scalePcs(key, mode); return pcs(c).every((p) => s.includes(p)); };
  const same = (a, b) => a.root === b.root && a.type === b.type;

  // The chord with exactly these pitch classes, preferring the one whose root is `bass`; or null.
  function identify(notes, bass) {
    const want = [...new Set(notes.map(mod))].sort((a, b) => a - b).join();
    const roots = [...new Set([...(bass === undefined ? [] : [mod(bass)]), ...notes.map(mod)])];
    for (const root of roots) {
      for (const type of Object.keys(TYPES)) if ([...new Set(pcs({ root, type }))].sort((a, b) => a - b).join() === want) return { root, type };
    }
    return null;
  }

  // The chord on each step of a scale, as triads or with sevenths.
  function diatonic(key, mode, sevenths) {
    const s = scalePcs(key, mode);
    return s.map((root, i) => identify([0, 2, 4, ...(sevenths ? [6] : [])].map((k) => s[(i + k) % 7]), root)).filter(Boolean);
  }

  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  // 'bVII', 'ii7', 'V7', 'Imaj7', 'iv', 'vii°' in a key. Degrees count from the major scale.
  function roman(text, key) {
    const m = /^([b#]?)(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)(.*)$/.exec(text);
    if (!m) throw new Error(`Not a chord numeral: ${text}`);
    const [, sign, numeral, rest] = m;
    const root = key + SCALES.major[ROMAN.indexOf(numeral.toUpperCase())] + (sign === 'b' ? -1 : sign === '#' ? 1 : 0);
    const minor = numeral === numeral.toLowerCase();
    const type = rest === '' ? (minor ? 'min' : 'maj')
      : rest === '°' ? 'dim' : rest === '°7' ? 'dim7' : rest === 'ø7' ? 'm7b5' : rest === '+' ? 'aug'
        : minor && rest === '7' ? 'm7' : minor && rest === '9' ? 'm9' : minor && rest === '6' ? 'm6' : minor && rest === '11' ? 'm11' : minor && rest === 'add9' ? 'madd9'
          : TYPES[rest] ? rest : null;
    if (!type) throw new Error(`Not a chord numeral: ${text}`);
    return chord(root, type);
  }
  const numeralOf = (c, key) => {
    const off = mod(c.root - key), major = SCALES.major;
    let degree = major.indexOf(off), sign = '';
    if (degree < 0) { degree = major.indexOf(mod(off + 1)); sign = 'b'; }
    const low = TYPES[c.type][1].includes(3);
    const suffix = TYPES[c.type][0].replace(/^m(?!aj)/, '');
    return sign + (low ? ROMAN[degree].toLowerCase() : ROMAN[degree]) + suffix;
  };

  // ------------------------------------------------------------------ voicings

  const VOICINGS = ['close', 'open', 'drop 2', 'drop 3', 'drop 2 and 4', 'guitar', 'with bass', 'rootless'];
  function voicing(c, { octave = 4, inversion = 0, style = 'close' } = {}) {
    const base = 12 * (octave + 1) + c.root;
    let notes = TYPES[c.type][1].map((i) => base + i).sort((a, b) => a - b);
    for (let i = 0; i < Math.abs(inversion); i++) {
      if (inversion > 0) notes.push(notes.shift() + 12);
      else notes.unshift(notes.pop() - 12);
      notes.sort((a, b) => a - b);
    }
    const drop = (...fromTop) => { const moved = fromTop.filter((k) => k <= notes.length).map((k) => notes[notes.length - k]); notes = notes.map((n) => (moved.includes(n) ? n - 12 : n)); };
    if (style === 'open') notes = notes.map((n, i) => (i % 2 ? n + 12 : n));
    else if (style === 'drop 2') drop(2);
    else if (style === 'drop 3') drop(3);
    else if (style === 'drop 2 and 4') drop(2, 4);
    else if (style === 'with bass') notes = [base - 12, ...notes];
    else if (style === 'rootless') notes = notes.filter((n) => mod(n) !== c.root);
    else if (style === 'guitar') {
      // Six strings from a low E, each taking the next chord note at or above it, the root lowest.
      const tones = pcs(c), low = 40 + mod(c.root - 40);
      notes = [low];
      for (const open of [45, 50, 55, 59, 64]) {
        let n = Math.max(open, notes[notes.length - 1] + 3);
        while (!tones.includes(mod(n))) n++;
        notes.push(n);
      }
    }
    return [...new Set(notes)].sort((a, b) => a - b);
  }

  // Each chord's inversion and octave chosen to move as little as it can from the one before.
  function voiceLead(chords, options = {}) {
    let last = null;
    return chords.map((c) => {
      if (!last) { last = voicing(c, options); return last; }
      let best = null, cost = Infinity;
      for (let octave = (options.octave ?? 4) - 1; octave <= (options.octave ?? 4) + 1; octave++) {
        for (let inversion = -2; inversion <= 3; inversion++) {
          const v = voicing(c, { ...options, octave, inversion });
          const near = (a, b) => a.reduce((n, p) => n + Math.min(...b.map((q) => Math.abs(p - q))), 0);
          const mean = (a) => a.reduce((n, p) => n + p, 0) / a.length;
          const d = near(v, last) + near(last, v) + Math.abs(mean(v) - (12 * ((options.octave ?? 4) + 1) + 6)) * 0.3; // and not drifting away
          if (d < cost) { cost = d; best = v; }
        }
      }
      last = best;
      return best;
    });
  }

  // Negative harmony: every note reflected about the point between the key note and its fifth.
  const negative = (c, key) => identify(pcs(c).map((p) => mod(2 * key + 7 - p)), mod(2 * key + 7 - mod(c.root + (TYPES[c.type][1][2] ?? 7)))) || c;

  // The three Neo-Riemannian moves between major and minor triads.
  function neo(c, move) {
    const minor = TYPES[c.type][1].includes(3);
    if (move === 'P') return chord(c.root, minor ? 'maj' : 'min');
    if (move === 'R') return minor ? chord(c.root + 3, 'maj') : chord(c.root + 9, 'min');
    return minor ? chord(c.root + 8, 'maj') : chord(c.root + 4, 'min'); // L
  }

  // ------------------------------------------------------------------ what could come next

  const major = (key, mode) => SCALES[mode].includes(4);
  function suggest(key, mode, previous, sevenths) {
    const own = diatonic(key, mode, sevenths);
    const at = previous ? scalePcs(key, mode).indexOf(previous.root) : -1;
    // How usual it is to go from one step to another (rows: from), for ordering the suggestions.
    const USUAL = [[1, 5, 3, 9, 8, 7, 1], [3, 1, 2, 2, 9, 1, 5], [2, 4, 1, 7, 2, 9, 1], [8, 5, 2, 1, 9, 4, 1], [9, 2, 2, 6, 1, 8, 1], [3, 8, 3, 9, 7, 1, 1], [9, 1, 5, 1, 2, 2, 1]];
    const diatonicList = own.map((c, i) => ({ chord: c, why: `in ${NAMES[key]} ${mode}`, score: at < 0 ? (i === 0 ? 9 : 5) : USUAL[at][i] }))
      .filter((s) => !previous || !same(s.chord, previous)).sort((a, b) => b.score - a.score);
    const borrowed = [];
    for (const other of ['major', 'minor', 'dorian', 'mixolydian', 'lydian', 'phrygian', 'harmonic minor']) {
      if (other === mode) continue;
      for (const c of diatonic(key, other, sevenths)) {
        if (!inScale(c, key, mode) && !borrowed.some((s) => same(s.chord, c))) borrowed.push({ chord: c, why: `from ${NAMES[key]} ${other}` });
      }
    }
    const adventurous = [];
    const add = (c, why) => {
      if (previous && same(c, previous)) return;
      if (!inScale(c, key, mode) && !adventurous.some((s) => same(s.chord, c)) && !borrowed.slice(0, 8).some((s) => same(s.chord, c))) adventurous.push({ chord: c, why });
    };
    own.slice(1, 6).forEach((c) => add(chord(c.root + 7, '7'), `leads to ${name(c)}`));
    add(chord(key + 1, '7'), 'tritone substitute, leads home');
    if (previous) {
      for (const [m, what] of [['P', 'parallel'], ['L', 'leading-tone exchange'], ['R', 'relative']]) add(neo(previous, m), `${what} move (${m})`);
      for (const step of [3, 4, 8, 9]) add(chord(previous.root + step, major(0, 'major') && TYPES[previous.type][1].includes(3) ? 'min' : 'maj'), 'chromatic mediant');
    }
    add(chord(key + 6, 'dim7'), 'passing diminished');
    return { diatonic: diatonicList, borrowed: borrowed.slice(0, 12), adventurous: adventurous.slice(0, 12) };
  }

  // ------------------------------------------------------------------ changing key

  function pathways(key, mode, toKey, toMode) {
    const home = diatonic(key, mode), there = diatonic(toKey, toMode);
    const tonic = chord(key, major(key, mode) ? 'maj' : 'min'), goal = chord(toKey, major(toKey, toMode) ? 'maj' : 'min'), five = chord(toKey + 7, '7');
    const out = [];
    const add = (title, chords) => out.push({ title, chords });
    const shared = home.filter((c) => there.some((d) => same(c, d)) && !same(c, tonic) && !same(c, goal));
    for (const pivot of shared.slice(0, 2)) add(`Shared chord ${name(pivot)}`, [tonic, pivot, five, goal]);
    add('Straight to its dominant', [tonic, five, goal]);
    add('ii–V into the new key', [tonic, chord(toKey + 2, major(toKey, toMode) ? 'm7' : 'm7b5'), five, goal]);
    // Round the circle of fifths, the short way.
    let steps = mod((toKey - key) * 7);
    if (steps > 6) steps -= 12;
    if (steps) add(`Circle of fifths, ${Math.abs(steps)} step${Math.abs(steps) > 1 ? 's' : ''}`, Array.from({ length: Math.abs(steps) + 1 }, (_, i) => (i === Math.abs(steps) ? goal : chord(key + 7 * i * Math.sign(steps), i ? '7' : tonic.type))));
    const lent = diatonic(toKey, major(toKey, toMode) ? 'minor' : 'major').find((c) => c.root === mod(toKey + 5));
    if (lent) add('Borrowed fourth (modal interchange)', [tonic, lent, five, goal]);
    // The fewest Neo-Riemannian moves.
    const id = (c) => `${c.root}${c.type}`;
    const queue = [[tonic]], seen = new Set([id(tonic)]);
    while (queue.length) {
      const path = queue.shift(), last = path[path.length - 1];
      if (same(last, goal)) { if (path.length > 1) add('Neo-Riemannian moves', path); break; }
      for (const m of ['P', 'L', 'R']) { const next = neo(last, m); if (!seen.has(id(next))) { seen.add(id(next)); queue.push([...path, next]); } }
    }
    return out;
  }

  // ------------------------------------------------------------------ progressions

  // Numerals against the major scale of the key note (so a minor tune writes bIII, bVI, bVII).
  const PROGRESSIONS = {
    'Pop': ['I V vi IV', 'vi IV I V', 'I vi IV V', 'I IV vi V', 'IV I V vi', 'I iii IV V', 'I V IV V', 'vi V IV V', 'I ii IV I', 'IV V iii vi', 'I IV ii V', 'Iadd9 Vsus4 vi7 IVadd9'],
    'Rock': ['I bVII IV I', 'I IV V IV', 'i bVII bVI bVII', 'I bIII IV I', 'vi IV I V', 'I V bVII IV', 'i bVI bIII bVII', 'IV I IV V'],
    'Blues': ['I7 IV7 I7 V7', 'I7 I7 IV7 IV7 I7 I7 V7 IV7 I7 V7', 'i7 iv7 i7 V7', 'I7 IV7 I7 VI7 II7 V7'],
    'Jazz': ['ii7 V7 Imaj7', 'Imaj7 vi7 ii7 V7', 'iii7 VI7 ii7 V7', 'iiø7 V7b9 i6', 'Imaj7 bIIImaj7 bVImaj7 bII7', 'ii9 V13 Imaj9', 'Imaj7 IVmaj7 iii7 vi7', 'iv7 bVII7 Imaj7', '#iv°7 V7 I6', 'ii7 bII7 Imaj7'],
    'Soul and R&B': ['Imaj7 iii7 vi9 IVmaj7', 'IVmaj7 iii7 ii7 Imaj7', 'i9 iv9 i9 V7#9', 'vi9 ii9 V13 Imaj9', 'IVmaj9 III7 vi9 v7', 'Imaj7 IV7 iii7 VI7'],
    'Gospel': ['I I7 IV iv', 'IV V iii vi ii V I', 'I vi ii V7sus4', 'I III7 vi I7 IV'],
    'Lo-fi': ['ii7 V7 Imaj7 vi7', 'IVmaj7 III7 vi7 I7', 'i7 v7 bVImaj7 bIIImaj7', 'Imaj9 iii7 IVmaj9 iv6'],
    'House and techno': ['i7 bVII bVImaj7 bVII', 'i9 bIIImaj7 iv7 i9', 'i i bVI bVII', 'vi7 iii7 IVmaj7 V'],
    'Trap and hip hop': ['i bVI bIII bVII', 'i iv i V', 'i bII i bVII', 'i bVI V V7'],
    'Film': ['i bVI iv V', 'I III IV iv', 'i bII bVII i', 'I bVI bVII I', 'i v bVI bIII iv i iv V', 'I II IV I', 'i III bVII IV'],
    'Folk and country': ['I IV I V', 'I V I IV V I', 'I IV V I', 'I ii IV V'],
    'Latin': ['i iv V i', 'i bVII bVI V', 'ii7 V7 Imaj7 VI7', 'Imaj7 II7 ii7 V7'],
    'Modes': ['i IV i IV', 'i bII i bII', 'I II I II', 'I bVII I bVII', 'i bIII IV i'],
    'Classical': ['I IV V I', 'I V vi iii IV I IV V', 'i iv V i', 'I vi ii V', 'i bVI iv V7'],
    'Ambient': ['Imaj9 IVmaj9', 'Isus2 vi7 IVadd9 Vsus4', 'iadd9 bVImaj7', 'Imaj7 bVIImaj7'],
  };
  const progression = (text, key) => text.split(' ').map((t) => roman(t, key));

  // ------------------------------------------------------------------ motions

  const random = (seed) => () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Rhythms, a sixteenth a letter: x plays, - holds what was played, . rests.
  const RHYTHMS = {
    'Straight 16ths': 'xxxxxxxxxxxxxxxx', 'Straight 8ths': 'x-x-x-x-x-x-x-x-', 'Quarters': 'x---x---x---x---', 'Offbeats': '..x-..x-..x-..x-',
    'Gallop': 'x-xxx-xxx-xxx-xx', 'Reverse gallop': 'xxx-xxx-xxx-xxx-', 'Tresillo': 'x--x--x-x--x--x-', 'Dotted': 'x--x--x--x--x-x-',
    'Charleston': 'x--x----x--x----', 'Anticipated': 'x-----x---x---x-', 'Bounce': 'x.x..x.x.x..x.x.', 'Syncopated': 'x-.x-.x-.xx-.x-.',
    'Sparse': 'x-------..x-----', 'Push': 'x--x-x--x--x-x--', 'Reggae skank': '..x...x...x...x.', 'Disco chug': 'x.xxx.xxx.xxx.xx',
    'Clave': 'x--x--x---x-x---', 'Long': 'x---------------', 'Two and four': '....x---....x---', 'Waltz feel': 'x---x-x-x---x-x-',
  };
  // The order an arpeggio walks a chord of n notes (positions; n and up are an octave higher).
  const ORDERS = {
    'up': (n) => [...Array(n).keys()], 'down': (n) => [...Array(n).keys()].reverse(), 'up and down': (n) => [...Array(n).keys(), ...[...Array(n).keys()].slice(1, -1).reverse()],
    'down and up': (n) => [...[...Array(n).keys()].reverse(), ...[...Array(n).keys()].slice(1, -1)], 'outside in': (n) => [...Array(n).keys()].map((i) => (i % 2 ? n - 1 - (i >> 1) : i >> 1)),
    'inside out': (n) => [...Array(n).keys()].map((i) => (i % 2 ? n - 1 - (i >> 1) : i >> 1)).reverse(), 'thumb': (n) => [...Array(n - 1).keys()].flatMap((i) => [0, i + 1]),
    'pinky': (n) => [...Array(n - 1).keys()].flatMap((i) => [n - 1, i]), 'two octaves': (n) => [...Array(2 * n).keys()], 'skipping': (n) => [0, 2, 1, 3, 2, 4, 3, 5].map((i) => i),
  };
  const KINDS = ['Strum', 'Arpeggio', 'Rhythm', 'Bass and chord', 'Ostinato', 'Melody'];
  const CELLS = { 'root and fifth': [0, 2, 0, 2], 'rocking': [0, 1, 2, 1], 'climb': [0, 1, 2, 3], 'turn': [2, 3, 2, 1], 'alberti': [0, 2, 1, 2], 'octaves': [0, 3, 0, 3], 'pedal': [0, 3, 0, 2], 'fall': [3, 2, 1, 0] };
  const CONTOURS = ['rising', 'falling', 'arch', 'wandering', 'leaping', 'still'];
  // Every motion there is: a kind, a rhythm and a shape.
  const SHAPES = {
    'Strum': ['down', 'up', 'alternating'], 'Arpeggio': Object.keys(ORDERS), 'Rhythm': ['block', 'top notes', 'spread'],
    'Bass and chord': ['root bass', 'walking bass', 'octave bass'], 'Ostinato': Object.keys(CELLS), 'Melody': CONTOURS,
  };
  const countMotions = () => KINDS.reduce((n, kind) => n + SHAPES[kind].length * Object.keys(RHYTHMS).length, 0);

  // Notes that sound together, as the chords a motion plays.
  function chordsIn(notes) {
    const out = [];
    for (const n of [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
      const last = out[out.length - 1];
      if (last && Math.abs(n.start - last.start) < 0.1) { last.pitches.push(n.pitch); last.end = Math.max(last.end, n.start + n.length); }
      else out.push({ start: n.start, end: n.start + n.length, pitches: [n.pitch], velocity: n.velocity ?? 0.8 });
    }
    out.forEach((c, i) => { if (out[i + 1]) c.end = Math.min(c.end, out[i + 1].start); c.pitches = [...new Set(c.pitches)].sort((a, b) => a - b); });
    return out;
  }

  // The notes as `o` has them played: { kind, rhythm, shape, swing, density, quantize, rate, key, mode, seed }.
  function motion(notes, o) {
    if (!o || !o.kind || o.on === false) return notes;
    const rhythm = RHYTHMS[o.rhythm] || RHYTHMS['Straight 8ths'], step = 0.25 / (o.rate || 1), rnd = random(o.seed || 1);
    const density = o.density ?? 1, out = [], scale = scalePcs(o.key || 0, o.mode || 'major');
    let melodyAt = null;
    for (const c of chordsIn(notes)) {
      const p = c.pitches, n = p.length, long = c.end - c.start, degree = (i) => p[((i % n) + n) % n] + 12 * Math.floor(i / n);
      let walk = 0, strums = 0;
      // The rhythm's hits within this chord, each as long as its holds.
      for (let s = 0; s * step < long - 1e-6; s++) {
        if (rhythm[s % rhythm.length] !== 'x') continue;
        let hold = 1;
        while (rhythm[(s + hold) % rhythm.length] === '-' && hold < rhythm.length) hold++;
        const strong = s % 4 === 0;
        if (s && rnd() > density * (strong ? 1.5 : 1)) continue;
        const at = c.start + s * step, length = Math.min(hold * step * 0.95, c.end - at), velocity = Math.min(1, c.velocity * (strong ? 1.1 : 0.85));
        const add = (pitch, late = 0, len = length, vel = velocity) => { if (len > late + 0.01) out.push({ pitch, start: at + late, length: len - late, velocity: vel }); };
        if (o.kind === 'Strum') {
          const up = o.shape === 'up' || (o.shape === 'alternating' && strums % 2 === 1);
          (up ? [...p].reverse() : p).forEach((pitch, i) => add(pitch, i * 0.035));
          strums++;
        } else if (o.kind === 'Arpeggio') {
          const order = (ORDERS[o.shape] || ORDERS.up)(Math.max(2, n));
          add(degree(order[walk % order.length]));
          walk++;
        } else if (o.kind === 'Rhythm') {
          const some = o.shape === 'top notes' && !strong ? p.slice(1) : o.shape === 'spread' && !strong ? p.filter((_, i) => i % 2 === walk % 2) : p;
          some.forEach((pitch) => add(pitch));
          walk++;
        } else if (o.kind === 'Bass and chord') {
          if (strong) add(p[0] - 12 + (o.shape === 'walking bass' ? [0, p[1 % n] - p[0], p[2 % n] - p[0], p[1 % n] - p[0]][walk % 4] : o.shape === 'octave bass' ? 12 * (walk % 2) : 0));
          else p.forEach((pitch) => add(pitch));
          if (strong) walk++;
        } else if (o.kind === 'Ostinato') {
          const cell = CELLS[o.shape] || CELLS.rocking;
          add(degree(cell[walk % cell.length]));
          walk++;
        } else {
          // A melody above the chord: chord notes on the beat, scale notes between.
          const tones = new Set(p.map(mod));
          const allowed = [];
          for (let q = p[0] + 10; q <= p[0] + 28; q++) if (strong ? tones.has(mod(q)) : scale.includes(mod(q)) || tones.has(mod(q))) allowed.push(q);
          if (!allowed.length) continue;
          const where = (at - notes[0].start) / 8 % 1;
          const lean = o.shape === 'rising' ? 2 : o.shape === 'falling' ? -2 : o.shape === 'arch' ? (where < 0.5 ? 2 : -2) : 0;
          const reach = o.shape === 'leaping' ? 7 : o.shape === 'still' ? 1 : 3;
          const want = (melodyAt ?? p[0] + 16) + lean + (rnd() * 2 - 1) * reach;
          melodyAt = allowed.reduce((best, q) => (Math.abs(q - want) < Math.abs(best - want) ? q : best));
          add(melodyAt);
          if (melodyAt > p[0] + 26) melodyAt = p[0] + 16;
          if (melodyAt < p[0] + 12) melodyAt = p[0] + 19;
        }
      }
    }
    const swing = o.swing || 0, grid = o.quantize || 0;
    for (const note of out) {
      if (grid) note.start = Math.round(note.start / grid) * grid;
      const s = note.start / step;
      if (swing && Math.abs(s - Math.round(s)) < 1e-6 && Math.round(s) % 2) note.start += (swing * step) / 3;
    }
    return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  }

  // ------------------------------------------------------------------ keys lock

  // The nearest pitch (downwards when two are as near) whose class is allowed.
  function snap(pitch, allowed) {
    for (let d = 0; d < 7; d++) {
      if (allowed.includes(mod(pitch - d))) return pitch - d;
      if (allowed.includes(mod(pitch + d))) return pitch + d;
    }
    return pitch;
  }
  // The scale that goes with a chord: the key's own if the chord is in it, else one built on the chord.
  function chordScale(c, key, mode) {
    if (inScale(c, key, mode)) return scalePcs(key, mode);
    const has = TYPES[c.type][1].map(mod);
    const own = has.includes(6) && has.includes(3) ? 'locrian' : has.includes(3) ? 'dorian' : has.includes(10) ? 'mixolydian' : 'major';
    return [...new Set([...scalePcs(c.root, own).filter((p) => !pcs(c).some((q) => mod(q - p) === 1 || mod(p - q) === 1) || pcs(c).includes(p)), ...pcs(c)])];
  }

  return { NAMES, SCALES, TYPES, VOICINGS, PROGRESSIONS, RHYTHMS, SHAPES, KINDS, chord, name, pcs, scalePcs, inScale, identify, diatonic, roman, numeralOf, voicing, voiceLead,
    negative, neo, suggest, pathways, progression, motion, chordsIn, countMotions, snap, chordScale };
})();

if (typeof module !== 'undefined') module.exports = Harmony;
