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
