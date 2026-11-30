# Phase 5 Stage 3 implementation report

Validation date 25 November 2026, Africa/Cairo.

## Implementation summary

Standalone adjustments, reviewed physical counts and document reversals now share Inventory's existing stock posting transaction. The internal application API exposes canonical documents and count sessions. The renderer still uses the existing Inventory IPC contract. Stage 3 was implemented on the Stage 2 working tree with schema v9.

## Files

| Change | Files |
| --- | --- |
| Created | `src/core/inventory/application/stock-operation-reads.ts`, `src/core/inventory/infrastructure/sqlite-stock-operation-reader.ts` |
| Created | `src/core/inventory/infrastructure/stock-operations.integration.test.ts`, `src/core/inventory/infrastructure/stock-operations.worker.cjs` |
| Modified | `src/core/inventory/application/stock-posting.ts`, `src/core/inventory/application/stock-posting-ports.ts`, `src/core/inventory/domain/StockMovementPlan.ts` |
| Modified | `src/core/inventory/infrastructure/sqlite-stock-posting.ts`, `src/core/inventory/infrastructure/sqlite-inventory.ts`, `src/core/warehouses/public.ts` |
| Updated | `docs/PHASE_5_STAGE_3_REPORT.md`, replacing the earlier precondition report |
| Removed | None |

## Standalone stock adjustments

Application callers can create, edit, cancel, post, reverse, retrieve and list adjustments. Drafts support multiple StockItems and locations. A line carries a positive magnitude and an explicit increase or decrease direction. Catalog resolves item and variant eligibility, packaging ownership, unit compatibility, whole-unit restrictions and exact conversion. Warehouse validates stockable locations and active ancestry. Posting rechecks current eligibility and count locks, projects balances from net bigint deltas, and rejects negative stock and signed SQLite overflow. Version checks and lifecycle rules protect edits, cancellation and duplicate posting. V9 immutability triggers protect posted headers, lines and movements.

A nonblank, trimmed reason is required. V9 has no document metadata column, so the adapter stores the reason as a dedicated audit event keyed by document ID. An edit that changes the reason appends an event inside the same transaction, and the application details read the latest value. This also supports empty drafts. Manual posting requires at least one line.

## Inventory counting and generated adjustments

Starting a count validates and locks one exact location, then snapshots its positive balances. Draft recording validates the entered quantities and exact location, rejects duplicate items and supports explicitly entered zero and unexpected StockItems. Review requires every expected item to have an actual quantity and retains a separate exact reviewed base and conversion snapshot. The application computes variance as reviewed actual base minus expected base using bigint arithmetic. DRAFT and REVIEW support cancellation with lock release and historical input retention. POSTED and CANCELLED are terminal session states.

Posting verifies REVIEW status, lock ownership, every reviewed value and snapshot, and the whole positive balance set against expectations. A drifted balance, including an unexpected new positive balance, results in a failed post with review and lock retained. Each nonzero variance becomes one adjustment line with a base-unit magnitude and matching direction. The original entered packaging and reviewed conversion remain on the count session. The generated adjustment can bypass its own exact lock during that post. The service posts the adjustment, completes the session, releases its lock and persists the receipt and audit event in the same transaction.

A zero-variance count creates one empty POSTED adjustment, completes the session and releases its lock. Its audit and receipt use the same workflow as other counts. The integration test installs triggers that abort on any balance insert or update and verifies zero movement writes.

## Reversal integration

Receipts, issues, transfers and standalone or count-generated adjustments reverse against persisted movements. The compensation keeps the exact StockItem, location, normalized line ordinal and historical snapshot for each corresponding movement, with the signed quantity inverted. Normalized line conversion metadata is copied from the original. Inversion uses the persisted ledger and normalized snapshots directly. The v9 compensation trigger verifies the inverse ledger and transitions the original to REVERSED while the compensation is POSTED. The unique original relationship prevents a second compensation.

V9 stores compensation headers with physical kind `adjustment` and an `original` relationship. The canonical application type comes from that original, and `isCompensation` identifies the result explicitly. Reversal preserves the count session and its historical quantities, and its read model exposes the linked adjustment as REVERSED. The established count behavior allows an eligible zero-effect count adjustment to reverse to an empty compensation. Location eligibility and active locks apply when the location is available.

## Application read models and legacy compatibility

The internal `stockOperations` entry point provides command execution plus document and count detail and list use cases. Document details contain canonical type and status, ordered normalized lines, exact conversion fields, a reason where applicable, and original, compensation and originating count links. Count details contain location, entered actuals, expected and reviewed base quantities, reviewed snapshots, variances, and adjustment ID and status. Decimal integer values use strings in read models.

Count posting returns both identifier fields. V9 requires the adjustment and session to share the identifier across their separate tables. The existing IPC adapter returns its legacy `{ id }` result and retains its legacy document and count projections. Standalone adjustments and their compensations are available through the internal reads. Existing IPC channels, renderer views and migrations 1–9 were preserved.

## Transaction ownership, authorization and replay

Stock commands own one immediate transaction on the invoking SQLite connection. The shared path coordinates the headers, normalized lines, movements, balances, status changes, count state and locks, audit records and receipt. All writes share the same commit. Canonical detail reads use a read transaction for a consistent view of headers and child rows.

Application reads and mutations use the existing permission names and count permission combinations. Electron resolves the actor from the authenticated window before invoking the legacy adapter. Post and reversal authorize before receipt replay. Identical authorized retries resolve before eligibility and version checks, including after restart and metadata changes. Command fingerprints use the historical IPC field order, and a changed payload using the same key fails with `COMMAND_CONFLICT`.

## Atomicity, concurrency and ledger evidence

The Stage 3 suite injects nine failures around count posting, covering document and line insertion, movement insertion, balance update, document and session status updates, lock release, audit and receipt writes. Every failure compares all affected tables against their complete pre-command state and then retries successfully. The existing release-validation suite also exercises late compensation rollback.

Five concurrency scenarios use independent connections to a disposable WAL database and a worker thread. The contender attempts the application command while the winning transaction holds its writer reservation and must observe `SQLITE_BUSY`. After retry, competing posts, reversals, count locks and stale edits apply one valid effect. An identical overlapping command returns the winning receipt. The suite checks append-only movement triggers against update, delete, replacement by both keys and UPSERT. It checks the line/StockItem foreign key and verifies schema integrity and balance-to-ledger reconciliation after each test.

## Validation

Stage 2 recorded **564 passing tests across 37 suites** with the benchmark enabled. Stage 3 adds 26 tests across one suite.

| Command | Result |
| --- | --- |
| `npm.cmd test -- --ci --listTests` in the sandbox | The standard Electron launcher stopped at Windows `EPERM` while resolving the user directory. |
| `$env:ELECTRON_RUN_AS_NODE='1'; & .\node_modules\electron\dist\electron.exe --preserve-symlinks --preserve-symlinks-main .\node_modules\jest\bin\jest.js --runInBand --ci src/core/inventory/infrastructure/warehouse-integration.test.ts electron/main/database/normalized-stock.test.ts src/core/inventory/infrastructure/inventory.integration.test.ts` | 31 tests passed across 3 suites. |
| Same direct Electron launcher with `--runInBand --ci src/core/inventory/infrastructure/stock-operations.integration.test.ts` | 26 tests passed across 1 suite. |
| `$env:WMS_INVENTORY_BENCHMARK='1'; npm.cmd test -- --ci --json --outputFile=.wms-dev/stage-3-jest.json` outside the sandbox | **590 tests passed across 38 suites** in 245.881 seconds, with zero failures or skips. The run covered Inventory, Warehouse and Catalog integration, fresh and upgraded schemas, release validation, backup and recovery, legacy IPC and preload. |
| `npm.cmd run typecheck` | Both TypeScript configurations passed. |
| `npm.cmd run check:architecture` | Passed across 143 modules, including the import-cycle check. |
| `npm.cmd run build` | Main, preload and renderer production bundles built outside the sandbox after the sandboxed build failed to resolve the configuration. |
| `npm.cmd run test:desktop` | Fresh and restart phases passed. |
| `npm.cmd run test:desktop -- --warehouses-ui` | All 89 Warehouse UI checks passed. |
| `npm.cmd run test:desktop -- --seeded-ui` | Fresh and restart phases passed. |
| `git diff --check` | Passed. |

The benchmark used 3,000 items, 2,406 locations, 30,000 balance rows and 174,995 movements. One-line receipt posting took a median of 11.04 ms and made one Warehouse location-definition query per measured post. Database and desktop validation used disposable databases and profiles.

## Working tree, limitations and Stage 4 readiness

Existing Stage 2, demo and renderer work was preserved. The files touched by Stage 3 are listed above. Historical counts migrated from v8 may lack a location, and some historical conversions lack structured metadata. The existing snapshots and historical discrepancies keep their persisted values. Stage 3 adds variance-only lines for new count adjustments and preserves already-posted historical lines.

The benchmark measured receipt posting and standard Inventory reports. Large-count throughput and reason lookups on customer-sized audit histories remain unmeasured.

**Ready for Stage 4.** The internal application contracts and regression gates are verified. Work stopped at Stage 3.
