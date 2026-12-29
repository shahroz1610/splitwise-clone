"use client";

import { Check, Plus, Trash2, Users } from "lucide-react";
import { type KeyboardEvent, memo, type ReactNode, useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { billTotal, itemLabel, MAX_ITEM_NAME, MAX_ITEMS, splitBill } from "@/lib/bill";
import { readAmount } from "@/lib/calculator";
import { type Unit, unitToInput } from "@/lib/currency";
import { centsToInput, formatMoney } from "@/lib/money";
import { isVisible } from "@/lib/text";
import type { Bill, Member, Scan } from "@/lib/types";
import { AmountInput, suffixClass } from "./AmountInput";
import { personName, useGroup } from "./store";
import { Avatar, Button, cx, IconButton, Input, useLocked } from "./ui";

interface ItemDraft {
  /** Tells it apart from the others in the list, also while it has no id. */
  key: string;
  id: string | null;
  name: string;
  amount: string;
  people: ReadonlySet<string>;
}

/** A bill while it's being filled in. */
export interface BillDraft {
  items: ItemDraft[];
  tax: string;
  tip: string;
  discount: string;
}

const EXTRAS = [
  { id: "tax", label: "Tax" },
  { id: "tip", label: "Tip" },
  { id: "discount", label: "Discount" },
] as const;

let made = 0;
const newKey = () => `item-${made++}`;
const blankItem = (): ItemDraft => ({ key: newKey(), id: null, name: "", amount: "", people: new Set() });

/** Open a bill that was saved earlier, or start a new one. `unit` is what it's in, if that isn't the group's currency. */
export function draftBill(bill?: Bill, unit?: Unit): BillDraft {
  const text = (amount: number) => (unit ? unitToInput(amount, unit) : centsToInput(amount));
  const typed = (amount = 0) => (amount ? text(amount) : "");
  return {
    items: bill?.items.map((i) => ({ key: newKey(), id: i.id, name: i.name, amount: text(i.amount_cents), people: new Set(i.member_ids) })) ?? [blankItem()],
    tax: typed(bill?.tax_cents),
    tip: typed(bill?.tip_cents),
    discount: typed(bill?.discount_cents),
  };
}

/** Put what was read from a receipt on a bill, in place of what's there or added to it. */
export function fillBill(draft: BillDraft, scan: Scan, add: boolean, unit: Unit): BillDraft {
  const typed = (amount: number | null) => (amount ? unitToInput(amount, unit) : "");
  // As a sum, so that what was there can still be seen.
  const extra = (before: string, cents: number) => (add && before.trim() ? [before.trim(), typed(cents)].filter(Boolean).join(" + ") : typed(cents));
  return {
    items: [...(add ? usedItems(draft) : []), ...scan.items.map((i) => ({ ...blankItem(), name: i.name, amount: typed(i.amount_cents) }))],
    tax: extra(draft.tax, scan.tax_cents),
    tip: extra(draft.tip, scan.tip_cents),
    discount: extra(draft.discount, scan.discount_cents),
  };
}

/** The items without the empty ones at the end, which are only there to be filled in. */
export function usedItems({ items }: BillDraft): ItemDraft[] {
  return items.slice(0, items.findLastIndex((i) => i.name.trim() || i.amount.trim() || i.people.size) + 1);
}

/** What's filled in, in words: "2 items", "tip". */
export function onBill(draft: BillDraft): string[] {
  const items = usedItems(draft).length;
  return [...(items ? [items === 1 ? "item" : `${items} items`] : []), ...EXTRAS.filter(({ id }) => centsOf(draft[id]) !== 0).map(({ id }) => id)];
}

const centsOf = (text: string, decimals?: number) => (text.trim() ? readAmount(text, decimals).cents : 0);

/** What's typed as a bill, in `unit`: amounts are 0 when blank, and NaN when they can't be read. */
export function readBill(draft: BillDraft, { decimals }: Unit): Bill {
  return {
    items: usedItems(draft).map((i) => ({ id: i.id, name: i.name.trim(), amount_cents: centsOf(i.amount, decimals), member_ids: [...i.people] })),
    tax_cents: centsOf(draft.tax, decimals),
    tip_cents: centsOf(draft.tip, decimals),
    discount_cents: centsOf(draft.discount, decimals),
  };
}

/** What to say about the first amount on it that can't be read. */
export function unclearBill(draft: BillDraft, { decimals }: Unit): string | undefined {
  return [...usedItems(draft).map((i, n) => [itemLabel(i.name, n), i.amount]), ...EXTRAS.map((e) => [e.label, draft[e.id]])]
    .filter(([, text]) => Number.isNaN(centsOf(text, decimals)))
    .map(([what, text]) => `${what}: ${readAmount(text, decimals).error ?? `“${text.trim()}” isn't an amount.`}`)[0];
}

/** Go to what has to be corrected or filled in before a bill can be saved: first what can't be read, then what's missing on an item. */
export function goToProblem(split: HTMLElement, { items }: Bill) {
  const n = items.findIndex((i) => !isVisible(i.name) || !(i.amount_cents > 0) || !i.member_ids.length);
  const row = split.querySelectorAll('[aria-label="Items"] > li')[items.length ? n : 0];
  const [name, amount] = row?.querySelectorAll("input") ?? [];
  const missing = !items[n] || !isVisible(items[n].name) ? name : items[n].amount_cents > 0 ? row.querySelector("fieldset button") : amount;
  // With nothing wrong on the items, the discount is too much.
  const problem = split.querySelector("[aria-invalid=true]") ?? missing ?? split.querySelector('[aria-label="Discount"]');
  (problem as HTMLElement | null)?.focus();
}

/** What's on a bill, who had what, and what that comes to for each person. */
export function BillEditor({
  people,
  draft,
  onChange,
  notice,
  unit,
  converted,
}: {
  people: Member[];
  draft: BillDraft;
  /** Has to stay the same function, or every item is drawn again with each key. */
  onChange: (change: (d: BillDraft) => BillDraft) => void;
  /** Shown next to the total, which stays in sight. */
  notice?: ReactNode;
  /** What's on the bill is in this. */
  unit: Unit;
  /** What it comes to in the group's currency, if it's in another one. NaN if that isn't clear yet. */
  converted?: number;
}) {
  const own = useGroup().state!.settings.currency;
  const list = useRef<HTMLUListElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { items } = draft;
  const full = items.length >= MAX_ITEMS;
  const bill = readBill(draft, unit);
  const total = billTotal(bill);
  // Names don't matter for the preview, and may well come last.
  const split = splitBill({ ...bill, items: bill.items.map((i, n) => ({ ...i, name: isVisible(i.name) ? i.name : `Item ${n + 1}` })) }, converted || undefined);
  const preview = split.ok && converted !== undefined && !(converted > 0) ? { ok: false as const, error: "Enter the exchange rate." } : split;
  const shareOf = new Map(preview.ok ? preview.shares.map((s) => [s.member_id, s.share_cents]) : []);
  const former = people.filter((p) => p.archived && items.some((i) => i.people.has(p.id)));
  const nobodys = bill.items.reduce((a, i) => a + (i.member_ids.length || !(i.amount_cents > 0) ? 0 : i.amount_cents), 0);

  const change = useCallback(
    (key: string, changes: Partial<ItemDraft>) => onChange((d) => ({ ...d, items: d.items.map((i) => (i.key === key ? { ...i, ...changes } : i)) })),
    [onChange],
  );

  const used = usedItems(draft);
  /** Whoever is on every item. */
  const onAll = new Set(people.map((p) => p.id).filter((id) => used.every((i) => i.people.has(id))));

  /** Put people on every item or take them off, and leave the others on each as they are. */
  function changeAll(chosen: ReadonlySet<string>) {
    onChange((d) => {
      const last = usedItems(d).length;
      const change = (on: ReadonlySet<string>) => new Set([...[...on].filter((id) => chosen.has(id) || !onAll.has(id)), ...[...chosen].filter((id) => !onAll.has(id))]);
      return { ...d, items: d.items.map((i, n) => (n < last ? { ...i, people: change(i.people) } : i)) };
    });
  }

  /** Its name, or what's typed for it. */
  const focusItem = useCallback((index: number, field: 0 | 1 = 0) => list.current?.children[index]?.querySelectorAll("input")[field]?.focus(), []);

  // Both change the page before moving the focus: phones only keep the keyboard open if that happens during the tap.
  const add = useCallback(() => {
    if (full) return;
    flushSync(() => onChange((d) => ({ ...d, items: [...d.items, blankItem()] })));
    focusItem(list.current!.children.length - 1);
  }, [full, onChange, focusItem]);

  const remove = useCallback(
    (key: string, index: number) => {
      flushSync(() => onChange((d) => ({ ...d, items: d.items.filter((i) => i.key !== key) })));
      if (index < list.current!.children.length) focusItem(index);
      else addButton.current?.focus();
    },
    [onChange, focusItem],
  );

  return (
    <div className="mt-3 space-y-4">
      {used.length > 1 && (
        <div className="space-y-1.5 rounded-control bg-subtle px-3 pt-2.5 pb-1.5">
          <p className="text-small text-muted">Tap who had all of it, then change single items below.</p>
          <Faces label="Who had all of it" people={people} chosen={onAll} onChange={changeAll} />
        </div>
      )}
      <ul ref={list} aria-label="Items" className={cx("divide-y-2 divide-rule", items.length === 0 && "hidden")}>
        {items.map((item, n) => (
          <ItemRow
            key={item.key}
            item={item}
            index={n}
            isLast={n === items.length - 1}
            people={people}
            unit={unit}
            change={change}
            focusItem={focusItem}
            add={add}
            remove={remove}
          />
        ))}
      </ul>
      <Button ref={addButton} type="button" onClick={add} disabled={full} className="w-full">
        <Plus size={18} aria-hidden /> {full ? `${MAX_ITEMS} items is the most there can be` : "Add item"}
      </Button>
      {former.length > 0 && <p className="text-small text-muted">No longer in the group: {former.map((p) => p.name).join(", ")}.</p>}

      <div className="space-y-2">
        {EXTRAS.map(({ id, label }) => {
          const unclear = Number.isNaN(centsOf(draft[id], unit.decimals));
          return (
            <div key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="flex-1">
                {label} <span className="text-small text-muted">(optional)</span>
              </span>
              <AmountInput
                label={label}
                value={draft[id]}
                onChange={(value) => onChange((d) => ({ ...d, [id]: value }))}
                onKeyDown={(e) => onEnter(e, () => focusNext(e.currentTarget))}
                enterKeyHint="next"
                fmt={unit.fmt}
                decimals={unit.decimals}
                suffix={<span className={suffixClass}>{unit.currency}</span>}
                placeholder="0"
                className={cx("h-11 pr-12 text-right tabular", unclear && "border-alert text-alert")}
                wrapperClassName="w-34 shrink-0"
                aria-invalid={unclear}
              />
            </div>
          );
        })}
      </div>

      {/* Above the error at the end of the form, if there is one. */}
      <div className="sticky bottom-(--under-total) z-10 -mx-5 space-y-1 border-y-2 border-rule bg-surface px-5 py-2.5">
        <p className="flex items-baseline justify-between font-semibold">
          Total <span className="text-section font-semibold tabular">{Number.isNaN(total) ? "—" : unit.fmt(total)}</span>
        </p>
        {notice || (nobodys > 0 && <p className="text-small font-medium text-alert">{unit.fmt(nobodys)} has nobody on it yet.</p>)}
      </div>

      {preview.ok ? (
        <div>
          <p className="mb-2 text-sm font-semibold">What each person owes</p>
          <ul aria-label="What each person owes" className="space-y-2">
            {people
              .filter((p) => shareOf.has(p.id))
              .map((p) => (
                <li key={p.id} className="flex items-center gap-3">
                  <Avatar member={p} size={28} />
                  <span className="min-w-0 flex-1 break-words">{personName(p)}</span>
                  <span className="tabular">{formatMoney(shareOf.get(p.id)!, own)}</span>
                </li>
              ))}
          </ul>
        </div>
      ) : (
        <p className="text-small text-muted">To see what each person owes: {preview.error}</p>
      )}
    </div>
  );
}

/** Enter goes to the next field, and after the last item there's a new one. It would send the form otherwise. */
function onEnter(e: KeyboardEvent, next: () => void) {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
  e.preventDefault();
  next();
}

/** Go to the next field of the form that can be seen, past any buttons. */
function focusNext(field: HTMLInputElement) {
  const fields = [...field.form!.elements].filter((el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement);
  fields
    .slice(fields.indexOf(field) + 1)
    .find((el) => el.getClientRects().length > 0)
    ?.focus();
}

/** One item. With many of them and many people there's a lot to draw, so it only happens for the ones that change. */
const ItemRow = memo(function ItemRow({
  item,
  index,
  isLast,
  people,
  unit,
  change,
  focusItem,
  add,
  remove,
}: {
  item: ItemDraft;
  index: number;
  isLast: boolean;
  people: Member[];
  unit: Unit;
  change: (key: string, changes: Partial<ItemDraft>) => void;
  focusItem: (index: number, field?: 0 | 1) => void;
  add: () => void;
  remove: (key: string, index: number) => void;
}) {
  const unclear = Number.isNaN(centsOf(item.amount, unit.decimals));
  return (
    <li className="space-y-2 py-4 last:pb-1">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={item.name}
          onChange={(e) => change(item.key, { name: e.target.value })}
          onKeyDown={(e) => onEnter(e, () => focusItem(index, 1))}
          enterKeyHint="next"
          maxLength={MAX_ITEM_NAME}
          aria-label={`Item ${index + 1} name`}
          placeholder={`Item ${index + 1}`}
          className="min-w-0 flex-1"
        />
        <AmountInput
          label={`Item ${index + 1} amount`}
          value={item.amount}
          onChange={(amount) => change(item.key, { amount })}
          onKeyDown={(e) => onEnter(e, () => (isLast ? add() : focusItem(index + 1)))}
          enterKeyHint="next"
          fmt={unit.fmt}
          decimals={unit.decimals}
          placeholder="0.00"
          className={cx("text-right tabular", unclear && "border-alert text-alert")}
          wrapperClassName="w-24 shrink-0"
          aria-invalid={unclear}
        />
        <IconButton label={`Remove ${itemLabel(item.name, index)}`} onClick={() => remove(item.key, index)} className="-mx-1.5">
          <Trash2 size={18} />
        </IconButton>
      </div>
      <Faces label={`Who had ${itemLabel(item.name, index)}`} people={people} chosen={item.people} onChange={(chosen) => change(item.key, { people: chosen })} />
    </li>
  );
});

/** People to tap, and everyone at once. */
function Faces({ label, people, chosen, onChange }: { label: string; people: Member[]; chosen: ReadonlySet<string>; onChange: (chosen: ReadonlySet<string>) => void }) {
  // Whoever left can be on something they had, but isn't put on it along with the others.
  const active = people.filter((p) => !p.archived).map((p) => p.id);
  const all = active.every((id) => chosen.has(id));

  function toggle(ids: string[], on: boolean) {
    onChange(new Set(on ? [...chosen, ...ids] : [...chosen].filter((id) => !ids.includes(id))));
  }

  return (
    <fieldset className="-mx-1 flex min-w-0 flex-wrap gap-y-1">
      <legend className="sr-only">{label}</legend>
      {active.length > 1 && (
        <Face name="Everyone" label="Everyone" on={all} onClick={() => toggle(active, !all)} className="w-14">
          <span className="flex h-8 w-8 items-center justify-center rounded-full border border-field bg-surface">
            <Users size={16} aria-hidden />
          </span>
        </Face>
      )}
      {people.map((p) => {
        const on = chosen.has(p.id);
        return (
          <Face key={p.id} name={p.name} label={personName(p)} on={on} onClick={() => toggle([p.id], !on)}>
            <Avatar member={p} />
          </Face>
        );
      })}
    </fieldset>
  );
}

function Face({
  name,
  label,
  on,
  onClick,
  className = "w-12",
  children,
}: {
  name: string;
  label: string;
  on: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  const locked = useLocked();
  return (
    <button
      type="button"
      disabled={locked}
      onClick={onClick}
      aria-pressed={on}
      aria-label={label}
      title={label}
      className={cx("flex touch-manipulation flex-col items-center gap-1.5 rounded-control py-1 hover:bg-fg/5", className)}
    >
      <span className="relative flex">
        {children}
        {/* An empty one says that they can be added. */}
        <span
          className={cx(
            "absolute -right-1.5 -bottom-1 flex h-4.5 w-4.5 items-center justify-center rounded-full border",
            on ? "border-accent bg-accent text-accent-fg" : "border-field bg-surface",
          )}
        >
          {on && <Check size={12} strokeWidth={3.5} aria-hidden />}
        </span>
      </span>
      <span className={cx("max-w-full truncate text-xs tracking-tight", on ? "font-semibold" : "text-muted")}>{name}</span>
    </button>
  );
}
