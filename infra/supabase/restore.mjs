/**
 * The second half of a restore: every file of one night's backup, uploaded through
 * the Storage API so that its content type comes back with it. Files of the same
 * name are replaced. Runs on leosrv inside the target's network, after the tables;
 * the README has both commands.
 */
import { readFileSync } from "node:fs";

const [, , root, date] = process.argv;
const api = "http://127.0.0.1:8000/storage/v1/object";
const queue = JSON.parse(readFileSync(`${root}/db/${date}.objects.json`, "utf8"));
const total = queue.length;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let o; (o = queue.shift()); ) {
      const path = o.name.split("/").map(encodeURIComponent).join("/");
      const r = await fetch(`${api}/${o.bucket}/${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.KEY}`,
          "Content-Type": o.type,
          "Cache-Control": o.cache,
          "x-upsert": "true",
        },
        body: readFileSync(`${root}/files/${o.bucket}/${o.name}/${o.version}`),
      });
      if (!r.ok) throw new Error(`${o.bucket}/${o.name}: ${r.status} ${await r.text()}`);
    }
  }),
);
console.log(`${total} files restored`);
