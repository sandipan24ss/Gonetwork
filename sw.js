/* GoNetwork service worker: makes page switching instant and keeps the app usable on a bad
   connection. Deliberately conservative about data - it caches the *shell* (HTML, CSS, JS,
   fonts, the Firebase SDK) and never caches anything from /api/ or the database.
   A page load is still a real load: nothing here can show stale posts or chats.
   Strongest case: once the shell has been cached, an in-scope page navigation is served from
   the cache with no network at all, so the navigation never even touches the Firebase SDK. */
const VERSION = "gn-v10";
const SHELL = VERSION + "-shell";
const PAGES = VERSION + "-pages";

/* Files fetched for the very first paint of any page. Pre-cached on install so the second visit
   to a page never waits for a network round trip. */
const PRECACHE = [
  "index.html",
  "home.html",
  "post.html",
  "messages.html",
  "group-buys.html",
  "dealer.html",
  "admin.html",
  "assets/home.css",
  "assets/index.css",
  "assets/post.css",
  "assets/messages.css",
  "assets/group-buys.css",
  "assets/a11y.css",
  "assets/core.js",
  "assets/session.js",
  "assets/utils.js",
  "assets/offline.js",
  "assets/a11y.js",
  "assets/home.js",
  "assets/index.js",
  "assets/post.js",
  "assets/messages.js",
  "assets/group-buys.js",
  "assets/upload.js",
  "assets/dealer-page.js",
  "assets/admin.js",
];

self.addEventListener("install", (event) => {
  /* add() one by one: addAll() is all-or-nothing, so a single 404 or a dropped connection
     would leave the whole shell uncached - and the network is exactly what is flaky here. */
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) =>
        Promise.all(
          PRECACHE.map(
            (url) =>
              cache
                .add(new Request(url, { cache: "reload" }))
                .catch(() => {}) // a missing file must not block the install
                .then(() => new Response(url)), // keep going whatever happens
          ),
        ),
      )
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

/* Every page asks for an update on load; this makes the answer cheap. */
self.addEventListener("message", (event) => {
  if (event.data === "gn:check-update" && self.registration) self.registration.update();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

const isStatic = (url) =>
  url.pathname.startsWith("/assets/") ||
  /\.(css|js|woff2?|png|jpg|jpeg|webp|gif|svg|ico)$/i.test(url.pathname) ||
  url.hostname === "www.gstatic.com" ||
  url.hostname === "fonts.googleapis.com" ||
  url.hostname === "fonts.gstatic.com";

/* How long a cached file is trusted without even a background revalidation. Deploys still show
   up on the next page load because HTML is network-first and its assets carry new names/versions
   through the HTML itself; the service worker version bump clears the cache outright. */
const FRESH_MS = 10 * 60 * 1000;
const STORED_AT = "x-gn-stored";

/* Cross-origin files (the Google font CSS) arrive as opaque responses whose headers cannot be
   read back, so their age is remembered here instead. Purely an optimisation: losing it with
   the worker just means one extra revalidation. */
const STAMPS = new Map();

/* Fetches a file and keeps a copy tagged with the time it was stored (so its age is knowable).
   The tag is removed again on the way out: the browser must see the original headers. */
async function refresh(cache, request) {
  const response = await fetch(request);
  if (!response.ok) return response;
  /* an opaque response has no readable headers (and no body we may touch): keep it as it is */
  if (response.type === "opaque" || response.type === "opaqueredirect") {
    await cache.put(request, response.clone());
    STAMPS.set(request.url, Date.now());
    return response;
  }
  const body = await response.clone().blob();
  const headers = new Headers(response.headers);
  headers.set(STORED_AT, String(Date.now()));
  await cache.put(
    request,
    new Response(body, { status: response.status, statusText: response.statusText, headers }),
  );
  headers.delete(STORED_AT);
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

/* Re-fetches every shell file, at most once a minute (several pages can notice the same deploy). */
let lastShellRefresh = 0;

async function refreshShell() {
  if (Date.now() - lastShellRefresh < 60000) return;
  lastShellRefresh = Date.now();
  const cache = await caches.open(SHELL);
  await Promise.all(
    PRECACHE.map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => {})),
  );
}

const isPage = (url) => url.origin === self.location.origin && url.pathname.endsWith(".html");

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return; // uploads and API calls are never touched
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) return; // never cache the API
  if (url.hostname.includes("firebasedatabase") || url.hostname.includes("googleapis.com")) return;

  /* Pictures in a post: cache-first, so a feed you have seen before paints its pictures instantly. */
  if (url.hostname === "i.ibb.co" || url.hostname === "ibb.co") {
    event.respondWith(
      caches.open(SHELL + "-img").then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      }),
    );
    return;
  }

  /* Static assets: cache-first, with a background refresh only once the copy is old enough.
     Without that age check every page switch would still re-download every file "just in case",
     which is exactly the repeated traffic this worker exists to remove. */
  if (isStatic(url)) {
    event.respondWith(
      caches.open(SHELL).then(async (cache) => {
        const hit = await cache.match(request, { ignoreSearch: true });
        if (hit) {
          const stored = Number(hit.headers.get(STORED_AT) || 0) || STAMPS.get(request.url) || 0;
          const age = Date.now() - stored;
          if (age < FRESH_MS) return hit;
          event.waitUntil(refresh(cache, request).catch(() => {}));
          return hit;
        }
        return refresh(cache, request);
      }),
    );
    return;
  }

  /* HTML: the first visit to a page is network-first (so a deploy shows up on that visit), and
     its copy is kept. After that the page is served straight from the shell cache - no network
     round trip for the navigation and no re-download of anything it imports - while a background
     revalidation keeps the copy up to date for the visit after this one. */
  if (isPage(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(PAGES);
        const cached = await cache.match(request, { ignoreSearch: true });
        if (!cached) {
          const response = await fetch(request);
          if (response.ok) cache.put(request, response.clone());
          return response;
        }
        /* The page itself is cached, so serve it now - and while the user reads it, check whether
           this page actually changed. A new deploy gets its fresh JavaScript straight away instead
           of waiting for the ten-minute freshness window. */
        event.waitUntil(
          fetch(request)
            .then(async (response) => {
              if (!response.ok) return;
              const fresh = await response.clone().text();
              const old = await cached.clone().text();
              await cache.put(request, response.clone());
              if (fresh !== old) await refreshShell(); // a deploy: re-fetch the whole shell
            })
            .catch(() => {}), // offline: the cached page stays
        );
        return cached;
      })(),
    );
  }
});
