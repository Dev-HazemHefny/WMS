# Phase 5 Stage 4 implementation report

Validation date 25 November 2026, Africa/Cairo.

## Implementation

Inventory now exposes typed stock-document and count-session operations through the Electron preload. The existing Arabic RTL Operations screen uses them for receipts, issues, transfers, standalone adjustments, physical counts, cancellation and reversal. It links originals, compensation documents, count sessions and movements. Both IPC surfaces delegate stock mutations to the existing immediate transaction and the same ledger, balance, audit and receipt persistence.

## Files

| Change | Files |
| --- | --- |
| Created | `electron/main/ipc/stock-operation-handlers.ts` |
| Created | `src/shared/inventory/operation-errors.ts`, `src/shared/inventory/operation-schemas.ts`, `src/shared/inventory/operations.ts` |
| Created | `src/renderer/inventory/operation-details.tsx` |
| Created | `docs/PHASE_5_STAGE_4_REPORT.md`, `docs/PHASE_5_FINAL_VALIDATION_REPORT.md` |
| Modified | `electron/main/ipc/index.ts`, `electron/preload/index.ts`, `src/shared/ipc/channels.ts`, `src/shared/ipc/contracts.ts`, `src/shared/identity/types.ts`, `src/shared/inventory/schemas.ts`, `src/shared/inventory/types.ts` |
| Modified | `src/core/inventory/application/ledger-reader.ts`, `queries.ts`, `stock-operation-reads.ts`, `stock-posting.ts` in the same directory, `src/core/inventory/domain/StockDocument.ts` |
| Modified | `src/core/inventory/infrastructure/sqlite-inventory-ledger.ts`, `sqlite-stock-operation-reader.ts` in the same directory |
| Modified | `src/renderer/inventory-page.tsx`, `src/renderer/styles.css`, `src/renderer/inventory/diagnostic-pages.tsx`, `directory.ts`, `layout.tsx` in the same Inventory directory |
| Modified | `electron/main/ipc/inventory-handlers.test.ts`, `phase3-acceptance.test.ts`, `warehouse-handlers.test.ts` in the same IPC directory, `electron/preload/warehouse-api.test.ts` |
| Modified | `electron/main/database/normalized-stock.test.ts`, `pre-phase-5-seed.test.ts` in the same database directory, `src/core/identity/application/identity.test.ts`, `src/core/identity/infrastructure/sqlite-identity.integration.test.ts` |
| Modified | `src/renderer/inventory/inventory.browser.tsx`, `inventory.test.ts` in the same directory, `scripts/smoke-desktop.cjs`, `scripts/smoke-warehouse-ui.cjs` |
| Removed | None |

## Named IPC contracts

All methods belong to `window.warehouse.inventory`. Main channels use the corresponding fixed `inventory:` prefix and kebab-case method name.

| Methods | Request and result |
| --- | --- |
| `listDocuments` | Bounded page with an exclusive cursor and optional canonical type, status, text and creation-date filters. Search covers document relationships, StockItem IDs and SKU. |
| `getDocument` | Document ID to detail or `null`. The detail includes ordered lines, StockItem identity and Catalog labels, entered quantities, persisted conversion fields, source and destination, movements and related record IDs. |
| `createDraft`, `updateDraft`, `cancelDraft` | Typed lines, adjustment direction and reason as applicable, and optimistic version for changes to existing records. Each returns the document ID. |
| `postDocument`, `reverseDocument` | Document identity and command key, plus version for posting. They return the posted or compensation document ID. |
| `listCountSessions`, `getCountSession` | Bounded count history or one count detail with location, warehouse, actuals, reviewed quantities, variances and adjustment status. |
| `startCountSession`, `updateCountActuals`, `reviewCountSession`, `cancelCountSession` | Exact location, actual quantities and optimistic version as applicable. They return the session ID. |
| `postCountSession` | Session, version and command key to `id`, `countSessionId` and `adjustmentDocumentId`. |
| `getInventoryHistory` | Existing cursor and result fields. The renderer opts into canonical document type and posting actor/time through `includeDocument`. |

The canonical document types are RECEIPT, ISSUE, TRANSFER and ADJUSTMENT. Document states are DRAFT, POSTED, CANCELLED and REVERSED. Count REVIEW stays on the session. Compensation and originating count IDs are explicit. Count and generated document identities are separate typed fields even where v9 stores the same identifier in both tables. All entered decimal strings and persisted integer-thousandths strings retain exact precision.

## Compatibility, security and authorization

The adapter retains `inventory:execute`, including legacy payloads and projections used by seed and demo tools. Named and legacy post and reverse calls produce the historical fingerprint in the same field order. The posting service reauthorizes an identical retry and resolves its stored receipt before reevaluating state, current eligibility or optimistic version. Changed input for an existing key raises a conflict.

Electron keeps context isolation, a sandboxed renderer and preload, and renderer Node integration disabled. The new channels use the existing trusted-window and main-frame dispatch guard. Main validates strict schemas and resolves and authorizes the current actor before invoking the application. The application independently applies command authorization and count-specific combinations, including reversal of a count-generated adjustment. Preload exposes named functions with fixed channels. Domain errors use Arabic feedback and unexpected database failures return a redacted IPC error. Tests cover forged payloads, untrusted frames, unauthenticated and lower-role windows, authorized replay, and registration rollback.

## Renderer

The Operations route uses existing React Router, the session provider, Arabic controls, and the shared dialog and filter components. The screen uses paged server responses and local state for filters, pending commands and form edits. The session boundary discards selections and in-flight render results on logout. Permission changes refresh the Operations route and grant-specific actions.

Documents have stable latest-first pagination and type, status, search and date controls. Count sessions have their own cursor. The shared form uses existing Catalog and Warehouse APIs for product and variant identity, eligible packages and stockable locations. The exact conversion preview uses the Catalog quantity and conversion utilities. Applications validate all quantities and locations independently. The editor keeps input after recoverable failures, and stale edits offer a reload. A synchronous pending guard and deterministic posting/reversal command keys support duplicate prevention and ambiguous retries.

Counts show exact-location scope and conflict feedback, expected stock, missing actuals, explicit zero, entry units, and application-reviewed base quantities and signed variances. A completed zero-effect count links to its empty adjustment. Confirmation dialogs cover posts, cancellations and reversals, including the historical movement summary on reversal. Document and count deep links preserve navigation between the original, compensation and count. Movement history links to the stock document while retaining the original movement cursor.

## Historical presentation and adjustment reasons

The read model selects persisted document-line conversions and review snapshots. Current Catalog labels and Warehouse paths are shown when available. Missing historical event, unit and location metadata is represented explicitly. V9 document IDs serve as references. Actor IDs and recorded SQLite audit timestamps identify available lifecycle events. Missing creation dates stay unknown and are excluded when the user filters by date. Date matching uses the stored UTC date.

The Inventory repository retrieves manual adjustment reasons through the dedicated reason event type. It selects the latest reason event for the adjustment and exposes only the reason text. A compensation refers to its original adjustment's reason. Lifecycle audit events are projected separately as typed actor and timestamp fields.

## Validation

| Command | Result |
| --- | --- |
| `npm.cmd test -- --ci electron/main/ipc/inventory-handlers.test.ts src/renderer/inventory/inventory.test.ts` | Focused checkpoint passed with 31 tests in 2 suites before the final rollback and migration assertions. |
| `$env:WMS_INVENTORY_BENCHMARK='1'; npm.cmd test -- --ci --json --outputFile=.wms-dev/stage-4-jest.json` | 611 tests passed across 38 suites in 154.656 seconds, including the opt-in benchmark. This adds 21 tests to Stage 3, with zero failures or skipped tests. |
| `npm.cmd run typecheck` | Both TypeScript configurations passed. |
| `npm.cmd run check:architecture` | Passed across 148 modules. |
| `npm.cmd run build` | Main, preload and renderer production bundles built successfully. The first sandboxed run could not resolve the Vite configuration, so the successful build ran outside the sandbox. |
| `npm.cmd run test:desktop` | Fresh and restart passed, including count history, compensation persistence and named replay of legacy receipts. |
| `npm.cmd run test:desktop -- --warehouses-ui` | 105 checks passed. A comparison against the persisted baseline found all 89 prior check labels and 16 additions. |
| `npm.cmd run test:desktop -- --seeded-ui` | Fresh and restart passed with 14 and 2 checks respectively. |
| `git -c core.safecrlf=false diff --check` | Passed. |

The Stage 3 baseline was 590 passing tests across 38 suites with the benchmark enabled. Desktop evidence is recorded in [Warehouse UI checks](../out/phase5-stage4-ui-checks.json). The Jest summary is stored in [the local run artifact](../.wms-dev/stage-4-jest.json).

## Remaining limitations

V9 contains historical IDs and snapshots but lacks a document numbering sequence and historical display labels. Migrated counts can have an unknown location. The Inventory benchmark covers the established balance and ledger queries and one-line receipt posting. Customer-sized count editing, filtered document searches and audit projections need separate throughput measurements. Installed-binary acceptance remains outside the desktop smoke run, which exercised the production bundle on Windows with disposable profiles.
