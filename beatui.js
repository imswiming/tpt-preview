// The drum machine's screen: eight channels, their sound, and a pattern sequencer that writes the
// track's notes. Shares app.js's and tracks.js's state.
'use strict';

const BeatUI = (() => {
  const B = BeatSynth;
  let panel = null, track = null, chosen = 0, morphing = null, timer = null, shownStep = -1;
  let settle = null;

  const kit = () => track.kit;
  // A change to the sounds: heard as it plays, and the track is made again once it comes to rest.
  function sounds(change) {
    track.kit = { ...kit(), channels: kit().channels.map((c) => ({ ...c })), mute: kit().mute.slice() };
    change(track.kit);
    instrumentMoved(track);
    clearTimeout(settle);
    if (!source) settle = setTimeout(() => { if (state.tracks.includes(track)) notesChanged(track); }, 200);
  }
  // A change to the patterns: the track's notes are written again from them.
  function steps(change) {
    const seq = { ...kit().seq, patterns: kit().seq.patterns.map((p) => ({ len: p.len, rows: p.rows.map((r) => ({ ...r })) })), chain: kit().seq.chain.slice() };
    change(seq);
    track.kit = { ...kit(), seq };
    write();
    show();
  }
  function write() {
    track.notes = B.notes(kit().seq);
    notesChanged(track);
    if (state.selected === track) showRoll();
  }

  function hear(ch) {
    if (!source) playNote(track, B.BASE + ch, 0.5, 1.5);
  }

  const slider = (label, value, min, max, set, { log = false, show: text = (v) => v.toFixed(0), done } = {}) => {
    const at = log ? Math.log(value / min) / Math.log(max / min) : value;
    const input = make('input', log ? { type: 'range', min: 0, max: 1, step: 0.001, value: at } : { type: 'range', min, max, step: (max - min) / 200, value: at });
    const out = make('output', { textContent: text(value) });
    input.oninput = () => { const v = log ? min * (max / min) ** Number(input.value) : Number(input.value); out.textContent = text(v); set(v); };
    input.onchange = () => { if (done) done(); };
    return make('label', {}, label, input, out);
  };
  const choice = (label, names, value, set) => {
    const pick = make('div', { className: 'seg' }, ...names.map((name, n) => make('button', { textContent: name, className: n === value ? 'on' : '', onclick: () => { set(n); } })));
    return make('div', { className: 'choice' }, make('span', { textContent: label }), pick);
  };

  function knobs() {
    const c = kit().channels[chosen];
    const set = (key) => (v) => sounds((k) => { k.channels[chosen][key] = v; });
    const after = () => { hear(chosen); wave(); };
    const pick = (key) => (n) => { set(key)(n); after(); show(); };
    const s = (label, key, min, max, opts = {}) => slider(label, c[key], min, max, set(key), { ...opts, done: after });
    const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(0)} Hz`), ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(0)} ms`);
    const pct = (v) => `${Math.round(v * 100)}%`, db = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`, st = (v) => `${v.toFixed(0)} st`;
    const group = (title, ...parts) => make('section', {}, make('h4', { textContent: title }), ...parts);
    return [
      group('Oscillator', choice('Wave', B.WAVES, c.wave, pick('wave')), s('Frequency', 'freq', 20, 20000, { log: true, show: hz }), choice('Pitch moves', B.MODS, c.mod, pick('mod')),
        s('By', 'modAmt', -96, 96, { show: st }), s(c.mod === 0 ? 'Over (ms)' : 'Rate (Hz)', 'modRate', 1, 2000, { log: true }), s('Attack', 'oA', 0, 1500, { show: ms }), s('Decay', 'oD', 10, 3000, { log: true, show: ms })),
      group('Noise', choice('Filter', B.FILTERS, c.filt, pick('filt')), s('Filter freq', 'nFreq', 40, 18000, { log: true, show: hz }), s('Filter Q', 'nQ', 0.3, 30, { log: true, show: (v) => v.toFixed(1) }),
        choice('Envelope', B.ENVS, c.nEnv, pick('nEnv')), s(c.nEnv === 2 ? 'Burst gap' : 'Attack', 'nA', 0, 1500, { show: ms }), s('Decay', 'nD', 5, 3000, { log: true, show: ms }), choice('Stereo', ['Off', 'On'], c.stereo, pick('stereo'))),
      group('Mix and shape', s('Oscillator ↔ noise', 'mix', 0, 1, { show: pct }), s('Distortion', 'dist', 0, 1, { show: pct }), s('EQ freq', 'eqF', 30, 16000, { log: true, show: hz }),
        s('EQ gain', 'eqG', -24, 24, { show: db }), s('Level', 'level', -36, 12, { show: db }), s('Pan', 'pan', -1, 1, { show: (v) => (v ? `${v < 0 ? 'L' : 'R'} ${Math.round(Math.abs(v) * 100)}` : 'C') }),
        choice('Choke group', ['Off', 'On'], c.choke, pick('choke'))),
      group('Velocity', s('Oscillator', 'vOsc', 0, 1, { show: pct }), s('Noise', 'vNoise', 0, 1, { show: pct }), s('Pitch mod', 'vMod', 0, 1, { show: pct })),
    ];
  }

  // The chosen channel's hit, drawn.
  function wave() {
    const canvas = panel.querySelector('.beatWave');
    if (!canvas) return;
    const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, data = B.cached(kit().channels[chosen], 1, state.sr || 48000, chosen + 1).l;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#ffb454';
    for (let px = 0; px < w; px++) {
      let low = 0, high = 0;
      for (let i = Math.floor((px / w) * data.length), end = Math.floor(((px + 1) / w) * data.length); i < end; i++) { if (data[i] < low) low = data[i]; else if (data[i] > high) high = data[i]; }
      g.fillRect(px, (h / 2) * (1 - high), 1, Math.max(1, (h / 2) * (high - low)));
    }
    g.fillStyle = '#8fa8ac';
    g.font = '11px system-ui';
    g.fillText(`${(data.length / (state.sr || 48000)).toFixed(2)} s`, w - 42, h - 4);
  }

  const picker = (title, label, names, take) => {
    const select = make('select', { title }, new Option(label, ''), ...names.map((n) => (typeof n === 'string' ? new Option(n, n) : n)));
    select.onchange = () => { if (select.value) take(select.value); };
    return select;
  };

  function header() {
    const groups = Object.entries(B.SOUNDS).map(([category, list]) => {
      const set = make('optgroup', { label: category });
      set.append(...list.map((s) => new Option(s.name, s.name)));
      return set;
    });
    const newKit = (channels) => { morphing = null; sounds((k) => { k.channels = channels; }); notesChanged(track); show(); };
    const morph = make('input', { type: 'range', min: 0, max: 1, step: 0.01, value: morphing ? morphing.at : 0, disabled: !morphing });
    morph.oninput = () => { morphing.at = Number(morph.value); sounds((k) => { k.channels = B.morph(morphing.from, morphing.to, morphing.at); }); };
    morph.onchange = () => { show(); hear(chosen); };
    return [
      make('strong', { textContent: 'EIGHT DRUM' }),
      picker('Load a whole kit', 'Kits…', Object.keys(B.KITS), (name) => newKit(B.KITS[name]())),
      picker(`Put one sound on channel ${chosen + 1}`, 'Sounds…', groups, (name) => { sounds((k) => { k.channels[chosen] = B.sound(name); }); hear(chosen); show(); }),
      make('button', { textContent: 'Vary sound', title: 'A new sound near this one', onclick: () => { sounds((k) => { k.channels[chosen] = B.vary(k.channels[chosen], 0.25); }); hear(chosen); show(); } }),
      make('button', { textContent: 'Randomise kit', onclick: () => newKit(kit().channels.map((c) => B.vary(c, 0.45))) }),
      picker('Choose a second kit, then slide towards it', 'Morph to…', Object.keys(B.KITS), (name) => { morphing = { from: kit().channels.map((c) => ({ ...c })), to: B.KITS[name](), at: 0, name }; show(); }),
      make('label', { title: morphing ? `This kit ↔ ${morphing.name}` : 'Pick a kit under “Morph to” first' }, 'Morph', morph),
      slider('Master', kit().master, -36, 12, (v) => sounds((k) => { k.master = v; }), { show: (v) => `${v.toFixed(1)} dB` }),
      make('button', { textContent: source ? 'Stop' : 'Play', onclick: () => { if (source) stop(); else { state.cursor = 0; play(0); } show(); } }),
      make('button', { textContent: 'Close', onclick: close }),
    ];
  }

  function strip() {
    return kit().channels.map((c, ch) => make('div', { className: `beatCh${ch === chosen ? ' on' : ''}` },
      make('button', { className: 'name', onclick: () => { chosen = ch; hear(ch); show(); } }, make('b', { textContent: ch + 1 }), c.name),
      make('button', { textContent: 'M', title: 'Mute this channel', className: kit().mute[ch] ? 'muted' : '', onclick: () => { sounds((k) => { k.mute[ch] = !k.mute[ch]; }); notesChanged(track); show(); } })));
  }

  function sequencer() {
    const seq = kit().seq, p = seq.patterns[seq.at];
    const letters = seq.patterns.map((q, i) => make('button', { textContent: 'abcdefghijkl'[i], className: `${i === seq.at ? 'on' : ''}${q.rows.some((r) => r.t) ? ' used' : ''}`, onclick: () => steps((s) => { s.at = i; }) }));
    const row = (ch, key, label) => make('div', { className: `beatRow ${key}` }, make('span', { textContent: label }), ...Array.from({ length: 16 }, (_, i) => make('button', {
      className: `${(p.rows[ch][key] >> i) & 1 ? 'on' : ''}${i >= p.len ? ' past' : ''}${i % 4 === 0 ? ' beat' : ''}`,
      onclick: () => steps((s) => {
        const r = s.patterns[s.at].rows[ch];
        r[key] ^= 1 << i;
        if (key !== 't' && (r[key] >> i) & 1) r.t |= 1 << i; // an accent or a fill needs its hit
        if (key === 't' && !((r.t >> i) & 1)) { r.a &= ~(1 << i); r.f &= ~(1 << i); }
      }),
    })));
    const num = (label, value, min, max, set, title) => {
      const input = make('input', { type: 'number', min, max, value, style: 'width:56px' });
      input.onchange = () => { const v = Math.max(min, Math.min(max, Math.round(Number(input.value)) || min)); steps((s) => set(s, v)); };
      return make('label', { title }, label, input);
    };
    const chain = make('input', { value: seq.chain.map((i) => 'abcdefghijkl'[i]).join(''), style: 'width:120px' });
    chain.onchange = () => { const list = [...chain.value.toLowerCase()].map((c) => 'abcdefghijkl'.indexOf(c)).filter((i) => i >= 0); steps((s) => { s.chain = list.length ? list.slice(0, 32) : [s.at]; }); };
    const rate = make('select', {}, ...B.RATES.map(([name], i) => new Option(name, i)));
    rate.value = seq.rate;
    rate.onchange = () => steps((s) => { s.rate = Number(rate.value); });
    return [
      make('div', { className: 'beatBar' }, make('div', { className: 'seg letters' }, ...letters),
        picker('Put a ready-made groove in this pattern', 'Grooves…', Object.keys(B.PATTERNS), (name) => steps((s) => { s.patterns[s.at] = B.PATTERNS[name](); })),
        make('button', { textContent: 'Alter', title: 'Change a few steps of this pattern', onclick: () => steps((s) => { s.patterns[s.at] = B.alter(s.patterns[s.at]); }) }),
        make('button', { textContent: 'Clear', onclick: () => steps((s) => { s.patterns[s.at] = B.blank(); }) }),
        make('label', { title: 'The patterns played, one after another, by their letters (aabc)' }, 'Chain ', chain),
        num('Times ', seq.loops, 1, 64, (s, v) => { s.loops = v; }, 'How many times round the chain is written to the track'),
        num('Steps ', p.len, 1, 16, (s, v) => { s.patterns[s.at].len = v; }, 'This pattern’s length'),
        make('label', {}, 'Step ', rate),
        slider('Swing', seq.swing, 0, 1, () => {}, { show: (v) => `${Math.round(v * 100)}%` }),
        num('Fill ×', seq.fill, 2, 8, (s, v) => { s.fill = v; }, 'How many quick hits a fill step makes')),
      make('div', { className: 'beatGrid' },
        ...kit().channels.map((c, ch) => make('div', { className: `beatLine${ch === chosen ? ' on' : ''}` }, row(ch, 't', `${ch + 1} ${c.name}`), ...(ch === chosen ? [row(ch, 'a', 'accent'), row(ch, 'f', 'fill')] : [])))),
    ];
  }

  function show() {
    if (!panel || panel.hidden) return;
    const head = make('div', { className: 'beatHead' }, ...header());
    const bars = sequencer();
    // (The swing slider only takes effect once let go, or the screen would be remade under the pointer.)
    const swing = [...bars[0].querySelectorAll('label')].find((l) => l.textContent.startsWith('Swing'))?.querySelector('input');
    if (swing) swing.onchange = () => steps((s) => { s.swing = Number(swing.value); });
    const top = panel.scrollTop;
    panel.replaceChildren(head, make('div', { className: 'beatChannels' }, ...strip()), make('canvas', { className: 'beatWave', width: 1000, height: 70 }),
      make('div', { className: 'beatKnobs' }, ...knobs()), ...bars);
    panel.scrollTop = top;
    shownStep = -1;
    wave();
  }

  // Lights the step being played.
  function follow() {
    if (!panel || panel.hidden) return;
    const seq = kit().seq, rate = B.RATES[seq.rate][1];
    let step = -1;
    if (source) {
      const { bpm, offset } = grid();
      let beats = (position() / state.sr - offset) * (bpm / 60);
      for (let n = 0; n < seq.loops * seq.chain.length && beats >= 0; n++) {
        const which = seq.chain[n % seq.chain.length], long = seq.patterns[which].len * rate;
        if (beats < long) { if (which === seq.at) step = Math.floor(beats / rate); break; }
        beats -= long;
      }
    }
    if (step === shownStep) return;
    shownStep = step;
    for (const row of panel.querySelectorAll('.beatRow')) [...row.querySelectorAll('button')].forEach((b, i) => b.classList.toggle('now', i === step));
  }

  function close() { panel.hidden = true; clearInterval(timer); showChain(); showRoll(); }

  function open(t) {
    if (!panel) {
      panel = make('div', { id: 'beatPanel', hidden: true });
      document.body.append(panel);
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) close(); });
    }
    track = t;
    soundOf(track);
    morphing = null;
    panel.hidden = false;
    clearInterval(timer);
    timer = setInterval(follow, 40);
    show();
  }

  function device(t, pick) {
    soundOf(t);
    return make('section', { className: 'device' }, make('div', { className: 'title', textContent: 'Eight drum' }),
      make('div', { className: 'body' }, make('label', {}, 'Sound ', pick), make('button', { textContent: 'Open the drum machine', onclick: () => open(t) }),
        make('small', { textContent: 'Eight synthesised drums and a pattern sequencer, which writes this track’s notes.' })));
  }

  $('addBeat').onclick = () => {
    addMidiTrack();
    const t = state.selected;
    t.name = t.name.replace('MIDI', 'Drums');
    t.instrument = 'Eight drum';
    t.kit = B.fresh();
    t.notes = B.notes(t.kit.seq);
    notesChanged(t);
    lanes();
    showChain();
    showRoll();
    open(t);
  };

  return { device, open };
})();
