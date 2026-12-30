// Starts a throwaway local Postgres with the repository migrations applied.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

function bin(name) {
  const dirs = [process.env.PG_BIN, "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "/usr/lib/postgresql/17/bin", "/usr/lib/postgresql/16/bin"];
  const dir = dirs.find((d) => d && existsSync(join(d, "postgres")));
  return dir ? join(dir, name) : name;
}

export async function startDatabase() {
  const dir = mkdtempSync(join(tmpdir(), "tcpg-"));
  const port = 55000 + Math.floor(Math.random() * 5000);
  execFileSync(bin("initdb"), ["-D", dir, "-U", "postgres", "-A", "trust"], { stdio: "ignore" });
  execFileSync(bin("pg_ctl"), ["-D", dir, "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, "-l", join(dir, "log"), "-w", "start"], { stdio: "ignore" });
  const pool = new pg.Pool({ host: "127.0.0.1", port, user: "postgres", database: "postgres", max: 20 });
  const stop = async () => {
    await pool.end();
    execFileSync(bin("pg_ctl"), ["-D", dir, "-m", "immediate", "stop"], { stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await pool.query(`create role anon; create role authenticated; create role service_role bypassrls;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
      alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`);
    const folder = new URL("../supabase/migrations/", import.meta.url);
    for (const file of readdirSync(folder).filter((f) => /^\d.*\.sql$/.test(f)).sort()) {
      await pool.query(readFileSync(new URL(file, folder), "utf8"));
    }
  } catch (error) {
    await stop();
    throw error;
  }
  const rpc = async (name, args = {}) => {
    const keys = Object.keys(args);
    const list = keys.map((key, i) => `${key} => $${i + 1}`).join(", ");
    const values = keys.map((key) => (args[key] !== null && typeof args[key] === "object" ? JSON.stringify(args[key]) : args[key]));
    const client = await pool.connect();
    try {
      await client.query("set role service_role");
      const { rows } = await client.query(`select public.ticketing_${name}(${list}) as r`, values);
      return rows[0].r;
    } finally {
      await client.query("reset role").catch(() => {});
      client.release();
    }
  };
  return { pool, rpc, stop, sql: async (text, values) => (await pool.query(text, values)).rows };
}
