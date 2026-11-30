# Phase 5.5 Stage 1 implementation report

Validation date 25 November 2026, Africa/Cairo.

## Audit findings and reproduction

Stage 1 addresses **INV-01** and **INV-02**. The implementation follows the exact-location, quantity and transaction rules in the PRD and the Phase 5 storage, application and IPC reports. [Refactoring audit](PRE_PHASE_6_REFACTORING_AUDIT.md) · [PRD](../PRD.md) · [Phase 5 final validation](PHASE_5_FINAL_VALIDATION_REPORT.md) · [Schema v9](PHASE_5_STAGE_2_REPORT.md) · [Stock operations](PHASE_5_STAGE_3_REPORT.md) · [Named IPC](PHASE_5_STAGE_4_REPORT.md)

- **INV-01.** On a disposable file-backed v9 database, a receipt stocked 1,001 distinct items at one location. Count start locked the location and captured all 1,001 expected items. Both IPC validators accepted 999 and 1,000 actuals and rejected 1,001. Saving the first 1,000 through the replacement service left an incomplete count. Review returned `INCOMPLETE_COUNT` and the lock remained owned by the draft. The replacement adapter deleted and reinserted the entire actual set on each edit, so a second replacement could never complete that session through IPC.
- **INV-02.** A second disposable test stocked one item, started a count, and deactivated that product through Catalog. Saving its expected actual then failed with `ITEM_UNAVAILABLE`. Catalog status changes had no active-count usage check. Count start selected positive balances independently of Catalog eligibility, while save, review and post used the active StockItem, parent product, base unit and packaging rules.

The focused pre-fix command was `node scripts/run-jest.cjs --runInBand --runTestsByPath src/core/inventory/infrastructure/stock-operations.integration.test.ts -t 'characterizes|reproduces'`. Both tests passed on the old behavior. The first fixture run exposed a setup error when it opened a transaction outside Catalog's unit of work. The successful rerun used `catalog.runMutation` for fixture seeding.

## Batch persistence and IPC compatibility

`warehouse.inventory.saveCountActualsBatch({session, version, changes})` accepts 1–250 changes and returns `{id, version}`. Requests use the trusted Electron sender and current-window actor and require both the `draft` and `count` grants in Main and Application. The runtime schema checks the array length before per-entry validation and validates strict objects and bounded strings. The application checks the session version, DRAFT state, exact location and lock ownership, then validates distinct items and exact quantities through the existing actual resolver. An entry can set an actual, including explicit zero and optional packaging, or explicitly remove that item's actual. Removal restores the uncounted state for an expected item. Unexpected items can be added and removed.

The adapter updates matching normalized rows in place or appends a new ordinal. A later batch with the current version can replace that item's amount or packaging. Rows omitted from a batch retain their persisted values. The batch, version increment and audit entry share one immediate transaction. An invalid batch or failed write rolls back the batch and retains earlier commits. Successful saves affect actuals and version/audit metadata. Expected rows, reviewed quantities, stock balances and movements are separate.

The named `updateCountActuals` and legacy `inventory:execute` edit contracts retain full replacement semantics, 1,000-line limits and their existing response shapes. Review loads all persisted actuals and requires the full expected set. Exact conversion snapshots are recorded at review. Posting uses the unified atomic path, with one linked adjustment, replay, nonnegative balances, lock release on success, and full rollback on failure. Zero variance posts an empty linked adjustment. Review and post both use a session ID and version, with a command key for post.

## Catalog policy and concurrency

The Electron composition root provides a read-only Inventory usage adapter to Catalog's unit of work on the same connection. It checks expected and recorded actual items in DRAFT and REVIEW, including the parent of variants and the effective base unit. Recorded package IDs and entered units remain protected while used. Catalog rejects deactivation of definitions in use, deletion of used products, variants or packaging, and changes to recorded packaging conversion and its unit. Product type or base-unit changes, decimal narrowing and variant base-unit changes are blocked where an active count depends on that definition. Existing Catalog unit dimension and deletion rules still apply. Unrelated definitions and definitions used only by closed counts follow the ordinary Catalog rules.

Both the usage check and Catalog mutation run inside the Catalog immediate transaction. Count start, actual saves, review and post reserve the same SQLite writer before checking eligibility. Count start rolls back a new session and lock if an expected item already fails Catalog eligibility. The operator can then have authorized staff restore eligibility before retrying. Two-connection WAL tests cover both commit orders for start versus deactivation and actual recording versus deactivation.

## Recovery for existing sessions

For a DRAFT or REVIEW session from an earlier build, an authorized Catalog operator can explicitly reactivate the existing parent, variant, unit or package through the normal Catalog controls, then resume from the current session version. A DRAFT with an unavailable package can also correct its recorded input using an eligible base unit or package, or remove an erroneous actual and enter it again. Expected actuals still have to be recorded before review.

If a REVIEW references a deleted package or a definition whose original conversion can no longer be restored, an authorized count operator can cancel it, retaining its expected, actual, reviewed and audit history while releasing the lock. After restoring eligibility for the stock at that location, the operator can start a replacement count. REVIEW remains immutable and post still requires the exact reviewed snapshot. Restoring an irrecoverable historical definition automatically would require a separate policy on conversion identity and approval.

## Arabic RTL workflow

The existing editor sends changed actuals and explicit removals in bounded batches, uses the returned version for the next batch, and tracks which rows committed. It shows the saved and remaining totals after partial failure and retains unsaved input. After a version conflict, an explicit reload rebases pending changes onto refreshed detail and displays the authoritative amounts for overlapping edits before the operator retries. An unrelated concurrent edit survives the retry. The editor uses a single submission guard and keeps explicit zero separate from missing. Review and posting read the complete persisted session. Existing Arabic feedback identifies incomplete counts and Catalog usage conflicts.

## File-backed count performance

Windows 10 22H2 x64, Intel Core i7-4600U with four logical CPUs and 8 GB RAM, Electron 35.7.5, Node 22.16.0. The benchmark used disposable WAL databases with one exact location and positive stock posted through Inventory. Timings exclude fixture setup and use synchronous service elapsed time. Batch timing includes IPC schema parsing. JSON sizes approximate serialized DTOs. Counts were zero variance except for one zero actual in the 1,001-item case.

| Expected items | Start ms | Detail ms | Detail JSON bytes | Save total ms | Slowest batch ms | Largest batch JSON bytes | Review ms | Post ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 999 | 84.3 | 7.9 | 362,821 | 330.7 | 104.0 | 16,324 | 387.1 | 247.6 |
| 1,000 | 118.4 | 7.7 | 363,184 | 329.4 | 111.9 | 16,324 | 366.6 | 236.7 |
| 1,001 | 88.2 | 7.2 | 363,549 | 413.4 | 126.2 | 16,324 | 531.2 | 426.1 |
| 5,000 | 444.3 | 36.5 | 1,823,184 | 1,763.0 | 295.6 | 16,325 | 1,602.7 | 1,428.4 |
| 10,000 | 923.9 | 167.7 | 3,648,184 | 3,408.0 | 296.2 | 16,325 | 2,957.8 | 2,671.8 |

The final packaged-style 1,001-item desktop run also measured real renderer-to-Main IPC and paint. Start took 117 ms, four full save requests took 120–169 ms each, and a saved detail request took 41 ms. Opening the editor through the second animation frame took 1,126 ms. Review through visible status took 636 ms and opening confirmation through visible posted status took 1,852 ms. The longest renderer task observed was 956 ms. The Main event-loop monitor reported 136 ms p99 and 662 ms maximum delay during this workflow. These are single local samples collected while validation was running on the same host. The 5,000- and 10,000-item runs measured service work only.

## Validation

The Phase 5 audit baseline was 611 passing Jest tests across 38 suites and 105 Warehouse UI checks. Stage 1 finished with 628 passing Jest tests across 38 suites and preserved all 105 baseline UI checks. The Stage 1 regressions cover the replacement cap, batch boundaries, restart, application and IPC authorization, trusted senders, explicit zero, unexpected items, invalid and duplicate changes, rollback, stale versions, count completion and cancellation, Catalog conflicts, older invalid sessions, two concurrent writer orders, posting replay and reconciliation. The browser test verifies retention of the committed batches and retries only pending changes after a stale second batch.

| Command | Result |
| --- | --- |
| `node scripts/run-jest.cjs --runInBand --runTestsByPath src/core/inventory/infrastructure/stock-operations.integration.test.ts electron/main/ipc/inventory-handlers.test.ts` | 59 passed across two suites on the first Stage 1 integration run. |
| Set `$env:WMS_INVENTORY_BENCHMARK='1'`, then run `npm.cmd test -- --ci --json --outputFile=out/phase-5-5-stage-1-final-jest.json` | 628 passed across 38 suites in 243.115 seconds, with zero failures or skipped tests. This includes Inventory, Catalog and Warehouse integration, IPC/preload, migrations and recovery, Chromium renderer checks, the count measurements above and the existing opt-in Inventory benchmark. |
| `npm.cmd run typecheck` and `npm.cmd run check:architecture` | Both TypeScript configurations and the architecture checker passed. |
| `npm.cmd run build` | Main, preload and renderer production bundles built. |
| `npm.cmd run test:desktop` | Fresh and restart smoke passed, including persisted stock-operation results. |
| `npm.cmd run test:desktop -- --seeded-ui` | Fresh passed 14 checks. Restart passed two checks. |
| `npm.cmd run test:desktop -- --warehouses-ui` | All 105 baseline checks passed. |
| `npm.cmd run test:desktop -- --large-count-ui` | Eight checks passed. A real 1,001-item session accepted bounded IPC saves, showed Arabic errors for incomplete review and Catalog conflict, retained zero through stale-version reload, posted with one linked adjustment and reconciled. |

The regular Warehouse smoke initially encountered a polling race when it attempted to read a status element before React inserted it. An existing Chromium test similarly queried the asynchronous document detail table before React inserted it. Both poll for the expected content using their existing assertions. The restricted Windows shell also denied Electron path access. Electron runs used the approved unrestricted launcher with disposable profiles and databases.

The existing opt-in Inventory benchmark used 3,000 items, 2,406 locations, 30,000 balances and 174,995 movements. Median times included 40.54 ms for a warehouse report, 15.04 ms for 50 item movements, 69.34 ms for exact reconciliation and 5.19 ms for a one-line receipt post. Jest JSON and timing output are in `out/phase-5-5-stage-1-final-jest.json` and `out/phase-5-5-stage-1-final-jest.log`.

## Files and scope

| Change | Files |
| --- | --- |
| Created | `docs/PHASE_5_5_STAGE_1_REPORT.md`, `src/core/catalog/application/active-count-usage.ts`, `src/core/inventory/infrastructure/sqlite-catalog-count-usage.ts` |
| Modified, Catalog | `src/core/catalog/public.ts`, `src/core/catalog/application/units.ts`, `src/core/catalog/application/products/context.ts`, `crud.ts`, `packaging.ts`, `variants.ts` in that directory, `src/core/catalog/infrastructure/create-sqlite-catalog.ts` |
| Modified, Inventory | `src/core/inventory/application/stock-posting.ts`, `stock-posting-ports.ts` in that directory, `src/core/inventory/infrastructure/sqlite-inventory.ts`, `sqlite-stock-posting.ts`, `stock-operations.integration.test.ts`, `stock-operations.worker.cjs` in that directory |
| Modified, IPC | `electron/main/main.ts`, `electron/main/ipc/stock-operation-handlers.ts`, `inventory-handlers.test.ts` in that directory, `electron/preload/index.ts`, `src/shared/ipc/channels.ts`, `src/shared/inventory/operations.ts`, `operation-schemas.ts` in that directory |
| Modified, renderer and QA | `src/renderer/inventory-page.tsx`, `src/renderer/inventory/inventory.browser.tsx`, `inventory.test.ts` in that directory, `scripts/run-desktop-qa.cjs`, `scripts/smoke-warehouse-ui.cjs` |
| Removed | None |

The earlier audit recorded 73 working-tree entries. All 74 entries present at the start of this implementation are still present. The implementation preserves schema v9 and migrations 1–9. Validation ran on disposable data. The working tree was never reset, stashed, committed or pushed.

## Remaining limits and next stage

Full count detail still materializes every row. Review and post are synchronous and their duration grows with count size and variance. This Stage 1 evidence establishes completeness, bounded saves and accounting correctness on the tested data. The measured durations and payloads are local observations. Renderer timing above 1,001 items and workloads with many nonzero variances remain unmeasured.

The audit recommends **Stage 2, Reduce v9 query and transaction cost**, with DB-01, DB-02, DB-03 and CAT-02. The measured click-to-paint, detail payload and Main delays give that stage a reproducible count workload alongside filtered document history and Catalog lookup tests. [Audit stage sequence](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap)
