// Sample notes: a recording is broken into the notes it holds, so they can be moved, retuned and
// stretched on a piano roll. No page code here.
//
// Analysis: short spectra of the recording are searched for several pitches at once (the strongest is
// found from its harmonics, taken out, and the search goes on), and the pitches are followed from frame
// to frame into notes. Each note then claims the bins around its harmonics. What a note claims is
// kept as its own sound (so an unedited note plays back exactly what was there); what nobody claims
// (breath, noise, the hit at the start of a note) is the leftover, which stays where it was.
//
// A note that is moved up or down, or made longer or shorter, is rebuilt instead: from the strength of
// each harmonic over time, as a sum of sine waves at the new pitch and speed. The strengths are read
// from the shape of the original spectrum, so the tone colour (the formants) stays where it was.
(function notesModule(root) {
  'use strict';

  const DSP = root.DSP || require('./dsp.js');
  const N = 4096, HOP = 1024, HALF = N / 2, TAU = Math.PI * 2, HMAX = 128;
  const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / N));
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  const midiOf = (f) => 12 * Math.log2(f / 440) + 69;

  function spectrum(data, centre, re, im) {
    const s = centre - HALF;
    for (let i = 0; i < N; i++) {
      const j = s + i;
      re[i] = j >= 0 && j < data.length ? data[j] * hann[i] : 0;
      im[i] = 0;
    }
    DSP.fft(re, im, false);
  }

  // ----------------------------------------------------------------- analysis
  // options: voices (1 to 6 notes at once), sensitivity (0 to 1), minMs (shortest note), low and high (MIDI)
  function analyse(data, sr, opts = {}) {
    const voices = Math.max(1, Math.min(8, opts.voices || 4)), sens = opts.sensitivity ?? 0.5;
    const minFrames = Math.max(3, Math.round(((opts.minMs || 80) / 1000) * sr / HOP));
    const lo = opts.low ?? 28, hi = opts.high ?? 96, binHz = sr / N;
    const first = -2, last = Math.ceil(data.length / HOP) + 2, count = last - first + 1;
    const re = new Float64Array(N), im = new Float64Array(N);

    // The size of every bin in every frame.
    const mags = [];
    let top = 0;
    for (let u = first; u <= last; u++) {
      spectrum(data, u * HOP, re, im);
      const m = new Float32Array(HALF + 1);
      for (let b = 0; b <= HALF; b++) { m[b] = Math.hypot(re[b], im[b]); if (m[b] > top) top = m[b]; }
      mags.push(m);
    }
    const floor = top * 10 ** (-(35 + 35 * sens) / 20);

    // The pitches that are tried, and where their harmonics fall.
    const cands = [];
    for (let m = lo; m <= hi; m += 0.1) cands.push(m);
    const H = 8, weights = Array.from({ length: H }, (_, h) => 1 / Math.sqrt(h + 1));
    const where = cands.map((m) => Float32Array.from({ length: H }, (_, h) => ((h + 1) * hz(m)) / binHz));
    const score = (w, c) => {
      let s = 0, strongest = 0, base = 0;
      for (let h = 0; h < H; h++) {
        const p = where[c][h];
        if (p > HALF - 3) break;
        // Only a real peak close to where the harmonic should be counts: the skirt of a neighbouring
        // note's peak is not this note (low notes are only a bin or two apart).
        const tol = (opts.tol ?? 0.7) + 0.012 * p;
        let v = 0;
        for (let b = Math.max(1, Math.floor(p - tol)); b <= Math.ceil(p + tol); b++) {
          const off = Math.abs(peakPos[b] - p);
          if (off <= tol && w[b] * (1 - 0.5 * (off / tol)) > v) v = w[b] * (1 - 0.5 * (off / tol));
        }
        if (!h) base = v;
        if (v > strongest) strongest = v;
        s += v * weights[h];
      }
      // A pitch with nothing at its own frequency is only the overtones of other notes lining up.
      return base < 0.2 * strongest ? s * 0.15 : s;
    };
    const peakPos = new Float32Array(HALF + 1); // for each bin that is a peak, where exactly it is
    const markPeaks = (w) => {
      peakPos.fill(-1e6);
      for (let k = 2; k < HALF - 1; k++) {
        if (w[k] <= 0 || w[k] < w[k - 1] || w[k] < w[k + 1]) continue;
        const a = Math.log(w[k - 1] + 1e-12), c0 = Math.log(w[k]), c = Math.log(w[k + 1] + 1e-12);
        peakPos[k] = k + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * c0 + c || 1)));
      }
    };
    const refine = (w, midi) => {
      let f0 = hz(midi);
      for (let pass = 0; pass < 2; pass++) {
        let num = 0, den = 0;
        for (let h = 1; h <= 10; h++) {
          const p = (h * f0) / binHz;
          if (p > HALF - 3) break;
          const wd = 1.5 + 0.004 * p;
          let b = -1, v = 0;
          for (let k = Math.ceil(p - wd); k <= Math.floor(p + wd); k++) if (w[k] > v) { v = w[k]; b = k; }
          if (b < 2 || b >= HALF - 1 || w[b] < w[b - 1] || w[b] < w[b + 1] || v <= 0) continue;
          const a = Math.log(w[b - 1] + 1e-12), c0 = Math.log(w[b] + 1e-12), c = Math.log(w[b + 1] + 1e-12);
          const d = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * c0 + c || 1)));
          num += v * (((b + d) * binHz) / h);
          den += v;
        }
        if (den > 0) f0 = num / den;
      }
      return midiOf(f0);
    };

    // Several pitches in each frame: the strongest, then what is left, and so on.
    const found = mags.map((m) => {
      let peak = 0;
      for (let b = 1; b < HALF; b++) if (m[b] > peak) peak = m[b];
      if (peak < floor) return [];
      const w = Float32Array.from(m), list = [];
      let reference = 0;
      for (let v = 0; v < voices; v++) {
        let best = -1, bestScore = 0;
        markPeaks(w);
        for (let c = 0; c < cands.length; c++) { const s = score(w, c); if (s > bestScore) { bestScore = s; best = c; } }
        if (best < 0) break;
        if (!v) reference = bestScore;
        else if (bestScore < reference * (opts.floorRatio ?? (0.05 + 0.2 * (1 - sens)))) break;
        const midi = refine(w, cands[best]), f0 = hz(midi);
        // What is left of a pitch already taken is not another note: clear it away and go on.
        if (list.some((o) => Math.abs(o.m - midi) < 0.7)) {
          for (let h = 1; ; h++) { const p = (h * f0) / binHz; if (p > HALF - 1) break; for (let b = Math.max(0, Math.floor(p - 2)); b <= Math.min(HALF, Math.ceil(p + 2)); b++) w[b] = 0; }
          continue;
        }
        // A pitch an octave (or more) under one already found, with little of its own, is only its overtones.
        const sub = list.some((o) => { const k = hz(o.m) / f0; return k > 1.5 && Math.abs(k - Math.round(k)) < 0.02 * Math.round(k) && bestScore < (opts.sub ?? 0.7) * o.s; });
        if (sub) {
          for (let h = 1; ; h++) { const p = (h * f0) / binHz; if (p > HALF - 1) break; for (let b = Math.max(0, Math.floor(p - 2)); b <= Math.min(HALF, Math.ceil(p + 2)); b++) w[b] = 0; }
          continue;
        }
        list.push({ m: midi, s: bestScore });
        // Only as much of each harmonic is taken as its neighbours say this note would have there. What
        // stands above that belongs to another note that shares the harmonic (an octave or a fifth up).
        const own = [];
        for (let h = 1; ; h++) {
          const p = (h * f0) / binHz;
          if (p > HALF - 3) break;
          const r = 1 + Math.floor(0.004 * p), mid = Math.round(p);
          let top2 = 0;
          for (let k = mid - r; k <= mid + r; k++) if (w[k] > top2) top2 = w[k];
          own.push(top2);
        }
        for (let h = 1; h <= own.length; h++) {
          const p = (h * f0) / binHz, at = h - 1, here = own[at];
          const near = [own[at - 1] ?? own[at + 1] ?? here, here, own[at + 1] ?? own[at - 1] ?? here];
          const expected = Math.min(here, (near[0] + near[1] + near[2]) / 3);
          const taken = here > 0 ? Math.min(1, (opts.take ?? 1) * (expected / here)) : 1;
          const wd = 2 + 0.004 * p;
          for (let b = Math.max(0, Math.floor(p - wd)); b <= Math.min(HALF, Math.ceil(p + wd)); b++) w[b] *= 1 - taken;
        }
      }
      return list;
    });

    // Follow the pitches from frame to frame.
    const done = [];
    let active = [];
    const finish = (t) => {
      while (t.s.length && t.s[t.s.length - 1] === 0) { t.s.pop(); t.m.pop(); }
      // What was cut off as played again, but only keeps dying away, was the tail of the note before.
      const later = t.s[Math.min(t.s.length - 1, 4)], tail = t.again && t.s.length > 1 && later < 0.7 * Math.max(t.s[0], t.s[1]);
      if (t.s.length >= minFrames && !tail) done.push(t);
    };
    for (let u = 0; u < count; u++) {
      const list = found[u], pairs = [];
      active.forEach((t, i) => list.forEach((c, j) => { const d = Math.abs(c.m - t.last); if (d < 0.9) pairs.push([d, i, j]); }));
      pairs.sort((a, b) => a[0] - b[0]);
      const usedT = new Set(), usedC = new Set(), next = [], matches = [];
      for (const [, i, j] of pairs) {
        if (usedT.has(i) || usedC.has(j)) continue;
        usedT.add(i); usedC.add(j);
        matches.push([i, j]);
      }
      // Other pitches starting up together, strongly, is a new chord or note being played.
      const top = Math.max(0, ...list.map((c) => c.s)), chordStarts = list.some((c, j) => !usedC.has(j) && c.s >= 0.4 * top);
      for (const [i, j] of matches) {
        const t = active[i], c = list[j], recent = t.s.slice(-3).filter((x) => x > 0);
        const struckAgain = t.s.length >= 4 && recent.length && c.s > 2.5 * Math.min(...recent) && Math.max(...t.s) >= 0.5 * c.s && t.s.indexOf(Math.max(...t.s)) < t.s.length - 1 && Math.min(...recent) < 0.8 * Math.max(...t.s);
        // A note that was dying away as a new chord arrives, and is still there, was played again with it.
        const before = t.s[t.s.length - 4], again = chordStarts && t.s.length >= 5 && before > 0 && t.s[t.s.length - 1] > 0 && t.s[t.s.length - 1] < 0.85 * before;
        if (struckAgain || again) {
          finish(t);
          next.push({ u0: u, m: [c.m], s: [c.s], last: c.m, miss: 0, again: !struckAgain });
        } else { t.m.push(c.m); t.s.push(c.s); t.last = c.m; t.miss = 0; next.push(t); }
      }
      active.forEach((t, i) => {
        if (usedT.has(i)) return;
        if (++t.miss > 2) finish(t);
        else { t.m.push(t.last); t.s.push(0); next.push(t); }
      });
      list.forEach((c, j) => { if (!usedC.has(j)) next.push({ u0: u, m: [c.m], s: [c.s], last: c.m, miss: 0 }); });
      active = next;
    }
    active.forEach(finish);

    // The same pitch struck again while it was still ringing shows as new energy at its own harmonics.
    // Each track is cut where that happens.
    {
      const ref = top * 1e-3, squash = (m) => Math.log1p(m / ref);
      // What the rest of the spectrum does at the same moment: another note starting, or a click, is not
      // this pitch being played again.
      const positive = new Float32Array(count * (HALF / 2 + 1));
      for (let u = 1; u < count; u++) for (let b = 0; b < HALF / 2; b++) { const d = squash(mags[u][b]) - squash(mags[u - 1][b]); positive[u * (HALF / 2 + 1) + b] = d > 0 ? d : 0; }
      const others = (u, f0) => {
        let sum = 0, count2 = 0;
        const skip = new Uint8Array(HALF / 2 + 1);
        for (let h = 1; h <= 40; h++) { const p = Math.round((h * f0) / binHz); if (p > HALF / 2 - 3) break; for (let b = p - 3; b <= p + 3; b++) skip[b] = 1; }
        for (let b = 2; b < HALF / 2; b++) if (!skip[b]) { sum += positive[u * (HALF / 2 + 1) + b]; count2++; }
        return count2 ? sum / count2 : 0;
      };
      const pieces = [];
      for (const t of done) {
        const n = t.m.length, flux = new Float32Array(n);
        for (let k = 1; k < n; k++) {
          const f0 = hz(t.m[k]), now = mags[t.u0 + k - first], was = mags[t.u0 + k - 1 - first];
          if (!now || !was) continue;
          let sum = 0, count = 0;
          for (let h = 1; h <= 10; h++) {
            const p = (h * f0) / binHz;
            if (p > HALF - 3) break;
            for (let b = Math.round(p) - 1; b <= Math.round(p) + 1; b++) { const d = squash(now[b]) - squash(was[b]); if (d > 0) sum += d; count++; }
          }
          flux[k] = count ? sum / count : 0;
        }
        const cuts = [];
        let last = 0;
        for (let k = opts.onsetFrom ?? 5; k < n - 2; k++) {
          if (k - last < Math.max(minFrames, opts.onsetFrom ?? 5)) continue;
          let before = 0;
          for (let j = Math.max(1, k - 6); j < k - 1; j++) before += flux[j];
          before /= Math.max(1, Math.min(5, k - 2));
          const peak = flux[k] >= flux[k - 1] && flux[k] >= flux[k + 1] && flux[k] >= flux[k + 2] * 0.9;
          if (peak && flux[k] > (opts.onsetRatio ?? 2.2) * before + (opts.onsetFloor ?? 0.25) && flux[k] > (opts.onsetWide ?? 1) * others(t.u0 + k - first, hz(t.m[k]))) { cuts.push(k); last = k; }
        }
        if (!cuts.length) { pieces.push(t); continue; }
        let from = 0;
        for (const k of [...cuts, n]) {
          pieces.push({ u0: t.u0 + from, m: t.m.slice(from, k), s: t.s.slice(from, k), last: t.m[k - 1] });
          from = k;
        }
      }
      done.length = 0;
      for (const p of pieces) if (p.s.length >= minFrames) done.push(p);
    }

    // A faint, short start to a note that follows on from it is the start of that note.
    done.sort((a, b) => a.u0 - b.u0);
    for (let i = 0; i < done.length; i++) {
      const A = done[i];
      if (A.s.length >= 10) continue;
      const j = done.findIndex((B, k) => k !== i && Math.abs(B.last - A.last) < 0.7 && B.u0 - (A.u0 + A.m.length) >= 0 && B.u0 - (A.u0 + A.m.length) <= 3 && Math.max(...A.s) < 0.3 * Math.max(...B.s));
      if (j < 0) continue;
      const B = done[j], gap = B.u0 - (A.u0 + A.m.length);
      B.m = [...A.m, ...Array(gap).fill(A.last), ...B.m];
      B.s = [...A.s, ...Array(gap).fill(0), ...B.s];
      B.u0 = A.u0;
      done.splice(i--, 1);
    }

    // The notes, with a steadier pitch line.
    const notes = done.sort((a, b) => a.u0 - b.u0).map((t, id) => {
      const m = t.m.map((v, i) => { const w = [t.m[Math.max(0, i - 1)], v, t.m[Math.min(t.m.length - 1, i + 1)]].sort((x, y) => x - y); return w[1]; });
      const sorted = m.slice().sort((a, b) => a - b), nf = m.length, u0 = t.u0 + first;
      return {
        id, u0, u1: u0 + nf - 1, nf, pitch: sorted[sorted.length >> 1], m, level: Math.max(...t.s),
        f0: Float32Array.from(m, hz), amps: new Float32Array(nf * HMAX), phases: new Float32Array(HMAX),
        buf: new Float32Array((nf - 1) * HOP + N), bufStart: u0 * HOP - HALF,
      };
    });

    // Second look at every frame: each note takes its harmonics, the rest is left over.
    const residual = new Float32Array(data.length), at = new Map();
    notes.forEach((n) => { for (let u = n.u0; u <= n.u1; u++) { if (!at.has(u)) at.set(u, []); at.get(u).push(n); } });
    const total = new Float32Array(HALF + 1), mine = new Map(), yr = new Float64Array(N), yi = new Float64Array(N);
    const put = (target, start, scale) => { // the frame in yr, windowed, onto the output
      for (let i = 0; i < N; i++) { const j = start + i; if (j >= 0 && j < target.length) target[j] += yr[i] * hann[i] * scale; }
    };
    const inverse = (re0, im0, gain) => { // gain(b) of each bin, with the mirror side
      for (let b = 0; b <= HALF; b++) {
        const g = gain(b);
        yr[b] = re0[b] * g; yi[b] = im0[b] * g;
        if (b > 0 && b < HALF) { yr[N - b] = re0[N - b] * g; yi[N - b] = im0[N - b] * g; }
      }
      DSP.fft(yr, yi, true);
    };
    for (let u = first; u <= last; u++) {
      spectrum(data, u * HOP, re, im);
      const mag = mags[u - first], list = at.get(u) || [];
      total.fill(0);
      for (const n of list) {
        const w = mine.get(n) || mine.set(n, new Float32Array(HALF + 1)).get(n);
        w.fill(0);
        const k = u - n.u0, f0 = n.f0[k];
        for (let h = 1; h <= HMAX; h++) {
          const p = (h * f0) / binHz;
          if (p > HALF - 3) break;
          // The whole width of the peak is taken (a sine in a Hann window spreads over about 4 bins), then a short fade.
          const flat = 2.2 + 0.004 * p, fade = 1.5;
          for (let b = Math.max(0, Math.ceil(p - flat - fade)); b <= Math.min(HALF, Math.floor(p + flat + fade)); b++) {
            const d = Math.abs(b - p), g = d <= flat ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (d - flat)) / fade);
            if (g > w[b]) w[b] = g;
          }
          // How strong this harmonic is, and (at the start) where in its cycle.
          const r = 1 + Math.floor(0.004 * p), mid = Math.round(p);
          let bb = mid, v = 0;
          for (let b = mid - r; b <= mid + r; b++) if (b > 0 && b < HALF && mag[b] > v) { v = mag[b]; bb = b; }
          let peak = v;
          if (bb > 1 && bb < HALF - 1 && v > 0) {
            const a = Math.log(mag[bb - 1] + 1e-12), c0 = Math.log(v), c = Math.log(mag[bb + 1] + 1e-12), d = (0.5 * (a - c)) / (a - 2 * c0 + c || 1);
            peak = Math.exp(c0 - 0.25 * (a - c) * Math.max(-0.5, Math.min(0.5, d)));
          }
          n.amps[k * HMAX + h - 1] = (4 * peak) / N;
          if (k === 0) n.phases[h - 1] = Math.atan2(im[bb], re[bb]);
        }
        for (let b = 0; b <= HALF; b++) total[b] += w[b];
      }
      for (const n of list) {
        const w = mine.get(n);
        inverse(re, im, (b) => (w[b] ? w[b] / Math.max(1, total[b]) : 0));
        put(n.buf, u * HOP - HALF - n.bufStart, 1 / 1.5);
      }
      inverse(re, im, (b) => 1 - Math.min(1, total[b]));
      put(residual, u * HOP - HALF, 1 / 1.5);
    }
    return { sr, length: data.length, notes, residual, HOP, N };
  }

  // ---------------------------------------------------------------- rebuilding
  // A note, moved by `shift` semitones and made `ratio` times as long, as a sum of sine waves.
  // Starts half a hop before the note's nominal start, scaled by ratio (see the instrument).
  // `formant` keeps the tone colour where it was: each harmonic's strength is read from the original
  // spectrum at the frequency it now has, rather than carried along with the pitch.
  function synth(note, sr, shift, ratio, formant = true, glide = null) {
    const nf = note.nf, L = Math.max(0.05, ratio);
    let r = 2 ** (shift / 12);
    // A glide starts the note `glide.semis` away from its pitch and slides in over `glide.ms`.
    const slide = (i) => (glide ? 2 ** ((shift + glide.semis * Math.max(0, 1 - i / ((glide.ms / 1000) * sr))) / 12) : 2 ** (shift / 12));
    const length = Math.max(1, Math.round((nf + 1) * HOP * L)), out = new Float32Array(length);
    const B = 32, phase = Float64Array.from(note.phases);
    const a = new Float32Array(HMAX), prev = new Float32Array(HMAX);
    // The frames are -1 .. nf (outside the real ones the strength is nothing).
    const frame = (k, into) => {
      into.fill(0);
      if (k < 0 || k > nf - 1) return note.f0[k < 0 ? 0 : nf - 1]; // silent, but the pitch carries on
      for (let h = 0; h < HMAX; h++) into[h] = note.amps[k * HMAX + h];
      return note.f0[k];
    };
    const f1 = new Float32Array(HMAX), f2 = new Float32Array(HMAX);
    const at = (q, into) => { // the strengths and pitch at frame position q (-1 .. nf)
      const k = Math.floor(q), f = q - k;
      const fa = frame(k, f1), fb = frame(k + 1, f2);
      for (let h = 0; h < HMAX; h++) into[h] = f1[h] * (1 - f) + f2[h] * f;
      return fa * (1 - f) + fb * f;
    };
    const shape = new Float32Array(HMAX), shapePrev = new Float32Array(HMAX);
    const harmonics = (f0, strengths, into) => { // the strength of each harmonic of the new pitch
      for (let h = 1; h <= HMAX; h++) {
        const freq = h * f0 * r;
        if (freq > sr * 0.45) { into[h - 1] = 0; continue; }
        if (!formant) { into[h - 1] = strengths[h - 1]; continue; }
        const u = freq / f0 - 1; // place along the original harmonics
        if (u < 0) into[h - 1] = strengths[0];
        else if (u >= HMAX - 1) into[h - 1] = 0;
        else { const i = Math.floor(u), f = u - i; into[h - 1] = strengths[i] * (1 - f) + strengths[i + 1] * f; }
      }
    };
    let f0a = at(0, a), f0b;
    harmonics(f0a, a, shapePrev);
    const step = 1 / (HOP * L);
    for (let i0 = 0; i0 < length; i0 += B) {
      r = slide(i0);
      f0a = at(i0 * step, a);
      f0b = at((i0 + B) * step, prev);
      harmonics(f0a, a, shapePrev);
      harmonics(f0b, prev, shape);
      const m = Math.min(B, length - i0);
      for (let h = 1; h <= HMAX; h++) {
        const s0 = shapePrev[h - 1], s1 = shape[h - 1];
        if (s0 === 0 && s1 === 0) { phase[h - 1] += (TAU * h * f0a * r * m) / sr; continue; }
        const inc = (TAU * h * f0a * r) / sr;
        let ph = phase[h - 1];
        for (let i = 0; i < m; i++) { out[i0 + i] += (s0 + ((s1 - s0) * i) / B) * Math.sin(ph); ph += inc; }
        phase[h - 1] = ph;
      }
    }
    return out;
  }

  const api = { analyse, synth, N, HOP, HMAX, hz, midiOf };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Notes = api;
})(this);
