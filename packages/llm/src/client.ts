import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { resolveSettings } from "./settings.js";
import type { LlmSettings, Resolved } from "./settings.js";

/**
 * One question to a model, one typed answer back.
 *
 * Every caller in this project wants structured data (facts from a document,
 * a decision per form field), never free chat. So the interface is: a system
 * prompt, a user prompt, optional images, and a zod schema the answer must
 * satisfy. A reply that does not satisfy it is an error, not a best guess.
 */

export interface Image {
  /** PNG or JPEG bytes, base64. */
  data: string;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
}

export interface Ask<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  /** Shown to the model as the schema's name; letters and underscores. */
  name: string;
  images?: Image[];
  maxTokens?: number;
}

export interface Llm {
  readonly provider: string;
  readonly model: string;
  json<T>(ask: Ask<T>): Promise<T>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function createLlm(settings: LlmSettings, fetchImpl: typeof fetch = fetch): Llm {
  const resolved = resolveSettings(settings);
  return resolved.provider === "anthropic" ? anthropicLlm(resolved) : openAiCompatibleLlm(resolved, fetchImpl);
}

/** How long one model call may take before it counts as failed. */
export const TIMEOUT_MS = 120_000;

/* ------------------------------------------------------------------ Claude */

function anthropicLlm(cfg: Resolved): Llm {
  const client = new Anthropic({
    apiKey: cfg.apiKey,
    ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}),
    // A hung request must not leave a form run stuck on "working".
    timeout: TIMEOUT_MS,
    maxRetries: 1,
  });

  return {
    provider: "anthropic",
    model: cfg.model,
    async json<T>(ask: Ask<T>): Promise<T> {
      const content: Anthropic.ContentBlockParam[] = [
        ...(ask.images ?? []).map(
          (img): Anthropic.ImageBlockParam => ({
            type: "image",
            source: { type: "base64", media_type: img.mediaType, data: img.data },
          }),
        ),
        { type: "text", text: ask.prompt },
      ];

      try {
        const response = await client.messages.parse({
          model: cfg.model,
          max_tokens: ask.maxTokens ?? 16000,
          system: ask.system,
          messages: [{ role: "user", content }],
          output_config: { format: zodOutputFormat(ask.schema) },
        });

        if (response.stop_reason === "refusal") throw new LlmError("the model declined this request");
        if (response.stop_reason === "max_tokens") throw new LlmError("the model ran out of room before finishing");
        if (response.parsed_output == null) throw new LlmError("the model's answer did not match the expected shape");
        return response.parsed_output as T;
      } catch (error) {
        throw toLlmError(error);
      }
    },
  };
}

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof Anthropic.AuthenticationError) return new LlmError("Claude rejected the API key", 401);
  if (error instanceof Anthropic.PermissionDeniedError) return new LlmError("this key cannot use that model", 403);
  if (error instanceof Anthropic.NotFoundError) return new LlmError("Claude does not know that model name", 404);
  if (error instanceof Anthropic.RateLimitError) return new LlmError("Claude says slow down (rate limit)", 429);
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new LlmError(`Claude did not answer within ${TIMEOUT_MS / 1000} seconds`);
  if (error instanceof Anthropic.APIConnectionError) return new LlmError("could not reach Claude");
  if (error instanceof Anthropic.OverloadedError) return new LlmError("Claude is overloaded right now; try again shortly", 529);
  if (error instanceof Anthropic.APIError) return new LlmError(`Claude returned ${error.status ?? "an error"}: ${error.message}`, error.status);
  
  return new LlmError(error instanceof Error ? error.message : String(error));
}

/* ------------------------------------------- OpenAI, Gemini, anything compatible */

function openAiCompatibleLlm(cfg: Resolved, fetchImpl: typeof fetch): Llm {
  const url = `${cfg.baseUrl}/chat/completions`;

  async function post(body: Record<string, unknown>): Promise<{ status: number; json: any; text: string }> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new LlmError(`${cfg.baseUrl} did not answer within ${TIMEOUT_MS / 1000} seconds`);
      }
      throw new LlmError(`could not reach ${cfg.baseUrl}: ${error instanceof Error ? error.message : error}`);
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* left null */
    }
    return { status: res.status, json, text };
  }

  return {
    provider: cfg.provider,
    model: cfg.model,
    async json<T>(ask: Ask<T>): Promise<T> {
      const schema = z.toJSONSchema(ask.schema, { target: "draft-7" }) as Record<string, unknown>;
      delete schema.$schema;

      const userContent =
        ask.images && ask.images.length
          ? [
              ...ask.images.map((img) => ({
                type: "image_url",
                image_url: { url: `data:${img.mediaType};base64,${img.data}` },
              })),
              { type: "text", text: ask.prompt },
            ]
          : ask.prompt;

      const messages = [
        {
          role: "system",
          content: `${ask.system}\n\nReply with one JSON object only, no prose, matching this JSON schema:\n${JSON.stringify(schema)}`,
        },
        { role: "user", content: userContent },
      ];

      // Strongest format first. Not every compatible server knows json_schema,
      // and a few do not know response_format at all; the prompt carries the
      // schema either way, and the answer is validated below regardless.
      const formats: (Record<string, unknown> | null)[] = [
        { type: "json_schema", json_schema: { name: ask.name, schema, strict: false } },
        { type: "json_object" },
        null,
      ];

      let last: LlmError | null = null;
      for (const format of formats) {
        const { status, json, text } = await post({
          model: cfg.model,
          messages,
          // OpenAI's newer models only take max_completion_tokens; most other
          // compatible servers only know the older max_tokens.
          [cfg.provider === "openai" ? "max_completion_tokens" : "max_tokens"]: ask.maxTokens ?? 16000,
          ...(format ? { response_format: format } : {}),
        });

        if (status === 401 || status === 403) throw new LlmError("the endpoint rejected the API key", status);
        if (status === 404) throw new LlmError(`the endpoint does not know the model "${cfg.model}"`, status);
        if (status === 429) throw new LlmError("the endpoint says slow down (rate limit)", status);
        if (status >= 500) throw new LlmError(`the endpoint failed (${status})`, status);
        if (status >= 400) {
          // Most often: this server does not support that response_format. Try the next.
          last = new LlmError(`the endpoint returned ${status}: ${(json?.error?.message ?? text).slice(0, 200)}`, status);
          continue;
        }

        const reply: string = json?.choices?.[0]?.message?.content ?? "";
        const refusal: string | undefined = json?.choices?.[0]?.message?.refusal;
        if (refusal) throw new LlmError("the model declined this request");
        return parseAnswer(reply, ask.schema);
      }
      throw last ?? new LlmError("the endpoint gave no usable answer");
    },
  };
}

/** Pull the JSON object out of a reply and hold it to the schema. */
export function parseAnswer<T>(reply: string, schema: z.ZodType<T>): T {
  const raw = extractJson(reply);
  if (raw === undefined) throw new LlmError("the model did not answer with JSON");
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new LlmError(`the model's answer did not match the expected shape (${issue?.path.join(".") || "root"}: ${issue?.message})`);
  }
  return parsed.data;
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [trimmed, fenced?.[1]?.trim()];
  const start = trimmed.search(/[[{]/);
  if (start >= 0) {
    const open = trimmed[start]!;
    const close = open === "{" ? "}" : "]";
    const end = trimmed.lastIndexOf(close);
    if (end > start) candidates.push(trimmed.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      /* next */
    }
  }
  return undefined;
}

/** A tiny round trip, so the settings form can say "works" before anything real runs. */
export async function testConnection(llm: Llm): Promise<{ ok: true; ms: number } | { ok: false; error: string }> {
  const started = Date.now();
  try {
    const answer = await llm.json({
      name: "ping",
      system: "You are a connectivity check.",
      prompt: 'Return {"ok": true}.',
      schema: z.object({ ok: z.boolean() }),
      maxTokens: 2000,
    });
    return answer.ok ? { ok: true, ms: Date.now() - started } : { ok: false, error: "the model answered, but not as asked" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
