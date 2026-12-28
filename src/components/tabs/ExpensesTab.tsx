"use client";

import { Banknote, CircleCheck, MessageCircle, Paperclip, Pencil, Plus, Receipt, Repeat, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { balanceChange } from "@/lib/balances";
import { categoryIcon } from "@/lib/categories";
import { formatOriginal } from "@/lib/currency";
import { shortNames } from "@/lib/names";
import type { Expense, Payment } from "@/lib/types";
import { SchedulesCard } from "../Schedules";
import { useGroup } from "../store";
import { Button, Card, cx, Empty, formatDate, Input, Select } from "../ui";
import { WaitingCard } from "../Waiting";

type Row = { kind: "expense"; date: string; created: string; item: Expense } | { kind: "payment"; date: string; created: string; item: Payment };

export function ExpensesTab({ onAdd }: { onAdd: () => void }) {
  const { state, member, waiting, setDialog } = useGroup();
  const waitingCard = <WaitingCard list={waiting} onCorrect={(w) => setDialog({ kind: "waiting", waiting: w })} />;
  const [query, setQuery] = useState("");
  const [chosenCategory, setCategory] = useState("all");
  const [chosenPerson, setPersonId] = useState("all");
  // Someone may have removed either in the meantime.
  const category = state!.categories.some((c) => c.id === chosenCategory) ? chosenCategory : "all";
  const personId = member(chosenPerson) ? chosenPerson : "all";

  const months = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows: Row[] = [
      ...state!.expenses.map((e) => ({ kind: "expense" as const, date: e.expense_date, created: e.created_at, item: e })),
      ...(category === "all" ? state!.payments.map((p) => ({ kind: "payment" as const, date: p.payment_date, created: p.created_at, item: p })) : []),
    ]
      .filter((r) => {
        if (r.kind === "expense") {
          const e = r.item;
          if (category !== "all" && e.category !== category) return false;
          if (personId !== "all" && ![...e.payers, ...e.splits].some((x) => x.member_id === personId)) return false;
          if (q && !`${e.description}\n${e.notes ?? ""}\n${e.kind === "income" ? "money back income refund" : ""}`.toLowerCase().includes(q)) return false;
        } else {
          const p = r.item;
          if (personId !== "all" && p.from_member !== personId && p.to_member !== personId) return false;
          if (q) {
            const text = `${member(p.from_member)?.name} ${member(p.to_member)?.name} ${p.note ?? ""} payment settle`.toLowerCase();
            if (!text.includes(q)) return false;
          }
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));

    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const key = r.date.slice(0, 7);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    return [...groups];
  }, [state, query, category, personId, member]);

  const hasAny = state!.expenses.length + state!.payments.length > 0;

  if (!hasAny) {
    return (
      <div className="space-y-5">
        {waitingCard}
        <SchedulesCard />
        <Card>
          <Empty icon={<Receipt size={22} />} title="No expenses yet">
            {state!.members.length === 0 ? "Start by adding people in the People tab." : "Add the first shared expense to start tracking balances."}
            <div className="mt-4">
              <Button variant="primary" onClick={onAdd}>
                <Plus size={16} /> Add expense
              </Button>
            </div>
          </Empty>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {waitingCard}
      <SchedulesCard />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_11rem_11rem]">
        <div className="relative col-span-2 sm:col-span-1">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search expenses" className="pl-9" />
        </div>
        <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="all">All categories</option>
          {state!.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
        <Select value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Filter by person">
          <option value="all">Everyone</option>
          {state!.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      </div>

      {months.length === 0 && <p className="py-10 text-center text-sm text-muted">Nothing matches those filters.</p>}

      {months.map(([month, rows]) => (
        <section key={month}>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{formatDate(`${month}-01`, { month: "long", year: "numeric" })}</h3>
          <Card className="divide-y divide-border overflow-hidden">
            {rows.map((r) => (r.kind === "expense" ? <ExpenseRow key={r.item.id} e={r.item} /> : <PaymentRow key={r.item.id} p={r.item} />))}
          </Card>
        </section>
      ))}
    </div>
  );
}

function DateBadge({ date }: { date: string }) {
  return (
    <div className="w-9 shrink-0 text-center leading-none text-muted">
      <div className="text-[10px] uppercase">{formatDate(date, { month: "short" })}</div>
      <div className="mt-0.5 text-base font-medium text-fg tabular">{formatDate(date, { day: "numeric" })}</div>
    </div>
  );
}

function ExpenseRow({ e }: { e: Expense }) {
  const { state, member, category, meId, fmt, debtsOn, hasParts, setDialog } = useGroup();
  const comments = state!.comment_counts[e.id] ?? 0;
  const photos = state!.photos[e.id]?.length ?? 0;
  // Only by payments that say so. Without any, this says nothing about whether it's settled.
  const paidBack = hasParts(e.id) && debtsOn(e).every((d) => d.covered === d.amount);
  const cat = category(e.category);
  const Icon = categoryIcon(cat.icon);
  // Me first, because only the first name is sure to be shown.
  const payers = e.payers
    .toSorted((a, b) => Number(b.member_id === meId) - Number(a.member_id === meId))
    .map((p) => (p.member_id === meId ? "You" : (member(p.member_id)?.name ?? "?")));

  // How this expense affects the person we're viewing as.
  let right: { label: string; amount?: number; tone?: "owe" | "owed" } = { label: "" };
  if (meId) {
    const change = balanceChange(e, meId);
    const income = e.kind === "income";
    if (change > 0) right = { label: income ? "you're owed" : "you lent", amount: change, tone: "owed" };
    else if (change < 0) right = { label: income ? "you owe" : "you borrowed", amount: -change, tone: "owe" };
    else if (!e.payers.some((p) => p.member_id === meId)) right = { label: "not involved" };
    else right = { label: e.payers.length > 1 ? "you're even" : "just you" };
  }

  return (
    <button type="button" onClick={() => setDialog({ kind: "expense-detail", expense: e })} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-subtle/60">
      <DateBadge date={e.expense_date} />
      <span className="rounded-lg p-2" style={{ background: `${cat.color}1f`, color: cat.color }}>
        <Icon size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{e.description}</span>
          {e.schedule_id && (
            <span className="shrink-0 text-muted">
              <Repeat size={12} aria-hidden />
              <span className="sr-only">Repeating</span>
            </span>
          )}
          {paidBack && (
            <span className="shrink-0 text-muted" title="Marked as paid back">
              <CircleCheck size={12} aria-hidden />
              <span className="sr-only">Marked as paid back</span>
            </span>
          )}
          {photos > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-xs font-normal text-muted">
              <Paperclip size={12} aria-hidden />
              {photos}
              <span className="sr-only">{photos === 1 ? "photo" : "photos"}</span>
            </span>
          )}
          {comments > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-xs font-normal text-muted">
              <MessageCircle size={12} aria-hidden />
              {comments}
              <span className="sr-only">{comments === 1 ? "comment" : "comments"}</span>
            </span>
          )}
        </p>
        <p className={cx("text-xs text-muted", !e.original && "truncate")}>
          {shortNames(payers)} {e.kind === "income" ? <span className="text-owed">got back</span> : "paid"} <span className="tabular">{fmt(e.amount_cents)}</span>
          {/* On a phone that's a line of its own. */}
          {e.original && (
            <>
              {" · "}
              <span className="whitespace-nowrap tabular">{formatOriginal(e.original)}</span>
            </>
          )}
        </p>
      </div>
      {meId ? (
        <div className="shrink-0 text-right">
          <p className={cx("text-[11px]", right.tone === "owe" ? "text-owe" : right.tone === "owed" ? "text-owed" : "text-muted")}>{right.label}</p>
          {right.amount !== undefined && <p className={cx("text-sm font-medium tabular", right.tone === "owe" ? "text-owe" : "text-owed")}>{fmt(right.amount)}</p>}
        </div>
      ) : (
        <p className="shrink-0 text-sm font-medium tabular">{fmt(e.amount_cents)}</p>
      )}
    </button>
  );
}

function PaymentRow({ p }: { p: Payment }) {
  const { state, member, meId, fmt, tryApi, setDialog } = useGroup();
  const [confirm, setConfirm] = useState(false);
  const name = (id: string) => (id === meId ? "You" : (member(id)?.name ?? "?"));
  const paidFor = p.parts.flatMap((x) => state!.expenses.find((e) => e.id === x.expense_id)?.description ?? []);
  const about = [paidFor.length > 0 && `For ${shortNames(paidFor)}`, p.note].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <DateBadge date={p.payment_date} />
      <span className="rounded-lg bg-owed-soft p-2 text-owed">
        <Banknote size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          <b className="font-medium">{name(p.from_member)}</b> paid <b className="font-medium">{name(p.to_member) === "You" ? "you" : name(p.to_member)}</b>{" "}
          <span className="tabular">{fmt(p.amount_cents)}</span>
        </p>
        {confirm ? <p className="text-xs text-muted">You can restore it from Activity.</p> : about && <p className="truncate text-xs text-muted">{about}</p>}
      </div>
      {confirm ? (
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
            Keep
          </Button>
          <Button size="sm" variant="danger" onClick={() => tryApi("DELETE", `/payments/${p.id}`)}>
            Delete
          </Button>
        </div>
      ) : (
        <div className="flex">
          <button
            type="button"
            onClick={() => setDialog({ kind: "payment", payment: p })}
            className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-fg"
            aria-label="Edit payment"
          >
            <Pencil size={15} />
          </button>
          <button type="button" onClick={() => setConfirm(true)} className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-danger" aria-label="Delete payment">
            <Trash2 size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
