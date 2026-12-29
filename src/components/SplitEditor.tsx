"use client";

import { Check, TriangleAlert } from "lucide-react";
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { readAmount } from "@/lib/calculator";
import { convertParts, type Unit, unitOf } from "@/lib/currency";
import { parseDecimal } from "@/lib/money";
import { joinNames } from "@/lib/names";
import { computeSplits, splitRemaining } from "@/lib/splits";
import type { Bill, Member, SplitType } from "@/lib/types";
import { AmountInput, suffixClass } from "./AmountInput";
import { type BillDraft, BillEditor, draftBill, onBill, usedItems } from "./BillEditor";
import { personName, useGroup } from "./store";
import { Avatar, Button, cx, ErrorText, Input, Segmented, useLocked } from "./ui";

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

/** What's missing to the whole of an exact or percent split, in the smallest unit of the currency or in percent. Below zero it's too much, and NaN means there's nothing to say. */
export function leftToSplit(draft: SplitDraft, people: Member[], total: number, decimals: number) {
  const { type } = draft;
  if (type !== "percent" && !(type === "exact" && total > 0)) return NaN;
  const sum = draftEntries(draft, people, decimals).reduce((a, e) => a + e.value, 0);
  if (type === "exact") return total - Math.round(sum * 10 ** decimals);
  const left = 100 - sum;
  // As exact as it has to be to be saved.
  return Math.abs(left) <= 0.001 ? 0 : Math.round(left * 100) / 100 || Math.round(left * 1e6) / 1e6;
}

/** For what's said in one line about a split: "split equally between 3 people". `name` is of someone who has all of it. */
export function splitInWords(draft: SplitDraft, people: Member[], decimals: number, name: (id: string) => string) {
  const { type } = draft;
  if (type === "itemized") return "split by who had what";
  const entries = draftEntries(draft, people, decimals);
  if (entries.length === 1) return `all for ${name(entries[0].member_id)}`;
  const how = { equal: "equally", exact: "by exact amounts", percent: "by percent", shares: "by shares" }[type];
  return entries.length ? `split ${how} between ${entries.length} people` : "split between nobody yet";
}

/** Bring the items to the top of the form, and go to the first one that has no name yet. Returns whether there is one. */
export function goToItems(split: HTMLElement) {
  const scroller = split.closest<HTMLElement>(".overflow-y-auto");
  if (scroller) scroller.scrollTop += split.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
  const names = [...split.querySelectorAll('[aria-label="Items"] > li')].map((row) => row.querySelector("input")!);
  const empty = names.find((name) => !name.value.trim());
  empty?.focus();
  return Boolean(empty);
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
  const root = useRef<HTMLDivElement>(null);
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
    const change = () => {
      byItem?.onType(type);
      onChange((d) => withType(d, type, people));
    };
    if (type !== "itemized") return change();
    // Phones only open the keyboard if the focus moves during the tap.
    flushSync(change);
    goToItems(root.current!);
  }

  const left = leftToSplit(draft, people, exactTotal, decimals);

  return (
    <div ref={root}>
      <p className="mb-1.5 text-sm font-semibold">Split</p>
      {/* All five have to fit next to each other on a small phone. */}
      <Segmented
        options={tabs}
        value={splitType}
        onChange={(type) => changeType(type as SplitType)}
        className="flex w-full [&>button]:px-1 [&>button]:text-small @sm:[&>button]:px-3 @sm:[&>button]:text-sm"
      />
      {!(splitType === "itemized" && byItem?.refused) && (
        <p className="mt-2 text-small text-muted">
          {income && splitType === "exact" ? "Enter how much of it each person gets." : SPLIT_TABS.find((t) => t.id === splitType)!.hint}
        </p>
      )}

      {splitType !== "itemized" ? (
        <>
          <ul className="mt-1 divide-y-2 divide-rule">
            {people.map((p) => {
              const share = shareOf.get(p.id);
              const value = splitType === "equal" ? 0 : entryValue(values[p.id], splitType, decimals);
              const isIn = splitType === "equal" ? selected.has(p.id) : value > 0;
              // Exact amounts are in the field already, unless they're in another currency.
              const shown = isIn && share !== undefined && !(splitType === "exact" && !paid) ? fmt(share) : null;
              const field = {
                value: values[p.id] ?? "",
                placeholder: "0",
                className: cx("h-11 text-right tabular", splitType === "exact" ? "pr-12" : "pr-8", Number.isNaN(value) && "border-alert text-alert"),
                "aria-invalid": Number.isNaN(value),
              };
              const setValue = (text: string) => onChange((d) => ({ ...d, values: { ...d.values, [p.id]: text } }));
              const suffix = splitType === "percent" ? "%" : splitType === "shares" ? "sh" : unit.currency;
              return splitType === "equal" ? (
                <li key={p.id} className="relative flex min-h-13 items-center gap-3 py-1">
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
                    // All of the row can be tapped, but its name is only theirs.
                    className="flex min-h-11 min-w-0 flex-1 touch-manipulation items-center gap-3 rounded-control text-left after:absolute after:inset-0"
                  >
                    <span
                      className={cx("flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md border", isIn ? "border-accent bg-accent text-accent-fg" : "border-field")}
                    >
                      {isIn && <Check size={14} strokeWidth={3} aria-hidden />}
                    </span>
                    <Avatar member={p} />
                    <span className="min-w-0 break-words">{personName(p)}</span>
                  </button>
                  {isIn ? <span className="shrink-0 tabular">{shown}</span> : <span className="shrink-0 text-small text-muted">Not included</span>}
                </li>
              ) : (
                <li key={p.id} className="flex min-h-15 flex-wrap items-center gap-x-3 gap-y-2 py-2">
                  <Avatar member={p} />
                  <span className="min-w-0 flex-1 break-words">
                    {personName(p)}
                    {shown && <span className="block text-small text-muted tabular">{shown}</span>}
                  </span>
                  {splitType === "exact" ? (
                    <AmountInput
                      {...field}
                      label={`${p.name} exact`}
                      onChange={setValue}
                      fmt={unit.fmt}
                      decimals={decimals}
                      suffix={<span className={suffixClass}>{suffix}</span>}
                      wrapperClassName="w-34 shrink-0"
                    />
                  ) : (
                    <div className="relative w-26 shrink-0">
                      <Input {...field} inputMode="decimal" onChange={(e) => setValue(e.target.value)} aria-label={`${p.name} ${splitType}`} />
                      <span className={suffixClass}>{suffix}</span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {(splitType === "exact" || splitType === "percent") && (
            <>
              <Remaining left={left} text={splitType === "exact" ? unit.fmt(Math.abs(left)) : `${Math.abs(left)}%`} whole={splitType === "exact" ? unit.fmt(exactTotal) : "100%"} />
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
            </>
          )}
          {byItem && unused.length > 0 && (
            <p className="mt-3 text-small text-muted">
              This way of splitting leaves out your {joinNames(unused)}: {unused.length === 1 && !usedItems(draft.bill)[1] ? "it isn't" : "they aren't"} saved.
              {!byItem.refused && " Choose By item to go back."}
            </p>
          )}
        </>
      ) : byItem?.refused ? (
        <div className="mt-3">
          <ErrorText>{byItem.refused} Choose another way to split it. Until you close this, what you entered stays here in case you change it back.</ErrorText>
        </div>
      ) : (
        <BillEditor people={people} draft={draft.bill} onChange={changeBill} notice={byItem?.notice} unit={unit} converted={paid && total} />
      )}
    </div>
  );
}

/** Whether what's typed for each person adds up to the whole, and by how much it doesn't. Nothing while `left` is NaN. */
export function Remaining({ left, text, whole }: { left: number; text: string; whole: string }) {
  if (Number.isNaN(left)) return null;
  const Icon = left ? TriangleAlert : Check;
  return (
    <p className={cx("mt-2 flex items-center gap-2 text-sm font-semibold tabular", left !== 0 && "text-alert")}>
      <Icon size={17} className="shrink-0" aria-hidden />
      <span>{left ? `${text} ${left > 0 ? "left" : "over"}` : `Adds up to ${whole}`}</span>
    </p>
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
          {!rest.ok && <span className="text-small text-muted">{rest.error}</span>}
        </>
      )}
    </div>
  );
}
