"use client";

import { Activity, BarChart3, ChevronLeft, LogOut, Plus, Receipt, Scale, Settings, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { signed } from "@/lib/balances";
import { findDraft } from "@/lib/payment-draft";
import { AuthScreen, CenteredCard } from "./AuthScreen";
import { Dialogs } from "./Dialogs";
import { usePushOwner } from "./Notifications";
import { InstallPrompt } from "./Pwa";
import { useSignOut } from "./SignOut";
import { GroupProvider, useGroup } from "./store";
import { ActivityTab } from "./tabs/ActivityTab";
import { BalancesTab } from "./tabs/BalancesTab";
import { ExpensesTab } from "./tabs/ExpensesTab";
import { InsightsTab } from "./tabs/InsightsTab";
import { PeopleTab } from "./tabs/PeopleTab";
import { SettingsTab } from "./tabs/SettingsTab";
import { Avatar, Button, Card, cx, LoadFailed, Loading } from "./ui";
import { AsOfNote, NotCounted } from "./Waiting";

const TABS = [
  { id: "expenses", label: "Expenses", icon: Receipt },
  { id: "balances", label: "Balances", icon: Scale },
  { id: "people", label: "People", icon: Users },
  { id: "activity", label: "Activity", icon: Activity },
  { id: "insights", label: "Insights", icon: BarChart3 },
  { id: "settings", label: "Settings", icon: Settings },
] as const;
type TabId = (typeof TABS)[number]["id"];

export default function App({ groupId }: { groupId: string }) {
  return (
    <GroupProvider groupId={groupId}>
      <Shell />
      <Dialogs />
    </GroupProvider>
  );
}

function useHashTab(): [TabId, (t: TabId) => void] {
  const [tab, setTab] = useState<TabId>("expenses");
  useEffect(() => {
    const read = () => {
      const h = window.location.hash.slice(1) as TabId;
      setTab(TABS.some((t) => t.id === h) ? h : "expenses");
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const select = (t: TabId) => {
    if (t === tab) return;
    // Not location.hash: that adds a history entry Next doesn't recognise, so Back from another page would
    // change the URL without changing the screen. With the path, so that a linked expense that isn't there yet doesn't open any more.
    window.history.pushState(null, "", `${window.location.pathname}#${t}`);
    setTab(t);
  };
  return [tab, select];
}

/**
 * Opens the expense a notification was about, once the group is there, and takes it out of the address again. It's most likely newer than a copy of the group, so
 * if that doesn't have it, it waits for the latest, unless someone opens something else or another tab in the meantime.
 */
function useLinkedExpense() {
  const { state, asOf, dialog, setDialog } = useGroup();
  const isOld = asOf !== null;
  const isOpen = dialog !== null;
  useEffect(() => {
    if (!state) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get("expense");
    if (!id) return;
    const expense = state.expenses.find((e) => e.id === id);
    if (!expense && isOld && !isOpen) return;
    url.searchParams.delete("expense");
    window.history.replaceState(null, "", url);
    // Someone may have deleted it since. Then the group is as close as it gets.
    if (expense && !isOpen) setDialog({ kind: "expense-detail", expense });
  }, [state, isOld, isOpen, setDialog]);
}

/** Opens the form of a payment again that someone was making in another app when the page was dropped. */
function useUnfinishedPayment() {
  const { groupId, state, setDialog } = useGroup();
  const account = state?.viewer.account;
  const looked = useRef(false);
  useEffect(() => {
    if (!account || looked.current) return;
    looked.current = true;
    const draft = findDraft(groupId, account);
    if (draft) setDialog({ kind: "settle", prefill: { from: draft.from, to: draft.to, amount: draft.suggested, draft } });
  }, [groupId, account, setDialog]);
}

function Shell() {
  const { state, asOf, blocked, loadError, waiting, reload, setDialog, activeMembers } = useGroup();
  useUnfinishedPayment();
  // After that one, so if there are both, this is what opens.
  useLinkedExpense();
  usePushOwner(state?.viewer.email);
  const [tab, setTab] = useHashTab();

  if (blocked === "signed_out") return <AuthScreen />;
  if (blocked === "not_found") {
    return (
      <CenteredCard>
        <p className="font-medium">Group not found</p>
        <p className="mt-1 text-sm text-muted">It doesn&apos;t exist, or you&apos;re not a member. If you were invited, open the invite link again.</p>
        <Link href="/" className="mt-4 inline-block text-sm font-medium underline underline-offset-2">
          Your groups
        </Link>
      </CenteredCard>
    );
  }

  if (!state)
    return loadError ? (
      <LoadFailed
        title="Couldn't load the group"
        message={loadError}
        notKept="This group wasn't opened on this device yet, or the device didn't keep a copy to show."
        onRetry={reload}
      >
        {/* An installed app has no Back button of its own. */}
        <Link href="/" className="mt-4 block text-sm font-medium underline underline-offset-2">
          Your groups
        </Link>
      </LoadFailed>
    ) : (
      <Loading />
    );

  const addExpense = () => (activeMembers.length ? setDialog({ kind: "expense", expense: null }) : setTab("people"));
  const settleUp = () => setDialog({ kind: "settle", prefill: {} });

  return (
    <div className="mx-auto min-h-dvh max-w-5xl">
      <Header onAdd={addExpense} onSettle={settleUp} />
      <main className="px-4 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:px-6 md:pb-12">
        <InstallPrompt className="mb-4 md:hidden" />
        <AsOfNote asOf={asOf} onRetry={reload} className="mb-4" />
        <Summary />

        <nav className="mb-5 hidden overflow-x-auto border-b border-border md:block" aria-label="Sections">
          <div className="flex gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cx(
                  "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors",
                  tab === t.id ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                <t.icon size={15} />
                {t.label}
              </button>
            ))}
          </div>
        </nav>

        {(tab === "balances" || tab === "insights") && <NotCounted list={waiting} onShow={() => setTab("expenses")} className="mb-5" />}
        {tab === "expenses" && <ExpensesTab onAdd={addExpense} />}
        {tab === "balances" && <BalancesTab />}
        {tab === "people" && <PeopleTab onOpenSettings={() => setTab("settings")} />}
        {tab === "activity" && <ActivityTab />}
        {tab === "insights" && <InsightsTab />}
        {tab === "settings" && <SettingsTab />}
      </main>

      <BottomNav tab={tab} setTab={setTab} />
    </div>
  );
}

function BottomNav({ tab, setTab }: { tab: TabId; setTab: (t: TabId) => void }) {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      aria-label="Primary"
    >
      <div className="flex">
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={active ? "page" : undefined}
              className={cx(
                "flex min-h-14 min-w-0 flex-1 touch-manipulation flex-col items-center justify-center gap-1 px-0.5 text-[10px] leading-none font-medium",
                active ? "text-fg" : "text-muted",
              )}
            >
              <t.icon size={20} strokeWidth={active ? 2.35 : 1.75} />
              <span className="max-w-full truncate">{t.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function Header({ onAdd, onSettle }: { onAdd: () => void; onSettle: () => void }) {
  const { state, activeMembers, me } = useGroup();
  const { signOut, signOutError } = useSignOut(state?.viewer.account);
  const s = state!;

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-bg/90 backdrop-blur md:static md:border-b-0 md:bg-transparent">
      <div className="flex items-center gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 md:px-6 md:pt-7 md:pb-7">
        <Link
          href="/"
          className="-mr-1 -ml-3 flex h-11 w-9 shrink-0 touch-manipulation items-center justify-center rounded-lg text-muted hover:bg-subtle hover:text-fg"
          aria-label="Back to your groups"
          title="Your groups"
        >
          <ChevronLeft size={22} />
        </Link>
        <div className="mr-auto min-w-0">
          <h1 className="truncate text-lg font-semibold tracking-tight md:text-2xl">{s.settings.group_name}</h1>
          <div className="mt-1.5 flex items-center gap-2">
            <div className="flex -space-x-1.5">
              {activeMembers.slice(0, 6).map((m) => (
                <span key={m.id} className="rounded-full ring-2 ring-bg">
                  <Avatar member={m} size={22} />
                </span>
              ))}
            </div>
            <span className="text-xs text-muted">
              {activeMembers.length} {activeMembers.length === 1 ? "person" : "people"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onAdd}
            className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-full bg-accent text-accent-fg md:hidden"
            aria-label="Add expense"
          >
            <Plus size={20} />
          </button>
          <div className="flex items-center gap-2 rounded-full border border-border bg-surface py-1 pr-1 pl-1">
            <Avatar member={me} size={28} />
            <span className="hidden max-w-32 truncate text-[13px] font-medium md:inline">{me?.name}</span>
            <button
              type="button"
              onClick={signOut}
              className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-subtle hover:text-fg md:h-8 md:w-8"
              title={`Sign out ${s.viewer.email}`}
              aria-label="Sign out"
            >
              <LogOut size={16} />
            </button>
          </div>
          <div className="hidden gap-2 md:flex">
            <Button onClick={onSettle}>Settle up</Button>
            <Button variant="primary" onClick={onAdd}>
              <Plus size={16} /> Add expense
            </Button>
          </div>
        </div>
      </div>
      {signOutError}
    </header>
  );
}

function Summary() {
  const { state, me, stats, debts, fmt } = useGroup();
  const s = state!;
  const total = s.expenses.reduce((a, e) => a + signed(e, e.amount_cents), 0);

  if (me) {
    const net = stats.get(me.id)?.net ?? 0;
    const owe = debts.filter((d) => d.from === me.id).reduce((a, d) => a + d.amount, 0);
    const owed = debts.filter((d) => d.to === me.id).reduce((a, d) => a + d.amount, 0);
    return (
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Your balance" value={net === 0 ? "Settled up" : `${net > 0 ? "+" : "−"}${fmt(Math.abs(net))}`} tone={net > 0 ? "owed" : net < 0 ? "owe" : undefined} />
        <Stat label="You owe" value={fmt(owe)} tone={owe ? "owe" : undefined} />
        <Stat label="You are owed" value={fmt(owed)} tone={owed ? "owed" : undefined} />
        <Stat label="Your total share" value={fmt(stats.get(me.id)?.share ?? 0)} sub={`of ${fmt(total)} group spend`} />
      </div>
    );
  }

  const outstanding = debts.reduce((a, d) => a + d.amount, 0);
  return (
    <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Stat label="Total group spend" value={fmt(total)} />
      <Stat label="Expenses" value={String(s.expenses.length)} />
      <Stat label="Outstanding" value={fmt(outstanding)} tone={outstanding ? "owe" : undefined} />
      <Stat label="Payments to settle" value={String(debts.length)} sub={s.settings.simplify_debts ? "debts simplified" : "not simplified"} />
    </div>
  );
}

function Stat({ label, value, tone, sub }: { label: string; value: string; tone?: "owe" | "owed"; sub?: string }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={cx("mt-0.5 truncate text-lg font-semibold tabular", tone === "owe" && "text-owe", tone === "owed" && "text-owed")}>{value}</p>
      {sub && <p className="truncate text-[11px] text-muted">{sub}</p>}
    </Card>
  );
}
