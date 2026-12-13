import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where everything lives.
 *
 * Your documents, what was read from them, your answers, your key and the
 * agent's browser profile all sit under one folder outside the source tree,
 * `~/.lazy-susan` unless `LS_HOME` says otherwise. The repository's corpus is
 * only the sample forms and, with `LS_DEMO=1`, a set of made-up documents to
 * try the app on.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
/** The repository's fixtures: sample forms and the demo documents. */
export const CORPUS = resolve(HERE, "../../../packages/corpus");

export interface Paths {
  home: string;
  docs: string;
  extractions: string;
  /** Rendered PDF pages, a cache. */
  pages: string;
  /** Filled copies of the sample forms; the only folder served as files. */
  filled: string;
  /** Your answers and confirmations, replayed on every start. */
  journal: string;
  context: string;
  profile: string;
  /** Key, browser setting, answer bank and the agent's Chrome profile. */
  agent: string;
  forms: string;
}

export function pathsFor(home: string, corpus = CORPUS): Paths {
  return {
    home,
    docs: join(home, "docs"),
    extractions: join(home, "extractions"),
    pages: join(home, "pages"),
    filled: join(home, "filled"),
    journal: join(home, "journal.json"),
    context: join(home, "context.md"),
    profile: join(home, "profile.json"),
    agent: join(home, "agent"),
    forms: join(corpus, "forms"),
  };
}

export function pathsFromEnv(env: NodeJS.ProcessEnv = process.env): Paths {
  return pathsFor(resolve(env.LS_HOME?.trim() || join(homedir(), ".lazy-susan")));
}

/** Creates the folders, readable only by you. */
export function ensureHome(paths: Paths): void {
  for (const dir of [paths.home, paths.docs, paths.extractions, paths.pages, paths.filled, paths.agent]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

/**
 * Copies the made-up demo documents in, once, when the folder is empty. Never
 * touches a folder that already has documents in it.
 */
export function seedDemo(paths: Paths, corpus = CORPUS): number {
  ensureHome(paths);
  if (readdirSync(paths.docs).length > 0) return 0;
  let copied = 0;
  for (const [from, to] of [
    [join(corpus, "docs"), paths.docs],
    [join(corpus, "extractions"), paths.extractions],
  ] as const) {
    if (!existsSync(from)) continue;
    for (const f of readdirSync(from)) {
      copyFileSync(join(from, f), join(to, f));
      if (to === paths.docs) copied += 1;
    }
  }
  return copied;
}

/** Writes a file whole or not at all, readable only by you. */
export function writePrivate(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

export function writeJsonPrivate(path: string, value: unknown): void {
  writePrivate(path, JSON.stringify(value, null, 2));
}
