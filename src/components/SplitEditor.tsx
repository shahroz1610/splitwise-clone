"use client";

import { Check } from "lucide-react";
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useRef } from "react";
import { readAmount } from "@/lib/calculator";
import { convertParts, type Unit, unitOf } from "@/lib/currency";
import { parseDecimal } from "@/lib/money";
import { joinNames } from "@/lib/names";
import { computeSplits, splitRemaining } from "@/lib/splits";
import type { Bill, Member, SplitType } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { type BillDraft, BillEditor, draftBill, onBill, usedItems } from "./BillEditor";
import { personName, useGroup } from "./store";
import { Avatar, Button, cx, ErrorText, Input, useLocked } from "./ui";

/** A split while it's being filled in. */
export interface SplitDraft {
  type: SplitType;
  /** Who is ticked under "Equally". */
  selected: ReadonlySet<string>;
  /** What's typed next to people in the others that have a field for each. */
  values: Record<string, string>;
  /** The same for the ones that were chosen before, to come back to. */
  kept: Partial<Record<SplitType, Record<string, string>>>;
  /** What's filled in under "By item". */
  bill: BillDraft;
}

/** Open a split that was saved earlier, with its bill if it's by item. `unit` is what that is in, if it isn't the group's currency. */
export function draftSplit(type: SplitType, entries: { member_id: string; value: number | null }[], bill?: Bill, unit?: Unit): SplitDraft {
  return {
    type,
    selected: new Set(entries.map((e) => e.member_id)),
    values: type === "equal" ? {} : Object.fromEntries(entries.map((e) => [e.member_id, e.value == null ? "" : String(e.value)])),
    kept: {},
    bill: draftBill(bill, unit),
  };
}

export const equalDraft = (people: Member[]) =>
  draftSplit(
    "equal",
    people.map((p) => ({ member_id: p.id, value: null })),
  );

/** Choose another way to split. What's typed for this one is kept, to come back to. */
export function withType(d: SplitDraft, type: SplitType, people: Member[]): SplitDraft {
  if (type === d.type) return d;
  const kept = { ...d.kept, [d.type]: d.values };
  if (type === "equal" || type === "itemized") return { ...d, type, kept };
  const fresh = type === "shares" ? Object.fromEntries(people.map((p) => [p.id, d.selected.has(p.id) ? "1" : ""])) : {};
  return { ...d, type, kept, values: kept[type] ?? fresh };
}

const SPLIT_TABS: { id: SplitType; label: string; hint: string }[] = [
  { id: "equal", label: "Equally", hint: "Split evenly between the selected people." },
  { id: "exact", label: "Exact", hint: "Enter how much each person owes." },
  { id: "percent", label: "Percent", hint: "Enter each person's percentage." },
  { id: "shares", label: "Shares", hint: "e.g. 2 shares for a couple, 1 for a single." },
  { id: "itemized", label: "By item", hint: "Add what's on the bill and tap who had it. Several people on an item share it equally." },
];

/** What someone typed next to a person: 0 when blank, NaN when it isn't a number (or, for money, not a clear one). */
function entryValue(text: string | undefined, type: SplitType, decimals: number) {
  if (!text?.trim()) return 0;
  return type === "exact" ? readAmount(text, decimals).cents / 10 ** decimals : parseDecimal(text);
}

/** Who takes part, and with what. Exact amounts are in a currency with this many decimals. */
export function draftEntries({ type, selected, values }: SplitDraft, people: Member[], decimals = 2) {
  if (type === "equal") return people.filter((p) => selected.has(p.id)).map((p) => ({ member_id: p.id, value: 0 }));
  // Only blank or zero leaves someone out. Unreadable text stays in as NaN, which computeSplits reports.
  return people.map((p) => ({ member_id: p.id, value: entryValue(values[p.id], type, decimals) })).filter((e) => e.value !== 0);
}

/** What's typed next to people, without the blank fields. Undefined if that's nothing. */
export function filled(values: Record<string, string> = {}) {
  const entries = Object.entries(values).filter(([, text]) => text.trim());
  return entries.length ? Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1))) : undefined;
}

/** What's typed next to people in each way of splitting that has fields for it, not only the chosen one. */
export function allValues({ type, values, kept }: SplitDraft) {
  return (["exact", "percent", "shares"] as const).map((t) => {
    const typed = filled(t === type ? values : kept[t]);
    // Choosing shares fills in 1 for everyone who's ticked. Nobody typed that.
    return t === "shares" && t !== type && typed && Object.values(typed).every((text) => text.trim() === "1") ? undefined : typed;
  });
}

/** What to say about the first exact amount that can't be used, if there's more to say than that. */
export function unclearEntry({ type, values }: SplitDraft, people: Member[], decimals: number) {
  return type === "exact" ? people.map((p) => readAmount(values[p.id] ?? "", decimals).error).find(Boolean) : undefined;
}

/** How to split, and between whom. Without `amountCents` there's no money yet: no exact amounts, no items, and no preview. */
export function SplitEditor({
  people,
  draft,
  onChange,
  amountCents,
  paid,
  income = false,
  byItem,
}: {
  people: Member[];
  draft: SplitDraft;
  onChange: Dispatch<SetStateAction<SplitDraft>>;
  /** NaN while the amount can't be read. */
  amountCents?: number;
  /** The amount as it was paid, if that was in another currency than the group's. Exact amounts and items are in that one too. */
  paid?: { amount: number; unit: Unit };
  /** Whether it's money that came back, which people get rather than owe. */
  income?: boolean;
  /** For splitting by item, which isn't offered without it. */
  byItem?: {
    /** Why it can't be used for this, if it can't. */
    refused: string | null;
    /** Shown next to the total of the items. */
    notice: ReactNode;
    /** Another type was chosen. */
    onType: (type: SplitType) => void;
  };
}) {
  const { state, fmt } = useGroup();
  const locked = useLocked();
  const currency = state!.settings.currency;
  const tabs = SPLIT_TABS.filter((t) => (t.id === "itemized" ? byItem && !byItem.refused : t.id !== "exact" || amountCents !== undefined));
  const { type: splitType, selected, values } = draft;
  const total = amountCents ?? NaN;
  const unit = paid?.unit ?? unitOf(currency, currency);
  const { decimals } = unit;
  /** What exact amounts have to add up to. */
  const exactTotal = paid ? paid.amount : total;
  const unused = splitType === "itemized" ? [] : onBill(draft.bill);
  const entries = draftEntries(draft, people, decimals);
  const shareOf = (() => {
    const isExact = splitType === "exact";
    const amount = isExact ? exactTotal : total;
    const preview = total > 0 && amount > 0 ? computeSplits(amount, splitType, entries, isExact ? decimals : 2) : null;
    if (!preview?.ok) return new Map<string, number>();
    const cents = paid && isExact ? convertParts(total, preview.shares, (s) => s.share_cents) : preview.shares.map((s) => s.share_cents);
    return new Map(preview.shares.map((s, i) => [s.member_id, cents[i]]));
  })();

  const changeBill = useCallback((change: (d: BillDraft) => BillDraft) => onChange((d) => ({ ...d, bill: change(d.bill) })), [onChange]);

  function changeType(type: SplitType) {
    // Tapping the current one must not reset what's typed.
    if (type === splitType) return;
    byItem?.onType(type);
    onChange((d) => withType(d, type, people));
  }

  const remaining = (() => {
    const sum = entries.reduce((a, e) => a + e.value, 0);
    if (Number.isNaN(sum)) return null;
    if (splitType === "exact" && exactTotal > 0) {
      const left = exactTotal - Math.round(sum * 10 ** decimals);
      return left === 0 ? null : `${unit.fmt(Math.abs(left))} ${left > 0 ? "left" : "over"}`;
    }
    if (splitType === "percent") {
      const left = Math.round((100 - sum) * 100) / 100;
      return left === 0 ? null : `${Math.abs(left)}% ${left > 0 ? "left" : "over"}`;
    }
    return null;
  })();

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[13px] font-medium text-muted">Split</span>
        {remaining && <span className="text-xs font-medium text-owe">{remaining}</span>}
      </div>
      <div className="mb-2 grid auto-cols-fr grid-flow-col rounded-lg bg-subtle p-1 text-[13px]">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            disabled={locked}
            onClick={() => changeType(t.id)}
            aria-pressed={splitType === t.id}
            className={cx("min-h-9 rounded-md py-1.5 font-medium transition-colors", splitType === t.id ? "bg-surface shadow-sm" : "text-muted hover:text-fg")}
          >
            {t.label}
          </button>
        ))}
      </div>
      {!(splitType === "itemized" && byItem?.refused) && (
        <p className="mb-2 text-xs text-muted">{income && splitType === "exact" ? "Enter how much of it each person gets." : SPLIT_TABS.find((t) => t.id === splitType)!.hint}</p>
      )}

      {splitType !== "itemized" ? (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {people.map((p) => {
              const share = shareOf.get(p.id);
              const value = splitType === "equal" ? 0 : entryValue(values[p.id], splitType, decimals);
              const isIn = splitType === "equal" ? selected.has(p.id) : value > 0;
              const field = {
                value: values[p.id] ?? "",
                placeholder: "0",
                className: cx("h-8 text-right tabular", splitType === "exact" ? "pr-10" : "pr-8", Number.isNaN(value) && "border-owe text-owe"),
                "aria-invalid": Number.isNaN(value),
              };
              const setValue = (text: string) => onChange((d) => ({ ...d, values: { ...d.values, [p.id]: text } }));
              const suffix = (
                <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted">
                  {splitType === "percent" ? "%" : splitType === "shares" ? "sh" : unit.currency}
                </span>
              );
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  {splitType === "equal" ? (
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() =>
                        onChange((d) => {
                          const n = new Set(d.selected);
                          if (n.has(p.id)) n.delete(p.id);
                          else n.add(p.id);
                          // The other splits start out with whoever is ticked.
                          return { ...d, selected: n, kept: {} };
                        })
                      }
                      aria-pressed={isIn}
                      className="flex flex-1 items-center gap-3 text-left"
                    >
                      <span className={cx("flex h-5 w-5 items-center justify-center rounded-md border", isIn ? "border-fg bg-fg text-bg" : "border-border")}>
                        {isIn && <Check size={13} strokeWidth={3} />}
                      </span>
                      <Avatar member={p} size={26} />
                      <span className="text-sm">{personName(p)}</span>
                    </button>
                  ) : (
                    <>
                      <Avatar member={p} size={26} />
                      <span className={cx("min-w-0 flex-1 text-sm break-words", !isIn && "text-muted")}>{personName(p)}</span>
                      {splitType === "exact" ? (
                        <AmountInput {...field} label={`${p.name} exact`} onChange={setValue} fmt={unit.fmt} decimals={decimals} suffix={suffix} wrapperClassName="w-32 shrink-0" />
                      ) : (
                        <div className="relative w-24 shrink-0">
                          <Input {...field} inputMode="decimal" onChange={(e) => setValue(e.target.value)} aria-label={`${p.name} ${splitType}`} />
                          {suffix}
                        </div>
                      )}
                    </>
                  )}
                  {amountCents !== undefined && (
                    <span className={cx("w-16 shrink-0 text-right text-xs tabular sm:w-20 sm:text-sm", isIn ? "" : "text-muted")}>
                      {share !== undefined && isIn ? fmt(share) : "—"}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {(splitType === "exact" || splitType === "percent") && (
            <ShareRest
              type={splitType}
              total={exactTotal}
              unit={unit}
              // Chosen people are the ones ticked under "Equally", plus anyone who has something next to them.
              entries={people
                .filter((p) => selected.has(p.id) || values[p.id]?.trim())
                .map((p) => ({ member_id: p.id, value: values[p.id]?.trim() ? entryValue(values[p.id], splitType, decimals) : null }))}
              onShare={(shared) => onChange((d) => ({ ...d, values: { ...d.values, ...shared } }))}
            />
          )}
          {byItem && unused.length > 0 && (
            <p className="mt-2 text-xs text-muted">
              This way of splitting leaves out your {joinNames(unused)}: {unused.length === 1 && !usedItems(draft.bill)[1] ? "it isn't" : "they aren't"} saved.
              {!byItem.refused && " Choose By item to go back."}
            </p>
          )}
        </>
      ) : byItem?.refused ? (
        <ErrorText>{byItem.refused} Choose another way to split it. Until you close this, what you entered stays here in case you change it back.</ErrorText>
      ) : (
        <BillEditor people={people} draft={draft.bill} onChange={changeBill} notice={byItem?.notice} unit={unit} converted={paid && total} />
      )}
    </div>
  );
}

/** Shares out what's left, where a number is typed for each person. */
export function ShareRest({
  type,
  total,
  unit,
  entries,
  onShare,
}: {
  type: "exact" | "percent";
  /** The whole amount in `unit`, NaN while it can't be read. */
  total: number;
  unit: Unit;
  entries: Parameters<typeof splitRemaining>[2];
  /** Gets the new text of the fields that change. */
  onShare: (shared: Record<string, string>) => void;
}) {
  const { member } = useGroup();
  const { fmt, decimals } = unit;
  const area = useRef<HTMLDivElement>(null);
  const rest = splitRemaining(type, total, entries, decimals);
  const allShared = rest.ok && rest.left === 0;

  function share(to: Map<string, number>) {
    onShare(Object.fromEntries([...to].map(([id, value]) => [id, type === "exact" ? value.toFixed(decimals) : String(value)])));
    // The button disappears now that nothing is left. This keeps keyboards and screen readers in the same place.
    area.current?.focus();
  }

  function label(left: number, to: string[]) {
    const amount = type === "exact" ? fmt(Math.round(left * 10 ** decimals)) : `${left}%`;
    return to.length === 1 ? `Give the remaining ${amount} to ${member(to[0])?.name}` : `Split the remaining ${amount} between ${to.length} people`;
  }

  return (
    <div ref={area} tabIndex={-1} className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 outline-none", !allShared && "mt-2")}>
      {allShared ? (
        <span className="sr-only">Nothing is left to split.</span>
      ) : (
        <>
          <Button type="button" size="sm" disabled={!rest.ok} onClick={() => rest.ok && share(rest.values)}>
            {rest.ok ? label(rest.left, [...rest.values.keys()]) : "Split the remaining amount"}
          </Button>
          {!rest.ok && <span className="text-xs text-muted">{rest.error}</span>}
        </>
      )}
    </div>
  );
}
