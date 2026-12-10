import {
  onAuthStateChanged,
  signOut,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  ref,
  onValue,
  query,
  orderByChild,
  limitToLast,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { auth, db, api, authenticate, authError, report } from "./core.js";
import {
  esc as escapeHTML,
  initials,
  timeAgo,
  bindActions,
  skeletonFeed,
  categoryGroup,
  confirmDialog,
} from "./utils.js";

/* ---------- STATE ---------- */
let posts = []; // latest posts from Firebase
let postsLoaded = false;
/* false = "still checking". We never show "guest" or "not logged in" until Firebase has answered. */
let pendingAction = null; // what the user clicked before being asked to log in; runs after login
let authReady = false,
  profileReady = false,
  chatsReady = false;
let postsError = "";
let user = null; // Firebase user, or null for guests
let profile = {}; // /users/{uid}
let myChats = {}; // my inbox (userChats/{uid}): Chats count + unread badge
let showingMyPosts = false;
let activeCategory = "All";
const optimistic = {}; // postId -> true/false: what the user just chose (shown instantly, before the backend answers)
const busy = {}; // postId -> true while its request is running

/* ---------- HELPERS ---------- */
function toast(message, kind = "info") {
  const element = document.getElementById("toast");
  element.textContent = message;
  element.setAttribute("role", kind === "error" ? "alert" : "status");
  element.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
  element.classList.toggle("toast-error", kind === "error");
  element.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove("show"), 5000);
}
function myName() {
  if (!user) return "Guest";
  return profile.name || user.displayName || (user.email ? user.email.split("@")[0] : "User");
}
function serverCount(post) {
  return post.interests && typeof post.interests === "object"
    ? Object.keys(post.interests).length
    : 0;
}
function serverInterested(post) {
  return !!(user && post.interests && post.interests[user.uid]);
}
function isInterested(post) {
  return post.id in optimistic ? optimistic[post.id] : serverInterested(post);
}
function interestCount(post) {
  const base = serverCount(post);
  if (!(post.id in optimistic)) return base;
  const was = serverInterested(post),
    now = optimistic[post.id];
  return Math.max(0, base + (now && !was ? 1 : !now && was ? -1 : 0));
}
function isOwn(post) {
  return !!(user && post.uid && post.uid === user.uid);
}
function getField(post, names, fallback = "") {
  for (const name of names) {
    if (post[name] !== undefined && post[name] !== null && post[name] !== "") {
      return post[name];
    }
  }
  return fallback;
}

function setCategory(category, button) {
  activeCategory = category;
  document.querySelectorAll(".category-btn").forEach((btn) => btn.classList.remove("active"));
  button.classList.add("active");
  renderFeed();
}

/* ---------- FIREBASE: POSTS (live, newest first) ---------- */
onValue(
  query(ref(db, "posts"), orderByChild("created"), limitToLast(100)),
  (snapshot) => {
    const list = [];
    snapshot.forEach((child) => {
      const value = child.val();
      if (value && typeof value === "object") list.push({ ...value, id: child.key });
    });
    posts = list;
    for (const p of list) {
      if (p.id in optimistic && !busy[p.id] && serverInterested(p) === optimistic[p.id])
        delete optimistic[p.id];
    }
    postsLoaded = true;
    postsError = "";
    renderFeed();
    renderProfile();
  },
  (error) => {
    console.error(error);
    postsLoaded = true;
    postsError = error && error.code ? error.code : "error";
    renderFeed();
  },
);

/* ---------- FIREBASE: LOGIN STATE + PROFILE ---------- */
let stopProfileListener = null;
let stopChatsListener = null;
onAuthStateChanged(auth, (current) => {
  user = current;
  authReady = true;
  profileReady = !current;
  chatsReady = !current;
  profile = {};
  if (stopProfileListener) {
    stopProfileListener();
    stopProfileListener = null;
  }
  if (stopChatsListener) {
    stopChatsListener();
    stopChatsListener = null;
  }
  myChats = {};
  renderBadge();
  if (current) {
    stopChatsListener = onValue(
      ref(db, "userChats/" + current.uid),
      (snapshot) => {
        myChats = snapshot.val() || {};
        chatsReady = true;
        renderBadge();
        renderProfile();
      },
      (error) => {
        console.error(error);
        chatsReady = true;
        renderProfile();
      },
    );
    stopProfileListener = onValue(
      ref(db, "users/" + current.uid),
      (snapshot) => {
        profile = snapshot.val() || {};
        profileReady = true;
        renderProfile();
        renderFeed();
      },
      (error) => {
        console.error(error);
        profileReady = true;
        renderProfile();
      },
    );
  } else {
    showingMyPosts = false;
  }
  renderProfile();
  renderFeed();
  if (current && pendingAction && document.getElementById("authModal").classList.contains("show")) {
    const resume = pendingAction;
    pendingAction = null;
    resume(); // finish what they were doing
  } else if (current) pendingAction = null;
});

/* ---------- FEED ---------- */
// post.html has detailed categories (e.g. "Cars & Car Accessories"); the chips are broader groups

function renderFeed() {
  const feed = document.getElementById("feed");
  const query = document.getElementById("searchInput").value.trim().toLowerCase();

  if (!postsLoaded) {
    feed.innerHTML = skeletonFeed("Loading posts…");
    return;
  }
  if (postsError) {
    const denied = postsError.toLowerCase().includes("permission");
    feed.innerHTML = `<div class="empty-state"><h3>Couldn't load posts</h3><p>${
      denied
        ? "The database is not allowing reads yet. Check the Firebase database rules."
        : "Check your internet connection and refresh the page."
    }</p></div>`;
    return;
  }

  let list = [...posts].sort((a, b) => (b.created || 0) - (a.created || 0));

  if (showingMyPosts) {
    list = list.filter(isOwn);
  }

  if (activeCategory === "Buyer") {
    list = list.filter((post) => post.type === activeCategory);
  } else if (activeCategory !== "All") {
    list = list.filter((post) => categoryGroup(post.category) === activeCategory);
  }

  if (query) {
    /* every word of the query must appear somewhere in the post */
    const words = query.split(/\s+/).filter(Boolean);
    list = list.filter((post) => {
      const haystack = [
        post.author,
        post.product,
        post.location,
        post.details,
        post.category,
        post.targetPrice,
        post.unit,
      ]
        .join(" ")
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }

  document.getElementById("feedStatus").textContent =
    list.length + (list.length === 1 ? " post" : " posts") + " shown";
  if (!list.length) {
    const nothingYet = !posts.length && !query && activeCategory === "All" && !showingMyPosts;
    feed.innerHTML = `
   <div class="empty-state">
    <h3>${nothingYet ? "No posts yet" : showingMyPosts && !query ? "You haven't posted yet" : "No posts found"}</h3>
    <p>${nothingYet ? "New posts will show up here as soon as someone creates one." : showingMyPosts && !query ? "Tap Create Post to share what you want to buy." : "Try searching for another product or location."}</p>
   </div>`;
    return;
  }

  feed.innerHTML =
    list
      .map((post) => {
        const own = isOwn(post);
        const id = escapeHTML(post.id);
        const price = getField(post, ["targetPrice", "price", "startingPrice"], "Not specified");
        const category = getField(post, ["category"], "General");
        const details = getField(
          post,
          ["details", "description", "shortDescription"],
          "No additional details provided.",
        );
        const offerType = getField(post, ["offerType"], "");
        const interested = isInterested(post);
        const count = interestCount(post);

        return `
  <article class="post-card">
   <div class="post-header">
    <div class="author">
     <div class="author-avatar">${escapeHTML(initials(post.author))}</div>
     <div>
      <div class="author-name">${escapeHTML(post.author || "GoNetwork user")}</div>
      <div class="author-time">${escapeHTML(timeAgo(post.created))}</div>
     </div>
    </div>
    <span class="role-tag">BUYER</span>
   </div>

   <div class="post-meta">
    <span class="meta-text">${escapeHTML(category)}</span>
    <span class="meta-dot">•</span>
    <span class="meta-text">${escapeHTML(post.location || "Location not specified")}</span>
   </div>

   <h3 class="product-name">${escapeHTML(post.product || "Product not specified")}</h3>

   <div class="info-grid">
    <div class="info-box">
     <span class="info-label">Target Price</span>
     <span class="info-value">${escapeHTML(price)}</span>
    </div>

    ${
      offerType
        ? `
    <div class="info-box">
     <span class="info-label">Offer Type</span>
     <span class="info-value small">${escapeHTML(offerType)}</span>
    </div>`
        : ""
    }

    <div class="info-box">
     <span class="info-label">Category</span>
     <span class="info-value small">${escapeHTML(category)}</span>
    </div>
   </div>

   <div class="details-box">
    <div class="details-heading">Post Details</div>
    <div class="details-text">${escapeHTML(details)}</div>
   </div>

   <div class="post-footer">
    <span class="interest-count">${count} interested</span>
    <div class="post-actions"${authReady ? "" : ' aria-busy="true"'}>
     ${
       !authReady
         ? '<span class="skel skel-btn"></span><span class="skel skel-btn"></span>'
         : own
           ? `<button class="message-btn delete-btn" data-action="deletePost" data-arg="${id}" aria-label="Delete post: ${escapeHTML(post.product || "")}">Delete</button>`
           : `<button class="message-btn" data-action="startConversation" data-arg="${id}" aria-label="Message ${escapeHTML(post.author || "this buyer")} about ${escapeHTML(post.product || "this post")}">Message</button>
        <button class="interest-btn ${interested ? "selected" : ""} ${busy[post.id] ? "pending" : ""}" data-action="toggleInterest" data-arg="${id}" aria-pressed="${interested}" aria-label="I'm interested in ${escapeHTML(post.product || "this post")}">${interested ? "✓ Interested" : "I'm interested"}</button>`
     }
    </div>
   </div>
  </article>`;
      })
      .join("") +
    (query && posts.length >= 100
      ? '<p class="feed-note">Search covers the latest 100 posts.</p>'
      : "");
}

/* ---------- INTEREST (saved in Firebase, needs login) ---------- */
async function toggleInterest(id) {
  const post = posts.find((item) => item.id === id);
  if (!post) return;
  if (!user) {
    openAuth("Log in to show interest in a post.", () => toggleInterest(id));
    return;
  }
  if (busy[id]) return; // one request per post at a time
  const before = id in optimistic ? optimistic[id] : undefined;
  optimistic[id] = !isInterested(post); // show the change instantly
  busy[id] = true;
  renderFeed();
  renderProfile();
  try {
    const result = await api("/home/interest", { id });
    optimistic[id] = !!result.interested; // the backend's answer is the truth
    const fresh = posts.find((item) => item.id === id);
    if (fresh && serverInterested(fresh) === optimistic[id])
      delete optimistic[id]; // Firebase already caught up
    else
      setTimeout(() => {
        if (!busy[id]) {
          delete optimistic[id];
          renderFeed();
          renderProfile();
        }
      }, 30000); // safety net only
  } catch (e) {
    if (before === undefined) delete optimistic[id];
    else optimistic[id] = before;
    toast(e.message || "Couldn't save that. Please try again.", "error"); // change is undone
  }
  delete busy[id];
  renderFeed();
  renderProfile();
}

async function deletePost(id) {
  const post = posts.find((item) => item.id === id);
  if (!post || !isOwn(post)) return;
  const yes = await confirmDialog({
    title: "Delete this post?",
    body: "Your post will be removed from the feed. This cannot be undone.",
    confirmLabel: "Delete",
  });
  if (!yes) return;
  try {
    await api("/home/delete-post", { id });
    toast("Post deleted");
  } catch (e) {
    toast(e.message, "error");
  }
}

/* ---------- MESSAGES (own page: messages.html) ---------- */

function startConversation(postId, button) {
  if (!user) {
    openAuth("Log in to message this person.", () => startConversation(postId, button));
    return;
  }
  const post = posts.find((item) => item.id === postId);
  if (!post) return;
  if (isOwn(post)) {
    toast("This is your own post.");
    return;
  }
  if (!post.uid) {
    toast("This older post can't receive messages.");
    return;
  }
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="spin"></span>Opening…';
  } // instant feedback while the chat page loads
  window.location.href =
    "messages.html?to=" + encodeURIComponent(post.uid) + "&post=" + encodeURIComponent(post.id);
}

function renderBadge() {
  const unread = Object.values(myChats).filter((c) => c && c.unread).length;
  const badge = document.getElementById("msgBadge");
  badge.textContent = unread > 9 ? "9+" : unread;
  badge.style.display = unread ? "block" : "none";
  document
    .getElementById("navMessages")
    .setAttribute("aria-label", unread ? "Messages, " + unread + " unread" : "Messages");
}

/* ---------- PROFILE ---------- */
function detailRow(label, value) {
  return `<div class="pd-row"><span>${label}</span><span class="${value ? "" : "empty"}">${value ? escapeHTML(value) : "Not added"}</span></div>`;
}

function renderProfile() {
  const loggedIn = !!user;
  document.getElementById("profileChecking").style.display = authReady ? "none" : "block";
  document.getElementById("profileGuest").style.display = authReady && !loggedIn ? "block" : "none";
  document.getElementById("profileUser").style.display = loggedIn ? "block" : "none";

  const name = myName();
  const avatar = document.getElementById("headerAvatar");
  avatar.textContent = !authReady ? "…" : loggedIn ? initials(name) : "?";
  avatar.setAttribute("aria-label", authReady ? "Your profile" : "Checking your login");
  document.getElementById("headerLocation").textContent = !authReady
    ? "Checking…"
    : loggedIn
      ? profileReady
        ? profile.location || "Set location"
        : "Loading…"
      : "Guest";

  if (!loggedIn) return;

  document.getElementById("profileName").textContent = name;
  document.getElementById("profileAvatar").textContent = initials(name);
  document.getElementById("profileMeta").textContent = profileReady
    ? profile.business || "Individual buyer"
    : "Loading…";
  document.getElementById("profileDetails").innerHTML = !profileReady
    ? '<span class="skel skel-line"></span><span class="skel skel-line"></span><span class="skel skel-line"></span>'
    : detailRow("Business name", profile.business) +
      detailRow("Phone number", profile.phone) +
      detailRow("Location", profile.location) +
      detailRow("Email", user.email);

  document.getElementById("myPostCount").textContent = postsLoaded
    ? posts.filter(isOwn).length
    : "–";
  document.getElementById("myInterestCount").textContent = postsLoaded
    ? posts.filter(isInterested).length
    : "–";
  document.getElementById("myMessageCount").textContent = chatsReady
    ? Object.keys(myChats).length
    : "–";
}

function editProfile() {
  if (!user) {
    openAuth("Log in to set up your profile.", () => editProfile());
    return;
  }
  document.getElementById("editName").value = profile.name || user.displayName || "";
  document.getElementById("editPhone").value = profile.phone || "";
  document.getElementById("editBusiness").value = profile.business || "";
  document.getElementById("editLocation").value = profile.location || "";
  document.getElementById("profileModal").classList.add("show");
}

function closeModal(id) {
  document.getElementById(id).classList.remove("show");
}

document.getElementById("profileForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!user) return;
  const button = event.target.querySelector("button[type=submit]");
  const values = {
    name: document.getElementById("editName").value.trim(),
    phone: document.getElementById("editPhone").value.trim(),
    business: document.getElementById("editBusiness").value.trim(),
    location: document.getElementById("editLocation").value.trim(),
    email: user.email || "",
  };
  if (!values.name) return;
  if (values.phone.replace(/\D/g, "").length < 7 || values.phone.replace(/\D/g, "").length > 15) {
    toast("Enter a valid phone number");
    return;
  }
  button.disabled = true;
  try {
    await api("/home/profile", values);
    try {
      await updateProfile(user, { displayName: values.name });
    } catch (e) {
      report("profile: display name was not saved", e); // profile is saved; the token name was not refreshed
    }
    closeModal("profileModal");
    toast("Profile saved");
  } catch (e) {
    toast(e.message, "error");
  }
  button.disabled = false;
});

function showMyPosts() {
  if (!user) {
    openAuth("Log in to see your posts.", () => showMyPosts());
    return;
  }
  showingMyPosts = true;
  activeCategory = "All";
  document.querySelectorAll(".category-btn").forEach((btn) => btn.classList.remove("active"));
  document.querySelector(".category-btn").classList.add("active");
  document.getElementById("searchInput").value = "";
  document.getElementById("homePage").classList.add("active");
  document.getElementById("profilePage").classList.remove("active");
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.remove("active"));
  document.getElementById("navHome").classList.add("active");
  renderFeed();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function logout() {
  try {
    await signOut(auth);
    showPage("home");
    toast("Logged out");
  } catch {
    toast("Couldn't log out. Please try again.", "error");
  }
}

/* ---------- LOGIN / SIGN UP ---------- */
const authForm = document.getElementById("authForm");
const authErr = document.getElementById("authErr");
const authGo = document.getElementById("authGo");
let authMode = "login";

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  authForm.classList.toggle("is-signup", signup);
  document.getElementById("authName").required = signup;
  document.getElementById("authPass").autocomplete = signup ? "new-password" : "current-password";
  document.getElementById("authTitle").textContent = signup ? "Create account" : "Log in";
  authGo.textContent = signup ? "Create account" : "Log in";
  authErr.textContent = "";
  document.getElementById("authSwitch").innerHTML = signup
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
document.getElementById("authSwitch").addEventListener("click", (event) => {
  const mode = event.target.dataset && event.target.dataset.m;
  if (mode) setAuthMode(mode);
});

function openAuth(note, resume) {
  pendingAction = typeof resume === "function" ? resume : null;
  setAuthMode("login");
  document.getElementById("authNote").textContent = note || "";
  document.getElementById("authModal").classList.add("show");
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authErr.textContent = "";
  const signup = authMode === "signup";
  const label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPass").value;
    const name = signup ? document.getElementById("authName").value.trim() : "";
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

/* ---------- PAGES ---------- */
function showPage(page, fromHistory) {
  if (fromHistory !== true && (history.state && history.state.page) !== page) {
    history.pushState(
      { page },
      "",
      page === "profile" ? "#profile" : location.pathname + location.search,
    );
  }
  ["home", "profile"].forEach((name) => {
    document.getElementById(name + "Page").classList.toggle("active", name === page);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.remove("active"));
  const nav = { home: "navHome", profile: "navProfile" }[page];
  if (nav) document.getElementById(nav).classList.add("active");

  if (page === "home") {
    showingMyPosts = false;
    renderFeed();
  }
  if (page === "profile") renderProfile();
  window.scrollTo({ top: 0, behavior: "smooth" });
  const heading = document.querySelector("#" + page + "Page h1"); // move keyboard/screen-reader focus to the new view
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  document.title = page === "profile" ? "Profile - GoNetwork" : "GoNetwork";
}

document.querySelectorAll(".modal-overlay").forEach((overlay) => {
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.classList.remove("show");
  });
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape")
    document.querySelectorAll(".modal-overlay.show").forEach((o) => o.classList.remove("show"));
});

bindActions({
  showPage,
  setCategory,
  openAuth,
  editProfile,
  closeModal,
  showMyPosts,
  logout,
  startConversation,
  toggleInterest,
  deletePost,
});
let searchTimer;
document.getElementById("searchInput").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderFeed, 150);
});
setInterval(() => {
  if (!document.hidden && postsLoaded) renderFeed();
}, 60000); // keeps "5 min ago" fresh

addEventListener("pageshow", (event) => {
  if (event.persisted) renderFeed();
});
setAuthMode("login");
history.replaceState({ page: location.hash === "#profile" ? "profile" : "home" }, "");
if (location.hash === "#profile") showPage("profile", true);
addEventListener("popstate", (event) =>
  showPage((event.state && event.state.page) || "home", true),
);
renderFeed();
renderProfile();
