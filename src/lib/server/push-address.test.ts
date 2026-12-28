import { describe, expect, test } from "bun:test";
import { createECDH } from "node:crypto";
import { arePushKeys, isPushEndpoint } from "./push-address";

describe("where messages may be sent", () => {
  const allowed = (url: unknown, env = {}) => isPushEndpoint(url, env);

  test.each([
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://fcm.googleapis.com/wp/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
    "https://web.push.apple.com/QOabc",
    "https://wns2-by3p.notify.windows.com/w/?token=BQYA",
  ])("%s", (url) => expect(allowed(url)).toBe(true));

  test.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/x",
    "https://user:pass@fcm.googleapis.com/x",
    "https://fcm.googleapis.com.evil.example/x",
    "https://evil.example/fcm.googleapis.com",
    "https://evilpush.apple.com.example/x",
    "https://notpush.apple.com/x",
    "https://evil.example#.push.apple.com",
    "https://evil.example\\.push.apple.com/x",
    "https://storage.googleapis.com/x",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "http://169.254.169.254/latest/meta-data",
    "https://[::1]/x",
    "file:///etc/passwd",
    "HTTPS://FCM.googleapis.com/x",
    " https://fcm.googleapis.com/x",
    "https://fcm.googleapis.com/a/../b",
    `https://fcm.googleapis.com/${"x".repeat(2000)}`,
    "",
    "fcm.googleapis.com",
    null,
    5,
    {},
  ])("not %s", (url) => expect(allowed(url)).toBe(false));

  test("the fake one of the tests only counts while the database is local too", () => {
    const url = "http://localhost:3101/ok/1";
    const test = { PUSH_TEST_ORIGIN: "http://localhost:3101", SUPABASE_URL: "http://127.0.0.1:54321" };
    expect(allowed(url, test)).toBe(true);
    expect(allowed("http://localhost:3102/ok/1", test)).toBe(false);
    for (const SUPABASE_URL of ["https://abc.supabase.co", "https://localhost.evil.example", "", undefined]) expect(allowed(url, { ...test, SUPABASE_URL })).toBe(false);
    expect(allowed("https://evil.example/x", { ...test, PUSH_TEST_ORIGIN: "https://evil.example" })).toBe(false);
    expect(allowed(url, { SUPABASE_URL: test.SUPABASE_URL })).toBe(false);
  });
});

test("only keys that messages can be encrypted with", () => {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const [key, auth] = [own.getPublicKey("base64url"), Buffer.alloc(16, 1).toString("base64url")];
  expect(arePushKeys(key, auth)).toBe(true);
  const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url");
  for (const [k, a] of [
    [offCurve, auth],
    [key.slice(4), auth],
    [key, "AAAA"],
    [`${key}=`, auth],
    [null, auth],
    [key, undefined],
    ["", ""],
  ])
    expect(arePushKeys(k, a)).toBe(false);
});
