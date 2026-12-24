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

/**
 * Make databases that look like a new Supabase project, next to the one the app uses: the parts Supabase provides are copied from that one,
 * and `public` is empty. `run` gets a function that makes one. They're all gone when it's done.
 */
export async function withEmptyProjects<T>(run: (create: () => Promise<SQL>) => Promise<T>): Promise<T> {
  // Left behind if a run was cut short. One that's in use belongs to another run.
  const leftovers = await sql`
    select datname from pg_database d where starts_with(datname, ${PREFIX}) and not exists (select 1 from pg_stat_activity a where a.datname = d.datname)`;
  for (const { datname } of leftovers) await sql`drop database if exists ${sql(datname)}`;

  const url = new URL(assertLocal(stack.dbUrl, "database URL"));
  const container = (await docker(["ps", "--quiet", "--filter", `publish=${url.port}`])).trim();
  if (!/^\w+$/.test(container)) throw new SetupError(`Could not find the container of the local database on port ${url.port}.`);

  const id = crypto.randomUUID().slice(0, 8);
  const names: string[] = [];
  const connections: SQL[] = [];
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
      "-e",
      "pgcrypto",
      "postgres",
    ]);
    await docker(["exec", "-i", container, "psql", "-U", "supabase_admin", "-d", base, "-q", "-v", "ON_ERROR_STOP=1"], provided);
    const setup = connect(base);
    // Projects differ in what the API roles get on new tables. With everything, a forgotten `revoke` shows.
    await setup`grant usage on schema public to anon, authenticated, service_role`;
    for (const what of ["tables", "sequences", "functions"]) {
      await setup.unsafe(`alter default privileges in schema public grant all on ${what} to anon, authenticated, service_role`);
    }
    await setup.close();
    return await run(async () => {
      const db = connect(await createFrom(base));
      connections.push(db);
      return db;
    });
  } finally {
    for (const db of connections) await db.close();
    for (const name of names) await sql`drop database if exists ${sql(name)} with (force)`;
  }
}
