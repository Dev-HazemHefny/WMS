import type Database from "better-sqlite3";
import type {
  CountSessionSummary, DocumentLineDetail, DocumentSummary, OperationPage, StockItemInfo, StockOperationEvent,
} from "../../../shared/inventory/operations";
import type { StockOperationReader } from "../application/stock-operation-reads";
import type { StockPostingRepository } from "../application/stock-posting-ports";
import { readConversionSnapshot } from "./conversion-snapshot";

// V9 indexes documents.original through its UNIQUE constraint. Pin this lookup
// so statistics from many original=NULL rows cannot turn it into a repeated scan.
const documents = `SELECT d.id,upper(coalesce(o.kind,d.kind)) type,upper(d.state) status,d.version,
  d.original originalDocumentId,r.id compensationDocumentId,c.id countSessionId
  FROM documents d LEFT JOIN documents o ON o.id=d.original
  LEFT JOIN documents r INDEXED BY sqlite_autoindex_documents_2 ON r.original=d.id AND r.state='posted'
  LEFT JOIN count_sessions c ON c.adjustment=coalesce(d.original,d.id)`;
const counts = `SELECT c.id,upper(c.state) status,c.version,c.location,
  c.adjustment adjustmentDocumentId,upper(d.state) adjustmentStatus
  FROM count_sessions c LEFT JOIN documents d ON d.id=c.adjustment`;

type DocumentRow = Omit<DocumentSummary, "isCompensation">;

function summary(row: DocumentRow): DocumentSummary {
  return { ...row, isCompensation: row.originalDocumentId !== null };
}

function takePage<T, R>(rows: readonly (T & { cursor: string })[], limit: number, map: (row: T) => R): OperationPage<R> {
  const items = rows.slice(0, limit).map(({ cursor: _cursor, ...row }) => map(row as T));
  return { items, nextCursor: rows.length > limit ? rows[limit - 1].cursor : null };
}

export function createSqliteStockOperationReader(
  db: Database.Database,
  repository: Pick<StockPostingRepository, "adjustmentReason" | "expectedCounts" | "reviewedCounts">,
): StockOperationReader {
  type LifecycleEvent = StockOperationEvent & { target: string; action: string };
  const lifecycleQuery = db.prepare<[string, string | null], LifecycleEvent>(`
    SELECT target,action,actor actorId,at FROM audit
    WHERE target IN (?,?) AND action IN ('draft','count','review','post','cancel','reverse')
    GROUP BY target,action HAVING max(id) IS NOT NULL`);
  function lifecycleEvents(id: string, related: string | null = null) {
    // SQLite takes actor and at from the row selected by the single MAX(id).
    const events = lifecycleQuery.all(id, related);
    return (target: string | null, action: string): StockOperationEvent | null => {
      const row = events.find(event => event.target === target && event.action === action);
      return row ? { actorId: row.actorId, at: row.at } : null;
    };
  }
  const itemInfoQuery = db.prepare<[string], StockItemInfo & { item: string }>(`
    SELECT s.id item,p.id productId,p.name productName,v.id variantId,v.name variantName,coalesce(v.sku,p.sku) sku
    FROM stock_items s LEFT JOIN product_variants v ON v.id=s.variant_id
    JOIN products p ON p.id=coalesce(s.product_id,v.product_id)
    WHERE s.id IN (SELECT value FROM json_each(?))`);
  function itemLabels(items: ReadonlySet<string>) {
    const labels = new Map<string, StockItemInfo>();
    const ids = [...items];
    const batchSize = 250;
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      for (const { item, ...info } of itemInfoQuery.all(JSON.stringify(ids.slice(offset, offset + batchSize)))) {
        labels.set(item, info);
      }
    }
    return labels;
  }
  function reviewedUnits(review: { snapshot: string; base: bigint } | undefined) {
    try {
      if (review) {
        const { enteredUnit, baseUnit } = readConversionSnapshot(review.snapshot, review.base);
        return { reviewedUnitId: enteredUnit, reviewedBaseUnitId: baseUnit };
      }
    } catch {
      // Preserve the stored review and variance if historical conversion metadata is unusable.
    }
    return { reviewedUnitId: null, reviewedBaseUnitId: null };
  }

  return {
    getDocument(id) {
      const row = db.prepare<[string], DocumentRow>(`${documents} WHERE d.id=?`).get(id);
      if (!row) return;
      const rows = db.prepare<[string], Omit<DocumentLineDetail, "itemInfo" | "sourceLocationId" | "destinationLocationId">>(`
        SELECT ordinal,item,coalesce(source,unresolved_source) location,
          coalesce(destination,unresolved_destination) destination,quantity,packaging,
          coalesce(direction,input_adjustment) direction,entered_unit enteredUnit,base_unit baseUnit,
          CAST(numerator AS TEXT) numerator,CAST(denominator AS TEXT) denominator,CAST(base AS TEXT) baseThousandths,snapshot
        FROM document_lines WHERE document=? ORDER BY ordinal`).all(id);
      const labels = itemLabels(new Set(rows.map(line => line.item)));
      const lines = rows.map(line => {
        const compensation = row.originalDocumentId !== null;
        const outgoing = row.type === "ISSUE" ? !compensation
          : row.type === "RECEIPT" ? compensation : line.direction === null ? null : line.direction === "DECREASE";
        return {
          ...line,
          itemInfo: labels.get(line.item) ?? null,
          sourceLocationId: row.type === "TRANSFER" ? (compensation ? line.destination : line.location)
            : outgoing === true ? line.location : null,
          destinationLocationId: row.type === "TRANSFER" ? (compensation ? line.location : line.destination)
            : outgoing === false ? line.location : null,
        };
      });
      const movements = db.prepare<[string], { item: string; location: string; deltaThousandths: string }>(
        "SELECT item,location,CAST(delta AS TEXT) deltaThousandths FROM movements WHERE document=? ORDER BY id",
      ).all(id).map(movement => ({ ...movement }));
      const event = lifecycleEvents(id, row.compensationDocumentId);
      return {
        ...summary(row), lines, movements,
        reason: row.type === "ADJUSTMENT" ? repository.adjustmentReason(row.originalDocumentId ?? id) ?? null : null,
        created: event(id, row.originalDocumentId ? "reverse" : row.countSessionId ? "post" : "draft"),
        posted: event(id, row.originalDocumentId ? "reverse" : "post"),
        cancelled: event(id, "cancel"),
        reversed: event(row.compensationDocumentId, "reverse"),
      };
    },
    listDocuments(limit, offset) {
      return db.prepare<[number, number], DocumentRow>(`${documents} ORDER BY d.rowid DESC LIMIT ? OFFSET ?`)
        .all(limit, offset).map(summary);
    },
    getCountSession(id) {
      const row = db.prepare<[string], CountSessionSummary>(`${counts} WHERE c.id=?`).get(id);
      if (!row) return;
      const expected = repository.expectedCounts(id);
      const reviewed = repository.reviewedCounts(id);
      const inputs = db.prepare<[string], { item: string; quantity: string; packaging: string | null }>(
        "SELECT item,quantity,packaging FROM count_lines WHERE document=? ORDER BY ordinal",
      ).all(id);
      const actual = new Map(inputs.map(({ item, ...quantity }) => [item, quantity]));
      const items = new Set([...expected.keys(), ...actual.keys(), ...reviewed.keys()]);
      const labels = itemLabels(items);
      const lines = Array.from(items, item => {
        const expectedBase = expected.get(item) ?? 0n;
        const review = reviewed.get(item);
        return {
          item, itemInfo: labels.get(item) ?? null, expectedThousandths: expectedBase.toString(), actual: actual.get(item) ?? null,
          reviewedThousandths: review?.base.toString() ?? null, reviewedSnapshot: review?.snapshot ?? null,
          ...reviewedUnits(review),
          varianceThousandths: review ? (review.base - expectedBase).toString() : null,
        };
      });
      const warehouseId = row.location
        ? db.prepare<[string], { warehouse: string }>("SELECT warehouse FROM locations WHERE id=?").get(row.location)?.warehouse ?? null
        : null;
      const adjustmentHasMovements = row.adjustmentDocumentId
        ? Boolean(db.prepare("SELECT 1 FROM movements WHERE document=? LIMIT 1").get(row.adjustmentDocumentId))
        : null;
      const event = lifecycleEvents(id);
      return { ...row, warehouseId, lines, adjustmentHasMovements, started: event(id, "count"), reviewed: event(id, "review"),
        posted: event(id, "post"), cancelled: event(id, "cancel") };
    },
    listCountSessions(limit, offset) {
      return db.prepare<[number, number], CountSessionSummary>(`${counts} ORDER BY c.rowid DESC LIMIT ? OFFSET ?`)
        .all(limit, offset);
    },
    pageDocuments({ cursor, limit = 50, type, status, search, from, to }) {
      const where: string[] = [];
      const args: (string | number | bigint)[] = [];
      const creationEvents = from || to ? `WITH creation_events AS MATERIALIZED (
        SELECT target,action FROM audit WHERE action IN ('draft','post','reverse')
        ${from ? "AND date(at)>=?" : ""} ${to ? "AND date(at)<=?" : ""}
      )` : "";
      if (from) args.push(from);
      if (to) args.push(to);
      if (cursor) { where.push("d.rowid < ?"); args.push(BigInt(cursor)); }
      if (type) { where.push("upper(coalesce(o.kind,d.kind))=?"); args.push(type); }
      if (status) { where.push("d.state=?"); args.push(status.toLowerCase()); }
      if (search) {
        where.push(`(instr(d.id,?)>0 OR instr(d.original,?)>0 OR instr(r.id,?)>0 OR instr(c.id,?)>0 OR EXISTS
          (SELECT 1 FROM document_lines l JOIN stock_items s ON l.item=s.id
           LEFT JOIN products p ON p.id=s.product_id LEFT JOIN product_variants v ON v.id=s.variant_id
           WHERE l.document=d.id AND (instr(l.item,?)>0 OR instr(lower(coalesce(v.sku,p.sku)),lower(?))>0)))`);
        args.push(search, search, search, search, search, search);
      }
      if (creationEvents) {
        where.push(`(d.id, CASE WHEN d.original IS NOT NULL THEN 'reverse' WHEN c.id IS NOT NULL THEN 'post' ELSE 'draft' END)
          IN (SELECT target,action FROM creation_events)`);
      }
      const query = documents.replace("SELECT d.id", "SELECT CAST(d.rowid AS TEXT) cursor,d.id");
      const rows = db.prepare<typeof args, DocumentRow & { cursor: string }>(
        `${creationEvents} ${query} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY d.rowid DESC LIMIT ?`,
      ).all(...args, limit + 1);
      return takePage(rows, limit, summary);
    },
    pageCountSessions({ cursor, limit = 50, status, search }) {
      const where: string[] = [];
      const args: (string | number | bigint)[] = [];
      if (cursor) { where.push("c.rowid < ?"); args.push(BigInt(cursor)); }
      if (status) { where.push("c.state=?"); args.push(status.toLowerCase()); }
      if (search) { where.push("(instr(c.id,?)>0 OR instr(c.location,?)>0)"); args.push(search, search); }
      const query = counts.replace("SELECT c.id", "SELECT CAST(c.rowid AS TEXT) cursor,c.id");
      const rows = db.prepare<typeof args, CountSessionSummary & { cursor: string }>(
        `${query} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.rowid DESC LIMIT ?`,
      ).all(...args, limit + 1);
      return takePage<CountSessionSummary, CountSessionSummary>(rows, limit, row => row);
    },
  };
}
