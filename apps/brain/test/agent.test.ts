import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Index } from "@lazy-susan/core";
import type { Fact } from "@lazy-susan/core";
import { AgentServices, acceptableUrl, agentRoutes } from "../src/agent.js";

const CHROME = process.env.CHROME_PATH ?? ["/usr/bin/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const FIXTURES = resolve(__dirname, "../../../packages/agent/test/fixtures");

function doc(key: string, value: string, file: string): Fact {
  return { key, value, source: { kind: "document", file, page: 1, bbox: [0, 0, 1, 1], confidence: 0.95 } };
}

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "ls-agent-"));
  const index = new Index();
  index.addFact(doc("person.full_name", "PRIYAM SHARMA", "marksheet.pdf"));
  index.addFact(doc("person.email", "priyam@example.com", "resume.docx"));
  index.addFact(doc("person.dob", "14 MAR 2003", "passport.pdf"));
  index.addFact(doc("person.dob", "15 MAR 2003", "marksheet.pdf"));
  const attested: Fact[] = [];
  const services = new AgentServices({
    dataDir,
    docsDir: join(dataDir, "docs"),
    index: () => index,
    docs: () => [],
    attest: (fact) => {
      attested.push(fact);
      index.attest(fact);
    },
  });
  const app = agentRoutes(services, () => {});
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  return { dataDir, services, call, attested, index };
}

describe("the key settings", () => {
  it("tells the provider from the key, keeps the key private, and never sends it back", async () => {
    const { call, dataDir } = setup();
    const key = "sk-ant-api03-abcdefghijklmnop";

    const saved = await (await call("POST", "/llm", { apiKey: key })).json();
    expect(saved.settings).toMatchObject({ configured: true, provider: "anthropic", model: "claude-opus-5-5" });
    expect(JSON.stringify(saved)).not.toContain("abcdefghijklmnop");

    const shown = await (await call("GET", "/llm")).text();
    expect(shown).not.toContain("abcdefghijklmnop");
    expect(shown).toContain("sk-a…mnop");

    const file = join(dataDir, "llm.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8")).apiKey).toBe(key);
  });

  it("keeps the saved key when only the model changes, but never hands it to another provider", async () => {
    const { call, dataDir } = setup();
    await call("POST", "/llm", { apiKey: "AIzaSyExampleExampleExample" });
    const changed = await (await call("POST", "/llm", { model: "gemini-3.8-pro" })).json();
    expect(changed.settings).toMatchObject({ provider: "gemini", model: "gemini-3.8-pro" });
    expect(JSON.parse(readFileSync(join(dataDir, "llm.json"), "utf8")).apiKey).toBe("AIzaSyExampleExampleExample");

    const moved = await call("POST", "/llm", { provider: "openai" });
    expect(moved.status).toBe(400);
    expect((await moved.json()).error).toMatch(/needs an API key/);
  });

  it("asks an OpenAI-compatible endpoint for its address", async () => {
    const { call } = setup();
    const res = await call("POST", "/llm", { provider: "openai-compatible", model: "llama-4" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/base URL/);

    const ok = await call("POST", "/llm", { provider: "openai-compatible", model: "llama-4", baseUrl: "http://localhost:11434/v1" });
    expect(ok.status).toBe(200);
  });

  it("forgets the key on request", async () => {
    const { call } = setup();
    await call("POST", "/llm", { apiKey: "sk-proj-1234567890" });
    const gone = await (await call("DELETE", "/llm")).json();
    expect(gone.settings).toEqual({ configured: false });
    expect((await (await call("GET", "/llm")).json()).settings.configured).toBe(false);
  });
});

describe("the profile the agent fills from", () => {
  it("leaves out a value two documents disagree about, so the agent asks", async () => {
    const { call } = setup();
    const body = await (await call("GET", "/profile")).json();
    expect(body.items.map((i: { key: string }) => i.key).sort()).toEqual(["person.email", "person.full_name"]);
    expect(body.conflicts).toEqual([
      {
        key: "person.dob",
        values: [
          { value: "14 MAR 2003", from: "passport.pdf" },
          { value: "15 MAR 2003", from: "marksheet.pdf" },
        ],
      },
    ]);
  });

  it("takes your confirmation as your own word", async () => {
    const { call, attested } = setup();
    const res = await call("POST", "/profile/confirm", { key: "person.dob", value: "14 MAR 2003" });
    expect(res.status).toBe(200);
    expect(attested[0]).toMatchObject({ key: "person.dob", value: "14 MAR 2003", source: { kind: "attested" } });

    const body = await (await call("GET", "/profile")).json();
    expect(body.conflicts).toEqual([]);
    expect(body.items).toContainEqual({ key: "person.dob", value: "14 MAR 2003", from: "you" });
  });
});

describe("the answer bank and browser settings", () => {
  it("saves, lists and deletes an answer", async () => {
    const { call } = setup();
    await call("POST", "/answers", { question: "Why this scholarship?", answer: "Because…" });
    expect((await (await call("GET", "/answers")).json()).answers).toHaveLength(1);
    await call("DELETE", `/answers?question=${encodeURIComponent("why this scholarship")}`);
    expect((await (await call("GET", "/answers")).json()).answers).toHaveLength(0);
  });

  it("refuses a Chrome address that is not one", async () => {
    const { call } = setup();
    expect((await call("POST", "/browser", { mode: "cdp", endpoint: "chrome please" })).status).toBe(400);
    const ok = await (await call("POST", "/browser", { mode: "cdp", endpoint: "http://127.0.0.1:9222" })).json();
    expect(ok).toMatchObject({ mode: "cdp", endpoint: "http://127.0.0.1:9222" });
  });

  it("only opens web addresses", () => {
    expect(acceptableUrl("file:///etc/passwd")).toBeNull();
    expect(acceptableUrl("javascript:alert(1)")).toBeNull();
    expect(acceptableUrl("https://example.org/apply")?.host).toBe("example.org");
  });
});

describe.skipIf(!CHROME)("a run through the API", () => {
  let server: Server;
  let base = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      const name = (req.url ?? "/").split("?")[0]!.replace(/^\/+/, "") || "apply.html";
      const path = join(FIXTURES, name);
      if (!path.startsWith(FIXTURES) || !existsSync(path)) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(readFileSync(path));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterAll(() => server?.close());

  it("starts, stops for you, takes your answer, and shows the page", async () => {
    const { call, services } = setup();
    await call("POST", "/browser", { mode: "launch", headless: true });

    const started = await (await call("POST", "/apply/start", { url: `${base}/apply.html` })).json();
    expect(started.busy).toBe(true);

    const wait = async () => {
      for (let i = 0; i < 120; i++) {
        const r = await (await call("GET", `/apply/${started.id}`)).json();
        if (!r.busy) return r;
        await new Promise((res) => setTimeout(res, 250));
      }
      throw new Error("the run never stopped");
    };

    const first = await wait();
    expect(first.status).toBe("needs-you");
    expect(first.message).toMatch(/Nothing has been submitted/);
    const page = first.pages.at(-1);
    expect(page.fields.find((f: { label: string }) => f.label === "Full name")).toMatchObject({ status: "filled", value: "Priyam Sharma" });

    const father = page.fields.find((f: { label: string }) => /father/i.test(f.label));
    expect(father.status).toBe("needs-you");

    const answered = await call("POST", `/apply/${started.id}/answer`, { fieldId: father.id, value: "Rakesh Sharma" });
    expect(answered.status).toBe(200);
    const again = await call("POST", `/apply/${started.id}/continue`);
    expect([200, 409]).toContain(again.status);

    const second = await wait();
    const fatherNow = second.pages.at(-1).fields.find((f: { label: string }) => /father/i.test(f.label));
    expect(fatherNow.status === "filled" || fatherNow.status === "already").toBe(true);
    expect(services.memory.answerFor("Father's name")?.answer).toBe("Rakesh Sharma");

    const shot = await call("GET", `/apply/${started.id}/screenshot`);
    expect(shot.headers.get("content-type")).toBe("image/png");
    expect((await shot.arrayBuffer()).byteLength).toBeGreaterThan(1000);

    expect((await (await call("DELETE", `/apply/${started.id}`)).json()).ok).toBe(true);
    expect((await call("GET", `/apply/${started.id}`)).status).toBe(404);
  }, 90_000);
});
