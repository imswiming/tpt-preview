// A running log of what the page does and how long it takes: the "Log" button shows it.
// It stays on this computer, in the page's memory.
'use strict';

const AppLog = (() => {
  const entries = [];
  let list = null;
  const line = (e) => `${e.at}  ${e.what}${e.ms === undefined ? '' : `  ${e.ms >= 1000 ? `${(e.ms / 1000).toFixed(1)} s` : `${Math.round(e.ms)} ms`}`}`;
  const add = (what, ms) => {
    const entry = { at: new Date().toLocaleTimeString([], { hour12: false }), what, ms };
    entries.push(entry);
    if (entries.length > 500) entries.shift();
    if (list && !list.parentElement.hidden) {
      const low = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
      list.append(Object.assign(document.createElement('div'), { textContent: line(entry), className: ms > 1000 ? 'slow' : '' }));
      while (list.childElementCount > 500) list.firstChild.remove();
      if (low) list.scrollTop = list.scrollHeight;
    }
  };

  addEventListener('error', (e) => add(`ERROR ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`));
  addEventListener('unhandledrejection', (e) => add(`ERROR ${(e.reason && e.reason.message) || e.reason}`));
  // Anything that froze the page for a moment.
  try {
    new PerformanceObserver((seen) => seen.getEntries().forEach((e) => { if (e.duration > 120) add('page froze', e.duration); }))
      .observe({ entryTypes: ['longtask'] });
  } catch (e) { /* not offered by this browser */ }

  // What was done: buttons pressed and settings changed.
  const naming = (el) => (el.closest('label')?.textContent || el.textContent || el.id || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 50);
  document.addEventListener('click', (e) => {
    const button = e.target.closest?.('button');
    if (button && !button.closest('#logPanel')) add(`pressed ${naming(button)}`);
  }, true);
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.type === 'file') return add('files chosen');
    const value = el.type === 'checkbox' ? (el.checked ? 'on' : 'off') : el.value;
    add(`set ${el.tagName === 'SELECT' ? el.id || 'list' : naming(el)} = ${String(value).slice(0, 30)}`);
  }, true);

  addEventListener('DOMContentLoaded', () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: `
      #logPanel { position: fixed; right: 12px; top: 90px; width: min(520px, calc(90vw / var(--zoom, 1))); height: calc(55vh / var(--zoom, 1)); z-index: 50; display: flex; flex-direction: column; background: #15171b; border: 1px solid #000; border-radius: 6px; box-shadow: 0 6px 24px #000a; }
      #logPanel[hidden] { display: none; }
      #logPanel > div:first-child { display: flex; gap: 6px; padding: 6px; align-items: center; }
      #logPanel b { flex: 1; }
      #logList { flex: 1; overflow: auto; padding: 0 8px 8px; font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; user-select: text; }
      #logList .slow { color: #ffb454; }
    ` }));
    const panel = Object.assign(document.createElement('div'), { id: 'logPanel', hidden: true });
    panel.innerHTML = '<div><b>Log</b><button id="logCopy">Copy</button><button id="logClear">Clear</button><button id="logClose">Close</button></div><div id="logList"></div>';
    document.body.append(panel);
    list = panel.querySelector('#logList');
    const fill = () => {
      list.replaceChildren(...entries.map((e) => Object.assign(document.createElement('div'), { textContent: line(e), className: e.ms > 1000 ? 'slow' : '' })));
      list.scrollTop = list.scrollHeight;
    };
    const open = Object.assign(document.createElement('button'), { id: 'logOpen', textContent: 'Log', title: 'What the page has been doing, and how long it took' });
    open.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) fill(); };
    const status = document.getElementById('status');
    status.before(open);
    new MutationObserver(() => add(`status: ${status.textContent}`)).observe(status, { childList: true });
    panel.querySelector('#logClose').onclick = () => { panel.hidden = true; };
    panel.querySelector('#logClear').onclick = () => { entries.length = 0; fill(); };
    panel.querySelector('#logCopy').onclick = () => navigator.clipboard?.writeText(entries.map(line).join('\n'));
    add('page loaded');
  });

  window.AppLogAdd = add;
  return { add, entries, text: () => entries.map(line).join('\n') };
})();
