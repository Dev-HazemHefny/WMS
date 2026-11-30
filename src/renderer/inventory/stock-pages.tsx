import { useMemo, useState, type ComponentProps } from "react";
import { Link } from "react-router-dom";
import { stockItemSchema } from "../../shared/inventory/schemas";
import type { AvailableQuantityResult } from "../../shared/inventory/types";
import { inventoryLink, useInventoryFilters, BalanceTable, ItemChoice, ItemLink, LocationChoice, orderBalances, Quantity, RequestView, WarehouseChoice, type BalanceRow } from "./shared";
import { compareIds, type InventoryDirectory } from "./directory";
import { useInventoryRequest } from "./request";
import { Button, DataTable, FilterBar, ListPagination, Notice, PageTitle, SearchField, StatusBadge } from "../ui";

function matchesItem(directory: InventoryDirectory, itemId: string, term: string) {
  const item = directory.items.get(itemId);
  return [itemId, item?.name, item?.sku].some(value => value?.toLocaleLowerCase().includes(term));
}

export function InventoryOverview() {
  return <StockBalanceReport overview />;
}

export function StockBalances() {
  return <StockBalanceReport />;
}

type BalanceReport = {
  balances: BalanceRow[];
  baseUnitId?: string;
  availability?: AvailableQuantityResult;
};

const balancePageSize = 50;

function PaginatedBalanceTable({ rows, ...props }: ComponentProps<typeof BalanceTable>) {
  const [page, setPage] = useState(1);
  const ordered = useMemo(() => orderBalances(rows), [rows]);
  const items = ordered.slice((page - 1) * balancePageSize, page * balancePageSize);
  return <>
    <BalanceTable {...props} rows={items} />
    {rows.length > balancePageSize && <ListPagination
      page={{ items, total: rows.length, page, pageSize: balancePageSize }} currentPage={page} onPage={setPage} />}
  </>;
}

function StockBalanceReport({ overview = false }: { overview?: boolean }) {
  const { directory, itemId, warehouseId, locationId, update } = useInventoryFilters();
  const [search, setSearch] = useState("");
  const place = directory.locations.get(locationId);
  const validItem = !itemId || stockItemSchema.safeParse({ itemId }).success;
  const validWarehouse = !warehouseId || directory.warehouses.has(warehouseId);
  const validLocation = !locationId || (place?.isStockable && (!warehouseId || place.warehouseId === warehouseId));
  const exact = Boolean(itemId && locationId);
  const validScope = validItem && validWarehouse && validLocation;
  const key = validScope ? JSON.stringify([itemId, exact ? locationId : "", exact && overview]) : null;
  const request = useInventoryRequest<BalanceReport>(key, async () => {
    const api = window.warehouse.inventory;
    if (exact && overview) {
      const availability = await api.getAvailableQuantity({ itemId, locationId });
      return { baseUnitId: availability.baseUnitId, balances: [availability], availability };
    }
    if (exact) {
      const balance = await api.getStockBalance({ itemId, locationId });
      return { baseUnitId: balance.baseUnitId, balances: [balance] };
    }
    if (itemId) return api.getStockItemStock({ itemId });
    return { balances: await api.listStockBalances({}) };
  });
  const term = search.trim().toLocaleLowerCase();
  return <>
    <PageTitle title={overview ? "نظرة عامة على المخزون" : "أرصدة المخزون"} />
    <FilterBar wide>
      <SearchField label="بحث في الأصناف" placeholder="اسم الصنف أو رمزه" value={search} onChange={setSearch} />
      <ItemChoice directory={directory} optional value={itemId} onChange={item => update({ item })} />
      <WarehouseChoice directory={directory} optional value={warehouseId} onChange={warehouse => update({ warehouse, location: "" })} />
      <LocationChoice directory={directory} warehouseId={warehouseId} optional value={locationId} onChange={location => update({ location })} />
      <Button disabled={!search && !itemId && !warehouseId && !locationId} onClick={() => {
        setSearch("");
        update({ item: "", warehouse: "", location: "" });
      }}>مسح الفلاتر</Button>
    </FilterBar>
    {!validScope && <Notice kind="error">الصنف أو المخزن أو الموقع المحدد غير صالح. راجع عوامل التصفية.</Notice>}
    <RequestView request={request}>{data => {
      const unit = data.baseUnitId ? directory.units.get(data.baseUnitId)?.name ?? data.baseUnitId : undefined;
      const rows = data.balances.filter(row =>
        (!warehouseId || row.warehouseId === warehouseId) &&
        (!locationId || row.locationId === locationId) &&
        (!term || matchesItem(directory, row.itemId, term)));
      return <>
        {!!rows.length && data.availability && <dl className="panel inventory-metrics">
          <div><dt>الرصيد الفعلي</dt><dd><Quantity value={data.availability.onHand} /></dd></div>
          <div><dt>الكمية المتاحة</dt><dd><Quantity value={data.availability.available} /></dd></div>
          <div><dt>الوحدة الأساسية</dt><dd><bdi>{unit}</bdi></dd></div>
        </dl>}
        <PaginatedBalanceTable key={JSON.stringify([itemId, warehouseId, locationId, term])}
          directory={directory} unit={unit} rows={rows} linkLocations={!locationId} />
      </>;
    }}</RequestView>
    {overview && <div className="warehouse-toolbar">
      <Link className="button button-secondary" to={inventoryLink("balances", { item: itemId, warehouse: warehouseId || place?.warehouseId, location: locationId })}>عرض الأرصدة</Link>
      <Link className="button button-secondary" to={inventoryLink("history", { item: itemId, location: locationId })}>عرض سجل الحركات</Link>
      <Link className="button button-secondary" to={inventoryLink("consistency", { item: itemId, location: locationId })}>التحقق من الرصيد</Link>
    </div>}
  </>;
}

export function StockItemDetails() {
  const { directory, itemId, update } = useInventoryFilters();
  const validItem = !itemId || stockItemSchema.safeParse({ itemId }).success;
  const request = useInventoryRequest(validItem && itemId ? itemId : null, () => window.warehouse.inventory.getStockItemStock({ itemId }));
  return <>
    <PageTitle title="المخزون حسب الصنف" description="إجمالي رصيد الصنف وتوزيعه على مواقع التخزين." />
    <FilterBar wide><ItemChoice directory={directory} value={itemId} onChange={item => update({ item })} /></FilterBar>
    {!validItem && <Notice kind="error">معرّف صنف المخزون غير صالح.</Notice>}
    <RequestView request={request} idle={!itemId ? "اختر صنفًا لعرض تفاصيل مخزونه." : undefined}>{data => {
      const item = directory.items.get(data.itemId);
      const unit = directory.units.get(data.baseUnitId)?.name ?? data.baseUnitId;
      return <>
        <div className="warehouse-toolbar">
          <h3>{item ? <>{item.name} · <bdi>{item.sku}</bdi></> : <bdi>{data.itemId}</bdi>}</h3>
          <Link className="button button-secondary" to={inventoryLink("history", { item: data.itemId })}>سجل حركات الصنف</Link>
        </div>
        <dl className="panel inventory-metrics">
          <div><dt>إجمالي الرصيد الفعلي</dt><dd><Quantity value={data.onHand} /></dd></div>
          <div><dt>الوحدة الأساسية</dt><dd><bdi>{unit}</bdi></dd></div>
        </dl>
        <BalanceTable directory={directory} rows={data.balances} unit={unit} showItem={false} />
      </>;
    }}</RequestView>
  </>;
}

export function WarehouseInventory() {
  const { directory, warehouseId, update } = useInventoryFilters();
  const [search, setSearch] = useState("");
  const site = directory.warehouses.get(warehouseId);
  const request = useInventoryRequest(site ? warehouseId : null, () => window.warehouse.inventory.getWarehouseStock({ warehouseId }));
  return <>
    <PageTitle title="المخزون حسب المخزن" action={site && <Link className="button button-secondary" to={`/warehouses/${encodeURIComponent(site.id)}/locations`}>مواقع التخزين</Link>} />
    <FilterBar wide>
      <WarehouseChoice directory={directory} value={warehouseId} onChange={warehouse => { setSearch(""); update({ warehouse }); }} />
      <SearchField label="بحث في الأصناف" placeholder="اسم الصنف أو رمزه" value={search} onChange={setSearch} />
    </FilterBar>
    {warehouseId && !site && <Notice kind="error">المخزن المحدد غير موجود.</Notice>}
    <RequestView request={request} idle={!warehouseId ? "اختر مخزنًا لعرض مخزونه." : undefined}>{data => {
      const term = search.trim().toLocaleLowerCase();
      const items = data.items.filter(({ itemId }) => matchesItem(directory, itemId, term))
        .sort((a, b) => compareIds(a.itemId, b.itemId));
      return <>
        <div className="warehouse-toolbar"><h3>{site?.name}</h3>{site && <StatusBadge status={site.status} />}</div>
        <h3>إجمالي الرصيد لكل صنف</h3>
        <DataTable rows={items} rowKey={row => row.itemId} empty={term ? "لا توجد أصناف تطابق البحث." : "لا توجد أرصدة في هذا المخزن."}
          columns={[
            { key: "item", header: "الصنف", render: row => <ItemLink itemId={row.itemId} directory={directory} /> },
            { key: "total", header: "إجمالي الرصيد الفعلي", render: row => <Quantity value={row.onHand} /> },
            { key: "unit", header: "الوحدة الأساسية", render: row => directory.items.get(row.itemId)?.unit ?? "—" },
          ]} />
        {!!items.length && <>
          <h3>الأرصدة حسب الموقع</h3>
          <BalanceTable directory={directory} rows={items.flatMap(item => item.balances)} />
        </>}
      </>;
    }}</RequestView>
  </>;
}
