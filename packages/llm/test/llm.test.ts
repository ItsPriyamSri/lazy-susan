import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createLlm,
  detectProvider,
  extractJson,
  loadSettings,
  maskKey,
  publicView,
  resolveSettings,
  saveSettings,
  scriptedLlm,
  testConnection,
} from "../src/index.js";

describe("which provider a key belongs to", () => {
  it("reads the key's own prefix", () => {
    expect(detectProvider("sk-ant-api03-abc")).toBe("anthropic");
    expect(detectProvider("AIzaSyD-whatever")).toBe("gemini");
    expect(detectProvider("sk-proj-abc")).toBe("openai");
    expect(detectProvider("gsk_groq_key")).toBeNull();
  });
});

describe("settings", () => {
  it("fills in the provider's default model and address", () => {
    const r = resolveSettings({ provider: "gemini", apiKey: "AIza123" });
    expect(r.model).toBe("gemini-3.8-flash");
    expect(r.baseUrl).toContain("generativelanguage.googleapis.com");
  });

  it("refuses a compatible endpoint with no address or no model", () => {
    expect(() => resolveSettings({ provider: "openai-compatible", apiKey: "" })).toThrow(/base URL/);
    expect(() => resolveSettings({ provider: "openai-compatible", apiKey: "", baseUrl: "http://localhost:11434/v1" })).toThrow(
      /model/,
    );
  });

  it("allows a local compatible server with no key", () => {
    const r = resolveSettings({ provider: "openai-compatible", apiKey: "", baseUrl: "http://localhost:11434/v1/", model: "qwen3" });
    expect(r.baseUrl).toBe("http://localhost:11434/v1");
  });

  it("refuses a hosted provider with no key", () => {
    expect(() => resolveSettings({ provider: "anthropic", apiKey: "  " })).toThrow(/API key/);
  });

  it("keeps the key in a private file and never shows it whole", () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-llm-"));
    const path = join(dir, "llm.json");
    saveSettings(path, { provider: "openai", apiKey: "sk-proj-1234567890abcd" });

    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(loadSettings(path)?.apiKey).toBe("sk-proj-1234567890abcd");

    const view = publicView(loadSettings(path));
    expect(JSON.stringify(view)).not.toContain("1234567890");
    expect(view.keyPreview).toBe(maskKey("sk-proj-1234567890abcd"));
    expect(view.model).toBe("gpt-5.4-mini");
  });
});

describe("reading JSON out of a reply", () => {
  it("handles bare, fenced and chatty replies", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('Sure! Here it is: {"a":3} Hope that helps.')).toEqual({ a: 3 });
    expect(extractJson("no json here")).toBeUndefined();
  });
});

describe("an OpenAI-compatible endpoint", () => {
  let server: ReturnType<typeof createServer>;
  let base = "";
  const seen: any[] = [];
  let mode: "schema-ok" | "no-schema" | "bad-key" | "wrong-shape" = "schema-ok";

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body);
        seen.push({ auth: req.headers.authorization, body: parsed });
        const reply = (content: string) =>
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({ choices: [{ message: { content } }] }),
          );

        if (mode === "bad-key") return res.writeHead(401).end('{"error":{"message":"bad key"}}');
        if (mode === "no-schema" && parsed.response_format?.type === "json_schema")
          return res.writeHead(400).end('{"error":{"message":"response_format json_schema unsupported"}}');
        if (mode === "wrong-shape") return reply('{"name": 42}');
        return reply('{"name":"PRIYAM","year":3}');
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const schema = z.object({ name: z.string(), year: z.number() });
  const ask = { name: "person", system: "Extract.", prompt: "Name: PRIYAM, year 3", schema };

  it("asks with a JSON schema and returns the typed answer", async () => {
    mode = "schema-ok";
    seen.length = 0;
    const llm = createLlm({ provider: "openai-compatible", apiKey: "k1", baseUrl: base, model: "m1" });
    expect(await llm.json(ask)).toEqual({ name: "PRIYAM", year: 3 });
    expect(seen[0].auth).toBe("Bearer k1");
    expect(seen[0].body.model).toBe("m1");
    expect(seen[0].body.response_format.type).toBe("json_schema");
    expect(seen[0].body.max_tokens).toBeDefined();
  });

  it("falls back when the server does not know json_schema", async () => {
    mode = "no-schema";
    seen.length = 0;
    const llm = createLlm({ provider: "openai-compatible", apiKey: "", baseUrl: base, model: "m1" });
    expect(await llm.json(ask)).toEqual({ name: "PRIYAM", year: 3 });
    expect(seen.map((s) => s.body.response_format?.type)).toEqual(["json_schema", "json_object"]);
    expect(seen[0].auth).toBeUndefined();
  });

  it("says plainly when the key is wrong", async () => {
    mode = "bad-key";
    const llm = createLlm({ provider: "openai-compatible", apiKey: "nope", baseUrl: base, model: "m1" });
    await expect(llm.json(ask)).rejects.toThrow(/rejected the API key/);
    const check = await testConnection(llm);
    expect(check.ok).toBe(false);
  });

  it("refuses an answer of the wrong shape instead of passing it on", async () => {
    mode = "wrong-shape";
    const llm = createLlm({ provider: "openai-compatible", apiKey: "k", baseUrl: base, model: "m1" });
    await expect(llm.json(ask)).rejects.toThrow(/expected shape/);
  });

  it("sends OpenAI's own models max_completion_tokens", async () => {
    mode = "schema-ok";
    seen.length = 0;
    const llm = createLlm({ provider: "openai", apiKey: "sk-x", baseUrl: base });
    await llm.json(ask);
    expect(seen[0].body.max_completion_tokens).toBeDefined();
    expect(seen[0].body.model).toBe("gpt-5.4-mini");
  });
});

describe("a scripted model", () => {
  it("runs the same schema check as a real one", async () => {
    const llm = scriptedLlm(() => ({ ok: true }));
    expect(await testConnection(llm)).toMatchObject({ ok: true });
    const bad = scriptedLlm(() => ({ ok: "yes" }));
    expect((await testConnection(bad)).ok).toBe(false);
  });
});

describe("Claude, through the official SDK", () => {
  let server: ReturnType<typeof createServer>;
  let base = "";
  const seen: any[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const key = (req.headers["x-api-key"] as string | undefined) ?? req.headers.authorization?.replace(/^Bearer /, "");
        seen.push({ url: req.url, key, body: JSON.parse(body) });
        if (key === "sk-ant-bad") {
          return res
            .writeHead(401, { "content-type": "application/json" })
            .end('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}');
        }
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [{ type: "text", text: '{"name":"PRIYAM","year":3}' }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 10 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const schema = z.object({ name: z.string(), year: z.number() });

  it("sends the schema as structured output and returns the parsed answer", async () => {
    const llm = createLlm({ provider: "anthropic", apiKey: "sk-ant-test", baseUrl: base });
    const out = await llm.json({ name: "person", system: "Extract.", prompt: "Name: PRIYAM, year 3", schema });
    expect(out).toEqual({ name: "PRIYAM", year: 3 });
    expect(seen[0].url).toBe("/v1/messages");
    expect(seen[0].key).toBe("sk-ant-test");
    expect(seen[0].body.model).toBe("claude-opus-5-5");
    expect(seen[0].body.output_config.format.type).toBe("json_schema");
  });

  it("turns a rejected key into a plain sentence", async () => {
    const llm = createLlm({ provider: "anthropic", apiKey: "sk-ant-bad", baseUrl: base });
    await expect(llm.json({ name: "p", system: "s", prompt: "p", schema })).rejects.toThrow(/rejected the API key/);
  });
});

describe("keys over plain http", () => {
  it("only sends a key over http to this machine", async () => {
    const { resolveSettings } = await import("../src/index.js");
    expect(() => resolveSettings({ provider: "openai-compatible", baseUrl: "http://example.com/v1", apiKey: "sk-1", model: "m" })).toThrow(/https/);
    expect(resolveSettings({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", apiKey: "sk-1", model: "m" }).baseUrl).toContain("localhost");
  });
});
