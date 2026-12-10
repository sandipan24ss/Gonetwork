/* Small shared helpers with no Firebase or page dependencies (unit-tested in /tests). */
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export function initials(name) {
  return (
    String(name || "U")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase() || "U"
  );
}

export function timeAgo(timestamp, now = Date.now()) {
  const seconds = Math.floor((now - Number(timestamp || now)) / 1000);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + " min ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + " hr ago";
  const days = Math.floor(seconds / 86400);
  return days + (days === 1 ? " day ago" : " days ago");
}

/* One click listener for the whole page: <button data-action="join" data-arg="abc">
   calls handlers.join("abc", button, event). Replaces inline onclick="..." attributes. */
export function bindActions(handlers) {
  document.addEventListener("click", (event) => {
    const target = /** @type {Element} */ (event.target);
    const el = /** @type {HTMLElement} */ (target.closest("[data-action]"));
    if (!el || /** @type {HTMLButtonElement} */ (el).disabled) return;
    const handler = handlers[el.dataset.action];
    if (handler) handler(el.dataset.arg, el, event);
  });
}

/* Maps a post category (e.g. "Bikes & Bike Accessories") to a feed filter chip. */
export function categoryGroup(category) {
  const c = String(category || "")
    .toLowerCase()
    .trim();
  if (!c) return "Other";
  const has = (...words) => words.some((w) => c.includes(w));
  if (has("electronic", "mobile", "computer", "appliance")) return "Electronics";
  if (has("bike")) return "Bikes";
  if (has("car")) return "Cars";
  if (has("furniture")) return "Furniture";
  if (has("construction", "cement", "steel")) return "Construction";
  if (has("cloth", "apparel", "fashion")) return "Clothing";
  if (has("agri", "farm", "crop", "seed")) return "Agriculture";
  return "Other";
}

/* Loading placeholders. They use only the classes defined in a11y.css. */
export function skeletonFeed(label = "Loading…", cards = 2) {
  const card = `
    <div class="skel-card" aria-hidden="true">
      <span class="skel skel-title"></span>
      <span class="skel skel-line"></span>
      <span class="skel skel-line" style="width:70%"></span>
      <div style="display:flex;gap:10px;margin-top:16px">
        <span class="skel skel-btn"></span><span class="skel skel-btn"></span>
      </div>
    </div>`;
  return `<div class="skel-stack" role="status" aria-label="${esc(label)}">${card.repeat(Math.max(1, cards))}</div>`;
}

export function skeletonRows(rows = 6) {
  const row = `
    <div class="skel-row" aria-hidden="true">
      <span class="skel skel-circle" style="width:44px;height:44px"></span>
      <div style="flex:1">
        <span class="skel skel-line" style="width:45%;margin:0 0 8px"></span>
        <span class="skel skel-line" style="width:70%;margin:0"></span>
      </div>
    </div>`;
  return `<div role="status" aria-label="Loading conversations">${row.repeat(Math.max(1, rows))}</div>`;
}

export function skeletonBubbles(count = 4) {
  let html = "";
  for (let i = 0; i < Math.max(1, count); i++) {
    html += `<span class="skel skel-bubble${i % 3 === 2 ? " me" : ""}"></span>`;
  }
  return `<div aria-live="off">${html}</div>`;
}

/**
 * Asks the user to confirm a destructive action. Returns Promise<boolean>.
 * Reuses the .modal-overlay/.modal markup so a11y.js applies its focus trap.
 * @param {{title?: string, body?: string, confirmLabel?: string, cancelLabel?: string, danger?: boolean}} [options]
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = true,
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay show";
    overlay.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header"><h2>${esc(title || "Are you sure?")}</h2></div>
        <p class="confirm-body">${esc(body || "")}</p>
        <div class="confirm-actions">
          <button type="button" class="confirm-cancel">${esc(cancelLabel)}</button>
          <button type="button" class="confirm-ok${danger ? " danger" : ""}">${esc(confirmLabel)}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const ok = overlay.querySelector(".confirm-ok");
    const cancel = overlay.querySelector(".confirm-cancel");
    const done = (answer) => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(answer);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        done(false);
      }
    };
    ok.addEventListener("click", () => done(true));
    cancel.addEventListener("click", () => done(false));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) done(false);
    });
    document.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => /** @type {HTMLElement} */ (ok).focus());
  });
}
