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
  for (const page of ["index.html", "home.html", "post.html", "messages.html", "group-buys.html"]) {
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
