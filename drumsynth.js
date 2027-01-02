// A drum sound rebuilt as its own little synth. The blocks are chosen for the sound it came from:
//   tone       an oscillator whose pitch follows a drawn curve and whose loudness follows a drawn curve
//   noise      noise through a filter, with its own loudness curve (and clap bursts if it needs them)
//   click      a very short burst for the first instant
//   resonator  a set of ringing modes (a drum shell, a bell, a hat's metal) struck by a short burst
//   shape      a spectral shaper: gains for bands across the spectrum, applied to the whole sound
//   delay, reverb, drive   at the end of the chain
// Each block shows only the controls it has, named for what they do. `fit` listens to a recording,
// builds the blocks it needs, and adjusts them until the two look alike drawn as loudness over time
// and pitch. No page code here.
(function drumSynthModule(root) {
  'use strict';

  const DSP = root.DSP || (typeof require !== 'undefined' ? require('./dsp.js') : null);
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const db = (v) => 10 ** (v / 20);

  // Controls: [key, label, min, max, step, start, unit, log]. `curve` ones are drawn points, [ms, value].
  const BLOCKS = {
    tone: {
      label: 'Tone',
      controls: [
        ['wave', 'Wave (sine, triangle, saw, square)', 0, 3, 1, 0, ''],
        ['freq', 'Settled pitch', 20, 12000, 1, 120, ' Hz', true],
        ['attack', 'Fade in', 0, 50, 0.5, 0, ' ms'],
        ['decay', 'Body decay', 3, 4000, 1, 250, ' ms', true],
        ['level', 'Level', -60, 6, 0.5, -6, ' dB'],
      ],
      curves: [['pitch', 'Pitch curve (semitones above the settled pitch)', -48, 48], ['loud', 'Loudness curve (ms, 0 to 1; replaces the decay)', 0, 1]],
    },
    noise: {
      label: 'Noise',
      controls: [
        ['freq', 'Colour (centre)', 60, 18000, 1, 4000, ' Hz', true],
        ['q', 'Narrowness', 0.3, 30, 0.1, 1, '', true],
        ['mode', 'Filter (low, band, high)', 0, 2, 1, 1, ''],
        ['attack', 'Fade in', 0, 100, 0.5, 0, ' ms'],
        ['decay', 'Tail', 3, 4000, 1, 150, ' ms', true],
        ['bursts', 'Clap bursts', 0, 6, 1, 0, ''],
        ['level', 'Level', -60, 6, 0.5, -6, ' dB'],
      ],
      curves: [['sweep', 'Colour curve (octaves from the centre)', -4, 4]],
    },
    click: {
      label: 'Click',
      controls: [['freq', 'Tone', 200, 12000, 1, 3000, ' Hz', true], ['decay', 'Length', 0.3, 30, 0.1, 3, ' ms', true], ['level', 'Level', -60, 6, 0.5, -10, ' dB']],
      curves: [],
    },
    resonator: {
      label: 'Resonator',
      controls: [
        ['freq', 'Lowest mode', 40, 12000, 1, 300, ' Hz', true],
        ['spread', 'Mode spacing (1 = harmonic)', 1, 4, 0.01, 1.6, '', true],
        ['modes', 'Number of modes', 1, 10, 1, 4, ''],
        ['damp', 'Higher modes die faster', 0, 3, 0.05, 1, ''],
        ['decay', 'Ring', 5, 4000, 1, 300, ' ms', true],
        ['strike', 'Strike (noise vs click)', 0, 1, 0.01, 0.5, ''],
        ['level', 'Level', -60, 6, 0.5, -10, ' dB'],
      ],
      curves: [],
    },
    shape: { label: 'Spectral shape', controls: [], curves: [['gains', 'Gain by frequency (Hz, dB)', -24, 24]] },
    delay: { label: 'Delay', controls: [['time', 'Time', 1, 600, 1, 90, ' ms', true], ['feedback', 'Feedback', 0, 0.95, 0.01, 0.3, ''], ['mix', 'Mix', 0, 1, 0.01, 0.25, '']], curves: [] },
    reverb: { label: 'Reverb', controls: [['size', 'Room size', 0.1, 1, 0.01, 0.4, ''], ['damp', 'Dullness', 0, 1, 0.01, 0.5, ''], ['mix', 'Mix', 0, 1, 0.01, 0.15, '']], curves: [] },
    drive: { label: 'Drive', controls: [['amount', 'Distortion', 0, 1, 0.01, 0.2, '']], curves: [] },
  };
  const spec = (type, key) => BLOCKS[type].controls.find((c) => c[0] === key);
  const newBlock = (type, values = {}) => ({ type, ...Object.fromEntries(BLOCKS[type].controls.map((c) => [c[0], c[5]])), ...(type === 'tone' ? { pitch: [[0, 0]], loud: null } : type === 'noise' ? { sweep: null } : type === 'shape' ? { gains: [[100, 0], [1000, 0], [8000, 0]] } : {}), ...values });

  const PRESETS = {
    Kick: () => ({ blocks: [newBlock('tone', { freq: 50, decay: 380, level: -3, pitch: [[0, 30], [4, 15], [12, 6], [30, 1], [60, 0]] }), newBlock('click', { freq: 2500, decay: 2, level: -16 })], level: 0 }),
    Snare: () => ({ blocks: [newBlock('tone', { wave: 1, freq: 190, decay: 110, level: -10, pitch: [[0, 8], [20, 0]] }), newBlock('noise', { freq: 4500, q: 0.8, decay: 190, level: -5 })], level: 0 }),
    'Closed hat': () => ({ blocks: [newBlock('resonator', { freq: 800, spread: 2.6, modes: 6, decay: 50, strike: 0.7, level: -14 }), newBlock('noise', { freq: 8000, mode: 2, q: 1.2, decay: 45, level: -8 })], level: 0 }),
    Clap: () => ({ blocks: [newBlock('noise', { freq: 1800, q: 1.6, bursts: 3, decay: 240, level: -4 }), newBlock('reverb', { size: 0.3, mix: 0.12 })], level: 0 }),
    Tom: () => ({ blocks: [newBlock('tone', { freq: 110, decay: 420, level: -4, pitch: [[0, 14], [25, 4], [80, 0]] })], level: 0 }),
    Bell: () => ({ blocks: [newBlock('resonator', { freq: 700, spread: 1.5, modes: 5, decay: 900, strike: 0.2, level: -8 }), newBlock('delay', { time: 150, feedback: 0.3, mix: 0.2 })], level: 0 }),
  };
  // More sounds, written shortly. T: a tone, N: noise (mode 0 low, 1 band, 2 high), C: a click,
  // R: ringing modes, V: a room, X: distortion.
  const T = (freq, decay, level, pitch = [[0, 0]], wave = 0, attack = 0) => newBlock('tone', { freq, decay, level, pitch, wave, attack });
  const N = (freq, mode, q, decay, level, bursts = 0, attack = 0) => newBlock('noise', { freq, mode, q, decay, level, bursts, attack });
  const C = (freq, decay, level) => newBlock('click', { freq, decay, level });
  const R = (freq, spread, modes, decay, strike, level) => newBlock('resonator', { freq, spread, modes, decay, strike, level });
  const V = (size, mix) => newBlock('reverb', { size, mix });
  const X = (amount) => newBlock('drive', { amount });
  const MORE = {
    'Deep kick': [T(42, 600, -3, [[0, 24], [8, 8], [40, 0]]), C(1500, 1.5, -22)],
    'Punch kick': [T(60, 220, -3, [[0, 36], [6, 12], [25, 0]]), C(3500, 3, -10), X(0.15)],
    '808 kick': [T(48, 1400, -4, [[0, 19], [15, 3], [60, 0]]), C(2000, 1, -24)],
    'Dirty kick': [T(55, 420, -4, [[0, 30], [10, 9], [50, 0]]), N(900, 0, 1, 40, -14), X(0.55)],
    'Soft kick': [T(58, 260, -5, [[0, 12], [20, 0]], 0, 2), N(300, 0, 0.8, 60, -18)],
    'Tight snare': [T(220, 70, -9, [[0, 7], [12, 0]], 1), N(6000, 2, 0.7, 110, -7)],
    'Fat snare': [T(160, 180, -7, [[0, 10], [25, 0]], 1), N(2200, 1, 0.7, 260, -5), V(0.25, 0.1)],
    '808 snare': [T(180, 130, -8), T(330, 90, -12), N(5000, 2, 0.6, 180, -8)],
    'Brush snare': [N(3200, 1, 0.5, 320, -8, 0, 25), N(8000, 2, 0.7, 180, -14, 0, 10)],
    'Rimshot': [R(420, 2.3, 4, 45, 0.15, -4), C(4200, 2, -8)],
    'Cross stick': [R(820, 1.9, 3, 35, 0.3, -6), C(2500, 1.2, -12)],
    'Finger snap': [N(2400, 1, 3.5, 55, -4, 2), C(3200, 1.5, -12)],
    'Big clap': [N(1400, 1, 1.2, 320, -4, 4), V(0.55, 0.25)],
    'Tight hat': [N(10000, 2, 0.8, 25, -9), R(5200, 1.34, 6, 20, 0.8, -18)],
    'Pedal hat': [N(7000, 2, 1, 70, -11), C(5000, 3, -18)],
    '808 hat': [R(3400, 1.21, 8, 60, 0.9, -10), N(9500, 2, 1.2, 50, -12)],
    'Sizzle hat': [R(5600, 1.27, 9, 650, 0.9, -13), N(8800, 2, 0.8, 520, -12)],
    'Crash': [N(5200, 2, 0.5, 1900, -9), R(2300, 1.19, 10, 1800, 0.9, -13), V(0.4, 0.12)],
    'Ride': [R(3100, 1.31, 9, 1500, 0.25, -12), N(9000, 2, 1.5, 600, -20), C(4500, 4, -14)],
    'Ride bell': [R(1150, 1.47, 6, 1600, 0.15, -6), C(5000, 3, -16)],
    'Splash': [N(7500, 2, 0.6, 600, -9), R(4100, 1.23, 8, 500, 0.9, -15)],
    'China': [N(3800, 1, 0.6, 1100, -7), R(1700, 1.11, 10, 1000, 1, -10), X(0.35)],
    'Low tom': [T(80, 520, -4, [[0, 10], [40, 2], [120, 0]]), N(400, 0, 1, 90, -18)],
    'Mid tom': [T(130, 380, -5, [[0, 10], [35, 2], [100, 0]]), N(700, 0, 1, 70, -18)],
    'High tom': [T(190, 290, -5, [[0, 9], [30, 1], [80, 0]]), N(1100, 0, 1, 60, -19)],
    'Low conga': [T(175, 260, -5, [[0, 4], [18, 0]]), R(350, 1.55, 3, 120, 0.4, -14)],
    'High conga': [T(260, 190, -6, [[0, 4], [14, 0]]), R(520, 1.55, 3, 90, 0.4, -14)],
    'Low bongo': [T(330, 130, -6, [[0, 5], [10, 0]]), C(2200, 2, -18)],
    'High bongo': [T(450, 100, -6, [[0, 5], [8, 0]]), C(2800, 2, -18)],
    'Timbale': [R(360, 1.71, 5, 420, 0.5, -5), N(3000, 1, 1, 70, -16)],
    'Cowbell': [T(545, 260, -10, [[0, 0]], 1), T(815, 260, -11, [[0, 0]], 1), C(3000, 2, -16)],
    'Agogo': [R(930, 1.49, 3, 380, 0.1, -6)],
    'Woodblock': [R(880, 2.4, 3, 40, 0.2, -4)],
    'Clave': [R(2500, 2.7, 2, 55, 0.05, -5)],
    'Triangle': [R(4400, 1.42, 6, 1600, 0.1, -10)],
    'Shaker': [N(7000, 2, 1.2, 90, -9, 0, 30)],
    'Cabasa': [N(9000, 1, 1.5, 120, -8, 3)],
    'Tambourine': [R(6200, 1.17, 8, 220, 0.9, -12), N(9500, 2, 1, 160, -12, 3)],
    'Guiro': [N(3600, 1, 4, 160, -7, 6)],
    'Vibraslap': [R(1900, 1.33, 5, 90, 0.6, -10), N(2800, 1, 6, 700, -10, 6)],
    'Zap': [T(90, 180, -6, [[0, 48], [30, 24], [90, 0]])],
    'Laser': [newBlock('tone', { wave: 2, freq: 220, decay: 260, level: -12, pitch: [[0, 36], [160, 0]] })],
    'Blip': [T(1200, 45, -8, [[0, 0]], 1)],
    'Sub drop': [T(32, 2200, -5, [[0, 24], [500, 7], [1500, 0]])],
    'Noise sweep': [newBlock('noise', { freq: 1200, mode: 1, q: 3, attack: 90, decay: 900, level: -8, sweep: [[0, -2], [700, 3]] })],
    'Vinyl hit': [N(1800, 1, 0.6, 90, -10), C(900, 6, -8), X(0.3)],
    // Styled after the classic drum machines: synthesised here, not recordings of them.
    '808 long kick': [T(45, 2600, -4, [[0, 20], [12, 3], [50, 0]]), C(1800, 1, -24)],
    '808 clap': [N(1100, 1, 1.6, 260, -4, 4), V(0.3, 0.12)],
    '808 rim': [R(1700, 2.1, 2, 25, 0.02, 10), C(1700, 2, -10)],
    '808 open hat': [R(3400, 1.21, 8, 520, 0.9, -10), N(9500, 2, 1.2, 420, -12)],
    '808 cymbal': [R(2600, 1.23, 10, 2000, 0.9, -12), N(7000, 2, 0.8, 1500, -13)],
    '808 cowbell': [T(540, 340, -12, [[0, 0]], 2), T(800, 340, -12, [[0, 0]], 2)],
    '808 clave': [T(2500, 40, -6)],
    '808 maracas': [N(8500, 2, 1, 30, -8, 0, 8)],
    '808 low tom': [T(90, 450, -5, [[0, 7], [50, 0]]), N(600, 0, 0.8, 110, -20)],
    '808 high tom': [T(165, 300, -5, [[0, 7], [40, 0]]), N(1200, 0, 0.8, 80, -20)],
    '808 conga': [T(250, 180, -6, [[0, 3], [20, 0]])],
    '909 kick': [T(52, 340, -3, [[0, 36], [5, 14], [20, 4], [55, 0]]), C(4500, 4, -9), N(3000, 0, 0.8, 18, -16), X(0.25)],
    '909 snare': [T(190, 90, -8, [[0, 9], [15, 0]], 1), N(3800, 2, 0.6, 230, -6), N(1500, 1, 1, 120, -12)],
    '909 clap': [N(1300, 1, 1.3, 200, -4, 3), N(3000, 1, 1, 300, -16), V(0.35, 0.15)],
    '909 closed hat': [N(8200, 2, 1.4, 55, -8), R(3900, 1.29, 9, 45, 0.9, -14)],
    '909 open hat': [N(8200, 2, 1.4, 480, -9), R(3900, 1.29, 9, 420, 0.9, -15)],
    '909 ride': [R(2900, 1.17, 10, 1700, 0.6, -10), N(7500, 2, 1.2, 1100, -17), C(3600, 3, -16)],
    '909 crash': [N(6000, 2, 0.5, 1700, -8), R(2800, 1.21, 10, 1500, 0.9, -15)],
    '909 tom': [T(120, 320, -4, [[0, 12], [30, 3], [90, 0]]), N(900, 0, 1, 100, -17)],
    'CR-78 kick': [T(68, 180, -5, [[0, 8], [15, 0]])],
    'CR-78 snare': [T(240, 60, -12), N(4200, 1, 0.8, 90, -8)],
    'CR-78 hat': [N(9000, 1, 3, 45, -8)],
    'CR-78 metal beat': [R(5200, 1.11, 6, 90, 0.2, -4)],
    '80s gated snare': [T(200, 110, -8, [[0, 6], [15, 0]], 1), N(3000, 1, 0.5, 210, -5), V(0.9, 0.6)],
    '80s kick': [T(65, 200, -4, [[0, 28], [8, 0]]), N(2500, 1, 1.5, 12, -10)],
    '80s synth tom': [T(150, 420, -5, [[0, 16], [180, 0]]), N(2000, 1, 0.8, 50, -18)],
    'Lo-fi kick': [T(70, 160, -4, [[0, 20], [20, 0]]), X(0.7)],
    'Lo-fi snare': [T(210, 70, -9, [[0, 0]], 2), N(2600, 1, 0.6, 130, -7), X(0.6)],
    'Trap hat': [N(11000, 2, 2, 18, -8), R(6800, 1.19, 5, 14, 0.9, -16)],
    'Trap kick': [T(38, 1900, -3, [[0, 30], [10, 7], [35, 0]]), X(0.45)],
    'Techno kick': [T(50, 320, -3, [[0, 34], [8, 10], [45, 0]]), X(0.6), V(0.3, 0.08)],
    'House clap': [N(1700, 1, 0.9, 190, -4, 3), V(0.5, 0.2)],
    // Built to sit nearer the real instruments.
    'Studio kick': [T(52, 300, -4, [[0, 22], [6, 8], [30, 1], [70, 0]]), T(110, 90, -14), C(3200, 3, -12), N(1500, 0, 0.8, 30, -18), V(0.2, 0.05)],
    'Jazz kick': [T(62, 480, -6, [[0, 9], [30, 0]]), T(124, 200, -16), N(500, 0, 0.7, 50, -17), V(0.45, 0.12)],
    'Studio snare': [T(185, 120, -9, [[0, 6], [18, 0]]), T(330, 80, -13), N(5200, 1, 0.45, 220, -6), N(1800, 1, 1.2, 90, -12), C(3800, 2, -12), V(0.3, 0.09)],
    'Ghost snare': [T(190, 60, -18), N(5000, 1, 0.5, 100, -15)],
    'Room snare': [T(175, 140, -8, [[0, 7], [20, 0]]), N(4200, 1, 0.45, 260, -6), V(0.75, 0.35)],
    'Studio hat': [N(9500, 2, 0.9, 40, -10), R(4300, 1.37, 10, 35, 0.9, -15), C(7000, 1, -18)],
    'Half open hat': [N(8500, 2, 0.8, 230, -11), R(4300, 1.37, 10, 260, 0.9, -15)],
    'Studio open hat': [N(8000, 2, 0.7, 800, -11), R(4300, 1.37, 10, 900, 0.9, -15)],
    'Studio ride': [R(2700, 1.13, 10, 2600, 0.35, -11), R(5100, 1.09, 8, 1500, 0.8, -17), N(8500, 2, 0.8, 1400, -22), C(5200, 3, -15)],
    'Studio crash': [N(4600, 2, 0.4, 2600, -10), R(1900, 1.17, 10, 2400, 1, -15), R(5300, 1.13, 10, 1700, 1, -16), V(0.5, 0.18)],
    'Rack tom': [T(145, 420, -5, [[0, 7], [25, 2], [90, 0]]), T(232, 200, -14), N(2500, 1, 0.7, 35, -16), V(0.3, 0.08)],
    'Floor tom': [T(88, 650, -4, [[0, 8], [35, 2], [130, 0]]), T(141, 300, -13), N(1500, 1, 0.7, 45, -16), V(0.35, 0.1)],
    'Djembe bass': [T(75, 350, -5, [[0, 6], [25, 0]]), N(350, 0, 1, 60, -14)],
    'Djembe slap': [R(420, 1.6, 6, 90, 0.7, -6), N(2800, 1, 1.5, 40, -10)],
    'Cajon bass': [T(85, 200, -5, [[0, 10], [15, 0]]), N(600, 0, 1, 50, -12), V(0.25, 0.1)],
    'Cajon slap': [R(310, 1.53, 5, 80, 0.8, -7), N(4200, 1, 0.8, 120, -10)],
    'Tabla': [R(290, 2, 4, 420, 0.1, -4), C(1800, 2, -16)],
    'Bayan': [T(95, 520, -5, [[0, -2], [80, 7], [260, 3]])],
    'Taiko': [T(68, 900, -3, [[0, 9], [30, 2], [150, 0]]), N(700, 0, 0.8, 180, -10), V(0.7, 0.25)],
    'Frame drum': [T(115, 400, -7, [[0, 4], [30, 0]]), N(1400, 1, 0.8, 130, -13), V(0.4, 0.15)],
    'Gong': [R(130, 1.34, 10, 4000, 0.8, -6), N(900, 1, 0.7, 2500, -22, 0, 60)],
    'Sleigh bells': [R(5400, 1.08, 9, 240, 0.9, -11), N(10000, 2, 2, 200, -16, 5)],
    'Castanets': [R(2100, 1.9, 3, 18, 0.5, -3), C(3500, 1, -10)],
  };
  for (const [name, blocks] of Object.entries(MORE)) PRESETS[name] = () => ({ blocks: JSON.parse(JSON.stringify(blocks)), level: 0 });
  // dB added to every block of a sound that would otherwise come out far too quiet or too loud.
  const TRIM = {'Closed hat': -4.5, 'Bell': 42, 'Punch kick': -6.5, 'Dirty kick': -7.5, 'Tight snare': -5, '808 snare': -6, 'Cross stick': 8, 'Ride bell': 11, 'China': -7, 'Timbale': 10, 'Agogo': 41, 'Woodblock': 22.5, 'Clave': 35.5, 'Triangle': 65, 'Vibraslap': 11.5, 'Noise sweep': 14.5, 'Vinyl hit': -7, '909 kick': -7, '909 snare': -7.5, '909 closed hat': -4.5, '909 open hat': -5, 'CR-78 metal beat': 31, '80s gated snare': -5.5, 'Lo-fi kick': -8, 'Lo-fi snare': -8, 'Trap kick': -7.5, 'Techno kick': -9, 'Studio kick': -4, 'Studio snare': -6.5, 'Room snare': -5.5, 'Rack tom': -4, 'Floor tom': -5.5, 'Tabla': 12, 'Gong': 18.5};
  for (const [name, db_] of Object.entries(TRIM)) {
    const made = PRESETS[name];
    PRESETS[name] = () => { const v = made(); for (const b of v.blocks) if (typeof b.level === 'number') b.level += db_; return v; };
  }
  // Distorted sounds that would still come out above full level.
  for (const name of ['Dirty kick', 'China', 'Vinyl hit', '909 kick', 'Lo-fi kick', 'Lo-fi snare', 'Trap kick', 'Techno kick']) {
    const made = PRESETS[name];
    PRESETS[name] = () => ({ ...made(), level: -4 });
  }
  const KIT = Object.keys(PRESETS);
  const voiceOf = (name) => ({ name, ...PRESETS[name]() });

  // --------------------------------------------------------------- the curves
  // Points [ms, value] joined by straight lines; before the first and after the last, held.
  function curveAt(points, ms) {
    if (!points || !points.length) return 0;
    if (ms <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) if (ms <= points[i][0]) { const [a, va] = points[i - 1], [b, vb] = points[i]; return va + ((vb - va) * (ms - a)) / Math.max(1e-6, b - a); }
    return points[points.length - 1][1];
  }
  const tauOf = (ms) => Math.max(0.0003, ms / 1000) / 4.6; // 4.6 time constants take a level to a hundredth

  // --------------------------------------------------------------- the blocks
  function length(voice, sr) {
    let ms = 80;
    for (const b of voice.blocks) {
      if (b.decay) ms = Math.max(ms, b.decay * 1.5 + (b.attack || 0));
      if (b.type === 'delay') ms += b.time * 4 * b.feedback;
      if (b.type === 'reverb') ms += 500 * b.size * b.mix * 4;
    }
    return Math.round(clamp(ms / 1000 + 0.04, 0.08, 5) * sr);
  }

  function tone(b, sr, out) {
    const rise = Math.max(1, (b.attack / 1000) * sr), amp = db(b.level), tau = tauOf(b.decay), steps = b.pitch || [[0, 0]];
    let phase = 0;
    for (let i = 0; i < out.length; i++) {
      const ms = (i / sr) * 1000, hz = b.freq * 2 ** (curveAt(steps, ms) / 12);
      phase += hz / sr;
      const x = phase - Math.floor(phase), dt = Math.min(0.4, hz / sr);
      let v;
      if (b.wave === 1) v = 1 - 4 * Math.abs(x - 0.5);
      else if (b.wave === 2) { v = 2 * x - 1; if (x < dt) { const r = x / dt; v -= r + r - r * r - 1; } else if (x > 1 - dt) { const r = (x - 1) / dt; v -= r * r + r + r + 1; } }
      else if (b.wave === 3) {
        // A square: a saw less the same saw half a turn on, each with its jump rounded off.
        const saw = (u) => { let s = 2 * u - 1; if (u < dt) { const r = u / dt; s -= r + r - r * r - 1; } else if (u > 1 - dt) { const r = (u - 1) / dt; s -= r * r + r + r + 1; } return s; };
        v = saw(x) - saw((x + 0.5) % 1);
      } else v = Math.sin(TAU * x);
      const env = b.loud ? curveAt(b.loud, ms) : Math.exp(-ms / 1000 / tau);
      out[i] += amp * v * Math.min(1, i / rise) * env;
    }
  }

  function noise(b, sr, out, index) {
    const tau = tauOf(b.decay), rise = Math.max(1, (b.attack / 1000) * sr), amp = db(b.level) * 1.6;
    let ic1 = 0, ic2 = 0, seed = 9301 + index * 7919, last = -1, a1, a2, a3;
    const k = 1 / Math.max(0.3, b.q);
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      if (i % 16 === 0 || last < 0) { // the filter's numbers follow the colour curve every 16 samples
        const fc = clamp(b.freq * 2 ** (b.sweep ? curveAt(b.sweep, t * 1000) : 0), 20, sr * 0.45), g = Math.tan((Math.PI * fc) / sr);
        a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; last = i;
      }
      seed = (seed * 48271) % 2147483647;
      const x = (seed / 2147483647) * 2 - 1, v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      const f = b.mode === 0 ? v2 : b.mode === 1 ? v1 * k : x - k * v1 - v2;
      let env;
      if (b.bursts >= 1) { const gap = 0.011, n = Math.floor(t / gap); env = n < b.bursts ? Math.exp(-(t - n * gap) / 0.0025) * 0.9 : Math.exp(-(t - b.bursts * gap) / tau); }
      else env = Math.exp(-t / tau);
      out[i] += amp * f * env * Math.min(1, i / rise);
    }
  }

  function click(b, sr, out) {
    const tau = tauOf(b.decay), amp = db(b.level);
    for (let i = 0; i < out.length; i++) { const t = i / sr; if (t > b.decay * 0.004) break; out[i] += amp * Math.sin(TAU * b.freq * t) * Math.exp(-t / tau); }
  }

  // A few modes, each a two-pole ringing filter, struck by a burst that is part noise, part click.
  function resonator(b, sr, out, index) {
    let seed = 4242 + index * 131;
    const burst = Math.round(0.003 * sr), tau0 = tauOf(b.decay), amp = db(b.level);
    for (let m = 0; m < Math.round(b.modes); m++) {
      const hz = b.freq * b.spread ** (m * 0.8 + (m ? 0.3 : 0)) * (m ? 1 : 1);
      if (hz > sr * 0.45) break;
      const tau = tau0 / (1 + b.damp * m * 0.5), r = Math.exp(-1 / (tau * sr)), w = (TAU * hz) / sr, c1 = 2 * r * Math.cos(w), c2 = -r * r;
      let y1 = 0, y2 = 0;
      for (let i = 0; i < out.length; i++) {
        let x = 0;
        if (i < burst) { seed = (seed * 48271) % 2147483647; x = b.strike * ((seed / 2147483647) * 2 - 1) + (1 - b.strike) * (i === 0 ? 1 : 0); }
        const y = x + c1 * y1 + c2 * y2;
        y2 = y1; y1 = y;
        out[i] += (amp * y * (1 - r)) * 2.5 / (1 + m * 0.4);
      }
    }
  }

  // Gains by frequency, joined on a log scale, applied by overlap-add of a short spectrum.
  function shape(b, sr, out) {
    const N = 4096, H = N / 2, re = new Float64Array(N), im = new Float64Array(N), pts = b.gains.slice().sort((p, q) => p[0] - q[0]);
    const gainAt = (hz) => { if (hz <= pts[0][0]) return pts[0][1]; for (let i = 1; i < pts.length; i++) if (hz <= pts[i][0]) { const [a, ga] = pts[i - 1], [c, gc] = pts[i], u = Math.log(hz / a) / Math.log(c / a); return ga + (gc - ga) * u; } return pts[pts.length - 1][1]; };
    if (pts.every((p) => Math.abs(p[1]) < 0.05)) return;
    const copy = Float32Array.from(out), win = Float64Array.from({ length: N }, (_, i) => Math.sin((Math.PI * i) / N));
    out.fill(0);
    for (let s = -H; s < out.length; s += H) {
      for (let i = 0; i < N; i++) { re[i] = (copy[s + i] || 0) * win[i]; im[i] = 0; }
      DSP.fft(re, im, false);
      for (let k = 0; k <= N / 2; k++) { const g = db(gainAt(Math.max(20, (k * sr) / N))); re[k] *= g; im[k] *= g; if (k > 0 && k < N / 2) { re[N - k] *= g; im[N - k] *= g; } }
      DSP.fft(re, im, true);
      for (let i = 0; i < N; i++) if (s + i >= 0 && s + i < out.length) out[s + i] += re[i] * win[i];
    }
  }

  function delay(b, sr, out) {
    const n = Math.max(1, Math.round((b.time / 1000) * sr)), line = new Float32Array(n);
    let at = 0;
    for (let i = 0; i < out.length; i++) { const heard = line[at]; line[at] = out[i] + heard * b.feedback; out[i] += heard * b.mix; at = (at + 1) % n; }
  }

  // A small room: four comb filters into two all-pass filters.
  function reverb(b, sr, out) {
    const scale = 0.4 + b.size * 1.6, combs = [1116, 1188, 1277, 1356].map((n) => ({ line: new Float32Array(Math.round(n * scale * sr / 44100)), at: 0, lp: 0 }));
    const passes = [225, 556].map((n) => ({ line: new Float32Array(Math.round(n * sr / 44100)), at: 0 }));
    const fb = 0.72 + b.size * 0.2, wet = b.mix * 0.35, dry = out.slice();
    for (let i = 0; i < out.length; i++) {
      let s = 0;
      for (const c of combs) { const y = c.line[c.at]; c.lp = y * (1 - b.damp * 0.8) + c.lp * b.damp * 0.8; c.line[c.at] = dry[i] + c.lp * fb; c.at = (c.at + 1) % c.line.length; s += y; }
      for (const p of passes) { const y = p.line[p.at], v = s + y * 0.5; p.line[p.at] = v; s = y - v * 0.5; p.at = (p.at + 1) % p.line.length; }
      out[i] = dry[i] + s * wet;
    }
  }

  // Whole-sound controls (kept on the voice itself):
  //   stretch        > 1 longer, < 1 shorter: every decay, attack and curve time scales (clicks and delays do not)
  //   transient      0 full sound, 1 click only (just the first `transientMs`), 2 no transient (no click, faded in)
  //   transientLevel the first `transientMs` louder or quieter, in dB
  const WHOLE = [
    ['stretch', 'Shrink / stretch', 0.2, 5, 0.01, 1, ' x', true],
    ['transient', 'Attack (full, click only, no transient)', 0, 2, 1, 0, ''],
    ['transientMs', 'Transient length', 1, 60, 0.5, 12, ' ms', true],
    ['transientLevel', 'Transient level', -24, 18, 0.5, 0, ' dB'],
    ['level', 'Level', -48, 12, 0.5, 0, ' dB'],
  ];
  function stretched(voice, k) {
    if (!k || Math.abs(k - 1) < 1e-3) return voice;
    const copy = JSON.parse(JSON.stringify(voice));
    for (const b of copy.blocks) {
      if (b.type === 'click' || b.type === 'delay' || b.type === 'reverb' || b.type === 'shape' || b.type === 'drive') continue;
      if (b.decay) b.decay *= k;
      if (b.attack) b.attack *= k;
      for (const key of ['pitch', 'loud', 'sweep']) if (b[key]) b[key].forEach((p) => (p[0] *= k));
    }
    return copy;
  }

  function render(voice, sr, velocity = 1) {
    voice = stretched(voice, voice.stretch);
    const mode = voice.transient || 0;
    if (mode === 2) voice = { ...voice, blocks: voice.blocks.filter((b) => b.type !== 'click') };
    const out = new Float32Array(length(voice, sr));
    voice.blocks.forEach((b, i) => { if (b.type === 'tone') tone(b, sr, out); else if (b.type === 'noise') noise(b, sr, out, i); else if (b.type === 'click') click(b, sr, out); else if (b.type === 'resonator') resonator(b, sr, out, i); });
    for (const b of voice.blocks) {
      if (b.type === 'shape') shape(b, sr, out);
      else if (b.type === 'drive' && b.amount > 0) { const d = 1 + b.amount * 24, norm = Math.tanh(d) || 1; for (let i = 0; i < out.length; i++) out[i] = (Math.tanh(out[i] * d) / norm) * (1 + b.amount * 0.4); }
    }
    for (const b of voice.blocks) { if (b.type === 'delay' && b.mix > 0) delay(b, sr, out); else if (b.type === 'reverb' && b.mix > 0) reverb(b, sr, out); }
    // The transient: the first few ms louder or quieter, kept alone, or taken away.
    const tn = Math.round(((voice.transientMs || 12) / 1000) * sr), tg = db(voice.transientLevel || 0);
    for (let i = 0; i < Math.min(out.length, tn * 2); i++) {
      const inside = i < tn ? 1 : 1 - (i - tn) / tn; // full for tn samples, then a fade over the same again
      if (mode === 0) out[i] *= 1 + (tg - 1) * inside;
      else if (mode === 1) out[i] *= tg * inside;
      else out[i] *= Math.min(1, i / tn) * (1 + (tg - 1) * inside * 0);
    }
    if (mode === 1) out.fill(0, Math.min(out.length, tn * 2));
    const gain = db(voice.level || 0) * (0.4 + 0.6 * velocity), edge = Math.min(out.length, Math.round(0.002 * sr));
    for (let i = 0; i < out.length; i++) out[i] *= gain * (i > out.length - edge ? (out.length - i) / edge : 1);
    return out;
  }

  // --------------------------------------------------------------- listening
  const rmsIn = (x, from, to) => { let s = 0; const a = Math.max(0, from), b = Math.min(x.length, to); for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
  function trimmed(data, sr) {
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    if (!peak) return new Float32Array(Math.round(0.1 * sr));
    let start = 0;
    while (start < data.length && Math.abs(data[start]) < peak * 0.08) start++;
    start = Math.max(0, start - Math.round(0.001 * sr));
    return data.slice(start, start + Math.min(data.length - start, Math.round(2 * sr)));
  }
  const SIZE = 2048, HOP = 512;
  function spectra(x) {
    const re = new Float64Array(SIZE), im = new Float64Array(SIZE), frames = [], hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / SIZE));
    for (let f = 0; f * HOP < x.length && f < 400; f++) {
      for (let i = 0; i < SIZE; i++) { re[i] = (x[f * HOP + i - SIZE / 2 + HOP] || 0) * hann[i]; im[i] = 0; }
      DSP.fft(re, im, false);
      frames.push(Float32Array.from({ length: SIZE / 2 }, (_, k) => Math.sqrt(re[k] * re[k] + im[k] * im[k]) / (SIZE / 4)));
    }
    return frames;
  }
  function fall(levels, msPerStep, ratio = 0.05) {
    const top = Math.max(...levels, 1e-12), at = levels.indexOf(top);
    for (let k = at; k < levels.length; k++) if (levels[k] < top * ratio) return Math.max(3, (k - at + 0.5) * msPerStep);
    return Math.max(3, (levels.length - at) * msPerStep);
  }
  function lowPassed(x, sr, hz) { const a = Math.exp((-TAU * hz) / sr), out = new Float32Array(x.length); let y = 0, y2 = 0; for (let i = 0; i < x.length; i++) { y = (1 - a) * x[i] + a * y; y2 = (1 - a) * y + a * y2; out[i] = y2; } return out; }
  // Pitch by rising zero crossings over short stretches: [seconds, Hz, loudness].
  function pitchTrack(x, sr) {
    const out = [];
    let from = 0;
    while (from < x.length - 64 && out.length < 120) {
      // The stretch grows until it holds two rising crossings, so low pitches get long ones.
      let crossings = 0, first = -1, last = -1, i = from + 1;
      const most = Math.min(x.length, from + Math.round(0.05 * sr));
      for (; i < most; i++) {
        if (x[i - 1] < 0 && x[i] >= 0) { const f = i - x[i] / (x[i] - x[i - 1]); if (first < 0) first = f; last = f; crossings++; if (crossings >= 3 || (crossings === 2 && i - from > 0.004 * sr)) break; }
      }
      if (crossings >= 2) { out.push([((first + last) / 2) / sr, (crossings - 1) / ((last - first) / sr), rmsIn(x, Math.round(first), Math.round(last))]); from = Math.round(last) ; }
      else from += Math.round(0.01 * sr);
    }
    return out;
  }
  function distance(a, b, sr) {
    const S = 512, H = 256, bins = 48, re = new Float64Array(S), im = new Float64Array(S), hann = Float64Array.from({ length: S }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / S));
    const bandOf = (k) => Math.min(bins - 1, Math.floor((Math.log2(1 + k) / Math.log2(1 + S / 2)) * bins));
    const pic = (x) => {
      const frames = Math.max(1, Math.min(70, Math.floor((Math.min(x.length, Math.round(0.7 * sr)) - S) / H))), out = [];
      for (let f = 0; f < frames; f++) {
        for (let i = 0; i < S; i++) { re[i] = (x[f * H + i] || 0) * hann[i]; im[i] = 0; }
        DSP.fft(re, im, false);
        const row = new Float64Array(bins), cnt = new Float64Array(bins);
        for (let k = 1; k < S / 2; k++) { const j = bandOf(k); row[j] += re[k] * re[k] + im[k] * im[k]; cnt[j]++; }
        out.push(Array.from(row, (v, j) => Math.max(-80, 10 * Math.log10(v / Math.max(1, cnt[j]) + 1e-9))));
      }
      return out;
    };
    const A = pic(a), B = pic(b), n = Math.max(A.length, B.length);
    let d = 0;
    for (let f = 0; f < n; f++) for (let j = 0; j < bins; j++) d += Math.abs((A[f] ? A[f][j] : -80) - (B[f] ? B[f][j] : -80));
    return d / (n * bins);
  }

  // --------------------------------------------------------------- fitting
  function fit(data, sr, options = {}) {
    const x = trimmed(data, sr), frames = spectra(x), binHz = sr / SIZE, msPerFrame = (HOP / sr) * 1000;
    const voice = { name: options.name || 'Fitted', blocks: [], level: 0 };
    let top = 1e-9;
    for (const f of frames) for (let k = 2; k < f.length; k++) top = Math.max(top, f[k]);
    const total = frames.reduce((s, f) => { let e = 0; for (let k = 2; k < f.length; k++) e += f[k] * f[k]; return s + e; }, 0) + 1e-12;

    // Tones: spectral peaks that stay put from frame to frame.
    const peaksOf = (f) => {
      const found = [];
      for (let k = 4; k < f.length - 4; k++) {
        if (f[k] < top * 0.02 || f[k] < f[k - 1] || f[k] < f[k + 1]) continue;
        let around = 0;
        for (let j = -12; j <= 12; j++) if (Math.abs(j) > 3) around += f[k + j] || 0;
        if (f[k] > 3.5 * (around / 18)) { const a = Math.log(f[k - 1] + 1e-12), b = Math.log(f[k] + 1e-12), c = Math.log(f[k + 1] + 1e-12); found.push({ hz: (k + (0.5 * (a - c)) / (a - 2 * b + c || 1)) * binHz, amp: f[k], k }); }
      }
      return found;
    };
    const tracks = [];
    frames.forEach((f, fi) => {
      for (const p of peaksOf(f)) {
        let t = tracks.find((tr) => tr.open && fi - tr.last <= 2 && Math.abs(Math.log2(p.hz / tr.hz)) < 0.06);
        if (!t) { t = { points: [], open: true, hz: p.hz, last: fi }; tracks.push(t); }
        t.points.push([fi, p.hz, p.amp]); t.hz = p.hz; t.last = fi;
      }
      for (const t of tracks) if (fi - t.last > 2) t.open = false;
    });
    const solid = tracks.filter((t) => t.points.length >= 4).map((t) => ({ ...t, energy: t.points.reduce((s, p) => s + p[2] * p[2], 0) })).sort((a, b) => b.energy - a.energy);
    const found = [];
    for (const t of solid) {
      if (found.length >= 6 || t.energy < 0.01 * solid[0].energy) continue;
      const hz = t.points[Math.floor(t.points.length / 2)][1];
      if (found.some((u) => Math.abs(Math.log2(hz / u.freq)) < 0.04)) continue;
      const levels = t.points.map((p) => p[2]);
      found.push({ freq: clamp(hz, 20, 12000), decay: clamp(fall(levels, msPerFrame, 0.03) * 1.1, 5, 4000), level: clamp(20 * Math.log10(Math.max(...levels)), -60, 6) });
    }
    // Several tones that are not harmonics of each other are a resonator (metal, bells, shells); fewer are tones.
    const inharmonic = found.length >= 4 && found.some((u) => { const r = u.freq / found[0].freq; return Math.abs(r - Math.round(r)) > 0.12; });
    if (inharmonic) {
      const sorted = found.slice().sort((a, b) => a.freq - b.freq), ratio = (sorted[sorted.length - 1].freq / sorted[0].freq) ** (1 / (sorted.length - 1));
      voice.blocks.push(newBlock('resonator', { freq: sorted[0].freq, spread: clamp(ratio, 1, 4), modes: sorted.length, decay: sorted.reduce((s, u) => s + u.decay, 0) / sorted.length, level: sorted[0].level - 6, strike: 0.4 }));
    } else for (const u of found) voice.blocks.push(newBlock('tone', { ...u, pitch: [[0, 0]] }));
    // The lowest tone often falls in pitch faster than the frames can follow, so its pitch curve is read from the waveform.
    const track = pitchTrack(lowPassed(x, sr, 900), sr), strong = Math.max(...track.map((t) => t[2]), 1e-9), live = track.filter((t) => t[2] > 0.1 * strong);
    const lowTone = voice.blocks.filter((b) => b.type === 'tone').sort((a, b) => a.freq - b.freq)[0];
    if (live.length >= 4 && (!lowTone || lowTone.freq < 400) && !inharmonic) {
      const settled = live.slice(Math.floor(live.length * 0.6)).reduce((s, t) => s + t[1], 0) / Math.max(1, live.length - Math.floor(live.length * 0.6));
      const mine = lowTone || voice.blocks[voice.blocks.push(newBlock('tone', { level: -6 })) - 1];
      mine.freq = clamp(settled, 20, 2000);
      const pts = live.filter((_, i) => i % Math.max(1, Math.floor(live.length / 14)) === 0).map((t) => [Math.round(t[0] * 10000) / 10, 12 * Math.log2(t[1] / settled)]);
      // The first stretch is centred a little after the very start: carry the fall back to time 0.
      if (pts.length > 1 && pts[0][1] > pts[1][1] && pts[1][1] > 0.3 && pts[0][0] > 0) {
        const r = Math.log(pts[0][1] / pts[1][1]) / Math.max(0.5, pts[1][0] - pts[0][0]);
        pts.unshift([0, clamp(pts[0][1] * Math.exp(r * pts[0][0]), 0, 48)]);
      } else pts[0][0] = 0;
      mine.pitch = pts.map((p) => [p[0], clamp(p[1], -48, 48)]);
      // How long until it has fallen to 3% of its loudest: read from the times of the stretches.
      const loud = Math.max(...live.map((t) => t[2])), at = live.findIndex((t) => t[2] === loud), gone = live.slice(at).find((t) => t[2] < 0.03 * loud);
      mine.decay = clamp(((gone ? gone[0] : track[track.length - 1][0]) - live[at][0]) * 1000 * 1.05, 8, 4000);
      mine.level = clamp(20 * Math.log10(loud * 1.8), -60, 6);
    }
    // Noise: what is left in each region once the tonal bins are set aside, with its own tail.
    const left = frames.map((f) => { const keep = Float32Array.from(f); for (const p of peaksOf(f)) for (let j = -3; j <= 3; j++) if (keep[p.k + j] !== undefined) keep[p.k + j] = 0; return keep; });
    for (const [lo, hi] of [[100, 1200], [1200, 4500], [4500, sr * 0.45]]) {
      const kLo = Math.round(lo / binHz), kHi = Math.round(hi / binHz), curve = [];
      let energy = 0, centroid = 0;
      for (const f of left) { let e = 0; for (let k = kLo; k < Math.min(kHi, f.length); k++) { e += f[k] * f[k]; centroid += f[k] * f[k] * k * binHz; } curve.push(Math.sqrt(e)); energy += e; }
      if (energy < 0.04 * total) continue;
      centroid /= energy;
      voice.blocks.push(newBlock('noise', { freq: clamp(centroid, 60, 18000), q: clamp((centroid / (hi - lo)) * 1.4, 0.4, 6), decay: clamp(fall(curve, msPerFrame, 0.05) * 1.1, 5, 4000), level: -12 }));
    }
    const peakAbs = Math.max(...x.map(Math.abs)), early = rmsIn(x, 0, Math.round(0.002 * sr)), next = rmsIn(x, Math.round(0.003 * sr), Math.round(0.008 * sr));
    if (early > 3 * next && early > 0.15 * peakAbs) voice.blocks.push(newBlock('click', { level: clamp(20 * Math.log10(early * 0.6), -60, 6) }));
    if (!voice.blocks.length) voice.blocks.push(newBlock('noise', { freq: 5000, mode: 2, level: -10 }));

    const gainTo = () => { const mine = rmsIn(render(voice, sr), 0, x.length), want = rmsIn(x, 0, x.length); if (mine > 1e-9) voice.level = clamp(voice.level + 20 * Math.log10(want / mine), -48, 12); };
    gainTo();
    let best = distance(x, render(voice, sr), sr);
    // The spectral shape: the average difference, band by band, between the two sounds, laid in as gains.
    const shaper = newBlock('shape', { gains: [60, 150, 400, 1000, 2500, 6000, 12000].map((hz) => [hz, 0]) });
    voice.blocks.push(shaper);
    const bandsOf = (sig) => { const f = spectra(sig.length ? sig : new Float32Array(SIZE)), out = shaper.gains.map(() => 1e-9); for (const fr of f) shaper.gains.forEach((g, i) => { const lo = Math.round((g[0] / 1.6) / binHz), hi = Math.round((g[0] * 1.6) / binHz); for (let k = lo; k < Math.min(hi, fr.length); k++) out[i] += fr[k] * fr[k]; }); return out; };
    for (let pass = 0; pass < 2; pass++) {
      const want = bandsOf(x), mine = bandsOf(render(voice, sr));
      const before = shaper.gains.map((g) => g[1]);
      shaper.gains.forEach((g, i) => { g[1] = clamp(g[1] + 5 * Math.log10(want[i] / mine[i]), -18, 18); });
      const d = distance(x, render(voice, sr), sr);
      if (d < best) best = d; else shaper.gains.forEach((g, i) => (g[1] = before[i]));
    }
    // Refinement: each number nudged up and down, kept only when the two look more alike.
    for (let round = 0; round < (options.rounds ?? 3); round++) {
      const knobs = [];
      for (const b of voice.blocks) for (const c of BLOCKS[b.type].controls) if (!['wave', 'mode', 'bursts', 'modes'].includes(c[0])) knobs.push([b, c]);
      for (const [b, c] of knobs) {
        const keep = b[c[0]], steps = c[7] ? [1.12, 1 / 1.12] : [(c[3] - c[2]) * 0.03, -(c[3] - c[2]) * 0.03];
        for (const s of steps) {
          b[c[0]] = clamp(c[7] ? keep * s : keep + s, c[2], c[3]);
          const d = distance(x, render(voice, sr), sr);
          if (d < best - 1e-3) { best = d; break; }
          b[c[0]] = keep;
        }
      }
      for (const b of voice.blocks) if (b.type === 'tone' && b.pitch.length > 1) { // the pitch curve moves as a whole
        const keep = b.pitch.map((p) => p.slice());
        for (const s of [1.1, 0.9]) { b.pitch.forEach((p, i) => (p[1] = keep[i][1] * s)); const d = distance(x, render(voice, sr), sr); if (d < best - 1e-3) { best = d; break; } b.pitch.forEach((p, i) => (p[1] = keep[i][1])); }
      }
      const keep = voice.level;
      gainTo();
      const d = distance(x, render(voice, sr), sr);
      if (d < best) best = d; else voice.level = keep;
    }
    // A room, if the sound has a tail that none of the parts explains.
    const withRoom = newBlock('reverb', { size: 0.35, mix: 0.12, damp: 0.5 });
    voice.blocks.push(withRoom);
    const dRoom = distance(x, render(voice, sr), sr);
    if (dRoom < best - 0.05) best = dRoom; else voice.blocks.pop();
    voice.distance = best;
    return voice;
  }

  // The voice played at another pitch: every frequency moves by the same ratio (60 is where it was made).
  function transposed(voice, semis) {
    if (!semis) return voice;
    const r = 2 ** (semis / 12), copy = JSON.parse(JSON.stringify(voice));
    for (const b of copy.blocks) {
      if (b.freq) b.freq = clamp(b.freq * r, 20, 18000);
      if (b.type === 'shape') b.gains.forEach((g) => (g[0] *= r));
    }
    return copy;
  }

  const api = { WHOLE, stretched, transposed, BLOCKS, PRESETS, KIT, newBlock, voiceOf, render, fit, distance, curveAt, spec };
  if (typeof module !== 'undefined') module.exports = api;
  else root.DrumSynth = api;
})(this);
