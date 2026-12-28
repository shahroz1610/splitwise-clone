"use client";

import { ChevronDown, Pencil, Repeat, Square } from "lucide-react";
import { useState } from "react";
import { categoryIcon } from "@/lib/categories";
import { ApiError } from "@/lib/request";
import { frequencyLabel } from "@/lib/schedules";
import type { Schedule } from "@/lib/types";
import { useGroup } from "./store";
import { Button, Card, cx, ErrorText, formatDate } from "./ui";

/** The expenses that repeat, folded up so that they don't push the others down. Nothing if there aren't any. */
export function SchedulesCard() {
  const { schedules } = useGroup().state!;
  const [open, setOpen] = useState(false);
  if (schedules.length === 0) return null;
  const next = schedules.find((s) => !s.ended && !s.problem);
  const paused = schedules.filter((s) => s.problem && !s.ended).length;
  return (
    <Card>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left hover:bg-subtle/60">
        <Repeat size={18} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Repeating expenses ({schedules.length})</span>
          <span className="block truncate text-xs text-muted">
            {paused > 0 && <span className="text-owe">{paused} paused. </span>}
            {next && `Next: ${next.description} on ${formatDate(next.next_date)}`}
          </span>
        </span>
        <ChevronDown size={16} className={cx("shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <ul className="divide-y divide-border border-t border-border">
          {schedules.map((s) => (
            <ScheduleRow key={s.id} schedule={s} />
          ))}
        </ul>
      )}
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
  const Icon = categoryIcon(cat.icon);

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
    <li className="space-y-2 px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="rounded-lg p-2" style={{ background: `${cat.color}1f`, color: cat.color }}>
          <Icon size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{s.description}</p>
          <p className="text-xs text-muted">
            <span className="tabular">{fmt(s.amount_cents)}</span>
            {s.kind === "income" && " back"} {frequencyLabel(s.frequency).toLowerCase()} ·{" "}
            {s.ended ? `ended on ${formatDate(s.end_date!)}` : s.problem ? "paused" : `next on ${formatDate(s.next_date)}`}
            {!s.ended && s.end_date && `, until ${formatDate(s.end_date)}`}
          </p>
        </div>
        {!confirming && (
          <div className="flex">
            <button
              type="button"
              onClick={() => setDialog({ kind: "schedule", schedule: s })}
              className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-fg"
              aria-label={`Edit repeating ${s.description}`}
            >
              <Pencil size={15} />
            </button>
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-danger"
              aria-label={`Stop repeating ${s.description}`}
            >
              <Square size={15} />
            </button>
          </div>
        )}
      </div>
      {s.problem && !s.ended && (
        <ErrorText>
          Paused, because {s.problem}.{" "}
          {s.problem.startsWith("its time zone")
            ? "Edit and save it to use the one of this device."
            : "Edit it to choose who pays and who shares it, or bring them back in People."}{" "}
          The ones that would have been added until then are left out.
        </ErrorText>
      )}
      {confirming && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className={cx("mr-auto text-xs", missing ? "text-owe" : "text-muted")}>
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
          <Button size="sm" variant="danger" onClick={stop} disabled={busy}>
            {missing ? "Stop anyway" : "Stop"}
          </Button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}
