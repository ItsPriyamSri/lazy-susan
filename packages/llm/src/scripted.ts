import { LlmError, parseAnswer } from "./client.js";
import type { Ask, Llm } from "./client.js";

/**
 * A model that answers from a script. Used by tests, and by anyone who wants
 * to see the pipeline run end to end without a key.
 *
 * Each handler gets the request and returns the JSON the model would have
 * returned. The reply still goes through the same schema check as a real one.
 */
export type Script = (ask: Ask<unknown>) => unknown | Promise<unknown>;

export function scriptedLlm(script: Script): Llm & { calls: Ask<unknown>[] } {
  const calls: Ask<unknown>[] = [];
  return {
    provider: "scripted",
    model: "scripted",
    calls,
    async json<T>(ask: Ask<T>): Promise<T> {
      calls.push(ask as Ask<unknown>);
      const answer = await script(ask as Ask<unknown>);
      if (answer === undefined) throw new LlmError("the script has no answer for this request");
      return parseAnswer(JSON.stringify(answer), ask.schema);
    },
  };
}
