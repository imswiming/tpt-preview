// The compressor picture for the chosen equalizer node: the volume of the node's range beside its
// threshold, the curve of what goes in against what comes out, how much is being taken off, and the
// volume that results. Drag on the threshold meter or on the curve to set the threshold.
'use strict';

const compView = (() => {
  const canvas = document.createElement('canvas');
  canvas.id = 'compView';
  canvas.hidden = true;
  canvas.title = 'Left: volume of this node\'s range, with its threshold. Middle: in against out. GR: how much is taken off. Right: volume after. Drag to set the threshold.';
  let held = { in: -200, out: -200 }, heldFor = null, spot = null, dragging = false;

  // Where things are, in CSS pixels on a 320 × 190 picture.
  const TOP = 22, BOTTOM = 166, IN = 10, CURVE = 58, SIZE = BOTTOM - TOP, GR = CURVE + SIZE + 14, OUT = GR + 42;
  const chosen = () => {
    const band = eq.bands[eq.selected];
    return band && band.on && band.mode === 'compress' && !(band.add && band.add !== 'off') ? band : null;
  };
  const lowest = (band) => Math.min(-60, (band.level === undefined ? -30 : band.level) - 6);

  // What the threshold does to a volume: the first 6 dB ease in (as dynamicBand and spectralEq do).
  const curve = (band, db) => {
    const over = db - band.level + 3;
    const past = over <= 0 ? 0 : over < 6 ? (over * over) / 12 : over - 3;
    return db - past * (band.ratio >= 100 ? 1 : 1 - 1 / Math.max(1, band.ratio || 4)) + (band.gain || 0);
  };

  const draw = () => Frame.ask(drawNow);
  function drawNow() {
    const band = chosen();
    canvas.hidden = !band;
    if (!band || !canvas.clientWidth || !Frame.visible(canvas, draw)) return;
    if (heldFor !== band) { held = { in: -200, out: -200 }; heldFor = band; }
    const { g, w, ratio } = fit(canvas);
    const k = w / 320, floor = lowest(band);
    g.setTransform(k, 0, 0, k, 0, 0);
    const y = (db) => BOTTOM - ((Math.max(floor, Math.min(0, db)) - floor) / -floor) * SIZE;
    const x = (db) => CURVE + ((Math.max(floor, Math.min(0, db)) - floor) / -floor) * SIZE;
    g.font = '11px system-ui';
    g.fillStyle = '#98a0ab';
    g.textAlign = 'center';
    g.fillText('Thresh', IN + 12, 14);
    g.fillText('GR', GR + 8, 14);
    g.fillText('Out', OUT + 12, 14);
    g.fillText(band.spectral ? 'per frequency' : 'in → out', CURVE + SIZE / 2, 14);

    const input = eqInput();
    const at = source ? position() : position() || (state.onsets[0] || 0) + 0.05 * state.sr;
    let now = -200, cut = 0;
    if (input) {
      const m = Frame.bandNow('dynamicMeter', input, state.sr, band, at);
      now = m.level;
      cut = m.reduction;
      // A spectral node turns single frequencies down: show the deepest of them.
      if (band.spectral) {
        cut = 0;
        if (reductionValue) {
          for (let f = 20; f < 20000; f *= 1.03) {
            const shape = DSP.bandShape(band, state.sr, f);
            if (shape > 0.5) cut = Math.max(cut, band.gain * shape - reductionAt(reductionValue, f));
          }
        }
      }
    }
    const after = now - cut + (band.gain || 0);
    held.in = Math.max(now, held.in - 0.4);
    held.out = Math.max(after, held.out - 0.4);

    const meter = (left, db, peak) => {
      g.fillStyle = '#15171b';
      g.fillRect(left, TOP, 24, SIZE);
      g.fillStyle = '#5ddc6a';
      g.fillRect(left + 3, y(db), 8, BOTTOM - y(db));
      g.fillRect(left + 13, y(db), 8, BOTTOM - y(db));
      if (peak > floor) { g.fillStyle = '#b9ffc0'; g.fillRect(left + 3, y(peak), 18, 1.5); }
    };
    meter(IN, now, held.in);
    meter(OUT, after, held.out);
    // The threshold, and its arrow to drag.
    g.fillStyle = '#ffcd28';
    g.fillRect(IN, y(band.level) - 0.75, 24, 1.5);
    g.beginPath();
    g.moveTo(IN + 26, y(band.level));
    g.lineTo(IN + 36, y(band.level) - 6);
    g.lineTo(IN + 36, y(band.level) + 6);
    g.fill();

    // How much is taken off, hanging from the top: 24 dB fills it.
    g.fillStyle = '#15171b';
    g.fillRect(GR, TOP, 16, SIZE);
    g.fillStyle = '#ff9d2e';
    g.fillRect(GR + 2, TOP, 12, Math.min(1, cut / 24) * SIZE);

    g.fillStyle = '#15171b';
    g.fillRect(CURVE, TOP, SIZE, SIZE);
    g.fillStyle = '#30353e';
    for (let db = -12; db > floor; db -= 12) {
      g.fillRect(x(db), TOP, 1, SIZE);
      g.fillRect(CURVE, y(db), SIZE, 1);
    }
    g.fillStyle = '#ffcd2855';
    g.fillRect(x(band.level), TOP, 1, SIZE);
    g.strokeStyle = '#4cc2ff';
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i <= SIZE; i += 2) {
      const db = floor + (i / SIZE) * -floor;
      if (i) g.lineTo(CURVE + i, y(curve(band, db))); else g.moveTo(CURVE, y(curve(band, db)));
    }
    g.stroke();
    if (now > floor) { // where the sound is on the curve this moment
      g.strokeStyle = '#ffcd28';
      g.beginPath();
      g.arc(x(now), y(band.spectral ? after : curve(band, now)), 6, 0, 2 * Math.PI);
      g.stroke();
    }

    const db = (v) => (v > -100 ? `${v.toFixed(1)}` : '−∞');
    g.fillStyle = '#c8cdd6';
    g.fillText(`${band.level} dB`, IN + 18, 182);
    g.fillText(`in ${db(now)}`, CURVE + SIZE / 2, 182);
    g.fillText(`−${cut.toFixed(1)}`, GR + 8, 182);
    g.fillText(`${db(after)}`, OUT + 12, 182);
    spot = { floor, k };
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  // Dragging up and down on the threshold meter, or left and right on the curve, sets the threshold.
  const set = (event, onCurve) => {
    const band = chosen();
    if (!band || !spot) return;
    const box = canvas.getBoundingClientRect(), k = box.width / 320;
    const t = onCurve ? ((event.clientX - box.left) / k - CURVE) / SIZE : (BOTTOM - (event.clientY - box.top) / k) / SIZE;
    band.level = Math.round(Math.max(-80, Math.min(0, spot.floor * (1 - t))));
    eqChanged(false);
  };
  canvas.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || !chosen()) return;
    down.preventDefault();
    const box = canvas.getBoundingClientRect(), left = (down.clientX - box.left) / (box.width / 320);
    if (left > GR - 4) return;
    const onCurve = left > CURVE - 4;
    canvas.setPointerCapture(down.pointerId);
    dragging = true;
    set(down, onCurve);
    const move = (e) => set(e, onCurve);
    const end = () => {
      dragging = false;
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', end);
      canvas.removeEventListener('pointercancel', end);
      eqChanged(true);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  });

  return { canvas, draw };
})();
