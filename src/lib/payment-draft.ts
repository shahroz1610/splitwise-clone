/**
 * What someone had filled in for a payment when they went to another app to pay. Phones can drop the page meanwhile, so it's kept in the browser until the form is
 * closed, and opens again with the group. Not in sessionStorage, which an installed app on an iPhone may lose. The UPI ID isn't in it.
 */
export interface PaymentDraft {
  /** Which form it's from, so that several can be open in different tabs. */
  id: string;
  /** Whose it is, see `viewer.account`. */
  account: string;
  group: string;
  from: string;
  to: string;
  /** What was typed as the amount, or null if it's the suggested one. */
  typed: string | null;
  /** What was suggested without any expenses ticked, in cents. */
  suggested?: number;
  /** What was open when they last chose something, in cents. The amount was worked out from this. */
  basis: number;
  /** Ids of the expenses it's for. */
  expenses: string[];
  date: string;
  note: string;
  /** When the newest payment there was at the time was recorded, by the clock of the database. */
  since: string;
}

const KEY = "splitwisely-payment-";
const KEPT = 24 * 60 * 60 * 1000;

type Kept = PaymentDraft & { at: number };

export function keepDraft(draft: PaymentDraft) {
  try {
    localStorage.setItem(KEY + draft.id, JSON.stringify({ ...draft, at: Date.now() }));
  } catch {
    // Storage can be full or switched off. Then it's only there as long as the page is.
  }
}

export const dropDraft = (id: string) => dropWhere((d) => d.id === id);
export const dropOldDrafts = () => dropWhere(isOld);
/** Forget all that are for paying this person, once a payment to them is recorded. */
export const dropDraftsTo = (group: string, to: string) => dropWhere((d) => d.group === group && d.to === to);

export function dropAllDrafts() {
  for (const key of keys()) localStorage.removeItem(key);
}

/** Call `then` when a form is forgotten in another tab, because someone signed out there or closed it. */
export function onDraftDropped(id: string, then: () => void) {
  const listen = (e: StorageEvent) => e.key === KEY + id && e.newValue === null && then();
  window.addEventListener("storage", listen);
  return () => window.removeEventListener("storage", listen);
}

/** The newest one of this account in this group, if it's from the last day. Any that are older or someone else's are deleted. */
export function findDraft(group: string, account: string): PaymentDraft | null {
  dropWhere((d) => d.account !== account || isOld(d));
  return (
    keys()
      .flatMap((key) => read(key) ?? [])
      .filter((d) => d.group === group)
      .sort((a, b) => b.at - a.at)[0] ?? null
  );
}

const isOld = (d: Kept) => !(Date.now() - d.at < KEPT);

function keys(): string[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(KEY));
  } catch {
    // Switched off.
    return [];
  }
}

/** Null if it can't be read. */
function read(key: string): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(key)!);
    return typeof kept === "object" ? kept : null;
  } catch {
    return null;
  }
}

/** Delete the ones that match, and any that can't be read. */
function dropWhere(matches: (draft: Kept) => boolean) {
  for (const key of keys()) {
    const draft = read(key);
    if (!draft || matches(draft)) localStorage.removeItem(key);
  }
}
