// The transport in the middle of the top bar (to the start, on a bar, play, stop, record, loop), a
// small picture of the mix with its level.
'use strict';

if (typeof document !== 'undefined') (() => {
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const icon = (paths) => `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">${paths}</svg>`;
  const fill = (d) => `<path fill="currentColor" d="${d}"/>`;
  const button = (id, title, shape, run) => { const b = el('button', { id, title, innerHTML: icon(shape), onclick: run }); b.setAttribute('aria-label', title); return b; };
  const moveTo = (sample) => {
    state.cursor = Math.max(0, Math.round(sample));
    if (source) play(state.cursor); else draw();
  };
  const buttons = el('div', { id: 'transportKeys' },
    button('toStart', 'Back to the start', fill('M3 3h2v10H3zM13 3v10L6 8z'), () => {
      moveTo(state.loop && $('loop').checked ? state.loop[0] : 0);
    }),
    button('onBar', 'On one bar', fill('M2 3l6 5-6 5zM8 3l6 5-6 5z'), () => { if (state.tracks.length) moveTo(Math.min(length() - 1, position() + BAR * beatSamples())); }),
    button('transportPlay', 'Play (Space)', fill('M4 2.5L13 8l-9 5.5z'), () => { if (!source) play(); }),
    button('transportStop', 'Stop (Space)', fill('M4 4h8v8H4z'), () => stop()),
    button('transportRec', 'Record notes and knob moves while playing', '<circle cx="8" cy="8" r="5" fill="currentColor"/>', () => $('recAuto').click()),
    button('transportLoop', 'Loop', '<path fill="none" stroke="currentColor" stroke-width="1.6" d="M4 11H3V5h9M9.5 2.5L12 5 9.5 7.5M12 7v4H4M6.5 8.5L4 11l2.5 2.5"/>', () => $('loop').click()));
  const picture = el('canvas', { id: 'transportScope', title: 'The mix, and how loud it is now' });
  const bar = el('div', { id: 'transport' }, el('div', { className: 'side' }), el('div', { className: 'middle' }, buttons, picture), el('div', { className: 'side end' }));
  const header = document.querySelector('header');
  header.before(bar);
  const title = header.querySelector('h1');
  if (title) bar.firstChild.append(title);

  let overview = null; // { of, width, peaks } of the mix
  function paint() {
    const ratio = window.devicePixelRatio || 1, w = Math.round(picture.clientWidth * ratio), h = Math.round(picture.clientHeight * ratio);
    if (!w || !h) return;
    if (picture.width !== w || picture.height !== h) { picture.width = w; picture.height = h; }
    const g = picture.getContext('2d'), wide = Math.round(w * 0.62), mix = made.heard;
    g.clearRect(0, 0, w, h);
    if (mix && mix[0].length) {
      if (!overview || overview.of !== mix[0] || overview.width !== wide) {
        const peaks = new Float32Array(wide), each = mix[0].length / wide;
        for (let x = 0; x < wide; x++) {
          const end = Math.min(mix[0].length, Math.ceil((x + 1) * each));
          for (let i = Math.floor(x * each); i < end; i += 7) peaks[x] = Math.max(peaks[x], Math.abs(mix[0][i]));
        }
        overview = { of: mix[0], width: wide, peaks };
      }
      const here = (position() / mix[0].length) * wide;
      for (let x = 0; x < wide; x += 2) {
        const tall = Math.max(1, Math.min(1, overview.peaks[x]) * h * 0.9);
        g.fillStyle = x < here ? '#4cc2ff' : '#3a749e';
        g.fillRect(x, (h - tall) / 2, 1, tall);
      }
    }
    const levels = meterLevels().master, left = wide + 8 * ratio, room = w - left;
    levels.forEach((v, c) => {
      const much = Math.max(0, Math.min(1, 1 - (20 * Math.log10(v + 1e-9)) / METER_FLOOR));
      const y = h * (c ? 0.56 : 0.2), tall = h * 0.24;
      g.fillStyle = '#2a303a';
      g.fillRect(left, y, room, tall);
      g.fillStyle = v >= 0.999 ? '#ff4d4d' : much > 0.85 ? '#ffcd28' : '#3fce6b';
      g.fillRect(left, y, room * much, tall);
    });
  }
  let running = false;
  function tick() {
    paint();
    running = !!source;
    if (running) requestAnimationFrame(tick);
  }
  const lights = () => {
    const playing = !!source;
    $('transportPlay').classList.toggle('lit', playing);
    $('transportRec').classList.toggle('lit', !!state.recording);
    $('transportLoop').classList.toggle('lit', $('loop').checked);
    if (!running) tick();
  };
  const watch = new MutationObserver(lights);
  watch.observe($('play'), { childList: true });
  watch.observe($('recAuto'), { attributes: true, attributeFilter: ['class'] });
  watch.observe($('status'), { childList: true });
  $('loop').addEventListener('change', lights);
  addEventListener('resize', lights);
  addEventListener('themechange', lights);
  addEventListener('pointerup', () => setTimeout(lights, 300));

  // The Menu goes to the right of the top bar, as soon as it has been made.
  addEventListener('DOMContentLoaded', () => setTimeout(() => { // (after menu.js's own)
    const menu = document.getElementById('mainMenu');
    if (menu) bar.lastChild.append(menu);
    const themed = $('themeToggle');
    const say = () => { themed.textContent = Theme.name === 'light' ? 'Dark theme' : 'Light theme'; };
    themed.onclick = () => { Theme.set(Theme.name === 'light' ? 'dark' : 'light'); say(); showChain(); draw(); };
    say();
    lights();
  }));
})();
