import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "./Icons";

/**
 * A panel that slides over the content. It takes focus when it opens, gives it
 * back when it closes, closes with Esc, and announces itself as a modal dialog.
 */
export function Drawer(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}): JSX.Element {
  const panel = useRef<HTMLElement>(null);
  // The latest onClose, so the key listener is bound once and never goes stale.
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      before?.focus();
    };
  }, []);

  return (
    <>
      <div className="drawer-scrim" onClick={props.onClose} aria-hidden="true" />
      <aside ref={panel} className="drawer" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1}>
        <header className="drawer-head">
          <h2 className="drawer-title">{props.title}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={props.onClose}
            aria-label={`Close ${props.title}`}
          >
            <Icon name="x" />
          </button>
        </header>
        <div className="drawer-body">{props.children}</div>
      </aside>
    </>
  );
}
