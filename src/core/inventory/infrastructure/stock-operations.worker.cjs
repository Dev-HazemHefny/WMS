// A separate connection and JS thread exercise the same use cases during an
// actual concurrent write. This bridge only loads TypeScript for the test.
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const Database = require("better-sqlite3");

const source = join(__dirname, "../../..");
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request.startsWith("@shared/")) request = join(source, "shared", request.slice(8));
  if (request.startsWith("@core/")) request = join(source, "core", request.slice(6));
  return resolveFilename.call(this, request, ...args);
};
Module._extensions[".ts"] = (module, filename) => {
  const input = readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(outputText, filename);
};

const { createSqliteIdentity } = require("../../identity/infrastructure/create-sqlite-identity");
const { createStockCatalog } = require("../../catalog/infrastructure/stock-catalog");
const { createInventoryWarehouseGateway } = require("../../warehouses/infrastructure/create-inventory-gateway");
const { createInventory } = require("./sqlite-inventory");
const { createSqliteLocationUsage } = require("./sqlite-location-usage");
const { createSqliteCatalog } = require("../../catalog/infrastructure/create-sqlite-catalog");
const { createSqliteCatalogCountUsage } = require("./sqlite-catalog-count-usage");
const { actor, barrier, contender, file } = workerData;
const db = new Database(file);
try {
  db.pragma("foreign_keys=ON");
  const { authorize } = createSqliteIdentity(db);
  const inventory = createInventory(db, authorize, createStockCatalog(db),
    createInventoryWarehouseGateway(db, authorize, createSqliteLocationUsage(db)), () => {});
  function compete() {
    if (contender.op === "deactivateProduct") {
      const images = { save: () => "", read: () => null, remove: () => {} };
      return createSqliteCatalog(db, images, undefined, undefined, createSqliteCatalogCountUsage(db))
        .deactivateProduct(contender.id);
    }
    if (contender.op === "saveBatch") return inventory.stockOperations.saveCountActualsBatch(actor, contender.input);
    return inventory.stockOperations.execute(actor, contender);
  }
  Atomics.store(barrier, 0, 1);
  Atomics.notify(barrier, 0);
  if (Atomics.wait(barrier, 1, 0, 5000) === "timed-out") throw new Error("Winner did not start");
  db.pragma("busy_timeout=0");
  let locked = false;
  try {
    compete();
  } catch (error) {
    if (error.code !== "SQLITE_BUSY") throw error;
    locked = true;
  } finally {
    Atomics.store(barrier, 2, locked ? 1 : -1);
    Atomics.notify(barrier, 2);
  }
  db.pragma("busy_timeout=5000");
  try {
    parentPort.postMessage({ result: compete() });
  } catch (error) {
    if (!error.code) throw error;
    parentPort.postMessage({ code: error.code });
  }
} finally {
  db.close();
}
