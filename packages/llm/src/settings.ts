/**
 * Bring your own key.
 *
 * A person pastes whatever key they have. The key's shape usually says which
 * company issued it, so the form can pick the provider for them; anything that
 * speaks the OpenAI chat API (Groq, OpenRouter, Together, LM Studio, Ollama)
 * works through a base URL.
 */

export type Provider = "anthropic" | "gemini" | "openai" | "openai-compatible";

export interface LlmSettings {
  provider: Provider;
  apiKey: string;
  /** Empty means the provider's default below. */
  model?: string;
  /** Only for `openai-compatible`; optional override for the others. */
  baseUrl?: string;
}

export const PROVIDERS: Record<
  Provider,
  { label: string; defaultModel: string; baseUrl?: string; keyHint: string; vision: boolean }
> = {
  anthropic: {
    label: "Claude (Anthropic)",
    defaultModel: "claude-opus-5-5",
    // Explicit, so a stray ANTHROPIC_BASE_URL in the shell never redirects a key.
    baseUrl: "https://api.anthropic.com",
    keyHint: "sk-ant-…",
    vision: true,
  },
  gemini: {
    label: "Gemini (Google AI Studio)",
    defaultModel: "gemini-3.8-flash",
    // Google serves the OpenAI chat API for Gemini keys at this address.
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyHint: "AIza…",
    vision: true,
  },
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-5.4-mini",
    baseUrl: "https://api.openai.com/v1",
    keyHint: "sk-…",
    vision: true,
  },
  "openai-compatible": {
    label: "Any OpenAI-compatible API",
    defaultModel: "",
    keyHint: "whatever your endpoint issued (may be empty for a local server)",
    vision: false,
  },
};

/** Guess the provider from the key alone. Returns null when the shape says nothing. */
export function detectProvider(apiKey: string): Provider | null {
  const key = apiKey.trim();
  if (key.startsWith("sk-ant-")) return "anthropic";
  if (key.startsWith("AIza")) return "gemini";
  if (key.startsWith("sk-")) return "openai";
  return null;
}

export interface Resolved {
  provider: Provider;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export class SettingsError extends Error {}

/** Fill in defaults and refuse a configuration that cannot work. */
export function resolveSettings(settings: LlmSettings): Resolved {
  const provider = settings.provider;
  const meta = PROVIDERS[provider];
  if (!meta) throw new SettingsError(`unknown provider "${String(provider)}"`);

  const apiKey = (settings.apiKey ?? "").trim();
  const model = (settings.model ?? "").trim() || meta.defaultModel;
  const baseUrl = (settings.baseUrl ?? "").trim().replace(/\/+$/, "") || meta.baseUrl;

  if (provider !== "openai-compatible" && !apiKey) throw new SettingsError(`${meta.label} needs an API key`);
  if (provider === "openai-compatible" && !baseUrl) throw new SettingsError("an OpenAI-compatible endpoint needs a base URL");
  if (!model) throw new SettingsError("say which model to use");
  if (baseUrl && !/^https?:\/\//.test(baseUrl)) throw new SettingsError("the base URL must start with http:// or https://");
  // A key sent over plain http can be read by anyone on the way; allow it only
  // for a model running on this machine (Ollama, LM Studio).
  if (baseUrl && baseUrl.startsWith("http://") && apiKey && !isLocalUrl(baseUrl)) {
    throw new SettingsError("use an https:// base URL; plain http:// is only for a model on this machine");
  }

  return { provider, apiKey, model, ...(baseUrl ? { baseUrl } : {}) };
}

/** True for http(s)://localhost, 127.x.x.x or [::1], where a key never leaves the machine. */
export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "[::1]" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** What the interface may show: never the key itself. */
export function maskKey(apiKey: string): string {
  const key = apiKey.trim();
  if (!key) return "";
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
