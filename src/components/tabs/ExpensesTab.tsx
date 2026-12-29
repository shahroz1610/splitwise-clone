"use client";

import { Banknote, CircleCheck, type LucideIcon, MessageCircle, Paperclip, Plus, Receipt, Repeat, Search } from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import { balanceChange, signed } from "@/lib/balances";
import { categoryIcon, GENERAL } from "@/lib/categories";
import { formatOriginal } from "@/lib/currency";
import { formatMoney } from "@/lib/money";
import { joinNames, shortNames } from "@/lib/names";
import { coveredBy, debtsOn } from "@/lib/payback";
import type { Expense, GroupState, Payment } from "@/lib/types";
import { InviteCard } from "../Invite";
import { IconTile, SchedulesButton, SchedulesCard } from "../Schedules";
import { useGroup } from "../store";
import { Button, Card, cx, Empty, formatDate, Input, Money, SectionTitle, Select } from "../ui";
import { WaitingCard } from "../Waiting";

type Row = { kind: "expense"; date: string; created: string; item: Expense } | { kind: "payment"; date: string; created: string; item: Payment };

/** What the rows need to know. Unlike what useGroup gives them, it's the same until the group changes, so opening one doesn't render hundreds of them again. */
function lookUp({ viewer, settings, members, categories, expenses, payments, photos, comment_counts }: GroupState) {
  const names = new Map(members.map((m) => [m.id, m.name]));
  const byId = new Map(categories.map((c) => [c.id, c]));
  const descriptions = new Map(expenses.map((e) => [e.id, e.description]));
  const memberIds = members.map((m) => m.id);
  const covered = coveredBy(payments);
  return {
    meId: viewer.member_id,
    name: (id: string) => names.get(id) ?? "?",
    category: (id: string) => byId.get(id) ?? byId.get(GENERAL)!,
    description: (expenseId: string) => descriptions.get(expenseId),
    fmt: (cents: number) => formatMoney(cents, settings.currency),
    comments: (expenseId: string) => comment_counts[expenseId] ?? 0,
    photos: (expenseId: string) => photos[expenseId]?.length ?? 0,
    // Only by payments that say so. Without any, this says nothing about whether it's settled.
    isPaidBack: (e: Expense) => covered.has(e.id) && debtsOn(memberIds, e, covered).every((d) => d.covered === d.amount),
  };
}

interface RowProps<T> {
  item: T;
  group: ReturnType<typeof lookUp>;
  /** Whether it's the one that's shown next to the list. */
  open: boolean;
  onOpen: ReturnType<typeof useGroup>["setDialog"];
}

const FILTERS_ID = "expense-filters";

export function ExpensesTab({ onAdd }: { onAdd: () => void }) {
  const { state, member, waiting, dialog, setDialog, fmt } = useGroup();
  const [query, setQuery] = useState("");
  const [chosenCategory, setCategory] = useState("all");
  const [chosenPerson, setPersonId] = useState("all");
  const [showsFilters, setShowsFilters] = useState(false);
  const [showsSchedules, setShowsSchedules] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const filters = useRef<HTMLButtonElement>(null);
  // Someone may have removed either in the meantime.
  const chosen = state!.categories.find((c) => c.id === chosenCategory);
  const category = chosen?.id ?? "all";
  const person = member(chosenPerson);
  const personId = person?.id ?? "all";
  const q = query.trim();

  const months = useMemo(() => {
    const text = q.toLowerCase();
    const names = new Map(state!.members.map((m) => [m.id, m.name]));
    const rows: Row[] = [
      ...state!.expenses.map((e) => ({ kind: "expense" as const, date: e.expense_date, created: e.created_at, item: e })),
      ...(category === "all" ? state!.payments.map((p) => ({ kind: "payment" as const, date: p.payment_date, created: p.created_at, item: p })) : []),
    ]
      .filter((r) => {
        if (r.kind === "expense") {
          const e = r.item;
          if (category !== "all" && e.category !== category) return false;
          if (personId !== "all" && ![...e.payers, ...e.splits].some((x) => x.member_id === personId)) return false;
          if (text && !`${e.description}\n${e.notes ?? ""}\n${e.kind === "income" ? "money back income refund" : ""}`.toLowerCase().includes(text)) return false;
        } else {
          const p = r.item;
          if (personId !== "all" && p.from_member !== personId && p.to_member !== personId) return false;
          if (text && !`${names.get(p.from_member)} ${names.get(p.to_member)} ${p.note ?? ""} payment settle`.toLowerCase().includes(text)) return false;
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
    return [...groups].map(([month, rows]) => {
      const spent = rows.flatMap((r) => (r.kind === "expense" ? signed(r.item, r.item.amount_cents) : []));
      return { month, rows, spent: spent.length ? spent.reduce((a, b) => a + b, 0) : null };
    });
  }, [state, q, category, personId]);

  const group = useMemo(() => lookUp(state!), [state]);

  const waitingCard = <WaitingCard list={waiting} onCorrect={(w) => setDialog({ kind: "waiting", waiting: w })} />;
  const schedulesButton = <SchedulesButton open={showsSchedules} onChange={setShowsSchedules} className="min-h-11" />;

  if (state!.expenses.length + state!.payments.length === 0) {
    return (
      <div className="space-y-5">
        {waitingCard}
        {state!.schedules.length > 0 && (
          <>
            {schedulesButton}
            {showsSchedules && <SchedulesCard />}
          </>
        )}
        <NoExpenses onAdd={onAdd} />
      </div>
    );
  }

  const active = Number(category !== "all") + Number(personId !== "all");
  const wanted = [chosen?.label, person?.name, q && `“${q}”`].filter((w) => !!w) as string[];
  const found = months.reduce((n, m) => n + m.rows.length, 0);
  const without = category !== "all" && state!.payments.length > 0 && "Payments have no category, so they aren't shown.";

  function clear() {
    setQuery("");
    setCategory("all");
    setPersonId("all");
    // The button for this goes away. On a phone the search field would bring up its keyboard.
    [filters.current, search.current].find((el) => el && el.getClientRects().length > 0)?.focus();
  }

  const openId = dialog && "expense" in dialog ? dialog.expense?.id : dialog && "payment" in dialog ? dialog.payment.id : undefined;

  return (
    <div className="space-y-5">
      {waitingCard}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-24 flex-1">
            <Search size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              aria-label="Search expenses"
              enterKeyHint="search"
              className="h-11 pr-2 pl-9.5"
            />
          </div>
          <Button
            ref={filters}
            onClick={() => setShowsFilters(!showsFilters)}
            aria-expanded={showsFilters}
            aria-controls={FILTERS_ID}
            className={cx("min-h-11 shrink-0 px-3 @2xl:hidden", showsFilters && "bg-subtle")}
          >
            Filters{active > 0 && ` (${active})`}
          </Button>
          <div id={FILTERS_ID} className={cx("order-last basis-full grid-cols-2 gap-2 @2xl:order-none @2xl:flex @2xl:basis-auto", showsFilters ? "grid" : "hidden")}>
            <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category" className="h-11 @2xl:w-40">
              <option value="all">All categories</option>
              {state!.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
            <Select value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Filter by person" className="h-11 @2xl:w-36">
              <option value="all">Everyone</option>
              {state!.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </div>
          {schedulesButton}
        </div>
        {wanted.length > 0 && found > 0 && (
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 text-small break-words text-muted" aria-live="polite">
              {found} {found === 1 ? "match" : "matches"} for {joinNames(wanted)}. {without}
            </p>
            <Button size="sm" variant="ghost" onClick={clear} className="-mr-1 shrink-0 text-link">
              Clear
            </Button>
          </div>
        )}
      </div>

      {showsSchedules && <SchedulesCard />}

      {months.length === 0 && (
        <Card>
          <Empty icon={<Search size={24} />} title="Nothing matches those filters.">
            <p className="break-words">You&apos;re looking for {joinNames(wanted)}.</p>
            {without && <p>{without}</p>}
            <Button className="mt-4" onClick={clear}>
              Clear
            </Button>
          </Empty>
        </Card>
      )}

      {months.map(({ month, rows, spent }) => (
        <section key={month}>
          <div className="mb-2 flex items-baseline justify-between gap-3 text-small text-muted">
            <h2 className="font-semibold tracking-[0.04em] uppercase">{formatDate(`${month}-01`, { month: "long", year: "numeric" })}</h2>
            {spent !== null && wanted.length === 0 && (
              <p>
                <span className="font-semibold tabular">{fmt(Math.abs(spent))}</span> {spent < 0 ? "back" : "spent"}
              </p>
            )}
          </div>
          <Card className="overflow-hidden">
            {rows.map((r) =>
              r.kind === "expense" ? (
                <ExpenseRow key={r.item.id} item={r.item} group={group} open={r.item.id === openId} onOpen={setDialog} />
              ) : (
                <PaymentRow key={r.item.id} item={r.item} group={group} open={r.item.id === openId} onOpen={setDialog} />
              ),
            )}
          </Card>
        </section>
      ))}
    </div>
  );
}

function NoExpenses({ onAdd }: { onAdd: () => void }) {
  const { activeMembers, isAlone } = useGroup();
  const alone = activeMembers.length > 0 && isAlone;
  return (
    <>
      {alone && (
        <section className="space-y-3">
          <SectionTitle>Invite the others</SectionTitle>
          {/* It also leads to adding them only by name. */}
          <InviteCard />
        </section>
      )}
      <Card>
        <Empty icon={<Receipt size={24} />} title="No expenses yet">
          {activeMembers.length === 0 ? "Start by adding people under Balances." : "Add the first shared expense to start tracking balances."}
          <div className="mt-4">
            <Button onClick={onAdd}>
              <Plus size={18} aria-hidden /> Add expense
            </Button>
          </div>
        </Empty>
      </Card>
    </>
  );
}

// Kept, because each row needs them and there can be hundreds.
const monthOf = new Intl.DateTimeFormat(undefined, { month: "short" });
const dayOf = new Intl.DateTimeFormat(undefined, { day: "numeric" });

function DateBadge({ date }: { date: string }) {
  const day = new Date(`${date}T00:00:00`);
  return (
    <span className="w-7 shrink-0 text-center leading-none text-muted @md:w-9">
      <span className="block text-xs leading-none">{monthOf.format(day)}</span>{" "}
      <span className="mt-1 block text-base leading-none font-semibold text-fg tabular">{dayOf.format(day)}</span>
    </span>
  );
}

/** An expense or a payment: when, what, and at the right `end`, how much. That goes below the rest only if there'd be next to nothing left for it. */
function Entry({
  date,
  icon,
  color,
  open,
  onOpen,
  end,
  children,
}: {
  date: string;
  icon: LucideIcon;
  color: string;
  open: boolean;
  onOpen: () => void;
  end: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={open || undefined}
      className={cx("ui-row gap-2.5 border-rule px-3.5 -outline-offset-2 not-first:border-t-2 @max-[20rem]:gap-2 @max-[20rem]:px-3 @md:gap-3 @md:px-4", open && "lg:bg-subtle")}
    >
      <DateBadge date={date} />
      <IconTile icon={icon} color={color} className="@max-[20rem]:hidden" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-2.5 @max-[20rem]:gap-x-2">
        <span className="min-w-0 flex-1 basis-20">{children}</span>
        <span className="shrink-0 text-right">{end}</span>
      </span>
    </button>
  );
}

function Mark({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 text-small font-normal text-muted" title={title}>
      {children}
    </span>
  );
}

const ExpenseRow = memo(function ExpenseRow({ item: e, group, open, onOpen }: RowProps<Expense>) {
  const { meId, fmt } = group;
  const comments = group.comments(e.id);
  const photos = group.photos(e.id);
  const cat = group.category(e.category);
  // Me first, because only the first name is sure to be shown.
  const payers = e.payers.toSorted((a, b) => Number(b.member_id === meId) - Number(a.member_id === meId)).map((p) => (p.member_id === meId ? "You" : group.name(p.member_id)));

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
    <Entry
      date={e.expense_date}
      icon={categoryIcon(cat.icon)}
      color={cat.color}
      open={open}
      onOpen={() => onOpen({ kind: "expense-detail", expense: e })}
      end={
        meId ? (
          <>
            <span className="block text-small text-muted">{right.label}</span>
            {right.amount !== undefined && (
              <Money cents={right.amount} className={cx("block text-lg leading-snug font-semibold", right.tone === "owe" ? "text-owe" : "text-owed")} />
            )}
          </>
        ) : (
          <Money cents={e.amount_cents} className="text-lg font-semibold" />
        )
      }
    >
      <span className="flex items-center gap-2 @max-[20rem]:gap-1">
        <span className="line-clamp-2 min-w-0 font-semibold break-words">{e.description}</span>
        {e.schedule_id && (
          <Mark>
            <Repeat size={14} aria-hidden />
            <span className="sr-only">Repeating</span>
          </Mark>
        )}
        {group.isPaidBack(e) && (
          <Mark title="Marked as paid back">
            <CircleCheck size={14} aria-hidden />
            <span className="sr-only">Marked as paid back</span>
          </Mark>
        )}
        {photos > 0 && (
          <Mark>
            <Paperclip size={14} aria-hidden />
            {photos}
            <span className="sr-only">{photos === 1 ? "photo" : "photos"}</span>
          </Mark>
        )}
        {comments > 0 && (
          <Mark>
            <MessageCircle size={14} aria-hidden />
            {comments}
            <span className="sr-only">{comments === 1 ? "comment" : "comments"}</span>
          </Mark>
        )}
      </span>
      <span className="block text-small break-words text-muted">
        {shortNames(payers)} {e.kind === "income" ? "got back" : "paid"} <span className="whitespace-nowrap tabular">{fmt(e.amount_cents)}</span>
        {e.original && (
          <>
            {" · "}
            <span className="whitespace-nowrap tabular">{formatOriginal(e.original)}</span>
          </>
        )}
      </span>
    </Entry>
  );
});

const PaymentRow = memo(function PaymentRow({ item: p, group, open, onOpen }: RowProps<Payment>) {
  const { meId, name } = group;
  const paidFor = p.parts.flatMap((x) => group.description(x.expense_id) ?? []);
  const about = [paidFor.length > 0 && `For ${shortNames(paidFor)}`, p.note].filter(Boolean).join(" · ");
  return (
    <Entry
      date={p.payment_date}
      icon={Banknote}
      color="var(--muted)"
      open={open}
      onOpen={() => onOpen({ kind: "payment-detail", payment: p })}
      // Never in the colours of a debt: this one is paid.
      end={<Money cents={p.amount_cents} className="text-lg font-semibold" />}
    >
      <span className="block font-semibold break-words">
        {p.from_member === meId ? "You" : name(p.from_member)} paid {p.to_member === meId ? "you" : name(p.to_member)}
      </span>
      {about && <span className="block truncate text-small text-muted">{about}</span>}
    </Entry>
  );
});
