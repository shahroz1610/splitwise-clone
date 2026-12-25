"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { billError, billTotal, itemLabel, splitBill } from "@/lib/bill";
import { readAmount } from "@/lib/calculator";
import { GENERAL } from "@/lib/categories";
import { unitOf, unitToInput } from "@/lib/currency";
import { usableDefault } from "@/lib/default-split";
import { hasAgreedToLeave } from "@/lib/leave";
import { joinNames } from "@/lib/names";
import { MAX_PHOTOS, type NewPhoto } from "@/lib/photos";
import { ApiError } from "@/lib/request";
import { FREQUENCIES, MAX_DAYS_BACK } from "@/lib/schedules";
import { computeSplits, payersError } from "@/lib/splits";
import { isVisible } from "@/lib/text";
import type { Bill, Expense, ExpenseInput, ExpenseKind, Frequency, Scan, Schedule, ScheduleInput, SplitType } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { type BillDraft, fillBill, onBill, readBill, unclearBill, usedItems } from "./BillEditor";
import { CurrencySelect, draftRate, ExchangeFields, readExchange } from "./Exchange";
import { draftPayers, PayersEditor } from "./PayersEditor";
import { AddPhotos, PendingPhotos, uploadError, uploadPhotos } from "./Photos";
import { ScanPhotos } from "./ScanPhotos";
import { allValues, draftEntries, draftSplit, equalDraft, filled, SplitEditor, unclearEntry, withType } from "./SplitEditor";
import { type PicksUsed, personName, useGroup, usePeople } from "./store";
import { Button, cx, ErrorText, Field, formatDate, Input, inputClass, isoDate, Locked, Modal, Segmented, Select, today } from "./ui";

/** Stands for no one in particular in the list of people. */
const SEVERAL = "several";
/** The choice for an expense that doesn't repeat. */
const ONCE = "once";

/**
 * To add an expense, change one, or change what a repeating one will be like from now on. `bill` is what's on an expense that's split by item, as it was
 * entered. If the people on it are the ones who picked it through a link, `picks` says which those are. Saving uses them up.
 */
export function ExpenseForm({
  expense,
  bill: savedBill,
  picks: initialPicks,
  schedule,
  onClose,
}: {
  expense: Expense | null;
  bill?: Bill;
  picks?: PicksUsed;
  schedule?: Schedule;
  onClose: () => void;
}) {
  /** What the form starts out with. */
  const source = expense ?? schedule ?? null;
  const { activeMembers, state, category: categoryOf, meId, api } = useGroup();
  const own = state?.settings.currency ?? "USD";
  /** What the expense was paid in when it was saved, if that's another currency. */
  const original = expense?.original;
  const [currency, setCurrency] = useState(original?.currency ?? own);
  const foreign = currency !== own;
  /** What amounts are typed in, except the total in the group's currency. */
  const unit = unitOf(currency, own);
  const { fmt } = unit;
  const [rate, setRate] = useState(() => draftRate(original));
  const [knownOwn, setKnownOwn] = useState(own);
  if (own !== knownOwn) {
    // Someone changed the group's currency meanwhile. The rate leads to the one from before.
    setKnownOwn(own);
    if (currency === knownOwn) setCurrency(own);
    setRate(draftRate());
  }

  const people = usePeople(source ? [...source.splits, ...source.payers].map((x) => x.member_id).concat(savedBill?.items.flatMap((i) => i.member_ids) ?? []) : []);

  const [kind, setKind] = useState<ExpenseKind>(source?.kind ?? "expense");
  const income = kind === "income";
  const [description, setDescription] = useState(source?.description ?? "");
  /** What's typed as the amount. A split by item doesn't use it, because there the items say what it is. */
  const [amount, setAmount] = useState(source && !savedBill ? unitToInput(original?.amount ?? source.amount_cents, unit) : "");
  /** The amount that was taken over from the items when another split was chosen. Nobody typed that one. */
  const [fromItems, setFromItems] = useState<string | null>(null);
  /** The amount that was taken from a receipt because the items come to something else, and what to call it. */
  const [fromReceipt, setFromReceipt] = useState<{ amount: string; words: string } | null>(null);
  const [paidBy, setPaidBy] = useState(source?.payers[0].member_id ?? meId ?? activeMembers[0]?.id ?? "");
  const [several, setSeveral] = useState(source !== null && source.payers.length > 1);
  /** With several payers, what's typed next to each. */
  const [paid, setPaid] = useState<Record<string, string>>(() =>
    several ? Object.fromEntries(source!.payers.map((p) => [p.member_id, unitToInput(p.original_amount ?? p.paid_cents, unit)])) : {},
  );
  const [category, setCategory] = useState(source?.category ?? GENERAL);
  const [firstDate] = useState(expense?.expense_date ?? schedule?.next_date ?? today());
  const [date, setDate] = useState(firstDate);
  const [repeat, setRepeat] = useState<Frequency | typeof ONCE>(schedule?.frequency ?? ONCE);
  const repeats = repeat !== ONCE;
  const [endDate, setEndDate] = useState(schedule?.end_date ?? "");
  const [notes, setNotes] = useState(source?.notes ?? "");
  const [split, setSplit] = useState(() => {
    if (source)
      return draftSplit(
        source.split_type,
        source.splits.map((s) => ({ member_id: s.member_id, value: s.original_amount === undefined ? s.input_value : s.original_amount / 10 ** unit.decimals })),
        savedBill,
        unit,
      );
    const usual = usableDefault(state!.default_split, activeMembers);
    return usual ? draftSplit(usual.split_type, usual.entries) : equalDraft(activeMembers);
  });
  /** Null once they turn out to be gone. */
  const [picks, setPicks] = useState(initialPicks ?? null);
  const [error, setError] = useState<string | null>(null);
  /** What's being sent at the moment. */
  const [sending, setSending] = useState<"expense" | "photos" | null>(null);
  const saving = sending !== null;
  /** Photos to upload once the expense is saved. */
  const [photos, setPhotos] = useState<NewPhoto[]>([]);
  /** Set when the expense is saved but not all of its photos are. From then on it's only about those, so that nothing is saved twice. */
  const [savedId, setSavedId] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  /** The id of the photo that's being read. */
  const [scanning, setScanning] = useState<string | null>(null);

  // What closing this would lose. What was typed for another split or for several payers counts as well, because it's kept.
  const { items, ...extras } = split.bill;
  const entered = {
    fields: [kind, description, amount, paidBy, several, filled(paid), category, date, repeat, endDate, notes, currency, foreign && [rate.typed, rate[rate.typed]]],
    split: [split.type, split.selected, allValues(split)],
    bill: [usedItems(split.bill).map(({ name, amount, people }) => [name, amount, people]), extras],
    photos: photos.length,
  };
  const [initial] = useState(entered);
  /** What to ask before closing this, if that could lose something. */
  const question = useRef<() => string | null>(() => null);
  useEffect(() => {
    question.current = () => {
      if (sending === "expense") return "This is still being saved. Close it anyway? If that fails, what you entered will be lost.";
      if (sending === "photos") return "Photos are still being added. Close this anyway? Any that can't be added will be lost.";
      if (savedId) return "Close this without adding the photos? The expense is saved, but they will be lost.";
      return preparing || asText(entered) !== asText(initial) ? "Close this without saving? What you entered will be lost." : null;
    };
  });
  const close = useCallback(() => {
    const asked = question.current();
    if (!asked || window.confirm(asked)) onClose();
  }, [onClose]);
  useEffect(() => {
    // Browsers ask this in their own words.
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!hasAgreedToLeave() && question.current()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  const typed = readAmount(amount, unit.decimals);
  const bill = split.type === "itemized" ? readBill(split.bill, unit) : null;
  const notPicked = bill ? bill.items.flatMap((i, n) => (i.member_ids.length ? [] : [isVisible(i.name) ? `“${i.name}”` : itemLabel("", n)])) : [];
  /** In the currency it was paid in. */
  const amountPaid = bill ? billTotal(bill) : typed.cents;
  const exchange = foreign ? readExchange(rate, amountPaid, currency, own) : null;
  /** In the group's. */
  const amountCents = exchange ? exchange.cents : amountPaid;
  const notForeign = foreign && repeats ? `An expense that repeats has to be in ${own}: nobody can know the exchange rates of the ones to come.` : null;
  const notByItem = income ? "Money back can't be split by item." : repeats ? "An expense that repeats can't be split by item." : null;
  /** How the items differ from an amount that was typed before, if they do. */
  const difference = bill && amount.trim() ? differenceTo(typed.cents) : null;

  function differenceTo(entered: number) {
    if (Number.isNaN(entered)) return `“${amount.trim()}”, which you entered as the amount, can't be read.`;
    if (Number.isNaN(amountPaid) || entered === amountPaid) return null;
    const what = `${fmt(entered)} ${amount === fromReceipt?.amount ? fromReceipt.words : "you entered"}`;
    return entered > amountPaid ? `${fmt(entered - amountPaid)} of the ${what} isn't in the items yet.` : `The items come to ${fmt(amountPaid - entered)} more than the ${what}.`;
  }

  function changeType(type: SplitType) {
    if (type === "itemized" && amount === fromItems) setAmount("");
    if (bill && !amount.trim() && amountPaid > 0) {
      setAmount(unitToInput(amountPaid, unit));
      setFromItems(unitToInput(amountPaid, unit));
    }
  }

  /** What's typed stays as it is, and is in the other currency then. A rate is only right for the one it was entered for. */
  function changeCurrency(to: string) {
    if (to === currency) return;
    setCurrency(to);
    setRate(draftRate(to === original?.currency ? original : undefined));
  }

  /**
   * Fill in what was read from a receipt. Nothing that was typed is replaced, except what's on the bill if that was chosen. Returns what to say about it:
   * what was filled in, and what to check. The receipt can be in another currency than what's chosen, and then replaces that too.
   */
  function fillIn(scan: Scan, how: "replace" | "add", scanned = currency): string[] {
    changeCurrency(scanned);
    const unit = unitOf(scanned, own);
    const { fmt } = unit;
    const typed = readAmount(amount, unit.decimals);
    const add = how === "add";
    const next = fillBill(split.bill, scan, add, unit);
    setSplit((d) => ({ ...withType(d, "itemized", people), bill: fillBill(d.bill, scan, add, unit) }));

    const total = (draft: typeof next) => billTotal(readBill(draft, unit));
    const alone = total(fillBill(split.bill, scan, false, unit));
    const wasOnReceipt = amount !== "" && amount === fromReceipt?.amount;
    const says: string[] = [];
    if (!amount.trim() || amount === fromItems || wasOnReceipt) {
      const before = !add ? 0 : wasOnReceipt ? typed.cents : total(split.bill);
      const expected = before + (scan.total_cents ?? alone);
      const differs = !Number.isNaN(expected) && expected !== total(next);
      setAmount(differs ? unitToInput(expected, unit) : "");
      setFromReceipt(differs ? { amount: unitToInput(expected, unit), words: add ? "it should come to with the receipt" : "on the receipt" } : null);
    } else if (!add && scan.total_cents !== null && scan.total_cents !== typed.cents) {
      says.push(`The receipt says ${fmt(scan.total_cents)}. The amount you entered stays as it is.`);
    }
    // Also here, because on a phone the items are far below.
    if (scan.total_cents !== null && alone !== scan.total_cents)
      says.unshift(
        `Together that's ${fmt(alone)}, which is ${fmt(Math.abs(alone - scan.total_cents))} ${alone < scan.total_cents ? "less" : "more"} than the ${fmt(scan.total_cents)} on the receipt.`,
      );
    else if (scan.total_cents !== null && !scan.total_doubtful) says.push(`Together that's ${fmt(alone)}, as it says on the receipt.`);

    const filledIn = listed(fillBill(split.bill, scan, false, unit));
    if (!source && !description.trim() && scan.description) {
      setDescription(scan.description);
      filledIn.push("the description");
    }
    if (!source && date === firstDate && scan.date) {
      setDate(scan.date);
      filledIn.push(`the date (${formatDate(scan.date)})`);
    }
    return [`Filled in from the receipt: ${joinNames(filledIn)}. Nothing is saved yet. Check it, and tap who had what.`, ...says, ...scan.notes];
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!description.trim()) return setError("Add a description.");
    if (notForeign) return setError(notForeign);
    if (bill) {
      const wrongBill = notByItem ? `${notByItem} Choose another way to split it.` : (unclearBill(split.bill, unit) ?? billError(bill));
      if (wrongBill) return setError(wrongBill);
      if (difference) return setError(`${difference} Correct the items, or use what they come to as the amount.`);
    }
    if (!(amountPaid > 0)) return setError(typed.error ?? "Enter an amount greater than zero.");
    if (exchange && !exchange.rate) return setError(exchange.error ?? `Enter the exchange rate, or what it came to in ${own}.`);
    if (!(amountCents > 0)) return setError(`At that rate it comes to nothing in ${own}.`);
    const payers = several ? draftPayers(paid, people, unit) : [{ member_id: paidBy, paid_cents: amountPaid }];
    const unclearPaid = several && people.map((p) => readAmount(paid[p.id] ?? "", unit.decimals).error).find(Boolean);
    const wrongPayers = unclearPaid || payersError(kind, amountPaid, payers, unit.decimals);
    if (wrongPayers) return setError(wrongPayers);
    const unclear = !bill && unclearEntry(split, people, unit.decimals);
    if (unclear) return setError(unclear);
    const entries = bill ? [] : draftEntries(split, people, unit.decimals);
    const exact = split.type === "exact";
    const result = bill ? splitBill(bill, amountCents) : computeSplits(exact ? amountPaid : amountCents, split.type, entries, exact ? unit.decimals : 2);
    if (!result.ok) return setError(result.error);

    if (repeats && endDate && endDate < date) return setError("The end date is before the first one.");

    const payload: Omit<ExpenseInput, "expense_date" | "original"> = {
      kind,
      description: description.trim(),
      amount_cents: amountCents,
      payers,
      category,
      split_type: split.type,
      notes: notes.trim() || null,
      entries,
      bill,
    };
    setSending("expense");
    try {
      if (repeats) {
        const input: ScheduleInput = {
          ...payload,
          frequency: repeat,
          // Only if it was changed: the next one of what repeats on the 31st may be on the 28th, and that's not where it goes on from.
          date: date === schedule?.next_date ? null : date,
          end_date: endDate || null,
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        await api(schedule ? "PUT" : "POST", schedule ? `/schedules/${schedule.id}` : "/schedules", { ...input });
        return onClose();
      }
      const { id } = await api<{ id: string }>(expense ? "PUT" : "POST", expense ? `/expenses/${expense.id}` : "/expenses", {
        ...payload,
        ...(exchange && { original: { currency, to: own, amount: amountPaid, rate: exchange.rate, rate_date: exchange.rateDate } }),
        expense_date: date,
        ...(picks && { picks }),
      });
      await addPhotos(id);
    } catch (err) {
      if (err instanceof ApiError && err.details.code === "picks_changed") {
        const { picks_version: version, updated_at } = err.details as { picks_version: string | null; updated_at: string };
        setPicks(version ? { version, updated_at } : null);
      }
      setError(err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      setSending(null);
    }
  }

  async function addPhotos(id: string) {
    if (photos.length) setSending("photos");
    const { failed, reason } = await uploadPhotos(api, id, photos);
    if (!failed.length) return onClose();
    setPhotos(failed);
    setSavedId(id);
    setError(uploadError(failed, reason));
  }

  async function retry(id: string) {
    setError(null);
    await addPhotos(id);
    setSending(null);
  }

  if (savedId) {
    return (
      <Modal
        open
        wide
        onClose={close}
        title="Photos not added"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Leave out
            </Button>
            <Button variant="primary" onClick={() => retry(savedId)} disabled={saving}>
              {saving ? "Adding…" : "Try again"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm">“{description.trim()}” is saved, but not all of its photos are.</p>
          <PendingPhotos photos={photos} />
          <ErrorText>{error}</ErrorText>
        </div>
      </Modal>
    );
  }

  const canScan = state!.viewer.scan;
  const removePhoto = saving ? undefined : (photo: NewPhoto) => setPhotos((list) => list.filter((p) => p !== photo));
  // Next to the split if a receipt can fill that in.
  const photoSection = repeats ? (
    !schedule && <p className="text-xs text-muted">Photos can be added to each expense once it&apos;s there.</p>
  ) : (
    <div className="space-y-3">
      <p className="text-[13px] font-medium text-muted">Photos of the receipt (optional)</p>
      {canScan && !income ? (
        <ScanPhotos
          photos={photos}
          expenseId={expense?.id}
          onRemove={removePhoto}
          scanning={scanning}
          onScanning={setScanning}
          currency={currency}
          onBill={{ words: listed(split.bill), items: usedItems(split.bill).length }}
          onFill={fillIn}
        />
      ) : (
        <PendingPhotos photos={photos} onRemove={removePhoto} />
      )}
      <AddPhotos
        room={MAX_PHOTOS - photos.length - (expense ? (state!.photos[expense.id]?.length ?? 0) : 0)}
        onAdd={(more) => setPhotos((list) => [...list, ...more])}
        onPreparing={setPreparing}
        disabled={saving}
      />
    </div>
  );

  return (
    <Modal
      open
      wide
      onClose={close}
      title={schedule ? "Edit what repeats" : income ? (expense ? "Edit money back" : "Add money back") : expense ? "Edit expense" : "Add an expense"}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="expense-form" variant="primary" disabled={saving || preparing || scanning !== null}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <Locked value={saving}>
        <form id="expense-form" onSubmit={submit} className="space-y-4">
          {schedule && <p className="rounded-lg bg-subtle px-3 py-2 text-sm">This changes the ones still to come. Expenses that are already there stay as they are.</p>}
          <div>
            <Segmented
              options={[
                { id: "expense", label: "Expense" },
                { id: "income", label: "Money back" },
              ]}
              value={kind}
              onChange={(k) => setKind(k as ExpenseKind)}
            />
            {income && <p className="mt-1.5 text-xs text-muted">A refund, a returned deposit or other money the group got. Whoever received it owes the others their share.</p>}
          </div>
          <div className={cx("grid grid-cols-1 gap-3", schedule ? "sm:grid-cols-[1fr_9rem]" : "sm:grid-cols-[1fr_14rem]")}>
            <Field label="Description">
              <Input
                autoFocus
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={income ? "Refund, returned deposit…" : "Dinner, groceries, rent…"}
                maxLength={120}
              />
            </Field>
            <div className="flex gap-2">
              {/* What repeats can't have a rate for days to come. */}
              {!schedule && (
                <div className="w-22 shrink-0">
                  <CurrencySelect value={currency} onChange={changeCurrency} />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <Field label={`Amount (${currency})`} hint={bill && "From the items below"}>
                  {bill ? (
                    <Input
                      readOnly
                      aria-label={`Amount (${currency})`}
                      value={amountPaid > 0 ? unitToInput(amountPaid, unit) : ""}
                      placeholder={unitToInput(0, unit)}
                      className="bg-subtle text-right tabular"
                    />
                  ) : (
                    <AmountInput
                      label={`Amount (${currency})`}
                      value={amount}
                      onChange={setAmount}
                      fmt={fmt}
                      decimals={unit.decimals}
                      placeholder={unitToInput(0, unit)}
                      className="tabular text-right"
                    />
                  )}
                </Field>
              </div>
            </div>
          </div>

          {notForeign ? (
            <ErrorText>
              {notForeign} Choose {own} as the currency, or add it each time.
            </ErrorText>
          ) : (
            foreign && (
              <ExchangeFields
                key={`${currency} ${own}`}
                currency={currency}
                date={date}
                storedFor={original ? `${original.currency} ${firstDate}` : null}
                amount={amountPaid}
                draft={rate}
                onChange={setRate}
              />
            )
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label={income ? "Who received it" : "Paid by"}>
              <Select
                value={several ? SEVERAL : paidBy}
                onChange={(e) => {
                  setSeveral(e.target.value === SEVERAL);
                  if (e.target.value !== SEVERAL) setPaidBy(e.target.value);
                }}
              >
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id === meId ? `${p.name} (you)` : personName(p)}
                  </option>
                ))}
                {(people.length > 1 || several) && <option value={SEVERAL}>Several people…</option>}
              </Select>
            </Field>
            <Field label={schedule ? "Next one on" : repeats ? "First one on" : "Date"}>
              <Input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                min={schedule ? [schedule.next_date, today()].sort()[0] : repeats ? daysAgo(MAX_DAYS_BACK) : undefined}
                required
              />
            </Field>
            <div className="col-span-2 sm:col-span-1">
              <Field label="Category">
                <Select value={categoryOf(category).id} onChange={(e) => setCategory(e.target.value)}>
                  {state!.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </div>

          {!expense && (
            <div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Repeat">
                  <Select value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}>
                    {!schedule && <option value={ONCE}>Doesn&apos;t repeat</option>}
                    {FREQUENCIES.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                {repeats && (
                  <Field label="Until (optional)">
                    <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} min={date} />
                  </Field>
                )}
              </div>
              {repeats && <p className="mt-1.5 text-xs text-muted">{repeatHint(repeat, date, !schedule)}</p>}
            </div>
          )}

          {several && (
            <PayersEditor people={people} paid={paid} first={paidBy} onChange={(change) => setPaid((p) => ({ ...p, ...change }))} amount={amountPaid} unit={unit} income={income} />
          )}

          {initialPicks && bill && (
            <div className="space-y-1 rounded-lg bg-subtle px-3 py-2 text-sm">
              <p>The people on the items are the ones who picked them. Look them over and save: that ends the link.</p>
              {notPicked.length > 0 && (
                <p className="font-medium break-words text-owe">
                  Nobody is on {joinNames(notPicked)}. Choose who had {notPicked.length === 1 ? "it" : "them"}.
                </p>
              )}
            </div>
          )}

          {canScan && photoSection}

          <SplitEditor
            people={people}
            draft={split}
            onChange={setSplit}
            amountCents={amountCents}
            paid={foreign ? { amount: amountPaid, unit } : undefined}
            income={income}
            byItem={{
              refused: notByItem,
              onType: changeType,
              notice: difference && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-owe">{difference}</p>
                  {amountPaid > 0 && (
                    <Button type="button" size="sm" onClick={() => setAmount("")}>
                      Use {fmt(amountPaid)} as the amount
                    </Button>
                  )}
                </div>
              ),
            }}
          />

          <Field label="Notes (optional)">
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              maxLength={1000}
              readOnly={saving}
              className={cx(inputClass, "h-auto py-2")}
              placeholder="Anything worth remembering"
            />
          </Field>

          {!canScan && photoSection}

          <ErrorText>{error}</ErrorText>
        </form>
      </Locked>
    </Modal>
  );
}

/** What's on a bill, for a list: "1 item", "tip". */
const listed = (bill: BillDraft) => onBill(bill).map((what) => (what === "item" ? "1 item" : what));

/** To compare what's in the form: what's blank is the same as what isn't there, and the order people were chosen in doesn't matter. */
const asText = (value: unknown) => JSON.stringify(value, (_, v) => (v instanceof Set ? [...v].sort() : typeof v === "string" ? v.trim() || undefined : v));

function daysAgo(days: number) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return isoDate(d);
}

function repeatHint(frequency: Frequency, date: string, isNew: boolean) {
  const hints = [];
  if (isNew && date > today()) hints.push(`The first one is added on ${formatDate(date)}.`);
  if (isNew && date < today()) hints.push("The ones between then and now are added straight away.");
  const day = Number(date.slice(8));
  if (frequency === "monthly" && day > 28) hints.push(`In months without a ${day}${day === 31 ? "st" : "th"} it's on the last day.`);
  if (frequency === "yearly" && date.endsWith("-02-29")) hints.push("In years without 29 February it's on the 28th.");
  hints.push("It stays the same each time, until someone changes or stops it.");
  return hints.join(" ");
}
