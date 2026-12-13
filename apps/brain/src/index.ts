import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { guardFromEnv, isLoopback } from "./guard.js";
import { pathsFromEnv, seedDemo } from "./paths.js";

const access = guardFromEnv();
const paths = pathsFromEnv();
if (process.env.LS_DEMO === "1") {
  const n = seedDemo(paths);
  if (n) console.log(`demo: copied ${n} made-up documents into ${paths.docs}`);
}

const port = Number(process.env.PORT ?? 4757);
const reachable = isLoopback(access.host) || access.host === "0.0.0.0" || access.host === "::" ? "127.0.0.1" : access.host;
const { app, state, close } = createApp({
  paths,
  access,
  localBase: `http://${reachable.includes(":") ? `[${reachable}]` : reachable}:${port}`,
  webDist: join(import.meta.dirname, "../../web/dist"),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void close().finally(() => process.exit(0));
  });
}

serve({ fetch: app.fetch, port, hostname: access.host }, (info) => {
  const shown = access.host.includes(":") ? `[${access.host}]` : access.host;
  const s = state();
  console.log(`lazy susan on http://${shown}:${info.port}${access.token ? "  (token required)" : ""}`);
  console.log(`your folder: ${paths.home} · ${s.docs.length} documents, ${s.counters.facts} details`);
  if (!isLoopback(access.host)) {
    console.warn(
      "listening beyond this machine: put an HTTPS proxy in front, or the token travels in the clear on the network.",
    );
  }
});
