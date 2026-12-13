import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { KEY, planFill } from "@lazy-susan/core";
import { readDocument, readPdf } from "@lazy-susan/reader";
import type { SmartRead } from "@lazy-susan/profile";
import { fillHtml, fillPdf } from "./fill.js";
import { pagePng } from "./pages.js";
import { CORPUS, OUT, essayFor, loadState, rulesWith, runOf } from "./state.js";
import { writeContext } from "./context.js";
import { AgentServices, READABLE, agentRoutes, summary } from "./agent.js";
import { guard, guardFromEnv, isLoopback } from "./guard.js";

const access = guardFromEnv();
const app = new Hono();
let state = loadState();
const JOURNAL_FILE = join(OUT, ".journal.json");
const DOCS = join(CORPUS, "docs");

/** A file name from a URL or an upload, never a path. */
function bareName(raw: string): string {
  return basename(raw.replace(/\\/g, "/")).replace(/[^\w.\- ()]/g, "").trim();
}

app.use("*", guard(access));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "something went wrong on this machine; the details are in the server log" }, 500);
});

function persist(): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(JOURNAL_FILE, JSON.stringify(state.journal.entries, null, 2));
}

function recalc(): void {
  state.index = state.journal.rebuild();
  persist();
}

/**
 * Re-reads the folder after a document or the notes change.
 *
 * A reload must not throw away answers typed on this machine: the journal is
 * memory first, disk second, and a fresh `loadState` knows nothing about either.
 * So the non-commit entries are carried over, de-duplicated against what the
 * new state already holds, and the index is rebuilt from the union.
 */
function reloadState(): void {
  const carried = state.journal.entries.filter((e) => e.op.op !== "commit");
  state = loadState();

  for (const entry of carried) {
    const op = entry.op;
    if (op.op !== "attest" && op.op !== "resolve") continue;
    const same = state.journal.entries.some(
      (e) =>
        e.op.op === op.op &&
        (e.op.op === "attest" || e.op.op === "resolve") &&
        e.op.fact.key === op.fact.key &&
        e.op.fact.value === op.fact.value,
    );
    if (same) continue;
    state.journal.append(op, entry.at);
  }

  state.index = state.journal.rebuild();
  persist();
}

/** Your key, your answer bank, and the runs in a real browser. */
const agentServices = new AgentServices({
  dataDir: process.env.LS_DATA ?? join(OUT, "agent"),
  docsDir: join(CORPUS, "docs"),
  index: () => state.index,
  docs: () => state.docs,
  attest: (fact) => {
    state.journal.append({ op: "attest", label: `confirmed ${fact.key}`, fact }, new Date().toISOString());
    recalc();
  },
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/state", (c) =>
  c.json({
    readAt: state.readAt,
    counters: state.counters,
    documents: state.docs,
    forms: state.forms.map((f) => ({ id: f.id, title: f.title, kind: f.kind, fields: f.fields.length })),
    indexHash: state.index.hash(),
    journal: {
      entries: state.journal.entries.length,
      head: state.journal.head(),
      verified: state.journal.verify(),
    },
    context: state.context,
    keys: KEY,
  }),
);

/** The paragraph about you, kept in the folder as one small file. */
app.get("/api/context", (c) => c.json(state.context));

app.post("/api/context", async (c) => {
  const body = await c.req.json<{ text?: string }>().catch(() => ({}) as never);
  const text = typeof body.text === "string" ? body.text : "";
  if (text.length > 20_000) return c.json({ error: "that is longer than a paragraph; keep it under 20,000 characters" }, 400);
  const written = writeContext(text);
  reloadState();
  return c.json({ context: { text: written.text, savedAt: written.savedAt }, indexHash: state.index.hash() });
});

/**
 * A document arrives from the page, not from the generator.
 *
 * It is written into the same folder the night run reads, read immediately, and
 * its extraction is written where the next start will find it. The name is
 * stripped to a bare file name: this endpoint takes one file, not a path.
 */
app.post("/api/documents", async (c) => {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!(file instanceof File)) return c.json({ error: "send one file in the `file` field" }, 400);

  const name = bareName(file.name);
  if (!name || !READABLE.test(name)) {
    return c.json({ error: "send a .pdf, .docx, .txt, .md, or a photo (.png, .jpg, .webp)" }, 400);
  }
  if (file.size > 25 * 1024 * 1024) return c.json({ error: "keep a file under 25 MB" }, 400);

  mkdirSync(DOCS, { recursive: true });
  writeFileSync(join(DOCS, name), new Uint8Array(await file.arrayBuffer()));

  // Rules first, then the person's own model if they gave a key. A model's
  // value enters only when its quote is found in the file; the rest waits on
  // the profile page for a yes.
  const read = await agentServices.read(name);
  saveExtraction(name, read);
  return c.json({ ...summary(name, read), extraction: read.extraction });
});

/** Writes a read where the next start finds it, and folds it into the ledger now. */
function saveExtraction(name: string, read: SmartRead): void {
  const extractionsDir = join(CORPUS, "extractions");
  mkdirSync(extractionsDir, { recursive: true });
  writeFileSync(
    join(extractionsDir, `${name.replace(/\.[^.]+$/, "")}.json`),
    JSON.stringify(read.extraction, null, 2),
  );
  reloadState();
}

app.get("/api/form/:id", async (c) => {
  const formId = c.req.param("id");
  const months = Number(c.req.query("months") ?? 3);
  const rules = rulesWith({ addressProofMaxAgeMonths: Number.isFinite(months) ? months : 3 });
  if (!state.forms.some((f) => f.id === formId)) return c.notFound();
  const run = runOf(state, formId, rules);
  return c.json({ run, rules });
});

app.post("/api/answer", async (c) => {
  const body = await c.req.json<{ formId: string; key: string; value: string }>();
  if (!body.key || !body.value?.trim()) return c.json({ error: "key and value are required" }, 400);

  // The page keeps answers in its own state and pushes them here when it needs
  // the server to know. Sending the same one twice must not grow the journal.
  const already = state.journal.entries.some(
    (e) => e.op.op === "attest" && e.op.fact.key === body.key && e.op.fact.value === body.value.trim(),
  );
  if (already) return c.json({ ok: true, indexHash: state.index.hash(), already: true });

  state.journal.append(
    {
      op: "attest",
      label: `answer ${body.key}`,
      fact: {
        key: body.key,
        value: body.value.trim(),
        source: { kind: "attested", at: new Date().toISOString(), formId: body.formId, by: "human" },
      },
    },
    new Date().toISOString(),
  );
  recalc();
  return c.json({ ok: true, indexHash: state.index.hash() });
});

app.post("/api/resolve", async (c) => {
  const body = await c.req.json<{ formId: string; key: string; value: string; against: string }>();
  state.journal.append(
    {
      op: "resolve",
      label: `resolve ${body.key}`,
      fact: {
        key: body.key,
        value: body.value,
        source: {
          kind: "attested",
          at: new Date().toISOString(),
          formId: body.formId,
          by: "human",
          resolvedAgainst: body.against,
        },
      },
    },
    new Date().toISOString(),
  );
  recalc();
  return c.json({ ok: true, indexHash: state.index.hash() });
});

app.post("/api/undo", (c) => {
  const before = state.index.hash();
  const { removed } = state.journal.undo();
  recalc();
  return c.json({
    ok: Boolean(removed),
    removed: removed ? { seq: removed.seq, label: removed.op.label, hash: removed.hash } : null,
    before,
    after: state.index.hash(),
  });
});

app.get("/api/page/:file/:page", (c) => {
  const file = bareName(c.req.param("file"));
  if (!/\.pdf$/i.test(file) || !existsSync(join(DOCS, file))) return c.notFound();
  const page = Math.min(500, Math.max(1, Math.floor(Number(c.req.param("page")) || 1)));
  const png = pagePng(file, page);
  return c.body(readFileSync(png), 200, { "content-type": "image/png", "cache-control": "private, max-age=3600" });
});

app.get("/api/doc/:file", (c) => {
  const file = bareName(c.req.param("file"));
  if (!/\.pdf$/i.test(file)) return c.notFound();
  const path = join(DOCS, file);
  if (!existsSync(path)) return c.notFound();
  return c.body(readFileSync(path), 200, { "content-type": "application/pdf" });
});

/**
 * The text of a file that has no pages, so the interface can show the line a
 * value came from with the lines around it.
 */
app.get("/api/document/:file", (c) => {
  const file = bareName(c.req.param("file"));
  const path = join(DOCS, file);
  if (!file || !existsSync(path)) return c.notFound();
  if (/\.pdf$/i.test(file)) return c.json({ file, format: "pdf" as const, lines: [] as string[] });

  const raw = readDocument(path, readPdf);
  return c.json({
    file,
    format: raw.format,
    lines: raw.pages.flatMap((p) => p.lines.map((l) => l.text)),
  });
});

/** Drafts the long answer with your own model when you asked for it and gave a key. */
app.post("/api/essay", async (c) => {
  const body = await c.req
    .json<{ formId?: string; question?: string; allowModel?: boolean }>()
    .catch(() => ({}) as never);
  const formId = String(body.formId ?? "");
  const spec = state.forms.find((f) => f.id === formId);
  const question =
    (typeof body.question === "string" && body.question.trim().slice(0, 2000)) ||
    spec?.fields.find((f) => f.type === "textarea")?.label ||
    "Why are you a good fit?";
  const drafter = body.allowModel ? agentServices.drafter() : undefined;
  return c.json(await essayFor(state, formId, question, drafter));
});

app.post("/api/fill/:id", async (c) => {
  const formId = c.req.param("id");
  const months = Number(c.req.query("months") ?? 3);
  const spec = state.forms.find((f) => f.id === formId);
  if (!spec) return c.notFound();

  const run = runOf(state, formId, rulesWith({ addressProofMaxAgeMonths: Number.isFinite(months) ? months : 3 }));
  const plan = planFill(run);
  mkdirSync(OUT, { recursive: true });

  for (const field of spec.fields.filter((f) => f.type === "textarea")) {
    const view = await essayFor(state, formId, field.label);
    if (view.draft.refused || !view.draft.text) {
      plan.blocked.push(`${field.label}: ${view.draft.refused ?? "nothing written yet"}`);
    }
  }

  if (spec.kind === "pdf") {
    const out = join(OUT, `${formId}.filled.pdf`);
    const result = await fillPdf(join(CORPUS, "forms", `${formId}.pdf`), plan, out);
    return c.json({ kind: "pdf", file: `${formId}.filled.pdf`, url: `/files/${formId}.filled.pdf`, ...result, plan });
  }

  const html = fillHtml(join(CORPUS, "forms", `${spec.id}.html`), plan);
  writeFileSync(join(OUT, `${formId}.filled.html`), html);
  return c.json({ kind: "html", file: `${formId}.filled.html`, url: `/files/${formId}.filled.html`, plan });
});


const port = Number(process.env.PORT ?? 4757);
const reachable = isLoopback(access.host) || access.host === "0.0.0.0" || access.host === "::" ? "127.0.0.1" : access.host;
app.route("/api", agentRoutes(agentServices, saveExtraction, { localBase: `http://${reachable.includes(":") ? `[${reachable}]` : reachable}:${port}` }));

// Filled copies, and the sample forms a browser can be pointed at.
app.use("/files/*", serveStatic({ root: OUT }));
app.use("/forms/*", serveStatic({ root: CORPUS }));
app.use("/*", serveStatic({ root: join(import.meta.dirname, "../../web/dist") }));
app.get("*", serveStatic({ path: join(import.meta.dirname, "../../web/dist/index.html") }));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void agentServices.closeAll().finally(() => process.exit(0));
  });
}

serve({ fetch: app.fetch, port, hostname: access.host }, (info) => {
  const shown = access.host.includes(":") ? `[${access.host}]` : access.host;
  console.log(`lazy susan on http://${shown}:${info.port}${access.token ? "  (token required)" : ""}`);
  console.log(`${state.docs.length} documents, ${state.counters.facts} facts, journal ${state.journal.entries.length} entries`);
});
