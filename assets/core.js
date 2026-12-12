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
  ref,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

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
} catch {
  /* a page without the global still works */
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
