"use client";

import { LayoutList, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { formatMoney } from "@/lib/money";
import type { GroupList, GroupSummary } from "@/lib/types";
import { AccountMenu } from "./SignOut";
import { useGroup } from "./store";
import { Button, cx, Skeleton } from "./ui";
import { useLoaded } from "./useLoaded";

type Viewer = Parameters<typeof AccountMenu>[0];

/**
 * All groups, next to the page if there's room. `list` is null while it's loading, or if that failed with `onRetry`. `current` is the group that's open, or
 * null on the page with all of them. `mayLeave` asks before something open there is lost. `onNew` opens the form for a new group where it's on the same page.
 */
export function Sidebar({
  list,
  current,
  onRetry,
  mayLeave = () => true,
  onNew,
  viewer,
  member,
}: {
  list: GroupList | null;
  current: string | null;
  onRetry?: () => void;
  mayLeave?: () => boolean;
  onNew?: () => void;
} & Pick<Viewer, "viewer" | "member">) {
  const onNavigate = (e: { preventDefault: () => void }) => {
    if (!mayLeave()) e.preventDefault();
  };
  const row = "flex min-h-10 items-center gap-3 rounded-control px-3 font-semibold transition-colors";
  const chosen = "border border-(--card-line) bg-surface shadow-card";
  return (
    <div className="sticky top-0 flex h-dvh flex-col gap-1 px-3 pt-6 pb-4">
      <p className="mb-5 flex items-center gap-2.5 px-3 text-section">
        <span className="flex h-8 w-8 items-center justify-center rounded-[0.5rem] bg-accent text-base text-accent-fg" aria-hidden>
          S
        </span>
        Splitwisely
      </p>
      <nav aria-label="Groups" className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1">
        <Link
          href="/"
          onNavigate={current === null ? undefined : onNavigate}
          aria-current={current === null ? "page" : undefined}
          className={cx(row, current === null ? chosen : "hover:bg-subtle")}
        >
          <LayoutList size={18} className="shrink-0 text-muted" aria-hidden />
          All groups
        </Link>
        {list ? (
          <ul className="space-y-1">
            {list.groups.map((g) => (
              <li key={g.id}>
                <Link
                  href={`/groups/${g.id}`}
                  onNavigate={onNavigate}
                  aria-current={g.id === current ? "page" : undefined}
                  className={cx("block rounded-control border border-transparent px-3 py-2 transition-colors", g.id === current ? chosen : "hover:bg-subtle")}
                >
                  <span className="block truncate font-semibold">{g.name}</span>
                  <Balance group={g} />
                </Link>
              </li>
            ))}
          </ul>
        ) : onRetry ? (
          <div className="px-3 py-2 text-small text-muted">
            <p>Your groups couldn&apos;t be loaded.</p>
            <Button size="sm" className="mt-2" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : (
          <div role="status" aria-label="Loading your groups" className="space-y-2 px-3 py-1">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        )}
        {list?.create !== "disabled" && (
          <Link
            href="/?new"
            onNavigate={(e) => {
              if (!onNew) return onNavigate(e);
              e.preventDefault();
              onNew();
            }}
            className={cx(row, "text-link hover:bg-subtle")}
          >
            <Plus size={18} className="shrink-0" aria-hidden />
            New group
          </Link>
        )}
      </nav>
      <AccountMenu viewer={viewer} member={member} mayLeave={mayLeave} named />
    </div>
  );
}

function Balance({ group: { net_cents: net, currency } }: { group: GroupSummary }) {
  if (net === 0) return <span className="block text-small text-muted">Settled up</span>;
  return (
    <span className="block truncate text-small text-muted">
      {net > 0 ? "You are owed" : "You owe"} <span className={cx("font-semibold tabular", net > 0 ? "text-owed" : "text-owe")}>{formatMoney(Math.abs(net), currency)}</span>
    </span>
  );
}

/** The same next to an open group. Only render it if there's room, because it loads the list. */
export function GroupSidebar() {
  const { groupId, state, me, stats, mayLeave } = useGroup();
  const { data: list, error, reload } = useLoaded<GroupList>("/api/groups");
  const { settings, viewer } = state!;
  // The list has these too, and shouldn't say anything else than the page.
  const shown = `${me && stats.get(me.id)?.net} ${settings.currency} ${settings.group_name}`;
  const last = useRef(shown);
  useEffect(() => {
    if (last.current === shown) return;
    last.current = shown;
    void reload();
  }, [shown, reload]);
  return <Sidebar list={list} current={groupId} onRetry={error ? reload : undefined} mayLeave={mayLeave} viewer={viewer} member={me} />;
}
