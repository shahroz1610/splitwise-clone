/** Builds the app, starts it against the local Supabase stack, and runs `api`, `browser` or both suites on it. */
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateVAPIDKeys } from "web-push";
import { appEnv, type LocalStack, main, parseStack, ROOT, SetupError, STACK_ENV, statusJson } from "../scripts/local-stack";
import { BASE_URL, PORT, PUSH_URL } from "./support/app";
import { startFakePush } from "./support/fake-push";

const OUTPUT = join(ROOT, "e2e/.output");
const SERVER_LOG = join(OUTPUT, "server.log");

const SUITES: Record<string, { command: string[] }> = {
  // Each file in its own process, and the tests in it side by side: they mostly wait for the server.
  api: { command: ["bun", "--config=e2e/bunfig.toml", "test", "--timeout=30000", "--parallel=4", "--concurrent", "--max-concurrency=4", "./e2e/api"] },
  // Playwright's runner only supports Node. The app it tests still runs on Bun.
  browser: { command: [join(ROOT, "node_modules/.bin/playwright"), "test", "--config=e2e/playwright.config.ts"] },
};

async function exec(command: string[], env: Record<string, string | undefined>, log?: string) {
  const out = log ? openSync(log, "w") : "inherit";
  return Bun.spawn(command, { cwd: ROOT, env, stdin: "ignore", stdout: out, stderr: out }).exited;
}

/** The stack can be up but unusable, for example after switching to a branch with other migrations. */
async function checkSchema(stack: LocalStack) {
  const res = await fetch(`${stack.apiUrl}/rest/v1/push_subscriptions?select=session_id&limit=1`, {
    headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}` },
  }).catch(() => null);
  if (!res?.ok)
    throw new SetupError(
      "The local database isn't ready or doesn't have the current schema. Try `bun run db:stop`, `bun run db:start`, then `bun run db:reset` (this deletes local data).",
    );
}

async function startApp(env: Record<string, string | undefined>) {
  const taken = await fetch(BASE_URL).then(
    () => true,
    () => false,
  );
  if (taken) throw new SetupError(`Something is already using ${BASE_URL}, where the tests run the app. Stop it and try again.`);

  const buildLog = join(OUTPUT, "build.log");
  if ((await exec(["bun", "--bun", "next", "build"], env, buildLog)) !== 0) {
    console.error(readFileSync(buildLog, "utf8"));
    throw new SetupError("The app didn't build. The output is above.");
  }

  const log = openSync(SERVER_LOG, "w");
  const server = Bun.spawn(["bun", "--bun", "next", "start", "-p", String(PORT)], { cwd: ROOT, env, stdin: "ignore", stdout: log, stderr: log });
  const deadline = Date.now() + 30_000;
  // 401 is the healthy answer when signed out. It means the app is up and has its Supabase settings.
  while (
    (await fetch(`${BASE_URL}/api/groups`).then(
      (r) => r.status,
      () => 0,
    )) !== 401
  ) {
    if (server.exitCode !== null || Date.now() > deadline) {
      server.kill();
      console.error(readFileSync(SERVER_LOG, "utf8"));
      throw new SetupError("The app didn't start. Its output is above.");
    }
    await Bun.sleep(100);
  }
  return server;
}

await main(async () => {
  const [choice = "", ...args] = process.argv.slice(2);
  const names = choice === "all" ? Object.keys(SUITES) : [choice];
  if (!names.every((n) => n in SUITES)) throw new SetupError("Usage: bun e2e/run.ts <api | browser | all> [arguments for the test runner]");

  const status = await statusJson();
  const stack = parseStack(status);
  await checkSchema(stack);
  mkdirSync(OUTPUT, { recursive: true });

  const push = startFakePush();
  // New ones each time. The app only sends to PUSH_TEST_ORIGIN while its database is local, see src/lib/server/push-address.ts.
  const { publicKey, privateKey } = generateVAPIDKeys();
  const server = await startApp({
    ...appEnv(stack),
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_SUBJECT: "mailto:nobody@example.com",
    PUSH_TEST_ORIGIN: PUSH_URL,
  });
  const stop = () => {
    server.kill();
    process.exit(130);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const failed: string[] = [];
  try {
    for (const name of names) {
      const started = performance.now();
      const code = await exec([...SUITES[name].command, ...args], { ...process.env, [STACK_ENV]: status });
      if (code !== 0) failed.push(name);
      console.log(`\n${name} tests ${code === 0 ? "passed" : "FAILED"} in ${((performance.now() - started) / 1000).toFixed(1)}s\n`);
    }
  } finally {
    server.kill();
    await server.exited;
    await push.stop(true);
  }
  if (failed.length) console.log(`What the app printed: ${SERVER_LOG}`);
  return failed.length ? 1 : 0;
});
