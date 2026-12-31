/**
 * Copies the hosted Supabase project into the stack on leosrv, then compares.
 * Every run empties the target first, so it is right for a trial and for the
 * move itself, and wrong from the moment the app writes to the new stack.
 *
 *   node --env-file=.env infra/supabase/copy-from-cloud.mjs <service uuid>
 *
 * SUPABASE_URL and SUPABASE_SERVICE_KEY are the *old* project. Nothing is
 * written there.
 */
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

const uuid = process.argv[2];
const { SUPABASE_URL: oldUrl, SUPABASE_SERVICE_KEY: oldKey } = process.env;
if (!/^[a-z0-9]{20,30}$/.test(uuid ?? "")) throw new Error("usage: copy-from-cloud.mjs <service uuid>");
if (!oldUrl?.endsWith(".supabase.co")) throw new Error("SUPABASE_URL is not the hosted project");

const PORT = 18000;
const BUCKETS = ["photos", "plans", "tracks", "archives"];
const ssh = (command, input) =>
  execFileSync("ssh", ["leosrv", command], { input, encoding: "utf8", maxBuffer: 1 << 29 });
const sql = (text) =>
  ssh(`docker exec -i db-${uuid} psql -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres`, text).trim();

const tables = sql(
  "select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1",
).split("\n");

/** The rows as the API wrote them: never parsed, so no number can lose a digit. */
async function rawRows(table) {
  const pages = [];
  let count = 0;
  for (;;) {
    const r = await fetch(`${oldUrl}/rest/v1/${table}?select=*&limit=200&offset=${count}`, {
      headers: { apikey: oldKey, Authorization: `Bearer ${oldKey}`, Prefer: "count=exact" },
    });
    if (!r.ok) throw new Error(`${table}: ${r.status} ${await r.text()}`);
    const total = Number(r.headers.get("content-range").split("/")[1]);
    const text = await r.text();
    const n = JSON.parse(text).length;
    if (n > 0) pages.push(text);
    count += n;
    if (count >= total || n === 0) {
      if (count !== total) throw new Error(`${table}: got ${count} of ${total} rows`);
      return { pages, count };
    }
  }
}

console.time("rows");
const rows = await Promise.all(tables.map(async (t) => [t, await rawRows(t)]));
const tag = "$tracktale_copy$";
sql(
  [
    "begin;",
    // chats and trips point at each other, so no order of inserts would do.
    "set local session_replication_role = replica;",
    `truncate ${tables.map((t) => `public.${t}`).join(", ")};`,
    ...rows.flatMap(([t, { pages }]) =>
      pages.map((page) => {
        if (page.includes(tag)) throw new Error(`${t}: quoting tag found in data`);
        return `insert into public.${t} select * from json_populate_recordset(null::public.${t}, ${tag}${page}${tag});`;
      }),
    ),
    "commit;",
    "analyze;",
  ].join("\n"),
);
console.timeEnd("rows");
for (const [t, { count }] of rows) {
  const there = Number(sql(`select count(*) from public.${t}`));
  if (there !== count) throw new Error(`${t}: ${count} rows copied, ${there} arrived`);
  if (count) console.log(`  ${t}: ${count}`);
}

console.time("files");
const newKey = ssh(`docker exec storage-${uuid} printenv SERVICE_KEY`).trim();
const ip = ssh(
  `docker inspect caddy-${uuid} --format '{{(index .NetworkSettings.Networks "coolify").IPAddress}}'`,
).trim();
const tunnel = spawn("ssh", ["-N", "-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${PORT}:${ip}:8000`, "leosrv"], {
  stdio: "inherit",
});
try {
  const client = (url, key) => createClient(url, key, { auth: { persistSession: false } }).storage;
  const from = client(oldUrl, oldKey);
  const to = client(`http://127.0.0.1:${PORT}`, newKey);
  for (let i = 0; (await to.listBuckets()).error; i++) {
    if (i > 20) throw new Error("the new stack does not answer");
    await new Promise((r) => setTimeout(r, 500));
  }

  const list = async (store, bucket, prefix = "") => {
    const files = [];
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await store.from(bucket).list(prefix, { limit: 100, offset });
      if (error) throw error;
      for (const e of data) {
        const path = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.id === null) files.push(...(await list(store, bucket, path)));
        else files.push({ bucket, path, meta: e.metadata });
      }
      if (data.length < 100) return files;
    }
  };
  const eight = async (items, work) => {
    const queue = [...items];
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let item; (item = queue.shift()); ) await work(item);
      }),
    );
  };
  const all = async (store) => (await Promise.all(BUCKETS.map((b) => list(store, b)))).flat();
  const id = (f) => `${f.bucket}/${f.path}`;
  const read = async (store, f) => {
    const { data, error } = await store.from(f.bucket).download(f.path);
    if (error) throw new Error(`${id(f)}: ${error.message}`);
    return Buffer.from(await data.arrayBuffer());
  };
  const hash = (b) => createHash("sha256").update(b).digest("hex");

  const source = await all(from);
  const wanted = new Set(source.map(id));
  for (const f of await all(to)) if (!wanted.has(id(f))) await to.from(f.bucket).remove([f.path]);

  let bytes = 0;
  await eight(source, async (f) => {
    const body = await read(from, f);
    const { error } = await to.from(f.bucket).upload(f.path, body, {
      contentType: f.meta.mimetype,
      cacheControl: /max-age=(\d+)/.exec(f.meta.cacheControl ?? "")?.[1] ?? "3600",
      upsert: true,
    });
    if (error) throw new Error(`${id(f)}: ${error.message}`);
    if (hash(await read(to, f)) !== hash(body)) throw new Error(`${id(f)}: arrived different`);
    bytes += body.length;
  });
  const arrived = await all(to);
  const types = new Map(arrived.map((f) => [id(f), f.meta.mimetype]));
  for (const f of source) if (types.get(id(f)) !== f.meta.mimetype) throw new Error(`${id(f)}: wrong type`);
  if (arrived.length !== source.length) throw new Error(`${source.length} files, ${arrived.length} arrived`);
  console.log(`  ${source.length} files, ${(bytes / 1e6).toFixed(1)} MB, every one read back and identical`);
} finally {
  tunnel.kill();
}
console.timeEnd("files");
