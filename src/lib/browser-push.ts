import { request } from "./request";

/** What the server knows about notifications in this browser. */
export interface PushStatus {
  /** Needed to turn them on. Null if the app can't send any. */
  key: string | null;
  on: boolean;
  hide_details: boolean;
}

/** This browser's subscription to notifications, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * Whether notifications are on here. A subscription that isn't this account's is from someone who was signed in before and didn't sign
 * out, for example because their session ended. It's given up, so that this person doesn't see theirs. Not while the server has no keys:
 * then it can't say whose it is, and doesn't send anything either.
 */
export async function loadPushStatus(): Promise<PushStatus> {
  const subscription = await currentSubscription();
  const status = await request<PushStatus>("POST", "/api/push", { endpoint: subscription?.endpoint });
  if (subscription && status.key && !status.on) await giveUp(subscription);
  return status;
}

const save = (subscription: PushSubscription, hide_details: boolean) => request("PUT", "/api/push", { subscription: subscription.toJSON(), hide_details });

/** Turn them on. Has to be called from a tap: only then may a browser ask for permission. */
export async function turnOn(key: string) {
  if ((await Notification.requestPermission()) !== "granted") {
    throw new Error("Notifications are blocked for this site. Allow them in your browser's or phone's settings, then try again.");
  }
  const registration = await navigator.serviceWorker.ready;
  // One that was made for another key can't be used, and has to go before there can be a new one.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  try {
    await save(subscription, false);
  } catch (err) {
    await subscription.unsubscribe().catch(() => {});
    throw err;
  }
}

export async function setHideDetails(hide: boolean) {
  const subscription = await currentSubscription();
  if (!subscription) throw new Error("Notifications are off on this device. Turn them on first.");
  await save(subscription, hide);
}

async function giveUp(subscription: PushSubscription) {
  await request("DELETE", "/api/push", { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

export async function turnOff() {
  const subscription = await currentSubscription();
  if (subscription) await giveUp(subscription);
}

/** For signing out, which mustn't have to wait long, or fail, because of this. */
export function inTime<T>(work: Promise<T>): Promise<T | null> {
  return Promise.race([work.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000))]);
}
