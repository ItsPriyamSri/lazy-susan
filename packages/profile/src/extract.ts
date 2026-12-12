import { z } from "zod";
import { isValidKey } from "@lazy-susan/core";
import type { DocumentKind, Fact } from "@lazy-susan/core";
import type { Image, Llm } from "@lazy-susan/llm";
import { locate } from "@lazy-susan/reader";
import type { RawDoc } from "@lazy-susan/reader";
import { EXTRACT_SYSTEM, vocabularyText } from "./vocabulary.js";
import { quoteSupports } from "./verify.js";

const KINDS = ["identity", "address_proof", "income_proof", "education", "reference", "resume", "other"] as const;

export const ExtractSchema = z.object({
  kind: z.enum(KINDS),
  title: z.string(),
  facts: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      value: z.string(),
      quote: z.string(),
    }),
  ),
});
export type ExtractAnswer = z.infer<typeof ExtractSchema>;

/** A value the model read but the program could not confirm. Shown to the person, never filled. */
export interface Unconfirmed {
  key: string;
  label: string;
  value: string;
  file: string;
  quote?: string;
  /** One plain sentence for the dashboard. */
  reason: string;
  /** "scan" means the model read a picture: plausible, but only the person can confirm it. */
  why: "quote-missing" | "value-not-in-quote" | "bad-key" | "scan" | "disagrees";
}

export interface ModelRead {
  file: string;
  kind: DocumentKind;
  title: string;
  facts: Fact[];
  unconfirmed: Unconfirmed[];
}

/** Cap on text sent per document. A 15-page CV fits; a 300-page prospectus does not belong here. */
const MAX_CHARS = 60_000;

/** Confidence for a value the model proposed and the program found on the page. */
export const MODEL_CONFIDENCE = 0.9;

/**
 * Reads a document with the person's model and keeps only what can be pointed at.
 *
 * The model proposes; `locate` decides. Every fact that survives has a page and
 * a rectangle (or a line) where its quote sits, exactly like a fact the rules
 * found. Everything else goes to the "check this" list with the reason.
 */
export async function readWithModel(llm: Llm, file: string, raw: RawDoc): Promise<ModelRead> {
  const text = raw.pages.map((p) => p.text).join("\n\n").slice(0, MAX_CHARS);
  const answer = await llm.json({
    system: EXTRACT_SYSTEM,
    name: "document_facts",
    schema: ExtractSchema,
    prompt: `${vocabularyText()}

Document file name: ${file}

<document>
${text}
</document>

List the facts. Remember: every quote must be copied exactly from the document above.`,
  });

  const facts: Fact[] = [];
  const unconfirmed: Unconfirmed[] = [];
  const seen = new Set<string>();

  for (const f of answer.facts) {
    const key = f.key.trim().toLowerCase();
    const value = f.value.trim();
    const quote = f.quote.trim();
    if (!value) continue;

    if (!isValidKey(key)) {
      unconfirmed.push({ key, label: f.label, value, file, quote, why: "bad-key", reason: `The model used a name the app does not accept (${f.key}).` });
      continue;
    }

    const hit = quote ? locate(raw.pages, quote) : null;
    if (!hit) {
      unconfirmed.push({ key, label: f.label, value, file, quote, why: "quote-missing", reason: `The model read "${value}" but the passage it quoted is not in ${file}.` });
      continue;
    }
    if (!quoteSupports(value, quote)) {
      unconfirmed.push({ key, label: f.label, value, file, quote, why: "value-not-in-quote", reason: `The passage in ${file} does not say "${value}".` });
      continue;
    }

    const dedupe = `${key}\u0001${value.toLowerCase()}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    facts.push({
      key,
      value,
      source: {
        kind: "document",
        file,
        page: hit.page,
        bbox: hit.bbox,
        confidence: MODEL_CONFIDENCE,
        ...(raw.format === "text" ? { line: hit.line + 1, excerpt: hit.excerpt } : {}),
      },
    });
  }

  return { file, kind: answer.kind, title: answer.title.trim() || file, facts, unconfirmed };
}

/**
 * Reads a picture of a document: a phone photo or a scanned PDF with no text.
 *
 * Nothing here can be checked against the file, so nothing here is a fact. The
 * values go to the person as "is this right?", and become theirs only when they
 * say yes.
 */
export async function readScanWithModel(llm: Llm, file: string, images: Image[]): Promise<ModelRead> {
  if (images.length === 0) return { file, kind: "other", title: file, facts: [], unconfirmed: [] };
  const answer = await llm.json({
    system: EXTRACT_SYSTEM,
    name: "document_facts",
    schema: ExtractSchema,
    images,
    prompt: `${vocabularyText()}

The document is the attached image${images.length > 1 ? "s" : ""} (file name: ${file}). For "quote", copy the printed text around the value as you see it.`,
  });

  const unconfirmed: Unconfirmed[] = [];
  for (const f of answer.facts) {
    const key = f.key.trim().toLowerCase();
    const value = f.value.trim();
    if (!value) continue;
    if (!isValidKey(key)) continue;
    unconfirmed.push({
      key,
      label: f.label,
      value,
      file,
      quote: f.quote.trim() || undefined,
      why: "scan",
      reason: `Read from a picture of ${file}. Check it before it goes on a form.`,
    });
  }
  return { file, kind: answer.kind, title: answer.title.trim() || file, facts: [], unconfirmed };
}
