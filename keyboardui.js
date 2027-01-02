// On-screen piano keys or drum pads, for playing with the mouse or a finger. They play the same
// tracks as the computer keyboard (those with MIDI on), or the selected one if none are.
'use strict';

(() => {
  const KEEP = 'onscreen-keys';
  let shown = { open: false, mode: '' }; // mode: 'piano', 'pads', or '' to suit the track
  try { shown = { ...shown, ...JSON.parse(localStorage.getItem(KEEP)) }; } catch (e) { /* start closed */ }
  const keep = () => { try { localStorage.setItem(KEEP, JSON.stringify(shown)); } catch (e) { /* not remembered */ } };

  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = `
    #osk { flex: none; display: flex; flex-direction: column; gap: 4px; padding: 4px 8px 8px; background: var(--panel); border-top: 2px solid #000; user-select: none; -webkit-user-select: none; }
    #osk[hidden] { display: none; }
    #osk .oskTools { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; }
    #osk .oskTools button { font-size: 12px; padding: 1px 10px; }
    #osk .oskTools small { color: var(--dim); }
    #osk .piano { position: relative; height: 110px; touch-action: none; }
    #osk .piano button { position: absolute; top: 0; margin: 0; padding: 0 0 4px; display: flex; align-items: flex-end; justify-content: center; border: 1px solid #000; border-radius: 0 0 4px 4px; font-size: 10px; min-width: 0; }
    #osk .piano .white { height: 100%; background: #e8e8e8; color: #333; }
    #osk .piano .black { height: 62%; background: #17191d; color: #aaa; z-index: 1; }
    #osk .padGrid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px; touch-action: none; }
    #osk .padGrid button { height: 53px; overflow: hidden; font-size: 11px; line-height: 1.2; padding: 2px; }
    #osk .padGrid button:disabled { opacity: .35; }
    #osk button.down, #osk .piano button.down { background: #ff9d2e; color: #000; }
    @media (max-width: 700px) { #osk .padGrid { grid-template-columns: repeat(4, minmax(0, 1fr)); } #osk .padGrid button { height: 42px; } }
  `;

  const open = make('button', { id: 'oskToggle', textContent: 'Keys / pads', title: 'Show an on-screen piano or drum pads' });
  $('addTrack').before(open);
  const panel = make('div', { id: 'osk', hidden: true });
  ($('dockTabs') || $('dock')).before(panel);

  const targets = () => {
    const on = state.tracks.filter((t) => t.midi && t.keys !== false);
    return on.length ? on : state.selected?.midi ? [state.selected] : [];
  };
  const named = (t) => t.instrument === 'Drum kit' || (t.instrument === 'Sampler' && !!t.sample && sliced(t));
  const mode = () => shown.mode || (targets()[0] && named(targets()[0]) ? 'pads' : 'piano');
  const base = () => 12 * (keyOctave + 1); // the C the keys start on

  const held = new Map(); // pointer -> { key, stops }
  function release(id) {
    const was = held.get(id);
    if (!was) return;
    held.delete(id);
    for (const stop of was.stops) stop();
    was.key.classList.remove('down');
  }
  const releaseAll = () => [...held.keys()].forEach(release);
  addEventListener('pointerup', (e) => release(e.pointerId));
  addEventListener('pointercancel', (e) => release(e.pointerId));
  addEventListener('blur', releaseAll);

  // Sounds as it goes down, and sliding across the keys plays each one passed over.
  function playable(button, play) {
    const press = (e) => {
      release(e.pointerId);
      const tracks = targets();
      if (!tracks.length) { status('Add a MIDI track or a sampler to play.'); return; }
      button.classList.add('down');
      held.set(e.pointerId, { key: button, stops: tracks.map(play).filter((stop) => typeof stop === 'function') });
    };
    button.onpointerdown = (e) => {
      if (e.button) return;
      e.preventDefault();
      if (button.hasPointerCapture(e.pointerId)) button.releasePointerCapture(e.pointerId); // so a finger can slide on
      press(e);
    };
    button.onpointerenter = (e) => { if (e.buttons & 1 && held.has(e.pointerId)) press(e); };
    return button;
  }

  // What the pad or key `step` places above the first plays on a track, as on the computer keyboard.
  const playStep = (track, step) => playKey(track, step);
  function playPad(track, i) {
    if (track.instrument === 'Drum kit') return Midi.DRUMS[i] ? sound(track, Midi.DRUMS[i].pitch) : null;
    if (named(track)) {
      const at = i + 16 * (keyOctave - 4), count = padded(track.sample) ? PADS : track.sample.slices.length - 1;
      return at >= 0 && at < count && (!padded(track.sample) || track.sample.pads[at]) ? hitPad(track, at) : null;
    }
    return sound(track, base() + i);
  }

  const noteText = (p) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][p % 12]}${Math.floor(p / 12) - 1}`;

  // How much fits across: white keys of a playing width, and whole banks of sixteen pads.
  const wide = () => (panel.clientWidth || window.innerWidth) - 16;
  const whiteKeys = () => Math.max(15, Math.floor(wide() / 46));
  const banks = () => Math.max(1, Math.min(6, Math.floor(wide() / 600)));

  function padText(track, i) {
    if (!track) return String(i + 1);
    if (track.instrument === 'Drum kit') return Midi.DRUMS[i]?.name || '';
    if (named(track)) {
      const at = i + 16 * (keyOctave - 4), count = padded(track.sample) ? PADS : track.sample.slices.length - 1;
      if (at < 0 || at >= count) return '';
      if (padded(track.sample)) return track.sample.pads[at] ? `${at + 1} ${track.sample.pads[at].name.slice(0, 12)}` : '';
      return `Slice ${at + 1}`;
    }
    return noteText(base() + i);
  }

  function piano() {
    const box = make('div', { className: 'piano' });
    const black = (i) => [1, 3, 6, 8, 10].includes(i % 12);
    // As many keys up from the first C as fit, ending on a white one, and no higher than a note can be.
    const steps = [], want = whiteKeys();
    for (let i = 0, n = 0; n < want && base() + i <= 127; i++) { steps.push(i); if (!black(i)) n++; }
    while (black(steps[steps.length - 1])) steps.pop();
    const width = 100 / steps.filter((i) => !black(i)).length;
    let whites = 0;
    for (const i of steps) {
      const key = make('button', { className: black(i) ? 'black' : 'white', textContent: i % 12 === 0 ? noteText(base() + i) : '', title: noteText(base() + i) });
      if (black(i)) Object.assign(key.style, { left: `${(whites - 0.3) * width}%`, width: `${width * 0.6}%` });
      else Object.assign(key.style, { left: `${whites++ * width}%`, width: `${width}%` });
      box.append(playable(key, (track) => playStep(track, i)));
    }
    return box;
  }

  function padGrid() {
    const box = make('div', { className: 'padGrid' });
    const first = targets()[0];
    const across = banks();
    if (across > 1) box.style.gridTemplateColumns = `repeat(${8 * across}, minmax(0, 1fr))`;
    for (let i = 0; i < 16 * across; i++) {
      const text = padText(first, i);
      const pad = make('button', { textContent: text || '–', disabled: !!first && !text });
      // Each bank keeps its two rows of eight; further banks go on to the right.
      if (across > 1) Object.assign(pad.style, { gridColumn: Math.floor(i / 16) * 8 + (i % 8) + 1, gridRow: Math.floor((i % 16) / 8) + 1 });
      box.append(playable(pad, (track) => playPad(track, i)));
    }
    return box;
  }

  let drawn = '';
  function render() {
    panel.hidden = !shown.open;
    open.classList.toggle('on', shown.open);
    if (!shown.open) { releaseAll(); drawn = ''; return; }
    const tracks = targets(), now = mode();
    const names = tracks.map((t) => t.name).join(', ');
    const signature = JSON.stringify([now, keyOctave, names, now === 'pads' ? Array.from({ length: 16 * banks() }, (_, i) => padText(tracks[0], i)) : whiteKeys()]);
    if (signature === drawn || held.size) return;
    drawn = signature;
    const choose = (value, text) => make('button', { textContent: text, className: now === value ? 'on' : '', onclick: () => { shown.mode = value; keep(); render(); } });
    const octave = (by, text) => make('button', { textContent: text, onclick: () => { keyOctave = Math.max(0, Math.min(8, keyOctave + by)); render(); } });
    panel.replaceChildren(
      make('div', { className: 'oskTools' }, choose('piano', 'Piano'), choose('pads', 'Drum pads'),
        octave(-1, 'Octave −'), make('b', { textContent: `C${keyOctave}` }), octave(1, 'Octave +'),
        make('small', { textContent: names ? `Playing: ${names}` : 'No MIDI track to play yet' }),
        make('button', { textContent: 'Close', onclick: () => { shown.open = false; keep(); render(); } })),
      now === 'pads' ? padGrid() : piano());
  }

  addEventListener('resize', () => { if (shown.open) setTimeout(render); });
  open.onclick = () => { shown.open = !shown.open; keep(); render(); };
  // Tracks, their MIDI buttons, the pads' sounds and the octave can all change under it.
  for (const type of ['click', 'keyup', 'change', 'drop']) document.addEventListener(type, () => setTimeout(render));
  setInterval(() => { if (shown.open) render(); }, 500);
  render();
})();
