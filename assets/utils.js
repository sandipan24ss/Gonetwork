/* Small shared helpers with no Firebase or page dependencies (unit-tested in /tests). */
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);
}

export function initials(name) {
  return String(name || "U").trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase() || "U";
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
  document.addEventListener("click", event => {
    const el = event.target.closest("[data-action]");
    if (!el || el.disabled) return;
    const handler = handlers[el.dataset.action];
    if (handler) handler(el.dataset.arg, el, event);
  });
}
