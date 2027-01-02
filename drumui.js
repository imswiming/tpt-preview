// The drum designer on the page: a sound made of blocks, each with only the controls it has, a
// picture of its frequencies over time to drag things about on, and curves to draw. The sound itself
// is in drumsynth.js. An audio track can be rebuilt as such a sound ("Rebuild as a synth").
const DrumUI = (() => {
  const DS = window.DrumSynth;
  const FMIN = 40, FMAX = 20000, SPECTRUM = { w: 640, h: 220 };
  const logY = (hz, h) => h - (Math.log(hz / FMIN) / Math.log(FMAX / FMIN)) * h;
  const hzAtY = (y, h) => FMIN * (FMAX / FMIN) ** ((h - y) / h);
  const fmt = (v, c) => `${Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100}${c[6] || ''}`;

  const voiceOf = (track) => {
    const sample = (track.sample = track.sample || {});
    if (!sample.voice) sample.voice = DS.voiceOf('Kick');
    return sample.voice;
  };
  const moved = (track, taste = 60) => instrumentMoved(track, taste);
  const settled = (track) => { renderMidi(track); heard(); };

  // ------------------------------------------------------------ a picture of the sound
  function spectrogram(signal, sr, seconds, w, h) {
    const S = 512, H = Math.max(64, Math.floor((seconds * sr - S) / w)), re = new Float64Array(S), im = new Float64Array(S);
    const hann = Float64Array.from({ length: S }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / S));
    const img = new ImageData(w, h), column = new Float32Array(h);
    for (let x = 0; x < w; x++) {
      for (let i = 0; i < S; i++) { re[i] = (signal[x * H + i] || 0) * hann[i]; im[i] = 0; }
      DSP.fft(re, im, false);
      column.fill(-90);
      for (let k = 1; k < S / 2; k++) {
        const hz = (k * sr) / S;
        if (hz < FMIN) continue;
        const y = Math.round(logY(hz, h));
        if (y >= 0 && y < h) column[y] = Math.max(column[y], 10 * Math.log10((re[k] * re[k] + im[k] * im[k]) / S + 1e-12));
      }
      let last = -90; // between the bins the lows are sparse: fill the gaps from the row above
      for (let y = h - 1; y >= 0; y--) { if (column[y] > -90) last = column[y]; else column[y] = last - 1; }
      for (let y = 0; y < h; y++) {
        const v = Math.max(0, Math.min(1, (column[y] + 60) / 55)), o = (y * w + x) * 4;
        img.data[o] = 20 + 235 * v ** 1.5; img.data[o + 1] = 25 + 170 * v ** 2.2; img.data[o + 2] = 40 + 120 * v * (1 - v) * 3; img.data[o + 3] = 255;
      }
    }
    return img;
  }

  // The handles on the picture, as {x, y, set(x, y), …}, for the blocks as they are now.
  function handles(voice, ms, w, h) {
    const out = [], X = (t) => (t / ms) * w, T = (x) => Math.max(0, (x / w) * ms);
    for (const b of voice.blocks) {
      if (b.type === 'tone') {
        const pts = b.pitch || [[0, 0]];
        pts.forEach((p, i) => out.push({ block: b, kind: 'pitch', x: X(p[0]), y: logY(b.freq * 2 ** (p[1] / 12), h), index: i,
          set: (x, y) => { p[0] = i ? Math.round(T(x) * 10) / 10 : 0; p[1] = Math.max(-48, Math.min(48, 12 * Math.log2(hzAtY(y, h) / b.freq))); pts.sort((a, c) => a[0] - c[0]); } }));
        out.push({ block: b, kind: 'freq', x: X(Math.min(ms, b.decay * (voice.stretch || 1))), y: logY(b.freq, h), square: true, set: (x, y) => { b.freq = Math.round(hzAtY(y, h)); } });
      } else if (b.type === 'noise') out.push({ block: b, kind: 'freq', x: X(b.decay * (voice.stretch || 1) * 0.5), y: logY(b.freq, h), square: true, set: (x, y) => { b.freq = Math.round(hzAtY(y, h)); } });
      else if (b.type === 'click') out.push({ block: b, kind: 'freq', x: 3, y: logY(b.freq, h), square: true, set: (x, y) => { b.freq = Math.round(hzAtY(y, h)); } });
      else if (b.type === 'resonator') out.push({ block: b, kind: 'freq', x: X(b.decay * (voice.stretch || 1) * 0.3), y: logY(b.freq, h), square: true, set: (x, y) => { b.freq = Math.round(hzAtY(y, h)); } });
    }
    return out;
  }

  function overlay(g, voice, ms, w, h) {
    const X = (t) => (t / ms) * w;
    g.lineWidth = 1.5;
    for (const b of voice.blocks) {
      const k = voice.stretch || 1;
      if (b.type === 'tone') {
        g.strokeStyle = '#7ee0ff'; g.beginPath();
        for (let t = 0; t <= ms; t += ms / 160) { const x = X(t), y = logY(b.freq * 2 ** (DS.curveAt(b.pitch, t) / 12), h); t ? g.lineTo(x, y) : g.moveTo(x, y); if (t > b.decay * k * 1.4) break; }
        g.stroke();
      } else if (b.type === 'noise') {
        const half = (b.freq / Math.max(0.3, b.q)) * 0.5, end = X(Math.min(ms, b.decay * k * 1.2));
        g.fillStyle = 'rgba(255,200,90,0.20)'; g.strokeStyle = '#ffc85a';
        const y1 = logY(Math.min(FMAX, b.freq + half), h), y2 = logY(Math.max(FMIN, b.freq - half), h);
        g.fillRect(0, y1, end, Math.max(2, y2 - y1)); g.strokeRect(0, y1, end, Math.max(2, y2 - y1));
      } else if (b.type === 'resonator') {
        g.strokeStyle = '#c0ff7e';
        for (let m = 0; m < Math.round(b.modes); m++) { const hz = b.freq * b.spread ** (m * 0.8 + (m ? 0.3 : 0)); if (hz > FMAX) break; const y = logY(hz, h); g.beginPath(); g.moveTo(0, y); g.lineTo(X(Math.min(ms, b.decay * k / (1 + b.damp * m * 0.5))), y); g.stroke(); }
      } else if (b.type === 'click') { g.fillStyle = '#ff8a8a'; g.fillRect(0, logY(b.freq, h) - 6, Math.max(3, X(b.decay)), 12); }
    }
  }

  function profile(track, voice) {
    const canvas = make('canvas', { width: SPECTRUM.w, height: SPECTRUM.h }), g = canvas.getContext('2d');
    canvas.style.cssText = 'width:640px;height:220px;max-width:100%;border-radius:4px;touch-action:none;cursor:crosshair';
    let backdrop = null, ms = 600, drag = null, redo = null;
    const sr = state.sr;
    function build() {
      const sound = DS.render(voice, sr);
      ms = Math.max(120, Math.min(2500, (sound.length / sr) * 1000));
      backdrop = spectrogram(sound, sr, ms / 1000, SPECTRUM.w, SPECTRUM.h);
      paint();
    }
    function paint() {
      if (!backdrop) return;
      g.putImageData(backdrop, 0, 0);
      overlay(g, voice, ms, SPECTRUM.w, SPECTRUM.h);
      g.font = '10px system-ui'; g.fillStyle = '#cfd6e0';
      for (const hz of [100, 1000, 10000]) { const y = logY(hz, SPECTRUM.h); g.fillRect(0, y, 6, 1); g.fillText(hz >= 1000 ? `${hz / 1000}k` : hz, 8, y - 2); }
      g.fillText(`${Math.round(ms)} ms`, SPECTRUM.w - 46, SPECTRUM.h - 4);
      for (const hd of handles(voice, ms, SPECTRUM.w, SPECTRUM.h)) { g.fillStyle = hd.kind === 'pitch' ? '#fff' : '#ffe08a'; g.strokeStyle = '#000'; g.lineWidth = 1; if (hd.square) { g.fillRect(hd.x - 5, hd.y - 5, 10, 10); g.strokeRect(hd.x - 5, hd.y - 5, 10, 10); } else { g.beginPath(); g.arc(hd.x, hd.y, 4.5, 0, 7); g.fill(); g.stroke(); } }
    }
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * SPECTRUM.w, ((e.clientY - r.top) / r.height) * SPECTRUM.h]; };
    const near = (x, y) => handles(voice, ms, SPECTRUM.w, SPECTRUM.h).map((hd) => ({ hd, d: Math.hypot(hd.x - x, hd.y - y) })).filter((c) => c.d < 11).sort((a, b) => a.d - b.d)[0];
    canvas.onpointerdown = (e) => {
      const [x, y] = at(e), hit = near(x, y);
      if (e.button === 2 && hit && hit.hd.kind === 'pitch' && hit.hd.index) { hit.hd.block.pitch.splice(hit.hd.index, 1); e.preventDefault(); refresh(); return; }
      if (hit) { drag = hit.hd; canvas.setPointerCapture(e.pointerId); }
    };
    canvas.onpointermove = (e) => {
      const [x, y] = at(e);
      if (!drag) { canvas.style.cursor = near(x, y) ? 'grab' : 'crosshair'; return; }
      drag.set(Math.max(0, Math.min(SPECTRUM.w, x)), Math.max(0, Math.min(SPECTRUM.h, y)));
      paint(); moved(track); clearTimeout(redo); redo = setTimeout(() => { refresh(); }, 250);
    };
    canvas.onpointerup = () => { if (drag) { drag = null; refresh(); settled(track); } };
    canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.ondblclick = (e) => { // a new point on a tone's pitch line, or an old one taken away
      const [x, y] = at(e), t = (x / SPECTRUM.w) * ms, hit = near(x, y);
      if (hit && hit.hd.kind === 'pitch') {
        if (hit.hd.index) { hit.hd.block.pitch.splice(hit.hd.index, 1); refresh(); settled(track); }
        return;
      }
      const tone = voice.blocks.filter((b) => b.type === 'tone').sort((a, b) => Math.abs(logY(a.freq * 2 ** (DS.curveAt(a.pitch, t) / 12), SPECTRUM.h) - y) - Math.abs(logY(b.freq * 2 ** (DS.curveAt(b.pitch, t) / 12), SPECTRUM.h) - y))[0];
      if (!tone || Math.abs(logY(tone.freq * 2 ** (DS.curveAt(tone.pitch, t) / 12), SPECTRUM.h) - y) > 14) return;
      tone.pitch = tone.pitch || [[0, 0]];
      tone.pitch.push([Math.round(t * 10) / 10, DS.curveAt(tone.pitch, t)]);
      tone.pitch.sort((a, b) => a[0] - b[0]);
      refresh(); settled(track);
    };
    const holder = make('div', {}, canvas, make('small', { textContent: 'The sound as frequencies over time. Drag the round points to bend a tone\'s pitch (double-click its line to add one, right-click one to remove it), the squares to move a tone, noise band, click or resonator up or down.' }));
    holder.refresh = build;
    build();
    return holder;
  }

  // ------------------------------------------------------------ a curve to draw
  function curveBox(points, o, onchange) {
    const w = 260, h = 78, canvas = make('canvas', { width: w, height: h });
    canvas.style.cssText = 'width:260px;height:78px;background:#12151b;border-radius:4px;touch-action:none';
    const g = canvas.getContext('2d'), X = (v) => (o.log ? (Math.log(v / o.xmin) / Math.log(o.xmax / o.xmin)) * w : ((v - o.xmin) / (o.xmax - o.xmin)) * w), Y = (v) => h - 4 - ((v - o.ymin) / (o.ymax - o.ymin)) * (h - 8);
    const unX = (x) => (o.log ? o.xmin * (o.xmax / o.xmin) ** (x / w) : o.xmin + (x / w) * (o.xmax - o.xmin)), unY = (y) => o.ymin + ((h - 4 - y) / (h - 8)) * (o.ymax - o.ymin);
    let drag = -1;
    const paint = () => {
      g.clearRect(0, 0, w, h);
      g.strokeStyle = '#2a303a'; g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke();
      g.strokeStyle = '#7ee0ff'; g.lineWidth = 2; g.beginPath();
      points.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1]))));
      g.stroke();
      g.fillStyle = '#fff';
      for (const p of points) { g.beginPath(); g.arc(X(p[0]), Y(p[1]), 4, 0, 7); g.fill(); }
    };
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * w, ((e.clientY - r.top) / r.height) * h]; };
    canvas.onpointerdown = (e) => {
      const [x, y] = at(e);
      drag = points.findIndex((p) => Math.hypot(X(p[0]) - x, Y(p[1]) - y) < 9);
      if (e.button === 2 || (e.detail >= 2 && drag >= 0)) { if (drag > 0 || (drag === 0 && points.length > 1 && !o.keepFirst)) { points.splice(drag, 1); onchange(true); paint(); } drag = -1; e.preventDefault(); return; }
      if (drag < 0) { points.push([unX(x), Math.max(o.ymin, Math.min(o.ymax, unY(y)))]); points.sort((a, b) => a[0] - b[0]); drag = points.findIndex((p) => Math.abs(X(p[0]) - x) < 1); onchange(false); paint(); }
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e) => {
      if (drag < 0) return;
      const [x, y] = at(e), p = points[drag];
      p[0] = drag === 0 && o.keepFirst ? p[0] : Math.max(o.xmin, Math.min(o.xmax, unX(x)));
      p[1] = Math.max(o.ymin, Math.min(o.ymax, unY(y)));
      points.sort((a, b) => a[0] - b[0]); drag = points.indexOf(p);
      onchange(false); paint();
    };
    canvas.onpointerup = () => { if (drag >= 0) { drag = -1; onchange(true); } };
    canvas.oncontextmenu = (e) => e.preventDefault();
    paint();
    return canvas;
  }

  // ------------------------------------------------------------ the controls of one block
  // `spot` names the setting for the modulators: 'blocks:<the block's uid>' or 'whole'.
  function slider(owner, c, track, repaint, onSettled, spot) {
    const input = make('input', { type: 'range', min: c[7] ? Math.log(c[2]) : c[2], max: c[7] ? Math.log(c[3]) : c[3], step: c[7] ? 0.001 : c[4], value: c[7] ? Math.log(Math.max(c[2], owner[c[0]])) : owner[c[0]] });
    const out = make('output', { textContent: fmt(owner[c[0]], c) });
    input.knobDefault = c[7] ? Math.log(Math.max(c[2], c[5])) : c[5];
    const value = () => (c[7] ? Math.round(Math.exp(Number(input.value)) * 100) / 100 : Number(input.value));
    input.oninput = () => { owner[c[0]] = value(); out.textContent = fmt(owner[c[0]], c); moved(track); repaint(); };
    input.onchange = () => { settled(track); };
    const row = make('label', { style: 'display:flex;gap:6px;align-items:center' }, make('span', { textContent: c[1], style: 'min-width:150px' }), input, out);
    const found = spot && ModRack.ofInstrument(track).find((t) => t.key === `${spot}:${c[0]}`);
    row.autoShow = (v) => { input.value = c[7] ? Math.log(v) : v; out.textContent = fmt(v, c); };
    // (A wide setting's slider goes by ratio: the ring on its knob needs to know.)
    if (found) autoInstrument(row, track, found);
    if (found) ModRack.target(row, { ...found, holder: track, device: 'instrument', toInput: c[7] ? Math.log : null, fromInput: c[7] ? Math.exp : null });
    return row;
  }

  function blockCard(track, voice, b, rebuild, repaint) {
    const def = DS.BLOCKS[b.type], card = make('div', { className: 'drumBlock' });
    card.style.cssText = 'border:1px solid #2f3541;border-radius:6px;padding:6px 8px;margin:6px 0;display:flex;flex-direction:column;gap:3px';
    const del = make('button', { textContent: 'Remove', title: 'Take this block out of the sound' });
    del.onclick = () => { voice.blocks.splice(voice.blocks.indexOf(b), 1); rebuild(); settled(track); };
    card.append(make('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, make('b', { textContent: def.label }), del));
    for (const c of def.controls) card.append(slider(b, c, track, repaint, () => { rebuild(); settled(track); }, `blocks:${b.uid}`));
    for (const [key, label, ymin, ymax] of def.curves) {
      const toggle = make('div', { style: 'display:flex;flex-direction:column;gap:2px' }), wrap = () => {
        toggle.replaceChildren(make('small', { textContent: label }));
        if (b[key]) {
          const o = key === 'gains' ? { log: true, xmin: 40, xmax: 20000, ymin, ymax } : key === 'loud' ? { xmin: 0, xmax: Math.max(50, b.decay * 1.6), ymin, ymax } : key === 'sweep' ? { xmin: 0, xmax: Math.max(50, b.decay * 1.6), ymin, ymax } : { xmin: 0, xmax: Math.max(60, b.decay * 0.6), ymin, ymax, keepFirst: true };
          toggle.append(curveBox(b[key], o, (done) => { moved(track); repaint(); if (done) { rebuild(); settled(track); } }));
          if (key !== 'gains' && key !== 'pitch') { const off = make('button', { textContent: 'Use the plain curve instead' }); off.onclick = () => { b[key] = null; wrap(); rebuild(); settled(track); }; toggle.append(off); }
        } else {
          const on = make('button', { textContent: 'Draw a curve' });
          on.onclick = () => { b[key] = key === 'loud' ? [[0, 1], [b.decay * 0.4, 0.3], [b.decay, 0]] : [[0, 0], [b.decay * 0.5, 0]]; wrap(); rebuild(); settled(track); };
          toggle.append(on);
        }
      };
      wrap();
      card.append(toggle);
    }
    return card;
  }

  // ------------------------------------------------------------ the instrument
  // Each block has a name of its own, for the modulators to hold on to.
  const nameBlocks = (voice) => voice.blocks.forEach((b) => { if (!b.uid) b.uid = newId(); });

  function device(track, instrumentPick) {
    const voice = voiceOf(track), sample = track.sample;
    nameBlocks(voice);
    const body = make('div', { className: 'body', style: 'display:flex;flex-direction:column;gap:4px;min-width:680px;max-width:680px' });
    const pic = profile(track, voice), list = make('div');
    let timer = null;
    const repaint = () => { clearTimeout(timer); timer = setTimeout(() => pic.refresh(), 120); };
    function rebuild() {
      list.replaceChildren(...voice.blocks.map((b) => blockCard(track, voice, b, rebuild, repaint)));
      pic.refresh();
    }
    const preset = make('select', {}, make('option', { value: '', textContent: 'Start from…' }), ...DS.KIT.map((k) => make('option', { value: k, textContent: k })));
    preset.onchange = () => { if (!preset.value) return; const v = DS.voiceOf(preset.value); voice.blocks = v.blocks; voice.stretch = 1; voice.level = 0; preset.value = ''; nameBlocks(voice); settled(track); showChain(); };
    const add = make('select', {}, make('option', { value: '', textContent: 'Add a block…' }), ...Object.entries(DS.BLOCKS).map(([k, d]) => make('option', { value: k, textContent: d.label })));
    add.onchange = () => { if (!add.value) return; voice.blocks.push(DS.newBlock(add.value)); add.value = ''; nameBlocks(voice); settled(track); showChain(); };
    const whole = DS.WHOLE.map((c) => { if (voice[c[0]] === undefined) voice[c[0]] = c[5]; return slider(voice, c, track, repaint, () => { rebuild(); settled(track); }, 'whole'); });
    const attackNames = ['Full sound', 'Click / transient only', 'Without the transient'];
    const attack = make('select', {}, ...attackNames.map((n, i) => make('option', { value: i, textContent: n })));
    attack.value = voice.transient || 0;
    attack.onchange = () => { voice.transient = Number(attack.value); rebuild(); settled(track); };
    rebuild();
    body.append(
      make('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, ...(instrumentPick ? [make('label', {}, 'Sound ', instrumentPick)] : []), preset, add),
      pic,
      make('div', { style: 'border:1px solid #2f3541;border-radius:6px;padding:6px 8px;display:flex;flex-direction:column;gap:3px' }, make('b', { textContent: 'Whole sound' }),
        make('label', {}, 'Attack ', attack), ...whole.filter((_, i) => DS.WHOLE[i][0] !== 'transient')),
      list,
      make('small', { textContent: 'Notes play this sound; the note C4 (60) plays it as made and other notes tune it up or down. Hits can come from the piano roll.' }));
    // Pitch and volume have no control of their own, so are chips in the panel; so are none of the rest.
    const targets = ModRack.ofInstrument(track);
    body.append(ModRack.panel(track, 'instrument', targets, targets.filter((t) => t.key === 'pitch' || t.key === 'level').map((t) => ({ ...t }))));
    return make('section', { className: 'device sampler' }, make('div', { className: 'title', textContent: 'Drum synth' }), body);
  }

  // ------------------------------------------------------------ rebuilding a recording as a synth
  function fitDevice(track) {
    const go = make('button', { textContent: 'Rebuild as a synth', title: 'Listens to this one drum hit and makes a synth that plays it, with controls made for this sound' });
    go.onclick = () => {
      go.disabled = true; status('Listening to the drum…');
      setTimeout(() => {
        try {
          const began = performance.now(), sr = state.sr, data = DSP.mono(track.audio);
          const voice = DS.fit(data, sr, { name: track.name });
          const { bpm, offset } = grid(), beat = 60 / bpm, shift = (track.offset || 0) / sr - offset;
          const notes = [0, 1, 2, 3].map((i) => ({ pitch: 60, start: Math.max(0, Math.round(shift / beat)) + i, length: 0.5 }));
          const made = { ...newTrack(`${track.name} synth`, [new Float32Array(1)]), midi: true, notes, instrument: 'Drum synth', sample: { voice } };
          state.tracks.push(made);
          renderMidi(made);
          state.stale = false;
          if (state.mode !== 'multi') setMode('multi'); else { lanes(); changed(false); }
          select(made);
          status(`Built a synth of ${voice.blocks.length} blocks (${Math.round(performance.now() - began)} ms). The original is still on its track: mute it to hear only the synth.`);
        } finally { go.disabled = false; }
      }, 30);
    };
    return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Drum as a synth' }),
      make('div', { className: 'body' }, go, make('small', { textContent: 'For one drum hit (kick, snare, hat, clap…). Finds its tones, noise bands and click and builds a synth with controls for just those, plus a picture of its frequencies to edit.' })));
  }

  return { device, fitDevice };
})();
