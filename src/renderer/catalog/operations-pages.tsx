import { useKeyedRequest } from "../shared/hooks/use-keyed-request";
import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import type {
  BarcodeView,
  PackagingListItem,
  RecordStatus,
  VariantListItem,
  VariantView
} from "../../shared/catalog/types";
import {
  Button,
  DataTable,
  Dialog,
  FilterBar,
  ListPagination,
  Notice,
  PageTitle,
  SearchField,
  SearchStatusFilter,
  StatusBadge,
  confirmDelete,
  errorMessage,
  unitDimensionLabel
} from "../ui";
import { attributesText, parseAttributes } from "../shared/attributes";

export function VariantsPage() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | RecordStatus>("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [editing, setEditing] = useState<VariantView | null | false>(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const list = useKeyedRequest(JSON.stringify([currentPage, search, status]), async () => {
    const [result, productList, unitList] = await Promise.all([
      window.warehouse.catalog.variants.list({
        page: currentPage, pageSize: 20, search: search || null,
        status: status === "all" ? null : status
      }),
      window.warehouse.catalog.products.lookup(),
      window.warehouse.catalog.units.lookup()
    ]);
    return { page: result, products: productList, units: unitList };
  });
  const loading = list.state.status === "loading";
  const page = list.state.status === "success" ? list.state.data.page : null;
  const pageForNavigation = page ?? (currentPage > 1 ? list.lastData?.page : undefined);
  const products = list.lastData?.products ?? [];
  const units = list.lastData?.units ?? [];
  const listError = list.state.status === "error" ? errorMessage(list.state.error) : null;

  const openNew = () => setEditing({
    id: "", productId: "", sku: "", name: "", baseUnitId: "", baseUnitName: "", baseUnitSymbol: "",
    status: "active", attributes: [], packaging: [], barcodes: []
  });
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "");
    const sku = String(form.get("sku") ?? "");
    const baseUnitId = String(form.get("baseUnitId") ?? "");
    const attributes = parseAttributes(String(form.get("attributes") ?? ""));
    try {
      if (editing && editing.id) {
        await window.warehouse.catalog.variants.update({ id: editing.id, name, sku, baseUnitId, attributes });
      } else {
        await window.warehouse.catalog.variants.create({
          productId: String(form.get("productId") ?? ""), name, sku,
          baseUnitId: baseUnitId || null, attributes
        });
      }
      setEditing(false);
      setSuccess(editing && editing.id ? "تم تحديث المتغير." : "تمت إضافة المتغير.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const openEdit = async (id: string) => {
    try { setEditing(await window.warehouse.catalog.variants.get({ id })); }
    catch (caught) { setError(errorMessage(caught)); }
  };
  const toggle = async (item: VariantListItem) => {
    try {
      if (item.status === "active") await window.warehouse.catalog.variants.deactivate({ id: item.id });
      else await window.warehouse.catalog.variants.activate({ id: item.id });
      setSuccess("تم تحديث حالة المتغير.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const remove = async (item: VariantListItem) => {
    if (!confirmDelete(`هل تريد حذف المتغير «${item.name}»؟`)) return;
    try {
      await window.warehouse.catalog.variants.delete({ id: item.id });
      setSuccess("تم حذف المتغير.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const availableProducts = products.filter((item) => item.productType === "with_variants" && item.status === "active");

  return <section>
    <PageTitle title="متغيرات الأصناف" description="إدارة الأكواد والخصائص المستقلة لكل متغير."
      action={<Button variant="primary" onClick={openNew}>إضافة متغير</Button>} />
    {(error || listError) && <Notice kind="error">{error || listError}</Notice>}{success && <Notice kind="success">{success}</Notice>}
    <SearchStatusFilter
      search={search}
      onSearch={(value) => { setSearch(value); setCurrentPage(1); }}
      status={status}
      onStatus={(value) => { setStatus(value); setCurrentPage(1); }}
      searchPlaceholder="اسم أو كود المتغير"
    />
    <DataTable
      loading={loading}
      rows={page?.items ?? []}
      rowKey={(item) => item.id}
      empty="لا توجد متغيرات مطابقة."
      columns={[
        { key: "name", header: "المتغير", render: (item) => item.name },
        { key: "product", header: "الصنف", render: (item) => item.productName },
        { key: "sku", header: "الكود", dir: "ltr", render: (item) => item.sku },
        { key: "attributes", header: "الخصائص", render: (item) => item.attributeSummary },
        { key: "unit", header: "الوحدة", render: (item) => item.baseUnitName },
        { key: "status", header: "الحالة", render: (item) => <StatusBadge status={item.status} /> },
        {
          key: "actions",
          header: "الإجراءات",
          className: "row-actions",
          render: (item) => (
            <>
              <Button variant="quiet" onClick={() => void openEdit(item.id)}>تعديل</Button>
              <Button variant="quiet" onClick={() => void toggle(item)}>{item.status === "active" ? "تعطيل" : "تفعيل"}</Button>
              <Button variant="quiet" onClick={() => void remove(item)}>حذف</Button>
            </>
          )
        }
      ]}
    />
    {pageForNavigation && <ListPagination page={pageForNavigation} currentPage={currentPage} onPage={setCurrentPage} />}
    {editing && <Dialog
      title={editing.id ? "تعديل المتغير" : "إضافة متغير"}
      onClose={() => setEditing(false)}
      onSubmit={save}
      error={error}
    >
      {!editing.id && <label>الصنف<select name="productId" required defaultValue="">
        <option value="">اختر صنفًا بمتغيرات</option>{availableProducts.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}
      </select></label>}
      <label>اسم المتغير<input name="name" required defaultValue={editing.name} /></label>
      <label>كود المتغير<input name="sku" required dir="ltr" defaultValue={editing.sku} /></label>
      <label>الوحدة الأساسية<select name="baseUnitId" required={!editing.id} defaultValue={editing.baseUnitId}>
        <option value="">استخدام وحدة الصنف</option>{units.filter((item) => item.status === "active" || item.id === editing.baseUnitId)
          .map((item) => <option key={item.id} value={item.id}>{item.name} ({item.symbol}) · {unitDimensionLabel(item.dimension)}</option>)}
      </select></label>
      <label>الخصائص<input name="attributes" required placeholder="اللون=أحمر، المقاس=M" defaultValue={attributesText(editing.attributes)} /></label>
    </Dialog>}
  </section>;
}

export function PackagingPage() {
  const [editing, setEditing] = useState<PackagingListItem | null | false>(false);
  const [ownerType, setOwnerType] = useState<"product" | "variant">("product");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | RecordStatus>("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const list = useKeyedRequest(JSON.stringify([currentPage, search, status]), async () => {
    const [result, productList, variantPage, unitList] = await Promise.all([
      window.warehouse.catalog.packaging.list({
        page: currentPage, pageSize: 20, search: search || null,
        status: status === "all" ? null : status
      }),
      window.warehouse.catalog.products.lookup(),
      window.warehouse.catalog.variants.list({ page: 1, pageSize: 100 }),
      window.warehouse.catalog.units.lookup()
    ]);
    return { page: result, products: productList, variants: variantPage.items, units: unitList };
  });
  const loading = list.state.status === "loading";
  const page = list.state.status === "success" ? list.state.data.page : null;
  const pageForNavigation = page ?? (currentPage > 1 ? list.lastData?.page : undefined);
  const products = list.lastData?.products ?? [];
  const variants = list.lastData?.variants ?? [];
  const units = list.lastData?.units ?? [];
  const listError = list.state.status === "error" ? errorMessage(list.state.error) : null;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const unitId = String(form.get("unitId") ?? "");
    const conversionFactor = String(form.get("conversionFactor") ?? "");
    try {
      if (editing && editing.id) {
        await window.warehouse.catalog.packaging.update({ id: editing.id, unitId, conversionFactor });
      } else {
        await window.warehouse.catalog.packaging.add({
          ownerType,
          ownerId: String(form.get("ownerId") ?? ""),
          unitId,
          conversionFactor
        });
      }
      setEditing(false);
      setSuccess(editing && editing.id ? "تم تحديث وحدة التعبئة." : "تمت إضافة وحدة التعبئة.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const toggle = async (item: PackagingListItem) => {
    try {
      if (item.status === "active") await window.warehouse.catalog.packaging.deactivate({ id: item.id });
      else await window.warehouse.catalog.packaging.activate({ id: item.id });
      setSuccess("تم تحديث حالة وحدة التعبئة.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const remove = async (item: PackagingListItem) => {
    if (!confirmDelete(`هل تريد حذف وحدة التعبئة «${item.unitName}»؟`)) return;
    try {
      await window.warehouse.catalog.packaging.delete({ id: item.id });
      setSuccess("تم حذف وحدة التعبئة.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const owners = ownerType === "product"
    ? products.filter((item) => item.status === "active" && item.productType === "simple").map((item) => ({ id: item.id, label: `${item.name} · ${item.sku}` }))
    : variants.filter((item) => item.status === "active").map((item) => ({ id: item.id, label: `${item.productName} · ${item.name} · ${item.sku}` }));

  return <section>
    <PageTitle title="وحدات التعبئة" description="تعريف عوامل التحويل الخاصة بكل صنف أو متغير."
      action={<Button variant="primary" onClick={() => { setEditing(null); setOwnerType("product"); }}>إضافة وحدة تعبئة</Button>} />
    {(error || listError) && <Notice kind="error">{error || listError}</Notice>}{success && <Notice kind="success">{success}</Notice>}
    <SearchStatusFilter
      search={search}
      onSearch={(value) => { setSearch(value); setCurrentPage(1); }}
      status={status}
      onStatus={(value) => { setStatus(value); setCurrentPage(1); }}
      searchPlaceholder="الصنف أو وحدة القياس"
    />
    <DataTable
      loading={loading}
      rows={page?.items ?? []}
      rowKey={(item) => item.id}
      empty="لا توجد وحدات تعبئة معرفة."
      columns={[
        { key: "owner", header: "المالك", render: (item) => item.ownerName },
        { key: "unit", header: "وحدة التعبئة", render: (item) => `${item.unitName} (${item.unitSymbol})` },
        { key: "factor", header: "عامل التحويل", render: (item) => item.factorLabel },
        { key: "status", header: "الحالة", render: (item) => <StatusBadge status={item.status} /> },
        {
          key: "actions",
          header: "الإجراءات",
          className: "row-actions",
          render: (item) => (
            <>
              <Button variant="quiet" onClick={() => setEditing(item)}>تعديل</Button>
              <Button variant="quiet" onClick={() => void toggle(item)}>{item.status === "active" ? "تعطيل" : "تفعيل"}</Button>
              <Button variant="quiet" onClick={() => void remove(item)}>حذف</Button>
            </>
          )
        }
      ]}
    />
    {pageForNavigation && <ListPagination page={pageForNavigation} currentPage={currentPage} onPage={setCurrentPage} />}
    {editing !== false && editing !== null && <Dialog
      title={editing?.id ? "تعديل وحدة التعبئة" : "إضافة وحدة تعبئة"}
      onClose={() => setEditing(false)}
      onSubmit={save}
      error={error}
    >
      {!editing?.id && <>
        <label>نوع المالك<select value={ownerType} onChange={(event) => setOwnerType(event.target.value as "product" | "variant")}>
          <option value="product">صنف عادي</option><option value="variant">متغير</option>
        </select></label>
        <label>الصنف أو المتغير<select name="ownerId" required defaultValue="">
          <option value="">اختر المالك</option>{owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.label}</option>)}
        </select></label>
      </>}
      <label>وحدة التعبئة<select name="unitId" required defaultValue={editing?.unitId ?? ""}>
        <option value="">اختر وحدة قياس</option>{units.filter((unit) => unit.status === "active" || unit.id === editing?.unitId)
          .map((unit) => <option key={unit.id} value={unit.id}>{unit.name} ({unit.symbol}) · {unitDimensionLabel(unit.dimension)}</option>)}
      </select></label>
      <label>عدد وحدات الأساس في وحدة التعبئة<input name="conversionFactor" required inputMode="decimal" defaultValue={editing?.factorLabel ?? "1"} /></label>
    </Dialog>}
  </section>;
}

export function BarcodesPage() {
  const [search, setSearch] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [targetType, setTargetType] = useState<"product" | "variant">("product");
  const [targetId, setTargetId] = useState("");
  const [findCode, setFindCode] = useState("");
  const [lookupInput, setLookupInput] = useState<{ code: string; revision: number }>();
  const [labelRevision, setLabelRevision] = useState<number>();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  const list = useKeyedRequest(JSON.stringify([currentPage, search]), async () => {
    const [result, productList, variantPage, packagingPage] = await Promise.all([
      window.warehouse.catalog.barcodes.list({ page: currentPage, pageSize: 20, search: search || null }),
      window.warehouse.catalog.products.lookup(),
      window.warehouse.catalog.variants.list({ page: 1, pageSize: 100 }),
      window.warehouse.catalog.packaging.list({ page: 1, pageSize: 100 })
    ]);
    return { page: result, products: productList, variants: variantPage.items, packaging: packagingPage.items };
  });
  const loading = list.state.status === "loading";
  const page = list.state.status === "success" ? list.state.data.page : null;
  const pageForNavigation = page ?? (currentPage > 1 ? list.lastData?.page : undefined);
  const products = list.lastData?.products ?? [];
  const variants = list.lastData?.variants ?? [];
  const packaging = list.lastData?.packaging ?? [];
  const listError = list.state.status === "error" ? errorMessage(list.state.error) : null;

  const targetOptions = targetType === "product"
    ? products.filter((item) => item.status === "active" && item.productType === "simple").map((item) => ({ id: item.id, label: `${item.name} · ${item.sku}` }))
    : variants.filter((item) => item.status === "active").map((item) => ({ id: item.id, label: `${item.productName} · ${item.name} · ${item.sku}` }));
  const availablePackaging = packaging.filter((item) => item.status === "active" &&
    (targetType === "product" ? item.ownerType === "product" && item.ownerId === targetId : item.ownerType === "variant" && item.ownerId === targetId));

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await window.warehouse.catalog.barcodes.add({
        code: String(form.get("code") ?? ""),
        productId: targetType === "product" ? targetId : null,
        variantId: targetType === "variant" ? targetId : null,
        packagingUnitId: String(form.get("packagingUnitId") ?? "") || null
      });
      setShowAdd(false);
      setSuccess("تمت إضافة الباركود.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  const remove = async (item: BarcodeView) => {
    if (!confirmDelete(`هل تريد حذف الباركود ${item.code}؟`)) return;
    try {
      await window.warehouse.catalog.barcodes.delete({ id: item.id });
      setSuccess("تم حذف الباركود.");
      setError(null);
      list.retry();
    } catch (caught) { setError(errorMessage(caught)); }
  };
  function find(code: string) {
    setLookupInput(current => ({ code, revision: (current?.revision ?? 0) + 1 }));
  }
  const lookupRequest = useKeyedRequest(lookupInput ? String(lookupInput.revision) : null,
    () => window.warehouse.catalog.barcodes.find({ code: lookupInput!.code }));
  const lookup = lookupRequest.state.status === "success" ? lookupRequest.state.data : null;
  const labelRequest = useKeyedRequest(lookup && lookupInput?.revision === labelRevision ? String(labelRevision) : null,
    () => window.warehouse.catalog.barcodes.label({ code: lookup!.barcode.code }));
  const label = labelRequest.state.status === "success" ? labelRequest.state.data : null;
  const lookupError = [lookupRequest.state, labelRequest.state].find(state => state.status === "error");
  const lookupVariant = useMemo(() => lookup?.product.variants.find((item) => item.id === lookup.barcode.variantId) ?? null, [lookup]);

  return <section>
    <PageTitle title="الباركود" description="إدارة الباركود والبحث عن الصنف المرتبط به."
      action={<Button variant="primary" onClick={() => { setShowAdd(true); setTargetType("product"); setTargetId(""); }}>إضافة باركود</Button>} />
    {(error || listError) && <Notice kind="error">{error || listError}</Notice>}{success && <Notice kind="success">{success}</Notice>}
    <form className="lookup-bar panel" onSubmit={event => { event.preventDefault(); find(findCode); }}>
      <label>البحث بالباركود<input value={findCode} dir="ltr" onChange={(event) => setFindCode(event.target.value)} placeholder="امسح الباركود أو اكتبه" /></label>
      <Button type="submit" variant="primary">بحث</Button>
    </form>
    {lookupError && <Notice kind="error">{errorMessage(lookupError.error)}</Notice>}
    {lookup && <div className="panel lookup-result">
      <div><h3>{lookup.product.product.name}</h3><p>كود الصنف: <b dir="ltr">{lookup.product.product.sku}</b></p>
        {lookupVariant && <p>المتغير: {lookupVariant.name} — {attributesText(lookupVariant.attributes)}</p>}
        <p>الباركود: <b dir="ltr">{lookup.barcode.code}</b></p></div>
      <div className="row-actions"><Button onClick={() => {
        if (labelRevision === lookupInput?.revision) labelRequest.retry();
        else setLabelRevision(lookupInput?.revision);
      }}>تجهيز ملصق</Button>{label && <Button onClick={() => window.print()}>طباعة</Button>}</div>
      {label && <div className="barcode-label"><strong>{label.productName}</strong><span>{label.variantName ?? ""}</span><b dir="ltr">{label.sku}</b><code dir="ltr">{label.code}</code><small>{label.unitLabel}</small></div>}
    </div>}
    <FilterBar>
      <SearchField
        value={search}
        onChange={(value) => { setSearch(value); setCurrentPage(1); }}
        label="بحث في القائمة"
        placeholder="رقم الباركود أو الصنف"
      />
    </FilterBar>
    <DataTable
      loading={loading}
      rows={page?.items ?? []}
      rowKey={(item) => item.id}
      empty="لا توجد باركودات مطابقة."
      columns={[
        { key: "code", header: "الباركود", dir: "ltr", render: (item) => item.code },
        { key: "product", header: "الصنف", render: (item) => item.productName },
        { key: "variant", header: "المتغير", render: (item) => item.variantName ?? "—" },
        { key: "packaging", header: "وحدة التعبئة", render: (item) => item.packagingLabel ?? "الوحدة الأساسية" },
        {
          key: "actions",
          header: "الإجراءات",
          className: "row-actions",
          render: (item) => (
            <>
              <Button variant="quiet" onClick={() => { setFindCode(item.code); find(item.code); }}>عرض</Button>
              <Button variant="quiet" onClick={() => void remove(item)}>حذف</Button>
            </>
          )
        }
      ]}
    />
    {pageForNavigation && <ListPagination page={pageForNavigation} currentPage={currentPage} onPage={setCurrentPage} />}
    {showAdd && <Dialog title="إضافة باركود" onClose={() => setShowAdd(false)} onSubmit={add} error={error}>
      <label>نوع المالك<select value={targetType} onChange={(event) => { setTargetType(event.target.value as "product" | "variant"); setTargetId(""); }}>
        <option value="product">صنف عادي</option><option value="variant">متغير</option>
      </select></label>
      <label>الصنف أو المتغير<select required value={targetId} onChange={(event) => setTargetId(event.target.value)}>
        <option value="">اختر مالكًا</option>{targetOptions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      <label>قيمة الباركود<input name="code" required dir="ltr" /></label>
      <label>وحدة التعبئة (اختياري)<select name="packagingUnitId">
        <option value="">الوحدة الأساسية</option>{availablePackaging.map((item) => <option key={item.id} value={item.id}>{item.unitName}</option>)}
      </select></label>
    </Dialog>}
  </section>;
}
