"use client";

import { CloudOff, Hourglass } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { isInstalled } from "@/lib/device";
import { changeWaiting, dropWaiting, onNews, type Waiting, waitingOf } from "@/lib/kept";
import { formatMoney } from "@/lib/money";
import { sendWaiting } from "@/lib/send-waiting";
import { Button, Card, cx, formatDate } from "./ui";
import type { AsOf } from "./useLoaded";

const NONE: Waiting[] = [];

/** How long to leave the device alone when it didn't say what's waiting. */
const STORAGE_RETRY_MS = 10_000;

/** What an account has waiting on this device, kept up to date. */
export function useWaiting(account: string | undefined): Waiting[] {
  const [found, setFound] = useState<{ account: string; list: Waiting[] } | null>(null);
  useEffect(() => {
    if (!account) return;
    let open = true;
    let again: ReturnType<typeof setTimeout>;
    const read = async () => {
      const list = await waitingOf(account);
      if (!open) return;
      clearTimeout(again);
      if (list) setFound({ account, list });
      // The device doesn't say. Nobody would know about them, and they wouldn't be sent.
      else again = setTimeout(read, STORAGE_RETRY_MS);
    };
    void read();
    const stop = onNews("waiting", read);
    return () => {
      open = false;
      clearTimeout(again);
      stop();
    };
  }, [account]);
  return found && found.account === account ? found.list : NONE;
}

/** How often to try again what the server couldn't save just now, while the page stays open. */
const RETRY_MS = 60_000;

/**
 * Send what's waiting whenever something new was loaded, which shows that there's a connection and who is signed in. `latest` is that, or null while there's
 * nothing new or it's not the time. `onSent` gets the groups that changed.
 */
export function useSending(latest: { viewer: { account: string } } | null, waiting: Waiting[], onSent: (groups: Set<string>) => void) {
  const send = useCallback(() => {
    // Also if something newer was loaded in the meantime, which may have been too early to have it.
    if (latest) sendWaiting(latest.viewer.account).then((groups) => groups.size && onSent(groups));
  }, [latest, onSent]);
  useEffect(send, [send]);
  const isLeft = waiting.some((w) => !w.refused);
  useEffect(() => {
    if (!isLeft) return;
    // They may have turned up only after something new was loaded.
    send();
    const timer = setInterval(() => !document.hidden && send(), RETRY_MS);
    return () => clearInterval(timer);
  }, [isLeft, send]);
}

const time = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Says that what's below isn't the latest, and since when. */
export function AsOfNote({ asOf, onRetry, className }: { asOf: AsOf | null; onRetry: () => void; className?: string }) {
  if (!asOf) return null;
  const { why } = asOf;
  const title = why === "offline" ? "No connection" : why === "slow" ? "Still loading" : "The latest couldn't be loaded";
  const next = isInstalled() ? "You can add expenses to groups you've opened, and they're sent later. Anything else needs a connection." : "Changing anything needs a connection.";
  return (
    <div role="status" className={cx("flex items-start gap-3 rounded-xl border border-border bg-subtle px-4 py-3 text-sm", className)}>
      <CloudOff size={18} className="mt-0.5 shrink-0 text-muted" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 sm:flex-row sm:gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{title}</p>
          <p className="text-muted">
            {typeof why === "object" && `${why.error} `}
            This is from {time(asOf.at)} and may have changed since. {why === "offline" && next}
          </p>
        </div>
        <Button size="sm" className="shrink-0" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

type Actions = {
  /** Open one to be corrected. Without it there's a link to its group. */
  onCorrect?: (waiting: Waiting) => void;
  /** Try to send one again that was refused because of its group. */
  onAgain?: () => void;
};

/** Says next to amounts that they're without the expenses that aren't sent yet, and leads to those. */
export function NotCounted({ list, onShow, className }: { list: Waiting[]; onShow: () => void; className?: string }) {
  if (!list.length) return null;
  const one = list.length === 1;
  const refused = list.filter((w) => w.refused).length;
  const why = refused === list.length ? "couldn't be saved" : `${one ? "isn't" : "aren't"} sent yet`;
  return (
    <div role="status" className={cx("flex items-center gap-3 rounded-xl border border-dashed border-border bg-surface px-4 py-3 text-sm", className)}>
      <Hourglass size={18} className={cx("shrink-0", refused ? "text-owe" : "text-muted")} aria-hidden />
      <p className="min-w-0 flex-1">
        {one ? "An expense on this device isn't" : `${list.length} expenses on this device aren't`} counted here, because {one ? "it" : "they"} {why}.
        {refused > 0 && refused < list.length && ` ${refused} of them couldn't be saved.`}
      </p>
      <Button size="sm" className="shrink-0" onClick={onShow}>
        Show
      </Button>
    </div>
  );
}

/** The expenses that aren't sent yet. */
export function WaitingCard({ list, className, ...actions }: { list: Waiting[]; className?: string } & Actions) {
  if (!list.length) return null;
  return (
    <section className={className} aria-label="Waiting to be sent">
      <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Waiting to be sent</h3>
      <Card className="divide-y divide-dashed divide-border border-dashed">
        <p className="px-4 py-2.5 text-xs text-muted">
          Only on this device so far. The others can&apos;t see {list.length === 1 ? "it" : "them"}, and no balance counts {list.length === 1 ? "it" : "them"} yet.
        </p>
        {list.map((w) => (
          <WaitingRow key={w.id} waiting={w} {...actions} />
        ))}
      </Card>
    </section>
  );
}

function WaitingRow({ waiting: w, onCorrect, onAgain }: { waiting: Waiting } & Actions) {
  const [confirming, setConfirming] = useState(false);
  const { input, refused, problem } = w;
  const gone = refused?.code === "no_group";
  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <Hourglass size={18} className={cx("mt-0.5 shrink-0", refused ? "text-owe" : "text-muted")} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium break-words">{input.description}</p>
          <p className="text-xs text-muted">
            {input.kind === "income" && "Money back · "}
            {formatDate(input.expense_date)}
            {!onCorrect && ` · ${w.group_name}`}
          </p>
        </div>
        <p className="shrink-0 text-sm font-medium tabular">{formatMoney(input.amount_cents, w.currency)}</p>
      </div>
      {refused ? (
        <p className="rounded-lg bg-owe-soft px-3 py-2 text-sm text-owe">Not saved: {refused.message}</p>
      ) : (
        problem && <p className="text-xs text-owe">Not saved yet: {problem} It&apos;s tried again by itself.</p>
      )}
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="basis-full text-sm text-muted">
            Discard this expense for good?{w.tried && " An earlier try may have got through. If it turns up in the group, delete it there."}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button size="sm" variant="danger" onClick={() => dropWaiting(w.id)}>
            Discard
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {onCorrect ? (
            <Button size="sm" onClick={() => onCorrect(w)}>
              {refused ? "Correct" : "Change"}
            </Button>
          ) : gone ? (
            // For someone who's back in the group.
            <Button size="sm" onClick={() => changeWaiting(w, { refused: null }).then(onAgain)}>
              Try again
            </Button>
          ) : (
            <Link href={`/groups/${w.group}`} className="inline-flex h-10 items-center rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-subtle md:h-8">
              Open the group
            </Link>
          )}
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            Discard…
          </Button>
        </div>
      )}
    </div>
  );
}
