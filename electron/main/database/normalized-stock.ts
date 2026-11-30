import type Database from "better-sqlite3";
import { isDeepStrictEqual } from "node:util";
import { readConversionSnapshot } from "../../../src/core/inventory/infrastructure/conversion-snapshot";
import { createSqliteInventoryLedger } from "../../../src/core/inventory/infrastructure/sqlite-inventory-ledger";
import { finishNormalizedStock, prepareNormalizedStock } from "./normalized-stock-schema";

type LegacyDocument = {
  rowid: bigint;
  id: string;
  kind: "receipt" | "issue" | "transfer" | "count" | "reversal";
  state: "draft" | "review" | "posted" | "cancelled";
  version: bigint;
  original: string | null;
  lines: string;
};
type LegacyLine = {
  item: string;
  location: string;
  destination?: string;
  quantity: string;
  packaging?: string;
  adjustment?: "INCREASE" | "DECREASE";
};
type LegacyMovement = { id: bigint; line: bigint; item: string; location: string; delta: bigint; snapshot: string };
type Review = { item: string; base: bigint; snapshot: string };

function reject(record: string, invariant: string): never {
  throw new Error(`Migration v9, ${record}: ${invariant}`);
}

function parseLines(doc: LegacyDocument): LegacyLine[] {
  let lines: unknown;
  try { lines = JSON.parse(doc.lines); } catch { reject(doc.id, "invalid document input JSON"); }
  if (!Array.isArray(lines)) reject(doc.id, "document inputs must be an array");
  return lines.map((line: LegacyLine, index) => {
    if (!line || typeof line !== "object" || typeof line.item !== "string" || typeof line.location !== "string"
      || typeof line.quantity !== "string" || (line.destination !== undefined && typeof line.destination !== "string")
      || (line.packaging !== undefined && typeof line.packaging !== "string")
      || (line.adjustment !== undefined && !["INCREASE", "DECREASE"].includes(line.adjustment))
      || Object.keys(line).some(key => !["item", "location", "destination", "quantity", "packaging", "adjustment"].includes(key))) {
      reject(`${doc.id} line ${index}`, "invalid historical input fields");
    }
    return line;
  });
}

function validateMovements(doc: LegacyDocument, lines: LegacyLine[], movements: LegacyMovement[]) {
  const byLine = new Map<number, LegacyMovement[]>();
  for (const move of movements) {
    const line = lines[Number(move.line)];
    if (doc.state !== "posted" || !line || move.item !== line.item
      || (move.location !== line.location && move.location !== line.destination)) {
      reject(`movement ${move.id} / ${doc.id} line ${move.line}`, "movement has no matching posted input");
    }
    const key = Number(move.line);
    const group = byLine.get(key) ?? [];
    group.push(move);
    byLine.set(key, group);
  }
  if (doc.state !== "posted" || doc.kind === "count" || doc.kind === "reversal") return byLine;
  if (!lines.length) reject(doc.id, "posted stock document has no inputs");
  for (const [index, line] of lines.entries()) {
    const group = byLine.get(index) ?? [];
    const source = group.find(move => move.location === line.location);
    const destination = group.find(move => move.location === line.destination);
    const transfer = doc.kind === "transfer";
    if (!source || group.length !== (transfer ? 2 : 1)
      || (transfer ? !destination || source.delta >= 0n || source.delta !== -destination.delta
        || source.snapshot !== destination.snapshot : line.destination !== undefined
        || (doc.kind === "receipt" ? source.delta <= 0n : source.delta >= 0n))) {
      reject(`${doc.id} line ${index}`, "posted movements do not match document type and locations");
    }
  }
  return byLine;
}

/** Compare projections in both directions. Each projection includes its stable key. */
function verifyExact(db: Database.Database, label: string, before: string, after: string) {
  for (const [left, right] of [[before, after], [after, before]]) {
    const row = db.prepare(`SELECT * FROM (${left}) EXCEPT SELECT * FROM (${right}) LIMIT 1`).safeIntegers().raw().get();
    if (row) reject(label, "persisted values differ at " + JSON.stringify(row, (_, value) =>
      typeof value === "bigint" ? value.toString() : value));
  }
}

function* historicalDocuments(db: Database.Database): Iterable<LegacyDocument> {
  const batch = db.prepare<[bigint, number], LegacyDocument>(
    "SELECT rowid,* FROM legacy_documents WHERE rowid>=? ORDER BY rowid LIMIT ?",
  ).safeIntegers();
  const maxRowId = 9223372036854775807n;
  let start = -maxRowId - 1n;
  // better-sqlite3 forbids writes while a statement iterator is open.
  for (let page = batch.all(start, 256); page.length; page = batch.all(start, 256)) {
    yield* page;
    const last = page[page.length - 1].rowid;
    if (last === maxRowId) return;
    start = last + 1n;
  }
}

export function normalizeStock(db: Database.Database): void {
  const ledger = createSqliteInventoryLedger(db);
  const reconciliation = ledger.findDiscrepancies();
  db.exec(`
    CREATE TEMP TABLE v9_original_balances AS SELECT rowid AS original_rowid,* FROM balances;
    CREATE TEMP TABLE v9_original_audit AS SELECT * FROM audit;
    ${prepareNormalizedStock}
  `);

  const original = db.prepare<[string], LegacyDocument>("SELECT rowid,* FROM legacy_documents WHERE id=?").safeIntegers();
  const compensation = db.prepare<[string], { id: string }>("SELECT id FROM legacy_documents WHERE original=? AND state='posted'");
  const locations = db.prepare("SELECT 1 FROM locations WHERE id=?");
  const items = db.prepare("SELECT 1 FROM stock_items WHERE id=?");
  const movementRows = db.prepare<[string], LegacyMovement>(
    "SELECT id,line,item,location,delta,snapshot FROM legacy_movements WHERE document=? ORDER BY id",
  ).safeIntegers();
  const reviews = db.prepare<[string], Review>("SELECT item,base,snapshot FROM legacy_reviewed_counts WHERE document=?").safeIntegers();
  const locks = db.prepare<[string], { location: string }>("SELECT location FROM legacy_count_locks WHERE document=?");
  const expected = db.prepare<[string], { item: string }>("SELECT item FROM legacy_count_expected WHERE document=?");
  const document = db.prepare("INSERT INTO documents(rowid,id,kind,state,version,original) VALUES(?,?,?,?,?,?)");
  const session = db.prepare("INSERT INTO count_sessions(rowid,id,location,state,version,adjustment) VALUES(?,?,?,?,?,?)");
  const documentLine = db.prepare(`INSERT INTO document_lines(
    document,ordinal,item,source,unresolved_source,destination,unresolved_destination,quantity,packaging,input_adjustment,
    entered_unit,base_unit,numerator,denominator,base,direction,snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const countLine = db.prepare(`INSERT INTO count_lines(
    document,ordinal,item,source,unresolved_source,destination,unresolved_destination,quantity,packaging,input_adjustment)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);

  // Self-referencing compensation links can point to a document with a higher historical rowid.
  db.pragma("defer_foreign_keys=ON");
  for (const doc of historicalDocuments(db)) {
    if (!doc.id || typeof doc.version !== "bigint" || doc.version <= 0n) {
      reject(doc.id ?? "documents", "invalid document ID or version");
    }
    const lines = parseLines(doc);
    const movements = movementRows.all(doc.id);
    const byLine = validateMovements(doc, lines, movements);
    const reviewed = new Map(reviews.all(doc.id).map(row => [row.item, row]));
    const locked = locks.all(doc.id);
    const expectedItems = expected.all(doc.id);
    const isCount = doc.kind === "count";
    if (!isCount && (reviewed.size || locked.length || expectedItems.length || doc.state === "review")) {
      reject(doc.id, "count records or review state on a stock document");
    }
    let compensatedCount = false;
    if (doc.kind === "reversal") {
      const target = doc.original && original.get(doc.original);
      if (!target || target.original !== null || target.kind === "reversal" || target.state !== "posted" || doc.state !== "posted"
        || !isDeepStrictEqual(lines, parseLines(target))) reject(doc.id, "invalid historical compensation link or inputs");
      compensatedCount = target.kind === "count";
      const inverse = new Map(movementRows.all(target.id).map(move => [`${move.line}:${move.location}`, move]));
      if (inverse.size !== movements.length || movements.some(move => {
        const prior = inverse.get(`${move.line}:${move.location}`);
        return !prior || move.item !== prior.item || move.delta !== -prior.delta || move.snapshot !== prior.snapshot;
      })) reject(doc.id, `movements do not exactly compensate ${target.id}`);
      if (compensatedCount) for (const row of reviews.all(target.id)) reviewed.set(row.item, row);
    } else if (doc.original !== null) {
      reject(doc.id, "original reference on a non-compensation document");
    }

    const reversed = compensation.get(doc.id);
    if (!isCount || doc.state === "posted") {
      const kind = isCount || doc.kind === "reversal" ? "adjustment" : doc.kind;
      document.run(doc.rowid, doc.id, kind, reversed ? "reversed" : doc.state, doc.version, doc.original);
    }
    if (isCount) {
      const active = doc.state === "draft" || doc.state === "review";
      if (locked.length !== Number(active)) reject(doc.id, "active count must have exactly one lock and closed counts must have none");
      const knownLocations = new Set([
        ...locked.map(row => row.location),
        ...lines.map(line => line.location).filter(id => locations.get(id)),
        ...movements.map(move => move.location),
      ]);
      if (knownLocations.size > 1 || lines.some(line => line.destination !== undefined
        || (active && !locations.get(line.location)))) {
        reject(doc.id, "count inputs and lock disagree on the exact location");
      }
      const location = knownLocations.values().next().value ?? null;
      session.run(doc.rowid, doc.id, location, doc.state, doc.version, doc.state === "posted" ? doc.id : null);
      if (doc.state === "review" || doc.state === "posted" || reviewed.size) {
        const counted = new Set(lines.map(line => line.item));
        if (counted.size !== lines.length || counted.size !== reviewed.size
          || [...counted].some(item => !reviewed.has(item)) || expectedItems.some(row => !counted.has(row.item))) {
          reject(doc.id, "counted inputs, expected items and reviewed quantities disagree");
        }
      }
    }

    for (const [index, line] of lines.entries()) {
      const record = `${doc.id} line ${index}`;
      if (!items.get(line.item)) reject(record, `unknown StockItem ${line.item}`);
      const source = locations.get(line.location) ? line.location : null;
      const destination = line.destination && locations.get(line.destination) ? line.destination : null;
      const inputs = [doc.id, index, line.item, source, source === null ? line.location : null,
        destination, destination === null ? line.destination ?? null : null, line.quantity, line.packaging ?? null, line.adjustment ?? null];
      if (isCount) countLine.run(...inputs);
      if (isCount && doc.state !== "posted") continue;
      const move = byLine.get(index)?.find(row => row.location === line.location);
      const review = reviewed.get(line.item);
      if (doc.state === "posted" && ((!isCount && source === null) || (line.destination !== undefined && destination === null))) {
        reject(record, "posted input has an unknown location");
      }
      if (isCount && move && move.snapshot !== review?.snapshot) reject(record, "count movement differs from reviewed snapshot");
      const fallbackBase = review?.base ?? (move ? (move.delta < 0n ? -move.delta : move.delta) : null);
      try {
        const conversion = readConversionSnapshot(move?.snapshot ?? review?.snapshot ?? null, fallbackBase);
        const direction = isCount || doc.kind === "reversal"
          ? move ? (move.delta > 0n ? "INCREASE" : "DECREASE") : null
          : line.adjustment ?? null;
        documentLine.run(...inputs, conversion.enteredUnit, conversion.baseUnit, conversion.numerator,
          conversion.denominator, conversion.base, direction, conversion.snapshot);
      } catch (error) {
        reject(record, error instanceof Error ? error.message : String(error));
      }
    }
  }

  const exactTables = {
    movements: "id,document,line,item,location,delta,snapshot",
    receipts: "rowid,command,document,fingerprint",
    count_locks: "rowid,location,document",
    count_expected: "rowid,document,item,expected",
    reviewed_counts: "rowid,document,item,base,snapshot",
  };
  for (const [table, columns] of Object.entries(exactTables)) {
    db.exec(`INSERT INTO ${table}(${columns}) SELECT ${columns} FROM legacy_${table}`);
    verifyExact(db, table, `SELECT ${columns} FROM legacy_${table}`, `SELECT ${columns} FROM ${table}`);
  }
  verifyExact(db, "document item references", "SELECT document,item FROM document_items",
    "SELECT document,item FROM document_lines UNION SELECT document,item FROM count_lines");
  const reconstructed = db.prepare<[string], Pick<LegacyDocument, "kind" | "state" | "version" | "lines" | "original">>(
    "SELECT kind,state,version,lines,original FROM inventory_documents WHERE id=?",
  ).safeIntegers();
  for (const doc of historicalDocuments(db)) {
    const stored = reconstructed.get(doc.id);
    if (!stored || stored.kind !== doc.kind || stored.state !== doc.state || stored.version !== doc.version
      || stored.original !== doc.original || !isDeepStrictEqual(JSON.parse(stored.lines), parseLines(doc))) {
      reject(doc.id, "document inputs or header differ after normalization");
    }
  }
  verifyExact(db, "balances", "SELECT * FROM v9_original_balances", "SELECT rowid,* FROM balances");
  verifyExact(db, "audit", "SELECT * FROM v9_original_audit", "SELECT * FROM audit");
  if (!isDeepStrictEqual(ledger.findDiscrepancies(), reconciliation)) reject("balances", "balance-to-ledger reconciliation changed");
  db.exec(`
    DROP TABLE v9_original_balances;
    DROP TABLE v9_original_audit;
    ${finishNormalizedStock}
  `);
}
