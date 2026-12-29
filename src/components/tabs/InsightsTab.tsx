"use client";

import { BarChart3, CalendarRange } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { memberStats } from "@/lib/balances";
import { categoryIcon } from "@/lib/categories";
import { type Spending, spending } from "@/lib/insights";
import type { Expense } from "@/lib/types";
import { usePlaces } from "../places";
import { useGroup } from "../store";
import { Avatar, Button, Card, cx, Empty, formatDate, isoDate, Money, SectionTitle, Segmented, today } from "../ui";

const RANGES = [
  { id: "all", label: "All time" },
  { id: "12m", label: "12 months" },
  { id: "3m", label: "3 months" },
  { id: "1m", label: "This month" },
];

const SCOPES = [
  { id: "group", label: "Whole group" },
  { id: "me", label: "My share" },
];

/** How many months fit next to each other on a phone. */
const MONTHS = 12;

/** How many characters of the large amount fit into the narrowest column. */
const FITTING = 13;

/** The first day that counts. */
function startOf(range: string) {
  if (range === "all") return "";
  const now = new Date();
  return isoDate(new Date(now.getFullYear(), now.getMonth() - { "12m": 11, "3m": 2, "1m": 0 }[range]!, 1));
}

export function InsightsTab() {
  const { state, me } = useGroup();
  const [range, setRange] = useState("all");
  const [scope, setScope] = useState("group");
  const mine = scope === "me" ? me : null;

  const expenses = useMemo(() => {
    const start = startOf(range);
    return state!.expenses.filter((e) => e.expense_date >= start);
  }, [state, range]);

  if (state!.expenses.length === 0)
    return (
      <Card>
        <Empty icon={<BarChart3 size={24} aria-hidden />} title="Nothing to chart yet">
          Add a few expenses to see where the money goes.
        </Empty>
      </Card>
    );

  const spent = spending(expenses, mine?.id ?? null);
  const hasIncome = expenses.some((e) => e.kind === "income");
  // Someone's share can also be nothing at all because they weren't on any of it.
  const isEmpty = !expenses.some((e) => !mine || e.splits.some((s) => s.member_id === mine.id && s.share_cents > 0));

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
        <Segmented options={RANGES} value={range} onChange={setRange} className="[&>.ui-segment]:px-1 @lg:[&>.ui-segment]:px-3" />
        {me && <Segmented options={SCOPES} value={scope} onChange={setScope} />}
      </div>

      <Totals expenses={expenses} isMine={mine !== null} hasIncome={hasIncome} />

      {isEmpty ? (
        <Card>
          <Empty icon={<CalendarRange size={24} aria-hidden />} title={expenses.length ? "None of this was split with you" : "No expenses in this time"}>
            {range !== "all" && (
              <Button className="mt-3" onClick={() => setRange("all")}>
                Show all time
              </Button>
            )}
          </Empty>
        </Card>
      ) : (
        <div className="grid gap-4 @3xl:grid-cols-2">
          <Categories spent={spent} />
          <Months byMonth={spent.byMonth} isMine={mine !== null} hasIncome={hasIncome} />
        </div>
      )}

      {expenses.length > 0 && <PaidAndShare expenses={expenses} hasIncome={hasIncome} />}
    </div>
  );
}

/** What was spent in all, and what of it was for the person looking. The one the charts are about is the large one. */
function Totals({ expenses, isMine, hasIncome }: { expenses: Expense[]; isMine: boolean; hasIncome: boolean }) {
  const { me, fmt } = useGroup();
  const group = { label: "Spent by the group", cents: spending(expenses, null).total };
  const own = me && { label: "Your share", cents: spending(expenses, me.id).total };
  const [first, second] = isMine && own ? [own, group] : [group, own];
  const { length } = fmt(first.cents);
  const part = own && own.cents >= 0 && group.cents > 0 ? percent(own.cents, group.cents) : null;
  return (
    <section aria-label="Totals" className="py-2">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div>
          <p className="font-semibold">{first.label}</p>
          <p className="mt-1 text-lead" style={length > FITTING ? { fontSize: `calc(var(--lead-size) * ${FITTING / length})` } : undefined}>
            <Money cents={first.cents} />
          </p>
        </div>
        {second && (
          <div>
            <p className="text-muted">{second.label}</p>
            <p className="text-title">
              <Money cents={second.cents} />
            </p>
          </div>
        )}
      </div>
      {(part || hasIncome) && (
        <p className="mt-2 text-muted">
          {part && `Your share is ${part} of what the group spent${hasIncome ? ", after money back" : ""}.`}
          {!part && "After money back."}
        </p>
      )}
    </section>
  );
}

function Part({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) {
  return (
    // What's to read about a month is next to the finger, and mustn't make the page wider.
    <Card className="min-w-0 overflow-hidden p-4 @lg:p-5">
      <SectionTitle>{title}</SectionTitle>
      {about && <p className="mt-0.5 text-small text-muted">{about}</p>}
      {children}
    </Card>
  );
}

function Categories({ spent }: { spent: Spending }) {
  const { state, fmt } = useGroup();
  const categories = state!.categories
    .map((c) => ({ ...c, cents: spent.byCategory.get(c.id) ?? 0 }))
    .filter((c) => c.cents !== 0)
    .sort((a, b) => b.cents - a.cents);
  // Only what cost something can be a part of what was spent. In the others more came back, so they're listed apart.
  const costly = categories.filter((c) => c.cents > 0);
  const cameBack = categories.filter((c) => c.cents < 0);
  const whole = costly.reduce((sum, c) => sum + c.cents, 0);

  const line = ({ id, icon, label, cents }: (typeof categories)[number]) => {
    const Icon = categoryIcon(icon);
    return (
      <li key={id}>
        <div className="flex items-baseline gap-2">
          <Icon size={16} className="shrink-0 self-center text-muted" aria-hidden />
          <span className="min-w-0 flex-1 break-words">{label}</span>
          {cents > 0 && <span className="text-small text-muted tabular">{percent(cents, whole)}</span>}
          <span className="min-w-20 text-right font-semibold tabular">{fmt(cents)}</span>
        </div>
        {cents > 0 && <Line cents={cents} max={costly[0].cents} className="mt-1.5 bg-accent" />}
      </li>
    );
  };

  return (
    <Part title="Spending by category">
      {categories.length === 0 ? (
        <p className="mt-3 text-muted">As much came back as was spent.</p>
      ) : (
        <ul className="mt-4 space-y-3.5">
          {costly.map(line)}
          {cameBack.length > 0 && (
            <li className="text-small text-muted">{costly.length ? "Not in the chart, because more came back than was spent:" : "More came back than was spent:"}</li>
          )}
          {cameBack.map(line)}
        </ul>
      )}
    </Part>
  );
}

/** A bar from zero, which is at the left unless there's anything below it. */
function Line({ cents, min = 0, max, className }: { cents: number; min?: number; max: number; className: string }) {
  const place = (v: number) => ((v - min) / (max - min || 1)) * 100;
  const start = place(Math.min(0, cents));
  return (
    <div className="h-2" aria-hidden>
      <div className={cx("h-full rounded-[3px]", cents !== 0 && "min-w-0.5", className)} style={{ marginLeft: `${start}%`, width: `${place(Math.max(0, cents)) - start}%` }} />
    </div>
  );
}

const monthName = (month: string) => formatDate(`${month}-01`, { month: "long", year: "numeric" });

/** The latest months up to the last one with an expense, oldest first. Those without any are in it too, so that the gap shows. */
function latestMonths(byMonth: Spending["byMonth"]) {
  const cents = new Map(byMonth);
  const [first] = byMonth[0];
  const [last] = byMonth.at(-1)!;
  const [year, month] = last.split("-").map(Number);
  return Array.from({ length: MONTHS }, (_, i) => isoDate(new Date(year, month - MONTHS + i, 1)).slice(0, 7))
    .filter((m) => m >= first)
    .map((m) => ({ month: m, cents: cents.get(m) ?? 0 }));
}

function Months({ byMonth, isMine, hasIncome }: { byMonth: Spending["byMonth"]; isMine: boolean; hasIncome: boolean }) {
  const { fmt } = useGroup();
  const [tapped, setTapped] = useState<string | null>(null);
  const months = latestMonths(byMonth);
  const chosen = months.find((m) => m.month === tapped) ?? months.at(-1)!;
  const isCut = byMonth[0][0] < months[0].month;
  const about = `${isMine ? "Your share per month" : "Group total per month"}${hasIncome ? ", after money back" : ""}${isCut ? `, the last ${MONTHS} months` : ""}`;
  const bars = months.map((m) => ({ ...m, value: m.cents / 100, fill: m === chosen ? "var(--accent)" : "color-mix(in srgb, var(--accent) 65%, var(--surface))" }));

  return (
    <Part title="Monthly spending" about={about}>
      <p className="mt-4 text-small text-muted">
        {monthName(chosen.month)}
        {chosen.month === today().slice(0, 7) && ", so far"}
      </p>
      <p className="text-title">
        <Money cents={chosen.cents} />
      </p>
      <div className="mt-3 h-52 touch-manipulation text-xs">
        <ResponsiveContainer>
          <BarChart
            data={bars}
            margin={{ top: 6, left: 0, right: 0, bottom: 0 }}
            // With the arrow keys it shows one month after the other. Everything it says is in the table below.
            role="img"
            aria-label="Chart of the spending per month"
          >
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="month" tickLine={false} axisLine={false} height={26} tick={<MonthTick chosen={chosen.month} />} tickFormatter={shortMonth} />
            <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "var(--muted)" }} width={44} tickFormatter={compact} />
            <Tooltip
              formatter={(v) => fmt(Math.round(Number(v) * 100))}
              labelFormatter={(m) => monthName(String(m))}
              cursor={{ fill: "var(--subtle)", fillOpacity: 0.6, stroke: "none" }}
              isAnimationActive={false}
              contentStyle={{
                padding: "8px 12px",
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-control)",
                boxShadow: "var(--lift-floating)",
                fontSize: 13,
              }}
              labelStyle={{ color: "var(--muted)" }}
              itemStyle={{ padding: 0, color: "var(--fg)", fontWeight: 600 }}
            />
            {months.some((m) => m.cents < 0) && <ReferenceLine y={0} stroke="var(--field)" />}
            <Bar
              dataKey="value"
              name={isMine ? "Your share" : "Spent"}
              radius={[4, 4, 0, 0]}
              maxBarSize={36}
              isAnimationActive={false}
              // As high as the chart, so that a month with a small bar, or none, can be tapped as well.
              background={{ fill: "transparent" }}
              onClick={({ payload }) => setTapped(payload.month)}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {/* In a box of its own, because a table doesn't get as small as sr-only makes it. */}
      <div className="sr-only">
        <table>
          <caption>{about}</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <th scope="row">{monthName(m.month)}</th>
                <td>{fmt(m.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Part>
  );
}

/** With the year only where one starts. */
const shortMonth = (month: string) => formatDate(`${month}-01`, month.endsWith("-01") ? { month: "short", year: "2-digit" } : { month: "short" });

/** Recharts passes the rest. */
function MonthTick({ x, y, payload, chosen }: { x?: number; y?: number; payload?: { value: string }; chosen: string }) {
  const month = payload!.value;
  return (
    <text x={x} y={y} dy={12} textAnchor="middle" fontSize={12} fill={month === chosen ? "var(--fg)" : "var(--muted)"} fontWeight={month === chosen ? 700 : 400}>
      {shortMonth(month)}
    </text>
  );
}

function PaidAndShare({ expenses, hasIncome }: { expenses: Expense[]; hasIncome: boolean }) {
  const { state, meId, fmt } = useGroup();
  const { go } = usePlaces();
  const stats = memberStats([], expenses, []);
  const people = state!.members.flatMap((m) => {
    const { paid, share } = stats.get(m.id) ?? { paid: 0, share: 0 };
    return paid || share ? [{ ...m, paid, share }] : [];
  });
  const all = people.flatMap((p) => [p.paid, p.share]);
  const [min, max] = [Math.min(0, ...all), Math.max(0, ...all)];

  const line = (label: string, cents: number, className: string) => (
    <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_minmax(5rem,auto)] items-center gap-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="contents">
        <Line cents={cents} min={min} max={max} className={className} />
        <span className="text-right tabular">{fmt(cents)}</span>
      </dd>
    </div>
  );

  return (
    <Part
      title="Paid vs. share, per person"
      about={
        <>
          Whoever paid more than their share of the expenses is owed the difference.{hasIncome && " Money back is taken off both."} What people paid back to each other isn&apos;t
          part of this: see{" "}
          <button
            type="button"
            onClick={() => go("balances")}
            className="relative font-semibold text-link underline underline-offset-2 before:absolute before:-inset-x-2 before:-inset-y-3"
          >
            Balances
          </button>
          .
        </>
      }
    >
      <ul className="mt-5 grid gap-x-10 gap-y-5 @3xl:grid-cols-2">
        {people.map((p) => (
          <li key={p.id} className="flex min-w-0 gap-3">
            <Avatar member={p} size={32} />
            <div className="min-w-0 flex-1">
              <p className="font-semibold break-words">
                {p.name}
                {p.id === meId && <span className="font-normal text-muted"> (you)</span>}
              </p>
              <dl className="mt-1 space-y-0.5">
                {line("Paid", p.paid, "bg-accent")}
                {line("Share", p.share, "bg-field")}
              </dl>
            </div>
          </li>
        ))}
      </ul>
    </Part>
  );
}

/** In whole percent, but never nothing for something. */
function percent(cents: number, whole: number) {
  const rounded = Math.round((cents / whole) * 100);
  return rounded === 0 && cents > 0 ? "<1%" : `${rounded}%`;
}

function compact(v: number) {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(v);
}
