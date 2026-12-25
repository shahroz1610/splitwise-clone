/**
 * What someone had filled in for a payment when they went to another app to pay. Phones can drop the page meanwhile, so it's kept in the browser until the form is
 * closed, and opens again with the group. Not in sessionStorage, which an installed app on an iPhone may lose. The UPI ID isn't in it.
 */
export interface PaymentDraft {
  group: string;
  /** Whose it is: the person in the group who's signed in. */
  me: string;
  from: string;
  to: string;
  /** What was in the field, whether typed or suggested, because that's what they went to pay. */
  amount: string;
  /** Ids of the expenses it's for. */
  expenses: string[];
  date: string;
  note: string;
  /** When the newest payment there was at the time was recorded, by the clock of the database. */
  since: string;
}

const KEY = "splitwisely-payment";
const KEPT = 24 * 60 * 60 * 1000;

export function keepDraft(draft: PaymentDraft) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...draft, at: Date.now() }));
  } catch {
    // Storage can be full or switched off. Then it's only there as long as the page is.
  }
}

export function dropDraft() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

/** The one for this group and person, if it's from the last day. */
export function findDraft(group: string, me: string): PaymentDraft | null {
  try {
    const { at, ...draft } = JSON.parse(localStorage.getItem(KEY) ?? "null") as PaymentDraft & { at: number };
    if (Date.now() - at < KEPT) return draft.group === group && draft.me === me ? draft : null;
    dropDraft();
  } catch {}
  return null;
}
