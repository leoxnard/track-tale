import { useCallback, useEffect, useRef } from "react";
import { useMessages } from "../lib/locale";
import { useLiveMotion } from "./live-motion";

/**
 * Full-screen viewer for the trip's photos.
 *
 * The gallery used to be plain links, so tapping a photo navigated away from
 * the trip to a bare image URL and the only way back was the browser's back
 * button — and seeing the next photo meant going back and tapping again. This
 * keeps the page where it is and makes the whole trip one sequence to walk
 * through, from the grid or from a marker on the map.
 *
 * The links stay real links underneath, so opening a photo in a new tab and
 * saving it still work; this only takes over the plain click.
 */

/** How far a finger has to travel sideways before it is paging and not tapping. */
const SWIPE_PX = 50;

/** The same, upwards or downwards, for the swipe that closes the viewer. */
const DISMISS_PX = 80;

/**
 * The two paging arrows, which have to be circles rather than the lozenges
 * padding alone produced: `rounded-full` on a box that is wider than it is tall
 * rounds the ends and leaves the sides straight. A fixed square is the only way
 * to get a circle out of it, and 2.75rem is both a comfortable thumb target and
 * about as big as the button can be without crowding a portrait photo.
 * Everything except the side it sits on, so the two cannot drift apart.
 */
const ARROW_BUTTON =
  "absolute z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-2xl leading-none text-white hover:bg-black/70 focus-visible:outline-2 focus-visible:outline-white";

export interface LightboxPhoto {
  url: string;
  thumbUrl: string;
  /** The three seconds behind a Live Photo, or null for an ordinary one. */
  motionUrl: string | null;
  caption: string | null;
  author: string | null;
  dayNumber: number;
  /** Which tour, where the photos of several are shown and "Day 3" is not enough. */
  tripName?: string;
}

interface Props {
  photos: LightboxPhoto[];
  /** Which photo is open, or null when the viewer is closed. */
  index: number | null;
  onIndex: (index: number) => void;
  onClose: () => void;
  /** Names are only worth showing when more than one person contributed. */
  showAuthors: boolean;
}

/**
 * The picture itself, and the motion behind it when there is any.
 *
 * A Live Photo plays once as it opens, which is the closest the web gets to the
 * moment on an iPhone where the picture you just tapped moves before it
 * settles. After that a single tap plays it through, and pressing and holding
 * plays it for as long as you hold — the gesture anyone with an iPhone already
 * has in their fingers. There is no link to protect here, so unlike the grid
 * tile a mouse gets the hold too.
 *
 * Its own component so that opening the next photo mounts a fresh one: keyed by
 * URL, the effect below runs again and the new photo plays itself, which a
 * shared video element would not do without tracking the change by hand.
 */
function LightboxFrame({ photo, alt }: { photo: LightboxPhoto; alt: string }) {
  const m = useMessages();
  const { videoRef, playing, start, stop, press } = useLiveMotion({
    holdWithMouse: true,
    playOnTap: true,
  });

  // Play once on opening, unless the reader has asked the system for less of
  // exactly this.
  useEffect(() => {
    if (!photo.motionUrl) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    start();
  }, [photo.motionUrl, start]);

  if (!photo.motionUrl) {
    return <img src={photo.url} alt={alt} className="max-h-full max-w-full object-contain" />;
  }

  return (
    <div
      className="relative flex max-h-full max-w-full select-none items-center justify-center [-webkit-touch-callout:none]"
      {...press}
    >
      <img
        src={photo.url}
        alt={alt}
        className="max-h-full max-w-full object-contain transition-opacity duration-200"
        style={playing ? { opacity: 0 } : undefined}
      />
      <video
        ref={videoRef}
        src={photo.motionUrl}
        muted
        playsInline
        preload="auto"
        onEnded={stop}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 h-full w-full object-contain transition-opacity duration-200 ${
          playing ? "opacity-100" : "opacity-0"
        }`}
      />
      <button
        type="button"
        onClick={start}
        aria-label={m.lightbox.livePlay}
        title={m.lightbox.liveHint}
        className={`absolute left-2 top-2 rounded bg-black/50 px-2 py-0.5 text-[0.65rem] font-medium uppercase tracking-wider text-white transition-opacity hover:bg-black/70 focus-visible:outline-2 focus-visible:outline-white ${
          playing ? "opacity-0" : "opacity-90"
        }`}
      >
        {m.lightbox.live}
      </button>
    </div>
  );
}

export function PhotoLightbox({ photos, index, onIndex, onClose, showAuthors }: Props) {
  const m = useMessages();
  const dialogRef = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const open = index !== null && photos[index] !== undefined;

  // Wrapping round is what makes a long day's gallery pleasant to page through
  // — you never hit an end that just stops responding.
  const step = useCallback(
    (by: number) => {
      if (index === null || photos.length === 0) return;
      onIndex((index + by + photos.length) % photos.length);
    },
    [index, onIndex, photos.length],
  );

  useEffect(() => {
    if (!open) return;

    const onKey = (e: KeyboardEvent) => {
      switch (e.key) {
        case "Escape":
          onClose();
          break;
        case "ArrowRight":
          e.preventDefault();
          step(1);
          break;
        case "ArrowLeft":
          e.preventDefault();
          step(-1);
          break;
        // The keys anyone who has used a photo viewer reaches for next.
        case "Home":
          e.preventDefault();
          onIndex(0);
          break;
        case "End":
          e.preventDefault();
          onIndex(photos.length - 1);
          break;
      }
    };
    window.addEventListener("keydown", onKey);

    // The page behind must not scroll under the overlay, and the arrow keys
    // have to reach the dialog rather than whatever was focused before it.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previouslyFocused = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();

    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.();
    };
  }, [open, onClose, onIndex, step, photos.length]);

  // Fetch the neighbours while this one is being looked at, so paging through
  // a day doesn't blink on every step.
  useEffect(() => {
    if (index === null) return;
    for (const offset of [1, -1]) {
      const neighbour = photos[(index + offset + photos.length) % photos.length];
      if (neighbour) new Image().src = neighbour.url;
    }
  }, [index, photos]);

  if (!open) return null;
  const photo = photos[index];
  const caption = [photo.caption, showAuthors && photo.author ? photo.author : null]
    .filter(Boolean)
    .join(" — ");

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={m.lightbox.label}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col bg-black/95 outline-none backdrop-blur-sm"
      onClick={onClose}
      onTouchStart={(e) => {
        touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }}
      onTouchEnd={(e) => {
        const from = touchStart.current;
        touchStart.current = null;
        if (!from) return;
        const dx = e.changedTouches[0].clientX - from.x;
        const dy = e.changedTouches[0].clientY - from.y;
        // Which axis the finger travelled along decides what the swipe meant:
        // sideways pages through the photos, up or down leaves the viewer and
        // puts the trip back on screen. Comparing the two distances rather than
        // measuring an angle is what makes "roughly vertical" enough — nobody
        // swipes straight, and either gesture is unambiguous well before it is
        // precise. Both need enough travel to not be a tap, and the way out
        // asks for a little more than paging so that a thumb drifting off a
        // sideways swipe doesn't close the thing.
        if (Math.abs(dx) > Math.abs(dy)) {
          if (Math.abs(dx) > SWIPE_PX) step(dx < 0 ? 1 : -1);
        } else if (Math.abs(dy) > DISMISS_PX) {
          onClose();
        }
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-4 px-4 py-3 text-sm text-white/80">
        <span>
          {photo.tripName && `${photo.tripName} · `}
          {m.trip.day(photo.dayNumber)} · {m.lightbox.position(index + 1, photos.length)}
        </span>
        <span className="hidden opacity-60 sm:inline">{m.lightbox.hint}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label={m.lightbox.close}
          className="-mr-1 rounded-full px-3 py-1 text-2xl leading-none hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white"
        >
          ×
        </button>
      </div>

      {/* Clicks inside the frame belong to the photo and its controls; only the
          backdrop closes. */}
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-2"
        onClick={(e) => e.stopPropagation()}
      >
        {photos.length > 1 && (
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label={m.lightbox.previous}
            className={`${ARROW_BUTTON} left-1 sm:left-3`}
          >
            ‹
          </button>
        )}

        <LightboxFrame
          key={photo.url}
          photo={photo}
          alt={photo.caption ?? m.trip.photoAlt(photo.dayNumber)}
        />

        {photos.length > 1 && (
          <button
            type="button"
            onClick={() => step(1)}
            aria-label={m.lightbox.next}
            className={`${ARROW_BUTTON} right-1 sm:right-3`}
          >
            ›
          </button>
        )}
      </div>

      <div
        className="shrink-0 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1 text-center text-sm text-white/85"
        onClick={(e) => e.stopPropagation()}
      >
        {caption && <p className="mx-auto max-w-prose">{caption}</p>}
        <a
          href={photo.url}
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-block text-xs text-white/50 underline underline-offset-2 hover:text-white"
        >
          {m.lightbox.openOriginal}
        </a>
      </div>
    </div>
  );
}
