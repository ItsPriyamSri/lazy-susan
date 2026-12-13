import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PROVIDERS, maskKey } from "./settings.js";
import type { LlmSettings, Provider } from "./settings.js";

/**
 * The key lives in one file on this machine, readable only by its owner.
 * Nothing in the API or the interface ever sends it back out.
 */

export function loadSettings(path: string): LlmSettings | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<LlmSettings>;
    if (!raw.provider || !(raw.provider in PROVIDERS)) return null;
    return {
      provider: raw.provider as Provider,
      apiKey: raw.apiKey ?? "",
      ...(raw.model ? { model: raw.model } : {}),
      ...(raw.baseUrl ? { baseUrl: raw.baseUrl } : {}),
    };
  } catch {
    return null;
  }
}

export function saveSettings(path: string, settings: LlmSettings): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Whole or not at all, and private from the first byte.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

export interface PublicSettings {
  configured: boolean;
  provider?: Provider;
  model?: string;
  baseUrl?: string;
  keyPreview?: string;
}

export function publicView(settings: LlmSettings | null): PublicSettings {
  if (!settings) return { configured: false };
  const meta = PROVIDERS[settings.provider];
  return {
    configured: true,
    provider: settings.provider,
    model: settings.model || meta.defaultModel,
    ...(settings.baseUrl ? { baseUrl: settings.baseUrl } : {}),
    keyPreview: maskKey(settings.apiKey),
  };
}
