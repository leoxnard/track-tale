import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The sending half: who gets a request, what is written down afterwards, and
 * what a push service's "gone" does to the row. The rules about *when* are
 * tested in `push.test.ts`.
 */

process.env.TELEGRAM_BOT_TOKEN = "1:TEST";
process.env.APP_ORIGIN = "https://track.test";

let subscriptions: Record<string, unknown>[];
let updated: unknown[];
let deleted: unknown[];
let answer: (endpoint: string) => void;
const sent: { endpoint: string; payload: Record<string, string> }[] = [];

vi.mock("web-push", () => ({
  sendNotification: async (sub: { endpoint: string }, payload: string) => {
    answer(sub.endpoint);
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
  },
}));

vi.mock("./supabase.server", () => ({
  supabase: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: async () => ({
          error: null,
          data:
            table === "trips"
              ? [{ id: "t1", name: "Alpen", share_slug: "abc", timezone: "Europe/Berlin", push_subscriptions: subscriptions }]
              : [
                  {
                    day_number: 2,
                    track_segments: [
                      { distance_m: 50_000, sport: "cycling", created_at: "2026-08-02T18:00:00Z" },
                      { distance_m: 90_000, sport: "train", created_at: "2026-08-02T18:01:00Z" },
                    ],
                    media: [{ created_at: "2026-08-02T18:02:00Z" }],
                    notes: [],
                  },
                ],
        }),
      }),
      update: () => ({ eq: async (_: string, id: unknown) => void updated.push(id) }),
      delete: () => ({ eq: async (_: string, id: unknown) => void deleted.push(id) }),
    }),
  }),
}));

const { announceChat } = await import("./push.server");

const now = new Date("2026-08-02T19:00:00Z");
const subscription = (id: string) => ({
  id,
  endpoint: `https://web.push.apple.com/${id}`,
  p256dh: "p",
  auth: "a",
  locale: "de",
  created_at: "2026-08-01T00:00:00Z",
  last_sent_at: null,
});

beforeEach(() => {
  process.env.VAPID_PUBLIC_KEY = "public";
  process.env.VAPID_PRIVATE_KEY = "private";
  subscriptions = [subscription("s1")];
  updated = [];
  deleted = [];
  sent.length = 0;
  answer = () => {};
});

describe("announceChat", () => {
  it("imports something web-push really exports", async () => {
    // The mock above would happily stand in for a name the library dropped.
    const real = await vi.importActual<typeof import("web-push")>("web-push");
    expect(real.sendNotification).toBeTypeOf("function");
  });

  it("sends the trip's news and remembers having done so", async () => {
    await announceChat(1, now);
    expect(sent).toHaveLength(1);
    // The train's 90 km are nobody's ride.
    expect(sent[0].payload).toMatchObject({ title: "Alpen", body: "Tag 2 · 50 km · 1 Foto", url: "/t/abc" });
    expect(updated).toEqual(["s1"]);
  });

  it("forgets a browser that is gone, and still reaches the others", async () => {
    subscriptions = [subscription("s1"), subscription("s2")];
    answer = (endpoint) => {
      if (endpoint.endsWith("s1")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    };
    await announceChat(1, now);
    expect(deleted).toEqual(["s1"]);
    expect(updated).toEqual(["s2"]);
  });

  it("keeps a browser whose push service is only having a bad moment", async () => {
    answer = () => {
      throw Object.assign(new Error("busy"), { statusCode: 503 });
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await announceChat(1, now);
    expect(deleted).toEqual([]);
    expect(updated).toEqual([]);
  });

  it("does nothing without the keys", async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    await announceChat(1, now);
    expect(sent).toHaveLength(0);
  });
});
