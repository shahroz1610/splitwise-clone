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
import { useCallback, useEffect, useState } from "react";
import { ApiError, useLatest } from "@/lib/request";
import type { Activity, DeletedItems as DeletedPage } from "@/lib/types";
import { useGroup } from "../store";
import { Button, Card, Empty, ErrorText, Segmented, TimeAgo } from "../ui";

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
  const [view, setView] = useState("all");
  return (
    <div className="space-y-4">
      <Segmented
        options={[
          { id: "all", label: "All changes" },
          { id: "deleted", label: "Deleted items" },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "deleted" ? <DeletedItems /> : <LatestChanges />}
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
  return (
    <Card className="divide-y divide-border">
      {items.map((a) => (
        <Entry key={a.id} entry={a} />
      ))}
    </Card>
  );
}

/** Everything that can be restored, however long ago it was deleted. */
function DeletedItems() {
  const { api } = useGroup();
  const [items, setItems] = useState<Activity[]>([]);
  /** Where to go on; undefined before the first page. */
  const [next, setNext] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Why something couldn't be restored, when its entry was out of date and may be gone from the list by now. */
  const [outdated, setOutdated] = useState<string | null>(null);

  const start = useLatest();
  const load = useCallback(
    async (after?: number) => {
      const isLatest = start();
      setBusy(true);
      setError(null);
      try {
        const page = await api<DeletedPage>("GET", after ? `/deleted?before=${after}` : "/deleted");
        // The list was started over since.
        if (!isLatest()) return;
        setItems((list) => (after ? [...list, ...page.items] : page.items));
        setNext(page.next);
      } catch (err) {
        if (isLatest()) setError(err instanceof Error ? err.message : "Could not load the deleted items.");
      } finally {
        if (isLatest()) setBusy(false);
      }
    },
    [api, start],
  );
  useEffect(() => {
    load();
  }, [load]);

  function onOutdated(message: string) {
    setOutdated(message);
    load();
  }

  return (
    <div className="space-y-4">
      <ErrorText>{outdated}</ErrorText>
      {items.length > 0 ? (
        <Card className="divide-y divide-border">
          {items.map((a) => (
            <Entry
              key={a.id}
              entry={a}
              onRestored={() => {
                setOutdated(null);
                setItems((list) => list.filter((other) => other.id !== a.id));
              }}
              onOutdated={onOutdated}
            />
          ))}
        </Card>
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
        <Button onClick={() => load(next ?? undefined)} disabled={busy}>
          {busy ? "Loading…" : error ? "Try again" : "Show more"}
        </Button>
      )}
    </div>
  );
}

interface Restoring {
  onRestored?: () => void;
  /** It has changed since the list was loaded. */
  onOutdated?: (message: string) => void;
}

function Entry({ entry: a, ...restoring }: { entry: Activity } & Restoring) {
  const Icon = ICONS[a.kind] ?? ActivityIcon;
  const destructive = a.kind.endsWith("deleted");
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <span className={`mt-0.5 rounded-lg p-1.5 ${destructive ? "bg-owe-soft text-owe" : a.kind.startsWith("payment") ? "bg-owed-soft text-owed" : "bg-subtle text-muted"}`}>
        <Icon size={15} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm">{a.message}</p>
        <p className="text-xs text-muted">
          {a.actor_name ? `by ${a.actor_name} · ` : ""}
          <TimeAgo iso={a.created_at} />
        </p>
        {a.can_restore && <Restore id={a.id} {...restoring} />}
      </div>
    </div>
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
      onRestored?.();
    } catch (err) {
      if (onOutdated && err instanceof ApiError && err.status === 409) onOutdated(err.message);
      else setError(err instanceof Error ? err.message : "Could not restore it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2">
      <Button size="sm" onClick={restore} disabled={busy}>
        <RotateCcw size={14} /> Restore
      </Button>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
