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
  const selector = (key) => (key === 'track' ? '#lanes canvas[data-index]' : key.startsWith('roll-') ? `#rollCanvas.${key}` : `#${key}`);
  sizes.textContent = Object.entries(layout.heights).filter(([key]) => !key.startsWith('roll-')).map(([key, h]) => `${selector(key)} { height: ${h}px !important; }`).join('\n')
    + (layout.dock ? `\n#dock { height: ${layout.dock}px; }` : '')
    + (layout.notes ? `\n#notesView { height: ${layout.notes}px; }` : '');
}

// The wheel over a track's header (or the Master's) makes every track taller or shorter, down to one
// line; with Ctrl, only that track. By as much as the wheel turned, eased over a few frames. Over
// the lanes themselves it scrolls, as ever.
const SHORTEST = 40, PER_PIXEL = 0.0012;
const sizing = new Map(); // what is on its way to a new height: 'track', 'output' or a track -> px
let sizingFrame = 0;
const heightNow = (key) => (typeof key === 'string' ? layout.heights[key] : key.height);
function setHeight(key, px) {
  if (typeof key === 'string') layout.heights[key] = px;
  else key.height = px;
}
// While the wheel turns, the lanes are only stretched (CSS): nothing is drawn again until it has
// been still a moment, and then a picture to a task, so the mouse and keys are answered in between.
// (`window.sizingTracks` holds back the other drawing that follows a change of size.)
let sizeTimer = 0, sizeRun = 0;
function stretchLanes() {
  for (const canvas of document.querySelectorAll('#lanes canvas[data-index]')) {
    const track = state.tracks[Number(canvas.dataset.index)];
    const h = track && !track.fold && (track.height || layout.heights.track);
    if (!h) continue;
    canvas.style.setProperty('height', `${h}px`, 'important');
    canvas.closest('.lane').style.setProperty('--track-h', `${h}px`);
  }
  if (layout.heights.output && !state.masterTrack.fold) $('output').style.setProperty('height', `${layout.heights.output}px`, 'important');
}
function easeSizes() {
  sizingFrame = 0;
  for (const [key, to] of [...sizing]) {
    const from = heightNow(key), next = Math.abs(to - from) <= 1.5 ? to : from + (to - from) * 0.35;
    setHeight(key, Math.round(next));
    if (next === to) sizing.delete(key);
  }
  stretchLanes();
  if (sizing.size) sizingFrame = requestAnimationFrame(easeSizes);
  else { clearTimeout(sizeTimer); sizeTimer = setTimeout(settleSizes, 150); }
}
// The sizes made the usual way (the style sheet), and everything drawn again at them.
async function settleSizes() {
  window.sizingTracks = false;
  const mine = ++sizeRun;
  applySizes();
  $('output').style.removeProperty('height');
  for (const canvas of document.querySelectorAll('#lanes canvas[data-index]')) {
    if (state.tracks[Number(canvas.dataset.index)]?.height) continue;
    canvas.style.removeProperty('height');
    canvas.closest('.lane').style.removeProperty('--track-h');
  }
  keepLayout();
  fitted = roomNow();
  fitSpectrum(true);
  if (!state.tracks.length) return;
  const lanesSeen = [...document.querySelectorAll('#lanes canvas[data-index]')];
  const curves = typeof autoCanvases === 'undefined' ? [] : [...autoCanvases].filter(([canvas]) => canvas.isConnected);
  const pictures = [paintRuler, drawOutput, drawGap, ...lanesSeen.map((canvas) => () => canvas.isConnected && paintLanes(canvas)),
    ...curves.map(([canvas, d]) => () => canvas.isConnected && d.editor.repaint()), drawCurves, drawSpectrogram, drawEq, drawSpectrum, drawRoll];
  for (const picture of pictures) {
    await new Promise((done) => setTimeout(done));
    if (mine !== sizeRun) return; // (the wheel turned again)
    try { picture(); } catch (e) { console.error(e); }
  }
}
document.addEventListener('wheel', (event) => {
  // (Knobs and menus in a header don't take the wheel: scrolling to size the tracks must not stop on one.)
  const head = event.target instanceof Element && event.target.closest('#lanes .head, #outputLane .head, #lanes .autoHead, #outputLane .autoHead');
  if (!head || !event.deltaY) return;
  event.preventDefault();
  event.stopPropagation();
  const lane = head.closest('.lane'), canvas = lane.querySelector('canvas[data-index]');
  const pixels = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
  const by = Math.exp(Math.max(-240, Math.min(240, pixels)) * PER_PIXEL); // (down: taller)
  const grown = (h, least = SHORTEST) => Math.min(2000, Math.max(least, h * by));
  // From where it is on its way to, so that quick turns add up.
  const aim = (key, now, least) => {
    if (heightNow(key) === undefined) setHeight(key, Math.round(now));
    sizing.set(key, grown(sizing.get(key) ?? now, least));
  };
  let folded = false; // folding and unfolding make the lanes again
  // The Master goes the same way as the tracks, down to its one line and back.
  const sizeMaster = () => {
    if (state.masterTrack.fold) {
      if (by <= 1) return;
      layout.heights.output = SHORTEST + 10;
      foldMaster(false);
      folded = true;
      return;
    }
    const now = layout.heights.output || $('output').getBoundingClientRect().height;
    if (!now) return;
    if ((sizing.get('output') ?? now) * by < SHORTEST) {
      sizing.delete('output');
      foldMaster(true);
      folded = true;
    } else aim('output', now);
  };
  if ((event.ctrlKey || event.metaKey) && lane.id === 'outputLane') sizeMaster();
  else if (event.ctrlKey || event.metaKey) {
    const track = canvas && state.tracks[Number(canvas.dataset.index)];
    if (!track) return;
    const now = track.height || canvas.getBoundingClientRect().height;
    if (track.fold) { if (by < 1) return; track.fold = false; track.height = SHORTEST + 10; folded = true; }
    else if ((sizing.get(track) ?? now) * by < SHORTEST) { track.fold = true; sizing.delete(track); folded = true; }
    else aim(track, now);
  } else {
    const open = state.tracks.filter((t) => !t.fold);
    const now = layout.heights.track || 120;
    if (!open.length && state.tracks.length) {
      if (by > 1) {
        for (const t of state.tracks) { t.fold = false; delete t.height; }
        layout.heights.track = SHORTEST + 10;
        sizing.clear();
        folded = true;
      }
    } else if ((sizing.get('track') ?? now) * by < SHORTEST) {
      for (const t of state.tracks) t.fold = true;
      sizing.clear();
      folded = true;
    } else {
      aim('track', now);
      for (const t of open) if (t.height) aim(t, t.height);
    }
    sizeMaster();
  }
  if (folded) { keepLayout(); applySizes(); lanes(); redraw(); }
  if (sizing.size) {
    window.sizingTracks = true;
    sizeRun++; // (a repaint under way is given up)
    clearTimeout(sizeTimer);
    if (!sizingFrame) sizingFrame = requestAnimationFrame(easeSizes);
  }
}, { capture: true, passive: false });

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
  if (event.target.closest('button, input, select, label, .knob')) return undefined;
  return ['output', 'gram'].find((id) => {
    if (id === 'gram' && event.target.closest('#outputLane')) return false;
    const box = $(id).parentElement.getBoundingClientRect();
    return box.height && event.clientX >= box.left && event.clientX <= box.right && Math.abs(event.clientY - box.top) <= 7;
  });
}

$('main').addEventListener('pointermove', (event) => {
  if (event.buttons) return;
  const top = topAt(event);
  $('main').classList.toggle('onEdge', !!(top || edgeAt(event)));
  $('outputLane').classList.toggle('onTop', top === 'output');
}, true);
$('main').addEventListener('pointerleave', () => $('outputLane').classList.remove('onTop'));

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
    if (key === 'spectrum') canvas.style.height = ''; // (fitted to the room until set by hand)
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
// A click in the empty room under the tracks puts the playback bar there, as on a lane.
gap.firstChild.addEventListener('pointerdown', (down) => {
  if (down.button !== 0 || !state.tracks.length) return;
  clipUi.range = null;
  clipUi.picked.clear();
  if (typeof MidiClips !== 'undefined') MidiClips.pick(null);
  state.cursor = Math.min(length(), Math.max(0, snapAt(gap.firstChild, down)));
  if (source) play(state.cursor);
  else draw();
});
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

// The spectrum under the tracks takes the room they leave above the Master. With too little left to
// show anything it starts below the Master instead (a wheel turn brings it up), and the room keeps
// its beat lines rather than showing a sliver of an empty panel.
function fitSpectrum(quiet) {
  const panel = $('spectrumLane'), canvas = $('spectrum');
  let above = 0;
  for (const el of $('editor').children) {
    if (el === panel) break;
    if (el !== gap) above += el.offsetHeight;
  }
  const follows = panel.previousElementSibling === gap && !panel.hidden && !$('editor').hidden;
  const room = follows ? $('main').clientHeight - $('outputLane').offsetHeight - above : 0;
  const short = room > 0 && room < 90;
  gap.style.flexBasis = short ? `${room}px` : '';
  // (A height set by hand is kept.)
  const height = !short && room >= 90 && !layout.heights.spectrum ? `${Math.min(380, room - 1)}px` : '';
  if (canvas.style.height !== height) canvas.style.height = height;
  if (!quiet) draw();
}
let fitted = '';
const roomNow = () => ['main', 'lanes', 'curvesPanel', 'outputLane'].map((id) => $(id).offsetHeight).join() + $('spectrumLane').hidden + $('editor').hidden;
const roomChanged = new ResizeObserver(() => {
  if (window.sizingTracks) return;
  const now = roomNow();
  if (now !== fitted) { fitted = now; fitSpectrum(); }
});
for (const id of ['main', 'lanes', 'curvesPanel', 'outputLane', 'spectrumLane']) roomChanged.observe($(id));

// The Master folds to one line too, by its triangle or a double-click on its header.
const foldMaster = (() => {
  const lane = $('outputLane'), head = lane.querySelector('.head');
  const button = make('button', { className: 'foldBtn' });
  const set = (folded) => {
    lane.classList.toggle('folded', folded);
    state.masterTrack.fold = folded; // (its automation goes by this, as a track's does)
    button.textContent = folded ? '▸' : '▾';
    button.title = folded ? 'Unfold the Master' : 'Fold the Master to one line (also double-click the header)';
    try { localStorage.setItem('master-fold', folded ? 'on' : 'off'); } catch (e) { /* not remembered */ }
  };
  const turn = () => { set(!lane.classList.contains('folded')); lanes(); redraw(); };
  head.querySelector('.name').prepend(button);
  let folded = false;
  try { folded = localStorage.getItem('master-fold') === 'on'; } catch (e) { /* open */ }
  set(folded);
  button.onclick = turn;
  head.addEventListener('dblclick', (event) => { if (!event.target.closest('button, input, select, .knob')) turn(); });
  return set;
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
