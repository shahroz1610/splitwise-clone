"use client";

import { useState } from "react";
import { currentSubscription, inTime } from "@/lib/browser-push";
import { isInstalled } from "@/lib/device";
import { countWaiting, dropEverything, forgetSession } from "@/lib/kept";
import { dropAllDrafts } from "@/lib/payment-draft";
import { NoAnswer, request, timeLimit } from "@/lib/request";
import { FailedAlert } from "./ui";

// Without a connection. The other two reasons for the first one come from the server.
const NOT_ENDED =
  "You're signed out here, but without a connection the session couldn't be ended for good. If someone else could have used this device, sign in again and choose “Sign out on all devices”.";
const NOT_ELSEWHERE = "You're signed out here, but without a connection your other devices couldn't be signed out. Sign in and try it again.";
const NOT_CLEARED = "You're signed out, but what was kept on this device for offline use couldn't be deleted. Clear this site's data in the settings of your browser or phone.";

/**
 * Sign out here, or with `everywhere` on all of the account's devices, then load the group list from scratch (or the same page, with `stay`) so nothing from this account
 * stays in memory. It works without a connection too: then the browser forgets the sign-in, and everything that was kept here goes either way. Render
 * `signOutError` anywhere: it shows above the page if signing out didn't work.
 */
export function useSignOut({ stay = false } = {}) {
  const [failed, setFailed] = useState(false);

  async function leave(everywhere: boolean) {
    setFailed(false);
    const waiting = await countWaiting();
    const lost =
      waiting === 1
        ? "An expense on this device hasn't been sent yet. If you sign out, it's lost."
        : `${waiting} expenses on this device haven't been sent yet. If you sign out, they're lost.`;
    if (waiting && !window.confirm(`${lost} Sign out anyway?`)) return;
    // The next person on this device mustn't get this account's notifications.
    const subscription = await inTime(currentSubscription());
    let warning: string | undefined;
    try {
      ({ warning } = await request<{ warning?: string }>("POST", "/auth/signout", { endpoint: subscription?.endpoint, everywhere }, timeLimit(10_000)));
    } catch (err) {
      if (!(err instanceof NoAnswer) || !forgetSession()) {
        setFailed(true);
        return;
      }
      warning = everywhere ? NOT_ELSEWHERE : NOT_ENDED;
    }
    dropAllDrafts();
    if (!(await dropEverything()) && isInstalled()) warning ??= NOT_CLEARED;
    if (subscription) await inTime(subscription.unsubscribe());
    const path = stay ? window.location.pathname : "/";
    // The sign-in screen shows it, as after a sign-in that failed.
    if (warning) window.location.assign(`${path}?auth_error=${encodeURIComponent(warning)}`);
    else if (path === window.location.pathname) window.location.reload();
    // A full page load on purpose: client-side navigation would keep this account's pages in memory.
    else window.location.assign(path);
  }

  const signOutError = (
    <FailedAlert message={failed ? "Couldn't sign out, so you're still signed in. Check your connection and try again." : null} onClose={() => setFailed(false)} />
  );

  return { signOut: () => leave(false), signOutEverywhere: () => leave(true), signOutError };
}
