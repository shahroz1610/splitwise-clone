"use client";

import { Check, CircleCheck } from "lucide-react";
import { type Ref, useEffect, useState } from "react";
import type { OpenExpense } from "@/lib/payback";
import type { Expense, Payment, PaymentPart } from "@/lib/types";
import { Section } from "./Details";
import { useGroup } from "./store";
import { Avatar, Button, cx, Disclosure, formatDate, Notice } from "./ui";

/** How many expenses the form of a payment lists at first, so that it stays short. The newest ones: older ones were often settled by payments that don't say so. */
const SHOWN = 3;

/** In the form of a payment: which expenses it's for, out of the ones that are open between the two people, and how much of it goes to each. Folded up until it's about something. */
export function ExpensePicker({
  ref,
  open,
  ticked,
  onToggle,
  onFold,
  amountCents,
  parts,
  gone,
  deleted,
  maybeSettled,
  disabled,
}: {
  ref: Ref<HTMLDivElement>;
  /** Oldest first, the order in which they're paid. */
  open: OpenExpense[];
  ticked: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onFold: () => void;
  /** NaN or 0 as long as there's no amount. */
  amountCents: number;
  parts: PaymentPart[];
  /** Something that was ticked isn't open any more. */
  gone: boolean;
  deleted: Payment["deleted_parts"];
  /** What to say if what's ticked, or all of it, may have been settled by payments that don't say what they were for. */
  maybeSettled: string | null;
  disabled: boolean;
}) {
  const { fmt } = useGroup();
  const [all, setAll] = useState(false);
  const [atFirst] = useState(ticked);
  const [isOpen, setIsOpen] = useState(ticked.size > 0 || deleted.length > 0);
  useEffect(() => {
    if (gone) setIsOpen(true);
  }, [gone]);
  const listed = [...open].reverse().filter(({ expense: { id } }, i) => all || i < SHOWN || ticked.has(id) || atFirst.has(id));
  if (!open.length && !gone && !deleted.length) return null;

  const partOf = new Map(parts.map((p) => [p.expense_id, p.amount_cents]));
  const chosen = open.filter((o) => ticked.has(o.expense.id));
  const sum = chosen.reduce((a, o) => a + o.open, 0);
  const rest = amountCents - parts.reduce((a, p) => a + p.amount_cents, 0);

  return (
    <div ref={ref}>
      <Disclosure
        label="What it's for"
        summary={isOpen ? undefined : chosen.map((o) => o.expense.description).join(", ") || "Optional"}
        open={isOpen}
        onOpenChange={(open) => {
          setIsOpen(open);
          onFold();
        }}
        className="border-t-2 border-rule pt-2"
      >
        <fieldset className="min-w-0" disabled={disabled}>
          <legend className="sr-only">Which expenses is it for? (optional)</legend>
          {listed.length > 0 && (
            <ul className="divide-y-2 divide-rule">
              {listed.map(({ expense: e, open }) => {
                const on = ticked.has(e.id);
                const part = partOf.get(e.id) ?? 0;
                return (
                  <li key={e.id}>
                    <label className="relative flex min-h-13 cursor-pointer touch-manipulation items-center gap-3 py-2">
                      <input type="checkbox" checked={on} onChange={() => onToggle(e.id)} className="peer sr-only" />
                      <span
                        aria-hidden
                        className={cx(
                          "flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent",
                          on ? "border-accent bg-accent text-accent-fg" : "border-field",
                        )}
                      >
                        {on && <Check size={15} strokeWidth={2.25} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{e.description}</span>
                        <span className="block text-small text-muted">{formatDate(e.expense_date)}</span>
                      </span>
                      <span className="shrink-0 text-right tabular">{on && amountCents > 0 && part < open ? `${fmt(part)} of ${fmt(open)}` : fmt(open)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {listed.length < open.length && (
            <Button type="button" variant="ghost" className="-ml-4 text-link" onClick={() => setAll(true)}>
              Show all {open.length}
            </Button>
          )}
          <div className="space-y-1.5 text-small text-muted">
            {chosen.length > 0 && amountCents > 0 && amountCents < sum && parts.length > 0 && (
              <p>
                That&apos;s {fmt(sum - amountCents)} less than {chosen.length === 1 ? "what's open on it" : "what's open on these. The oldest are paid first"}.
              </p>
            )}
            {parts.length > 0 && rest > 0 && <p>The other {fmt(rest)} counts as a payment that isn&apos;t for any expense.</p>}
            {maybeSettled && <p>{maybeSettled}</p>}
            {gone && <Notice tone="alert">Something that was ticked isn&apos;t open any more: it was changed, deleted or paid in the meantime.</Notice>}
            {deleted.map((d, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: they never change while this is open
              <p key={i}>
                {fmt(d.amount_cents)} was for “{d.description}”, which is deleted. It counts again if that&apos;s restored.
              </p>
            ))}
          </div>
        </fieldset>
      </Disclosure>
    </div>
  );
}

/**
 * In the details of an expense: what payments say they were for, and a way to pay your own part. Most payments don't say it, so without any there's nothing
 * here about who has paid: what people really owe is under Balances.
 */
export function PaidBack({ expense }: { expense: Expense }) {
  const { debtsOn, stillOwed, hasParts, member, meId, fmt, setDialog } = useGroup();
  const marked = hasParts(expense.id);
  const rows = debtsOn(expense)
    .map((d) => ({ ...d, open: d.amount - d.covered }))
    .map((d) => ({
      ...d, // Not if everything between the two is settled, with whatever payments.
      canSettle: d.from === meId && d.open > 0 && stillOwed(d.from, d.to) > 0,
    }))
    .filter((d) => marked || d.canSettle);
  if (rows.length === 0) return null;
  const name = (id: string, me: string) => (id === meId ? me : member(id)?.name);

  return (
    <Section title="Paying it back">
      <ul className="mt-2.5 space-y-3.5">
        {rows.map((d) => (
          <li key={`${d.from}-${d.to}`} className="flex items-center gap-3">
            <Avatar member={member(d.from)} size={32} />
            <div className="min-w-0 flex-1">
              <p className="break-words">
                {name(d.from, "You")} to {name(d.to, "you")}
              </p>
              <p className="text-small text-muted">
                {d.open === 0 ? (
                  <>
                    <CircleCheck size={15} className="mr-1 inline align-[-3px] text-fg" aria-hidden />
                    {fmt(d.amount)} marked as paid
                  </>
                ) : d.covered > 0 ? (
                  `${fmt(d.covered)} of ${fmt(d.amount)} marked as paid, ${fmt(d.open)} not marked`
                ) : marked ? (
                  `${fmt(d.amount)}, no payment marked for it`
                ) : (
                  fmt(d.amount)
                )}
              </p>
            </div>
            {d.canSettle && (
              <Button size="sm" className="shrink-0" onClick={() => setDialog({ kind: "settle", prefill: { from: d.from, to: d.to, expense: expense.id } })}>
                Settle this
              </Button>
            )}
          </li>
        ))}
      </ul>
      {marked && rows.some((d) => d.open > 0) && (
        <p className="mt-3 text-small text-muted">This only counts payments marked as being for this expense. People may have settled up in other ways: see Balances.</p>
      )}
    </Section>
  );
}
