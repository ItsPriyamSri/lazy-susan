import { describe, expect, it } from "vitest";
import { isValidKey } from "../src/index.js";

describe("isValidKey", () => {
  it("accepts dotted lowercase keys beyond the fixed vocabulary", () => {
    expect(isValidKey("person.full_name")).toBe(true);
    expect(isValidKey("education.class12.percentage")).toBe(true);
    expect(isValidKey("employment.1.employer")).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isValidKey("name")).toBe(false);
    expect(isValidKey("Person.Name")).toBe(false);
    expect(isValidKey("person..name")).toBe(false);
    expect(isValidKey("person.name; drop")).toBe(false);
    expect(isValidKey("a.b.c.d.e.f.g.h")).toBe(false);
  });
});
