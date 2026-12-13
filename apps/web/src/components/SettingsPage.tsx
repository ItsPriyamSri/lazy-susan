import { useEffect, useState } from "react";
import { deleteJson, getJson, postJson } from "../lib/api";
import type { BrowserSettings, LlmResponse, ProviderInfo, PublicSettings } from "../lib/agent";
import { Icon } from "./Icons";
import { messageOf } from "./Proof";

/** Guesses the provider from the key, the same way the server does. */
function detect(key: string): ProviderInfo["id"] | null {
  const k = key.trim();
  if (k.startsWith("sk-ant-")) return "anthropic";
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("sk-")) return "openai";
  return null;
}

/**
 * Your own model and the browser the agent drives. The key is saved on this
 * machine only, and the page never sees it again: it shows the first and last
 * four characters, and an empty key box means "keep the one I saved".
 */
export function SettingsPage(props: { onToast: (text: string) => void }): JSX.Element {
  const [data, setData] = useState<LlmResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    getJson<LlmResponse>("/api/llm")
      .then(setData)
      .catch((e) => setLoadError(messageOf(e)));
  }, []);

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Settings</h1>
        <p className="muted">
          Lazy Susan works without a model: it fills what your documents prove by their labels. A key lets it read
          documents it has no rule for, read photos, match unusual form questions, and draft long answers for you to
          approve.
        </p>
      </header>
      {loadError && <p className="field-error">{loadError}</p>}
      {data && (
        <ModelCard
          initial={data.settings}
          providers={data.providers}
          onSaved={(settings) => setData({ ...data, settings })}
          onToast={props.onToast}
        />
      )}
      <BrowserCard onToast={props.onToast} />
    </div>
  );
}

function ModelCard(props: {
  initial: PublicSettings;
  providers: ProviderInfo[];
  onSaved: (s: PublicSettings) => void;
  onToast: (text: string) => void;
}): JSX.Element {
  const saved = props.initial;
  const [provider, setProvider] = useState<ProviderInfo["id"]>(saved.provider ?? "anthropic");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(saved.model ?? "");
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl ?? "");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const meta = props.providers.find((p) => p.id === provider)!;
  const sameProvider = saved.configured && saved.provider === provider;

  const onKey = (value: string): void => {
    setApiKey(value);
    setResult(null);
    // A key from a known vendor picks its provider, unless you chose an
    // OpenAI-compatible endpoint: OpenRouter, Groq and others use sk- keys too.
    const guess = provider === "openai-compatible" ? null : detect(value);
    if (guess && guess !== provider) {
      setProvider(guess);
      setModel("");
    }
  };

  const body = () => ({ provider, apiKey, model, baseUrl });

  const save = async (): Promise<void> => {
    setBusy("save");
    setResult(null);
    try {
      const r = await postJson<{ settings: PublicSettings }>("/api/llm", body());
      props.onSaved(r.settings);
      setApiKey("");
      setModel(r.settings.model ?? "");
      props.onToast(`Saved. Lazy Susan will use ${r.settings.model}.`);
    } catch (e) {
      setResult({ ok: false, text: messageOf(e) });
    } finally {
      setBusy(null);
    }
  };

  const test = async (): Promise<void> => {
    setBusy("test");
    setResult(null);
    try {
      const r = await postJson<{ ok: boolean; ms?: number; error?: string }>("/api/llm/test", body());
      setResult(r.ok ? { ok: true, text: `It answered in ${((r.ms ?? 0) / 1000).toFixed(1)}s.` } : { ok: false, text: r.error ?? "It did not answer." });
    } catch (e) {
      setResult({ ok: false, text: messageOf(e) });
    } finally {
      setBusy(null);
    }
  };

  const forget = async (): Promise<void> => {
    try {
      const r = await deleteJson<{ settings: PublicSettings }>("/api/llm");
      props.onSaved(r.settings);
      setApiKey("");
      props.onToast("The key is removed from this machine.");
    } catch (e) {
      setResult({ ok: false, text: messageOf(e) });
    }
  };

  return (
    <section className="card settings-card" aria-label="Your model">
      <header className="settings-head">
        <h3 className="section-title">Your model</h3>
        {saved.configured ? (
          <span className="pill pill-ok">
            {props.providers.find((p) => p.id === saved.provider)?.label} · {saved.model} · {saved.keyPreview || "no key"}
          </span>
        ) : (
          <span className="pill">No key: fills from document labels only</span>
        )}
      </header>

      <div className="settings-grid">
        <label className="settings-field">
          <span className="label-caps">API key</span>
          <input
            className="input mono"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            onChange={(e) => onKey(e.target.value)}
            placeholder={sameProvider ? `saved (${saved.keyPreview}); leave empty to keep it` : meta.keyHint}
          />
          <span className="settings-hint">Paste a Claude, Gemini or OpenAI key and the provider is picked for you.</span>
        </label>

        <label className="settings-field">
          <span className="label-caps">Provider</span>
          <select
            className="input"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as ProviderInfo["id"]);
              setModel("");
              setResult(null);
            }}
          >
            {props.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          {!meta.vision && <span className="settings-hint">Photos and scans are not sent to this one.</span>}
        </label>

        <label className="settings-field">
          <span className="label-caps">Model</span>
          <input
            className="input mono"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={meta.defaultModel || "the model name your endpoint serves"}
          />
        </label>

        {(meta.needsBaseUrl || baseUrl) && (
          <label className="settings-field">
            <span className="label-caps">Base URL</span>
            <input
              className="input mono"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://localhost:11434/v1"
            />
            <span className="settings-hint">Anything that speaks the OpenAI chat API: OpenRouter, Groq, Ollama, LM Studio, vLLM.</span>
          </label>
        )}
      </div>

      <div className="context-actions">
        <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy !== null}>
          <Icon name="check" />
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn" onClick={() => void test()} disabled={busy !== null}>
          <Icon name="play" />
          {busy === "test" ? "Testing…" : "Test"}
        </button>
        {saved.configured && (
          <button type="button" className="btn btn-quiet" onClick={() => void forget()} disabled={busy !== null}>
            <Icon name="x" />
            Remove key
          </button>
        )}
      </div>
      {result && <p className={result.ok ? "settings-ok" : "field-error"}>{result.text}</p>}
      <p className="settings-hint">
        The key stays in a file on this computer that only your user can read. Requests go straight from here to the
        provider; the cost is on your account with them.
      </p>
    </section>
  );
}

function BrowserCard(props: { onToast: (text: string) => void }): JSX.Element {
  const [s, setS] = useState<BrowserSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getJson<BrowserSettings>("/api/browser")
      .then(setS)
      .catch((e) => setError(messageOf(e)));
  }, []);

  if (!s) return error ? <p className="field-error">{error}</p> : <></>;

  const save = async (): Promise<void> => {
    setError(null);
    try {
      setS(await postJson<BrowserSettings>("/api/browser", s));
      props.onToast("Browser setting saved.");
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <section className="card settings-card" aria-label="The browser">
      <h3 className="section-title">The browser it fills in</h3>
      <div className="settings-choice">
        <label>
          <input type="radio" checked={s.mode === "launch"} onChange={() => setS({ ...s, mode: "launch" })} />
          <span>
            <strong>Its own Chrome window.</strong> Sign in to a portal once in that window and it stays signed in next
            time.
          </span>
        </label>
        {s.mode === "launch" && (
          <label className="settings-sub">
            <input type="checkbox" checked={!s.headless} onChange={(e) => setS({ ...s, headless: !e.target.checked })} />
            <span>Show the window while it works (needs a screen on this machine)</span>
          </label>
        )}
        <label>
          <input type="radio" checked={s.mode === "cdp"} onChange={() => setS({ ...s, mode: "cdp", endpoint: s.endpoint ?? "http://127.0.0.1:9222" })} />
          <span>
            <strong>Your everyday Chrome.</strong> Start it with <code className="mono">--remote-debugging-port=9222</code>; the
            agent opens one tab and leaves the rest alone.
          </span>
        </label>
        {s.mode === "cdp" && (
          <input
            className="input mono settings-sub"
            value={s.endpoint ?? ""}
            onChange={(e) => setS({ ...s, endpoint: e.target.value })}
            aria-label="Chrome debugging address"
          />
        )}
      </div>
      <div className="context-actions">
        <button type="button" className="btn btn-primary" onClick={() => void save()}>
          <Icon name="check" />
          Save
        </button>
      </div>
      {error && <p className="field-error">{error}</p>}
      <div className="settings-signin">
        <h4 className="label-caps">Sign in to a site</h4>
        <p className="settings-hint">
          Lazy Susan never types a password. When a portal needs you signed in, sign in yourself in the window it
          uses: turn on "Show the window" above, open the form from Fill a form, and sign in when the page asks. Its own
          window keeps you signed in for next time; your everyday Chrome already is.
        </p>
      </div>
    </section>
  );
}
