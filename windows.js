// Floating windows. The editors that used to take over the whole page (drum machine, synths, paint,
// effect screens, spectrum, chain map, the large equalizer) stand in windows of their own, and any
// device can be opened in one, as a plug-in would be. The panels are left as they are: a frame with
// a title bar and edges is drawn round each one and its place and size are set from here.
'use strict';

const FloatWin = (() => {
  const BAR = 28, MOST_Z = 60, STORE = 'daw-windows';
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } })();
  const keep = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (e) { /* not remembered */ } };
  const live = new Map(); // key -> { spec, el, frame, sized }
  const specs = new Map(); // key -> spec
  let order = [], active = null, queued = false, held = false;

  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const everyTrack = () => [...state.tracks, state.masterTrack];
  const trackOf = (fx) => everyTrack().find((t) => t.fx.includes(fx));
  const there = (t) => !!t && (t === state.masterTrack || state.tracks.includes(t));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ------------------------------------------------------------ place and size
  function startRect(kind, spec) {
    const vw = innerWidth, vh = innerHeight;
    const head = document.querySelector('header');
    const top = head ? head.getBoundingClientRect().bottom + 6 : 50;
    const old = saved[kind];
    const w = old?.w ?? Math.min(vw - 60, spec.w || 1180), h = old?.h ?? Math.min(vh - top - 20, spec.h || 620);
    const step = [...live.values()].length * 26;
    return { x: old?.x ?? (vw - w) / 2 + step, y: old?.y ?? top + step, w, h, max: !!old?.max };
  }

  const PROPS = ['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'margin', 'min-width', 'min-height', 'max-width', 'max-height', 'z-index', 'box-sizing', 'border-radius', 'transform'];
  const strip = (el) => { for (const p of PROPS) el.style.removeProperty(p); el.classList.remove('fwBody'); };

  function apply(win) {
    const vw = innerWidth, vh = innerHeight, r = win.rect;
    const w = r.max ? vw : clamp(r.w, Math.min(360, vw), vw);
    const h = r.max ? vh : clamp(r.h, Math.min(180, vh), vh);
    const x = r.max ? 0 : clamp(r.x, 0, vw - w), y = r.max ? 0 : clamp(r.y, 0, vh - h);
    const z = MOST_Z + Math.max(0, order.indexOf(win.key));
    const css = { position: 'fixed', left: `${x}px`, top: `${y + BAR}px`, right: 'auto', bottom: 'auto', width: `${w}px`, height: `${h - BAR}px`, margin: '0', 'min-width': '0', 'min-height': '0', 'max-width': 'none', 'max-height': 'none', 'z-index': String(z), 'box-sizing': 'border-box', 'border-radius': '0', transform: 'none' };
    for (const [p, v] of Object.entries(css)) if (win.el.style.getPropertyValue(p) !== v) win.el.style.setProperty(p, v, 'important');
    if (!win.el.classList.contains('fwBody')) win.el.classList.add('fwBody');
    Object.assign(win.frame.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, zIndex: z });
    win.frame.classList.toggle('max', r.max);
    win.frame.classList.toggle('front', win.key === active);
    const title = win.spec.title();
    if (win.name.textContent !== title) win.name.textContent = title;
    win.now = { x, y, w, h };
    const sized = `${Math.round(w)}x${Math.round(h)}`;
    // (Pictures are drawn at the size they are shown: tell them it changed.)
    if (win.sized !== sized) { win.sized = sized; resized(); }
  }

  let telling = false;
  function resized() {
    if (telling) return;
    telling = true;
    requestAnimationFrame(() => { telling = false; window.dispatchEvent(new Event('resize')); });
  }

  // ------------------------------------------------------------ the frame
  function drag(win, e, how) {
    if (e.button) return;
    e.preventDefault();
    const from = { ...win.now }, sx = e.clientX, sy = e.clientY, target = e.target;
    target.setPointerCapture(e.pointerId);
    target.onpointermove = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!dx && !dy) return;
      if (win.rect.max) return;
      let { x, y, w, h } = from;
      if (!how) { x = clamp(x + dx, 0, innerWidth - w); y = clamp(y + dy, 0, innerHeight - h); } else {
        if (how.includes('e')) w = clamp(w + dx, 360, innerWidth - x);
        if (how.includes('s')) h = clamp(h + dy, 180, innerHeight - y);
        if (how.includes('w')) { const right = x + w; x = clamp(x + dx, 0, right - 360); w = right - x; }
        if (how.includes('n')) { const low = y + h; y = clamp(y + dy, 0, low - 180); h = low - y; }
      }
      Object.assign(win.rect, { x, y, w, h });
      apply(win);
    };
    target.onpointerup = target.onpointercancel = () => {
      target.onpointermove = target.onpointerup = target.onpointercancel = null;
      saved[win.kind] = { ...win.rect };
      keep();
    };
  }

  function maximise(win) {
    win.rect.max = !win.rect.max;
    saved[win.kind] = { ...win.rect };
    keep();
    win.max.textContent = win.rect.max ? '❐' : '□';
    win.spec.onMax?.(win.rect.max);
    apply(win);
  }

  function build(key, spec, el) {
    const kind = spec.kind || key;
    const name = make('span', { className: 'fwName' });
    const max = make('button', { textContent: '□', title: 'Fill the screen, or put it back (double-click the bar)' });
    const shut = make('button', { textContent: '✕', title: 'Close', className: 'fwClose' });
    const bar = make('div', { className: 'fwBar' }, name, max, shut);
    const frame = make('div', { className: 'fwin' }, bar, ...['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => make('div', { className: `fwGrip ${d}` })));
    const win = { key, kind, spec, el, frame, name, max, rect: startRect(kind, spec), now: {}, sized: '' };
    max.textContent = win.rect.max ? '❐' : '□';
    max.onclick = () => maximise(win);
    shut.onclick = () => close(key);
    bar.onpointerdown = (e) => { if (!e.target.closest('button')) drag(win, e, ''); };
    bar.ondblclick = (e) => { if (!e.target.closest('button')) maximise(win); };
    for (const grip of frame.querySelectorAll('.fwGrip')) grip.onpointerdown = (e) => drag(win, e, grip.className.split(' ')[1]);
    document.body.append(frame);
    return win;
  }

  // ------------------------------------------------------------ keeping up with what is open
  const shown = (el) => !!el && el.isConnected && !el.hidden && el.getClientRects().length > 0;

  function gone(key) {
    const win = live.get(key);
    if (!win) return;
    win.frame.remove();
    strip(win.el);
    live.delete(key);
    order = order.filter((k) => k !== key);
    if (active === key) active = null;
  }

  function front(key) {
    if (!live.has(key)) return;
    order = [...order.filter((k) => k !== key), key];
    active = key;
    for (const win of live.values()) apply(win);
  }

  function sync() {
    queued = false;
    // The spectrum screens are made as they are opened.
    for (const el of document.querySelectorAll('.spectrumFull')) {
      const key = el.dataset.winKey;
      if (key && specs.get(key)?.get() !== el) specs.set(key, { kind: 'spectrum', w: 900, h: 480, get: () => (el.isConnected ? el : null), title: () => el.dataset.winTitle, close: () => el.shut() });
    }
    const opened = [];
    for (const [key, spec] of specs) {
      const el = spec.get(), win = live.get(key);
      if (!shown(el)) { gone(key); continue; }
      if (spec.stale?.()) { spec.close(); gone(key); continue; }
      if (win && win.el !== el) { strip(win.el); win.el = el; win.sized = ''; }
      if (!win) { live.set(key, build(key, spec, el)); order.push(key); opened.push(key); }
    }
    if (opened.length) active = opened[opened.length - 1];
    for (const win of live.values()) apply(win);
    document.body.classList.toggle('hasWin', live.size > 0);
    masterButton.classList.toggle('on', masterOpen());
    for (const button of document.querySelectorAll('.instOpen')) {
      const track = state.tracks.find((t) => String(t.id) === button.dataset.inst);
      button.classList.toggle('on', !!track && instrumentOpen(track));
    }
  }
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(sync); } };

  function close(key) {
    const win = live.get(key);
    if (!win) return;
    win.spec.close();
    later();
  }

  // A panel's own Close button does whatever it has to.
  const press = (el, ...names) => {
    const button = [...el.querySelectorAll('button')].find((b) => names.includes(b.textContent.trim()));
    if (button) button.click(); else el.hidden = true;
  };

  function panel(id, label, who, extra = {}) {
    specs.set(id, {
      get: () => document.getElementById(id),
      title: () => { const t = who(); return t ? `${label} – ${t.name}` : label; },
      stale: () => { const t = who(); return !!t && !there(t); },
      close: () => press(document.getElementById(id), 'Close'),
      ...extra,
    });
  }
  const safe = (fn) => () => { try { return fn() || null; } catch (e) { return null; } };

  panel('beatPanel', 'Drum machine', safe(() => BeatUI.current()), { h: 640, close: () => BeatUI.close(), onMax: () => BeatUI.room() });
  panel('patchPanel', 'Patch', safe(() => PatchUI.current()), { h: 700 });
  // (An instrument's screen goes when its track is given another instrument.)
  const playing = (who, kind) => ({ stale: () => { const t = who(); return !!t && (!there(t) || t.instrument !== kind); } });
  const painter = safe(() => PaintUI.current()), grainer = safe(() => CloudUI.current()), resynther = safe(() => ResynthUI.current());
  panel('paintPanel', 'Paint synth', painter, { h: 700, ...playing(painter, 'Paint') });
  const morpher = safe(() => MorphUI.current());
  panel('morphPanel', 'Morph synth', morpher, { h: 700, ...playing(morpher, 'Morph') });
  panel('cloudPanel', 'Granular synth', grainer, { h: 700, ...playing(grainer, 'Granular') });
  panel('resynthPanel', 'Resynth', resynther, playing(resynther, 'Resynth'));
  panel('unmixPanel', 'Unmix', safe(() => UnmixUI.current()));
  panel('visePanel', 'Vise', safe(() => trackOf(ViseUI.current())));
  panel('shatterPanel', 'Glitch', safe(() => ShatterUI.current()));
  panel('blockFxPanel', 'Spectral blocks', safe(() => BlockFxUI.current()));
  panel('ridgelinePanel', 'Ridgeline', safe(() => RidgelineUI.current()));
  specs.set('samplerBig', {
    get: () => document.querySelector('#dock .sxCurves.full, body > .devWin .sxCurves.full'),
    title: () => `Sampler – ${state.selected?.name || ''}`,
    close() { const el = this.get(); if (el) press(el, 'Smaller'); },
  });
  specs.set('map', { w: 1200, h: 640, get: () => document.querySelector('.device.map'), title: () => 'Chain map', close: () => document.getElementById('mapToggle').click() });

  // ------------------------------------------------------------ the large equalizer
  let eqWin = null; // { fx, place, was }
  function eqClose() {
    if (!eqWin) return;
    const { place, was } = eqWin;
    eqWin = null;
    const panelEl = document.getElementById('eqPanel');
    gone('eq');
    place.replaceWith(panelEl);
    if (eqBig !== was) largeView(was); else showEq();
    showChain();
  }
  specs.set('eq', {
    w: 1000, h: 470,
    get: () => (eqWin ? document.getElementById('eqPanel') : null),
    title: () => { const t = eqWin && trackOf(eqWin.fx); return `Equalizer – ${t ? t.name : ''}`; },
    stale: () => !trackOf(eqWin.fx),
    close: eqClose,
  });
  function eqOpen(fx) {
    const panelEl = document.getElementById('eqPanel');
    if (eqWin) eqWin.fx = fx;
    else {
      const place = document.createComment('equalizer');
      eqWin = { fx, place, was: eqBig };
      panelEl.before(place);
      document.body.append(panelEl);
    }
    openedEq = fx;
    largeView(true);
    later();
    front('eq');
  }

  // The Master chain's equalizer, from the bar at the bottom: one is added to the chain if it has none.
  const masterOpen = () => !!eqWin && trackOf(eqWin.fx) === state.masterTrack;
  const masterButton = make('button', { id: 'masterEqBtn', textContent: 'EQ', title: 'The Master equalizer, in a window' });
  masterButton.onclick = () => {
    if (masterOpen()) { eqClose(); later(); return; }
    let fx = graphOf(state.masterTrack);
    if (!fx) {
      fx = newEffect('graph');
      state.masterTrack.fx.push(fx);
      openedEq = fx;
      chainChanged();
    }
    eqOpen(fx);
  };
  document.getElementById('masterSpec')?.after(masterButton);

  // ------------------------------------------------------------ a device in a window of its own
  const hosts = new Map(); // key -> { host, make }
  function device(key, spec) {
    if (hosts.has(key)) { front(key); return; }
    const host = make('div', { className: 'devWin' });
    hosts.set(key, { host, build: spec.build });
    document.body.append(host);
    const made = {
      kind: spec.kind, w: 620, h: 560, title: spec.title, stale: spec.stale,
      get: () => host,
      close: () => { hosts.delete(key); specs.delete(key); gone(key); host.remove(); },
    };
    specs.set(key, made);
    // (The window starts the size of the card.)
    host.classList.add('measure');
    fill(key);
    const card = host.firstElementChild;
    made.w = clamp(card.offsetWidth + 20, 420, Math.max(420, innerWidth - 60));
    made.h = clamp(card.offsetHeight + BAR + 24, 280, Math.max(280, innerHeight - 120));
    host.classList.remove('measure');
    later();
  }
  function fill(key) {
    const h = hosts.get(key);
    if (!h || specs.get(key).stale?.()) return;
    const top = h.host.scrollTop;
    const card = h.build();
    for (const e of card.querySelectorAll(':scope > .title .order, :scope > .title .winBtn, :scope > .title .foldBtn')) e.remove();
    card.classList.remove('folded');
    card.meterOf = null;
    h.host.replaceChildren(card);
    h.host.scrollTop = top;
  }
  let filling = false;
  function refresh() {
    if (filling || !hosts.size) { later(); return; }
    filling = true;
    // (Never from under the pointer: a slider being dragged must stay the same slider.)
    const now = () => { if (held) { setTimeout(now, 100); return; } for (const key of [...hosts.keys()]) fill(key); filling = false; later(); };
    requestAnimationFrame(now);
  }

  const fxKey = (track, fx) => `fx:${track.id}:${fx.id}`;
  function openDevice(track, fx) {
    const def = Engine.FX[fx.type];
    if (fx.type === 'graph') eqOpen(fx);
    else if (def.looks) SpectrumFx.open(track, fx);
    else if (fx.type === 'vise') ViseUI.open(fx);
    else if (fx.type === 'glitch') ShatterUI.open(track, fx);
    else if (fx.type === 'ridgeline') RidgelineUI.open(track, fx);
    else if (fx.type === 'blockfx') BlockFxUI.open(track, fx);
    else if (fx.type === 'unmix') UnmixUI.open(track);
    else {
      const id = fx.id, tid = track.id;
      const t = () => everyTrack().find((x) => x.id === tid);
      const f = () => t()?.fx.find((x) => x.id === id);
      device(fxKey(track, fx), {
        kind: `fx:${fx.type}`,
        title: () => `${def.name} – ${t()?.name || ''}`,
        stale: () => !f(),
        build: () => effectDevice(t(), f(), t().fx.indexOf(f())),
      });
    }
    later();
  }

  // Instruments with a screen of their own: how to open it, whose it is showing, how to shut it.
  function ownScreen(track) {
    const kind = track.instrument;
    if (kind === 'Eight drum' || kind === 'Drum sound' || (kind === 'Sampler' && sliced(track))) return { id: 'beatPanel', ui: () => BeatUI };
    if (kind === 'Patch synth') return { id: 'patchPanel', ui: () => PatchUI, open: () => PatchUI.open(PatchUI.forTrack(track)) };
    if (kind === 'Paint') return { id: 'paintPanel', ui: () => PaintUI };
    if (kind === 'Morph') return { id: 'morphPanel', ui: () => MorphUI };
    if (kind === 'Granular') return { id: 'cloudPanel', ui: () => CloudUI };
    if (kind === 'Resynth') return { id: 'resynthPanel', ui: () => ResynthUI };
    return null;
  }
  const instKey = (track) => `inst:${track.id}`;
  function instrumentOpen(track) {
    const own = ownScreen(track);
    if (!own) return hosts.has(instKey(track));
    const el = document.getElementById(own.id);
    return !!el && !el.hidden && safe(() => own.ui().current())() === track;
  }
  function instrument(track) {
    const own = ownScreen(track), key = own ? own.id : instKey(track);
    if (instrumentOpen(track)) { if (live.get(key)) close(key); return; }
    if (own) { (own.open || (() => own.ui().open(track)))(); later(); front(key); return; }
    const tid = track.id, t = () => state.tracks.find((x) => x.id === tid);
    device(key, {
      kind: `inst:${track.instrument}`,
      title: () => `${t()?.instrument || 'Instrument'} – ${t()?.name || ''}`,
      stale: () => !t() || !!ownScreen(t()),
      build: () => instrumentDevice(t()),
    });
  }

  // The button in a device's header, and the double-click there.
  function headButton(section, title, open) {
    const button = make('button', { className: 'winBtn', textContent: '⧉', title: 'Open in a window (or double-click the header)', onclick: (e) => { e.stopPropagation(); open(); } });
    const close_ = [...title.querySelectorAll('.order > button')].pop();
    if (close_) close_.before(button); else title.append(button);
    section.openWindow = open;
    title.addEventListener('dblclick', (e) => { if (!section.classList.contains('folded') && !e.target.closest('button, input, select, .knob')) open(); });
  }
  function deviceButton(section, title, track, fx) {
    if (!track.owner) headButton(section, title, () => openDevice(track, fx));
  }
  function instrumentCard(section, track) {
    const title = section.querySelector(':scope > .title');
    if (title) headButton(section, title, () => instrument(track));
    return section;
  }

  // ------------------------------------------------------------ which window has the keys
  // Whether a panel may take keys: not in a window, or the window last pressed in.
  const keys = (el) => {
    for (const win of live.values()) if (win.el === el || win.el.contains(el)) return win.key === active;
    return true;
  };
  const focused = () => active;
  const maximised = (id) => (live.get(id) ? live.get(id).rect.max : !!saved[id]?.max);

  document.head.append(make('style', { textContent: `
    .fwin { position: fixed; pointer-events: none; border: 1px solid var(--line, #3a404a); border-radius: 7px 7px 0 0; box-shadow: 0 10px 34px #000a; box-sizing: border-box; }
    .fwin.front { border-color: var(--accent, #4db4ff); }
    .fwBar { pointer-events: auto; height: ${BAR - 1}px; display: flex; align-items: center; gap: 4px; padding: 0 4px 0 10px; background: var(--panel, #1b1f27); color: var(--text, #cfd6e2); border-bottom: 1px solid var(--line, #3a404a); border-radius: 6px 6px 0 0; cursor: move; user-select: none; touch-action: none; }
    .fwName { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 12px; }
    .fwBar button { padding: 0 8px; font-size: 13px; line-height: 20px; }
    .fwGrip { position: absolute; pointer-events: auto; touch-action: none; }
    .fwGrip.n { top: -3px; left: 10px; right: 10px; height: 6px; cursor: ns-resize; }
    .fwGrip.s { bottom: -3px; left: 10px; right: 10px; height: 6px; cursor: ns-resize; }
    .fwGrip.e { right: -3px; top: 10px; bottom: 10px; width: 6px; cursor: ew-resize; }
    .fwGrip.w { left: -3px; top: 10px; bottom: 10px; width: 6px; cursor: ew-resize; }
    .fwGrip.ne, .fwGrip.nw, .fwGrip.se, .fwGrip.sw { width: 14px; height: 14px; }
    .fwGrip.ne { right: -4px; top: -4px; cursor: nesw-resize; } .fwGrip.sw { left: -4px; bottom: -4px; cursor: nesw-resize; }
    .fwGrip.nw { left: -4px; top: -4px; cursor: nwse-resize; } .fwGrip.se { right: -4px; bottom: -4px; cursor: nwse-resize; }
    .fwGrip.se { background: linear-gradient(135deg, transparent 50%, var(--line, #6a7488) 50%); }
    .fwin.max .fwGrip { display: none; }
    .devWin { overflow: auto; padding: 8px; background: var(--bg, #15171b); display: flex; flex-direction: column; }
    .devWin > .device { flex: none; width: auto !important; max-width: none !important; min-width: max-content; position: static; }
    #eqPanel.fwBody:not([hidden]) { overflow: auto; background: var(--bg, #15171b); display: flex; flex-direction: column; }
    #eqPanel.fwBody #eq { flex: 1 0 200px; width: 100%; height: auto; min-height: 0; }
    .devWin.measure { position: absolute; left: -9999px; top: 0; width: max-content; }
    .devWin.measure > .device { width: max-content !important; }
    .spectrumFull.fwBody { border: 0; }
    .sxCurves.full.fwBody { overflow: auto; border: 0; }
    .winBtn { padding: 0 5px; }
    .instOpen.on { background: var(--accent, #4db4ff); color: #111; }
    body.hasWin .modMenu, body.hasWin .modGhost, body.hasWin .cloudPopup, body.hasWin #patchMenu, body.hasWin .jsonBox, body.hasWin .patchScope.floating { z-index: 150 !important; }
  ` }));

  // ------------------------------------------------------------ wiring
  const POPUPS = '.modMenu, #patchMenu, .cloudPopup, .jsonBox, .patchScope.floating, .hoverList';
  addEventListener('pointerdown', (e) => {
    held = true;
    if (!e.target.closest || e.target.closest(POPUPS)) return;
    const win = [...live.values()].find((w) => w.frame.contains(e.target) || w.el.contains(e.target));
    if (!win) { active = null; for (const w of live.values()) w.frame.classList.remove('front'); return; }
    if (win.key !== active || order[order.length - 1] !== win.key) front(win.key);
  }, true);
  const release = () => { held = false; };
  addEventListener('pointerup', release, true);
  addEventListener('pointercancel', release, true);
  const typing = (t) => t.matches?.('textarea, select, input:not([type=range]):not([type=checkbox])');
  // Esc shuts the device windows (the panels answer it themselves).
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !typing(e.target) && (hosts.has(active) || active === 'eq')) { e.preventDefault(); e.stopImmediatePropagation(); close(active); }
  }, true);
  // While a window has the keys, Delete must not reach the tracks behind it.
  document.documentElement.addEventListener('keydown', (e) => { if (active && (e.key === 'Delete' || e.key === 'Backspace') && !typing(e.target)) e.stopPropagation(); });
  addEventListener('resize', later);

  // The large equalizer in its window stays on its own effect, whatever is selected behind it.
  const showEqWas = showEq;
  showEq = function () {
    showEqWas();
    if (!eqWin) return;
    const track = trackOf(eqWin.fx);
    if (!track) { later(); return; }
    const next = holderFor(track, eqWin.fx);
    if (next !== eq) { eq = next; eqTabs(); showBand(); scheduleEqDraw(); }
    document.getElementById('eqPanel').hidden = false;
    document.getElementById('eqWho').textContent = `${track.name}: equalizer`;
    drawEq();
  };
  const takeUpWas = takeUp;
  takeUp = function (fx) {
    if (eqWin && fx && fx !== eqWin.fx) { eqWin.fx = fx; openedEq = fx; showEq(); later(); }
    return takeUpWas(fx);
  };
  // (Its settings stay with the large graph, not beside a small one in the chain.)
  const placeWas = placeBandControls;
  placeBandControls = function () {
    if (!eqWin) { placeWas(); return; }
    const controls = document.getElementById('bandControls'), home = document.getElementById('eqPanel');
    if (controls.parentElement !== home) home.append(controls);
    if (compView.canvas.parentElement !== home) controls.after(compView.canvas);
  };
  const largeWas = largeView;
  largeView = function (on) { if (!on && eqWin) { eqWin.was = false; eqClose(); return; } largeWas(on); };
  const showChainWas = showChain;
  showChain = function () { showChainWas(); refresh(); };

  // A change made in a device window is taken up by the chain below too.
  document.addEventListener('change', (e) => { if (e.target.closest?.('.devWin')) showChain(); });
  document.addEventListener('click', (e) => { if (e.target.closest?.('.devWin button')) setTimeout(showChain); });

  new MutationObserver(later).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  later();

  return { keys, focused, maximised, instrument, instrumentOpen, instrumentCard, openDevice, deviceButton, front: (id) => { sync(); front(id); }, sync };
})();
