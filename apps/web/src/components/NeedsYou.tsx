export interface NeedItem {
  id: string;
  label: string;
  reason: string;
  /** What the button says, verb first. */
  action: string;
  onAction: () => void;
}

/**
 * What waits on you, in one amber panel: values to check on the Profile page,
 * or a form the agent stopped on. Each line says why and takes you there.
 */
export function NeedsYou(props: { items: NeedItem[] }): JSX.Element {
  const hasItems = props.items.length > 0;

  return (
    <section className={`card needs${hasItems ? "" : " needs-empty"}`} aria-label="Needs you">
      <header className="needs-head">
        <div>
          <h3 className="needs-title">Needs you</h3>
          <p className="needs-sub">{hasItems ? `${props.items.length} to look at.` : "Nothing needs you right now."}</p>
        </div>
      </header>

      {hasItems && (
        <ul className="needs-list">
          {props.items.map((it) => (
            <li key={it.id} className="need-row need-row-link">
              <div className="need-text">
                <span className="need-label">{it.label}</span>
                <p className="need-reason">{it.reason}</p>
              </div>
              <button type="button" className="btn btn-amber" onClick={it.onAction}>
                {it.action}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
