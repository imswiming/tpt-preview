// The graph equalizers (a track's, and the Master's), beyond one node at a time:
//   - bands that modulators move are drawn where they are now (a hollow ring marks where they are set)
//   - several nodes can be chosen (Shift-click, or a box dragged round them) and grouped, to move together
//   - right-click a node to modulate it or to put it on a panel
'use strict';

(() => {
  const GROUP_COLOURS = ['#ffffff', '#ff4fd8', '#3dffea', '#c8ff3d', '#ff9d2e'];
  const picked = new Set(); // bands
  let box = null; // a box being dragged: [x0, y0, x1, y1] in the canvas's own pixels
  let over = false; // whether the last press was on an equalizer (for Ctrl+G)

  const groupOf = (band) => (band.group ? eq.bands.filter((b) => b.group === band.group) : [band]);
  // The nodes a press on `band` moves: its group, and the others chosen along with it.
  const together = (band) => [...new Set([band, ...(picked.has(band) ? eq.bands.filter((b) => picked.has(b)) : [])].flatMap(groupOf))];
  const chosen = () => {
    const list = eq.bands.filter((b) => picked.has(b));
    const one = eq.bands[eq.selected];
    return [...new Set((list.length ? list : one ? [one] : []).flatMap(groupOf))];
  };

  function group() {
    const list = chosen();
    if (list.length < 2) { status('Shift-click two or more nodes (or drag a box round them), then Group.'); return; }
    const id = 1 + Math.max(0, ...eq.bands.map((b) => b.group || 0));
    for (const b of list) b.group = id;
    picked.clear();
    eqChanged(true);
    status(`${list.length} bands grouped: they move together. Shift-drag one to move it alone.`);
  }
  function ungroup() {
    const list = chosen();
    for (const b of list) delete b.group;
    picked.clear();
    eqChanged(true);
  }

  // ------------------------------------------------------------ moving several
  const valuesOf = (bands) => bands.map((b) => ({ b, freq: b.freq, gain: b.gain, q: b.q }));
  function moveAll(starts, lead, now) {
    const s = starts.find((x) => x.b === lead), ratio = now.freq / s.freq, by = usesGain(lead) ? now.gain - s.gain : 0;
    for (const v of starts) {
      v.b.freq = clamp(v.freq * ratio, 20, 20000);
      if (usesGain(v.b)) v.b.gain = clamp(v.gain + by, -EQ_MOST, EQ_MOST);
    }
  }

  // A press on a node or beside one. `point` reads the pointer, `plain` is what the graph did before.
  function press(canvas, event, point, plain) {
    if (event.button !== 0) return;
    const p = point(event), band = eq.bands[p.hit];
    over = true;
    if (!band) {
      // A box round nodes chooses them; a plain click lets them go.
      if (!event.shiftKey) picked.clear();
      plain?.call(canvas, event);
      const r = canvas.getBoundingClientRect(), from = [event.clientX - r.left, event.clientY - r.top];
      const move = (e) => { box = [...from, e.clientX - r.left, e.clientY - r.top]; drawEq(); };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        if (box && Math.hypot(box[2] - box[0], box[3] - box[1]) > 6) {
          const [x0, x1] = [box[0], box[2]].sort((a, b) => a - b), [y0, y1] = [box[1], box[3]].sort((a, b) => a - b);
          for (const b of eq.bands) {
            const x = eqX(b.freq, r.width), y = eqY(usesGain(b) ? b.gain : 0, r.height);
            if (x >= x0 && x <= x1 && y >= y0 && y <= y1) picked.add(b);
          }
        }
        box = null;
        drawEq();
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
      return;
    }
    const list = event.shiftKey ? [band] : together(band);
    if (!event.shiftKey && list.length < 2) { picked.clear(); plain?.call(canvas, event); return; }
    const before = eq.bands[eq.selected], starts = valuesOf(list), from = [event.clientX, event.clientY];
    eq.selected = p.hit;
    eqChanged(false);
    let moved = false;
    canvas.setPointerCapture(event.pointerId);
    canvas.onpointermove = (e) => {
      if (!moved && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 3) return;
      moved = true;
      moveAll(starts, band, point(e));
      eqChanged(false);
      live(audioChanged);
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (!moved && event.shiftKey) {
        if (picked.has(band)) picked.delete(band);
        else { if (!picked.size && before && before !== band) picked.add(before); picked.add(band); }
      }
      fitEqRange();
      if (moved) eqChanged(true);
      else { eqLive = false; draw(); }
      drawEq();
    };
  }

  let settle = 0;
  function wheel(event, point) {
    const band = eq.bands[point(event).hit];
    if (!band || event.ctrlKey) return;
    const list = event.shiftKey ? [band] : together(band);
    if (list.length < 2) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const by = (event.deltaY || event.deltaX) > 0 ? 0.87 : 1.15;
    for (const b of list) b.q = clamp(b.q * by, ...qLimits(b));
    eqChanged(false);
    live(audioChanged);
    clearTimeout(settle);
    settle = setTimeout(() => eqChanged(true), 250);
  }

  // ------------------------------------------------------------ the node's menu
  let menuBox = null;
  const shut = () => { menuBox?.remove(); menuBox = null; };
  addEventListener('pointerdown', (e) => { if (menuBox && !menuBox.contains(e.target)) shut(); }, true);
  const NAMES = { freq: 'Freq', gain: 'Gain', q: 'Q' };
  function target(fx, track, band, key) {
    fx.id = fx.id || newId();
    band.id = band.id || newId();
    const n = fx.params.bands.indexOf(band) + 1;
    const [min, max] = key === 'freq' ? [clamp(band.freq / 4, 20, 20000), clamp(band.freq * 4, 20, 20000)] : key === 'gain' ? [-18, 18] : [0.3, 8];
    return { track: track === state.masterTrack ? 'master' : track.id, node: 'path', path: ['fx', { id: fx.id }, 'params', 'bands', { id: band.id }, key], key, label: `EQ band ${n} ${NAMES[key]}`, min, max, step: 0 };
  }
  // A new control on a panel, standing where the setting is.
  function newControl(panel, t, value) {
    const m = Panels.addItem(panel, 'knob', { name: t.label });
    m.x = clamp((value - t.min) / (t.max - t.min), 0, 1);
    Panels.addTarget(m, t);
  }
  function menu(event, point) {
    const p = point(event), band = eq.bands[p.hit];
    event.preventDefault();
    event.stopPropagation();
    shut();
    if (!band) return;
    eq.selected = p.hit;
    eqChanged(false);
    const fx = eq.fx, track = eq.track, at = { clientX: event.clientX, clientY: event.clientY, preventDefault() {} };
    const item = (text, run) => make('button', { textContent: text, onclick: () => { shut(); run(); } });
    const head = (text) => make('small', { textContent: text });
    const items = [];
    if (chosen().length > 1) items.push(item('Group (Ctrl+G)', group));
    if (band.group) items.push(item('Ungroup', ungroup));
    const keys = usesGain(band) ? ['freq', 'gain', 'q'] : ['freq', 'q'];
    if (!band.spectral || fx) {
      items.push(head('Modulate this node'));
      for (const key of keys) {
        items.push(item(`${NAMES[key]}: LFO, follower, steps…`, () => modMenuFor(at, band, bandInfo, key, () => { showBand(); audioChanged(); })));
      }
    }
    if (fx) {
      // The track's own modulators (ENV, LFO and the rest).
      for (const m of track.modulators || []) {
        for (const key of keys) {
          items.push(item(`${NAMES[key]}: ${ModRack.nameOf(track, m)}`, () => {
            const spec = ModRack.ofEffect(fx).find((x) => x.key === `band:${band.id}:${key}`);
            if (spec) ModRack.assign(track, m, { ...spec, holder: track });
          }));
        }
      }
      for (const key of keys) {
        items.push(item(`${NAMES[key]}: new envelope`, () => {
          const m = ModRack.add(track, 'env'), spec = ModRack.ofEffect(fx).find((x) => x.key === `band:${band.id || (band.id = newId())}:${key}`);
          if (m && spec) ModRack.assign(track, m, { ...spec, holder: track });
        }));
      }
      items.push(head('Add to panel'));
      const panels = (state.macros || []).filter((m) => m.kind === 'panel' && (m.where || 'main') === 'main');
      for (const panel of panels) {
        for (const m of state.macros.filter((x) => x.panel === panel.id && x.kind !== 'view')) {
          for (const key of keys) {
            for (const axis of m.kind === 'xy' ? ['x', 'y'] : ['x']) {
              items.push(item(`${NAMES[key]} on ${panel.name}: ${m.name}${m.kind === 'xy' ? ` ${axis.toUpperCase()}` : ''}`, () => Panels.addTarget(m, target(fx, track, band, key), axis)));
            }
          }
        }
      }
      for (const key of keys) items.push(item(`${NAMES[key]}: new knob`, () => newControl(panels[0] || Panels.addPanel('main'), target(fx, track, band, key), band[key])));
    }
    menuBox = make('div', { className: 'modMenu' }, ...items);
    document.body.append(menuBox);
    Object.assign(menuBox.style, { left: `${Math.min(at.clientX, innerWidth - 280)}px`, top: `${Math.max(0, Math.min(at.clientY, innerHeight - menuBox.offsetHeight - 8))}px`, maxHeight: '80vh', overflowY: 'auto' });
  }

  function attach(canvas, point, before) {
    const plain = canvas.onpointerdown;
    canvas.onpointerdown = (e) => {
      if (before && !before(e)) return;
      press(canvas, e, point, plain && ((ev) => plain.call(canvas, ev)));
    };
    canvas.addEventListener('wheel', (e) => { if (!before || before(e)) wheel(e, point); }, { passive: false, capture: true });
    canvas.addEventListener('contextmenu', (e) => { if (!before || before(e)) menu(e, point); });
  }

  // ------------------------------------------------------------ drawing
  // The equalizers' bands as they are at this moment, stood in for their settings while drawing.
  const holders = () => (typeof everyEq === 'function' ? everyEq() : [eq]);
  function asNow(paint) {
    const kept = [];
    if (state.sr) {
      const at = position();
      for (const holder of holders()) {
        const set = holder.bands;
        const moved = holder.fx ? Engine.movedBands(holder.fx.params) : set;
        if (!moved.some(DSP.isModulated)) continue;
        kept.push([holder, set, Object.getOwnPropertyDescriptor(holder, 'bands')]);
        holder.bands = moved.map((b) => { const now = DSP.bandAt(b, at, state.sr), { mods, ...rest } = now; return rest; });
      }
    }
    try { paint(); } finally { for (const [holder, set] of kept) holder.bands = set; }
    return kept;
  }
  function marks(canvas, g, ratio, set) {
    const w = canvas.width, h = canvas.height, css = canvas.getBoundingClientRect();
    const ring = (b, r, colour, dash = []) => {
      g.beginPath();
      g.arc(eqX(b.freq, w), eqY(usesGain(b) ? b.gain : 0, h), r * ratio, 0, Math.PI * 2);
      g.setLineDash(dash.map((v) => v * ratio));
      g.strokeStyle = colour;
      g.lineWidth = 2 * ratio;
      g.stroke();
      g.setLineDash([]);
    };
    const now = set || eq.bands;
    now.forEach((b, i) => {
      const own = eq.bands[i];
      if (!own) return;
      if (own.group) ring(b, 11, GROUP_COLOURS[(own.group - 1) % GROUP_COLOURS.length]);
      if (picked.has(own)) ring(b, 14, '#fff', [3, 3]);
      if (set && (b.freq !== own.freq || b.gain !== own.gain)) ring(own, 7, '#ffffff88'); // where it is set
    });
    if (box && css.width) {
      g.strokeStyle = '#fff8';
      g.lineWidth = ratio;
      g.strokeRect(box[0] * (w / css.width), box[1] * (h / css.height), (box[2] - box[0]) * (w / css.width), (box[3] - box[1]) * (h / css.height));
    }
  }

  addEventListener('load', () => {
    const large = $('eq');
    attach(large, (e) => eqPoint(e), null);
    const nowDraw = eqNow, miniDraw = miniEqsNow, maker = makeMiniEq, shown = showBand;
    eqNow = () => {
      if (source && performance.now() - eqDrawn < 80) return;
      let moved = null;
      const kept = asNow(() => { nowDraw(); moved = eq.bands; });
      if ($('eqPanel').hidden) return;
      const { g } = { g: large.getContext('2d') };
      marks(large, g, large.width / (large.getBoundingClientRect().width || large.width), kept.some(([holder]) => holder === eq) ? moved : null);
    };
    miniEqsNow = () => { asNow(miniDraw); };
    makeMiniEq = (fx) => {
      const made = maker(fx), canvas = made[0].querySelector('canvas');
      attach(canvas, (e) => miniPoint(canvas, e), () => takeUp(fx));
      return made;
    };
    // A track's modulators can be dragged onto, or picked from, the chosen band's settings.
    showBand = () => {
      shown();
      const band = eq.bands[eq.selected], fx = eq.fx;
      for (const [id, key] of [['bandFreq', 'freq'], ['bandGain', 'gain'], ['bandQ', 'q']]) {
        const row = $(id).closest('label');
        if (!band || !fx) { row.modt = null; continue; }
        band.id = band.id || newId();
        fx.id = fx.id || newId();
        const spec = ModRack.ofEffect(fx).find((x) => x.key === `band:${band.id}:${key}`);
        if (!spec) continue;
        row.classList.add('modTarget');
        row.modt = { ...spec, holder: eq.track, device: `eq${fx.id}` };
      }
    };
    $('eqGroup').onclick = group;
    $('eqUngroup').onclick = ungroup;
  });
  addEventListener('pointerdown', (e) => { over = !!e.target.closest?.('#eq, canvas.miniEq, #eqPanel, #bandControls, .modMenu'); }, true);
  addEventListener('keydown', (e) => {
    if (!over || !(e.ctrlKey || e.metaKey) || e.code !== 'KeyG' || e.target.closest?.('input, textarea')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.shiftKey) ungroup(); else group();
  }, true);
})();
