import { useCallback, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { CountSessionSummary, DocumentSummary } from "../shared/inventory/operations";
import type { StockResult } from "../shared/ipc/stock";
import { useSession } from "./session-context";
import { Dialog, PageTitle } from "./ui";
import { loadStockItemDirectory } from "./inventory/directory";
import { useInventoryRequest } from "./inventory/request";
import { loadOperationDetail, OperationHistory, useOperationHistory } from "./inventory/operation-history";
import { isVersionConflict, OperationEditor, useOperationEditor } from "./inventory/operation-editor";
import { useOperationLocationLabels } from "./inventory/operation-location-labels";
import { useKeyedRequest, useRequestError } from "./shared/hooks/use-keyed-request";
import {
  baseQuantity, CountQuantities, documentTypes,
} from "./inventory/operation-details";
import { failureCode, warehouseError } from "./warehouses/model";
import { eligibleLocations, indexInventoryLocations, inventoryLocationLabel } from "./warehouses/inventory-locations";

type Row = NonNullable<StockResult["rows"]>[number];
type Action = "post" | "cancel" | "reverse";
type Confirmation = { action: Action; target: "document" | "count"; id: string; version: number };
const confirmationLabels = { post: "تأكيد الاعتماد", cancel: "تأكيد الإلغاء", reverse: "تأكيد العكس" };
export function InventoryPage() {
  const { can, refreshCapabilities } = useSession();
  const api = window.warehouse.inventory;
  const catalog = window.warehouse.catalog;
  const history = useOperationHistory(revalidateAccess);
  const { detail, view, setParams } = history;
  const directoryRequest = useKeyedRequest("operation-directory", async signal => {
    const [directory, stockable] = await Promise.all([
      loadStockItemDirectory(catalog, signal), window.warehouse.warehouses.locations.stockable(),
    ]);
    return { directory, places: eligibleLocations(stockable) };
  });
  useRequestError(directoryRequest.state, revalidateAccess);
  const directory = directoryRequest.lastData?.directory;
  const [result, setResult] = useState<Row[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const pending = useRef(false);
  const confirmationRequest = useInventoryRequest(confirmation ? JSON.stringify(confirmation) : null,
    () => confirmation ? loadOperationDetail(confirmation.target, confirmation.id) : Promise.resolve(null));
  const indexedPlaces = useMemo(() => indexInventoryLocations(directoryRequest.lastData?.places ?? []), [directoryRequest.lastData]);
  const eligibleLabels = indexedPlaces.labels;
  const itemLabel = useCallback((id: string) => directory?.items.get(id)?.sku ?? id, [directory]);
  const editor = useOperationEditor({ directory, eligibleLabels, itemLabel, setMessage,
    showCount: id => history.showAfterMutation("count", id), refreshHistory: history.refresh });
  const { item, location, dest, lines, countEditing, countSaveProgress, countNeedsReload, editing, edit, unitLabel,
    unitRequest, canEdit, canCount } = editor;
  const locationIds = useMemo(() => {
    const detailLocations = detail?.kind === "count" ? [detail.detail.location]
      : detail?.detail.lines.flatMap(line => [line.location, line.destination]) ?? [];
    return [
      location, dest, ...detailLocations,
      ...lines.flatMap(line => [line.location, line.destination]),
      ...result.flatMap(row => [String(row.location ?? ""), String(row.destination ?? "")]),
    ];
  }, [location, dest, detail, lines, result]);
  const historical = useOperationLocationLabels(locationIds, eligibleLabels, directoryRequest.state.status !== "loading");
  const placeLabel = useCallback((id: string) => inventoryLocationLabel(id, eligibleLabels, historical), [eligibleLabels, historical]);
  const canPost = can("post");

  function revalidateAccess(error: unknown) {
    if (["FORBIDDEN", "AUTH_REQUIRED"].includes(failureCode(error))) void refreshCapabilities().catch(() => {});
  }

  function refreshDirectory() {
    directoryRequest.retry();
    unitRequest.retry();
    history.refresh();
  }
  async function perform(fn: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setConflict(false);
    try {
      await fn();
    } catch (error) {
      const code = failureCode(error);
      setMessage(warehouseError(error));
      setConflict(isVersionConflict(error));
      if (["FORBIDDEN", "AUTH_REQUIRED"].includes(code)) void refreshCapabilities().catch(() => {});
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function executeConfirmation(current: Confirmation) {
    setConfirmation(null);
    const { id, action, target, version } = current;
    // The stable key also matches older renderer retries and survives a restart.
    const command = action === "reverse" ? "reverse:" + id : "post:" + id + ":" + version;
    if (action === "reverse") {
      await api.reverseDocument({ document: id, command });
      history.showAfterMutation("document", id);
    } else if (target === "count") {
      if (action === "post") {
        const result = await api.postCountSession({ session: id, version, command });
        history.showAfterMutation("count", result.countSessionId);
      } else await api.cancelCountSession({ session: id, version });
    } else if (action === "post") await api.postDocument({ document: id, version, command });
    else await api.cancelDraft({ document: id, version });
    setMessage("اكتملت العملية");
    history.refresh(action === "reverse" || (target === "count" && action === "post") ? undefined : target);
  }

  function confirm(action: Action, target: "document" | "count", row: { id: string; version: number }) {
    if (!pending.current) setConfirmation({ action, target, id: row.id, version: row.version });
  }

  function documentActions(doc: DocumentSummary) {
    return <>
      <button onClick={() => { setResult([]); setParams({ document: doc.id }); }}>تفاصيل</button>
      {doc.status === "DRAFT" && !doc.countSessionId && <>
        {canEdit && <button disabled={Boolean(countEditing)} onClick={() => void perform(() => edit("document", doc.id))}>تعديل</button>}
        {canPost && <button onClick={() => confirm("post", "document", doc)}>اعتماد</button>}
        {canEdit && <button onClick={() => confirm("cancel", "document", doc)}>إلغاء</button>}
      </>}
      {doc.status === "POSTED" && !doc.isCompensation && can("reverse") && (!doc.countSessionId || canCount)
        && <button onClick={() => confirm("reverse", "document", doc)}>عكس المستند</button>}
    </>;
  }

  function countActions(count: CountSessionSummary) {
    const editable = count.status === "DRAFT" && canCount && canEdit;
    return <>
      <button onClick={() => { setResult([]); setParams({ count: count.id }); }}>تفاصيل</button>
      {editable && <button disabled={Boolean(countEditing)} onClick={() => void perform(() => edit("count", count.id))}>تعديل</button>}
      {count.status === "DRAFT" && canCount && <button disabled={countEditing?.id === count.id} onClick={() => void perform(async () => {
        await api.reviewCountSession({ session: count.id, version: count.version });
        history.showAfterMutation("count", count.id);
        setMessage("تمت مراجعة الجرد");
        history.refresh("count");
      })}>مراجعة</button>}
      {count.status === "REVIEW" && canCount && canPost && <button onClick={() => confirm("post", "count", count)}>اعتماد</button>}
      {(count.status === "DRAFT" || count.status === "REVIEW") && canCount && canEdit &&
        <button onClick={() => confirm("cancel", "count", count)}>إلغاء</button>}
    </>;
  }

  const confirmationData = confirmationRequest.state.status === "success" ? confirmationRequest.state.data : null;
  return <section dir="rtl" className="inventory-page">
    <PageTitle title="عمليات المخزون" />
    {message && <p className="notice inventory-feedback" role="status">{message}</p>}
    {countSaveProgress && <p role="status">{countSaveProgress}</p>}
    {directoryRequest.state.status === "error" && <p role="alert" className="notice notice-error">
      {warehouseError(directoryRequest.state.error)} <button onClick={directoryRequest.retry}>إعادة المحاولة</button>
    </p>}
    <fieldset disabled={busy}>
      <div className="warehouse-toolbar">
        <Link className="button button-secondary" to="/inventory/history">سجل الحركات</Link>
        <Link className="button button-secondary" to="/inventory/balances">أرصدة المخزون</Link>
        <Link className="button button-secondary" to="/warehouses">إدارة المخازن ومواقع التخزين</Link>
        <button onClick={refreshDirectory}>تحديث المواقع والمستندات</button>
        {((conflict && editing?.kind === "document") || countNeedsReload) && editing && <button onClick={() => void perform(async () => {
          await edit(editing.kind, editing.detail.id, countNeedsReload);
          history.refresh(editing.kind);
        })}>تحميل النسخة الحالية من المسودة</button>}
      </div>
      <OperationEditor editor={editor} directory={directory} indexedPlaces={indexedPlaces}
        itemLabel={itemLabel} placeLabel={placeLabel} perform={perform} />

      <OperationHistory history={history} itemLabel={itemLabel} unitLabel={unitLabel} placeLabel={placeLabel}
        documentActions={documentActions} countActions={countActions} diagnostics={<>
      <button onClick={() => void perform(async () => {
        setParams({});
        setResult((await api.execute({ op: "balances" })).rows ?? []);
        refreshDirectory();
      })}>الأرصدة</button>
      <button onClick={() => void perform(async () => {
        setParams({});
        const rows = (await api.execute({ op: "reconcile" })).rows ?? [];
        setResult(rows);
        setMessage(rows.length ? "توجد فروق في سجل الأرصدة" : "تطابق الأرصدة سجل الحركات");
      })}>مطابقة السجل</button>
      {item && <Link className="button button-secondary" to={"/inventory/history?" + new URLSearchParams({ item })}>حركات الصنف</Link>}
      {can("restore") && <button onClick={() => {
        if (window.confirm("إنشاء نسخة احتياطية وإعادة احتساب الأرصدة من الحركات؟")) void perform(async () => {
          await api.execute({ op: "rebuild" });
          setResult([]);
          setMessage("أُعيد احتساب الأرصدة");
        });
      }}>إعادة احتساب الأرصدة</button>}
      {can("backup") && <button onClick={() => void perform(async () => {
        await window.warehouse.recovery.backup();
        setMessage("اكتمل طلب النسخ الاحتياطي");
      })}>نسخة احتياطية</button>}
      {can("restore") && <button onClick={() => {
        if (window.confirm("استبدال البيانات بنسخة احتياطية وإعادة تشغيل التطبيق؟")) void perform(async () => {
          await window.warehouse.recovery.restore();
        });
      }}>استعادة نسخة</button>}

        </>} />
      {!view && result.length > 0 && <table><tbody>{result.map((row, index) => <tr key={index}>
        <td><bdi>{itemLabel(String(row.item))}</bdi></td>
        <td>{placeLabel(String(row.location))}</td>
        {["thousandths", "qty", "ledger"].filter(key => key in row).map(key => <td key={key}>
          <bdi>{row[key] === null ? "غير متوفر" : baseQuantity(String(row[key])).replace(/^-/, "−")}</bdi>
        </td>)}
      </tr>)}</tbody></table>}
    </fieldset>
    {confirmation && <Dialog title={confirmationLabels[confirmation.action]} submitLabel={confirmationLabels[confirmation.action]}
      submitDisabled={busy || !confirmationData} onClose={() => setConfirmation(null)} cancelLabel="رجوع"
      onSubmit={event => { event.preventDefault(); if (confirmationData) void perform(() => executeConfirmation(confirmation)); }}>
      <p><bdi>{confirmation.id}</bdi></p>
      {confirmationRequest.state.status === "loading" && <p role="status">جارٍ تحميل ملخص العملية…</p>}
      {confirmationRequest.state.status === "error" && <p role="alert">{confirmationRequest.state.message}</p>}
      {confirmation.action === "cancel" && <p>سيتم إلغاء {confirmation.target === "count" ? "جلسة الجرد وتحرير الموقع" : "المسودة"}.</p>}
      {confirmationData?.kind === "count" && confirmation.action === "post" && <>
        <p>سيُنشأ مستند تسوية للفروق المراجعة.</p>
        <CountQuantities count={confirmationData.detail} itemLabel={itemLabel} unitLabel={unitLabel} />
      </>}
      {confirmationData?.kind === "document" && <>
        <p>{documentTypes[confirmationData.detail.type]}</p>
        {confirmation.action === "reverse" && <>
          <p>ينشئ العكس مستندًا تعويضيًا بحركات مقابلة مع الاحتفاظ بسجل المستند الأصلي.</p>
          <ul>{confirmationData.detail.movements.map((movement, index) => <li key={index}>
            <bdi>{itemLabel(movement.item)}</bdi> · {placeLabel(movement.location)} · <bdi>{baseQuantity(movement.deltaThousandths)}</bdi>
          </li>)}</ul>
          {!confirmationData.detail.movements.length && <p>لا توجد حركات مخزون في هذا المستند.</p>}
        </>}
      </>}
    </Dialog>}
  </section>;
}
