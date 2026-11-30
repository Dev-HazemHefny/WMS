# Phase 5 Stage 2 implementation report

## Implementation summary

Schema v9 makes normalized stock document lines canonical and gives inventory counts their own sessions and lines. The Stage 1 posting service still owns the immediate transaction used by receipts, issues, transfers, reviewed counts and compensation. It writes the ledger, projected balances, receipt and audit through the same connection. The SQLite compatibility projection keeps the existing document, count and history IPC shapes.

## Files

| Change | Files |
| --- | --- |
| Created | `electron/main/database/normalized-stock-schema.ts`, `electron/main/database/normalized-stock.ts`, `src/core/inventory/infrastructure/conversion-snapshot.ts` |
| Created | `electron/main/database/normalized-stock.test.ts`, `docs/PHASE_5_STAGE_2_REPORT.md` |
| Modified | `electron/main/database/migrations.ts` |
| Modified | `src/core/inventory/application/stock-posting.ts`, `src/core/inventory/application/stock-posting-ports.ts` |
| Modified | `src/core/inventory/infrastructure/sqlite-stock-posting.ts`, `src/core/inventory/infrastructure/sqlite-inventory.ts`, `src/core/inventory/infrastructure/sqlite-location-usage.ts` |
| Updated test fixtures and assertions | `electron/main/database/inventory-schema.test.ts`, `electron/main/database/phase3.test.ts`, `electron/main/database/release-validation.test.ts`, `electron/main/ipc/catalog-media.test.ts`, `electron/main/ipc/inventory-handlers.test.ts`, `electron/main/ipc/phase3-acceptance.test.ts`, `electron/main/ipc/warehouse-handlers.test.ts`, `src/core/inventory/infrastructure/inventory-performance.test.ts`, `src/core/inventory/infrastructure/warehouse-integration.test.ts`, `src/core/warehouses/infrastructure/services.integration.test.ts` |
| Updated desktop smoke assertion | `scripts/smoke-warehouse-ui.cjs` |
| Removed | None |

The existing demo tooling and balance-reporting changes are preserved. The edit in the already-modified Inventory IPC test updates its synthetic movement fixture for the v9 foreign key. The desktop smoke assertion selects the two balance metrics within the overview, which also displays balance quantities in a table.

## Schema comparison

| Area | v8 | v9 |
| --- | --- | --- |
| Stock headers | Receipt, issue, transfer, count and reversal in one table | Receipt, issue, transfer and adjustment in `documents`, with draft, posted, cancelled and reversed states |
| Document lines | `documents.lines` JSON and a derived `document_items` table | Ordered `document_lines` keyed by document and ordinal, including input, location, packaging, exact base quantity and conversion snapshot fields |
| Compensation | Reversal linked by `original`, original left posted | Adjustment with a unique `original` link, with the original transitioning to reversed when the compensation posts |
| Counts | Count headers and entered lines stored as stock document JSON | `count_sessions` and `count_lines` hold session state and ordered actual inputs. `count_locks`, `count_expected` and `reviewed_counts` reference the session. Posted sessions point to a stock adjustment with the same identifier. |
| Ledger | Movements referred to a document and stored an ordinal | Movements refer to the normalized document, ordinal and StockItem. IDs, ordinals, signed deltas and snapshots keep their original values. |
| Balances | `balances(item,location,qty)` | Same table, location index and nonnegative integer constraint |
| Audit and receipts | Separate tables | Same logical records, including actor, action, timestamp, fingerprint and result ID |

## Migration and historical transformation

The migration runner requires the existing verified, media-complete backup before upgrading an existing database to v9. Startup and staged restore use their existing recovery entry points. The migration executes inside an immediate transaction. It renames the affected historical tables, copies and validates their data, removes the superseded representations, checks schema definitions and integrity, then records v9. The balance table stays in place throughout the migration.

The backfill preserves document row order, identifiers, versions, raw quantity strings and packaging identifiers. Unresolved draft and cancelled location strings are retained separately from resolved location foreign keys. Posted conversion fields come from the original movement or reviewed-count snapshot. For ordinary stock, the absolute signed movement can supply the exact base quantity when older snapshot text lacks it. Count base quantities come from the persisted review, including explicit zeroes and count lines with no movement. Historic unit and packaging identities are stored as historical values so their meaning survives Catalog changes.

Posted counts retain both the count session and its linked stock adjustment. The linked adjustment captures the reviewed quantities and movement directions at posting. Open and reviewed counts retain their exact location, expectations, review snapshots and lock. Closed counts use the recorded input or movement location when recoverable. An empty historical closed count may have a null location. Actor and timestamp history remains in the original audit records, which are verified by value.

Historical compensation is accepted only when its inputs and signed movements match the original and its snapshots are identical. Migration derives the original's canonical reversed status while keeping its historical version. Runtime compensation increments the original version within the posting transaction.

## Constraints, indexes and version compatibility

- Document and count line ordinals are unique within each owner. The ledger foreign key also constrains the StockItem on the referenced line. Movement triggers reject updates, deletes and inserts that would replace a historical movement through either unique key.
- Deferred foreign keys enforce an exact match between active sessions and their locks at transaction commit. Count input rows become immutable at review. Posted document lines and headers are protected. A compensation trigger checks the exact inverse ledger before changing the original to reversed.
- Item indexes support Catalog references, and source and destination indexes support Warehouse deactivation checks. The legacy document-list and detail queries reconstruct their response JSON from normalized rows. The legacy list continues to display reversed originals as posted and compensations as reversal documents.
- The posting service still authorizes the actor and checks the command receipt before testing the document's version or attempting to write. Historical count results use their retained session identifier, which is also the linked adjustment identifier for posted counts.

## Preservation, backup and recovery

The backfill compares exact persisted movement, balance, receipt, audit, lock, expectation and reviewed values. It verifies reconstructed document headers and inputs, compares bigint ledger reconciliation before and after and runs SQLite integrity and foreign-key checks before recording v9. Tests exercise history cursor boundaries above the JavaScript safe integer range, explicit zero and missing balance rows, a pre-existing reconciliation discrepancy, verified v8 backup restoration to a staged v9 copy, rollback after a late injected failure and retry from the unchanged v8 file.

Rolling the application back to a v8 release requires restoring the verified pre-upgrade backup, including its media. Open that restored dataset with the v8 application. Restoring through the v9 application's staged recovery upgrades the staged copy to v9 again. Stock operations committed after the backup are outside that rollback point.

## Historical limitations

Some historical records lack conversion metadata or a closed-count location. V9 retains the original snapshot text and uses null for unavailable fields. Pre-existing differences between the balance table and ledger are preserved. Missing required historical movement references or active count locks abort the upgrade with a record-specific diagnostic.

## Validation

The recorded Stage 1 baseline was 552 passing tests across 36 suites with the benchmark enabled. The pre-implementation targeted verification reported 164 passing tests across 13 suites. Stage 2 adds eight migration tests and extends the existing release and integration assertions.

| Command | Result |
| --- | --- |
| `npm.cmd test -- --ci electron/main/database/release-validation.test.ts src/core/catalog/infrastructure/migrations.integration.test.ts` | Standard launcher hit `EPERM: lstat 'C:\Users\DELL'`. |
| `$env:ELECTRON_RUN_AS_NODE='1'; $env:WMS_INVENTORY_BENCHMARK='1'; & .\node_modules\electron\dist\electron.exe --preserve-symlinks --preserve-symlinks-main .\node_modules\jest\bin\jest.js --runInBand --ci` | 564 tests passed across 37 suites in 225.867 seconds. The run covered database migrations, release validation, Inventory, Warehouse and Catalog integration, backup and recovery, IPC and preload. The direct launcher ran outside the sandbox so Jest could resolve the copied demo test module. |
| `$env:ELECTRON_RUN_AS_NODE='1'; & .\node_modules\electron\dist\electron.exe --preserve-symlinks --preserve-symlinks-main .\node_modules\jest\bin\jest.js --runInBand --ci electron/main/database/normalized-stock.test.ts electron/main/database/release-validation.test.ts` | 15 tests passed across 2 suites. |
| `npm.cmd run typecheck` | Passed both TypeScript configurations and architecture checks. |
| `npm.cmd run check:architecture` | Passed across 141 modules, including the import-cycle check. |
| `npm.cmd run build` | Main, preload and renderer builds passed outside the sandbox. The sandboxed build could not resolve the project configuration. |
| `npm.cmd run test:desktop` | Fresh profile and restart passed. |
| `npm.cmd run test:desktop -- --warehouses-ui` | Passed all 89 checks after scoping the balance metric assertion to the metric panel. |
| `git diff --check` | Passed. |

The inventory benchmark used 3,000 items, 2,406 locations, 30,000 balance rows and 174,995 movements. One-line receipt posting took a median of 10.46 ms and made one Warehouse location-definition query per measured posting. All database execution used in-memory databases or disposable profiles.

## Readiness and remaining risks

Stage 2 meets the implementation and regression criteria on the tested datasets and provides the persistence foundation for Stage 3. Upgrade time and temporary storage usage depend on dataset size. The runtime benchmark measured the synthetic v9 dataset, and rollout timing on customer-sized databases remains unmeasured. The verified pre-upgrade snapshot is the rollback point for an application downgrade. Work stopped at Stage 2.
