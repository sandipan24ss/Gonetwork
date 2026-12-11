/**
 * Guards the small things a smoke test cannot see: the check script must not
 * reference files that are not in the repo, and the CSP in vercel.json must
 * allow every origin the app actually talks to.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

test("every script in package.json points at a file that exists", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (name === "check") continue; // composite of the others
    const file = command.match(/(?:node|tsc -p)\s+([^\s]+)/);
    if (!file || file[1].startsWith("-")) continue;
    const target = join(root, file[1]);
    assert.ok(existsSync(target), `script "${name}" points at missing file ${file[1]}`);
  }
});

/* ---------- the service worker is what makes a second page switch instant ---------- */
const swSource = () => readFileSync(join(root, "sw.js"), "utf8");

test("the service worker never caches the API, the database or a write", () => {
  const sw = swSource();
  assert.match(sw, /request\.method !== "GET"/, "non-GET requests must be ignored");
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)/, "API responses must never be cached");
  assert.match(sw, /firebasedatabase/, "live database traffic must never be cached");
});

test("static files are trusted for a while instead of revalidated on every page switch", () => {
  const sw = swSource();
  assert.match(sw, /FRESH_MS/, "a freshness window keeps cached files from being refetched");
  assert.match(
    sw,
    /cache\.match\(request, \{ ignoreSearch: true \}\)/,
    "cache lookups ignore the query",
  );
});

test("a page that has never been seen comes from the network, never from a guess", () => {
  const sw = swSource();
  const pageBlock = sw.slice(sw.indexOf("if (isPage(url))"));
  const miss = pageBlock.slice(pageBlock.indexOf("if (!cached)"));
  assert.ok(
    miss.indexOf("await fetch(request)") < miss.indexOf("cache.put"),
    "a cache miss must go to the network before anything is stored",
  );
});

test("a page that is already cached is served without waiting for the network, and refreshed behind it", () => {
  const sw = swSource();
  const pageBlock = sw.slice(sw.indexOf("if (isPage(url))"));
  assert.match(
    pageBlock,
    /event\.waitUntil\(\s*fetch\(request\)/,
    "the refresh runs in the background",
  );
  assert.match(pageBlock, /return cached;/, "the cached page is what the user gets");
});

test("assets get a long-lived cache header and the worker is never cached", () => {
  const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  const headersFor = (source) =>
    (vercel.headers.find((h) => h.source === source)?.headers || []).reduce(
      (acc, h) => ({ ...acc, [h.key]: h.value }),
      {},
    );
  assert.match(headersFor("/assets/(.*)")["Cache-Control"], /max-age=86400/);
  assert.match(headersFor("/sw.js")["Cache-Control"], /no-cache/);
  assert.match(headersFor("/(.*)")["Cache-Control"], /must-revalidate/);
});

/* ---------- a page must never hang on "Checking…" ---------- */

const sessionSource = () => readFileSync(join(root, "assets/session.js"), "utf8");

test("a watchdog is armed on every page before any module runs", () => {
  const session = sessionSource();
  assert.match(session, /WATCHDOG_MS/, "there must be a deadline");
  assert.match(session, /setTimeout/, "the deadline must actually be scheduled");
  for (const page of [
    "home.html",
    "messages.html",
    "post.html",
    "group-buys.html",
    "dealer.html",
    "admin.html",
  ]) {
    const html = readFileSync(join(root, page), "utf8");
    assert.match(
      html,
      /<script src="assets\/session\.js" defer><\/script>/,
      `${page} must load session.js`,
    );
  }
});

test("the login state has its own deadline and a visible failure state", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /AUTH_TIMEOUT_MS/);
  assert.match(core, /settleAuth\("failed"/, "a timeout must be reported, not swallowed");
  assert.match(core, /export function watchAuth/, "pages subscribe through one entry point");
});

test("no page still calls the raw auth listener without a deadline", () => {
  for (const file of [
    "home.js",
    "messages.js",
    "post.js",
    "group-buys.js",
    "dealer-page.js",
    "admin.js",
  ]) {
    const source = readFileSync(join(root, "assets", file), "utf8");
    assert.doesNotMatch(
      source.replace(/\/\*[\s\S]*?\*\//g, ""),
      /onAuthStateChanged\(auth/,
      `${file} must use watchAuth from core.js`,
    );
  }
});

test("the service worker is revalidated and can be cleared when it serves a broken build", () => {
  const offline = readFileSync(join(root, "assets", "offline.js"), "utf8");
  assert.match(offline, /updateViaCache: "none"/, "the worker script itself must not be cached");
  assert.match(offline, /reg\.update\(\)/, "an open tab must look for a new deploy");
  assert.match(offline, /gn:hard-reload/, "there must be a way to drop a poisoned cache");
  const sw = swSource();
  assert.match(sw, /refreshShell/, "a changed page must refresh the cached shell");
});

test("CSP allows the Firebase CDN, the database and the backend", () => {
  const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  const csp = vercel.headers
    .flatMap((h) => h.headers)
    .find((h) => h.key === "Content-Security-Policy");
  assert.ok(csp, "vercel.json must set a Content-Security-Policy");
  const value = csp.value;
  assert.match(value, /script-src[^;]*https:\/\/www\.gstatic\.com/, "Firebase SDK CDN");
  assert.match(value, /connect-src[^;]*gstatic|connect-src[^;]*googleapis/, "auth endpoints");
  assert.match(value, /connect-src[^;]*firebasedatabase\.app/, "realtime database");
  assert.match(value, /connect-src[^;]*gonetwork-backend\.vercel\.app/, "backend API");
  assert.match(value, /frame-ancestors 'none'|frame-ancestors 'self'/);
});

test("no page links to a file that does not exist", () => {
  for (const page of [
    "index.html",
    "home.html",
    "post.html",
    "messages.html",
    "group-buys.html",
    "dealer.html",
    "admin.html",
  ]) {
    const html = readFileSync(join(root, page), "utf8");
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = m[1];
      if (/^(https?:|data:|mailto:|tel:|#|\/\/)/.test(url)) continue;
      const target = url.split("#")[0].split("?")[0];
      if (!target) continue;
      assert.ok(existsSync(join(root, target)), `${page} links to missing ${target}`);
    }
  }
});

test("pictures are shown from the image host but never uploaded to it from the browser", () => {
  const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  const csp = vercel.headers
    .flatMap((h) => h.headers)
    .find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /img-src[^;]*https:\/\/i\.ibb\.co/, "pictures are displayed from ImgBB");
  assert.match(csp, /img-src[^;]*https:\/\/\*\.ibb\.co/, "thumbnail hosts");
  assert.doesNotMatch(
    csp,
    /connect-src[^;]*imgbb/,
    "uploads go through our own API, so the CSP must not let the browser reach ImgBB",
  );
  const uploader = readFileSync(join(root, "assets", "upload.js"), "utf8");
  assert.doesNotMatch(
    uploader,
    /api\.imgbb\.com|imgbb\.com\/1\/upload/,
    "no direct upload URL in page code",
  );
  assert.match(uploader, /\/images\/upload/, "the page uploads through /api/images/upload");
});

test("the page uploads pictures to our own API, with the login token and no third-party key", () => {
  const upload = readFileSync(join(root, "assets", "upload.js"), "utf8");
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(
    upload,
    /api\("\/images\/upload", null, \{ rawBody: file \}\)/,
    "raw bytes go to our API",
  );
  assert.match(upload, /api\("\/images\/rules"/, "the limits come from the backend");
  assert.match(
    core,
    /Authoriz\w*: "Bearer " \+ token|Authorization: "Bearer " \+ token/,
    "the upload is authenticated",
  );
  assert.doesNotMatch(upload, /FormData|multipart/, "no third-party form is built in the page");
  assert.doesNotMatch(
    upload,
    /key/i.test("") ? /x^/ : /\bkey\b\s*[:,]/,
    "no upload key is handled in the page",
  );
});

test("the admin page is not indexed by search engines", () => {
  const html = readFileSync(join(root, "admin.html"), "utf8");
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
});

test("no page contains an admin password or an image API key", () => {
  for (const page of [
    "index.html",
    "home.html",
    "post.html",
    "messages.html",
    "group-buys.html",
    "dealer.html",
    "admin.html",
  ]) {
    const html = readFileSync(join(root, page), "utf8");
    assert.doesNotMatch(
      html,
      /IMGBB_API_KEY|ADMIN_PASSWORD|ADMIN_EMAIL/,
      `${page} names a server secret`,
    );
  }
  for (const file of [
    "core.js",
    "admin.js",
    "dealer-page.js",
    "upload.js",
    "home.js",
    "utils.js",
  ]) {
    const source = readFileSync(join(root, "assets", file), "utf8");
    /* Naming a secret in a comment is fine (the code explains the flow); giving one a value
       is not. The Firebase web apiKey in core.js is a public client identifier, not a secret. */
    assert.doesNotMatch(
      source,
      /(IMGBB_API_KEY|ADMIN_PASSWORD|ADMIN_EMAIL)\s*[:=]\s*["'][^"']+["']/,
      `${file} hard-codes a server secret`,
    );
  }
});
