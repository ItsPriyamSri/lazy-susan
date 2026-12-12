# Roadmap

What the overhaul branch has, and what comes next, in order.

## Done on `overhaul/agent`

- `packages/llm`: one interface over Claude, Gemini, OpenAI and any OpenAI-compatible endpoint.
  Structured answers checked against a schema; the key is stored `0600` and never returned.
- `packages/profile`: documents read by rules first, then by the person's model. A model's value
  enters only when its quote is found in the file; disagreements and photo reads wait for a yes.
- `packages/agent`: reads a live form (labels, radios, ARIA comboboxes, iframes, shadow DOM),
  fills in order of trust, verifies each value after typing, stops at declarations, passwords,
  OTPs, payments, signatures, captchas and Submit, and moves through multi-page forms.
- `apps/brain`: `/api/llm`, `/api/browser`, `/api/profile`, `/api/answers`, `/api/apply`.
- `apps/web`: Settings (bring your own key), Profile (checks, conflicts, saved answers), Fill a form
  (live run with an annotated screenshot), photo uploads, dictation into "About you".

## Next

1. **Chrome extension.** Fill the tab you are already on, with your own sign-ins and cookies, by
   calling the same planner and executor. Removes the need for a debugging port.
2. **A fallback for widgets nobody has a rule for.** When a box fails its read-back twice, let the
   model drive that one box with screenshots and a tiny action set, then verify as usual.
3. **Per-site recipes.** Record what worked on a portal (which button is Next, which dropdown needs a
   pause) and replay it next time; share recipes for common portals.
4. **OCR without a model.** Tesseract for scans when no vision key is set, with the same rule that
   a value must be found on the page.
5. **Job-board adapters.** Greenhouse, Lever, Workday and Naukri have stable structures; a small
   adapter per board beats generic reading.
6. **Deadline tracking.** Remember each form's closing date and what is left on it.

## Decisions waiting

- The hackathon sponsor packages (Temporal, Auth0, ElevenLabs, Atlas, Render, Sentry) are still in
  the tree and still pass their tests. The agent does not depend on any of them. Removing them would
  make install and the code much smaller.
