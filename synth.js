// A small additive synth with four sounds, one in each corner of a square pad. Every sound is a
// spectrum: the level of each of its partials (harmonics, and a few inharmonic ones for bells).
// Moving the dot blends the four spectra partial by partial, so the harmonics themselves glide from
// one sound's spectrum to another's, rather than four sounds being faded against each other.
(function synthModule(root) {
  'use strict';

  const HARMONICS = 24;
  // Partials that are not multiples of the note: where a struck bell or bar rings.
  const INHARMONIC = [1.5, 2.76, 3.5, 4.07, 5.4, 6.4, 8.93, 11.34];
  const RATIOS = [...Array.from({ length: HARMONICS }, (_, i) => i + 1), ...INHARMONIC];
  const NOISE_SLOT = RATIOS.length; // the last entry of a spectrum is the noise level

  const seq = (f) => Array.from({ length: HARMONICS }, (_, i) => f(i + 1));
  const plus = (...lists) => lists[0].map((_, i) => lists.reduce((s, l) => s + l[i], 0));
  const scale = (list, k) => list.map((v) => v * k);
  const saw = seq((h) => 1 / h);
  const tri = seq((h) => (h % 2 ? 1 / (h * h) : 0));
  const square = seq((h) => (h % 2 ? 1 / h : 0));
  const only = (map) => seq((h) => map[h] || 0);
  const bell = (map) => INHARMONIC.map((r) => map[r] || 0);
  const none = bell({});

  // `harmonics` and `inharmonic` are the partials' levels before the filter; `cutoff` and `res` shape
  // them by frequency (a low-pass), so a bright note and a dark note differ in their upper partials.
  const PRESETS = {
    'Sub bass':    { harmonics: only({ 1: 1, 2: 0.35, 3: 0.08 }), inharmonic: none, noise: 0, cutoff: 420,  res: 1,   attack: 0.005, decay: 0.4,  sustain: 0.85, release: 0.25, transpose: -12 },
    'Pluck':       { harmonics: plus(saw, scale(square, 0.2)),   inharmonic: none, noise: 0.02, cutoff: 5200, res: 3,   attack: 0.002, decay: 0.22, sustain: 0,    release: 0.2,  transpose: 0 },
    'Warm pad':    { harmonics: plus(scale(tri, 6), saw),        inharmonic: none, noise: 0,    cutoff: 1500, res: 0.8, attack: 0.7,   decay: 1.0,  sustain: 0.8,  release: 1.6,  transpose: 0 },
    'FM bell':     { harmonics: only({ 1: 1, 2: 0.15 }),         inharmonic: bell({ 1.5: 0.15, 2.76: 0.7, 3.5: 0.3, 5.4: 0.5, 8.93: 0.3, 11.34: 0.18 }), noise: 0, cutoff: 9000, res: 0.5, attack: 0.002, decay: 1.2, sustain: 0, release: 1.2, transpose: 12 },
    'Square lead': { harmonics: plus(square, scale(saw, 0.3)),   inharmonic: none, noise: 0,    cutoff: 3200, res: 4,   attack: 0.01,  decay: 0.3,  sustain: 0.6,  release: 0.3,  transpose: 0 },
    'Wind':        { harmonics: only({ 1: 0.2 }),                inharmonic: none, noise: 0.9,  cutoff: 1800, res: 6,   attack: 0.9,   decay: 1.0,  sustain: 0.9,  release: 2.0,  transpose: 0 },
    'Organ':       { harmonics: only({ 1: 1, 2: 0.7, 3: 0.5, 4: 0.4, 6: 0.25, 8: 0.2 }), inharmonic: none, noise: 0, cutoff: 6000, res: 0.5, attack: 0.01, decay: 0.1, sustain: 1, release: 0.08, transpose: 0 },
    'Cymbal':      { harmonics: only({ 1: 0.25 }),               inharmonic: bell({ 1.5: 0.3, 2.76: 0.5, 3.5: 0.4, 4.07: 0.35, 5.4: 0.45, 6.4: 0.3, 8.93: 0.35, 11.34: 0.3 }), noise: 0.7, cutoff: 12000, res: 0.7, attack: 0.002, decay: 1.4, sustain: 0, release: 1.5, transpose: 12 },
    'Acid saw':    { harmonics: saw,                             inharmonic: none, noise: 0,    cutoff: 900,  res: 12,  attack: 0.003, decay: 0.18, sustain: 0.3,  release: 0.12, transpose: -12 },
  };
  const DEFAULT_CORNERS = ['Sub bass', 'Pluck', 'Warm pad', 'FM bell']; // top left, top right, bottom left, bottom right

  // How much each corner counts at (x, y): they always add up to 1.
  const weights = (x, y) => [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y];

  // A low-pass's level at frequency `f`: flat below the cutoff, falling above, with a bump at it.
  function lowpass(f, cutoff, res) {
    const r = f / cutoff;
    return 1 / Math.sqrt((1 - r * r) ** 2 + (r / res) ** 2);
  }

  // The level of every partial of `sound` when it plays a note at `hz`, through its filter and
  // scaled so every sound is about as loud as the next. The last entry is the noise level.
  function spectrum(sound, hz) {
    const f = hz * 2 ** (sound.transpose / 12), levels = [];
    const raw = [...sound.harmonics, ...sound.inharmonic];
    raw.forEach((a, i) => {
      const partial = f * RATIOS[i];
      levels.push(a && partial < 18000 ? a * Math.min(lowpass(partial, sound.cutoff, sound.res), 4) : 0);
    });
    const power = Math.sqrt(levels.reduce((s, v) => s + v * v, 0) + (sound.noise * 3) ** 2) || 1;
    return [...levels.map((v) => v / power), (sound.noise * 3) / power];
  }

  const weighted = (w, lists) => lists[0].map((_, i) => lists.reduce((s, l, c) => s + w[c] * l[i], 0));

  // The blended spectrum at (x, y): each partial's level is the weighted mix of the four corners' levels.
  // `mask` marks corners that play their recording instead: they take no part in this blend.
  function blendSpectrum(sounds, x, y, hz, mask) {
    const w = weights(x, y).map((v, i) => (mask && mask[i] ? 0 : v));
    return weighted(w, sounds.map((s) => spectrum(s, hz)));
  }

  // Everything else about the blend: pitch, and the times of the envelope (blended in ratios).
  function blendTimes(sounds, x, y) {
    const w = weights(x, y), out = {};
    for (const key of ['attack', 'decay', 'release']) out[key] = Math.exp(sounds.reduce((s, p, i) => s + w[i] * Math.log(p[key]), 0));
    out.noiseCutoff = Math.exp(sounds.reduce((s, p, i) => s + w[i] * Math.log(p.noiseCutoff || p.cutoff), 0));
    for (const key of ['sustain', 'transpose', 'cutoff', 'res']) out[key] = sounds.reduce((s, p, i) => s + w[i] * (key === 'cutoff' ? Math.log(p[key]) : p[key]), 0);
    out.cutoff = Math.exp(out.cutoff);
    return out;
  }

  // The brightness of a spectrum: the average partial frequency, weighted by level.
  const centroid = (levels, hz) => {
    let a = 0, b = 0;
    RATIOS.forEach((r, i) => { a += levels[i] * levels[i] * r * hz; b += levels[i] * levels[i]; });
    return a / (b || 1);
  };

  // ------------------------------------------------------------------- sounds from samples

  // Reads a recording as one of the synth's sounds: how loud each harmonic is, how much is noise
  // (and how bright), and its loudness over time. It is then a spectrum like any other corner,
  // so the dot can morph to and from it. `x` is mono samples.
  function fromSample(x, sr, name = 'Sample') {
    const analyse = (root.DSP || require('./dsp.js')).analyse;
    const hop = Math.round(sr * 0.01), frames = Math.max(1, Math.floor(x.length / hop));
    const rms = Float64Array.from({ length: frames }, (_, j) => {
      let s = 0;
      for (let i = j * hop; i < Math.min(x.length, (j + 2) * hop); i++) s += x[i] * x[i];
      return Math.sqrt(s / (2 * hop));
    });
    let top = 0;
    rms.forEach((v, j) => { if (v > rms[top]) top = j; });
    const peak = rms[top] || 1;
    let onset = 0;
    while (onset < top && rms[onset] < 0.05 * peak) onset++; // where the sound starts, after any silence

    // The spectrum a moment after the loudest point, once the attack is over.
    const size = 8192, at = Math.max(size / 2, Math.min(x.length - size / 2, top * hop + Math.round(0.02 * sr)));
    const { db, binHz } = analyse([x], sr, at, size);
    const pow = Float64Array.from(db, (d) => 10 ** (d / 10)), mag = pow.map(Math.sqrt), n = mag.length;
    const near = (f) => { // the strongest bin within one either side of f
      const c = Math.round(f / binHz);
      let best = 0, at = c;
      for (let k = Math.max(1, c - 1); k <= Math.min(n - 2, c + 1); k++) if (mag[k] > best) { best = mag[k]; at = k; }
      return { level: c < n - 1 ? best : 0, at };
    };
    const refine = (k) => { // where the peak really is, between bins
      const a = mag[k - 1], b = mag[k], c = mag[k + 1], d = a - 2 * b + c;
      return (k + (d ? 0.5 * (a - c) / d : 0)) * binHz;
    };

    // The pitch: the one whose harmonics together are strongest.
    let f0 = 0, best = 0;
    for (let k = Math.max(2, Math.ceil(30 / binHz)); k < Math.floor(1500 / binHz); k++) {
      let score = 0;
      for (let h = 1; h <= 8 && h * k < n - 2; h++) score += near(h * k * binHz).level;
      if (score > best) { best = score; f0 = k * binHz; }
    }
    f0 = refine(near(f0).at);
    for (let h = 8; h >= 2; h--) { // the higher harmonics place the pitch more exactly
      const p = near(h * f0);
      if (p.level > 0.1 * near(f0).level && p.at > 1 && p.at < n - 2) { f0 = refine(p.at) / h; break; }
    }

    const harmonics = Array.from({ length: HARMONICS }, (_, i) => (f0 * (i + 1) < 0.45 * sr ? near(f0 * (i + 1)).level : 0));
    const inharmonic = INHARMONIC.map((r) => (f0 * r < 0.45 * sr ? near(f0 * r).level : 0));
    const tonalPeak = Math.max(...harmonics, ...inharmonic, 1e-12);
    // What isn't within a bin of any partial is noise.
    const taken = new Uint8Array(n);
    [...Array.from({ length: HARMONICS }, (_, i) => i + 1), ...INHARMONIC].forEach((r) => { const c = Math.round((f0 * r) / binHz); for (let k = c - 2; k <= c + 2; k++) if (k >= 0 && k < n) taken[k] = 1; });
    let tonalPow = 0, noisePow = 0, weighted = 0;
    for (let k = 1; k < n; k++) {
      if (k * binHz > 18000) break;
      if (taken[k]) tonalPow += pow[k]; else { noisePow += pow[k]; weighted += pow[k] * k * binHz; }
    }
    const tonality = tonalPow / (tonalPow + noisePow || 1);
    const pitched = tonality > 0.25 && f0 > 0;
    const a = harmonics.concat(inharmonic).map((v) => (pitched ? v / tonalPeak : 0));
    const power = a.reduce((s, v) => s + v * v, 0);
    // Noise as the engine makes it: a coefficient whose power matches the noise's share of the sound.
    const noise = pitched ? Math.min(1.5, Math.sqrt(((noisePow / (tonalPow || 1)) * power) / 6)) : 1;

    // The loudness over time: attack to the peak, then how far and how fast it settles.
    const later = Array.from(rms.subarray(Math.floor(frames * 0.5))), settled = later.length ? [...later].sort((p, q) => p - q)[Math.floor(later.length / 2)] / peak : 0;
    const sustain = Math.max(0, Math.min(1, settled > 0.05 ? settled : 0));
    let fall = top;
    while (fall < frames - 1 && rms[fall] > peak * (sustain + (1 - sustain) / Math.E)) fall++;
    const clampTime = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    return {
      name, peakAt: top * 0.01, noise, noiseCutoff: clampTime(1.5 * (weighted / (noisePow || 1)), 500, 18000), tonality, f0,
      harmonics: a.slice(0, HARMONICS), inharmonic: a.slice(HARMONICS),
      cutoff: 22000, res: 0.71, transpose: 0, sustain,
      attack: clampTime((top - onset) * 0.01, 0.002, 1.5), decay: clampTime(3 * (fall - top) * 0.01, 0.05, 4), release: 0.4,
    };
  }

  // A recording ready to loop while a key is held. One with a steady part plays its attack once and
  // then loops the steady part; a percussive one loops whole. Either way the end is blended into the
  // start over a short stretch so the join doesn't click. Returns the samples and where the loop starts.
  function loopOf(data, sr, sound) {
    const steady = sound.sustain > 0.15;
    const start = steady ? Math.min(Math.round(0.6 * data.length), Math.round((sound.peakAt + 0.05) * sr)) : 0;
    const body = data.subarray(start), c = Math.max(1, Math.min(Math.round(0.05 * sr), Math.floor(body.length / 4)));
    const looped = new Float32Array(body.length - c);
    for (let i = 0; i < looped.length; i++) {
      // The first c samples fade in from the sound just before the end, which is what comes next at the join.
      const mix = i < c ? i / c : 1;
      looped[i] = body[i] * Math.sqrt(mix) + (i < c ? body[body.length - c + i] * Math.sqrt(1 - mix) : 0);
    }
    const out = new Float32Array(start + looped.length);
    out.set(data.subarray(0, start));
    out.set(looped, start);
    return { data: out, loopStart: start / sr };
  }

  // The sound without the silence before and after it, so a loop doesn't begin or end with a gap.
  function trim(x, sr) {
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    if (!peak) return x;
    let a = 0, b = x.length - 1;
    while (a < b && Math.abs(x[a]) < 0.02 * peak) a++;
    while (b > a && Math.abs(x[b]) < 0.01 * peak) b--;
    return x.slice(Math.max(0, a - Math.round(0.005 * sr)), Math.min(x.length, b + 1));
  }

  const api = { fromSample, loopOf, trim, PRESETS, DEFAULT_CORNERS, RATIOS, NOISE_SLOT, weights, spectrum, blendSpectrum, blendTimes, centroid };

  // ---------------------------------------------------------------- the instrument (browser only)

  function instrument(ctx, destination) {
    const master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(destination);
    let sounds = DEFAULT_CORNERS.map((n) => PRESETS[n]), at = { x: 0.5, y: 0.5 }, raw = false;
    // The corners that play their own recording: the ones that have one, when that is switched on.
    const masked = () => sounds.map((s) => raw && !!s.audio);
    const buffers = new WeakMap();
    const bufferOf = (s) => {
      if (!buffers.has(s)) {
        const looped = loopOf(s.audio.data, s.audio.sr, s);
        const b = ctx.createBuffer(1, looped.data.length, s.audio.sr);
        b.copyToChannel(looped.data, 0);
        s.audio.loopStart = looped.loopStart;
        let peak = 1e-9;
        for (const v of s.audio.data) peak = Math.max(peak, Math.abs(v));
        s.audio.norm = 1.1 / peak; // about as loud as the rebuilt sounds
        buffers.set(s, b);
      }
      return buffers.get(s);
    };
    const voices = new Map();
    const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const hzOf = (note) => 440 * 2 ** ((note - 69) / 12);

    // Move one voice to the spectrum at the dot, gently, so a moving dot never clicks.
    function tune(v, slow = 0.04) {
      const t = ctx.currentTime, mask = masked(), levels = blendSpectrum(sounds, at.x, at.y, v.hz, mask), times = blendTimes(sounds, at.x, at.y);
      const w = weights(at.x, at.y);
      v.recorded.forEach((r, i) => { if (r) r.gain.gain.setTargetAtTime(mask[i] ? w[i] * sounds[i].audio.norm : 0, t, slow); });
      v.gains.forEach((g, i) => g.gain.setTargetAtTime(levels[i], t, slow));
      v.oscs.forEach((o) => o.detune.setTargetAtTime(times.transpose * 100, t, slow));
      v.noise.gain.setTargetAtTime(levels[NOISE_SLOT], t, slow);
      v.noiseFilter.frequency.setTargetAtTime(times.noiseCutoff, t, slow);
      v.noiseFilter.Q.setTargetAtTime(times.res, t, slow);
    }

    function on(note) {
      if (voices.has(note)) return;
      if (voices.size >= 6) off(voices.keys().next().value);
      const t = ctx.currentTime, times = blendTimes(sounds, at.x, at.y), hz = hzOf(note);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(1, t + Math.max(0.002, times.attack));
      env.gain.setTargetAtTime(times.sustain, t + times.attack, Math.max(0.01, times.decay / 3));
      env.connect(master);
      const gains = [], oscs = RATIOS.map((ratio) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = hz * ratio;
        g.gain.value = 0;
        o.connect(g);
        g.connect(env);
        gains.push(g);
        o.start(t);
        return o;
      });
      const src = ctx.createBufferSource(), noiseFilter = ctx.createBiquadFilter(), noise = ctx.createGain();
      src.buffer = noiseBuffer;
      src.loop = true;
      noiseFilter.type = 'lowpass';
      noise.gain.value = 0;
      src.connect(noiseFilter);
      noiseFilter.connect(noise);
      noise.connect(env);
      src.start(t);
      // A corner's recording, played at the pitch of the key, at the level the dot gives that corner.
      const recorded = sounds.map((s) => {
        if (!s.audio) return null;
        const source = ctx.createBufferSource(), gain = ctx.createGain();
        source.buffer = bufferOf(s);
        source.loop = true; // held notes keep sounding
        source.loopStart = s.audio.loopStart;
        source.loopEnd = source.buffer.duration;
        source.playbackRate.value = hz / (s.tonality > 0.25 && s.f0 > 0 ? s.f0 : 261.63);
        gain.gain.value = 0;
        source.connect(gain);
        gain.connect(master);
        source.start(t);
        return { source, gain };
      });
      const v = { note, hz, env, gains, oscs, src, noise, noiseFilter, recorded };
      tune(v, 0.001);
      voices.set(note, v);
    }

    function off(note) {
      const v = voices.get(note);
      if (!v) return;
      voices.delete(note);
      const t = ctx.currentTime, r = Math.max(0.02, blendTimes(sounds, at.x, at.y).release);
      v.env.gain.cancelScheduledValues(t);
      v.env.gain.setValueAtTime(v.env.gain.value, t);
      v.env.gain.setTargetAtTime(0, t, r / 4);
      [...v.oscs, v.src].forEach((n) => n.stop(t + r * 1.5 + 0.1));
      v.recorded.forEach((c) => {
        if (!c) return;
        c.gain.gain.cancelScheduledValues(t);
        c.gain.gain.setValueAtTime(c.gain.gain.value, t);
        c.gain.gain.setTargetAtTime(0, t, Math.min(r, 0.3) / 4);
        c.source.stop(t + Math.min(r, 0.3) * 1.5 + 0.1);
      });
    }

    return {
      on, off,
      allOff: () => [...voices.keys()].forEach(off),
      // The dot or the corner sounds changed: every sounding note follows at once.
      set(newSounds, x, y, playRecordings = false) { sounds = newSounds; at = { x, y }; raw = playRecordings; voices.forEach((v) => tune(v)); },
      volume: (v) => { master.gain.setTargetAtTime(v, ctx.currentTime, 0.02); },
    };
  }
  api.instrument = instrument;
  api.source = String(synthModule); // for the audio thread

  if (typeof module !== 'undefined') module.exports = api;
  else root.Synth = api;

  // ------------------------------------------------------------------------- the pad and keys

  if (typeof document === 'undefined' || !document.getElementById('synthPad')) return;
  const $ = (id) => document.getElementById(id);
  const pad = $('synthPad'), specView = $('synthSpec');
  const corners = ['synthTL', 'synthTR', 'synthBL', 'synthBR'];
  const dot = { x: 0.5, y: 0.5 };
  let synth = null, octave = 0, holding = null;

  corners.forEach((id, i) => {
    for (const name of Object.keys(PRESETS)) $(id).add(new Option(name, name));
    $(id).value = DEFAULT_CORNERS[i];
    $(id).onchange = () => { current(); drawPad(); };
  });

  // Pick a recording and it becomes one of the corner sounds.
  $('synthLoad').onclick = () => $('synthFile').click();
  $('synthFile').onchange = async () => {
    const file = $('synthFile').files[0];
    if (!file) return;
    try {
      audioContext = audioContext || new AudioContext();
      const buffer = await audioContext.decodeAudioData(await file.arrayBuffer());
      const mono = new Float32Array(buffer.length);
      for (let c = 0; c < buffer.numberOfChannels; c++) buffer.getChannelData(c).forEach((v, i) => { mono[i] += v / buffer.numberOfChannels; });
      const name = file.name.replace(/\.[^.]+$/, '');
      const clip = trim(mono, buffer.sampleRate);
      PRESETS[name] = { ...fromSample(clip, buffer.sampleRate, name), audio: { data: clip, sr: buffer.sampleRate } };
      corners.forEach((id) => { if (![...$(id).options].some((o) => o.value === name)) $(id).add(new Option(name, name)); });
      const target = $(corners[Number($('synthLoadTo').value)]);
      target.value = name;
      const s = PRESETS[name];
      $('synthLoaded').textContent = `${name}: ${s.tonality > 0.25 ? 'pitched, about ' + s.f0.toFixed(0) + ' Hz' : 'noisy, no clear pitch'}, ${(s.tonality * 100).toFixed(0)}% tonal.`;
      current();
      drawPad();
    } catch (e) {
      $('synthLoaded').textContent = 'Could not read that file: ' + e.message;
    }
    $('synthFile').value = '';
  };

  // Four one-shot recordings from the demo, one in each corner, with nothing to download.
  $('synthDemo').onclick = () => {
    if (typeof Demo === 'undefined') return;
    const sr = 48000, shots = [['Bass sample', Demo.bass(sr, 0.5)], ['Clap sample', Demo.claps(sr, 1)], ['Drum sample', Demo.drums(sr, 0.5)], ['Cymbal sample', Demo.cymbal(sr, 2)]].map(([name, x]) => [name, trim(x, sr)]);
    shots.forEach(([name, x], i) => {
      PRESETS[name] = { ...fromSample(x, sr, name), audio: { data: x, sr } };
      corners.forEach((id) => { if (![...$(id).options].some((o) => o.value === name)) $(id).add(new Option(name, name)); });
      $(corners[i]).value = name;
    });
    $('synthLoaded').textContent = shots.map(([name]) => { const s = PRESETS[name]; return `${name}: ${s.tonality > 0.25 ? 'pitched ' + s.f0.toFixed(0) + ' Hz' : 'noisy'}`; }).join(' · ');
    current();
    drawPad();
  };

  const sounds = () => corners.map((id) => PRESETS[$(id).value]);
  const current = () => { if (synth) synth.set(sounds(), dot.x, dot.y, $('synthRaw').checked); };

  function ready() {
    if (!synth) {
      audioContext = audioContext || new AudioContext();
      synth = instrument(audioContext, audioContext.destination);
      synth.volume(Number($('synthVol').value));
      current();
    }
    audioContext.resume();
    return synth;
  }

  // The spectrum at the dot, as bars: one for each partial, on a decibel scale, over the notes' frequencies.
  function drawSpectrumView() {
    const ratio = window.devicePixelRatio || 1, w = specView.clientWidth, h = specView.clientHeight;
    if (!w) return;
    specView.width = w * ratio;
    specView.height = h * ratio;
    const g = specView.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = '#15181d';
    g.fillRect(0, 0, w, h);
    const hz = 261.63, levels = blendSpectrum(sounds(), dot.x, dot.y, hz);
    const xAt = (f) => (Math.log(f / 60) / Math.log(18000 / 60)) * w;
    g.strokeStyle = 'rgba(255,255,255,.08)';
    for (const f of [100, 1000, 10000]) { g.beginPath(); g.moveTo(xAt(f), 0); g.lineTo(xAt(f), h); g.stroke(); }
    // The four corners' own spectra, faint, behind the blend.
    const colours = ['255,157,46', '76,194,255', '126,226,138', '176,140,255'];
    const y = (v) => h - Math.max(0, Math.min(1, (20 * Math.log10(v + 1e-6) + 60) / 60)) * h;
    sounds().forEach((s, c) => {
      const sp = spectrum(s, hz);
      g.strokeStyle = `rgba(${colours[c]}, .35)`;
      g.beginPath();
      RATIOS.forEach((r, i) => { if (sp[i] > 0) { g.moveTo(xAt(hz * r * 2 ** (s.transpose / 12)), h); g.lineTo(xAt(hz * r * 2 ** (s.transpose / 12)), y(sp[i])); } });
      g.stroke();
    });
    const shift = 2 ** (blendTimes(sounds(), dot.x, dot.y).transpose / 12);
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    RATIOS.forEach((r, i) => { if (levels[i] > 0.001) { const x = xAt(hz * r * shift); g.moveTo(x, h); g.lineTo(x, y(levels[i])); } });
    g.stroke();
    g.lineWidth = 1;
    g.fillStyle = '#98a0ab';
    g.font = '10px system-ui';
    g.fillText('C4 spectrum at the dot (white); corners faint', 4, 11);
  }

  function drawPad() {
    const ratio = window.devicePixelRatio || 1, w = pad.clientWidth, h = pad.clientHeight;
    if (!w) return;
    pad.width = w * ratio;
    pad.height = h * ratio;
    const g = pad.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = '#15181d';
    g.fillRect(0, 0, w, h);
    const w4 = weights(dot.x, dot.y), colours = ['255,157,46', '76,194,255', '126,226,138', '176,140,255'];
    [[0, 0], [w, 0], [0, h], [w, h]].forEach(([cx, cy], i) => {
      const r = g.createRadialGradient(cx, cy, 0, cx, cy, w * 0.9);
      r.addColorStop(0, `rgba(${colours[i]}, ${0.1 + 0.5 * w4[i]})`);
      r.addColorStop(1, `rgba(${colours[i]}, 0)`);
      g.fillStyle = r;
      g.fillRect(0, 0, w, h);
    });
    // The 4 by 4 grid.
    g.strokeStyle = 'rgba(255,255,255,.14)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 4; i++) {
      g.moveTo((i / 4) * w, 0); g.lineTo((i / 4) * w, h);
      g.moveTo(0, (i / 4) * h); g.lineTo(w, (i / 4) * h);
    }
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.35)';
    g.strokeRect(0.5, 0.5, w - 1, h - 1);
    g.font = '11px system-ui';
    g.fillStyle = '#e6e8eb';
    [[6, 14, 'left'], [w - 6, 14, 'right'], [6, h - 6, 'left'], [w - 6, h - 6, 'right']].forEach(([px, py, align], i) => {
      g.textAlign = align;
      g.globalAlpha = 0.55 + 0.45 * w4[i];
      g.fillText($(corners[i]).value, px, py);
    });
    g.globalAlpha = 1;
    g.beginPath();
    g.arc(dot.x * w, dot.y * h, 9, 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.shadowColor = '#ff9d2e';
    g.shadowBlur = 14;
    g.fill();
    g.shadowBlur = 0;
    $('synthReadout').textContent = [0, 1, 2, 3].map((i) => `${$(corners[i]).value} ${Math.round(w4[i] * 100)}%`).join('  ·  ');
    drawSpectrumView();
  }

  let padFrame = 0;
  pad.onpointerdown = (down) => {
    pad.setPointerCapture(down.pointerId);
    const move = (e) => {
      const box = pad.getBoundingClientRect();
      dot.x = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      dot.y = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
      // The sound follows at once; the picture at most once a frame.
      current();
      if (!padFrame) padFrame = requestAnimationFrame(() => { padFrame = 0; drawPad(); });
    };
    move(down);
    pad.onpointermove = move;
    pad.onpointerup = () => { pad.onpointermove = pad.onpointerup = null; };
  };

  // Notes: the home row plays white keys from C, the row above plays the black keys.
  const KEYS = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
  const note = (semitone) => 60 + 12 * octave + semitone;
  const typing = (el) => el && /^(input|select|textarea)$/i.test(el.tagName) && el.type !== 'checkbox' && el.type !== 'range';
  // Keys play this pad only while it is what was last clicked, not while working elsewhere.
  let armed = false;
  addEventListener('pointerdown', (e) => {
    armed = !!(e.target.closest && e.target.closest('.device.synth'));
    if (!armed && synth) synth.allOff();
  }, true);
  addEventListener('keydown', (e) => {
    if (!armed || e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    const k = KEYS[e.key.toLowerCase()];
    if (k === undefined) return;
    ready().on(note(k));
    e.preventDefault();
  });
  addEventListener('keyup', (e) => {
    const k = KEYS[e.key.toLowerCase()];
    if (k !== undefined && synth) synth.off(note(k));
  });
  addEventListener('blur', () => { if (synth) synth.allOff(); });

  $('synthHold').onclick = () => {
    if (holding !== null) {
      synth.off(holding);
      holding = null;
      $('synthHold').textContent = 'Hold a note';
      $('synthHold').className = '';
    } else {
      holding = note(0) - 12;
      ready().on(holding);
      $('synthHold').textContent = 'Release';
      $('synthHold').className = 'on';
    }
  };
  $('synthRaw').onchange = () => { current(); drawPad(); };
  $('synthOct').onchange = () => { octave = Number($('synthOct').value); };
  $('synthVol').oninput = () => { if (synth) synth.volume(Number($('synthVol').value)); };
  $('synthPlay').onclick = () => { // a short chord, to hear where the dot is
    const s = ready(), chord = [0, 4, 7].map(note);
    chord.forEach((n) => s.on(n));
    setTimeout(() => chord.forEach((n) => s.off(n)), 900);
  };
  window.addEventListener('resize', drawPad);
  drawPad();
})(this);
