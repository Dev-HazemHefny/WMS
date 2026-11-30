# Phase 5.5 Stage 2 implementation report

Validation date 25 November 2026, Africa/Cairo.

## Approved scope and implementation

Stage 2, **Reduce v9 query and transaction cost**, assigns DB-01, DB-02, DB-03 and CAT-02. All four were still present at the Stage 1 baseline. Stage 1 had already solved INV-01 and INV-02 through versioned actual batches and Catalog lifecycle protection. Their existing regressions were retained. [Approved roadmap](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap) · [Stage 1](PHASE_5_5_STAGE_1_REPORT.md) · [Phase 5 validation](PHASE_5_FINAL_VALIDATION_REPORT.md) · [PRD](../PRD.md)

| Finding | Root cause and previous structure | Stage 2 structure and measured work |
| --- | --- | --- |
| DB-01 · Document history | SQLite could choose a compensation table scan for each candidate after collecting statistics. Creation dates came from a correlated audit predicate. | The compensation join uses the v9 index on unique `documents.original`. Date filters materialize eligible creation events once and test membership by document ID and action. The history tests verify one audit source scan for a date-filtered query and indexed compensation access. |
| DB-02 · Warehouse eligibility | Every line endpoint and reversal movement reloaded and indexed definitions for its Warehouse. Count actuals repeated the same exact-location checks. | Each immediate command reuses successful location checks by operation and location. The production Warehouse policy shares its ancestry resolver per Warehouse within that command and honors host-supplied policy overrides. Four transfer lines in one Warehouse require one definition read on draft, post and reversal. They previously required eight on draft and post and sixteen on reversal. A 1,001-line count review makes two definition reads, down from 1,002, including its exact-location check. |
| DB-03 · Operation details and count writes | Labels were read one item at a time and lifecycle events one action at a time. Count start copied positive balances through JavaScript and inserted each expected row. Review prepared an insert per row. | One prepared label query consumes bound ID batches of up to 250. One lifecycle query returns the latest event for each target and action. For 1,001 unique items, details execute five label queries, down from 1,001. Count details use one lifecycle query, down from four. Count start snapshots positive balances using one `INSERT … SELECT` and review reuses one prepared insert on its existing connection. |
| CAT-02 · Catalog details | Each variant read attributes and its effective base unit individually within product details. | The product-scoped variant query joins effective unit labels and a second query groups attributes by variant. The 80-variant fixture goes from 326 to 167 executed SQL statements. Variant units can be shared or overridden. Missing unit labels still produce empty strings. Variant packaging and barcode reads retain their existing ownership and projection. |

The implementation keeps the named and legacy IPC DTOs, pagination and validation contracts. History tests cover case-insensitive SKU matching, search by identifier, compensation and linked count IDs, inclusive UTC date boundaries, duplicate creation events, missing creation events and exclusive numeric rowid cursors. Lifecycle details choose the last audit event by ID, while date filtering accepts any qualifying event. The populated v8-to-v9 fixture exercises upgraded history, reversal inheritance and historical item labels alongside existing movement, conversion and reconciliation assertions.

Inventory still writes through its unified immediate posting transaction. Authorization, replay, eligibility, count locks and version checks retain their existing sequencing. The default Warehouse resolver is scoped to one synchronous command. Its results are discarded at the transaction boundary. The new tests check Warehouse refresh between commands and rollback of both the set-based count snapshot and its lock on insert failure. Existing cases cover both IPC paths, late posting rollback, concurrent writers, append-only movements, exact integer thousandths, rational conversions, nonnegative stock, explicit zero, partial saves, Catalog protection and reversal. Main dispatch, preload, permissions and Arabic RTL renderer code retain their existing boundaries. [Architecture V2](architecture-v2.md)

## Measurements

The history and count fixtures use disposable file-backed SQLite v9 databases in WAL mode and SQLite 3.53.2 under Electron. The report separates service calls, JSON serialization and renderer paint because they measure different work. Timings reflect this Windows host and its concurrent workload. Query and statement counts are deterministic for the fixtures.

### Document history

The no-compensation probe used 12,000 draft receipts, one line and three audit events per receipt, the default 50-row limit, and five samples per query and plan. The original and final readings use separately seeded copies of the same row distribution and filter values. The absent substring returned zero rows and the selective June 1 range returned the same twelve IDs in descending rowid order. The mixed-history fixture separately exercised actual reversals, a count-linked adjustment, duplicate and missing audit records, and paging on both sides of `ANALYZE`.

| Query | SQLite statistics | Before p50 / p95 ms | After p50 / p95 ms |
| --- | --- | ---: | ---: |
| Absent substring | Before `ANALYZE` | 97.14 / 108.56 | 74.07 / 153.78 |
| Selective date | Before `ANALYZE` | 196.32 / 458.88 | 22.14 / 32.94 |
| Absent substring | After `ANALYZE` | 31,188.62 / 40,255.60 | 66.36 / 68.06 |
| Selective date | After `ANALYZE` | 32,528.88 / 46,768.52 | 19.79 / 20.50 |

The old plan changed from `SEARCH r USING INDEX sqlite_autoindex_documents_2 (original=?)` to `SCAN r LEFT-JOIN` after `ANALYZE`. The final plan uses the indexed lookup in both cases. The old date plan built an automatic partial index for the correlated audit predicate. The final plan performs one `SCAN audit` to materialize `creation_events`, then matches the date scope without the automatic audit index. The date plan on this fixture sorts the qualifying document rowids before applying the limit. A scalar compensation lookup also kept the index in both plans, but SQLite generated separate lookups for search and projection. The final pinned join keeps them in one operation. The pre-`ANALYZE` text p95 rose in these samples. The benchmark compares local executions where other validation also ran.

### Count and Catalog

The count fixture starts from posted positive balances at one location and exercises bounded actual saves, review and posting. The 1,001-item case includes an explicit zero and a single nonzero variance. Timings below are single service samples from the focused runs. Five sizes ran, including 999, 1,000 and 5,000. The complete timing logs also include batch saves. Full-suite runs under concurrent load gave higher times, including 2,891 ms to review and 2,371 ms to post 10,000 items.

| Items | Start before → after ms | Initial detail before → after ms | Review before → after ms | Post before → after ms |
| ---: | ---: | ---: | ---: | ---: |
| 1,001 | 92.7 → 77.7 | 10.9 → 6.2 | 397.2 → 95.0 | 247.9 → 81.7 |
| 5,000 | 549.8 → 369.5 | 54.0 → 35.2 | 1,707.9 → 744.9 | 1,414.0 → 723.8 |
| 10,000 | 1,968.4 → 920.1 | 135.5 → 70.9 | 4,526.6 → 965.3 | 3,041.5 → 888.4 |

The 1,001-item initial count response stayed at 363,549 JSON bytes. The full suite separately measured ready-to-return details and JSON serialization, with 15 samples each. The 1,001-item posted count read took 29.93 / 90.79 ms p50/p95 and serialization took 4.26 / 6.16 ms. The corresponding receipt read took 31.95 / 49.08 ms and serialization took 5.66 / 10.12 ms. Both cases observed five label queries and one lifecycle query.

The 80-variant Catalog fixture used two effective units and two attributes per variant. In 15 focused samples, product detail took 26.16 / 37.69 ms p50/p95 before and 15.49 / 24.76 ms after. The measured statement reduction is independent of the timing variation seen under concurrent load.

## Validation

The Stage 1 baseline was 628 passing tests across 38 suites with the benchmark enabled. Stage 2 adds four characterization tests and extends the existing 1,001-item and v8-to-v9 upgrade tests. The final run passed 632 tests across 38 suites, with zero failures or skips.

| Command | Result |
| --- | --- |
| Set `$env:WMS_INVENTORY_BENCHMARK='1'` and run `npm.cmd test -- --ci --json --outputFile=out/phase-5-5-stage-2/final-jest.json` | 632 tests passed in 392.471 seconds, including the opt-in Inventory benchmark, 999–10,000 item counts, query-plan assertions, Inventory reconciliation, IPC, renderer and migration suites. |
| `node scripts/run-jest.cjs --runInBand --runTestsByPath src/core/warehouses/application/location-policy.test.ts src/core/inventory/infrastructure/warehouse-integration.test.ts electron/main/database/normalized-stock.test.ts src/core/catalog/infrastructure/migrations.integration.test.ts` | 79 passed across four focused suites. |
| `npm.cmd run typecheck` and `npm.cmd run check:architecture` | Both TypeScript configurations and the architecture checker passed. The checker validated 150 modules. |
| Set `$env:WMS_INVENTORY_BENCHMARK='1'` and run `node scripts/run-jest.cjs --runInBand --runTestsByPath src/core/inventory/infrastructure/stock-operations.integration.test.ts -t 'history filters\|keeps variant ordering\|completes a'` | Focused before and after analysis used the selected characterization cases and the opt-in size matrix. Logs are `baseline.log`, `baseline-catalog.log` and `after-focused.log`. The separate comparison script is `out/phase-5-5-stage-2/probe-history.cjs`. It runs under Electron with `ELECTRON_RUN_AS_NODE=1`. |
| `npm.cmd run build -- --outDir out/phase-5-5-stage-2/desktop/out` | Main, preload and renderer production bundles built in the isolated output. |
| `npm.cmd run test:desktop` | Standard fresh and restart passed, including stock-operation and Warehouse hierarchy persistence. |
| `npm.cmd run test:desktop -- --seeded-ui` | 14 fresh and two restart checks passed. |
| `npm.cmd run test:desktop -- --warehouses-ui` | All 105 baseline checks passed. History navigation and paint took 130 ms in the final run. |
| `npm.cmd run test:desktop -- --large-count-ui` | All eight Stage 1 large-count checks passed through production Electron IPC. |

The first full run caught a local variable shadowing the document-detail helper in the new test, a bypass of an injected Warehouse policy, and a changed inactive-location error in two Warehouse unit cases. The test now calls the intended helper, the transaction resolver respects the injected policy, and the existing one-off eligibility check again validates its supplied location candidate. All four original assertions passed on rerun.

The four desktop commands ran from the isolated build workspace using copies of the repository QA runner and a freshly compiled seed module. The initial large-count run clicked the reload control while the parent fieldset was disabled. The QA script now waits for the reload and save controls to become enabled, and preserves the existing assertions about stale versions, explicit zero and the final posted count. Esbuild and Electron initially failed under the restricted Windows launcher. The successful runs used the approved launcher with isolated outputs and disposable profiles.

The legacy Inventory benchmark still exercises 3,000 items, 2,406 locations, 30,000 balances and 174,995 movements. Medians in the full suite were 129.12 ms for a warehouse report, 42.42 ms for 50 item movements, 222.55 ms for exact reconciliation and 10.68 ms for a one-line receipt post. These timings reflect concurrent validation. The benchmark confirmed one Warehouse definition read per one-line receipt post.

In the final 1,001-item desktop run, count start took 90.5 ms, four full batch IPC requests took 30.8–36.6 ms each, and the detail IPC response took 33.5 ms. Editor open through paint took 1,139 ms, review through visible status took 190.5 ms, and opening confirmation through visible posted status took 1,490 ms. The longest renderer task was 953 ms. Main event-loop delay was 47.6 ms p99 and 155.3 ms maximum. These are single workflow samples.

## Files and working-tree preservation

| Change | Files |
| --- | --- |
| Created | `docs/PHASE_5_5_STAGE_2_REPORT.md` |
| Modified · Inventory | `src/core/inventory/application/stock-posting.ts`, `src/core/inventory/infrastructure/sqlite-stock-operation-reader.ts`, `sqlite-stock-posting.ts` and `stock-operations.integration.test.ts` in the same infrastructure directory |
| Modified · Warehouses | `src/core/warehouses/public.ts`, `src/core/warehouses/application/location-policy.ts`, `src/core/warehouses/domain/rules.ts` |
| Modified · Catalog | `src/core/catalog/application/products/context.ts`, `src/core/catalog/domain/repositories.ts`, `src/core/catalog/infrastructure/sqlite-variant-repository.ts` |
| Modified · Validation | `electron/main/database/normalized-stock.test.ts`, `scripts/smoke-warehouse-ui.cjs` |
| Removed | None |

The starting checkout had 86 modified or untracked files. All 86 are still present. Stage 2 overlaps eight of those entries, consisting of the four Inventory files, the Catalog application context, the Warehouse public policy, the migration test and the Warehouse desktop script listed above. The other 78 matched their initial SHA-256 hashes. Migrations 1–9 and the normalized schema source retained their initial contents. Builds and validation evidence live under the ignored `out/phase-5-5-stage-2` directory, and test databases and Electron profiles were disposable.

## Deferred work and remaining limits

- All four Stage 2 findings have an implementation in v9. A persistent audit index, Catalog offset/count changes and changes to the detail response size would require separate evidence and scope. Catalog list pagination and packaging and barcode projections keep their current behavior.
- Sparse substring searches can still scan the candidate population. Date filtering still scans eligible audit actions and may sort qualifying documents before applying the limit. The tests establish stability for the measured compensation lookup and date shape under the tested statistics.
- Full operation details still materialize their complete payloads. Count review and posting run synchronously. Desktop measurements cover 1,001 items and the service workload reaches 10,000. Installed Windows acceptance remains open.
- The next stage in the approved roadmap is **Stage 3, Clarify application and IPC ownership**. Stage 2 stops here. [Approved roadmap](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap)
