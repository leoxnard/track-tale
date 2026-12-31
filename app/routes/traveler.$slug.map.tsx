import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { data, Link } from "react-router";
import type { Route } from "./+types/traveler.$slug.map";
import { supabase } from "../lib/supabase.server";
import { fromGeoJson, simplify, toGeoJson, type TrackGeoJson } from "../lib/track";
import { transitMode } from "../lib/transport";
import { byPhotoTime } from "../lib/photo-order";
import { formatDayDate } from "../lib/i18n";
import { useLocale, useMessages } from "../lib/locale";
import { MapToggle, TripMap, type MapDay, type MapHandle } from "../components/TripMap";
import { PhotoLightbox, type LightboxPhoto } from "../components/PhotoLightbox";

/**
 * Every tour a traveller created, on one map and nothing else.
 *
 * The same map the family page pins to its top, so routes, day colours and
 * photo markers read exactly as they do there. A tap on a line names the tour
 * it belongs to and offers the way in.
 */

/**
 * How far a drawn line may stray from the recorded one, in metres.
 *
 * A trip page ships up to 4 000 points a segment, clock and altitude included,
 * because it charts them. Here only the line is drawn, and it is drawn for every
 * tour at once: a few metres is under a pixel until the map is closer in than
 * an overview is ever read.
 */
const LINE_TOLERANCE_M = 5;

/** The line alone: no clock, no altitude, no point the eye would miss. */
function lineOnly(geojson: TrackGeoJson): TrackGeoJson {
  return toGeoJson(
    simplify(fromGeoJson(geojson), LINE_TOLERANCE_M).map(({ lat, lng }) => ({ lat, lng })),
  );
}

export async function loader({ params }: Route.LoaderArgs) {
  const db = supabase();

  const { data: user } = await db
    .from("users")
    .select("telegram_id, display_name")
    .eq("traveler_slug", params.slug)
    .maybeSingle();
  if (!user) throw data("Not found", { status: 404 });

  const { data: tripRows, error } = await db
    .from("trips")
    .select(
      "name, share_slug, days(day_number, date, color, track_segments(geojson, sport), media(storage_path, thumb_path, motion_path, caption, matched_lat, matched_lng, telegram_date, taken_at, created_at, author_name))",
    )
    .eq("owner_telegram_id", user.telegram_id)
    .order("start_date");
  if (error) throw data("Could not load the tours", { status: 500 });

  const storage = db.storage.from("photos");
  const publicUrl = (path: string) => storage.getPublicUrl(path).data.publicUrl;

  const trips = (tripRows ?? []).map((t) => ({
    name: t.name,
    slug: t.share_slug,
    days: [...t.days]
      .sort((a, b) => a.day_number - b.day_number)
      .map((d) => ({
        dayNumber: d.day_number,
        date: d.date,
        color: d.color,
        tracks: d.track_segments.map((s) => ({
          geojson: lineOnly(s.geojson as TrackGeoJson),
          mode: transitMode(s.sport),
        })),
        // Only what can be put on a map: there is no list here for the rest.
        photos: d.media
          .filter((p) => p.matched_lat !== null && p.matched_lng !== null)
          .sort(byPhotoTime)
          .map((p) => ({
            url: publicUrl(p.storage_path),
            thumbUrl: publicUrl(p.thumb_path ?? p.storage_path),
            motionUrl: p.motion_path ? publicUrl(p.motion_path) : null,
            caption: p.caption,
            lat: p.matched_lat,
            lng: p.matched_lng,
            author: p.author_name,
          })),
      })),
  }));

  return { name: user.display_name, trips };
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData ? `${loaderData.name} — TrackTale` : "TrackTale" },
    { name: "robots", content: "noindex, nofollow" },
  ];
}

/** What a tap on a line found out: the tour, and which of its days. */
interface Stage {
  trip: { name: string; slug: string };
  dayNumber: number;
  date: string;
  color: string;
}

export default function AllToursMap({ loaderData, params }: Route.ComponentProps) {
  const { trips } = loaderData;
  const locale = useLocale();
  const m = useMessages();
  const mapHandle = useRef<MapHandle | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [terrain, setTerrain] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [openPhoto, setOpenPhoto] = useState<number | null>(null);

  const { days, stages, photos } = useMemo(() => {
    const days: MapDay[] = [];
    const stages: Stage[] = [];
    const photos: LightboxPhoto[] = [];
    for (const trip of trips) {
      for (const day of trip.days) {
        // Numbered straight through, so the index is also the way back from a
        // tapped line to the tour it came from.
        days.push({ ...day, dayNumber: stages.length });
        stages.push({ trip, dayNumber: day.dayNumber, date: day.date, color: day.color });
        for (const photo of day.photos) {
          photos.push({ ...photo, dayNumber: day.dayNumber, tripName: trip.name });
        }
      }
    }
    return { days, stages, photos };
  }, [trips]);

  const openByUrl = useCallback(
    (photo: { url: string }) => {
      const at = photos.findIndex((p) => p.url === photo.url);
      if (at !== -1) setOpenPhoto(at);
    },
    [photos],
  );

  const hasMap = days.some((d) => d.tracks.length > 0);
  const stage = selected === null ? null : stages[selected];

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-trail/40">
      {!hasMap ? (
        <p className="flex h-full items-center justify-center px-6 text-center text-faint">
          {m.traveler.noTrips}
        </p>
      ) : mounted ? (
        <TripMap
          days={days}
          handleRef={mapHandle}
          terrain={terrain}
          wheelZoom
          onPhoto={openByUrl}
          onDay={setSelected}
          m={m}
        />
      ) : (
        <p className="flex h-full items-center justify-center text-faint">{m.trip.loadingMap}</p>
      )}

      {/* Below the notch: the page runs under it, and the map may, but a button
          there could not be pressed. */}
      <div
        className="absolute left-2 flex flex-col items-start gap-2"
        style={{ top: "calc(env(safe-area-inset-top) + 0.5rem)" }}
      >
        <Link
          to={`/traveler/${params.slug}`}
          className="rounded-full border border-trail bg-paper px-2.5 py-1 text-xs font-bold text-pine shadow-sm hover:border-pine-soft focus-visible:outline-2 focus-visible:outline-pine"
        >
          ← {m.traveler.trips(trips.length)}
        </Link>
        {hasMap && (
          <>
            <MapToggle on={terrain} onToggle={() => setTerrain((on) => !on)} hint={m.trip.terrainHint}>
              <span aria-hidden>⛰️</span> {m.trip.terrain}
            </MapToggle>
            <button
              type="button"
              onClick={() => mapHandle.current?.resetView()}
              aria-label={m.traveler.map}
              title={m.traveler.map}
              className="rounded-full border border-trail bg-paper px-2.5 py-1 text-xs font-bold text-pine shadow-sm hover:border-pine-soft focus-visible:outline-2 focus-visible:outline-pine"
            >
              <span aria-hidden>⤢</span>
            </button>
          </>
        )}
      </div>

      {stage && (
        <div
          className="absolute inset-x-3 mx-auto flex max-w-md items-center gap-3 rounded-xl border border-trail bg-paper px-4 py-3 shadow-lg"
          // Clear of the attribution line as well as the home bar.
          style={{ bottom: "calc(env(safe-area-inset-bottom) + 2.75rem)" }}
        >
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: stage.color }} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-display font-semibold text-pine">{stage.trip.name}</p>
            <p className="truncate text-sm text-faint">
              {m.trip.day(stage.dayNumber)} · {formatDayDate(stage.date, locale)}
            </p>
          </div>
          <Link
            to={`/t/${stage.trip.slug}`}
            className="shrink-0 rounded-full bg-pine px-3 py-1.5 text-sm font-bold text-paper hover:bg-pine-soft focus-visible:outline-2 focus-visible:outline-pine"
          >
            {m.traveler.openTrip}
          </Link>
        </div>
      )}

      <PhotoLightbox
        photos={photos}
        index={openPhoto}
        onIndex={setOpenPhoto}
        onClose={() => setOpenPhoto(null)}
        showAuthors={false}
      />
    </main>
  );
}
