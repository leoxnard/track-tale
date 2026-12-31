import { afterEach, beforeEach, expect, it, vi } from "vitest";

const asked: { url: string; key: string | null }[] = [];

beforeEach(() => {
  vi.resetModules();
  asked.length = 0;
  process.env.SUPABASE_URL = "http://inside:8000";
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), key: new Headers(init?.headers).get("apikey") });
    return Response.json([]);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SUPABASE_PUBLIC_URL;
});

it("links files publicly but asks for everything on the inside", async () => {
  process.env.SUPABASE_PUBLIC_URL = "https://files.test";
  const { supabase } = await import("./supabase.server");
  expect(supabase().storage.from("photos").getPublicUrl("a/b.jpg").data.publicUrl).toBe(
    "https://files.test/storage/v1/object/public/photos/a/b.jpg",
  );
  await supabase().from("trips").select("id");
  await supabase().storage.from("photos").list("a");
  expect(asked.map((a) => new URL(a.url).origin)).toEqual(["http://inside:8000", "http://inside:8000"]);
  expect(asked[0].key).toBe("service-key");
});

it("uses the one address for both when there is only one", async () => {
  const { supabase } = await import("./supabase.server");
  expect(supabase().storage.from("photos").getPublicUrl("a.jpg").data.publicUrl).toBe(
    "http://inside:8000/storage/v1/object/public/photos/a.jpg",
  );
  await supabase().from("trips").select("id");
  expect(asked[0].url).toMatch(/^http:\/\/inside:8000\/rest\/v1\/trips/);
});
