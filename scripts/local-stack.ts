import { execFile } from "node:child_process";
import { join } from "node:path";
import { LOOPBACK } from "../src/lib/loopback";

/** Connection details of the local Supabase stack. Only `parseStack` makes one, so holding one means it's local. */
export interface LocalStack {
  apiUrl: string;
  dbUrl: string;
  mailUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  readonly checked: unique symbol;
}

/** Passcode for creating a first group, locally. */
export const LOCAL_PASSCODE = "letmein";
/** For calling /api/cron/daily, locally. */
export const LOCAL_CRON_SECRET = "local-cron-secret";

export const ROOT = join(__dirname, "..");
export const SUPABASE_BIN = join(ROOT, "node_modules/.bin/supabase");

/** What the seed, reset and tests hand to their child processes, so the CLI is only asked once. */
export const STACK_ENV = "SPLITWISELY_LOCAL_STACK";

/** Something the developer can fix, shown without a stack trace. */
export class SetupError extends Error {}

/**
 * The one check that keeps the seed, the reset and the tests away from a hosted project.
 * Everything that touches a database gets its address through here.
 */
export function assertLocal(url: unknown, what: string): string {
  let host: string | null = null;
  try {
    host = new URL(String(url)).hostname;
  } catch {}
  if (typeof url !== "string" || !host || !LOOPBACK.test(host)) {
    throw new SetupError(`Refusing to run: the ${what} is ${host ? `on "${host}"` : "missing or invalid"}, not on this computer.`);
  }
  return url;
}

/** Read the output of `supabase status -o json`. Throws unless every address in it is a loopback one. */
export function parseStack(json: string): LocalStack {
  let status: Record<string, unknown>;
  try {
    status = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new SetupError("Could not read the local Supabase status. Try `bun run db:stop`, then `bun run db:start`.");
  }
  return {
    apiUrl: assertLocal(status.API_URL, "Supabase URL"),
    dbUrl: assertLocal(status.DB_URL, "database URL"),
    mailUrl: assertLocal(status.MAILPIT_URL, "test mailbox URL"),
    anonKey: String(status.ANON_KEY),
    serviceRoleKey: String(status.SERVICE_ROLE_KEY),
  } as LocalStack;
}

/**
 * The running local stack. Its addresses and keys come from the Supabase CLI (or from a parent process that asked it),
 * never from SUPABASE_URL or .env.local, which may point at the real project.
 */
export async function readStack(): Promise<LocalStack> {
  return parseStack(process.env[STACK_ENV] ?? (await statusJson()));
}

/** Raw status, to pass on in `STACK_ENV`. */
export async function statusJson(): Promise<string> {
  await requireDocker();
  try {
    return await run(SUPABASE_BIN, ["status", "-o", "json"]);
  } catch {
    throw new SetupError("The local Supabase stack isn't running. Start it with `bun run db:start`.");
  }
}

export async function requireDocker() {
  try {
    await run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  } catch {
    throw new SetupError("Docker isn't running. Start Docker, then try again.");
  }
}

/** Environment for running the app against the local stack. Set explicitly, because these win over any .env file. */
export function appEnv(stack: LocalStack) {
  return {
    ...process.env,
    SUPABASE_URL: stack.apiUrl,
    SUPABASE_ANON_KEY: stack.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: stack.serviceRoleKey,
    GROUP_PASSCODE: LOCAL_PASSCODE,
    CRON_SECRET: LOCAL_CRON_SECRET,
    // It costs money, so not the one in .env.local.
    OPENROUTER_API_KEY: "",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

/** For the Supabase CLI: no usage reporting. */
export const cliEnv = { ...process.env, DO_NOT_TRACK: "1" };

function run(command: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(command, args, { cwd: ROOT, env: cliEnv }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

/** Run a command-line entry point, printing setup problems as one plain line. */
export async function main(action: () => Promise<number> | Promise<void>) {
  try {
    process.exit((await action()) ?? 0);
  } catch (err) {
    console.error(err instanceof SetupError ? `\n${err.message}\n` : err);
    process.exit(1);
  }
}
