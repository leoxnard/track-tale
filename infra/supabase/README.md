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

`copy-from-cloud.mjs` brings the hosted project over and checks every file. It empties the
target first, so never run it once the app writes to the new stack.
