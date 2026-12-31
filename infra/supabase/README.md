# TrackTale's own Supabase

Postgres, PostgREST, Storage and Caddy, as one Docker Compose resource in Coolify on leosrv.
About 270 MB of RAM when idle. There is no Studio; SQL runs with `psql` in the `db` container.

## Setting it up

1. `./generate-secrets.sh | pbcopy` puts the four variables on the clipboard.
2. Coolify: **+ New Resource → Docker Compose Empty**, paste `docker-compose.yml`, save.
3. **Environment Variables → Developer view**: paste the four lines, save.
4. Give the **caddy** service the domain for the photos, `http://…:8001` (Cloudflare does the TLS). Never 8000: that
   port is the whole API, and it is only meant for the app on the internal network.
5. Deploy, then run `supabase/schema.sql` once `storage` is healthy (it creates the buckets):
   ```sh
   docker exec -i <db container> psql -v ON_ERROR_STOP=1 -U postgres < supabase/schema.sql
   ```

The resource is pasted rather than linked to this repository, so pushing TrackTale does not
restart its database. A change to the compose file has to be pasted again.

## Pointing the app at it

```
SUPABASE_URL=http://track-tale-supabase:8000
SUPABASE_PUBLIC_URL=https://track-tale-files.leoshub.de
SUPABASE_SERVICE_KEY=<SERVICE_ROLE_KEY>
```

## Backups

`backup.py` runs on leosrv every night at 03:30 (`crontab -l`), from `~/track-tale-backup/`,
and keeps 30 nights. Editing it here changes nothing there: copy it over with `scp`.
`pull-backup.sh` fetches what is new to `~/Backups/track-tale` on the Mac at 12:15, or when it
next wakes (LaunchAgent `de.leonardsima.track-tale-backup`, log in `~/Library/Logs/`). It
shows a notification when the newest backup is more than three days old.

To restore on leosrv, into a stack where `schema.sql` has run. This replaces its tables and
files, so stop the app first:

```sh
docker exec -i <db> pg_restore -U supabase_admin -d postgres -n public --clean --if-exists \
  --single-transaction < ~/track-tale-backup/db/<date>.dump
docker exec <db> psql -U postgres -c "notify pgrst, 'reload schema'"
KEY=$(docker exec <storage> printenv SERVICE_KEY) docker run --rm -i -e KEY \
  -v ~/track-tale-backup:/b:ro --network container:<caddy> \
  --entrypoint node supabase/storage-api:v1.112.8 --input-type=module - /b <date> < restore.mjs
```
