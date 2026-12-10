import test from "node:test";
import assert from "node:assert/strict";
import { esc, initials, timeAgo } from "../assets/utils.js";

test("esc escapes HTML and handles null", () => {
  assert.equal(
    esc(`<img src=x onerror="a('b')">&`),
    "&lt;img src=x onerror=&quot;a(&#039;b&#039;)&quot;&gt;&amp;",
  );
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(42), "42");
});

test("initials", () => {
  assert.equal(initials("ravi kumar sharma"), "RK");
  assert.equal(initials("  asha "), "A");
  assert.equal(initials(""), "U");
  assert.equal(initials(null), "U");
});

test("timeAgo wording and pluralisation", () => {
  const now = 1_000_000_000_000,
    ago = (s) => now - s * 1000;
  assert.equal(timeAgo(ago(30), now), "Just now");
  assert.equal(timeAgo(ago(120), now), "2 min ago");
  assert.equal(timeAgo(ago(7200), now), "2 hr ago");
  assert.equal(timeAgo(ago(86400), now), "1 day ago");
  assert.equal(timeAgo(ago(3 * 86400), now), "3 days ago");
});

/* ---------- helpers added during the frontend repair ---------- */
import {
  categoryGroup,
  skeletonFeed,
  skeletonRows,
  skeletonBubbles,
  confirmDialog,
} from "../assets/utils.js";

test("categoryGroup maps every chip category", () => {
  assert.equal(categoryGroup("Bikes & Bike Accessories"), "Bikes");
  assert.equal(categoryGroup("Cars & Car Accessories"), "Cars");
  assert.equal(categoryGroup("Mobile Phones & Accessories"), "Electronics");
  assert.equal(categoryGroup("Computers & Accessories"), "Electronics");
  assert.equal(categoryGroup("Home Appliances"), "Electronics");
  assert.equal(categoryGroup("Furniture"), "Furniture");
  assert.equal(categoryGroup("Construction Materials"), "Construction");
  assert.equal(categoryGroup("Clothing"), "Clothing");
  assert.equal(categoryGroup("Agriculture"), "Agriculture");
  assert.equal(categoryGroup("Quantum Widgets"), "Other");
  assert.equal(categoryGroup(""), "Other");
  assert.equal(categoryGroup(null), "Other");
  assert.equal(categoryGroup(undefined), "Other");
});

test("skeletons render markup with the shared classes and escape labels", () => {
  const feed = skeletonFeed("<script>x</script>", 3);
  assert.match(feed, /class="skel-stack"/);
  assert.match(feed, /class="skel skel-title"/);
  assert.equal((feed.match(/skel-card/g) || []).length, 3, "one card per requested skeleton");
  assert.ok(!feed.includes("<script>"), "label must be escaped");

  const rows = skeletonRows(4);
  assert.match(rows, /class="skel-row"/);
  assert.equal((rows.match(/skel-row/g) || []).length, 4);

  const bubbles = skeletonBubbles(6);
  assert.match(bubbles, /skel-bubble/);
  assert.equal((bubbles.match(/skel-bubble(?![\w-])/g) || []).length, 6);
  assert.match(bubbles, /skel-bubble me/, "every third bubble is the user's own");
});

test("confirmDialog resolves false on cancel and true on confirm", async () => {
  /* minimal DOM stand-in: enough for confirmDialog's create/append/query/addEventListener calls */
  const makeEl = () => {
    const el = {
      className: "",
      innerHTML: "",
      children: [],
      listeners: {},
      appendChild(child) {
        this.children.push(child);
      },
      remove() {},
      focus() {},
      setAttribute() {},
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      },
      querySelector(sel) {
        if (!this._q) this._q = {};
        if (!this._q[sel]) this._q[sel] = makeEl();
        return this._q[sel];
      },
    };
    return el;
  };
  /** @type {any} */ (globalThis).document = {
    body: makeEl(),
    createElement: makeEl,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.requestAnimationFrame = (fn) => fn();

  const first = confirmDialog({ title: "Delete?", body: "Sure?" });
  const overlay = document.body.children.at(-1);
  overlay.querySelector(".confirm-cancel").listeners.click();
  assert.equal(await first, false);

  const second = confirmDialog({ title: "Delete?", body: "Sure?" });
  globalThis.document.body.children.at(-1).querySelector(".confirm-ok").listeners.click();
  assert.equal(await second, true);

  delete globalThis.document;
});
