import { useEffect, useRef, useState } from "react";
import { useMessages } from "../lib/locale";

/**
 * The bell: one tap and this browser is told when the trip has something new.
 *
 * Registered with the trip's own path as its scope, so following two trips is
 * two subscriptions that can be switched off separately.
 *
 * An iPhone offers notifications only to a page opened from the home screen. In
 * a plain Safari tab the API is simply missing, so instead of hiding the bell
 * from most of the family it says how to get there. Any other browser without
 * the API has no such way, and gets no bell.
 */
type State = "hidden" | "install" | "off" | "on" | "busy";

/** How long an answer stays up. */
const MESSAGE_MS = 6000;

const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // An iPad introduces itself as a Mac, but no Mac has a touch screen.
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

export function PushButton({ slug, publicKey }: { slug: string; publicKey: string }) {
  const m = useMessages();
  const [state, setState] = useState<State>("hidden");
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const scope = `/t/${slug}`;

  useEffect(() => {
    let gone = false;
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        setState(isIos() ? "install" : "hidden");
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration(scope);
      const existing = await registration?.pushManager.getSubscription();
      if (!gone) setState(existing ? "on" : "off");
    })().catch(() => {});
    return () => {
      gone = true;
      window.clearTimeout(timer.current);
    };
  }, [scope]);

  const say = (text: string) => {
    setMessage(text);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(null), MESSAGE_MS);
  };

  const report = async (method: "POST" | "DELETE", subscription: PushSubscription) => {
    const response = await fetch(`/t/${slug}/push`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription),
    });
    if (!response.ok) throw new Error(`push ${method}: ${response.status}`);
  };

  const enable = async () => {
    // Asked for first, while this still counts as the tap's own doing: Safari
    // refuses the question once anything else has been awaited.
    if ((await Notification.requestPermission()) !== "granted") {
      setState("off");
      if (Notification.permission === "denied") say(m.push.blocked);
      return;
    }
    const registration = await navigator.serviceWorker.register("/sw.js", { scope });
    await activated(registration);
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: publicKey,
    });
    try {
      await report("POST", subscription);
    } catch (err) {
      // Otherwise the bell would come back lit for a list it is not on.
      await subscription.unsubscribe();
      throw err;
    }
    setState("on");
    say(m.push.enabled);
  };

  const disable = async () => {
    const registration = await navigator.serviceWorker.getRegistration(scope);
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      await report("DELETE", subscription);
      await subscription.unsubscribe();
    }
    setState("off");
    say(m.push.disabled);
  };

  const toggle = async () => {
    if (state === "install") return say(m.push.installFirst);
    const before = state;
    setState("busy");
    try {
      await (before === "on" ? disable() : enable());
    } catch (err) {
      console.error("could not change the notifications", err);
      setState(before);
      say(m.push.failed);
    }
  };

  if (state === "hidden") return null;
  const on = state === "on";
  const label = on ? m.push.disable : m.push.enable;

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        disabled={state === "busy"}
        aria-pressed={on}
        aria-label={label}
        title={label}
        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition focus-visible:outline-2 focus-visible:outline-pine disabled:opacity-50 ${
          on
            ? "border-pine bg-pine text-paper"
            : "border-trail text-pine hover:border-pine-soft hover:bg-trail/30"
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9M10 20a2.2 2.2 0 0 0 4 0" />
        </svg>
      </button>
      {/* Hangs over the page rather than pushing it down — and from the whole
          group of buttons, not from this one: the bell is the leftmost, and a
          panel this wide hung from it runs off a narrow phone. */}
      <div role="status">
        {message && (
          <p className="absolute right-0 top-full z-30 mt-2 w-64 rounded-xl border border-trail bg-paper px-4 py-3 text-sm text-ink shadow-lg">
            {message}
          </p>
        )}
      </div>
    </>
  );
}

/** `serviceWorker.ready` answers for the page's own scope only; this waits for
 *  the registration at hand. */
function activated(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.installing ?? registration.waiting;
  if (registration.active || !worker) return Promise.resolve();
  return new Promise((resolve) => {
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated") resolve();
    });
  });
}
