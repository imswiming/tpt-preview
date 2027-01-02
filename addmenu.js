// The list you add things from: names in columns that wrap (drag the bottom edge to set how tall),
// a search box, and favourites. Used for patch modules and for effects.
//
// AddMenu.open({ x, y, title, kind, groups: [[heading, [[id, name], …]], …], pick(id) }) → { el, close }
(function menuModule(root) {
  const ROW = 22;
  const store = () => { try { return root.localStorage; } catch { return null; } };
  const favourites = (kind) => { try { return JSON.parse(store().getItem(`tpt.fav.${kind}`)) || []; } catch { return []; } };
  function favour(kind, id) {
    const list = favourites(kind), at = list.indexOf(id);
    if (at < 0) list.push(id); else list.splice(at, 1);
    store()?.setItem(`tpt.fav.${kind}`, JSON.stringify(list));
    return list;
  }

  // What is listed: the favourites first, under their own headings, then everything by heading; or what
  // matches the search.
  function listing(groups, favs, query) {
    const q = (query || '').trim().toLowerCase();
    if (q) {
      const found = [];
      for (const [group, list] of groups) {
        for (const [id, name] of list) {
          const low = name.toLowerCase();
          if (low.includes(q) || group.toLowerCase().includes(q)) found.push([low.startsWith(q) ? 0 : low.includes(q) ? 1 : 2, favs.includes(id) ? 0 : 1, { id, name }]);
        }
      }
      found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      return found.length ? found.map((f) => f[2]) : [{ heading: 'Nothing matches' }];
    }
    const headed = (heading, list) => (list.length ? [{ heading }, ...list.map(([id, name]) => ({ id, name }))] : []);
    return [...groups.flatMap(([group, list]) => headed(`★ ${group}`, list.filter(([id]) => favs.includes(id)))),
      ...groups.flatMap(([group, list]) => headed(group, list))];
  }

  let now = null; // the one menu open
  function open({ x, y, title, kind, groups, pick, parent }) {
    now?.close();
    const make = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };
    const columns = make('div', { className: 'columns' }), handle = make('div', { className: 'grow', title: 'Drag up or down to set how tall the columns are' });
    const find = make('input', { type: 'text', className: 'menuFind', placeholder: 'Type to search…', autocomplete: 'off', spellcheck: false });
    const el = make('div', { id: 'patchMenu' }, make('b', { textContent: title }), find, columns, handle);
    (parent || document.body).append(el);
    const away = (e) => { if (!el.contains(e.target)) close(); };
    function close() { el.remove(); window.removeEventListener('pointerdown', away, true); if (now?.el === el) now = null; }
    const tallest = () => innerHeight - 80;
    const wanted = () => Math.min(tallest(), Number(store()?.getItem('tpt.menuHeight')) || 360);
    const keepOn = (left, top) => {
      el.style.left = `${Math.max(4, Math.min(left, innerWidth - el.offsetWidth - 4))}px`;
      el.style.top = `${Math.max(4, Math.min(top, innerHeight - el.offsetHeight - 4))}px`;
    };
    const again = () => keepOn(parseFloat(el.style.left), parseFloat(el.style.top));
    // The list runs down one column and on into the next; a heading never ends a column.
    const lay = (tall) => {
      const rows = Math.max(3, Math.floor(tall / ROW)), favs = favourites(kind), scrolled = columns.scrollLeft;
      let column = null;
      columns.replaceChildren();
      for (const item of listing(groups, favs, find.value)) {
        if (!column || column.children.length >= rows || (item.heading && column.children.length >= rows - 1)) columns.append((column = make('div')));
        if (item.heading) { column.append(make('small', { textContent: item.heading })); continue; }
        const on = favs.includes(item.id);
        const take = make('button', { className: 'pick', textContent: item.name, onclick: () => { close(); pick(item.id); } });
        const star = make('button', { className: `star${on ? ' on' : ''}`, textContent: on ? '★' : '☆', title: on ? 'Take out of favourites' : 'Add to favourites', onclick: () => { favour(kind, item.id); lay(wanted()); again(); } });
        // (A right-click does the same.)
        take.oncontextmenu = (e) => { e.preventDefault(); star.onclick(); };
        column.append(make('div', { className: 'item' }, take, star));
      }
      columns.style.height = `${rows * ROW}px`;
      columns.scrollLeft = scrolled;
    };
    lay(wanted());
    keepOn(x, y);
    find.oninput = () => { lay(wanted()); columns.querySelector('.pick')?.classList.toggle('first', !!find.value.trim()); };
    find.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') columns.querySelector('.pick')?.click();
      if (e.key === 'Escape') close();
    };
    find.focus({ preventScroll: true });
    handle.onpointerdown = (down) => {
      down.preventDefault();
      const from = columns.offsetHeight - down.clientY;
      const move = (ev) => {
        lay(Math.max(3 * ROW, Math.min(tallest(), from + ev.clientY)));
        store()?.setItem('tpt.menuHeight', columns.offsetHeight);
        again();
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    window.addEventListener('pointerdown', away, true);
    now = { el, close };
    return now;
  }

  // The effects' headings. (An effect may name its own with `group`.)
  const FAMILIES = [
    ['EQ and filters', 'graph eq filter multifilter bandsplit harmonics formant'],
    ['Dynamics', 'gain compressor multiband vise sublevel duck limiter maximiser ridgeline spectral clipper transient shifter'],
    ['Drive and colour', 'trash'],
    ['Delay and space', 'delayfx reverb widener'],
    ['Modulation and pitch', 'flanger fshift'],
    ['Resonance and spectral', 'resonator body blockfx unmix'],
    ['Glitch and patches', 'glitch patch map vst'],
  ];
  function effectGroups(FX, skip = []) {
    const groups = new Map(FAMILIES.map(([name]) => [name, []]));
    for (const [type, def] of Object.entries(FX)) {
      if (def.hidden || skip.includes(type)) continue;
      const name = def.group || FAMILIES.find(([, list]) => list.split(' ').includes(type))?.[0] || 'Other';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push([type, def.name]);
    }
    return [...groups].filter(([, list]) => list.length);
  }
  // The button that opens the effects' list.
  function effectButton(text, FX, pick, skip) {
    const button = document.createElement('button');
    button.className = 'addFx';
    button.textContent = text;
    button.onclick = () => {
      const box = button.getBoundingClientRect(), zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      open({ x: box.left / zoom, y: box.bottom / zoom + 2, title: text.replace(/^\+ |…$/g, ''), kind: 'effect', groups: effectGroups(FX, skip), pick });
    };
    return button;
  }

  const api = { close: () => now?.close(), open, effectButton, effectGroups, listing, favourites, favour };
  root.AddMenu = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
