"use client";

import { CircleCheck, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Debt } from "@/lib/balances";
import { PaymentForm } from "./PaymentForm";
import { type SettlePrefill, useGroup } from "./store";
import { Avatar, Button, cx, Empty, Modal, Money, SectionTitle } from "./ui";

/** A payment that was just saved. */
export interface Recorded {
  id: string;
  from: string;
  to: string;
}

/** How long to wait for the balances with it. After that, what they are now would only confuse. */
const BALANCES_MS = 3000;

/** Confirms a payment, and says how the two stand once the group has been loaded again with it. Returns what to call when one is saved. */
export function useSayRecorded() {
  const { state, debts, member, meId, fmt, say } = useGroup();
  const [recorded, setRecorded] = useState<Recorded | null>(null);

  useEffect(() => {
    if (!recorded || !state?.payments.some((p) => p.id === recorded.id)) return;
    setRecorded(null);
    const { from, to } = recorded;
    const [payer, payee] = [from, to].map((id) => (id === meId ? "you" : member(id)?.name));
    if (!payer || !payee) return say("Recorded.");
    const debt = (from: string, to: string) => debts.find((d) => d.from === from && d.to === to)?.amount;
    const start = (name: string) => (name === "you" ? "You" : name);
    const [left, back] = [debt(from, to), debt(to, from)];
    if (left) say(`Recorded. ${start(payer)} still ${from === meId ? "owe" : "owes"} ${payee} ${fmt(left)}.`);
    else if (back) say(`Recorded. Now ${payee} ${to === meId ? "owe" : "owes"} ${payer} ${fmt(back)}.`);
    else say(`Recorded. ${to === meId ? `You and ${payer}` : `${start(payer)} and ${payee}`} are settled up.`);
  }, [recorded, state, debts, member, meId, fmt, say]);

  useEffect(() => {
    if (!recorded) return;
    const timer = setTimeout(() => {
      setRecorded(null);
      say("Recorded.");
    }, BALANCES_MS);
    return () => clearTimeout(timer);
  }, [recorded, say]);

  return setRecorded;
}

/** To record a payment. Without anyone in `prefill`, it first asks which debt it's about. */
export function SettleUp({ prefill, onClose, onRecorded }: { prefill: SettlePrefill; onClose: () => void; onRecorded: (saved: Recorded) => void }) {
  const [asks] = useState(!prefill.from && !prefill.to);
  const [chosen, setChosen] = useState(asks ? null : prefill);
  /** The button that led to the form, for when they come back. */
  const [last, setLast] = useState<string | null>(null);

  function choose(key: string, prefill: SettlePrefill) {
    setLast(key);
    setChosen(prefill);
  }

  if (!chosen) return <DebtList last={last} onChoose={choose} onClose={onClose} />;
  return <PaymentForm payment={null} prefill={chosen} onClose={onClose} onBack={asks ? () => setChosen(null) : undefined} onRecorded={onRecorded} />;
}

const OTHER = "other";

function DebtList({ last, onChoose, onClose }: { last: string | null; onChoose: (key: string, prefill: SettlePrefill) => void; onClose: () => void }) {
  const { debts, meId } = useGroup();
  const root = useRef<HTMLDivElement>(null);
  const [first] = useState(last);
  useLayoutEffect(() => {
    if (first) root.current?.querySelector<HTMLElement>(`[data-choice="${first}"]`)?.focus();
  }, [first]);

  const mine = debts.filter((d) => d.from === meId || d.to === meId);
  const others = debts.filter((d) => !mine.includes(d));
  const list = (debts: Debt[]) => (
    <ul className="-mx-5 divide-y-2 divide-rule">
      {debts.map((d) => {
        const key = `${d.from}-${d.to}`;
        return (
          <li key={key}>
            <DebtButton debt={d} choice={key} onClick={() => onChoose(key, { from: d.from, to: d.to, amount: d.amount })} />
          </li>
        );
      })}
    </ul>
  );
  const another = (words: string) => (
    <Button data-choice={OTHER} onClick={() => onChoose(OTHER, {})}>
      <Plus size={18} aria-hidden /> {words}
    </Button>
  );

  return (
    <Modal open onClose={onClose} title="Settle up">
      <div ref={root}>
        {debts.length === 0 ? (
          <Empty icon={<CircleCheck size={28} />} title="Everyone is settled up">
            <p>Nobody owes anyone anything.</p>
            <div className="mt-4">{another("Record a payment")}</div>
          </Empty>
        ) : (
          <>
            {mine.length > 0 && list(mine)}
            {others.length > 0 && (
              <>
                {mine.length > 0 && (
                  <SectionTitle as="h3" className="-mx-5 border-t-2 border-rule px-5 pt-5 pb-1">
                    Between others
                  </SectionTitle>
                )}
                {list(others)}
              </>
            )}
            <div className="-mx-5 flex flex-col border-t-2 border-rule px-5 pt-4">{another("Another payment")}</div>
          </>
        )}
      </div>
    </Modal>
  );
}

function DebtButton({ debt: { from, to, amount }, choice, onClick }: { debt: Debt; choice: string; onClick: () => void }) {
  const { member, meId } = useGroup();
  const name = (id: string, me: string) => (id === meId ? me : member(id)?.name);
  return (
    <button type="button" data-choice={choice} onClick={onClick} className="ui-row touch-manipulation px-5 focus-visible:-outline-offset-2">
      {/* For one of the viewer's own, the other person. */}
      <Avatar member={member(from === meId ? to : from)} size={36} />
      <span className="min-w-0 flex-1 font-semibold break-words">
        {name(from, "You")} {from === meId ? "owe" : "owes"} {name(to, "you")}
      </span>{" "}
      <Money cents={amount} className={cx("text-lg font-semibold", to === meId ? "text-owed" : from === meId && "text-owe")} />
    </button>
  );
}
