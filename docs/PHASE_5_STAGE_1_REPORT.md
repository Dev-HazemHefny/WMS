# Phase 5 Stage 1 implementation report

## Implementation summary

Inventory now uses one application service to post receipts, issues, transfers, reviewed counts, and reversals. The domain defines the ordinary stock document lifecycle, plans exact-location movements, and validates projected stock from net per-location deltas. The SQLite adapters own persistence for the existing v8 records and reuse the existing ledger reader. Inventory counting retains its own review workflow and shares the final posting routine.

## Files

| Change | File | Purpose |
| --- | --- | --- |
| Created | `src/core/inventory/domain/StockDocument.ts` | Stock document and line models, types, statuses, transition rules, and destination validation |
| Created | `src/core/inventory/domain/StockMovementPlan.ts` | Ordinary and compensating movements, net aggregation, and balance limits |
| Created | `src/core/inventory/application/stock-posting.ts` | Command authorization, replay, lifecycle checks, planning, and posting |
| Created | `src/core/inventory/application/stock-posting-ports.ts` | Repository and immediate transaction contracts |
| Created | `src/core/inventory/infrastructure/sqlite-stock-posting.ts` | v8 document, balance, movement, count, receipt, and audit persistence |
| Created | `src/core/inventory/domain/StockDocument.test.ts` | Valid and invalid transitions and rejection of empty stock documents |
| Created | `src/core/inventory/domain/StockMovementPlan.test.ts` | Movement directions, identity, quantity policy, exact conversion, balance checks, and reversal snapshots |
| Created | `docs/PHASE_5_STAGE_1_REPORT.md` | Implementation and validation record |
| Modified | `src/core/inventory/domain/index.ts` | Exports the new domain models |
| Modified | `src/core/inventory/infrastructure/sqlite-inventory.ts` | Routes document commands to the service through the existing entry point |
| Modified | `src/core/inventory/infrastructure/sqlite-inventory-ledger.ts` | Reads persisted movements for compensation and net balance updates |
| Modified | `src/core/inventory/infrastructure/warehouse-integration.test.ts` | Exercises net transfer posting, overflow rollback, historical packaging, and replay authorization |
| Modified | `src/core/warehouses/application/location-policy.ts` | Returns the location and warehouse resolved during eligibility validation |
| Modified | `src/core/warehouses/public.ts` | Allows existing policy implementations to return validated context or continue returning void |

No files were removed.

## Domain models and application service

- `StockDocument` and `StockDocumentLine` describe the document header and lines. `StockDocumentType` covers receipts, issues, transfers, and adjustments. `StockDocumentStatus` covers draft, posted, cancelled, and reversed.
- `StockDocumentLifecycle` permits edits, posting, and cancellation from draft and reversal from posted. Ordinary posting requires lines. A transfer requires distinct source and destination locations for the same stock item.
- `StockMovementPlan` represents ordinary document movements, count movements, and compensation explicitly. Adjustment increases and decreases use positive and negative deltas respectively. Compensation copies the line number, stock item, location, and snapshot of each persisted movement and inverts its delta.
- `createStockPostingService` uses the existing Catalog and Warehouse public APIs plus `StockPostingRepository` and `StockPostingTransaction`. The production Warehouse policy returns location ownership from its existing validation lookup. Policies that return void remain usable through their existing location resolver.

## Posting flow

1. Inventory parses the existing IPC command and delegates stock document commands to the service. The service authorizes the actor, loads the document, and checks count permission when applicable.
2. For post and reverse commands, the service checks the receipt using the existing command ID and JSON fingerprint. It returns an authorized identical result before checking the latest document version, state, Catalog, or location eligibility. A reused ID with a different fingerprint raises `COMMAND_CONFLICT`.
3. Ordinary posting validates the document and locations, then resolves each line through Catalog. Catalog uses the existing `Quantity` and `ConversionFactor` utilities for exact thousandths and whole-unit rules. A count requires review and matching review snapshots. A reversal validates referenced locations and uses the historical movement rows as its source.
4. One shared routine checks count locks, inserts nonzero movements, and reads the document's persisted deltas. It aggregates by exact stock item and location before validating the resulting balances with bigint arithmetic. Valid balances range from zero through the signed SQLite integer maximum.
5. The shared routine marks the target posted, releases its count lock, saves the receipt, and writes the audit event. Draft creation and editing perform document writes without movement or balance writes.

## Transaction ownership

The application service defines one transaction boundary per stock command. The SQLite adapter executes that boundary with `db.transaction(work).immediate()`. The document, count, movement, balance, receipt, and audit statements and the Catalog and Warehouse reads use the invoking connection. A failed reversal rolls back its linked document and partial movements. A failed count post rolls back that command and preserves the earlier review and count lock.

## Backward compatibility

- The existing `createInventory` entry point and stock IPC request and response contracts remain compatible. The existing history, reconciliation, balance reporting, and repair paths continue to use their original behavior.
- Count review still allows an empty count where the expected stock is empty. Cancelling a reviewed count still releases its lock. The count state and snapshots keep their v8 storage.
- Reversal still writes a linked `reversal` document and leaves the original posted. The original movement rows and conversion snapshots retain their values.
- Schema remains at **version 8**. Migration source, tables, triggers, and renderer files have no changes. Validation uses in-memory databases and temporary test profiles.

## Validation

| Command | Result |
| --- | --- |
| `npm.cmd test` before implementation | 524 tests passed across 33 suites. The opt-in benchmark accounted for one skipped test and one skipped suite. |
| `npm.cmd test -- src/core/inventory/domain/StockDocument.test.ts src/core/inventory/domain/StockMovementPlan.test.ts` | 24 tests passed across 2 suites. |
| `$env:WMS_INVENTORY_BENCHMARK = '1'; npm.cmd test -- --ci` | 552 tests passed across 36 suites in 171.572 seconds. Zero failures or skips. |
| `npm.cmd run typecheck` | Passed TypeScript checks for `tsconfig.json` and `tsconfig.node.json`. |
| `npm.cmd run check:architecture` | Passed across 138 modules, including the import cycle check. |
| `git diff --check` | Passed. |

The first sandboxed baseline attempt could not start Jest. Electron failed to resolve `C:\Users\DELL` with `EPERM` during `lstat`. The approved rerun completed using the repository's Electron-backed runner.

The suite grew from 525 discovered tests across 34 suites to 552 across 36 suites. Stage 1 added 24 domain cases and three integration cases. The final run covered Inventory, Warehouse, Catalog, database migrations and recovery, IPC and preload, and application regressions. The in-memory benchmark retained one warehouse location-definition query per one-line receipt post.

## Remaining technical debt and Stage 2 readiness

The v8 adapter still persists document lines and receipts in their existing formats. Ordinary adjustments and the stored `REVERSED` status are future integration work. The count workflow still uses the v8 review tables and lock rows. These constraints are reflected in the adapter and application mapping, while the domain represents the target rules.

Stage 1 is ready for Stage 2. The shared posting path, repository boundary, and regression suite are in place. Implementation stopped at Stage 1.
