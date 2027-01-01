// The page is drawn at 90%, as a browser zoomed to 90% would draw it. A page scaled this way is told
// where the mouse is, and where things are, in the screen's units while it lays itself out in its
// own; they are put back into the page's own units here, so that the rest of the code need not know.
'use strict';

// A press says nothing of how many came before it (`detail` is 0 on a pointerdown), so a second
// quick one in the same place is marked here: the graphs take that as a double-click.
(() => {
  let last = null;
  window.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const twice = !!last && !last.twice && e.timeStamp - last.time < 400 && Math.hypot(e.screenX - last.x, e.screenY - last.y) < 8;
    last = { time: e.timeStamp, x: e.screenX, y: e.screenY, twice };
    Object.defineProperty(e, 'detail', { value: twice ? 2 : 1 });
  }, true);
})();

(() => {
  const Z = 0.9, root = document.documentElement;
  root.style.zoom = Z;
  root.style.setProperty('--zoom', Z); // (heights and widths given as parts of the window divide by it)
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;width:100px;height:1px';
  root.append(probe);
  const scaled = Math.abs(probe.getBoundingClientRect().width - 100 * Z) < 1;
  probe.remove();
  if (!scaled) return; // (an older browser already answers in the page's own units)
  const divide = (proto, ...names) => {
    for (const name of names) {
      const own = Object.getOwnPropertyDescriptor(proto, name);
      if (own?.get) Object.defineProperty(proto, name, { configurable: true, enumerable: own.enumerable, get() { return own.get.call(this) / Z; } });
    }
  };
  divide(MouseEvent.prototype, 'clientX', 'clientY', 'pageX', 'pageY', 'offsetX', 'offsetY', 'x', 'y');
  const own = (rect) => new DOMRect(rect.x / Z, rect.y / Z, rect.width / Z, rect.height / Z);
  const bound = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () { return own(bound.call(this)); };
  for (const name of ['elementFromPoint', 'elementsFromPoint']) {
    const find = Document.prototype[name];
    Document.prototype[name] = function (x, y) { return find.call(this, x * Z, y * Z); };
  }
  for (const name of ['innerWidth', 'innerHeight']) {
    const real = Object.getOwnPropertyDescriptor(window, name);
    if (real?.get) Object.defineProperty(window, name, { configurable: true, get: () => real.get.call(window) / Z });
  }
})();
