import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appEnv, assertLocal, parseStack, ROOT, STACK_ENV } from "./local-stack";

const LOCAL = {
  API_URL: "http://127.0.0.1:54321",
  DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  MAILPIT_URL: "http://127.0.0.1:54324",
  ANON_KEY: "local-anon",
  SERVICE_ROLE_KEY: "local-service",
};

/** Stands in for a hosted project and counts who calls. 0.0.0.0 reaches this computer but isn't a loopback address. */
let calls = 0;
let hosted: ReturnType<typeof Bun.serve>;
let hostedUrl: string;
let dir: string;

beforeAll(() => {
  hosted = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch: () => {
      calls++;
      return new Response("{}");
    },
  });
  hostedUrl = `http://0.0.0.0:${hosted.port}`;
  dir = mkdtempSync(join(tmpdir(), "splitwisely-env-"));
  writeFileSync(join(dir, ".env.local"), `SUPABASE_URL=${hostedUrl}\nSUPABASE_ANON_KEY=hosted\nSUPABASE_SERVICE_ROLE_KEY=hosted\nGROUP_PASSCODE=hosted\nOPENROUTER_API_KEY=real\n`);
});
afterAll(async () => {
  await hosted.stop(true);
  rmSync(dir, { recursive: true });
});

test("accepts only loopback addresses", () => {
  for (const url of ["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321", LOCAL.DB_URL]) expect(assertLocal(url, "URL")).toBe(url);
  for (const url of [
    "https://abcdefgh.supabase.co",
    "postgresql://postgres:x@db.abcdefgh.supabase.co:5432/postgres",
    "https://localhost.evil.example",
    "https://127.0.0.1.evil.example",
    "https://127.0.0.1@evil.example",
    "http://192.168.1.20:54321",
    "http://0.0.0.0:54321",
    "not a url",
    "",
    undefined,
  ]) {
    expect(() => assertLocal(url, "URL"), String(url)).toThrow("Refusing to run");
  }
});

test.each(["API_URL", "DB_URL", "MAILPIT_URL"])("one hosted address is enough to refuse: %s", (key) => {
  expect(parseStack(JSON.stringify(LOCAL)).apiUrl).toBe(LOCAL.API_URL);
  expect(() => parseStack(JSON.stringify({ ...LOCAL, [key]: "https://abcdefgh.supabase.co" }))).toThrow('"abcdefgh.supabase.co"');
});

test.each(["scripts/db.ts seed", "scripts/db.ts reset", "scripts/db.ts dev", "e2e/support/fixtures.ts"])("%s stops before contacting a hosted project", async (command) => {
  const status = JSON.stringify({ ...LOCAL, API_URL: hostedUrl, DB_URL: hostedUrl.replace("http", "postgresql") });
  const run = Bun.spawn(["bun", ...command.split(" ")], { cwd: ROOT, env: { ...process.env, [STACK_ENV]: status }, stdout: "pipe", stderr: "pipe" });
  expect(await run.exited).toBe(1);
  expect(await new Response(run.stderr).text()).toContain('is on "0.0.0.0", not on this computer');
  expect(calls).toBe(0);
});

/** What the app would see for SUPABASE_URL when started in a folder whose .env.local points at a hosted project. */
async function supabaseUrlSeenIn(folder: string, env: Record<string, string | undefined>) {
  const nextEnv = Bun.resolveSync("@next/env", join(ROOT, "node_modules/next"));
  const code = `require(${JSON.stringify(nextEnv)}).loadEnvConfig(process.cwd()); console.log(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.OPENROUTER_API_KEY || "no key")`;
  const run = Bun.spawn(["bun", "-e", code], { cwd: folder, env: { ...env, NODE_ENV: "production" }, stdout: "pipe" });
  return (await new Response(run.stdout).text()).trim();
}

test("a .env.local for a hosted project loses to the local stack", async () => {
  const inherited = { ...process.env, SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined, OPENROUTER_API_KEY: undefined };
  // Without our settings it is picked up, so this really is the file that would be read.
  expect(await supabaseUrlSeenIn(dir, inherited)).toBe(`${hostedUrl} hosted real`);
  expect(await supabaseUrlSeenIn(dir, appEnv(parseStack(JSON.stringify(LOCAL))))).toBe(`${LOCAL.API_URL} ${LOCAL.SERVICE_ROLE_KEY} no key`);
  expect(calls).toBe(0);
});
