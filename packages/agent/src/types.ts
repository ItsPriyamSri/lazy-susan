/**
 * What the agent sees on a page, and what it did there.
 *
 * Every word here ends up on the dashboard, so the reasons are sentences a
 * person can act on, not codes.
 */

export type FieldKind =
  | "text"
  | "email"
  | "tel"
  | "number"
  | "date"
  | "textarea"
  | "select"
  | "radio"
  | "checkbox"
  | "checkboxes"
  | "combobox"
  | "file"
  | "password"
  | "otp";

/** Things the agent never fills, whoever asks. */
export type Danger = "declaration" | "password" | "otp" | "payment" | "signature" | "captcha";

export interface Field {
  /** Unique within one snapshot, e.g. "f12". */
  id: string;
  /** Index into the page's frames at snapshot time. */
  frame: number;
  kind: FieldKind;
  /** The words a person reads next to the box, as the page wrote them. */
  label: string;
  /** The heading or fieldset the box sits under, if any. */
  section?: string;
  /** Placeholder or help text. */
  hint?: string;
  required: boolean;
  /** Choices for a select, radio group or checkbox group, as the page shows them. */
  options?: string[];
  /** What is in the box now. */
  value: string;
  /** For a date typed as text: the pattern the page asks for, e.g. "DD/MM/YYYY". */
  format?: string;
  maxLength?: number;
  /** A box that only takes a value from its own picker. */
  readonly?: boolean;
  danger?: Danger;
}

export type ButtonRole = "next" | "submit" | "back" | "other";

export interface Button {
  id: string;
  frame: number;
  text: string;
  role: ButtonRole;
}

export interface Blocker {
  kind: "captcha";
  text: string;
}

export interface Snapshot {
  url: string;
  title: string;
  fields: Field[];
  buttons: Button[];
  blockers: Blocker[];
  /** Validation messages the page is showing, e.g. after a failed Next. */
  errors: string[];
}

/** Where a value came from. */
export type Via = "memory" | "rules" | "answers" | "model" | "documents";

export type Action = "fill" | "ask" | "stop" | "skip";

export interface Decision {
  fieldId: string;
  action: Action;
  value?: string;
  key?: string;
  via?: Via;
  /** One sentence for the dashboard. */
  reason: string;
  /** A note when the value is right in substance but chosen, e.g. an option picked for your degree. */
  check?: string;
  /** A drafted answer the person approves before it is typed. */
  draft?: string;
  /** A value the agent suspects but will not type without a yes. */
  suggestion?: string;
}

export type FieldStatus = "filled" | "needs-you" | "your-turn" | "skipped" | "failed" | "already";

export interface FieldReport {
  id: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  section?: string;
  options?: string[];
  status: FieldStatus;
  value?: string;
  key?: string;
  via?: Via;
  reason: string;
  check?: string;
  draft?: string;
  suggestion?: string;
}

export interface PageReport {
  index: number;
  url: string;
  title: string;
  fields: FieldReport[];
  blockers: Blocker[];
  errors: string[];
  next?: string;
  submit?: string;
}

export type RunStatus = "working" | "needs-you" | "ready-to-submit" | "done" | "error";

export interface RunState {
  id: string;
  startUrl: string;
  status: RunStatus;
  /** One sentence on where things stand. */
  message: string;
  pages: PageReport[];
}
