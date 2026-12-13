import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORPUS, pathsFor, seedDemo } from "../src/paths.js";
import { essayFor, loadState } from "../src/state.js";

describe("the long answer", () => {
  const paths = pathsFor(mkdtempSync(join(tmpdir(), "ls-essay-")), CORPUS);
  seedDemo(paths);
  const state = loadState(paths);
  const question = "Why do you want this scholarship?";

  it("writes from templates when there is no key", async () => {
    const view = await essayFor(state, "scholarship", question);
    expect(view.source).toBe("templates");
    expect(view.draft.text.length).toBeGreaterThan(0);
  });

  it("uses your own model when one is given, and gives it only the facts", async () => {
    let seen: { facts: { key: string }[]; maxWords: number } | undefined;
    const view = await essayFor(state, "scholarship", question, async (ask) => {
      seen = ask;
      return "I am studying computer science and want to keep going.";
    });
    expect(view.source).toBe("model");
    expect(seen?.maxWords).toBeGreaterThan(0);
    expect(seen?.facts.length).toBeGreaterThan(0);
  });

  it("falls back to templates when the model fails", async () => {
    const view = await essayFor(state, "scholarship", question, async () => {
      throw new Error("401 bad key");
    });
    expect(view.source).toBe("templates");
    expect(view.draft.text.length).toBeGreaterThan(0);
  });
});
