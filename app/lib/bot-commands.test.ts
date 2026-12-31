import { readFileSync } from "node:fs";
import { Bot } from "grammy";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { commandList } from "./bot-commands";

process.env.TELEGRAM_BOT_TOKEN = "1:TEST";

vi.mock("./supabase.server", () => ({ supabase: () => ({}) }));

const source = readFileSync(new URL("./bot.server.ts", import.meta.url), "utf8");

/** Matched by a pattern rather than `bot.command`, so not found by reading for it. */
const HEARD = ["nextday", "previousday", "supermarkt"];
/** Handled, and deliberately not suggested. See the header of `bot-commands.ts`. */
const UNLISTED = ["start", "usetrip"];

describe("the suggested commands", () => {
  const names = commandList(true).map((c) => c.command);

  it("covers every command the bot handles, and nothing it does not", () => {
    const handled = [...source.matchAll(/bot\.command\("([a-z]+)"/g)].map((m) => m[1]);
    expect(handled.length).toBeGreaterThan(20);
    const expected = new Set([...handled, ...HEARD].filter((c) => !UNLISTED.includes(c)));
    expect([...names].sort()).toEqual([...expected].sort());
    for (const command of HEARD) expect(source).toContain(command);
  });

  it("stays inside what Telegram accepts", () => {
    expect(new Set(names).size).toBe(names.length);
    for (const { command, description } of commandList(true)) {
      expect(command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(description.length).toBeGreaterThan(0);
      expect(description.length).toBeLessThanOrEqual(256);
    }
  });

  it("does not suggest live tracking while it is off", () => {
    expect(commandList(false).map((c) => c.command)).not.toContain("live");
  });
});

describe("keeping Telegram's list current", () => {
  let calls: { method: string; payload: unknown }[];
  beforeEach(() => {
    calls = [];
    delete process.env.LIVE_TRACKING;
  });

  async function check(listed: unknown) {
    const { ensureCommandsListed } = await import("./bot-chrome.server");
    const bot = new Bot("1:TEST");
    bot.api.config.use(async (_prev, method, payload) => {
      calls.push({ method, payload });
      return { ok: true, result: method === "getMyCommands" ? listed : true } as never;
    });
    return ensureCommandsListed(bot);
  }

  it("replaces a list that is out of date", async () => {
    expect(await check([{ command: "trips", description: "List your trips" }])).toBe("updated");
    expect(calls.at(-1)).toMatchObject({
      method: "setMyCommands",
      payload: { commands: commandList(false) },
    });
  });

  it("writes nothing when the list already matches", async () => {
    expect(await check(commandList(false))).toBe("ok");
    expect(calls.map((c) => c.method)).toEqual(["getMyCommands"]);
  });
});
