"use client";

import { ScanText } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { balanceChange } from "@/lib/balances";
import { billError, billTotal, itemLabel, splitBill } from "@/lib/bill";
import { readAmount } from "@/lib/calculator";
import { GENERAL } from "@/lib/categories";
import { toCorrect } from "@/lib/correct-waiting";
import { convertParts, unitOf, unitToInput } from "@/lib/currency";
import { usableDefault } from "@/lib/default-split";
import { isInstalled } from "@/lib/device";
import { dropWaiting, keepingSince, keepWaiting, type Waiting } from "@/lib/kept";
import { hasAgreedToLeave } from "@/lib/leave";
import { joinNames } from "@/lib/names";
import { newId } from "@/lib/new-id";
import { MAX_PHOTOS, type NewPhoto } from "@/lib/photos";
import { ApiError, NoAnswer, timeLimit } from "@/lib/request";
import { FREQUENCIES, frequencyLabel, MAX_DAYS_BACK } from "@/lib/schedules";
import { sentAs } from "@/lib/send-waiting";
import { computeSplits, payersError } from "@/lib/splits";
import { isVisible } from "@/lib/text";
import type { Bill, Expense, ExpenseInput, ExpenseKind, Frequency, Scan, Schedule, ScheduleInput, SplitType } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { type BillDraft, fillBill, goToProblem, onBill, readBill, unclearBill, usedItems } from "./BillEditor";
import { CurrencySelect, draftRate, ExchangeFields, readExchange } from "./Exchange";
import { draftPayers, leftToPay, PayersEditor } from "./PayersEditor";
import { AddPhotos, PendingPhotos, uploadPhotos } from "./Photos";
import { ScanPhotos } from "./ScanPhotos";
import { allValues, draftEntries, draftSplit, equalDraft, filled, goToItems, leftToSplit, SplitEditor, splitInWords, unclearEntry, withType } from "./SplitEditor";
import { type PicksUsed, personName, useCloseGuard, useGroup, usePeople } from "./store";
import { Button, cx, Disclosure, ErrorText, Field, formatDate, Input, inputClass, isoDate, Locked, Modal, Notice, Segmented, Select, today } from "./ui";

/** Stands for no one in particular in the list of people. */
const SEVERAL = "several";
/** The choice for an expense that doesn't repeat. */
const ONCE = "once";

/**
 * To add an expense, change one, correct one that's `waiting` to be sent, or change what a repeating one will be like from now on. `bill` is what's on an
 * expense that's split by item, as it was entered. If the people on it are the ones who picked it through a link, `picks` says which those are. Saving uses
 * them up.
 */
export function ExpenseForm({
  expense,
  bill: savedBill,
  picks: initialPicks,
  schedule,
  waiting,
  onClose,
}: {
  expense: Expense | null;
  bill?: Bill;
  picks?: PicksUsed;
  schedule?: Schedule;
  waiting?: Waiting;
  onClose: () => void;
}) {
  const { groupId, activeMembers, state, asOf, category: categoryOf, meId, member, api, reload, say, fmt: fmtOwn } = useGroup();
  const own = state?.settings.currency ?? "USD";
  const [unsent] = useState(() => waiting && toCorrect(waiting.input, own));
  /** What the form starts out with. */
  const source = expense ?? schedule ?? unsent?.expense ?? null;
  const oldBill = savedBill ?? unsent?.bill;
  /** What the expense was paid in when it was saved, if that's another currency. */
  const original = (expense ?? unsent?.expense)?.original;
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

  const people = usePeople(source ? [...source.splits, ...source.payers].map((x) => x.member_id).concat(oldBill?.items.flatMap((i) => i.member_ids) ?? []) : []);

  const [kind, setKind] = useState<ExpenseKind>(source?.kind ?? "expense");
  const income = kind === "income";
  const [description, setDescription] = useState(source?.description ?? "");
  /** What's typed as the amount. A split by item doesn't use it, because there the items say what it is. */
  const [amount, setAmount] = useState(source && !oldBill ? unitToInput(original?.amount ?? source.amount_cents, unit) : "");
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
  const [firstDate] = useState((expense ?? unsent?.expense)?.expense_date ?? schedule?.next_date ?? today());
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
        oldBill,
        unit,
      );
    const usual = usableDefault(state!.default_split, activeMembers);
    return usual ? draftSplit(usual.split_type, usual.entries) : equalDraft(activeMembers);
  });
  /** Null once they turn out to be gone. */
  const [picks, setPicks] = useState(initialPicks ?? null);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const errorBox = useRef<HTMLParagraphElement>(null);
  const payersBox = useRef<HTMLDivElement>(null);
  const splitBox = useRef<HTMLDivElement>(null);
  const takeTotal = useRef<HTMLButtonElement>(null);
  const amountId = useId();
  // It stays in sight at the bottom of the form, and so does the total of the items, which has to be above it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: how high it is depends on what it says
  useLayoutEffect(() => {
    const height = errorBox.current?.offsetHeight;
    form.current?.style.setProperty("--under-total", height ? `${height + 8}px` : "calc(-1rem - 2px)");
  }, [error]);
  /** What's being sent at the moment. */
  const [sending, setSending] = useState<"expense" | "photos" | null>(null);
  const saving = sending !== null;
  /** Photos to upload once the expense is saved. */
  const [photos, setPhotos] = useState<NewPhoto[]>([]);
  /** Set when the expense is saved but not all of its photos are. From then on it's only about those, so that nothing is saved twice. */
  const [saved, setSaved] = useState<{ id: string; done: string } | null>(null);
  /** A new expense keeps its id however often it's sent, so that it's only saved once. The account and the currency belong to what's entered here. */
  const [sentId, setSentId] = useState(() => (waiting?.refused?.saved === null ? newId() : (waiting?.id ?? newId())));
  /** Which one on this device this is about, if there is one. */
  const storedId = useRef(waiting?.id);
  const [account] = useState(state!.viewer.account);
  /** Read right away, so that saving doesn't wait for the storage, and it isn't kept if someone signed out since. */
  const [since] = useState(keepingSince);
  /** The expense that an earlier try to send this made after all, with something else in it. Saving changes that one. */
  const [madeBefore, setMadeBefore] = useState(waiting?.refused?.saved ?? null);
  /** Which version of what's being changed was looked at. The server refuses to replace another one, and says which it is then. */
  const [seen, setSeen] = useState(expense?.updated_at ?? schedule?.updated_at ?? waiting?.refused?.seen);
  const offline = asOf?.why === "offline" && !expense && !schedule;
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
      if (saved) return "Close this without adding the photos? The expense is saved, but they will be lost.";
      return preparing || asText(entered) !== asText(initial) ? "Close this without saving? What you entered will be lost." : null;
    };
  });
  useCloseGuard(() => question.current());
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

  /** Everyone who paid or takes part. */
  const involved = [
    ...(several ? draftPayers(paid, people, unit).map((p) => p.member_id) : [paidBy]),
    ...(bill ? bill.items.flatMap((i) => i.member_ids) : draftEntries(split, people, unit.decimals).map((e) => e.member_id)),
  ];
  const leftToAssign = [several ? leftToPay(paid, people, amountPaid, unit) : 0, leftToSplit(split, people, amountPaid, unit.decimals)];
  /** Something about who paid and who takes part has to be looked at: money that nobody has yet, or someone who's no longer in the group. */
  const needsLook = leftToAssign.some(Boolean) || people.some((p) => p.archived && involved.includes(p.id));
  const [peopleOpen, setPeopleOpen] = useState(
    needsLook || Boolean(initialPicks || waiting?.refused) || (source !== null && (source.split_type !== "equal" || source.payers.length > 1)),
  );
  const [moreOpen, setMoreOpen] = useState(schedule !== undefined);
  useEffect(() => {
    if (needsLook) setPeopleOpen(true);
  }, [needsLook]);

  const nameOf = (id: string) => {
    const person = people.find((p) => p.id === id) ?? member(id);
    return id === meId ? "you" : person ? personName(person) : "someone";
  };
  const payerCount = draftPayers(paid, people, unit).length;
  const paidInWords = several ? (payerCount > 1 ? `${payerCount} people` : "several people") : nameOf(paidBy);
  const peopleInWords = `${income ? "Received" : "Paid"} by ${paidInWords}, ${splitInWords(split, people, unit.decimals, nameOf)}`;
  const canRepeat = !expense && !waiting && (!offline || repeats);
  const chosenMore = [income && "Money back", repeats && frequencyLabel(repeat), notes.trim()].filter(Boolean);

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
    setPeopleOpen(true);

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
    // Also here, because the items are further up.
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

  /** Say why it can't be saved like this, and go to where that's corrected. What's folded up there opens. */
  function refuse(why: string, at?: "description" | "amount" | "payers" | "split" | "total" | "end") {
    flushSync(() => {
      setError(why);
      if (at === "payers" || at === "split" || at === "total") setPeopleOpen(true);
      if (at === "end") setMoreOpen(true);
    });
    if (at === "total") takeTotal.current?.focus();
    else if (at === "split" && bill && !notByItem) goToProblem(splitBox.current!, bill);
    else if (at === "payers" || at === "split") {
      const box = (at === "payers" ? payersBox : splitBox).current!;
      (box.querySelector<HTMLElement>("[aria-invalid=true]") ?? box.querySelector<HTMLElement>("li input, li button") ?? box.querySelector<HTMLElement>("select, button"))?.focus();
    } else if (at) form.current!.querySelector<HTMLElement>(`[name="${at}"]`)?.focus();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!description.trim()) return refuse("Add a description.", "description");
    if (notForeign) return refuse(notForeign);
    if (bill) {
      const wrongBill = notByItem ? `${notByItem} Choose another way to split it.` : (unclearBill(split.bill, unit) ?? billError(bill));
      if (wrongBill) return refuse(wrongBill, "split");
      if (difference) return refuse(`${difference} Correct the items, or use what they come to as the amount.`, "total");
    }
    if (!(amountPaid > 0)) return refuse(typed.error ?? "Enter an amount greater than zero.", "amount");
    if (exchange && !exchange.rate) return refuse(exchange.error ?? `Enter the exchange rate, or what it came to in ${own}.`);
    if (!(amountCents > 0)) return refuse(`At that rate it comes to nothing in ${own}.`);
    const payers = several ? draftPayers(paid, people, unit) : [{ member_id: paidBy, paid_cents: amountPaid }];
    const unclearPaid = several && people.map((p) => readAmount(paid[p.id] ?? "", unit.decimals).error).find(Boolean);
    const wrongPayers = unclearPaid || payersError(kind, amountPaid, payers, unit.decimals);
    if (wrongPayers) return refuse(wrongPayers, "payers");
    const unclear = !bill && unclearEntry(split, people, unit.decimals);
    if (unclear) return refuse(unclear, "split");
    const entries = bill ? [] : draftEntries(split, people, unit.decimals);
    const exact = split.type === "exact";
    const result = bill ? splitBill(bill, amountCents) : computeSplits(exact ? amountPaid : amountCents, split.type, entries, exact ? unit.decimals : 2);
    if (!result.ok) return refuse(result.error, "split");

    if (repeats && endDate && endDate < date) return refuse("The end date is before the first one.", "end");

    /** What it changes for whoever is here, worked out as the server does it from the same numbers. */
    const change = () => {
      const paidParts = foreign ? convertParts(amountCents, payers, (p) => p.paid_cents) : payers.map((p) => p.paid_cents);
      const shares = foreign && exact ? convertParts(amountCents, result.shares, (s) => s.share_cents) : result.shares.map((s) => s.share_cents);
      const saved = {
        kind,
        payers: payers.map((p, i) => ({ ...p, paid_cents: paidParts[i] })),
        splits: result.shares.map((s, i) => ({ ...s, share_cents: shares[i] })),
      };
      return meId ? balanceChange(saved as Expense, meId) : 0;
    };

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
        // Someone else may have moved it.
        const next = seen === schedule?.updated_at ? schedule : state!.schedules.find((s) => s.id === schedule?.id);
        const input: ScheduleInput = {
          ...payload,
          frequency: repeat,
          // Only if it was changed: the next one of what repeats on the 31st may be on the 28th, and that's not where it goes on from.
          date: date === next?.next_date ? null : date,
          end_date: endDate || null,
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        await api(schedule ? "PUT" : "POST", schedule ? `/schedules/${schedule.id}` : "/schedules", { ...input, seen });
        say(schedule ? "Saved." : `Added. It repeats ${frequencyLabel(repeat).toLowerCase()}.`);
        return onClose();
      }
      const input: ExpenseInput = {
        ...payload,
        ...(exchange?.rate && { original: { currency, to: own, amount: amountPaid, rate: exchange.rate, rate_date: exchange.rateDate } }),
        expense_date: date,
      };
      const id = expense ? (await api<{ id: string }>("PUT", `/expenses/${expense.id}`, { ...input, seen, ...(picks && { picks }) })).id : await add(input);
      if (id === null) return onClose();
      await addPhotos(id, expense || madeBefore ? "Saved." : addedInWords(change(), income, fmtOwn));
    } catch (err) {
      if (err instanceof ApiError && err.details.code === "changed_since") setSeen(err.details.seen as string);
      if (err instanceof ApiError && ["currency_changed", "changed_since", "picks_changed"].includes(String(err.details.code))) await reload();
      if (err instanceof ApiError && err.details.code === "picks_changed") {
        const { picks_version: version, updated_at } = err.details as { picks_version: string | null; updated_at: string };
        setPicks(version ? { version, updated_at } : null);
        setSeen(updated_at);
      }
      setError(err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      setSending(null);
    }
  }

  /** Save a new one. Returns its id, or null if there's no connection and it's kept on this device to be sent later. */
  async function add(input: ExpenseInput): Promise<string | null> {
    // Without any network at all it surely didn't get through. Browsers are only right about that, not about there being a connection.
    const tried = navigator.onLine || Boolean(waiting?.tried);
    const keep = async () => {
      const item = { id: sentId, account, group: groupId, group_name: state!.settings.group_name, currency: own, input, at: waiting?.at ?? Date.now(), tried };
      const kept = await keepWaiting(await since, { ...item, insisted: Boolean(waiting?.insisted || waiting?.refused), refused: null, problem: null }, storedId.current);
      if (kept !== false) storedId.current = sentId;
      return kept;
    };
    // It got another id, because the expense that was saved with the one before is deleted. If the app is closed while this is being sent, it has to be known by
    // the new one.
    if (storedId.current && storedId.current !== sentId && !madeBefore) await keep();
    try {
      const { id } = madeBefore
        ? await api<{ id: string }>("PUT", `/expenses/${madeBefore}`, { ...input, seen })
        : await api<{ id: string }>("POST", "/expenses", sentAs({ id: sentId, account, currency: own, waited: false, input }), timeLimit(20_000));
      if (storedId.current) await dropWaiting(storedId.current);
      return id;
    } catch (err) {
      if (err instanceof ApiError && err.details.code === "already_added") {
        const saved = err.details.id as string | null;
        setMadeBefore(saved);
        setSeen(err.details.seen as string);
        if (!saved) setSentId(newId());
        throw new Error(`${err.message} Save again to ${saved ? "change that one to what's here" : "add this as a new one"}.`);
      }
      if (err instanceof ApiError && err.status === 404 && madeBefore) {
        setMadeBefore(null);
        setSentId(newId());
        throw new Error("The one that was saved has been deleted. Save again to add this as a new one.");
      }
      if (!(err instanceof NoAnswer) || madeBefore) throw err;
      if (!isInstalled()) throw new Error("There was no answer, so this may be saved or not. Save again once you're online: it won't be there twice.");
      if (photos.length) throw new Error("There's no connection, and photos can't be kept until there is. Leave them out to keep the expense on this device and send it later.");
      const kept = await keep();
      if (kept) return null;
      if (kept === null)
        throw new Error(
          "There's no connection, and this device doesn't say whether it kept the expense. Save again: it won't be there twice. If you close this instead, look under “Waiting to be sent” before you enter it again.",
        );
      throw new Error("There's no connection, and this device couldn't keep the expense. Leave this open and save again once you're online: it won't be there twice.");
    }
  }

  /** Upload the photos of what's saved. `done` is what to say if that's all of it. */
  async function addPhotos(id: string, done: string) {
    if (photos.length) setSending("photos");
    const { failed, error } = await uploadPhotos(api, id, photos);
    if (!failed.length) {
      say(done);
      return onClose();
    }
    setPhotos(failed);
    setSaved({ id, done });
    setError(error);
  }

  async function retry({ id, done }: NonNullable<typeof saved>) {
    setError(null);
    await addPhotos(id, done);
    setSending(null);
  }

  if (saved) {
    return (
      <Modal
        open
        wide
        onClose={close}
        title="Photos not added"
        footer={
          <>
            <Button variant="ghost" className="whitespace-nowrap" onClick={onClose}>
              Leave out
            </Button>
            <Button variant="primary" onClick={() => retry(saved)} disabled={saving}>
              {saving ? "Adding…" : "Try again"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p>“{description.trim()}” is saved, but not all of its photos are.</p>
          <PendingPhotos photos={photos} />
          <ErrorText>{error}</ErrorText>
        </div>
      </Modal>
    );
  }

  const canScan = state!.viewer.scan && !(offline && !photos.length);
  const removePhoto = saving ? undefined : (photo: NewPhoto) => setPhotos((list) => list.filter((p) => p !== photo));
  const receipt =
    offline && !photos.length ? (
      <p className="text-small text-muted">Photos, scans and exchange rates need a connection. Photos can be added once the expense is sent.</p>
    ) : repeats ? (
      !schedule && <p className="text-small text-muted">Photos can be added to each expense once it&apos;s there.</p>
    ) : (
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="flex items-center gap-2 text-sm font-semibold">
            {canScan && !income && <ScanText size={18} className="shrink-0 text-muted" aria-hidden />}
            {canScan && !income ? "Scan a receipt" : "Photos of the receipt"}
          </p>
          <AddPhotos
            room={MAX_PHOTOS - photos.length - (expense ? (state!.photos[expense.id]?.length ?? 0) : 0)}
            onAdd={(more) => setPhotos((list) => [...list, ...more])}
            onPreparing={setPreparing}
            disabled={saving}
          />
        </div>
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
            onShow={() => {
              flushSync(() => setPeopleOpen(true));
              if (!goToItems(splitBox.current!)) splitBox.current!.querySelector<HTMLElement>("fieldset button")?.focus();
            }}
          />
        ) : (
          <PendingPhotos photos={photos} onRemove={removePhoto} />
        )}
      </div>
    );
  // With more in it, all of it can still be seen.
  const amountSize = (bill ? 0 : amount.length) > 9 ? "text-xl" : "text-[1.75rem] @xs:text-lead";
  const amountLook = cx("h-16 font-semibold tracking-tight tabular placeholder:font-medium placeholder:text-field", amountSize);

  return (
    <Modal
      open
      wide
      full
      onClose={close}
      title={
        schedule ? "Edit what repeats" : income ? (expense ? "Edit money back" : "Add money back") : expense ? "Edit expense" : waiting ? "Expense to be sent" : "Add an expense"
      }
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
        <form
          ref={form}
          id="expense-form"
          onSubmit={submit}
          className={cx(
            "space-y-4 [&_:is(button,input,select,textarea)]:scroll-mb-32",
            // The error at its end. The shadow covers what scrolls behind it, all around.
            "[&>p]:sticky [&>p]:bottom-0 [&>p]:z-20 [&>p]:shadow-[0.75rem_0_0_0.5rem_var(--surface),-0.75rem_0_0_0.5rem_var(--surface),0_1rem_0_0.5rem_var(--surface)]",
          )}
        >
          {waiting?.refused && (
            <div>
              <ErrorText>Not saved: {waiting.refused.message}</ErrorText>
            </div>
          )}
          {schedule && <Notice>This changes the ones still to come. Expenses that are already there stay as they are.</Notice>}
          {income && (
            <Notice>
              <b className="font-semibold">Money back.</b> A refund, a returned deposit or other money the group got. Whoever received it owes the others their share.
            </Notice>
          )}

          <div>
            <label htmlFor={amountId} className="mb-1.5 block text-sm font-semibold">
              Amount
            </label>
            <div className="flex flex-wrap gap-2 [&>output]:text-left">
              {/* What repeats can't have a rate for days to come. */}
              {!schedule && (
                <div className="w-23 shrink-0">
                  <CurrencySelect value={currency} onChange={changeCurrency} className="h-16 font-semibold" />
                </div>
              )}
              {bill ? (
                <Input
                  id={amountId}
                  readOnly
                  aria-label={`Amount (${currency})`}
                  value={amountPaid > 0 ? unitToInput(amountPaid, unit) : ""}
                  placeholder={unitToInput(0, unit)}
                  className={cx(amountLook, "min-w-0 flex-1 border-transparent bg-subtle")}
                />
              ) : (
                <AmountInput
                  id={amountId}
                  name="amount"
                  // An amount and a word is all that most need. What's changed later can be anything.
                  autoFocus={!source}
                  label={`Amount (${currency})`}
                  value={amount}
                  onChange={setAmount}
                  fmt={fmt}
                  decimals={unit.decimals}
                  placeholder={unitToInput(0, unit)}
                  className={amountLook}
                  wrapperClassName="min-w-0 flex-1"
                />
              )}
            </div>
            {bill && <p className="mt-1.5 text-small text-muted">From the items below</p>}
          </div>

          {notForeign ? (
            <div>
              <ErrorText>
                {notForeign} Choose {own} as the currency, or add it each time.
              </ErrorText>
            </div>
          ) : (
            foreign && (
              <ExchangeFields
                key={`${currency} ${own}`}
                currency={currency}
                date={date}
                storedFor={original?.rate ? `${original.currency} ${firstDate}` : null}
                amount={amountPaid}
                draft={rate}
                onChange={setRate}
              />
            )
          )}

          <Field label="Description">
            <Input
              name="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={income ? "Refund, returned deposit…" : "Dinner, groceries, rent…"}
              maxLength={120}
            />
          </Field>

          <Disclosure
            label={peopleInWords}
            summary={peopleOpen ? undefined : "Change"}
            open={peopleOpen}
            onOpenChange={setPeopleOpen}
            // The label is a sentence here, so that's what gets the room.
            className={cx(
              "[&>button]:min-h-13 [&>button]:bg-subtle [&>button]:px-3.5 [&>button]:py-2 [&>div]:pt-4 [&>div]:pb-1",
              "[&>button>span:first-child]:flex-1 [&>button>span:first-child]:shrink [&>button>span:first-child]:text-body [&>button>span:first-child]:font-medium [&>button>span:first-child]:text-balance [&>button>span:first-child]:break-words",
              "[&>button>span:nth-child(2)]:flex-none [&>button>span:nth-child(2)]:font-semibold [&>button>span:nth-child(2)]:text-link",
            )}
          >
            <div className="space-y-6">
              <div ref={payersBox} className="space-y-4">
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
                {several && (
                  <PayersEditor
                    people={people}
                    paid={paid}
                    first={paidBy}
                    onChange={(change) => setPaid((p) => ({ ...p, ...change }))}
                    amount={amountPaid}
                    unit={unit}
                    income={income}
                  />
                )}
              </div>

              {initialPicks && bill && (
                <Notice tone={notPicked.length ? "alert" : "info"}>
                  <p>The people on the items are the ones who picked them. Look them over and save: that ends the link.</p>
                  {notPicked.length > 0 && (
                    <p className="mt-1 font-semibold">
                      Nobody is on {joinNames(notPicked)}. Choose who had {notPicked.length === 1 ? "it" : "them"}.
                    </p>
                  )}
                </Notice>
              )}

              <div ref={splitBox}>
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
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                        <p className="min-w-40 flex-1 text-small font-medium text-alert">{difference}</p>
                        {amountPaid > 0 && (
                          <Button ref={takeTotal} type="button" size="sm" onClick={() => setAmount("")}>
                            Use {fmt(amountPaid)} as the amount
                          </Button>
                        )}
                      </div>
                    ),
                  }}
                />
              </div>
            </div>
          </Disclosure>

          <div className="grid grid-cols-2 gap-3">
            <Field label={schedule ? "Next one on" : repeats ? "First one on" : "Date"}>
              <Input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                min={schedule ? [schedule.next_date, today()].sort()[0] : repeats ? daysAgo(MAX_DAYS_BACK) : undefined}
                required
              />
            </Field>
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

          {receipt}

          <Disclosure
            label="More options"
            summary={chosenMore.join(" · ") || (canRepeat ? "Repeat, notes, money back" : "Notes, money back")}
            open={moreOpen}
            onOpenChange={setMoreOpen}
            className="border-t-2 border-rule pt-2"
          >
            <div className="space-y-4 pt-1">
              {canRepeat && (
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
                        <Input type="date" name="end" value={endDate} onChange={(e) => setEndDate(e.target.value)} min={date} />
                      </Field>
                    )}
                  </div>
                  {repeats && <p className="mt-2 text-small text-muted">{repeatHint(repeat, date, !schedule)}</p>}
                </div>
              )}

              <Field label="Notes (optional)">
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={2}
                  maxLength={1000}
                  readOnly={saving}
                  className={cx(inputClass, "h-auto py-2.5")}
                  placeholder="Anything worth remembering"
                />
              </Field>

              <div>
                <p className="mb-1.5 text-sm font-semibold">Kind</p>
                <Segmented
                  options={[
                    { id: "expense", label: "Expense" },
                    { id: "income", label: "Money back" },
                  ]}
                  value={kind}
                  onChange={(k) => setKind(k as ExpenseKind)}
                />
                {!income && <p className="mt-2 text-small text-muted">Money back is a refund, a returned deposit or other money the group got.</p>}
              </div>
            </div>
          </Disclosure>

          <ErrorText ref={errorBox}>{error}</ErrorText>
        </form>
      </Locked>
    </Modal>
  );
}

/** What to say about a new expense that changed someone's balance by this much. */
function addedInWords(change: number, income: boolean, fmt: (cents: number) => string) {
  if (!change) return "Added.";
  return `Added. ${change > 0 ? (income ? "You're owed" : "You lent") : income ? "You owe" : "You borrowed"} ${fmt(Math.abs(change))}.`;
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
