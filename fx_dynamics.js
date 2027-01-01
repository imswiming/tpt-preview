// Dynamics effects (and two that colour by way of dynamics), defined once; see morefx.js.
(function (root) {
  const M = root.MoreFx || require('./morefx.js');
  M.define(function dynamicsFx(root, add) {
    const TAU = 2 * Math.PI;
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const amp = (db) => Math.exp(db * 0.11512925464970229);
    const dB = (v) => 8.685889638065037 * Math.log(v + 1e-9);
    // How much of the last value is left after one sample, for a time constant in ms.
    const ease = (ms, sr) => (ms > 0 ? Math.exp(-1000 / (ms * sr)) : 0);
    // A second order filter with state of its own. set() with an unchanged frequency costs nothing.
    function biquad(kind, sr) {
      let b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, z1 = 0, z2 = 0, at = -1;
      return {
        set(hz) {
          if (hz === at) return;
          at = hz;
          const w = TAU * clamp(hz, 5, sr * 0.45) / sr, c = Math.cos(w), alpha = Math.sin(w) * Math.SQRT1_2, a0 = 1 + alpha;
          if (kind === 'low') { b1 = (1 - c) / a0; b0 = b2 = b1 / 2; }
          else if (kind === 'high') { b1 = -(1 + c) / a0; b0 = b2 = -b1 / 2; }
          else { b0 = (1 - alpha) / a0; b1 = -2 * c / a0; b2 = 1; } // allpass
          a1 = -2 * c / a0;
          a2 = (1 - alpha) / a0;
        },
        run(x) {
          const y = b0 * x + z1;
          z1 = b1 * x - a1 * y + z2;
          z2 = b2 * x - a2 * y;
          return y;
        },
      };
    }
    // Two in a row: a Linkwitz-Riley side of a crossover.
    function four(kind, sr) {
      const a = biquad(kind, sr), b = biquad(kind, sr);
      return { set(hz) { a.set(hz); b.set(hz); }, run: (x) => b.run(a.run(x)) };
    }
    const pair = (make) => [make(), make()];
    const buffers = (n) => [new Float32Array(n), new Float32Array(n)];

    add('gate', {
      name: 'Gate', group: 'Dynamics',
      controls: [['threshold', 'Open threshold', -80, 0, 0.5, -36, ' dB'], ['hysteresis', 'Hysteresis', 0, 24, 0.5, 6, ' dB'],
        ['attack', 'Attack', 0.05, 50, 0.05, 0.5, ' ms', 'log'], ['hold', 'Hold', 0, 500, 1, 40, ' ms'], ['release', 'Release', 5, 2000, 1, 120, ' ms', 'log'],
        ['range', 'Range', 0, 90, 1, 60, ' dB'], ['lookahead', 'Lookahead', 0, 10, 0.1, 1, ' ms'], ['lowCut', 'Sidechain low cut', 20, 2000, 1, 60, ' Hz', 'log']],
      latency: (p, sr) => Math.round(clamp(p.lookahead, 0, 10) * sr / 1000),
      stream(sr) {
        const size = Math.ceil(0.01 * sr) + 2, ring = buffers(size), side = pair(() => biquad('high', sr));
        const fall = ease(5, sr);
        let w = 0, env = 0, open = false, held = 0, gain = -1;
        return {
          process(p, left, right) {
            const n = left.length, out = buffers(n);
            const opens = amp(p.threshold), shuts = amp(p.threshold - Math.max(0, p.hysteresis));
            const late = Math.round(clamp(p.lookahead, 0, 10) * sr / 1000), hold = Math.round(p.hold * sr / 1000) + late;
            const up = ease(p.attack, sr), down = ease(p.release, sr), floor = amp(-p.range);
            side[0].set(p.lowCut); side[1].set(p.lowCut);
            if (gain < 0) gain = floor;
            for (let i = 0; i < n; i++) {
              const a = left[i], b = right[i];
              const peak = Math.max(Math.abs(side[0].run(a)), Math.abs(side[1].run(b)));
              env = peak > env ? peak : peak + (env - peak) * fall;
              if (env >= opens) { open = true; held = hold; }
              else if (open) {
                if (env >= shuts) held = hold;
                else if (held > 0) held--;
                else open = false;
              }
              gain = open ? 1 + (gain - 1) * up : floor + (gain - floor) * down;
              ring[0][w] = a; ring[1][w] = b;
              const r = (w - late + size) % size;
              out[0][i] = ring[0][r] * gain;
              out[1][i] = ring[1][r] * gain;
              w = (w + 1) % size;
            }
            return out;
          },
        };
      },
    });

    const GLUE_RATIOS = [2, 4, 10], GLUE_ATTACKS = [0.1, 0.3, 1, 3, 10, 30], GLUE_RELEASES = [100, 300, 600, 1200];
    add('glue', {
      name: 'Bus glue', group: 'Dynamics',
      controls: [['threshold', 'Threshold', -40, 0, 0.5, -18, ' dB'], ['ratio', 'Ratio', 0, 2, 1, 1, ''], ['attack', 'Attack', 0, 5, 1, 4, ''],
        ['release', 'Release', 0, 4, 1, 4, ''], ['makeup', 'Make-up', 0, 18, 0.5, 3, ' dB'], ['clip', 'Soft clip', 0, 1, 1, 1, ''],
        ['mix', 'Dry/wet', 0, 1, 0.01, 1, ''], ['lowCut', 'Sidechain high-pass', 20, 500, 1, 60, ' Hz', 'log']],
      choices: { ratio: ['2 : 1', '4 : 1', '10 : 1'], attack: ['0.1 ms', '0.3 ms', '1 ms', '3 ms', '10 ms', '30 ms'], release: ['0.1 s', '0.3 s', '0.6 s', '1.2 s', 'Auto'], clip: ['Off', 'On'] },
      stream(sr) {
        const side = pair(() => biquad('high', sr)), knee = 6;
        // Auto release: a quick follower for single hits, and a slow one that only fills under
        // lasting reduction, then lets go slowly. The larger of the two is used.
        const quick = ease(90, sr), slowUp = ease(250, sr), slowDown = ease(1200, sr);
        let red = 0, slow = 0;
        const clipped = (x) => {
          const a = Math.abs(x);
          return a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
        };
        return {
          process(p, left, right) {
            const n = left.length, out = buffers(n);
            const slope = 1 - 1 / (GLUE_RATIOS[Math.round(p.ratio)] || 4), attack = ease(GLUE_ATTACKS[Math.round(p.attack)] || 10, sr);
            const auto = Math.round(p.release) >= GLUE_RELEASES.length, release = auto ? quick : ease(GLUE_RELEASES[Math.round(p.release)] || 300, sr);
            const thr = p.threshold, makeup = amp(p.makeup), mix = p.mix, clip = Math.round(p.clip) === 1;
            side[0].set(p.lowCut); side[1].set(p.lowCut);
            for (let i = 0; i < n; i++) {
              const a = left[i], b = right[i];
              const over = dB(Math.max(Math.abs(side[0].run(a)), Math.abs(side[1].run(b)))) - thr;
              const want = slope * (2 * over <= -knee ? 0 : 2 * over >= knee ? over : (over + knee / 2) ** 2 / (2 * knee));
              red = want + (red - want) * (want > red ? attack : release);
              slow = want + (slow - want) * (want > slow ? slowUp : slowDown);
              const g = 1 - mix + mix * makeup * amp(-(auto && slow > red ? slow : red));
              out[0][i] = clip ? clipped(a * g) : a * g;
              out[1][i] = clip ? clipped(b * g) : b * g;
            }
            return out;
          },
        };
      },
    });

    // [key, name, attack ms, release ms] of each band at time 1.
    const BANDS = [['low', 'Low', 15, 250], ['mid', 'Mid', 5, 150], ['high', 'High', 2, 100]];
    add('ott', {
      name: 'Three-band up/down', group: 'Dynamics',
      controls: [['depth', 'Depth', 0, 1, 0.01, 0.5, ''], ['time', 'Time', 0.1, 10, 0.01, 1, '×', 'log'],
        ['input', 'Input', -12, 12, 0.5, 0, ' dB'], ['output', 'Output', -12, 12, 0.5, -2, ' dB'],
        ['splitLow', 'Low crossover', 40, 600, 1, 120, ' Hz', 'log'], ['splitHigh', 'High crossover', 1000, 10000, 10, 2500, ' Hz', 'log'],
        ...BANDS.flatMap(([key, name]) => [
          [`${key}Down`, `${name} down threshold`, -60, 0, 0.5, -20, ' dB'], [`${key}DownRatio`, `${name} down ratio`, 1, 20, 0.1, 4, ':1', 'log'],
          [`${key}Up`, `${name} up threshold`, -60, 0, 0.5, -34, ' dB'], [`${key}UpRatio`, `${name} up ratio`, 1, 10, 0.1, 2, ':1', 'log'],
          [`${key}Gate`, `${name} gate`, -90, -20, 1, -60, ' dB'], [`${key}Gain`, `${name} gain`, -12, 12, 0.5, 0, ' dB']])],
      stream(sr) {
        const splits = pair(() => ({
          lowOf: four('low', sr), restOf: four('high', sr), midOf: four('low', sr), highOf: four('high', sr),
          turn: biquad('all', sr), // the low band turned as the upper split turns the others, so the three sum flat
        }));
        const env = new Float64Array(3), bands = [new Float64Array(3), new Float64Array(3)];
        return {
          process(p, left, right) {
            const n = left.length, out = buffers(n);
            const high = Math.max(p.splitHigh, p.splitLow * 1.5);
            for (const s of splits) { s.lowOf.set(p.splitLow); s.restOf.set(p.splitLow); s.midOf.set(high); s.highOf.set(high); s.turn.set(high); }
            const set = BANDS.map(([key, , attack, release]) => ({
              attack: ease(attack * p.time, sr), release: ease(release * p.time, sr),
              down: p[`${key}Down`], downSlope: 1 - 1 / Math.max(1, p[`${key}DownRatio`]),
              up: Math.min(p[`${key}Up`], p[`${key}Down`]), upSlope: 1 - 1 / Math.max(1, p[`${key}UpRatio`]),
              gate: p[`${key}Gate`], gain: p[`${key}Gain`],
            }));
            const into = amp(p.input), outOf = amp(p.output), depth = p.depth;
            for (let i = 0; i < n; i++) {
              for (let c = 0; c < 2; c++) {
                const s = splits[c], x = (c ? right : left)[i] * into, rest = s.restOf.run(x);
                bands[c][0] = s.turn.run(s.lowOf.run(x));
                bands[c][1] = s.midOf.run(rest);
                bands[c][2] = s.highOf.run(rest);
              }
              let l = 0, r = 0;
              for (let b = 0; b < 3; b++) {
                const q = set[b], peak = Math.max(Math.abs(bands[0][b]), Math.abs(bands[1][b]));
                env[b] = peak + (env[b] - peak) * (peak > env[b] ? q.attack : q.release);
                const level = dB(env[b]);
                // Upwards goes by the sample itself when that is louder, so that a hit after
                // something quiet is not boosted while the follower is still catching up.
                const now = peak > env[b] ? dB(peak) : level;
                let change = 0;
                if (level > q.down) change = (q.down - level) * q.downSlope;
                // Quiet material is brought up, fading to nothing over the 12 dB above the gate.
                else if (now < q.up && now > q.gate) change = Math.min(24, (q.up - now) * q.upSlope) * Math.min(1, (now - q.gate) / 12);
                const g = amp(change * depth + q.gain);
                l += bands[0][b] * g;
                r += bands[1][b] * g;
              }
              out[0][i] = l * outOf;
              out[1][i] = r * outOf;
            }
            return out;
          },
        };
      },
    });

    const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    add('drumbuss', {
      name: 'Drum bus', group: 'Drive and colour',
      controls: [['comp', 'Compression', 0, 1, 0.01, 0.3, ''], ['drive', 'Drive', 0, 1, 0.01, 0.3, ''], ['crunch', 'Crunch', 0, 1, 0.01, 0.15, ''],
        ['attack', 'Transient attack', -1, 1, 0.01, 0.25, ''], ['sustain', 'Transient sustain', -1, 1, 0.01, 0, ''],
        ['boom', 'Boom', 0, 1, 0.01, 0.2, ''], ['note', 'Boom note', 0, 23, 1, 9, ''], ['decay', 'Boom decay', 50, 1500, 1, 300, ' ms', 'log'],
        ['damp', 'Damping', 1000, 20000, 10, 14000, ' Hz', 'log'], ['output', 'Output', -18, 12, 0.5, -1, ' dB'], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { note: Array.from({ length: 24 }, (_, i) => `${NOTES[i % 12]}${1 + Math.floor(i / 12)}`) },
      tail: (p) => (p.boom > 0 ? p.decay / 1000 : 0),
      stream(sr) {
        const damp = pair(() => biquad('low', sr)), thump = biquad('low', sr);
        const mids = new Float64Array(2), dcIn = new Float64Array(2), dcOut = new Float64Array(2), y = new Float64Array(2);
        const midPole = 1 - Math.exp(-TAU * 900 / sr), dcPole = Math.exp(-TAU * 10 / sr);
        const compUp = ease(10, sr), compDown = ease(120, sr), quickUp = ease(0.5, sr), slowUp = ease(25, sr);
        const short = ease(40, sr), long = ease(350, sr), glide = ease(1, sr), swell = ease(3, sr);
        let red = 0, fast = 0, slow = 0, tail = 0, shape = 1, body = 0, ring = 0, phase = 0;
        thump.set(140);
        return {
          process(p, left, right) {
            const n = left.length, out = buffers(n);
            const thr = -30 * p.comp, slope = 1 - 1 / (1 + 3 * p.comp), lift = -thr * slope * 0.5;
            const g = 1 + 8 * p.drive, even = Math.pow(g, -0.6);
            const hz = 440 * Math.pow(2, (24 + Math.round(p.note) - 69) / 12), step = TAU * hz / sr;
            const die = Math.exp(-6.9 * 1000 / (p.decay * sr)), outOf = amp(p.output), mix = p.mix;
            damp[0].set(p.damp); damp[1].set(p.damp);
            for (let i = 0; i < n; i++) {
              const a = left[i], b = right[i], peak = Math.max(Math.abs(a), Math.abs(b));
              const over = dB(peak) - thr, want = p.comp > 0 && over > 0 ? over * slope : 0;
              red = want + (red - want) * (want > red ? compUp : compDown);
              // Attack: how far a quick follower is ahead of a slow one. Sustain: how far a
              // long-held one is above a short-lived one.
              fast = peak + (fast - peak) * (peak > fast ? quickUp : short);
              slow = peak + (slow - peak) * (peak > slow ? slowUp : short);
              tail = peak + (tail - peak) * (peak > tail ? quickUp : long);
              const hit = Math.min(12, Math.max(0, dB(fast + 1e-4) - dB(slow + 1e-4)));
              const rest = Math.min(12, Math.max(0, dB(tail + 1e-4) - dB(fast + 1e-4)));
              const want2 = amp(clamp(p.attack * hit + p.sustain * rest, -12, 12));
              shape = want2 + (shape - want2) * glide;
              const pre = amp((p.comp > 0 ? lift : 0) - red);
              for (let c = 0; c < 2; c++) {
                let x = (c ? b : a) * pre;
                x += p.drive * (Math.tanh(g * x) * even - x);
                mids[c] += midPole * (x - mids[c]);
                const h = x - mids[c], s = 6 * h;
                x += p.crunch * ((s > 0 ? Math.tanh(s) : 0.5 * Math.tanh(2 * s)) / 4 - h);
                const clean = x - dcIn[c] + dcPole * dcOut[c];
                dcIn[c] = x;
                dcOut[c] = clean;
                y[c] = damp[c].run(clean * shape);
              }
              // Boom: a tuned sine that the lows of the input strike, dying over the decay time.
              const low = Math.abs(thump.run((a + b) / 2));
              body = low > body * die ? low : body * die;
              ring = body + (ring - body) * swell;
              phase += step;
              if (phase > TAU) phase -= TAU;
              const boom = p.boom * ring * Math.sin(phase);
              out[0][i] = a + mix * ((y[0] + boom) * outOf - a);
              out[1][i] = b + mix * ((y[1] + boom) * outOf - b);
            }
            return out;
          },
        };
      },
    });

    // The tube's curves: each rises from 0 with slope 1 and levels off.
    const CURVES = [
      (x) => Math.tanh(x),
      (x) => x / Math.sqrt(Math.sqrt(1 + x * x * x * x)),
      (x) => (x > 0 ? x / (1 + x) : Math.max(-1.6, x) * (1 + Math.max(-1.6, x) / 6.4)),
    ];
    add('tube', {
      name: 'Dynamic tube', group: 'Drive and colour',
      controls: [['model', 'Curve', 0, 2, 1, 0, ''], ['drive', 'Drive', 0, 30, 0.5, 10, ' dB'], ['bias', 'Bias', -1, 1, 0.01, 0.2, ''],
        ['sag', 'Sag', -1, 1, 0.01, 0.5, ''], ['attack', 'Bias attack', 0.5, 200, 0.5, 10, ' ms', 'log'], ['release', 'Bias release', 10, 2000, 1, 200, ' ms', 'log'],
        ['tone', 'Tone', -1, 1, 0.01, 0, ''], ['output', 'Output', -24, 12, 0.5, -2, ' dB'], ['mix', 'Dry/wet', 0, 1, 0.01, 1, '']],
      choices: { model: ['Soft triode', 'Hard pentode', 'Starved (lopsided)'] },
      stream(sr) {
        const tilt = new Float64Array(2), dcIn = new Float64Array(2), dcOut = new Float64Array(2);
        const tiltPole = 1 - Math.exp(-TAU * 1200 / sr), dcPole = Math.exp(-TAU * 10 / sr);
        let env = 0;
        return {
          process(p, left, right) {
            const n = left.length, out = buffers(n);
            const curve = CURVES[Math.round(p.model)] || CURVES[0], g = amp(p.drive), even = Math.pow(g, -0.6);
            const up = ease(p.attack, sr), down = ease(p.release, sr), outOf = amp(p.output), mix = p.mix;
            const lows = 1 - 0.5 * Math.max(0, p.tone), highs = 1 + (p.tone > 0 ? p.tone : 0.85 * p.tone);
            for (let i = 0; i < n; i++) {
              const a = left[i], b = right[i], peak = Math.max(Math.abs(a), Math.abs(b));
              env = peak + (env - peak) * (peak > env ? up : down);
              const bias = p.bias - 1.5 * p.sag * Math.min(1, env * Math.sqrt(g)), rest = curve(bias);
              for (let c = 0; c < 2; c++) {
                const dry = c ? b : a, x = (curve(g * dry + bias) - rest) * even;
                const clean = x - dcIn[c] + dcPole * dcOut[c];
                dcIn[c] = x;
                dcOut[c] = clean;
                tilt[c] += tiltPole * (clean - tilt[c]);
                const wet = (tilt[c] * lows + (clean - tilt[c]) * highs) * outOf;
                out[c][i] = dry + mix * (wet - dry);
              }
            }
            return out;
          },
        };
      },
    });

    add('utility', {
      name: 'Utility', group: 'Dynamics', stereo: true,
      controls: [['gain', 'Gain', -36, 24, 0.5, 0, ' dB'], ['balance', 'Balance', -1, 1, 0.01, 0, ''], ['width', 'Width', 0, 2, 0.01, 1.2, ''],
        ['bassMono', 'Mono below (0 = off)', 0, 500, 5, 120, ' Hz'], ['flipL', 'Left polarity', 0, 1, 1, 0, ''], ['flipR', 'Right polarity', 0, 1, 1, 0, ''],
        ['mode', 'Channels', 0, 5, 1, 0, '']],
      choices: { flipL: ['Normal', 'Flipped'], flipR: ['Normal', 'Flipped'], mode: ['Stereo', 'Left on both', 'Right on both', 'Swapped', 'Mono', 'Side only'] },
      stream(sr) {
        const turn = biquad('all', sr), cut = four('high', sr);
        return {
          process(p, left, right) {
            const n = left.length, out = buffers(n);
            const signL = Math.round(p.flipL) ? -1 : 1, signR = Math.round(p.flipR) ? -1 : 1, mode = Math.round(p.mode);
            const gain = amp(p.gain), gl = gain * Math.min(1, 1 - p.balance), gr = gain * Math.min(1, 1 + p.balance);
            const bass = p.bassMono > 0;
            if (bass) { turn.set(p.bassMono); cut.set(p.bassMono); }
            for (let i = 0; i < n; i++) {
              let l = left[i] * signL, r = right[i] * signR;
              if (mode === 1) r = l;
              else if (mode === 2) l = r;
              else if (mode === 3) { const was = l; l = r; r = was; }
              else if (mode === 4) l = r = (l + r) / 2;
              else if (mode === 5) l = r = (l - r) / 2;
              let mid = (l + r) / 2, sides = (l - r) / 2 * p.width;
              // The sides lose their bass; the middle is turned to stay in step with them.
              if (bass) { mid = turn.run(mid); sides = cut.run(sides); }
              out[0][i] = (mid + sides) * gl;
              out[1][i] = (mid - sides) * gr;
            }
            return out;
          },
        };
      },
    });
  });
})(typeof self !== 'undefined' ? self : globalThis);
