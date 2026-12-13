import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { isLoopback } from "../src/guard.js";
import { CORPUS, pathsFor, seedDemo, type Paths } from "../src/paths.js";

const HOST = { host: "localhost:4757" };
const opened: { close(): Promise<void> | void }[] = [];

function home(demo = false): Paths {
  const paths = pathsFor(mkdtempSync(join(tmpdir(), "ls-app-")), CORPUS);
  if (demo) seedDemo(paths);
  return paths;
}

function start(paths: Paths) {
  const made = createApp({ paths, access: { host: "127.0.0.1" } });
  opened.push(made);
  const call = (method: string, path: string, body?: unknown) =>
    made.app.request(path, {
      method,
      headers: { ...HOST, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { ...made, call };
}

afterEach(async () => {
  for (const a of opened.splice(0)) await a.close();
});

describe("the server keeps what you tell it", () => {
  it("remembers an answer after a restart, and undo takes it back for good", async () => {
    const paths = home();
    const first = start(paths);
    expect((await first.call("POST", "/api/answer", { key: "person.full_name", value: "Priyam Sharma" })).status).toBe(200);
    expect(statSync(paths.journal).mode & 0o777).toBe(0o600);

    const second = start(paths);
    expect((await (await second.call("GET", "/api/state")).json()).answers).toBe(1);
    // The same answer again is already known, so the restart really did read it.
    expect((await (await second.call("POST", "/api/answer", { key: "person.full_name", value: "Priyam Sharma" })).json()).already).toBe(true);

    expect((await (await second.call("POST", "/api/undo")).json()).ok).toBe(true);
    const third = start(paths);
    expect((await (await third.call("GET", "/api/state")).json()).answers).toBe(0);
  });

  it("refuses details it does not know and bad bodies", async () => {
    const { call } = start(home());
    expect((await call("POST", "/api/answer", { key: "not.a.key", value: "x" })).status).toBe(400);
    expect((await call("POST", "/api/answer", { key: "person.full_name", value: 42 })).status).toBe(400);
    expect((await call("POST", "/api/answer", "not json")).status).toBe(400);
  });

  it("keeps the newest notes after a restart", async () => {
    const paths = home();
    const first = start(paths);
    await first.call("POST", "/api/context", { text: "I am in my final year." });
    await first.call("POST", "/api/context", { text: "Graduated in 2026." });
    const second = start(paths);
    expect((await (await second.call("GET", "/api/context")).json()).text.trim()).toBe("Graduated in 2026.");
  });
});

describe("documents", () => {
  it("saves an upload under its full name and forgets it on delete", async () => {
    const paths = home();
    const { app, call } = start(paths);
    const form = new FormData();
    form.set("file", new File(["Name: Priyam Sharma\nPhone: +91 98765 43210\n"], "notes.md"));
    const up = await app.request("/api/documents", { method: "POST", headers: HOST, body: form });
    expect(up.status).toBe(200);
    expect(existsSync(join(paths.extractions, "notes.md.json"))).toBe(true);
    expect(statSync(join(paths.docs, "notes.md")).mode & 0o777).toBe(0o600);

    expect((await call("DELETE", "/api/documents/notes.md")).status).toBe(200);
    expect(existsSync(join(paths.docs, "notes.md"))).toBe(false);
    expect(existsSync(join(paths.extractions, "notes.md.json"))).toBe(false);
    expect((await call("DELETE", "/api/documents/notes.md")).status).toBe(404);
  });

  it("refuses file types it cannot read", async () => {
    const { app } = start(home());
    const form = new FormData();
    form.set("file", new File(["#!/bin/sh"], "run.sh"));
    expect((await app.request("/api/documents", { method: "POST", headers: HOST, body: form })).status).toBe(400);
  });

  it("starts empty, and seeds the samples only when asked", async () => {
    const empty = start(home());
    expect((await (await empty.call("GET", "/api/state")).json()).documents).toHaveLength(0);
    const demo = start(home(true));
    expect((await (await demo.call("GET", "/api/state")).json()).documents.length).toBeGreaterThan(5);
  });
});

describe("paths stay inside your folder", () => {
  it("does not read outside the documents folder", async () => {
    const paths = home(true);
    const { call } = start(paths);
    for (const p of ["..%2F..%2Fetc%2Fpasswd", "..%2Fjournal.json", "%2Fetc%2Fpasswd"]) {
      const res = await call("GET", `/api/documents/${p}/text`);
      expect(res.status).toBe(404);
    }
  });

  it("serves only filled forms under /files", async () => {
    const paths = home(true);
    const { call } = start(paths);
    await call("POST", "/api/answer", { key: "person.full_name", value: "Priyam Sharma" });
    expect((await call("GET", "/files/journal.json")).status).toBe(404);
    expect((await call("GET", "/files/../journal.json")).status).toBe(404);
    expect(readFileSync(paths.journal, "utf8")).toContain("Priyam");
  });

  it("treats only real loopback names as loopback", () => {
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("127.1.2.3")).toBe(true);
    expect(isLoopback("localhost")).toBe(true);
    expect(isLoopback("127.evil.com")).toBe(false);
    expect(isLoopback("localhost.evil.com")).toBe(false);
  });
});
