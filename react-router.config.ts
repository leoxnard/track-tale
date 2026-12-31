import type { Config } from "@react-router/dev/config";

export default {
  // Config options...
  // Server-side render by default, to enable SPA mode set this to `false`
  ssr: true,
  // TLS ends at the proxy in front, so the app sees its own requests as http while
  // the browser's Origin says https. Since 8.5 the router compares the scheme too and
  // would refuse every message left in the guestbook. Hosts only, no scheme; it is
  // fixed at build time, so a move to another domain means changing it here.
  allowedActionOrigins: ["track-tale.leoshub.de"],
} satisfies Config;
