import type Database from "better-sqlite3";
import type { StockPostingRepository, StoredDocument } from "../application/stock-posting-ports";

/** All statements use the connection owned by the invoking Inventory command. */
export function createSqliteStockPostingRepository(
  db: Database.Database,
  ledger: Pick<StockPostingRepository, "movementsForCompensation" | "balanceDeltas">,
): StockPostingRepository {
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  const get = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as T | undefined;
  return {
    findDocument: id => get<StoredDocument>("SELECT * FROM documents WHERE id=?", id),
    findReceipt: command => get("SELECT * FROM receipts WHERE command=?", command),
    createDocument({ id, kind, lines }, original) {
      run("INSERT INTO documents(id,kind,state,lines,original) VALUES(?,?,'draft',?,?)", id, kind, lines, original ?? null);
    },
    updateDraft(id, state, lines) {
      run("UPDATE documents SET state=?,lines=?,version=version+1 WHERE id=?", state, lines, id);
    },
    hasCompensation: id => Boolean(get("SELECT 1 FROM documents WHERE original=?", id)),
    movementsForCompensation: ledger.movementsForCompensation,
    balanceDeltas: ledger.balanceDeltas,
    insertMovement(id, { line, identity, delta, snapshot }) {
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
    saveReceipt(command, { document, fingerprint }) {
      run("INSERT INTO receipts VALUES(?,?,?)", command, document, fingerprint);
    },
    audit(actor, action, id) {
      run("INSERT INTO audit(actor,action,target) VALUES(?,?,?)", actor, action, id);
    },
    isLockedByAnotherCount: (id, location) => Boolean(
      get("SELECT 1 FROM count_locks WHERE location=? AND document<>?", location, id),
    ),
    findCountLocation: id => get<{ location: string }>("SELECT location FROM count_locks WHERE document=?", id)?.location,
    openCount(id, location) {
      run("INSERT INTO count_locks VALUES(?,?)", location, id);
    },
    releaseCountLock(id) {
      run("DELETE FROM count_locks WHERE document=?", id);
    },
    snapshotExpected(id, location) {
      const expected = db.prepare<[string], { item: string; expected: bigint }>(
        "SELECT item,qty AS expected FROM balances WHERE location=? AND qty>0",
      ).safeIntegers().all(location);
      for (const row of expected) run("INSERT INTO count_expected VALUES(?,?,?)", id, row.item, row.expected);
    },
    expectedItems(id) {
      return db.prepare<[string], { item: string }>("SELECT item FROM count_expected WHERE document=?")
        .all(id).map(row => row.item);
    },
    findCountSnapshot(id, item) {
      return get<{ snapshot: string }>("SELECT snapshot FROM reviewed_counts WHERE document=? AND item=?", id, item)?.snapshot;
    },
    saveReviewedCount(id, item, base, snapshot) {
      run("INSERT INTO reviewed_counts VALUES(?,?,?,?)", id, item, base, snapshot);
    },
  };
}
