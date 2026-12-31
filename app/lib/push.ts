import { messages, type Locale } from "./i18n";

/**
 * What to tell a subscriber, and whether to tell them now. The pure half of the
 * notifications; `push.server.ts` reads the rows and does the sending.
 *
 * The rule is one notification per reader and calendar day, however much was
 * uploaded. An evening's upload is a track, a dozen photos and a note, each its
 * own Telegram message, and a phone that buzzes for every one of them is a phone
 * whose owner switches the whole thing off.
 */

/** One thing that was added to a trip, and when. */
export interface Entry {
  kind: "track" | "photo" | "note";
  dayNumber: number;
  at: string;
  /** Metres ridden; zero for anything but a ridden track. */
  distanceM: number;
}

export interface Reader {
  locale: Locale;
  createdAt: string;
  lastSentAt: string | null;
}

const localDate = (at: Date, timezone: string) =>
  at.toLocaleDateString("en-CA", { timeZone: timezone });

/**
 * The notification's text, or null when there is nothing to say yet.
 *
 * Whatever comes in after today's notification is not lost: it stays newer than
 * `lastSentAt` and is counted into the next one.
 */
export function newsFor(
  reader: Reader,
  entries: Entry[],
  now: Date,
  timezone: string,
): string | null {
  if (reader.lastSentAt && localDate(new Date(reader.lastSentAt), timezone) === localDate(now, timezone)) {
    return null;
  }
  const since = Date.parse(reader.lastSentAt ?? reader.createdAt);
  const fresh = entries.filter((e) => Date.parse(e.at) > since);
  if (fresh.length === 0) return null;

  const m = messages(reader.locale).push;
  const dayNumbers = fresh.map((e) => e.dayNumber);
  const km = fresh.reduce((sum, e) => sum + e.distanceM, 0) / 1000;
  const photos = fresh.filter((e) => e.kind === "photo").length;
  const notes = fresh.filter((e) => e.kind === "note").length;

  return [
    m.days(Math.min(...dayNumbers), Math.max(...dayNumbers)),
    km >= 1 ? `${km.toFixed(0)} km` : null,
    photos > 0 ? m.photos(photos) : null,
    notes > 0 ? m.notes(notes) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The push services browsers actually use. The endpoint comes from whoever has
 * the link and the server then posts to it, so without this list anybody could
 * have it call an address of their choosing.
 */
const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
  );
}
