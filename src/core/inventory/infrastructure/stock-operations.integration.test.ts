import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations, verifyDatabase } from "../../../../electron/main/database/migrations";
import { createSqliteCatalog } from "../../catalog/infrastructure/create-sqlite-catalog";
import { createStockCatalog } from "../../catalog/infrastructure/stock-catalog";
import { createSqliteIdentity } from "../../identity/infrastructure/create-sqlite-identity";
import { createInventoryWarehouseGateway } from "../../warehouses/infrastructure/create-inventory-gateway";
import { createInventory } from "./sqlite-inventory";
import { createSqliteLocationUsage } from "./sqlite-location-usage";
import type { PostingCommand } from "../application/stock-posting";
import type { StockDocumentLine } from "../domain/StockDocument";
import { COUNT_ACTUALS_BATCH_LIMIT, operationSchemas } from "../../../shared/inventory/operation-schemas";
import type { CountActualChange } from "../../../shared/inventory/operations";
import { commands } from "../../../shared/ipc/stock";
import { createSqliteCatalogCountUsage } from "./sqlite-catalog-count-usage";

const tables = [
  "documents", "document_lines", "movements", "balances", "count_sessions",
  "count_lines", "count_expected", "reviewed_counts", "count_locks", "audit", "receipts",
];
let root: string, file: string, db: Database.Database, actor: string;
let inventory: ReturnType<typeof createInventory>, operations: typeof inventory.stockOperations;
let first: string, second: string, a: string, b: string, packaging: string;
let catalog: ReturnType<typeof createSqliteCatalog>, category: string, unit: string, pack: string;
let trace: string[] | undefined;

function connect(fresh = false) {
  db = new Database(file, { verbose: sql => trace?.push(String(sql)) });
  db.pragma("foreign_keys=ON");
  if (fresh) {
    db.pragma("journal_mode=WAL");
    runMigrations(db);
  }
  const { authorize } = createSqliteIdentity(db);
  inventory = createInventory(db, authorize, createStockCatalog(db),
    createInventoryWarehouseGateway(db, authorize, createSqliteLocationUsage(db)), jest.fn());
  operations = inventory.stockOperations;
  catalog = createSqliteCatalog(db, { save: () => "", read: () => null, remove: () => {} },
    undefined, undefined, createSqliteCatalogCountUsage(db));
}

const run = (command: PostingCommand) => operations.execute(actor, command);
const post = (document: string, version = 1, command = "post/" + document) => run({ op: "post", document, version, command });
const reverse = (document: string, command = "reverse/" + document) => run({ op: "reverse", document, command });
const line = (quantity: string, item = first, location = a) => ({ item, location, quantity });
const draft = (lines: StockDocumentLine[], reason = "Stock correction") => run({ op: "draft", kind: "adjustment", reason, lines }).id;
const increase = (quantity: string, item = first, location = a) => ({ ...line(quantity, item, location), adjustment: "INCREASE" as const });
function receipt(quantity: string, item = first, location = a) {
  const { id } = run({ op: "draft", kind: "receipt", lines: [line(quantity, item, location)] });
  post(id);
  return id;
}
const count = (location = a) => run({ op: "count", location }).id;
function editCount(document: string, lines: StockDocumentLine[]) { run({ op: "edit", document, version: 1, lines }); }
function review(document: string, version = 2) { run({ op: "review", document, version }); }
const detail = (id: string) => operations.getDocument(actor, id)!;
const countDetail = (id: string) => operations.getCountSession(actor, id)!;
const state = () => Object.fromEntries(tables.map(table => [table,
  db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).safeIntegers().all()]));

function rejects(work: () => unknown, code: string) {
  const before = state();
  expect(work).toThrow(expect.objectContaining({ code }));
  expect(state()).toEqual(before);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "wms-stock-operations-"));
  file = join(root, "disposable.sqlite");
  connect(true);
  const identity = createSqliteIdentity(db);
  await identity.login(1, "admin", "disposable test password", true);
  actor = identity.actor(1);
  category = catalog.createCategory({ name: "Parts", code: "PART" }).id;
  unit = catalog.createUnit({ name: "Piece", symbol: "pc", dimension: "count" }).id;
  pack = catalog.createUnit({ name: "Pack", symbol: "pk", dimension: "count" }).id;
  const product = catalog.createProduct({
    name: "First", sku: "FIRST", categoryId: category, baseUnitId: unit, productType: "simple", allowDecimalQuantity: true,
  }).product;
  first = "p:" + product.id;
  second = "p:" + catalog.createProduct({
    name: "Second", sku: "SECOND", categoryId: category, baseUnitId: unit, productType: "simple", allowDecimalQuantity: false,
  }).product.id;
  packaging = catalog.addPackaging({
    ownerType: "product", ownerId: product.id, unitId: pack, conversionFactor: "2.5",
  }).id;
  const branch = inventory(actor, { op: "branch", name: "Branch" }).id!;
  const warehouse = inventory(actor, { op: "warehouse", name: "Warehouse", branch }).id!;
  a = String(inventory(actor, { op: "places" }).rows![0].id);
  b = inventory(actor, { op: "location", name: "Other", warehouse }).id!;
});

function stockLines(size: number) {
  const lines = catalog.runMutation(() => Array.from({ length: size }, (_, i) => {
    const sku = "COUNT-" + i;
    const { product } = catalog.createProduct({
      name: sku, sku, categoryId: category, baseUnitId: unit, productType: "simple", allowDecimalQuantity: false,
    });
    return line("1", "p:" + product.id);
  }));
  const { id } = run({ op: "draft", kind: "receipt", lines });
  post(id);
  return lines;
}

it("characterizes the 1,001-line replacement limit on both IPC contracts", () => {
  const lines = stockLines(1001);
  const session = count();
  expect(countDetail(session).lines).toHaveLength(1001);
  const named = (size: number) => operationSchemas.updateCountActuals.safeParse({
    session, version: 1, location: a, actuals: lines.slice(0, size).map(({ item, quantity }) => ({ item, quantity })),
  }).success;
  const legacy = (size: number) => commands.safeParse({
    op: "edit", document: session, version: 1, lines: lines.slice(0, size),
  }).success;
  for (const size of [999, 1000]) {
    expect(named(size)).toBe(true);
    expect(legacy(size)).toBe(true);
  }
  expect(named(1001)).toBe(false);
  expect(legacy(1001)).toBe(false);
  editCount(session, lines.slice(0, 1000));
  rejects(() => review(session), "INCOMPLETE_COUNT");
  expect(state().count_locks).toEqual([{ document: session, location: a }]);
});

const saveBatch = (session: string, version: number, changes: CountActualChange[]) =>
  operations.saveCountActualsBatch(actor, { session, version, changes });

it("guards expected items and recovers an existing invalid session by authorized reactivation", () => {
  receipt("1");
  const session = count();
  const product = first.slice(2);
  rejects(() => catalog.deactivateProduct(product), "CATALOG_IN_ACTIVE_COUNT");
  // Simulate a count left behind by an older build that allowed deactivation.
  db.prepare("UPDATE products SET status='inactive' WHERE id=?").run(product);
  rejects(() => saveBatch(session, 1, [{ item: first, quantity: "1" }]), "ITEM_UNAVAILABLE");
  catalog.activateProduct(product);
  expect(saveBatch(session, 1, [{ item: first, quantity: "1" }]).version).toBe(2);
  review(session);
  rejects(() => catalog.deactivateProduct(product), "CATALOG_IN_ACTIVE_COUNT");
  post(session, 3);
  catalog.deactivateProduct(product);
  rejects(() => count(), "ITEM_UNAVAILABLE");
  expect(state().count_locks).toEqual([]);
  expect(countDetail(session)).toMatchObject({ status: "POSTED", lines: [{ reviewedThousandths: "1000" }] });
});

it("protects variants, parent products, units and recorded packages until the last active count closes", () => {
  const { product, variants } = catalog.createProduct({
    name: "Parent", sku: "PARENT", categoryId: category, baseUnitId: unit, productType: "with_variants",
    allowDecimalQuantity: false, variants: [{ name: "Blue", sku: "BLUE", attributes: [{ name: "Color", value: "Blue" }] }],
  });
  const variant = variants[0].id;
  receipt("1", "v:" + variant);
  const left = count();
  const right = count(b);
  saveBatch(left, 1, [{ item: first, quantity: "0", packaging }]);
  saveBatch(right, 1, [{ item: first, quantity: "1", packaging }]);
  for (const cancel of [false, true]) {
    if (cancel) run({ op: "cancel", document: left, version: 2 });
    for (const mutation of [
      () => catalog.deactivateProduct(first.slice(2)),
      () => catalog.deactivateUnit(unit),
      () => catalog.deactivateUnit(pack),
      () => catalog.deactivatePackaging({ id: packaging }),
      () => catalog.deletePackaging({ id: packaging }),
      () => catalog.updatePackaging({ id: packaging, unitId: pack, conversionFactor: "3" }),
    ]) rejects(mutation, "CATALOG_IN_ACTIVE_COUNT");
    if (!cancel) {
      rejects(() => catalog.deactivateProduct(product.id), "CATALOG_IN_ACTIVE_COUNT");
      rejects(() => catalog.deactivateVariant({ id: variant }), "CATALOG_IN_ACTIVE_COUNT");
    }
  }
  catalog.deactivateProduct(second.slice(2));
  catalog.deactivateVariant({ id: variant });
  catalog.deactivateProduct(product.id);
  review(right);
  rejects(() => catalog.deactivatePackaging({ id: packaging }), "CATALOG_IN_ACTIVE_COUNT");
  run({ op: "cancel", document: right, version: 3 });
  catalog.deactivatePackaging({ id: packaging });
  catalog.deletePackaging({ id: packaging });
  catalog.deactivateUnit(pack);
  expect(countDetail(right).lines[0]).toMatchObject({ actual: { packaging }, reviewedThousandths: "2500" });
});

it("updates and removes only requested actuals, rolls back invalid batches and resumes after restart", () => {
  receipt("5");
  const session = count();
  const { balances, movements } = state();
  saveBatch(session, 1, [{ item: first, quantity: "2", packaging }]);
  rejects(() => saveBatch(session, 1, [{ item: first, quantity: "0" }]), "VERSION_CONFLICT");
  rejects(() => saveBatch(session, 2, [{ item: first, quantity: "0" }, { item: first, remove: true }]), "INVALID_COUNT_LINE");
  rejects(() => saveBatch(session, 2, [{ item: first, quantity: "0" }, { item: second, quantity: "-1" }]), "INVALID_QUANTITY");
  db.exec(`CREATE TEMP TRIGGER fail_actual BEFORE INSERT ON count_lines
    BEGIN SELECT RAISE(ABORT,'injected actual failure'); END`);
  const before = state();
  expect(() => saveBatch(session, 2, [{ item: first, quantity: "0" }, { item: second, quantity: "1" }])).toThrow("injected actual failure");
  expect(state()).toEqual(before);
  db.close();
  connect();
  saveBatch(session, 2, [{ item: second, quantity: "1" }]);
  expect(countDetail(session).lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ item: first, actual: { quantity: "2", packaging } }),
    expect.objectContaining({ item: second, actual: { quantity: "1", packaging: null } }),
  ]));
  saveBatch(session, 3, [{ item: first, remove: true }]);
  rejects(() => review(session, 4), "INCOMPLETE_COUNT");
  saveBatch(session, 4, [{ item: first, quantity: "0" }]);
  expect(state()).toMatchObject({ balances, movements });
  review(session, 5);
  rejects(() => saveBatch(session, 6, [{ item: first, quantity: "1" }]), "INVALID_STATE");
  post(session, 6);
  expect(countDetail(session).lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ item: first, reviewedThousandths: "0", expectedThousandths: "5000" }),
    expect.objectContaining({ item: second, reviewedThousandths: "1000", expectedThousandths: "0" }),
  ]));
});

it("keeps an old invalid review recoverable by reactivation or cancellation with its audit intact", () => {
  receipt("5");
  const session = count();
  saveBatch(session, 1, [{ item: first, quantity: "2", packaging }]);
  review(session);
  const reviewed = countDetail(session).lines;
  db.prepare("UPDATE product_packaging_units SET status='inactive' WHERE id=?").run(packaging);
  rejects(() => post(session, 3), "INVALID_PACKAGE");
  catalog.activatePackaging({ id: packaging });
  post(session, 3);
  expect(countDetail(session).lines).toEqual(reviewed);

  const later = count();
  saveBatch(later, 1, [{ item: first, quantity: "2", packaging }]);
  review(later);
  // A package could be deleted by the prior release when it had no barcodes.
  db.prepare("DELETE FROM product_packaging_units WHERE id=?").run(packaging);
  rejects(() => post(later, 3), "INVALID_PACKAGE");
  run({ op: "cancel", document: later, version: 3 });
  expect(countDetail(later)).toMatchObject({ status: "CANCELLED", lines: reviewed, cancelled: { actorId: actor } });
  const retry = count();
  saveBatch(retry, 1, [{ item: first, quantity: "5" }]);
  review(retry);
  post(retry, 3);
  expect(state().count_locks).toEqual([]);
});

const largeBenchmark = process.env.WMS_INVENTORY_BENCHMARK === "1";

function measure<T>(work: () => T, repetitions = 1) {
  const times: number[] = [];
  let result!: T;
  for (let i = 0; i < repetitions; i++) {
    const start = performance.now();
    result = work();
    times.push(performance.now() - start);
  }
  times.sort((left, right) => left - right);
  const percentile = (p: number) => times[Math.ceil(times.length * p) - 1];
  return { result, p50: percentile(0.5), p95: percentile(0.95) };
}

function observeSql<T>(work: () => T) {
  trace = [];
  try {
    return { result: work(), sql: trace };
  } finally { trace = undefined; }
}

it("preserves document history filters and exclusive cursors with and without planner statistics", () => {
  const sell = receipt("3");
  const undo = reverse(sell).id;
  const session = count();
  editCount(session, [line("0", second)]);
  review(session);
  post(session, 3);
  const missing = run({ op: "draft", kind: "receipt", lines: [line("1")] }).id;
  const audit = db.prepare("UPDATE audit SET at=? WHERE target=? AND action=?");
  audit.run("2026-06-02T01:15:00+02:00", sell, "draft");
  audit.run("2026-06-01T23:59:59Z", undo, "reverse");
  audit.run("2026-06-01T00:00:00Z", session, "post");
  // A later duplicate affects detail only. History has always matched any qualifying event.
  db.prepare("INSERT INTO audit(actor,action,target,at) VALUES(?,?,?,?)").run(actor, "reverse", undo, "2026-06-03");
  db.prepare("DELETE FROM audit WHERE target=? AND action='draft'").run(missing);
  db.transaction(() => {
    const insert = db.prepare("INSERT INTO documents(id,kind,state) VALUES(?,'receipt','draft')");
    const event = db.prepare("INSERT INTO audit(actor,action,target,at) VALUES(?,?,?,?)");
    for (let i = 0; i < (largeBenchmark ? 12000 : 40); i++) {
      const id = "history-fixture-" + i;
      insert.run(id);
      event.run(actor, "draft", id, "2026-05-01");
      event.run(actor, "edit", id, "2026-06-01");
      event.run(actor, "edit", id, "2026-06-02");
    }
  })();

  const page = (input: Parameters<typeof operations.pageDocuments>[1]) => operations.pageDocuments(actor, input);
  const day = { from: "2026-06-01", to: "2026-06-01" };
  for (const analyzed of [false, true]) {
    if (analyzed) db.exec("ANALYZE");
    const firstPage = page({ ...day, limit: 1 });
    expect(firstPage.items.map(row => row.id)).toEqual([session]);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    const rest = page({ ...day, cursor: firstPage.nextCursor! });
    expect(rest.items.map(row => row.id)).toEqual([undo, sell]);
    expect(rest.nextCursor).toBeNull();
    expect(page({ ...day, type: "ADJUSTMENT", search: session }).items[0]).toMatchObject({ id: session, countSessionId: session });
    expect(page({ ...day, type: "RECEIPT", status: "REVERSED", search: undo }).items[0])
      .toMatchObject({ id: sell, compensationDocumentId: undo });
    expect(page({ ...day, type: "RECEIPT", status: "POSTED", search: "first" }).items[0])
      .toMatchObject({ id: undo, originalDocumentId: sell, isCompensation: true });
    expect(page({ ...day, search: missing }).items).toEqual([]);
    expect(page({ search: missing }).items[0].id).toBe(missing);
    expect(detail(undo).created?.at).toBe("2026-06-03");
    expect(detail(undo).posted).toEqual(detail(undo).created);

    if (largeBenchmark) {
      for (const [name, filters] of Object.entries({ date: day, sparse: { search: undo }, combined: { ...day, search: undo } })) {
        const timing = measure(() => page(filters), 7);
        const { sql } = observeSql(() => page(filters));
        const statement = sql.find(query => /ORDER BY d\.rowid DESC LIMIT/.test(query))!;
        const plan = db.prepare<[], { detail: string }>("EXPLAIN QUERY PLAN " + statement).all().map(row => row.detail);
        expect(plan.filter(step => step === "SCAN audit")).toHaveLength(name === "sparse" ? 0 : 1);
        expect(plan.some(step => /^SCAN r\b/.test(step))).toBe(false);
        console.info("Stage 2 history v9", { analyzed, name, sqlite: db.prepare("SELECT sqlite_version() version").get(),
          p50: timing.p50, p95: timing.p95, types: timing.result.items.map(row => row.type), plan });
      }
    }
  }
});

it("keeps variant ordering, attributes and effective unit labels in Catalog product detail", () => {
  const size = largeBenchmark ? 80 : 4;
  const { product } = catalog.createProduct({
    name: "Variant fixture", sku: "VARIANT-FIXTURE", categoryId: category, baseUnitId: unit,
    productType: "with_variants", allowDecimalQuantity: false,
    variants: Array.from({ length: size }, (_, index) => ({
      name: "Variant " + String(size - index).padStart(2, "0"),
      sku: "VARIANT-" + index,
      baseUnitId: index % 2 === 0 ? pack : unit,
      attributes: [{ name: "Size", value: String(index) }, { name: "color", value: "Blue" }],
    })),
  });
  const load = () => catalog.getProduct(product.id);
  const { result, sql } = observeSql(load);
  expect(result.variants.map(row => row.name)).toEqual(
    Array.from({ length: size }, (_, index) => "Variant " + String(index + 1).padStart(2, "0")),
  );
  expect(result.variants[0]).toMatchObject({ baseUnitName: "Piece", baseUnitSymbol: "pc",
    attributes: [{ name: "color", value: "Blue" }, { name: "Size", value: String(size - 1) }] });
  expect(result.variants[1]).toMatchObject({ baseUnitName: "Pack", baseUnitSymbol: "pk" });
  const unitAndAttributeReads = sql.filter(query => /FROM units |product_variant_attributes/.test(query)).length;
  expect(unitAndAttributeReads).toBe(2);
  if (largeBenchmark) {
    const { p50, p95 } = measure(load, 15);
    console.info("Stage 2 Catalog v9", { size, p50, p95, statements: sql.length, unitAndAttributeReads });
  }
});

it("reuses warehouse definitions within a command and resolves them again for the next command", () => {
  receipt("5");
  const lines = Array.from({ length: 4 }, () => ({ ...line("1"), destination: b }));
  const warehouseReads = (sql: string[]) => sql.filter(query => /FROM locations WHERE warehouse=.* ORDER BY code/.test(query)).length;
  const drafted = observeSql(() => run({ op: "draft", kind: "transfer", lines }));
  expect(warehouseReads(drafted.sql)).toBe(1);
  expect(warehouseReads(observeSql(() => post(drafted.result.id)).sql)).toBe(1);
  expect(warehouseReads(observeSql(() => reverse(drafted.result.id)).sql)).toBe(1);

  // A later transaction must observe updated eligibility, even for the same location.
  db.prepare("UPDATE locations SET status='inactive' WHERE id=?").run(b);
  rejects(() => run({ op: "draft", kind: "transfer", lines }), "LOCATION_INACTIVE");
});

it("rolls back a set-based count snapshot and its lock if any expected row fails", () => {
  receipt("1");
  receipt("2", second);
  db.exec(`CREATE TEMP TRIGGER reject_snapshot BEFORE INSERT ON count_expected WHEN NEW.expected=2000
    BEGIN SELECT RAISE(ABORT,'snapshot failure'); END`);
  const before = state();
  expect(() => count()).toThrow("snapshot failure");
  expect(state()).toEqual(before);
  db.exec("DROP TRIGGER reject_snapshot");
  const { result: session, sql } = observeSql(() => count());
  expect(sql.filter(query => /INSERT INTO count_expected/.test(query))).toHaveLength(1);
  expect(countDetail(session).lines.map(row => row.expectedThousandths).sort()).toEqual(["1000", "2000"]);
});

it.each(largeBenchmark ? [999, 1000, 1001, 5000, 10000] : [999, 1000, 1001])(
  "completes a %i-item count with bounded versioned saves", async size => {
    const lines = stockLines(size);
    const start = performance.now();
    const session = count();
    const started = performance.now();
    const startedDetail = countDetail(session);
    const loaded = performance.now();
    let version = 1;
    const batchMs: number[] = [];
    let maxBytes = 0;
    const actuals = lines.map(({ item, quantity }, index) => ({ item, quantity: size === 1001 && index === 0 ? "0" : quantity }));
    for (let offset = 0; offset < size; offset += COUNT_ACTUALS_BATCH_LIMIT) {
      const changes = actuals.slice(offset, offset + COUNT_ACTUALS_BATCH_LIMIT);
      const input = { session, version, changes };
      maxBytes = Math.max(maxBytes, Buffer.byteLength(JSON.stringify(input)));
      const beforeBatch = performance.now();
      const parsed = operationSchemas.saveCountActualsBatch.parse(input);
      version = saveBatch(session, version, parsed.changes).version;
      batchMs.push(performance.now() - beforeBatch);
    }
    const reviewStart = performance.now();
    review(session, version);
    const reviewed = performance.now();
    post(session, version + 1);
    const posted = performance.now();
    if (largeBenchmark) console.info("Large count v9", {
      size, startMs: started - start, detailMs: loaded - started, detailBytes: Buffer.byteLength(JSON.stringify(startedDetail)),
      batchTotalMs: batchMs.reduce((sum, ms) => sum + ms, 0), batchMaxMs: Math.max(...batchMs), batchMaxJsonBytes: maxBytes,
      reviewMs: reviewed - reviewStart, postMs: posted - reviewed,
    });
    expect(startedDetail.lines).toHaveLength(size);
    expect(countDetail(session)).toMatchObject({ status: "POSTED", adjustmentDocumentId: session });
    expect(operations.getDocument(actor, session)?.movements).toHaveLength(size === 1001 ? 1 : 0);
    expect(post(session, version + 1).adjustmentDocumentId).toBe(session);
    expect(state().count_locks).toEqual([]);
    if (size === 1001) {
      const receiptId = db.prepare<[], { id: string }>("SELECT id FROM documents WHERE kind='receipt'").get()!.id;
      for (const [kind, load] of [["count", () => countDetail(session)], ["document", () => detail(receiptId)]] as const) {
        const { result, sql } = observeSql(() => load());
        expect(result.lines.every(row => row.itemInfo?.sku.startsWith("COUNT-"))).toBe(true);
        const labelReads = sql.filter(query => /FROM stock_items s LEFT JOIN product_variants/.test(query)).length;
        const auditReads = sql.filter(query => /FROM audit/.test(query)).length;
        expect(labelReads).toBe(5);
        expect(auditReads).toBe(1);
        if (largeBenchmark) {
          const read = measure(() => load(), 15);
          const json = measure(() => JSON.stringify(result), 15);
          console.info("Stage 2 detail v9", { kind, size, readP50: read.p50, readP95: read.p95,
            serializeP50: json.p50, serializeP95: json.p95, bytes: Buffer.byteLength(json.result), labelReads, auditReads });
        }
      }
    }
  }, 180000,
);

afterEach(() => {
  try {
    expect(verifyDatabase(db)).toBe(9);
    expect(inventory(actor, { op: "reconcile" }).rows).toEqual([]);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("persists versioned reasons and posts ordered increases and decreases across items and locations", () => {
  receipt("8");
  const id = draft([]);
  expect(detail(id)).toMatchObject({ status: "DRAFT", reason: "Stock correction", lines: [] });
  rejects(() => post(id), "EMPTY_DOCUMENT");
  const lines = [
    { ...increase("1.5", first, b), packaging },
    { ...line("2"), adjustment: "DECREASE" as const },
    increase("3", second, b),
  ];
  run({ op: "edit", document: id, version: 1, lines, reason: " Damaged and misplaced items " });
  rejects(() => post(id), "VERSION_CONFLICT");
  expect(state().movements).toHaveLength(1);
  post(id, 2);
  expect(detail(id)).toMatchObject({
    type: "ADJUSTMENT", status: "POSTED", reason: "Damaged and misplaced items",
    lines: [
      { ordinal: 0, direction: "INCREASE", baseThousandths: "3750", numerator: "5", denominator: "2" },
      { ordinal: 1, direction: "DECREASE", baseThousandths: "2000" },
      { ordinal: 2, direction: "INCREASE", baseThousandths: "3000" },
    ],
  });
  expect(operations.listDocuments(actor, 1)).toEqual([expect.objectContaining({ id, type: "ADJUSTMENT" })]);
  expect(inventory(actor, { op: "documents" }).rows?.some(row => row.id === id)).toBe(false);
  const before = state();
  expect(post(id, 2)).toEqual({ id });
  expect(run({ command: "post/" + id, document: id, version: 2, op: "post" })).toEqual({ id });
  expect(state()).toEqual(before);
  rejects(() => post(id, 2, "second-post"), "VERSION_CONFLICT");
  rejects(() => run({ op: "edit", document: id, version: 3, lines }), "INVALID_STATE");
  rejects(() => run({ op: "cancel", document: id, version: 3 }), "INVALID_STATE");
});

it("enforces reason, eligibility, quantity, package ownership, cancellation and authorization", () => {
  rejects(() => draft([increase("1")], "   "), "ADJUSTMENT_REASON_REQUIRED");
  rejects(() => draft([line("1")]), "INVALID_MOVEMENT");
  rejects(() => draft([increase("0")]), "INVALID_QUANTITY");
  rejects(() => draft([increase("-1")]), "INVALID_QUANTITY");
  rejects(() => draft([increase("1.0001")]), "QUANTITY_PRECISION");
  rejects(() => draft([increase("0.5", second)]), "DECIMAL_NOT_ALLOWED");
  rejects(() => draft([{ ...increase("1", second), packaging }]), "INVALID_PACKAGE");
  rejects(() => draft([increase("1", "missing")]), "ITEM_UNAVAILABLE");
  rejects(() => draft([increase("1", first, "missing")]), "LOCATION_NOT_FOUND");
  const id = draft([increase("1")]);
  db.prepare("UPDATE products SET status='inactive' WHERE id=?").run(first.slice(2));
  rejects(() => post(id), "ITEM_UNAVAILABLE");
  db.prepare("UPDATE products SET status='active' WHERE id=?").run(first.slice(2));
  db.prepare("UPDATE locations SET status='inactive' WHERE id=?").run(a);
  rejects(() => post(id), "LOCATION_INACTIVE");
  db.prepare("UPDATE locations SET status='active' WHERE id=?").run(a);
  expect(() => operations.execute("unknown", { op: "cancel", document: id, version: 1 })).toThrow();
  expect(() => operations.getDocument("unknown", id)).toThrow();
  expect(() => operations.listCountSessions("unknown")).toThrow();
  rejects(() => reverse(id), "INVALID_REVERSAL");
  run({ op: "cancel", document: id, version: 1 });
  expect(detail(id).status).toBe("CANCELLED");
  rejects(() => reverse(id), "INVALID_REVERSAL");
  rejects(() => run({ op: "cancel", document: id, version: 2 }), "INVALID_STATE");
  expect(state().movements).toEqual([]);
});

it("uses net deltas and rolls back shortages, overflow and exact-location lock conflicts", () => {
  receipt("9223372036854775.807");
  const over = draft([increase("0.001")]);
  rejects(() => post(over), "QUANTITY_OVERFLOW");
  const under = draft([{ ...line("1", second, b), adjustment: "DECREASE" }]);
  rejects(() => post(under), "INSUFFICIENT_STOCK");
  const net = draft([increase("1"), { ...line("1"), adjustment: "DECREASE" }]);
  const session = count();
  rejects(() => post(net), "LOCATION_LOCKED");
  post(draft([increase("1", second, b)]));
  run({ op: "cancel", document: session, version: 1 });
  post(net);
  expect(db.prepare("SELECT CAST(qty AS TEXT) FROM balances WHERE item=? AND location=?").pluck().get(first, a))
    .toBe("9223372036854775807");
});

it("records zero and unexpected items, posts signed variances, and keeps the count after reversal and restart", () => {
  receipt("7");
  const id = count();
  expect(countDetail(id)).toMatchObject({
    status: "DRAFT", location: a, adjustmentDocumentId: null,
    lines: [{ item: first, expectedThousandths: "7000", actual: null, reviewedThousandths: null }],
  });
  rejects(() => count(), "LOCATION_LOCKED");
  rejects(() => review(id, 1), "INCOMPLETE_COUNT");
  rejects(() => editCount(id, [line("0"), line("1")]), "INVALID_COUNT_LINE");
  rejects(() => editCount(id, [line("-1")]), "INVALID_QUANTITY");
  rejects(() => editCount(id, [line("0", first, b)]), "INVALID_COUNT_LINE");
  editCount(id, [line("0"), line("3", second)]);
  review(id);
  const reviewed = countDetail(id).lines;
  expect(reviewed).toEqual(expect.arrayContaining([
    expect.objectContaining({ item: first, actual: { quantity: "0", packaging: null }, reviewedThousandths: "0", varianceThousandths: "-7000" }),
    expect.objectContaining({ item: second, expectedThousandths: "0", reviewedThousandths: "3000", varianceThousandths: "3000" }),
  ]));
  rejects(() => run({ op: "edit", document: id, version: 3, lines: [line("2")] }), "INVALID_STATE");
  expect(post(id, 3)).toEqual({ id, countSessionId: id, adjustmentDocumentId: id });
  expect(inventory(actor, { op: "post", document: id, version: 3, command: "post/" + id })).toEqual({ id });
  expect(detail(id)).toMatchObject({
    type: "ADJUSTMENT", status: "POSTED", countSessionId: id,
    lines: [{ direction: "DECREASE", baseThousandths: "7000" }, { direction: "INCREASE", baseThousandths: "3000" }],
  });
  const competing = count();
  rejects(() => reverse(id), "LOCATION_LOCKED");
  run({ op: "cancel", document: competing, version: 1 });
  const compensation = reverse(id).id;
  expect(detail(compensation)).toMatchObject({ type: "ADJUSTMENT", status: "POSTED", isCompensation: true, originalDocumentId: id });
  expect(detail(id)).toMatchObject({ status: "REVERSED", compensationDocumentId: compensation });
  expect(countDetail(id)).toMatchObject({ status: "POSTED", adjustmentStatus: "REVERSED", lines: reviewed });
  expect(operations.listCountSessions(actor)).toEqual(expect.arrayContaining([expect.objectContaining({ id, adjustmentStatus: "REVERSED" })]));
  rejects(() => post(id, 3, "repost"), "VERSION_CONFLICT");
  rejects(() => reverse(id, "different-reversal"), "INVALID_REVERSAL");
  rejects(() => reverse(compensation), "INVALID_REVERSAL");
  expect(state().count_locks).toEqual([]);
  db.close();
  connect();
  expect(reverse(id)).toEqual({ id: compensation });
  expect(post(id, 3)).toEqual({ id, countSessionId: id, adjustmentDocumentId: id });
  rejects(() => run({ op: "reverse", document: id, command: "post/" + id }), "COMMAND_CONFLICT");
});

it("detects reviewed factor changes and drift including unexpected balances, and keeps review on failure", () => {
  receipt("5");
  const id = count();
  editCount(id, [{ ...line("2"), packaging }]);
  review(id);
  db.prepare("UPDATE product_packaging_units SET conversion_numerator=4 WHERE id=?").run(packaging);
  rejects(() => post(id, 3), "COUNT_REVIEW_CHANGED");
  db.prepare("UPDATE product_packaging_units SET conversion_numerator=5 WHERE id=?").run(packaging);
  db.prepare("UPDATE balances SET qty=4000 WHERE item=? AND location=?").run(first, a);
  try {
    rejects(() => post(id, 3), "COUNT_BALANCE_CHANGED");
  } finally {
    db.prepare("UPDATE balances SET qty=5000 WHERE item=? AND location=?").run(first, a);
  }
  db.prepare("INSERT INTO balances VALUES(?,?,1000)").run(second, a);
  try {
    rejects(() => post(id, 3), "COUNT_BALANCE_CHANGED");
  } finally {
    db.prepare("DELETE FROM balances WHERE item=? AND location=?").run(second, a);
  }
  expect(countDetail(id)).toMatchObject({ status: "REVIEW", adjustmentDocumentId: null });
  expect(state().count_locks).toEqual([{ document: id, location: a }]);
  run({ op: "cancel", document: id, version: 3 });
  expect(countDetail(id)).toMatchObject({ status: "CANCELLED", location: a, lines: [
    { reviewedThousandths: "5000", varianceThousandths: "0" },
  ] });
  expect(state().count_locks).toEqual([]);
});

it("posts and reverses an empty zero-effect adjustment under the established count reversal policy", () => {
  receipt("2");
  const id = count();
  editCount(id, [line("2")]);
  review(id);
  const before = state();
  // Abort immediately if either operation attempts a balance write.
  db.exec(`CREATE TEMP TRIGGER no_balance_insert BEFORE INSERT ON balances BEGIN SELECT RAISE(ABORT,'unexpected balance write'); END;
    CREATE TEMP TRIGGER no_balance_update BEFORE UPDATE ON balances BEGIN SELECT RAISE(ABORT,'unexpected balance write'); END`);
  post(id, 3);
  expect(detail(id)).toMatchObject({ status: "POSTED", lines: [] });
  expect(state().count_locks).toEqual([]);
  const compensation = reverse(id).id;
  expect(detail(compensation)).toMatchObject({ type: "ADJUSTMENT", status: "POSTED", lines: [] });
  expect(countDetail(id)).toMatchObject({ status: "POSTED", adjustmentStatus: "REVERSED" });
  expect(state().movements).toEqual(before.movements);
  expect(state().balances).toEqual(before.balances);
  expect(post(id, 3).adjustmentDocumentId).toBe(id);
  expect(reverse(id).id).toBe(compensation);
});

it.each(["receipt", "issue", "transfer", "adjustment"] as const)(
  "compensates a %s exactly using posted movements and snapshots", kind => {
    receipt("10");
    const input = { ...line("2"), packaging };
    const original = kind === "adjustment"
      ? draft([{ ...input, adjustment: "DECREASE" }])
      : run({ op: "draft", kind, lines: [{ ...input, ...(kind === "transfer" ? { destination: b } : {}) }] }).id;
    post(original);
    const selectMovements = db.prepare<[string], { item: string; location: string; line: bigint; delta: bigint; snapshot: string }>(
      "SELECT item,location,line,delta,snapshot FROM movements WHERE document=? ORDER BY line,location",
    ).safeIntegers();
    const originalRows = selectMovements.all(original);
    db.prepare("UPDATE product_packaging_units SET conversion_numerator=9 WHERE id=?").run(packaging);
    const saved = reverse(original);
    expect(detail(original)).toMatchObject({ status: "REVERSED", compensationDocumentId: saved.id });
    expect(detail(saved.id)).toMatchObject({
      type: kind.toUpperCase(), status: "POSTED", isCompensation: true, originalDocumentId: original,
      lines: [{ baseThousandths: "5000", numerator: "5", denominator: "2" }],
    });
    expect(selectMovements.all(saved.id)).toEqual(originalRows.map(move => ({ ...move, delta: -move.delta })));
    const before = state();
    db.prepare("UPDATE locations SET status='inactive' WHERE id=?").run(a);
    db.close();
    connect();
    expect(reverse(original)).toEqual(saved);
    expect(state()).toEqual(before);
    rejects(() => reverse(saved.id), "INVALID_REVERSAL");
  },
);

it("rejects reversals that would cause a shortage or overflow", () => {
  const original = post(draft([increase("2")])).id;
  post(draft([{ ...line("1"), adjustment: "DECREASE" }]));
  rejects(() => reverse(original), "INSUFFICIENT_STOCK");
  const max = receipt("9223372036854775.807", first, b);
  const issue = post(draft([{ ...line("1", first, b), adjustment: "DECREASE" }])).id;
  post(draft([increase("1", first, b)]));
  rejects(() => reverse(issue), "QUANTITY_OVERFLOW");
  expect(detail(max).status).toBe("POSTED");
});

it.each([
  ["AFTER INSERT ON documents", "NEW.kind='adjustment'"],
  ["AFTER INSERT ON document_lines", "1"],
  ["AFTER INSERT ON movements", "1"],
  ["AFTER UPDATE ON balances", "1"],
  ["BEFORE UPDATE OF state ON documents", "NEW.state='posted'"],
  ["BEFORE UPDATE OF state ON count_sessions", "NEW.state='posted'"],
  ["BEFORE DELETE ON count_locks", "1"],
  ["BEFORE INSERT ON audit", "NEW.action='post'"],
  ["BEFORE INSERT ON receipts", "1"],
])("rolls back the complete count posting when a failure occurs %s", (event, condition) => {
  receipt("2");
  const id = count();
  editCount(id, [line("1")]);
  review(id);
  const before = state();
  db.exec(`CREATE TEMP TRIGGER fail_post ${event} WHEN ${condition}
    BEGIN SELECT RAISE(ABORT,'injected count failure'); END`);
  expect(() => post(id, 3)).toThrow("injected count failure");
  expect(state()).toEqual(before);
  db.exec("DROP TRIGGER fail_post");
  expect(post(id, 3).countSessionId).toBe(id);
});

it("enforces append-only movement history, immutable posted lines and normalized line references", () => {
  const original = post(draft([increase("3")])).id;
  const before = state();
  expect(() => db.exec("UPDATE movements SET delta=1")).toThrow("posted movement");
  expect(() => db.exec("DELETE FROM movements")).toThrow("posted movement");
  expect(() => db.exec("INSERT OR REPLACE INTO movements SELECT * FROM movements")).toThrow("posted movement");
  expect(() => db.exec(`INSERT OR REPLACE INTO movements(document,line,item,location,delta,snapshot)
    SELECT document,line,item,location,1,snapshot FROM movements`)).toThrow("posted movement");
  expect(() => db.exec(`INSERT INTO movements SELECT * FROM movements WHERE true
    ON CONFLICT(id) DO UPDATE SET delta=1`)).toThrow("posted movement");
  expect(() => db.exec("UPDATE document_lines SET base=1")).toThrow("posted document line");
  expect(state()).toEqual(before);
  const open = draft([increase("1")]);
  expect(() => db.prepare(`INSERT INTO movements(document,line,item,location,delta,snapshot)
    VALUES(?,0,?,?,1000,'{}')`).run(open, second, a)).toThrow("FOREIGN KEY constraint failed");
  expect(detail(original).lines[0].baseThousandths).toBe("3000");
});

type CompetingResult = { result?: { id: string }; code?: string };
type CompetingCommand = PostingCommand | { op: "deactivateProduct"; id: string } |
  { op: "saveBatch"; input: { session: string; version: number; changes: CountActualChange[] } };

async function overlap(event: string, winner: PostingCommand | (() => { id: string }), contender: CompetingCommand) {
  const barrier = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(join(__dirname, "stock-operations.worker.cjs"), {
    workerData: { barrier, file, actor, contender },
  });
  const response = new Promise<CompetingResult>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => reject(new Error("Competing worker exited before responding, code " + code)));
  });
  void response.catch(() => undefined);
  try {
    // The winner pauses mid-transaction until the contender proves that a
    // separate connection sees SQLITE_BUSY on the same write reservation.
    db.function("compete", () => {
      Atomics.store(barrier, 1, 1);
      Atomics.notify(barrier, 1);
      if (Atomics.wait(barrier, 2, 0, 5000) === "timed-out" || Atomics.load(barrier, 2) !== 1) {
        throw new Error("Contender did not observe the database write lock");
      }
      return 1;
    });
    db.exec(`CREATE TEMP TRIGGER overlap_operation ${event} BEGIN SELECT compete(); END`);
    if (Atomics.wait(barrier, 0, 0, 8000) === "timed-out") throw new Error("Competing worker did not initialize");
    const result = typeof winner === "function" ? winner() : run(winner);
    return { winner: result, contender: await response };
  } finally {
    db.exec("DROP TRIGGER IF EXISTS overlap_operation");
    await worker.terminate();
  }
}

it.each(["expected", "unexpected"] as const)(
  "serializes Catalog deactivation against recording an %s StockItem", async kind => {
    const deactivate = { op: "deactivateProduct", id: first.slice(2) } as const;
    if (kind === "expected") {
      receipt("1");
      const result = await overlap("AFTER INSERT ON count_expected", { op: "count", location: a }, deactivate);
      expect(result.contender).toEqual({ code: "CATALOG_IN_ACTIVE_COUNT" });
      expect(countDetail(result.winner.id).lines).toHaveLength(1);
    } else {
      const session = count();
      const result = await overlap("AFTER INSERT ON count_lines",
        () => saveBatch(session, 1, [{ item: first, quantity: "0" }]), deactivate);
      expect(result.contender).toEqual({ code: "CATALOG_IN_ACTIVE_COUNT" });
      expect(countDetail(session).lines).toHaveLength(1);
    }
  }, 18000,
);

it.each(["expected", "unexpected"] as const)(
  "rejects %s count use when deactivation commits first", async kind => {
    let contender: CompetingCommand;
    if (kind === "expected") {
      receipt("1");
      contender = { op: "count", location: a };
    } else {
      const session = count();
      contender = { op: "saveBatch", input: { session, version: 1, changes: [{ item: first, quantity: "0" }] } };
    }
    const result = await overlap("AFTER UPDATE OF status ON products", () => catalog.deactivateProduct(first.slice(2)), contender);
    expect(result.contender).toEqual({ code: "ITEM_UNAVAILABLE" });
    expect(state().count_lines).toEqual([]);
    expect(state().count_locks).toHaveLength(kind === "expected" ? 0 : 1);
  }, 18000,
);

it.each(["post", "replay", "reverse", "count", "edit"] as const)(
  "serializes overlapping %s operations from two independent SQLite connections", async scenario => {
    if (scenario === "count") {
      const start = { op: "count", location: a } as const;
      const result = await overlap("AFTER INSERT ON count_locks", start, start);
      expect(result.contender).toEqual({ code: "LOCATION_LOCKED" });
      expect(state().count_locks).toEqual([{ location: a, document: result.winner.id }]);
      return;
    }
    const id = draft([increase("2")]);
    if (scenario === "edit") {
      const edit = { op: "edit", document: id, version: 1, lines: [increase("3")] } as const;
      const result = await overlap("AFTER UPDATE OF version ON documents", edit, { ...edit, lines: [increase("4")] });
      expect(result.contender).toEqual({ code: "VERSION_CONFLICT" });
      expect(detail(id)).toMatchObject({ version: 2, lines: [{ quantity: "3" }] });
      return;
    }
    if (scenario === "reverse") {
      post(id);
      const undo = { op: "reverse", document: id, command: "winner" } as const;
      const result = await overlap("AFTER INSERT ON movements", undo, { ...undo, command: "contender" });
      expect(result.contender).toEqual({ code: "INVALID_REVERSAL" });
      expect(detail(id)).toMatchObject({ status: "REVERSED", compensationDocumentId: result.winner.id });
      expect(state().movements).toHaveLength(2);
      return;
    }
    const submit = { op: "post", document: id, version: 1, command: "winner" } as const;
    const result = await overlap("AFTER INSERT ON movements", submit,
      scenario === "replay" ? submit : { ...submit, command: "contender" });
    expect(result.contender).toEqual(scenario === "replay" ? { result: { id } } : { code: "VERSION_CONFLICT" });
    expect(state().movements).toHaveLength(1);
    expect(state().receipts).toHaveLength(1);
  },
  18000,
);
