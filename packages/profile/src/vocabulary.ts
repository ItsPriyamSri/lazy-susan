import { KEY, KEY_LABEL } from "@lazy-susan/core";

/**
 * What the model is told about keys.
 *
 * The fixed keys come first because every form asks for them and every other
 * part of the project already understands them. Real forms ask for more than
 * that (a Class 12 board, a category, a parent's name), so the model may coin a
 * key of the same shape. A coined key is still a fact with a pointer; it just
 * has a name nobody wrote down in advance.
 */
export function vocabularyText(): string {
  const fixed = Object.values(KEY)
    .filter((k) => k !== KEY.context)
    .map((k) => `- ${k}: ${KEY_LABEL[k] ?? k}`)
    .join("\n");

  return `Fixed keys (use these whenever they fit):
${fixed}

When nothing above fits, make a key of the same shape: lowercase words joined by dots, 2 to 6 parts, letters, digits and underscores only. Examples:
- person.gender, person.category, person.father_name, person.mother_name
- education.class10.board, education.class10.percentage, education.class10.year
- education.class12.board, education.class12.percentage, education.class12.stream
- education.degree.start_year, education.degree.end_year
- employment.1.employer, employment.1.role, employment.1.start, employment.1.end
- projects.1.name, projects.1.summary
- links.github, links.linkedin, links.portfolio
- exam.jee_main.rank, exam.gate.score
Number repeated things from 1 in the order the document lists them.`;
}

export const EXTRACT_SYSTEM = `You read one personal document (a resume, marksheet, certificate, ID, letter, or the person's own notes) and list the facts it states about its owner.

Rules that matter more than coverage:
1. Only facts the document actually states. Never infer, compute, translate or guess.
2. For every fact give "quote": a short passage copied character for character from the document that contains the value. Copy it exactly, typos and all. The program rejects any fact whose quote is not in the document.
3. "value" is the value as the document writes it. Dates: write them exactly as printed too. Do not convert units or scales.
4. One fact per value. For a list (skills, certifications) give one fact whose value is the items joined by ", ", and quote the first item's line.
5. Skip boilerplate, signatures, page numbers, and anything about people other than the owner, except referees and parents when the document names them as such.
6. Leave out anything you are unsure belongs to the owner.`;
