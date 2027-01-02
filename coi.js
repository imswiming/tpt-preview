// Multi-core needs the page to be "cross-origin isolated", which takes two response headers.
// GitHub Pages can't send them, so this file is also a service worker that adds them in the browser.
// The page loads it as a script; it registers itself and reloads the page once.
// Only over https (or with ?coi in the address, to try it locally): serve.py and vsthost.py already
// send the headers, and a file opened from disk can't have a service worker.
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (e) => {
    const request = e.request;
    if (new URL(request.url).origin !== self.location.origin) return;
    if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
    // Asked of the server every time (unchanged files cost only the asking): a copy the browser kept
    // from before an update must never run beside the new files.
    e.respondWith(fetch(request, { cache: 'no-cache' }).then((response) => {
      if (response.status === 0) return response;
      const headers = new Headers(response.headers);
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }));
  });
} else if (window.crossOriginIsolated) {
  sessionStorage.removeItem('coi-reloaded');
} else if (navigator.serviceWorker && (location.protocol === 'https:' || new URLSearchParams(location.search).has('coi'))) {
  navigator.serviceWorker.register(document.currentScript.src)
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      if (sessionStorage.getItem('coi-reloaded')) return; // once only, so it can never loop
      sessionStorage.setItem('coi-reloaded', '1');
      location.reload();
    })
    .catch((e) => console.warn('Multi-core is off: the service worker did not start.', e));
}
