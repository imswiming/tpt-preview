// Grain cloud's screen: the recording and its grains, envelopes, modulators, settings, oscillators, filters
// and effects. Shares app.js's and tracks.js's state; the sound is in cloud.js.
'use strict';

const CloudUI = (() => {
  const C = Cloud;
  let panel = null, track = null, popup = null;
  let top = 'Waveform', low = 'Oscillators', feg = 0, touch = false, touchNote = 60;
  let dials = [], playing = null; // the knobs on screen; the note sounded from here
  const patch = () => soundOf(track);
  const moved = () => instrumentMoved(track);
  const settled = () => notesChanged(track);
  const changed = () => { moved(); settled(); };
  const tone = () => audition(track, touchNote);

  // ------------------------------------------------------------------ knobs
  const shown = (p, v) => {
    if (p.unit === '' && p.max === 1 && p.min === 0) return `${Math.round(v * 100)}%`;
    if (p.unit === '' && p.min === -1) return `${Math.round(v * 100)}%`;
    const a = Math.abs(v);
    return `${a >= 100 ? Math.round(v) : a >= 10 ? v.toFixed(1) : v.toFixed(2)}${p.unit}`;
  };
  const NEUTRAL = { position: 0.25, grains: 20, length: 120 };
  const arc = (a, b, r) => {
    const at = (u) => { const t = (u * 270 - 225) * (Math.PI / 180); return `${24 + r * Math.cos(t)} ${24 + r * Math.sin(t)}`; };
    const [from, to] = [Math.min(a, b), Math.max(a, b)];
    return to - from < 0.002 ? '' : `M ${at(from)} A ${r} ${r} 0 ${(to - from) * 270 > 180 ? 1 : 0} 1 ${at(to)}`;
  };
  // "Create automation" on a control's right-click as well.
  function automate(el, key) {
    const t = track && ModRack.ofInstrument(track).find((x) => x.key === key);
    if (t) autoInstrument(el, track, t);
  }
  // A knob for one control. Drag up and down (Ctrl for fine), double-click to reset, right-click to modulate.
  function knob(key, label, small) {
    const p = C.PARAMS[key], el = make('div', { className: `cloudKnob${small ? ' small' : ''}`, title: `${C.sectionOf(key)}: ${p.label}. Drag; double-click to reset; right-click to modulate.` });
    el.innerHTML = '<svg viewBox="0 0 48 48"><path class="track"/><path class="value"/><path class="mod"/><circle cx="24" cy="24" r="14"/><line x1="24" y1="24"/></svg>';
    const [back, value, mod, , needle] = el.firstChild.children, out = make('output');
    el.append(out);
    const box = make('div', { className: 'cloudControl' }, make('span', { textContent: label ?? p.label }), el);
    box.dataset.mod = key;
    function show() {
      const v = patch().values[key], u = Math.max(0, Math.min(1, C.toUnit(p, v))), t = (u * 270 - 225) * (Math.PI / 180);
      back.setAttribute('d', arc(0, 1, 20));
      value.setAttribute('d', arc(p.min < 0 ? C.toUnit(p, 0) : 0, u, 20));
      const amounts = patch().mods.filter((m) => m.to === key && m.from !== 'key' && m.from !== 'bend' && !(m.from === 'env1' && key === 'amp'));
      const sum = amounts.reduce((s, m) => s + m.amount, 0);
      mod.setAttribute('d', amounts.length ? arc(u, Math.max(0, Math.min(1, u + sum)), 23) : '');
      needle.setAttribute('x2', 24 + 13 * Math.cos(t));
      needle.setAttribute('y2', 24 + 13 * Math.sin(t));
      out.textContent = shown(p, v);
    }
    const set = (v) => { patch().values[key] = Math.max(p.min, Math.min(p.max, v)); show(); redraw(); moved(); };
    el.onpointerdown = (down) => {
      if (down.button) return;
      let u = C.toUnit(p, patch().values[key]), y = down.clientY, x = down.clientX;
      el.setPointerCapture(down.pointerId);
      el.onpointermove = (e) => {
        u = Math.max(0, Math.min(1, u + ((y - e.clientY) + (e.clientX - x)) / (e.ctrlKey || e.metaKey ? 1200 : 180)));
        y = e.clientY; x = e.clientX;
        let v = C.fromUnit(p, u);
        if (/Tune$/.test(key) && key[0] === 'o') v = Math.round(v);
        set(v);
      };
      el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; settled(); tone(); };
    };
    el.ondblclick = () => { set(C.fresh().values[key] ?? NEUTRAL[key] ?? p.start); settled(); };
    box.oncontextmenu = (e) => { e.preventDefault(); modulation(key, e.clientX, e.clientY); };
    box.autoShow = (v) => { const values = patch().values, kept = values[key]; values[key] = v; show(); values[key] = kept; };
    automate(box, key);
    dials.push(show);
    show();
    return box;
  }

  // The list of what moves one control, opened by right-clicking it.
  const closePopup = () => { popup?.remove(); popup = null; };
  function modulation(key, x, y) {
    closePopup();
    const list = () => patch().mods.filter((m) => m.to === key);
    const sources = C.SOURCES.filter(([id]) => !C.FX_KEYS.includes(key) || C.FX_SOURCES.includes(id));
    function fill() {
      const add = make('select');
      add.add(new Option('＋ Add a source…', ''));
      for (const [id, name] of sources) if (!list().some((m) => m.from === id)) add.add(new Option(name, id));
      add.onchange = () => { if (add.value) { patch().mods.push({ from: add.value, to: key, amount: 0.25 }); fill(); redraw(); changed(); } };
      popup.replaceChildren(make('strong', { textContent: `${C.sectionOf(key)}: ${C.PARAMS[key].label}` }), ...list().map((m) => {
        const amount = make('input', { type: 'range', min: -1, max: 1, step: 0.005, className: 'knobbed', value: m.amount });
        const out = make('output', { textContent: `${Math.round(m.amount * 100)}` });
        amount.oninput = () => { m.amount = Number(amount.value); out.textContent = Math.round(m.amount * 100); redraw(); moved(); };
        amount.onchange = settled;
        return make('div', { className: 'cloudRoute' }, make('span', { textContent: C.SOURCES.find((s) => s[0] === m.from)[1] }), amount, out,
          make('button', { textContent: '✕', title: 'Remove', onclick: () => { patch().mods.splice(patch().mods.indexOf(m), 1); fill(); redraw(); changed(); } }));
      }), list().length < 5 ? add : '');
    }
    popup = make('div', { className: 'cloudPopup' });
    panel.append(popup);
    fill();
    popup.style.left = `${Math.min(x, innerWidth - 290)}px`;
    popup.style.top = `${Math.min(y, innerHeight - popup.offsetHeight - 80)}px`;
  }
  const redraw = () => { dials.forEach((d) => d()); };

  // ------------------------------------------------------------------ small controls
  const button = (text, on, onclick, title = '') => make('button', { textContent: text, title, className: on ? 'on' : '', onclick });
  function choose(options, value, set, title = '') {
    const s = make('select', { title });
    for (const [v, text] of options) s.add(new Option(text, v));
    s.value = value;
    s.onchange = () => { set(s.value); changed(); show(); tone(); };
    return s;
  }
  const flip = (text, object, key, title) => button(text, object[key], () => { object[key] = !object[key]; changed(); show(); }, title);
  const box = (title, ...children) => make('section', { className: 'cloudBox' }, make('h4', { textContent: title }), make('div', { className: 'cloudRow' }, ...children));
  // A picture that is dragged up and down to change something.
  function picture(width, height, draw, drag, title) {
    const canvas = make('canvas', { width, height, title, className: 'cloudPic' });
    Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
    const paint = () => { const g = canvas.getContext('2d'); g.clearRect(0, 0, width, height); draw(g, width, height); };
    canvas.onpointerdown = (down) => {
      canvas.setPointerCapture(down.pointerId);
      const start = drag(null, down, canvas);
      paint();
      canvas.onpointermove = (e) => { drag(start, e, canvas); paint(); redraw(); moved(); };
      canvas.onpointerup = canvas.onpointercancel = () => { canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null; settled(); tone(); };
    };
    paint();
    return canvas;
  }
  const curve = (g, w, h, f, colour = '#4db4ff') => {
    g.strokeStyle = colour;
    g.lineWidth = 2;
    g.beginPath();
    for (let x = 0; x <= w; x += 2) { const y = h - 3 - f(x / w) * (h - 6); if (x) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
  };

  // ------------------------------------------------------------------ the recording
  const soundNow = () => (patch().sample && patch().sample.l ? patch().sample : C.builtin(patch().sound));
  function setSample(sample) {
    const p = patch();
    p.sample = sample;
    p.root = C.detectRoot(sample.l, sample.sr);
    changed();
    show();
  }
  async function load(t, file) {
    status(`Reading ${file.name}…`);
    try {
      const decoded = await decode(file);
      const [l, r] = decoded.track, most = decoded.sr * 30;
      track = t;
      soundOf(t);
      setSample(C.prepare(l.subarray(0, most), r && r.subarray(0, most), decoded.sr, file.name.replace(/\.[^.]+$/, '')));
      status(`${file.name} is in the grain synth${l.length > most ? ' (its first 30 seconds)' : ''}.`);
    } catch (e) {
      console.error(e);
      status(`Couldn't read ${file.name}.`);
    }
  }

  // Where grains come from right now, for the picture: one for each sounding note.
  let touched = null;
  function sounding() {
    const out = [], p = patch(), bpm = grid().bpm, beat = 60 / bpm;
    const at = (seconds, held, note) => {
      const c = { patch: p, bpm, value: (k) => p.values[k] };
      const src = (name) => name[0] === 'e' ? C.envAt(p.envs[name[3] - 1], seconds, held, p.values[`eScale${name[3]}`], bpm) * p.values[`eLevel${name[3]}`]
        : name[0] === 'l' ? lfoValue(c, Number(name[3]) - 1, seconds) : name === 'velocity' ? 1 : p.values[name] ?? 0;
      const v = C.controls(p, src, note - p.root);
      out.push({ position: v.position, spread: v.posRand, v });
    };
    if (touched) at((performance.now() - touched.began) / 1000, 1e9, touched.note);
    else if (typeof source !== 'undefined' && source) {
      const now = position() / state.sr - grid().offset;
      for (const n of MidiTools.played(track)) {
        const t = now - n.start * beat;
        if (t >= 0 && t < n.length * beat) at(t, n.length * beat, n.pitch);
      }
    }
    return out.slice(0, 8);
  }
  const lfoValue = (c, n, t) => {
    const set = c.patch.lfos[n], v = c.value, f = set.sync ? c.bpm / 60 / beat(set.div) : v(`lFreq${n + 1}`);
    const y = C.wave((t * f + v(`lPhase${n + 1}`)) % 1, v(`lShape${n + 1}`), v(`lSkew${n + 1}`), v(`lWarp${n + 1}`));
    return (set.bipolar ? 2 * y - 1 : y) * v(`lLevel${n + 1}`);
  };
  const beat = (div) => C.DIVISIONS.find((d) => d[0] === div)?.[1] || 1;

  let wave = null, over = null, shape = null, shapeOf = null;
  function drawWave() {
    const w = wave.clientWidth, h = wave.clientHeight;
    if (!w) return;
    for (const c of [wave, over]) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; shapeOf = null; }
    const s = soundNow();
    if (shapeOf !== s) {
      shapeOf = s;
      shape = Float32Array.from({ length: Math.floor(w / 4) }, (_, x) => {
        let top = 0;
        for (let i = Math.floor((x * s.l.length) / (w / 4)), end = Math.floor(((x + 1) * s.l.length) / (w / 4)); i < end; i++) top = Math.max(top, Math.abs(s.l[i]), Math.abs(s.r[i]));
        return top;
      });
      const g = wave.getContext('2d');
      g.clearRect(0, 0, w, h);
      g.fillStyle = '#e0453f';
      shape.forEach((top, x) => { for (let y = 0; y <= top * (h / 2 - 6); y += 4) for (const side of y ? [-1, 1] : [1]) g.fillRect(x * 4, h / 2 + side * y, 2, 2); });
    }
  }
  function animate() {
    if (!panel || panel.hidden) return;
    requestAnimationFrame(animate);
    if (top !== 'Waveform') return;
    drawWave();
    const g = over.getContext('2d'), w = over.width, h = over.height, p = patch(), v = p.values;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#4db4ff';
    g.fillRect(v.position * (w - 2), 0, 2, h);
    // The grains at rest: dim, spread as far as Position rand takes them.
    g.fillStyle = 'rgba(255,157,46,.35)';
    const count = Math.round(Math.min(90, Math.max(6, (v.grains * v.length) / 400)));
    for (let i = 0; i < count; i++) {
      const a = (i * 0.618034) % 1, b = (i * 0.754877) % 1;
      g.beginPath();
      g.arc((v.position + (a - 0.5) * v.posRand) * w, h * (0.12 + 0.76 * b), 2.5, 0, 7);
      g.fill();
    }
    for (const s of sounding()) {
      g.fillStyle = '#ff9d2e';
      g.beginPath();
      g.ellipse(s.position * w, h / 2, Math.max(4, (s.spread * w) / 2), 9, 0, 0, 7);
      g.fill();
      for (let i = 0; i < count / 2; i++) {
        g.beginPath();
        g.arc((s.position + (Math.random() - 0.5) * s.spread + Math.random() * (s.v.length / 1000) * 0.1) * w, h * (0.1 + 0.8 * Math.random()), 2, 0, 7);
        g.fill();
      }
    }
  }

  function hold(note) {
    release();
    const times = 60 * state.sr;
    touched = { began: performance.now(), note };
    playing = Instruments.press(track, { pitch: note, start: 0, length: 120 }, times);
    if (!playing) playing = playOnce(Midi.channels([{ pitch: note, start: 0, length: 4 }], 'Granular', state.sr, 120, 0, 3 * state.sr, patch()));
  }
  function release() {
    if (playing) playing(C.tails(patch()).release);
    playing = null;
    touched = null;
  }

  function waveformTab() {
    wave = make('canvas', { className: 'cloudWave' });
    over = make('canvas', { className: 'cloudOver', title: 'Click or drag to choose where the grains come from' });
    shapeOf = null;
    over.onpointerdown = (down) => {
      over.setPointerCapture(down.pointerId);
      const place = (e) => { patch().values.position = Math.max(0, Math.min(1, (e.clientX - over.getBoundingClientRect().left) / over.clientWidth)); redraw(); moved(); };
      place(down);
      if (touch) hold(touchNote);
      over.onpointermove = place;
      over.onpointerup = over.onpointercancel = () => { over.onpointermove = over.onpointerup = over.onpointercancel = null; if (touch) release(); else tone(); settled(); };
    };
    const file = make('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.ogg,.flac,.aif,.aiff', hidden: true, onchange() { if (this.files[0]) load(track, this.files[0]); } });
    const notes = Array.from({ length: 128 }, (_, p) => [p, noteName2(p)]);
    const builtins = [['', 'Built-in sounds…'], ...C.BUILT.map((n) => [n, n])];
    return [make('div', { className: 'cloudStage' }, wave, over),
      make('div', { className: 'cloudBar' }, button('📂', false, () => file.click(), 'Load a sound (or drop a file on this screen)'), file,
        make('span', { className: 'cloudName', textContent: soundNow().name }),
        button('✕', false, () => { patch().sample = null; changed(); show(); }, 'Take the sample out (the built-in one is used)'),
        choose(builtins, '', (v) => { if (v) { patch().sound = v; patch().sample = null; patch().root = 60; } }),
        button('▶', false, tone, 'Play the touch note'),
        make('label', {}, 'Root note ', choose(notes, patch().root, (v) => { patch().root = Number(v); })),
        button('Auto', false, () => { patch().root = C.detectRoot(soundNow().l, soundNow().sr); changed(); show(); }, 'Listen to the sample and set the root note'),
        button('Touch', touch, () => { touch = !touch; show(); }, 'Pressing on the waveform sounds the touch note'),
        make('label', {}, 'Touch note ', choose(notes, touchNote, (v) => { touchNote = Number(v); })))];
  }

  // ------------------------------------------------------------------ envelopes
  function envelopesTab() {
    const W = 900, H = 190, env = () => patch().envs[feg], scale = () => patch().values[`eScale${feg + 1}`];
    // Times are drawn by their square root, so that short ones are big enough to take hold of.
    const layout = () => {
      const T = C.times(env(), grid().bpm), w = (d) => (env().sync ? d : Math.sqrt(d));
      const widths = env().points.map((p, i) => (i ? w(T[i] - T[i - 1]) : 0));
      const all = Math.max(env().sync ? 2 : 1.6, widths.reduce((s, v) => s + v, 0) * 1.15);
      let x = 0;
      return { T, k: (W - 16) / all, xs: widths.map((v) => 8 + ((x += v) * (W - 16)) / all) };
    };
    const Y = (v) => H - 12 - v * (H - 24);
    let held = null, grabbed = null;
    const canvas = picture(W, H, (g) => {
      const { T, xs } = held || layout(), pts = env().points, shownX = layout().xs;
      const x = held ? held.xs : xs;
      void x;
      if (env().mode !== 'once') {
        const a = shownX[env().loopStart], b = shownX[env().loopEnd];
        g.fillStyle = 'rgba(77,180,255,.14)';
        g.fillRect(a, 0, b - a, H);
        g.fillStyle = '#4db4ff';
        g.fillRect(a, 0, 1.5, H);
        g.fillRect(b, 0, 1.5, H);
      }
      g.strokeStyle = '#ff6a5e';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(shownX[0], Y(pts[0].v));
      for (let i = 1; i < pts.length; i++) for (let s = 1; s <= 24; s++) {
        const u = s / 24;
        g.lineTo(shownX[i - 1] + (shownX[i] - shownX[i - 1]) * u, Y(pts[i - 1].v + (pts[i].v - pts[i - 1].v) * u ** (2 ** ((pts[i].c || 0) * 3))));
      }
      g.stroke();
      g.fillStyle = '#fff';
      pts.forEach((p, i) => { g.beginPath(); g.arc(shownX[i], Y(p.v), 5, 0, 7); g.fill(); });
      g.fillStyle = '#8b95a5';
      g.font = '11px sans-serif';
      g.fillText(`${(T[T.length - 1] * scale()).toFixed(2)} s in all${grabbed !== null && pts[grabbed] ? `   ·   point ${grabbed + 1}: level ${Math.round(pts[grabbed].v * 100)}%, ${(T[grabbed] - (T[grabbed - 1] || 0)).toFixed(3)} s` : ''}`, 10, 12);
    }, (start, e, c) => {
      const r = c.getBoundingClientRect(), x = ((e.clientX - r.left) * W) / r.width, y = ((e.clientY - r.top) * H) / r.height, pts = env().points;
      if (!start) {
        const l = layout(), near = pts.findIndex((p, i) => Math.hypot(l.xs[i] - x, Y(p.v) - y) < 11);
        if (near >= 0) { grabbed = near; return { kind: 'point', i: near, x, t: pts[near].t, k: l.k }; }
        for (const end of ['loopStart', 'loopEnd']) if (env().mode !== 'once' && Math.abs(l.xs[env()[end]] - x) < 6) return { kind: 'loop', end, xs: l.xs };
        const i = l.xs.findIndex((v) => v > x);
        return i > 0 ? { kind: 'curve', i, y, c: pts[i].c || 0 } : { kind: 'none' };
      }
      if (start.kind === 'point') {
        const p = pts[start.i];
        if (start.i && start.i < pts.length - 1) p.v = Math.max(0, Math.min(1, (H - 12 - y) / (H - 24)));
        if (start.i) {
          const unit = env().sync ? 60 / grid().bpm / 32 : 0, w = Math.max(0, (env().sync ? start.t : Math.sqrt(start.t)) + (x - start.x) / start.k);
          p.t = Math.min(10, Math.max(unit || 0.001, env().sync ? Math.round(w / unit) * unit : w * w));
        }
      } else if (start.kind === 'curve') {
        const rising = pts[start.i].v >= pts[start.i - 1].v ? 1 : -1;
        pts[start.i].c = Math.max(-1, Math.min(1, start.c + (rising * (y - start.y)) / 80));
      } else if (start.kind === 'loop') {
        const best = start.xs.reduce((b, v, i) => (Math.abs(v - x) < Math.abs(start.xs[b] - x) ? i : b), 0);
        env()[start.end] = start.end === 'loopStart' ? Math.min(best, env().loopEnd) : Math.max(best, env().loopStart);
      }
      return start;
    }, 'Drag points and loop lines; drag a line to bend it; double-click a line to add a point, or a point to delete it');
    canvas.ondblclick = (e) => {
      const r = canvas.getBoundingClientRect(), x = ((e.clientX - r.left) * W) / r.width, y = ((e.clientY - r.top) * H) / r.height, pts = env().points, l = layout();
      const near = pts.findIndex((p, i) => Math.hypot(l.xs[i] - x, Y(p.v) - y) < 11);
      const shift = (from, by) => { for (const k of ['loopStart', 'loopEnd']) if (env()[k] >= from) env()[k] = Math.max(0, env()[k] + by); };
      if (near > 0 && near < pts.length - 1) { pts.splice(near, 1); shift(near, -1); }
      else {
        const i = l.xs.findIndex((v) => v > x);
        if (near >= 0 || i <= 0) return;
        const u = (x - l.xs[i - 1]) / (l.xs[i] - l.xs[i - 1]), t = pts[i].t * u * u;
        pts.splice(i, 0, { t: Math.max(0.001, t), v: Math.max(0, Math.min(1, (H - 12 - y) / (H - 24))), c: 0 });
        pts[i + 1].t = Math.max(0.001, pts[i + 1].t - t);
        shift(i, 1);
      }
      grabbed = null;
      changed();
      show();
    };
    const e = env();
    const mode = (id, text, title) => button(text, e.mode === id, () => { e.mode = id; changed(); show(); }, title);
    return [canvas, make('div', { className: 'cloudBar' }, ...[0, 1, 2, 3].map((i) => button(`FEG ${i + 1}`, feg === i, () => { feg = i; show(); })),
      knob(`eScale${feg + 1}`, 'Scale', true), knob(`eLevel${feg + 1}`, 'Level', true),
      mode('once', '→ One shot'), mode('forward', '↻ Forward', 'Loops between the two lines while the key is held'), mode('bounce', '⇄ Both ways'),
      flip('Sync', e, 'sync', 'Times in 32nds of a beat'),
      button('Reset', false, () => { patch().envs[feg] = C.ENV(); changed(); show(); }),
      make('small', { textContent: feg === 0 ? 'FEG 1 is the volume unless you change it: right-click Global level.' : 'Right-click a knob to have this move it.' }))];
  }

  // ------------------------------------------------------------------ modulators
  const divisions = C.DIVISIONS.map(([d]) => [d, d]);
  function modulationTab() {
    const p = patch();
    const lfo = (n) => {
      const set = p.lfos[n - 1], v = p.values;
      const pic = picture(150, 46, (g, w, h) => curve(g, w, h, (u) => C.wave((u + v[`lPhase${n}`]) % 1, v[`lShape${n}`], v[`lSkew${n}`], v[`lWarp${n}`]), '#ff6a5e'), () => ({}), 'One cycle');
      dials.push(() => { const g = pic.getContext('2d'); g.clearRect(0, 0, 150, 46); curve(g, 150, 46, (u) => C.wave((u + v[`lPhase${n}`]) % 1, v[`lShape${n}`], v[`lSkew${n}`], v[`lWarp${n}`]), '#ff6a5e'); });
      return box(`FLFO ${n}`, pic, set.sync ? choose(divisions, set.div, (d) => { set.div = d; }) : knob(`lFreq${n}`, 'Freq', true), ...['Shape', 'Phase', 'Skew', 'Warp', 'Level'].map((k) => knob(`l${k}${n}`, k, true)),
        flip('Sync', set, 'sync'), flip('Bipolar', set, 'bipolar'), flip('Retrig', set, 'retrig'), n === 2 ? flip('LFO1 rst', p, 'lfo2Reset', 'Starts again whenever FLFO 1 does') : '');
    };
    const sh = p.sh;
    return [make('div', { className: 'cloudColumns' }, lfo(1), lfo(2),
      box('Sample and hold', choose([['random', 'Random'], ['env1', 'FEG 1'], ['env2', 'FEG 2'], ['env3', 'FEG 3'], ['env4', 'FEG 4'], ['lfo1', 'FLFO 1'], ['lfo2', 'FLFO 2']], sh.source, (v) => { sh.source = v; }, 'What it samples'),
        sh.sync ? choose(divisions, sh.div, (d) => { sh.div = d; }) : knob('shFreq', 'Freq', true), knob('shSmooth', 'Smooth', true), flip('Sync', sh, 'sync'), flip('Retrig', sh, 'retrig')),
      box('MIDI sources', ...['wheel', 'pressure', 'slide', 'bend'].map((k) => knob(k, C.PARAMS[k].label, true))),
      box('Macros', ...[1, 2, 3, 4].map((n) => knob(`m${n}`, `Macro ${n}`, true)))),
    make('small', { textContent: 'Right-click any knob to connect these, the envelopes, the key, velocity or T-Rand to it (up to five each).' })];
  }

  function settingsTab() {
    const p = patch();
    const a4 = make('input', { type: 'text', inputMode: 'decimal', value: p.a4, disabled: !!p.tuning, onchange() { p.a4 = Math.max(400, Math.min(480, Number(this.value) || 440)); changed(); } });
    const range = make('input', { type: 'text', inputMode: 'numeric', value: p.bendRange, onchange() { p.bendRange = Math.max(0, Math.min(48, Number(this.value) || 0)); changed(); } });
    const tun = make('input', { type: 'file', accept: '.tun', hidden: true, async onchange() {
      const table = this.files[0] && C.parseTun(await this.files[0].text());
      if (!table) return status('That is not a TUN file with all 128 notes.');
      p.tuning = table;
      p.tuningName = this.files[0].name;
      changed();
      show();
    } });
    return [make('div', { className: 'cloudColumns' },
      box('Global tuning', make('label', {}, 'A4 (Hz) ', a4), button('Load a TUN file', false, () => tun.click()), tun,
        p.tuning ? make('span', {}, `${p.tuningName} `, button('Clear', false, () => { p.tuning = null; changed(); show(); })) : make('small', { textContent: '12-tone equal temperament' })),
      box('Pitch bend override', flip('Active', p, 'bendOverride', 'The bend range is this, whatever the modulation says'), make('label', {}, 'Range (semitones) ', range))),
    make('small', { textContent: 'MPE, aftertouch smoothing, macro controller numbers and MTS-ESP need a hardware MIDI input, which this app does not have.' })];
  }

  // ------------------------------------------------------------------ oscillators
  function oscillator(n) {
    const v = patch().values;
    const draw = (g, w, h) => curve(g, w, h, (u) => {
      const s = v[`o${n}Shape`], pw = v[`o${n}Pw`], x = u % 1, sine = Math.sin(2 * Math.PI * x), rect = x < pw ? 1 : -1, saw = 2 * x - 1;
      return 0.5 + 0.45 * (s <= 0.5 ? sine + (rect - sine) * s * 2 : rect + (saw - rect) * (s - 0.5) * 2);
    });
    const pic = picture(96, 52, draw, (start, e) => {
      if (!start) return { y: e.clientY, v: v[`o${n}Shape`] };
      v[`o${n}Shape`] = Math.max(0, Math.min(1, start.v + (start.y - e.clientY) / 120));
      return start;
    }, 'Drag up and down: sine, then pulse, then ramp');
    dials.push(() => { const g = pic.getContext('2d'); g.clearRect(0, 0, 96, 52); draw(g, 96, 52); });
    pic.oncontextmenu = (e) => { e.preventDefault(); modulation(`o${n}Shape`, e.clientX, e.clientY); };
    return box(`VA osc ${n}`, knob(`o${n}Pw`, 'Pulse width'), make('div', { className: 'cloudControl' }, make('span', { textContent: 'Shape' }), pic),
      knob(`o${n}Tune`, 'Tune'), knob(`o${n}Fine`, 'Fine tune'), knob(`o${n}Level`, 'Level'));
  }
  const paired = (key, rand, label) => make('div', { className: 'cloudPair' }, knob(key, label), knob(rand, 'Rand', true));

  function quantPopup(e) {
    closePopup();
    const q = patch().quant;
    popup = make('div', { className: 'cloudPopup' });
    const fill = () => popup.replaceChildren(make('strong', { textContent: 'Grain pitch quantize' }), button(q.on ? 'On' : 'Off', q.on, () => { q.on = !q.on; changed(); fill(); show(true); }),
      make('div', { className: 'cloudKeys' }, ...['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].map((name, i) => {
        const b = button(name, q.notes[i], () => { q.notes[i] = !q.notes[i]; changed(); fill(); });
        if (name.length > 1) b.classList.add('black');
        b.style.gridColumn = `${[1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13][i]} / span 2`;
        b.style.gridRow = name.length > 1 ? 1 : 2;
        return b;
      })));
    fill();
    panel.append(popup);
    popup.style.left = `${Math.min(e.clientX, innerWidth - 290)}px`;
    popup.style.top = `${Math.max(8, e.clientY - 170)}px`;
  }

  function granularBox() {
    const p = patch(), v = p.values;
    const draw = (g, w, h) => {
      const table = C.tables[p.envShape];
      curve(g, w, h, (u) => table[Math.round(u * 1024)]);
    };
    const pic = picture(110, 52, draw, (start, e) => {
      if (!start) return { y: e.clientY, s: p.envShape };
      p.envShape = Math.max(0, Math.min(C.SHAPES.length - 1, start.s + Math.round((start.y - e.clientY) / 14)));
      name.textContent = C.SHAPES[p.envShape];
      return start;
    }, 'Drag up and down to change the shape of each grain');
    const name = make('small', { textContent: C.SHAPES[p.envShape] });
    pic.onwheel = (e) => { e.preventDefault(); p.envShape = (p.envShape + (e.deltaY < 0 ? 1 : C.SHAPES.length - 1)) % C.SHAPES.length; changed(); show(); };
    const faders = [['inOsc1', 'Osc1'], ['inOsc2', 'Osc2'], ['inNoise', 'Noise'], ['inSample', 'Sample']].map(([key, label]) => {
      const input = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: v[key], className: 'knobbed cloudFader' });
      input.setAttribute('orient', 'vertical');
      input.oninput = () => { patch().values[key] = Number(input.value); moved(); };
      input.onchange = () => { settled(); tone(); };
      input.oncontextmenu = (e) => { e.preventDefault(); modulation(key, e.clientX, e.clientY); };
      automate(input, key);
      dials.push(() => { input.value = patch().values[key]; });
      return make('div', { className: 'cloudControl' }, input, make('span', { textContent: label }));
    });
    return box('Granular osc', paired('gTune', 'tuneRand', 'Tune'), button('🎹', p.quant.on, function () {}, 'Quantize grain pitches to notes'), knob('gFine', 'Fine tune'),
      paired('grains', 'grainsRand', 'Grains'), paired('length', 'lengthRand', 'Length'),
      make('div', { className: 'cloudControl' }, make('span', { textContent: 'Envelope' }), pic, name),
      make('div', { className: 'cloudControl' }, make('span', { textContent: 'Input levels' }), make('div', { className: 'cloudFaders' }, ...faders)),
      paired('position', 'posRand', 'Position'),
      make('div', { className: 'cloudControl' }, make('span', { textContent: 'Grain direction' }), choose(C.DIRECTIONS.map((d, i) => [i, d]), p.direction, (d) => { p.direction = Number(d); })),
      paired('gLevel', 'levelRand', 'Level'), knob('width', 'Width'));
  }

  function filterBox(n) {
    const p = patch(), v = p.values, type = p[`f${n}Type`], W = 260, H = 80;
    const response = (hz) => {
      const t = p[`f${n}Type`];
      if (!t) return 0.6;
      const w = hz / v[`f${n}Freq`], k = 2 - 1.96 * v[`f${n}Res`];
      const one = (q) => { const den = Math.hypot(1 - w * w, q * w); return (t === 1 ? 1 : t === 2 ? q * w : t === 3 ? w * w : Math.abs(1 - w * w)) / (den || 1e-6); };
      const mag = one(k) * (p[`f${n}Poles`] === 4 ? one(1.414) : 1);
      return Math.max(0, Math.min(1, 0.6 + (20 * Math.log10(mag + 1e-6)) / 72));
    };
    const draw = (g, w, h) => curve(g, w, h, (u) => response(20 * 1000 ** u));
    const pic = picture(W, H, draw, (start, e, c) => {
      const r = c.getBoundingClientRect();
      v[`f${n}Freq`] = 20 * 1000 ** Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      v[`f${n}Res`] = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
      return {};
    }, 'Drag across for frequency, up for resonance');
    dials.push(() => { const g = pic.getContext('2d'); g.clearRect(0, 0, W, H); draw(g, W, H); });
    return box(`Filter ${n}`, make('div', { className: 'cloudControl' }, pic,
      make('div', { className: 'cloudRow' }, ...C.FILTERS.map((name, i) => button(['Off', 'LP', 'BP', 'HP', 'Notch'][i], type === i, () => { p[`f${n}Type`] = i; changed(); show(); tone(); }, name)),
        ...[2, 4].map((poles) => button(`${poles} poles`, p[`f${n}Poles`] === poles, () => { p[`f${n}Poles`] = poles; changed(); show(); tone(); })))),
    knob(`f${n}Freq`, 'Freq'), knob(`f${n}Res`, 'Res'));
  }
  function filtersTab() {
    const p = patch();
    return [filterBox(1), make('div', { className: 'cloudRouting' }, ...['serial', 'parallel'].map((r) => button(r[0].toUpperCase() + r.slice(1), p.routing === r, () => { p.routing = r; changed(); show(); tone(); }))), filterBox(2)];
  }

  function effectsTab() {
    const p = patch();
    const fx = (name, key, ...children) => {
      const made = box(name, ...children);
      made.firstChild.prepend(flip('⏻', p, key, `${name} on or off`));
      made.classList.toggle('off', !p[key]);
      return made;
    };
    const time = (side) => make('div', { className: 'cloudControl' },
      p[`dSync${side}`] ? make('div', {}, make('span', { textContent: `Time ${side} ` }), choose(divisions, p[`dDiv${side}`], (d) => { p[`dDiv${side}`] = d; })) : knob(`dTime${side}`, `Time ${side}`),
      flip('Sync', p, `dSync${side}`));
    return [fx('Chorus', 'chOn', knob('chRate'), knob('chDepth'), button(`Mode ${p.chMode + 1}`, false, () => { p.chMode = 1 - p.chMode; changed(); show(); }), knob('chMix')),
      fx('Delay', 'dOn', time('L'), time('R'), knob('dFeedback'), knob('dColor'), knob('dWidth'), knob('dMix')),
      fx('Reverb', 'rOn', knob('rDiff'), knob('rDecay'), knob('rSize'), knob('rColor'), knob('rMix'))];
  }

  // ------------------------------------------------------------------ presets
  const KEEP = 'cloud-presets', STARS = 'cloud-stars';
  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; } };
  // Recordings go into saved and copied presets as 16-bit text.
  const to64 = (data) => { const bytes = new Uint8Array(Int16Array.from(data, (v) => Math.max(-32767, Math.min(32767, Math.round(v * 32767)))).buffer); let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
  const from64 = (text) => Float32Array.from(new Int16Array(Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0)).buffer), (v) => v / 32767);
  const pack = (p) => ({ ...p, sample: p.sample && { name: p.sample.name, sr: p.sample.sr, l: to64(p.sample.l), r: p.sample.r === p.sample.l ? null : to64(p.sample.r) } });
  const unpack = (p) => {
    const s = p.sample && from64(p.sample.l);
    return C.from({ ...p, values: { ...p.values }, sample: p.sample && { name: p.sample.name, sr: p.sample.sr, l: s, r: p.sample.r ? from64(p.sample.r) : s } });
  };
  const names = () => [...C.FACTORY.map((f) => f.name), ...Object.keys(read(KEEP))];
  function choosePreset(name) {
    const mine = read(KEEP)[name], factory = C.FACTORY.find((f) => f.name === name);
    if (!mine && !factory) return;
    const made = mine ? unpack(mine) : factory.make();
    // A factory preset plays whatever you have loaded; a saved one brings its own recording back.
    if (!mine && patch().sample) Object.assign(made, { sample: patch().sample, root: patch().root });
    made.name = name;
    track.granular = made;
    changed();
    show();
    tone();
  }
  const step = (by) => { const all = names(), i = all.indexOf(patch().name); choosePreset(all[(i + by + all.length) % all.length]); };
  function take(text) {
    try {
      const data = JSON.parse(text);
      if (!data.values) throw new Error('not a preset');
      track.granular = unpack(data);
      changed();
      show();
      status(`Loaded ${track.granular.name}.`);
    } catch (e) { status('That is not a grain preset.'); }
  }
  function presetBar() {
    const p = patch(), mine = read(KEEP), stars = read(STARS);
    const pick = make('select', { title: 'Presets' });
    const group = (label, list) => { if (list.length) pick.append(make('optgroup', { label }, ...list.map((n) => new Option(`${stars[n] ? '★ ' : ''}${n}`, n)))); };
    group('Favourites', names().filter((n) => stars[n]));
    for (const g of [...new Set(C.FACTORY.map((f) => f.group))]) group(g, C.FACTORY.filter((f) => f.group === g).map((f) => f.name));
    group('Yours', Object.keys(mine));
    pick.value = p.name;
    pick.onchange = () => choosePreset(pick.value);
    const file = make('input', { type: 'file', accept: '.json', hidden: true, async onchange() { if (this.files[0]) take(await this.files[0].text()); } });
    return [button('‹', false, () => step(-1), 'Previous preset'), pick, button('›', false, () => step(1), 'Next preset'),
      button(stars[p.name] ? '★' : '☆', !!stars[p.name], () => { if (stars[p.name]) delete stars[p.name]; else stars[p.name] = 1; write(STARS, stars); show(); }, 'Favourite'),
      button('Save', false, () => {
        const name = prompt('Save this preset as', C.FACTORY.some((f) => f.name === p.name) ? `${p.name} (mine)` : p.name);
        if (!name) return;
        p.name = name;
        status(write(KEEP, { ...read(KEEP), [name]: pack(p) }) ? `Saved ${name}.` : 'No room to save it in the browser: use Export instead.');
        show();
      }),
      mine[p.name] ? button('Delete', false, () => { if (!confirm(`Delete your preset ${p.name}?`)) return; const all = read(KEEP); delete all[p.name]; write(KEEP, all); show(); }) : '',
      button('Export', false, () => { const a = make('a', { href: URL.createObjectURL(new Blob([JSON.stringify(pack(p))], { type: 'application/json' })), download: `${p.name}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }),
      button('Import', false, () => file.click()), file,
      button('Copy', false, () => navigator.clipboard.writeText(JSON.stringify(pack(p))).then(() => status('Preset copied.'), () => status('The browser would not copy it.'))),
      button('Paste', false, () => navigator.clipboard.readText().then(take, () => status('The browser would not paste.')))];
  }

  // ------------------------------------------------------------------ the screen
  function show(keepPopup) {
    if (!panel || panel.hidden) return;
    if (!keepPopup) closePopup();
    dials = [];
    const p = patch();
    const voices = choose(Array.from({ length: 15 }, (_, i) => [i + 1, i + 1]), p.voices, (v) => { p.voices = Number(v); });
    const tabs = (names, now, set) => make('nav', { className: 'cloudTabs' }, ...names.map((n) => button(n, n === now, () => { set(n); show(); })));
    const upper = { Waveform: waveformTab, Envelopes: envelopesTab, Modulation: modulationTab, Settings: settingsTab }[top]();
    const lower = low === 'Oscillators' ? [make('div', { className: 'cloudColumns' }, oscillator(1), oscillator(2), box('Noise', knob('nColor'), knob('nLevel'))), granularBox()] : low === 'Filters' ? filtersTab() : effectsTab();
    panel.replaceChildren(
      make('header', {}, make('strong', { textContent: 'GRAIN CLOUD' }), ...presetBar(), make('span', { className: 'grow' }),
        flip('Unison mode', p, 'unison'), make('label', {}, 'Num voices ', voices), knob('gain', 'Global level', true), button('Close', false, close)),
      tabs(['Waveform', 'Envelopes', 'Modulation', 'Settings'], top, (n) => { top = n; }),
      make('div', { className: 'cloudUpper' }, ...upper),
      tabs(['Oscillators', 'Filters', 'Effects'], low, (n) => { low = n; }),
      make('div', { className: 'cloudLower' }, ...lower));
    // (The keyboard button is made before it is on the page, so it is wired here.)
    const keys = [...panel.querySelectorAll('button')].find((b) => b.textContent === '🎹');
    if (keys) keys.onclick = quantPopup;
    if (top === 'Waveform') drawWave();
  }

  function close() { release(); closePopup(); panel.hidden = true; showChain(); showRoll(); }
  function open(t) {
    track = t;
    soundOf(t);
    if (!panel) {
      panel = make('div', { id: 'cloudPanel', hidden: true });
      document.body.append(panel);
      panel.addEventListener('pointerdown', (e) => { if (popup && !popup.contains(e.target)) closePopup(); }, true);
      panel.ondragover = (e) => e.preventDefault();
      panel.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); const file = e.dataTransfer.files[0]; if (file) load(track, file); };
      window.addEventListener('keydown', (e) => {
        if (!FloatWin.keys(panel) || panel.hidden || e.key !== 'Escape') return;
        if (popup) closePopup(); else close();
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
    }
    panel.hidden = false;
    show();
    animate();
  }
  function device(t, pick) {
    const p = soundOf(t);
    return withModulators(t, make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Grain cloud' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), make('button', { textContent: 'Open the synth', onclick: () => open(t) }),
        make('small', { textContent: `${p.name} · ${p.sample ? p.sample.name : p.sound || 'Harmonic sweep'}` }))));
  }

  $('addGranular').onclick = () => {
    addMidiTrack();
    const t = state.selected;
    t.name = t.name.replace('MIDI', 'Granular');
    t.instrument = 'Granular';
    t.granular = C.FACTORY.find((f) => f.name === 'Late Sun').make();
    lanes();
    showChain();
    showRoll();
    open(t);
  };

  return { current: () => (panel && !panel.hidden ? track : null), device, open, load };
})();
