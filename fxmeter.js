// A level meter at the right edge of every instrument and effect on screen: what is leaving it, left
// and right, with the peak held for a moment and red at full scale.
//
// Effects are worked out ahead of playing (live, on other cores, or as a finished mix), so there is no
// one place to listen in. Instead each chain on screen is run once more, a device at a time, in a
// background worker of its own after anything changes, and only the loudest moment of each short
// stretch is kept. Playing reads that at the playhead, so it costs the audio nothing.
'use strict';

const FxMeter = (() => {
  const HOP = 1024, FLOOR = -54;
  // Effects the worker can't run: what comes in is shown for what goes out.
  const HERE_ONLY = ['vst', 'duck', 'map'];
  const envelope = (audio, from = 0) => [0, 1].map((c) => {
    const ch = audio[Math.min(c, audio.length - 1)], out = new Float32Array(Math.ceil(ch.length / HOP));
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i]), k = (i / HOP) | 0;
      if (v > out[k]) out[k] = v;
    }
    return Object.assign(out, { from });
  });

  let engine = null;
  const chains = new Map(); // chain name -> { seen, done, busy, envs: effect id -> envelope }
  const outputs = new WeakMap(); // instrument audio -> its envelope

  const nameOf = (view) => (view.owner ? `${view.owner.id}.${view.key}` : view === state.masterTrack ? 'master' : String(view.id));

  // The sound going into a chain, and where in the song it starts. The stamp changes when it does.
  function inputOf(view) {
    if (view.owner) {
      const dry = subCache.get(view.owner)?.parts.get(view.key)?.dry;
      return dry && { stamp: [dry], at: 0, make: () => dry };
    }
    if (view !== state.masterTrack) return view.audio && { stamp: [view.audio], at: view.offset || 0, make: () => view.audio };
    const solo = state.tracks.some((t) => t.solo);
    const heard = state.tracks.filter((t) => !t.mute && (!solo || t.solo) && (t.processed || t.audio));
    if (!heard.length) return null;
    return {
      stamp: heard.map((t) => [t.processed || t.audio, t.gain, t.offset]), at: 0,
      make: () => {
        const n = length(), mix = [new Float32Array(n), new Float32Array(n)];
        for (const t of heard) {
          const audio = t.processed || t.audio, shift = t.processed ? 0 : t.offset || 0;
          for (let c = 0; c < 2; c++) {
            const ch = audio[Math.min(c, audio.length - 1)];
            for (let i = Math.max(0, -shift), end = Math.min(ch.length, n - shift); i < end; i++) mix[c][i + shift] += ch[i] * t.gain;
          }
        }
        return mix;
      },
    };
  }

  async function work(chain, view, input, stamp) {
    chain.busy = true;
    try {
      let sound = input.make();
      const envs = new Map();
      for (const fx of view.fx) {
        const def = Engine.FX[fx.type];
        if (fx.on && def && !def.looks && !HERE_ONLY.includes(fx.type)) {
          engine = engine || Engine.start(DSP);
          sound = await engine('chain', { track: sound, sr: state.sr, fx: [fx], onsets: state.onsets || [] });
          if (chain.seen !== stamp) return; // changed again meanwhile
        }
        envs.set(fx.id, envelope(sound, input.at));
      }
      chain.envs = envs;
      chain.done = stamp;
    } catch (e) {
      console.warn('Level meters:', e);
      chain.done = stamp;
    } finally {
      chain.busy = false;
    }
  }

  const devices = () => [...document.querySelectorAll('#chain > .device')].filter((d) => d.meterOf);

  // Looks for chains that have changed. One is worked once it has stood still for a moment.
  function look() {
    const done = new Set();
    for (const d of devices()) {
      const { view, fx } = d.meterOf;
      if (!d.querySelector(':scope > .fxMeter')) {
        const meter = document.createElement('div');
        meter.className = 'fxMeter';
        meter.title = 'Level leaving this device, left and right. The line holds the peak; red is full scale.';
        meter.innerHTML = '<i><b></b><s hidden></s></i><i><b></b><s hidden></s></i>';
        d.append(meter);
      }
      if (!fx || done.has(view)) continue;
      done.add(view);
      if (view.wires && !view.owner) continue; // (a wired chain has no one line to follow)
      const input = inputOf(view);
      if (!input) continue;
      const name = nameOf(view), chain = chains.get(name) || chains.set(name, { envs: new Map() }).get(name);
      const stamp = subStamp([input.stamp, input.at, state.sr, view.fx.map(({ folded, modsOpen, group, wide, ...f }) => f)]);
      const still = chain.seen === stamp;
      chain.seen = stamp;
      if (still && chain.done !== stamp && !chain.busy) work(chain, view, input, stamp);
    }
  }

  function envOf(d) {
    const { view, fx } = d.meterOf;
    if (fx) return chains.get(nameOf(view))?.envs.get(fx.id);
    const audio = view.audio; // the instrument
    if (!audio) return null;
    if (!outputs.has(audio)) outputs.set(audio, envelope(audio));
    return outputs.get(audio);
  }

  const shown = new WeakMap(); // meter -> each side's bar and held peak
  let last = 0, awake = false;
  function draw() {
    const now = performance.now(), seconds = Math.min(0.1, (now - last) / 1000);
    last = now;
    const at = source ? position() : -1, keys = Instruments.live(), heard = !!source || !!keys;
    let lit = false;
    for (const d of devices()) {
      const meter = d.querySelector(':scope > .fxMeter');
      if (!meter) continue;
      const box = meter.getBoundingClientRect();
      if (box.right < 0 || box.left > innerWidth || !box.height) continue;
      const env = at < 0 ? null : envOf(d);
      const key = d.meterOf.fx ? d.meterOf.fx.id : `inst:${d.meterOf.view.id}`, byHand = keys?.fx?.[key];
      const was = shown.get(meter) || shown.set(meter, [{ h: 0, hold: 0, age: 0 }, { h: 0, hold: 0, age: 0 }]).get(meter);
      was.forEach((s, c) => {
        const v = Math.max(env ? env[c][Math.floor((at - env[c].from) / HOP)] || 0 : 0, byHand ? byHand[c] : 0);
        const h = Math.max(0, Math.min(1, 1 - (20 * Math.log10(v + 1e-9)) / FLOOR));
        s.h = Math.max(h, s.h - seconds * 0.9);
        s.age += seconds;
        if (h >= s.hold || s.age > 1.5) { s.hold = h >= s.hold ? h : s.h; s.age = 0; s.over = v >= 0.999; }
        const bar = meter.children[c];
        bar.firstChild.style.clipPath = `inset(${(1 - s.h) * 100}% 0 0 0)`;
        bar.lastChild.style.bottom = `${s.hold * 100}%`;
        bar.lastChild.hidden = !s.hold || !heard;
        bar.classList.toggle('over', !!s.over && heard);
        if (s.h > 0) lit = true;
      });
    }
    awake = heard || lit;
    if (awake) requestAnimationFrame(draw);
  }
  const wake = () => { if (!awake) { awake = true; last = performance.now(); requestAnimationFrame(draw); } };

  setInterval(() => { if (!document.hidden) { look(); if (source) wake(); } }, 400);
  new MutationObserver(wake).observe(document.getElementById('play'), { childList: true });
  return { look, envOf, wake };
})();
