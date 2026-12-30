"use client";

import {
  Activity as ActivityIcon,
  Banknote,
  FileUp,
  Image as ImageIcon,
  Link as LinkIcon,
  ListChecks,
  MessageCircle,
  Pencil,
  Plus,
  Repeat,
  RotateCcw,
  Settings,
  Tag,
  Trash2,
  UserCog,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request, useLatest } from "@/lib/request";
import type { Activity, DeletedItems as DeletedPage } from "@/lib/types";
import { DELETED, usePlaces } from "../places";
import { useGroup } from "../store";
import { Button, Card, Empty, ErrorText, formatDate, isoDate, Segmented, Skeleton, TimeAgo } from "../ui";

const ICONS: Record<string, typeof Plus> = {
  group_created: Plus,
  expense_added: Plus,
  expense_repeated: Repeat,
  expense_updated: Pencil,
  expense_deleted: Trash2,
  expense_restored: RotateCcw,
  splitwise_imported: FileUp,
  schedule_added: Repeat,
  schedule_updated: Pencil,
  schedule_skipped: Repeat,
  schedule_stopped: Trash2,
  comment_added: MessageCircle,
  photo_added: ImageIcon,
  picks_link_made: LinkIcon,
  picks_link_removed: LinkIcon,
  picks_used: ListChecks,
  photo_removed: Trash2,
  payment_added: Banknote,
  payment_updated: Pencil,
  payment_covers_less: Banknote,
  payment_deleted: Trash2,
  payment_restored: RotateCcw,
  member_added: UserCog,
  member_updated: UserCog,
  member_removed: UserCog,
  category_added: Tag,
  category_updated: Tag,
  category_deleted: Trash2,
  settings_updated: Settings,
};

export function ActivityTab() {
  const { address, go } = usePlaces();
  return (
    <div className="max-w-2xl space-y-4">
      <Segmented
        options={[
          { id: "activity", label: "All changes" },
          { id: DELETED, label: "Deleted items" },
        ]}
        value={address}
        onChange={(to) => go(to === DELETED ? DELETED : "activity")}
      />
      {address === DELETED ? <DeletedItems /> : <LatestChanges />}
    </div>
  );
}

function LatestChanges() {
  const { state } = useGroup();
  const items = state!.activity;
  if (items.length === 0) {
    return (
      <Card>
        <Empty icon={<ActivityIcon size={22} />} title="No activity yet">
          Changes to expenses, payments and people will show up here.
        </Empty>
      </Card>
    );
  }
  return <Days list={items} restoring={{}} />;
}

/** "Today", "Yesterday" or the date, for a day like "2026-01-31". */
function dayName(day: string) {
  const now = new Date();
  if (day === isoDate(now)) return "Today";
  if (day === isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "Yesterday";
  const year = day.startsWith(`${now.getFullYear()}-`) ? undefined : "numeric";
  return formatDate(day, { weekday: "long", month: "long", day: "numeric", year });
}

/** Changes, the latest first, under the day they were made. */
function Days({ list, restoring }: { list: Activity[]; restoring: Restoring }) {
  const days: { day: string; entries: Activity[] }[] = [];
  for (const entry of list) {
    const day = isoDate(new Date(entry.created_at));
    if (days.at(-1)?.day === day) days.at(-1)!.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days.map(({ day, entries }) => (
    <section key={day}>
      <h3 className="mb-2 text-sm font-semibold">{dayName(day)}</h3>
      <Entries list={entries} restoring={restoring} />
    </section>
  ));
}

/** Without `restoring` it's only to read, and says how long ago each was. With it, what day it was is above this. */
export function Entries({ list, restoring }: { list: Activity[]; restoring?: Restoring }) {
  return (
    <Card>
      <ul className="divide-y-2 divide-rule">
        {list.map((a) => (
          <Entry key={a.id} entry={a} restoring={restoring} />
        ))}
      </ul>
    </Card>
  );
}

/** Everything that can be restored, however long ago it was deleted. */
function DeletedItems() {
  const { groupId, state, say } = useGroup();
  const [items, setItems] = useState<Activity[]>([]);
  /** Where to go on; undefined before the first page. */
  const [next, setNext] = useState<number | null | undefined>(undefined);
  /** How many pages to show. */
  const pages = useRef(1);
  const isShown = useRef(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Why something couldn't be restored, when its entry was out of date and may be gone from the list by now. */
  const [outdated, setOutdated] = useState<string | null>(null);

  const start = useLatest();
  /** Load all that's shown, because what's further up may have changed too. `quietly` if nobody asked for it: then nothing says so, also if it fails. */
  const load = useCallback(
    async (quietly = false) => {
      const isLatest = start();
      if (!quietly) {
        setBusy(true);
        setError(null);
      }
      try {
        const list: Activity[] = [];
        let from: number | null = null;
        for (let n = 0; n === 0 || (n < pages.current && from); n++) {
          // Not `api`, for the same reason as with comments.
          const page: DeletedPage = await request<DeletedPage>("GET", `/api/groups/${groupId}/deleted${from ? `?before=${from}` : ""}`);
          // The list was started over since.
          if (!isLatest()) return;
          list.push(...page.items);
          from = page.next;
        }
        isShown.current = true;
        setItems(list);
        setNext(from);
        setError(null);
      } catch (err) {
        if (isLatest() && !quietly) setError(err instanceof Error ? err.message : "Could not load the deleted items.");
      } finally {
        if (isLatest()) setBusy(false);
      }
    },
    [groupId, start],
  );
  // Whenever the group is loaded again, something may have been deleted or restored.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is what says so
  useEffect(() => {
    load(isShown.current);
  }, [load, state]);

  function more() {
    if (!error) pages.current++;
    load();
  }

  function onOutdated(message: string) {
    setOutdated(message);
    load();
  }

  if (next === undefined && busy) {
    return (
      <Card className="space-y-5 p-4">
        <div role="status" aria-label="Loading" className="space-y-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-9 w-9" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      <ErrorText>{outdated}</ErrorText>
      {items.length > 0 ? (
        <Days
          list={items}
          restoring={{
            onRestored: (id) => {
              setOutdated(null);
              setItems((list) => list.filter((other) => other.id !== id));
              say("Restored");
            },
            onOutdated,
          }}
        />
      ) : (
        next === null && (
          <Card>
            <Empty icon={<Trash2 size={22} />} title="Nothing to restore">
              Deleted expenses and payments show up here, and stay until you restore them.
            </Empty>
          </Card>
        )
      )}
      <ErrorText>{error}</ErrorText>
      {(busy || error || next) && (
        <Button className="w-full" onClick={more} disabled={busy}>
          {busy ? "Loading…" : error ? "Try again" : "Show more"}
        </Button>
      )}
    </div>
  );
}

interface Restoring {
  onRestored?: (id: number) => void;
  /** It has changed since the list was loaded. */
  onOutdated?: (message: string) => void;
}

function Entry({ entry: a, restoring }: { entry: Activity; restoring?: Restoring }) {
  const Icon = ICONS[a.kind] ?? ActivityIcon;
  const at = new Date(a.created_at);
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control bg-subtle text-muted">
        <Icon size={18} aria-hidden />
      </span>
      {/* What there is to do goes below the text where that would get too narrow. */}
      <div className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-52">
          <p className="break-words">{a.message}</p>
          <p className="text-small text-muted">
            {a.actor_name ? `by ${a.actor_name} · ` : ""}
            {restoring ? (
              <time dateTime={a.created_at} title={at.toLocaleString()}>
                {at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
              </time>
            ) : (
              <TimeAgo iso={a.created_at} />
            )}
          </p>
        </div>
        {restoring && a.can_restore && <Restore id={a.id} {...restoring} />}
      </div>
    </li>
  );
}

function Restore({ id, onRestored, onOutdated }: { id: number } & Restoring) {
  const { api } = useGroup();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restore() {
    setBusy(true);
    setError(null);
    try {
      await api("POST", `/activity/${id}/restore`);
      onRestored?.(id);
    } catch (err) {
      if (onOutdated && err instanceof ApiError && err.status === 409) onOutdated(err.message);
      else setError(err instanceof Error ? err.message : "Could not restore it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" onClick={restore} disabled={busy}>
        <RotateCcw size={16} aria-hidden /> Restore
      </Button>
      {error && (
        <div className="basis-full">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </>
  );
}
