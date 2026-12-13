import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { guard, guardFromEnv, hostnameOf } from "../src/guard.js";

function app(opts: Parameters<typeof guard>[0]): Hono {
  const a = new Hono();
  a.use("*", guard(opts));
  a.get("/api/state", (c) => c.json({ ok: true }));
  a.post("/api/answer", (c) => c.json({ ok: true }));
  a.get("/api/health", (c) => c.json({ ok: true }));
  a.get("/forms/x.html", (c) => c.text("form"));
  return a;
}

const TOKEN = "0123456789abcdef0123";

describe("who may talk to the brain", () => {
  it("stays on loopback unless told otherwise", () => {
    expect(guardFromEnv({}).host).toBe("127.0.0.1");
  });

  it("refuses to listen on the network without a token", () => {
    expect(() => guardFromEnv({ HOST: "0.0.0.0" })).toThrow(/LS_TOKEN/);
    expect(() => guardFromEnv({ HOST: "0.0.0.0", LS_TOKEN: "short" })).toThrow(/too short/);
    expect(guardFromEnv({ HOST: "0.0.0.0", LS_TOKEN: TOKEN }).token).toBe(TOKEN);
  });

  it("reads a host name out of a Host header", () => {
    expect(hostnameOf("localhost:4757")).toBe("localhost");
    expect(hostnameOf("[::1]:4757")).toBe("[::1]");
    expect(hostnameOf(undefined)).toBe("");
  });

  it("answers localhost and refuses a rebinding name", async () => {
    const a = app({ host: "127.0.0.1" });
    expect((await a.request("/api/state", { headers: { host: "localhost:4757" } })).status).toBe(200);
    expect((await a.request("/api/state", { headers: { host: "evil.example:4757" } })).status).toBe(403);
  });

  it("refuses a change sent from another site", async () => {
    const a = app({ host: "127.0.0.1" });
    const post = (headers: Record<string, string>) =>
      a.request("/api/answer", { method: "POST", headers: { host: "localhost:4757", ...headers }, body: "{}" });
    expect((await post({ origin: "http://localhost:4757" })).status).toBe(200);
    expect((await post({})).status).toBe(200); // curl, scripts on this machine
    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ origin: "null" })).status).toBe(403);
    expect((await post({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  });

  it("with a token, wants it on every request but the health check and sample forms", async () => {
    const a = app({ host: "0.0.0.0", token: TOKEN });
    const h = { host: "box.lan:4757" };
    expect((await a.request("/api/state", { headers: h })).status).toBe(401);
    expect((await a.request("/api/state", { headers: { ...h, authorization: "Bearer wrong-token-xxxxxxxx" } })).status).toBe(401);
    expect((await a.request("/api/state", { headers: { ...h, authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    expect((await a.request("/api/health", { headers: h })).status).toBe(200);
    expect((await a.request("/forms/x.html", { headers: h })).status).toBe(200);
  });

  it("turns ?token= into a cookie and strips it from the address", async () => {
    const a = app({ host: "0.0.0.0", token: TOKEN });
    const res = await a.request(`http://box.lan:4757/api/state?token=${TOKEN}`, { headers: { host: "box.lan:4757" } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/api/state");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const again = await a.request("/api/state", { headers: { host: "box.lan:4757", cookie: cookie.split(";")[0]! } });
    expect(again.status).toBe(200);
  });
});
