"use client";

import { Check, CircleCheck, Unlink } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { splitBill } from "@/lib/bill";
import { formatOriginal } from "@/lib/currency";
import { formatMoney } from "@/lib/money";
import { joinNames } from "@/lib/names";
import { ApiError, request, useLatest } from "@/lib/request";
import type { PickView } from "@/lib/types";
import { Avatar, Button, Card, CardRule, cx, ErrorText, formatDate, isoDate, Money, Notice, Skeleton } from "./ui";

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
  return token === null ? <Opening /> : <Picker key={token} token={token} />;
}

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const pickedBy = (view: PickView, person: string | null) => new Set(person ? view.picks[person] : []);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** A bill the way it's printed, which can be in another currency than the group's, and how to show its amounts. */
function printed({ original, ...bill }: PickView["bill"]) {
  if (!original) return { ...bill, fmt: (cents: number) => formatMoney(cents, bill.currency) };
  const { currency, tax_cents, tip_cents, discount_cents } = original;
  const items = bill.items.map((i) => ({ ...i, amount_cents: original.items[i.id] }));
  return { ...bill, items, tax_cents, tip_cents, discount_cents, fmt: (amount: number) => formatOriginal({ amount, currency }) };
}

/** Everything that's on the page and can change. */
interface Shown {
  /** What the link showed last. */
  view: PickView | null;
  problem: { ended: boolean; message: string } | null;
  me: string | null;
  ticked: ReadonlySet<string>;
  /** Whether someone ticked or unticked anything that isn't saved yet. */
  touched: boolean;
  /** Who was saved from this page. For anyone else who has picks, it asks before replacing them. */
  mine: string | null;
  /** Items to point out. */
  changed: ReadonlySet<string>;
  notice: string | null;
  asking: boolean;
  saved: boolean;
  error: string | null;
}

const START: Shown = {
  view: null,
  problem: null,
  me: null,
  ticked: new Set(),
  touched: false,
  mine: null,
  changed: new Set(),
  notice: null,
  asking: false,
  saved: false,
  error: null,
};

/** What's on the screen once the link shows this. What someone did on the page stays, as far as it's still about the same things. */
function withView(s: Shown, next: PickView, reason?: string): Shown {
  const { view, me, ticked, touched } = s;
  if (!view) return { ...s, view: next, problem: null };
  const old = new Map(printed(view.bill).items.map((i) => [i.id, i]));
  const there = new Set<string>();
  const changed = new Set<string>();
  for (const { id, name, amount_cents } of printed(next.bill).items) {
    const was = old.get(id);
    const changes = [was?.name !== name, was?.amount_cents !== amount_cents];
    if (changes.includes(true)) changed.add(id);
    // With another name and another amount it's another item, as for the picks that are saved.
    if (was && changes.includes(false)) there.add(id);
  }
  const kept = (ids: ReadonlySet<string>) => new Set([...ids].filter((id) => there.has(id)));
  const isOtherBill = view.version !== next.version;
  const theirs = pickedBy(next, me);
  const now: Shown = { ...s, view: next, problem: null, ticked: touched ? kept(ticked) : theirs };

  if (isOtherBill) Object.assign(now, { changed, asking: false, saved: false, notice: "The bill was changed in the meantime. This is how it is now." });
  const name = view.people.find((p) => p.id === me)?.name;
  if (me && !next.people.some((p) => p.id === me)) {
    return { ...now, me: null, asking: false, saved: false, notice: `${name} is no longer in the group. Choose who you are again.` };
  }
  // Whether someone else picked for them since. What went with an item doesn't count.
  const differs = (id: string | null) => !same(pickedBy(next, id), kept(pickedBy(view, id)));
  if (differs(s.mine)) now.mine = null;
  if (differs(me)) {
    Object.assign(now, { mine: null, asking: false, saved: false });
    // It's what this page wanted to save, so that worked and only the answer got lost.
    if (touched && same(now.ticked, theirs)) Object.assign(now, { touched: false, error: null });
    else now.notice = `What was picked for ${name} was changed in the meantime.`;
  }
  return reason ? { ...now, notice: reason } : now;
}

function Picker({ token }: { token: string }) {
  // All in one, so that whatever happens is worked out from how things are by then, and not from how they were when a request was sent.
  const [screen, setScreen] = useState(START);
  const { view, problem, me, ticked, mine, changed, notice, asking, saved, error } = screen;
  const update = (changes: Partial<Shown>) => setScreen((s) => ({ ...s, ...changes }));
  const [saving, setSaving] = useState(false);
  const question = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);

  const start = useLatest();
  const load = useCallback(async () => {
    const isLatest = start();
    try {
      const next = await request<PickView>("POST", "/api/picks/open", { token });
      if (isLatest()) setScreen((s) => withView(s, next));
    } catch (err) {
      if (!isLatest()) return;
      const ended = err instanceof ApiError && err.status === 404;
      // What's there already is better than nothing. Saving says if it's out of date.
      setScreen((s) => (ended || !s.view ? { ...s, problem: { ended, message: messageOf(err) } } : s));
    }
  }, [token, start]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    // Others may have picked in the meantime. The answer to saving says so as well.
    const onFocus = () => !saving && load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load, saving]);
  // The question takes the place of the button that was just used.
  useEffect(() => {
    if (asking) question.current?.focus();
  }, [asking]);

  if (problem?.ended) {
    return (
      <Screen>
        <Card className="px-6 py-8 text-center">
          <Unlink size={24} className="mx-auto mb-3 text-muted" aria-hidden />
          <h1 className="text-title">This link doesn&apos;t work any more</h1>
          <p className="mt-2">Ask whoever sent it to you for a new one.</p>
          <p className="mt-2 text-sm text-muted">A link stops working after a while, when it&apos;s turned off or replaced, or once the picks were used.</p>
          <Link href="/" className="mt-3 inline-flex min-h-11 items-center font-semibold text-link underline underline-offset-2">
            Go to Splitwisely
          </Link>
        </Card>
      </Screen>
    );
  }
  if (problem) {
    return (
      <Screen>
        <Card className="px-6 py-8 text-center">
          <h1 className="text-title">Couldn&apos;t open the bill</h1>
          <p className="mt-2 text-muted">{problem.message}</p>
          <Button variant="primary" className="mt-4" onClick={load}>
            Try again
          </Button>
        </Card>
      </Screen>
    );
  }
  if (!view) return <Opening />;

  const { people, picks } = view;
  const { fmt, ...bill } = printed(view.bill);
  const own = (cents: number) => formatMoney(cents, bill.currency);
  const person = people.find((p) => p.id === me);
  const before = pickedBy(view, me);
  const isEdited = !same(ticked, before);
  const others = (item: string) => people.filter((p) => p.id !== me && picks[p.id]?.includes(item));

  function choose(id: string) {
    setScreen((s) => {
      const theirs = pickedBy(s.view!, id);
      // Someone who only tapped the wrong name first doesn't have to start over.
      const isKept = theirs.size === 0 && s.touched && !same(s.ticked, pickedBy(s.view!, s.me));
      return { ...s, me: id, ticked: isKept ? s.ticked : theirs, touched: isKept, notice: null, asking: false, saved: false, error: null };
    });
  }

  function toggle(item: string) {
    setScreen((s) => {
      const next = new Set(s.ticked);
      if (!next.delete(item)) next.add(item);
      return { ...s, ticked: next, touched: true, asking: false, saved: false, error: null };
    });
  }

  function stopAsking() {
    // The buttons go, so the focus needs somewhere to be.
    flushSync(() => update({ asking: false }));
    status.current?.focus();
  }

  async function save() {
    if (!me) return;
    if (before.size > 0 && me !== mine && !asking) return update({ asking: true });
    // Drop any load still under way: it may have read the old picks.
    start();
    if (asking) stopAsking();
    update({ error: null });
    setSaving(true);
    try {
      const next = await request<PickView>("PUT", "/api/picks", { token, member_id: me, item_ids: [...ticked], version: view!.version, seen: [...before] });
      update({ view: next, ticked: pickedBy(next, me), touched: false, mine: me, changed: new Set(), notice: null, saved: true });
    } catch (err) {
      const now = err instanceof ApiError && err.status === 409 ? (err.details as { view: PickView }) : null;
      if (now) setScreen((s) => withView(s, now.view, `${messageOf(err)} Nothing was saved. Look at it again, then save.`));
      else if (err instanceof ApiError && err.status === 404) update({ problem: { ended: true, message: err.message } });
      else update({ error: messageOf(err) });
    } finally {
      setSaving(false);
    }
  }

  const owes = person ? shareOf(view, person.id, ticked) : 0;
  return (
    <Screen
      bar={
        <>
          <ErrorText>{error}</ErrorText>
          {asking ? (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset can't get the focus
            <div ref={question} role="group" aria-labelledby="replace-question" tabIndex={-1} className="space-y-3 outline-none">
              <p id="replace-question" className="font-semibold">
                Replace what was picked for {person?.name}?
              </p>
              <div className="flex gap-3">
                <Button className="flex-1" onClick={stopAsking}>
                  Go back
                </Button>
                <Button variant="primary" className="flex-1" onClick={save}>
                  Replace
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-4">
              <div ref={status} tabIndex={-1} className="min-w-0 flex-1 outline-none" role="status">
                {person ? (
                  <p>
                    <span className="block text-sm font-semibold">You&apos;d owe </span>
                    <Money cents={owes} currency={bill.currency} className={cx("text-[1.75rem] leading-9 font-semibold tracking-[-0.03em]", owes > 0 && "text-owe")} />
                  </p>
                ) : (
                  <p className="font-semibold">Choose who you are</p>
                )}
                {saved ? (
                  <p className="flex items-start gap-1.5 text-small">
                    <CircleCheck size={16} className="mt-px shrink-0" aria-hidden />
                    <span>
                      <b className="font-semibold">Saved.</b> You can close this page.
                    </span>
                  </p>
                ) : (
                  <p className="text-small text-muted">{person ? "Going by what's picked so far" : "Then tick what you had."}</p>
                )}
              </div>
              <Button variant="primary" size="lg" className="shrink-0" onClick={save} disabled={!person || !isEdited || saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          )}
        </>
      }
    >
      <div className="px-1">
        <h1 className="text-title break-words">{bill.description}</h1>
        <p className="mt-1 text-muted">
          A bill in <span className="font-semibold break-words text-fg">{view.group_name}</span> from {formatDate(bill.expense_date)}
        </p>
        <p className="text-muted">
          <span className="tabular">{fmt(totalOf(bill))}</span> in total
          {view.bill.original && <span className="tabular">, {own(totalOf(view.bill))} in the group</span>}
        </p>
      </div>

      {notice && (
        <Notice tone="alert" role="alert">
          {notice}
        </Notice>
      )}

      <Card className="p-4">
        <fieldset>
          <legend className="text-section">Who are you?</legend>
          <div className="mt-3 flex flex-wrap gap-2">
            {people.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => choose(p.id)}
                disabled={saving}
                aria-pressed={p.id === me}
                className={cx(
                  "flex min-h-12 max-w-full touch-manipulation items-center gap-2.5 rounded-control border py-1.5 pr-4 pl-2.5 text-left font-semibold transition-colors",
                  p.id === me ? "border-accent bg-subtle ring-1 ring-accent" : "border-field hover:bg-subtle/60",
                )}
              >
                <Avatar member={p} size={32} />
                <span className="min-w-0 break-words">{p.name}</span>
                {picks[p.id] && (
                  <span className="flex shrink-0 items-center gap-1 text-small font-medium text-muted">
                    <Check size={16} aria-label="has picked" />
                    <span aria-hidden>picked</span>
                  </span>
                )}
              </button>
            ))}
          </div>
        </fieldset>
        <p className="mt-3 text-small text-muted">Not in the list? Ask whoever sent you the link to add you to the group first.</p>
      </Card>

      <Card className="overflow-hidden">
        <fieldset disabled={!person || saving}>
          <legend className="px-4 pt-4 text-section">What did you have?</legend>
          <p className="px-4 pt-0.5 pb-2 text-sm text-muted">
            {!person
              ? "Choose who you are first."
              : before.size > 0 && me !== mine
                ? `Something was picked for ${person.name} already. It's ticked here.`
                : "What several people tick is shared equally between them."}
          </p>
          <ul aria-label="Items" className="divide-y-2 divide-rule border-t-2 border-rule">
            {bill.items.map((i) => {
              const also = others(i.id);
              const on = ticked.has(i.id);
              return (
                <li key={i.id}>
                  <label className={cx("flex min-h-14 touch-manipulation items-center gap-3 px-4 py-2.5", person && "cursor-pointer hover:bg-subtle/60")}>
                    <input type="checkbox" checked={on} onChange={() => toggle(i.id)} className="peer sr-only" />
                    <span
                      aria-hidden
                      className={cx(
                        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent",
                        on ? "border-accent bg-accent text-accent-fg" : person ? "border-field" : "border-border bg-subtle",
                      )}
                    >
                      {on && <Check size={16} strokeWidth={2.25} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold break-words">
                        {i.name}
                        {changed.has(i.id) && <span className="ml-2 rounded bg-alert-soft px-1.5 py-0.5 text-small text-alert">Changed</span>}
                      </span>
                      <span className="block text-small break-words text-muted">
                        {also.length ? `${joinNames(also.map((p) => p.name))}${on ? " too" : ""}` : on ? "Only you" : "Nobody yet"}
                      </span>
                    </span>
                    <span className="shrink-0 tabular">{fmt(i.amount_cents)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <Extras bill={bill} fmt={fmt} />
      </Card>

      <p className="px-1 text-small text-muted">
        This only says what you had. Someone in the group looks it over before it counts. You can change it here until {formatDate(isoDate(new Date(view.expires_at)))}, or until
        it&apos;s used.
      </p>
    </Screen>
  );
}

const totalOf = ({ items, tax_cents, tip_cents, discount_cents }: Pick<PickView["bill"], "items" | "tax_cents" | "tip_cents" | "discount_cents">) =>
  items.reduce((sum, i) => sum + i.amount_cents, 0) + tax_cents + tip_cents - discount_cents;

/** What someone would owe if this was everything they had, with their part of the tax, tip and discount. In the group's currency. */
function shareOf({ bill: shared, picks }: PickView, me: string, ticked: ReadonlySet<string>) {
  const bill = printed(shared);
  const items = bill.items.map((i) => {
    const on = Object.keys(picks).filter((id) => id !== me && picks[id].includes(i.id));
    if (ticked.has(i.id)) on.push(me);
    // What nobody has yet still counts, because tax and tip are shared by what everything comes to.
    return { ...i, member_ids: on.length ? on : ["nobody"] };
  });
  const split = splitBill({ ...bill, items }, totalOf(shared));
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
    <>
      <CardRule />
      <div className="space-y-1 p-4">
        {extras.map(
          ([label, cents]) =>
            cents !== 0 && (
              <p key={label} className="flex justify-between gap-3">
                {label} <span className="tabular">{fmt(cents)}</span>
              </p>
            ),
        )}
        <p className="text-small text-muted">Shared in proportion to what everyone had.</p>
      </div>
    </>
  );
}

function Opening() {
  return (
    <Screen>
      <div role="status" aria-label="Loading" className="space-y-4">
        <Skeleton className="h-7 w-1/2" />
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-40 rounded-card" />
        <Skeleton className="h-64 rounded-card" />
      </div>
    </Screen>
  );
}

/** `bar` stays at the bottom of the screen. */
function Screen({ children, bar }: { children: ReactNode; bar?: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col">
      <div className="mx-auto w-full max-w-lg flex-1 space-y-4 px-4 pt-[max(1.25rem,env(safe-area-inset-top))] pb-6">
        <p className="mb-6 flex items-center gap-2.5 text-section">
          <span className="flex h-8 w-8 items-center justify-center rounded-[0.5rem] bg-accent text-base text-accent-fg" aria-hidden>
            S
          </span>
          Splitwisely
        </p>
        {children}
      </div>
      {bar && (
        <div className="sticky bottom-0 border-t border-border bg-bar">
          <div className="mx-auto w-full max-w-lg space-y-3 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{bar}</div>
        </div>
      )}
    </main>
  );
}
