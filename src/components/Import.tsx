"use client";

import { Check, ChevronDown, CircleCheck, FileUp, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { hasAgreedToLeave } from "@/lib/leave";
import { joinNames } from "@/lib/names";
import { request, useLatest } from "@/lib/request";
import { MAX_IMPORT_BYTES } from "@/lib/splitwise";
import type { ImportPreview, ImportResult, LeftOutRow } from "@/lib/types";
import { useCloseGuard, useGroup } from "./store";
import { Button, cx, ErrorText, Field, formatDate, Input, Modal, Notice, SectionTitle, Select } from "./ui";

/** The choice to add someone new. Not an id. */
const NEW = "new";
/** How many rows a list shows at first, and how many more each time. With thousands the page gets slow. */
const SHOWN = 100;

interface Opened {
  /** Another one for each file. */
  id: number;
  csv: string;
  preview: ImportPreview;
  /** The number of the last dialog when this was shown, or null as long as it waits for one that's open. */
  shownAfter: number | null;
}

/** It's below the button, which may be all there's to see of this. */
const showIt = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** A row of a card. `className` is how it's laid out. */
export function ImportRow({ className }: { className: string }) {
  const { groupId, dialog, dialogId, setDialog } = useGroup();
  const input = useRef<HTMLInputElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const files = useRef(0);
  const start = useLatest();

  if (opened) {
    if (opened.shownAfter === null) {
      // Reading it can take a while. It waits for a dialog that was opened since.
      if (!dialog) setOpened({ ...opened, shownAfter: dialogId });
    }
    // Something else took its place, after asking about what was chosen here.
    else if (opened.shownAfter !== dialogId) setOpened(null);
  }
  const isShown = opened !== null && opened.shownAfter === dialogId;

  async function open(file: File) {
    // Next to the page something can be open, such as the file before this one. Nothing that was chosen for that goes for this one.
    if (!setDialog(null)) return;
    setOpened(null);
    const isLatest = start();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const csv = await readText(file);
      const preview = await request<ImportPreview>("POST", `/api/groups/${groupId}/import/preview`, { csv });
      if (isLatest()) setOpened({ id: ++files.current, csv, preview, shownAfter: null });
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Could not read the file.");
    } finally {
      if (isLatest()) setBusy(false);
    }
  }

  return (
    <div>
      <div className={className}>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Import from Splitwise</p>
          <p className="text-small text-muted">
            On Splitwise&apos;s website, open the group and choose <b className="font-semibold text-fg">Export as spreadsheet</b>. You see what&apos;s in the file before anything
            is saved.
          </p>
        </div>
        <Button onClick={() => input.current?.click()} disabled={busy}>
          <FileUp size={18} aria-hidden /> {busy ? "Reading…" : "Choose file"}
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv,text/plain,application/vnd.ms-excel"
        className="hidden"
        aria-label="File from Splitwise"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // So that the same file can be chosen again.
          e.target.value = "";
          if (file) open(file);
        }}
      />
      {error && (
        <div className="px-4 pb-4">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      <div role="status">
        {done && (
          <Notice ref={showIt} icon={CircleCheck} className="mx-4 mb-4 scroll-mb-24 font-semibold lg:scroll-mb-6">
            {done}
          </Notice>
        )}
      </div>
      {isShown && (
        <PreviewDialog
          key={opened.id}
          csv={opened.csv}
          preview={opened.preview}
          onClose={() => setOpened(null)}
          onDone={(message) => {
            // Another file may have been opened since.
            setOpened((now) => (now === opened ? null : now));
            setDone(message);
          }}
        />
      )}
    </div>
  );
}

async function readText(file: File): Promise<string> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error("This file is too big. It can have at most 2 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Excel's "Unicode text" starts with one of these.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  try {
    return new TextDecoder(utf16 ?? "utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Names would be changed without anyone noticing.
    throw new Error("The letters in this file can't be read for certain. Use the file from Splitwise as it was downloaded, or save it as “CSV UTF-8”.");
  }
}

function PreviewDialog({ csv, preview, onClose, onDone }: Pick<Opened, "csv" | "preview"> & { onClose: () => void; onDone: (message: string) => void }) {
  const { activeMembers, state, fmt, api, category, meId } = useGroup();
  const [found] = useState(() => preview.people.map((p) => ({ choice: p.member_id ?? "", name: p.name.slice(0, 60) })));
  const [people, setPeople] = useState(found);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Lines of rows that are there already. */
  const [leftOut, setLeftOut] = useState<ReadonlySet<number>>(new Set());

  const { skipped, problems, missing } = preview;
  const rows = preview.rows.filter((r) => !leftOut.has(r.line));
  const expenses = rows.filter((r) => r.type === "expense");
  const income = rows.filter((r) => r.type === "income");
  const payments = rows.filter((r) => r.type === "payment");
  const sum = (list: typeof rows) => fmt(list.reduce((total, r) => total + r.cents, 0));
  const assumed = rows.filter((r) => r.assumed);
  const similar = preview.rows.filter((r) => r.similar);
  const used = preview.people.flatMap((_, i) => (rows.some((r) => r.net.some((n) => n.column === i)) ? [i] : []));
  /** What importing changes about the balance of someone in the file. */
  const changeOf = (i: number) => rows.reduce((sum, r) => sum + (r.net.find((n) => n.column === i)?.cents ?? 0), 0);
  const open = used.filter((i) => !people[i].choice || (people[i].choice === NEW && !people[i].name.trim()));
  const twice = activeMembers.find((m) => used.filter((i) => people[i].choice === m.id).length > 1);
  // Splitwise calls them by a name that someone who left may have had here.
  const archived = used.map((i) => state!.members.find((m) => m.archived && m.name.toLowerCase() === preview.people[i].name.toLowerCase())).filter((m) => m !== undefined);

  const change = (i: number, values: Partial<(typeof people)[number]>) => setPeople((list) => list.map((p, at) => (at === i ? { ...p, ...values } : p)));

  const leaveOut = (list: typeof rows, out: boolean) =>
    setLeftOut((old) => {
      const lines = new Set(old);
      for (const r of list) {
        if (out) lines.add(r.line);
        else lines.delete(r.line);
      }
      return lines;
    });

  /** What to ask before this closes, if that could lose something. */
  const question = useRef<() => string | null>(() => null);
  useEffect(() => {
    question.current = () => {
      if (saving) return "This is still being imported. Go on anyway? Activity will say whether it worked.";
      const isChanged = leftOut.size > 0 || people.some((p, i) => p.choice !== found[i].choice || p.name !== found[i].name);
      return isChanged ? "Close this without importing? What you chose here will be lost." : null;
    };
  });
  useCloseGuard(() => question.current());
  useEffect(() => {
    // Browsers ask this in their own words.
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!hasAgreedToLeave() && question.current()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);
  function close() {
    if (saving) return;
    const asked = question.current();
    if (!asked || window.confirm(asked)) onClose();
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const result = await api<ImportResult>("POST", "/import", {
        csv,
        leave_out: [...leftOut],
        people: people.map((p, i) => (!used.includes(i) ? null : p.choice === NEW ? { name: p.name } : { member_id: p.choice })),
      });
      onDone(`Imported ${count(result.expenses, "expense")} and ${count(result.payments, "payment")}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import the file.");
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      wide
      onClose={close}
      title="Import from Splitwise"
      footer={
        <>
          {rows.length > 0 && open.length > 0 && <p className="text-small text-muted">Still to choose: {joinNames(open.map((i) => preview.people[i].name))}</p>}
          <Button onClick={close} disabled={saving}>
            {rows.length ? "Cancel" : "Close"}
          </Button>
          {rows.length > 0 && (
            <Button variant="primary" onClick={save} disabled={saving || open.length > 0 || Boolean(twice)}>
              {saving ? "Importing…" : `Import ${count(rows.length, "row")}`}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-6">
        <section>
          <SectionTitle as="h3">
            {rows.length ? "New in this file" : leftOut.size ? "Everything that's new is left out." : "There's nothing new to import in this file."}
          </SectionTitle>
          {rows.length > 0 && (
            <ul className="mt-1">
              {expenses.length > 0 && (
                <li>
                  {count(expenses.length, "expense")}, {sum(expenses)} in total
                </li>
              )}
              {income.length > 0 && (
                <li>
                  {count(income.length, "refund")}, {sum(income)} in total
                </li>
              )}
              {payments.length > 0 && (
                <li>
                  {count(payments.length, "payment")}, {sum(payments)} in total
                </li>
              )}
            </ul>
          )}
          {preview.already > 0 && (
            <p className="mt-1 text-sm text-muted">
              {count(preview.already, "row")} {preview.already === 1 ? "was" : "were"} imported before, and won&apos;t be imported again.
              {preview.already_deleted > 0 &&
                ` ${preview.already_deleted} of those ${preview.already_deleted === 1 ? "was" : "were"} deleted here since, and ${preview.already_deleted === 1 ? "stays" : "stay"} deleted. You can restore ${preview.already_deleted === 1 ? "it" : "them"} under Group, in Deleted items.`}
            </p>
          )}
        </section>

        {(problems.length > 0 || preview.totals_differ.length > 0 || missing.count > 0 || similar.length > 0) && (
          <section className="space-y-2">
            <SectionTitle as="h3">Look at this first</SectionTitle>
            {similar.length > 0 && (
              <List
                rows={similar}
                title={`${count(similar.length, "row")} may be in the group already`}
                warning
                row={(r) => (
                  <li key={r.line}>
                    <label className="flex min-h-12 cursor-pointer items-center gap-3 py-2">
                      <span className="relative flex shrink-0">
                        <input
                          type="checkbox"
                          className="peer h-6 w-6 cursor-pointer appearance-none rounded-md border border-field bg-surface checked:border-accent checked:bg-accent"
                          checked={!leftOut.has(r.line)}
                          onChange={(e) => leaveOut([r], !e.target.checked)}
                          disabled={saving}
                          aria-label={`Import ${r.description}`}
                        />
                        <Check size={16} strokeWidth={2.25} className="pointer-events-none absolute inset-1 hidden text-accent-fg peer-checked:block" aria-hidden />
                      </span>
                      <Item what={r.description} when={r.date}>
                        {fmt(r.cents)}
                      </Item>
                    </label>
                  </li>
                )}
                footer={
                  <Button size="sm" onClick={() => leaveOut(similar, !similar.every((r) => leftOut.has(r.line)))} disabled={saving}>
                    {similar.every((r) => leftOut.has(r.line)) ? "Import all of these" : "Leave out all of these"}
                  </Button>
                }
              >
                The group has something with the same amount and people, or the same date, amount and description. That can happen when someone added it by hand, or when a name or
                row was changed on Splitwise after an earlier import. What you import is there twice then, so untick what you recognise.
              </List>
            )}
            {problems.length > 0 && (
              <LeftOut rows={problems} title={`${count(problems.length, "row")} can't be imported`} warning>
                Nothing was changed to make them fit. Correct them on Splitwise and export again, or add them by hand.
              </LeftOut>
            )}
            {missing.count > 0 && (
              <List
                rows={missing.examples}
                title={`${count(missing.count, "row")} imported before ${missing.count === 1 ? "isn't" : "aren't"} in this file`}
                warning
                row={(r, i) => (
                  <li key={i} className="py-2">
                    <Item what={r.description} when={r.date}>
                      {fmt(r.cents)}
                    </Item>
                  </li>
                )}
              >
                That&apos;s fine if they came from another file. Otherwise they were changed, renamed or deleted on Splitwise since. If they were changed, the new version is a new
                row here: import it, and delete the old one, or it counts twice.
                {missing.count > missing.examples.length && ` These are the newest ${missing.examples.length}.`}
              </List>
            )}
            {preview.totals_differ.length > 0 && (
              <ErrorText>
                The totals at the end of the file aren&apos;t what its rows add up to, for {preview.totals_differ.join(", ")}. Something may be missing from it.
              </ErrorText>
            )}
          </section>
        )}

        {used.length > 0 && (
          <fieldset>
            <legend className="text-section">Who is who?</legend>
            <p className="mt-0.5 text-sm text-muted">Check each of them. The amount is how much their balance changes.</p>
            <div className="mt-3 space-y-4">
              {used.map((i) => {
                const { name } = preview.people[i];
                const cents = changeOf(i);
                // Only what's someone's own has a colour.
                const isMine = people[i].choice === meId;
                return (
                  <div key={i} className="space-y-3">
                    <div className="grid items-center gap-x-4 gap-y-1.5 @md:grid-cols-2">
                      <p className="flex min-w-0 items-baseline justify-between gap-3">
                        <span className="min-w-0 font-semibold break-words">{name}</span>
                        <span className={cx("shrink-0 text-sm tabular", isMine && cents > 0 && "text-owed", isMine && cents < 0 && "text-owe")}>
                          {cents > 0 && "+"}
                          {fmt(cents)}
                        </span>
                      </p>
                      <Select value={people[i].choice} onChange={(e) => change(i, { choice: e.target.value })} aria-label={`${name} is`} disabled={saving}>
                        <option value="" disabled>
                          Choose…
                        </option>
                        {activeMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                        <option value={NEW}>Someone new</option>
                      </Select>
                    </div>
                    {people[i].choice === NEW && (
                      <Field label={`Name for ${name}`}>
                        <Input value={people[i].name} onChange={(e) => change(i, { name: e.target.value })} maxLength={60} disabled={saving} />
                      </Field>
                    )}
                  </div>
                );
              })}
              {twice && <ErrorText>{twice.name} is chosen twice. Each person in the file has to be someone else.</ErrorText>}
              {archived.length > 0 && (
                <p className="text-sm text-muted">{archived.map((m) => m.name).join(", ")} left this group. To import into their old balance, restore them under Balances first.</p>
              )}
            </div>
          </fieldset>
        )}

        {(assumed.length > 0 || skipped.length > 0 || rows.length > 0) && (
          <section className="space-y-2">
            <SectionTitle as="h3">Row by row</SectionTitle>
            {rows.length > 0 && (
              <RowList rows={rows} title="Everything that's new" detail={(r) => (r.type === "payment" ? "Payment" : category(r.category).label)} amount={(r) => fmt(r.cents)} />
            )}
            {assumed.length > 0 && (
              <RowList rows={assumed} title={`Who paid is assumed for ${count(assumed.length, "row")}`} amount={(r) => fmt(r.cents)}>
                The file only says who gets how much back. Where that&apos;s several people, they&apos;re taken to have shared what the others don&apos;t owe equally, each paying
                their own part and what they get back. Everyone&apos;s balance is right either way.
              </RowList>
            )}
            {skipped.length > 0 && <LeftOut rows={skipped} title={`${count(skipped.length, "row")} left out`} />}
          </section>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </Modal>
  );
}

const count = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;

/** What a row of the file is about, with its amount next to it. */
function Item({ what, when, detail, children }: { what: string; when: string; detail?: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
      <span className="min-w-0">
        <span className="block break-words">{what}</span>
        <span className="block text-small text-muted">
          {formatDate(when)}
          {detail && ` · ${detail}`}
        </span>
      </span>
      <span className="shrink-0 tabular">{children}</span>
    </span>
  );
}

/** Folded up, because there can be thousands of rows. */
function List<T>({
  rows,
  title,
  children,
  warning,
  row,
  footer,
}: {
  rows: T[];
  title: string;
  children?: ReactNode;
  warning?: boolean;
  row: (r: T, i: number) => ReactNode;
  footer?: ReactNode;
}) {
  const [shown, setShown] = useState(SHOWN);
  return (
    <details className={cx("group rounded-control text-sm", warning ? "bg-alert-soft" : "bg-subtle")}>
      <summary
        className={cx(
          "flex min-h-11 cursor-pointer touch-manipulation list-none items-center gap-2.5 rounded-control px-3 py-2 font-semibold [&::-webkit-details-marker]:hidden",
          warning && "text-alert",
        )}
      >
        {warning && <TriangleAlert size={18} className="shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1">{title}</span>
        <ChevronDown size={18} className="shrink-0 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-3 px-3 pt-1 pb-3">
        {children && <p>{children}</p>}
        <ul className="max-h-80 divide-y-2 divide-rule overflow-y-auto rounded-[0.5rem] bg-surface px-3">{rows.slice(0, shown).map(row)}</ul>
        {rows.length > shown && (
          <Button size="sm" onClick={() => setShown(shown + SHOWN)}>
            Show more ({(rows.length - shown).toLocaleString()} left)
          </Button>
        )}
        {footer}
      </div>
    </details>
  );
}

function RowList({
  detail,
  amount,
  ...list
}: {
  rows: ImportPreview["rows"];
  title: string;
  children?: ReactNode;
  detail?: (r: ImportPreview["rows"][number]) => string;
  amount: (r: ImportPreview["rows"][number]) => string;
}) {
  return (
    <List
      {...list}
      row={(r) => (
        <li key={r.line} className="py-2">
          <Item what={r.description} when={r.date} detail={detail?.(r)}>
            {amount(r)}
          </Item>
        </li>
      )}
    />
  );
}

function LeftOut(list: { rows: LeftOutRow[]; title: string; children?: ReactNode; warning?: boolean }) {
  return (
    <List
      {...list}
      row={(r) => (
        <li key={r.line} className="py-2">
          <p className="break-words">
            Line {r.line}: {[r.date, r.description, r.cost].filter(Boolean).join(", ")}
          </p>
          <p className="text-small text-muted">{r.reason}</p>
        </li>
      )}
    />
  );
}
