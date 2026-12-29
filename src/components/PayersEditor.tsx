"use client";

import { readAmount } from "@/lib/calculator";
import type { Unit } from "@/lib/currency";
import type { ExpensePayer, Member } from "@/lib/types";
import { AmountInput, suffixClass } from "./AmountInput";
import { Remaining, ShareRest } from "./SplitEditor";
import { personName } from "./store";
import { Avatar, cx } from "./ui";

/** Who paid, from what's typed next to each person. Blank or zero leaves someone out; anything unreadable stays in as NaN. */
export function draftPayers(paid: Record<string, string>, people: Member[], { decimals }: Unit): ExpensePayer[] {
  return people.map((p) => ({ member_id: p.id, paid_cents: paid[p.id]?.trim() ? readAmount(paid[p.id], decimals).cents : 0 })).filter((p) => p.paid_cents !== 0);
}

/** What nobody paid yet, below zero if it's too much, and NaN while that isn't clear. */
export const leftToPay = (paid: Record<string, string>, people: Member[], amount: number, unit: Unit) =>
  amount > 0 ? amount - draftPayers(paid, people, unit).reduce((a, p) => a + p.paid_cents, 0) : NaN;

/** How much each person paid or received, when it's more than one. */
export function PayersEditor({
  people,
  paid,
  first,
  onChange,
  amount,
  unit,
  income,
}: {
  people: Member[];
  /** What's typed next to people. */
  paid: Record<string, string>;
  /** Who was chosen before it became several people. They're offered the rest without having to type 0 first. */
  first: string;
  onChange: (change: Record<string, string>) => void;
  /** What it has to add up to, in `unit`. NaN while it can't be read. */
  amount: number;
  /** What was paid in. */
  unit: Unit;
  /** Whether they received it, instead of paying. */
  income: boolean;
}) {
  const { fmt, decimals } = unit;
  const left = leftToPay(paid, people, amount, unit);

  return (
    <div>
      <p className="mb-1 text-sm font-semibold">How much each person {income ? "received" : "paid"}</p>
      <ul className="divide-y-2 divide-rule">
        {people.map((p) => {
          const text = paid[p.id] ?? "";
          const cents = text.trim() ? readAmount(text, decimals).cents : 0;
          return (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
              <Avatar member={p} />
              <span className="min-w-0 flex-1 break-words">{personName(p)}</span>
              <AmountInput
                label={`${p.name} ${income ? "received" : "paid"}`}
                value={text}
                onChange={(value) => onChange({ [p.id]: value })}
                fmt={fmt}
                decimals={decimals}
                suffix={<span className={suffixClass}>{unit.currency}</span>}
                placeholder="0"
                className={cx("h-11 pr-12 text-right tabular", Number.isNaN(cents) && "border-alert text-alert")}
                wrapperClassName="w-34 shrink-0"
                aria-invalid={Number.isNaN(cents)}
              />
            </li>
          );
        })}
      </ul>
      <Remaining left={left} text={fmt(Math.abs(left))} whole={fmt(amount)} />
      <ShareRest
        type="exact"
        total={amount}
        unit={unit}
        entries={people
          .filter((p) => p.id === first || paid[p.id]?.trim())
          .map((p) => ({ member_id: p.id, value: paid[p.id]?.trim() ? readAmount(paid[p.id], decimals).cents / 10 ** decimals : null }))}
        onShare={onChange}
      />
    </div>
  );
}
