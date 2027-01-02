// Dropdowns and menus open on hover. A list stays a <select> (what holds the value and what is seen
// closed); its popup is this styled list in place of the browser's own: it opens when the pointer
// rests on it, one click picks, and it closes when the pointer leaves or on Escape. Typing narrows
// it. A pick sets the value and sends the same events the browser's list would. The toolbar's Menu
// and the "+ Add effect…" buttons open on hover too.
'use strict';

(() => {
  if (typeof document === 'undefined') return;
  const INTENT = 120, GRACE = 250;

  let open = null; // { select, list, body, query, items, at, pinned }
  let wait = 0, waitingFor = null, shut = 0;
  let quiet = null; // where a pick or the wheel closed a list: it stays shut until the pointer leaves
  let pointer = { x: 0, y: 0 };

  const within = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const plain = (s) => s instanceof HTMLSelectElement && !s.multiple && s.size <= 1 && !s.disabled && !s.classList.contains('modeSource');
  const make = (tag, props) => Object.assign(document.createElement(tag), props);

  function close() {
    clearTimeout(shut);
    shut = 0;
    if (!open) return;
    open.list.remove();
    open.select.removeAttribute('aria-expanded');
    open = null;
  }
  const leaving = () => { if (!shut) shut = setTimeout(close, GRACE); };
  const staying = () => { clearTimeout(shut); shut = 0; };

  function pick(option) {
    const { select } = open;
    quiet = select.getBoundingClientRect();
    close();
    if (option.disabled || select.value === option.value) return;
    select.value = option.value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function mark(at) {
    open.at = Math.max(0, Math.min(open.items.length - 1, at));
    open.items.forEach((item, i) => item.classList.toggle('at', i === open.at));
    const item = open.items[open.at];
    if (!item) return;
    const body = open.body;
    if (item.offsetTop < body.scrollTop) body.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > body.scrollTop + body.clientHeight) body.scrollTop = item.offsetTop + item.offsetHeight - body.clientHeight;
  }

  // The rows that match what has been typed, under their headings.
  function fill() {
    const { select, body, query } = open, q = query.toLowerCase();
    const caption = (select.closest('label')?.firstChild?.nodeType === 3 ? select.closest('label').firstChild.textContent : select.title || '').trim();
    let heading = null;
    open.items = [];
    body.replaceChildren();
    for (const option of select.options) {
      const group = option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : '';
      // (The words a list shows while nothing is picked, such as "Add…", are not a choice.)
      if (option.hidden || (option.value === '' && option.text.endsWith('…'))) continue;
      if (q && !option.text.toLowerCase().includes(q) && !group.toLowerCase().includes(q)) continue;
      if (group && group !== heading) body.append(make('small', { textContent: group }));
      heading = group;
      const item = make('button', { type: 'button', tabIndex: -1, textContent: option.text, disabled: option.disabled, onclick: () => pick(option) });
      item.classList.toggle('on', option.selected);
      item.setAttribute('role', 'option');
      // (What the log calls it.)
      item.setAttribute('aria-label', `${caption ? `${caption.slice(0, 20)}: ` : ''}${option.text}`.slice(0, 40));
      body.append(item);
      open.items.push(item);
    }
    if (!open.items.length) body.append(make('small', { textContent: 'Nothing matches' }));
    open.find.textContent = query;
    open.find.hidden = !query;
    const chosen = open.items.findIndex((i) => i.classList.contains('on'));
    mark(q || chosen < 0 ? 0 : chosen);
  }

  // Below the select where there is room, else above; always inside the window.
  function place() {
    // (zoom.js gives all of these in the page's own units.)
    const { select, list, body } = open, r = select.getBoundingClientRect();
    const wide = innerWidth, tall = innerHeight;
    const below = tall - r.bottom - 6, above = r.top - 6;
    const down = below >= Math.min(220, above);
    body.style.maxHeight = `${Math.max(60, Math.min(340, (down ? below : above) - 30))}px`;
    list.style.minWidth = `${r.width}px`;
    const left = Math.max(4, Math.min(r.left, wide - list.offsetWidth - 4));
    const top = Math.max(4, Math.min(down ? r.bottom + 1 : r.top - list.offsetHeight - 1, tall - list.offsetHeight - 4));
    list.style.left = `${left}px`;
    list.style.top = `${top}px`;
  }

  function show(select, pinned) {
    clearTimeout(wait);
    waitingFor = null;
    staying();
    if (open?.select === select) { open.pinned = open.pinned || pinned; return; }
    close();
    if (!plain(select) || !select.isConnected || !select.options.length) return;
    const list = make('div', { className: 'hoverList' }), find = make('b'), body = make('div');
    body.setAttribute('role', 'listbox');
    list.append(find, body);
    // (Pressing in the list leaves the focus where it is.)
    list.onmousedown = (e) => e.preventDefault();
    document.body.append(list);
    open = { select, list, body, find, query: '', items: [], at: 0, pinned };
    select.setAttribute('aria-expanded', 'true');
    fill();
    place();
    mark(open.at);
  }

  // The browser's own popup gives way to this one.
  addEventListener('mousedown', (e) => {
    const select = e.target.closest?.('select');
    if (!select || e.button !== 0 || !plain(select)) return;
    e.preventDefault();
    select.focus({ preventScroll: true });
    if (open?.select === select && open.pinned) close(); else show(select, true);
  }, true);
  HTMLSelectElement.prototype.showPicker = function showPicker() { show(this, true); };

  // (A press in the list is not a press "somewhere else" to whatever is open behind it.)
  addEventListener('pointerdown', (e) => {
    clearTimeout(wait);
    if (!open) return;
    if (open.list.contains(e.target)) e.stopPropagation();
    else if (e.target !== open.select) close();
  }, true);

  addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (quiet && !within(quiet, e.clientX, e.clientY)) quiet = null;
    if (open && !open.select.isConnected) close();
    const select = e.target.closest?.('select') || null;
    if (open) {
      if (select === open.select || open.list.contains(e.target)) staying(); else leaving();
    }
    if (select !== waitingFor) {
      clearTimeout(wait);
      waitingFor = null;
    }
    // (Not while something is being dragged.)
    if (e.buttons || e.pointerType === 'touch') { clearTimeout(wait); waitingFor = null; return; }
    if (select && select !== waitingFor && select !== open?.select && plain(select) && !quiet) {
      waitingFor = select;
      wait = setTimeout(() => show(select, false), INTENT);
    }
  }, true);
  document.addEventListener('pointerleave', () => { clearTimeout(wait); waitingFor = null; if (open) leaving(); });
  addEventListener('blur', () => { clearTimeout(wait); close(); });
  addEventListener('resize', close);
  addEventListener('scroll', (e) => { if (open && !open.list.contains(e.target) && e.target.contains?.(open.select)) close(); }, true);

  // The wheel scrolls the list; anywhere else it closes it and does what it always does (over a track
  // header, sizing the tracks).
  addEventListener('wheel', (e) => {
    clearTimeout(wait);
    waitingFor = null;
    if (!open) return;
    if (!open.list.contains(e.target)) { quiet = open.select.getBoundingClientRect(); close(); return; }
    e.preventDefault();
    e.stopPropagation();
    open.body.scrollTop += e.deltaY * (e.deltaMode === 1 ? 33 : 1);
  }, { capture: true, passive: false });

  addEventListener('keydown', (e) => {
    const focus = document.activeElement;
    const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (!open) {
      if (focus && plain(focus) && !e.ctrlKey && !e.metaKey && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) { take(); show(focus, true); }
      return;
    }
    // Keys are the list's while it has the focus or the pointer.
    const mine = focus === open.select || within(open.list.getBoundingClientRect(), pointer.x, pointer.y) || within(open.select.getBoundingClientRect(), pointer.x, pointer.y);
    if (e.key === 'Escape') { take(); quiet = open.select.getBoundingClientRect(); close(); return; }
    if (e.key === 'Tab') { close(); return; }
    if (!mine || e.ctrlKey || e.metaKey || e.altKey || (focus !== open.select && focus?.matches?.('input, textarea'))) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: -1e6, End: 1e6 }[e.key];
    if (step) { take(); staying(); mark(open.at + step); return; }
    // (Space still plays unless a name is being typed, or the list was opened to be used.)
    if (e.key === ' ' && !open.query && !open.pinned) return;
    if (e.key === 'Enter' || (e.key === ' ' && !open.query)) { take(); open.items[open.at]?.click(); return; }
    if (e.key === 'Backspace' || e.key.length === 1) {
      take();
      staying();
      open.query = e.key === 'Backspace' ? open.query.slice(0, -1) : open.query + e.key;
      fill();
      place();
    }
  }, true);

  // ---------------------------------------------------------------- menus made of buttons
  // The toolbar's Menu and the effects' list open on hover, and close when the pointer has left them.
  const menus = [
    {
      button: '#menuOpen', box: '#mainMenu',
      shown: () => !document.getElementById('menuPanel')?.hidden,
      toggle: (button) => { button.click(); if (document.getElementById('menuPanel')?.contains(document.activeElement)) document.activeElement.blur(); },
      close: () => document.getElementById('menuOpen')?.click(),
    },
    {
      button: 'button.addFx', box: '#patchMenu',
      shown: () => !!document.getElementById('patchMenu'),
      toggle: (button) => button.click(),
      // (Not while a name is being searched for.)
      close: () => { if (!document.querySelector('#patchMenu .menuFind')?.value) AddMenu.close(); },
    },
  ];
  let hovered = null, opening = 0, closing = 0; // hovered: the menu that a hover opened
  addEventListener('pointermove', (e) => {
    const button = e.target.closest?.('#menuOpen, button.addFx');
    if (e.buttons || e.pointerType === 'touch' || !button) { clearTimeout(opening); opening = 0; }
    else if (!opening) {
      const menu = menus.find((m) => button.matches(m.button));
      opening = setTimeout(() => {
        opening = 0;
        if (menu.shown() || !button.isConnected || !button.matches(':hover')) return;
        menu.toggle(button);
        hovered = { menu, button };
      }, INTENT);
    }
    if (!hovered) return;
    if (!hovered.menu.shown()) { hovered = null; return; }
    const inside = e.target.closest?.(`${hovered.menu.box}, .hoverList`) || e.target === hovered.button || e.buttons;
    if (inside) { clearTimeout(closing); closing = 0; return; }
    if (!closing) {
      const was = hovered;
      closing = setTimeout(() => {
        closing = 0;
        if (was.menu.shown()) was.menu.close();
        if (!was.menu.shown()) hovered = null;
      }, GRACE * 1.6);
    }
  }, true);
  // (A click on the button a hover has already opened keeps it open.)
  addEventListener('click', (e) => {
    clearTimeout(opening);
    opening = 0;
    if (hovered && e.isTrusted && e.target === hovered.button && hovered.menu.shown()) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);

  const start = () => document.head.append(make('style', { textContent: `
    .hoverList { position: fixed; z-index: 1000; max-width: 380px; background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: var(--radius-s); padding: 3px; box-shadow: 0 8px 24px #0008; font-size: 12px; }
    .hoverList > b { display: block; padding: 2px 8px; color: var(--accent); }
    .hoverList > b[hidden] { display: none; }
    .hoverList > div { position: relative; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; }
    .hoverList small { padding: 5px 8px 1px; color: var(--dim); }
    .hoverList button { flex: none; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: none; border: 0; border-radius: var(--radius-s); padding: 2px 10px; font-size: 12px; line-height: 18px; color: inherit; }
    .hoverList button.on { background: var(--accent); color: #08121a; }
    .hoverList button:hover, .hoverList button.at { outline: 1px solid var(--accent); outline-offset: -1px; }
    .hoverList button:disabled { opacity: .45; }
  ` }));
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start);
  else start();
})();
