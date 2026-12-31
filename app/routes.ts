import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("t/:slug", "routes/t.$slug.tsx"),
  route("t/:slug/downloads", "routes/t.$slug.downloads.tsx"),
  route("t/:slug/download/:file", "routes/t.$slug.download.$file.ts"),
  route("t/:slug/packing", "routes/t.$slug.packing.tsx"),
  route("t/:slug/icon/:file", "routes/t.$slug.icon.$file.ts"),
  route("t/:slug/manifest.webmanifest", "routes/t.$slug.manifest.ts"),
  route("t/:slug/push", "routes/t.$slug.push.ts"),
  route("traveler/:slug", "routes/traveler.$slug.tsx"),
  route("traveler/:slug/map", "routes/traveler.$slug.map.tsx"),
  route("lang", "routes/lang.ts"),
  route("api/telegram", "routes/api.telegram.ts"),
  route("api/cron", "routes/api.cron.ts"),
  route("api/inbound-email", "routes/api.inbound-email.ts"),
  route("preview", "routes/preview.tsx"),
] satisfies RouteConfig;
