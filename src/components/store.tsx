"use client";

import { createContext, Fragment, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from "react";
import { type Debt, groupDebts, type MemberStats } from "@/lib/balances";
import { GENERAL } from "@/lib/categories";
import type { Waiting } from "@/lib/kept";
import { formatMoney } from "@/lib/money";
import { coveredBy, debtsOn, type ExpenseDebt, stillOwed } from "@/lib/payback";
import type { PaymentDraft } from "@/lib/payment-draft";
import { ApiError, type RequestBody, request } from "@/lib/request";
import type { Bill, Category, Expense, GroupState, Member, Payment, PickLink, Schedule } from "@/lib/types";
import { FailedAlert } from "./ui";
import { type AsOf, useLoaded } from "./useLoaded";
import { useSending, useWaiting } from "./Waiting";

export interface SettlePrefill {
  from?: string;
  to?: string;
  amount?: number;
  /** An expense it's for. Then the amount is what's open on that. */
  expense?: string;
  /** What was filled in before the page was loaded again. */
  draft?: PaymentDraft;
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
  | null;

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
  setDialog: (d: Dialog) => void;
  /** Close the dialog with this number, or have it show something else, unless it isn't the open one any more. For anything that waited for an answer. */
  changeDialog: (id: number, d: Dialog) => void;
}

const Ctx = createContext<Store | null>(null);

export function GroupProvider({ groupId, children }: { groupId: string; children: ReactNode }) {
  const [{ dialog, dialogId }, setOpened] = useState<{ dialog: Dialog; dialogId: number }>({ dialog: null, dialogId: 0 });
  const setDialog = useCallback((dialog: Dialog) => setOpened((o) => ({ dialog, dialogId: o.dialogId + 1 })), []);
  const changeDialog = useCallback((id: number, dialog: Dialog) => setOpened((o) => (o.dialog && o.dialogId === id ? { ...o, dialog } : o)), []);

  const account = useRef<string>(undefined);
  const onNext = useCallback(
    (next: GroupState | null) => {
      // Someone else signed in, in another tab. Nothing that was open here is theirs.
      if (!next || (account.current !== undefined && account.current !== next.viewer.email)) setDialog(null);
      if (next) account.current = next.viewer.email;
    },
    [setDialog],
  );
  const { data: state, asOf, error, ended, reload } = useLoaded<GroupState>(`/api/groups/${groupId}/state`, onNext);
  const blocked = ended === 401 ? "signed_out" : ended === 404 ? "not_found" : null;
  const loadError = error ?? (asOf?.why === "offline" ? "There's no connection." : typeof asOf?.why === "object" ? asOf.why.error : null);

  const allWaiting = useWaiting(state?.viewer.account);
  const waiting = useMemo(() => allWaiting.filter((w) => w.group === groupId), [allWaiting, groupId]);
  const onSent = useCallback((groups: Set<string>) => groups.has(groupId) && void reload(), [groupId, reload]);
  // Not while something is open: it may be about one of them. It's sent when that's closed.
  useSending(asOf || dialog ? null : state, waiting, onSent);

  const api = useCallback(
    async <T,>(method: string, path: string, body?: RequestBody, signal?: AbortSignal): Promise<T> => {
      const started = performance.now();
      try {
        const data = await request<T>(method, `/api/groups/${groupId}${path}`, body, signal);
        console.log(`[timing] ${method} ${path} ${(performance.now() - started).toFixed(0)}ms`);
        // Refresh in the background so the dialog closes as soon as the save lands.
        if (method !== "GET") void reload();
        return data;
      } catch (err) {
        // Session expired, this member was removed from the group, or the item is already gone: re-check.
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) await reload();
        throw err;
      }
    },
    [groupId, reload],
  );

  const [failed, setFailed] = useState<string | null>(null);
  const tryApi = useCallback(
    async (method: string, path: string, body?: RequestBody) => {
      setFailed(null);
      try {
        await api(method, path, body);
      } catch (err) {
        setFailed(err instanceof Error ? err.message : "Something went wrong.");
      }
    },
    [api],
  );

  const value = useMemo<Store>(() => {
    const members = state?.members ?? [];
    const byId = new Map(members.map((m) => [m.id, m]));
    const categories = new Map(state?.categories.map((c) => [c.id, c]));
    const currency = state?.settings.currency ?? "USD";
    const memberIds = members.map((m) => m.id);
    const covered = coveredBy(state?.payments ?? []);
    const simplify = state?.settings.simplify_debts ?? true;
    const { stats, debts } = groupDebts(memberIds, state?.expenses ?? [], state?.payments ?? [], simplify);
    const meId = state?.viewer.member_id ?? null;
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
      activeMembers: members.filter((m) => !m.archived),
      stats,
      debts,
      debtsOn: (e) => debtsOn(memberIds, e, covered),
      stillOwed: stillOwed(memberIds, state?.expenses ?? [], state?.payments ?? [], simplify),
      hasParts: (id) => covered.has(id),
      dialog,
      dialogId,
      setDialog,
      changeDialog,
    };
  }, [groupId, state, blocked, loadError, asOf, waiting, reload, api, tryApi, dialog, dialogId, setDialog, changeDialog]);

  // The key makes everything start afresh for another account, so that nothing on the page is from one and saved for the other.
  return (
    <Ctx.Provider value={value}>
      <Fragment key={state?.viewer.email}>{children}</Fragment>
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
const deletedMember = (id: string): Member => ({ id, name: "Deleted person", color: "#a1a1aa", archived: true, created_at: "", email: null, avatar_url: null, linked: false });

/** Their name in a form, saying so if they're no longer in the group. */
export const personName = (m: Member) => (m.archived ? `${m.name} (former member)` : m.name);
