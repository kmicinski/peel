// A service worker that makes the page "cross-origin isolated", which a
// browser demands before a page may share memory between workers: Racket
// (programs/racket.js) is built that way. Isolation is asked for with two
// headers on every response. A host of plain files (GitHub Pages) cannot
// send them, so this adds them in the browser, to what the page fetches
// from its own site and to the page itself.
//
// Under these headers the page may still fetch from other sites that allow
// it (CORS: GitHub's API, the Rust playground, Pyodide's CDN), and nothing
// else from elsewhere.

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

addEventListener("fetch", (event) => {
  const { request } = event;
  if (new URL(request.url).origin !== location.origin) return; // the browser's own business
  event.respondWith(fetch(request).then((response) => {
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }));
});
