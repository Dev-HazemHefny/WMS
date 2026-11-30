import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { BarcodeLabel, BarcodeMatch, BarcodeView, Page, ProductListItem, ProductLookup, Unit, VariantListItem } from "../../shared/catalog/types";
import type { SessionCapabilities } from "../../shared/identity/types";
import type { InventoryHistoryRequest, InventoryHistoryResult, StockBalanceRequest } from "../../shared/inventory/types";
import type { CountSessionDetail, CountSessionSummary, DocumentDetail, StockOperationsApi } from "../../shared/inventory/operations";
import { COUNT_ACTUALS_BATCH_LIMIT } from "../../shared/inventory/operation-schemas";
import { ClientError } from "../../shared/ipc/client-error";
import type { InventoryQueryApi, WarehouseApi } from "../../shared/ipc/contracts";
import type { StockCommand, StockResult } from "../../shared/ipc/stock";
import type { ResolvedLocationDto, StorageLocationDto, WarehouseDto } from "../../shared/warehouses/types";
import { App } from "../app";
import { Session } from "../session";
import "../styles.css";

const simple = "p:one", variant = "v:one", empty = "p:empty";
const exact = "9223372036854775.807";
const cursor = "9223372036854775806";
const defaults = { status: "active", createdAt: "", updatedAt: "", version: 1 } as const;
const products: ProductLookup[] = [
  { id: "one", name: "Simple part", sku: "BASE-001", productType: "simple", status: "active", baseUnitId: "kg" },
  { id: "empty", name: "Zero part", sku: "ZERO", productType: "simple", status: "active", baseUnitId: "kg" },
  { id: "parent", name: "Family", sku: "PARENT", productType: "with_variants", status: "active", baseUnitId: "kg" },
];
const variants: VariantListItem[] = [{
  id: "one", productId: "parent", productName: "Family", name: "Small", sku: "VAR-001",
  attributeSummary: "", status: "inactive", baseUnitName: "قطعة",
}];
const units: Unit[] = [
  { ...defaults, id: "kg", name: "كيلوغرام", symbol: "kg", dimension: "mass", description: null },
  { ...defaults, id: "pc", name: "قطعة", symbol: "pc", dimension: "count", description: null },
];
const sites: WarehouseDto[] = [
  { ...defaults, id: "a", code: "A", name: "Central warehouse", branchId: "b", address: null, description: null },
  { ...defaults, id: "z", code: "Z", name: "West warehouse", branchId: "b", address: null, description: null },
];
const locations: StorageLocationDto[] = [
  { ...defaults, id: "east", warehouseId: "a", code: "EAST", name: "East bin", isStockable: true, isDefault: false, parentId: null, locationType: "bin" },
  { ...defaults, id: "old", warehouseId: "a", code: "OLD", name: "Old bin", isStockable: true, isDefault: false, parentId: null, locationType: "bin", status: "inactive" },
  { ...defaults, id: "west", warehouseId: "z", code: "WEST", name: "West bin", isStockable: true, isDefault: false, parentId: null, locationType: "bin" },
];

function fixture() {
  let account = "";
  const calls = {
    balance: [] as StockBalanceRequest[], available: [] as StockBalanceRequest[], listBalances: 0,
    item: [] as string[], warehouse: [] as string[], history: [] as InventoryHistoryRequest[],
    consistency: [] as StockBalanceRequest[], execute: 0, documents: 0, directory: 0, locations: [] as string[], logout: 0,
  };
  const page = <T,>(items: T[]) => ({ items, total: items.length, page: 1, pageSize: 100 });
  const inventory: WarehouseApi["inventory"] = {
    async listStockBalances() {
      calls.listBalances++;
      return [
        { itemId: simple, warehouseId: "a", locationId: "east", onHand: exact },
        { itemId: variant, warehouseId: "a", locationId: "old", onHand: "1.250" },
        { itemId: variant, warehouseId: "z", locationId: "west", onHand: "3.125" },
      ];
    },
    async getStockBalance(request) {
      calls.balance.push(request);
      return { ...request, warehouseId: "a", baseUnitId: "kg", onHand: request.locationId === "east" ? exact : null };
    },
    async getAvailableQuantity(request) {
      calls.available.push(request);
      return { ...request, warehouseId: "a", baseUnitId: "kg", onHand: exact, available: exact };
    },
    async getStockItemStock({ itemId }) {
      calls.item.push(itemId);
      if (itemId === empty) return { itemId, baseUnitId: "kg", onHand: "0.000", balances: [] };
      if (itemId === simple) return { itemId, baseUnitId: "kg", onHand: exact, balances: [
        { itemId, warehouseId: "a", locationId: "east", onHand: exact },
      ] };
      if (itemId === variant) return { itemId, baseUnitId: "pc", onHand: "4.375", balances: [
        { itemId, warehouseId: "z", locationId: "west", onHand: "3.125" },
        { itemId, warehouseId: "a", locationId: "old", onHand: "1.250" },
      ] };
      throw new ClientError("STOCK_ITEM_NOT_FOUND", "صنف المخزون غير موجود");
    },
    async getWarehouseStock({ warehouseId }) {
      calls.warehouse.push(warehouseId);
      return { warehouseId, items: warehouseId === "z" ? [] : [
        { itemId: variant, onHand: "1.250", balances: [
          { itemId: variant, locationId: "old", warehouseId, onHand: "1.250" },
        ] },
        { itemId: simple, onHand: exact, balances: [
          { itemId: simple, locationId: "east", warehouseId, onHand: exact },
          { itemId: simple, locationId: "old", warehouseId, onHand: "0.000" },
        ] },
      ] };
    },
    async getInventoryHistory(request) {
      calls.history.push(request);
      return { movements: [], nextBeforeMovementId: null };
    },
    async verifyBalanceConsistency(request) {
      calls.consistency.push(request);
      return { ...request, warehouseId: "a", baseUnitId: "kg", discrepancies: request.locationId === "east" ? [] : [
        { onHand: null, ledger: "-1.375" },
      ] };
    },
    async execute(_command: StockCommand): Promise<StockResult> { calls.execute++; return { rows: [] }; },
    async listDocuments() { calls.documents++; return { items: [], nextCursor: null }; },
    async getDocument() { return null; },
    async createDraft() { return { id: "saved" }; },
    async updateDraft() { return { id: "saved" }; },
    async cancelDraft() { return { id: "saved" }; },
    async postDocument() { return { id: "saved" }; },
    async reverseDocument() { return { id: "saved" }; },
    async listCountSessions() { return { items: [], nextCursor: null }; },
    async getCountSession() { return null; },
    async startCountSession() { return { id: "saved" }; },
    async updateCountActuals() { return { id: "saved" }; },
    async saveCountActualsBatch({ session, version }) { return { id: session, version: version + 1 }; },
    async reviewCountSession() { return { id: "saved" }; },
    async postCountSession() { return { id: "saved", countSessionId: "saved", adjustmentDocumentId: "saved" }; },
    async cancelCountSession() { return { id: "saved" }; },
  };
  const identity = {
    async setupRequired() { return false; },
    async getCapabilities(): Promise<SessionCapabilities> {
      return { authenticated: Boolean(account), permissions: account && account !== "denied"
        ? ["read", "draft", "count", "post", "reverse"] : [] };
    },
    async login({ name }) { account = name; },
    async logout() { calls.logout++; account = ""; },
  } satisfies Pick<WarehouseApi["identity"], "getCapabilities" | "setupRequired" | "login" | "logout">;
  const system = {
    async getAppInfo() { return { appName: "WMS", databaseReady: true }; },
  } satisfies WarehouseApi["system"];
  const catalog = {
    products: {
      async lookup() { calls.directory++; return products; },
      async list(_input): Promise<Page<ProductListItem>> { return page([]); },
      async deactivate(_input): ReturnType<WarehouseApi["catalog"]["products"]["deactivate"]> {
        throw new Error("Unexpected product deactivation");
      },
      async get({ id }) {
        return {
          product: { ...defaults, ...products.find(product => product.id === id)!, categoryId: "cat", brandId: null,
            description: null, imagePath: null, allowDecimalQuantity: true },
          categoryName: "Family", brandName: null, baseUnitName: "كيلوغرام", baseUnitSymbol: "kg",
          packaging: [{ id: "pack", ownerType: "product", ownerId: id, unitId: "kg", unitName: "عبوة", unitSymbol: "kg",
            factorLabel: "3/2", numerator: 3, denominator: 2, status: "active" }],
          variants: [], barcodes: [],
        };
      },
    } satisfies Pick<WarehouseApi["catalog"]["products"], "lookup" | "list" | "get" | "deactivate">,
    variants: {
      async list() { return page(variants); },
      async get() { return { ...variants[0], baseUnitId: "pc", baseUnitSymbol: "pc", attributes: [], packaging: [], barcodes: [] }; },
    } satisfies Pick<WarehouseApi["catalog"]["variants"], "list" | "get">,
    units: { async lookup() { return units; } } satisfies Pick<WarehouseApi["catalog"]["units"], "lookup">,
    categories: { async lookup() { return []; } } satisfies Pick<WarehouseApi["catalog"]["categories"], "lookup">,
    brands: { async lookup() { return []; } } satisfies Pick<WarehouseApi["catalog"]["brands"], "lookup">,
    packaging: { async list() { return page([]); } } satisfies Pick<WarehouseApi["catalog"]["packaging"], "list">,
    barcodes: {
      async list(_input): Promise<Page<BarcodeView>> { return page([]); },
      async find(_input): Promise<BarcodeMatch> { throw new Error("Unknown fixture barcode"); },
      async label(_input): Promise<BarcodeLabel> { throw new Error("Unknown fixture barcode"); },
    } satisfies Pick<WarehouseApi["catalog"]["barcodes"], "list" | "find" | "label">,
  };
  const warehouses = {
    warehouses: {
      async list() { return page(sites); },
      async get(_input) {
        return { warehouse: sites[0], defaultLocation: locations[0], branch: stockLocation("east", "East bin").branch };
      },
    } satisfies Pick<WarehouseApi["warehouses"]["warehouses"], "list" | "get">,
    locations: {
      async list({ warehouseId }) {
        calls.locations.push(warehouseId);
        return page(locations.filter(place => place.warehouseId === warehouseId));
      },
      async stockable(): Promise<ResolvedLocationDto[]> { return []; },
      async get(_request: { id: string }): Promise<ResolvedLocationDto> { throw new Error("Unknown fixture location"); },
      async tree({ parentId }): Promise<StorageLocationDto[]> {
        return parentId === "east" ? [{ ...locations[1], parentId }] : parentId ? [] : [locations[0]];
      },
    } satisfies Pick<WarehouseApi["warehouses"]["locations"], "list" | "stockable" | "get" | "tree">,
  };
  return { api: { inventory, identity, system, catalog, warehouses }, calls, endSession: () => { account = ""; } };
}

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function until(condition: () => unknown, message: string) {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${message}\n${document.body.innerText.slice(0, 900)}`);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

const contains = (text: string) => (document.querySelector(".page-content")?.textContent ?? "").includes(text);
const see = (text: string) => until(() => contains(text), text);
const heading = (title: string) => until(() => document.querySelector(".page-content .page-title h2")?.textContent === title, title);
const node = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  assert(element, `Missing ${selector}`);
  return element;
};
const action = (text: string, scope = "button, a") => Array.from(document.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>(scope))
  .find(element => element.textContent?.trim() === text);

function click(text: string, scope?: string) {
  const element = action(text, scope);
  assert(element && !(element instanceof HTMLButtonElement && element.disabled), `Missing enabled control: ${text}`);
  element.click();
}

function setField(element: HTMLSelectElement | HTMLInputElement, value: string) {
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function selection(label: string) {
  const field = Array.from(document.querySelectorAll<HTMLSelectElement>(".inventory-report select"))
    .find(element => element.labels?.[0]?.firstChild?.textContent?.trim() === label);
  assert(field, `Missing field ${label}`);
  return field;
}

function select(label: string, value: string) {
  const field = selection(label);
  assert(Array.from(field.options).some(option => option.value === value), `Missing option ${label} / ${value}`);
  setField(field, value);
}

async function login(name = "reader") {
  await until(() => document.querySelector(".login-card button:not(:disabled)"), "login form");
  setField(node<HTMLInputElement>(".login-card [name=name]"), name);
  setField(node<HTMLInputElement>(".login-card [name=password]"), "does-not-leave-renderer");
  node<HTMLFormElement>(".login-card form").requestSubmit();
  await until(() => document.querySelector(".side-nav"), "signed-in shell");
}

const documentFixture = (changes: Partial<DocumentDetail> = {}): DocumentDetail => ({
  id: "fixture", type: "RECEIPT", status: "DRAFT", version: 1, isCompensation: false,
  originalDocumentId: null, compensationDocumentId: null, countSessionId: null,
  created: null, posted: null, cancelled: null, reversed: null, reason: null, movements: [], lines: [],
  ...changes,
});

function route(path: string) {
  window.location.hash = path;
}

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const rendererTurn = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const press = (element: Element, key: string, shiftKey = false) => {
  element.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
};

function stockLocation(id: string, name: string, active = true): ResolvedLocationDto {
  const location = { ...locations[0], id, code: id, name, status: active ? "active" : "inactive" } as const;
  return {
    location,
    warehouse: sites[0],
    branch: { ...defaults, id: "b", code: "B", name: "Branch", description: null, address: null, phone: null, contactName: null },
    path: [{ id, code: id, name }],
    effectiveActive: active,
  };
}

function operationField(label: string) {
  const field = Array.from(document.querySelectorAll<HTMLSelectElement>(".inventory-entry select"))
    .find(element => element.labels?.[0]?.firstChild?.textContent?.trim() === label);
  assert(field, `Missing Stock Operations field: ${label}`);
  return field;
}

function chooseOperationValue(label: string, value: string) {
  flushSync(() => setField(operationField(label), value));
}

type BrowserCase = (test: ReturnType<typeof fixture>) => Promise<void>;
const cases: Record<string, BrowserCase> = {
  async "navigation and access"({ calls }) {
    await login("denied");
    await heading("المخزون");
    await see("لا تملك صلاحية عرض بيانات المخزون.");
    assert(!action("المخزون", ".side-nav a") && calls.directory === 0, "Denied users must not load the directory or see the sidebar link");
    route("/");
    await see("مرحبًا بك");
    assert(!document.querySelector('.quick-links a[href="#/inventory"]'), "Dashboard must hide the Inventory link");
    click("تبديل المستخدم");
    await login();
    click("المخزون", ".side-nav a");
    await heading("نظرة عامة على المخزون");
    click("سجل الحركات", ".inventory-nav a");
    await heading("سجل حركات المخزون");
    assert(action("سجل الحركات", ".inventory-nav a")?.getAttribute("aria-current") === "page", "Active Inventory navigation");
    assert(calls.locations.join(",") === "a,z", "Label lists should be reused between reports");
    assert(document.documentElement.scrollWidth <= window.innerWidth, "Navigation must fit the desktop workspace");
    click("عمليات المخزون", ".inventory-nav a");
    await heading("عمليات المخزون");
    await until(() => calls.documents > 0, "Stock Operations loads through the named listing");
    click("الأصناف", ".side-nav a");
    await heading("الأصناف");
  },

  async "scoped overview and balances"({ api, calls }) {
    await login();
    await heading("نظرة عامة على المخزون");
    await see(exact);
    await see("3.125");
    assert(calls.listBalances === 1 && !selection("الصنف").value && !selection("الموقع").value, "Opening Inventory shows balances with no selection");
    const search = node<HTMLInputElement>(".inventory-report .search-field input");
    setField(search, " var-001 ");
    await until(() => !contains(exact) && contains("3.125"), "case-insensitive SKU search");
    setField(search, "simple part");
    await until(() => contains(exact) && !contains("3.125"), "item-name search");
    setField(search, "missing-item");
    await see("لا توجد أرصدة ضمن هذا النطاق.");
    click("مسح الفلاتر");
    await see(exact);
    select("المخزن", "z");
    await until(() => contains("3.125") && !contains(exact) && !contains("1.250"), "warehouse filter without choosing an item");
    select("الموقع", "west");
    assert(calls.listBalances === 1 && calls.item.join(",") === "", "Changing search, warehouse and location reuses the list");
    click("مسح الفلاتر");
    await see(exact);
    select("الموقع", "old");
    await until(() => contains("1.250") && !contains("3.125") && !contains(exact), "location-only filter");
    click("مسح الفلاتر");
    await see(exact);
    select("الصنف", simple);
    await until(() => selection("الصنف").value === simple, "rendered item selection");
    select("الموقع", "east");
    await until(() => document.querySelector(".inventory-metrics")?.textContent?.includes(exact), "scoped availability");
    assert(calls.available.length === 1 && calls.balance.length === 0, "Overview should use one availability call");
    click("عرض الأرصدة");
    await heading("أرصدة المخزون");
    await see(exact);
    await see("كيلوغرام");
    assert(calls.balance[0]?.locationId === "east" && contains("Simple part") && contains("Central warehouse"), "Exact balance must show enriched identity");
    const priorItemRequests = calls.item.length;
    select("الموقع", "old");
    await see("لا يوجد رصيد مسجّل");
    select("المخزن", "z");
    await see("لا توجد أرصدة ضمن هذا النطاق.");
    assert(calls.item.slice(priorItemRequests).join(",") === simple, "Clearing a location should browse item balances");
    select("المخزن", "a");
    await see(exact);
    assert(calls.item.length === priorItemRequests + 1, "Warehouse filter should reuse the fetched item balances");
    api.inventory.getStockBalance = async () => { throw new Error("sensitive internal error"); };
    select("الموقع", "east");
    await see("تعذّر تحميل بيانات المخزون");
    assert(!contains("sensitive internal error") && !contains(exact), "Failed filters must discard the previous balance and mask internals");
    click("مسح الفلاتر");
    await see("3.125");
    assert(contains(exact), "Balances also lists all stock after clearing filters");
  },

  async "balance pagination and filter reset"({ api }) {
    const list = api.inventory.listStockBalances;
    api.inventory.listStockBalances = async input => [
      ...await list(input),
      ...Array.from({ length: 52 }, (_, index) => ({
        itemId: simple, warehouseId: "a", locationId: `extra-${String(index).padStart(2, "0")}`, onHand: "2.000",
      })),
    ];
    route("/inventory/balances");
    await login();
    await see("صفحة 1");
    assert(document.querySelectorAll(".inventory-report tbody tr").length === 50, "Balances limits the number of rendered rows");
    click("التالي");
    await see("صفحة 2");
    await see("3.125");
    setField(node<HTMLInputElement>(".inventory-report .search-field input"), "simple part");
    await see("صفحة 1");
    assert(!contains("3.125") && contains(exact), "Filtering searches all rows and starts at the first page");
    click("مسح الفلاتر");
    await see("النتائج: 55");
  },

  async "stock item identity and totals"({ calls }) {
    route("/inventory/items?item=v%3Aone");
    await login();
    await see("4.375");
    await see("Family / Small");
    assert(contains("VAR-001") && contains("قطعة") && contains("West warehouse") && contains("Central warehouse"), "Variant identity, base unit and warehouse breakdown");
    assert(calls.item.join(",") === variant && !Array.from(document.querySelectorAll("option")).some(option => option.value === "p:parent"), "Variant and virtual parent must stay distinct");
    select("الصنف", empty);
    await see("0.000");
    await see("لا توجد أرصدة");
    route("/inventory/items?item=bad");
    await see("معرّف صنف المخزون غير صالح.");
    assert(!calls.item.includes("bad"), "Invalid identifier must not call IPC");
    route("/inventory/items?item=p%3Aunknown");
    await see("صنف المخزون غير موجود.");
  },

  async "warehouse reporting and search"({ calls }) {
    route("/inventory/warehouses");
    await login();
    await heading("المخزون حسب المخزن");
    select("المخزن", "a");
    await see(exact);
    await see("غير نشط");
    const rows = Array.from(document.querySelectorAll(".inventory-report table:first-of-type tbody tr"));
    assert(rows.length >= 2 && rows[0].textContent?.includes("BASE-001"), "Warehouse results are ordered by stable identity");
    assert(contains("Old bin") && contains("East bin") && contains("1.250"), "Report includes every location and exact per-item totals");
    setField(node<HTMLInputElement>(".inventory-report .search-field input"), "var-001");
    await until(() => !contains("Simple part") && contains("Family / Small"), "client-side SKU search");
    assert(calls.warehouse.join(",") === "a", "Search must not refetch warehouse stock");
    click("Family / Small");
    await see("4.375");
    route("/inventory/warehouses?warehouse=z");
    await see("لا توجد أرصدة في هذا المخزن.");
    assert(calls.warehouse.at(-1) === "z", "Second warehouse requested");
  },

  async "movement cursor, errors, and stale requests"({ api, calls }) {
    const old = defer<InventoryHistoryResult>();
    let pagesAfterCursor = 0;
    const movement = (itemId: string, movementId: string, delta: string, documentId = "DOC-1") => (
      { itemId, movementId, delta, documentId, locationId: "old" }
    );
    api.inventory.getInventoryHistory = async request => {
      calls.history.push(request);
      if (request.beforeMovementId) {
        if (++pagesAfterCursor === 1) {
          return { movements: [movement(request.itemId, "38", "0.000", "OLDER-DOCUMENT")], nextBeforeMovementId: null };
        }
        return old.promise;
      }
      if (request.locationId === "east") throw new Error("internal history error");
      if (request.locationId === "old") return { movements: [], nextBeforeMovementId: null };
      return { movements: [movement(request.itemId, "9223372036854775807", "1.375"), movement(request.itemId, cursor, "-0.125")], nextBeforeMovementId: cursor };
    };
    route("/inventory/history?item=v%3Aone");
    await login();
    await see("+1.375");
    const ids = Array.from(document.querySelectorAll(".inventory-report tbody tr"), row => row.firstElementChild?.textContent);
    assert(ids.join(",") === `9223372036854775807,${cursor}` && contains("-0.125") && contains("DOC-1"), "Signed deltas and descending exact movement IDs");
    click("التالي");
    await see("OLDER-DOCUMENT");
    assert(calls.history.at(-1)?.beforeMovementId === cursor && node<HTMLButtonElement>('.pagination button:last-child').disabled, "The next page uses the exact cursor and stops at the end");
    click("السابق");
    await see("+1.375");
    assert(calls.history.at(-1)?.beforeMovementId === undefined, "Previous uses the earlier cursor");
    click("التالي");
    await see("جارٍ تحميل البيانات");
    assert(!contains("+1.375"), "Previous page data must clear while loading");
    await until(() => pagesAfterCursor === 2, "pending cursor request");
    select("الموقع", "old");
    await see("لا توجد حركات مخزون");
    assert(calls.history.at(-1)?.beforeMovementId === undefined && calls.history.at(-1)?.locationId === "old", "Changing scope clears the cursor stack");
    old.resolve({ movements: [movement(variant, "1", "4.000", "STALE-DOCUMENT")], nextBeforeMovementId: null });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert(!contains("STALE-DOCUMENT") && contains("لا توجد حركات مخزون"), "A late page must not overwrite the new filter results");
    select("الموقع", "east");
    await see("تعذّر تحميل بيانات المخزون");
    assert(!contains("STALE-DOCUMENT") && !contains("internal history error"), "Stale and internal data must stay out of the UI");
    assert(calls.history.every(call => !!call.limit && call.limit <= 200 && call.itemId === variant), "Bounded history pages for the exact item");
  },

  async "read-only consistency"({ api, calls }) {
    route("/inventory/consistency?item=p%3Aone&location=east");
    await login();
    await heading("التحقق من اتساق الرصيد");
    assert(!calls.consistency.length, "Verification requires explicit action");
    click("تحقق من الاتساق");
    await see("الرصيد المسجّل مطابق");
    select("الموقع", "old");
    await see("اختر الصنف والموقع ثم اضغط");
    assert(calls.consistency.length === 1 && !contains("الرصيد المسجّل مطابق"), "New scope must clear the previous result");
    click("تحقق من الاتساق");
    await see("يوجد اختلاف");
    assert(contains("-1.375") && contains("لا يوجد رصيد مسجّل") && contains("كيلوغرام"), "Mismatch shows the actual response values");
    api.inventory.verifyBalanceConsistency = async () => { throw new Error("internal diagnostic error"); };
    click("تحقق من الاتساق");
    await see("تعذّر تحميل بيانات المخزون");
    assert(!contains("internal diagnostic error") && !contains("-1.375") && calls.execute === 0, "Verification errors are safe and verification issues no commands");
  },

  async "session expiration, logout, and account switching"({ api, calls, endSession }) {
    const slow = defer<Awaited<ReturnType<InventoryQueryApi["getStockItemStock"]>>>();
    const stock = api.inventory.getStockItemStock;
    api.inventory.getStockItemStock = request => {
      if (request.itemId !== variant) return stock(request);
      calls.item.push(request.itemId);
      return slow.promise;
    };
    route("/inventory/items?item=p%3Aone");
    await login();
    await see(exact);
    select("الصنف", variant);
    await until(() => calls.item.includes(variant), "in-flight request before logout");
    click("تبديل المستخدم");
    await until(() => document.querySelector(".login-card button:not(:disabled)"), "logout clears the session");
    assert(!document.querySelector(".inventory-report") && !window.location.hash.includes("item=") && calls.logout === 1, "Logout removes inventory data and selected IDs");
    await login("other");
    await see("اختر صنفًا لعرض تفاصيل مخزونه.");
    slow.resolve({ itemId: variant, baseUnitId: "pc", onHand: "4321.001", balances: [] });
    api.inventory.getStockItemStock = async () => { throw new Error("تسجيل الدخول مطلوب"); };
    endSession();
    select("الصنف", simple);
    await until(() => document.querySelector(".login-card"), "backend expiration returns to login");
    assert(!contains(exact) && !contains("4321.001") && !window.location.hash.includes("item="), "Neither account can see the previous response after expiration");
    await login();
    await heading("المخزون حسب الصنف");
    api.inventory.getStockItemStock = async () => { throw new ClientError("FORBIDDEN", "الصلاحية غير متاحة"); };
    select("الصنف", simple);
    await see("لا تملك صلاحية عرض بيانات المخزون.");
    assert(!document.querySelector(".inventory-report"), "Backend permission denial removes the reports");
  },
  async "stock operations lookup and document flows"({ api }) {
    let sku = "BASE-001";
    let places = [stockLocation("west", "West bin"), stockLocation("east", "East bin")];
    const saved = [
      { item: simple, location: "old", destination: "missing", quantity: "1.125" },
      { item: variant, location: "east", destination: "west", quantity: "0.001" },
      { item: "p:unknown", location: "east", destination: "west", quantity: "2" },
    ];
    const commands: StockCommand[] = [];
    api.warehouses.locations.stockable = async () => places;
    api.warehouses.locations.get = async ({ id }) => {
      if (id === "old") return stockLocation(id, "Old bin", false);
      throw new Error("الموقع غير موجود");
    };
    api.catalog.products.lookup = async () => products.filter(product => product.id !== "empty")
      .map(product => product.id === "one" ? { ...product, sku } : product);
    api.catalog.variants.list = async () => ({ items: [{ ...variants[0], status: "active" }], total: 1, page: 1, pageSize: 100 });
    const transfer = documentFixture({ id: "historical-transfer", type: "TRANSFER", lines: saved.map((line, ordinal) => ({
      ...line, ordinal, itemInfo: null, packaging: null, direction: null, enteredUnit: null, baseUnit: null,
      numerator: null, denominator: null, snapshot: null, baseThousandths: [null, "9223372036854775807", "-1"][ordinal],
      sourceLocationId: line.location, destinationLocationId: line.destination,
    })) });
    const issue = documentFixture({ id: "posted-issue", type: "ISSUE", status: "POSTED" });
    api.inventory.listDocuments = async () => ({ items: [transfer, issue], nextCursor: null });
    api.inventory.getDocument = async ({ document }) => document === transfer.id ? transfer : issue;
    api.inventory.createDraft = async ({ type, lines }) => {
      const kind = type.toLowerCase() as "receipt" | "issue" | "transfer";
      commands.push({ op: "draft", kind, lines });
      return { id: "saved" };
    };
    api.inventory.startCountSession = async ({ location }) => { commands.push({ op: "count", location }); return { id: "saved" }; };
    api.inventory.reverseDocument = async input => { commands.push({ op: "reverse", ...input }); return { id: "saved" }; };
    const ready = () => until(() => !node<HTMLFieldSetElement>(".inventory-page fieldset").disabled, "stock command finished");
    const received = async (expected: StockCommand) => {
      await until(() => commands.some(command => JSON.stringify(command) === JSON.stringify(expected)), JSON.stringify(expected));
      if (expected.op === "draft") await until(() => !node(".inventory-lines").textContent, "draft lines cleared after save");
      await ready();
    };
    route("/inventory/operations");
    await login();
    await see("BASE-001");
    const location = operationField("الموقع");
    assert(Array.from(location.options).map(option => option.value).join(",") === ",west,east", "Eligible options retain API order");
    assert(location.options[1].text === "Central warehouse · West bin", "Eligible option shows the Warehouse/path");
    const item = operationField("الصنف");
    assert(Array.from(item.options).some(option => option.value === simple && option.text.includes("BASE-001"))
      && Array.from(item.options).some(option => option.value === variant && option.text.includes("VAR-001")), "Stock item IDs and labels preserve product and variant identity");
    chooseOperationValue("الموقع", "west");
    chooseOperationValue("الصنف", simple);
    sku = "BASE-REFRESHED";
    places = [stockLocation("east", "East updated"), stockLocation("west", "West updated")];
    click("تحديث المواقع والمستندات");
    await see("West updated");
    await ready();
    assert(location.value === "west" && item.value === simple && location.options[1].value === "east", "Data refresh rebuilds ordered indexes and preserves active selections");
    await see("BASE-REFRESHED");

    for (const kind of ["receipt", "issue"] as const) {
      chooseOperationValue("العملية", kind);
      click("إضافة سطر");
      await until(() => node(".inventory-lines").textContent?.includes("BASE-REFRESHED · 1"), "Lines use the first matching item's refreshed SKU");
      click("حفظ مسودة");
      await received({ op: "draft", kind, lines: [{ item: simple, location: "west", quantity: "1" }] });
    }
    chooseOperationValue("العملية", "transfer");
    chooseOperationValue("الموقع الوجهة", "west");
    assert(action("إضافة سطر")?.matches(":disabled"), "Transfer requires a distinct destination");
    chooseOperationValue("الموقع الوجهة", "east");
    chooseOperationValue("الصنف", variant);
    click("إضافة سطر");
    await until(() => node(".inventory-lines").textContent?.includes("VAR-001 · 1"), "Transfer line shows the selected variant");
    click("حفظ مسودة");
    await received({ op: "draft", kind: "transfer", lines: [{ item: variant, location: "west", quantity: "1", destination: "east" }] });
    chooseOperationValue("العملية", "count");
    await see("لا يشمل المواقع الفرعية");
    click("بدء الجرد وقفل الموقع");
    await received({ op: "count", location: "west" });
    click("عكس المستند");
    await until(() => action("تأكيد العكس", '[role="dialog"] button')?.matches(":enabled"), "reverse confirmation");
    click("تأكيد العكس", '[role="dialog"] button');
    await received({ op: "reverse", document: "posted-issue", command: "reverse:posted-issue" });
    click("تفاصيل", ".inventory-documents tbody tr:first-child button");
    await until(() => {
      const result = document.querySelector(".inventory-page fieldset > table")?.textContent ?? "";
      return [exact, "-0.001", "VAR-001", "p:unknown", "Central warehouse · West updated",
        "موقع غير متاح حاليًا (missing)"].every(value => result.includes(value));
    }, "Results use refreshed labels, preserve exact quantities and show unknown IDs");
    await ready();

    click("تعديل");
    await until(() => action("إغلاق تعديل المسودة"), "transfer editor opened");
    await see("Central warehouse · Old bin — غير متاح لعملية جديدة");
    const source = operationField("الموقع المصدر");
    const dest = operationField("الموقع الوجهة");
    assert(source.value === "old" && source.selectedOptions[0].disabled, "Historical source remains selected and disabled");
    assert(dest.value === "missing" && dest.selectedOptions[0].disabled
      && dest.selectedOptions[0].text === "موقع غير متاح حاليًا (missing)", "Unknown destination keeps its ID and fallback");
    assert(action("إضافة سطر")?.matches(":disabled"), "Unavailable locations cannot be added to new lines");
    const lines = node(".inventory-lines").textContent ?? "";
    assert(lines.includes("BASE-REFRESHED · 1.125") && lines.includes("VAR-001 · 0.001") && lines.includes("p:unknown · 2"), "Saved lines keep identity, exact quantities and unknown-item fallback");
    places = [...places, stockLocation("old", "Reactivated bin")];
    click("تحديث المواقع والمستندات");
    await see("Reactivated bin");
    await ready();
    assert(source.value === "old" && !source.selectedOptions[0].disabled, "Eligibility refresh restores the active option for the same ID");
    click("إغلاق تعديل المسودة");
    await until(() => !node(".inventory-lines").textContent, "Closing a draft clears its lines");
  },

  async "stock operations session isolation"({ api }) {
    let firstAccount = true;
    const late = defer<ResolvedLocationDto>();
    let requested = false;
    api.warehouses.locations.stockable = async () => firstAccount ? [stockLocation("east", "First account bin")] : [stockLocation("west", "Second account bin")];
    api.warehouses.locations.get = () => { requested = true; return late.promise; };
    api.catalog.products.lookup = async () => products.map(product => product.id === "one"
      ? { ...product, sku: firstAccount ? "FIRST-SKU" : "SECOND-SKU" } : product);
    const first = documentFixture({ id: "first-draft", lines: [{
      ordinal: 0, item: simple, itemInfo: null, location: "old", destination: null, quantity: "1", packaging: null,
      direction: null, enteredUnit: null, baseUnit: null, numerator: null, denominator: null, baseThousandths: null, snapshot: null,
      sourceLocationId: null, destinationLocationId: "old",
    }] });
    api.inventory.listDocuments = async () => ({ items: firstAccount ? [first] : [], nextCursor: null });
    api.inventory.getDocument = async () => first;
    route("/inventory/operations");
    await login();
    await see("FIRST-SKU");
    click("تعديل");
    await until(() => requested, "historical location lookup pending");
    click("تبديل المستخدم");
    await until(() => document.querySelector(".login-card button:not(:disabled)"), "logout clears Stock Operations");
    assert(!document.querySelector(".inventory-page"), "Stock Operations unmounts at logout");
    firstAccount = false;
    await login("other");
    await see("SECOND-SKU");
    late.resolve(stockLocation("old", "Late historical bin", false));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    assert(contains("Second account bin") && !contains("FIRST-SKU") && !contains("First account bin")
      && !contains("Late historical bin") && !contains("first-draft"), "Account switch clears indexes, selections and pending historical results");
    assert(operationField("الموقع").value === "" && operationField("الصنف").value === "", "New session starts with empty form selections");
  },

  async "document filters, paging, and pending commands"({ api }) {
    const first = documentFixture({ id: "adjustment-page-one", type: "ADJUSTMENT", reason: "اختبار السبب" });
    const second = documentFixture({ id: "adjustment-page-two", type: "ADJUSTMENT", status: "CANCELLED" });
    const listing = defer<Awaited<ReturnType<StockOperationsApi["listDocuments"]>>>();
    const posting = defer<{ id: string }>();
    const postCalls: Parameters<StockOperationsApi["postDocument"]>[0][] = [];
    const requests: Parameters<StockOperationsApi["listDocuments"]>[0][] = [];
    api.inventory.listDocuments = async input => {
      requests.push(input);
      if (input.search === "error") throw new Error("local database path");
      if (input.search === "missing") return { items: [], nextCursor: null };
      if (input.cursor === "20") return { items: [second], nextCursor: null };
      return listing.promise;
    };
    api.inventory.getDocument = async ({ document }) => document === first.id ? first : second;
    api.inventory.postDocument = async input => {
      postCalls.push(input);
      return posting.promise;
    };
    route("/inventory/operations");
    await login();
    await see("جارٍ تحميل المستندات");
    listing.resolve({ items: [first], nextCursor: "20" });
    await see(first.id);
    const filters = node(".inventory-page .filters");
    const search = filters.querySelector<HTMLInputElement>('input[type="search"]')!;
    const type = filters.querySelector<HTMLSelectElement>("select")!;
    setField(type, "ADJUSTMENT");
    await until(() => requests.at(-1)?.type === "ADJUSTMENT", "type filter sent to the application");
    await until(() => action("التالي", ".inventory-page nav button")?.matches(":enabled"), "document next page");
    click("التالي", ".inventory-page nav button");
    await see(second.id);
    assert(!action("اعتماد", ".inventory-documents button"), "Cancelled rows have no posting action");
    click("السابق", ".inventory-page nav button");
    await see(first.id);
    setField(search, "missing");
    await see("لا توجد مستندات أو جلسات");
    assert(requests.at(-1)?.cursor === undefined, "A new filter resets the cursor");
    setField(search, "error");
    await see("تعذّر إتمام الطلب");
    assert(!contains("local database path"), "Unexpected errors remain private");
    setField(search, "");
    await see(first.id);
    click("تفاصيل", ".inventory-documents button");
    await see("اختبار السبب");
    click("اعتماد", ".inventory-documents button");
    const selector = '[role="dialog"] button[type="submit"]';
    await until(() => document.querySelector(selector)?.matches(":enabled"), "post confirmation ready");
    const submit = node<HTMLButtonElement>(selector);
    flushSync(() => { submit.click(); submit.click(); });
    await until(() => postCalls.length === 1, "one named posting call");
    assert(node<HTMLFieldSetElement>(".inventory-page fieldset").disabled, "Actions are disabled while posting is pending");
    // Exercise a filter state change while the old mutation handler is awaiting IPC.
    setField(search, "missing");
    await until(() => requests.at(-1)?.search === "missing", "new filter loaded while the command is in flight");
    const beforeCompletion = requests.length;
    posting.resolve({ id: first.id });
    await see("اكتملت العملية");
    await until(() => requests.length > beforeCompletion, "mutation invalidates the current document query");
    assert(requests.slice(beforeCompletion).every(input => input.search === "missing"),
      "A completed mutation does not fetch its captured filter");
    assert(!contains(first.id) || contains("اختبار السبب"), "The old document is only retained in the linked detail");
    assert(postCalls.length === 1 && postCalls[0].command === "post:" + first.id + ":1", "Confirmation uses the durable command key");
  },

  async "count batch partial success and stale reload"({ api }) {
    const ids = Array.from({ length: COUNT_ACTUALS_BATCH_LIMIT }, (_, index) => "p:batch-" + index);
    const stored = new Map([simple, ...ids].map(item => [item, "1"]));
    let version = 1;
    const detail = (): CountSessionDetail => ({
      id: "large-count", version, status: "DRAFT", location: "east", warehouseId: "a",
      adjustmentDocumentId: null, adjustmentStatus: null, adjustmentHasMovements: null,
      started: null, reviewed: null, posted: null, cancelled: null,
      lines: [...new Set([simple, ...ids, ...stored.keys()])].map(item => ({
        item, itemInfo: null, expectedThousandths: "1000",
        actual: stored.has(item) ? { quantity: stored.get(item)!, packaging: null } : null,
        reviewedThousandths: null, reviewedSnapshot: null, reviewedUnitId: null, reviewedBaseUnitId: null, varianceThousandths: null,
      })),
    });
    api.warehouses.locations.stockable = async () => [stockLocation("east", "East bin")];
    api.inventory.listCountSessions = async () => ({ items: [detail()], nextCursor: null });
    api.inventory.getCountSession = async () => detail();
    const requests: Parameters<StockOperationsApi["saveCountActualsBatch"]>[0][] = [];
    const first = defer<void>();
    api.inventory.saveCountActualsBatch = async input => {
      requests.push(input);
      if (requests.length === 1) await first.promise;
      if (requests.length === 2) {
        stored.set(empty, "9");
        version++;
        throw new ClientError("VERSION_CONFLICT", "تغيّرت البيانات");
      }
      assert(input.version === version, "Each request uses the authoritative version");
      for (const change of input.changes) {
        if ("remove" in change) stored.delete(change.item);
        else stored.set(change.item, change.quantity);
      }
      return { id: input.session, version: ++version };
    };
    route("/inventory/operations");
    await login();
    await see("large-count");
    click("تعديل", ".inventory-documents button");
    await see("إغلاق تعديل المسودة");
    click("تسجيل الفعلي");
    await until(() => node<HTMLInputElement>(".inventory-entry input").value === "1", "saved quantity loaded");
    setField(node<HTMLInputElement>(".inventory-entry input"), "0");
    await until(() => node<HTMLInputElement>(".inventory-entry input").value === "0", "explicit zero entered");
    click("إضافة سطر");
    await until(() => node(".inventory-lines li").textContent?.includes("· 0"), "zero stays in the editor");
    for (const item of ids) {
      const row = Array.from(document.querySelectorAll(".inventory-lines li")).find(node => node.textContent?.includes(item + " ·"));
      const remove = Array.from(row?.querySelectorAll("button") ?? []).find(node => node.textContent === "حذف");
      assert(remove, "Each saved actual has a remove control");
      flushSync(() => remove.click());
    }
    const save = action("حفظ التعديل")!;
    flushSync(() => { save.click(); save.click(); });
    await until(() => requests.length === 1, "one in-flight save");
    assert(node<HTMLFieldSetElement>(".inventory-page fieldset").disabled, "Pending save disables the editor");
    first.resolve();
    await see("بقي 1 تعديل دون حفظ");
    await see("تحميل النسخة الحالية من المسودة");
    assert(stored.get(simple) === "0" && requests[1].version === 2, "The first batch committed zero and advanced the version");
    assert(action("حفظ التعديل")?.matches(":disabled"), "A stale editor requires a refresh before retrying");
    click("تحميل النسخة الحالية من المسودة");
    await see("تم تحميل النسخة الحالية مع إبقاء تعديلاتك غير المحفوظة");
    assert(node(".inventory-lines").textContent?.includes("ZERO · 9"), "Reload shows unrelated concurrent updates");
    click("حفظ التعديل");
    await see("تم حفظ 1 من 1 تعديلات الجرد");
    assert(requests[2].version === 3 && requests[2].changes.length === 1 &&
      "remove" in requests[2].changes[0] && stored.get(empty) === "9" && stored.get(simple) === "0" && stored.size === 2,
    "Only the unsaved change is retried after refresh");
  },

  async "Catalog list ownership and current-filter invalidation"({ api }) {
    const first = defer<Page<ProductListItem>>();
    const failing = defer<Page<ProductListItem>>();
    const mutation = defer<Awaited<ReturnType<WarehouseApi["catalog"]["products"]["deactivate"]>>>();
    const requests: (string | null | undefined)[] = [];
    const item: ProductListItem = {
      ...products[0], updatedAt: "", categoryName: "Reference", brandName: null, baseUnitName: "Unit", baseUnitSymbol: "kg",
    };
    api.catalog.products.list = async ({ search, page }) => {
      requests.push(search);
      if (search === "first") return first.promise;
      if (search === "failing") return failing.promise;
      if (page === 2) throw new Error("Page two failed");
      return { items: search ? [{ ...item, name: search }] : [], total: search ? 21 : 0, page: 1, pageSize: 20 };
    };
    let mutationStarted = false;
    api.catalog.products.deactivate = async () => { mutationStarted = true; return mutation.promise; };
    route("/products");
    await login();
    const search = node<HTMLInputElement>('.search-field input');
    for (const input of ["first", "failing", "current"]) {
      setField(search, input);
      await until(() => requests.at(-1) === input, input + " list request");
    }
    await see("current");
    first.resolve({ items: [{ ...item, name: "obsolete result" }], total: 1, page: 1, pageSize: 20 });
    failing.reject(new Error("obsolete error"));
    await rendererTurn();
    assert(action("current", "table a") && !contains("obsolete"), "Late success and failure leave the current list intact");
    click("تعطيل", "table button");
    await until(() => mutationStarted, "Catalog mutation starts");
    setField(search, "new-filter");
    await see("new-filter");
    const beforeCompletion = requests.length;
    mutation.resolve((await api.catalog.products.get({ id: item.id })).product);
    await until(() => requests.length > beforeCompletion, "Catalog mutation refreshes the list");
    assert(requests.slice(beforeCompletion).every(value => value === "new-filter"), "Catalog refresh keeps the current filter");
    await see("new-filter");
    click("التالي", ".pagination button");
    await until(() => document.querySelector(".page-content .notice-error"), "next page reports a failure");
    click("السابق", ".pagination button");
    await see("new-filter");

    const existing = await api.catalog.products.get({ id: "one" });
    api.catalog.products.get = async ({ id }) => {
      if (id === "unavailable") throw new Error("Missing product");
      return existing;
    };
    route("/products/one/edit");
    await heading("تعديل الصنف");
    route("/products/unavailable/edit");
    await until(() => document.querySelector(".page-content .notice-error"), "new edit route error");
    assert(!contains(existing.product.name) && !document.querySelector(".page-content form"), "The old editor is absent on a failed deep link");
  },

  async "Barcode row lookup and label ownership"({ api }) {
    const oldLookup = defer<BarcodeMatch>();
    const oldLabel = defer<BarcodeLabel>();
    const product = await api.catalog.products.get({ id: "one" });
    const barcode: BarcodeView = {
      id: "row", code: "row-code", productId: "one", variantId: null, productName: product.product.name,
      variantName: null, packagingLabel: null, productPackagingUnitId: null, variantPackagingUnitId: null, createdAt: "",
    };
    api.catalog.barcodes.list = async () => ({ items: [barcode], total: 1, page: 1, pageSize: 20 });
    const lookups: string[] = [];
    api.catalog.barcodes.find = async ({ code }) => {
      lookups.push(code);
      if (code === "row-code") return oldLookup.promise;
      return { barcode: { ...barcode, code }, product: { ...product, product: { ...product.product, name: code } } };
    };
    let labels = 0;
    api.catalog.barcodes.label = async () => { labels++; return oldLabel.promise; };
    route("/barcodes");
    await login();
    await until(() => action("عرض", "table button"), "barcode row");
    click("عرض", "table button");
    await until(() => lookups.includes("row-code"), "row lookup issued");
    const input = node<HTMLInputElement>(".lookup-bar input");
    const form = node<HTMLFormElement>(".lookup-bar");
    setField(input, "typed-code");
    form.requestSubmit();
    await until(() => document.querySelector(".lookup-result h3")?.textContent === "typed-code", "typed barcode result");
    click("تجهيز ملصق");
    await until(() => labels === 1, "previous barcode label issued");
    setField(input, "latest-code");
    form.requestSubmit();
    await until(() => document.querySelector(".lookup-result h3")?.textContent === "latest-code", "latest barcode result");
    oldLookup.reject(new Error("obsolete barcode error"));
    oldLabel.resolve({ code: "typed-code", productName: "obsolete label", sku: "", variantName: null, unitLabel: null, attributeSummary: null });
    await rendererTurn();
    assert(!document.querySelector(".barcode-label") && !document.querySelector(".page-content .notice-error"),
      "Superseded row failure and label success leave the latest lookup intact");
  },

  async "Operations read failures and cursors settle independently"({ api }) {
    const directory = defer<ResolvedLocationDto[]>();
    const docs = defer<Awaited<ReturnType<StockOperationsApi["listDocuments"]>>>();
    const count: CountSessionSummary = {
      id: "count-page-one", version: 1, status: "DRAFT", location: "east",
      adjustmentDocumentId: null, adjustmentStatus: null,
    };
    let directoryCalls = 0;
    let documentCalls = 0;
    let failCounts = false;
    api.warehouses.locations.stockable = async () => { directoryCalls++; return directory.promise; };
    api.inventory.listDocuments = async () => {
      documentCalls++;
      return documentCalls === 1 ? docs.promise : { items: [documentFixture({ id: "available-document" })], nextCursor: null };
    };
    api.inventory.listCountSessions = async ({ cursor }) => {
      if (failCounts) throw new Error("private count failure");
      return cursor
        ? { items: [{ ...count, id: "count-page-two" }], nextCursor: null }
        : { items: [count], nextCursor: "next" };
    };
    route("/inventory/operations");
    await login();
    await see(count.id);
    const pages = '[aria-label="صفحات الجرد"] button';
    click("التالي", pages);
    await see("count-page-two");
    assert(documentCalls === 1 && directoryCalls === 1,
      `Paging counts does not issue document or directory IPC (documents ${documentCalls}, directory ${directoryCalls})`);
    docs.reject(new Error("private document failure"));
    directory.reject(new Error("private directory failure"));
    await until(() => document.querySelectorAll(".inventory-page [role=alert]").length === 2, "independent document and directory errors");
    assert(contains("count-page-two") && !contains("private"), "Visible counts survive errors from the other reads");
    const alerts = [...document.querySelectorAll(".inventory-page [role=alert]")];
    alerts.find(alert => alert.textContent?.includes("المستندات"))?.querySelector("button")?.click();
    await see("available-document");
    assert(directoryCalls === 1, "Retrying documents does not reload the directory");
    failCounts = true;
    click("السابق", pages);
    await until(() => [...document.querySelectorAll(".inventory-page [role=alert]")]
      .some(alert => alert.textContent?.includes("جلسات الجرد")), "count request has its own error");
    assert(contains("available-document") && Number(documentCalls) === 2, "A count failure leaves the document result intact");
  },

  async "Historical location requests survive detail changes without duplicate IPC"({ api }) {
    const location = defer<ResolvedLocationDto>();
    const calls: string[] = [];
    api.warehouses.locations.get = async ({ id }) => { calls.push(id); return location.promise; };
    api.inventory.getDocument = async ({ document }) => documentFixture({ id: document, reason: document, lines: [{
      ordinal: 0, item: simple, itemInfo: null, location: "old", destination: null, quantity: "1", packaging: null,
      direction: null, enteredUnit: null, baseUnit: null, numerator: null, denominator: null, baseThousandths: null,
      snapshot: null, sourceLocationId: "old", destinationLocationId: null,
    }] });
    route("/inventory/operations?document=first-history");
    await login();
    await until(() => calls.includes("old"), "first detail requests the historical location");
    route("/inventory/operations?document=second-history");
    await see("second-history");
    await rendererTurn();
    assert(calls.join(",") === "old", "A second detail referencing a pending location reuses the first IPC request");
    location.resolve(stockLocation("old", "Resolved historical bin", false));
    await see("Resolved historical bin");
    assert(!contains("first-history"), "The label appears in the current deep link");
  },

  async "Leaving Operations stops unsent count batches and obsolete navigation"({ api }) {
    const batch = defer<{ id: string; version: number }>();
    const requests: Parameters<StockOperationsApi["saveCountActualsBatch"]>[0][] = [];
    const count: CountSessionDetail = {
      id: "abandoned-count", version: 1, status: "DRAFT", location: "east", warehouseId: "a",
      adjustmentDocumentId: null, adjustmentStatus: null, adjustmentHasMovements: null,
      started: null, reviewed: null, posted: null, cancelled: null,
      lines: Array.from({ length: COUNT_ACTUALS_BATCH_LIMIT + 1 }, (_, index) => ({
        item: "p:leaving-" + index, itemInfo: null, expectedThousandths: "1000", actual: { quantity: "1", packaging: null },
        reviewedThousandths: null, reviewedSnapshot: null, reviewedUnitId: null, reviewedBaseUnitId: null, varianceThousandths: null,
      })),
    };
    api.inventory.listCountSessions = async () => ({ items: [count], nextCursor: null });
    api.inventory.getCountSession = async () => count;
    api.inventory.saveCountActualsBatch = async input => { requests.push(input); return batch.promise; };
    route("/inventory/operations");
    await login();
    await see(count.id);
    click("تعديل", ".inventory-documents button");
    await until(() => document.querySelectorAll(".inventory-lines li").length === count.lines.length, "count editor");
    const removeButtons = [...document.querySelectorAll<HTMLButtonElement>(".inventory-lines button")]
      .filter(button => button.textContent === "حذف");
    flushSync(() => removeButtons.forEach(button => button.click()));
    assert(!document.querySelector(".inventory-lines li"), "All actual removals are queued");
    click("حفظ التعديل");
    await until(() => requests.length === 1, "first count batch starts");
    click("تبديل المستخدم");
    await login("other");
    batch.resolve({ id: count.id, version: 2 });
    await rendererTurn();
    assert(requests.length === 1 && requests[0].changes.length === COUNT_ACTUALS_BATCH_LIMIT,
      "The first batch may settle after logout, and the remaining change stays unsent");

    const reverse = defer<{ id: string }>();
    const doc = documentFixture({ id: "old-reversal", status: "POSTED" });
    api.inventory.listDocuments = async () => ({ items: [doc], nextCursor: null });
    api.inventory.getDocument = async () => doc;
    let reversing = false;
    api.inventory.reverseDocument = async () => { reversing = true; return reverse.promise; };
    route("/products");
    await heading("الأصناف");
    route("/inventory/operations");
    await see(doc.id);
    click("عكس المستند", ".inventory-documents button");
    const confirm = '[role="dialog"] button[type="submit"]';
    await until(() => document.querySelector(confirm)?.matches(":enabled"), "reverse confirmation ready");
    node<HTMLButtonElement>(confirm).click();
    await until(() => reversing, "reverse IPC starts");
    route("/products");
    await heading("الأصناف");
    reverse.resolve({ id: doc.id });
    await rendererTurn();
    assert(window.location.hash === "#/products", "Late reversal completion leaves the active route in place");
  },

  async "Location tree roving focus and dialog focus restoration"({ api }) {
    api.warehouses.locations.get = async ({ id }) => stockLocation(id, id === "old" ? "Old bin" : "East bin");
    route("/warehouses/a/locations");
    await login();
    const tree = '[role=tree]';
    const item = (id: string) => node<HTMLButtonElement>(tree + ' [role=treeitem][data-tree-select="' + id + '"]');
    await until(() => document.querySelector(tree + " [role=treeitem]"), "warehouse tree");
    item("east").focus();
    press(item("east"), "ArrowLeft");
    await until(() => item("east").getAttribute("aria-expanded") === "true", "RTL expand");
    press(item("east"), "ArrowDown");
    await until(() => document.activeElement === item("old") && item("old").tabIndex === 0, "roving tree focus");
    assert(document.querySelectorAll(tree + ' [tabindex="0"]').length === 1, "Tree contributes one tab stop");
    assert(!item("old").hasAttribute("aria-expanded"), "Leaf has no expanded state");
    item("old").click();
    await until(() => item("old").getAttribute("aria-selected") === "true", "select focused row");
    press(item("old"), "Home");
    press(item("east"), "ArrowRight");
    await until(() => document.querySelectorAll(tree + " [role=treeitem]").length === 1, "RTL collapse");
    assert(document.activeElement === item("east") && item("east").tabIndex === 0, "Collapse leaves the visible parent focused");

    const doc = documentFixture({ id: "focus-document" });
    const pending = defer<DocumentDetail>();
    api.inventory.listDocuments = async () => ({ items: [doc], nextCursor: null });
    api.inventory.getDocument = () => pending.promise;
    route("/inventory/operations");
    await see(doc.id);
    const opener = action("اعتماد", ".inventory-documents button")!;
    opener.focus();
    opener.click();
    const dialog = '[role=dialog]';
    await until(() => document.querySelector(dialog), "confirmation dialog");
    const submit = node<HTMLButtonElement>(dialog + ' button[type=submit]');
    const cancel = action("رجوع", dialog + " button")!;
    assert(submit.disabled && document.activeElement === cancel, "Initial focus skips disabled submit");
    press(cancel, "Tab", true);
    assert(document.activeElement === cancel, "Reverse Tab wraps with a single enabled control");
    pending.resolve(doc);
    await until(() => !submit.disabled, "confirmation resolves");
    press(cancel, "Tab");
    assert(document.activeElement === submit, "Forward Tab wraps to newly enabled submit");
    press(submit, "Escape");
    await until(() => !document.querySelector(dialog), "Escape dismisses dialog");
    assert(document.activeElement === opener, "Dismissal restores focus to the opener");
  },
};

Object.assign(window, {
  async runInventoryTests() {
    const results: Record<string, string | null> = {};
    for (const [name, run] of Object.entries(cases)) {
      window.history.replaceState(null, "", "#/inventory");
      const test = fixture();
      Object.defineProperty(window, "warehouse", { configurable: true, value: test.api });
      const root = createRoot(node("#root"));
      root.render(<StrictMode><Session><App /></Session></StrictMode>);
      try {
        await run(test);
        results[name] = null;
      } catch (error) {
        results[name] = error instanceof Error ? error.stack ?? error.message : String(error);
      } finally {
        root.unmount();
      }
    }
    return results;
  },
});
