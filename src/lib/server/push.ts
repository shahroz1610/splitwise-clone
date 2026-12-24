import "server-only";
import { generateRequestDetails } from "web-push";
import type { AuthUser } from "./auth";
import { check } from "./check";
import { HttpError } from "./errors";
import { arePushKeys, isPushEndpoint } from "./push-address";
import { db } from "./supabase";

/** How long to wait for a push service. */
const TIMEOUT = 5000;
/** How long one keeps a message for a device that's off, in seconds. Old news isn't worth a notification. */
const KEEP = 24 * 60 * 60;
/** How many messages go out at the same time. */
const AT_ONCE = 20;

interface Vapid {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/** The keys that show push services who's sending, or null if there are none. Then the app doesn't mention notifications at all. */
export function pushKeys(): Vapid | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = process.env;
  if (!publicKey || !privateKey || !subject) return null;
  if (Buffer.from(publicKey, "base64url").length !== 65 || Buffer.from(privateKey, "base64url").length !== 32 || !/^(mailto:|https:\/\/)./.test(subject)) {
    console.error("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY or VAPID_SUBJECT isn't valid, so there are no notifications.");
    return null;
  }
  return { subject, publicKey, privateKey };
}

function requireKeys(): Vapid {
  const keys = pushKeys();
  if (!keys) throw new HttpError(404, "Notifications aren't set up for this app.");
  return keys;
}

/** For this browser: the key it needs to turn notifications on, and whether they are on for this account. */
export async function pushStatus(endpoint: unknown, user: AuthUser): Promise<{ key: string | null; on: boolean; hide_details: boolean }> {
  const keys = pushKeys();
  if (!keys) return { key: null, on: false, hide_details: false };
  const row =
    typeof endpoint === "string"
      ? (check(await db().from("push_subscriptions").select("hide_details").eq("user_id", user.id).eq("endpoint", endpoint).maybeSingle()) as { hide_details: boolean } | null)
      : null;
  return { key: keys.publicKey, on: row !== null, hide_details: row?.hide_details ?? false };
}

export async function subscribe(body: Record<string, unknown>, user: AuthUser) {
  requireKeys();
  const { endpoint, keys } = (body.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (!isPushEndpoint(endpoint)) throw new HttpError(400, "Notifications from this browser aren't supported.");
  if (!arePushKeys(keys?.p256dh, keys?.auth)) throw new HttpError(400, "The browser's keys for notifications aren't valid.");
  let hide = body.hide_details;
  if (typeof hide !== "boolean") {
    // The browser got a new address by itself. It keeps what was chosen for the old one, if that was this account's.
    const old = await pushStatus(body.replaces, user);
    if (!old.on) throw new HttpError(409, "Notifications aren't on for this account in this browser.");
    hide = old.hide_details;
  }
  check(
    await db().rpc("save_push_subscription", {
      p_user_id: user.id,
      p_endpoint: endpoint,
      p_p256dh: keys!.p256dh,
      p_auth: keys!.auth,
      p_hide_details: hide,
      p_replaces: typeof body.replaces === "string" ? body.replaces : null,
    }),
  );
}

/** Turn notifications off for a browser. Only the browser itself knows its address, so it doesn't matter who's signed in there. */
export async function unsubscribe(endpoint: unknown) {
  if (typeof endpoint === "string") check(await db().from("push_subscriptions").delete().eq("endpoint", endpoint));
}

export interface PushTarget {
  member_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  hide_details: boolean;
}

/** What public/sw.js gets. */
export interface PushMessage {
  title: string;
  body: string;
  /** Path in this app that a tap opens. */
  url: string;
  /** A newer message with the same one takes the place of the older one. */
  tag: string;
}

/** Send one message. Returns whether the push service took it. Never throws. */
async function send(target: PushTarget, message: PushMessage, vapidDetails: Vapid): Promise<boolean> {
  try {
    // The rule may have changed since it was saved.
    if (!isPushEndpoint(target.endpoint)) return false;
    const shown = target.hide_details ? { ...message, title: "Splitwisely", body: "Something changed in one of your groups." } : message;
    const { headers, body, method } = generateRequestDetails({ endpoint: target.endpoint, keys: target }, JSON.stringify(shown), { vapidDetails, TTL: KEEP, urgency: "normal" });
    // fetch works it out itself.
    delete headers["Content-Length"];
    // Never to where it might redirect to: only the address itself was checked.
    const res = await fetch(target.endpoint, {
      method,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])),
      body: new Uint8Array(body),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT),
    });
    await res.body?.cancel();
    // The browser gave it up. Not if it has new keys by now: then it's on again.
    if (res.status === 404 || res.status === 410) check(await db().from("push_subscriptions").delete().match({ endpoint: target.endpoint, p256dh: target.p256dh }));
    else if (!res.ok) console.error(`push service ${new URL(target.endpoint).hostname} answered ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error(`push service ${URL.canParse(target.endpoint) ? new URL(target.endpoint).hostname : "?"} failed`, err instanceof Error ? err.name : "");
    return false;
  }
}

/** The devices of these people in a group, see push_targets in the database. */
export async function pushTargets(groupId: string, memberIds: string[]): Promise<PushTarget[]> {
  return check(await db().rpc("push_targets", { p_group_id: groupId, p_members: memberIds })) as PushTarget[];
}

/** Send everyone their message. Returns how many devices it went to. */
export async function sendAll(targets: PushTarget[], message: (memberId: string) => PushMessage): Promise<number> {
  const keys = requireKeys();
  let sent = 0;
  for (let i = 0; i < targets.length; i += AT_ONCE) {
    const done = await Promise.all(targets.slice(i, i + AT_ONCE).map((t) => send(t, message(t.member_id), keys)));
    sent += done.filter(Boolean).length;
  }
  return sent;
}
