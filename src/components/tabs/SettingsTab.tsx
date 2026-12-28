"use client";

import { Copy, Download, LogOut, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CURRENCIES } from "@/lib/money";
import { useLatest } from "@/lib/request";
import type { GroupState, Settings } from "@/lib/types";
import { CategoriesCard } from "../Categories";
import { DefaultSplitCard } from "../DefaultSplit";
import { ImportCard } from "../Import";
import { NotificationsCard } from "../Notifications";
import { useSignOut } from "../SignOut";
import { useGroup } from "../store";
import { UpiCard } from "../Upi";
import { Avatar, Button, buttonClass, Card, ErrorText, Field, Input, Select, Toggle } from "../ui";

export function SettingsTab() {
  const { groupId, state, asOf, api, tryApi, me } = useGroup();
  const { signOut, signOutEverywhere, signOutError } = useSignOut(state!.viewer.account);
  // Values the server has accepted but the group on screen doesn't show yet. They stand in for the old ones until the
  // next refresh, which may be the one after a save or, if that failed, a later one. `over` is the state they cover.
  const [accepted, setAccepted] = useState<{ values: Partial<Settings>; over?: GroupState } | null>(null);
  if (accepted && !accepted.over) setAccepted({ ...accepted, over: state! });
  else if (accepted && accepted.over !== state) setAccepted(null);
  const s = { ...state!.settings, ...accepted?.values };
  // What was edited here. Untouched fields stay null, so they follow changes made by others and are never sent.
  const [editedName, setName] = useState<string | null>(null);
  const [editedCurrency, setCurrency] = useState<string | null>(null);
  const name = editedName ?? s.group_name;
  const hasRates = state!.expenses.some((e) => e.original);
  // It may have been chosen here before the first of those was added.
  const currency = (hasRates ? null : editedCurrency) ?? s.currency;
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const dirty = name.trim() !== s.group_name || currency !== s.currency;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const patch: Partial<Settings> = {};
      if (name.trim() !== s.group_name) patch.group_name = name.trim();
      if (currency !== s.currency) patch.currency = currency;
      await api("PATCH", "/settings", patch);
      setAccepted((a) => ({ values: { ...a?.values, ...patch } }));
      setName(null);
      setCurrency(null);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-xl space-y-5">
      <Card className="p-5">
        <form onSubmit={save} className="space-y-4">
          <Field label="Group name">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={busy} />
          </Field>
          <Field
            label="Currency"
            hint={
              hasRates
                ? `It can't be changed, because expenses were paid in other currencies, with exchange rates into ${s.currency}.`
                : "Changing the currency only changes how amounts are shown — it doesn't convert them."
            }
          >
            <Select value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={busy || hasRates}>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
          <ErrorText>{error}</ErrorText>
          <div className="flex items-center justify-end gap-3">
            {saved && !dirty && <span className="text-sm text-owed">Saved</span>}
            <Button type="submit" variant="primary" disabled={!dirty || busy || !name.trim()}>
              Save changes
            </Button>
          </div>
        </form>
      </Card>

      <InviteCard />

      <UpiCard />

      <NotificationsCard />

      <Card className="flex items-center gap-4 p-5">
        <div className="flex-1">
          <p className="text-sm font-medium">Simplify debts</p>
          <p className="text-xs text-muted">Minimise the number of payments needed to settle the group.</p>
        </div>
        <Toggle checked={s.simplify_debts} label="Simplify debts" onChange={(v) => tryApi("PATCH", "/settings", { simplify_debts: v })} />
      </Card>

      <DefaultSplitCard />

      <CategoriesCard />

      <Card className="flex items-center gap-4 p-5">
        <div className="flex-1">
          <p className="text-sm font-medium">Export</p>
          <p className="text-xs text-muted">All expenses and payments as a CSV file, for Excel, Google Sheets or Numbers.</p>
        </div>
        {asOf?.why === "offline" ? (
          <p className="text-sm text-muted">Needs a connection</p>
        ) : (
          <a href={`/api/groups/${groupId}/export`} download className={buttonClass()}>
            <Download size={15} /> Download
          </a>
        )}
      </Card>

      <ImportCard />

      <Card className="flex items-center gap-4 p-5">
        {state!.viewer.avatar_url ? (
          // biome-ignore lint/performance/noImgElement: a tiny Google profile picture, already sized and served by Google
          <img src={state!.viewer.avatar_url} alt="" className="h-10 w-10 rounded-full" referrerPolicy="no-referrer" />
        ) : (
          <Avatar member={me} size={40} />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{state!.viewer.email}</p>
          <p className="text-xs text-muted">
            You are <b className="font-medium text-fg">{me?.name}</b> in this group.
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-2">
          <Button onClick={signOut}>
            <LogOut size={15} /> Sign out
          </Button>
          <Button size="sm" variant="ghost" onClick={signOutEverywhere} title="For a lost phone, for example. It also turns off the notifications on all of them.">
            Sign out on all devices
          </Button>
        </div>
        {signOutError}
      </Card>
    </div>
  );
}

function InviteCard() {
  const { api } = useGroup();
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const link = code ? `${window.location.origin}/join/${code}` : "";

  const start = useLatest();

  const load = useCallback(async () => {
    const isLatest = start();
    try {
      const { invite_code } = await api<{ invite_code: string }>("GET", "/invite");
      if (!isLatest()) return;
      setCode(invite_code);
      setError(null);
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Could not load the invite link.");
    }
  }, [api, start]);

  useEffect(() => {
    // load() only sets state after the fetch resolves, so this doesn't cascade renders.
    load();
    // Someone else may have replaced the link in the meantime.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(code);
    } catch {
      // No clipboard access (e.g. plain http): leave the link selected so it can be copied by hand.
      input.current?.select();
    }
  }

  async function regenerate() {
    setBusy(true);
    setError(null);
    try {
      const { invite_code } = await api<{ invite_code: string }>("POST", "/invite");
      // Drop any load still under way: it may have read the old code.
      start();
      setCode(invite_code);
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not replace the link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-5">
      <div>
        <p className="text-sm font-medium">Invite link</p>
        <p className="text-xs text-muted">Anyone with this link can join the group and see everything in it.</p>
      </div>
      <div className="flex gap-2">
        <Input ref={input} readOnly value={link} placeholder="Loading…" onFocus={(e) => e.target.select()} aria-label="Invite link" className="text-muted" />
        <Button variant="primary" className="shrink-0" onClick={copy} disabled={!code}>
          <Copy size={15} /> {code && copied === code ? "Copied" : "Copy"}
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {confirming ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-sm text-muted">The current link will stop working.</span>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button size="sm" variant="danger" onClick={regenerate} disabled={busy}>
            Replace
          </Button>
        </div>
      ) : (
        <Button size="sm" onClick={() => setConfirming(true)} disabled={!code}>
          <RefreshCw size={14} /> New link
        </Button>
      )}
    </Card>
  );
}
