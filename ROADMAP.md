# Roadmap

What the overhaul branch has, and what comes next, in order.

## Done on `overhaul/agent`

- `packages/llm`: one interface over Claude, Gemini, OpenAI and any OpenAI-compatible endpoint.
  Structured answers checked against a schema, two-minute timeouts, the key stored `0600`, never
  returned, and never sent to a new base URL or over plain http to another machine.
- `packages/profile`: documents read by rules first, then by your model. A model's value enters
  only when its quote is found in the file; disagreements and photo reads wait for a yes.
- `packages/agent`: reads a live form (labels, radios, ARIA comboboxes, same-site iframes, shadow
  DOM), skips boxes a person cannot see, fills in order of trust, verifies each value, stops at
  declarations, terms, passwords, OTPs, payments, signatures, captchas, ID uploads and Submit, and
  only moves to the next page on its own when the page is done.
- `apps/brain`: one data folder (`LS_HOME`), answers replayed on start, loopback by default with a
  token for anything else, input validated, uploads capped.
- `apps/web`: a four-step start, Settings (bring your own key), Profile (checks, conflicts, saved
  answers), Fill a form (live run with an annotated screenshot), document delete and re-read.
- The hackathon sponsor packages (Temporal, Auth0, ElevenLabs, Atlas, Render, Sentry, Browserbase,
  Gemma) are gone.

## Next

1. **Chrome extension.** Fill the tab you are already on, with your own sign-ins, through the same
   planner and executor. Removes the need for a debugging port.
2. **Answers per site.** Saved answers are reused on any site today; let you scope an answer to a
   site, and ask before reusing a sensitive one somewhere new.
3. **A fallback for widgets nobody has a rule for.** When a box fails its read-back twice, let the
   model drive that one box with screenshots and a tiny action set, then verify as usual.
4. **Per-site recipes.** Record what worked on a portal and replay it next time.
5. **OCR without a model.** Tesseract for scans when no vision key is set, with the same rule that
   a value must be found on the page.
6. **Job-board adapters.** Greenhouse, Lever, Workday and Naukri have stable structures.
7. **Deadline tracking.** Remember each form's closing date and what is left on it.
8. **One place per fact.** Profile details live in the journal, `profile.json` and the answer bank;
   fold them into one store.
