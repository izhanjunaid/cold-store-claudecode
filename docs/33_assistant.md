# 33 — Help assistant, Phase 1: explain and guide, at zero cost

Written 2026-12-15 from the owner's vision and answers; approved 2026-12-17. The task plan that built it is kept outside the repo (~/.claude/plans/assistant-phase-1-implementation.md). "As built" is added at the end when Phase 1 is done.

## Context

The owner's vision (2026-12-15) is an assistant inside ColdChain that does five things:
- explains the software;
- guides people through workflows;
- looks up records and does tasks;
- helps with accounting;
- speaks Urdu, Roman Urdu and English.

It also quietly records where people get stuck, so the developer can fix the product.

It is several projects. **This plan is Phase 1: explain and guide, plus the stuck-point insights.** Looking up records, doing tasks and accounting review on real figures all need store data to leave the box. They wait for a later decision (see "Later").

### Owner decisions (2026-12-15)
- **Zero cost.** Free AI services only, no purchase, no monthly bill, no GPU PC. Ollama was rejected: weak quality, and a GPU at every store.
- **Explain and guide only.** The assistant never sees store records. It explains screens, workflows, refusals, error messages and accounting ideas. When asked for a figure, it says where on screen to find it.
- **Through the developer's relay**, a Cloudflare Worker. The AI key never sits on a store PC, the free model can be changed centrally as free offerings change, and insights collect in one place.
- **Insights for all stores in one place**, with people's words kept and names and figures removed.
- **Each store's owner switches it on.** It starts off. Internet is treated as "patchy, often down": when offline the assistant says so, and nothing else depends on it.

### What the research found (2026-12-15)
- **OpenRouter free models:** [50 requests a day per account](https://openrouter.ai/docs/faq), shared by every store, and 20 a minute.
  - OpenRouter calls them "usually not suitable for production use".
  - The strongest free models (NVIDIA Nemotron; Gemma via Google AI Studio) are served by providers that log prompts or train on them ([Dec 2026 check](https://www.betterclaw.io/blog/openrouter-free-models)). So only scrubbed text may leave the box.
- **Groq free:** [100 requests a day, 8K tokens a minute](https://console.groq.com/docs/rate-limits). A possible second upstream later; every request must then fit in 8K tokens.
- **Gemini free:** its [terms](https://aistudio.google.com/docs/terms) forbid confidential or personal data and allow human review. Not used.
- **Cloudflare Workers AI free:** [10K neurons a day](https://developers.cloudflare.com/workers-ai/platform/pricing/), which is too small.
- **Consequence: about 25–50 questions a day across all stores.** That is enough to learn from the Lahore store, not for many busy stores. So every question must cost **one request** where possible, and the insights must not spend extra AI calls.
- **Quality is unproven.** The free models are the same open-model class as Ollama, so Urdu, Roman Urdu and accounting explanations must pass the test set before any store sees the assistant.

## Design

### Goals
- Correct answers about **the version this store runs**, in the user's language and script, aware of the screen they are on and the error they just saw.
- A conversation that follows the person across pages, through a whole workflow.
- One developer page with:
  - questions by screen and store;
  - answers marked unhelpful;
  - errors shown on screen when people asked;
  - error codes that repeat across stores.

### Non-goals (Phase 1)
- No lookups of store data.
- No saving.
- No voice.
- No offline AI.
- No streaming. A "typing…" indicator; `ponytail:` add streaming if answers feel slow.

### Anti-goals
- Anything identifying a client leaves the store: a name, phone, CNIC, plate, lot or receipt number, marka, or amount.
- It describes features this version does not have, or states a figure or rule it was not given.
- An AI or relay outage slows ColdChain down.

### Approach
**The box keeps the knowledge and does the scrubbing. The relay holds the key, picks the model and keeps the insights.**
- A paid model (Claude) was considered and declined for cost. So was a local model, for quality and hardware.
- The box talks to the relay in **OpenAI-style chat completions**. Every free provider accepts that format, so switching models or providers is relay config, not a store update.

### On the box: `apps/api/src/modules/assistant/`
- **`POST /v1/assistant/ask`**
  - Guarded by the new permission `assistant.use` (`packages/shared/src/permissions.ts`; default `VIEWER`, so every role; the owner can revoke it per role).
  - Body: `{history: [{role, text}] (last 6 turns), page: {path, title, error_code?, error_message?}}`.
  - Returns `{answer, insight_id}`, or the codes `ASSISTANT_OFF`, `ASSISTANT_OFFLINE` and `DAILY_LIMIT_REACHED`.
  - Also `POST /v1/assistant/feedback {insight_id, helpful}` and `GET /v1/assistant/status`.
- **Nothing is stored on the box for conversations.** The web panel holds the history.
- **`scrub.ts`.** This is the trust boundary, built from code and not trusted to the model. Before anything leaves, it scrubs:
  - the user's text;
  - the history;
  - the page title;
  - the error message;
  - the path (ids become `:id`).

  It replaces, using this facility's own data read through model queries and cached for a few minutes:
  - party names, in every spelling the box holds;
  - payroll employee names;
  - `collected_by` names;
  - markas;
  - lot numbers and legacy receipt numbers;
  - plates;
  - phone and CNIC patterns;
  - numbers.

  How it matches:
  - **Names** match on word boundaries with a minimum length, so "Ali" inside another word or a common word is not mangled.
  - **Numbers** match `\p{Nd}` with the `u` flag, so Urdu digits like ۱۵۰۰۰ count. Digits joined by commas, dots or spaces are one number, so "1,50,000" becomes one `[n]`.

  Placeholders are numbered per request (`[client 1]`, `[lot 2]`, `[n]`). The box keeps the mapping for that request only and swaps names and lot numbers back into the answer before showing it, so the person who typed "Aslam" reads "Aslam".

  **What it cannot promise:** misspellings of a name the store doesn't hold, and amounts written in words ("dedh lakh") pass through. The footer and Settings wording say exactly this. They do not claim more.
- **The guide: `modules/assistant/guide/*.md`.**
  - Hand-written, in English and plain words, from the as-built sources:
    - `docs/25` §2, `docs/26`–`29`, and the "as built" sections of `docs/32`;
    - the screens themselves;
    - not `docs/01`–`06`, which describe software that was never built.
  - Each section has front matter listing the routes it covers, plus Urdu and Roman Urdu keywords.
  - It covers:
    - each screen;
    - each workflow, step by step;
    - what each role can do;
    - common refusals and how to fix them;
    - how this software's books work (KATCHI/PACCI, reversals not edits);
    - the trade glossary.
  - Generated at start-up from code, so it can't drift:
    - error codes with their messages;
    - screen names and paths from `nav-config`;
    - permission labels from the registry.
  - It ships in the image, so it describes that store's version.
- **The prompt, one request per question.** It holds:
  - the rules;
  - **the user's role, and the screens that role can open.** These are generated from `nav-config` filtered by `can()`/permissions, so an operator isn't sent to accounting screens and a guard isn't told where counts or dues are shown.
  - the guide sections matching the current route;
  - the glossary;
  - a table of contents.

  It also offers one optional tool, `read_guide(section_id)`, for questions about another screen (at most one extra request, and it counts against the daily quota).
  - If the tool call comes back malformed or empty, the box answers from the sections already sent. It never errors.
  - If the test set shows tool calls failing on the candidate models, drop the tool and pick sections on the box by route and front-matter keywords.
- **The rules in the prompt:**
  - Reply in the user's language and script, using the store's words (the `words` setting, such as its word for "Room").
  - You cannot see the store's records. Never state a figure; say which screen shows it.
  - Say "I'm not sure" rather than guess, and for tax or law, suggest an accountant.
  - Never claim to have done anything.
- **`relay-client.ts`.** A plain `fetch` to `${ASSISTANT_RELAY_URL}/v1/chat`.
  - A short connect timeout, so being offline answers fast; a 60-second answer timeout.
  - A 429 from the relay becomes `DAILY_LIMIT_REACHED`.
  - The page's screen and error code, and the app version (`COLDCHAIN_VERSION`), ride in a `meta` field that the relay strips before forwarding.
- **Settings.**
  - A new undated key, `assistant: {enabled, relay_token_enc, relay_token_set}`, added to `UNDATED_SETTINGS_KEYS` (`modules/facility/settings-store.ts`).
  - The token is write-only and encrypted with `encryptSecret`/`decryptSecret` (`common/crypto.ts`), copying the SMTP password handling in `facility.service.ts`.
  - Owner only, through the existing `settings.manage` (`alwaysOwner`).
- **Error counts.**
  - An `onResponse` hook counts 400+ responses per business day (`businessDate()`), route pattern and error code, only while the assistant is on. Codes and routes only, never data.
  - Table `api_error_daily`, migration **0059**, a new table, so expand-only.
  - A tick in the style of `notifications/scheduler.ts` (off under test) sends unsent days to the relay when online and marks them sent.

### On the web: `apps/web/src/components/assistant/`
- **The panel.**
  - A topbar button, "Help / مدد" (`components/layout/topbar.tsx`), opens a right-side `Sheet` (`components/ui/sheet.tsx`).
  - It is mounted in the app layout, so the conversation survives moving between pages, and it is kept in `sessionStorage`.
  - Each answer has 👍/👎.
  - States: off, offline, daily limit reached, answering ("typing…"), error.
  - A permanent footer that says what the scrub guarantees and no more: "Your question goes to a free AI service and to the ColdChain developer. Names this store has on record, and numbers, are removed first."
- **Page context.**
  - `usePathname()` and `document.title`.
  - The last API error's code and message, kept by `lib/api-client.ts` in a small store.
- **Settings → Assistant.** The on switch, the connection code (write-only), and what leaves the store, in plain words.
- **Labels** go through `lib/words.tsx` (Urdu follows the `language` setting).

### The relay: top-level `relay/` (Cloudflare Worker + D1, deployed with the `cf` CLI)
**It sits outside the pnpm workspace on purpose.** `pnpm-workspace.yaml` takes in `apps/*`, the root `build` is `turbo build`, and `apps/api/Dockerfile` copies each workspace `package.json` and then runs `pnpm install --frozen-lockfile`. So a Worker under `apps/` would join the CI build and the Docker install. `relay/` has its own `package.json` and lockfile. It goes in `.dockerignore`. `scripts/package-client.ps1` copies a fixed file list, so it already leaves it out; confirm when building.

- **`POST /v1/chat`.**
  - Bearer store token, checked by SHA-256 hash in D1; the store must be enabled.
  - **A daily request counter in D1**, matching the free account's limit. Once it is spent, the relay answers `DAILY_LIMIT_REACHED` without calling upstream.
  - Builds the upstream chat-completions request from the box's messages and sends it to the **ordered upstream list**, `UPSTREAMS` (config: URL, model, key secret name). It starts with an OpenRouter free model.
  - It fails over to the next upstream **only on 5xx or a provider error**, never on a 429. OpenRouter's free limit covers the whole account, so every OpenRouter model would answer 429 too.
  - Records an insight row: store, version, screen, error code, the scrubbed last question, time.
  - Returns the answer with the insight id.
- **`POST /v1/feedback`** and **`POST /v1/error-counts`**: small intakes, idempotent.
- **`/admin`.** Behind Cloudflare Access, so there is no auth code.
  - Stores: create (the token is shown once), disable.
  - Questions by screen, store and day, with 👎 first.
  - Top error codes across stores.
  - Plain server-rendered HTML.
- `ponytail:` one shared daily quota. Add per-store shares when a second store joins.

### Safety rules (each pinned by a test)
- The outgoing request body never contains a party name, phone, CNIC, plate, lot or receipt number, marka, or a digit run of 3 or more from the facility's fixtures. Urdu-script names are included.
- No route on the box sends store records to the relay; the only outgoing text is scrubbed.
- An assistant failure never fails or slows another API route.

## Implementation steps

**Setup.** Branch `feat/assistant-1` from `main`, in a worktree at `C:\wt\cold-store-assistant`. Run heavy jobs one at a time and detached (8 GB box).

1. **Design doc.** Save this design as `docs/33_assistant.md`. Add it to the CLAUDE.md doc map.
2. **Shared.** The `assistant.use` permission; the `assistant` settings schema in `packages/shared`.
3. **Migration 0059.** `api_error_daily`.
4. **Box module.** The controller, `scrub.ts`, the guide loader and route matching, `relay-client.ts`, settings, the error-count hook and tick; registered in `app.ts`, with the tick started in `server.ts` beside `startNotificationScheduler`.
5. **The guide.** Write the sections from the as-built sources. Check each workflow against the running app. Flag the Urdu glossary for native review.
6. **Web.** The panel, the topbar button, page context and the last-error store, Settings → Assistant.
7. **Relay** (`relay/`, outside the workspace). The Worker, the D1 schema, the daily counter, upstream failover, insights and feedback intake, the admin pages.
8. **Docs.** `PROGRESS.md`, `TESTING.md`, `docs/33` "as built"; a memory entry.

**Reuse:**
- `encryptSecret`/`decryptSecret` and the SMTP write-only pattern;
- `UNDATED_SETTINGS_KEYS`;
- `requirePermission` and `can()`;
- the scheduler pattern;
- `AppError`;
- `businessDate()`;
- `components/ui/sheet.tsx`;
- `lib/words.tsx`.

## Verification
- **Unit tests:**
  - `scrub`:
    - English, Roman Urdu and Urdu-script names, including employees and `collected_by`;
    - phones, CNIC and plates;
    - amounts, including Urdu digits and "1,50,000";
    - lot numbers;
    - a short name ("Ali") inside other words left alone;
    - placeholders swapped back into the answer;
  - the role's screen list (a guard's list holds no dues or count screens);
  - guide route matching;
  - the write-only token;
  - relay: token check; the daily counter refuses without calling upstream; failover on 5xx but not on 429; `meta` stripped before forwarding;
  - the web panel's states.
- **Integration tests** (a stub relay, a local HTTP server):
  - off gives `ASSISTANT_OFF`;
  - relay down gives `ASSISTANT_OFFLINE` within a few seconds, and other routes are unaffected;
  - 429 gives `DAILY_LIMIT_REACHED`;
  - **the body the stub receives holds none of the fixture's identifying values**;
  - a role without `assistant.use` is refused;
  - the error counter counts while on, not while off, and the tick sends once.
- **Gates:**
  - `pnpm build`, typecheck and guardrails;
  - api unit tests, then the integration suite in folder groups;
  - web unit tests;
  - migration repair.
- **The test set: the go/no-go before any store sees it.** Run it before any store is switched on, because it uses the same daily quota.
  - 30 real questions across roles, in English, Urdu script and Roman Urdu, including accounting ideas and error troubleshooting.
  - Run on 2 free candidates within the free quota, spread over a few days.
  - Graded: correct for this version, no invented figures or rules, right language.
  - A native Urdu speaker reviews the Urdu answers.
- **Browser pass** (Haiku subagent, on a dev facility):
  - switch it on;
  - ask in each language;
  - follow a workflow across pages;
  - trigger an error and ask about it;
  - pull the network cable;
  - check the relay page shows the scrubbed question.

  Clean up afterwards.

## What the owner does
- **A free OpenRouter account** (no purchase). The API key goes in as the Worker secret. Allow the chosen free model's provider in the privacy settings; only scrubbed text is sent.
- **Cloudflare:** deploy the Worker, pick its address, and put an Access policy on `/admin`.
- **Per store:** create its token on `/admin`, then enter it under Settings → Assistant and switch it on.
- **The native Urdu review**, and the release promote when ready.

## Later (each its own plan when wanted)
- **Capacity:** Groq as a second free upstream. Each request then has to fit in 8K tokens.
- **Lookups with names hidden.** Needs the one-time $10 OpenRouter credit (1,000 requests a day) or a paid model.
- **Doing tasks**, by opening prefilled forms.
- **Accounting review on real figures.**
- **Streaming.**
- **Per-store quota shares.**

## As built (2026-12-17, branch `feat/assistant-1`)

**Where it lives**
- Box: `apps/api/src/modules/assistant/`.
  - `scrub.ts` is the trust boundary: a word trie of the names the store holds and of each word in them, plus a `\p{Nd}` rule for every number; placeholders `[name N]` and `[num N]`, restored in the answer.
  - `guide.ts` and `guide/*.md` (17 sections, shipped beside the compiled loader by `scripts/copy-templates.mjs`).
  - `prompt.ts` (the six rules, the role and its screens, the guide sections for the page, the table of contents, the `read_guide` tool).
  - `relay-client.ts`, `assistant.service.ts`, `assistant.controller.ts` (`POST /v1/assistant/ask`, `POST /v1/assistant/feedback`, `GET /v1/assistant/status`).
  - `config.ts` (the owner's switch and the write-only relay token in `settings.assistant`).
  - `error-counts.ts` (the onError hook, migration 0059 `api_error_daily`, and the ten-minute sender).
- Web: `components/assistant/` (the panel and the Help button), `lib/last-api-error.ts`, `lib/assistant-storage.ts`, Settings → Assistant.
- Relay: `relay/`, a Cloudflare Worker with D1, outside the pnpm workspace. See `relay/README.md` for deploying it.
- Test set: `scripts/assistant-eval/` (30 questions and `run.mjs`).

**Where it differs from the design above**
- **No conversation is stored on the box.** The web panel keeps it per person in `sessionStorage` and clears it on sign-out.
- **No generated error-code catalogue.** The page sends the exact message the person saw, and the guide's `common-refusals` section covers the frequent codes.
- **Error counts come from an `onError` hook, not `onResponse`.** Only the error object carries the code. A refusal sent without throwing is not counted.
- **Everything client-supplied is scrubbed.** That covers the screen labels and links, the store's renamed words and the error code too.
- **What the scrubber removes** (wider than the design, after the final review):
  - each word of a recorded name on its own, so "Aslam" goes when the record says "Haji Muhammad Aslam & Sons";
  - every number, whatever its length, except the step numbers of a list ("2." at the start of a line);
  - a marka of letters and digits, whole;
  - names typed with Arabic-keyboard letters or vowel marks.
- **What it does not remove** (Settings → Assistant says so): a name spelled differently from the records, a name of two letters, a name that is also an everyday word, and an amount in words. Everyday words are a short list in `scrub.ts` plus the guide's own vocabulary; a test keeps common first names out of the guide. A whole name typed with more than 4 characters between its words is removed word by word.
- **Names are read afresh for each question,** not cached: a client added a minute ago is covered. They are the store's own name, clients, staff, sign-ins, owners, drivers, collectors and markas.
- **The conversation is sent as strict turns.** Several free models refuse one that does not start with the person and then alternate, so a question that got no answer is joined to the next one.
- **The relay records a question before checking the quota,** so a question refused for the daily limit still reaches `/admin` (status `limit`). A per-minute 429 from OpenRouter answers 503 `UPSTREAM_BUSY` (status `busy`), which the store shows as "Help cannot be reached right now".

**The final review (2026-12-23)**
- One fresh reviewer read the whole branch and said it was not ready. Every critical and important finding was confirmed, then fixed test-first, one commit per area.
- **Critical:** the error-count sender read `facilities` with no store context. In production row-level security refuses that, and the unhandled rejection ended the API process every ten minutes, even with Help off. The integration suite runs as the table owner and cannot show it; a unit test with a client that behaves like row-level security now does.
- **Critical:** parts of names and numbers under three digits left the store, although the panel said names and numbers are removed.
- **Important:** the last refusal outlived the sign-out, so on a shared PC the gate guard could be told a count. It is forgotten at sign-out.
- **Important:** a malformed model reply answered 500, a failed second request lost the first answer, and an answer over 4,000 characters broke the questions after it.
- **Checked live under row-level security (2026-12-24):** the real API on the scratch database, with the policies forced on `facilities` and `users` as they are in production. Status, a question from the guard, the scrubbing of staff, client and store names, and the count of a refusal all worked; a read with no store context saw nothing, which proves the policies were on.
- **Deferred:** `/admin` cannot switch a store back on; insights are kept without a time limit; an expired session leaves the conversation in that tab's storage (it is kept per person, so the next person does not see it).

**Before the release that ships Help (owner)**
- Set `DEFAULT_RELAY_URL` in `apps/api/src/modules/assistant/relay-client.ts` to the relay's address. Empty means "not connected".
- Deploy the relay per its README. The installed `cf` v0.15.0 builds the Worker bundle but stops at its own packaging step (it expects Build Output v0, and the current Vite plugin writes v1), so update `cf` first.
- Run the test set on the two free candidates (and by hand, one conversation of seven or more questions, and one that goes on after the internet was off), record the scores here, pick the model, and have a native Urdu speaker read the answers.

**Gates (2026-12-23 and 24, after the review fixes):** api 398 unit + 1,215 integration (4 skipped), web 584, relay 15; typecheck, build, guardrails. Migration repair passed on 2026-12-18; no migration has changed since.

**Browser pass (2026-12-18, one-off Playwright in real Chromium; the Chrome extension was not connected), against the real API and web build with a stub relay that logged what it received:** 14 checks passed. Settings saved the code and showed only "Saved". Questions were answered on the Dispatch Desk, Lots and a lot page in English, Roman Urdu and Urdu. The conversation followed across a page change and a full reload. The refusal on the page (LOT_NOT_FOUND and its message) went with the question, and the lot id became `:id`. 👎 reached the relay. With the relay stopped, the offline message showed and the API kept answering. A guard signing in after the owner saw an empty panel. The relay log held the party name, the amount 1,50,000 and the phone only as `[name 1]`, `[num 1]`, `[num 2]`.

**Browser pass after the fixes (2026-12-24, same method):** 17 checks passed. New: a client's first name typed alone with "5 lakh" and "45 bags" reached the relay only as placeholders and came back in the answer; after the owner was refused and signed out, a guard signing in on the same tab, with no page load in between, sent no refusal; the new "cannot be reached" message showed with the relay stopped.

**Test set results:** not run yet (owner's step).
