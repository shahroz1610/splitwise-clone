"use client";

import { ArrowRight, ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { centsToInput } from "@/lib/money";
import { openExpenses, owedAtMost, spread } from "@/lib/payback";
import { dropDraft, dropDraftsTo, keepDraft, onDraftDropped } from "@/lib/payment-draft";
import { ApiError } from "@/lib/request";
import type { Member, Payment } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { ExpensePicker } from "./PaymentParts";
import type { Recorded } from "./SettleUp";
import { type KeptPayment, type OpenedPayment, personName, type SettlePrefill, useCloseGuard, useGroup, usePeople } from "./store";
import { PayWithUpi } from "./Upi";
import { Avatar, Button, cx, ErrorText, Field, Input, Modal, Notice, Select, today, useWide } from "./ui";

const NONE: ReadonlySet<string> = new Set();

/** Have a notice or an error be seen when it appears, wherever someone had scrolled to. */
const scrollTo = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** What scrolls in the dialog that this is in. */
const scrollerOf = (el: HTMLElement) => el.closest<HTMLElement>(".overflow-y-auto")!;

/**
 * Put the list back to where it was on the screen, after a tick changed what's around it: by scrolling, or else with a shorter form or some empty space.
 * `isSheet` is whether the form stands on the bottom edge of the screen.
 */
function putBack(list: HTMLElement, top: number, isSheet: boolean) {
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
    else if (!isSheet || scroller.scrollHeight > scroller.clientHeight) above -= rest;
    // There, what's added below the list pushes that up.
    else scroller.style.maxHeight = `${scroller.clientHeight + rest}px`;
    list.style.margin = `${above}px 0 ${below}px`;
  }
}

/** Payments recorded from this page. The next form may be open before the group has been loaded again with them. */
const recordedHere = new Set<string>();

/** One of the two people of a payment. It's a list to choose from, and also says who it is. */
function Person({ label, value, people, onChange, disabled }: { label: string; value: string; people: Member[]; onChange: (id: string) => void; disabled: boolean }) {
  const { meId } = useGroup();
  return (
    <div className="relative min-w-0 flex-1 rounded-tray bg-subtle">
      <span className="absolute top-3 left-3">
        <Avatar member={people.find((m) => m.id === value)} size={36} />
      </span>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the list is in it */}
      <label className="block pt-3">
        <span className="flex h-9 items-center pr-0.5 pl-[3.375rem] text-sm leading-tight font-semibold">{label}</span>
        <Select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className="h-12 rounded-tray border-transparent bg-transparent bg-position-[right_0.5rem_center] pr-7 pl-3 font-semibold lg:h-11"
        >
          {people.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id === meId ? `${m.name} (you)` : personName(m)}
            </option>
          ))}
        </Select>
      </label>
    </div>
  );
}

export function PaymentForm({
  payment,
  prefill,
  onClose,
  onBack,
  onRecorded,
}: {
  payment: Payment | null;
  prefill: SettlePrefill;
  onClose: () => void;
  /** Back to where the debt was chosen. */
  onBack?: () => void;
  /** With a new payment, once it's saved. */
  onRecorded?: (saved: Recorded) => void;
}) {
  const { draft } = prefill;
  const { groupId, activeMembers, meId, api, debts, member, fmt, state, reload, say } = useGroup();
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
  /** What it was the last time they did. */
  const [opened, setOpened] = useState<OpenedPayment | undefined>(draft?.opened);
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
  /** With an amount there already, the keypad of a phone would only be in the way. */
  const [startsEmpty] = useState(amount === "");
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
  /** Whether that's there to pay with, or null while it isn't known. Then there are two things to do, in this order. */
  const [hasUpi, setHasUpi] = useState<boolean | null>(false);

  /** Whether the same payment has been recorded since: by someone else, or by a request whose answer never got here. */
  const recordedNow =
    !payment && state!.payments.some((p) => p.created_at > since && p.from_member === from && p.to_member === to && p.amount_cents === cents && !recordedHere.has(p.id));

  const dueByNow = due(from, to, ticked);
  /** Whether someone else changed what's owed since the amount was chosen, and it isn't about that amount. */
  const dueChangedNow = !payment && !recordedNow && cents > 0 && dueByNow !== basis && dueByNow !== cents;
  /** What they probably paid, if the amount is another one now without anyone having entered that. */
  const openedCents = typed === null && opened?.pair === pair && opened.cents > 0 && cents > 0 && cents !== opened.cents ? opened.cents : null;
  const notices = held ?? { recorded: recordedNow, dueChanged: dueChangedNow, dueNow: dueByNow };
  const { recorded, dueChanged, dueNow } = notices;

  const errorBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error) scrollTo(errorBox.current);
  }, [error]);

  const beside = useWide();
  const form = useRef<HTMLFormElement>(null);
  const list = useRef<HTMLDivElement>(null);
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
    if (list.current && listTop.current !== null) putBack(list.current, listTop.current, !beside);
    listTop.current = null;
  });

  const [draftId] = useState(() => draft?.id ?? `${Date.now()}-${Math.random()}`);
  const [account] = useState(state!.viewer.account);
  useEffect(() => {
    if (!leaving) return;
    const kept: KeptPayment = { id: draftId, account, group: groupId, from, to, typed, suggested: prefill.amount, basis, expenses: [...ticked], date, note, since, opened };
    keepDraft(kept);
  }, [leaving, draftId, account, groupId, from, to, typed, prefill.amount, basis, ticked, date, note, since, opened]);
  // After signing out in another tab, nothing may be kept again here.
  useEffect(() => onDraftDropped(draftId, () => setLeaving(false)), [draftId]);
  /** Only this forgets it, and not that the form is gone: that also happens when their sign-in ended while they were paying. */
  function close(then = onClose) {
    dropDraft(draftId);
    then();
  }

  // The amount as a number, because a suggested one that's typed again is still the same.
  const entered = JSON.stringify([from, to, Number.isNaN(cents) ? amount : cents, [...ticked].sort(), date, note]);
  const [initial] = useState(entered);
  /** What to ask before closing this, if that could lose something. */
  function question() {
    if (saving) return "This is still being saved. Close it anyway? If that fails, what you entered will be lost.";
    if (entered !== initial) return `Close this without ${payment ? "saving" : "recording"}? What you entered will be lost.`;
    // They went to pay, and this is all that would remind them to record it.
    return leaving && !recorded ? `Close this without recording? If you've just paid ${payee}, that isn't recorded yet.` : null;
  }
  useCloseGuard(question, () => dropDraft(draftId));
  function askToClose(then = onClose) {
    const asked = question();
    if (!asked || window.confirm(asked)) close(then);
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

  function onLeaving() {
    setLeaving(true);
    setOpened({ pair, cents, expenses: [...ticked] });
  }

  /** The list is folded up or opened, so what kept it in its place isn't needed any more. */
  function onFold() {
    list.current!.style.margin = "";
    scrollerOf(list.current!).style.maxHeight = "";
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
      if (payment) say("Saved.");
      else onRecorded?.({ id, from, to });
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

  const upiSteps = payeeWithUpi !== undefined && hasUpi === true;
  /** It moves when it turns out that there's an ID or not. Someone may be typing in it by then. */
  const inNote = useRef(false);
  const noteField = (
    <Field label="Note (optional)" hint={upiSteps && "Goes into the QR code"}>
      <Input
        ref={(el) => {
          if (!el || !inNote.current || document.activeElement === el) return;
          el.focus({ preventScroll: true });
          el.setSelectionRange(el.value.length, el.value.length);
        }}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onFocus={() => {
          inNote.current = true;
        }}
        onBlur={() => {
          inNote.current = false;
        }}
        maxLength={300}
        placeholder={upiSteps ? undefined : "Bank transfer"}
        readOnly={saving}
      />
    </Field>
  );
  const tone = payment || !(owed.cents > 0) ? undefined : from === meId ? "text-owe" : to === meId ? "text-owed" : undefined;
  return (
    <Modal
      open
      onClose={() => askToClose()}
      title={payment ? "Edit payment" : "Settle up"}
      footer={
        <>
          <Button variant="ghost" onClick={() => askToClose()}>
            Cancel
          </Button>
          <Button type="submit" form="settle-form" variant="primary" disabled={saving}>
            {saving ? "Saving…" : payment ? "Save" : recorded ? "Record payment again" : "Record payment"}
          </Button>
        </>
      }
    >
      {/* Locked while saving, so nothing typed by then is dropped. Read-only where possible, because that keeps the focus if it fails. */}
      <form ref={form} id="settle-form" onSubmit={submit} className="flex flex-col gap-5">
        {onBack && (
          <button
            type="button"
            onClick={() => askToClose(onBack)}
            disabled={saving}
            className="-mt-1 -mb-3 -ml-1.5 flex min-h-11 touch-manipulation items-center gap-1 self-start rounded-control pr-3 font-semibold text-link"
          >
            <ChevronLeft size={20} aria-hidden /> Back
          </button>
        )}
        <div className="flex items-center gap-1.5 @xs:gap-2">
          <Person label="Who paid" value={from} people={people} onChange={(id) => choosePeople(id, to)} disabled={saving} />
          <ArrowRight size={18} className="shrink-0 text-muted" aria-hidden />
          <Person label="Paid to" value={to} people={people} onChange={(id) => choosePeople(from, id)} disabled={saving} />
        </div>
        <Field
          label={`Amount (${state?.settings.currency})`}
          hint={
            suggested && cents !== suggested ? (
              <button
                type="button"
                className="-my-1.5 min-h-11 touch-manipulation rounded-control text-left text-sm font-semibold text-link underline underline-offset-2"
                onClick={(e) => {
                  // It goes away with this. From the keyboard, carry on in the field.
                  if (e.detail === 0) e.currentTarget.closest("label")?.querySelector("input")?.focus();
                  setTyped(centsToInput(suggested));
                }}
                disabled={saving}
              >
                {from === meId ? "You owe" : `${member(from)?.name} owes`} {to === meId ? "you" : member(to)?.name} {fmt(suggested)}. Use this amount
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
            className={cx("h-16 text-[2rem] font-semibold tracking-[-0.03em] tabular lg:h-16 lg:text-[2rem]", tone)}
            autoFocus={startsEmpty}
            readOnly={saving}
          />
        </Field>
        {dueChanged && (
          <Notice ref={scrollTo} tone="alert" role="status">
            <p>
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
                className="mt-2"
                onClick={() => {
                  setTyped(centsToInput(dueNow));
                  setBasis(dueNow);
                }}
                disabled={saving}
              >
                Use {fmt(dueNow)}
              </Button>
            )}
          </Notice>
        )}
        {recorded && (
          <Notice ref={scrollTo} tone="alert" role="status">
            {fmt(cents)} from {payer} to {payee} was recorded after you opened this. Only record it again if it was paid twice.
          </Notice>
        )}
        {openedCents !== null && (
          <Notice ref={scrollTo} tone="alert" role="status">
            <p>
              You {[...ticked].some((id) => !opened!.expenses.includes(id)) ? "ticked" : "unticked"} something after opening the payment. The amount changed from {fmt(openedCents)}{" "}
              to {fmt(cents)}. Record what you actually paid.
            </p>
            <Button type="button" size="sm" className="mt-2" onClick={() => setTyped(centsToInput(openedCents))} disabled={saving}>
              Use {fmt(openedCents)}
            </Button>
          </Notice>
        )}
        <ExpensePicker
          key={pair}
          ref={list}
          open={open}
          ticked={ticked}
          onToggle={toggle}
          onFold={onFold}
          amountCents={cents}
          parts={parts}
          gone={chosen.length < ticked.size}
          deleted={payment?.deleted_parts ?? []}
          maybeSettled={maybeSettled}
          disabled={saving}
        />
        {/* With two steps, the second one says it. */}
        {!payment && (!payeeWithUpi || hasUpi === false) && <p className="text-sm text-muted">Splitwisely doesn&apos;t move money. It only records what was paid.</p>}
        {payeeWithUpi && <PayWithUpi key={to} to={payeeWithUpi} cents={cents} note={note} noteField={noteField} onLeaving={onLeaving} onSteps={setHasUpi} />}
        <div className={cx("flex flex-col gap-5", upiSteps && "-mx-5 border-t-2 border-rule px-5 pt-5")}>
          {upiSteps && (
            <div>
              <h3 className="text-section">2. Record it here</h3>
              {/* The amount again, because the first one may be far up by now. */}
              <p className="mt-1 text-muted">
                {cents > 0 ? `Splitwisely only records it: ${fmt(cents)} from you to ${payee}.` : `Splitwisely only records what you paid ${payee}.`}
              </p>
            </div>
          )}
          <div className="grid gap-x-3 gap-y-5 @xs:grid-cols-2">
            <Field label="Date">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} readOnly={saving} />
            </Field>
            {!upiSteps && noteField}
          </div>
        </div>
        {error && (
          <div ref={errorBox}>
            <ErrorText>{error.text}</ErrorText>
          </div>
        )}
      </form>
    </Modal>
  );
}
