import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Fact } from "@lazy-susan/core";
import type { Image, Llm } from "@lazy-susan/llm";
import { extractDocument, readDocument, readPdf } from "@lazy-susan/reader";
import type { Extraction, RawDoc } from "@lazy-susan/reader";
import { isImageFile, readImage, renderPdfPages } from "./images.js";
import { MODEL_CONFIDENCE, readScanWithModel, readWithModel } from "./extract.js";
import type { ModelRead, Unconfirmed } from "./extract.js";
import { normalise, quoteSupports } from "./verify.js";

export interface SmartRead {
  extraction: Extraction;
  /** Values the model proposed that the program could not confirm. */
  unconfirmed: Unconfirmed[];
  /** Whether a model took part in this read. */
  usedModel: boolean;
  /** Set when a model was configured but the call failed; the rules' read still stands. */
  modelError?: string;
}

export interface ReadOptions {
  /** The person's model. Without one, the rules read the document alone, as before. */
  llm?: Llm;
  /** Whether that model can look at pictures. */
  vision?: boolean;
  /** For tests: how a scanned PDF is turned into pictures. */
  render?: (path: string) => Image[];
}

function digestOf(path: string): string {
  return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

function emptyExtraction(file: string, digest: string): Extraction {
  return {
    file,
    title: file.replace(/\.[^.]+$/, ""),
    kind: "other",
    pages: 1,
    confidence: 0.05,
    digest,
    readable: false,
    facts: [],
    stats: { lines: 0, labelled: 0, unplaced: [] },
  };
}

/**
 * Reads one file the best way available.
 *
 * The rules go first because they are free, instant and never wrong about where
 * a value is. The model then adds what the rules have no pattern for, under the
 * same condition: a fact enters only if its quote is found in the file.
 */
export async function readSmart(path: string, opts: ReadOptions = {}): Promise<SmartRead> {
  const file = basename(path);
  const digest = digestOf(path);

  if (isImageFile(path)) {
    const base = emptyExtraction(file, digest);
    if (!opts.llm || !opts.vision) return { extraction: base, unconfirmed: [], usedModel: false };
    return scan(base, opts.llm, [readImage(path)]);
  }

  const raw = readDocument(path, readPdf);
  const rules = extractDocument(file, raw, digest);

  if (!opts.llm) return { extraction: rules, unconfirmed: [], usedModel: false };

  if (raw.imageOnly) {
    if (!opts.vision) return { extraction: rules, unconfirmed: [], usedModel: false };
    const images = (opts.render ?? ((p: string) => renderPdfPages(p)))(path);
    return scan(rules, opts.llm, images);
  }

  try {
    const model = await readWithModel(opts.llm, file, raw);
    return merge(rules, model, raw);
  } catch (err) {
    return { extraction: rules, unconfirmed: [], usedModel: false, modelError: (err as Error).message };
  }
}

async function scan(base: Extraction, llm: Llm, images: Image[]): Promise<SmartRead> {
  try {
    const model = await readScanWithModel(llm, base.file, images);
    return {
      extraction: { ...base, kind: base.kind === "other" ? model.kind : base.kind, title: model.title || base.title },
      unconfirmed: model.unconfirmed,
      usedModel: true,
    };
  } catch (err) {
    return { extraction: base, unconfirmed: [], usedModel: false, modelError: (err as Error).message };
  }
}

function same(a: string, b: string): boolean {
  return normalise(a) === normalise(b) || quoteSupports(a, b) || quoteSupports(b, a);
}

/**
 * Rules and model, one document.
 *
 * Where both read the same key, the rules' value stands, because a label match
 * is a stronger claim than a model's. If the model read something different
 * for that key, the person is told, not the form.
 */
export function merge(rules: Extraction, model: ModelRead, raw: RawDoc): SmartRead {
  const facts: Fact[] = [...rules.facts];
  const unconfirmed: Unconfirmed[] = [...model.unconfirmed];
  let added = 0;

  for (const fact of model.facts) {
    const mine = rules.facts.filter((f) => f.key === fact.key);
    if (mine.length === 0) {
      facts.push(fact);
      added++;
      continue;
    }
    if (mine.some((f) => same(f.value, fact.value))) continue;
    unconfirmed.push({
      key: fact.key,
      label: fact.key,
      value: fact.value,
      file: rules.file,
      why: "disagrees",
      reason: `${rules.file} has "${mine[0]!.value}" by its label, and the model also read "${fact.value}" for the same thing.`,
    });
  }

  const titleIsName = rules.title === rules.file.replace(/\.(pdf|docx|txt|md)$/i, "");
  return {
    extraction: {
      ...rules,
      kind: rules.kind === "other" ? model.kind : rules.kind,
      title: titleIsName && raw.format === "pdf" ? model.title : rules.title,
      confidence: facts.length ? Math.max(rules.confidence, MODEL_CONFIDENCE) : rules.confidence,
      facts,
      stats: { ...rules.stats, labelled: rules.stats.labelled + added },
    },
    unconfirmed,
    usedModel: true,
  };
}
