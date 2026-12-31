// A whole scene in one file, for "Save to file" and "Import". The file is a mark, the length of a
// JSON description, the description, then every recording and sample as raw numbers (each once,
// however many places use it).
'use strict';

(function sceneFileModule(root) {
  const MARK = 'TPTSCN01';
  const TYPES = { Float32Array, Float64Array, Int32Array, Uint32Array, Int16Array, Uint16Array, Int8Array, Uint8Array, Uint8ClampedArray };
  const pad = (n) => (8 - (n % 8)) % 8;

  // `scene` is plain data (objects, arrays, typed arrays). Returns the parts of the file.
  function pack(scene) {
    const found = new Map(), list = [];
    const json = JSON.stringify(scene, (key, v) => {
      // (JSON alone would turn an endless feedback or ratio into null.)
      if (typeof v === 'number' && !Number.isFinite(v)) return { $num: String(v) };
      if (!ArrayBuffer.isView(v)) return v;
      if (!found.has(v)) { found.set(v, list.length); list.push(v); }
      return { $data: found.get(v) };
    });
    const encode = (text) => new TextEncoder().encode(text);
    const head = encode(JSON.stringify({ arrays: list.map((a) => [a.constructor.name, a.length]), scene: JSON.parse(json) }));
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, head.length, true);
    const parts = [encode(MARK), size, head, new Uint8Array(pad(12 + head.length))];
    for (const a of list) parts.push(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), new Uint8Array(pad(a.byteLength)));
    return parts;
  }

  // The scene back from the file's bytes (an ArrayBuffer). Throws if it isn't one of these files.
  function unpack(buffer) {
    const wrong = () => new Error('This is not a saved scene, or it is damaged.');
    if (buffer.byteLength < 12 || new TextDecoder().decode(new Uint8Array(buffer, 0, 8)) !== MARK) throw wrong();
    const length = new DataView(buffer).getUint32(8, true);
    if (12 + length > buffer.byteLength) throw wrong();
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 12, length)));
    let at = 12 + length + pad(12 + length);
    const arrays = head.arrays.map(([type, count]) => {
      const Type = TYPES[type], bytes = Type && count * Type.BYTES_PER_ELEMENT;
      if (!Type || at + bytes > buffer.byteLength) throw wrong();
      const a = new Type(buffer.slice(at, at + bytes));
      at += bytes + pad(bytes);
      return a;
    });
    const revive = (v) => {
      if (v === null || typeof v !== 'object') return v;
      if ('$data' in v) return arrays[v.$data];
      if ('$num' in v) return Number(v.$num);
      for (const k of Object.keys(v)) v[k] = revive(v[k]);
      return v;
    };
    return revive(head.scene);
  }

  const api = { pack, unpack };
  if (typeof module !== 'undefined') module.exports = api;
  else root.SceneFile = api;
})(this);
