import { useEffect, useRef } from "react";
import type { TrackGeoJson } from "../lib/track";
import type { TransitMode } from "../lib/transport";
import { BIN_COLORS } from "../lib/wind";
import { channelFor, placeArrow, type WindSample } from "../lib/wind-field";
import { BADGE_PX, drawVehicleBadge } from "../lib/vehicle-canvas";
import type { Messages } from "../lib/i18n";
import type { ViewerDay, ViewerLive, ViewerPhoto } from "../routes/t.$slug";
import "maplibre-gl/dist/maplibre-gl.css";

/**
 * Photo markers are thumbnails up close and plain dots once the map is pulled
 * back — at whole-trip zoom a day's photos sit on top of each other and the
 * route disappears under them, so past a point the useful thing is *where* the
 * photos are, not what they show.
 *
 * The switch is on real-world scale rather than a zoom number, because a zoom
 * level covers a very different distance in Scotland than at the equator.
 */
const PHOTO_DOT_ABOVE_M_PER_CM = 10_000;
/** Metres per CSS pixel at zoom 0, for MapLibre's 512 px tiles. */
const METERS_PER_PIXEL_Z0 = 40_075_016.686 / 512;
const CSS_PX_PER_CM = 96 / 2.54;

function metersPerCm(map: import("maplibre-gl").Map): number {
  const atEquator = METERS_PER_PIXEL_Z0 / 2 ** map.getZoom();
  const metersPerPixel = atEquator * Math.cos((map.getCenter().lat * Math.PI) / 180);
  return metersPerPixel * CSS_PX_PER_CM;
}

const SHARED_MARKER_STYLE =
  "display:block;border-radius:50%;box-sizing:border-box;transition:width .15s,height .15s,border-width .15s";

const photoThumbStyle = (thumbUrl: string) =>
  `${SHARED_MARKER_STYLE};width:26px;height:26px;border:2px solid #fff;` +
  `box-shadow:0 1px 4px rgba(0,0,0,.4);background:url(${JSON.stringify(thumbUrl)}) center/cover`;

/** The collapsed state: a dot in the day's own colour, so it still reads as
 * belonging to that leg of the route. */
const photoDotStyle = (color: string) =>
  `${SHARED_MARKER_STYLE};width:10px;height:10px;border:2px solid #fff;` +
  `box-shadow:0 1px 3px rgba(0,0,0,.35);background:${color}`;

/**
 * The locomotive the tour profile draws, on a canvas the map can repeat along
 * a line — MapLibre puts images on a line, not components.
 *
 * A disc of the page's own paper, ringed in the day's colour, so it sits in
 * the hatched railway rather than on top of it. Just the engine: the line
 * underneath already reads as a railway, and a train long enough to mean
 * anything would have to be redrawn at every zoom.
 */
function ensureVehicleBadge(
  map: import("maplibre-gl").Map,
  mode: TransitMode,
  color: string,
): string | null {
  const id = `transit-${mode}-${color}`;
  if (map.hasImage(id)) return id;

  // Drawn at twice the size and handed over as such, so it stays crisp on the
  // phone screens most of these pages are read on.
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = BADGE_PX * scale;
  canvas.height = BADGE_PX * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.scale(scale, scale);
  drawVehicleBadge(ctx, { mode, color });

  map.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale });
  return id;
}

/**
 * Signposted cycle routes from OpenStreetMap, rendered by Waymarked Trails as
 * transparent tiles: the international routes (EuroVelo and friends) in red,
 * national in blue, regional and local paler. It answers the question a family
 * link keeps raising — "is that an actual cycle route they're on?" — without
 * replacing the quiet basemap the day colours are drawn to stand out against.
 */
const CYCLE_TILES = "https://tile.waymarkedtrails.org/cycling/{z}/{x}/{y}.png";
const CYCLE_ATTRIBUTION =
  '<a href="https://cycling.waymarkedtrails.org/" target="_blank" rel="noreferrer">Waymarked Trails</a> (CC BY-SA 3.0)';
const CYCLE_LAYER = "cycle-routes";

/**
 * Ground heights, from Mapterhorn: open data, no key, and served with the CORS
 * header a height tile needs because the browser has to read its pixels.
 * Only fetched once 3D is switched on.
 */
const DEM_TILES = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp";
/** As deep as the coverage is worldwide; beyond it MapLibre stretches the last. */
const DEM_MAX_ZOOM = 12;
const DEM_ATTRIBUTION =
  '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noreferrer">© Mapterhorn</a>';
const TERRAIN_SOURCE = "terrain-dem";
/** Its own source beside the terrain's: MapLibre renders both better when they
 *  do not share one, and the tiles come out of the HTTP cache the second time. */
const HILLSHADE_LAYER = "terrain-hillshade";
/** A little taller than life, or a day's worth of hills reads as flat. */
const TERRAIN_EXAGGERATION = 1.4;

/** How far from a line a tap still counts as being on it. */
const TAP_REACH_PX = 12;

const WIND_LAYER = "wind-field";
/** As many arrows as are drawn at once, whatever the zoom asks for. Beyond this
 *  the channel is a texture rather than a reading, and the frame gets slower for
 *  a picture that says less. */
const WIND_MAX_ARROWS = 450;

/**
 * The arrow the wind channel is drawn with — one per speed class, in the same
 * colours as the rose's petals, so the map and the figure agree.
 *
 * Drawn on a canvas rather than shipped as files: it is five little images that
 * depend on the palette, and generating them keeps them in step with it.
 * Pointing north, because `icon-rotate` turns clockwise from there.
 */
function ensureWindArrow(map: import("maplibre-gl").Map, bin: number): string {
  const id = `wind-arrow-${bin}`;
  if (map.hasImage(id)) return id;
  const scale = 2;
  const size = 22;
  const canvas = document.createElement("canvas");
  canvas.width = size * scale;
  canvas.height = size * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return id;
  ctx.scale(scale, scale);
  const shaft = new Path2D();
  shaft.moveTo(size / 2, size - 3);
  shaft.lineTo(size / 2, 8);
  const head = new Path2D();
  head.moveTo(size / 2, 2);
  head.lineTo(size / 2 + 6, 11);
  head.lineTo(size / 2, 8.5);
  head.lineTo(size / 2 - 6, 11);
  head.closePath();

  // A halo of paper first, so an arrow keeps its shape lying on top of the day's
  // own line and over whatever the basemap puts underneath.
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = "#fbfaf7";
  ctx.lineWidth = 5.4;
  ctx.stroke(shaft);
  ctx.stroke(head);

  ctx.strokeStyle = BIN_COLORS[bin];
  ctx.fillStyle = BIN_COLORS[bin];
  ctx.lineWidth = 2.6;
  ctx.stroke(shaft);
  ctx.fill(head);
  map.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale });
  return id;
}

export type MapHandle = {
  flyToDay: (dayNumber: number) => void;
  /** Zoom back out to the whole journey, plan included. */
  resetView: () => void;
  /** Close in on the live position, which is a speck at whole-tour zoom. */
  flyToLive: () => void;
  setCycleRoutes: (visible: boolean) => void;
  setWind: (visible: boolean) => void;
  setTerrain: (visible: boolean) => void;
  showScrub: (lngLat: [number, number] | null, color: string) => void;
};

/**
 * The part of a day the map draws. A `ViewerDay` is one already; the map of all
 * tours builds its own, numbered straight through instead of per trip, because
 * `dayNumber` names the layers and two trips both have a day 1.
 */
export type MapDay = Pick<ViewerDay, "dayNumber" | "color" | "tracks" | "photos">;

/** One of the round switches lying on the map. */
export function MapToggle({
  on,
  onToggle,
  hint,
  children,
}: {
  on: boolean;
  onToggle: () => void;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      // Opaque, for the same reason the day ribbon is: a translucent or blurred
      // surface inside the sticky map shell makes Safari composite the map
      // canvas through it.
      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold shadow-sm focus-visible:outline-2 focus-visible:outline-pine ${
        on ? "border-pine bg-pine text-paper" : "border-trail bg-paper text-pine hover:border-pine-soft"
      }`}
      title={hint}
    >
      {children}
    </button>
  );
}

const NO_PLAN: TrackGeoJson[] = [];
const NO_WIND: WindSample[] = [];

export function TripMap({
  days,
  plan = NO_PLAN,
  live,
  handleRef,
  cycleRoutes = false,
  wind = false,
  windArrows = NO_WIND,
  terrain,
  wheelZoom = false,
  onPhoto,
  onDay,
  m,
}: {
  days: MapDay[];
  plan?: TrackGeoJson[];
  live?: ViewerLive | null;
  handleRef: React.MutableRefObject<MapHandle | null>;
  /** Whether the cycle-route overlay is switched on. */
  cycleRoutes?: boolean;
  /** Whether the wind channel is switched on. */
  wind?: boolean;
  /** The whole trip's wind field, built once by the page. */
  windArrows?: WindSample[];
  /** Whether the ground is drawn in relief. */
  terrain: boolean;
  /** Let a plain wheel zoom — only right where the map is the whole page. */
  wheelZoom?: boolean;
  /** Open a photo marker in the lightbox instead of navigating to the file. */
  onPhoto: (photo: ViewerPhoto) => void;
  /** A tap on a day's line, or null for one that hit none. */
  onDay?: (dayNumber: number | null) => void;
  m: Messages;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Read through a ref rather than an effect dependency: toggling the overlay
  // must not tear the map down and rebuild it. The ref also carries the choice
  // across a rebuild triggered by anything else, so the overlay doesn't
  // silently switch itself off.
  const cycleRef = useRef(cycleRoutes);
  cycleRef.current = cycleRoutes;
  const windRef = useRef(wind);
  windRef.current = wind;
  const terrainRef = useRef(terrain);
  terrainRef.current = terrain;

  useEffect(() => {
    handleRef.current?.setCycleRoutes(cycleRoutes);
  }, [cycleRoutes, handleRef]);

  useEffect(() => {
    handleRef.current?.setWind(wind);
  }, [wind, handleRef]);

  useEffect(() => {
    handleRef.current?.setTerrain(terrain);
  }, [terrain, handleRef]);

  useEffect(() => {
    let disposed = false;
    let map: import("maplibre-gl").Map | undefined;
    // Declared out here so the cleanup can stop the wind animation: everything
    // that starts it lives inside the async body, which the cleanup cannot see
    // into.
    let windFrame = 0;
    let detachWind = () => {};
    let detachWheel = () => {};

    (async () => {
      const maplibregl = (await import("maplibre-gl")).default;
      if (disposed || !containerRef.current) return;

      const allCoords = [
        ...plan.flatMap((p) => p.geometry.coordinates),
        ...days.flatMap((d) => d.tracks.flatMap((t) => t.geojson.geometry.coordinates)),
        ...(live?.coords ?? []),
      ];
      if (allCoords.length === 0) return;

      const bounds = allCoords.reduce(
        (b, c) => b.extend(c as [number, number]),
        new maplibregl.LngLatBounds(allCoords[0] as [number, number], allCoords[0] as [number, number]),
      );

      map = new maplibregl.Map({
        container: containerRef.current,
        style: "https://tiles.openfreemap.org/styles/liberty",
        bounds,
        fitBoundsOptions: { padding: 48 },
        attributionControl: { compact: true },
        // Deliberately *not* `cooperativeGestures`. That setting asks for two
        // fingers before the map moves at all, which is the safe answer for a
        // map dropped into the middle of a long article — and the wrong one
        // here, where the map is the thing being read and one finger is what
        // everybody tries first. The cost is that a finger starting on the map
        // pans it instead of scrolling the page; the map only ever covers the
        // top half of the screen, so there is always somewhere else to push
        // off from.
        //
        // The wheel is the other half of that setting, and it stays off: the
        // map is pinned to the top of the page, so on a laptop the pointer sits
        // over it for most of the way down the trip, and a plain scroll there
        // has to keep scrolling the page rather than zooming the map. Zooming
        // is the +/− buttons, a double click, or two fingers.
        scrollZoom: wheelZoom,
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }));

      // …with one exception: a pinch on a trackpad, and a held Ctrl or ⌘, both
      // reach the page as a wheel event with `ctrlKey` set, and both mean zoom
      // in anybody's hands. Switching the handler on in the capture phase gets
      // it enabled before MapLibre's own listener on the canvas below sees the
      // very same event, so the gesture works from its first notch rather than
      // its second.
      const container = containerRef.current;
      const onWheel = (e: WheelEvent) => {
        if (wheelZoom || e.ctrlKey || e.metaKey) map?.scrollZoom.enable();
        else map?.scrollZoom.disable();
      };
      container.addEventListener("wheel", onWheel, { capture: true, passive: true });
      detachWheel = () => container.removeEventListener("wheel", onWheel, { capture: true });

      // The `skin` is ours to restyle; the element around it belongs to
      // MapLibre, which positions markers by writing an inline transform onto
      // it. Restyling that element with `cssText` wipes the transform, and
      // every marker drops into the top-left corner of the map until the next
      // camera move puts it back — which looked like one stray dot on load,
      // because they all land in the same place.
      const photoMarkers: { skin: HTMLElement; thumbUrl: string; color: string }[] = [];
      // Only touch the DOM when the answer actually changes — this runs on
      // every frame of a pan.
      let showingDots: boolean | null = null;
      const applyPhotoScale = () => {
        if (!map || photoMarkers.length === 0) return;
        const dots = metersPerCm(map) > PHOTO_DOT_ABOVE_M_PER_CM;
        if (dots === showingDots) return;
        showingDots = dots;
        for (const marker of photoMarkers) {
          marker.skin.style.cssText = dots
            ? photoDotStyle(marker.color)
            : photoThumbStyle(marker.thumbUrl);
        }
      };

      map.on("load", () => {
        if (!map) return;

        // First of everything we add, so the tour's own lines stay on top of
        // the route network rather than being lost in it.
        map.addSource(CYCLE_LAYER, {
          type: "raster",
          tiles: [CYCLE_TILES],
          tileSize: 256,
          maxzoom: 18,
          attribution: CYCLE_ATTRIBUTION,
        });
        map.addLayer({
          id: CYCLE_LAYER,
          type: "raster",
          source: CYCLE_LAYER,
          // Full strength would out-shout the day colours; half lets the
          // network read as context under them.
          paint: { "raster-opacity": 0.55 },
          layout: { visibility: cycleRef.current ? "visible" : "none" },
        });

        // Under every line as well: shading painted over a day's colour would
        // change what the colour means.
        for (const id of [TERRAIN_SOURCE, HILLSHADE_LAYER]) {
          map.addSource(id, {
            type: "raster-dem",
            tiles: [DEM_TILES],
            encoding: "terrarium",
            tileSize: 512,
            maxzoom: DEM_MAX_ZOOM,
            attribution: DEM_ATTRIBUTION,
          });
        }
        map.addLayer({
          id: HILLSHADE_LAYER,
          type: "hillshade",
          source: HILLSHADE_LAYER,
          paint: { "hillshade-exaggeration": 0.25 },
          layout: { visibility: "none" },
        });

        // The wind channel goes on next, still under the tour's own lines: it
        // is weather around the route, not a thing to read the route through.
        for (let bin = 0; bin < BIN_COLORS.length; bin++) ensureWindArrow(map, bin);
        map.addSource(WIND_LAYER, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: WIND_LAYER,
          type: "symbol",
          source: WIND_LAYER,
          layout: {
            "icon-image": ["concat", "wind-arrow-", ["to-string", ["get", "bin"]]],
            "icon-rotate": ["get", "deg"],
            // Turn with the map, since the angle is the whole content, and let
            // them sit as close together as the field asks: the thinning by
            // zoom is what keeps the channel legible, not collision.
            "icon-rotation-alignment": "map",
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
            // Slightly *larger* when zoomed out, not smaller. Shrinking them
            // there was backwards: that is the view where an arrow has the
            // least to sit against and the most work to do.
            "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 1, 15, 0.85],
            visibility: windRef.current ? "visible" : "none",
          },
          paint: { "icon-opacity": ["get", "o"] },
        });

        plan.forEach((segment, i) => {
          map!.addSource(`plan-${i}`, { type: "geojson", data: segment });
          map!.addLayer({
            id: `plan-${i}`,
            type: "line",
            source: `plan-${i}`,
            paint: { "line-color": "#9aa59e", "line-width": 3, "line-dasharray": [2, 2] },
            layout: { "line-cap": "round" },
          });
        });

        for (const day of days) {
          day.tracks.forEach((track, i) => {
            const id = `day-${day.dayNumber}-${i}`;
            map!.addSource(id, { type: "geojson", data: track.geojson });
            map!.addLayer({
              id,
              type: "line",
              source: id,
              paint: {
                "line-color": day.color,
                // A travelled leg is thinner, so the sleepers laid over it
                // below read as hatching rather than as a striped rope.
                "line-width": track.mode ? 3 : 4,
              },
              layout: track.mode
                ? { "line-cap": "butt", "line-join": "round" }
                : { "line-cap": "round", "line-join": "round" },
            });
            // The railway symbol every map uses: the line in the day's colour,
            // cross-hatched in white. It keeps the leg part of day 7 while
            // saying at a glance that this stretch was not ridden. Dash lengths
            // are multiples of the line width, so the hatching keeps its
            // proportions at every zoom.
            if (track.mode) {
              map!.addLayer({
                id: `${id}-hatch`,
                type: "line",
                source: id,
                paint: {
                  "line-color": "#ffffff",
                  "line-width": 3,
                  "line-dasharray": [0.7, 0.7],
                },
                layout: { "line-cap": "butt", "line-join": "round" },
              });

              // …and the vehicle itself, riding the line at intervals.
              const icon = ensureVehicleBadge(map!, track.mode, day.color);
              if (icon) {
                map!.addLayer({
                  id: `${id}-glyph`,
                  type: "symbol",
                  source: id,
                  layout: {
                    "icon-image": icon,
                    "symbol-placement": "line",
                    "symbol-spacing": 100,
                    // Upright whatever the line is doing: a locomotive aligned
                    // to the map runs backwards and upside down half the time.
                    "icon-rotation-alignment": "viewport",
                    "icon-allow-overlap": false,
                    "icon-padding": 6,
                  },
                });
              }
            }
          });

          for (const photo of day.photos) {
            if (photo.lat === null || photo.lng === null) continue;
            // Still an anchor, so a middle-click or long-press offers the file
            // the way any other link would — the plain click opens the viewer.
            const el = document.createElement("a");
            el.href = photo.url;
            el.target = "_blank";
            el.rel = "noreferrer";
            el.title = photo.caption ?? m.trip.photo;
            el.addEventListener("click", (event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              onPhoto(photo);
            });
            // Nothing but layout on the anchor: it is MapLibre's to position,
            // and the look lives on the span inside it.
            el.style.cssText = "display:block;line-height:0";
            const skin = document.createElement("span");
            skin.style.cssText = photoThumbStyle(photo.thumbUrl);
            el.appendChild(skin);
            new maplibregl.Marker({ element: el }).setLngLat([photo.lng, photo.lat]).addTo(map!);
            photoMarkers.push({ skin, thumbUrl: photo.thumbUrl, color: day.color });
          }
        }

        applyPhotoScale();
        // Latitude moves the scale as much as zoom does, so watch the whole
        // camera rather than just the zoom level.
        map.on("move", applyPhotoScale);

        // Today's ride, straight from Garmin: drawn on top of the finished days
        // because it is the bit anyone opening the page right now cares about.
        if (live && live.coords.length > 1) {
          map.addSource("live-track", {
            type: "geojson",
            data: {
              type: "Feature",
              properties: {},
              geometry: { type: "LineString", coordinates: live.coords },
            },
          });
          map.addLayer({
            id: "live-track",
            type: "line",
            source: "live-track",
            paint: { "line-color": "#d64533", "line-width": 4, "line-dasharray": [3, 1.5] },
            layout: { "line-cap": "round", "line-join": "round" },
          });
        }
        if (live?.current) {
          const el = document.createElement("div");
          el.title = m.trip.livePosition;
          el.style.cssText =
            "width:18px;height:18px;border-radius:50%;background:#d64533;border:3px solid #fff;box-shadow:0 0 0 rgba(214,69,51,.7);animation:tt-pulse 2s infinite";
          new maplibregl.Marker({ element: el }).setLngLat(live.current).addTo(map);
        }

        // The wind goes on top of everything the map draws. It was added early,
        // under the tour's own lines, on the reasoning that the route is the
        // subject — but a half-transparent arrow beneath a 5 px coloured line is
        // simply not there, and the arrows are the whole point of switching the
        // overlay on. The halo around each one is what lets them sit over the
        // line without burying it.
        map.moveLayer(WIND_LAYER);

        // Only now do the source and the layer exist, so an overlay switched on
        // while the style was still loading gets its first frame here rather
        // than never: `setWind` ran too early to find anything to draw into.
        if (windRef.current) drawWind();
        if (terrainRef.current) applyTerrain(true);
      });

      if (onDay) {
        const dayAt = new Map<string, number>();
        for (const day of days) {
          day.tracks.forEach((_, i) => dayAt.set(`day-${day.dayNumber}-${i}`, day.dayNumber));
        }
        map.on("click", (e) => {
          // A tap on a photo bubbles up to the map too, and it was the photo
          // that was meant.
          if (!map || e.originalEvent.target !== map.getCanvas()) return;
          // A finger is wider than a 4 px line, so ask for a patch around it.
          const { x, y } = e.point;
          const layers = [...dayAt.keys()].filter((id) => map!.getLayer(id));
          const hit = map.queryRenderedFeatures(
            [
              [x - TAP_REACH_PX, y - TAP_REACH_PX],
              [x + TAP_REACH_PX, y + TAP_REACH_PX],
            ],
            { layers },
          )[0];
          onDay(hit ? (dayAt.get(hit.layer.id) ?? null) : null);
        });
      }

      const applyTerrain = (visible: boolean) => {
        // Like the overlays: before the style is in there is nothing to set,
        // and the load handler picks the choice up from the ref.
        if (!map?.getLayer(HILLSHADE_LAYER)) return;
        map.setLayoutProperty(HILLSHADE_LAYER, "visibility", visible ? "visible" : "none");
        map.setTerrain(visible ? { source: TERRAIN_SOURCE, exaggeration: TERRAIN_EXAGGERATION } : null);
        // Relief seen from straight above looks like no relief at all, so the
        // switch tilts the camera as well — and puts it back, north up.
        map.easeTo(visible ? { pitch: 60, duration: 900 } : { pitch: 0, bearing: 0, duration: 900 });
      };

      // One reusable marker follows the elevation chart as it's scrubbed.
      const scrubEl = document.createElement("div");
      scrubEl.style.cssText =
        "width:16px;height:16px;border-radius:50%;border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.45);transition:background .15s";
      const scrubMarker = new maplibregl.Marker({ element: scrubEl });
      let scrubAttached = false;

      /**
       * The channel's animation.
       *
       * The positions and opacities change every frame, so this rewrites the
       * source rather than styling it: there is no paint property that can
       * carry a per-arrow drift. What keeps that affordable is throwing most of
       * the field away first — everything off screen, and everything above the
       * detail level this zoom asks for — so a few hundred features are rebuilt
       * per frame rather than fifteen thousand.
       *
       * The loop only runs while the overlay is on, and stops itself when the
       * tab is hidden, because an invisible animation is pure battery.
       */
      const drawWind = () => {
        windFrame = 0;
        if (!map || !windRef.current || !map.getSource(WIND_LAYER)) return;
        const now = performance.now();
        // Thinned by real scale, not by zoom number: a zoom level covers a very
        // different distance in Scotland than at the equator, and the channel
        // should read the same in both.
        const channel = channelFor(metersPerCm(map) / CSS_PX_PER_CM);
        // Room for a sample whose arrows sit a channel-width off the route and
        // then drift further, so nothing pops in at the edge of the screen.
        const reach = (channel.laneGapM * 4) / 111320;
        const b = map.getBounds();
        // A margin, so arrows drift in from off screen instead of appearing at
        // the edge.
        const west = b.getWest() - reach;
        const east = b.getEast() + reach;
        const south = b.getSouth() - reach;
        const north = b.getNorth() + reach;

        const onScreen = (sample: WindSample) =>
          sample.step % channel.fine === 0 &&
          sample.lng >= west &&
          sample.lng <= east &&
          sample.lat >= south &&
          sample.lat <= north;

        // A floor under the screen spacing, for a route that doubles back
        // through one valley and stacks a week of channels into one view.
        // Counted first and then taken every nth, rather than filled up and cut
        // off: stopping at the cap would draw the whole channel across the
        // first days of a trip and leave the last ones bare, which reads as
        // "no wind there" and is the one thing the overlay must not say.
        let candidates = 0;
        for (const sample of windArrows) if (onScreen(sample)) candidates++;
        const extra = Math.max(1, Math.ceil((candidates * channel.lanes.length) / WIND_MAX_ARROWS));

        const features: GeoJSON.Feature[] = [];
        let seen = 0;
        for (const sample of windArrows) {
          if (!onScreen(sample)) continue;
          if (seen++ % extra !== 0) continue;
          for (const lane of channel.lanes) {
            const { lat, lng, opacity } = placeArrow(sample, lane, channel, now);
            if (opacity <= 0.01) continue;
            features.push({
              type: "Feature",
              geometry: { type: "Point", coordinates: [lng, lat] },
              properties: { deg: sample.towardDeg, bin: sample.bin, o: opacity },
            });
          }
        }
        (map.getSource(WIND_LAYER) as import("maplibre-gl").GeoJSONSource).setData({
          type: "FeatureCollection",
          features,
        });
        if (!document.hidden) windFrame = requestAnimationFrame(drawWind);
      };
      const resumeWind = () => {
        if (!document.hidden && windRef.current && !windFrame) drawWind();
      };
      document.addEventListener("visibilitychange", resumeWind);
      detachWind = () => {
        if (windFrame) cancelAnimationFrame(windFrame);
        windFrame = 0;
        document.removeEventListener("visibilitychange", resumeWind);
      };

      handleRef.current = {
        showScrub(lngLat, color) {
          if (!map) return;
          if (!lngLat) {
            if (scrubAttached) {
              scrubMarker.remove();
              scrubAttached = false;
            }
            return;
          }
          scrubEl.style.background = color;
          scrubMarker.setLngLat(lngLat);
          if (!scrubAttached) {
            scrubMarker.addTo(map);
            scrubAttached = true;
          }
        },
        resetView() {
          map?.fitBounds(bounds, { padding: 48, duration: 900 });
        },
        flyToLive() {
          if (!map || !live?.current) return;
          map.flyTo({ center: live.current, zoom: 13, duration: 1200 });
        },
        setWind(visible) {
          if (!map?.getLayer(WIND_LAYER)) return;
          map.setLayoutProperty(WIND_LAYER, "visibility", visible ? "visible" : "none");
          if (visible) drawWind();
          else if (windFrame) {
            cancelAnimationFrame(windFrame);
            windFrame = 0;
          }
        },
        setTerrain: applyTerrain,
        setCycleRoutes(visible) {
          // A toggle during the style's first load has nothing to set yet; the
          // load handler reads the same ref and picks the choice up there.
          if (!map?.getLayer(CYCLE_LAYER)) return;
          map.setLayoutProperty(CYCLE_LAYER, "visibility", visible ? "visible" : "none");
        },
        flyToDay(dayNumber) {
          const day = days.find((d) => d.dayNumber === dayNumber);
          if (!day || !map) return;
          const coords = day.tracks.flatMap((t) => t.geojson.geometry.coordinates);
          if (coords.length === 0) return;
          const b = coords.reduce(
            (acc, c) => acc.extend(c as [number, number]),
            new maplibregl.LngLatBounds(coords[0] as [number, number], coords[0] as [number, number]),
          );
          map.fitBounds(b, { padding: 64, duration: 900 });
        },
      };
    })();

    return () => {
      disposed = true;
      detachWind();
      detachWheel();
      map?.remove();
      handleRef.current = null;
    };
  }, [days, plan, live, windArrows, handleRef, wheelZoom, onPhoto, onDay, m]);

  return <div ref={containerRef} className="h-full w-full" />;
}
