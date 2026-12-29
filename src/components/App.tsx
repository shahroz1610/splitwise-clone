"use client";

import { BarChart3, ChevronLeft, LayoutGrid, Plus, Receipt, Scale } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { findDraft } from "@/lib/payment-draft";
import { AuthScreen, CenteredCard } from "./AuthScreen";
import { CategoriesCard } from "./Categories";
import { Dialogs } from "./Dialogs";
import { Lead, useHasLead } from "./Lead";
import { usePushOwner } from "./Notifications";
import { InstallPrompt } from "./Pwa";
import { PlacesContext, useHashPlaces, usePlaces, type View } from "./places";
import { Rail } from "./Rail";
import { ShellSkeleton } from "./ShellSkeleton";
import { GroupSidebar } from "./Sidebar";
import { AccountMenu } from "./SignOut";
import { GroupProvider, Said, useGroup } from "./store";
import { ActivityTab } from "./tabs/ActivityTab";
import { BalancesTab } from "./tabs/BalancesTab";
import { ExpensesTab } from "./tabs/ExpensesTab";
import { GroupTab } from "./tabs/GroupTab";
import { InsightsTab } from "./tabs/InsightsTab";
import { SettingsTab } from "./tabs/SettingsTab";
import { Button, cx, DialogColumn, LoadFailed, useWide } from "./ui";
import { AsOfNote, NotCounted } from "./Waiting";

const PLACES = [
  { id: "expenses", label: "Expenses", icon: Receipt },
  { id: "balances", label: "Balances", icon: Scale },
  { id: "insights", label: "Insights", icon: BarChart3 },
  { id: "group", label: "Group", icon: LayoutGrid },
] as const;

/** The ones under Group. */
const GROUP_VIEWS = [
  { id: "group", label: "Overview" },
  { id: "activity", label: "Activity" },
  { id: "categories", label: "Categories" },
  { id: "settings", label: "Settings" },
] as const satisfies { id: View; label: string }[];

export default function App({ groupId }: { groupId: string }) {
  return (
    <GroupProvider groupId={groupId}>
      <Shell />
    </GroupProvider>
  );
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

/** Opens the form for a new expense if the address says so, once the group is there, and takes that out of it again. */
function useLinkedAdd(add: () => void) {
  const { state } = useGroup();
  const latest = useRef(add);
  useEffect(() => {
    latest.current = add;
  });
  useEffect(() => {
    if (!state) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("add")) return;
    url.searchParams.delete("add");
    window.history.replaceState(null, "", url);
    latest.current();
  }, [state]);
}

function Shell() {
  const { state, asOf, blocked, loadError, waiting, reload, setDialog, activeMembers } = useGroup();
  const places = useHashPlaces(state !== null);
  const { place, go } = places;
  const wide = useWide();
  const hasLead = useHasLead();
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const addExpense = () => (activeMembers.length ? setDialog({ kind: "expense", expense: null }) : go("people"));

  useUnfinishedPayment();
  // After that one, so if there are both, this is what opens.
  useLinkedExpense();
  useLinkedAdd(addExpense);
  usePushOwner(state?.viewer.email);

  if (blocked === "signed_out") return <AuthScreen />;
  if (blocked === "not_found") {
    return (
      <CenteredCard>
        <p className="text-section">Group not found</p>
        <p className="mt-1 text-muted">It doesn&apos;t exist, or you&apos;re not a member. If you were invited, open the invite link again.</p>
        <Link href="/" className="mt-4 inline-block font-semibold text-link underline underline-offset-2">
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
        <Link href="/" className="mt-4 block font-semibold text-link underline underline-offset-2">
          Your groups
        </Link>
      </LoadFailed>
    ) : (
      <ShellSkeleton />
    );

  const hasRail = wide && place === "expenses" && hasLead;
  return (
    <PlacesContext value={places}>
      <DialogColumn value={column}>
        <div className="ui-shell" data-rail={hasRail || undefined}>
          {wide && <GroupSidebar />}
          <div className="flex min-h-dvh min-w-0 flex-col lg:col-start-2">
            <Header onAdd={addExpense} />
            <main className="@container mx-auto w-full max-w-[40rem] flex-1 px-4 pt-3 pb-[calc(var(--bar-height)+1.5rem+env(safe-area-inset-bottom))] lg:max-w-none lg:px-6 lg:pt-6 lg:pb-12">
              <InstallPrompt className="mb-4 lg:hidden" />
              <AsOfNote asOf={asOf} onRetry={reload} className="mb-4" />
              {(place === "balances" || place === "insights") && <NotCounted list={waiting} onShow={() => go("expenses")} className="mb-4" />}
              {/* Next to the expenses it's in the rail. */}
              {(place === "balances" || (place === "expenses" && !wide)) && <Lead listed={place === "balances"} className="mb-4" />}
              {place === "expenses" && <ExpensesTab onAdd={addExpense} />}
              {place === "balances" && <BalancesTab />}
              {place === "insights" && <InsightsTab />}
              {place === "group" && <GroupPlace />}
            </main>
            <Said />
          </div>
          <aside aria-label="Details" className="ui-column lg:col-start-3">
            {hasRail && (
              <div className="ui-rail h-full overflow-y-auto py-5 pr-6 pl-0.5">
                <Rail />
              </div>
            )}
            <div ref={setColumn} />
            <Dialogs />
          </aside>
          <BottomBar onAdd={addExpense} />
        </div>
      </DialogColumn>
    </PlacesContext>
  );
}

function Header({ onAdd }: { onAdd: () => void }) {
  const { state, activeMembers, me, mayLeave, setDialog } = useGroup();
  const { place, go } = usePlaces();
  const { settings, viewer } = state!;
  return (
    <>
      <header className="sticky top-0 z-30 bg-bg lg:static">
        <div className="mx-auto flex max-w-[40rem] items-center gap-1 px-4 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 lg:max-w-none lg:gap-3 lg:px-6 lg:pt-5 lg:pb-4">
          <Link
            href="/"
            onNavigate={(e) => {
              if (!mayLeave()) e.preventDefault();
            }}
            className="ui-icon-button -ml-3 lg:hidden"
            aria-label="Back to your groups"
            title="Your groups"
          >
            <ChevronLeft size={24} />
          </Link>
          <div className="mr-auto min-w-0">
            <h1 className="truncate text-title">{settings.group_name}</h1>
            <p className="text-small text-muted">
              {activeMembers.length} {activeMembers.length === 1 ? "person" : "people"}
            </p>
          </div>
          <div className="-mr-1.5 shrink-0 lg:hidden">
            <AccountMenu viewer={viewer} member={me} mayLeave={mayLeave} />
          </div>
          <div className="hidden shrink-0 gap-2 lg:flex">
            <Button onClick={() => setDialog({ kind: "settle", prefill: {} })}>Settle up</Button>
            <Button variant="primary" onClick={onAdd}>
              <Plus size={18} aria-hidden /> Add expense
            </Button>
          </div>
        </div>
      </header>
      <nav aria-label="Sections" className="hidden px-6 lg:block">
        <div className="ui-segments">
          {PLACES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => go(p.id)}
              aria-current={place === p.id ? "page" : undefined}
              className="ui-segment text-small tracking-[0.04em] uppercase xl:px-5"
            >
              {p.label}
            </button>
          ))}
        </div>
      </nav>
    </>
  );
}

function BottomBar({ onAdd }: { onAdd: () => void }) {
  const { place, go } = usePlaces();
  const [first, second, ...others] = PLACES.map(({ id, label, icon: Icon }) => {
    const active = place === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => go(id)}
        aria-current={active ? "page" : undefined}
        className={cx(
          "flex min-w-0 touch-manipulation flex-col items-center justify-center gap-1 text-xs leading-none",
          active ? "font-bold text-accent" : "font-medium text-muted",
        )}
      >
        <Icon size={22} strokeWidth={active ? 2.25 : 1.75} aria-hidden />
        <span className="max-w-full truncate">{label}</span>
      </button>
    );
  });
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bar pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] lg:hidden"
    >
      <div className="mx-auto grid h-(--bar-height) max-w-[40rem] grid-cols-5 px-1">
        {first}
        {second}
        <button
          type="button"
          onClick={onAdd}
          aria-label="Add expense"
          className="m-auto flex h-13 w-13 touch-manipulation items-center justify-center rounded-card bg-accent text-accent-fg transition-colors hover:bg-accent-hover"
        >
          <Plus size={26} strokeWidth={2.25} aria-hidden />
        </button>
        {others}
      </div>
    </nav>
  );
}

/** The group itself and its other views. With enough room there's a list of them, otherwise each leads back to the first. */
function GroupPlace() {
  const { view, go } = usePlaces();
  const title = GROUP_VIEWS.find((v) => v.id === view)!.label;
  return (
    <div className="@2xl:grid @2xl:grid-cols-[11rem_minmax(0,1fr)] @2xl:items-start @2xl:gap-6">
      <nav aria-label="Group" className="hidden @2xl:block">
        <ul className="space-y-1">
          {GROUP_VIEWS.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                onClick={() => go(v.id)}
                aria-current={view === v.id ? "page" : undefined}
                className={cx(
                  "min-h-10 w-full rounded-control border border-transparent px-3 text-left font-semibold transition-colors",
                  view === v.id ? "border-(--card-line)! bg-surface shadow-card" : "text-muted hover:bg-subtle hover:text-fg",
                )}
              >
                {v.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0">
        {view !== "group" && (
          <button type="button" onClick={() => go("group")} className="-mt-1 -ml-1.5 flex min-h-11 touch-manipulation items-center gap-1 pr-3 font-semibold text-link @2xl:hidden">
            <ChevronLeft size={20} aria-hidden /> Group
          </button>
        )}
        {/* Categories say it themselves. */}
        {view !== "categories" && <h2 className={view === "group" ? "sr-only" : "mb-3 text-title"}>{title}</h2>}
        {view === "group" && <GroupTab />}
        {view === "activity" && <ActivityTab />}
        {view === "categories" && <CategoriesCard />}
        {view === "settings" && <SettingsTab />}
      </div>
    </div>
  );
}
