"use client";

import { Repeat } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { balanceChange } from "@/lib/balances";
import { categoryIcon } from "@/lib/categories";
import { formatOriginal } from "@/lib/currency";
import { hasAgreedToLeave } from "@/lib/leave";
import { joinNames } from "@/lib/names";
import { ApiError, NoAnswer, request, useLatest } from "@/lib/request";
import { frequencyLabel } from "@/lib/schedules";
import type { Bill, Expense, SavedBill } from "@/lib/types";
import { Comments } from "./Comments";
import { DELETED, DetailButtons, LeadAmount, SAID_DELETED, Section } from "./Details";
import { PaidBack } from "./PaymentParts";
import { ExpensePhotos } from "./Photos";
import { PickLink } from "./PickLink";
import { IconTile } from "./Schedules";
import { useGroup } from "./store";
import { Avatar, Button, ErrorText, formatDate, Modal, Money, Skeleton } from "./ui";

const NOT_LOADED = "Couldn't load the items.";
const NEEDS_CONNECTION = `${NOT_LOADED} There's no connection.`;

/** The bill of an expense that's split by item, once it's loaded, in the currency it was paid in. If the expense has been changed since it was, its details go on with the new version. */
function useBill(expense: Expense) {
  const { groupId, state, loadError, reload } = useGroup();
  const [bill, setBill] = useState<SavedBill | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Whether the items are of another version than this, and the group has been loaded again because of it, or that failed. */
  const [changed, setChanged] = useState(false);
  const { id, updated_at } = expense;
  const itemized = expense.split_type === "itemized";

  const start = useLatest();
  const load = useCallback(async () => {
    if (!itemized) return;
    const isLatest = start();
    setError(null);
    setChanged(false);
    try {
      // Not `api`, for the same reason as with comments.
      const saved = await request<SavedBill>("GET", `/api/groups/${groupId}/expenses/${id}/bill`);
      if (!isLatest()) return;
      const isSame = saved.updated_at === updated_at;
      setBill(isSame ? saved : null);
      if (isSame) return;
      await reload();
      if (isLatest()) setChanged(true);
    } catch (err) {
      if (!isLatest()) return;
      setError(err instanceof ApiError && err.status === 404 ? DELETED : err instanceof NoAnswer ? NEEDS_CONNECTION : NOT_LOADED);
    }
  }, [groupId, id, itemized, updated_at, reload, start]);
  useEffect(() => {
    load();
  }, [load]);

  // The latest version comes with that, and then its bill is loaded.
  const latest = state!.expenses.find((e) => e.id === id);
  // Another reload can take over from the one above, so this goes by how the last one went.
  const notReloaded = changed && (!latest ? DELETED : loadError ? NOT_LOADED : null);
  // While a newer version is loading, the items here are still the old ones.
  return { bill: bill?.updated_at === updated_at ? (bill.original ?? bill) : null, error: error ?? (notReloaded || null), load };
}

/** What's on a bill and who had it. */
function BillItems({ bill, fmt }: { bill: Bill; fmt: (amount: number) => string }) {
  const { state, meId } = useGroup();
  // In the order of the group, but you first.
  const names = (ids: string[]) => [...(ids.includes(meId!) ? ["You"] : []), ...state!.members.filter((m) => m.id !== meId && ids.includes(m.id)).map((m) => m.name)];
  const extras = [
    ["Tax", bill.tax_cents],
    ["Tip", bill.tip_cents],
    ["Discount", -bill.discount_cents],
  ] as const;
  return (
    <ul className="mt-2 space-y-2.5">
      {bill.items.map((i) => (
        <li key={i.id} className="flex justify-between gap-3">
          <span className="min-w-0">
            <span className="block break-words">{i.name}</span>
            <span className="block text-small break-words text-muted">{joinNames(names(i.member_ids))}</span>
          </span>
          <span className="shrink-0 font-semibold tabular">{fmt(i.amount_cents)}</span>
        </li>
      ))}
      {extras.map(
        ([label, cents]) =>
          cents !== 0 && (
            <li key={label} className="flex justify-between gap-3 text-muted">
              {label} <span className="tabular">{fmt(cents)}</span>
            </li>
          ),
      )}
    </ul>
  );
}

function LoadingItems() {
  return (
    <div role="status" aria-label="Loading" className="mt-3 space-y-4">
      {["w-32", "w-24", "w-36"].map((width) => (
        <div key={width} className="flex justify-between gap-3">
          <div className="space-y-1.5">
            <Skeleton className={`h-4 ${width}`} />
            <Skeleton className="h-3 w-16" />
          </div>
          <Skeleton className="h-4 w-14" />
        </div>
      ))}
    </div>
  );
}

/** What an expense does to the balance of whoever is looking, in the same words as in the list. */
function Meaning({ expense }: { expense: Expense }) {
  const { meId } = useGroup();
  if (!meId) return null;
  const change = balanceChange(expense, meId);
  const income = expense.kind === "income";
  if (change === 0) {
    const paid = expense.payers.some((p) => p.member_id === meId);
    return <p className="mt-5 text-section">{!paid ? "You're not part of this" : expense.payers.length > 1 ? "You're even" : "Just you"}</p>;
  }
  const words = change > 0 ? (income ? "You're owed" : "You lent") : income ? "You owe" : "You borrowed";
  return (
    <div className="mt-5">
      <p className="mb-1 font-semibold">{words} </p>
      <LeadAmount cents={Math.abs(change)} className={change > 0 ? "text-owed" : "text-owe"} />
    </div>
  );
}

/** Someone's part of an expense. `detail` is how that was entered. */
function Part({ id, cents, detail }: { id: string; cents: number; detail?: ReactNode }) {
  const { member, meId, fmt } = useGroup();
  return (
    <li className="flex items-center gap-3 py-1.5">
      <Avatar member={member(id)} size={32} />
      <span className="min-w-0 flex-1 break-words">{id === meId ? "You" : member(id)?.name}</span>{" "}
      <span className="shrink-0 text-right">
        <span className="font-semibold tabular">{fmt(cents)}</span> {detail && <span className="block text-small text-muted tabular">{detail}</span>}
      </span>
    </li>
  );
}

export function ExpenseDetail({ expense: opened, onClose }: { expense: Expense; onClose: () => void }) {
  const { state, asOf, category, fmt, api, setDialog, question, say } = useGroup();
  const current = state!.expenses.find((e) => e.id === opened.id);
  /** As it is now: what was opened may be from before someone changed it. */
  const expense = current ?? opened;
  const deleted = !current && !asOf;
  const schedule = state!.schedules.find((s) => s.id === expense.schedule_id);
  const income = expense.kind === "income";
  const itemized = expense.split_type === "itemized";
  const { original } = expense;
  /** A part of it as it was entered, if that was in another currency. */
  const entered = (amount?: number) => original && amount !== undefined && formatOriginal({ ...original, amount });
  const { bill, error: billError, load: loadBill } = useBill(expense);
  const cat = category(expense.category);

  useEffect(() => {
    // Browsers ask this in their own words.
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!hasAgreedToLeave() && question()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [question]);

  async function remove() {
    await api("DELETE", `/expenses/${expense.id}`);
    say(SAID_DELETED);
    onClose();
  }

  const splitLabel = { equal: "split equally", exact: "split by exact amounts", percent: "split by percentage", shares: "split by shares", itemized: "split by item" }[
    expense.split_type
  ];
  const howMuch = ({ input_value: value, original_amount }: Expense["splits"][number]) =>
    expense.split_type === "percent" ? `${value}%` : expense.split_type === "shares" ? `${value} ${value === 1 ? "share" : "shares"}` : entered(original_amount);
  const day = { dateStyle: "medium" } as Intl.DateTimeFormatOptions;

  return (
    <Modal
      open
      // Not onClose: a comment or a photo may not be sent yet, and this asks.
      onClose={() => setDialog(null)}
      title={income ? "Money back" : "Expense details"}
      footer={
        <DetailButtons
          question={`Delete this ${income ? "entry" : "expense"}?`}
          deleted={deleted}
          onEdit={() => setDialog({ kind: "expense", expense, bill: bill ?? undefined })}
          cannotEdit={itemized && !bill}
          remove={remove}
        />
      }
    >
      {deleted && !billError && (
        <div className="mb-4">
          <ErrorText>{DELETED}</ErrorText>
        </div>
      )}
      <div className="flex items-start gap-3">
        <IconTile icon={categoryIcon(cat.icon)} color={cat.color} large />
        <div className="min-w-0">
          <p className="text-section break-words">{expense.description}</p>
          <p className="mt-0.5 text-[1.375rem] leading-tight font-semibold">
            <Money cents={expense.amount_cents} />
          </p>
          {original && (
            <p className="mt-1 text-small text-muted">
              <span className="font-semibold text-fg tabular">{formatOriginal(original)}</span> at 1 {original.currency} = {original.rate} {state!.settings.currency}
              {original.rate_date && `, entered as the rate for ${formatDate(original.rate_date)}`}
            </p>
          )}
          <p className="mt-1 text-small text-muted">
            {cat.label} · {formatDate(expense.expense_date)} · {splitLabel}
          </p>
        </div>
      </div>

      <Meaning expense={expense} />

      <Section title={income ? "Received by" : "Paid by"}>
        <ul className="mt-1.5">
          {expense.payers.map((p) => (
            <Part key={p.member_id} id={p.member_id} cents={p.paid_cents} detail={expense.payers.length > 1 && entered(p.original_amount)} />
          ))}
        </ul>
        <h3 className="mt-4 text-section">{income ? "Each person gets" : "Each person's share"}</h3>
        <ul className="mt-1.5">
          {expense.splits.map((s) => (
            <Part key={s.member_id} id={s.member_id} cents={s.share_cents} detail={howMuch(s)} />
          ))}
        </ul>
      </Section>

      {current && <PaidBack expense={current} />}

      {itemized && (
        <Section title="Items">
          {bill ? (
            <BillItems bill={bill} fmt={original ? (amount) => formatOriginal({ ...original, amount }) : fmt} />
          ) : billError ? (
            <div className="mt-3 space-y-3">
              <ErrorText>{billError}</ErrorText>
              <Button onClick={loadBill}>Try again</Button>
            </div>
          ) : (
            <LoadingItems />
          )}
        </Section>
      )}
      {itemized && bill && !deleted && <PickLink expense={expense} bill={bill} onOutdated={loadBill} />}

      {expense.notes && (
        <Section title="Notes">
          <p className="mt-1.5 break-words whitespace-pre-wrap">{expense.notes}</p>
        </Section>
      )}
      <ExpensePhotos expenseId={expense.id} description={expense.description} />
      <Comments expenseId={expense.id} />

      <div className="-mx-5 mt-5 space-y-2 border-t-2 border-rule px-5 pt-4 text-small text-muted">
        {expense.schedule_id && (
          <p className="flex items-start gap-2">
            <Repeat size={16} className="mt-px shrink-0" aria-hidden />
            <span>
              Added automatically{schedule && !schedule.ended ? `: ${frequencyLabel(schedule.frequency).toLowerCase()}` : ", by a repeating expense"}. Changing or deleting it here
              is only about this one.
            </span>
          </p>
        )}
        <p>
          Added {formatDate(expense.created_at, day)}
          {expense.updated_at !== expense.created_at && ` · edited ${formatDate(expense.updated_at, day)}`}
        </p>
      </div>
    </Modal>
  );
}
