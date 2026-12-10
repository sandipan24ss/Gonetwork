import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  ref,
  get,
  onValue,
  query,
  orderByChild,
  limitToLast,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { auth, db, api, authenticate, authError, report } from "./core.js";
import { esc, initials, skeletonRows, skeletonBubbles } from "./utils.js";

/* ---------- DATA MODEL ----------
   userChats/{myUid}/{chatId} = { withUid, withName, lastMessage, lastTime, unread, product }   <- my inbox (the index)
   chats/{chatId}/messages/{id} = { from, text, created, re? }                                  <- the conversation
   chatId = the two user ids, sorted, joined with "_"  -> same two people always share one chat   */
const chatIdFor = (a, b) => [a, b].sort().join("_");

const $ = (id) => document.getElementById(id);
const app = $("app"),
  listEl = $("chatList"),
  thread = $("thread"),
  input = $("msgInput"),
  sendBtn = $("sendBtn");

let user = null;
let chats = {}; // my inbox, live
let current = null; // { id, uid, name, product }
let stopMessages = null;
let stopInbox = null;
let urlHandled = false;
let loadedMessages = [];
let messagesReady = false;
let sending = false;
let markingRead = false;

/* ---------- helpers ---------- */
function toast(m, kind = "info") {
  const t = $("toast");
  t.textContent = m;
  t.setAttribute("role", kind === "error" ? "alert" : "status");
  t.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
  t.classList.toggle("toast-error", kind === "error");
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 5000);
}
function shortTime(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  if (s < 7 * 86400) return Math.floor(s / 86400) + "d";
  return new Date(ts).toLocaleDateString([], { day: "numeric", month: "short" });
}
function stampText(ts) {
  const d = new Date(ts),
    now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday " + time;
  return d.toLocaleDateString([], { day: "numeric", month: "short" }) + ", " + time;
}

/* ---------- INBOX ---------- */
function renderInbox() {
  const q = $("searchChats").value.trim().toLowerCase();
  let rows = Object.entries(chats)
    .map(([id, c]) => ({ id, ...c }))
    .sort((a, b) => (b.lastTime || 0) - (a.lastTime || 0));
  if (q)
    rows = rows.filter((r) =>
      String(r.withName || "")
        .toLowerCase()
        .includes(q),
    );

  if (!rows.length) {
    listEl.innerHTML = q
      ? `<div class="empty"><p>No chats match "${esc(q)}".</p></div>`
      : `<div class="empty"><div class="ring">✉</div><h3>No messages yet</h3>
         <p>Tap <b>Message</b> on any post to start a conversation.</p>
         <a class="link" href="home.html">Browse posts</a></div>`;
    return;
  }
  listEl.innerHTML = rows
    .map(
      (r) => `
    <button class="chat-item ${r.unread ? "unread" : ""} ${current && current.id === r.id ? "active" : ""}" data-id="${esc(r.id)}" ${current && current.id === r.id ? 'aria-current="true"' : ""}>
      <div class="avatar lg">${esc(initials(r.withName))}</div>
      <div class="chat-info">
        <div class="chat-name">${esc(r.withName || "GoNetwork user")}</div>
        <div class="chat-last">${esc(r.lastMessage || r.product || "")}</div>
      </div>
      <div class="chat-side">
        <span class="chat-time">${r.lastTime ? esc(shortTime(r.lastTime)) : ""}</span>
        ${r.unread ? '<span class="dot"><span class="sr-only">Unread</span></span>' : ""}
      </div>
    </button>`,
    )
    .join("");
}
listEl.addEventListener("click", (e) => {
  const item = e.target.closest(".chat-item");
  if (!item) return;
  const id = item.dataset.id,
    c = chats[id];
  if (c) openChat({ id, uid: c.withUid, name: c.withName || "GoNetwork user", product: "" }, true);
});
$("searchChats").addEventListener("input", renderInbox);

/* ---------- CONVERSATION ---------- */
function showList() {
  app.classList.remove("show-chat");
  document.body.classList.remove("in-chat");
}

function openChat(chat, pushHistory) {
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  current = chat;
  loadedMessages = [];
  messagesReady = false;
  app.classList.add("show-chat");
  document.body.classList.add("in-chat");
  if (pushHistory) history.pushState({ chat: chat.id }, "", "messages.html");

  $("chatView").style.display = "flex";
  $("headAvatar").textContent = initials(chat.name);
  $("headName").textContent = chat.name;
  $("headSub").textContent = chat.product ? "About: " + chat.product : "";
  input.value = "";
  sendBtn.disabled = true;
  delete thread.dataset.ready;
  renderThread.lastId = null;
  renderThread();
  renderInbox();

  stopMessages = onValue(
    query(ref(db, `chats/${chat.id}/messages`), orderByChild("created"), limitToLast(200)),
    (snap) => {
      const list = [];
      snap.forEach((child) => {
        const v = child.val();
        if (v && v.text) list.push({ ...v, id: child.key });
      });
      loadedMessages = list;
      messagesReady = true;
      renderThread();
      markRead();
    },
    (err) => {
      console.error(err);
      messagesReady = true;
      renderThread();
      toast("Couldn't load this chat.", "error");
    },
  );
  if (window.matchMedia("(min-width:800px)").matches) input.focus();
  else $("headName").focus();
}

function resetChatView() {
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  current = null;
  $("chatView").style.display = "none";
  showList();
  renderInbox();
}

function closeChat() {
  if (history.state && history.state.chat) {
    history.back();
    return;
  }
  resetChatView();
  history.replaceState(null, "", "messages.html");
}
$("backBtn").addEventListener("click", closeChat);
addEventListener("popstate", () => {
  if (!current) return;
  resetChatView();
});

function renderThread() {
  if (!current) return;
  const items = loadedMessages;
  let html = `
    <div class="intro">
      <div class="avatar xl">${esc(initials(current.name))}</div>
      <strong>${esc(current.name)}</strong>
      <span>GoNetwork user</span>
    </div>`;

  if (!messagesReady) {
    html += skeletonBubbles();
  } else if (!items.length && current.product) {
    html += `<div class="about">You're messaging about: ${esc(current.product)}</div>`;
  }

  let prev = null,
    lastRe = "";
  items.forEach((m, i) => {
    const mine = m.from === user.uid;
    if (!prev || m.created - prev.created > 30 * 60 * 1000) {
      html += `<div class="stamp">${esc(stampText(m.created))}</div>`;
      prev = null;
    }
    if (m.re && m.re !== lastRe) {
      html += `<div class="about">About: ${esc(m.re)}</div>`;
      lastRe = m.re;
      prev = null;
    }
    const next = items[i + 1];
    const sameAsPrev = prev && prev.from === m.from;
    const sameAsNext =
      next &&
      next.from === m.from &&
      next.created - m.created <= 30 * 60 * 1000 &&
      (!next.re || next.re === lastRe);
    html += `<div class="msg ${mine ? "me" : "them"} ${sameAsPrev ? "join-prev" : ""} ${sameAsNext ? "join-next" : ""} ${m.pending ? "pending" : ""}"><span class="sr-only">${mine ? "You" : esc(current.name)}: </span>${esc(m.text)}</div>`;
    prev = m;
  });

  const stick =
    thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120 || !thread.dataset.ready;
  const last = items[items.length - 1]; // announce new incoming messages only (not the whole thread)
  if (last && last.id !== renderThread.lastId && !last.pending) {
    if (renderThread.lastId && last.from !== user.uid)
      $("liveMsg").textContent = current.name + ": " + last.text;
    renderThread.lastId = last.id;
  }
  thread.innerHTML = html;
  if (stick) thread.scrollTop = thread.scrollHeight;
  thread.dataset.ready = "1";
}

function markRead() {
  if (!current || !user) return;
  const entry = chats[current.id];
  if (entry && entry.unread && !markingRead) {
    markingRead = true;
    api("/messages/read", { to: current.uid })
      .catch(() => {})
      .finally(() => {
        markingRead = false;
      });
  }
}

input.addEventListener("input", () => {
  sendBtn.disabled = !input.value.trim();
});

$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !current || !user || sending) return;
  sending = true;

  const other = current.uid,
    now = Date.now();
  const key = "tmp" + now; // placeholder until the live update arrives
  const msg = { from: user.uid, text, created: now };
  if (current.product) msg.re = current.product; // shown while sending; the server sets the real tag
  const postId = current.postId || null;

  input.value = "";
  sendBtn.disabled = true;
  loadedMessages = [...loadedMessages, { ...msg, id: key, pending: true }];
  renderThread();

  try {
    await api("/messages/send", { to: other, text, post: postId });
    current.product = "";
    current.postId = null; // only the first message carries it
  } catch (err) {
    console.error(err);
    loadedMessages = loadedMessages.filter((m) => m.id !== key);
    renderThread();
    input.value = text;
    sendBtn.disabled = false;
    toast(err.message, "error");
  }
  sending = false;
  input.focus();
});

/* ---------- OPEN A CHAT FROM A POST (messages.html?to=<uid>&post=<postId>) ---------- */
async function handleUrl() {
  if (urlHandled) return;
  urlHandled = true;
  const params = new URLSearchParams(location.search);
  const to = params.get("to"),
    postId = params.get("post");
  if (!to) return;
  if (to === user.uid) {
    toast("That's your own post.");
    history.replaceState(null, "", "messages.html");
    return;
  }

  const id = chatIdFor(user.uid, to);
  let name = chats[id] && chats[id].withName,
    product = "";
  if (postId) {
    try {
      const snap = await get(ref(db, "posts/" + postId));
      const post = snap.val();
      if (post && post.uid === to) {
        name = post.author || name;
        product = post.product || "";
      }
    } catch (e) {
      report("chat: could not read the post being discussed", e);
    }
  }
  history.replaceState(null, "", "messages.html");
  openChat({ id, uid: to, name: name || "GoNetwork user", product, postId: postId || null }, false);
}

/* ---------- LOGIN STATE ---------- */
onAuthStateChanged(auth, async (current_) => {
  user = current_;
  $("authChecking").style.display = "none"; // login state is now known
  if (stopInbox) {
    stopInbox();
    stopInbox = null;
  }
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  current = null;
  chats = {};

  if (!user) {
    app.style.visibility = "hidden";
    app.style.display = "none";
    $("guest").style.display = "block";
    document.body.classList.remove("in-chat");
    return;
  }
  $("guest").style.display = "none";
  app.style.display = "grid";
  app.style.visibility = "visible";

  listEl.innerHTML = skeletonRows();
  stopInbox = onValue(
    ref(db, "userChats/" + user.uid),
    (snap) => {
      chats = snap.val() || {};
      renderInbox();
      if (current) markRead();
      handleUrl();
    },
    (err) => {
      console.error(err);
      listEl.innerHTML = `<div class="empty"><h3>Couldn't load messages</h3><p>Check your internet connection and the Firebase database rules, then refresh.</p></div>`;
    },
  );
});

/* ---------- LOGIN / SIGN UP FORM ---------- */
const authForm = $("authForm"),
  authErr = $("authErr"),
  authGo = $("authGo");
let mode = "login";
function setMode(m) {
  mode = m;
  const su = m === "signup";
  authForm.classList.toggle("is-signup", su);
  $("authName").required = su;
  $("authTitle").textContent = su ? "Create an account" : "Log in to see your messages";
  authGo.textContent = su ? "Create account" : "Log in";
  authErr.textContent = "";
  $("authSwitch").innerHTML = su
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
$("authSwitch").addEventListener("click", (e) => {
  const m = e.target.dataset && e.target.dataset.m;
  if (m) setMode(m);
});
setMode("login");

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authErr.textContent = "";
  const label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = $("authEmail").value.trim(),
      password = $("authPass").value;
    const name = mode === "signup" ? $("authName").value.trim() : "";
    await authenticate(mode, { name, email, password });
  } catch (err) {
    authErr.textContent = authError(err);
    authGo.textContent = label;
  }
  authGo.disabled = false;
});

/* keep "5m / 2h" labels fresh */
setInterval(() => {
  if (user && !current) renderInbox();
}, 60000);
