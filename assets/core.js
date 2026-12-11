/* Shared by every page: Firebase setup, backend helper, login error texts.
   Change the backend address or Firebase settings HERE only. */
import {
  initializeApp,
  getApps,
  getApp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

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
export const db = getDatabase(app);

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
