"use client";

import { Check } from "lucide-react";
import { createContext, Fragment, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type Debt, groupDebts, type MemberStats } from "@/lib/balances";
import { GENERAL } from "@/lib/categories";
import type { Waiting } from "@/lib/kept";
import { formatMoney } from "@/lib/money";
import { coveredBy, debtsOn, type ExpenseDebt, stillOwed } from "@/lib/payback";
import type { PaymentDraft } from "@/lib/payment-draft";
import { ApiError, type RequestBody, request } from "@/lib/request";
import type { Bill, Category, Expense, GroupState, Member, Payment, PickLink, Schedule } from "@/lib/types";
import { Currency, FailedAlert } from "./ui";
import { useLive } from "./useLive";
import { type AsOf, useLoaded } from "./useLoaded";
import { useSending, useWaiting } from "./Waiting";

export interface SettlePrefill {
  from?: string;
  to?: string;
  amount?: number;
  /** An expense it's for. Then the amount is what's open on that. */
  expense?: string;
  /** What was filled in before the page was loaded again. */
  draft?: KeptPayment;
}

/** With what the payment was when they went to pay it. */
export type KeptPayment = PaymentDraft & { opened?: OpenedPayment };

/** What someone took to their UPI app. */
export interface OpenedPayment {
  /** Who pays whom, as in the form. */
  pair: string;
  cents: number;
  /** Ids of the expenses that were ticked. */
  expenses: string[];
}

/** Which picks a form was filled in from, and for which version of the expense. */
export type PicksUsed = Pick<PickLink, "updated_at"> & { version: string };

type Dialog =
  // An expense that's split by item needs its bill to be edited. With `picks` if that's filled in from what people picked.
  | { kind: "expense"; expense: Expense | null; bill?: Bill; picks?: PicksUsed }
  // One that isn't sent yet.
  | { kind: "waiting"; waiting: Waiting }
  | { kind: "expense-detail"; expense: Expense }
  | { kind: "schedule"; schedule: Schedule }
  | { kind: "settle"; prefill: SettlePrefill }
  | { kind: "payment"; payment: Payment }
  | { kind: "payment-detail"; payment: Payment }
  | null;

/** The forms that can be about an expense that's waiting on this device, or that just put it there. */
const MAY_HOLD_WAITING: NonNullable<Dialog>["kind"][] = ["expense", "waiting", "schedule"];

/** How long a short confirmation stays. */
const SAID_MS = 5000;

interface Store {
  groupId: string;
  state: GroupState | null;
  /** Set when the group can't be shown. Not being a member looks the same as the group not existing. */
  blocked: "signed_out" | "not_found" | null;
  loadError: string | null;
  /** Set when what's shown isn't the latest. */
  asOf: AsOf | null;
  /** Expenses that were added here without a connection. They're in none of the amounts. */
  waiting: Waiting[];
  /** Returns what it loaded, or null if that failed or something newer is on its way. */
  reload: () => Promise<GroupState | null>;
  /** Call an endpoint of this group; `path` is relative to it, like "/expenses". */
  api: <T = unknown>(method: string, path: string, body?: RequestBody, signal?: AbortSignal) => Promise<T>;
  /** The same for a button that has nowhere to say what went wrong: that's shown at the bottom of the page. */
  tryApi: (method: string, path: string, body?: RequestBody) => Promise<void>;
  /** The signed-in user's member id. */
  meId: string | null;
  me: Member | null;
  fmt: (cents: number) => string;
  member: (id: string) => Member | undefined;
  activeMembers: Member[];
  /** Nobody else is in the group. */
  isAlone: boolean;
  /** The category with this id, or General if the group doesn't have it (any more). */
  category: (id: string) => Category;
  stats: Map<string, MemberStats>;
  debts: Debt[];
  /** Who owes whom on one expense, and how much of it payments say they're for. */
  debtsOn: (e: Expense) => ExpenseDebt[];
  /** What someone still owes someone else for what was between the two, whatever payments say they were for. */
  stillOwed: ReturnType<typeof stillOwed>;
  /** Whether any payment says it's for this expense. */
  hasParts: (expenseId: string) => boolean;
  dialog: Dialog;
  /** Another number each time one is opened. */
  dialogId: number;
  /** Open something in place of what's open, or close that. If that would lose something someone typed, it asks first, and nothing happens if they'd rather keep it. Returns whether it did. */
  setDialog: (d: Dialog) => boolean;
  /** Close the dialog with this number, or have it show something else, unless it isn't the open one any more. For anything that waited for an answer. */
  changeDialog: (id: number, d: Dialog) => void;
  /** Before leaving the group: ask the same, and close what's open if they agree. Returns whether to go on. */
  mayLeave: () => boolean;
  /** What to ask before what's open goes, or null if nothing would be lost. */
  question: Question;
  /** For useCloseGuard. */
  guards: Set<Guard>;
  /** Confirm something shortly, like "Payment recorded". It stays when the dialog it came from closes. */
  say: (message: string) => void;
  /** A new object each time. */
  said: { text: string } | null;
}

/** What to ask before something that's open goes, or null if nothing would be lost. */
type Question = () => string | null;

interface Guard {
  question: Question;
  onAgreed: () => void;
}

const Ctx = createContext<Store | null>(null);

export function GroupProvider({ groupId, children }: { groupId: string; children: ReactNode }) {
  const [{ dialog, dialogId }, setOpened] = useState<{ dialog: Dialog; dialogId: number }>({ dialog: null, dialogId: 0 });
  const show = useCallback((dialog: Dialog) => setOpened((o) => ({ dialog, dialogId: o.dialogId + 1 })), []);
  const [guards] = useState(() => new Set<Guard>());
  /** Several parts of what's open can have something to lose. That's still one question. */
  const question = useCallback(() => [...guards].flatMap((g) => g.question() ?? []).join("\n\n") || null, [guards]);
  /** Null if there was nothing to ask. */
  const ask = useCallback(() => {
    const asked = question();
    return asked && window.confirm(asked);
  }, [question]);
  /** Only for when someone chose to have something else. What closes by itself, as when a sign-in ends, may be wanted again. */
  const replace = useCallback(
    (dialog: Dialog) => {
      for (const { onAgreed } of guards) onAgreed();
      show(dialog);
    },
    [guards, show],
  );
  const setDialog = useCallback(
    (dialog: Dialog) => {
      const agreed = ask() !== false;
      if (agreed) replace(dialog);
      return agreed;
    },
    [ask, replace],
  );
  const mayLeave = useCallback(() => {
    const agreed = ask();
    // The page stays in the background, and would still have what they agreed to lose.
    if (agreed) replace(null);
    return agreed !== false;
  }, [ask, replace]);
  const changeDialog = useCallback((id: number, dialog: Dialog) => setOpened((o) => (o.dialog && o.dialogId === id ? { ...o, dialog } : o)), []);

  const [failed, setFailed] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string } | null>(null);

  const account = useRef<string>(undefined);
  const onNext = useCallback(
    (next: GroupState | null) => {
      // Someone else signed in, in another tab. Nothing that was open here is theirs.
      if (!next || (account.current !== undefined && account.current !== next.viewer.email)) {
        show(null);
        setSaid(null);
        setFailed(null);
      }
      if (next) account.current = next.viewer.email;
    },
    [show],
  );
  const { data: state, asOf, error, ended, reload, latest } = useLoaded<GroupState>(`/api/groups/${groupId}/state`, onNext);
  const blocked = ended === 401 ? "signed_out" : ended === 404 ? "not_found" : null;
  const loadError = error ?? (asOf?.why === "offline" ? "There's no connection." : typeof asOf?.why === "object" ? asOf.why.error : null);

  const allWaiting = useWaiting(state?.viewer.account);
  const waiting = useMemo(() => allWaiting.filter((w) => w.group === groupId), [allWaiting, groupId]);
  const onSent = useCallback((groups: Set<string>) => groups.has(groupId) && void reload(), [groupId, reload]);
  // Not while a form is open that may be about one of them. It's sent when that's closed. Anything else can stay open for long next to the page.
  const isHeld = dialog !== null && MAY_HOLD_WAITING.includes(dialog.kind);
  useSending(asOf || isHeld ? null : state, waiting, onSent);

  const saving = useRef(0);
  useLive({ groupId, account: state?.viewer.account, reload, latest, saving });

  const api = useCallback(
    async <T,>(method: string, path: string, body?: RequestBody, signal?: AbortSignal): Promise<T> => {
      const started = performance.now();
      const isChange = method !== "GET";
      if (isChange) saving.current++;
      try {
        const data = await request<T>(method, `/api/groups/${groupId}${path}`, body, signal);
        console.log(`[timing] ${method} ${path} ${(performance.now() - started).toFixed(0)}ms`);
        // Refresh in the background so the dialog closes as soon as the save lands.
        if (isChange) void reload();
        return data;
      } catch (err) {
        // Session expired, this member was removed from the group, or the item is already gone: re-check.
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) await reload();
        throw err;
      } finally {
        if (isChange) saving.current--;
      }
    },
    [groupId, reload],
  );

  const tryApi = useCallback(
    async (method: string, path: string, body?: RequestBody) => {
      setFailed(null);
      const asked = account.current;
      try {
        await api(method, path, body);
      } catch (err) {
        // Someone else may have signed in since. It isn't about anything they did.
        if (account.current === asked) setFailed(err instanceof Error ? err.message : "Something went wrong.");
      }
    },
    [api],
  );

  const email = state?.viewer.email;
  // What was still under way for someone else has nothing to say here any more.
  const say = useCallback((text: string) => account.current === email && setSaid({ text }), [email]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  const currency = state?.settings.currency ?? "USD";
  const value = useMemo<Store>(() => {
    const members = state?.members ?? [];
    const byId = new Map(members.map((m) => [m.id, m]));
    const categories = new Map(state?.categories.map((c) => [c.id, c]));
    const memberIds = members.map((m) => m.id);
    const covered = coveredBy(state?.payments ?? []);
    const simplify = state?.settings.simplify_debts ?? true;
    const { stats, debts } = groupDebts(memberIds, state?.expenses ?? [], state?.payments ?? [], simplify);
    const meId = state?.viewer.member_id ?? null;
    const activeMembers = members.filter((m) => !m.archived);
    return {
      groupId,
      state,
      blocked,
      loadError,
      asOf,
      waiting,
      reload,
      api,
      tryApi,
      meId,
      me: meId ? (byId.get(meId) ?? null) : null,
      fmt: (c: number) => formatMoney(c, currency),
      member: (id: string) => byId.get(id),
      category: (id: string) => categories.get(id) ?? categories.get(GENERAL)!,
      activeMembers,
      isAlone: activeMembers.every((m) => m.id === meId),
      stats,
      debts,
      debtsOn: (e) => debtsOn(memberIds, e, covered),
      stillOwed: stillOwed(memberIds, state?.expenses ?? [], state?.payments ?? [], simplify),
      hasParts: (id) => covered.has(id),
      dialog,
      dialogId,
      setDialog,
      changeDialog,
      mayLeave,
      question,
      guards,
      say,
      said,
    };
  }, [groupId, state, currency, blocked, loadError, asOf, waiting, reload, api, tryApi, dialog, dialogId, setDialog, changeDialog, mayLeave, question, guards, say, said]);

  // The key makes everything start afresh for another account, so that nothing on the page is from one and saved for the other.
  return (
    <Ctx.Provider value={value}>
      <Currency value={currency}>
        <Fragment key={email}>{children}</Fragment>
      </Currency>
      <FailedAlert message={state && failed} onClose={() => setFailed(null)} />
    </Ctx.Provider>
  );
}

export function useGroup(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useGroup must be used inside GroupProvider");
  return s;
}

/**
 * For a form that's open next to the page: `question` is what to ask before something else takes its place, or null while nothing would be lost. It's only
 * for that and for leaving the group. When the form closes itself, asking is up to the form. If there are several, they're asked in one. `onAgreed` is called when it goes that way, for what it keeps
 * outside of the page.
 */
export function useCloseGuard(question: Question, onAgreed?: () => void) {
  const { guards } = useGroup();
  const latest = useRef({ question, onAgreed });
  useEffect(() => {
    latest.current = { question, onAgreed };
  });
  useEffect(() => {
    const guard: Guard = { question: () => latest.current.question(), onAgreed: () => latest.current.onAgreed?.() };
    guards.add(guard);
    return () => {
      guards.delete(guard);
    };
  }, [guards]);
}

/** Where `say` shows its message: at the bottom of the page. It's always there, because screen readers only notice what changes in it. */
export function Said() {
  const { said } = useGroup();
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--bar-height)+0.75rem+env(safe-area-inset-bottom))] z-60 flex justify-center lg:sticky lg:inset-x-0 lg:bottom-6 lg:z-20 lg:-mt-12 lg:h-12 lg:items-end"
    >
      {said && (
        <p className="flex max-w-sm items-center gap-2.5 rounded-control border border-border bg-surface px-4 py-3 text-sm font-semibold shadow-floating">
          <Check size={18} className="shrink-0" aria-hidden />
          {said.text}
        </p>
      )}
    </div>
  );
}

/**
 * The people a form offers: everyone active, plus `alsoIds`, who are on what's being edited. Whoever is there while the form is
 * open stays, even if someone else removes them in the meantime, shown as archived with their latest known name. Otherwise a list
 * would show another person than the one that's chosen and saved, and a split would silently change.
 */
export function usePeople(alsoIds: (string | undefined)[] = []): Member[] {
  const { activeMembers, member } = useGroup();
  const [seen, setSeen] = useState(() => {
    const active = new Set(activeMembers.map((m) => m.id));
    return [...activeMembers, ...[...new Set(alsoIds)].flatMap((id) => (id && !active.has(id) ? [member(id) ?? deletedMember(id)] : []))];
  });
  const latest = seen.map((m) => member(m.id) ?? m);
  const joined = activeMembers.filter((m) => !seen.some((s) => s.id === m.id));
  if (joined.length || latest.some((m, i) => m !== seen[i])) setSeen([...latest, ...joined]);
  return useMemo(() => {
    const active = new Set(activeMembers.map((m) => m.id));
    return [...activeMembers, ...seen.filter((m) => !active.has(m.id)).map((m) => ({ ...m, archived: true }))];
  }, [activeMembers, seen]);
}

/** Stands in for someone who was deleted before the form was opened, so nothing is known about them any more. */
const deletedMember = (id: string): Member => ({ id, name: "Deleted person", color: "#7f86a3", archived: true, created_at: "", email: null, avatar_url: null, linked: false });

/** Their name in a form, saying so if they're no longer in the group. */
export const personName = (m: Member) => (m.archived ? `${m.name} (former member)` : m.name);
