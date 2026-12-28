import type { ExpenseKind, ExpensePayer, SplitType } from "./types";

export type SplitResult = { ok: true; shares: { member_id: string; share_cents: number; input_value: number | null }[] } | { ok: false; error: string };

/**
 * Distribute `total` cents proportionally to `weights` using the largest-remainder method,
 * so the parts always add up to exactly `total`.
 */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  return giveRemainder(
    total,
    raw.map(Math.floor),
    raw.map((r) => r - Math.floor(r)),
  );
}

/** The same for weights that are whole numbers of any size. Nothing is rounded but the parts, so equal weights always tie. */
export function allocateExactly(total: number, weights: bigint[]): number[] {
  const sum = weights.reduce((a, b) => a + b);
  const raw = weights.map((w) => BigInt(total) * w);
  return giveRemainder(
    total,
    raw.map((r) => Number(r / sum)),
    raw.map((r) => r % sum),
  );
}

/** Give the cents that are left after rounding down to whoever lost most by it, and on a tie to who comes first. */
function giveRemainder(total: number, parts: number[], lost: number[] | bigint[]): number[] {
  let remainder = total - parts.reduce((a, b) => a + b, 0);
  const order = [...lost].map((frac, i) => ({ i, frac })).sort((a, b) => (a.frac === b.frac ? a.i - b.i : a.frac < b.frac ? 1 : -1));
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) {
    parts[order[k].i] += 1;
  }
  return parts;
}

export type RemainingResult = { ok: true; left: number; values: Map<string, number> } | { ok: false; error: string };

/**
 * Share what's left of an exact or percent split. It goes to the people with nothing typed yet (`value` is null) or, when
 * everyone has something, evenly on top of what they have; a typed 0 leaves someone out. `left` and `values` are in the
 * unit people type: money or percent. `decimals` is how many the currency has that's typed in.
 */
export function splitRemaining(type: "exact" | "percent", amountCents: number, entries: { member_id: string; value: number | null }[], decimals = 2): RemainingResult {
  if (type === "exact" && !(amountCents > 0)) return { ok: false, error: "Enter the amount first." };
  if (entries.some((e) => Number.isNaN(e.value))) return { ok: false, error: "Correct what can't be read first." };
  if (entries.some((e) => (e.value ?? 0) < 0)) return { ok: false, error: `${type === "exact" ? "Amounts" : "Percentages"} can't be negative.` };

  // Whole cents or hundredths of a percent, or smaller steps if someone typed one: 33.333 can't be topped up to 100 in hundredths.
  let steps = type === "exact" ? 10 ** decimals : 100;
  const isWhole = (n: number) => Math.abs(n - Math.round(n)) < 1e-6;
  while (type === "percent" && steps < 1e6 && !entries.every((e) => isWhole((e.value ?? 0) * steps))) steps *= 10;
  const typed = entries.map((e) => Math.round((e.value ?? 0) * steps));
  const left = (type === "exact" ? amountCents : 100 * steps) - typed.reduce((a, b) => a + b, 0);
  if (left < 0) return { ok: false, error: `Already over ${type === "exact" ? "the total" : "100%"}, so there's nothing left to split.` };
  if (left === 0) return { ok: true, left, values: new Map() };

  const anyBlank = entries.some((e) => e.value === null);
  const weights = entries.map((e) => Number(anyBlank ? e.value === null : e.value !== 0));
  if (!weights.includes(1)) return { ok: false, error: "Clear someone's 0 to give them the rest." };
  const parts = allocate(left, weights);
  return { ok: true, left: left / steps, values: new Map(entries.flatMap((e, i) => (weights[i] ? [[e.member_id, (typed[i] + parts[i]) / steps] as const] : []))) };
}

/** What's wrong when amounts per person don't come to the total, or null if they do. */
function wrongTotal(sum: number, total: number, decimals: number): string | null {
  const diff = total - sum;
  const text = (n: number) => (n / 10 ** decimals).toFixed(decimals);
  return diff === 0 ? null : `Amounts add up to ${text(sum)}, ${text(Math.abs(diff))} ${diff > 0 ? "short of" : "over"} the total.`;
}

/** What's wrong with who paid for an expense, or received an income, or null if nothing is. */
export function payersError(kind: ExpenseKind, amountCents: number, payers: ExpensePayer[], decimals = 2): string | null {
  const didWhat = kind === "income" ? "received it" : "paid";
  if (payers.length === 0) return `Choose who ${didWhat}.`;
  if (new Set(payers.map((p) => p.member_id)).size !== payers.length) return `A person appears twice in who ${didWhat}.`;
  if (!payers.every((p) => Number.isInteger(p.paid_cents) && p.paid_cents > 0)) return `Enter an amount greater than zero for everyone who ${didWhat}.`;
  const wrong = wrongTotal(
    payers.reduce((a, p) => a + p.paid_cents, 0),
    amountCents,
    decimals,
  );
  return wrong && `Who ${didWhat}: ${wrong[0].toLowerCase()}${wrong.slice(1)}`;
}

/** Turn the form's per-person inputs into exact cent shares for an expense. An exact split can be in a currency with more or fewer decimals, and then so is `amountCents`. */
export function computeSplits(amountCents: number, type: SplitType, entries: { member_id: string; value: number }[], decimals = 2): SplitResult {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return { ok: false, error: "Enter an amount greater than zero." };
  }
  if (entries.length === 0) return { ok: false, error: "Choose at least one person to split with." };
  const ids = new Set(entries.map((e) => e.member_id));
  if (ids.size !== entries.length) return { ok: false, error: "A person appears twice in the split." };

  if (type !== "equal" && entries.some((e) => !Number.isFinite(e.value))) {
    return { ok: false, error: "Enter a valid number for each person." };
  }

  switch (type) {
    case "equal": {
      const parts = allocate(
        amountCents,
        entries.map(() => 1),
      );
      return {
        ok: true,
        shares: entries.map((e, i) => ({ member_id: e.member_id, share_cents: parts[i], input_value: null })),
      };
    }
    case "exact": {
      const cents = entries.map((e) => Math.round(e.value * 10 ** decimals));
      if (cents.some((c) => c < 0)) return { ok: false, error: "Amounts can't be negative." };
      const wrong = wrongTotal(
        cents.reduce((a, b) => a + b, 0),
        amountCents,
        decimals,
      );
      if (wrong) return { ok: false, error: wrong };
      return {
        ok: true,
        shares: entries.map((e, i) => ({ member_id: e.member_id, share_cents: cents[i], input_value: cents[i] / 10 ** decimals })),
      };
    }
    case "percent": {
      if (entries.some((e) => e.value < 0)) {
        return { ok: false, error: "Percentages can't be negative." };
      }
      const sum = entries.reduce((a, e) => a + e.value, 0);
      if (Math.abs(sum - 100) > 0.001) {
        return { ok: false, error: `Percentages add up to ${round2(sum)}%, they need to total 100%.` };
      }
      const parts = allocate(
        amountCents,
        entries.map((e) => e.value),
      );
      return {
        ok: true,
        shares: entries.map((e, i) => ({ member_id: e.member_id, share_cents: parts[i], input_value: e.value })),
      };
    }
    case "shares": {
      if (entries.some((e) => e.value < 0)) {
        return { ok: false, error: "Shares can't be negative." };
      }
      const sum = entries.reduce((a, e) => a + e.value, 0);
      if (sum <= 0) return { ok: false, error: "Give at least one person a share." };
      const parts = allocate(
        amountCents,
        entries.map((e) => e.value),
      );
      return {
        ok: true,
        shares: entries.map((e, i) => ({ member_id: e.member_id, share_cents: parts[i], input_value: e.value })),
      };
    }
    default:
      return { ok: false, error: "Unknown split type." };
  }
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
