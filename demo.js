// Made-up drum hits, for trying the page without your own audio and for the tests.
(function (root) {
  'use strict';

  // A chain of all-pass filters: same frequencies and levels, smeared timing.
  function smear(x, a, stages) {
    let out = Float32Array.from(x);
    for (let s = 0; s < stages; s++) {
      let x1 = 0, y1 = 0;
      for (let i = 0; i < out.length; i++) {
        const y = -a * out[i] + x1 + a * y1;
        x1 = out[i];
        y1 = y;
        out[i] = y;
      }
    }
    return out;
  }

  // A repeatable random number for each (kind of sound, hit number): the same every time the
  // demo loads, whatever order they are asked for in. Returns seconds within +/- `spread`.
  function jitter(seed, spread) {
    const kinds = { drum: 1, bass: 2, clap: 3, cymbal: 4 };
    return (kind, i) => {
      let h = (Math.imul(seed, 374761393) + Math.imul(kinds[kind], 668265263) + Math.imul(i + 1, 2246822519)) >>> 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
      return (((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1) * spread;
    };
  }
  const none = () => 0;

  // Kick and snare, alternating every half second. `shift(kind, n)` moves hit n off the beat.
  // `only` ('kick' or 'snare') keeps just that drum, the rest of the sound exactly as it was.
  function drums(sr, seconds = 4, shift = none, only) {
    const x = new Float32Array(sr * seconds);
    let seed = 1;
    const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    for (let hit = 0; hit < seconds * 2; hit++) {
      const start = Math.max(0, Math.round((hit * 0.5 + 0.1 + shift('drum', hit)) * sr));
      let phase = 0;
      for (let i = 0; i < 0.3 * sr && start + i < x.length; i++) {
        const t = i / sr;
        const kick = hit % 2 === 0, keep = !only || (only === 'kick') === kick;
        if (kick) {
          phase += (2 * Math.PI * (50 + 150 * Math.exp(-t * 40))) / sr;
          const v = 0.6 * Math.sin(phase) * Math.exp(-t * 14) + 0.25 * noise() * Math.exp(-t * 600);
          if (keep) x[start + i] += v;
        } else {
          const v = 0.35 * noise() * Math.exp(-t * 30) + 0.2 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25);
          if (keep) x[start + i] += v;
        }
      }
    }
    return x;
  }

  // A plucked bass guitar playing E, E, G, A, one note a beat under the drums: harmonics of the
  // note with the upper ones dying first, and a short pluck at the start.
  function bass(sr, seconds = 4, shift = none) {
    const x = new Float32Array(sr * seconds);
    const notes = [41.2, 41.2, 49, 55]; // E1, E1, G1, A1
    for (let n = 0; n < seconds * 2; n++) {
      const f = notes[n % notes.length], start = Math.max(0, Math.round((n * 0.5 + 0.1 + shift('bass', n)) * sr));
      for (let i = 0; i < 0.46 * sr && start + i < x.length; i++) {
        const t = i / sr;
        let v = 0;
        for (let h = 1; h <= 8; h++) v += (Math.sin(2 * Math.PI * f * h * t) / h) * Math.exp(-t * (3 + 5 * h));
        const attack = Math.min(1, t / 0.004), release = Math.min(1, (0.46 - t) / 0.03);
        x[start + i] += 0.5 * v * attack * release;
      }
    }
    return x;
  }

  // Hand claps layered on the snare: a few quick bursts of mid-range noise, then a short tail.
  function claps(sr, seconds = 4, shift = none) {
    const x = new Float32Array(sr * seconds);
    let seed = 7;
    const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    const pole = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / sr);
    for (let k = 0; k < seconds; k++) {
      // On the snare (every second hit, from 0.6 s), a few ms either side of it.
      const start = Math.max(0, Math.round((0.6 + k + shift('drum', 2 * k + 1) + 0.3 * shift('clap', k)) * sr));
      let a = 0, b = 0; // two one-pole filters; their difference is a band around 1 to 2 kHz
      for (let i = 0; i < 0.2 * sr && start + i < x.length; i++) {
        const t = i / sr;
        const n = noise();
        a += pole(3200) * (n - a);
        b += pole(700) * (n - b);
        // Four bursts about 9 ms apart, the last one ringing on.
        let env = 0;
        for (let j = 0; j < 3; j++) if (t >= j * 0.009) env += Math.exp(-(t - j * 0.009) * 450);
        if (t >= 0.027) env += Math.exp(-(t - 0.027) * 35);
        x[start + i] += 1.6 * (a - b) * env * 0.55;
      }
    }
    return x;
  }

  // A crash cymbal: a bright wash of noise that dies away, over a set of ringing resonances that last
  // longer. Take the noise away and what is left is the resonances: a bell.
  const CYMBAL_PARTIALS = [3300, 4750, 5600, 7100, 8800, 10300];
  function cymbal(sr, seconds = 4, shift = none) {
    const x = new Float32Array(sr * seconds);
    let seed = 99;
    const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    for (let k = 0; k < Math.floor(seconds / 2); k++) {
      const start = Math.max(0, Math.round((0.1 + 2 * k + shift('cymbal', k)) * sr));
      let low = 0;
      const pole = 1 - Math.exp((-2 * Math.PI * 2500) / sr);
      for (let i = 0; start + i < x.length && i < 1.8 * sr; i++) {
        const t = i / sr, n = noise();
        low += pole * (n - low);
        const wash = (n - low) * 0.4 * Math.min(1, t / 0.001) * Math.exp(-t * 0.8);
        let rings = 0;
        CYMBAL_PARTIALS.forEach((f, j) => { rings += 0.05 * Math.sin(2 * Math.PI * f * t + j) * Math.exp(-t * (0.5 + 0.1 * j)); });
        x[start + i] += wash + rings;
      }
    }
    return x;
  }

  // The drums and claps, with the bass amp bleeding into the same microphone.
  function band(sr, shift = none, wash = 1) {
    const d = drums(sr, 4, shift), b = bass(sr, 4, shift), c = claps(sr, 4, shift), y = cymbal(sr, 4, shift);
    return Float32Array.from(d, (v, i) => v + 0.7 * b[i] + c[i] + wash * y[i]);
  }

  // Nobody plays exactly on the beat: every hit lands up to 40 ms early or late.
  const feel = jitter(11, 0.04);

  // The same band as a mono mix with softened attacks.
  const single = (sr) => [smear(band(sr, feel), 0.85, 12)];

  // A close mic, and a room mic that is later, upside down, quieter and smeared.
  function pair(sr) {
    const close = band(sr, feel);
    // The room mic hears each hit slightly differently from one beat to the next (up to 2 ms).
    const extra = jitter(23, 0.002);
    const wet = smear(band(sr, (kind, i) => feel(kind, i) + extra(kind, i)), 0.6, 2);
    const late = Math.round(0.0031 * sr);
    const room = new Float32Array(close.length);
    for (let i = late; i < room.length; i++) room[i] = -0.6 * wet[i - late];
    return [[close], [room]];
  }

  // Each sound on its own track, as if every one had its own microphone, then the room mic that
  // hears them all (later, upside down, quieter, smeared). The five add up to the close-mic band.
  function stems(sr) {
    const own = (make) => [Float32Array.from(make())];
    const scaled = (x, k) => x.map((v) => v * k);
    const room = pair(sr)[1];
    return [
      ['Demo kick', own(() => drums(sr, 4, feel, 'kick'))],
      ['Demo snare', own(() => drums(sr, 4, feel, 'snare'))],
      ['Demo bass', own(() => scaled(bass(sr, 4, feel), 0.7))],
      ['Demo claps', own(() => claps(sr, 4, feel))],
      ['Demo cymbal', own(() => cymbal(sr, 4, feel))],
      ['Demo room mic', room],
    ];
  }

  // A drum and bass loop: four bars at 174 BPM as separate tracks. The drums are the two-step break
  // (kick on the 1 and the "and" of 2, snare on 2 and 4, ghost notes between, 8th-note hats with an
  // open hat), and the bass is a reese: three saws a few cents apart, so they beat against each
  // other, through a low-pass that opens and closes, with a sine sub underneath.
  const DNB = { bpm: 174, bars: 4 };
  function dnb(sr) {
    const step = (60 / DNB.bpm) / 4, steps = DNB.bars * 16, n = Math.round(steps * step * sr);
    let seed = 7;
    const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    const track = () => new Float32Array(n);
    const place = (x, at, hit, length) => {
      const start = Math.round(at * step * sr);
      for (let i = 0; i < length * sr && start + i < n; i++) x[start + i] += hit(i / sr);
    };
    const kick = track(), snare = track(), hats = track(), reese = track();
    // Kick: a falling sine and a click. Bar B (every second bar) adds a pick-up kick.
    const kickAt = (bar) => (bar % 2 ? [0, 10, 11] : [0, 10]);
    const snareAt = (bar) => (bar % 2 ? [[4, 1], [12, 1], [14, 0.3], [7, 0.25]] : [[4, 1], [12, 1], [7, 0.3], [15, 0.2]]);
    for (let bar = 0; bar < DNB.bars; bar++) {
      for (const s of kickAt(bar)) {
        let phase = 0;
        place(kick, bar * 16 + s, (t) => {
          phase += (2 * Math.PI * (48 + 170 * Math.exp(-t * 45))) / sr;
          return (s === 11 ? 0.5 : 0.75) * Math.sin(phase) * Math.exp(-t * 11) + 0.2 * noise() * Math.exp(-t * 700);
        }, 0.35);
      }
      for (const [s, level] of snareAt(bar)) {
        place(snare, bar * 16 + s, (t) => level * (0.4 * noise() * Math.exp(-t * 28) + 0.3 * Math.sin(2 * Math.PI * 205 * t) * Math.exp(-t * 30)), 0.25);
      }
      for (let s = 0; s < 16; s += 2) {
        const open = s === 14, level = s % 4 === 2 ? 0.16 : 0.1;
        let last = 0;
        place(hats, bar * 16 + s, () => {
          const v = noise(), high = v - last; // the difference of noise is its high end
          last = v;
          return high * (open ? 0.14 : level);
        }, open ? 0.22 : 0.06);
        // The decay is applied after, as the sound is rendered in place.
      }
    }
    // Hats: shape each hit with its own decay (closed are short, the open one rings).
    for (let bar = 0; bar < DNB.bars; bar++) {
      for (let s = 0; s < 16; s += 2) {
        const start = Math.round((bar * 16 + s) * step * sr), open = s === 14, rate = open ? 14 : 70;
        for (let i = 0; i < (open ? 0.22 : 0.06) * sr && start + i < n; i++) hats[start + i] *= Math.exp(-(i / sr) * rate);
      }
    }
    // Reese: [first step, steps held, pitch in Hz].
    const notes = [[0, 10, 43.65], [10, 6, 51.91], [16, 8, 43.65], [24, 8, 49], [32, 10, 43.65], [42, 6, 58.27], [48, 8, 43.65], [56, 8, 38.89]];
    const cents = [-13, 0, 13], phases = [0, 0.33, 0.66];
    let pitch = notes[0][2], low = 0, band = 0, gate = 0;
    const subPhase = { v: 0 };
    for (let i = 0; i < n; i++) {
      const at = i / (step * sr), note = notes.find(([first, held]) => at >= first && at < first + held);
      gate += ((note ? 1 : 0) - gate) * (note ? 0.01 : 0.002);
      if (note) pitch += (note[2] - pitch) * 0.0015; // a short glide between notes
      // The filter opens and closes about once a bar, with the notes' own pulse on top.
      const t = i / sr, cutoff = 160 + 520 * (0.5 + 0.5 * Math.sin(2 * Math.PI * (t / (step * 16)) - 1.2)) ** 1.5;
      let saws = 0;
      for (let o = 0; o < 3; o++) {
        phases[o] = (phases[o] + (pitch * 2 ** (cents[o] / 1200)) / sr) % 1;
        saws += phases[o] * 2 - 1;
      }
      const f = 2 * Math.sin((Math.PI * cutoff) / sr);
      low += f * band;
      const high = saws / 3 - low - 0.85 * band;
      band += f * high;
      subPhase.v = (subPhase.v + pitch / sr) % 1;
      reese[i] = gate * (Math.tanh(2.4 * low) * 0.55 + 0.3 * Math.sin(2 * Math.PI * subPhase.v));
    }
    return [['DnB kick', [kick]], ['DnB snare', [snare]], ['DnB hats', [hats]], ['DnB reese bass', [reese]]];
  }

  // A made-up piano playing chords with a tune over them, for trying "Break into notes".
  // Each note is a stack of slightly stretched harmonics, the high ones dying away sooner.
  const PIANO = { bpm: 100, tune: [67, 69, 72, 71, 67, 64, 65, 62, 64, 67, 69, 72, 74, 72, 71, 67], chords: [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]] };
  function piano(sr) {
    const beat = 60 / PIANO.bpm, bars = 8, out = new Float32Array(Math.round(sr * beat * 4 * bars + sr * 2));
    const note = (midi, t0, hold, vel) => {
      const f = 440 * 2 ** ((midi - 69) / 12), base = 2.8 * (261 / f) ** 0.45, n = Math.round(sr * Math.min(hold + 0.25, base * 2));
      const from = Math.round(t0 * sr), B = 0.0003;
      for (let h = 1; h <= 24; h++) {
        const fh = f * h * Math.sqrt(1 + B * h * h);
        if (fh > sr * 0.45) break;
        const amp = (vel * (h === 1 ? 0.9 : 1)) / h ** 1.15, tau = base / (1 + 0.45 * h), w = (2 * Math.PI * fh) / sr, ph = (h * 1.7 + midi) % 6.28;
        // A turning pair of numbers (a sine and a cosine) and a falling level, one multiply each per sample.
        const cw = Math.cos(w), sw = Math.sin(w), fall = Math.exp(-1 / (tau * sr)), rise = 1 / (0.004 * sr), cut = Math.round(hold * sr), gone = Math.round(0.25 * sr);
        let sn = Math.sin(ph), cs = Math.cos(ph), level = amp;
        for (let i = 0; i < n && from + i < out.length; i++) {
          const release = i > cut ? Math.max(0, 1 - (i - cut) / gone) : 1;
          out[from + i] += level * sn * Math.min(1, i * rise) * release;
          const sn2 = sn * cw + cs * sw;
          cs = cs * cw - sn * sw;
          sn = sn2;
          level *= fall;
        }
      }
    };
    // Four bars of a tune, one note on its own at a time, then four bars of chords of three notes.
    PIANO.tune.forEach((m, i) => note(m, i * beat, beat - 0.05, 0.1));
    PIANO.chords.forEach((chord, c) => chord.forEach((m, k) => note(m, (16 + c * 4) * beat + k * 0.012, 4 * beat - 0.1, 0.08)));
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < out.length; i++) out[i] *= 0.7 / peak;
    return [['Demo piano', [out]]]; // a track's audio is a list of channels
  }

  // Six kits of drum designer sounds, one sound on each of a sampler's sixteen pads, each kit with
  // a two-bar pattern: [pad, the sixteenth steps it is hit on].
  const PAD_KITS = [
    { name: 'Acoustic kit', sounds: ['Studio kick', 'Jazz kick', 'Studio snare', 'Room snare', 'Ghost snare', 'Rimshot', 'Cross stick', 'Studio hat', 'Half open hat', 'Studio open hat', 'Studio ride', 'Ride bell', 'Studio crash', 'Rack tom', 'Floor tom', 'Splash'],
      pattern: [[0, [0, 10, 16, 23, 26]], [2, [4, 12, 20, 28]], [4, [7, 15, 25]], [7, [0, 2, 4, 6, 8, 10, 12, 16, 18, 20, 22, 24, 26, 28]], [9, [14]], [13, [30]], [14, [31]], [12, [0]]] },
    { name: '808 kit', sounds: ['808 kick', '808 long kick', '808 snare', '808 clap', '808 rim', '808 hat', '808 open hat', '808 cymbal', '808 cowbell', '808 clave', '808 maracas', '808 low tom', '808 high tom', '808 conga', 'Sub drop', 'Trap hat'],
      pattern: [[0, [0, 7, 10, 16, 23]], [3, [4, 12, 20, 28]], [5, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26]], [6, [30]], [8, [14, 27]], [13, [29, 31]]] },
    { name: '909 kit', sounds: ['909 kick', '909 snare', '909 clap', '909 closed hat', '909 open hat', '909 ride', '909 crash', '909 tom', 'Techno kick', 'House clap', 'Trap kick', 'Big clap', 'Finger snap', 'Dirty kick', 'Tight snare', 'Punch kick'],
      pattern: [[0, [0, 4, 8, 12, 16, 20, 24, 28]], [2, [4, 12, 20, 28]], [3, [0, 1, 8, 9, 16, 17, 24, 25]], [4, [2, 6, 10, 14, 18, 22, 26, 30]], [1, [31]]] },
    { name: 'Vintage and effects', sounds: ['CR-78 kick', 'CR-78 snare', 'CR-78 hat', 'CR-78 metal beat', '80s kick', '80s gated snare', '80s synth tom', 'Lo-fi kick', 'Lo-fi snare', 'Vinyl hit', 'Zap', 'Laser', 'Blip', 'Noise sweep', 'Brush snare', 'Soft kick'],
      pattern: [[4, [0, 8, 11, 16, 24]], [5, [4, 12, 20, 28]], [2, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]], [6, [29, 30, 31]]] },
    { name: 'Percussion', sounds: ['Shaker', 'Cabasa', 'Tambourine', 'Cowbell', 'Agogo', 'Woodblock', 'Clave', 'Triangle', 'Guiro', 'Vibraslap', 'Castanets', 'Sleigh bells', 'Low bongo', 'High bongo', 'Low conga', 'High conga'],
      pattern: [[0, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]], [6, [0, 3, 6, 10, 12, 16, 19, 22, 26, 28]], [12, [3, 11, 19, 27]], [15, [7, 14, 23, 30]], [2, [4, 12, 20, 28]]] },
    { name: 'Hand drums and world', sounds: ['Djembe bass', 'Djembe slap', 'Cajon bass', 'Cajon slap', 'Tabla', 'Bayan', 'Taiko', 'Frame drum', 'Gong', 'Timbale', 'Deep kick', 'Fat snare', 'Mid tom', 'China', 'Pedal hat', 'Sizzle hat'],
      pattern: [[0, [0, 6, 16, 22]], [1, [4, 10, 12, 20, 28]], [4, [2, 8, 14, 18, 24]], [5, [7, 23]], [6, [0, 30]]] },
  ];

  const api = { PAD_KITS, piano, PIANO, dnb, DNB, smear, jitter, drums, stems, bass, claps, cymbal, CYMBAL_PARTIALS, band, single, pair };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Demo = api;
})(this);
