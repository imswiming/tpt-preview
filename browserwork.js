// The sounds the library browser tries out, made from their names. The page runs this in a worker, so
// that making one never holds up the screen; it is also loaded in the page, for what is loaded into the song.
'use strict';

(function browserWork(root) {
  function render(recipe, sr, bpm) {
    const B = root.BeatSynth, { kind, name } = recipe;
    if (kind === 'drum') { const h = B.hit(B.sound(name), 1, sr, 1, bpm); return { data: [h.l, h.r], sr }; }
    if (kind === 'designer') return { data: [root.DrumSynth.render(root.DrumSynth.voiceOf(name), sr)], sr };
    if (kind === 'synth' || kind === 'patch') {
      const chord = [48, 55, 60].map((pitch, i) => ({ pitch, start: i * 0.5, length: 1 }));
      const patch = kind === 'patch' ? root.Modular.PRESETS.synth[name]() : undefined;
      return { data: root.Midi.channels(chord, kind === 'patch' ? 'Patch synth' : name, sr, 120, 0, Math.round(sr * 1.8), patch), sr };
    }
    if (kind === 'kit') {
      const channels = B.KITS[name](), order = [0, 2, 1, 2, 0, 3, 1, 4], step = Math.round(sr * 0.18);
      const l = new Float32Array(step * order.length + sr), r = new Float32Array(l.length);
      order.forEach((ch, i) => {
        const h = B.hit(channels[ch], 1, sr, ch + 1, 120), at = i * step;
        for (let j = 0; j < h.l.length && at + j < l.length; j++) { l[at + j] += h.l[j] * 0.7; r[at + j] += h.r[j] * 0.7; }
      });
      return { data: [l, r], sr };
    }
    // A demo loop: its parts added together.
    const parts = (name === 'Piano chords' ? root.Demo.piano(48000) : root.Demo.dnb(48000)).map((part) => part[1]);
    const long = Math.max(...parts.map((p) => p[0].length)), mix = [new Float32Array(long), new Float32Array(long)];
    for (const p of parts) for (let c = 0; c < 2; c++) { const ch = p[c] || p[0]; for (let i = 0; i < ch.length; i++) mix[c][i] += ch[i]; }
    return { data: mix, sr: 48000 };
  }

  if (typeof importScripts !== 'function') { root.BrowserWork = { render }; return; }
  importScripts('dsp.js', 'morefx.js', 'fx_dynamics.js', 'fx_colour.js', 'fx_time.js', 'fx_pitch.js', 'blockfx.js', 'notes.js', 'drumsynth.js', 'physsim.js',
    'modular.js', 'sampleplay.js', 'samplerfx.js', 'beatsynth.js', 'beatlib.js', 'synth.js', 'midi.js', 'cloud.js', 'demo.js', 'browserfind.js');
  root.onmessage = ({ data: job }) => {
    try {
      const made = job.recipe ? render(job.recipe, job.sr, job.bpm) : { data: job.data, sr: job.sr };
      if (job.features) root.postMessage({ n: job.n, result: BrowserFind.features(made.data, made.sr) });
      else {
        const data = made.data.map((c) => c.slice());
        root.postMessage({ n: job.n, result: { data, sr: made.sr } }, data.map((c) => c.buffer));
      }
    } catch (e) { root.postMessage({ n: job.n, error: String((e && e.stack) || e) }); }
  };
})(typeof self !== 'undefined' ? self : globalThis);
