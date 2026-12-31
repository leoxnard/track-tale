import { describe, expect, it } from "vitest";
import { isPushEndpoint, newsFor, type Entry, type Reader } from "./push";

const TZ = "Europe/Berlin";
const now = new Date("2026-08-03T19:00:00Z");

const reader = (over: Partial<Reader> = {}): Reader => ({
  locale: "en",
  createdAt: "2026-08-01T10:00:00Z",
  lastSentAt: null,
  ...over,
});

const entry = (kind: Entry["kind"], at: string, dayNumber = 3, distanceM = 0): Entry => ({
  kind,
  dayNumber,
  at,
  distanceM,
});

describe("newsFor", () => {
  it("bundles an evening's upload into one line", () => {
    const entries = [
      entry("track", "2026-08-03T18:00:00Z", 3, 84_200),
      entry("photo", "2026-08-03T18:01:00Z"),
      entry("photo", "2026-08-03T18:02:00Z"),
      entry("note", "2026-08-03T18:03:00Z"),
    ];
    expect(newsFor(reader(), entries, now, TZ)).toBe("Day 3 · 84 km · 2 photos · 1 note");
    expect(newsFor(reader({ locale: "de" }), entries, now, TZ)).toBe(
      "Tag 3 · 84 km · 2 Fotos · 1 Notiz",
    );
  });

  it("does not announce what was there before the reader subscribed", () => {
    expect(newsFor(reader(), [entry("photo", "2026-08-01T09:00:00Z")], now, TZ)).toBeNull();
  });

  it("never sends twice on one calendar day, and carries the rest over", () => {
    const told = reader({ lastSentAt: "2026-08-03T12:00:00Z" });
    const entries = [entry("photo", "2026-08-03T18:00:00Z", 3)];
    expect(newsFor(told, entries, now, TZ)).toBeNull();
    const tomorrow = new Date("2026-08-04T19:00:00Z");
    expect(newsFor(told, [...entries, entry("note", "2026-08-04T18:00:00Z", 4)], tomorrow, TZ)).toBe(
      "Days 3–4 · 1 photo · 1 note",
    );
  });

  it("counts the calendar day where the trip is, not in UTC", () => {
    // 23:30 and 00:30 in Berlin, the same date in UTC.
    const told = reader({ lastSentAt: "2026-08-03T21:30:00Z" });
    const later = new Date("2026-08-03T22:30:00Z");
    expect(newsFor(told, [entry("photo", "2026-08-03T22:00:00Z")], later, TZ)).toBe("Day 3 · 1 photo");
  });

  it("says nothing about distance for a day spent on the train", () => {
    expect(newsFor(reader(), [entry("track", "2026-08-03T18:00:00Z")], now, TZ)).toBe("Day 3");
  });
});

describe("isPushEndpoint", () => {
  it("accepts the push services browsers use", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
  });

  it("refuses anything the server should not be made to call", () => {
    expect(isPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(isPushEndpoint("https://localhost/x")).toBe(false);
    expect(isPushEndpoint("https://push.apple.com.evil.test/x")).toBe(false);
    expect(isPushEndpoint("https://notpush.apple.com/x")).toBe(false);
    expect(isPushEndpoint(undefined)).toBe(false);
  });
});
