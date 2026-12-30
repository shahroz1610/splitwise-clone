/** Builds the app, starts it against the local Supabase stack, and runs `api`, `browser` or both suites on it. */
import { cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { generateVAPIDKeys } from "web-push";
import { appEnv, type LocalStack, main, parseStack, ROOT, SetupError, STACK_ENV, statusJson } from "../scripts/local-stack";
import { BASE_URL, OPENROUTER_KEY, OPENROUTER_URL, PORT, PORT_WITHOUT_KEY, PUSH_URL, RATES_URL, URL_WITHOUT_KEY } from "./support/app";
import { startFakeOpenRouter } from "./support/fake-openrouter";
import { startFakePush } from "./support/fake-push";
import { startFakeRates } from "./support/fake-rates";

const OUTPUT = join(ROOT, "e2e/.output");
const SERVER_LOG = join(OUTPUT, "server.log");
/** Where Playwright leaves the traces and screenshots of what failed, see its configuration. */
const TRACES = join(OUTPUT, "browser");
const NEXT = join(ROOT, "node_modules/next/dist/bin/next");
/** Has the app print what it was asked for, and how it answered. */
const LOG_REQUESTS = join(ROOT, "e2e/support/log-requests.ts");

/** How many runs that failed to keep something of. The next run would overwrite it. */
const KEEP_FAILED = 5;

/**
 * Longer than any run. By default the app closes a connection that wasn't used for 5 seconds, and when a test sends something on it
 * at that very moment, that fails with ECONNRESET. Even the first request of a file can: its process may have run another one before.
 */
const KEEP_ALIVE_MS = 60 * 60 * 1000;

const SUITES: Record<string, { command: string[] }> = {
  // The files share four processes, and the tests in each run side by side: they mostly wait for the server.
  api: { command: ["bun", "--config=e2e/bunfig.toml", "test", "--timeout=30000", "--parallel=4", "--concurrent", "--max-concurrency=4", "./e2e/api"] },
  // Playwright's runner only supports Node. The app it tests still runs on Bun.
  browser: { command: [join(ROOT, "node_modules/.bin/playwright"), "test", "--config=e2e/playwright.config.ts"] },
};

async function exec(command: string[], env: Record<string, string | undefined>, log?: string) {
  const out = log ? openSync(log, "w") : "inherit";
  return Bun.spawn(command, { cwd: ROOT, env, stdin: "ignore", stdout: out, stderr: out }).exited;
}

/**
 * The stack can be up but unusable, for example after switching to a branch with other migrations. This also gives back the day's receipt scans and
 * exchange rates, which would run out after a few runs.
 */
async function checkSchema(stack: LocalStack) {
  const ask = (path: string, method = "GET") =>
    fetch(`${stack.apiUrl}/rest/v1/${path}`, { method, headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}` } }).catch(() => null);
  // The last migration added the function.
  if (!(await ask("scans?count=gt.0", "DELETE"))?.ok || !(await ask("rate_lookups?count=gt.0", "DELETE"))?.ok || !(await ask("rpc/may_listen?p_topic=x"))?.ok)
    throw new SetupError(
      "The local database isn't ready or doesn't have the current schema. Try `bun run db:stop`, `bun run db:start`, then `bun run db:reset` (this deletes local data).",
    );
  // It was off in supabase/config.toml before there were live updates, and a stack that was started then doesn't have it.
  const realtime = await fetch(`${stack.apiUrl}/realtime/v1/api/ping`, { headers: { apikey: stack.anonKey } }).catch(() => null);
  if (!realtime?.ok) throw new SetupError("Realtime isn't running in the local stack. Try `bun run db:stop`, then `bun run db:start` (this keeps local data).");
}

/** Set something of a run that failed aside, and return where it is. Only the last few stay. */
function keep(path: string, name: string, extension = "") {
  const kept = `${name}-failed-${new Date().toISOString().replace(/[:.]/g, "-")}${extension}`;
  cpSync(path, join(OUTPUT, kept), { recursive: true });
  const all = readdirSync(OUTPUT).filter((other) => other.startsWith(`${name}-failed-`));
  for (const old of all.toSorted().slice(0, -KEEP_FAILED)) rmSync(join(OUTPUT, old), { recursive: true });
  return join(OUTPUT, kept);
}

async function buildApp(env: Record<string, string | undefined>) {
  const buildLog = join(OUTPUT, "build.log");
  if ((await exec(["bun", "--bun", "next", "build"], env, buildLog)) !== 0) {
    console.error(readFileSync(buildLog, "utf8"));
    throw new SetupError("The app didn't build. The output is above.");
  }
}

async function startApp(env: Record<string, string | undefined>, port: number, url: string, logFile: string) {
  const log = openSync(logFile, "w");
  const server = Bun.spawn(["bun", "--bun", "--preload", LOG_REQUESTS, NEXT, "start", "-p", String(port), "--keepAliveTimeout", String(KEEP_ALIVE_MS)], {
    cwd: ROOT,
    env,
    stdin: "ignore",
    stdout: log,
    stderr: log,
  });
  const deadline = Date.now() + 30_000;
  // 401 is the healthy answer when signed out. It means the app is up and has its Supabase settings.
  while (
    (await fetch(`${url}/api/groups`).then(
      (r) => r.status,
      () => 0,
    )) !== 401
  ) {
    if (server.exitCode !== null || Date.now() > deadline) {
      server.kill();
      console.error(readFileSync(logFile, "utf8"));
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

  for (const url of [BASE_URL, URL_WITHOUT_KEY]) {
    const taken = await fetch(url).then(
      () => true,
      () => false,
    );
    if (taken) throw new SetupError(`Something is already using ${url}, where the tests run the app. Stop it and try again.`);
  }

  const push = startFakePush();
  const openRouter = startFakeOpenRouter();
  const rates = startFakeRates();
  // New ones each time. The app only uses the …_TEST_ORIGIN ones while its database is local, see src/lib/server/test-origin.ts.
  const { publicKey, privateKey } = generateVAPIDKeys();
  const env = {
    ...appEnv(stack),
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_SUBJECT: "mailto:nobody@example.com",
    PUSH_TEST_ORIGIN: PUSH_URL,
    OPENROUTER_TEST_ORIGIN: OPENROUTER_URL,
    RATES_TEST_ORIGIN: RATES_URL,
  };
  await buildApp(env);
  const starting = await Promise.allSettled([
    startApp({ ...env, OPENROUTER_API_KEY: OPENROUTER_KEY }, PORT, BASE_URL, SERVER_LOG),
    startApp(env, PORT_WITHOUT_KEY, URL_WITHOUT_KEY, join(OUTPUT, "server-without-key.log")),
  ]);
  const servers = starting.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  const broken = starting.find((s) => s.status === "rejected");
  if (broken) {
    for (const server of servers) server.kill();
    throw broken.reason;
  }
  const stop = () => {
    for (const server of servers) server.kill();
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
    for (const server of servers) server.kill();
    await Promise.all(servers.map((server) => server.exited));
    await Promise.all([push.stop(true), openRouter.stop(true), rates.stop(true)]);
  }
  if (failed.length) console.log(`What the app printed: ${keep(SERVER_LOG, "server", ".log")}`);
  if (failed.includes("browser") && existsSync(TRACES)) console.log(`Traces and screenshots: ${keep(TRACES, "browser")}`);
  return failed.length ? 1 : 0;
});
