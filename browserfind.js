// Finding things in the browser: search words and #tags, filters, colour collections, saved searches,
// sounds that are alike, and swapping what was just loaded for the next one.
'use strict';

const BrowserFind = (() => {
  const KINDS = { // tag -> the words in a name or heading that give it
    kick: /kick|bass drum|808\b/, snare: /snare|rim|cross stick/, clap: /clap|snap/, hat: /\bhat\b|hats/, cymbal: /cymbal|crash|ride|splash|china|gong|tam tam/,
    tom: /\btoms?\b|floor tom|rack tom|roto|timpani/, percussion: /conga|bongo|shaker|cabasa|tamb|cowbell|agogo|clave|wood|guiro|tabla|djembe|cajon|maraca|shekere|castanet|triangle|dhol|percussion/,
    bass: /\bbass\b|sub\b|reese/, pad: /\bpad\b|warm/, lead: /lead|acid|saw\b|square/, keys: /piano|organ|clavi|keys/, bells: /bell|glock|crotale|chime/,
    mallets: /marimba|xylophone|vibraphone|mallet|kalimba|mbira|steel pan/, fx: /zap|laser|noise|riser|impact|sweep|blip|\bfm\b|wind|air\b/,
  };
  const SOUND_CHIPS = ['bass', 'pad', 'lead', 'keys', 'bells', 'mallets', 'fx'], DRUM_CHIPS = ['kick', 'snare', 'clap', 'hat', 'cymbal', 'tom', 'percussion'];
  const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const COLOURS = ['#ff5f5f', '#ff9d2e', '#ffd34d', '#6fd16f', '#4cc2ff', '#8f7dff', '#e77bd0'];
  const FLATS = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };

  // The key a name states: "Amin", "C# major", "Bbm".
  function keyOf(name) {
    const m = /(?:^|[ _\-([])([A-G](?:#|b)?) ?(?:min(?:or)?|maj(?:or)?|m)(?=$|[ _\-)\].])/.exec(name);
    return m ? FLATS[m[1]] || m[1] : null;
  }
  // The tags an item has without being given any.
  function autoTags(item) {
    const words = `${item.name} ${item.group}`.toLowerCase();
    const out = Object.keys(KINDS).filter((k) => KINDS[k].test(words));
    const loop = item.loop || /\bloops?\b|grooves|\bkits\b|\d{2,3} ?bpm/.test(words);
    if (item.sound || item.audio || item.file || loop) out.push(loop ? 'loop' : 'one-shot');
    const key = keyOf(item.name);
    if (key) out.push(key.toLowerCase());
    return out;
  }
  // `search` is { q, chips: [], key }; `mine` the tags given by hand. Chips of one family widen, families narrow.
  const known = new WeakMap(); // item -> its own tags, worked out once
  const tagsOf = (item) => known.get(item) || known.set(item, autoTags(item)).get(item);
  function matches(item, search, mine = []) {
    const tags = [...tagsOf(item), ...mine.map((t) => t.toLowerCase())];
    const words = `${item.name} ${item.group} ${item.section}`.toLowerCase();
    for (const token of (search.q || '').toLowerCase().split(/\s+/).filter(Boolean)) {
      if (token.startsWith('#') ? token.length > 1 && !tags.some((t) => t.startsWith(token.slice(1))) : !words.includes(token) && !mine.some((t) => t.toLowerCase().includes(token))) return false;
    }
    const chips = search.chips || [];
    for (const family of [['loop', 'one-shot'], SOUND_CHIPS, DRUM_CHIPS]) {
      const on = chips.filter((c) => family.includes(c));
      if (on.length && !on.some((c) => tags.includes(c))) return false;
    }
    return !search.key || tags.includes(search.key.toLowerCase());
  }

  // What a sound is like, as a few numbers.
  function features(data, sr) {
    const x = data[0], n = Math.min(x.length, sr * 4);
    let peak = 0, peakAt = 0;
    for (let i = 0; i < n; i++) if (Math.abs(x[i]) > peak) { peak = Math.abs(x[i]); peakAt = i; }
    let end = n - 1;
    while (end > 0 && Math.abs(x[end]) < peak * 0.01) end--;
    const a = Math.exp((-2 * Math.PI * 200) / sr), b = Math.exp((-2 * Math.PI * 3000) / sr);
    let low = 0, mid = 0, cross = 0, eLow = 0, eMid = 0, eHigh = 0;
    for (let i = 0; i <= end; i++) {
      low = x[i] + a * (low - x[i]);
      mid = x[i] + b * (mid - x[i]);
      eLow += low * low;
      eMid += (mid - low) ** 2;
      eHigh += (x[i] - mid) ** 2;
      if (i && (x[i] > 0) !== (x[i - 1] > 0)) cross++;
    }
    const all = eLow + eMid + eHigh || 1;
    return [Math.log10((end + 1) / sr + 0.01), Math.log10(peakAt / sr + 0.001) / 2, Math.log10((cross * sr) / (2 * (end + 1)) + 20), (2 * eLow) / all, (2 * eMid) / all, (2 * eHigh) / all];
  }
  const apart = (p, q) => Math.sqrt(p.reduce((s, v, i) => s + (v - q[i]) ** 2, 0));

  const api = { autoTags, keyOf, matches, features, apart };
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof Browser === 'undefined' || typeof document === 'undefined' || !document.addEventListener) return api;

  const { el, load, save, hooks } = Browser;
  const meta = load('daw.lib.meta', {}); // id -> { c: colour 1..7, t: [tags] }
  let saved = load('daw.lib.saved', []);
  const of = (item) => meta[item.id] || {};
  function note(item, change) {
    const next = { ...of(item), ...change };
    if (!next.c) delete next.c;
    if (!next.t?.length) delete next.t;
    if (next.c || next.t) meta[item.id] = next; else delete meta[item.id];
    save('daw.lib.meta', meta);
    Browser.draw();
  }
  const searching = (w) => !!(w.q || w.chips?.length || w.key);
  const go = (more) => Browser.go({ section: 'All', group: '', ...more });

  // ------------------------------------------------------------------ alike
  const heard = new Map(); // id -> features
  let alike = { of: null, list: [], doing: '' };
  async function similar(item) {
    const run = (alike = { of: item.id, list: [], doing: 'Listening…' });
    Browser.go({ section: 'Similar', group: '' });
    const pool = Browser.itemsIn('All').filter((i) => i.audio && !tagsOf(i).includes('loop') && i.section !== 'Presets' && i.section !== 'Sounds');
    // (The worker makes each sound and listens to it; only the numbers come back.)
    const listen = async (i) => {
      if (heard.has(i.id)) return heard.get(i.id);
      let job;
      if (i.recipe) job = { recipe: i.recipe, sr: state.sr || 48000, bpm: grid().bpm };
      else if (i.audio) { const { data, sr } = i.audio(); job = { data: [data[0].slice(0, sr * 4)], sr }; }
      else {
        const ctx = new OfflineAudioContext(1, 1, 48000), b = await ctx.decodeAudioData(await (await i.file()).arrayBuffer());
        job = { data: [b.getChannelData(0).slice(0, b.sampleRate * 4)], sr: b.sampleRate };
      }
      const got = await Browser.ask({ ...job, features: true }).catch(async () => { const { data, sr } = await Browser.sound(i); return features(data, sr); });
      heard.set(i.id, got);
      return got;
    };
    let mine;
    try { mine = await listen(item); } catch (e) { console.error(e); run.doing = "Couldn't listen to that sound."; Browser.draw(); return; }
    let since = performance.now();
    for (let i = 0; i < pool.length; i++) {
      if (alike !== run) return;
      try { await listen(pool[i]); } catch (e) { console.error(e); }
      if (performance.now() - since > 500) {
        run.doing = `Listening to sounds… ${i + 1} of ${pool.length}`;
        if (Browser.where.section === 'Similar') Browser.draw();
        since = performance.now();
      }
    }
    run.list = pool.filter((i) => i.id !== item.id && heard.has(i.id)).map((i) => [apart(mine, heard.get(i.id)), i]).sort((a, b) => a[0] - b[0]).slice(0, 40)
      .map(([, i]) => ({ ...i, group: `Like ${item.name}`, load: (t) => i.load(t) }));
    run.doing = '';
    if (Browser.where.section === 'Similar') Browser.draw();
  }

  // ------------------------------------------------------------------ swapping
  let swapping = false, last = null; // what the last swap put in, so the next one takes its place
  async function swap(item) {
    const track = state.selected, holder = track || state.masterTrack;
    if (item.effect && last?.fx && last.holder.fx.includes(last.fx)) last.holder.fx.splice(last.holder.fx.indexOf(last.fx), 1);
    if (item.channel && track?.instrument === 'Eight drum' && last?.track === track && last.ch !== undefined) {
      track.kit.channels[last.ch] = item.channel();
      notesChanged(track); showChain(); showRoll();
      return;
    }
    const pads = () => (state.selected?.sample?.pads || []).map((p) => p?.data);
    const channels = track?.kit?.channels.length, before = pads();
    const pad = item.sound && last?.track === track && last.pad !== undefined ? last.pad : undefined;
    await Browser.use(item, { track: state.selected, holder, pad });
    const now = state.selected;
    last = { track: now, holder: now || state.masterTrack };
    if (item.effect) last.fx = last.holder.fx[last.holder.fx.length - 1];
    if (item.channel && now?.instrument === 'Eight drum' && now === track && now.kit.channels.length > channels) last.ch = now.kit.channels.length - 1;
    const filled = pad ?? pads().findIndex((d, i) => d && d !== before[i]);
    if (filled >= 0) last.pad = filled;
  }

  // ------------------------------------------------------------------ the menu on a row
  let menu = null;
  const shut = () => { menu?.remove(); menu = null; };
  function openMenu(e, item) {
    e.preventDefault();
    shut();
    const mine = of(item);
    const dot = (n) => el('button', { className: `libDot${mine.c === n ? ' on' : ''}`, title: n ? `Collection ${n}` : 'No colour', textContent: n ? '' : '✕', style: n ? `background:${COLOURS[n - 1]}` : '', onclick: () => { note(item, { c: n }); shut(); } });
    const entry = (text, run) => el('button', { textContent: text, onclick: () => { shut(); run(); } });
    const tag = el('input', { type: 'text', placeholder: 'Add a tag, then Enter' });
    tag.onkeydown = (k) => {
      k.stopPropagation();
      const word = tag.value.trim().replace(/^#/, '').replace(/\s+/g, '-');
      if (k.key === 'Escape') shut();
      if (k.key === 'Enter' && word) { note(item, { t: [...new Set([...(of(item).t || []), word])] }); shut(); }
    };
    menu = el('div', { id: 'libMenu' }, el('div', { className: 'libDots' }, ...[1, 2, 3, 4, 5, 6, 7, 0].map(dot)), tag,
      ...(mine.t || []).map((t) => entry(`Remove #${t}`, () => note(item, { t: mine.t.filter((x) => x !== t) }))),
      ...(item.audio || item.file ? [entry('Similar sounds', () => similar(item))] : []),
      ...(item.section === 'Project' ? [entry('Keep in your library', async () => BrowserPlaces.keepFiles([await Browser.asFile(item)]))] : []),
      ...(item.remove ? [entry('Remove from your library', item.remove)] : []));
    Browser.panel.append(menu);
    const box = Browser.panel.getBoundingClientRect(), zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--zoom')) || 1;
    menu.style.left = `${Math.max(4, Math.min((e.clientX - box.left) / zoom, Browser.panel.offsetWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min((e.clientY - box.top) / zoom, Browser.panel.offsetHeight - menu.offsetHeight - 4))}px`;
  }

  // ------------------------------------------------------------------ in the panel
  hooks.sources.push((where) => {
    if (where === 'Similar') return alike.list;
    if (where.startsWith('Collection:')) return Browser.itemsIn('All').filter((i) => String(of(i).c) === where.slice(11));
    return null;
  });
  hooks.filters.push((items, where) => (searching(where) ? items.filter((i) => matches(i, where, of(i).t)) : items));
  hooks.notes.push((where) => (where.section === 'Similar' && alike.doing ? [el('div', { className: 'libHead', textContent: alike.doing })] : []));
  hooks.rows.push((row, item) => {
    const m = of(item);
    if (m.c) row.prepend(el('i', { className: 'libMark', style: `background:${COLOURS[m.c - 1]}` }));
    row.title += `\nTags: ${[...autoTags(item), ...(m.t || [])].map((t) => `#${t}`).join(' ') || 'none'}. Right-click for collections, tags and more.`;
    row.oncontextmenu = (e) => openMenu(e, item);
  });
  hooks.picks.push((item) => { if (swapping) swap(item); });
  hooks.keys.push((e, picked, typing) => {
    if (typing || e.ctrlKey || e.metaKey || e.altKey || !picked) return false;
    if (/^[0-7]$/.test(e.key)) { note(picked, { c: Number(e.key) }); return true; }
    return false;
  });
  hooks.sides.push((at) => (at !== 'top' ? [] : [
    el('h4', { textContent: 'Collections' }),
    el('div', { className: 'libDots' }, ...COLOURS.map((c, i) => el('button', { className: `libDot${Browser.where.section === `Collection:${i + 1}` ? ' on' : ''}`, title: `Collection ${i + 1} (key ${i + 1} on a picked row puts it here)`, style: `background:${c}`, onclick: () => Browser.go({ section: `Collection:${i + 1}`, group: '' }) }))),
    ...(saved.length ? [el('h4', { textContent: 'Saved searches' }), ...saved.map((s) => el('button', {
      className: 'libSide', textContent: s.name, title: `${s.name} (right-click to remove)`,
      onclick: () => go({ q: s.q, chips: [...s.chips], key: s.key }),
      oncontextmenu: (e) => { e.preventDefault(); saved = saved.filter((x) => x !== s); save('daw.lib.saved', saved); Browser.draw(); },
    }))] : []),
  ]));

  addEventListener('DOMContentLoaded', () => {
    const panel = Browser.panel;
    if (!panel) return;
    document.head.append(el('style', { textContent: `
      .libFind { display: flex; gap: 5px; padding: 5px 6px; border-bottom: 1px solid var(--line); flex: none; }
      .libFind input { flex: 1; min-width: 0; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius-s, 6px); }
      .libChips { padding: 3px 6px 6px; border-bottom: 1px solid var(--line); flex: none; }
      .libChips[hidden] { display: none; }
      .libChips > div { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; margin-top: 3px; }
      .libChips small { color: var(--dim); width: 44px; }
      #library .libChips button { font-size: 12px; padding: 0 6px; }
      .libDots { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px; }
      #library .libDot { width: 17px; height: 17px; padding: 0; border-radius: 50%; font-size: 10px; line-height: 14px; border: 1px solid #0006; }
      #library .libDot.on { outline: 2px solid var(--text); }
      .libMark { width: 8px; height: 8px; border-radius: 50%; flex: none; align-self: center; }
      #libMenu { position: absolute; z-index: 5; display: flex; flex-direction: column; gap: 4px; padding: 7px; width: 210px; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius, 8px); box-shadow: 0 8px 24px #000a; }
      #libMenu input { color: var(--text); background: var(--bg); border: 1px solid var(--line); }
    ` }));
    const box = el('input', { type: 'text', placeholder: 'Search, or #tag (Ctrl+F)', spellcheck: false, autocomplete: 'off' });
    const chips = el('div', { className: 'libChips', hidden: true });
    const filters = el('button', { textContent: 'Filters', title: 'Narrow by type, sound, drum or key', onclick: () => { chips.hidden = !chips.hidden; filters.classList.toggle('on', !chips.hidden); } });
    const keepIt = el('button', { textContent: '★', title: 'Save this search', onclick: () => {
      const w = Browser.where;
      if (!searching(w)) { status('Search for something first.'); return; }
      const name = [w.q, ...(w.chips || []), w.key].filter(Boolean).join(' ');
      saved = [...saved.filter((s) => s.name !== name), { name, q: w.q || '', chips: [...(w.chips || [])], key: w.key || '' }];
      save('daw.lib.saved', saved);
      Browser.draw();
    } });
    const refine = (change) => {
      const w = Browser.where;
      // (A collection or place is searched where it is; anything else, everywhere.)
      if (/^(All|Project|User|Folder:|Collection:)/.test(w.section)) { Object.assign(w, change); Browser.draw(); } else go({ q: w.q, chips: w.chips, key: w.key, ...change });
    };
    box.oninput = () => refine({ q: box.value });
    panel.querySelector('.libTop').after(el('div', { className: 'libFind' }, box, filters, keepIt), chips);
    const chip = (name, label) => {
      const b = el('button', { textContent: label, onclick: () => { const on = Browser.where.chips || []; refine({ chips: on.includes(name) ? on.filter((c) => c !== name) : [...on, name] }); } });
      b.dataset.chip = name;
      return b;
    };
    const cap = (w) => w[0].toUpperCase() + w.slice(1);
    const key = el('select', {}, new Option('Any key', ''), ...NOTES.map((n) => new Option(n, n)));
    key.onchange = () => refine({ key: key.value });
    chips.append(el('div', {}, el('small', { textContent: 'Type' }), chip('loop', 'Loop'), chip('one-shot', 'One shot')),
      el('div', {}, el('small', { textContent: 'Sounds' }), ...SOUND_CHIPS.map((c) => chip(c, cap(c)))),
      el('div', {}, el('small', { textContent: 'Drums' }), ...DRUM_CHIPS.map((c) => chip(c, cap(c)))),
      el('div', {}, el('small', { textContent: 'Key' }), key));
    hooks.redraw.push(() => {
      const w = Browser.where;
      if (document.activeElement !== box) box.value = w.q || '';
      key.value = w.key || '';
      for (const b of chips.querySelectorAll('button')) b.classList.toggle('on', !!w.chips?.includes(b.dataset.chip));
    });
    const hot = el('input', { type: 'checkbox', onchange: () => { swapping = hot.checked; last = null; } });
    panel.querySelector('.libFoot').append(el('label', { title: 'Hot swap: each one you click or arrow to is loaded in place of the one before' }, hot, ' Swap'),
      el('button', { textContent: '≈', title: 'Sounds similar to the picked one', onclick: () => (Browser.picked && (Browser.picked.audio || Browser.picked.file) ? similar(Browser.picked) : status('Pick a sound first.')) }));
    document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) shut(); }, true);
    addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'KeyF' || panel.hidden) return;
      e.preventDefault();
      e.stopPropagation();
      box.focus();
      box.select();
    }, true);
    if (!panel.hidden) Browser.draw();
  });

  return { ...api, similar, swap };
})();
