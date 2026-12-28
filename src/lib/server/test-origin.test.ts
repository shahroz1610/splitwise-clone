import { expect, test } from "bun:test";
import { testOrigin } from "./test-origin";

test("a stand-in is only used while the database is on this computer, and only if it's there too", () => {
  const origin = (SUPABASE_URL?: string, OPENROUTER_TEST_ORIGIN?: string) => testOrigin("OPENROUTER_TEST_ORIGIN", { SUPABASE_URL, OPENROUTER_TEST_ORIGIN });
  const [local, fake] = ["http://127.0.0.1:54321", "http://localhost:3102"];
  expect(origin(local, `${fake}/x`)).toBe(fake);
  for (const [supabase, stand] of [
    ["https://abcdefgh.supabase.co", fake],
    ["https://localhost.evil.example", fake],
    [undefined, fake],
    [local, "https://evil.example"],
    [local, "http://127.0.0.1.evil.example"],
    [local, "http://169.254.169.254"],
    [local, "not a url"],
    [local, ""],
    [local, undefined],
  ])
    expect(origin(supabase, stand), `${supabase} ${stand}`).toBeNull();
});
