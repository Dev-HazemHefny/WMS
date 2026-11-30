import Database from "better-sqlite3";
import { runMigrations } from "../../../../electron/main/database/migrations";
import { createSqliteCatalog } from "./create-sqlite-catalog";

describe("catalog database migrations", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db);
  });

  afterEach(() => {
    if (db) db.close();
  });

  it("adds a constrained unit dimension while preserving the legacy default", () => {
    const columns = db.pragma("table_info(units)") as Array<{ name: string }>;
    expect(columns.some((column) => column.name === "dimension")).toBe(true);

    db.prepare(`INSERT INTO units
      (id, name, symbol, description, status, created_at, updated_at)
      VALUES ('unit-1', 'قطعة', 'ق', NULL, 'active', '2026-01-01', '2026-01-01')`).run();

    expect(db.prepare("SELECT dimension FROM units WHERE id = 'unit-1'").get()).toEqual({ dimension: "other" });
    expect(() => db.prepare(`INSERT INTO units
      (id, name, symbol, dimension, status, created_at, updated_at)
      VALUES ('unit-2', 'وزن', 'و', 'weight', 'active', '2026-01-01', '2026-01-01')`).run()).toThrow();
  });

  it("enforces compatible packaging units and persists barcode links", () => {
    let nextId = 0;
    const catalog = createSqliteCatalog(
      db,
      { save: () => "image", read: () => null, remove: () => undefined },
      { nowIso: () => "2026-01-01T00:00:00.000Z" },
      { next: () => `id-${++nextId}` }
    );
    const category = catalog.createCategory({ name: "عام", code: "GENERAL" });
    const piece = catalog.createUnit({ name: "قطعة", symbol: "ق", dimension: "count" });
    const pack = catalog.createUnit({ name: "عبوة", symbol: "ع", dimension: "count" });
    const kilogram = catalog.createUnit({ name: "كيلوجرام", symbol: "كجم", dimension: "mass" });
    const created = catalog.createProduct({
      name: "منتج تجريبي",
      sku: "ITEM-1",
      categoryId: category.id,
      baseUnitId: piece.id,
      productType: "simple",
      allowDecimalQuantity: false
    });

    expect(() => catalog.updateUnit(piece.id, {
      name: piece.name,
      symbol: piece.symbol,
      dimension: "mass"
    })).toThrow("لا يمكن تغيير نوع وحدة مرتبطة بأصناف أو وحدات تعبئة");
    expect(() => catalog.createProduct({
      name: "صنف بمتغيرات",
      sku: "ITEM-V",
      categoryId: category.id,
      baseUnitId: piece.id,
      productType: "with_variants",
      allowDecimalQuantity: false
    })).toThrow("يجب إضافة متغير واحد على الأقل لهذا النوع من الأصناف");

    expect(() => catalog.addPackaging({
      ownerType: "product",
      ownerId: created.product.id,
      unitId: kilogram.id,
      conversionFactor: "1"
    })).toThrow("يجب أن تكون وحدة التعبئة من نفس نوع وحدة القياس الأساسية");

    const packaging = catalog.addPackaging({
      ownerType: "product",
      ownerId: created.product.id,
      unitId: pack.id,
      conversionFactor: "6"
    });
    catalog.addBarcode({
      code: "123456789",
      productId: created.product.id,
      packagingUnitId: packaging.id
    });
    const match = catalog.findProductByBarcode("123456789");

    expect(match.product.product.id).toBe(created.product.id);
    expect(match.barcode.packagingLabel).toContain("عبوة");
  });

  it("creates variants, variant packaging and variant barcodes through the split services", () => {
    let nextId = 0;
    const catalog = createSqliteCatalog(
      db,
      { save: () => "image", read: () => null, remove: () => undefined },
      { nowIso: () => "2026-01-01T00:00:00.000Z" },
      { next: () => `id-${++nextId}` }
    );
    const category = catalog.createCategory({ name: "ملابس", code: "CLOTHES" });
    const piece = catalog.createUnit({ name: "قطعة", symbol: "ق", dimension: "count" });
    const pack = catalog.createUnit({ name: "عبوة", symbol: "ع", dimension: "count" });

    const created = catalog.createProduct({
      name: "قميص",
      sku: "SHIRT",
      categoryId: category.id,
      baseUnitId: piece.id,
      productType: "with_variants",
      allowDecimalQuantity: false,
      variants: [
        {
          name: "أحمر M",
          sku: "SHIRT-RED-M",
          attributes: [{ name: "اللون", value: "أحمر" }, { name: "المقاس", value: "M" }],
          packaging: [{ unitId: pack.id, conversionFactor: "6" }],
          barcodes: [{ code: "111", packagingUnitId: pack.id }]
        },
        {
          name: "أزرق L",
          sku: "SHIRT-BLUE-L",
          attributes: [{ name: "اللون", value: "أزرق" }, { name: "المقاس", value: "L" }]
        }
      ]
    });

    expect(created.variants).toHaveLength(2);
    expect(created.variants[0].packaging[0].factorLabel).toBe("6");
    expect(created.barcodes).toHaveLength(1);
    expect(created.barcodes[0].variantName).toBe("أحمر M");

    const match = catalog.findProductByBarcode("111");
    expect(match.product.product.id).toBe(created.product.id);
    expect(match.barcode.variantName).toBe("أحمر M");

    const label = catalog.prepareBarcodeLabel("111");
    expect(label.variantName).toBe("أحمر M");
    expect(label.unitLabel).toContain("عبوة");
  });

  it("preserves packaging validation precedence and permits keeping the same unit on update", () => {
    const catalog = createSqliteCatalog(db, { save: () => "", read: () => null, remove: () => undefined });
    const category = catalog.createCategory({ name: "Category", code: "GENERAL" });
    const base = catalog.createUnit({ name: "Piece", symbol: "pc", dimension: "count" });
    const box = catalog.createUnit({ name: "Box", symbol: "box", dimension: "count" });
    const bag = catalog.createUnit({ name: "Bag", symbol: "bag", dimension: "count" });
    const mass = catalog.createUnit({ name: "Gram", symbol: "g", dimension: "mass" });
    const { product } = catalog.createProduct({
      name: "Packed item", sku: "PACKED", categoryId: category.id, baseUnitId: base.id,
      productType: "simple", allowDecimalQuantity: false,
    });
    const add = (unitId: string, conversionFactor: string) =>
      catalog.addPackaging({ ownerType: "product", ownerId: product.id, unitId, conversionFactor });
    const pack = add(box.id, "6");
    add(bag.id, "4");
    const update = (unitId: string, conversionFactor: string) =>
      catalog.updatePackaging({ id: pack.id, unitId, conversionFactor });

    for (const [unitId, failure] of [
      [mass.id, "UNIT_DIMENSION_MISMATCH"], [base.id, "PACKAGING_BASE_UNIT"], [bag.id, "DUPLICATE_PACKAGING"],
    ]) {
      expect(() => add(unitId, "invalid")).toThrow(expect.objectContaining({ code: failure }));
      expect(() => update(unitId, "invalid")).toThrow(expect.objectContaining({ code: failure }));
    }
    expect(() => update(box.id, "1.5")).toThrow(expect.objectContaining({ code: "FRACTIONAL_FACTOR" }));
    expect(catalog.getProduct(product.id).packaging).toContainEqual(expect.objectContaining({ id: pack.id, numerator: 6 }));
    expect(update(box.id, "8")).toMatchObject({ id: pack.id, unitId: box.id, numerator: 8 });
  });

  it("characterizes variant-bearing parents created through type transition and last-variant deletion", () => {
    const catalog = createSqliteCatalog(db, { save: () => "", read: () => null, remove: () => undefined });
    const category = catalog.createCategory({ name: "Category", code: "GENERAL" });
    const base = catalog.createUnit({ name: "Piece", symbol: "pc", dimension: "count" });
    const input = {
      name: "Variant parent", sku: "PARENT", categoryId: category.id, baseUnitId: base.id,
      productType: "with_variants", allowDecimalQuantity: false,
    } as const;
    expect(() => catalog.createProduct(input)).toThrow(expect.objectContaining({ code: "VARIANTS_REQUIRED" }));
    const { product } = catalog.createProduct({ ...input, productType: "simple" });
    expect(catalog.updateProduct(product.id, input)).toMatchObject({ product: { productType: "with_variants" }, variants: [] });
    const variant = catalog.createVariant({
      productId: product.id, name: "Red", sku: "RED", attributes: [{ name: "Color", value: "Red" }],
    });
    catalog.deleteVariant({ id: variant.id });
    expect(catalog.getProduct(product.id)).toMatchObject({ product: { productType: "with_variants" }, variants: [] });
    expect(db.prepare("SELECT id FROM stock_items").all()).toEqual([]);
  });

  it("characterizes create and update collisions in persisted variant attribute signatures", () => {
    const catalog = createSqliteCatalog(db, { save: () => "", read: () => null, remove: () => undefined });
    const category = catalog.createCategory({ name: "Category", code: "GENERAL" });
    const base = catalog.createUnit({ name: "Piece", symbol: "pc", dimension: "count" });
    const first = { name: "First", sku: "FIRST", attributes: [{ name: "A", value: "B=C" }] };
    const { product } = catalog.createProduct({
      name: "Variant parent", sku: "PARENT", categoryId: category.id, baseUnitId: base.id,
      productType: "with_variants", allowDecimalQuantity: false, variants: [first],
    });
    const second = { name: "Second", sku: "SECOND", attributes: [{ name: "A=B", value: "C" }] };
    expect(() => catalog.createVariant({ ...second, productId: product.id }))
      .toThrow(expect.objectContaining({ code: "DUPLICATE_VARIANT" }));
    const variant = catalog.createVariant({ ...second, productId: product.id, attributes: [{ name: "Size", value: "S" }] });
    expect(() => catalog.updateVariant({ ...second, id: variant.id, baseUnitId: base.id }))
      .toThrow(expect.objectContaining({ code: "DUPLICATE_VARIANT" }));
    expect(db.prepare("SELECT attributes_signature signature FROM product_variants ORDER BY sku").all())
      .toEqual([{ signature: "a=b=c" }, { signature: "size=s" }]);
    expect(catalog.getVariant(variant.id).attributes).toMatchObject([{ name: "Size", value: "S" }]);
  });

  it("rejects legacy units defaulted to 'other' from packaging conversions (H-01)", () => {
    let nextId = 0;
    const catalog = createSqliteCatalog(
      db,
      { save: () => "image", read: () => null, remove: () => undefined },
      { nowIso: () => "2026-01-01T00:00:00.000Z" },
      { next: () => `id-${++nextId}` }
    );
    const category = catalog.createCategory({ name: "عام", code: "GENERAL" });

    // Simulate a unit that predated migration 5: inserted without a dimension,
    // so the column default assigns it 'other' (an unverifiable dimension).
    db.prepare(`INSERT INTO units
      (id, name, symbol, description, status, created_at, updated_at)
      VALUES ('legacy-base', 'وحدة قديمة', 'قديم', NULL, 'active', '2026-01-01', '2026-01-01')`).run();
    // A second legacy unit, also defaulted to 'other'.
    db.prepare(`INSERT INTO units
      (id, name, symbol, description, status, created_at, updated_at)
      VALUES ('legacy-pack', 'تعبئة قديمة', 'تعب', NULL, 'active', '2026-01-01', '2026-01-01')`).run();

    expect(db.prepare("SELECT dimension FROM units WHERE id = 'legacy-base'").get()).toEqual({ dimension: "other" });

    const created = catalog.createProduct({
      name: "صنف قديم",
      sku: "ITEM-LEGACY",
      categoryId: category.id,
      baseUnitId: "legacy-base",
      productType: "simple",
      allowDecimalQuantity: false
    });

    // H-01: two units that are both 'other' must NOT be treated as compatible.
    expect(() => catalog.addPackaging({
      ownerType: "product",
      ownerId: created.product.id,
      unitId: "legacy-pack",
      conversionFactor: "1"
    })).toThrow("لا يمكن إنشاء تحويل مع وحدة قياس من نوع «أخرى»");

    // A legacy 'other' base unit must also be rejected against a real dimension.
    const countUnit = catalog.createUnit({ name: "قطعة", symbol: "ق", dimension: "count" });
    expect(() => catalog.addPackaging({
      ownerType: "product",
      ownerId: created.product.id,
      unitId: countUnit.id,
      conversionFactor: "1"
    })).toThrow("لا يمكن إنشاء تحويل مع وحدة قياس من نوع «أخرى»");

    // The legacy unit's id and the product relationship are untouched.
    const baseRow = db.prepare("SELECT id, dimension FROM units WHERE id = 'legacy-base'").get();
    expect(baseRow).toEqual({ id: "legacy-base", dimension: "other" });
    expect(db.prepare("SELECT base_unit_id FROM products WHERE id = ?").get(created.product.id)).toEqual({ base_unit_id: "legacy-base" });
  });
});
