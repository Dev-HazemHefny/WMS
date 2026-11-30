import type { InventoryWarehouseGateway } from "../../warehouses/public";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { StockCatalog } from "../../catalog/public";
import {
  commands,
  type StockCommand,
  type StockResult,
} from "../../../shared/ipc/stock";
import { AppError } from "../../shared/errors/app-error";
import { createStockPostingService } from "../application/stock-posting";
import { postingPermission, type PostingCommand } from "../application/stock-posting-command";
import { createSqliteStockPostingRepository } from "./sqlite-stock-posting";
import { createSqliteInventoryLedger } from "./sqlite-inventory-ledger";
import { createStockOperationReads } from "../application/stock-operation-reads";
import { createSqliteStockOperationReader } from "./sqlite-stock-operation-reader";

function isStockPostingCommand(command: StockCommand): command is Extract<StockCommand, PostingCommand> {
  return Object.hasOwn(postingPermission, command.op);
}

function fail(code: string): never {
  throw new AppError(code, code);
}
const permission = {
  barcode: "read",
  directory: "read",
  details: "read",
  branch: "warehouse",
  warehouse: "warehouse",
  location: "warehouse",
  balances: "read",
  history: "read",
  reconcile: "read",
  rebuild: "restore",
  items: "read",
  places: "read",
  documents: "read",
} as const;

export function createInventory(
  db: Database.Database,
  authorize: (actor: string, action: string) => void,
  catalog: StockCatalog,
  warehouses: InventoryWarehouseGateway,
  backupBeforeRepair: ()=>void,
) {
  const ledger = createSqliteInventoryLedger(db);
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  const get = <T>(sql: string, ...args: unknown[]) =>
    db.prepare(sql).get(...args) as T | undefined;
  const rows = (sql: string, ...args: unknown[]) =>
    db.prepare(sql).all(...args) as NonNullable<StockResult["rows"]>;
  const repository = createSqliteStockPostingRepository(db, ledger);
  const transaction = {
    immediate<T>(work: () => T): T {
      return db.transaction(work).immediate();
    },
  };
  const posting = createStockPostingService({ repository, transaction, authorize, catalog, warehouses, newDocumentId: randomUUID });
  const postStock = posting.execute;
  const stockOperations = {
    ...posting,
    ...createStockOperationReads(createSqliteStockOperationReader(db, repository), authorize,
      work => db.transaction(work)()),
  };

  function execute(actor: string, cmd: Exclude<StockCommand, Parameters<typeof postStock>[1]>): StockResult {
    authorize(actor, permission[cmd.op]);
    switch (cmd.op) {
      case "barcode":
        return { rows: [catalog.resolveBarcode(cmd.code)] };
      case "directory": return {rows:warehouses.directory()};
      case "items":
        return {
          rows: rows(
            "SELECT s.id,coalesce(v.sku,p.sku) sku FROM stock_items s LEFT JOIN products p ON p.id=s.product_id LEFT JOIN product_variants v ON v.id=s.variant_id ORDER BY sku",
          ),
        };
      case "places": return {rows:warehouses.places()};
      case "documents":
        return {
          rows: rows(`SELECT id,kind,state,version,lines,original,location FROM inventory_documents legacy
            WHERE kind <> 'adjustment' AND NOT EXISTS (
              SELECT 1 FROM inventory_documents source WHERE source.id=legacy.original AND source.kind='adjustment'
            )
            ORDER BY state IN ('draft','review') DESC,display_order DESC LIMIT 200`),
        };
      case "balances":
        return {
          rows: rows(
            "SELECT item,location,CAST(qty AS TEXT) thousandths FROM balances ORDER BY item,location",
          ),
        };
      case "history":
        return {
          rows: ledger.listMovements({ itemId: cmd.item, limit: 200 })
            .map(({ documentId, locationId, delta, snapshot }) => ({
              document: documentId, location: locationId, thousandths: delta.toString(), snapshot,
            })),
        };
      case "reconcile":
        return { rows: ledger.findDiscrepancies().map(({ itemId, locationId, onHand, ledger }) => ({
          item: itemId, location: locationId, qty: onHand?.toString() ?? null, ledger: ledger?.toString() ?? null,
        })) };
      case "rebuild": {
        const totals = ledger.ledgerTotals();
        if (get("SELECT 1 FROM count_locks LIMIT 1")) fail("LOCATION_LOCKED");
        run("DELETE FROM balances");
        for (const { itemId, locationId, ledger } of totals.values()) {
          if (ledger < 0n || ledger > 9223372036854775807n) fail("INVALID_LEDGER");
          run("INSERT INTO balances VALUES(?,?,?)", itemId, locationId, ledger);
        }
        repository.audit(actor, "rebuild", "balances");
        return { rows: [] };
      }
      case "details": {
        const doc = repository.findDocument(cmd.document) ?? fail("DOCUMENT_NOT_FOUND");
        if(doc.kind==="count")return {rows:rows("SELECT k.item,CAST(e.expected AS TEXT) expected,CAST(c.base AS TEXT) counted FROM (SELECT item FROM count_expected WHERE document=? UNION SELECT item FROM reviewed_counts WHERE document=?) k LEFT JOIN count_expected e ON e.document=? AND e.item=k.item LEFT JOIN reviewed_counts c ON c.document=? AND c.item=k.item",doc.id,doc.id,doc.id,doc.id)};
        return { rows: doc.lines.map(line => ({ ...line })) };
      }
      // Warehouse services own their audit event; do not also emit an Inventory one.
      case "branch": return {id:warehouses.createBranch(actor,cmd.name)};
      case "warehouse": return {id:warehouses.createWarehouse(actor,cmd.branch,cmd.name)};
      case "location": return {id:warehouses.createLocation(actor,cmd.warehouse,cmd.name)};
    }
  }

  function legacyExecute(actor: string, input: StockCommand): StockResult {
    const command = commands.parse(input);
    if (isStockPostingCommand(command)) return { id: postStock(actor, command).id };
    if (command.op === "rebuild") {
      authorize(actor, "restore");
      backupBeforeRepair();
    }
    return transaction.immediate(() => execute(actor, command));
  }
  return Object.assign(legacyExecute, { stockOperations });
}
