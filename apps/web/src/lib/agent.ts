/** Shapes the brain's agent routes answer with. Kept by hand, like types.ts. */

export interface ProviderInfo {
  id: "anthropic" | "gemini" | "openai" | "openai-compatible";
  label: string;
  defaultModel: string;
  keyHint: string;
  vision: boolean;
  needsBaseUrl: boolean;
}

export interface PublicSettings {
  configured: boolean;
  provider?: ProviderInfo["id"];
  model?: string;
  baseUrl?: string;
  keyPreview?: string;
}

export interface LlmResponse {
  settings: PublicSettings;
  providers: ProviderInfo[];
}

export interface BrowserSettings {
  mode: "launch" | "cdp";
  endpoint?: string;
  headless?: boolean;
}

export interface ProfileItem {
  key: string;
  value: string;
  from: string;
}

export interface Unconfirmed {
  key: string;
  label: string;
  value: string;
  file: string;
  quote?: string;
  reason: string;
  why: "quote-missing" | "value-not-in-quote" | "bad-key" | "scan" | "disagrees";
}

export interface ProfileResponse {
  items: ProfileItem[];
  conflicts: { key: string; values: { value: string; from: string }[] }[];
  unconfirmed: Unconfirmed[];
  model: { provider: string; model: string } | null;
}

export interface SavedAnswer {
  question: string;
  answer: string;
  host?: string;
  savedAt: string;
}

export type FieldStatus = "filled" | "needs-you" | "your-turn" | "skipped" | "failed" | "already";

export interface FieldReport {
  id: string;
  label: string;
  kind: string;
  required: boolean;
  section?: string;
  options?: string[];
  status: FieldStatus;
  value?: string;
  key?: string;
  via?: "memory" | "rules" | "answers" | "model" | "documents";
  reason: string;
  check?: string;
  draft?: string;
  suggestion?: string;
}

export interface PageReport {
  index: number;
  url: string;
  title: string;
  fields: FieldReport[];
  blockers: { kind: string; text: string }[];
  errors: string[];
  next?: string;
  submit?: string;
}

export interface RunView {
  id: string;
  startUrl: string;
  url: string;
  status: "working" | "needs-you" | "ready-to-submit" | "done" | "error";
  message: string;
  pages: PageReport[];
  busy: boolean;
  startedAt: string;
}

/** Turns `education.class12.percentage` into "Education · class12 · percentage". */
export function keyLabel(key: string): string {
  return key
    .split(".")
    .map((part) => part.replace(/_/g, " "))
    .map((part, i) => (i === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" · ");
}
