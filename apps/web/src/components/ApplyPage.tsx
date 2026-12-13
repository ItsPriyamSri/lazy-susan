import { useCallback, useEffect, useRef, useState } from "react";
import { api, deleteJson, getJson, postJson } from "../lib/api";
import { keyLabel, type FieldReport, type LlmResponse, type PageReport, type ProfileResponse, type RunView } from "../lib/agent";
import { plural } from "../lib/util";
import { Icon } from "./Icons";
import { messageOf } from "./Proof";

const STATUS: Record<RunView["status"], { text: string; tone: string }> = {
  working: { text: "Working", tone: "" },
  "needs-you": { text: "Needs you", tone: "pill-amber" },
  "ready-to-submit": { text: "Ready for you to submit", tone: "pill-ok" },
  done: { text: "Done", tone: "pill-ok" },
  error: { text: "Stopped", tone: "pill-red" },
};

const VIA: Record<NonNullable<FieldReport["via"]>, string> = {
  documents: "from your documents",
  rules: "from your documents",
  memory: "as on this site before",
  answers: "your saved answer",
  model: "matched by your model",
};

/**
 * Paste a form's address; the agent opens it in a real browser, fills what your
 * profile proves, and stops at anything that is yours: a missing answer, a
 * declaration, a captcha, Submit. Your answers here go into the form and into
 * the answer bank.
 */
export function ApplyPage(props: { initialUrl?: string; onToast: (text: string) => void }): JSX.Element {
  const [url, setUrl] = useState(props.initialUrl ?? "");
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [run, setRun] = useState<RunView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [shot, setShot] = useState<string | null>(null);
  const [ready, setReady] = useState<{ details: number; hasKey: boolean } | null>(null);
  const poll = useRef<number | null>(null);
  // False once the page is gone, so no late answer sets state or polls again.
  const alive = useRef(true);
  const shotUrl = useRef<string | null>(null);

  /** Swaps the picture, and lets the old one's memory go. */
  const replaceShot = useCallback((next: string | null) => {
    if (shotUrl.current) URL.revokeObjectURL(shotUrl.current);
    shotUrl.current = next;
    setShot(next);
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (poll.current) window.clearTimeout(poll.current);
      if (shotUrl.current) URL.revokeObjectURL(shotUrl.current);
      shotUrl.current = null;
    };
  }, []);

  const refreshShot = useCallback(
    async (id: string) => {
      try {
        const res = await api(`/api/apply/${encodeURIComponent(id)}/screenshot`);
        if (!res.ok || !alive.current) return;
        const blob = await res.blob();
        if (alive.current) replaceShot(URL.createObjectURL(blob));
      } catch {
        /* a missing picture is not an error worth showing */
      }
    },
    [replaceShot],
  );

  const follow = useCallback(
    (id: string) => {
      if (poll.current) window.clearTimeout(poll.current);
      const tick = async (): Promise<void> => {
        try {
          const r = await getJson<RunView>(`/api/apply/${encodeURIComponent(id)}`);
          if (!alive.current) return;
          setRun(r);
          if (r.busy) {
            poll.current = window.setTimeout(() => void tick(), 900);
          } else {
            void refreshShot(id);
          }
        } catch (e) {
          if (alive.current) setError(messageOf(e));
        }
      };
      void tick();
    },
    [refreshShot],
  );

  // Pick up a run that is already open, e.g. after a reload, and say what the
  // agent has to work with before you start one.
  useEffect(() => {
    getJson<{ runs: RunView[] }>("/api/apply")
      .then((r) => {
        const latest = r.runs[0];
        if (latest && alive.current) {
          setRun(latest);
          follow(latest.id);
        }
      })
      .catch(() => undefined);
    Promise.all([getJson<ProfileResponse>("/api/profile"), getJson<LlmResponse>("/api/llm")])
      .then(([p, l]) => {
        if (alive.current) setReady({ details: p.items.length, hasKey: l.settings.configured });
      })
      .catch(() => undefined);
  }, [follow]);

  const busy = starting || Boolean(run?.busy);

  const start = async (): Promise<void> => {
    if (busy || !url.trim()) return;
    setError(null);
    setStarting(true);
    try {
      const r = await postJson<RunView>("/api/apply/start", { url, autoAdvance });
      if (!alive.current) return;
      setRun(r);
      replaceShot(null);
      follow(r.id);
    } catch (e) {
      if (alive.current) setError(messageOf(e));
    } finally {
      if (alive.current) setStarting(false);
    }
  };

  const act = async (path: string, body?: unknown): Promise<void> => {
    if (!run) return;
    setError(null);
    try {
      const r = await postJson<RunView>(`/api/apply/${encodeURIComponent(run.id)}/${path}`, body ?? {});
      if (!alive.current) return;
      setRun(r);
      follow(run.id);
    } catch (e) {
      if (alive.current) setError(messageOf(e));
    }
  };

  const close = async (): Promise<void> => {
    if (!run) return;
    if (poll.current) window.clearTimeout(poll.current);
    await deleteJson(`/api/apply/${encodeURIComponent(run.id)}`).catch(() => undefined);
    if (!alive.current) return;
    setRun(null);
    replaceShot(null);
    props.onToast("The browser is closed. Nothing was submitted.");
  };

  const page = run?.pages.at(-1);

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Fill a form</h1>
        <p className="muted">
          It fills what your profile proves and checks each box took the value. It never presses Submit, never ticks a
          declaration and never solves a captcha: those stay yours.
        </p>
      </header>

      <section className="card apply-start">
        <div className="apply-url">
          <input
            className="input mono"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void start();
            }}
            placeholder="https://… the application or job form"
            aria-label="The form's address"
          />
          <button type="button" className="btn btn-primary" disabled={!url.trim() || busy} onClick={() => void start()}>
            <Icon name="play" />
            {starting ? "Opening…" : "Fill this form"}
          </button>
        </div>
        <label className="settings-sub">
          <input type="checkbox" checked={autoAdvance} onChange={(e) => setAutoAdvance(e.target.checked)} />
          <span>Go to the next page by itself when this one is done</span>
        </label>
        {error && <p className="field-error">{error}</p>}
        {!run && ready && (
          <p className="settings-hint">
            {ready.details > 0
              ? `It can use ${plural(ready.details, "detail", "details")} from your profile.`
              : "Your profile is empty, so it can only ask you. Add documents on the Overview first."}{" "}
            {ready.hasKey
              ? "A model key is set, so it can also match unusual questions and draft long answers."
              : "No model key: it fills from document labels only."}
          </p>
        )}
      </section>

      {run && (
        <section className="card apply-run">
          <header className="apply-head">
            <span className={`pill ${STATUS[run.status].tone}`}>{run.busy ? "Working…" : STATUS[run.status].text}</span>
            <span className="mono apply-where" title={run.url}>
              {run.url}
            </span>
            <div className="apply-actions">
              <button type="button" className="btn" disabled={run.busy} onClick={() => void act("continue")}>
                <Icon name="refresh" />
                {run.status === "needs-you" ? "I did my part, carry on" : "Read the page again"}
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => void close()}>
                <Icon name="close" />
                Close the browser
              </button>
            </div>
          </header>
          <p className="apply-message">{run.message}</p>

          {run.pages.length > 1 && (
            <p className="settings-hint">
              {run.pages.slice(0, -1).map((p) => `Page ${p.index + 1}: ${plural(p.fields.filter((f) => f.status === "filled").length, "box", "boxes")} filled`).join(" · ")}
            </p>
          )}

          <div className="apply-body">
            {page && <PageFields page={page} busy={run.busy} onAnswer={(fieldId, value) => void act("answer", { fieldId, value })} />}
            {shot && (
              <figure className="apply-shot">
                <img src={shot} alt="What the browser shows now" />
                <figcaption className="settings-hint">
                  Green: filled · Amber: needs you · Red: yours to do on the page
                </figcaption>
              </figure>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

const ORDER: FieldReport["status"][] = ["needs-you", "failed", "your-turn", "filled", "already", "skipped"];

function PageFields(props: { page: PageReport; busy: boolean; onAnswer: (fieldId: string, value: string) => void }): JSX.Element {
  const p = props.page;
  const fields = [...p.fields].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  const quiet = fields.filter((f) => f.status === "skipped");
  const shown = fields.filter((f) => f.status !== "skipped");

  return (
    <div className="apply-fields">
      <div className="label-caps">
        Page {p.index + 1}
        {p.title ? ` · ${p.title}` : ""}
      </div>
      {p.blockers.map((b, i) => (
        <p key={`b${i}`} className="apply-blocker">
          <Icon name="warning" /> {b.text}
        </p>
      ))}
      {p.errors.map((e, i) => (
        <p key={`e${i}`} className="field-error">
          The page says: {e}
        </p>
      ))}
      <ul className="profile-list">
        {shown.map((f) => (
          <FieldLine key={f.id} field={f} pageTitle={p.title} busy={props.busy} onAnswer={props.onAnswer} />
        ))}
      </ul>
      {quiet.length > 0 && (
        <details className="apply-quiet">
          <summary className="settings-hint">{plural(quiet.length, "box", "boxes")} left alone</summary>
          <ul className="profile-list">
            {quiet.map((f) => (
              <li key={f.id} className="profile-row">
                <div className="profile-key">{f.label}</div>
                <div className="field-reason">{f.reason}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {p.submit && (
        <p className="apply-submit">
          <Icon name="check" /> When everything looks right, press "{p.submit}" on the page yourself.
        </p>
      )}
    </div>
  );
}

function FieldLine(props: {
  field: FieldReport;
  pageTitle: string;
  busy: boolean;
  onAnswer: (fieldId: string, value: string) => void;
}): JSX.Element {
  const f = props.field;
  const [value, setValue] = useState(f.draft ?? f.suggestion ?? "");
  useEffect(() => setValue(f.draft ?? f.suggestion ?? ""), [f.draft, f.suggestion]);

  const tone =
    f.status === "filled" || f.status === "already"
      ? "apply-ok"
      : f.status === "your-turn" || f.status === "failed"
        ? "apply-red"
        : "apply-amber";

  return (
    <li className={`profile-row apply-field ${tone}`}>
      <div className="profile-key">
        {f.label}
        {f.required && <span className="muted"> *</span>}
        {f.section && f.section !== props.pageTitle && <span className="profile-from"> · {f.section}</span>}
      </div>

      {(f.status === "filled" || f.status === "already") && (
        <>
          <div className="profile-value">{f.kind === "file" ? `attached ${f.value}` : f.value}</div>
          <div className="profile-from">
            {f.via ? VIA[f.via] : f.status === "already" ? "was already filled" : ""}
            {f.key ? ` · ${keyLabel(f.key)}` : ""}
          </div>
          {f.check && <p className="field-reason">Worth a look: {f.check}</p>}
        </>
      )}

      {(f.status === "your-turn" || f.status === "failed") && <p className="field-reason">{f.reason}</p>}

      {f.status === "needs-you" && f.kind === "file" && (
        <p className="field-reason">{f.reason} Attach it on the page yourself, then carry on.</p>
      )}

      {f.status === "needs-you" && f.kind !== "file" && (
        <>
          <p className="field-reason">{f.reason}</p>
          {f.suggestion && <p className="settings-hint">Suggested from your documents; it is not typed until you say so.</p>}
          {f.draft && <p className="settings-hint">A draft from your profile. Edit it so it sounds like you.</p>}
          <div className="profile-choices">
            {f.options && f.options.length > 0 && f.options.length <= 40 ? (
              <select className="input profile-input" value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">Choose…</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : f.draft || f.kind === "textarea" ? (
              <textarea className="input profile-input" rows={4} value={value} onChange={(e) => setValue(e.target.value)} />
            ) : (
              <input className="input profile-input" value={value} onChange={(e) => setValue(e.target.value)} />
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.busy || !value.trim()}
              onClick={() => props.onAnswer(f.id, value.trim())}
            >
              {f.draft ? "Use this" : "Fill it"}
            </button>
          </div>
        </>
      )}
    </li>
  );
}
