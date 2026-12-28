"use client";

import { useSyncExternalStore } from "react";
import App from "./App";
import { Groups } from "./Groups";
import { Loading } from "./ui";

const never = () => () => {};

/**
 * What public/sw.js answers with when a page can't be loaded, at the address of that page. It's the only page that's kept, so it's all of those that work
 * without a connection in one. They load what they show by themselves, so it's no different from the real one, also if there's a connection after all.
 */
export function OfflinePage() {
  // The server doesn't know where this will be shown.
  const path = useSyncExternalStore(
    never,
    () => window.location.pathname,
    () => null,
  );
  if (path === null) return <Loading />;
  if (path === "/") return <Groups />;
  const groupId = /^\/groups\/([0-9a-f-]{36})\/?$/.exec(path)?.[1];
  if (groupId) return <App key={groupId} groupId={groupId} />;
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent text-lg font-semibold text-accent-fg">S</div>
      <h1 className="text-xl font-semibold tracking-tight">You&apos;re offline</h1>
      <p className="mt-2 max-w-xs text-sm text-muted">This page needs a connection. Try again when you&apos;re back online.</p>
      {/* A full page load on purpose: only a real request tells if we're back online. */}
      <a href="/" className="mt-6 inline-flex h-11 items-center rounded-lg bg-accent px-4 text-base font-medium text-accent-fg">
        Your groups
      </a>
    </main>
  );
}
