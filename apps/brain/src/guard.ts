import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * Who may talk to the brain.
 *
 * The API reads a passport scan and starts a browser, so it is only ever meant
 * for the person at this machine. Three things keep it that way:
 *
 * 1. It listens on 127.0.0.1 unless told otherwise, so nothing on the network
 *    can reach it.
 * 2. A request must name a host we expect and, when it changes something, come
 *    from this same page. That stops another website open in the same browser
 *    from reading or driving the API, including through DNS rebinding.
 * 3. When it does listen on the network (Docker, a server), it refuses to start
 *    without a token, and then every request needs that token.
 */

export interface GuardOptions {
  /** The address the server binds to. */
  host: string;
  /** Required when `host` is not a loopback address. */
  token?: string;
  /** Extra Host header values to accept, e.g. "susan.example.com". */
  allowedHosts?: string[];
}

export const COOKIE = "ls_token";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Exact loopback names and addresses only: "127.evil.example" is not one. */
export function isLoopback(host: string): boolean {
  return LOOPBACK_HOSTS.has(host) || /^127(\.\d{1,3}){3}$/.test(host);
}

/** Reads the guard's settings from the environment, refusing an unsafe one. */
export function guardFromEnv(env: NodeJS.ProcessEnv = process.env): GuardOptions {
  const host = env.HOST?.trim() || "127.0.0.1";
  const token = env.LS_TOKEN?.trim() || undefined;
  if (!isLoopback(host) && !token) {
    throw new Error(
      `HOST=${host} would put your documents on the network with no lock. ` +
        "Set LS_TOKEN to a long random string, or leave HOST unset to stay on this machine.",
    );
  }
  if (token && token.length < 16) throw new Error("LS_TOKEN is too short; use at least 16 characters.");
  const allowedHosts = (env.LS_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return { host, token, allowedHosts };
}

/** "localhost:4757" → "localhost"; "[::1]:4757" → "[::1]". */
export function hostnameOf(header: string | undefined): string {
  if (!header) return "";
  const h = header.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.split(":")[0] ?? "";
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function guard(opts: GuardOptions): MiddlewareHandler {
  const allowed = new Set([...(opts.allowedHosts ?? [])]);

  return async (c, next) => {
    const host = hostnameOf(c.req.header("host"));

    // A rebinding page arrives with its own name in Host. Without a token the
    // name is all we can check, so only loopback names (and any named on
    // purpose) get in.
    if (!opts.token && !isLoopback(host) && !allowed.has(host)) {
      return c.text("This server only answers on localhost.", 403);
    }

    // The container's health probe, which says nothing but "up", and
    // the sample forms, which are fixtures the agent's own browser opens.
    if (c.req.method === "GET" && (c.req.path === "/api/health" || c.req.path.startsWith("/forms/"))) return next();

    if (opts.token) {
      // Opening the page once with ?token=… sets a cookie, so pictures and
      // downloads that cannot carry a header still work.
      const fromQuery = c.req.query("token");
      if (fromQuery && sameSecret(fromQuery, opts.token)) {
        const secure = new URL(c.req.url).protocol === "https:" ? "; Secure" : "";
        c.header("set-cookie", `${COOKIE}=${encodeURIComponent(opts.token)}; HttpOnly; SameSite=Strict; Path=/${secure}`);
        return c.redirect(new URL(c.req.url).pathname, 302);
      }
      const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
      const cookie = cookieValue(c.req.header("cookie"), COOKIE);
      const given = bearer || cookie;
      if (!given || !sameSecret(given, opts.token)) {
        return c.text("Open this page with ?token=<your LS_TOKEN> once to sign in.", 401);
      }
    }

    // Anything that changes state must come from this page, not from a form or
    // script on another site.
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const site = c.req.header("sec-fetch-site");
      if (site && site !== "same-origin" && site !== "none") {
        return c.json({ error: "requests from other sites are refused" }, 403);
      }
      const origin = c.req.header("origin");
      if (origin && origin !== "null") {
        let originHost = "";
        try {
          originHost = new URL(origin).host.toLowerCase();
        } catch {
          /* unparsable → refused below */
        }
        if (originHost !== (c.req.header("host") ?? "").toLowerCase()) {
          return c.json({ error: "requests from other sites are refused" }, 403);
        }
      } else if (origin === "null") {
        return c.json({ error: "requests from other sites are refused" }, 403);
      }
    }

    return next();
  };
}
