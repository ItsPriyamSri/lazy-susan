import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2), { mode: 0o600 });
  // writeFileSync keeps an existing file's mode; make sure it is private.
  chmodSync(path, 0o600);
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
