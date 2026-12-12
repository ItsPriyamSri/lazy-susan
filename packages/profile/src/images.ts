import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { Image } from "@lazy-susan/llm";

export const IMAGE_EXTENSIONS: Record<string, Image["mediaType"]> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function isImageFile(path: string): boolean {
  return extname(path).toLowerCase() in IMAGE_EXTENSIONS;
}

/** A photo or a scan, as the model will see it. */
export function readImage(path: string): Image {
  const mediaType = IMAGE_EXTENSIONS[extname(path).toLowerCase()];
  if (!mediaType) throw new Error(`${path} is not an image this app reads`);
  return { mediaType, data: readFileSync(path).toString("base64") };
}

/**
 * Renders the first pages of a scanned PDF to PNG, so a model with vision can
 * read what pdftotext could not. Needs poppler's pdftoppm, which the reader
 * already depends on.
 */
export function renderPdfPages(path: string, maxPages = 3, dpi = 110): Image[] {
  const dir = mkdtempSync(join(tmpdir(), "ls-pages-"));
  try {
    execFileSync("pdftoppm", ["-png", "-r", String(dpi), "-f", "1", "-l", String(maxPages), path, join(dir, "p")], {
      stdio: "ignore",
    });
    return readdirSync(dir)
      .filter((f) => f.endsWith(".png"))
      .sort()
      .map((f) => ({ mediaType: "image/png" as const, data: readFileSync(join(dir, f)).toString("base64") }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
