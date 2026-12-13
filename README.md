# Lazy Susan

Give it your documents: a resume, marksheets, certificates, an ID. It builds a profile you can
check, opens a form in a real browser, fills what your documents prove, and tells you what is left.
It does not guess, it never presses Submit, and every value it types can be traced back to the
line it came from.

![Filling a job application](screenshots/apply.png)

Student applications, scholarships, exam registrations and job applications all work the same
way: paste the form's address, watch it fill, answer what it asks, then submit it yourself.

## Quick start

```bash
pnpm install
pnpm start            # builds everything, then serves http://localhost:4757
```

The form agent needs Chrome or Chromium; set `CHROME_PATH` if it is not in a standard place.
Reading scanned PDFs needs `poppler-utils` (`pdftotext`, `pdftoppm`).

Then:

1. **Add documents** on the Overview page (PDF, Word, text or a photo).
2. **Check your profile.** Values from different documents that disagree, and anything a model
   read from a photo, wait for your yes.
3. **Add a model key** in Settings (optional, see below).
4. **Fill a form.** Paste its address on the Fill a form page.

To try it without your own documents, start it with `LS_DEMO=1 pnpm start`: it copies a set of
synthetic documents into an empty folder and you can practise on the four sample forms.

## How it fills a form

The agent opens the form in Chrome and works page by page:

1. **Reads the page the way a person does.** Every box gets the label a person would read:
   `<label>`, `aria-label`, or the text before it. Radio groups, styled dropdowns, type-ahead
   boxes, date pickers, boxes inside same-site iframes and shadow DOM. Boxes a person cannot see
   (hidden, zero-size, off-page, clipped) and frames from other sites are left alone.
2. **Fills in order of trust.** Your saved answers first, then what this site was matched to last
   time, then label rules, and only then one call to your model for boxes nothing else could
   place. A model's answer is checked against your profile before it is typed: if it cites a
   fact, the value must be that fact; if it picks an option, the option must exist.
3. **Checks the box took it.** Every value is read back after typing. A masked phone box, a
   dropdown that refused, a date the site reformatted: a mismatch is reported, not assumed.
4. **Stops at what is yours.** Declarations and "I agree to the terms" boxes (checkbox, radio or
   option), passwords and OTPs, payment, signatures, captchas, and Submit. ID, address-proof and
   income documents are suggested but never attached for you. Long answers are drafted from your
   profile for you to edit.
5. **Moves on only when the page is done.** It presses Next only after it filled something and
   nothing on the page waits for you. Otherwise it stops and asks you to press Continue, and it
   quotes the site's own error if the page refuses to move on.

Every answer you give is kept in an answer bank and reused the next time a form asks the same
question.

## Bring your own key

Nothing needs a model: without a key it fills what label rules can prove. With a key it also reads
documents it has no rule for, reads photos and scans, places unusual form questions and drafts long
answers.

Paste a Claude, Gemini or OpenAI key in Settings and the provider is recognised from its shape.
Anything that speaks the OpenAI chat API (OpenRouter, Groq, Ollama, LM Studio, vLLM) works by base
URL. Defaults are `claude-opus-5-5`, `gemini-3.8-flash` and `gpt-5.4-mini`; you can change the
model in the same form.

- Calls go from this machine straight to the provider you chose, on your own quota.
- The key is stored in your data folder, readable only by you, and no route returns it.
- A key is only sent over plain `http://` to a model on this machine; anything else needs `https://`.
- A saved key is never reused for a different provider or base URL; paste it again to move it.
- A model's reading of a document is used only when the words it quotes are found in the file. A
  photo cannot be checked that way, so everything read from a photo waits for your yes.

## Your browser

By default the agent starts its own Chrome with its own profile folder, so a portal you sign in to
once stays signed in. Or start your everyday Chrome with `--remote-debugging-port=9222`, give that
address in Settings, and it opens one tab there and leaves the rest alone. Sign-ins, captchas and
the final Submit are always yours.

## Where your data lives

Everything is in one folder, `~/.lazy-susan` unless `LS_HOME` says otherwise:

| Path | What |
|---|---|
| `docs/` | the documents you added |
| `extractions/` | what was read from each one, with where it was found |
| `journal.json` | every answer you gave, replayed on start; Undo takes the last one back |
| `context.md` | the paragraph you wrote about yourself |
| `profile.json` | details that are in no document: phone, email, links |
| `agent/` | the answer bank, site matches, browser profile and your model key |
| `pages/`, `filled/` | page pictures and filled sample forms, both rebuilt on demand |

Folders are created `0700` and files `0600`. Nothing in the repository holds personal data; the
sample documents in `packages/corpus` are synthetic.

## Running it on another machine

By default the server only listens on `127.0.0.1` and refuses any request whose Host is not a
local name, so a web page cannot reach it through DNS rebinding. Requests that change anything must
come from the app's own page.

To listen on the network, set a token:

```bash
HOST=0.0.0.0 LS_TOKEN=$(openssl rand -hex 24) pnpm start
```

Open `http://<host>:4757/?token=<token>` once; it sets an HttpOnly cookie. Put it behind HTTPS,
because the token and your documents otherwise travel in the clear. `LS_ALLOWED_HOSTS` adds host
names to accept, comma separated.

With Docker:

```bash
docker build -t lazy-susan .
docker run -p 4757:4757 -e LS_TOKEN=$(openssl rand -hex 24) -v ls-data:/data lazy-susan
```

The image carries its own Chromium and runs as an unprivileged user; your data is in the `/data`
volume.

| Variable | Default | Meaning |
|---|---|---|
| `LS_HOME` | `~/.lazy-susan` | the data folder |
| `LS_DEMO` | unset | `1` copies the sample documents into an empty folder |
| `HOST` | `127.0.0.1` | address to listen on |
| `PORT` | `4757` | port |
| `LS_TOKEN` | unset | required when `HOST` is not loopback; at least 16 characters |
| `LS_ALLOWED_HOSTS` | unset | extra Host names to accept |
| `CHROME_PATH` | auto | Chrome or Chromium for the agent |

## How a value gets in

1. `pdftotext -bbox-layout` gives every word and its rectangle; a `.docx` or `.txt` gives lines.
2. Words on a baseline are grouped into lines, and a table of labels maps lines to facts:
   `Passport number` becomes `identity.id_number`, and so on.
3. The value is searched for again in the page text. **If the search fails, the fact is dropped.**
4. A resolver decides between sources: the better kind of document first (a passport beats an
   award letter for a name), then the more recent.
5. Where two legible documents disagree, the field is left empty and you pick once; every form
   then uses your choice.

Every filled field has a **Show me** button that opens the page and draws a box around the words
the value came from.

## Five verdicts

| Verdict | Meaning | What the field gets |
|---|---|---|
| `FILLED` | documents agree and the words are on the page | the value |
| `ASKED` | nothing in your documents carries it | a question for you |
| `CONFLICT` | two documents disagree | a choice for you |
| `EXPIRED` | the only proof is older than the form allows | the date, and a question |
| `UNREADABLE` | the file has no text, or the value cannot be trusted | a reason |

A value you type yourself is marked **your word**, because it is not the same kind of thing as a
value read off a page.

## Layout

| Piece | Job |
|---|---|
| `packages/core` | verdicts, resolver, answer journal, essay check, fill plan |
| `packages/reader` | PDF, Word and text to facts with a location |
| `packages/llm` | one interface over Claude, Gemini, OpenAI and OpenAI-compatible endpoints |
| `packages/profile` | documents read by rules, then by your model, with quote checks |
| `packages/agent` | reads a live form, plans, fills, verifies, moves through pages |
| `packages/corpus` | synthetic documents and sample forms for tests and the demo |
| `apps/brain` | the local server (Hono) |
| `apps/web` | the dashboard (React) |

```bash
pnpm build && pnpm typecheck
CHROME_PATH=/path/to/chromium pnpm test
pnpm dev              # the dashboard with hot reload, against pnpm start
```

## What it will not do

- Submit a form, tick a declaration, enter a password or OTP, pay, sign or solve a captcha.
- Attach your ID, address proof or income documents without you.
- Read a scan without a model. With a vision-capable key, a photo is read and every value waits
  for your yes; without one, it is reported as unreadable.
- Send anything off your machine, except model calls to the provider whose key you gave.

See [ROADMAP.md](ROADMAP.md) for what comes next.

## Licence

MIT.
