"use client";

import { Check, LogOut, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "@/lib/request";
import type { Account, InviteDetails } from "@/lib/types";
import { AuthScreen, BrandPage, CenteredCard } from "./AuthScreen";
import { useSignOut } from "./SignOut";
import { Avatar, Button, Card, CardRule, cx, ErrorText, Field, IconButton, Input, Loading, Locked, useLocked, useOnScreen } from "./ui";

/** The page behind an invite link: sign in if needed, then claim a person or join as a new one. */
export function JoinGroup({ code }: { code: string }) {
  const router = useRouter();
  const onScreen = useOnScreen();
  /** Unless someone went elsewhere while this was waiting for an answer. */
  const openGroup = useCallback((id: string) => onScreen.current && router.replace(`/groups/${id}`), [onScreen, router]);
  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [problem, setProblem] = useState<{ kind: "signed_out" | "invalid" | "failed"; message: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const details = await request<InviteDetails>("POST", "/api/join/check", { code });
      setInvite(details);
      setProblem(null);
      if (details.status === "member") openGroup(details.group_id);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setProblem({
        kind: status === 401 ? "signed_out" : status === 404 ? "invalid" : "failed",
        message: err instanceof Error ? err.message : "Could not open the invite.",
      });
    }
  }, [code, openGroup]);

  useEffect(() => {
    // load() only sets state after the fetch resolves, so this doesn't cascade renders.
    load();
  }, [load]);

  if (problem?.kind === "signed_out") return <AuthScreen subtitle="Sign in or create an account to join the group" />;
  if (problem?.kind === "failed")
    return (
      <CenteredCard>
        <p className="text-section">Couldn&apos;t open the invite</p>
        <div className="mt-3">
          <ErrorText>{problem.message}</ErrorText>
        </div>
        <Button className="mt-4" onClick={load}>
          Try again
        </Button>
      </CenteredCard>
    );
  if (problem) {
    return (
      <CenteredCard>
        <p className="text-section">Invite not found</p>
        <p className="mt-1 text-muted">{problem.message}</p>
        <Link href="/" className="mt-4 inline-block font-semibold text-link underline underline-offset-2">
          Your groups
        </Link>
      </CenteredCard>
    );
  }
  if (!invite || invite.status === "member") return <Loading />;

  return (
    <BrandPage subtitle="You've been invited to a group">
      <Card>
        <AccountRow account={invite.viewer} />
        <CardRule />
        {invite.status === "removed" ? (
          <div className="p-5">
            <p className="text-section break-words">You were removed from {invite.group_name}.</p>
            <p className="mt-1 text-muted">Ask someone in the group to restore you under “Former members” in Balances, then open this link again.</p>
          </div>
        ) : (
          <JoinForm code={code} invite={invite} onJoined={openGroup} />
        )}
      </Card>
    </BrandPage>
  );
}

function AccountRow({ account }: { account: Account & { account: string } }) {
  const { signOut, signOutError } = useSignOut(account.account, { stay: true });
  return (
    <div className="flex items-center gap-3 py-3 pr-2 pl-5">
      <Avatar member={account} size={36} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{account.name}</p>
        <p className="truncate text-small text-muted">{account.email}</p>
      </div>
      <IconButton label="Sign out" title="Use a different account" onClick={signOut}>
        <LogOut size={18} />
      </IconButton>
      {signOutError}
    </div>
  );
}

function JoinForm({ code, invite, onJoined }: { code: string; invite: Extract<InviteDetails, { status: "open" }>; onJoined: (groupId: string) => void }) {
  const { members, viewer } = invite;
  // If someone already added a person with the same name, they're probably you.
  const [choice, setChoice] = useState<string>(() => members.find((m) => m.name.toLowerCase() === viewer.name.toLowerCase())?.id ?? "new");
  const [name, setName] = useState(viewer.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { group_id } = await request<{ group_id: string }>("POST", "/api/join", {
        code,
        ...(choice === "new" ? { name: name.trim() } : { member_id: choice }),
      });
      onJoined(group_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join.");
      setBusy(false);
    }
  }

  return (
    <Locked value={busy}>
      <form onSubmit={join} className="space-y-4 p-5">
        <div>
          <h2 className="text-section break-words">Join {invite.group_name}</h2>
          {members.length > 0 && <p className="mt-1 text-muted">Which one is you?</p>}
        </div>
        <ul className="space-y-2">
          {members.map((m) => (
            <li key={m.id}>
              <Choice selected={choice === m.id} onClick={() => setChoice(m.id)}>
                <Avatar member={m} size={32} />
                <span className="min-w-0 flex-1 break-words">{m.name}</span>
              </Choice>
            </li>
          ))}
          <li>
            <Choice selected={choice === "new"} onClick={() => setChoice("new")}>
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-field bg-surface text-muted">
                <UserPlus size={18} aria-hidden />
              </span>
              <span className="flex-1">{members.length ? "I'm not listed — add me" : "Add me to the group"}</span>
            </Choice>
          </li>
        </ul>
        {choice === "new" && (
          <Field label="Your name in the group">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </Field>
        )}
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || (choice === "new" && !name.trim())}>
          {busy ? "Joining…" : "Join group"}
        </Button>
      </form>
    </Locked>
  );
}

function Choice({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) {
  const locked = useLocked();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={locked}
      aria-pressed={selected}
      className={cx(
        "flex min-h-12 w-full touch-manipulation items-center gap-3 rounded-control border px-3 py-1.5 text-left font-semibold transition-colors",
        selected ? "border-accent bg-subtle ring-1 ring-accent" : "border-field hover:bg-subtle/60",
      )}
    >
      {children}
      {selected && <Check size={18} strokeWidth={2.25} className="shrink-0 text-accent" aria-hidden />}
    </button>
  );
}
