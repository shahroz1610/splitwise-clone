"use client";

import { type Dispatch, type SetStateAction, useEffect, useId, useRef, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { convert, currencyChoices, currencyName, rateFor, readRate } from "@/lib/currency";
import { centsToInput } from "@/lib/money";
import { ApiError, request } from "@/lib/request";
import type { FoundRate, Original } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { useGroup } from "./store";
import { Button, formatDate, Input, Select } from "./ui";

/** An exchange rate while it's being filled in: either the rate is typed, or what it all came to. The other one follows from that. */
export interface RateDraft {
  rate: string;
  total: string;
  typed: "rate" | "total";
  /** What was looked up and taken over, or saved like that before. While the rate is still that one, it's known which day it is of. */
  found: (FoundRate & { saved?: true }) | null;
}

export const draftRate = (original?: Original): RateDraft => ({
  rate: original?.rate ?? "",
  total: "",
  typed: "rate",
  found: original?.rate_date ? { rate: original.rate, date: original.rate_date, saved: true } : null,
});

/** What an amount comes to with what's filled in. `cents` is NaN as long as that isn't clear. */
export function readExchange({ rate: text, total, typed, found }: RateDraft, amount: number, currency: string, own: string) {
  const none = (error: string | null) => ({ cents: NaN, rate: null, rateDate: null, error });
  let rate: string | null;
  if (typed === "total") {
    const { cents, error } = readAmount(total);
    if (!(cents > 0)) return none(error ?? "Enter what it came to as an amount greater than zero.");
    if (!(amount > 0)) return none(null);
    rate = rateFor({ amount, currency }, cents, own);
    if (!rate) return none(`There's no exchange rate that gives exactly this in ${own}.`);
  } else {
    if (!text.trim()) return none(null);
    const read = readRate(text);
    if (!read.rate) return none(read.error);
    rate = read.rate;
  }
  return { cents: amount > 0 ? convert({ amount, currency, rate }, own) : NaN, rate, rateDate: rate === found?.rate ? found.date : null, error: null };
}

/** What an expense was paid in. The group's own currency comes first, then what it used before. */
export function CurrencySelect({ value, onChange, className }: { value: string; onChange: (currency: string) => void; className?: string }) {
  const { settings, expenses } = useGroup().state!;
  const own = settings.currency;
  const { recent, others } = currencyChoices(
    own,
    expenses.flatMap((e) => e.original?.currency ?? []),
  );
  // Closed there's only room for the code.
  const option = (c: string) => (
    <option key={c} value={c}>
      {c === value ? c : `${c} – ${currencyName(c)}`}
    </option>
  );
  return (
    <Select aria-label="Currency" value={value} onChange={(e) => onChange(e.target.value)} className={className}>
      {[own, ...recent].map(option)}
      <optgroup label="Others">{others.map(option)}</optgroup>
    </Select>
  );
}

type Lookup = { state: "loading" } | { state: "found"; found: FoundRate } | { state: "failed"; message: string; again: boolean };

/** To see and correct the rate, or what it all came to. It looks up a rate for the day, which is only filled in if there's nothing yet and nobody is about to type, and offered otherwise. */
export function ExchangeFields({
  currency,
  date,
  storedFor,
  amount,
  draft,
  onChange,
}: {
  currency: string;
  /** The day of the expense. */
  date: string;
  /** The currency and day of an expense that has its rate already. There's nothing to look up for those. */
  storedFor: string | null;
  /** In the other currency, NaN while it can't be read. */
  amount: number;
  draft: RateDraft;
  onChange: Dispatch<SetStateAction<RateDraft>>;
}) {
  const { groupId, state, fmt } = useGroup();
  const own = state!.settings.currency;
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [tries, setTries] = useState(0);
  const id = useId();
  const fields = useRef<HTMLDivElement>(null);
  const isStored = storedFor === `${currency} ${date}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies(tries): asking again is what changes it
  useEffect(() => {
    setLookup(null);
    if (!date || isStored) return;
    // An answer for another currency or day than the one that's chosen by then is dropped.
    const asking = new AbortController();
    setLookup({ state: "loading" });
    // While someone types a date, there's one after each key.
    const timer = setTimeout(async () => {
      try {
        const found = await request<FoundRate>("GET", `/api/groups/${groupId}/rate?currency=${currency}&date=${date}`, undefined, asking.signal);
        if (asking.signal.aborted) return;
        setLookup({ state: "found", found });
        // Not under someone's fingers: what they type next would end up in it.
        if (fields.current?.contains(document.activeElement)) return;
        onChange((d) => (d.rate.trim() || d.total.trim() ? d : { rate: found.rate, total: "", typed: "rate", found }));
      } catch (err) {
        if (asking.signal.aborted) return;
        const answered = err instanceof ApiError;
        setLookup({
          state: "failed",
          message: answered ? err.message : "There's no connection, so the exchange rate couldn't be looked up. You can type it.",
          // Neither what isn't known nor what's used up for today changes by asking again.
          again: !answered || (err.status !== 404 && err.status !== 429),
        });
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      asking.abort();
    };
  }, [groupId, currency, date, isStored, tries, onChange]);

  const { cents, rate, rateDate, error } = readExchange(draft, amount, currency, own);
  const offer = lookup?.state === "found" && lookup.found.rate !== rate ? lookup.found : null;
  return (
    <div className="space-y-2">
      <div ref={fields} className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        <label htmlFor={`${id}-rate`} className="text-sm font-semibold">{`1 ${currency} in ${own}`}</label>
        <label htmlFor={`${id}-total`} className="text-sm font-semibold">{`Total in ${own}`}</label>
        <Input
          id={`${id}-rate`}
          inputMode="decimal"
          autoComplete="off"
          value={draft.typed === "rate" ? draft.rate : (rate ?? "")}
          onChange={(e) => {
            const { value } = e.target;
            onChange((d) => ({ ...d, rate: value, total: "", typed: "rate" }));
          }}
          placeholder={lookup?.state === "loading" ? "…" : "Exchange rate"}
          className="text-right tabular"
        />
        <AmountInput
          id={`${id}-total`}
          label={`Total in ${own}`}
          value={draft.typed === "total" ? draft.total : cents > 0 ? centsToInput(cents) : ""}
          // Without a total, it's the rate from before that counts again.
          onChange={(total) => onChange((d) => ({ ...d, total, typed: total.trim() ? "total" : "rate" }))}
          fmt={fmt}
          placeholder="0.00"
          className="text-right tabular"
        />
      </div>
      <div role="status" className="space-y-2 text-small text-muted">
        {error && <p className="font-medium text-alert">{error}</p>}
        {rateDate && (
          <p>
            {draft.found?.saved ? "It was saved as the rate for" : "The rate is from Frankfurter, for"} {formatDate(rateDate)}. Change it, or the total, if your bank used another
            one.
          </p>
        )}
        {lookup?.state === "loading" && <p>Looking up the exchange rate for {formatDate(date)}…</p>}
        {offer && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p>
              Frankfurter has {offer.rate} for {formatDate(offer.date)}.
            </p>
            <Button type="button" size="sm" onClick={() => onChange({ rate: offer.rate, total: "", typed: "rate", found: offer })}>
              Use {offer.rate}
            </Button>
          </div>
        )}
        {lookup?.state === "failed" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p>{lookup.message}</p>
            {lookup.again && (
              <Button type="button" size="sm" onClick={() => setTries((n) => n + 1)}>
                Try again
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
