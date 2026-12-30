"use client";

import { type RefObject, useEffect } from "react";
import { listen } from "@/lib/live";
import { type Load, liveReload } from "@/lib/live-reload";

/**
 * How long after joining to load the group once more. If nobody was connected for a while, Realtime says that one has joined a moment before it starts to pass on
 * what changes, and doesn't say when it does.
 */
const SETTLED_MS = 5000;

/** Load a group again whenever someone changes it, for as long as it's open and there's an `account` to listen as. */
export function useLive({
  groupId,
  account,
  reload,
  latest,
  saving,
}: {
  groupId: string;
  account: string | undefined;
  reload: () => Promise<unknown>;
  latest: RefObject<Load>;
  /** How many changes are being saved from here. */
  saving: RefObject<number>;
}) {
  useEffect(() => {
    if (account === undefined) return;
    const { changed, stop } = liveReload({ reload, latest: () => latest.current, isSaving: () => saving.current > 0 });
    let settled: ReturnType<typeof setTimeout> | undefined;
    const leave = listen({
      groupId,
      account,
      onJoin: () => {
        // What was missed until now. If the group was only just loaded, because the page was opened or someone came back to it, that isn't much, and can wait for the one below.
        if (performance.now() - latest.current.startedAt > SETTLED_MS) changed();
        clearTimeout(settled);
        settled = setTimeout(changed, SETTLED_MS);
      },
      onChange: () => {
        // So it does pass them on by now, and what's loaded for this one has any before it.
        clearTimeout(settled);
        changed();
      },
      onOtherAccount: () => void reload(),
    });
    return () => {
      leave();
      clearTimeout(settled);
      stop();
    };
  }, [groupId, account, reload, latest, saving]);
}
