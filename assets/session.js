/* assets/session.js — one place that decides "who is logged in", with deadlines.
 *
 * Why this exists: every page used to call onAuthStateChanged() and wait forever. The Firebase
 * SDK is fetched from gstatic.com at runtime, so on a flaky network, a blocked CDN, an old cached
 * page, or a repeated module evaluation the callback may never fire. The page then sat on
 * "Checking your login" / "Checking…" indefinitely, and tapping a link did nothing because the
 * page was still waiting for a script.
 *
 * This module cannot remove that wait, but it puts a deadline on it:
 *   * a page that is still frozen after WATCHDOG_MS shows the same visible error card as a failed
 *     module, so the user is never left staring at a skeleton;
 *   * auth / database listeners register here, so every page reports the same state, and a
 *     dependency that never loads is reported as such instead of as "still checking".
 *
 * Nothing here decides permissions: it only changes what the user sees while waiting.
 */
(function () {
  var WATCHDOG_MS = 8000; // when "still checking" stops being believable

  var status = {
    page: (function () {
      var f = (location.pathname.split("/").pop() || "index.html").replace(/\.html$/, "");
      return f || "index";
    })(),
    auth: "pending", // pending | signed-in | guest | failed
    data: {}, // name -> "pending" | "ready" | "failed"
  };

  var waiting = []; // per-page callbacks that want to know when auth resolves

  /* The panel is created lazily, so it may not exist yet when the header needs to change. */
  function panelIsShown() {
    var panel = document.getElementById("bootError");
    return !!(panel && panel.hidden === false);
  }

  function markBoot(state, detail) {
    try {
      document.documentElement.setAttribute("data-boot", state);
      if (detail) document.documentElement.setAttribute("data-boot-detail", detail);
    } catch {
      /* nothing depends on this attribute */
    }
  }

  function errorPanel() {
    var el = document.getElementById("bootError");
    if (!el) {
      el = document.createElement("div");
      el.id = "bootError";
      el.className = "boot-error";
      el.setAttribute("role", "alert");
      panelHost().appendChild(el);
    }
    return el;
  }

  /* Every page has at least one of these; the panel goes where the user is already looking. */
  function panelHost() {
    return (
      document.querySelector("main") ||
      document.getElementById("app") ||
      document.querySelector(".app") ||
      document.body ||
      document.documentElement
    );
  }

  function showError(title, body) {
    var el = errorPanel();
    el.innerHTML =
      "<h2></h2><p></p>" +
      '<button type="button" class="boot-retry">Reload the page</button> ' +
      '<button type="button" class="boot-retry boot-hard">Clear saved files and reload</button>' +
      '<p class="boot-hint"></p>';
    el.querySelector("h2").textContent = title;
    el.querySelector("p").textContent = body;
    el.querySelector(".boot-hint").textContent =
      "If this keeps happening, check your internet connection, then reload.";
    el.querySelector(".boot-retry").addEventListener("click", function () {
      location.reload();
    });
    /* For a cached copy that is itself broken: drop the saved files and start clean. Runs in
       offline.js, which is already loaded by the time this panel can appear. */
    el.querySelector(".boot-hard").addEventListener("click", function () {
      try {
        window.dispatchEvent(new Event("gn:hard-reload"));
      } catch {
        /* fall through to a plain reload */
      }
      setTimeout(function () {
        location.reload(); // only reached if nothing handled the event
      }, 400);
    });
    el.hidden = false;
    markBoot("error", title);
    /* A frozen page must still be navigable: hide the skeletons so the message is not buried. */
    try {
      var s = document.querySelector(".loader-overlay");
      if (s) s.hidden = true;
    } catch {
      /* ignore */
    }
  }

  /* The header is on every page and starts as "Checking your login" / "Checking…". A page whose
     module never ran cannot update it, so it is updated here as well: after the deadline it says
     what actually happened instead of pretending to still be checking. */
  function updateHeader() {
    var avatar = document.getElementById("headerAvatar");
    var place = document.getElementById("headerLocation");
    if (avatar) {
      avatar.textContent = "!";
      avatar.setAttribute("aria-label", "Couldn't check your login");
    }
    if (place) {
      place.textContent = "Offline";
      place.classList.add("is-error");
    }
    var status = document.getElementById("authChecking");
    if (status) status.style.display = "none";
  }

  /* Buttons wired with data-action only work once the page's module ran. bindActions() in
     utils.js calls actionsReady() on the way in - the only reliable sign that the module is
     alive. Until then a tap on such a button is explained instead of silently ignored. */
  var live = false;

  function actionsReady() {
    live = true;
  }

  function markDeadControls() {
    document.addEventListener(
      "click",
      function (event) {
        if (live) return; // the module ran; its own handler deals with the click
        var el =
          event.target && event.target.closest ? event.target.closest("[data-action]") : null;
        if (!el) return;
        if (!panelIsShown()) return; // the page is fine: let its own handler deal with the tap
        var panel = document.getElementById("bootError");
        event.preventDefault();
        event.stopPropagation();
        panel.scrollIntoView({ block: "center", behavior: "smooth" });
        var button = panel.querySelector(".boot-retry");
        if (button) button.focus();
      },
      true,
    );
  }

  /* Last resort for a page that never got as far as running its own module: show it anyway. */
  var watchdog = setTimeout(function () {
    if (document.documentElement.getAttribute("data-boot") === "ready") return;
    if (document.documentElement.getAttribute("data-boot-detail")) return; // already explained
    updateHeader();
    markDeadControls();
    showError(
      "This page didn't finish loading",
      "A part of GoNetwork did not arrive (the connection to Google's servers is usually the cause). Nothing on this page has been lost.",
    );
  }, WATCHDOG_MS);

  function clearWatchdog() {
    clearTimeout(watchdog);
  }

  /* ---------- auth state, with one shared answer per page ---------- */
  function onAuth(fn) {
    waiting.push(fn);
    if (status.auth !== "pending") fn(status.auth);
  }

  function setAuth(state) {
    status.auth = state;
    /* the page knows who it is talking to: the "did this page boot?" watchdog stands down */
    if (state === "signed-in" || state === "guest") {
      clearWatchdog();
      markBoot("ready", "auth");
    } else if (state === "failed") {
      clearWatchdog();
      markBoot("error", "auth");
    }
    var list = waiting.slice();
    waiting.length = 0;
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](state);
      } catch (e) {
        if (window.report) window.report("session: auth listener failed", e);
        else console.error(e);
      }
    }
  }

  /* ---------- database reads: a listener that never answers is not "still loading" ---------- */
  function watchData(name, observer, onTimeout) {
    status.data[name] = "pending";
    var timer = setTimeout(function () {
      if (status.data[name] !== "pending") return;
      status.data[name] = "failed";
      try {
        if (observer && observer.stop) observer.stop();
        if (onTimeout) onTimeout();
      } catch (e) {
        console.error(e);
      }
    }, WATCHDOG_MS);
    return {
      ready: function () {
        status.data[name] = "ready";
        clearTimeout(timer);
      },
      stop: function () {
        clearTimeout(timer);
      },
      timer: timer,
    };
  }

  try {
    window.GNSession = {
      status: status,
      onAuth: onAuth,
      setAuth: setAuth,
      watchData: watchData,
      markBoot: markBoot,
      showError: showError,
      actionsReady: actionsReady,
      clearWatchdog: clearWatchdog,
      WATCHDOG_MS: WATCHDOG_MS,
    };
  } catch {
    /* a page without the global still works: the watchdog below already ran */
  }

  /* Any module replacing goProfile reports its own failure; if none of them ever reports ready,
     the watchdog above speaks for the page. */
  window.addEventListener(
    "error",
    function (event) {
      var target = event.target;
      if (target && target.tagName === "SCRIPT" && target.src) {
        showError(
          "GoNetwork couldn't load",
          "A necessary part of the page did not download. Please reload - and if it happens again, try a different network.",
        );
        markBoot("error", "script " + target.src);
        clearWatchdog();
      }
    },
    true,
  );

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event && event.reason;
    var message = reason && (reason.message || String(reason));
    /* the Firebase SDK reports a broken database connection this way */
    if (message && /permission_denied|network|unavailable|timeout/i.test(message)) {
      status.data.database = "failed";
    }
  });
})();

/* ---------- last line of defence for a page module that never ran ----------
   dealer.html and admin.html are plain forms. If their module fails to even load (a stale cached
   copy, a blocked gstatic.com, an older cached JS), nothing used to hide the "Checking…" spinner -
   the page looked like dead HTML with no explanation. After the same deadline, the module-less page
   is shown with its sign-in box, which is exactly what `secureLogin` needs; real work still waits
   for a real login. */
(function () {
  function fallback() {
    var page = (location.pathname.split("/").pop() || "").replace(/\.html$/, "");
    if (page !== "dealer" && page !== "admin") return;
    if (document.documentElement.getAttribute("data-boot") !== "error") return;
    var checking = document.getElementById("checking");
    if (checking) checking.style.display = "none";
    var auth = document.getElementById("authBox");
    if (auth) auth.style.display = "block";
    var main = document.getElementById("main") || document.body;
    if (main) main.style.visibility = "visible";
    var app = document.querySelector(".app") || document.querySelector(".wrap");
    if (app) app.style.visibility = "visible";
  }
  /* the watchdog flips data-boot to "error"; this runs just after it */
  setTimeout(fallback, (window.GNSession ? window.GNSession.WATCHDOG_MS : 8000) + 200);
})();
