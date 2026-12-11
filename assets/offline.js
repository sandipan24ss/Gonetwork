/* One small offline hint, shared by every page: sets data-net="offline" on <html>
   so CSS can show a banner, and announces the change politely. */
(() => {
  const update = () => {
    const offline = navigator.onLine === false;
    document.documentElement.dataset.net = offline ? "offline" : "online";
    const el = document.getElementById("netStatus");
    if (el)
      el.textContent = offline ? "You are offline. Changes will not save until you reconnect." : "";
  };
  addEventListener("online", update);
  addEventListener("offline", update);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", update);
  else update();
})();

/* ---------- service worker ----------
   Registered here because this file is on every page. It only ever caches the shell (HTML, CSS,
   JS, fonts, the Firebase SDK, and post pictures) - never /api/ or the database - so nothing
   here can make data look stale. Offline, the last good shell is shown instead of a browser
   error page. */
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {
      /* not fatal: the app works exactly as before without it */
    });
  });
}
