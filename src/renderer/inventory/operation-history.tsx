import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { CountSessionSummary, DocumentSummary, OperationInput, StockDocumentType } from "../../shared/inventory/operations";
import { FilterBar } from "../ui";
import { warehouseError } from "../warehouses/model";
import { useKeyedRequest, useRequestError } from "../shared/hooks/use-keyed-request";
import { useInventoryRequest } from "./request";
import { CountQuantities, DocumentLines, DocumentRelationships, documentTypes, OperationEvents, operationLink, operationStatuses } from "./operation-details";

export type OperationDetail = NonNullable<Awaited<ReturnType<typeof loadOperationDetail>>>;
type DocumentFilter = Omit<OperationInput<"listDocuments">, "cursor" | "limit">;
const emptyPage = { items: [], nextCursor: null };

export async function loadOperationDetail(target: "count" | "document", id: string) {
  const api = window.warehouse.inventory;
  if (target === "document") {
    const detail = await api.getDocument({ document: id });
    return detail ? { kind: "document" as const, detail } : null;
  }
  const detail = await api.getCountSession({ session: id });
  return detail ? { kind: "count" as const, detail } : null;
}

export function useOperationHistory(onError: (error: unknown) => void) {
  const api = window.warehouse.inventory;
  const [params, setParams] = useSearchParams();
  const { key: routeKey } = useLocation();
  const currentRoute = useRef<string>();
  useLayoutEffect(() => {
    currentRoute.current = routeKey;
    return () => { currentRoute.current = undefined; };
  }, [routeKey]);
  const [filter, setFilter] = useState<DocumentFilter>({});
  const [docPages, setDocPages] = useState<(string | undefined)[]>([undefined]);
  const [countPages, setCountPages] = useState<(string | undefined)[]>([undefined]);
  const detailHeading = useRef<HTMLDivElement>(null);
  const view = params.get("document") ?? params.get("count");
  const viewTarget = params.has("document") ? "document" : "count";
  const detailRequest = useInventoryRequest(view ? JSON.stringify([viewTarget, view]) : null,
    () => view ? loadOperationDetail(viewTarget, view) : Promise.resolve(null));
  const detail = detailRequest.state.status === "success" ? detailRequest.state.data : null;
  useEffect(() => {
    if (view) detailHeading.current?.focus();
  }, [view, viewTarget]);
  const docCursor = docPages.at(-1);
  const countCursor = countPages.at(-1);
  const documents = useKeyedRequest(JSON.stringify([filter, docCursor]), () => api.listDocuments({ ...filter, cursor: docCursor }));
  const sessions = useKeyedRequest(JSON.stringify([countCursor]), () => api.listCountSessions({ cursor: countCursor }));
  useRequestError(documents.state, onError);
  useRequestError(sessions.state, onError);

  function showAfterMutation(target: "document" | "count", id: string) {
    if (currentRoute.current === routeKey) setParams({ [target]: id });
  }

  function updateFilter(update: DocumentFilter) {
    setFilter(current => ({ ...current, ...update }));
    setDocPages([undefined]);
  }

  function refresh(target?: "document" | "count") {
    if (target !== "count") documents.retry();
    if (target !== "document") sessions.retry();
    detailRequest.retry();
  }
  return { documents, sessions, filter, updateFilter, docPages, setDocPages, countPages, setCountPages,
    detail, detailHeading, detailRequest, view, setParams, showAfterMutation, refresh };
}

export function OperationHistory({ history, itemLabel, unitLabel, placeLabel, documentActions, countActions, diagnostics }: {
  history: ReturnType<typeof useOperationHistory>;
  itemLabel: (id: string) => string;
  unitLabel: (id: string) => string;
  placeLabel: (id: string) => string;
  documentActions: (document: DocumentSummary) => ReactNode;
  countActions: (count: CountSessionSummary) => ReactNode;
  diagnostics: ReactNode;
}) {
  const { documents, sessions, filter, updateFilter, docPages, setDocPages, countPages, setCountPages,
    detail, detailHeading, detailRequest, view, setParams } = history;
  const docs = documents.state.status === "success" ? documents.state.data : emptyPage;
  const counts = sessions.state.status === "success" ? sessions.state.data : emptyPage;
  const docLoading = documents.state.status === "loading";
  const countLoading = sessions.state.status === "loading";
  const doc = detail?.kind === "document" ? detail.detail : null;
  const count = detail?.kind === "count" ? detail.detail : null;
  return <>
    <FilterBar wide>
      <label>بحث المستندات<input type="search" maxLength={160} value={filter.search ?? ""} onChange={event => updateFilter({ search: event.target.value })} /></label>
      <label>نوع المستند<select value={filter.type ?? ""} onChange={event => updateFilter({ type: (event.target.value || undefined) as StockDocumentType | undefined })}>
        <option value="">كل الأنواع</option>
        {Object.entries(documentTypes).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
      </select></label>
      <label>حالة المستند<select value={filter.status ?? ""} onChange={event => updateFilter({ status: (event.target.value || undefined) as DocumentFilter["status"] })}>
        <option value="">كل الحالات</option>
        {(["DRAFT", "POSTED", "CANCELLED", "REVERSED"] as const).map(status => <option key={status} value={status}>{operationStatuses[status]}</option>)}
      </select></label>
      <label>تاريخ المستند من<input type="date" value={filter.from ?? ""} onChange={event => updateFilter({ from: event.target.value || undefined })} /></label>
      <label>تاريخ المستند إلى<input type="date" value={filter.to ?? ""} onChange={event => updateFilter({ to: event.target.value || undefined })} /></label>
    </FilterBar>
    {docLoading && <p role="status">جارٍ تحميل المستندات…</p>}
    {countLoading && <p role="status">جارٍ تحميل جلسات الجرد…</p>}
    {documents.state.status === "error" && <p role="alert" className="notice notice-error">
      المستندات · {warehouseError(documents.state.error)} <button onClick={documents.retry}>إعادة المحاولة</button>
    </p>}
    {sessions.state.status === "error" && <p role="alert" className="notice notice-error">
      جلسات الجرد · {warehouseError(sessions.state.error)} <button onClick={sessions.retry}>إعادة المحاولة</button>
    </p>}
    <div className="table-wrap inventory-documents"><table aria-label="مستندات المخزون وجلسات الجرد">
      <thead><tr><th>المعرّف</th><th>النوع</th><th>الحالة</th><th>العمليات</th></tr></thead>
      <tbody>
        {documents.state.status === "success" && sessions.state.status === "success" && !docs.items.length && !counts.items.length && <tr><td colSpan={4} className="inventory-empty">لا توجد مستندات أو جلسات ضمن هذا النطاق.</td></tr>}
        {docs.items.map(doc => <tr key={`doc-${doc.id}`}>
          <td><bdi>{doc.id}</bdi></td>
          <td>{doc.isCompensation ? "عكس · " : ""}{documentTypes[doc.type]}{doc.countSessionId && " · ناتج عن الجرد"}</td>
          <td>{operationStatuses[doc.status]}</td><td>{documentActions(doc)}</td>
        </tr>)}
        {counts.items.map(count => <tr key={`count-${count.id}`}>
          <td><bdi>{count.id}</bdi></td><td>جرد{count.location && <small className="warehouse-secondary">{placeLabel(count.location)}</small>}</td>
          <td>{operationStatuses[count.status]}</td><td>{countActions(count)}</td>
        </tr>)}
      </tbody>
    </table></div>
    <OperationPages label="صفحات المستندات" pages={docPages} next={docs.nextCursor} loading={docLoading} onChange={setDocPages} />
    <OperationPages label="صفحات الجرد" pages={countPages} next={counts.nextCursor} loading={countLoading} onChange={setCountPages} />

    {diagnostics}

    {view && <div className="warehouse-toolbar" ref={detailHeading} tabIndex={-1}>
      <button onClick={() => setParams({})}>إغلاق التفاصيل</button>
      {doc && <strong>{documentTypes[doc.type]} · {operationStatuses[doc.status]} · <bdi>{doc.id}</bdi></strong>}
      {count && <strong>جلسة الجرد · {operationStatuses[count.status]} · <bdi>{count.id}</bdi></strong>}
    </div>}
    {detailRequest.state.status === "loading" && <p role="status">جارٍ تحميل التفاصيل…</p>}
    {detailRequest.state.status === "error" && <p role="alert">{detailRequest.state.message} <button onClick={detailRequest.retry}>إعادة المحاولة</button></p>}
    {view && detailRequest.state.status === "success" && !detail && <p>السجل المطلوب غير موجود.</p>}
    {doc && <>
      <div className="warehouse-toolbar">{documentActions(doc)}</div>
      <DocumentRelationships doc={doc} />
      <OperationEvents events={[["الإنشاء", doc.created], ["الاعتماد", doc.posted], ["الإلغاء", doc.cancelled], ["العكس", doc.reversed]]} />
      {doc.reason && <p className="notice">سبب التسوية <bdi>{doc.reason}</bdi></p>}
      <DocumentLines doc={doc} itemLabel={itemLabel} placeLabel={placeLabel} unitLabel={unitLabel} />
    </>}
    {count && <>
      <p>موقع الجرد {count.location ? placeLabel(count.location) : "غير متوفر"}</p>
      <div className="warehouse-toolbar">{countActions(count)}</div>
      <OperationEvents events={[["بدء الجرد", count.started], ["المراجعة", count.reviewed], ["الاعتماد", count.posted], ["الإلغاء", count.cancelled]]} />
      <CountQuantities count={count} itemLabel={itemLabel} unitLabel={unitLabel} />
      {count.adjustmentDocumentId && <p>
        <Link to={operationLink("document", count.adjustmentDocumentId)}>مستند التسوية الناتج</Link>
        {count.adjustmentStatus && <> · {operationStatuses[count.adjustmentStatus]}</>}
      </p>}
      {count.status === "POSTED" && count.adjustmentHasMovements === false
        && <p role="status">اكتمل الجرد دون تغيير كميات المخزون.</p>}
    </>}
  </>;
}

function OperationPages({ label, pages, next, loading, onChange }: {
  label: string; pages: (string | undefined)[]; next: string | null; loading: boolean;
  onChange: (pages: (string | undefined)[]) => void;
}) {
  if (pages.length === 1 && next === null) return null;
  return <nav className="pagination" aria-label={label}>
    <span>{label} · {pages.length}</span>
    <div>
      <button disabled={loading || pages.length === 1} onClick={() => onChange(pages.slice(0, -1))}>السابق</button>
      <button disabled={loading || next === null} onClick={() => onChange([...pages, next ?? undefined])}>التالي</button>
    </div>
  </nav>;
}
