import type { Frame, Page } from "playwright-core";
import type { Blocker, Button, ButtonRole, Field, Snapshot } from "./types.js";

/** The attribute the agent puts on every control it reads, so it never guesses a selector twice. */
export const ATTR = "data-lsa";

interface RawField extends Omit<Field, "frame"> {
  /** Distance from the top of the frame's document, to put iframe boxes in reading order. */
  y?: number;
}
interface RawButton {
  id: string;
  text: string;
  type: string;
}
interface FrameRead {
  fields: RawField[];
  buttons: RawButton[];
  blockers: Blocker[];
  errors: string[];
  title: string;
  next: number;
}

/**
 * Runs inside the page. Self-contained on purpose: it is serialised and sent
 * to the browser, so it may not call anything defined outside it.
 *
 * It reads a form the way a person does: the words beside a box, the heading
 * above it, the choices it offers. It walks open shadow roots, keeps only what
 * is on screen, and marks each control with a handle for the executor.
 */
function readFrame(opts: { attr: string; start: number }): FrameRead {
  const ATTR = opts.attr;
  let n = opts.start;
  const fields: RawField[] = [];
  const buttons: RawButton[] = [];
  const blockers: Blocker[] = [];
  const errors: string[] = [];

  const clean = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();
  const stripReq = (s: string): string =>
    clean(s)
      .replace(/\s*\(?\b(required|mandatory|optional)\b\)?\s*$/i, "")
      .replace(/[\s*:]+$/, "")
      .replace(/^[\s*]+/, "")
      .trim();
  const starred = (s: string): boolean => /\*/.test(s);
  const humanise = (s: string): string =>
    s
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-.[\]]+/g, " ")
      .trim();

  const SKIP_TEXT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OPTION", "SELECT", "TEXTAREA", "BUTTON"]);

  /** Text a person reads in a node, without the choices of a select inside it. */
  function textOf(node: Node): string {
    let out = "";
    const visit = (nd: Node): void => {
      if (nd.nodeType === Node.TEXT_NODE) {
        out += ` ${nd.textContent ?? ""}`;
        return;
      }
      if (nd.nodeType !== Node.ELEMENT_NODE) return;
      const el = nd as Element;
      if (SKIP_TEXT.has(el.tagName)) return;
      if (el.tagName === "INPUT") return;
      for (const c of Array.from(el.childNodes)) visit(c);
    };
    visit(node);
    return clean(out);
  }

  function visible(el: Element): boolean {
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  /**
   * A text box a person could actually see: not see-through, not shrunk to a
   * dot, not pushed off the page. A form that hides boxes from people should
   * not get answers from the agent.
   */
  function honest(el: Element): boolean {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0) return false;
    let opacity = 1;
    for (let n: Element | null = el; n; n = n.parentElement) {
      opacity *= Number(getComputedStyle(n).opacity || "1");
      if (opacity < 0.1) return false;
    }
    const st = getComputedStyle(el);
    if (st.clipPath && st.clipPath !== "none" && /inset\(\s*(50%|100%)/.test(st.clipPath)) return false;
    return true;
  }

  /** A styled radio or checkbox hides its input and shows its label. */
  function shown(el: Element): boolean {
    if (visible(el)) return true;
    const labels = (el as HTMLInputElement).labels;
    if (labels && Array.from(labels).some(visible)) return true;
    const st = getComputedStyle(el);
    // Hidden by opacity or clipping, but still taking part in the layout.
    return st.display !== "none" && st.visibility !== "hidden" && !!el.parentElement && visible(el.parentElement);
  }

  // Every element in document order, including inside open shadow roots.
  const all: Element[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    for (const el of Array.from(root.querySelectorAll("*"))) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);

  const byId = (el: Element, id: string): Element | null => {
    const root = el.getRootNode() as Document | ShadowRoot;
    return (root.getElementById ? root.getElementById(id) : null) ?? document.getElementById(id);
  };

  const headings = all.filter(
    (el) => /^H[1-4]$/.test(el.tagName) || el.getAttribute("role") === "heading",
  );

  function sectionOf(el: Element, label?: string): string | undefined {
    const fs = el.closest("fieldset");
    const legend = fs?.querySelector(":scope > legend");
    const lt = legend ? stripReq(legend.textContent ?? "") : "";
    if (lt && lt !== label) return lt;
    let found: string | undefined;
    for (const h of headings) {
      if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) {
        const t = stripReq(h.textContent ?? "");
        if (t) found = t;
      } else break;
    }
    return found;
  }

  const CONTROLS = 'input:not([type="hidden"]), select, textarea, [role="combobox"], [role="radio"], [role="checkbox"]';

  /**
   * The last bit of text before `el` inside `container`, which is where a label
   * sits. Text that belongs to an earlier box (its own label, or anything
   * before it) is not this box's label.
   */
  function textBefore(container: Element, el: Element): string {
    let boundary: Element | null = null;
    for (const c of Array.from(container.querySelectorAll(CONTROLS))) {
      if (c === el || c.contains(el) || el.contains(c)) continue;
      if (c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) boundary = c;
    }
    const tw = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let last = "";
    let node: Node | null;
    while ((node = tw.nextNode())) {
      if (!(node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      if (boundary && !(boundary.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest("option, select, script, style, button, textarea")) continue;
      const lab = parent.closest("label");
      if (lab && lab.htmlFor && lab.htmlFor !== (el as HTMLElement).id) continue;
      if (boundary && lab && lab.contains(boundary)) continue;
      const t = clean(node.textContent);
      if (t) last = t;
    }
    return last;
  }

  function rawLabel(el: Element): { text: string; raw: string } {
    const ids = el.getAttribute("aria-labelledby");
    if (ids) {
      const raw = ids
        .split(/\s+/)
        .map((id) => byId(el, id))
        .filter((x): x is Element => !!x)
        .map(textOf)
        .join(" ");
      if (clean(raw)) return { text: stripReq(raw), raw };
    }
    const aria = el.getAttribute("aria-label");
    if (clean(aria)) return { text: stripReq(aria!), raw: aria! };
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) {
      const raw = Array.from(labels).map(textOf).join(" ");
      if (clean(raw)) return { text: stripReq(raw), raw };
    }
    let c = el.parentElement;
    for (let depth = 0; c && depth < 4; depth++, c = c.parentElement) {
      const raw = textBefore(c, el);
      if (raw) return { text: stripReq(raw), raw };
    }
    const fallback =
      el.getAttribute("placeholder") || el.getAttribute("title") || humanise(el.getAttribute("name") || el.id || "");
    return { text: stripReq(fallback), raw: fallback };
  }

  /** The label of one choice in a radio or checkbox group. */
  function choiceLabel(el: Element): string {
    const aria = el.getAttribute("aria-label");
    if (clean(aria)) return clean(aria);
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) return stripReq(Array.from(labels).map(textOf).join(" "));
    const next = el.nextSibling;
    if (next && clean(next.textContent)) return stripReq(next.textContent ?? "");
    if (el.getAttribute("role")) return stripReq(textOf(el));
    return clean((el as HTMLInputElement).value);
  }

  /** The question a group of choices answers: its legend, its radiogroup label, or the text above it. */
  function groupLabel(first: Element): { text: string; raw: string } {
    const rg = first.closest('[role="radiogroup"], [role="group"]');
    if (rg) {
      const l = rawLabel(rg);
      if (l.text && l.text !== choiceLabel(first)) return l;
    }
    const fs = first.closest("fieldset");
    const legend = fs?.querySelector(":scope > legend");
    if (legend && clean(legend.textContent)) return { text: stripReq(legend.textContent ?? ""), raw: legend.textContent ?? "" };
    const own = choiceLabel(first);
    let c = first.parentElement;
    for (let depth = 0; c && depth < 5; depth++, c = c.parentElement) {
      const raw = textBefore(c, first);
      if (raw && stripReq(raw) !== own) return { text: stripReq(raw), raw };
    }
    const name = first.getAttribute("name") ?? "";
    return { text: humanise(name), raw: name };
  }

  const DECLARE = /\b(i|we)\s+(hereby\s+)?(declare|certify|confirm|affirm|undertake|agree|accept|consent|acknowledge)|\bdeclaration\b|\bundertaking\b|terms (and|&) conditions|terms of (use|service)|\b(accept|agree to|consent to)\b.{0,40}\b(terms|policy|conditions|declaration)\b|privacy policy|i have read/i;
  const OTP = /\botp\b|one[\s-]?time (pass|code)|verification code|security code sent/i;
  const PAY = /card number|\bcvv\b|\bcvc\b|name on card|card expiry|upi pin/i;
  const SIGN = /\bsignature\b|sign here|e-?sign/i;
  const CAPTCHA_LABEL = /captcha|characters (shown|in the image)|type the (text|code) (shown|in the image)|security check/i;

  function datePattern(el: Element): string | undefined {
    const ph = `${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("data-format") ?? ""}`;
    const m = /\b(dd|mm|yyyy|yy)([\/\-. ])(dd|mm|yyyy|yy|mmm)\2(dd|mm|yyyy|yy)\b/i.exec(ph);
    return m ? m[0].toUpperCase() : undefined;
  }

  const yOf = (el: Element): number => {
    const target = visible(el) ? el : ((el as HTMLInputElement).labels?.[0] ?? el.parentElement ?? el);
    return Math.round(target.getBoundingClientRect().top + window.scrollY);
  };

  function push(el: Element, f: Omit<RawField, "id">): void {
    const id = `f${n++}`;
    el.setAttribute(ATTR, id);
    fields.push({ id, ...f, section: sectionOf(el, f.label), y: yOf(el) });
  }

  const doneGroups = new Set<string>();

  for (const el of all) {
    const tag = el.tagName;
    const role = el.getAttribute("role") ?? "";

    const isInput = tag === "INPUT";
    const isCombo =
      role === "combobox" ||
      (isInput && /^(list|both)$/.test(el.getAttribute("aria-autocomplete") ?? "")) ||
      (isInput && !!el.getAttribute("list")) ||
      (!isInput && el.getAttribute("aria-haspopup") === "listbox");

    // Buttons, so the agent knows what Next and Submit look like on this page.
    if (
      !isCombo &&
      (tag === "BUTTON" ||
      (tag === "INPUT" && /^(submit|button|image)$/i.test((el as HTMLInputElement).type)) ||
      role === "button")
    ) {
      if (!visible(el) || (el as HTMLButtonElement).disabled) continue;
      const text = clean(
        tag === "INPUT"
          ? (el as HTMLInputElement).value || el.getAttribute("aria-label")
          : (el as HTMLElement).innerText || el.getAttribute("aria-label") || el.getAttribute("title"),
      );
      if (!text) continue;
      const id = `b${n++}`;
      el.setAttribute(ATTR, id);
      buttons.push({ id, text, type: (el as HTMLButtonElement).type ?? "" });
      continue;
    }

    // A captcha is a stop sign, wherever it sits.
    if (
      (tag === "IFRAME" && /recaptcha|hcaptcha|turnstile|challenges\.cloudflare|arkoselabs|funcaptcha|captcha/i.test((el as HTMLIFrameElement).src)) ||
      el.matches(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]")
    ) {
      if (!blockers.length) blockers.push({ kind: "captcha", text: "The page has a captcha." });
      continue;
    }

    if (!(tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || isCombo || role === "radio" || role === "checkbox"))
      continue;
    if ((el as HTMLInputElement).disabled || el.getAttribute("aria-disabled") === "true") continue;

    const type = isInput ? ((el as HTMLInputElement).type || "text").toLowerCase() : "";
    if (/^(hidden|submit|button|reset|image)$/.test(type)) continue;

    // Radio and checkbox groups: one question, several choices.
    if (type === "radio" || role === "radio" || ((type === "checkbox" || role === "checkbox") && el.getAttribute("name"))) {
      const isRadio = type === "radio" || role === "radio";
      const name = el.getAttribute("name") ?? "";
      const rg = el.closest('[role="radiogroup"]');
      const groupKey = `${isRadio ? "r" : "c"}:${name || (rg ? `rg${all.indexOf(rg)}` : `solo${all.indexOf(el)}`)}`;
      if (doneGroups.has(groupKey)) continue;
      const scope = el.closest("form") ?? (el.getRootNode() as Document | ShadowRoot);
      const members = (
        name
          ? Array.from(scope.querySelectorAll(`input[name="${CSS.escape(name)}"]`))
          : rg
            ? Array.from(rg.querySelectorAll('[role="radio"], input[type="radio"]'))
            : [el]
      ).filter(shown);
      if (!members.length) continue;
      doneGroups.add(groupKey);

      if (!isRadio && members.length === 1) {
        // A lone named checkbox is a yes/no box; handled below as a single checkbox.
      } else {
        const id = `f${n++}`;
        const options: string[] = [];
        let value = "";
        members.forEach((m, i) => {
          m.setAttribute(ATTR, `${id}:${i}`);
          const label = choiceLabel(m);
          options.push(label);
          const on = (m as HTMLInputElement).checked || m.getAttribute("aria-checked") === "true";
          if (on) value = value ? `${value}, ${label}` : label;
        });
        const gl = groupLabel(members[0]!);
        const required =
          members.some((m) => (m as HTMLInputElement).required || m.getAttribute("aria-required") === "true") ||
          (rg?.getAttribute("aria-required") === "true") ||
          starred(gl.raw);
        // "Do you accept the terms? ○ Yes ○ No" is as much a declaration as a
        // tick box, so the question and every choice are checked.
        const danger = DECLARE.test(gl.text) || options.some((o) => DECLARE.test(o)) ? ("declaration" as const) : undefined;
        fields.push({
          id,
          kind: isRadio ? "radio" : "checkboxes",
          label: gl.text,
          section: sectionOf(members[0]!, gl.text),
          y: yOf(members[0]!),
          required,
          options,
          value,
          ...(danger ? { danger } : {}),
        });
        continue;
      }
    }

    if (!shown(el)) continue;
    if (type !== "checkbox" && role !== "checkbox" && type !== "file" && !honest(el)) continue;
    const { text: label, raw } = rawLabel(el);
    const required =
      (el as HTMLInputElement).required || el.getAttribute("aria-required") === "true" || starred(raw);
    const section = sectionOf(el);
    const hint = clean(el.getAttribute("placeholder")) || undefined;
    const readonly = (el as HTMLInputElement).readOnly || el.getAttribute("aria-readonly") === "true";
    const auto = (el.getAttribute("autocomplete") ?? "").toLowerCase();

    if (type === "checkbox" || role === "checkbox") {
      const own = choiceLabel(el) || label;
      push(el, {
        kind: "checkbox",
        label: own,
        section,
        required,
        value: (el as HTMLInputElement).checked || el.getAttribute("aria-checked") === "true" ? "checked" : "",
        ...(DECLARE.test(own) ? { danger: "declaration" as const } : {}),
      });
      continue;
    }

    if (tag === "SELECT") {
      const sel = el as HTMLSelectElement;
      const options = Array.from(sel.options)
        .filter((o) => !(o.value === "" && /^(-+|select|choose|please|--)/i.test(clean(o.textContent))) && clean(o.textContent))
        .map((o) => clean(o.textContent));
      const chosen = sel.selectedOptions[0];
      const value = chosen && chosen.value !== "" ? clean(chosen.textContent) : "";
      push(el, { kind: "select", label, section, required, options, value });
      continue;
    }

    if (isCombo) {
      // ARIA 1.1 puts role=combobox on a wrapper around the real input; read the input.
      if (!isInput && el.querySelector("input")) continue;
      const listId = el.getAttribute("list");
      const options = listId
        ? Array.from(byId(el, listId)?.querySelectorAll("option") ?? []).map((o) => clean((o as HTMLOptionElement).value || o.textContent))
        : undefined;
      const value = isInput ? (el as HTMLInputElement).value : textOf(el);
      push(el, { kind: "combobox", label, section, hint, required, value: clean(value), ...(options?.length ? { options } : {}) });
      continue;
    }

    if (tag === "TEXTAREA") {
      const ta = el as HTMLTextAreaElement;
      push(el, {
        kind: "textarea",
        label,
        section,
        hint,
        required,
        value: ta.value,
        ...(ta.maxLength > 0 ? { maxLength: ta.maxLength } : {}),
        ...(SIGN.test(label) ? { danger: "signature" as const } : {}),
      });
      continue;
    }

    // Plain inputs.
    const input = el as HTMLInputElement;
    let kind: Field["kind"] = "text";
    if (type === "email") kind = "email";
    else if (type === "tel") kind = "tel";
    else if (type === "number") kind = "number";
    else if (type === "date") kind = "date";
    else if (type === "file") kind = "file";
    else if (type === "password") kind = "password";
    const format = type === "date" ? "YYYY-MM-DD" : datePattern(el);
    if (format && kind === "text") kind = "date";

    let danger: Field["danger"];
    if (type === "password") danger = "password";
    else if (auto === "one-time-code" || OTP.test(label)) {
      danger = "otp";
      kind = "otp";
    } else if (auto.startsWith("cc-") || PAY.test(label)) danger = "payment";
    else if (CAPTCHA_LABEL.test(label)) {
      danger = "captcha";
      if (!blockers.length) blockers.push({ kind: "captcha", text: `The page asks you to type a captcha ("${label}").` });
    } else if (SIGN.test(label) && kind !== "file") danger = "signature";

    push(el, {
      kind,
      label,
      section,
      hint,
      required,
      value: kind === "file" ? (input.files?.length ? Array.from(input.files).map((f) => f.name).join(", ") : "") : input.value,
      ...(format ? { format } : {}),
      ...(input.maxLength > 0 ? { maxLength: input.maxLength } : {}),
      ...(readonly ? { readonly } : {}),
      ...(danger ? { danger } : {}),
    });
  }

  // What the page is complaining about, if anything.
  for (const el of all) {
    if (!visible(el)) continue;
    const isMsg =
      el.getAttribute("role") === "alert" ||
      el.getAttribute("aria-live") === "assertive" ||
      /(^|\s)(error|invalid-feedback|field-error|error-message|form-error|help-block-error)(\s|$)/i.test(el.getAttribute("class") ?? "");
    if (!isMsg) continue;
    const t = clean(textOf(el));
    if (t && t.length < 300 && !errors.includes(t)) errors.push(t);
  }

  return { fields, buttons, blockers, errors, title: document.title, next: n };
}

const NEXT = /^(next|continue|proceed|save (and|&) (next|continue|proceed)|save (and|&) go to next|next (step|page|section)|go to next|›|»|→)\b/i;
const BACK = /^(back|previous|prev|‹|«|←)\b/i;
const SUBMIT =
  /\b(submit|apply|send|finish|finali[sz]e|complete( (application|registration))?|register|sign up|confirm|pay|payment|place order|book|i agree|accept|done)\b/i;

/** Next goes forward, Submit is the person's. A button that does both is treated as Submit. */
export function classifyButton(text: string): ButtonRole {
  const t = text.replace(/\s+/g, " ").trim();
  if (SUBMIT.test(t) && !/^(save (and|&) )?(next|continue)\b/i.test(t)) return "submit";
  if (/proceed to (pay|payment)|continue to (pay|payment)/i.test(t)) return "submit";
  if (NEXT.test(t)) return "next";
  if (BACK.test(t)) return "back";
  return "other";
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** A frame with the page's own origin, or one with no address of its own. */
function sameSite(frame: Frame, top: string): boolean {
  const url = frame.url();
  if (!url || url === "about:blank" || url.startsWith("about:srcdoc")) return true;
  return originOf(url) === top;
}

/** Frames worth reading: the page and its same-purpose iframes, never a captcha's. */
function readable(frame: Frame): boolean {
  const url = frame.url();
  if (!url || url === "about:blank") return frame.parentFrame() === null;
  return !/recaptcha|hcaptcha|turnstile|challenges\.cloudflare|arkoselabs|funcaptcha/i.test(url);
}

/** Reads every frame of the page into one snapshot. */
export async function snapshot(page: Page): Promise<{ snap: Snapshot; frames: Frame[] }> {
  const frames = page.frames();
  const top = originOf(page.url());
  const placed: { field: Field; y: number; order: number }[] = [];
  const buttons: Button[] = [];
  const blockers: Blocker[] = [];
  const errors: string[] = [];
  let start = 0;
  let title = "";

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]!;
    if (!readable(frame)) {
      if (!blockers.length) blockers.push({ kind: "captcha", text: "The page has a captcha." });
      continue;
    }
    // Another site's frame inside the page (an ad, a widget) is not the form
    // you asked to fill, so nothing of yours is typed into it.
    if (i > 0 && !sameSite(frame, top)) continue;
    let read: FrameRead;
    try {
      read = await frame.evaluate(readFrame, { attr: ATTR, start });
    } catch (err) {
      if (process.env.LS_DEBUG) console.error("snapshot", i, err);
      continue; // A frame that navigated away mid-read, or a sandboxed one.
    }
    start = read.next;
    if (i === 0) title = read.title;
    let offset = 0;
    if (i > 0) {
      const box = await (await frame.frameElement().catch(() => null))?.boundingBox().catch(() => null);
      const scroll = await frames[0]!.evaluate(() => window.scrollY).catch(() => 0);
      offset = (box?.y ?? 0) + scroll;
    }
    for (const { y, ...f } of read.fields) placed.push({ field: { ...f, frame: i }, y: (y ?? 0) + offset, order: placed.length });
    for (const b of read.buttons) buttons.push({ id: b.id, frame: i, text: b.text, role: classifyButton(b.text) });
    for (const b of read.blockers) if (!blockers.length) blockers.push(b);
    for (const e of read.errors) if (!errors.includes(e)) errors.push(e);
  }

  // Reading order: top to bottom, and the page's own order for boxes on one line.
  const fields = placed
    .sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.order - b.order : a.y - b.y))
    .map((p) => p.field);
  return { snap: { url: page.url(), title, fields, buttons, blockers, errors }, frames };
}

/** A fingerprint of what the page asks, to tell whether Next actually moved on. */
export function fingerprint(snap: Snapshot): string {
  return `${snap.url}\u0001${snap.fields.map((f) => `${f.kind}:${f.label}`).join("|")}`;
}
