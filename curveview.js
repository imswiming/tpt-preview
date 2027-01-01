// Zooming and panning a drawn curve's time axis, down to fractions of a millisecond. The view is
// kept against the thing being drawn, so it stays put when the panel is remade.
'use strict';

const CurveView = (() => {
  const views = new WeakMap(); // the envelope -> { from, span } in ms; absent: all of it
  const LEAST = 2; // ms across at the closest

  // What is shown: `whole` is how many ms there are to show when not zoomed.
  const of = (key, whole) => views.get(key) || { from: 0, span: whole };

  function zoom(key, whole, factor, about) {
    const now = of(key, whole);
    const at = about === undefined ? now.from + now.span / 2 : about;
    const span = Math.max(Math.min(LEAST, whole / 20), now.span * factor);
    if (span >= whole && factor > 1) { views.delete(key); return; }
    views.set(key, { from: Math.max(0, at - ((at - now.from) / now.span) * span), span });
  }
  function pan(key, whole, ms) {
    const now = of(key, whole);
    views.set(key, { from: Math.max(0, Math.min(Math.max(0, whole - now.span * 0.1), now.from + ms)), span: now.span });
  }

  // The wheel zooms about the pointer; sideways, or with Shift, it pans. `msAt` says the time under a
  // point of the screen.
  function wheel(canvas, key, whole, msAt, repaint) {
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) pan(key, whole(), ((e.deltaX || e.deltaY) / Math.max(1, canvas.clientWidth)) * of(key, whole()).span);
      else zoom(key, whole(), e.deltaY > 0 ? 1.25 : 0.8, msAt(e));
      repaint();
    }, { passive: false });
  }

  function buttons(key, whole, repaint) {
    const button = (textContent, title, act) => Object.assign(document.createElement('button'), { textContent, title, type: 'button', onclick: () => { act(); repaint(); } });
    const row = document.createElement('div');
    row.className = 'curveZoom';
    row.append(
      button('Zoom in', 'Also: the mouse wheel over the graph', () => zoom(key, whole(), 0.5, of(key, whole()).from)),
      button('Zoom out', '', () => zoom(key, whole(), 2, of(key, whole()).from)),
      button('◀', 'Earlier. Also: drag an empty part of the graph', () => pan(key, whole(), -of(key, whole()).span / 4)),
      button('▶', 'Later', () => pan(key, whole(), of(key, whole()).span / 4)),
      button('Fit', 'Show all of it', () => views.delete(key)));
    return row;
  }

  // A round step for the grid lines, and how to write a time at that step.
  function ticks(span) {
    const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 250, 500, 1000, 2000, 5000, 10000].find((s) => span / s <= 8) || 20000;
    const text = (ms) => (step >= 100 ? `${+(ms / 1000).toFixed(2)} s` : `${+ms.toFixed(step < 0.1 ? 2 : 1)} ms`);
    return { step, text };
  }

  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = '.curveZoom { display: flex; gap: 4px; flex: none; } .curveZoom button { font-size: 11px; padding: 0 8px; }';

  return { of, zoom, pan, wheel, buttons, ticks };
})();
