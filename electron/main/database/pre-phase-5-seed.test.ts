import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import Database from "better-sqlite3";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedAccounts, seedProfile } from "../../../scripts/pre-phase-5/seed";
import { createSqliteCatalog } from "@core/catalog/infrastructure/create-sqlite-catalog";
import { FileImageStorage } from "@core/catalog/infrastructure/file-image-storage";
import { createSqliteIdentity } from "@core/identity/infrastructure/create-sqlite-identity";
import { CURRENT_SCHEMA_VERSION, verifyDatabase } from "./migrations";

describe("Arabic factory development fixture", () => {
  let directory: string;
  let db: Database.Database;
  let counts: Awaited<ReturnType<typeof seedProfile>>;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "wms-seed-test-"));
    counts = await seedProfile(directory);
    db = new Database(join(directory, "warehouse.sqlite"), { fileMustExist: true });
    db.pragma("foreign_keys = ON");
  });

  afterAll(() => {
    db?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("has the expected catalog, hierarchy and account coverage", async () => {
    expect(counts).toEqual({
      categories: 35, brands: 6, units: 13, products: 75, product_variants: 14,
      product_packaging_units: 107, product_variant_packaging_units: 24, barcodes: 160,
      branches: 3, warehouses: 6, locations: 89, operators: 3, balances: 171, documents: 20, movements: 200,
    });
    expect(verifyDatabase(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(db.prepare(`SELECT root.name FROM categories leaf JOIN categories parent ON parent.id=leaf.parent_id
      JOIN categories root ON root.id=parent.parent_id WHERE leaf.name='الأرز الخام'`).pluck().get()).toBe("المواد الخام");
    expect(db.prepare(`SELECT b.code branch, w.code warehouse, z.name zone, s.name shelf
      FROM locations l JOIN locations s ON s.id=l.parent_id JOIN locations z ON z.id=s.parent_id
      JOIN warehouses w ON w.id=l.warehouse JOIN branches b ON b.id=w.branch
      WHERE l.name='موقع تخزين A-01-02'`).all()).toEqual([
      { branch: "BR-BNS", warehouse: "WH-RM", zone: "منطقة تخزين الأرز الخام", shelf: "رف تخزين رقم 01" },
    ]);
    expect(db.prepare("SELECT count(*) FROM sku_registry").pluck().get()).toBe(89);
    expect(db.prepare("SELECT count(DISTINCT code) FROM barcodes").pluck().get()).toBe(160);
    expect(db.prepare("SELECT count(*) FROM products WHERE status='inactive'").pluck().get()).toBe(2);
    expect(db.prepare("SELECT count(*) FROM products WHERE brand_id IS NULL").pluck().get()).toBeGreaterThan(0);
    expect(db.prepare("SELECT count(*) FROM categories WHERE status='inactive'").pluck().get()).toBe(1);
    expect(db.prepare("SELECT count(*) FROM locations WHERE status='inactive'").pluck().get()).toBe(1);
    expect(db.prepare(`SELECT n.symbol base, u.symbol entered, k.conversion_numerator numerator, k.conversion_denominator denominator
      FROM products p JOIN units n ON n.id=p.base_unit_id JOIN product_packaging_units k ON p.id=k.product_id
      JOIN units u ON u.id=k.unit_id WHERE p.sku='RICE-WHT-001' ORDER BY u.symbol`).all()).toEqual([
      { base: "KG", entered: "G", numerator: 1, denominator: 1000 },
      { base: "KG", entered: "TON", numerator: 1000, denominator: 1 },
    ]);
    expect(db.prepare(`SELECT n.symbol base, u.symbol entered, k.conversion_numerator numerator, k.conversion_denominator denominator
      FROM product_variants v JOIN units n ON n.id=v.base_unit_id
      JOIN product_variant_packaging_units k ON v.id=k.variant_id JOIN units u ON u.id=k.unit_id
      WHERE v.sku='PASTA-SPAG-400G' ORDER BY u.symbol`).all()).toEqual([
      { base: "PKG", entered: "CTN", numerator: 20, denominator: 1 },
      { base: "PKG", entered: "PLT", numerator: 1000, denominator: 1 },
    ]);
    await createSqliteIdentity(db).login(1, seedAccounts.admin.name, seedAccounts.admin.password, false);

    const identity = createSqliteIdentity(db);
    await identity.login(1, seedAccounts.clerk.name, seedAccounts.clerk.password, false);
    expect(identity.capabilities(1)).toEqual({ authenticated: true, permissions: ["draft", "read"] });
    expect(() => identity.authorize(identity.actor(1), "post")).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    await identity.login(1, seedAccounts.supervisor.name, seedAccounts.supervisor.password, false);
    expect(() => identity.authorize(identity.actor(1), "post")).not.toThrow();
  });

  it("has exact, nonnegative and independently reconciled base quantities", () => {
    const quantity = db.prepare(`SELECT CAST(sum(b.qty) AS TEXT) FROM balances b JOIN stock_items i ON i.id=b.item
      LEFT JOIN products p ON p.id=i.product_id LEFT JOIN product_variants v ON v.id=i.variant_id
      JOIN locations l ON l.id=b.location JOIN warehouses w ON w.id=l.warehouse
      WHERE w.code=? AND coalesce(p.sku,v.sku)=?`).pluck();
    expect(quantity.get("WH-RM", "RICE-WHT-001")).toBe("18500000");
    expect(quantity.get("WH-RM", "WHEAT-DURUM")).toBe("12450750");
    expect(quantity.get("WH-RM", "SEMOLINA-DURUM")).toBe("7250500");
    expect(quantity.get("WH-PKG", "LABEL-LOT")).toBe("0");
    expect(quantity.get("WH-FG", "PASTA-SHELL-400")).toBeNull();
    expect(["1K", "5K", "10K", "25K"].map(size => quantity.get("WH-FG", `RICE-NILE-${size}`)))
      .toEqual(["8500000", "2200000", "820000", "570000"]);
    expect(quantity.get("WH-FG", "PASTA-SPAG-400G")).toBe("14500000");
    expect(quantity.get("WH-FG", "FLOUR-NILE-25K")).toBe("920000");
    expect(quantity.get("WH-SUP", "SANITIZER")).toBe("85750");
    expect(["WH-CAI", "WH-ALX"].map(site => quantity.get(site, "RICE-NILE-1K"))).toEqual(["1700000", "944000"]);
    expect(db.prepare(`SELECT count(DISTINCT b.item) FROM balances b
      JOIN stock_items i ON i.id=b.item WHERE i.variant_id IS NOT NULL`).pluck().get()).toBe(14);
    expect(db.prepare(`SELECT count(*) FROM balances b JOIN stock_items i ON i.id=b.item
      JOIN products p ON p.id=i.product_id WHERE p.product_type='with_variants'`).pluck().get()).toBe(0);
    expect(db.prepare(`SELECT kind, count(*) total FROM documents WHERE state='posted' GROUP BY kind ORDER BY kind`).all())
      .toEqual([{ kind: "issue", total: 7 }, { kind: "receipt", total: 13 }]);
    expect(db.prepare(`SELECT m.id FROM movements m LEFT JOIN documents d ON d.id=m.document
      WHERE d.id IS NULL OR d.state <> 'posted' OR (m.delta < 0) <> (d.kind='issue')`).all()).toEqual([]);
    expect(db.prepare(`WITH history AS (
      SELECT sum(delta) OVER (PARTITION BY item, location ORDER BY id) qty FROM movements
    ) SELECT qty FROM history WHERE qty < 0`).all()).toEqual([]);
    expect(db.prepare(`SELECT b.item, b.location FROM balances b JOIN locations l ON l.id=b.location
      JOIN warehouses w ON w.id=l.warehouse JOIN branches br ON br.id=w.branch
      WHERE b.qty < 0 OR typeof(b.qty) <> 'integer' OR l.is_stockable <> 1 OR l.status <> 'active'
      OR w.status <> 'active' OR br.status <> 'active'`).all()).toEqual([]);
    expect(db.prepare(`WITH ledger AS (SELECT item, location, sum(delta) qty FROM movements GROUP BY item, location)
      SELECT * FROM ledger FULL OUTER JOIN balances b USING(item, location) WHERE ledger.qty IS NOT b.qty`).all()).toEqual([]);
  });

  it("rejects an existing database before opening or changing it", async () => {
    const path = join(directory, "warehouse.sqlite");
    const before = readFileSync(path);
    await expect(seedProfile(directory)).rejects.toThrow("The seed requires a fresh database");
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("publishes only to the Arabic demo profile and preserves both profiles on rerun", async () => {
    // Exercise the actual launcher path and manifest logic under a disposable workspace.
    const scripts = join(directory, "scripts", "pre-phase-5");
    mkdirSync(scripts, { recursive: true });
    const modulePath = join(scripts, "profile.cjs");
    copyFileSync(join(__dirname, "../../../scripts/pre-phase-5/profile.cjs"), modulePath);
    const profiles = require(modulePath) as {
      profile: string;
      prepareProfile: (seed: typeof seedProfile) => Promise<{ existing: boolean }>;
    };
    const legacy = join(directory, ".wms-dev", "pre-phase-5");
    mkdirSync(legacy, { recursive: true });
    const legacyDb = join(legacy, "warehouse.sqlite");
    copyFileSync(join(directory, "warehouse.sqlite"), legacyDb);
    const legacyBytes = readFileSync(legacyDb);

    expect(await profiles.prepareProfile(seedProfile)).toMatchObject({ existing: false });
    expect(profiles.profile).toBe(join(directory, ".wms-dev", "arabic-factory-demo"));
    const demoDb = join(profiles.profile, "warehouse.sqlite");
    const demoBytes = readFileSync(demoDb);
    const unexpectedSeed = async () => { throw new Error("An existing profile was reseeded"); };
    expect(await profiles.prepareProfile(unexpectedSeed)).toMatchObject({ existing: true });
    expect(readFileSync(demoDb).equals(demoBytes)).toBe(true);
    expect(readFileSync(legacyDb).equals(legacyBytes)).toBe(true);

    writeFileSync(join(profiles.profile, "pre-phase-5-seed.json"), '{"dataset":"another-dataset"}');
    await expect(profiles.prepareProfile(unexpectedSeed)).rejects.toThrow("Unrecognized demo profile");
    expect(readFileSync(demoDb).equals(demoBytes)).toBe(true);
  });

  it("finds persisted Arabic product and category text after reopening SQLite", () => {
    const catalog = createSqliteCatalog(db, new FileImageStorage(join(directory, "media")));
    const page = { page: 1, pageSize: 20 };
    const rice = catalog.listProducts({ ...page, search: "أرز أبيض خام" }).items;
    expect(rice.map(row => row.sku)).toEqual(["RICE-WHT-001"]);
    expect(rice[0].categoryName).toBe("الأرز الخام");
    expect(rice[0].baseUnitName).toBe("كيلوجرام");
    expect(catalog.getProduct(rice[0].id).product.description).toBe("أرز مصري أبيض غير معبأ مخصص للفرز والتعبئة.");
    const ingredients = catalog.listProducts({ ...page, search: "الإضافات الغذائية" });
    expect(ingredients.items.map(item => item.sku).sort()).toEqual(["SALT-RAW", "STARCH-RAW", "SUGAR-RAW"]);
    expect(ingredients.total).toBe(3);
  });

  it("rejects a duplicate barcode on a new product and rolls back its SKU and packaging", () => {
    const catalog = createSqliteCatalog(db, new FileImageStorage(join(directory, "media")));
    const rice = catalog.getProduct(catalog.listProducts({ page: 1, pageSize: 20, search: "RICE-WHT-001" }).items[0].id);
    expect(() => catalog.createProduct({
      sku: "QA-DUPLICATE-BARCODE", name: "Duplicate barcode example", productType: "simple",
      categoryId: rice.product.categoryId, baseUnitId: rice.product.baseUnitId, allowDecimalQuantity: true,
      packaging: [{ unitId: rice.packaging[0].unitId, conversionFactor: "0.001" }],
      barcodes: [{ code: rice.barcodes[0].code }],
    })).toThrow(expect.objectContaining({ code: "DUPLICATE_BARCODE" }));
    expect(db.prepare("SELECT 1 FROM sku_registry WHERE sku='QA-DUPLICATE-BARCODE'").get()).toBeUndefined();
    expect(db.prepare("SELECT count(*) FROM products").pluck().get()).toBe(counts.products);
    expect(db.prepare("SELECT count(*) FROM product_packaging_units").pluck().get()).toBe(counts.product_packaging_units);
    expect(db.prepare("SELECT count(*) FROM barcodes").pluck().get()).toBe(counts.barcodes);
  });
});
