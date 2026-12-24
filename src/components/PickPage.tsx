"use client";

import { Check } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { splitBill } from "@/lib/bill";
import { formatMoney } from "@/lib/money";
import { joinNames } from "@/lib/names";
import { ApiError, request, useLatest } from "@/lib/request";
import type { PickView } from "@/lib/types";
import { Avatar, Button, Card, cx, ErrorText, formatDate, isoDate, LoadFailed, Loading } from "./ui";

const onHash = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};

/** The page behind a link for picking. It works without an account, so it can't use anything of the group's own screens. */
export function PickPage() {
  // Behind the #, the token never leaves the browser with a request for a page. So it isn't in logs, nor in what chat apps look up for a preview.
  const token = useSyncExternalStore(
    onHash,
    () => window.location.hash.slice(1),
    () => null,
  );
  return token === null ? <Loading /> : <Picker key={token} token={token} />;
}

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const pickedBy = (view: PickView, person: string | null) => new Set(person ? view.picks[person] : []);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** Items that are new, or have another name or amount than before. */
function changedItems(before: PickView, now: PickView) {
  const old = new Map(before.bill.items.map((i) => [i.id, i]));
  return now.bill.items.filter((i) => old.get(i.id)?.name !== i.name || old.get(i.id)?.amount_cents !== i.amount_cents).map((i) => i.id);
}

function Picker({ token }: { token: string }) {
  const [view, setView] = useState<PickView | null>(null);
  const [problem, setProblem] = useState<{ ended: boolean; message: string } | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  /** Who was saved from this page. For anyone else who has picks, it asks before replacing them. */
  const [mine, setMine] = useState<string | null>(null);
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Show what the link has now. What was ticked and not saved stays, as far as it's still on the bill. */
  const show = useCallback(
    (next: PickView, reason?: string) => {
      setProblem(null);
      setView(next);
      if (!view) return;
      if (view.version !== next.version) {
        setNotice(reason ?? "The bill was changed in the meantime. This is how it is now.");
        setChanged(new Set(changedItems(view, next)));
        setSaved(false);
      } else if (reason) setNotice(reason);
      if (me && !next.people.some((p) => p.id === me)) {
        setNotice(`${view.people.find((p) => p.id === me)?.name} is no longer in the group. Choose who you are again.`);
        setMe(null);
        setTicked(new Set());
        return;
      }
      const isEdited = !same(ticked, pickedBy(view, me));
      const there = new Set(next.bill.items.map((i) => i.id));
      setTicked(isEdited ? new Set([...ticked].filter((id) => there.has(id))) : pickedBy(next, me));
    },
    [view, me, ticked],
  );

  const start = useLatest();
  const load = useCallback(async () => {
    const isLatest = start();
    try {
      const next = await request<PickView>("POST", "/api/picks/open", { token });
      if (isLatest()) show(next);
    } catch (err) {
      if (!isLatest()) return;
      if (err instanceof ApiError && err.status === 404) setProblem({ ended: true, message: err.message });
      // What's there already is better than nothing. Saving says if it's out of date.
      else if (!view) setProblem({ ended: false, message: messageOf(err) });
    }
  }, [token, start, show, view]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only once, `load` changes with what's shown
  useEffect(() => {
    load();
  }, [token]);
  useEffect(() => {
    // Others may have picked in the meantime.
    const onFocus = () => !saving && load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load, saving]);

  if (problem?.ended) {
    return (
      <Screen>
        <Card className="p-6 text-center">
          <p className="font-medium">This link doesn&apos;t work any more</p>
          <p className="mt-1 text-sm text-muted">Ask whoever sent it to you for a new one.</p>
        </Card>
      </Screen>
    );
  }
  if (problem) return <LoadFailed title="Couldn't open the bill" message={problem.message} onRetry={load} />;
  if (!view) return <Loading />;

  const { bill, people, picks } = view;
  const fmt = (cents: number) => formatMoney(cents, bill.currency);
  const person = people.find((p) => p.id === me);
  const before = pickedBy(view, me);
  const isEdited = !same(ticked, before);
  const total = bill.items.reduce((sum, i) => sum + i.amount_cents, 0) + bill.tax_cents + bill.tip_cents - bill.discount_cents;
  const others = (item: string) => people.filter((p) => p.id !== me && picks[p.id]?.includes(item));

  function choose(id: string) {
    const theirs = pickedBy(view!, id);
    // Someone who only tapped the wrong name first doesn't have to start over.
    if (!(isEdited && theirs.size === 0)) setTicked(theirs);
    setMe(id);
    setNotice(null);
    setAsking(false);
    setSaved(false);
    setError(null);
  }

  function toggle(item: string) {
    const next = new Set(ticked);
    if (!next.delete(item)) next.add(item);
    setTicked(next);
    setAsking(false);
    setSaved(false);
    setError(null);
  }

  async function save() {
    if (!me) return;
    if (before.size > 0 && me !== mine && !asking) return setAsking(true);
    // Drop any load still under way: it may have read the old picks.
    start();
    setAsking(false);
    setSaving(true);
    setError(null);
    try {
      const next = await request<PickView>("PUT", "/api/picks", { token, member_id: me, item_ids: [...ticked], version: view!.version, seen: [...before] });
      setView(next);
      setTicked(pickedBy(next, me));
      setMine(me);
      setChanged(new Set());
      setNotice(null);
      setSaved(true);
    } catch (err) {
      const now = err instanceof ApiError && err.status === 409 ? (err.details as { code: string; view: PickView }) : null;
      if (now) {
        if (now.code === "taken") setMine(null);
        show(now.view, `${messageOf(err)} Nothing was saved. Look at it again, then save.`);
      } else if (err instanceof ApiError && err.status === 404) setProblem({ ended: true, message: err.message });
      else setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Screen>
      <Card className="p-5">
        <p className="text-xs text-muted">{view.group_name}</p>
        <h1 className="mt-0.5 text-lg leading-tight font-semibold break-words">{bill.description}</h1>
        <p className="mt-1 text-sm text-muted">
          {formatDate(bill.expense_date)} · <span className="tabular">{fmt(total)}</span>
        </p>
      </Card>

      {notice && (
        <p role="alert" className="rounded-xl border border-border bg-owe-soft px-4 py-3 text-sm text-owe">
          {notice}
        </p>
      )}

      <Card className="p-5">
        <fieldset>
          <legend className="text-sm font-medium">Who are you?</legend>
          <div className="mt-3 flex flex-wrap gap-2">
            {people.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => choose(p.id)}
                disabled={saving}
                aria-pressed={p.id === me}
                className={cx(
                  "flex min-h-11 max-w-full touch-manipulation items-center gap-2 rounded-full border py-1.5 pr-3.5 pl-1.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg",
                  p.id === me ? "border-fg bg-subtle font-medium" : "border-border hover:bg-subtle",
                )}
              >
                <Avatar member={p} size={28} />
                <span className="min-w-0 truncate">{p.name}</span>
                {picks[p.id] && <Check size={14} className="shrink-0 text-owed" aria-label="has picked" />}
              </button>
            ))}
          </div>
        </fieldset>
        <p className="mt-3 text-xs text-muted">Not in the list? Ask whoever sent you the link to add you to the group first.</p>
      </Card>

      <Card className="py-2">
        <fieldset disabled={!person || saving}>
          <legend className="sr-only">What did you have?</legend>
          <p className="px-5 pt-3 pb-1 text-sm font-medium" aria-hidden>
            What did you have?
          </p>
          <p className="px-5 pb-2 text-xs text-muted">
            {!person
              ? "Choose who you are first."
              : before.size > 0 && me !== mine
                ? `Something was picked for ${person.name} already. It's ticked here.`
                : "What several people tick is shared equally between them."}
          </p>
          <ul aria-label="Items" className="divide-y divide-border">
            {bill.items.map((i) => {
              const also = others(i.id);
              const on = ticked.has(i.id);
              return (
                <li key={i.id}>
                  <label className={cx("flex min-h-14 touch-manipulation items-center gap-3 px-5 py-2.5", person ? "cursor-pointer hover:bg-subtle" : "opacity-60")}>
                    <input type="checkbox" checked={on} onChange={() => toggle(i.id)} className="peer sr-only" />
                    <span
                      aria-hidden
                      className={cx(
                        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-fg",
                        on ? "border-fg bg-fg text-bg" : "border-border",
                      )}
                    >
                      {on && <Check size={15} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block break-words">
                        {i.name}
                        {changed.has(i.id) && <span className="ml-2 rounded bg-owe-soft px-1.5 py-0.5 text-xs font-medium text-owe">Changed</span>}
                      </span>
                      <span className="block text-xs break-words text-muted">
                        {also.length ? `${joinNames(also.map((p) => p.name))}${on ? " too" : ""}` : on ? "Only you" : "Nobody yet"}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm tabular">{fmt(i.amount_cents)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <Extras bill={bill} fmt={fmt} />
      </Card>

      <p className="px-1 text-xs text-muted">
        This only says what you had. Someone in the group looks it over before it counts. You can change it here until {formatDate(isoDate(new Date(view.expires_at)))}, or until
        it&apos;s used.
      </p>

      <div className="sticky bottom-0 -mx-4 space-y-2 border-t border-border bg-surface px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:mx-0 sm:rounded-t-xl sm:border-x">
        <ErrorText>{error}</ErrorText>
        {asking ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="w-full text-sm sm:mr-auto sm:w-auto">Replace what was picked for {person?.name}?</span>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Go back
            </Button>
            <Button variant="danger" onClick={save}>
              Replace
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1" role="status">
              <p className="font-semibold tabular">{person ? `You'd owe ${fmt(shareOf(view, person.id, ticked))}` : "Who are you?"}</p>
              <p className="text-xs text-muted">{saved ? "Saved." : person ? "Going by what's picked so far" : "Then tick what you had."}</p>
            </div>
            <Button variant="primary" className="shrink-0" onClick={save} disabled={!person || !isEdited || saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </div>
    </Screen>
  );
}

/** What someone would owe if this was everything they had, with their part of the tax, tip and discount. */
function shareOf({ bill, picks }: PickView, me: string, ticked: ReadonlySet<string>) {
  const items = bill.items.map((i) => {
    const on = Object.keys(picks).filter((id) => id !== me && picks[id].includes(i.id));
    if (ticked.has(i.id)) on.push(me);
    // What nobody has yet still counts, because tax and tip are shared by what everything comes to.
    return { ...i, member_ids: on.length ? on : ["nobody"] };
  });
  const split = splitBill({ ...bill, items });
  return split.ok ? (split.shares.find((s) => s.member_id === me)?.share_cents ?? 0) : 0;
}

function Extras({ bill, fmt }: { bill: PickView["bill"]; fmt: (cents: number) => string }) {
  const extras = [
    ["Tax", bill.tax_cents],
    ["Tip", bill.tip_cents],
    ["Discount", -bill.discount_cents],
  ] as const;
  if (extras.every(([, cents]) => cents === 0)) return null;
  return (
    <div className="space-y-1.5 border-t border-border px-5 py-3 text-sm text-muted">
      {extras.map(
        ([label, cents]) =>
          cents !== 0 && (
            <p key={label} className="flex justify-between gap-3">
              {label} <span className="tabular">{fmt(cents)}</span>
            </p>
          ),
      )}
      <p className="text-xs">Shared in proportion to what everyone had.</p>
    </div>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto min-h-dvh max-w-lg space-y-4 px-4 pt-[max(1.5rem,env(safe-area-inset-top))]">
      <p className="flex items-center justify-center gap-2 text-sm font-semibold tracking-tight">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-accent-fg" aria-hidden>
          S
        </span>
        Splitwisely
      </p>
      {children}
    </main>
  );
}
