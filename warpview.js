// The clip view in the dock: an audio clip's warp mode and markers, tempo, reverse, fade, gain and
// pitch. It is the waveform editor's other tab. The sums are in warp.js, run in a worker.
// A clip that has been through here keeps `wx`: { src: the recording it is made from, set, markers,
// own: the recording's tempo, bpm: the tempo it was last made for }, and `src` is what comes of it,
// so that it plays, exports and saves like any other clip. Nothing in it is changed in place.
'use strict';

const ClipView = (() => {
  const el = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const MODE_NAMES = { beats: 'Beats', tones: 'Tones', texture: 'Texture', repitch: 'Re-pitch', complex: 'Complex', pro: 'Complex Pro' };
  const MODE_NOTES = {
    beats: 'For drums and loops: each piece between hits is played as recorded from its new place.',
    tones: 'For one clear pitch: overlapping grains, each taken where it carries on best.',
    texture: 'For pads and noise: overlapping grains, scattered by Flux.',
    repitch: 'Like tape: pitch follows speed.',
    complex: 'For whole mixes: an FFT (phase vocoder) stretch. Slower to make.',
    pro: 'Complex, with the formants held while the pitch moves. Slowest.',
  };
  const RULER = 16, BRACE = 12, MARKS = 16, TOP = RULER + BRACE + MARKS, SLIP = 11;

  // ------------------------------------------------------------------- making the sound

  let worker = null, jobs = 0;
  const waiting = new Map(), sent = new Map(); // recording sent to the worker -> its number there
  function startWorker() {
    const body = `const W = (${warpKernel.toString()})(null);
      const held = new Map();
      onmessage = (e) => {
        const m = e.data;
        if (m.src) { held.set(m.id, { src: m.src, mix: W.mono(m.src) }); while (held.size > 3) held.delete(held.keys().next().value); return; }
        const h = held.get(m.id);
        if (!h) return postMessage({ job: m.job, lost: true });
        try {
          const made = m.pieces.map((p) => W.render(h.src, p, m.set, m.sr, h.mix));
          postMessage({ job: m.job, made }, made.flat().map((a) => a.buffer));
        } catch (error) { postMessage({ job: m.job, error: String(error) }); }
      };`;
    worker = new Worker(URL.createObjectURL(new Blob([body], { type: 'text/javascript' })));
    worker.onmessage = (e) => { const w = waiting.get(e.data.job); waiting.delete(e.data.job); if (w) w(e.data); };
  }
  let numbered = 0;
  const numbers = new WeakMap();
  const numberOf = (thing) => numbers.get(thing) || numbers.set(thing, ++numbered).get(thing);
  async function inWorker(src, pieces, set, sr) {
    if (!worker) startWorker();
    const id = numberOf(src[0]);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!sent.has(id)) { worker.postMessage({ id, src }); sent.set(id, true); }
      const job = ++jobs;
      const answer = await new Promise((done) => { waiting.set(job, done); worker.postMessage({ job, id, pieces, set, sr }); });
      if (answer.made) return answer.made;
      if (answer.error) throw new Error(answer.error);
      sent.delete(id); // the worker has let it go: send it again
    }
    throw new Error('The warp worker lost the recording.');
  }

  const reversedOf = new WeakMap();
  const viewOf = (src, reverse) => {
    if (!reverse) return src;
    if (!reversedOf.has(src[0])) reversedOf.set(src[0], src.map((ch) => ch.slice().reverse()));
    return reversedOf.get(src[0]);
  };
  const hitCache = new WeakMap();
  function hitsIn(src) {
    if (!hitCache.has(src[0])) hitCache.set(src[0], DSP.detectOnsets(DSP.mono(src), state.sr));
    return hitCache.get(src[0]);
  }
  const needsHits = (set) => set.on && set.mode === 'beats' && set.preserve === 'transients';
  const planOf = (wx, bpm) => {
    const src = viewOf(wx.src, wx.set.reverse);
    return Warp.plan(src[0].length, wx.set, wx.markers, state.sr, bpm, wx.own, needsHits(wx.set) ? hitsIn(src) : []);
  };
  const neutral = (set) => !set.on && !set.reverse && !set.gain && Warp.pitchRatio(set) === 1;

  const pieces = new WeakMap(); // recording -> key -> rendered channels, kept while there is room
  async function makeSound(wx, bpm) {
    const src = viewOf(wx.src, wx.set.reverse);
    if (neutral(wx.set)) return src;
    const plan = planOf(wx, bpm), set = { ...wx.set };
    let kept = pieces.get(src[0]);
    if (!kept) pieces.set(src[0], (kept = new Map()));
    const keys = plan.pieces.map((p) => Warp.keyOf(p, set));
    const want = plan.pieces.map((p, i) => (kept.has(keys[i]) ? null : i)).filter((i) => i !== null);
    const made = plan.pieces.map((p, i) => kept.get(keys[i]));
    if (want.length) {
      const fresh = await inWorker(src, want.map((i) => plan.pieces[i]), set, state.sr);
      want.forEach((i, n) => { made[i] = fresh[n]; kept.set(keys[i], fresh[n]); });
      // Room for about three takes of the whole recording.
      let total = 0;
      for (const v of kept.values()) total += v[0].length;
      for (const [k, v] of kept) { if (total <= 3 * src[0].length + plan.total || keys.includes(k)) continue; kept.delete(k); total -= v[0].length; }
    }
    return Warp.assemble(made, plan, src.length, set, state.sr);
  }

  // ------------------------------------------------------------------- the clip

  // What a clip is made from and how, whether or not it has been through here.
  function wxOf(clip) {
    if (clip.wx) return clip.wx;
    const raw = original(clip), own = clip.warp || tempoOf(clip) || grid().bpm;
    // (One the toolbar's Warp stretched is taken back to its recording and warped the same way.)
    const set = { ...Warp.DEFAULTS, on: !!clip.raw };
    return { src: raw.src, set, markers: [{ s: 0, b: 0 }], own, bpm: clip.to || grid().bpm, raw: { from: raw.from, len: raw.len } };
  }
  // The stretch of the recording (as it is read: reversed or not) that a clip's window plays.
  function windowOf(clip) {
    const wx = wxOf(clip);
    if (!clip.wx) {
      const at = clip.raw ? { from: wx.raw.from, len: wx.raw.len } : { from: clip.from, len: clip.len };
      return [at.from, at.from + at.len];
    }
    // (One cut short by the clip after it, and not touched since, still means to play all it did.)
    if (wx.held && wx.held.from === clip.from && wx.held.len === clip.len) return wx.held.span.slice();
    const plan = planOf(wx, wx.bpm);
    return [Warp.toSource(plan.anchors, clip.from + plan.t0), Warp.toSource(plan.anchors, clip.from + clip.len + plan.t0)];
  }
  // The clip as it comes out of `wx` at `bpm`, playing the same stretch of the recording.
  async function remade(clip, wx, bpm, span = windowOf(clip)) {
    wx = { ...wx, bpm };
    delete wx.raw; delete wx.held;
    const src = await makeSound(wx, bpm), total = src[0].length, plan = planOf(wx, bpm);
    const at = (s) => Warp.toOut(plan.anchors, s) - plan.t0;
    const from = clamp(Math.round(at(span[0])), 0, total - 1), len = clamp(Math.round(at(span[1])) - from, 1, total - from);
    const next = { ...clip, src, from, len, wx };
    delete next.raw; delete next.warp; delete next.to; delete next.wave;
    return next;
  }
  // A clip drawn on after it was warped: the drawing is kept by starting again from what is heard.
  function rebased(clip) {
    if (!clip.wave || !clip.wx) return clip.wx ? clip : { ...clip };
    const wx = clip.wx, plan = planOf(wx, wx.bpm);
    const markers = wx.set.on ? wx.markers.map((m) => ({ s: clamp(Math.round(Warp.toOut(plan.anchors, m.s) - plan.t0), 0, clip.src[0].length), b: (Warp.toOut(plan.anchors, m.s) - plan.t0) / ((state.sr * 60) / wx.bpm) })) : [{ s: 0, b: 0 }];
    return { ...clip, wx: { ...wx, held: undefined, src: clip.src, markers, own: wx.set.on ? wx.bpm : wx.own, set: { ...wx.set, reverse: false, gain: 0, st: 0, cents: 0, tape: 0, leadSt: 0 } } };
  }

  // Where the clip's window starts, in the markers' time (beat 0 of the clip's warp is 0).
  const startOf = (clip) => { const wx = wxOf(clip); return Warp.toOut(planOf(wx, wx.bpm).anchors, windowOf(clip)[0]); };

  // ------------------------------------------------------------------- applying

  let on = null; // { track, clip, at }
  function find() {
    if (!on || !state.tracks.includes(on.track)) return null;
    const list = clipsOf(on.track);
    const c = list.includes(on.clip) ? on.clip
      : list.find((x) => x.at === on.at && x.wx && on.clip.wx && x.wx.src === on.clip.wx.src) || list.find((x) => x.at === on.at)
      || list.find((x) => x.at < on.at + on.clip.len && x.at + x.len > on.at);
    if (c) Object.assign(on, { clip: c, at: c.at });
    return c || null;
  }

  // The change being made: shown at once, heard as soon as it is made. Only the latest is made.
  let pending = null, working = false, idle = [];
  const latest = () => (pending ? pending.wx : find() && wxOf(find()));
  // `hold`: a marker is being moved, so what it doesn't touch stays where it is in the song.
  function change(edit, hold = false) {
    const clip = pending ? pending.clip : find();
    if (!clip) return;
    const clean = rebased(clip);
    const base = pending ? pending.wx : wxOf(clean);
    const span = pending ? pending.span : windowOf(clean);
    const result = edit(base, span);
    if (!result) return;
    pending = { clip, track: on.track, wx: result.wx, span: result.span || span, hold,
      abs: pending && pending.hold ? pending.abs : hold ? startOf(clean) : 0 };
    render();
    panel();
    if (!working) work();
  }
  const settle = () => (working ? new Promise((done) => idle.push(done)) : Promise.resolve());
  async function work() {
    working = true;
    info('Working…');
    try {
      while (pending) {
        const job = pending, started = performance.now();
        const clip = job.track.clips.includes(job.clip) ? job.clip : find();
        if (!clip) { pending = null; break; }
        const bpm = grid().bpm;
        const next = await remade(clip, job.wx, bpm, job.span);
        if (!job.track.clips.includes(clip)) { pending = null; break; } // undone or moved away
        // Growing must not eat the clip after it.
        const after = job.track.clips.filter((c) => c !== clip && c.at >= clip.at + clip.len).reduce((n, c) => Math.min(n, c.at), Infinity);
        if (job.hold) next.at = Math.max(0, Math.round(clip.at + startOf(next) - job.abs));
        if (next.at + next.len > after) {
          next.len = Math.max(1, after - next.at);
          next.wx = { ...next.wx, held: { span: job.span.slice(), from: next.from, len: next.len } };
        }
        remember();
        job.track.clips = job.track.clips.map((c) => (c === clip ? next : c));
        if (on && on.track === job.track) Object.assign(on, { clip: next, at: next.at });
        commitWave(job.track);
        if (pending === job) pending = null;
        else Object.assign(pending, { clip: next, abs: startOf(next) });
        lastMs = performance.now() - started;
      }
      info(`Ready (${Math.round(lastMs)} ms)`);
    } catch (error) {
      pending = null;
      info(error.message);
      console.error(error);
    }
    working = false;
    idle.splice(0).forEach((done) => done());
    if (shown()) { panel(); render(); }
  }
  let lastMs = 0;

  // Warped clips made again for a new tempo, keeping to their beats (clips.js, followTempo).
  async function follow() {
    const bpm = grid().bpm, tracks = new Set();
    for (const track of state.tracks.filter((t) => !t.midi)) {
      for (const clip of (track.clips || []).filter((c) => c.wx && c.wx.set.on && c.wx.bpm !== bpm)) {
        const clean = rebased(clip);
        const next = await remade(clip, clean.wx, bpm, windowOf(clip));
        next.at = Math.round((clip.at * clip.wx.bpm) / bpm);
        if (!track.clips.includes(clip)) continue;
        track.clips = track.clips.map((c) => (c === clip ? next : c));
        if (on && on.clip === clip) Object.assign(on, { clip: next, at: next.at });
        tracks.add(track);
      }
    }
    if (tracks.size) commit([...tracks]);
  }

  // The toolbar's Warp button, for clips that have been through here.
  function toolbar(list) {
    if (!list.some((l) => l.clip.wx)) return false;
    const off = list.every((l) => (l.clip.wx ? l.clip.wx.set.on : !!l.clip.raw));
    (async () => {
      const bpm = grid().bpm, tracks = new Set();
      remember();
      for (const { t, clip } of list) {
        const clean = rebased(clip), wx = wxOf(clean);
        const next = await remade(clip, { ...wx, set: { ...wx.set, on: !off } }, bpm, windowOf(clip));
        if (!t.clips.includes(clip)) continue;
        t.clips = t.clips.map((c) => (c === clip ? next : c));
        tracks.add(t);
      }
      commit([...tracks]);
      status(off ? 'Warp removed.' : `Warped to ${bpm} BPM.`);
    })();
    return true;
  }

  // ------------------------------------------------------------------- the edits

  const setting = (key, value) => change((wx, span) => {
    const set = { ...wx.set, [key]: value };
    if (key !== 'reverse' || value === wx.set.reverse) return { wx: { ...wx, set } };
    // Turned round: markers and the window are mirrored with the sound.
    const len = wx.src[0].length, spb = (state.sr * 60) / wx.bpm;
    const plan = planOf({ ...wx, set: { ...wx.set, on: true, stretch: false, mode: 'complex' } }, wx.bpm), ends = (plan.t0 + Warp.toOut(plan.anchors, len)) / spb;
    // (A slice's pitch goes with its sound: it now starts at what was its end.)
    const old = wx.markers, before = (j) => (j > 0 ? old[j - 1].st || 0 : wx.set.leadSt || 0);
    const markers = old.length > 1 ? old.map((m, j) => ({ s: len - m.s, b: ends - m.b, st: before(j) })).sort((a, b) => a.s - b.s) : [{ s: 0, b: 0, st: old[0]?.st || 0 }];
    return { wx: { ...wx, set: old.length > 1 ? { ...set, leadSt: old[old.length - 1].st || 0 } : set, markers }, span: [len - span[1], len - span[0]] };
  });
  // The recording's own tempo: its beats are counted again.
  const setOwn = (own) => change((wx) => {
    own = clamp(Math.round(own * 100) / 100, 20, 999);
    const by = own / wx.own;
    return { wx: { ...wx, own, markers: wx.markers.map((m) => ({ ...m, b: wx.markers[0].b + (m.b - wx.markers[0].b) * by })) } };
  });
  // The warp slice picked in the picture: the number of the marker it starts at (-1: before the
  // first), or none.
  let slice = null;
  const sliceSt = (wx) => (slice < 0 ? wx.set.leadSt : wx.markers[slice]?.st) || 0;
  const setSlice = (st) => change((wx) => {
    if (slice === null || slice >= wx.markers.length) return null;
    if (slice < 0) return { wx: { ...wx, set: { ...wx.set, leadSt: st } } };
    return { wx: { ...wx, markers: wx.markers.map((m, i) => (i === slice ? { ...m, st } : m)) } };
  });
  const sliceAt = (d, t) => {
    const s = d.source(clamp(t, d.t0, d.t0 + d.total));
    let i = d.wx.markers.length - 1;
    while (i >= 0 && d.wx.markers[i].s > s) i--;
    return i;
  };
  const reset = () => change((wx, span) => ({ wx: { ...wx, set: { ...Warp.DEFAULTS }, markers: [{ s: 0, b: 0 }] }, span }));

  // ------------------------------------------------------------------- the picture

  let box = null, canvas, tab = 'warp', view = [0, 1], drag = null;
  try { tab = localStorage.getItem('clipTab') || 'warp'; } catch { /* no storage: the warp view */ }

  // Where things are for the clip as it is being changed. `t` is time in the result, in samples
  // from the warp's beat 0 (so a marker stays put while others are moved).
  function shape() {
    const clip = pending ? pending.clip : find();
    if (!clip) return null;
    const clean = pending ? null : rebased(clip);
    const wx = pending ? pending.wx : wxOf(clean), bpm = grid().bpm, plan = planOf(wx, bpm), src = viewOf(wx.src, wx.set.reverse);
    const at = (s) => Warp.toOut(plan.anchors, s);
    const span = pending ? pending.span : windowOf(clean);
    // (While an end of the window is being dragged, the window shown is the one being made.)
    const win = drag && drag.win;
    const from = win ? win.from + plan.t0 : at(span[0]), len = win ? win.len : at(span[1]) - at(span[0]), spb = (state.sr * 60) / bpm;
    // The song time of t is song + t: the window's start sits where the clip does.
    const song = (win ? win.at : clip.at) + on.track.offset - (pending && pending.hold ? pending.abs : from), beat0 = grid().offset * state.sr;
    return { clip, wx, src, plan, at, source: (t) => Warp.toSource(plan.anchors, t), t0: plan.t0, total: plan.total, from, len, spb, song, beat0 };
  }

  const peaks = new WeakMap();
  function peaksOf(src) {
    if (!peaks.has(src[0])) {
      const n = Math.ceil(src[0].length / 128), lo = new Float32Array(n), hi = new Float32Array(n);
      for (const ch of src) for (let i = 0; i < ch.length; i++) { const k = i >> 7, v = ch[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      peaks.set(src[0], { lo, hi });
    }
    return peaks.get(src[0]);
  }

  const css = (name, other) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || other;
  const X = (t, w) => ((t - view[0]) / (view[1] - view[0])) * w;
  const T = (x, w) => view[0] + (x / w) * (view[1] - view[0]);
  // The grid's step in beats, as fine as the zoom leaves room for.
  const division = (d, w) => [1 / 16, 0.125, 0.25, 0.5, 1, 4, 16, 64].find((b) => ((b * d.spb) / (view[1] - view[0])) * w >= 14) || 256;

  function render() {
    if (!shown() || !canvas.clientWidth) return;
    const d = shape();
    if (!d) return;
    const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    const g = canvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const text = css('--text', '#eee'), dim = css('--dim', '#999'), line = css('--line', '#333'), accent = css('--accent', '#ff9d2e'), wave = css('--wave', '#4cc2ff');
    g.clearRect(0, 0, w, h);
    g.fillStyle = laneColour();
    g.fillRect(0, 0, w, h);
    // Outside the clip's window.
    g.fillStyle = 'rgba(128,128,128,.14)';
    g.fillRect(0, TOP, Math.max(0, X(d.from, w)), h - TOP);
    g.fillRect(X(d.from + d.len, w), TOP, w, h - TOP);
    // Alternate beats shaded.
    const inBeats = (t) => (d.song + t - d.beat0) / d.spb;
    beatShade(g, w, h, inBeats(view[0]), inBeats(view[1]), { top: TOP, lines: false });
    // The bar ruler, on the song's grid.
    const step = division(d, w), d0 = step * d.spb, first = Math.ceil((d.song + view[0] - d.beat0) / d0);
    g.font = '10px system-ui';
    g.textBaseline = 'middle';
    for (let k = first; ; k++) {
      const beat = k * step, x = X(beat * d.spb + d.beat0 - d.song, w);
      if (x > w) break;
      const bar = Math.abs(beat / 4 - Math.round(beat / 4)) < 1e-6, whole = Math.abs(beat - Math.round(beat)) < 1e-6;
      g.fillStyle = line;
      g.globalAlpha = bar ? 1 : whole ? 0.75 : 0.4;
      g.fillRect(x, bar ? 0 : RULER, 1, h);
      g.globalAlpha = 1;
      if (bar || (whole && (d.spb / (view[1] - view[0])) * w > 44)) {
        g.fillStyle = bar ? text : dim;
        const inBar = ((Math.round(beat) % 4) + 4) % 4;
        g.fillText(bar ? `${Math.floor(Math.round(beat) / 4) + 1}` : `${Math.floor(beat / 4) + 1}.${inBar + 1}`, x + 3, RULER / 2);
      }
    }
    // The loop brace: the song's loop, where it falls on this clip.
    g.fillStyle = line;
    g.fillRect(0, RULER + BRACE - 1, w, 1);
    const loop = drag && drag.loop ? drag.loop : state.loop;
    if (loop) {
      const a = X(loop[0] - d.song, w), b = X(loop[1] - d.song, w);
      g.fillStyle = accent;
      g.globalAlpha = el('loop') && !el('loop').checked ? 0.35 : 0.85;
      g.fillRect(a, RULER + 2, b - a, BRACE - 5);
      g.fillRect(a, RULER, 2, BRACE - 1);
      g.fillRect(b - 2, RULER, 2, BRACE - 1);
      g.globalAlpha = 1;
    }
    // The wave, drawn from the recording through the markers, so it stretches as they are dragged.
    const p = peaksOf(d.src), mid = TOP + (h - TOP) / 2, high = ((h - TOP) / 2 - 2) * Math.min(4, 10 ** (d.wx.set.gain / 20));
    const x0 = d.src[0], x1 = d.src[d.src.length - 1];
    g.fillStyle = wave;
    for (let x = 0; x < w; x++) {
      const t0 = T(x, w), t1 = T(x + 1, w);
      if (t1 < d.t0 || t0 > d.t0 + d.total) continue;
      let a = clamp(d.source(Math.max(d.t0, t0)), 0, x0.length - 1), b = clamp(d.source(Math.min(d.t0 + d.total, t1)), a, x0.length - 1);
      let lo = 0, hi = 0;
      if (b - a > 256) for (let k = a >> 7; k <= b >> 7; k++) { if (p.lo[k] < lo) lo = p.lo[k]; if (p.hi[k] > hi) hi = p.hi[k]; }
      else {
        lo = Infinity; hi = -Infinity;
        for (let i = Math.floor(a); i <= Math.ceil(b) && i < x0.length; i++) { const v = (x0[i] + x1[i]) / 2; if (v < lo) lo = v; if (v > hi) hi = v; }
      }
      const y0 = clamp(mid - hi * high, TOP, h), y1 = clamp(mid - lo * high, TOP, h);
      g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }
    // Hits found in the recording: small ticks.
    if (d.wx.set.on) {
      g.fillStyle = dim;
      for (const s of hitsIn(d.src)) {
        const x = X(d.at(s), w);
        if (x < -4 || x > w + 4) continue;
        g.beginPath();
        g.moveTo(x - 3.5, TOP - 7); g.lineTo(x + 3.5, TOP - 7); g.lineTo(x, TOP - 1);
        g.fill();
      }
      // Warp markers: flags, with a line down the wave.
      d.wx.markers.forEach((m, i) => {
        const x = X(d.at(m.s), w);
        g.fillStyle = accent;
        g.fillRect(x, RULER + BRACE, 1.5, h);
        g.fillRect(x - 4, RULER + BRACE + 1, 9, 8);
        g.beginPath();
        g.moveTo(x - 4, RULER + BRACE + 9); g.lineTo(x + 5, RULER + BRACE + 9); g.lineTo(x + 0.75, RULER + BRACE + 13);
        g.fill();
        if (drag && drag.marker === i) {
          g.fillStyle = text;
          const beat = (d.song + d.at(m.s) - d.beat0) / d.spb;
          g.fillText(`${Math.floor(beat / 4) + 1}.${(Math.floor(beat) % 4) + 1}.${((beat % 1) * 4 + 1).toFixed(2)}`, x + 8, TOP + 9);
        }
      });
    }
    // The picked slice, and the pitch of any slice that has its own.
    if (d.wx.set.on) {
      const marks = d.wx.markers;
      for (let i = -1; i < marks.length; i++) {
        const s0 = i < 0 ? 0 : marks[i].s, s1 = i + 1 < marks.length ? marks[i + 1].s : d.src[0].length;
        const st = (i < 0 ? d.wx.set.leadSt : marks[i].st) || 0;
        if (s1 <= s0 || (i !== slice && !st)) continue;
        const a = X(d.at(s0), w), b = X(d.at(s1), w);
        if (i === slice) {
          g.fillStyle = accent;
          g.globalAlpha = 0.18;
          g.fillRect(a, TOP, b - a, h - TOP - SLIP);
          g.globalAlpha = 1;
        }
        if (st) { g.fillStyle = text; g.fillText(`${st > 0 ? '+' : ''}${st} st`, Math.max(a, 0) + 8, TOP + 22); }
      }
    }
    // The window's ends, and the bar along the foot that slides the sound under it.
    const wa = X(d.from, w), wb = X(d.from + d.len, w);
    g.fillStyle = accent;
    g.fillRect(wa, TOP, 2, h - TOP);
    g.fillRect(wb - 2, TOP, 2, h - TOP);
    g.globalAlpha = 0.45;
    g.fillRect(wa, h - SLIP, wb - wa, SLIP);
    g.globalAlpha = 1;
    // Where the song is.
    const now = X(position() - d.song, w);
    if (now >= 0 && now <= w) { g.fillStyle = text; g.fillRect(now, 0, 1, h); }
  }

  function look(from, length) {
    const d = shape();
    if (!d) return;
    const most = d.total * 1.1 + state.sr;
    length = clamp(length, 64, most);
    const first = Math.min(d.t0, d.from), last = d.t0 + d.total;
    from = clamp(from, Math.min(first, last - length) - length * 0.05, Math.max(first, last - length * 0.5));
    view = [from, from + length];
    render();
  }
  const fit = () => { const d = shape(); if (d) look(d.from - d.len * 0.02, d.len * 1.04); };

  // ------------------------------------------------------------------- the mouse

  const spot = (e) => {
    const r = canvas.getBoundingClientRect(), w = canvas.clientWidth, h = canvas.clientHeight;
    return { x: ((e.clientX - r.left) / r.width) * w, y: ((e.clientY - r.top) / r.height) * h, w, h };
  };
  function markerAt(d, q) {
    if (!d.wx.set.on || q.y < RULER + BRACE) return -1;
    let best = -1, near = 7;
    d.wx.markers.forEach((m, i) => { const away = Math.abs(X(d.at(m.s), q.w) - q.x); if (away < near) { near = away; best = i; } });
    return best;
  }
  // The window's start or end under the pointer, or ('slip') the bar along its foot.
  function windowAt(d, q) {
    if (q.y < TOP || (d.clip.raw && !d.clip.wx) || d.clip.wave && d.clip.wx) return '';
    const a = X(d.from, q.w), b = X(d.from + d.len, q.w);
    if (Math.abs(q.x - a) < 7 && Math.abs(q.x - a) <= Math.abs(q.x - b)) return 'start';
    if (Math.abs(q.x - b) < 7) return 'end';
    return q.y > q.h - SLIP && q.x > a && q.x < b ? 'slip' : '';
  }
  // A song position on the grid (unless Shift).
  function snapped(d, t, w, free) {
    if (free) return t;
    const step = division(d, w) * d.spb, song = d.song + t - d.beat0;
    return Math.round(song / step) * step - d.song + d.beat0;
  }

  function down(e) {
    const d = shape();
    if (!d) return;
    const q = spot(e);
    e.preventDefault();
    if (e.button === 1) {
      return middleDrag(canvas, e, () => ({ from: view[0], span: view[1] - view[0] }), look);
    } else if (e.button !== 0) {
      return;
    } else if (q.y >= RULER && q.y < RULER + BRACE) {
      const t = (x) => snapped(d, T(x, q.w), q.w, false) + d.song;
      const loop = state.loop, a = loop && X(loop[0] - d.song, q.w), b = loop && X(loop[1] - d.song, q.w);
      if (loop && Math.abs(q.x - a) < 6) drag = { loop: loop.slice(), end: 0 };
      else if (loop && Math.abs(q.x - b) < 6) drag = { loop: loop.slice(), end: 1 };
      else if (loop && q.x > a && q.x < b) drag = { loop: loop.slice(), move: loop.slice(), x: q.x };
      else drag = { loop: [t(q.x), t(q.x)], anchor: t(q.x) };
    } else {
      const i = markerAt(d, q), edge = windowAt(d, q);
      if (i >= 0) drag = { marker: i, d, x: q.x, moved: false };
      else if (edge) drag = { edge, d, x: q.x, clip: d.clip, track: on.track, win: null };
      else {
        // A press on the wave picks that warp slice, to pitch it on its own.
        if (d.wx.set.on && q.y >= TOP) { slice = sliceAt(d, T(q.x, q.w)); panel(true); render(); }
        return;
      }
    }
    canvas.setPointerCapture(e.pointerId);
    render();
  }
  function move(e) {
    const d = shape();
    if (!d) return;
    const q = spot(e);
    if (!drag) { const edge = windowAt(d, q); canvas.style.cursor = markerAt(d, q) >= 0 || (q.y >= RULER && q.y < RULER + BRACE) || edge === 'start' || edge === 'end' ? 'ew-resize' : edge ? 'grab' : 'default'; return; }
    if (drag.edge) {
      // In the picture's own time: the clip's sound is `t - t0` into its recording.
      const was = drag.d, k = (view[1] - view[0]) / q.w, by = (q.x - drag.x) * k, clip = drag.clip;
      let to = drag.edge === 'end' ? clip.from + clip.len + by : clip.from + by;
      if (!e.altKey && !e.shiftKey) {
        const song = was.song + was.t0 + (drag.edge === 'slip' ? clip.from : to);
        to += snapBy(song, k) - song;
      }
      drag.win = windowed(drag.track, clip, drag.edge, to);
      render();
    } else if (drag.pan) {
      const length = drag.pan[1] - drag.pan[0];
      look(drag.pan[0] - ((q.x - drag.x) / q.w) * length, length);
    } else if (drag.loop) {
      const t = snapped(d, T(q.x, q.w), q.w, e.shiftKey) + d.song;
      if (drag.move) {
        const by = t - (snapped(d, T(drag.x, q.w), q.w, e.shiftKey) + d.song);
        drag.loop = drag.move.map((v) => Math.max(0, Math.round(v + by)));
      } else if (drag.anchor !== undefined) drag.loop = [Math.min(drag.anchor, t), Math.max(drag.anchor, t)].map((v) => Math.max(0, Math.round(v)));
      else drag.loop[drag.end] = Math.max(0, Math.round(drag.end ? Math.max(t, drag.loop[0] + 100) : Math.min(t, drag.loop[1] - 100)));
      render();
    } else if (drag.marker !== undefined) {
      if (!drag.moved && Math.abs(q.x - drag.x) < 3) return;
      drag.moved = true;
      const t = snapped(d, T(q.x, q.w), q.w, e.shiftKey), i = drag.marker;
      // (How far slices' pitches have moved this marker from its beat.)
      const moved = drag.shift ??= d.at(d.wx.markers[i].s) - d.wx.markers[i].b * d.spb;
      change((wx) => {
        const marks = wx.markers.slice(), least = 1 / 64;
        let b = (t - moved) / d.spb;
        if (i > 0) b = Math.max(b, marks[i - 1].b + least);
        if (i < marks.length - 1) b = Math.min(b, marks[i + 1].b - least);
        if (Math.abs(b - marks[i].b) < 1e-7) return null;
        marks[i] = { ...marks[i], b };
        return { wx: { ...wx, markers: marks } };
      }, true);
    }
  }
  function up() {
    if (drag && drag.loop) {
      const [a, b] = drag.loop;
      if (b - a > 100) setLoop([a, b]);
    }
    if (drag && drag.win) on.clip = rewindow(drag.track, drag.clip, drag.win);
    drag = null;
    render();
  }

  // A marker at this spot of the picture, made or (on one) taken away.
  function place(d, q) {
    const i = markerAt(d, q);
    if (i >= 0) return remove(i);
    let t = T(q.x, q.w);
    let s = d.source(clamp(t, d.t0, d.t0 + d.total));
    // Onto a hit, if one is right there.
    const near = hitsIn(d.src).reduce((best, h) => (Math.abs(X(d.at(h), q.w) - q.x) < Math.abs(best - q.x) ? X(d.at(h), q.w) : best), Infinity);
    if (Math.abs(near - q.x) < 6) s = hitsIn(d.src).find((h) => X(d.at(h), q.w) === near);
    s = Math.round(clamp(s, 0, d.src[0].length));
    change((wx) => {
      // With warp off this turns it on.
      const base = wx.set.on ? wx : { ...wx, set: { ...wx.set, on: true }, markers: [{ s: 0, b: 0 }] };
      const plan = planOf(base, grid().bpm), b = Warp.toOut(plan.anchors.base || plan.anchors, s) / ((state.sr * 60) / grid().bpm);
      if (base.markers.some((m) => Math.abs(m.s - s) < state.sr * 0.005)) return null;
      // (Both halves of a split slice keep its pitch.)
      const into = base.markers.filter((m) => m.s <= s).pop(), st = (into ? into.st : base.set.leadSt) || 0;
      slice = null;
      return { wx: { ...base, markers: [...base.markers, { s, b, st }].sort((a, c) => a.s - c.s) } };
    });
  }
  const remove = (i) => change((wx) => {
    if (wx.markers.length < 2) return null;
    slice = null;
    return { wx: { ...wx, markers: wx.markers.filter((m, n) => n !== i) } };
  });

  function wheel(e) {
    e.preventDefault();
    const q = spot(e), length = view[1] - view[0];
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) look(view[0] + ((e.deltaX || e.deltaY) / q.w) * length, length);
    else {
      const by = Math.exp(clamp(e.deltaY, -240, 240) * 0.002), at = T(q.x, q.w), to = length * by;
      look(at - (q.x / q.w) * to, to);
    }
  }

  // ------------------------------------------------------------------- the panel

  const info = (text) => { if (box) el('cvInfo').textContent = text; };
  const button = (textContent, title, onclick, className = '') => make('button', { textContent, title, onclick, className });
  const row = (...kids) => make('div', { className: 'cvRow' }, ...kids);
  function slider(id, label, min, max, value, step, show, set, title = label) {
    const out = make('output', { textContent: show(value) });
    const input = make('input', { type: 'range', id, min, max, step, value, title });
    input.value = value;
    input.oninput = () => { out.textContent = show(Number(input.value)); set(Number(input.value)); };
    return make('label', { title, className: 'cvSlider' }, make('span', { textContent: label }), input, out);
  }
  function select(id, options, value, set, title) {
    const s = make('select', { id, title }, ...options.map(([v, name]) => new Option(name, v)));
    s.value = value;
    s.onchange = () => { set(s.value); s.blur(); };
    return s;
  }

  const semis = (v) => `${v > 0 ? '+' : ''}${v} st`;
  let drawnPanel = '';
  function panel(force) {
    const d = box && shape();
    if (!d) return;
    const { set, own } = d.wx;
    el('cvName').textContent = `${d.clip.name || on.track.name} · ${on.track.name}`;
    // A control being dragged isn't made again under the hand.
    const signature = `${slice}|${slice === null ? '' : sliceSt(d.wx)}|${set.st}|${set.cents}|${set.tape}|${!!set.stretch}|${set.on}|${set.mode}|${set.preserve}|${set.loop}|${set.reverse}|${set.fade}|${own}|${d.clip.wave ? 1 : 0}`;
    const held = el('cvPanel').contains(document.activeElement) && document.activeElement.type === 'range';
    if (!force && (signature === drawnPanel || held || holding)) return;
    drawnPanel = signature;
    const toggle = (text, key, title) => button(text, title, () => setting(key, !latest().set[key]), set[key] ? 'on' : '');
    const mode = [];
    if (set.mode === 'beats') {
      mode.push(row(make('span', { textContent: 'Preserve' }), select('cvPreserve', [['transients', 'Transients'], ...Object.keys(Warp.DIVISIONS).map((k) => [k, k])], set.preserve, (v) => setting('preserve', v), 'Where the pieces are cut')),
        row(make('span', { textContent: 'Fill gaps' }), select('cvLoop', [['off', 'Off'], ['forward', 'Loop forward'], ['pingpong', 'Back and forth']], set.loop, (v) => setting('loop', v), 'What a slowed piece does when it runs out')),
        slider('cvEnv', 'Envelope', 0, 100, set.env, 1, (v) => `${v}`, (v) => setting('env', v), 'Transient envelope: lower shortens each hit’s tail'));
    } else if (set.mode === 'tones') mode.push(slider('cvGrain', 'Grain size', 10, 150, set.grain, 1, (v) => `${v} ms`, (v) => setting('grain', v)));
    else if (set.mode === 'texture') {
      mode.push(slider('cvTexture', 'Grain size', 20, 300, set.texture, 1, (v) => `${v} ms`, (v) => setting('texture', v)),
        slider('cvFlux', 'Flux', 0, 100, set.flux, 1, (v) => `${v}%`, (v) => setting('flux', v), 'How far the grains are scattered'));
    } else if (set.mode === 'pro') {
      mode.push(slider('cvFormants', 'Formants', 0, 100, set.formants, 1, (v) => `${v}%`, (v) => setting('formants', v), 'How much the tone’s outline stays where it was as the pitch moves'),
        slider('cvEnvelope', 'Envelope', 8, 256, set.envelope, 1, (v) => `${v}`, (v) => setting('envelope', v), 'Detail of that outline: lower suits high sounds, higher suits low ones'));
    }
    const bpm = make('input', { type: 'number', id: 'cvBpm', min: 20, max: 999, step: 0.01, value: Math.round(own * 100) / 100, title: 'The recording’s own tempo' });
    bpm.onchange = () => { if (Number(bpm.value) > 0) setOwn(Number(bpm.value)); bpm.blur(); };
    const tape = set.on && set.mode === 'repitch';
    el('cvPanel').replaceChildren(
      make('div', { className: 'cvCol' },
        row(toggle('Warp', 'on', 'Follow the project tempo, through the markers'), select('cvMode', Warp.MODES.map((m) => [m, MODE_NAMES[m]]), set.mode, (v) => setting('mode', v), 'How the sound is stretched')),
        ...(set.on ? [...mode, make('small', { textContent: MODE_NOTES[set.mode] })] : [make('small', { textContent: 'Off: plays as recorded. Pitch changes the speed too.' })]),
        row(make('span', { textContent: 'Clip BPM' }), bpm, button('/2', 'Half the tempo', () => setOwn(latest().own / 2)), button('×2', 'Twice the tempo', () => setOwn(latest().own * 2)))),
      make('div', { className: 'cvCol' },
        row(toggle('Reverse', 'reverse', 'Play the recording backwards'), toggle('Fade', 'fade', 'Short fades at the clip’s ends'), button('Reset', 'Warp off, markers and settings back', reset)),
        slider('cvGain', 'Gain', -24, 24, set.gain, 0.1, (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`, (v) => setting('gain', v)),
        ...(tape ? [slider('cvTape', 'Pitch', -48, 48, set.tape || 0, 1, semis, (v) => setting('tape', v), 'Semitones: as tape, higher is shorter'),
          make('small', { textContent: 'In Re-pitch, pitch always changes the length.' })] : [
          slider('cvSt', 'Pitch', -48, 48, set.st, 1, semis, (v) => setting('st', v), 'Semitones'),
          slider('cvCents', 'Fine', -50, 50, set.cents, 1, (v) => `${v > 0 ? '+' : ''}${v} ct`, (v) => setting('cents', v), 'Cents'),
          ...(set.on ? [toggle('Pitch changes length', 'stretch', 'Higher is shorter and lower longer, as tape would be, still made by this warp mode')] : [])]),
        ...(!set.on ? [make('small', { textContent: 'Warp is off: pitch changes the clip’s length.' })]
          : slice === null || slice >= d.wx.markers.length ? [make('small', { textContent: 'Click the wave between two markers to pitch that slice alone.' })]
          : [slider('cvSlice', 'Slice pitch', -48, 48, sliceSt(d.wx), 1, semis, setSlice, 'Semitones, for the picked warp slice only, on top of the clip’s')]),
        ...(d.clip.wave ? [make('small', { textContent: 'Drawn on: the next change here starts from the drawn sound.' })] : [])));
  }
  let holding = false;

  // ------------------------------------------------------------------- open and shut

  function styles() {
    document.head.append(make('style', { textContent: `
      #warpView { flex: none; height: min(400px, 52vh); display: flex; gap: 6px; padding: 4px; background: var(--panel); overflow: hidden; font-size: 11px; }
      #warpView[hidden] { display: none; }
      #waveView.asWarp { position: absolute; left: -20000px; visibility: hidden; width: 900px; }
      #warpView .cvSide { flex: none; display: flex; flex-direction: column; gap: 6px; width: 440px; max-width: 46vw; min-height: 0; }
      #warpView #cvPanel { display: flex; gap: 10px; overflow: auto; min-height: 0; }
      #warpView .cvCol { flex: 1; display: flex; flex-direction: column; gap: 5px; align-items: flex-start; }
      #warpView .cvRow { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
      #warpView .cvSlider { display: flex; gap: 6px; align-items: center; }
      #warpView .cvSlider > span { min-width: 58px; color: var(--dim); }
      #warpView .cvSlider output { min-width: 56px; }
      #warpView small { color: var(--dim); }
      #warpView button, #warpView select, #warpView input[type="number"] { font-size: 11px; padding: 1px 7px; }
      #warpView input[type="number"] { width: 72px; font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius-s); }
      #warpView .cvStage { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      #warpView canvas { flex: 1; width: 100%; min-height: 0; touch-action: none; border-radius: var(--radius-s); }
    ` }));
  }
  function build() {
    styles();
    canvas = make('canvas', { id: 'cvCanvas', title: 'Double-click: a warp marker (on one: takes it away). Drag a marker to stretch, Shift for fine. Wheel zooms, Shift+wheel scrolls.' });
    box = make('div', { id: 'warpView', hidden: true },
      make('div', { className: 'cvSide' },
        row(button('Clip', 'Warp, markers, tempo, gain and pitch', () => choose('warp'), 'on'), button('Draw', 'Draw on the samples', () => choose('draw')),
          make('b', { id: 'cvName' })),
        make('div', { id: 'cvPanel' })),
      make('div', { className: 'cvStage' },
        row(button('−', 'Zoom out (mouse wheel)', () => zoom(2)), button('+', 'Zoom in (mouse wheel)', () => zoom(0.5)), button('Fit', 'The whole clip', fit),
          make('span', { id: 'cvInfo' }), make('small', { textContent: 'Double-click adds a marker. The brace above is the song’s loop.' }),
          button('Close', 'Back to the devices (Esc)', () => { el('wvTools').querySelector('button[title^="Back to"]').click(); })),
        canvas));
    el('dock').before(box);
    const tabButton = button('Clip view', 'Warp, markers, tempo, gain and pitch', () => choose('warp'), 'cvTab');
    el('wvTools').prepend(tabButton);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('dblclick', (e) => { const d = shape(), q = spot(e); if (d && q.y >= RULER + BRACE) place(d, q); });
    canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); const d = shape(), i = d ? markerAt(d, spot(e)) : -1; if (i >= 0) remove(i); });
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    el('cvPanel').addEventListener('pointerdown', () => { holding = true; }, true);
    window.addEventListener('pointerup', () => { if (holding) { holding = false; setTimeout(() => { if (shown()) panel(); }, 250); } }, true);
    new ResizeObserver(() => render()).observe(box);
  }
  const zoom = (by) => { const length = (view[1] - view[0]) * by; look((view[0] + view[1]) / 2 - length / 2, length); };

  const shown = () => !!box && !box.hidden;
  function choose(which) {
    tab = which;
    try { localStorage.setItem('clipTab', which); } catch { /* not kept */ }
    show(which);
  }
  function show(which) {
    const warp = which === 'warp';
    box.hidden = !warp;
    el('waveView').classList.toggle('asWarp', warp);
    if (warp) { drawnPanel = ''; panel(true); fit(); }
  }

  // The waveform editor opened or shut (waveeditview.js says so). A stretch picked to draw on goes
  // straight to drawing.
  function opened(track, clip, range) {
    if (!box) build();
    const same = on && on.clip === clip;
    on = { track, clip, at: clip.at };
    if (!same) { pending = null; slice = null; }
    show(range ? 'draw' : tab);
    if (!range && shown()) fit();
  }
  function closed() {
    if (!box) return;
    box.hidden = true;
    el('waveView').classList.remove('asWarp');
    drag = null;
  }

  let seen = '';
  setInterval(() => {
    if (!shown() || drag || pending) return;
    const clip = find();
    if (!clip) return;
    const key = `${clip.at}|${clip.from}|${clip.len}|${numberOf(clip.src[0])}|${grid().bpm}|${css('--bg')}|${state.loop}|${Math.round(position() / 512)}|${canvas.clientWidth}x${canvas.clientHeight}`;
    if (key === seen) return;
    const structure = seen.split('|').slice(0, 4).join() !== key.split('|').slice(0, 4).join();
    seen = key;
    if (structure) panel();
    render();
  }, 60);

  return {
    opened, closed, follow, toolbar, wxOf, remade, settle, shown,
    // For the tests in the browser.
    get shape() { return shape(); }, get view() { return view; }, setting, setOwn, setSlice,
    pickSlice(i) { slice = i; panel(true); render(); },
  };
})();
window.ClipView = ClipView;
