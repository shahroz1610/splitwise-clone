"use client";

import { useEffect, useRef, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { GENERAL } from "@/lib/categories";
import { usableDefault } from "@/lib/default-split";
import { centsToInput } from "@/lib/money";
import { MAX_PHOTOS, type NewPhoto } from "@/lib/photos";
import { computeSplits, payersError } from "@/lib/splits";
import type { Expense, ExpenseInput, ExpenseKind } from "@/lib/types";
import { AmountInput } from "./AmountInput";
import { draftPayers, PayersEditor } from "./PayersEditor";
import { AddPhotos, PendingPhotos, uploadError, uploadPhotos } from "./Photos";
import { draftEntries, draftSplit, equalDraft, SplitEditor, unclearEntry } from "./SplitEditor";
import { personName, useGroup, usePeople } from "./store";
import { Button, cx, ErrorText, Field, Input, inputClass, Modal, Segmented, Select, today } from "./ui";

/** Stands for no one in particular in the list of people. */
const SEVERAL = "several";

export function ExpenseForm({ expense, onClose }: { expense: Expense | null; onClose: () => void }) {
  const { activeMembers, state, category: categoryOf, meId, api, fmt } = useGroup();
  const currency = state?.settings.currency ?? "USD";

  const people = usePeople(expense ? [...expense.splits, ...expense.payers].map((x) => x.member_id) : []);

  const [kind, setKind] = useState<ExpenseKind>(expense?.kind ?? "expense");
  const income = kind === "income";
  const [description, setDescription] = useState(expense?.description ?? "");
  const [amount, setAmount] = useState(expense ? centsToInput(expense.amount_cents) : "");
  const [paidBy, setPaidBy] = useState(expense?.payers[0].member_id ?? meId ?? activeMembers[0]?.id ?? "");
  const [several, setSeveral] = useState(expense !== null && expense.payers.length > 1);
  /** With several payers, what's typed next to each. */
  const [paid, setPaid] = useState<Record<string, string>>(() => (several ? Object.fromEntries(expense!.payers.map((p) => [p.member_id, centsToInput(p.paid_cents)])) : {}));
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
  /** Photos to upload once the expense is saved. */
  const [photos, setPhotos] = useState<NewPhoto[]>([]);
  /** Set when the expense is saved but not all of its photos are. From then on it's only about those, so that nothing is saved twice. */
  const [savedId, setSavedId] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const { cents: amountCents, error: unclearAmount } = readAmount(amount);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!description.trim()) return setError("Add a description.");
    if (!(amountCents > 0)) return setError(unclearAmount ?? "Enter an amount greater than zero.");
    const payers = several ? draftPayers(paid, people) : [{ member_id: paidBy, paid_cents: amountCents }];
    const unclearPaid = several && people.map((p) => readAmount(paid[p.id] ?? "").error).find(Boolean);
    const wrongPayers = unclearPaid || payersError(kind, amountCents, payers);
    if (wrongPayers) return setError(wrongPayers);
    const unclear = unclearEntry(split, people);
    if (unclear) return setError(unclear);
    const entries = draftEntries(split, people);
    const result = computeSplits(amountCents, split.type, entries);
    if (!result.ok) return setError(result.error);

    const payload: ExpenseInput = {
      kind,
      description: description.trim(),
      amount_cents: amountCents,
      payers,
      category,
      split_type: split.type,
      expense_date: date,
      notes: notes.trim() || null,
      entries,
    };
    setSaving(true);
    try {
      const { id } = await api<{ id: string }>(expense ? "PUT" : "POST", expense ? `/expenses/${expense.id}` : "/expenses", { ...payload });
      await addPhotos(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      setSaving(false);
    }
  }

  async function addPhotos(id: string) {
    const { failed, reason } = await uploadPhotos(api, id, photos);
    // Someone who closed this in the meantime may have another dialog open by now.
    if (!mounted.current) return;
    if (!failed.length) return onClose();
    setPhotos(failed);
    setSavedId(id);
    setError(uploadError(failed, reason));
  }

  async function retry(id: string) {
    setError(null);
    setSaving(true);
    await addPhotos(id);
    setSaving(false);
  }

  if (savedId) {
    return (
      <Modal
        open
        wide
        onClose={onClose}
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

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={income ? (expense ? "Edit money back" : "Add money back") : expense ? "Edit expense" : "Add an expense"}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="expense-form" variant="primary" disabled={saving || preparing}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <form id="expense-form" onSubmit={submit} className="space-y-4">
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_9rem]">
          <Field label="Description">
            <Input
              autoFocus
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={income ? "Refund, returned deposit…" : "Dinner, groceries, rent…"}
              maxLength={120}
            />
          </Field>
          <Field label={`Amount (${currency})`}>
            <AmountInput label={`Amount (${currency})`} value={amount} onChange={setAmount} fmt={fmt} placeholder="0.00" className="tabular text-right" />
          </Field>
        </div>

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

        {several && (
          <PayersEditor people={people} paid={paid} first={paidBy} onChange={(change) => setPaid((p) => ({ ...p, ...change }))} amountCents={amountCents} income={income} />
        )}

        <SplitEditor people={people} draft={split} onChange={setSplit} amountCents={amountCents} income={income} />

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

        <div className="space-y-3">
          <p className="text-[13px] font-medium text-muted">Photos of the receipt (optional)</p>
          <PendingPhotos photos={photos} onRemove={saving ? undefined : (photo) => setPhotos((list) => list.filter((p) => p !== photo))} />
          <AddPhotos
            room={MAX_PHOTOS - photos.length - (expense ? (state!.photos[expense.id]?.length ?? 0) : 0)}
            onAdd={(more) => setPhotos((list) => [...list, ...more])}
            onPreparing={setPreparing}
            disabled={saving}
          />
        </div>

        <ErrorText>{error}</ErrorText>
      </form>
    </Modal>
  );
}
