// The stack on the picked sampler pad: each layer's waveform, the sum of them, and their shifts,
// fades and envelopes. See padmix.js for how they become the pad's sound.
'use strict';

const PadUI = (() => {
  let view = 0; // ms shown across the waveforms; 0: the whole sound
  const openEnv = new WeakMap(); // layer -> which envelope is being drawn
  let heardAt = 0; // when a change was last played to the listener
  const chosen = new WeakMap(); // sampler -> the recording of the layer whose settings are shown

  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = `
    .device.stack { min-width: 520px; max-width: 640px; }
    .device.stack .body { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .stack canvas { display: block; width: 100%; height: 54px; background: #111317; border-radius: 3px; }
    .stack canvas.sum { height: 46px; }
    .stack .body > * { flex: none; }
    .stack .waves { display: flex; flex-direction: column; gap: 2px; }
    .stack .wave { position: relative; cursor: pointer; border: 1px solid transparent; border-radius: 4px; }
    .stack .wave.on { border-color: #ff9d2e; }
    .stack .wave canvas { height: 34px; }
    .stack .wave.total canvas { height: 46px; }
    .stack .wave span { position: absolute; left: 4px; top: 1px; max-width: 80%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; color: #ddd; text-shadow: 0 0 3px #000, 0 0 3px #000; pointer-events: none; }
    .stack canvas.env { height: 90px; cursor: crosshair; touch-action: none; }
    .stack .layer { border-top: 1px solid var(--line); padding-top: 4px; display: flex; flex-direction: column; gap: 3px; }
    .stack .row { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; font-size: 12px; }
    .stack .row input[type=number] { width: 58px; }
    .stack .row label { display: inline-flex; gap: 4px; align-items: center; }
    .stack .row select { width: auto; }
    .stack .row button { font-size: 12px; padding: 0 8px; }
    .stack b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
  `;

  const bpmNow = () => grid().bpm;

  // A pad that has one plain sound becomes a stack of one the first time it is edited.
  const layersOf = (pad) => pad.layers || [PadMix.newLayer(pad.data, pad.sr, pad.name)];

  function paint(canvas, data, sr, span, colour) {
    requestAnimationFrame(() => {
      const w = (canvas.width = Math.max(1, canvas.clientWidth)), h = (canvas.height = canvas.clientHeight || 54), g = canvas.getContext('2d');
      let peak = 1e-6;
      for (const v of data) peak = Math.max(peak, Math.abs(v));
      const samples = (span * sr) / 1000;
      g.fillStyle = colour;
      for (let x = 0; x < w; x++) {
        const from = Math.floor((x / w) * samples), to = Math.max(from + 1, Math.floor(((x + 1) / w) * samples));
        if (from >= data.length) break;
        let lo = 0, hi = 0;
        for (let i = from; i < Math.min(to, data.length); i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
        g.fillRect(x, h / 2 - (hi / peak) * (h / 2 - 1), 1, Math.max(1, ((hi - lo) / peak) * (h / 2 - 1)));
      }
      g.fillStyle = '#888';
      g.font = '10px system-ui';
      g.fillText(`${Math.round(span)} ms`, w - 46, h - 3);
    });
  }

  function device(track) {
    const sample = track.sample, i = Math.max(0, Math.min(PADS - 1, sample.sel || 0)), pad = sample.pads[i];
    const body = make('div', { className: 'body' });
    const section = make('section', { className: 'device stack' }, make('div', { className: 'title', textContent: `Pad ${i + 1} layers` }), body);
    const sr = state.sr;

    const put = (layers, data) => (sample.pads[i] = { data, sr, name: layers.length > 1 ? `${layers[0].name} +${layers.length - 1}` : layers[0].name, layers });
    // With the song stopped a change is heard by playing the pad (while it plays, the next hit has it).
    const hear = (now) => {
      if (source || !sample.pads[i] || (!now && performance.now() - heardAt < 350)) return;
      heardAt = performance.now();
      hitPad(track, i);
    };

    // While something is being dragged or typed: the pad's sound and its pictures are remade, and the
    // panel is left as it is, so that what is held stays held. A slow mix is remade less often.
    let timer = 0, last = 0, cost = 0, sum = null;
    const waves = [];
    const remake = () => {
      clearTimeout(timer);
      timer = 0;
      const began = performance.now(), made = PadMix.mix(layers, sr, bpmNow()), across = view || (made.data.length * 1000) / sr;
      put(layers, made.data);
      paint(sum, made.data, sr, across, '#ff9d2e');
      made.placed.forEach((data, n) => paint(waves[n], data, sr, across, '#59b4e6'));
      notesChanged(track);
      last = performance.now();
      cost = last - began;
    };
    const live = () => {
      if (!timer) timer = setTimeout(() => { remake(); hear(); }, Math.max(0, Math.max(60, 3 * cost) - (performance.now() - last)));
    };

    // Keeps the layers, remakes the pad's sound and draws the panel again.
    const keep = (layers) => {
      clearTimeout(timer);
      if (!layers.length) sample.pads[i] = null;
      else put(layers, PadMix.mix(layers, sr, bpmNow()).data);
      notesChanged(track);
      redraw();
      showRoll();
    };
    const redraw = () => {
      const at = body.scrollTop;
      showChain();
      const again = document.querySelector('.device.stack .body');
      if (again) again.scrollTop = at;
    };
    // A layer just added is the one whose settings are shown.
    const add = (data, rate, name) => { chosen.set(sample, data); keep([...(sample.pads[i] ? layersOf(sample.pads[i]) : []), PadMix.newLayer(data, rate, name)]); };
    const addFiles = async (files) => {
      for (const file of files) {
        try { const read = await readAudio(file); add(mono(read.track), read.sr, baseName(file.name)); }
        catch (e) { status(`${file.name}: could not be read as audio`); }
      }
    };

    const pick = make('input', { type: 'file', accept: 'audio/*,.wav', multiple: true, hidden: true });
    pick.onchange = () => addFiles([...pick.files]);
    const drum = make('select', { title: 'Stack one of the drum designer’s sounds' }, new Option('+ Drum sound…', ''), ...DrumSynth.KIT.map((k) => new Option(k, k)));
    drum.onchange = () => { if (drum.value) add(DrumSynth.render(DrumSynth.voiceOf(drum.value), sr), sr, drum.value); };
    section.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    section.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); addFiles([...e.dataTransfer.files]); });

    const layers = pad ? layersOf(pad) : [];
    const made = pad ? PadMix.mix(layers, sr, bpmNow()) : null;
    const span = view || (made ? (made.data.length * 1000) / sr : 1000);
    const zoom = make('select', { title: 'How much of the sound the waveforms show' }, new Option('Whole sound', 0), new Option('First 200 ms', 200), new Option('First 50 ms', 50), new Option('First 10 ms', 10));
    zoom.value = view;
    zoom.onchange = () => { view = Number(zoom.value); showChain(); };

    body.append(make('div', { className: 'row' },
      make('button', { textContent: '+ Sample…', onclick: () => pick.click() }), drum, pick,
      make('button', { textContent: 'Align transients', disabled: layers.length < 2, title: 'Shifts the layers so their hits begin together', onclick: () => { PadMix.align(layers, sr, bpmNow()).forEach((ms, n) => (layers[n].shift = ms)); keep(layers); } }),
      make('button', { textContent: 'Play', disabled: !pad, onclick: () => hitPad(track, i) }),
      zoom));
    if (!pad) { body.append(make('small', { textContent: 'This pad is empty. Add samples or drum sounds, or drop files here; each one stacks on the last.' })); return section; }

    sum = make('canvas', { className: 'sum' });
    // The sum on top, each layer under it on the same time scale; a click on one shows its settings.
    const picked = Math.max(0, layers.findIndex((l) => l.data === chosen.get(sample)));
    body.append(make('div', { className: 'waves' },
      make('div', { className: 'wave total' }, sum, make('span', { textContent: 'Sum' })),
      ...layers.map((layer, n) => {
        const wave = (waves[n] = make('canvas'));
        paint(wave, made.placed[n], sr, span, '#59b4e6');
        return make('div', { className: `wave${n === picked ? ' on' : ''}`, title: `${layer.name}: click for its settings`, onclick: () => { chosen.set(sample, layer.data); redraw(); } },
          wave, make('span', { textContent: `${n + 1}. ${layer.name}` }));
      })));
    paint(sum, made.data, sr, span, '#ff9d2e');

    [[layers[picked], picked]].forEach(([layer, n]) => {
      const number = (key, label, step, min, max, title, blank) => {
        const input = make('input', { type: 'number', step, min, max, value: layer[key] ?? '', placeholder: blank || '', title });
        if (!blank) input.knobDefault = 0;
        const take = () => { layer[key] = input.value === '' && blank ? null : Math.max(min, Math.min(max, Number(input.value) || 0)); };
        // (A number half typed reads as empty: it waits.)
        input.oninput = () => { if (input.value !== '') { take(); live(); } };
        input.onchange = () => { take(); input.value = layer[key] ?? ''; remake(); hear(true); };
        return make('label', { title }, `${label} `, input);
      };
      const nudge = (ms, text) => make('button', { textContent: text, title: `Shift ${ms > 0 ? 'right' : 'left'} 1 ms (with Shift held, 0.1 ms)`, onclick: (e) => { layer.shift = Math.round(((layer.shift || 0) + (e.shiftKey ? ms / 10 : ms)) * 100) / 100; keep(layers); } });
      const envAdd = make('select', { title: 'Draw an envelope for this layer' }, new Option('+ Envelope…', ''),
        ...Object.entries(PadMix.TARGETS).filter(([k]) => !layer.envs.some((e) => e.target === k)).map(([k, t]) => new Option(t.name, k)));
      envAdd.onchange = () => {
        if (!envAdd.value) return;
        layer.envs.push(PadMix.newEnvelope(envAdd.value, (layer.data.length * 1000) / layer.sr));
        openEnv.set(layer.data, envAdd.value);
        keep(layers);
      };
      const box = make('div', { className: 'layer' },
        make('div', { className: 'row' }, make('b', { textContent: `${n + 1}. ${layer.name}`, title: layer.name }),
          nudge(-1, '◀'), number('shift', 'Shift ms', 0.1, -5000, 5000, 'Later (right) if positive, earlier (left) if negative: what moves before the start is cut off'), nudge(1, '▶'),
          make('button', { textContent: '×', title: 'Take this layer off the pad', onclick: () => keep(layers.filter((_, k) => k !== n)) })),
        make('div', { className: 'row' },
          number('fadeIn', 'Fade in ms', 1, 0, 10000, 'How long it takes to reach full level'),
          number('hold', 'Hold ms', 1, 0, 20000, 'How long it stays at full level before fading out; empty: to the end', 'to end'),
          number('fadeOut', 'Fade out ms', 1, 0, 10000, 'How long it takes to fall away'),
          number('gainDb', 'Level dB', 0.5, -48, 24, 'Level of this layer'),
          number('semis', 'Pitch st', 0.1, -36, 36, 'Semitones up or down'),
          envAdd));

      if (layer.envs.length) {
        const env = layer.envs.find((e) => e.target === openEnv.get(layer.data)) || layer.envs[0];
        const tabs = layer.envs.map((e) => make('button', { textContent: PadMix.TARGETS[e.target].name, className: e === env ? 'on' : '', onclick: () => { openEnv.set(layer.data, e.target); showChain(); } }));
        const info = PadMix.TARGETS[env.target];
        const amount = make('input', { type: 'number', step: 1, min: -48, max: 48, value: env.amount });
        amount.knobDefault = info.amount;
        const turn = () => { env.amount = Math.max(-48, Math.min(48, Number(amount.value) || 0)); };
        amount.oninput = () => { if (amount.value !== '') { turn(); live(); } };
        amount.onchange = () => { turn(); amount.value = env.amount; remake(); hear(true); };
        box.append(make('div', { className: 'row' }, ...tabs, ...(info.amount ? [make('label', {}, 'Top of the curve, semitones ', amount)] : []),
          make('button', { textContent: 'Remove envelope', onclick: () => { layer.envs.splice(layer.envs.indexOf(env), 1); keep(layers); } })),
        ...curve(env, () => Math.max(env.points[env.points.length - 1][0] * 1.15, span, 1), () => { keep(layers); hear(true); }, live),
        make('small', { textContent: 'Click to add a node. Drag a node to move it, or drag a line up and down to curve it. Double-click or right-click removes a node. Wheel zooms; drag empty space to pan.' }));
        const mode = make('select', { title: 'Play the curve once, or over and over as an LFO' }, new Option('Once', ''), new Option('Repeat, in Hz', 'hz'), new Option('Repeat, in time (BPM)', 'beats'));
        mode.value = env.loop?.mode || '';
        mode.onchange = () => { if (mode.value) env.loop = { mode: mode.value, hz: env.loop?.hz || 8, beats: env.loop?.beats || 0.25 }; else delete env.loop; keep(layers); };
        const rate = [];
        if (env.loop?.mode === 'hz') {
          const hz = make('input', { type: 'number', min: 0.01, max: 2000, step: 0.1, value: env.loop.hz });
          hz.knobDefault = 8;
          const spin = () => { env.loop.hz = Math.max(0.01, Math.min(2000, Number(hz.value) || 1)); };
          hz.oninput = () => { if (hz.value !== '') { spin(); live(); } };
          hz.onchange = () => { spin(); hz.value = env.loop.hz; remake(); hear(true); };
          rate.push(make('label', {}, hz, ' Hz'));
        } else if (env.loop) {
          const beats = make('select', {}, ...[['1/64', 1 / 16], ['1/32', 1 / 8], ['1/16 triplet', 1 / 6], ['1/16', 1 / 4], ['1/8 triplet', 1 / 3], ['1/8', 1 / 2], ['1/4', 1], ['1/2', 2], ['1 bar', 4], ['2 bars', 8]].map(([t, v]) => new Option(t, v)));
          beats.value = env.loop.beats;
          beats.onchange = () => { env.loop.beats = Number(beats.value); keep(layers); };
          rate.push(make('label', {}, 'Every ', beats), make('small', { textContent: `at ${bpmNow()} BPM` }));
        }
        box.append(make('div', { className: 'row' }, make('label', {}, 'Runs ', mode), ...rate));
      }
      body.append(box);
    });
    return section;
  }

  // The envelope's points, drawn, bent and dragged. Returns the graph and its zoom buttons.
  // `moving` is told of each step of a drag that changes the curve, `done` of the change that is left.
  function curve(env, whole, done, moving) {
    const canvas = make('canvas', { className: 'env' });
    const view = () => CurveView.of(env, whole());
    const size = () => canvas.getBoundingClientRect();
    const msAt = (e) => { const r = size(), v = view(); return v.from + ((e.clientX - r.left) / r.width) * v.span; };
    const heightAt = (e) => { const r = size(); return Math.max(0, Math.min(1, 1 - (e.clientY - r.top - 4) / (r.height - 18))); };
    const draw = () => {
      if (!canvas.clientWidth) return;
      const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight || 90), g = canvas.getContext('2d'), v = view();
      const x = (ms) => ((ms - v.from) / v.span) * w, y = (u) => 4 + (1 - u) * (h - 18);
      const { step, text } = CurveView.ticks(v.span);
      g.font = '10px system-ui';
      for (let ms = Math.ceil(v.from / step) * step; ms < v.from + v.span; ms += step) {
        g.fillStyle = '#2a303a';
        g.fillRect(Math.round(x(ms)), 0, 1, h);
        g.fillStyle = '#98a0ab';
        g.fillText(text(ms), x(ms) + 3, h - 3);
      }
      g.strokeStyle = '#ff9d2e';
      g.beginPath();
      for (let px = 0; px <= w; px++) { const u = y(PadMix.value(env, v.from + (px / w) * v.span, bpmNow())); if (px) g.lineTo(px, u); else g.moveTo(px, u); }
      g.stroke();
      g.fillStyle = '#fff';
      if (!env.loop) for (const [ms, u] of env.points) g.fillRect(x(ms) - 3, y(u) - 3, 6, 6);
      else { g.fillStyle = '#98a0ab'; g.fillText('Repeating: set it to Once to edit the nodes', 6, 12); }
    };
    requestAnimationFrame(draw);
    const near = (e) => {
      const r = size(), v = view();
      return env.points.findIndex(([ms, u]) => Math.hypot(r.left + ((ms - v.from) / v.span) * r.width - e.clientX, r.top + 4 + (1 - u) * (r.height - 18) - e.clientY) < (e.pointerType === 'touch' ? 20 : 9));
    };
    const remove = (k) => { if (env.points.length > 2) { env.points.splice(k, 1); done(); } };
    canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.onpointerdown = (down) => {
      down.preventDefault();
      const fixed = !!env.loop, k = fixed ? -1 : near(down);
      if (down.button === 2) { if (k >= 0) remove(k); return; }
      if (down.detail >= 2 && k >= 0) { remove(k); return; }
      const ms0 = msAt(down), r = size();
      // The line under the pointer, to be bent: the segment from node `seg`.
      const onLine = !fixed && k < 0 && Math.abs(r.top + 4 + (1 - PadMix.at(env.points, ms0)) * (r.height - 18) - down.clientY) < 10;
      const seg = onLine ? env.points.findIndex((p, n) => n + 1 < env.points.length && ms0 >= p[0] && ms0 <= env.points[n + 1][0]) : -1;
      const from = seg >= 0 ? env.points[seg][2] || 0 : 0;
      let moved = false, panned = down.clientX;
      canvas.setPointerCapture(down.pointerId);
      canvas.onpointermove = (e) => {
        if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
        moved = true;
        if (k >= 0) {
          const low = k ? env.points[k - 1][0] : 0, high = k + 1 < env.points.length ? env.points[k + 1][0] : 60000;
          env.points[k] = [k ? Math.round(Math.max(low, Math.min(high, msAt(e))) * 10) / 10 : 0, heightAt(e), env.points[k][2] || 0];
        } else if (seg >= 0) {
          const falls = env.points[seg + 1][1] < env.points[seg][1];
          env.points[seg][2] = Math.max(-1, Math.min(1, from + ((e.clientY - down.clientY) / 60) * (falls ? -1 : 1)));
        } else {
          CurveView.pan(env, whole(), ((panned - e.clientX) / Math.max(1, size().width)) * view().span);
          panned = e.clientX;
        }
        draw();
        if (k >= 0 || seg >= 0) moving();
      };
      canvas.onpointerup = canvas.onpointercancel = (e) => {
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
        if (moved) { if (k >= 0 || seg >= 0) done(); return; }
        if (k >= 0 || fixed || e.type !== 'pointerup') return;
        const ms = Math.round(msAt(e) * 10) / 10, at = env.points.findIndex((p) => p[0] > ms);
        const node = [ms, seg >= 0 ? PadMix.at(env.points, ms) : heightAt(e), 0];
        if (at < 0) env.points.push(node); else env.points.splice(Math.max(1, at), 0, node);
        done();
      };
    };
    CurveView.wheel(canvas, env, whole, msAt, draw);
    return [canvas, CurveView.buttons(env, whole, draw)];
  }

  return { device };
})();
