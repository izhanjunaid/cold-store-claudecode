# 32 — Redesign plan and progress

Written 2026-11-16. This is both the plan and the progress file. A later session continues from the "Progress" table at the end.

Read with `docs/29_domain_brief.md` (how the trade works), `docs/30_questionnaire.md` (what is still to be confirmed) and `docs/31_module_audit.md` (what is wrong; finding IDs such as T-1 refer to it).

**Status: built and released.** Stages 0 to 10 are merged (PRs #53 to #63), released as v0.10.0, and promoted to `:stable` on 2026-12-15. What is still open is in section 7.

## 1. The aim

Three things, in this order.

1. **Correct.** Fix the places where the software loses or doubles money, or fails.
2. **Mouldable.** Every rule that differs between stores becomes a dated setting. A new store starts from a template.
3. **Proven.** Three different stores, set up by settings alone, each run through a whole season by automated tests. Old data moves across with nothing lost. Speeds measured before and after.

## 2. Design decisions

Each decision is stated once here and used by every stage.

### 2.1 Keep the core
The accounting core, the stock-holding rules, the gate, and the update pipeline are right (audit, "What is right"). They are not rewritten. The redesign changes what feeds them.

### 2.2 One dated settings store
- A new table holds setting **versions**: store, setting name, value, the date it takes effect, who saved it, when, and a note.
- Code reads a setting **for a date**: the business date for a live rule, the document's date for a bill or receipt.
- Saving a setting never changes an old version. It adds a new one. "From 1 July the rate is X" is one new version dated 1 July.
- Every save also goes to the audit log, as today.
- The Settings screen shows, for each setting, what is in force, what is coming, and its history.
- Secrets and internal state (mail password, notification state) stay where they are. They are not business rules.

### 2.3 Papers keep what they used
A bill, receipt, slip or journal entry stores the rate, tax, wording choices and numbers it was made with. This is already true for bills and payslips. It becomes the rule for every paper. A settings change cannot alter a past paper or a posted entry, because nothing re-reads settings for the past.

### 2.4 Units belong to the goods
- Each kind of goods gets a unit name in English and Urdu (bag, crate, carton), an optional weight per unit, and a space factor (how much room one unit takes, so a room can hold a mix).
- Screens and papers show the unit of the goods, never the fixed word "bags".
- The database columns named `…_bags` keep their names and now mean "units". Renaming about sixty columns on a live product adds risk and changes nothing a user sees.
- The goods list and its revenue accounts are chosen per store. The fixed link from the names POTATO, APPLE, ONION, KINNOW to accounts is removed for new goods.

### 2.5 One rent engine, simple setup
- The existing tariff calculator becomes the only rent calculator. The three older rent types are expressed as tariff rules inside it. Existing plans keep producing exactly the same amounts; a test proves it bill by bill on the generated season.
- Setup is one question, "How do you charge?", answered by picking a card: per season; per month; half month then months; per day. Each card asks only for prices and shows example bills at once. The full rule builder stays behind "Custom rule". This is the redesign the client asked for after v0.7.0.
- A client can have his own rate: a rate plan chosen for that client (and goods). The arrival screen picks it without the munshi choosing.
- A new rate from a date is a new version of the plan. A lot keeps the version it arrived under.
- One rounding rule for every rent type.

### 2.6 Rent is tracked per lot, so it is billed once
This is the one change at the root of billing, and it is what fixes the two Critical rent errors properly.

- Each lot records **how far its rent has been billed** (a date), and whether a season fee has been billed.
- Every bill for rent moves that date forward. The next bill starts from it.
- At a change of owner, the store's setting decides: **the seller is billed up to that day**, or **the buyer takes the lot with its unbilled rent**. Either way the new lot carries the right starting point, so nothing is lost and nothing is billed twice.
- This also makes new billing moments possible without double counting: a bill at season end, a monthly bill for khata clients, and a close-out bill for goods nobody collects.

### 2.7 When money is asked for is a client term
- Each client has payment terms: **pays before goods leave**, or **khata** (with a limit and a settling period). Khata uses the existing standing-credit check; it is no longer an exception a manager grants by hand.
- **Advance at arrival** is a receipt tied to the lot, suggested as a percentage the store sets, and applied automatically to that lot's bills. It is not a bill.
- **Arhti pays**: a store setting makes a farmer's lots bill to his arhti by default, and the arhti gets one statement for all his farmers.
- **Peshgi** can name the lots that secure it. It is counted in what the client owes and shown on his statement. A setting decides what happens when secured goods leave unpaid: allow, warn, or need a manager. An optional limit per unit.

### 2.8 Tax as dated rules
- A store has zero or more tax rules. Each has: a name, the authority (for example PRA), a rate, a start date, whether it applies to all goods or named goods, which charges it applies to, and whether prices include it.
- No rules means no tax. This is the normal case.
- A bill line stores the rule and rate it used.
- The fixed default of 18% is removed. A store that has tax turned on today keeps its present rate as its first rule, so nothing changes for it.
- Templates carry the provincial rates found in the research, each marked "confirm with your tax adviser before use".

### 2.9 Papers, numbers, words, language
- **Store header** on every paper: name, address, phone, logo, tax numbers.
- **Per paper**: which optional fields print, how many copies and what each copy is called, language (English, Urdu, both), footer text. These are choices from fixed blocks. There is no template language.
- **Numbers**: each paper has a pattern (prefix, date part, width) and a next number, so a store can continue its own series.
- **Words**: screens read their words from a word list in English and Urdu. A store can override a word ("Room" to "Chamber").
- The PDF engine is kept running between prints instead of starting for each one.

### 2.10 Fields, approvals, roles
- **Fields**: for a fixed list of optional fields on the arrival, withdrawal and party forms, a store sets each to hidden, optional or required. Weight is one of them; its default stays optional.
- **Approvals**: the dispatch switches are gathered on one "How this store dispatches" page with plain choices.
- **Roles**: the rules that are fixed by rank today (rough book access, backdating, gate overrides) become permissions in the existing matrix. Their defaults stay as they are.

### 2.11 One extension point
For the rare rule that settings cannot express, a rent or charge calculation can be a **named calculator** in the one codebase, chosen by a setting, with its own tests. No client-specific copies and no "if this client" branches.

### 2.12 Templates and import
- A **template** is a data file: settings, goods and units, rooms, rent cards, charges, paper choices, roles. Setting up a new store applies one, then the owner adjusts.
- **Import** from spreadsheet files: clients, stock already in the rooms, unpaid bills or khata balances with their dates, peshgi outstanding.

### 2.13 What will not be built
- The store's own trading stock (owner decision).
- More than one store in one installation, other currencies, other time zones.
- Rent by weight, booking of space, bardana sales, markup on peshgi, selling for a client: each waits for the questionnaire. If confirmed, it joins the stage named in section 3.
- Creating new named roles. The permission matrix already lets a store reshape the six roles.

## 3. Stages

Each stage is one or more pull requests, leaves every test passing and `pnpm build` green, and ships expand-only. After each stage the app works. Work can stop between any two stages.

For every stage: **what a client will notice** is listed, because existing clients must not be surprised.

### Stage 0 — Stop the losses (fixes only, no redesign)
Fixes: F-0 (dashboard and aging fail on a big store), T-1 and T-2 (rent on change of owner, as a contained fix ahead of 2.6), A-1 and P-2 (peshgi shown on the statement and counted in what a client owes), F-1 (replace the false benchmark with the timing script), lot search speed, paging for the general ledger.

Tests: a failing test first for each. The aging test runs on more than 33,000 bills.

Clients will notice:
- A partial change of owner now makes a bill to the seller for the rent up to that day.
- A full change of owner on seasonal rent no longer charges the season to both seller and buyer.
- A client's statement and "amount owed" now include his peshgi. A truck of a client with unpaid peshgi may need a manager at the gate where it did not before.
- The dashboard keeps working as the store grows.

**Stage 0 as built (2026-11-16, branch `redesign/stage-0-stop-losses`).** The owner said "go ahead" without answering section 5, so the recommended defaults were used: the seller is billed at a change of owner.

| Fix | What was done | Test |
|---|---|---|
| F-0 dashboard and aging fail on a big store | The aging read is one database statement that returns only what is still open. | `receivables-scale.integration.test.ts` (33,000 bills) |
| T-1 partial change of owner loses rent | The seller gets a draft bill for the rent on the bags sold, from the start of his billing period to the transfer date. | `ownership-transfer.integration.test.ts` |
| T-2 season rent charged twice | New lot field `season_fee_billed` (migration 0047). It is set when the seller is billed a season fee at a transfer. A withdrawal and the monthly revenue accrual charge no season rent on such a lot. The migration marks lots already transferred in full on a seasonal plan. | same file, full and partial |
| A-1, P-2 peshgi left out | A client's credit exposure adds his unpaid peshgi. The statement keeps its rows and closing balance (they still tie to the ledger) and adds "Peshgi unpaid" and "Total owed". | `receivables-read-model.integration.test.ts` |
| Lot search speed | Text-search indexes (migration 0048) and owners resolved to ids first. | existing lot search tests |
| F-1 false benchmark | `scripts/perf-baseline.ts` removed. `pnpm perf:time` runs `scripts/perf-time.mjs`. | |

Measured on the same generated season (median, this 8 GB machine): lot search 315 ms → 37 ms; dashboard: server error → about 2 s; receivables aging: server error → about 3 s. The database statement behind both takes 1.3 s; the rest is the report code around it.

Checked on 2026-11-16: API integration tests (1,067 passed, 4 skipped, run in parts because the machine ran short of memory on a single run), API unit tests 306, web tests 524, `pnpm build` green.

Left for later, with the reason:
- **Paging the general ledger.** The screen exports its rows to a spreadsheet file, so paging needs the export reworked too. One month of the farmers' account is 1.5 s; a full year is 8 s and 16 MB. Moved to Stage 10's speed work.
- **The dashboard at about 2 s and aging at about 3 s.** They still add up the whole season to find what is open. Stage 3 (rent tracked per lot, bills that know what is still open) removes the cause.
- **Monthly rent at a change of owner.** Seller and buyer are each billed their own period rounded up to whole months, so a lot sold mid-month pays one month more in total than a lot that was not sold. This is how a full transfer already worked. Stage 3 settles it with the "billed up to" date.
- **T-3** (the seller's bill stays a draft until someone finalises it) is unchanged. It now applies to partial transfers too. The dashboard lists these drafts.
- If a seller's draft season bill is later deleted, the lot stays marked as season-billed. Stage 3 replaces the mark with the bill itself.

### Stage 1 — Dated settings (2.2, 2.3)
Build the settings store and the dated read. Move each existing business setting into it as a first version dated before any data. The Settings screen gains "from date" and history.

Migration: copy, do not move. The old field stays filled for one release so a rollback still works.

Tests: a setting changed from a future date does not affect a bill dated before it; history is kept; audit log written.

Clients will notice: a "takes effect from" date and a history on the Settings screen. No rule changes.

**Stage 1 as built (2026-11-17, branch `redesign/stage-1-dated-settings`, on top of Stage 0).**

- New table `facility_setting_versions` (migration 0049): one row for each saved change of a business setting, with the day it takes effect, who saved it, when, and a note. Every row goes to the audit log.
- The stored settings (`facilities.settings`) stay "what is in force now". This differs from the first sketch in 2.2 ("existing values become version 1"): no copy is made at update time. Instead, the first time a setting is changed, the value it replaces is stored as a "before" row. The reason: about 17 test files, the installer and the previous version of the app all write or read the stored settings directly, and they keep working unchanged.
- A change dated today applies at once. A change dated ahead waits and is applied on its day (checked whenever settings are read or saved, and by the background timer). A past date is refused.
- Saving the Settings screen without changing a value writes nothing to the history.
- The code reads settings through one function, `settingsOn(store, day)`. A bill reads the tax in force on the bill's own date. A payroll run reads the rules of the month it pays. Live rules (backdating limit, solo dispatch, weights, capacity warning, surcharge, cash tracking) read today.
- Mail and notification settings and the permission overrides carry no date. They are not business rules.
- The Settings screen has "Takes effect from", a note, a list of changes that have not started yet, and a history.

Tests: `dated-settings.integration.test.ts` (applies today, keeps the old value, audit log, no version when nothing changed, waits when dated ahead, past date refused, applied on its day, a bill dated before the change is not affected) and three tests on the Settings screen. Checked: API integration 1,073 passed (4 skipped), API unit 306, web 527, `pnpm build` green.

Known limits:
- Five places that only choose how numbers are printed (`number_format` on PDFs) still read the stored settings directly. They show today's value, which is right for a print made today.
- A change dated ahead cannot be deleted. To cancel it, save the old value again for the same date; the later save wins.
- A setting written straight into the database (not through the screen) has no history row, so a read for a past day returns the current value for it.

### Stage 2 — Goods and units (2.4)
Unit name, weight per unit and space factor on goods; the goods list and revenue accounts per store; every screen and paper shows the goods' unit; room capacity counts mixed goods.

Migration: every existing kind of goods gets unit "Bag" or its present label and factor 1, so capacity and counts read exactly as before.

Clients will notice: "Crates" where goods are in crates. Nothing else.

**Stage 2 as built (2026-11-18, branch `redesign/stage-2-goods-units`, on top of Stage 1).**

- Each kind of goods has: the unit it is counted in ("Bags", "Crates"), the name of one unit, its Urdu name, the weight of one unit (information only), and the room one unit takes (migration 0050). Existing goods keep their unit and get "room one takes" = 1, so every count and capacity reads as before.
- A room's fullness is now units multiplied by "room one takes", added up in one place. A room of 100 holds 150 crates that each take half the room of a bag, and then 25 bags.
- Screens: a count beside one kind of goods shows its unit. A total shows the shared unit, or "units" when the store's goods differ. Column headings and messages that said "Bags" now say "Quantity" or "stock".
- Papers: the storage receipt, dispatch note, change-of-owner paper and placement slip print the goods' unit. The dispatch note now also prints the name of the goods, which it left blank before.
- The goods screen has the new fields and an "Edit unit" form.
- The revenue account of a kind of goods can be chosen when it is created or changed, and must be one of the store's revenue accounts.

Not done in this stage, with the reason:
- The goods list is not made "per store" in the database. One installation serves one store (2.13), so the list already belongs to that store.
- The words "per bag" on the rent screens and on service charges are left for Stage 3, which rebuilds those screens.
- The revenue account can be chosen through the API only. The goods screen has no picker for it yet.
- Database columns named `..._bags` keep their names (2.4).

Tests: `goods-units.integration.test.ts` (unit fields, revenue account must be a revenue account, a mixed room), `units.test.tsx` (the unit word on screens), a receipt test for "Crates". Checked: API integration 1,076 passed (4 skipped), API unit 308, web 533, `pnpm build` green.

### Stage 3 — Rent (2.5, 2.6)
One engine; the "How do you charge?" cards; a client's own rate; dated plan versions; rent tracked per lot; the change-of-owner choice; bills at season end and by period.

Migration: each lot's "rent billed up to" date is worked out from its existing bills. A check compares, for every lot in the generated season, the rent already billed with what the new engine says was billable; they must agree.

Tests: the same season billed by old and new code gives the same total per client. Partial withdrawals, transfers and period bills never bill a unit-day twice or miss one (checked by adding up unit-days).

Clients will notice: a new rent setup screen. Existing plans work unchanged. New options appear but are off.

**Stage 3 as built (2026-11-19, branch `redesign/stage-3-rent`, on top of Stage 2).**

- **Rent can be billed for a period, with the goods still in the room** (migration 0051). One action bills one lot, every lot of one client, or every lot, up to a date: the month-end bill of a khata client, the season-end bill, the bill for goods nobody collects. The bills are drafts and are finalised like any other. "Bill rent to today" is on the lot page and the client page.
- **No day is billed twice.** Every rent bill is "what the whole stay costs per unit, less what the lot's period bills already charged". However a stay is billed in parts, the parts add up to what one bill at the end would have been. This holds for every rent type. What was billed is read from the lot's period bills that are not void, so cancelling a bill needs no second correction.
- **The store chooses what happens to rent at a change of owner** (Settings): the seller is billed up to that day (as before, the default), or the buyer takes over the rent and pays everything not yet billed when the goods leave.
- **A rate agreed with one client** (migration 0052). A rate plan can name a client. The arrival form hides other clients' rates and picks his own without the munshi choosing. The server refuses a lot on another client's rate.
- **"How do you charge?"** on the rent setup screen: per season, per month, half a month then months, per day, custom rule. Each card asks only for a price, named in the unit of the goods, and shows worked example bills for 100 units. The full rule builder shows only behind "Custom rule".
- **A new rate from today**: "Save as a new rate" in the edit dialog makes a copy of the plan at the new price for new arrivals and closes the old plan to new arrivals. Lots already stored keep the price they arrived under.

Differences from the plan, with the reason:
- **The three older rent types were not rewritten as tariff rules.** They stay as they are inside the one function that every bill already goes through. Rewriting them risks a changed amount on some existing bill (the two forms treat a zero-day stay differently) and gives the user nothing. The "one engine" aim is met at the point that matters: one function prices every rent bill.
- **No "rent billed up to" date is stored on the lot.** The amount already billed per unit is worked out from the lot's period bills instead, which cannot go stale.
- **Period bills are refused while monthly revenue accrual is switched on.** The accrual already books rent month by month; the two together would count rent twice. No client has accrual switched on. Joining the two is left for the accounting pass of Stage 10.
- The words "per bag" on service charges and on the rule builder are unchanged.

Tests: `rent-period-bills.integration.test.ts` (parts add up for monthly and seasonal rent, a cancelled bill is owed again, partial withdrawal after a bill, a client's lots at once, both change-of-owner rules), `client-rate.integration.test.ts`, four card tests on the rent setup screen. Checked: API integration 1,087 passed (4 skipped), API unit 308, web 537, `pnpm build` green.

### Stage 4 — Client terms, arhti, peshgi (2.7)
Payment terms on the client; advance at arrival; arhti default and combined statement; peshgi tied to lots, with the leave rule and the limit.

Migration: every existing client becomes "pays before goods leave"; a live standing approval becomes khata terms with the same limit. Peshgi leave rule starts at "warn".

Clients will notice: a warning on the desk when goods secured by unpaid peshgi are withdrawn.

**Stage 4 as built (2026-11-20, branch `redesign/stage-4-client-terms`, on top of Stage 3; PR #57).**

- **Peshgi against stock** (migration 0053). A peshgi can name the lots it is given against. One that names no lot is held against all the client's goods; every existing peshgi is read this way.
- **The store's rule when such goods are booked to leave** (Settings): let them leave and say nothing; warn the desk (the default); or a manager must book it. The withdrawal form shows the warning. It never shows the amount, because the munshi may not see what a client owes.
- **A limit per unit** (Settings, optional): the most the store lends against one unit of the goods a peshgi names.
- **Arhti pays** (Settings, off by default): a lot of a farmer who has an arhti is billed to that arhti unless the arrival form names someone else. The arhti's statement then carries the bills of all his farmers.
- **Khata**: the existing standing credit on the client page already is khata terms (a limit, an end date, settled later, goods leave without a manager). It is now named "Khata (running account)" and worded that way. No client data changed.

Not done in this stage, with the reason:
- **Advance rent at arrival.** Tying an advance to a lot and applying it by itself changes what the dispatch checkout collects, and that checkout has its own money rules that must be reworked with care. The owner's own store does not take advances. It is held until the questionnaire shows a store that does, and is listed under Stage 8.
- **A "pays before goods leave / khata" field on the client form.** Not needed: a client with no khata already pays before his goods leave.
- **The gate guard is not told about peshgi.** The guard counts blind and checks payment of the bills on the truck; the desk is where the warning belongs.

Tests: `secured-stock.integration.test.ts` (lots named, the limit, the three leave rules, no amount shown, arhti billing on and off). Screen tests updated for the khata wording. Checked: API integration 1,095 passed (4 skipped), API unit 308, web 537, `pnpm build` green.

### Stage 5 — Tax (2.8)
Dated tax rules; per-line tax; client tax numbers on screens and on the bill; price-including-tax option.

Migration: a store with tax on gets one rule at its present rate from the beginning. A store with tax off gets none.

Clients will notice: nothing, unless they open the new tax settings.

**Stage 5 as built (2026-11-21, branch `redesign/stage-5-tax`, on top of Stage 4; PR #58).**

- **Tax on bills is a list of rules** (Settings). Each rule has the name printed on the bill, the authority it is paid to (PRA, SRB, KPRA, BRA), a rate, and the goods it applies to: all goods, or only those ticked. A province that exempts the storage of fresh produce ticks the other goods. No rule means no tax, which is the normal case.
- **Rules are dated** because they are a business setting (Stage 1): to start 8% on 1 July, change the rate and set "Takes effect from". A bill reads the rules in force on its own date, for its own goods.
- **The bill keeps the rule's name** (migration 0054). The bill page and the printed bill show it. Bills made before show "GST" as they did.
- **The silent 18% default is gone.** A store that is registered and never typed a rate was charging 18%; the update writes 18 into that store's settings, so its bills do not change. A store on the old switch and rate is read as one rule named "GST".
- **A new store with a tax number is no longer switched to charging tax** by the installer.

Not done, with the reason:
- **"Which charges a rule applies to" and "prices include tax".** Every charge on a bill is taxed at the bill's one rate, as today. Splitting the rate by line means changing the one function all bills are priced through, and no source or client has asked for it. Both wait for a store that needs them.
- **Tax rules are not a separate table.** They live in the dated settings, which already give them a start date, an author and a history.
- The provincial rates found in the research are not pre-filled. They go into the store templates of Stage 9, each marked "confirm with your tax adviser".

Tests: `tax-rules.test.ts` (no tax, the old single rate, all goods, listed goods, two rules), `tax-rules.integration.test.ts` (a real bill under a rule, the name kept after a rename, exempt goods, a rate that starts on a future day, a malformed rule refused), three tests on the Settings screen. Checked: API integration 1,100 passed (4 skipped), API unit 313, web 540, `pnpm build` green.

**Pushing is blocked (2026-11-21).** GitHub refuses pushes and new pull requests for this account with "You must verify your email address" (github.com/settings/emails). Only the owner can do that. Stages 4 and 5 are committed on this machine on `redesign/stage-4-client-terms` and `redesign/stage-5-tax`. Unblocked on 2026-12-01: the owner verified the email, and Stages 4 to 10 were pushed as PRs #57 to #63.

### Stage 6 — Papers, numbers, words, language (2.9)
Store header; per-paper choices; number patterns; the word list in English and Urdu with store overrides; the PDF engine kept running.

Order inside the stage: papers and numbers first; then Urdu and word overrides on the munshi's screens (arrival, withdrawal, dispatch desk, gate, client page); then the remaining screens.

Migration: number patterns are set to today's formats and continue from the last number used.

Clients will notice: their address and phone on papers once entered. Faster printing. A language choice.

**Stage 6 as built (2026-11-22, branch `redesign/stage-6-papers`, on top of Stage 5; PR #59).**

- **The store's own details on every paper.** Address, phone and tax number, as typed on the Settings screen, print in one line under the store's name on ten papers. A store that typed none prints as before.
- **Printing is faster.** The print engine is started once and kept running, and no longer waits for a network that the papers never use. Measured on the dev box with a real print: a storage receipt went from about 4 seconds to about 1.3 seconds, and the PDF is the same size byte for byte. (The audit said the print engine could not run on this machine. That was wrong; it runs.)
- **A store's own document numbers** (Settings, "Document numbers") for the lot, the dispatch note, the bill and the receipt: its own code, when the count starts again (never, every year, month or day), the first number, and the digits. A store carries on from its paper book by giving the next number. A number already used is never given again. A paper the store does not tick keeps the built-in numbering, unchanged.
- **Urdu on the munshi's two forms** (arrival and withdrawal). Each person switches the language for himself from the menu under his name; the store sets the default. A label with no Urdu yet stays in English.
- **A store's own word for "Room"** (Settings, "Words on screen").

Not done, with the reason:
- **Urdu is on two forms only**, and the Urdu words are the developer's own. They must be read by a munshi before a client sees them (the same warning as on the questionnaire). The dispatch desk, the lists and the accountant's screens follow once the words are checked; the mechanism (`lib/words.tsx`) is in place, so adding a screen is adding its phrases.
- **"Room" is the only word a store can rename from the Settings screen.** The setting holds any word, but only labels read through `t()` follow it, which today are the two munshi forms.
- **Per paper: which optional fields print, how many copies, copy names, footer text, and the language of the paper.** Not started. The papers already carry Urdu headings beside the English.
- **A logo on papers.** Not started; it needs file upload, which the app does not have.

Tests: `store-number.integration.test.ts` (five), receipt template tests for the contact line, `words.test.tsx` (seven), Settings screen tests for numbering. A real print was run for the engine change. Checked: API integration 1,105 passed (4 skipped), API unit 315, web 549, `pnpm build` green.

### Stage 7 — Fields, approvals, roles (2.10)
Field rules; the single dispatch page; rank rules become permissions.

Clients will notice: nothing by default.

**Stage 7 as built (2026-11-22, branch `redesign/stage-7-fields`, on top of Stage 6; PR #60).**

- **Fields a store hides or requires** (Settings, "Form fields"). A fixed list of the optional fields on the arrival form (variety, marka, vehicle number, quality grade, weight, notes) and the withdrawal form (vehicle number, receiving party, notes). Each is optional unless the store says otherwise. "Must be filled" is enforced by the server too, and the refusal names the field. Weight, and the plate at withdrawal (the gate matches a truck by it), can be required but not hidden.
- **Dating an entry outside the window is a permission** (`entries.backdate`) in the existing matrix, with the same default as the fixed rule it replaces: managers and the owner. The owner can now give it to a munshi, or take it from a manager.
- The dispatch card on Settings is titled "How this store dispatches".

Not done, with the reason:
- **The party form has no field rules.** Its optional fields (second phone, address, Urdu name, CNIC) were not asked about by any source or by the owner. The mechanism (`packages/shared/src/field-rules.ts`) takes a new field by adding one line.
- **Rough book (KATCHI) access stays fixed by rank.** It is an audit control that protects the official books, and the brief keeps rules that protect client data. Third-party release and the gate's manager controls also stay fixed by rank, as before.
- **The dispatch switches are on two cards side by side** ("Dispatch Desk Cash" and "How this store dispatches"), not merged into one page.

Tests: `field-rules.integration.test.ts` (no rule, a required arrival field refused by name, weight required, a required withdrawal field, bad rules refused, the backdating permission granted and taken away), a Settings screen test. Checked: API integration 1,112 passed (4 skipped), API unit 315, web 550, `pnpm build` green.

### Stage 8 — What the trade does and the software lacks
- Shortage and rot: correct a lot's count with a reason, with or without a claim against the store (Q-1).
- Goods nobody collects: mark, close out, bill or write off the rent (X-2).
- Who collected: name and note on every withdrawal (W-1).
- One truck, several lots: one arrival entry with shared truck details and one gate count (S-3, G-1).
- Selling for a client (X-1): built only after the questionnaire answers how it is settled.

Clients will notice: new actions on the lot page and a faster arrival screen for mixed trucks.

**Stage 8 as built (2026-11-23, branch `redesign/stage-8-trade-features`, on top of Stage 7; PR #61).**

- **Count corrections for shortage, rot, a wrong count at arrival, and unclaimed goods** (migrations 0055, 0056; docs/31 Q-1, X-2). On the lot page, the "Inspections" placeholder tab is now "Count corrections". A manager takes units off a lot with the reason, who bears the loss, the day it was found, and a note.
  - **The rent those units owed up to that day is billed** as a draft bill to the client, by the same rule as every rent bill (the whole stay, less what period bills already charged). Otherwise that rent would be billed to nobody, as the partial change of owner was (T-1). The manager may instead not bill it, with a reason.
  - Units booked on a withdrawal that has not left cannot be taken. The racks are trimmed fullest-first, as at dispatch, and the trim shows on the lot's timeline as "Count corrected". A lot corrected down to nothing closes.
  - **Undo** puts the units back on the lot (not placed on a rack) and voids the draft bill. It is refused once the bill is finalised (correct it with a credit note) or once the lot has changed owner.
  - The monthly revenue accrual counts a lot after its corrections.
  - New permission "Correct a lot's count" (`lots.correct_count`), default managers and the owner: a correction is how missing stock could be hidden, so a munshi does not have it unless the owner gives it. The gate guard never sees corrections.
- **Unclaimed goods** use the same action: reason "Nobody collected it", taking all units, which bills the rent to that day and closes the lot. If that bill is never paid, the existing bad-debt write-off applies.
- **Who collected a withdrawal** (docs/31 W-1): "Collected by" on the withdrawal form, printed on the dispatch note (both languages, and on the signature line). "Collector CNIC" is there too but hidden unless the store asks for it: it is personal data and one more box on the busiest form. Both are in the "Form fields" list, so a store can require them.
- **A truck carrying several lots** (docs/31 S-3): "Next lot, same truck" on the arrival form saves the lot and keeps the truck, the date, the owner and the room for the next one.

Not done, with the reason:
- **Money for a loss the store bears.** "Who bears the loss" is recorded, but nothing is posted to the books. Whether a store ever compensates a client is open (questionnaire question 24). If it does, compensation becomes its own document: a new posting to the spoilage expense account (6150, to be added to the system accounts) against the client's own receivable account, on the lot's book, and reversed only through the posting engine.
- **Counting units up** (more found than arrived). Only removals are recorded; a correction entered by mistake is undone instead.
- **One gate count for several lots** (docs/31 G-1). The inward gate pass links to one lot only; joining it to several needs a change to the gate pass, and the guard's count is not compared on arrival today. Not started.
- **Selling for a client** (X-1) and **advance rent at arrival**: still waiting for the questionnaire, as recorded under Stages 4 and 8.
- The dispatch's weight proration does not know about corrections: a lot that lost units to rot reports a weight variance on its later withdrawals. Only stores that weigh are affected.

Tests: `count-correction.integration.test.ts` (12: rent billed, waived with a reason, racks trimmed, reserved units refused, closing at zero, dates, a season billed earlier, period bill + correction + withdrawal adding up to each unit's own stay, undo and its refusals, permissions, the accrual), the collector test, `count-corrections.test.tsx` (4), the arrival form test for "Next lot, same truck". Checked: API integration 1,125 passed (4 skipped), API unit 315, web 555, `pnpm build` green.

### Stage 9 — Templates and import (2.12)
Three templates and the importers.

The three stores, taken from the research:
1. **Potato season store** (Okara/Sahiwal style). Potatoes in bags. One rent per bag for the season with an overstay rule. Farmers pay before goods leave. Peshgi against stock. Seed lots. Urdu papers. No tax. One munshi does the desk.
2. **Lahore fruit and mixed store** (the owner's kind). Apples in crates on half-month-then-months rent; potatoes in bags per month. Arhtis pay for their farmers; regular traders on khata, others pay at the gate. No weights. No tax. Separate desk, manager and gate.
3. **Tax-registered store in Sindh**. Cartons and bags of mixed goods, some processed. Rent per month with weights recorded. Company clients on khata with tax invoices: fresh produce exempt, other goods taxed at the provincial rate. English papers with the store's tax number. Continues its own invoice series.

**Stage 9 as built (2026-11-24, branch `redesign/stage-9-templates-import`, on top of Stage 8; PR #62).**

- **Three store templates** (`packages/shared/src/templates.ts`), from the research:
  1. *Potato season store*: potatoes in bags, one rent per bag for the season then a monthly rent for goods kept longer, peshgi against stock needs a manager at the desk, marka required, Urdu on the munshi's screens, one munshi may finish a paid truck alone (his cash counted), no tax.
  2. *Lahore fruit and mixed store*: apples in crates on half a month then months, potatoes in bags by the month, arhtis pay for their farmers, peshgi flagged at the desk, the desk books only trucks the gate has logged in, no weights, no tax.
  3. *Tax-registered store in Sindh*: onions in bags and frozen vegetables in cartons, weights required, rent by the month, SRB sales tax on the processed goods only, its own bill series, English papers, rooms called chambers.
  - Prices are examples and each says so: the Rs 260 season rent is the figure from a Sahiwal dispute, the labour charges are a 2015 study's assumption, the rest are guesses. The Sindh tax rule says to confirm with a tax adviser.
  - A test checks every template against the schemas the screens enforce and against the chart of accounts, so a later change cannot break a template unseen.
- **"Start from a template"** on the Settings screen, offered only until the store has stored goods or posted an entry. Applying goes through the normal services: the settings through the dated save (with the note "Store template: ..." in the history), goods, rooms, rent plans and charges through their own checks. Anything that already exists by name is kept and reported; applying twice adds nothing. Tested on three fresh stores of their own.
- **Settings → Import**: bring in the old records from spreadsheet files (CSV), in order:
  - *clients* (keyed by phone; a farmer can name his arhti, and arhtis are taken first);
  - *stock already in the rooms* (keyed by the store's own receipt number, migration 0057), with its real arrival date and the rent already paid per unit for the stay, which is not billed again;
  - *peshgi still owed* (keyed by the store's own reference, migration 0058): each becomes a full peshgi loan that can be repaid or written off. Its entry debits Peshgi Loans and credits Opening Balance Equity, not cash.
  - Every file is checked first (a dry run writes nothing) and rows with a problem are listed by number; the good rows go ahead. Every row goes through the same service as the screens, so capacity, client rates, required fields and numbering all apply.

Not done, with the reason:
- **Money clients owe from before** goes in once on the existing Opening balances screen (it also takes cash and bank). There is no file import for it, and the aging report puts all of it at the cutover date: one opening entry cannot keep each old bill's own date.
- **A new store still starts by running the installer** (store, users, chart of accounts); the owner then picks a template on first login. The installer itself was not changed.
- **Goods are shared by the whole database.** On a client box that is one store, so a template sets its goods' units. Where goods of the same name are already in use (only possible in the shared test database), the template keeps them as they are and says so.
- Template room sizes are placeholders, and how much room a crate takes against a bag is left at 1: no source gives it.

Tests: `templates.test.ts` (17), `template.integration.test.ts` (7, three fresh stores), `import.integration.test.ts` (8: dry runs, keys, arhti order, rent already paid through a period bill and a withdrawal, peshgi as a full document with repayment and write-off tied to the ledger, permissions), screen tests for the templates card, the Import page and the CSV reader. Checked: API integration 1,140 passed (4 skipped), API unit 332, web 563, `pnpm build` green.

### Stage 10 — Proof
- **Season tests**: for each template, an automated test sets the store up from the template alone and runs a full season through the API: arrivals, a change of owner, a shortage, withdrawals, bills, receipts, peshgi and its recovery, a settings change mid-season, statements, reports, and the data for every paper. Each ends by checking that debits equal credits, that client balances equal the ledger, and that stock on the books equals arrivals less withdrawals and corrections.
- **Migration proof**: the generated season database, as v0.9.0 leaves it, is updated through every stage. Stock per lot, balance per client and the trial balance are compared before and after and must be identical, apart from the corrections listed under Stage 0.
- **Speed**: `scripts/perf-time.mjs` is run again and set beside the figures in the audit.

**Stage 10 as built (2026-11-28, branch `redesign/stage-10-proof`, on top of Stage 9; PR #63).**

- **Three season tests**, one per template: `apps/api/src/modules/setup/season-potato`, `season-fruit` and `season-sindh` (`.integration.test.ts`). They share a fresh-store helper, `src/test/season-store.ts`.
  - Each makes a store with its own owner, manager, munshi and gate guard, sets it up from its template alone, and brings its clients in through the import.
  - Each runs a season through the API. Every step is done by the person who would do it, so the template's own rules are tested.
  - Every bill and every client's closing balance is checked against a figure worked out by hand from the template's rules, not against what the code computes.
  - At the close:
    - the trial balance balances;
    - the receivables aging and every client's statement agree with the ledger;
    - peshgi on the ledger equals the loans' balances;
    - stock on the books equals arrivals, less dispatches, less corrections, counted from the event tables.
  - Every paper of the season is built from its data.
  - *Potato season store:*
    - a munshi's arrival without a marka is refused;
    - a change of owner bills the seller the season fee on the 40 bags sold (Rs 10,400), and the buyer pays only the month after the season;
    - rotten bags are taken off and billed;
    - the munshi is stopped on goods that secure an unpaid peshgi, until the owner changes the rule to a warning mid-season;
    - labour is added to a bill;
    - peshgi is lent and repaid;
    - the accountant reads the farmers' ledger four lines a page.
  - *Lahore fruit and mixed store:*
    - apples are billed half a month, then months, then days (Rs 90 and Rs 100 a crate);
    - the arhti is billed for his farmer's apples;
    - a month-end bill goes on khata;
    - a rot the store bears is taken off, with its rent waived;
    - the desk is refused a truck the gate has not logged in, until the guard logs it;
    - a new potato rate from today, and the buyer-takes-over rule, are both set mid-season.
  - *Tax-registered Sindh store:*
    - an arrival without a weight is refused;
    - SRB 15% is charged on frozen goods only; onions are untaxed;
    - the rate changes mid-season to 13% from today, and the bill dated before the change keeps 15%;
    - bills carry the store's own series, SI-00001 to SI-00006;
    - a change of owner, a shortage, and a peshgi repaid by bank;
    - the tax collected is on the books.
- **Two bugs the season tests found, fixed with tests:**
  - **A template took effect only from the day it was applied.** On a store that had never traded, an arrival dated earlier was handled by the old settings. On a store with no stock and no entries, a template now counts from the start.
  - **A custom rule that opens with a season fee billed that fee twice at a change of owner**, once to the seller and again to the buyer. It is now owed once, as on a plain seasonal plan, in every bill and in the accrual.
- **Migration proof from v0.6.2**, the version client boxes run (`scripts/migration-proof.sh`).
  - **What it does:**
    - builds a store on v0.6.2's own 35 migrations;
    - copies the generated season into it: 30,000 lots, 48,000 bills, 177,600 ledger lines and 2,005 clients. Foreign keys and the financial guards stay on throughout;
    - adds the rows only an update meets (`scripts/migration-proof-rows.sql`): changes of owner in each shape v0.9.0 left behind, and two tax-registered stores;
    - runs this release's own `db:deploy`, then compares fingerprints taken before and after (`scripts/migration-snapshot.sql`);
    - finally pages the updated store's general ledger with the new code (`scripts/gl-paging-check.mts`).
  - **Results:**
    - all 58 migrations applied, none failed, and the update recorded itself as succeeded;
    - all 15 fingerprints are identical before and after. They cover stock per lot (with its owner, billing party, plan, room and goods), what each client owes per book, the trial balance per account and book, and the bills, lines, payments, allocations, entries, withdrawals, owner history, clients, loans and rent plans;
    - the three migrations that change data did exactly their job and nothing else:
      - 0047 marked only the lot whose season a seller had been billed;
      - 0050 gave every good its unit in English and Urdu (Bag/بوری, Crate/پیٹی);
      - 0054 wrote 18% only into the registered store that had never saved a rate; the store with 17% kept 17%;
    - 0038's balance check validated;
    - the same proof started from v0.9.0 (2026-11-19) gave the same results.
  - **Why 0047 can be trusted on any box:** at v0.6.2 and v0.9.0, the only bill made against a lot without a withdrawal is the seller's bill at a full change of owner, which always writes the buyer's TRANSFER_IN row. Surcharges are excluded by 0047's own condition.
  - **What 0047 does not cover:** it marks plain seasonal plans only. A lot on a custom rule with a season fee that changed owner under v0.7 to v0.9 is not marked, so its buyer would be billed the season fee again. Only a database that ran v0.7 to v0.9 could hold such a lot. Client boxes run v0.6.2, which has no custom rules, so no client is affected.
  - **0036–0046**, which only a v0.6.2 box runs, change data in two places, both safe:
    - the plate columns widen from 20 to 30 characters;
    - 0038 links cleared gate passes to their withdrawals, and validates the balance check with a warning, not a failure, if old data breaks it.
- **The new code on the updated store.** The API was started on the updated copy.
  - Old lots, priced by the new code, came to exactly the hand-worked figure:

    | Lot | History | Bill |
    |---|---|---|
    | MP-A | seasonal; full change of owner; the seller was billed | Rs 0: the season is not billed twice |
    | MP-B | seasonal; full change of owner; the seller's bill voided | Rs 25,000 (100 × 250) |
    | MP-C | the seller's 60 bags left after a partial change of owner | Rs 15,000 |
    | MP-C-T1 | the 40 bags bought in that partial change of owner; v0.9.0 billed the seller nothing | Rs 10,000: the season is owed once |
    | MP-D | monthly Rs 80; bought on 2026-06-01 | Rs 48,000: 180 days is 6 months |
    | a generated seasonal lot | 105 bags | Rs 26,250 |
    | a generated monthly lot | from 2025-12-16, 347 days | Rs 110,400 (12 months) |
  - The trial balance balanced before and after, and the aging agreed with the ledger.
  - A migrated store has no setting-version rows. Its dated settings still read the saved values on any date: registered at 18%, registered at 17%, and not registered.
- **The general ledger pages** (moved here from Stage 0):
  - the screen asks for 500 lines at a time, with 100 or 1000 to choose;
  - the pager shows only when there is more than one page, so a small store's screen is unchanged;
  - totals and the closing balance are always the whole period's; each page's running balance carries on from the lines before it;
  - the CSV export still has every line. Print shows the page on screen, and says so;
  - the API takes optional `page` and `per_page`. Without them every line comes back, as before;
  - **lines are put in a unique order** (the entry, the line number and the line's own id break ties), so no line can fall on two pages or on none. Entries posted together share a creation time. Without the tie-breakers, 2,386 of June's 13,674 lines on the generated season landed on two pages or none, and 16 page starts carried a wrong balance. `scripts/gl-paging-check.mts` checks this on season-sized data, where the fault shows; a small test cannot show it, because three tied rows come back in the same order every time.
- **Speed**: `scripts/perf-time.mjs` on the updated copy, against the audit's figures. The figures are median ms. "After all stages" is the lowest and highest median over three full runs on the same data, to show how much this machine varies.

  | Screen or report | Before (v0.9.0, audit) | After all stages |
  |---|---|---|
  | Lot search (munshi) | 315 | 36–40 |
  | Lot list, active | 31 | 31–49 |
  | Lot page | 9 | 17–23 |
  | Party search | 13 | 15–20 |
  | Party ledger | 19 | 26–34 |
  | Party statement | 18 | 23–28 |
  | Dispatch desk queue | 68 | 70–96 |
  | Dispatch desk trucks | 7 | 6–7 |
  | Waiting for a manager | 14 | 15–17 |
  | Gate, trucks inside | 8 | 8–13 |
  | Invoice list | 16 | 18–25 |
  | Payment list | 14 | 14–20 |
  | **Dashboard** | **fails** | 2,199–2,581 |
  | Report: lot aging | 12 | 13–16 |
  | **Report: receivables aging** | **fails** | 1,814–2,093 |
  | Report: stock by commodity | 13 | 13–14 |
  | Report: seasonal summary | 1,057 | 1,112–1,199 |
  | Trial balance | 184 | 208–267 |
  | Profit and loss | 146 | 147–786 |
  | Balance sheet | 251 | 271–720 |
  | Cash flow | 1,803 | 2,109–2,143 |
  | General ledger, farmers' account, one month, every line (now what the CSV export asks for) | 1,538 (3.3 MB) | 1,767–1,817 (3.3 MB) |
  | General ledger screen, first page of 500 | (no paging) | 571 (123 kB)\* |
  | General ledger screen, page 15 of 500 | (no paging) | 745 (121 kB)\* |

  \* From a fourth run, after paging was built, while the machine was short of memory: in that same run the whole month took 2,841 ms. A page is about a fifth of the whole month's wait and a 27th of its size.

  What this shows:
  - **The munshi's screens stay under a tenth of a second.** Lot search went from 0.3 s to 0.04 s.
  - **The dashboard and the receivables aging, which failed on a store this size, now open in about 2 s.**
  - **The lot page and a client's ledger and statement take a few milliseconds more**, still well under 0.05 s. They now also show peshgi, corrections and client terms.
  - **The owner's reports are about where they were.** Profit and loss and the balance sheet vary most from run to run (see "Not done").

- **The browser walkthroughs (Playwright) now run on GitHub**, in the Proof workflow (`.github/workflows/proof.yml`), because this machine is too short of memory to run them. Their first run (2026-12-01) found one failure from the redesign: Stage 2 renamed the rack field to "Quantity picked from", and the dispatch walkthrough still asked for "Bags picked from" (fixed on Stage 2). It also found nine mistakes in four old walkthroughs (WF-02, WF-04, WF-07, WF-08) that fail the same way on v0.9.0: a lot, loan or invoice number looked for as text when the page shows it twice; old field names (`amount_pkr` for `allocated_amount_pkr`, `id` for `transfer_id`); the room list read without its data envelope; a repayment sent without its required cash account; the accountant adding a surcharge, which needs a manager; and a surcharge expected on the overdue bill, when since docs/25 it is a bill of its own. No app code changed. Result on 2026-12-02: 23 passed, 1 skipped (WF-05, deferred since phase 6).

- **The season tests do not depend on the day they run.** The plain monthly rule counts 30-day months (`Math.ceil(days / 30)`), and both custom-rule templates set `month_counting: 'DAYS_30'`. Every date in the tests is a number of days before today, so the month counts are the same on any run date. Season 1 passed on 2026-11-19 and again on 2026-11-28.

Not done, with the reason:
- **Period bills while monthly revenue accrual is on** stay refused (moved here from Stage 3). To join them, the period bill must take over rent the accrual has already booked. That changes the accounting entries, so it wants the owner's accountant's view against docs/25's invariants first. No client has accrual switched on, and the refusal keeps the books right meanwhile.
- **Statements are a little slower than the audit's figures.** Profit and loss is about 0.25 s, the balance sheet 0.4–0.6 s and the trial balance about 0.23 s, against 0.15, 0.25 and 0.18 s. The queries and their plans are the same as v0.9.0's; the only change on this path is one small settings read. The first timing on the copy matched the audit (0.15 and 0.27 s). This machine varies that much from run to run, so this is not treated as a fault.
- **The season tests build every paper from its data, but do not turn it into a PDF.** Starting the print engine in every test run is slow and heavy on this machine. A real print was checked in Stage 6.
- **The Urdu wording** has not been checked by a native reader.
- **The proof uses generated data, not a client's database.** The first real update should still run on a restored backup before the live box (section 4).

Tests: three season suites (11, 12 and 11 tests), a screen test for the general ledger (2), a rent test for the season fee on a custom rule, a change-of-owner integration test, and the template "from the start" test. Checked on 2026-11-28: API integration 1,175 passed (4 skipped, 94 files), API unit 334, web 565, `pnpm build` green, and the migration proof holds. The full proof as committed, its general-ledger step included, ran on GitHub (Proof workflow) on 2026-12-01 and 2026-12-02 and holds.

## 4. Moving existing clients safely

- Client boxes run v0.10.0 (`:stable` since 2026-12-15). Until then they ran v0.6.2; versions 0.7.0 to 0.9.0 were tagged and never promoted.
- Every stage is expand-only and goes through `deploy.ts`. New columns are optional or have defaults. Nothing is dropped until a later release.
- Every stage's migration sets the new settings to values that reproduce what the store does today. A client sees a change only where this plan lists one.
- Before any promote: take a backup, run the update on a copy first, and compare the three totals (stock, client balances, trial balance).
- Before each release, run the **Proof** workflow on `main` (GitHub, Actions, Proof, Run workflow). It runs the browser walkthroughs and `scripts/migration-proof.sh`, which updates a season-sized v0.6.2 store with the release's own `db:deploy` and fails unless every figure is unchanged and each data step did its job (Stage 10 as built). `scripts/migration-snapshot.sql` takes the same fingerprints of any database, so it can also check the restored backup.
- No migration or script is run on a real client database without the owner's word. Promoting and merging to `main` stay the owner's decisions.
- **2026-12-15, the owner's decision for the one live box:** wipe it and install v0.10.0 fresh, starting empty, with nothing carried over. So the "restored backup first" step above did not apply that time. v0.10.0 was promoted to `:stable` the same day. The update path stays proven by the migration proof for any box that is updated in place later.
- The migration is tested on generated data only (owner decision). This is weaker than a real copy: generated data has no odd cases such as a client's hand-made corrections. The first real update should therefore be run on a restored backup before the live box.

## 5. Decisions needed from the owner

**Answered on 2026-12-07** (the owner, after v0.10.0 was tagged):
- 1 and 2: keep the defaults as shipped in v0.10.0. The seller is billed at a change of owner, and the desk is warned when goods held against unpaid peshgi are booked out. Each store can change both in Settings.
- 3: overtaken. Stage 0 shipped inside v0.10.0 with everything else, so there is no separate v0.9.1.
- 4: yes. Once a munshi has checked the Urdu on the arrival and withdrawal forms, the munshi's other screens come next (dispatch desk, gate, client page, lists), and the accountant's screens later.
- 5: yes. The tax-registered Sindh store stays the third template.
- 6: still open. Which stores get the questionnaire, and by when, is the owner's to arrange.

The questions as they were asked:

1. **Change of owner, default rule.** Seller is billed up to that day, or buyer takes over the unbilled rent? (Recommended default: seller is billed; the store can change it.)
2. **Unpaid peshgi when goods leave, default rule.** Allow, warn, or need a manager? (Recommended: warn.)
3. **Stage 0 as its own release.** Ship the fixes as v0.9.1 ahead of the redesign, so they can be promoted with the rest of v0.9.0? (Recommended: yes.)
4. **Urdu.** Munshi's screens first, the accountant's screens later? (Recommended: yes.)
5. **The third template.** Is a tax-registered Sindh store the right third example, or is there a kind of client you expect sooner?
6. **The questionnaire.** Which stores can it go to, and by when? Stage 8's "selling for a client" and several defaults wait on it.

## 6. Progress

| Stage | State | Branch / PR | Notes |
|---|---|---|---|
| Research: domain brief, glossary, questionnaire | Done 2026-11-16 | `redesign/domain-and-audit` | `docs/29`, `docs/30` |
| Audit | Done 2026-11-16 | same | `docs/31`; timings on generated data |
| Redesign plan | Approved 2026-11-16 ("go ahead"); section 5 answered 2026-12-07 (defaults kept) | same | this file |
| 0 Stop the losses | Done, merged 2026-11-17 (PR #53) | `redesign/stage-0-stop-losses` | see "Stage 0 as built"; general-ledger paging moved to Stage 10 (done there) |
| 1 Dated settings | Built 2026-11-17, merged 2026-12-02 (PR #54) | `redesign/stage-1-dated-settings` (on top of Stage 0) | see "Stage 1 as built" |
| 2 Goods and units | Built 2026-11-18, merged 2026-12-02 (PR #55) | `redesign/stage-2-goods-units` (on top of Stage 1) | see "Stage 2 as built" |
| 3 Rent | Built 2026-11-19, merged 2026-12-02 (PR #56) | `redesign/stage-3-rent` (on top of Stage 2) | see "Stage 3 as built" |
| 4 Client terms, arhti, peshgi | Built 2026-11-20, merged 2026-12-02 (PR #57) | `redesign/stage-4-client-terms` (on top of Stage 3) | see "Stage 4 as built"; advance at arrival moved to Stage 8 |
| 5 Tax | Built 2026-11-21, merged 2026-12-02 (PR #58) | `redesign/stage-5-tax` (on top of Stage 4) | see "Stage 5 as built" |
| 6 Papers, numbers, words, language | Built 2026-11-22, merged 2026-12-02 (PR #59) | `redesign/stage-6-papers` (on top of Stage 5) | see "Stage 6 as built"; Urdu covers two forms and is unchecked |
| 7 Fields, approvals, roles | Built 2026-11-22, merged 2026-12-02 (PR #60) | `redesign/stage-7-fields` (on top of Stage 6) | see "Stage 7 as built" |
| 8 Missing trade features | Built 2026-11-23, merged 2026-12-02 (PR #61) | `redesign/stage-8-trade-features` (on top of Stage 7) | see "Stage 8 as built"; compensation, selling for a client and advance at arrival wait on the questionnaire |
| 9 Templates and import | Built 2026-11-24, merged 2026-12-02 (PR #62) | `redesign/stage-9-templates-import` (on top of Stage 8) | see "Stage 9 as built" |
| 10 Proof | Built 2026-11-28, merged 2026-12-02 (PR #63) | `redesign/stage-10-proof` (on top of Stage 9) | see "Stage 10 as built": three seasons, migration proof from v0.6.2, timings, general-ledger paging; period bills with accrual stay refused |

**To continue in a later session:** see section 7 for what is left.

Local tools:
- `scripts/perf-seed.sql` fills a throwaway database (`coldchain_perf`) with a season.
- `scripts/perf-time.mjs` times the screens.
- `scripts/migration-proof.sh` proves an update from v0.6.2 on that season.

## 7. What is left after v0.10.0 (2026-12-17)

v0.10.0 is promoted to `:stable`, and the one live box is being reinstalled fresh. Everything below is still open. Each line cites where the detail is.

**A. Needs the owner, clients or the accountant**
- **The questionnaire** (section 5, Q6: which stores, by when). Waiting on it:
  - booking of space (S-6);
  - rent by weight (B-1);
  - advance rent at arrival;
  - selling for a client (X-1);
  - palledari at arrival (W-3);
  - bardana sales (X-3);
  - peshgi markup and due date (P-3);
  - paying a client for a loss the store bears (A-5, Q24);
  - paper copies (D-1);
  - the owner's daily reports (F-4);
  - real unit weights and crate space.
- **A munshi reads the Urdu** on the arrival and withdrawal forms and in the questionnaire. Then the munshi's other screens get Urdu (section 5, Q4).
- **The accountant:**
  - gratuity (docs/20 P2-9);
  - the owners' profit-sharing ratio;
  - the IFRS for SMEs transition (docs/20);
  - docs/25 section 10: R-32, R-41, C-35 and year-end appropriation;
  - the tax part of a bad-debt write-off (TX-4);
  - joining period bills with the revenue accrual (Stage 10 "Not done").
- **Go-live on the fresh box** (runbook `dist/SETUP-STEPS.md`):
  - the template;
  - store details;
  - document numbers;
  - real prices and room sizes;
  - staff;
  - revenue accrual on or off (period bills are refused while it is on);
  - a real print;
  - `logs/update.log` sent back.
- **Parked branches to decide:**
  - `phase/18-auth-modernization`: two-factor login, argon2id, refresh-token reuse detection. Never merged, and no other doc mentions it. Tag `archive/phase-18-auth-modernization`.
  - `feat/gate-pass-documents`: the receipt and dispatch note as the gate passes (docs/31 G-2). Now a rewrite, not a merge. Local only; tag `archive/gate-pass-documents`.
  - `ui-revamp/04-operations`: a density pass over screens that have since been rewritten.

**B. Engineering still open** (docs/31 finding IDs)
- **Papers:**
  - per-paper choices (D-1);
  - a logo;
  - client tax numbers on screens and bills (PA-4; promised in the Stage 5 heading, not built).
- **Rent and billing:**
  - one rounding rule for every rent type (B-5);
  - a voided seller bill still leaves the lot marked season-billed (Stage 0 note);
  - the seller's bill at a change of owner stays a draft (T-3, High);
  - a transfer resets the billing party (T-5);
  - bills have no due date (PA-3);
  - "per bag" wording on service charges;
  - no revenue-account picker on the goods screen (S-2).
- **Receipts, credit and tax:**
  - the server does not allocate oldest-first (A-2);
  - no refund beyond what is owed (A-3);
  - cheque clearing goes to one bank only (A-4);
  - withheld tax is never cleared (TX-3);
  - no tax-inclusive prices, and no tax rule limited to certain charges (TX-2).
- **Speed:**
  - the dashboard and receivables aging still read the whole season (about 2 s);
  - the statement, cash flow and seasonal summary load whole history (F-2);
  - the desk preview runs several queries per line (F-3).
- **Gate:** the guard's arrival count is not compared with the lots, and several lots cannot share one count (G-1).
- **Other:**
  - weight proration ignores count corrections;
  - party types and grades are fixed in code (PA-1, S-7);
  - a lot has no season (S-5);
  - no room temperature alerts (R-2);
  - some settings have no screen (C-2).
- **Tests:**
  - WF-05 can now be written, since count corrections exist;
  - the skipped suite at `accounting-hardening.integration.test.ts:481` is obsolete (opening balances exist, and its guard was replaced);
  - two lock tests cannot fail (R-23; solo party credit);
  - `update.ps1` has never been run end to end on a real box by a test.

**C. Code health** (sweep of 2026-12-17; none of these is a bug today)
- **Lint runs nowhere.** CI has no lint step, and only the web app has an ESLint config.
- **The API-to-web response contract is untyped.** About 15 API services use `any` formatters, and the web has 263 page-local types while the shared response schemas sit unused.
- **Rules copied by hand into the web:** `invoiceTotals` (two checkout sheets) and the dispatch-readiness rule (`NOT_READY` in `dispatch-checkout.service.ts`, plus three web checks). Move both into `packages/shared`.
- **Ledger sums outside `ledger.ts`:** four are written by hand (GST settlement, chart deactivation, the withholding-tax opening, the supplier-statement opening). Three more need a source filter that `ledger.ts` does not have yet.
- **Big mixed files:**
  - `dispatch-checkout.service.ts` (1,068 lines);
  - `fixed-asset.service.ts`;
  - `invoices/[id]/page.tsx`;
  - `gate-pass.service.ts` (`clearOutwardInternal` is about 220 lines);
  - `pdf.service.ts` (ten copied template loaders).
- **Small duplicates:**
  - `round2` is defined three times;
  - the SQL plate normaliser is copied five times;
  - there are two aging-bucket schemes;
  - date formatting is only half moved to `toIsoDate()`.
- **Dead code:**
  - `packages/ui` (an empty stub, still wired into the web build);
  - `packages/db/migrations` (a legacy file);
  - about 25 unused shared exports;
  - paths kept only for old data (DISPUTED weights, the old payment shape). With the box reinstalled fresh, these can go in a later release.

Suggested next engineering release (v0.11), with no change a client would see:
- lint in CI;
- the shared rules;
- the ledger sums;
- splitting the dispatch service;
- removing the dead code.
