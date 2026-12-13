import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "./paths.js";

/**
 * Renders a page to a PNG so the interface can draw a box on it.
 *
 * The box is the whole argument of the project: here is the rectangle the value
 * came from. A picture of the page makes that checkable by eye.
 */
export function pagePng(paths: Paths, file: string, page: number): string {
  mkdirSync(paths.pages, { recursive: true, mode: 0o700 });
  const safe = file.replace(/[^\w.-]/g, "_");
  const prefix = join(paths.pages, `${safe.replace(/\.pdf$/i, "")}-p${page}`);
  const out = `${prefix}.png`;

  if (!existsSync(out)) {
    execFileSync(
      "pdftoppm",
      ["-png", "-r", "120", "-f", String(page), "-l", String(page), "-singlefile", join(paths.docs, file), prefix],
      { timeout: 30_000 },
    );
  }
  return out;
}
