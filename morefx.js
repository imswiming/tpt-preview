// Further effects, each written once. A group file (fx_*.js) defines its effects here, and from that
// one definition each gets its panel on a track, live playback, export and a patch-mode module.
//
//   (function (root) {
//     const M = root.MoreFx || require('./morefx.js');
//     M.define(function myGroup(root, add) {   // must stand on its own: its source goes to the audio thread
//       add('gate', {
//         name: 'Gate', group: 'Dynamics',     // group: the heading in the add list
//         controls: [[key, label, min, max, step, start, unit, 'log'?], …],
//         choices: { key: ['Name 0', 'Name 1'] },   // a control that is a list (min 0, max names − 1, step 1)
//         stream(sr, DSP) { return { process(p, left, right) { return [outL, outR]; } }; },
//         latency(p, sr) { return 0; },        // samples the output is late by (optional)
//         tail(p) { return 0; },               // seconds it rings on (optional)
//       });
//     });
//   })(typeof self !== 'undefined' ? self : globalThis);
//
// `process` is given blocks of any length from 1 up, reads `p` afresh every call (modulators move it),
// keeps its state between calls, never gives NaN, and uses no Math.random (live must equal export).
// A control may not be called "type".
(function moreModule(root) {
  const defs = {}, groups = [];
  const add = (type, def) => { defs[type] = def; };
  function define(group) {
    groups.push(group);
    group(root, add);
  }
  const startsOf = (def) => ({ ...Object.fromEntries(def.controls.map((c) => [c[0], c[5]])), ...(def.extra ? def.extra() : {}) });
  // A whole sound worked through an effect, what it is late by taken off.
  function apply(def, DSP, channels, sr, p) {
    const late = def.latency ? def.latency(p, sr) : 0, length = channels[0].length, total = length + late;
    const stream = def.stream(sr, DSP), out = [new Float32Array(total), new Float32Array(total)];
    const l = new Float32Array(4096), r = new Float32Array(4096);
    for (let at = 0; at < total; at += 4096) {
      const n = Math.min(4096, total - at);
      for (const [side, into] of [[channels[0], l], [channels[1] || channels[0], r]]) {
        into.fill(0);
        into.set(side.subarray(at, Math.min(length, at + n)));
      }
      const made = stream.process(p, l.subarray(0, n), r.subarray(0, n));
      out[0].set(made[0].subarray(0, n), at);
      out[1].set((made[1] || made[0]).subarray(0, n), at);
    }
    return out.map((ch) => ch.slice(late));
  }
  const api = { defs, define, startsOf, apply };
  // What the audio thread and the workers are sent.
  Object.defineProperty(api, 'source', { get: () => `function (root) {\n(${moreModule})(root);\n${groups.map((g) => `root.MoreFx.define(${g});`).join('\n')}\n}` });
  root.MoreFx = api;
  if (typeof module !== 'undefined' && typeof require !== 'undefined') {
    module.exports = api;
    for (const file of ['./fx_dynamics.js', './fx_colour.js', './fx_time.js', './fx_pitch.js']) require(file);
  }
})(typeof self !== 'undefined' ? self : globalThis);
