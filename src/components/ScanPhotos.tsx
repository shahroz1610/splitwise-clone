"use client";

import { ScanText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { MAX_ITEMS } from "@/lib/bill";
import { joinNames } from "@/lib/names";
import type { NewPhoto } from "@/lib/photos";
import { ApiError, type RequestBody, request } from "@/lib/request";
import type { Scan } from "@/lib/types";
import { PendingPhotos, thumbnail } from "./Photos";
import { useGroup } from "./store";
import { Button, ErrorText } from "./ui";

/**
 * The photos in the form of an expense, each with a button to have it read. `onFill` puts what's read into the form and says what it did. It's only called
 * while this is on screen, and if there's something on the bill by then, only once someone has chosen what happens to that.
 */
export function ScanPhotos({
  photos,
  expenseId,
  onRemove,
  scanning,
  onScanning,
  onBill,
  onFill,
}: {
  /** The ones that are still only in this browser. */
  photos: NewPhoto[];
  /** The expense that's being changed, whose photos can be read too. */
  expenseId?: string;
  onRemove?: (photo: NewPhoto) => void;
  /** The id of the photo that's being read. */
  scanning: string | null;
  /** Has to stay the same function. */
  onScanning: (id: string | null) => void;
  /** What's on the bill now, in words, and how many items. */
  onBill: { words: string[]; items: number };
  onFill: (scan: Scan, how: "replace" | "add") => string[];
}) {
  const { groupId, state, reload } = useGroup();
  const [error, setError] = useState<string | null>(null);
  /** Read, but there's something on the bill already. */
  const [waiting, setWaiting] = useState<Scan | null>(null);
  /** What was filled in, and what to look at. */
  const [done, setDone] = useState<string[] | null>(null);
  const asking = useRef<AbortController | null>(null);
  const section = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const outcome = useRef<HTMLDivElement>(null);
  /** As of now, not of when a photo was sent. */
  const latest = useRef({ onBill, onFill });
  useEffect(() => {
    latest.current = { onBill, onFill };
  });

  // Once this is gone, an answer has nowhere to go.
  useEffect(
    () => () => {
      asking.current?.abort();
      onScanning(null);
    },
    [onScanning],
  );

  /** It's over: show how it went, and move the focus there, unless someone went on to something else. */
  function show(change?: () => void) {
    const focused = document.activeElement;
    const movedOn = focused && focused !== document.body && !section.current?.contains(focused);
    flushSync(() => {
      onScanning(null);
      change?.();
    });
    if (!movedOn) (outcome.current?.hasChildNodes() ? outcome : section).current?.focus();
  }

  function fill(scan: Scan, how: "replace" | "add") {
    show(() => {
      setWaiting(null);
      setDone(latest.current.onFill(scan, how));
    });
  }

  async function scan(id: string, body: RequestBody) {
    const mine = new AbortController();
    asking.current = mine;
    flushSync(() => {
      onScanning(id);
      setError(null);
      setWaiting(null);
      setDone(null);
    });
    cancelButton.current?.focus();
    try {
      const found = await request<Scan>("POST", `/api/groups/${groupId}/scan`, body, mine.signal);
      if (mine.signal.aborted) return;
      if (latest.current.onBill.words.length) show(() => setWaiting(found));
      else fill(found, "replace");
    } catch (err) {
      if (mine.signal.aborted) return;
      // Signed out, or no longer in the group.
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) void reload();
      show(() => setError(err instanceof ApiError ? err.message : "There's no connection, so the receipt couldn't be read. Try again once you're online."));
    }
  }

  function cancel() {
    asking.current?.abort();
    show();
  }

  const saved = expenseId ? (state!.photos[expenseId] ?? []) : [];
  const button = (id: string, name: string, body: RequestBody) => (
    <Button type="button" size="sm" className="w-full" aria-label={`Scan ${name}`} onClick={() => scan(id, body)} disabled={scanning !== null}>
      Scan
    </Button>
  );
  const together = onBill.items + (waiting?.items.length ?? 0);
  return (
    <div ref={section} tabIndex={-1} className="space-y-3 outline-none">
      {saved.length > 0 && (
        <ul className="flex flex-wrap gap-3">
          {saved.map((id, i) => (
            <li key={id} className="space-y-1.5">
              {/* biome-ignore lint/performance/noImgElement: only this browser's session can load it, not the image optimizer */}
              <img src={`/api/groups/${groupId}/expenses/${expenseId}/photos/${id}`} alt="" loading="lazy" className={thumbnail} />
              {button(id, `photo ${i + 1}`, { expense_id: expenseId, photo_id: id })}
            </li>
          ))}
        </ul>
      )}
      <PendingPhotos
        photos={photos}
        onRemove={
          onRemove &&
          ((photo) => {
            if (photo.id === scanning) cancel();
            onRemove(photo);
          })
        }
        action={(photo, i) => button(photo.id, `new photo ${i + 1}`, photo.blob)}
      />
      <p className="flex gap-2 text-xs text-muted">
        <ScanText size={15} className="mt-px shrink-0" aria-hidden />
        <span>
          {saved.length + photos.length ? "Scan" : "Add a photo of the receipt, then scan it: that"} fills in what&apos;s on it, for you to check. The photo is sent to an AI
          service to be read.
        </span>
      </p>

      {scanning ? (
        <div className="flex items-center gap-3 rounded-lg bg-subtle px-3 py-2 text-sm">
          <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-border border-t-fg" aria-hidden />
          <span role="status" className="flex-1">
            Reading the receipt… This can take up to a minute.
          </span>
          <Button ref={cancelButton} type="button" size="sm" onClick={cancel}>
            Stop
          </Button>
        </div>
      ) : (
        <div ref={outcome} tabIndex={-1} role="status" className="outline-none empty:hidden">
          {error && <ErrorText>{error}</ErrorText>}
          {waiting && (
            <div className="space-y-2 rounded-lg bg-subtle px-3 py-2 text-sm">
              <p>
                On the bill already: {joinNames(onBill.words)}. On the receipt: {waiting.items.length === 1 ? "1 item" : `${waiting.items.length} items`}.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => fill(waiting, "replace")}>
                  Replace what&apos;s there
                </Button>
                {together <= MAX_ITEMS && (
                  <Button type="button" size="sm" onClick={() => fill(waiting, "add")}>
                    Add to it
                  </Button>
                )}
                <Button type="button" size="sm" variant="ghost" onClick={() => show(() => setWaiting(null))}>
                  Leave it as it is
                </Button>
              </div>
              {together > MAX_ITEMS && <p className="text-xs text-muted">Together that would be more than {MAX_ITEMS} items, which is the most there can be.</p>}
            </div>
          )}
          {done && (
            <ul className="space-y-1.5 rounded-lg bg-subtle px-3 py-2 text-sm">
              {done.map((line, i) => (
                <li key={line} className={i ? "break-words text-muted" : "break-words"}>
                  {line}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
