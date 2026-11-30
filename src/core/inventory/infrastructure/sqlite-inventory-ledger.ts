import type Database from "better-sqlite3";
import { AppError } from "../../shared/errors/app-error";
import type { InventoryLedgerReader, MovementQuery } from "../application/ledger-reader";
import type { StockBalanceRequest } from "../application/query-contracts";
import type { StockBalanceDelta } from "../domain/StockMovementPlan";
import type { StockDocumentType } from "../../../shared/inventory/operations";

interface Movement {
  movementId: bigint;
  documentId: string;
  itemId: string;
  locationId: string;
  delta: bigint;
  snapshot: string;
}

interface Discrepancy extends StockBalanceRequest {
  onHand: bigint | null;
  ledger: bigint | null;
}

function integer(value: unknown): bigint {
  if (typeof value !== "bigint") throw new AppError("بيانات سجل المخزون غير صالحة", "INVALID_LEDGER");
  return value;
}

/** Shared by application reads and the legacy commands on the caller's connection. */
export function createSqliteInventoryLedger(db: Database.Database) {
  function listMovements({ itemId, locationId, beforeMovementId, limit, includeDocument }: MovementQuery) {
    const clauses = ["item = ?"];
    const params: (string | number | bigint)[] = [itemId];
    if (locationId !== undefined) {
      clauses.push("location = ?");
      params.push(locationId);
    }
    if (beforeMovementId !== undefined) {
      clauses.push("id < ?");
      params.push(beforeMovementId);
    }
    const movements = db.prepare<typeof params, Movement>(`
      SELECT id AS movementId, document AS documentId, item AS itemId, location AS locationId, delta, snapshot
      FROM movements WHERE ${clauses.join(" AND ")} ORDER BY id DESC LIMIT ?
    `).safeIntegers().all(...params, limit).map(row => ({ ...row, delta: integer(row.delta) }));
    if (!includeDocument || !movements.length) return movements;
    const ids = [...new Set(movements.map(row => row.documentId))];
    const metadata = db.prepare<[string], {
      id: string; type: StockDocumentType; actorId: string | null; at: string | null;
    }>(`
      WITH selected AS (
        SELECT d.id,upper(coalesce(o.kind,d.kind)) type,
          CASE WHEN d.original IS NULL THEN 'post' ELSE 'reverse' END action
        FROM documents d LEFT JOIN documents o ON o.id=d.original
        WHERE d.id IN (SELECT value FROM json_each(?))
      ), events AS (
        SELECT a.target,max(a.id) id FROM audit a
        JOIN selected d ON d.id=a.target AND d.action=a.action GROUP BY a.target
      )
      SELECT d.id,d.type,a.actor actorId,a.at FROM selected d
      LEFT JOIN events e ON e.target=d.id LEFT JOIN audit a ON a.id=e.id
    `).all(JSON.stringify(ids));
    const documents = new Map(metadata.map(row => [row.id, row]));
    return movements.map(row => {
      const doc = documents.get(row.documentId);
      return { ...row, documentType: doc?.type ?? null,
        posted: doc?.actorId && doc.at ? { actorId: doc.actorId, at: doc.at } : null };
    });
  }

  function movementsForCompensation(id: string) {
    return db.prepare<[string], StockBalanceDelta & { line: bigint; snapshot: string }>(`
      SELECT line, item AS itemId, location AS locationId, delta, snapshot
      FROM movements WHERE document=? ORDER BY id DESC
    `).safeIntegers().all(id).map(row => ({ ...row, line: Number(row.line), delta: integer(row.delta) }));
  }

  function* balanceDeltas(id: string): Iterable<StockBalanceDelta> {
    const rows = db.prepare<[string], StockBalanceDelta>(`
      SELECT item AS itemId, location AS locationId, delta FROM movements WHERE document=?
    `).safeIntegers().iterate(id);
    for (const row of rows) yield { ...row, delta: integer(row.delta) };
  }

  function ledgerTotals(identity?: StockBalanceRequest) {
    const where = identity ? "WHERE item=? AND location=?" : "";
    const params = identity ? [identity.itemId, identity.locationId] : [];
    const totals = new Map<string, { itemId: string; locationId: string; ledger: bigint }>();
    for (const row of db.prepare<string[], { item: string; location: string; delta: unknown }>(
      `SELECT item, location, delta FROM movements ${where}`,
    ).safeIntegers().iterate(...params)) {
      const key = JSON.stringify([row.item, row.location]);
      const ledger = (totals.get(key)?.ledger ?? 0n) + integer(row.delta);
      totals.set(key, { itemId: row.item, locationId: row.location, ledger });
    }
    return totals;
  }

  function findDiscrepancies(identity?: StockBalanceRequest): Discrepancy[] {
    const totals = ledgerTotals(identity);
    const where = identity ? "WHERE item=? AND location=?" : "";
    const params = identity ? [identity.itemId, identity.locationId] : [];
    const differences: Discrepancy[] = [];
    for (const row of db.prepare<string[], { item: string; location: string; qty: unknown }>(
      `SELECT item, location, qty FROM balances ${where}`,
    ).safeIntegers().iterate(...params)) {
      const key = JSON.stringify([row.item, row.location]);
      const ledger = totals.get(key)?.ledger ?? null;
      const onHand = integer(row.qty);
      if (onHand !== ledger) differences.push({ itemId: row.item, locationId: row.location, onHand, ledger });
      totals.delete(key);
    }
    for (const row of totals.values()) differences.push({ ...row, onHand: null });
    return differences.sort((a, b) => {
      if (a.itemId !== b.itemId) return a.itemId < b.itemId ? -1 : 1;
      if (a.locationId === b.locationId) return 0;
      return a.locationId < b.locationId ? -1 : 1;
    });
  }

  const reader = {
    listMovements,
    verifyBalance(identity) {
      return findDiscrepancies(identity)[0] ?? null;
    },
  } satisfies InventoryLedgerReader;
  return { ...reader, ledgerTotals, findDiscrepancies, movementsForCompensation, balanceDeltas };
}
