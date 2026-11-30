# Phase 5.5 Stage 4 implementation report

Validation date 30 November 2026, Africa/Cairo.

## Approved scope

The audit names Stage 4 **Fix renderer request ownership and split Operations at actual seams**. It assigns UI-01 through UI-05 and the renderer and desktop portion of TEST-01. Its acceptance criteria cover delayed requests, account switching, Arabic loading and error feedback, draft preservation, deep links, history cursors, keyboard navigation, focus, Chromium tests and both production UI suites. Channel methods and route URLs are compatibility boundaries. The implementation also follows the PRD's process and layer boundaries and the inventory and data integrity requirements established in prior stages. [Audit findings](PRE_PHASE_6_REFACTORING_AUDIT.md#prioritized-technical-debt-register) · [Approved roadmap](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap) · [PRD](../PRD.md) · [Architecture](architecture-v2.md) · [Stage 1](PHASE_5_5_STAGE_1_REPORT.md) · [Stage 2](PHASE_5_5_STAGE_2_REPORT.md) · [Stage 3](PHASE_5_5_STAGE_3_REPORT.md) · [Phase 5 final validation](PHASE_5_FINAL_VALIDATION_REPORT.md)

| Finding | Audited files and recommendation | Recheck, implementation and coverage |
| --- | --- | --- |
| UI-01 · P1 | Catalog `product-pages.tsx`, `reference-pages.tsx`, `operations-pages.tsx`. Apply the local request ownership pattern to lists and barcode lookup. Preserve paging, mutations and Arabic feedback. | Six list effects independently committed their results, errors and loading flags, and mutations reissued captured filters. Barcode row and form requests had separate completion paths. All six lists now use the same keyed request lifecycle. Barcode lookups share one request and prepared labels belong to the selected lookup. Product edit and detail reads are keyed by route ID, closing the stale edit case after a failed deep link. Existing seeded Catalog CRUD and paging passed. Chromium exercises out-of-order success and error, mutation refresh, route failures and label completion after a newer lookup. |
| UI-02 · P1 | `inventory-page.tsx` and the existing `inventory/request.ts` pattern. Key lists independently, give the directory its own lifecycle and invalidate current inputs after changes. | The shared refresh called three resources as one `Promise.all`. Its version protected against older responses but allowed an old mutation handler to start a new request with obsolete inputs. Document filters and document cursor now key the document request. Count cursor keys the count request. Each list and the directory can load, fail and retry independently. Mutation completion invalidates by list and refreshes the currently selected detail. Chromium covers independent list and directory failure, separate cursors, previous page, and a filter change during a delayed post. |
| UI-03 · P2 | `inventory-page.tsx`, `inventory/operation-details.tsx`, `inventory/directory.ts`. Split editing from history and profile table, options and label hydration. | The route mixed draft state, history queries, detail views and commands. The editor now owns lines, optimistic versions, previews and partial-save recovery. History owns list filters, cursor stacks, route details and their request lifecycle. The existing location index was already present and is reused. Catalog options, location options, saved lines and the count table reuse rendered content when their inputs stay stable. In-flight historical location reads are memoized for the current directory generation and can serve a subsequent deep link. Chromium covers label fallbacks, exact previews, partial-save reload and account switching. |
| UI-04 · P2 | `session.tsx`, Identity `identity.ts` and shared Identity types. Defer the visibility change pending a compatible capability decision. | The Add User control still appears for authenticated users. The capabilities payload still omits `manage-users`. Main and Application retain their existing grant checks. No compatible visibility decision was found in repository documentation. The UI change remains deferred. |
| UI-05 · P2 | Shared `ui/patterns.tsx` and Warehouse `location-explorer.tsx`. Improve tree and dialog focus, keep RTL keys, and verify with keyboard and a Windows screen reader. | The tree already assigned one tab stop by **selection**, but arrow navigation moved DOM focus without moving that tab stop. The focusable row now carries the tree item semantics and roving focus. Known branches expose expanded state. An unresolved row gains branch semantics once its child list establishes that it is a branch. The existing lazy expansion and RTL directions remain. The dialog filters disabled, hidden and inert controls and restores the opener on dismissal. Chromium and production desktop keyboard coverage passed. Screen reader speech and interaction remain an installed-Windows acceptance item. |
| TEST-01 · P2 | `inventory/inventory.test.ts`, `inventory/inventory.browser.tsx`, `scripts/smoke-warehouse-ui.cjs`. Prefer roles, labels and deterministic completion, preserving existing browser and production guarantees. | Six Chromium cases were added and existing cases retained. Affected desktop stock checks locate the current row by stable document/session ID and wait for enabled actions or committed status. Browser cases use deferred requests and explicit synchronization. Desktop fixtures still run the production renderer, preload, Main and SQLite against disposable profiles. The desktop suite still records 105 baseline and eight large-count assertions. |

## Code structure and measurable effects

`inventory-page.tsx` went from 675 lines to 231. The route composes the editor, history, actions, permission-derived controls, diagnostics and recovery. `operation-editor.tsx` owns optimistic edit and save state. `operation-history.tsx` owns the filter and cursor state plus deep links. `operation-location-labels.ts` owns historical location hydration. `use-keyed-request.ts` factors request identity and invalidation out of the existing Inventory hook so Catalog can use the same pattern. Inventory's error mapping and access callbacks remain in its adapter.

- A document filter or cursor change issues one document list IPC call. Count paging issues one count list call and zero document and directory calls. Previously, both list calls ran for either input change. In the deferred browser case, editing the filter while a post was pending produced a refresh only for the current filter.
- The historical fixture switches between two deep links while their shared location lookup is pending. The new path issues one Warehouse get for that ID. Previously the detail switch disposed the old completion and issued another call. Missing and inactive locations retain their Arabic fallback or historical path.
- The 1,001-row editor retains the full count table and native selects. A quantity-only update reuses the count table, saved-line JSX and both option sets while updating the exact quantity preview. New counts and changed actuals still rebuild the affected content. Directory and label changes still invalidate their dependent views.
- Healthy document and count results stay available when an unrelated request fails. Each list retries independently. Completing a mutation after navigation leaves the current route in place. The editor stops sending remaining batches after it unmounts. Already committed batches and the normal partial-save recovery path keep their existing semantics.

The large-count comparison ran the same desktop harness and fresh disposable seed against the archived Stage 3 build and the Stage 4 build with the editor memoization. Each run stocked 1,001 count items. The editor also held 1,000 saved actuals and 1,002 eligible item options. Quantity input timings use the median of seven alternating values, measured from the input event through the updated exact preview and two animation frames. The other timings are single samples.

| 1,001-item desktop measurement | Stage 3 | Stage 4 |
| --- | ---: | ---: |
| Editor open through paint | 998.7 ms | 833.9 ms |
| Quantity input through paint, median | 50.9 ms | 33.1 ms |
| Longest renderer task during the workflow | 832 ms | 657 ms |
| Review through visible status | 221.1 ms | 193.7 ms |
| Confirmation through visible posted status | 899.3 ms | 1,006.3 ms |

The editor samples improved on this run. The final desktop rerun measured a 32.9 ms quantity input median, 1,107.8 ms editor open through paint, and 2,093 ms confirmation through posting. A full confirmation preview and synchronous Main work remain, and the end-to-end samples varied across disposable runs on this Windows host. [Matched Stage 3 sample](../out/phase-5-5-stage-4/desktop-large-count-before.log) · [Matched Stage 4 sample](../out/phase-5-5-stage-4/desktop-large-count-matched.log) · [Final desktop rerun](../out/phase-5-5-stage-4/desktop-large-count-ui-final.log)

## Preservation and regression coverage

- **Stage 1 correctness.** Existing cases cover 1,001-item counts, the 250-change schema cap, exact-location locks, Catalog definition guards, concurrent writers, stale versions, explicit zero, partial saves and recovery. The production large-count run exercises partial entry, Arabic incomplete-count and Catalog conflict feedback, stale reload, posting once with a linked adjustment and exact reconciliation.
- **Stage 2 performance.** The unchanged fixtures verify DB-01 indexed compensation access and the creation-date query shape, DB-02 transaction-scoped Warehouse definitions, DB-03 batched label and event reads, and CAT-02 joined variant unit and batched attribute hydration. The reference fixture counts are one Warehouse definition read for a four-line transfer command, five label reads for 1,001 distinct items, one lifecycle query per count detail, and 167 executed statements for the 80-variant Catalog detail.
- **Stage 3 architecture and authorization.** The boundary checker and its fixtures exercise layer direction and portable Shared imports. Inventory and Identity integration and IPC/preload cases cover named and legacy replay, permission combinations, error precedence and trusted sender enforcement. Renderer permissions are presentation controls. Main obtains the actor from the trusted session, and Application retains independent checks. The production Clerk workflow still sees draft actions and lacks post, reverse and count controls.
- **Database and contracts.** Fresh setup and populated v8 upgrades verify schema v9. The migration and normalized schema sources match their pre-Stage-4 SHA-256 hashes. The typed stock line, shared permission definitions, posting coordinator, atomic transaction, replay fingerprint, historical conversion snapshot, exact integer precision and append-only ledger remain at their existing application and storage boundaries. Tests exercised the existing route URLs, channel names and public payloads.

## Validation

| Command | Result |
| --- | --- |
| Set `WMS_INVENTORY_BENCHMARK=1`, then run `npm.cmd test -- --ci --json --outputFile=out/phase-5-5-stage-4/final-jest.json` | 650 passed across all 38 suites in 248.952 seconds, with zero failures or skips. The run included the benchmark, renderer, Warehouse, Catalog, Inventory, IPC and preload cases. |
| `node scripts/run-jest.cjs --runInBand --runTestsByPath src/renderer/inventory/inventory.test.ts` | The focused Chromium rerun passed all 16 cases present at that point. The full run included all 18 Chromium cases. |
| `npm.cmd run typecheck` and `npm.cmd run check:architecture` | Both TypeScript configurations and the architecture import check passed. The checked graph covered 157 modules. |
| `npm.cmd run build -- --outDir out/phase-5-5-stage-4/desktop/out` | Production Main, preload and renderer bundles built. |
| `node out/phase-5-5-stage-4/build-seed.cjs` | Compiled the seed module for disposable desktop QA. |
| `npm.cmd run test:desktop` | Fresh and restart passed, including hierarchy and stock operation persistence. |
| `npm.cmd run test:desktop -- --seeded-ui` | 14 fresh checks and two restart checks passed. |
| `npm.cmd run test:desktop -- --warehouses-ui` | 105 baseline checks passed. |
| `npm.cmd run test:desktop -- --large-count-ui` | All eight large-count checks passed. |
| `git -c core.safecrlf=false diff --check` | Passed. |

The audited baseline was 644 passing tests in 38 Jest suites. The focused Chromium suite initially passed 14 of 16 cases. The request test detected duplicate IPC during React Strict Mode's layout-effect replay, and the tree test detected an unstable tab stop. Request startup now runs in the passive effect with committed-view guards. Keyboard movement explicitly updates the tab stop. The 16-case focused rerun passed. Six cases were added in total, including the two subsequent cases for historical label deduplication and outbound work across logout/navigation. [Full Jest log](../out/phase-5-5-stage-4/final-jest.log) · [Focused Chromium log](../out/phase-5-5-stage-4/renderer.log)

The benchmark reused the 3,000-item, 2,406-location, 30,000-balance and 174,995-movement fixture. Median warehouse report, 50-row item history, exact reconciliation and one-line receipt post times were 45.65 ms, 16.50 ms, 84.28 ms and 4.47 ms in the final run. The receipt read Warehouse definitions once per post. Timing varies with host load. The Stage 2 query counts and query-plan assertions passed.

The first production build attempt hit the restricted Windows esbuild launcher. The permitted launcher built an isolated app under `out/phase-5-5-stage-4/desktop`. The first two UI runs then exposed smoke checks reading detached rows or proceeding before a row had returned following refresh. The tests now reacquire current rows and wait on enabled actions and committed states. The same scenarios and assertions ran on the successful desktop rerun. All smoke databases and profiles were disposable.

## Files and working-tree preservation

| Change | Files |
| --- | --- |
| Created | `docs/PHASE_5_5_STAGE_4_REPORT.md`, `src/renderer/shared/hooks/use-keyed-request.ts`, `src/renderer/inventory/operation-editor.tsx`, `src/renderer/inventory/operation-history.tsx`, `src/renderer/inventory/operation-location-labels.ts` |
| Modified · Catalog | `src/renderer/catalog/product-pages.tsx`, `reference-pages.tsx`, `operations-pages.tsx` |
| Modified · Operations | `src/renderer/inventory-page.tsx`, `src/renderer/inventory/operation-details.tsx`, `src/renderer/inventory/request.ts` |
| Modified · Accessibility | `src/renderer/ui/patterns.tsx`, `src/renderer/warehouses/location-explorer.tsx` |
| Modified · Verification | `src/renderer/inventory/inventory.browser.tsx`, `src/renderer/inventory/inventory.test.ts`, `scripts/smoke-warehouse-ui.cjs` |
| Removed | None |

The actual starting tree contained 101 modified or untracked entries. All remain present. SHA-256 comparison verified 96 byte-identical originals. Five overlapping originals were reviewed against their starting contents. The route preserves the previous flags, commands and recovery entry points through the extracted editor/history code. The previously untracked details module keeps its table, historical links and formatting and adds memoization to `CountQuantities`. The browser and desktop overlaps retain the prior Stage 1–3 scenarios. The tracked overlaps were reconstructed from the index and captured starting diff for a Stage 4-only review. Reconstructing the original operations details module also matched its starting SHA-256. Builds and evidence are under ignored `out/phase-5-5-stage-4`. The saved index diff hash matched the final index diff hash. [Overlap review](../out/phase-5-5-stage-4/overlap-review.diff)

## Remaining technical debt

| Finding or limit | Status and dependency |
| --- | --- |
| UI-04 | Deferred pending a compatible way to advertise the existing `manage-users` grant. The signed-in visibility behavior and authoritative checks retain their existing contracts. |
| UI-05 | Automated keyboard and DOM acceptance passed. Windows Narrator was present on the host, and the available test harness could verify Chromium focus and ARIA state. Interactive screen reader output and behavior remain unverified. Lazy child loading exposes definitive branch state after the first child discovery. |
| CAT-03 | Deferred pending a lifecycle policy for empty variant-bearing parents, including existing rows, SKU ownership and stock history. Stage 3 characterization retained. |
| CAT-04 | Deferred pending a persisted-signature encoding and compatibility decision. Stage 3 collision and unchanged-storage characterization retained. |
| Catalog input policy | Deferred pending decisions about legacy boolean coercion and nested-array bounds. |
| UI-03 and DB-04 | Count review and posting remain synchronous. Desktop workload coverage reaches 1,001 rows. The full count detail and selects still materialize their rows and options when first opened. Larger UI workloads and installed-Windows acceptance remain open. |
| TEST-01 | The affected Stage 4 paths now use current rows and explicit readiness. Remaining legacy smoke helpers and selectors stay in the cross-stage test debt register. |

The approved **Stage 5** scope is **Harden recovery and validate remaining performance/security risks**. The audit assigns SEC-01, SEC-02, SEC-03, REC-01, DB-04 and the remaining applicable TEST-01 work. It calls for targeted credential admission and defensive parsing, filesystem boundary and backup outcome handling, and file-backed database, media and reconciliation measurements before deciding on worker or diagnostics changes. Installed Windows path and restore acceptance uses disposable data and existing backup formats. [Approved Stage 5 scope](PRE_PHASE_6_REFACTORING_AUDIT.md#incremental-implementation-roadmap)
