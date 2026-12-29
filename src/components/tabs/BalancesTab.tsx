"use client";

import { type ReactNode, useState } from "react";
import { type Debt, pairwiseDebts, simplifyDebts } from "@/lib/balances";
import { useGroup } from "../store";
import { Avatar, Button, Card, CardRule, cx, ErrorText, Money, SectionTitle, Toggle } from "../ui";
import { PeopleTab } from "./PeopleTab";

export function BalancesTab() {
  const { debts, meId } = useGroup();
  const sorted = viewersFirst(debts, meId);
  return (
    <div className="grid gap-6 pt-2 @4xl:grid-cols-[minmax(0,1fr)_24rem] @4xl:grid-rows-[auto_1fr]">
      <section className="min-w-0">
        <SectionTitle className="mb-2.5">Who owes whom</SectionTitle>
        <Card>
          {sorted.length === 0 ? (
            <p className="p-4 text-muted">Everyone is settled up</p>
          ) : (
            <ul>
              {sorted.map((d, i) => (
                <li key={`${d.from}-${d.to}`}>
                  {i > 0 && <CardRule />}
                  <DebtRow debt={d} canRemind className="px-4 py-3" />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <div className="min-w-0 @4xl:row-span-2">
        <PeopleTab />
      </div>

      <SimplifyDebts />
    </div>
  );
}

/** What the person looking owes or is owed comes before what's between others. */
export function viewersFirst(debts: Debt[], meId: string | null) {
  const isMine = (d: Debt) => d.from === meId || d.to === meId;
  return [...debts].sort((a, b) => Number(isMine(b)) - Number(isMine(a)));
}

/** Who owes whom how much, and what to do about it. */
export function DebtRow({ debt: d, canRemind = false, className }: { debt: Debt; canRemind?: boolean; className?: string }) {
  const { state, meId, member, api, say, setDialog } = useGroup();
  const [reminding, setReminding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [from, to] = [member(d.from), member(d.to)];

  async function remind() {
    setReminding(true);
    setError(null);
    try {
      await api("POST", "/reminders", { member_id: d.from });
      say(`Reminded ${from?.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the reminder.");
    } finally {
      setReminding(false);
    }
  }

  return (
    <div className={className}>
      {/* Without room for the buttons next to the longest word of a name they go below, together. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className={cx("flex flex-[1_1_10rem] items-center gap-3", canRemind ? "min-w-min" : "min-w-0")}>
          <Avatar member={d.from === meId ? to : from} size={36} />
          {/* The rest of the row, for a name that's longer than that in one word. */}
          <div className={cx("min-w-0", canRemind && "max-w-[calc(100cqw-5rem)]")}>
            <p className="break-words">
              <Name>{d.from === meId ? "You" : from?.name}</Name> {d.from === meId ? "owe" : "owes"} <Name>{d.to === meId ? "you" : to?.name}</Name>
            </p>
            <p className="text-lg leading-snug font-semibold">
              <Money cents={d.amount} className={d.to === meId ? "text-owed" : d.from === meId ? "text-owe" : undefined} />
            </p>
          </div>
        </div>
        <div className="ml-auto flex gap-2">
          {canRemind && state!.viewer.push && d.to === meId && from?.linked && (
            <Button size="sm" variant="ghost" className="max-lg:min-h-11" onClick={remind} disabled={reminding}>
              Remind
            </Button>
          )}
          <Button size="sm" className="max-lg:min-h-11" onClick={() => setDialog({ kind: "settle", prefill: { from: d.from, to: d.to, amount: d.amount } })}>
            Settle
          </Button>
        </div>
      </div>
      {error && (
        <div className="mt-2">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </div>
  );
}

const Name = ({ children }: { children: ReactNode }) => <span className="font-semibold">{children}</span>;

function SimplifyDebts() {
  const { state, stats, tryApi } = useGroup();
  const [busy, setBusy] = useState(false);
  const on = state!.settings.simplify_debts;
  const saves = pairwiseDebts(state!.expenses, state!.payments).length - simplifyDebts(new Map([...stats].map(([id, s]) => [id, s.net]))).length;

  async function toggle(v: boolean) {
    if (busy) return;
    setBusy(true);
    await tryApi("PATCH", "/settings", { simplify_debts: v });
    setBusy(false);
  }

  return (
    <Card className="flex min-w-0 items-center gap-4 self-start px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Simplify debts</p>
        <p className="text-small text-muted">
          Combines debts so there are fewer payments. Nobody pays more in total.
          {saves > 0 && ` ${on ? "Saves" : "Would save"} ${saves} payment${saves === 1 ? "" : "s"} now.`}
        </p>
      </div>
      <div className={cx(busy && "opacity-50")}>
        <Toggle checked={on} onChange={toggle} label="Simplify debts" />
      </div>
    </Card>
  );
}
