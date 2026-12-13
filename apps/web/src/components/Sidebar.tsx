import { plural } from "../lib/util";
import { Icon, type IconName } from "./Icons";

/**
 * The left rail. Brand, the pages, the practice forms, and one line at the
 * bottom about what is on this machine. 232px fixed; a top bar under 900px.
 */
export function Sidebar(props: {
  forms: { id: string; title: string; kind: string; fields: number }[];
  openCounts: Record<string, number | undefined>;
  activeFormId: string | null;
  activePage: string;
  onPage: (page: "apply" | "profile" | "settings") => void;
  counters: { documents: number; answers: number } | null;
  serverUp: boolean;
  onOverview: () => void;
  onForm: (id: string) => void;
}): JSX.Element {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <circle cx="8" cy="8" r="6" />
            <circle cx="8" cy="8" r="1.6" />
            <path d="M3 11h10M3 5h10" />
          </svg>
        </div>
        <div>
          <div className="brand-name">Lazy Susan</div>
          <div className="brand-sub">Fills forms from your documents. Never guesses.</div>
        </div>
      </div>

      <nav className="nav" aria-label="Sections">
        <button
          type="button"
          className={`nav-item${props.activePage === "overview" ? " active" : ""}`}
          aria-current={props.activePage === "overview" ? "page" : undefined}
          onClick={props.onOverview}
        >
          {navIcon("box")}
          <span>Overview</span>
        </button>
        {(
          [
            ["apply", "globe", "Fill a form"],
            ["profile", "check", "Profile"],
            ["settings", "pen", "Settings"],
          ] as const
        ).map(([page, icon, label]) => (
          <button
            type="button"
            key={page}
            className={`nav-item${props.activePage === page ? " active" : ""}`}
            aria-current={props.activePage === page ? "page" : undefined}
            onClick={() => props.onPage(page)}
          >
            {navIcon(icon)}
            <span>{label}</span>
          </button>
        ))}

        <div className="nav-section-title">Practice forms</div>
        {props.forms.map((f) => (
          <button
            type="button"
            key={f.id}
            className={`nav-item${props.activeFormId === f.id ? " active" : ""}`}
            aria-current={props.activeFormId === f.id ? "page" : undefined}
            onClick={() => props.onForm(f.id)}
          >
            {navIcon("file")}
            <span className="nav-item-label">{f.title}</span>
            {props.openCounts[f.id] !== undefined && (props.openCounts[f.id] ?? 0) > 0 && (
              <span className="nav-badge" title={`${props.openCounts[f.id]} boxes need you`}>
                {props.openCounts[f.id]}
              </span>
            )}
          </button>
        ))}
        {props.forms.length === 0 && <div className="nav-item nav-item-empty">No practice forms</div>}
      </nav>

      <div className="sidebar-foot">
        <span className={`dot${props.serverUp ? " dot-ok" : " dot-bad"}`} aria-hidden="true" />
        <span className="foot-text">
          {props.counters
            ? `${plural(props.counters.documents, "document", "documents")} · ${plural(props.counters.answers, "answer", "answers")}`
            : props.serverUp
              ? "Loading…"
              : "Not running"}
        </span>
      </div>
    </aside>
  );
}

function navIcon(name: IconName): JSX.Element {
  return <Icon name={name} />;
}
