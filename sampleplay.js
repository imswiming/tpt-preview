// How a piece of a recording is played: trimmed, forwards, backwards or there and back, looped with a
// crossfade, made longer or shorter without changing its pitch. The sampler, its slices and pads and
// the drum machine's sample layers all go by these sums. No page code here.
(function samplePlayModule(root) {
  'use strict';

  // Left out, each setting is this: the sound as it always was.
  const DEFAULTS = { dir: 0, loop: 0, loopStart: 0, loopEnd: 1, xfadeMs: 0, stretch: 1, keepLength: 0, semis: 0, fine: 0, tight: 0 };
  // Nothing set that changes the sound. (`tight`: the trim was set by hand, and may be very short.)
  const plain = (s) => !s || Object.keys(DEFAULTS).every((k) => s[k] === undefined || s[k] === DEFAULTS[k]);

  // A piece lengthened or shortened by `ratio` without changing its pitch: overlapping windows of the
  // sound, each taken from where the match to what came before is best (WSOLA).
  function stretched(data, sr, ratio) {
    if (Math.abs(ratio - 1) < 0.002 || data.length < 64) return data;
    const grain = Math.min(data.length >> 1, Math.max(64, Math.round(0.05 * sr))), hop = grain >> 1, look = grain >> 2;
    const out = new Float32Array(Math.round(data.length * ratio)), weight = new Float32Array(out.length);
    const win = Float32Array.from({ length: grain }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / grain));
    let prev = 0; // where the last grain was taken from, so this one can follow on from it
    for (let o = 0, g = 0; o < out.length; o += hop, g++) {
      let from = Math.round((o / ratio));
      if (g) {
        const target = prev + hop; // what would naturally come next
        let best = from, top = -Infinity;
        for (let d = -look; d <= look; d += 2) {
          const c = from + d;
          if (c < 0 || c + grain > data.length) continue;
          let s = 0;
          for (let i = 0; i < grain; i += 4) s += data[c + i] * (target + i < data.length ? data[target + i] : 0);
          if (s > top) { top = s; best = c; }
        }
        from = best;
      }
      from = Math.max(0, Math.min(data.length - grain, from));
      prev = from;
      for (let i = 0; i < grain && o + i < out.length; i++) { out[o + i] += data[from + i] * win[i]; weight[o + i] += win[i]; }
    }
    for (let i = 0; i < out.length; i++) if (weight[i] > 1e-3) out[i] /= weight[i];
    return out;
  }

  // There and back: the piece, then itself backwards (the turning sample not twice).
  function thereAndBack(piece) {
    const out = new Float32Array(Math.max(2, piece.length * 2 - 1));
    out.set(piece);
    for (let i = 1; i < piece.length; i++) out[piece.length - 1 + i] = piece[piece.length - 1 - i];
    return out;
  }

  // The part of `data` from `from` to `to` (0 to 1) as the settings have it, read at the speed of the
  // pitch `ratio`. (Looping there and back is done by the reader, not here.)
  function piece(data, sr, from, to, s, ratio = 1) {
    const first = Math.max(0, Math.min(data.length - 2, Math.floor(from * data.length)));
    let made = data.slice(first, first + Math.max(2, Math.floor(to * data.length) - first));
    if (s.dir === 1) made.reverse();
    made = stretched(made, sr, (s.stretch || 1) * (s.keepLength ? ratio : 1));
    return s.dir === 2 && !s.loop ? thereAndBack(made) : made;
  }

  // Reads a piece at any place. Looped, it goes from loopStart to loopEnd over and over: each time
  // round, the first `xfadeMs` are faded in over the material just before the loop's end, which is what
  // would have come next, so there is no click at the join. `bounce`: there and back instead.
  function reader(data, sr, s, bounce = s.dir === 2) {
    const lin = (q) => { const k = Math.max(0, Math.min(data.length - 2, Math.floor(q))), f = Math.max(0, Math.min(1, q - k)); return data[k] * (1 - f) + data[k + 1] * f; };
    if (!s.loop) return lin;
    const ls = Math.max(0, Math.min(data.length - 10, Math.floor(s.loopStart * data.length))), le = Math.max(ls + 8, Math.min(data.length - 1, Math.floor(s.loopEnd * data.length)));
    const L = le - ls, xf = Math.max(0, Math.min(Math.round((s.xfadeMs / 1000) * sr), L >> 1)), P = L - xf;
    return (q) => {
      if (q < ls) return lin(q);
      if (bounce) {
        if (q < le) return lin(q);
        const t = (q - ls) % (2 * L);
        return lin(t < L ? ls + t : le - (t - L));
      }
      const k = Math.floor((q - ls) / P), m = q - ls - k * P;
      if (k === 0 || m >= xf) return lin(ls + m);
      const a = m / xf;
      return lin(ls + m) * Math.sin((a * Math.PI) / 2) + lin(le - xf + m) * Math.cos((a * Math.PI) / 2);
    };
  }

  // Where in its trimmed part (0 to 1) a sound is, `u` passes after it began: for the moving line.
  function place(s, u) {
    let v = u;
    if (s.loop) {
      const a = s.loopStart ?? 0, b = s.loopEnd ?? 1, L = Math.max(1e-6, b - a);
      if (u >= b) v = s.dir === 2 ? ((t) => (t < L ? a + t : b - (t - L)))((u - a) % (2 * L)) : a + ((u - a) % L);
    } else if (s.dir === 2) v = u <= 1 ? u : Math.max(0, 2 - u);
    v = Math.max(0, Math.min(1, v));
    return s.dir === 1 ? 1 - v : v;
  }

  // The note a recording sounds at: { note (MIDI), cents off it }, or null where no one pitch is clear.
  function detectPitch(data, sr) {
    let peak = 0, start = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    if (!(peak > 0)) return null;
    while (Math.abs(data[start]) < peak * 0.25) start++;
    const most = Math.floor(sr / 25), W = Math.min(4096, Math.floor((data.length - 2) / 2));
    // (Past the attack, where there is room for that.)
    start = Math.max(0, Math.min(start + Math.round(0.02 * sr), data.length - W - Math.min(most, W) - 1));
    const top = Math.min(most, data.length - start - W - 1), least = Math.max(2, Math.floor(sr / 5000));
    if (W < 64 || top <= least) return null;
    const d = new Float64Array(top + 1);
    let sum = 0;
    d[0] = 1;
    for (let lag = 1; lag <= top; lag++) {
      let x = 0;
      for (let i = start, end = start + W; i < end; i++) { const e = data[i] - data[i + lag]; x += e * e; }
      sum += x;
      d[lag] = sum ? (x * lag) / sum : 1;
    }
    let lag = least;
    while (lag < top && !(d[lag] < 0.15)) lag++;
    if (lag >= top) {
      lag = least;
      for (let i = least; i < top; i++) if (d[i] < d[lag]) lag = i;
      if (d[lag] > 0.35) return null;
    }
    while (lag + 1 < top && d[lag + 1] < d[lag]) lag++;
    const a = d[lag - 1], b = d[lag], c = d[lag + 1] ?? b, bend = a - 2 * b + c;
    const midi = 69 + 12 * Math.log2(sr / (lag + (bend > 0 ? (a - c) / (2 * bend) : 0)) / 440), note = Math.round(midi);
    return { note, cents: Math.round((midi - note) * 100) };
  }

  const api = { DEFAULTS, plain, stretched, thereAndBack, piece, reader, place, detectPitch };
  api.source = String(samplePlayModule); // for the audio thread
  if (typeof module !== 'undefined') module.exports = api;
  else root.SamplePlay = api;
})(this);
