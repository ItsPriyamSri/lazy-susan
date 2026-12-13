import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getJson, postJson } from "./lib/api";
import type { LlmResponse } from "./lib/agent";
import type {
  ApiState,
  EssayResponse,
  FieldResult,
  FillResponse,
  FormResponse,
  HealthResponse,
  UndoResponse,
} from "./lib/types";
import { FormView } from "./components/FormView";
import { Overview } from "./components/Overview";
import { ProvenanceDrawer } from "./components/ProvenanceDrawer";
import { Sidebar } from "./components/Sidebar";
import { ApiBanner, Skeleton } from "./components/States";
import { TopBar } from "./components/TopBar";
import { Toasts, type ToastItem, type ToastTone } from "./components/Toasts";
import type { EssayCardState } from "./components/EssayCard";
import { messageOf } from "./components/Proof";
import { ApplyPage } from "./components/ApplyPage";
import { ProfilePage } from "./components/ProfilePage";
import { SettingsPage } from "./components/SettingsPage";

type Page = "apply" | "profile" | "settings";
type Route = { kind: "overview" } | { kind: "form"; formId: string } | { kind: Page };

const PAGES: Page[] = ["apply", "profile", "settings"];
const PAGE_TITLES: Record<Page, string> = { apply: "Fill a form", profile: "Profile", settings: "Settings" };

function routeFromHash(): Route {
  const id = window.location.hash.replace(/^#/, "");
  const page = id.replace(/^\//, "") as Page;
  if (id.startsWith("/") && PAGES.includes(page)) return { kind: page };
  return id ? { kind: "form", formId: id } : { kind: "overview" };
}

export default function App(): JSX.Element {
  const [route, setRoute] = useState<Route>(routeFromHash);
  const [status, setStatus] = useState<"loading" | "ready" | "down">("loading");
  const [state, setState] = useState<ApiState | null>(null);
  const [runs, setRuns] = useState<Record<string, FormResponse | undefined>>({});
  const [months, setMonths] = useState(3);
  const [essays, setEssays] = useState<Record<string, EssayCardState[]>>({});
  const [applyUrl, setApplyUrl] = useState("");
  const [fillBusy, setFillBusy] = useState(false);
  const [fill, setFill] = useState<Record<string, FillResponse | undefined>>({});
  const [fillError, setFillError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<FieldResult | null>(null);
  const [changes, setChanges] = useState(0);
  const [llmConfigured, setLlmConfigured] = useState(false);
  // Bumped by the Refresh button, so pages that load their own data load again.
  const [epoch, setEpoch] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // What refresh() reads without being rebuilt each time they change.
  const routeRef = useRef(route);
  routeRef.current = route;
  const monthsRef = useRef(months);
  monthsRef.current = months;

  const toast = useCallback((text: string, tone: ToastTone = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, tone }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), tone === "error" ? 7000 : 4000);
  }, []);

  useEffect(() => {
    const onHash = (): void => setRoute(routeFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  /** Every load starts with the health check, because the folder is behind it. */
  const load = useCallback(async (): Promise<void> => {
    setStatus("loading");
    try {
      const [heart, body] = await Promise.all([
        getJson<HealthResponse>("/api/health"),
        getJson<ApiState>("/api/state"),
      ]);
      if (!heart.ok) throw new Error("the health check said no");
      setState(body);
      setStatus("ready");
    } catch {
      setStatus("down");
    }
  }, []);

  /**
   * The folder, and the run of the form that is open, refetched after any
   * change. Other forms are run when you open them, not before.
   */
  const refresh = useCallback(async (): Promise<void> => {
    const body = await getJson<ApiState>("/api/state");
    setState(body);
    const r = routeRef.current;
    const id = r.kind === "form" && body.forms.some((f) => f.id === r.formId) ? r.formId : null;
    // An answer can change any form's run, so the others are dropped, not kept stale.
    const res = id ? await getJson<FormResponse>(formPath(id, monthsRef.current)).catch(() => undefined) : undefined;
    setRuns(id ? { [id]: res } : {});
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Opening a form, or changing how old address proof may be, runs that form.
  const activeId = route.kind === "form" ? route.formId : null;
  useEffect(() => {
    if (status !== "ready" || !activeId) return;
    let alive = true;
    getJson<FormResponse>(formPath(activeId, months))
      .then((res) => {
        if (alive) setRuns((prev) => ({ ...prev, [activeId]: res }));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [activeId, months, status]);

  // Whether a model key is set, read again on every page change, since the
  // Settings page is where it changes.
  useEffect(() => {
    if (status !== "ready") return;
    let alive = true;
    getJson<LlmResponse>("/api/llm")
      .then((r) => {
        if (alive) setLlmConfigured(r.settings.configured);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [route.kind, status]);

  // --- answers --------------------------------------------------------------
  const answer = useCallback(
    async (formId: string, key: string, value: string, against?: string): Promise<string | null> => {
      try {
        await postJson(
          against ? "/api/resolve" : "/api/answer",
          against ? { formId, key, value, against } : { formId, key, value },
        );
        setChanges((n) => n + 1);
        await refresh();
        return null;
      } catch (e) {
        return messageOf(e);
      }
    },
    [refresh],
  );

  const undo = useCallback(async (): Promise<void> => {
    try {
      const res = await postJson<UndoResponse>("/api/undo", {});
      if (res.removed) {
        setChanges((n) => Math.max(0, n - 1));
        toast(`Undone: ${res.removed.label}`);
      } else {
        toast("Nothing is left to undo.", "info");
      }
      await refresh();
    } catch (e) {
      toast(messageOf(e), "error");
    }
  }, [refresh, toast]);

  // --- paragraph questions --------------------------------------------------
  /**
   * One card per requested paragraph. `slot` is what the reader asked for; the
   * server answers with `view.question`, its own wording.
   */
  const askEssay = useCallback(
    async (formId: string, slot: string, question?: string, allowModel?: boolean, key?: string): Promise<void> => {
      updateCard(setEssays, formId, slot, (c) => ({
        slot,
        question: c?.question ?? question ?? "",
        key: key ?? c?.key,
        view: undefined,
        loading: true,
        modelNote: Boolean(allowModel),
        error: undefined,
      }));
      try {
        const view = await postJson<EssayResponse>("/api/essay", {
          formId,
          ...(question ? { question } : {}),
          allowModel: allowModel ?? false,
        });
        updateCard(setEssays, formId, slot, (c) => ({
          slot,
          question: view.question,
          key: key ?? c?.key,
          view,
          loading: false,
          modelNote: false,
          error: undefined,
        }));
      } catch (e) {
        const error = messageOf(e);
        updateCard(setEssays, formId, slot, (c) => ({
          slot,
          question: c?.question ?? question ?? "",
          key: key ?? c?.key,
          view: undefined,
          loading: false,
          modelNote: false,
          error,
        }));
      }
    },
    [],
  );

  // --- the open form --------------------------------------------------------
  const activeForm = useMemo(
    () => (route.kind === "form" ? state?.forms.find((f) => f.id === route.formId) : undefined),
    [route, state],
  );

  const doFill = useCallback(async (): Promise<void> => {
    if (!activeForm) return;
    setFillBusy(true);
    setFillError(null);
    try {
      const r = await postJson<FillResponse>(`/api/fill/${encodeURIComponent(activeForm.id)}?months=${months}`, {});
      setFill((prev) => ({ ...prev, [activeForm.id]: r }));
      toast("Filled copy written. Nothing was sent.");
    } catch (e) {
      setFillError(messageOf(e));
    } finally {
      setFillBusy(false);
    }
  }, [activeForm, months, toast]);

  const fallbackKey = useMemo(() => state?.keys["context"] ?? "person.context", [state]);

  const openCounts = useMemo(() => {
    const map: Record<string, number | undefined> = {};
    for (const f of state?.forms ?? []) {
      map[f.id] = runs[f.id]?.run.askList.filter((r) => r.field.type !== "textarea").length;
    }
    return map;
  }, [state, runs]);

  const goOverview = (): void => {
    window.location.hash = "";
    setRoute({ kind: "overview" });
  };
  const goPage = (page: Page): void => {
    window.location.hash = `/${page}`;
    setRoute({ kind: page });
  };
  const goForm = (id: string): void => {
    window.location.hash = id;
    setRoute({ kind: "form", formId: id });
  };

  let body: ReactNode;
  if (status === "loading") {
    body = <Skeleton />;
  } else if (status === "down") {
    body = <ApiBanner onRetry={() => void load()} />;
  } else if (route.kind === "apply") {
    body = <ApplyPage key={`${applyUrl}#${epoch}`} initialUrl={applyUrl} onToast={toast} />;
  } else if (route.kind === "profile") {
    body = <ProfilePage key={epoch} onToast={toast} onChanged={() => void refresh().catch(() => undefined)} />;
  } else if (route.kind === "settings") {
    body = <SettingsPage key={epoch} onToast={toast} />;
  } else if (route.kind === "overview" && state) {
    body = (
      <Overview
        state={state}
        llmConfigured={llmConfigured}
        onUploaded={() => {
          void refresh().catch(() => undefined);
          toast("Document added.");
        }}
        onChanged={() => void refresh().catch(() => undefined)}
        onContextSaved={() => refresh()}
        onPage={goPage}
        onForm={goForm}
        onToast={toast}
      />
    );
  } else if (route.kind === "form" && state && activeForm) {
    body = runs[activeForm.id] ? (
      <FormView
        form={activeForm}
        res={runs[activeForm.id]!}
        months={months}
        onMonths={setMonths}
        onShow={setDrawer}
        onAnswer={answer}
        canUndo={changes > 0}
        onUndo={() => void undo()}
        essays={essays[activeForm.id] ?? []}
        onEssay={(card, allowModel) =>
          void askEssay(activeForm.id, card.slot, card.question || card.slot, allowModel, card.key)
        }
        hasModel={llmConfigured}
        answerFallbackKey={fallbackKey}
        onOpenInBrowser={() => {
          setApplyUrl(`/forms/${activeForm.id}.html`);
          goPage("apply");
        }}
        fillBusy={fillBusy}
        fill={fill[activeForm.id] ?? null}
        fillError={fillError}
        onFill={() => void doFill()}
      />
    ) : (
      <Skeleton />
    );
  } else {
    body = <Skeleton />;
  }

  const title =
    route.kind === "form"
      ? (activeForm?.title ?? route.formId)
      : route.kind === "overview"
        ? "Your folder"
        : PAGE_TITLES[route.kind];

  return (
    <div className="shell">
      <Sidebar
        forms={state?.forms ?? []}
        openCounts={openCounts}
        activeFormId={route.kind === "form" ? route.formId : null}
        activePage={route.kind}
        onPage={goPage}
        counters={state ? { documents: state.counters.documents, answers: state.answers } : null}
        serverUp={status === "ready"}
        onOverview={goOverview}
        onForm={goForm}
      />
      <div className="main">
        <TopBar
          title={title}
          readAt={state?.readAt}
          busy={fillBusy}
          onRefresh={() => {
            if (status === "down") {
              void load();
              return;
            }
            setEpoch((n) => n + 1);
            void refresh().catch(() => undefined);
          }}
        />
        <main className="content">{body}</main>
      </div>
      <ProvenanceDrawer result={drawer} onClose={() => setDrawer(null)} />
      <Toasts items={toasts} />
    </div>
  );
}

function formPath(id: string, months: number): string {
  return `/api/form/${encodeURIComponent(id)}?months=${months}`;
}

type EssayStore = Record<string, EssayCardState[]>;

function updateCard(
  setEssays: (fn: (prev: EssayStore) => EssayStore) => void,
  formId: string,
  slot: string,
  fix: (c: EssayCardState | undefined) => EssayCardState,
): void {
  setEssays((prev) => {
    const list = [...(prev[formId] ?? [])];
    const idx = list.findIndex((c) => c.slot === slot);
    const made = fix(idx >= 0 ? list[idx] : undefined);
    if (idx >= 0) list[idx] = made;
    else list.push(made);
    return { ...prev, [formId]: list };
  });
}
