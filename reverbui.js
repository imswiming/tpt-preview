// The reverb's panel: the six main settings as upright bars, the early reflections and the late
// tail on two pages of knobs, and the mode and presets along the foot. The controls themselves are
// the ones every effect gets (so modulators and automation work on them); they are only moved.
'use strict';

const ReverbUI = (() => {
  const BARS = ['blend', 'preMs', 'decay', 'loCut', 'hiCut', 'depth'];
  const EARLY = ['earlySize', 'earlyShape', 'earlyCross', 'earlySend', 'diffusion', 'space', 'earlyRate', 'earlyDepth'];
  const LATE = ['lateSize', 'lateCross', 'lateRate', 'lateDepth', 'bass', 'bassFreq', 'highMult', 'highFreq', 'width'];
  const SCHEME = 'tpt.reverbScheme';
  const pages = new WeakMap(); // which page each effect was left on

  // The filled part of a bar follows its value, however that is set.
  function fill(input) {
    const paint = () => input.style.setProperty('--fill', `${((input.value - input.min) / (input.max - input.min)) * 100}%`);
    const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(input, 'value', { configurable: true, get() { return own.get.call(this); }, set(v) { own.set.call(this, v); paint(); } });
    input.addEventListener('input', paint);
    paint();
  }

  function controls(body, fx) {
    const keys = Engine.FX.reverb.controls.map((c) => c[0]);
    const rows = [...body.children].filter((e) => e.tagName === 'LABEL');
    const row = (key) => rows[keys.indexOf(key)];
    // (On a page of its own a knob can go by a shorter name.)
    for (const [key, short] of [['earlyRate', 'Mod rate'], ['earlyDepth', 'Mod depth'], ['lateRate', 'Mod rate'], ['lateDepth', 'Mod depth'], ['earlyCross', 'Cross'], ['earlySend', 'Send']]) {
      const first = row(key).firstChild;
      if (first.nodeType === 3) first.textContent = short + (first.textContent.endsWith('〰') ? ' 〰' : '');
    }
    const bars = make('div', { className: 'reverbBars' }, ...BARS.map((key) => {
      const input = row(key).querySelector('input');
      input.classList.add('knobbed'); // (stays a bar: knobs.js leaves it alone)
      fill(input);
      return row(key);
    }));
    const early = make('div', { className: 'reverbPage' }, ...EARLY.map(row)), late = make('div', { className: 'reverbPage' }, ...LATE.map(row));
    const tabs = ['Early', 'Late'].map((name, i) => make('button', { textContent: name, onclick: () => show(i) }));
    const show = (i) => {
      pages.set(fx, i);
      early.hidden = i !== 0;
      late.hidden = i !== 1;
      tabs.forEach((t, n) => { t.className = n === i ? 'on' : ''; });
    };
    show(pages.get(fx) || 0);
    const names = DSP.REVERB_PRESETS.map((p) => p[0]);
    const pick = make('select', { title: 'Presets' });
    pick.add(new Option('Choose…', -1));
    names.forEach((name, i) => pick.add(new Option(name, i)));
    pick.value = names.indexOf(fx.params.preset);
    const use = (i) => {
      const [name, set] = DSP.REVERB_PRESETS[(i + names.length) % names.length];
      Object.assign(fx.params, set, { preset: name });
      audioChanged();
      showChain();
    };
    pick.onchange = () => { if (Number(pick.value) >= 0) use(Number(pick.value)); };
    const at = () => names.indexOf(fx.params.preset);
    const foot = make('div', { className: 'reverbFoot' }, row('mode'),
      make('span', { className: 'presets' }, 'Preset', make('button', { textContent: '◀', title: 'The preset before', onclick: () => use(at() < 0 ? names.length - 1 : at() - 1) }),
        pick, make('button', { textContent: '▶', title: 'The next preset', onclick: () => use(at() + 1) })));
    // The picture of what the effect is doing stays on top.
    const view = [...body.children].find((e) => !rows.includes(e));
    // Two colour schemes: electric blue, and an old brown-and-amber one.
    const scheme = make('button', { textContent: 'Colours', title: 'Electric blue or old school', onclick: () => {
      const old = localStorage.getItem(SCHEME) !== 'old';
      localStorage.setItem(SCHEME, old ? 'old' : '');
      body.classList.toggle('oldSchool', old);
    } });
    body.classList.toggle('oldSchool', localStorage.getItem(SCHEME) === 'old');
    foot.append(scheme);
    body.prepend(...(view ? [view] : []), bars, make('div', { className: 'reverbSide' }, make('div', { className: 'reverbTabs' }, ...tabs), early, late), foot);
  }

  return { controls };
})();
