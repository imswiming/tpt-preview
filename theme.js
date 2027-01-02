// The two looks, dark and light. Every colour in the app was written for a dark screen, so they are
// translated here, in one place: the style sheets are rewritten, and canvases are given the
// translated colour when a colour is set. Loaded in the head, before anything is drawn.
'use strict';

const Theme = (() => {
  const KEY = 'tpt.theme';
  // Greys (and dark tinted surfaces) go by lightness: [how light as written, colour to use].
  const RAMPS = {
    dark: [[0, '000000'], [0.06, '0c111a'], [0.09, '121929'], [0.1, '141c2e'], [0.13, '182134'], [0.17, '1d2539'],
      [0.19, '222e46'], [0.22, '29354d'], [0.3, '38445e'], [0.45, '66728e'], [0.62, '919db5'], [0.9, 'e4e9f2'], [1, 'ffffff']],
    light: [[0, 'd3d8e0'], [0.04, 'f7f8fa'], [0.07, 'ffffff'], [0.09, 'f0f2f5'], [0.11, 'eceff3'], [0.135, 'fdfdfe'],
      [0.2, 'ffffff'], [0.22, 'dce0e7'], [0.3, 'c6ccd6'], [0.45, '8d96a5'], [0.62, '596273'], [0.8, '333a47'], [1, '11151c']],
  };
  const EXACT = {
    dark: { '#ff9d2e': '#f29d2c', '#4cc2ff': '#0bbdf2',
      // Arrangement clips (header, body, name, edge): deep navy.
      '#343536': '#22314e', '#222324': '#181e2e', '#d1d2d3': '#d3dbea', '#4b4c4d': '#34425f' },
    light: { '#46c8ff': '#11151c', '#343536': '#cbcbcc', '#222324': '#ebebec', '#d1d2d3': '#2c2c2d', '#4b4c4d': '#a6a6a8', '#ff9d2e': '#ff8a14', '#ffb454': '#ff9a2e', '#4cc2ff': '#1e8fe8', '#4db4ff': '#1e8fe8',
      '#1f5d8f': '#cfe4fa', '#ff9c6b': '#ff8f52', '#ff7a3d': '#ff7a3d', '#ffb347': '#ffb347', '#2b3038': '#e6e9ee', '#2a303a': '#e3e6ec', '#232932': '#e9ecf0' },
  };
  let name = 'dark';
  try { if (localStorage.getItem(KEY) === 'light') name = 'light'; } catch { /* no storage: dark */ }

  const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  function parse(colour) {
    if (colour[0] === '#') {
      let h = colour.slice(1);
      if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
      if ((h.length !== 6 && h.length !== 8) || /[^0-9a-f]/i.test(h)) return null;
      return [...rgb(h), h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
    }
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(colour);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  }
  function ramp(l) {
    const r = RAMPS[name];
    let i = 1;
    while (i < r.length - 1 && r[i][0] < l) i++;
    const [a, ca] = r[i - 1], [b, cb] = r[i], t = Math.max(0, Math.min(1, (l - a) / (b - a)));
    const from = rgb(ca), to = rgb(cb);
    return from.map((v, k) => v + (to[k] - v) * t);
  }
  const done = new Map(); // written colour -> colour to use
  function translate(colour) {
    const c = parse(colour);
    if (!c) return colour;
    const alpha = c[3], hex = `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    if (alpha === 1 && EXACT[name][hex]) return EXACT[name][hex];
    const most = Math.max(c[0], c[1], c[2]), least = Math.min(c[0], c[1], c[2]);
    const l = (most + least) / 510, chroma = (most - least) / 255;
    let out = c.slice(0, 3);
    if (chroma < 0.16 || l < 0.3) {
      out = ramp(l);
      // A tinted surface keeps a little of its tint.
      if (chroma > 0.06 && l < 0.3) {
        const t = name === 'light' ? 0.025 : 0.08;
        out = out.map((v, k) => v * (1 - t) + (((c[k] - least) / (most - least)) * 255) * t);
      }
    } else if (name === 'light') {
      if (EXACT.light[hex]) out = rgb(EXACT.light[hex].slice(1));
      else if (l > 0.46) {
        // Bright colours are deepened, to be read against white.
        const want = 0.44, mid = (most + least) / 2, spread = ((most - least) / 2) * Math.min(1, (1 - Math.abs(2 * want - 1)) / Math.max(0.01, 1 - Math.abs(2 * l - 1)));
        out = out.map((v) => want * 255 + ((v - mid) / Math.max(1, (most - least) / 2)) * spread);
      }
    } else if (EXACT.dark[hex]) out = rgb(EXACT.dark[hex].slice(1));
    const [r, g, b] = out.map((v) => Math.round(Math.max(0, Math.min(255, v))));
    return alpha === 1 ? `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  function map(colour) {
    let out = done.get(colour);
    if (out === undefined) {
      out = translate(colour.trim());
      if (done.size > 4000) done.clear();
      done.set(colour, out);
    }
    return out;
  }

  // Shadows stay as written: a shadow is dark in either look.
  const sheet = (text) => {
    const out = text.replace(/([-\w]+)(\s*:)([^;{}]+)(?=[;}])/g, (all, prop, colon, value) => (prop.includes('shadow') ? all
      : prop + colon + value.replace(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g, map)));
    return name === 'light' ? out.replace(/color-scheme:\s*dark/g, 'color-scheme: light') : out;
  };
  const written = new Map(); // style element -> its text as written
  function restyle(element) {
    if (element.dataset.theme === 'keep') return; // written in its own look's colours
    if (!written.has(element)) written.set(element, element.textContent);
    const text = sheet(written.get(element));
    if (element.textContent !== text) element.textContent = text;
  }

  if (typeof document !== 'undefined') {
    // Pictures that are dark in themselves (the paint synth's spectrograms) keep their own colours.
    const keep = (canvas) => canvas && canvas.classList && (canvas.classList.contains('paintOver') || canvas.classList.contains('paintCanvas') || canvas.dataset.theme === 'keep'
      // A piano keyboard is white and black in either look. (With drum names on it, it follows the look.)
      || (canvas.id === 'rollKeys' && !document.getElementById('rollPanel').classList.contains('named')));
    const proto = CanvasRenderingContext2D.prototype;
    for (const prop of ['fillStyle', 'strokeStyle']) {
      const own = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(proto, prop, {
        ...own,
        set(value) { own.set.call(this, typeof value === 'string' && !keep(this.canvas) ? map(value) : value); },
      });
    }
    const stop = CanvasGradient.prototype.addColorStop;
    CanvasGradient.prototype.addColorStop = function (at, colour) { stop.call(this, at, map(colour)); };
    document.documentElement.dataset.theme = name;
    document.head.querySelectorAll('style').forEach(restyle);
    // Style sheets that scripts add later.
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeName === 'STYLE') restyle(n); })))
      .observe(document.head, { childList: true });
  }

  function set(next) {
    if (next === name) return;
    name = next;
    done.clear();
    try { localStorage.setItem(KEY, name); } catch { /* not kept */ }
    document.documentElement.dataset.theme = name;
    written.forEach((_, element) => restyle(element));
    // Everything drawn is drawn again.
    dispatchEvent(new Event('resize'));
    dispatchEvent(new Event('themechange'));
  }

  // A note's fill: orange, shading along its length.
  function noteFill(g, x, wide) {
    const shade = g.createLinearGradient(x, 0, x + Math.max(2, wide), 0);
    const [from, to] = name === 'light' ? ['#ff7a3d', '#ffb347'] : ['#f9bd3c', '#ee7b24'];
    shade.addColorStop(0, from);
    shade.addColorStop(1, to);
    return shade;
  }

  return { get name() { return name; }, set, map, sheet, noteFill };
})();
if (typeof module !== 'undefined') module.exports = Theme;
