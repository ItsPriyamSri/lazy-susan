import { KEY, parseDate, toISO } from "@lazy-susan/core";
import type { Field } from "./types.js";

/** "Mobile Number (10 digits) *" and "mobile number" are the same label. */
export function normaliseLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Labels so plain that a rule is safer than a model.
 *
 * Every pattern is anchored to the whole label. "Name" is the applicant's name;
 * "Father's name", "College name" and "Name of referee" are not, and a loose
 * pattern is how a form ends up with your name in your father's box.
 */
const EXACT: [RegExp, string][] = [
  [/^(your |applicant s |applicant |candidate s |candidate |student s |student )?(full )?name( in full)?( as per .*)?$/, KEY.personName],
  [/^(e ?mail|email address|email id|e mail address|your email)$/, KEY.personEmail],
  [/^(mobile|phone|telephone|cell|contact|whatsapp)( phone)?( number| no)?$/, KEY.personPhone],
  [/^(date of birth|dob|birth date|birthdate)$/, KEY.personDob],
  [/^nationality$/, KEY.personNationality],
  [/^(address|address line 1|street address|residential address|current address|address line one)$/, KEY.addressLine1],
  [/^(city|town|city town|city or town)$/, KEY.addressCity],
  [/^(pin ?code|pin|postal code|post code|postcode|zip|zip code)$/, KEY.addressPostcode],
  [/^(college|university|institution|institute|school|college name|university name|name of (the )?(college|university|institution|institute))$/, KEY.educationInstitution],
  [/^(course|programme|program|degree|course name|current course)$/, KEY.educationProgramme],
  [/^(cgpa|gpa|current cgpa|cumulative gpa)$/, KEY.educationGpa],
  [/^(year of study|current year|current year of study)$/, KEY.educationYear],
  [/^(current employer|employer|current company)$/, KEY.employmentEmployer],
  [/^(current role|job title|current job title|designation|current designation)$/, KEY.employmentRole],
  [/^(skills|key skills|technical skills)$/, KEY.skills],
];

/** Parts of a name, filled from the full name rather than asked again. */
const NAME_PARTS: [RegExp, "first" | "last" | "middle"][] = [
  [/^(first|given|fore) ?name$/, "first"],
  [/^(last|family|sur) ?name$|^surname$/, "last"],
  [/^middle name$/, "middle"],
];

export interface RuleHit {
  key: string;
  /** Applied to the fact's value before it is typed. */
  part?: "first" | "last" | "middle";
}

export function ruleFor(field: Field): RuleHit | null {
  const label = normaliseLabel(field.label);
  if (!label) {
    if (field.kind === "email") return { key: KEY.personEmail };
    return null;
  }
  for (const [re, part] of NAME_PARTS) if (re.test(label)) return { key: KEY.personName, part };
  for (const [re, key] of EXACT) if (re.test(label)) return { key };
  // A box the page itself calls an email box, whatever its label says, unless it is someone else's.
  if (field.kind === "email" && !/referee|reference|parent|father|mother|guardian|alternate|secondary/.test(label)) {
    return { key: KEY.personEmail };
  }
  return null;
}

/** ALL CAPS on a certificate is a typeface, not a spelling. */
function titleCase(s: string): string {
  if (s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s;
  return s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase());
}

export function namePart(full: string, part?: "first" | "last" | "middle"): string {
  const words = full.trim().split(/\s+/);
  const nice = titleCase(full.trim());
  const niceWords = nice.split(/\s+/);
  if (!part) return nice;
  if (words.length === 1) return part === "first" ? nice : "";
  if (part === "first") return niceWords[0]!;
  if (part === "last") return niceWords[niceWords.length - 1]!;
  return niceWords.slice(1, -1).join(" ");
}

const pad = (n: number) => String(n).padStart(2, "0");
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** Writes a date the way this box wants it. */
export function formatDate(value: string, format?: string): string {
  const d = parseDate(value);
  if (!d) return value;
  if (!format || format === "YYYY-MM-DD") return toISO(d);
  return format
    .replace("YYYY", String(d.y))
    .replace("YY", String(d.y).slice(-2))
    .replace("MMM", MON[d.m - 1]!)
    .replace("MM", pad(d.m))
    .replace("DD", pad(d.d));
}

/** Phone boxes that take ten digits do not take "+91 98765 43210". */
export function fitPhone(value: string, field: Field): string {
  const digits = value.replace(/\D/g, "");
  const max = field.maxLength;
  if (max && max >= 6 && digits.length > max) return digits.slice(-max);
  if (field.kind === "tel" || field.kind === "number") return max && digits.length <= max ? digits : value;
  return value;
}

/** Fits a profile value to the box it is going into. */
export function shape(value: string, field: Field, key: string, part?: RuleHit["part"]): string {
  if (key === KEY.personName) return namePart(value, part);
  if (field.kind === "date") return formatDate(value, field.format);
  if (key === KEY.personPhone || /phone|mobile/.test(key)) return fitPhone(value, field);
  if (field.kind === "number") {
    const m = /-?\d+(?:\.\d+)?/.exec(value);
    return m ? m[0] : value;
  }
  return value;
}

/** Values the model may suggest but never type on its own. */
export function isSensitiveKey(key: string): boolean {
  return (
    key.startsWith("identity.") ||
    key.startsWith("finance.") ||
    /aadhaar|aadhar|\bpan\b|passport|account|ifsc|ssn|tax/.test(key)
  );
}
