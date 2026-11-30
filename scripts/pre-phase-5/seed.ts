import { lstatSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { closeDatabase, initializeDatabase } from "../../electron/main/database";
import { CURRENT_SCHEMA_VERSION, verifyDatabase } from "../../electron/main/database/migrations";
import { createSqliteCatalog } from "../../src/core/catalog/infrastructure/create-sqlite-catalog";
import { FileImageStorage } from "../../src/core/catalog/infrastructure/file-image-storage";
import { createStockCatalog } from "../../src/core/catalog/infrastructure/stock-catalog";
import { createSqliteIdentity } from "../../src/core/identity/infrastructure/create-sqlite-identity";
import { createSqliteLocationUsage } from "../../src/core/inventory/infrastructure/sqlite-location-usage";
import { createInventory } from "../../src/core/inventory/infrastructure/sqlite-inventory";
import { createInventoryWarehouseGateway } from "../../src/core/warehouses/infrastructure/create-inventory-gateway";
import { createSqliteWarehouses } from "../../src/core/warehouses/infrastructure/create-sqlite-warehouses";
import type { BarcodeDraft } from "../../src/shared/catalog/types";
import { brands, categories, families, groups, units, type Packs } from "./catalog";
import { branches, company, sites, type SiteCode } from "./facilities";
import { seedStock, type OpeningItem } from "./stock";

export const seedAccounts = {
  admin: { name: "demo-admin", password: "demo-admin-local-2026" },
  clerk: { name: "demo-clerk", password: "demo-clerk-local-2026" },
  supervisor: { name: "demo-supervisor", password: "demo-supervisor-local-2026" },
};
const demo = "warehouse-wms-arabic-factory-v1";
const windowId = 1;

function barcodeGenerator() {
  let sequence = 0;
  return () => {
    // EAN-13 with the in-store prefix and a valid check digit.
    const digits = "290" + String(++sequence).padStart(9, "0");
    const sum = Array.from(digits, (digit, index) => Number(digit) * (index % 2 ? 3 : 1))
      .reduce((total, digit) => total + digit, 0);
    return digits + ((10 - (sum % 10)) % 10);
  };
}

function seedDefinitions(db: Database.Database, directory: string, identity: ReturnType<typeof createSqliteIdentity>) {
  const catalog = createSqliteCatalog(db, new FileImageStorage(join(directory, "media")));
  const usage = createSqliteLocationUsage(db);
  const actor = identity.actor(windowId);
  const warehouses = createSqliteWarehouses(db, {
    usage,
    access: { currentActor: () => actor, authorize: identity.authorize },
  });
  const inventory = createInventory(db, identity.authorize, createStockCatalog(db),
    createInventoryWarehouseGateway(db, identity.authorize, usage),
    () => { throw new Error("The seed does not perform stock repairs"); },
  );
  const nextBarcode = barcodeGenerator();

  catalog.runMutation(() => {
    const unitIds = Object.fromEntries(Object.entries(units).map(([code, unit]) => [code, catalog.createUnit(unit).id]));
    const brandIds = Object.fromEntries(Object.entries(brands).map(([code, name]) => [code, catalog.createBrand({ code, name }).id]));
    const categoryIds = new Map<string, string>();
    for (const [code, name, parent] of categories) {
      const parentId = parent ? categoryIds.get(parent) : undefined;
      if (parent && !parentId) throw new Error(`Unknown parent category: ${parent}`);
      categoryIds.set(code, catalog.createCategory({ code, name, parentId }).id);
    }

    const branchIds = Object.fromEntries(Object.entries(branches).map(([code, branch]) =>
      [code, warehouses.createBranch({ ...branch, code: `BR-${code}` }).id],
    ));
    const bins = {} as Record<SiteCode, Map<string, string[]>>;
    for (const code of Object.keys(sites) as SiteCode[]) {
      const { branch, name, description, zones } = sites[code];
      const warehouse = warehouses.createWarehouse({ code: `WH-${code}`, branchId: branchIds[branch], name, description });
      const location = (locCode: string, locName: string, locationType: "zone" | "shelf" | "bin", parentId?: string) =>
        warehouses.createLocation({
          warehouseId: warehouse.id, code: locCode, name: locName, locationType,
          parentId, isStockable: locationType === "bin",
        });
      const siteBins = new Map<string, string[]>();
      for (const zone of zones) {
        const area = location(zone.code, zone.name, "zone");
        const parent = zone.shelf ? location(`${zone.code}-S01`, zone.shelf, "shelf", area.id) : area;
        siteBins.set(zone.code, (zone.bins ?? []).map((bin, index) =>
          location(`${zone.code}-B0${index + 1}`, bin, "bin", parent.id).id,
        ));
      }
      if (code === "RM") {
        const retired = location("OLD-B01", "موقع تخزين قديم خارج الخدمة", "bin");
        warehouses.setLocationStatus(retired.id, "inactive", retired.version);
      }
      bins[code] = siteBins;
    }

    const opening: OpeningItem[] = [];
    const packagingFor = (packs: Packs) => Object.entries(packs).map(([unit, conversionFactor]) =>
      ({ unitId: unitIds[unit], conversionFactor }),
    );
    function barcodesFor(packaging: ReturnType<typeof packagingFor>): BarcodeDraft[] {
      const result: BarcodeDraft[] = [{ code: nextBarcode() }];
      if (packaging.length) result.push({ code: nextBarcode(), packagingUnitId: packaging[0].unitId });
      return result;
    }

    for (const { site, zone, category, products } of groups) {
      for (const [sku, name, description, base, onHand, brand, packs, noBarcode, inactive] of products) {
        const packaging = packagingFor(packs ?? (base === "KG" ? { G: "0.001", TON: "1000" } : {}));
        const details = catalog.createProduct({
          sku, name, description, categoryId: categoryIds.get(category)!, brandId: brand ? brandIds[brand] : null,
          baseUnitId: unitIds[base], productType: "simple", allowDecimalQuantity: units[base].dimension !== "count",
          packaging, barcodes: noBarcode ? [] : barcodesFor(packaging),
        });
        if (inactive) catalog.deactivateProduct(details.product.id);
        if (onHand !== null) opening.push({ sku, item: `p:${details.product.id}`, site, zone, onHand, packaging: details.packaging });
      }
    }

    for (const family of families) {
      const { sku, name, description, category, zone, base, sizes } = family;
      const variants = sizes.map(([suffix, weight, unit, packs]) => {
        const packaging = packagingFor(packs);
        return {
          sku: `${sku}-${suffix}`, name: `${family.variantName} - ${weight}`,
          baseUnitId: unitIds[unit], attributes: [{ name: "الوزن الصافي", value: weight }],
          packaging, barcodes: barcodesFor(packaging),
        };
      });
      const details = catalog.createProduct({
        sku, name, description, categoryId: categoryIds.get(category)!, brandId: brandIds.NILE,
        baseUnitId: unitIds[base], productType: "with_variants", allowDecimalQuantity: false, variants,
      });
      for (const [suffix, , , , onHand] of sizes) {
        const variant = details.variants.find(entry => entry.sku === `${sku}-${suffix}`)!;
        opening.push({ sku: variant.sku, item: `v:${variant.id}`, site: "FG", zone, onHand, packaging: variant.packaging });
      }
    }
    catalog.deactivateCategory(categoryIds.get("RETIRED")!);
    seedStock(opening, bins, unitIds, command => inventory(actor, command));

    const metadata = db.prepare("INSERT INTO app_metadata(key,value) VALUES (?,?)");
    metadata.run("development_seed", demo);
    metadata.run("development_demo_company", JSON.stringify(company));
  });
}

export async function seedProfile(directory: string) {
  if (lstatSync(join(directory, "warehouse.sqlite"), { throwIfNoEntry: false })) {
    throw new Error("The seed requires a fresh database");
  }
  const db = initializeDatabase(directory);
  try {
    const identity = createSqliteIdentity(db);
    const { admin, clerk, supervisor } = seedAccounts;
    await identity.login(windowId, admin.name, admin.password, true);
    await identity.addOperator(windowId, clerk.name, clerk.password, ["clerk"]);
    await identity.addOperator(windowId, supervisor.name, supervisor.password, ["supervisor"]);
    seedDefinitions(db, directory, identity);
    if (db.pragma("foreign_keys", { simple: true }) !== 1 || verifyDatabase(db) !== CURRENT_SCHEMA_VERSION) {
      throw new Error("Seed database failed integrity validation");
    }
    const tables = [
      "categories", "brands", "units", "products", "product_variants", "product_packaging_units",
      "product_variant_packaging_units", "barcodes", "branches", "warehouses", "locations",
      "operators", "balances", "documents", "movements",
    ];
    return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()]));
  } finally {
    closeDatabase();
  }
}
