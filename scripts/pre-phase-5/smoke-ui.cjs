const { app } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { workspace, toolsDirectory } = require("./profile.cjs");
const { seedProfile, seedAccounts } = require(path.join(toolsDirectory, "seed.cjs"));

const profile = process.env.WMS_QA_PROFILE;
const phase = process.env.WMS_QA_PHASE;
const database = profile && path.join(profile, "warehouse.sqlite");
if (!profile || path.dirname(path.resolve(profile)) !== path.resolve(os.tmpdir()) ||
    !/^warehouse-desktop-test-[a-z0-9]+$/i.test(path.basename(profile)) ||
    !["fresh", "restart"].includes(phase)) throw new Error("A disposable QA profile is required");

app.setPath("userData", profile);
app.disableHardwareAcceleration();
const deadline = setTimeout(() => {
  console.error("Seeded UI timed out");
  app.exit(1);
}, 55000);

async function verifyRenderer(account, phase) {
  const api = window.warehouse;
  async function wait(fn, label) {
    const until = Date.now() + 7000;
    while (Date.now() < until) {
      const result = fn();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out waiting for ${label}. ${document.body.innerText.slice(-1200)}`);
  }
  const select = selector => document.querySelector(selector);
  const rows = () => Array.from(document.querySelectorAll("tbody tr"));
  const row = value => rows().find(node => node.textContent.includes(value));
  const text = (selector, value) => select(selector)?.textContent.includes(value);
  const click = async (label, scope = document) => {
    const control = await wait(() => Array.from(scope.querySelectorAll("a,button"))
      .find(node => !node.disabled && node.textContent.trim() === label), label);
    control.click();
  };
  const fill = (selector, value) => {
    const element = select(selector);
    if (!element) throw new Error(`Missing field ${selector}`);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, value);
    element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  };
  const show = async (route, selector, value) => {
    location.hash = route;
    await wait(() => text(selector, value), `${route} showing ${value}`);
  };
  const search = value => fill('input[placeholder="اسم الصنف أو الكود"]', value);
  const saveProduct = async () => {
    const form = select(".product-form");
    if (!form.checkValidity()) {
      const invalid = Array.from(form.querySelectorAll(":invalid"), field => field.name || field.tagName);
      throw new Error(`Product editor has invalid fields: ${invalid.join(", ")}`);
    }
    await click("حفظ الصنف", form);
  };
  const checked = [];

  await wait(() => select(".login-card button:not(:disabled)"), "seeded login screen");
  fill('[name="name"]', account.name);
  fill('[name="password"]', account.password);
  select(".login-card form").requestSubmit();
  await wait(() => select(".side-nav"), "dashboard after login");

  if (phase === "fresh") {
    await show("/products", ".page-title h2", "الأصناف");
    await wait(() => rows().length === 20, "first 20 products");
    await click("التالي");
    await wait(() => text(".pagination", "2") && rows().length === 20, "second product page");
    await click("التالي");
    await wait(() => text(".pagination", "3") && rows().length === 20, "third product page");
    await click("التالي");
    await wait(() => text(".pagination", "4") && rows().length === 15, "last fifteen products");
    fill('.filters select:has(option[value="with_variants"])', "with_variants");
    await wait(() => row("RICE-NILE") && row("PASTA-PENNE") && rows().length === 4, "four variant families");
    await click("أرز النيل المصري", row("RICE-NILE"));
    await wait(() => text(".page-title h2", "أرز النيل المصري") && document.body.innerText.includes("RICE-NILE-25K") && document.body.innerText.includes("أرز النيل المصري - 25 كجم"), "variant detail");
    checked.push("Product pagination, variant filter and seeded variant details");

    for (const [route, expected] of [
      ["/categories", "المواد الخام"], ["/brands", "النيل"], ["/units", "كيلوجرام"],
      ["/variants", "مكرونة إسباجتي - 400 جرام"], ["/packaging", "كرتونة"], ["/barcodes", "29"],
      ["/branches", "فرع توزيع الإسكندرية"], ["/warehouses", "مخزن المواد الخام"],
    ]) {
      await show(route, ".page-content", expected);
      checked.push(`Seeded rows on ${route}`);
    }

    await show("/products", ".page-title h2", "الأصناف");
    search("nonexistent-demo-product");
    await wait(() => text(".state-card", "لا توجد أصناف مطابقة"), "empty product search");
    search("أرز أبيض خام");
    await wait(() => row("RICE-WHT-001")?.textContent.includes("أرز أبيض خام") && rows().length === 1, "Arabic product search");
    search("الإضافات الغذائية");
    await wait(() => row("SUGAR-RAW") && row("SALT-RAW") && row("STARCH-RAW") && rows().length === 3, "Arabic category search");
    search("أرز بسمتي ذهبي طويل الحبة");
    const longRow = await wait(() => row("RICE-GOLD-2K"), "long Arabic name and Latin SKU");
    const nameLink = longRow.querySelector("a");
    if (!nameLink.textContent.includes("محكم الغلق 2 كجم")) throw new Error("Long Arabic product name is incomplete");
    const range = document.createRange();
    range.selectNodeContents(nameLink);
    const cell = nameLink.closest("td").getBoundingClientRect();
    const fragments = Array.from(range.getClientRects());
    if (fragments.length === 0 || getComputedStyle(longRow).direction !== "rtl" || fragments.some(rect =>
      rect.left < cell.left || rect.right > cell.right || rect.top < cell.top || rect.bottom > cell.bottom
    )) throw new Error("Long Arabic product name extends beyond its table cell");
    await show("/categories", ".category-tree", "الأرز الخام");
    fill('input[placeholder="ابحث بالاسم أو الكود"]', "الأرز الخام");
    await wait(() => text(".category-tree li li li", "الأرز الخام") && !text(".category-tree", "مستلزمات التشغيل"),
      "Arabic category ancestors and filtered hierarchy");
    checked.push("Arabic product and category search, category hierarchy, and long mixed-script product row");
    await show("/products", ".page-title h2", "الأصناف");
    search("RICE-WHT-001");
    await wait(() => row("RICE-WHT-001") && rows().length === 1, "SKU search");
    const rice = (await api.catalog.products.list({ search: "RICE-WHT-001" })).items[0];
    const source = await api.catalog.products.get({ id: rice.id });
    await click("أرز أبيض خام", row("RICE-WHT-001"));
    await wait(() => text(".page-content", "أرز مصري أبيض غير معبأ مخصص للفرز والتعبئة."), "Arabic product description");
    await show("/barcodes", ".page-title h2", "الباركود");
    fill(".lookup-bar input", source.barcodes[0].code);
    select(".lookup-bar").requestSubmit();
    await wait(() => text(".lookup-result", "RICE-WHT-001") && text(".lookup-result", "أرز أبيض خام"), "seeded Arabic barcode lookup");
    await click("تجهيز ملصق");
    await wait(() => text(".barcode-label", source.barcodes[0].code), "barcode label preview");
    checked.push("Seeded barcode lookup and text label preview");
    await show("/products", ".page-title h2", "الأصناف");
    await click("إضافة صنف");
    await wait(() => select('select[name="baseUnitId"] option[value]:not([value=""])'), "editor references");
    fill('.product-form [name="name"]', "أرز تجريبي طويل الحبة");
    const brandOption = Array.from(select('.product-form [name="brandId"]').options).find(option => option.textContent === "النيل");
    await wait(() => text('.product-form [name="baseUnitId"]', "كيلوجرام (KG)") && brandOption, "Arabic unit and brand options");
    fill('.product-form [name="brandId"]', brandOption.value);
    fill('.product-form [name="sku"]', "RICE-WHT-001");
    fill('.product-form [name="categoryId"]', source.product.categoryId);
    fill('.product-form [name="baseUnitId"]', source.product.baseUnitId);
    await saveProduct();
    await wait(() => text(".product-form .notice-error", "RICE-WHT-001"), "duplicate SKU validation");
    fill('.product-form [name="sku"]', "QA-SEED-RICE");
    await saveProduct();
    await wait(() => text(".page-title h2", "أرز تجريبي طويل الحبة"), "created product details");
    const created = (await api.catalog.products.list({ search: "QA-SEED-RICE" })).items[0];
    await show(`/products/${created.id}/edit`, ".page-title h2", "تعديل الصنف");
    fill('.product-form [name="name"]', "أرز تجريبي طويل الحبة بعد المراجعة");
    fill('.product-form [name="description"]', "وصف عربي بعد مراجعة بيانات الصنف.");
    await saveProduct();
    await wait(() => text(".page-title h2", "أرز تجريبي طويل الحبة بعد المراجعة"), "updated product details");
    await show("/products", ".page-title h2", "الأصناف");
    search("QA-SEED-RICE");
    const createdRow = await wait(() => row("QA-SEED-RICE"), "search for changed product");
    await click("تعطيل", createdRow);
    await wait(() => row("QA-SEED-RICE")?.textContent.includes("غير نشط"), "deactivated product");
    await click("تفعيل", row("QA-SEED-RICE"));
    await wait(() => row("QA-SEED-RICE") && !row("QA-SEED-RICE").textContent.includes("غير نشط"), "reactivated product");
    await click("تعطيل", row("QA-SEED-RICE"));
    await wait(() => row("QA-SEED-RICE")?.textContent.includes("غير نشط"), "inactive product for restart");
    checked.push("Product empty state, SKU search, duplicate SKU validation, create, update, deactivate and reactivate");
  } else {
    await show("/products", ".page-title h2", "الأصناف");
    search("QA-SEED-RICE");
    await wait(() => row("QA-SEED-RICE")?.textContent.includes("أرز تجريبي طويل الحبة بعد المراجعة") &&
      row("QA-SEED-RICE")?.textContent.includes("غير نشط"), "persisted edit and activation state");
    const persisted = await wait(() => row("QA-SEED-RICE"), "persisted product row");
    await click("أرز تجريبي طويل الحبة بعد المراجعة", persisted);
    await wait(() => text(".page-content", "وصف عربي بعد مراجعة بيانات الصنف."), "persisted Arabic description");
    checked.push("Arabic product name, description and inactive state survived a full Electron restart");
  }

  const central = (await api.warehouses.warehouses.list({ search: "WH-RM" })).items[0];
  if (phase === "fresh") {
    await show(`/warehouses/${central.id}`, ".page-title h2", "مخزن المواد الخام");
    await wait(() => text(".warehouse-metadata", "الفرع الرئيسي - مصنع بني سويف"), "warehouse branch relationship");
    await show(`/warehouses/${central.id}/locations`, ".page-title h2", "مواقع التخزين");
    for (const name of ["منطقة تخزين الأرز الخام", "رف تخزين رقم 01"]) {
      const control = await wait(() => Array.from(document.querySelectorAll(".tree-expander"))
        .find(node => !node.disabled && node.getAttribute("aria-label")?.includes(name)), `expand ${name}`);
      control.click();
    }
    await wait(() => text('[role="tree"]', "موقع تخزين A-01-01"), "seeded موقع تخزين A-01-01");
    checked.push("Arabic warehouse owner and expanded zone, shelf and bin");
  }
  const places = (await api.inventory.execute({ op: "places" })).rows;
  const bin = places.find(place => place.warehouse_id === central.id && place.path.endsWith("موقع تخزين A-01-01"));
  const stockItems = (await api.inventory.execute({ op: "items" })).rows;
  const item = sku => stockItems.find(stockItem => stockItem.sku === sku).id;
  const scope = new URLSearchParams({ item: item("RICE-WHT-001"), location: bin.id });
  await show(`/inventory?${scope}`, ".inventory-metrics", "18500.000");
  await show(`/inventory/balances?${scope}`, ".inventory-report tbody", "18500.000");
  await show(`/inventory/items?${scope}`, ".inventory-metrics", "18500.000");
  await show(`/inventory/warehouses?warehouse=${central.id}`, ".inventory-report tbody", "RICE-WHT-001");
  await wait(() => Array.from(document.querySelectorAll(".inventory-report tbody tr")).some(node =>
    ["RICE-WHT-001", "أرز أبيض خام", "موقع تخزين A-01-01"].every(value => node.textContent.includes(value))
  ), "Arabic inventory report row");
  await show(`/inventory/history?${scope}`, ".inventory-report tbody", "+18500.000");
  await show(`/inventory/consistency?${scope}`, ".page-title h2", "التحقق من اتساق الرصيد");
  await click("تحقق من الاتساق");
  await wait(() => select(".inventory-report .notice-success"), "seeded ledger reconciliation");
  const bySite = async code => (await api.warehouses.warehouses.list({ search: code })).items.find(site => site.code === code);
  const packaging = await bySite("WH-PKG");
  const finished = await bySite("WH-FG");
  const labelBin = places.find(place => place.warehouse_id === packaging.id && place.path.endsWith("موقع بكرات الملصقات"));
  const pastaBin = places.find(place => place.warehouse_id === finished.id && place.path.endsWith("موقع كراتين المكرونة"));
  const stockScope = (sku, place) => new URLSearchParams({ item: item(sku), location: place.id });
  await show(`/inventory?${stockScope("LABEL-LOT", labelBin)}`, ".inventory-metrics", "0.000");
  await show(`/inventory?${stockScope("PASTA-SHELL-400", pastaBin)}`, ".inventory-metrics", "لا يوجد رصيد");
  await show(`/inventory?${stockScope("PASTA-SPAG-400G", pastaBin)}`, ".inventory-metrics", "14500.000");
  checked.push("Inventory overview, balances, item total, warehouse report, history, reconciliation, zero and missing balance");
  return checked;
}

async function start() {
  if (phase === "fresh") {
    if (fs.readdirSync(profile).length) throw new Error("Expected a fresh disposable QA profile");
    await seedProfile(profile);
  } else if (!fs.statSync(database).isFile()) throw new Error("Missing restart fixture");

  app.once("browser-window-created", (_event, win) => {
    win.webContents.once("did-finish-load", async () => {
      try {
        const checks = await win.webContents.executeJavaScript(
          `(${verifyRenderer.toString()})(${JSON.stringify(seedAccounts.admin)}, ${JSON.stringify(phase)})`,
        );
        console.log("Seeded UI smoke passed", JSON.stringify({ phase, checks }));
        clearTimeout(deadline);
        app.quit();
      } catch (error) {
        console.error(error);
        clearTimeout(deadline);
        app.exit(1);
      }
    });
  });
  require(path.join(workspace, "out/main/index.js"));
}

start().catch(error => {
  console.error(error);
  clearTimeout(deadline);
  app.exit(1);
});
