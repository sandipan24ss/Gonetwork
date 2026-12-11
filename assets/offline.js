/* One small offline hint, shared by every page: sets data-net="offline" on <html>
   so CSS can show a banner, and announces the change politely. */
/* One reload is allowed per deploy (bump this together with sw.js VERSION), so a broken cached
   build repairs itself the first time the new worker takes over. */
const VERSION_KEY = "gn-v10";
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
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => {
      /* not fatal: the app works exactly as before without it */
    });
    /* An old worker can keep serving last week's JavaScript, which then fails against today's
       HTML - that is one of the ways a page ends up frozen on "Checking…". Check for a new worker
       on every load, and reload once when one takes over (guarded so it cannot loop). */
    navigator.serviceWorker.ready.then((reg) => reg.update().catch(() => {})).catch(() => {});
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      if (sessionStorage.getItem("gn_sw_reloaded") === VERSION_KEY) return;
      reloading = true;
      sessionStorage.setItem("gn_sw_reloaded", VERSION_KEY);
      location.reload();
    });
  });
}

/* A cache that swallowed a broken build is the one case the user cannot fix by waiting: give them
   a way out (and let the worker drop it) when the page itself reported a boot failure. */
function clearCachesAndReload() {
  const done = () => location.reload();
  const cachesApi = window.caches;
  Promise.resolve()
    .then(() => navigator.serviceWorker.getRegistrations())
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .then(() => (cachesApi ? cachesApi.keys() : []))
    .then((keys) => Promise.all(keys.map((k) => cachesApi.delete(k))))
    .then(done)
    .catch(done);
}
addEventListener("gn:hard-reload", clearCachesAndReload);
