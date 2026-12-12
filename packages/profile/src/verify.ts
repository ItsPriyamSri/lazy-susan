import { parseDate, toISO } from "@lazy-susan/core";
import { tokenise } from "@lazy-susan/reader";

/** Lowercase, single spaces, common quote and dash variants folded. */
export function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

const DATE_IN_TEXT =
  /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[\s\-.]+[A-Za-z]{3,9}[\s\-.,]+\d{4}\b|\b[A-Za-z]{3,9}[\s\-.]+\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/g;

/**
 * True when the quote really carries the value.
 *
 * The model is asked to copy values as printed, so the usual case is a plain
 * substring. The two exceptions are honest re-spellings: words in another
 * order or with different punctuation, and a date written another way.
 */
export function quoteSupports(value: string, quote: string): boolean {
  const v = normalise(value);
  const q = normalise(quote);
  if (!v) return false;
  if (q.includes(v)) return true;

  const vt = tokenise(value);
  const qt = new Set(tokenise(quote));
  if (vt.length > 0 && vt.every((t) => qt.has(t))) return true;

  // "8.6" inside "8.6/10": the token keeps the slash, the substring check above
  // already covers it; this branch is for dates.
  const asDate = parseDate(value);
  if (asDate) {
    const iso = toISO(asDate);
    for (const m of quote.match(DATE_IN_TEXT) ?? []) {
      const d = parseDate(m.replace(/,/g, " "));
      if (d && toISO(d) === iso) return true;
    }
  }
  return false;
}
