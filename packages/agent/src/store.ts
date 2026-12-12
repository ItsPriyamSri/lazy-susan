import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normaliseLabel } from "./rules.js";

/**
 * Two small memories, kept as JSON files next to the rest of your data.
 *
 * The answer bank is what you typed once and should never type again ("Why do
 * you want this scholarship?", "Notice period"). Site memory is which of your
 * facts a site's boxes took last time, so the second visit needs no model.
 * Both are yours: plain files you can read, edit or delete.
 */

export interface Answer {
  question: string;
  answer: string;
  /** The site it was first given on, for your reference; answers apply everywhere. */
  host?: string;
  savedAt: string;
}

export interface SiteMapping {
  host: string;
  label: string;
  key: string;
  savedAt: string;
}

interface FileShape {
  answers: Answer[];
  sites: SiteMapping[];
}

function load(path: string): FileShape {
  if (!existsSync(path)) return { answers: [], sites: [] };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<FileShape>;
    return { answers: raw.answers ?? [], sites: raw.sites ?? [] };
  } catch {
    // A file someone broke by hand should not stop the agent; it starts clean
    // and the broken file is kept beside it.
    renameSync(path, `${path}.broken-${Date.now()}`);
    return { answers: [], sites: [] };
  }
}

export class Memory {
  private data: FileShape;

  constructor(private readonly path?: string) {
    this.data = path ? load(path) : { answers: [], sites: [] };
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  answers(): Answer[] {
    return [...this.data.answers];
  }

  answerFor(question: string): Answer | undefined {
    const q = normaliseLabel(question);
    if (!q) return undefined;
    return this.data.answers.find((a) => normaliseLabel(a.question) === q);
  }

  saveAnswer(question: string, answer: string, host?: string): Answer {
    const q = normaliseLabel(question);
    this.data.answers = this.data.answers.filter((a) => normaliseLabel(a.question) !== q);
    const entry: Answer = { question: question.trim(), answer, host, savedAt: new Date().toISOString() };
    this.data.answers.push(entry);
    this.save();
    return entry;
  }

  deleteAnswer(question: string): boolean {
    const q = normaliseLabel(question);
    const before = this.data.answers.length;
    this.data.answers = this.data.answers.filter((a) => normaliseLabel(a.question) !== q);
    if (this.data.answers.length !== before) this.save();
    return this.data.answers.length !== before;
  }

  keyFor(host: string, label: string): string | undefined {
    const l = normaliseLabel(label);
    return this.data.sites.find((s) => s.host === host && normaliseLabel(s.label) === l)?.key;
  }

  remember(host: string, label: string, key: string): void {
    const l = normaliseLabel(label);
    if (!l) return;
    const existing = this.data.sites.find((s) => s.host === host && normaliseLabel(s.label) === l);
    if (existing?.key === key) return;
    this.data.sites = this.data.sites.filter((s) => !(s.host === host && normaliseLabel(s.label) === l));
    this.data.sites.push({ host, label: label.trim(), key, savedAt: new Date().toISOString() });
    this.save();
  }

  sites(): SiteMapping[] {
    return [...this.data.sites];
  }
}
