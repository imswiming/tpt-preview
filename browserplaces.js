// The browser's Places: the sounds in this project, a library of your own (kept in this browser), and
// folders on your computer. Nothing is sent anywhere.
'use strict';

const BrowserPlaces = (() => {
  if (typeof Browser === 'undefined' || typeof document === 'undefined' || !document.addEventListener) return {};
  const { el, hooks } = Browser;
  const AUDIO = /\.(wav|mp3|ogg|flac|aif|aiff|m4a|aac|opus|webm)$/i;
  const MOST = 3000; // files read from one folder
  const bare = (name) => name.replace(/\.[^.]+$/, '');

  // ------------------------------------------------------------------ what is kept
  let opened = null;
  const db = () => opened || (opened = new Promise((done, fail) => {
    const ask = indexedDB.open('daw-library', 1);
    ask.onupgradeneeded = () => { ask.result.createObjectStore('files'); ask.result.createObjectStore('folders'); };
    ask.onsuccess = () => done(ask.result);
    ask.onerror = () => fail(ask.error);
  }));
  const run = async (store, mode, work) => {
    const tx = (await db()).transaction(store, mode), ask = work(tx.objectStore(store));
    return new Promise((done, fail) => { tx.oncomplete = () => done(ask.result); tx.onerror = tx.onabort = () => fail(tx.error); });
  };

  let library = [], folders = []; // { id, name, handle, files, state }

  const fileItem = (section, group, name, key, file) => ({ id: `${section}/${key}`, section, group, name, file, load(t) { return Browser.useSound(this, t); } });

  // ------------------------------------------------------------------ this project
  function projectItems() {
    const out = [], seen = new Set();
    const add = (group, name, data, sr) => {
      if (!data || !data[0] || data[0].length < 2 || seen.has(data[0])) return;
      seen.add(data[0]);
      name = bare(name || group);
      out.push({ id: `Project/${group}/${name}/${out.length}`, section: 'Project', group, name, sound: true, audio: () => ({ data, sr }), load(t) { return Browser.useSound(this, t); } });
    };
    for (const t of state.tracks) {
      const s = t.sample;
      if (s) {
        add(t.name, s.name, s.data && [s.data], s.sr);
        for (const p of s.pads || []) if (p) add(t.name, p.name, [p.data], p.sr);
      }
      if (!t.midi) for (const c of t.clips || [{ src: t.audio, name: t.name }]) add(t.name, c.name, c.src, state.sr);
    }
    return out;
  }

  // ------------------------------------------------------------------ your library
  async function readLibrary() {
    const tx = (await db()).transaction('files'), store = tx.objectStore('files');
    const keys = store.getAllKeys(), values = store.getAll();
    await new Promise((done, fail) => { tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
    library = values.result.map((v, i) => ({ key: keys.result[i], ...v }));
    Browser.draw();
  }
  async function keepFiles(files) {
    let n = 0;
    for (const file of files) {
      if (!AUDIO.test(file.name) && !/^audio\//.test(file.type)) continue;
      try { await run('files', 'readwrite', (s) => s.put({ name: file.name, blob: file }, `${file.name}:${file.size}`)); n++; }
      catch (e) { console.error(e); status('There is no room left to keep that sound.'); break; }
    }
    status(n ? `${n} sound${n === 1 ? '' : 's'} kept in your library.` : 'No sound files there.');
    await readLibrary();
  }
  const libraryItems = () => library.map((f) => ({
    ...fileItem('User', 'Your library', bare(f.name), f.key, async () => new File([f.blob], f.name, { type: f.blob.type })),
    remove: async () => { await run('files', 'readwrite', (s) => s.delete(f.key)); await readLibrary(); },
  }));

  // ------------------------------------------------------------------ folders
  async function scan(handle, path, out) {
    for await (const entry of handle.values()) {
      if (out.length >= MOST) return;
      if (entry.kind === 'directory') await scan(entry, `${path}${entry.name}/`, out);
      else if (AUDIO.test(entry.name)) out.push({ name: entry.name, path, get: () => entry.getFile() });
    }
  }
  async function openFolder(folder, ask) {
    if (folder.files || folder.state === 'reading') return;
    if (folder.handle) {
      const how = { mode: 'read' };
      let may = await folder.handle.queryPermission?.(how);
      if (may !== 'granted' && ask) may = await folder.handle.requestPermission?.(how);
      if (may && may !== 'granted') { folder.state = 'ask'; Browser.draw(); return; }
      folder.state = 'reading';
      Browser.draw();
      const out = [];
      try { await scan(folder.handle, '', out); folder.files = out; folder.state = ''; }
      catch (e) { console.error(e); folder.state = 'gone'; }
      Browser.draw();
    }
  }
  const folderItems = (folder) => (folder.files || []).map((f) => fileItem(`Folder:${folder.id}`, f.path.replace(/\/$/, '') || folder.name, bare(f.name), `${f.path}${f.name}`, f.get));

  async function addFolder() {
    if (window.showDirectoryPicker) {
      try {
        const handle = await window.showDirectoryPicker({ id: 'daw-sounds', mode: 'read' });
        const folder = { id: `${Date.now()}`, name: handle.name, handle };
        await run('folders', 'readwrite', (s) => s.put({ name: folder.name, handle }, folder.id));
        folders.push(folder);
        Browser.go({ section: `Folder:${folder.id}`, group: '' });
        await openFolder(folder, true);
      } catch (e) { if (e.name !== 'AbortError') { console.error(e); status("Couldn't open that folder."); } }
      return;
    }
    // (A browser that cannot remember folders reads one for this visit only.)
    const pick = el('input', { type: 'file', multiple: true });
    pick.webkitdirectory = true;
    pick.onchange = () => {
      const files = [...pick.files].filter((f) => AUDIO.test(f.name)).slice(0, MOST);
      if (!files.length) { status('No sound files there.'); return; }
      const name = files[0].webkitRelativePath.split('/')[0] || 'Folder';
      const folder = { id: `${Date.now()}`, name, files: files.map((f) => ({ name: f.name, path: f.webkitRelativePath.split('/').slice(1, -1).join('/'), get: async () => f })) };
      folders.push(folder);
      Browser.go({ section: `Folder:${folder.id}`, group: '' });
    };
    pick.click();
  }
  async function forgetFolder(folder) {
    folders = folders.filter((f) => f !== folder);
    await run('folders', 'readwrite', (s) => s.delete(folder.id));
    Browser.go({ section: 'Project', group: '' });
  }

  // ------------------------------------------------------------------ in the panel
  hooks.sources.push((where) => {
    if (where === 'Project') return projectItems();
    if (where === 'User') return libraryItems();
    if (where.startsWith('Folder:')) { const f = folders.find((x) => `Folder:${x.id}` === where); if (f) openFolder(f); return f ? folderItems(f) : []; }
    return null;
  });
  hooks.mine.push(() => [...projectItems(), ...libraryItems(), ...folders.flatMap(folderItems)]);

  const place = (label, section, title) => el('button', { className: `libSide${Browser.where.section === section ? ' on' : ''}`, textContent: label, title: title || label, onclick: () => Browser.go({ section, group: '' }) });
  hooks.sides.push((at) => (at === 'bottom' ? [
    el('h4', { textContent: 'Places' }), place('This project', 'Project'), place('User library', 'User'),
    ...folders.map((f) => {
      const b = place(`📁 ${f.name}`, `Folder:${f.id}`, `${f.name} (right-click to take it off the list)`);
      b.onclick = () => { Browser.go({ section: `Folder:${f.id}`, group: '' }); openFolder(f, true); };
      b.oncontextmenu = (e) => { e.preventDefault(); if (confirm(`Take ${f.name} off the list? The folder and its files stay where they are.`)) forgetFolder(f); };
      return b;
    }),
    el('button', { className: 'libSide', textContent: '+ Add folder…', onclick: addFolder }),
  ] : []));

  hooks.notes.push((where) => {
    const note = (text, ...more) => el('div', { className: 'libHead' }, text, ...more);
    if (where.section === 'User') {
      const pick = el('input', { type: 'file', multiple: true, accept: 'audio/*', hidden: true, onchange: () => keepFiles([...pick.files]) });
      return [note('Add or drop sound files here. Right-click one to remove it. ', el('button', { textContent: '+ Add files…', onclick: () => pick.click() }), pick)];
    }
    const f = folders.find((x) => `Folder:${x.id}` === where.section);
    if (f?.state === 'ask') return [note('This folder needs your permission again. ', el('button', { textContent: 'Reconnect', onclick: () => { f.state = ''; openFolder(f, true); } }))];
    if (f?.state === 'reading') return [note('Reading the folder…')];
    if (f?.state === 'gone') return [note("This folder couldn't be read. It may have moved.")];
    return [];
  });

  addEventListener('DOMContentLoaded', () => {
    const panel = Browser.panel;
    if (!panel) return;
    // Files dropped on the panel are kept, not added to the song.
    panel.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; Browser.show(true); } });
    panel.addEventListener('drop', (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      Browser.go({ section: 'User', group: '' });
      keepFiles([...e.dataTransfer.files]);
    });
    readLibrary().catch((e) => console.error(e));
    run('folders', 'readonly', (s) => s.getAllKeys()).then(async (keys) => {
      for (const id of keys) { const v = await run('folders', 'readonly', (s) => s.get(id)); if (v) folders.push({ id, name: v.name, handle: v.handle }); }
      Browser.draw();
    }).catch((e) => console.error(e));
  });

  return { projectItems, libraryItems, keepFiles, addFolder, folders: () => folders };
})();
