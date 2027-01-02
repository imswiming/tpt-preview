// Band curve edits sit on the sum of the tracks, so muting one meant working the whole mix out again
// before it was heard. Each track is kept here after its own effects and the band edits, and the
// player adds up the ones being heard: mute, solo and volume are then only levels, and a change to
// one track reworks that track alone. (For gain, drawn curves and moved ranges this is the same sound
// as the edit on the mix; for stretched or smoothed ranges the full rework takes over when ready.)
'use strict';

const Stems = (() => {
  const LIMIT = 1e8; // samples kept, over all tracks and both channels (400 MB)
  const kept = new Map(); // track id -> { sig, audio }
  let worker = null, working = false, timer = 0;

  // The master devices and settings this works for: only band edits stand before the player.
  const usable = (fx, tracks) => fx.regions.length > 0 && !fx.deflange && !fx.quantize && !fx.lab && !fx.shift
    && state.hear === 'processed' && Number($('wet').value) === 1 && !Route.plan(tracks)
    && tracks.length * length() * 2 <= LIMIT && tracks.every((t) => t.processed && !chainOf(t).some((f) => f.on && f.type === 'vst'));

  const sigOf = (t, fx) => `${idOf(t.processed)} ${state.sr} ${versionOf(`stem ${t.id}`, [chainOf(t).filter((f) => f.on), ducksFor(t), hitsOf(t), fx.regions])}`;

  // The finished audio of each of these tracks, or null if any is still to be worked out.
  function of(fx, tracks, heard) {
    if (!usable(fx, tracks)) return null;
    const out = [];
    for (const t of heard) {
      const have = kept.get(t.id);
      if (!have || have.sig !== sigOf(t, fx)) return null;
      out.push(have.audio);
    }
    return out;
  }

  async function prepare() {
    if (working || pointerHeld) return later();
    working = true;
    try {
      for (;;) {
        const fx = fxNow(), tracks = active();
        for (const id of kept.keys()) if (!tracks.some((t) => t.id === id)) kept.delete(id);
        if (!fx.regions.length) kept.clear();
        if (!tracks.length || !usable(fx, tracks)) return;
        // Those being heard first; the rest are made ready for when they are unmuted.
        const next = [...tracks].sort((a, b) => Route.silenced(a, tracks) - Route.silenced(b, tracks))
          .find((t) => kept.get(t.id)?.sig !== sigOf(t, fx));
        if (!next) return;
        const sig = sigOf(next, fx), began = performance.now();
        worker = worker || Engine.start(DSP);
        const chained = await worker('chain', { track: next.processed, sr: state.sr, fx: chainOf(next), onsets: hitsOf(next), ducks: ducksFor(next) });
        const audio = await worker('bands', { track: chained, sr: state.sr, regions: fx.regions });
        kept.set(next.id, { sig, audio });
        AppLog.add(`  track made ready for instant mute and solo (${next.name})`, performance.now() - began);
        // Hand it to the player as soon as it can be used.
        if (source && !source.live && liveIn.get(audioContext) && playablePlan()) play(position());
        else updateLive();
      }
    } catch (e) {
      console.error(e);
    } finally {
      working = false;
    }
  }
  function later() {
    clearTimeout(timer);
    timer = setTimeout(prepare, 80);
  }

  return { of, later };
})();
