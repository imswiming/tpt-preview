// A running log of what the page does and how long it takes: the "Log" button shows it.
// It stays on this computer: the last entries are kept by the browser across reloads, the desktop
// app also writes them to DAW-logs\desktop.log in the user's folder, and in Chrome or Edge the website
// can add them to a file the user picks once ("Save log to a file…"). Nothing is sent anywhere.
'use strict';

const AppLog = (() => {
  const entries = [];
  let list = null;
  const line = (e) => `${e.day ? `${e.day} ` : ''}${e.at}  ${e.what}${e.ms === undefined ? '' : `  ${e.ms >= 1000 ? `${(e.ms / 1000).toFixed(1)} s` : `${Math.round(e.ms)} ms`}`}`;

  // Only file names: never the folders or addresses in front of them, nor data held in an address.
  const clean = (text) => String(text)
    .replace(/\b(?:data|blob):[^\s)'"]+/g, '(data)')
    .replace(/\b(?:https?|file):\/\/[^\s)'"]*\//g, '')
    .replace(/(?:[A-Za-z]:|\\\\[^\\\s]+)\\(?:[^\\\n:*?"<>|]+\\)*/g, '')
    .replace(/(^|[\s('"=])(?:\/[\w.~%-]+)+\//g, '$1')
    .slice(0, 2000);

  // Kept by the browser, so a reload or a crash doesn't lose them.
  const KEY = 'daw.log';
  const native = () => window.__JUCE__?.backend;
  try {
    const kept = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(kept)) entries.push(...kept.slice(-500));
  } catch (e) { /* no storage, or not ours */ }
  let keeping = 0;
  const keep = () => {
    clearTimeout(keeping);
    keeping = 0;
    try { localStorage.setItem(KEY, JSON.stringify(entries)); } catch (e) { /* full or blocked */ }
  };

  // The file: the desktop program's, or the one picked in the browser.
  let handle = null, paused = false, sending = 0, writing = null, show = () => {};
  const MOST = 2e6;
  const unsaved = () => entries.filter((e) => !e.saved);
  const write = async (batch) => {
    const text = `${batch.map(line).join('\n')}\n`;
    if (native()) {
      native().emitEvent('host', { type: 'log', text });
      return;
    }
    const file = await handle.getFile();
    const stream = await handle.createWritable({ keepExistingData: true });
    // One file is all the page may write to, so when it gets big the older half is dropped.
    if (file.size > MOST) {
      await stream.truncate(0);
      await stream.write(await file.slice(file.size - MOST / 2).text());
    } else await stream.seek(file.size);
    await stream.write(text);
    await stream.close();
  };
  const flush = () => {
    clearTimeout(sending);
    sending = 0;
    if (writing || paused || !(native() || handle)) return writing;
    const batch = unsaved();
    if (!batch.length) return null;
    writing = write(batch).then(() => {
      batch.forEach((e) => { e.saved = 1; });
      keep();
      writing = null;
      if (unsaved().length) later();
    }, () => {
      writing = null;
      paused = true;
      show();
    });
    return writing;
  };
  const later = () => { if (!sending && (native() || handle)) sending = setTimeout(flush, native() ? 300 : 1500); };
  addEventListener('pagehide', () => { keep(); flush(); });

  const add = (what, ms) => {
    const now = new Date();
    const entry = { day: now.toLocaleDateString('sv'), at: now.toLocaleTimeString([], { hour12: false }), what: clean(what), ms };
    entries.push(entry);
    if (entries.length > 500) entries.shift();
    if (entry.what.startsWith('ERROR')) keep();
    else if (!keeping) keeping = setTimeout(keep, 300);
    later();
    if (list && !list.parentElement.hidden) {
      const low = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
      list.append(Object.assign(document.createElement('div'), { textContent: line(entry), className: ms > 1000 ? 'slow' : '' }));
      while (list.childElementCount > 500) list.firstChild.remove();
      if (low) list.scrollTop = list.scrollHeight;
    }
  };

  const stack = (error) => (error?.stack ? `\n    ${String(error.stack).split('\n').slice(0, 12).join('\n    ')}` : '');
  addEventListener('error', (e) => add(`ERROR ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})${stack(e.error)}`));
  addEventListener('unhandledrejection', (e) => add(`ERROR ${(e.reason && e.reason.message) || e.reason}${stack(e.reason)}`));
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
    if (!e.isTrusted && performance.now() < 5000) return; // settings put back as the page loads
    if (el.type === 'file') return add('files chosen');
    if (el.tagName === 'TEXTAREA') return add(`edited ${el.id || 'a text box'}`);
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
    saveToFile(panel, status);
    panel.querySelector('#logClose').onclick = () => { panel.hidden = true; };
    panel.querySelector('#logClear').onclick = () => { entries.length = 0; keep(); fill(); };
    panel.querySelector('#logCopy').onclick = () => navigator.clipboard?.writeText(entries.map(line).join('\n'));
    // The page's own date is the nearest thing to a version: it changes with every publish.
    add(`page loaded (${native() ? 'desktop app' : 'web'}, files dated ${document.lastModified})`);
  });

  // "Save log to a file…": the user picks a file once; the browser remembers it (in IndexedDB) and
  // later visits carry on by themselves where it allows that, or after one click where it asks again.
  function saveToFile(panel, status) {
    if (native() || !window.showSaveFilePicker) return;
    const store = (run) => new Promise((done, fail) => {
      const request = indexedDB.open('daw-log', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('file');
      request.onerror = () => fail(request.error);
      request.onsuccess = () => {
        const db = request.result, change = db.transaction('file', 'readwrite');
        const asked = run(change.objectStore('file'));
        change.oncomplete = () => { db.close(); done(asked.result); };
        change.onabort = () => { db.close(); fail(change.error); };
      };
    });
    const button = Object.assign(document.createElement('button'), { id: 'logFile' });
    const resume = Object.assign(document.createElement('button'), { id: 'logResume', hidden: true });
    resume.style.cssText = 'position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 60; padding: 10px 16px; background: #ffb454; color: #111; border: 0; border-radius: 8px; box-shadow: 0 4px 18px #000a;';
    status.before(button);
    document.body.append(resume);
    show = () => {
      button.textContent = handle ? 'Stop saving log to file' : 'Save log to a file…';
      button.title = handle ? `The log is ${paused ? 'waiting to be' : 'being'} added to ${handle.name}` : 'Pick a file once and the log is added to it from then on; it stays on this computer';
      panel.querySelector('b').textContent = handle ? `Log · ${paused ? 'saving paused' : `saving to ${handle.name}`}` : 'Log';
      resume.hidden = !(handle && paused);
      if (!resume.hidden) resume.textContent = `Log saving is paused: click to carry on saving to ${handle.name} (choose “Allow on every visit” if asked)`;
    };
    resume.onclick = async () => {
      try {
        if (await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') return;
      } catch (e) { return; }
      paused = false;
      show();
      add('log file: saving again');
      flush();
    };
    button.onclick = async () => {
      if (handle) {
        add('log file: turned off');
        await flush();
        handle = null;
        paused = false;
        await store((s) => s.delete('handle')).catch(() => {});
        return show();
      }
      let picked;
      try {
        picked = await window.showSaveFilePicker({ id: 'daw-log', suggestedName: 'web.log', types: [{ description: 'Log', accept: { 'text/plain': ['.log', '.txt'] } }] });
      } catch (e) { return; } // closed without choosing
      handle = picked;
      paused = false;
      entries.forEach((e) => { delete e.saved; }); // what is already there goes in first
      await store((s) => s.put(handle, 'handle')).catch(() => add('log file: this browser will not remember the file'));
      show();
      add(`log file: saving to ${handle.name}`);
      flush();
    };
    show();
    store((s) => s.get('handle')).then(async (kept) => {
      if (!kept || handle) return;
      handle = kept;
      paused = await kept.queryPermission({ mode: 'readwrite' }) !== 'granted';
      show();
      flush();
    }).catch(() => {});
  }

  window.AppLogAdd = add;
  return { add, entries, text: () => entries.map(line).join('\n') };
})();
