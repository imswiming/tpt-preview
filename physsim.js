// Physics simulations used as modulators: a flag, a string, a drum skin, pendulums, jelly, water,
// orbits, particles and magnets. Each moves on its own clock and gives four signals from -1 to 1.
// The sound engine, the effects' modulators and the pictures on screen all run this same working.
'use strict';

(function physModule(root) {
  const OUTS = 4;
  const clip = (v) => (v > 1 ? 1 : v < -1 ? -1 : v || 0);
  // Damping: 0 loses nothing at all, 1 stops it dead. This is what is kept of a speed over `dt`.
  const keptOf = (damp, dt) => (damp >= 1 ? 0 : Math.exp((-dt * 3 * Math.max(0, damp)) / (1 - Math.max(0, damp))));
  // `about` says what the shared knobs do for this one, and what the four signals are.
  const SIMS = [
    { name: 'Flag', about: 'A cloth held at its pole. Force: wind. Extra: turbulence, which grows away from the pole. Sensor and Strike: where on the cloth to listen (along, down).', outs: ['ripple', 'droop', 'stretch', 'speed'] },
    { name: 'String', about: 'Fixed at both ends. Strike: where it is plucked. Sensor: where it is listened to. Mute: a palm on it. Touch: a finger resting at that point leaves only overtones with a still point there (0.5 gives the octave).', outs: ['sensor', 'middle', 'near end', 'loudness'] },
    { name: 'Drum skin', about: 'A square skin. Strike and Extra: where it is hit (across, down). Sensor: where it is listened to. Stiffness: tension.', outs: ['sensor', 'middle', 'side', 'loudness'] },
    { name: 'Pendulum', about: 'One weight. Force: gravity. Extra: its start. Strike pushes it. 3D lets it swing round.', outs: ['x', 'y', 'depth', 'speed'] },
    { name: 'Double pendulum', about: 'One weight hung from another: never the same swing twice. Sensor: length of the upper arm against the lower.', outs: ['tip x', 'tip y', 'tip depth', 'upper x'] },
    { name: 'Jelly', about: 'A soft body on springs, falling and bouncing. Force: gravity. Stiffness: how firm. Extra: how often it is tossed by itself.', outs: ['x', 'y', 'squash', 'speed'] },
    { name: 'Water tank', about: 'Ripples. Strike and Extra: where drops land. Sensor: where the first float sits.', outs: ['float 1', 'float 2', 'float 3', 'float 4'] },
    { name: 'Orbits', about: 'Bodies round a star, pulling on each other. Force: the star’s pull. Count: bodies.', outs: ['x', 'y', 'depth', 'distance'] },
    { name: 'Particles', about: 'A fountain. Force: gravity (below 0 they rise). Sensor: wind. Extra: spray.', outs: ['centre x', 'centre y', 'spread', 'hits'] },
    { name: 'Magnets', about: 'Charged beads that push and pull each other, with a magnet at Sensor, Strike. Force: the magnet’s strength.', outs: ['centre x', 'centre y', 'spread', 'closeness'] },
  ];
  const DEFAULTS = { sim: 0, deep: 0, rate: 1, force: 0.5, stiff: 0.5, damp: 0.2, pos: 0.7, strike: 0.3, extra: 0.5, touch: 0, mute: 0, count: 5, every: 1.5, drive: 1 };

  // `create(seed)`, then `step(p, dt, drive, hit)` as often as wanted: `drive` is how loud what
  // pushes it is, and each rise in `hit` strikes it. `out` holds the four signals.
  function create(seed = 1) {
    let n = (seed * 2654435761) >>> 0 || 1;
    const random = () => { n ^= n << 13; n >>>= 0; n ^= n >>> 17; n ^= n << 5; n >>>= 0; return n / 4294967296; };
    const sim = { kind: -1, deep: 0, count: 0, out: new Float64Array(OUTS), body: null, t: 0, since: 1e9, was: 0, rest: 0, dots: [], links: [] };
    const out = sim.out;

    const dot = (x, y, z = 0, fixed = false) => ({ x, y, z, px: x, py: y, pz: z, fixed });
    // Points joined by springs or rods, moved by where they were and what pushes them.
    function fall(dots, dt, force, drag) {
      for (const d of dots) {
        if (d.fixed) continue;
        const [fx, fy, fz] = force(d);
        const x = d.x + (d.x - d.px) * drag + fx * dt * dt, y = d.y + (d.y - d.py) * drag + fy * dt * dt, z = d.z + (d.z - d.pz) * drag + fz * dt * dt;
        d.px = d.x; d.py = d.y; d.pz = d.z;
        d.x = x; d.y = y; d.z = z;
      }
    }
    function hold(a, b, length, firm) {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy, dz) || 1e-9;
      const k = (firm * (d - length)) / d / ((a.fixed ? 0 : 1) + (b.fixed ? 0 : 1) || 1);
      if (!a.fixed) { a.x += dx * k; a.y += dy * k; a.z += dz * k; }
      if (!b.fixed) { b.x -= dx * k; b.y -= dy * k; b.z -= dz * k; }
    }

    // A spring between two points, as a push on each (`push` is cleared for every step).
    function spring(a, b, length, k, push, i, j) {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy, dz) || 1e-9, f = (k * (d - length)) / d;
      push[i * 3] += dx * f; push[i * 3 + 1] += dy * f; push[i * 3 + 2] += dz * f;
      push[j * 3] -= dx * f; push[j * 3 + 1] -= dy * f; push[j * 3 + 2] -= dz * f;
    }
    function sprung(dt, k, force, drag) {
      const push = sim.body.push || (sim.body.push = new Float64Array(sim.dots.length * 3));
      push.fill(0);
      for (const [i, j, length] of sim.links) spring(sim.dots[i], sim.dots[j], length, k, push, i, j);
      let n = 0;
      for (const d of sim.dots) { d.n = n++; }
      fall(sim.dots, dt, (d) => { const [x, y, z] = force(d); return [x + push[d.n * 3], y + push[d.n * 3 + 1], z + push[d.n * 3 + 2]]; }, drag);
      // (Only a safety: nothing ordinary moves this fast.)
      for (const d of sim.dots) {
        const v = Math.hypot(d.x - d.px, d.y - d.py, d.z - d.pz);
        if (v > 0.08) { d.px = d.x - ((d.x - d.px) * 0.08) / v; d.py = d.y - ((d.y - d.py) * 0.08) / v; d.pz = d.z - ((d.z - d.pz) * 0.08) / v; }
      }
    }

    // ---- set up ----
    const COLS = 12, ROWS = 7, TANK = 24;
    function build(p) {
      const b = (sim.body = {});
      sim.dots = []; sim.links = []; sim.t = 0; sim.rest = 0; out.fill(0);
      const kind = sim.kind, deep = sim.deep;
      if (kind === 0) {
        for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) sim.dots.push(dot(-0.8 + (1.6 * c) / (COLS - 1), 0.45 - (0.9 * r) / (ROWS - 1), 0, c === 0));
        const gx = 1.6 / (COLS - 1), gy = 0.9 / (ROWS - 1);
        for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
          if (c + 1 < COLS) sim.links.push([r * COLS + c, r * COLS + c + 1, gx]);
          if (r + 1 < ROWS) sim.links.push([r * COLS + c, (r + 1) * COLS + c, gy]);
        }
        b.phase = [random() * 9, random() * 9, random() * 9];
      } else if (kind === 1 || kind === 2) {
        const size = kind === 1 ? 24 : 25;
        b.a = new Float64Array(size); b.b = new Float64Array(size);
      } else if (kind === 3 || kind === 4) {
        const angle = 0.5 + 2 * p.extra, upper = kind === 4 ? 0.25 + 0.6 * p.pos : 0.85;
        sim.dots.push(dot(0, 0.15, 0, true), dot(Math.sin(angle) * upper, 0.15 - Math.cos(angle) * upper, deep ? 0.25 : 0));
        sim.links.push([0, 1, Math.hypot(Math.sin(angle) * upper, Math.cos(angle) * upper, deep ? 0.25 : 0)]);
        if (kind === 4) {
          const a = sim.dots[1], lower = 0.85 - upper + 0.1;
          sim.dots.push(dot(a.x + lower, a.y, deep ? -0.15 : 0));
          sim.links.push([1, 2, Math.hypot(lower, deep ? a.z + 0.15 : 0)]);
        }
        for (const d of sim.dots) if (!d.fixed && deep) d.pz = d.z + 0.004; // a sideways start
      } else if (kind === 5) {
        const s = 0.28;
        for (let z = 0; z < (deep ? 2 : 1); z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) sim.dots.push(dot((x * 2 - 1) * s + 0.1, (y * 2 - 1) * s, deep ? (z * 2 - 1) * s : 0));
        sim.dots[0].px -= 0.01;
        for (let i = 0; i < sim.dots.length; i++) for (let j = i + 1; j < sim.dots.length; j++) sim.links.push([i, j, Math.hypot(sim.dots[i].x - sim.dots[j].x, sim.dots[i].y - sim.dots[j].y, sim.dots[i].z - sim.dots[j].z)]);
      } else if (kind === 6) {
        b.a = new Float64Array(TANK * TANK); b.b = new Float64Array(TANK * TANK);
      } else if (kind === 7) {
        for (let i = 0; i < sim.count; i++) {
          const r = 0.3 + (0.6 * i) / Math.max(1, sim.count - 1), a = random() * 2 * Math.PI, tip = deep ? (random() - 0.5) * 1.2 : 0;
          const v = Math.sqrt((0.15 + p.force) / r);
          sim.dots.push({ x: r * Math.cos(a), y: r * Math.sin(a) * Math.cos(tip), z: r * Math.sin(a) * Math.sin(tip), vx: -v * Math.sin(a), vy: v * Math.cos(a) * Math.cos(tip), vz: v * Math.cos(a) * Math.sin(tip) });
        }
      } else {
        const many = sim.count * (kind === 8 ? 12 : 2);
        for (let i = 0; i < many; i++) {
          sim.dots.push({ x: random() * 1.4 - 0.7, y: random() * 1.4 - 0.7, z: deep ? random() * 1.4 - 0.7 : 0, vx: 0, vy: 0, vz: 0, q: i % 2 ? 1 : -1, life: (i / many) * 2 });
        }
        b.hits = 0;
      }
    }

    // ---- strikes ----
    function strike(p, how) {
      const b = sim.body, kind = sim.kind;
      b.energy = undefined; // (a strike adds to it)
      if (kind === 0) for (const d of sim.dots) { if (!d.fixed) d.pz += 0.03 * how * ((d.x + 0.8) / 1.6); }
      else if (kind === 1) {
        const at = 0.03 + 0.94 * p.strike;
        for (let m = 1; m <= 12; m++) b.a[m - 1] += (how * 2 * Math.sin(m * Math.PI * at)) / (m * m * Math.PI * Math.PI * at * (1 - at));
      } else if (kind === 2) {
        const x = 0.05 + 0.9 * p.strike, y = 0.05 + 0.9 * p.extra;
        for (let i = 0; i < 25; i++) { const m = 1 + (i % 5), k = 1 + ((i / 5) | 0); b.b[i] += (how * 1.6 * Math.sin(m * Math.PI * x) * Math.sin(k * Math.PI * y)) / Math.hypot(m, k); }
      } else if (kind === 3 || kind === 4) {
        const tip = sim.dots[sim.dots.length - 1];
        tip.px -= 0.03 * how * (p.strike * 2 - 1 || 1); if (sim.deep) tip.pz -= 0.02 * how;
      } else if (kind === 5) for (const d of sim.dots) { d.py -= 0.03 * how; d.px -= 0.02 * how * (p.strike * 2 - 1); }
      else if (kind === 6) {
        const x = 2 + Math.round((TANK - 5) * p.strike), y = 2 + Math.round((TANK - 5) * p.extra);
        b.a[y * TANK + x] -= how;
        for (const j of [1, -1, TANK, -TANK]) b.a[y * TANK + x + j] -= how / 2;
      } else for (const d of sim.dots) { d.vx += (random() - 0.5) * 2 * how; d.vy += (random() - 0.5) * 2 * how; if (sim.deep) d.vz += (random() - 0.5) * 2 * how; }
    }

    // ---- one step ----
    // (Modes of the string and skin are turned exactly, so even fast ones are not blurred.)
    function ring(p, dt) {
      const b = sim.body, string = sim.kind === 1, size = b.a.length;
      const base = 2 * Math.PI * p.rate * 2 * (string ? 1 : 0.7) * (0.5 + p.stiff);
      for (let i = 0; i < size; i++) {
        if (!b.a[i] && !b.b[i]) continue;
        const m = string ? i + 1 : 1 + (i % 5), k = string ? 0 : 1 + ((i / 5) | 0);
        if (string && i >= 16) break;
        const times = string ? m : Math.hypot(m, k) / Math.SQRT2;
        // A palm kills high overtones fastest; a finger resting at a point spares only those still there.
        const finger = string && p.touch > 0 ? 40 * Math.sin(m * Math.PI * p.touch) ** 2 : 0;
        // (High overtones die sooner, as on a real string, unless nothing is lost at all.)
        const decay = keptOf(p.damp, dt * (1 + 0.15 * times * times)) * Math.exp(-((string ? p.mute * (4 + 2 * m) : p.mute * 20) + finger) * dt);
        const w = base * times * dt, c = Math.cos(w), s = Math.sin(w), a = b.a[i], v = b.b[i];
        b.a[i] = (a * c + v * s) * decay;
        b.b[i] = (v * c - a * s) * decay;
        if (Math.abs(b.a[i]) + Math.abs(b.b[i]) < 1e-6) b.a[i] = b.b[i] = 0;
      }
    }
    const stringAt = (x) => { let v = 0; for (let m = 1; m <= 12; m++) v += sim.body.a[m - 1] * Math.sin(m * Math.PI * x); return v; };
    const skinAt = (x, y) => { let v = 0; for (let i = 0; i < 25; i++) v += sim.body.a[i] * Math.sin((1 + (i % 5)) * Math.PI * x) * Math.sin((1 + ((i / 5) | 0)) * Math.PI * y); return v; };
    const loud = (v) => Math.max(0, Math.min(1, v));
    function ringOut(p) {
      const b = sim.body;
      let sum = 0;
      for (let i = 0; i < b.a.length; i++) sum += b.a[i] * b.a[i] + b.b[i] * b.b[i];
      if (sim.kind === 1) {
        out[0] = clip(stringAt(0.02 + 0.96 * p.pos)); out[1] = clip(stringAt(0.5)); out[2] = clip(stringAt(0.08));
      } else {
        const x = 0.05 + 0.9 * p.pos;
        out[0] = clip(skinAt(x, x * 0.8 + 0.1)); out[1] = clip(skinAt(0.5, 0.5)); out[2] = clip(skinAt(0.2, 0.5));
      }
      out[3] = loud(Math.sqrt(sum));
    }

    function advance(p, dt, drive) {
      const b = sim.body, kind = sim.kind, deep = sim.deep, drag = keptOf(p.damp, dt);
      sim.t += dt;
      if (kind === 0) {
        const wind = p.force * 8 + drive * 6, [a, c, e] = b.phase, t = sim.t;
        sprung(dt, 600 + 3000 * p.stiff, (d) => {
          const u = (d.x + 0.8) / 1.6, rough = p.extra * wind * 2 * u * u;
          const gust = Math.sin(t * 7 + d.x * 5 + d.y * 3 + a) + Math.sin(t * 11.3 - d.y * 7 + c) * 0.6 + Math.sin(t * 19.7 + d.x * 11 + e) * 0.4;
          return [wind, -2.5, gust * (0.4 * wind * u + rough)];
        }, drag);
        const c0 = 1 + Math.round((COLS - 2) * p.pos), r0 = Math.round((ROWS - 1) * p.strike), d = sim.dots[r0 * COLS + c0];
        out[0] = clip(d.z * 2.5);
        out[1] = clip((d.y - (0.45 - (0.9 * r0) / (ROWS - 1))) * 2.5);
        out[2] = clip((d.x - (-0.8 + (1.6 * c0) / (COLS - 1))) * 4);
        out[3] = loud(Math.hypot(d.x - d.px, d.y - d.py, d.z - d.pz) / dt / 2);
      } else if (kind === 3 || kind === 4) {
        const g = 1 + 12 * p.force;
        const moving = () => sim.dots.reduce((e, d) => (d.fixed ? e : e + ((d.x - d.px) ** 2 + (d.y - d.py) ** 2 + (d.z - d.pz) ** 2) / (2 * dt * dt)), 0);
        const height = () => sim.dots.reduce((e, d) => (d.fixed ? e : e + (g * (d.y + d.py)) / 2), 0);
        // With nothing lost the swing's energy is held to what it was: holding the rods would
        // otherwise wear it away.
        const keeping = p.damp <= 0 && drive < 0.001;
        if (!keeping) b.energy = undefined;
        else if (b.energy === undefined) b.energy = moving() + height();
        fall(sim.dots, dt, () => [drive * 4, -g, 0], drag);
        for (let pass = 0; pass < 8; pass++) for (const [i, j, length] of sim.links) hold(sim.dots[i], sim.dots[j], length, 1);
        if (!deep) for (const d of sim.dots) d.z = d.pz = 0;
        if (keeping) {
          const now = moving(), want = b.energy - height();
          if (now > 1e-9) {
            const k = Math.max(0.98, Math.min(1.02, Math.sqrt(Math.max(0, want) / now)));
            for (const d of sim.dots) if (!d.fixed) { d.px = d.x - (d.x - d.px) * k; d.py = d.y - (d.y - d.py) * k; d.pz = d.z - (d.z - d.pz) * k; }
          }
        }
        const tip = sim.dots[sim.dots.length - 1];
        out[0] = clip(tip.x); out[1] = clip(tip.y - 0.15); out[2] = clip(tip.z);
        out[3] = kind === 3 ? loud(Math.hypot(tip.x - tip.px, tip.y - tip.py, tip.z - tip.pz) / dt / 4) : clip(sim.dots[1].x / 0.85);
      } else if (kind === 5) {
        sprung(dt, 20 + 900 * p.stiff * p.stiff, () => [drive * 5 * Math.sin(sim.t * 9), -p.force * 6, 0], drag);
        const back = 1 - Math.min(1, p.damp); // how much a bounce gives back
        let x = 0, y = 0, high = -9, low = 9, speed = 0;
        for (const d of sim.dots) {
          for (const [at, was] of [['x', 'px'], ['y', 'py'], ['z', 'pz']]) {
            if (Math.abs(d[at]) <= 0.9) continue;
            const v = d[at] - d[was];
            d[at] = Math.sign(d[at]) * 0.9;
            d[was] = d[at] + v * back;
          }
          x += d.x / sim.dots.length; y += d.y / sim.dots.length;
          high = Math.max(high, d.y); low = Math.min(low, d.y);
          speed += Math.hypot(d.x - d.px, d.y - d.py, d.z - d.pz) / dt / sim.dots.length;
        }
        out[0] = clip(x); out[1] = clip(y); out[2] = clip((0.56 - (high - low)) * 5); out[3] = loud(speed / 3);
      } else if (kind === 6) {
        // Waves move a fixed share of a cell each time, as often as the time passed calls for.
        sim.rest = Math.min(20, sim.rest + dt * (20 + 100 * p.stiff));
        const keep = keptOf(p.damp, 1 / (20 + 100 * p.stiff));
        while (sim.rest >= 1) {
          sim.rest -= 1;
          const a = b.a, was = b.b;
          for (let y = 1; y < TANK - 1; y++) for (let x = 1, i = y * TANK + 1; x < TANK - 1; x++, i++) was[i] = (a[i] + 0.25 * (a[i - 1] + a[i + 1] + a[i - TANK] + a[i + TANK] - 4 * a[i]) * 1.8 + (a[i] - was[i])) * keep;
          b.b = a; b.a = was;
        }
        const at = (x, y) => clip(b.a[(2 + Math.round((TANK - 5) * y)) * TANK + 2 + Math.round((TANK - 5) * x)] * 5);
        out[0] = at(p.pos, p.pos); out[1] = at(1 - p.pos, p.pos); out[2] = at(0.5, 0.5); out[3] = at(p.pos, 1 - p.pos);
      } else if (kind === 7) {
        const star = 0.15 + p.force;
        for (const d of sim.dots) {
          const r = Math.max(0.12, Math.hypot(d.x, d.y, d.z)), pull = star / (r * r * r);
          let ax = -d.x * pull + drive * 0.5, ay = -d.y * pull, az = -d.z * pull;
          for (const e of sim.dots) {
            if (e === d) continue;
            const dx = e.x - d.x, dy = e.y - d.y, dz = e.z - d.z, s = (p.extra * 0.06) / Math.pow(dx * dx + dy * dy + dz * dz + 0.01, 1.5);
            ax += dx * s; ay += dy * s; az += dz * s;
          }
          d.vx = (d.vx + ax * dt) * drag; d.vy = (d.vy + ay * dt) * drag; d.vz = (d.vz + az * dt) * drag;
        }
        for (const d of sim.dots) {
          d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
          // (One thrown far off comes back round.)
          if (Math.hypot(d.x, d.y, d.z) > 1.4) { d.vx *= 0.9; d.vy *= 0.9; d.vz *= 0.9; d.x *= 0.99; d.y *= 0.99; d.z *= 0.99; }
        }
        const d = sim.dots[0];
        out[0] = clip(d.x); out[1] = clip(d.y); out[2] = clip(d.z); out[3] = loud(Math.hypot(d.x, d.y, d.z));
      } else {
        const magnets = kind === 9, mx = p.pos * 2 - 1, my = p.strike * 2 - 1;
        let cx = 0, cy = 0, spread = 0, near = 0;
        b.hits *= Math.exp(-dt / 0.15);
        for (const d of sim.dots) {
          if (magnets) {
            let ax = 0, ay = 0, az = 0;
            for (const e of sim.dots) {
              if (e === d) continue;
              const dx = d.x - e.x, dy = d.y - e.y, dz = d.z - e.z, r2 = dx * dx + dy * dy + dz * dz + 0.02, s = (0.12 * d.q * e.q) / (r2 * Math.sqrt(r2)) - 0.0008 / (r2 * r2 * r2 * 40);
              ax += dx * s; ay += dy * s; az += dz * s;
              // (Beads don't pass through each other.)
              if (r2 < 0.035) { const push = (0.035 - r2) * 300; ax += dx * push; ay += dy * push; az += dz * push; }
            }
            const dx = mx - d.x, dy = my - d.y, r2 = dx * dx + dy * dy + d.z * d.z + 0.05, s = (p.force * 2 + drive * 3) / (r2 * Math.sqrt(r2));
            d.vx += (ax + dx * s) * dt; d.vy += (ay + dy * s) * dt; d.vz += (az - d.z * s) * dt;
          } else {
            d.life -= dt;
            if (d.life <= 0) {
              const a = (random() - 0.5) * (0.4 + 2.5 * p.extra), v = 1.2 + random() * 0.6 + drive;
              Object.assign(d, { x: 0, y: -0.7, z: 0, vx: Math.sin(a) * v, vy: Math.cos(a) * v, vz: deep ? (random() - 0.5) * p.extra * 2 : 0, life: 1 + random() });
            }
            d.vx += (p.pos * 2 - 1) * 2 * dt; d.vy -= (p.force * 4 - 1) * dt;
          }
          d.vx *= drag; d.vy *= drag; d.vz *= drag;
          const fast = Math.hypot(d.vx, d.vy, d.vz);
          if (fast > 6) { d.vx *= 6 / fast; d.vy *= 6 / fast; d.vz *= 6 / fast; }
          d.x += d.vx * dt; d.y += d.vy * dt; d.z = deep ? d.z + d.vz * dt : 0;
          for (const [axis, v] of [['x', 'vx'], ['y', 'vy'], ['z', 'vz']]) {
            if (Math.abs(d[axis]) <= 0.95) continue;
            d[axis] = Math.sign(d[axis]) * 0.95;
            if (Math.abs(d[v]) > 0.3) b.hits = Math.min(1, b.hits + 0.08);
            d[v] *= -(1 - Math.min(1, p.damp));
          }
          cx += d.x / sim.dots.length; cy += d.y / sim.dots.length;
          near += 1 / (1 + 6 * Math.hypot(d.x - mx, d.y - my, d.z)) / sim.dots.length;
        }
        for (const d of sim.dots) spread += Math.hypot(d.x - cx, d.y - cy) / sim.dots.length;
        out[0] = clip(cx * 2); out[1] = clip(cy * 2); out[2] = loud(spread * 1.5); out[3] = magnets ? loud(near * 1.5) : loud(b.hits);
      }
    }

    sim.step = (p, dt, drive = 0, hit = 0) => {
      const kind = Math.max(0, Math.min(SIMS.length - 1, Math.round(p.sim))), deep = p.deep ? 1 : 0, count = Math.max(1, Math.min(8, Math.round(p.count)));
      if (kind !== sim.kind || deep !== sim.deep || count !== sim.count) {
        sim.kind = kind; sim.deep = deep; sim.count = count;
        build(p);
        sim.since = 1e9;
      }
      if (p.damp >= 1) { // dead still
        if (sim.still !== true) { build(p); out.fill(0); sim.still = true; }
        return;
      }
      sim.still = false;
      const level = Math.max(0, Math.min(2, Math.abs(drive) * p.drive));
      // It is struck by each rise in `hit`, and on its own every `every` seconds (0: never).
      const now = hit > 0.1 ? 1 : 0;
      sim.since += dt;
      if ((now && !sim.was) || (p.every > 0 && sim.since >= p.every)) { strike(p, now && !sim.was ? Math.min(1.5, Math.abs(hit)) : 0.8); sim.since = 0; }
      sim.was = now;
      const ringing = sim.kind === 1 || sim.kind === 2;
      if (ringing) {
        ring(p, dt);
        // What drives it shakes it at the strike point.
        if (level > 0.001) strike(p, level * dt * p.rate * 8);
        // (With nothing lost, strike after strike would pile up for ever.)
        const size = sim.body.a;
        if (sim.since === 0) {
          let sum = 0;
          for (let i = 0; i < size.length; i++) sum += size[i] * size[i] + sim.body.b[i] * sim.body.b[i];
          if (sum > 1) { const k = 1 / Math.sqrt(sum); for (let i = 0; i < size.length; i++) { size[i] *= k; sim.body.b[i] *= k; } }
        }
        ringOut(p);
        return;
      }
      // (Small steps, however long is asked for, so that nothing flies apart.)
      let left = Math.min(0.1, dt * p.rate);
      sim.owed = (sim.owed || 0) + left;
      while (sim.owed >= 1 / 240) { advance(p, 1 / 240, level); sim.owed -= 1 / 240; }
    };
    return sim;
  }

  // A picture of one, on a canvas. `turn` swings the view round for the 3D ones.
  function draw(g, w, h, sim, turn = 0.5) {
    g.fillStyle = '#111318';
    g.fillRect(0, 0, w, h);
    if (sim.kind < 0) return;
    const size = Math.min(w, h) / 2.1, deep = sim.deep || sim.kind === 0, c = Math.cos(deep ? turn : 0), s = Math.sin(deep ? turn : 0);
    const at = (x, y, z) => { const X = x * c + z * s, Z = z * c - x * s, k = 3 / (3 - (deep ? Z : 0)); return [w / 2 + X * size * k, h / 2 - (y + (deep ? Z * 0.25 : 0)) * size * k]; };
    g.strokeStyle = '#6aa8ff';
    g.fillStyle = '#ff9d2e';
    g.lineWidth = 1.2;
    const line = (a, b) => { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); };
    const spot = (p, r) => { g.beginPath(); g.arc(p[0], p[1], r, 0, 2 * Math.PI); g.fill(); };
    if (sim.kind === 1) {
      g.beginPath();
      for (let i = 0; i <= 80; i++) {
        let v = 0;
        for (let m = 1; m <= 12; m++) v += sim.body.a[m - 1] * Math.sin(m * Math.PI * (i / 80));
        const x = 8 + ((w - 16) * i) / 80, y = h / 2 - v * h * 0.42;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
      spot([8, h / 2], 3); spot([w - 8, h / 2], 3);
      return;
    }
    if (sim.kind === 2 || sim.kind === 6) {
      const n = sim.kind === 2 ? 14 : 24;
      const height = (i, j) => {
        if (sim.kind === 6) return sim.body.a[j * 24 + i] * 1.5;
        let v = 0;
        for (let m = 0; m < 25; m++) v += sim.body.a[m] * Math.sin((1 + (m % 5)) * Math.PI * (i / (n - 1))) * Math.sin((1 + ((m / 5) | 0)) * Math.PI * (j / (n - 1)));
        return v * 0.5;
      };
      // Seen from above and to one side.
      const pts = [];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1, z = (j / (n - 1)) * 2 - 1;
        pts.push([w / 2 + (x * 0.85 + z * 0.15) * w * 0.45, h / 2 + z * h * 0.28 - Math.max(-1, Math.min(1, height(i, j))) * h * 0.3]);
      }
      g.beginPath();
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        if (i + 1 < n) line(pts[j * n + i], pts[j * n + i + 1]);
        if (j + 1 < n) line(pts[j * n + i], pts[(j + 1) * n + i]);
      }
      g.stroke();
      return;
    }
    const pts = sim.dots.map((d) => at(d.x, d.y, d.z));
    g.beginPath();
    for (const [i, j] of sim.links) line(pts[i], pts[j]);
    g.stroke();
    if (sim.kind === 0) return;
    if (sim.kind === 7) spot(at(0, 0, 0), 6);
    sim.dots.forEach((d, i) => {
      if (sim.kind === 9) g.fillStyle = d.q > 0 ? '#ff7a7a' : '#6aa8ff';
      spot(pts[i], sim.kind === 8 ? 1.8 : sim.kind === 9 ? 4 : d.fixed ? 3 : 5);
    });
  }

  const api = { SIMS, DEFAULTS, OUTS, create, draw };
  api.source = String(physModule); // for the audio thread and the workers
  if (typeof module !== 'undefined') module.exports = api;
  else root.PhysSim = api;
})(this);
