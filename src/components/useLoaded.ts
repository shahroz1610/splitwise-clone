"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isInstalled } from "@/lib/device";
import { dropCopies, dropGroupCopy, hasSession, keepCopy, keepingSince, readCopy } from "@/lib/kept";
import type { Load } from "@/lib/live-reload";
import { ApiError, NoAnswer, request, useLatest } from "@/lib/request";

/** How long to wait for an answer before showing the copy in the meantime. */
const SLOW_MS = 3000;
/** How long to wait for the storage of the device before loading. */
const STORAGE_MS = 500;
/** How often to ask again without a connection, while someone is looking. Browsers don't always notice when it's back. */
const RETRY_MS = 30_000;

/** Set when what's shown isn't the latest: when it was loaded, and why there's nothing newer. */
export interface AsOf {
  at: number;
  /** No answer, none yet, or what the server said went wrong. */
  why: "offline" | "slow" | { error: string };
}

interface Loaded<T> {
  data: T | null;
  asOf: AsOf | null;
  /** Why there's nothing to show. */
  error: string | null;
  /** 401 if nobody is signed in, 404 if it's gone or not theirs. */
  ended: 401 | 404 | null;
}

/**
 * Load what a page shows, now and whenever someone comes back to it. Without an answer it's what was there before, or in the installed app the copy of it.
 * `onNext` is called with everything new, and with null when it turns out that there's nothing to show any more.
 */
export function useLoaded<T extends { viewer: { account: string } }>(path: string, onNext?: (data: T | null) => void) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ data: null, asOf: null, error: null, ended: null });
  const start = useLatest();
  const shown = useRef<{ data: T; at: number } | null>(null);
  /** The last time that it was loaded, or still is. Everything that was saved before it began is in what comes. */
  const latest = useRef<Load>({ startedAt: 0, isUnderWay: false });

  /** Returns what it loaded, or null if that failed or something newer is on its way. */
  const reload = useCallback(async (): Promise<T | null> => {
    const isLatest = start();
    const load = { startedAt: performance.now(), isUnderWay: true };
    latest.current = load;
    const show = (data: T, at: number, why?: AsOf["why"]) => {
      shown.current = { data, at };
      setLoaded({ data, asOf: why ? { at, why } : null, error: null, ended: null });
    };
    const end = (ended: 401 | 404) => {
      shown.current = null;
      onNext?.(null);
      setLoaded({ data: null, asOf: null, error: null, ended });
    };
    const showCopy = async (why: AsOf["why"], still: () => boolean) => {
      const copy = await readCopy<T>(path);
      if (!copy || !still()) return false;
      onNext?.(copy.data);
      show(copy.data, copy.at, why);
      return true;
    };
    let done = false;
    const slow = setTimeout(() => !shown.current && showCopy("slow", () => !done && isLatest()), SLOW_MS);
    try {
      // Storage that doesn't answer mustn't hold this up. Then it's only not kept this time.
      const since = isInstalled() ? await Promise.race([keepingSince(), new Promise<null>((resolve) => setTimeout(resolve, STORAGE_MS, null))]) : null;
      const next = await request<T>("GET", path);
      if (!isLatest()) return null;
      done = true;
      void keepCopy(since, path, next);
      onNext?.(next);
      show(next, Date.now());
      return next;
    } catch (err) {
      if (!isLatest()) return null;
      done = true;
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        if (err.status === 401) void dropCopies();
        else void dropGroupCopy(path.split("/")[3]);
        end(err.status);
        return null;
      }
      const offline = err instanceof NoAnswer;
      // Signed out in another tab, or the browser forgot the sign-in.
      if (offline && !hasSession()) {
        void dropCopies();
        end(401);
        return null;
      }
      const error = err instanceof Error ? err.message : "Something went wrong.";
      if (shown.current) show(shown.current.data, shown.current.at, offline ? "offline" : { error });
      // Only without an answer: something wrong on the server isn't to be hidden behind a copy.
      else if (!offline || !(await showCopy("offline", isLatest))) {
        if (isLatest()) setLoaded({ data: null, asOf: null, error, ended: null });
      }
      return null;
    } finally {
      load.isUnderWay = false;
      clearTimeout(slow);
    }
  }, [path, start, onNext]);

  useEffect(() => {
    // reload() only sets state after the fetch resolves, so this doesn't cascade renders.
    reload();
    // Pick up changes made by other people when the tab regains focus.
    const again = () => void reload();
    const events = ["focus", "online", "offline"];
    for (const event of events) window.addEventListener(event, again);
    return () => {
      for (const event of events) window.removeEventListener(event, again);
    };
  }, [reload]);

  const isOld = loaded.asOf !== null && loaded.asOf.why !== "slow";
  useEffect(() => {
    if (!isOld) return;
    const timer = setInterval(() => !document.hidden && reload(), RETRY_MS);
    return () => clearInterval(timer);
  }, [isOld, reload]);

  return { ...loaded, reload, latest };
}
