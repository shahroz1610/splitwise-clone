"use client";

import { BarChart3 } from "lucide-react";
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { memberStats } from "@/lib/balances";
import { spending } from "@/lib/insights";
import { useGroup } from "../store";
import { Card, Empty, formatDate, Segmented } from "../ui";

const RANGES = [
  { id: "all", label: "All time" },
  { id: "12m", label: "12 months" },
  { id: "3m", label: "3 months" },
  { id: "1m", label: "This month" },
] as const;

const tooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--fg)",
};

export function InsightsTab() {
  const { state, fmt, meId } = useGroup();
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("all");
  const [scope, setScope] = useState<"group" | "me">("group");
  const mine = scope === "me" && meId;

  const expenses = useMemo(() => {
    const now = new Date();
    const cutoff =
      range === "all"
        ? ""
        : range === "1m"
          ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`
          : (() => {
              const d = new Date(now.getFullYear(), now.getMonth() - (range === "12m" ? 11 : 2), 1);
              return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
            })();
    return state!.expenses.filter((e) => e.expense_date >= cutoff);
  }, [state, range]);

  const { total, byCategory, byMonth } = spending(expenses, mine || null);
  // Only categories that cost something can be a slice of what was spent. In the others more came back, so they're listed apart.
  const categories = state!.categories
    .map((c) => ({ id: c.id, name: c.label, color: c.color, value: byCategory.get(c.id) ?? 0 }))
    .filter((c) => c.value !== 0)
    .sort((a, b) => b.value - a.value);
  const slices = categories.filter((c) => c.value > 0);
  const cameBack = categories.filter((c) => c.value < 0);
  const wholePie = slices.reduce((a, c) => a + c.value, 0);

  const months = byMonth.slice(-12).map(([m, v]) => ({ month: formatDate(`${m}-01`, { month: "short", year: "2-digit" }), value: v / 100 }));

  const stats = memberStats([], expenses, []);
  const byPerson = state!.members
    .map((m) => ({ name: m.name, paid: (stats.get(m.id)?.paid ?? 0) / 100, share: (stats.get(m.id)?.share ?? 0) / 100 }))
    .filter((p) => p.paid || p.share);
  const hasIncome = expenses.some((e) => e.kind === "income");

  if (state!.expenses.length === 0) {
    return (
      <Card>
        <Empty icon={<BarChart3 size={22} />} title="Nothing to chart yet">
          Add a few expenses to see where the money goes.
        </Empty>
      </Card>
    );
  }

  const money = (v: number) => fmt(Math.round(v * 100));

  return (
    <div className="space-y-5">
      <div className="flex flex-col items-start gap-2 md:flex-row md:flex-wrap">
        <Segmented options={RANGES.map((r) => ({ id: r.id, label: r.label }))} value={range} onChange={(v) => setRange(v as typeof range)} />
        {meId && (
          <Segmented
            options={[
              { id: "group", label: "Whole group" },
              { id: "me", label: "My share" },
            ]}
            value={scope}
            onChange={(v) => setScope(v as typeof scope)}
          />
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="min-w-0 p-4">
          <h3 className="text-sm font-medium">Spending by category</h3>
          <p className="text-xs text-muted">
            {fmt(total)} total{hasIncome && ", after money back"}
          </p>
          {categories.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted">No spending in this range.</p>
          ) : (
            <div className="mt-2 flex flex-col items-center gap-4 sm:flex-row">
              {slices.length > 0 && (
                <div className="h-48 w-48 shrink-0">
                  <ResponsiveContainer>
                    <PieChart>
                      <Pie data={slices} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="100%" paddingAngle={1.5} stroke="var(--surface)" animationDuration={500}>
                        {slices.map((c) => (
                          <Cell key={c.id} fill={c.color} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(v) => fmt(Number(v))} contentStyle={tooltipStyle} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
              <ul className="w-full space-y-1.5 text-sm">
                {slices.map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: c.color }} />
                    <span className="flex-1 truncate">{c.name}</span>
                    <span className="text-xs text-muted">{Math.round((c.value / wholePie) * 100)}%</span>
                    <span className="w-20 text-right tabular">{fmt(c.value)}</span>
                  </li>
                ))}
                {cameBack.length > 0 && (
                  <li className="pt-1.5 text-xs text-muted">{slices.length ? "Not in the chart, because more came back than was spent:" : "More came back than was spent:"}</li>
                )}
                {cameBack.map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: c.color }} />
                    <span className="flex-1 truncate">{c.name}</span>
                    <span className="w-20 text-right tabular">{fmt(c.value)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>

        <Card className="min-w-0 overflow-hidden p-4">
          <h3 className="text-sm font-medium">Monthly spending</h3>
          <p className="text-xs text-muted">
            {mine ? "Your share per month" : "Group total per month"}
            {hasIncome && ", after money back"}
          </p>
          <div className="mt-3 h-56">
            <ResponsiveContainer>
              <BarChart data={months} margin={{ left: -10, right: 4 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="month" tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" />
                <YAxis tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" width={56} tickFormatter={(v) => compact(v)} />
                <Tooltip formatter={(v) => money(Number(v))} contentStyle={tooltipStyle} cursor={{ fill: "var(--subtle)" }} />
                {months.some((m) => m.value < 0) && <ReferenceLine y={0} stroke="var(--muted)" />}
                <Bar dataKey="value" name="Spent" fill="var(--fg)" radius={[4, 4, 0, 0]} maxBarSize={36} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      <Card className="min-w-0 overflow-hidden p-4">
        <h3 className="text-sm font-medium">Paid vs. share, per person</h3>
        <p className="text-xs text-muted">People who paid more than their share are owed the difference.{hasIncome && " Money back is taken off both."}</p>
        <div className="mt-3" style={{ height: Math.max(160, byPerson.length * 52) }}>
          <ResponsiveContainer>
            <BarChart data={byPerson} layout="vertical" margin={{ left: 0, right: 12 }} barGap={2}>
              <CartesianGrid horizontal={false} stroke="var(--border)" />
              <XAxis type="number" tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" tickFormatter={(v) => compact(v)} />
              <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} fontSize={12} stroke="var(--muted)" width={80} />
              <Tooltip formatter={(v) => money(Number(v))} contentStyle={tooltipStyle} cursor={{ fill: "var(--subtle)" }} />
              <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
              {byPerson.some((p) => p.paid < 0 || p.share < 0) && <ReferenceLine x={0} stroke="var(--muted)" />}
              <Bar dataKey="paid" name="Paid" fill="var(--owed)" radius={[0, 4, 4, 0]} maxBarSize={16} />
              <Bar dataKey="share" name="Share" fill="var(--muted)" radius={[0, 4, 4, 0]} maxBarSize={16} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}

function compact(v: number) {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(v);
}
