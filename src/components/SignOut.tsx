"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { currentSubscription, inTime } from "@/lib/browser-push";
import { request } from "@/lib/request";
import { ErrorText } from "./ui";

/**
 * Sign out, then load the group list from scratch (or the same page, with `stay`) so nothing from this account
 * stays in memory. Render `signOutError` anywhere: it shows above the page if signing out didn't work.
 */
export function useSignOut({ stay = false } = {}) {
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setFailed(false);
    // The next person on this device mustn't get this account's notifications.
    const subscription = await inTime(currentSubscription());
    try {
      await request("POST", "/auth/signout", { endpoint: subscription?.endpoint });
    } catch {
      setFailed(true);
      return;
    }
    if (subscription) await inTime(subscription.unsubscribe());
    if (stay || window.location.pathname === "/") window.location.reload();
    // A full page load on purpose: client-side navigation would keep this account's pages in memory.
    else window.location.assign("/");
  }

  const signOutError =
    failed &&
    createPortal(
      <div role="alert" className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-sm rounded-lg shadow-lg">
        <button type="button" onClick={() => setFailed(false)} className="block w-full text-left">
          <ErrorText>Couldn&apos;t sign out, so you&apos;re still signed in. Check your connection and try again.</ErrorText>
        </button>
      </div>,
      document.body,
    );

  return { signOut, signOutError };
}
