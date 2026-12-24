const CACHE = "splitwisely-v3";
const OFFLINE_URL = "/offline";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(request));
  }
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    // Invite links and links for picking are secrets, so their addresses are never written to disk.
    if (response.ok && !/^\/(join\/|pick\/?$)/.test(new URL(request.url).pathname)) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    const offline = await cache.match(OFFLINE_URL);
    if (offline) return offline;
    return new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    cache.put(request, response.clone());
  }
  return response;
}

// What src/lib/server/push.ts sends. A browser takes the permission away if a message isn't shown, so there's always something.
self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data?.json() ?? {};
  } catch {}
  event.waitUntil(
    self.registration.showNotification(message.title || "Splitwisely", {
      body: message.body || "Something changed in one of your groups.",
      tag: message.tag,
      icon: "/icons/icon-192.png",
      data: { url: message.url },
    }),
  );
});

/** Only ever a page of a group in this app, whatever a message says. */
function pageOf(url) {
  return typeof url === "string" && /^\/groups\/[0-9a-f-]{36}(\?expense=[0-9a-f-]{36})?(#[a-z]+)?$/.test(url) ? url : "/";
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openPage(pageOf(event.notification.data?.url)));
});

/** In a window that's already open if there is one, and otherwise in a new one. */
async function openPage(url) {
  const [open] = await self.clients.matchAll({ type: "window" });
  if (open) {
    // Focus first: that's only allowed right after the tap, and a tap may allow only one of focusing and opening a window.
    const focused = await open.focus().then(
      () => true,
      () => false,
    );
    const answer = await handOver(open, { open: url, focused });
    if (answer === true) return;
    if (answer === undefined && (await open.navigate(url).catch(() => null))) return;
  }
  await self.clients.openWindow(url);
}

/**
 * Have the page open it, because only that knows whether something there isn't saved yet. False if it's hidden, so that nobody would see it,
 * and undefined if it doesn't answer.
 */
function handOver(client, message) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => resolve(data);
    setTimeout(resolve, 3000);
    client.postMessage(message, [port2]);
  });
}

// The browser or its push service replaced this device's address. If nobody is signed in, nothing is saved, and the old address stops working.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(renew(event));
});

async function renew({ oldSubscription, newSubscription }) {
  const options = oldSubscription?.options ?? newSubscription?.options;
  const subscription =
    newSubscription ?? (options && (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey })));
  if (!subscription) return;
  await fetch("/api/push", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON(), replaces: oldSubscription?.endpoint }),
  });
}
