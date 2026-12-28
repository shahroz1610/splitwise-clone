// The only page that's kept, with the files it needs. It works at the address of any page and has nothing about anyone in it: it's the same for everybody, and
// what it shows comes from src/lib/kept.ts. Nothing else is ever kept here: no answers of the API, and no other pages, whose addresses can be secrets.
const OFFLINE_URL = "/offline";
const CACHE = "splitwisely-v5";
const ICONS = ["/icons/icon-192.png", "/icons/icon-512.png"];
/** How long a page may take before the one that's kept is shown in its place, which then loads the rest. */
const SLOW_MS = 5000;

self.addEventListener("install", (event) => {
  event.waitUntil(keepOfflinePage().then(() => self.skipWaiting()));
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

  if (request.mode === "navigate") event.respondWith(loadPage(event, url.pathname));
  else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) event.respondWith(cacheFirst(request));
});

/** From the network, and only without an answer, or a very late one, the page that's kept. */
async function loadPage(event, path) {
  const loading = fetch(event.request);
  // There may be a new version of the app, and this shows that there's a connection.
  event.waitUntil(loading.then((response) => response.ok && keepOfflinePage()).catch(() => {}));
  // The other pages are only a message in the one that's kept, so they get all the time they need.
  const canWait = path === "/" || /^\/groups\/[0-9a-f-]{36}\/?$/.test(path);
  try {
    return await (canWait ? Promise.race([loading, offlinePageAfter(SLOW_MS, loading)]) : loading);
  } catch {
    return (await offlinePage()) ?? new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

const offlinePage = async () => (await caches.open(CACHE)).match(OFFLINE_URL);

async function offlinePageAfter(ms, otherwise) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return (await offlinePage()) ?? otherwise;
}

let keeping = null;

/** Keep the current version of the page, unless that's done already. The files come first, so that there's never a page without them. */
function keepOfflinePage() {
  keeping ??= update().finally(() => {
    keeping = null;
  });
  return keeping;
}

async function update() {
  const response = await fetch(OFFLINE_URL, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${OFFLINE_URL} answered ${response.status}`);
  const html = await response.clone().text();
  const cache = await caches.open(CACHE);
  if ((await (await cache.match(OFFLINE_URL))?.text()) === html) return;

  const files = [...ICONS, ...new Set(html.match(/\/_next\/static\/[^"'\\\s<>)]+/g))];
  const missing = await Promise.all(files.map(async (file) => ((await cache.match(file)) ? [] : [file])));
  await cache.addAll(missing.flat());
  await cache.put(OFFLINE_URL, response);
  const needed = new Set([OFFLINE_URL, ...files].map((file) => new URL(file, self.location.origin).href));
  for (const request of await cache.keys()) if (!needed.has(request.url)) await cache.delete(request);
}

async function cacheFirst(request) {
  return (await (await caches.open(CACHE)).match(request)) ?? fetch(request);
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
