import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { data, Form, useNavigation } from "react-router";
import type { Route } from "./+types/t.$slug";

const RECENT_TRIPS_KEY = "tt_recent_trips";
const MAX_RECENT_TRIPS = 5;

function saveRecentTrip(slug: string, name: string) {
  if (typeof window === "undefined") return;
  try {
    const stored = localStorage.getItem(RECENT_TRIPS_KEY);
    const trips: { slug: string; name: string; url: string; visitedAt: number }[] = stored ? JSON.parse(stored) : [];
    const filtered = trips.filter((t) => t.slug !== slug);
    filtered.unshift({ slug, name, url: `/t/${slug}`, visitedAt: Date.now() });
    localStorage.setItem(RECENT_TRIPS_KEY, JSON.stringify(filtered.slice(0, MAX_RECENT_TRIPS)));
  } catch {
    // ignore localStorage errors
  }
}
import { getTripBySlug, updateTrip } from "../lib/db.server";
import { postComment } from "../lib/comments.server";
import { supabase } from "../lib/supabase.server";
import { fromGeoJson, haversineM, type TrackGeoJson, type TrackPoint } from "../lib/track";
import { riddenStretches, toPieces, type StoredSegment } from "../lib/day-stretches";
import { reachedAlongPlan, type TourPiece } from "../lib/tour-layout";
import { transitMode, type TransitMode } from "../lib/transport";
import { weatherIcon, type DayWeather, type WeatherSite } from "../lib/weather";
import { analyseWind, type Ride, type WindAnalysis } from "../lib/wind";
import { windField } from "../lib/wind-field";
import {
  analyseRidingWeather,
  hasTemperature,
  type RidingWeather,
} from "../lib/riding-weather";
import { byPhotoTime } from "../lib/photo-order";
import { APPLE_ICON_SIZE, iconHref } from "../lib/trip-logo";
import { env } from "../lib/env.server";
import { fetchLiveSession } from "../lib/livetrack.server";
import { isSettled } from "../lib/livetrack";
import { ElevationProfile } from "../components/ElevationProfile";
import { TourProfile } from "../components/TourProfile";
import { PhotoLightbox, type LightboxPhoto } from "../components/PhotoLightbox";
import { LivePhoto } from "../components/LivePhoto";
import { WindChip, WindRose } from "../components/WindRose";
import {
  RainChip,
  RainPanel,
  TemperatureChip,
  TemperaturePanel,
} from "../components/DayWeather";
import { Collapsible } from "../components/Collapsible";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { PushButton } from "../components/PushButton";
import { ShareButton } from "../components/ShareButton";
import { TripMenu } from "../components/TripMenu";
import { MapToggle, TripMap, type MapHandle } from "../components/TripMap";
import {
  formatDayDate,
  formatDuration,
  formatShortDate,
  messages,
  resolveLocale,
  type Messages,
} from "../lib/i18n";
import { useLocale, useMessages } from "../lib/locale";

/** The three things a day's weather line can unfold. */
type PanelKind = "temp" | "rain" | "wind";

export interface ViewerPhoto {
  url: string;
  thumbUrl: string;
  /** The three seconds behind a Live Photo, or null for an ordinary one. */
  motionUrl: string | null;
  caption: string | null;
  lat: number | null;
  lng: number | null;
  author: string | null;
}

export interface ViewerNote {
  text: string;
  author: string | null;
}

export interface ViewerComment {
  author: string;
  text: string;
  at: string;
}

/** A drawn line plus how it was travelled — null for anything under own power. */
export interface ViewerTrack {
  geojson: TrackGeoJson;
  mode: TransitMode | null;
}

export interface ViewerDay {
  dayNumber: number;
  date: string;
  color: string;
  /** Ridden only. A train leg is on the map but not in the day's distance. */
  distanceM: number;
  elevationUp: number;
  movingS: number;
  /** Kilometres covered by train, ferry or bus, kept apart from the ridden ones. */
  transitM: number;
  transitModes: TransitMode[];
  sports: string[];
  tracks: ViewerTrack[];
  /**
   * The day's riding, in stretches ridden without a break. One for most days;
   * a day interrupted by a train is several, and nothing joins them up.
   */
  pieces: TourPiece[];
  photos: ViewerPhoto[];
  notes: ViewerNote[];
  comments: ViewerComment[];
  weather: DayWeather | null;
}

export async function action({ request, params }: Route.ActionArgs) {
  const form = await request.formData();
  const result = await postComment({
    slug: params.slug,
    dayNumber: Number(form.get("dayNumber")),
    authorName: String(form.get("authorName") ?? ""),
    text: String(form.get("text") ?? ""),
    locale: resolveLocale(request),
  });
  return result.ok
    ? { ok: true as const, error: null, dayNumber: Number(form.get("dayNumber")) }
    : { ok: false as const, error: result.error, dayNumber: Number(form.get("dayNumber")) };
}

/**
 * How far a station may be from where the riding stopped and still be the
 * reason it stopped. Generous: the last kilometre to the platform is often not
 * recorded, and being wrong here only costs the gap its little icon.
 */
const BRIDGE_NEAR_M = 5000;

/**
 * Which travelled leg accounts for the gap between two stretches of riding.
 *
 * Matched on where the leg begins and ends rather than on when it was: a GPX
 * built from a timetable-less railway line carries no clock at all, and the
 * geometry is the part that cannot be missing.
 */
function bridgingMode(
  legs: { mode: TransitMode; points: TrackPoint[] }[],
  from: TrackPoint,
  to: TrackPoint,
): TransitMode | null {
  for (const leg of legs) {
    const head = leg.points[0];
    const tail = leg.points[leg.points.length - 1];
    if (!head || !tail) continue;
    const forwards =
      haversineM(head, from) <= BRIDGE_NEAR_M && haversineM(tail, to) <= BRIDGE_NEAR_M;
    const backwards =
      haversineM(tail, from) <= BRIDGE_NEAR_M && haversineM(head, to) <= BRIDGE_NEAR_M;
    if (forwards || backwards) return leg.mode;
  }
  return null;
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const locale = resolveLocale(request);
  const trip = await getTripBySlug(params.slug);
  if (!trip) throw data("Trip not found", { status: 404 });

  const [{ data: dayRows }, { data: planRows }, { count: packCount }] = await Promise.all([
    supabase()
      .from("days")
      .select(
        "id, day_number, date, color, track_segments(geojson, distance_m, moving_s, elevation_up, sport, started_at), media(storage_path, thumb_path, motion_path, caption, matched_lat, matched_lng, telegram_date, taken_at, created_at, author_name), notes(text, created_at, author_name), comments(author_name, text, created_at), weather_cache(data)",
      )
      .eq("trip_id", trip.id)
      .order("day_number"),
    supabase()
      .from("plan_segments")
      .select("geojson, distance_m, name, sort_order")
      .eq("trip_id", trip.id)
      .order("sort_order"),
    // Only whether there is a list — the list itself lives on its own page, and
    // the menu needs nothing more than whether to offer it.
    supabase().from("pack_items").select("*", { count: "exact", head: true }).eq("trip_id", trip.id),
  ]);

  const storage = supabase().storage.from("photos");
  const days: ViewerDay[] = (dayRows ?? [])
    .map((d) => {
      const segments = [...d.track_segments].sort(
        (a, b) => Date.parse(a.started_at ?? 0) - Date.parse(b.started_at ?? 0),
      );
      // A train or ferry leg is drawn with the day but adds up separately: it
      // is not distance the traveller made, and its "climb" is the line's, not
      // theirs.
      const ridden = segments.filter((s) => transitMode(s.sport) === null);
      const transit = segments.filter((s) => transitMode(s.sport) !== null);
      // Segments of a split day read as one continuous climb — but only where
      // the day actually continued. Ride to Aberdeen, train to Forres, ride
      // on, and those are two stretches with 133 km between them that were
      // never pedalled.
      const stretches = riddenStretches(segments as StoredSegment[]);
      const transitLegs = transit.map((s) => ({
        mode: transitMode(s.sport)!,
        points: fromGeoJson(s.geojson as TrackGeoJson),
      }));
      const pieces = toPieces(stretches).map((piece, i) => {
        const previous = stretches[i - 1];
        return {
          ...piece,
          after: previous
            ? bridgingMode(transitLegs, previous.points[previous.points.length - 1], stretches[i].points[0])
            : null,
        };
      });
      return {
        dayNumber: d.day_number,
        date: d.date,
        color: d.color,
        distanceM: ridden.reduce((s, seg) => s + seg.distance_m, 0),
        elevationUp: ridden.reduce((s, seg) => s + seg.elevation_up, 0),
        movingS: ridden.reduce((s, seg) => s + seg.moving_s, 0),
        transitM: transit.reduce((s, seg) => s + seg.distance_m, 0),
        transitModes: [...new Set(transit.map((s) => transitMode(s.sport)!))],
        sports: [...new Set(ridden.map((s) => s.sport).filter(Boolean))] as string[],
        tracks: segments.map((s) => ({
          geojson: s.geojson as TrackGeoJson,
          mode: transitMode(s.sport),
        })),
        pieces,
        photos: [...d.media]
          .sort(byPhotoTime)
          .map((m) => ({
            url: storage.getPublicUrl(m.storage_path).data.publicUrl,
            thumbUrl: storage.getPublicUrl(m.thumb_path ?? m.storage_path).data.publicUrl,
            motionUrl: m.motion_path ? storage.getPublicUrl(m.motion_path).data.publicUrl : null,
            caption: m.caption,
            lat: m.matched_lat,
            lng: m.matched_lng,
            author: m.author_name,
          })),
        notes: [...d.notes]
          .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
          .map((n) => ({ text: n.text, author: n.author_name })),
        comments: [...d.comments]
          .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
          .map((c) => ({
            author: c.author_name,
            text: c.text,
            at: formatShortDate(c.created_at, locale),
          })),
        weather: (d.weather_cache as unknown as { data: DayWeather } | null)?.data ?? null,
      };
    })
    .filter((d) => d.tracks.length + d.photos.length + d.notes.length > 0);

  const plan = (planRows ?? []).map((p) => p.geojson as TrackGeoJson);
  const planKm = (planRows ?? []).reduce((s, p) => s + p.distance_m, 0) / 1000;
  const totalKm = days.reduce((s, d) => s + d.distanceM, 0) / 1000;
  // With live tracking switched off the page never talks to Garmin, which is
  // one fewer third-party round trip in front of the map.
  const liveActive =
    env.liveTracking &&
    trip.live_url !== null &&
    trip.live_expires_at !== null &&
    Date.parse(trip.live_expires_at) > Date.now();

  // Read straight off Garmin at render time — no polling, no extra cron, and if
  // it fails the page is exactly what it was before.
  const session = liveActive ? await fetchLiveSession(trip.live_url!) : null;
  // Garmin's own page says "Session Complete" once the ride is over. Take the
  // banner and the live overlay down with it rather than waiting out the 24h
  // expiry, so nothing on the page claims to be live when it isn't.
  const live = session?.complete ? null : session;
  const showLive = liveActive && !session?.complete;

  // A ride starts by push — Garmin emails the link — but only fetching this
  // page reveals that it ended. So a link left to run out its 24 hours costs
  // every single visitor a request to Garmin for a session that finished hours
  // ago. Once the session is settled the link has nothing left to tell us, so
  // retire it and the fetch above stops happening at all. Awaited rather than
  // fired and forgotten: it is one small write that only ever runs once, and a
  // serverless function can be killed before background work finishes.
  if (session && isSettled(session)) {
    try {
      await updateTrip(trip.id, { live_url: null, live_expires_at: null });
    } catch (err) {
      // Purely an optimisation — the page is already correct without it.
      console.error("could not retire the finished live link", err);
    }
  }

  // Naming who wrote what only helps when several people did.
  const contributors = new Set<string>();
  for (const day of days) {
    for (const p of day.photos) if (p.author) contributors.add(p.author);
    for (const n of day.notes) if (n.author) contributors.add(n.author);
  }

  return {
    locale,
    showAuthors: contributors.size > 1,
    ogUrl: trip.og_path
      ? `${storage.getPublicUrl(trip.og_path).data.publicUrl}?v=${Date.parse(trip.og_updated_at ?? "") || 0}`
      : null,
    name: trip.name,
    startDate: trip.start_date,
    endDate: trip.end_date,
    finished: trip.finished_at !== null,
    hasPacking: (packCount ?? 0) > 0,
    // A finished trip has no news left to announce.
    pushKey: trip.finished_at === null ? (env.vapidKeys?.publicKey ?? null) : null,
    liveUrl: showLive ? trip.live_url : null,
    // A session with no points yet is a valid read with nothing to draw.
    live: live === null || live.points.length === 0 ? null : {
      coords: live.points.map((p) => [p.lng, p.lat] as [number, number]),
      current: live.current ? ([live.current.lng, live.current.lat] as [number, number]) : null,
      distanceM: live.distanceM,
      durationS: live.durationS,
      updatedAt: live.updatedAt,
      moving: live.current?.moving ?? false,
    },
    days,
    plan,
    planKm,
    // Where the journey has got to along the plan, which is not what it has
    // ridden: a wandering day advances less route than it rides, and a train
    // advances it without riding any. The whole-tour chart marks the same
    // figure with its line.
    reachedKm:
      reachedAlongPlan(
        (planRows ?? []).flatMap((p) => fromGeoJson(p.geojson as TrackGeoJson)),
        planKm * 1000,
        days.map((d) => ({ dayNumber: d.dayNumber, color: d.color, pieces: d.pieces })),
      ) / 1000,
    totalKm,
    transitKm: days.reduce((s, d) => s + d.transitM, 0) / 1000,
    transitModes: [...new Set(days.flatMap((d) => d.transitModes))],
    totalUp: days.reduce((s, d) => s + d.elevationUp, 0),
    movingS: days.reduce((s, d) => s + d.movingS, 0),
  };
}

export function meta({ loaderData: trip, params }: Route.MetaArgs) {
  if (!trip) return [{ title: "TrackTale" }, { name: "robots", content: "noindex, nofollow" }];

  const m = messages(trip.locale);
  const summary = [
    `${trip.totalKm.toFixed(0)} km`,
    m.trip.climbed(String(Math.round(trip.totalUp))),
    m.trip.days(trip.days.length),
  ].join(" · ");

  return [
    { title: `${trip.name} — TrackTale` },
    { name: "robots", content: "noindex, nofollow" },
    { name: "description", content: summary },
    // The trip's own logo, and the only place it appears: the tile a phone
    // shows once the family adds this page to a home screen. Nothing here draws
    // it into the page — see `trip-logo.ts` for why it is not stored anywhere.
    {
      tagName: "link",
      rel: "apple-touch-icon",
      sizes: `${APPLE_ICON_SIZE}x${APPLE_ICON_SIZE}`,
      href: iconHref(params.slug, APPLE_ICON_SIZE, trip.name),
    },
    { tagName: "link", rel: "manifest", href: `/t/${params.slug}/manifest.webmanifest` },
    // What iOS writes under the tile; without it the page title goes there,
    // "— TrackTale" and all, cropped to about a dozen characters.
    { name: "apple-mobile-web-app-title", content: trip.name },
    { property: "og:type", content: "website" },
    { property: "og:title", content: trip.name },
    { property: "og:description", content: summary },
    ...(trip.ogUrl
      ? [
          { property: "og:image", content: trip.ogUrl },
          { property: "og:image:width", content: "1200" },
          { property: "og:image:height", content: "630" },
          { name: "twitter:card", content: "summary_large_image" },
        ]
      : []),
  ];
}

export interface ViewerLive {
  /** Today's session so far, as [lng, lat] pairs. */
  coords: [number, number][];
  current: [number, number] | null;
  distanceM: number;
  durationS: number;
  updatedAt: string | null;
  moving: boolean;
}

export interface ViewerTrip {
  name: string;
  startDate: string;
  endDate: string | null;
  finished: boolean;
  /** Whether the menu offers the packing list — optional, so the preview
   * fixture, which has no menu at all, need not carry it. */
  hasPacking?: boolean;
  /** What a browser subscribes to notifications with; null hides the bell. */
  pushKey?: string | null;
  liveUrl: string | null;
  live?: ViewerLive | null;
  showAuthors: boolean;
  ogUrl: string | null;
  days: ViewerDay[];
  plan: TrackGeoJson[];
  planKm: number;
  /** How far along the plan the journey has got, in km. */
  reachedKm: number;
  totalKm: number;
  transitKm: number;
  transitModes: TransitMode[];
  totalUp: number;
  movingS: number;
}

interface CommentResult {
  ok: boolean;
  error: string | null;
  dayNumber: number;
}

function DayGuestbook({
  dayNumber,
  comments,
  color,
  result,
}: {
  dayNumber: number;
  comments: ViewerComment[];
  color: string;
  result?: CommentResult;
}) {
  const m = useMessages();
  const navigation = useNavigation();
  const sending =
    navigation.state === "submitting" &&
    Number(navigation.formData?.get("dayNumber")) === dayNumber;
  const [open, setOpen] = useState(false);
  const showForm = open || comments.length > 0 || result !== undefined;

  // The name is worth keeping — the same visitor usually writes again — but the
  // message has already been said, so a posted one must not linger in the box
  // where it looks unsent and invites a double post.
  const [text, setText] = useState("");
  const textRef = useRef<HTMLInputElement | null>(null);
  const [justSent, setJustSent] = useState(false);
  useEffect(() => {
    if (!result?.ok) {
      if (result) setJustSent(false);
      return;
    }
    setText("");
    setJustSent(true);
    textRef.current?.focus();
  }, [result]);

  return (
    <section className="mt-5">
      {comments.length > 0 && (
        <ul className="mb-3 space-y-2">
          {comments.map((c, i) => (
            <li key={i} className="rounded-lg bg-trail/30 px-3 py-2 text-sm">
              <span className="font-bold" style={{ color }}>
                {c.author}
              </span>
              <span className="text-faint"> · {c.at}</span>
              <p className="mt-0.5 whitespace-pre-wrap">{c.text}</p>
            </li>
          ))}
        </ul>
      )}

      {showForm ? (
        <Form method="post" className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <input type="hidden" name="dayNumber" value={dayNumber} />
          <input
            name="authorName"
            required
            maxLength={40}
            placeholder={m.guestbook.yourName}
            aria-label={m.guestbook.yourNameFor(dayNumber)}
            className="rounded-lg border border-trail bg-paper px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-pine sm:w-40"
          />
          <input
            ref={textRef}
            name="text"
            required
            maxLength={800}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setJustSent(false);
            }}
            placeholder={m.guestbook.messagePlaceholder(dayNumber)}
            aria-label={m.guestbook.messageFor(dayNumber)}
            className="flex-1 rounded-lg border border-trail bg-paper px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-pine"
          />
          <button
            type="submit"
            disabled={sending}
            className="rounded-lg bg-pine px-4 py-2 text-sm font-bold text-paper disabled:opacity-60"
          >
            {sending ? m.guestbook.sending : m.guestbook.send}
          </button>
        </Form>
      ) : (
        <button
          onClick={() => setOpen(true)}
          className="text-sm text-faint underline underline-offset-2 hover:text-pine"
        >
          {m.guestbook.leaveMessage(dayNumber)}
        </button>
      )}

      {result?.error && <p className="mt-2 text-sm text-live">{result.error}</p>}
      {justSent && (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-sm font-bold text-pine-soft">
          <span aria-hidden="true">✓</span>
          {m.guestbook.sent}
        </p>
      )}
    </section>
  );
}

export default function TripPage({ loaderData: trip, params, actionData }: Route.ComponentProps) {
  useEffect(() => {
    saveRecentTrip(params.slug, trip.name);
  }, [params.slug, trip.name]);
  return <TripView trip={trip} slug={params.slug} actionData={actionData} />;
}

export function TripView({
  trip,
  slug,
  actionData,
}: {
  trip: ViewerTrip;
  /**
   * Where the trip lives, for the pages hanging off it. `/preview` renders this
   * view from a fixture and has no slug of its own — it gets no menu rather
   * than a menu of links leading nowhere.
   */
  slug?: string;
  actionData?: CommentResult;
}) {
  const locale = useLocale();
  const m = useMessages();
  const formatDate = (iso: string) => formatDayDate(iso, locale);
  const formatHours = (seconds: number) => formatDuration(seconds, locale);
  const km = (metres: number) => (metres / 1000).toFixed(metres < 10000 ? 1 : 0);

  const mapHandle = useRef<MapHandle | null>(null);
  // Off to begin with: the overlay is a third-party tile request, and it stays
  // unmade until someone asks for it.
  const [cycleRoutes, setCycleRoutes] = useState(false);
  // Off until asked for, like the route network: it is an animation over the
  // whole trip, and nobody should pay for it by opening the page.
  const [showWind, setShowWind] = useState(false);
  // The same again: relief costs height tiles and a busier GPU.
  const [terrain, setTerrain] = useState(false);
  /**
   * Which single panel is unfolded, anywhere on the page — a day and which of
   * its three it is.
   *
   * One at a time, deliberately: these sit inside a day's own block, so two open
   * at once push the second day's photographs down the screen to explain the
   * first day's weather. Opening one closes whatever was open, which also means
   * a reader never has to tidy up after themselves.
   *
   * Held here rather than in each day because a day is rendered inside a map()
   * and cannot hold state of its own.
   */
  const [openPanel, setOpenPanel] = useState<{ day: number; kind: PanelKind } | null>(null);
  const togglePanel = useCallback((day: number, kind: PanelKind) => {
    setOpenPanel((open) => (open?.day === day && open.kind === kind ? null : { day, kind }));
  }, []);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // A ride in progress is drawn before any of it has been uploaded as a track,
  // so day one of a trip has a live route and nothing else. Gating the map on
  // finished days alone left that first ride with nowhere to appear.
  const hasLiveTrack = (trip.live?.coords.length ?? 0) > 0;
  const hasMap = trip.days.length > 0 || hasLiveTrack;

  // Every photo on the trip, in the order the page tells the story, so the
  // viewer runs straight from one day into the next instead of stopping at the
  // end of whichever gallery it was opened from.
  const photos = useMemo<LightboxPhoto[]>(
    () =>
      trip.days.flatMap((day) =>
        day.photos.map((photo) => ({
          url: photo.url,
          thumbUrl: photo.thumbUrl,
          motionUrl: photo.motionUrl,
          caption: photo.caption,
          author: photo.author,
          dayNumber: day.dayNumber,
        })),
      ),
    [trip.days],
  );
  const [openPhoto, setOpenPhoto] = useState<number | null>(null);
  // Markers carry the photo, not its place in the flat list; the URL is what
  // the two sides have in common.
  const openByUrl = useCallback(
    (photo: { url: string }) => {
      const at = photos.findIndex((p) => p.url === photo.url);
      if (at !== -1) setOpenPhoto(at);
    },
    [photos],
  );

  const progressPct =
    trip.planKm > 0 ? Math.min(100, Math.round((trip.reachedKm / trip.planKm) * 100)) : null;

  // Every day's chart is drawn to the same metres-per-pixel, so a hard stage
  // visibly towers over an easy one instead of each filling its own box.
  const elevationSpan = useMemo(() => {
    // Across the whole day, stretches included: an interrupted day is still
    // one chart, and its two halves share a scale with every other day.
    const ranges = trip.days
      .map((d) => d.pieces.flatMap((piece) => piece.profile).map((p) => p.e))
      .filter((es) => es.length > 1)
      .map((es) => Math.max(...es) - Math.min(...es));
    return Math.max(20, ...ranges);
  }, [trip.days]);

  /**
   * The wind each day was ridden into, and the same sum over the whole trip.
   *
   * Worked out here rather than in the loader on purpose: everything it needs —
   * the timestamps along each track, the day's hourly wind — is already in the
   * payload for the map and the weather line, so computing it on the server
   * would have meant shipping the same numbers twice. It also means `/preview`
   * draws real roses from the fixture without a database anywhere in sight.
   *
   * Only the ridden segments count. An hour on a train has a heading and a wind
   * and no bearing whatsoever on how hard the day was.
   */
  const { dayWind, dayRiding, tripWind, windArrows } = useMemo(() => {
    const perDay = new Map<number, WindAnalysis>();
    const perDayRiding = new Map<number, RidingWeather>();
    const all: Ride[] = [];
    for (const day of trip.days) {
      // Days cached before the route was sampled in several places have the one
      // midpoint reading instead; it stands in for a site list of one, and the
      // nearest-site lookup then has nothing to choose between.
      const hourly = day.weather?.hourlyWind ?? null;
      const sites: WeatherSite[] =
        day.weather?.windSites?.length
          ? day.weather.windSites
          : hourly
            ? [{ lat: 0, lng: 0, hourly }]
            : [];
      const rides: Ride[] = day.tracks
        .filter((t) => t.mode === null)
        .map((t) => ({ points: fromGeoJson(t.geojson), sites }));
      // A day with no cached wind still goes into the trip's total, carrying no
      // wind of its own: that is what makes the trip's "covers x% of the riding"
      // tell the truth instead of quietly answering for the days it can.
      all.push(...rides);
      if (sites.length === 0) continue;
      const analysis = analyseWind(rides);
      if (analysis) perDay.set(day.dayNumber, analysis);
      // Same rides, same sites, different question: what fell on the rider and
      // how cold it was while they were out in it.
      const riding = analyseRidingWeather(rides);
      if (riding) perDayRiding.set(day.dayNumber, riding);
    }
    return {
      dayWind: perDay,
      dayRiding: perDayRiding,
      tripWind: analyseWind(all),
      // Built once for the whole trip, not per day: the map draws one channel
      // across the lot, and rebuilding it on a toggle would reshuffle nothing
      // but cost a pause.
      windArrows: windField(all),
    };
  }, [trip.days]);

  /**
   * Scroll something into view below the pinned map and its day ribbon.
   *
   * `scrollIntoView` with the `scroll-mt-*` on each target got this almost
   * right and then hid the heading anyway: the class can only guess the sticky
   * header's height, and the ribbon's height is not a constant. A fortnight of
   * days wraps to two rows on a phone, three on a narrow one, and every extra
   * row ate another line of whatever was jumped to — which is the "Day 5" the
   * tap was asking for, since it is the first thing in the block.
   *
   * So measure it instead. By the time anything is scrolled to, the shell is
   * pinned at the top of the viewport, and its rendered height is exactly what
   * has to be cleared — however many rows the ribbon happens to be using.
   */
  const stickyRef = useRef<HTMLDivElement>(null);

  const scrollToElement = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    const header = stickyRef.current?.getBoundingClientRect().height ?? 0;
    window.scrollTo({
      // A little air under the ribbon as well, so the heading sits *below* the
      // edge rather than touching it and reading as half cut off.
      top: target.getBoundingClientRect().top + window.scrollY - header - 12,
      behavior: "smooth",
    });
  };

  const scrollToDay = (dayNumber: number) => {
    mapHandle.current?.flyToDay(dayNumber);
    scrollToElement(`day-${dayNumber}`);
  };

  return (
    <div className="min-h-screen">
      {/* iOS runs the page under the notch/Dynamic Island (viewport-fit=cover).
          The sticky map below sits at the very top once pinned, and Safari's
          sticky-element repaint glitch (see .map-shell) is most visible in
          that strip — this covers it with the same paper background so
          nothing stale from further down the page ever shows through there. */}
      <div className="safe-area-blocker fixed inset-x-0 top-0 z-20 bg-paper" />

      <header className="border-b border-trail bg-paper">
        {/* The dates sit under the name rather than beside it, and the buttons
            get a column of their own that never shrinks. Sharing the one row
            with the title meant the row's wrapping decided where the share
            button and the menu ended up: a long trip name pushed the dates
            over, the dates pushed the buttons onto a line of their own, and on
            a narrow phone they landed somewhere down the left-hand side
            instead of the top right corner where they are reached for.
            `min-w-0` is what lets the title column give way — without it a
            flex item refuses to shrink below its content and pushes the
            buttons off the edge instead.

            The live badge goes under the title too, for the same reason at a
            larger size: it is as wide as a sentence, and holding it in the
            button column left a 360px phone about fifty pixels of title, one
            letter to a line. Only the two round buttons are narrow enough to
            keep that corner permanently. */}
        <div className="mx-auto flex max-w-5xl items-start justify-between gap-x-4 px-4 py-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-semibold text-pine break-words sm:text-3xl">
              {trip.name}
            </h1>
            <p className="mt-0.5 text-sm text-faint">
              {trip.endDate
                ? `${formatDate(trip.startDate)} – ${formatDate(trip.endDate)}`
                : m.trip.since(formatDate(trip.startDate))}
            </p>
            {trip.liveUrl && (
              <a
                href={trip.liveUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center gap-2 rounded-full bg-live px-4 py-1.5 text-sm font-bold text-white"
              >
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute h-full w-full animate-ping rounded-full bg-white/70" />
                  <span className="relative h-2.5 w-2.5 rounded-full bg-white" />
                </span>
                {trip.live
                  ? m.trip.live(
                      (trip.live.distanceM / 1000).toFixed(1),
                      trip.live.durationS > 0 ? formatHours(trip.live.durationS) : null,
                    )
                  : m.trip.liveFollow}
              </a>
            )}
          </div>
          <div className="relative flex shrink-0 items-center gap-2">
            {slug && trip.pushKey && <PushButton slug={slug} publicKey={trip.pushKey} />}
            <ShareButton title={trip.name} />
            {slug && <TripMenu slug={slug} hasPacking={trip.hasPacking} />}
          </div>
        </div>
        {progressPct !== null && (
          <div className="mx-auto max-w-5xl px-4 pb-3">
            <div className="flex items-center gap-3">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-trail">
                <div className="h-full rounded-full bg-pine-soft" style={{ width: `${progressPct}%` }} />
              </div>
              <p className="shrink-0 text-xs text-faint">
                {m.trip.progress(trip.reachedKm.toFixed(0), trip.planKm.toFixed(0), progressPct)}
              </p>
            </div>
          </div>
        )}
      </header>

      {/* Map stays pinned so scrubbing a day's elevation chart is visible on it. */}
      <div ref={stickyRef} className="map-shell sticky top-0 z-10 bg-paper">
        {/* dvh, not vh: mobile Safari resolves vh against the viewport with the
            toolbars hidden, which made the map overhang the visible area. */}
        <div className="relative h-[38dvh] min-h-[200px] w-full bg-trail/40 sm:h-[48dvh]">
          {mounted && hasMap ? (
            <>
              <TripMap
                days={trip.days}
                plan={trip.plan}
                live={trip.live}
                handleRef={mapHandle}
                cycleRoutes={cycleRoutes}
                wind={showWind}
                windArrows={windArrows}
                terrain={terrain}
                onPhoto={openByUrl}
                m={m}
              />
              {/* On the map rather than in the ribbon below: they change what
                  the map shows, so they belong where the change happens. Top
                  left is the one corner MapLibre leaves free — zoom sits top
                  right, the attribution bottom right. */}
              <div className="absolute left-2 top-2 flex flex-col items-start gap-2">
                <MapToggle
                  on={cycleRoutes}
                  onToggle={() => setCycleRoutes((on) => !on)}
                  hint={m.trip.cycleRoutesHint}
                >
                  <span aria-hidden>🚲</span> {m.trip.cycleRoutes}
                </MapToggle>
                {windArrows.length > 0 && (
                  <MapToggle
                    on={showWind}
                    onToggle={() => setShowWind((on) => !on)}
                    hint={m.trip.windOverlayHint}
                  >
                    <span aria-hidden>💨</span> {m.trip.windOverlay}
                  </MapToggle>
                )}
                <MapToggle on={terrain} onToggle={() => setTerrain((on) => !on)} hint={m.trip.terrainHint}>
                  <span aria-hidden>⛰️</span> {m.trip.terrain}
                </MapToggle>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center text-faint">
              {hasMap ? m.trip.loadingMap : m.trip.notStarted}
            </div>
          )}
        </div>

        {/* Stage ribbon: legend + navigation in one. Opaque rather than
            translucent — a backdrop-filter inside a sticky element makes Safari
            composite the map canvas through it. */}
        {hasMap && (
          <nav className="border-b border-trail bg-paper">
            <div className="mx-auto flex max-w-5xl flex-wrap gap-2 px-4 py-2">
              <button
                onClick={() => {
                  mapHandle.current?.resetView();
                  scrollToElement("tour-profile");
                }}
                className="flex shrink-0 items-center gap-1.5 rounded-full border border-trail px-3 py-1 text-sm font-bold text-pine hover:border-pine-soft focus-visible:outline-2 focus-visible:outline-pine"
                title={m.trip.wholeTourHint}
              >
                <span aria-hidden>⤢</span> {m.trip.wholeTour}
              </button>
              {trip.live?.current && (
                <button
                  onClick={() => mapHandle.current?.flyToLive()}
                  className="flex shrink-0 items-center gap-2 rounded-full border border-live px-3 py-1 text-sm font-bold text-live hover:bg-live/10 focus-visible:outline-2 focus-visible:outline-live"
                  title={m.trip.liveNowHint}
                >
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute h-full w-full animate-ping rounded-full bg-live/70" />
                    <span className="relative h-2.5 w-2.5 rounded-full bg-live" />
                  </span>
                  {m.trip.liveNow}
                </button>
              )}
              {/* A long tour wraps to several rows, so on a phone each day is
                  cut back to its colour and number — enough to pick one out,
                  and small enough that a fortnight still fits in two rows. */}
              {trip.days.map((day) => (
                <button
                  key={day.dayNumber}
                  onClick={() => scrollToDay(day.dayNumber)}
                  className="flex shrink-0 items-center gap-1.5 rounded-full border border-trail px-2.5 py-1 text-sm hover:border-pine-soft focus-visible:outline-2 focus-visible:outline-pine sm:gap-2 sm:px-3"
                  title={m.trip.day(day.dayNumber)}
                >
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: day.color }} />
                  <span className="font-bold text-pine">
                    <span className="hidden sm:inline">{m.trip.dayPrefix}</span>
                    {day.dayNumber}
                  </span>
                  {day.distanceM > 0 && (
                    <span className="hidden text-faint sm:inline">
                      {(day.distanceM / 1000).toFixed(0)} km
                    </span>
                  )}
                </button>
              ))}
            </div>
          </nav>
        )}
      </div>

      <main className="mx-auto max-w-5xl px-4 py-8">
        {trip.days.length > 0 && (
          <p className="mb-8 text-sm text-faint">
            {trip.totalKm.toFixed(1)} km · {m.trip.climbed(String(Math.round(trip.totalUp)))} ·{" "}
            {m.trip.inMotion(formatHours(trip.movingS))} · {m.trip.days(trip.days.length)}
            {!trip.finished && m.trip.soFar}
            {trip.transitKm > 0 &&
              ` · ${m.trip.transit(trip.transitKm.toFixed(0), trip.transitModes)}`}
          </p>
        )}

        {trip.days.length > 0 && (
          <div className="mb-10">
            <TourProfile
              plan={trip.plan}
              planKm={trip.planKm}
              days={trip.days}
              onScrub={(p, color) => mapHandle.current?.showScrub([p.lng, p.lat], color)}
              onScrubEnd={() => mapHandle.current?.showScrub(null, "")}
              onSelectDay={scrollToDay}
            />
          </div>
        )}

        {tripWind && (
          <section className="mb-10">
            <h2 className="font-display text-lg font-semibold text-pine">{m.wind.title}</h2>
            {/* The one rose that carries the key, since it is the one the page
                is read down from. */}
            <WindRose wind={tripWind} size={148} showScale />
          </section>
        )}

        <div className="space-y-10">
          {trip.days.map((day) => {
            const w = day.weather;
            const wi = weatherIcon(w?.weatherCode ?? null, locale);
            const wind = dayWind.get(day.dayNumber);
            const riding = dayRiding.get(day.dayNumber);
            const panel = openPanel?.day === day.dayNumber ? openPanel.kind : null;
            // Whether there is a drop of rain worth a word, from whichever
            // source the line is reading.
            const rainShown = riding
              ? riding.rainMm >= 0.2
              : w?.precipitationMm != null && w.precipitationMm > 0.5;
            return (
              <article
                key={day.dayNumber}
                id={`day-${day.dayNumber}`}
                className="scroll-mt-[calc(38dvh+3.5rem)] border-l-4 pl-4 sm:scroll-mt-[calc(48dvh+3.5rem)] sm:pl-6"
                style={{ borderColor: day.color }}
              >
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <button
                    type="button"
                    onClick={() => mapHandle.current?.flyToDay(day.dayNumber)}
                    className="font-display text-xl font-semibold text-pine hover:underline focus-visible:outline-2 focus-visible:outline-pine"
                    title={m.trip.focusDay}
                  >
                    {m.trip.day(day.dayNumber)}
                  </button>
                  <p className="text-sm text-faint">{formatDate(day.date)}</p>
                  {/* Temperature and rain as the ride met them, where the hourly
                      series reaches — the daily figures stand in only for a day
                      whose track has no clock, or one cached before this. A
                      night of rain that stopped at dawn belongs to neither the
                      day's story nor its numbers. */}
                  {(w || riding) && (
                    <p
                      className="text-sm text-faint"
                      title={riding ? m.riding.whileRiding(wi.label) : wi.label}
                    >
                      {wi.icon}{" "}
                      <TemperatureChip
                        riding={riding ?? null}
                        weather={w}
                        open={panel === "temp"}
                        onToggle={() => togglePanel(day.dayNumber, "temp")}
                      />
                      {rainShown && (
                        <>
                          {" · "}
                          <RainChip
                            riding={riding ?? null}
                            weather={w}
                            open={panel === "rain"}
                            onToggle={() => togglePanel(day.dayNumber, "rain")}
                          />
                        </>
                      )}
                      {wind && (
                        <>
                          {" · "}
                          <WindChip
                            wind={wind}
                            open={panel === "wind"}
                            onToggle={() => togglePanel(day.dayNumber, "wind")}
                          />
                        </>
                      )}
                    </p>
                  )}
                </div>

                {(day.distanceM > 0 || day.transitM > 0) && (
                  <p className="mt-1 text-sm">
                    {day.distanceM > 0 && (
                      <>
                        <strong>{(day.distanceM / 1000).toFixed(1)} km</strong>
                        <span className="text-faint">
                          {" "}· ↑ {Math.round(day.elevationUp)} m ·{" "}
                          {m.trip.moving(formatHours(day.movingS))}
                        </span>
                      </>
                    )}
                    <span className="text-faint">
                      {day.transitM > 0 &&
                        `${day.distanceM > 0 ? " · " : ""}${m.trip.transit(
                          (day.transitM / 1000).toFixed(0),
                          day.transitModes,
                        )}`}
                      {day.tracks.length > 1 && ` · ${m.trip.segments(day.tracks.length)}`}
                    </span>
                  </p>
                )}

                {/* One drawer each rather than one holding whichever panel is
                    open: swapping the contents of a single drawer would animate
                    the height between two panels while the old one is still on
                    screen, and tapping wind while temperature is open reads
                    better as the one closing and the other opening. */}
                <Collapsible open={panel === "wind" && wind !== undefined}>
                  {wind && <WindRose wind={wind} color={day.color} />}
                </Collapsible>
                <Collapsible open={panel === "temp" && riding !== undefined}>
                  {riding && <TemperaturePanel riding={riding} />}
                </Collapsible>
                <Collapsible open={panel === "rain" && riding !== undefined}>
                  {riding && <RainPanel riding={riding} weather={w} distanceM={day.distanceM} />}
                </Collapsible>

                {day.pieces.some((piece) => piece.profile.length > 1) && (
                  <ElevationProfile
                    pieces={day.pieces.map((piece) => piece.profile)}
                    color={day.color}
                    span={elevationSpan}
                    onScrub={(p) => mapHandle.current?.showScrub([p.lng, p.lat], day.color)}
                  />
                )}

                {day.notes.map((note, i) => (
                  <p key={i} className="mt-3 max-w-prose whitespace-pre-wrap leading-relaxed">
                    {note.text}
                    {trip.showAuthors && note.author && (
                      <span className="text-faint"> — {note.author}</span>
                    )}
                  </p>
                ))}

                {day.photos.length > 0 && (
                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {day.photos.map((photo, i) => (
                      <a
                        key={i}
                        href={photo.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={m.lightbox.open(day.dayNumber)}
                        onClick={(e) => {
                          // Leave the modified clicks alone: opening a photo in
                          // a new tab is a thing people do, and the href is real.
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          openByUrl(photo);
                        }}
                        className="group relative block cursor-zoom-in overflow-hidden rounded-lg bg-trail/50"
                      >
                        <LivePhoto
                          stillUrl={photo.thumbUrl}
                          motionUrl={photo.motionUrl}
                          alt={photo.caption ?? m.trip.photoAlt(day.dayNumber)}
                          liveLabel={m.lightbox.live}
                          className="aspect-[4/3] w-full transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                        {(photo.caption || (trip.showAuthors && photo.author)) && (
                          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6 text-xs text-white">
                            {photo.caption}
                            {trip.showAuthors && photo.author && (
                              <span className="opacity-75">
                                {photo.caption ? " — " : ""}
                                {photo.author}
                              </span>
                            )}
                          </span>
                        )}
                      </a>
                    ))}
                  </div>
                )}
                <DayGuestbook
                  dayNumber={day.dayNumber}
                  comments={day.comments}
                  color={day.color}
                  result={actionData?.dayNumber === day.dayNumber ? actionData : undefined}
                />
              </article>
            );
          })}
        </div>

        <footer className="mt-16 flex flex-wrap items-center justify-between gap-2 border-t border-trail pt-4 text-xs text-faint">
          <span>{m.footer}</span>
          <LanguageSwitcher />
        </footer>
      </main>

      <PhotoLightbox
        photos={photos}
        index={openPhoto}
        onIndex={setOpenPhoto}
        onClose={() => setOpenPhoto(null)}
        showAuthors={trip.showAuthors}
      />
    </div>
  );
}
