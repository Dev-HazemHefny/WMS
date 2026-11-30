# Phase 5.5 Stage 3 implementation report

Validation date 25 November 2026, Africa/Cairo.

## Approved scope

Stage 3 is **Clarify application and IPC ownership**. The audit assigns APP-01, ARC-01, ARC-02, IPC-01, IPC-02 and CAT-01, with review of CAT-03 and CAT-04. The roadmap calls for typed persistence mapping and contiguous lifecycle flows under the same coordinator, consolidation of equivalent packaging rules, documentation of read joins, and stronger architecture checks. Its acceptance condition is identical public IPC payloads and stock outcomes. It requires named and legacy permission and rejection-order checks, historical receipt and retry coverage, stale versions, count-generated reversals, audit atomicity, migrations, preload mapping and both TypeScript configurations. [Original audit and roadmap](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap)

| Finding | Audit references | Root cause and disposition |
| --- | --- | --- |
| APP-01 · P2 | Inventory posting service, ports and SQLite repository | The dispatcher combined target selection, draft/count lifecycle, replay and commit. Repository input arrays crossed the port as JSON that was parsed again before normalized inserts. The coordinator now routes to draft creation, draft change and post/reverse flows. The port carries typed lines, and SQLite owns compatibility view decoding, compensation row copying and the receipt fingerprint. |
| ARC-01 · P2 | `scripts/check-boundaries.cjs` and checker fixtures | The checker inspected direct edges and cycles. It accepted acyclic Domain-to-Application edges and platform dependencies reached through Shared or public modules. It now checks direct layer direction, runtime paths from Domain to Application, and platform reachability from both Shared trees, Domain and Application. Fixtures cover public type imports and Main composing concrete adapters. |
| ARC-02 · P2 | Catalog `public.ts` and `stock-catalog.ts`, Inventory operation and balance readers | Catalog's resolver referenced the legacy Zod-derived stock line type. Catalog and Inventory now share the portable entered-line contract owned under Inventory. Catalog retains conversion and snapshot byte order. The Architecture V2 document records the Catalog and Warehouse read joins and write ownership. Existing projections already serve distinct shapes and retain their SQL and query counts. |
| IPC-01 · P2 | Main stock handlers, Inventory posting and reads | Main and Application independently spelled equivalent permission names. The rule values now come from Inventory, and Main retains its named-method preflight map. The legacy adapter narrows its parsed command at the boundary and Application accepts its own typed commands. Application still authorizes direct calls and determines count grants after finding the target. |
| IPC-02 · P2 | Named operation schemas, legacy stock schema, Main `handle.ts` and Catalog validation and handlers | ID length, quantity length, positive integer versions and replacement size had independently written constraints. Shared constraints now feed both schemas. Named strictness, safe versions and Arabic error mapping, legacy parsing and generic rows, and Catalog coercion and message behavior retain their current contracts. Parsing policy and payload limits are deferred below. |
| CAT-01 · P2 | Catalog `products/context.ts` and `products/packaging.ts` | Create and edit ran duplicate active-unit, dimension, base-unit, duplicate owner/unit and exact factor rules. Both now call one context validator in the original rejection order. Create still checks packaging ownership first. Update resolves the existing owner, excludes its own row and applies the active-count guard before saving changed conversions. |
| CAT-03 · P2 review | Product CRUD, domain product rules, variant lifecycle and product editor | Creating a new variant-bearing product requires a variant. A simple-to-variant type change and deletion of the last unreferenced variant can both leave an empty, variant-bearing parent. The integration test characterizes both paths and the resulting empty stock-item registry. Lifecycle policy remains deferred. |
| CAT-04 · P2 review | Catalog `domain/values.ts`, `products/variants.ts` and migration uniqueness | The signature lowercases and joins tuples with unescaped delimiters. `("A", "B=C")` and `("A=B", "C")` both persist as `a=b=c`. The integration test preserves the current false duplicate on create and update and confirms the existing signatures and attributes after failure. The persisted encoding decision remains deferred. |

## Code structure and compatibility

- The posting dispatcher dropped from roughly 95 lines to about 16 by giving creation, post/reverse and versioned draft changes explicit entry points. One immediate transaction still owns authorization, target resolution, all plans and the commit path. The application no longer serializes lines for three write sites or decodes them at four read sites. The SQLite adapter decodes the existing ordered view only when the operation needs its lines. Each write receives an array of typed inputs.
- Receipt lookup still precedes current-version and eligibility checks after authorization and target resolution. The SQLite adapter writes and compares the existing field order. Tests assert exact post and reverse receipt strings, cross-API replay, command conflicts and restored historical data. Compensation still copies original normalized conversion and snapshot fields in SQLite.
- The grant matrix covers clerk, supervisor and combined roles. A clerk's named count cancellation is forbidden even for a missing session. A legacy clerk gets a missing-document error for a missing target and a permission error for a real count. Named document cancellation still rejects a count target. A supervisor can review a count with the count grant and needs the draft grant to cancel. The combined account can cancel the reviewed session.
- Named stock validation still returns the Arabic validation payload, while the legacy API accepts a draft with an empty quantity string and retains that value in its details. Posting that draft rejects the invalid quantity. The Catalog handler still stores a boolean `false` as false and coerces the nonempty string `"false"` to true. Named registration, sender and frame checks, the preload and its channel map, and Arabic RTL workflows use their existing boundaries.
- Schema v9 preserves exact integer thousandths, rational conversion, historical snapshots and single-path atomic movement and balance updates. The regression suite covers count batching, explicit zero, lock ownership, partial-save recovery, Catalog lifecycle conflicts, stale versions, concurrent writers, reversal activity, late rollback and reconciliation. [Stage 1 report](PHASE_5_5_STAGE_1_REPORT.md) · [Phase 5 final validation](PHASE_5_FINAL_VALIDATION_REPORT.md) · [Architecture V2](architecture-v2.md)

## Stage 2 performance regressions

| Finding | Stage 2 reference | Stage 3 rerun |
| --- | --- | --- |
| DB-01 | Analyzed absent substring p50/p95 66.36/68.06 ms, selective date 19.79/20.50 ms. | On the same disposable 12,000-document fixture, analyzed absent substring p50/p95 was 61.41/82.63 ms and selective date was 16.87/27.56 ms. Results remained zero and twelve rows respectively. Compensation used `sqlite_autoindex_documents_2` before and after `ANALYZE`. The date plan materialized creation events from one audit scan. The mixed-history integration test verified query-plan shape, dates and cursor results. |
| DB-02 | One Warehouse definition read for a four-line transfer on draft, post and reversal. | One read for each command. The next command observed the changed location eligibility. The benchmark also observed one definition read per one-line receipt post. |
| DB-03 | One set-based snapshot insert, five label reads and one lifecycle read for 1,001-line count and document details. | Identical query counts. Injected snapshot failure rolled back the count and lock. Initial 1,001-item count detail stayed at 363,549 JSON bytes. Start, initial detail, review and post took 73.6, 7.1, 84.8 and 82.9 ms on this fixture. |
| CAT-02 | 167 statements for details of an 80-variant product, including two unit and attribute queries. | 167 statements and two unit and attribute queries. Ordering, effective unit labels and attributes matched the existing fixture. |

The opt-in Inventory benchmark used the same 3,000-item, 2,406-location, 30,000-balance and 174,995-movement dataset. Stage 3 medians were 39.37 ms for a warehouse report, 14.45 ms for 50 item movements, 64.49 ms for exact reconciliation and 3.86 ms for a one-line receipt post. The test also exercised 999, 1,000, 1,001, 5,000 and 10,000 item counts. Timings are local observations. The query and statement counts are the reproducible comparison. [Stage 2 baseline](PHASE_5_5_STAGE_2_REPORT.md)

## Validation commands and desktop results

The benchmark-enabled Jest baseline was 632 passing tests in 38 suites. Stage 3 added 12 focused tests and extended the existing cross-API replay test. The full run passed 644 tests in 38 suites, with zero failures or skips. This includes stock-operation, Warehouse, Catalog and Identity integration, fresh schema and populated v8-to-v9 upgrades, Inventory IPC, preload, renderer, rollback and recovery. The Stage 1 regressions for INV-01 and INV-02 passed, including the 1,001-item workflow, active-count Catalog guards, stale batches, concurrent writers and historical count recovery.

| Command | Result |
| --- | --- |
| Set `WMS_INVENTORY_BENCHMARK=1` and run `npm.cmd test -- --ci --json --outputFile=out/phase-5-5-stage-3/final-jest.json` | 644 passed across all 38 suites in 216.38 seconds, including the opt-in benchmark and Stage 2 plans and query counts. |
| `node scripts/run-jest.cjs --runInBand --runTestsByPath src/core/shared/architecture/check-boundaries.test.ts src/core/catalog/infrastructure/migrations.integration.test.ts electron/main/ipc/inventory-handlers.test.ts electron/main/ipc/catalog-media.test.ts electron/preload/warehouse-api.test.ts` | 118 passed across five focused suites. |
| `npm.cmd run typecheck` and `npm.cmd run check:architecture` | Both TypeScript configurations and the architecture checker passed. The import graph covered 153 modules. |
| Set `ELECTRON_RUN_AS_NODE=1` and run `node_modules/electron/dist/electron.exe out/phase-5-5-stage-2/probe-history.cjs --final-only` | Passed all four 12,000-document history probe combinations, with the original result and plan assertions. |
| `npm.cmd run build -- --outDir out/phase-5-5-stage-3/desktop/out` | Main, preload and renderer production bundles built. |
| `node out/phase-5-5-stage-3/build-seed.cjs` | Compiled the repository seed entry into the isolated desktop workspace without running the demo profile publisher. |
| `npm.cmd run test:desktop` | Fresh and restart passed, including Warehouse hierarchy and stock operation persistence. |
| `npm.cmd run test:desktop -- --seeded-ui` | 14 fresh checks and two restart checks passed. |
| `npm.cmd run test:desktop -- --warehouses-ui` | All 105 baseline checks passed. History navigation through paint took 100 ms in this run. |
| `npm.cmd run test:desktop -- --large-count-ui` | All eight checks passed through the production IPC path. The 1,001-item workflow exercised Arabic error feedback, stale-version reload, explicit zero, posting and reconciliation. |
| `git -c core.safecrlf=false diff --check` | Passed. |

The four desktop commands ran from the isolated build workspace on disposable profiles. The initial Warehouse and large-count invocations used a custom evidence prefix rejected by the QA script. Both passed on rerun using the script's accepted `phase5-stage4` prefix in the isolated directory. The restricted Windows launcher prevented esbuild from resolving the production configuration and Electron from finding the test entry point. The successful build and Electron runs used the approved launcher.

The 1,001-item desktop sample measured 88 ms to start, 29.8–36.8 ms for each full batch, 38 ms for the details IPC response, 1,292.5 ms to open and paint the editor, 183.6 ms to review and show the status, and 1,354.5 ms from confirmation to posted status. The longest renderer task was 1,032 ms. Main event-loop delay was 45.1 ms p99 and 176.2 ms maximum.

## Files and working tree

| Change | Paths |
| --- | --- |
| Created | `docs/PHASE_5_5_STAGE_3_REPORT.md`, `src/core/inventory/application/stock-posting-command.ts`, `src/shared/inventory/stock-input.ts`, `src/shared/inventory/stock-validation.ts` |
| Modified · Architecture | `docs/architecture-v2.md`, `scripts/check-boundaries.cjs`, `src/core/shared/architecture/check-boundaries.test.ts` |
| Modified · Catalog | `src/core/catalog/public.ts`, `src/core/catalog/infrastructure/stock-catalog.ts`, `src/core/catalog/infrastructure/migrations.integration.test.ts`, `src/core/catalog/application/products/context.ts`, `src/core/catalog/application/products/packaging.ts` |
| Modified · Inventory | `src/core/inventory/application/stock-posting.ts`, `src/core/inventory/application/stock-posting-ports.ts`, `src/core/inventory/application/stock-operation-reads.ts`, `src/core/inventory/domain/StockDocument.ts`, `src/core/inventory/infrastructure/sqlite-stock-posting.ts`, `src/core/inventory/infrastructure/sqlite-inventory.ts` |
| Modified · IPC | `src/shared/ipc/stock.ts`, `src/shared/inventory/operation-schemas.ts`, `electron/main/ipc/stock-operation-handlers.ts`, `electron/main/ipc/inventory-handlers.test.ts`, `electron/main/ipc/catalog-media.test.ts` |
| Removed | None |

The starting status contained 91 modified or untracked paths, including the Stage 2 implementation. Stage 3 overlaps 13 paths. These are the three Main IPC files, the Catalog product context, packaging and public contract, the six Inventory files above, and the named operation schemas. The remaining 78 paths match their original SHA-256 hashes and all 91 still exist. Migrations 1–9, the v9 schema and upgrade mapper, and the Warehouse desktop runner retain their original contents. The runner still waits for the reload and save controls to become enabled. Builds and evidence are isolated under the ignored `out/phase-5-5-stage-3` directory. No commit or push was made.

## Deferred decisions and remaining limits

- **CAT-03** needs a decision about when an empty variant-bearing parent is valid. Any change needs to account for existing rows, SKU ownership and stock history.
- **CAT-04** needs a persisted uniqueness and cross-version compatibility decision. A normalized tuple comparison can distinguish the two inputs, but the existing v9 unique signature would still reject the second persisted value. Changing stored encodings requires a compatibility plan before rollout.
- **IPC-02** retains Catalog coercion, uncapped nested arrays, legacy row shapes and default validation messages. Changing accepted inputs or public messages needs an explicit compatibility decision.
- Count review and posting remain synchronous. Desktop measurements cover 1,001 items and service benchmarks cover up to 10,000. Installed Windows acceptance remains open. The architecture checker evaluates static import relationships and the SQL ownership documented here remains a code-review boundary.

## Stage 4 from the original audit

Stage 4, **Fix renderer request ownership and split Operations at actual seams**, covers UI-01 through UI-05 and TEST-01. It calls for fixing request ownership and filter races, scoping refreshes, separating history from editor state after regression coverage, profiling rendering before bounding work, and retaining Arabic feedback, links, permissions, keyboard navigation and focus. Its validation calls for browser checks and both desktop UI suites. This report ends with Stage 3. [Original roadmap](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap)
