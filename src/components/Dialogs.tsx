"use client";

import { ArrowRight, Pencil, Repeat, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { categoryIcon } from "@/lib/categories";
import { formatOriginal } from "@/lib/currency";
import { centsToInput } from "@/lib/money";
import { joinNames } from "@/lib/names";
import { openExpenses, owedAtMost, spread } from "@/lib/payback";
import { dropDraft, dropDraftsTo, keepDraft, onDraftDropped } from "@/lib/payment-draft";
import { ApiError, NoAnswer, request, useLatest } from "@/lib/request";
import { frequencyLabel } from "@/lib/schedules";
import type { Bill, Expense, Payment, SavedBill } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { Comments } from "./Comments";
import { ExpenseForm } from "./ExpenseForm";
import { ExpensePicker, PaidBack } from "./PaymentParts";
import { ExpensePhotos } from "./Photos";
import { PickLink } from "./PickLink";
import { personName, type SettlePrefill, useGroup, usePeople } from "./store";
import { PayWithUpi } from "./Upi";
import { Avatar, Button, ErrorText, Field, formatDate, Input, Modal, Select, today } from "./ui";

export function Dialogs() {
  const { dialog, dialogId, changeDialog } = useGroup();
  // Saving can finish long after this was closed. Then whatever was opened since stays open.
  const close = useCallback(() => changeDialog(dialogId, null), [changeDialog, dialogId]);
  if (!dialog) return null;
  // The key makes each opening start afresh. Otherwise what's typed in one form could end up in, and change, what the next one is about.
  switch (dialog.kind) {
    case "expense":
      return <ExpenseForm key={dialogId} expense={dialog.expense} bill={dialog.bill} picks={dialog.picks} onClose={close} />;
    case "waiting":
      return <ExpenseForm key={dialogId} expense={null} waiting={dialog.waiting} onClose={close} />;
    case "schedule":
      return <ExpenseForm key={dialogId} expense={null} schedule={dialog.schedule} onClose={close} />;
    case "expense-detail":
      return <ExpenseDetail key={dialogId} expense={dialog.expense} onClose={close} />;
    case "settle":
      return <PaymentForm key={dialogId} payment={null} prefill={dialog.prefill} onClose={close} />;
    case "payment": {
      const { payment } = dialog;
      return <PaymentForm key={dialogId} payment={payment} prefill={{ from: payment.from_member, to: payment.to_member, amount: payment.amount_cents }} onClose={close} />;
    }
  }
}

const NONE: ReadonlySet<string> = new Set();

/** Have a notice or an error be seen when it appears, wherever someone had scrolled to. */
const scrollTo = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** What scrolls in the dialog that this is in. */
const scrollerOf = (el: HTMLElement) => el.closest<HTMLElement>(".overflow-y-auto")!;

/** Put the list back to where it was on the screen, after a tick changed what's around it: by scrolling, or else with a shorter form or some empty space. */
function putBack(list: HTMLElement, top: number) {
  const scroller = scrollerOf(list);
  const moved = () => list.getBoundingClientRect().top - top;
  let [above, below] = [0, 0];
  list.style.margin = "0";
  scroller.style.maxHeight = "";
  // In a few steps, because a form in the middle of the screen moves by only half of what's added.
  for (let i = 0; i < 12; i++) {
    scroller.scrollTop += moved();
    const rest = moved();
    if (Math.abs(rest) < 1) return;
    if (rest > 0) below += rest;
    else if (scroller.scrollHeight > scroller.clientHeight) above -= rest;
    // On a phone it stands on the bottom edge, so what's added below the list pushes that up.
    else scroller.style.maxHeight = `${scroller.clientHeight + rest}px`;
    list.style.margin = `${above}px 0 ${below}px`;
  }
}

/** Payments recorded from this page. The next form may be open before the group has been loaded again with them. */
const recordedHere = new Set<string>();

function PaymentForm({ payment, prefill, onClose }: { payment: Payment | null; prefill: SettlePrefill; onClose: () => void }) {
  const { draft } = prefill;
  const { groupId, activeMembers, meId, api, debts, member, fmt, state, reload } = useGroup();
  const people = usePeople([prefill.from, prefill.to]);
  const [from, setFrom] = useState(prefill.from ?? meId ?? activeMembers[0]?.id ?? "");
  const [to, setTo] = useState(prefill.to ?? activeMembers.find((m) => m.id !== (prefill.from ?? meId))?.id ?? meId ?? "");
  /** The amount someone entered, now or when the payment was saved. Null as long as it's only a suggestion. */
  const [typed, setTyped] = useState(draft ? draft.typed : payment ? centsToInput(payment.amount_cents) : null);
  const pair = `${from}>${to}`;
  /** Ids of the expenses it's for, by who pays whom: between other people it's about others. */
  const [ticks, setTicks] = useState<Record<string, ReadonlySet<string>>>(() => ({
    [pair]: new Set(draft?.expenses ?? (payment ? payment.parts.map((p) => p.expense_id) : prefill.expense ? [prefill.expense] : [])),
  }));
  const [toggled, setToggled] = useState(false);
  const [date, setDate] = useState(draft?.date ?? payment?.payment_date ?? today());
  const [note, setNote] = useState(draft?.note ?? payment?.note ?? "");
  /** A new object each time, so that the same one is scrolled to again. */
  const [error, setError] = useState<{ text: string } | null>(null);
  /** What the notices said when saving started. They stay like that until it's done: they'd be about this payment itself, and one that goes and comes back moves the form. */
  const [held, setHeld] = useState<{ recorded: boolean; dueChanged: boolean; dueNow: number } | null>(null);
  const saving = held !== null;
  /** Whether they went to another app to pay. From then on what's filled in here is kept, because a phone may drop the page meanwhile. */
  const [leaving, setLeaving] = useState(draft !== undefined);
  /** When the newest payment there was when this was opened was recorded. */
  const [since] = useState(
    () =>
      draft?.since ??
      state!.payments
        .map((p) => p.created_at)
        .toSorted()
        .at(-1) ??
      "",
  );

  // Suggested amount for the currently selected pair, if they have an outstanding debt. Not when editing: that debt is
  // what's left after this payment, not what the payment should have been.
  const debt = (from: string, to: string) => debts.find((d) => d.from === from && d.to === to)?.amount ?? 0;
  const suggested = payment ? 0 : debt(from, to);

  // This payment itself left out, so that what it's for now can be chosen again.
  const between = useCallback(
    (from: string, to: string) => {
      const { members, expenses, payments, settings } = state!;
      const others = payments.filter((p) => p.id !== payment?.id);
      const ids = members.map((m) => m.id);
      return {
        open: from === to ? [] : openExpenses(ids, expenses, others, from, to),
        owed: owedAtMost(ids, expenses, others, settings.simplify_debts, from, to),
      };
    },
    [state, payment],
  );
  const { open, owed } = useMemo(() => between(from, to), [between, from, to]);
  const ticked = ticks[pair] ?? NONE;
  const chosen = open.filter((o) => ticked.has(o.expense.id));
  const sum = (list: typeof open) => list.reduce((a, o) => a + o.open, 0);
  /** What's open now on the ones that are ticked, or if none is, what Balances says is owed. */
  const due = (from: string, to: string, ticked: ReadonlySet<string>) => (ticked.size ? sum(between(from, to).open.filter((o) => ticked.has(o.expense.id))) : debt(from, to));
  /** The same when someone last chose people or expenses here. */
  const [basis, setBasis] = useState(() => draft?.basis ?? due(from, to, ticked));
  // It only changes when they change something here: the group is loaded again when they come back from paying, and what they paid is what it was.
  const suggestion = (ticked.size && basis) || prefill.amount;
  const amount = typed ?? (suggestion ? centsToInput(suggestion) : "");
  const { cents, error: unclear } = readAmount(amount);
  /** Which version of it was looked at. The server refuses to replace another one, and says which it is then. */
  const [seen, setSeen] = useState(payment?.updated_at);
  /** Nothing that decides what it's for has been changed. Then that stays exactly as it was saved. */
  const asSaved = payment !== null && seen === payment.updated_at && !toggled && cents === payment.amount_cents && from === payment.from_member && to === payment.to_member;
  const parts = asSaved ? payment.parts : spread(cents, chosen);

  const payer = from === meId ? "you" : people.find((m) => m.id === from)?.name;
  const listedSum = sum(chosen.length ? chosen : open);
  /** Someone chose an amount that's really owed. Then it doesn't matter that the expenses come to more. */
  const fine = typed !== null && cents > 0 && cents <= owed.cents;
  const maybeSettled =
    listedSum > owed.cents && !fine
      ? `${fmt(listedSum)} is more than ${payer} ${from === meId ? "owe" : "owes"} ${owed.inAll ? "in all" : to === meId ? "you" : member(to)?.name}${payment ? " without this payment" : ""} (${fmt(owed.cents)}), so some of it may be settled already.`
      : null;

  /** Who to pay, if it's the viewer who pays and UPI can do it. From `people`, who are also there once they've left the group. */
  const payeeWithUpi = !payment && from === meId && to !== meId && state!.settings.currency === "INR" ? people.find((m) => m.id === to) : undefined;
  const payee = to === meId ? "you" : people.find((m) => m.id === to)?.name;

  /** Whether the same payment has been recorded since: by someone else, or by a request whose answer never got here. */
  const recordedNow =
    !payment && state!.payments.some((p) => p.created_at > since && p.from_member === from && p.to_member === to && p.amount_cents === cents && !recordedHere.has(p.id));

  const dueByNow = due(from, to, ticked);
  /** Whether someone else changed what's owed since the amount was chosen, and it isn't about that amount. */
  const dueChangedNow = !payment && !recordedNow && cents > 0 && dueByNow !== basis && dueByNow !== cents;
  const notices = held ?? { recorded: recordedNow, dueChanged: dueChangedNow, dueNow: dueByNow };
  const { recorded, dueChanged, dueNow } = notices;

  const errorBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error) scrollTo(errorBox.current);
  }, [error]);

  const form = useRef<HTMLFormElement>(null);
  const list = useRef<HTMLFieldSetElement>(null);
  /** Where the list was on the screen when something in it was tapped. It stays there, so that the next tap doesn't hit another expense. */
  const listTop = useRef<number | null>(null);
  const tappedAt = useRef(Number.NEGATIVE_INFINITY);
  const [, renderAgain] = useReducer((n: number) => n + 1, 0);
  /** The buttons under the amount go a moment after the tap that left it. */
  function onSymbolsGone() {
    if (performance.now() - tappedAt.current > 1000) return;
    listTop.current = list.current?.getBoundingClientRect().top ?? null;
    renderAgain();
  }
  useLayoutEffect(() => {
    if (list.current && listTop.current !== null) putBack(list.current, listTop.current);
    listTop.current = null;
  });

  const [draftId] = useState(() => draft?.id ?? `${Date.now()}-${Math.random()}`);
  const [account] = useState(state!.viewer.account);
  useEffect(() => {
    if (leaving) keepDraft({ id: draftId, account, group: groupId, from, to, typed, suggested: prefill.amount, basis, expenses: [...ticked], date, note, since });
  }, [leaving, draftId, account, groupId, from, to, typed, prefill.amount, basis, ticked, date, note, since]);
  // After signing out in another tab, nothing may be kept again here.
  useEffect(() => onDraftDropped(draftId, () => setLeaving(false)), [draftId]);
  /** Only this forgets it, and not that the form is gone: that also happens when their sign-in ended while they were paying. */
  function close() {
    dropDraft(draftId);
    onClose();
  }

  function choosePeople(from: string, to: string) {
    // Between other people it's another list, so nothing has to stay where it was. The space around the old one goes with it.
    scrollerOf(form.current!).style.maxHeight = "";
    setFrom(from);
    setTo(to);
    setBasis(due(from, to, ticks[`${from}>${to}`] ?? NONE));
  }

  function toggle(id: string) {
    listTop.current = list.current!.getBoundingClientRect().top;
    tappedAt.current = performance.now();
    const next = new Set(ticked);
    if (!next.delete(id)) next.add(id);
    setTicks({ ...ticks, [pair]: next });
    setBasis(due(from, to, next));
    setToggled(true);
    if (!typed?.trim()) setTyped(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (from === to) return setError({ text: "Choose two different people." });
    if (!(cents > 0)) return setError({ text: unclear ?? "Enter an amount greater than zero." });
    setHeld(notices);
    try {
      const { id } = await api<{ id: string }>(payment ? "PATCH" : "POST", payment ? `/payments/${payment.id}` : "/payments", {
        from_member: from,
        to_member: to,
        amount_cents: cents,
        payment_date: date,
        note: note.trim() || null,
        ...(!asSaved && { parts }),
        seen,
      });
      if (!payment) recordedHere.add(id);
      if (!payment && from === meId) dropDraftsTo(groupId, to);
      close();
    } catch (err) {
      const code = err instanceof ApiError && err.details.code;
      if (code === "changed_since") setSeen((err as ApiError).details.seen as string);
      // So that the message is about what's there to see. Without an answer, it may have been recorded.
      if (!(err instanceof ApiError) || code === "parts_changed" || code === "changed_since") await reload();
      setError({ text: err instanceof Error ? err.message : "Could not save the payment." });
    } finally {
      setHeld(null);
    }
  }

  return (
    <Modal
      open
      onClose={close}
      title={payment ? "Edit payment" : "Settle up"}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="settle-form" variant="primary" disabled={saving}>
            {saving ? "Saving…" : payment ? "Save" : recorded ? "Record payment again" : "Record payment"}
          </Button>
        </>
      }
    >
      {/* Locked while saving, so nothing typed by then is dropped. Read-only where possible, because that keeps the focus if it fails. */}
      <form ref={form} id="settle-form" onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex items-center justify-center gap-4 py-2">
          <Avatar member={people.find((m) => m.id === from)} size={48} />
          <ArrowRight className="text-muted" />
          <Avatar member={people.find((m) => m.id === to)} size={48} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Who paid">
            <Select value={from} onChange={(e) => choosePeople(e.target.value, to)} disabled={saving}>
              {people.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === meId ? `${m.name} (you)` : personName(m)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Paid to">
            <Select value={to} onChange={(e) => choosePeople(from, e.target.value)} disabled={saving}>
              {people.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === meId ? `${m.name} (you)` : personName(m)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          label={`Amount (${state?.settings.currency})`}
          hint={
            suggested ? (
              <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => setTyped(centsToInput(suggested))} disabled={saving}>
                {member(from)?.name} owes {member(to)?.name} {fmt(suggested)} — use this
              </button>
            ) : undefined
          }
        >
          <AmountInput
            label={`Amount (${state?.settings.currency})`}
            value={amount}
            onChange={setTyped}
            onSymbolsGone={onSymbolsGone}
            fmt={fmt}
            placeholder="0.00"
            className="tabular text-lg"
            autoFocus
            readOnly={saving}
          />
        </Field>
        {dueChanged && (
          <div ref={scrollTo} role="status" className="flex items-center gap-3 rounded-lg bg-subtle px-3 py-2 text-sm">
            <p className="flex-1">
              {dueNow > 0
                ? `${ticked.size ? "What's open on what you ticked" : `What ${payer} ${from === meId ? "owe" : "owes"} ${payee}`} changed from ${fmt(basis)} to ${fmt(dueNow)} after you opened this.`
                : ticked.size
                  ? "Nothing is open any more on what you ticked."
                  : `Balances no longer says that ${payer} ${from === meId ? "owe" : "owes"} ${payee} anything.`}{" "}
              The amount is still {fmt(cents)}.
            </p>
            {dueNow > 0 && (
              <Button
                type="button"
                size="sm"
                className="shrink-0"
                onClick={() => {
                  setTyped(centsToInput(dueNow));
                  setBasis(dueNow);
                }}
                disabled={saving}
              >
                Use {fmt(dueNow)}
              </Button>
            )}
          </div>
        )}
        {recorded && (
          <p ref={scrollTo} role="status" className="rounded-lg bg-subtle px-3 py-2 text-sm">
            {fmt(cents)} from {payer} to {payee} was recorded after you opened this. Only record it again if it was paid twice.
          </p>
        )}
        <ExpensePicker
          key={pair}
          ref={list}
          open={open}
          ticked={ticked}
          onToggle={toggle}
          amountCents={cents}
          parts={parts}
          gone={chosen.length < ticked.size}
          deleted={payment?.deleted_parts ?? []}
          maybeSettled={maybeSettled}
          disabled={saving}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} readOnly={saving} />
          </Field>
          <Field label="Note (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Bank transfer" readOnly={saving} />
          </Field>
        </div>
        {payeeWithUpi && <PayWithUpi key={to} to={payeeWithUpi} cents={cents} note={note} onLeaving={() => setLeaving(true)} />}
        {error && (
          <div ref={errorBox}>
            <ErrorText>{error.text}</ErrorText>
          </div>
        )}
      </form>
    </Modal>
  );
}

const DELETED = "This was deleted in the meantime.";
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
    <ul className="mt-2 space-y-2.5 text-sm">
      {bill.items.map((i) => (
        <li key={i.id} className="flex justify-between gap-3">
          <span className="min-w-0">
            <span className="block break-words">{i.name}</span>
            <span className="block text-xs break-words text-muted">{joinNames(names(i.member_ids))}</span>
          </span>
          <span className="shrink-0 tabular">{fmt(i.amount_cents)}</span>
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

function ExpenseDetail({ expense: opened, onClose }: { expense: Expense; onClose: () => void }) {
  const { state, asOf, member, category, fmt, meId, api, setDialog } = useGroup();
  const current = state!.expenses.find((e) => e.id === opened.id);
  /** As it is now: what was opened may be from before someone changed it. */
  const expense = current ?? opened;
  const deleted = !current && !asOf;
  const schedule = state!.schedules.find((s) => s.id === expense.schedule_id);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const income = expense.kind === "income";
  const itemized = expense.split_type === "itemized";
  const { original } = expense;
  /** A part of it as it was entered, if that was in another currency. */
  const entered = (amount?: number) => original && amount !== undefined && formatOriginal({ ...original, amount });
  const { bill, error: billError, load: loadBill } = useBill(expense);
  const cat = category(expense.category);
  const Icon = categoryIcon(cat.icon);

  async function remove() {
    try {
      await api("DELETE", `/expenses/${expense.id}`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete.");
    }
  }

  const splitLabel = { equal: "split equally", exact: "split by exact amounts", percent: "split by percentage", shares: "split by shares", itemized: "split by item" }[
    expense.split_type
  ];

  return (
    <Modal
      open
      onClose={onClose}
      title={income ? "Money back" : "Expense details"}
      footer={
        confirming && !deleted ? (
          <>
            <span className="mr-auto self-center text-sm text-muted">Delete this {income ? "entry" : "expense"}? You can restore it from Activity.</span>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Keep
            </Button>
            <Button variant="danger" onClick={remove}>
              Delete
            </Button>
          </>
        ) : (
          <>
            <Button variant="danger" onClick={() => setConfirming(true)} disabled={deleted}>
              <Trash2 size={15} /> Delete
            </Button>
            <Button variant="primary" onClick={() => setDialog({ kind: "expense", expense, bill: bill ?? undefined })} disabled={deleted || (itemized && !bill)}>
              <Pencil size={15} /> Edit
            </Button>
          </>
        )
      }
    >
      {deleted && !billError && (
        <div className="mb-4">
          <ErrorText>{DELETED}</ErrorText>
        </div>
      )}
      <div className="flex items-start gap-3">
        <span className="rounded-xl p-2.5" style={{ background: `${cat.color}1f`, color: cat.color }}>
          <Icon size={22} />
        </span>
        <div className="min-w-0">
          <p className="text-lg font-semibold leading-tight">{expense.description}</p>
          <p className="text-2xl font-semibold tabular">{fmt(expense.amount_cents)}</p>
          {original && (
            <p className="mt-0.5 text-sm text-muted">
              <span className="font-medium text-fg tabular">{formatOriginal(original)}</span> at 1 {original.currency} = {original.rate} {state!.settings.currency}
              {original.rate_date && `, entered as the rate for ${formatDate(original.rate_date)}`}
            </p>
          )}
          <p className="mt-1 text-xs text-muted">
            {cat.label} · {formatDate(expense.expense_date)} · {splitLabel}
          </p>
        </div>
      </div>

      <div className="mt-5 space-y-2">
        {expense.payers.map((p) => (
          <div key={p.member_id} className="flex items-center gap-2.5 text-sm">
            <Avatar member={member(p.member_id)} size={28} />
            <span>
              <b className="font-medium">{p.member_id === meId ? "You" : member(p.member_id)?.name}</b> {income ? "received" : "paid"} {fmt(p.paid_cents)}
              {expense.payers.length > 1 && original && <span className="text-xs text-muted tabular"> {entered(p.original_amount)}</span>}
            </span>
          </div>
        ))}
        <ul className="ml-3.5 space-y-2 border-l border-border pl-5">
          {expense.splits.map((s) => (
            <li key={s.member_id} className="flex items-center gap-2.5 text-sm">
              <Avatar member={member(s.member_id)} size={22} />
              <span className="flex-1">
                {s.member_id === meId ? "You" : member(s.member_id)?.name} {income ? (s.member_id === meId ? "get" : "gets") : s.member_id === meId ? "owe" : "owes"}{" "}
                <span className="tabular">{fmt(s.share_cents)}</span>
              </span>
              {s.original_amount !== undefined && <span className="text-xs text-muted tabular">{entered(s.original_amount)}</span>}
              {expense.split_type === "percent" && <span className="text-xs text-muted">{s.input_value}%</span>}
              {expense.split_type === "shares" && <span className="text-xs text-muted">{s.input_value} sh</span>}
            </li>
          ))}
        </ul>
      </div>

      {current && <PaidBack expense={current} />}

      {itemized && (
        <section className="mt-5 border-t border-border pt-4" aria-label="Items">
          <h3 className="text-[13px] font-medium text-muted">Items</h3>
          {bill ? (
            <>
              <BillItems bill={bill} fmt={original ? (amount) => formatOriginal({ ...original, amount }) : fmt} />
              {!deleted && (
                <div className="mt-4">
                  <PickLink expense={expense} bill={bill} onOutdated={loadBill} />
                </div>
              )}
            </>
          ) : billError ? (
            <div className="mt-3 space-y-2">
              <ErrorText>{billError}</ErrorText>
              <Button size="sm" onClick={loadBill}>
                Try again
              </Button>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">Loading…</p>
          )}
        </section>
      )}

      {expense.notes && <p className="mt-4 rounded-lg bg-subtle px-3 py-2 text-sm whitespace-pre-wrap">{expense.notes}</p>}
      {expense.schedule_id && (
        <p className="mt-4 flex items-center gap-1.5 text-xs text-muted">
          <Repeat size={13} aria-hidden /> Added automatically{schedule && !schedule.ended ? `: ${frequencyLabel(schedule.frequency).toLowerCase()}` : ", by a repeating expense"}.
          Changing or deleting it here is only about this one.
        </p>
      )}
      <p className="mt-4 text-xs text-muted">
        Added {formatDate(expense.created_at, { dateStyle: "medium" } as Intl.DateTimeFormatOptions)}
        {expense.updated_at !== expense.created_at && ` · edited ${formatDate(expense.updated_at, { dateStyle: "medium" } as Intl.DateTimeFormatOptions)}`}
      </p>
      <div className="mt-3">
        <ErrorText>{error}</ErrorText>
      </div>
      <ExpensePhotos expenseId={expense.id} description={expense.description} />
      <Comments expenseId={expense.id} />
    </Modal>
  );
}
