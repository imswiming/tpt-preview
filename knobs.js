// Every number box and slider is shown as a knob. The input itself stays, hidden: it still holds the
// value and hears the same "input" and "change" events. Double-clicking a knob brings a number box up
// to type in; on a slider's knob it does what double-clicking the slider did.
// The timeline's scroll bar stays a bar.
'use strict';

(() => {
  document.head.append(Object.assign(document.createElement('style'), { textContent: `
    .knob { display: inline-flex; align-items: center; gap: 5px; cursor: ns-resize; touch-action: none; user-select: none; vertical-align: middle; }
    .knob svg { width: 28px; height: 28px; flex: none; overflow: visible; }
    .knob .modRange { stroke: #4cc2ff; stroke-width: 2; opacity: .85; fill: none; }
    .knob .modNow { fill: #fff; stroke: #4cc2ff; stroke-width: 1.5; }
    .knob svg path { fill: none; stroke-width: 3.5; stroke-linecap: round; }
    .knob .rail { stroke: #454c58; }
    .knob .turned { stroke: #ff9d2e; }
    .knob line { stroke: #e8eaee; stroke-width: 2.5; stroke-linecap: round; }
    .knob b:empty { display: none; }
    .knob b { min-width: 3.4em; font-weight: normal; font-variant-numeric: tabular-nums; text-align: left; }
    .knob.off { opacity: .4; cursor: default; }
    .knob:focus-visible { outline: 1px solid #ff9d2e; outline-offset: 2px; border-radius: 4px; }
    input.knobbed:not(.typing) { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
    .knob[hidden] { display: none; }
  ` }));

  const SWEEP = 135; // degrees either side of straight up
  window.KnobGeometry = { SWEEP };
  const point = (deg, r) => [14 + r * Math.sin((deg * Math.PI) / 180), 14 - r * Math.cos((deg * Math.PI) / 180)];
  const arc = (from, to) => {
    const [a, b] = [point(from, 11), point(to, 11)];
    return `M ${a[0]} ${a[1]} A 11 11 0 ${to - from > 180 ? 1 : 0} 1 ${b[0]} ${b[1]}`;
  };

  function knob(input) {
    if (!input.parentNode) return;
    const slider = input.type === 'range';
    input.classList.add('knobbed');
    input.tabIndex = -1;
    const dial = document.createElement('span');
    dial.className = 'knob';
    dial.tabIndex = 0;
    dial.setAttribute('role', 'slider');
    // Where double-click puts it back to: what its maker says (`knobDefault`, in the input's own
    // numbers), else what the page's markup started it at.
    const home = () => input.knobDefault ?? input.getAttribute('value') ?? undefined;
    const typing = slider ? '' : home() === undefined ? ' Double-click to type.' : ' Shift+double-click to type.';
    dial.title = input.title || `Drag up or down (Shift for fine). Wheel.${home() === undefined ? '' : ' Double-click to reset.'}${typing}`;
    dial.innerHTML = `<svg viewBox="0 0 28 28"><path class="rail" d="${arc(-SWEEP, SWEEP)}"/><path class="turned"/><line/></svg><b></b>`;
    const [, turned] = dial.querySelectorAll('path'), line = dial.querySelector('line'), shown = dial.querySelector('b');
    input.before(dial);

    const range = () => {
      const lo = input.min === '' ? (slider ? 0 : -100) : Number(input.min), hi = input.max === '' ? 100 : Number(input.max);
      // Frequencies and the like feel right by ratio; times that start at nothing, by the square.
      const log = lo > 0 && hi / lo >= 50;
      const bend = !log && lo === 0 && hi >= 100 ? 2 : 1;
      return {
        lo, hi,
        at: (v) => (log ? Math.log(v / lo) / Math.log(hi / lo) : Math.max(0, (v - lo) / (hi - lo)) ** (1 / bend)),
        value: (t) => (log ? lo * (hi / lo) ** t : lo + (hi - lo) * t ** bend),
      };
    };
    const tidy = (v) => {
      const { lo, hi } = range();
      if (input.step === 'any') return Math.max(lo, Math.min(hi, Number(v.toPrecision(4))));
      // Sliders step from their lowest value, by 1 unless they say otherwise.
      const step = Number(input.step) || (slider ? 1 : hi - lo > 100 ? 1 : 0.01);
      const places = (String(step).split('.')[1] || '').length;
      return Number(Math.max(lo, Math.min(hi, Math.round(v / step) * step)).toFixed(places));
    };
    const show = () => {
      const { at, lo, hi } = range(), v = Number(input.value) || 0;
      const deg = -SWEEP + 2 * SWEEP * Math.max(0, Math.min(1, at(Math.max(lo, Math.min(hi, v)))));
      // A range either side of nothing fills from the middle.
      const zero = lo < 0 && hi > 0 ? -SWEEP + 2 * SWEEP * at(0) : -SWEEP;
      turned.setAttribute('d', Math.abs(deg - zero) < 0.5 ? '' : arc(Math.min(zero, deg), Math.max(zero, deg)));
      const [a, b] = [point(deg, 3), point(deg, 9)];
      line.setAttribute('x1', a[0]); line.setAttribute('y1', a[1]); line.setAttribute('x2', b[0]); line.setAttribute('y2', b[1]);
      // Sliders have their own readout beside them. `data-inf`: the top of the range means without end.
      shown.textContent = slider ? '' : input.dataset.inf !== undefined && v >= hi ? '∞' : input.value;
      dial.classList.toggle('off', input.disabled);
      dial.setAttribute('aria-valuenow', input.value);
      dial.setAttribute('aria-label', input.closest('label')?.textContent.trim() || input.id);
    };
    // Where a value sits on the dial, for the rings that show a modulator moving it.
    input.knobAngle = (v) => { const { at, lo, hi } = range(); return -SWEEP + 2 * SWEEP * Math.max(0, Math.min(1, at(Math.max(lo, Math.min(hi, v))))); };
    // The page sets values itself; the knob has to follow.
    const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(input, 'value', {
      configurable: true,
      get() { return own.get.call(this); },
      set(v) { own.set.call(this, v); show(); },
    });
    new MutationObserver(show).observe(input, { attributes: true, attributeFilter: ['disabled', 'min', 'max'] });
    input.addEventListener('input', show);
    input.addEventListener('change', show);

    const tell = (type) => input.dispatchEvent(new Event(type, { bubbles: true }));
    const set = (v) => {
      const next = String(tidy(v));
      if (next === input.value) return false;
      input.value = next;
      tell('input');
      return true;
    };
    // Where the page says a change can be made while the knob turns (`data-live`, and the
    // equalizer's band), it hears of it as it goes; other things wait for release.
    const atOnce = () => input.dataset.live !== undefined || !!input.closest('#bandControls');

    dial.addEventListener('pointerdown', (down) => {
      if (input.disabled || down.button !== 0) return;
      down.preventDefault();
      dial.focus();
      dial.setPointerCapture(down.pointerId);
      let at = range().at(Number(input.value) || 0), y = down.clientY, changed = false, told = 0;
      const move = (e) => {
        at = Math.max(0, Math.min(1, at + (y - e.clientY) / (e.shiftKey ? 1600 : 200)));
        y = e.clientY;
        if (!set(range().value(at))) return;
        changed = true;
        if (atOnce() && performance.now() - told > 80) { told = performance.now(); tell('change'); }
      };
      const end = () => {
        dial.removeEventListener('pointermove', move);
        dial.removeEventListener('pointerup', end);
        dial.removeEventListener('pointercancel', end);
        if (changed) tell('change');
      };
      dial.addEventListener('pointermove', move);
      dial.addEventListener('pointerup', end);
      dial.addEventListener('pointercancel', end);
    });
    let settle = 0;
    const nudge = (by) => {
      const { at, value } = range(), now = Number(input.value) || 0;
      let next = value(Math.max(0, Math.min(1, at(now) + by)));
      if (tidy(next) === now) next = now + Math.sign(by) * (Number(input.step) || 1); // always at least one step
      if (!set(next)) return;
      clearTimeout(settle);
      settle = setTimeout(() => tell('change'), 250);
    };
    dial.addEventListener('wheel', (e) => {
      if (input.disabled || e.ctrlKey) return;
      e.preventDefault();
      nudge((e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.002 : 0.02));
    }, { passive: false });
    dial.addEventListener('keydown', (e) => {
      const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
      if (!way || input.disabled) return;
      e.preventDefault();
      nudge(way * (e.shiftKey ? 0.002 : 0.02));
    });
    // Exactly the default, not the nearest step to it (a frequency's steps are by ratio).
    const reset = (to) => {
      const step = input.getAttribute('step');
      input.step = 'any';
      input.value = String(to);
      tell('input');
      tell('change');
      if (step === null) input.removeAttribute('step'); else input.setAttribute('step', step);
      show();
    };
    // A click on the knob must not be passed on to the hidden box by its label.
    dial.addEventListener('click', (e) => e.preventDefault());
    dial.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (input.disabled) return;
      // (A knob with a reset of its own keeps it; Shift types a number rather than resetting.)
      if (slider && input.ondblclick) return input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      if (home() !== undefined && !(e.shiftKey && !slider)) return reset(home());
      if (slider) return input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      input.classList.add('typing');
      dial.hidden = true;
      input.focus();
      input.select();
    });
    const back = () => { input.classList.remove('typing'); dial.hidden = false; show(); };
    input.addEventListener('blur', back);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') input.blur(); });
    show();
  }

  const WANTED = 'input[type=number]:not(.knobbed):not([data-plain]), input[type=range]:not(.knobbed):not(#scroll):not(.waveScroll)';
  const fit = (root) => root.querySelectorAll?.(WANTED).forEach(knob);
  fit(document);
  // Devices are made and remade as chains change.
  new MutationObserver((changes) => {
    for (const change of changes) for (const node of change.addedNodes) {
      if (node.matches?.(WANTED)) knob(node);
      else fit(node);
    }
  }).observe(document.body, { childList: true, subtree: true });
})();
