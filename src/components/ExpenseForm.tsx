"use client";

import { useMemo, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { GENERAL } from "@/lib/categories";
import { usableDefault } from "@/lib/default-split";
import { centsToInput } from "@/lib/money";
import { computeSplits } from "@/lib/splits";
import type { Expense, ExpenseInput } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { draftEntries, draftSplit, equalDraft, SplitEditor, unclearEntry } from "./SplitEditor";
import { useGroup } from "./store";
import { Button, cx, ErrorText, Field, Input, inputClass, Modal, Select, today } from "./ui";

export function ExpenseForm({ expense, onClose }: { expense: Expense | null; onClose: () => void }) {
  const { activeMembers, state, member, category: categoryOf, meId, api, fmt } = useGroup();
  const currency = state?.settings.currency ?? "USD";

  // Who the form opened with: everyone active, plus archived people already on this expense.
  const [initialPeople] = useState(() => {
    const onExpense = new Set(expense ? [...expense.splits.map((s) => s.member_id), expense.paid_by] : []);
    return [...activeMembers, ...[...onExpense].map((id) => member(id)).filter((m) => m?.archived)] as typeof activeMembers;
  });
  // They stay in it if someone else removes them in the meantime. Otherwise their part would silently go to the others.
  const people = useMemo(() => {
    const active = new Set(activeMembers.map((m) => m.id));
    return [...activeMembers, ...initialPeople.filter((m) => !active.has(m.id)).map((m) => ({ ...m, archived: true }))];
  }, [activeMembers, initialPeople]);

  const [description, setDescription] = useState(expense?.description ?? "");
  const [amount, setAmount] = useState(expense ? centsToInput(expense.amount_cents) : "");
  const [paidBy, setPaidBy] = useState(expense?.paid_by ?? meId ?? activeMembers[0]?.id ?? "");
  const [category, setCategory] = useState(expense?.category ?? GENERAL);
  const [date, setDate] = useState(expense?.expense_date ?? today());
  const [notes, setNotes] = useState(expense?.notes ?? "");
  const [split, setSplit] = useState(() => {
    if (expense)
      return draftSplit(
        expense.split_type,
        expense.splits.map((s) => ({ member_id: s.member_id, value: s.input_value })),
      );
    const usual = usableDefault(state!.default_split, activeMembers);
    return usual ? draftSplit(usual.split_type, usual.entries) : equalDraft(activeMembers);
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { cents: amountCents, error: unclearAmount } = readAmount(amount);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!description.trim()) return setError("Add a description.");
    if (!(amountCents > 0)) return setError(unclearAmount ?? "Enter an amount greater than zero.");
    if (!paidBy) return setError("Choose who paid.");
    const unclear = unclearEntry(split, people);
    if (unclear) return setError(unclear);
    const entries = draftEntries(split, people);
    const result = computeSplits(amountCents, split.type, entries);
    if (!result.ok) return setError(result.error);

    const payload: ExpenseInput = {
      description: description.trim(),
      amount_cents: amountCents,
      paid_by: paidBy,
      category,
      split_type: split.type,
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

        <SplitEditor people={people} draft={split} onChange={setSplit} amountCents={amountCents} />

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
