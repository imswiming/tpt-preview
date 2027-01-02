// Lists of modes and types in the effect, instrument, drum and synth panels are shown as rows of
// buttons. The list itself stays, unseen, as what holds the value: a button sets it and tells it,
// so whatever it did (sound, undo, saving, the log) it still does. Lists that pick something else
// (a track, a preset, a sound, a note, a number) stay lists.
'use strict';

(() => {
  const SCOPE = '.device, #bandControls, .modRack, .patchModule, #beatPanel, #blockFxPanel, #shatterPanel, #cloudPanel, #visePanel';
  const KEEP = '.title, .sxBar, .autoBar, .mapBar, .nvHead, #notesView, .asButtons, [data-keep], #synthTL, #synthTR, #synthBL, #synthBR, #synthLoadTo';
  const LONG = 24; // more than this are shown a family at a time

  const line = (d, dash) => `<svg viewBox="0 0 18 10" width="18" height="10" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.3"${dash ? ' stroke-dasharray="2 1.5"' : ''}/></svg>`;
  const ICONS = [
    [/^bell/, line('M1 8C6 8 6 2 9 2s3 6 8 6')],
    [/^low shelf/, line('M1 3h5c3 0 3 4 6 4h5')],
    [/^high shelf/, line('M1 7h5c3 0 3-4 6-4h5')],
    [/^low[ -]?cut|^high[ -]?pass/, line('M2 9C5 3 6 3 10 3h7')],
    [/^high[ -]?cut|^low[ -]?pass/, line('M1 3h7c4 0 5 0 8 6')],
    [/^notch/, line('M1 3h5c2 0 2 6 3 6s1-6 3-6h5')],
    [/^band[ -]?pass/, line('M2 9C6 9 6 2 9 2s3 7 7 7')],
    [/^tilt/, line('M1 8L17 2')],
    [/^all[ -]?pass/, line('M1 5h16', true)],
    [/^sine/, line('M1 5C3 0 7 0 9 5s6 5 8 0')],
    [/^triangle/, line('M1 5l4-4 8 8 4-4')],
    [/^square/, line('M1 8V2h8v6h8V2')],
    [/^saw up/, line('M1 8l8-6v6l8-6')],
    [/^saw( down)?$/, line('M1 2l8 6V2l8 6')],
  ];
  const ARROWS = { forward: '→ ', reverse: '← ', 'ping-pong': '↔ ' };

  const value = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const index = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');

  function wanted(list) {
    if (list.multiple || list.size > 1 || !list.closest(SCOPE) || list.closest(KEEP)) return false;
    const options = [...list.options], texts = options.map((o) => o.text);
    if (options.length < 2) return false;
    // (Things to do, such as "Add…".)
    if (texts.some((t) => t.endsWith('…') || t.startsWith('+') || t.startsWith('＋'))) return false;
    // (Numbers and notes are values, not modes.)
    if (texts.every((t) => /^([\d.]+|∞|\d+ bands?)$/.test(t)) || texts.every((t) => /^[A-G]#?-?\d+$/.test(t))) return false;
    // (Which one of several is on show: a scene, or a time round the pattern.)
    if (texts.every((t) => /^(\d+: [A-G]|bar \d)/.test(t))) return false;
    // (Tracks, instruments and programs.)
    const names = typeof state !== 'undefined' ? new Set(state.tracks.map((t) => t.name)) : new Set();
    if (options.some((o) => o.value === 'self' || o.value === 'Drum kit' || names.has(o.text))) return false;
    if ([...list.querySelectorAll('optgroup')].some((g) => /^(Built in|Yours)$/.test(g.label))) return false;
    return !/preset|program|track|the setting|the effect|goes/i.test(list.title);
  }

  // The family a name belongs to, for a long list: its first word, where others share it.
  function families(options) {
    const word = (o) => (o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : /→/.test(o.text) ? 'Morph' : o.text.split(/[ -]/)[0]);
    const count = new Map();
    for (const o of options) count.set(word(o), (count.get(word(o)) || 0) + 1);
    return (o) => (count.get(word(o)) > 1 ? word(o) : 'Other');
  }

  function upgrade(list) {
    if (list.modeButtons || !wanted(list)) return;
    const box = document.createElement('span');
    list.modeButtons = box;
    const label = list.closest('label');
    const caption = () => (label ? [...label.childNodes].filter((n) => n !== box && n !== list && n.nodeName !== 'OUTPUT').map((n) => n.textContent).join(' ').trim() : list.title);
    let family = null, shown = '';
    const mark = () => {
      let on = null;
      for (const b of box.querySelectorAll('button[data-value]')) {
        const is = b.dataset.value === value.get.call(list);
        b.classList.toggle('on', is);
        b.setAttribute('aria-pressed', is);
        if (is) on = b;
      }
      return on;
    };
    const pick = (option, button) => {
      if (list.disabled || value.get.call(list) === option.value) return;
      list.anchor = button;
      value.set.call(list, option.value);
      mark();
      list.dispatchEvent(new Event('input', { bubbles: true }));
      list.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const button = (text, title, click) => {
      const b = document.createElement('button');
      Object.assign(b, { type: 'button', textContent: text, title, onclick: (e) => { e.preventDefault(); click(b); } });
      return b;
    };
    const draw = () => {
      const options = [...list.options], many = options.length > 6, long = options.length > LONG;
      box.className = `modeBtns${options.length > 4 ? ' wide' : ''}`;
      box.title = list.title;
      box.hidden = list.hidden;
      const of = long ? families(options) : null;
      const groups = long ? [...new Set(options.map(of))] : [];
      const chosen = options.find((o) => o.value === value.get.call(list));
      if (long && !groups.includes(family)) family = chosen ? of(chosen) : groups[0];
      shown = chosen?.value;
      const items = options.filter((o) => !o.hidden && (!long || of(o) === family)).map((option) => {
        const name = option.text.toLowerCase(), icon = ICONS.find(([re]) => re.test(name))?.[1];
        const b = button((ARROWS[name] || '') + option.text, option.title || option.text, (el) => pick(option, el));
        if (icon) {
          b.innerHTML = icon;
          if (many) b.classList.add('iconOnly');
          else b.append(` ${option.text}`);
        }
        b.dataset.value = option.value;
        b.disabled = option.disabled || list.disabled;
        // (What the log calls it.)
        b.setAttribute('aria-label', `${caption() ? `${caption()}: ` : ''}${option.text}`.slice(0, 40));
        return b;
      });
      if (long) {
        const tabs = document.createElement('span');
        tabs.className = 'modeTabs';
        tabs.append(...groups.map((g) => {
          const tab = button(g, `${g} types`, () => { family = g; draw(); });
          if (g === family) tab.className = 'tab';
          return tab;
        }));
        items.unshift(tabs);
      }
      box.replaceChildren(...items);
      mark();
    };
    const sync = () => {
      // (A long list moves to the family of a value set from elsewhere.)
      if (list.options.length > LONG && value.get.call(list) !== shown) { family = null; draw(); } else mark();
    };
    for (const [key, own] of [['value', value], ['selectedIndex', index]]) {
      Object.defineProperty(list, key, { configurable: true, get() { return own.get.call(this); }, set(v) { own.set.call(this, v); sync(); } });
    }
    list.classList.add('modeSource');
    list.after(box);
    // (A click on the words beside them would press the first button.)
    if (label && !label.modeGuard) {
      label.modeGuard = true;
      label.addEventListener('click', (e) => { if (!e.target.closest('button, input, select, a')) e.preventDefault(); });
    }
    draw();
    new MutationObserver(draw).observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'title'] });
  }

  const look = (node) => {
    if (node.nodeType !== 1) return;
    if (node.tagName === 'SELECT') upgrade(node);
    else for (const list of node.getElementsByTagName('select')) upgrade(list);
  };

  const start = () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: `
      select.modeSource { display: none !important; }
      .modeBtns { display: inline-flex; flex-wrap: wrap; gap: 2px; align-items: center; min-width: 0; vertical-align: middle; }
      .modeBtns[hidden] { display: none; }
      .device .modeBtns button, .modeBtns button { width: auto; min-width: 0; margin: 0; padding: 1px 5px; font-size: 10.5px; line-height: 14px; white-space: nowrap; }
      .modeBtns button.iconOnly { padding: 1px 3px; }
      .modeBtns button svg { vertical-align: -1px; }
      .modeBtns button:disabled { opacity: .45; cursor: default; }
      .modeTabs { display: flex; flex-wrap: wrap; gap: 2px; flex-basis: 100%; }
      .modeTabs button { background: none; }
      .modeTabs button.tab { border-color: var(--accent); }
      .device label > .modeBtns { grid-column: 2 / -1; }
      .device label > .modeBtns.wide { grid-column: 1 / -1; }
      label:has(> .modeBtns.wide) { flex-wrap: wrap; }
      label > .modeBtns.wide { flex-basis: 100%; }
      #bandControls .modeBtns { max-width: 340px; }
      #bandControls label > .modeBtns.wide { flex-basis: auto; }
    ` }));
    look(document.body);
    new MutationObserver((changes) => { for (const c of changes) c.addedNodes.forEach(look); }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start);
  else start();
})();
