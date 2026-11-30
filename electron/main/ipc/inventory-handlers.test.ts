import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import Database from "better-sqlite3";
import { app, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { createSqliteCatalog } from "@core/catalog/infrastructure/create-sqlite-catalog";
import { createSqliteIdentity } from "@core/identity/infrastructure/create-sqlite-identity";
import type { InventoryHistoryResult } from "@shared/inventory/types";
import type { CountPostResult, CountSessionDetail, DocumentDetail, DocumentSummary, OperationPage } from "@shared/inventory/operations";
import { COUNT_ACTUALS_BATCH_LIMIT, operationSchemas } from "@shared/inventory/operation-schemas";
import { createSqliteCatalogCountUsage } from "@core/inventory/infrastructure/sqlite-catalog-count-usage";
import { IPC_CHANNELS } from "@shared/ipc/channels";
import type { IpcResult } from "@shared/ipc/result";
import type { StockCommand } from "@shared/ipc/stock";
import type { WarehouseDetailsDto } from "@shared/warehouses/types";
import { runMigrations } from "../database/migrations";
import { registerCatalogHandlers } from "./catalog-handlers";
import { forgetWindow, trustWindow } from "./dispatch";
import { registerIdentityHandlers } from "./identity-handlers";
import { registerIpcHandlers } from "./index";
import { registerInventoryHandlers } from "./inventory-handlers";
import { registerRecoveryHandlers } from "./recovery-handlers";
import { registerStockOperationHandlers } from "./stock-operation-handlers";
import { registerWarehouseHandlers } from "./warehouse-handlers";

jest.mock("electron", () => ({
  ipcMain: { handle: jest.fn(), removeHandler: jest.fn() },
  app: { getPath: jest.fn() },
  dialog: { showOpenDialog: jest.fn() },
}));

const { catalog: C, warehouses: W, inventory: I } = IPC_CHANNELS;
const operationChannels = Object.keys(operationSchemas).map(method => I[method as keyof typeof operationSchemas]);
const queryChannels: readonly string[] = Object.entries(I).filter(([method]) => !(method in operationSchemas)).map(([, channel]) => channel);
const frame = { url: "file:///inventory-test/index.html" };
const event = { sender: { id: 91, mainFrame: frame }, senderFrame: frame };
const anotherWindow = { ...event, sender: { ...event.sender, id: 92 } };
const password = "inventory-test-password";
const imageStorage = { save: () => "", read: () => null, remove: () => {} };
const maxQuantity = "9223372036854775.807";
const maxInteger = 9223372036854775807n;
const registered = new Map<string, Parameters<typeof ipcMain.handle>[1]>();

let db: Database.Database;
let identity: ReturnType<typeof createSqliteIdentity>;
let dispose: (() => void) | undefined;
let itemId: string;
let otherItemId: string;
let locationId: string;
let otherLocationId: string;
let warehouseId: string;
let baseUnitId: string;

async function invoke<T>(channel: string, input?: unknown, sender: unknown = event): Promise<IpcResult<T>> {
  const handler = registered.get(channel);
  if (!handler) throw Error("Unregistered channel " + channel);
  return await handler(sender as IpcMainInvokeEvent, input);
}

async function ok<T>(channel: string, input?: unknown): Promise<T> {
  const result = await invoke<T>(channel, input);
  if (!result.ok) throw Error(result.error.code + " " + result.error.message);
  if (queryChannels.includes(channel) || (operationChannels as string[]).includes(channel)) expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  return result.data;
}

async function denied(channel: string, input: unknown, code: string, sender?: unknown) {
  await expect(invoke(channel, input, sender)).resolves.toMatchObject({ ok: false, error: { code } });
}

const login = (name: string, setup = false) => ok("identity:login", { name, password, setup });
const balanceRequest = () => ({ itemId, locationId });
const stock = (command: StockCommand) => ok<{ id: string }>("inventory:execute", command);
const createCatalog = () => createSqliteCatalog(db, imageStorage, undefined, undefined, createSqliteCatalogCountUsage(db));
const registerApplication = () => registerIpcHandlers(db, createCatalog(), identity);
const unusedFactory = (): never => { throw Error("Unexpected factory call"); };

describe("named stock operations", () => {
  beforeEach(seedInventory);

  it("preserves legacy draft validation and the named validation response", async () => {
    const line = { item: itemId, location: locationId, quantity: "" };
    await expect(invoke(I.createDraft, { type: "RECEIPT", lines: [line] })).resolves.toEqual({
      ok: false, error: { code: "VALIDATION_ERROR", message: "بيانات الطلب غير صالحة" },
    });
    const { id } = await stock({ op: "draft", kind: "receipt", lines: [line] });
    expect(await ok("inventory:execute", { op: "details", document: id })).toEqual({ rows: [line] });
    await denied(I.updateDraft, { document: id, version: 2, lines: [{ ...line, quantity: "bad" }] }, "VERSION_CONFLICT");
    await denied(I.postDocument, { document: id, version: 1, command: "invalid-quantity" }, "INVALID_QUANTITY");
    expect(await ok(I.getDocument, { document: id })).toMatchObject({ status: "DRAFT", version: 1 });
  });

  it("preserves named count preflight and legacy target-dependent grants", async () => {
    const { id: session } = await ok<{ id: string }>(I.startCountSession, { location: locationId });
    await ok("identity:add", { name: "stock-clerk", password, roles: ["clerk"] });
    await ok("identity:add", { name: "stock-supervisor", password, roles: ["supervisor"] });
    await ok("identity:add", { name: "stock-combined", password, roles: ["clerk", "supervisor"] });
    const namedCancel = { session, version: 1 };
    const legacyCancel = { op: "cancel", document: session, version: 1 };
    await login("stock-clerk");
    await denied(I.cancelCountSession, namedCancel, "FORBIDDEN");
    await denied(I.cancelCountSession, { ...namedCancel, session: "missing" }, "FORBIDDEN");
    await denied("inventory:execute", legacyCancel, "FORBIDDEN");
    await denied("inventory:execute", { ...legacyCancel, document: "missing" }, "DOCUMENT_NOT_FOUND");
    await login("stock-supervisor");
    await denied(I.cancelCountSession, namedCancel, "FORBIDDEN");
    await denied("inventory:execute", legacyCancel, "FORBIDDEN");
    await ok(I.reviewCountSession, namedCancel);
    await login("stock-combined");
    await denied(I.cancelDraft, { document: session, version: 2 }, "DOCUMENT_NOT_FOUND");
    await ok(I.cancelCountSession, { ...namedCancel, version: 2 });
    expect(await ok(I.getCountSession, { session })).toMatchObject({ status: "CANCELLED", version: 3 });
  });

  it("bounds count batches, authorizes both grants and retains both replacement contracts", async () => {
    await post("receipt", "1");
    const { id: session } = await ok<{ id: string }>(I.startCountSession, { location: locationId });
    const changes = [{ item: itemId, quantity: "0" }];
    const request = { session, version: 1, changes };
    for (const invalid of [
      { ...request, changes: [] }, { ...request, changes: Array(COUNT_ACTUALS_BATCH_LIMIT + 1).fill(changes[0]) },
      { ...request, actor: "admin" }, { ...request, changes: [{ ...changes[0], remove: true }] },
      { ...request, changes: [{ ...changes[0], quantity: 0 }] },
    ]) await denied(I.saveCountActualsBatch, invalid, "VALIDATION_ERROR");
    await denied(I.saveCountActualsBatch, request, "UNTRUSTED_SENDER", anotherWindow);
    await denied(I.saveCountActualsBatch, { ...request, changes: [...changes, ...changes] }, "INVALID_COUNT_LINE");
    expect(await ok(I.saveCountActualsBatch, request)).toEqual({ id: session, version: 2 });
    await denied(C.products.deactivate, { id: itemId.slice(2) }, "CATALOG_IN_ACTIVE_COUNT");
    await denied(I.saveCountActualsBatch, request, "VERSION_CONFLICT");
    await ok(I.updateCountActuals, { session, version: 2, location: locationId, actuals: [{ item: otherItemId, quantity: "1" }] });
    expect(await ok<CountSessionDetail>(I.getCountSession, { session })).toMatchObject({
      lines: expect.arrayContaining([expect.objectContaining({ item: itemId, actual: null })]),
    });
    await stock({ op: "edit", document: session, version: 3, lines: [{ item: itemId, location: locationId, quantity: "0" }] });
    const detail = await ok<CountSessionDetail>(I.getCountSession, { session });
    expect(detail.lines.map(line => [line.item, line.actual?.quantity])).toEqual([[itemId, "0"]]);
    await ok("identity:add", { name: "batch-clerk", password, roles: ["clerk"] });
    await login("batch-clerk");
    await denied(I.saveCountActualsBatch, { ...request, version: 4 }, "FORBIDDEN");
  });

  it("uses the same receipt and exact snapshots for named and legacy posting and reversal", async () => {
    const { id } = await ok<{ id: string }>(I.createDraft, {
      type: "RECEIPT", lines: [{ item: itemId, location: locationId, quantity: maxQuantity }],
    });
    const request = { document: id, version: 1, command: "named-receipt" };
    expect(await ok(I.postDocument, request)).toEqual({ id });
    expect(db.prepare("SELECT fingerprint FROM receipts WHERE command=?").pluck().get(request.command))
      .toBe(`{"op":"post","document":"${id}","version":1,"command":"named-receipt"}`);
    expect(await stock({ op: "post", ...request })).toEqual({ id });
    await denied(I.postDocument, { ...request, version: 2 }, "COMMAND_CONFLICT");
    const detail = await ok<DocumentDetail>(I.getDocument, { document: id });
    expect(detail).toMatchObject({ id, status: "POSTED", posted: { actorId: identity.actor(91) },
      lines: [{ baseThousandths: maxInteger.toString(), quantity: maxQuantity, baseUnit: baseUnitId }] });
    const history = await ok<InventoryHistoryResult>(I.getInventoryHistory, { itemId, includeDocument: true });
    expect(history.movements).toEqual([expect.objectContaining({
      documentId: id, documentType: "RECEIPT", posted: detail.posted, delta: maxQuantity,
    })]);
    const compensation = await stock({ op: "reverse", document: id, command: "legacy-reverse" });
    expect(db.prepare("SELECT fingerprint FROM receipts WHERE command=?").pluck().get("legacy-reverse"))
      .toBe(`{"op":"reverse","document":"${id}","command":"legacy-reverse"}`);
    expect(await ok(I.reverseDocument, { document: id, command: "legacy-reverse" })).toEqual(compensation);
    expect(await ok(I.getDocument, { document: compensation.id })).toMatchObject({
      originalDocumentId: id, isCompensation: true, movements: [{ deltaThousandths: "-" + maxInteger }],
    });
    expect(await ok(I.getDocument, { document: id })).toMatchObject({
      status: "REVERSED", compensationDocumentId: compensation.id, reversed: { actorId: identity.actor(91) },
    });
    expect(await stock({ op: "reconcile" })).toEqual({ rows: [] });
    expect(db.prepare("SELECT count(*) n FROM movements").get()).toEqual({ n: 2 });
  });

  it("paginates and filters adjustments and keeps the reason through posting and reversal", async () => {
    const lines = [{ item: itemId, location: locationId, quantity: "3.125", adjustment: "INCREASE" }];
    const { id } = await ok<{ id: string }>(I.createDraft, { type: "ADJUSTMENT", lines, reason: "first reason" });
    await ok(I.updateDraft, { document: id, version: 1, lines, reason: "corrected reason" });
    await denied(I.updateDraft, { document: id, version: 1, lines }, "VERSION_CONFLICT");
    const extra = await ok<{ id: string }>(I.createDraft, { type: "ADJUSTMENT", lines, reason: "other" });
    const first = await ok<OperationPage<DocumentSummary>>(I.listDocuments, { limit: 1, type: "ADJUSTMENT", status: "DRAFT", search: "ITEM" });
    expect(first.items.map(row => row.id)).toEqual([extra.id]);
    expect(first.nextCursor).not.toBeNull();
    await ok(I.createDraft, { type: "ADJUSTMENT", lines, reason: "newer" });
    const next = await ok<OperationPage<DocumentSummary>>(I.listDocuments, { limit: 1, type: "ADJUSTMENT", status: "DRAFT", search: "ITEM", cursor: first.nextCursor });
    expect(next.items.map(row => row.id)).toEqual([id]);
    expect(next.nextCursor).toBeNull();
    await ok(I.cancelDraft, { document: extra.id, version: 1 });
    expect(await ok(I.listDocuments, { type: "ADJUSTMENT", status: "CANCELLED", from: "2000-01-01", to: "2099-12-31" }))
      .toMatchObject({ items: [{ id: extra.id, status: "CANCELLED" }] });
    await ok(I.postDocument, { document: id, version: 2, command: "adjustment" });
    const compensation = await ok<{ id: string }>(I.reverseDocument, { document: id, command: "adjustment-reverse" });
    expect(await ok(I.getDocument, { document: id })).toMatchObject({ reason: "corrected reason", status: "REVERSED" });
    expect(await ok(I.getDocument, { document: compensation.id })).toMatchObject({ reason: "corrected reason", isCompensation: true });
    expect(await stock({ op: "reconcile" })).toEqual({ rows: [] });
  });

  it("posts and replays count sessions with explicit zero, preserves history and cancels a reviewed session", async () => {
    await post("receipt", "3.125");
    const { id: session } = await ok<{ id: string }>(I.startCountSession, { location: locationId });
    expect(await ok<CountSessionDetail>(I.getCountSession, { session })).toMatchObject({
      warehouseId, version: 1, lines: [{ actual: null, expectedThousandths: "3125" }],
    });
    await denied(I.reviewCountSession, { session, version: 1 }, "INCOMPLETE_COUNT");
    await denied(I.cancelDraft, { document: session, version: 1 }, "DOCUMENT_NOT_FOUND");
    await denied(I.updateCountActuals, { session, version: 1, location: otherLocationId, actuals: [] }, "INVALID_COUNT_LINE");
    await ok(I.updateCountActuals, { session, version: 1, location: locationId, actuals: [{ item: itemId, quantity: "0" }] });
    await ok(I.reviewCountSession, { session, version: 2 });
    expect(await ok(I.getCountSession, { session })).toMatchObject({
      status: "REVIEW", lines: [{ actual: { quantity: "0" }, reviewedThousandths: "0", varianceThousandths: "-3125" }],
    });
    const result = await ok<CountPostResult>(I.postCountSession, { session, version: 3, command: "count-post" });
    expect(result).toEqual({ id: session, countSessionId: session, adjustmentDocumentId: session });
    expect(await stock({ op: "post", document: session, version: 3, command: "count-post" })).toEqual({ id: session });
    expect(await ok(I.getDocument, { document: session })).toMatchObject({ type: "ADJUSTMENT", countSessionId: session });
    await ok(I.reverseDocument, { document: session, command: "count-reverse" });
    expect(await ok(I.getCountSession, { session })).toMatchObject({ status: "POSTED", adjustmentStatus: "REVERSED" });
    const empty = await ok<{ id: string }>(I.startCountSession, { location: otherLocationId });
    await ok(I.reviewCountSession, { session: empty.id, version: 1 });
    await ok(I.cancelCountSession, { session: empty.id, version: 2 });
    expect(await ok(I.listCountSessions, { status: "CANCELLED" })).toMatchObject({ items: [{ id: empty.id }] });
    expect(db.prepare("SELECT count(*) n FROM count_locks").get()).toEqual({ n: 0 });
    expect(await stock({ op: "reconcile" })).toEqual({ rows: [] });
  });

  it("checks the trusted frame, rejects identity claims, and reauthorizes replay after role switching", async () => {
    const { id } = await ok<{ id: string }>(I.createDraft, {
      type: "RECEIPT", lines: [{ item: itemId, location: locationId, quantity: "2" }],
    });
    const request = { document: id, version: 1, command: "guarded" };
    await denied(I.postDocument, { ...request, actor: "admin" }, "VALIDATION_ERROR");
    await denied(I.createDraft, { type: "RECEIPT", lines: [{ item: itemId, location: locationId, quantity: 2 }] }, "VALIDATION_ERROR");
    await denied(I.getDocument, { document: id }, "UNTRUSTED_SENDER", { ...event, senderFrame: { ...frame } });
    await denied(I.postDocument, request, "UNTRUSTED_SENDER", anotherWindow);
    trustWindow(anotherWindow.sender.id, url => url === frame.url);
    await denied(I.postDocument, request, "AUTH_REQUIRED", anotherWindow);
    expect(db.prepare("SELECT count(*) n FROM movements").get()).toEqual({ n: 0 });
    await ok(I.postDocument, request);
    await ok("identity:add", { name: "limited", password, roles: ["clerk"] });
    await login("limited");
    await denied(I.postDocument, request, "FORBIDDEN");
    await denied(I.reverseDocument, { document: id, command: "denied" }, "FORBIDDEN");
    expect(await ok(I.getDocument, { document: id })).toMatchObject({ status: "POSTED" });
    expect(db.prepare("SELECT count(*) n FROM movements").get()).toEqual({ n: 1 });
  });

  it("rolls back a named post that fails after movement insertion and safely retries the same command", async () => {
    const { id } = await ok<{ id: string }>(I.createDraft, {
      type: "TRANSFER", lines: [{ item: itemId, location: locationId, destination: otherLocationId, quantity: "1.125" }],
    });
    await post("receipt", "3");
    const request = { document: id, version: 1, command: "failed-transfer" };
    const effects = () => ["documents", "movements", "balances", "receipts", "audit"].map(table =>
      db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before = effects();
    jest.spyOn(console, "error").mockImplementation(() => {});
    db.exec(`CREATE TRIGGER reject_named_receipt BEFORE INSERT ON receipts
      WHEN NEW.command='failed-transfer' BEGIN SELECT RAISE(ABORT,'private database details'); END;`);
    const failure = await invoke(I.postDocument, request);
    expect(failure).toEqual({ ok: false, error: { code: "INTERNAL_ERROR", message: "حدث خطأ غير متوقع" } });
    expect(effects()).toEqual(before);
    db.exec("DROP TRIGGER reject_named_receipt");
    expect(await ok(I.postDocument, request)).toEqual({ id });
    expect(await stock({ op: "post", ...request })).toEqual({ id });
    expect(await ok(I.getStockBalance, balanceRequest())).toMatchObject({ onHand: "1.875" });
    expect(await ok(I.getStockBalance, { itemId, locationId: otherLocationId })).toMatchObject({ onHand: "1.125" });
    expect(await stock({ op: "reconcile" })).toEqual({ rows: [] });
  });
});

const catalogChannels = Object.values(C).flatMap(group => Object.values(group));
const warehouseChannels = [
  ...Object.values(W).flatMap(group => Object.values(group)),
  IPC_CHANNELS.identity.capabilities,
];
const identityChannels = ["identity:setup", "identity:login", "identity:add", "identity:logout"];
const recoveryChannels = ["recovery:backup", "recovery:restore"];
const applicationChannels = [
  ...catalogChannels, ...warehouseChannels, ...identityChannels, ...recoveryChannels, ...queryChannels, ...operationChannels,
  IPC_CHANNELS.system.getAppInfo, "inventory:execute",
];

async function post(kind: "receipt" | "issue", quantity: string) {
  const { id } = await stock({ op: "draft", kind, lines: [{ item: itemId, location: locationId, quantity }] });
  await stock({ op: "post", document: id, version: 1, command: "test/" + id });
  return id;
}

beforeEach(() => {
  registered.clear();
  dispose = undefined;
  jest.mocked(ipcMain.handle).mockReset().mockImplementation((channel, handler) => {
    if (registered.has(channel)) throw Error("Duplicate handler " + channel);
    registered.set(channel, handler);
  });
  jest.mocked(ipcMain.removeHandler).mockReset().mockImplementation(channel => {
    registered.delete(channel);
  });
  jest.spyOn(console, "info").mockImplementation(() => {});
  db = new Database(":memory:");
  runMigrations(db);
  identity = createSqliteIdentity(db);
  trustWindow(event.sender.id, url => url === frame.url);
});

async function seedInventory() {
  dispose = registerApplication();
  await login("admin", true);
  const branch = await ok<{ id: string }>(W.branches.create, { code: "BR", name: "Branch" });
  const warehouse = await ok<{ id: string }>(W.warehouses.create, {
    branchId: branch.id, code: "WH", name: "Warehouse",
  });
  warehouseId = warehouse.id;
  locationId = (await ok<WarehouseDetailsDto>(W.warehouses.get, { id: warehouseId })).defaultLocation.id;
  otherLocationId = (await ok<{ id: string }>(W.locations.create, {
    warehouseId, code: "BIN", name: "Bin", locationType: "bin",
  })).id;
  const category = await ok<{ id: string }>(C.categories.create, { code: "CAT", name: "Category" });
  baseUnitId = (await ok<{ id: string }>(C.units.create, { name: "Kilogram", symbol: "kg", dimension: "mass" })).id;
  const createItem = async (sku: string) => "p:" + (await ok<{ product: { id: string } }>(C.products.create, {
    name: sku, sku, categoryId: category.id, baseUnitId, productType: "simple", allowDecimalQuantity: true,
  })).product.id;
  itemId = await createItem("ITEM");
  otherItemId = await createItem("OTHER");
}

afterEach(() => {
  dispose?.();
  forgetWindow(event.sender.id);
  forgetWindow(anotherWindow.sender.id);
  if (db?.open) db.close();
  jest.restoreAllMocks();
});

it("rolls back a late application collision and permits full re-registration", () => {
  const collision = I.verifyBalanceConsistency;
  const external = jest.fn();
  ipcMain.handle(collision, external);
  ipcMain.handle("unrelated:ping", external);
  expect(() => registerApplication()).toThrow("Duplicate handler " + collision);
  expect([...registered.entries()]).toEqual([[collision, external], ["unrelated:ping", external]]);
  expect(jest.mocked(ipcMain.removeHandler).mock.calls.flat().sort())
    .toEqual(applicationChannels.filter(channel => channel !== collision).sort());

  ipcMain.removeHandler(collision);
  dispose = registerApplication();
  expect([...registered.keys()].sort()).toEqual(["unrelated:ping", ...applicationChannels].sort());
  dispose();
  expect([...registered.entries()]).toEqual([["unrelated:ping", external]]);
});

it("disposes all application handlers, preserving unrelated handlers even on repeat calls", () => {
  dispose = registerApplication();
  const external = jest.fn();
  ipcMain.handle("unrelated:ping", external);
  dispose();
  dispose();
  expect(jest.mocked(ipcMain.removeHandler).mock.calls.flat().sort()).toEqual([...applicationChannels].sort());
  expect([...registered.entries()]).toEqual([["unrelated:ping", external]]);
});

it.each([
  { group: "Catalog", channels: catalogChannels, register: () => registerCatalogHandlers(createCatalog(), identity, db) },
  { group: "Warehouse", channels: warehouseChannels, register: () => registerWarehouseHandlers(unusedFactory, identity.capabilities) },
  { group: "Identity", channels: identityChannels, register: () => registerIdentityHandlers(identity) },
  { group: "Recovery", channels: recoveryChannels, register: () => registerRecoveryHandlers(db, identity) },
  { group: "Inventory queries", channels: queryChannels, register: () => registerInventoryHandlers(unusedFactory) },
  { group: "Stock operations", channels: operationChannels, register: () => registerStockOperationHandlers({} as Parameters<typeof registerStockOperationHandlers>[0], unusedFactory, unusedFactory) },
])("keeps standalone $group registration atomic and independently disposable", ({ channels, register }) => {
  const collision = channels[channels.length - 1];
  const external = jest.fn();
  ipcMain.handle("unrelated:ping", external);
  ipcMain.handle(collision, external);
  expect(() => register()).toThrow("Duplicate handler " + collision);
  expect([...registered.entries()]).toEqual([["unrelated:ping", external], [collision, external]]);
  expect(jest.mocked(ipcMain.removeHandler).mock.calls.flat().sort())
    .toEqual(channels.filter(channel => channel !== collision).sort());

  ipcMain.removeHandler(collision);
  dispose = register();
  expect([...registered.keys()].sort()).toEqual(["unrelated:ping", ...channels].sort());
  dispose();
  const firstDisposer = dispose;
  dispose = register();
  firstDisposer();
  expect([...registered.keys()].sort()).toEqual(["unrelated:ping", ...channels].sort());
  dispose();
  expect([...registered.entries()]).toEqual([["unrelated:ping", external]]);
});

it("revokes pending Identity setup before explicit application disposal closes SQLite", async () => {
  dispose = registerApplication();
  const pending = invoke("identity:login", { name: "admin", password, setup: true });
  dispose();
  db.close();
  await expect(pending).resolves.toEqual({
    ok: false, error: { code: "SESSION_CHANGED", message: "انتهت الجلسة" },
  });
});

it("cancels a pending Recovery dialog when application IPC is disposed", async () => {
  dispose = registerApplication();
  await login("admin", true);
  let selectFolder!: (result: Awaited<ReturnType<typeof dialog.showOpenDialog>>) => void;
  jest.mocked(dialog.showOpenDialog).mockReturnValueOnce(new Promise(resolve => { selectFolder = resolve; }));
  const pending = invoke("recovery:backup");
  dispose();
  db.close();
  selectFolder({ canceled: false, filePaths: ["unused"] });
  await expect(pending).resolves.toEqual({ ok: true, data: null });
  expect(app.getPath).not.toHaveBeenCalled();
});

describe("Inventory queries through application IPC", () => {
  beforeEach(seedInventory);

  it("reuses the managed database and returns plain DTOs with exact, zero and missing quantities", async () => {
    const request = balanceRequest();
    const fields = { ...request, warehouseId, baseUnitId };
    await expect(ok(I.listStockBalances, {})).resolves.toEqual([]);
    await expect(ok(I.getStockBalance, request)).resolves.toEqual({ ...fields, onHand: null });
    await expect(ok(I.getAvailableQuantity, request)).resolves.toEqual({ ...fields, onHand: null, available: null });
    await post("receipt", maxQuantity);
    await expect(ok(I.getStockBalance, request)).resolves.toEqual({ ...fields, onHand: maxQuantity });
    await expect(ok(I.getAvailableQuantity, request)).resolves.toEqual({ ...fields, onHand: maxQuantity, available: maxQuantity });
    const balances = [{ ...request, warehouseId, onHand: maxQuantity }];
    await expect(ok(I.listStockBalances, {})).resolves.toEqual(balances);
    await expect(ok(I.getStockItemStock, { itemId })).resolves.toEqual({ itemId, baseUnitId, onHand: maxQuantity, balances });
    await expect(ok(I.getWarehouseStock, { warehouseId })).resolves.toEqual({ warehouseId, items: [{ itemId, onHand: maxQuantity, balances }] });
    const issue = await post("issue", maxQuantity);
    await expect(ok(I.getStockBalance, request)).resolves.toEqual({ ...fields, onHand: "0.000" });
    await expect(ok(I.listStockBalances, {})).resolves.toEqual([{ ...request, warehouseId, onHand: "0.000" }]);
    await expect(ok(I.getAvailableQuantity, request)).resolves.toEqual({ ...fields, onHand: "0.000", available: "0.000" });
    const history = await ok<InventoryHistoryResult>(I.getInventoryHistory, request);
    expect(history.movements.map(({ delta }) => delta)).toEqual(["-" + maxQuantity, maxQuantity]);
    expect(history.movements[0].documentId).toBe(issue);
  });

  it("rejects malformed input and gives pagination errors their own public code", async () => {
    for (const input of [null, [], {}, 123, { itemId: 4, locationId }, { itemId: "invalid", locationId },
      { itemId, locationId: " " }, { ...balanceRequest(), actor: "fake-admin" }]) {
      await denied(I.getStockBalance, input, "VALIDATION_ERROR");
    }
    await denied(I.getStockItemStock, { itemId, warehouseId }, "VALIDATION_ERROR");
    await denied(I.listStockBalances, { actor: "fake-admin" }, "VALIDATION_ERROR");
    await denied(I.getWarehouseStock, { warehouseId: 123 }, "VALIDATION_ERROR");
    await denied(I.getAvailableQuantity, { itemId }, "VALIDATION_ERROR");
    await denied(I.verifyBalanceConsistency, { itemId }, "VALIDATION_ERROR");
    await denied(I.getInventoryHistory, { itemId, locationId: null }, "VALIDATION_ERROR");
    for (const limit of [0, 201, 1.5, "2"]) {
      await denied(I.getInventoryHistory, { itemId, limit }, "INVALID_HISTORY_PAGINATION");
    }
    for (const beforeMovementId of [1, "1.2", "9223372036854775808", "-9223372036854775809"]) {
      await denied(I.getInventoryHistory, { itemId, beforeMovementId }, "INVALID_HISTORY_PAGINATION");
    }
  });

  it("uses the live read grant and rejects stale windows, foreign frames and forged actors", async () => {
    const requests = [
      [I.listStockBalances, {}],
      [I.getStockBalance, balanceRequest()],
      [I.getStockItemStock, { itemId }],
      [I.getWarehouseStock, { warehouseId }],
      [I.getAvailableQuantity, balanceRequest()],
      [I.getInventoryHistory, { itemId }],
      [I.verifyBalanceConsistency, balanceRequest()],
    ] as const;
    await ok(I.getStockBalance, balanceRequest());
    await denied(I.getStockBalance, balanceRequest(), "UNTRUSTED_SENDER", anotherWindow);
    trustWindow(anotherWindow.sender.id, url => url === frame.url);
    await denied(I.getStockBalance, balanceRequest(), "AUTH_REQUIRED", anotherWindow);
    await denied(I.getStockBalance, balanceRequest(), "UNTRUSTED_SENDER", { ...event, senderFrame: { ...frame } });
    const foreignFrame = { url: "https://example.test/" };
    await denied(I.getStockBalance, balanceRequest(), "UNTRUSTED_SENDER", {
      sender: { ...event.sender, mainFrame: foreignFrame }, senderFrame: foreignFrame,
    });
    await ok("identity:add", { name: "clerk", password, roles: ["clerk"] });
    await login("clerk");
    await ok(I.getStockBalance, balanceRequest());
    db.prepare("DELETE FROM permissions WHERE role='clerk' AND action='read'").run();
    for (const [channel, request] of requests) await denied(channel, request, "FORBIDDEN");
    await denied(I.getStockBalance, { ...balanceRequest(), actor: identity.actor(event.sender.id) }, "VALIDATION_ERROR");
    await login("admin");
    await ok(I.getStockBalance, balanceRequest());
    await ok("identity:logout");
    for (const [channel, request] of requests) await denied(channel, request, "AUTH_REQUIRED");
    await login("admin");
    forgetWindow(event.sender.id);
    for (const [channel, request] of requests) await denied(channel, request, "UNTRUSTED_SENDER");
  });

  it("filters and bounds history with an exclusive cursor beyond the safe JavaScript integer range", async () => {
    const document = "history-fixture";
    db.prepare("INSERT INTO documents(id,kind,state) VALUES(?,'receipt','draft')").run(document);
    const line = db.prepare("INSERT INTO document_lines(document,ordinal,item,source,quantity) VALUES(?,?,?,?,'0.001')");
    const insert = db.prepare("INSERT INTO movements(id,document,line,item,location,delta,snapshot) VALUES(?,?,?,?,?,1,'{}')");
    db.transaction(() => {
      for (let index = 0; index < 205; index++) {
        line.run(document, index, itemId, locationId);
        insert.run(maxInteger - BigInt(index + 2), document, index, itemId, locationId);
      }
      line.run(document, 205, otherItemId, locationId);
      line.run(document, 206, itemId, otherLocationId);
      insert.run(maxInteger - 1n, document, 205, otherItemId, locationId);
      insert.run(maxInteger, document, 206, itemId, otherLocationId);
    })();

    const filter = { itemId, locationId, limit: 200 };
    const first = await ok<InventoryHistoryResult>(I.getInventoryHistory, filter);
    const cursor = (maxInteger - 201n).toString();
    expect(first.movements.map(move => move.movementId)).toEqual(
      Array.from({ length: 200 }, (_, index) => (maxInteger - BigInt(index + 2)).toString()),
    );
    expect(first.movements.every(move => move.itemId === itemId && move.locationId === locationId)).toBe(true);
    expect(first.nextBeforeMovementId).toBe(cursor);
    const last = await ok<InventoryHistoryResult>(I.getInventoryHistory, { ...filter, beforeMovementId: cursor });
    expect(last.movements.map(move => move.movementId)).toEqual(
      Array.from({ length: 5 }, (_, index) => (maxInteger - BigInt(index + 202)).toString()),
    );
    expect(last.nextBeforeMovementId).toBeNull();
    const unfiltered = await ok<InventoryHistoryResult>(I.getInventoryHistory, { itemId });
    expect(unfiltered.movements).toHaveLength(100);
    expect(unfiltered.movements[0]).toMatchObject({ movementId: maxInteger.toString(), locationId: otherLocationId });
    expect(unfiltered.movements.every(move => move.itemId === itemId)).toBe(true);
  });

  it("reports exact discrepancies and leaves balances, movements and audit untouched", async () => {
    const request = balanceRequest();
    const fields = { ...request, warehouseId, baseUnitId };
    await post("receipt", maxQuantity);
    await expect(ok(I.verifyBalanceConsistency, request)).resolves.toEqual({ ...fields, discrepancies: [] });
    db.prepare("UPDATE balances SET qty=? WHERE item=? AND location=?").run(maxInteger - 1n, itemId, locationId);
    const before = db.serialize();
    await expect(ok(I.verifyBalanceConsistency, request)).resolves.toEqual({
      ...fields, discrepancies: [{ onHand: "9223372036854775.806", ledger: maxQuantity }],
    });
    expect(db.serialize()).toEqual(before);
  });

  it("distinguishes unknown definitions and sanitizes database and unexpected errors", async () => {
    await denied(I.getStockBalance, { ...balanceRequest(), itemId: "p:unknown" }, "STOCK_ITEM_NOT_FOUND");
    await denied(I.getWarehouseStock, { warehouseId: "unknown" }, "WAREHOUSE_NOT_FOUND");
    await denied(I.verifyBalanceConsistency, { itemId, locationId: "unknown" }, "LOCATION_NOT_FOUND");
    await denied(I.getInventoryHistory, { itemId, locationId: "unknown" }, "LOCATION_NOT_FOUND");
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(identity, "actor").mockImplementationOnce(() => {
      throw Error("private-session-secret SELECT FROM secret.db");
    });
    await expect(invoke(I.getStockBalance, balanceRequest())).resolves.toEqual({
      ok: false, error: { code: "INTERNAL_ERROR", message: "حدث خطأ غير متوقع" },
    });
    expect(log).toHaveBeenCalledTimes(1);
    db.exec("ALTER TABLE balances RENAME TO private_balances");
    await expect(invoke(I.getStockBalance, balanceRequest())).resolves.toEqual({
      ok: false, error: { code: "BALANCE_READ_FAILED", message: "تعذّرت قراءة أرصدة المخزون" },
    });
    db.exec("ALTER TABLE movements RENAME TO private_movements");
    await expect(invoke(I.verifyBalanceConsistency, balanceRequest())).resolves.toEqual({
      ok: false, error: { code: "INVENTORY_READ_FAILED", message: "تعذّرت قراءة بيانات المخزون" },
    });
  });
});
