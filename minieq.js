// A small equalizer graph inside each equalizer's panel at the bottom, and the button that shows or
// hides the large one above the tracks.
'use strict';

const miniEqs = new Map(); // canvas -> the effect it is for; null is the master

const miniHolder = (fx) => {
  if (!fx) return masterEq;
  const track = [...state.tracks, state.masterTrack].find((t) => t.fx.includes(fx));
  return track ? holderFor(track, fx) : null;
};

// The big graph, the panel strip and every small graph all work on `eq`: make it this one.
function takeUp(fx) {
  const holder = miniHolder(fx);
  if (holder && holder !== eq) {
    openedEq = fx;
    if (allEqs) eqPick = holder.fx ? holder.track : null;
    showEq();
  }
  return holder === eq;
}

function largeView(on) {
  eqBig = on;
  try { localStorage.setItem('eq-large', on ? 'on' : 'off'); } catch (e) { /* not remembered */ }
  showEq();
  // (Asked for beside a track with no equalizer of its own: the Master's.)
  if (on && $('eqPanel').hidden && state.selected) { select(null); showEq(); }
  eqToggleLabel();
  draw();
  drawEq();
  if (on) $('eqPanel').scrollIntoView({ block: 'nearest' });
}

// The way back once it has been hidden: a button that menu.js puts in the header's Menu.
const eqToggle = Object.assign(document.createElement('button'), { id: 'eqToggle', onclick: () => largeView(!eqBig) });
const eqToggleLabel = () => { eqToggle.textContent = eqBig ? 'Hide equalizer' : 'Show equalizer'; };
eqToggleLabel();
$('status').before(eqToggle);
$('eqHide').onclick = () => largeView(false);

function toggleLarge(fx) {
  const showing = !$('eqPanel').hidden && eq === miniHolder(fx);
  if (showing) return largeView(false);
  takeUp(fx);
  largeView(true);
}

function miniPoint(canvas, event) {
  const box = canvas.getBoundingClientRect(), bands = eq.bands;
  const x = event.clientX - box.left, y = event.clientY - box.top;
  const hit = bands.findIndex((b) => Math.hypot(eqX(b.freq, box.width) - x, eqY(usesGain(b) ? b.gain : 0, box.height) - y) < 9);
  return { box, hit, freq: clamp(eqF(x, box.width), 20, 20000), gain: clamp(((box.height / 2 - y) / (box.height / 2)) * eqRange, -eqRange, eqRange) };
}

function makeMiniEq(fx) {
  const canvas = document.createElement('canvas');
  canvas.className = 'miniEq';
  canvas.title = 'Double-click to add or remove a band. Drag to move it. Wheel over its dot for Q.';
  miniEqs.set(canvas, fx);

  canvas.onpointerdown = (down) => {
    if (down.button !== 0 || !takeUp(fx)) return;
    const p = miniPoint(canvas, down);
    eq.selected = p.hit;
    eqChanged(false);
    const band = eq.bands[p.hit];
    let moved = false;
    canvas.setPointerCapture(down.pointerId);
    canvas.onpointermove = (e) => {
      if (!band) return;
      const now = miniPoint(canvas, e);
      moved = true;
      band.freq = now.freq;
      if (usesGain(band)) band.gain = now.gain;
      eqChanged(false);
      live(audioChanged);
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (moved) eqChanged(true);
      else { eqLive = false; draw(); }
      drawEq();
    };
  };

  canvas.ondblclick = (event) => {
    if (!takeUp(fx)) return;
    const p = miniPoint(canvas, event);
    if (p.hit >= 0) {
      eq.selected = p.hit;
      return removeBand();
    }
    const type = p.freq < 40 ? 'lowcut' : p.freq < 120 ? 'lowshelf' : p.freq > 14000 ? 'highcut' : p.freq > 7000 ? 'highshelf' : 'bell';
    eq.bands.push({
      type, freq: p.freq, gain: hasGain(type) ? p.gain : 0, q: type === 'bell' ? 1 : 0.71, slope: 12, on: true,
      spectral: false, threshold: 6, attack: 10, release: 100,
    });
    eq.selected = eq.bands.length - 1;
    eqChanged(true);
  };

  let settle = 0;
  canvas.addEventListener('wheel', (event) => {
    if (event.ctrlKey || !takeUp(fx)) return;
    const band = eq.bands[miniPoint(canvas, event).hit];
    if (!band) return;
    event.preventDefault();
    band.q = clamp(band.q * (event.deltaY > 0 ? 0.87 : 1.15), ...qLimits(band));
    eqChanged(false);
    live(audioChanged);
    clearTimeout(settle);
    settle = setTimeout(() => eqChanged(true), 250);
  }, { passive: false });

  const button = document.createElement('button');
  button.className = 'eqLarge';
  button.textContent = 'Large view';
  button.title = 'Show or hide the large graph above the tracks';
  button.onclick = () => toggleLarge(fx);
  const column = document.createElement('div'), slot = document.createElement('div'), row = document.createElement('div');
  column.className = 'miniColumn';
  column.append(canvas, button);
  slot.className = 'bandSlot';
  row.className = 'miniRow';
  row.append(column, slot);
  drawMiniEqs();
  return [row];
}

// The chosen node's settings sit beside the small graph of the equalizer it belongs to; with no
// small graph on screen they stay under the large one.
function placeBandControls() {
  const controls = $('bandControls');
  let home = $('eqPanel');
  for (const [canvas, fx] of miniEqs) {
    if (canvas.isConnected && canvas.clientWidth && miniHolder(fx) === eq) home = canvas.closest('.miniRow').querySelector('.bandSlot');
  }
  if (controls.parentElement !== home) home.append(controls);
  // The compressor picture goes beside the settings.
  if (home === $('eqPanel')) { if (compView.canvas.parentElement !== home) controls.after(compView.canvas); }
  else if (compView.canvas.parentElement !== home.parentElement) home.after(compView.canvas);
}
// The chain is about to be rebuilt: don't let the settings be thrown away with it.
function parkBandControls() {
  if ($('bandControls').closest('#chain')) $('eqPanel').append($('bandControls'));
  if (compView.canvas.closest('#chain')) $('eqPanel').append(compView.canvas);
}

const drawMiniEqs = () => Frame.ask(miniEqsNow);
function miniEqsNow() {
  placeBandControls();
  // (after the graphs below have been laid out: it joins the end of the frame's queue)
  compView.draw();
  for (const [canvas, fx] of miniEqs) {
    if (!canvas.isConnected) { miniEqs.delete(canvas); continue; }
    const holder = miniHolder(fx);
    canvas.parentElement.querySelector('.eqLarge').classList.toggle('on', !$('eqPanel').hidden && eq === holder);
    if (!holder || !canvas.clientWidth || !Frame.visible(canvas, drawMiniEqs)) continue;
    const { g, w, h, ratio } = fit(canvas);
    g.fillStyle = '#30353e';
    for (const f of [100, 1000, 10000]) g.fillRect(eqX(f, w), 0, 1, h);
    g.fillRect(0, eqY(0, h), w, 1);
    const input = inputOf(holder);
    if (input) {
      const at = !source && !position() ? state.onsets[0] || 0 : position();
      g.beginPath();
      g.moveTo(0, h);
      const heard = columnsOf(Frame.analyse(input, state.sr, at, 4096), w), yOf = (db) => Math.min(h, ((6 - db) / 96) * h);
      heard.forEach((db, x) => g.lineTo(x, yOf(db)));
      g.lineTo(w, h);
      g.fillStyle = 'rgba(152, 160, 171, .18)';
      g.fill();
      // What comes out, in blue: the same sound with this equalizer's curve on it, and with what
      // the spectral bands are doing now if this is the equalizer being worked on.
      if (holder.bands.some((b) => b.on) && (holder.fx ? holder.fx.on : true)) {
        const fixed = holder.bands.filter((b) => !b.spectral), moving = holder === eq ? reductionValue : null;
        const give = holder.bands.filter((b) => b.on && DSP.isDynamic(b)).map((b) => [b, b.gain - Frame.bandNow('dynamicNow', input, state.sr, b, position())]);
        const total = Frame.responses(fixed, state.sr, w);
        const shapes = give.map(([b, by]) => [Frame.shape(b, state.sr, w), by]);
        g.beginPath();
        heard.forEach((db, x) => {
          const f = eqF(x, w), dynamic = shapes.reduce((sum, [shape, by]) => sum + by * shape[x], 0);
          const y = yOf(db + total(x) + dynamic + (moving ? reductionAt(moving, f) : 0));
          if (x) g.lineTo(x, y); else g.moveTo(x, y);
        });
        g.strokeStyle = 'rgba(76, 194, 255, .95)';
        g.lineWidth = ratio;
        g.stroke();
      }
    }
    const extra = input ? harmonicsNow(holder.bands, input, !source && !position() ? state.onsets[0] || 0 : position()) : null;
    if (extra) { // the distortion's new harmonics
      g.strokeStyle = '#ffcd28';
      g.lineWidth = 1.5 * ratio;
      g.beginPath();
      columnsOf(extra, w).forEach((db, x) => (x ? g.lineTo(x, Math.min(h, ((6 - db) / 96) * h)) : g.moveTo(x, Math.min(h, ((6 - db) / 96) * h))));
      g.stroke();
    }
    const curve = (bands, dashed) => {
      g.setLineDash(dashed ? [5, 4] : []);
      g.beginPath();
      const shape = dashed && Frame.shape(bands[0], state.sr, w), total = !dashed && Frame.responses(bands, state.sr, w);
      for (let x = 0; x <= w; x += 2) {
        const y = eqY(dashed ? bands[0].gain * shape[x] : total(x), h);
        if (x) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
    };
    g.lineWidth = ratio;
    holder.bands.forEach((band, i) => {
      if (!band.on || !band.spectral || !drawnGain(band)) return;
      g.strokeStyle = eqColours[i % 8];
      curve([{ ...band, gain: drawnGain(band) }], true);
    });
    g.strokeStyle = '#fff';
    g.lineWidth = 2 * ratio;
    curve(holder.bands.filter((b) => !b.spectral), false);
    holder.bands.forEach((band) => {
      if (!band.on || !DSP.isDynamic(band) || !input) return;
      const by = band.gain - Frame.bandNow('dynamicNow', input, state.sr, band, source ? position() : position() || (state.onsets[0] || 0) + 0.05 * state.sr);
      const shape = Frame.shape(band, state.sr, w);
      g.strokeStyle = '#ffcd28';
      g.beginPath();
      for (let x = 0; x <= w; x += 2) {
        const y = eqY(by * shape[x], h);
        if (x) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
    });
    holder.bands.forEach((band, i) => {
      g.beginPath();
      g.arc(eqX(band.freq, w), eqY(usesGain(band) ? band.gain : 0, h), 5 * ratio, 0, Math.PI * 2);
      g.fillStyle = band.on ? eqColours[i % 8] : '#555';
      g.fill();
      if (holder === eq && i === eq.selected) { g.strokeStyle = '#fff'; g.lineWidth = 1.5 * ratio; g.stroke(); }
    });
  }
}

new ResizeObserver(() => drawMiniEqs()).observe($('dock'));
