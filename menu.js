// The header's Menu: the buttons that add things and look after the project, in one dropdown.
// Loaded last and built once the page has loaded, so the buttons other scripts put in the header
// are there to be moved (the Log's is made then). They keep their ids and handlers, so anything that clicks or disables one still does.
if (typeof document !== 'undefined') addEventListener('DOMContentLoaded', () => {
  const GROUPS = [
    [['Add instrument', ['addSampler', 'addSpectral', 'addSlices', 'addBeat', 'addResynth', 'addNoteSynth', 'addPaint', 'addPatch', 'addGranular']]],
    [['Add effect', ['addBlocks', 'addVise', 'addRidgeline', 'addShatter']], ['Track', ['deconstruct', 'combineLayers']]],
    [['Project', ['saveScene', 'importScene', 'exportJson', 'importJson', 'pasteJson', 'restorePrevious', 'exportMix', 'exportTracks', 'forget']]],
    [['Edit', ['undoBtn', 'redoBtn', 'macroOpen']], ['View', ['chainDevices', 'eqToggle', 'hitsToggle', 'themeToggle', 'logOpen', 'logFile', 'logFileNew', 'logFileOpen']]],
  ];
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const first = document.getElementById('addSampler');
  if (!first) return;

  const wrap = el('span', { id: 'mainMenu' });
  const open = el('button', { id: 'menuOpen', textContent: 'Menu ▾', title: 'Add instruments and effects; save, import, export, undo and more' });
  open.setAttribute('aria-haspopup', 'true');
  open.setAttribute('aria-expanded', 'false');
  const panel = el('div', { id: 'menuPanel', hidden: true });
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', 'Menu');
  first.before(wrap);
  for (const column of GROUPS) {
    const col = el('div', { className: 'menuColumn' });
    for (const [name, ids] of column) {
      col.append(el('h4', { textContent: name }));
      for (const id of ids) {
        const button = document.getElementById(id);
        if (button) col.append(button);
      }
    }
    panel.append(col);
  }
  wrap.append(open, panel);

  const usable = () => [...panel.querySelectorAll('button')].filter((b) => !b.disabled && b.offsetParent);
  const shut = (refocus) => {
    if (panel.hidden) return;
    panel.hidden = true;
    open.setAttribute('aria-expanded', 'false');
    if (refocus) open.focus();
  };
  const show = () => {
    panel.hidden = false;
    open.setAttribute('aria-expanded', 'true');
    // Kept inside the window, wherever along the header the button has wrapped to.
    panel.style.left = '0px';
    const over = panel.getBoundingClientRect().right - (document.documentElement.getBoundingClientRect().right - 8);
    if (over > 0) panel.style.left = `${-over}px`;
    usable()[0]?.focus();
  };
  open.onclick = () => (panel.hidden ? show() : shut());
  // A pick closes it, after the button's own handler (which opens file pickers) has run.
  panel.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) shut(panel.contains(document.activeElement)); });
  document.addEventListener('pointerdown', (e) => { if (!wrap.contains(e.target)) shut(); }, true);
  wrap.addEventListener('focusout', (e) => { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) shut(); });
  addEventListener('keydown', (e) => {
    if (panel.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return shut(true); }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], across = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step && !across && e.key !== 'Home' && e.key !== 'End') return;
    const all = usable(), at = document.activeElement;
    let next = all[e.key === 'End' ? all.length - 1 : 0];
    if (step && all.includes(at)) next = all[(all.indexOf(at) + step + all.length) % all.length];
    if (across && all.includes(at)) {
      const cols = [...panel.children].map((c) => all.filter((b) => c.contains(b))).filter((c) => c.length);
      const from = cols.findIndex((c) => c.includes(at)), to = cols[(from + across + cols.length) % cols.length];
      next = to[Math.min(cols[from].indexOf(at), to.length - 1)];
    }
    e.preventDefault();
    e.stopPropagation();
    next?.focus();
  }, true);
});
