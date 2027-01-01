// The percussion library: many synthesised instruments for the drum machine, built from its layers,
// FM and repeats. No recordings. It only adds to BeatSynth's list of sounds; a kit keeps its own
// copy of what it takes, so this is not needed to play one.
(function (root) {
  'use strict';

  const B = root.BeatSynth || require('./beatsynth.js');

  // A layer that is an oscillator at `freq` Hz dying over `oD` ms.
  const o = (freq, oD, level = 0, more) => ({ mix: 0, freq, oD, level, ...more });
  // A layer that is noise through a filter (0 low, 1 band, 2 high) dying over `nD` ms.
  const n = (filt, nFreq, nD, level = 0, more) => ({ mix: 1, filt, nFreq, nD, level, ...more });
  const LP = 0, BP = 1, HP = 2;
  // A pitch that starts `by` semitones off and settles in `ms`.
  const drop = (by, ms) => ({ mod: 0, modAmt: by, modRate: ms });
  // FM: a modulator `ratio` times the note, `index` strong, dying over `d` ms.
  const fm = (ratio, index, d, more) => ({ fm: index, fmRatio: ratio, fmD: d, ...more });
  // A drawn pitch: points of [ms, semitones, bend, lfo].
  const drawn = (...points) => ({ mod: 3, pitchEnv: points });
  const rolls = (reps, gap, swell = 0, more) => ({ reps, gap, swell, ...more });
  // The partials of a struck thing: [ratio, ms, dB] each, over `freq`.
  const partials = (freq, list, more) => list.map(([ratio, d, level]) => o(freq * ratio, d, level, more));
  const extend = (layers, more) => layers.flat(Infinity).map((l) => ({ ...l, ...more }));

  const FAMILIES = {};
  // One instrument's variants: [name, layers, settings for the pad].
  let heading = null;
  const groups = new Map();
  function family(name, variants) {
    for (const [title, layers, pad] of variants) {
      const [first, ...rest] = layers.flat(Infinity);
      const sound = { ...first, ...pad };
      if (rest.length) sound.layers = rest.map((l, i) => ({ ...B.PLAIN, name: `Layer ${i + 2}`, ...l }));
      FAMILIES[title] = name;
      groups.get(heading).push([title, sound]);
    }
  }
  const under = (title) => { heading = title; groups.set(title, []); };

  // ---------------------------------------------------------------- 1. drums and skins
  under('1 Drums: kit and marching');
  family('snare', [
    ['Crisp crack snare', [o(235, 60, -4, drop(10, 12)), n(HP, 2600, 130, 0, { stereo: 1 }), n(BP, 5200, 25, 4, { nQ: 1.2 })]],
    ['Wire buzz snare', [o(178, 130, -6), n(BP, 4300, 420, 0, { nQ: 0.8, stereo: 1 }), n(HP, 7000, 300, -6, { nA: 6 }), o(330, 70, -10)]],
    ['Snare press roll', [extend([o(190, 45, -10), n(BP, 3600, 75, 0, { nQ: 0.7, stereo: 1 })], rolls(24, 34, 0.75))]],
    ['Snare open roll', [extend([o(215, 60, -5), n(HP, 2200, 70, -2)], rolls(8, 95, -0.2))]],
    ['Marching snare', [o(330, 70, -3, drop(7, 10)), n(HP, 4200, 90, -1), o(495, 40, -8, { wave: 1 })], { dist: 0.25 }],
    ['Flam snare', [o(185, 100, -6), n(BP, 2000, 60, -6, { nQ: 0.8 }), extend([o(185, 130, -2), n(HP, 1800, 210, 0)], { wait: 38 })]],
    ['Wood rim snare', [o(1750, 35, -3, { wave: 1, ...fm(1.41, 3, 20) }), o(420, 55, -2), n(BP, 2500, 20, -6, { nQ: 3 })]],
  ]);
  family('bass drum', [
    ['Concert bass drum', [o(42, 1900, 0, drop(7, 90)), o(67, 900, -9), n(LP, 220, 500, -6)]],
    ['Marching bass thump', [o(68, 320, 0, { wave: 1, ...drop(12, 35) }), n(LP, 1400, 45, -4)], { dist: 0.3 }],
    ['Jazz bass drum', [o(86, 520, 0, drop(4, 60)), o(137, 330, -8), n(BP, 900, 30, -10)]],
    ['Beater click kick', [o(52, 260, 0, drop(34, 14)), n(BP, 3600, 14, -2, { nQ: 2 })]],
    ['Double headed boom', [o(49, 1400, -1), o(56, 1400, -2), n(LP, 400, 90, -8)]],
  ]);
  family('tom', [
    ['Rack tom high', [o(228, 380, 0, drop(5, 40)), o(362, 160, -12), n(BP, 3000, 30, -12)]],
    ['Rack tom mid', [o(165, 520, 0, drop(9, 80)), o(262, 220, -10), n(LP, 2500, 45, -10)]],
    ['Floor tom deep', [o(76, 1200, 0, drop(6, 130)), o(121, 500, -8), n(LP, 900, 90, -9)]],
    ['Roto tom', [o(262, 650, 0, { ...drop(12, 280), ...fm(1.59, 1.2, 180) }), n(HP, 4000, 12, -8)]],
    ['Brushed tom', [o(118, 420, -4), n(BP, 1900, 320, -2, { nA: 40, nQ: 0.6, stereo: 1 })]],
  ]);

  under('1 Drums: timpani');
  const timp = (f, d, more) => partials(f, [[1, d, 0], [1.5, d * 0.75, -6], [1.98, d * 0.55, -10], [2.44, d * 0.4, -15]], more);
  family('timpani', [
    ['Timpani low', [timp(73, 3000, drop(1.2, 150)), n(LP, 350, 120, -6)]],
    ['Timpani mid', [timp(110, 2000, drop(1, 100)), n(LP, 900, 60, -8)]],
    ['Timpani high hard stick', [timp(165, 1100, { wave: 1 }), n(BP, 2600, 35, -3)]],
    ['Timpani roll', [extend(timp(98, 700), rolls(20, 80, 0.8))]],
    ['Timpani glide up', [o(82, 2600, 0, drawn([0, 0, 0], [120, 0, 0.3], [1100, 7, 0])), o(123, 1800, -7, drawn([0, 0, 0], [120, 0, 0.3], [1100, 7, 0])), n(LP, 500, 80, -8)]],
  ]);

  under('1 Drums: hand and frame');
  family('conga', [
    ['Conga open tone', [o(208, 420, 0, drop(2, 30)), o(420, 160, -12), n(BP, 1800, 14, -10)]],
    ['Conga slap', [o(340, 90, -6, fm(1.7, 3.5, 30)), n(BP, 2700, 55, 0, { nQ: 1.4 }), n(HP, 6000, 12, -4)]],
    ['Conga muted bass', [o(128, 120, 0, drop(5, 20)), n(LP, 600, 60, -4)]],
    ['Tumba low open', [o(148, 680, 0, drop(3, 60)), o(262, 260, -11), n(LP, 1500, 25, -10)]],
    ['Conga heel toe', [o(196, 60, -2), n(LP, 1200, 35, -3), extend([o(310, 50, -3), n(BP, 2000, 20, -6)], { wait: 130 })]],
  ]);
  family('bongos', [
    ['Bongo high pop', [o(590, 130, 0, drop(5, 14)), n(BP, 3800, 12, -6)]],
    ['Bongo low open', [o(392, 260, 0, drop(3, 25)), o(626, 90, -10), n(BP, 2200, 22, -7, { nQ: 1.4 })]],
    ['Bongo slap', [o(660, 45, -5, fm(2.3, 4, 18)), n(HP, 3200, 45, -2)]],
    ['Bongo finger roll', [extend([o(540, 55, -2), n(BP, 2600, 14, -8)], rolls(6, 52, 0.6))]],
  ]);
  family('djembe', [
    ['Djembe bass', [o(72, 520, 0, drop(9, 45)), o(144, 180, -10), n(LP, 500, 70, -8)]],
    ['Djembe open tone', [o(258, 300, 0, drop(2, 20)), o(412, 210, -6), o(553, 120, -10), n(BP, 1200, 20, -10)]],
    ['Djembe slap', [o(515, 70, -6), o(815, 55, -8), n(BP, 3400, 90, 0, { nQ: 1 })], { dist: 0.35 }],
    ['Djembe flam', [o(410, 60, -8), n(BP, 2600, 40, -6), extend([o(250, 260, -2), n(BP, 2000, 60, -4)], { wait: 30 })]],
  ]);
  family('bodhran', [
    ['Bodhran low thump', [o(88, 300, 0, drop(5, 60)), n(LP, 800, 110, -4)]],
    ['Bodhran tipper triplet', [extend([o(122, 140, 0, drop(4, 20)), n(BP, 1500, 40, -8)], rolls(3, 105, -0.5))]],
    ['Bodhran tight hand', [o(175, 170, 0, drop(-2, 90)), o(278, 80, -9), n(BP, 950, 45, -9, { nQ: 2 })]],
    ['Bodhran rim knock', [o(520, 50, -2, { wave: 1 }), o(1310, 30, -6), n(HP, 2500, 12, -6)]],
  ]);
  const jingles = (d, level, more) => [o(2890, d, level - 6, { ...fm(1.483, 7, d * 2, { fmFb: 0.4 }), ...more }), n(HP, 8200, d, level, { nA: 4, stereo: 1, ...more })];
  family('tambourine', [
    ['Tambourine hit', [o(190, 110, -6, drop(4, 20)), jingles(190, -2)]],
    ['Tambourine shake', [jingles(70, 0, rolls(4, 88, -0.35))]],
    ['Tambourine thumb roll', [jingles(90, -1, rolls(16, 42, 0.5)), o(240, 500, -18, { nA: 100 })]],
    ['Headless jingle ring', [o(3520, 700, -6, fm(1.414, 5, 500)), o(4710, 520, -10, fm(2.76, 3, 400)), n(HP, 9500, 260, -12)]],
  ]);

  under('1 Drums: talking and South Asian');
  family('talking drum', [
    ['Talking drum rise', [o(142, 620, 0, { ...drawn([0, 0, 0.4], [320, 9, 0]), ...fm(1.59, 1.4, 500) }), n(BP, 1600, 20, -10)]],
    ['Talking drum fall', [o(262, 700, 0, { ...drawn([0, 5, -0.4], [90, 2, 0], [480, -11, 0]), ...fm(1.59, 1, 400) }), n(BP, 2200, 16, -10)]],
    ['Talking drum speech', [o(176, 1100, 0, { ...drawn([0, 0, 0], [1000, 2, 0, { depth: 5, shape: 0, rate: 4.5, beats: 0 }]), pitchEnv: [[0, 0, 0, { depth: 5, shape: 0, rate: 4.5, beats: 0 }], [1000, 2, 0]], ...fm(2.14, 1.2, 900) })]],
  ]);
  family('tabla', [
    ['Tabla na', [o(392, 420, -3), o(784, 300, -2), o(1176, 200, -6), n(BP, 3000, 10, -6)]],
    ['Tabla tin', [o(294, 900, 0), o(883, 450, -10), n(HP, 4000, 8, -10)]],
    ['Tabla ge bend', [o(74, 900, 0, drawn([0, -2, 0.3], [90, -1, 0.5], [420, 7, 0])), o(148, 400, -14, drawn([0, -2, 0.3], [90, -1, 0.5], [420, 7, 0])), n(LP, 500, 30, -8)]],
    ['Tabla dha', [o(86, 700, -1, drawn([0, 4, -0.4], [200, 0, 0])), o(352, 380, -4), o(704, 260, -8), n(BP, 2400, 22, -4)]],
    ['Tabla te te', [extend([o(470, 40, -4, fm(2.65, 2, 25)), n(BP, 2000, 28, -2, { nQ: 2 })], rolls(2, 95, -0.25))]],
  ]);
  family('mridangam', [
    ['Mridangam thom', [o(104, 520, 0, drop(-3, 70)), o(208, 240, -8), n(LP, 900, 45, -7)]],
    ['Mridangam nam', [o(587, 520, -2), o(880, 420, -4), o(293, 220, -8), n(HP, 2800, 14, -5)]],
    ['Mridangam chapu', [o(466, 190, 0, fm(2.14, 2.6, 60, { fmFb: 0.3 })), n(BP, 1400, 60, -5, { nQ: 3 })]],
  ]);
  family('dhol', [
    ['Dhol bass boom', [o(64, 900, 0, drop(10, 55)), o(98, 480, -8), n(LP, 300, 160, -6)], { dist: 0.2 }],
    ['Dhol treble stick', [o(305, 150, -2, drop(6, 16)), o(487, 90, -8), n(HP, 2400, 35, -3)]],
    ['Dhol both heads', [o(68, 700, 0, drop(10, 55)), o(320, 140, -5), n(BP, 2600, 60, -5)]],
    ['Dholak ringing tone', [o(228, 520, 0, drop(1.5, 25)), o(343, 360, -7), o(570, 150, -12)]],
    ['Dholak bass swoop', [o(92, 650, 0, drawn([0, 5, -0.6], [180, -3, 0.4], [500, 2, 0])), n(LP, 700, 30, -10)]],
  ]);

  // ---------------------------------------------------------------- 2. mallets
  under('2 Mallets: wood bars');
  const xylo = (f, d) => [o(f, d, 0), o(f * 3, d * 0.45, -7), o(f * 6.1, d * 0.2, -12), n(BP, Math.min(12000, f * 6), 9, -8, { nQ: 2 })];
  const marimba = (f, d) => [o(f, d, 0, { oA: 2 }), o(f * 3.93, d * 0.18, -14), o(f * 9.6, d * 0.08, -22), n(LP, f * 3, 25, -14)];
  family('xylophone', [
    ['Xylophone low', [xylo(523, 260)]],
    ['Xylophone high', [xylo(1568, 140)]],
    ['Xylophone hard clack', [o(1047, 90, -2, fm(3, 3.5, 25)), n(HP, 5000, 16, -2)]],
    ['Xylophone roll', [extend(xylo(880, 110), rolls(12, 72, 0.4))]],
  ]);
  family('marimba', [
    ['Marimba bass', [marimba(131, 1800)]],
    ['Marimba middle', [marimba(330, 950)]],
    ['Marimba high', [marimba(880, 420)]],
    ['Marimba roll', [extend(marimba(262, 480), rolls(14, 90, 0.5))]],
    ['Marimba hard mallet', [o(262, 600, 0, fm(3.93, 2.2, 70)), n(BP, 2200, 14, -6)]],
  ]);
  under('2 Mallets: metal bars and bells');
  const vibe = (f, d, motor) => [o(f, d, 0, { oA: 3 }), o(f + motor, d, -3, { oA: 3 }), o(f * 3.98, d * 0.35, -15), n(LP, 2000, 10, -18)];
  family('vibraphone', [
    ['Vibraphone slow motor', [vibe(349, 3000, 3)]],
    ['Vibraphone fast motor', [vibe(523, 2600, 8)]],
    ['Vibraphone motor off', [o(440, 2800, 0), o(1751, 900, -12), o(4400, 250, -22)]],
    ['Vibraphone damped', [vibe(392, 280, 2), n(BP, 3000, 12, -10)]],
    ['Vibraphone chord', [o(330, 2800, 0), o(415, 2800, -2, { wait: 25 }), o(494, 2800, -2, { wait: 50 }), o(622, 2800, -3, { wait: 75 })]],
  ]);
  const glock = (f, d) => partials(f, [[1, d, 0], [2.76, d * 0.5, -8], [5.4, d * 0.25, -13], [8.93, d * 0.12, -18]]);
  family('glockenspiel', [
    ['Glockenspiel high', [glock(2093, 1300)]],
    ['Glockenspiel low', [glock(1047, 2200)]],
    ['Glockenspiel brass beater', [o(1568, 900, 0, fm(2.76, 2.4, 300)), n(HP, 9000, 10, -6)]],
    ['Glockenspiel run', [o(1568, 700, -2), o(1975, 700, -2, { wait: 70 }), o(2349, 700, -2, { wait: 140 }), o(3136, 900, 0, { wait: 210 })]],
  ]);
  family('crotales', [
    ['Crotale high ping', [o(2637, 3000, 0), o(2642, 3000, -3), o(7280, 900, -14)]],
    ['Crotale low', [o(1319, 3000, 0), o(1322, 3000, -3), o(3640, 1500, -10), n(HP, 7000, 8, -12)]],
    ['Crotale bowed swell', [o(1760, 1700, 0, { oA: 900 }), o(1765, 1700, -3, { oA: 900 }), o(4858, 1100, -12, { oA: 1200 })]],
  ]);
  const tube = (f, d) => [partials(f, [[1, d, -8], [2, d, 0], [2.99, d * 0.75, -3], [4.17, d * 0.55, -6], [5.43, d * 0.35, -10]]), n(BP, f * 8, 18, -10)];
  family('tubular bells', [
    ['Tubular bell low', [tube(196, 3000)]],
    ['Tubular bell high', [tube(392, 2400)]],
    ['Church bell FM', [o(220, 3000, 0, fm(1.4, 5, 2600)), o(110, 3000, -10), o(523, 1800, -12, fm(3.5, 2, 900))]],
    ['Hand bell shake', [extend([o(1245, 420, 0, fm(2.4, 2.5, 300)), o(2489, 250, -9)], rolls(5, 130, -0.4))]],
  ]);
  under('2 Mallets: pans, tines and tubes');
  const pan = (f, d) => [o(f, d, 0, drawn([0, 0.35, -0.5], [60, 0, 0])), o(f * 2.005, d * 0.75, -3, fm(1, 1.6, 200)), o(f * 3.01, d * 0.4, -9), n(BP, f * 5, 8, -12)];
  family('steel drum', [
    ['Steel pan high', [pan(587, 800)]],
    ['Steel pan middle', [pan(330, 1100)]],
    ['Steel pan bass', [o(147, 900, 0, fm(2, 2.8, 250)), o(294, 500, -8)]],
    ['Steel pan roll', [extend(pan(440, 260), rolls(11, 78, 0.35))]],
  ]);
  family('mbira', [
    ['Mbira tine', [o(392, 1100, 0), o(2120, 180, -8), n(BP, 3500, 8, -8)]],
    ['Mbira low buzz', [o(196, 900, 0, fm(5.04, 2.2, 700, { fmFb: 0.5 })), n(BP, 1800, 160, -18, { nQ: 4 })]],
    ['Mbira bottle cap rattle', [o(523, 700, 0), o(2830, 120, -10), n(BP, 5200, 40, -7, { nQ: 5, ...rolls(7, 38, -0.8) })]],
    ['Kalimba soft', [o(659, 1500, 0, { oA: 4 }), o(1980, 200, -18, { oA: 4 })]],
  ]);
  const whack = (f, d) => [o(f, d, 0, drop(1.5, 12)), o(f * 2.98, d * 0.4, -11), n(BP, f * 2, 16, -6, { nQ: 3 })];
  family('boomwhackers', [
    ['Boomwhacker low', [whack(131, 320)]],
    ['Boomwhacker middle', [whack(330, 190)]],
    ['Boomwhacker high', [whack(784, 100)]],
  ]);

  // ---------------------------------------------------------------- 3. metals
  under('3 Metals: cymbals');
  // A cymbal's clang: two oscillators thoroughly modulated, under filtered noise.
  const clang = (f, d, level, more) => [o(f, d, level, { ...fm(1.4142, 11, d * 2, { fmFb: 0.7 }), ...more }), o(f * 1.6818, d * 0.8, level - 2, { ...fm(2.2361, 9, d * 2, { fmFb: 0.5 }), ...more })];
  family('crash', [
    ['Bright crash', [clang(612, 1900, -9), n(HP, 5200, 2300, -2, { stereo: 1 })]],
    ['Dark crash', [clang(287, 2600, -6), n(BP, 2400, 2800, 0, { nQ: 0.5, stereo: 1, nA: 8 })]],
    ['Choked crash', [clang(540, 320, -8), n(HP, 3800, 260, 0, { stereo: 1, nEnv: 1 })]],
    ['Orchestral clash', [extend([clang(431, 2400, -8), n(HP, 3000, 2600, -1, { stereo: 1 })], {}), n(BP, 900, 160, 0), extend([n(HP, 2500, 900, -5)], { wait: 28 })]],
  ]);
  family('hi-hat', [
    ['Hat foot chick', [n(BP, 4200, 45, 0, { nQ: 1.5 }), o(380, 40, -10, fm(1.41, 8, 30))], { choke: 1 }],
    ['Hat tight closed', [n(HP, 9500, 32, 0), o(5400, 30, -9, fm(1.483, 6, 40, { fmFb: 0.6 }))], { choke: 1 }],
    ['Hat bark', [clang(520, 130, -8), n(HP, 6000, 140, 0, { nEnv: 1 })], { choke: 1 }],
    ['Hat sloshy open', [clang(465, 750, -8), n(HP, 5500, 900, -1, { stereo: 1 }), n(BP, 3200, 150, -2, { nQ: 2, ...rolls(5, 61, -0.3) })], { choke: 1 }],
    ['Hat half open', [n(HP, 7800, 300, 0, { nEnv: 1, stereo: 1 }), o(3300, 260, -8, fm(1.483, 5, 300, { fmFb: 0.5 }))], { choke: 1 }],
  ]);
  family('ride', [
    ['Ride stick ping', [o(3150, 1500, -7, fm(1.52, 1.6, 900)), o(4700, 900, -12), n(HP, 8000, 1300, -10, { stereo: 1 }), n(HP, 6000, 12, -2)]],
    ['Ride washy', [clang(380, 2800, -10), n(BP, 6500, 2600, -3, { nQ: 0.7, nA: 60, stereo: 1 })]],
    ['Ride cup bell', [o(880, 2200, 0, fm(2.41, 2.2, 1800)), o(2310, 1400, -8), o(3790, 700, -12)]],
  ]);
  family('suspended cymbal', [
    ['Cymbal swell mallets', [n(HP, 3200, 700, 0, { nA: 1500, stereo: 1 }), o(415, 700, -10, { oA: 1500, ...fm(1.4142, 10, 4000, { fmFb: 0.7 }) })]],
    ['Cymbal short swell', [n(BP, 5000, 120, 0, { nA: 480, nQ: 0.8, stereo: 1 })]],
    ['Cymbal soft shimmer', [clang(1230, 2600, -6, { oA: 40 }), n(HP, 10000, 1800, -8, { nA: 40, stereo: 1 })]],
  ]);
  family('china and splash', [
    ['Trash china', [clang(330, 1200, -3), n(BP, 3100, 1300, -2, { nQ: 1.6, stereo: 1 })], { dist: 0.65 }],
    ['Mini china', [o(910, 380, -3, fm(1.93, 12, 300, { fmFb: 0.9 })), n(BP, 5200, 300, -3, { nQ: 2.5 })], { dist: 0.4 }],
    ['Fast splash', [n(HP, 7000, 520, 0, { stereo: 1 }), o(1650, 360, -11, fm(1.4142, 8, 500))]],
    ['Dry splash', [clang(980, 210, -7), n(HP, 4500, 190, -2, { nEnv: 1 })]],
  ]);
  under('3 Metals: bells, triangle and gongs');
  const cow = (f, d, more) => [o(f, d, 0, { wave: 2, ...more }), o(f * 1.48, d, -2, { wave: 1, ...more })];
  family('cowbell', [
    ['Cowbell dry boxy', [cow(562, 190)], { eqF: 850, eqG: 8 }],
    ['Cowbell open clang', [o(523, 850, 0, fm(1.48, 3.2, 500)), o(806, 600, -5)]],
    ['Cowbell muted', [cow(610, 65), n(BP, 2000, 18, -10)]],
    ['Cha cha bell low', [o(360, 420, 0, fm(2.72, 1.8, 150)), o(541, 340, -6, { wave: 1 })], { dist: 0.35 }],
  ]);
  const agogo = (f, d) => [o(f, d, 0, fm(1.51, 1.7, d * 0.4)), o(f * 2.73, d * 0.5, -11)];
  family('agogo', [
    ['Agogo high bell', [agogo(1175, 380)]],
    ['Agogo low bell', [agogo(784, 520)]],
    ['Agogo two strikes', [agogo(784, 220), extend(agogo(1175, 300), { wait: 150 })]],
    ['Agogo squeeze click', [o(2400, 35, 0, { wave: 1 }), o(3650, 30, -6), n(BP, 3000, 10, -6)]],
  ]);
  const tri = (d, more) => extend([o(4186, d, 0), o(6120, d * 0.8, -5, fm(1.34, 0.9, d)), o(9350, d * 0.5, -10)], more);
  family('triangle', [
    ['Triangle open ring', [tri(3000)]],
    ['Triangle muted', [tri(75), n(HP, 7000, 20, -10)]],
    ['Triangle flutter roll', [tri(240, rolls(18, 55, 0.3))]],
    ['Triangle open and closed', [tri(70), extend(tri(1400), { wait: 170 })]],
  ]);
  family('gong', [
    ['Dark tam tam', [o(82, 3900, 0, { oA: 60, ...fm(1.483, 7, 4000, { fmFb: 0.4 }) }), o(131, 3400, -5, { oA: 220, ...fm(2.76, 5, 3000) }), n(LP, 1400, 3600, -8, { nA: 500, stereo: 1 })]],
    ['Bossed gong', [o(98, 3800, 0), o(99.6, 3800, -2), o(196, 2400, -9, fm(1.5, 0.8, 1200)), n(LP, 500, 90, -8)]],
    ['Wind gong shimmer', [o(233, 3000, -4, { oA: 350, ...fm(3.53, 9, 3500, { fmFb: 0.6 }) }), n(BP, 3800, 3000, -3, { nA: 900, nQ: 0.8, stereo: 1 })]],
    ['Opera gong rising', [o(294, 2200, 0, { ...drawn([0, -3, 0.5], [500, 1.5, 0]), ...fm(1.41, 4, 1800) }), n(HP, 2500, 1200, -12, { nA: 120 })]],
    ['Tam tam crescendo', [o(110, 2000, 0, { oA: 1800, ...fm(1.483, 10, 5000, { fmFb: 0.6 }) }), n(BP, 1800, 1700, -4, { nA: 2200, nQ: 0.6, stereo: 1 })]],
  ]);

  // ---------------------------------------------------------------- 4. wood, shaken, scraped
  under('4 Wood');
  family('claves', [
    ['Claves high', [o(2590, 75, 0), o(5100, 20, -12)]],
    ['Claves low', [o(1620, 130, 0), o(2750, 45, -9)]],
    ['Claves son rhythm', [o(2350, 60, 0), o(2350, 60, 0, { reps: 2, gap: 110, wait: 250 })]],
  ]);
  const block = (f, d) => [o(f, d, 0, { wave: 1, ...drop(3, 5) }), o(f * 2.57, d * 0.4, -10), n(BP, f, 12, -8, { nQ: 8 })];
  family('wood and temple blocks', [
    ['Wood block high', [block(1180, 60)]],
    ['Wood block low', [block(610, 95)]],
    ['Temple block small', [o(880, 140, 0), o(1290, 70, -9), n(BP, 880, 45, -2, { nQ: 14 })]],
    ['Temple block large', [o(392, 230, 0), o(610, 100, -11), n(BP, 392, 80, -2, { nQ: 16 })]],
  ]);
  family('cajon', [
    ['Cajon bass', [o(71, 260, 0, drop(7, 30)), n(LP, 450, 110, -3)]],
    ['Cajon wire slap', [o(262, 70, -4), n(BP, 3100, 150, 0, { nQ: 0.9 }), n(BP, 5500, 60, -8, { ...rolls(4, 14, -0.7) })]],
    ['Cajon finger tap', [o(330, 55, -2, { wave: 1 }), n(BP, 1200, 30, -2, { nQ: 2 })]],
  ]);
  const slit = (f, d) => [o(f, d, 0, { oA: 1, ...drop(1, 20) }), o(f * 2.42, d * 0.25, -12), n(LP, f * 5, 16, -9)];
  family('slit and log drums', [
    ['Slit drum high', [slit(440, 260)]],
    ['Slit drum low', [slit(220, 480)]],
    ['Log drum deep', [o(94, 750, 0, { ...drop(3, 40), ...fm(2, 1.3, 90) }), n(LP, 900, 35, -8)]],
    ['Log drum two tongues', [slit(262, 260), extend(slit(349, 320), { wait: 125 })]],
  ]);
  under('4 Shaken');
  family('maracas', [
    ['Maraca tap', [n(HP, 6800, 40, 0, { nA: 6 })]],
    ['Maraca swish', [n(HP, 5200, 110, 0, { nA: 130 })]],
    ['Maraca roll', [n(HP, 7600, 55, 0, { nA: 10, ...rolls(10, 64, 0.5) })]],
  ]);
  family('shekere', [
    ['Shekere shake', [n(BP, 3600, 160, 0, { nA: 45, nQ: 0.9, stereo: 1 })]],
    ['Shekere gourd slap', [o(148, 150, 0, drop(6, 20)), n(BP, 4400, 130, -2, { nA: 14, stereo: 1 })]],
    ['Shekere double throw', [n(BP, 2900, 70, 0, { nA: 25, nQ: 1.2 }), n(BP, 4800, 130, -1, { nA: 40, wait: 140, stereo: 1 })]],
  ]);
  family('cabasa and ganza', [
    ['Cabasa tight rasp', [n(BP, 8200, 55, 0, { nQ: 2.5, ...rolls(5, 13, 0.3) })]],
    ['Cabasa twist', [n(BP, 5600, 40, 0, { nQ: 3, nA: 6, ...rolls(14, 22, -0.6) })]],
    ['Ganza steady', [n(BP, 6200, 75, 0, { nA: 28, nQ: 1.4, ...rolls(4, 125, 0) })]],
    ['Ganza accent', [n(HP, 3800, 190, 0, { nA: 8, stereo: 1 }), n(BP, 9500, 90, -4, { nQ: 3 })]],
  ]);
  under('4 Scraped and clicked');
  const scrape = (f, reps, gap, swell, more) => [n(BP, f, 14, 0, { nQ: 5, ...rolls(reps, gap, swell), ...more }), o(f * 0.42, 10, -8, { wave: 1, ...rolls(reps, gap, swell), ...more })];
  family('guiro and reco-reco', [
    ['Guiro long scrape', [scrape(2600, 22, 19, 0.6)]],
    ['Guiro short zip', [scrape(3400, 7, 11, 0.2)]],
    ['Guiro down up', [scrape(1500, 4, 16, 0), scrape(2900, 12, 30, -0.4, { wait: 260 })]],
    ['Reco reco metal', [n(BP, 5400, 20, -2, { nQ: 12, ...rolls(16, 26, 0.3) }), o(3150, 30, -6, { ...fm(1.41, 4, 40), ...rolls(16, 26, 0.3) })]],
  ]);
  const shell = (more) => extend([o(2100, 16, 0, { wave: 1 }), o(3450, 12, -5), n(BP, 2700, 9, -2, { nQ: 3 })], more);
  family('castanets', [
    ['Castanet click', [shell()]],
    ['Castanet double', [shell({ reps: 2, gap: 62 })]],
    ['Castanet rattle roll', [shell(rolls(9, 36, 0.6))]],
    ['Castanet wooden low', [o(1150, 25, 0, { wave: 1 }), o(1830, 16, -6), n(BP, 1500, 10, -4, { nQ: 3, reps: 2, gap: 8 })]],
  ]);

  // ---------------------------------------------------------------- 5. strings, body, electronic
  under('5 Struck strings');
  // A hammered string: its harmonics a little sharp, the high ones dying sooner, two strings a note.
  const string = (f, d, bright, more) => [o(f, d, 0, more), o(f * 1.0025, d * 0.9, -3, more), o(f * 2.003, d * 0.6, -14 + bright, more), o(f * 3.012, d * 0.4, -18 + bright, more), o(f * 4.03, d * 0.28, -22 + bright, more), n(LP, Math.min(12000, f * 8), 14, -10 + bright)];
  family('piano', [
    ['Piano low note', [string(65.4, 3000, 8)]],
    ['Piano middle C', [string(262, 2000, 3)]],
    ['Piano high', [string(1047, 900, 0)]],
    ['Piano chord', [o(262, 2200, 0, fm(1, 1.4, 500)), o(330, 2000, -2, fm(1, 1.2, 400)), o(392, 1900, -2, fm(1, 1.1, 350)), n(LP, 3000, 14, -10)]],
    ['Prepared piano', [o(147, 700, 0, fm(3.47, 3.5, 300)), o(147.5, 900, -6), n(BP, 2100, 90, -10, { nQ: 8 })]],
  ]);
  family('clavichord', [
    ['Clavichord bright', [o(330, 700, -2, { wave: 2 }), o(661, 420, -9, fm(1, 2, 200)), n(HP, 3000, 8, -8)], { eqF: 2400, eqG: 6 }],
    ['Clavichord bass', [o(110, 900, 0, fm(1, 3.2, 500)), o(220, 500, -10, { wave: 1 })]],
    ['Clavichord damped', [o(523, 130, 0, { wave: 2, ...fm(3, 1.5, 60) }), n(BP, 4000, 8, -8)]],
  ]);
  family('cimbalom', [
    ['Cimbalom note', [o(440, 1600, 0, fm(2, 2.4, 350)), o(442.5, 1600, -2, fm(3, 1.5, 250)), n(HP, 4500, 12, -6)]],
    ['Cimbalom tremolo', [extend([o(294, 420, 0, fm(2, 2.2, 200)), o(296, 420, -3), n(HP, 4000, 10, -10)], rolls(13, 68, 0.3))]],
    ['Cimbalom low wire', [o(98, 2800, 0, fm(2, 4, 1500)), o(98.6, 2800, -3, fm(5, 1.2, 600)), n(BP, 1600, 18, -6)]],
  ]);
  under('5 Body percussion');
  family('claps', [
    ['Cupped clap', [n(BP, 780, 110, 0, { nQ: 2.2 }), n(BP, 1600, 40, -8)]],
    ['Flat palm clap', [n(BP, 2600, 55, 0, { nQ: 0.8 }), n(HP, 6000, 20, -6)]],
    ['Small crowd clap', [n(BP, 1300, 240, 0, { nEnv: 2, nA: 16, stereo: 1, nQ: 1 }), extend([n(BP, 1900, 90, -3, { stereo: 1 })], { wait: 21 }), extend([n(BP, 950, 120, -3)], { wait: 44 })]],
    ['Applause burst', [n(BP, 1500, 45, 0, { nQ: 1.2, stereo: 1, ...rolls(28, 37, -0.5) }), n(BP, 2300, 35, -3, { stereo: 1, ...rolls(24, 47, -0.5) })]],
  ]);
  family('snaps, pats and stomps', [
    ['Finger snap dry', [n(BP, 2300, 28, 0, { nQ: 5 }), o(1900, 18, -8)]],
    ['Tongue pop', [o(620, 55, 0, drop(-12, 14))]],
    ['Chest pat', [o(96, 140, 0, drop(5, 25)), n(LP, 700, 55, -4)]],
    ['Thigh pat', [n(BP, 900, 60, 0, { nQ: 1.3 }), o(210, 55, -8)]],
    ['Floor stomp', [o(55, 380, 0, drop(12, 30)), n(LP, 1500, 130, -6), n(BP, 3000, 30, -14)], { dist: 0.35 }],
    ['Boot heel stomp', [o(130, 110, 0, drop(8, 10)), o(470, 50, -8, { wave: 1 }), n(BP, 1800, 45, -6)]],
  ]);
  under('5 Electronic');
  family('sub drop', [
    ['Sub drop long', [o(38, 3200, 0, drawn([0, 24, -0.5], [1400, 0, 0], [3000, -8, 0]))]],
    ['Sub drop growl', [o(46, 1800, 0, { ...drawn([0, 19, -0.4], [700, -5, 0]), ...fm(1, 4, 1600) })], { dist: 0.5 }],
    ['Sub wobble', [o(52, 2200, 0, { pitchEnv: [[0, 0, 0, { depth: 7, shape: 0, rate: 6, beats: 0.25 }], [2000, -5, 0]], mod: 3 })]],
  ]);
  family('noise snare', [
    ['Filtered noise snare', [n(BP, 1700, 180, 0, { nQ: 3.5, stereo: 1 })]],
    ['Noise snare gated', [n(LP, 5200, 240, 0, { nEnv: 1, stereo: 1 }), o(180, 70, -8, drop(12, 20))]],
    ['Crushed noise snare', [n(HP, 900, 150, 0), o(220, 100, -3, fm(7.13, 14, 90, { fmFb: 1 }))], { dist: 0.85 }],
  ]);
  family('swept kick', [
    ['Sweep kick long', [o(45, 900, 0, drawn([0, 48, -0.8], [180, 0, 0]))]],
    ['Sweep kick laser', [o(58, 380, 0, { ...drop(72, 45), ...fm(0.5, 2, 70) })]],
    ['Sweep kick upward', [o(50, 500, 0, drawn([0, -7, 0.6], [260, 12, 0])), n(BP, 2000, 8, -8)]],
    ['Distorted gabber kick', [o(48, 620, 0, drop(36, 60))], { dist: 1, eqF: 1300, eqG: 9 }],
  ]);
  family('fm percussion', [
    ['FM metal tick', [o(1730, 55, 0, fm(3.71, 9, 40, { fmFb: 0.5 }))]],
    ['FM tom zap', [o(140, 360, 0, { ...drop(24, 90), ...fm(1.41, 6, 110) })]],
    ['FM clank', [o(233, 520, 0, fm(4.87, 7, 300)), o(611, 260, -6, fm(1.77, 4, 150))]],
    ['FM water drop', [o(520, 170, 0, drawn([0, -5, 0.7], [90, 19, 0]))]],
    ['FM modem burst', [o(880, 70, 0, { wave: 0, ...fm(2.5, 12, 500, { fmMode: 1, fmHz: 137 }), ...rolls(6, 74, 0) })]],
    ['FM robot bongo', [o(340, 130, 0, fm(0.25, 8, 60)), extend([o(510, 120, -1, fm(0.5, 6, 50))], { wait: 120 })]],
    ['FM glass hit', [o(1975, 1500, 0, fm(5.19, 2.2, 700)), o(2960, 900, -8, fm(7.07, 1.4, 300))]],
    ['FM noise sweep', [o(300, 900, 0, { ...fm(11.3, 20, 2000, { fmFb: 1 }), ...drawn([0, 36, -0.4], [800, -24, 0]) })]],
  ]);

  // Every sound brought to about the same peak (worked out by beatlib.test.js --trim).
  const TRIM = { 'Crisp crack snare': -10.1, 'Wire buzz snare': -6.8, 'Snare press roll': -3.9, 'Snare open roll': -4.5, 'Marching snare': -5.6, 'Flam snare': -5.8, 'Wood rim snare': -3.6, 'Concert bass drum': -3.2, 'Marching bass thump': -1.7, 'Jazz bass drum': -3.6, 'Beater click kick': -4.5, 'Double headed boom': -5.3, 'Rack tom high': -3.4, 'Rack tom mid': -3.4, 'Floor tom deep': -3.4, 'Roto tom': -2.6, 'Brushed tom': -1.9, 'Timpani low': -5.6, 'Timpani mid': -5.8, 'Timpani high hard stick': -6.2, 'Timpani roll': -4.6, 'Timpani glide up': -3.3, 'Conga open tone': -2.6, 'Conga slap': -3.2, 'Conga muted bass': -0.2, 'Tumba low open': -2.9, 'Conga heel toe': 0.7, 'Bongo high pop': -2.6, 'Bongo low open': -4, 'Bongo slap': -3.9, 'Bongo finger roll': -1.1, 'Djembe bass': -3, 'Djembe open tone': -4.9, 'Djembe slap': -7.7, 'Djembe flam': -1.8, 'Bodhran low thump': -0.3, 'Bodhran tipper triplet': -1.4, 'Bodhran tight hand': -3.3, 'Bodhran rim knock': -2, 'Tambourine hit': -2.7, 'Tambourine shake': -3.2, 'Tambourine thumb roll': -2.3, 'Headless jingle ring': 0.4, 'Talking drum rise': -2.2, 'Talking drum fall': -1.9, 'Talking drum speech': -0.8, 'Tabla na': -6.5, 'Tabla tin': -1.4, 'Tabla ge bend': -1, 'Tabla dha': -4.7, 'Tabla te te': -2.1, 'Mridangam thom': -2.4, 'Mridangam nam': -6.3, 'Mridangam chapu': -2.8, 'Dhol bass boom': -3.6, 'Dhol treble stick': -4.8, 'Dhol both heads': -5.7, 'Dholak ringing tone': -4.1, 'Dholak bass swoop': -0.6, 'Xylophone low': -3.5, 'Xylophone high': -3.4, 'Xylophone hard clack': -4.3, 'Xylophone roll': -3.5, 'Marimba bass': -2.3, 'Marimba middle': -2.6, 'Marimba high': -2.4, 'Marimba roll': -0.4, 'Marimba hard mallet': -3, 'Vibraphone slow motor': -6, 'Vibraphone fast motor': -6.1, 'Vibraphone motor off': -2.6, 'Vibraphone damped': -5.8, 'Vibraphone chord': -8.9, 'Glockenspiel high': -5.5, 'Glockenspiel low': -5.5, 'Glockenspiel brass beater': -3.3, 'Glockenspiel run': -4, 'Crotale high ping': -6.4, 'Crotale low': -7, 'Crotale bowed swell': -5.4, 'Tubular bell low': -9.1, 'Tubular bell high': -9, 'Church bell FM': -4.5, 'Hand bell shake': -3.3, 'Steel pan high': -5.2, 'Steel pan middle': -4.8, 'Steel pan bass': -2.4, 'Steel pan roll': -3.6, 'Mbira tine': -3.7, 'Mbira low buzz': -1, 'Mbira bottle cap rattle': -6, 'Kalimba soft': 0.2, 'Boomwhacker low': -0.1, 'Boomwhacker middle': -1.3, 'Boomwhacker high': -1.8, 'Bright crash': -5, 'Dark crash': -6.8, 'Choked crash': -5.3, 'Orchestral clash': -7.7, 'Hat foot chick': -0.8, 'Hat tight closed': 0.4, 'Hat bark': -5.1, 'Hat sloshy open': -6.3, 'Hat half open': -4.5, 'Ride stick ping': -4.4, 'Ride washy': -4.7, 'Ride cup bell': -4.9, 'Cymbal swell mallets': -5.4, 'Cymbal short swell': -6, 'Cymbal soft shimmer': -2.4, 'Trash china': -7.5, 'Mini china': -5.7, 'Fast splash': -3.5, 'Dry splash': -4.7, 'Cowbell dry boxy': -7.4, 'Cowbell open clang': -4.5, 'Cowbell muted': -4.8, 'Cha cha bell low': -4.3, 'Agogo high bell': -2.8, 'Agogo low bell': -2.9, 'Agogo two strikes': -2.9, 'Agogo squeeze click': -3.3, 'Triangle open ring': -6, 'Triangle muted': -6.1, 'Triangle flutter roll': -5.3, 'Triangle open and closed': -5.9, 'Dark tam tam': -3.2, 'Bossed gong': -7, 'Wind gong shimmer': -3.9, 'Opera gong rising': -0.9, 'Tam tam crescendo': -4.6, 'Claves high': -1.5, 'Claves low': -2.7, 'Claves son rhythm': -0.7, 'Wood block high': -1.8, 'Wood block low': -2.2, 'Temple block small': -3.2, 'Temple block large': -2.4, 'Cajon bass': -0.5, 'Cajon wire slap': -5.1, 'Cajon finger tap': -0.9, 'Slit drum high': -2.2, 'Slit drum low': -2.3, 'Log drum deep': -0.9, 'Log drum two tongues': -2.7, 'Maraca tap': -0.9, 'Maraca swish': -2.8, 'Maraca roll': -0.3, 'Shekere shake': -4.2, 'Shekere gourd slap': -4.5, 'Shekere double throw': -4.1, 'Cabasa tight rasp': -3.1, 'Cabasa twist': -0.3, 'Ganza steady': -4.9, 'Ganza accent': -5.2, 'Guiro long scrape': 3.9, 'Guiro short zip': 3.8, 'Guiro down up': 1.2, 'Reco reco metal': 1.4, 'Castanet click': -3, 'Castanet double': -3, 'Castanet rattle roll': -3, 'Castanet wooden low': -1.7, 'Piano low note': -6.5, 'Piano middle C': -5.1, 'Piano high': -5.1, 'Piano chord': -9.3, 'Prepared piano': -3.9, 'Clavichord bright': -2.2, 'Clavichord bass': -2.8, 'Clavichord damped': -1.8, 'Cimbalom note': -6.4, 'Cimbalom tremolo': -8.4, 'Cimbalom low wire': -7.2, 'Cupped clap': 3.5, 'Flat palm clap': 0.3, 'Small crowd clap': 0.6, 'Applause burst': -2.2, 'Finger snap dry': 4.3, 'Tongue pop': 0, 'Chest pat': 0.2, 'Thigh pat': 3.5, 'Floor stomp': -2.9, 'Boot heel stomp': -3.2, 'Sub drop long': -0.8, 'Sub drop growl': -0.8, 'Sub wobble': -0.7, 'Filtered noise snare': 0.8, 'Noise snare gated': -0.3, 'Crushed noise snare': -5.6, 'Sweep kick long': -0.8, 'Sweep kick laser': -0.7, 'Sweep kick upward': 0, 'Distorted gabber kick': -9, 'FM metal tick': -0.8, 'FM tom zap': -0.7, 'FM clank': -4, 'FM water drop': -0.6, 'FM modem burst': -0.7, 'FM robot bongo': -0.7, 'FM glass hit': -4.9, 'FM noise sweep': 0 };

  for (const [title, rows] of groups) {
    for (const [name, sound] of rows) {
      const by = TRIM[name] || 0, move = (l) => ({ ...l, level: Math.round(((l.level || 0) + by) * 10) / 10 });
      Object.assign(sound, move(sound));
      if (sound.layers) sound.layers = sound.layers.map(move);
    }
    B.addSounds(title, rows);
  }

  const api = { FAMILIES, CATEGORIES: [...groups.keys()] };
  if (typeof module !== 'undefined') module.exports = api;
  else root.BeatLib = api;
})(this);
