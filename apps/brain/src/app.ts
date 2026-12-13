import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "@hono/node-server/serve-static";
import { z } from "zod";
import { KEY, isKnownKey, planFill } from "@lazy-susan/core";
import type { Fact, Op } from "@lazy-susan/core";
import { readDocument, readPdf } from "@lazy-susan/reader";
import type { SmartRead } from "@lazy-susan/profile";
import { fillHtml, fillPdf } from "./fill.js";
import { pagePng } from "./pages.js";
import { essayFor, loadState, rulesWith, runOf } from "./state.js";
import type { AppState } from "./state.js";
import { writeContext } from "./context.js";
import { AgentServices, READABLE, agentRoutes, summary } from "./agent.js";
import { guard } from "./guard.js";
import type { GuardOptions } from "./guard.js";
import { ensureHome, writeJsonPrivate, writePrivate } from "./paths.js";
import type { Paths } from "./paths.js";

export interface AppConfig {
  paths: Paths;
  access: GuardOptions;
  /** Where this server's own browser can reach the sample forms. */
  localBase?: string;
  /** The built web page; left out in tests. */
  webDist?: string;
}

/** One answer or confirmation of yours, as kept in the journal file. */
interface UserEntry {
  op: Extract<Op, { op: "attest" | "resolve" }>;
  at: string;
}

const MAX_UPLOAD = 25 * 1024 * 1024;

/** A file name from a URL or an upload, never a path. */
export function bareName(raw: string): string {
  return basename(raw.replace(/\\/g, "/")).replace(/[^\w.\- ()]/g, "").trim();
}

const factBody = z.object({
  formId: z.string().max(200).optional(),
  key: z.string().min(1).max(200),
  value: z.string().max(5000),
});

function readUserEntries(path: string): UserEntry[] {
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is UserEntry =>
        !!e &&
        typeof e === "object" &&
        typeof (e as UserEntry).at === "string" &&
        ((e as UserEntry).op?.op === "attest" || (e as UserEntry).op?.op === "resolve") &&
        typeof (e as UserEntry).op.fact?.key === "string",
    );
  } catch (err) {
    console.warn(`journal: could not read ${path}: ${(err as Error).message}`);
    return [];
  }
}

/**
 * The whole server, built from a folder and an access rule. `index.ts` starts
 * it; tests build it on a scratch folder.
 */
export function createApp(config: AppConfig) {
  const { paths } = config;
  ensureHome(paths);

  const app = new Hono();
  const userEntries = readUserEntries(paths.journal);
  let state: AppState = build();

  /** Documents and your files first, then every answer you gave, in order. */
  function build(): AppState {
    const next = loadState(paths);
    for (const e of userEntries) next.journal.append(e.op, e.at);
    next.index = next.journal.rebuild();
    return next;
  }

  function reload(): void {
    state = build();
  }

  function record(op: UserEntry["op"]): void {
    const at = new Date().toISOString();
    userEntries.push({ op, at });
    writeJsonPrivate(paths.journal, userEntries);
    state.journal.append(op, at);
    state.index = state.journal.rebuild();
  }

  function attest(fact: Fact, label: string): void {
    record({ op: "attest", label, fact });
  }

  const agentServices = new AgentServices({
    dataDir: paths.agent,
    docsDir: paths.docs,
    index: () => state.index,
    docs: () => state.docs,
    attest: (fact) => attest(fact, `confirmed ${fact.key}`),
  });

  /** Writes a read where the next start finds it, and folds it in now. */
  function saveExtraction(name: string, read: SmartRead): void {
    // An older extraction of the same file, named without its extension.
    const legacy = join(paths.extractions, `${name.replace(/\.[^.]+$/, "")}.json`);
    if (existsSync(legacy)) {
      try {
        if ((JSON.parse(readFileSync(legacy, "utf8")) as { file?: string }).file === name) rmSync(legacy);
      } catch {
        /* not ours to judge; leave it */
      }
    }
    writeJsonPrivate(join(paths.extractions, `${name}.json`), read.extraction);
    reload();
  }

  app.use("*", guard(config.access));

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "something went wrong on this machine; the details are in the server log" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/state", (c) =>
    c.json({
      readAt: state.readAt,
      counters: state.counters,
      documents: state.docs,
      forms: state.forms.map((f) => ({ id: f.id, title: f.title, kind: f.kind, fields: f.fields.length })),
      answers: userEntries.length,
      context: state.context,
      keys: KEY,
    }),
  );

  /* ---------- documents ---------- */

  app.get("/api/context", (c) => c.json(state.context));

  app.post("/api/context", async (c) => {
    const body = await c.req.json<{ text?: unknown }>().catch(() => ({}) as { text?: unknown });
    const text = typeof body.text === "string" ? body.text : "";
    if (text.length > 20_000) return c.json({ error: "keep it under 20,000 characters" }, 400);
    const written = writeContext(text, paths.context);
    reload();
    return c.json({ context: { text: written.text, savedAt: written.savedAt } });
  });

  /**
   * A document from the page. It is saved under your folder, read at once with
   * the rules and, when you gave a key, your model; the model's values wait on
   * the profile page until you say they are right.
   */
  app.post(
    "/api/documents",
    bodyLimit({ maxSize: MAX_UPLOAD + 64 * 1024, onError: (c) => c.json({ error: "keep a file under 25 MB" }, 413) }),
    async (c) => {
      const form = await c.req.parseBody();
      const file = form.file;
      if (!(file instanceof File)) return c.json({ error: "send one file in the `file` field" }, 400);

      const name = bareName(file.name);
      if (!name || !READABLE.test(name)) {
        return c.json({ error: "send a .pdf, .docx, .txt, .md, or a photo (.png, .jpg, .webp)" }, 400);
      }
      if (file.size > MAX_UPLOAD) return c.json({ error: "keep a file under 25 MB" }, 413);

      writePrivate(join(paths.docs, name), new Uint8Array(await file.arrayBuffer()));
      // A new copy of a file makes its old page pictures wrong.
      dropPages(name);
      const read = await agentServices.read(name);
      saveExtraction(name, read);
      return c.json({ ...summary(name, read), extraction: read.extraction });
    },
  );

  function dropPages(name: string): void {
    const stem = name.replace(/[^\w.-]/g, "_").replace(/\.pdf$/i, "");
    if (!existsSync(paths.pages)) return;
    for (const f of readdirSync(paths.pages)) if (f.startsWith(`${stem}-p`)) rmSync(join(paths.pages, f), { force: true });
  }

  /** Forgets a document: the file, what was read from it, and its pictures. */
  app.delete("/api/documents/:file", async (c) => {
    const name = bareName(c.req.param("file"));
    const path = join(paths.docs, name);
    if (!name || !existsSync(path)) return c.json({ error: "no such document" }, 404);
    rmSync(path, { force: true });
    rmSync(join(paths.extractions, `${name}.json`), { force: true });
    const legacy = join(paths.extractions, `${name.replace(/\.[^.]+$/, "")}.json`);
    if (existsSync(legacy)) {
      try {
        if ((JSON.parse(readFileSync(legacy, "utf8")) as { file?: string }).file === name) rmSync(legacy);
      } catch {
        /* leave it */
      }
    }
    dropPages(name);
    agentServices.dropUnconfirmedFile(name);
    reload();
    return c.json({ ok: true, documents: state.docs.length });
  });

  app.get("/api/documents/:file/pages/:page", (c) => {
    const file = bareName(c.req.param("file"));
    if (!/\.pdf$/i.test(file) || !existsSync(join(paths.docs, file))) return c.json({ error: "no such document" }, 404);
    const page = Math.min(500, Math.max(1, Math.floor(Number(c.req.param("page")) || 1)));
    const png = pagePng(paths, file, page);
    return c.body(readFileSync(png), 200, { "content-type": "image/png", "cache-control": "private, max-age=3600" });
  });

  /**
   * The text of a file that has no pages, so the interface can show the line a
   * value came from with the lines around it.
   */
  app.get("/api/documents/:file/text", (c) => {
    const file = bareName(c.req.param("file"));
    const path = join(paths.docs, file);
    if (!file || !existsSync(path)) return c.json({ error: "no such document" }, 404);
    if (/\.pdf$/i.test(file)) return c.json({ file, format: "pdf" as const, lines: [] as string[] });
    const raw = readDocument(path, readPdf);
    return c.json({ file, format: raw.format, lines: raw.pages.flatMap((p) => p.lines.map((l) => l.text)) });
  });

  /* ---------- your answers ---------- */

  app.post("/api/answer", async (c) => {
    const parsed = factBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !parsed.data.value.trim()) return c.json({ error: "key and value are required" }, 400);
    const { key, formId } = parsed.data;
    const value = parsed.data.value.trim();
    if (!isKnownKey(key)) return c.json({ error: `not a detail this app knows: ${key}` }, 400);

    // Sending the same answer again does not grow the journal.
    if (state.index.attestedFor(key)?.value === value) return c.json({ ok: true, already: true });
    attest({ key, value, source: { kind: "attested", at: new Date().toISOString(), formId: formId ?? "app", by: "human" } }, `answer ${key}`);
    return c.json({ ok: true });
  });

  app.post("/api/resolve", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = factBody.extend({ against: z.string().max(300) }).safeParse(body);
    if (!parsed.success || !parsed.data.value.trim()) return c.json({ error: "key, value and against are required" }, 400);
    const { key, formId, against } = parsed.data;
    if (!isKnownKey(key)) return c.json({ error: `not a detail this app knows: ${key}` }, 400);
    record({
      op: "resolve",
      label: `resolve ${key}`,
      fact: {
        key,
        value: parsed.data.value.trim(),
        source: { kind: "attested", at: new Date().toISOString(), formId: formId ?? "app", by: "human", resolvedAgainst: against },
      },
    });
    return c.json({ ok: true });
  });

  /** Takes back your last answer. Only yours: what a document says is not undone here. */
  app.post("/api/undo", (c) => {
    const last = userEntries.pop();
    if (!last) return c.json({ ok: false, removed: null });
    writeJsonPrivate(paths.journal, userEntries);
    reload();
    return c.json({ ok: true, removed: { label: last.op.label } });
  });

  /* ---------- the sample forms ---------- */

  app.get("/api/form/:id", (c) => {
    const formId = c.req.param("id");
    if (!state.forms.some((f) => f.id === formId)) return c.json({ error: "no such form" }, 404);
    const months = Number(c.req.query("months") ?? 3);
    const rules = rulesWith({ addressProofMaxAgeMonths: Number.isFinite(months) ? months : 3 });
    return c.json({ run: runOf(state, formId, rules), rules });
  });

  /** Drafts the long answer, with your own model when you asked for it and gave a key. */
  app.post("/api/essay", async (c) => {
    const body = await c.req
      .json<{ formId?: unknown; question?: unknown; allowModel?: unknown }>()
      .catch(() => ({}) as Record<string, unknown>);
    const formId = typeof body.formId === "string" ? body.formId : "";
    const spec = state.forms.find((f) => f.id === formId);
    const question =
      (typeof body.question === "string" && body.question.trim().slice(0, 2000)) ||
      spec?.fields.find((f) => f.type === "textarea")?.label ||
      "Why are you a good fit?";
    const drafter = body.allowModel === true ? agentServices.drafter() : undefined;
    return c.json(await essayFor(state, formId, question, drafter));
  });

  app.post("/api/fill/:id", async (c) => {
    const formId = c.req.param("id");
    const spec = state.forms.find((f) => f.id === formId);
    if (!spec) return c.json({ error: "no such form" }, 404);
    const months = Number(c.req.query("months") ?? 3);

    const run = runOf(state, formId, rulesWith({ addressProofMaxAgeMonths: Number.isFinite(months) ? months : 3 }));
    const plan = planFill(run);

    for (const field of spec.fields.filter((f) => f.type === "textarea")) {
      const view = await essayFor(state, formId, field.label);
      if (view.draft.refused || !view.draft.text) {
        plan.blocked.push(`${field.label}: ${view.draft.refused ?? "nothing written yet"}`);
      }
    }

    if (spec.kind === "pdf") {
      const out = join(paths.filled, `${formId}.filled.pdf`);
      const result = await fillPdf(join(paths.forms, `${formId}.pdf`), plan, out);
      return c.json({ kind: "pdf", file: `${formId}.filled.pdf`, url: `/files/${formId}.filled.pdf`, ...result, plan });
    }

    const html = fillHtml(join(paths.forms, `${spec.id}.html`), plan);
    writePrivate(join(paths.filled, `${formId}.filled.html`), html);
    return c.json({ kind: "html", file: `${formId}.filled.html`, url: `/files/${formId}.filled.html`, plan });
  });

  /* ---------- your model, profile and the browser agent ---------- */

  app.route("/api", agentRoutes(agentServices, saveExtraction, { localBase: config.localBase }));

  // Filled copies only; the rest of your folder is never served as files.
  app.use(
    "/files/*",
    serveStatic({ root: paths.filled, rewriteRequestPath: (p) => p.replace(/^\/files/, "") }),
  );
  // The sample forms, so the agent's own browser can open them.
  app.use(
    "/forms/*",
    serveStatic({ root: paths.forms, rewriteRequestPath: (p) => p.replace(/^\/forms/, "") }),
  );
  if (config.webDist) {
    app.use("/*", serveStatic({ root: config.webDist }));
    app.get("*", serveStatic({ path: join(config.webDist, "index.html") }));
  }

  return {
    app,
    agentServices,
    state: () => state,
    close: () => agentServices.closeAll(),
  };
}
