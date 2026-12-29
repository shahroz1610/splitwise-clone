"use client";

import { type LucideIcon, Pencil, Repeat, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { categoryIcon } from "@/lib/categories";
import { ApiError } from "@/lib/request";
import { frequencyLabel } from "@/lib/schedules";
import type { Schedule } from "@/lib/types";
import { useGroup } from "./store";
import { Button, Card, cx, ErrorText, formatDate, IconButton } from "./ui";

/** What an expense or a payment is, at the start of its row. The icon has some of the text colour in it, because on its own not every colour is dark or light enough. */
export function IconTile({ icon: Icon, color, large, className }: { icon: LucideIcon; color: string; large?: boolean; className?: string }) {
  return (
    <span
      className={cx("flex shrink-0 items-center justify-center", large ? "h-10.5 w-10.5 rounded-tray" : "h-9 w-9 rounded-control", className)}
      style={{ background: `color-mix(in srgb, ${color} 18%, var(--surface))`, color: `color-mix(in srgb, ${color} 60%, var(--fg))` }}
    >
      <Icon size={large ? 22 : 18} aria-hidden />
    </span>
  );
}

const LIST_ID = "schedules";

/** Shows and hides the expenses that repeat, which is a list of its own. Nothing if there aren't any. */
export function SchedulesButton({ open, onChange, className }: { open: boolean; onChange: (open: boolean) => void; className?: string }) {
  const { schedules } = useGroup().state!;
  if (schedules.length === 0) return null;
  const paused = schedules.filter((s) => s.problem && !s.ended).length;
  return (
    <Button onClick={() => onChange(!open)} aria-expanded={open} aria-controls={open ? LIST_ID : undefined} className={cx("shrink-0 px-3", open && "bg-subtle", className)}>
      <Repeat size={18} className="@min-[22rem]:hidden" aria-hidden />
      <span>
        <span className="sr-only @min-[22rem]:not-sr-only">Repeating</span>
        <span className="sr-only"> expenses</span> ({schedules.length})
      </span>
      {paused > 0 && (
        <span className="text-alert" title={`${paused} paused`}>
          <TriangleAlert size={16} aria-hidden />
          <span className="sr-only">{paused} paused</span>
        </span>
      )}
    </Button>
  );
}

export function SchedulesCard() {
  const { schedules } = useGroup().state!;
  if (schedules.length === 0) return null;
  return (
    <Card>
      <ul id={LIST_ID} aria-label="Repeating">
        {schedules.map((s) => (
          <ScheduleRow key={s.id} schedule={s} />
        ))}
      </ul>
    </Card>
  );
}

function ScheduleRow({ schedule: s }: { schedule: Schedule }) {
  const { category, fmt, api, setDialog } = useGroup();
  const [confirming, setConfirming] = useState(false);
  /** The expenses that are due but can't be added. Someone has to agree to do without them. */
  const [missing, setMissing] = useState<{ count: number; since: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cat = category(s.category);

  async function stop() {
    setBusy(true);
    setError(null);
    try {
      await api("DELETE", `/schedules/${s.id}`, missing ? { give_up: true } : undefined);
    } catch (err) {
      if (err instanceof ApiError && err.details.code === "cannot_create") setMissing({ count: Number(err.details.count), since: String(err.details.since) });
      else setError(err instanceof Error ? err.message : "Could not stop it.");
      setBusy(false);
    }
  }

  return (
    <li className="space-y-2 border-rule py-2 pr-2 pl-3.5 not-first:border-t-2 @md:pl-4">
      <div className="flex min-h-11 items-center gap-2.5 @md:gap-3">
        <IconTile icon={categoryIcon(cat.icon)} color={cat.color} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-words">{s.description}</p>
          <p className="text-small text-muted">
            <span className="tabular">{fmt(s.amount_cents)}</span>
            {s.kind === "income" && " back"} {frequencyLabel(s.frequency).toLowerCase()} ·{" "}
            {s.ended ? `ended on ${formatDate(s.end_date!)}` : s.problem ? "paused" : `next on ${formatDate(s.next_date)}`}
            {!s.ended && s.end_date && `, until ${formatDate(s.end_date)}`}
          </p>
        </div>
        {!confirming && (
          <div className="flex shrink-0 items-center gap-1">
            <IconButton label={`Edit repeating ${s.description}`} onClick={() => setDialog({ kind: "schedule", schedule: s })}>
              <Pencil size={18} />
            </IconButton>
            <Button size="sm" variant="ghost" className="max-lg:min-h-11" aria-label={`Stop repeating ${s.description}`} onClick={() => setConfirming(true)}>
              Stop
            </Button>
          </div>
        )}
      </div>
      {s.problem && !s.ended && (
        <ErrorText>
          Paused, because {s.problem}.{" "}
          {s.problem.startsWith("its time zone")
            ? "Edit and save it to use the one of this device."
            : "Edit it to choose who pays and who shares it, or bring them back under Balances."}{" "}
          The ones that would have been added until then are left out.
        </ErrorText>
      )}
      {confirming && (
        <div className="flex flex-wrap items-center justify-end gap-2 pb-1">
          <span className={cx("mr-auto text-sm", missing ? "text-alert" : "text-muted")}>
            {missing
              ? `${missing.count === 1 ? `The expense of ${formatDate(missing.since)}` : `${missing.count} expenses since ${formatDate(missing.since)}`} couldn't be added. If you stop it anyway, you have to add ${missing.count === 1 ? "it" : "them"} by hand.`
              : "No more after this. The expenses that are already there stay."}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setConfirming(false);
              setMissing(null);
            }}
            disabled={busy}
          >
            Keep
          </Button>
          <Button size="sm" variant="primary" onClick={stop} disabled={busy}>
            {missing ? "Stop anyway" : "Stop"}
          </Button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}
