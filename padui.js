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
    .stack canvas { display: block; width: 100%; height: 54px; background: #111317; border-radius: var(--radius-s); }
    .stack canvas.sum { height: 46px; }
    .stack .body > * { flex: none; }
    .stack .waves { display: flex; flex-direction: column; gap: 2px; }
    .stack .wave { position: relative; cursor: pointer; border: 1px solid transparent; border-radius: var(--radius-s); }
    .stack .wave.on { border-color: #ff9d2e; }
    .stack .wave canvas { height: 34px; }
    .stack .wave.total canvas { height: 46px; }
    .stack .wave span { position: absolute; left: 4px; top: 1px; max-width: 80%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; color: #ddd; background: #000a; padding: 0 3px; border-radius: 3px; pointer-events: none; }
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

    const put = (layers, data) => { const play = sample.pads[i]?.play; return (sample.pads[i] = { data, sr, name: layers.length > 1 ? `${layers[0].name} +${layers.length - 1}` : layers[0].name, layers, ...(play ? { play } : {}) }); };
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
        const amount = make('input', { type: 'number', step: 1, value: env.amount, title: 'Drag, or Shift+double-click to type any number' });
        amount.knobDefault = info.amount;
        const turn = () => { env.amount = Math.max(-1200, Math.min(1200, Number(amount.value) || 0)); };
        amount.oninput = () => { if (amount.value !== '') { turn(); live(); } };
        amount.onchange = () => { turn(); amount.value = env.amount; remake(); hear(true); };
        box.append(make('div', { className: 'row' }, ...tabs, ...(info.amount ? [make('label', {}, 'Top of the curve, semitones ', amount)] : []),
          make('button', { textContent: 'Remove envelope', onclick: () => { layer.envs.splice(layer.envs.indexOf(env), 1); keep(layers); } })),
        PitchUI.editor({
          target: PitchUI.LEVEL, title: info.name.toUpperCase(), compact: true, bpm: () => bpmNow(), key: `pad:${track.id}:${i}:${n}:${env.target}`, longest: 60000,
          get: () => env.points.map(([ms, v, c, l]) => (l ? [ms, v, c || 0, l] : [ms, v, c || 0])),
          set: (next) => { env.points = next; live(); },
          done: () => { keep(layers); hear(true); },
          reset: () => { env.points = PadMix.newEnvelope(env.target, (layer.data.length * 1000) / layer.sr).points; keep(layers); hear(true); },
        }),
        make('small', { textContent: env.loop ? 'Repeating: the whole curve is one cycle.' : 'The curve runs from the start of the layer.' }));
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

  return { device };
})();
