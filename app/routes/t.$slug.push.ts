import type { Route } from "./+types/t.$slug.push";
import { getTripBySlug } from "../lib/db.server";
import { env } from "../lib/env.server";
import { resolveLocale } from "../lib/i18n";
import { isPushEndpoint } from "../lib/push";
import { supabase } from "../lib/supabase.server";

/** More than any family has devices, and few enough to notify in one go. */
const MAX_PER_TRIP = 200;

const isKey = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{16,200}={0,2}$/.test(value);

/**
 * Where the bell on the family page reports to: POST puts this browser on the
 * trip's list, DELETE takes it off again. Both carry the browser's own
 * `PushSubscription`, as JSON.
 */
export async function action({ request, params }: Route.ActionArgs) {
  if (!env.vapidKeys) return new Response("notifications are off", { status: 404 });
  const trip = await getTripBySlug(params.slug);
  if (!trip) return new Response("not found", { status: 404 });

  const body = (await request.json().catch(() => null)) as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  } | null;
  const endpoint = body?.endpoint;
  if (!isPushEndpoint(endpoint)) return new Response("bad endpoint", { status: 400 });

  const table = () => supabase().from("push_subscriptions");

  if (request.method === "DELETE") {
    const { error } = await table().delete().eq("trip_id", trip.id).eq("endpoint", endpoint);
    return new Response(null, { status: error ? 500 : 204 });
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });

  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (!isKey(p256dh) || !isKey(auth)) return new Response("bad keys", { status: 400 });

  const { count } = await table()
    .select("*", { count: "exact", head: true })
    .eq("trip_id", trip.id);
  if ((count ?? 0) >= MAX_PER_TRIP) return new Response("too many", { status: 429 });

  const { error } = await table().upsert(
    { trip_id: trip.id, endpoint, p256dh, auth, locale: resolveLocale(request) },
    { onConflict: "trip_id,endpoint" },
  );
  if (error) {
    console.error("could not save a push subscription", error);
    return new Response("not saved", { status: 500 });
  }
  return new Response(null, { status: 204 });
}
