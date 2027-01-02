// Audio processing only: no page code here, so it can be tested with Node.
// A "track" is an array of channels, each a Float32Array.
(function dspModule(root) {
  'use strict';

  const TAU = Math.PI * 2;
  const nextPow2 = (n) => 1 << Math.ceil(Math.log2(Math.max(2, n)));
  const wrap = (a) => a - TAU * Math.round(a / TAU);

  // In-place radix-2 FFT.
  // The turning factors for each size of transform, worked out once.
  const twiddles = new Map();
  function turns(n) {
    let t = twiddles.get(n);
    if (!t) {
      const cos = new Float64Array(n >> 1), sin = new Float64Array(n >> 1);
      for (let k = 0; k < n >> 1; k++) { cos[k] = Math.cos((TAU * k) / n); sin[k] = Math.sin((TAU * k) / n); }
      twiddles.set(n, (t = { cos, sin }));
    }
    return t;
  }

  function fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const { cos, sin } = turns(n), sign = inverse ? 1 : -1;
    // The first two passes need no multiplying.
    for (let i = 0; i + 1 < n; i += 2) {
      const xr = re[i + 1], xi = im[i + 1];
      re[i + 1] = re[i] - xr; im[i + 1] = im[i] - xi;
      re[i] += xr; im[i] += xi;
    }
    for (let len = 4; len <= n; len <<= 1) {
      const half = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = i, w = 0; k < i + half; k++, w += step) {
          const cr = cos[w], ci = sign * sin[w], h = k + half;
          const xr = re[h] * cr - im[h] * ci;
          const xi = re[h] * ci + im[h] * cr;
          re[h] = re[k] - xr; im[h] = im[k] - xi;
          re[k] += xr; im[k] += xi;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  function mono(track) {
    const out = new Float32Array(track[0].length);
    for (const ch of track) for (let i = 0; i < out.length; i++) out[i] += ch[i] / track.length;
    return out;
  }

  // 1 inside lo..hi Hz, fading to 0 over half an octave either side.
  function bandWeight(f, lo, hi) {
    if (f <= 0) return 0;
    const edge = (x) => (x >= 0 ? 1 : x <= -0.5 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x * 2));
    return edge(Math.log2(f / lo)) * edge(Math.log2(hi / f));
  }

  // Hits are sudden rises in the spectrum. sensitivity is 0..1.
  function detectOnsets(x, sr, { sensitivity = 0.5, minGapMs = 60 } = {}) {
    const size = 1024, hop = 256, frames = Math.ceil(x.length / hop);
    const flux = new Float32Array(frames);
    let prev = new Float32Array(size / 2);
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let f = 0; f < frames; f++) {
      const start = f * hop - size / 2;
      for (let i = 0; i < size; i++) {
        re[i] = (x[start + i] || 0) * (0.5 - 0.5 * Math.cos((TAU * i) / size));
        im[i] = 0;
      }
      fft(re, im);
      const mag = new Float32Array(size / 2);
      let sum = 0;
      for (let k = 0; k < size / 2; k++) {
        mag[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));
        sum += Math.max(0, mag[k] - prev[k]);
      }
      flux[f] = sum / (size / 2);
      prev = mag;
    }
    let max = 0;
    for (const v of flux) max = Math.max(max, v);
    if (!max) return [];
    const floor = max * (0.02 + 0.4 * (1 - sensitivity) ** 2);
    const around = Math.round((0.15 * sr) / hop);
    const gap = (minGapMs / 1000) * sr;
    const found = [];
    for (let f = 0; f < frames; f++) {
      const v = flux[f];
      if (v < floor || v < (flux[f - 1] || 0) || v < (flux[f + 1] || 0)) continue;
      const near = Array.from(flux.subarray(Math.max(0, f - around), f + around)).sort((a, b) => a - b);
      if (v < near[near.length >> 1] * (1 + 2 * (1 - sensitivity)) + floor * 0.5) continue;
      const at = refineOnset(x, f * hop, sr);
      const last = found[found.length - 1];
      if (last && at - last.at < gap) {
        if (v > last.v) found[found.length - 1] = { at, v };
      } else found.push({ at, v });
    }
    return found.map((o) => o.at);
  }

  // The first sample near `rough` that reaches a fair fraction of the local peak.
  function refineOnset(x, rough, sr) {
    const from = Math.max(0, rough - Math.round(0.012 * sr));
    const to = Math.min(x.length, rough + Math.round(0.012 * sr));
    let before = 0;
    for (let i = Math.max(0, from - Math.round(0.005 * sr)); i < from; i++) before = Math.max(before, Math.abs(x[i]));
    let peak = 0;
    for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(x[i]));
    const threshold = before + (peak - before) * 0.2;
    for (let i = from; i < to; i++) if (Math.abs(x[i]) > threshold) return i;
    return Math.max(0, Math.min(x.length - 1, rough));
  }

  // ---------------------------------------------------------------- one track

  // At each hit, turn the phases of the frequencies so they peak together.
  function alignSingle(track, sr, onsets, {
    strength = 1, windowMs = 60, targetMs = 2, preMs = 3, lowHz = 30, highHz = 12000,
  } = {}) {
    const out = track.map((ch) => Float32Array.from(ch));
    if (!strength) return out;
    const len = track[0].length, mid = mono(track);
    const pre = Math.round((preMs / 1000) * sr);
    const body = Math.round((windowMs / 1000) * sr);
    const lead = Math.max(pre, Math.round(0.003 * sr));
    onsets.forEach((onset, index) => {
      const start = onset - lead;
      const next = index + 1 < onsets.length ? onsets[index + 1] - lead : len;
      const end = Math.min(len, onset + body, next);
      const span = end - start;
      if (span < 64) return;
      const size = nextPow2(span * 2);
      const tail = Math.round((end - onset) * 0.35);
      // Fades in before the hit and out before the window ends.
      const shape = (i) => {
        const t = start + i;
        if (t < onset) return Math.sin((Math.PI / 2) * (i / lead)) ** 2;
        if (t > end - tail) return Math.sin((Math.PI / 2) * ((end - t) / tail)) ** 2;
        return 1;
      };
      const load = (ch) => {
        const re = new Float64Array(size), im = new Float64Array(size);
        for (let i = 0; i < span; i++) re[i] = (ch[start + i] || 0) * shape(i);
        fft(re, im);
        return { re, im };
      };

      // Work out one rotation per frequency from the mono sum, so stereo width is kept.
      const m = load(mid);
      const half = size / 2;
      const at = onset - start + Math.round((targetMs / 1000) * sr);
      const ideal = (k) => -TAU * ((k * at) % size) / size;
      let lean = 0;
      for (let k = 1; k < half; k++) {
        const w = bandWeight((k * sr) / size, lowHz, highHz);
        if (w) lean += w * Math.hypot(m.re[k], m.im[k]) * Math.cos(Math.atan2(m.im[k], m.re[k]) - ideal(k));
      }
      const flip = lean < 0 ? Math.PI : 0;
      const turn = new Float64Array(half);
      for (let k = 1; k < half; k++) {
        const w = bandWeight((k * sr) / size, lowHz, highHz);
        if (w) turn[k] = strength * w * wrap(ideal(k) + flip - Math.atan2(m.im[k], m.re[k]));
      }

      track.forEach((ch, c) => {
        const { re, im } = load(ch);
        const dre = new Float64Array(size), dim = new Float64Array(size);
        for (let k = 1; k < half; k++) {
          if (!turn[k]) continue;
          const cos = Math.cos(turn[k]), sin = Math.sin(turn[k]);
          // Only the change is rebuilt, so anything left unturned stays exactly as it was.
          dre[k] = re[k] * (cos - 1) - im[k] * sin;
          dim[k] = im[k] * (cos - 1) + re[k] * sin;
          dre[size - k] = dre[k];
          dim[size - k] = -dim[k];
        }
        fft(dre, dim, true);
        // Keep the change inside the window: nothing earlier than preMs before the hit.
        for (let t = Math.max(0, onset - pre); t < end; t++) {
          let gain = 1;
          if (t < onset) gain = Math.sin((Math.PI / 2) * ((t - onset + pre) / pre)) ** 2;
          else if (t > end - tail) gain = Math.sin((Math.PI / 2) * ((end - t) / tail)) ** 2;
          out[c][t] += dre[t - start] * gain;
        }
      });
    });
    return out;
  }

  // ---------------------------------------------------------- several tracks

  // How well `x` matches `ref` at each lag around one hit (positive lag: x is late).
  function correlate(ref, x, onset, sr, maxLag) {
    const lead = Math.round(0.005 * sr), span = Math.round(0.05 * sr);
    const size = nextPow2(span + 2 * maxLag);
    const ar = new Float64Array(size), ai = new Float64Array(size);
    const br = new Float64Array(size), bi = new Float64Array(size);
    let ea = 0, eb = 0;
    for (let i = 0; i < span; i++) {
      ar[i] = ref[onset - lead + i] || 0;
      ea += ar[i] * ar[i];
    }
    for (let i = 0; i < span + 2 * maxLag; i++) br[i] = x[onset - lead - maxLag + i] || 0;
    for (let i = maxLag; i < maxLag + span; i++) eb += br[i] * br[i];
    fft(ar, ai);
    fft(br, bi);
    for (let k = 0; k < size; k++) {
      const re = ar[k] * br[k] + ai[k] * bi[k];
      const im = ar[k] * bi[k] - ai[k] * br[k];
      ar[k] = re; ai[k] = im;
    }
    fft(ar, ai, true);
    const curve = new Float64Array(2 * maxLag + 1);
    const norm = Math.sqrt(ea * eb) || 1;
    for (let i = 0; i < curve.length; i++) curve[i] = ar[i] / norm;
    return { curve, energy: ea };
  }

  // Strongest match in either polarity, to a fraction of a sample.
  function peakOf(curve, from = 0, to = curve.length, sign = 0) {
    const value = (i) => (sign ? curve[i] * sign : Math.abs(curve[i]));
    let best = from;
    for (let i = from; i < to; i++) if (value(i) > value(best)) best = i;
    const polarity = sign || (curve[best] < 0 ? -1 : 1);
    let frac = 0;
    if (best > 0 && best < curve.length - 1) {
      const a = curve[best - 1] * polarity, b = curve[best] * polarity, c = curve[best + 1] * polarity;
      const d = a - 2 * b + c;
      if (d < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d));
    }
    return { index: best + frac, polarity, score: curve[best] * polarity };
  }

  // Reads `ch` `delayAt(t)` samples late, with windowed-sinc interpolation.
  function shift(ch, delayAt, gain) {
    const out = new Float32Array(ch.length), taps = 16;
    let lastFrac = -1;
    const kernel = new Float64Array(taps * 2);
    for (let t = 0; t < ch.length; t++) {
      const pos = t + delayAt(t);
      const whole = Math.floor(pos), frac = pos - whole;
      if (frac !== lastFrac) {
        for (let i = 0; i < taps * 2; i++) {
          const d = i - taps + 1 - frac;
          kernel[i] = d === 0 ? 1 : (Math.sin(Math.PI * d) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos((Math.PI * d) / taps));
        }
        lastFrac = frac;
      }
      let sum = 0;
      for (let i = 0; i < taps * 2; i++) sum += (ch[whole + i - taps + 1] || 0) * kernel[i];
      out[t] = sum * gain;
    }
    return out;
  }

  // A filter that turns each frequency of `x` towards the phase of `ref`, judged at the hits.
  function phaseFilter(ref, x, sr, onsets, { strength, lowHz, highHz }) {
    const size = 8192, half = size / 2;
    const lead = Math.round(0.005 * sr), span = Math.min(half, Math.round(0.08 * sr)), fade = Math.round(0.02 * sr);
    const cr = new Float64Array(half + 1), ci = new Float64Array(half + 1);
    const pr = new Float64Array(half + 1), px = new Float64Array(half + 1);
    for (const onset of onsets) {
      const load = (s) => {
        const re = new Float64Array(size), im = new Float64Array(size);
        for (let i = 0; i < span; i++) {
          let w = 1;
          if (i < lead) w = i / lead;
          else if (i > span - fade) w = (span - i) / fade;
          re[i] = (s[onset - lead + i] || 0) * w;
        }
        fft(re, im);
        return { re, im };
      };
      const a = load(ref), b = load(x);
      for (let k = 0; k <= half; k++) {
        cr[k] += a.re[k] * b.re[k] + a.im[k] * b.im[k];
        ci[k] += a.im[k] * b.re[k] - a.re[k] * b.im[k];
        pr[k] += a.re[k] ** 2 + a.im[k] ** 2;
        px[k] += b.re[k] ** 2 + b.im[k] ** 2;
      }
    }
    const hr = new Float64Array(size), hi = new Float64Array(size);
    hr[0] = 1; hr[half] = 1;
    for (let k = 1; k < half; k++) {
      // Average over about a sixth of an octave, so the correction stays smooth.
      const width = Math.max(2, Math.round(k * 0.06));
      let r = 0, i = 0, a = 0, b = 0;
      for (let j = Math.max(1, k - width); j <= Math.min(half - 1, k + width); j++) {
        r += cr[j]; i += ci[j]; a += pr[j]; b += px[j];
      }
      const agreement = Math.min(1, (1.5 * Math.hypot(r, i)) / (Math.sqrt(a * b) || 1));
      const phi = strength * agreement * bandWeight((k * sr) / size, lowHz, highHz) * Math.atan2(i, r);
      hr[k] = hr[size - k] = Math.cos(phi);
      hi[k] = Math.sin(phi);
      hi[size - k] = -hi[k];
    }
    fft(hr, hi, true);
    const fir = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      fir[i] = hr[(i + half) % size] * (0.5 - 0.5 * Math.cos((TAU * i) / size));
    }
    return fir;
  }

  // Overlap-add convolution, with the filter's built-in delay taken back off.
  function convolve(ch, fir) {
    const size = fir.length * 2, block = size - fir.length + 1, delay = fir.length / 2;
    const fr = new Float64Array(size), fi = new Float64Array(size);
    fr.set(fir);
    fft(fr, fi);
    const out = new Float32Array(ch.length);
    for (let start = 0; start < ch.length; start += block) {
      const re = new Float64Array(size), im = new Float64Array(size);
      for (let i = 0; i < block && start + i < ch.length; i++) re[i] = ch[start + i];
      fft(re, im);
      for (let k = 0; k < size; k++) {
        const r = re[k] * fr[k] - im[k] * fi[k];
        im[k] = re[k] * fi[k] + im[k] * fr[k];
        re[k] = r;
      }
      fft(re, im, true);
      for (let i = 0; i < size; i++) {
        const t = start + i - delay;
        if (t >= 0 && t < out.length) out[t] += re[i];
      }
    }
    return out;
  }

  // Line every track up with tracks[refIndex]. Returns the new tracks and what was done.
  function alignTracks(tracks, sr, refIndex, onsets, {
    maxMs = 10, auto = true, perHit = true, strength = 1, lowHz = 30, highHz = 12000,
  } = {}) {
    // Nothing to line up and nothing to turn: don't spend seconds measuring a long song.
    if (!auto && !strength) return { tracks: tracks.map((track) => track.map((ch) => Float32Array.from(ch))), report: [] };
    const ref = mono(tracks[refIndex]);
    // Smooth material may have no hits at all, so compare it at regular points instead.
    if (!onsets.length) {
      onsets = [];
      for (let t = Math.round(0.01 * sr); t < ref.length; t += Math.round(0.5 * sr)) onsets.push(t);
    }
    const maxLag = Math.round((maxMs / 1000) * sr);
    const fine = Math.round(0.0005 * sr);
    const report = [];
    const out = tracks.map((track, n) => {
      if (n === refIndex) return track.map((ch) => Float32Array.from(ch));
      const x = mono(track);
      const hits = onsets.map((o) => correlate(ref, x, o, sr, maxLag));
      const total = new Float64Array(2 * maxLag + 1);
      let energy = 0;
      for (const h of hits) {
        energy += h.energy;
        for (let i = 0; i < total.length; i++) total[i] += h.curve[i] * h.energy;
      }
      for (let i = 0; i < total.length; i++) total[i] /= energy || 1;
      // With auto off, timing and polarity stay as the user set them.
      // A steady tone matches equally well at many delays, so lean towards the smallest.
      const leaning = total.map((v, i) => v * (1 - (0.01 * Math.abs(i - maxLag)) / (maxLag || 1)));
      const pick = Math.round(peakOf(leaning).index);
      const best = auto
        ? peakOf(total, Math.max(0, pick - 1), Math.min(total.length, pick + 2))
        : { index: maxLag, polarity: 1 };
      const delay = best.index - maxLag;

      // Each hit may move a little from the overall figure, if it matches clearly.
      const delays = hits.map((h) => {
        if (!auto || !perHit) return delay;
        const mid = Math.round(best.index);
        const p = peakOf(h.curve, Math.max(0, mid - fine), Math.min(h.curve.length, mid + fine + 1), best.polarity);
        return p.score > 0.5 ? p.index - maxLag : delay;
      });
      const early = Math.round(0.02 * sr), late = Math.round(0.005 * sr);
      let next = 1;
      const delayAt = (t) => {
        while (next < onsets.length && t >= onsets[next] - late) next++;
        const here = delays[next - 1];
        if (next >= onsets.length || t <= onsets[next] - early) return here;
        const mix = (t - (onsets[next] - early)) / (early - late);
        return here + (delays[next] - here) * mix;
      };
      let moved = track.map((ch) => shift(ch, delayAt, best.polarity));
      if (strength) {
        const fir = phaseFilter(ref, mono(moved), sr, onsets, { strength, lowHz, highHz });
        moved = moved.map((ch) => convolve(ch, fir));
      }
      const after = mono(moved);
      report.push({
        track: n,
        delayMs: (delay / sr) * 1000,
        inverted: best.polarity < 0,
        spreadMs: ((Math.max(...delays) - Math.min(...delays)) / sr) * 1000,
        before: matchAt(ref, x, onsets, sr),
        after: matchAt(ref, after, onsets, sr),
      });
      return moved;
    });
    return { tracks: out, report };
  }

  // Correlation with the reference over all hits, with no time shift: -1 to 1.
  function matchAt(ref, x, onsets, sr) {
    const lead = Math.round(0.005 * sr), span = Math.round(0.05 * sr);
    let ab = 0, aa = 0, bb = 0;
    for (const o of onsets) {
      for (let i = o - lead; i < o - lead + span; i++) {
        const a = ref[i] || 0, b = x[i] || 0;
        ab += a * b; aa += a * a; bb += b * b;
      }
    }
    return ab / (Math.sqrt(aa * bb) || 1);
  }

  // -------------------------------------------------------------- cancellation

  const BANDS = [[20, 80], [80, 200], [200, 500], [500, 2000], [2000, 6000], [6000, 20000]];

  // How much level is lost when `a` and `b` are summed. 0 dB is what two unrelated
  // signals would give; below that they are cancelling, above it they reinforce.
  function cancellation(a, b, sr) {
    const size = 4096, hop = 2048, len = Math.max(a.length, b.length);
    const sum = BANDS.map(() => 0), parts = BANDS.map(() => 0);
    const frames = [];
    let loudest = 0;
    for (let start = -hop; start < len; start += hop) {
      const load = (x) => {
        const re = new Float64Array(size), im = new Float64Array(size);
        for (let i = 0; i < size; i++) re[i] = (x[start + i] || 0) * (0.5 - 0.5 * Math.cos((TAU * i) / size));
        fft(re, im);
        return { re, im };
      };
      const A = load(a), B = load(b);
      let s = 0, p = 0;
      BANDS.forEach(([lo, hi], n) => {
        for (let k = Math.ceil((lo * size) / sr); k < Math.min(size / 2, (hi * size) / sr); k++) {
          const together = (A.re[k] + B.re[k]) ** 2 + (A.im[k] + B.im[k]) ** 2;
          const apart = A.re[k] ** 2 + A.im[k] ** 2 + B.re[k] ** 2 + B.im[k] ** 2;
          sum[n] += together; parts[n] += apart;
          s += together; p += apart;
        }
      });
      frames.push({ start: Math.max(0, start), end: Math.min(len, start + size), s, p });
      loudest = Math.max(loudest, p);
    }
    const db = (s, p) => (p > 1e-9 ? 10 * Math.log10(Math.max(s / p, 1e-4)) : 0);
    // Stretches that lose 1.5 dB or more, ignoring near-silence.
    const spots = [];
    for (const f of frames) {
      if (f.p < loudest * 0.001 || db(f.s, f.p) > -1.5) continue;
      const last = spots[spots.length - 1];
      if (last && f.start <= last[1]) last[1] = f.end;
      else spots.push([f.start, f.end]);
    }
    const total = (list) => list.reduce((x, y) => x + y, 0);
    const all = total(parts);
    return {
      overall: db(total(sum), all),
      // A band with next to nothing in it says nothing either way.
      bands: BANDS.map(([lo, hi], n) => ({ lo, hi, db: parts[n] > all * 0.005 ? db(sum[n], parts[n]) : null })),
      spots,
    };
  }

  // Try lining each track up, with and without phase matching, and keep whichever
  // sums best with the reference. A track that can't be improved is left alone.
  function fixCancellation(tracks, sr, refIndex, onsets, options = {}) {
    const ref = mono(tracks[refIndex]);
    const tries = [0, options.strength === undefined ? 1 : options.strength].map((strength) =>
      alignTracks(tracks, sr, refIndex, onsets, { ...options, auto: true, strength }));
    const report = [];
    const out = tracks.map((track, n) => {
      if (n === refIndex) return track.map((ch) => Float32Array.from(ch));
      const before = cancellation(ref, mono(track), sr);
      let best = { tracks: track.map((ch) => Float32Array.from(ch)), after: before, done: null, phase: false };
      tries.forEach((attempt, i) => {
        const after = cancellation(ref, mono(attempt.tracks[n]), sr);
        if (after.overall > best.after.overall + 0.1) {
          best = { tracks: attempt.tracks[n], after, done: attempt.report.find((r) => r.track === n), phase: i === 1 };
        }
      });
      report.push({ track: n, before, after: best.after, done: best.done, phase: best.phase });
      return best.tracks;
    });
    return { tracks: out, report };
  }

  // What to multiply `after` by so it is as loud overall (RMS) as `before`.
  function matchGain(before, after) {
    const energy = (track) => track.reduce((sum, ch) => ch.reduce((s, v) => s + v * v, sum), 0);
    const a = energy(after);
    return a > 1e-12 ? Math.sqrt(energy(before) / a) : 1;
  }

  // ------------------------------------------------------------------- limiter

  // Turn up by `driveDb`. A bump that would pass the ceiling (zero crossing to zero
  // crossing) is scaled so its tip just touches it, keeping its shape. Nothing is clipped.
  function limit(track, { driveDb = 0, ceilingDb = -0.3 } = {}) {
    const drive = 10 ** (driveDb / 20), ceiling = 10 ** (ceilingDb / 20);
    return track.map((ch) => {
      const out = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) out[i] = ch[i] * drive;
      for (let start = 0, end; start < out.length; start = end) {
        const above = out[start] >= 0;
        let peak = 0;
        for (end = start; end < out.length && out[end] >= 0 === above; end++) peak = Math.max(peak, Math.abs(out[end]));
        if (peak > ceiling) for (let i = start; i < end; i++) out[i] *= ceiling / peak;
      }
      return out;
    });
  }

  // ------------------------------------------- transient bands without an FFT

  // A transient band with `noFft`: no frames, so nothing is smeared or warbles. The band's range is
  // picked out by one filter, a sudden rise of its volume over what it has been lately is a hit,
  // and while the hit lasts that whole range is turned by the band's gain. Sample by sample, so
  // playback and export are the same. It cannot pick single frequencies out of a hit.
  const isHit = (band) => band.spectral && band.mode === 'transient' && !!band.noFft;
  function hitBand(sr) {
    let filter = null, lift = 0, needed = 0, fade = 0;
    const z = [[0, 0], [0, 0]];
    const run = new Float64Array(3); // the range's volume now, what it has been lately, how much of a hit is on
    let held = 0;
    const HOLD = Math.round(0.012 * sr); // rides over a low note's cycle, so a steady one is no hit
    const fall = Math.exp(-1 / (0.03 * sr)), up = 1 - Math.exp(-1 / (0.04 * sr)), down = 1 - Math.exp(-1 / (0.2 * sr));
    const open = 1 - Math.exp(-1 / (0.0002 * sr)); // a fifth of a millisecond: fast, without a click
    const part = (v, c) => {
      if (!filter) return v;
      const [b0, b1, b2, a1, a2] = filter, s = z[c], y = b0 * v + s[0];
      s[0] = b1 * v - a1 * y + s[1];
      s[1] = b2 * v - a2 * y;
      return y;
    };
    return {
      set(band) {
        const { type, freq, q = 0.71 } = band;
        filter = type === 'full' || type === 'tilt' ? null
          : type === 'lowshelf' || type === 'lowcut' ? onePole('highcut', freq, sr)
            : type === 'highshelf' || type === 'highcut' ? onePole('lowcut', freq, sr)
              : biquad('bandpass', freq, q, 0, sr);
        lift = 10 ** ((band.gain || 0) / 20) - 1;
        needed = band.gated === false ? 0 : band.threshold === undefined ? 3 : band.threshold;
        const ms = band.release === undefined ? 30 : band.release;
        fade = ms > 0 ? Math.exp(-1000 / (ms * sr)) : 0;
      },
      // Takes a sample of each side and leaves the range's two parts in `out`; returns how much of
      // a hit is on, 0 to 1.
      at(l, r, out) {
        const a = part(l, 0), b = part(r, 1), peak = Math.max(Math.abs(a), Math.abs(b));
        if (peak >= run[0]) { run[0] = peak; held = HOLD; }
        else if (held > 0) held--;
        else run[0] = Math.max(peak, run[0] * fall);
        const rise = run[0] > 1e-4 ? 20 * Math.log10(run[0] / (run[1] + 1e-4)) : 0;
        run[1] += (run[0] - run[1]) * (run[0] > run[1] ? up : down);
        const want = Math.max(0, Math.min(1, (rise - needed - 1) / 6));
        run[2] = want > run[2] ? run[2] + (want - run[2]) * open : Math.max(want, run[2] * fade);
        out[0] = a;
        out[1] = b;
        return run[2];
      },
      lift: () => lift,
    };
  }

  // One sample of all the hit bands, in place. Each listens to what comes in; with any soloed, only
  // what the soloed ones pick out is left.
  function hitSample(units, bands, L, R, i, part) {
    const l = L[i], r = R[i];
    let addL = 0, addR = 0, soloL = 0, soloR = 0, alone = false;
    for (let u = 0; u < bands.length; u++) {
      const amount = units[u].at(l, r, part);
      if (bands[u].solo) { alone = true; soloL += amount * part[0]; soloR += amount * part[1]; }
      else { const g = amount * units[u].lift(); addL += g * part[0]; addR += g * part[1]; }
    }
    L[i] = alone ? soloL : l + addL;
    if (R !== L) R[i] = alone ? soloR : r + addR;
  }

  function hitEq(track, sr, bands) {
    const out = track.map((ch) => Float32Array.from(ch)), part = new Float64Array(2);
    const units = bands.map((band) => { const unit = hitBand(sr); unit.set(band); return unit; });
    const moving = bands.flatMap((band, u) => (isModulated(band) ? [u] : []));
    for (let i = 0; i < out[0].length; i++) {
      if (i % EQ_STEP === 0) for (const u of moving) units[u].set(bandAt(bands[u], i, sr));
      hitSample(units, bands, out[0], out[1] || out[0], i, part);
    }
    return out;
  }

  // --------------------------------------------------------- dynamic equalizer

  // One band that gives way when its own range gets loud: the part of the sound in the range is
  // picked out, its volume is compared with the threshold, and that part is turned down by the ratio
  // of what is over. The band's gain is make-up. { set(band), push(l, r), reduction() }.
  function dynamicBand(sr) {
    let filter = null, level = -30, ratio = 4, makeup = 0, attack = 0, release = 0;
    const z = [[0, 0], [0, 0]];
    const hold = Math.exp(-1 / (0.03 * sr)); // long enough to ride over a low note's cycle
    const run = new Float64Array(2); // how loud the range is now, and the dB being taken off
    const ease = (ms) => (ms > 0 ? Math.exp(-1000 / (ms * sr)) : 0);
    const part = (v, c) => {
      if (!filter) return v;
      const [b0, b1, b2, a1, a2] = filter, s = z[c], y = b0 * v + s[0];
      s[0] = b1 * v - a1 * y + s[1];
      s[1] = b2 * v - a2 * y;
      return y;
    };
    return {
      set(band) {
        const { type, freq, q = 0.71 } = band;
        filter = type === 'full' || type === 'tilt' ? null
          : type === 'lowshelf' || type === 'lowcut' ? onePole('highcut', freq, sr)
            : type === 'highshelf' || type === 'highcut' ? onePole('lowcut', freq, sr)
              : biquad('bandpass', freq, q, 0, sr);
        level = band.level === undefined ? -30 : band.level;
        ratio = Math.max(1, band.ratio || 4);
        makeup = band.gain || 0;
        attack = band.timing === false ? 0 : ease(band.attack === undefined ? 10 : band.attack);
        release = band.timing === false ? 0 : ease(band.release === undefined ? 100 : band.release);
      },
      push(l, r) {
        const out = [l, r];
        this.at(out, out, 0, 1);
        return out;
      },
      // The same for sample `i` of two channels, in place, so that nothing is made.
      at(L, R, i, j = i) {
        const l = L[i], r = R[j];
        const a = part(l, 0), b = part(r, 1);
        const env = (run[0] = Math.max(Math.abs(a), Math.abs(b), run[0] * hold));
        const over = 20 * Math.log10(env + 1e-9) - level + 3;
        const past = over <= 0 ? 0 : over < 6 ? (over * over) / 12 : over - 3;
        const want = past * overCut(ratio), red = run[1];
        const now = (run[1] = want + (red - want) * (want > red ? attack : release));
        const g = 10 ** ((makeup - now) / 20) - 1;
        L[i] = l + g * a;
        R[j] = r + g * b;
      },
      reduction: () => run[1],
      level: () => 20 * Math.log10(run[0] + 1e-9), // of the band's range
    };
  }

  function dynamicEq(track, sr, band) {
    const unit = dynamicBand(sr);
    unit.set(band);
    const L = track[0], R = track[1] || track[0], out = track.map((ch) => new Float32Array(ch.length));
    const moves = isModulated(band);
    for (let i = 0; i < L.length; i++) {
      if (moves && i % EQ_STEP === 0) unit.set(bandAt(band, i, sr));
      const v = unit.push(L[i], R[i]);
      for (let c = 0; c < out.length; c++) out[c][i] = v[c];
    }
    return out;
  }

  // How many dB a dynamic band is pulling at sample `at`, for drawing.
  function dynamicNow(track, sr, band, at) {
    const unit = dynamicBand(sr);
    unit.set(band);
    const L = track[0], R = track[1] || track[0];
    for (let i = Math.max(0, Math.round(at - 0.4 * sr)), end = Math.min(L.length, Math.round(at)); i < end; i++) unit.push(L[i], R[i]);
    return unit.reduction();
  }

  // The volume of a band's range at sample `at`, and how much it is being turned down, for the meters.
  function dynamicMeter(track, sr, band, at) {
    const unit = dynamicBand(sr);
    unit.set(band);
    const L = track[0], R = track[1] || track[0];
    for (let i = Math.max(0, Math.round(at - 0.4 * sr)), end = Math.min(L.length, Math.round(at)); i < end; i++) unit.push(L[i], R[i]);
    return { level: unit.level(), reduction: unit.reduction() };
  }

  // The loudest a band's range gets, in dB: where to start its threshold.
  function dynamicPeak(track, sr, band) {
    const unit = dynamicBand(sr);
    unit.set({ ...band, level: -200, ratio: 1e9, attack: 0, release: 0, gain: 0, timing: false });
    let most = 0;
    const L = track[0], R = track[1] || track[0];
    for (let i = 0; i < L.length; i++) { unit.push(L[i], R[i]); if (unit.reduction() > most) most = unit.reduction(); }
    return Math.max(-80, Math.min(0, most - 200));
  }

  // ----------------------------------------------------------------- maximiser

  // Holds peaks under the ceiling by turning the level down smoothly, starting before each peak
  // arrives, so the waveform keeps its shape. `take(peak)` gives the gain for the sample that went
  // in `look - 1` samples ago; it is never more than that sample needs.
  function gainRider(look, limit, sr) {
    const need = new Float64Array(look), ramp = new Float64Array(look).fill(1);
    // The samples in the window that may yet be the neediest, oldest first, round and round.
    const held = new Float64Array(look + 1), size = look + 1;
    const coef = (ms) => Math.exp(-1000 / (ms * sr));
    const quick = coef(40), slowOn = coef(120), slowOff = coef(500);
    const state = new Float64Array([0, 1, 1, look]); // samples so far, the fast and slow followers, their sum
    let first = 0, count = 0;
    return (peak) => {
      const n = state[0];
      const r = peak > limit ? limit / peak : 1, i = n % look;
      need[i] = r;
      // The most that any sample in the window ahead needs.
      while (count && need[held[(first + count - 1) % size] % look] >= r) count--;
      held[(first + count) % size] = n;
      count++;
      if (held[first] <= n - look) { first = (first + 1) % size; count--; }
      const low = need[held[first] % look];
      // Lets go quickly after a lone peak, slowly after a long loud passage.
      const fast = (state[1] = low < state[1] ? low : low + (state[1] - low) * quick);
      const slow = (state[2] = low + (state[2] - low) * (low < state[2] ? slowOn : slowOff));
      const env = Math.min(fast, slow);
      const sum = (state[3] += env - ramp[i]);
      ramp[i] = env;
      state[0] = n + 1;
      return Math.min(1, sum / look);
    };
  }

  // A delay of `length` samples.
  function delayLine(length) {
    const kept = new Float64Array(Math.max(1, length)), at = new Int32Array(1);
    return length ? (v) => { const i = at[0], out = kept[i]; kept[i] = v; at[0] = (i + 1) % length; return out; } : (v) => v;
  }

  // A low-pass that delays every frequency alike: three running averages in a row.
  function smoothLow(width) {
    const lines = [0, 1, 2].map(() => delayLine(width)), sums = new Float64Array(3);
    return (v) => {
      for (let s = 0; s < 3; s++) {
        sums[s] += v - lines[s](v);
        v = sums[s] / width;
      }
      return v;
    };
  }

  // Peaks between samples, as a converter will rebuild them.
  const PHASES = [0.25, 0.5, 0.75].map((t) => Array.from({ length: 16 }, (_, i) => {
    const x = i - 7 - t;
    return (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 8.5));
  }));

  // A limiter for loudness that stays out of the way. The sound is split into lows, middle and
  // highs (which add back to exactly what came in), each held on its own so a bass hit does not
  // drag the rest down with it; then the whole is held under the ceiling, between samples too.
  // Returns { latency, push(left, right) } working one sample at a time.
  function maximiser(sr, { driveDb = 0, ceilingDb = -1 } = {}) {
    const drive = 10 ** (driveDb / 20), ceiling = 10 ** (ceilingDb / 20);
    const odd = (v) => Math.max(1, Math.round(v) | 1);
    const wide = odd(sr / 320), narrow = odd(sr / 11000);
    const splitDelay = (3 * (wide - 1)) / 2, highDelay = (3 * (narrow - 1)) / 2;
    const bandLook = Math.round(0.004 * sr), look = Math.round(0.003 * sr);
    const limits = [0.8, 1, 0.7].map((v) => v * ceiling);
    const riders = limits.map((limit) => gainRider(bandLook, limit, sr));
    const channels = [0, 1].map(() => ({
      low: smoothLow(wide), upper: smoothLow(narrow), dry: delayLine(splitDelay), align: delayLine(splitDelay - highDelay),
      bands: [0, 1, 2].map(() => delayLine(bandLook - 1)), recent: new Float64Array(16), out: delayLine(look - 1),
    }));
    const final = gainRider(look, ceiling * 0.995, sr);
    const split = [new Float64Array(3), new Float64Array(3)];
    const middle = new Float64Array(2), made = new Float64Array(2);
    let n = 0;
    // One sample of both sides in; the one `latency` earlier comes out, in `made` (kept for the next).
    const step = (l, r) => {
      for (let k = 0; k < 2; k++) {
        const c = channels[k], x = (k ? r : l) * drive;
        const low = c.low(x), under = c.align(c.upper(x)), dry = c.dry(x);
        split[k][0] = low; split[k][1] = under - low; split[k][2] = dry - under;
      }
      let a = 0, b = 0;
      for (let band = 0; band < 3; band++) {
        const g = riders[band](Math.max(Math.abs(split[0][band]), Math.abs(split[1][band])));
        a += channels[0].bands[band](split[0][band]) * g;
        b += channels[1].bands[band](split[1][band]) * g;
      }
      // Eight samples behind, so there is some of the wave on both sides to rebuild it from.
      let peak = 0;
      for (let k = 0; k < 2; k++) {
        const recent = channels[k].recent, oldest = (n + 1) % 16;
        recent[n % 16] = k ? b : a;
        middle[k] = recent[(oldest + 7) % 16];
        peak = Math.max(peak, Math.abs(middle[k]));
        for (let p = 0; p < PHASES.length; p++) {
          const taps = PHASES[p];
          let v = 0;
          for (let i = 0; i < 16; i++) v += recent[(oldest + i) % 16] * taps[i];
          peak = Math.max(peak, Math.abs(v));
        }
      }
      n = (n + 1) % 16777216;
      const g = final(peak);
      for (let k = 0; k < 2; k++) made[k] = Math.max(-ceiling, Math.min(ceiling, channels[k].out(middle[k]) * g));
      return made;
    };
    const push = (l, r) => { const v = step(l, r); return [v[0], v[1]]; };
    return { latency: splitDelay + bandLook - 1 + 8 + look - 1, push, step };
  }

  function maximize(track, sr, params) {
    const { latency, push } = maximiser(sr, params);
    const len = track[0].length, out = track.map(() => new Float32Array(len));
    const L = track[0], R = track[1] || track[0];
    for (let i = 0; i < len + latency; i++) {
      const v = push(L[i] || 0, R[i] || 0);
      if (i >= latency) out.forEach((ch, c) => { ch[i - latency] = v[c]; });
    }
    return out;
  }

  // ------------------------------------------------------------------- widener

  // Make a sound seem wider without changing it in mono. A second copy of the middle of the
  // sound is smeared in time (a chain of all-pass filters: the same frequencies at the same
  // levels, but arriving at slightly different moments), has its lows removed, and is added to
  // one side and taken away from the other. Left plus right is then exactly what it was, so mono
  // sounds the same; in stereo the two ears get similar but different sounds.
  //   amount: 0 to 1, how much of the copy.  spreadMs: how far it is smeared.
  //   keepBelowHz: lows stay in the middle.  ceilingDb: if set, peaks are brought back under it
  //   by one gain for both sides, so the mono sum stays as it was.
  function widen(track, sr, { amount = 0.4, spreadMs = 3, keepBelowHz = 150, ceilingDb } = {}) {
    const L = track[0], R = track[1] || track[0], n = L.length;
    if (!amount) return [Float32Array.from(L), Float32Array.from(R)];
    const mid = new Float32Array(n), side = new Float32Array(n);
    for (let i = 0; i < n; i++) { mid[i] = (L[i] + R[i]) / 2; side[i] = (L[i] - R[i]) / 2; }
    // Four all-pass stages with unrelated delays, so no regular echo or ring stands out.
    let copy = Float32Array.from(mid);
    for (const scale of [1, 1.37, 1.91, 2.53]) {
      const d = Math.max(1, Math.round((spreadMs / 1000) * sr * scale)), g = 0.5, x = copy, y = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const xd = i >= d ? x[i - d] : 0, yd = i >= d ? y[i - d] : 0;
        y[i] = -g * x[i] + xd + g * yd;
      }
      copy = y;
    }
    runSections(copy, eqSections({ type: 'lowcut', freq: keepBelowHz, slope: 24, q: 0.71 }, sr));
    const outL = new Float32Array(n), outR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      outL[i] = mid[i] + side[i] + amount * copy[i];
      outR[i] = mid[i] - side[i] - amount * copy[i];
    }
    if (ceilingDb !== undefined) {
      const ceiling = 10 ** (ceilingDb / 20);
      for (let start = 0, end; start < n; start = end) {
        const above = mid[start] >= 0;
        let peak = 0;
        for (end = start; end < n && mid[end] >= 0 === above; end++) peak = Math.max(peak, Math.abs(outL[end]), Math.abs(outR[end]));
        if (peak > ceiling) for (let i = start; i < end; i++) { outL[i] *= ceiling / peak; outR[i] *= ceiling / peak; }
      }
    }
    return [outL, outR];
  }

  // How alike the two sides are (1 is mono, 0 is unrelated, below 0 is opposed), and the energy of left plus right.
  function stereoStats(track) {
    const L = track[0], R = track[1] || track[0];
    let ll = 0, rr = 0, lr = 0, sum = 0;
    for (let i = 0; i < L.length; i++) { ll += L[i] * L[i]; rr += R[i] * R[i]; lr += L[i] * R[i]; sum += (L[i] + R[i]) ** 2; }
    return { correlation: lr / (Math.sqrt(ll * rr) || 1), monoEnergy: sum / 4 };
  }

  // --------------------------------------------------------- frequency limiter

  const SIZE = 2048, HOP = 512;
  const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / SIZE));

  // `into` is a frame made before, to be written over (the player's, so that it makes nothing).
  function frame(ch, start, into) {
    const re = into ? into.re.fill(0) : new Float64Array(SIZE), im = into ? into.im.fill(0) : new Float64Array(SIZE);
    for (let i = Math.max(0, -start), end = Math.min(SIZE, ch.length - start); i < end; i++) re[i] = ch[start + i] * hann[i];
    fft(re, im);
    return into || { re, im };
  }

  // Loudest channel at each frequency, in dB where a full-scale sine reads 0.
  function levels(spectra, into) {
    const out = into ? into.fill(0) : new Float64Array(SIZE / 2 + 1);
    const scale = 16 / (SIZE * SIZE); // in power, so no square roots are needed
    for (const { re, im } of spectra) {
      for (let k = 0; k <= SIZE / 2; k++) {
        const power = re[k] * re[k] + im[k] * im[k];
        if (power > out[k]) out[k] = power;
      }
    }
    for (let k = 0; k <= SIZE / 2; k++) out[k] = 10 * Math.log10(out[k] * scale + 1e-18);
    return out;
  }

  // The line, falling `slope` dB per octave around 1 kHz.
  function ceilingCurve(sr, { ceilingDb = -24, slope = 3 }) {
    return Float64Array.from({ length: SIZE / 2 + 1 },
      (_, k) => ceilingDb - slope * Math.log2(Math.max(20, (k * sr) / SIZE) / 1000));
  }

  // How many dB to hold each frequency back, spread over its neighbours so it stays smooth.
  function holdBack(level, ceiling, { driveDb = 0, smoothing = 0.5 }) {
    const n = level.length;
    const over = level.map((v, k) => Math.max(0, v + driveDb - ceiling[k]));
    const reach = (k) => Math.min(32, Math.max(2, Math.round(k * 0.06 * smoothing)));
    const widest = over.map((_, k) => {
      let m = 0;
      // Twice as wide as the averaging below, so a whole peak is held by its full amount.
      for (let j = Math.max(0, k - 2 * reach(k)); j <= Math.min(n - 1, k + 2 * reach(k)); j++) m = Math.max(m, over[j]);
      return m;
    });
    return over.map((own, k) => {
      let sum = 0, count = 0;
      for (let j = Math.max(0, k - reach(k)); j <= Math.min(n - 1, k + reach(k)); j++) { sum += widest[j]; count++; }
      return Math.max(own, sum / count);
    });
  }

  // Rebuild the audio with a gain per frequency per moment. `gainsFor` gets each
  // moment's levels and returns linear gains.
  // With `probe` ({ at, lead } in samples) nothing is rebuilt: the frames leading up to `at` are
  // run so the state settles, and the gains for the frame at `at` are returned.
  function reshape(track, gainsFor, probe) {
    const len = track[0].length;
    if (probe) {
      const last = Math.max(0, Math.round((probe.at - SIZE / 2 - (HOP - SIZE)) / HOP));
      let gains = null;
      for (let j = Math.max(0, last - Math.ceil(probe.lead / HOP)); j <= last; j++) {
        gains = gainsFor(levels(track.map((ch) => frame(ch, HOP - SIZE + j * HOP))));
      }
      return gains;
    }
    const out = track.map(() => new Float32Array(len));
    const weight = new Float32Array(len);
    // Two channels go through one transform together, one as the real part and one as the
    // imaginary: the gains are the same for both, so they come back apart on their own.
    const pair = track.length === 2 && { re: new Float64Array(SIZE), im: new Float64Array(SIZE) };
    for (let start = HOP - SIZE; start < len; start += HOP) {
      if (pair) {
        const { re, im } = pair, [left, right] = track;
        re.fill(0); im.fill(0);
        const first = Math.max(0, -start), end = Math.min(SIZE, len - start);
        for (let i = first; i < end; i++) { re[i] = left[start + i] * hann[i]; im[i] = right[start + i] * hann[i]; }
        fft(re, im);
        const level = new Float64Array(SIZE / 2 + 1), scale = 4 / (SIZE * SIZE);
        for (let k = 0; k <= SIZE / 2; k++) {
          const m = (SIZE - k) % SIZE;
          const a = re[k] + re[m], b = im[k] - im[m], c = im[k] + im[m], d = re[m] - re[k];
          level[k] = 10 * Math.log10(Math.max(a * a + b * b, c * c + d * d) * scale + 1e-18);
        }
        const gains = gainsFor(level);
        for (let k = 0; k < SIZE; k++) {
          const g = gains[k <= SIZE / 2 ? k : SIZE - k];
          re[k] *= g; im[k] *= g;
        }
        fft(re, im, true);
        for (let i = first; i < end; i++) {
          out[0][start + i] += re[i] * hann[i];
          out[1][start + i] += im[i] * hann[i];
          weight[start + i] += hann[i] * hann[i];
        }
        continue;
      }
      const spectra = track.map((ch) => frame(ch, start));
      const gains = gainsFor(levels(spectra));
      spectra.forEach(({ re, im }, c) => {
        for (let k = 0; k <= SIZE / 2; k++) {
          re[k] *= gains[k]; im[k] *= gains[k];
          if (k > 0 && k < SIZE / 2) { re[SIZE - k] = re[k]; im[SIZE - k] = -im[k]; }
        }
        fft(re, im, true);
        for (let i = Math.max(0, -start); i < SIZE && start + i < len; i++) out[c][start + i] += re[i] * hann[i];
      });
      for (let i = Math.max(0, -start); i < SIZE && start + i < len; i++) weight[start + i] += hann[i] * hann[i];
    }
    for (const ch of out) for (let i = 0; i < len; i++) ch[i] /= weight[i] || 1;
    return out;
  }

  // Flanging is two copies of a sound a fraction of a millisecond apart cutting regular notches
  // into each other. `parts` are the tracks that were added up into `sum`. Wherever the sum is
  // quieter than the tracks would be if they simply added as separate sounds, that frequency is
  // lifted back towards it, by at most `maxBoostDb`, moment by moment.
  function deflange(parts, sum, sr, { amount = 1, maxBoostDb = 9, lowHz = 60, highHz = 16000 } = {}) {
    if (parts.length < 2 || !amount) return sum.map((ch) => Float32Array.from(ch));
    const len = sum[0].length, n = SIZE / 2 + 1, maxBoost = 10 ** (maxBoostDb / 20);
    const out = sum.map(() => new Float32Array(len));
    const weight = new Float32Array(len);
    const lo = (lowHz * SIZE) / sr, hi = (highHz * SIZE) / sr;
    // 0 outside the range, 1 inside, easing over a few bins at each edge.
    const inRange = Float64Array.from({ length: n }, (_, k) => Math.max(0, Math.min(1, (k - lo) / 4 + 0.5, (hi - k) / 4 + 0.5)));
    for (let start = HOP - SIZE; start < len; start += HOP) {
      sum.forEach((chan, c) => {
        const S = frame(chan, start);
        const power = new Float64Array(n);
        for (const part of parts) {
          const X = frame(part[Math.min(c, part.length - 1)], start);
          for (let k = 0; k < n; k++) power[k] += X.re[k] * X.re[k] + X.im[k] * X.im[k];
        }
        const want = new Float64Array(n);
        for (let k = 0; k < n; k++) {
          const have = Math.hypot(S.re[k], S.im[k]), target = Math.sqrt(power[k]);
          want[k] = have < 1e-12 ? (target > 1e-9 ? maxBoost : 1) : Math.min(maxBoost, Math.max(1, target / have));
        }
        // Spread each lift a bin either side, so a notch is filled across its whole width.
        const wide = want.map((v, k) => Math.max(v, want[Math.max(0, k - 1)], want[Math.min(n - 1, k + 1)]));
        const gains = wide.map((v, k) => v ** (amount * inRange[k]));
        for (let k = 0; k < n; k++) {
          S.re[k] *= gains[k]; S.im[k] *= gains[k];
          if (k > 0 && k < SIZE / 2) { S.re[SIZE - k] = S.re[k]; S.im[SIZE - k] = -S.im[k]; }
        }
        fft(S.re, S.im, true);
        for (let i = Math.max(0, -start); i < SIZE && start + i < len; i++) out[c][start + i] += S.re[i] * hann[i];
      });
      for (let i = Math.max(0, -start); i < SIZE && start + i < len; i++) weight[start + i] += hann[i] * hann[i];
    }
    for (const ch of out) for (let i = 0; i < len; i++) ch[i] /= weight[i] || 1;
    return out;
  }

  // Turn every frequency up by `driveDb`; those that reach the line stop there.
  function spectralLimit(track, sr, options = {}) {
    const { driveDb = 0, smoothing = 0.5 } = options;
    const ceiling = ceilingCurve(sr, options);
    // Holding starts at once and lets go gradually, so levels don't flutter.
    const decay = Math.exp(-HOP / (sr * (0.01 + 0.19 * smoothing)));
    let held = new Float64Array(SIZE / 2 + 1);
    return reshape(track, (level) => {
      const now = holdBack(level, ceiling, options);
      held = held.map((h, k) => Math.max(now[k], h * decay));
      return held.map((h) => 10 ** ((driveDb - h) / 20));
    });
  }

  // ----------------------------------------------------------------- equalizer

  // A band: { type, freq, gain, q, slope, on, spectral, threshold, attack, release }.
  // One second-order section, from the RBJ audio EQ cookbook.
  function biquad(type, freq, q, gain, sr) {
    const w = TAU * Math.min(freq, sr * 0.49) / sr, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
    const A = 10 ** (gain / 40), r = 2 * Math.sqrt(A) * alpha;
    let b, a;
    if (type === 'bell') {
      b = [1 + alpha * A, -2 * cos, 1 - alpha * A]; a = [1 + alpha / A, -2 * cos, 1 - alpha / A];
    } else if (type === 'lowshelf') {
      b = [A * (A + 1 - (A - 1) * cos + r), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - r)];
      a = [A + 1 + (A - 1) * cos + r, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - r];
    } else if (type === 'highshelf') {
      b = [A * (A + 1 + (A - 1) * cos + r), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - r)];
      a = [A + 1 - (A - 1) * cos + r, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - r];
    } else {
      a = [1 + alpha, -2 * cos, 1 - alpha];
      if (type === 'lowcut') b = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
      else if (type === 'highcut') b = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
      else if (type === 'notch') b = [1, -2 * cos, 1];
      // Every frequency at the same level, only its timing turned about `freq`.
      else if (type === 'allpass') b = [1 - alpha, -2 * cos, 1 + alpha];
      else b = [alpha, 0, -alpha]; // bandpass
    }
    return [b[0] / a[0], b[1] / a[0], b[2] / a[0], a[1] / a[0], a[2] / a[0]];
  }

  // A 6 dB per octave cut.
  function onePole(type, freq, sr) {
    const t = Math.tan(Math.PI * Math.min(freq, sr * 0.49) / sr), a1 = (t - 1) / (t + 1);
    return type === 'lowcut' ? [1 / (1 + t), -1 / (1 + t), 0, a1, 0] : [t / (1 + t), t / (1 + t), 0, a1, 0];
  }

  // A low shelf as steep as `order` (even) asks, with no ripple: half its gain at `freq`.
  function steepShelf(freq, gain, order, sr) {
    const w = Math.tan(Math.PI * Math.min(freq, sr * 0.49) / sr), spread = 10 ** (gain / (40 * order));
    return Array.from({ length: order / 2 }, (_, i) => {
      const damp = 2 * Math.cos((Math.PI * (2 * i + 1)) / (2 * order));
      const [b, a] = [w * spread, w / spread].map((r) => [1 + damp * r + r * r, 2 * (r * r - 1), 1 - damp * r + r * r]);
      return [b[0] / a[0], b[1] / a[0], b[2] / a[0], a[1] / a[0], a[2] / a[0]];
    });
  }

  // Shapes made of many bells: each returns its teeth as [frequency, gain, Q]. The band's frequency
  // places them, its gain is how far each goes, Q how sharp, and the steepness how many there are.
  const comb = (ratio, sign) => ({ freq, gain, q }, count) => Array.from({ length: count }, (_, i) => {
    const r = ratio(i);
    // (The same width in Hz for every tooth, as a delay line gives.)
    return [freq * r, gain * sign(i), Math.max(0.5, q) * 6 * Math.max(0.5, r)];
  });
  const vowel = (formants) => ({ freq, gain, q }) => formants.map((hz, i) => [(hz * freq) / 500, gain * [1, 0.85, 0.6][i], Math.max(0.5, q) * [4, 6, 8][i]]);
  const TEETH = {
    comb: comb((i) => i + 1, () => 1), // every multiple of the frequency
    combodd: comb((i) => i + 0.5, () => 1), // and between them, as a comb that subtracts
    flange: comb((i) => (i + 1) / 2, (i) => (i % 2 ? -1 : 1)), // up and down by turns
    phaser: ({ freq, gain, q }, count) => { const n = 2 + Math.round(count / 4); return Array.from({ length: n }, (_, i) => [freq * 2.2 ** (i - (n - 1) / 2), gain, Math.max(0.5, q) * 2]); },
    vowela: vowel([730, 1090, 2440]), vowele: vowel([530, 1840, 2480]), voweli: vowel([270, 2290, 3010]), vowelo: vowel([570, 840, 2410]),
  };

  // The sections that make up one band. `slope` is 6, 12, 24, 48, 96 or 192 dB per octave.
  // A compressor on an ordinary (not spectral) band: its shape moves with the sound.
  const isDynamic = (band) => band.mode === 'compress' && !band.spectral;
  // A spectral band only does something with a compressor on it or a range of at least 0.1 dB
  // (a node left at a hair off nothing would otherwise cost seconds on a long song).
  // A transient band can be soloed: only what it takes for a hit is heard, to check what it finds.
  const soloed = (band) => band.mode === 'transient' && !!band.solo;
  const spectralActs = (band) => band.mode === 'compress' || soloed(band) || Math.abs(band.gain || 0) >= 0.1;
  // How much of what is over the threshold is taken off. A ratio of 100 stands for infinity: all of it.
  const overCut = (ratio) => (ratio >= 100 ? 1 : 1 - 1 / Math.max(1, ratio || 4));

  function eqSections({ type, freq, gain = 0, q = 0.71, slope = 12, mode, spectral }, sr) {
    if (isDynamic({ mode, spectral })) return []; // see dynamicBand
    if (type === 'full') return []; // the whole range: no filter of its own, only for spectral bands
    if (TEETH[type]) {
      const count = slope <= 12 ? 8 : slope <= 24 ? 16 : 24;
      return TEETH[type]({ freq, gain, q }, count).filter(([f]) => f >= 10 && f < sr * 0.45).map(([f, g, width]) => biquad('bell', f, width, g, sr));
    }
    if (type === 'lowcut' || type === 'highcut') {
      if (slope === 6) return [onePole(type, freq, sr)];
      const order = slope / 6;
      // Butterworth stages; the Q control sets the resonance of the sharpest one.
      return Array.from({ length: order / 2 }, (_, i) => {
        const flat = 1 / (2 * Math.cos((Math.PI * (2 * i + 1)) / (2 * order)));
        return biquad(type, freq, i === order / 2 - 1 ? flat * (q / 0.71) : flat, 0, sr);
      });
    }
    const count = Math.max(1, Math.round(slope / 12));
    const many = (make) => Array.from({ length: count }, make);
    // A steeper bell has a flat top and steep sides. Q sets how wide it is, as for any bell.
    // Steeper shelves likewise: a high shelf is the whole range turned up, less a low shelf.
    if (type === 'lowshelf' && slope >= 24) return steepShelf(freq, gain, slope / 6, sr);
    if (type === 'highshelf' && slope >= 24) return [[10 ** (gain / 20), 0, 0, 0, 0], ...steepShelf(freq, -gain, slope / 6, sr)];
    if (type === 'bell' && slope >= 24) {
      const half = 2 ** (Math.asinh(1 / (2 * q)) / Math.LN2);
      return [...steepShelf(freq * half, gain, slope / 6, sr), ...steepShelf(freq / half, -gain, slope / 6, sr)];
    }
    if (type === 'tilt') {
      return [...many(() => biquad('lowshelf', freq, 0.4, -gain / count, sr)),
        ...many(() => biquad('highshelf', freq, 0.4, gain / count, sr))];
    }
    return many(() => biquad(type, freq, q, gain / count, sr));
  }

  function sectionDb([b0, b1, b2, a1, a2], w) {
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const top = Math.hypot(b0 + b1 * c1 + b2 * c2, b1 * s1 + b2 * s2);
    const bottom = Math.hypot(1 + a1 * c1 + a2 * c2, a1 * s1 + a2 * s2);
    return 20 * Math.log10((top + 1e-12) / (bottom + 1e-12));
  }

  const HAS_GAIN = ['bell', 'lowshelf', 'highshelf', 'tilt', ...Object.keys(TEETH)];

  // What the bands do at frequency `f`, in dB.
  function eqResponse(bands, sr, f) {
    const w = TAU * f / sr;
    return bands.reduce((sum, band) => (band.on === false || (band.add && band.add !== 'off') ? sum
      : eqSections(band, sr).reduce((s, section) => s + sectionDb(section, w), sum)), 0);
  }

  // Spectral bands only act on frequencies standing `threshold` dB above their
  // surroundings, moving each by up to the band's gain.
  // 0..1: how much frequency `f` belongs to a spectral band, from its shape.
  function bandShape(band, sr, f) {
    const gain = HAS_GAIN.includes(band.type) ? 12 : 0;
    const db = eqResponse([{ ...band, on: true, gain, mode: undefined }], sr, Math.max(10, f));
    return Math.max(0, Math.min(1, gain ? Math.abs(db) / (band.type === 'tilt' ? 6 : gain)
      : band.type === 'notch' ? -db / 12 : 1 + db / 12));
  }

  // How many frames the player reads ahead for noise bands, in place of the whole recording: the
  // floor creeps up a dB a frame looking backwards, so anything further off cannot lower it.
  const NOISE_AHEAD = 128;
  function spectralEq(track, sr, bands, probe) {
    const n = SIZE / 2 + 1;
    const given = bands, movers = given.flatMap((b, i) => (isModulated(b) ? [i] : []));
    bands = given.slice();
    let frameAt = (probe && probe.first) || 0; // which of the song's frames comes next
    const shapes = bands.map((band) => Float64Array.from({ length: n }, (_, k) => bandShape(band, sr, (k * sr) / SIZE)));
    // Each band eases into and out of its reduction. Times are in milliseconds.
    const ease = (ms) => (ms > 0 ? Math.exp(-HOP / (sr * ms / 1000)) : 0);
    // Turned off, a band reacts at once and lets go at once.
    const timing = bands.map((b) => ({
      attack: b.timing === false ? 0 : ease(b.attack === undefined ? 10 : b.attack),
      release: b.timing === false ? 0 : ease(b.release === undefined ? 100 : b.release),
    }));
    const moving = (probe && probe.moving) || bands.map(() => new Float64Array(n));
    const kept = (probe && probe.kept) || {}; // what the player carries over when a band is changed
    // For noise bands: the quietest each frequency has been lately. It drops at once to any
    // lower level and creeps up about 4 dB a second, so it follows the noise, not the music.
    const floors = kept.floors || (kept.floors = []);
    const rise = (4 * HOP) / sr;
    const anyNoise = bands.some((b) => b.mode === 'noise');
    const envelopeState = kept.envelope || (kept.envelope = {});
    let tonal = kept.tonal || null; // how much each frequency has been a steady, narrow peak lately (0 to 1)
    // Smooths a frame's levels over neighbouring frequencies, following a rise at once but only
    // sinking slowly, so the noise-or-not decision doesn't flicker with the noise itself.
    const smoothed = (level, state) => {
      const total = new Float64Array(n + 1);
      for (let k = 0; k < n; k++) total[k + 1] = total[k] + Math.max(-100, level[k]);
      const near = new Float64Array(n);
      for (let k = 0; k < n; k++) { const lo = k > 4 ? k - 4 : 0, hi = k + 5 < n ? k + 5 : n; near[k] = (total[hi] - total[lo]) / (hi - lo); }
      const held = state.held || (state.held = Float64Array.from(near));
      for (let k = 0; k < n; k++) held[k] = near[k] > held[k] ? near[k] : held[k] + (near[k] - held[k]) * 0.15;
      return held;
    };
    // Looking ahead: the quietest each frequency gets over the next moments. A noise that has just
    // started will stay about as loud, so it counts as noise from its very first frame; a hit dies
    // away within moments and so still stands out.
    // Average level within about a third of an octave either side.
    const sums = new Float64Array(n + 1), nearby = new Float64Array(n);
    const aroundOf = (level) => {
      for (let k = 0; k < n; k++) sums[k + 1] = sums[k] + Math.max(-100, level[k]);
      for (let k = 0; k < n; k++) {
        const lo = Math.max(0, Math.floor(k * 0.8) - 4), hi = Math.min(n, Math.ceil(k * 1.25) + 5);
        nearby[k] = (sums[hi] - sums[lo]) / (hi - lo);
      }
      return nearby; // good until the next call
    };
    const noiseMargin = Math.min(...bands.filter((b) => b.mode === 'noise').map((b) => (b.threshold === undefined ? 6 : b.threshold)));
    // 0 to 1: how much each frequency is a narrow peak standing out of the noise around it.
    const peakiness = (level, around) => {
      const out = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        let peak = level[k];
        if (k > 0 && level[k - 1] > peak) peak = level[k - 1];
        if (k < n - 1 && level[k + 1] > peak) peak = level[k + 1];
        const by = (peak - around[k] - noiseMargin - 5) / 6;
        out[k] = by > 1 ? 1 : by > 0 ? by : 0;
      }
      return out;
    };
    let ahead = null, tonalAhead = null, loudAhead = null, frameNo = 0;
    if (anyNoise && !(probe && probe.live)) { // live playback can't look ahead: close, not exact
      const len = track[0].length, total = Math.max(1, Math.ceil((len - (HOP - SIZE)) / HOP));
      let from = 0, to = total - 1;
      if (probe) {
        const last = Math.max(0, Math.round((probe.at - SIZE / 2 - (HOP - SIZE)) / HOP));
        from = Math.max(0, last - Math.ceil(probe.lead / HOP));
        to = Math.min(total - 1, last + Math.ceil((0.6 * sr) / HOP));
      }
      const state = {}, quiet = [], tones = [], starting = [];
      for (let j = from; j <= to; j++) {
        // A frame that begins in silence holds only the edge of what follows: too quiet to say
        // anything about its noise floor.
        const at = HOP - SIZE + j * HOP;
        starting.push(track.every((ch) => ch.subarray(Math.max(0, at), Math.max(0, at + HOP)).every((v) => Math.abs(v) < 1e-5)));
        const level = levels(track.map((ch) => frame(ch, HOP - SIZE + j * HOP)));
        const near = smoothed(level, state);
        quiet.push(Int8Array.from(near, (v) => Math.max(-127, Math.min(127, Math.round(v)))));
        tones.push(Uint8Array.from(peakiness(level, aroundOf(level)), (v) => Math.round(v * 255)));
      }
      // The loudest each frequency is in this frame and the next few. A frame is 43 ms long, so a
      // frame just before a hit sees only the hit's edge, but the hit still reaches its output.
      const loud = quiet.map((q, j) => {
        const m = Int8Array.from(q);
        for (let a = 1; a <= 4 && j + a < quiet.length; a++) for (let k = 0; k < n; k++) if (quiet[j + a][k] > m[k]) m[k] = quiet[j + a][k];
        return m;
      });
      for (let j = quiet.length - 2; j >= 0; j--) {
        for (let k = 0; k < n; k++) {
          quiet[j][k] = starting[j] ? quiet[j + 1][k] : Math.min(quiet[j][k], quiet[j + 1][k] + 1);
          // A tone that is about to start is protected from just before it does.
          tones[j][k] = Math.max(tones[j][k], Math.floor(tones[j + 1][k] * 0.85));
        }
      }
      ahead = quiet;
      loudAhead = loud;
      tonalAhead = tones;
    }
    // For transient bands: what each frequency has been at lately, and how much of a hit is still on.
    const hits = bands.map(() => null);
    const transients = (band, i, level) => {
      // Sharpness 0 to 10: how narrow a stretch of frequencies is picked out, wider higher up as
      // the ear hears it.
      const soft = (10 - (band.sharpness === undefined ? 5 : band.sharpness)) / 5;
      const width = (k) => Math.round(3 + k * 0.08 * soft);
      const sums = new Float64Array(n + 1);
      for (let k = 0; k < n; k++) sums[k + 1] = sums[k] + 10 ** (Math.max(-100, level[k]) / 10);
      const mean = (totals, k, wide) => {
        const lo = Math.max(0, k - wide), hi = Math.min(n, k + wide + 1);
        return (totals[hi] - totals[lo]) / (hi - lo);
      };
      const now = Float64Array.from(level, (_, k) => mean(sums, k, width(k)));
      const state = hits[i] || (hits[i] = { lately: Float64Array.from(now), held: new Float64Array(n) });
      const up = 1 - Math.exp(-HOP / (sr * 0.04)), down = 1 - Math.exp(-HOP / (sr * 0.2));
      const fade = ease(band.release === undefined ? 30 : band.release);
      const needed = band.gated === false ? 0 : band.threshold === undefined ? 3 : band.threshold;
      const risen = new Float64Array(n + 1);
      for (let k = 0; k < n; k++) {
        // A hit is a sudden rise over what was there just before, and over what was just beside
        // it too, so that a note that only wavers in pitch is not taken for one.
        let before = 0;
        for (let j = Math.max(0, k - 4), end = Math.min(n - 1, k + 4); j <= end; j++) before = Math.max(before, state.lately[j]);
        const rise = now[k] > 1e-8 ? 10 * Math.log10(now[k] / (before + 1e-12)) : 0;
        risen[k + 1] = risen[k] + Math.max(0, Math.min(1, (rise - needed - 0.0) / 6));
      }
      for (let k = 0; k < n; k++) {
        // Evened out over neighbouring frequencies, so single ones don't flick on and off; it then
        // dies away at the decay.
        state.held[k] = Math.max(mean(risen, k, width(k)), state.held[k] * fade);
        state.lately[k] += (now[k] - state.lately[k]) * (now[k] > state.lately[k] ? up : down);
      }
      return state.held;
    };
    // `looked` is [quiet, loud, tonal] for this moment, from a player that reads ahead itself.
    // What it answers with is used at once and written over by the next call.
    const gains = new Float64Array(n), hit = bands.map(() => null);
    const alone = bands.some(soloed);
    const gainsFor = (level, looked) => {
      // Bands moved by modulators are where the song has them at the middle of this frame.
      let when = HOP - SIZE / 2 + frameAt++ * HOP;
      const loop = probe && probe.loop;
      if (loop && when >= loop[1]) when = loop[0] + ((when - loop[0]) % (loop[1] - loop[0]));
      for (const i of movers) {
        const now = bandAt(given[i], Math.max(0, when), sr), was = bands[i];
        if (now.freq !== was.freq || now.q !== was.q || !when) for (let k = 0; k < n; k++) shapes[i][k] = bandShape(now, sr, (k * sr) / SIZE);
        bands[i] = now;
      }
      for (let i = 0; i < bands.length; i++) if (bands[i].mode === 'transient') hit[i] = transients(bands[i], i, level);
      // Each frequency's level jumps about from moment to moment even in steady noise, so the
      // floor is learned from the level averaged over a few neighbouring frequencies.
      let near = level;
      const slot = Math.min(frameNo++, ahead ? ahead.length - 1 : 0);
      const [soon, soonLoud, soonTonal] = looked || [ahead && ahead[slot], loudAhead && loudAhead[slot], tonalAhead && tonalAhead[slot]];
      if (anyNoise) near = smoothed(level, envelopeState);
      bands.forEach((band, i) => {
        if (band.mode !== 'noise') return;
        const floor = floors[i] || (floors[i] = Float64Array.from(near));
        // Far below the sound (as at the start of a file) it climbs quickly; close to it, slowly.
        for (let k = 0; k < n; k++) floor[k] = near[k] < floor[k] ? near[k] : floor[k] + Math.max(rise, (near[k] - floor[k]) * (near[k] - floor[k] > 25 ? 0.12 : 0.03));
      });
      const around = aroundOf(level);
      // A ringing resonance is a narrow peak standing out of the noise around it, and it stays
      // there. Noise only fluctuates, so a peak has to be well above its surroundings to count, and
      // is remembered for a moment so the noise's own flicker never takes it away.
      if (anyNoise) {
        const held = tonal || (tonal = kept.tonal = new Float64Array(n));
        const now = peakiness(level, around);
        for (let k = 0; k < n; k++) held[k] = Math.max(now[k], held[k] * 0.92, soonTonal ? soonTonal[k] / 255 : 0);
      }
      for (let k = 0; k < n; k++) {
        if (alone) {
          gains[k] = 0;
          for (let i = 0; i < bands.length; i++) if (soloed(bands[i])) gains[k] = Math.max(gains[k], Math.min(1, shapes[i][k]) * hit[i][k]);
          continue;
        }
        let db = 0;
        for (let i = 0; i < bands.length; i++) {
          const band = bands[i];
          if (!shapes[i][k]) continue;
          // With the threshold off the band always does its full amount.
          const margin = band.threshold === undefined ? 6 : band.threshold;
          const excess = band.gated === false ? Infinity : level[k] - around[k] - margin;
          if (hit[i]) { // only the hit is turned down, or up
            db += band.gain * shapes[i][k] * hit[i][k];
            continue;
          }
          let want;
          if (level[k] < -90) want = 0;
          else if (band.mode === 'compress') {
            // Turned down by how far this frequency is over the threshold, at the ratio; the
            // first 6 dB ease in.
            const over = level[k] - (band.level === undefined ? -30 : band.level) + 3;
            const past = over <= 0 ? 0 : over < 6 ? (over * over) / 12 : over - 3;
            want = past * overCut(band.ratio) * shapes[i][k];
          } else if (band.mode === 'noise') {
            // Noise is anything within `margin` dB of its frequency's floor, fading out over the
            // next 6 dB: a hit or a note standing well above the floor is left alone.
            // Two ways of telling: it sits near the floor, and it doesn't stand out from the
            // frequencies around it (a ringing resonance does both stand out and rise above the
            // floor). It is noise only when both say so.
            const byFloor = Math.max(0, Math.min(1, 1 - (Math.max(near[k], soonLoud ? soonLoud[k] : -Infinity) - Math.max(floors[i][k], soon ? soon[k] : -Infinity) - margin) / 6));
            const noisy = band.gated === false ? 1 : byFloor * (1 - tonal[k]);
            want = Math.abs(band.gain) * shapes[i][k] * noisy;
          // A cut brings a peak down towards its surroundings, never past them. A boost gives a peak
          // the whole gain, easing in over the first 6 dB it stands out, so it doesn't flicker.
          } else if (band.gain > 0) want = band.gain * Math.max(0, Math.min(1, excess / 6)) * shapes[i][k];
          else want = Math.min(Math.abs(band.gain), Math.max(0, excess)) * shapes[i][k];
          const keep = want > moving[i][k] ? timing[i].attack : timing[i].release;
          moving[i][k] = want + (moving[i][k] - want) * keep;
          // A compressor's gain is its make-up: added back, after the turning down.
          db += band.mode === 'compress' ? band.gain * shapes[i][k] - moving[i][k] : Math.sign(band.gain) * moving[i][k];
        }
        gains[k] = 10 ** (db / 20);
      }
      return gains;
    };
    // Live playback takes the gains a frame at a time. For noise bands it also measures the frames
    // ahead of the one it is making (`measure`) and looks back over them (`look`), as above.
    if (anyNoise && probe && probe.live) {
      const state = {};
      gainsFor.measure = (level, silent) => {
        const near = smoothed(level, state), peaks = peakiness(level, aroundOf(level));
        const quiet = new Int8Array(n), tones = new Uint8Array(n);
        for (let k = 0; k < n; k++) {
          const v = Math.round(near[k]);
          quiet[k] = v > 127 ? 127 : v < -127 ? -127 : v;
          tones[k] = Math.round(peaks[k] * 255);
        }
        return { level, silent, quiet, tones };
      };
      // The quietest each frequency gets over the frames ahead, a dB higher for every frame further
      // off that isn't silence. Kept up as frames come and go rather than gone through at every frame:
      // `old` has the earlier ones with the least from each to the end of them, `fresh` those since.
      const INF = 1 << 30;
      let old = [], fresh = [], freshLeast = new Int32Array(n).fill(INF), counted = 0;
      const spare = []; // arrays of frames gone, to be used again
      const lower = (into, from) => { for (let k = 0; k < n; k++) if (from[k] < into[k]) into[k] = from[k]; };
      const quietAhead = (frames) => {
        const held = old.length + fresh.length, window = frames.length - 1;
        const head = old.length ? old[old.length - 1].frame : fresh[0];
        if (held && head !== frames[0]) { // the first has been made and gone
          if (!old.length) {
            let least = null;
            for (let i = fresh.length - 1; i >= 0; i--) { // worked into each frame's own: no copies
              const own = fresh[i].rising;
              if (least) lower(own, least);
              old.push({ frame: fresh[i], least: (least = own) });
            }
            fresh = [];
            freshLeast.fill(INF);
          }
          spare.push(old.pop().least);
        }
        for (let j = old.length + fresh.length; j < window; j++) {
          const frame = frames[j], rising = spare.pop() || new Int32Array(n);
          frame.before = counted;
          if (frame.silent) rising.fill(INF);
          else { for (let k = 0; k < n; k++) rising[k] = frame.quiet[k] + counted; counted++; }
          frame.rising = rising;
          fresh.push(frame);
          lower(freshLeast, rising);
        }
        const last = frames[window], quiet = new Int8Array(n);
        if (!window) { quiet.set(last.quiet); return quiet; }
        const first = frames[0].before, least = old.length ? old[old.length - 1].least : freshLeast;
        for (let k = 0; k < n; k++) {
          let v = last.quiet[k] + counted;
          if (least[k] < v) v = least[k];
          if (freshLeast[k] < v) v = freshLeast[k];
          quiet[k] = v - first;
        }
        return quiet;
      };
      // `frames` are this one and those after it.
      gainsFor.look = (frames) => {
        const last = frames[frames.length - 1];
        // (A tone's protection dies away within 40 frames, so none further off counts.)
        const near = Math.min(frames.length - 1, 40);
        const quiet = quietAhead(frames), tones = Uint8Array.from(frames[near].tones), loud = Int8Array.from(frames[0].quiet);
        for (let j = near - 1; j >= 0; j--) {
          const t = frames[j].tones;
          for (let k = 0; k < n; k++) { const faded = (tones[k] * 0.85) | 0; tones[k] = t[k] > faded ? t[k] : faded; }
        }
        for (let j = Math.min(4, frames.length - 2); j > 0; j--) {
          const q = frames[j].quiet;
          for (let k = 0; k < n; k++) if (q[k] > loud[k]) loud[k] = q[k];
        }
        return [quiet, loud, tones];
      };
    }
    return probe && probe.live ? gainsFor : reshape(track, gainsFor, probe);
  }

  // --------------------------------------------------------- tone distortion

  // A spectral band that distorts the tones in its range and leaves the noise alone.
  const isDistort = (band) => !!band.spectral && band.mode === 'distort';

  const SHAPES = {
    soft: (u, d) => Math.tanh(d * u) / Math.tanh(d), // odd harmonics, gently
    tube: (u, d) => Math.tanh(d * (u + 0.35)) - Math.tanh(d * 0.35), // even and odd
    hard: (u, d) => Math.max(-1, Math.min(1, d * u)),
    fold: (u, d) => Math.sin((Math.PI / 2) * d * u),
    octave: (u, d) => Math.tanh(d * Math.abs(u)), // even: mostly an octave up
  };

  // The steady tones of a sound within the band: narrow peaks that stand above what is around them
  // and stay there. A frequency's level is averaged over a few moments first, which evens noise out,
  // so even a tone only a little above the noise can be told from it.
  // It only ever looks back, so the player can do it too, a frame at a time: `state` is what it
  // remembers from one to the next.
  function toneGains(sr, band, state = {}) {
    const n = SIZE / 2 + 1;
    const shape = Float64Array.from({ length: n }, (_, k) => bandShape(band, sr, (k * sr) / SIZE));
    const held = state.held || (state.held = new Float64Array(n));
    return (level) => {
      let { average, before } = state;
      const power = level.map((v) => 10 ** (Math.max(-100, v) / 10));
      // A sound that has just arrived starts the average afresh rather than being mixed with silence.
      const total = power.reduce((a, v) => a + v, 0);
      if (!average || total > 8 * average.reduce((a, v) => a + v, 0)) average = Float64Array.from(power);
      else for (let k = 0; k < n; k++) average[k] = average[k] * 0.75 + power[k] * 0.25;
      state.average = average;
      const db = average.map((v) => 10 * Math.log10(v));
      const sums = new Float64Array(n + 1);
      for (let k = 0; k < n; k++) sums[k + 1] = sums[k] + db[k];
      const now = new Float64Array(n);
      for (let k = 2; k < n - 2; k++) {
        if (db[k] < -80 || db[k] < db[k - 1] || db[k] < db[k + 1]) continue; // only the tops of peaks
        const lo = Math.max(0, Math.floor(k * 0.85) - 8), hi = Math.min(n, Math.ceil(k * 1.18) + 9);
        const from = Math.max(lo, k - 3), to = Math.min(hi, k + 4); // the peak is not its own surroundings
        const around = (sums[hi] - sums[lo] - (sums[to] - sums[from])) / (hi - lo - (to - from));
        const stands = Math.max(0, Math.min(1, (db[k] - around - 9) / 4));
        for (let j = k - 2; j <= k + 2; j++) now[j] = Math.max(now[j], stands);
      }
      for (let k = 0; k < n; k++) held[k] = Math.max(before ? Math.min(now[k], before[k]) : now[k], held[k] * 0.6);
      state.before = now;
      return Float64Array.from(held, (v, k) => v * Math.min(1, shape[k]));
    };
  }

  const tonesOf = (track, sr, band) => reshape(track, toneGains(sr, band));

  // `band.drive` is how hard (dB), `band.gain` how loud the new harmonics are (dB). Returns a maker
  // of channels: each is given the tones a stretch at a time and answers with the harmonics.
  function distorter(sr, band) {
    const shaper = SHAPES[band.shaper] || SHAPES.tube;
    const d = 10 ** ((band.drive === undefined ? 12 : band.drive) / 20), level = 10 ** ((band.gain || 0) / 20);
    // How much of a full sine comes through as the sine itself: that part is not new, so is taken off.
    let own = 0, offset = 0;
    for (let i = 0; i < 256; i++) {
      const s = Math.sin((2 * Math.PI * (i + 0.5)) / 256), y = shaper(s, d);
      own += (y * s) / 128;
      offset += y / 256;
    }
    // The curve is looked up rather than worked out at every point: far quicker.
    const STEPS = 4096, table = Float64Array.from({ length: STEPS + 2 }, (_, i) => {
      const v = (2 * Math.min(i, STEPS)) / STEPS - 1;
      return shaper(v, d) - own * v - offset;
    });
    const fall = Math.exp(-1 / (0.05 * sr)), block = Math.exp((-2 * Math.PI * 20) / sr);
    return () => {
      let env = 0, last = 0, was = 0, dc = 0;
      return (t, out) => {
        for (let i = 0; i < t.length; i++) {
          env = Math.max(Math.abs(t[i]), env * fall);
          if (env < 1e-6) { last = 0; continue; }
          // Each sample is worked at four points between it and the one before, to hold down aliasing.
          const u = t[i] / env;
          let y = 0;
          for (let j = 1; j <= 4; j++) {
            const v = last + ((u - last) * j) / 4;
            const at = ((v + 1) * STEPS) / 2, k = at | 0;
            y += table[k] + (table[k + 1] - table[k]) * (at - k);
          }
          last = u;
          const h = (y / 4) * env;
          dc = h - was + block * dc; // no standing offset
          was = h;
          out[i] += level * dc;
        }
      };
    };
  }

  // With `only`, just the harmonics come back.
  function distortTones(track, sr, band, only = false) {
    const tones = tonesOf(track, sr, band), channel = distorter(sr, band);
    return track.map((ch, c) => {
      const out = only ? new Float32Array(ch.length) : Float32Array.from(ch);
      channel()(tones[c], out);
      return out;
    });
  }

  // How far each frequency is being pulled down (or up) by the spectral bands at sample `at`,
  // in dB, for drawing. `track` should be what the bands are fed (after the fixed bands).
  function spectralReduction(track, sr, bands, at, leadMs = 400) {
    // The picture shows what the bands do, soloed or not.
    const spectral = bands.map((b) => (b.solo ? { ...b, solo: false } : b)).filter((b) => b.on !== false && b.spectral && !isDistort(b) && !isHit(b) && spectralActs(b) && !(b.add && b.add !== 'off'));
    if (!spectral.length) return null;
    const gains = spectralEq(track, sr, spectral, { at, lead: (leadMs / 1000) * sr });
    return { db: Float64Array.from(gains, (g) => 20 * Math.log10(g)), binHz: sr / SIZE };
  }

  // A filter with the bands' levels and no change of timing: symmetrical either side
  // of its centre. It is long enough (a third of a second) to follow low cuts.
  const LINEAR = { SIZE: 16384, HALF: 8192 };
  // Working it out takes several milliseconds, so it comes in steps the player can take one at a
  // time: each call does a part, and the last gives the filter.
  function linearPhaseDesign(bands, sr) {
    const { SIZE: size, HALF: half } = LINEAR;
    const sections = bands.flatMap((band) => eqSections(band, sr));
    const re = new Float64Array(size), im = new Float64Array(size);
    let k = 0, turned = false;
    return () => {
      if (k <= half) {
        for (const to = Math.min(half + 1, k + 1024); k < to; k++) {
          const db = sections.reduce((sum, s) => sum + sectionDb(s, (TAU * k) / size), 0);
          re[k] = re[(size - k) % size] = 10 ** (db / 20);
        }
        return null;
      }
      if (!turned) {
        turned = true;
        fft(re, im, true);
        return null;
      }
      return Float64Array.from({ length: size },
        (_, i) => re[(i + half) % size] * (0.5 - 0.5 * Math.cos((TAU * i) / size)));
    };
  }
  function linearPhaseFir(bands, sr) {
    const step = linearPhaseDesign(bands, sr);
    let fir = null;
    while (!fir) fir = step();
    return fir;
  }

  // Run sections over `x` in place.
  function runSections(x, sections) {
    for (const [b0, b1, b2, a1, a2] of sections) {
      let z1 = 0, z2 = 0;
      for (let i = 0; i < x.length; i++) {
        const v = x[i], y = b0 * v + z1;
        z1 = b1 * v - a1 * y + z2;
        z2 = b2 * v - a2 * y;
        x[i] = y;
      }
    }
    return x;
  }

  // A band split that costs the sound nothing. A low band is a steep low-pass (fourth-order
  // Butterworth) run forwards and then backwards over the whole recording, so it has no phase shift
  // at all and no FFT is involved. Each band is a difference of such low-passes (the high band is the
  // input minus the low one; with three bands the middle is what lies between the two), so the bands
  // always add back to the input exactly, at every frequency and every sample, and a click or a drum
  // hit lands where it did.
  //   bands 2 or 3; hz the (lower) crossover, hz2 the upper one when there are three.
  // bandSplitAll gives every band; bandSplit just one, `band` counting from 0 (the lowest).
  function zeroPhaseLow(x, sr, hz) {
    const cut = Math.max(20, Math.min(hz, sr * 0.45)), sections = [biquad('highcut', cut, 0.5412, 0, sr), biquad('highcut', cut, 1.3066, 0, sr)];
    const pad = Math.min(x.length - 1, Math.ceil((8 * sr) / cut) + 64), n = x.length + 2 * pad, w = new Float64Array(n);
    for (let i = 0; i < n; i++) { // the ends are mirrored, so the filter has something to settle on
      let k = i - pad;
      if (k < 0) k = -k; else if (k >= x.length) k = 2 * (x.length - 1) - k;
      w[i] = x[Math.max(0, Math.min(x.length - 1, k))];
    }
    runSections(w, sections);
    w.reverse();
    runSections(w, sections);
    w.reverse();
    return Float32Array.from(w.subarray(pad, pad + x.length));
  }
  // The same split as a filter, for the player: what one band lets through, symmetrical about its
  // middle and reaching `span` samples either side, long enough for the low-passes to die away.
  function bandSpan(sr, hz) {
    const cut = Math.max(20, Math.min(hz, sr * 0.45));
    let span = 1024;
    while (span < Math.ceil((8 * sr) / cut) + 64) span *= 2;
    return span;
  }
  function bandKernel(sr, { hz = 200, hz2 = 3000, bands = 2, band = 0 }) {
    const span = bandSpan(sr, hz), pulse = new Float32Array(2 * span + 1);
    pulse[span] = 1;
    const three = Number(bands) >= 3;
    const low = zeroPhaseLow(pulse, sr, hz), top = three ? zeroPhaseLow(pulse, sr, Math.max(hz2, hz * 1.05)) : null;
    return Float64Array.from(pulse, (one, i) => (band === 0 ? low[i] : !three ? one - low[i] : band === 1 ? top[i] - low[i] : one - top[i]));
  }
  function bandSplitAll(track, sr, { hz = 200, hz2 = 3000, bands = 2 } = {}) {
    const three = Number(bands) >= 3, upper = Math.max(hz2, hz * 1.05);
    const parts = track.map((x) => {
      const low = zeroPhaseLow(x, sr, hz), top = three ? zeroPhaseLow(x, sr, upper) : null;
      return three ? [low, Float32Array.from(top, (v, i) => v - low[i]), Float32Array.from(x, (v, i) => v - top[i])]
        : [low, Float32Array.from(x, (v, i) => v - low[i])];
    });
    return parts[0].map((_, band) => parts.map((p) => p[band])); // band -> channels
  }
  // `band` past the last one (the "all" choice) leaves the sound as it is.
  const bandSplit = (track, sr, p = {}) => ((p.band || 0) >= (Number(p.bands) >= 3 ? 3 : 2) ? track : bandSplitAll(track, sr, p)[p.band || 0]);

  // An echo. Each repeat is `feedback` as loud as the one before and softer in the highs (`toneHz`).
  // `pingPong` (0 to 1) sends the repeats from side to side: at 1, a sound on the left is repeated
  // on the right, then the left again. `mix` is how much of the echoes is added to the sound.
  // Made to be fed a block at a time (the live player does), keeping its place between blocks;
  // `process(p, left, right)` returns the two output channels, and settings can change between calls.
  // Three-band compression with no spectra and no splitting of the sound. The bands are only listened
  // to; what is turned down is the whole signal, through a level change and two shelving filters
  // that move with it. With nothing to turn down the sound comes out exactly as it went in, so any
  // number of these in a row add nothing of their own: no smearing, no vocoder sound.
  function multibandStream(sr) {
    // A two-pole state variable filter (Simper's). Its state is two numbers.
    const filter = () => ({ a: 0, b: 0 });
    const side = { low: filter(), high: filter(), midLow: filter(), midHigh: filter() };
    const shelves = [[filter(), filter()], [filter(), filter()]]; // for each channel: low, high
    const level = [0, 0, 0], k = Math.SQRT2;
    // Returns [low-passed, high-passed].
    const split = (s, x, g) => {
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const v3 = x - s.b, v1 = a1 * s.a + a2 * v3, v2 = s.b + a2 * s.a + a3 * v3;
      s.a = 2 * v1 - s.a;
      s.b = 2 * v2 - s.b;
      return [v2, x - k * v1 - v2];
    };
    // A shelf whose gain (as A, the square root of the voltage gain) may change at every sample.
    const shelf = (s, x, g0, A, high) => {
      const g = high ? g0 * Math.sqrt(A) : g0 / Math.sqrt(A);
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const v3 = x - s.b, v1 = a1 * s.a + a2 * v3, v2 = s.b + a2 * s.a + a3 * v3;
      s.a = 2 * v1 - s.a;
      s.b = 2 * v2 - s.b;
      return high ? A * A * x + k * (1 - A) * A * v1 + (1 - A * A) * v2 : x + k * (A - 1) * v1 + (A * A - 1) * v2;
    };
    const KNEE = 6;
    return {
      reduction: [0, 0, 0], // dB taken off each band at the end of the last block
      process(p, l, r, out) {
        const n = l.length, made = out || [new Float32Array(n), new Float32Array(n)];
        const lowHz = Math.min(p.lowHz ?? 200, sr * 0.2), highHz = Math.min(Math.max(p.highHz ?? 3000, lowHz * 1.5), sr * 0.45);
        const gLow = Math.tan((Math.PI * lowHz) / sr), gHigh = Math.tan((Math.PI * highHz) / sr);
        const attack = Math.exp(-1 / (sr * Math.max(0.0001, (p.attackMs ?? 10) / 1000)));
        const release = Math.exp(-1 / (sr * Math.max(0.001, (p.releaseMs ?? 120) / 1000)));
        const mix = p.mix ?? 1;
        const bands = ['low', 'mid', 'high'].map((b) => ({ thr: p[`${b}Thr`] ?? -24, slope: 1 - 1 / Math.max(1, p[`${b}Ratio`] ?? 2), gain: p[`${b}Gain`] ?? 0 }));
        const db = [0, 0, 0];
        for (let i = 0; i < n; i++) {
          const x = (l[i] + r[i]) / 2;
          const heard = [split(side.low, x, gLow)[0], split(side.midHigh, split(side.midLow, x, gLow)[1], gHigh)[0], split(side.high, x, gHigh)[1]];
          for (let b = 0; b < 3; b++) {
            const now = Math.abs(heard[b]);
            level[b] = now + (now > level[b] ? attack : release) * (level[b] - now);
            const over = 20 * Math.log10(level[b] + 1e-9) - bands[b].thr;
            const past = over <= -KNEE / 2 ? 0 : over >= KNEE / 2 ? over : (over + KNEE / 2) ** 2 / (2 * KNEE);
            this.reduction[b] = past * bands[b].slope;
            db[b] = (bands[b].gain - this.reduction[b]) * mix;
          }
          const whole = 10 ** (db[1] / 20), low = 10 ** ((db[0] - db[1]) / 40), high = 10 ** ((db[2] - db[1]) / 40);
          for (let c = 0; c < 2; c++) {
            const v = shelf(shelves[c][0], (c ? r : l)[i] * whole, gLow, low, false);
            made[c][i] = shelf(shelves[c][1], v, gHigh, high, true);
          }
        }
        return made;
      },
    };
  }

  // A compressor. Peak listens to each sample as it is; RMS to the average power over `rmsMs`, which
  // is nearer to how loud it sounds. Both channels are turned by the same amount. The reduction
  // follows the attack and release, in dB.
  function compressorStream(sr) {
    let power = 0, red = 0;
    return {
      reduction: 0, // dB being taken off at the end of the last block
      level: -200, // and what the detector reads there
      process(p, l, r, out) {
        const n = l.length, made = out || [new Float32Array(n), new Float32Array(n)];
        const rms = !!p.detect, thr = p.thresholdDb ?? -18, knee = Math.max(0, p.kneeDb ?? 6);
        const slope = (p.ratio ?? 4) >= 50 ? 1 : 1 - 1 / Math.max(1, p.ratio ?? 4);
        const ease = (ms) => (ms > 0 ? Math.exp(-1000 / (ms * sr)) : 0);
        const attack = ease(p.attackMs ?? 10), release = ease(p.releaseMs ?? 150), window = ease(p.rmsMs ?? 10);
        const makeup = p.makeupDb ?? 0, mix = p.mix ?? 1;
        let db = this.level;
        for (let i = 0; i < n; i++) {
          const a = l[i], b = r[i];
          power = (a * a + b * b) / 2 + (power - (a * a + b * b) / 2) * window;
          db = 20 * Math.log10((rms ? Math.sqrt(power) : Math.max(Math.abs(a), Math.abs(b))) + 1e-9);
          const over = db - thr;
          const past = 2 * over <= -knee ? 0 : 2 * over >= knee ? over : (over + knee / 2) ** 2 / (2 * knee);
          const want = past * slope;
          red = want + (red - want) * (want > red ? attack : release);
          const g = 1 - mix + mix * 10 ** ((makeup - red) / 20);
          made[0][i] = a * g;
          made[1][i] = b * g;
        }
        this.reduction = red;
        this.level = db;
        return made;
      },
    };
  }

  function delayStream(sr) {
    const buf = [new Float32Array(Math.ceil(2.1 * sr)), new Float32Array(Math.ceil(2.1 * sr))];
    const kept = new Float64Array(3); // the two tone filters, and the delay as it is now (in samples)
    const was = new Float64Array(3); // feedback, ping-pong and mix at the end of the last block
    let w = 0, started = false;
    const slide = 1 - Math.exp(-1 / (sr * 0.03)); // a new time is reached over about 30 ms, like tape
    return {
      process(p, left, right, out) {
        const { timeMs = 375, feedback = 0.4, toneHz = 6000, pingPong = 0, mix = 0.3 } = p;
        const want = Math.max(1, Math.min(buf[0].length - 2, (timeMs / 1000) * sr));
        let d = kept[2] || want, tone0 = kept[0], tone1 = kept[1];
        const n = left.length, size = buf[0].length, first = buf[0], second = buf[1];
        const fb0 = started ? was[0] : feedback, pp0 = started ? was[1] : pingPong, mx0 = started ? was[2] : mix;
        const lp = 1 - Math.exp((-TAU * Math.min(toneHz, sr * 0.45)) / sr);
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        const outL = out[0], outR = out[1];
        for (let i = 0; i < n; i++, w = w + 1 === size ? 0 : w + 1) {
          // The levels glide across the block; the time slides sample by sample.
          const t = (i + 1) / n;
          const fb = fb0 + (feedback - fb0) * t, pp = pp0 + (pingPong - pp0) * t, mx = mx0 + (mix - mx0) * t;
          d += (want - d) * slide;
          let at = w - d;
          if (at < 0) at += size;
          const i0 = Math.floor(at), i1 = i0 + 1 === size ? 0 : i0 + 1, fr = at - i0;
          const heard0 = first[i0] * (1 - fr) + first[i1] * fr, heard1 = second[i0] * (1 - fr) + second[i1] * fr;
          const l = left[i], r = right[i], mono = (l + r) / 2;
          // Each side's echo returns softened; at full ping-pong it crosses over to the other side.
          const back0 = (tone0 += lp * (((1 - pp) * heard0 + pp * heard1) - tone0));
          const back1 = (tone1 += lp * (((1 - pp) * heard1 + pp * heard0) - tone1));
          first[w] = ((1 - pp) * l + pp * mono) + fb * back0;
          second[w] = (1 - pp) * r + fb * back1;
          outL[i] = l + mx * heard0;
          outR[i] = r + mx * heard1;
        }
        kept[0] = tone0; kept[1] = tone1; kept[2] = d;
        was[0] = feedback; was[1] = pingPong; was[2] = mix;
        started = true;
        return out;
      },
    };
  }
  function delayEcho(track, sr, p = {}) {
    const left = track[0], right = track[Math.min(1, track.length - 1)];
    const out = delayStream(sr).process(p, left, right);
    return track.length > 1 || p.pingPong ? out : [out[0]];
  }

  // ----------------------------------------------------------------- reverb
  // The sound is held back (pre-delay), smeared (diffusion), and then heard two ways: as early
  // reflections (a dozen echoes within `earlySize`, natural or gated, optionally fed back into
  // themselves by `space`) and as a late tail (eight delays feeding each other, dying away over
  // `decay` seconds, the lows and highs each at their own rate). `depth` goes from all early to all
  // late, and the wet sound is cut at both ends before being mixed with the dry. Left and right stay
  // apart all the way through, crossing over only as far as the two `cross` settings say.
  // [name, how long its delays are, extra diffusion, how far apart its early echoes are, how dark,
  // how much its delays wander]
  const ROOMS = [['Large room', 1, 0, 1, 1, 1], ['Small room', 0.45, 0, 0.5, 1, 1], ['Medium room', 0.7, 0, 0.75, 1, 1], ['Bright room', 0.8, 0.05, 0.8, 1.7, 1], ['Large chamber', 1.25, 0.08, 0.9, 1, 1], ['Dense room', 0.6, 0.14, 0.35, 1, 1],
    ['Dark room', 0.7, 0.05, 0.7, 0.4, 1], ['Dark chamber', 1.2, 0.08, 1, 0.35, 1], ['Deep space', 2.2, 0.1, 1.5, 0.35, 2], ['Nebula', 1.8, 0.14, 1.3, 0.8, 4], ['Glass orbit', 1.4, 0, 1.1, 2, 3], ['Abyss', 2.6, 0.14, 1.6, 0.2, 2.5]];
  const REVERB_MODES = ROOMS.map((r) => r[0]);
  const REVERB_START = { blend: 30, preMs: 10, decay: 2, loCut: 0, hiCut: 6000, depth: 50, mode: 0,
    earlySize: 120, earlyShape: 0, earlyCross: 0.1, earlyRate: 0.5, earlyDepth: 0.3, earlySend: 0.5, diffusion: 0.8, space: 0,
    lateSize: 0.6, lateCross: 0.5, lateRate: 0.8, lateDepth: 0.3, bass: 1, bassFreq: 250, highMult: 0.6, highFreq: 4000, width: 1 };
  const preset = (name, set) => [name, { ...REVERB_START, ...set }];
  const REVERB_PRESETS = [
    preset('Wide open room', {}),
    preset('Tight booth', { mode: 1, decay: 0.4, preMs: 0, earlySize: 45, depth: 25, blend: 20, loCut: 120, hiCut: 9000 }),
    preset('Drum room', { mode: 2, decay: 0.8, preMs: 4, earlySize: 80, depth: 40, blend: 22, hiCut: 9000 }),
    preset('Fat snare', { mode: 5, decay: 1.4, preMs: 8, depth: 65, diffusion: 1, loCut: 160, blend: 28, bass: 1.2 }),
    preset('Gated snare', { mode: 5, earlySize: 320, earlyShape: 1, depth: 0, preMs: 0, diffusion: 1, blend: 40, hiCut: 10000 }),
    preset('Big gate', { mode: 4, earlySize: 700, earlyShape: 1, depth: 0, diffusion: 0.9, blend: 45 }),
    preset('Vocal chamber', { mode: 4, decay: 1.6, preMs: 28, loCut: 180, hiCut: 8000, blend: 25, depth: 60 }),
    preset('Bright vocal', { mode: 3, decay: 1.9, preMs: 40, loCut: 250, hiCut: 14000, highMult: 0.9, blend: 24, depth: 65 }),
    preset('Warm keys', { mode: 6, decay: 2.2, preMs: 18, hiCut: 5000, bass: 1.25, blend: 28 }),
    preset('Guitar space', { mode: 2, decay: 2.6, preMs: 60, loCut: 140, hiCut: 6500, blend: 26, depth: 70 }),
    preset('Concert hall', { mode: 0, decay: 3.4, preMs: 25, earlySize: 220, depth: 62, lateSize: 0.85, bass: 1.2, hiCut: 7500 }),
    preset('Long hall', { mode: 4, decay: 6, preMs: 35, earlySize: 280, depth: 70, lateSize: 0.9, bass: 1.3, hiCut: 6000 }),
    preset('Dark chamber', { mode: 7, decay: 3, preMs: 20, hiCut: 3500, highMult: 0.35, blend: 32 }),
    preset('Stone cathedral', { mode: 8, decay: 8, preMs: 45, earlySize: 420, depth: 70, hiCut: 4500, bass: 1.35, blend: 40 }),
    preset('Far away', { mode: 6, decay: 4.5, preMs: 90, depth: 90, hiCut: 3000, blend: 55 }),
    preset('Short air', { mode: 1, decay: 0.3, preMs: 0, earlySize: 30, depth: 30, blend: 35, hiCut: 14000 }),
    preset('Shimmering glass', { mode: 10, decay: 7, depth: 80, lateDepth: 0.7, lateRate: 1.6, hiCut: 16000, highMult: 1.1, loCut: 300, blend: 40 }),
    preset('Ambient wash', { mode: 9, decay: 12, space: 70, earlySize: 500, depth: 70, lateDepth: 0.6, blend: 50, loCut: 150 }),
    preset('Slow drift', { mode: 9, decay: 25, lateDepth: 0.8, lateRate: 0.35, depth: 85, earlySend: 0.8, blend: 55, loCut: 150 }),
    preset('Deep space', { mode: 8, decay: 40, preMs: 80, depth: 90, hiCut: 3800, blend: 55, bass: 1.2, loCut: 80 }),
    preset('The abyss', { mode: 11, decay: 60, preMs: 120, depth: 95, hiCut: 2500, bass: 1.5, highMult: 0.3, blend: 60 }),
    preset('Frozen', { mode: 9, decay: 100, depth: 100, earlySend: 1, bass: 1, highMult: 1, hiCut: 9000, blend: 60 }),
    preset('Slapback room', { mode: 0, preMs: 110, decay: 0.7, depth: 20, earlySize: 90, blend: 25 }),
    preset('Wide ambience', { mode: 3, decay: 1.1, space: 40, depth: 35, lateCross: 0.9, earlyCross: 0.6, blend: 30 }),
  ];
  // Settings saved for the reverb there was before (size, damping, mix out of 1) as this one's.
  function reverbUpgrade(set) {
    if (set.blend !== undefined || (set.size === undefined && set.mix === undefined)) return set;
    const { size = 0.6, damping = 0.5, preMs = 20, width = 1, mix = 0.25 } = set;
    const decay = Math.min(30, (-3 * 0.031) / Math.log10(0.7 + 0.28 * size));
    return { ...set, blend: Math.round(mix * 100), preMs, width, decay: Math.round(decay * 100) / 100, lateSize: size, highMult: Math.round((1 - 0.8 * damping) * 100) / 100, hiCut: Math.round(20000 * 0.1 ** damping) };
  }
  const LATE_MS = [29.7, 37.1, 41.1, 43.7, 53.9, 59.3, 67.7, 73.1];
  const TAPS = [0.043, 0.097, 0.171, 0.229, 0.307, 0.383, 0.461, 0.552, 0.663, 0.781, 0.887, 1];
  const SIGNS = [1, -1, 1, 1, -1, 1, -1, -1, 1, -1, 1, -1];
  const SMEAR_MS = [4.71, 3.57, 12.73, 9.31];

  // A block at a time, like delayStream. Everything that changes glides a sample at a time, so the
  // size of the blocks makes no difference to what comes out.
  function reverbStream(sr) {
    const line = (seconds) => new Float32Array(Math.ceil(seconds * sr) + 4);
    const ms = sr / 1000, NAMES = Object.keys(REVERB_START);
    const pre = [line(0.21), line(0.21)], early = [line(1.15), line(1.15)], back = [line(0.07), line(0.07)];
    const smear = [0, 1].map((c) => SMEAR_MS.map((t) => new Float32Array(Math.round((t + c * 0.37) * ms))));
    const smearAt = [[0, 0, 0, 0], [0, 0, 0, 0]];
    const late = LATE_MS.map((t) => line((t * 2.6 * 1.6 + 8) / 1000));
    const lateAt = new Int32Array(8), lows = new Float64Array(8), highs = new Float64Array(8), fedBack = [0, 0], out8 = new Float64Array(8), cut = new Float64Array(8);
    const seen = new Array(NAMES.length), aim = {}, now = {}, dry = [0, 0], wet = [0, 0], tap = [0, 0], fed = [0, 0];
    let w = 0, w2 = 0, w3 = 0, started = false, phaseA = 0, phaseB = 0;
    const glide = 1 - Math.exp(-1 / (sr * 0.03)), slow = 1 - Math.exp(-1 / (sr * 0.12));
    // `back` samples before what is at `at`, between two samples.
    const read = (buf, at, behind) => {
      let p = at - behind;
      if (p < 0) p += buf.length;
      const i = p | 0, f = p - i, j = i + 1 === buf.length ? 0 : i + 1;
      return buf[i] + (buf[j] - buf[i]) * f;
    };
    // What the knobs come to, worked out only when one of them has moved.
    function take(set) {
      const p = reverbUpgrade(set);
      let moved = !started;
      for (let i = 0; i < NAMES.length; i++) {
        const v = p[NAMES[i]] === undefined ? REVERB_START[NAMES[i]] : p[NAMES[i]];
        if (v !== seen[i]) { seen[i] = v; moved = true; }
      }
      if (!moved) return;
      const q = {};
      NAMES.forEach((name, i) => { q[name] = seen[i]; });
      const [, length, extra, apart, tone, wander] = ROOMS[Math.round(q.mode)] || ROOMS[0], depth = q.depth / 100;
      const decay = Math.max(0.1, q.decay);
      aim.mix = q.blend / 100;
      aim.pre = Math.max(1, q.preMs * ms);
      aim.smear = Math.min(0.78, 0.7 * q.diffusion + extra);
      // Depth is a crossfade: both full in the middle, one alone at each end.
      aim.early = Math.min(1, 2 * (1 - depth));
      aim.late = Math.min(1, 2 * depth);
      aim.spread = Math.max(1, Math.min(1.05 * sr, q.earlySize * ms * apart));
      aim.shape = q.earlyShape;
      aim.space = (q.space / 100) * 0.55;
      aim.cross = q.earlyCross / 2;
      aim.send = q.earlySend;
      aim.wobbleA = q.earlyDepth * ms;
      aim.lateCross = q.lateCross / 2;
      aim.wobbleB = q.lateDepth * ms * 0.9 * wander;
      aim.width = q.width;
      const split = (hzAt) => 1 - Math.exp((-2 * Math.PI * Math.min(hzAt, sr * 0.45)) / sr);
      aim.lowSplit = split(q.bassFreq);
      aim.highSplit = split(q.highFreq * tone);
      aim.low = q.loCut > 0 ? 1 - Math.exp((-2 * Math.PI * q.loCut) / sr) : 0;
      aim.high = split(q.hiCut * Math.min(1.5, tone));
      aim.rateA = q.earlyRate / sr;
      aim.rateB = q.lateRate / sr;
      for (let n = 0; n < 8; n++) {
        const len = LATE_MS[n] * ms * length * (0.4 + 1.2 * q.lateSize);
        aim[`len${n}`] = len;
        aim[`g${n}`] = 10 ** ((-3 * len) / (decay * sr));
        aim[`b${n}`] = 10 ** ((-3 * len) / (decay * q.bass * sr));
        aim[`h${n}`] = 10 ** ((-3 * len) / (decay * q.highMult * tone * sr));
      }
      if (!started) Object.assign(now, aim);
      started = true;
    }
    const KEYS = [];
    return {
      process(set, left, right, out) {
        take(set);
        if (!KEYS.length) KEYS.push(...Object.keys(aim));
        const n = left.length;
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < KEYS.length; k++) {
            const key = KEYS[k], to = aim[key], from = now[key];
            // (Lengths glide slowly, so that a change of size bends the pitch rather than clicking.)
            if (from !== to) now[key] = Math.abs(to - from) < 1e-7 ? to : from + (to - from) * (key === 'spread' || key === 'pre' || key.startsWith('len') ? slow : glide);
          }
          dry[0] = left[i];
          dry[1] = right[i];
          phaseA = (phaseA + now.rateA) % 1;
          phaseB = (phaseB + now.rateB) % 1;
          for (let c = 0; c < 2; c++) {
            pre[c][w] = dry[c];
            let x = read(pre[c], w, now.pre);
            for (let j = 0; j < 4; j++) {
              const buf = smear[c][j], at = smearAt[c][j], held = buf[at], y = held - now.smear * x;
              buf[at] = x + now.smear * y;
              smearAt[c][j] = at + 1 === buf.length ? 0 : at + 1;
              x = y;
            }
            early[c][w2] = x + fedBack[c] * now.space;
            fed[c] = x;
          }
          // Early reflections.
          for (let c = 0; c < 2; c++) {
            let sum = 0, size = 0;
            for (let j = 0; j < TAPS.length; j++) {
              const wobble = now.wobbleA ? now.wobbleA * Math.sin(2 * Math.PI * (phaseA + j / 12 + c * 0.25)) : 0;
              // Each echo quieter than the last, or (gated) all alike.
              const loud = (1 - 0.65 * TAPS[j]) * (1 - now.shape) + 0.7 * now.shape;
              const heard = read(early[c], w2, Math.max(1, now.spread * TAPS[j] * (1 + c * 0.031) + wobble));
              sum += heard * SIGNS[(j + c * 5) % 12] * loud;
              if (j >= 8) size += heard * SIGNS[(j + c * 3) % 12];
            }
            tap[c] = sum * 0.42;
            fedBack[c] = Math.tanh(size * 0.45); // (held in bounds, however much is fed back)
          }
          const eL = tap[0] * (1 - now.cross) + tap[1] * now.cross, eR = tap[1] * (1 - now.cross) + tap[0] * now.cross;
          // The tail.
          back[0][w3] = fed[0] + eL * now.send;
          back[1][w3] = fed[1] + eR * now.send;
          const aL = back[0][w3], aR = back[1][w3];
          const inL = aL * (1 - now.lateCross) + aR * now.lateCross, inR = aR * (1 - now.lateCross) + aL * now.lateCross;
          let total = 0, lateL = 0, lateR = 0;
          for (let k = 0; k < 8; k++) {
            const buf = late[k], wobble = now.wobbleB ? now.wobbleB * Math.sin(2 * Math.PI * (phaseB + k / 8)) : 0;
            const v = read(buf, lateAt[k], Math.max(2, now[`len${k}`] + wobble));
            // The decay in three bands: a shelf for the lows and one for the highs.
            const mid = now[`g${k}`];
            let y = v * mid;
            lows[k] += now.lowSplit * (y - lows[k]);
            y += (now[`b${k}`] / mid - 1) * lows[k];
            highs[k] += now.highSplit * (y - highs[k]);
            out8[k] = highs[k] + (y - highs[k]) * Math.min(1, now[`h${k}`] / mid);
            total += out8[k];
            const signed = (k >> 1) & 1 ? -v : v;
            if (k & 1) lateR += signed; else lateL += signed;
          }
          for (let k = 0; k < 8; k++) {
            late[k][lateAt[k]] = out8[k] - total * 0.25 + (k & 1 ? inR : inL) * 0.5 + 1e-20;
            lateAt[k] = lateAt[k] + 1 === late[k].length ? 0 : lateAt[k] + 1;
          }
          wet[0] = eL * now.early + lateL * 0.55 * now.late;
          wet[1] = eR * now.early + lateR * 0.55 * now.late;
          for (let c = 0; c < 2; c++) {
            let v = wet[c];
            for (let j = 0; j < 2; j++) {
              const s = c * 4 + j;
              cut[s] += now.low * (v - cut[s]);
              v -= cut[s];
              cut[s + 2] += now.high * (v - cut[s + 2]);
              v = cut[s + 2];
            }
            wet[c] = v;
          }
          const mid = (wet[0] + wet[1]) / 2, side = ((wet[0] - wet[1]) / 2) * now.width;
          out[0][i] = dry[0] * (1 - now.mix) + (mid + side) * now.mix;
          out[1][i] = dry[1] * (1 - now.mix) + (mid - side) * now.mix;
          w = w + 1 === pre[0].length ? 0 : w + 1;
          w2 = w2 + 1 === early[0].length ? 0 : w2 + 1;
          w3 = w3 + 1 === back[0].length ? 0 : w3 + 1;
        }
        return out;
      },
    };
  }
  function reverbFx(track, sr, p = {}) {
    const left = track[0], right = track[Math.min(1, track.length - 1)];
    const out = reverbStream(sr).process(p, left, right);
    return track.length > 1 || (p.width ?? 1) > 0 ? out : [out[0]];
  }

  // A clipper: anything above the threshold (dB below full scale) is flattened to it. `softness`
  // (0 to 1) rounds the corner, starting that far below the threshold. `makeup` brings the
  // threshold back up to full scale afterwards.
  function clipOne(x, ceiling, softness) {
    const a = Math.abs(x), knee = ceiling * (1 - softness);
    if (a <= knee) return x;
    const y = softness > 0 ? knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee)) : ceiling;
    return x < 0 ? -y : y;
  }
  function clipper(track, { thresholdDb = 0, softness = 0, makeup = 0, outDb = 0 } = {}) {
    const ceiling = 10 ** (thresholdDb / 20), gain = (makeup ? 1 / ceiling : 1) * 10 ** (outDb / 20);
    return track.map((ch) => Float32Array.from(ch, (v) => clipOne(v, ceiling, softness) * gain));
  }

  // A flanger, after the one in Ableton: the sound mixed with a copy of itself delayed by a very
  // short, swept time, so a comb of notches moves through the spectrum.
  //   hiPassHz   what the delayed copy loses below (the lows of a flange are mostly mud)
  //   mix        dry to wet
  //   delayMs    the middle of the sweep;   feedback (0 to 0.95) how much goes round again, and
  //   negative   (0 or 1) turns that upside down: bright and ringing, or hollow and metallic
  //   lfoAmount  how far the LFO swings the delay (1: from none up to double), lfoShape (sine,
  //              triangle, saw up, saw down, square, random), rateHz, and phase (degrees) how far
  //              the right side's LFO is behind the left's
  //   envAmount  how far the loudness of the sound pushes the delay longer (negative: shorter),
  //              followed with envAttackMs and envReleaseMs
  // Made to be fed a block at a time, and to glide when a setting moves.
  const FLANGE_SHAPES = ['Sine', 'Triangle', 'Saw up', 'Saw down', 'Square', 'Random'];
  function flangerStream(sr) {
    const size = Math.ceil(0.045 * sr) + 4, buf = [new Float32Array(size), new Float32Array(size)];
    const high = new Float64Array(4), hold = new Float64Array(2), last = new Float64Array(2); // per side: in and out of the low cut; the random LFO
    const kept = new Float64Array(2); // how far through the LFO's cycle, and how loud the sound has been
    const was = new Float64Array(6); // delayMs, lfoAmount, feedback, mix, phase and envAmount at the end of the last block
    let w = 0, started = false, seed = 11;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    const wave = (shape, p, c) => {
      if (shape === 1) return 4 * Math.abs(p - 0.5) - 1;
      if (shape === 2) return 2 * p - 1;
      if (shape === 3) return 1 - 2 * p;
      if (shape === 4) return p < 0.5 ? 1 : -1;
      if (shape === 5) { if (p < last[c]) hold[c] = random(); last[c] = p; return hold[c]; } // a new value each cycle
      return Math.sin(2 * Math.PI * p);
    };
    return {
      process(p, left, right, out) {
        const { rateHz = 0.25, shape = 0, hiPassHz = 100, negative = 0, envAttackMs = 6, envReleaseMs = 200 } = p;
        const { delayMs = 2.5, lfoAmount = 1, feedback = 0.6, mix = 0.5, envAmount = 0 } = p;
        const gapTo = p.phase ?? 180;
        const centre0 = started ? was[0] : delayMs, swing0 = started ? was[1] : lfoAmount, fb0 = started ? was[2] : feedback;
        const mix0 = started ? was[3] : mix, gap0 = started ? was[4] : gapTo, level0 = started ? was[5] : envAmount;
        const n = left.length, sign = negative ? -1 : 1, which = Math.round(shape);
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        const attack = 1 - Math.exp(-1 / (sr * Math.max(0.0005, envAttackMs / 1000))), release = 1 - Math.exp(-1 / (sr * Math.max(0.0005, envReleaseMs / 1000)));
        const hp = Math.exp((-2 * Math.PI * Math.min(hiPassHz, sr * 0.4)) / sr);
        let phase = kept[0], env = kept[1];
        for (let i = 0; i < n; i++, w = w + 1 === size ? 0 : w + 1) {
          const t = (i + 1) / n;
          const centre = (centre0 + (delayMs - centre0) * t) * sr / 1000, swing = (swing0 + (lfoAmount - swing0) * t) * 0.9;
          const fb = (fb0 + (feedback - fb0) * t) * sign;
          const mx = mix0 + (mix - mix0) * t, gap = (gap0 + (gapTo - gap0) * t) / 360, byLevel = level0 + (envAmount - level0) * t;
          const level = (Math.abs(left[i]) + Math.abs(right[i])) / 2;
          env += (level - env) * (level > env ? attack : release);
          phase = (phase + rateHz / sr) % 1;
          for (let c = 0; c < 2; c++) {
            const lfo = wave(which, (phase + (c ? gap : 0)) % 1, c);
            const d = Math.min(size - 3, Math.max(1, centre * (1 + swing * lfo + byLevel * Math.min(1, env * 2))));
            let at = w - d;
            if (at < 0) at += size;
            const i0 = Math.floor(at), i1 = i0 + 1 === size ? 0 : i0 + 1, fr = at - i0;
            const heard = buf[c][i0] * (1 - fr) + buf[c][i1] * fr;
            // The copy that goes into the delay has its lows taken off.
            const x = c ? right[i] : left[i], y = hp * (high[2 * c + 1] + x - high[2 * c]);
            high[2 * c] = x;
            high[2 * c + 1] = y;
            buf[c][w] = y + fb * heard;
            out[c][i] = x * (1 - mx) + heard * mx;
          }
        }
        kept[0] = phase; kept[1] = env;
        was[0] = delayMs; was[1] = lfoAmount; was[2] = feedback; was[3] = mix; was[4] = gapTo; was[5] = envAmount;
        started = true;
        return out;
      },
    };
  }
  function flanger(track, sr, p = {}) {
    const left = track[0], right = track[Math.min(1, track.length - 1)];
    const out = flangerStream(sr).process(p, left, right);
    return track.length > 1 || (p.phase ?? 180) % 360 > 0 ? out : [out[0]];
  }

  // ----------------------------------------------------------------- instrument modelling
  // Resonators (strings and pipes), the ringing bodies of instruments, and the vowels of a mouth.
  // The first two are tuned: to a note (with a chord on it), or to the notes a MIDI track is
  // playing, which arrive as `held`.
  const CHORDS = [['Single note', [0]], ['Octaves', [0, 12, -12]], ['Fifths', [0, 7, 12]], ['Major', [0, 4, 7, 12]], ['Minor', [0, 3, 7, 12]], ['Sus 4', [0, 5, 7, 12]], ['Major 7th', [0, 4, 7, 11]], ['Minor 7th', [0, 3, 7, 10]]];
  const RESONATOR_KINDS = ['String', 'Closed pipe (odd harmonics)'];
  // For each body: how far each way of ringing lies above the note.
  const BODIES = [
    ['Drum skin', [1, 1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.5, 3.6, 4.06]],
    ['Marimba bar', [1, 3.93, 9.2, 16.2]],
    ['Glockenspiel bar', [1, 2.756, 5.404, 8.933, 13.34]],
    ['Metal plate', [1, 1.73, 2.33, 3.91, 4.11, 6.3, 6.71, 8.8, 10.2, 12.4]],
    ['Bell', [0.5, 1, 1.19, 1.5, 2, 2.51, 2.66, 3.01, 4.17]],
    ['Wine glass', [1, 2.32, 4.25, 6.63, 9.38]],
    ['Wood block', [1, 2.57, 4.8, 7.1]],
    ['Guitar body', [1, 1.96, 2.33, 2.9, 3.93, 4.62, 5.51, 7.2]],
  ];
  const VOICES = 8;
  const hzOfNote = (note) => 440 * 2 ** ((note - 69) / 12);
  // What is to ring now: [{ id, note }]. A followed note keeps its own voice; a tuned one keeps its
  // place in the chord, so turning the knob bends it rather than starting another.
  function tunedNotes(p) {
    const chord = (CHORDS[Math.round(p.chord || 0)] || CHORDS[0])[1], out = [], seen = new Set();
    const add = (id, note) => { if (out.length < VOICES && !seen.has(id)) { seen.add(id); out.push({ id, note: Math.max(12, Math.min(120, note)) }); } };
    if (p.held) { for (let i = p.held.length - 1; i >= 0; i--) for (const up of chord) add(p.held[i] + up, p.held[i] + up); }
    else chord.forEach((up, i) => add(`at ${i}`, (p.note ?? 48) + up));
    return out;
  }
  // Gives each note a voice: its own if it has one, else the one let go longest ago.
  function voicing(voices, fresh) {
    let clock = 0;
    return (want, samples, ringSeconds, sr) => {
      clock += samples;
      const wanted = new Set(want.map((w) => w.id));
      for (const v of voices) {
        if (v.on && !wanted.has(v.id)) { v.on = false; v.since = clock; }
        else if (!v.on && v.id !== null && clock - v.since > (ringSeconds * 1.5 + 0.1) * sr) v.id = null; // rung out
      }
      for (const w of want) {
        let v = voices.find((x) => x.id === w.id);
        if (!v) {
          v = voices.find((x) => x.id === null) || voices.filter((x) => !x.on).sort((a, b) => a.since - b.since)[0];
          if (!v) continue;
          fresh(v);
          v.id = w.id;
        }
        v.on = true;
        v.note = w.note;
      }
    };
  }
  // (Kept inside full scale, however long the ringing builds up.)
  const softened = (x) => (x > 0.8 ? 0.8 + 0.2 * Math.tanh((x - 0.8) / 0.2) : x < -0.8 ? -0.8 + 0.2 * Math.tanh((x + 0.8) / 0.2) : x);

  // Strings and pipes: a delay as long as one cycle, fed back and dulled a little on every pass.
  function resonatorStream(sr) {
    const size = Math.ceil(sr / 6) + 8;
    const voices = Array.from({ length: VOICES }, () => ({ id: null, note: 0, on: false, since: 0, buf: null, low: new Float64Array(2), delay: new Float64Array(2), feed: new Float64Array(2), w: 0 }));
    const assign = voicing(voices, (v) => { if (!v.buf) v.buf = [new Float32Array(size), new Float32Array(size)]; else { v.buf[0].fill(0); v.buf[1].fill(0); } v.low.fill(0); v.delay.fill(0); v.feed.fill(0); });
    let was = null;
    return {
      process(p, left, right, out) {
        const { decay = 1.5, bright = 0.6, spread = 6, mix = 0.6, kind = 0 } = p;
        const n = left.length;
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        assign(tunedNotes(p), n, decay, sr);
        const closed = Math.round(kind) === 1, damp = 0.02 + (1 - bright) * 0.9, lag = damp / (1 - damp);
        const wet = [new Float64Array(n), new Float64Array(n)];
        for (const v of voices) {
          if (v.id === null) continue;
          for (let c = 0; c < 2; c++) {
            const hz = hzOfNote(v.note + (c ? spread : -spread) / 200);
            const cycle = sr / hz / (closed ? 2 : 1), to = Math.max(1, Math.min(size - 3, cycle - lag));
            const from = v.delay[c] || to;
            const g = 10 ** ((-3 * cycle) / (Math.max(0.02, decay) * sr)), back = closed ? -g : g;
            const feed = v.on ? Math.sqrt(1 - g * g) : 0;
            const buf = v.buf[c], x = c ? right : left, sum = wet[c];
            let low = v.low[c], w = v.w;
            for (let i = 0; i < n; i++, w = w + 1 === size ? 0 : w + 1) {
              const t = (i + 1) / n;
              let at = w - (from + (to - from) * t);
              if (at < 0) at += size;
              const i0 = at | 0, i1 = i0 + 1 === size ? 0 : i0 + 1, fr = at - i0;
              low += (1 - damp) * (buf[i0] * (1 - fr) + buf[i1] * fr - low);
              const y = x[i] * (v.feed[c] + (feed - v.feed[c]) * (i < 63 ? (i + 1) / 64 : 1)) + back * low;
              buf[w] = y < 1e-20 && y > -1e-20 ? 0 : y;
              sum[i] += y;
            }
            v.low[c] = low < 1e-20 && low > -1e-20 ? 0 : low;
            v.delay[c] = to;
            v.feed[c] = feed;
          }
          v.w = (v.w + n) % size;
        }
        const mix0 = was === null ? mix : was;
        for (let c = 0; c < 2; c++) {
          const x = c ? right : left, y = out[c];
          for (let i = 0; i < n; i++) { const m = mix0 + (mix - mix0) * ((i + 1) / n); y[i] = x[i] * (1 - m) + softened(wet[c][i] * 1.8) * m; }
        }
        was = mix;
        return out;
      },
    };
  }

  // The body of an instrument: a set of narrow resonances, one for each way it can ring. Where it
  // is struck decides how much each is heard; the higher ones die sooner the duller it is.
  function bodyModes(p, note, side = 0) {
    const { decay = 1.2, bright = 0.6, position = 0.2, spread = 6 } = p;
    const ratios = (BODIES[Math.round(p.kind || 0)] || BODIES[0])[1], base = hzOfNote(note + (side ? spread : -spread) / 200);
    return ratios.map((ratio, i) => ({
      hz: base * ratio,
      level: (0.15 + Math.abs(Math.sin(Math.PI * (i + 1) * position))) / (i + 1) ** (1.1 - bright),
      seconds: Math.max(0.01, decay) / (1 + i * (1 - bright) * 1.2),
    }));
  }
  function bodyStream(sr) {
    const voices = Array.from({ length: VOICES }, () => ({ id: null, note: 0, on: false, since: 0, state: [new Float64Array(20), new Float64Array(20)], feed: 0 }));
    const assign = voicing(voices, (v) => { v.state[0].fill(0); v.state[1].fill(0); v.feed = 0; });
    let was = null;
    return {
      process(p, left, right, out) {
        const { decay = 1.2, mix = 0.6 } = p;
        const n = left.length;
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        assign(tunedNotes(p), n, decay, sr);
        const wet = [new Float64Array(n), new Float64Array(n)];
        for (const v of voices) {
          if (v.id === null) continue;
          const feed = v.on ? 1 : 0;
          for (let c = 0; c < 2; c++) {
            const x = c ? right : left, sum = wet[c], state = v.state[c];
            bodyModes(p, v.note, c).forEach((m, k) => {
              if (m.hz > sr * 0.45 || k >= 10) return;
              const r = Math.exp(-6.91 / (sr * m.seconds)), turn = (2 * Math.PI * m.hz) / sr;
              const a1 = 2 * r * Math.cos(turn), a2 = -r * r, g = Math.sin(turn) * Math.sqrt(1 - r * r) * m.level;
              let y1 = state[2 * k], y2 = state[2 * k + 1];
              for (let i = 0; i < n; i++) {
                const y = g * x[i] * (v.feed + (feed - v.feed) * (i < 63 ? (i + 1) / 64 : 1)) + a1 * y1 + a2 * y2;
                y2 = y1;
                y1 = y;
                sum[i] += y;
              }
              state[2 * k] = y1 < 1e-20 && y1 > -1e-20 ? 0 : y1;
              state[2 * k + 1] = y2 < 1e-20 && y2 > -1e-20 ? 0 : y2;
            });
          }
          v.feed = feed;
        }
        const mix0 = was === null ? mix : was;
        for (let c = 0; c < 2; c++) {
          const x = c ? right : left, y = out[c];
          for (let i = 0; i < n; i++) { const m = mix0 + (mix - mix0) * ((i + 1) / n); y[i] = x[i] * (1 - m) + softened(wet[c][i] * 0.8) * m; }
        }
        was = mix;
        return out;
      },
    };
  }

  // A mouth: the three resonances that make a vowel, morphing from A through E, I, O to U. `shift`
  // moves them all (a bigger or smaller head), `sharp` narrows them.
  const VOWELS = [[800, 1150, 2900], [400, 1700, 2600], [280, 2250, 2900], [450, 800, 2830], [325, 700, 2530]];
  function vowelFormants({ vowel = 0, shift = 0 }) {
    const at = Math.max(0, Math.min(4, vowel)), i = Math.min(3, Math.floor(at)), t = at - i;
    return VOWELS[i].map((hz, k) => hz * (VOWELS[i + 1][k] / hz) ** t * 2 ** (shift / 12));
  }
  function formantStream(sr) {
    const state = [new Float64Array(6), new Float64Array(6)];
    let was = null;
    return {
      process(p, left, right, out) {
        const { sharp = 0.5, mix = 1 } = p;
        const n = left.length, Q = 4 + sharp * 16;
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        const to = vowelFormants(p).map((hz) => Math.tan((Math.PI * Math.min(hz, sr * 0.45)) / sr));
        const from = was || { g: to, mix };
        const k = 1 / Q;
        for (let c = 0; c < 2; c++) {
          const x = c ? right : left, y = out[c], s = state[c];
          for (let i = 0; i < n; i++) {
            const t = (i + 1) / n;
            let wet = 0;
            for (let f = 0; f < 3; f++) {
              const g = from.g[f] + (to[f] - from.g[f]) * t;
              const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, v3 = x[i] - s[2 * f + 1];
              const v1 = a1 * s[2 * f] + a2 * v3, v2 = s[2 * f + 1] + a2 * s[2 * f] + g * a2 * v3;
              s[2 * f] = 2 * v1 - s[2 * f];
              s[2 * f + 1] = 2 * v2 - s[2 * f + 1];
              wet += v1 * k * [1, 0.6, 0.35][f];
            }
            const m = from.mix + (mix - from.mix) * t;
            y[i] = x[i] * (1 - m) + softened(wet * Math.sqrt(Q) * 2) * m;
          }
        }
        was = { g: to, mix };
        return out;
      },
    };
  }
  const throughStream = (make) => (track, sr, p = {}) => {
    const left = track[0], right = track[Math.min(1, track.length - 1)];
    const stream = make(sr), out = [new Float32Array(left.length), new Float32Array(left.length)];
    for (let i = 0; i < left.length; i += 256) {
      const done = stream.process(p, left.subarray(i, i + 256), right.subarray(i, i + 256));
      out[0].set(done[0], i);
      out[1].set(done[1], i);
    }
    return out;
  };

  // A transient designer, working on the hits already found in the recording (`onsets`, sample
  // positions). Around each hit, for `hitMs`:
  //   attackDb / sustainDb  turn the hit itself and what rings after it up or down
  //   driveDb               saturates the hit only, leaving the tails alone
  //   pitchAmount (0..1)    mixes in a copy of the hit played back faster or slower as `pitchEnv` says
  //   layer                 new sound on every hit: 1 a sine whose pitch follows `pitchEnv` around
  //                         `layerHz` (a thump), 2 a burst of filtered noise (a click), 3 both
  // `pitchEnv` is [[position in the hit 0..1, semitones]], drawn by the user. `mix` is dry to wet.
  const envPoints = (points, at) => {
    if (!points || !points.length) return 0;
    if (at <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      if (at <= points[i][0]) { const [a, va] = points[i - 1], [b, vb] = points[i]; return b === a ? vb : va + ((vb - va) * (at - a)) / (b - a); }
    }
    return points[points.length - 1][1];
  };
  // The settings of an effect that modulators move (`p.driven`), as functions of the sample of the song.
  // Worked out every 32 samples of the song, wherever a stretch begins, so the player and the export agree.
  function driverOf(p, sr) {
    const links = {};
    for (const l of p.driven || []) links[l.key] = l;
    return (key, fallback) => {
      const link = links[key];
      if (!link) return null;
      const base = p[key] ?? fallback;
      let last = -1, value = base;
      return (at) => {
        const k = at >> 5;
        if (k !== last) { last = k; value = linkValue(link, base, 32 * k + 16, sr); }
        return value;
      };
    };
  }
  // The transient designer's settings that may be moved, each as a function of the sample.
  function transientDrive(p, sr, { mix, attackDb, sustainDb, driveDb, pitchAmount, layerHz, noiseHz }) {
    const moved = driverOf(p, sr), gain = (db) => 10 ** (db / 20), keepOf = (hz) => Math.min(1, (2 * Math.PI * hz) / sr);
    const fixed = (v) => () => v;
    const through = (key, fallback, as) => { const f = moved(key, fallback); if (!f) return fixed(as(fallback)); let raw = null, out = 0; return (at) => { const v = f(at); if (v !== raw) { raw = v; out = as(v); } return out; }; };
    const same = (v) => v, level = moved('layerDb', -12);
    return {
      mixAt: through('mix', mix, same), attAt: through('attackDb', attackDb, gain), susAt: through('sustainDb', sustainDb, gain),
      driveAt: through('driveDb', driveDb, gain), pitchAt: through('pitchAmount', pitchAmount, same),
      hzAt: through('layerHz', layerHz, same), keepAt: through('noiseHz', noiseHz, keepOf),
      levelAt: level && ((at) => gain(level(at))), // null: the added sound's level is fixed
      sustained: !!moved('sustainDb', 0) || sustainDb !== 0, pitched: !!moved('pitchAmount', 0) || pitchAmount > 0,
    };
  }

  function transientDesign(track, sr, p = {}, onsets = []) {
    const { mix = 1, hitMs = 80, attackDb = 0, sustainDb = 0, driveDb = 0, pitchAmount = 0, layer = 0, layerDb = -12, layerHz = 55, layerMs = 180, noiseHz = 6000, noiseMs = 25 } = p;
    const pitchEnv = (p.pitchEnv && p.pitchEnv.length ? p.pitchEnv : [[0, 24], [0.2, 0], [1, 0]]).slice().sort((a, b) => a[0] - b[0]);
    const hits = [...onsets].filter((o) => o >= 0).sort((a, b) => a - b), len = Math.max(8, Math.round((hitMs / 1000) * sr));
    const level = 10 ** (layerDb / 20);
    const { mixAt, attAt, susAt, driveAt, pitchAt, hzAt, keepAt, levelAt, sustained, pitched } = transientDrive(p, sr, { mix, attackDb, sustainDb, driveDb, pitchAmount, layerHz, noiseHz });
    const shape = (i) => 0.5 + 0.5 * Math.cos((Math.PI * i) / len); // 1 at the hit, 0 after hitMs
    const layerOut = Array.from({ length: track.length }, () => null);
    return track.map((ch, c) => {
      const n = ch.length, out = Float32Array.from(ch), extra = new Float32Array(n);
      hits.forEach((o, k) => {
        if (o >= n) return;
        const next = hits[k + 1] === undefined ? n : Math.min(n, hits[k + 1]), end = Math.min(next, o + len);
        let peak = 0;
        for (let i = o; i < end; i++) peak = Math.max(peak, Math.abs(ch[i]));
        // The hit itself: louder or softer, and saturated.
        for (let i = o; i < end; i++) {
          const w = shape(i - o), x = ch[i], g = 1 + (attAt(i) - 1) * w, drive = driveAt(i);
          let y = x * g;
          if (drive > 1) y = y * (1 - w) + (Math.tanh(y * drive) / Math.sqrt(drive)) * w;
          out[i] = y;
        }
        // What rings after it, between this hit's length and the next hit, with a short ramp either side.
        if (sustained) {
          const ramp = Math.round(0.01 * sr);
          for (let i = Math.min(end, next); i < next; i++) {
            const g = 1 + (susAt(i) - 1) * Math.min(1, (i - end) / ramp, (next - i) / ramp);
            out[i] = ch[i] * Math.max(0, g);
          }
        }
        // A copy of the hit played at the pitch the envelope gives (so faster or slower), faded in and out of the hit.
        if (pitched) {
          let pos = 0;
          for (let i = 0; i < len && o + i < n; i++) {
            const r = 2 ** (envPoints(pitchEnv, i / len) / 12), at = o + pos, a = Math.floor(at), f = at - a;
            if (a + 1 >= n) break;
            const v = ch[a] * (1 - f) + ch[a + 1] * f, w = shape(i) * Math.min(1, (i + 1) / (0.002 * sr));
            out[o + i] += (v - ch[o + i]) * pitchAt(o + i) * w;
            pos += r;
          }
        }
        // New sound on the hit, as loud as the hit was.
        if (layer > 0 && peak > 1e-4) {
          const strength = Math.min(1, peak) * (levelAt ? 1 : level);
          if (layer === 1 || layer === 3) {
            let phase = 0;
            const total = Math.min(n - o, Math.round((layerMs / 1000) * sr * 4));
            for (let i = 0; i < total; i++) {
              const t = i / sr, bend = envPoints(pitchEnv, Math.min(1, (i / sr) / Math.max(0.001, hitMs / 1000)));
              phase += (2 * Math.PI * hzAt(o + i) * 2 ** (bend / 12)) / sr;
              extra[o + i] += strength * (levelAt ? levelAt(o + i) : 1) * Math.sin(phase) * Math.exp(-t / (layerMs / 1000)) * Math.min(1, i / (0.001 * sr));
            }
          }
          if (layer === 2 || layer === 3) {
            const noise = ((s) => () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1)(o % 2147483646 || 1);
            let low = 0, slow = 0;
            const total = Math.min(n - o, Math.round((noiseMs / 1000) * sr * 5));
            for (let i = 0; i < total; i++) {
              const v = noise();
              low += keepAt(o + i) * (v - low);
              slow += 0.05 * (low - slow); // the lows of the burst are taken off, leaving a click
              extra[o + i] += strength * (levelAt ? levelAt(o + i) : 1) * (low - slow) * 1.5 * Math.exp(-(i / sr) / (noiseMs / 1000));
            }
          }
        }
      });
      void layerOut;
      for (let i = 0; i < n; i++) out[i] += extra[i];
      for (let i = 0; i < n; i++) { const mix = mixAt(i); out[i] = ch[i] * (1 - mix) + out[i] * mix; }
      return out;
    });
  }

  // The same, a stretch at a time, for the player. The hit markers are known beforehand, so it only
  // has to read ahead to the end of a hit (further for a pitched-up copy). `past` and `ahead` are
  // how far either side of a sample it looks.
  function transientRun(sr, p = {}) {
    const { mix = 1, hitMs = 80, attackDb = 0, sustainDb = 0, driveDb = 0, pitchAmount = 0, layer = 0, layerDb = -12, layerHz = 55, layerMs = 180, noiseHz = 6000, noiseMs = 25 } = p;
    const pitchEnv = (p.pitchEnv && p.pitchEnv.length ? p.pitchEnv : [[0, 24], [0.2, 0], [1, 0]]).slice().sort((a, b) => a[0] - b[0]);
    const len = Math.max(8, Math.round((hitMs / 1000) * sr)), ramp = Math.round(0.01 * sr);
    const level = 10 ** (layerDb / 20);
    const { mixAt, attAt, susAt, driveAt, pitchAt, hzAt, keepAt, levelAt, sustained, pitched } = transientDrive(p, sr, { mix, attackDb, sustainDb, driveDb, pitchAmount, layerHz, noiseHz });
    const shape = (i) => 0.5 + 0.5 * Math.cos((Math.PI * i) / len);
    const places = new Float64Array(len); // where in the hit the pitched copy reads, sample by sample
    let ahead = len;
    if (pitched) {
      for (let i = 0, pos = 0; i < len; i++) {
        places[i] = pos;
        ahead = Math.max(ahead, Math.ceil(pos - i) + 2);
        pos += 2 ** (envPoints(pitchEnv, i / len) / 12);
      }
    }
    const thumps = layer === 1 || layer === 3, clicks = layer === 2 || layer === 3;
    const thumpLength = thumps ? Math.round((layerMs / 1000) * sr * 4) : 0, clickLength = clicks ? Math.round((noiseMs / 1000) * sr * 5) : 0;
    // New sound on a hit, made in order: each keeps its place from one stretch to the next.
    const voice = (o, peak, length) => {
      const strength = Math.min(1, peak) * (levelAt ? 1 : level);
      let phase = 0, seed = o % 2147483646 || 1, low = 0, slow = 0;
      const thumpEnd = Math.min(length - o, thumpLength), clickEnd = Math.min(length - o, clickLength);
      let i = 0;
      return {
        end: o + Math.max(thumpEnd, clickEnd),
        // Adds what falls before `to` to `extra`, which starts at `from`.
        add(extra, from, to) {
          for (; o + i < to; i++) {
            const at = o + i - from;
            if (i < thumpEnd) {
              const bend = envPoints(pitchEnv, Math.min(1, (i / sr) / Math.max(0.001, hitMs / 1000)));
              phase += (2 * Math.PI * hzAt(o + i) * 2 ** (bend / 12)) / sr;
              const v = strength * (levelAt ? levelAt(o + i) : 1) * Math.sin(phase) * Math.exp(-(i / sr) / (layerMs / 1000)) * Math.min(1, i / (0.001 * sr));
              if (at >= 0) extra[at] += v;
            }
            if (i < clickEnd) {
              const v = ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
              low += keepAt(o + i) * (v - low);
              slow += 0.05 * (low - slow);
              const click = strength * (levelAt ? levelAt(o + i) : 1) * (low - slow) * 1.5 * Math.exp(-(i / sr) / (noiseMs / 1000));
              if (at >= 0) extra[at] += click;
            }
            if (i >= thumpEnd && i >= clickEnd) break;
          }
        },
      };
    };
    return {
      past: len,
      ahead,
      // Samples `from` to `from + count` of the song. `x` holds the input, with x[c][at] the sample
      // at `from`; `hits` are the markers, in order; `state` is kept from one stretch to the next.
      block(x, at, from, count, hits, length, state) {
        const to = from + count, voices = state.voices || (state.voices = new Map());
        const out = [new Float32Array(count), new Float32Array(count)], extra = [new Float32Array(count), new Float32Array(count)];
        const sample = (c, i) => x[c][at + i - from] || 0;
        for (let c = 0; c < 2; c++) for (let i = 0; i < count; i++) out[c][i] = sample(c, from + i);
        for (let k = 0; k < hits.length; k++) {
          const o = hits[k];
          if (o < 0) continue;
          if (o >= to || o >= length) break;
          const next = hits[k + 1] === undefined ? length : Math.min(length, hits[k + 1]), end = Math.min(next, o + len);
          if (layer > 0 && !voices.has(o) && at + o - from >= 0) {
            voices.set(o, [0, 1].map((c) => {
              let peak = 0;
              for (let i = o; i < end; i++) peak = Math.max(peak, Math.abs(sample(c, i)));
              return peak > 1e-4 ? voice(o, peak, length) : null;
            }));
          }
          for (let c = 0; c < 2; c++) {
            const y = out[c];
            for (let i = Math.max(o, from), stop = Math.min(end, to); i < stop; i++) {
              const w = shape(i - o), v = sample(c, i), g = 1 + (attAt(i) - 1) * w, drive = driveAt(i);
              let s = v * g;
              if (drive > 1) s = s * (1 - w) + (Math.tanh(s * drive) / Math.sqrt(drive)) * w;
              y[i - from] = s;
            }
            if (sustained) {
              for (let i = Math.max(end, from), stop = Math.min(next, to); i < stop; i++) {
                const g = 1 + (susAt(i) - 1) * Math.min(1, (i - end) / ramp, (next - i) / ramp);
                y[i - from] = sample(c, i) * Math.max(0, g);
              }
            }
            if (pitched) {
              for (let i = Math.max(0, from - o), stop = Math.min(len, length - o, to - o); i < stop; i++) {
                const place = o + places[i], a = Math.floor(place), f = place - a;
                if (a + 1 >= length) break;
                const v = sample(c, a) * (1 - f) + sample(c, a + 1) * f, w = shape(i) * Math.min(1, (i + 1) / (0.002 * sr));
                y[o + i - from] += (v - sample(c, o + i)) * pitchAt(o + i) * w;
              }
            }
          }
        }
        for (const [o, both] of voices) {
          both.forEach((made, c) => made && made.add(extra[c], from, to));
          if (both.every((made) => !made || made.end <= to)) if (o + len < from) voices.delete(o);
        }
        for (let c = 0; c < 2; c++) {
          for (let i = 0; i < count; i++) out[c][i] += extra[c][i];
          for (let i = 0; i < count; i++) { const mix = mixAt(from + i); out[c][i] = sample(c, from + i) * (1 - mix) + out[c][i] * mix; }
        }
        return out;
      },
    };
  }

  // A sub leveler: the part of the sound below `freqHz` has its volume ridden towards a steady
  // `targetDb` (measured over `speedMs`), so a bass that swells and fades keeps the same weight.
  // `amount` is how much of the correction is applied, `boostDb` the most it may lift, and quiet
  // passages below about -60 dB are not lifted. The sound is split at `freqHz` with a Linkwitz-Riley
  // crossover (the two parts add back to the same level, only the phase turns, as in any crossover),
  // and only the low part is turned up or down. Made to be fed a block at a time, and to glide when
  // a setting moves.
  function subLevelStream(sr) {
    const lowBank = [[], []], highBank = [[], []];
    let madeAt = null, lows = [], highs = [];
    const kept = new Float64Array([1e-9, 1]); // the lows' energy lately, and their gain
    let room = 0, parts = null; // each side's lows and highs
    const make = (n) => { room = n; parts = [0, 1, 2, 3].map(() => new Float64Array(n)); };
    return {
      process(p, left, right, out) {
        const { freqHz = 120, targetDb = -14, amount = 1, speedMs = 100, boostDb = 12 } = p;
        if (freqHz !== madeAt) {
          madeAt = freqHz;
          const pair = (type) => { const one = eqSections({ type, freq: freqHz, slope: 12, q: 0.71 }, sr); return [...one, ...one]; }; // two Butterworths make a Linkwitz-Riley
          lows = pair('highcut');
          highs = pair('lowcut');
        }
        const n = left.length;
        if (!out) out = [new Float32Array(n), new Float32Array(n)];
        const average = 1 - Math.exp(-1 / (sr * Math.max(0.01, speedMs / 1000))), glide = 1 - Math.exp(-1 / (sr * 0.01));
        let energy = kept[0], gain = kept[1];
        if (n > room) make(n);
        for (let c = 0; c < 2; c++) {
          const input = c ? right : left, low = parts[c], high = parts[2 + c];
          for (let i = 0; i < n; i++) low[i] = high[i] = input[i];
          filterBlock(lows, lowBank[c], low, n);
          filterBlock(highs, highBank[c], high, n);
        }
        for (let i = 0; i < n; i++) {
          const low0 = parts[0][i], low1 = parts[1][i], high0 = parts[2][i], high1 = parts[3][i];
          energy += ((low0 * low0 + low1 * low1) / 2 - energy) * average;
          const level = 10 * Math.log10(energy + 1e-12);
          // How far from the target, limited; nothing is lifted out of near silence.
          const live = Math.min(1, Math.max(0, (level + 70) / 10));
          let correction = Math.max(-24, Math.min(boostDb, targetDb - level));
          if (correction > 0) correction *= live;
          gain += (10 ** ((correction * amount) / 20) - gain) * glide;
          out[0][i] = high0 + low0 * gain;
          out[1][i] = high1 + low1 * gain;
        }
        kept[0] = energy; kept[1] = gain;
        return out;
      },
    };
  }
  function subLevel(track, sr, p = {}) {
    const left = track[0], right = track[Math.min(1, track.length - 1)];
    const out = subLevelStream(sr).process(p, left, right);
    return track.length > 1 ? out : [out[0]];
  }

  // ------------------------------------------------------------- drawn curves
  // Every drawn curve there is (a drum layer's, a modulator's, a patch module's, an instrument's) is
  // points [t, value, bend, lfo?], each starting the stretch up to the next one (the last holds). An
  // `lfo` swings about the stretch's line: { depth, shape (an index of SHAPES), rate (Hz), beats (a
  // note value instead, 0 for Hz), fadeIn, fadeOut (ms, or beats with fadeBeats), cont }. `t` is in
  // whatever the owner counts in: `per` says how many ms one of it is. With `wrap` the curve is one
  // cycle that long (in t), its last stretch running round to the first point.
  const curves = (() => {
    const SHAPES = ['Sine', 'Saw up', 'Saw down', 'Triangle', 'Square'];
    const bend = (x, c) => (x <= 0 ? 0 : x >= 1 ? 1 : !c || Math.abs(c) < 1e-3 ? x : Math.expm1(6 * c * x) / Math.expm1(6 * c));
    function wave(shape, p) {
      const u = p - Math.floor(p);
      return shape === 1 ? 2 * u - 1 : shape === 2 ? 1 - 2 * u : shape === 3 ? 1 - 4 * Math.abs(((u + 0.25) % 1) - 0.5) : shape === 4 ? (u < 0.5 ? 1 : -1) : Math.sin(TAU * u);
    }
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    const ok = (p) => num(p[0]) && num(p[1]) && num(p[2] || 0) && (!p[3] || (num(p[3].depth) && num(p[3].rate || 0) && num(p[3].beats || 0)));
    // Points as they can be worked with: a value that is no number is 0, a point with no time is
    // dropped, and an LFO with no swing of its own is none. (A list already sound is given back as is.)
    function clean(points) {
      if (!Array.isArray(points) || (points.length && points.every(ok))) return points;
      const out = points.filter((p) => p && num(p[0])).map((p) => {
        const q = [p[0], num(p[1]) ? p[1] : 0, num(p[2]) ? p[2] : 0], l = p[3];
        if (l && num(l.depth)) q.push({ ...l, rate: num(l.rate) ? l.rate : 30, beats: num(l.beats) ? l.beats : 0 });
        return q;
      });
      return out.length ? out : [[0, 0, 0]];
    }
    // The curve tools: `ms` and `r` are the brush's middle and reach.
    const near = (d, r) => (Math.abs(d) < r ? 1 - (d / r) ** 2 : 0);
    const brush = {
      // Points under the brush go (the first stays): the curve joins across.
      erase: (points, ms, r) => points.filter((p, i) => !i || Math.abs(p[0] - ms) > r),
      // Points under the brush move toward the middle of their neighbours.
      smooth: (points, ms, r, strength = 0.5) => points.map((p, i) => {
        const a = points[i - 1], b = points[i + 1], w = a && b ? near(p[0] - ms, r) * strength : 0;
        return w ? [p[0], p[1] + w * ((a[1] + b[1]) / 2 - p[1]), ...p.slice(2)] : p;
      }),
      // Points under the brush (as it was pressed) are pushed by (dms, dv), less toward its edge.
      nudge: (before, ms, r, dms, dv) => {
        const out = before.map((p, i) => {
          const w = near(p[0] - ms, r);
          return w ? [i ? Math.max(0, p[0] + w * dms) : p[0], p[1] + w * dv, ...p.slice(2)] : p;
        });
        // (Pushed points don't pass one another.)
        for (let i = 1; i < out.length; i++) if (out[i][0] < out[i - 1][0]) out[i] = [out[i - 1][0], ...out[i].slice(1)];
        return out;
      },
    };
    // A stretch with `cont` carries on the LFO of the one before it (one LFO over several stretches,
    // as when a point is added to it): the run it belongs to is [first, last].
    function run(points, i) {
      let first = i, last = i;
      while (first > 0 && points[first][3].cont && points[first - 1][3]) first--;
      while (points[last + 1] && points[last + 1][3] && points[last + 1][3].cont) last++;
      return [first, last];
    }
    const hz = (l, bpm) => (l.beats ? bpm / (60 * l.beats) : l.rate);
    // An LFO's swing at `t`, on stretch `i`: its phase adds up over its run, and it fades in from
    // where the run starts and out to where it ends (`end`, where the last stretch has no end).
    // (`warp`: the LFO's own time, where something else speeds it up and slows it down.)
    function swing(points, i, t, bpm = 120, end = undefined, per = 1, warp = (x) => x) {
      const l = points[i][3];
      if (!l || (!l.depth && !l.depthTo)) return 0; // (no swing, whatever else it says)
      const [first, last] = run(points, i);
      let cycles = (((warp(t) - warp(points[i][0])) * per) / 1000) * hz(l, bpm);
      for (let j = first; j < i; j++) cycles += (((warp(points[j + 1][0]) - warp(points[j][0])) * per) / 1000) * hz(points[j][3], bpm);
      const head = points[first][3], tail = points[last][3], unit = (k) => (k.fadeBeats ? 60000 / bpm : 1) / per;
      // A sweep: the rate (`rateTo`, Hz) or the swing (`depthTo`) glides to it over the whole run.
      let depth = l.depth;
      if (head.rateTo > 0 || head.depthTo !== undefined) {
        const until = points[last + 1] ? points[last + 1][0] : end !== undefined ? end : points[last][0];
        const long = Math.max(1e-6, ((until - points[first][0]) * per) / 1000), x = ((t - points[first][0]) * per) / 1000;
        const from = hz(head, bpm), k = head.rateTo > 0 && from > 0 ? Math.log(head.rateTo / from) : 0;
        if (Math.abs(k) > 1e-6) {
          const wide = Math.max(1e-6, ((warp(until) - warp(points[first][0])) * per) / 1000);
          cycles = ((from * wide) / k) * Math.expm1((k * (((warp(t) - warp(points[first][0])) * per) / 1000)) / wide);
        }
        if (head.depthTo !== undefined) depth = head.depth + (head.depthTo - head.depth) * Math.max(0, Math.min(1, x / long));
      }
      cycles += (head.phase || 0) / 360; // where in its shape the run starts
      let gain = 1;
      if (head.fadeIn > 0) gain = Math.min(1, (t - points[first][0]) / (head.fadeIn * unit(head)));
      const stop = points[last + 1] ? points[last + 1][0] : end;
      if (tail.fadeOut > 0 && stop !== undefined) gain *= Math.max(0, Math.min(1, (stop - t) / (tail.fadeOut * unit(tail))));
      return depth * gain * wave(l.shape, cycles);
    }
    // The stretch `t` is on.
    function stretch(points, t) {
      let i = points.length - 1;
      while (i > 0 && points[i][0] > t) i--;
      return i;
    }
    // The stretch's own line, without any LFO on it.
    function line(points, i, t, wrap = 0) {
      const a = points[i];
      let b = points[i + 1];
      if (!b && wrap) b = [points[0][0] + wrap, points[0][1]];
      if (!b || t <= a[0]) return a[1];
      return a[1] + (b[1] - a[1]) * bend((t - a[0]) / Math.max(1e-6, b[0] - a[0]), a[2]);
    }
    function at(points, t, bpm = 120, end = undefined, per = 1, wrap = 0, warp = undefined) {
      // (Before the first point of a cycle is the far end of the stretch that runs round from the last.)
      if (wrap && t < points[0][0]) t += wrap;
      const i = stretch(points, t), a = points[i];
      let v = line(points, i, t, wrap);
      if (a[3] && t >= a[0]) v += swing(points, i, t, bpm, end === undefined && wrap ? wrap : end, per, warp);
      return v;
    }
    const drawn = (points) => !!points && points.some((p) => p[3]);
    // The fastest LFO drawn on it, in Hz.
    const fastest = (points, bpm = 120) => (points || []).reduce((m, p) => (p[3] ? Math.max(m, hz(p[3], bpm)) : m), 0);
    // Work on the stretch [a, b] alone: the curve outside it stays exactly as it was, LFOs and all.
    // `cut` puts a point at `t`, on the line, splitting the stretch it falls in.
    function cut(points, t) {
      if (points.some((p) => Math.abs(p[0] - t) < 1)) return points;
      if (t < points[0][0]) return [[t, points[0][1], 0], ...points];
      const i = stretch(points, t), p = points[i];
      // (A bent stretch cut in two keeps its shape: each part gets its share of the bend.)
      const next = points[i + 1], f = next ? (t - p[0]) / (next[0] - p[0]) : 0, c = p[2] || 0;
      const made = [t, line(points, i, t), next ? c * (1 - f) : c, ...(p[3] ? [{ ...p[3], cont: 1 }] : [])];
      const first = next && c ? [p[0], p[1], c * f, ...p.slice(3)] : p;
      return [...points.slice(0, i), first, made, ...points.slice(i + 1)];
    }
    // (The stretch from `b` on is no longer carried on from what was before it.)
    const alone = (p, b) => {
      if (Math.abs(p[0] - b) >= 1 || !p[3]?.cont) return p;
      const { cont, ...own } = p[3];
      return [p[0], p[1], p[2] || 0, own];
    };
    function lfoOver(points, a, b, lfo) {
      let first = true;
      return cut(cut(points, a), b).map((p) => {
        if (p[0] <= a - 1 || p[0] >= b - 1) return alone(p, b);
        const own = { ...lfo, ...(first ? null : { cont: 1 }) };
        first = false;
        return [p[0], p[1], p[2] || 0, own];
      });
    }
    // `shape` (points from `a` to `b`) in place of what was between them.
    function put(points, a, b, shape) {
      const whole = cut(cut(points, a), b);
      const cutAt = whole.findIndex((p) => Math.abs(p[0] - a) < 1);
      return [...whole.filter((p) => p[0] <= a - 1), ...(a > 1 ? [[a - 0.5, cutAt > 0 ? line(whole, cutAt - 1, a - 0.5) : whole[0][1], 0]] : []), ...shape,
        ...whole.filter((p) => p[0] >= b - 1).map((p) => alone(p, b))];
    }
    // The piece of the curve over [a, b], its times from `a`: bends and LFOs as they are.
    function take(points, a, b) {
      const whole = cut(cut(points, a), b), inner = whole.filter((p) => p[0] > a - 1 && p[0] < b - 1);
      while (inner.length > 1 && Math.abs(inner[1][0] - a) < 1) inner.shift(); // (a step at the edge: the inside of it)
      const last = whole.indexOf(inner[inner.length - 1]);
      const out = inner.map((p) => [Math.max(0, p[0] - a), ...p.slice(1)]);
      if (out[0][3]) { const { cont, ...own } = out[0][3]; out[0] = [out[0][0], out[0][1], out[0][2], own]; }
      return [...out, [b - a, line(whole, last, b - 1e-6), 0]];
    }
    // A piece (from `take`) laid at `a`, over what was there.
    const lay = (points, a, piece) => put(points, a, a + piece[piece.length - 1][0], piece.map((p) => [p[0] + a, ...p.slice(1)]));
    // [a, b] cleared: a straight line from what is just before it to what is just after.
    function flat(points, a, b) {
      const beside = (t) => (t < points[0][0] ? points[0][1] : line(points, stretch(points, t), t));
      return put(points, a, b, [[a, beside(Math.max(0, a - 2)), 0], [b, beside(b + 2), 0]]);
    }
    return { SHAPES, bend, wave, clean, brush, cut, lfoOver, put, take, lay, flat, run, swing, stretch, line, at, drawn, fastest };
  })();

  // ------------------------------------------------------------- modulation curves
  // A curve is points [sample, 0..1], in order; it holds its first and last value outside them and
  // is a straight line between. A point may also carry a bend and an LFO, as the drawn curves do (see
  // curves): `per` is then how many ms a sample lasts, and `bpm` the tempo the LFO keeps to.
  function curveAt(points, at, per = 1000 / 48000, bpm = 120) {
    if (!points.length) return null;
    if (points.some((p) => p.length > 2)) return Math.max(0, Math.min(1, curves.at(points, at, bpm, undefined, per)));
    if (at <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      if (at <= points[i][0]) {
        const [a, va] = points[i - 1], [b, vb] = points[i];
        return b === a ? vb : va + ((vb - va) * (at - a)) / (b - a);
      }
    }
    return points[points.length - 1][1];
  }
  // A curve with its layers, each a curve about nothing (-1..1) that is added to it, taken from it or
  // multiplied on, by its amount. (The curve itself is the base: with no points of its own, nothing.)
  function entryAt(a, at) {
    let v = curveAt(a.points, at, a.per, a.bpm);
    if (v === null || !a.layers) return v;
    for (const l of a.layers) {
      if (l.mute || !l.points.length) continue;
      const d = Math.max(-1, Math.min(1, curves.at(l.points, at, a.bpm || 120, undefined, a.per || 1000 / 48000))) * (l.amount ?? 1);
      v = l.mode === 'mul' ? v * (1 + d) : l.mode === 'sub' ? v - d : v + d;
    }
    return Math.max(0, Math.min(1, v));
  }
  // The settings the curves give at `at`: { key: value } for each curve that has points. A curve
  // carries the range of its setting ({ key, min, max, step, log, points }). A key may be a path into
  // the settings, such as "bands.1.hz" (see withCurves).
  // On/off automation: { blocks: [[from, to]], val: whether the thing is on inside the blocks (outside
  // them it is the other way), off: taken over by hand }. Switching takes 5 ms, so nothing clicks.
  const autoLive = (a) => !!(a && !a.off && a.blocks && a.blocks.length);
  const blockAt = (from, to, at, r) => Math.max(0, Math.min(1, from <= 0 ? 1 : (at - from) / r + 0.5, (to - at) / r + 0.5));
  function onAt(a, at, sr) {
    if (!autoLive(a)) return 1;
    const r = Math.max(1, Math.round(sr * 0.005));
    let g = 0;
    for (const [from, to] of a.blocks) g = Math.max(g, blockAt(from, to, at, r));
    return a.val ? g : 1 - g;
  }
  // Several of them over the first `n` samples: on only where all are.
  function onEnvelope(autos, n, sr) {
    const r = Math.max(1, Math.round(sr * 0.005)), out = new Float32Array(n).fill(1);
    for (const a of autos) {
      if (!autoLive(a)) continue;
      const inside = new Float32Array(n);
      for (const [from, to] of a.blocks) {
        for (let i = Math.max(0, Math.floor(from - r)), end = Math.min(n, Math.ceil(to + r)); i < end; i++) inside[i] = Math.max(inside[i], blockAt(from, to, i, r));
      }
      for (let i = 0; i < n; i++) out[i] *= a.val ? inside[i] : 1 - inside[i];
    }
    return out;
  }
  function autoValues(auto, at) {
    const out = {};
    for (const a of auto || []) {
      if (a.off || !a.points || !a.points.length) continue;
      let u = entryAt(a, at);
      // (The curve may be given only a part of the setting's range to move over.)
      if (a.lo !== undefined || a.hi !== undefined) u = (a.lo ?? 0) + u * ((a.hi ?? 1) - (a.lo ?? 0));
      let x = a.log && a.min > 0 ? a.min * (a.max / a.min) ** u : a.min + u * (a.max - a.min);
      if (a.step) x = Math.round(x / a.step) * a.step;
      out[a.key] = Math.min(a.max, Math.max(a.min, x));
    }
    return out;
  }

  // `params` with what the curves give at `at` put in, copying only what is changed.
  function withCurves(params, curves, at) {
    const out = { ...params };
    for (const [path, value] of Object.entries(autoValues(curves, at))) {
      const keys = path.split('.'), last = keys.pop();
      let to = out;
      for (const key of keys) {
        if (!to || typeof to[key] !== 'object' || !to[key]) { to = null; break; }
        to = to[key] = Array.isArray(to[key]) ? to[key].slice() : { ...to[key] };
      }
      if (to) to[last] = value;
    }
    return out;
  }

  // ----------------------------------------------------------------- LFOs and envelope followers
  // A modulator moves one setting of an effect with a shape (an LFO) or with how loud a track is (an
  // envelope follower). It is { key, kind: 'lfo' | 'env', min, max (the range the setting travels
  // between), invert, on, step } and, for an LFO, { shape, rateHz or beats (a note length, at the
  // project's bpm), phase (degrees) }; for a follower, `levels` holds the smoothed loudness of the
  // track it listens to (0 to 1, one for every ENV_BLOCK samples), made by the page.
  const MOD_SHAPES = ['Sine', 'Triangle', 'Saw up', 'Saw down', 'Square', 'Random'];
  const ENV_BLOCK = 256;
  // Where the LFO is in its cycle at sample `at`: whole cycles and the part of one. Its speed is a
  // note length in beats at the project's bpm (`beats`; a negative number says use `beatsCustom`,
  // any fraction of a beat), or a rate in Hz.
  // A modulator set off by the hits (`m.hits`, sample positions in order): from `shift` ms after each
  // one (negative: before it) it rises over `attack`, stays for `hold`, and falls over `release`.
  // Where two run into each other, the higher counts.
  function hitAt(m, at, sr) {
    const list = m.hits || [], per = sr / 1000;
    const shift = (m.shift || 0) * per, up = (m.attack || 0) * per, hold = (m.hold || 0) * per, down = (m.release || 0) * per;
    const last = at - shift; // no hit later than this has started
    let lo = 0, hi = list.length - 1, found = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid] <= last) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    let most = 0;
    for (let k = found; k >= 0; k--) {
      const since = last - list[k];
      if (since >= up + hold + down) break;
      const u = since < up ? since / up : since < up + hold ? 1 : 1 - (since - up - hold) / down;
      if (u > most) most = u;
    }
    return most;
  }
  // ------------------------------------------------------------ pitch steps

  // The pitches of a recording of one voice, as [sample, semitone, sample, semitone...] in MIDI note
  // numbers: one entry where each note starts, and one where the pitch moves on. It reads ahead: a
  // note is given its settled pitch from the sample its sound starts, with no slide up to it.
  function pitchSteps(x, sr) {
    const d = Math.max(1, Math.round(sr / 12000)), rate = sr / d, m = Math.floor(x.length / d);
    const low = new Float32Array(m);
    for (let i = 0; i < m; i++) { let v = 0; for (let k = 0; k < d; k++) v += x[i * d + k]; low[i] = v / d; }
    const W = 480, hop = 64, longest = Math.floor(rate / 40), shortest = Math.max(2, Math.floor(rate / 1500));
    const diff = new Float64Array(longest + 2), frames = [];
    let loudest = 0;
    for (let at = 0; at < m; at += hop) {
      // The peak just here, and the period of what follows (YIN).
      let power = 0;
      for (let i = at, near = Math.min(m, at + hop); i < near; i++) power = Math.max(power, Math.abs(low[i]));
      loudest = Math.max(loudest, power);
      let pitch = null, recent = power;
      for (let k = Math.max(0, frames.length - 5); k < frames.length; k++) recent = Math.max(recent, frames[k].power);
      if (recent > 1e-3) {
        let sum = 0, best = 0, found = 0;
        diff[0] = 1;
        for (let lag = 1; lag <= longest + 1; lag++) {
          let e = 0;
          for (let i = 0; i < W; i++) { const v = (low[at + i] || 0) - (low[at + i + lag] || 0); e += v * v; }
          sum += e;
          diff[lag] = sum ? (e * lag) / sum : 1;
          if (lag > shortest && diff[lag - 1] < 0.2 && diff[lag] >= diff[lag - 1]) { found = lag - 1; break; }
        }
        if (found) {
          const a = diff[found - 1], b = diff[found], c = diff[found + 1], bend = a - 2 * b + c;
          best = found + (bend ? (a - c) / (2 * bend) : 0);
          pitch = 69 + 12 * Math.log2(rate / best / 440);
        }
      }
      frames.push({ at: at * d, power, pitch });
    }
    // Notes: a stretch of sound, cut where it gets suddenly louder.
    const floor = Math.max(1e-3, loudest * 0.03), starts = [];
    // (A peak is compared over the last 27 ms, longer than a period of the lowest note.)
    const lately = frames.map((f, i) => { let most = 0; for (let k = Math.max(0, i - 5); k < i; k++) most = Math.max(most, frames[k].power); return most; });
    const sounding = (i) => Math.max(frames[i].power, lately[i]) >= floor;
    frames.forEach((f, i) => {
      if (f.power >= floor && (lately[i] < floor || f.power > lately[i] * 1.6) && (!starts.length || i - starts[starts.length - 1] > 8)) starts.push(i);
    });
    const out = [];
    let last = null;
    const put = (at, pitch) => { if (last === null || Math.abs(pitch - last) > 0.3) { out.push(at, Math.round(pitch * 100) / 100); last = pitch; } };
    const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
    starts.forEach((from, n) => {
      const to = n + 1 < starts.length ? starts[n + 1] : frames.length;
      const heard = [];
      for (let i = from; i < to && sounding(i); i++) if (frames[i].pitch !== null) heard.push({ i, pitch: frames[i].pitch });
      if (!heard.length) return;
      // The note's pitch: what it mostly is once under way, past the noise of its attack.
      const settled = heard.filter((h) => h.i - from >= 6 && h.i - from < 24);
      let now = middle((settled.length ? settled : heard).map((h) => h.pitch));
      // The exact sample the sound begins.
      let onset = frames[from].at;
      const gate = frames[from].power * 0.25;
      for (let i = Math.max(0, onset - hop * d); i < Math.min(x.length, onset + hop * d); i++) if (Math.abs(x[i]) > gate) { onset = i; break; }
      last = null;
      put(onset, now);
      // Later moves to another pitch (a legato change) that last.
      for (let k = 0; k + 4 < heard.length; k++) {
        if (heard[k].i - from < 24) continue;
        const next = heard.slice(k, k + 5).map((h) => h.pitch), mid = middle(next);
        if (Math.abs(mid - now) > 0.7 && next.every((p) => Math.abs(p - mid) < 0.5)) { now = mid; put(frames[heard[k].i].at, now); }
      }
    });
    return out;
  }

  // Where a setting stands, 0 to 1, between `m.lowNote` and `m.highNote` for the pitch sounding
  // `m.shift` ms before sample `at`. The last pitch is held; `m.glide` ms slides from one to the next.
  function pitchAt(m, at, sr) {
    const steps = m.steps || [];
    if (!steps.length) return 0;
    const when = at - ((m.shift || 0) * sr) / 1000;
    let lo = 0, hi = steps.length / 2 - 1, found = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (steps[2 * mid] <= when) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    const low = m.lowNote ?? 36, high = m.highNote ?? 84;
    const share = (k) => Math.min(1, Math.max(0, (steps[2 * k + 1] - low) / (high - low || 1)));
    if (found < 0) return share(0); // already there before the first note
    const glide = ((m.glide || 0) * sr) / 1000, since = when - steps[2 * found];
    if (!found || since >= glide) return share(found);
    return share(found - 1) + (share(found) - share(found - 1)) * (since / glide);
  }

  // The notes of a MIDI track as such steps: [sample, value, ...], the value their pitch, or (`of` 'vel')
  // how hard they are struck (0 to 1). Of notes starting together the highest counts.
  function noteSteps(notes, sr, bpm, offset, of = 'pitch') {
    const beat = (60 / bpm) * sr, at = new Map();
    for (const n of notes || []) {
      const start = Math.max(0, Math.round(offset * sr + n.start * beat)), v = of === 'vel' ? n.velocity ?? 1 : n.pitch + (n.fine || 0) / 100;
      at.set(start, Math.max(at.get(start) ?? 0, v));
    }
    return [...at].sort((a, b) => a[0] - b[0]).flat();
  }

  // Settings moved by hits are worked in blocks this short: they move in milliseconds.
  const HIT_BLOCK = 32;
  // (An LFO at audio rate, or one whose rate is moved that far, needs the finer steps too.)
  const FAST_HZ = 40;
  const audioRate = (m) => (m.rateHz > FAST_HZ && !m.beats) || (m.mods || []).some((x) => x.key === 'rateHz' && x.hi > FAST_HZ);
  // A source with an LFO that fast drawn on its curve.
  const drawnFast = (src) => !!src && !!src.points && curves.fastest(src.points, src.bpm || 120) > FAST_HZ;
  const quick = (mods) => !!mods && mods.some((m) => (m.kind === 'hits' || m.kind === 'pitch' || m.kind === 'vel' || quick(m.mods)
    || ((m.kind === undefined || m.kind === 'lfo') && audioRate(m)) || (m.kind === 'link' && (m.parts || []).some((p) => drawnFast(p.src)))) && m.on !== false);
  // Whether a note's setting has something in it that must be worked out at every sample.
  const fastLink = (l) => l.parts.some((p) => (p.src.type === 'lfo' && audioRate(p.src)) || drawnFast(p.src));
  // ------------------------------------------------- modulators on modulators
  // A modulator (or a compiled source) may carry `mods` of its own: they move its settings at each
  // moment it is read. A moved rate is added up from the start of the song (every RATE_STEP samples),
  // so the cycle runs on smoothly, and comes out the same wherever it is asked from.
  const RATE_STEP = 8, RATE_MARK = 512;
  const rateKept = new WeakMap(); // the mods list -> { text, marks (cycles at each mark), at, sum }
  // For one note's LFO (`voice`) it is added up from that note's start, with what follows the note
  // (an envelope on its rate) following this one.
  function cyclesMoved(m, at, sr, voice) {
    const from = voice ? voice.start : 0;
    at -= from;
    const rate = (t) => {
      const p = { ...m, ...modValues(m.mods, from + t, sr, m, voice), mods: null, phase: 0, turned: null };
      return lfoCycles(p, 1, sr); // cycles a sample
    };
    if (at <= 0) return at * rate(0);
    const text = JSON.stringify([sr, m.rateHz, m.beats, m.beatsCustom, m.bpm, m.mods], (k, v) => (ArrayBuffer.isView(v) ? v.length : v));
    let notes = rateKept.get(m.mods);
    if (!notes || notes.text !== text) rateKept.set(m.mods, (notes = { text, of: new Map() }));
    const note = voice ? `${voice.start}:${voice.held}:${voice.pitch}:${voice.velocity}` : '';
    let kept = notes.of.get(note);
    if (!kept) {
      if (notes.of.size > 128) notes.of.clear();
      notes.of.set(note, (kept = { marks: [0], at: 0, sum: 0 }));
    }
    const step = Math.floor(at / RATE_STEP), mark = Math.min(Math.floor(step / RATE_MARK), kept.marks.length - 1);
    let k = mark * RATE_MARK, sum = kept.marks[mark];
    if (kept.at <= step && kept.at > k) { k = kept.at; sum = kept.sum; }
    for (; k < step; k++) {
      sum += RATE_STEP * rate((k + 0.5) * RATE_STEP);
      if ((k + 1) % RATE_MARK === 0) kept.marks[(k + 1) / RATE_MARK] = sum;
    }
    kept.at = step;
    kept.sum = sum;
    return sum + (at - step * RATE_STEP) * rate((step * RATE_STEP + at) / 2);
  }
  // The modulator as it is at sample `at`.
  function moved(m, at, sr, voice) {
    if (!m.mods || !m.mods.length) return m;
    const set = modValues(m.mods, at, sr, m, voice), p = { ...m, ...set, mods: null };
    // (A retriggered LFO counts its cycles from the note; a free one from the start of the song.)
    if ('rateHz' in set || 'beatsCustom' in set) p.turned = (t) => cyclesMoved(m, t, sr, m.trig ? voice : undefined);
    return p;
  }
  const lfoCycles = (m, at, sr) => {
    if (m.turned) return m.turned(at) + (m.phase || 0) / 360;
    const beats = m.beats < 0 ? m.beatsCustom || 1 : m.beats;
    return (beats ? (at / sr) * ((m.bpm || 120) / 60) / beats : (at / sr) * (m.rateHz ?? 1)) + (m.phase || 0) / 360;
  };
  const lfoAt = (m, at, sr) => {
    const cycles = lfoCycles(m, at, sr);
    const cycle = Math.floor(cycles), p = cycles - cycle;
    return lfoShape(m, p, cycle);
  };
  const lfoShape = (m, p, cycle = 0) => {
    switch (Math.round(m.shape || 0)) {
      case 1: return 1 - Math.abs(2 * p - 1) * 1; // triangle, 0 at the start of a cycle
      case 2: return p;
      case 3: return 1 - p;
      case 4: return p < 0.5 ? 1 : 0;
      case 5: { const h = Math.sin(cycle * 12.9898 + 78.233) * 43758.5453; return h - Math.floor(h); } // a new value each cycle
      default: return 0.5 - 0.5 * Math.cos(2 * Math.PI * p);
    }
  };
  const envAt = (m, at) => {
    const v = m.levels;
    if (!v || !v.length) return 0;
    const x = Math.max(0, at / ENV_BLOCK - 0.5), i = Math.min(v.length - 1, Math.floor(x)), j = Math.min(v.length - 1, i + 1);
    return v[i] + (v[j] - v[i]) * (x - Math.floor(x));
  };
  // The loudness of a recording, one value (0 to 1) for each ENV_BLOCK samples starting `offset` samples in:
  // the level in dB between `floorDb` and `ceilDb`, then eased with an attack and a release (ms).
  function envelopeLevels(channels, sr, offset, length, { floorDb = -48, ceilDb = -6, attack = 10, release = 120 } = {}) {
    const blocks = Math.ceil(length / ENV_BLOCK), out = new Float32Array(blocks), secs = ENV_BLOCK / sr;
    const up = 1 - Math.exp(-secs / Math.max(0.0005, attack / 1000)), down = 1 - Math.exp(-secs / Math.max(0.0005, release / 1000));
    let held = 0;
    for (let b = 0; b < blocks; b++) {
      let sum = 0, count = 0;
      for (const ch of channels) {
        for (let i = Math.max(0, b * ENV_BLOCK - offset), end = Math.min(ch.length, (b + 1) * ENV_BLOCK - offset); i < end; i++) { sum += ch[i] * ch[i]; count++; }
      }
      const db = count ? 10 * Math.log10(sum / count + 1e-12) : -120;
      const u = Math.min(1, Math.max(0, (db - floorDb) / Math.max(1, ceilDb - floorDb)));
      held += (u - held) * (u > held ? up : down);
      out[b] = held;
    }
    return out;
  }
  // { key: value } for each modulator that is on, at sample `at`; later ones win.
  // The delay, in ms, whose resonance is the pitch of the note sounding at sample `at`: the period of
  // that note (1 / frequency). `m.notes` is [[start, end, MIDI pitch]] in samples, by start. With nothing
  // sounding, the last note goes on if `m.hold` is set, or null is given (the setting is left as it is).
  // The notes sounding at `at`, oldest first; with none, the last few played if they are held.
  function notesAt(m, at) {
    const list = m.notes || [], up = 12 * (m.octave || 0);
    let lo = 0, hi = list.length - 1, found = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid][0] <= at) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    const out = [];
    if (found < 0) return out;
    for (let k = Math.max(0, found - 24); k <= found; k++) if (list[k][1] > at) out.push(list[k][2] + up);
    if (out.length || !m.hold) return out;
    for (let k = found; k >= 0 && list[found][0] - list[k][0] < 64; k--) out.unshift(list[k][2] + up); // (the last chord)
    return out;
  }
  function noteDelayAt(m, at) {
    const list = m.notes || [];
    let lo = 0, hi = list.length - 1, found = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid][0] <= at) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    if (found < 0) return null;
    let pick = -1;
    for (let k = found; k >= Math.max(0, found - 12); k--) if (list[k][1] > at) { pick = k; break; } // the latest still sounding
    if (pick < 0) { if (!m.hold) return null; pick = found; }
    const hz = 440 * 2 ** ((list[pick][2] - 69 + 12 * (m.octave || 0)) / 12);
    return 1000 / hz;
  }

  // ----------------------------------------------------------------- modulators
  // A track's modulators (envelopes, LFOs, followers), as the page compiles them: plain data, so the
  // audio thread, the workers and the export all work out the same number for the same sample.
  //   { type: 'env', a, h, d, s, r (seconds, s 0..1), ca, cd, cr (bends, -1..1), trig: [on, off, on, off...] (samples) }
  //   { type: 'lfo', points: [[x, y, bend]] or shape, rateHz, beats, beatsCustom, bpm, phase, trig: as above, or null }
  //   { type: 'follow', levels: one 0..1 value every ENV_BLOCK samples }
  //   { type: 'note', of: 'pitch' | 'vel', steps (as noteSteps gives), lowNote, highNote, glide (ms), own }
  // `own`: the notes are those of the instrument being moved, so each voice takes its own.
  // A segment's bend: 0 is straight, above it slow to start, below it quick to start.
  const bendAt = (x, c) => (x <= 0 ? 0 : x >= 1 ? 1 : !c || Math.abs(c) < 1e-3 ? x : Math.expm1(6 * c * x) / Math.expm1(6 * c));

  // The envelope `t` seconds after its trigger, its gate open for `gate` seconds, starting from `from`
  // (where the one before it had got to).
  function ahdsr(e, t, gate, from = 0) {
    // An LFO drawn on a stretch swings on, through the release too.
    const lfo = !!e.points && curves.drawn(e.points);
    const swung = (u, when) => {
      let i = e.points.length - 1;
      while (i > 0 && e.points[i][0] > u) i--;
      return curves.swing(e.points, i, when, e.bpm || 120, undefined, 1000);
    };
    const within = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
    const held = (u) => {
      if (e.points) { // a drawn envelope: [seconds, height, bend], the last height held
        const p = e.points;
        let i = 0;
        while (i < p.length && p[i][0] <= u) i++;
        if (i >= p.length) return p[p.length - 1][1];
        const a = i ? p[i - 1] : [0, p[0][1], 0], v0 = i === 1 ? Math.max(from, a[1]) : a[1];
        return p[i][0] - a[0] < 1e-9 ? p[i][1] : v0 + (p[i][1] - v0) * bendAt((u - a[0]) / (p[i][0] - a[0]), a[2]);
      }
      if (u < e.a) return from + (1 - from) * bendAt(u / e.a, e.ca);
      u -= e.a;
      if (u < e.h) return 1;
      u -= e.h;
      return u < e.d ? 1 - (1 - e.s) * bendAt(u / e.d, e.cd) : e.s;
    };
    if (t < 0) return 0;
    if (t < gate) return lfo ? within(held(t) + swung(t, t)) : held(t);
    if (!(t - gate < e.r)) return 0;
    return (lfo ? within(held(gate) + swung(gate, t)) : held(gate)) * (1 - bendAt((t - gate) / e.r, e.cr));
  }

  // The number of the last trigger at or before sample `at`, or -1.
  function triggerAt(trig, at) {
    let lo = 0, hi = trig.length / 2 - 1, found = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (trig[2 * mid] <= at) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    return found;
  }

  // An LFO's height (0..1) at `p` of its cycle.
  function lfoHeight(m, p, cycle) {
    const list = m.points;
    if (!list || !list.length) return lfoShape(m, p, cycle);
    if (curves.drawn(list)) { // an LFO drawn within the cycle: timed by how long the cycle lasts
      const beats = m.beats < 0 ? m.beatsCustom || 1 : m.beats, per = beats ? (beats * 60000) / (m.bpm || 120) : 1000 / Math.max(0.001, m.rateHz ?? 1);
      return Math.max(0, Math.min(1, curves.at(list, p, m.bpm || 120, 1, per, 1)));
    }
    let i = 0;
    while (i < list.length && list[i][0] <= p) i++;
    // Round the end of the cycle to its start.
    const a = i ? list[i - 1] : [list[list.length - 1][0] - 1, list[list.length - 1][1], list[list.length - 1][2]];
    const b = i < list.length ? list[i] : [list[0][0] + 1, list[0][1]];
    return b[0] - a[0] < 1e-9 ? b[1] : a[1] + (b[1] - a[1]) * bendAt((p - a[0]) / (b[0] - a[0]), a[2]);
  }

  // An LFO's fades: how much of its swing there is (0 to 1). `since` samples after it started, and
  // `let_` samples after its note was let go (null: it has no note). `fadeIn`, `fadeOut` and `runFor`
  // are ms, or beats with `fadeBeats`; `runFor` above 0 ends it that long after it starts.
  const hasFade = (m) => m.fadeIn > 0 || m.fadeOut > 0 || m.runFor > 0;
  function fadeGain(m, since, sr, let_ = null) {
    const unit = m.fadeBeats ? (60 / (m.bpm || 120)) * sr : sr / 1000, out = (m.fadeOut || 0) * unit;
    let g = m.fadeIn > 0 ? Math.min(1, Math.max(0, since / (m.fadeIn * unit))) : 1;
    if (m.runFor > 0) { const left = m.runFor * unit - since; g *= out > 0 ? Math.min(1, Math.max(0, left / out)) : left > 0 ? 1 : 0; }
    if (let_ !== null && let_ > 0 && out > 0) g *= Math.max(0, 1 - let_ / out);
    return g;
  }
  // The fades of a track's LFO: from the note or hit that set it off (and out once that is let go),
  // else from the start of the song.
  function lfoFade(m, at, sr, voice) {
    if (!m || m.type !== 'lfo' || !hasFade(m)) return 1;
    let since = at, let_ = null;
    if (m.trig) {
      if (voice) { since = at - voice.start; let_ = since - voice.held; }
      else { const k = triggerAt(m.trig, at); if (k >= 0) { since = at - m.trig[2 * k]; let_ = at - m.trig[2 * k + 1]; } }
    }
    return fadeGain(m, since, sr, let_);
  }

  // What a modulator says (0..1) at sample `at` of the song. `voice` is a note being played,
  // { start, held } in samples, with its pitch and velocity: envelopes (and retriggered LFOs) then
  // follow that note alone.
  function sourceValue(given, at, sr, voice) {
    // (A panel's modulator of the other kind: its own list, on its knob. See panelmod.js.)
    if (given.type === 'item') return modValues(given.mods, at, sr, given, voice).x ?? given.x;
    const m = moved(given, at, sr, voice), u = rawValue(m, at, sr, voice);
    if (m.amp === undefined || m.amp === 1) return u;
    // (Its amount: an LFO swings about its middle.)
    const middle = m.type === 'lfo' ? 0.5 : 0;
    return Math.min(1, Math.max(0, middle + (u - middle) * m.amp));
  }
  function rawValue(m, at, sr, voice) {
    if (m.type === 'follow') return envAt(m, at);
    if (m.type === 'note') {
      if (!m.own || !voice) return pitchAt(m, at, sr);
      const v = m.of === 'vel' ? voice.velocity ?? 1 : voice.pitch ?? 60;
      return Math.min(1, Math.max(0, (v - m.lowNote) / (m.highNote - m.lowNote || 1)));
    }
    if (m.type === 'env') {
      if (voice) return ahdsr(m, (at - voice.start) / sr, voice.held / sr);
      const trig = m.trig || [], k = triggerAt(trig, at);
      if (k < 0) return 0;
      const on = trig[2 * k], gate = (trig[2 * k + 1] - on) / sr;
      const from = k ? ahdsr(m, (on - trig[2 * k - 2]) / sr, (trig[2 * k - 1] - trig[2 * k - 2]) / sr) : 0;
      return ahdsr(m, (at - on) / sr, gate, from);
    }
    let since = at, shift = 0;
    if (m.trig) {
      if (voice) since = at - voice.start;
      else { const k = triggerAt(m.trig, at); if (k >= 0) since = at - m.trig[2 * k]; }
    }
    const cycles = (m.turned ? m.turned(at) - m.turned(at - since) + (m.phase || 0) / 360 : lfoCycles(m, since, sr)) + shift, cycle = Math.floor(cycles);
    return lfoHeight(m, cycles - cycle, cycle);
  }

  // Where a setting is along its range (0..1) and back; wide ones such as frequencies go by ratio.
  const along = (l, v) => (l.log ? Math.log(v / l.lo) / Math.log(l.hi / l.lo) : (v - l.lo) / (l.hi - l.lo || 1));
  const back = (l, u) => (l.log ? l.lo * (l.hi / l.lo) ** u : l.lo + (l.hi - l.lo) * u);

  // A signal stretched from the window `from`, [low, high], onto 0..1.
  const windowed = (from, u) => (from && from[1] !== from[0] ? Math.min(1, Math.max(0, (u - from[0]) / (from[1] - from[0]))) : u);
  // What one assignment adds: `offset` of the range, and `depth` more as its modulator rises.
  const partValue = (p, at, sr, voice) => ((p.offset || 0) + p.depth * windowed(p.from, sourceValue(p.src, at, sr, voice))) * lfoFade(p.src, at, sr, voice)
    * (p.src.gate ? onAt(p.src.gate, at, sr) : 1); // (a modulator switched on and off over the song)
  // A step sequencer on a setting: `values` (0..1) for `steps` steps, a note value each (`beats`) or
  // `rateHz` steps a second, sliding between them over `glide` ms.
  function seqAt(m, at, sr) {
    const n = Math.max(1, Math.round(m.steps || 8)), value = (k) => (m.values && m.values[((k % n) + n) % n]) ?? 0;
    const p = lfoCycles(m, at, sr), k = Math.floor(p);
    if (!m.glide) return value(k);
    const before = lfoCycles(m, at - (m.glide * sr) / 1000, sr);
    if (Math.floor(before) === k) return value(k);
    const t = Math.min(1, (p - k) / Math.max(1e-9, p - before));
    return value(k - 1) + (value(k) - value(k - 1)) * t;
  }
  // The samples at which it sends a trigger, over the first `total` of the song: each step that has one.
  function seqHits(m, total, sr) {
    if (m.mods && m.mods.length) { // its speed or steps may move: looked at as it goes
      const out = [];
      let last = null;
      for (let at = 0; at < total && out.length < 100000; at += 32) {
        const p = moved(m, at, sr), n = Math.max(1, Math.round(p.steps || 8)), k = Math.floor(lfoCycles(p, at, sr) + 1e-9);
        if (k !== last && (!p.trig || p.trig[((k % n) + n) % n])) out.push(at);
        last = k;
      }
      return out;
    }
    const n = Math.max(1, Math.round(m.steps || 8)), first = lfoCycles(m, 0, sr), per = lfoCycles(m, sr, sr) - first;
    const out = [];
    if (!(per > 0)) return out;
    for (let k = Math.ceil(first - 1e-9); out.length < 100000; k++) {
      const at = Math.round(((k - first) / per) * sr);
      if (at >= total) break;
      if (!m.trig || m.trig[((k % n) + n) % n]) out.push(Math.max(0, at));
    }
    return out;
  }
  // A modulator of an effect's setting, as it stands (0..1) before its window and way round.
  // What a node of each shape of a resonator bank listens to. A bell (or band) rings at its
  // frequency; shelves and cuts take one side of it; the comb, flange, phaser and vowel shapes are
  // the equalizer's, drawn deep.
  function bankSections(b, sr) {
    const freq = Math.max(10, Math.min(sr * 0.45, b.freq)), q = b.q || 1;
    if (b.type === 'bell' || b.type === 'bandpass') {
      const w = (2 * Math.PI * freq) / sr, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
      const one = [alpha / a0, 0, -alpha / a0, (-2 * Math.cos(w)) / a0, (1 - alpha) / a0];
      return Array.from({ length: Math.max(1, Math.round((b.slope || 12) / 12)) }, () => one);
    }
    const type = b.type === 'lowshelf' ? 'highcut' : b.type === 'highshelf' ? 'lowcut' : b.type;
    return eqSections({ ...b, type, freq, q, gain: /comb|flange|phaser|vowel|tilt/.test(type) ? 18 : 0 }, sr);
  }
  // The listening part of a bank: each node's filters and follower, a block at a time. `run` takes in
  // the ENV_BLOCK samples from `from` and gives back how loud each node now is (by node number; 0 for
  // one that is off, or not `only`). The bank's levels and the live curve on its graph both come from it.
  function bankDetector(sr, m, only) {
    const secs = ENV_BLOCK / sr;
    const up = 1 - Math.exp(-secs / Math.max(0.0001, m.attack / 1000)), down = 1 - Math.exp(-secs / Math.max(0.0005, m.release / 1000));
    const nodes = (m.bands || []).map((b, n) => (b.on === false || (only && n !== only - 1) ? null
      : { gain: 10 ** ((b.gain || 0) / 20), sections: bankSections(b, sr).map((c) => ({ c, z1: 0, z2: 0 })), held: 0 }));
    return {
      run: (channels, from) => nodes.map((node) => {
        if (!node) return 0;
        let peak = 0;
        for (let i = from, end = from + ENV_BLOCK; i < end; i++) {
          let v = i >= 0 && i < channels[0].length ? (channels[0][i] + channels[channels.length - 1][i]) / 2 : 0;
          for (const s of node.sections) {
            const y = s.c[0] * v + s.z1;
            s.z1 = s.c[1] * v - s.c[3] * y + s.z2;
            s.z2 = s.c[2] * v - s.c[4] * y;
            v = y;
          }
          if (Math.abs(v) > peak) peak = Math.abs(v);
        }
        peak *= node.gain;
        node.held += (peak - node.held) * (peak > node.held ? up : down);
        return node.held;
      }),
    };
  }
  // A bank listening to a recording, worked out ahead like a follower's levels (one value for each
  // ENV_BLOCK samples): the level of node `m.node`, or with 0 of whichever rings loudest.
  function bankLevels(channels, sr, offset, length, m) {
    const blocks = Math.ceil(length / ENV_BLOCK), out = new Float32Array(blocks);
    const detector = bankDetector(sr, m, m.node);
    for (let b = 0; b < blocks; b++) out[b] = Math.min(1, Math.max(0, ...detector.run(channels, b * ENV_BLOCK - offset)) * (m.amount ?? 4));
    return out;
  }
  const modSignal = (m, at, sr) => (m.mods && m.mods.length ? modSignal(moved(m, at, sr), at, sr) : m.kind === 'seq' ? seqAt(m, at, sr) : m.kind === 'env' || m.kind === 'resbank' || m.kind === 'physics' ? envAt(m, at) : m.kind === 'hits' ? hitAt(m, at, sr) : m.kind === 'pitch' || m.kind === 'vel' ? pitchAt(m, at, sr) : lfoAt(m, at, sr));
  // A setting with its assignments: `link` is { lo, hi, log, base, parts: [{ depth, src }] }. Each
  // adds `depth` of the whole range, times what its modulator says.
  function linkValue(link, base, at, sr, voice) {
    // (A macro whose knob or dot is modulated: `axis` of it, over the range the setting was given.)
    if (link.kind === 'macro') {
      let u = modValues(link.mods, at, sr, link, voice)[link.axis] ?? link[link.axis];
      if (link.invert) u = 1 - u;
      const v = link.lo + u * (link.hi - link.lo);
      return link.step ? Math.round(v / link.step) * link.step : v;
    }
    // An automation curve drawn for the setting says where it stands; modulators add to that.
    if (link.curve) {
      let u = entryAt({ points: link.curve, layers: link.layers, per: link.per, bpm: link.bpm }, at);
      if (link.span) u = link.span[0] + u * (link.span[1] - link.span[0]);
      base = back(link, u);
    }
    let add = 0;
    for (const p of link.parts) add += partValue(p, at, sr, voice);
    if (!add) return base;
    return back(link, Math.min(1, Math.max(0, along(link, Math.min(link.hi, Math.max(link.lo, base))) + add)));
  }

  function modValues(mods, at, sr, now, voice) {
    const out = {};
    for (let m of mods || []) {
      if (m.on === false) continue;
      if (m.kind === 'macro') { out[m.key] = linkValue(m, 0, at, sr, voice); continue; }
      // A band grouped with a modulated one moves as it does: its frequency and Q by ratio, its gain
      // by as many dB.
      if (m.kind === 'shift') {
        const v = modValues(m.mods, at, sr, m.of, voice)[m.key] ?? m.of[m.key], base = out[m.key] ?? (now && now[m.key]);
        out[m.key] = m.key === 'gain' ? base + v - m.of[m.key] : (base * v) / (m.of[m.key] || 1);
        continue;
      }
      if (m.kind === 'link') {
        out[m.key] = linkValue(m, out[m.key] ?? (now && now[m.key]) ?? m.base, at, sr, voice);
        continue;
      }
      if (m.kind === 'notes') {
        if (m.poly) { out[m.key] = notesAt(m, at); continue; }
        const ms = noteDelayAt(m, at);
        if (ms !== null) out[m.key] = Math.min(m.max, Math.max(m.min, ms));
        continue;
      }
      m = moved(m, at, sr, voice);
      let u = windowed(m.from, modSignal(m, at, sr));
      // The modulator's amplitude: its signal times a gain (an LFO about its middle, so it swings wider).
      if (m.amp !== undefined && m.amp !== 1) {
        const middle = m.kind === undefined || m.kind === 'lfo' ? 0.5 : 0;
        u = Math.max(0, Math.min(1, middle + (u - middle) * m.amp));
      }
      if (m.invert) u = 1 - u;
      let x = m.log && m.min > 0 && m.max > 0 ? m.min * (m.max / m.min) ** u : m.min + u * (m.max - m.min); // frequencies move by ratio
      // An LFO that fades, from the start of the song: faded out it leaves the setting where it was.
      if ((m.kind === undefined || m.kind === 'lfo') && hasFade(m)) {
        const g = fadeGain(m, at, sr), rest = out[m.key] ?? (now && now[m.key]) ?? (m.log && m.min > 0 ? Math.sqrt(m.min * m.max) : (m.min + m.max) / 2);
        if (g < 1) x = m.log && rest > 0 && x > 0 ? rest * (x / rest) ** g : rest + (x - rest) * g;
      }
      if (m.step && m.kind !== 'hits' && m.kind !== 'pitch' && m.kind !== 'vel') x = Math.round(x / m.step) * m.step; // (a fast move in steps would buzz)
      out[m.key] = Math.min(Math.max(m.min, m.max), Math.max(Math.min(m.min, m.max), x));
    }
    return out;
  }

  // ----------------------------------------------------------------- filters over a block
  // `sections` in a row over the first `n` numbers of `buf`, in place, carrying on from `memory`.
  // (A block at a time, because a function that hands a number back for every sample makes an object
  // of each one unless the engine happens to fold it into its caller: rubbish to be collected.)
  function filterBlock(sections, memory, buf, n) {
    for (let s = 0; s < sections.length; s++) {
      const q = sections[s], z = memory[s] || (memory[s] = new Float64Array(2));
      const b0 = q[0], b1 = q[1], b2 = q[2], a1 = q[3], a2 = q[4];
      let z1 = z[0], z2 = z[1];
      for (let i = 0; i < n; i++) {
        const x = buf[i], y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        buf[i] = y;
      }
      z[0] = z1;
      z[1] = z2;
    }
  }

  // ----------------------------------------------------------------- Trash (distortion)
  // Waveshapers: each takes the driven sample `x` and `style` (0 to 1, what it changes is its own
  // grit control), and may keep a little state `st` of its own.
  const clip1 = (x) => Math.max(-1, Math.min(1, x));
  // Each works over a block `b` of `n` driven samples, in place (see filterBlock for why).
  const TRASH = [
    ['Soft clip', (b, n, s) => { for (let i = 0; i < n; i++) b[i] = Math.tanh(b[i] * (1 + 2 * s)); }],
    ['Hard clip', (b, n, s) => { for (let i = 0; i < n; i++) b[i] = clip1(b[i]) * (1 - 0.3 * s); }],
    // lopsided: even harmonics
    ['Tube', (b, n, s) => { for (let i = 0; i < n; i++) { const x = b[i]; b[i] = x > 0 ? Math.tanh(x) : Math.tanh(x * (0.25 + 0.4 * (1 - s))) * (0.5 + 0.3 * (1 - s)); } }],
    ['Tape', (b, n, s) => { for (let i = 0; i < n; i++) b[i] = Math.atan(b[i] * (1 + s)) / (Math.PI / 2) * 1.15; }],
    ['Diode (Garage)', (b, n, s) => { for (let i = 0; i < n; i++) { const x = b[i]; b[i] = x > 0 ? 1 - Math.exp(-x) : -(1 - Math.exp(x * (1.2 + 2 * s))) * 0.8; } }],
    ['Fuzz', (b, n, s) => { for (let i = 0; i < n; i++) { const y = clip1(b[i] * 2 + 0.3 * s); b[i] = Math.sign(y) * y * y * 0.9 + y * 0.1; } }],
    ['Wavefolder', (b, n, s) => { for (let i = 0; i < n; i++) b[i] = Math.sin(b[i] * (1 + 2 * s) * (Math.PI / 2)); }],
    // spiky upper harmonics
    ['Cactus', (b, n, s) => { for (let i = 0; i < n; i++) { const c = clip1(b[i]); b[i] = (4 * c * c * c - 3 * c) * (0.5 + 0.5 * s) + c * (0.5 - 0.5 * s); } }],
    ['Rectifier', (b, n, s) => { for (let i = 0; i < n; i++) { const x = b[i]; b[i] = Math.tanh(x) * (1 - s) + Math.abs(Math.tanh(x)) * s; } }],
    ['Rusty bits (bitcrush)', (b, n, s) => { const l = 2 ** (2 + (1 - s) * 10); for (let i = 0; i < n; i++) b[i] = Math.round(clip1(b[i]) * l) / l; }],
    ['Radio contact (downsample)', (b, n, s, st) => {
      for (let i = 0; i < n; i++) {
        if (st.count-- <= 0) { st.held = clip1(b[i]); st.count = Math.floor(s * 30); }
        b[i] = st.held;
      }
    }],
    // The shape you draw: a table of CURVE_POINTS values for inputs from -1 to 1, read with a smooth
    // (cubic) curve between them; beyond either end it holds the end value.
    ['Custom (draw it)', (b, n, s, st) => { for (let i = 0; i < n; i++) b[i] = curveRead(st.curve, b[i]); }],
  ];
  const TRASH_CUSTOM = TRASH.length - 1, TRASH_POINTS = 33;
  function curveRead(table, x) {
    if (!table || table.length < 2) return clip1(x);
    const n = table.length, u = (clip1(x) + 1) * 0.5 * (n - 1), i = Math.min(n - 2, Math.floor(u)), f = u - i;
    const p0 = table[Math.max(0, i - 1)], p1 = table[i], p2 = table[i + 1], p3 = table[Math.min(n - 1, i + 2)];
    return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  }
  // The table for any shape at a style, to start drawing from.
  function trashCurve(shape, style = 0.5, points = TRASH_POINTS) {
    const shaper = TRASH[Math.max(0, Math.min(TRASH.length - 1, Math.round(shape)))][1], st = { held: 0, count: 0, curve: null };
    const one = new Float64Array(1);
    return Array.from({ length: points }, (_, i) => {
      one[0] = -1 + (2 * i) / (points - 1);
      shaper(one, 1, style, st);
      const y = one[0];
      return Math.max(-1.5, Math.min(1.5, Number.isFinite(y) ? Math.round(y * 1000) / 1000 : 0));
    });
  }

  // Trash: drive into a waveshaper, tilt (which side gets pushed harder: the tilt is put on before
  // the shaper and taken off after it), an output low-pass with a Scream resonance, and auto gain.
  // The shaper runs at 4 times the sample rate so its harmonics don't fold back. Made to be fed a
  // block at a time (the live player does) and to glide when a setting moves.
  function trashStream(sr) {
    const OS = 4, osr = sr * OS;
    const bank = () => [[], []]; // filter memory for the two channels
    const pre = bank(), post = bank(), over = bank(), out = bank();
    const shapeState = [{ held: 0, count: 0 }, { held: 0, count: 0 }];
    const last = new Float64Array(2); // the previous input sample, for the upsampling
    const energy = new Float64Array([1e-6, 1e-6]); // of the dry and the wet sound, for the auto gain
    const was = new Float64Array(3); // drive, mix and outDb at the end of the last block
    let curve = null; // the drawn shape
    let madeTilt = null, madeCut = null, madeScream = null, started = false, tiltUp = [], tiltDown = [], lowpass = [], limit = [];
    const average = 1 - Math.exp(-1 / (sr * 0.1));
    // The work of one block: the tilted input, four times as many samples through the shaper, and
    // the result at the song's rate. Kept from block to block.
    let room = 0, tilted = null, over4 = null, low = null;
    const make = (n) => {
      room = n;
      tilted = [new Float64Array(n), new Float64Array(n)];
      over4 = new Float64Array(n * OS);
      low = [new Float64Array(n), new Float64Array(n)];
    };
    return {
      process(p, left, right, out2) {
        const { shape = 0, drive = 12, style = 0.5, tilt = 0, cutoff = 20000, scream = 0, mix = 1, outDb = 0, auto = 1 } = p;
        if (tilt !== madeTilt || cutoff !== madeCut || scream !== madeScream) {
          madeTilt = tilt; madeCut = cutoff; madeScream = scream;
          tiltUp = tilt ? eqSections({ type: 'tilt', freq: 1000, gain: tilt }, sr) : [];
          tiltDown = tilt ? eqSections({ type: 'tilt', freq: 1000, gain: -tilt }, sr) : [];
          lowpass = cutoff < 19900 ? eqSections({ type: 'highcut', freq: Math.min(cutoff, sr * 0.45), slope: 12, q: 0.71 + 24 * scream * scream }, sr) : [];
          limit = eqSections({ type: 'highcut', freq: sr * 0.42, slope: 24, q: 0.71 }, osr);
        }
        const n = left.length, shaper = (TRASH[Math.max(0, Math.min(TRASH.length - 1, Math.round(shape)))] || TRASH[0])[1];
        const drive0 = started ? was[0] : drive, mix0 = started ? was[1] : mix, out0 = started ? was[2] : outDb;
        shapeState[0].curve = shapeState[1].curve = p.curve || null;
        const result = out2 || [new Float32Array(n), new Float32Array(n)];
        if (n > room) make(n);
        for (let c = 0; c < 2; c++) {
          const input = c ? right : left, x = tilted[c], y = low[c];
          for (let i = 0; i < n; i++) x[i] = input[i];
          filterBlock(tiltUp, pre[c], x, n);
          let before = last[c];
          for (let i = 0; i < n; i++) {
            const t = (i + 1) / n, gain = 10 ** ((drive0 + (drive - drive0) * t) / 20), now = x[i];
            for (let k = 1; k <= OS; k++) over4[i * OS + k - 1] = (before + (now - before) * (k / OS)) * gain;
            before = now;
          }
          last[c] = before;
          shaper(over4, n * OS, style, shapeState[c]);
          filterBlock(limit, over[c], over4, n * OS);
          for (let i = 0; i < n; i++) y[i] = over4[i * OS + OS - 1]; // only the last of the four is kept
          filterBlock(tiltDown, post[c], y, n);
          filterBlock(lowpass, out[c], y, n);
        }
        let dryE = energy[0], wetE = energy[1];
        for (let i = 0; i < n; i++) {
          const t = (i + 1) / n, wet = mix0 + (mix - mix0) * t, level = 10 ** ((out0 + (outDb - out0) * t) / 20);
          for (let c = 0; c < 2; c++) {
            const dry = c ? right[i] : left[i];
            let v = low[c][i];
            // Auto gain: the wet sound is brought to the level of the dry, on average.
            dryE += (dry * dry - dryE) * average;
            wetE += (v * v - wetE) * average;
            if (auto) v *= Math.min(30, Math.max(0.03, Math.sqrt((dryE + 1e-9) / (wetE + 1e-9))));
            result[c][i] = (dry * (1 - wet) + v * wet) * level;
          }
        }
        energy[0] = dryE; energy[1] = wetE;
        was[0] = drive; was[1] = mix; was[2] = outDb;
        started = true;
        return result;
      },
    };
  }
  function trashFx(track, sr, p = {}) {
    const left = track[0], right = track[Math.min(1, track.length - 1)];
    const out = trashStream(sr).process(p, left, right);
    return track.length > 1 ? out : [out[0]];
  }

  // Harmonic distortion you steer, made in the spectrum. Every peak between `lowHz` and `highHz` is
  // found in each frame of the sound (where exactly it sits, how loud, what phase), and for each
  // harmonic that is switched on a new peak is built at 2, 3, 4... times the frequency, with the
  // phase multiplied the same way, which is exactly the sound's own harmonic. `levels` (2nd to 8th,
  // each 0 to 1) say how much of each comes through. They follow the source's loudness, sit
  // `amountDb` below it, and are added to the untouched sound.
  // The new harmonics of one frame of sound, ready to be windowed and added in, or null if the
  // frame has none. The export and the player both work from this.
  function harmonicMaker(sr, { lowHz = 100, highHz = 2000, levels: mix = [1, 0.5, 0, 0, 0, 0, 0], amountDb = -12 } = {}) {
    const gain = 10 ** (amountDb / 20), half = SIZE / 2;
    // The spectrum of a Hann-windowed sine, in bins away from its centre (1 at the centre, 0.5 a bin out).
    const lobe = (d) => {
      const a = Math.abs(d);
      if (a < 1e-9) return 1;
      if (Math.abs(a - 1) < 1e-9) return 0.5;
      return Math.sin(Math.PI * d) / (Math.PI * d) / (1 - d * d);
    };
    const skew = (SIZE - 1) / SIZE; // how a window starting at sample 0 turns the phase of the bins around a peak
    const lo = Math.max(2, Math.floor((lowHz * SIZE) / sr)), hi = Math.min(half - 2, Math.ceil((highHz * SIZE) / sr));
    const limit = Math.min(19000, sr * 0.45) * SIZE / sr;
    return ({ re, im }) => {
    const mag = new Float64Array(half + 1);
    let top = 0;
    for (let k = lo - 1; k <= hi + 1; k++) { mag[k] = Math.hypot(re[k], im[k]); top = Math.max(top, mag[k]); }
    const nre = new Float64Array(SIZE), nim = new Float64Array(SIZE);
    let any = false;
    for (let k = lo; k <= hi; k++) {
      if (!(mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) || mag[k] < top * 1e-3 || mag[k] < 1e-7) continue;
      // Where the peak really sits between the bins, how loud it is, and its phase at the frame's start.
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(mag[k]), c = Math.log(mag[k + 1] + 1e-12), curve = a - 2 * b + c;
      const delta = curve ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / curve)) : 0;
      const exact = k + delta, d0 = k - exact;
      const amp = (4 * mag[k]) / (SIZE * lobe(d0));
      const theta = Math.atan2(im[k], re[k]) + Math.PI * d0 * skew;
      for (let n = 2; n <= 8; n++) {
        const level = mix[n - 2];
        if (!level || exact * n > limit) continue;
        const q = exact * n, phase = theta * n, size = (SIZE / 4) * amp * level * gain;
        for (let m = Math.max(1, Math.floor(q) - 2); m <= Math.min(half - 1, Math.ceil(q) + 2); m++) {
          const d = m - q, v = size * lobe(d), ph = phase - Math.PI * d * skew;
          nre[m] += v * Math.cos(ph);
          nim[m] += v * Math.sin(ph);
          any = true;
        }
      }
    }
    if (!any) return null;
    for (let m = 1; m < half; m++) { nre[SIZE - m] = nre[m]; nim[SIZE - m] = -nim[m]; }
    fft(nre, nim, true);
    return nre;
    };
  }

  function harmonicsOf(track, sr, { lowHz = 100, highHz = 2000, levels: mix = [1, 0.5, 0, 0, 0, 0, 0], amountDb = -12 } = {}) {
    if (!mix.some((v) => v > 0)) return track.map((ch) => Float32Array.from(ch));
    const make = harmonicMaker(sr, { lowHz, highHz, levels: mix, amountDb });
    return track.map((ch) => {
      const out = new Float64Array(ch.length), weight = new Float32Array(ch.length);
      for (let start = HOP - SIZE; start < ch.length; start += HOP) {
        const nre = make(frame(ch, start));
        if (!nre) continue;
        for (let i = Math.max(0, -start); i < SIZE && start + i < ch.length; i++) out[start + i] += nre[i] * hann[i];
      }
      for (let i = 0; i < ch.length; i++) weight[i] = 0;
      for (let start = HOP - SIZE; start < ch.length; start += HOP) for (let i = Math.max(0, -start); i < SIZE && start + i < ch.length; i++) weight[start + i] += hann[i] * hann[i];
      return Float32Array.from(ch, (v, i) => v + out[i] / (weight[i] || 1));
    });
  }

  // New sound for one band: { add: 'harmonics' | 'noise' | 'tone', freq, q, gain,
  // follow: 'sound' | 'hits', tail }. `gain` is its level against what's already playing.
  function generate(x, sr, band, onsets) {
    const n = x.length;
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    const out = new Float32Array(n);
    if (!peak) return out;

    // How loud it is at each moment: tracking the sound, or a fresh decay at every hit.
    const env = new Float32Array(n);
    if (band.follow === 'hits') {
      const tail = Math.max(1, ((band.tail || 120) / 1000) * sr);
      for (const o of onsets) {
        let top = 0;
        for (let i = o; i < Math.min(n, o + 0.03 * sr); i++) top = Math.max(top, Math.abs(x[i]));
        for (let i = o; i < Math.min(n, o + tail); i++) {
          const fade = Math.min(1, (i - o) / (0.001 * sr)) * Math.exp((-4 * (i - o)) / tail) * Math.min(1, (o + tail - i) / (0.005 * sr));
          env[i] = Math.max(env[i], top * fade);
        }
      }
    } else {
      const up = Math.exp(-1 / (0.001 * sr)), down = Math.exp(-1 / (0.04 * sr));
      let level = 0;
      for (let i = 0; i < n; i++) {
        const v = Math.abs(x[i]);
        level = v + (level - v) * (v > level ? up : down);
        env[i] = level;
      }
    }

    // The band's own range, as a filter for the new sound.
    const range = band.type === 'lowcut' || band.type === 'highshelf' ? biquad('lowcut', band.freq, 0.71, 0, sr)
      : band.type === 'highcut' || band.type === 'lowshelf' ? biquad('highcut', band.freq, 0.71, 0, sr)
        : biquad('bandpass', band.freq, band.q, 0, sr);

    if (band.add === 'tone') {
      for (let i = 0; i < n; i++) out[i] = Math.sin((TAU * band.freq * i) / sr);
    } else {
      if (band.add === 'noise') {
        let seed = 424243;
        for (let i = 0; i < n; i++) out[i] = ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
      } else {
        // Harmonics: distort what lies below the band, which creates tones above it.
        const low = runSections(Float32Array.from(x), [biquad('highcut', band.freq * 0.75, 0.71, 0, sr),
          biquad('highcut', band.freq * 0.75, 0.71, 0, sr)]);
        let top = 0;
        for (const v of low) top = Math.max(top, Math.abs(v));
        for (let i = 0; i < n; i++) {
          const v = low[i] / (top || 1);
          out[i] = Math.tanh(4 * v) + v * Math.abs(v) + Math.abs(v);
        }
      }
      runSections(out, [range, range]);
    }

    // Even out the raw sound's loudness, then give it the envelope.
    let sum = 0;
    for (const v of out) sum += v * v;
    // Raw peaks sit near 1, so the gain reads as dB below the level being followed.
    const scale = (0.35 / (Math.sqrt(sum / n) || 1)) * 10 ** (band.gain / 20);
    // Harmonics already rise and fall with the sound, so only 'at hits' shapes them again.
    const shaped = band.add !== 'harmonics' || band.follow === 'hits';
    if (!shaped) {
      let power = 0;
      for (const v of x) power += v * v;
      const match = scale * Math.sqrt(power / n) / 0.35;
      for (let i = 0; i < n; i++) out[i] *= match;
    } else {
      for (let i = 0; i < n; i++) out[i] *= scale * env[i];
    }
    return out;
  }

  // The level of the raw noise (or tone) a band adds, before it is scaled: the export measures it
  // over the whole recording. Noise has to be made to be measured, so it comes in steps: each
  // call does `count` samples more and gives the level so far.
  function addedLevel(sr, band, length) {
    if (band.add === 'tone') {
      const w = (TAU * band.freq) / sr, s = Math.sin(w);
      const sum = Math.abs(s) < 1e-12 ? 0 : length / 2 - (Math.sin(length * w) * Math.cos((length - 1) * w)) / (2 * s);
      return () => ({ rms: Math.sqrt(Math.max(0, sum) / length) || 1, done: true });
    }
    const source = addedNoise(sr, band), block = new Float32Array(4096);
    let at = 0, sum = 0;
    return (count) => {
      for (const to = Math.min(length, at + count); at < to; at += block.length) {
        const part = block.subarray(0, Math.min(block.length, length - at));
        source(part);
        for (const v of part) sum += v * v;
      }
      return { rms: Math.sqrt(sum / Math.min(at, length)) || 1, done: at >= length };
    };
  }
  function rangeOf(sr, band) {
    return band.type === 'lowcut' || band.type === 'highshelf' ? biquad('lowcut', band.freq, 0.71, 0, sr)
      : band.type === 'highcut' || band.type === 'lowshelf' ? biquad('highcut', band.freq, 0.71, 0, sr)
        : biquad('bandpass', band.freq, band.q, 0, sr);
  }
  // The export's noise, through the band's range, from sample `from` on: each call fills a block.
  function addedNoise(sr, band, from = 0) {
    const M = 2147483647, warm = Math.min(from, 1 << 14), range = rangeOf(sr, band);
    let seed = 424243, turn = 48271n, power = BigInt(from - warm);
    for (let value = BigInt(seed); ; turn = (turn * turn) % BigInt(M), power >>= 1n) {
      if (power === 0n) { seed = Number(value); break; }
      if (power & 1n) value = (value * turn) % BigInt(M);
    }
    const state = [[0, 0], [0, 0]], [b0, b1, b2, a1, a2] = range;
    const fill = (out) => {
      for (let i = 0; i < out.length; i++) out[i] = ((seed = (seed * 48271) % M) / M) * 2 - 1;
      for (const z of state) {
        for (let i = 0; i < out.length; i++) {
          const v = out[i], y = b0 * v + z[0];
          z[0] = b1 * v - a1 * y + z[1];
          z[1] = b2 * v - a2 * y;
          out[i] = y;
        }
      }
    };
    if (warm) fill(new Float32Array(warm));
    return fill;
  }

  // A band's added tone or noise for the player, as `generate` makes it (added harmonics are
  // shaped by the loudest the whole recording gets, so they can't be made as it plays). Only the
  // new sound comes out; `x` is what the equalizer is fed. See transientRun for the arguments.
  function addedRun(sr, { band, length, rms }) {
    const atHits = band.follow === 'hits', tail = Math.max(1, ((band.tail || 120) / 1000) * sr);
    const look = Math.ceil(0.03 * sr);
    const level = rms === undefined ? addedLevel(sr, band, length)(length).rms : rms;
    const scale = (0.35 / level) * 10 ** (band.gain / 20);
    const up = Math.exp(-1 / (0.001 * sr)), down = Math.exp(-1 / (0.04 * sr));
    return {
      past: atHits ? Math.ceil(tail) : 1 << 14,
      ahead: atHits ? look : 0,
      block(x, at, from, count, hits, total, state) {
        const env = new Float32Array(count), out = new Float32Array(count);
        const dry = (i) => Math.fround(((x[0][at + i - from] || 0) + (x[1][at + i - from] || 0)) / 2);
        if (atHits) {
          const tops = state.tops || (state.tops = new Map());
          for (const o of hits) {
            if (o >= from + count) break;
            if (o + tail <= from) { tops.delete(o); continue; }
            let top = tops.get(o);
            if (top === undefined) {
              top = 0;
              for (let i = o; i < Math.min(length, o + 0.03 * sr); i++) top = Math.max(top, Math.abs(dry(i)));
              tops.set(o, top);
            }
            for (let i = Math.max(o, from), stop = Math.min(length, o + tail, from + count); i < stop; i++) {
              const fade = Math.min(1, (i - o) / (0.001 * sr)) * Math.exp((-4 * (i - o)) / tail) * Math.min(1, (o + tail - i) / (0.005 * sr));
              env[i - from] = Math.max(env[i - from], top * fade);
            }
          }
        } else {
          let held = state.held || 0;
          for (let i = 0; i < count; i++) {
            const v = Math.abs(dry(from + i));
            held = v + (held - v) * (v > held ? up : down);
            env[i] = held;
          }
          state.held = held;
        }
        if (band.add === 'tone') {
          for (let i = 0; i < count; i++) out[i] = Math.sin((TAU * band.freq * (from + i)) / sr);
        } else if (from >= 0) {
          if (state.next !== from) state.noise = addedNoise(sr, band, from);
          state.noise(out);
          state.next = from + count;
        }
        for (let i = 0; i < count; i++) out[i] *= scale * env[i];
        return [out, out.slice()];
      },
    };
  }

  // A band whose frequency, gain or Q is moved by modulators (`band.mods`), and what it is at sample `at`.
  const isModulated = (b) => !!b.mods && b.mods.some((m) => m.on !== false);
  const bandAt = (b, at, sr) => (isModulated(b) ? { ...b, ...modValues(b.mods, at, sr, b) } : b);
  // Filters some of which move: used by the player and the export alike, so they agree sample for
  // sample. The filters are worked out every EQ_STEP samples of the song, and their numbers run in a
  // straight line from one to the next, so there are no steps to hear.
  const EQ_STEP = 32, EQ_UNITY = [1, 0, 0, 0, 0];
  function eqRunner(sr) {
    let bands = [], k = null, from = null, to = null;
    const memory = [[], []];
    const coefficients = (at) => bands.flatMap((b) => eqSections(bandAt(b, at, sr), sr));
    return {
      set(list) { bands = list; k = null; }, // (a change made by hand is run up to as well)
      // `n` samples from `start` of each channel, in place; `pos` is where the first is in the song.
      process(channels, start, n, pos) {
        for (let i = 0; i < n;) {
          const p = pos + i, g = Math.floor(p / EQ_STEP);
          if (g !== k) {
            from = to && (k === null || k === g - 1) ? to : coefficients(g * EQ_STEP);
            to = coefficients((g + 1) * EQ_STEP);
            k = g;
          }
          const m = Math.min(n - i, (g + 1) * EQ_STEP - p), count = Math.max(from.length, to.length);
          for (let s = 0; s < count; s++) {
            const a = from[s] || EQ_UNITY, b = to[s] || EQ_UNITY;
            for (let c = 0; c < channels.length; c++) {
              const ch = channels[c], z = memory[c][s] || (memory[c][s] = new Float64Array(2));
              let z1 = z[0], z2 = z[1];
              for (let j = 0; j < m; j++) {
                const t = (p + j - g * EQ_STEP + 1) / EQ_STEP, x = ch[start + i + j];
                const y = (a[0] + (b[0] - a[0]) * t) * x + z1;
                z1 = (a[1] + (b[1] - a[1]) * t) * x - (a[3] + (b[3] - a[3]) * t) * y + z2;
                z2 = (a[2] + (b[2] - a[2]) * t) * x - (a[4] + (b[4] - a[4]) * t) * y;
                ch[start + i + j] = y;
              }
              z[0] = z1;
              z[1] = z2;
            }
          }
          i += m;
        }
      },
    };
  }
  function applyEq(track, sr, bands, { linear = false, onsets = [] } = {}) {
    const active = bands.filter((b) => b.on !== false && !(b.add && b.add !== 'off'));
    const added = bands.filter((b) => b.on !== false && b.add && b.add !== 'off');
    let out = track.map((ch) => Float32Array.from(ch));
    let still = active.filter((b) => !b.spectral);
    // (A band that moves can't be part of the one long linear-phase filter: it is worked after it.)
    const fixed = linear ? still.filter((b) => !isModulated(b)) : [];
    if (fixed.length) {
      const fir = linearPhaseFir(fixed, sr);
      out = out.map((ch) => convolve(ch, fir));
      still = still.filter(isModulated);
    }
    const plain = still.filter((b) => !isDynamic(b));
    if (plain.some(isModulated)) {
      const runner = eqRunner(sr);
      runner.set(plain);
      runner.process(out, 0, out[0].length, 0);
      still = [];
    }
    for (const band of still) {
      if (isDynamic(band)) continue;
      for (const [b0, b1, b2, a1, a2] of eqSections(band, sr)) {
        for (const ch of out) {
          let z1 = 0, z2 = 0;
          for (let i = 0; i < ch.length; i++) {
            const x = ch[i], y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            ch[i] = y;
          }
        }
      }
    }
    for (const band of active.filter(isDynamic)) out = dynamicEq(out, sr, band);
    const spectral = active.filter((b) => b.spectral && !isDistort(b) && !isHit(b) && (spectralActs(b) || isModulated(b)));
    if (spectral.length) out = spectralEq(out, sr, spectral);
    const struck = active.filter((b) => isHit(b) && (spectralActs(b) || isModulated(b)));
    if (struck.length) out = hitEq(out, sr, struck);
    for (const band of active.filter(isDistort)) out = distortTones(out, sr, band);
    // New sound is made from the input and laid on top, the same in every channel.
    if (added.length) {
      const dry = mono(track);
      for (const band of added) {
        const extra = generate(dry, sr, band, onsets);
        for (const ch of out) for (let i = 0; i < ch.length; i++) ch[i] += extra[i];
      }
    }
    return out;
  }

  // One moment, for the display: levels before and after, and the line.
  function spectrumAt(track, sr, at, options = {}) {
    const before = levels(track.map((ch) => frame(ch, Math.round(at) - SIZE / 4)));
    const ceiling = ceilingCurve(sr, options);
    const held = holdBack(before, ceiling, options);
    const after = before.map((v, k) => v + (options.driveDb || 0) - held[k]);
    return { before, after, ceiling, binHz: sr / SIZE };
  }

  // ----------------------------------------------------------------- beat grid

  // A steady beat that the hits fall around: { bpm, offset } with `offset` in seconds.
  function estimateGrid(onsets, sr) {
    if (onsets.length < 3) return null;
    const gaps = onsets.slice(1).map((o, i) => (o - onsets[i]) / sr).sort((a, b) => a - b);
    let beat = gaps[Math.floor(gaps.length / 2)];
    while (60 / beat > 180) beat *= 2;
    while (60 / beat < 70) beat /= 2;
    // Where in the beat the hits usually fall, as a signed distance from the first hit's phase.
    const first = onsets[0] / sr;
    const phases = onsets.map((o) => { const d = ((o / sr - first) / beat) % 1; return (d > 0.5 ? d - 1 : d < -0.5 ? d + 1 : d) * beat; }).sort((a, b) => a - b);
    let offset = (first + phases[Math.floor(phases.length / 2)]) % beat;
    if (offset < 0) offset += beat;
    return { bpm: Math.round((60 / beat) * 10) / 10, offset: Math.round(offset * 1000) / 1000 };
  }

  // Move each hit onto its nearest beat, `strength` of the way (0 to 1). The attack of each hit
  // is moved whole; the sound between one hit and the next is lengthened or shortened, without
  // changing its pitch, so everything stays joined. Returns the audio and where the hits now are.
  function quantize(track, sr, onsets, grid, strength = 1) {
    const n = onsets.length, len = track[0].length;
    if (!n || !strength || !(grid.bpm > 0)) return { track: track.map((ch) => Float32Array.from(ch)), onsets: onsets.slice() };
    const beat = (60 / grid.bpm) * sr, first = grid.offset * sr;
    const limit = 0.45 * beat;
    const delta = onsets.map((o) => {
      const target = first + Math.round((o - first) / beat) * beat;
      return Math.round(Math.max(-limit, Math.min(limit, target - o)) * strength);
    });
    const lead = Math.round(0.015 * sr), head = Math.round(0.06 * sr), fade = Math.round(0.008 * sr);
    const cut = onsets.map((o) => Math.max(0, o - lead));
    for (let k = 1; k < n; k++) cut[k] = Math.max(cut[k], cut[k - 1] + 1);
    cut.push(len);
    const shift = delta.concat([0]);
    const out = track.map(() => new Float32Array(len));
    // Copy `src` (with a fade at each end) so that it starts at `at`.
    const lay = (c, src, at) => {
      for (let i = 0; i < src.length; i++) {
        const t = at + i;
        if (t < 0 || t >= len) continue;
        const g = Math.min(1, i / fade, (src.length - i) / fade);
        out[c][t] += src[i] * g;
      }
    };
    track.forEach((ch, c) => {
      // Before the first hit.
      if (cut[0] > 0) {
        const factor = (cut[0] + shift[0]) / cut[0];
        lay(c, stretch(ch.subarray(0, cut[0] + fade), factor, sr), 0);
      }
      for (let k = 0; k < n; k++) {
        const span = cut[k + 1] - cut[k];
        const headEnd = cut[k] + Math.min(lead + head, span >> 1);
        lay(c, ch.subarray(cut[k], Math.min(len, headEnd + fade)), cut[k] + shift[k]);
        const dstLen = cut[k + 1] + shift[k + 1] - (headEnd + shift[k]);
        if (headEnd >= cut[k + 1] || dstLen < 16) continue;
        const factor = dstLen / (cut[k + 1] - headEnd);
        lay(c, stretch(ch.subarray(headEnd, Math.min(len, cut[k + 1] + fade)), factor, sr), headEnd + shift[k]);
      }
    });
    return { track: out, onsets: onsets.map((o, i) => o + delta[i]) };
  }

  // ---------------------------------------------------- band frequency shifter

  // Moves only what lies between `lowHz` and `highHz` up or down by `shiftHz`; the rest is untouched.
  // Unlike an analogue shifter, whose oscillator runs free, the phase comes from each sample's place
  // in the recording, so the same sound always comes out the same.
  const SHIFT = { SIZE: 8192, TAPS: 4097, HALF: 2048, BLOCK: 4096 };
  const shiftKept = new Map();
  // A filter that passes the band and keeps only its positive frequencies, as a spectrum.
  // Tones picked out to be repitched: `hz` is where one is in the original, `move` how far it goes on
  // top of the shift everything else gets.
  const shiftTones = ({ tones }) => (tones || []).filter((t) => t.move);
  function shiftKernel(sr, lowHz, highHz, tones) {
    const moved = shiftTones({ tones }).sort((a, b) => a.hz - b.hz);
    if (moved.length) {
      const bottom = Math.min(lowHz, highHz), top = Math.max(lowHz, highHz);
      const around = [];
      moved.forEach((tone, i) => {
        // A narrow band round the tone, stopping half way to the next one picked out.
        const half = Math.max(40, tone.hz * 0.025);
        const from = Math.max(bottom, tone.hz - half, i ? (moved[i - 1].hz + tone.hz) / 2 : 0);
        const to = Math.min(top, tone.hz + half, i < moved.length - 1 ? (moved[i + 1].hz + tone.hz) / 2 : Infinity);
        if (to > from) around.push({ ...shiftKernel(sr, from, to), move: tone.move });
      });
      return { ...shiftKernel(sr, lowHz, highHz), tones: around };
    }
    const low = Math.max(0, Math.min(lowHz, highHz)), high = Math.min(sr / 2, Math.max(lowHz, highHz));
    const key = `${sr} ${low} ${high}`;
    let kernel = shiftKept.get(key);
    if (!kernel) {
      const re = new Float64Array(SHIFT.SIZE), im = new Float64Array(SHIFT.SIZE);
      const cut = (high - low) / 2, middle = (high + low) / 2;
      for (let k = 0; k < SHIFT.TAPS; k++) {
        const d = k - SHIFT.HALF, x = (TAU * k) / (SHIFT.TAPS - 1);
        const window = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
        const gain = 2 * window * (d ? Math.sin((TAU * cut * d) / sr) / (Math.PI * d) : (2 * cut) / sr);
        re[k] = gain * Math.cos((TAU * middle * d) / sr);
        im[k] = gain * Math.sin((TAU * middle * d) / sr);
      }
      fft(re, im);
      if (shiftKept.size > 48) shiftKept.delete(shiftKept.keys().next().value);
      shiftKept.set(key, (kernel = { re, im }));
    }
    return kernel;
  }

  // One block: `input` is SIZE samples; the BLOCK samples starting HALF in come out, shifted. `at`
  // gives the place in the recording of each of them.
  // With `only`, just the moved tones come out, without the rest of the sound.
  function shiftStep(input, out, at, kernel, shiftHz, sr, only = false) {
    const re = Float64Array.from(input), im = new Float64Array(SHIFT.SIZE);
    fft(re, im);
    const through = (filter) => {
      const r = new Float64Array(SHIFT.SIZE), m = new Float64Array(SHIFT.SIZE);
      for (let k = 0; k < SHIFT.SIZE; k++) {
        r[k] = re[k] * filter.re[k] - im[k] * filter.im[k];
        m[k] = re[k] * filter.im[k] + im[k] * filter.re[k];
      }
      fft(r, m, true);
      return [r, m];
    };
    const turned = (r, m, i, by) => {
      const turn = TAU * (((by * at(i)) / sr) % 1), j = SHIFT.TAPS - 1 + i;
      return r[j] * Math.cos(turn) - m[j] * Math.sin(turn);
    };
    const [r, m] = through(kernel);
    for (let i = 0; i < out.length; i++) {
      out[i] = (only ? 0 : input[SHIFT.HALF + i] - r[SHIFT.TAPS - 1 + i]) + turned(r, m, i, shiftHz);
    }
    // Each repitched tone: taken back out of the lot and put where it was asked to go.
    for (const tone of kernel.tones || []) {
      const [a, b] = through(tone);
      for (let i = 0; i < out.length; i++) out[i] += turned(a, b, i, shiftHz + tone.move) - turned(a, b, i, shiftHz);
    }
  }

  // The whole shift: the coarse setting and the fine one added together.
  const shiftOf = ({ shiftHz = 0, fineHz = 0 }) => shiftHz + fineHz;
  function freqShift(track, sr, params, only = false) {
    const { lowHz = 200, highHz = 2000 } = params, shiftHz = shiftOf(params);
    if (!shiftHz && !shiftTones(params).length) return track.map((ch) => (only ? new Float32Array(ch.length) : Float32Array.from(ch)));
    const kernel = shiftKernel(sr, lowHz, highHz, params.tones);
    return track.map((ch) => {
      const out = new Float32Array(ch.length), input = new Float32Array(SHIFT.SIZE), made = new Float32Array(SHIFT.BLOCK);
      for (let start = 0; start < ch.length; start += SHIFT.BLOCK) {
        for (let i = 0; i < SHIFT.SIZE; i++) input[i] = ch[start - SHIFT.HALF + i] || 0;
        shiftStep(input, made, (i) => start + i, kernel, shiftHz, sr, only);
        out.set(made.subarray(0, Math.min(SHIFT.BLOCK, ch.length - start)), start);
      }
      return out;
    });
  }

  // ------------------------------------------------------------------- ducking

  // Where a track (the trigger) calls for the others to be turned down, as [from, to] in samples.
  // `transient`: at each of its hits. `useThreshold`: while it is louder than the threshold. With both,
  // at the hits that reach the threshold. Each reaches `beforeMs` earlier and `afterMs` later.
  const duckKept = new WeakMap(); // a recording's hits and levels, found once
  const DUCK_BLOCK = 128;
  function duckRegions(track, sr, { transient = true, useThreshold = true, thresholdDb = -30, beforeMs = 5, afterMs = 150 }) {
    let kept = duckKept.get(track);
    if (!kept) {
      const peaks = new Float32Array(Math.ceil(track[0].length / DUCK_BLOCK));
      for (const ch of track) {
        for (let i = 0; i < ch.length; i++) {
          const v = Math.abs(ch[i]), k = (i / DUCK_BLOCK) | 0;
          if (v > peaks[k]) peaks[k] = v;
        }
      }
      duckKept.set(track, (kept = { peaks, onsets: null }));
    }
    const { peaks } = kept, level = useThreshold ? 10 ** (thresholdDb / 20) : 0;
    const before = Math.round((beforeMs / 1000) * sr), after = Math.round((afterMs / 1000) * sr);
    const regions = [];
    const add = (from, to) => {
      const last = regions[regions.length - 1];
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else regions.push([from, to]);
    };
    if (transient) {
      if (!kept.onsets) kept.onsets = detectOnsets(mono(track), sr);
      const reach = Math.ceil((0.03 * sr) / DUCK_BLOCK); // a hit's peak comes within 30 ms
      for (const onset of kept.onsets) {
        const k = (onset / DUCK_BLOCK) | 0;
        let top = 0;
        for (let j = k; j <= k + reach && j < peaks.length; j++) top = Math.max(top, peaks[j]);
        if (top >= level) add(onset - before, onset + after);
      }
    } else if (useThreshold) {
      for (let k = 0; k < peaks.length; k++) {
        if (peaks[k] >= level) add(k * DUCK_BLOCK - before, (k + 1) * DUCK_BLOCK + after);
      }
    }
    return regions;
  }

  // Turn down a block that starts at sample `from`. Each duck is { regions, amountDb, fadeInMs, fadeOutMs,
  // band }: it goes down over the fade-in before a region and comes back over the fade-out after it. With a `band` ({ freqHz, widthOct }) only that part of
  // the sound is turned down: the whole amount at its centre, the rest left alone. Give the same
  // `states` for blocks that follow on from each other.
  function duckBlock(channels, from, ducks, sr, states = []) {
    const n = channels[0].length;
    ducks.forEach(({ regions, amountDb, fadeInMs, fadeOutMs, band }, d) => {
      const low = 10 ** (-amountDb / 20);
      const lead = Math.max(1, Math.round((fadeInMs / 1000) * sr)), tail = Math.max(1, Math.round((fadeOutMs / 1000) * sr));
      let a = 0, b = regions.length; // the first region that hasn't finished fading out
      while (a < b) {
        const m = (a + b) >> 1;
        if (regions[m][1] + tail <= from) a = m + 1; else b = m;
      }
      const near = a < regions.length && regions[a][0] - lead < from + n;
      if (!near && !band) return;
      // The band's filter runs all the time, so it has settled by the time it is wanted.
      let part = null;
      if (band) {
        const q = 1 / (2 * Math.sinh((Math.LN2 / 2) * band.widthOct));
        const [b0, b1, b2, a1, a2] = biquad('bandpass', band.freqHz, q, 0, sr);
        part = channels.map((ch, c) => {
          const key = `${d} ${c}`, z = states[key] || (states[key] = [0, 0]);
          let [z1, z2] = z;
          const out = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            const x = ch[i], y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            out[i] = y;
          }
          z[0] = z1;
          z[1] = z2;
          return out;
        });
        if (!near) return;
      }
      const gain = new Float32Array(n).fill(1);
      for (; a < regions.length && regions[a][0] - lead < from + n; a++) {
        const [start, end] = regions[a];
        for (let i = Math.max(0, start - lead - from), to = Math.min(n, end + tail - from); i < to; i++) {
          const at = from + i, away = at < start ? (start - at) / lead : at >= end ? (at - end) / tail : 0;
          const g = away >= 1 ? 1 : low + (1 - low) * away;
          if (g < gain[i]) gain[i] = g;
        }
      }
      channels.forEach((ch, c) => {
        for (let i = 0; i < n; i++) {
          if (part) ch[i] -= (1 - gain[i]) * part[c][i];
          else ch[i] *= gain[i];
        }
      });
    });
    return channels;
  }

  // --------------------------------------------------------- transient shifter

  // At each hit, move the lows, mids and highs earlier or later by their own amounts.
  // Only timing (phase) changes: there is no second copy of the sound to cancel with.
  // What shifting the frequencies of one hit takes: how much before and after it is worked on, the
  // turn of each frequency and the fades at either end.
  function hitShift(sr, { lowMs = 0, midMs = 0, highMs = 0, windowMs = 80 } = {}) {
    const lead = Math.round(((Math.max(0, -lowMs, -midMs, -highMs) + 4) / 1000) * sr);
    const body = Math.round(((windowMs + Math.max(0, lowMs, midMs, highMs)) / 1000) * sr);
    // The delay glides between 150 Hz, 1 kHz and 6 kHz on a logarithmic scale.
    const points = [[Math.log(150), lowMs], [Math.log(1000), midMs], [Math.log(6000), highMs]];
    const delayMs = (f) => {
      const x = Math.log(Math.max(1, f));
      if (x <= points[0][0]) return points[0][1];
      for (let i = 1; i < points.length; i++) {
        const [a, va] = points[i - 1], [b, vb] = points[i];
        if (x <= b) return va + (vb - va) * (0.5 - 0.5 * Math.cos((Math.PI * (x - a)) / (b - a)));
      }
      return points[2][1];
    };
    // Where the stretch worked on for hit `index` lies, or null if there is too little of it.
    const stretchOf = (onsets, index, len) => {
      const onset = onsets[index], start = Math.max(0, onset - lead);
      const next = index + 1 < onsets.length ? onsets[index + 1] - lead : len;
      const end = Math.min(len, onset + body, next);
      return end - start < 64 ? null : { onset, start, end };
    };
    const fades = ({ onset, start, end }) => {
      const fadeIn = Math.max(1, Math.round((onset - start) * 0.75)), fadeOut = Math.round((end - onset) * 0.3);
      return (t) => {
        if (t < start + fadeIn) return Math.sin((Math.PI / 2) * ((t - start) / fadeIn)) ** 2;
        if (t > end - fadeOut) return Math.sin((Math.PI / 2) * ((end - t) / fadeOut)) ** 2;
        return 1;
      };
    };
    const turns = (size) => {
      const turn = new Float64Array(size / 2);
      for (let k = 1; k < size / 2; k++) {
        turn[k] = turn[k - 1] - (TAU * delayMs((k * sr) / size) * sr) / 1000 / size;
      }
      return turn;
    };
    return { lead, body, stretchOf, fades, turns };
  }

  // How each hit is shifted. Where modulators move the times (`params.driven`), each hit takes the
  // values as they are 20 ms into it; `lead` and `body` cover the furthest they can go.
  function shiftsOf(sr, params) {
    const driven = params.driven;
    if (!driven || !driven.length) { const how = hitShift(sr, params); return { lead: how.lead, body: how.body, of: () => how }; }
    const far = (end) => hitShift(sr, { ...params, ...Object.fromEntries(driven.map((l) => [l.key, l[end]])) });
    const made = new Map();
    return {
      lead: far('min').lead, body: far('max').body,
      of(onset) {
        let how = made.get(onset);
        if (!how) {
          const at = onset + Math.round(0.02 * sr);
          if (made.size > 4000) made.clear();
          made.set(onset, (how = hitShift(sr, { ...params, ...Object.fromEntries(driven.map((l) => [l.key, linkValue(l, params[l.key] || 0, at, sr)])) })));
        }
        return how;
      },
    };
  }

  function shiftBands(track, sr, onsets, params = {}) {
    const out = track.map((ch) => Float32Array.from(ch));
    const { lowMs = 0, midMs = 0, highMs = 0 } = params;
    if (!lowMs && !midMs && !highMs && !params.driven) return out;
    const len = track[0].length, shifts = shiftsOf(sr, params);
    onsets.forEach((onset, index) => {
      const how = shifts.of(onset), part = how.stretchOf(onsets, index, len);
      if (!part) return;
      const { start, end } = part, size = nextPow2((end - start) * 2), half = size / 2;
      const shape = how.fades(part), turn = how.turns(size);
      track.forEach((ch, c) => {
        const re = new Float64Array(size), im = new Float64Array(size);
        for (let t = start; t < end; t++) re[t - start] = ch[t] * shape(t);
        fft(re, im);
        const dre = new Float64Array(size), dim = new Float64Array(size);
        for (let k = 1; k < half; k++) {
          const cos = Math.cos(turn[k]) - 1, sin = Math.sin(turn[k]);
          dre[k] = dre[size - k] = re[k] * cos - im[k] * sin;
          dim[k] = im[k] * cos + re[k] * sin;
          dim[size - k] = -dim[k];
        }
        fft(dre, dim, true);
        for (let t = start; t < end; t++) out[c][t] += dre[t - start] * shape(t);
      });
    });
    return out;
  }

  // The same for the player, a stretch of the song at a time (see transientRun). Both channels go
  // through one transform, which halves the work done at each hit.
  function shiftRun(sr, params = {}) {
    const shifts = shiftsOf(sr, params);
    const change = (x, at, from, part, how) => {
      const { start, end } = part, size = nextPow2((end - start) * 2), half = size / 2;
      const shape = how.fades(part), turn = how.turns(size);
      const re = new Float64Array(size), im = new Float64Array(size);
      for (let t = start; t < end; t++) {
        re[t - start] = (x[0][at + t - from] || 0) * shape(t);
        im[t - start] = (x[1][at + t - from] || 0) * shape(t);
      }
      fft(re, im);
      const dre = new Float64Array(size), dim = new Float64Array(size);
      for (let k = 1; k < half; k++) {
        const cos = Math.cos(turn[k]) - 1, sin = Math.sin(turn[k]), m = size - k;
        dre[k] = re[k] * cos - im[k] * sin;
        dim[k] = im[k] * cos + re[k] * sin;
        dre[m] = re[m] * cos + im[m] * sin;
        dim[m] = im[m] * cos - re[m] * sin;
      }
      fft(dre, dim, true);
      for (let t = start; t < end; t++) {
        dre[t - start] *= shape(t);
        dim[t - start] *= shape(t);
      }
      return [dre.subarray(0, end - start), dim.subarray(0, end - start)];
    };
    return {
      past: shifts.lead + shifts.body,
      ahead: shifts.lead + shifts.body,
      block(x, at, from, count, hits, length, state) {
        const to = from + count, kept = state.kept || (state.kept = new Map());
        const out = [new Float32Array(count), new Float32Array(count)];
        for (let c = 0; c < 2; c++) for (let i = 0; i < count; i++) out[c][i] = x[c][at + i] || 0;
        for (let k = 0; k < hits.length; k++) {
          if (hits[k] - shifts.lead >= to) break;
          const how = shifts.of(hits[k]), part = how.stretchOf(hits, k, length);
          if (!part || part.end <= from) continue;
          let delta = kept.get(part.start);
          if (!delta) kept.set(part.start, (delta = change(x, at, from, part, how)));
          for (let t = Math.max(part.start, from), stop = Math.min(part.end, to); t < stop; t++) {
            for (let c = 0; c < 2; c++) out[c][t - from] += delta[c][t - part.start];
          }
          if (part.end <= to) kept.delete(part.start);
        }
        return out;
      },
    };
  }

  // Try `layer` (mono) at positions either side of where it is, against `ref` (mono).
  // Returns a few that sound different from each other and don't cancel.
  function findPositions(ref, layer, sr, onsets, { rangeMs = 8, stepMs = 0.1, worstDb = -1.5, count = 5 } = {}) {
    // Judge on the first few hits, which keeps long files quick.
    const before = Math.round(0.02 * sr), span = Math.round(0.25 * sr);
    const hits = (onsets.length ? onsets : [before]).slice(0, 8);
    const excerpt = (x) => {
      const out = new Float32Array(hits.length * span);
      hits.forEach((o, n) => {
        for (let i = 0; i < span; i++) out[n * span + i] = x[o - before + i] || 0;
      });
      return out;
    };
    const a = excerpt(ref), b = excerpt(layer);
    const tried = [];
    for (let step = -Math.round(rangeMs / stepMs); step <= Math.round(rangeMs / stepMs); step++) {
      const ms = step * stepMs;
      const moved = shift(b, () => (-ms / 1000) * sr, 1);
      const result = cancellation(a, moved, sr);
      const tone = result.bands.map((band) => (band.db === null ? 0 : band.db));
      tried.push({ ms: Math.round(ms * 100) / 100, overall: result.overall, tone, worst: Math.min(...tone) });
    }
    const clean = tried.filter((t) => t.worst >= worstDb && t.overall > 0);
    const pool = clean.length ? clean : [...tried].sort((x, y) => y.worst - x.worst).slice(0, 10);
    const differs = (x, y) => Math.sqrt(x.tone.reduce((s, v, i) => s + (v - y.tone[i]) ** 2, 0));
    const chosen = [pool.reduce((best, t) => (t.overall > best.overall ? t : best))];
    while (chosen.length < count) {
      let pick = null, far = 1; // at least this different, in dB across the bands
      for (const t of pool) {
        const d = Math.min(...chosen.map((c) => differs(c, t)));
        if (d > far) { far = d; pick = t; }
      }
      if (!pick) break;
      chosen.push(pick);
    }
    const now = tried[(tried.length - 1) / 2];
    return { clean: clean.length > 0, now, positions: chosen.sort((x, y) => x.ms - y.ms) };
  }

  // --------------------------------------------------------------- band curves

  // About a quarter of an octave apart from 50 to 200 Hz, where kick and bass need
  // the detail, and half an octave elsewhere.
  const SPLITS = [40, 50, 60, 72, 85, 100, 120, 142, 170, 200,
    283, 400, 566, 800, 1131, 1600, 2263, 3200, 4525, 6400, 9051, 12800];
  // Each split crosses over no wider than the gap to its neighbours, so ranges don't blur.
  const SPLIT_WIDTHS = SPLITS.map((s, i) => Math.min(0.5,
    i ? Math.log2(s / SPLITS[i - 1]) : 0.5, i < SPLITS.length - 1 ? Math.log2(SPLITS[i + 1] / s) : 0.5));
  const CURVE_POINTS = 100;

  // Split into frequency ranges that add back up to exactly the original,
  // without shifting any of them in time.
  function spectrumOf(a, b) {
    const size = nextPow2(a.length * 2);
    const re = new Float64Array(size), im = new Float64Array(size);
    re.set(a);
    if (b) im.set(b);
    fft(re, im);
    return { size, re, im, length: a.length };
  }
  // What range `n` keeps of each frequency, 0 to size / 2.
  function rangeWeights(n, size, sr) {
    // 1 below split `i`, 0 above, crossing over its width.
    const below = (f, i) => {
      if (i >= SPLITS.length) return 1;
      const p = Math.log2(Math.max(f, 1) / SPLITS[i]) / SPLIT_WIDTHS[i] + 0.5;
      return p <= 0 ? 1 : p >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * p);
    };
    return Float64Array.from({ length: size / 2 + 1 }, (_, k) => {
      const f = (k * sr) / size;
      return below(f, n) - (n ? below(f, n - 1) : 0);
    });
  }
  // One range of two recordings at once (`a` in the real part, `b` in the imaginary): the filter
  // is real, so they come out the same way they went in, for the price of one.
  function rangeSound({ size, re, im, length }, n, sr) {
    const w = rangeWeights(n, size, sr), br = new Float64Array(size), bi = new Float64Array(size);
    for (let k = 0; k < size; k++) {
      const g = w[k <= size / 2 ? k : size - k];
      br[k] = re[k] * g; bi[k] = im[k] * g;
    }
    fft(br, bi, true);
    return [Float32Array.from(br.subarray(0, length)), Float32Array.from(bi.subarray(0, length))];
  }
  function splitBands(x, sr) {
    const spec = spectrumOf(x), { size, re, im } = spec, half = size / 2;
    const out = new Array(SPLITS.length + 1);
    // Two ranges of the one recording at a time: one comes back in each part.
    for (let n = 0; n <= SPLITS.length; n += 2) {
      const u = rangeWeights(n, size, sr), v = n < SPLITS.length ? rangeWeights(n + 1, size, sr) : null;
      const br = new Float64Array(size), bi = new Float64Array(size);
      for (let k = 0; k < size; k++) {
        const m = k <= half ? k : size - k, g = u[m], h = v ? v[m] : 0;
        br[k] = re[k] * g - im[k] * h; bi[k] = im[k] * g + re[k] * h;
      }
      fft(br, bi, true);
      out[n] = Float32Array.from(br.subarray(0, x.length));
      if (v) out[n + 1] = Float32Array.from(bi.subarray(0, x.length));
    }
    return out;
  }

  // Longer or shorter without changing pitch: overlapping grains, each nudged to
  // where it best carries on from the one before.
  function stretch(x, factor, sr, grainMs = 30) {
    if (factor === 1) return Float32Array.from(x);
    const grain = Math.round((grainMs / 1000) * sr), hop = grain >> 2, seek = Math.round(0.01 * sr);
    const n = Math.max(1, Math.round(x.length * factor));
    const out = new Float32Array(n), weight = new Float32Array(n);
    let last = null;
    for (let o = -grain + hop; o < n; o += hop) {
      const nominal = Math.round(o / factor);
      let from = nominal;
      if (last !== null) {
        const expect = last + hop;
        let best = -Infinity;
        for (let d = -seek; d <= seek; d += 4) {
          let ab = 0, bb = 1e-12;
          for (let i = 0; i < grain; i += 8) {
            const a = x[expect + i] || 0, b = x[nominal + d + i] || 0;
            ab += a * b; bb += b * b;
          }
          const score = ab / Math.sqrt(bb) - Math.abs(d) * 1e-9;
          if (score > best) { best = score; from = nominal + d; }
        }
      }
      last = from;
      for (let i = Math.max(0, -o); i < grain && o + i < n; i++) {
        const w = 0.5 - 0.5 * Math.cos((TAU * i) / grain);
        out[o + i] += (x[from + i] || 0) * w;
        weight[o + i] += w;
      }
    }
    for (let i = 0; i < n; i++) out[i] /= weight[i] || 1;
    return out;
  }

  // --------------------------------------------------------------------- warp

  // A sample's own tempo: the beat its hits suggest, then fitted to all of them at once.
  function detectTempo(onsets, sr) {
    const found = estimateGrid(onsets, sr);
    if (!found) return null;
    let step = ((60 / found.bpm) * sr) / 4;
    for (let pass = 0; pass < 3; pass++) {
      const k = onsets.map((o) => Math.round((o - onsets[0]) / step));
      const mk = k.reduce((a, b) => a + b, 0) / k.length, mo = onsets.reduce((a, b) => a + b, 0) / k.length;
      let top = 0, bottom = 0;
      k.forEach((v, i) => { top += (v - mk) * (onsets[i] - mo); bottom += (v - mk) ** 2; });
      if (bottom) step = top / bottom;
    }
    const bpm = (60 * sr) / (step * 4);
    // Loops are nearly always made at a whole number.
    return Math.abs(bpm - Math.round(bpm)) < 0.35 ? Math.round(bpm) : Math.round(bpm * 10) / 10;
  }

  // What rings on after an attack, made `outLen` long at the same pitch: 60 ms windows, each taken
  // from where it carries on best from the one before. It ends exactly where `x` reaches `to`.
  function stretchTail(chs, mix, from, to, outLen, sr, out, at) {
    const hop = Math.round(0.03 * sr), seek = Math.round(0.013 * sr);
    let prev = from - hop;
    for (let done = 0, k = 0; done < outLen; done += hop, k++) {
      const expect = prev + hop, nominal = from + Math.round(k * hop * ((to - from) / outLen));
      let best = expect;
      if (Math.abs(nominal - expect) > 1) {
        const score = (p, skip) => {
          let ab = 0, bb = 1e-12;
          for (let i = 0; i < hop; i += skip) { const b = mix[p + i] || 0; ab += (mix[expect + i] || 0) * b; bb += b * b; }
          return ab / Math.sqrt(bb);
        };
        let top = -Infinity;
        for (let p = nominal - seek; p <= nominal + seek; p += 4) { const v = score(p, 4); if (v > top) { top = v; best = p; } }
        const near = best;
        top = -Infinity;
        for (let p = near - 3; p <= near + 3; p++) { const v = score(p, 1); if (v > top) { top = v; best = p; } }
      }
      chs.forEach((x, c) => {
        for (let i = 0; i < hop && done + i < outLen; i++) {
          const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / hop);
          out[c][at + done + i] = (x[expect + i] || 0) * (1 - w) + (x[best + i] || 0) * w;
        }
      });
      prev = best;
    }
    // Lead back into the recording, so the next attack follows on without a join.
    const fade = Math.min(outLen, to - from, Math.round(0.012 * sr));
    chs.forEach((x, c) => {
      for (let i = 0; i < fade; i++) {
        const w = (i + 1) / fade, o = at + outLen - fade + i;
        out[c][o] = out[c][o] * (1 - w) + (x[to - fade + i] || 0) * w;
      }
    });
  }

  // `ratio` times as long, at the same pitch. Each attack is copied untouched to its new time;
  // only what lies between attacks is stretched.
  function warp(track, sr, ratio, hits) {
    if (Math.abs(ratio - 1) < 1e-6) return track.map((ch) => Float32Array.from(ch));
    const len = track[0].length, total = Math.max(1, Math.round(len * ratio));
    const mix = mono(track), out = track.map(() => new Float32Array(total));
    const lead = Math.round(0.006 * sr), head = Math.round(0.045 * sr);
    const cut = [0, ...hits.map((h) => h - lead).filter((h) => h > 0 && h < len), len];
    for (let k = 0; k + 1 < cut.length; k++) {
      const a = cut[k], b = cut[k + 1];
      if (b <= a) continue;
      const at = Math.round(a * ratio), end = k + 2 === cut.length ? total : Math.round(b * ratio);
      const attack = Math.max(0, Math.min(head, b - a, end - at));
      track.forEach((ch, c) => out[c].set(ch.subarray(a, a + attack), at));
      if (end - at > attack) stretchTail(track, mix, a + attack, b, end - at - attack, sr, out, at + attack);
      else {
        // Shortened to less than the attack itself: fade it into the next one.
        const fade = Math.min(end - at, Math.round(0.004 * sr));
        for (let c = 0; c < track.length; c++) for (let i = 0; i < fade; i++) out[c][end - 1 - i] *= i / fade;
      }
    }
    return out;
  }

  // Smooth the volume curve of one range: its level (averaged over at least a cycle of its
  // lowest note, as the curves draw it) is replaced by the same energy spread over a wider
  // stretch, up to 300 ms at 1. `amount` is 0 to 1.
  function smoothBand(x, sr, n, amount) {
    if (!(amount > 0)) return x;
    const cycle = Math.max(0.002, 1 / (SPLITS[n - 1] || 30));
    const near = Math.max(1, Math.round(cycle * sr));
    const wide = near + Math.round(0.3 * amount * amount * sr);
    // (Plain loops: this runs on every range of a window while its slider is dragged.)
    const len = x.length;
    const running = (v) => { const r = new Float64Array(len + 1); for (let i = 0; i < len; i++) r[i + 1] = r[i] + v[i]; return r; };
    // Mean energy over `width` samples centred on each sample, from a running total.
    const around = (sum, width) => {
      const half = width >> 1, out = new Float64Array(len);
      for (let i = 0; i < len; i++) {
        const a = i > half ? i - half : 0, b = i + half + 1 < len ? i + half + 1 : len;
        out[i] = (sum[b] - sum[a]) / (b - a);
      }
      return out;
    };
    const total = new Float64Array(len + 1);
    for (let i = 0; i < len; i++) total[i + 1] = total[i] + x[i] * x[i];
    const here = around(total, near);
    // Two passes of the wide average make a smooth, triangular spread.
    const spread = around(running(around(total, wide >> 1 || 1)), wide >> 1 || 1);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const gain = here[i] < 1e-10 ? 1 : Math.min(8, Math.sqrt(spread[i] / here[i]));
      out[i] = x[i] * gain;
    }
    return out;
  }

  // The same grains stretched the same way give the same result, so keep them.
  const stretched = new WeakMap();
  function stretchOnce(x, factor, sr, grainMs) {
    if (factor === 1) return x;
    let mine = stretched.get(x);
    if (!mine) stretched.set(x, mine = new Map());
    const key = `${factor}/${grainMs}`;
    if (!mine.has(key)) mine.set(key, stretch(x, factor, sr, grainMs));
    return mine.get(key);
  }

  const emptyBand = () => ({ shiftMs: 0, stretch: 1, gainDb: 0, curve: null });
  const touched = (b) => b && (b.shiftMs || b.stretch !== 1 || b.gainDb || (b.curve && b.curve.some((v) => v)));

  // One band after its edit, over `length` samples from the start of the window.
  function editBand(x, edit, sr, n, length, smooth = 0) {
    // Low ranges need longer grains to hold a few of their cycles.
    const long = stretchOnce(x, edit.stretch, sr, Math.max(30, Math.min(90, 3000 / (SPLITS[n - 1] || 33))));
    const move = Math.round((edit.shiftMs / 1000) * sr);
    const out = new Float32Array(length);
    const level = 10 ** (edit.gainDb / 20);
    for (let t = Math.max(0, move); t < length && t - move < long.length; t++) {
      let gain = level;
      if (edit.curve) {
        const p = Math.min(CURVE_POINTS - 1, (t / x.length) * CURVE_POINTS - 0.5);
        const a = Math.max(0, Math.floor(p)), b = Math.min(CURVE_POINTS - 1, a + 1);
        const mixAt = Math.max(0, p - a);
        gain *= 10 ** ((edit.curve[a] + (edit.curve[b] - edit.curve[a]) * mixAt) / 20);
      }
      out[t] = long[t - move] * gain;
    }
    return smooth > 0 ? smoothBand(out, sr, n, smooth) : out;
  }

  // The window's audio, faded at both ends, ready to split.
  function windowOf(ch, start, end, sr) {
    const fade = Math.min(Math.round(0.005 * sr), (end - start) >> 1);
    return Float32Array.from({ length: end - start }, (_, i) => {
      const edge = Math.min(i, end - start - 1 - i);
      return (ch[start + i] || 0) * (edge < fade ? Math.sin((Math.PI / 2) * (edge / fade)) ** 2 : 1);
    });
  }

  // Whether a window of band curves changes anything at all.
  const bandEdited = (r) => !!r && (r.smooth > 0 || (r.bands || []).some(touched));
  // How far a window's edited sound reaches from its start (moved later or made longer).
  const bandReach = ({ start, end, bands }, sr) =>
    Math.ceil(Math.max(...bands.map((b) => (end - start) * b.stretch + (Math.max(0, b.shiftMs) / 1000) * sr)));

  // What has been worked out, kept by the sound under the window itself: anything else in the
  // song can change, and the window is not split or edited again. `LIMIT` is in samples.
  const LIMIT = 16e6;
  const kept = () => {
    const map = new Map();
    let total = 0;
    return (key, make, size) => {
      let entry = map.get(key);
      if (entry) map.delete(key);
      else { entry = make(); total += size; entry.size = size; }
      map.set(key, entry);
      for (const [old, e] of map) {
        if (total <= LIMIT || old === key) break;
        map.delete(old);
        total -= e.size;
      }
      return entry;
    };
  };
  const splits = kept(), deltas = kept();
  // A name for some audio, from its samples.
  function soundKey(channels) {
    let a = 0x811c9dc5, b = 0x01000193;
    for (const ch of channels) {
      const bits = new Int32Array(ch.buffer, ch.byteOffset, ch.length);
      for (let i = 0; i < bits.length; i++) {
        a = Math.imul(a ^ bits[i], 0x01000193);
        b = Math.imul(b + bits[i], 0x85ebca6b) ^ (b >>> 13);
      }
    }
    return `${channels.length}x${channels[0].length}:${a >>> 0}:${b >>> 0}`;
  }

  // The ranges `wanted` of a window, both channels: only those an edit touches are worked out.
  function splitOf(key, windows, sr, wanted) {
    const parts = [];
    let spec = null;
    for (const n of wanted) {
      parts[n] = splits(`${key}:${n}`, () => {
        spec = spec || spectrumOf(windows[0], windows[1]);
        return { channels: rangeSound(spec, n, sr).slice(0, windows.length) };
      }, windows.length * windows[0].length).channels;
    }
    return parts;
  }

  // One range's edited audio is kept per edit, so dragging one range re-renders only that range.
  const rendered = new WeakMap();
  function renderBand(x, edit, sr, n, length, smooth) {
    let mine = rendered.get(x);
    if (!mine) rendered.set(x, mine = new Map());
    const key = JSON.stringify([edit, n, length, smooth]);
    if (!mine.has(key)) {
      if (mine.size > 6) mine.delete(mine.keys().next().value);
      mine.set(key, editBand(x, edit, sr, n, length, smooth));
    }
    return mine.get(key);
  }

  // `regions` are { start, end, bands: [edit per range] }. Only the difference made by
  // edited ranges is added, so everything else stays exactly as it was.
  function applyBandEdits(track, sr, regions) {
    const out = track.map((ch) => Float32Array.from(ch));
    for (const region of regions) {
      const { start, end, bands, smooth = 0 } = region;
      if (!bandEdited(region) || start >= track[0].length) continue;
      const length = Math.min(track[0].length - start, bandReach(region, sr));
      const windows = track.map((ch) => windowOf(ch, start, end, sr));
      const key = soundKey(windows);
      const { channels: delta } = deltas(`${key}:${length}:${JSON.stringify([bands, smooth])}`, () => {
        const wanted = [];
        bands.forEach((b, n) => { if (touched(b) || smooth) wanted.push(n); });
        const parts = splitOf(key, windows, sr, wanted);
        const channels = track.map(() => new Float32Array(length));
        for (const n of wanted) {
          parts[n].forEach((x, c) => {
            const changed = renderBand(x, bands[n], sr, n, length, smooth);
            for (let t = 0; t < length; t++) channels[c][t] += changed[t] - (x[t] || 0);
          });
        }
        return { channels };
      }, track.length * length);
      out.forEach((ch, c) => { for (let t = 0; t < length; t++) ch[start + t] += delta[c][t]; });
    }
    return out;
  }

  // Level of `x` in dB over time, one value per point.
  function envelope(x, points = CURVE_POINTS, span = x.length) {
    return Array.from({ length: points }, (_, p) => {
      const a = Math.floor((p * span) / points), b = Math.max(a + 1, Math.floor(((p + 1) * span) / points));
      let sum = 0;
      for (let i = a; i < b; i++) sum += (x[i] || 0) ** 2;
      return 10 * Math.log10(sum / (b - a) + 1e-9);
    });
  }

  // ------------------------------------------------------------- transient lab

  // Rebuild the first `lengthMs` of each hit from another source, bent as asked, at
  // the hit's own loudness. `amount` 0..1 sets how much replaces the original.
  function remakeHits(track, sr, onsets, {
    source = 'hit', amount = 1, lengthMs = 60, pitch = 0, fromHz = 300, toHz = 60,
    ringHz = 0, fold = 0, bits = 16, reverse = false, levelDb = 0, sample = null,
  } = {}) {
    const out = track.map((ch) => Float32Array.from(ch));
    if (!amount) return out;
    const len = track[0].length;
    const rate = 2 ** (pitch / 12);
    const lead = Math.max(1, Math.round(0.001 * sr));
    onsets.forEach((onset, index) => {
      const next = index + 1 < onsets.length ? onsets[index + 1] - lead : len;
      const end = Math.min(len, next, onset + Math.round((lengthMs / 1000) * sr));
      const n = end - onset;
      if (n < 32) return;
      let peak = 0;
      for (const ch of track) for (let i = onset; i < end; i++) peak = Math.max(peak, Math.abs(ch[i]));
      if (!peak) return;
      const fadeOut = Math.max(1, Math.round(n * 0.3));
      const read = (x, at) => {
        const i = Math.floor(at), f = at - i;
        return (x[i] || 0) * (1 - f) + (x[i + 1] || 0) * f;
      };

      // Made-up sources, the same for both channels and every run.
      let made = null;
      if (source !== 'hit') {
        made = new Float32Array(n);
        let seed = 12345, phase = 0, inner = 0, low = 0, band = 0;
        const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
        for (let i = 0; i < n; i++) {
          const through = i / n;
          const f = Math.min(sr * 0.45, fromHz * (toHz / fromHz) ** Math.min(1, through * 2) * rate);
          const fading = Math.exp(-5 * through);
          if (source === 'tone') {
            phase += (TAU * f) / sr;
            made[i] = Math.sin(phase) * fading;
          } else if (source === 'noise') {
            // Noise through a resonant band that glides between the two frequencies.
            const k = 2 * Math.sin((Math.PI * Math.min(f, sr / 6)) / sr);
            low += k * band;
            band += k * (noise() - low - 0.35 * band);
            made[i] = band * fading;
          } else if (source === 'metal') {
            inner += (TAU * f * 2.76) / sr;
            phase += (TAU * f) / sr;
            made[i] = Math.sin(phase + 4 * fading * Math.sin(inner)) * fading;
          } else if (source === 'sample' && sample) {
            made[i] = read(sample, i * rate);
          }
        }
      }

      track.forEach((ch, c) => {
        const wet = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const at = reverse ? n - 1 - i : i;
          wet[i] = made ? made[at] : read(ch, onset + at * rate);
        }
        let top = 0;
        for (const v of wet) top = Math.max(top, Math.abs(v));
        const scale = top ? 1 / top : 0;
        for (let i = 0; i < n; i++) {
          let v = wet[i] * scale;
          if (ringHz) v *= Math.sin((TAU * ringHz * i) / sr);
          if (fold) v = Math.sin((Math.PI / 2) * v * (1 + 5 * fold));
          if (bits < 16) v = Math.round(v * 2 ** (bits - 1)) / 2 ** (bits - 1);
          wet[i] = v * peak * 10 ** (levelDb / 20);
        }
        for (let t = Math.max(0, onset - lead); t < end; t++) {
          let mask = 1;
          if (t < onset) mask = (t - onset + lead) / lead;
          else if (t > end - fadeOut) mask = Math.sin((Math.PI / 2) * ((end - t) / fadeOut)) ** 2;
          const i = t - onset;
          out[c][t] = ch[t] * (1 - amount * mask) + amount * mask * (i >= 0 ? wet[i] : 0);
        }
      });
    });
    return out;
  }

  // ------------------------------------------------------------------ analyser

  const fades = new Map(); // the analyser's fade for each size, worked out once
  function analyserFade(size) {
    let fade = fades.get(size);
    if (!fade) fades.set(size, (fade = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / size))));
    return fade;
  }

  // Level per frequency around sample `at`, in dB where a full-scale sine reads 0.
  // A longer block tells close frequencies apart better but blurs timing.
  function analyse(track, sr, at, size = 8192) {
    const re = new Float64Array(size), im = new Float64Array(size);
    const start = Math.round(at) - (size >> 1); // centred on `at`
    const fade = analyserFade(size);
    for (let i = 0; i < size; i++) {
      let v = 0;
      for (const ch of track) v += ch[start + i] || 0;
      re[i] = (v / track.length) * fade[i];
    }
    fft(re, im);
    const db = new Float64Array(size / 2 + 1);
    for (let k = 0; k <= size / 2; k++) db[k] = 20 * Math.log10((Math.hypot(re[k], im[k]) * 4) / size + 1e-9);
    return { db, binHz: sr / size };
  }

  // --------------------------------------------------------------------- WAV

  // 16, 24, 32-bit and float WAV, keeping the file's own sample rate. null if it isn't one.
  function parseWav(buffer) {
    const v = new DataView(buffer);
    const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (buffer.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    let format, channels, sr, bits, o = 12;
    while (o + 8 <= buffer.byteLength) {
      const id = tag(o), size = v.getUint32(o + 4, true);
      if (id === 'fmt ') {
        format = v.getUint16(o + 8, true);
        channels = v.getUint16(o + 10, true);
        sr = v.getUint32(o + 12, true);
        bits = v.getUint16(o + 22, true);
        if (format === 0xfffe) format = v.getUint16(o + 32, true);
      } else if (id === 'data' && channels) {
        const bytes = bits / 8;
        let read;
        if (format === 3 && bits === 32) read = (p) => v.getFloat32(p, true);
        else if (format === 1 && bits === 16) read = (p) => v.getInt16(p, true) / 32768;
        else if (format === 1 && bits === 24) read = (p) => (v.getUint16(p, true) + v.getInt8(p + 2) * 65536) / 8388608;
        else if (format === 1 && bits === 32) read = (p) => v.getInt32(p, true) / 2147483648;
        else return null;
        const frames = Math.floor(Math.min(size, buffer.byteLength - o - 8) / (bytes * channels));
        const track = Array.from({ length: channels }, () => new Float32Array(frames));
        for (let i = 0; i < frames; i++) {
          for (let c = 0; c < channels; c++) track[c][i] = read(o + 8 + (i * channels + c) * bytes);
        }
        return { track, sr };
      }
      o += 8 + size + (size & 1);
    }
    return null;
  }

  // 32-bit float, so nothing clips even if peaks rise above full scale.
  function encodeWav(track, sr) {
    const channels = track.length, frames = track[0].length, bytes = frames * channels * 4;
    const v = new DataView(new ArrayBuffer(44 + bytes));
    const tag = (o, s) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    tag(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); tag(8, 'WAVE'); tag(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, channels, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * channels * 4, true);
    v.setUint16(32, channels * 4, true); v.setUint16(34, 32, true);
    tag(36, 'data'); v.setUint32(40, bytes, true);
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) v.setFloat32(44 + (i * channels + c) * 4, track[c][i], true);
    }
    return v.buffer;
  }

  const api = { isModulated, bandAt, eqRunner, EQ_STEP, autoLive, onAt, onEnvelope, curves, bankSections, bankDetector, bankLevels, seqAt, seqHits, windowed, partValue, modSignal, noteSteps, pitchSteps, pitchAt, compressorStream, isHit, hitBand, hitSample, hitEq, hitAt, HIT_BLOCK, quick, CHORDS, RESONATOR_KINDS, BODIES, tunedNotes, hzOfNote, bodyModes, vowelFormants, resonatorStream, bodyStream, formantStream, throughStream, notesAt, NOISE_AHEAD, harmonicMaker, addedLevel, addedRun, transientRun, transientDrive, shiftRun, bandSpan, bandKernel, fft, mono, detectOnsets, alignSingle, alignTracks, cancellation, fixCancellation, matchGain, limit, spectralLimit, spectrumAt, applyEq, estimateGrid, quantize, deflange, widen, stereoStats, spectralReduction, bandShape, harmonicsOf, delayEcho, reverbFx, REVERB_MODES, REVERB_PRESETS, REVERB_START, reverbUpgrade, multibandStream, delayStream, reverbStream, trashStream, trashFx, clipper, clipOne, curveAt, autoValues, withCurves, subLevelStream, subLevel, transientDesign, lfoCycles, noteDelayAt, lfoShape, MOD_SHAPES, fastLink, fadeGain, lfoFade, ENV_BLOCK, envelopeLevels, modValues, bendAt, ahdsr, sourceValue, moved, linkValue, along, back, lfoHeight, triggerAt, bandSplit, bandSplitAll, flangerStream, flanger, FLANGE_SHAPES, TRASH_SHAPES: TRASH.map((s) => s[0]), TRASH_CUSTOM, TRASH_POINTS, trashCurve, entryAt, curveRead, eqResponse, shiftBands, findPositions, SPLITS, CURVE_POINTS, splitBands, stretch, emptyBand, editBand, windowOf, applyBandEdits, bandEdited, bandReach, smoothBand, envelope, remakeHits, analyse, parseWav, encodeWav, eqSections, spectralEq, duckRegions, duckBlock, SHIFT, shiftKernel, shiftStep, freqShift, shiftOf, shiftTones, detectTempo, warp, maximiser, maximize, isDynamic, spectralActs, isDistort, distortTones, tonesOf, toneGains, linearPhaseFir, linearPhaseDesign, LINEAR, distorter, dynamicBand, dynamicNow, dynamicMeter, dynamicPeak, stft: { SIZE, HOP, hann, frame, levels, holdBack, ceilingCurve } };
  api.source = String(dspModule); // for the background worker
  if (typeof module !== 'undefined') module.exports = api;
  else root.DSP = api;
})(this);
