// The heavy work, run in a background worker so the page stays smooth while it is dragged.
// The page sends jobs; nothing here touches the page. Without workers (or in Node) the same code
// runs where it is.
(function engineModule(root) {
  'use strict';

  // The effects a track's chain can hold. Each control is [key, label, min, max, step, start, unit].
  let trouble = ''; // why a plugin could not run, for the page to show
  const stereo = (track) => (track.length > 1 ? track : [track[0], track[0]]);
  const band = (type, freq, gain, q, slope = 12) => ({ type, freq, gain, q, slope, on: true, spectral: false });
  // A band with the modulator assignments (`p.driven`, see modrack.js) that move it: `keys` says which
  // of the effect's settings is which of the band's.
  const drivenBand = (b, p, keys) => {
    const mods = (p.driven || []).filter((l) => keys[l.key]).map((l) => ({ ...l, key: keys[l.key] }));
    return mods.length ? { ...b, mods } : b;
  };
  const eqThree = (p) => [drivenBand(band('lowshelf', 200, p.low, 0.71), p, { low: 'gain' }),
    drivenBand(band('bell', p.midHz, p.mid, 1), p, { mid: 'gain', midHz: 'freq' }),
    drivenBand(band('highshelf', 4000, p.high, 0.71), p, { high: 'gain' })];
  // (A cut at the end of its range is left out, unless something moves it.)
  const moves = (p, key) => (p.driven || []).some((l) => l.key === key);
  const cuts = (p) => [(p.lowHz > 20 || moves(p, 'lowHz')) && drivenBand(band('lowcut', p.lowHz, 0, 0.71, 24), p, { lowHz: 'freq' }),
    (p.highHz < 20000 || moves(p, 'highHz')) && drivenBand(band('highcut', p.highHz, 0, 0.71, 24), p, { highHz: 'freq' })].filter(Boolean);
  // The fixed bands: in linear phase, one long filter (which takes no account of modulation, as
  // the export doesn't).
  const fixedStages = (fixed, linear) => {
    if (!fixed.length) return [];
    // (A band that moves is worked after the linear-phase filter, as the export does.)
    if (linear) {
      const still = fixed.filter((b) => !(b.mods && b.mods.length)), moving = fixed.filter((b) => b.mods && b.mods.length);
      return [still.length && { type: 'linear', bands: still }, moving.length && { type: 'sections', bands: moving }].filter(Boolean);
    }
    return [{ type: 'sections', bands: fixed }];
  };
  // The graph equalizer's bands, as the player can take them a moment at a time: null if it can't
  // (added harmonics are shaped by the whole recording). `quick` takes it anyway, without them, to
  // hear while the exact one is worked out.
  // The graph equalizer's bands with what modulators outside them move (fx.driven, each naming its
  // band). Bands in a group move together.
  const movedBands = (p) => {
    const own = (p.driven || []).length ? p.bands.map((b) => {
      const add = p.driven.filter((l) => b.id !== undefined && l.band === b.id);
      return add.length ? { ...b, mods: [...(b.mods || []), ...add] } : b;
    }) : p.bands;
    return own.map((b, i) => {
      if (!b.group) return b;
      const follow = own.flatMap((a, j) => (j === i || a.group !== b.group ? []
        : (a.mods || []).filter((m) => m.on !== false && m.kind !== 'shift' && ['freq', 'gain', 'q'].includes(m.key))
          .map((m) => ({ kind: 'shift', key: m.key, of: { freq: p.bands[j].freq, gain: p.bands[j].gain, q: p.bands[j].q }, mods: (a.mods || []).filter((x) => x.key === m.key) }))));
      // (One for each setting of each other band.)
      return follow.length ? { ...b, mods: [...(b.mods || []), ...follow] } : b;
    });
  };
  const liveEq = (p, quick) => {
    const { linear } = p, on = movedBands(p).filter((b) => b.on !== false);
    const added = on.filter((b) => b.add && b.add !== 'off'), kept = on.filter((b) => !added.includes(b));
    if (!quick && added.some((b) => b.add === 'harmonics')) return null;
    const fixed = kept.filter((b) => !b.spectral);
    const acting = kept.filter((b) => b.spectral && b.mode !== 'distort' && (b.mode === 'compress' || (b.mods && b.mods.length) || (b.mode === 'transient' && b.solo) || Math.abs(b.gain || 0) >= 0.1));
    const struck = acting.filter((b) => b.mode === 'transient' && b.noFft), moving = acting.filter((b) => !struck.includes(b));
    const dynamic = fixed.filter((b) => b.mode === 'compress');
    const changed = [...fixedStages(fixed, linear), dynamic.length && { type: 'dyneq', bands: dynamic },
      moving.length && { type: 'spectralEq', bands: moving },
      struck.length && { type: 'hiteq', bands: struck },
      ...kept.filter((b) => b.spectral && b.mode === 'distort').map((band) => ({ type: 'distort', band }))].filter(Boolean);
    const sounds = added.filter((b) => b.add !== 'harmonics');
    if (!sounds.length) return changed;
    // New sound is made from what the equalizer is fed, beside it, and laid on top.
    const beside = (stages) => ({ stages, from: [[-1, 1]] });
    return [{ type: 'map', nodes: [beside(changed), ...sounds.map(({ mods, ...band }, n) => beside([{ type: 'add', band, n }]))],
      out: [[0, 1], ...sounds.map((_, n) => [n + 1, 1])] }];
  };
  const FX = {
    // These two show the sound at their place in the chain (spectrumfx.js) and leave it as it is.
    spectrum: {
      looks: true, name: 'Spectrum', group: 'Resonance and spectral', controls: [], params: () => ({ range: 84, size: 4096, peak: false, hold: 3 }),
      live: () => ({ type: 'spectrum' }),
      apply: (DSP, t) => t,
    },
    spectrogram: {
      looks: true, name: 'Spectrogram', group: 'Resonance and spectral', controls: [], params: () => ({ range: 84, size: 4096, freeze: false }),
      live: () => ({ type: 'spectrum' }), // (the same listening stage)
      apply: (DSP, t) => t,
    },
    graph: {
      name: 'Equalizer (graph)', controls: [], params: () => ({ bands: [], linear: false }),
      live: liveEq,
      apply: (DSP, t, sr, p, onsets) => (p.bands.length ? DSP.applyEq(t, sr, movedBands(p), { linear: p.linear, onsets }) : t),
    },
    gain: {
      name: 'Gain', controls: [['db', 'Level', -36, 24, 0.5, 0, ' dB']],
      live: (p) => ({ type: 'gain', ...p }),
      apply: (DSP, t, sr, p) => t.map((ch) => ch.map((v) => v * 10 ** (p.db / 20))),
      stream: () => {
        let was = null;
        return {
          process(p, l, r) {
            const g = 10 ** (p.db / 20), from = was === null ? g : was;
            was = g;
            const ramp = (ch) => Float32Array.from(ch, (v, i) => v * (from + ((g - from) * (i + 1)) / ch.length));
            return [ramp(l), ramp(r)];
          },
        };
      },
    },
    eq: {
      name: 'EQ Three', controls: [['low', 'Low', -18, 18, 0.5, 0, ' dB'], ['mid', 'Mid', -18, 18, 0.5, 0, ' dB'],
        ['midHz', 'Mid at', 100, 8000, 10, 1000, ' Hz'], ['high', 'High', -18, 18, 0.5, 0, ' dB']],
      live: (p) => ({ type: 'sections', bands: eqThree(p) }),
      apply: (DSP, t, sr, p) => DSP.applyEq(t, sr, eqThree(p)),
    },
    filter: {
      name: 'Filter', controls: [['lowHz', 'Low cut', 20, 2000, 5, 20, ' Hz'], ['highHz', 'High cut', 200, 20000, 50, 20000, ' Hz']],
      live: (p) => ({ type: 'sections', bands: cuts(p) }),
      apply: (DSP, t, sr, p) => DSP.applyEq(t, sr, cuts(p)),
    },
    shifter: {
      name: 'Transient shifter', controls: [['lowMs', 'Lows', -10, 10, 0.1, 0, ' ms'], ['midMs', 'Mids', -10, 10, 0.1, 0, ' ms'],
        ['highMs', 'Highs', -10, 10, 0.1, 0, ' ms']],
      // (The player is given the hit markers along with the settings.)
      live: (p) => (p.lowMs || p.midMs || p.highMs || p.driven ? { type: 'shifter', ...p } : []),
      apply: (DSP, t, sr, p, onsets) => DSP.shiftBands(t, sr, onsets, p),
    },
    harmonics: {
      name: 'Harmonics', controls: [['lowHz', 'Make from', 20, 8000, 10, 100, ' Hz'], ['highHz', 'to', 40, 12000, 10, 2000, ' Hz'],
        ['amountDb', 'Level', -48, 0, 1, -12, ' dB'], ['even', 'Even', 0, 1, 0.05, 1, ''], ['odd', 'Odd', 0, 1, 0.05, 0.5, '']],
      live: (p) => ({ type: 'harmonics', lowHz: p.lowHz, highHz: p.highHz, amountDb: p.amountDb, levels: [p.even, p.odd, 0, 0, 0, 0, 0] }),
      apply: (DSP, t, sr, p) => DSP.harmonicsOf(t, sr, { ...p, levels: [p.even, p.odd, 0, 0, 0, 0, 0] }),
    },
    spectral: {
      name: 'Frequency limiter', controls: [['driveDb', 'Drive', 0, 36, 0.5, 0, ' dB'], ['ceilingDb', 'Ceiling', -60, 0, 1, -24, ' dB'],
        ['slope', 'Slope', 0, 6, 0.5, 3, ' dB/oct'], ['smoothing', 'Smoothing', 0, 1, 0.05, 0.5, '']],
      live: (p) => ({ type: 'spectral', ...p }),
      apply: (DSP, t, sr, p) => DSP.spectralLimit(t, sr, p),
    },
    maximiser: {
      name: 'Maximiser (clean limiter)', controls: [['driveDb', 'Drive', 0, 24, 0.5, 6, ' dB'], ['ceilingDb', 'Ceiling', -12, 0, 0.1, -1, ' dB']],
      live: (p) => ({ type: 'max', ...p }),
      apply: (DSP, t, sr, p) => DSP.maximize(t, sr, p),
    },
    limiter: {
      name: 'Waveform limiter', controls: [['driveDb', 'Drive', 0, 36, 0.5, 0, ' dB'], ['ceilingDb', 'Ceiling', -24, 0, 0.1, -0.3, ' dB']],
      live: (p) => ({ type: 'limit', ...p }),
      apply: (DSP, t, sr, p) => DSP.limit(t, p),
    },
    fshift: {
      name: 'Band frequency shifter', controls: [['lowHz', 'From', 20, 20000, 1, 200, ' Hz'], ['highHz', 'To', 20, 20000, 1, 2000, ' Hz'],
        ['shiftHz', 'Shift by', -2000, 2000, 0.1, 0, ' Hz'], ['fineHz', 'Fine', -10, 10, 0.01, 0, ' Hz']],
      live: (p) => ({ type: 'fshift', ...p }),
      apply: (DSP, t, sr, p) => DSP.freqShift(t, sr, p),
    },
    // Runs a VST effect on this computer, through vsthost/vsthost.py. Played live where the page can
    // (see vstlive.js; `vstStreams` tells the background worker so), and worked out first otherwise.
    vst: {
      name: 'VST plugin', controls: [], params: () => ({ id: '', name: '', values: {} }),
      live: (p) => (!p.id ? [] : root.VSTLive ? root.VSTLive.live(p) : root.vstStreams ? [] : null),
      apply: (DSP, t, sr, p) => {
        if (!p.id) return t;
        try {
          return root.VST.processSync(p.id, p.values, t, sr);
        } catch (e) {
          trouble = `VST ${p.name}: ${e.message}`;
          return t;
        }
      },
    },
    // Works on the other tracks, not this one: see duckRegions.
    duck: {
      name: 'Ducker', controls: [['thresholdDb', 'Threshold', -60, 0, 1, -30, ' dB'], ['beforeMs', 'Before', 0, 200, 1, 5, ' ms'],
        ['afterMs', 'After', 5, 1000, 5, 150, ' ms'], ['amountDb', 'Duck by', 0, 48, 1, 12, ' dB'], ['fadeInMs', 'Fade in', 1, 500, 1, 10, ' ms'], ['fadeOutMs', 'Fade out', 1, 2000, 1, 60, ' ms'],
        ['freqHz', 'Band at', 20, 16000, 1, 100, ' Hz'], ['widthOct', 'Width', 0.2, 4, 0.1, 1, ' oct']],
      params: () => ({ targets: [], transient: true, useThreshold: true, thresholdDb: -30, beforeMs: 5, afterMs: 150,
        amountDb: 12, fadeInMs: 10, fadeOutMs: 60, bandOnly: false, freqHz: 100, widthOct: 1 }),
      live: () => [],
      apply: (DSP, t) => t,
    },
    unmix: {
      name: 'Deconstruct (transients, tones, resonances, reverb, noise)', controls: [],
      params: () => (root.Unmix || require('./unmix.js')).fresh(),
      live: (p) => ({ type: 'unmix', ...p }),
      apply: (DSP, t, sr, p) => (root.Unmix || require('./unmix.js')).apply(t, sr, p),
    },
    glitch: {
      name: 'Shatterbox (glitch sequencer)', controls: [['mix', 'Mix', 0, 1, 0.01, 1, ''], ['pan', 'Pan', -1, 1, 0.01, 0, ''], ['volume', 'Volume', 0, 2, 0.01, 1, '']],
      params: () => (root.Shatter || require('./shatter.js')).fresh(),
      stream: (DSP, sr) => { const s = (root.Shatter || require('./shatter.js')).stream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'glitch', ...p }),
      apply: (DSP, t, sr, p) => (root.Shatter || require('./shatter.js')).apply(t, sr, p),
    },
    blockfx: {
      name: 'Spectral Blocks', controls: [['mix', 'Mix', 0, 1, 0.01, 1, '']],
      // A newly added one starts with Contrast on its first block.
      params: () => {
        const lib = root.BlockFx || require('./blockfx.js'), p = lib.fresh();
        p.slots[0] = { ...p.slots[0], type: 'contrast', value: lib.TYPES.contrast.start };
        return p;
      },
      live: (p) => ({ type: 'blockfx', ...p }),
      apply: (DSP, t, sr, p) => (root.BlockFx || require('./blockfx.js')).apply(t, sr, p),
    },
    vise: {
      name: 'Vise (compressor with styles)', controls: [['thresholdDb', 'Threshold', -60, 0, 0.1, -18, ' dB'], ['mix', 'Mix', 0, 2, 0.01, 1, '']],
      params: () => (root.Vise || require('./vise.js')).fresh(),
      live: (p) => ({ type: 'vise', ...p }),
      apply: (DSP, t, sr, p) => (root.Vise || require('./vise.js')).apply(p.inPan || p.outPan ? [t[0], t[1] || t[0]] : t, sr, p),
    },
    ridgeline: {
      name: 'Ridgeline (loudness limiter)', controls: [['gain', 'Gain', 0, 30, 0.1, 0, ' dB'], ['ceiling', 'Ceiling', -30, 0, 0.1, -0.3, ' dB']],
      params: () => (root.Ridgeline || require('./ridgeline.js')).fresh(),
      live: (p) => ({ type: 'ridgeline', ...p }),
      apply: (DSP, t, sr, p) => (root.Ridgeline || require('./ridgeline.js')).apply(t, sr, p),
    },
    flanger: {
      name: 'Flanger', controls: [['hiPassHz', 'Hi pass', 20, 2000, 5, 100, ' Hz'], ['mix', 'Dry/wet', 0, 1, 0.01, 0.5, ''], ['delayMs', 'Delay time', 0.1, 20, 0.05, 2.5, ' ms'],
        ['feedback', 'Feedback', 0, 0.95, 0.01, 0.6, ''], ['lfoAmount', 'LFO amount', 0, 1, 0.01, 1, ''], ['shape', 'LFO shape', 0, 5, 1, 0, ''],
        ['rateHz', 'LFO rate', 0.02, 8, 0.01, 0.11, ' Hz'], ['phase', 'LFO phase', 0, 360, 1, 180, '°'],
        ['envAmount', 'Envelope', -1, 1, 0.01, 0, ''], ['envAttackMs', 'Attack', 0.5, 200, 0.5, 6, ' ms'], ['envReleaseMs', 'Release', 5, 2000, 5, 200, ' ms']],
      // The polarity of the feedback is the ＋/− button beside the pad, not a slider.
      params: () => ({ hiPassHz: 100, mix: 0.5, delayMs: 2.5, feedback: 0.6, negative: 0, followTrack: 0, followOctave: 0, followHold: 1, followMarked: 0, lfoAmount: 1, shape: 0, rateHz: 0.11, phase: 180, envAmount: 0, envAttackMs: 6, envReleaseMs: 200 }),
      get choices() { return { shape: (root.DSP && root.DSP.FLANGE_SHAPES) || [] }; },
      stream: (DSP, sr) => { const s = DSP.flangerStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'flanger', ...p }),
      apply: (DSP, t, sr, p) => DSP.flanger(p.phase % 360 ? stereo(t) : t, sr, p),
    },
    resonator: {
      name: 'Resonator', controls: [['kind', 'Model', 0, 1, 1, 0, ''], ['note', 'Tune (MIDI note)', 24, 96, 1, 48, ''], ['chord', 'Chord', 0, 7, 1, 0, ''], ['decay', 'Decay', 0.05, 10, 0.05, 1.5, ' s'], ['bright', 'Brightness', 0, 1, 0.01, 0.6, ''], ['spread', 'Stereo detune', 0, 50, 1, 6, ' cents'], ['mix', 'Dry/wet', 0, 1, 0.01, 0.6, '']],
      params: () => ({ kind: 0, note: 48, chord: 0, decay: 1.5, bright: 0.6, spread: 6, mix: 0.6, followTrack: 0, followOctave: 0, followHold: 1, followMarked: 0 }),
      get choices() { return { kind: (root.DSP && root.DSP.RESONATOR_KINDS) || [], chord: ((root.DSP && root.DSP.CHORDS) || []).map((c) => c[0]) }; },
      stream: (DSP, sr) => { const s = DSP.resonatorStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'resonator', ...p }),
      apply: (DSP, t, sr, p) => DSP.throughStream(DSP.resonatorStream)(t, sr, p).slice(0, p.spread > 0 ? 2 : t.length),
    },
    body: {
      name: 'Instrument body', controls: [['kind', 'Body', 0, 7, 1, 0, ''], ['note', 'Tune (MIDI note)', 24, 96, 1, 48, ''], ['chord', 'Chord', 0, 7, 1, 0, ''], ['decay', 'Decay', 0.05, 8, 0.05, 1.2, ' s'], ['bright', 'Brightness', 0, 1, 0.01, 0.6, ''], ['position', 'Strike position', 0.02, 0.5, 0.01, 0.2, ''], ['spread', 'Stereo detune', 0, 50, 1, 6, ' cents'], ['mix', 'Dry/wet', 0, 1, 0.01, 0.6, '']],
      params: () => ({ kind: 0, note: 48, chord: 0, decay: 1.2, bright: 0.6, position: 0.2, spread: 6, mix: 0.6, followTrack: 0, followOctave: 0, followHold: 1, followMarked: 0 }),
      get choices() { return { kind: ((root.DSP && root.DSP.BODIES) || []).map((b) => b[0]), chord: ((root.DSP && root.DSP.CHORDS) || []).map((c) => c[0]) }; },
      stream: (DSP, sr) => { const s = DSP.bodyStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'body', ...p }),
      apply: (DSP, t, sr, p) => DSP.throughStream(DSP.bodyStream)(t, sr, p).slice(0, p.spread > 0 ? 2 : t.length),
    },
    formant: {
      name: 'Vowel', controls: [['vowel', 'Vowel: A E I O U', 0, 4, 0.01, 0, ''], ['shift', 'Head size', -12, 12, 0.5, 0, ' st'], ['sharp', 'Sharpness', 0, 1, 0.01, 0.5, ''], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      params: () => ({ vowel: 0, shift: 0, sharp: 0.5, mix: 1 }),
      stream: (DSP, sr) => { const s = DSP.formantStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'formant', ...p }),
      apply: (DSP, t, sr, p) => DSP.throughStream(DSP.formantStream)(t, sr, p).slice(0, t.length),
    },
    bandsplit: {
      name: 'Band split', controls: [['bands', 'Bands', 2, 3, 1, 2, ''], ['hz', 'Crossover', 20, 20000, 1, 200, ' Hz'], ['hz2', 'Upper crossover', 20, 20000, 1, 3000, ' Hz'], ['band', 'Output', 0, 3, 1, 3, '']],
      // In a chain it passes one band (Output). In the chain map it has an output for every band, so
      // each can go its own way; together they add back to the original exactly. The player runs
      // the same zero-phase filters as one long symmetrical one, reading ahead as far as it reaches.
      outputs: (p) => (p.bands >= 3 ? ['Low', 'Mid', 'High'] : ['Low', 'High']),
      // With a band soloed, the others are silent, so only it goes down any wire.
      split: (DSP, t, sr, p) => {
        const all = DSP.bandSplitAll(t, sr, p);
        return (p.band || 0) >= all.length ? all : all.map((band, i) => (i === p.band ? band : band.map((ch) => new Float32Array(ch.length))));
      },
      get choices() { return { band: ['Low band only', 'Mid band only (the high band with 2 bands)', 'High band only (3 bands)', 'All bands (unchanged)'] }; },
      live: ({ hz, hz2, bands, band }) => {
        const count = bands >= 3 ? 3 : 2;
        return (band || 0) >= count ? [] : { type: 'bands', hz, hz2, count, band: band || 0 };
      },
      apply: (DSP, t, sr, p) => DSP.bandSplit(t, sr, p),
    },
    transient: {
      name: 'Transient designer',
      controls: [['mix', 'Mix', 0, 1, 0.01, 1, ''], ['hitMs', 'Hit length', 10, 400, 1, 80, ' ms'], ['attackDb', 'Attack', -24, 12, 0.5, 0, ' dB'], ['sustainDb', 'Sustain', -24, 12, 0.5, 0, ' dB'],
        ['driveDb', 'Drive on the hit', 0, 36, 0.5, 0, ' dB'], ['pitchAmount', 'Pitched copy of the hit', 0, 1, 0.01, 0, ''], ['layer', 'Added sound', 0, 3, 1, 0, ''],
        ['layerDb', 'Added level', -36, 6, 0.5, -12, ' dB'], ['layerHz', 'Thump pitch', 30, 600, 1, 55, ' Hz'], ['layerMs', 'Thump decay', 20, 1000, 1, 180, ' ms'],
        ['noiseHz', 'Click tone', 500, 16000, 10, 6000, ' Hz'], ['noiseMs', 'Click decay', 2, 200, 1, 25, ' ms']],
      params: () => ({ mix: 1, hitMs: 80, attackDb: 0, sustainDb: 0, driveDb: 0, pitchAmount: 0, layer: 0, layerDb: -12, layerHz: 55, layerMs: 180, noiseHz: 6000, noiseMs: 25, pitchEnv: [[0, 24], [0.2, 0], [1, 0]] }),
      get choices() { return { layer: ['None', 'Sine thump', 'Noise click', 'Thump and click'] }; },
      // Works from the hit markers, which the player is given along with the settings.
      // With `spectral` on it finds the hits itself and works per frequency (BlockFx.hitStream).
      live: (p) => ({ type: p.spectral ? 'hitspec' : 'transient', ...p }),
      apply: (DSP, t, sr, p, onsets) => (p.spectral ? (root.BlockFx || require('./blockfx.js')).hitApply(t, sr, p) : DSP.transientDesign(t, sr, p, p.useHits || onsets || [])),
    },
    sublevel: {
      name: 'Sub leveler', controls: [['freqHz', 'Below', 30, 300, 1, 120, ' Hz'], ['targetDb', 'Target', -40, -3, 0.5, -20, ' dB'],
        ['amount', 'Amount', 0, 1, 0.01, 1, ''], ['speedMs', 'Speed', 20, 2000, 10, 100, ' ms'], ['boostDb', 'Most lift', 0, 24, 0.5, 12, ' dB']],
      stream: (DSP, sr) => { const s = DSP.subLevelStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'sublevel', ...p }),
      apply: (DSP, t, sr, p) => DSP.subLevel(t, sr, p),
    },
    multiband: {
      name: 'Multiband compressor', controls: [
        ['lowHz', 'Low / mid split', 40, 1000, 5, 200, ' Hz'], ['highHz', 'Mid / high split', 1000, 12000, 50, 3000, ' Hz'],
        ['lowThr', 'Low threshold', -60, 0, 0.5, -24, ' dB'], ['lowRatio', 'Low ratio', 1, 20, 0.1, 2, ' :1'], ['lowGain', 'Low gain', -18, 18, 0.5, 0, ' dB'],
        ['midThr', 'Mid threshold', -60, 0, 0.5, -24, ' dB'], ['midRatio', 'Mid ratio', 1, 20, 0.1, 2, ' :1'], ['midGain', 'Mid gain', -18, 18, 0.5, 0, ' dB'],
        ['highThr', 'High threshold', -60, 0, 0.5, -24, ' dB'], ['highRatio', 'High ratio', 1, 20, 0.1, 2, ' :1'], ['highGain', 'High gain', -18, 18, 0.5, 0, ' dB'],
        ['attackMs', 'Attack', 0.1, 200, 0.1, 10, ' ms'], ['releaseMs', 'Release', 5, 1000, 1, 120, ' ms'], ['mix', 'Amount', 0, 1, 0.01, 1, '']],
      stream: (DSP, sr) => { const s = DSP.multibandStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'multiband', ...p }),
      apply: (DSP, t, sr, p) => {
        const out = DSP.multibandStream(sr).process(p, t[0], t[1] || t[0]);
        return t.length > 1 ? out : [out[0]];
      },
    },
    compressor: {
      name: 'Compressor', controls: [['detect', 'Detection', 0, 1, 1, 0, ''], ['thresholdDb', 'Threshold', -60, 0, 0.5, -18, ' dB'],
        ['ratio', 'Ratio', 1, 50, 0.5, 4, ':1'], ['attackMs', 'Attack', 0, 200, 0.5, 10, ' ms'], ['releaseMs', 'Release', 5, 1000, 5, 150, ' ms'],
        ['kneeDb', 'Knee', 0, 24, 1, 6, ' dB'], ['rmsMs', 'RMS window', 1, 100, 1, 10, ' ms'], ['makeupDb', 'Make-up gain', 0, 30, 0.5, 0, ' dB'],
        ['mix', 'Mix', 0, 1, 0.01, 1, '']],
      get choices() { return { detect: ['Peak', 'RMS'] }; },
      stream: (DSP, sr) => { const s = DSP.compressorStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'compressor', ...p }),
      apply: (DSP, t, sr, p) => {
        const out = DSP.compressorStream(sr).process(p, t[0], t[1] || t[0]);
        return t.length > 1 ? out : [out[0]];
      },
    },
    multifilter: {
      name: 'Multi filter',
      controls: [['type', 'Type', 0, 33, 1, 3, ''], ['cutoff', 'Cutoff', 20, 20000, 1, 1000, ' Hz', 'log'], ['res', 'Resonance', 0, 1, 0.01, 0.3, ''],
        ['drive', 'Drive', 0.2, 10, 0.1, 1, ''], ['vary', 'Var', 0, 1, 0.01, 0.3, ''], ['mix', 'Mix', 0, 1, 0.01, 1, '']],
      params: () => ({ type: 3, cutoff: 1000, res: 0.3, drive: 1, vary: 0.3, mix: 1 }),
      get choices() { return { type: (root.Modular || require('./modular.js')).MODULES.multi.params[0].names }; },
      stream: (DSP, sr) => (root.Modular || require('./modular.js')).filterStream(sr),
      // (Its own "type" is which filter; the stage's "type" is which effect, so the first travels as filterType.)
      live: (p) => ({ ...p, type: 'multifilter', filterType: p.type }),
      apply: (DSP, t, sr, p) => {
        const out = (root.Modular || require('./modular.js')).filterStream(sr).process(p, t[0], t[1] || t[0]);
        return t.length > 1 ? out : [out[0]];
      },
    },
    patch: {
      name: 'Patch effect', controls: [['m1', 'Macro 1', 0, 1, 0.01, 0, ''], ['m2', 'Macro 2', 0, 1, 0.01, 0, ''], ['m3', 'Macro 3', 0, 1, 0.01, 0, ''], ['m4', 'Macro 4', 0, 1, 0.01, 0, ''],
        ['mix', 'Mix', 0, 1, 0.01, 1, '']],
      params: () => ({ m1: 0, m2: 0, m3: 0, m4: 0, mix: 1, patch: (root.Modular || require('./modular.js')).PRESETS.effect['Envelope filter']() }),
      stream: (DSP, sr) => { const s = (root.Modular || require('./modular.js')).stream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'patch', ...p }),
      apply: (DSP, t, sr, p) => {
        const out = (root.Modular || require('./modular.js')).stream(sr).process(p, t[0], t[1] || t[0]);
        return t.length > 1 || (root.Modular || require('./modular.js')).stereo(p.patch) ? out : [out[0]];
      },
    },
    clipper: {
      name: 'Clipper', controls: [['thresholdDb', 'Threshold', -36, 0, 0.1, 0, ' dB'], ['softness', 'Softness', 0, 1, 0.01, 0, ''],
        ['makeup', 'Make-up gain', 0, 1, 1, 0, ''], ['outDb', 'Output', -24, 12, 0.5, 0, ' dB']],
      get choices() { return { makeup: ['Off', 'On'] }; },
      stream: (DSP) => ({ process: (p, l, r) => DSP.clipper([l, r], p) }),
      live: (p) => ({ type: 'clipper', ...p }),
      apply: (DSP, t, sr, p) => DSP.clipper(t, p),
    },
    trash: {
      name: 'Trash (distortion)', controls: [['shape', 'Shape', 0, 11, 1, 0, ''], ['drive', 'Drive', 0, 48, 0.5, 12, ' dB'], ['style', 'Style', 0, 1, 0.01, 0.5, ''],
        ['tilt', 'Tilt', -12, 12, 0.5, 0, ' dB'], ['cutoff', 'Cutoff', 200, 20000, 10, 20000, ' Hz'], ['scream', 'Scream', 0, 1, 0.01, 0, ''],
        ['mix', 'Mix', 0, 1, 0.01, 1, ''], ['outDb', 'Output', -24, 12, 0.5, 0, ' dB'], ['auto', 'Auto gain', 0, 1, 1, 1, '']],
      // Controls drawn as a list of names rather than a slider.
      get choices() { return { shape: (root.DSP && root.DSP.TRASH_SHAPES) || [], auto: ['Off', 'On'] }; },
      stream: (DSP, sr) => { const s = DSP.trashStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'trash', ...p }),
      apply: (DSP, t, sr, p) => DSP.trashFx(t, sr, p),
    },
    delayfx: {
      name: 'Delay', controls: [['timeMs', 'Time', 1, 2000, 1, 375, ' ms'], ['feedback', 'Feedback', 0, 0.95, 0.01, 0.4, ''],
        ['toneHz', 'Tone', 500, 20000, 50, 6000, ' Hz'], ['pingPong', 'Ping-pong', 0, 1, 0.05, 0, ''], ['mix', 'Mix', 0, 1, 0.01, 0.3, '']],
      stream: (DSP, sr) => { const s = DSP.delayStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'delayfx', ...p }),
      apply: (DSP, t, sr, p) => DSP.delayEcho(p.pingPong ? stereo(t) : t, sr, p),
    },
    reverb: {
      name: 'Reverb', choices: { mode: ['Large room', 'Small room', 'Medium room', 'Bright room', 'Large chamber', 'Dense room', 'Dark room', 'Dark chamber', 'Deep space', 'Nebula', 'Glass orbit', 'Abyss'] },
      controls: [['blend', 'Mix', 0, 100, 1, 30, ' %'], ['preMs', 'Predelay', 0, 200, 1, 10, ' ms'], ['decay', 'Decay', 0.1, 100, 0.01, 2, ' s', 'log'],
        ['loCut', 'Lo cut', 0, 1000, 5, 0, ' Hz'], ['hiCut', 'Hi cut', 500, 20000, 10, 6000, ' Hz', 'log'], ['depth', 'Depth', 0, 100, 1, 50, ' %'],
        ['mode', 'Reverb mode', 0, 11, 1, 0, ''],
        ['earlySize', 'Early size', 10, 1000, 1, 120, ' ms'], ['earlyShape', 'Gate', 0, 1, 0.01, 0, ''], ['earlyCross', 'Early cross', 0, 1, 0.01, 0.1, ''], ['earlyRate', 'Early mod rate', 0, 5, 0.01, 0.5, ' Hz'], ['earlyDepth', 'Early mod depth', 0, 1, 0.01, 0.3, ''],
        ['earlySend', 'Early send', 0, 1, 0.01, 0.5, ''], ['diffusion', 'Diffusion', 0, 1, 0.01, 0.8, ''], ['space', 'Space', 0, 100, 1, 0, ' %'],
        ['lateSize', 'Late size', 0, 1, 0.01, 0.6, ''], ['lateCross', 'Late cross', 0, 1, 0.01, 0.5, ''], ['lateRate', 'Late mod rate', 0, 5, 0.01, 0.8, ' Hz'], ['lateDepth', 'Late mod depth', 0, 1, 0.01, 0.3, ''],
        ['bass', 'Bass ×', 0.25, 2, 0.05, 1, ''], ['bassFreq', 'Bass below', 80, 1000, 5, 250, ' Hz'], ['highMult', 'High ×', 0.1, 1.5, 0.05, 0.6, ''], ['highFreq', 'High above', 1000, 12000, 50, 4000, ' Hz'], ['width', 'Width', 0, 1, 0.05, 1, '']],
      stream: (DSP, sr) => { const s = DSP.reverbStream(sr); return { process: (p, l, r) => s.process(p, l, r) }; },
      live: (p) => ({ type: 'reverb', ...p }),
      apply: (DSP, t, sr, p) => DSP.reverbFx(p.width ? stereo(t) : t, sr, p),
    },
    widener: {
      name: 'Widener', controls: [['amount', 'Amount', 0, 1, 0.05, 0.4, ''], ['spreadMs', 'Spread', 0.5, 12, 0.5, 3, ' ms'],
        ['keepBelowHz', 'Keep below', 20, 500, 10, 150, ' Hz']],
      live: (p) => ({ type: 'widen', ...p }),
      apply: (DSP, t, sr, p) => DSP.widen(stereo(t), sr, p),
    },
  };

  // An effect's live stages, each named after the effect (so the player keeps it from one change to
  // the next) and given the effect's modulation curves, which it follows as it plays. Null or
  // undefined when the effect can't be played as it goes.
  // Effects that take modulator assignments in with their settings (the others that can be moved are
  // the ones with a `stream`, worked a block at a time).
  const TAKES_DRIVEN = ['eq', 'filter', 'transient', 'shifter', 'graph'];
  // The settings of an effect that modulators can be assigned to: every number of one worked a block
  // at a time, and these of the others.
  const MOVABLE = { eq: ['low', 'mid', 'midHz', 'high'], filter: ['lowHz', 'highHz'], shifter: ['lowMs', 'midMs', 'highMs'],
    transient: ['mix', 'attackDb', 'sustainDb', 'driveDb', 'pitchAmount', 'layerDb', 'layerHz', 'noiseHz'] };
  const modKeys = (type) => {
    const def = FX[type];
    if (!def) return [];
    if (MOVABLE[type]) return MOVABLE[type];
    return def.stream ? def.controls.map((c) => c[0]).filter((key) => !(def.choices && def.choices[key])) : [];
  };
  const settingsOf = (fx) => (fx.driven && fx.driven.length && TAKES_DRIVEN.includes(fx.type) ? { ...fx.params, driven: fx.driven } : fx.params);

  // Curves on an effect that can't be worked a block at a time: it is worked out whole (see stepped),
  // so is not played as it goes.
  const curvedWhole = (fx) => !FX[fx.type].stream && !!fx.auto && fx.auto.some((a) => !a.off && a.points && a.points.length);
  // Switched on and off over the song (its own switch, or its group's): worked out ahead, not live.
  const gates = (fx) => [fx.onAuto, fx.group && fx.group.onAuto, fx.modGate].filter((a) => a && !a.off && a.blocks && a.blocks.length);
  // Played all the same where it can be: the stage's settings are worked out beforehand for every level
  // the curves pass through, and the player picks the one for where it has got to (see curved in
  // live.js). So a curve being edited is heard at once, without the song being reworked first.
  const LEVELS = 100;
  const tables = new WeakMap();
  function curveStages(fx, quick) {
    const make = FX[fx.type].live;
    if (!make) return null;
    const curves = fx.auto.filter((a) => !a.off && a.points.length), base = settingsOf(fx);
    const version = JSON.stringify([fx.type, base, curves, !!quick]);
    const kept = tables.get(fx);
    if (kept && kept.version === version) return kept.stages;
    const D = root.DSP || require('./dsp.js');
    const level = (at) => curves.map((c) => Math.round(D.entryAt(c, at) * LEVELS));
    const drawn = curves.some((c) => c.layers?.length || c.points.some((p) => p.length > 2));
    let stages = [].concat(make(base, quick) || []);
    const sets = stages.map(() => ({}));
    const seen = new Set();
    // False once a level needs other stages than the rest: such an effect is worked out ahead instead.
    const add = (levels) => {
      const key = levels.join();
      if (seen.has(key)) return true;
      seen.add(key);
      const flat = curves.map((c, i) => ({ ...c, points: [[0, levels[i] / LEVELS]] }));
      const made = [].concat(make(D.withCurves(base, flat, 0), quick) || []);
      if (made.length !== stages.length || made.some((s, i) => s.type !== stages[i].type)) return false;
      made.forEach((s, i) => { sets[i][key] = s; });
      return true;
    };
    const marks = [...new Set(curves.flatMap((c) => [c.points, ...(c.layers || []).map((l) => l.points)].flatMap((points) => points.map((p) => p[0]))))].sort((a, b) => a - b);
    let ok = stages.length > 0 && !stages.some((s) => s.type === 'map') && add(level(marks[0]));
    // Bends and LFOs go where the points don't: a lone curve gets every level, several are looked at
    // all along (and for a while past their ends).
    if (drawn && curves.length === 1) for (let v = 0; ok && v <= LEVELS; v++) ok = add([v]);
    else if (drawn) {
      const end = marks[marks.length - 1] + 480000, step = Math.max(256, Math.ceil((end - marks[0]) / 4000));
      for (let at = marks[0]; ok && at <= end; at += step) ok = add(level(at));
    }
    for (let m = 1; ok && !drawn && m < marks.length; m++) {
      const a = marks[m - 1], b = marks[m], from = level(a), to = level(b);
      const steps = Math.max(1, 2 * Math.max(...from.map((v, i) => Math.abs(to[i] - v))));
      for (let k = 1; ok && k <= steps; k++) ok = add(level(a + ((b - a) * k) / steps));
    }
    stages = ok ? stages.map((s, i) => ({ ...s, table: { curves: curves.map((c) => ({ points: c.points.map((p) => p.slice()), layers: c.layers && c.layers.map((l) => ({ ...l, points: l.points.map((p) => p.slice()) })), per: c.per, bpm: c.bpm })), levels: LEVELS, sets: sets[i] } })) : null;
    tables.set(fx, { version, stages });
    return stages;
  }
  const canLive = (fx, quick) => !!FX[fx.type].live && !gates(fx).length && FX[fx.type].live(fx.params, quick) !== null && (!curvedWhole(fx) || !!curveStages(fx, quick));
  function liveStages(fx, quick) {
    if (gates(fx).length) return null;
    const stages = curvedWhole(fx) ? curveStages(fx, quick) : FX[fx.type].live && FX[fx.type].live(settingsOf(fx), quick);
    if (!stages) return null;
    const curves = (fx.auto || []).filter((a) => !a.off && a.points.length);
    const mods = [...(fx.mods || []).filter((m) => m.on !== false).map((m) => ({ ...m })), // a copy, with the follower's levels
      ...(FX[fx.type].stream ? fx.driven || [] : [])];
    const follow = FX[fx.type].stream ? { ...(curves.length ? { curves } : null), ...(mods.length ? { mods } : null) } : null;
    const named = (s) => ({ ...s, ...(fx.id ? { sid: `${fx.id}.${s.type}${s.n === undefined ? '' : s.n}` } : null) });
    // (The stages the equalizer lays out side by side are named after it too.)
    const within = (s) => (s.type === 'map' && fx.type === 'graph' ? { ...s, nodes: s.nodes.map((node) => ({ ...node, stages: node.stages.map(named) })) } : s);
    return [].concat(stages).map((s) => named({ ...within(s), ...follow }));
  }

  // A wire marked `back` sends an output to an earlier input: { times (0 is for ever), level, delayMs }.
  // It is laid out as that many more passes through the effects in the loop, each a delay later and
  // quieter by the level. "For ever" stops once a pass would be 60 dB down.
  const rounds = (wire) => (wire.times === 0 ? Math.min(40, Math.ceil(60 / -Math.min(-1.5, wire.level || 0))) : Math.max(1, wire.times || 1));
  function unroll(chain, patched) {
    const list = [...chain], wires = patched.filter((w) => !w.back);
    for (const [n, back] of patched.filter((w) => w.back).entries()) {
      const reach = (start, next) => {
        const seen = new Set([start]);
        for (const id of seen) for (const w of wires) if (next(w)[0] === id) seen.add(next(w)[1]);
        return seen;
      };
      const down = reach(back.to, (w) => [w.from, w.to]), up = reach(back.from, (w) => [w.to, w.from]);
      const loop = new Set([...down].filter((id) => up.has(id) && id !== 'in' && id !== 'out'));
      if (!loop.has(back.to) || !loop.has(back.from)) continue;
      // Only what was there before this wire is repeated.
      const inner = wires.filter((w) => loop.has(w.from) && loop.has(w.to));
      const leaving = wires.filter((w) => loop.has(w.from) && !loop.has(w.to));
      const originals = list.filter((f) => loop.has(f.id));
      let last = back.from;
      for (let k = 1; k <= rounds(back) && list.length < 240; k++) {
        const copy = (id) => `${id}~${n}.${k}`, echo = `echo~${n}.${k}`;
        list.push(...originals.map((f) => ({ ...f, id: copy(f.id) })),
          { id: echo, type: 'delay', on: true, params: { ms: back.delayMs || 0 } });
        wires.push({ from: last, to: echo, level: back.level === undefined ? -6 : Math.min(back.times === 0 ? -1.5 : 12, back.level) },
          { from: echo, to: copy(back.to), level: 0 },
          ...inner.map((w) => ({ ...w, from: copy(w.from), to: copy(w.to) })),
          ...leaving.map((w) => ({ ...w, from: copy(w.from) })));
        last = copy(back.from);
      }
    }
    return { list, wires };
  }

  // The order to work a wired chain in: each effect after everything that feeds it, and only those
  // that lead to the output. Wires are { from, to, level (dB) }, between effect ids, 'in' and 'out'.
  // Returns { nodes: [{ fx, from: [[index, gain]] }], out: [[index, gain]] }, index -1 being the input.
  function route(chain, patched) {
    const { list, wires } = unroll(chain, patched);
    const nodes = [], at = new Map([['in', -1]]), visiting = new Set();
    const feeding = (to) => wires.filter((w) => w.to === to).map((w) => [visit(w.from), w.level <= -60 ? 0 : 10 ** ((w.level || 0) / 20), w.port ?? -1])
      .filter(([i]) => i !== null);
    function visit(id) {
      if (at.has(id)) return at.get(id);
      const fx = list.find((f) => f.id === id);
      if (!fx || visiting.has(id)) return null;
      visiting.add(id);
      const from = feeding(id);
      nodes.push({ fx, from });
      at.set(id, nodes.length - 1);
      return nodes.length - 1;
    }
    const out = feeding('out');
    return { nodes, out };
  }

  // Sounds added together, each at its own gain.
  function blend(parts, channels, length) {
    return Array.from({ length: Math.max(channels, ...parts.map(([t]) => t.length)) }, (_, c) => {
      const out = new Float32Array(length);
      for (const [track, gain] of parts) {
        const ch = track[Math.min(c, track.length - 1)];
        for (let i = 0; i < length; i++) out[i] += (ch[i] || 0) * gain;
      }
      return out;
    });
  }

  // A chain whose effects are wired into paths rather than a line is handled as one effect.
  FX.map = {
    name: 'Chain map', hidden: true, controls: [],
    live: ({ nodes: list, wires }, quick) => {
      // Holding the volume means measuring the whole result, so it is worked out first.
      if (wires.some((w) => w.back && w.keepVolume)) return null;
      const { nodes, out } = route(list, wires);
      // A node with several outputs (a band split) becomes one player node for each output that is
      // wired on. A wire that names no output carries all of them together: the sound as it came.
      const staged = [], at = []; // at[i]: where node i went, as a function of the output wanted
      const moved = (from) => from.flatMap(([i, gain, port]) => (i < 0 ? [[-1, gain]] : at[i](port).map((to) => [to, gain])));
      for (const { fx, from } of nodes) {
        const def = fx.on ? FX[fx.type] : null;
        const add = (stages, wires) => (stages ? staged.push({ id: fx.id, stages, from: wires }) - 1 : staged.push(null) - 1);
        const inputs = moved(from);
        if (def && def.split) {
          const count = def.outputs(fx.params).length, solo = fx.params.band || 0, made = [];
          const port = (p) => made[p] ?? (made[p] = add(p < 0 ? [] : liveStages({ ...fx, params: { ...fx.params, band: p } }, quick)
            .map((s) => ({ ...s, sid: `${s.sid || 'bands'}.${p}` })), inputs));
          at.push((wanted) => {
            if (wanted < 0) return [port(solo < count ? solo : -1)];
            const p = Math.min(wanted, count - 1);
            return solo < count && p !== solo ? [] : [port(p)];
          });
        } else {
          const index = add(def ? liveStages(fx, quick) : [], inputs);
          at.push(() => [index]);
        }
      }
      const ends = moved(out);
      // Very many passes are more than can be done while playing: those are worked out first.
      // A plugin keeps its own state, so one can't be gone round more than once as it plays.
      const twice = wires.some((w) => w.back) && nodes.some((n) => n.type === 'vst');
      return twice || staged.includes(null) || staged.length > 48 ? null : { type: 'map', nodes: staged, out: ends };
    },
    apply: (DSP, t, sr, { nodes: list, wires }, onsets) => {
      const run = (patched) => {
        const { nodes, out } = route(list, patched), made = [];
        // A node with several outputs (a band split) keeps each as made[i].ports[port].
        // A wire that names no output of such a node carries all of them added together: the whole sound.
        const mix = (from) => blend(from.flatMap(([i, gain, port]) => (i < 0 ? [[t, gain]] : made[i].ports
          ? (port < 0 ? made[i].ports.map((band) => [band, gain]) : [[made[i].ports[Math.min(port, made[i].ports.length - 1)], gain]])
          : [[made[i], gain]])), t.length, t[0].length);
        for (const { fx, from } of nodes) {
          const input = mix(from), def = FX[fx.type];
          if (fx.on && def && def.split) made.push({ ports: def.split(DSP, input, sr, fx.params) });
          else made.push(fx.on && def ? applyFx(DSP, fx, input, sr, onsets) : input);
        }
        return mix(out);
      };
      const result = run(wires);
      if (!wires.some((w) => w.back && w.keepVolume)) return result;
      // As loud as the same wiring with no feedback at all, however many times it goes round.
      const power = (chs) => chs.reduce((sum, ch) => sum + ch.reduce((s, v) => s + v * v, 0), 0) / chs.length;
      const now = power(result);
      if (!now) return result;
      const gain = Math.sqrt(power(run(wires.filter((w) => !w.back))) / now);
      return result.map((ch) => ch.map((v) => v * gain));
    },
  };

  // A level a panel's modulator moves: put at the end of a track's chain (see panelmod.js).
  FX.panelvol = {
    name: 'Volume modulation', hidden: true, controls: [['level', 'Volume', 0, 32, 0.001, 1]], params: () => ({ level: 1 }),
    live: (p) => ({ type: 'panelvol', ...p }),
    apply: (DSP, t, sr, p) => t.map((ch) => ch.map((v) => v * p.level)),
    stream: () => {
      let was = null;
      return {
        process(p, l, r) {
          const g = p.level, from = was === null ? g : was;
          was = g;
          const ramp = (ch) => Float32Array.from(ch, (v, i) => v * (from + ((g - from) * (i + 1)) / ch.length));
          return [ramp(l), ramp(r)];
        },
      };
    },
  };

  // A track's mute, switched over the song: put at the end of its chain (see chainOf).
  FX.onoff = { name: 'Mute automation', hidden: true, controls: [], params: () => ({}), apply: (DSP, t) => t };

  // The wait on the way round a feedback loop.
  FX.delay = {
    name: 'Delay', hidden: true, controls: [],
    live: ({ ms }) => ({ type: 'echo', ms }),
    apply: (DSP, t, sr, { ms }) => {
      const by = Math.round((ms / 1000) * sr);
      return t.map((ch) => {
        const out = new Float32Array(ch.length);
        out.set(ch.subarray(0, Math.max(0, ch.length - by)), Math.min(by, ch.length));
        return out;
      });
    },
  };

  // An effect whose settings follow curves over time (see DSP.autoValues): worked through in short
  // blocks, each with the settings the curves give at its middle. Only the effects that can be
  // worked block by block (those with a `stream`) can be modulated.
  const curved = (fx) => !!(FX[fx.type] && FX[fx.type].stream) && ((!!fx.auto && fx.auto.some((a) => !a.off && a.points && a.points.length)) || (!!fx.mods && fx.mods.some((m) => m.on !== false)) || !!(fx.driven && fx.driven.length));
  // Curves on an effect with no `stream`: the whole input is put through it once for each of the
  // settings the curves pass through (at most 24), and these are faded between as the song goes.
  function stepped(DSP, fx, curves, input, sr, onsets) {
    const n = input[0].length, BLOCK = curves.some((c) => c.layers?.length || c.points.some((p) => p.length > 2)) ? 512 : Math.max(256, Math.round(sr * 0.05));
    let at = [], sets = new Map();
    for (let steps = 24; steps >= 1; steps = Math.floor(steps / 2)) {
      at = []; sets = new Map();
      for (let i = 0; i <= Math.ceil(n / BLOCK); i++) {
        const flat = curves.map((a) => ({ ...a, points: [[0, Math.round(DSP.entryAt(a, i * BLOCK) * steps) / steps]] }));
        const key = flat.map((a) => a.points[0][1]).join();
        if (!sets.has(key)) sets.set(key, flat);
        at.push(key);
      }
      if (sets.size <= 24) break;
    }
    const made = new Map([...sets].map(([key, flat]) => [key, FX[fx.type].apply(DSP, input, sr, settingsOf({ ...fx, params: DSP.withCurves(fx.params, flat, 0) }), onsets)]));
    if (made.size === 1) return made.get(at[0]);
    return made.get(at[0]).map((first, c) => {
      const out = new Float32Array(first.length);
      for (let i = 0; i < out.length; i++) {
        const k = Math.min(at.length - 2, Math.floor(i / BLOCK)), t = Math.min(1, i / BLOCK - k);
        out[i] = made.get(at[k])[c][i] * (1 - t) + made.get(at[k + 1])[c][i] * t;
      }
      return out;
    });
  }
  // An effect switched over the song is fed only while it is on, so its echoes ring out after; while
  // it is off the sound goes past it. ('onoff' is a track's mute: nothing goes past.)
  function applyFx(DSP, fx, input, sr, onsets) {
    const autos = gates(fx);
    if (!autos.length) return plainFx(DSP, fx, input, sr, onsets);
    const env = DSP.onEnvelope(autos, input[0].length, sr);
    if (env.every((v) => v === 1)) return plainFx(DSP, fx, input, sr, onsets);
    const fed = input.map((ch) => { const out = new Float32Array(ch.length); for (let i = 0; i < ch.length; i++) out[i] = ch[i] * env[i]; return out; });
    if (fx.type === 'onoff') return fed;
    if (env.every((v) => v === 0)) return input;
    const wet = plainFx(DSP, fx, fed, sr, onsets);
    return Array.from({ length: Math.max(wet.length, input.length) }, (_, c) => {
      const w = wet[c] || wet[0], d = input[c] || input[0], out = new Float32Array(w.length);
      for (let i = 0; i < w.length; i++) out[i] = w[i] + (i < d.length ? d[i] * (1 - env[i]) : 0);
      return out;
    });
  }
  function plainFx(DSP, fx, input, sr, onsets) {
    if (curvedWhole(fx)) return stepped(DSP, fx, fx.auto.filter((a) => !a.off && a.points.length), input, sr, onsets);
    if (!curved(fx)) return FX[fx.type].apply(DSP, input, sr, settingsOf(fx), onsets);
    // Modulators can be quicker than curves: with them, blocks as short as the player's.
    const stream = FX[fx.type].stream(DSP, sr), [l, r] = stereo(input), n = l.length, fine = DSP.quick([...(fx.mods || []), ...(fx.driven || [])]), BLOCK = fine ? DSP.HIT_BLOCK : fx.driven && fx.driven.length ? 128 : 256;
    const out = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i += BLOCK) {
      const m = Math.min(BLOCK, n - i);
      // Settings are those of the block's middle. Moved by hits, those of its end: an effect eases
      // from the last block's to these across the block, so it is then where it should be, not behind.
      const at = fine ? i + m : i + m / 2;
      const set = DSP.withCurves(fx.params, fx.auto, at);
      Object.assign(set, DSP.modValues([...(fx.mods || []), ...(fx.driven || [])], at, sr, set));
      const done = stream.process(set, l.subarray(i, i + m), r.subarray(i, i + m));
      out[0].set(done[0], i);
      out[1].set(done[1], i);
    }
    return input.length > 1 ? out : [out[0]];
  }

  // The effects in a chain, those inside a wired one included.
  const inside = (chain) => chain.flatMap((fx) => (fx.type === 'map' ? [fx, ...fx.params.nodes] : [fx]));

  // A track through its chain, first effect first; those switched off are passed over.
  // A short sound on a long timeline is mostly silence after it: only the part with sound (and two
  // seconds for filters to ring out) is worked on. The start is left where it is, so anything that
  // goes by position in the song is unchanged. Plugins may ring for longer, so they get it all.
  // The largest a setting gets, with its curves and modulators.
  const most = (fx, key) => [...(fx.auto || []), ...(fx.curves || [])].reduce((v, a) => (a.key === key && a.points?.length ? Math.max(v, ...[a.max].filter(Number.isFinite)) : v),
    (fx.mods || []).reduce((v, m) => (m.key === key && m.on !== false ? Math.max(v, ...[m.min, m.max].filter(Number.isFinite)) : v), fx.params[key] || 0));
  // How often something fed back goes round before it is 60 dB down.
  const passes = (feedback) => (feedback > 0 ? Math.log(0.001) / Math.log(Math.min(0.97, feedback)) : 0);
  // Seconds an echo or a reverb goes on after the sound.
  function echoTail(fx) {
    if (fx.type === 'delayfx') return (most(fx, 'timeMs') / 1000) * (1 + passes(most(fx, 'feedback')));
    if (fx.type === 'reverb') return most(fx, 'preMs') / 1000 + most(fx, 'decay') * Math.max(1, most(fx, 'bass'));
    if (fx.type === 'flanger') return (Math.max(43, most(fx, 'delayMs')) * 2 * passes(Math.abs(most(fx, 'feedback')))) / 1000;
    return 0;
  }
  function chainSpan(track, sr, on) {
    const total = track[0].length;
    if (inside(on).some((fx) => fx.type === 'vst')) return total;
    let end = 0;
    for (const ch of track) {
      let i = total;
      while (i > end && !ch[i - 1]) i--;
      end = Math.max(end, i);
    }
    // Echoes going round a loop ring on after the sound.
    const ringing = on.flatMap((f) => (f.type === 'map' ? f.params.wires.filter((w) => w.back) : []))
      .reduce((ms, w) => ms + rounds(w) * (w.delayMs || 0), 0);
    // Resonators ring for their decay after it.
    const rung = inside(on).reduce((s, f) => s + (f.type === 'resonator' || f.type === 'body' ? f.params.decay || 0 : 0), 0);
    // (A glitch sequencer's echoes go on too.)
    const echoed = inside(on).some((f) => f.type === 'glitch' || (f.type === 'blockfx' && f.params.delay)) ? 6 : 0;
    // (And a patch's feedback loops.)
    const patched = inside(on).reduce((s, f) => s + (f.type === 'patch' && f.params.patch ? (root.Modular || require('./modular.js')).ringing(f.params.patch) : 0), 0);
    // (And whatever else says it rings on.)
    const tails = inside(on).reduce((s, f) => s + (FX[f.type]?.more?.tail ? FX[f.type].more.tail(f.params) : 0), 0);
    const ringOn = inside(on).reduce((s, f) => s + echoTail(f), 0);
    end += Math.round((2 + rung + echoed + patched + tails + ringOn + ringing / 1000) * sr);
    return end > 0.8 * total ? total : end;
  }
  function applyChain(DSP, track, sr, chain, onsets) {
    const on = chain.filter((fx) => fx.on && FX[fx.type] && !FX[fx.type].looks);
    const run = (input) => on.reduce((t, fx) => applyFx(DSP, fx, t, sr, onsets), input);
    if (!on.length || inside(on).some((fx) => fx.type === 'vst')) return run(track);
    const total = track[0].length, end = chainSpan(track, sr, on);
    if (end === total) return run(track);
    return run(track.map((ch) => ch.subarray(0, end))).map((ch) => {
      const whole = new Float32Array(total);
      whole.set(ch.subarray(0, total));
      return whole;
    });
  }

  const STAGES = { processed: 'band curve edits', shifted: 'band shift', mastered: 'the master effects', equalised: 'master equalizer', unbanded: 'mixing the tracks', heard: 'what you hear', original: 'mixing the originals' };

  // The effects defined in the fx_*.js files.
  const More = root.MoreFx || (typeof require !== 'undefined' ? require('./morefx.js') : null);
  for (const [type, def] of Object.entries(More ? More.defs : {})) {
    FX[type] = {
      name: def.name, group: def.group, controls: def.controls, params: () => More.startsOf(def), more: def,
      get choices() { return def.choices || {}; },
      stream: (DSP, sr) => def.stream(sr, DSP),
      live: (p) => ({ ...p, type }),
      apply: (DSP, t, sr, p) => {
        const out = More.apply(def, DSP, t, sr, p);
        return t.length > 1 || def.stereo ? out : [out[0]];
      },
    };
  }

  function createEngine(DSP) {
    const audio = new Map(); // key -> track, sent by the page once
    const memo = {}; // stage name -> { key, value }
    const sent = {}; // result name -> the value the page already has
    let serial = 0;
    const ids = new WeakMap();
    const id = (v) => {
      if (!ids.has(v)) ids.set(v, ++serial);
      return ids.get(v);
    };

    // Work a stage out again only when its input or settings have changed.
    const chained = new Map(); // audio key -> { key, value }: each track through its own effects
    // Effects that can't be played as they go come first in a chain; those after the last of them
    // can, so the page plays them live over the first part's result. That first part is worked out
    // (and kept) on its own, so moving a live effect's knob doesn't work it out again.
    const splitAt = (fx) => { let cut = 0; fx.forEach((f, i) => { if (!(FX[f.type] && canLive(f))) cut = i + 1; }); return cut; };
    const through = (t, sr, onsets) => {
      const fx = (t.fx || []).filter((f) => f.on);
      if (!fx.length) return t.processed;
      const extra = inside(fx).some((f) => f.type === 'shifter') && onsets;
      const key = `${sr}${JSON.stringify([fx, extra])}`, cut = splitAt(fx), head = fx.slice(0, cut), tail = fx.slice(cut);
      let kept = chained.get(t.processed);
      if (!kept || kept.key !== key) {
        const before = trouble;
        const name = (list) => list.map((f) => FX[f.type]?.name || f.type).join(', ');
        let first = kept && kept.prefix;
        const firstKey = `${sr}${JSON.stringify([head, extra])}`;
        if (cut && tail.length) {
          if (!first || first.key !== firstKey) {
            first = { key: firstKey, json: JSON.stringify(head), id: ++serial,
              value: timed(`a track's effects (${name(head)})`, () => applyChain(DSP, audio.get(t.processed), sr, head, onsets)) };
          }
          const value = timed(`a track's later effects (${name(tail)})`, () => applyChain(DSP, first.value, sr, tail, onsets));
          kept = { key, value, id: ++serial, prefix: first };
        } else {
          const value = timed(`a track's effects (${name(fx)})`, () => applyChain(DSP, audio.get(t.processed), sr, fx, onsets));
          kept = { key, value, id: ++serial };
        }
        chained.set(t.processed, kept);
        if (trouble !== before) kept.key = null; // try again next time
      }
      return kept;
    };
    const sentStems = new Set(); // ids of chain results the page already has
    let took = []; // the slow parts of this piece of work, for the log
    const timed = (name, make) => {
      const began = Date.now(), value = make(), ms = Date.now() - began;
      if (ms > 500) took.push([name, ms]);
      return value;
    };
    const stage = (name, key, make) => {
      if (!memo[name] || memo[name].key !== key) memo[name] = { key, value: timed(STAGES[name] || name, make) };
      return memo[name].value;
    };

    function sum(parts, total) {
      const out = [new Float32Array(total), new Float32Array(total)];
      for (const { track, gain } of parts) {
        for (let c = 0; c < 2; c++) {
          const ch = track[Math.min(c, track.length - 1)];
          for (let i = 0; i < total; i++) out[c][i] += (ch[i] || 0) * gain;
        }
      }
      return out;
    }

    // Groups and buses (see route.js). A track that others send to ("fed": `sends` on them name it) has
    // its effects worked over its own sound plus theirs, each after its effects and level. Returns, for
    // every track, what leaves its chain (before its own level); `dry: false` keeps one out of the sum.
    const buses = new Map(); // track id -> { key, value }
    function routed(tracks, total, own, through1) {
      const done = new Map();
      const out = (i) => {
        if (done.has(i)) return done.get(i);
        done.set(i, { audio: null, sig: 'loop' });
        const t = tracks[i];
        const feeds = [];
        tracks.forEach((from, j) => (from.sends || []).forEach((s) => { if (s.to === t.id) feeds.push([j, from.gain * s.gain]); }));
        let result = !feeds.length && !t.silent ? own(i) : null;
        if (!result) {
          const inputs = feeds.map(([j, gain]) => [out(j), gain]);
          const mine = t.silent ? null : own(i, true);
          const fx = (t.fx || []).filter((f) => f.on), onsets = through1(i);
          const sig = JSON.stringify([total, fx, mine && mine.sig, inputs.map(([o, gain]) => [o.sig, gain]), fx.length && onsets]);
          let kept = buses.get(t.id);
          if (!kept || kept.key !== sig) {
            const sound = sum([...(mine ? [{ track: mine.audio, gain: 1 }] : []), ...inputs.map(([o, gain]) => ({ track: o.audio, gain }))], total);
            const before = trouble;
            const value = fx.length ? timed('a group or bus track\u2019s effects', () => applyChain(DSP, sound, job1.sr, fx, onsets)) : sound;
            kept = { key: trouble === before ? sig : null, value, id: ++serial };
            buses.set(t.id, kept);
          }
          result = { audio: kept.value, sig: `bus${kept.id}` };
        }
        if (t.ducks && t.ducks.length) {
          result = { audio: DSP.duckBlock(result.audio.map((ch) => Float32Array.from(ch)), 0, t.ducks, job1.sr), sig: `${result.sig}${JSON.stringify(t.ducks)}` };
        }
        done.set(i, result);
        return result;
      };
      return tracks.map((t, i) => out(i));
    }
    let job1 = null; // the job being worked on

    // The sound leaving one track of a routed job (for saving it on its own). Audio is given whole.
    function bus(job) {
      job1 = job;
      const own = (i) => {
        const t = job.tracks[i], on = (t.fx || []).filter((f) => f.on);
        return { audio: on.length ? applyChain(DSP, t.audio, job.sr, on, t.onsets || job.onsets) : t.audio, sig: `own${i}` };
      };
      const plain = (i, raw) => (raw ? { audio: job.tracks[i].audio, sig: `raw${i}` } : own(i));
      const all = routed(job.tracks, job.total, plain, (i) => job.tracks[i].onsets || job.onsets);
      buses.clear(); // the numbers in here are not the ones the mix uses
      return all[job.tracks.findIndex((t) => t.id === job.id)].audio;
    }

    // The mix being listened to. `job.tracks` are the ones being heard: { original, processed, gain }.
    function render(job) {
      trouble = '';
      took = [];
      root.vstStreams = job.vstStreams;
      if (job.resend) { for (const name of Object.keys(sent)) delete sent[name]; sentStems.clear(); }
      for (const [key, track] of job.add) audio.set(key, track);
      for (const key of job.drop) { audio.delete(key); chained.delete(key); }
      const { sr, total, onsets, fx } = job;
      job1 = job;
      const hitsFor = (t) => (t.onsets && t.onsets.length ? t.onsets : onsets);
      const routes = job.tracks.some((t) => t.dry === false || (t.sends && t.sends.length));
      const fed = new Set(routes ? job.tracks.flatMap((t) => (t.sends || []).map((s) => s.to)) : []);
      // (A fed track's chain is worked over what comes into it, further down.)
      const effected = job.tracks.map((t) => (routes && (t.silent || fed.has(t.id)) ? null : through(t, sr, hitsFor(t))));
      let outs = null;
      if (routes) {
        outs = routed(job.tracks, total, (i, raw) => {
          const t = job.tracks[i], done = !raw && typeof effected[i] === 'object' && effected[i];
          return done && done.value ? { audio: done.value, sig: `fx${done.id}` } : { audio: audio.get(t.processed), sig: `k${t.processed}` };
        }, (i) => hitsFor(job.tracks[i]));
      }
      const parts = (which) => job.tracks.map((t, i) => {
        if (outs && which === 'processed') return t.dry === false ? null : { track: outs[i].audio, gain: t.gain };
        if (outs && t.silent) return null;
        const done = which === 'processed' && typeof effected[i] === 'object';
        let track = done ? effected[i].value : audio.get(t[which]);
        if (which === 'processed' && t.ducks && t.ducks.length) track = DSP.duckBlock(track.map((ch) => Float32Array.from(ch)), 0, t.ducks, sr);
        return { track, gain: t.gain };
      }).filter(Boolean);
      const tracksKey = (which) => JSON.stringify([total, job.tracks.map((t, i) =>
        outs ? [which === 'processed' ? outs[i].sig : t[which], t.gain, t.dry, t.silent] : [which === 'processed' && typeof effected[i] === 'object' ? `fx${effected[i].id}` : t[which], t.gain, which === 'processed' && t.ducks])]);
      const original = stage('original', tracksKey('original'), () => sum(parts('original'), total));

      // Summed, then de-flanged, moved onto the beats, remade at the hits and shifted, as switched on.
      const unbandedKey = JSON.stringify([tracksKey('processed'), onsets, fx.deflange, fx.quantize, fx.lab && { ...fx.lab, sample: id(fx.lab.sample || fx) }]);
      const early = stage('unbanded', unbandedKey, () => {
        let out = sum(parts('processed'), total), hits = onsets;
        if (fx.deflange) {
          const each = parts('processed').map((p) => p.track.map((ch) => ch.map((v) => v * p.gain)));
          out = DSP.deflange(each, out, sr, fx.deflange);
        }
        if (fx.quantize) ({ track: out, onsets: hits } = DSP.quantize(out, sr, onsets, fx.quantize.grid, fx.quantize.strength));
        if (fx.lab) out = DSP.remakeHits(out, sr, hits, fx.lab);
        return { out, hits };
      });
      const { hits } = early;
      const unbanded = stage('shifted', `${id(early)}${JSON.stringify(fx.shift)}`,
        () => (fx.shift ? DSP.shiftBands(early.out, sr, hits, fx.shift) : early.out));
      const processed = stage('processed', `${id(unbanded)}${JSON.stringify(fx.regions)}`,
        () => (fx.regions.length ? DSP.applyBandEdits(unbanded, sr, fx.regions) : unbanded));
      // The master's own effect chain, on the whole mix, before the master devices that follow.
      const mastered = stage('mastered', `${id(processed)}${JSON.stringify([fx.master, fx.master && hits])}`,
        () => (fx.master && fx.master.length ? applyChain(DSP, processed, sr, fx.master, hits) : processed));
      const equalised = stage('equalised', `${id(mastered)}${JSON.stringify(fx.eq)}`,
        () => (fx.eq ? DSP.applyEq(mastered, sr, fx.eq.bands, { linear: fx.eq.linear, onsets: hits }) : mastered));
      const excited = stage('excited', `${id(equalised)}${JSON.stringify(fx.harm)}`,
        () => (fx.harm ? DSP.harmonicsOf(equalised, sr, fx.harm) : equalised));
      const shaped = stage('shaped', `${id(excited)}${JSON.stringify(fx.spectral)}`,
        () => (fx.spectral ? DSP.spectralLimit(excited, sr, fx.spectral) : null));
      const limited = stage('limited', `${id(shaped || excited)}${JSON.stringify(fx.limit)}`,
        () => (fx.limit ? DSP.limit(shaped || excited, fx.limit) : shaped || excited));
      // Last in the chain, so no limiter can disturb the mono sum.
      const finished = stage('finished', `${id(limited)}${JSON.stringify(fx.widen)}`,
        () => (fx.widen ? DSP.widen(limited, sr, fx.widen) : limited));
      const trim = stage('trim', `${id(original)} ${id(finished)} ${fx.keepVolume}`,
        () => (fx.keepVolume ? DSP.matchGain(original, finished) : 1));

      // "Hear": the original, the result (blended by the mix slider) or what differs; then in mono.
      const listen = (hear, wet, inMono) => {
        let out = original;
        if (hear !== 'original') {
          out = finished.map((ch) => ch.map((v) => v * trim));
          original.forEach((ch, c) => {
            if (hear === 'processed' && wet < 1) ch.forEach((v, i) => { out[c][i] = v * (1 - wet) + out[c][i] * wet; });
            if (hear === 'difference') ch.forEach((v, i) => { out[c][i] -= v; });
          });
        }
        if (!inMono) return out;
        const mono = out[0].map((v, i) => (v + out[1][i]) / 2);
        return [mono, Float32Array.from(mono)];
      };
      const heard = stage('heard', `${id(original)} ${id(finished)} ${trim} ${job.hear} ${job.wet} ${job.mono}`,
        () => listen(job.hear, job.wet, job.mono));

      const parts2 = job.window && stage('parts', `${id(unbanded)} ${job.window.start} ${job.window.end}`,
        () => DSP.splitBands(DSP.windowOf(DSP.mono(unbanded), job.window.start, job.window.end, sr), sr));

      const widened = stage('readout', `${id(limited)} ${id(finished)} ${!!fx.widen}`, () => {
        if (!fx.widen) return '';
        const before = DSP.stereoStats(limited), after = DSP.stereoStats(finished);
        const change = 10 * Math.log10((after.monoEnergy + 1e-12) / (before.monoEnergy + 1e-12));
        return `Stereo likeness ${before.correlation.toFixed(2)} → ${after.correlation.toFixed(2)} (1 = mono). ` +
          `Mono level change ${Math.abs(change) < 0.05 ? '0.0' : change.toFixed(1)} dB.`;
      });

      // Each track that can't be processed as it plays goes back on its own too, so the page can
      // mute, solo and balance it without waiting for the mix to be made again.
      const ownStems = [];
      job.tracks.forEach((t, i) => {
        const done = effected[i];
        if (!done || typeof done !== 'object' || !done.key) return;
        const on = t.fx.filter((f) => f.on);
        if (on.every((f) => FX[f.type] && FX[f.type].live && FX[f.type].live(f.params) !== null)) return;
        // What the page keeps is the part that can't be played as it goes; the rest it plays live.
        const first = done.prefix, sentId = first ? first.id : done.id;
        if (sentStems.has(sentId)) return;
        sentStems.add(sentId);
        ownStems.push([t.processed, first ? first.json : JSON.stringify(on), first ? first.value : done.value]);
      });

      // Only what has changed goes back to the page.
      const out = { trim, widened, trouble, took, ownStems };
      for (const [name, value] of Object.entries({ processed, unbanded, equalised, excited, original, shaped, heard, parts: parts2 || null })) {
        if (sent[name] === value) continue;
        sent[name] = value;
        out[name] = value;
      }
      return out;
    }

    const exportMix = (job) => {
      render(job);
      const { value } = memo.heard;
      for (const name of Object.keys(sent)) delete sent[name]; // that reply was not kept by the page
      sentStems.clear();
      return value;
    };
    // One track as it leaves its chain, for saving on its own.
    const chain = ({ track, sr, fx, onsets, ducks }) => {
      const out = applyChain(DSP, track, sr, fx || [], onsets);
      return ducks && ducks.length ? DSP.duckBlock(out.map((ch) => Float32Array.from(ch)), 0, ducks, sr) : out;
    };

    // Hit detection and alignment: what each track becomes, and the report on it.
    function align(job) {
      const { sr, mode, fix, find, reference, options } = job;
      const onsets = job.onsets || (job.ref ? DSP.detectOnsets(DSP.mono(job.ref), sr, options) : []);
      const { tracks } = job; // the ones this mode works on, already moved and flipped
      let result = tracks, report = [], fixes = [];
      if (mode === 'single') {
        let input = tracks[0];
        // For one stereo file the two sides are lined up with each other first.
        if (fix && input.length === 2) {
          const fixed = DSP.fixCancellation([[input[0]], [input[1]]], sr, 0, onsets, options);
          input = [fixed.tracks[0][0], fixed.tracks[1][0]];
        }
        result = [DSP.alignSingle(input, sr, onsets, options)];
      } else if (tracks.length > 1) {
        if (fix) {
          ({ tracks: result, report: fixes } = DSP.fixCancellation(tracks, sr, reference, onsets, options));
          report = fixes.filter((r) => r.done).map((r) => r.done);
        } else {
          ({ tracks: result, report } = DSP.alignTracks(tracks, sr, reference, onsets, options));
        }
      }
      // Compare each pair before and after processing.
      const findings = [];
      const pair = (name, track, a, b, c, d) => {
        const was = DSP.cancellation(a, b, sr);
        findings.push({ name, track, before: was, after: DSP.cancellation(c, d, sr) });
      };
      if (find || fix) {
        if (mode === 'single') {
          if (tracks[0].length === 2) pair('Left against right', job.index, tracks[0][0], tracks[0][1], result[0][0], result[0][1]);
        } else {
          tracks.forEach((track, n) => {
            if (n === reference) return;
            pair(job.names[n], n, DSP.mono(tracks[reference]), DSP.mono(track), DSP.mono(result[reference]), DSP.mono(result[n]));
          });
        }
      }
      return { onsets, result, report, fixes, findings, grid: onsets.length > 2 ? DSP.estimateGrid(onsets, sr) : null };
    }

    const positions = (job) => DSP.findPositions(DSP.mono(job.ref), DSP.mono(job.track), job.sr, job.onsets);

    // A short stretch through the equalizer (and frequency limiter), to draw while a band is dragged.
    function preview({ track, sr, bands, linear, onsets, spectral }) {
      const out = DSP.applyEq(track, sr, bands, { linear, onsets });
      return { track: out, shaped: spectral ? DSP.spectralLimit(out, sr, spectral) : null };
    }

    // How far the spectral bands are pulling each frequency at one moment, for the yellow line.
    function reduction({ track, sr, bands, linear, at, lead }) {
      const fixed = DSP.applyEq(track, sr, bands.filter((b) => !b.spectral), { linear, onsets: [] });
      return DSP.spectralReduction(fixed, sr, bands, at, lead);
    }

    const warp = ({ track, sr, ratio, hits }) => DSP.warp(track, sr, ratio, hits);
    // The hits of one track, from its own sound.
    const hits = ({ track, sr, options }) => DSP.detectOnsets(DSP.mono(track), sr, options);

    const bands = ({ track, sr, regions }) => DSP.applyBandEdits(track, sr, regions);

    return { render, exportMix, bus, align, positions, preview, reduction, chain, warp, hits, bands };
  }

  // Copying a long recording to or from the worker in one go holds the page up for tens of
  // milliseconds. So long ones are sent ahead of their message, a piece at a time, and put back
  // together at the other end.
  const PIECE = 1 << 19;
  let sentAhead = 0;
  // `value` with its long recordings swapped for numbers; `found` collects them (one used twice is
  // sent once, and arrives as one).
  function takeOut(value, found) {
    if (value instanceof Float32Array) {
      if (value.length <= 2 * PIECE) return value;
      if (!found.has(value)) found.set(value, ++sentAhead);
      return { sentAhead: found.get(value) };
    }
    if (Array.isArray(value)) return value.map((v) => takeOut(v, found));
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, takeOut(v, found)]));
  }
  function putBack(value, got) {
    if (Array.isArray(value)) return value.map((v) => putBack(v, got));
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
    if (value.sentAhead) return got.get(value.sentAhead);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, putBack(v, got)]));
  }
  const piece = (data, id, at) => ({ piece: id, at, length: data.length, data: data.slice(at, at + PIECE) });
  const addPiece = (got, { piece: id, at, length, data }) => {
    if (!got.has(id)) got.set(id, new Float32Array(length));
    got.get(id).set(data, at);
  };

  // In the worker: answer each job in turn.
  if (typeof root.document === 'undefined' && typeof root.postMessage === 'function' && typeof module === 'undefined') {
    const engine = createEngine(root.DSP);
    const got = new Map();
    root.onmessage = ({ data }) => {
      if (data.piece) return addPiece(got, data);
      const { n, name } = data, job = putBack(data.job, got);
      got.clear();
      try {
        const found = new Map(), result = takeOut(engine[name](job), found);
        for (const [long, id] of found) {
          for (let at = 0; at < long.length; at += PIECE) {
            const part = piece(long, id, at);
            root.postMessage(part, [part.data.buffer]);
          }
        }
        root.postMessage({ n, result });
      } catch (e) {
        root.postMessage({ n, error: String((e && e.stack) || e) });
      }
    };
    return;
  }

  // In the page: start the worker from the source of these two files, which works from a file too.
  function start(DSP) {
    const waiting = new Map();
    let n = 0, worker = null, local = null;
    const inPage = () => (local = local || createEngine(DSP));
    try {
      const code = `(${DSP.source})(self);\n${root.PhysSim ? `(${root.PhysSim.source})(self);\n` : ''}${root.BlockFx ? `(${root.BlockFx.source})(self);\n` : ''}${root.MoreFx ? `(${root.MoreFx.source})(self);\n` : ''}${root.Modular ? `(${root.Modular.source})(self);\n` : ''}${root.VST ? `(${root.VST.source})(self);\n` : ''}${root.Shatter ? `(${root.Shatter.source})(self);\n` : ''}${root.Unmix ? `(${root.Unmix.source})(self);\n` : ''}${root.Vise ? `(${root.Vise.source})(self);\n` : ''}${root.Ridgeline ? `(${root.Ridgeline.source})(self);\n` : ''}(${engineModule})(self);`;
      worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      const got = new Map();
      worker.onmessage = ({ data }) => {
        if (data.piece) return addPiece(got, data);
        if (data.result !== undefined) data.result = putBack(data.result, got);
        got.clear();
        const job = waiting.get(data.n);
        waiting.delete(data.n);
        if (data.error) job.reject(new Error(data.error));
        else job.resolve(data.result);
      };
    } catch (e) {
      console.warn('No background worker; working in the page instead.', e);
    }
    const run = (name, job) => {
      if (!worker) return new Promise((resolve) => setTimeout(() => resolve(inPage()[name](job)), 0));
      return new Promise((resolve, reject) => {
        waiting.set(++n, { resolve, reject });
        send(n, name, job);
      });
    };
    // Jobs reach the worker in the order asked, so one with nothing long waits behind one that has.
    let line = null;
    const send = (id, name, job) => {
      const found = new Map(), message = { n: id, name, job: takeOut(job, found) };
      if (!line && !found.size) return worker.postMessage(message);
      const mine = line = (line || Promise.resolve()).then(async () => {
        for (const [long, key] of found) {
          for (let at = 0; at < long.length; at += PIECE) {
            const part = piece(long, key, at);
            worker.postMessage(part, [part.data.buffer]);
            await (root.nextTask ? root.nextTask() : new Promise((r) => setTimeout(r)));
          }
        }
        worker.postMessage(message);
      }).catch((e) => { waiting.get(id)?.reject(e); waiting.delete(id); })
        .then(() => { if (line === mine) line = null; });
    };
    // Noted in the log: the whole mix every time, the small jobs only when they are slow.
    return (name, job) => {
      const began = performance.now();
      return run(name, job).finally(() => {
        const ms = performance.now() - began;
        if (root.AppLogAdd && (ms > 150 || name === 'render' || name === 'align' || name === 'exportMix')) root.AppLogAdd(`worked out: ${name}`, ms);
      });
    };
  }

  const api = { movedBands, createEngine, start, FX, applyChain, chainSpan, liveStages, canLive, modKeys, eqStages: liveEq };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Engine = api;
})(this);
