"use client";

import { FileUp } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { request } from "@/lib/request";
import { MAX_IMPORT_BYTES } from "@/lib/splitwise";
import type { ImportPreview, ImportResult, LeftOutRow } from "@/lib/types";
import { useGroup } from "./store";
import { Button, Card, cx, ErrorText, formatDate, Input, Modal, Select } from "./ui";

/** The choice to add someone new. Not an id. */
const NEW = "new";
/** How many rows a list shows at first, and how many more each time. With thousands the page gets slow. */
const SHOWN = 100;

interface Opened {
  csv: string;
  preview: ImportPreview;
}

export function ImportCard() {
  const { groupId, dialog } = useGroup();
  const input = useRef<HTMLInputElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function open(file: File) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const csv = await readText(file);
      setOpened({ csv, preview: await request<ImportPreview>("POST", `/api/groups/${groupId}/import/preview`, { csv }) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the file.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-5">
      <div className="flex items-center gap-4">
        <div className="flex-1">
          <p className="text-sm font-medium">Import from Splitwise</p>
          <p className="text-xs text-muted">
            On Splitwise&apos;s website, open the group and choose <b className="font-medium text-fg">Export as spreadsheet</b>. You see what&apos;s in the file before anything is
            saved.
          </p>
        </div>
        <Button onClick={() => input.current?.click()} disabled={busy}>
          <FileUp size={15} /> {busy ? "Reading…" : "Choose file"}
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
      <ErrorText>{error}</ErrorText>
      {done && <p className="text-sm text-owed">{done}</p>}
      {/* Reading it can take a while. It waits for a dialog that was opened since. */}
      {opened && !dialog && (
        <PreviewDialog
          {...opened}
          onClose={() => setOpened(null)}
          onDone={(message) => {
            setOpened(null);
            setDone(message);
          }}
        />
      )}
    </Card>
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

function PreviewDialog({ csv, preview, onClose, onDone }: Opened & { onClose: () => void; onDone: (message: string) => void }) {
  const { activeMembers, state, fmt, api, category } = useGroup();
  const [people, setPeople] = useState(() => preview.people.map((p) => ({ choice: p.member_id ?? "", name: p.name.slice(0, 60) })));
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
  const twice = activeMembers.find((m) => used.filter((i) => people[i].choice === m.id).length > 1);
  const ready = used.every((i) => people[i].choice && (people[i].choice !== NEW || people[i].name.trim()));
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
      onClose={saving ? () => {} : onClose}
      title="Import from Splitwise"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {rows.length ? "Cancel" : "Close"}
          </Button>
          {rows.length > 0 && (
            <Button variant="primary" onClick={save} disabled={saving || !ready || Boolean(twice)}>
              {saving ? "Importing…" : `Import ${count(rows.length, "row")}`}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        {rows.length ? (
          <div className="text-sm">
            <p className="font-medium">New in this file</p>
            <ul className="mt-1 text-muted">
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
          </div>
        ) : (
          <p className="text-sm font-medium">{leftOut.size ? "Everything that's new is left out." : "There's nothing new to import in this file."}</p>
        )}
        {preview.already > 0 && (
          <p className="text-sm text-muted">
            {count(preview.already, "row")} {preview.already === 1 ? "was" : "were"} imported before, and won&apos;t be imported again.
            {preview.already_deleted > 0 &&
              ` ${preview.already_deleted} of those ${preview.already_deleted === 1 ? "was" : "were"} deleted here since, and stay deleted. You can restore them in Activity.`}
          </p>
        )}

        {problems.length > 0 && (
          <LeftOut rows={problems} title={`${count(problems.length, "row")} can't be imported`} warning>
            Nothing was changed to make them fit. Correct them on Splitwise and export again, or add them by hand.
          </LeftOut>
        )}
        {preview.totals_differ.length > 0 && (
          <ErrorText>The totals at the end of the file aren&apos;t what its rows add up to, for {preview.totals_differ.join(", ")}. Something may be missing from it.</ErrorText>
        )}
        {missing.count > 0 && (
          <List
            rows={missing.examples}
            title={`${count(missing.count, "row")} imported before ${missing.count === 1 ? "isn't" : "aren't"} in this file`}
            warning
            row={(r, i) => (
              <li key={i} className="py-2">
                <p className="truncate">{r.description}</p>
                <p className="text-xs text-muted">
                  {formatDate(r.date)} · {fmt(r.cents)}
                </p>
              </li>
            )}
          >
            That&apos;s fine if they came from another file. Otherwise they were changed, renamed or deleted on Splitwise since. If they were changed, the new version is a new row
            here: import it, and delete the old one, or it counts twice.
            {missing.count > missing.examples.length && ` These are the newest ${missing.examples.length}.`}
          </List>
        )}
        {similar.length > 0 && (
          <List
            rows={similar}
            title={`${count(similar.length, "row")} may be in the group already`}
            warning
            row={(r) => (
              <li key={r.line} className="py-2">
                <label className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={!leftOut.has(r.line)}
                    onChange={(e) => leaveOut([r], !e.target.checked)}
                    disabled={saving}
                    aria-label={`Import ${r.description}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{r.description}</span>
                    <span className="block text-xs text-muted">
                      {formatDate(r.date)} · {fmt(r.cents)}
                    </span>
                  </span>
                </label>
              </li>
            )}
            footer={
              <Button size="sm" onClick={() => leaveOut(similar, !similar.every((r) => leftOut.has(r.line)))} disabled={saving}>
                {similar.every((r) => leftOut.has(r.line)) ? "Import all of these" : "Leave out all of these"}
              </Button>
            }
          >
            The group has something with the same amount and people, or the same date, amount and description. That can happen when someone added it by hand, or when a name or row
            was changed on Splitwise after an earlier import. What you import is there twice then, so untick what you recognise.
          </List>
        )}

        {used.length > 0 && (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Who is who?</legend>
            <p className="text-xs text-muted">Check each of them. The amount is how much their balance changes.</p>
            {used.map((i) => {
              const { name } = preview.people[i];
              const cents = changeOf(i);
              return (
                <div key={i} className="space-y-2">
                  <div className="grid grid-cols-2 items-center gap-3">
                    <p className="min-w-0 text-sm">
                      <span className="block truncate font-medium">{name}</span>
                      <span className={cx("tabular text-xs", cents > 0 ? "text-owed" : cents < 0 ? "text-owe" : "text-muted")}>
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
                    <Input value={people[i].name} onChange={(e) => change(i, { name: e.target.value })} maxLength={60} aria-label={`Name for ${name}`} disabled={saving} />
                  )}
                </div>
              );
            })}
            {twice && <ErrorText>{twice.name} is chosen twice. Each person in the file has to be someone else.</ErrorText>}
            {archived.length > 0 && (
              <p className="text-xs text-muted">{archived.map((m) => m.name).join(", ")} left this group. To import into their old balance, restore them in People first.</p>
            )}
          </fieldset>
        )}

        {assumed.length > 0 && (
          <RowList rows={assumed} title={`Who paid is assumed for ${count(assumed.length, "row")}`} detail={(r) => fmt(r.cents)}>
            The file only says who gets how much back. Where that&apos;s several people, they&apos;re taken to have shared what the others don&apos;t owe equally, each paying their
            own part and what they get back. Everyone&apos;s balance is right either way.
          </RowList>
        )}
        {skipped.length > 0 && <LeftOut rows={skipped} title={`${count(skipped.length, "row")} left out`} />}
        {rows.length > 0 && (
          <RowList rows={rows} title="Everything that's new" detail={(r) => `${r.type === "payment" ? "Payment" : category(r.category).label} · ${fmt(r.cents)}`} />
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </Modal>
  );
}

const count = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;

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
    <details className="rounded-lg border border-border text-sm">
      <summary className={cx("cursor-pointer px-3 py-2.5 font-medium", warning && "text-owe")}>{title}</summary>
      <div className="space-y-2 px-3 pb-3">
        {children && <p className="text-xs text-muted">{children}</p>}
        <ul className="max-h-72 divide-y divide-border overflow-y-auto">{rows.slice(0, shown).map(row)}</ul>
        {rows.length > shown && (
          <Button size="sm" variant="ghost" onClick={() => setShown(shown + SHOWN)}>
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
  ...list
}: {
  rows: ImportPreview["rows"];
  title: string;
  children?: ReactNode;
  warning?: boolean;
  detail: (r: ImportPreview["rows"][number]) => string;
}) {
  return (
    <List
      {...list}
      row={(r) => (
        <li key={r.line} className="py-2">
          <p className="truncate">{r.description}</p>
          <p className="text-xs text-muted">
            {formatDate(r.date)} · {detail(r)}
          </p>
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
          <p className="truncate">
            Line {r.line}: {[r.date, r.description, r.cost].filter(Boolean).join(", ")}
          </p>
          <p className="text-xs text-muted">{r.reason}</p>
        </li>
      )}
    />
  );
}
