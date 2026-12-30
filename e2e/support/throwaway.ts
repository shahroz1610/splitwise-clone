import { SQL } from "bun";
import { assertLocal, SetupError } from "../../scripts/local-stack";
import { sql } from "./database";
import { stack } from "./fixtures";

const PREFIX = "migration_test_";

async function docker(args: string[], stdin?: string) {
  const child = Bun.spawn(["docker", ...args], { stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new SetupError(`\`docker ${args.join(" ").slice(0, 80)}\` failed: ${err.slice(0, 1000)}`);
  return out;
}

/** Drop what runs that were cut short left behind. Runs that are still going have their lock, whether their databases are in use or not. */
async function dropLeftovers(owner: SQL) {
  const found = await owner`select datname, split_part(datname, '_', 3) as run from pg_database where starts_with(datname, ${PREFIX})`;
  for (const { datname, run } of found) {
    const [{ mine }] = await owner`select pg_try_advisory_lock(hashtext(${PREFIX + run})) as mine`;
    if (!mine) continue;
    await owner`drop database if exists ${owner(datname)} with (force)`;
    await owner`select pg_advisory_unlock(hashtext(${PREFIX + run}))`;
  }
}

/**
 * Make databases that look like a new Supabase project, next to the one the app uses: the parts Supabase provides are copied from that one,
 * and `public` is empty. `run` gets a function that makes one, one that
 * connects to one of them once more, for doing several things at once, and one that changes something of what Supabase provides. They're all gone when it's done.
 */
export async function withEmptyProjects<T>(
  run: (create: () => Promise<SQL>, connectAgain: (db: SQL) => SQL, asAdmin: (db: SQL, statements: string) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  const url = new URL(assertLocal(stack.dbUrl, "database URL"));
  const container = (await docker(["ps", "--quiet", "--filter", `publish=${url.port}`])).trim();
  if (!/^\w+$/.test(container)) throw new SetupError(`Could not find the container of the local database on port ${url.port}.`);

  const id = crypto.randomUUID().slice(0, 8);
  // Held for as long as this runs, and let go of by Postgres if it's cut short: the databases of a run belong to whoever has its lock.
  const owner = new SQL(url.href, { max: 1 });
  await owner`select pg_advisory_lock(hashtext(${PREFIX + id}))`;
  /** As the only role that may change what belongs to Supabase. */
  const runAsAdmin = (name: string, statements: string) => docker(["exec", "-i", container, "psql", "-U", "supabase_admin", "-d", name, "-q", "-v", "ON_ERROR_STOP=1"], statements);
  const names: string[] = [];
  const connections = new Map<SQL, string>();
  /** Same as the one the app uses, but for the name of the database. */
  const connect = (name: string) => new SQL(Object.assign(new URL(url), { pathname: `/${name}` }).href, { max: 1 });
  const createFrom = async (template: string) => {
    const name = `${PREFIX}${id}_${names.length}`;
    await sql`create database ${sql(name)} template ${sql(template)}`;
    names.push(name);
    await sql`alter database ${sql(name)} set search_path to "$user", public, extensions`;
    return name;
  };
  try {
    await dropLeftovers(owner);
    const base = await createFrom("template0");
    const provided = await docker([
      "exec",
      container,
      "pg_dump",
      "-U",
      "postgres",
      "--schema-only",
      "-n",
      "auth",
      "-n",
      "storage",
      "-n",
      "extensions",
      "-n",
      "realtime",
      // One for each day. Without any, nothing can be sent, as in a project where Realtime is off.
      "-T",
      "realtime.messages_*",
      "-e",
      "pgcrypto",
      "postgres",
    ]);
    // The policy for listening is from the app's own schema.
    await runAsAdmin(base, provided.replace(/^CREATE POLICY [^;]*;$/gm, ""));
    const setup = connect(base);
    // Projects differ in what the API roles get on new tables. With everything, a forgotten `revoke` shows.
    await setup`grant usage on schema public to anon, authenticated, service_role`;
    for (const what of ["tables", "sequences", "functions"]) {
      await setup.unsafe(`alter default privileges in schema public grant all on ${what} to anon, authenticated, service_role`);
    }
    await setup.close();
    const open = (name: string) => {
      const db = connect(name);
      connections.set(db, name);
      return db;
    };
    return await run(
      async () => open(await createFrom(base)),
      (db) => open(connections.get(db)!),
      (db, statements) => runAsAdmin(connections.get(db)!, statements),
    );
  } finally {
    for (const db of connections.keys()) await db.close();
    for (const name of names) await sql`drop database if exists ${sql(name)} with (force)`;
    await owner.close();
  }
}
