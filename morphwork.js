// The morph synth's worker: takes recordings apart and makes notes from them, so the page never waits.
'use strict';
importScripts('dsp.js', 'morphinst.js', 'morph.js');

const models = new Map();
onmessage = ({ data: m }) => {
  try {
    if (m.type === 'sound') {
      const model = Morph.analyse(m.data, m.sr, (p) => postMessage({ type: 'progress', id: m.id, p }));
      models.set(m.id, model);
      const inst = MorphInst.estimate(model);
      const notes = [...model.f0].filter((f) => f).sort((a, b) => a - b);
      postMessage({
        type: 'ready', id: m.id, nulled: Morph.nullTest(model), share: model.share, onsets: model.onsets.length,
        f0: notes.length > model.f0.length / 4 ? notes[notes.length >> 1] : 0,
        tracks: Math.max(0, ...model.frames.map((f) => f.id.length)), seconds: model.length / model.sr,
        inst: {
          guess: MorphInst.guess(inst), sustains: inst.sustains, t60: inst.t60, B: inst.B, vibRate: inst.vibRate, vibCents: inst.vibCents,
          modes: inst.modes.map(([f]) => Math.round(f)), tail: inst.tailT60, echo: inst.echoMs,
        },
      });
    } else if (m.type === 'render') {
      const out = Morph.render(models.get(m.a), m.b ? models.get(m.b) : null, m.set, m.semis, m.held, m.sr, m.velocity);
      postMessage({ type: 'done', key: m.key, out }, out.map((c) => c.buffer));
    }
  } catch (e) {
    postMessage({ type: 'failed', id: m.id, key: m.key, message: String(e && e.message || e) });
  }
};
