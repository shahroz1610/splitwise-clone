"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { countWaiting, dropAllWaiting, dropCopies } from "@/lib/kept";
import { dropOldDrafts } from "@/lib/payment-draft";
import { NoAnswer } from "@/lib/request";
import { InstallPrompt } from "./Pwa";
import { Button, buttonClass, Card, cx, ErrorText, Field, Input, Locked, Notice, Segmented } from "./ui";

/** Sign-in for whichever page is open. That page (an invite, say) loads again once signed in. */
export function AuthScreen({ subtitle }: { subtitle?: string }) {
  // Newer ones stay, for whoever's sign-in ended while they were paying. They only open again for the same account.
  useEffect(() => {
    dropOldDrafts();
    void dropCopies();
  }, []);
  return (
    <BrandPage subtitle={subtitle}>
      <SignIn />
      <StillWaiting />
    </BrandPage>
  );
}

/** Says that there are expenses here for an account whose sign-in ended. Not whose or which: anyone can be looking at this. */
function StillWaiting() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    countWaiting().then((n) => setCount(n ?? 0));
  }, []);
  if (!count) return null;
  const what = count === 1 ? "An expense that was added offline is" : `${count} expenses that were added offline are`;
  return (
    <Card className="mt-4 flex items-start gap-3 p-4">
      <p className="min-w-0 flex-1 text-muted">
        {what} still on this device. {count === 1 ? "It's" : "They're"} sent when the account that added {count === 1 ? "it" : "them"} signs in again.
      </p>
      <Button
        size="sm"
        className="shrink-0"
        onClick={async () => {
          if (!window.confirm(`Delete ${count === 1 ? "it" : "them"} from this device? ${count === 1 ? "It's" : "They're"} saved nowhere else.`)) return;
          await dropAllWaiting();
          setCount((await countWaiting()) ?? count);
        }}
      >
        <Trash2 size={16} aria-hidden /> Delete
      </Button>
    </Card>
  );
}

/** The app's name with what the page is about below it, for all screens outside a group. */
export function BrandPage({ subtitle = "Shared expenses for your groups", children }: { subtitle?: string; children: React.ReactNode }) {
  return (
    // From the top rather than in the middle, so that the name stays in its place when what's below it changes.
    <main className="mx-auto min-h-dvh w-full max-w-[27rem] px-4 pt-[max(2rem,10dvh,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <div className="mb-5">
        <h1 className="flex items-center gap-3 text-title">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-accent text-xl text-accent-fg" aria-hidden>
            S
          </span>
          Splitwisely
        </h1>
        <p className="mt-3 text-muted">{subtitle}</p>
      </div>
      {children}
      <InstallPrompt className="mt-4" />
    </main>
  );
}

/** A page that only has something to say, like that something wasn't found. */
export function CenteredCard({ children }: { children: React.ReactNode }) {
  return (
    <BrandPage>
      <Card className="p-5">{children}</Card>
    </BrandPage>
  );
}

type AuthMode = "signin" | "signup" | "confirm" | "forgot" | "reset";

class AuthFlowError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

/**
 * Load the current page from scratch, without a leftover ?auth_error. Next keeps recently visited pages mounted,
 * and those could still hold the data of whoever was signed in before.
 */
function reloadSignedIn() {
  window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  window.location.reload();
}

function SignIn() {
  // Where Google sign-in should return to. The email flow never leaves this page.
  const next = typeof window === "undefined" ? "/" : window.location.pathname;
  // Shown once after a failed OAuth round-trip; read straight from the URL.
  const urlError = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("auth_error");
  const [mode, setMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(urlError);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function go(next: AuthMode) {
    setMode(next);
    setError(null);
    setInfo(null);
    setPassword("");
    setConfirm("");
    setCode("");
  }

  async function post(path: string, body: Record<string, unknown>) {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {
      throw new NoAnswer();
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string; status?: string };
    if (!res.ok) throw new AuthFlowError(data.error ?? "Something went wrong.", data.code);
    return data;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if ((mode === "signup" || mode === "reset") && password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    // Stays on through a successful sign-in, until the page has loaded again: a second tap would send a used code.
    setBusy(true);
    try {
      if (mode === "signin") {
        await post("/auth/email/login", { email, password });
        reloadSignedIn();
      } else if (mode === "signup") {
        const data = await post("/auth/email/signup", { email, password, next });
        if (data.status === "signed_in") reloadSignedIn();
        else {
          setBusy(false);
          setInfo(`We sent a 6-digit code to ${email}.`);
          setMode("confirm");
          setPassword("");
          setConfirm("");
        }
      } else if (mode === "confirm") {
        await post("/auth/email/verify", { email, code });
        reloadSignedIn();
      } else if (mode === "forgot") {
        await post("/auth/email/reset", { email });
        setBusy(false);
        setInfo("If an account exists for that email, we sent a 6-digit code. It expires in one hour.");
        setMode("reset");
      } else {
        await post("/auth/email/reset/confirm", { email, code, password });
        reloadSignedIn();
      }
    } catch (err) {
      setBusy(false);
      if (err instanceof AuthFlowError && err.code === "email_not_confirmed") {
        setInfo("Enter the 6-digit code from your email to finish signing in.");
        setMode("confirm");
        setPassword("");
        setConfirm("");
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    }
  }

  async function resend() {
    setBusy(true);
    setError(null);
    try {
      await post("/auth/email/resend", { email, purpose: mode === "reset" ? "recovery" : "signup" });
      setInfo("We sent a new code. It expires in one hour.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a new code.");
    } finally {
      setBusy(false);
    }
  }

  const isStart = mode === "signin" || mode === "signup";
  const submitLabel =
    mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : mode === "confirm" ? "Verify code" : mode === "forgot" ? "Send code" : "Update password";
  const disabled =
    busy ||
    (mode === "signin" && (!email || !password)) ||
    (mode === "signup" && (!email || password.length < 8 || password !== confirm)) ||
    (mode === "confirm" && code.length !== 6) ||
    (mode === "forgot" && !email) ||
    (mode === "reset" && (code.length !== 6 || password.length < 8 || password !== confirm));

  const link = (label: string, onClick: () => void) => (
    <Button variant="ghost" className="w-full" onClick={onClick}>
      {label}
    </Button>
  );

  return (
    <Card className="p-5">
      <Locked value={busy}>
        <div className="space-y-4">
          {/* It was there before anything else on this page. */}
          {error === urlError && <ErrorText>{error}</ErrorText>}
          {isStart && (
            <>
              <a href={`/auth/login?next=${encodeURIComponent(next)}`} className={cx(buttonClass(), "min-h-13 w-full gap-2.5")}>
                <GoogleIcon />
                Continue with Google
              </a>
              <div className="flex items-center gap-3 text-small text-muted">
                <span className="h-0.5 flex-1 bg-rule" />
                or with your email
                <span className="h-0.5 flex-1 bg-rule" />
              </div>
              <Segmented
                options={[
                  { id: "signin", label: "Sign in" },
                  { id: "signup", label: "Create account" },
                ]}
                value={mode}
                onChange={(m) => m !== mode && go(m as AuthMode)}
                className="flex"
              />
            </>
          )}

          <form onSubmit={onSubmit} className="space-y-4">
            {mode === "confirm" && (
              <p className="text-muted">
                Enter the 6-digit code sent to <span className="font-semibold break-words text-fg">{email}</span>.
              </p>
            )}
            {mode === "forgot" && <p className="text-muted">We&apos;ll email a 6-digit code you can use to choose a new password.</p>}
            {mode === "reset" && (
              <p className="text-muted">
                Enter the code sent to <span className="font-semibold break-words text-fg">{email}</span>, then choose a new password.
              </p>
            )}

            {(mode === "signin" || mode === "signup" || mode === "forgot") && (
              <Field label="Email">
                <Input type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </Field>
            )}
            {(mode === "signin" || mode === "signup") && (
              <Field label="Password" hint={mode === "signup" ? "At least 8 characters." : undefined}>
                <Input
                  type="password"
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </Field>
            )}
            {mode === "signup" && (
              <Field label="Confirm password">
                <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
              </Field>
            )}
            {(mode === "confirm" || mode === "reset") && (
              <Field label="Confirmation code">
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="text-center tracking-[0.4em]"
                  placeholder="000000"
                  required
                />
              </Field>
            )}
            {mode === "reset" && (
              <>
                <Field label="New password" hint="At least 8 characters.">
                  <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                </Field>
                <Field label="Confirm new password">
                  <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
                </Field>
              </>
            )}

            {info && <Notice role="status">{info}</Notice>}
            <ErrorText>
              {(mode === "signup" || mode === "reset") && confirm.length > 0 && password !== confirm ? "Those passwords don't match." : error !== urlError && error}
            </ErrorText>
            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={disabled}>
              {busy ? "Please wait…" : submitLabel}
            </Button>
          </form>

          <div className="-mb-2">
            {mode === "signin" && link("Forgot password?", () => go("forgot"))}
            {(mode === "confirm" || mode === "reset") && link("Resend code", resend)}
            {!isStart && link("Back to sign in", () => go("signin"))}
          </div>
        </div>
      </Locked>
    </Card>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.3-.4-3.5z"
      />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.3-.4-3.5z" />
    </svg>
  );
}
