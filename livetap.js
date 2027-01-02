// What is coming out of the speakers right now, so that meters and analysers answer to notes played
// while the song is stopped (and over it). Everything connected to a sound card's output is also
// listened to here, whoever connects it; the sound itself is left as it is.
'use strict';

const LiveTap = (() => {
  const taps = []; // one to each sound context
  const byContext = new WeakMap();
  const connect = AudioNode.prototype.connect;

  function tapOf(context) {
    let tap = byContext.get(context);
    if (tap) return tap;
    const input = context.createGain(), whole = context.createAnalyser(), split = context.createChannelSplitter(2);
    const sides = [context.createAnalyser(), context.createAnalyser()];
    whole.fftSize = 32768;
    input.channelCount = 2;
    input.channelCountMode = 'explicit';
    connect.call(input, whole);
    connect.call(input, split);
    sides.forEach((a, c) => { a.fftSize = 2048; connect.call(split, a, c); });
    byContext.set(context, (tap = { context, input, whole, sides, block: new Float32Array(2048) }));
    taps.push(tap);
    return tap;
  }

  AudioNode.prototype.connect = function (to, ...rest) {
    const made = connect.call(this, to, ...rest);
    if (to && to === this.context.destination && this.context instanceof AudioContext) connect.call(this, tapOf(this.context).input);
    return made;
  };

  let seen = { at: -1, tap: null, level: [0, 0] };
  // The peak of the last moment, left and right, and which output it is on.
  function look() {
    const now = performance.now();
    if (now - seen.at < 12) return seen;
    seen = { at: now, tap: null, level: [0, 0] };
    for (const tap of taps) {
      if (tap.context.state !== 'running') continue;
      const level = tap.sides.map((a) => {
        a.getFloatTimeDomainData(tap.block);
        let most = 0;
        for (const v of tap.block) if (Math.abs(v) > most) most = Math.abs(v);
        return most;
      });
      if (Math.max(...level) > Math.max(1e-4, ...seen.level)) Object.assign(seen, { tap, level });
    }
    return seen;
  }

  // Whether there is something to show that the song's own rendered audio doesn't: a sound while
  // stopped, or played notes over the song.
  const live = () => (typeof source !== 'undefined' && source ? !!Instruments.live() : !!look().tap);

  // The latest sound, mixed to one channel: a new array each time.
  function sound() {
    const { tap } = look();
    if (!tap) return null;
    const out = new Float32Array(tap.whole.fftSize);
    tap.whole.getFloatTimeDomainData(out);
    return out;
  }

  let was = false;
  setInterval(() => {
    if (document.hidden || typeof Instruments === 'undefined') return;
    const on = live();
    if (on || was) {
      wakeMeters();
      FxMeter.wake();
      SpectrumFx.wake();
      drawSpectrum();
    }
    was = on;
  }, 60);

  return { level: () => look().level, live, sound };
})();
