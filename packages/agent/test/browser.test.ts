import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { scriptedLlm } from "@lazy-susan/llm";
import type { Ask } from "@lazy-susan/llm";
import { FormAgent, Memory, openBrowser, snapshot } from "../src/index.js";

const CHROME = process.env.CHROME_PATH ?? ["/usr/bin/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const FIXTURES = resolve(__dirname, "fixtures");

let server: Server;
let base = "";
let browser: Browser;

beforeAll(async () => {
  if (!CHROME) return;
  server = createServer((req, res) => {
    const name = (req.url ?? "/").split("?")[0]!.replace(/^\/+/, "") || "apply.html";
    const path = join(FIXTURES, name);
    if (!path.startsWith(FIXTURES) || !existsSync(path)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(readFileSync(path));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.close();
});

const profile = [
  { key: "person.full_name", value: "PRIYAM SHARMA", from: "marksheet-2026.pdf" },
  { key: "person.email", value: "priyam@example.com", from: "resume.docx" },
  { key: "person.phone.mobile", value: "+91 98765 43210", from: "resume.docx" },
  { key: "person.dob", value: "14 MAR 2003", from: "passport.pdf" },
  { key: "person.gender", value: "Male", from: "you" },
  { key: "address.current.state", value: "Karnataka", from: "you" },
  { key: "education.institution", value: "TESTLAND INSTITUTE OF TECHNOLOGY", from: "marksheet-2026.pdf" },
  { key: "education.programme", value: "B.Tech Computer Engineering", from: "marksheet-2026.pdf" },
  { key: "education.gpa", value: "8.6", from: "marksheet-2026.pdf" },
  { key: "education.class12.percentage", value: "94.2%", from: "about-me.txt" },
];

const DRAFT = "I am a third-year B.Tech Computer Engineering student with a CGPA of 8.6.";

/** Stands in for the person's model: answers from labels, the way a careful model would. */
function fakeModel() {
  return scriptedLlm((ask: Ask<unknown>) => {
    if (ask.name !== "form_answers") return undefined;
    const boxes = JSON.parse(ask.prompt.split("Boxes on the page:\n")[1]!.split("\n\nAnswer every box once.")[0]!) as {
      field: string;
      label: string;
    }[];
    return {
      answers: boxes.map((b) => {
        const say = (use: string, keys: string[], value: string) => ({ field: b.field, use, keys, value, note: "" });
        if (/gender/i.test(b.label)) return say("option", ["person.gender"], "Male");
        if (/state/i.test(b.label)) return say("option", ["address.current.state"], "Karnataka");
        if (/class 12/i.test(b.label)) return say("fact", ["education.class12.percentage"], "94.2");
        if (/deserve/i.test(b.label)) return say("draft", ["education.programme", "education.gpa"], DRAFT);
        if (/category/i.test(b.label)) return say("fact", ["person.category"], "General"); // made up: must be refused
        return say("none", [], "");
      }),
    };
  });
}

async function newPage(): Promise<Page> {
  const ctx = await browser.newContext();
  return ctx.newPage();
}

describe.skipIf(!CHROME)("the agent on a real page", () => {
  it("reads labels the way a person does: legends, aria, placeholders, shadow DOM, iframes", async () => {
    const page = await newPage();
    await page.goto(`${base}/apply.html`);
    const { snap } = await snapshot(page);
    const labels = snap.fields.map((f) => `${f.kind}:${f.label}`);
    expect(labels).toEqual([
      "text:Full name",
      "text:Father's name",
      "email:Email address",
      "tel:Mobile number",
      "date:Date of birth",
      "radio:Gender",
      "select:Category",
      "select:State of domicile",
      "combobox:College",
      "text:Class 12 percentage",
      "text:Annual family income",
      "textarea:Why do you deserve this scholarship? (max 100 words)",
    ]);
    const by = Object.fromEntries(snap.fields.map((f) => [f.label, f]));
    expect(by["Full name"]!.required).toBe(true);
    expect(by["Gender"]!.options).toEqual(["Male", "Female", "Other"]);
    expect(by["Date of birth"]!.format).toBe("DD/MM/YYYY");
    expect(by["Category"]!.options).toEqual(["General", "OBC", "SC", "ST"]);
    expect(by["Full name"]!.section).toBe("Personal details");
    expect(by["College"]!.section).toBe("Education");
    expect(snap.buttons.map((b) => `${b.role}:${b.text}`)).toEqual(["next:Next"]);
    await page.context().close();
  });

  it("fills a two-page application, stops for what is yours, and never submits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-agent-"));
    const resume = join(dir, "resume.pdf");
    writeFileSync(resume, "%PDF-1.4 test resume");
    const memory = new Memory(join(dir, "memory.json"));
    const page = await newPage();
    const llm = fakeModel();

    const agent = await FormAgent.start({
      url: `${base}/apply.html`,
      profile,
      uploads: [{ kind: "resume", file: "resume.pdf", path: resume, title: "resume" }],
      memory,
      llm,
      browser: { kind: "page", page },
    });

    // Page 1: everything provable is in; the father's name and the essay are yours.
    let state = agent.state;
    expect(state.status).toBe("needs-you");
    const p1 = state.pages[0]!;
    const st = Object.fromEntries(p1.fields.map((f) => [f.label, f]));
    expect(st["Full name"]).toMatchObject({ status: "filled", value: "Priyam Sharma", via: "rules" });
    expect(st["Email address"]).toMatchObject({ status: "filled", value: "priyam@example.com" });
    expect(st["Mobile number"]).toMatchObject({ status: "filled", value: "9876543210" });
    expect(st["Date of birth"]).toMatchObject({ status: "filled", value: "14/03/2003" });
    expect(st["Gender"]).toMatchObject({ status: "filled", value: "Male", via: "model" });
    expect(st["State of domicile"]).toMatchObject({ status: "filled", value: "Karnataka" });
    expect(st["College"]).toMatchObject({ status: "filled", value: "Testland Institute of Technology, Bengaluru" });
    expect(st["Class 12 percentage"]).toMatchObject({ status: "filled", value: "94.2" });
    expect(st["Father's name"]!.status).toBe("needs-you");
    expect(st["Category"]!.status).toBe("skipped");
    expect(st["Annual family income"]!.status).toBe("skipped");
    expect(st["Why do you deserve this scholarship? (max 100 words)"]).toMatchObject({ status: "needs-you", draft: DRAFT });

    // What the page really holds, read straight from the DOM.
    expect(await page.inputValue("#fullname")).toBe("Priyam Sharma");
    expect(await page.isChecked("#g-m")).toBe(true);
    expect(await page.inputValue("#college")).toBe("Testland Institute of Technology, Bengaluru");
    expect(await page.locator("marks-box").evaluate((el) => (el.shadowRoot!.querySelector("input") as HTMLInputElement).value)).toBe("94.2");
    expect(await page.inputValue("#hp")).toBe("");
    expect(await page.inputValue("#cat")).toBe("");

    // You answer the two questions; the agent carries on to page 2 by itself.
    await agent.answer(st["Father's name"]!.id, "Rajesh Sharma");
    state = await agent.answer(st["Why do you deserve this scholarship? (max 100 words)"]!.id, DRAFT);

    expect(state.pages).toHaveLength(2);
    expect(page.url()).toMatch(/step2\.html$/);
    const p2 = state.pages[1]!;
    const s2 = Object.fromEntries(p2.fields.map((f) => [f.label, f]));
    expect(s2["Upload your resume (PDF)"]).toMatchObject({ status: "filled", value: "resume.pdf" });
    expect(s2["Latest marksheet"]!.status).toBe("skipped");
    expect(s2["I hereby declare that the information given above is true to the best of my knowledge."]!.status).toBe("your-turn");
    expect(p2.blockers[0]!.kind).toBe("captcha");
    expect(p2.submit).toBe("Submit application");
    expect(state.status).toBe("needs-you");
    expect(await page.isChecked("#decl")).toBe(false);

    // You tick the declaration and solve the captcha; the agent hands the Submit back to you.
    await page.check("#decl");
    await page.evaluate(() => document.querySelector(".g-recaptcha")!.remove());
    state = await agent.continue();
    expect(state.status).toBe("ready-to-submit");
    expect(state.message).toContain('press "Submit application" yourself');
    expect(await page.evaluate(() => (window as unknown as { __submitted?: boolean }).__submitted ?? false)).toBe(false);

    // Your answers are remembered for the next form.
    expect(memory.answerFor("Father's name")?.answer).toBe("Rajesh Sharma");
    // And what the model mapped on this site needs no model next time.
    expect(memory.keyFor(new URL(base).host, "Gender")).toBe("person.gender");
    await agent.close();
    await page.context().close();
  }, 60_000);

  it("says what the page complained about when Next does not move on", async () => {
    const page = await newPage();
    const agent = await FormAgent.start({ url: `${base}/refuse.html`, profile, memory: new Memory(), browser: { kind: "page", page } });
    // Nothing was filled, so the agent waits instead of pressing Continue by itself.
    expect(agent.state.status).toBe("needs-you");
    expect(agent.state.message).toContain("Nothing on this page was mine to fill");
    await agent.continue();
    expect(agent.state.status).toBe("needs-you");
    expect(agent.state.message).toContain('I pressed "Continue" but the page did not move on. It says: Nickname is required.');
    expect(agent.state.pages[0]!.errors).toEqual(["Nickname is required."]);
    await page.context().close();
  }, 30_000);

  it("with no model, fills what the rules can and asks for the rest", async () => {
    const page = await newPage();
    const agent = await FormAgent.start({
      url: `${base}/apply.html`,
      profile: profile.slice(0, 4),
      memory: new Memory(),
      browser: { kind: "page", page },
    });
    expect(agent.state.status).toBe("needs-you");
    expect(agent.state.message).toMatch(/needs? an answer from you/);
    expect(agent.state.pages).toHaveLength(1);
    await page.context().close();
  }, 30_000);

  it("starts its own Chrome with a profile folder that keeps sign-ins between runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-chrome-"));
    const first = await openBrowser({ kind: "launch", executablePath: CHROME, userDataDir: dir, headless: true });
    await first.page.goto(`${base}/refuse.html`);
    await first.page.evaluate(() => localStorage.setItem("signed-in", "yes"));
    await first.close();
    const second = await openBrowser({ kind: "launch", executablePath: CHROME, userDataDir: dir, headless: true });
    await second.page.goto(`${base}/refuse.html`);
    expect(await second.page.evaluate(() => localStorage.getItem("signed-in"))).toBe("yes");
    await second.close();
  }, 30_000);
});
