"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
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
    try {
      await request("POST", "/auth/signout");
    } catch {
      setFailed(true);
      return;
    }
    if (stay || window.location.pathname === "/") window.location.reload();
    // A full page load on purpose: client-side navigation would keep this account's pages in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    else window.location.assign("/");
  }

  const signOutError =
    failed &&
    createPortal(
      <button
        type="button"
        role="alert"
        onClick={() => setFailed(false)}
        className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-sm rounded-lg text-left shadow-lg"
      >
        <ErrorText>Couldn&apos;t sign out, so you&apos;re still signed in. Check your connection and try again.</ErrorText>
      </button>,
      document.body,
    );

  return { signOut, signOutError };
}
