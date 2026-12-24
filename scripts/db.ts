/** The local database: `bun run db:start`, `db:stop`, `db:reset`, `db:seed`, and `dev:local` to run the app on it. */
import { createClient } from "@supabase/supabase-js";
import { authAdmin } from "./auth-admin";
import { appEnv, cliEnv, main, ROOT, readStack, requireDocker, SetupError, SUPABASE_BIN } from "./local-stack";
import { PASSWORD, seed, USERS } from "./seed";

async function sh(command: string[], env: Record<string, string | undefined> = cliEnv) {
  const code = await Bun.spawn(command, { cwd: ROOT, env, stdio: ["inherit", "inherit", "inherit"] }).exited;
  if (code !== 0) throw new SetupError(`\`${command.map((c) => c.replace(`${ROOT}/`, "")).join(" ")}\` failed (exit code ${code}).`);
}

async function seedAndReport() {
  const added = await seed(await readStack());
  console.log(added.length ? `Seeded: ${added.join(", ")}.` : "Already seeded, nothing to add.");
  console.log(`Sign in as ${USERS.map((u) => u.email).join(", ")} with the password "${PASSWORD}".`);
}

const commands: Record<string, () => Promise<void>> = {
  async start() {
    await requireDocker();
    // The CLI prints the local keys when it's done; nobody needs them, so leave them out of the terminal.
    const cli = Bun.spawn([SUPABASE_BIN, "start"], { cwd: ROOT, env: cliEnv, stdio: ["ignore", "ignore", "inherit"] });
    if ((await cli.exited) !== 0) throw new SetupError("Could not start the local Supabase stack. The reason is above.");
    const stack = await readStack();
    await authAdmin(stack).waitForEmailCodes();
    console.log(`Local Supabase is running. Emails it sends show up at ${stack.mailUrl}.`);
  },
  async stop() {
    await requireDocker();
    await sh([SUPABASE_BIN, "stop"]);
  },
  async reset() {
    const stack = await readStack();
    // Resetting the database only forgets about stored files. There's no bucket yet the first time, which is fine.
    await createClient(stack.apiUrl, stack.serviceRoleKey).storage.emptyBucket("receipts");
    await sh([SUPABASE_BIN, "db", "reset", "--local"]);
    await authAdmin(stack).waitForEmailCodes();
    await seedAndReport();
  },
  seed: seedAndReport,
  async dev() {
    await sh(["bun", "--bun", "next", "dev", ...process.argv.slice(3)], appEnv(await readStack()));
  },
};

await main(async () => {
  const command = commands[process.argv[2] ?? ""];
  if (!command) throw new SetupError(`Usage: bun scripts/db.ts <${Object.keys(commands).join(" | ")}>`);
  await command();
});
