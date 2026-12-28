"use client";

import { Check, LogOut, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "@/lib/request";
import type { Account, InviteDetails } from "@/lib/types";
import { AuthScreen, BrandPage, CenteredCard } from "./AuthScreen";
import { useSignOut } from "./SignOut";
import { Avatar, Button, Card, cx, ErrorText, Field, Input, LoadFailed, Loading, useOnScreen } from "./ui";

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
  if (problem?.kind === "failed") return <LoadFailed title="Couldn't open the invite" message={problem.message} onRetry={load} />;
  if (problem) {
    return (
      <CenteredCard>
        <p className="font-medium">Invite not found</p>
        <p className="mt-1 text-sm text-muted">{problem.message}</p>
        <Link href="/" className="mt-4 inline-block text-sm font-medium underline underline-offset-2">
          Your groups
        </Link>
      </CenteredCard>
    );
  }
  if (!invite || invite.status === "member") return <Loading />;

  return (
    <BrandPage subtitle="You've been invited to a group">
      <Card className="p-6">
        <AccountRow account={invite.viewer} />
        {invite.status === "removed" ? (
          <div className="space-y-4 pt-4">
            <p className="text-sm">You were removed from {invite.group_name}.</p>
            <p className="text-sm text-muted">Ask someone in the group to restore you from the People tab, then open this link again.</p>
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
    <div className="flex items-center gap-3 border-b border-border pb-4">
      <Avatar member={account} size={36} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{account.name}</p>
        <p className="truncate text-xs text-muted">{account.email}</p>
      </div>
      <button type="button" onClick={signOut} className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-fg" title="Use a different account" aria-label="Sign out">
        <LogOut size={16} />
      </button>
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
    <form onSubmit={join} className="space-y-4 pt-4">
      <div>
        <p className="font-medium">Join {invite.group_name}</p>
        {members.length > 0 && <p className="text-sm text-muted">Which one is you?</p>}
      </div>
      <ul className="space-y-1.5">
        {members.map((m) => (
          <li key={m.id}>
            <Choice selected={choice === m.id} onClick={() => setChoice(m.id)}>
              <Avatar member={m} size={26} />
              <span className="flex-1 text-sm">{m.name}</span>
            </Choice>
          </li>
        ))}
        <li>
          <Choice selected={choice === "new"} onClick={() => setChoice("new")}>
            <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-subtle text-muted">
              <UserPlus size={14} />
            </span>
            <span className="flex-1 text-sm">{members.length ? "I'm not listed — add me" : "Add me to the group"}</span>
          </Choice>
        </li>
      </ul>
      {choice === "new" && (
        <Field label="Your name in the group">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        </Field>
      )}
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="primary" className="w-full" disabled={busy || (choice === "new" && !name.trim())}>
        {busy ? "Joining…" : "Join group"}
      </Button>
    </form>
  );
}

function Choice({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx("flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors", selected ? "border-fg bg-subtle" : "border-border hover:bg-subtle")}
    >
      {children}
      {selected && <Check size={16} />}
    </button>
  );
}
