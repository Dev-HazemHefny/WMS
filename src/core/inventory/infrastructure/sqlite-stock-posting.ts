import type Database from "better-sqlite3";
import type { StockPostingRepository, StoredDocument } from "../application/stock-posting-ports";
import type { ReplayablePostingCommand } from "../application/stock-posting-command";
import type { StockDocumentLine } from "../domain/StockDocument";
import { readConversionSnapshot } from "./conversion-snapshot";

const inputColumns = "ordinal,item,source,unresolved_source,destination,unresolved_destination,quantity,packaging,input_adjustment";
const conversionColumns = "entered_unit,base_unit,numerator,denominator,base,snapshot";
const reasonPrefix = "adjustment-reason:";
const nextOrder = `(SELECT max(coalesce((SELECT max(rowid) FROM documents),0),
  coalesce((SELECT max(rowid) FROM count_sessions),0))+1)`;

function legacyFingerprint(command: ReplayablePostingCommand): string {
  // Receipts already on disk use the legacy parser's field order.
  return JSON.stringify(command.op === "post"
    ? { op: command.op, document: command.document, version: command.version, command: command.command }
    : { op: command.op, document: command.document, command: command.command });
}

type DocumentProjection = Omit<StoredDocument, "lines"> & { lines: string };

/** All statements use the connection owned by the invoking Inventory command. */
export function createSqliteStockPostingRepository(
  db: Database.Database,
  ledger: Pick<StockPostingRepository, "movementsForCompensation" | "balanceDeltas">,
): StockPostingRepository {
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  const get = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as T | undefined;
  const isCount = (id: string) => Boolean(get("SELECT 1 FROM count_sessions WHERE id=?", id));
  function saveInputs(table: "document_lines" | "count_lines", id: string, lines: readonly StockDocumentLine[]) {
    const insert = db.prepare(`INSERT INTO ${table}(document,ordinal,item,source,destination,quantity,packaging,input_adjustment)
      VALUES(?,?,?,?,?,?,?,?)`);
    for (const [ordinal, line] of lines.entries()) {
      insert.run(id, ordinal, line.item, line.location, line.destination ?? null, line.quantity,
        line.packaging ?? null, line.adjustment ?? null);
    }
  }
  const updateConversion = db.prepare(`UPDATE document_lines SET entered_unit=?,base_unit=?,numerator=?,denominator=?,
    base=?,snapshot=?,direction=input_adjustment WHERE document=? AND ordinal=?`);
  const insertExpected = db.prepare<[string, string]>(`
    INSERT INTO count_expected(document,item,expected)
    SELECT ?,item,qty FROM balances WHERE location=? AND qty>0`);
  const insertReviewed = db.prepare<[string, string, bigint, string]>("INSERT INTO reviewed_counts VALUES(?,?,?,?)");
  function saveConversion(id: string, ordinal: number, snapshot: string, base: bigint) {
    const conversion = readConversionSnapshot(snapshot, base);
    updateConversion.run(conversion.enteredUnit, conversion.baseUnit, conversion.numerator, conversion.denominator,
      conversion.base, snapshot, id, ordinal);
  }
  return {
    findDocument(id) {
      const row = get<DocumentProjection>(
        `SELECT d.id,d.kind,d.canonical_state state,d.version,d.lines,c.location
         FROM inventory_documents d LEFT JOIN count_sessions c ON c.id=d.id WHERE d.id=?`, id);
      if (!row) return undefined;
      const { lines, ...header } = row;
      return {
        ...header,
        // Decode the v9 projection only when the command needs lines, keeping
        // migrated unresolved locations and ordinal order from the view.
        get lines(): readonly StockDocumentLine[] { return JSON.parse(lines); },
      };
    },
    findCountHeader: id => get("SELECT id,state,version,location FROM count_sessions WHERE id=?", id),
    saveCountActuals(id, lines, removals) {
      const remove = db.prepare("DELETE FROM count_lines WHERE item=? AND document=?");
      const update = db.prepare(`UPDATE count_lines SET source=?, unresolved_source=NULL, destination=NULL,
        unresolved_destination=NULL, input_adjustment=NULL, quantity=?, packaging=?
        WHERE item=? AND document=?`);
      const insert = db.prepare(`INSERT INTO count_lines(document,ordinal,item,source,quantity,packaging)
        VALUES(?,?,?,?,?,?)`);
      let ordinal = get<{ next: number }>(
        "SELECT coalesce(max(ordinal),-1)+1 AS next FROM count_lines WHERE document=?", id,
      )!.next;
      for (const item of removals) remove.run(item, id);
      for (const { item, location, quantity, packaging } of lines) {
        if (!update.run(location, quantity, packaging ?? null, item, id).changes) {
          insert.run(id, ordinal++, item, location, quantity, packaging ?? null);
        }
      }
    },
    findReceipt(command) {
      const receipt = get<{ document: string; fingerprint: string }>("SELECT * FROM receipts WHERE command=?", command.command);
      return receipt && { document: receipt.document, matches: receipt.fingerprint === legacyFingerprint(command) };
    },
    createDocument({ id, kind, lines }) {
      run(`INSERT INTO documents(rowid,id,kind,state,original) VALUES(${nextOrder},?,?,'draft',NULL)`, id, kind);
      saveInputs("document_lines", id, lines);
    },
    createCompensation(id, original) {
      run(`INSERT INTO documents(rowid,id,kind,state,original) VALUES(${nextOrder},?,'adjustment','draft',?)`, id, original);
      run(`INSERT INTO document_lines(document,${inputColumns},${conversionColumns},direction)
        SELECT ?,${inputColumns},${conversionColumns},
          CASE direction WHEN 'INCREASE' THEN 'DECREASE' WHEN 'DECREASE' THEN 'INCREASE'
            ELSE CASE (SELECT kind FROM documents WHERE id=document)
              WHEN 'receipt' THEN 'DECREASE' WHEN 'issue' THEN 'INCREASE' WHEN 'transfer' THEN 'INCREASE' END END
        FROM document_lines WHERE document=?`, id, original);
    },
    adjustmentReason(id) {
      // V9 has no document metadata column. Use a dedicated, versioned audit event
      // so even an empty draft has a durable reason and reason edits retain history.
      return get<{ action: string }>(`SELECT action FROM audit
        WHERE target=? AND action GLOB ? ORDER BY id DESC LIMIT 1`, id, reasonPrefix + "*")
        ?.action.slice(reasonPrefix.length);
    },
    saveAdjustmentReason(actor, id, reason) {
      run("INSERT INTO audit(actor,action,target) VALUES(?,?,?)", actor, reasonPrefix + reason, id);
    },
    updateDraft(id, state, lines) {
      const count = isCount(id);
      if (lines !== undefined) {
        const table = count ? "count_lines" : "document_lines";
        run(`DELETE FROM ${table} WHERE document=?`, id);
        saveInputs(table, id, lines);
      }
      run(`UPDATE ${count ? "count_sessions" : "documents"} SET state=?,version=version+1 WHERE id=?`, state, id);
    },
    hasCompensation: id => Boolean(get("SELECT 1 FROM documents WHERE original=?", id)),
    movementsForCompensation: ledger.movementsForCompensation,
    balanceDeltas: ledger.balanceDeltas,
    insertMovement(id, { line, identity, delta, snapshot }, preserveConversion) {
      if (!preserveConversion) {
        saveConversion(id, line, snapshot, delta < 0n ? -delta : delta);
      }
      run("INSERT INTO movements(document,line,item,location,delta,snapshot) VALUES(?,?,?,?,?,?)",
        id, line, identity.itemId, identity.locationId, delta, snapshot);
    },
    readBalance(itemId, locationId) {
      return db.prepare<[string, string], { qty: bigint }>("SELECT qty FROM balances WHERE item=? AND location=?")
        .safeIntegers().get(itemId, locationId)?.qty ?? 0n;
    },
    writeBalance(itemId, locationId, quantity) {
      run("INSERT INTO balances VALUES(?,?,?) ON CONFLICT(item,location) DO UPDATE SET qty=excluded.qty",
        itemId, locationId, quantity);
    },
    markPosted(id) {
      run("UPDATE documents SET state='posted',version=version+1 WHERE id=?", id);
    },
    completeCount(id) {
      run("UPDATE count_sessions SET state='posted',version=version+1,adjustment=id WHERE id=?", id);
    },
    saveReceipt(command, document) {
      run("INSERT INTO receipts VALUES(?,?,?)", command.command, document, legacyFingerprint(command));
    },
    audit(actor, action, id) {
      run("INSERT INTO audit(actor,action,target) VALUES(?,?,?)", actor, action, id);
    },
    isLockedByAnotherCount: (id, location) => Boolean(
      get("SELECT 1 FROM count_locks WHERE location=? AND document IS NOT ?", location, id ?? null),
    ),
    findCountLocation: id => get<{ location: string }>("SELECT location FROM count_locks WHERE document=?", id)?.location,
    openCount(id, location) {
      run(`INSERT INTO count_sessions(rowid,id,location,state) VALUES(${nextOrder},?,?,'draft')`, id, location);
      run("INSERT INTO count_locks VALUES(?,?)", location, id);
    },
    prepareCountPosting(id, lines) {
      run(`INSERT INTO documents(rowid,id,kind,state,version)
        SELECT rowid,id,'adjustment','draft',version FROM count_sessions WHERE id=?`, id);
      saveInputs("document_lines", id, lines);
    },
    releaseCountLock(id) {
      run("DELETE FROM count_locks WHERE document=?", id);
    },
    snapshotExpected(id, location) {
      insertExpected.run(id, location);
    },
    expectedCounts(id) {
      const rows = db.prepare<[string], { item: string; expected: bigint }>(
        "SELECT item,expected FROM count_expected WHERE document=? ORDER BY item",
      ).safeIntegers().all(id);
      return new Map(rows.map(({ item, expected }) => [item, expected]));
    },
    countBalancesMatch(id, location) {
      const expected = "SELECT item,expected FROM count_expected WHERE document=@id";
      const onHand = "SELECT item,qty FROM balances WHERE location=@location AND qty>0";
      const difference = get<{ changed: number }>(
        `SELECT EXISTS(${expected} EXCEPT ${onHand}) OR EXISTS(${onHand} EXCEPT ${expected}) AS changed`, { id, location },
      );
      return difference?.changed === 0;
    },
    reviewedCounts(id) {
      const rows = db.prepare<[string], { item: string; base: bigint; snapshot: string }>(
        "SELECT item,base,snapshot FROM reviewed_counts WHERE document=? ORDER BY item",
      ).safeIntegers().all(id);
      return new Map(rows.map(({ item, base, snapshot }) => [item, { base, snapshot }]));
    },
    saveReviewedCount(id, item, base, snapshot) {
      insertReviewed.run(id, item, base, snapshot);
    },
  };
}
