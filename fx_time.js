// Delays, reverb, looper and moving-level effects, each defined once for morefx.js.
(function (root) {
  const M = root.MoreFx || require('./morefx.js');
  M.define(function timeGroup(root, add) { // must stand on its own: its source goes to the audio thread
    const TAU = Math.PI * 2;
    const clamp = (v, lo, hi) => (v > hi ? hi : v > lo ? v : lo);
    // Leaves anything up to full level alone, and bends what is over it (for feedback loops).
    const limit = (v) => (v > 1 ? 1 + Math.tanh(v - 1) : v < -1 ? -1 - Math.tanh(-1 - v) : v);
    // The share of the way a value moves each sample towards where it is wanted.
    const glide = (sr, seconds) => 1 - Math.exp(-1 / (sr * seconds));
    const pole = (sr, hz) => 1 - Math.exp((-TAU * Math.min(hz, sr * 0.45)) / sr);
    // The same two output arrays for as long as the blocks stay the same length.
    const outputs = () => { let out = null; return (n) => (out && out[0].length === n ? out : (out = [new Float32Array(n), new Float32Array(n)])); };
    // `d` samples behind the next place to be written.
    const tap = (buf, w, d) => {
      let at = w - d;
      if (at < 0) at += buf.length;
      const i = at | 0, a = buf[i >= buf.length ? 0 : i];
      return a + ((buf[i + 1 >= buf.length ? 0 : i + 1]) - a) * (at - i);
    };
    // Seeded numbers from 0 to 1.
    const seeded = (seed) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    // How long echoes take to die away.
    const rings = (seconds, feedback) => Math.min(30, seconds * (1 + Math.ceil(Math.log(0.001) / Math.log(clamp(feedback, 0.001, 0.97)))));

    // ------------------------------------------------------------ tape echo
    add('echo', {
      name: 'Tape echo', group: 'Delay and space', stereo: true,
      controls: [
        ['time', 'Time', 20, 2000, 1, 350, 'ms', 'log'],
        ['feedback', 'Feedback', 0, 1.05, 0.01, 0.45, ''],
        ['saturation', 'Saturation', 0, 1, 0.01, 0.35, ''],
        ['freq', 'Band frequency', 100, 8000, 1, 1200, 'Hz', 'log'],
        ['width', 'Band width', 0.5, 8, 0.1, 4, 'oct'],
        ['wow', 'Wow', 0, 1, 0.01, 0.2, ''],
        ['flutter', 'Flutter', 0, 1, 0.01, 0.15, ''],
        ['pingPong', 'Ping-pong', 0, 1, 0.01, 0, ''],
        ['mix', 'Dry / wet', 0, 1, 0.01, 0.35, ''],
      ],
      tail: (p) => rings(p.time / 1000, p.feedback),
      stream(sr) {
        const size = Math.ceil(2.1 * sr), a = new Float32Array(size), b = new Float32Array(size), out = outputs();
        const slide = glide(sr, 0.15), soft = glide(sr, 0.01);
        let w = 0, d = 0, fb = 0, mix = 0, pp = 0, wow = 0, flutter = 0, started = false;
        let lowA = 0, highA = 0, lowB = 0, highB = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0;
        return {
          process(p, left, right) {
            const n = left.length, o = out(n), want = clamp((p.time / 1000) * sr, 1, 2 * sr);
            if (!started) { d = want; fb = p.feedback; mix = p.mix; pp = p.pingPong; wow = p.wow; flutter = p.flutter; started = true; }
            const half = 2 ** (p.width / 2), hp = pole(sr, p.freq / half), lp = pole(sr, p.freq * half), drive = 0.3 + 3 * p.saturation;
            for (let i = 0; i < n; i++) {
              d += (want - d) * slide;
              fb += (p.feedback - fb) * soft; mix += (p.mix - mix) * soft; pp += (p.pingPong - pp) * soft;
              wow += (p.wow - wow) * soft; flutter += (p.flutter - flutter) * soft;
              // The tape never runs quite evenly.
              p1 = (p1 + (TAU * 0.55) / sr) % TAU; p2 = (p2 + (TAU * 1.31) / sr) % TAU;
              p3 = (p3 + (TAU * 6.7) / sr) % TAU; p4 = (p4 + (TAU * 11.3) / sr) % TAU;
              const moved = sr * (wow * (0.003 * Math.sin(p1) + 0.001 * Math.sin(p2)) + flutter * (0.00035 * Math.sin(p3) + 0.00015 * Math.sin(p4)));
              const at = clamp(d + moved, 1, size - 2), ha = tap(a, w, at), hb = tap(b, w, at);
              // Each pass round the loop goes through the band-pass and the tape.
              const xa = ha + (hb - ha) * pp, xb = hb + (ha - hb) * pp;
              highA += hp * (xa - highA); lowA += lp * (xa - highA - lowA);
              highB += hp * (xb - highB); lowB += lp * (xb - highB - lowB);
              const l = left[i], r = right[i], mono = (l + r) / 2;
              a[w] = l + (mono - l) * pp + Math.tanh(drive * fb * lowA) / drive;
              b[w] = r * (1 - pp) + Math.tanh(drive * fb * lowB) / drive;
              o[0][i] = l * (1 - mix) + ha * mix;
              o[1][i] = r * (1 - mix) + hb * mix;
              if (++w === size) w = 0;
            }
            return o;
          },
        };
      },
    });

    // ------------------------------------------------------------ filter delay
    const LINES = [['a', 'Left', 250, 0.4, -1, 900], ['b', 'Middle', 375, 0.35, 0, 1800], ['c', 'Right', 500, 0.4, 1, 3200]];
    add('filterdelay', {
      name: 'Filter delay', group: 'Delay and space', stereo: true,
      controls: [
        ...LINES.flatMap(([k, name, time, fb, pan, freq]) => [
          [`${k}Freq`, `${name}: frequency`, 60, 12000, 1, freq, 'Hz', 'log'],
          [`${k}Width`, `${name}: width`, 0.3, 8, 0.1, 2.5, 'oct'],
          [`${k}Time`, `${name}: time`, 1, 2000, 1, time, 'ms', 'log'],
          [`${k}Feedback`, `${name}: feedback`, 0, 0.95, 0.01, fb, ''],
          [`${k}Pan`, `${name}: pan`, -1, 1, 0.01, pan, ''],
          [`${k}Level`, `${name}: level`, 0, 1.5, 0.01, 0.6, ''],
        ]),
        ['dry', 'Dry level', 0, 1, 0.01, 1, ''],
      ],
      tail: (p) => Math.max(...['a', 'b', 'c'].map((k) => (p[`${k}Level`] ? rings(p[`${k}Time`] / 1000, p[`${k}Feedback`]) : 0))),
      stream(sr) {
        const size = Math.ceil(2.1 * sr), out = outputs(), slide = glide(sr, 0.05), soft = glide(sr, 0.01);
        const lines = ['a', 'b', 'c'].map((k) => ({ keys: ['Freq', 'Width', 'Time', 'Feedback', 'Pan', 'Level'].map((s) => k + s),
          buf: new Float32Array(size), d: 0, fb: 0, gl: 0, gr: 0, z1: 0, z2: 0 }));
        let w = 0, dry = 0, started = false;
        return {
          process(p, left, right) {
            const n = left.length, o = out(n);
            if (!started) dry = p.dry;
            let at = w, dryNow = dry;
            for (let i = 0; i < n; i++) { dryNow += (p.dry - dryNow) * soft; o[0][i] = left[i] * dryNow; o[1][i] = right[i] * dryNow; }
            dry = dryNow;
            for (let j = 0; j < 3; j++) {
              const line = lines[j], [freq, width, time, feedback, pan, level] = line.keys, buf = line.buf;
              const w0 = (TAU * Math.min(p[freq], sr * 0.45)) / sr, oct = 2 ** p[width], q = Math.sqrt(oct) / (oct - 1);
              const alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha, b0 = alpha / a0, a1 = (-2 * Math.cos(w0)) / a0, a2 = (1 - alpha) / a0;
              const want = clamp((p[time] / 1000) * sr, 1, 2 * sr);
              const wantL = p[level] * Math.min(1, 1 - p[pan]), wantR = p[level] * Math.min(1, 1 + p[pan]);
              let { d, fb, gl, gr, z1, z2 } = line;
              if (!started) { d = want; fb = p[feedback]; gl = wantL; gr = wantR; }
              at = w;
              for (let i = 0; i < n; i++) {
                d += (want - d) * slide; fb += (p[feedback] - fb) * soft; gl += (wantL - gl) * soft; gr += (wantR - gr) * soft;
                const x = tap(buf, at, d), y = b0 * x + z1;
                z1 = z2 - a1 * y; z2 = -b0 * x - a2 * y;
                const input = j === 0 ? left[i] : j === 2 ? right[i] : (left[i] + right[i]) / 2;
                buf[at] = limit(input + fb * y);
                o[0][i] += y * gl; o[1][i] += y * gr;
                if (++at === size) at = 0;
              }
              line.d = d; line.fb = fb; line.gl = gl; line.gr = gr; line.z1 = z1; line.z2 = z2;
            }
            w = at;
            started = true;
            return o;
          },
        };
      },
    });

    // ------------------------------------------------------------ hybrid reverb
    const SPACES = ['Room', 'Hall', 'Plate', 'Spring', 'Cathedral', 'Reverse', 'Loaded file'];
    const LOADED = SPACES.length - 1;
    // [seconds to die away, size of the algorithmic tail, brightness at the start and end (Hz), first reflections until (ms)]
    const SHAPES = [[0.6, 0.5, 9000, 3000, 30], [2.2, 1.2, 8000, 1500, 70], [1.8, 0.8, 14000, 4000, 0], [2, 0.9, 5000, 2000, 0], [4.5, 1.7, 6000, 800, 120], [1.2, 1, 10000, 5000, 0], [1.8, 1, 10000, 3000, 0]];

    // The response of a space, made in code: two sides of it.
    function space(which, decay, sr, ir) {
      if (which === LOADED && ir && ir.l && ir.l.length) {
        const step = ir.sr / sr, whole = Math.min(Math.floor(ir.l.length / step), Math.ceil(6 * sr));
        const length = Math.max(1, Math.floor(whole * Math.min(1, decay))), sides = [new Float32Array(length), new Float32Array(length)];
        const fade = Math.max(1, Math.floor(length * (decay < 1 ? 0.5 : 0.01)));
        [ir.l, ir.r && ir.r.length ? ir.r : ir.l].forEach((from, c) => {
          for (let i = 0; i < length; i++) {
            const at = i * step, k = at | 0, x = from[k] || 0, y = from[k + 1] || 0;
            sides[c][i] = (x + (y - x) * (at - k)) * Math.min(1, (length - i) / fade) || 0;
          }
        });
        return level(sides);
      }
      const kind = which === LOADED ? 0 : which, [rt, , bright, dark, early] = SHAPES[kind];
      // Made as far as 48 dB down (a reverse all the way), which keeps the convolution affordable.
      const whole = rt * decay * sr, length = Math.max(64, Math.floor(Math.min(6 * sr, kind === 5 ? whole : 0.8 * whole))), sides = [new Float32Array(length), new Float32Array(length)];
      sides.forEach((h, c) => {
        const random = seeded(1000 + 17 * kind + c), noise = () => random() * 2 - 1;
        let low = 0, k = 1;
        for (let i = 0; i < length; i++) {
          const t = i / (kind === 5 ? length : whole);
          if (!(i & 63)) k = pole(sr, bright * (dark / bright) ** t);
          low += k * (noise() - low);
          if (kind === 5) h[i] = low * Math.exp(-5 * (1 - t)) * Math.min(1, (length - i) / (0.005 * sr)); // swells, then stops
          else h[i] = low * Math.exp(-6.9 * t) * (kind === 3 ? 0.08 : 1);
          if (early) h[i] *= Math.min(1, i / ((early / 1000) * sr)) ** 2; // the tail builds up after the first reflections
        }
        if (early) {
          for (let j = 1; j <= 12; j++) {
            const at = Math.floor(((j - 1 + random()) / 12) * (early / 1000) * sr) + 1;
            if (at < length) h[at] += (random() < 0.5 ? -1 : 1) * (1 - (0.6 * j) / 12) * 1.2;
          }
        }
        if (kind === 3) { // a spring: the same chirp coming back again and again
          const apart = Math.floor((c ? 0.041 : 0.037) * sr), chirp = Math.floor(0.028 * sr);
          for (let at = 0; at < length; at += apart) {
            const gain = Math.exp((-6.9 * at) / whole);
            let phase = 0;
            for (let i = 0; i < chirp && at + i < length; i++) {
              const u = i / chirp;
              phase += (TAU * (4500 * (1 - u) ** 2 + 150)) / sr;
              h[at + i] += gain * Math.sin(phase) * Math.sin(Math.PI * u);
            }
          }
        }
        for (let i = Math.floor(length * 0.9); kind !== 5 && i < length; i++) h[i] *= (length - i) / (length * 0.1);
      });
      return level(sides);
    }
    // Brought to the same strength, whatever the space.
    function level(sides) {
      let energy = 0;
      for (const h of sides) for (let i = 0; i < h.length; i++) energy += h[i] * h[i];
      const gain = energy > 0 ? 0.7 / Math.sqrt(energy / 2) : 0;
      for (const h of sides) for (let i = 0; i < h.length; i++) h[i] *= gain;
      return sides;
    }

    // Convolution in equal blocks through an FFT. One side goes in the real part of the response and
    // the other in the imaginary part, so one transform back gives both. What comes out is a block late.
    function convolver(sr, B) {
      const N = B * 2, most = Math.ceil((7 * sr) / B) + 1;
      const cos = new Float64Array(B), sin = new Float64Array(B), rev = new Uint16Array(N);
      for (let k = 0; k < B; k++) { cos[k] = Math.cos((TAU * k) / N); sin[k] = Math.sin((TAU * k) / N); }
      for (let i = 1; i < N; i++) rev[i] = (rev[i >> 1] >> 1) | (i & 1 ? B : 0);
      function fft(re, im, sign) {
        for (let i = 0; i < N; i++) {
          const j = rev[i];
          if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
        }
        for (let half = 1; half < N; half <<= 1) {
          const step = B / half;
          for (let i = 0; i < N; i += half * 2) {
            for (let k = i, t = 0; k < i + half; k++, t += step) {
              const cr = cos[t], ci = sign * sin[t], h = k + half, xr = re[h] * cr - im[h] * ci, xi = re[h] * ci + im[h] * cr;
              re[h] = re[k] - xr; im[h] = im[k] - xi; re[k] += xr; im[k] += xi;
            }
          }
        }
      }
      const pastRe = new Float32Array(most * N), pastIm = new Float32Array(most * N);
      const sumRe = new Float64Array(N), sumIm = new Float64Array(N), re = new Float64Array(N), im = new Float64Array(N);
      const input = new Float64Array(N), outL = new Float32Array(B), outR = new Float32Array(B);
      let hRe = null, hIm = null, parts = 0, head = 0, at = 0, done = 1;
      // Adds the blocks of the response from `done` up to `to` to what is being gathered.
      function gather(to) {
        for (; done < to; done++) {
          let slot = head - done + 1;
          if (slot < 0) slot += most;
          const x = slot * N, h = done * N;
          for (let k = 0; k < N; k++) {
            const a = pastRe[x + k], b = pastIm[x + k], c = hRe[h + k], d = hIm[h + k];
            sumRe[k] += a * c - b * d; sumIm[k] += a * d + b * c;
          }
        }
      }
      return {
        load(sides) {
          parts = Math.min(most, Math.ceil(sides[0].length / B));
          hRe = new Float32Array(parts * N); hIm = new Float32Array(parts * N);
          for (let q = 0; q < parts; q++) {
            re.fill(0); im.fill(0);
            for (let i = 0; i < B; i++) { re[i] = sides[0][q * B + i] || 0; im[i] = sides[1][q * B + i] || 0; }
            fft(re, im, -1);
            hRe.set(re, q * N); hIm.set(im, q * N);
          }
          sumRe.fill(0); sumIm.fill(0); done = 1;
        },
        // One sample in; `out[0]`, `out[1]` are the two sides of what was heard a block ago.
        step(x, out) {
          out[0] = outL[at]; out[1] = outR[at];
          input[B + at] = x;
          at++;
          // The work is spread over the block, so that no one moment has all of it.
          if (!(at & 63) && at < B) gather(Math.min(parts, 1 + Math.ceil(((parts - 1) * at) / B)));
          if (at < B) return false;
          at = 0;
          gather(parts);
          head = (head + 1) % most;
          for (let k = 0; k < N; k++) { re[k] = input[k]; im[k] = 0; }
          fft(re, im, -1);
          pastRe.set(re, head * N); pastIm.set(im, head * N);
          for (let k = 0; k < N; k++) {
            const a = re[k], b = im[k], c = hRe[k], d = hIm[k];
            sumRe[k] += a * c - b * d; sumIm[k] += a * d + b * c;
          }
          fft(sumRe, sumIm, 1);
          for (let i = 0; i < B; i++) { outL[i] = sumRe[B + i] / N; outR[i] = sumIm[B + i] / N; }
          input.copyWithin(0, B);
          sumRe.fill(0); sumIm.fill(0); done = 1;
          return true;
        },
      };
    }

    add('hybrid', {
      name: 'Hybrid reverb', group: 'Delay and space', stereo: true,
      load: { label: 'Load impulse response', key: 'ir', seconds: 3 },
      controls: [
        ['space', 'Space', 0, LOADED, 1, 1, ''],
        ['blend', 'Convolution / algorithm', 0, 1, 0.01, 0.35, ''],
        ['predelay', 'Pre-delay', 0, 250, 1, 20, 'ms'],
        ['decay', 'Decay', 0.25, 2, 0.05, 1, 'x'],
        ['tone', 'Tone', 500, 18000, 1, 8000, 'Hz', 'log'],
        ['freeze', 'Freeze', 0, 1, 1, 0, ''],
        ['mix', 'Dry / wet', 0, 1, 0.01, 0.3, ''],
      ],
      choices: { space: SPACES, freeze: ['Off', 'On'] },
      tail(p) {
        if (p.freeze >= 0.5) return 30;
        const which = Math.round(p.space), ir = which === LOADED && p.ir && p.ir.l && p.ir.l.length ? p.ir : null;
        const rt = (ir ? ir.l.length / ir.sr : SHAPES[which === LOADED ? 0 : which][0]) * p.decay;
        return p.predelay / 1000 + Math.min(6, rt) + 0.1;
      },
      stream(sr) {
        const B = 512, conv = convolver(sr, B), out = outputs(), soft = glide(sr, 0.02), heard = new Float64Array(2);
        const preSize = Math.ceil(0.3 * sr), pre = [new Float32Array(preSize), new Float32Array(preSize)];
        const base = [1031, 1327, 1523, 1801, 2053, 2311, 2617, 2939];
        const lines = base.map((d) => new Float32Array(Math.ceil((d * 1.8 * sr) / 48000) + 2));
        const where = new Int32Array(8), long = new Int32Array(8), gains = new Float64Array(8), lows = new Float64Array(8), v = new Float64Array(8);
        let which = -1, decay = 0, seen, mark = 0, wait = 0, w = 0, dampL = 0, dampR = 0;
        let blend = 0, mix = 0, held = 0, fed = 0, started = false;
        const signature = (ir) => {
          if (!ir || !ir.l) return 0;
          let s = ir.l.length + ir.sr;
          for (let i = 0; i < 64; i++) s = s * 1.0001 + (ir.l[Math.floor((i * ir.l.length) / 64)] || 0);
          return s;
        };
        // Makes the space afresh if what it is made from has changed.
        function ready(p) {
          const now = Math.round(clamp(p.space, 0, LOADED)), long_ = Math.round(p.decay * 20) / 20;
          if (p.ir !== seen) { seen = p.ir; const s = signature(seen); if (s !== mark) { mark = s; if (now === LOADED) which = -1; } }
          if (now === which && long_ === decay) return;
          which = now; decay = long_;
          conv.load(space(which, decay, sr, seen));
          for (let j = 0; j < 8; j++) long[j] = Math.max(2, Math.min(lines[j].length - 1, Math.round((base[j] * SHAPES[which][1] * sr) / 48000)));
          wait = Math.floor(0.1 * sr); // not again straight away, however fast a knob is moved
        }
        return {
          process(p, left, right) {
            const n = left.length, o = out(n);
            if (!started) { ready(p); blend = p.blend; mix = p.mix; held = p.freeze >= 0.5 ? 1 : 0; started = true; }
            const frozen = p.freeze >= 0.5, lp = pole(sr, p.tone), rt = SHAPES[which][0] * decay;
            const predelay = clamp((p.predelay / 1000) * sr - B, 0, preSize - 2);
            for (let j = 0; j < 8; j++) gains[j] = 10 ** ((-3 * long[j]) / (Math.max(0.1, rt) * sr));
            const loud = 1.4 * Math.sqrt(Math.max(0.02, 1 - gains[3] * gains[3]));
            for (let i = 0; i < n; i++) {
              // Frozen, nothing more is let in, but only once there is something to hold.
              const l = left[i], r = right[i];
              if (Math.abs(l) + Math.abs(r) > 0.001 && fed < 0.5 * sr) fed++;
              const hold = frozen && fed >= 0.5 * sr;
              held += ((hold ? 1 : 0) - held) * soft;
              blend += (p.blend - blend) * soft; mix += (p.mix - mix) * soft;
              pre[0][w] = l * (1 - held); pre[1][w] = r * (1 - held);
              let at = w - (predelay | 0);
              if (at < 0) at += preSize;
              const inL = pre[0][at], inR = pre[1][at];
              if (++w === preSize) w = 0;
              if (wait > 0) wait--;
              if (conv.step((inL + inR) / 2, heard) && !wait) ready(p);
              let sum = 0;
              for (let j = 0; j < 8; j++) {
                const x = lines[j][where[j]];
                lows[j] += (hold ? 1 : lp) * (x - lows[j]);
                v[j] = lows[j] * (hold ? 1 : gains[j]);
                sum += v[j];
              }
              sum *= 0.25;
              for (let j = 0; j < 8; j++) {
                lines[j][where[j]] = v[j] - sum + (j & 1 ? inR : inL) * 0.5 * (1 - held);
                if (++where[j] >= long[j]) where[j] = 0;
              }
              const tailL = (v[0] - v[2] + v[4] - v[6]) * loud, tailR = (v[1] - v[3] + v[5] - v[7]) * loud;
              const share = blend + (1 - blend) * held;
              const wetL = heard[0] * (1 - share) + tailL * share, wetR = heard[1] * (1 - share) + tailR * share;
              dampL += lp * (wetL - dampL); dampR += lp * (wetR - dampR);
              o[0][i] = l * (1 - mix) + limit(dampL) * mix;
              o[1][i] = r * (1 - mix) + limit(dampR) * mix;
            }
            return o;
          },
        };
      },
    });

    // ------------------------------------------------------------ grain delay
    add('graindelay', {
      name: 'Grain delay', group: 'Delay and space', stereo: true,
      controls: [
        ['size', 'Grain size', 5, 300, 1, 90, 'ms', 'log'],
        ['time', 'Delay time', 1, 2000, 1, 250, 'ms', 'log'],
        ['spray', 'Spray', 0, 500, 1, 30, 'ms'],
        ['pitch', 'Pitch', -24, 24, 0.1, 7, 'st'],
        ['randomPitch', 'Random pitch', 0, 12, 0.1, 0.2, 'st'],
        ['frequency', 'Frequency', 1, 100, 0.1, 25, 'Hz', 'log'],
        ['feedback', 'Feedback', 0, 0.95, 0.01, 0.3, ''],
        ['mix', 'Dry / wet', 0, 1, 0.01, 0.4, ''],
      ],
      tail: (p) => rings((p.time + p.spray + p.size) / 1000, p.feedback),
      stream(sr) {
        const size = Math.ceil(6 * sr), a = new Float32Array(size), b = new Float32Array(size), out = outputs(), soft = glide(sr, 0.01);
        const window = Float32Array.from({ length: 1025 }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / 1024));
        const MOST = 48, pos = new Float64Array(MOST), rate = new Float64Array(MOST), age = new Float64Array(MOST), life = new Float64Array(MOST);
        const random = seeded(7);
        let w = 0, next = 0, fb = 0, mix = 0, norm = 1, started = false;
        return {
          process(p, left, right) {
            const n = left.length, o = out(n);
            const length = Math.max(8, (p.size / 1000) * sr), overlap = (p.size / 1000) * p.frequency, level = 1 / Math.max(1, overlap * 0.5);
            if (!started) { fb = p.feedback; mix = p.mix; norm = level; started = true; }
            for (let i = 0; i < n; i++) {
              if (--next <= 0) {
                next += sr / p.frequency;
                const first = random(), second = random();
                let free = 0;
                while (free < MOST && life[free]) free++;
                if (free < MOST) {
                  const r = clamp(2 ** ((p.pitch + p.randomPitch * (2 * second - 1)) / 12), 0.125, 8);
                  // A grain played faster than written must start far enough back not to catch up.
                  const back = clamp(Math.max(((p.time + p.spray * first) / 1000) * sr, length * (r - 1) + 2), 2, size - length - 2);
                  pos[free] = (w - back + size) % size; rate[free] = r; age[free] = 0; life[free] = length;
                }
              }
              let wetL = 0, wetR = 0;
              for (let g = 0; g < MOST; g++) {
                if (!life[g]) continue;
                const u = (age[g] / life[g]) * 1024, k = u | 0, env = window[k] + (window[k + 1] - window[k]) * (u - k);
                const at = pos[g], j = at | 0, j1 = j + 1 === size ? 0 : j + 1, f = at - j;
                wetL += env * (a[j] + (a[j1] - a[j]) * f);
                wetR += env * (b[j] + (b[j1] - b[j]) * f);
                pos[g] = at + rate[g] >= size ? at + rate[g] - size : at + rate[g];
                if (++age[g] >= life[g]) life[g] = 0;
              }
              norm += (level - norm) * soft; fb += (p.feedback - fb) * soft; mix += (p.mix - mix) * soft;
              wetL *= norm; wetR *= norm;
              const l = left[i], r = right[i];
              a[w] = limit(l + fb * wetL); b[w] = limit(r + fb * wetR);
              if (++w === size) w = 0;
              o[0][i] = l * (1 - mix) + wetL * mix;
              o[1][i] = r * (1 - mix) + wetR * mix;
            }
            return o;
          },
        };
      },
    });

    // ------------------------------------------------------------ looper
    const LOOP_MODES = ['Bypass', 'Record', 'Play', 'Overdub', 'Auto'];
    add('looper', {
      name: 'Looper', group: 'Glitch and patches', stereo: true,
      controls: [
        ['mode', 'Mode', 0, 4, 1, 4, ''],
        ['length', 'Loop length', 50, 8000, 1, 1000, 'ms', 'log'],
        ['overdub', 'Overdub feedback', 0, 1, 0.01, 0.9, ''],
        ['speed', 'Speed', -2, 2, 0.05, 1, 'x'],
        ['crossfade', 'Crossfade', 1, 200, 1, 15, 'ms'],
        ['level', 'Loop level', 0, 1.5, 0.01, 1, ''],
        ['dry', 'Input while playing', 0, 1, 0.01, 0, ''],
      ],
      choices: { mode: LOOP_MODES },
      tail(p) {
        return Math.round(p.mode) < 2 ? 0 : Math.min(30, (4 * p.length) / 1000 / Math.max(0.25, Math.abs(p.speed)));
      },
      stream(sr) {
        // The loop, with the bit that followed it kept after it, to fade across the wrap.
        const size = Math.ceil(8.3 * sr), a = new Float32Array(size), b = new Float32Array(size), out = outputs(), soft = glide(sr, 0.004);
        let mode = -1, taking = false, took = 0, takeLength = 0, have = 0, head = 0, last = -1;
        let wet = 0, dry = 1, write = 0, dub = 0, level = 0, speed = 1, started = false;
        const take = (length) => { a.fill(0); b.fill(0); taking = true; took = 0; takeLength = length; have = 0; head = 0; last = -1; };
        return {
          process(p, left, right) {
            const n = left.length, o = out(n), now = Math.round(clamp(p.mode, 0, 4));
            const wanted = Math.round((clamp(p.length, 50, 8000) / 1000) * sr), fadeMs = (clamp(p.crossfade, 1, 200) / 1000) * sr;
            if (!started) { level = p.level; speed = p.speed; started = true; }
            if (now !== mode) {
              if (now === 1 || ((now === 3 || now === 4) && !have && !taking)) take(wanted);
              if (now === 0 || now === 2) taking = false;
              mode = now;
            }
            const extra = Math.ceil((200 / 1000) * sr);
            for (let i = 0; i < n; i++) {
              const l = left[i], r = right[i];
              write += ((taking ? 1 : 0) - write) * soft;
              // Recording: the loop itself, then what came after it, for the crossfade.
              if (took < takeLength + extra && (taking || write > 0.001)) {
                a[took] = l * write; b[took] = r * write;
                took++;
                if (took <= takeLength) have = took;
                if (taking && took === takeLength) { head = 0; last = -1; }
                if (took === takeLength + extra) taking = false;
              }
              const length = Math.min(wanted, have);
              // (A take stopped early plays as far as it got.)
              const playing = length > 0 && mode >= 2 && (!taking || took >= takeLength);
              wet += ((playing ? 1 : 0) - wet) * soft;
              // With nothing to play, or while recording, what comes in is heard.
              const through = mode <= 1 || !playing ? 1 : mode === 3 ? 1 : p.dry;
              dry += (through - dry) * soft;
              level += (p.level - level) * soft; speed += (p.speed - speed) * soft;
              dub += ((playing && mode === 3 ? 1 : 0) - dub) * soft;
              let loopL = 0, loopR = 0;
              if (length > 0 && (playing || wet > 0.001)) {
                if (head >= length || head < 0) head -= Math.floor(head / length) * length;
                // (Past the end is what followed the loop when it was recorded.)
                const k = head | 0, f = head - k, k1 = k + 1;
                loopL = a[k] + (a[k1] - a[k]) * f; loopR = b[k] + (b[k1] - b[k]) * f;
                const fade = Math.min(fadeMs, length / 2);
                // (Not on a first pass run fast enough to get there before it has been recorded.)
                if (head < fade && length + k + 1 < took) {
                  const u = head / fade, q = length + k;
                  loopL = loopL * u + (a[q] + (a[q + 1] - a[q]) * f) * (1 - u);
                  loopR = loopR * u + (b[q] + (b[q + 1] - b[q]) * f) * (1 - u);
                }
                // Overdubbing lays the input over every sample the head passes.
                if (dub > 0.001 && k !== last) {
                  const step = speed < 0 ? -1 : 1;
                  let from = last < 0 || last >= length ? k : last + step;
                  if (from >= length) from = 0; else if (from < 0) from = length - 1;
                  for (let s = 0, j = from; s < 4; s++) {
                    const keep = 1 - dub * (1 - p.overdub);
                    a[j] = limit(a[j] * keep + l * dub); b[j] = limit(b[j] * keep + r * dub);
                    if (j < extra && length + j < size && took > length + j) {
                      a[length + j] = limit(a[length + j] * keep + l * dub); b[length + j] = limit(b[length + j] * keep + r * dub);
                    }
                    if (j === k) break;
                    j = (j + step + length) % length;
                  }
                }
                last = k;
                head += speed;
              }
              // A head standing still would only hold a level: fade it out.
              const gain = wet * level * Math.min(1, Math.abs(speed) * 20);
              o[0][i] = l * dry + loopL * gain;
              o[1][i] = r * dry + loopR * gain;
            }
            return o;
          },
        };
      },
    });

    // ------------------------------------------------------------ auto pan / tremolo
    add('autopan', {
      name: 'Auto pan / tremolo', group: 'Modulation and pitch', stereo: true,
      controls: [
        ['mode', 'Mode', 0, 1, 1, 0, ''],
        ['rate', 'Rate', 0.05, 40, 0.01, 2, 'Hz', 'log'],
        ['depth', 'Depth', 0, 1, 0.01, 0.8, ''],
        ['phase', 'Phase between sides', 0, 360, 1, 0, 'deg'],
        ['shape', 'Shape', 0, 5, 1, 0, ''],
        ['smoothing', 'Smoothing', 0, 100, 1, 3, 'ms'],
      ],
      choices: { mode: ['Pan', 'Tremolo'], shape: ['Sine', 'Triangle', 'Square', 'Saw up', 'Saw down', 'Random'] },
      stream(sr) {
        const out = outputs();
        const held = (c) => { const x = Math.sin(c * 12.9898 + 4.1414) * 43758.5453; return x - Math.floor(x); };
        const wave = (shape, at) => {
          const c = Math.floor(at), u = at - c;
          return shape === 0 ? 0.5 + 0.5 * Math.sin(TAU * u) : shape === 1 ? 1 - Math.abs(1 - 2 * ((u + 0.25) % 1))
            : shape === 2 ? (u < 0.5 ? 1 : 0) : shape === 3 ? u : shape === 4 ? 1 - u : held(c);
        };
        let at = 0, gl = 1, gr = 1, started = false;
        return {
          process(p, left, right) {
            const n = left.length, o = out(n), shape = Math.round(p.shape), pan = p.mode < 0.5, apart = p.phase / 360;
            const soft = p.smoothing > 0 ? glide(sr, p.smoothing / 1000) : 1;
            for (let i = 0; i < n; i++) {
              const a = wave(shape, at), b = wave(shape, at + apart);
              // Panning, the right side goes down as the left comes up; tremolo, they go together.
              const wantL = 1 - p.depth * (1 - a), wantR = 1 - p.depth * (pan ? b : 1 - b);
              if (!started) { gl = wantL; gr = wantR; started = true; }
              gl += (wantL - gl) * soft; gr += (wantR - gr) * soft;
              o[0][i] = left[i] * gl; o[1][i] = right[i] * gr;
              at += p.rate / sr;
            }
            return o;
          },
        };
      },
    });

    // ------------------------------------------------------------ chorus ensemble
    add('chorus', {
      name: 'Chorus ensemble', group: 'Modulation and pitch', stereo: true,
      controls: [
        ['mode', 'Mode', 0, 2, 1, 0, ''],
        ['voices', 'Voices', 2, 4, 1, 3, ''],
        ['rate', 'Rate', 0.05, 10, 0.01, 0.8, 'Hz', 'log'],
        ['depth', 'Depth', 0, 10, 0.1, 2.5, 'ms'],
        ['delay', 'Delay', 1, 40, 0.1, 12, 'ms'],
        ['feedback', 'Feedback', -0.9, 0.9, 0.01, 0.1, ''],
        ['width', 'Width', 0, 1, 0.01, 0.8, ''],
        ['mix', 'Dry / wet', 0, 1, 0.01, 0.5, ''],
      ],
      choices: { mode: ['Chorus', 'Ensemble', 'Vibrato'] },
      tail: (p) => rings((p.delay + p.depth) / 1000, Math.abs(p.feedback)),
      stream(sr) {
        const size = Math.ceil(0.07 * sr), a = new Float32Array(size), b = new Float32Array(size), out = outputs(), soft = glide(sr, 0.03);
        let w = 0, slow = 0, fast = 0, depth = 0, delay = 0, mix = 0, started = false;
        return {
          process(p, left, right) {
            const n = left.length, o = out(n), mode = Math.round(p.mode), voices = Math.round(clamp(p.voices, 2, 4));
            const vibrato = mode === 2, ensemble = mode === 1, wantMix = vibrato ? 1 : p.mix;
            if (!started) { depth = p.depth; delay = p.delay; mix = wantMix; started = true; }
            for (let i = 0; i < n; i++) {
              depth += (p.depth - depth) * soft; delay += (p.delay - delay) * soft; mix += (wantMix - mix) * soft;
              slow = (slow + p.rate / sr) % 1; fast = (fast + Math.min(12, p.rate * 7.3) / sr) % 1;
              let sumL = 0, sumR = 0, allL = 0, allR = 0, shareL = 0, shareR = 0;
              for (let v = 0; v < voices; v++) {
                const offset = vibrato ? 0 : v / voices, side = 0.25 * p.width;
                let swingL = Math.sin(TAU * (slow + offset)), swingR = Math.sin(TAU * (slow + offset + side));
                if (ensemble) {
                  swingL = 0.75 * swingL + 0.25 * Math.sin(TAU * (fast + offset));
                  swingR = 0.75 * swingR + 0.25 * Math.sin(TAU * (fast + offset + side));
                }
                // The voices are set a little apart, and spread from side to side.
                const base = delay * (vibrato ? 1 : 1 + 0.12 * v), pan = vibrato ? 0 : p.width * (v / (voices - 1) * 2 - 1);
                const dl = clamp(((base + depth * swingL) / 1000) * sr, 1, size - 2), dr = clamp(((base + depth * swingR) / 1000) * sr, 1, size - 2);
                const x = tap(a, w, dl), y = tap(b, w, dr), gl = Math.min(1, 1 - pan), gr = Math.min(1, 1 + pan);
                sumL += x * gl; sumR += y * gr; shareL += gl; shareR += gr; allL += x; allR += y;
              }
              const l = left[i], r = right[i];
              a[w] = limit(l + (p.feedback * allL) / voices); b[w] = limit(r + (p.feedback * allR) / voices);
              if (++w === size) w = 0;
              o[0][i] = l * (1 - mix) + (sumL / shareL) * mix;
              o[1][i] = r * (1 - mix) + (sumR / shareR) * mix;
            }
            return o;
          },
        };
      },
    });
  });
})(typeof self !== 'undefined' ? self : globalThis);
