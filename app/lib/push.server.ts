import { sendNotification } from "web-push";
import { env } from "./env.server";
import { DEFAULT_LOCALE, isLocale } from "./i18n";
import { newsFor, type Entry } from "./push";
import { supabase } from "./supabase.server";
import { isTransit } from "./transport";
import { iconHref } from "./trip-logo";

/**
 * Telling the family there is something new, through Web Push: no app and no
 * account, only a browser that asked. What is said and how often is decided in
 * `push.ts`.
 *
 * It waits until a chat has been quiet for a while, so an evening's upload is
 * counted whole. The wait is a plain timer in this process, which a restart
 * forgets. That is on purpose: what was missed is still unannounced in the
 * database and goes out with the next upload, whereas polling for it would mean
 * another scheduled job, and one that rings phones at whatever hour it notices.
 */
const QUIET_MS = 30 * 60_000;

const waiting = new Map<number, ReturnType<typeof setTimeout>>();

/** Call after every message in a chat; each one starts the wait again. */
export function announceOnceQuiet(chatId: number): void {
  if (!env.vapidKeys) return;
  clearTimeout(waiting.get(chatId));
  const timer = setTimeout(() => {
    waiting.delete(chatId);
    announceChat(chatId).catch((err) => console.error("could not announce new entries", err));
  }, QUIET_MS);
  // A pending notification is no reason to hold up a shutdown.
  timer.unref();
  waiting.set(chatId, timer);
}

/**
 * Notify everyone following a trip of this chat who has news waiting.
 *
 * Finished trips included: the last evening's upload is often followed by
 * /endtrip before the half hour is up, and that is the one nobody should miss.
 * After that they take no uploads, so there is never anything new to say.
 */
export async function announceChat(chatId: number, now = new Date()): Promise<void> {
  const keys = env.vapidKeys;
  if (!keys) return;
  const db = supabase();

  const { data: trips, error } = await db
    .from("trips")
    .select("id, name, share_slug, timezone, push_subscriptions(*)")
    .eq("chat_id", chatId);
  if (error) throw new Error(error.message);

  for (const trip of trips ?? []) {
    if (trip.push_subscriptions.length === 0) continue;

    const { data: days, error: daysError } = await db
      .from("days")
      .select(
        "day_number, track_segments(distance_m, sport, created_at), media(created_at), notes(created_at)",
      )
      .eq("trip_id", trip.id);
    if (daysError) throw new Error(daysError.message);

    const entries: Entry[] = (days ?? []).flatMap((d) => [
      ...d.track_segments.map((s) => ({
        kind: "track" as const,
        dayNumber: d.day_number,
        at: s.created_at,
        distanceM: isTransit(s.sport) ? 0 : s.distance_m,
      })),
      ...d.media.map((p) => ({
        kind: "photo" as const,
        dayNumber: d.day_number,
        at: p.created_at,
        distanceM: 0,
      })),
      ...d.notes.map((n) => ({
        kind: "note" as const,
        dayNumber: d.day_number,
        at: n.created_at,
        distanceM: 0,
      })),
    ]);

    await Promise.all(
      trip.push_subscriptions.map(async (sub) => {
        const body = newsFor(
          {
            locale: isLocale(sub.locale) ? sub.locale : DEFAULT_LOCALE,
            createdAt: sub.created_at,
            lastSentAt: sub.last_sent_at,
          },
          entries,
          now,
          trip.timezone,
        );
        if (!body) return;
        try {
          await sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify({
              title: trip.name,
              body,
              url: `/t/${trip.share_slug}`,
              icon: iconHref(trip.share_slug, 192, trip.name),
            }),
            {
              vapidDetails: { subject: env.appOrigin, ...keys },
              // A phone that is off for a day still hears about it; one that is
              // off for a week does not need last Monday's.
              TTL: 24 * 60 * 60,
              timeout: 10_000,
            },
          );
          await db
            .from("push_subscriptions")
            .update({ last_sent_at: now.toISOString() })
            .eq("id", sub.id);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // The push service's way of saying the reader switched it off.
          if (status === 404 || status === 410) {
            await db.from("push_subscriptions").delete().eq("id", sub.id);
          } else {
            console.error("push notification failed", { tripId: trip.id, status }, err);
          }
        }
      }),
    );
  }
}
