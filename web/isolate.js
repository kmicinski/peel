// A service worker that makes the page "cross-origin isolated", which a
// browser demands before a page may share memory between workers: Racket
// (programs/racket.js) is built that way. Isolation is asked for with two
// headers on every response. A host of plain files (GitHub Pages) cannot
// send them, so this adds them in the browser, to what the page fetches
// from its own site and to the page itself.
//
// Under these headers the page may still fetch from other sites that allow
// it (CORS: GitHub's API, the Rust playground), and nothing else from
// elsewhere. Safari goes further and refuses a worker any script from
// another site unless the response says it may be embedded, which Pyodide's
// CDN does not say: so what comes from there is fetched here, with CORS,
// and handed on saying so.

// Peel served by `peel` is isolated by the server's own headers, and
// registers this as isolate.js?cdn: then the page's own site is left
// alone, and only the last of that is done.

const CDN = "https://cdn.jsdelivr.net";
const own = !new URL(location.href).searchParams.has("cdn");

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin } = new URL(request.url);
  if (origin === location.origin ? !own : origin !== CDN || request.method !== "GET") return; // the browser's own business
  event.respondWith(fetch(origin === CDN ? request.url : request).then((response) => {
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }));
});
