"use client";

import { readAmount } from "@/lib/calculator";
import type { Unit } from "@/lib/currency";
import type { ExpensePayer, Member } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { ShareRest } from "./SplitEditor";
import { personName } from "./store";
import { Avatar, cx } from "./ui";

/** Who paid, from what's typed next to each person. Blank or zero leaves someone out; anything unreadable stays in as NaN. */
export function draftPayers(paid: Record<string, string>, people: Member[], { decimals }: Unit): ExpensePayer[] {
  return people.map((p) => ({ member_id: p.id, paid_cents: paid[p.id]?.trim() ? readAmount(paid[p.id], decimals).cents : 0 })).filter((p) => p.paid_cents !== 0);
}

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
  const left = amount - draftPayers(paid, people, unit).reduce((a, p) => a + p.paid_cents, 0);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[13px] font-medium text-muted">How much each person {income ? "received" : "paid"}</span>
        {amount > 0 && left !== 0 && !Number.isNaN(left) && (
          <span className="text-xs font-medium text-owe">
            {fmt(Math.abs(left))} {left > 0 ? "left" : "over"}
          </span>
        )}
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {people.map((p) => {
          const text = paid[p.id] ?? "";
          const cents = text.trim() ? readAmount(text, decimals).cents : 0;
          return (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <Avatar member={p} size={26} />
              <span className={cx("min-w-0 flex-1 text-sm break-words", !(cents > 0) && "text-muted")}>{personName(p)}</span>
              <AmountInput
                label={`${p.name} ${income ? "received" : "paid"}`}
                value={text}
                onChange={(value) => onChange({ [p.id]: value })}
                fmt={fmt}
                decimals={decimals}
                suffix={<span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted">{unit.currency}</span>}
                placeholder="0"
                className={cx("h-8 pr-10 text-right tabular", Number.isNaN(cents) && "border-owe text-owe")}
                wrapperClassName="w-32 shrink-0"
                aria-invalid={Number.isNaN(cents)}
              />
            </li>
          );
        })}
      </ul>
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
