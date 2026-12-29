"use client";

import { Archive, ChevronDown, Link2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import type { MemberStats } from "@/lib/balances";
import type { Member } from "@/lib/types";
import { usePlaces } from "../places";
import { useGroup } from "../store";
import { Avatar, Button, Card, CardRule, closeEditor, cx, Disclosure, ErrorText, Field, Input, Row, SectionTitle } from "../ui";

/** With more former members than this they're folded up. */
const FORMER_SHOWN = 3;

const NOTHING: MemberStats = { net: 0, paid: 0, share: 0, sent: 0, received: 0 };

/** Everyone in the group, what each one's balance comes from, and adding, renaming and removing them. */
export function PeopleTab() {
  const { view } = usePlaces();
  const { state, stats, meId } = useGroup();
  const heading = useRef<HTMLHeadingElement>(null);
  const active = state!.members.filter((m) => !m.archived);
  const archived = state!.members.filter((m) => m.archived);

  // A link to the people leads here. The page itself scrolls to it.
  useEffect(() => {
    if (view === "people") heading.current?.focus({ preventScroll: true });
  }, [view]);

  const former = archived.map((m) => <FormerMember key={m.id} member={m} net={stats.get(m.id)?.net ?? 0} heading={heading} />);

  return (
    <section id="people" className="scroll-mt-20 space-y-3 lg:scroll-mt-6">
      <SectionTitle ref={heading} tabIndex={-1} className="mb-2.5 outline-none">
        People
      </SectionTitle>
      {active.length > 0 && (
        <Card className="overflow-hidden">
          <ul>
            {active.map((m, i) => (
              <li key={m.id}>
                {i > 0 && <CardRule />}
                <Person member={m} isMe={m.id === meId} stats={stats.get(m.id) ?? NOTHING} heading={heading} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <AddPerson />
      {former.length > FORMER_SHOWN ? (
        <Card className="px-4 py-1.5">
          <Disclosure label="Former members" summary={former.length}>
            <ul className="-mt-1 -mb-2">{former}</ul>
          </Disclosure>
        </Card>
      ) : (
        former.length > 0 && (
          <Card className="px-4 pt-3.5 pb-1.5">
            <h3 className="text-sm font-semibold">Former members</h3>
            <ul>{former}</ul>
          </Card>
        )
      )}
    </section>
  );
}

function AddPerson() {
  const { api, say } = useGroup();
  const { go } = usePlaces();
  const [name, setName] = useState("");
  const { error, busy, run } = useRun();

  function add(e: React.FormEvent) {
    e.preventDefault();
    const added = name.trim();
    if (!added) return;
    run(async () => {
      await api("POST", "/members", { name: added });
      setName("");
      say(`Added ${added}.`);
    });
  }

  return (
    <Card className="overflow-hidden">
      <form onSubmit={add} className="space-y-3 px-4 pt-3.5 pb-4">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label="Add a person">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" maxLength={60} autoComplete="off" readOnly={busy} />
            </Field>
          </div>
          {/* As high as the field. */}
          <Button type="submit" className="h-12 shrink-0 lg:h-11" disabled={busy || !name.trim()}>
            Add
          </Button>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>
      <CardRule />
      <Row icon={<Link2 size={20} aria-hidden />} title="Invite with a link" detail="So they can sign in and see the group" chevron onClick={() => go("group")} />
    </Card>
  );
}

/** What someone's balance is, in words. Only the one of the person looking has a colour. */
function Balance({ net, isMe }: { net: number; isMe: boolean }) {
  const { fmt } = useGroup();
  if (net === 0) return <span className="text-muted">Settled up</span>;
  return (
    <span className={cx("tabular", isMe ? cx("font-semibold", net > 0 ? "text-owed" : "text-owe") : "text-muted")}>
      {net > 0 ? "Gets back" : "Owes"} {fmt(Math.abs(net))}
    </span>
  );
}

function Person({ member: m, isMe, stats, heading }: { member: Member; isMe: boolean; stats: MemberStats; heading: RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={id} className="ui-row touch-manipulation outline-offset-[-2px]!">
        <Avatar member={m} size={36} />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold break-words">
            {m.name}
            {isMe && <span className="font-normal text-muted"> (you)</span>}
          </span>
          <span className="block">
            <Balance net={stats.net} isMe={isMe} />
          </span>
        </span>
        <ChevronDown size={18} className={cx("shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {/* It stays there when it's folded up, so that a name someone is typing isn't lost. */}
      <div id={id} hidden={!open} className="space-y-4 px-4 pt-1 pb-4">
        <Sum stats={stats} isMe={isMe} />
        <p className="text-small break-words text-muted">{m.linked ? m.email : "Hasn't signed in yet"}</p>
        <PersonActions member={m} isMe={isMe} net={stats.net} heading={heading} />
      </div>
    </>
  );
}

/** How the balance comes about. What's paid back is only there if there was any. */
function Sum({ stats: s, isMe }: { stats: MemberStats; isMe: boolean }) {
  const { fmt } = useGroup();
  const lines = [
    { label: "Paid for expenses", cents: s.paid, always: true },
    // Not -s.share, which would be "-0.00" for nothing.
    { label: "Share of expenses", cents: 0 - s.share, always: true },
    { label: "Paid back", cents: s.sent },
    { label: "Got back", cents: 0 - s.received },
  ].filter((l) => l.always || l.cents !== 0);
  return (
    <dl className="rounded-control bg-subtle px-3 py-2.5 text-sm">
      {lines.map((l) => (
        <div key={l.label} className="flex justify-between gap-3 py-0.5">
          <dt className="text-muted">{l.label}</dt>
          <dd className="tabular">{fmt(l.cents)}</dd>
        </div>
      ))}
      <div className="mt-1.5 flex justify-between gap-3 border-t border-field/50 pt-2 font-semibold">
        <dt>Balance</dt>
        <dd className={cx("tabular", isMe && (s.net > 0 ? "text-owed" : s.net < 0 && "text-owe"))}>{fmt(s.net)}</dd>
      </div>
    </dl>
  );
}

type Action = "rename" | "archive" | "delete";

function PersonActions({ member: m, isMe, net, heading }: { member: Member; isMe: boolean; net: number; heading: RefObject<HTMLElement | null> }) {
  const { state, api, say } = useGroup();
  const [action, setAction] = useState<Action | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const hasHistory = state!.with_history.includes(m.id);
  const repeats = state!.schedules.some((s) => !s.ended && [...s.payers, ...s.splits].some((x) => x.member_id === m.id));

  function start(button: HTMLButtonElement, next: Action) {
    opener.current = button;
    setAction(next);
  }
  /** The keyboard goes back to what opened it, or to the heading if they're gone. */
  const close: Close = (editor, removed = false) =>
    closeEditor(
      editor,
      () => setAction(null),
      () => (removed ? heading : opener).current,
    );

  return (
    <div>
      {action === "rename" && <Rename member={m} onClose={close} />}
      {action === "archive" && (
        <Confirm
          question={`Remove ${m.name} from the group?`}
          label="Remove"
          onClose={close}
          onConfirm={async () => {
            await api("PATCH", `/members/${m.id}`, { archived: true });
            say(`Removed ${m.name} from the group.`);
          }}
        >
          Their expenses and payments stay.{m.linked && " They can't open the group any more."}
          {repeats && " Repeating expenses with them pause."} You can restore them under “Former members”.
        </Confirm>
      )}
      {action === "delete" && (
        <Confirm
          question={`Delete ${m.name}?`}
          label="Delete"
          onClose={close}
          onConfirm={async () => {
            await api("DELETE", `/members/${m.id}`);
            say(`Deleted ${m.name}.`);
          }}
        >
          They aren&apos;t on any expense or payment, so no balance changes.{m.linked && " They can't open the group any more."} This can&apos;t be undone.
        </Confirm>
      )}
      {/* Hidden rather than gone, so that the one that was pressed can have the focus back. */}
      <div className={cx("flex flex-wrap gap-2", action && "hidden")}>
        <Button size="sm" className="max-lg:min-h-11" onClick={(e) => start(e.currentTarget, "rename")} aria-label={`Rename ${m.name}`}>
          <Pencil size={16} aria-hidden /> Rename
        </Button>
        {!isMe &&
          (hasHistory ? (
            <Button
              size="sm"
              className="max-lg:min-h-11"
              onClick={(e) => start(e.currentTarget, "archive")}
              disabled={net !== 0}
              aria-label={`Archive ${m.name}: remove from group`}
              aria-describedby={net !== 0 ? reasonId : undefined}
            >
              <Archive size={16} aria-hidden /> Remove from group
            </Button>
          ) : (
            <Button size="sm" className="max-lg:min-h-11" variant="danger" onClick={(e) => start(e.currentTarget, "delete")} aria-label={`Delete ${m.name}`}>
              <Trash2 size={16} aria-hidden /> Delete
            </Button>
          ))}
      </div>
      {!isMe && hasHistory && net !== 0 && !action && (
        <p id={reasonId} className="mt-2 text-small text-muted">
          {m.name} can be removed once they&apos;re settled up.
        </p>
      )}
    </div>
  );
}

type Close = (editor: HTMLElement | null, removed?: boolean) => void;

/** Runs a request, and says what went wrong if it fails. Returns whether it worked. */
function useRun() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(request: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await request();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, run };
}

function Rename({ member: m, onClose }: { member: Member; onClose: Close }) {
  const { api } = useGroup();
  const [name, setName] = useState(m.name);
  const form = useRef<HTMLFormElement>(null);
  const { error, busy, run } = useRun();
  return (
    <form
      ref={form}
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const editor = form.current;
        if (await run(() => api("PATCH", `/members/${m.id}`, { name }))) onClose(editor);
      }}
    >
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={60} autoComplete="off" readOnly={busy} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onClose(form.current)} type="button" disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" aria-label="Save name" disabled={busy || !name.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Asks before someone is removed. `children` says what happens, and whether it can be undone. */
function Confirm({ question, label, onConfirm, onClose, children }: { question: string; label: string; onConfirm: () => Promise<unknown>; onClose: Close; children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null);
  const id = useId();
  const { error, busy, run } = useRun();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div ref={area} role="group" aria-labelledby={id} className="space-y-3">
      <div>
        <p id={id} className="font-semibold break-words">
          {question}
        </p>
        <p className="mt-0.5 text-muted">{children}</p>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" autoFocus onClick={() => onClose(area.current)} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={async () => {
            const editor = area.current;
            if (await run(onConfirm)) onClose(editor, true);
          }}
        >
          {label}
        </Button>
      </div>
    </div>
  );
}

function FormerMember({ member: m, net, heading }: { member: Member; net: number; heading: RefObject<HTMLElement | null> }) {
  const { api, say } = useGroup();
  const row = useRef<HTMLLIElement>(null);
  const { error, busy, run } = useRun();
  async function restore() {
    const restored = await run(async () => {
      await api("PATCH", `/members/${m.id}`, { archived: false });
      say(`${m.name} is back in the group.`);
    });
    // The row goes away once the group is loaded again, and the button in it.
    if (restored)
      closeEditor(
        row.current,
        () => {},
        () => heading.current,
      );
  }
  return (
    <li ref={row} className="py-1">
      <div className="flex min-h-11 items-center gap-3">
        <Avatar member={m} size={28} />
        <span className="min-w-0 flex-1 break-words">
          {m.name}
          {/* Nobody leaves with a balance, but if someone ever does it shouldn't go unnoticed. */}
          {net !== 0 && (
            <span className="block text-small">
              <Balance net={net} isMe={false} />
            </span>
          )}
        </span>
        <Button size="sm" variant="ghost" className="-mr-2.5 max-lg:min-h-11" onClick={restore} disabled={busy} aria-label={`Restore ${m.name}`}>
          <RotateCcw size={16} aria-hidden /> Restore
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </li>
  );
}
