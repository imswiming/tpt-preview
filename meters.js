// A level meter beside every track and the master, left and right, lit while the sound plays.
'use strict';

const METER_FLOOR = -54; // dB at the bottom of a meter
let meterShown = new Map(); // element -> the two heights drawn, so they can fall gently
let meterLast = 0, meterAwake = false;

function meterIn(head) {
  let meter = head.querySelector('.meter');
  if (!meter) {
    meter = document.createElement('div');
    meter.className = 'meter';
    meter.title = 'Level, left and right. Red is at or over full scale.';
    meter.append(document.createElement('i'), document.createElement('i'));
    head.append(meter);
  }
  return meter;
}

// The loudest moment of a stretch of sound starting at `at`.
const peaksAt = (chs, at, gain) => [0, 1].map((c) => {
  const ch = chs[Math.min(c, chs.length - 1)];
  let most = 0;
  for (let i = Math.max(0, at), end = Math.min(ch.length, at + 1600); i < end; i++) most = Math.max(most, Math.abs(ch[i]));
  return most * gain;
});

// What each track and the master are putting out now. The live player says; when a finished mix is
// being played there are no separate tracks in it, so theirs are read from their own audio.
function meterLevels() {
  // (Notes played by hand: each track's from the keys, over whatever the song has.)
  const keys = Instruments.live(), speakers = LiveTap.level();
  const most = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  const byHand = (t, levels) => Object.entries(keys?.stems || {})
    .reduce((sum, [id, l]) => (id.split('|').pop() === String(t.id) ? most(sum, l) : sum), levels);
  if (!source) return { tracks: state.tracks.map((t) => byHand(t, [0, 0])), master: speakers };
  const at = Math.round(position()), said = source.live && source.levels;
  const solo = state.tracks.some((t) => t.solo);
  return {
    tracks: state.tracks.map((t) => byHand(t, (() => {
      if (said && said.stems[t.id]) return said.stems[t.id];
      if (t.mute || (solo && !t.solo) || !t.processed) return [0, 0];
      return peaksAt(t.processed, at, t.gain);
    })())),
    master: most(speakers, said ? said.out : made.heard ? peaksAt(made.heard, at, 1) : [0, 0]),
  };
}

function drawMeter(meter, levels, seconds) {
  const was = meterShown.get(meter) || [0, 0];
  const now = levels.map((v, c) => {
    const db = 20 * Math.log10(v + 1e-9), height = Math.max(0, Math.min(1, 1 - db / METER_FLOOR));
    return Math.max(height, was[c] - seconds * 0.9); // falls at about 50 dB a second
  });
  meterShown.set(meter, now);
  [...meter.children].forEach((bar, c) => {
    bar.style.clipPath = `inset(${(1 - now[c]) * 100}% 0 0 0)`;
    bar.classList.toggle('over', levels[c] >= 0.999);
  });
  return now[0] + now[1];
}

// Whether tracks are being played on more than one processor core just now (see pool.js).
function showCores() {
  const box = $('cores'), allowed = !!window.crossOriginIsolated, busy = source && source.live && cores ? cores.busy() : 0;
  const text = busy ? `Multi-core: on (${busy} worker${busy === 1 ? '' : 's'})` : `Multi-core: off (${allowed ? 'ready' : 'not possible here'})`;
  if (box.textContent === text) return;
  box.textContent = text;
  box.title = allowed
    ? `Tracks with effects or instruments are played by workers on other cores while playing (this computer reports ${navigator.hardwareConcurrency}).`
    : 'This address doesn\'t allow it. Opening the app with serve.cmd will; a file opened from disk never can.';
}

// How busy the audio thread is, as the live player last reported it.
function showCpu() {
  const load = source && source.live ? source.cpu : null, box = $('cpu');
  const text = load == null ? 'CPU –' : `CPU ${Math.round(load * 100)}%`, threads = source && source.threads;
  if (threads?.workers) box.title = `The busiest thread: audio ${Math.round(threads.audio * 100)}%, busiest worker ${Math.round(threads.workers * 100)}%. Near 100% it starts to crackle.`;
  if (box.textContent !== text) box.textContent = text;
  box.classList.toggle('high', load >= 0.8);
}

function drawMeters() {
  const time = performance.now();
  showCpu();
  showCores();
  const seconds = Math.min(0.1, (time - meterLast) / 1000);
  meterLast = time;
  const levels = meterLevels();
  if (meterShown.size > 40) meterShown = new Map(); // lanes are remade often
  let lit = 0;
  [...$('lanes').children].forEach((lane, i) => { lit += drawMeter(meterIn(lane.querySelector('.head')), levels.tracks[i] || [0, 0], seconds); });
  lit += drawMeter(meterIn($('outputLane').querySelector('.head')), levels.master, seconds);
  // Keeps going after a stop until the bars have fallen.
  meterAwake = !!source || lit > 0;
  if (meterAwake) Frame.ask(drawMeters);
}

const wakeMeters = () => {
  if (!meterAwake) { meterAwake = true; meterLast = performance.now(); Frame.ask(drawMeters); }
};
new MutationObserver(wakeMeters).observe($('play'), { childList: true });
// The empty meters are there from the start, and again whenever the lanes are remade.
new MutationObserver(wakeMeters).observe($('lanes'), { childList: true });
wakeMeters();
