// The resonator bank's graph: the graphic equalizer's controls (double-click to add or remove, drag,
// wheel for Q, every filter shape and steepness, a switch for each node, the chosen node's settings
// beside it, a range that grows when a node is dragged to its edge) with each node a resonator that
// sends a signal of its own. Used by the patch module and by the effects' modulator.
'use strict';

const ResBankUI = (() => {
  const colours = ['#ff7a7a', '#ffb454', '#f2e35c', '#7ee28a', '#4cd6d0', '#6aa8ff', '#b08cff', '#ff8ad0'];
  const node = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
  const open = new WeakMap(); // what is kept while a panel is redrawn, by the key it was made with
  const live = new Set();
  setInterval(() => { for (const el of live) { if (el.isConnected) el.tick(); else if (el.seen) live.delete(el); } }, 33);

  // `get()` the nodes; `set(next, removed)` takes new ones (`removed` is the number of the one taken
  // out, if any); `sound(w)` may give the level in dB at each of w places across, for the backdrop.
  // `sensed()` may give how loud each node has the input just now (0..1); without it the levels
  // handed to `ringing` are shown.
  function editor({ get, set, most, sound, sensed, key, picked }) {
    const kept = (key && open.get(key)) || { picked: 0, big: false, range: 24 };
    if (key) open.set(key, kept);
    let levels = [], drawn = '', drawnAt = 0;
    const responses = new Map(); // a node's settings and the width -> its response in dB across
    function response(b, w) {
      const name = [b.type, b.freq, b.gain, b.q, b.slope, w].join();
      let found = responses.get(name);
      if (found) return found;
      const sr = 192000, sections = DSP.bankSections(b, sr);
      found = new Float32Array(w + 1);
      for (let px = 0; px <= w; px += 1) {
        const om = (2 * Math.PI * F(px)) / sr, c1 = Math.cos(om), s1 = Math.sin(om), c2 = Math.cos(2 * om), s2 = Math.sin(2 * om);
        let db = b.gain || 0;
        for (const [b0, b1, b2, a1, a2] of sections) db += 20 * Math.log10((Math.hypot(b0 + b1 * c1 + b2 * c2, b1 * s1 + b2 * s2) + 1e-12) / (Math.hypot(1 + a1 * c1 + a2 * c2, a1 * s1 + a2 * s2) + 1e-12));
        found[px] = db;
      }
      if (responses.size > 40) responses.clear();
      responses.set(name, found);
      return found;
    }
    const canvas = node('canvas', { className: 'eqDraw', title: 'Drag a resonator. Wheel: its Q. Double-click: add or remove one' });
    const panel = node('div', { className: 'bankNode' });
    const large = node('button', { textContent: 'Large view', onclick: () => { kept.big = !kept.big; size(); draw(); } });
    const root = node('div', { className: 'bankEditor' }, node('div', { className: 'bankGraph' }, canvas, large), panel);
    const size = () => { canvas.width = kept.big ? 640 : 300; canvas.height = kept.big ? 300 : 150; large.className = kept.big ? 'on' : ''; };
    const X = (f) => (Math.log(f / 20) / Math.log(1000)) * canvas.width, F = (x) => 20 * 1000 ** Math.max(0, Math.min(1, x / canvas.width));
    const Y = (db) => canvas.height / 2 - (db / (kept.range + 3)) * (canvas.height / 2);
    const DB = (y) => ((canvas.height / 2 - y) / (canvas.height / 2)) * (kept.range + 3);
    const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const alter = (more) => { set(get().map((b, n) => (n === kept.picked ? { ...b, ...more } : b))); draw(); };
    const drop = (n) => { set(get().filter((_, j) => j !== n), n); kept.picked = Math.max(0, n - 1); fill(); draw(); };

    function draw() {
      root.seen = root.seen || root.isConnected;
      const g = canvas.getContext('2d'), list = get(), w = canvas.width, h = canvas.height;
      if (sensed) levels = sensed() || [];
      drawn = state3(list);
      drawnAt = performance.now();
      g.fillStyle = '#15181d';
      g.fillRect(0, 0, w, h);
      const heard = sound && sound(w);
      if (heard) {
        g.fillStyle = 'rgba(152, 160, 171, .18)'; // (as behind the graphic equalizer)
        g.beginPath();
        g.moveTo(0, h);
        heard.forEach((db, x) => g.lineTo(x, Math.min(h, ((6 - db) / 96) * h)));
        g.lineTo(w, h);
        g.fill();
      }
      g.fillStyle = '#2a303a';
      for (const f of [100, 1000, 10000]) g.fillRect(X(f), 0, 1, h);
      for (let db = -kept.range + 12; db < kept.range; db += 12) g.fillRect(0, Y(db), w, 1);
      list.forEach((b, n) => {
        const across = response(b, w);
        g.strokeStyle = b.on === false ? '#555' : colours[n % 8];
        g.globalAlpha = n === kept.picked ? 1 : 0.5;
        g.lineWidth = n === kept.picked ? 2 : 1;
        g.beginPath();
        for (let px = 0; px <= w; px += 1) { if (px) g.lineTo(px, Y(across[px])); else g.moveTo(px, Y(across[px])); }
        g.stroke();
      });
      g.globalAlpha = 1;
      // What the nodes are sensing at this moment, drawn the way the graphic equalizer draws what its
      // spectral bands are doing: a yellow curve filled from the middle line. Each node lifts it by
      // its level (the top of the graph is full), over the frequencies it listens to.
      const now = list.map((b, n) => (b.on === false ? 0 : Math.min(1, levels[n] || 0)));
      if (now.some((v) => v > 0.001)) {
        const lift = new Float32Array(w + 1);
        list.forEach((b, n) => {
          if (!now[n]) return;
          const across = response(b, w);
          let top = -Infinity;
          for (const db of across) top = Math.max(top, db);
          for (let px = 0; px <= w; px += 1) lift[px] = Math.max(lift[px], now[n] * 10 ** ((across[px] - top) / 20));
        });
        const y = (px) => Y(0) - lift[px] * (Y(0) - 3);
        g.beginPath();
        g.moveTo(0, Y(0));
        for (let px = 0; px <= w; px += 1) g.lineTo(px, y(px));
        g.lineTo(w, Y(0));
        g.fillStyle = 'rgba(255, 205, 40, .22)';
        g.fill();
        g.beginPath();
        for (let px = 0; px <= w; px += 1) { if (px) g.lineTo(px, y(px)); else g.moveTo(px, y(px)); }
        g.strokeStyle = '#ffcd28';
        g.lineWidth = 2;
        g.stroke();
      }
      g.lineWidth = 1.5;
      list.forEach((b, n) => {
        const x = X(b.freq), y = Y(b.gain || 0), colour = b.on === false ? '#555' : colours[n % 8];
        // How hard it is ringing just now, as a ring round it.
        if (levels[n] > 0.01) { g.strokeStyle = colour; g.beginPath(); g.arc(x, y, 7 + 14 * Math.min(1, levels[n]), 0, 2 * Math.PI); g.stroke(); }
        g.fillStyle = colour;
        g.beginPath();
        g.arc(x, y, 6, 0, 2 * Math.PI);
        g.fill();
        if (n === kept.picked) { g.strokeStyle = '#fff'; g.stroke(); }
        g.fillStyle = '#c9d1da';
        g.font = '9px system-ui';
        g.fillText(now[n] > 0.001 ? `${n + 1}: ${Math.round(now[n] * 100)}%` : String(n + 1), x + 8, y - 6);
      });
      const b = list[kept.picked];
      if (b) { g.fillStyle = '#8b95a3'; g.font = '10px system-ui'; g.fillText(`${kept.picked + 1}: ${Math.round(b.freq)} Hz, ${(b.gain || 0).toFixed(1)} dB, Q ${(b.q || 1).toFixed(2)}`, 6, 12); }
    }

    // What the picture depends on, to leave it alone while nothing moves.
    const state3 = (list) => JSON.stringify([list, kept.picked, kept.range, canvas.width, levels.map((v) => Math.round(v * 200)), typeof position === 'function' ? position() : 0]);
    function tick() {
      const box = canvas.getBoundingClientRect();
      if (document.hidden || !box.width || box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) { root.seen = true; return; }
      if (sensed) levels = sensed() || [];
      // (The sound behind can be remade with nothing else changing, so now and then regardless.)
      if (performance.now() - drawnAt < 250 && state3(get()) === drawn) return;
      draw();
    }

    // The chosen node's settings.
    function fill() {
      // (Telling of another node redraws the whole panel, so it waits until the press is over: done
      // while dragging, the graph under the pointer was taken away and the node flew off it.)
      if (picked && root.isConnected && !kept.pressing) setTimeout(() => picked(kept.picked), 0);
      const b = get()[kept.picked];
      if (!b) { panel.replaceChildren(node('small', { textContent: 'Double-click the graph to add a resonator.' })); return; }
      const pick = (value, entries, change) => {
        const list = node('select');
        for (const [v, text] of entries) list.add(new Option(text, v));
        list.value = value;
        list.onchange = () => change(list.value);
        return list;
      };
      // (Sliders run 0..1 and are turned into the setting, so frequency and Q move by ratio.)
      const dial = (label, now, lo, hi, log, text, change) => {
        const out = node('output', { textContent: text(now) });
        const input = node('input', { type: 'range', min: 0, max: 1, step: 0.001, value: log ? Math.log(now / lo) / Math.log(hi / lo) : (now - lo) / (hi - lo) });
        const home = { Freq: [150, 500, 1600, 5000][kept.picked], Level: 0, Q: 8 }[label];
        if (home !== undefined) input.knobDefault = log ? Math.log(home / lo) / Math.log(hi / lo) : (home - lo) / (hi - lo);
        input.oninput = () => { const t = Number(input.value), v = log ? lo * (hi / lo) ** t : lo + (hi - lo) * t; out.textContent = text(v); change(v); };
        return node('label', {}, label, input, out);
      };
      const shapes = [...document.getElementById('bandType').options].filter((o) => o.value !== 'full').map((o) => [o.value, o.textContent]);
      const on = node('input', { type: 'checkbox', checked: b.on !== false, onchange() { alter({ on: this.checked }); } });
      panel.replaceChildren(
        node('label', {}, on, `Resonator ${kept.picked + 1}`),
        node('label', {}, 'Shape ', pick(b.type, shapes, (v) => alter({ type: v }))),
        node('label', {}, 'Steepness ', pick(b.slope || 12, [6, 12, 24, 48, 96].map((v) => [v, `${v} dB/oct`]), (v) => alter({ slope: Number(v) }))),
        dial('Freq', b.freq, 20, 20000, true, (v) => `${Math.round(v)} Hz`, (v) => alter({ freq: v })),
        dial('Level', b.gain || 0, -48, 48, false, (v) => `${v.toFixed(1)} dB`, (v) => alter({ gain: v })),
        dial('Q', b.q || 1, 0.1, 1000, true, (v) => v.toFixed(2), (v) => alter({ q: v })),
        node('button', { textContent: 'Delete', onclick: () => drop(kept.picked) }));
    }

    const point = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * canvas.width, ((e.clientY - r.top) / r.height) * canvas.height]; };
    const near = (e) => { const [x, y] = point(e); return get().findIndex((b) => Math.hypot(X(b.freq) - x, Y(b.gain || 0) - y) < 10); };
    canvas.onpointerdown = (down) => {
      if (down.button) return;
      down.preventDefault();
      down.stopPropagation();
      const n = near(down), [x, y] = point(down);
      if (down.detail >= 2) {
        if (n >= 0) return drop(n);
        if (get().length >= most) return;
        const freq = F(x), type = freq < 40 ? 'lowcut' : freq < 120 ? 'lowshelf' : freq > 14000 ? 'highcut' : freq > 7000 ? 'highshelf' : 'bell';
        kept.picked = get().length;
        set([...get(), { type, freq, gain: clip(DB(y), -48, 48), q: type === 'bell' ? 8 : 0.71, slope: 12, on: true }]);
        fill();
        return draw();
      }
      if (n < 0) return;
      kept.picked = n;
      kept.pressing = true;
      fill();
      draw();
      let dragging = false;
      const move = (e) => {
        const [px, py] = point(e);
        // (A click that wavers is not a drag, and a graph no longer on the page says nothing.)
        dragging = dragging || Math.hypot(px - x, py - y) > 3;
        if (!dragging || !canvas.isConnected) return;
        // At the top or bottom edge the graph takes in another 12 dB.
        if ((py < 4 || py > canvas.height - 4) && kept.range < 48 && performance.now() - (kept.widened || 0) > 400) { kept.range += 12; kept.widened = performance.now(); }
        alter({ freq: F(px), gain: clip(DB(py), -48, 48) });
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        kept.pressing = false;
        fill();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    canvas.onwheel = (e) => {
      if (e.ctrlKey) return;
      const n = near(e);
      if (n < 0) return;
      e.preventDefault();
      e.stopPropagation();
      kept.picked = n;
      alter({ q: clip(get()[n].q * (e.deltaY > 0 ? 0.87 : 1.15), 0.1, 1000) });
      fill();
    };
    root.onpointerdown = (e) => e.stopPropagation();
    root.draw = draw;
    root.tick = tick;
    root.ringing = (values) => { levels = values; };
    size();
    fill();
    draw();
    live.add(root);
    return root;
  }
  return { editor };
})();
