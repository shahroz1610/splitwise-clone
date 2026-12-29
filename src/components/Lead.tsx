"use client";

import type { Debt } from "@/lib/balances";
import { formatMoney } from "@/lib/money";
import { useGroup } from "./store";
import { Button, cx, Money, useWide } from "./ui";

/** How many people it names. */
const NAMED = 2;

/** How many characters fit into the narrowest column in full size. */
const FITTING = 13;

/** The amount that matters most on a page. */
export function LeadAmount({ cents, currency, className }: { cents: number; currency: string; className?: string }) {
  const { length } = formatMoney(cents, currency);
  return (
    <p className={cx("mt-1 text-lead", className)} style={length > FITTING ? { fontSize: `calc(var(--lead-size) * ${FITTING / length})` } : undefined}>
      <Money cents={cents} currency={currency} />
    </p>
  );
}

/** Whether there's anything to say about where someone stands. Not for someone on their own who hasn't added anything yet. */
export function useHasLead() {
  const { state, isAlone } = useGroup();
  return state !== null && (!isAlone || state.expenses.length + state.payments.length > 0);
}

/**
 * Where the person looking stands in the group: one sentence and one amount. For someone who isn't one of its people, what everyone owes in all. With `listed`,
 * who owes whom is right below it, and isn't said here as well.
 */
export function Lead({ listed, className }: { listed?: boolean; className?: string }) {
  const { state, me, stats, debts, fmt, member, setDialog } = useGroup();
  const { currency } = state!.settings;
  const wide = useWide();
  const hasLead = useHasLead();

  if (!hasLead) return null;
  if (!me) {
    const outstanding = debts.reduce((sum, d) => sum + d.amount, 0);
    return (
      <section aria-label="Where the group stands" className={className}>
        <p className="font-semibold">{outstanding ? "Still to be paid in this group" : "Everyone is settled up"}</p>
        {outstanding > 0 && (
          <>
            <LeadAmount currency={currency} cents={outstanding} />
            <p className="mt-2 text-muted">{debts.length === 1 ? "With 1 payment" : `With ${debts.length} payments`}</p>
          </>
        )}
      </section>
    );
  }

  const net = stats.get(me.id)?.net ?? 0;
  const mine = debts.filter((d) => d.from === me.id || d.to === me.id).sort((a, b) => b.amount - a.amount);
  // The largest one each way first, so that both are said if there are both.
  const first = [mine.find((d) => d.to === me.id), mine.find((d) => d.from === me.id)].filter((d) => d !== undefined);
  const ordered = [...first, ...mine.filter((d) => !first.includes(d))];
  const named = ordered.slice(0, NAMED).sort((a, b) => mine.indexOf(a) - mine.indexOf(b));
  const says = (d: Debt, i: number) => (d.to === me.id ? `${member(d.from)?.name} owes you ${fmt(d.amount)}` : `${i ? "you" : "You"} owe ${member(d.to)?.name} ${fmt(d.amount)}`);
  const rest = mine.length - named.length;
  const line = named.map(says).join(", ") + (rest ? ` and ${rest} more` : "");

  if (mine.length === 0)
    return (
      <section aria-label="Where you stand" className={className}>
        <p className="text-title">You&apos;re settled up</p>
        <p className="mt-1 text-muted">{debts.length ? "Others in the group still owe each other." : "Nobody owes anyone anything."}</p>
      </section>
    );

  // With several there's a choice to make first, and the form offers the amount for whoever is chosen.
  const [{ from, to, amount }] = mine;
  const settle = () => setDialog({ kind: "settle", prefill: mine.length === 1 ? { from, to, amount } : {} });
  return (
    <section aria-label="Where you stand" className={className}>
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
        <div>
          <p className="font-semibold">{net > 0 ? "You are owed" : net < 0 ? "You owe" : "You owe as much as you are owed"}</p>
          <LeadAmount currency={currency} cents={Math.abs(net)} className={net > 0 ? "text-owed" : net < 0 ? "text-owe" : undefined} />
        </div>
        {/* With more room it's at the top of the page. */}
        {!wide && <Button onClick={settle}>Settle up</Button>}
      </div>
      {!listed && <p className="mt-2 text-muted">{line}</p>}
    </section>
  );
}
