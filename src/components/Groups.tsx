"use client";

import { ChevronRight, LogOut, Plus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { totalsByCurrency } from "@/lib/balances";
import { CURRENCIES, formatMoney } from "@/lib/money";
import { ApiError, request, useLatest } from "@/lib/request";
import type { GroupList, GroupSummary } from "@/lib/types";
import { AuthScreen } from "./AuthScreen";
import { usePushOwner } from "./Notifications";
import { InstallPrompt } from "./Pwa";
import { useSignOut } from "./SignOut";
import { Avatar, Button, Card, cx, Empty, ErrorText, Field, Input, LoadFailed, Loading, Modal, Select, useOnScreen } from "./ui";

export function Groups() {
  const [list, setList] = useState<GroupList | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Which time it is that the form for a new group is open, or null. */
  const [creating, setCreating] = useState<number | null>(null);
  const opened = useRef(0);

  const { signOut, signOutError } = useSignOut();
  usePushOwner(list?.viewer.email);
  const start = useLatest();

  const reload = useCallback(async () => {
    const isLatest = start();
    try {
      const next = await request<GroupList>("GET", "/api/groups");
      if (!isLatest()) return;
      setList(next);
      setSignedOut(false);
      setLoadError(null);
    } catch (err) {
      if (!isLatest()) return;
      if (err instanceof ApiError && err.status === 401) {
        setSignedOut(true);
        setList(null);
        setCreating(null);
        setLoadError(null);
      } else setLoadError(err instanceof Error ? err.message : "Could not load your groups.");
    }
  }, [start]);

  useEffect(() => {
    // Also runs when coming back from a group, which refreshes the balances.
    reload();
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  if (signedOut) return <AuthScreen />;
  if (!list) return loadError ? <LoadFailed title="Couldn't load your groups" message={loadError} onRetry={reload} /> : <Loading />;

  const { groups, viewer, create } = list;
  const startCreating = () => setCreating(++opened.current);
  return (
    <div className="mx-auto min-h-dvh max-w-2xl px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] md:px-6">
      <header className="flex items-center gap-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-4 md:pt-7 md:pb-7">
        <h1 className="mr-auto truncate text-lg font-semibold tracking-tight md:text-2xl">Your groups</h1>
        {groups.length > 0 && (
          <Button variant="primary" onClick={startCreating}>
            <Plus size={16} /> New group
          </Button>
        )}
        <Button variant="ghost" className="w-11 px-0 md:w-10" onClick={signOut} title={`Sign out ${viewer.email}`} aria-label="Sign out">
          <LogOut size={16} />
        </Button>
        {signOutError}
      </header>

      <main>
        <InstallPrompt className="mb-4" />
        {groups.length === 0 ? (
          <Card>
            <Empty icon={<Users size={22} />} title="No groups yet">
              Been invited to one? Open the invite link you were sent, signed in as {viewer.email}.
              {create === "disabled" ? (
                <p className="mt-3">Creating groups is switched off here until the owner sets a passcode.</p>
              ) : (
                <div className="mt-4">
                  <Button variant="primary" onClick={startCreating}>
                    <Plus size={16} /> New group
                  </Button>
                </div>
              )}
            </Empty>
          </Card>
        ) : (
          <>
            <Totals groups={groups} />
            <Card className="divide-y divide-border overflow-hidden">
              {groups.map((g) => (
                <GroupRow key={g.id} group={g} />
              ))}
            </Card>
          </>
        )}
      </main>

      {creating && <NewGroup key={creating} list={list} onClose={() => setCreating((c) => (c === creating ? null : c))} onCreatedLate={reload} />}
    </div>
  );
}

function Totals({ groups }: { groups: GroupSummary[] }) {
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Overall</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {totalsByCurrency(groups).map(({ currency, owed, owe }) => {
          const net = owed - owe;
          return (
            <Card key={currency} className="px-4 py-3">
              <p className="text-xs text-muted">{currency}</p>
              <p className={cx("mt-0.5 truncate text-lg font-semibold tabular", net > 0 && "text-owed", net < 0 && "text-owe")}>
                {net === 0 ? (owe ? formatMoney(0, currency) : "Settled up") : `${net > 0 ? "+" : "−"}${formatMoney(Math.abs(net), currency)}`}
              </p>
              {owed > 0 && <p className="truncate text-[11px] text-muted">You are owed {formatMoney(owed, currency)}</p>}
              {owe > 0 && <p className="truncate text-[11px] text-muted">You owe {formatMoney(owe, currency)}</p>}
            </Card>
          );
        })}
      </div>
    </section>
  );
}

function GroupRow({ group: g }: { group: GroupSummary }) {
  const net = g.net_cents;
  return (
    <Link href={`/groups/${g.id}`} className="flex items-center gap-3 px-4 py-3.5 hover:bg-subtle/60">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{g.name}</p>
        <p className="text-xs text-muted">
          {g.member_count} {g.member_count === 1 ? "person" : "people"}
        </p>
      </div>
      <div className="shrink-0 text-right">
        {net === 0 ? (
          <p className="text-sm text-muted">Settled up</p>
        ) : (
          <>
            <p className={cx("text-[11px]", net > 0 ? "text-owed" : "text-owe")}>{net > 0 ? "you are owed" : "you owe"}</p>
            <p className={cx("text-sm font-medium tabular", net > 0 ? "text-owed" : "text-owe")}>{formatMoney(Math.abs(net), g.currency)}</p>
          </>
        )}
      </div>
      <ChevronRight size={16} className="shrink-0 text-muted" />
    </Link>
  );
}

/** `onCreatedLate` is for when someone cancelled or left while it was being created: then it's only added to the list. */
function NewGroup({ list, onClose, onCreatedLate }: { list: GroupList; onClose: () => void; onCreatedLate: () => void }) {
  const onScreen = useOnScreen();
  const router = useRouter();
  const needsPasscode = list.create === "passcode";
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState(list.groups[0]?.currency ?? "USD");
  const [memberName, setMemberName] = useState(list.viewer.name);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      onClose={onClose}
      title="New group"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="group-form" variant="primary" disabled={busy || !name.trim() || !memberName.trim() || (needsPasscode && !passcode)}>
            {busy ? "Creating…" : "Create group"}
          </Button>
        </>
      }
    >
      <form id="group-form" onSubmit={submit} className="space-y-4">
        <div className="flex items-center gap-3 border-b border-border pb-4">
          <Avatar member={list.viewer} size={36} />
          <p className="min-w-0 truncate text-sm text-muted">{list.viewer.email}</p>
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
    </Modal>
  );
}
