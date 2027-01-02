// Panels: drag a bottom edge to resize, drag a title to move it up or down. Remembered in the browser.
'use strict';

const LAYOUT_KEY = 'panel-layout';
const EDGE = 6; // pixels either side of a border that grab it
let layout = { heights: {}, order: [], dock: 0, notes: 0 };
try { layout = { ...layout, ...JSON.parse(localStorage.getItem(LAYOUT_KEY)) }; } catch (e) { /* start afresh */ }
const keepLayout = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (e) { /* not remembered */ } };

// ---------------------------------------------------------------------- heights

// Track lanes share one height; the note grid keeps one for named rows and one for keys.
function sizeKey(canvas) {
  if (canvas.id === 'rollCanvas') return `roll-${rollTrack() && named(rollTrack()) ? 'named' : 'keys'}`;
  return canvas.id || 'track';
}

// The sizes are a style sheet, so lanes made later get them too.
const sizes = document.head.appendChild(document.createElement('style'));
function applySizes() {
  document.documentElement.style.setProperty('--track-h', `${layout.heights.track || 120}px`); // automation lanes go by it
  const selector = (key) => (key === 'track' ? '#lanes canvas[data-index], #lanes canvas.masterBase' : key.startsWith('roll-') ? `#rollCanvas.${key}` : `#${key}`);
  sizes.textContent = Object.entries(layout.heights).filter(([key]) => !key.startsWith('roll-')).map(([key, h]) => `${selector(key)} { height: ${h}px !important; }`).join('\n')
    + (layout.dock ? `\n#dock { height: ${layout.dock}px; }` : '')
    + (layout.notes ? `\n#notesView { height: ${layout.notes}px; }` : '');
}

// The graph whose bottom border is under the pointer.
function edgeAt(event) {
  // (Not the lanes hidden behind the Master or the ruler.)
  if (event.target.closest('#outputLane, .rulerLane')) return undefined;
  return [...document.querySelectorAll('#main canvas')].find((c) => {
    if (c.id === 'ruler' || c.id === 'output' || c.id === 'gapLines' || c.dataset.auto || c.closest('.lane.folded')) return false;
    const box = (c.closest('.lane') || c).getBoundingClientRect();
    // A track's lane ends above its modulation curves.
    const below = c.closest('.lane') && c.closest('.lane').querySelector(':scope > .autoPanel');
    const bottom = box.bottom - (below ? below.offsetHeight : 0);
    return box.height && event.clientX >= box.left && event.clientX <= box.right && Math.abs(event.clientY - bottom) <= EDGE;
  });
}

// Follow the pointer until it is let go.
function dragging(move, done) {
  const up = () => {
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', up, true);
    removeEventListener('pointercancel', up, true);
    document.body.style.cursor = '';
    done();
  };
  addEventListener('pointermove', move, true);
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', up, true);
}

function redraw() {
  draw();
  drawEq();
}

// The Master stretches upwards, from its top edge, as it sits on the dock; so does the spectrogram.
function topAt(event) {
  return ['output', 'gram'].find((id) => {
    if (id === 'gram' && event.target.closest('#outputLane')) return false;
    const box = $(id).parentElement.getBoundingClientRect();
    return box.height && event.clientX >= box.left && event.clientX <= box.right && Math.abs(event.clientY - box.top) <= EDGE;
  });
}

$('main').addEventListener('pointermove', (event) => {
  if (!event.buttons) $('main').classList.toggle('onEdge', !!(topAt(event) || edgeAt(event)));
}, true);

// Caught before the graph itself sees it, so resizing never also draws on it.
$('main').addEventListener('pointerdown', (down) => {
  const top = down.button === 0 && topAt(down);
  if (top) {
    down.preventDefault();
    down.stopPropagation();
    const from = $(top).getBoundingClientRect().height;
    document.body.style.cursor = 'row-resize';
    dragging((e) => {
      e.stopPropagation();
      const was = $(top).getBoundingClientRect().height;
      layout.heights[top] = Math.round(Math.max(50, Math.min(2000, from - (e.clientY - down.clientY))));
      applySizes();
      // Scroll by as much as it grew, so the foot stays put and the top follows the pointer.
      if (top === 'gram') $('main').scrollTop += $(top).getBoundingClientRect().height - was;
      redraw();
    }, keepLayout);
    return;
  }
  const canvas = down.button === 0 && edgeAt(down);
  if (!canvas) return;
  down.preventDefault();
  down.stopPropagation();
  const key = sizeKey(canvas), from = canvas.getBoundingClientRect().height;
  document.body.style.cursor = 'row-resize';
  dragging((e) => {
    e.stopPropagation();
    layout.heights[key] = Math.round(Math.max(50, Math.min(2000, from + e.clientY - down.clientY)));
    applySizes();
    redraw();
  }, keepLayout);
}, true);

// The dock along the bottom grows upwards, from the bar above it.
$('dockTabs').addEventListener('pointerdown', (down) => {
  if (down.button !== 0 || down.target.closest('button')) return;
  down.preventDefault();
  // (The Notes view and the devices each keep their own height.)
  const which = $('notesView').hidden ? 'dock' : 'notes';
  const from = $(which === 'dock' ? 'dock' : 'notesView').getBoundingClientRect().height;
  document.body.style.cursor = 'row-resize';
  dragging((e) => {
    layout[which] = Math.round(Math.max(which === 'dock' ? 90 : 160, Math.min(window.innerHeight - 200, from - (e.clientY - down.clientY))));
    applySizes();
    redraw();
  }, keepLayout);
});

// ------------------------------------------------------------------------ order

// The panels that can change places, under the ruler and above the Master.
const PANELS = ['lanes', 'curvesPanel', 'spectrumLane', 'gramLane'];

// The spare room goes under the tracks, so the analysers stay down by the Master.
const gap = document.createElement('div');
gap.id = 'editorGap';
gap.append(Object.assign(document.createElement('canvas'), { id: 'gapLines' }));
function placeGap() {
  [...$('editor').children].filter((el) => el.id === 'lanes' || el.id === 'curvesPanel').pop().after(gap);
}

function applyOrder() {
  const order = [...layout.order.filter((id) => PANELS.includes(id)), ...PANELS.filter((id) => !layout.order.includes(id))];
  for (const id of order) $('editor').insertBefore($(id), $('scroll'));
  placeGap();
}

$('editor').addEventListener('pointerdown', (down) => {
  const title = down.target.closest('.head .name');
  if (down.button !== 0 || !title || edgeAt(down)) return;
  const panel = PANELS.map($).find((p) => p.contains(title));
  if (!panel) return;
  down.preventDefault();
  let moved = false;
  dragging((e) => {
    moved = moved || Math.abs(e.clientY - down.clientY) > 8;
    if (!moved) return;
    document.body.style.cursor = 'grabbing';
    const others = [...$('editor').children].filter((el) => el !== panel && PANELS.includes(el.id) && el.offsetHeight);
    // In front of the first panel whose middle is below the pointer.
    const next = others.find((el) => {
      const box = el.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2;
    });
    $('editor').insertBefore(panel, next || $('scroll'));
  }, () => {
    panel.classList.remove('moving');
    if (!moved) return;
    placeGap();
    layout.order = [...$('editor').children].map((el) => el.id).filter((id) => PANELS.includes(id));
    keepLayout();
    redraw();
  });
  panel.classList.add('moving');
}, true);

applySizes();
applyOrder();

// The Master folds to one line too, by a double-click on its header.
(() => {
  const lane = $('outputLane');
  const set = (folded) => {
    lane.classList.toggle('folded', folded);
    try { localStorage.setItem('master-fold', folded ? 'on' : 'off'); } catch (e) { /* not remembered */ }
  };
  try { if (localStorage.getItem('master-fold') === 'on') set(true); } catch (e) { /* open */ }
  lane.querySelector('.head').addEventListener('dblclick', () => { set(!lane.classList.contains('folded')); redraw(); });
})();

// The hit markers on or off, from the header's Menu (menu.js moves the button there).
(() => {
  const button = make('button', { id: 'hitsToggle', title: 'Show or hide the hit markers on the tracks and the ruler' });
  const label = () => { button.textContent = hitMarks ? 'Hide hit markers' : 'Show hit markers'; };
  button.onclick = () => {
    hitMarks = !hitMarks;
    try { localStorage.setItem('hit-marks', hitMarks ? 'on' : 'off'); } catch (e) { /* not remembered */ }
    label();
    draw();
  };
  label();
  $('status').before(button);
})();

// The whole screen for the app, and back (Esc also leaves).
(() => {
  const button = make('button', { id: 'fullScreen', textContent: '⛶' });
  const label = () => {
    button.title = document.fullscreenElement ? 'Exit full screen (or Esc)' : 'Full screen';
    button.setAttribute('aria-label', button.title);
    button.className = document.fullscreenElement ? 'on' : '';
  };
  label();
  // (The app's own window cannot be asked from the page, nor can a browser that does not allow it.)
  button.hidden = !document.fullscreenEnabled || !!(window.chrome && window.chrome.webview);
  button.onclick = () => {
    const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    if (done) done.catch(() => status('This browser would not go full screen.'));
  };
  document.addEventListener('fullscreenchange', label);
  $('status').before(button);
})();
