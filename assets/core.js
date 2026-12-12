/* Shared by every page: Firebase setup, backend helper, login error texts.
   Change the backend address or Firebase settings HERE only. */
import {
  initializeApp,
  getApps,
  getApp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase,
  get,
  goOffline,
  goOnline,
  onValue,
  query,
  limitToLast,
  ref,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { withTimeout, resumePlan, RESUME } from "./utils.js";

const firebaseConfig = {
  apiKey: "AIzaSyBcLX7dcMjK3CWrmWydS0KBMurNArcAK6g",
  authDomain: "ai-atricle-hackathon-project.firebaseapp.com",
  databaseURL:
    "https://ai-atricle-hackathon-project-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "ai-atricle-hackathon-project",
  storageBucket: "ai-atricle-hackathon-project.firebasestorage.app",
  messagingSenderId: "428626180691",
  appId: "1:428626180691:web:f5cc880da51882bb4464a6",
  measurementId: "G-CEM4SLJDZ9",
};

const DEFAULT_API_BASE = "https://gonetwork-backend.vercel.app"; // no "/" at the end
/* Dev only: on localhost you may run  localStorage.setItem("gn_api_base","http://localhost:8000")
   to test against another backend. Never honoured on the live site. */
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
/* Local QA hooks, only on localhost: ?api=<url> points the frontend at another backend,
   ?failSend=1 makes /messages/send fail so the retry UI can be checked without a server change. */
const params = new URLSearchParams(location.search);
const apiOverride = isLocal ? params.get("api") || localStorage.getItem("gn_api_base") : null;
export const API_BASE = apiOverride || DEFAULT_API_BASE;
const simulate = { failSend: isLocal && params.get("failSend") === "1" };
/* A page can import this module more than once (two entry points on one page, or a module that
   is loaded again after a bfcache restore). initializeApp() would then throw
   "app/duplicate-app"; getApps() hands back the instance that already exists instead. */
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
/* Stay signed in until the person signs out - on every browser, including the ones that pick a
   weaker default. This is explicit on purpose: it is the product rule, not an accident of
   whatever the SDK happens to choose for that device. Nothing here ever expires a session. */
setPersistence(auth, browserLocalPersistence).catch((e) =>
  report("core: could not set the login persistence", e),
);
export const db = getDatabase(app);

/* ---------- the database connection, and how it dies quietly ----------
   The Realtime Database SDK keeps one long-lived WebSocket. When that socket dies in a way the
   socket itself cannot see (a carrier NAT that drops the mapping while the phone sleeps, a Wi-Fi
   to mobile handoff, a captive portal, a proxy that eats idle connections) the SDK's own
   keep-alive does not detect it. Its listeners then simply never call back again: no error
   callback, no data, no event. Measured behaviour on the live site: the feed stalls, the user is
   told "the database did not answer", and only deleting the browser's data - which resets the
   SDK's own connection state - brings it back.

   Nothing in this project watched for that. This does, using the SDK's own signal: `.info/connected`.

     * `.info/connected` is a normal listener maintained by the SDK. It reports false when the
       socket has gone and true again after the SDK re-handshakes.
     * Only a `true -> false` transition counts; the SDK's first answer is normally `false`
       while it is still connecting, and that must never be treated as an outage.
     * While the socket is down, nothing in the page can receive data, so the page is told
       (via GNSession.markDataDown) and can stop showing a spinner it cannot resolve.
     * When it comes back, the SDK replays every active listen on the new socket by itself. No
       listener is re-created here, so nothing is double-subscribed.

   The auth token is not touched: the SDK re-authenticates the socket with the current user
   internally, and re-asking for a token is left to the page that actually needs one. */

const CONNECTIVITY = { state: "unknown", everUp: false, down: [] };

function noteConnectivity(connected) {
  const was = CONNECTIVITY.state;
  if (connected) {
    CONNECTIVITY.state = "up";
    CONNECTIVITY.everUp = true;
    if (was === "down") {
      /* the socket is back: tell the page so it can re-ask for what it was waiting for */
      for (const fn of CONNECTIVITY.down.splice(0)) {
        try {
          fn("up");
        } catch (e) {
          report("core: connection-recovery listener failed", e);
        }
      }
    }
    if (window.GNSession && window.GNSession.markDataUp) window.GNSession.markDataUp();
    return;
  }
  /* never report the initial "still connecting" as an outage */
  if (!CONNECTIVITY.everUp) {
    CONNECTIVITY.state = "connecting";
    return;
  }
  CONNECTIVITY.state = "down";
  if (window.GNSession && window.GNSession.markDataDown) window.GNSession.markDataDown();
}

/* One probe immediately, then the live listener. The probe makes the very first answer count, so
   a socket that is already dead when the page opens is recognised as down rather than being
   mistaken for "still connecting" for ever. A failure here is not fatal: the listener below still
   reports every transition it sees. */
get(ref(db, ".info/connected"))
  .then((snap) => noteConnectivity(snap.val() === true))
  .catch((e) => report("core: could not read the connection state", e));

/* The subscription is held in a variable so it can be re-created: goOffline() cancels every
   listen, including this one, so a manual Reconnect used to leave the page blind to the very
   failure it was recovering from. */
let stopConnectivity = null;

function watchConnectivity() {
  if (stopConnectivity) {
    try {
      stopConnectivity();
    } catch {
      /* already gone */
    }
    stopConnectivity = null;
  }
  stopConnectivity = onValue(
    ref(db, ".info/connected"),
    (snap) => noteConnectivity(snap.val() === true),
    (e) => report("core: could not watch the database connection", e),
  );
}

watchConnectivity();

/* Run `fn` when the socket comes back after having been down. Returns an unsubscribe. */
export function onConnectionRestored(fn) {
  CONNECTIVITY.down.push(fn);
  return () => {
    const i = CONNECTIVITY.down.indexOf(fn);
    if (i >= 0) CONNECTIVITY.down.splice(i, 1);
  };
}

export const connectionState = () => CONNECTIVITY.state;

/* session.js is a classic script and cannot import this, so the one page-level way to reset the
   socket is published here. It is the same function the "Reconnect to the database" button runs. */
try {
  window.GNReconnect = reconnectDatabase;
  window.GNCheckConnection = checkConnection;
} catch {
  /* a page without the global still works */
}

/* Test hooks: the banner internals are not part of the public surface, but "clearStatus must not
   erase offline.js's text" can only be proved by running them. Named so they are obviously not
   for application code. */
export const __sayStatusForTests = (text) => sayStatus(text);
export const __clearStatusForTests = () => clearStatus();
export const __offerReloadForTests = () => offerReload();
export const __runResumeForTests = () => runResume();

/* The resume helpers are also published for session.js (a classic script) and for the tests. */
try {
  window.GNResume = { hiddenFor, checkConnection, onTabResumed };
} catch {
  /* no window: the exports above still work */
}

/* A last resort the pages can offer to the user: drop the socket and let the SDK rebuild it.
   The SDK replays every active listen on the new connection, so this is safe to call while a
   page is open, and it does not sign anybody out. */
export function reconnectDatabase() {
  try {
    goOffline(db);
    setTimeout(() => {
      try {
        goOnline(db);
      } catch (e) {
        report("core: could not resume the database connection", e);
      }
      /* goOffline cancelled every listen, this one included: put the watchdog back, or the next
         silent drop would go unnoticed. listen() answers from the local cache first, so the page
         is not left in "connecting" while the new socket handshakes. */
      watchConnectivity();
      if (CONNECTIVITY.everUp) noteConnectivity(false); // the new socket is not up yet
    }, 250);
    return true;
  } catch (e) {
    report("core: could not restart the database connection", e);
    return false;
  }
}

/* ---------- coming back from a background tab ----------
   THE BUG THIS EXISTS FOR: a phone sleeps, a laptop lid closes, Chrome freezes a background tab.
   The Realtime Database socket dies while nobody is listening, and `.info/connected` can stay
   "true" (the SDK believes the socket is fine until it tries to use it). Nothing above fires, so
   the page keeps showing whatever it had - stale forever - and the user only sees it after
   scrolling or tapping. The first load is always fine; it is the RETURN that is broken.

   So: when the tab becomes visible again (or the page is restored from the back/forward cache, or
   the browser comes back online) we PROBE the socket with a real round trip, and only then tell the
   pages. `.info/connected` is the SDK's opinion; an answered read is a fact.

   The probe reads REAL DATA, not a `.info/...` path. `.info` is answered by the SDK from its own
   cache/estimate in some situations, so it can resolve on a socket that is already dead - which
   would make the probe a second opinion instead of a test. `posts` is world-readable in the rules,
   so `query(ref(db, "posts"), limitToLast(1))` is one cheap round trip that can only answer if the
   server is really there. It uses the database's DEFAULT key ordering (no orderByChild), so it does
   not need - and does not use - the `.indexOn: created` index the feed relies on. An empty database
   still answers with null, which is a success: an answer is exactly what is being tested for. */

const PROBE_TIMEOUT_MS = 4000; // one round trip, then assume the socket is dead
const RESUME_TIMEOUT_SWITCH_MS = 10000; // after this long, the banner offers a Reload
let resumeHandlers = [];
let hiddenAt = 0; // when the tab went hidden (0 = it was never hidden)
let lastResumeAt = 0;
let probing = null; // the in-flight probe (so two events share one round trip)

/* WALL CLOCK, not performance.now(). A device that sleeps stops `performance.now()` (it measures
   time the process was running), so a phone asleep for ten minutes could report a two-second
   absence - and the probe, the refetch and the token refresh would all be skipped. `Date.now()`
   keeps counting while the tab is frozen. It can move backwards (a clock correction), which
   hiddenFor() clamps to zero. */
function nowMs() {
  return Date.now();
}

/** How long the tab was hidden, in ms. 0 when it was not hidden (e.g. a bfcache restore). */
export function hiddenFor() {
  return hiddenAt ? Math.max(0, nowMs() - hiddenAt) : 0;
}

/* The probe. One real read with a deadline: if it does not answer, the socket is dead no matter
   what `.info/connected` says, so the socket is rebuilt before any page is told to re-ask. */
export function checkConnection() {
  if (probing) return probing;
  probing = (async () => {
    try {
      await withTimeout(
        get(query(ref(db, "posts"), limitToLast(1))),
        PROBE_TIMEOUT_MS,
        "probe timeout",
      );
      noteConnectivity(true);
      return true;
    } catch (e) {
      report("core: the database did not answer when the tab came back", e);
      noteConnectivity(false); // the SDK's own "connected" was wrong: correct it
      reconnectDatabase();
      return false;
    } finally {
      probing = null;
    }
  })();
  return probing;
}

/* Re-read the login token when the tab slept long enough for it to have expired. Never signs
   anybody out and never changes the session: it only refreshes what is already there. */
function refreshLoginToken() {
  const current = auth.currentUser;
  if (!current || typeof current.getIdToken !== "function") return;
  try {
    const asking = current.getIdToken(true);
    if (asking && typeof asking.catch === "function")
      asking.catch((e) => report("core: could not refresh the login token", e));
  } catch (e) {
    report("core: could not refresh the login token", e);
  }
}

/* ---------- the "Reconnecting…" line ----------
   Reuses the page's existing status banner (#netStatus, on every page), so no page needs new markup
   and nothing blocks: it is a quiet line above the content. If the socket is still not answering
   after the second attempt it offers a Reload instead of pretending to keep trying.

   THE BANNER HAS TWO WRITERS and one of them is not us: offline.js (a classic script on every page)
   puts "You are offline…" there and blanks it when the browser comes back online. So this flow
   keeps a record of whether the text currently showing is its own (resumeOwnsBanner) and only ever
   clears text it wrote. It never touches `hidden` either: the element is shown or hidden by its
   content (`.net-banner:not(:empty)` in base.css) and by offline.js, so setting `hidden` here would
   either hide someone else's notice or fight the stylesheet. */
let retryTimer = null;
let resumeOwnsBanner = false; // true only while the text in #netStatus was written below

function netStatusSlot() {
  try {
    return document.getElementById("netStatus");
  } catch {
    return null;
  }
}

function sayStatus(text) {
  const slot = netStatusSlot();
  if (!slot) return;
  /* never write over an offline notice: "You are offline" is more useful than "Reconnecting…", and
     offline.js owns the element until the browser comes back */
  if (browserOffline() && text) return;
  slot.textContent = text;
  resumeOwnsBanner = Boolean(text);
}

function clearStatus() {
  clearTimeout(retryTimer);
  if (!resumeOwnsBanner) return; // offline.js (or nobody) put that text there: leave it alone
  const slot = netStatusSlot();
  resumeOwnsBanner = false;
  if (!slot) return;
  slot.textContent = "";
  slot.classList.remove("net-banner-action");
}

/* The browser itself says there is no network. A probe would only prove that again, and the
   offline notice is already on screen. */
function browserOffline() {
  try {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  } catch {
    return false;
  }
}

function offerReload() {
  const slot = netStatusSlot();
  if (!slot) return;
  if (browserOffline()) return; // offline.js's notice is the right one; a Reload would not help yet
  slot.classList.add("net-banner-action");
  slot.innerHTML =
    'Still not connected. <button type="button" class="net-retry" data-gn-action="reload">Reload</button>';
  resumeOwnsBanner = true;
  /* textContent above replaced any previous children, so the listener is attached once, here */
  const button = slot.querySelector("[data-gn-action='reload']");
  if (button) button.addEventListener("click", () => location.reload());
}

/* One probe attempt, with the banner telling the truth while it runs. */
async function probeWithStatus() {
  sayStatus("Reconnecting…");
  const healthy = await checkConnection();
  if (healthy) {
    clearStatus();
    return true;
  }
  // one more go: the SDK has just been restarted and the first read can still be refused
  sayStatus("Reconnecting…");
  retryTimer = setTimeout(() => offerReload(), RESUME_TIMEOUT_SWITCH_MS);
  const second = await checkConnection();
  if (second) {
    clearStatus();
    return true;
  }
  sayStatus("Still not connected.");
  return false;
}

/* Run everything that has to happen after a resume. Returns what the handlers were given. */
async function runResume() {
  const wasDown = connectionState() === "down";
  const plan = resumePlan({ hiddenMs: hiddenFor(), healthy: !wasDown });
  hiddenAt = 0;
  if (plan.refresh) refreshLoginToken();

  /* A three-second tab switch is not worth a round trip, and it must not flash "Reconnecting…".
     Probe only when the absence was long enough to matter (plan.probe) or when the socket was
     already known to be down. Otherwise assume healthy: nothing had time to die.
     And not at all when the BROWSER says it is offline: the probe would only prove that again, the
     offline notice is already up, and probing would put our text over it. */
  let healthy = true;
  if (browserOffline()) {
    healthy = false; // the pages are told the truth without touching the banner
    report("core: resumed while the browser is offline", new Error("offline"));
  } else if (plan.probe || wasDown) {
    healthy = await probeWithStatus();
    if (!healthy) {
      /* the socket is down and being rebuilt: the pages are told anyway, minus the refetch advice,
         which is set below - a page that can show something useful does it instead of sitting
         there */
      report("core: the database is still not answering after a resume", new Error("resume probe"));
    }
  } else {
    clearStatus();
  }

  /* A probe that says the socket is dead always means "re-ask": whatever is on screen was read
     through a socket that was not answering, so it cannot be trusted whatever the clock said. */
  const applied = { ...plan, healthy, refetch: plan.refetch || !healthy };
  for (const fn of resumeHandlers.slice()) {
    try {
      fn(applied);
    } catch (e) {
      report("core: resume handler failed", e);
    }
  }
  return applied;
}

/* The single entry point. Debounced to once per RESUME.debounceMs, because returning to a tab
   fires `visibilitychange` AND often `pageshow`/`online` together. `fn(plan)` runs after the probe. */
export function onTabResumed(fn) {
  if (typeof fn === "function") resumeHandlers.push(fn);
  return () => {
    const i = resumeHandlers.indexOf(fn);
    if (i >= 0) resumeHandlers.splice(i, 1);
  };
}

function maybeResume(why) {
  const waited = nowMs() - lastResumeAt;
  if (lastResumeAt && waited < RESUME.debounceMs) return;
  lastResumeAt = nowMs();
  report("core: tab resumed (" + why + ")", { hiddenMs: Math.round(hiddenFor()) });
  runResume();
}

function noteVisibility() {
  try {
    if (document.visibilityState === "hidden") {
      hiddenAt = nowMs();
      lastResumeAt = 0; // a fresh hide always earns a fresh probe
    } else if (document.visibilityState === "visible") {
      maybeResume("visible");
    }
  } catch (e) {
    report("core: could not read the tab visibility", e);
  }
}

try {
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", noteVisibility);
    /* a tab that is already hidden when this module runs (rare, but possible with a prerender) */
    if (document.visibilityState === "hidden") hiddenAt = nowMs();
  }
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("pageshow", (event) => {
      if (event && event.persisted) maybeResume("pageshow");
    });
    window.addEventListener("online", () => maybeResume("online"));
  }
} catch (e) {
  report("core: could not watch the tab visibility", e);
}

/* ---------- one auth listener for the whole page ----------
   Every page calls this instead of onAuthStateChanged() directly. It behaves the same, but it tells
   assets/session.js the answer, so a page can show "couldn't check your login" instead of a
   skeleton that never goes away, and a late subscriber still gets the answer that already arrived.
   If the first answer does not come within AUTH_TIMEOUT_MS the page is told, once, that it failed;
   the listener itself is left in place, so a slow network still recovers on its own. */
const AUTH_TIMEOUT_MS = 9000;
/* The SDK is an ES module that has to be evaluated before anything here runs. A browser that
   cannot evaluate it (blocked CDN, very old browser, a broken cached copy) never reaches this
   line, which is why session.js arms its own watchdog first. */
let authAnswer = null; // null = still unknown
/* Every page module that asked for the login state. It is a permanent subscription list: signing in
   or out on the page itself must reach the page that is already open. Emptying this after the first
   answer is what made a login only take effect after a reload. */
const authWaiters = [];
/* The uid we last told the page about, so "same user again" is a no-op but a real change always is
   not. Comparing only the state string would swallow a switch from one account to another. */
let lastUid = null;

function settleAuth(state, current) {
  const uid = current ? current.uid : null;
  if (authAnswer === state && uid === lastUid) return;
  authAnswer = state;
  lastUid = uid;
  if (window.GNSession) window.GNSession.setAuth(state);
  /* notify in place: never truncate the list, or the next change reaches nobody */
  for (const fn of authWaiters) {
    try {
      fn(current);
    } catch (e) {
      report("core: auth listener failed", e);
    }
  }
}

onAuthStateChanged(
  auth,
  (current) => settleAuth(current ? "signed-in" : "guest", current),
  (error) => {
    report("core: could not check the login state", error);
    settleAuth("failed", null);
  },
);

setTimeout(() => {
  if (authAnswer !== null) return;
  report("core: the login state took too long to arrive", new Error("auth timeout"));
  settleAuth("failed", null);
}, AUTH_TIMEOUT_MS);

/* Subscribe to the login state: fn(current) runs immediately if the answer is already known. */
export function watchAuth(fn) {
  authWaiters.push(fn);
  if (authAnswer !== null) fn(auth.currentUser);
}

/* "Checking…" must not lie: after the deadline the page can say the check failed. */
export const authTimedOut = () => authAnswer === "failed";

/* Reused promises: getIdToken() and getIdTokenResult() already de-duplicate concurrent calls, so
   a burst of actions from one page costs one token read from storage. This just makes the
   "how many times did we ask" story explicit and testable. */
let tokenPromise = null;

function currentToken() {
  const current = auth.currentUser;
  if (!current) return Promise.reject(new Error("Please log in first."));
  if (!tokenPromise)
    tokenPromise = current.getIdToken().finally(() => {
      tokenPromise = null;
    });
  return tokenPromise;
}

/* Pages only READ from Firebase. Every change goes through the backend (/api/...). */
export async function api(path, body, options = {}) {
  if (simulate.failSend && path === "/messages/send")
    throw new Error("Message not sent (simulated failure). Tap retry.");
  if (!auth.currentUser) throw new Error("Please log in first.");
  const token = await currentToken();
  /* Pictures are uploaded as raw bytes to the same API (option rawBody), so the browser never
     talks to the image host and no extra origin is needed in the Content-Security-Policy. */
  const raw = options.rawBody;
  const url = API_BASE.replace(/\/+$/, "") + "/api" + path;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": raw ? raw.type || "application/octet-stream" : "application/json",
        Authorization: "Bearer " + token,
      },
      body: raw ? raw : JSON.stringify(body || {}),
    });
  } catch {
    throw new Error("Can't reach the server. Check your internet and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
  return data;
}

export const authMessages = {
  "auth/email-already-in-use": "This email already has an account. Try logging in.",
  "auth/invalid-email": "That email address does not look right.",
  "auth/weak-password": "Password is too weak. Use at least 6 characters.",
  "auth/invalid-credential": "Wrong email or password.",
  "auth/user-not-found": "No account with this email. Try signing up.",
  "auth/wrong-password": "Wrong email or password.",
  "auth/too-many-requests": "Too many tries. Please wait a bit and try again.",
  "auth/network-request-failed": "Network problem. Check your internet and try again.",
  "auth/operation-not-allowed": "Email sign-in is not turned on in Firebase yet.",
  "auth/unauthorized-domain": "This website address is not allowed in Firebase yet.",
};

/* Shared by every login / sign-up form. mode is "signup" or "login". Throws Firebase errors. */
export async function authenticate(mode, { name, email, password }) {
  if (mode === "signup") {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    try {
      await updateProfile(cred.user, { displayName: name });
      await api("/home/profile", { name });
    } catch (e) {
      report("signup: display name was not saved", e); // the account exists; the name can be added in Profile
    }
  } else {
    await signInWithEmailAndPassword(auth, email, password);
  }
}

export const authError = (e) =>
  authMessages[e && e.code] || "Something went wrong. Please try again.";

/* One place for recoverable errors we do not need to interrupt the user about.
   Keeps the console useful (context + error) instead of a bare console.error. */
export function report(where, error) {
  console.error("[gonetwork] " + where, error);
}
