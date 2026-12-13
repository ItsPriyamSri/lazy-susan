import { Icon } from "./Icons";

/**
 * The 48px top bar. It names where you are and reloads what the page shows.
 * Under 900px it becomes the whole navigation surface.
 */
export function TopBar(props: {
  title: string;
  readAt?: string | undefined;
  busy?: boolean | undefined;
  onRefresh: () => void;
}): JSX.Element {
  return (
    <header className="topbar">
      <div className="topbar-title">{props.title}</div>
      <div className="topbar-right">
        <button
          type="button"
          className="btn btn-quiet topbar-refresh"
          onClick={props.onRefresh}
          disabled={props.busy}
          title={props.readAt ? `Documents last read at ${timeOf(props.readAt)}` : undefined}
        >
          <Icon name="refresh" />
          Refresh
        </button>
      </div>
    </header>
  );
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
