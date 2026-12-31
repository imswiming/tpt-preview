'use strict';
// The controls for how far something moves a knob, the same wherever it is done (a patch's cables,
// macro knobs and XY pads, and the modulators of effects and instruments): the signal's own window
// with Auto and Shift, the knob's two ends typed or dragged as two circles, Auto scale and Invert.
//   c        { min, max, log, text(v) } the knob
//   range    { lo, hi (travel, 0..1), inv, from: [low, high] of the signal, auto } changed in place
//   usual    the signal window where none is set
//   keep()   stores `range`
//   reach()  the signal's furthest span if it can be worked out, measured() what it does: or null
//   knob     false leaves out the knob's ends (where it has no travel of its own, as loudness)
const RangeUI = (() => {
  function controls({ c, range, usual = [0, 1], keep, reach, measured, knob = true, valueAt, travelOf }) {
    const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
    const value = valueAt || ((t) => (c.log ? c.min * (c.max / c.min) ** t : c.min + (c.max - c.min) * t));
    const travel = travelOf || ((v) => Math.max(0, Math.min(1, c.log ? Math.log(Math.max(c.min, v) / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min || 1))));
    const round = (span) => span.map((v) => Number(v.toPrecision(4)));
    const line = el('div', { className: 'dualRange' }), filled = el('i'), low = el('b'), high = el('b'), shown = el('output');
    // The same two ends typed, in the knob's own units. The higher one first turns the movement round.
    const knobEnds = [0, 1].map((i) => el('input', { type: 'text', inputMode: 'decimal', className: 'inputEnd', title: `The knob's ${i ? 'highest' : 'lowest'} value, from ${c.text(c.min)} to ${c.text(c.max)}` }));
    line.append(filled, low, high);
    const paint = () => {
      low.style.left = `${range.lo * 100}%`;
      high.style.left = `${range.hi * 100}%`;
      filled.style.left = `${range.lo * 100}%`;
      filled.style.width = `${(range.hi - range.lo) * 100}%`;
      shown.textContent = `${c.text(value(range.lo))} to ${c.text(value(range.hi))}${range.inv ? ' (inverted)' : ''}`;
      knobEnds.forEach((box, i) => { box.value = Number(value(i ? range.hi : range.lo).toPrecision(4)); });
    };
    let set = [range.lo, range.hi];
    const store = () => {
      if (set[0] !== range.lo || set[1] !== range.hi) delete range.raw;
      set = [range.lo, range.hi];
      keep();
      paint();
    };
    const drag = (e, move, done) => {
      e.preventDefault();
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); done?.(); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    line.onpointerdown = (e) => {
      const box = line.getBoundingClientRect(), where = (ev) => Math.max(0, Math.min(1, (ev.clientX - box.left) / box.width));
      const t = where(e), end = Math.abs(t - range.lo) < Math.abs(t - range.hi) || (range.lo === range.hi && t < range.lo) ? 'lo' : 'hi';
      const move = (ev) => {
        const v = where(ev);
        range[end] = end === 'lo' ? Math.min(v, range.hi) : Math.max(v, range.lo);
        store();
      };
      drag(e, move);
      move(e);
    };
    const invert = el('button', { textContent: 'Invert', title: 'The signal moves the knob the other way', className: range.inv ? 'on' : '', onclick: () => { range.inv = !range.inv; invert.className = range.inv ? 'on' : ''; store(); } });
    knobEnds.forEach((box) => {
      box.onchange = () => {
        const typed = knobEnds.map((b) => (b.value.trim() === '' ? NaN : Number(b.value)));
        if (!typed.every(Number.isFinite)) return paint();
        const [a, b] = typed.map(travel);
        if (a > b) { range.inv = !range.inv; invert.className = range.inv ? 'on' : ''; }
        Object.assign(range, { lo: Math.min(a, b), hi: Math.max(a, b) });
        store();
      };
      box.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') box.blur(); };
    });
    // What the signal's own low and high are: it is stretched from those onto the range on the slider.
    const boxes = [0, 1].map((i) => el('input', { type: 'text', inputMode: 'decimal', className: 'inputEnd', title: i ? 'The signal value that takes the knob to the top of the range' : 'The signal value that takes the knob to the bottom of the range', value: (range.from || usual)[i] }));
    const follows = el('button', { textContent: 'Auto', title: 'While this is on, the signal’s lowest and highest are worked out again whenever they change, and scaled onto the knob’s range', className: range.auto ? 'on' : '' });
    const takes = (from, following) => {
      if (!following) { delete range.auto; follows.className = ''; }
      range.from = from;
      boxes.forEach((box, i) => { box.value = (from || usual)[i]; });
      store();
    };
    follows.onclick = () => {
      if (range.auto) { delete range.auto; follows.className = ''; return store(); }
      const span = reach?.() || measured();
      if (!span) return;
      range.auto = true;
      follows.className = 'on';
      takes(round(span), true);
    };
    boxes.forEach((box) => {
      box.onchange = () => {
        const from = boxes.map((b) => Number(b.value));
        if (from.every(Number.isFinite) && boxes.every((b) => b.value.trim() !== '') && from[0] !== from[1]) takes(from);
        else takes(range.from);
      };
      box.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') box.blur(); };
    });
    // Both ends at once: the signal's own lowest and highest, onto the whole of the knob.
    const scale = el('button', { textContent: 'Auto scale', title: 'Stretch the signal over the whole of the knob, and keep it so (turns Auto on)', onclick: () => {
      const span = measured();
      if (!span) return;
      if (knob) Object.assign(range, { lo: 0, hi: 1 });
      range.auto = true;
      follows.className = 'on';
      takes(round(span), true);
    } });
    // Slides the signal's window up or down without changing its width: dragged left or right, and
    // back to the middle when let go, so there is no end to how far it goes.
    const grip = el('b'), shift = el('div', { className: 'shiftRange', title: 'Drag left or right to shift the input range' }, grip);
    shift.onpointerdown = (e) => {
      const x = e.clientX, wide = shift.getBoundingClientRect().width, began = (range.from || usual).slice(), span = began[1] - began[0];
      drag(e, (ev) => {
        const by = (ev.clientX - x) / wide;
        grip.style.left = `${Math.max(0, Math.min(1, 0.5 + by)) * 100}%`;
        takes(began.map((v) => Number((v + by * 2 * span).toPrecision(5))));
      }, () => { grip.style.left = '50%'; });
    };
    paint();
    const signal = el('span', { className: 'inputSpan' }, 'Signal from', boxes[0], 'to', boxes[1], follows, 'Shift', shift);
    if (!knob) return [signal, scale, invert];
    return [signal, el('span', { className: 'inputSpan' }, 'Knob from', knobEnds[0], 'to', knobEnds[1]),
      el('small', { textContent: c.text(c.min) }), line, el('small', { textContent: c.text(c.max) }), shown, scale, invert];
  }
  return { controls };
})();
