import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readContext, writeContext } from "../src/context.js";

const scratch = (): string => join(mkdtempSync(join(tmpdir(), "ls-context-")), "context.md");

describe("the paragraph about you", () => {
  it("says it found nothing before anything is written", () => {
    expect(readContext(scratch())).toEqual({ text: "", found: false });
  });

  it("saves exactly what was typed, then reads it back", () => {
    const path = scratch();
    const text = "I like tests more than demos.\nI would rather ship something honest.";
    const written = writeContext(`  ${text}  `, path);

    expect(written.found).toBe(true);
    expect(written.text).toBe(`${text}\n`);
    expect(readContext(path).text).toBe(`${text}\n`);
    expect(written.savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("an empty save is an empty file, not a stale paragraph", () => {
    const path = scratch();
    writeContext("something", path);
    writeContext("   ", path);
    expect(readContext(path).text).toBe("");
  });
});
