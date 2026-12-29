// Talks to vsthost/vsthost.py, which runs the user's VST3 effects. It works in the page and in a
// worker, and only when the page itself was opened from that program's address.
(function vstModule(root) {
  'use strict';

  const here = root.location && /^https?:/.test(root.location.origin) ? root.location.origin : '';
  let base = here;
  const configure = (origin) => { base = String(origin || here).replace(/\/+$/, ''); };

  async function ask(path, body) {
    let response;
    try {
      response = await fetch(base + path, body === undefined ? undefined
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (e) {
      throw new Error('The VST host is not running (start vsthost/vsthost.py)');
    }
    const value = await response.json().catch(() => null);
    if (!response.ok || !value) throw new Error((value && value.error) || 'The VST host is not running (start vsthost/vsthost.py)');
    return value;
  }

  const list = async () => (await ask('/vst/plugins')).plugins;
  const params = (id) => ask('/vst/params?id=' + encodeURIComponent(id));
  // Opens the plugin's own window on this computer; resolves with { params } when it is closed.
  const editor = (id, values) => ask('/vst/editor', { id, params: values || {} });

  // Processed audio, kept by (plugin, settings, sound) so unchanged audio is not sent again.
  const cache = new Map();
  let cached = 0;
  const LIMIT = 3e7; // samples, about 120 MB
  const clearCache = () => { cache.clear(); cached = 0; };

  // A fingerprint of the samples themselves: the same sound in a new array is still recognised,
  // and an array that was changed in place is not mistaken for what it was.
  function fingerprint(channels) {
    let a = 0x811c9dc5, b = 0x01000193;
    for (const ch of channels) {
      const words = new Uint32Array(ch.buffer, ch.byteOffset, ch.length);
      for (let i = 0; i < words.length; i++) {
        a = Math.imul(a ^ words[i], 0x01000193);
        b = Math.imul(b + words[i], 0x85ebca6b) ^ (b >>> 13);
      }
    }
    return `${a >>> 0}.${b >>> 0}`;
  }

  const stable = (values) => JSON.stringify(Object.keys(values).sort().map((k) => [k, values[k]]));

  function send(body) {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', base + '/vst/process', false);
    // A synchronous request can ask for bytes only in a worker; the page gets them as characters.
    const binary = typeof root.document === 'undefined';
    if (binary) xhr.responseType = 'arraybuffer';
    else xhr.overrideMimeType('text/plain; charset=x-user-defined');
    try {
      xhr.send(body);
    } catch (e) {
      throw new Error('The VST host is not running (start vsthost/vsthost.py)');
    }
    let bytes;
    if (binary) bytes = new Uint8Array(xhr.response || 0);
    else {
      const text = xhr.responseText;
      bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
    }
    if (xhr.status !== 200) {
      // (A plain file server, as serve.py is, knows nothing of this address.)
      let message = xhr.status === 404 || xhr.status === 501 ? 'The VST host is not running (start vsthost/vsthost.py)' : `The VST host answered ${xhr.status}`;
      try { message = JSON.parse(new TextDecoder().decode(bytes)).error || message; } catch (e) { /* not JSON */ }
      throw new Error(message);
    }
    return bytes;
  }

  // Returns new arrays, the same number and length as `channels`.
  function processSync(id, values, channels, sr) {
    values = values || {};
    const count = channels.length, frames = count ? channels[0].length : 0;
    if (!frames) return channels.map((ch) => ch.slice());
    const key = [base, id, stable(values), sr, count, frames, fingerprint(channels)].join('|');
    let out = cache.get(key);
    if (out) cache.delete(key); // back in as the most recently used
    else {
      let text = JSON.stringify({ id, params: values, sr, channels: count, frames });
      const encoder = new TextEncoder();
      while (encoder.encode(text).length % 4) text += ' ';
      const header = encoder.encode(text);
      const body = new Uint8Array(4 + header.length + count * frames * 4);
      new DataView(body.buffer).setUint32(0, header.length, true);
      body.set(header, 4);
      channels.forEach((ch, c) => new Float32Array(body.buffer, 4 + header.length + c * frames * 4, frames).set(ch));
      const bytes = send(body);
      if (bytes.length !== 4 + count * frames * 4) throw new Error('The VST host sent back the wrong amount of audio');
      out = channels.map((_, c) => new Float32Array(bytes.buffer, 4 + c * frames * 4, frames));
      cached += count * frames;
    }
    cache.set(key, out);
    for (const [old, kept] of cache) {
      if (cached <= LIMIT || old === key) break;
      cache.delete(old);
      cached -= kept.length * kept[0].length;
    }
    return out.map((ch) => ch.slice());
  }

  const api = { configure, list, params, editor, processSync, clearCache };
  api.source = String(vstModule); // for the background worker
  if (typeof module !== 'undefined') module.exports = api;
  else root.VST = api;
})(this);
