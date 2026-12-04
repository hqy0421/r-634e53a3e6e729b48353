# ScoreAppeal

ScoreAppeal is a local race-control workbench for a synthetic circuit meet. It uses TypeScript on Node.js 22.18+ (native type stripping), browser JavaScript and no external dependencies.

```sh
npm run check:syntax
npm test
npm start
```

Open http://127.0.0.1:4100 in a current browser. The server binds to loopback. The workbench uses operator labels for simulated separation of duties. Set `PORT` to choose another port and `SCOREAPPEAL_DB` to choose a snapshot file for the circuit meet (default `var/meet.json`); the East Pier relay uses `SCOREAPPEAL_RELAY_DB` (default `var/relay.json`). Point the server at a new path to open an independent copy of the synthetic meet. Run one server per snapshot path. The relay desk is served at `/relay`.

## Race control walkthrough

1. In East Pier Heat, record lap 1 for K02 with source Loop 1 and recorder Timing C. Verify the new record as Timing D. The live table shows only lap 2 missing. A reading entered by the same verifier as recorder is not accepted.
2. In Breakwater Semi-final, try a 9-second unsafe release penalty for B07. The trial qualifiers become A12 and C21. The official qualifiers remain B07 and A12.
3. In Breakwater Semi-final, note C21's track-limit penalty ID. Record a supplemental lap 2 reading for C21 (50200 ms, source Review camera) and verify it with a different operator label. File a penalty appeal referencing that penalty and the new evidence, requesting 0 ms. Accept as a separate adjudicator. The live qualifiers become C21 and B07. Publish to update Beacon Final's eligibility. The first result stays in publication history.
4. In Harbor Heat, note D05's official lap 1 evidence ID. Add and independently verify a 49000 ms supplemental lap 1 reading for D05. File a lap appeal referencing those two IDs, accept it, and publish. The Semi-final shows D05 as newly eligible and C21 as a recorded starter no longer eligible. Its actual starters and published results remain reviewable. The Final continues to source its field from the Semi-final's current official publication.

## Operations views

- **Reports and evidence** shows live and official lap splits, source pathways, appeal and penalty provenance, changes between editions and an operator-filtered chronology. Export a displayed table as CSV.
- **Steward desk** records and retires stage briefings, lists work still outstanding, compares published and live readiness, and inspects references in the local ledger. Look up a driver or print an exact official edition.
- **Penalty scenarios** compares independent penalty changes against the same live state. Running a scenario changes no timing, penalties or published results.
- **Timing sheet** checks pasted CSV with header entrant,lap,ms,source,role. Rows that pass can be recorded together against the checked meet version, then verified independently in Race control.
- **East Pier relay desk** (`/relay`, 东码头三棒接力) runs the three-leg team relay: team results and qualification seats alongside per-leg actual-runner and credential tracing, substitute changes, same-leg supplemental evidence, and single-leg attribution reviews. It has its own ledger (`src/relay/`) and HTTP API under `/api/relay/`, and its own snapshot file (default `var/relay.json`, override with `SCOREAPPEAL_RELAY_DB`).
- **Official results** follows protected published editions, with a linkable stage and edition selector and a gap view. Select an earlier edition to inspect its original results.

## East Pier three-leg relay (东码头三棒接力)

The relay desk is a separate bounded context (`src/relay/`) for a three-baton team relay at East Pier. Open `/relay`. The seeded meet has four teams and fourteen runners with credentials; `npm test` covers every rule below in `test/relay.test.ts`.

Domain rules, enforced by `src/relay/commands.ts` and `src/relay/scoring.ts`:

- **Team results, runner trace.** Every primary leg result (`RL…`) records the team it counts for, the actual runner (`R-…`) and the runner's credential (`CR-…`), plus source, recorder and an independent verifier. The board ranks teams by the sum of *ratified* (independently verified/核准) leg times; each leg can be traced to the person who actually ran it via `/api/relay/leg?id=…` and `/api/relay/runner?id=…`.
- **One substitute, two legs.** A substitute such as 周牧 (`R-ZHOU`) may run two legs (seed: EP1 leg 1 `RL6` 52100 ms and EP1 leg 3 `RL11` 52400 ms). The two legs are separate records and each keeps its own result; the runner trace lists both.
- **Same-leg supplemental records are evidence only.** A `RS…` supplement (e.g. the Review camera re-read for EP1 leg 3, 52455 ms) must reference an existing primary leg, is independently verified, and never creates a second leg result or enters the total. It can only be cited by an attribution review.
- **All three legs must be ratified for a seat (齐棒).** EP3 has only legs 1–2 ratified (partial 95 900 ms, the smallest in the meet). It is shown first among incomplete teams with `rank: null` and `qualified: false`; the two seats go to complete EP2 (151 500) and EP1 (156 300), and edition 1 freezes that exclusion. Recording a third leg does not count until a different operator verifies it.
- **A review re-decides exactly one leg's attribution.** A `file-review` cites verified same-leg supplements and a proposed `(team, runner, credential)`; `decide-review` requires an adjudicator different from the filer and re-checks the filing basis. On acceptance only that one `LegResult` is re-pointed (an `AttributionChange` is appended); its time, baton position and ratification survive, and no other leg — including the same runner's other leg — changes. The target `(team, leg)` slot must be empty of another primary result, and a stale second acceptance is rejected with 409.
- **History and later teams stay queryable.** Re-attribution never deletes or rewrites the origin: the leg's `origin`, its change history, all supplements, reviews, the append-only event chronology, frozen start line-ups (`startSnapshot`), and every later-started team's legs/credentials remain available. `publish` snapshots the board into a protected edition; a correction followed by republish creates edition 2 while edition 1 keeps the original qualifiers.

Suggested walkthrough on `/relay`:

1. The board already shows EP3's warning (fastest partial, 2/3 核准, no seat) and qualifiers EP2, EP1. Open the runner trace for `R-ZHOU` to see the two retained legs.
2. Record a new same-leg supplement for EP1 leg 3 (any source/note), verify it as a different operator, then file an attribution review on `RL11` citing it with target team `EP3`, runner `R-ZHOU`, credential `CR-SUB-ZHOU`.
3. Try to decide the review as the same operator who filed it (rejected); decide as `Jury` with outcome **Accept**. The board now ranks EP3 first (47 800 + 48 100 + 52 400 = 148 300) and EP2 second; qualifiers become `EP3, EP2`.
4. Inspect `RL11`: it now belongs to EP3 leg 3 with one attribution change from EP1, while `RL6` (Zhou's leg 1) still belongs to EP1 with no change. EP1 drops to 2/3 and loses its seat. EP4's legs and credentials are unchanged.
5. Publish edition 2, then open edition 1: it still shows `EP2, EP1` and `RL11` under EP1.

Relay HTTP API (same loopback server):

- `GET /api/relay/meet` — full view: meet, runners, board rows, reviews (with resolved names/evidence), editions, events.
- `GET /api/relay/board` — live projection (`teams`, `qualifiers`, `fastestIncomplete`).
- `GET /api/relay/team?id=EP1` · `GET /api/relay/leg?id=RL11` (or `?team=EP1&leg=3`) · `GET /api/relay/runner?id=R-ZHOU`.
- `GET /api/relay/publication?edition=1` · `GET /api/relay/chronology?actor=&kind=&before=&limit=`.
- `POST /api/relay/commands` — JSON `{ kind, actor, baseVersion, ... }` with kinds `start-team`, `adjust-substitution`, `record-leg`, `verify-leg`, `record-supplement`, `verify-supplement`, `file-review`, `decide-review`, `publish`. Stale `baseVersion` returns 409. The `/relay` page forms use the same endpoint.

## Rules and local HTTP

Verified primary lap readings determine raw time. A verified supplemental reading affects scoring only through an accepted decision. Finished entrants sort by raw time plus penalties, then fastest lap, then entrant ID. Missing laps bar publication. Track limits add 4000 ms and unsafe release adds 9000 ms. Pending or denied decisions have no score effect. Accepted decisions change the live projection; downstream eligibility only follows publications. Once started, a stage's actual grid and source edition references are frozen.

- `GET /api/meet` returns the latest version, timing evidence, live projection, docket, official results and historical editions.
- `GET /api/trial?stage=semi&entrant=B07&code=unsafe-release` returns a read-only trial with its originating stage and version.
- `POST /api/commands` accepts a JSON object with `kind`, `stage`, `actor`, `baseVersion` and action fields. Commands are `start`, `observe`, `verify`, `penalize`, `appeal`, `decide` and `publish`. HTTP 409 asks the caller to reload before retrying. The workbench forms use the same endpoint.

