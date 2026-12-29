"use client";

import { useSyncExternalStore } from "react";
import App from "./App";
import { CenteredCard } from "./AuthScreen";
import { Groups } from "./Groups";
import { Button, buttonClass, Loading } from "./ui";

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
    <CenteredCard>
      <h2 className="text-section">You&apos;re offline</h2>
      <p className="mt-1 text-muted">This page needs a connection. Try again when you&apos;re back online.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {/* Full page loads on purpose: only a real request tells if we're back online. */}
        <Button variant="primary" onClick={() => window.location.reload()}>
          Try again
        </Button>
        <a href="/" className={buttonClass()}>
          Your groups
        </a>
      </div>
    </CenteredCard>
  );
}
