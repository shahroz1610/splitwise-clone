import { describe, expect, test } from "bun:test";
import { emailedCode } from "../../scripts/mailbox";
import { BASE_URL } from "../support/app";
import { Client } from "../support/client";
import { createAccount, newGroup, newUser, PASSWORD, stack, User, uniqueEmail } from "../support/fixtures";

interface Session {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

/** The session as Supabase keeps it in the browser's cookie. */
function readSession(user: Client) {
  const [cookie, value] = [...user.cookies].find(([name]) => name.includes("auth-token"))!;
  return { cookie, data: JSON.parse(Buffer.from(value.replace("base64-", ""), "base64url").toString()) as Session };
}
function writeSession(user: Client, cookie: string, session: Session) {
  user.cookies.set(cookie, `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`);
}

/** Ask the Auth server itself for a new session, as someone who copied the refresh token would. */
async function refresh(session: Session) {
  const res = await fetch(`${stack.apiUrl}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: stack.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  });
  return { status: res.status, data: await res.json() };
}

describe("email", () => {
  test("a new account works once its emailed code is entered, and the invite still opens", async () => {
    const code = await (await newGroup(await newUser("Anna"), { name: "Flat" })).inviteCode();
    const nina = new User("Nina", uniqueEmail("nina"));
    expect(await nina.must("POST", "/auth/email/signup", { email: nina.email, password: PASSWORD, next: `/join/${code}` })).toMatchObject({ status: "confirm" });
    expect((await nina.send("POST", "/auth/email/login", { email: nina.email, password: PASSWORD })).status).toBeGreaterThanOrEqual(400);

    await nina.must("POST", "/auth/email/verify", { email: nina.email, code: await emailedCode(stack, nina.email) });
    expect(await nina.must("POST", "/api/join/check", { code })).toMatchObject({ status: "open", group_name: "Flat" });
  });

  test("a wrong password or a made-up session doesn't get in", async () => {
    const anna = await createAccount("Anna");
    expect((await anna.send("POST", "/auth/email/login", { email: anna.email, password: "wrong-password" })).status).toBeGreaterThanOrEqual(400);
    expect((await anna.send("GET", "/api/groups")).status).toBe(401);

    // Someone else's claims with a signature that doesn't match them.
    await anna.signIn();
    const session = readSession(anna);
    const [header, payload, signature] = session.data.access_token.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as object;
    const forged = Buffer.from(JSON.stringify({ ...claims, email: "someone@else.example" })).toString("base64url");
    const thief = new Client();
    writeSession(thief, session.cookie, { ...session.data, access_token: `${header}.${forged}.${signature}` });
    expect((await thief.send("GET", "/api/groups")).status).toBe(401);
  });

  test("an expired session is renewed on the next request", async () => {
    const anna = await newUser("Anna");
    const old = readSession(anna);
    writeSession(anna, old.cookie, { ...old.data, expires_at: 1 });
    expect((await anna.must("GET", "/api/groups")).viewer.email).toBe(anna.email);
    const renewed = readSession(anna).data;
    expect(renewed.expires_at).toBeGreaterThan(Date.now() / 1000);
    expect(renewed.refresh_token).not.toBe(old.data.refresh_token);
  });

  test("signing out ends the session, also for a copy of it", async () => {
    const anna = await newUser("Anna");
    await anna.must("GET", "/api/groups");
    const copy = readSession(anna).data;
    await anna.must("POST", "/auth/signout");
    expect((await anna.send("GET", "/api/groups")).status).toBe(401);
    // The copied access token can stay valid until it expires, but it can't be renewed.
    expect(await refresh(copy)).toMatchObject({ status: 400, data: { error_code: "refresh_token_not_found" } });
  });
});

// The part of Google sign-in that happens before and after Google. Signing in at Google itself is a manual check.
describe("around Google sign-in", () => {
  const COOKIE = "splitwisely-next";
  const invite = `/join/${"0123456789abcdef".repeat(2)}`;
  const start = (user: Client, next: string) => user.send("GET", `/auth/login?next=${encodeURIComponent(next)}`);

  test("the invite is remembered here, and not sent to the provider", async () => {
    const visitor = new Client();
    const reply = await start(visitor, invite);
    expect(decodeURIComponent(visitor.cookies.get(COOKIE)!)).toBe(invite);
    expect(reply.headers.get("location")).toContain("provider=google");
    expect(reply.headers.get("location")).not.toContain("0123456789abcdef");
  });

  test("cancelling goes back to the invite with the reason", async () => {
    const visitor = new Client();
    await start(visitor, invite);
    const reply = await visitor.send("GET", "/auth/callback?error_description=denied");
    expect(reply.headers.get("location")).toBe(`${BASE_URL}${invite}?auth_error=denied`);
    expect(visitor.cookies.has(COOKIE)).toBe(false);
  });

  test.each(["https://evil.example", "//evil.example", "/\\evil.example", "/join/x"])("never sends anyone to %s", async (evil) => {
    const visitor = new Client();
    await start(visitor, evil);
    expect((await visitor.send("GET", "/auth/callback")).headers.get("location")).toStartWith(`${BASE_URL}/?auth_error`);
    visitor.cookies.set(COOKIE, encodeURIComponent(evil));
    expect((await visitor.send("GET", "/auth/callback")).headers.get("location")).toStartWith(`${BASE_URL}/?auth_error`);
  });
});
