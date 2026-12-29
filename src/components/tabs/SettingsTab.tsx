"use client";

import { Check, Download, LogOut, Tag } from "lucide-react";
import { useState } from "react";
import { CURRENCIES, formatMoney } from "@/lib/money";
import type { GroupState, Settings } from "@/lib/types";
import { DefaultSplitCard } from "../DefaultSplit";
import { ImportRow } from "../Import";
import { NotificationsCard } from "../Notifications";
import { usePlaces } from "../places";
import { useSignOut } from "../SignOut";
import { useGroup } from "../store";
import { UpiCard } from "../Upi";
import { Avatar, Button, buttonClass, Card, CardRule, cx, ErrorText, Field, Input, Notice, Row, SectionTitle, Select, Toggle } from "../ui";

export function SettingsTab() {
  const { groupId, state, asOf, api, tryApi, me, mayLeave } = useGroup();
  const { go } = usePlaces();
  const { viewer } = state!;
  const { signOut, signOutEverywhere, signOutError } = useSignOut(viewer.account, { mayLeave });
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
    <div className="max-w-2xl space-y-8">
      <section className="space-y-3">
        <SectionTitle as="h3">This group</SectionTitle>
        <Card>
          <form onSubmit={save} className="space-y-4 p-4">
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
            {/* Always there, because screen readers only notice what changes in it. */}
            <div role="status" className={cx(currency === s.currency && "hidden")}>
              {currency !== s.currency && (
                <Notice tone="alert">
                  <p>
                    Every amount in this group keeps its number, and only the currency changes: {formatMoney(1000, s.currency)} becomes {formatMoney(1000, currency)}, for everyone.
                  </p>
                  <Button size="sm" className="mt-2.5" onClick={() => setCurrency(null)} disabled={busy} type="button">
                    Keep {s.currency}
                  </Button>
                </Notice>
              )}
            </div>
            <ErrorText>{error}</ErrorText>
            <div className="flex items-center justify-end gap-3">
              {saved && !dirty && (
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <Check size={18} aria-hidden /> Saved
                </span>
              )}
              <Button type="submit" variant="primary" disabled={!dirty || busy || !name.trim()}>
                Save changes
              </Button>
            </div>
          </form>
          <CardRule />
          <Row
            className="py-4"
            title="Simplify debts"
            detail="Minimise the number of payments needed to settle the group."
            end={<Toggle checked={s.simplify_debts} label="Simplify debts" onChange={(v) => tryApi("PATCH", "/settings", { simplify_debts: v })} />}
          />
        </Card>

        <DefaultSplitCard />

        <Card className="overflow-hidden">
          <Row className="py-4" icon={<Tag size={20} aria-hidden />} title="Categories" detail="What expenses can be filed under" chevron onClick={() => go("categories")} />
          <CardRule />
          <div className={action}>
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Export</p>
              <p className="text-small text-muted">All expenses and payments as a CSV file, for Excel, Google Sheets or Numbers.</p>
            </div>
            {asOf?.why === "offline" ? (
              <p className="text-sm text-muted">Needs a connection</p>
            ) : (
              <a href={`/api/groups/${groupId}/export`} download className={buttonClass()}>
                <Download size={18} aria-hidden /> Download
              </a>
            )}
          </div>
          <CardRule />
          <ImportRow className={action} />
        </Card>
      </section>

      <section className="space-y-3">
        <SectionTitle as="h3">You</SectionTitle>
        <Card className="overflow-hidden">
          <Row
            className="py-4"
            icon={<Avatar member={me} size={40} />}
            title={`You are ${me?.name}`}
            detail="In this group. You can change your name under Balances."
            chevron
            onClick={() => go("people")}
          />
        </Card>
        <UpiCard />
        <NotificationsCard />
      </section>

      <section className="space-y-3">
        <SectionTitle as="h3">Your account</SectionTitle>
        <Card>
          <div className={action}>
            <div className="min-w-0 max-w-full flex-1">
              <p className="font-semibold wrap-anywhere">{viewer.email}</p>
              <p className="text-small text-muted">You&apos;re signed in on this device, for all of your groups.</p>
            </div>
            <Button onClick={signOut}>
              <LogOut size={18} aria-hidden /> Sign out
            </Button>
          </div>
          <CardRule />
          <div className={action}>
            <div className="min-w-0 flex-1">
              <p className="font-semibold">All your devices</p>
              <p className="text-small text-muted">For a lost phone, for example. It also turns off the notifications on all of them.</p>
            </div>
            <Button onClick={signOutEverywhere}>Sign out on all devices</Button>
          </div>
        </Card>
        {signOutError}
      </section>
    </div>
  );
}

/** A part of a card with a button, which goes below the text where there's little room. */
const action = "flex flex-col items-start gap-3 p-4 @md:flex-row @md:items-center @md:gap-4";
