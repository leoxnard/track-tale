import { data, Link } from "react-router";
import type { Route } from "./+types/traveler.$slug";
import { supabase } from "../lib/supabase.server";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { intlTag, type Locale, type Messages } from "../lib/i18n";
import { useLocale, useMessages } from "../lib/locale";
import { isTransit } from "../lib/transport";

export async function loader({ params }: Route.LoaderArgs) {
  const db = supabase();

  const { data: user } = await db
    .from("users")
    .select("telegram_id, display_name")
    .eq("traveler_slug", params.slug)
    .maybeSingle();
  if (!user) throw data("Not found", { status: 404 });

  const { data: tripRows } = await db
    .from("trips")
    .select(
      "id, name, start_date, end_date, share_slug, og_path, days(day_number, track_segments(distance_m, elevation_up, sport))",
    )
    .eq("owner_telegram_id", user.telegram_id)
    .order("start_date", { ascending: false });

  const storage = db.storage.from("photos");
  const trips = (tripRows ?? [])
    .map((t) => {
      // What was ridden, so a leg taken by train doesn't pad a life's mileage.
      const segments = t.days
        .flatMap(
          (d) =>
            (d as {
              track_segments: { distance_m: number; elevation_up: number; sport: string | null }[];
            }).track_segments,
        )
        .filter((s) => !isTransit(s.sport));
      return {
        name: t.name,
        slug: t.share_slug,
        startDate: t.start_date,
        endDate: t.end_date,
        km: segments.reduce((s, x) => s + x.distance_m, 0) / 1000,
        up: segments.reduce((s, x) => s + x.elevation_up, 0),
        days: t.days.filter(
          (d) => (d as { track_segments: unknown[] }).track_segments.length > 0,
        ).length,
        cardUrl: t.og_path ? storage.getPublicUrl(t.og_path).data.publicUrl : null,
      };
    })
    // A trip with nothing in it yet is noise on a page meant for looking back.
    .filter((t) => t.days > 0);

  return {
    name: user.display_name,
    trips,
    totalKm: trips.reduce((s, t) => s + t.km, 0),
    totalUp: trips.reduce((s, t) => s + t.up, 0),
    totalDays: trips.reduce((s, t) => s + t.days, 0),
  };
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData ? `${loaderData.name} — TrackTale` : "TrackTale" },
    { name: "robots", content: "noindex, nofollow" },
  ];
}

function formatRange(start: string, end: string | null, locale: Locale, m: Messages): string {
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
  const s = new Date(start + "T00:00:00").toLocaleDateString(intlTag(locale), opts);
  if (!end) return m.trip.since(s);
  const e = new Date(end + "T00:00:00").toLocaleDateString(intlTag(locale), opts);
  return `${s} – ${e}`;
}

export default function TravelerPage({ loaderData, params }: Route.ComponentProps) {
  const { name, trips, totalKm, totalUp, totalDays } = loaderData;
  const locale = useLocale();
  const m = useMessages();
  const range = (start: string, end: string | null) => formatRange(start, end, locale, m);

  return (
    <main className="mx-auto max-w-4xl px-4 py-10">
      <header className="border-b border-trail pb-6">
        <h1 className="font-display text-3xl font-semibold text-pine sm:text-4xl">
          {m.traveler.journeys.before && (
            <span className="text-faint">{m.traveler.journeys.before}</span>
          )}
          {name}
          {m.traveler.journeys.after && (
            <span className="text-faint">{m.traveler.journeys.after}</span>
          )}
        </h1>
        {trips.length > 0 && (
          <p className="mt-2 text-faint">
            {totalKm.toFixed(0)} km ·{" "}
            {m.trip.climbed(Math.round(totalUp).toLocaleString(intlTag(locale)))} ·{" "}
            {m.traveler.daysOnRoad(totalDays)} · {m.traveler.trips(trips.length)}
          </p>
        )}
        {trips.length > 0 && (
          <Link
            to={`/traveler/${params.slug}/map`}
            className="mt-4 inline-flex rounded-full border border-trail px-3 py-1 text-sm font-bold text-pine hover:border-pine-soft focus-visible:outline-2 focus-visible:outline-pine"
          >
            {m.traveler.map}
          </Link>
        )}
      </header>

      {trips.length === 0 ? (
        <p className="mt-10 text-faint">{m.traveler.noTrips}</p>
      ) : (
        <ul className="mt-8 grid gap-6 sm:grid-cols-2">
          {trips.map((trip) => (
            <li key={trip.slug}>
              <Link
                to={`/t/${trip.slug}`}
                className="group block overflow-hidden rounded-xl border border-trail transition hover:border-pine-soft"
              >
                {/* Crop off the card's caption band — the name and stats are
                    already below, and the route is what's worth showing. */}
                {trip.cardUrl ? (
                  <img
                    src={trip.cardUrl}
                    alt=""
                    loading="lazy"
                    className="aspect-[1200/462] w-full bg-trail/40 object-cover object-top"
                  />
                ) : (
                  <div className="aspect-[1200/462] w-full bg-trail/40" />
                )}
                <div className="px-4 py-3">
                  <h2 className="font-display text-lg font-semibold text-pine group-hover:underline">
                    {trip.name}
                  </h2>
                  <p className="text-sm text-faint">{range(trip.startDate, trip.endDate)}</p>
                  <p className="mt-1 text-sm">
                    {trip.km.toFixed(0)} km
                    <span className="text-faint">
                      {" "}
                      · ↑ {Math.round(trip.up)} m · {m.trip.days(trip.days)}
                    </span>
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <footer className="mt-16 flex flex-wrap items-center justify-between gap-2 border-t border-trail pt-4 text-xs text-faint">
        <span>{m.footer}</span>
        <LanguageSwitcher />
      </footer>
    </main>
  );
}
