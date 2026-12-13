import { useEffect, useRef, useState } from "react";
import { getJson } from "../lib/api";
import type { ProfileResponse, RunView, SavedAnswer } from "../lib/agent";
import type { ApiState } from "../lib/types";
import { plural } from "../lib/util";
import { ContextCard } from "./ContextCard";
import { DocList } from "./DocList";
import { Icon } from "./Icons";
import { NeedsYou, type NeedItem } from "./NeedsYou";
import type { ToastTone } from "./Toasts";
import { UploadZone } from "./UploadZone";

type Page = "apply" | "profile" | "settings";

interface Extras {
  /** Profile values the model proposed, plus details two documents disagree on. */
  toCheck: number;
  conflicts: number;
  /** An open run stopped on something of yours. */
  waiting: RunView | undefined;
  /** Any form has been filled: a run is open, or a site gave you a saved answer. */
  filledAForm: boolean;
}

/**
 * The overview: four steps from an empty folder to a filled form, what waits
 * on you, your documents and your own paragraph. The practice forms sit at the
 * bottom, out of the way.
 */
export function Overview(props: {
  state: ApiState;
  llmConfigured: boolean;
  onUploaded: () => void;
  onChanged: () => void;
  onContextSaved: () => Promise<void>;
  onPage: (page: Page) => void;
  onForm: (id: string) => void;
  onToast: (text: string, tone?: ToastTone) => void;
}): JSX.Element {
  const c = props.state.counters;
  const [extras, setExtras] = useState<Extras | null>(null);
  const upload = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      getJson<ProfileResponse>("/api/profile").catch(() => null),
      getJson<{ runs: RunView[] }>("/api/apply").catch(() => null),
      getJson<{ answers: SavedAnswer[]; sites: number }>("/api/answers").catch(() => null),
    ]).then(([profile, apply, answers]) => {
      if (!alive) return;
      const runs = apply?.runs ?? [];
      setExtras({
        toCheck: profile?.unconfirmed.length ?? 0,
        conflicts: profile?.conflicts.length ?? 0,
        waiting: runs.find((r) => r.status === "needs-you"),
        filledAForm: runs.length > 0 || (answers?.sites ?? 0) > 0 || (answers?.answers ?? []).some((a) => a.host),
      });
    });
    return () => {
      alive = false;
    };
  }, [props.state]);

  const hasDocs = c.documents > 0;
  const steps: Step[] = [
    {
      title: "Add documents",
      done: hasDocs,
      detail: hasDocs ? `${plural(c.documents, "document", "documents")}, ${plural(c.facts, "detail", "details")} read.` : "Your resume, marksheets, certificates or ID.",
      action: "Add",
      onAction: () => {
        upload.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        upload.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
      },
    },
    {
      title: "Check your profile",
      done: hasDocs && extras !== null && extras.toCheck + extras.conflicts === 0,
      detail: !hasDocs
        ? "See every detail it will use and where it came from."
        : extras && extras.toCheck + extras.conflicts > 0
          ? `${plural(extras.toCheck + extras.conflicts, "detail waits", "details wait")} for your yes.`
          : "Nothing waits for your yes.",
      action: "Open Profile",
      onAction: () => props.onPage("profile"),
    },
    {
      title: "Add a model key",
      optional: true,
      done: props.llmConfigured,
      detail: props.llmConfigured
        ? "Your model reads photos and drafts long answers for you to check."
        : "Without one it fills from document labels only.",
      action: props.llmConfigured ? "Change" : "Add a key",
      onAction: () => props.onPage("settings"),
    },
    {
      title: "Fill a form",
      done: extras?.filledAForm ?? false,
      detail: "Paste a form's address. It fills what your documents prove and leaves Submit to you.",
      action: "Fill a form",
      onAction: () => props.onPage("apply"),
    },
  ];

  const needs: NeedItem[] = [];
  if (extras && extras.conflicts > 0) {
    needs.push({
      id: "conflicts",
      label: `Your documents disagree on ${plural(extras.conflicts, "detail", "details")}`,
      reason: "Pick the right value once and every form uses it.",
      action: "Open Profile",
      onAction: () => props.onPage("profile"),
    });
  }
  if (extras && extras.toCheck > 0) {
    needs.push({
      id: "unconfirmed",
      label: `${plural(extras.toCheck, "value", "values")} from your model to check`,
      reason: "They are not typed into any form until you say they are right.",
      action: "Open Profile",
      onAction: () => props.onPage("profile"),
    });
  }
  if (extras?.waiting) {
    needs.push({
      id: "run",
      label: "A form is waiting for you",
      reason: extras.waiting.message,
      action: "Open the form",
      onAction: () => props.onPage("apply"),
    });
  }

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Your folder</h1>
      </header>

      <Checklist steps={steps} />

      <NeedsYou items={needs} />

      <div ref={upload}>
        <UploadZone onUploaded={props.onUploaded} />
      </div>

      <DocList
        documents={props.state.documents}
        canReread={props.llmConfigured}
        onChanged={props.onChanged}
        onToast={props.onToast}
      />

      <ContextCard
        initial={props.state.context.text}
        savedAt={props.state.context.savedAt}
        onSave={props.onContextSaved}
        onToast={props.onToast}
      />

      {props.state.forms.length > 0 && (
        <section className="practice" aria-label="Try a practice form">
          <span className="label-caps">Try a practice form</span>
          <p className="settings-hint">Made-up forms on this machine, to see how it works before a real one.</p>
          <div className="practice-links">
            {props.state.forms.map((f) => (
              <button key={f.id} type="button" className="btn btn-quiet btn-small" onClick={() => props.onForm(f.id)}>
                <Icon name="file" />
                {f.title}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

interface Step {
  title: string;
  optional?: boolean;
  done: boolean;
  detail: string;
  action: string;
  onAction: () => void;
}

function Checklist(props: { steps: Step[] }): JSX.Element {
  const left = props.steps.filter((s) => !s.done && !s.optional).length;
  return (
    <section className="card checklist" aria-label="Getting started">
      <header className="checklist-head">
        <h3 className="section-title">{left === 0 ? "You're set up" : "Get started"}</h3>
        <span className="muted checklist-count">
          {props.steps.filter((s) => s.done).length} of {props.steps.length} done
        </span>
      </header>
      <ol className="checklist-steps">
        {props.steps.map((s, i) => (
          <li key={s.title} className={`checklist-step${s.done ? " checklist-done" : ""}`}>
            <span className="checklist-mark" aria-hidden="true">
              {s.done ? <Icon name="check" /> : i + 1}
            </span>
            <div className="checklist-text">
              <span className="checklist-title">
                {s.title}
                {s.optional && <span className="field-optional">optional</span>}
                <span className="visually-hidden">{s.done ? " (done)" : " (not done)"}</span>
              </span>
              <span className="checklist-detail">{s.detail}</span>
            </div>
            <button type="button" className="btn btn-quiet btn-small" onClick={s.onAction}>
              {s.action}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
