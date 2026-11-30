import type { CountSessionDetail, DocumentDetail, StockOperationEvent } from "../../shared/inventory/operations";
import { formatScaledQuantity } from "../../shared/catalog/quantity";
import { memo, type ReactNode } from "react";
import { Link } from "react-router-dom";

export const documentTypes = { RECEIPT: "استلام", ISSUE: "صرف", TRANSFER: "تحويل", ADJUSTMENT: "تسوية" } as const;
export const operationStatuses = { DRAFT: "مسودة", REVIEW: "قيد المراجعة", POSTED: "معتمد", CANCELLED: "ملغى", REVERSED: "معكوس" } as const;
export const operationLink = (kind: "document" | "count", id: string) =>
  "/inventory/operations?" + new URLSearchParams({ [kind]: id });
export const baseQuantity = (value: string | null) => value === null ? "غير متوفر" : formatScaledQuantity(BigInt(value));

export function OperationEvents({ events }: { events: readonly [string, StockOperationEvent | null][] }) {
  return <dl className="inventory-events">
    {events.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value
      ? <><bdi>{value.at}</bdi> · <bdi>{value.actorId}</bdi></> : "غير متوفر"}</dd></div>)}
  </dl>;
}

export const CountQuantities = memo(function CountQuantities({ count, itemLabel, unitLabel, actuals, edit }: {
  count: CountSessionDetail;
  itemLabel: (id: string) => string;
  unitLabel: (id: string) => string;
  actuals?: ReadonlyMap<string, { quantity: string; packaging?: string }>;
  edit?: (id: string) => ReactNode;
}) {
  const stored = new Map(count.lines.map(line => [line.item, line]));
  const items = new Set([...stored.keys(), ...(actuals?.keys() ?? [])]);
  return <div className="table-wrap"><table>
    <thead><tr>{["الصنف", "المتوقع", "الفعلي المدخل", "الوحدة المدخلة", "الكمية الأساسية المراجعة", "الفرق", ...(edit ? ["الإجراء"] : [])].map(label => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>
      {!items.size && <tr><td colSpan={edit ? 7 : 6}>لا توجد أصناف مسجلة في هذا الموقع.</td></tr>}
      {[...items].map(id => {
        const line = stored.get(id);
        const actual = actuals ? actuals.get(id) : line?.actual;
        const variance = line?.varianceThousandths ?? null;
        return <tr key={id}>
          <td><bdi>{itemLabel(id)}</bdi>{line?.itemInfo && <small className="warehouse-secondary">
            {line.itemInfo.productName}{line.itemInfo.variantName && ` / ${line.itemInfo.variantName}`}
          </small>}</td>
          <td><bdi>{baseQuantity(line?.expectedThousandths ?? "0")}</bdi></td>
          <td>{actual ? <bdi>{actual.quantity}</bdi> : "غير معدود"}</td>
          <td>{line?.reviewedUnitId ? unitLabel(line.reviewedUnitId) : actual?.packaging ? unitLabel(actual.packaging) : actual ? "الوحدة الأساسية" : "—"}</td>
          <td><bdi>{baseQuantity(line?.reviewedThousandths ?? null)}</bdi>{line?.reviewedBaseUnitId && <> · {unitLabel(line.reviewedBaseUnitId)}</>}</td>
          <td>{variance === null ? "بانتظار المراجعة" : <bdi>{BigInt(variance) > 0n ? "+" : ""}{baseQuantity(variance)}</bdi>}</td>
          {edit && <td>{edit(id)}</td>}
        </tr>;
      })}
    </tbody>
  </table></div>;
});

export function DocumentLines({ doc, itemLabel, placeLabel, unitLabel }: {
  doc: DocumentDetail;
  itemLabel: (id: string) => string;
  placeLabel: (id: string) => string;
  unitLabel: (id: string) => string;
}) {
  return <table className="inventory-historical-detail">
    <thead><tr>{["الصنف", "الموقع المصدر", "موقع الوجهة", "الكمية المدخلة", "الوحدة المدخلة", "الكمية الأساسية", "معامل التحويل", "اتجاه التسوية"].map(label => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>
      {!doc.lines.length && <tr><td colSpan={8}>لا توجد سطور في المستند.</td></tr>}
      {doc.lines.map(line => <tr key={line.ordinal}>
        <td><bdi>{itemLabel(line.item)}</bdi>{line.itemInfo && <small className="warehouse-secondary">
          {line.itemInfo.productName}{line.itemInfo.variantName && ` / ${line.itemInfo.variantName}`}
        </small>}</td>
        <td>{line.sourceLocationId ? placeLabel(line.sourceLocationId) : "—"}</td>
        <td>{line.destinationLocationId ? placeLabel(line.destinationLocationId) : "—"}</td>
        <td><bdi>{line.quantity}</bdi></td>
        <td>{line.enteredUnit ? unitLabel(line.enteredUnit) : "غير متوفر"}{line.packaging && <small className="warehouse-secondary"><bdi>{line.packaging}</bdi></small>}</td>
        <td><bdi>{baseQuantity(line.baseThousandths)}</bdi>{line.baseUnit && <> · {unitLabel(line.baseUnit)}</>}</td>
        <td>{line.numerator !== null && line.denominator !== null ? <bdi>{line.numerator}/{line.denominator}</bdi> : "غير متوفر"}</td>
        <td>{line.direction === "INCREASE" ? "زيادة" : line.direction === "DECREASE" ? "نقص" : "—"}</td>
      </tr>)}
    </tbody>
  </table>;
}

export function DocumentRelationships({ doc }: { doc: DocumentDetail }) {
  return <div className="warehouse-toolbar">
    {doc.originalDocumentId && <Link to={operationLink("document", doc.originalDocumentId)}>المستند الأصلي</Link>}
    {doc.compensationDocumentId && <Link to={operationLink("document", doc.compensationDocumentId)}>المستند التعويضي</Link>}
    {doc.countSessionId && <Link to={operationLink("count", doc.countSessionId)}>جلسة الجرد الأصلية</Link>}
  </div>;
}
