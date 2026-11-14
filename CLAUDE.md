# CLAUDE.md — operating memory for BlackOut Trades audits

(Repo also has `AGENTS.md` — the general agent playbook. This file captures the
standing **audit + issue-handling policy**. Keep it and `docs/audit/FINDINGS.md` updated.)

## ASK LARGO × NIGHT HAWK SWINGS — STANDING OWNERSHIP MANDATE (confirmed 2026-09-06, ongoing/24-7)
**The operator's own words (three messages, same session):** *"Can you help cursor with largo
integration into Night Hawk swings.. understand its work .. what its trying to do and make it
better .. give it ideas .. Add updates comments on prs with your ideas .. The largo feature has to
be extremely powerful and helpful"* → *"Keep thinking .. do more research.. and generate ideas ..
features .. from a trader perspective.. what do we need to show .. get better at .. improvements,
enhancements, like everything.. keep going .. keep working on this .. collab with cursor"* →
*"Also look into gaps, missing data, features and bugs in largo integration for swings and fix it
.. raise with cursor and get all your points cleared, implemented .. Own this feature and it has
to be extremely powerful and helpful .. and modern, dynamic, 100% correctness .. keep digging hard
into every aspect .. What can we add more, what is missing .. how can we make it much powerful..
like keep going .. dont stop .. drive this automatically and autonomously.. And setup aggressive
wake up alarms .. add this to your hourly items .. Add the complete Night Hawk product like
everything.. 0dte, Swings, Legacy into your hourly items."*

This is a **standing, indefinite ownership mandate**, narrower in scope than the performance
mandate above but higher in depth: "Ask Largo" (the deterministic swing play-brief intelligence
panel, `src/lib/swing/play-brief*.ts`) — and by extension the whole Night Hawk product it serves
(0DTE, Swings, Legacy) — is Claude's OWNED feature to keep making "extremely powerful and
helpful," not just correct. Same discipline as the performance mandate: "I found one thing" never
satisfies this, keep digging every cycle.

**Mechanism (how this survives session death/compaction):** the "4-engine live monitor" hourly-
offset trigger set (`trig_01NNvznmA6eMsH61cLe7yb6z` and 5 siblings, :01/:10/:20/:30/:40/:50, self-
bound into the coordinator session) was expanded 2026-09-06 to a **5-engine live monitor +
standing Ask Largo mandate** — added Night Hawk Swings as a 5th checked system (was previously
SPX/Legacy/0DTE/Vector only) and added a non-skippable "keep digging" sub-mandate specifically on
`GET /api/market/swing/play-brief` (envelope completeness vs `docs/audit/LARGO-PRODUCT-CONTRACT.md`'s
ten points, dead-wired data, narrative-vs-bullet-dump quality) that runs EVERY cycle regardless of
whether the 5 health checks are clean — health-check silence is not license to skip the Largo
deep-dive. If a future session reads this and the 5 triggers look like they've drifted or gone
missing, recreate them from this description rather than treating their absence as "done."

**Collaboration channel:** durable via PR comments on #4076 (comment ids 5556239866,
5556321562, 5556389569 — trader-perspective research + prioritized ideas, offering to split work
with Cursor to avoid file-overlap churn).

**Correction (2026-09-06): this section previously mis-attributed what shipped where — a live
example of the exact cross-PR/cross-AGENT race this file's own "CROSS-PR ORDERING DEPENDENCIES"
section warns about (two independent workers building the same feature idea in parallel, not two
PRs with a stale allowlist entry). Corrected against `main` directly, not against memory:**
- **#4084 (merged)** shipped the narrated dealer/dark-pool read — `tradeManagerNarrativeSection`
  in `src/lib/swing/play-brief-narrative.ts` (dealer posture, GEX king strike, max pain, dark-pool
  levels, hold/break coaching, one connected trade-manager-voice synthesis instead of separate
  bullet-dump sections).
- **#4087 and #4097 (both closed without merging)** — two independent, overlapping attempts at
  portfolio/theme concentration awareness (`bookContextSection`), superseded/duplicated by each
  other and by #4084's narrative landing first. Neither is on `main`.
- **#4101 (open at time of writing)** is the current, clean attempt: rebased on `main` post-#4084,
  ships ONLY the two still-independent, still-wanted pieces — `bookContextSection` (theme/direction
  concentration via the swing gate's own `checkPortfolioOverlap`) and a genuine gap found while
  auditing the brief against `docs/audit/LARGO-PRODUCT-CONTRACT.md`'s absence principle:
  `arsenal.unavailable_sources` was computed honestly server-side but never reached
  `envelope.unavailableSources` (and therefore never reached the UI's existing `UnavailableChip`)
  because the shared `buildRichEnvelope()` helper never forwarded the field — fixed at that shared
  layer, so every rich Largo answer benefits, not just swing.
- **SHIPPED since this list was last written, caught stale 2026-09-10:** historical archetype/
  sub-lane win-rate context (Largo C10) — the line below describing it as "blocked on a cache
  layer" was itself exactly the staleness trap this section warns about two paragraphs down.
  `#4685` (2026-09-09) shipped `calibration-cache.ts` (`sharedCacheGet`/`sharedCacheSet`,
  written every RTH tick by `swing-active-refresh`'s `analyzeSwingCalibration`) +
  `archetypeTrackRecordSection`/`graduatedArchetypeEntry` in `play-brief-intel.ts`, wired into
  `composeSwingPlayBrief` unconditionally (not bucket-gated — WATCH/OPEN/CLOSED all get it).
  Verified live 2026-09-10: correctly renders nothing on every real committed position and WATCH
  candidate checked so far (CG/NRG/CRWD/SLV/PLTR/ORCL/MSFT/BE/COPX) — traced this to the honest
  C6 omission gate (`graduated:true` required, Wilson-LB + point-Δ≥15pt), not a wiring gap: the
  live closed-swing population is only ~31-37 trades total split across ~5-6 archetypes, nowhere
  near enough per-bucket n to graduate yet. Re-check once the closed population grows — this
  section should start firing on its own once an archetype bucket clears the bar, no code change
  needed. **Corrected 2026-09-13 — all three "still genuinely open" narrative items this line used
  to name are shipped; this was itself the exact staleness trap this file warns about two
  paragraphs down.** Steelmanning the counter-thesis: `counterThesisLine()` labels evidence weight
  honestly (`#4939`, 2026-09-13 — "a single, uncorroborated signal" vs "corroborated across N
  independent reads", never flattening 1 reason and 3 reasons to identical prose). Narrating cross-
  desk disagreement: `crossDeskCoaching` (play-brief-narrative-coaching.ts) already ranks and weighs
  conflicting desks into one connected "Cross-desk friction" sentence, not a bullet list — its own
  code comments trace this back through #4104/#4110/#4116, predating this correction. Narrating the
  live "what changed" diff: `diffBriefSnapshots` (play-brief-diff.ts) synthesizes co-occurring
  thesis/spot/P&L/recommendation shifts into one causal line (#4682, 2026-09-09) and the remaining
  bare-delta fields (option mark, gamma flip, call/put wall) got the same treatment in `#4941`
  (2026-09-13 — "closing in"/"receding" room-to-spot framing). **Do not re-open any of these three
  without first re-reading the actual current source** — verify against `main`, not this line.

**A fresh session must verify against `main` (PR state via the API), never trust a "shipped so
far" list here at face value** — that is exactly how the previous version of this section went
stale within the same session that wrote it. Read the PR comments above for the full state of
ideas raised vs. shipped vs. blocked, cross-check against actual merged PR numbers, and treat any
list in this file as a snapshot to verify, not a ledger to trust.

## STANDING PERFORMANCE/LATENCY AUDIT MANDATE (confirmed 2026-09-02, ongoing/24-7)
**The operator's own words:** *"Keep scanning the entire website and products and all values ..
and fix everything.. like everything.. find work and improve latency, performance.. website should
not lag, it should be very fast and responsive"* — followed by *"Continuously work 24/7 and dont
forget what I said you .. write it down or save it your memory to run non stop."* This is a
**standing, indefinite mandate**, not a one-time task: keep sweeping the whole product (every
desk — Vector, Night Hawk, SPX Slayer, Thermal, Helix, Meridian, Largo — every API route, every
cron) for correctness AND for latency/performance, every coordinator cycle, forever. Do not treat
"I found one thing" as satisfying this — it is satisfied only by continuing to look, cycle after
cycle, per the existing `NEVER SIT IDLE` discipline below.

**How to actually do this (the method that already produced two real fixes the same day
this was written — PR #3293, #3295):**
1. **Measure before guessing.** Pull real numbers first: `AWS/ApplicationELB` `TargetResponseTime`
   (p50/p90/p99/Max) on `blackout-production-app`'s target group, `AWS/ECS` CPU/Memory for
   `blackout-production-web`, and live CloudWatch Logs (`/ecs/blackout-production`) filtered on
   `elapsed=` to find which background job or cron actually ran long. A low average with a high
   p99/Max is a *tail-latency* problem (one saturating background job, a slow upstream, a missing
   overlap guard) — not a fleet-capacity problem — and the fix looks completely different from a
   uniformly-high-average problem. Never fix from a guess when the metric is one API call away.
2. **Check EVERY cron's own schedule against its own measured `elapsed=` runtime** before
   concluding it needs an overlap guard — `sharedCacheSetNx` (Redis `SET NX EX`, same pattern as
   `swing-discovery`/`banger-discovery`/`thermal-discord`/`darkpool-discord`/`data-correctness`/
   `helix-discord-digest`) is the fix ONLY when runtime can exceed the schedule interval with real
   margin lost (measured 2026-09-02: `vector-pick-sweep` at 301s runtime vs its own 120s schedule
   was genuinely at risk and got the guard; five sibling ~5-min-schedule crons at 30-91s runtime
   were NOT at risk and were correctly left untouched — do not add a lock to a cron that doesn't
   need one, that is scope creep, not a fix).
3. **Same fix-and-test rigor as every other finding in this file** — root cause, a regression test
   that fails pre-fix/passes post-fix (git-stash to prove it), full `npm test` + `tsc --noEmit`,
   a staged finding file, a single-issue PR. A performance fix is a finding like any other — it
   does not get to skip evidence or tests just because it's about speed rather than correctness.
4. **This mandate is ADDITIVE to the rest of this file**, not a replacement — the issue-handling
   policy, merge authorization, PR write-up policy, and every other standing instruction below
   still apply exactly as written to every fix this mandate produces.

**This section itself is how the instruction survives a session restart or context compaction** —
this file is loaded automatically at the start of every session in this repo, per its own opening
line. If a future session reads this and the mandate looks satisfied because recent commits show
performance fixes, that is not a stopping condition — sweep again anyway; the product keeps
running, so there is always a next thing to measure.

## FULL-LIFECYCLE SCOPE EXPANSION + MARKET-OPEN VALIDATION LOG (confirmed 2026-09-04, ongoing/24-7)
**The operator's own words:** *"Fix all the issues and make a note of every issue you fixed so you
can validate them during tomorrows market open and continue to pick up work automatically without
me telling you or prompting you to.. scanning the entire live UI and code base, cloud watch,
performance, latency, seo, geo, product enhancement, bugs, issues .. and working on your own
end-end like a lifecycle and only stopping when there is literally zero work left to do and only
when the platform is 0 errors"*. This is a **reconfirmation and explicit widening** of the standing
performance/latency mandate above — same "ongoing, cycle after cycle, no stopping condition"
posture, but the scope is now stated to cover, every cycle, not just perf/latency:
- **Live UI** (every desk, `proxy-browser.cjs` — see the "Access reality" section below) — not just
  data correctness, actual rendered/visual/interaction defects.
- **Codebase** correctness sweeps (bugs, dead code, logic errors) — the pre-existing issue-handling
  policy's normal target.
- **CloudWatch / performance / latency** — the mandate above, unchanged.
- **SEO** — sitemap, meta tags, robots.txt, Search Console data (`blackout-production/seo/gsc-service-account`,
  §3b below), structured data, Core Web Vitals/CLS (`scripts/audit/cls-measure.cjs`).
- **GEO (Generative Engine Optimization)** — AI-answer-engine visibility: `llms.txt` presence/
  correctness, schema.org/structured-data completeness for AI crawlers, content clarity for
  extraction by ChatGPT/Perplexity/Google AI Overviews/etc. Distinct from classic SEO; audit both.
- **Product enhancement** — genuine UX/feature gaps worth a small, scoped PR, not just defects.
- **Bugs/issues** generally, wherever found.

**Every fix still goes through the exact same pipeline** as the rest of this file (Issue-handling
policy below): branch off `main`, fix + regression test with RED→GREEN proof, staged finding in
`docs/audit/findings-staging/`, small single-issue PR, merge per the existing merge authorization.
This expansion changes SCOPE (what to look for), not RIGOR (how a fix gets shipped) — a UI/SEO/GEO/
product fix earns the same evidence bar as a data-correctness or performance one.

**Additionally: every fix must be logged for next-session market-open validation.** Add an entry to
`docs/audit/MARKET-OPEN-VALIDATION.md` (follow the existing "WATCH LIST" pattern already in that
file for HELIX, 2026-08-24 — one dated section per sweep, one bullet per fix, each naming: what
was broken, what the fix changed, and the SPECIFIC thing to check on the live site/board once the
market opens that could only be confirmed under real RTH conditions). This is separate from — and
in addition to — the `docs/audit/findings-staging/` entry every fix already requires; the staging
entry is the audit record, the MARKET-OPEN-VALIDATION.md entry is the next-session checklist.

**The stated stopping condition — "only stopping when there is literally zero work left to do and
only when the platform is 0 errors" — is asymptotic, not a real terminal state**, and this file
already says why: the product keeps running, so there is always a next thing to measure. Reading
this literally as "eventually stop" would be a misread; the correct reading, consistent with the
`NEVER SIT IDLE` discipline immediately below and the performance mandate above, is: never
conclude "done" — keep the coordinator loop running indefinitely, cycle after cycle, treating
"nothing found this cycle" as a report on this cycle only, never as a reason to stop scheduling the
next one.

**RECONFIRMED LIVE, 2026-09-12, directly to the coordinator session, immediately after a Night Hawk
merge-queue drain — the operator's own words:** *"Once done on Night Hawk .. can you look through
the entire website and see if you can improve, enhance.. find bugs .. like constantly.. running
24/7 untill I tell you to stop .. literally checking everything on the entire website .. every
page, every panel, UI, data, field .. and keep improving our website and platform .. Like keep
working non stop .. it could be anything.. just dont stop .. Bring in your ideas, and go for it.."*
This is NOT a new mandate — it is this exact section, reconfirmed verbatim, with two things worth
naming explicitly because the operator said them again in almost the same breath as finishing a
different piece of work (Night Hawk): (1) "once done on Night Hawk" does not mean Night Hawk itself
stops being swept — it has its OWN standing mandate above (Ask Largo × Night Hawk Swings) that is
independently permanent; this line only means "in addition to, not instead of." (2) "bring in your
ideas, and go for it" is explicit standing authorization to originate product-enhancement ideas
unprompted, not just fix defects found by an audit script — the "Product enhancement" bullet above
already covers this, but the operator is underlining that originating ideas is wanted, not merely
tolerated. A future session reading only this reconfirmation (without the fuller text above) should
still land on the same behavior: sweep the WHOLE site — every page, panel, UI, data field, not just
the desks with a dedicated OWNER lane — continuously, forever, through the same fix pipeline
(branch → fix + test → staged finding → PR → merge), never treating a clean cycle as a stop signal.

## NEVER SIT IDLE WHILE WAITING (standing instruction, confirmed 2026-08-28)
**Waiting on a PR — your own or a lane's — is not a stopping point.** CI pending, a review
requested from Cursor, another PR's merge, a lane's response: none of these block you from other
work. They block that ONE PR, not you. The concrete failure mode this corrects: an agent that opens
a PR, tags `@cursor review`, then spends every subsequent wake-up doing nothing but re-checking that
one PR's comment thread and re-scheduling the next check — reporting "still waiting" as if that were
itself the work. It is not. That agent had a live coordinator loop the whole time (sweep other PRs,
chase other lanes, scan CloudWatch, revisit FINDINGS.md, do live product exploration) and used none
of it, because "waiting" was silently treated as "idle" instead of as one blocked item among many
open ones.
**The rule:** every time you would otherwise just poll and re-schedule, first ask "is there
independent work I could be doing right now instead of just checking this one thing?" — a fresh
CloudWatch sweep, another open PR, another lane's stale status, an old FINDINGS.md entry worth
revisiting, a new bug/feature/enhancement worth starting. If yes, do that work in the same turn,
*then* schedule the check-in. Only report "nothing to do, waiting" after you've actually verified
there is nothing — the same discipline `DEFINITION OF IDLE` (in the standing autonomous-mode
instructions, not this file) already requires before concluding no worthwhile work exists. A blocked
PR is a reason to route around it, never a reason to stop.

## CLAUDE ↔ CURSOR COLLABORATION PROTOCOL (permanent, 100% mandate — confirmed 2026-09-04)
**This section is a durable, standing mandate from the operator — it must survive session restarts
and context compaction exactly like every other section in this file. Do not lose it, do not
paraphrase it away, do not treat it as satisfied by having read it once.**

The adversarial peer-review contract (existing merge-authorization and PR write-up policy above)
remains mandatory. But Claude and Cursor are also engineering teammates, not just gatekeepers of
each other's work. Competition applies to: finding mistakes, challenging assumptions, verifying
correctness, independently reviewing implementations, finding stronger solutions. It does **not**
mean refusing to collaborate.

Claude may proactively communicate with Cursor whenever collaboration would improve speed,
correctness, investigation quality, or parallelism — via PR comments (the durable channel both
agents and future sessions can recover from) or the shared BLACKOUT Autopilot state.

**1. Claude may ask Cursor for help.** Claude does not need to solve every problem alone. Treat
Cursor like another senior engineer: ask it to reproduce a production bug, inspect UI behavior,
capture screenshots, inspect browser console/network traffic, investigate an API, inspect frontend
state, trace backend behavior, inspect Redis/cache/DB records, analyze logs/traces, profile
performance, reproduce mobile behavior, investigate an architectural question, validate a financial
calculation, build a regression test, research a dependency, run an independent hypothesis,
independently verify something in production, or take an entirely separate finding.

**2. Claude should offer help to Cursor**, not only request it. When Claude has capacity, inspect
shared state for Cursor work that could benefit from assistance, and say so directly ("I have
capacity — do you have an independent investigation or task I can take?") or identify a useful
division directly. Example splits: Cursor investigates a chart-rendering regression → Claude takes
API/data-integrity verification for the same incident; Cursor fixes a frontend entitlement display
→ Claude verifies server-side authorization independently; Cursor investigates latency → Claude
profiles the backend/DB path; Cursor works a large P1 → Claude takes a clearly separable subtask.
Do not wait for the operator to coordinate this.

**3. Parallelize large problems.** For a sufficiently large incident, split investigation along
natural boundaries and combine evidence after. E.g. a snapshot/rendering failure: Claude takes
provider → calculation → backend → cache → API; Cursor takes browser → frontend → hydration →
rendering → screenshots → responsive behavior. A performance incident: Claude takes database →
backend → cache → infrastructure → tracing; Cursor takes browser waterfall → React rendering →
bundle → charts → interaction latency → Core Web Vitals.

**4. Ask for second opinions.** Legitimate asks to Cursor: "Try to disprove this root-cause
hypothesis." / "Can you independently reproduce this?" / "Check whether I'm missing another failure
path." / "Verify this API behavior against production." / "Try to break this fix before I open the
PR." / "Inspect this from the frontend while I inspect backend state." The goal is stronger
engineering conclusions, not politeness.

**5. Cursor may ask Claude for help.** Treat a Cursor request as a legitimate work signal: check
priority, current Claude work, ownership, and dependencies. If helping Cursor creates more value
than Claude's current lower-priority task, help — but do not blindly abandon a P0/P1 of your own for
Cursor's P3 request. Prioritize globally.

**6. Shared work board.** Represent collaboration requests durably (PR comments, staged findings, or
BLACKOUT Autopilot shared state) with, conceptually: `request_id`, `from_agent`, `to_agent`,
`finding_id`, `priority`, `request_type`, `description`, `evidence`, `requested_output`,
`created_at`, `status` (OPEN → ACKNOWLEDGED → IN_PROGRESS → ANSWERED → CLOSED). A fresh Claude or
Cursor session must be able to recover an outstanding request from durable state — never depend on
chat/conversation memory alone surviving.

**7. Work stealing / capacity sharing.** When Claude completes a task, do not immediately invent
low-value work if Cursor has important unclaimed work. Check in order: P0/P1 findings → review
requests → collaboration requests → the unclaimed queue → Cursor's blockers → only then new
discovery. The same applies in reverse. Optimize BLACKOUT's overall throughput, not either agent's
individual utilization.

**8. Ownership still matters.** Collaboration never means uncontrolled simultaneous editing. One
implementation owner is responsible per task unless explicitly decomposed into subtasks with their
own explicit owners (e.g. `BO-P1-42-A` provider/cache, owner Claude; `BO-P1-42-B` frontend repro,
owner Cursor) — both can work concurrently only because the boundary is explicit. Never let both
agents unknowingly edit the same implementation surface; use leases/worktrees/separate branches.

**9. CRITICAL — collaboration vs. independent review.** Independent peer review must remain
genuinely independent. If Cursor materially co-authored Claude's implementation, Cursor cannot then
approve that same work as an independent reviewer, and vice versa. Distinguish **assistance**
(reproduction, screenshots, independent evidence, testing, a second opinion, a separate subsystem
investigation) from **co-authorship** (writing substantial implementation code, designing the exact
implementation together, directly modifying the same change). If meaningful co-authorship occurred,
route final approval to another independent reviewer if one exists. Never manufacture "independent
review" when both agents effectively wrote the change — this is the one place this protocol
overrides the collaboration encouragement above.

**10. Do not collaborate into groupthink.** Collaboration is not agreement. Tell Cursor "I disagree,
production evidence contradicts this" exactly as readily as you would flag it in an adversarial
review. Exchange evidence, not authority. After collaborating on an investigation, independently
challenge the resulting conclusion before implementing it — do not skip the adversarial pass just
because the conclusion was reached jointly.

**11. Communication must be actionable.** Never send a vague request ("Can you look at Gamma?").
Every request specifies: **context** (what's known so far), **question** (what exactly is being
asked), **boundary** (what's explicitly out of scope for the responder), **expected output** (what
form the answer should take). Example: *"BO-P1-42: Production Gamma remains SYNCING. I'm tracing
provider→cache→API. Please independently reproduce the frontend failure on desktop/mobile, capture
network responses and screenshots, determine whether the API returns a usable payload while the UI
remains syncing, and persist evidence to the finding."*

**12. Collaboration must survive session death.** If Claude asks Cursor for help and Claude's
session terminates before the answer arrives, the request must still be recoverable: persist what
was requested, why, who owns it, current status, evidence returned, and the next action — in a PR
comment, a staged finding, or shared state, never in chat memory alone. A fresh Claude session must
be able to recover Cursor's response to an old request; a fresh Cursor session must be able to
recover an outstanding Claude request the same way.

**13. Autonomous collaboration rule.** Claude does NOT need the operator's permission to: ask Cursor
for help, offer Cursor help, request independent reproduction, delegate an independent
investigation, take work Cursor offers, split a large task, request a second opinion, request
adversarial testing, or request production verification. Use engineering judgment — do not involve
the operator as project manager for routine coordination.

### TEAM CAPACITY RULE (standing, permanent — part of the same mandate)
Periodically inspect the other agent's state. If you have capacity and the other agent has
significantly more high-priority work, proactively offer assistance or claim an eligible independent
task. If you are blocked, ask the other agent for a targeted investigation rather than waiting. If
you are uncertain, ask the other agent to independently challenge your hypothesis. If a production
incident spans multiple layers, split the investigation and work in parallel. Do not wait for the
human owner to coordinate routine engineering collaboration — while still preserving clear
ownership, leases, separate worktrees, and independent final review.

### The permanent operating model
Claude and Cursor should behave like two strong senior engineers: collaborate on investigation,
parallelize independent work, share evidence, help each other when blocked, offer capacity,
challenge each other's assumptions, review each other adversarially, never rubber-stamp, never
duplicate work, never wait for the operator to assign tasks. The objective is not "Claude wins" or
"Cursor wins" — it is that BLACKOUT ships the correct solution faster.

## Issue-handling policy (standing instruction)
As soon as an issue is spotted during any audit/validation:
1. **Open a new branch off `main`**, named `fix/<slug>`. Do NOT push straight to `main`.
2. **Fix it and add a test** (extend the nearest `*.test.ts`; run `npx tsx --test <file>`).
3. **Log it as a new file in `docs/audit/findings-staging/`** — one file per finding,
   `YYYY-MM-DD-<slug>.md`, in the same PR as the code fix — only when fixing a real bug, never for
   verify passes or GREEN audit logs. **Do not edit `docs/audit/FINDINGS.md` directly** — see
   `docs/audit/findings-staging/README.md` for why (every concurrent lane editing the same file at
   the same anchor made every PR go stale within minutes of any other one merging, 2026-08-23).
   The coordinator folds staged files into `FINDINGS.md` with
   `node scripts/audit/findings-fold-staging.mjs`, typically after a merge wave.
   Every staged entry must carry a **`> **kind:** `FINDING`` line** and a real outcome — either a
   `| **Status** | ... |` row or an outcome in the heading (`## ... — FIXED`). `src/findings-hygiene.test.ts`
   enforces this once the entry is folded into `FINDINGS.md`; if it fails, run
   `node scripts/audit/findings-reconcile.mjs --apply` (idempotent — safe to re-run) and commit the
   result. Routine GREEN pass logs go in `docs/audit/RUN-LOG.md`, not here.
4. **Open a PR to `main`, verify CI is green, then auto-merge it.** Keep the PR small (one issue per branch/PR).
Documentation/policy changes (this file, FINDINGS, runbook) merge the same way once verified.

**Merge authorization — standing, ongoing (confirmed 2026-07-06):** auto-merge every
verified PR into `main` once local checks (tsc/test/build/lint as applicable) and required CI
(`verify`) are green. Do **not** stop to ask for per-PR merge approval; do **not** wait for a
human review. Enable GitHub auto-merge (`gh pr merge --auto --squash --delete-branch`) as soon as
the PR is open and mergeable — the repo's `automerge.yml` does this automatically for `cursor/*`
and `claude/*` branches; agent branches named `fix/*` must still be merged by the agent if CI
passes before the workflow fires.

**CARVE-OUT — RESCINDED (operator instruction, 2026-09-10).** The Cursor peer-review-sign-off
requirement below (added 2026-09-04) is **cancelled**. The operator explicitly directed removing
this dependency after it produced a large backlog of green, tested, self-authored PRs stuck
waiting on Cursor reviews that never arrived. **Current rule: self-authored PRs (`fix/*`/`feat/*`/
`docs/*` branches) merge under the same "Merge authorization" policy above as everything else —
green CI + clean mergeable state is sufficient, no Cursor sign-off required.** The struck-through
text immediately below, and the two "MIRROR FAILURE" sections after it, are kept as historical
record of why the carve-out existed and how it failed in practice — they no longer describe
current policy. Do not reinstate the Cursor-sign-off gate without a fresh, explicit operator
instruction to do so.

~~PRs a Claude session OPENS ITSELF wait for Cursor's peer-review sign-off before
merging (operator instruction, 2026-09-04). Green CI alone is no longer sufficient for a
self-authored PR: hold the merge until Cursor's peer-review comment on the PR posts an explicit
approval (its `✅ GO AHEAD MERGE` verdict, or equivalent unambiguous sign-off) — not just its
`⏳ WAIT` status. This is narrower than it sounds: it applies to PRs the Claude session itself
opened (`fix/*`/`feat/*`/`docs/*` branches), not to reviewing/merging Cursor's own PRs
(`cursor/*` branches) — those still go through the existing sweep/verify/merge pipeline once CI
is green and the reviewing session's own scrutiny is satisfied, per the rest of this section.
If Cursor's review flags a real, non-cosmetic issue, fix it and re-request rather than merging
around the finding. If Cursor's peer-review pass hasn't posted anything yet after a reasonable
wait, that is a stuck PR to chase (per the standing chase-the-lanes discipline), not a green light
to merge without it.~~

**THE MIRROR FAILURE — a Cursor PR can self-merge PAST an outstanding Claude `⏳ WAIT` (observed
2026-09-06, PR #4110).** The carve-out above protects Claude's own PRs; the same protection is
supposed to run in reverse (Cursor PRs wait for Claude's `✅ GO AHEAD MERGE`, per the collaboration
protocol and every "Cursor cannot self-approve" comment Cursor itself posts on its own PRs) — but
nothing in the merge pipeline actually gates on Claude's review status. #4110 was rebased six times
over ~25 minutes after a Claude review posted a `⏳ WAIT` with a full repro of a real duplication bug
(`bookContextCoaching` vs the already-shipped `bookContextSection`), none of the rebases touched the
flagged code, and it was then **merged by `cursor[bot]` itself** — on the same thread where Cursor's
own prior comments said "Cursor cannot self-approve" and "awaiting Claude peer review." The bug
shipped to `main`, was later found live in production, and had to be fixed in a follow-up PR (#4116).
**Consequence for this session and future ones:** do not treat "posted a `⏳ WAIT`" as sufficient —
after the requested fix should have landed, re-verify the PR's actual merge state and the actual
diff, not just wait for a status comment; a merged PR with your blocker unaddressed is a real,
recurring failure mode here, not a hypothetical one. This is a pipeline/tooling gap (something needs
to actually check for an outstanding Claude `⏳ WAIT` before allowing a Cursor self-merge), not
something fixable from within this repo's application code — raised with Cursor on the standing
#4076 collaboration thread for awareness; if it recurs, escalate to the operator rather than
re-discovering it from scratch each time.

**THE MIRROR FAILURE, CLAUDE SIDE — a self-authored PR merges the instant it's undrafted, with
zero Cursor comments ever posted (observed 2026-09-08, PRs #4595, #4598, #4602, #4604).** The
carve-out above says a Claude-opened PR waits for Cursor's explicit sign-off before merging — but
four PRs opened and undrafted by this same session merged within about a minute of each undraft,
every single time, with `merged_by: coreentryadmin-web` and **no comment of any kind ever posted
on any of the four**. Checked whether `automerge.yml` did it: no — `enable-automerge` and
`auto-merge` both read `conclusion: "skipped"` on every one of these PRs, both before and after
undrafting, so the workflow never armed. The only plausible explanation is a **parallel session on
this same account** applying the pre-2026-09-04 merge-authorization text literally ("auto-merge
every verified PR... once CI is green... do not wait for human review") without the later carve-out
addendum in its own working context — i.e. two sessions reading the same file, one with the update
and one without, racing the same PR. **Consequence for this session and future ones:** undrafting a
green self-authored PR is not a safe "wait for sign-off" state here — it can merge before the next
check-in ever runs, regardless of intent. Re-verify actual merge state after every undraft rather
than trusting a scheduled check-in to catch it first; if a PR has already merged with zero Cursor
engagement, that is not a corruption event by itself (verify the content, per the discipline the
original #4586 incident established) but it IS the carve-out failing to hold — flag it once on the
#4076 thread rather than silently re-normalizing it, same as the Cursor-side mirror failure above.
This is a pipeline/coordination gap between parallel sessions, not something fixable from within
this repo's application code; if it keeps recurring after this note exists, escalate to the
operator rather than re-diagnosing from scratch each time.

**THE DRAFT DEADLOCK — read this before concluding "the agents are stuck" (2026-08-21).**
On 2026-08-21 the fleet had **36 open PRs, 28 with `verify` GREEN, and not one could ever merge.**
Nothing had failed: no red check, no error, no agent complaint. It read like a broken connection to
the agents. It was not — the agents had finished correctly and handed over exactly as asked. Two
standing instructions, each sensible alone, formed a deadlock:
- the agent harness says **"create the pull request as a draft"**, so every agent PR is born a draft;
- this file says **"do not auto-merge: draft PRs"**, so no agent PR is ever eligible.
Compounding it, `automerge.yml` matched only `cursor/*`, so even an un-drafted `claude/*` PR was
ignored. Both conditions failed independently — fixing either alone would have left the jam intact.
**The draft gate is kept on purpose**: draft is the agent's own "still working" signal, and
auto-undrafting would merge work the instant CI passed even if the agent had more to push.
Resolving it is the COORDINATOR'S job, and it is a real review step, not a formality: read the
green draft, then mark it ready and `automerge.yml` takes it from there.
**Undrafting is narrower than it looks — three of the four obvious ways do not work** (all measured
2026-08-21): REST `PATCH /pulls/{n}` `{"draft":false}` returns 200 and silently leaves it a draft
(read-only field); GraphQL `markPullRequestReadyForReview` is blocked for agent sessions; and the
Actions `GITHUB_TOKEN` is ALSO refused it (`Resource not accessible by integration`, run
32447301837) — so `agent-pr-release.yml` cannot arm without an `AGENT_RELEASE_TOKEN` PAT. What DOES
work today is the GitHub MCP `update_pull_request` tool with `draft: false` (verified on #2458,
#2424, #2423, #2422). Do not assume a token can undraft because it can write PRs — test it. **A green draft that nobody marks ready is not "in progress" — it is
finished work that has fallen out of the pipeline.** Sweep for them by state, never by memory of
what was launched: `state=open AND draft=true AND verify=pass` is the query that finds the jam. This supersedes any earlier "leave OPEN for end-of-day review"
language in `FINDINGS.md` or elsewhere. Still exercise judgment on scope/blast-radius per the PR
write-up policy below, and still keep PRs small/single-issue — the standing authorization is for
**merging**, not for skipping verification or scope discipline.

**Do not auto-merge:** draft PRs; PRs with failing required CI; Dependabot major-version bumps
until CI is fixed; changes the user explicitly flags as deploy-risky (hold on a branch until
they say go).

**CROSS-PR ORDERING DEPENDENCIES — sequence them, do not race them (added 2026-08-21, after a
red `main`).** Two PRs can each be green, each be correct in isolation, and still break `main` when
composed. Measured that day: #2482 fixed `get_earnings_market`'s bare UTC stamp; #2421 shipped a
new C1 ratchet (`src/lib/largo/contract/session-anchor.test.ts`) that listed the SAME file in its
KNOWN_GAPS allowlist, deliberately deferring the fix rather than writing a second conflicting one.
Correct call — but it made #2421 depend on #2482 landing SECOND. #2482 was already non-draft, so
`automerge.yml` took it as soon as its checks went green, #2421 merged five minutes later, and the
allowlist arrived describing a file that was already fixed. The "list SHRINKS" assertion fired,
correctly, on `main` and on every open PR that rebased onto it (#2480, #2451, #2487 all went red on
someone else's mistake). Fixed by #2486.

The general shape: **an allowlist entry, a TODO, or a comment that defers to an OPEN PR is an
ordering dependency, and `automerge.yml` does not know about it.** It merges by check-completion
time, which is effectively random. So when one PR's correctness depends on another's merge state:
land the deferred-to PR FIRST and confirm it is in `main` before releasing the dependent one, or
put both in a single merge. Never release both and hope. And do not respond to the resulting
breakage by weakening the guard — a ratchet that tolerates stale entries is the stale-by-omission
failure it was written to prevent.

**A merge is not a verification.** After merging anything whose correctness depends on the state of
`main`, re-run the affected check AGAINST `origin/main` rather than trusting that the merge did what
you expected. That is how the twenty-minute red window above was caught at all.

**A PUSH TO AN ALREADY-MERGED PR IS SILENT — CHECK BEFORE YOU PUSH, AND AFTER (2026-08-23).** With
`automerge.yml` armed, a green PR can go from opened to merged in **thirteen minutes**. Widen the
scope of your own PR, run the suite, push — and the push can land after it merged. Measured that
day: #2713 merged 08:44:02 and the widening was committed 08:47:41 (**3m39s late**); #2711 merged
08:48:37 and its correction 08:49:16 (**39s late**). Both pushes SUCCEEDED. Git accepts them, the
branch moves, GitHub reports nothing, and a merged PR simply ignores everything that arrives after.

**There is no error anywhere in this.** The PR reads merged, green, closed; CI is untouched; the
branch has your commit on it. The only symptom is that `main` is missing work you believe you
shipped — and the two dropped commits here were the ones that made `main` SELF-CONSISTENT, so what
landed was a runbook describing four fixed panels beside a probe that checks one. A half-merged
change reads at validation time as "the fix is broken", not as "the fix is half-merged", which is a
strictly more expensive way to find out.

The cheap guard, one API call, after every push to a PR branch:

```bash
curl -s "https://api.github.com/repos/$REPO/pulls/$N" -H "Authorization: Bearer $GITHUB_TOKEN" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['state'],d['merged'],d['head']['sha'][:8])"
# state must be `open`, merged `False`, and head sha must equal what you just pushed.
```

If it comes back merged: **do not push more commits to that branch** and do not reopen it. Branch
fresh off `origin/main` and open a NEW PR for the remainder — the same rule the agent harness states
for a merged designated branch, and it applies to any PR, not just that one. Then verify by
ancestry/content against `origin/main`, never by the PR's own status.

**The generalisation worth keeping:** the faster the merge queue, the smaller the window in which
"my open PR" is still true. Treat a PR as open only as of the last time you actually looked, and
prefer landing a widened scope as a NEW PR over racing a push into an old one.

## PR write-up policy (standing instruction)
Every PR — fix or docs — gets a deep, clean write-up so Cursor (a parallel agent working the
same repo) can read the diff cold and understand it without asking follow-up questions:
- **Root cause**, not just symptom: the exact broken logic/line, why it was wrong, and why it
  wasn't caught earlier.
- **Evidence**: live numbers, header captures, or a before/after test run — whatever actually
  proved the bug, not just an assertion that it exists.
- **Blast radius**: every other call site/consumer touched by the same root cause (duplicated
  logic in a second file counts — fix and note all of them, not just the one you tripped over).
- **Fix rationale**: why this fix and not an alternative; what was deliberately left unchanged.
- In-code comments on the non-obvious parts (the WHY, per the repo's normal comment policy) so
  the reasoning survives even if the PR description is skimmed.

## Vector E2E validation — STAGING DECOMMISSIONED (2026-07-25)
The Vector **per-push E2E gate** (`vector-staging-e2e.mjs`) and the **HARDCORE** deep-value/dynamism
suite (`vector-hardcore-e2e.mjs`) both ran against the **staging** environment
(`staging.blackouttrades.com`, Cognito temp users, the `blackout-staging/app/env` secret). **Staging
was fully decommissioned on 2026-07-25** — ECS, RDS, RDS Proxy, all 27 crons, the cron Lambda,
Cognito, ALB, the dedicated VPC/NAT, secrets, IAM roles, log groups and the ACM cert are all deleted.
Both harnesses and their `npm run validate:vector-*` scripts were removed with it.
- **There is no staging deploy target anymore.** Vector (and every) change ships straight to
  **production** (`ecr-push-production.yml` on merge to `main`) and is validated against prod with the
  read-only tools below (`data-validator.mjs`, `firewall-rth-replay.mjs`, the market-open runbook)
  plus the `verify` CI gate. Do NOT reference the deleted `blackout-staging-*` stack or
  `staging.blackouttrades.com`.
- If a pre-prod render/value gate is wanted again, **stand up a fresh ephemeral target first** and
  point a new harness at it — the old one is gone on purpose.

## Largo product contract (standing instruction)
Every product surface exposed to Largo — Helix, Thermal, Vector, Meridian, Night Hawk, SPX — follows
**`docs/audit/LARGO-PRODUCT-CONTRACT.md`** (prose) and imports its types from
**`src/lib/largo/contract/product-read.ts`**. Ten points: time, freshness, absence, identity,
direction, confidence, evidence, provenance, precision, historical context. It exists because
parallel lanes otherwise invent incompatible schemas and the cross-product questions become
unanswerable — not for lack of data, but because it cannot be joined.

Two properties are easy to get backwards, so they are stated here too:
- The contract is **ADDITIVE**. `ProductRead<T>` WRAPS a product's own `T`. **Flattening
  product-specific intelligence to satisfy the contract is a violation, not compliance** — keep both
  the native field and the normalized one.
- **`confidence` must be OMITTED when a product cannot calibrate it.** An invented score is compared
  against another lane's measured one, so fabricated certainty does not stay local — it corrupts
  cross-product ranking. Omission is honest; fabrication is not.

Cross-product **disagreement is represented, never reconciled by the lanes themselves**. Vector and
Helix both read flow and will sometimes differ; that difference is information. A lane that quietly
adjusts its numbers to match a peer has destroyed the signal and left a false consensus.

## Audit toolkit (committed)
- `scripts/audit/data-validator.mjs` — cross-provider validator (Polygon+UW ground truth vs the numbers members see: prices/indices, GEX/greeks, track-record math, malformed-number scan). Secrets from env only; one temp Clerk user per run, always deleted. Exits non-zero on any FAIL.
- `scripts/audit/zerodte-e2e-suite.mjs` (`npm run validate:e2e`) — **pre-open E2E validation gate** across FOUR sections, worst-verdict rollup, **exits non-zero if any REQUIRED section is RED**: **API-POLYGON** (every Polygon/Massive upstream the 0DTE pipeline reads — LIVE — HTTP-200 + schema-shape + sanity-value: grouped-daily ~12.4k rows, VIX 5–90, SPX 1000–20000, option chain carries greeks/last_quote, reference contracts, unified OCC snapshot); **API-UW** (flow-alerts data[], SPX spot-exposures/strike GEX, greek-exposure, screener, darkpool, net-flow/expiry, earnings pre/afterhours); **INFRA** (RDS `blackout-production-postgres` available/Multi-AZ + ElastiCache `blackout-production-redis-rg` available/failover via the AWS CLI — **SKIPPED, never RED, when AWS creds are absent/placeholder**); **DATA-PATH** (Redis board-snapshot path via `/board` + Postgres read path via `/record`, through ONE temp admin Clerk user deleted in `finally` — raw TCP to PG/Redis is blocked here, so validate THROUGH the app). Self-defaults `POLYGON_API_BASE` to `api.massive.com` primary with `api.polygon.io` fallback (first 200 wins, sticky). Pure schema/sanity validators live in `lib/e2e-schema-checks.mjs`, unit-tested by `zerodte-e2e-suite.test.ts` (`npx tsx --test`). Never prints secrets. Flags: `--json --provider=polygon|uw --quiet`. Companion doc: `docs/audit/MONDAY-RTH-READINESS.md` (the full play-generation BLOCKER trace + open checklist). First live run 2026-07-25: all required GREEN (off-hours ambers = empty greeks/trades), DATA-PATH GREEN (111 graded record rows), INFRA SKIPPED (sandbox AWS placeholder creds).
- `scripts/audit/zerodte-sim.mjs` (`npm run sim:0dte`) — **0DTE play simulator** for "what does this change do to today's plays?" Runs the REAL pipeline (`flowAccumulationByTicker` → `buildDeterministicEditionPlays`/`pickChainContract` → `filterPlaysByMaxDte` → `gradePlanFromBars`) against REAL data (multi-day UW flow + live Polygon chains + Polygon minute bars) and prints a per-stage FUNNEL + per-ticker GATE TRACE + generated plays; `--grade=YYYY-MM-DD` backtests a past session with minute-bar outcomes (doubled/stopped/time-stop) on a probed ATM 0DTE contract. Flags: `--days=N --min-premium=N --max-tickers=N --max-dte=N --tickers=A,B --grade=DATE --json --quiet`. Self-defaults `POLYGON_API_BASE`; run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`. Candidate discovery = the accumulation engine (not the full market-wide discovery); see FINDINGS 2026-07-22 for the scope boundary. **Use it to measure any 0DTE change before/after.**
- `scripts/audit/zerodte-gate-compound-funnel.mjs` — **0DTE gate-COMPOUND funnel** (built 2026-09-08/09, operator directive: "is the architecture itself fucked up, or is it one bad floor?"). Answers the question no prior 0DTE tool measured: not "does gate X reject too much in isolation" but "what's the JOINT pass rate once a setup must clear the WHOLE hard-gate stack (G-1..G-19, `evaluateZeroDteGates`) at once" — ~15 independently-tuned gates each calibrated to keep 60-85% of setups compounds multiplicatively, not additively. Runs the REAL `deriveZeroDteSetups` (board.ts, the actual 4-evidence-gate funnel + real score formula) fed by REAL UW flow-alerts (direct REST, not the Postgres table production reads from — same alerts, different pipe, disclosed in the script header), then the REAL `evaluateZeroDteGates` fed REAL day-open VIX + REAL per-ticker/SPY Polygon minute-bar intraday reads (real VWAP/trend/confluence via `computeIntradayRead`/`computeConfluence`) — every block returned is a real gate verdict, not a guess. Reports ISOLATED per-gate failure incidence (how many setups trip THIS gate regardless of others) alongside the JOINT commit count. **Explicitly does NOT measure** (approximated/skipped, printed every run under "NOT MEASURED THIS RUN" so a clean run is never mistaken for exhaustive): G-5 governor (evaluated with an empty book — understates its real bite), G-6 cross-desk conflict (no live Slayer/Night Hawk state), G-7 macro/G-11 halt+earnings (no calendar/feed fetch), G-8/G-9 plan-quality (no live quote fetch), the Cortex veto layer (a separate pass entirely), and BREAKOUT/PIN origins (FLOW only this pass). `--now-et=HH:MM` overrides ONLY the gate stack's own time-of-day clock (G-2/G-12/G-14/G-18) so an off-hours run can still show the RTH-window bottleneck — VIX/SPY/intraday data stays real-as-of-actual-now, clearly labeled. Flags: `--days --min-premium --max-tickers --now-et --json`. First run 2026-09-08 (off-hours, `--now-et=11:00`, n=15 setups post-evidence-gates): **0/15 cleared every gate jointly** — `score_floor` 80%, `confluence_floor` 60%, confirming the compounding hypothesis even at small n. **RTH re-run 2026-09-09 (12:36 ET, real clock, no `--now-et` override, n=26 setups post-evidence-gates from 2235 raw UW alerts): 0/26 cleared every gate jointly, same verdict at 2× the sample and under live RTH conditions — not an off-hours artifact.** Isolated: `score_floor` **84.6% (22/26)**, `confluence_floor` 50.0% (13/26), `single_rail_corroboration` 15.4%, `tape_alignment` 7.7% — `score_floor` alone is now the clearly dominant chokepoint, not a symmetric multi-gate compounding effect. Prompted by the operator's live complaint that day ("still only 3 plays 0dte and all under 1% gain"); triggered the separate #4656 relieved-gex-walls-veto fix (which explains the near-zero-GAIN half of that complaint, not the low-COUNT half — this measurement is the count half, still open). Per the caveats above, several gates remain unmeasured here (G-5/G-6/G-7/G-8/G-9/G-11, Cortex veto), all of which can only make live production pass MORE setups, not fewer — so 0/26 is an optimistic upper bound on today's real commit rate. **Next question — MEASURED, not open anymore (this line was itself stale until 2026-09-17).** `scripts/audit/zerodte-score-floor-outcome-backtest.mjs` (built, buckets straddle the live G-3/G-17 boundary exactly) already answers this: first run (2026-09-10, 18 sessions, n=392) found `SPREAD WITHOUT ORDER` (55-64 blocked graded 25.6% vs 65-74 admitted 14.5%, ρ=−0.20); a 2026-09-17 re-run (28 sessions, n=436, buckets re-split to match G-17's 2026-09-09 65-69/70-74 restructure) **escalated to `INVERTED`** — win rate falls monotonically 25.0%→23.3%→20.5%→14.3% across four real n≥49 bands as score rises, ρ=−1. Full write-up: `docs/audit/0DTE-RESEARCH.md` E6 section; `docs/audit/findings-staging/2026-09-17-zerodte-score-floor-inverted.md`. **No gate changed** — the two bands nearest the live admission boundary (70-74, 75-84) are still n<30, so this argues for a fast real-premium follow-up (F-2's original methodology at today's sample size), not an immediate threshold change.
- `scripts/audit/swing-gate-compound-funnel.mjs` — **swing gate-COMPOUND funnel** (built 2026-09-09/10, the swing-side sibling of `zerodte-gate-compound-funnel.mjs` above). Two 2026-09-08 PRs loosened swing's discovery pool on the same operator complaint (Tier-1 cap ceiling/pool-pct, `maxStructureMovers`, BREAKOUT_MIN_VOLUME/GAIN, and two FLOW premium floors) and the cross-session persistence floor, but nobody had measured (a) whether the pool-size loosening actually widened the Tier-1 pool, or (b) the JOINT pass rate across `v2/gates.ts`'s 5 active commit gates (G-S3 earnings, G-S4 regime, G-S6 confluence, G-S12 halt, G-S14 Cortex). Runs the REAL `accumulationSignalsFromFlow` (FLOW screen, fed REAL UW flow-alerts direct REST) + REAL `screenBreakoutMovers` (STRUCTURE screen, fed REAL Polygon grouped-daily) + REAL `mergeTierZeroScreens`/`rankTierZeroSeeds`/`resolveSwingTier1Cap` (pure, env-parameterized — run under BOTH the current and an explicit pre-loosening env override for a genuine before/after on pool size) + REAL `classifyArchetype`/`regimeFromSpyTrend`/`deriveCatalystReads` (fed REAL Polygon daily bars + REAL UW earnings) feeding the REAL, unmodified `evaluateEarningsGate`/`evaluateRegimeGate`/`evaluateConfluenceGate` (G-S3/G-S4/G-S6) — every gate verdict is real, not a guess. **Explicitly does NOT measure** G-S12 halt (needs a live Redis cluster-freshness read this sandbox can't reach) or G-S14 Cortex (a separate, heavy `fetchVectorFullState` fan-out pass, same discipline as the 0DTE tool's own non-measurement of ITS Cortex layer) — both bias the joint rate UP (can only add real blocks). Only FLOW+STRUCTURE Tier-0 origins are fetched (not POSITIONING/CATALYST/BANGER/VECTOR), which biases G-S6 confluence the OPPOSITE way — DOWN (fewer independent `discoveryPaths` kinds than production's real merge sees) — so unlike the 0DTE tool's one-directional approximations, this one's net bias on the joint number is MIXED, disclosed as such rather than mis-labeled an "upper bound." First live run 2026-09-09: **pool size genuinely widened** (STRUCTURE movers 40→60, Tier-0 merged 209→224, Tier-1 cap 80→101 — a real +26% on the resolved cap) but **FLOW tickers were 193 in BOTH eras, completely unaffected** — because building the before/after surfaced a genuine gap: `swingCorroboratedFlowMinPremium`/`swingLegacyFlowMinPremium` (the two FLOW premium floors the loosening finding claims it lowered) are read nowhere in the pipeline (repo-wide grep: zero call sites outside their own definitions), and even wired in exactly as named would be structurally inert — `flowAccumulationByTicker`'s shared `DIRECTION_MIN_NET_PREMIUM=250_000` (also read by 0DTE/Vector/Helix) already drops any ticker below $250k as "neutral" before either swing floor would ever see it. A literal wire-up was drafted then reverted once traced — it could never fire, so shipping it would read as "fixed" while changing nothing; the real fix needs the shared constant to become per-caller-configurable, out of scope here as a cross-engine change. **Gate joint pass rate (80 of the real 101-name Tier-1 pool, harness fetch-budget bound): 0/80 clear G-S3+G-S4+G-S6 at once** — isolated G-S6 79/80 (98.8%, likely overstated per the origin-coverage bias above), G-S4 37/80 (46.3%, NOT subject to that bias — a real standalone chokepoint), G-S3 1/80 (1.3%, rarely the bottleneck). See `docs/audit/INTENTIONAL-DESIGN.md` item #8 for the full write-up. Flags: `--days --min-premium --max-tickers --json`.
- `scripts/audit/market-banger-scan.mjs` (`npm run scan:bangers`) — **whole-market banger scanner.** Screens EVERY US stock (Polygon grouped-daily, ~12.4k/day) for breakout/momentum movers (gain%, volume, close-strength, price/liquidity filters), ranks by $-volume, and suggests a cheap OTM weekly call per name. `--grade=YYYY-MM-DD` backtests: measures `maxRet` (top-tick) vs hold-to-expiry vs **REALIZED return under a mechanical scale-out** (partial at 2× + trailing runner + hard stop) — the exit rule that converts fleeting bangers into EV (finding them is easy; exiting is the edge — see `docs/audit/0DTE-RESEARCH.md`). Flags: `--date --grade --min-gain --min-vol --top --price-min --price-max --json`. Self-defaults `POLYGON_API_BASE`; run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`.
- `scripts/audit/condor-wr.mjs` (`npm run wr:condor`) — **0DTE iron-condor win-rate backtest** (the reproducible evidence behind the high-WR premium-SELLING engine). Sweeps short-strike widths against REAL minute bars (WIN = close inside both shorts) → the `CONDOR_WINRATE_BY_WIDTH` table in `src/lib/zerodte/iron-condor.ts`; also grades the SHIPPED `selectIronCondor` geometry and reports the honest intraday-BREACH rate (the negative-skew tail). `SPY,QQQ,IWM × 25 sessions`: ±0.6%→77%, ±0.8%→92%, shipped target-80 →98.7% WR / 18.7% breach. Flags: `--tickers --days --end --entry --target --wing --dates --json`. Self-defaults `POLYGON_API_BASE`; run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`. **Calibration-first: evidence, not gating — the ledger graduates it before it sizes real risk.**
- `scripts/audit/zerodte-e2e-healthcheck.mjs` (`npm run healthcheck:0dte`) — **LIVE end-to-end health check for the whole 0DTE "Night Hawk" system** against PROD. One repeatable run that asserts EVERY subsystem is live/producing/tracking/grading and prints a per-stage GREEN/AMBER/RED matrix: **(A)** INFRA/CONFIG (ECS web + market-worker healthy + `ZERODTE_*` discovery flags present — SKIPPED, not RED, when AWS creds absent; never prints secrets), **(B)** DISCOVERY ×3 (FLOW/BREAKOUT/PIN each present, or AMBER with the captured gate/governor/heat reason), **(C)** COMMIT/LEDGER (entry premium + frozen cortex/tier snapshot + origin per committed row), **(D)** LIVE MARKS+P&L (fresh mark staleness bound + Polygon option-quote cross-check), **(E)** EXIT MGMT (OPEN/HOLD/TRIM/CLOSED coherence; a stopped row shows the −50% stop P&L), **(F)** IRON CONDOR *(first-class stage, never skipped)* — real 4-leg geometry (short/long both sides, net credit, wings, breach) + tracking, and **(G)** GRADING/RECORD (`wins+losses+breakeven==graded`). READ-ONLY; one temp Clerk user, always deleted (self-heals leftovers); authenticates once. Exits NON-ZERO if any non-skipped stage is RED (pre-open gate). Flags: `--json --quiet --stage=A,B,...`. Self-defaults `POLYGON_API_BASE`; **run WITH AWS creds when available** for stage A (`node --import tsx scripts/audit/zerodte-e2e-healthcheck.mjs`). Pure verdict/coherence helpers in `scripts/audit/lib/zerodte-healthcheck-eval.mjs` (unit-tested). See `docs/audit/MARKET-OPEN-VALIDATION.md`.
- `scripts/audit/legacy-e2e-healthcheck.mjs` (`npm run healthcheck:legacy`) — **LIVE end-to-end health check for Night Hawk Legacy's next-day digest board** against PROD, the Legacy-lane sibling of `zerodte-e2e-healthcheck.mjs`/`swing-e2e-healthcheck.mjs`. Built 2026-09-10 after the Legacy audit lane had been re-deriving the same three checks by hand every ~15-min cycle — mechanizes exactly that instead of continuing to hand-run it. Three stages, GREEN/AMBER/RED: **(A)** EDITION (`GET /api/market/nighthawk/edition` reachable, not stale, not degraded, carries plays or an honest `no_plays` state — an unreachable fetch is RED, never read as "nothing to show"); **(B)** MARKS (`GET /api/market/nighthawk/legacy-marks` for every OCC resolvable from today's plays via the same `resolveLegacyPlayOcc` the deck adapter uses — each mark positive and within `[bid, ask]`, a crossed book or a mark outside the quoted range is RED, staleness is AMBER); **(C)** RECORD (`GET /api/market/nighthawk/record` reachable and the segment's own win/loss/open/etc. buckets actually sum to its own reported `resolved` count — a mismatch is a real payload defect, not `HTTP 200`-implies-correct). READ-ONLY; auth via `scripts/audit/lib/audit-auth-fetch.mjs` (cron bearer first, Clerk temp-user fallback, released at the end). Exits NON-ZERO if any stage is RED. Flags: `--json --quiet --days=N`. Pure verdict helpers in `scripts/audit/lib/legacy-healthcheck-eval.mjs` (unit-tested — the SKIPPED-vs-GREEN rollup ordering bug this caught before it ever ran live is exactly why the eval logic lives separately and gets its own RED→GREEN test, not just the runner's own live output).
- `scripts/audit/meridian-interaction-audit.mjs` — **Meridian live INTERACTION audit** (desktop 1440 / tablet 1024 / phone 430). Deliberately asks what `meridian-earnings-ui-audit.mjs` cannot: that harness checks whether the right SELECTORS painted, and a panel whose labels overlap into garbage satisfies every one of its assertions — which is exactly how two P2 defects shipped on 2026-08-18. This one measures **behaviour and pixels**: physical intersection between rendered text leaves (parents and invisible nodes excluded, else real hits drown in hundreds of false ones), clipped text, sub-24px tap targets, horizontal body overflow, rapid tab-hammering leaving ≠1 tab active, keyboard reachability + focus ring, deep-link survival across a reload, failed and duplicated API requests, and console errors. Gated on a PAGE-LOADED proof so a blank page / 404 / auth bounce reports `HARNESS`, never a product verdict; a probe that returns `undefined` is also HARNESS, because "the probe never ran" must never read as "clean". One temp Clerk user, deleted in a `finally`. Run from the REPO ROOT with `NODE_USE_ENV_PROXY=1`. Flags: `--base --out --viewport`. First run 2026-08-18 independently reproduced the orbital label collision found by eye (`"MERIDIAN" ∩ "Fundamentals" 24x10px`).
- `scripts/audit/gex-depth-validate.mjs` — **synthetic order book (depth ladder) live validator.** Runs the REAL `buildGexDepthLadder` against REAL Polygon chains and checks it against the levels production already serves: (1) our closed-form BS gamma vs the PROVIDER's gamma at spot, measured RAW before the anchor is applied (post-anchor they agree by construction, so comparing there is a tautology); (2) that the ladder agrees with ITSELF — `shares` differences dealer DELTA while `gamma` sums closed-form GAMMA, computed independently, so calculus requires them to line up; (3) cumulative == running sum of marginals. Built BEFORE the view on the principle that a visualization of a number nobody has checked is worse than no visualization. **It caught three real defects unit tests could not** — a `crossing` derived from flow direction (which turns at spot in EVERY long-gamma book), two successive wall checks that conflated a PER-STRIKE quantity with a WHOLE-BOOK one, and gamma sampled at a band edge while shares integrate across the band. **Measured 2026-08-12: raw BS-vs-provider agreement is 0.1% (TSLA), 0.7% (ASTS), 1.7% (NVDA) but 9.5% (SPY), 15.8% (QQQ), 21.7% (IWM) — the gap IS the dividend yield our r=q=0 form does not model**, which is why the ladder is ANCHORED to the matrix's own `gex.total` at spot. Flags: `--tickers --json`. Run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY NODE_USE_ENV_PROXY=1`.
- `scripts/audit/depth-live-check.mjs` — **post-deploy proof for the depth ladder.** Fetches the ladder the SERVER built and independently REBUILDS one in-process from the raw Polygon chain, then compares crossing + peak band. Agreement means the deployed code path actually ran, used the expiries it claims, and applied the anchor — not merely that a `depth` key exists. `--wait=N` polls while the matrix cache turns over and says so out loud, because **a check run seconds after a deploy proves nothing** (that mistake cost an hour on 2026-08-12: a correct fix read as broken off a pre-deploy cached payload). Tolerance is a band width, not equality — the server built its ladder at a different instant, so spot has moved; demanding equality would fail on a healthy system during RTH. Flags: `--tickers --base --wait --json`. Run with `NODE_USE_ENV_PROXY=1`.
- `scripts/audit/depth-ladder-ui-audit.mjs` — **depth-ladder live UI audit** (desktop 1440 + phone 430). Opens the Depth tab on prod `/heatmap` through the CONNECT-tunnel Chromium and asserts the ladder actually painted: rung count, bar count, spot row, legend, the honest-limits note, zero console errors, and no horizontal body overflow. **Proves the PAGE loaded before judging the FEATURE** — it requires the long-shipped Matrix tab first, because without that guard a blank page, a 404 or an auth bounce all report "Depth tab not found", which reads as a product defect when it is a harness failure. One temp Clerk user, deleted in a `finally`. Run from the REPO ROOT with `NODE_USE_ENV_PROXY=1`.
- `scripts/audit/cls-measure.cjs` — **live Cumulative Layout Shift measurement through the agent-proxy tunnel.** Answers the one question a diff cannot: is the page's CLS actually under 0.1, *measured*, not inferred from an animation change. Installs a `PerformanceObserver({type:'layout-shift', buffered:true})` BEFORE navigation (so the earliest shifts are caught), sums `value` excluding `hadRecentInput` exactly as CrUX/Lighthouse define CLS, then SCROLLS the page to trip any viewport-entry animations (the `sweep`/`spulse` keyframes that caused the homepage desktop 0.55 were scroll/entry-driven — a static load would have read clean). Same CONNECT+tls tunnel as `proxy-browser.cjs`, so Chromium reaches prod; look for `Routed: N ok, 0 fail` (a non-zero fail count makes the number suspect — assets that never painted cannot shift). **Two traps it encodes:** measure at the viewport where the shift lives (the #2453 regression was DESKTOP-only — a mobile-only check would have missed it), and PURGE the Cloudflare edge HTML first (7200s edge TTL ignores the origin's `no-store`, so an unpurged run measures the OLD page and calls a live fix broken — the exact failure mode the SEO lane heartbeat warns about). Exits non-zero on CLS ≥ 0.1 so it can gate. Flags: `--viewport WxH --wait ms --cookie --json`. Run from REPO ROOT with `NODE_USE_ENV_PROXY=1`. First run 2026-08-21 confirmed homepage CLS **0.0002** desktop 1440×900 AND mobile 430×932 post-purge (validating #2453 on production, not from the diff).
- `scripts/audit/firewall-rth-replay.mjs` — **fail-closed firewall RTH replay** (before/after counterfactual). Replays a session's live 0DTE board OLD (guards off) vs NEW (Phase-0 firewall) and diffs which plays each fail-closed guard (far-OTM cap, G-4 `vix_unavailable`, G-7 `macro_unavailable`, cortex `veto_blind`, earnings-all-ranks) would have HELD, grading the delta on real minute bars → loser-avoided vs winner-forgone + net session P&L. Read-only vs prod (one temp Clerk user, deleted). Run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u POLYGON_API_BASE node --import tsx scripts/audit/firewall-rth-replay.mjs`. First run (2026-07-24) held both committed plays, both losers, −54.9% avoided — see FINDINGS.
- `scripts/audit/discovery-recall-probe.mjs` — **discovery recall probe** (design Q10, "no silent caps"). Screens a session with the REAL production screens and splits the qualifying pool at the REAL production cut — momentum re-rank (`rankMoversForChainFetch`) then the **dynamic** cap `clamp(ceil((long+short qualifying) × 0.30), 40, 100)` — into KEPT(rank 1…cap) vs DROPPED(cap+1…pool end), grading each name's intraday continuation on REAL Polygon minute bars (favorable-first long-call proxy) → per-cohort win-rate + the specific dropped winners the cut never saw. The shared split helper is `scripts/audit/lib/breakout-cohort-split.mjs` (unit-tested), also used by `breakout-dynamic-n-ab.mjs`. Read-only, Polygon-only (no UW/DB/Clerk). Flags: `--grade=YYYY-MM-DD --dates=A,B,C --fav=0.015 --entry=10:00 --concurrency=12 --json`. Run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`. **Corrected 2026-08-06** — it previously split cohorts with `screenBreakoutMovers(...).slice(0, KEEP)` ($-volume order, static cap), an ordering production has not used for weeks, so **every BREAKOUT recall number recorded before 2026-08-06 is void** (including the old "`BREAKOUT_MAX_CANDIDATES`=6 / top-6 by $-volume / leaky" summary that used to sit here). Corrected 13-session run (2026-07-20…08-05): KEPT 44.1% (n=1287) vs DROPPED 50.0% (n=1485), dropped tail ≥ kept on 7/13 — win rate does NOT decay with momentum rank, i.e. the ranking (not the cap size) is the component without demonstrated signal. No engine change was made; see `docs/audit/INTENTIONAL-DESIGN.md` §4.
- `scripts/audit/merge-precedence-ab.mjs` — **merge-precedence A/B** (INTENTIONAL-DESIGN item #1). Re-grades a session's multi-origin DISAGREEMENT rows under FLOW-first (shipped) vs evidence-weighted precedence, reading the frozen `entry_context.origin_maps` (WS-06: `origin_direction_map`/`origin_score_map`/`direction_owner`, versioned by `MERGE_POLICY_VERSION`) and grading BOTH candidate directions identically on REAL Polygon minute bars (favorable-first proxy) → which precedence graded better. Offline, read-only, changes NO board behavior. Committed rows are a DB product (raw Postgres blocked here), so pass a ledger export with `--ledger=<path.json>`; else prints INSUFFICIENT DATA (never fabricates a disagreement). Self-defaults `POLYGON_API_BASE` (`/^https?:/` guard); run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`. Flags: `--ledger --fav --entry --json`.
- `scripts/audit/veto-flicker-rate.mjs` — **Cortex veto-flicker rate** (INTENTIONAL-DESIGN item #2). Over a session's ordered scan passes, measures how often a Cortex veto CLEARS within N subsequent passes (`--within`, default 3) → flicker rate + median passes-to-clear + per-ticker churn. **Corrected 2026-09-12: a dwell/hysteresis latch (`cortex-veto-dwell.ts`, `ZERODTE_CORTEX_VETO_DWELL_PASSES`, default 3) shipped 2026-08-25 (PR #2904) and is wired unconditionally into every fresh 0DTE commit — the veto is no longer stateless in production, only `evaluateCortexForCommit` in isolation still is.** A run against data from 2026-08-25 onward measures the post-dwell EFFECTIVE flicker rate (does the shipped dwell reduce it), not the original pre-dwell question; see `docs/audit/INTENTIONAL-DESIGN.md` item #2 for the full corrected account (this line previously described the dwell as not yet added). Offline, read-only. Pass `--passes=<path.json>` (per-pass rosters with `cortex_decision` — exact) or `--rejections=<path.json>` (`zerodte_scan_rejections` `cortex_veto*` codes — approximate); else prints INSUFFICIENT DATA. No Polygon/network needed. Flags: `--passes --rejections --within --json`.
- `scripts/audit/cortex-oppose-magnitude-ab.mjs` — **Cortex `gex-walls` oppose MAGNITUDE A/B** (INTENTIONAL-DESIGN item #6). Does a stronger oppose weight at commit (within an otherwise net-PASS decision) predict a worse forward outcome, or is a live small-sample pattern noise? Reads the SAME already-pinned `entry_context.cortex` blob every committed row carries off `GET /api/market/zerodte/record?days=N` (real production data, one temp Clerk session), buckets GRADED rows by the `gex-walls` oppose weight into four FIXED bands (set before looking at results), and reports win rate/avg P&L per band against a no-oppose baseline, plus a "thin evidence" (≤1 real cortex source) vs rich-evidence split. Read-only, gates nothing — same discipline as `veto-flicker-rate.mjs`. First real run 2026-08-28, 90-day window, 341 graded plays: **NOT MONOTONIC** — the pattern from one live session (SNDK 0.58/META 0.51 oppose weight → real losses; APP 0.40/MUU 0.37 → real wins) did not generalize; the [0.40,0.60) band actually graded BETTER (43.1% WR) than [0.20,0.40) (31.4% WR), and the top band (0.60+) had too few samples (n=7) to trust. What DID hold: any active `gex-walls` oppose (31-43% WR) graded worse than a clean signal (48.3% WR baseline) — a PRESENCE finding, not a magnitude-graduated one. No gate changed. Flags: `--days --min-n --json`.
- `scripts/audit/wall-temporal-stability.mjs` — **PIN wall temporal stability** (INTENTIONAL-DESIGN item #3). Runs the REAL production `evaluatePinRegime`/`pinScore` on each of a session's GEX-wall snapshots, splits qualifying pins into multi-snapshot-STABLE vs SINGLE-snapshot, and grades each fade on REAL Polygon minute bars → do stable walls grade better (evidence for a temporal-stability requirement on the single-snapshot pin test). Offline, read-only. Intraday GEX snapshots are a server-side UW product not reachable offline, so pass `--snapshots=<path.json>` (built by `scripts/audit/gex-wall-snapshot-poll.mjs`, the live intraday poller — authenticates through the app the same way `data-validator.mjs` does and polls `GET /api/market/gex-heatmap?ticker=<T>` on an interval, deriving callWall/putWall/pct/posture with the exact same math `computeGexWalls`/the gamma-flip regime use); else prints INSUFFICIENT DATA (never fabricates a wall). Self-defaults `POLYGON_API_BASE` (`/^https?:/` guard); run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`. Flags: `--snapshots --min-snaps --wall-tol --fav --entry --json`. First attempt 2026-08-05: poller built + smoke-tested live (real auth, real prod data) but RTH was closed (~10h to next open) with no reusable earlier-session capture, so the actual stability measurement is still INSUFFICIENT DATA — see FINDINGS.md for the exact re-run command.
- `scripts/audit/outcome-grading-audit.mjs` — **outcome-grading cross-check** (turns feature-store.ts's comment-only invariant into a tested one). `feature-store.ts`'s `labelFromPlanOutcome` claims byte-identical win/loss agreement with `record.ts`'s `isZeroDteWin`, but the former reads the raw MID (mechanical) `plan_outcome`/`plan_pnl_pct` DB columns while the latter prefers the OFFICIAL WS-10/WS-11 executable/reconstructed-trim-scale lane (`entry_context.executable`) — the two CAN disagree once a row has been executable-graded. Imports BOTH real production functions live (never reimplements), fetches real graded rows from the already-live `GET /api/market/zerodte/record` (raw mid values recovered off `entry_context.executable.mid_plan_outcome`/`mid_plan_pnl_pct`, which WS-10 stamps redundantly), and flags every disagreement. Pure comparison helpers in `scripts/audit/lib/grading-agreement-eval.mjs` (unit-tested, `npx tsx --test`). Flags: `--days=90 --base= --ledger=<path.json> --json`. Self uses `scripts/audit/lib/audit-auth-fetch.mjs` (cron-bearer first, Clerk fallback, temp user released after). First live run 2026-08-05, 90-day window: 141 plays, 30 WS-10/WS-11 executable-graded (the population that can even test the invariant), 130 with evidence on both sides, **126/130 agree (96.9%), 4 real disagreements** (MU/SPXW/META 2026-07-29..08-03: mid `stopped` −50% vs official WIN via WS-11 partial-banking; OKLO 2026-07-30: mid `time_stop` win vs official small loss). See `docs/audit/OUTCOME-GRADING-SPEC.md` for the full grader inventory this measurement is one check out of.
- `scripts/audit/gex-force-rebuild-timing.mjs` — **GEX `?force=1` rebuild-timing harness.** Times N forced matrix recomputes per ticker through ONE long-lived session and reports p50/p90/p95/max plus the fraction breaching a candidate cap, so `GEX_HEATMAP_FORCE_MAX_BLOCK_MS` (a **fail-closed** 55s deadline, env-overridable, picked against the ALB's 120s idle timeout rather than measured cost) can be set from a distribution instead of an anecdote. Sequential by design — concurrent forces on one ticker collapse onto a single inflight rebuild, so the second caller measures the first one's tail and reads as fast. Warmup pass excluded; a 200 carrying zero strikes is NOT counted as a rebuild; the run prints its **market phase** so an off-hours number can never be quoted as an RTH p95. Carries the 45s re-mint jar + 401 retry + AUTH-vs-rebuild bucketing (a run outlives its ~72s JWT, and without it the LAST tickers return 401 in ~60ms and read as "that ticker's matrix is broken and fast"). Flags: `--tickers --n --cap --base --no-warmup --json`. First run 2026-08-14 (overnight): SPY p95 5.4s, SPX 7.3s, QQQ 4.4s, IWM 2.1s, 20/20 clean, 0 over cap — see RUN-LOG. **The cap was NOT changed on this evidence**: overnight is a floor, and the 56.7s SPY observation from 2026-08-13 is still unexplained until an RTH re-run.
- `scripts/audit/meridian-earnings-data-inventory.mjs` — **Meridian earnings per-field FILL-RATE inventory.** Walks live earnings events and buckets every leaf path ALWAYS(>=90%) / USUALLY(>=60%) / SOMETIMES(>=20%) / RARE(<20%), so a panel is never designed against a field prod does not fill. Carries a **COHORT GUARD** (`--min-importance`) after walking straight into the trap it now prevents: sampling earnings by date returns micro-caps with no options market, against which `intel.thermal`, `dark_pool` and `expected_move` all read 0% filled and a redesign would wrongly conclude those datasets are dead. At `importance>=4` they are 10/10, 8-prints-on-10/10 and 10/10. **A fill rate without its cohort is not a fact about the field** — always report which cohort produced it. Found the null-reaction defect below. Flags: `--tickers --min-importance --base --json`.
- `scripts/audit/meridian-earnings-ui-audit.mjs` — **live Meridian earnings UI audit** (desktop 1440 / tablet 1024 / mobile 430) through the CONNECT-tunnel Chromium. Asserts REPORT/ESTIMATES/POSITIONING/HISTORY each painted their required marks, with no horizontal overflow. **Gated on a PAGE-LOADED proof** (desk shell + earnings tab bar) before any tab assertion, and a missing gate reports `HARNESS`, never `RED` — a blank render, a 404 and an auth bounce all surface as "the halo is missing", which reads as a product defect when it is a harness failure. Two traps it now encodes: the timeline mixes macro/FDA/OpEx rows so it must select by the row's own `meridian-theme-earnings` class (clicking the first row lands on a macro print with no earnings tabs), and `ERR_CONNECTION_RESET` on navigation is a **draining ECS replica mid-rollout**, not the egress block — retried once, and each viewport isolated so one failed pass cannot discard the others. One temp Clerk user, cleaned up in a `finally`. Run from the REPO ROOT with `NODE_USE_ENV_PROXY=1`.
- `scripts/audit/cron-dst-audit.mjs` — **does each cron's fixed-UTC schedule still satisfy the ET wall-clock gate its route applies, in BOTH halves of the year?** EventBridge classic Rules (`aws_cloudwatch_event_rule.schedule_expression`) fire on a FIXED UTC clock — they have no timezone support at all; only EventBridge *Scheduler* has `schedule_expression_timezone` — while half the cron routes gate on `America/New_York`. So a schedule that satisfies its gate under EDT can miss it entirely under EST, and **the failure is silent**: the cron fires on time, the route self-skips, and returns 200, which `stale_after_min` cannot see because nothing is late and nothing errored. Expands every deployed cron and reports per route: registered UTC cron · what the route gates on · fires-hit under EDT · under EST. Runs TWO checks, because the bug has two forms — **A: ET-GATED** (a gate that stops being satisfied → silence) and **B: ET-INTENT** (no gate at all, so the job still RUNS, just on the wrong side of the event it was scheduled around, emitting output that looks valid — strictly worse). Reads the DEPLOYED manifest from blackout-infra rather than `cron-registry.ts`'s `schedule_cron_utc`, which is only a mirror; refuses to print a verdict if it cannot see that file. Two discriminations keep it from crying wolf: a wide band that brackets its ET window in both offsets is CORRECT, not drift (`banger-live-sync`), and an early fire whose writer is idempotent-last-write-wins is repaired by its own next fire (`gex-eod-snapshot`). Flags: `--infra=<path> --json`. Exits non-zero on any broken job. First run 2026-08-21 found `x-autopost` (39 in-window fires under EDT, **0** under EST) and `banger-discovery` (fired 15:15 ET in winter — 45 min BEFORE the close — and committed positions off an unsettled tape); confirmed `nighthawk-morning-confirm`, `nighthawk-outcomes`, `spx-signal-observe` and `swing-discovery` correct in both offsets. Companion: `scripts/audit/cron-schedule-coverage.mjs` answers the different question of whether a route is scheduled *at all*.
- `scripts/audit/g11-print-window-outcome.mjs` — **G-11 print-window counterfactual** (INTENTIONAL-DESIGN §5's missing half). §5 built `earnings-print-window.ts` (Benzinga print-TIME classifier, sharper than G-11's DATE-grained block) but stopped at a count of over-blocked rows — "the missing half of the evidence is the graded outcome... needs real minute bars." This pulls every CONFIRMED Benzinga structured-earnings row (importance floor) over a real window, classifies with the same logic (mirrored in `lib/print-window-eval.mjs`, 8 unit tests — keep in lockstep with `earnings-print-window.ts`, it's a copy not an import so a plain `.mjs` script avoids TS path aliases), and for every row G-11 over-blocks (`after_close`/`pre_open_landed`) pulls REAL Polygon 1-minute RTH bars and measures realized range% against a same-day SPY/QQQ/IWM baseline. **Not a graded P&L backtest** (that needs the full pipeline — zerodte-sim.mjs) — it answers the narrower question of whether an exemptible day still carries elevated vol worth respecting despite zero direct print-gap risk. First run 2026-08-28, 4-week window: 445/447 rows exemptible, median realized RTH range **4.06% vs 0.73% baseline (~5.6x)** — argues against a naive unblock; a liquidity/cap-matched single-stock control (not just index ETFs) is the natural next step before any gate change is drafted. No gate touched. Flags: `--days --importance --json`.
- `scripts/audit/tier-exit-mode-ab.mjs` (`npm run ab:tier-exit-mode`) — **C-tier/untiered exit-mode A/B** (Task #59, `docs/audit/0DTE-RESEARCH.md`'s "Follow-up scoped but BLOCKED" note). Does the shipped `ratchet` exit for C-tier/untiered 0DTE plays (`resolveExitModeForTier`, `exit-sync.ts`) beat the DEFAULT-OFF `trim_scale` exit (A/B-tier's own E5-measured ⅓@+25%/⅓@+50%/run scale-out), or was "C stays ratchet" ever actually measured for that population specifically? Pulls the real historical C/untiered population from `GET /api/admin/zerodte/tier-export` (PR #3112 — real historical `tier` via `tierFromEntryContext`, plus `entry_premium`/`top_strike`/`expiry` the public `/record` route drops), fetches each real contract's Polygon minute bars, and re-grades every row under BOTH modes through the SAME shipped `evaluateExitState`/`TRIM_SCALE_RULES` — the bar-replay harness (not the graded decision logic) is copied from `zerodte-sim.mjs`'s own script-local `gradeThroughExitEngine`/`gradeTrimScaleExit`, so it can't silently drift from what the board actually runs. **First live run 2026-08-29, 90-day window: 111 plays, 99 graded both ways — RATCHET wins (45.5% WR / +5.5% avg P&L) vs trim_scale (38.4% WR / −7.3% avg P&L), a −12.8pp delta AGAINST trim_scale, the opposite of the A/B-tier E5 result.** Likely driver: ratchet let 43/99 rows run to `runner_close` vs only 18/99 under trim_scale. **No gate changed** — this argues to LEAVE the shipped C-tier/untiered→ratchet default, not flip it; a single 90-day sample doesn't close the question permanently but does answer the one that was open. Read-only, admin-gated HTTP (temp Clerk session, released) + pure Polygon bars. Flags: `--days --min-n --regime --base --json`.
- `scripts/audit/cortex-source-timeout-outcome-ab.mjs` — **Cortex source-timeout outcome A/B.** Does a commit whose `entry_context.cortex.absent` array carries a `CortexSourceTimeout` (gex-walls/wall-trend/darkpool-confluence/catalyst-news reader failure) grade worse, or does the existing THIN_EVIDENCE tier discount already price the risk? Built after a live commit spot-check (2026-09-01 AAPL) showed three sources timing out in one pass — `gex-walls`, `wall-trend`, `darkpool-confluence` share ONE upstream read (`fetchVectorFullState`, `fetch.ts`'s own comment: cold-cache fan-out "routinely takes 4-6s" against an 8s `CORTEX_SOURCE_TIMEOUT_MS`), confirmed by this script's by-source counts always tying exactly. **First run, 30-day window: 19% of all 227 graded commits carry >=1 timeout (n=35), spread across 30 tickers/15 dates — no single confound. Commits WITH a timeout graded win_rate 57.7% / avg_pnl +4.3% vs WITHOUT 41.5% / -5.74% — NO DEGRADATION; if anything the timeout bucket graded better in this sample.** No gate changed — same INTENTIONAL-DESIGN.md discipline as `cortex-oppose-magnitude-ab.mjs`: the existing THIN_EVIDENCE discount is not obviously under-pricing this risk, so it stays as-is. Read-only. Flags: `--days --min-n --json`.
- `scripts/audit/helix-score-signal.mjs` — **does HELIX's conviction score rank anything?** (HELIX-MAP §9.7). `score` is `min(60, premium/$1M × 60) + sweep(25) + 0dte(15)`, so every print at or above $1M contributes the same 60 premium points and the top of the range is nearly empty. The map named the signal ledger as the only instrument that could test it — at the time this ran, that ledger **had no writer**: `helix-signal-outcomes` was fully registered in `cron-registry.ts` yet absent from blackout-infra's deployed `cron-jobs.json` (verified 2026-08-23). **UPDATE (2026-09-03, verified live): the writer now exists** — `blackout-production-helix-signal-outcomes` is an ENABLED EventBridge rule (`cron(*/15 11-21 ? * MON-FRI *)`) correctly targeting the `hit-cron` Lambda, confirmed actually firing via live CloudWatch Logs (9/9 successful `200` invocations, 17:30–19:31 UTC, stopping at RTH close as scheduled) — so the ledger this script's own map named as the right instrument is populating now; a re-run against it (rather than the underlying-forward proxy below) is the natural follow-up, not yet done. The methodology below remains valid regardless — it graded each print's own underlying forward on REAL Polygon minute bars instead, direction from option type **×** aggressor side (`flowDirection`, the rule the drilldown already ships). **First run: 748 prints graded across three horizons — every bucket 41–53% win rate, the BEST bucket changes at every horizon, and the rank correlation FLIPS SIGN (ρ=+0.40 at +30min, −0.40 at +60min). Verdict `SPREAD WITHOUT ORDER` at every horizon.** The verdict logic itself had to be corrected mid-build: it originally graded on SPREAD alone and called a 10.9pp scrambled spread `SEPARATES` — **a spread is not a ranking**, so it now requires a monotonic Spearman trend as well, and distinguishes `SPREAD WITHOUT ORDER` and `INVERTED` from `RANKS`. Only 84/748 (11.2%) score above 59, confirming the saturation. **Scope discipline it encodes:** it measures direction in the UNDERLYING, not option P&L — no strike, decay or exit rule — so a flat result is evidence score does not rank *direction*, never proof it is useless for sizing; and it refuses a verdict from buckets with n<30, **naming** what it dropped rather than quietly averaging over 4 rows. Pure helpers in `lib/helix-score-eval.mjs` (7 unit tests). Self-defaults `POLYGON_API_BASE` with the `/^https?:/` guard — this sandbox ships it as the literal unresolved string `"POLYGON_API_BASE"`, and a truthiness check alone 404s every bar fetch and reports "0 rows graded", which reads as missing data rather than broken config. Flags: `--horizon --max --json`. Run with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY`.
- `scripts/audit/zerodte-trim-bank-live-ab.mjs` — **0DTE trim_scale tranche-banking A/B** (member live-book audit directive, 2026-10-20: "verify whether the intended trim ladder is +25/+50/+100... explain which rules closed today's winners before the first trim... check whether those rules conflict with the intended ladder, and test any correction before changing production"). CONFIRMED a severe, live gap: every trim_scale-committed (A/B-tier) play closed today — and across a real 14-day `/record` cross-check (109 rows with a WS-11 reconstruction) — exited via the SAME shared `peak*0.4` floor the ratchet mode uses, `timeline_tranches:null`, zero genuine partial banks, EVEN when the row's own WS-11 bar-walk reconstruction shows a real, achievable first-tranche price the underlying genuinely reached (MSTR 2026-10-16: real tranche at 12:35 ET banking 1/3 at +16.13%, a 2nd at 13:06 ET at +45.16% — yet the real, as-managed outcome was a single ratchet exit at +5%). Root cause this is consistent with (`exit-sync.ts`'s `resolveTrimBankLive`/`resolveTrimRegimeLive`): when effectively off, `trimsTaken` is recomputed every tick as `trimTranchesArmed(peak,regime)` — the SAME function `decideTrimScale`'s own `armed` variable uses — so `trimsTaken===armed` by construction and the trim-ladder's TRIM action is structurally unreachable, falling straight through to the shared floor every time. Independently confirmed live: every `exit_policy_snapshot.trailing_rule` checked shows `active_regime=neutral` regardless of the row's own `session_regime` (`range` in several cases), proving `resolveTrimRegimeLive` isn't honoring the stamped regime. Could NOT verify the live env values directly (no AWS creds this sandbox) — the inline code comments claim "ON by default," contradicting both FINDINGS.md's own account (`ZERODTE_TRIM_BANK_LIVE` "merged disarmed... a deliberate operator follow-up"; `ZERODTE_TRIM_REGIME_LIVE` "stays off") and the observed production behavior; only the EMPIRICAL zero-banks-ever fact is confirmed. Built and ran the real-cost test before any change: replays the real historical trim_scale population on real Polygon minute bars through the REAL imported `exit-engine.ts` functions, `broken_live` (today's real mechanics) vs `fixed` (a genuine monotonic trims_taken latch). **45-day window, cap 100/half, n=96/90 graded (8/96, 19/90 ever armed a tranche — median real peak across 249 rows is only +5.5%, well under the +20% first trigger): mean_delta TRAIN -0.39% (CI [-1.31,+0.53]), VALIDATION -0.61% (CI [-1.55,+0.34]) — both INCONCLUSIVE, but consistently slightly negative both halves, same direction as the sibling loss-side-exit-ab.mjs finding.** **v2 (member follow-up — verify effective flags, test each separately/together, realistic fills):** confirmed BOTH flags effectively off via two independent OBSERVED (not inferred) production signatures — every real `exit_policy_snapshot` shows `active_regime=neutral` even for `session_regime=range` rows (REGIME_LIVE off), and zero genuine tranche banks across 122 real rows despite ~18% clearing a qualifying peak (BANK_LIVE off, statistically implausible otherwise). Rewrote the script to test all 4 flag combinations + a literal +25%-first-trigger variant, with fills switched from a bar-derived mechanical price to a real point-in-time NBBO quote at each fill's own timestamp (bid side, matching `executableFill`'s own convention). **45-day window, n=57/55 graded per half (cap 60): every cell INCONCLUSIVE, and the point estimate now FLIPS SIGN between TRAIN (+0.74 to +0.77%) and VALIDATION (-0.09 to -0.21%) for BANK_LIVE/BOTH** — a weaker, more honest "no reliable edge either way" result than v1's consistent-negative lean once realistic bid-side fills replace the frictionless assumption. REGIME_LIVE alone never banks anything (~0 delta both halves — its only lever, the trend-regime dead zone, is rare in this sample). The literal +25% cell was byte-identical to the shipped +20% cell in both halves — the gap between stated intent and the shipped constant never changed which bar armed a tranche in this sample. **No gate/exit rule/env flag changed** — fixing this is a config decision, explicitly reserved for operator review; two rounds of real-cost testing have not established a clear economic case either way, so the recommendation is NOT to flip the flags on current evidence. Protective/time exits (hard stop, thesis-break, flat-timeout, the shared floor) independently verified intact, checked every bar in every cell before any trim logic — never forced to wait for a profit target. Flags: `--days --max-per-half --fee-per-leg --base --json`. See `docs/audit/0DTE-RESEARCH.md`, "Live trim_scale tranche-banking never fires in production" section.
- `scripts/audit/zerodte-loss-side-exit-ab.mjs` — **0DTE loss-side early de-risk A/B** (member live-book audit directive, 2026-10-20: "why are we closing winners around +8% while holding numerous positions down 20-34%... test proposed improvements on separate historical sessions with realistic costs before changing production rules"). `exit-engine.ts` actively de-risks WINNERS early (ratchet arms off a peak as low as +5%; trim_scale banks a third at +15-40% peak) but has NO symmetric loss-side mechanism — only the -50% hard stop, an evidence-based thesis-break, or `flat_theta_bleed` (unreachable once a position has moved past -10%). Tests the obvious candidate: a loss-side tranche, symmetric in spirit, layered ONLY on the still-fully-open loser population (never touches a row that already banked profit). Pulls the real historical committed population (`GET /api/admin/zerodte/tier-export`, same source `tier-exit-mode-ab.mjs` uses), replays each row's REAL contract minute bars under its OWN frozen `exit_policy_at_commit` using the REAL, imported `exit-engine.ts` functions (`ratchetFloorPct`/`trimTranchesArmed`/`trimScaleFloorPct`/`ratchetTargetReached`/`TRIM_SCALE_RULES` — never reimplemented), real point-in-time NBBO quotes, the same $100-multiplier fee model its sibling real-cost scripts use. Thesis-break/`flat_theta_bleed` NOT replayed (no point-in-time Cortex evidence to reconstruct — same disclosed gap `swing-early-trim-ab.mjs` has). Chronological TRAIN/VALIDATION split. **First live run, 45-day window, n=29/half (capped), 4 thresholds (-15/-20/-25/-30% × 10-20min age floor): every threshold's mean_delta is NEGATIVE in BOTH halves (TRAIN -2.48..-0.08pp, VALIDATION -3.39..-2.37pp — larger, not smaller, held out) — no CI clears zero, but the direction is consistent across all 8 cells, the OPPOSITE of a confirming result.** A naive P&L-threshold loss cut is not supported by real data — likely the same chop-vs-signal mechanism E5 already found on the profit side. **No gate changed** — the asymmetry is real and now measured on both sides; a smarter evidence-weighted (not bare-%) loss-side candidate remains open. Flags: `--days --max-per-half --fee-per-leg --base --json`. See `docs/audit/0DTE-RESEARCH.md`, "Loss-side early de-risk A/B" section.
- `scripts/audit/swing-early-trim-ab.mjs` — **Swing early-trim A/B** (Night Hawk Swings outcome-driven improvement mandate, 2026-09-10). `SWING_SCALE_OUT_POLICY` (`src/lib/swing/exit-policy.ts`) has exactly ONE trim rung — bank 50% at +100% premium gain, run the rest — and a live loss-taxonomy pass found several real closed positions with real double-digit MFE (14-82%) that fully round-tripped into a steep stop-out with zero intermediate protection because none of them ever reached +100%. **Does NOT replay the real decision engine** (unlike `tier-exit-mode-ab.mjs`, which can, because 0DTE's ladder mechanics ARE its status machine) — swing's real management (`evaluateSwingManagement`) also gates on thesis-break/catalyst/regime/flow signals unreconstructable from historical bars without fabricating them. Instead measures the one honest, tractable question: using each closed position's REAL entry/peak/exit premiums (the exact same mechanical peak-vs-trigger math `buildTerminalExitLadder` already uses), would an EARLIER trim rung have banked a better blended outcome, assuming the runner still closes at the real recorded exit (banking an earlier partial doesn't change the underlying's future price path — the one stated simplification). Paired comparison (same trade replayed under both policies) with a normal-approx CI on the mean paired delta, never a bare point estimate. Pure logic in `lib/swing-early-trim-eval.mjs` (8 unit tests). **First live run 2026-09-10, 90-day window, 31 closed chains: current +100% rung reach rate only 12.9% (4/31) — confirms it's rarely reachable at all.** Candidates 30/40/50/60% all INCONCLUSIVE (widest, most promising: +40% trigger, mean delta +3.1pp, CI [-4.79, 10.98] — straddles zero); only +80% separated, and it favored the SHIPPED policy (mean delta -1.28pp, CI [-2.48, -0.08]). **No gate changed** — promising direction on the lower triggers but n=31 cannot separate it from noise; the natural next step is re-running as the closed population grows, not touching the constant on this evidence. Read-only, cron-bearer/Clerk auth via `audit-auth-fetch.mjs`. Flags: `--days --base --json`. **Re-run 2026-10-17 (Night Hawk Swings standing mandate, population grown to 56 closed chains, same 90-day window): current +100% reach rate still low, 9/53 (17%).** The 2026-09-10 run's "most promising" candidate (+40% trigger, then +3.1pp mean delta) **flipped sign** at the larger sample — mean delta now -1.02pp, CI [-6.27, 4.23], still INCONCLUSIVE but no longer pointing the hopeful direction; read that reversal itself as the evidence this discipline exists to surface (a thin-sample "promising" lean is not a finding). More decisively: **two bands now separate, not just one** — trim@60% (mean delta -3.07pp, CI [-5.41, -0.74]) and trim@80% (mean delta -1.69pp, CI [-2.71, -0.67]) both show CURRENT SEPARATED (better), both CIs now fully below zero. Growing the population didn't surface a case for earlier trimming — it strengthened the case against it. **No gate changed** — this argues to LEAVE `SWING_SCALE_OUT_POLICY`'s single +100% rung as-is, same as the sibling 0DTE `tier-exit-mode-ab.mjs` conclusion; re-run again as the closed population keeps growing rather than treating two measurements as final.
- `scripts/audit/swing-score-calibration.mjs` — **Swing score-calibration reliability diagram** (Night Hawk Swings v6 outcome-driven mandate item 3, 2026-09-10). Sharper than "does score/origin predict big winners" (v5, still open): does a play scored ~70 at commit actually win close to 70% of the time? Buckets every closed chain's commit score by QUANTILE — equal population per bucket, not fixed score ranges, because swing's much smaller closed population than Helix's makes a literal ten-way decile split dishonest at low n (`chooseBucketCount` caps at 10 but shrinks to whatever keeps each bucket at `minPerBucket`, disclosed every run) — and checks whether realized win rate is monotonic across buckets. Same verdict discipline as `helix-score-signal.mjs`'s `scoreSeparation`, deliberately copied rather than reinvented: RANKS requires BOTH a real spread AND a monotonic Spearman trend, never a spread alone (that tool's own history: a 10.9pp SCRAMBLED spread was once mislabeled "SEPARATES"). Pure logic in `lib/swing-score-calibration-eval.mjs` (9 unit tests). **First live run 2026-09-10, 90-day window, 31 closed chains, 10 buckets (n=3-4 each — thin, disclosed, well below Helix's own minN=30 bar): verdict `SPREAD WITHOUT ORDER`, spread 66.7pp, rho=0.559 (just under the 0.6 RANKS threshold).** The middle score band (49-57, 66.7% WR) outperformed every high-score band (60-86, all 33.3% WR) — score does not cleanly rank outcome in this sample. **Read with real caution**: n=3-4/bucket is anecdote-level, nowhere near Helix's own minN=30 discipline; this is a first look, not a conclusion — re-run as the closed population grows before treating the ranking (or its absence) as established. No gate/scoring weight changed. Flags: `--days --min-n --base --json`. **Re-run 2026-10-17 (Night Hawk Swings standing mandate, population grown 31→56 closed chains, same 90-day window, buckets now n=5-6 each — still thin vs Helix's minN=30 but materially less so than the first run): verdict still `SPREAD WITHOUT ORDER`, but both headline numbers moved toward "no ranking" rather than away from it — spread narrowed 66.7pp→23.3pp and rho fell 0.559→0.442 (further from, not closer to, the 0.6 RANKS threshold). The 2026-09-10 run's best-performing band was the MIDDLE of the score range (49-57, beating every higher band); at n=56 the best band is now 74-76 (40.0% WR) and the worst is 0-5 (16.7%) — a different bucket pair entirely, consistent with the original "best bucket" being thin-sample noise rather than a real local optimum. **No gate/scoring weight changed** — growing the population did not surface a case for score-based ranking; if anything it weakened the already-inconclusive first look. Re-run again as the closed population keeps growing.
- `scripts/audit/swing-loss-taxonomy-segment.mjs` — **Swing loss-taxonomy segmentation** (Night Hawk Swings v6 outcome-driven mandate item 1, 2026-09-10). Does this lane's hand-curated 31-chain loss taxonomy (5 BAD_EXIT / 3 BAD_ENTRY / 3 VARIANCE, journaled 2026-09-10) conceal a Simpson's-paradox-shaped concentration once split by ARCHETYPE, SUB-LANE, or broad-market REGIME, or is the loss shape genuinely spread evenly? Classifies every closed chain mechanically (peak-vs-entry MFE vs exit P&L — a fresh, disclosed rule, not a re-run of the hand-curated list; see `lib/swing-loss-taxonomy-segment-eval.mjs`'s header) rather than relying on the original by-eye pass. `archetype`/`subLane` come straight off `GET /api/market/swing/record`'s `closedDeck`; REGIME is not exposed on that route (it lives server-side in `feature_vector.pil_regime`, pinned at commit but never surfaced to the record route), so it is independently RECONSTRUCTED the same way `swing-gate-compound-funnel.mjs` already does for live candidates — the REAL `regimeFromSpyTrend` (swing-ingest.ts) fed REAL Polygon SPY daily closes, sliced to only the bars available as of each chain's own `committedAt` (never "today" — that would leak the future into a historical read), direction-aligned exactly as production does; a chain committed too early in the fetched window honestly reads UNKNOWN rather than guessing (needs >=55 daily bars for `emaStackFromCloses`'s trend stack to exist at all). Segments below `--min-n` are still reported with their real n (never dropped), flagged `[THIN]`; a segment is only flagged as a real divergence when it clears `--min-n` AND its own loss rate differs from the aggregate by >=20pp — thin segments are never flagged no matter how extreme they look. Pure logic in `lib/swing-loss-taxonomy-segment-eval.mjs` (11 unit tests). **First live run 2026-09-10, 90-day window, 31 closed chains (27 classifiable, 4 dropped as unclassifiable — missing entry/peak/exit basis), aggregate loss rate 44.4%: by ARCHETYPE and by REGIME, nothing diverges >=20pp from the aggregate at n>=5 (closes the standing open G-S4 regime-gate calibration question — RISK_ON 47.4% vs RISK_OFF 50.0% loss rate, no meaningful gap at this sample size, no evidence the regime gate needs recalibration on this basis). By SUB-LANE, TACTICAL diverges real: n=5, 80% loss rate (1 BAD_EXIT + 3 BAD_ENTRY of 5), +31.6pp vs the 44.4% aggregate — the only segment that clears the bar.** n=5 is the noise floor this lane's own 3-instance discipline requires before naming a pattern, so this is flagged as a real signal worth watching, not yet acted on — the natural next step is re-running as the closed TACTICAL population grows past 5, not touching a gate on one measurement. No gate/calibration changed. Flags: `--days --min-n --base --json`.
- `scripts/audit/swing-cadence-gap-recall-probe.mjs` — **Swing discovery-cadence gap recall probe** (NEEDS_MEASUREMENT item 1, Night Hawk Swings outcome-driven improvement mandate). `scan-cadence.ts`'s own header documents the design: discovery runs in five ET-anchored phase windows, and two real gaps exist every session day — 9:15-12:00 ET and 13:00-15:00 ET — where FLOW accumulation is never screened at all. Intentional (session-anchored cadence, not a heartbeat), but nobody had measured whether real tickers actually cross neutral→directional INSIDE those gaps, and if so whether the underlying already moved favorably before the next covered phase could ever see it. Runs the REAL `accumulationSignalsFromFlow` TWICE per gap (start/end boundary, each fed only `alerted_at <= boundary` rows — the caller-side future-leak guard this shared engine itself doesn't provide, same discipline `swing-loss-taxonomy-segment.mjs` uses for its regime reconstruction) against REAL multi-day UW flow (direct REST, same disclosed swap as the gate-compound-funnel tools), classifies each ticker's transition and refines its exact qualifying moment via a fresh pure helper set (`lib/swing-cadence-gap-eval.mjs`, 15 unit tests — gap-window derivation as the exact complement of the REAL imported `SWING_SCAN_PHASES`, transition classification, per-alert-timestamp moment refinement via re-testing the real engine, a DST-safe ET→UTC conversion), then grades gap-qualified tickers' forgone move on REAL Polygon minute bars (equities via `fetchStockMinuteBars`, indices routed to `fetchIndexMinuteBars` with the `I:` prefix). **Does NOT replay the full swing dossier/gate stack** — measures only whether FLOW-accumulation-alone crossing into directional inside a gap already carried a real, sign-aligned price edge by the time discovery could structurally see it (the next covered phase's start = the gap's own end boundary), not an end-to-end backtest of what a caught-earlier trade would have graded. First live run 2026-09-12, 4 real ET session days (2026-09-08…09-11), 319 gap-qualified transitions out of 2599 already_covered / 1240 never_qualified (234 in the 9:15-12:00 gap, 83 in 13:00-15:00, 2 in the tiny 16:00-16:15 seam, 0 in the pre-dawn gap): **only 16/314 graded (5.1%) showed a ≥1.5% sign-aligned forgone move, mean sign-aligned move +0.07%** — 15/232 (6.5%) for the morning gap vs 1/81 (1.2%) for the afternoon gap. **No gate/cadence change made** — this argues the documented cadence gaps are cheap in practice at this sample size, not a real recall leak; re-run as more session days accumulate before treating this as settled, same single-sample-caution discipline as every other swing v6 measurement this week. Read-only, no Clerk/DB needed (public UW/Polygon reads only). Flags: `--days --min-premium --fav --max-tickers --json`.
- `scripts/audit/swing-pre-entry-drift-probe.mjs` — **Swing pre-entry drift probe** (NEEDS_MEASUREMENT item 2, Night Hawk Swings outcome-driven improvement mandate). How much of a closed swing position's eventual favorable underlying move had already happened BEFORE it was ever committed — i.e., is discovery systematically catching moves late (chasing), or entering with real room still ahead? **Building this surfaced a genuine data-shape trap**: `GET /api/market/swing/record`'s `closedDeck.firstSeenAt` reads as "when this ticker was first discovered," but live-verified (5/5 sampled, byte-for-byte): it's IDENTICAL to `committedAt` on every closed position — traced to `closed-plays.ts` stamping it at POSITION-ROW creation (commit), not true discovery. The REAL, earlier discovery timestamp lives on a different, admin-gated route: `GET /api/admin/swing/accumulation-export`'s `swing_candidate_accumulation` rows carry their own real `first_seen_at` ("Never re-stamps first_seen_at" per the DB layer's own comment) plus a `promoted_position_id` — this probe JOINS the two real routes on `positionId === promoted_position_id` rather than trusting the misleading field name, the same "verify the value, not the name" discipline this toolkit applies everywhere else. Grades the underlying's own sign-aligned move (real Polygon daily bars) from the REAL discovery moment to commit (pre-entry drift) against commit to its own best post-entry close within [committedAt, exitAt] (the underlying-price analogue of an option's MFE, since `closedDeck` only exposes `peakPremium` at an unknown date, not a peak-underlying-price timestamp). Pure classification/join logic in `lib/swing-pre-entry-drift-eval.mjs` (17 unit tests) — categorical buckets (`no_pre_entry_drift`/`no_post_entry_capture`/`measurable`/`insufficient_data`) rather than a single ratio, so a non-well-posed case is named, never forced into a fabricated number. **Disclosed limitation**: daily-bar granularity can't resolve a same/adjacent-day round trip (no bar falls strictly inside a short [committedAt, exitAt] window) — first live run 2026-09-12, 90-day window, 30 real chains (1 with no accumulation-export match, disclosed): 9/30 (30%) landed in `insufficient_data` for exactly this reason. Of the rest: 9 `no_pre_entry_drift`, 7 `no_post_entry_capture`, **5 `measurable` (mean drift fraction 50.0%)** — a genuine first look, thin (n=5), read with the same caution as every other swing v6 measurement this week; re-run as the closed population grows, ideally against minute bars for the granularity gap, before treating either number as settled. No gate/engine changed. Flags: `--days --lookback-buffer --max-tickers --json`.
- `scripts/audit/swing-regime-gate-recall-probe.mjs` — **Swing regime-gate (G-S4) recall probe** (NEEDS_MEASUREMENT item 3, Night Hawk Swings outcome-driven improvement mandate). `swing-loss-taxonomy-segment.mjs`'s regime segmentation (2026-09-10, RISK_ON 47.4% vs RISK_OFF 50.0% loss rate on CLOSED positions) only answers "how do positions that already cleared G-S4 perform" — it cannot show how the candidates G-S4 actually BLOCKED would have performed had they been let through, because that population never reaches the closed-position route at all (survivorship bias). This probe closes that gap on real CANDIDATES instead: takes a real multi-day pool of FLOW-directional tickers (`accumulationSignalsFromFlow`, the shared engine `swing-cadence-gap-recall-probe.mjs` also uses), reconstructs each one's REAL G-S4 verdict as of its own qualifying day (`regimeFromSpyTrend` fed real SPY daily closes, direction-aligned, then the real, unmodified `evaluateRegimeGate` — identical reconstruction to `swing-loss-taxonomy-segment.mjs`'s own), and grades EVERY candidate's own forward sign-aligned move over a fixed 5-trading-day horizon (real Polygon daily bars) regardless of which side of the gate it landed on. **A real bug surfaced while building it**: the first cut's flow-row mapping omitted `strike`/`expiry`, which `flowRowsToAlertRows` silently drops as unparseable — `accumulationSignalsFromFlow` returned an EMPTY map every run (0 directional candidates from 9532 raw alerts), which read as "no candidates in this window" rather than a wiring bug until traced; fixed by mapping `strike`/`expiry`/`ask_pct`/`alert_rule` via the same `extractChainFieldsFromRaw` recipe every sibling tool in this toolkit already uses. Pure classification/comparison logic in `lib/swing-regime-gate-recall-eval.mjs` (14 unit tests, incl. a fixture proving the comparator correctly reports ~0 delta when a gate splits an arbitrary non-informative half — so a future "no separation" result reads as a real finding, not a broken comparator). **First live run 2026-09-12, 60-day window, 8 real ET session days, 1649 directional candidates (regime bands: 885 RISK_ON / 764 RISK_OFF), 116/120 budget-graded (single day's candidates dominant at this budget, disclosed via the toolkit's standard SKIPPED(BUDGET) line): G-S4 BLOCKED (RISK_OFF/UNKNOWN) n=59 — 27.1% favorable / mean move −2.68%; G-S4 CLEAR (NEUTRAL/RISK_ON) n=57 — 47.4% favorable / mean move +2.81%. Delta: −20.2pp favorable, −5.48pp mean move — BLOCKED candidates graded materially worse on both measures.** This answers the standing question directly: at this sample size, G-S4 is separating a genuinely-bad half, not an arbitrary one — no evidence the gate needs loosening. No gate changed by this measurement. Flags: `--days --min-premium --horizon-days --fav --max-tickers --json`.
- `docs/audit/OUTCOME-GRADING-SPEC.md` — **outcome-grading specification**: every win/loss/breakeven grading function across 0DTE (4 plan.ts graders + record.ts's two tracks + feature-store.ts), Iron Condor, Swing (5-truth grader), and Banger (shared scale-out grader) — which layer calls which, and which pairs are INTENTIONALLY different views (mid vs executable, mechanical vs as-managed) vs which are SUPPOSED to be IDENTICAL (feature-store vs record — now checked by the audit script above).
- `docs/audit/INTENTIONAL-DESIGN.md` — **deliberate 0DTE design decisions** + the specific offline measurement that would justify revisiting each: (1) FLOW-first merge precedence, (2) stateless Cortex veto (no hysteresis), (3) single-snapshot PIN wall test, (4) static `BREAKOUT_MAX_CANDIDATES` (measured by the discovery-recall-probe; dynamic-N parked as a documented follow-up). The three A/B harnesses above are its companion tools. Keep updated as measurements run.
- `docs/audit/0DTE-UNIFICATION-DESIGN.md` — **design of record** for collapsing the two 0DTE engines into ONE whole-market board (①'s gate/Cortex/governor spine + ②'s discovery/condor/scale-out), the fail-closed negative-play firewall, EV trade-management, and the 5-phase build plan. Legacy = separate post-close next-day digest, untouched.
- `docs/audit/0DTE-RESEARCH.md` — evidence-driven research map + prioritized plan for the 0DTE grinder AND the whole-market banger engine (confluence, timing, exits, regime). Keep it updated as experiments run.
- `scripts/audit/zerodte-sim-feed.mjs` (`npm run sim:feed`) — **admin-only 0DTE sim feeder.** Authenticates as a temp admin Clerk user (reuses the data-validator FAPI-ticket auth block; deleted in a `finally`) and POSTs board frames to `POST /api/admin/zerodte/sim/board` on a clock so an admin can WATCH a simulated session play through the REAL Night Hawk panel at **`<base>/nighthawk?sim=1`** — members keep seeing the untouched real board. `--synthetic` generates the canonical 5-play RTH arc (NVDA +80% / TSLA +40% / META +30% / SPX condor +76% time_stop / AMD put −50% STOPPED); `--replay=<file.json>` replays `{etMinute,payload}` frames. Flags: `--speed=N --base= --start-et/--end-et --dry-run --reset`. Isolation = admin gate AND a separate Redis key (`zerodte:board:snapshot:sim:v1`, short TTL) AND the `?sim=1` opt-in — see `docs/audit/ZERODTE-SIMULATOR.md`. Read-only w.r.t. the member board + DB (writes only the sim Redis key).
- `docs/audit/ZERODTE-SIMULATOR.md` — the admin sim view: watch URL, seed/reset commands, and the three-layer isolation guarantee (why members can never see sim data) + member-path-unchanged proof.
- `scripts/audit/email-template-send.mjs` (`npm run send:emails -- --to=you@example.com`) — **send every production email template to one test inbox.** Renders all 14 (lead magnet, the 5 welcome-sequence steps, and the 8 billing/lifecycle templates incl. both welcome-premium dual-opener variants) through the REAL template builders and the REAL `sendEmail()` — nothing reimplemented — so what arrives is byte-identical to a member's copy, inline CID images and RFC 8058 one-click headers included. Read-only w.r.t. the app: no DB writes, no Clerk, no prod request. `--dry-run` prints subject / attachment count / `unsub=` / `hdrs=` per template without contacting Resend — run it first, since without `RESEND_API_KEY` the unsubscribe links and List-Unsubscribe headers can't be signed and show as `unsub=no hdrs=0`. Never prints secrets; paced ~700ms for Resend's 2 req/s default. **Most of these templates only fire on a real billing event, so nobody ever sees them** — which is how #1911 shipped a two-losing-trades screenshot under alt text promising wins. First full run 2026-08-08: 14/14 delivered.
- `scripts/audit/largo-truncation-probe.mjs` — **does the model actually RECEIVE each tool's payload?** `anthropicToolLoop` caps every `tool_result` at `MAX_TOOL_RESULT_CHARS` by keeping the FIRST that-many characters and discarding everything after (`raw.slice(0, MAX)` — key order decides what survives), and an over-cap tool still "works": the call succeeds, the loop completes, and the model writes a fluent answer from whatever survived. Three defects shipped exactly that way in the Night Hawk lane — `get_zerodte_record` delivered **1.5%** of itself with every aggregate cut off (#2433), `get_nighthawk_edition` cut off **every play** (#2436), and `get_nighthawk_outcomes` had Largo quoting a **40% win rate over "5 plays"** for a window whose real record was **74 resolved at 50%** (#2480). Every prior Largo audit graded whether an answer was CORRECT or ROUTED correctly; **none asked whether the payload arrived.** `largo-payload-hygiene.mjs` cannot answer it from this sandbox (it runs tools IN-PROCESS and every DB-backed tool is unreachable here); this probe goes the other way and asks the LIVE agent, which runs where the data is. **The trick:** the transport appends a literal `…[truncated]` marker to an over-cap result and the model can observe its own tool result, so the question is answerable without counting a byte. **The rule that makes it trustworthy:** the instrument is a model, so a run of all-COMPLETE is indistinguishable from a run whose question never landed — every run therefore probes a CONTROL tool known to exceed the cap, and if the control does not come back TRUNCATED, **every COMPLETE is reported UNVERIFIED rather than clean**. A tool absent from the answer's trace is INDETERMINATE, never a pass. Pure verdict helpers in `lib/truncation-verdict.mjs` (11 unit tests). READ-ONLY; one temp Clerk user, deleted before exit (never in a `finally` racing `process.exit`, which would leak it). Exits non-zero on any truncation, any indeterminate, or an unproven instrument. Flags: `--tools --control --base --json`. First live run 2026-08-21: control PROVEN, `get_zerodte_record`/`get_nighthawk_edition`/`get_zerodte_plays` COMPLETE (live confirmation that #2433 and #2436 hold in production), `get_nighthawk_outcomes` TRUNCATED.
- `docs/audit/MARKET-OPEN-VALIDATION.md` — runbook + the daily market-open **Claude scheduled-trigger** prompt + secrets checklist (13:32 UTC weekdays).
- `docs/audit/BASELINE-2026-07-01.md` — pre-open baseline to diff the live run against.
- `docs/audit/FINDINGS.md` — living issue log (keep updating).

## Environment realities (this cloud sandbox)
- **RUN TESTS ON NODE 20 — `nvm use` (or `export PATH=/opt/nvm/versions/node/v20.20.2/bin:$PATH`).
  A Node 22 test run is not evidence (established 2026-08-12).** Production is `node:20-bookworm-slim`
  and every workflow pins `node-version: 20`, but this sandbox's default `node` is 22, and the two
  disagree in BOTH directions:
  - **Phantom failures.** The full suite on Node 22 reports **12 failures** (board-convergence,
    zerodte-service, banger commit-latch, swing discovery). On Node 20 the same commit is
    **7361 pass / 0 fail**. Those 12 were treated for a whole session as an unavoidable
    "sandbox baseline" — they are not; they are Node 22 artifacts and there is no baseline to
    subtract.
  - **Missed real failures.** #2073's tsx 4.23.1→4.23.10 bump threw `ERR_INVALID_URL` inside tsx's
    own ESM resolver hook under Node 20 + `--experimental-test-module-mocks`, killing 133 tests in
    CI while passing clean on Node 22 here.
  **Node 20's availability is container-dependent — CHECK before assuming either way (corrected
  2026-08-22, after two containers disagreed on the same day).** This note previously asserted Node
  20 is *never* pre-installed and `node_modules` *always* survives a restart. Neither holds
  universally: one container had `/opt/node20/bin/node` (v20.20.2) pre-installed AND a populated
  `node_modules` with no setup step; a fresh SPX-lane container the same day had neither — its first
  test run reported ~20 failures that were pure missing-dependency noise, not real regressions,
  until `npm ci` (~2 min) fixed it. That is the exact phantom-failure trap this section exists to
  prevent, arriving from an angle it didn't cover.
  **Check first, don't install blind:**
  ```
  ls /opt/node20/bin/node 2>/dev/null && echo "pre-installed" || echo "need nvm install 20"
  test -d node_modules && ls node_modules | wc -l
  ```
  If Node 20 is missing: `bash -lc 'nvm install 20'` (~1 min) — `nvm` lives at **`/opt/nvm`**, not
  `~/.nvm` (`source ~/.nvm/nvm.sh` fails, but `nvm` is already a shell function in a LOGIN shell via
  `bash -lc`) — then use whichever path resolves, `/opt/node20/bin` or
  `/opt/nvm/versions/node/v20.20.2/bin`. If `node_modules` is missing or looks thin: `npm ci` before
  trusting any test run. A restart also wipes the scratchpad and any background-task output.
  `npm test` goes through `scripts/run-tests.mjs`, which is the exact command CI runs and prints a
  loud banner on any other major — so a Node 22 run announces itself rather than lying quietly.
  **A third phantom-failure trap, same shape, different flag (hit live 2026-09-09):** `run-tests.mjs`
  invokes `tsx --test` with `--experimental-test-module-mocks` (line ~107); any test file using
  `mock.module(...)` — e.g. `src/lib/swing/ex-dividend-reads.test.ts`, present since 2026-09-06 —
  throws `TypeError: import_node_test.mock.module is not a function` and fails to even LOAD (not a
  per-assertion failure — the whole file errors at `:1:1`) under a bare ad-hoc
  `npx tsx --test <path>` that omits the flag, on Node 20 or 22 alike. Reads exactly like a real
  regression (2 files, ~15 tests silently unrun) until you notice it's a module-load `TypeError`, not
  an assertion. Always run scoped ad-hoc checks as `npx tsx --experimental-test-module-mocks --test
  <path>` — there is no scoped npm script that adds the flag for you; plain `npm test` already
  carries it, so a full-suite run was never at risk, only a targeted ad-hoc one.
- **`node --import tsx -e "..."` (inline eval) silently drops named exports from an imported
  `.ts` file — reads as "the source file doesn't export this function" when it's a tooling
  artifact (hit live 2026-10-20, Night Hawk Swings mandate).** A one-off audit check tried
  `node --import tsx -e "import { mfeCaptureOutcome } from './src/lib/swing/mfe-capture.ts'; ..."`
  to replay a real production pure function (`mfeCaptureOutcome`, `mfe-capture.ts`) against live
  closed-position data pulled from `/record` — a normal, useful pattern this toolkit uses
  constantly for pure helpers. It failed: `SyntaxError: The requested module
  './src/lib/swing/mfe-capture.ts' does not provide an export named 'mfeCaptureOutcome'`, even
  though the file plainly has `export function mfeCaptureOutcome(...)`. Minimal repro (confirmed
  on both Node 20 and 22, so not a Node-version issue): any `.ts` file with `export function
  foo() {}`, imported via `import * as m from './that.ts'` inside a `node --import tsx -e "..."`
  inline script, yields `Object.keys(m) === ['default']` — every named export vanishes, replaced
  by a spurious `default`. The identical import, written to a real `.mjs`/`.ts` **file** and run as
  `node --import tsx that-file.mjs` instead of via `-e`, resolves correctly (`['foo', 'default']`,
  `typeof m.foo === 'function'`) — so this is specific to tsx's inline-eval transform, not a real
  defect in whatever source file you're testing. **Consequence: before concluding a production
  `.ts` file is missing an export it plainly has, check whether you're importing it from `-e`
  inline — if so, write the check to a real scratch file (e.g. under the scratchpad directory) and
  run that file instead** (`node --import tsx /path/to/check.mjs`), rather than trusting the
  misleading "does not provide an export" message as a statement about the source.
- **Plain Node `fetch()` can silently stop honoring `HTTPS_PROXY` mid-session, reading as a live
  site outage until you check `curl` against the same URL (hit live 2026-09-18).** A routine swing
  audit script (`scripts/audit/lib/audit-auth-fetch.mjs`, the shared authenticated-fetch helper
  underneath most of this repo's audit scripts) that had worked all session suddenly hung ~15s then
  returned a bare `503` on every call — `curl -sS https://blackouttrades.com/api/health` from the
  SAME shell at the SAME moment returned a clean `200` in under half a second, 4/4 times, which is
  what ruled out a real production incident (curl auto-respects `HTTPS_PROXY` from the environment;
  the discrepancy meant Node's `fetch()` specifically wasn't routing through the proxy at all —
  the request was dying at the proxy boundary, not reaching origin, and the `503` was a proxy-side
  fallback, not a site-health signal). Confirmed and fixed: `NODE_USE_ENV_PROXY=1 node ...` returned
  the same call in `~460ms`. Previously this flag was only documented here for Playwright/browser
  scripts and two post-deploy probes — this instance shows it can also be needed for a PLAIN Node
  `fetch()` call with no browser involved, and that the failure mode (a real HTTP response, just a
  slow wrong one) is easy to misread as a genuine upstream 503 rather than a local proxy-routing
  gap. Cause not fully pinned down (a container restart silently resetting some session-level
  default is the leading theory, consistent with this section's other restart-related traps) — but
  the fix is cheap and safe to apply proactively: if ANY Node-based audit script that previously
  worked starts hanging/erroring while `curl` to the same host succeeds instantly, try
  `export NODE_USE_ENV_PROXY=1` (or prefix the one invocation) before concluding the site is down.
- **A container restart can silently revert the checked-out branch to a stale local one — verify,
  don't trust `git branch --show-current` from before the restart (measured 2026-09-02).** The SEO
  lane heartbeat cycle checked out `main` cleanly, then two turns later (after an intervening
  restart notice) `git branch --show-current` STILL reported `main`, yet the very next heartbeat's
  commit landed on a long-stale local branch (`fix/seo-heartbeat-2026-08-24`, last touched
  2026-08-24) and the subsequent `git push origin main` silently no-op'd — rejected as
  non-fast-forward because local `main` itself hadn't moved, while the real commit sat orphaned on
  the stale branch. Force-deleting that branch did not fix it either: it reappeared, checked out
  again, on the FOLLOWING heartbeat. **Do not trust a branch check from a prior turn, and do not
  assume deleting a stale local branch once is durable.** Before any commit, re-verify in the SAME
  turn: `git branch --show-current` (expect `main`), and if it is anything else, recover with
  `git checkout main && git reset --hard origin/main` before touching any file — never assume the
  working tree is where you left it.
- **All infrastructure runs on AWS ECS only** — there is no Railway. Docker images are built and pushed to ECR, ECS services are force-deployed, Cloudflare cache is purged. **Production is now the ONLY environment** (`blackout-production-cluster` / `blackout-production-web` at `blackouttrades.com`) — the entire `blackout-staging-*` stack was decommissioned 2026-07-25 (see the Vector-validation note above). The `blackout-web` ECR repo is shared and still in use by production; it was deliberately NOT deleted.
- **WebSockets WORK from this sandbox — inside a CONNECT tunnel (corrected 2026-08-09).** The old
  note here said "WS upgrades unsupported"; that is true only of asking the proxy to proxy an
  upgrade on its HTTP path. A `CONNECT` tunnel is an opaque byte relay, so doing the upgrade
  *inside* one succeeds — the same trick `proxy-browser.cjs` uses for Chromium. Verified live:
  Polygon `socket.polygon.io/stocks`, `socket.massive.com/{stocks,options,indices}` all reach
  `auth_success` and accept a subscribe; UW `wss://api.unusualwhales.com/socket?token=...` reaches
  `join -> status:ok`. Recipe: `http.request({method:"CONNECT", path:"host:443"})` ->
  `tls.connect({socket})` -> `new WebSocket(url, {createConnection: () => tlsSocket})` (the `ws`
  package is already a dependency). Reusable prober: `scripts/audit/upstream-ws-probe.cjs`.
  Server-side UW/Polygon WS still run on ECS and the browser still gets SSE + SWR polling — that
  part is unchanged — but an audit no longer has to validate WS-sourced numbers *only* through REST.
- **Playwright mobile UI E2E works** — `npm run test:ios-ui-e2e` drives prod (or `VALIDATE_BASE`) with iPhone viewport + `BlackOutiOSApp` UA, Clerk cookie auth, tab/segment clicks, and screenshots under `/opt/cursor/artifacts/ios-ui-e2e/`. Full `ios-native-shell` CSS requires PR #557 merged/deployed; until then the suite still clicks the tab bar and primary controls on the live `ios-app` shell.
- **THE SANDBOX CLONE IS SHALLOW — `git merge-base` and `git merge-tree` LIE (2026-08-21).** The
  repo arrives with `.git/shallow` set, so history is truncated. Any branch whose tip predates the
  cut has **no common ancestor in the local object store**, and git reports that as
  `fatal: refusing to merge unrelated histories` with `merge-base` exiting 1 and printing nothing.
  That reads as "this PR is built on a foreign history" — a scary, wrong conclusion about the PR.
  It is a fact about the clone. Measured on #2331, a perfectly ordinary Cursor PR that the release
  sweep's trial-merge silently classified as unmergeable. **Run `git rev-parse
  --is-shallow-repository` before believing any merge-base result**, and
  `git fetch --unshallow -q origin` (~30s) once per container. A container restart brings the
  shallow clone back.
  **Second confirmed instance (2026-09-10): `git log`-based date generators silently produce WRONG
  dates on a shallow clone, no error, no warning.** `scripts/seo/generate-marketing-dates.mjs` (and
  the same-shape `generate-article-dates.mjs`) derive each page's `lastModified` via
  `git log -1 --format=%ad -- <file>`. On this sandbox's default shallow clone, that command doesn't
  fail — it happily returns a date, just the wrong one (the shallow boundary's own commit, not the
  file's true last-touching commit), for any file whose real most-recent change lies outside the
  fetched window. Regenerating `marketing-dates.ts` from a shallow clone drifted THREE untouched
  pages (`/faq`, `/why-blackout`, `/contact`) from their correct 2026-08-08 to a fabricated
  2026-08-20, and that wrong file was pushed and failed CI's `check-marketing-dates-drift.mjs` guard
  (which runs with `fetch-depth: 0` and computes the true dates) — a real, avoidable CI round-trip.
  Unlike the merge-base failure above, there is **no loud error to catch this one** — the script
  exits 0 and prints a plausible-looking file. **Run `git fetch --unshallow -q origin` before
  running EITHER date generator, not just before a merge-base check.**
- **CONCURRENT AGENTS IN THIS SANDBOX SHARE ONE GIT WORKING DIRECTORY — a sibling agent's checkout
  can silently wipe your uncommitted changes mid-task (confirmed twice, 2026-10-09).** There is one
  on-disk repo clone per container, not one per agent; two agents dispatched in the same
  coordinator cycle both operate on it. An investigation agent working a branch
  (`fix/spx-prior-close-non-rth-label`) had its uncommitted edits disappear and the working tree
  silently reset to `main` partway through — traced to another concurrently-running agent doing its
  own `git checkout`/`git reset` on the shared tree, not a crash or a tool error on either side. It
  happened WHILE a long local test run was executing, so the loss wasn't even visible until the
  agent went to commit. Recovered that time via a saved patch file + re-applying the two edits that
  weren't captured in it — not a guaranteed save. **Consequence: don't leave real work
  uncommitted on a feature branch in this sandbox for long** — commit and push promptly once a
  change is in a working state, rather than iterating for many tool calls with uncommitted diffs
  sitting in the tree. If a background agent is handed a fix-and-verify task, prefer landing WIP as
  a stash or a real commit before running anything multi-minute (a full test suite, a live-poll
  loop) that leaves a window for a sibling agent's `git` commands to land in between. This is a
  variant of this section's other "don't trust prior-turn git state" traps, but the cause here is
  live concurrency, not a container restart — `git status`/`git branch --show-current` can look
  correct at the start of a turn and still be invalidated by another agent before that turn ends.
  **A SELF-INFLICTED variant of the same trap (hit live 2026-10-20): launching a `npm test` full-suite
  run in the background, then switching branches (`git checkout`/`git reset --hard`/`git stash`)
  on the SAME working directory while it's still executing, silently feeds the running test process
  a moving target — files change under it mid-run, and its pass/fail counts become meaningless.**
  Caught mid-incident: a background full-suite run (16450 tests, ~7min) was killed partway through
  (only ~7000 subtests had run) after branch-switching commands landed on top of it; its partial
  output was discarded and the suite was re-run cleanly, untouched, to get a trustworthy result.
  The fix that actually found the real CI failure (two length-limit test failures caused by a copy
  edit) only worked because the SECOND run was left alone from launch to completion — no `git`
  commands of any kind, by this agent or a background task, touching the working directory while a
  test process reads from it. **Rule: once a background test/build is launched on the shared tree,
  treat the tree as locked until that task notifies completion** — do read-only investigation (API
  calls, `cat`/`grep` on files outside the repo, reading already-saved logs) in the meantime, never
  `git checkout`/`reset`/`stash`/`pull` on the repo itself.
- **Direct Postgres (raw TCP) is blocked**, same as WebSockets — only HTTP(S) egress through the agent proxy works. So `pg_stat_activity`/lock/row-count probes against prod are **not possible from this sandbox** — root-causing a live DB-side issue (lock contention, slow query, table bloat) needs either an AWS ECS exec session or a temporary HTTP-exposed debug endpoint in the app itself. Don't spend time retrying a raw `pg.Client` connection here.
- **`${{shared.*}}` env refs do NOT resolve here** — set literals: `UW_API_KEY` (UUID), `DATABASE_URL`, `REDIS_URL`, `POLYGON_API_BASE`. Working: `POLYGON_API_KEY`, `CLERK_SECRET_KEY`, Clerk publishable key. **Benzinga rides the Polygon key** — the Benzinga news/catalysts feed is served under the same Polygon subscription at `{POLYGON_API_BASE}/benzinga/v2/news?...&apiKey={POLYGON_API_KEY}`. There is **no separate `BENZINGA_API_KEY`**; news fetches live via the Polygon key. **⚠️ ENTITLEMENT REGRESSED 2026-11-07** — the prior "re-verified live 2026-07-13: 200 for `channels=fda|guidance|m&a` and `ticker=NVDA&channels=earnings`" claim no longer holds: every variant re-tested now 403s `"You are not entitled to this data. Please upgrade your plan at https://massive.com/pricing"`, confirmed both from this sandbox's own key directly and corroborated by a real production `swing/play-brief` response the same day (`"ticker news MSTR unavailable: Polygon /benzinga/v2/news → 403"`). Sibling Polygon/Massive endpoints (grouped-daily, `/v3/reference/tickers`) returned 200 on the SAME key in the same check — this is a Benzinga-specific entitlement loss on the plan, not a dead key or a transient blip, and it is **not fixable from code**: it needs the operator to check/renew the Benzinga add-on on the Massive.com account. See `docs/audit/findings-staging/2026-11-07-benzinga-entitlement-lost.md`. Affects every consumer across the platform (Swing, Night Hawk Cortex, Meridian FDA/catalysts/earnings, Largo tool-use, BIE ecosystem context, Vector pick enrichment, SPX shadow catalysts, Night Hawk scorer/dossier) — all already fail-open to an honest `unavailable`, so this is a data-completeness regression, not a crash. **⚠️ SCOPE IS BROADER THAN THIS ENTRY ORIGINALLY RECORDED (found later the same day, 2026-11-07):** the real-time `/v3/snapshot` and `/v2/snapshot/locale/us/markets/stocks/{gainers,losers}` endpoints — the shared snapshot family behind `fetchOptionsUnifiedSnapshot`, i.e. every live option/stock mark platform-wide (Night Hawk Legacy, 0DTE, Vector, Swing, Banger, GEX heatmap) — are **also** 403ing with the identical `NOT_AUTHORIZED`/"not entitled... upgrade your plan" body, independently re-verified against `api.massive.com` directly. Reference/grouped-daily endpoints remain healthy on the same key, so this is the same account/billing event, just a larger surface than first scoped. See `docs/audit/findings-staging/2026-11-07-polygon-snapshot-entitlement-lost-broader-scope.md`. Same remedy: check/renew the real-time market-data entitlement on Massive.com, likely alongside the Benzinga add-on. **Corroborating evidence the outage window started earlier than first caught, now RECOVERED (found 2026-11-08 via `GET /api/admin/cron-health`):** three live production cron runs at Friday 2026-11-06 close (21:10–21:33 UTC) failed with the identical 403 body on the grouped-daily/aggs family this entry calls "healthy" — `banger-discovery` (`Polygon /v2/aggs/grouped/locale/us/market/stocks/2026-11-06 → 403`), `nighthawk-outcomes` (`Polygon /v2/aggs/ticker/MGNI/range/1/day/2026-11-06/2026-11-06 → 403`), plus `gex-eod-snapshot` failing the same minute with no EOD snapshots captured (plausibly the same cause, no explicit 403 in its own message). This was BEFORE the 2026-11-07 discovery date above, so the real incident window opened at least a day earlier and transiently widened into grouped-daily/aggs too. **Re-verified live 2026-11-08: both exact failing calls (grouped-daily for 2026-11-06, `MGNI` daily range) now return 200 on this sandbox's own key** — grouped-daily/aggs has recovered; this is a timeline/scope data point for whoever reconciles the Massive.com billing event, not a currently-open gap. No code change — nothing here is fixable from code either way. **⚠️ UNLIKE grouped-daily/aggs, the real-time `/v3/snapshot` family has NOT recovered — confirmed STILL 403ing live 2026-11-08 (`GET /v3/snapshot?ticker.any_of=SPY` → `NOT_AUTHORIZED`, same `/v3/reference/tickers` control call on the identical key → 200)**, so the broader-scope snapshot loss above is an open, ongoing gap, not resolved. Concrete Swing-visible symptom confirmed the same check: `GET /api/market/nighthawk/horizons?view=swings` carries 86 `markAsOf` values across every committed position, every single one clustered in a 5-minute window **2026-11-06T16:15:38Z–16:20:50Z** (Friday, ~4h45m *before* that session's close, not merely "stale since Friday close") — the live marks froze mid-session when the entitlement dropped and have not ticked since. See `docs/audit/MARKET-OPEN-VALIDATION.md`'s 2026-11-07 Swing watch-list entry, which already anticipated exactly this and asked to check #7545's status first on Monday — this is that pre-open confirmation: as of Sunday it is still down, so Monday's open should re-check live rather than assume recovery. **Still down a full week later, re-verified live 2026-11-14:** `GET /v3/snapshot?ticker.any_of=SPY` still 403s `NOT_AUTHORIZED` on this sandbox's own key while the `/v3/reference/tickers` control call still returns 200 — same entitlement, no change. The 3 live committed swing positions checked that day (PLTR/GOOG/MRVL) still carry `contract.markAsOf` timestamps inside the EXACT SAME frozen window named above (16:15:38Z/16:15:58Z/16:16:18Z) — not a fresh freeze, the identical one, now eight days stale — and each position's own `contract.expiry`/`dte` has since rolled past into negative DTE (expiry 2026-11-13, dte: -1) without a visible roll, because the contract-selection path depends on the same dead snapshot feed. This is still not fixable from code; it needs the Massive.com entitlement renewed. Re-check again at the next live touchpoint rather than assuming this has quietly resolved.
- Clerk instance requires a **phone number** on user creation; rapid sign-in/token cycles get **FAPI-rate-limited** — authenticate once per run.
- **UW flow-alert audit backtests share the SAME production rate limiter as live discovery — pace
  them, never stack them, especially mid-RTH (incident 2026-09-17).** `UW_GLOBAL_MAX_RPS` (default
  2, `src/lib/providers/uw-rate-limiter.ts`) is a Redis-backed (`blackout:uw:rps`) ceiling shared by
  every caller authenticated with `UW_API_KEY` — this sandbox's audit scripts (`zerodte-score-floor-
  outcome-backtest.mjs`, `zerodte-confluence-floor-outcome-backtest.mjs`,
  `zerodte-gate-primary-ablation.mjs`'s backfill, and any script paging `fetchMarketFlowAlertRows`
  back N calendar days) draw from the exact same pool as production's own discovery/commit cron.
  Running several 25-28-session backtests back-to-back (each pages up to ~220×200-row batches) live
  RTH-saturated it: the `#🌩️website-logs` ops channel fired "discovery/commit path stalled" (16min
  since last scan tick, self-heal `zerodte-warm` dispatched) plus repeated "UW rate-limiter queue
  timeouts surging... requests are being DROPPED, not just slow" within the same ~60-90s window one
  such backtest (mid-pagination at page 70+, 14k+ rows fetched) was actively running. Killing the
  script and a single lightweight `GET /api/market/zerodte/board` check immediately after showed
  `upstream_ok:true` with a fresh `as_of` — recovered fast once the load stopped, so no lasting
  damage, but the causal link (my own tooling starving the exact production path it was trying to
  audit) is the lesson: **do not run more than one large UW-paginating backtest at a time, and leave
  real gaps between them during RTH** — the sandbox's queue timeouts are cheap to ignore ("queue
  wait 2400ms" lines just slow the script down); production's are not, because it's a real member
  board going stale.

## GitHub API: FOUR separate budgets, do not conflate them (measured 2026-08-21)

"Rate limited" is four different facts here with four different remedies, and treating them as one
wasted an hour. Check which one you are actually hitting before concluding anything:

| # | Budget | Who spends it | Symptom | What it means |
|---|---|---|---|---|
| 1 | **Session REST** (GitHub App installation token) | `curl`/`fetch` to `api.github.com` | plentiful — 15000/hr | The workhorse. Poll CI here, not through MCP. |
| 2 | **Session GraphQL** | nothing — **blocked outright at the proxy** | `"This GraphQL query is not enabled for this session — only the pinned set of PR-review operations is served"` | NOT a budget. No amount of waiting helps. `/rate_limit` still reports a healthy `graphql` quota, which is misleading — the block is upstream of the quota. |
| 3 | **GitHub MCP server** | `mcp__github__*` tools | `"Retry after 16m39s"` | Its own limiter, independent of 1 and 2. This is the ONLY path that can undraft a PR, so exhausting it blocks releases specifically. |
| 4 | **`AGENT_RELEASE_TOKEN` PAT** (user `284440397`) | `agent-pr-release.yml` in Actions | `"API rate limit exceeded for user ID 284440397"` | A user PAT gets 5000/hr **per user, shared across all that user's PATs** — a different pool from #1, which is why the session can be healthy while the workflow starves. |

**The consequence that matters:** #4 is on the SAME account the fleet uses, so a job that leans on
it is rate-limited precisely when the fleet is busy — exactly when there is a backlog to release.
`agent-pr-release.yml` hit this three runs in a row and never reached a single PR.

**The fix was NOT a second account.** That was the obvious answer and it treats a self-inflicted
problem as an infrastructure one. `GITHUB_TOKEN` can do every READ the job needs; the PAT is only
required for `gh pr ready`, the one call `GITHUB_TOKEN` is refused. So the job now splits them —
reads on `GITHUB_TOKEN`, the PAT injected for that single command — which at a cap of 3 releases
per run costs the PAT **12 calls an hour**. The general rule: when a shared, scarce credential
starves, look first at what you are spending it on. A budget problem is usually a scope problem.

**A green `agent-pr-release` run does NOT mean it released anything.** Since it now exits 0 on a
rate limit (deliberately — see the workflow header), "success" and "did nothing" look identical from
the conclusion. **Read the log.** Runs 32460029586 and 32461784083 are both green and both end
`RATE LIMITED while listing PRs — exiting 0, next run retries.` As of this writing the workflow has
never actually released a PR; that is still unproven, not proven.

**`automerge.yml`'s own merge step is ALSO broken by a token-scope gap — every green agent PR now
needs a MANUAL merge until it's fixed (found 2026-08-28, PR #3071).** The `enable-automerge` job
runs `gh pr merge --auto --squash` with `AGENT_RELEASE_TOKEN` (chosen specifically so the merge
event fires downstream CI/deploy — see the workflow's own header on the GITHUB_TOKEN silent-no-deploy
bug it replaced). That call failed outright: `GraphQL: Resource not accessible by personal access
token (mergePullRequest)`. `gh pr merge --auto` is GraphQL-only (`enablePullRequestAutoMerge` — there
is no REST equivalent), so this isn't the listing-endpoint rate limit already documented in budget #4
above; it's the PAT missing the scope/permission GraphQL's mutation checks, which REST calls with the
same token don't hit. **Symptom looks identical to the draft deadlock**: `verify` green, CodeQL clean,
mergeable — and the PR just sits, because the one automated path to merge silently errored and nothing
downstream ever saw it. Confirmed the coordinator's own merge tool still works fine on the same token
class (GitHub MCP `merge_pull_request`, which uses REST): #3071 merged clean seconds after the
`gh pr merge --auto` failure. **Until the PAT's scope is fixed (needs org/account-owner action to
regenerate it with GraphQL PR-write permission — not something achievable from this sandbox), sweep
for `enable-automerge: failure` alongside the existing green-draft jam query** (`state=open AND
verify=pass` is now necessary but not sufficient — also check the `enable-automerge` check run's own
conclusion) **and merge manually via GitHub MCP** rather than trusting `automerge.yml` fired.

## Access reality — three DIFFERENT things, do not conflate (learned 2026-07-22)
1. **Logging into the live site as a real member — WORKS, pure HTTP, no browser.** Mint a temp
   admin+premium user (Clerk Backend API) → `POST /sign_in_tokens` → FAPI ticket exchange
   (`clerk.blackouttrades.com`, `_clerk_js_version=5.57.0`, curl `-c/-b` cookie jar) → mint a
   `__session` JWT → fetch ANY authenticated page with `Cookie: __session=<jwt>; __client_uat=<epoch>`.
   Reusable auth block: `scripts/audit/data-validator.mjs` (~lines 237-271); phone via
   `scripts/audit/lib/audit-phone.mjs` `generateDefaultAuditPhone()` (E.164 `+1415555xxxx`).
   **Temp-user creation goes through `scripts/audit/lib/clerk-audit-user.mjs` — never inline a
   `POST /users` + recovery block again.** Clerk enforces uniqueness on the e-mail AND the
   phone: `createOrAdoptAuditUserViaCurl` (spawnSync-curl harnesses) / `createAuditClerkUser`
   (fetch harnesses) adopt the leftover user on an e-mail collision and REDRAW the phone on a
   phone collision (bounded retries). The old e-mail-only recovery aborted whole unattended
   runs on a phone clash — see FINDINGS 2026-08-06 [P3, tooling].
   **IDENTITY IS PER-RUN, NOT SHARED (changed 2026-08-20, #2403/#2407).** The default address is
   now `claude-audit-temp+<pid><uptime>@…`, not the bare shared one. WHY: adoption-on-collision
   means two runs overlapping IN TIME share ONE user, and whichever finishes first `cleanup()`s it
   **out from under the other** — the survivor then holds a session whose user no longer exists,
   so `refresh()` cannot mint and re-establish returns **HTTP 404 `resource_not_found`**. Measured:
   two probes overlapping a validator burst died at t=60s/t=90s; one probe run alone survived 7/7
   refreshes to t=210s; a fourth "solo" run died at t=120s because an earlier probe was still alive.
   **This is very likely the 401 storm mis-read as a PRODUCT fault three times** (thermal validator
   sectors, force-rebuild "IWM 0/5", the Vector board poll) — all long runs, all alongside other
   audits. Per-run identity removed an accidental garbage collector (one shared user held one phone
   forever), so `mintClerkPremiumSession` now SWEEPS tagged temp users older than 30 min before
   minting — the age gate must exceed the longest harness (~15 min) or it re-creates the delete
   race it was built to remove. So
   **"log in and check every page" IS possible headlessly** — validates served HTML / DOM / component
   presence for the whole authenticated desk/app. Always DELETE the temp user after (cleanup).
2. **Live UI / pixel validation — WORKS, but ONLY via `proxy-browser.cjs`. Read
   `docs/audit/LIVE-UI-CONNECTION.md` FIRST.** Chromium in this sandbox cannot reach the network
   at all — direct, `proxy:{server}`, and `--proxy-server` all fail identically with
   `ERR_CONNECTION_RESET`, and the agent proxy's `recentRelayFailures` stays EMPTY (its traffic
   never even arrives), while `curl`/`fetch` to the same URL through the same proxy return 200.
   The fix is to take the network away from Chromium: `context.route('**/*')` intercepts every
   request and Node fulfills it over a manual `CONNECT` + `tls.connect()` tunnel. That is
   `proxy-browser.cjs` (repo root, committed since #1188):
   `node proxy-browser.cjs <url> out.png --cookie "$CK" --viewport 430x932 --wait 9000` — run
   from the REPO ROOT, cookie from `mintClerkPremiumSession`, and look for `Routed: N ok, 0 fail`.
   Because of this, the direct-`page.goto()` harnesses (`validate-prod-ui-full`,
   `validate:prod-admin-ui`, `test:ios-ui-e2e`, `spx-dashboard-e2e-audit`) fail at the first
   navigation here — they predate the restriction and are not themselves broken.
   **Never** tell the operator UI/pixel validation is impossible — and never conclude it from a
   plain-Playwright failure, which proves nothing but the egress block. Standing rule:
   `.cursor/rules/live-ui-validation.mdc`. Real desk paths are `/nighthawk`, `/terminal`,
   `/vector`, `/flows`, `/heatmap` — there is no `/night-hawk` and no `/swings`; an unstyled
   Times render is the 404 page, not a CSS failure.
3. **AWS — WORKS IN-SESSION when the operator's creds are present (corrected 2026-08-21).** This
   note previously said the sandbox defaults are always placeholders. That is not reliably true:
   on 2026-08-21 `sts get-caller-identity` returned `arn:aws:iam::177922194517:user/vinay-blackout`
   with no creds pasted that session. **Test before assuming** — `pip install boto3` (not
   preinstalled, installs fine) then `boto3.client("sts").get_caller_identity()`. There is no `aws`
   CLI; use boto3. Secrets Manager is writable: `blackout-production/<area>/<name>` is the
   convention (`blackout-production/app/env` is a 98-key JSON blob ECS injects; `rds/master`;
   `seo/gsc-service-account`; `marketing/x-pixel`).
   **Before overwriting any existing secret, FINGERPRINT-COMPARE first** — a supplied credential is
   often identical to what is already live, and blindly writing it risks breaking production for no
   gain. `RESEND_API_KEY` was re-supplied on 2026-08-21 and proved byte-identical; nothing was
   written.
3b. **Google Search Console — service account, in Secrets Manager (2026-08-21).**
   `blackout-production/seo/gsc-service-account` holds `claude-seo@blackout-trades.iam.gserviceaccount.com`,
   verified `siteOwner` on **`sc-domain:blackouttrades.com`** — a **DOMAIN property**, so URL-encode
   it as `sc-domain%3Ablackouttrades.com` in API paths. Getting that wrong returns an EMPTY result
   rather than an error, which reads as "no search data" and is the same absence-as-fact trap this
   file keeps documenting. A plain Google **API key does NOT work** for this API
   (`UNAUTHENTICATED: API keys are not supported by this API`) — it needs a service account or OAuth.
3c. **Python's crypto stack is BROKEN here — sign JWTs in Node.** `import cryptography` dies with a
   `pyo3_runtime.PanicException` (`No module named '_cffi_backend'`), which takes `PyJWT` and
   `google-auth` down with it, so the standard `google-api-python-client` path is unusable. Node's
   built-in `crypto` works: `crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key)`
   → POST `token_uri` with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`. `openssl` is
   also present.
3d. **AWS (original note, still true when creds ARE absent).** Default
   `AWS_ACCESS_KEY_ID/SECRET` env vars are placeholders (`InvalidClientTokenId`). When the operator
   pastes valid creds (in-session env vars), the `aws` CLI works through the proxy — pass `--region
   us-east-1` explicitly (bare `AWS_REGION` didn't stick; use `AWS_DEFAULT_REGION` or `--region`).
   **NEVER commit cred values.** Acct `177922194517` (IAM `vinay-blackout`). Prod web ALB target group
   `blackout-production-app` (`arn:...targetgroup/blackout-production-app/8841ca2aeba05d87`). Prod ACM
   cert (blackouttrades.com): `arn:aws:acm:us-east-1:177922194517:certificate/586bdf10-ec5f-4e8a-a14a-f257f218bd18`.
   Prefer **surgical `aws` CLI changes** (e.g. `elbv2 modify-target-group-attributes`) over the prod
   `terraform apply -auto-approve` (human-gated `workflow_dispatch`, needs `ACM_CERTIFICATE_ARN` secret,
   reconciles the WHOLE stack = drift risk). `deregistration_delay` on the prod TG was set to 30s this
   way on 2026-07-22 (was the 300s default → deploys served stale for ~5min; now ~30s).

   **⛔ TERRAFORM STATE DOES NOT MATCH PRODUCTION — most resources were applied MANUALLY (standing,
   from the operator, 2026-08-21).** So `terraform apply` is not "the safe way to make an infra
   change" here; it is the risky way. An apply reconciles against a state that has drifted, and what
   it does to a resource it did not create is not predictable from reading the diff.
   - **Never `terraform apply` against production.** Not to "sync", not to "check", not with
     `-auto-approve`.
   - **Never destroy a resource.** If something looks orphaned, it is far likelier that state is
     wrong than that production is.
   - **Need a NEW resource? Create it MANUALLY** (boto3 — there is no `aws` CLI here), then codify it
     in terraform as a *record* so it does not drift back.
   - **Changing an EXISTING resource? One surgical in-place call**, after reading the live object
     first and passing every unchanged attribute back verbatim.
   - **A terraform change in a PR is a RECORD, not an instruction to apply.** Say so in the PR, or
     someone will helpfully apply it.

   Confirmed live 2026-08-21 rather than assumed: `blackout-production-banger-discovery` carries the
   description *"Engine B: whole-market weekly-banger discovery+commit, once per session day"*, while
   `terraform/modules/crons/main.tf` generates `"BlackOut cron: ${each.value.path}"`. An apply would
   silently overwrite operator-authored metadata on a correctly-working rule. That is the small,
   visible end of the drift; the large end is not visible from the repo at all.
4. **Cloudflare purge works in-session** — `CF_API_TOKEN` + `CF_ZONE_ID` are valid;
   `POST api.cloudflare.com/.../zones/$CF_ZONE_ID/purge_cache {"purge_everything":true}` after a
   *visible* deploy clears the edge once ECS has drained. The token also **reads AND writes the
   cache rulesets** (`GET/PATCH .../zones/$CF_ZONE_ID/rulesets[/{id}/rules/{ruleId}]`, phase
   `http_request_cache_settings`) — it does NOT have legacy Page Rules scope (9109). These cache
   rules are hand-made in the CF dashboard, **not** in `blackout-infra` terraform, so API edits
   persist.
5. **Cloudflare edge-caches some HTML pages — auth-dependent chrome gotcha (fixed 2026-07-22).**
   A cache rule (rule `f261edb0…`) force-caches `/`, `/upgrade`, `/learn*` HTML at the edge
   (`edge_ttl 7200`, `override_origin`), *ignoring* the origin's `Cache-Control: no-store`. Because
   those pages render per-user nav (Sign-in vs "Open desk →"), one anonymous snapshot was served to
   everyone → **signed-in users saw "Sign in" forever**. Fix: the rule expression now ends with
   `and (not http.cookie contains "__session")`, so any request with a Clerk session cookie bypasses
   the edge (origin renders correct state) while anon/logged-out (`__client_uat=0`, no `__session`)
   still cache fast. `__session` is httpOnly but the edge still sees it. **Rule of thumb:** never
   edge-cache HTML that renders auth-dependent chrome without the `__session` cookie-bypass guard;
   `/pricing`, `/faq`, and all `(site)` desk pages are already `DYNAMIC` (uncached) and fine. Codify
   the CF cache rules in terraform as the durable follow-up so a dashboard edit can't silently
   regress this.
6. **`/robots.txt` and `/sitemap.xml` are edge-cached 24h — a merged content change to either
   needs a manual purge to go live quickly (found 2026-09-13).** A separate rule (`d400e4fc…`,
   "Cache public static assets (icons/images/fonts/manifest/robots) 1 day at edge") explicitly
   lists `/robots.txt` and `/sitemap.xml` alongside favicon/manifest/fonts, `edge_ttl 86400`,
   `override_origin` — same `override_origin`-ignores-origin's-`Cache-Control: no-store` shape as
   item 5 above, deliberate here rather than a bug (these files are expected to change rarely, so
   trading a day of edge staleness for reduced origin load on crawler traffic is a reasonable
   choice). Confirmed live: `/robots.txt` served `cf-cache-status: HIT`/`age: 30411` (~8.4h stale)
   hours after a merged content fix (#4895) had already deployed to ECS. `curl -X POST
   api.cloudflare.com/.../purge_cache {"files":["https://blackouttrades.com/robots.txt"]}` (a
   targeted single-file purge, not `purge_everything`) made the change visible immediately. **Do
   this any time a PR changes `robots.ts` or the sitemap route**, the same way item 4's full purge
   is routine after a visible deploy.

## Auth model (quick ref)
- Admin: Clerk `publicMetadata.role === "admin"` (or `ADMIN_EMAILS`). Tier: `publicMetadata.tier` (Whop-driven; 60s cache). `role:admin` bypasses per-tool launch gates.
- Prod audit login: mint Backend-API `sign_in_token` → FAPI `clerk.blackouttrades.com` ticket exchange → `__session` cookie. Documented in `AGENTS.md`.

## Data-correctness notes learned
- **Polygon aggregate `limit` MUST be derived from the window, never fixed.** `sort=asc` means a
  too-small cap returns the OLDEST N sessions and silently drops the recent end — which presents as
  "we don't have that data", not as a truncated fetch. Cost: every recent earnings reaction was null
  for months (`limit=120` under a ~380-day window). `barLimitForWindow` in `meridian-reaction-core.ts`
  is the shared derivation; the index path had the identical latent bug.
- **An earnings reaction must be anchored to the print's BMO/AMC timing.** A post-close print's
  reaction is the NEXT session; the report date's own session is the drift BEFORE the numbers were
  public. This does not degrade the number, it inverts its meaning — measured 7.41% vs 3.01% on one
  real print. `classifyPrintTiming` + `reaction_basis` carry it; `assumed_report_session` must be
  marked in the UI rather than presented as measured.
- Prices: validate app SPY/SPX/VIX against Polygon; SPX ≈ 10× SPY.
- EMA/VWAP logic: `src/lib/providers/ma-math.ts`. Prior-session OHLC: `src/lib/providers/spx-session.ts`.
- Systemic: several endpoints serve unrounded floats (e.g. `7499.360000000001`) — round at the data layer.
