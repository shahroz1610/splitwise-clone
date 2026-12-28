"use client";

import { Copy } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { qrCode, qrImage } from "@/lib/qr";
import { ApiError, request, useLatest } from "@/lib/request";
import type { Member, PayeeUpi } from "@/lib/types";
import { MAX_UPI_ID, PICTURE_LIMIT, USUAL_LIMIT, upiIdError, upiLink } from "@/lib/upi";
import { useGroup } from "./store";
import { Button, buttonClass, Card, cx, ErrorText, Field, Input } from "./ui";

const withLast = (id: string) => (ids: string[]) => [...ids.filter((x) => x !== id), id];

/**
 * In the form of a payment, for whoever is about to make it: where the other person gets paid, and the amount as a QR code. Only for groups in Indian rupees.
 *
 * NPCI, which runs UPI, has apps refuse payments between people that start from a link, and allows 2,000 rupees from a picture of a code (its circular OC-76C). An
 * ID that's typed or pasted and a code that's scanned have neither limit, so those come first, and the link is for the few it works for.
 */
export function PayWithUpi({
  to,
  cents,
  note,
  onLeaving,
}: {
  to: Member;
  /** NaN or 0 as long as there's no amount. */
  cents: number;
  note: string;
  /** They're probably about to go to another app. */
  onLeaving: () => void;
}) {
  const { groupId, state, fmt } = useGroup();
  const canHaveOne = to.linked && !to.archived;
  const [payee, setPayee] = useState<PayeeUpi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const shownId = useRef<HTMLElement>(null);
  /** The ID that was here until they changed or removed it. */
  const [before, setBefore] = useState<string | null>(null);
  const latest = useRef<string | null>(null);
  /** The IDs they copied, or opened a code or a link of. The latest one last. */
  const [used, setUsed] = useState<string[]>([]);
  /** The same for the ones in a code that was on the screen. They may not have scanned it. */
  const [seen, setSeen] = useState<string[]>([]);

  const start = useLatest();
  const load = useCallback(async () => {
    const isLatest = start();
    setError(null);
    try {
      // Not `api`, for the same reason as with comments.
      const answer = await request<PayeeUpi>("GET", `/api/groups/${groupId}/members/${to.id}/upi`);
      if (!isLatest()) return;
      if (latest.current && latest.current !== answer.upi_id) {
        setBefore(latest.current);
        setCopied(false);
      }
      latest.current = answer.upi_id ?? latest.current;
      setPayee(answer);
    } catch {
      // If it's the one that's there already that couldn't be checked, that stays.
      if (isLatest() && !latest.current) setError("Couldn't look up their UPI ID.");
    }
  }, [groupId, to.id, start]);
  useEffect(() => {
    // Again each time the group is loaded, such as on coming back from paying: they may have corrected it meanwhile. After the group, so that it's known if they left.
    if (canHaveOne && state) load();
  }, [canHaveOne, state, load]);

  const upiId = canHaveOne ? payee?.upi_id : null;
  const last = before ?? payee?.upi_id;
  const isOther = (id: string) => id !== upiId;
  const other = used.findLast(isOther) ?? seen.findLast(isOther);
  // Goes to the next line in one piece, unless it's too long for that.
  const usedBefore = other && (
    <span className="inline-block max-w-full wrap-anywhere">
      <b>{other}</b>.
    </span>
  );
  const link = useMemo(() => (upiId ? upiLink({ upiId, name: to.name, cents, note }) : null), [upiId, to.name, cents, note]);
  const code = useMemo(() => link && qrCode(link), [link]);

  const hasCode = code !== null;
  useEffect(() => {
    // Nothing tells whether they scan it. At a computer it's always there.
    if (upiId && hasCode && (showCode || !window.matchMedia("(pointer: coarse)").matches)) setSeen(withLast(upiId));
  }, [upiId, hasCode, showCode]);

  if (error) {
    return (
      <div className="flex items-center justify-between gap-3 text-xs text-muted">
        {error}
        <Button type="button" size="sm" onClick={load}>
          Try again
        </Button>
      </div>
    );
  }
  if (canHaveOne && !payee) return null;
  if (to.archived || (!upiId && last)) {
    return (
      <p role="alert" className="rounded-lg bg-owe-soft px-3 py-2 text-sm text-owe">
        {to.archived ? `${to.name} is no longer in the group, so you can't pay them with UPI from here.` : `${to.name} removed their UPI ID after you opened this.`}{" "}
        {usedBefore && <>The UPI ID you had from here is {usedBefore} </>}
        If you haven&apos;t paid yet, ask them first.
      </p>
    );
  }
  if (!upiId) return <p className="text-xs text-muted">{to.name} hasn&apos;t added a UPI ID. Everyone can add their own under Settings.</p>;

  function leave() {
    setUsed(withLast(upiId!));
    onLeaving();
  }

  async function copy() {
    leave();
    try {
      await navigator.clipboard.writeText(upiId!);
      setCopied(true);
    } catch {
      // No clipboard access (e.g. plain http): leave the ID selected so it can be copied by hand.
      window.getSelection()?.selectAllChildren(shownId.current!);
    }
  }

  async function savePicture() {
    leave();
    try {
      const file = await qrImage(link!, "upi-payment.png");
      if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] });
      const url = URL.createObjectURL(file);
      Object.assign(document.createElement("a"), { href: url, download: file.name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      // They closed the list of apps. The code is still there to see.
    }
  }

  return (
    <section className="space-y-3 border-t border-border pt-4" aria-label="Pay with UPI">
      <h3 className="text-[13px] font-medium text-muted">Pay {to.name} with UPI</h3>
      <div className="flex items-center gap-2">
        <code ref={shownId} onCopy={leave} className="min-w-0 flex-1 rounded-lg bg-subtle px-3 py-2.5 text-sm break-all select-all">
          {upiId}
        </code>
        <Button type="button" className="shrink-0" onClick={copy} aria-label="Copy the UPI ID">
          <Copy size={15} /> {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {before && before !== upiId && (
        <p role="alert" className="rounded-lg bg-owe-soft px-3 py-2 text-sm text-owe">
          {to.name} changed their UPI ID after you opened this.{usedBefore && <> The UPI ID you had from here was {usedBefore}</>}
        </p>
      )}
      {payee?.recent && (
        <p className="rounded-lg bg-owe-soft px-3 py-2 text-xs text-owe">
          {payee.claimed ? `An account joined as ${to.name} in the last 7 days, and this is its ID.` : "This ID was added or changed in the last 7 days."} If you didn&apos;t expect
          that, ask {to.name} about it before you pay, and not in this app.
        </p>
      )}
      <p className="text-xs text-muted">
        Pay {link ? fmt(cents) : "them"} at this ID in your UPI app, and check the name it shows. Then come back and record the payment here: this app doesn&apos;t handle the money
        and can&apos;t see whether you paid.
      </p>
      {cents > USUAL_LIMIT && <p className="text-xs text-muted">Most banks don&apos;t allow more than {fmt(USUAL_LIMIT)} in one UPI payment.</p>}
      {link && code ? (
        <>
          <div className={cx("space-y-2 text-center", !showCode && "pointer-coarse:hidden")}>
            {/* Always dark on white: many scanners can't read it the other way round. */}
            <svg
              viewBox={`0 0 ${code.size} ${code.size}`}
              role="img"
              aria-label="QR code for this payment"
              shapeRendering="crispEdges"
              className="mx-auto w-full max-w-64 rounded-lg"
            >
              <rect width={code.size} height={code.size} fill="#fff" />
              <path d={code.path} fill="#000" />
            </svg>
            <p className="text-xs text-muted">Scan it with the UPI app on a phone. The amount is filled in.</p>
          </div>
          <div className="hidden flex-wrap gap-2 pointer-coarse:flex">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                // They may take a screenshot of it.
                leave();
                setShowCode(!showCode);
              }}
              aria-expanded={showCode}
            >
              {showCode ? "Hide QR code" : "Show QR code"}
            </Button>
            {cents <= PICTURE_LIMIT && (
              <Button type="button" size="sm" onClick={savePicture}>
                Save QR code
              </Button>
            )}
          </div>
          <p className="hidden text-xs text-muted pointer-coarse:block">
            {cents <= PICTURE_LIMIT
              ? "On this phone, save the QR code and choose the picture in your UPI app."
              : `UPI apps don't take more than ${fmt(PICTURE_LIMIT)} from a picture of a QR code.`}
          </p>
          <div className="hidden space-y-1 pointer-coarse:block">
            <p className="text-xs text-muted">There&apos;s also a link, but most UPI apps refuse links to a personal ID. One may open, look ready to pay, and then decline.</p>
            <a href={link} onClick={leave} className={buttonClass("secondary", "sm")}>
              Try a payment link
            </a>
          </div>
        </>
      ) : (
        <p className="text-xs text-muted">Enter an amount to get a QR code for it.</p>
      )}
    </section>
  );
}

/** Where one's own UPI ID is set, in the settings of groups in Indian rupees. If there is one, it's also there in others, to be able to remove it. */
export function UpiCard() {
  const { state, reload } = useGroup();
  const { email } = state!.viewer;
  const [saved, setSaved] = useState<string | null>();
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = useLatest();
  const load = useCallback(async () => {
    const isLatest = start();
    setLoadError(false);
    try {
      const own = await request<{ upi_id: string | null; email: string }>("GET", "/api/upi");
      if (!isLatest()) return;
      // Someone else signed in, in another tab. Then this starts afresh for them.
      if (own.email !== email) return void (await reload());
      const { upi_id } = own;
      setSaved(upi_id);
      setDraft(upi_id ?? "");
    } catch {
      if (isLatest()) setLoadError(true);
    }
  }, [start, email, reload]);
  useEffect(() => {
    // load() only sets state after the fetch resolves, so this doesn't cascade renders.
    load();
  }, [load]);

  if (state!.settings.currency !== "INR" && !saved && !done) return null;

  async function save(value: string | null) {
    const wrong = value === null ? null : upiIdError(value);
    setError(wrong);
    setDone(null);
    if (wrong) return;
    setBusy(true);
    try {
      await request("PUT", "/api/upi", { upi_id: value, email });
      setSaved(value);
      setDraft(value ?? "");
      setDone(value === null ? "Removed" : "Saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save it.");
      if (err instanceof ApiError && (err.status === 401 || err.details.code === "account_changed")) await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-5">
      <div>
        <p className="text-sm font-medium">Your UPI ID (optional)</p>
        <p className="text-xs text-muted">
          So that others can pay you back with UPI. It belongs to your account and is the same in all your groups. Only people in your groups in Indian rupees can see it, when they
          settle up with you, and only as long as you&apos;re both in the group. Nobody else can set or change it.
        </p>
      </div>
      {loadError ? (
        <div className="flex items-center justify-between gap-3">
          <ErrorText>Couldn&apos;t load your UPI ID.</ErrorText>
          <Button size="sm" onClick={load}>
            Try again
          </Button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save(draft.trim());
          }}
          className="space-y-3"
        >
          <Field label="UPI ID" hint="Check it carefully: money sent to a wrong one is hard to get back.">
            <Input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setDone(null);
              }}
              placeholder={saved === undefined ? "Loading…" : "name@bank"}
              maxLength={MAX_UPI_ID}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              inputMode="email"
              readOnly={busy || saved === undefined}
            />
          </Field>
          <ErrorText>{error}</ErrorText>
          <div className="flex items-center justify-end gap-3">
            {done && <span className="text-sm text-owed">{done}</span>}
            {saved && (
              <Button type="button" variant="ghost" onClick={() => save(null)} disabled={busy}>
                Remove
              </Button>
            )}
            <Button type="submit" variant="primary" disabled={busy || saved === undefined || !draft.trim() || draft.trim() === saved}>
              Save UPI ID
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
