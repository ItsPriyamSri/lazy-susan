import { Icon } from "./Icons";

export type ToastTone = "ok" | "info" | "error";

export interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
}

/** One line at the bottom right. Only good news gets a check mark. */
export function Toasts(props: { items: ToastItem[] }): JSX.Element {
  return (
    <ul className="toasts" aria-live="polite">
      {props.items.map((t) => (
        <li key={t.id} className={`toast${t.tone === "error" ? " toast-error" : ""}`} role={t.tone === "error" ? "alert" : undefined}>
          {t.tone === "ok" && <Icon name="check" />}
          {t.tone === "error" && <Icon name="warning" />}
          <span>{t.text}</span>
        </li>
      ))}
    </ul>
  );
}
