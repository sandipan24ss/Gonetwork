/* Shared by every page: Firebase setup, backend helper, login error texts.
   Change the backend address or Firebase settings HERE only. */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyBcLX7dcMjK3CWrmWydS0KBMurNArcAK6g",
  authDomain: "ai-atricle-hackathon-project.firebaseapp.com",
  databaseURL: "https://ai-atricle-hackathon-project-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "ai-atricle-hackathon-project",
  storageBucket: "ai-atricle-hackathon-project.firebasestorage.app",
  messagingSenderId: "428626180691",
  appId: "1:428626180691:web:f5cc880da51882bb4464a6",
  measurementId: "G-CEM4SLJDZ9"
};

export const API_BASE = "https://gonetwork-backend.vercel.app"; // no "/" at the end
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

/* Pages only READ from Firebase. Every change goes through the backend (/api/...). */
export async function api(path, body) {
  const current = auth.currentUser;
  if (!current) throw new Error("Please log in first.");
  const token = await current.getIdToken();
  let res;
  try {
    res = await fetch(API_BASE.replace(/\/+$/, "") + "/api" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body || {})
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
  "auth/unauthorized-domain": "This website address is not allowed in Firebase yet."
};
