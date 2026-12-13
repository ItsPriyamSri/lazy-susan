import { chromium } from "playwright-core";
import type { Browser, BrowserContext, Page } from "playwright-core";
import type { Llm } from "@lazy-susan/llm";
import { apply, mark } from "./execute.js";
import { planPage } from "./plan.js";
import type { ProfileItem, Upload } from "./plan.js";
import { fingerprint, snapshot } from "./snapshot.js";
import { normaliseLabel } from "./rules.js";
import type { Memory } from "./store.js";
import type { Field, FieldReport, PageReport, RunState, Snapshot } from "./types.js";

export type BrowserChoice =
  /** A Chrome the agent starts. With a profile folder, your sign-ins survive between runs. */
  | { kind: "launch"; executablePath?: string; userDataDir?: string; headless?: boolean }
  /** Your own running Chrome, started with --remote-debugging-port. The agent opens one tab and leaves the rest alone. */
  | { kind: "cdp"; endpoint: string }
  /** A page someone else already opened (tests, embedding). */
  | { kind: "page"; page: Page };

export interface AgentOptions {
  url: string;
  /** Read again for every page, so a value you confirm mid-run is used on the next one. */
  profile: ProfileItem[] | (() => ProfileItem[]);
  uploads?: Upload[];
  memory: Memory;
  llm?: Llm;
  browser: BrowserChoice;
  /** Press Next by itself when a page is complete. On by default; Submit is never pressed. */
  autoAdvance?: boolean;
  maxPages?: number;
  /** Called whenever the state changes, for a live dashboard. */
  onUpdate?: (state: RunState) => void;
}

export async function openBrowser(choice: BrowserChoice): Promise<{ page: Page; close: () => Promise<void> }> {
  if (choice.kind === "page") return { page: choice.page, close: async () => {} };

  if (choice.kind === "cdp") {
    const browser: Browser = await chromium.connectOverCDP(choice.endpoint);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = await context.newPage();
    // Your browser is yours: only the tab the agent opened is closed.
    return { page, close: async () => void (await page.close().catch(() => {})) };
  }

  const executablePath = choice.executablePath ?? process.env.CHROME_PATH;
  const common = {
    headless: choice.headless ?? false,
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    args: ["--disable-blink-features=AutomationControlled", ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])],
    viewport: { width: 1200, height: 900 },
  };

  try {
    if (choice.userDataDir) {
      const context: BrowserContext = await chromium.launchPersistentContext(choice.userDataDir, common);
      const page = context.pages()[0] ?? (await context.newPage());
      return { page, close: () => context.close() };
    }
    const { viewport, ...launch } = common;
    const browser = await chromium.launch(launch);
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    return { page, close: () => browser.close() };
  } catch (err) {
    const msg = (err as Error).message;
    if (!executablePath && /chrome|executable|channel/i.test(msg)) {
      throw new Error("Could not start Chrome. Install Google Chrome, or set CHROME_PATH to a Chrome or Chromium binary.");
    }
    throw err;
  }
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(250);
}

const fieldKey = (f: Field) => `${f.kind}\u0001${normaliseLabel(f.label)}\u0001${f.section ?? ""}`;
const optionsSig = (f: Field) => (f.options ?? []).join("\u0001");

/**
 * One application, from the first page to the last box before Submit.
 *
 * It fills what your profile proves, checks every value stuck, presses Next
 * only when a page is complete, and stops at anything that is yours: a
 * question it cannot answer, a declaration, a captcha, a code, and always the
 * final Submit.
 */
export class FormAgent {
  readonly state: RunState;
  private page!: Page;
  private closeBrowser: () => Promise<void> = async () => {};
  private lastFields: Field[] = [];
  private host = "";

  private constructor(private readonly opts: AgentOptions) {
    this.state = {
      id: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      startUrl: opts.url,
      status: "working",
      message: "Opening the page.",
      pages: [],
    };
  }

  /**
   * Opens the browser on the page and stops there. A failure is kept in the
   * agent's state rather than thrown, so the caller always gets something it
   * can close.
   */
  static async open(opts: AgentOptions): Promise<FormAgent> {
    const agent = new FormAgent(opts);
    try {
      const { page, close } = await openBrowser(opts.browser);
      agent.page = page;
      agent.closeBrowser = close;
      await page.goto(opts.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await settle(page);
    } catch (err) {
      agent.fail(err);
    }
    return agent;
  }

  /** Opens the page and fills it in one go. */
  static async start(opts: AgentOptions): Promise<FormAgent> {
    const agent = await FormAgent.open(opts);
    if (agent.state.status !== "error") await agent.run();
    return agent;
  }

  private emit(): void {
    this.opts.onUpdate?.(structuredClone(this.state));
  }

  private fail(err: unknown): void {
    this.state.status = "error";
    this.state.message = `Something went wrong: ${(err as Error).message.split("\n")[0]}`;
    this.emit();
  }

  /** Fills the current page, then moves on page by page until something needs you. */
  async run(): Promise<RunState> {
    try {
      const max = this.opts.maxPages ?? 12;
      for (let guard = 0; guard < max; guard++) {
        this.state.status = "working";
        this.state.message = "Filling the page.";
        this.emit();

        const report = await this.fillPage();
        const moved = await this.decide(report);
        this.emit();
        if (!moved) break;
      }
    } catch (err) {
      this.fail(err);
    }
    return this.state;
  }

  /** Set by `continue`: you looked at the page, so Next may be pressed once. */
  private advanceOnce = false;

  /** You did your part on the page (or answered in the app); carry on from here. */
  async continue(): Promise<RunState> {
    this.advanceOnce = true;
    return this.run();
  }

  /**
   * Your answer to a box the agent could not fill. It is kept, so the same
   * question on any later form is answered without asking.
   */
  async answer(fieldId: string, value: string): Promise<RunState> {
    const current = this.state.pages.at(-1);
    const f = current?.fields.find((x) => x.id === fieldId);
    if (!f) throw new Error(`no such box on the current page: ${fieldId}`);
    this.opts.memory.saveAnswer(f.label, value, this.host);
    return this.run();
  }

  async screenshot(): Promise<Buffer> {
    return this.page.screenshot({ fullPage: false });
  }

  url(): string {
    return this.page?.url() ?? this.opts.url;
  }

  async close(): Promise<void> {
    await this.closeBrowser().catch(() => {});
  }

  private async fillPage(): Promise<PageReport> {
    this.host = (() => {
      try {
        return new URL(this.page.url()).host;
      } catch {
        return "";
      }
    })();

    const decided = new Map<string, FieldReport>();
    const tried = new Map<string, string>();
    let snap: Snapshot | undefined;
    let modelError: string | undefined;

    // Up to three passes: choosing a state loads its districts, ticking "I
    // have work experience" reveals the employer box.
    for (let pass = 0; pass < 3; pass++) {
      const read = await snapshot(this.page);
      snap = read.snap;
      this.lastFields = snap.fields;

      const fresh = snap.fields.filter((f) => {
        const k = fieldKey(f);
        if (!decided.has(k)) return true;
        const prev = decided.get(k)!;
        const unfinished = prev.status === "needs-you" || prev.status === "skipped" || prev.status === "failed";
        return unfinished && f.value.trim() === "" && tried.get(k) !== optionsSig(f);
      });
      if (!fresh.length) break;

      const plan = await planPage({
        snap: { ...snap, fields: fresh },
        host: this.host,
        profile: typeof this.opts.profile === "function" ? this.opts.profile() : this.opts.profile,
        uploads: this.opts.uploads,
        memory: this.opts.memory,
        llm: this.opts.llm,
      });
      modelError ??= plan.modelError;

      const marks = new Map<number, { id: string; colour: "green" | "amber" | "red" }[]>();
      const addMark = (f: Field, colour: "green" | "amber" | "red") => {
        if (!marks.has(f.frame)) marks.set(f.frame, []);
        marks.get(f.frame)!.push({ id: f.id, colour });
      };

      let typed = 0;
      for (const d of plan.decisions) {
        const field = fresh.find((f) => f.id === d.fieldId)!;
        const k = fieldKey(field);
        tried.set(k, optionsSig(field));
        const base: Omit<FieldReport, "status"> = {
          id: field.id,
          label: field.label,
          kind: field.kind,
          required: field.required,
          ...(field.section ? { section: field.section } : {}),
          ...(field.options?.length ? { options: field.options } : {}),
          reason: d.reason,
          ...(d.key ? { key: d.key } : {}),
          ...(d.check ? { check: d.check } : {}),
          ...(d.draft ? { draft: d.draft } : {}),
          ...(d.suggestion ? { suggestion: d.suggestion } : {}),
        };

        if (d.action === "fill") {
          const frame = read.frames[field.frame]!;
          const done = await apply(frame, field, d);
          typed++;
          if (done.ok) {
            decided.set(k, { ...base, status: "filled", value: field.kind === "file" ? done.shown : (done.shown ?? d.value), via: d.via, reason: d.reason || "From your profile." });
            addMark(field, "green");
            if (d.via === "model" && d.key) this.opts.memory.remember(this.host, field.label, d.key);
          } else {
            decided.set(k, { ...base, status: "failed", via: d.via, suggestion: d.value, reason: done.reason ?? "It did not stick." });
            addMark(field, "amber");
          }
        } else if (d.action === "stop") {
          decided.set(k, { ...base, status: "your-turn" });
          addMark(field, "red");
        } else if (d.action === "ask") {
          decided.set(k, { ...base, status: "needs-you" });
          addMark(field, "amber");
        } else {
          const had = field.value.trim() !== "";
          decided.set(k, { ...base, status: had ? "already" : "skipped", ...(had ? { value: field.value } : {}) });
        }
      }

      for (const [frameIndex, list] of marks) {
        const frame = read.frames[frameIndex];
        if (frame) await mark(frame, list);
      }
      if (!typed) break;
      await settle(this.page);
    }

    // Report boxes in the order the page shows them now. On a second run of
    // the same page, a box the agent filled the first time is still its work.
    const final = snap!;
    const before = this.state.pages.at(-1);
    const earlier = new Map<string, FieldReport>();
    if (before && before.url === final.url) {
      for (const r of before.fields) earlier.set(`${r.kind}\u0001${normaliseLabel(r.label)}\u0001${r.section ?? ""}`, r);
    }
    const fields: FieldReport[] = [];
    const used = new Set<FieldReport>();
    for (const f of final.fields) {
      const k = fieldKey(f);
      let r = decided.get(k);
      if (!r || used.has(r)) continue;
      used.add(r);
      const old = earlier.get(k);
      if (r.status === "already" && old?.status === "filled" && normaliseLabel(old.value ?? "") === normaliseLabel(f.value)) r = old;
      fields.push({ ...r, id: f.id });
    }

    const next = final.buttons.find((b) => b.role === "next");
    const submit = final.buttons.find((b) => b.role === "submit");
    const report: PageReport = {
      index: this.state.pages.length,
      url: final.url,
      title: final.title,
      fields,
      blockers: final.blockers,
      errors: final.errors,
      ...(next ? { next: next.text } : {}),
      ...(submit ? { submit: submit.text } : {}),
    };

    // A re-run of the same page replaces its report rather than adding a new one.
    const prev = this.state.pages.at(-1);
    if (prev && prev.url === report.url && prev.title === report.title && sameShape(prev, report)) {
      report.index = prev.index;
      this.state.pages[this.state.pages.length - 1] = report;
    } else {
      this.state.pages.push(report);
    }
    if (modelError) report.errors = [`Your AI model could not be reached (${modelError}). I filled what the rules could.`, ...report.errors];
    this.lastSnap = final;
    return report;
  }

  private lastSnap?: Snapshot;

  /** Returns true when it pressed Next and the page moved on. */
  private async decide(report: PageReport): Promise<boolean> {
    const filled = report.fields.filter((f) => f.status === "filled").length;
    const needs = report.fields.filter((f) => f.required && (f.status === "needs-you" || f.status === "failed"));
    const yours = report.fields.filter((f) => f.status === "your-turn" && (f.required || f.kind !== "checkbox"));
    const where = this.state.pages.length > 1 ? ` on page ${report.index + 1}` : "";

    if (report.blockers.length || needs.length || yours.length) {
      const parts: string[] = [];
      if (needs.length) parts.push(`${needs.length} ${needs.length === 1 ? "box needs" : "boxes need"} an answer from you`);
      if (yours.length) parts.push(`${yours.length} ${yours.length === 1 ? "step is" : "steps are"} yours to do on the page`);
      if (report.blockers.length) parts.push("there is a captcha to solve");
      this.state.status = "needs-you";
      this.state.message = `I filled ${filled}${where}. ${capital(parts.join(", and "))}. Nothing has been submitted.`;
      return false;
    }

    const next = this.lastSnap?.buttons.find((b) => b.role === "next");
    // Next is pressed by itself only on a page the agent actually filled and
    // where nothing is yours. A page with nothing to fill is often a review
    // page whose "Continue" is the real submit, so it waits for you.
    const anyYours = report.fields.some((f) => f.status === "your-turn");
    const mayAdvance = this.advanceOnce || (filled > 0 && !anyYours);
    this.advanceOnce = false;
    if (next && (this.opts.autoAdvance ?? true) && !mayAdvance) {
      this.state.status = "needs-you";
      this.state.message = filled
        ? `I filled ${filled}${where}. Check the page; press Continue here and I will press "${next.text}".`
        : `Nothing on this page${where} was mine to fill. If it is a review page, check it; press Continue here and I will press "${next.text}".`;
      return false;
    }
    if (next && (this.opts.autoAdvance ?? true)) {
      const before = fingerprint(this.lastSnap!);
      const frame = this.page.frames()[next.frame];
      if (!frame) return false;
      await frame.locator(`[data-lsa="${next.id}"]`).first().click({ timeout: 5000 });
      await settle(this.page);
      const after = await snapshot(this.page);
      if (fingerprint(after.snap) === before) {
        report.errors = after.snap.errors;
        this.state.status = "needs-you";
        this.state.message = after.snap.errors.length
          ? `I pressed "${next.text}" but the page did not move on. It says: ${after.snap.errors.slice(0, 2).join(" ")}`
          : `I pressed "${next.text}" but the page did not move on. Have a look at the page.`;
        return false;
      }
      return true;
    }

    if (report.submit) {
      this.state.status = "ready-to-submit";
      this.state.message = `Everything I can fill is in${where}. Check the page, then press "${report.submit}" yourself.`;
      return false;
    }

    this.state.status = "done";
    this.state.message = filled
      ? `I filled ${filled}${where}. There is no Next or Submit button I recognise, so the rest is yours.`
      : "I did not find anything to fill on this page.";
    return false;
  }
}

function sameShape(a: PageReport, b: PageReport): boolean {
  const la = a.fields.map((f) => `${f.kind}:${normaliseLabel(f.label)}`).join("|");
  const lb = b.fields.map((f) => `${f.kind}:${normaliseLabel(f.label)}`).join("|");
  return la === lb;
}

function capital(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}
