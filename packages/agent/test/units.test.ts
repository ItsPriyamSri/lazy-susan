import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scriptedLlm } from "@lazy-susan/llm";
import { Memory, backs, classifyButton, fitPhone, formatDate, matchOption, namePart, planPage, ruleFor } from "../src/index.js";
import type { Field, Snapshot } from "../src/index.js";

const field = (over: Partial<Field>): Field => ({ id: "f0", frame: 0, kind: "text", label: "", required: false, value: "", ...over });
const snap = (fields: Field[]): Snapshot => ({ url: "https://x.test/a", title: "t", fields, buttons: [], blockers: [], errors: [] });

describe("rules", () => {
  it("knows plain labels and refuses near-misses", () => {
    expect(ruleFor(field({ label: "Full name" }))?.key).toBe("person.full_name");
    expect(ruleFor(field({ label: "Name of the applicant" }))).toBeNull();
    expect(ruleFor(field({ label: "Father's name" }))).toBeNull();
    expect(ruleFor(field({ label: "College name" }))?.key).toBe("education.institution");
    expect(ruleFor(field({ label: "Mobile Number (10 digits)" }))?.key).toBe("person.phone.mobile");
    expect(ruleFor(field({ label: "First name" }))).toEqual({ key: "person.full_name", part: "first" });
    expect(ruleFor(field({ label: "Referee email", kind: "email" }))).toBeNull();
  });

  it("shapes values for the box", () => {
    expect(namePart("PRIYAM KUMAR SHARMA", "first")).toBe("Priyam");
    expect(namePart("PRIYAM KUMAR SHARMA", "last")).toBe("Sharma");
    expect(namePart("Priyam Sharma")).toBe("Priyam Sharma");
    expect(formatDate("14 MAR 2003", "DD/MM/YYYY")).toBe("14/03/2003");
    expect(formatDate("14 MAR 2003", "YYYY-MM-DD")).toBe("2003-03-14");
    expect(formatDate("14 MAR 2003", "DD-MMM-YYYY")).toBe("14-MAR-2003");
    expect(fitPhone("+91 98765 43210", field({ kind: "tel", maxLength: 10 }))).toBe("9876543210");
  });

  it("tells Next from Submit, and treats anything final as Submit", () => {
    expect(classifyButton("Next")).toBe("next");
    expect(classifyButton("Save & Continue")).toBe("next");
    expect(classifyButton("Continue to payment")).toBe("submit");
    expect(classifyButton("Submit application")).toBe("submit");
    expect(classifyButton("Final Submit")).toBe("submit");
    expect(classifyButton("Pay ₹500")).toBe("submit");
    expect(classifyButton("Previous")).toBe("back");
  });

  it("matches values to choices like a person would", () => {
    expect(matchOption("male", ["Male", "Female"])).toBe("Male");
    expect(matchOption("Karnataka", ["Kerala", "Karnataka"])).toBe("Karnataka");
    expect(matchOption("B.Tech", ["Arts", "Science"])).toBeUndefined();
  });

  it("accepts a re-spelling of a fact and nothing else", () => {
    expect(backs("9876543210", "+91 98765 43210")).toBe(true);
    expect(backs("14/03/2003", "14 MAR 2003")).toBe(true);
    expect(backs("Priyam", "PRIYAM SHARMA")).toBe(true);
    expect(backs("9876500000", "+91 98765 43210")).toBe(false);
    expect(backs("9.1", "8.6")).toBe(false);
  });
});

describe("memory", () => {
  it("keeps answers and site mappings in a private file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ls-mem-")), "memory.json");
    const m = new Memory(path);
    m.saveAnswer("Notice period (in days)", "30", "jobs.test");
    m.remember("jobs.test", "Current CTC", "employment.income_annual");
    const again = new Memory(path);
    expect(again.answerFor("notice period")?.answer).toBe("30");
    expect(again.keyFor("jobs.test", "Current CTC:")).toBe("employment.income_annual");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8")).answers).toHaveLength(1);
  });
});

describe("planPage", () => {
  const profile = [
    { key: "person.full_name", value: "PRIYAM SHARMA", from: "passport.pdf" },
    { key: "person.gender", value: "Male", from: "you" },
    { key: "identity.id_number", value: "Z1234567", from: "passport.pdf" },
    { key: "education.programme", value: "B.Tech Computer Engineering", from: "marksheet.pdf" },
  ];

  it("never touches declarations, passwords, codes or what you already typed", async () => {
    const plan = await planPage({
      snap: snap([
        field({ id: "a", kind: "checkbox", label: "I hereby declare the above is true", danger: "declaration" }),
        field({ id: "b", kind: "password", label: "Password", danger: "password" }),
        field({ id: "c", kind: "otp", label: "Enter OTP", danger: "otp" }),
        field({ id: "d", label: "Full name", value: "Priyam S" }),
      ]),
      host: "x.test",
      profile,
      memory: new Memory(),
    });
    expect(plan.decisions.map((d) => d.action)).toEqual(["stop", "stop", "stop", "skip"]);
  });

  it("checks every model answer against the profile", async () => {
    const llm = scriptedLlm(() => ({
      answers: [
        { field: "g", use: "option", keys: ["person.gender"], value: "Male", note: "from your profile" },
        { field: "s", use: "option", keys: ["education.programme"], value: "Engineering & Technology", note: "B.Tech is engineering" },
        { field: "cat", use: "fact", keys: ["person.category"], value: "General", note: "" },
        { field: "dad", use: "fact", keys: ["person.full_name"], value: "RAJESH SHARMA", note: "" },
        { field: "id", use: "fact", keys: ["identity.id_number"], value: "Z1234567", note: "" },
        { field: "why", use: "draft", keys: ["education.programme"], value: "I study B.Tech Computer Engineering.", note: "" },
      ],
    }));
    const plan = await planPage({
      snap: snap([
        field({ id: "g", kind: "radio", label: "Gender", options: ["Male", "Female"], required: true }),
        field({ id: "s", kind: "select", label: "Stream", options: ["Arts", "Engineering & Technology"], required: true }),
        field({ id: "cat", kind: "select", label: "Category", options: ["General", "OBC"] }),
        field({ id: "dad", label: "Father's name", required: true }),
        field({ id: "id", label: "Passport no.", required: true }),
        field({ id: "why", kind: "textarea", label: "Why you?", required: true }),
      ]),
      host: "x.test",
      profile,
      memory: new Memory(),
      llm,
    });
    const by = Object.fromEntries(plan.decisions.map((d) => [d.fieldId, d]));
    expect(by.g).toMatchObject({ action: "fill", value: "Male", via: "model" });
    expect(by.s).toMatchObject({ action: "fill", value: "Engineering & Technology" });
    expect(by.s!.check).toMatch(/B\.Tech Computer Engineering/);
    expect(by.cat!.action).toBe("skip"); // cites a fact that does not exist
    expect(by.dad).toMatchObject({ action: "ask", suggestion: "RAJESH SHARMA" }); // not in the profile
    expect(by.id).toMatchObject({ action: "ask", suggestion: "Z1234567" }); // sensitive: asks first
    expect(by.why).toMatchObject({ action: "ask", draft: "I study B.Tech Computer Engineering." });
  });

  it("works with no model at all, and asks for what the rules cannot place", async () => {
    const plan = await planPage({
      snap: snap([field({ id: "n", label: "Full name" }), field({ id: "q", label: "Hobbies", required: true })]),
      host: "x.test",
      profile,
      memory: new Memory(),
    });
    expect(plan.decisions[0]).toMatchObject({ action: "fill", value: "Priyam Sharma", via: "rules" });
    expect(plan.decisions[1]!.action).toBe("ask");
  });

  it("falls back to the rules when the model fails", async () => {
    const llm = scriptedLlm(() => {
      throw new Error("rate limited");
    });
    const plan = await planPage({
      snap: snap([field({ id: "q", label: "Hobbies", required: true })]),
      host: "x.test",
      profile,
      memory: new Memory(),
      llm,
    });
    expect(plan.modelError).toMatch(/rate limited/);
    expect(plan.decisions[0]!.action).toBe("ask");
  });

  it("attaches the file that fits the box, and leaves ID documents to you", async () => {
    const uploads = [
      { kind: "education", file: "enrolment-letter.pdf", path: "/d/enrolment-letter.pdf", title: "Confirmation of Enrolment" },
      { kind: "education", file: "marksheet-2026.pdf", path: "/d/marksheet-2026.pdf", title: "Statement of Marks" },
      { kind: "identity", file: "passport.pdf", path: "/d/passport.pdf" },
    ];
    const plan = await planPage({
      snap: snap([
        field({ id: "m", kind: "file", label: "Attach your marksheet" }),
        field({ id: "p", kind: "file", label: "Upload passport" }),
      ]),
      host: "x.test",
      profile,
      uploads,
      memory: new Memory(),
    });
    const [m, p] = plan.decisions;
    expect(m!.action).toBe("fill");
    expect(JSON.stringify(m)).toContain("marksheet-2026.pdf");
    expect(p!.action).toBe("stop");
  });
});
