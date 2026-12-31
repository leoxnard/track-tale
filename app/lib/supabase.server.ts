import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env.server";

let client: SupabaseClient | undefined;

/**
 * With a separate public address the client is built on *that* one, and its
 * requests are turned round to the internal one on their way out. The other way
 * about, every `getPublicUrl` in the app would have to remember to rewrite its
 * answer, and the one that forgot would put an unreachable link on the page.
 */
export function supabase(): SupabaseClient {
  client ??= createClient(env.supabasePublicUrl ?? env.supabaseUrl, env.supabaseServiceKey, {
    auth: { persistSession: false },
    global: env.supabasePublicUrl
      ? { fetch: redirecting(env.supabasePublicUrl, env.supabaseUrl) }
      : undefined,
  });
  return client;
}

function redirecting(from: string, to: string): typeof fetch {
  const [outside, inside] = [new URL(from).origin, new URL(to).origin];
  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    // Never let a request with the service key out to the public address.
    if (!url.startsWith(`${outside}/`)) throw new Error("unexpected Supabase request address");
    const target = inside + url.slice(outside.length);
    return fetch(input instanceof Request ? new Request(target, input) : target, init);
  };
}
