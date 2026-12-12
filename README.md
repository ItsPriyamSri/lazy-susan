# Lazy Susan

Point it at a folder of documents. It opens the form in a browser, types what the folder can
prove, rings what it cannot, and asks you for the rest. It does not guess, and it does not write a
value it cannot point at.

Every filled field in the interface has a **Show me** button. It opens the page and draws a box
around the words the value was read from. If there is no box, the field does not get filled.

![The form, filled and ringed](screenshots/portal.png)

Eleven fields typed, one left for the person, nothing submitted. The green rings are values traced
to a rectangle in a document or to a line typed into this app; the amber one is the question it will
not answer for you.

Three kinds of input: a PDF page, a Word document or a text file, and a paragraph you type about
yourself. A PDF gives a rectangle on a page; a `.docx` or `.txt` gives a line number and the line. The
paragraph is saved to the folder as `context.md`, attested rather than proved, and used only for
questions like *why should we hire you*. Questions about the company are refused before a model is
called: the company is not in the folder.

![The morning list](screenshots/morning-list.png)

## Any form, from your own documents

The sample forms above are fixtures. The **Fill a form** page takes the address of a real one: a
scholarship portal, an exam registration, a job application. The agent opens it in a real Chrome
and works page by page:

1. **Reads the page the way a person does.** Every box gets the label a person would read: the
   `<label>`, the `aria-label`, or the text just before it when a site has neither. Radio groups,
   styled dropdowns that are really `<div>`s, type-ahead boxes, date pickers with a format in the
   placeholder, boxes inside iframes and shadow DOM. Hidden honeypot boxes are left alone.
2. **Fills in order of trust.** Your saved answers first, then what this site was matched to last
   time, then strict label rules, and only then one call to your model for the boxes nothing else
   could place. A model's answer is checked against your profile before it is typed: if it cites a
   fact, the value must be that fact; if it picks an option, the option must exist.
3. **Checks the box took it.** Every value is read back after typing. A phone box with a mask, a
   dropdown that silently refused, a date the site reformatted: a mismatch is reported, not
   assumed.
4. **Stops at what is yours.** A declaration, a password or OTP, a payment, a signature, a captcha,
   and the Submit button. It shows you the page with green, amber and red outlines and says what
   it needs. ID and account numbers are suggested from your documents but never typed without you.
   Long answers are drafted from your profile for you to edit and approve.
5. **Moves on when a page is done.** It presses Next only when every required box is filled, and
   quotes the page's own error message if the site refuses.

Every answer you give is kept in an answer bank and reused the next time any form asks the same
question. The **Profile** page shows every value the agent can use and the file it came from, plus
the values it will not use until you say yes.

### Bring your own key

The agent works with no model at all: it fills what label rules can prove. Paste a key on the
**Settings** page and it also reads documents it has no rule for, reads photos and scans, places
unusual form questions, and drafts long answers. Claude, Gemini and OpenAI keys are recognised from
their shape; anything that speaks the OpenAI chat API (OpenRouter, Groq, Ollama, LM Studio, vLLM)
works by base URL. Defaults: `claude-opus-5-5`, `gemini-3.8-flash`, `gpt-5.4-mini`; change the model
in the same form.

The key is written to `apps/brain/out/agent/llm.json`, readable only by your user, and no route
ever returns it. A model's reading of a document is used only when the words it quotes are found in
the file; a photo cannot be checked that way, so everything read from a photo waits for your yes.

### Your browser

By default the agent starts its own Chrome with a profile folder of its own, so a portal you sign
in to once stays signed in. Or start your everyday Chrome with `--remote-debugging-port=9222`, give
that address in Settings, and it opens one tab there and leaves the rest alone.

## Five verdicts

| Verdict | Meaning | What the file gets |
|---|---|---|
| `FILLED` | One or more documents say the same thing, and the words are on the page | the value |
| `ASKED` | Nothing in the folder carries this | an empty field and a question |
| `CONFLICT` | Two documents disagree, both are legible | an empty field and a choice |
| `EXPIRED` | The only proof is older than the form allows | an empty field and the date |
| `UNREADABLE` | The file is there but has no text layer, or the value cannot be trusted | an empty field and a reason |

A value you type yourself is accepted, but it is marked **your word** and it is greyed out in the
interface, because it is not the same kind of thing as a value read off a page.

## Quick start

```bash
pnpm install
pnpm night      # build the fixture documents and read them into extractions
pnpm start      # http://localhost:4757
```

`pnpm night` needs `poppler-utils` (`pdftotext`, `pdftoppm`). The form agent needs Chrome or
Chromium; set `CHROME_PATH` if it is not in a standard place. `pnpm warm` needs Ollama with
`gemma3:1b` pulled; without it the app falls back to label rules and a template paragraph, and
says so.

```bash
pnpm test       # 158 tests: resolver, essay check, journal, ledger, reader (PDF, DOCX, TXT), model reads
                #           with quote checks, key settings, the form agent in a real Chrome, the agent API,
                #           tracing, browser session, field mapping, profile, token checks, voice,
                #           answers mirror, deployment blueprint
pnpm report     # every number quoted in the write-up, computed from these files
```

## It fills the page

The PDF is a receipt; the page is the point. `POST /api/portal/start` opens a browser on the form
and works through the controls it finds:

| On the page | What happens |
|---|---|
| the control's name is a key this project knows (`person.phone.mobile`) | used as is |
| the name is a developer's spelling (`full_name`, `referee-phone`) | turned into words and matched against the label table |
| only a visible label exists (`Date of birth`) | same label table |
| no label and no name | left alone, and reported as not ours |

A value is only typed if the control can hold it. `14 MAR 2003` becomes `2003-03-14` for a date
input, `INR 480,000` becomes `480000` for a number, and a select only takes an option it actually
offers — otherwise the field is ringed amber and the reason says what the list does offer.

The browser stays open. Answer the amber cards, press **Type my answers into the page**, and the
same session is refilled: the enrolment form went from eleven typed to twelve after the year was
settled. With `BROWSERBASE_API_KEY` the page runs in a hosted session and
`sessions.debug(id).debuggerFullscreenUrl` is embedded as a live view you can take over. Without a
key it runs in a local Chrome, headful, so the window on your screen is the demo. Neither path has
a submit call in it.

`apps/brain/out/profile.json` is the part of you that is not in a document: phone, email, referee,
links. It is read once at startup as attested facts, so those fields fill on the first form too, and
they still show as **your word**. `packages/corpus/profile.example.json` is the shape; the real
file stays out of the repository.

## What runs where

| Piece | Path | Job |
|---|---|---|
| `packages/core` | pure TypeScript | the five verdicts, the essay check, the ledger, the fill plan |
| `packages/reader` | Node | `pdftotext -bbox-layout` → words → labels → facts with a rectangle, or a line for office files |
| `packages/corpus` | Python | makes fourteen documents and four forms, plus a ground-truth file |
| `providers/gemma` | Node | the local model: form labels, and the paragraph |
| `providers/temporal` | Node | the night as a durable workflow, one activity per document |
| `providers/sentry` | Node | tracing, off unless `SENTRY_DSN` is set |
| `providers/browserbase` | Node | a kept-open browser session: reads controls, types verified values, rings the rest, screenshots |
| `providers/auth0` | Node | verifies bearer tokens when a tenant is configured |
| `providers/elevenlabs` | Node | reads the morning list aloud, when a key exists |
| `providers/atlas` | Node | an off-machine copy of the answers you typed |
| `providers/render` | Node | reads the deployment blueprint so the health route can report it |
| `apps/brain` | Hono | reads the folder, keeps the journal, fills PDF and HTML |
| `apps/web` | React | the live dashboard: folder, upload, about you, needs you, and the proof drawer |

The interface holds no copy of the facts. It asks the brain for a run and draws what comes back:
every filled field with its file and page or line, every refusal with the server's own sentence. The
tolerance control re-runs the form on the server, so the verdicts on screen are the verdicts in the
ledger.

## How a value gets in

1. `pdftotext -bbox-layout` gives every word and its rectangle.
2. Words sharing a baseline are grouped into lines. (The tool splits a wide gap into two blocks,
   which is how "Full name" and "PRIYAM SHARMA" end up apart.)
3. A small table of labels maps lines to facts: `Passport number` → `identity.id_number`, and so on.
4. The value is searched for again in the page text. The rectangle is the union of the words it
   matched. **If the search fails, the fact is dropped and counted.** On this corpus that count is
   zero out of fifty-five.
5. A resolver decides between sources: better document kind first (a passport beats an award
   letter for a name), then more recent.
6. A `.docx` or `.txt` has no rectangles. Its lines are laid out in reading order, and the pointer
   is the 1-based line and the line itself. A resume is read in sections — skills, certifications,
   CGPA — because a two-hundred-word bullet list is one fact, not ten that disagree.

Nothing in steps 1–5 involves a model. That is deliberate: a value that is literally on the page
does not need one, and a model that mistypes `PRIYAM` as `PRAYAM` produces a fact that cannot be
located, which is worse than no fact.

## What the model is for

Two things a table of regular expressions cannot do.

**Reading a form it has never seen.** The form's field labels go to the local model, which maps
each one to a fact key. Measured on 39 labels across the three forms: 25 exact, 4 repaired by
code (a stray `person.` prefix), 10 caught by the label rules when the model answered with
something that was not a key, 0 left unmapped. A 1B model is not good at this; it is good enough
that the rules only have to cover a quarter.

**Writing the paragraph.** The model drafts the free-text answer. Then code splits it into
sentences, works out which facts each sentence is leaning on, and strikes any sentence containing
a number that is not in those facts. The model wrote *"three years of experience as a Software
Engineering Intern"*. There is no such number anywhere in the folder — the internship starts in
September and the year of study is 3, which is a different claim — so that sentence is struck and
shown crossed out, with the reason. Five sentences survive, two do not.

## The ledger

Every change is an entry in an append-only journal: one per document read, one per answer, one per
conflict resolved. Each entry stores the hash before and after. The interface prints the current
index hash, and **Undo** replays the journal without the last entry. The hash comes back identical,
which is the only proof of "exact undo" that means anything.

## The night, as a workflow

A night is a folder of documents and one bad moment: someone closes the laptop. So the run is a Temporal
workflow, `nightRun`, with one activity per document. The worker holds no state that matters. The
server holds the position.

```bash
temporal server start-dev          # local, no account
pnpm build && pnpm worker          # in one terminal
pnpm night:durable                 # in another
pnpm verify:night                  # every document read exactly once
```

The activity is the part that has to be careful. It reads one PDF, writes one extraction file, and
appends one row to `apps/brain/out/night-ledger.jsonl`. The row is keyed by the digest of the
document's bytes, so an activity that is retried after a crash finds its own earlier work and writes
nothing. Idempotence is a property of the record, not a promise from the scheduler.

Tested by killing it. The worker was killed with `kill -9` after four of twelve documents, left dead
for eight seconds, and started again:

```
documents         12
ledger rows       12
distinct digests  12
duplicates         0
missing            0
rows by attempt   attempt 1: 11, attempt 2: 1
ok: every document read exactly once
```

One row came from a second attempt. That is the document that was in flight when the process died.
Nothing was read twice. That run was measured on the twelve PDFs; the resume and the notes file were
added later and go through the same activity.

## The folder

All fourteen documents are synthetic, generated by `packages/corpus/tools/`. Twelve are readable —
the ten PDFs with text layers, plus `resume.docx` and `notes.txt` — and two are images of pages with
no text at all, so the app has something it genuinely cannot read. The names, numbers and addresses are invented. The income figure and the
addresses disagree with each other on purpose, because that is what makes the conflict and expiry
verdicts real rather than decorative.

Ground truth is in `packages/corpus/ground-truth.json`: what a careful person would take from each
PDF. It exists so the reader can be scored instead of admired. The two office files are covered by
tests instead: twelve facts from the resume, two from the notes, every one with a line number.

## What is not built

- No OCR without a model. With a vision-capable key, a photo is read and every value waits for
  your yes; without one, it is reported as unreadable, not guessed at.
- No submit, no CAPTCHA, no declarations, no OTPs. The agent stops at each of them. Sign-ins are
  yours too: do them once in the agent's own Chrome window, or use your everyday Chrome.
- No cloud by default. Nothing leaves the machine unless a key is set: not the documents, not the
  model call, not the trace. Temporal runs as a local dev server on `localhost:7233`.
- The model runs on this laptop, which is a slow laptop. A form mapping takes between 78 and 152
  seconds here. That is why the answers are cached and the cache is committed.

## Partner technology

Every row below is the same shape: an optional provider with a local path that runs without an
account, a contract test that exercises the real code path, and a key that switches it on. Nothing
is claimed as live until I have run it against the real service and can say what it did.

| | Status |
|---|---|
| **Gemma** (Ollama, `gemma3:1b`) | demonstrated: 39 form labels mapped, paragraph drafted, both measured above |
| **Temporal** | demonstrated: `nightRun`, one activity per document, killed mid-run and resumed with zero duplicate rows |
| **Browserbase** | wired and tested: a session is opened on the form and kept open, each control is read from the DOM, verified values are typed, the rest are ringed, files are attached, and a screenshot comes back. Twenty-one tests run against a real Chrome — including a fixture whose fields have no `name` attribute at all — and the same code path connects to a Browserbase session when `BROWSERBASE_API_KEY` is set, with its live view embedded. Not claimed as live until the key arrives |
| **Auth0** | wired and tested: when `AUTH0_DOMAIN` and `AUTH0_AUDIENCE` exist, every `/api` route except the health check verifies the bearer token against the tenant's JWKS, issuer, audience and expiry. Nine tests sign real tokens with a generated key pair and check the ways a token should fail |
| **ElevenLabs** | wired and tested: the open fields become a short spoken script. With a key the audio comes from `ELEVENLABS_API_KEY`; without one the API returns the same script and the page reads it with its own voice, so the button is never dead |
| **MongoDB Atlas** | wired and tested against a real `mongod`: the answers you typed are mirrored, keyed by a content hash, and replayed on a new machine. The documents are not mirrored, because they never left the folder. Set `MONGODB_URI` |
| **Render** | `Dockerfile` + `render.yaml`, built and run here: the container serves the page, the four forms and the health route, and carries its own headless Chromium, so the browser fill works on a host with no key. Verified in the image: the page's controls typed from the folder, the rest ringed, a screenshot returned. `/api/health` reports which optional keys the deployment has, as booleans |
| **Sentry** | wired and tested: spans per document, per form run, per filling; no-op without `SENTRY_DSN`. A test points the SDK at a DSN on localhost and asserts the envelope carries the span name. No screenshot, because that needs an account I do not have |

No other partner is claimed. Installing an SDK is not a demonstration, and neither is a key that
arrives after the screenshot was taken.

## Licence

MIT.
