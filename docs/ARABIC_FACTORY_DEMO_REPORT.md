# Arabic food factory demo

Validation date 24 November 2026, Africa/Cairo.

## Launch and sign in

Run this command from the repository root.

```powershell
npm.cmd run db:seed:open
```

Sign in as `demo-admin` with the password `demo-admin-local-2026`. This is the local development demo account. The clerk and supervisor demo accounts are also available for permission checks. To prepare the profile without opening Electron, run `npm.cmd run db:seed`.

The command creates the Arabic dataset once in `.wms-dev/arabic-factory-demo/` and opens Electron with that directory as its application data path. The previous generic demo remains in `.wms-dev/pre-phase-5/`. Normal application startup still uses Electron’s standard data directory, and seeding is an explicit development command.

## Business scenario

**مصنع النيل للصناعات الغذائية** is a fictional food factory headquartered in بني سويف، مصر. It handles rice, pasta, flour, sugar, pulses and other dry food, under the main brand **النيل** and five additional fictional brands. The Beni Suef plant has separate warehouses for raw ingredients, packaged food, packaging and operating supplies. The Cairo and Alexandria branches hold finished goods for regional distribution.

The existing single-company model represents the factory through its branch and warehouse relationships. The company profile is recorded in demo metadata, and the factory name also appears in the main branch description.

| Branch | Warehouse | Code | Locations | Balance rows |
| --- | --- | --- | ---: | ---: |
| الفرع الرئيسي - مصنع بني سويف | مخزن المواد الخام | WH-RM | 20 | 17 |
| الفرع الرئيسي - مصنع بني سويف | مخزن المنتجات تامة الصنع | WH-FG | 16 | 44 |
| الفرع الرئيسي - مصنع بني سويف | مخزن مواد التعبئة والتغليف | WH-PKG | 14 | 16 |
| الفرع الرئيسي - مصنع بني سويف | مخزن مستلزمات التشغيل | WH-SUP | 9 | 10 |
| فرع توزيع القاهرة | مخزن توزيع القاهرة | WH-CAI | 15 | 42 |
| فرع توزيع الإسكندرية | مخزن توزيع الإسكندرية | WH-ALX | 15 | 42 |
| **3 branches** | **6 warehouses** | | **89** | **171** |

| Records | Count | Coverage |
| --- | ---: | --- |
| Categories | 35 | Four roots, three levels and one inactive category |
| Brands | 6 | النيل، سنابل الخير، حبة وبركة، مكرونة الدار، مطاحن الوادي، غذاء الريف |
| Units | 13 | Count, mass, volume and length |
| Products | 75 | 71 simple products, four families and two inactive products |
| Variants | 14 | Four rice sizes, three spaghetti sizes, four flour sizes and three penne sizes |
| Packaging configurations | 131 | 107 simple product settings and 24 variant settings |
| Barcodes | 160 | Unique numeric EAN-13 values with valid check digits, including packaging-linked barcodes |
| Operators | 3 | Administrator, clerk and supervisor |
| Inventory balances | 171 | 170 positive balances and one stored zero from an actual issue |
| Posted stock documents | 20 | 13 receipts and 7 issues |
| Stock movements | 200 | Base-unit ledger entries linked to posted documents |

The hierarchy includes receiving, quality inspection, dispatch and returns zones as well as shelves and stockable bins. The 89 locations include six protected defaults and an inactive former raw-materials bin. Products include branded finished goods, unbranded raw materials and supplies, and items without barcodes.

## Inventory examples

| SKU | Display name | Warehouse | Closing quantity |
| --- | --- | --- | ---: |
| `RICE-WHT-001` | أرز أبيض خام | WH-RM | 18,500 KG |
| `WHEAT-DURUM` | قمح صلب | WH-RM | 12,450.750 KG |
| `SEMOLINA-DURUM` | سميد القمح الصلب | WH-RM | 7,250.500 KG |
| `RICE-NILE-1K` | أرز النيل المصري - 1 كجم | WH-FG | 8,500 BAG |
| `RICE-NILE-5K` | أرز النيل المصري - 5 كجم | WH-FG | 2,200 BAG |
| `PASTA-SPAG-400G` | مكرونة إسباجتي - 400 جرام | WH-FG | 14,500 PKG |
| `FLOUR-NILE-25K` | دقيق النيل - 25 كجم | WH-FG | 920 SACK |
| `BAG-RICE-1K` | كيس تعبئة أرز 1 كجم | WH-PKG | 25,000 PCS |
| `CTN-PASTA` | كرتونة تعبئة مكرونة | WH-PKG | 3,200 PCS |
| `WRAP-STRETCH` | رول استرتش للتغليف | WH-PKG | 145 ROLL |
| `SANITIZER` | مطهر أسطح | WH-SUP | 85.750 L |

For detailed navigation, open **مخزن المواد الخام** → **منطقة تخزين الأرز الخام** → **رف تخزين رقم 01** → **موقع تخزين A-01-01**. The 1 kg Nile rice variant also has 1,700 bags in Cairo and 944 in Alexandria. Packaging example `LABEL-LOT` reached a stored zero after a normal issue. Finished product `PASTA-SHELL-400` has no balance because it has never been stocked. The conveyor belt spare `BELT` has three pieces.

Rice carton and pallet factors vary by bag size. A carton of 400 g Nile spaghetti contains 20 packages, and one package is the inventory base unit. The raw white rice receipt converts 18.5 tonnes to 18,500 kg. Raw materials use compatible mass units because the current conversion rules require matching dimensions, and the shared sack unit is a count unit. Finished flour uses sacks directly where appropriate.

## Stock posting and reconciliation

The seed uses existing Catalog, Warehouse, Identity and Inventory services. It posts opening and replenishment receipts before issuing stock through the authorized receipt and issue workflows. Scenarios include **استلام دفعة أرز أبيض خام**، **استلام منتجات تامة الصنع من قسم الإنتاج**، **صرف أرز خام إلى قسم الإنتاج**، **صرف مواد تعبئة لخط الإنتاج**، and **صرف منتجات تامة الصنع للتوزيع**. Branch stock uses independent receipts.

The current receipt and issue contract supports item, location, quantity and optional packaging. It has no document description, external reference, movement note or effective-date field. The workflow examples above describe the operations for the presenter. The persisted identifiers stay technical, and the posting audit records the seed date.

On the seeded profile, SQLite reported UTF-8 encoding, schema version 8 in application metadata, `integrity_check = ok`, enabled foreign keys and zero foreign-key violations. The Inventory reconciliation API returned zero discrepancies. An independent read-only SQL check matched all 171 balance rows against the 200 ledger movements and found zero negative running balances and zero movements without a posting receipt. Variant families hold stock only through their variant identities. Stockable active locations, exact fractional quantities and packaging factors are checked by automated tests.

## Automated validation

| Check | Result |
| --- | --- |
| Full Jest suite with the inventory benchmark enabled | 554 passed across 36 suites. Includes six focused demo tests. [Jest results](../.wms-dev/arabic-factory-final-jest.json) |
| Architecture and TypeScript | Import-boundary check passed for 138 modules and both TypeScript configurations passed. |
| Build and launch | Bundled Main, preload and renderer. The requested launch command seeded or reused the Arabic profile, then started Electron. |
| Existing desktop smoke | Fresh and restart checks passed. |
| Existing Warehouse and Inventory UI suite | All 89 checks passed. |
| Seeded Electron UI suite | Fresh and restart checks passed through real preload and Main IPC in a disposable profile. |
| Seed rerun and isolation | Both the Arabic profile and the legacy profile retained their original SHA-256 hashes across a seed rerun. Automated coverage also checks preservation and rejection of an unrelated profile marker. |

The seeded UI checks cover Arabic Catalog values and descriptions, brand and unit options, product and category-name search, hierarchical category filtering, SKU search, numeric barcode lookup and label preview. They cover product pagination and variant filtering, mixed-script table layout for a long Arabic name, Arabic editing and lifecycle actions, branch ownership and lazy location navigation. Inventory checks verify the overview, location and warehouse reports, item totals, history, consistency, and distinct zero and missing balances. A full Electron restart preserved the edited Arabic name and description, inactive state and seeded stock.

### Issues resolved during validation

- The original launcher assumed a seed had already been run. `db:seed:open` now prepares the Arabic profile automatically and reuses it on subsequent runs.
- The old seed used the legacy demo path. The Arabic dataset is published to a separate verified workspace location, preserving the existing profile and any changes in it.
- The Windows sandbox denied Electron and the bundler access to required parent paths. The seed, production bundle and Electron-dependent tests completed in the permitted execution context.
- The warehouse report shows a SKU in both its summary and location tables. The seeded UI test checks for the Arabic product and bin together in a location row.

### Manual acceptance

The Electron checks exercised the repository build at its automated viewport. Human inspection of glyph shaping and legibility at representative Windows display scales, installed-build acceptance, and physical barcode scanner and printer checks remain open. The current UI provides a printable text label preview. Inventory PDF and Excel export are unavailable in the current build.

The populated demo is ready for a guided desktop demonstration. The sample illustrates the existing warehouse, catalog and inventory workflows and keeps pre-Phase 5 validation in scope.
