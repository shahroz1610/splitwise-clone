"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { currentSubscription, inTime } from "@/lib/browser-push";
import { dropAllDrafts } from "@/lib/payment-draft";
import { request } from "@/lib/request";
import { ErrorText } from "./ui";

/**
 * Sign out here, or with `everywhere` on all of the account's devices, then load the group list from scratch (or the same page, with `stay`) so nothing from this account
 * stays in memory. Render `signOutError` anywhere: it shows above the page if signing out didn't work.
 */
export function useSignOut({ stay = false } = {}) {
  const [failed, setFailed] = useState(false);

  async function leave(everywhere: boolean) {
    setFailed(false);
    // The next person on this device mustn't get this account's notifications.
    const subscription = await inTime(currentSubscription());
    let warning: string | undefined;
    try {
      ({ warning } = await request<{ warning?: string }>("POST", "/auth/signout", { endpoint: subscription?.endpoint, everywhere }));
    } catch {
      setFailed(true);
      return;
    }
    dropAllDrafts();
    if (subscription) await inTime(subscription.unsubscribe());
    const path = stay ? window.location.pathname : "/";
    // The sign-in screen shows it, as after a sign-in that failed.
    if (warning) window.location.assign(`${path}?auth_error=${encodeURIComponent(warning)}`);
    else if (path === window.location.pathname) window.location.reload();
    // A full page load on purpose: client-side navigation would keep this account's pages in memory.
    else window.location.assign(path);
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

  return { signOut: () => leave(false), signOutEverywhere: () => leave(true), signOutError };
}
