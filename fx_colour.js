// Drive and colour: a guitar/bass amp, a speaker cabinet, an overdrive pedal, erosion, vinyl and Roar.
(function (root) {
  const M = root.MoreFx || require('./morefx.js');
  M.define(function colourFx(root, add) {
    const TAU = Math.PI * 2, GROUP = 'Drive and colour';
    const clamp = (v, lo, hi) => (v > hi ? hi : v > lo ? v : lo);
    const db = (v) => Math.pow(10, v / 20);
    const pick = (v, n) => clamp(Math.round(v) || 0, 0, n - 1);
    const soft = (x) => (x >= 3 ? 1 : x <= -3 ? -1 : (x * (27 + x * x)) / (27 + 9 * x * x)); // close to tanh
    const flush = (v) => (v < 1e-20 && v > -1e-20 ? 0 : v);
    const onePole = (f, sr) => 1 - Math.exp((-TAU * Math.min(f, 0.45 * sr)) / sr);

    // A stereo biquad (the audio cookbook's).
    function biquad() {
      let b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
      const z = new Float64Array(4);
      return {
        set(kind, f, q, gain, sr) {
          const w = (TAU * clamp(f, 5, 0.45 * sr)) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = Math.pow(10, gain / 40), s = 2 * Math.sqrt(A) * al;
          let n0, n1, n2, d0, d1, d2;
          if (kind === 'lp') { n1 = 1 - c; n0 = n2 = n1 / 2; d0 = 1 + al; d1 = -2 * c; d2 = 1 - al; }
          else if (kind === 'hp') { n1 = -1 - c; n0 = n2 = -n1 / 2; d0 = 1 + al; d1 = -2 * c; d2 = 1 - al; }
          else if (kind === 'bp') { n0 = al; n1 = 0; n2 = -al; d0 = 1 + al; d1 = -2 * c; d2 = 1 - al; }
          else if (kind === 'peak') { n0 = 1 + al * A; n1 = d1 = -2 * c; n2 = 1 - al * A; d0 = 1 + al / A; d2 = 1 - al / A; }
          else {
            const h = kind === 'high' ? -1 : 1; // low and high shelves mirror each other
            n0 = A * (A + 1 - h * (A - 1) * c + s); n1 = h * 2 * A * (A - 1 - h * (A + 1) * c); n2 = A * (A + 1 - h * (A - 1) * c - s);
            d0 = A + 1 + h * (A - 1) * c + s; d1 = -h * 2 * (A - 1 + h * (A + 1) * c); d2 = A + 1 + h * (A - 1) * c - s;
          }
          b0 = n0 / d0; b1 = n1 / d0; b2 = n2 / d0; a1 = d1 / d0; a2 = d2 / d0;
        },
        run(x, ch) {
          const k = ch * 2, y = b0 * x + z[k];
          z[k] = flush(b1 * x - a1 * y + z[k + 1]);
          z[k + 1] = flush(b2 * x - a2 * y);
          return y;
        },
      };
    }
    // Takes out any standing offset.
    function dcBlock(sr) {
      const r = Math.exp((-TAU * 12) / sr), z = new Float64Array(4);
      return (x, ch) => {
        const y = x - z[ch * 2] + r * z[ch * 2 + 1];
        z[ch * 2] = x;
        z[ch * 2 + 1] = flush(y);
        return y;
      };
    }
    // Twice the rate and back again through a half-band filter: 15 samples late in all.
    const LATE = 15;
    function oversampler() {
      const taps = new Float64Array(16);
      let sum = 0;
      for (let i = 0; i < 16; i++) {
        const k = 2 * i - 15;
        taps[i] = (Math.sin((Math.PI * k) / 2) / (Math.PI * k)) * (0.42 + 0.5 * Math.cos((Math.PI * k) / 16) + 0.08 * Math.cos((TAU * k) / 16));
        sum += taps[i];
      }
      for (let i = 0; i < 16; i++) taps[i] *= 0.5 / sum;
      const side = () => ({ x: new Float64Array(16), even: new Float64Array(16), odd: new Float64Array(16), at: 0 });
      const sides = [side(), side()], two = new Float64Array(2);
      return {
        up(v, ch) {
          const s = sides[ch];
          s.at = (s.at + 1) & 15;
          s.x[s.at] = v;
          let y = 0;
          for (let i = 0; i < 16; i++) y += taps[i] * s.x[(s.at - i) & 15];
          two[0] = 2 * y;
          two[1] = s.x[(s.at - 7) & 15];
          return two;
        },
        down(a, b, ch) {
          const s = sides[ch];
          s.even[s.at] = a;
          let y = 0.5 * s.odd[(s.at - 8) & 15];
          for (let i = 0; i < 16; i++) y += taps[i] * s.even[(s.at - i) & 15];
          s.odd[s.at] = b;
          return y;
        },
      };
    }
    // A stereo delay line read a fractional number of samples back.
    function line(longest) {
      let size = 4;
      while (size < longest + 4) size *= 2;
      const mask = size - 1, held = [new Float32Array(size), new Float32Array(size)], at = [0, 0];
      return {
        push(v, ch) { at[ch] = (at[ch] + 1) & mask; held[ch][at[ch]] = v; },
        whole(d, ch) { return held[ch][(at[ch] - d) & mask]; },
        read(d, ch) { // d of 1 or more
          const i = Math.floor(d), f = d - i, b = held[ch], j = at[ch] - i;
          const y0 = b[(j + 1) & mask], y1 = b[j & mask], y2 = b[(j - 1) & mask], y3 = b[(j - 2) & mask];
          return y1 + 0.5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0)));
        },
      };
    }
    function random(seed) {
      let s = seed | 0 || 1;
      return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 2147483648 - 1; };
    }
    // Calls `set` only when one of the settings it is worked out from has moved.
    function watch(keys, set) {
      const last = new Float64Array(keys.length).fill(NaN);
      return (p) => {
        let moved = false;
        for (let i = 0; i < keys.length; i++) if (last[i] !== +p[keys[i]]) { last[i] = +p[keys[i]]; moved = true; }
        if (moved) set(p);
      };
    }
    // The output blocks, remade only when the block length changes.
    function blocks(run) {
      let out = [new Float32Array(0), new Float32Array(0)];
      return (p, left, right) => {
        const n = left.length;
        if (out[0].length !== n) out = [new Float32Array(n), new Float32Array(n)];
        run(p, left, right || left, out[0], out[1], n);
        return out;
      };
    }

    // ------------------------------------------------------------ amp
    // stages, gain of each, bass cut going in and between, top between, tone stack centres, output
    const VOICES = [
      { name: 'Clean', stages: 1, gain: 1.4, inHp: 60, hp: 40, lp: 11000, tone: [110, 550, 2800], out: 0.75 },
      { name: 'Crunch', stages: 2, gain: 2.6, inHp: 100, hp: 90, lp: 9000, tone: [120, 700, 2500], out: 0.55 },
      { name: 'Lead', stages: 3, gain: 3.2, inHp: 130, hp: 130, lp: 7500, tone: [120, 800, 2400], out: 0.45 },
      { name: 'High gain', stages: 3, gain: 7, inHp: 170, hp: 180, lp: 7000, tone: [100, 600, 2600], out: 0.38 },
      { name: 'Bass', stages: 2, gain: 1.7, inHp: 30, hp: 30, lp: 6000, tone: [80, 450, 2000], out: 0.6 },
    ];
    // A valve stage: gives more one way than the other.
    const valve = (x) => (x > 0 ? soft(x) : 0.6 * soft(x / 0.6));
    const BIAS = 0.35, REST = valve(BIAS);
    add('amp', {
      name: 'Amp', group: GROUP,
      controls: [['voice', 'Voicing', 0, 4, 1, 1, ''], ['gain', 'Input gain', -12, 36, 0.5, 10, 'dB'], ['bass', 'Bass', 0, 1, 0.01, 0.5, ''],
        ['mid', 'Middle', 0, 1, 0.01, 0.5, ''], ['treble', 'Treble', 0, 1, 0.01, 0.55, ''], ['presence', 'Presence', 0, 1, 0.01, 0.4, ''],
        ['sag', 'Sag', 0, 1, 0.01, 0.35, ''], ['master', 'Master', -36, 12, 0.5, -3, 'dB']],
      choices: { voice: VOICES.map((v) => v.name) },
      latency: () => LATE,
      stream(sr) {
        const fast = 2 * sr, over = oversampler(), dry = dcBlock(sr);
        const inHp = biquad(), hp = [biquad(), biquad(), biquad()], lp = [biquad(), biquad(), biquad()];
        const low = biquad(), middle = biquad(), high = biquad(), presence = biquad();
        const env = [0, 0], attack = onePole(40, fast), release = onePole(1.5, fast);
        let voice = VOICES[1], drive = 1, master = 1, sag = 0;
        const update = watch(['voice', 'gain', 'bass', 'mid', 'treble', 'presence', 'sag', 'master'], (p) => {
          voice = VOICES[pick(p.voice, VOICES.length)];
          drive = db(p.gain); master = db(p.master) * voice.out; sag = clamp(p.sag, 0, 1);
          inHp.set('hp', voice.inHp, 0.7, 0, fast);
          for (let s = 0; s < 3; s++) { hp[s].set('hp', voice.hp, 0.6, 0, fast); lp[s].set('lp', voice.lp, 0.6, 0, fast); }
          low.set('low', voice.tone[0], 0.7, 24 * (p.bass - 0.5), fast);
          middle.set('peak', voice.tone[1], 0.7, 20 * (p.mid - 0.5) - 3, fast);
          high.set('high', voice.tone[2], 0.7, 24 * (p.treble - 0.5), fast);
          presence.set('high', 3800, 0.8, 9 * p.presence, fast);
        });
        const stage = (x, ch) => {
          let v = inHp.run(x, ch) * drive;
          for (let s = 0; s < voice.stages; s++) v = lp[s].run(hp[s].run(REST - valve(v * voice.gain + BIAS), ch), ch);
          v = high.run(middle.run(low.run(v, ch), ch), ch) * 1.4;
          // The power stage: its supply drops under load, so the ceiling comes down and it squashes.
          const level = Math.min(2, Math.abs(v));
          env[ch] = flush(env[ch] + (level > env[ch] ? attack : release) * (level - env[ch]));
          const supply = 1 - 0.6 * sag * Math.min(1, env[ch]);
          return presence.run(supply * soft(v / supply), ch);
        };
        return {
          process: blocks((p, left, right, outL, outR, n) => {
            update(p);
            for (let c = 0; c < 2; c++) {
              const from = c ? right : left, into = c ? outR : outL;
              for (let i = 0; i < n; i++) {
                const two = over.up(from[i], c), a = stage(two[0], c), b = stage(two[1], c);
                into[i] = dry(over.down(a, b, c), c) * master;
              }
            }
          }),
        };
      },
    });

    // ------------------------------------------------------------ cabinet
    // low resonance, its Q and lift, the boxy dip, the bite and its lift, where the top goes, level
    const CABS = [
      { name: '1x12 open', res: 110, q: 0.8, lift: 3, dip: 450, bite: 2600, by: 5, top: 5500, out: 0.9 },
      { name: '2x12', res: 95, q: 1, lift: 4, dip: 500, bite: 2300, by: 4, top: 5000, out: 0.85 },
      { name: '4x12 closed', res: 85, q: 1.3, lift: 5, dip: 420, bite: 2800, by: 5, top: 4500, out: 0.8 },
      { name: '1x15 bass', res: 55, q: 1.1, lift: 4, dip: 350, bite: 1800, by: 3, top: 3500, out: 0.9 },
      { name: '8x10 bass', res: 65, q: 1.2, lift: 5, dip: 600, bite: 2200, by: 4, top: 4200, out: 0.8 },
      { name: 'Small radio', res: 320, q: 1.6, lift: 6, dip: 900, bite: 2000, by: 6, top: 3800, out: 0.75 },
    ];
    const MICS = [
      { name: 'Cone centre', bite: 2, top: 1.15, bass: 0 }, { name: 'Cone edge', bite: -2, top: 0.8, bass: 1 },
      { name: 'Off axis', bite: -6, top: 0.6, bass: 0 }, { name: 'Behind', bite: -8, top: 0.35, bass: 4 },
    ];
    add('cab', {
      name: 'Cabinet', group: GROUP,
      controls: [['cabinet', 'Cabinet', 0, 5, 1, 2, ''], ['mic', 'Mic position', 0, 3, 1, 0, ''], ['distance', 'Mic distance', 0, 1, 0.01, 0.15, ''], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { cabinet: CABS.map((c) => c.name), mic: MICS.map((m) => m.name) },
      stream(sr) {
        const f = [biquad(), biquad(), biquad(), biquad(), biquad(), biquad(), biquad(), biquad()];
        const room = line(Math.ceil(0.006 * sr));
        // Reflections inside the box (fixed) and off the floor (further off with the mic).
        const first = Math.round(0.00062 * sr), second = Math.round(0.00137 * sr);
        let floor = 1, bounce = 0, level = 1, mix = 1;
        const update = watch(['cabinet', 'mic', 'distance', 'mix'], (p) => {
          const c = CABS[pick(p.cabinet, CABS.length)], m = MICS[pick(p.mic, MICS.length)], d = clamp(p.distance, 0, 1);
          f[0].set('hp', c.res * 0.75, 0.9, 0, sr);
          f[1].set('peak', c.res, c.q, c.lift, sr);
          f[2].set('peak', c.dip, 1.1, -4, sr);
          f[3].set('peak', c.bite, 1.4, c.by + m.bite, sr);
          f[4].set('lp', c.top * m.top, 1.3, 0, sr);
          f[5].set('lp', c.top * m.top * 1.25, 0.6, 0, sr);
          f[6].set('low', 180, 0.7, 6 * (1 - d) - 2 + m.bass, sr);
          f[7].set('high', 3500, 0.7, -6 * d, sr);
          floor = Math.max(1, Math.round((0.0008 + 0.0045 * d) * sr));
          bounce = 0.45 * d;
          level = c.out * (1 - 0.25 * d) * 0.8;
          mix = clamp(p.mix, 0, 1);
        });
        return {
          process: blocks((p, left, right, outL, outR, n) => {
            update(p);
            for (let c = 0; c < 2; c++) {
              const from = c ? right : left, into = c ? outR : outL;
              for (let i = 0; i < n; i++) {
                let v = from[i];
                for (let k = 0; k < 8; k++) v = f[k].run(v, c);
                room.push(v, c);
                const wet = (v + 0.22 * room.whole(first, c) - 0.14 * room.whole(second, c) + bounce * room.whole(floor, c)) * level;
                into[i] = from[i] + mix * (wet - from[i]);
              }
            }
          }),
        };
      },
    });

    // ------------------------------------------------------------ pedal
    const PEDALS = [
      { name: 'Overdrive', hp: 300, lp: 4500, least: 6, most: 40, out: 0.55 },
      { name: 'Distortion', hp: 140, lp: 6000, least: 14, most: 52, out: 0.45 },
      { name: 'Fuzz', hp: 60, lp: 8000, least: 20, most: 58, out: 0.45 },
    ];
    const quad = (x) => x / Math.sqrt(Math.sqrt(1 + x * x * x * x)); // a harder corner than a soft clip
    add('pedal', {
      name: 'Pedal', group: GROUP,
      controls: [['mode', 'Type', 0, 2, 1, 0, ''], ['drive', 'Drive', 0, 1, 0.01, 0.5, ''], ['tone', 'Tone', 0, 1, 0.01, 0.5, ''],
        ['level', 'Level', -24, 12, 0.5, -3, 'dB'], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { mode: PEDALS.map((m) => m.name) },
      latency: () => LATE,
      stream(sr) {
        const fast = 2 * sr, over = oversampler(), blocker = dcBlock(sr), held = line(LATE);
        const hp = biquad(), lp = biquad(), tone = biquad(), sag = [0, 0], swell = onePole(30, fast);
        let mode = 0, gain = 1, level = 1, mix = 1;
        const update = watch(['mode', 'drive', 'tone', 'level', 'mix'], (p) => {
          mode = pick(p.mode, PEDALS.length);
          const m = PEDALS[mode];
          gain = db(m.least + (m.most - m.least) * clamp(p.drive, 0, 1));
          hp.set('hp', m.hp, 0.6, 0, fast); lp.set('lp', m.lp, 0.6, 0, fast);
          tone.set('lp', 700 * Math.pow(14, clamp(p.tone, 0, 1)), 0.7, 0, fast);
          level = db(p.level) * m.out;
          mix = clamp(p.mix, 0, 1);
        });
        const clip = (x, ch) => {
          const v = lp.run(hp.run(x, ch), ch) * gain;
          let y;
          if (mode === 0) y = v / (1 + Math.abs(v)) + 0.3 * x; // diodes round a clean path
          else if (mode === 1) y = quad(v);
          else { // starved: the bias rides up with the signal, so one half is cut off short
            sag[ch] = flush(sag[ch] + swell * (Math.abs(v) - sag[ch]));
            const u = quad(2 * (v - 0.6 * sag[ch]));
            y = u > 0 ? u : 0.6 * u;
          }
          return tone.run(y, ch);
        };
        return {
          process: blocks((p, left, right, outL, outR, n) => {
            update(p);
            for (let c = 0; c < 2; c++) {
              const from = c ? right : left, into = c ? outR : outL;
              for (let i = 0; i < n; i++) {
                held.push(from[i], c);
                const two = over.up(from[i], c), a = clip(two[0], c), b = clip(two[1], c);
                const wet = blocker(over.down(a, b, c), c) * level, was = held.whole(LATE, c);
                into[i] = was + mix * (wet - was);
              }
            }
          }),
        };
      },
    });

    // ------------------------------------------------------------ erosion
    const erosionLate = (sr) => Math.round(0.0012 * sr);
    add('erosion', {
      name: 'Erosion', group: GROUP, stereo: true,
      controls: [['mode', 'Moved by', 0, 1, 1, 1, ''], ['freq', 'Frequency', 50, 18000, 1, 4000, 'Hz', 'log'], ['width', 'Width', 0.1, 4, 0.01, 1, 'oct'],
        ['amount', 'Amount', 0, 1, 0.01, 0.35, ''], ['stereo', 'Stereo', 0, 1, 0.01, 0.5, '']],
      choices: { mode: ['Sine', 'Noise'] },
      latency: (p, sr) => erosionLate(sr),
      stream(sr) {
        const base = erosionLate(sr), delay = line(base * 2 + 2), band = biquad(), noise = [random(7919), random(104729)];
        let phase = 0, step = 0, mode = 1, depth = 0, spread = 0, scale = 1;
        const update = watch(['mode', 'freq', 'width', 'amount', 'stereo'], (p) => {
          mode = pick(p.mode, 2);
          const f = clamp(p.freq, 20, 0.45 * sr), octaves = clamp(p.width, 0.1, 4), q = Math.sqrt(Math.pow(2, octaves)) / (Math.pow(2, octaves) - 1);
          step = f / sr;
          band.set('bp', f, q, 0, sr);
          // Brings the filtered noise to much the same strength whatever its width.
          scale = 0.6 / Math.sqrt(Math.min(1, (Math.PI * f) / (q * sr)) / 3);
          depth = clamp(p.amount, 0, 1) * (base - 1);
          spread = clamp(p.stereo, 0, 1);
        });
        return {
          process: blocks((p, left, right, outL, outR, n) => {
            update(p);
            for (let i = 0; i < n; i++) {
              let a, b;
              if (mode === 0) {
                a = Math.sin(TAU * phase);
                b = spread ? Math.sin(TAU * phase + spread * (Math.PI / 2)) : a;
                phase += step;
                phase -= Math.floor(phase);
              } else {
                const one = noise[0](), other = noise[1]();
                a = band.run(one, 0);
                b = band.run(one + spread * (other - one), 1);
                a = clamp(a * scale, -1, 1);
                b = clamp(b * scale, -1, 1);
              }
              delay.push(left[i], 0);
              delay.push(right[i], 1);
              outL[i] = delay.read(base + depth * a, 0);
              outR[i] = delay.read(base + depth * b, 1);
            }
          }),
        };
      },
    });

    // ------------------------------------------------------------ vinyl
    const vinylLate = (sr) => Math.round(0.006 * sr);
    const TURN = 1.8; // seconds for one turn at 33 1/3
    // Specks on one turn of the record: each a short click, some duller and longer.
    function specks(sr, seed, count, length, dull) {
      const size = Math.round(TURN * sr), out = [new Float32Array(size), new Float32Array(size)], next = random(seed);
      for (let k = 0; k < count; k++) {
        const at = Math.floor(((next() + 1) / 2) * size), loud = Math.pow((next() + 1) / 2, 2) * 0.85 + 0.15;
        const sign = next() < 0 ? -1 : 1, long = Math.max(2, Math.round(length * sr * (1 + (next() + 1)))), side = next() * 0.5;
        let v = 0;
        for (let i = 0; i < long * 5; i++) {
          v += dull * ((i < long ? sign * (1 - (2 * i) / long) + 0.5 * next() : 0) - v);
          const s = v * loud * Math.exp(-i / long), j = (at + i) % size;
          out[0][j] += s * (1 - Math.max(0, side));
          out[1][j] += s * (1 + Math.min(0, side));
        }
      }
      return out;
    }
    add('vinyl', {
      name: 'Vinyl', group: GROUP, stereo: true,
      controls: [['distortion', 'Tracing distortion', 0, 1, 0.01, 0.35, ''], ['wow', 'Wow', 0, 1, 0.01, 0.25, ''], ['flutter', 'Flutter', 0, 1, 0.01, 0.2, ''],
        ['crackle', 'Crackle', 0, 1, 0.01, 0.4, ''], ['dust', 'Dust', 0, 1, 0.01, 0.3, ''], ['hiss', 'Hiss', 0, 1, 0.01, 0.2, ''], ['rumble', 'Rumble', 0, 1, 0.01, 0.2, ''],
        ['highcut', 'High cut', 1000, 20000, 10, 11000, 'Hz', 'log'], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      latency: (p, sr) => vinylLate(sr),
      stream(sr) {
        const base = vinylLate(sr), warp = line(base * 2 + 4), held = line(base), top = biquad(), blocker = dcBlock(sr);
        const crackle = specks(sr, 1234567, 90, 0.00008, 0.9), dust = specks(sr, 7654321, 7, 0.0008, 0.25);
        const hissNoise = [random(31337), random(27183)], rumbleNoise = random(16180);
        const turn = crackle[0].length, slope = sr / (TAU * 5000), smooth = onePole(45, sr), last = [0, 0];
        let at = 0, wowAt = 0, flutterAt = 0, rumbleA = 0, rumbleB = 0;
        let dist = 0, wow = 0, flutter = 0, crack = 0, speck = 0, hiss = 0, rumble = 0, mix = 1;
        const update = watch(['distortion', 'wow', 'flutter', 'crackle', 'dust', 'hiss', 'rumble', 'highcut', 'mix'], (p) => {
          dist = clamp(p.distortion, 0, 1);
          wow = clamp(p.wow, 0, 1) * 0.0035 * sr;
          flutter = clamp(p.flutter, 0, 1) * 0.00025 * sr;
          crack = clamp(p.crackle, 0, 1) * 0.12;
          speck = clamp(p.dust, 0, 1) * 0.35;
          hiss = Math.pow(clamp(p.hiss, 0, 1), 2) * 0.03;
          rumble = clamp(p.rumble, 0, 1) * 0.6;
          top.set('lp', p.highcut, 0.7, 0, sr);
          mix = clamp(p.mix, 0, 1);
        });
        return {
          process: blocks((p, left, right, outL, outR, n) => {
            update(p);
            for (let i = 0; i < n; i++) {
              const seconds = at / sr;
              wowAt = Math.sin(TAU * seconds / TURN);
              flutterAt = 0.7 * Math.sin(TAU * 7.3 * seconds) + 0.3 * Math.sin(TAU * 11.9 * seconds);
              const back = base + wow * wowAt + flutter * flutterAt, spot = at % turn;
              rumbleA += smooth * (rumbleNoise() - rumbleA);
              rumbleB = flush(rumbleB + smooth * (rumbleA - rumbleB));
              for (let c = 0; c < 2; c++) {
                const x = (c ? right : left)[i];
                held.push(x, c);
                // The stylus pinches in the groove: the steeper the wave, the worse, so treble suffers most.
                const s = clamp((x - last[c]) * slope, -1, 1);
                last[c] = x;
                warp.push(x + dist * (0.7 * s * s + 0.9 * x * s), c);
                let v = blocker(warp.read(back, c), c);
                v += crack * crackle[c][spot] + speck * dust[c][spot] + hiss * hissNoise[c]();
                v = top.run(v, c) + rumble * rumbleB;
                const was = held.whole(base, c);
                (c ? outR : outL)[i] = was + mix * (v - was);
              }
              at++;
            }
          }),
        };
      },
    });

    // ------------------------------------------------------------ roar
    const SHAPES = ['Soft', 'Hard', 'Tube', 'Fold', 'Sine'];
    function curve(kind, x) {
      if (kind === 0) return soft(x);
      if (kind === 1) return x > 1 ? 1 : x < -1 ? -1 : x;
      if (kind === 2) return valve(x + 0.35) - valve(0.35);
      if (kind === 3) { const t = (x + 1) / 4; return 1 - 4 * Math.abs(t - Math.floor(t) - 0.5); }
      return Math.sin((Math.PI / 2) * x);
    }
    const ROUTES = ['Serial', 'Parallel', 'Multiband', 'Feedback'];
    const stageControls = (n, shape, drive, level) => [[`shape${n}`, `Stage ${n} shape`, 0, SHAPES.length - 1, 1, shape, ''],
      [`drive${n}`, `Stage ${n} drive`, 0, 36, 0.5, drive, 'dB'], [`level${n}`, `Stage ${n} level`, -24, 12, 0.5, level, 'dB']];
    add('roar', {
      name: 'Roar', group: GROUP,
      controls: [['routing', 'Routing', 0, 3, 1, 0, ''], ...stageControls(1, 0, 12, -3), ...stageControls(2, 2, 6, -3), ...stageControls(3, 3, 0, -6),
        ['feedback', 'Feedback', 0, 1.2, 0.01, 0.3, ''], ['freq', 'Feedback tune', 40, 4000, 1, 220, 'Hz', 'log'], ['res', 'Feedback focus', 0.3, 12, 0.1, 2, '', 'log'],
        ['comp', 'Feedback squash', 0, 1, 0.01, 0.5, ''], ['tone', 'Tone', -1, 1, 0.01, 0, ''], ['output', 'Output', -36, 12, 0.5, -2, 'dB'], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { routing: ROUTES, shape1: SHAPES, shape2: SHAPES, shape3: SHAPES },
      latency: () => LATE,
      tail: (p) => (p.feedback > 0 ? 1.5 : 0),
      stream(sr) {
        const fast = 2 * sr, over = oversampler(), blocker = dcBlock(sr), held = line(LATE);
        const comb = line(Math.ceil(fast / 40) + 2), band = biquad(), lows = biquad(), highs = biquad(), clear = dcBlock(fast);
        const shape = [0, 0, 0], drive = [1, 1, 1], level = [1, 1, 1];
        const env = [0, 0], split = [0, 0], attack = onePole(60, fast), release = onePole(3, fast), tilt = onePole(900, fast);
        let route = 0, amount = 0, period = 100, squash = 0, dark = 1, bright = 1, output = 1, mix = 1;
        lows.set('lp', 250, 0.6, 0, fast);
        highs.set('hp', 2500, 0.6, 0, fast);
        const update = watch(['routing', 'shape1', 'drive1', 'level1', 'shape2', 'drive2', 'level2', 'shape3', 'drive3', 'level3',
          'feedback', 'freq', 'res', 'comp', 'tone', 'output', 'mix'], (p) => {
          route = pick(p.routing, ROUTES.length);
          for (let s = 0; s < 3; s++) {
            shape[s] = pick(p[`shape${s + 1}`], SHAPES.length);
            drive[s] = db(p[`drive${s + 1}`]);
            level[s] = db(p[`level${s + 1}`]);
          }
          amount = clamp(p.feedback, 0, 1.2);
          const f = clamp(p.freq, 40, 4000);
          period = Math.max(1, fast / f - 1); // the loop itself is one sample
          band.set('bp', f, clamp(p.res, 0.3, 12), 0, fast);
          squash = clamp(p.comp, 0, 1);
          const t = clamp(p.tone, -1, 1);
          dark = 1 - 0.8 * Math.max(0, t);
          bright = 1 + Math.min(0, t) * 0.9 + Math.max(0, t);
          output = db(p.output);
          mix = clamp(p.mix, 0, 1);
        });
        const stage = (s, x) => curve(shape[s], x * drive[s]) * level[s];
        const one = (x, ch) => {
          comb.push(clear(split[ch], ch), ch);
          let back = band.run(comb.read(period, ch), ch);
          if (route === 3) back = stage(2, stage(1, back));
          const size = Math.abs(back);
          env[ch] = flush(env[ch] + (size > env[ch] ? attack : release) * (size - env[ch]));
          back /= 1 + squash * 6 * Math.max(0, env[ch] - 0.15);
          // Whatever the loop does, what comes back is never more than the amount.
          const v = x + amount * soft(back);
          let y;
          if (route === 0) y = stage(2, stage(1, stage(0, v)));
          else if (route === 1) y = 0.6 * (stage(0, v) + stage(1, v) + stage(2, v));
          else if (route === 2) {
            const low = lows.run(v, ch), high = highs.run(v, ch);
            y = stage(0, low) + stage(1, v - low - high) + stage(2, high);
          } else y = stage(0, v);
          split[ch] = y;
          return y;
        };
        const smooth = [0, 0];
        const toned = (y, ch) => {
          smooth[ch] = flush(smooth[ch] + tilt * (y - smooth[ch]));
          const v = dark * smooth[ch] + bright * (y - smooth[ch]), over = Math.abs(v) - 1.5;
          // However high the stage levels are set, what leaves them has a ceiling.
          return over <= 0 ? v : Math.sign(v) * (1.5 + soft(over));
        };
        return {
          process: blocks((p, left, right, outL, outR, n) => {
            update(p);
            for (let c = 0; c < 2; c++) {
              const from = c ? right : left, into = c ? outR : outL;
              for (let i = 0; i < n; i++) {
                held.push(from[i], c);
                const two = over.up(from[i], c), a = toned(one(two[0], c), c), b = toned(one(two[1], c), c);
                const wet = blocker(over.down(a, b, c), c) * output, was = held.whole(LATE, c);
                into[i] = was + mix * (wet - was);
              }
            }
          }),
        };
      },
    });
  });
})(typeof self !== 'undefined' ? self : globalThis);
