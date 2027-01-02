// The top bar on one line: short labels, and what doesn't fit goes into the Menu, least used first.
'use strict';

if (typeof document !== 'undefined') addEventListener('DOMContentLoaded', () => setTimeout(() => { // (after menu.js and transport.js)
  const header = document.querySelector('header'), menu = document.getElementById('mainMenu');
  const panel = document.getElementById('menuPanel');
  if (!header || !menu || !panel) return;
  header.append(menu); // last, at the right
  const full = document.getElementById('fullScreen');
  if (full) menu.before(full); // (full screen stays out, beside the Menu)

  const q = (s) => header.querySelector(s);
  // The short name shows in the bar; in the Menu the whole one comes back.
  const short = [['#modeSingle', 'Single', 'Single track'], ['#modeMulti', 'Multi', 'Multi-track'],
    ['[data-hear="original"]', 'Orig', 'Original'], ['[data-hear="processed"]', 'Proc', 'Processed'], ['[data-hear="difference"]', 'Diff', 'Difference'],
    ['#metro', 'Metro', 'Metronome'], ['#zoomIn', '+', 'Zoom in'], ['#zoomOut', '−', 'Zoom out'], ['#zoomAll', 'All', 'Show all'],
    ['#addTrack', '+ Audio', 'Add audio track'], ['#addMidi', '+ MIDI', 'Add MIDI track'], ['#oskToggle', 'Keys', 'Keys / pads']]
    .map(([s, brief, whole]) => {
      const b = q(s);
      if (!b) return null;
      b.title = b.title ? `${whole}. ${b.title}` : whole;
      b.textContent = brief;
      return { b, brief, whole };
    }).filter(Boolean);

  const more = document.createElement('div');
  more.className = 'menuColumn';
  more.id = 'menuMore';
  more.innerHTML = '<h4>Toolbar</h4>';
  panel.append(more);
  const cores = q('#cores');
  if (cores) more.append(cores);

  // What leaves the bar when there is no room, in this order. Each keeps its place marked.
  const order = [['#replayUse'], ['#replayLimit'], ['label:has(#replay)'], ['#demoList'], ['#warp'], ['#detectBpm'], ['#splitHits'],
    ['label:has(#files)'], ['#transportScope', true], ['#cpu'], ['label:has(#specOn)'], ['label:has(#gramOn)'], ['#zoomAll'], ['#zoomOut'], ['#zoomIn'],
    ['[data-hear="difference"]'], ['[data-hear="original"]'], ['[data-hear="processed"]'], ['#metro'], ['#oskToggle'],
    ['#addTrack'], ['#addMidi'], ['#modeSingle'], ['#modeMulti']]
    .map(([s, hide]) => {
      const el = q(s);
      if (!el) return null;
      const mark = document.createComment(s);
      el.before(mark);
      return { el, mark, hide };
    }).filter(Boolean);

  const status = q('#status');
  const tell = () => { status.title = status.textContent; };
  new MutationObserver(tell).observe(status, { childList: true, characterData: true, subtree: true });
  tell();

  const over = () => menu.getBoundingClientRect().right > header.getBoundingClientRect().right - 4;
  function fit() {
    for (const item of order) {
      item.el.classList.remove('dropped');
      if (!item.hide && item.el.parentNode === more) item.mark.after(item.el);
    }
    for (const s of short) s.b.textContent = s.brief;
    for (const item of order) {
      if (!over()) break;
      if (item.hide) { item.el.classList.add('dropped'); continue; } // a picture: nothing to press
      more.append(item.el);
      const s = short.find((x) => x.b === item.el);
      if (s) s.b.textContent = s.whole;
    }
    more.hidden = more.children.length < 2;
  }
  let due = 0, last = '';
  // Only when something has changed size: moving things about would take the focus from them.
  const size = () => `${header.clientWidth}:${[...header.querySelectorAll(':scope > *:not(#status), :scope > span > *')].map((e) => e.offsetWidth).join()}`;
  const later = () => { cancelAnimationFrame(due); due = requestAnimationFrame(() => { if (size() === last) return; fit(); last = size(); }); };
  const watch = new ResizeObserver(later);
  for (const e of [header, ...header.children, ...order.map((i) => i.el)]) if (e !== status) watch.observe(e);
  addEventListener('resize', later);
  fit();
  last = size();
}));
