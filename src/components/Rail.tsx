"use client";

import { Lead } from "./Lead";
import { usePlaces } from "./places";
import { useGroup } from "./store";
import { DebtRow, viewersFirst } from "./tabs/BalancesTab";
import { Button, Card, CardRule, SectionTitle } from "./ui";

/** How many debts are listed. The others are under Balances. */
const LISTED = 6;

/** Next to the expenses: where someone stands, and who owes whom. */
export function Rail() {
  const { debts, meId } = useGroup();
  const { go } = usePlaces();
  const sorted = viewersFirst(debts, meId);
  return (
    <Card>
      <Lead listed className="p-5" />
      {sorted.length > 0 && (
        <>
          <CardRule />
          <section className="px-5 pt-4 pb-3">
            <SectionTitle>Who owes whom</SectionTitle>
            <ul className="mt-1">
              {sorted.slice(0, LISTED).map((d) => (
                <li key={`${d.from}-${d.to}`}>
                  <DebtRow debt={d} className="py-2" />
                </li>
              ))}
            </ul>
            {sorted.length > LISTED && (
              <Button size="sm" variant="ghost" className="-ml-2.5" onClick={() => go("balances")}>
                Show all {sorted.length}
              </Button>
            )}
          </section>
        </>
      )}
    </Card>
  );
}
