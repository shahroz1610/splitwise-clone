"use client";

import { Plus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { totalsByCurrency } from "@/lib/balances";
import { CURRENCIES, formatMoney } from "@/lib/money";
import { joinNames } from "@/lib/names";
import { request } from "@/lib/request";
import type { GroupList, GroupSummary } from "@/lib/types";
import { AuthScreen } from "./AuthScreen";
import { LeadAmount } from "./Lead";
import { usePushOwner } from "./Notifications";
import { InstallPrompt } from "./Pwa";
import { GroupsSkeleton } from "./ShellSkeleton";
import { Sidebar } from "./Sidebar";
import { AccountMenu } from "./SignOut";
import { Avatar, Button, Card, CardRule, cx, DialogColumn, Empty, ErrorText, Field, Input, LoadFailed, Locked, Modal, Money, Select, useOnScreen, useWide } from "./ui";
import { useLoaded } from "./useLoaded";
import { AsOfNote, useSending, useWaiting, WaitingCard } from "./Waiting";

const FORM_ID = "group-form";

export function Groups() {
  /** Which time it is that the form for a new group is open, or null. */
  const [creating, setCreating] = useState<number | null>(null);
  const opened = useRef(0);
  /** Whether something was typed into that form that would be lost. */
  const typed = useRef(false);
  const wide = useWide();
  const [column, setColumn] = useState<HTMLElement | null>(null);

  const onNext = useCallback((next: GroupList | null) => {
    if (!next) setCreating(null);
  }, []);
  // Also loads when coming back from a group, which refreshes the balances.
  const { data: list, asOf, error, ended, reload } = useLoaded<GroupList>("/api/groups", onNext);
  usePushOwner(list?.viewer.email);
  const waiting = useWaiting(list?.viewer.account);
  const onSent = useCallback(() => void reload(), [reload]);
  useSending(asOf ? null : list, waiting, onSent);

  if (ended) return <AuthScreen />;
  if (!list)
    return error ? (
      <LoadFailed title="Couldn't load your groups" message={error} notKept="They weren't loaded on this device yet, or the device didn't keep a copy to show." onRetry={reload} />
    ) : (
      <GroupsSkeleton />
    );

  const { groups, viewer, create } = list;

  function startCreating() {
    if (create === "disabled") return;
    // It can be open already, next to the page.
    if (creating) return document.getElementById(FORM_ID)?.querySelector("input")?.focus();
    typed.current = false;
    setCreating(++opened.current);
  }

  /** This page stays in the background, so close the form, unless they'd rather keep what they typed. */
  function mayLeave() {
    if (creating && typed.current && !window.confirm("Leave without creating the group? What you typed will be lost.")) return false;
    setCreating(null);
    return true;
  }

  const newGroup = (
    <>
      <Plus size={18} aria-hidden /> New group
    </>
  );
  const isEmpty = groups.length === 0;
  return (
    <DialogColumn value={column}>
      <div className="ui-shell" data-rail={!isEmpty || undefined}>
        <Suspense>
          <LinkedNew onNew={startCreating} />
        </Suspense>
        {wide && <Sidebar list={list} current={null} mayLeave={mayLeave} onNew={startCreating} viewer={viewer} />}
        <div className="flex min-h-dvh min-w-0 flex-col lg:col-start-2">
          <header className="mx-auto flex w-full max-w-[40rem] items-center gap-3 px-4 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 lg:min-h-19 lg:max-w-none lg:px-6 lg:pt-5 lg:pb-4">
            <h1 className="mr-auto min-w-0 truncate text-title">Your groups</h1>
            <div className="-mr-1.5 shrink-0 lg:hidden">
              <AccountMenu viewer={viewer} mayLeave={mayLeave} />
            </div>
            {!isEmpty && (
              <Button variant="primary" className="max-lg:hidden" onClick={startCreating}>
                {newGroup}
              </Button>
            )}
          </header>

          <main className="@container mx-auto w-full max-w-[40rem] flex-1 px-4 pt-2 pb-6 lg:max-w-none lg:px-6 lg:pb-12">
            <InstallPrompt className="mb-4" />
            <AsOfNote asOf={asOf} onRetry={reload} className="mb-4" />
            {!wide && !isEmpty && <Totals groups={groups} />}
            <WaitingCard list={waiting} onAgain={reload} className="mb-6" />
            {isEmpty ? (
              <Card>
                <Empty icon={<Users size={24} />} title="No groups yet">
                  Been invited to one? Open the invite link you were sent, signed in as <span className="break-words">{viewer.email}</span>.
                  {create === "disabled" ? (
                    <p className="mt-3">Creating groups is switched off here until the owner sets a passcode.</p>
                  ) : (
                    <div className="mt-4">
                      <Button variant="primary" onClick={startCreating}>
                        {newGroup}
                      </Button>
                    </div>
                  )}
                </Empty>
              </Card>
            ) : (
              <Card className="overflow-hidden">
                <ul>
                  {groups.map((g) => (
                    <GroupRow key={g.id} group={g} mayLeave={mayLeave} />
                  ))}
                </ul>
              </Card>
            )}
          </main>

          {!isEmpty && (
            <div className="sticky bottom-0 z-30 border-t border-border bg-bar px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] lg:hidden">
              <Button variant="primary" size="lg" className="mx-auto flex w-full max-w-[38rem]" onClick={startCreating}>
                {newGroup}
              </Button>
            </div>
          )}
        </div>
        <aside aria-label="Details" className="ui-column lg:col-start-3">
          {wide && !isEmpty && (
            <div className="ui-rail h-full overflow-y-auto py-5 pr-6 pl-0.5">
              <Card>
                <Totals groups={groups} divided />
              </Card>
            </div>
          )}
          <div ref={setColumn} />
          {creating && <NewGroup key={creating} list={list} typed={typed} onClose={() => setCreating((c) => (c === creating ? null : c))} onCreatedLate={reload} />}
        </aside>
      </div>
    </DialogColumn>
  );
}

/** Opens the form for a new group if the address says so, and takes that out of it again. */
function LinkedNew({ onNew }: { onNew: () => void }) {
  const params = useSearchParams();
  const latest = useRef(onNew);
  useEffect(() => {
    latest.current = onNew;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `params` is only for noticing that the address changed. The one for this page when it's shown offline is only in `window`.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("new")) return;
    url.searchParams.delete("new");
    window.history.replaceState(null, "", url);
    latest.current();
  }, [params]);
  return null;
}

/** What the viewer is owed or owes in all their groups, for each currency on its own: in a card if `divided`, otherwise at the top of the page. */
function Totals({ groups, divided }: { groups: GroupSummary[]; divided?: boolean }) {
  const totals = totalsByCurrency(groups);
  const open = totals.filter((t) => t.owed || t.owe);
  const settled = totals.filter((t) => !t.owed && !t.owe).map((t) => t.currency);
  const part = divided ? "p-5" : "min-w-0";
  if (open.length === 0)
    return (
      <section aria-label="Where you stand" className={divided ? part : "mb-6"}>
        <p className="text-title">You&apos;re settled up</p>
        <p className="mt-1 text-muted">
          {groups.length === 1 ? "You owe nothing in your group, and nobody there owes you." : "You owe nothing in any of your groups, and nobody there owes you."}
        </p>
      </section>
    );
  return (
    <section aria-label="Where you stand" className={divided ? undefined : "mb-6 flex flex-wrap gap-x-6 gap-y-4"}>
      {open.map(({ currency, owed, owe }, i) => {
        const net = owed - owe;
        return (
          <div key={currency}>
            {divided && i > 0 && <CardRule />}
            <div className={part}>
              <p className="font-semibold">{net > 0 ? "You are owed" : net < 0 ? "You owe" : "You owe as much as you are owed"}</p>
              <LeadAmount cents={Math.abs(net)} currency={currency} className={net > 0 ? "text-owed" : net < 0 ? "text-owe" : undefined} />
              {owed > 0 && owe > 0 && (
                <p className="mt-2 text-muted">
                  {formatMoney(owed, currency)} owed to you, {formatMoney(owe, currency)} owed by you
                </p>
              )}
            </div>
          </div>
        );
      })}
      {settled.length > 0 && (
        <div className="basis-full">
          {divided && <CardRule />}
          <p className={cx("text-muted", divided && "px-5 py-3")}>Settled up in {joinNames(settled)}</p>
        </div>
      )}
    </section>
  );
}

function GroupRow({ group: g, mayLeave }: { group: GroupSummary; mayLeave: () => boolean }) {
  const net = g.net_cents;
  const onNavigate = (e: { preventDefault: () => void }) => {
    if (!mayLeave()) e.preventDefault();
  };
  return (
    <li className="flex items-center border-rule not-first:border-t-2">
      <Link href={`/groups/${g.id}`} onNavigate={onNavigate} className="ui-row min-h-16 min-w-0 flex-1 pr-2 -outline-offset-2">
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 font-semibold break-words">{g.name}</span>
          <span className="block text-small text-muted">
            {g.member_count} {g.member_count === 1 ? "person" : "people"}
          </span>
        </span>
        <span className="shrink-0 text-right">
          {net === 0 ? (
            <span className="text-muted">Settled up</span>
          ) : (
            <>
              <span className="block text-small text-muted">{net > 0 ? "you are owed" : "you owe"}</span>
              <Money cents={Math.abs(net)} currency={g.currency} className={cx("block text-lg leading-snug font-semibold", net > 0 ? "text-owed" : "text-owe")} />
            </>
          )}
        </span>
      </Link>
      <Link
        href={`/groups/${g.id}?add`}
        onNavigate={onNavigate}
        aria-label={`Add expense to ${g.name}`}
        title={`Add expense to ${g.name}`}
        className="ui-icon-button mr-2 text-link -outline-offset-2"
      >
        <Plus size={22} aria-hidden />
      </Link>
    </li>
  );
}

/** `onCreatedLate` is for when someone cancelled or left while it was being created: then it's only added to the list. */
function NewGroup({ list, typed, onClose, onCreatedLate }: { list: GroupList; typed: React.RefObject<boolean>; onClose: () => void; onCreatedLate: () => void }) {
  const onScreen = useOnScreen();
  const router = useRouter();
  const needsPasscode = list.create === "passcode";
  const [atFirst] = useState({ currency: list.groups[0]?.currency ?? "USD", memberName: list.viewer.name });
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState(atFirst.currency);
  const [memberName, setMemberName] = useState(atFirst.memberName);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // While it's being created nothing is lost, also if they leave.
    typed.current = !busy && Boolean(name.trim() || passcode || currency !== atFirst.currency || memberName.trim() !== atFirst.memberName.trim());
  }, [typed, busy, name, passcode, currency, memberName, atFirst]);
  function close() {
    if (!typed.current || window.confirm("Close this without creating the group? What you typed will be lost.")) onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id } = await request<{ id: string }>("POST", "/api/groups", {
        name: name.trim(),
        currency,
        member_name: memberName.trim(),
        ...(needsPasscode && { passcode }),
      });
      // This screen stays mounted in the background, so close the dialog before leaving.
      const stayed = onScreen.current;
      onClose();
      if (stayed) router.push(`/groups/${id}`);
      else onCreatedLate();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the group.");
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={close}
      title="New group"
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" form={FORM_ID} variant="primary" disabled={busy || !name.trim() || !memberName.trim() || (needsPasscode && !passcode)}>
            {busy ? "Creating…" : "Create group"}
          </Button>
        </>
      }
    >
      <Locked value={busy}>
        <form id={FORM_ID} onSubmit={submit} className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar member={list.viewer} size={36} />
            <p className="min-w-0 text-muted break-words">{list.viewer.email}</p>
          </div>
          <Field label="Group name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Flat, trip, family…" maxLength={80} />
          </Field>
          <Field label="Currency">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Your name in the group">
            <Input value={memberName} onChange={(e) => setMemberName(e.target.value)} maxLength={60} />
          </Field>
          {needsPasscode && (
            <Field label="Passcode" hint="Only needed for your first group. The owner of this app has it.">
              <Input type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoComplete="off" />
            </Field>
          )}
          <ErrorText>{error}</ErrorText>
        </form>
      </Locked>
    </Modal>
  );
}
