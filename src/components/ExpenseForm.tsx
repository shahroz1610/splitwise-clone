"use client";

import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { GENERAL } from "@/lib/categories";
import { centsToInput, parseDecimal } from "@/lib/money";
import { computeSplits, splitRemaining } from "@/lib/splits";
import type { Expense, ExpenseInput, SplitType } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { useGroup } from "./store";
import { Avatar, Button, cx, ErrorText, Field, Input, inputClass, Modal, Select, today } from "./ui";

const SPLIT_TABS: { id: SplitType; label: string; hint: string }[] = [
  { id: "equal", label: "Equally", hint: "Split evenly between the selected people." },
  { id: "exact", label: "Exact", hint: "Enter how much each person owes." },
  { id: "percent", label: "Percent", hint: "Enter each person's percentage." },
  { id: "shares", label: "Shares", hint: "e.g. 2 shares for a couple, 1 for a single." },
];

/** What someone typed next to a person: 0 when blank, NaN when it isn't a number (or, for money, not a clear one). */
function entryValue(text: string | undefined, type: SplitType) {
  if (!text?.trim()) return 0;
  return type === "exact" ? readAmount(text).cents / 100 : parseDecimal(text);
}

export function ExpenseForm({ expense, onClose }: { expense: Expense | null; onClose: () => void }) {
  const { activeMembers, state, member, category: categoryOf, meId, api, fmt } = useGroup();
  const currency = state?.settings.currency ?? "USD";

  // People shown in the form: everyone active, plus archived people already on this expense.
  const people = useMemo(() => {
    const ids = new Set(activeMembers.map((m) => m.id));
    const extra = (expense?.splits.map((s) => s.member_id) ?? [])
      .concat(expense ? [expense.paid_by] : [])
      .filter((id) => !ids.has(id))
      .map((id) => member(id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m));
    return [...activeMembers, ...extra.filter((m, i, a) => a.findIndex((x) => x.id === m.id) === i)];
  }, [activeMembers, expense, member]);

  const [description, setDescription] = useState(expense?.description ?? "");
  const [amount, setAmount] = useState(expense ? centsToInput(expense.amount_cents) : "");
  const [paidBy, setPaidBy] = useState(expense?.paid_by ?? meId ?? activeMembers[0]?.id ?? "");
  const [category, setCategory] = useState(expense?.category ?? GENERAL);
  const [date, setDate] = useState(expense?.expense_date ?? today());
  const [notes, setNotes] = useState(expense?.notes ?? "");
  const [splitType, setSplitType] = useState<SplitType>(expense?.split_type ?? "equal");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(expense ? expense.splits.map((s) => s.member_id) : activeMembers.map((m) => m.id)));
  const [values, setValues] = useState<Record<string, string>>(() => {
    if (!expense || expense.split_type === "equal") return {};
    return Object.fromEntries(expense.splits.map((s) => [s.member_id, s.input_value == null ? "" : String(s.input_value)]));
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { cents: amountCents, error: unclearAmount } = readAmount(amount);

  const entries = useMemo(() => {
    if (splitType === "equal") return people.filter((p) => selected.has(p.id)).map((p) => ({ member_id: p.id, value: 0 }));
    // Only blank or zero leaves someone out. Unreadable text stays in as NaN, which computeSplits reports.
    return people.map((p) => ({ member_id: p.id, value: entryValue(values[p.id], splitType) })).filter((e) => e.value !== 0);
  }, [splitType, people, selected, values]);

  const preview = useMemo(() => (amountCents > 0 ? computeSplits(amountCents, splitType, entries) : null), [amountCents, splitType, entries]);
  const shareOf = (id: string) => (preview?.ok ? preview.shares.find((s) => s.member_id === id)?.share_cents : undefined);

  function changeType(t: SplitType) {
    setSplitType(t);
    if (t === "shares") {
      setValues(Object.fromEntries(people.map((p) => [p.id, selected.has(p.id) ? "1" : ""])));
    } else if (t === "exact" || t === "percent") {
      setValues({});
    }
  }

  const remaining = (() => {
    const sum = entries.reduce((a, e) => a + e.value, 0);
    if (Number.isNaN(sum)) return null;
    if (splitType === "exact" && amountCents > 0) {
      const left = amountCents - Math.round(sum * 100);
      return left === 0 ? null : `${fmt(Math.abs(left))} ${left > 0 ? "left" : "over"}`;
    }
    if (splitType === "percent") {
      const left = Math.round((100 - sum) * 100) / 100;
      return left === 0 ? null : `${Math.abs(left)}% ${left > 0 ? "left" : "over"}`;
    }
    return null;
  })();

  // Sharing out what's left, for the splits where every number is typed. Chosen people are the ones ticked under "Equally",
  // plus anyone who has something next to them.
  const rest =
    splitType === "exact" || splitType === "percent"
      ? splitRemaining(
          splitType,
          amountCents,
          people
            .filter((p) => selected.has(p.id) || values[p.id]?.trim())
            .map((p) => ({ member_id: p.id, value: values[p.id]?.trim() ? entryValue(values[p.id], splitType) : null })),
        )
      : null;

  function giveRest(to: Map<string, number>) {
    setValues((v) => ({ ...v, ...Object.fromEntries([...to].map(([id, value]) => [id, splitType === "exact" ? value.toFixed(2) : String(value)])) }));
  }

  function restLabel(left: number, to: string[]) {
    const amount = splitType === "exact" ? fmt(Math.round(left * 100)) : `${left}%`;
    return to.length === 1 ? `Give the remaining ${amount} to ${member(to[0])?.name}` : `Split the remaining ${amount} between ${to.length} people`;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!description.trim()) return setError("Add a description.");
    if (!(amountCents > 0)) return setError(unclearAmount ?? "Enter an amount greater than zero.");
    if (!paidBy) return setError("Choose who paid.");
    const unclear = splitType === "exact" && people.map((p) => readAmount(values[p.id] ?? "").error).find(Boolean);
    if (unclear) return setError(unclear);
    if (preview && !preview.ok) return setError(preview.error);

    const payload: ExpenseInput = {
      description: description.trim(),
      amount_cents: amountCents,
      paid_by: paidBy,
      category,
      split_type: splitType,
      expense_date: date,
      notes: notes.trim() || null,
      entries,
    };
    setSaving(true);
    try {
      await api(expense ? "PUT" : "POST", expense ? `/expenses/${expense.id}` : "/expenses", { ...payload });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={expense ? "Edit expense" : "Add an expense"}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="expense-form" variant="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <form id="expense-form" onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_9rem]">
          <Field label="Description">
            <Input autoFocus value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Dinner, groceries, rent…" maxLength={120} />
          </Field>
          <Field label={`Amount (${currency})`}>
            <AmountInput label={`Amount (${currency})`} value={amount} onChange={setAmount} fmt={fmt} placeholder="0.00" className="tabular text-right" />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="Paid by">
            <Select value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === meId ? `${p.name} (you)` : p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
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

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-medium text-muted">Split</span>
            {remaining && <span className="text-xs font-medium text-owe">{remaining}</span>}
          </div>
          <div className="mb-2 grid grid-cols-4 rounded-lg bg-subtle p-1 text-[13px]">
            {SPLIT_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => changeType(t.id)}
                className={cx("rounded-md py-1.5 font-medium transition-colors", splitType === t.id ? "bg-surface shadow-sm" : "text-muted hover:text-fg")}
              >
                {t.label}
              </button>
            ))}
          </div>
          <p className="mb-2 text-xs text-muted">{SPLIT_TABS.find((t) => t.id === splitType)!.hint}</p>

          <ul className="divide-y divide-border rounded-lg border border-border">
            {people.map((p) => {
              const share = shareOf(p.id);
              const value = splitType === "equal" ? 0 : entryValue(values[p.id], splitType);
              const isIn = splitType === "equal" ? selected.has(p.id) : value > 0;
              const field = {
                value: values[p.id] ?? "",
                placeholder: "0",
                className: cx("h-8 text-right tabular", splitType === "exact" ? "pr-10" : "pr-8", Number.isNaN(value) && "border-owe text-owe"),
                "aria-invalid": Number.isNaN(value),
              };
              const setValue = (text: string) => setValues((v) => ({ ...v, [p.id]: text }));
              const unit = (
                <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted">
                  {splitType === "percent" ? "%" : splitType === "shares" ? "sh" : currency}
                </span>
              );
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  {splitType === "equal" ? (
                    <button
                      type="button"
                      onClick={() =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (n.has(p.id)) n.delete(p.id);
                          else n.add(p.id);
                          return n;
                        })
                      }
                      className="flex flex-1 items-center gap-3 text-left"
                    >
                      <span className={cx("flex h-5 w-5 items-center justify-center rounded-md border", isIn ? "border-fg bg-fg text-bg" : "border-border")}>
                        {isIn && <Check size={13} strokeWidth={3} />}
                      </span>
                      <Avatar member={p} size={26} />
                      <span className="text-sm">{p.name}</span>
                    </button>
                  ) : (
                    <>
                      <Avatar member={p} size={26} />
                      <span className={cx("min-w-0 flex-1 text-sm break-words", !isIn && "text-muted")}>{p.name}</span>
                      {splitType === "exact" ? (
                        <AmountInput {...field} label={`${p.name} exact`} onChange={setValue} fmt={fmt} suffix={unit} wrapperClassName="w-32 shrink-0" />
                      ) : (
                        <div className="relative w-24 shrink-0">
                          <Input {...field} inputMode="decimal" onChange={(e) => setValue(e.target.value)} aria-label={`${p.name} ${splitType}`} />
                          {unit}
                        </div>
                      )}
                    </>
                  )}
                  <span className={cx("w-16 shrink-0 text-right text-xs tabular sm:w-20 sm:text-sm", isIn ? "" : "text-muted")}>
                    {share !== undefined && isIn ? fmt(share) : "—"}
                  </span>
                </li>
              );
            })}
          </ul>
          {rest && !(rest.ok && rest.left === 0) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button type="button" size="sm" disabled={!rest.ok} onClick={() => rest.ok && giveRest(rest.values)}>
                {rest.ok ? restLabel(rest.left, [...rest.values.keys()]) : "Split the remaining amount"}
              </Button>
              {!rest.ok && <span className="text-xs text-muted">{rest.error}</span>}
            </div>
          )}
        </div>

        <Field label="Notes (optional)">
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            maxLength={1000}
            className={cx(inputClass, "h-auto py-2")}
            placeholder="Anything worth remembering"
          />
        </Field>

        <ErrorText>{error}</ErrorText>
      </form>
    </Modal>
  );
}
