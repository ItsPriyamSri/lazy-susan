import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scriptedLlm } from "@lazy-susan/llm";
import { quoteSupports, readSmart } from "../src/index.js";

const DOCS = resolve(__dirname, "../../corpus/docs");

describe("quoteSupports", () => {
  it("accepts the value as printed, in another order, or as another spelling of the same date", () => {
    expect(quoteSupports("8.6", "Cumulative grade point average:8.6")).toBe(true);
    expect(quoteSupports("Sharma Priyam", "Student name: PRIYAM SHARMA")).toBe(true);
    expect(quoteSupports("2026-06-30", "Date of issue: 30 JUN 2026")).toBe(true);
  });

  it("rejects a value the passage does not carry", () => {
    expect(quoteSupports("9.1", "Cumulative grade point average:8.6")).toBe(false);
    expect(quoteSupports("2026-07-30", "Date of issue: 30 JUN 2026")).toBe(false);
  });
});

describe("readSmart", () => {
  it("without a model, reads exactly as the rules always did", async () => {
    const read = await readSmart(join(DOCS, "marksheet-2026.pdf"));
    expect(read.usedModel).toBe(false);
    expect(read.extraction.facts.find((f) => f.key === "education.gpa")?.value).toBe("8.6");
  });

  it("adds what the rules have no pattern for, with a pointer, and drops what it cannot point at", async () => {
    const llm = scriptedLlm(() => ({
      kind: "education",
      title: "Statement of Grades",
      facts: [
        { key: "education.semester", label: "Semester", value: "VI", quote: "Semester: VI" },
        { key: "education.credits", label: "Credits earned", value: "132", quote: "Credits earned: 132" },
        // Invented: the passage is not in the file.
        { key: "education.rank", label: "Class rank", value: "3", quote: "Class rank: 3 of 120" },
        // The passage is real but says something else.
        { key: "education.result", label: "Result", value: "DISTINCTION", quote: "Result: PASS" },
        // Same key the rules read, same value: no duplicate.
        { key: "education.gpa", label: "CGPA", value: "8.6", quote: "Cumulative grade point average:8.6" },
        // A name the app will not accept.
        { key: "Education GPA!!", label: "x", value: "8.6", quote: "8.6" },
      ],
    }));

    const read = await readSmart(join(DOCS, "marksheet-2026.pdf"), { llm });
    const keys = read.extraction.facts.map((f) => f.key);

    expect(read.usedModel).toBe(true);
    expect(keys).toContain("education.semester");
    expect(keys).toContain("education.credits");
    expect(keys).not.toContain("education.rank");
    expect(keys).not.toContain("education.result");
    expect(keys.filter((k) => k === "education.gpa")).toHaveLength(1);

    const credits = read.extraction.facts.find((f) => f.key === "education.credits")!;
    expect(credits.source.kind).toBe("document");
    if (credits.source.kind === "document") {
      expect(credits.source.file).toBe("marksheet-2026.pdf");
      expect(credits.source.bbox.w).toBeGreaterThan(0);
    }

    const why = Object.fromEntries(read.unconfirmed.map((u) => [u.key, u.why]));
    expect(why["education.rank"]).toBe("quote-missing");
    expect(why["education.result"]).toBe("value-not-in-quote");
    expect(why["education gpa!!"]).toBe("bad-key");

    // The model saw the document text, not the file path or anything else.
    expect(llm.calls[0]!.prompt).toContain("PRIYAM SHARMA");
  });

  it("keeps the rules' value when the model reads the same thing differently, and says so", async () => {
    const llm = scriptedLlm(() => ({
      kind: "education",
      title: "Statement of Grades",
      facts: [{ key: "education.gpa", label: "CGPA", value: "132", quote: "Credits earned: 132" }],
    }));
    const read = await readSmart(join(DOCS, "marksheet-2026.pdf"), { llm });
    expect(read.extraction.facts.filter((f) => f.key === "education.gpa").map((f) => f.value)).toEqual(["8.6"]);
    expect(read.unconfirmed[0]?.why).toBe("disagrees");
  });

  it("gives a text file a line pointer, like the rules do", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-prof-"));
    const path = join(dir, "about-me.txt");
    writeFileSync(path, "I scored 94.2% in Class 12 (CBSE, 2022).\nMy GitHub is github.com/priyam-test\n");
    const llm = scriptedLlm(() => ({
      kind: "other",
      title: "About me",
      facts: [
        { key: "education.class12.percentage", label: "Class 12 percentage", value: "94.2%", quote: "I scored 94.2% in Class 12" },
        { key: "education.class12.board", label: "Board", value: "CBSE", quote: "Class 12 (CBSE, 2022)" },
        { key: "links.github", label: "GitHub", value: "github.com/priyam-test", quote: "My GitHub is github.com/priyam-test" },
      ],
    }));
    const read = await readSmart(path, { llm });
    const board = read.extraction.facts.find((f) => f.key === "education.class12.board")!;
    expect(board.source.kind === "document" && board.source.line).toBe(1);
    expect(read.extraction.facts.find((f) => f.key === "links.github")?.value).toBe("github.com/priyam-test");
    expect(read.unconfirmed).toEqual([]);
  });

  it("keeps the rules' read when the model call fails", async () => {
    const llm = scriptedLlm(() => {
      throw new Error("Your API key was rejected");
    });
    const read = await readSmart(join(DOCS, "marksheet-2026.pdf"), { llm });
    expect(read.usedModel).toBe(false);
    expect(read.modelError).toMatch(/rejected/);
    expect(read.extraction.facts.length).toBeGreaterThan(0);
  });

  it("reads a scan with vision, but only as values for the person to check", async () => {
    const llm = scriptedLlm((ask) => {
      expect(ask.images?.length).toBe(1);
      return {
        kind: "reference",
        title: "Letter of reference",
        facts: [{ key: "referee.1.name", label: "Referee", value: "Dr A. Menon", quote: "Dr A. Menon" }],
      };
    });
    const read = await readSmart(join(DOCS, "reference-letter-scan.pdf"), {
      llm,
      vision: true,
      render: () => [{ mediaType: "image/png", data: "iVBORw0KGgo=" }],
    });
    expect(read.extraction.facts).toEqual([]);
    expect(read.extraction.readable).toBe(false);
    expect(read.extraction.kind).toBe("reference");
    expect(read.unconfirmed).toMatchObject([{ key: "referee.1.name", value: "Dr A. Menon", why: "scan" }]);
  });

  it("renders a real scanned PDF to pictures with poppler", async () => {
    const { renderPdfPages } = await import("../src/images.js");
    const pages = renderPdfPages(join(DOCS, "reference-letter-scan.pdf"), 1, 40);
    expect(pages).toHaveLength(1);
    expect(Buffer.from(pages[0]!.data, "base64").subarray(1, 4).toString()).toBe("PNG");
  });
});
