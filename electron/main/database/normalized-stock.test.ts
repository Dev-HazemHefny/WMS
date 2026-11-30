import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "@jest/globals";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteCatalog } from "@core/catalog/infrastructure/create-sqlite-catalog";
import { createStockCatalog } from "@core/catalog/infrastructure/stock-catalog";
import { createSqliteIdentity } from "@core/identity/infrastructure/create-sqlite-identity";
import { createInventory } from "@core/inventory/infrastructure/sqlite-inventory";
import { createSqliteInventoryLedger } from "@core/inventory/infrastructure/sqlite-inventory-ledger";
import { createSqliteLocationUsage } from "@core/inventory/infrastructure/sqlite-location-usage";
import { createInventoryWarehouseGateway } from "@core/warehouses/infrastructure/create-inventory-gateway";
import { createWarehouseDirectory } from "@core/warehouses/infrastructure/sqlite-directory";
import type { StockCommand, StockLine } from "@shared/ipc/stock";
import { createVerifiedSnapshot, stageRestore, verifyRestorableSnapshot } from "../recovery";
import { closeDatabase, initializeDatabase } from "./index";
import { runMigrations, verifyDatabase } from "./migrations";

let root: string;
let db: Database.Database;
const backupDir = () => join(root, "backups");
const filename = () => join(root, "warehouse.sqlite");
const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).safeIntegers().all();
const sameTables = ["movements", "balances", "audit", "receipts", "count_locks", "count_expected", "reviewed_counts"];
const state = (tables = sameTables) => Object.fromEntries(tables.map(table => [table, rows(table)]));
const upgrade = () => runMigrations(db, 9, {
  beforeUpgrade: () => { createVerifiedSnapshot(db, root, backupDir()); },
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wms-v9-"));
  db = new Database(filename());
  db.pragma("journal_mode=WAL");
});
afterEach(() => {
  closeDatabase();
  if (db.open) db.close();
  rmSync(root, { recursive: true, force: true });
});

function populateV8() {
  runMigrations(db, 8);
  const catalog = createSqliteCatalog(db, { save: () => "", read: () => null, remove: () => {} });
  const unit = catalog.createUnit({ name: "Piece", symbol: "pc", dimension: "count" }).id;
  const pack = catalog.createUnit({ name: "Pack", symbol: "pk", dimension: "count" }).id;
  const categoryId = catalog.createCategory({ name: "Stock", code: "STOCK" }).id;
  const product = catalog.createProduct({ name: "Simple", sku: "S", categoryId, baseUnitId: unit,
    productType: "simple", allowDecimalQuantity: true }).product.id;
  const variant = catalog.createProduct({ name: "Family", sku: "F", categoryId, baseUnitId: unit,
    productType: "with_variants", allowDecimalQuantity: true,
    variants: [{ name: "Blue", sku: "BLUE", attributes: [{ name: "Color", value: "Blue" }] }] }).variants[0].id;
  const simplePackage = catalog.addPackaging({ ownerType: "product", ownerId: product, unitId: pack, conversionFactor: "2" }).id;
  const variantPackage = catalog.addPackaging({ ownerType: "variant", ownerId: variant, unitId: pack, conversionFactor: "3" }).id;
  const item = "p:" + product;
  const variantItem = "v:" + variant;
  const directory = createWarehouseDirectory(db);
  directory.branch("hq", "HQ");
  directory.warehouse("warehouse", "hq", "Warehouse");
  directory.location("a", "warehouse", "A");
  directory.location("b", "warehouse", "B");
  db.exec("INSERT INTO operators VALUES('actor','Test','unused'); INSERT INTO operator_roles VALUES('actor','admin');");

  const legacy = (id: string, kind: string, lines: StockLine[], original: string | null = null) => {
    db.prepare("INSERT INTO documents(id,kind,state,lines,original) VALUES(?,?,'draft',?,?)").run(id, kind, JSON.stringify(lines), original);
  };
  const setState = (id: string, status: string, version: number) => {
    db.prepare("UPDATE documents SET state=?,version=? WHERE id=?").run(status, version, id);
  };
  const stockCatalog = createStockCatalog(db);
  const movement = (movementId: bigint, id: string, ordinal: number, line: StockLine, delta: bigint, location = line.location) => {
    const { snapshot } = stockCatalog.resolveStockItem(line, id === "count-posted");
    db.prepare("INSERT INTO movements VALUES(?,?,?,?,?,?,?)").run(movementId, id, ordinal, line.item, location, delta, snapshot);
  };
  const command = (id: string, version = 1): StockCommand => ({ op: "post", document: id, version, command: "saved-" + id });
  const save = (id: string, request: StockCommand) => {
    db.prepare("INSERT INTO receipts VALUES(?,?,?)").run("saved-" + id, id, JSON.stringify(request));
    db.prepare("INSERT INTO audit(actor,action,target,at) VALUES('actor',?,?,'2024-03-15 14:01:00')").run(request.op, id);
  };
  const receiptLines = [{ item, location: "a", quantity: "3", packaging: simplePackage },
    { item: variantItem, location: "a", quantity: "2", packaging: variantPackage }];
  const moveId = 9007199254740993n;
  legacy("receipt", "receipt", receiptLines);
  movement(moveId, "receipt", 0, receiptLines[0], 6000n);
  movement(moveId + 1n, "receipt", 1, receiptLines[1], 6000n);
  setState("receipt", "posted", 2);
  save("receipt", command("receipt"));
  const transfer = { item, location: "a", destination: "b", quantity: "1" };
  legacy("transfer", "transfer", [transfer]);
  movement(moveId + 2n, "transfer", 0, transfer, -1000n);
  movement(moveId + 3n, "transfer", 0, transfer, 1000n, "b");
  setState("transfer", "posted", 3);
  legacy("inverse", "reversal", [transfer], "transfer");
  movement(moveId + 5n, "inverse", 0, transfer, 1000n);
  movement(moveId + 4n, "inverse", 0, transfer, -1000n, "b");
  setState("inverse", "posted", 2);
  const reverse: StockCommand = { op: "reverse", document: "transfer", command: "saved-inverse" };
  save("inverse", reverse);
  const unresolved = { item, location: "old-bin", quantity: "pending", packaging: simplePackage };
  legacy("draft", "receipt", [unresolved]);
  legacy("cancelled", "receipt", [unresolved]);
  setState("cancelled", "cancelled", 4);

  const countLines = [{ item, location: "a", quantity: "6" }, { item: variantItem, location: "a", quantity: "0" }];
  const review = (id: string, line: StockLine) => {
    const { base, snapshot } = stockCatalog.resolveStockItem(line, true);
    db.prepare("INSERT INTO reviewed_counts VALUES(?,?,?,?)").run(id, line.item, base, snapshot);
  };
  legacy("count-posted", "count", countLines);
  for (const line of countLines) {
    db.prepare("INSERT INTO count_expected VALUES(?,?,6000)").run("count-posted", line.item);
    review("count-posted", line);
  }
  movement(moveId + 6n, "count-posted", 1, countLines[1], -6000n);
  setState("count-posted", "posted", 4);
  save("count-posted", command("count-posted", 3));
  legacy("count-empty", "count", []);
  setState("count-empty", "posted", 3);
  save("count-empty", command("count-empty", 2));
  legacy("count-cancelled", "count", []);
  setState("count-cancelled", "cancelled", 2);
  legacy("count-open", "count", []);
  db.prepare("INSERT INTO count_expected VALUES('count-open',?,6000)").run(item);
  db.exec("INSERT INTO count_locks VALUES('a','count-open')");
  const countedZero = { item, location: "b", quantity: "0" };
  legacy("count-reviewed", "count", [countedZero]);
  review("count-reviewed", countedZero);
  setState("count-reviewed", "review", 3);
  db.exec("INSERT INTO count_locks VALUES('b','count-reviewed')");
  db.prepare("INSERT INTO balances VALUES(?,'a',6000),(?,'b',0),(?,'a',0)").run(item, item, variantItem);
  db.prepare("DELETE FROM product_packaging_units WHERE id=?").run(simplePackage);
  db.prepare("UPDATE product_variant_packaging_units SET conversion_numerator=99 WHERE id=?").run(variantPackage);
  return { item, variantItem, unit, pack, simplePackage, variantPackage, receiptLines, unresolved, moveId, command, reverse, product };
}

function inventory() {
  const { authorize } = createSqliteIdentity(db);
  return createInventory(db, authorize, createStockCatalog(db),
    createInventoryWarehouseGateway(db, authorize, createSqliteLocationUsage(db)), () => { throw new Error("unexpected repair"); });
}
const execute = (input: StockCommand) => inventory()("actor", input);

it("installs and verifies the fresh v9 definitions and foreign keys", () => {
  runMigrations(db);
  expect(verifyDatabase(db)).toBe(9);
  expect(rows("schema_migrations")).toHaveLength(9);
  expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(db.pragma("foreign_key_check")).toEqual([]);
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(db.pragma("table_info(documents)")).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: "lines" })]));
  db.exec("DROP INDEX document_lines_source");
  expect(() => verifyDatabase(db)).toThrow("Incompatible schema v9: document_lines_source");
});

it("preserves populated v8 stock, normalized snapshots, counts, replay and cursors after restart", () => {
  const f = populateV8();
  // Preserve an existing discrepancy and distinguish a zero row from a missing row.
  db.prepare("INSERT INTO balances VALUES(?,'b',0)").run(f.variantItem);
  const prior = state();
  const ledger = createSqliteInventoryLedger(db);
  const discrepancy = ledger.findDiscrepancies();
  expect(discrepancy).toEqual([{ itemId: f.variantItem, locationId: "b", onHand: 0n, ledger: null }]);
  const cursor = { itemId: f.item, beforeMovementId: f.moveId + 5n, limit: 10 };
  const history = ledger.listMovements(cursor);
  expect(() => runMigrations(db)).toThrow("Verified upgrade backup required");
  db.close();
  db = initializeDatabase(root);
  expect(verifyDatabase(db)).toBe(9);
  const saved = join(backupDir(), readdirSync(backupDir())[0]);
  expect(JSON.parse(readFileSync(join(saved, "manifest.json"), "utf8")).schema).toBe(8);
  verifyRestorableSnapshot(saved, join(root, "verify"));
  closeDatabase();
  db = initializeDatabase(root);
  expect(readdirSync(backupDir())).toHaveLength(1);
  expect(state()).toEqual(prior);
  const upgradedLedger = createSqliteInventoryLedger(db);
  expect(upgradedLedger.findDiscrepancies()).toEqual(discrepancy);
  expect(upgradedLedger.listMovements(cursor)).toEqual(history);
  const operations = inventory().stockOperations;
  expect(operations.getDocument("actor", "receipt")).toMatchObject({
    created: null, posted: { actorId: "actor", at: "2024-03-15 14:01:00" },
    lines: [{ packaging: f.simplePackage, numerator: "2", baseThousandths: "6000",
      itemInfo: { productId: f.product, variantId: null } },
    { packaging: f.variantPackage, numerator: "3", baseThousandths: "6000",
      itemInfo: { productName: "Family", variantName: "Blue", sku: "BLUE" } }],
  });
  expect(operations.pageDocuments("actor", { type: "TRANSFER", search: "inverse", from: "2024-03-15", to: "2024-03-15" }))
    .toMatchObject({ items: [{ id: "inverse", originalDocumentId: "transfer", isCompensation: true }], nextCursor: null });
  expect(operations.pageDocuments("actor", { type: "RECEIPT", search: "blue", from: "2024-03-15" }).items).toEqual([]);
  expect(operations.pageDocuments("actor", { type: "RECEIPT", search: "blue" }).items[0]?.id).toBe("receipt");
  expect(operations.getCountSession("actor", "count-empty")).toMatchObject({
    location: null, adjustmentHasMovements: false, adjustmentDocumentId: "count-empty",
  });
  expect(upgradedLedger.listMovements({ ...cursor, includeDocument: true })).toEqual(expect.arrayContaining([
    expect.objectContaining({ documentId: "receipt", movementId: f.moveId, documentType: "RECEIPT" }),
  ]));
  expect(db.prepare("SELECT kind,state,version,original FROM documents WHERE id IN ('transfer','inverse') ORDER BY rowid").all())
    .toEqual([{ kind: "transfer", state: "reversed", version: 3, original: null },
      { kind: "adjustment", state: "posted", version: 2, original: "transfer" }]);
  expect(db.prepare(`SELECT ordinal,packaging,entered_unit,base_unit,numerator,denominator,base,snapshot FROM document_lines
    WHERE document='receipt' ORDER BY ordinal`).safeIntegers().all()).toEqual([
    { ordinal: 0n, packaging: f.simplePackage, entered_unit: f.pack, base_unit: f.unit, numerator: 2n, denominator: 1n, base: 6000n,
      snapshot: (prior.movements[0] as {snapshot: string}).snapshot },
    { ordinal: 1n, packaging: f.variantPackage, entered_unit: f.pack, base_unit: f.unit, numerator: 3n, denominator: 1n, base: 6000n,
      snapshot: (prior.movements[1] as {snapshot: string}).snapshot },
  ]);
  expect(execute({ op: "details", document: "receipt" }).rows).toEqual(f.receiptLines);
  for (const id of ["draft", "cancelled"]) expect(execute({ op: "details", document: id }).rows).toEqual([f.unresolved]);
  expect(db.prepare("SELECT id,location,state,version,adjustment FROM count_sessions ORDER BY rowid").all()).toEqual([
    { id: "count-posted", location: "a", state: "posted", version: 4, adjustment: "count-posted" },
    { id: "count-empty", location: null, state: "posted", version: 3, adjustment: "count-empty" },
    { id: "count-cancelled", location: null, state: "cancelled", version: 2, adjustment: null },
    { id: "count-open", location: "a", state: "draft", version: 1, adjustment: null },
    { id: "count-reviewed", location: "b", state: "review", version: 3, adjustment: null },
  ]);
  expect(db.prepare("SELECT base,direction FROM document_lines WHERE document='count-posted' ORDER BY ordinal").all())
    .toEqual([{ base: 6000, direction: null }, { base: 0, direction: "DECREASE" }]);
  expect(execute({ op: "details", document: "count-posted" }).rows).toEqual(expect.arrayContaining([
    { item: f.item, expected: "6000", counted: "6000" }, { item: f.variantItem, expected: "6000", counted: "0" },
  ]));
  expect(db.prepare("SELECT qty FROM balances WHERE item=? AND location='b'").pluck().get(f.item)).toBe(0);
  expect(db.prepare("SELECT qty FROM balances WHERE item=? AND location='never'").get(f.item)).toBeUndefined();
  const replayed = [f.command("receipt"), f.reverse, f.command("count-posted", 3), f.command("count-empty", 2)];
  expect(replayed.map(input => execute(input).id)).toEqual(["receipt", "inverse", "count-posted", "count-empty"]);
  expect(operations.execute("actor", { op: "post", document: "receipt", version: 1, command: "saved-receipt" }, "document"))
    .toEqual({ id: "receipt" });
  expect(state()).toEqual(prior);
  const issue = execute({ op: "draft", kind: "issue", lines: [{ item: f.item, quantity: "1", location: "a" }] }).id!;
  expect(() => execute(f.command(issue))).toThrow("LOCATION_LOCKED");
  expect(execute(f.command("count-reviewed", 3))).toEqual({ id: "count-reviewed" });
  expect(db.prepare("SELECT 1 FROM movements WHERE document='count-reviewed'").get()).toBeUndefined();
  execute({ op: "cancel", document: "count-open", version: 1 });
  expect(execute(f.command(issue))).toEqual({ id: issue });
});

it("rejects UPDATE, DELETE and both movement replacement keys with recursive triggers disabled", () => {
  const f = populateV8();
  upgrade();
  db.pragma("recursive_triggers=OFF");
  const before = rows("movements");
  const draft = execute({ op: "draft", kind: "receipt", lines: f.receiptLines }).id!;
  expect(() => db.prepare("UPDATE movements SET delta=1 WHERE id=?").run(f.moveId)).toThrow("posted movement");
  expect(() => db.prepare("DELETE FROM movements WHERE id=?").run(f.moveId)).toThrow("posted movement");
  expect(() => db.prepare("INSERT OR REPLACE INTO movements VALUES(?,?,0,?,'a',1,'{}')")
    .run(f.moveId, draft, f.item)).toThrow("posted movement");
  expect(() => db.prepare("INSERT OR REPLACE INTO movements(document,line,item,location,delta,snapshot) VALUES('receipt',0,?,'a',1,'{}')")
    .run(f.item)).toThrow("posted movement");
  expect(rows("movements")).toEqual(before);
});

it("rejects orphan historical references before mutation and keeps v8 verifiable after repair", () => {
  populateV8();
  db.pragma("foreign_keys=OFF");
  db.exec("UPDATE count_locks SET document='missing' WHERE location='a'");
  expect(upgrade).toThrow(/count_locks references documents \(rowid 1\)/);
  expect(rows("schema_migrations")).toHaveLength(8);
  db.exec("UPDATE count_locks SET document='count-open' WHERE location='a'");
  expect(verifyDatabase(db)).toBe(8);
  upgrade();
  expect(verifyDatabase(db)).toBe(9);
});

it("recovers exact quantity from an opaque legacy snapshot and leaves conversion metadata unknown", () => {
  const { item } = populateV8();
  const source = { item, location: "a", quantity: "0.125" };
  db.prepare("INSERT INTO documents(id,kind,state,lines) VALUES('opaque','receipt','draft',?)").run(JSON.stringify([source]));
  db.prepare("INSERT INTO movements(document,line,item,location,delta,snapshot) VALUES('opaque',0,?,'a',125,?)")
    .run(item, "  legacy snapshot  ");
  db.exec("UPDATE documents SET state='posted' WHERE id='opaque'");
  upgrade();
  expect(db.prepare(`SELECT entered_unit,base_unit,numerator,denominator,base,snapshot
    FROM document_lines WHERE document='opaque'`).safeIntegers().get()).toEqual({
    entered_unit: null, base_unit: null, numerator: null, denominator: null, base: 125n, snapshot: "  legacy snapshot  ",
  });
});

it("rejects an active historical count with a missing lock and enforces the v9 lock at commit", () => {
  populateV8();
  db.exec("DELETE FROM count_locks WHERE document='count-open'");
  expect(upgrade).toThrow("Migration v9, count-open: active count must have exactly one lock");
  expect(verifyDatabase(db)).toBe(8);
  db.exec("INSERT INTO count_locks VALUES('a','count-open')");
  upgrade();
  expect(() => db.exec("DELETE FROM count_locks WHERE document='count-open'")).toThrow("FOREIGN KEY constraint failed");
  expect(verifyDatabase(db)).toBe(9);
});

it("rolls back an unmappable posted line and retains the verified pre-upgrade backup", () => {
  const f = populateV8();
  db.prepare("INSERT INTO documents(id,kind,state,lines) VALUES('bad','receipt','posted',?)").run(JSON.stringify([f.receiptLines[0]]));
  const before = state([...sameTables, "documents", "schema_migrations", "app_metadata"]);
  expect(upgrade).toThrow("Migration v9, bad line 0: posted movements do not match document type and locations");
  expect(state([...sameTables, "documents", "schema_migrations", "app_metadata"])).toEqual(before);
  expect(verifyDatabase(db)).toBe(8);
  verifyRestorableSnapshot(join(backupDir(), readdirSync(backupDir())[0]), join(root, "verify"));
});

it("rolls back late failure, reopens the original v8 file and upgrades a staged backup and retry", () => {
  populateV8();
  const tables = [...sameTables, "documents", "document_items", "schema_migrations", "app_metadata"];
  const v8 = state(tables);
  db.exec(`CREATE TEMP TRIGGER fail_v9 BEFORE INSERT ON schema_migrations
    WHEN NEW.version=9 BEGIN SELECT RAISE(ABORT,'injected v9 failure'); END`);
  expect(upgrade).toThrow("injected v9 failure");
  db.close();
  db = new Database(filename());
  expect(verifyDatabase(db)).toBe(8);
  expect(state(tables)).toEqual(v8);
  const saved = join(backupDir(), readdirSync(backupDir())[0]);
  const backup = readFileSync(join(saved, "warehouse.sqlite"));
  const staged = stageRestore(saved, root);
  const restored = new Database(join(root, staged, "warehouse.sqlite"));
  try {
    expect(verifyDatabase(restored)).toBe(9);
    for (const table of sameTables) {
      expect(restored.prepare(`SELECT * FROM ${table} ORDER BY rowid`).safeIntegers().all()).toEqual(v8[table]);
    }
  } finally {
    restored.close();
  }
  expect(readFileSync(join(saved, "warehouse.sqlite"))).toEqual(backup);
  upgrade();
  expect(verifyDatabase(db)).toBe(9);
  expect(state()).toEqual(Object.fromEntries(sameTables.map(table => [table, v8[table]])));
});
