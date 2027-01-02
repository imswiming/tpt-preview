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

  // Kept by the browser, so a reload or a crash doesn't lose them. Several tabs share the store, so
  // each adds its own lines to what is there rather than replacing it.
  const KEY = 'daw.log';
  const TAB = Math.random().toString(36).slice(2, 8);
  let count = 0;
  const native = () => window.__JUCE__?.backend;
  const stored = () => {
    try {
      const kept = JSON.parse(localStorage.getItem(KEY));
      if (Array.isArray(kept)) return kept.map((e) => (e.id ? e : { ...e, id: `${e.day} ${e.at} ${e.what}` }));
    } catch (e) { /* no storage, or not ours */ }
    return [];
  };
  entries.push(...stored().slice(-500));
  let keeping = 0;
  // fresh: a different file has been picked, so nothing counts as written yet.
  const keep = (fresh) => {
    clearTimeout(keeping);
    keeping = 0;
    const all = new Map(stored().map((e) => [e.id, e]));
    if (fresh) [...all.values(), ...entries].forEach((e) => { delete e.saved; });
    for (const e of entries) {
      if (all.get(e.id)?.saved) e.saved = 1;
      all.set(e.id, e);
    }
    const when = (e) => `${e.day} ${e.at}`;
    const merged = [...all.values()].sort((a, b) => when(a).localeCompare(when(b))).slice(-500);
    try { localStorage.setItem(KEY, JSON.stringify(merged)); } catch (e) { /* full or blocked */ }
  };

  // The file: the desktop program's, or the one picked in the browser. The browser copies the whole
  // file to add to it (in its own process, not holding up the page), so a big one is written less often.
  let handle = null, paused = false, failing = '', sending = 0, due = 0, size = 0, writing = null, show = () => {};
  const MOST = 50e6;
  const unsaved = () => entries.filter((e) => !e.saved);
  const write = async (batch) => {
    const text = `${batch.map(line).join('\n')}\n`;
    const file = await handle.getFile();
    const stream = await handle.createWritable({ keepExistingData: true });
    // Past 50 MB the oldest tenth goes. (One picked file is all the page may write to, so it
    // can't put an old one by beside it.)
    let from = file.size;
    if (file.size > MOST) {
      const rest = file.slice(file.size - MOST * 0.9);
      from = rest.size;
      await stream.truncate(0);
      await stream.write(rest);
    } else await stream.seek(file.size);
    await stream.write(text);
    await stream.close();
    size = from + text.length;
  };
  // One tab at a time, or two copying the file at once would lose the other's lines.
  const alone = (run) => (navigator.locks ? navigator.locks.request('daw-log-file', run) : run());
  const save = async () => {
    if (native()) {
      const batch = unsaved();
      native().emitEvent('host', { type: 'log', text: `${batch.map(line).join('\n')}\n` });
      batch.forEach((e) => { e.saved = 1; });
      return keep();
    }
    await alone(async () => {
      const done = new Set(stored().filter((e) => e.saved).map((e) => e.id));
      entries.forEach((e) => { if (done.has(e.id)) e.saved = 1; });
      const batch = unsaved();
      if (!batch.length || !handle) return;
      await write(batch);
      batch.forEach((e) => { e.saved = 1; });
      keep();
    });
  };
  const flush = () => {
    clearTimeout(sending);
    sending = 0;
    if (writing || paused || !(native() || handle)) return writing;
    if (!unsaved().length) return null;
    writing = save().then(() => {
      writing = null;
      if (failing) { failing = ''; show(); add('log file: saving again'); }
      if (unsaved().length) later();
    }, async (error) => {
      let may = 'granted';
      try { may = await handle.queryPermission({ mode: 'readwrite' }); } catch (e) { /* treat as a passing fault */ }
      writing = null;
      // A file another program has hold of (a sync folder, say) is tried again; only a permission
      // taken back needs a click.
      if (may !== 'granted') paused = true;
      else {
        const first = !failing;
        failing = error?.name || 'error';
        if (first) add(`ERROR log file could not be written (${failing}: ${error?.message || ''}); trying again`);
        clearTimeout(sending);
        due = Date.now() + 10000;
        sending = setTimeout(flush, 10000);
      }
      show();
    });
    return writing;
  };
  const later = (soon) => {
    if (!(native() || handle)) return;
    let wait = native() ? 300 : size < 2e6 ? 1500 : size < 10e6 ? 10000 : 60000;
    if (soon) wait = Math.min(wait, 5000);
    if (!native() && unsaved().length >= 300) wait = 1500; // before the oldest fall off the list
    if (sending && due <= Date.now() + wait) return;
    clearTimeout(sending);
    due = Date.now() + wait;
    sending = setTimeout(flush, wait);
  };
  addEventListener('pagehide', () => { keep(); flush(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

  const add = (what, ms) => {
    const now = new Date();
    const entry = { id: `${TAB}.${++count}`, day: now.toLocaleDateString('sv'), at: now.toLocaleTimeString([], { hour12: false }), what: clean(what), ms };
    entries.push(entry);
    if (entries.length > 500) entries.shift();
    const failed = entry.what.startsWith('ERROR');
    if (failed) keep();
    else if (!keeping) keeping = setTimeout(() => keep(), 300);
    later(failed);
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
  const naming = (el) => (el.getAttribute('aria-label') || el.closest('label')?.textContent || el.textContent || el.id || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 50);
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
    panel.querySelector('#logClear').onclick = () => { entries.length = 0; localStorage.removeItem(KEY); fill(); };
    panel.querySelector('#logCopy').onclick = () => navigator.clipboard?.writeText(entries.map(line).join('\n'));
    // The page's own date is the nearest thing to a version: it changes with every publish.
    add(`page loaded (${native() ? 'desktop app' : 'web'}, files dated ${document.lastModified})`);
  });

  // "Save log to a new file…" / "Add log to an existing file…": the user picks a file once; the browser
  // remembers it (in IndexedDB), also while saving is off, and later visits carry on by themselves where
  // it allows that, or after one click where it asks again.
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
    const make = (id, textContent, title) => Object.assign(document.createElement('button'), { id, textContent, title });
    const button = make('logFile', '', '');
    const fresh = make('logFileNew', 'Save log to a new file…', 'The log is added to it from then on. Choosing a file that already exists empties it: use “Add log to an existing file…” for that');
    const other = make('logFileOpen', 'Add log to an existing file…', 'Adds to the end of the file; nothing in it is removed');
    const resume = Object.assign(document.createElement('button'), { id: 'logResume', hidden: true });
    resume.style.cssText = 'position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 60; padding: 10px 16px; background: #ffb454; color: #111; border: 0; border-radius: 8px; box-shadow: 0 4px 18px #000a;';
    status.before(button, fresh, other);
    document.body.append(resume);
    let last = null; // the file saved to before it was turned off
    show = () => {
      button.hidden = !(handle || last);
      button.textContent = handle ? 'Stop saving log to file' : `Save log to ${last?.name} again`;
      button.title = handle ? `The log is ${paused ? 'waiting to be' : 'being'} added to ${handle.name}` : 'Carries on at the end of the same file';
      fresh.hidden = other.hidden = !!handle;
      panel.querySelector('b').textContent = handle ? `Log · ${paused ? 'saving paused' : failing ? `can't write ${handle.name}, trying again` : `saving to ${handle.name}`}` : 'Log';
      resume.hidden = !(handle && (paused || failing));
      if (!resume.hidden) {
        resume.textContent = paused ? `Log saving is paused: click to carry on saving to ${handle.name} (choose “Allow on every visit” if asked)`
          : `The log can't be written to ${handle.name} (${failing}). Trying again; click to try now`;
      }
    };
    const allowed = async (file) => {
      try { return await file.requestPermission({ mode: 'readwrite' }) === 'granted'; } catch (e) { return false; }
    };
    const start = async (file, different) => {
      handle = file;
      last = null;
      size = 0;
      paused = await file.queryPermission({ mode: 'readwrite' }) !== 'granted' && !await allowed(file);
      if (different) keep(true); // what is on the list goes into the new file first
      await store((s) => { s.put(file, 'handle'); return s.delete('off'); }).catch(() => add('log file: this browser will not remember the file'));
      show();
      add(`log file: saving to ${file.name}`);
      flush();
    };
    const types = [{ description: 'Log', accept: { 'text/plain': ['.log', '.txt'] } }];
    fresh.onclick = async () => {
      let file;
      try { file = await window.showSaveFilePicker({ id: 'daw-log', suggestedName: 'web.log', types }); } catch (e) { return; } // closed without choosing
      await start(file, true);
    };
    other.onclick = async () => {
      let file;
      try { [file] = await window.showOpenFilePicker({ id: 'daw-log', types }); } catch (e) { return; }
      await start(file, true);
    };
    resume.onclick = async () => {
      if (!await allowed(handle)) return;
      paused = false;
      show();
      add('log file: trying again');
      flush();
    };
    button.onclick = async () => {
      if (!handle) return start(last, false);
      add('log file: turned off');
      await flush();
      last = handle;
      handle = null;
      paused = false;
      await store((s) => s.put(true, 'off')).catch(() => {});
      show();
    };
    show();
    Promise.all([store((s) => s.get('handle')), store((s) => s.get('off'))]).then(async ([kept, off]) => {
      if (!kept || handle) return;
      if (off) last = kept;
      else {
        handle = kept;
        paused = await kept.queryPermission({ mode: 'readwrite' }) !== 'granted';
      }
      show();
      flush();
    }).catch(() => {});
  }

  // How long every edit takes to be heard. Central, not per control: what the user does is timed from
  // outside, a change is seen when the app says its sound changed (audioChanged, updateLive), and it
  // is heard when new settings reach the player (its update) or playing starts again with them. The
  // desktop app: when they are sent to its engine. One line for each gesture.
  function timeEdits() {
    const now = () => performance.now();
    const peek = (read) => { try { return read(); } catch (e) { return undefined; } };
    const playing = () => peek(() => source);
    const working = () => peek(() => rendering || patching);
    const count_ = () => peek(() => renders) || 0;
    let open = null, closing = 0, painting = false;
    const waiting = new Set();

    const words = (el) => {
      if (!el) return '';
      if (el.tagName === 'SELECT') return '';
      return (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    };
    const nameOf = (target) => {
      const el = target?.closest ? target : document.body;
      if (el.closest('.autoRow')) return 'automation curve';
      const control = el.closest('button, select, input, textarea, canvas, [role="slider"], .knob, .autoable, label') || el;
      const own = control.getAttribute('aria-label') || words(control.closest('label')) || words(control.closest('.autoable')) || words(control.tagName === 'BUTTON' ? control : null)
        || control.title?.slice(0, 30) || control.id || String(control.getAttribute('class') || control.tagName.toLowerCase());
      for (let box = control.parentElement; box && box !== document.body; box = box.parentElement) {
        const head = box.querySelector(':scope > header, :scope > h3, :scope > h4, :scope > [class*="ead"] > b, :scope > [class*="ead"] > .name');
        if (head && !head.contains(control) && words(head)) return `${own} in ${words(head)}`;
      }
      const inside = control.parentElement?.closest('[id]')?.id;
      return inside ? `${own} in ${inside}` : own;
    };

    const why = () => {
      const list = peek(() => [...active().flatMap((t) => chainOf(t)), ...(fxNow().master || [])].filter((f) => f.on && !playableLive(f)).map((f) => f.type)) || [];
      if (playing() && !playing().live && !playing().native) return 'playing a finished mix';
      if (list.length) return `can't play as it goes: ${[...new Set(list)].join(', ')}`;
      return peek(() => fxNow().regions.length) ? 'band curve edits had to be worked out first' : 'had to be worked out first';
    };

    const report = (g) => {
      waiting.delete(g);
      const lag = g.lag > 50 ? `screen lag ${Math.round(g.lag)} ms` : '';
      if (!g.changeAt) { if (lag) add(`edit ${g.name}: ${lag}`); return; }
      const parts = [];
      let took;
      if (g.heardAt) {
        took = g.heardAt - Math.min(g.changeAt, g.last);
        const how = window.__JUCE__ && playing()?.native ? 'sent to the desktop engine' : g.rendered ? `re-rendered, ${why()}` : g.patched ? 'patched around the playback bar' : 'live';
        parts.push(`heard after (${how})`);
      } else if (playing()) {
        took = (g.readyAt || now()) - Math.min(g.changeAt, g.last);
        parts.push('no new sound reached the player');
      } else {
        took = (g.readyAt || now()) - Math.min(g.changeAt, g.last);
        parts.push(count_() > g.r0 ? 'ready to play after (re-rendered, not playing)' : 'changed (not playing)');
      }
      if (g.dragged > 500 && playing() && !g.heardWhile) parts.push(`nothing heard while dragging for ${(g.dragged / 1000).toFixed(1)} s`);
      if (lag) parts.push(lag);
      add(`edit ${g.name}: ${parts.join('; ')}`, Math.max(0, took));
    };
    const close = async () => {
      const g = open;
      if (!g) return;
      open = null;
      clearTimeout(closing);
      waiting.add(g);
      // Wait for any reworking of the sound to end.
      for (let i = 0; i < 1200 && g.changeAt && !g.heardAt && working(); i++) await new Promise((done) => { setTimeout(done, 50); });
      report(g);
    };
    const closeIn = (ms) => { clearTimeout(closing); closing = setTimeout(close, ms); };

    const lag = (event) => {
      if (painting || document.hidden) return;
      painting = true;
      const from = event.timeStamp, g = open;
      requestAnimationFrame(() => setTimeout(() => { painting = false; if (g) g.lag = Math.max(g.lag, now() - from); }, 0));
    };
    const begin = (event, down) => {
      open = { name: clean(nameOf(event.target)), first: now(), last: now(), down, changeAt: 0, heardAt: 0, r0: count_(), lag: 0, dragged: 0 };
    };
    const on = (type, run) => window.addEventListener(type, (event) => {
      if (event.target?.closest?.('#logPanel, #logResume')) return;
      run(event);
    }, { capture: true, passive: true });

    on('pointerdown', (e) => { close(); begin(e, true); lag(e); });
    on('pointermove', (e) => {
      if (!open?.down || !e.buttons) return;
      open.last = now();
      open.dragged = open.last - open.first;
      lag(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'dragend', 'contextmenu']) {
      on(type, (e) => {
        if (!open) return;
        open.down = false;
        open.last = now();
        lag(e);
        closeIn(80); // its click and change events are still to come
      });
    }
    for (const type of ['input', 'change', 'keydown', 'wheel', 'drop', 'paste', 'dblclick']) {
      on(type, (e) => {
        if (type === 'change' && !e.isTrusted && !open) return; // set by the app itself
        if (!open) begin(e, false);
        if (!open.down) {
          open.last = now();
          closeIn(type === 'wheel' || type === 'keydown' ? 400 : 120);
        }
        lag(e);
      });
    }

    const changed = () => {
      if (!open) return;
      open.changeAt = now();
      open.heardAt = 0;
      open.rendered = open.patched = false;
    };
    const heard = () => {
      for (const g of [open, ...waiting]) {
        if (!g?.changeAt || g.heardAt) continue;
        g.heardAt = now();
        g.rendered = count_() > g.r0;
        g.patched = !!peek(() => patching);
        if (g.down) g.heardWhile = true;
      }
    };
    const hooked = new WeakSet();
    const hookPlayer = () => {
      const player = playing();
      if (!player?.update || hooked.has(player)) return;
      hooked.add(player);
      const update = player.update;
      player.update = function (...args) { const out = update.apply(this, args); heard(); return out; };
    };
    const wrap = (name, make) => { if (typeof window[name] === 'function') window[name] = make(window[name]); };
    wrap('audioChanged', (real) => function (...args) {
      changed();
      hookPlayer();
      const g = open, out = real.apply(this, args);
      out?.then?.(() => { if (g) g.readyAt = now(); });
      return out;
    });
    wrap('updateLive', (real) => function (...args) {
      if (!working()) changed();
      hookPlayer();
      const out = real.apply(this, args);
      if (playing()?.native) heard();
      return out;
    });
    wrap('play', (real) => function (...args) {
      const out = real.apply(this, args);
      hookPlayer();
      if (playing()) heard();
      return out;
    });
  }
  // After everything else has loaded, the desktop app's own stand-ins for play and updateLive included.
  addEventListener('load', () => setTimeout(timeEdits, 0));

  window.AppLogAdd = add;
  return { add, entries, text: () => entries.map(line).join('\n') };
})();
