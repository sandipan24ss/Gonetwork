import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  ref,
  onValue,
  get,
  query,
  orderByChild,
  limitToLast,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { auth, db, api, authenticate, authError } from "./core.js";
import {
  esc,
  initials,
  bindActions,
  skeletonFeed,
  skeletonBubbles,
  confirmDialog,
} from "./utils.js";

/* ---------- state ---------- */
let groups = [];
let loaded = false;
let authReady = false; // false = still checking login (never treated as "logged out")
let loadError = "";
let user = null;
let joined = {}; // groupId -> true/false (am I a member?)
let filter = "all";
const delta = {}; // groupId -> {base, d}: member count change shown instantly, before the backend confirms
const busy = {}; // groupId -> true while its join/leave request runs
const $ = (id) => document.getElementById(id);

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
function isMine(g) {
  return !!(user && g.uid === user.uid);
}
function isMember(g) {
  return isMine(g) || !!joined[g.id];
}
function timeLeft(g) {
  const ms = Number(g.deadline || 0) - Date.now();
  if (ms <= 0) return "Ended";
  const d = Math.floor(ms / 86400000),
    h = Math.floor(ms / 3600000);
  return d >= 1 ? d + (d === 1 ? " day left" : " days left") : Math.max(1, h) + " hr left";
}
function countOf(g) {
  return Math.max(1, Number(g.memberCount || 1) + (delta[g.id] ? delta[g.id].d : 0));
}
function stateOf(g) {
  const count = countOf(g),
    min = Number(g.minMembers || 2),
    max = Number(g.maxMembers || 1000);
  if (g.status === "closed") return { key: "closed", label: "Closed" };
  if (Number(g.deadline || 0) <= Date.now()) return { key: "ended", label: "Ended" };
  if (count >= max) return { key: "full", label: "Full" };
  if (count >= min) return { key: "ready", label: "Ready to buy" };
  return { key: "open", label: "Open" };
}
const isOpen = (g) => ["open", "ready"].includes(stateOf(g).key);
function closeModal(id) {
  $(id).classList.remove("show");
}
function goProfile() {
  location.href = "home.html#profile";
}
function setFilter(f, btn) {
  filter = f;
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
  btn.classList.add("active");
  render();
}

/* ---------- live data (read only) ---------- */
onValue(
  query(ref(db, "groupBuys"), orderByChild("created"), limitToLast(50)),
  (snap) => {
    const list = [];
    snap.forEach((child) => {
      const v = child.val();
      if (v && typeof v === "object") list.push({ ...v, id: child.key });
    });
    groups = list.sort((a, b) => (b.created || 0) - (a.created || 0));
    for (const g of groups) {
      if (delta[g.id] && !busy[g.id] && Number(g.memberCount || 1) !== delta[g.id].base)
        delete delta[g.id];
    }
    loaded = true;
    loadError = "";
    render();
    loadMembership();
  },
  (err) => {
    console.error(err);
    loaded = true;
    loadError = String((err && err.code) || "error")
      .toLowerCase()
      .includes("permission")
      ? "denied"
      : "error";
    render();
  },
);

async function loadMembership() {
  if (!user) return;
  const me = user.uid;
  const todo = groups.filter((g) => !isMine(g) && !(g.id in joined));
  await Promise.all(
    todo.map(async (g) => {
      try {
        const s = await get(ref(db, "groupMembers/" + g.id + "/" + me));
        joined[g.id] = s.val() != null;
      } catch {
        joined[g.id] = false;
      }
    }),
  );
  if (user && user.uid === me) render();
}

onAuthStateChanged(auth, (current) => {
  user = current;
  authReady = true;
  joined = {};
  if (!current && chatId) closeChat();
  $("avatar").setAttribute("aria-label", "Your profile");
  $("avatar").textContent = current
    ? initials(current.displayName || (current.email || "U").split("@")[0])
    : "?";
  render();
  loadMembership();
});

/* ---------- list ---------- */
function render() {
  const feed = $("feed");
  if (!loaded) {
    feed.innerHTML = skeletonFeed("Loading group buys…");
    return;
  }
  if (loadError) {
    feed.innerHTML =
      '<div class="empty"><h3>Couldn\'t load group buys</h3><p>' +
      (loadError === "denied"
        ? "The database is not allowing reads yet. Check the Firebase database rules."
        : "Check your internet connection and refresh the page.") +
      "</p></div>";
    return;
  }
  const needsUser = filter === "joined" || filter === "mine"; // these views depend on who you are
  if (needsUser && (!authReady || (user && groups.some((g) => !isMine(g) && !(g.id in joined))))) {
    feed.innerHTML = skeletonFeed("Loading your groups…");
    return;
  }
  const q = $("search").value.trim().toLowerCase();
  let list = groups.slice();
  if (filter === "open") list = list.filter(isOpen);
  if (filter === "joined") list = list.filter((g) => isMember(g));
  if (filter === "mine") list = list.filter(isMine);
  if (q)
    list = list.filter((g) =>
      [g.product, g.location, g.category, g.organizer].join(" ").toLowerCase().includes(q),
    );
  if (!list.length) {
    const none = !groups.length && !q && filter === "all";
    feed.innerHTML =
      '<div class="empty"><h3>' +
      (none ? "No group buys yet" : "Nothing found") +
      "</h3><p>" +
      (none
        ? "Be the first. Tap Start a group and invite buyers who want the same thing."
        : "Try another search or filter.") +
      "</p></div>";
    return;
  }
  feed.innerHTML = list.map(card).join("");
}

function card(g) {
  const st = stateOf(g),
    count = countOf(g),
    min = Number(g.minMembers || 2),
    max = Number(g.maxMembers || 1000);
  const pct = Math.min(100, Math.round((count / min) * 100));
  const pn = esc(g.product || "group"),
    id = esc(g.id),
    mine = isMine(g),
    member = isMember(g),
    open = isOpen(g);
  const pend = busy[g.id] ? " pending" : "";
  const known = authReady && (!user || mine || g.id in joined); // membership still loading -> placeholder buttons, not "Join"
  const chatBtn = `<button class="btn btn-main" data-action="openChat" data-arg="${id}" aria-label="Open chat: ${pn}">Open chat</button>`;
  let buttons = "";
  if (!known) {
    buttons = '<span class="skel skel-btn"></span><span class="skel skel-btn"></span>';
  } else if (mine) {
    buttons =
      chatBtn +
      (open
        ? `<button class="btn btn-danger" data-action="closeGroup" data-arg="${id}" aria-label="Close group: ${pn}">Close group</button>`
        : "");
  } else if (member) {
    buttons =
      chatBtn +
      `<button class="btn btn-done${pend}" data-action="leave" data-arg="${id}" aria-label="Leave group: ${pn}">✓ Joined · Leave</button>`;
  } else {
    buttons =
      `<button class="btn btn-soft" data-action="messageOrganizer" data-arg="${id}" aria-label="Message organizer: ${pn}">Message organizer</button>` +
      (open
        ? `<button class="btn btn-main${pend}" data-action="join" data-arg="${id}" aria-label="Join group: ${pn}">Join group</button>`
        : "");
  }
  return `<article class="card">
   <div class="card-top"><span class="who">by ${esc(g.organizer || "GoNetwork user")}</span><span class="tag ${st.key === "ready" ? "ready" : ["closed", "ended", "full"].includes(st.key) ? "off" : ""}">${esc(st.label)}</span></div>
   <div class="meta">${esc(g.category || "General")} • ${esc(g.location || "")}</div>
   <h2 class="name">${esc(g.product || "Product")}</h2>
   <div class="grid">
    <div class="box"><small>Target price</small><strong>${esc(g.targetPrice || "-")}</strong></div>
    <div class="box"><small>Time</small><strong>${esc(timeLeft(g))}</strong></div>
   </div>
   <div class="progress"><div class="bar" role="progressbar" aria-label="Members joined" aria-valuemin="0" aria-valuemax="${min}" aria-valuenow="${Math.min(count, min)}"><i style="width:${pct}%"></i></div>
    <p>${count} joined · needs ${min} · up to ${max}</p></div>
   <div class="details">${esc(g.details || "")}</div>
   ${buttons ? `<div class="actions">${buttons}</div>` : ""}
  </article>`;
}

/* ---------- actions (all through the backend) ---------- */
function needLogin(note) {
  openAuth(note);
}
function keepDelta(id) {
  setTimeout(() => {
    if (!busy[id] && delta[id]) {
      delete delta[id];
      render();
    }
  }, 8000);
} // safety: drop the temporary count later
async function join(id) {
  if (!user) return needLogin("Log in to join this group buy.");
  const g = groups.find((x) => x.id === id);
  if (!g || busy[id]) return;
  busy[id] = true;
  joined[id] = true;
  delta[id] = { base: Number(g.memberCount || 1), d: 1 }; // show it instantly
  render();
  try {
    const r = await api("/group-buys/join", { id });
    toast(r.ready ? "Joined! The group has enough people." : "You joined the group.");
    keepDelta(id);
  } catch (e) {
    joined[id] = false;
    delete delta[id];
    toast(e.message, "error"); // undo
  }
  delete busy[id];
  render();
}
async function leave(id) {
  if (!user) return;
  const g = groups.find((x) => x.id === id);
  if (!g || busy[id]) return;
  const yes = await confirmDialog({
    title: "Leave this group buy?",
    body: "You will lose access to its group chat and your seat will be released.",
    confirmLabel: "Leave",
  });
  if (!yes) return;
  if (chatId === id) closeChat();
  busy[id] = true;
  joined[id] = false;
  delta[id] = { base: Number(g.memberCount || 1), d: -1 };
  render();
  try {
    await api("/group-buys/leave", { id });
    toast("You left the group.");
    keepDelta(id);
  } catch (e) {
    joined[id] = true;
    delete delta[id];
    toast(e.message, "error");
  }
  delete busy[id];
  render();
}
async function closeGroup(id) {
  const yes = await confirmDialog({
    title: "Close this group buy?",
    body: "Nobody else will be able to join once it is closed.",
    confirmLabel: "Close group",
  });
  if (!yes) return;
  try {
    await api("/group-buys/close", { id });
    toast("Group closed.");
  } catch (e) {
    toast(e.message, "error");
  }
}
function messageOrganizer(id) {
  if (!user) return needLogin("Log in to message the organizer.");
  const g = groups.find((x) => x.id === id);
  if (!g || !g.uid) return;
  location.href = "messages.html?to=" + encodeURIComponent(g.uid);
}

/* ---------- start a group ---------- */
function openCreate() {
  if (!user) return needLogin("Log in to start a group buy.");
  $("gErr").textContent = "";
  $("gHint").classList.remove("show");
  $("createModal").classList.add("show");
}
function priceValue() {
  return Number(String($("gPrice").value).replace(/[,\s₹]/g, ""));
}
function formValues() {
  return {
    category: $("gCategory").value,
    product: $("gProduct").value.trim(),
    location: $("gLocation").value.trim(),
    price: priceValue(),
    details: $("gDetails").value.trim(),
    minMembers: Number($("gMin").value),
    maxMembers: Number($("gMax").value),
    deadlineDays: Number($("gDays").value),
  };
}
$("gCheck").addEventListener("click", async () => {
  const v = formValues(),
    hint = $("gHint");
  $("gErr").textContent = "";
  if (v.product.length < 2) {
    $("gErr").textContent = "Type the product name first.";
    return;
  }
  const btn = $("gCheck");
  btn.disabled = true;
  try {
    const body = { product: v.product, location: v.location };
    if (v.price > 0) body.price = v.price;
    const r = await api("/group-buys/matches", body);
    const n = r.matches.length,
      avg = r.summary.averageTargetPrice;
    hint.textContent = n
      ? `${n} other ${n === 1 ? "buyer wants" : "buyers want"} something similar` +
        (avg ? ` · average target price ₹${Number(avg).toLocaleString("en-IN")}` : "") +
        "."
      : "No similar buyers yet. You would be the first.";
    hint.classList.add("show");
  } catch (e) {
    $("gErr").textContent = e.message;
  }
  btn.disabled = false;
});
$("createForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const v = formValues(),
    btn = $("gGo");
  $("gErr").textContent = "";
  if (!(v.price > 0)) {
    $("gErr").textContent = "Enter a valid price.";
    return;
  }
  if (v.minMembers > v.maxMembers) {
    $("gErr").textContent = "Minimum people can't be more than maximum.";
    return;
  }
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>Starting…';
  try {
    const g = await api("/group-buys/create", v);
    joined[g.id] = true;
    closeModal("createModal");
    $("createForm").reset();
    $("gMin").value = 5;
    $("gMax").value = 20;
    $("gDays").value = 14;
    toast("Your group buy is live.");
  } catch (e) {
    $("gErr").textContent = e.message;
  }
  btn.disabled = false;
  btn.textContent = "Start group";
});

/* ---------- group chat + members (read live from Firebase, send through the backend) ---------- */
let chatReady = false,
  chatId = null,
  stopMsgs = null,
  stopMembers = null,
  chatMsgs = [],
  pending = [],
  members = {},
  showMembers = false;
function timeShort(ms) {
  const d = new Date(Number(ms || Date.now()));
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function joinedAgo(ms) {
  const s = Math.floor((Date.now() - Number(ms || 0)) / 1000);
  if (!ms || s < 0) return "";
  if (s < 3600) return "Joined " + Math.max(1, Math.floor(s / 60)) + " min ago";
  if (s < 86400) return "Joined " + Math.floor(s / 3600) + " hr ago";
  const d = Math.floor(s / 86400);
  return "Joined " + d + (d === 1 ? " day ago" : " days ago");
}
function openChat(id) {
  if (!user) return needLogin("Log in to open the group chat.");
  const g = groups.find((x) => x.id === id);
  if (!g) return;
  closeChat();
  chatId = id;
  chatMsgs = [];
  pending = [];
  members = {};
  showMembers = false;
  renderChat.lastId = null;
  chatReady = false;
  $("chatTitle").textContent = g.product || "Group chat";
  $("chatSub").textContent = "Loading…";
  $("chat").classList.add("show");
  document.body.style.overflow = "hidden";
  setMembersView(false);
  renderChat();
  stopMsgs = onValue(
    query(ref(db, "groupChats/" + id + "/messages"), orderByChild("created"), limitToLast(100)),
    (snap) => {
      if (chatId !== id) return;
      const list = [];
      snap.forEach((child) => {
        const v = child.val();
        if (v && typeof v === "object") list.push({ ...v, id: child.key });
      });
      chatMsgs = list.sort((a, b) => (a.created || 0) - (b.created || 0));
      chatReady = true;
      renderChat();
    },
    (err) => {
      if (chatId !== id) return;
      console.error(err);
      toast("You can't open this chat. Join the group first.");
      closeChat();
    },
  );
  stopMembers = onValue(
    ref(db, "groupMembers/" + id),
    (snap) => {
      if (chatId !== id) return;
      members = snap.val() || {};
      const n = Object.keys(members).length;
      $("chatSub").textContent = n + (n === 1 ? " member" : " members");
      if (showMembers) renderMembers();
    },
    (err) => console.error(err),
  );
  setTimeout(() => {
    if (chatId === id) $("chatInput").focus();
  }, 50);
}
function closeChat() {
  if (stopMsgs) {
    stopMsgs();
    stopMsgs = null;
  }
  if (stopMembers) {
    stopMembers();
    stopMembers = null;
  }
  chatId = null;
  pending = [];
  $("chat").classList.remove("show");
  document.body.style.overflow = "";
}
function renderChat() {
  const body = $("chatBody");
  const near = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
  const shown = pending.filter((p) => !(p.serverId && chatMsgs.some((m) => m.id === p.serverId)));
  if (!chatReady && !shown.length) {
    body.innerHTML = skeletonBubbles();
    return;
  }
  if (!chatMsgs.length && !shown.length) {
    body.innerHTML =
      '<div class="chat-empty">No messages yet.<br>Say hello and plan the purchase together.</div>';
    return;
  }
  const lastM = chatMsgs[chatMsgs.length - 1]; // announce new incoming messages only
  if (lastM && lastM.id !== renderChat.lastId) {
    if (renderChat.lastId && !(user && lastM.from === user.uid))
      $("liveMsg").textContent = (lastM.name || "Member") + ": " + lastM.text;
    renderChat.lastId = lastM.id;
  }
  const mine = (m) => user && m.from === user.uid;
  body.innerHTML =
    chatMsgs
      .map(
        (m) =>
          `<div class="bubble ${mine(m) ? "me" : "them"}">${mine(m) ? '<span class="sr-only">You: </span>' : `<span class="who">${esc(m.name || "Member")}</span>`}${esc(m.text)}<time>${esc(timeShort(m.created))}</time></div>`,
      )
      .join("") +
    shown
      .map((p) => `<div class="bubble me sending">${esc(p.text)}<time>Sending…</time></div>`)
      .join("");
  if (near || shown.length) body.scrollTop = body.scrollHeight;
}
function memberRows() {
  const g = groups.find((x) => x.id === chatId) || {};
  return Object.entries(members)
    .map(([uid, v]) => {
      const name = (v && typeof v === "object" && v.name) || "Member";
      const joinedAt = v && typeof v === "object" ? v.joined : v;
      return { uid, name, joinedAt, organizer: uid === g.uid, you: !!(user && uid === user.uid) };
    })
    .sort(
      (a, b) =>
        b.organizer - a.organizer || b.you - a.you || String(a.name).localeCompare(String(b.name)),
    );
}
function renderMembers() {
  const g = groups.find((x) => x.id === chatId) || {};
  const rows = memberRows();
  const leaveBlock =
    g.uid === (user && user.uid)
      ? '<p class="note-line">You started this group. To end it, tap Close group on the group card.</p>'
      : `<div class="leave-wrap"><button class="btn btn-danger" data-action="leave" data-arg="${esc(chatId)}">Leave this group</button></div>`;
  $("membersView").innerHTML =
    rows
      .map(
        (r) =>
          `<div class="member"><div class="av">${esc(initials(r.name))}</div><div class="nm">${esc(r.name)}<small>${esc(joinedAgo(r.joinedAt))}</small></div>${r.organizer ? '<span class="tag ready">Organizer</span>' : r.you ? '<span class="tag">You</span>' : ""}</div>`,
      )
      .join("") + leaveBlock;
}
function setMembersView(on) {
  showMembers = on;
  $("membersView").style.display = on ? "block" : "none";
  $("chatBody").style.display = on ? "none" : "flex";
  $("chatForm").style.display = on ? "none" : "flex";
  $("chatTab").textContent = on ? "Chat" : "Members";
  if (on) renderMembers();
}
function toggleMembers() {
  setMembersView(!showMembers);
}
$("chatForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("chatInput"),
    text = input.value.trim(),
    id = chatId;
  if (!text || !id) return;
  input.value = ""; // clear and show the message at once
  const tmp = { text, serverId: null };
  pending.push(tmp);
  renderChat();
  try {
    const r = await api("/group-buys/chat/send", { id, text });
    tmp.serverId = r.id;
    if (chatId === id) renderChat();
    setTimeout(() => {
      pending = pending.filter((p) => p !== tmp);
      if (chatId === id) renderChat();
    }, 10000);
  } catch (e) {
    pending = pending.filter((p) => p !== tmp); // undo the instant message
    if (chatId === id) {
      renderChat();
      if (!input.value) input.value = text;
    }
    toast(e.message || "Couldn't send. Please try again.", "error");
  }
});

/* ---------- login / sign up ---------- */
const authForm = $("authForm"),
  authErr = $("authErr"),
  authGo = $("authGo");
let authMode = "login";
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  authForm.classList.toggle("is-signup", signup);
  $("authName").required = signup;
  $("authPass").autocomplete = signup ? "new-password" : "current-password";
  $("authTitle").textContent = signup ? "Create account" : "Log in";
  authGo.textContent = signup ? "Create account" : "Log in";
  authErr.textContent = "";
  $("authSwitch").innerHTML = signup
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
$("authSwitch").addEventListener("click", (e) => {
  const m = e.target.dataset && e.target.dataset.m;
  if (m) setAuthMode(m);
});
function openAuth(note) {
  setAuthMode("login");
  $("authNote").textContent = note || "";
  $("authModal").classList.add("show");
}
authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authErr.textContent = "";
  const signup = authMode === "signup",
    label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = $("authEmail").value.trim(),
      password = $("authPass").value;
    const name = signup ? $("authName").value.trim() : "";
    await authenticate(authMode, { name, email, password });
    toast(signup ? "Account created. Add your details in Profile." : "Welcome back");
    authForm.reset();
    closeModal("authModal");
  } catch (e) {
    authErr.textContent = authError(e);
    authGo.textContent = label;
  }
  authGo.disabled = false;
});

document.querySelectorAll(".overlay").forEach((o) =>
  o.addEventListener("click", (e) => {
    if (e.target === o) o.classList.remove("show");
  }),
);
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (chatId) closeChat();
    document.querySelectorAll(".overlay.show").forEach((o) => o.classList.remove("show"));
  }
});

bindActions({
  setFilter,
  openCreate,
  closeModal,
  join,
  leave,
  closeGroup,
  messageOrganizer,
  goProfile,
  openChat,
  closeChat,
  toggleMembers,
});
let searchTimer;
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(render, 150);
});
setAuthMode("login");
render();
