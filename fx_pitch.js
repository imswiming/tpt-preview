// Pitch, resonance and spectral effects (see morefx.js for the contract). Everything, the small FFT
// included, is inside pitchFx: its source text is what the audio thread is sent.
(function (root) {
  const M = root.MoreFx || require('./morefx.js');
  M.define(function pitchFx(root, add) {
    const TAU = 2 * Math.PI;
    const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const CHORD_NAMES = ['Single note', 'Octaves', 'Fifths', 'Major', 'Minor', 'Sus 4', 'Major 7th', 'Minor 7th'];
    const CHORDS = [[0], [0, 12, -12], [0, 7, 12], [0, 4, 7, 12], [0, 3, 7, 12], [0, 5, 7, 12], [0, 4, 7, 11], [0, 3, 7, 10]];
    const clamp = (v, lo, hi) => (v > hi ? hi : v > lo ? v : lo);
    const hz = (note) => 440 * 2 ** ((note - 69) / 12);
    const pow2 = (n) => 1 << Math.round(Math.log2(n));

    // The two output blocks, made afresh only when the block length changes.
    function outputs() {
      let pair = [new Float32Array(0), new Float32Array(0)];
      return (n) => (pair[0].length === n ? pair : (pair = [new Float32Array(n), new Float32Array(n)]));
    }

    function makeFft(n) {
      const cos = new Float64Array(n >> 1), sin = new Float64Array(n >> 1), rev = new Uint32Array(n);
      for (let k = 0; k < n >> 1; k++) { cos[k] = Math.cos((TAU * k) / n); sin[k] = Math.sin((TAU * k) / n); }
      for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | (i & 1 ? n >> 1 : 0);
      return (re, im, sign) => { // sign −1 forward, +1 back (not divided by n)
        for (let i = 1; i < n; i++) {
          const j = rev[i];
          if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
        }
        for (let len = 2; len <= n; len <<= 1) {
          const half = len >> 1, step = n / len;
          for (let i = 0; i < n; i += len) {
            for (let k = i, w = 0; k < i + half; k++, w += step) {
              const cr = cos[w], ci = sign * sin[w], h = k + half;
              const xr = re[h] * cr - im[h] * ci, xi = re[h] * ci + im[h] * cr;
              re[h] = re[k] - xr; im[h] = im[k] - xi;
              re[k] += xr; im[k] += xi;
            }
          }
        }
      };
    }

    // Stereo short-time transforms, four windows overlapping, late by n samples. `work(re, im)` changes
    // bins 0 … n/2 of both channels in place.
    function makeStft(n, work) {
      const hop = n >> 2, half = n >> 1, fft = makeFft(n);
      const win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / n));
      const ins = [new Float64Array(n), new Float64Array(n)], ola = [new Float64Array(n), new Float64Array(n)];
      const re = [new Float64Array(n), new Float64Array(n)], im = [new Float64Array(n), new Float64Array(n)];
      const wet = [0, 0];
      let at = 0;
      return {
        wet,
        tick(l, r) {
          for (let c = 0; c < 2; c++) {
            wet[c] = ola[c][at];
            ola[c][at] = 0;
            ins[c][at] = c ? r : l;
          }
          at = (at + 1) % n;
          if (at % hop) return;
          for (let c = 0; c < 2; c++) {
            for (let i = 0; i < n; i++) { re[c][i] = ins[c][(at + i) % n] * win[i]; im[c][i] = 0; }
            fft(re[c], im[c], -1);
          }
          work(re, im);
          for (let c = 0; c < 2; c++) {
            const a = re[c], b = im[c];
            b[0] = 0; b[half] = 0;
            for (let k = 1; k < half; k++) { a[n - k] = a[k]; b[n - k] = -b[k]; }
            fft(a, b, 1);
            for (let i = 0; i < n; i++) ola[c][(at + i) % n] += (a[i] * win[i]) / (1.5 * n);
          }
        },
      };
    }

    // A plain delay, for keeping the dry sound level with a late wet one.
    function makeDelay(size) {
      const ring = new Float64Array(size);
      let at = 0;
      return (x) => { const y = ring[at]; ring[at] = x; at = (at + 1) % size; return y; };
    }

    // ------------------------------------------------------------ pitch shifter
    const shiftSize = (p, sr) => pow2(sr / 48000 * [1024, 2048, 4096][clamp(Math.round(p.quality), 0, 2)]);

    function shiftStream(sr) {
      let N = 0, stft, dry, ch;
      let ratio = 1, fShift = 1, keep = true;
      const ring = [new Float64Array(Math.ceil(sr) + 2), new Float64Array(Math.ceil(sr) + 2)];
      let wr = 0;
      const out = outputs();

      function build(size) {
        N = size;
        const half = N >> 1, hop = N >> 2, bins = half + 1, wide = Math.max(1, Math.round((150 * N) / sr));
        const mag = new Float64Array(bins), phase = new Float64Array(bins), env = new Float64Array(bins), sum = new Float64Array(bins + 1);
        const yr = new Float64Array(bins), yi = new Float64Array(bins), peaks = new Int32Array(bins);
        ch = [0, 1].map(() => ({ last: new Float64Array(bins), theta: new Float64Array(bins), next: new Float64Array(bins) }));
        dry = [makeDelay(N), makeDelay(N)];
        const smooth = (from, to) => {
          sum[0] = 0;
          for (let k = 0; k < bins; k++) sum[k + 1] = sum[k] + from[k];
          for (let k = 0; k < bins; k++) {
            const a = Math.max(0, k - wide), b = Math.min(bins, k + wide + 1);
            to[k] = (sum[b] - sum[a]) / (b - a);
          }
        };
        const envAt = (x) => {
          if (x >= half) return env[half];
          const i = x | 0;
          return env[i] + (env[i + 1] - env[i]) * (x - i);
        };
        stft = makeStft(N, (re, im) => {
          for (let c = 0; c < 2; c++) {
            const a = re[c], b = im[c], s = ch[c];
            const shaping = keep ? ratio !== 1 || fShift !== 1 : fShift !== 1;
            for (let k = 0; k < bins; k++) { mag[k] = Math.sqrt(a[k] * a[k] + b[k] * b[k]); phase[k] = Math.atan2(b[k], a[k]); yr[k] = 0; yi[k] = 0; }
            if (shaping) { smooth(mag, yr); smooth(yr, env); yr.fill(0); }
            let count = 0;
            for (let k = 1; k < half; k++) {
              if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && (k < 2 || mag[k] > mag[k - 2]) && (k > half - 2 || mag[k] >= mag[k + 2])) peaks[count++] = k;
            }
            s.next.fill(0);
            let from = 0;
            for (let i = 0; i < count; i++) {
              const p = peaks[i], to = i + 1 < count ? (p + peaks[i + 1] + 1) >> 1 : bins;
              let off = phase[p] - s.last[p] - (TAU * p * hop) / N;
              off -= TAU * Math.round(off / TAU);
              const move = (p + (off * N) / (TAU * hop)) * (ratio - 1), d = Math.round(move);
              let theta = s.theta[p] + (TAU * move * hop) / N;
              theta -= TAU * Math.round(theta / TAU);
              const cr = Math.cos(theta), ci = Math.sin(theta);
              for (let k = from; k < to; k++) {
                s.next[k] = theta;
                const j = k + d;
                if (j < 0 || j > half) continue;
                let g = 1;
                if (shaping) g = Math.min(8, envAt(j / (keep ? fShift : ratio * fShift)) / (env[k] + 1e-9));
                yr[j] += g * (a[k] * cr - b[k] * ci);
                yi[j] += g * (a[k] * ci + b[k] * cr);
              }
              from = to;
            }
            const t = s.theta; s.theta = s.next; s.next = t;
            s.last.set(phase);
            for (let k = 0; k < bins; k++) { a[k] = yr[k]; b[k] = yi[k]; }
          }
        });
      }

      return {
        process(p, left, right) {
          const size = shiftSize(p, sr);
          if (size !== N) build(size);
          ratio = 2 ** ((p.semitones + p.fine / 100) / 12);
          fShift = 2 ** (p.formantShift / 12);
          keep = p.formant >= 0.5;
          const n = left.length, o = out(n), mix = p.mix, fb = clamp(p.feedback, 0, 0.9), len = ring[0].length;
          const lag = clamp(Math.round((p.delayMs / 1000) * sr), 1, len - 1);
          for (let i = 0; i < n; i++) {
            const l = left[i], r = right[i], back = (wr - lag + len) % len;
            stft.tick(l + fb * Math.tanh(ring[0][back]), r + fb * Math.tanh(ring[1][back]));
            const wl = stft.wet[0], wrr = stft.wet[1];
            ring[0][wr] = wl; ring[1][wr] = wrr;
            wr = (wr + 1) % len;
            o[0][i] = dry[0](l) * (1 - mix) + wl * mix;
            o[1][i] = dry[1](r) * (1 - mix) + wrr * mix;
          }
          return o;
        },
      };
    }

    add('pitchshift', {
      name: 'Pitch shifter', group: 'Modulation and pitch',
      controls: [['semitones', 'Semitones', -24, 24, 1, 7, ' st'], ['fine', 'Fine', -100, 100, 1, 0, ' cents'], ['formant', 'Keep formants', 0, 1, 1, 0, ''],
        ['formantShift', 'Formant shift', -12, 12, 0.5, 0, ' st'], ['quality', 'Grain size', 0, 2, 1, 1, ''], ['delayMs', 'Feedback delay', 0, 1000, 1, 250, ' ms'],
        ['feedback', 'Feedback', 0, 0.9, 0.01, 0, ''], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { formant: ['Off', 'On'], quality: ['Short (tight)', 'Medium', 'Long (smooth)'] },
      stream: (sr) => shiftStream(sr),
      latency: (p, sr) => shiftSize(p, sr),
      tail: (p) => (p.feedback > 0 ? Math.min(10, (Math.max(0.05, p.delayMs / 1000) * Math.log(0.001)) / Math.log(Math.min(0.9, p.feedback))) : 0),
    });

    // ------------------------------------------------------------ pitch detection (YIN)
    // The period, in samples of `x`, of the `size` + `most` samples that `get(i)` gives, or 0.
    function makeYin(most) {
      const d = new Float64Array(most + 2);
      return (get, size, least, top) => {
        let sum = 0, best = 0, low = 1e9, found = 0, end = 1;
        d[0] = 1;
        for (let t = 1; t <= top + 1; t++) {
          let e = 0;
          for (let i = 0; i < size; i++) { const v = get(i) - get(i + t); e += v * v; }
          sum += e;
          d[t] = sum > 0 ? (e * t) / sum : 1;
          end = t;
          if (t >= least && t <= top && d[t] < low) { low = d[t]; best = t; }
          if (found && d[t] > d[t - 1]) break;
          if (!found && t >= least && t <= top && d[t] < 0.15) found = t;
        }
        const t = found ? (d[end] > d[end - 1] ? end - 1 : end) : best;
        if (!t || (!found && low > 0.35)) return 0;
        const a = d[t - 1], b = d[t], c = d[t + 1] ?? b, bend = a - 2 * b + c;
        return t + (bend > 0 && t < end ? clamp((0.5 * (a - c)) / bend, -0.5, 0.5) : 0);
      };
    }

    // ------------------------------------------------------------ auto tune
    const SCALES = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10], [0, 2, 3, 5, 7, 8, 11], [0, 2, 4, 7, 9], [0, 3, 5, 7, 10], [0, 3, 5, 6, 7, 10]];
    const tuneMost = (sr) => Math.round(sr / 75);
    const tuneLate = (sr) => 4 * tuneMost(sr);

    function tuneStream(sr) {
      const most = tuneMost(sr), late = tuneLate(sr), least = Math.floor(sr / 1100), size = 1 << Math.ceil(Math.log2(late * 2 + 4 * most)), mask = size - 1;
      const xl = new Float64Array(size), xr = new Float64Array(size), mono = new Float64Array(size);
      const yl = new Float64Array(size), yr = new Float64Array(size), yw = new Float64Array(size);
      const dec = Math.max(1, Math.round(sr / 12000)), dMost = Math.ceil(most / dec), dLeast = Math.max(2, Math.floor(least / dec));
      const small = new Float64Array(2 * dMost + 4), yin = makeYin(dMost + 1);
      const hop = Math.round(sr * 0.005), unvoiced = Math.round(sr * 0.005), slots = Math.ceil((size / hop)) + 2;
      const periods = new Float64Array(slots).fill(unvoiced), ratios = new Float64Array(slots).fill(1);
      let n = 0, hops = 0, shift = 0, sung = false;
      let prev = 0, next = 0, ts = 0;
      const out = outputs();
      const smallAt = (i) => small[i];

      function detect(p) {
        // The last 2 × most samples, made coarser for the search, then the answer sharpened.
        const count = 2 * dMost + 2, first = n - count * dec;
        for (let i = 0; i < count; i++) {
          let v = 0;
          for (let j = 0; j < dec; j++) v += mono[(first + i * dec + j) & mask];
          small[i] = v / dec;
        }
        let power = 0;
        for (let i = 0; i < count; i++) power += small[i] * small[i];
        let period = power / count > 1e-6 ? yin(smallAt, dMost, dLeast, dMost - 1) * dec : 0;
        if (period && dec > 1) {
          const mid = Math.round(period), from = n - most - mid - dec - 1;
          let best = 0, low = Infinity, before = 0, after = 0, last = 0;
          for (let t = mid - dec; t <= mid + dec; t++) {
            let e = 0;
            for (let i = 0; i < most; i++) { const v = mono[(from + i) & mask] - mono[(from + i + t) & mask]; e += v * v; }
            if (e < low) { low = e; best = t; before = last; after = -1; } else if (t === best + 1) after = e;
            last = e;
          }
          const bend = before - 2 * low + after;
          period = best + (before > 0 && after >= 0 && bend > 0 ? clamp((0.5 * (before - after)) / bend, -0.5, 0.5) : 0);
        }
        let ratio = 1;
        if (period) {
          const note = 69 + 12 * Math.log2(sr / period / 440), scale = SCALES[clamp(Math.round(p.scale), 0, SCALES.length - 1)], key = Math.round(p.key);
          let target = note, near = 99;
          for (let m = Math.floor(note) - 6; m <= note + 7; m++) {
            if (scale.indexOf((((m - key) % 12) + 12) % 12) >= 0 && Math.abs(m - note) < near) { near = Math.abs(m - note); target = m; }
          }
          const want = target - note, glide = p.speed > 0 ? 1 - Math.exp(-hop / ((p.speed / 1000) * sr)) : 1;
          shift = sung ? shift + (want - shift) * glide : want * glide;
          ratio = 2 ** ((shift * p.amount + p.transpose) / 12);
        }
        sung = !!period;
        hops++;
        periods[hops % slots] = period || unvoiced;
        ratios[hops % slots] = ratio;
      }

      // Which detection was centred nearest to time t.
      const slot = (t) => clamp(Math.round((t + most) / hop), Math.max(0, hops - slots + 2), hops) % slots;

      // The next place in the input to cut a grain from: one period on, nudged to where the wave matches.
      function mark() {
        const period = periods[slot(next)];
        prev = next;
        let to = prev + Math.round(period);
        if (period !== unvoiced && prev > period) {
          const span = Math.round(period / 2), reach = Math.max(1, Math.round(period * 0.04));
          let best = -Infinity, at = 0;
          for (let o = -reach; o <= reach; o++) {
            let dot = 0, power = 1e-12;
            for (let i = -span; i < span; i++) { const v = mono[(to + o + i) & mask]; dot += v * mono[(prev + i) & mask]; power += v * v; }
            const score = dot / Math.sqrt(power) * (1 - 0.02 * Math.abs(o) / reach);
            if (score > best) { best = score; at = o; }
          }
          to += at;
        }
        next = to;
      }

      function grain(p) {
        while (next < ts) mark();
        const k = slot(ts), half = periods[k], ratio = ratios[k];
        const rate = clamp(2 ** (p.formantShift / 12) * (p.formant >= 0.5 ? 1 : ratio), 0.4, 2);
        // With nothing to change, a grain is taken from where it is put down: the input, untouched.
        const at = ratio === 1 && rate === 1 ? ts : ts - prev < next - ts ? prev : next;
        for (let o = Math.ceil(ts - half); o < ts + half; o++) {
          if (o < 0 || o < n - late) continue;
          const u = o - ts, w = 0.5 + 0.5 * Math.cos((Math.PI * u) / half), from = at + u * rate, i = Math.floor(from), f = from - i;
          const a = i & mask, b = (i + 1) & mask, j = o & mask;
          yl[j] += w * (xl[a] + (xl[b] - xl[a]) * f);
          yr[j] += w * (xr[a] + (xr[b] - xr[a]) * f);
          yw[j] += w;
        }
        ts += half / clamp(ratio, 0.25, 4);
      }

      return {
        process(p, left, right) {
          const len = left.length, o = out(len), mix = p.mix;
          for (let i = 0; i < len; i++) {
            const a = n & mask;
            xl[a] = left[i]; xr[a] = right[i]; mono[a] = 0.5 * (left[i] + right[i]);
            n++;
            if (n % hop === 0) detect(p);
            while (ts <= n - late + most) grain(p);
            const at = n - 1 - late;
            let l = 0, r = 0;
            if (at >= 0) {
              const j = at & mask, w = Math.max(1, yw[j]);
              const wl = yl[j] / w, wrr = yr[j] / w;
              l = xl[j] * (1 - mix) + wl * mix;
              r = xr[j] * (1 - mix) + wrr * mix;
              yl[j] = 0; yr[j] = 0; yw[j] = 0;
            }
            o[0][i] = l; o[1][i] = r;
          }
          return o;
        },
      };
    }

    add('autotune', {
      name: 'Auto tune', group: 'Modulation and pitch',
      controls: [['key', 'Key', 0, 11, 1, 0, ''], ['scale', 'Scale', 0, 6, 1, 0, ''], ['speed', 'Retune time', 0, 500, 1, 20, ' ms'], ['amount', 'Amount', 0, 1, 0.01, 1, ''],
        ['transpose', 'Transpose', -12, 12, 1, 0, ' st'], ['formant', 'Keep formants', 0, 1, 1, 1, ''], ['formantShift', 'Formant shift', -12, 12, 0.5, 0, ' st'], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { key: NAMES, scale: ['Chromatic', 'Major', 'Minor', 'Harmonic minor', 'Major pentatonic', 'Minor pentatonic', 'Blues'], formant: ['Off', 'On'] },
      stream: (sr) => tuneStream(sr),
      latency: (p, sr) => tuneLate(sr),
    });

    // ------------------------------------------------------------ tuner
    add('tuner', {
      name: 'Tuner', group: 'Modulation and pitch',
      controls: [['refHz', 'Reference A', 415, 466, 0.5, 440, ' Hz']],
      stream: () => {
        const pair = [null, null];
        return { process(p, left, right) { pair[0] = left; pair[1] = right; return pair; } };
      },
      // Draws the note, how far off it is and its frequency, from the latest mono samples.
      draw(g, w, h, samples, sr, p) {
        const dec = Math.max(1, Math.floor(sr / 22050)), count = Math.min(Math.floor(samples.length / dec), 2048), first = samples.length - count * dec;
        const x = new Float64Array(count);
        let power = 0;
        for (let i = 0; i < count; i++) {
          let v = 0;
          for (let j = 0; j < dec; j++) v += samples[first + i * dec + j];
          x[i] = v / dec;
          power += x[i] * x[i];
        }
        const most = Math.min(Math.ceil(sr / dec / 30), count >> 1), least = Math.max(2, Math.floor(sr / dec / 2000));
        const period = count > 64 && power / count > 1e-6 ? makeYin(most + 1)((i) => x[i], count - most - 2, least, most - 1) : 0;
        const freq = period ? sr / dec / period : 0, ref = p.refHz || 440;
        const note = freq ? 69 + 12 * Math.log2(freq / ref) : 0, near = Math.round(note), cents = freq ? 100 * (note - near) : 0;
        const colour = !freq ? '#777' : Math.abs(cents) < 5 ? '#4caf50' : '#ffb300';
        const cx = w / 2, base = h * 0.92, reach = Math.min(h * 0.42, w * 0.45);
        g.clearRect(0, 0, w, h);
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = colour;
        g.font = `bold ${Math.round(h * 0.28)}px sans-serif`;
        g.fillText(freq ? `${NAMES[((near % 12) + 12) % 12]}${Math.floor(near / 12) - 1}` : '–', cx, h * 0.2);
        g.font = `${Math.round(h * 0.09)}px sans-serif`;
        g.fillText(freq ? `${freq.toFixed(1)} Hz   ${cents >= 0 ? '+' : ''}${Math.round(cents)} cents` : 'no pitch', cx, h * 0.41);
        g.strokeStyle = '#777';
        g.lineWidth = 1;
        for (let c = -50; c <= 50; c += 10) {
          const a = (c / 50) * (Math.PI / 3), inner = c % 50 ? 0.92 : 0.86;
          g.beginPath();
          g.moveTo(cx + Math.sin(a) * reach * inner, base - Math.cos(a) * reach * inner);
          g.lineTo(cx + Math.sin(a) * reach, base - Math.cos(a) * reach);
          g.stroke();
        }
        const a = (clamp(cents, -50, 50) / 50) * (Math.PI / 3);
        g.strokeStyle = colour;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(cx, base);
        g.lineTo(cx + Math.sin(a) * reach * 0.96, base - Math.cos(a) * reach * 0.96);
        g.stroke();
      },
    });

    // ------------------------------------------------------------ spectral resonator
    const resSize = (sr) => pow2(sr * 0.085);

    function resStream(sr) {
      const N = resSize(sr), hop = N >> 2, half = N >> 1, MOST = 4 * 24 * 2, WIDE = 7;
      // For each ringing partial: where it is, the shape a steady sine there has, and how it turns and fades.
      const bank = [0, 1].map(() => ({
        from: new Int32Array(MOST), hr: new Float64Array(MOST * WIDE), hi: new Float64Array(MOST * WIDE), norm: new Float64Array(MOST),
        cr: new Float64Array(MOST), ci: new Float64Array(MOST), feed: new Float64Array(MOST), ar: new Float64Array(MOST), ai: new Float64Array(MOST), count: 0,
      }));
      const KEYS = ['note', 'chord', 'partials', 'stretch', 'decay', 'damping', 'detune'], want = {}, was = {}, yr = new Float64Array(half + 1), yi = new Float64Array(half + 1);
      let level = 1;
      const sinc = (x) => (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

      function tune(p) {
        const chord = CHORDS[clamp(Math.round(p.chord), 0, CHORDS.length - 1)], partials = clamp(Math.round(p.partials), 1, 24);
        const voices = p.detune > 0 ? 2 : 1;
        for (let c = 0; c < 2; c++) {
          const s = bank[c];
          let v = 0;
          for (const step of chord) {
            for (let h = 1; h <= partials; h++) {
              for (let u = 0; u < voices; u++) {
                // Two voices either side of the note, the pair a touch apart between left and right.
                const cents = voices > 1 ? p.detune * ((u ? 1 : -1) + (c ? 0.25 : -0.25)) : 0;
                const f = hz(p.note + step + cents / 100) * h ** (1 + 0.1 * p.stretch);
                if (f >= sr * 0.45) continue;
                const pos = (f * N) / sr, from = Math.max(1, Math.round(pos) - 3);
                let norm = 0;
                for (let j = 0; j < WIDE; j++) {
                  const d = from + j - pos, mag = N * (0.5 * sinc(d) + 0.25 * sinc(d - 1) + 0.25 * sinc(d + 1)), turn = -Math.PI * d * (1 - 1 / N);
                  s.hr[v * WIDE + j] = mag * Math.cos(turn);
                  s.hi[v * WIDE + j] = mag * Math.sin(turn);
                  norm += mag * mag;
                }
                const long = p.decay / (1 + p.damping * (h - 1) * 0.6), g = 10 ** ((-3 * hop) / (sr * long));
                s.from[v] = from;
                s.norm[v] = norm;
                s.cr[v] = g * Math.cos((TAU * f * hop) / sr);
                s.ci[v] = g * Math.sin((TAU * f * hop) / sr);
                s.feed[v] = (1 - g) ** 0.6 / Math.sqrt(h);
                v++;
              }
            }
          }
          s.ar.fill(0, v);
          s.ai.fill(0, v);
          s.count = v;
        }
        level = 6 / Math.sqrt(voices * Math.sqrt(chord.length));
      }

      const stft = makeStft(N, (re, im) => {
        let changed = false;
        for (let i = 0; i < KEYS.length; i++) {
          const key = KEYS[i];
          if (want[key] !== was[key]) { was[key] = want[key]; changed = true; }
        }
        if (changed) tune(want);
        for (let c = 0; c < 2; c++) {
          const s = bank[c], a = re[c], b = im[c];
          yr.fill(0);
          yi.fill(0);
          for (let v = 0; v < s.count; v++) {
            const from = s.from[v], at = v * WIDE;
            let er = 0, ei = 0;
            for (let j = 0; j < WIDE && from + j <= half; j++) {
              er += a[from + j] * s.hr[at + j] + b[from + j] * s.hi[at + j];
              ei += b[from + j] * s.hr[at + j] - a[from + j] * s.hi[at + j];
            }
            const k = s.feed[v] / s.norm[v], pr = s.ar[v];
            const nr = pr * s.cr[v] - s.ai[v] * s.ci[v] + er * k, ni = pr * s.ci[v] + s.ai[v] * s.cr[v] + ei * k;
            s.ar[v] = nr;
            s.ai[v] = ni;
            for (let j = 0; j < WIDE && from + j <= half; j++) {
              yr[from + j] += nr * s.hr[at + j] - ni * s.hi[at + j];
              yi[from + j] += nr * s.hi[at + j] + ni * s.hr[at + j];
            }
          }
          for (let k = 0; k <= half; k++) { a[k] = yr[k] * level; b[k] = yi[k] * level; }
        }
      });
      const dry = [makeDelay(N), makeDelay(N)], out = outputs();

      // A tone sitting right on a partial builds up a long way: rounded off above 0.7, never past 1.
      const soft = (v) => (v > 0.7 ? 0.7 + 0.3 * Math.tanh((v - 0.7) / 0.3) : v < -0.7 ? -0.7 + 0.3 * Math.tanh((v + 0.7) / 0.3) : v);

      return {
        process(p, left, right) {
          for (let i = 0; i < KEYS.length; i++) want[KEYS[i]] = p[KEYS[i]];
          const n = left.length, o = out(n), mix = p.mix;
          for (let i = 0; i < n; i++) {
            stft.tick(left[i], right[i]);
            o[0][i] = dry[0](left[i]) * (1 - mix) + soft(stft.wet[0]) * mix;
            o[1][i] = dry[1](right[i]) * (1 - mix) + soft(stft.wet[1]) * mix;
          }
          return o;
        },
      };
    }

    add('spectralres', {
      name: 'Spectral resonator', group: 'Resonance and spectral',
      controls: [['note', 'Tune (MIDI note)', 24, 96, 1, 48, ''], ['chord', 'Chord', 0, 7, 1, 0, ''], ['partials', 'Partials', 1, 24, 1, 10, ''], ['stretch', 'Stretch', -1, 1, 0.01, 0, ''],
        ['decay', 'Decay', 0.05, 10, 0.05, 1.5, ' s'], ['damping', 'Damping', 0, 1, 0.01, 0.3, ''], ['detune', 'Unison detune', 0, 50, 1, 6, ' cents'], ['mix', 'Dry/wet', 0, 1, 0.01, 0.5, '']],
      choices: { chord: CHORD_NAMES },
      stream: (sr) => resStream(sr),
      latency: (p, sr) => resSize(sr),
      tail: (p) => p.decay,
    });

    // ------------------------------------------------------------ spectral time
    const timeSize = (sr) => pow2(sr * 0.043);

    function timeStream(sr) {
      const N = timeSize(sr), hop = N >> 2, bins = (N >> 1) + 1, frames = Math.ceil((sr * 4) / hop) + 2;
      const lines = [0, 1].map(() => ({ re: new Float32Array(frames * bins), im: new Float32Array(frames * bins) }));
      // For freezing: the last frame heard, and each bin's held value and how it turns.
      const ice = [0, 1].map(() => ({ lr: new Float64Array(bins), li: new Float64Array(bins), hr: new Float64Array(bins), hi: new Float64Array(bins), ur: new Float64Array(bins), ui: new Float64Array(bins) }));
      const lag = new Int32Array(bins), want = { timeMs: 0, tilt: 0, spread: 0 }, was = {};
      let m = 0, feedback = 0, freeze = false, held = false, heard = 0;

      function delays(p) {
        const base = ((p.timeMs / 1000) * sr) / hop;
        for (let k = 0; k < bins; k++) {
          const octaves = Math.log2(Math.max(50, (k * sr) / N) / 1000);
          // The same scatter every time: a hash of the bin, changing every few bins.
          const dice = ((Math.imul((k >> 2) + 1, 2654435761) >>> 0) / 4294967296) * 2 - 1;
          lag[k] = clamp(Math.round(base * 2 ** (p.tilt * octaves * 0.3 + p.spread * dice)), 1, frames - 1);
        }
      }

      const stft = makeStft(N, (re, im) => {
        let power = 0;
        for (let k = 0; k < bins; k++) power += re[0][k] * re[0][k] + re[1][k] * re[1][k];
        heard = power > 1e-4 ? heard + 1 : 0;
        const take = freeze && !held && heard >= 4;
        if (take) held = true;
        if (!freeze) held = false;
        if (want.timeMs !== was.timeMs || want.tilt !== was.tilt || want.spread !== was.spread) {
          was.timeMs = want.timeMs; was.tilt = want.tilt; was.spread = want.spread;
          delays(want);
        }
        const row = m % frames;
        for (let c = 0; c < 2; c++) {
          const a = re[c], b = im[c], line = lines[c], z = ice[c];
          for (let k = 0; k < bins; k++) {
            const xr = a[k], xi = b[k];
            if (take) {
              const tr = xr * z.lr[k] + xi * z.li[k], ti = xi * z.lr[k] - xr * z.li[k], size = Math.sqrt(tr * tr + ti * ti);
              z.ur[k] = size > 1e-20 ? tr / size : 1;
              z.ui[k] = size > 1e-20 ? ti / size : 0;
              z.hr[k] = xr;
              z.hi[k] = xi;
            }
            z.lr[k] = xr;
            z.li[k] = xi;
            const old = ((m - lag[k] + frames) % frames) * bins + k, er = m >= lag[k] ? line.re[old] : 0, ei = m >= lag[k] ? line.im[old] : 0;
            line.re[row * bins + k] = (freeze ? 0 : xr) + feedback * er;
            line.im[row * bins + k] = (freeze ? 0 : xi) + feedback * ei;
            if (held) {
              const hr = z.hr[k] * z.ur[k] - z.hi[k] * z.ui[k];
              z.hi[k] = z.hr[k] * z.ui[k] + z.hi[k] * z.ur[k];
              z.hr[k] = hr;
              a[k] = hr;
              b[k] = z.hi[k];
            } else {
              a[k] = er;
              b[k] = ei;
            }
          }
        }
        m++;
      });
      const dry = [makeDelay(N), makeDelay(N)], out = outputs();

      return {
        process(p, left, right) {
          want.timeMs = p.timeMs; want.tilt = p.tilt; want.spread = p.spread;
          feedback = clamp(p.feedback, 0, 0.95);
          freeze = p.freeze >= 0.5;
          const n = left.length, o = out(n), mix = p.mix;
          for (let i = 0; i < n; i++) {
            stft.tick(left[i], right[i]);
            o[0][i] = dry[0](left[i]) * (1 - mix) + stft.wet[0] * mix;
            o[1][i] = dry[1](right[i]) * (1 - mix) + stft.wet[1] * mix;
          }
          return o;
        },
      };
    }

    add('spectraltime', {
      name: 'Spectral time', group: 'Resonance and spectral',
      controls: [['timeMs', 'Time', 20, 2000, 1, 300, ' ms'], ['tilt', 'Tilt (highs longer)', -1, 1, 0.01, 0.3, ''], ['spread', 'Spread', 0, 1, 0.01, 0.2, ''],
        ['feedback', 'Feedback', 0, 0.95, 0.01, 0.4, ''], ['freeze', 'Freeze', 0, 1, 1, 0, ''], ['mix', 'Dry/wet', 0, 1, 0.01, 0.5, '']],
      choices: { freeze: ['Off', 'On'] },
      stream: (sr) => timeStream(sr),
      latency: (p, sr) => timeSize(sr),
      tail: (p) => Math.min(10, (p.timeMs / 1000) * (p.feedback > 0 ? Math.max(1, Math.log(0.001) / Math.log(Math.min(0.95, p.feedback))) : 1)),
    });

    // ------------------------------------------------------------ vocoder
    function vocoderStream(sr) {
      const MOST = 40, SAW = 0, PULSE = 1, NOISE = 2, RIGHT = 3;
      // Two band-passes in a row for each band, on the voice and on the carrier.
      const ab0 = new Float64Array(MOST), aa1 = new Float64Array(MOST), aa2 = new Float64Array(MOST);
      const sb0 = new Float64Array(MOST), sa1 = new Float64Array(MOST), sa2 = new Float64Array(MOST);
      const za = new Float64Array(MOST * 4), zs = new Float64Array(MOST * 4), env = new Float64Array(MOST);
      const phases = new Float64Array(4), steps = new Float64Array(4);
      let bands = 0, shift = NaN, note = NaN, chordAt = NaN, voices = 1, seed = 22222, h1 = 0, h2 = 0, hx1 = 0, hx2 = 0;
      const out = outputs();
      // A second-order high-pass above the formants, for letting consonants through.
      const hw = (TAU * Math.min(5000, sr * 0.3)) / sr, halpha = Math.sin(hw) / 1.414, ha0 = 1 + halpha;
      const hb = (1 + Math.cos(hw)) / 2 / ha0, ha1 = (-2 * Math.cos(hw)) / ha0, ha2 = (1 - halpha) / ha0;

      function filters(count, st) {
        const low = 90, high = Math.min(11000, sr * 0.4), ratio = (high / low) ** (1 / (count - 1));
        // As wide as the gap to the next band.
        const q = Math.sqrt(ratio) / (ratio - 1);
        const set = (k, f, b0, a1, a2) => {
          const w = (TAU * clamp(f, 30, sr * 0.45)) / sr, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
          b0[k] = alpha / a0; a1[k] = (-2 * Math.cos(w)) / a0; a2[k] = (1 - alpha) / a0;
        };
        for (let k = 0; k < count; k++) {
          set(k, low * ratio ** k, ab0, aa1, aa2);
          set(k, low * ratio ** k * 2 ** (st / 12), sb0, sa1, sa2);
        }
        if (count !== bands) { za.fill(0); zs.fill(0); env.fill(0); }
        bands = count;
        shift = st;
      }
      const band = (z, j, x, b0, a1, a2) => {
        const y = b0 * x + z[j];
        z[j] = z[j + 1] - a1 * y;
        z[j + 1] = -b0 * x - a2 * y;
        return y;
      };
      const blep = (t, dt) => {
        if (t < dt) { const u = t / dt; return u + u - u * u - 1; }
        if (t > 1 - dt) { const u = (t - 1) / dt; return u * u + u + u + 1; }
        return 0;
      };

      return {
        process(p, left, right) {
          const count = clamp(Math.round(p.bandCount), 4, MOST), st = Math.round(p.formantShift * 10) / 10;
          if (count !== bands || st !== shift) filters(count, st);
          if (p.note !== note || p.chord !== chordAt) {
            note = p.note; chordAt = p.chord;
            const chord = CHORDS[clamp(Math.round(p.chord), 0, CHORDS.length - 1)];
            voices = chord.length;
            for (let v = 0; v < voices; v++) steps[v] = Math.min(0.45, hz(note + chord[v]) / sr);
          }
          const kind = clamp(Math.round(p.carrier), 0, 3), n = left.length, o = out(n), mix = p.mix, unv = p.unvoiced;
          const up = 1 - Math.exp(-1 / (Math.max(0.1, p.attack) * 0.001 * sr)), down = 1 - Math.exp(-1 / (Math.max(1, p.release) * 0.001 * sr));
          const level = 32 * Math.sqrt(count / 20);
          for (let i = 0; i < n; i++) {
            const l = left[i], r = right[i], voice = kind === RIGHT ? l : 0.5 * (l + r);
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            let car = 0;
            if (kind === RIGHT) car = r;
            else if (kind === NOISE) car = (seed / 2147483648 - 1) * 0.5;
            else {
              for (let v = 0; v < voices; v++) {
                const dt = steps[v];
                let t = phases[v] + dt;
                if (t >= 1) t -= 1;
                phases[v] = t;
                if (kind === SAW) car += 2 * t - 1 - blep(t, dt);
                else car += (t < 0.2 ? 1.6 : -0.4) + 2 * 0.5 * (blep(t, dt) - blep((t + 0.8) % 1, dt));
              }
              car *= 0.5 / Math.sqrt(voices);
            }
            let sum = 0;
            for (let k = 0; k < count; k++) {
              const j = k * 4;
              const m = Math.abs(band(za, j + 2, band(za, j, voice, ab0[k], aa1[k], aa2[k]), ab0[k], aa1[k], aa2[k]));
              env[k] += (m - env[k]) * (m > env[k] ? up : down);
              sum += env[k] * band(zs, j + 2, band(zs, j, car, sb0[k], sa1[k], sa2[k]), sb0[k], sa1[k], sa2[k]);
            }
            const hiss = hb * (voice - 2 * hx1 + hx2) - ha1 * h1 - ha2 * h2;
            hx2 = hx1; hx1 = voice; h2 = h1; h1 = hiss;
            const wet = sum * level + hiss * unv;
            o[0][i] = l * (1 - mix) + wet * mix;
            // With the carrier on the right input, the dry sound is the voice alone.
            o[1][i] = (kind === RIGHT ? l : r) * (1 - mix) + wet * mix;
          }
          return o;
        },
      };
    }

    add('vocoder', {
      name: 'Vocoder', group: 'Resonance and spectral',
      controls: [['carrier', 'Carrier', 0, 3, 1, 0, ''], ['bandCount', 'Bands', 4, 40, 1, 24, ''], ['note', 'Carrier note (MIDI)', 24, 84, 1, 45, ''], ['chord', 'Chord', 0, 7, 1, 4, ''],
        ['attack', 'Attack', 0.1, 100, 0.1, 5, ' ms'], ['release', 'Release', 1, 500, 1, 40, ' ms'], ['formantShift', 'Formant shift', -12, 12, 0.5, 0, ' st'],
        ['unvoiced', 'Consonants through', 0, 1, 0.01, 0.3, ''], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { carrier: ['Saw chord', 'Pulse chord', 'Noise', 'Right input'], chord: CHORD_NAMES },
      stream: (sr) => vocoderStream(sr),
      tail: (p) => p.release / 1000,
    });
  });
})(typeof self !== 'undefined' ? self : globalThis);
