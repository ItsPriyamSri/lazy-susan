import type { Frame, Locator } from "playwright-core";
import { normaliseLabel } from "./rules.js";
import { ATTR } from "./snapshot.js";
import type { Decision, Field } from "./types.js";

export interface Applied {
  ok: boolean;
  /** What the page shows after the agent typed, read back from the page. */
  shown?: string;
  /** Why it did not stick, in words a person can act on. */
  reason?: string;
}

const same = (a: string, b: string) => normaliseLabel(a) === normaliseLabel(b);
const digits = (s: string) => s.replace(/\D/g, "");

function at(frame: Frame, handle: string): Locator {
  return frame.locator(`[${ATTR}="${handle}"]`).first();
}

async function blur(loc: Locator): Promise<void> {
  await loc.evaluate((el) => {
    el.dispatchEvent(new Event("change", { bubbles: true }));
    (el as HTMLElement).blur();
  });
}

/** Text boxes: type, then read back what the page kept. */
async function typeText(loc: Locator, value: string): Promise<Applied> {
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.fill(value, { timeout: 5000 });
  await blur(loc);
  let shown = await loc.inputValue();
  if (shown === value) return { ok: true, shown };

  // Some pages only react to real key presses (input masks, React-controlled boxes).
  await loc.fill("");
  await loc.pressSequentially(value, { delay: 15 });
  await blur(loc);
  shown = await loc.inputValue();
  if (shown === value || same(shown, value)) return { ok: true, shown };
  // A mask that adds its own spaces or dashes kept the same number.
  if (digits(value).length >= 6 && digits(shown) === digits(value)) return { ok: true, shown };
  return { ok: false, shown, reason: shown ? `The page changed it to "${shown}".` : "The page did not keep what I typed." };
}

async function pickSelect(loc: Locator, value: string): Promise<Applied> {
  await loc.selectOption({ label: value }, { timeout: 5000 }).catch(async () => {
    // Labels with odd spacing: fall back to the option whose text matches once tidied.
    const match = await loc.evaluate(
      (el, want) =>
        Array.from((el as HTMLSelectElement).options).find(
          (o) => o.textContent?.replace(/\s+/g, " ").trim().toLowerCase() === want.toLowerCase(),
        )?.value,
      value,
    );
    if (match !== undefined) await loc.selectOption(match);
  });
  await blur(loc);
  const shown = await loc.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent?.replace(/\s+/g, " ").trim() ?? "");
  return same(shown, value) ? { ok: true, shown } : { ok: false, shown, reason: `"${value}" did not stay selected.` };
}

async function isOn(loc: Locator): Promise<boolean> {
  return loc.evaluate(
    (el) => (el as HTMLInputElement).checked === true || el.getAttribute("aria-checked") === "true",
  );
}

/** Styled radios hide the real input; clicking its label is what a person does. */
async function press(loc: Locator): Promise<void> {
  try {
    await loc.check({ timeout: 2000 });
  } catch {
    await loc.evaluate((el) => {
      const label = (el as HTMLInputElement).labels?.[0];
      (label ?? (el as HTMLElement)).click();
    });
  }
}

async function pickRadio(frame: Frame, field: Field, value: string): Promise<Applied> {
  const i = (field.options ?? []).findIndex((o) => same(o, value));
  if (i < 0) return { ok: false, reason: `"${value}" is not one of the choices.` };
  const loc = at(frame, `${field.id}:${i}`);
  await press(loc);
  return (await isOn(loc)) ? { ok: true, shown: field.options![i] } : { ok: false, reason: `"${value}" did not stay selected.` };
}

async function pickChecks(frame: Frame, field: Field, value: string): Promise<Applied> {
  const want = value.split(/\s*[,;]\s*/).filter(Boolean);
  const picked: string[] = [];
  for (const w of want) {
    const i = (field.options ?? []).findIndex((o) => same(o, w));
    if (i < 0) continue;
    const loc = at(frame, `${field.id}:${i}`);
    if (!(await isOn(loc))) await press(loc);
    if (await isOn(loc)) picked.push(field.options![i]!);
  }
  return picked.length === want.length
    ? { ok: true, shown: picked.join(", ") }
    : { ok: false, shown: picked.join(", "), reason: "Not every choice could be ticked." };
}

function score(option: string, value: string): number {
  const o = normaliseLabel(option);
  const v = normaliseLabel(value);
  if (!o || !v) return 0;
  if (o === v) return 1;
  if (o.includes(v) || v.includes(o)) return 0.9 * (Math.min(o.length, v.length) / Math.max(o.length, v.length)) + 0.05;
  const ot = new Set(o.split(" "));
  const vt = v.split(" ");
  const shared = vt.filter((t) => ot.has(t)).length;
  return shared / Math.max(ot.size, vt.length);
}

/**
 * Searchable dropdowns: open, type a few words, read the list the page shows,
 * and pick the best match. If nothing in the list is close, leave it to you.
 */
async function pickCombo(frame: Frame, loc: Locator, field: Field, value: string): Promise<Applied> {
  if (field.options?.length) {
    // A datalist: the input takes the text directly.
    return typeText(loc, value);
  }
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.click({ timeout: 5000 });
  const tag = await loc.evaluate((el) => el.tagName);
  if (tag === "INPUT") {
    const words = value.split(/\s+/);
    const query = words.length > 3 ? words.slice(0, 3).join(" ") : value;
    await loc.fill("");
    await loc.pressSequentially(query, { delay: 25 });
  }

  const options = frame.locator('[role="option"]:visible');
  try {
    await options.first().waitFor({ state: "visible", timeout: 3000 });
  } catch {
    await loc.press("Escape").catch(() => {});
    if (tag === "INPUT") await loc.fill("").catch(() => {});
    return { ok: false, reason: "The list did not open, so I left it for you." };
  }
  const texts = (await options.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  let best = -1;
  let bestScore = 0;
  texts.forEach((t, i) => {
    const s = score(t, value);
    if (s > bestScore) {
      best = i;
      bestScore = s;
    }
  });
  if (best < 0 || bestScore < 0.6) {
    await loc.press("Escape").catch(() => {});
    if (tag === "INPUT") await loc.fill("").catch(() => {});
    const seen = texts.slice(0, 3).map((t) => `"${t}"`).join(", ");
    return { ok: false, reason: `None of the choices matched "${value}"${seen ? ` (it offered ${seen})` : ""}.` };
  }
  await options.nth(best).click();
  await frame.waitForTimeout(100);
  const shown = tag === "INPUT" ? await loc.inputValue() : ((await loc.innerText()) ?? "").replace(/\s+/g, " ").trim();
  if (same(shown, texts[best]!) || normaliseLabel(shown).includes(normaliseLabel(texts[best]!))) return { ok: true, shown: texts[best] };
  return { ok: false, shown, reason: `I picked "${texts[best]}" but the box shows "${shown}".` };
}

/** Types one decision into the page, using the control it actually is. */
export async function apply(frame: Frame, field: Field, decision: Decision): Promise<Applied> {
  const value = decision.value ?? "";
  try {
    switch (field.kind) {
      case "select":
        return await pickSelect(at(frame, field.id), value);
      case "radio":
        return await pickRadio(frame, field, value);
      case "checkboxes":
        return await pickChecks(frame, field, value);
      case "combobox":
        return await pickCombo(frame, at(frame, field.id), field, value);
      case "file": {
        const loc = at(frame, field.id);
        await loc.setInputFiles(value, { timeout: 5000 });
        const shown = await loc.evaluate((el) => Array.from((el as HTMLInputElement).files ?? []).map((f) => f.name).join(", "));
        return shown ? { ok: true, shown } : { ok: false, reason: "The page did not take the file." };
      }
      case "checkbox":
        return { ok: false, reason: "Choices like this are yours." };
      default:
        return await typeText(at(frame, field.id), value);
    }
  } catch (err) {
    const msg = (err as Error).message.split("\n")[0] ?? "";
    return { ok: false, reason: `I could not type into this box (${msg.slice(0, 120)}).` };
  }
}

/** Green for filled, amber for yours, red for never-the-agent's. A screenshot should explain itself. */
export async function mark(frame: Frame, marks: { id: string; colour: "green" | "amber" | "red" }[]): Promise<void> {
  if (!marks.length) return;
  const colours = { green: "#15803d", amber: "#b45309", red: "#b91c1c" };
  await frame
    .evaluate(
      ({ list, attr }) => {
        for (const { id, colour } of list) {
          const els = document.querySelectorAll(`[${attr}="${id}"], [${attr}^="${id}:"]`);
          els.forEach((el) => {
            const target = (el as HTMLInputElement).labels?.[0] ?? el;
            if (!(target instanceof HTMLElement)) return;
            target.style.outline = `2px solid ${colour}`;
            target.style.outlineOffset = "2px";
          });
        }
      },
      { list: marks.map((m) => ({ id: m.id, colour: colours[m.colour] })), attr: ATTR },
    )
    .catch(() => {});
}
