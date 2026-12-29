"use client";

import { ArrowRight } from "lucide-react";
import type { Payment } from "@/lib/types";
import { DELETED, DetailButtons, LeadAmount, SAID_DELETED, Section } from "./Details";
import { useGroup } from "./store";
import { Avatar, ErrorText, formatDate, Modal } from "./ui";

export function PaymentDetail({ payment: opened, onClose }: { payment: Payment; onClose: () => void }) {
  const { state, asOf, member, meId, fmt, api, setDialog, say } = useGroup();
  const current = state!.payments.find((p) => p.id === opened.id);
  /** As it is now: what was opened may be from before someone changed it. */
  const payment = current ?? opened;
  const deleted = !current && !asOf;
  const { from_member: from, to_member: to, parts, deleted_parts } = payment;
  const name = (id: string, me: string) => (id === meId ? me : (member(id)?.name ?? "Deleted person"));
  const rest = payment.amount_cents - parts.reduce((a, p) => a + p.amount_cents, 0);
  const day = { dateStyle: "medium" } as Intl.DateTimeFormatOptions;

  async function remove() {
    await api("DELETE", `/payments/${payment.id}`);
    say(SAID_DELETED);
    onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Payment details"
      footer={<DetailButtons question="Delete this payment?" deleted={deleted} onEdit={() => setDialog({ kind: "payment", payment })} remove={remove} />}
    >
      {deleted && (
        <div className="mb-4">
          <ErrorText>{DELETED}</ErrorText>
        </div>
      )}
      <div className="flex items-center gap-2.5" aria-hidden>
        <Avatar member={member(from)} size={40} />
        <ArrowRight size={20} className="text-muted" />
        <Avatar member={member(to)} size={40} />
      </div>
      <p className="mt-4 mb-1 font-semibold break-words">
        {name(from, "You")} paid {name(to, "you")}{" "}
      </p>
      {/* It's settled, so nobody owes this. */}
      <LeadAmount cents={payment.amount_cents} />
      <p className="mt-2 text-muted">{formatDate(payment.payment_date)}</p>

      {payment.note && (
        <Section title="Note">
          <p className="mt-1.5 break-words whitespace-pre-wrap">{payment.note}</p>
        </Section>
      )}

      {parts.length + deleted_parts.length > 0 && (
        <Section title="What it was for">
          {parts.length > 0 && (
            <ul className="mt-1.5">
              {parts.map((p) => {
                // The two may have been loaded a moment apart.
                const expense = state!.expenses.find((e) => e.id === p.expense_id);
                return (
                  <li key={p.expense_id} className="flex items-start justify-between gap-3 py-1.5">
                    <span className="min-w-0">
                      <span className="block break-words">{expense?.description ?? "An expense"}</span>
                      {expense && <span className="block text-small text-muted">{formatDate(expense.expense_date)}</span>}
                    </span>{" "}
                    <span className="shrink-0 font-semibold tabular">{fmt(p.amount_cents)}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-1.5 space-y-1.5 text-small text-muted">
            {parts.length > 0 && rest > 0 && <p>The other {fmt(rest)} counts as a payment that isn&apos;t for any expense.</p>}
            {deleted_parts.map((d, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: there's nothing else to tell them apart
              <p key={i}>
                {fmt(d.amount_cents)} was for “{d.description}”, which is deleted. It counts again if that&apos;s restored.
              </p>
            ))}
          </div>
        </Section>
      )}

      <p className="-mx-5 mt-5 border-t-2 border-rule px-5 pt-4 text-small text-muted">
        Added {formatDate(payment.created_at, day)}
        {payment.updated_at !== payment.created_at && ` · edited ${formatDate(payment.updated_at, day)}`}
      </p>
    </Modal>
  );
}
