import { auth, api, watchAuth, report } from "./core.js";

const byId = (id) => document.getElementById(id);
const areaInput = byId("areaInput");
const locationStatus = byId("locationStatus");
const locationError = byId("locationError");
const searchError = byId("searchError");
const results = byId("nearbyResults");
const toastNode = byId("nearbyToast");
let savedLocation = false;
let toastTimer;

function toast(message) {
  toastNode.textContent = message;
  toastNode.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastNode.classList.remove("show"), 2600);
}

function safe(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function refreshLocation() {
  try {
    const status = await api("/nearby/location", { action: "status" });
    savedLocation = !!status.saved;
    if (status.saved) {
      areaInput.value = status.area || "";
      locationStatus.textContent = "Saved: " + (status.area || "Your approximate area");
      byId("removeLocation").hidden = false;
    } else {
      locationStatus.textContent = "No location saved yet. Sharing is optional.";
      byId("removeLocation").hidden = true;
    }
  } catch (error) {
    locationStatus.textContent = "Could not check your saved location.";
    locationError.textContent = error.message || "Please try again.";
  }
}

byId("enableLocation").addEventListener("click", () => {
  locationError.textContent = "";
  const area = areaInput.value.trim();
  if (area.length < 2) {
    locationError.textContent = "Enter your town or area name first.";
    areaInput.focus();
    return;
  }
  if (!navigator.geolocation) {
    locationError.textContent = "Location is not supported by this browser. Try another browser or device.";
    return;
  }
  const button = byId("enableLocation");
  button.disabled = true;
  button.textContent = "Getting location…";
  navigator.geolocation.getCurrentPosition(async (position) => {
    try {
      await api("/nearby/location", {
        action: "save",
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        area,
      });
      localStorage.removeItem("gn:nearby-nudge-dismissed:" + auth.currentUser.uid);
      await refreshLocation();
      toast("Your approximate location is saved.");
    } catch (error) {
      locationError.textContent = error.message || "Could not save your location.";
    } finally {
      button.disabled = false;
      button.textContent = "Use my current location";
    }
  }, (error) => {
    locationError.textContent = error.code === 1
      ? "Location permission was not granted. You can allow it in browser settings and try again."
      : "Could not get your location. Check device location settings and try again.";
    button.disabled = false;
    button.textContent = "Use my current location";
  }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
});

byId("removeLocation").addEventListener("click", async () => {
  const button = byId("removeLocation");
  button.disabled = true;
  try {
    await api("/nearby/location", { action: "remove" });
    savedLocation = false;
    await refreshLocation();
    results.innerHTML = '<div class="nearby-empty">Your saved location was removed. Save a location again to search nearby.</div>';
    byId("resultCount").textContent = "";
    toast("Saved location removed.");
  } catch (error) {
    locationError.textContent = error.message || "Could not remove your location.";
  } finally {
    button.disabled = false;
  }
});

function renderResults(items) {
  if (!items.length) {
    results.innerHTML = '<div class="nearby-empty">No matching posts found within this distance. Try a wider radius or a different product name.</div>';
    return;
  }
  results.innerHTML = items.map((post) => {
    const type = post.type === "Dealer" ? "Dealer" : "Buyer";
    const verified = post.verified ? " · Verified" : "";
    return `<article class="nearby-post">
      <div class="nearby-post-top"><div><h3>${safe(post.product || "Product post")}</h3><div class="nearby-meta">${safe(post.author)} · ${safe(type)}${verified}</div></div><span class="nearby-distance">${Number(post.distanceKm).toFixed(1)} km away</span></div>
      <div class="nearby-meta">${safe(post.category)} · ${safe(post.nearbyArea || post.location || "Nearby area")}</div>
      <p>${safe(post.details || "No additional details provided.")}</p>
      ${post.targetPrice ? `<div class="nearby-price">${safe(post.targetPrice)}</div>` : ""}
    </article>`;
  }).join("");
}

byId("nearbyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  searchError.textContent = "";
  if (!savedLocation) {
    searchError.textContent = "Save your location above before searching nearby.";
    byId("location-settings").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const product = byId("productInput").value.trim();
  if (product.length < 2) return;
  const button = byId("searchNearby");
  button.disabled = true;
  button.textContent = "Searching…";
  results.innerHTML = '<div class="nearby-empty">Checking nearby users and matching their posts…</div>';
  try {
    const response = await api("/nearby/search", {
      product,
      category: byId("categoryInput").value,
      radius: Number(byId("radiusInput").value),
    });
    renderResults(response.results || []);
    byId("resultCount").textContent = (response.count || 0) + " matches";
  } catch (error) {
    results.innerHTML = '<div class="nearby-empty">Search could not be completed.</div>';
    searchError.textContent = error.message || "Please try again.";
  } finally {
    button.disabled = false;
    button.textContent = "Search nearby";
  }
});

watchAuth(async (current) => {
  if (!current) {
    locationStatus.textContent = "Log in to save a location and discover nearby posts.";
    byId("enableLocation").disabled = true;
    byId("nearbyForm").querySelector("button").disabled = true;
    return;
  }
  await refreshLocation();
});
if (location.hash === "#location-settings") {
  setTimeout(() => byId("location-settings").scrollIntoView({ behavior: "smooth" }), 250);
}
