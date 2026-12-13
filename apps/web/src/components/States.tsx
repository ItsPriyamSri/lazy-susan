import { Icon } from "./Icons";

/** Loading and server-down, beside whatever else the panel shows. */

export function Skeleton(): JSX.Element {
  return (
    <div className="states" aria-busy="true" aria-label="Loading">
      <div className="stat-row skeleton-row">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="skel stat-skel" />
        ))}
      </div>
      <div className="skel block-skel" />
      <div className="skel block-skel" />
      <div className="skel tall-skel" />
    </div>
  );
}

export function ApiBanner(props: { onRetry: () => void }): JSX.Element {
  return (
    <div className="card banner" role="alert">
      <div className="banner-row">
        <span className="dot dot-bad" aria-hidden="true" />
        <h3 className="section-title">Can't reach Lazy Susan on this machine.</h3>
      </div>
      <p className="banner-text">Start it with:</p>
      <code className="banner-code mono">pnpm start</code>
      <div>
        <button type="button" className="btn btn-primary" onClick={props.onRetry}>
          <Icon name="refresh" />
          Try again
        </button>
      </div>
    </div>
  );
}
