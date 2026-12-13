import { existsSync, readFileSync, statSync } from "node:fs";
import { writePrivate } from "./paths.js";

/**
 * The paragraph a person writes about themselves.
 *
 * It is not a document and it is not a fact table: it is their own words, kept
 * in one file, read at startup as an attested fact. It is what turns "why
 * should we hire you" from a question the app refuses into one it can draft,
 * and it is why the answer still reads like the person rather than a resume.
 */

export interface ContextRead {
  text: string;
  savedAt?: string;
  found: boolean;
}

export function readContext(path: string): ContextRead {
  if (!existsSync(path)) return { text: "", found: false };
  const text = readFileSync(path, "utf8");
  return { text, savedAt: statSync(path).mtime.toISOString(), found: true };
}

export function writeContext(text: string, path: string): ContextRead {
  const trimmed = text.trim();
  writePrivate(path, trimmed ? `${trimmed}\n` : "");
  return readContext(path);
}
