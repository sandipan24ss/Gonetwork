import test from "node:test";
import assert from "node:assert/strict";
import { esc, initials, timeAgo } from "../assets/utils.js";

test("esc escapes HTML and handles null", () => {
  assert.equal(esc(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#039;b&#039;)&quot;&gt;&amp;");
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
  const now = 1_000_000_000_000, ago = s => now - s * 1000;
  assert.equal(timeAgo(ago(30), now), "Just now");
  assert.equal(timeAgo(ago(120), now), "2 min ago");
  assert.equal(timeAgo(ago(7200), now), "2 hr ago");
  assert.equal(timeAgo(ago(86400), now), "1 day ago");
  assert.equal(timeAgo(ago(3 * 86400), now), "3 days ago");
});
