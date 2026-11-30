import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PackagingView } from "../../shared/catalog/types";
import { Quantity } from "../../shared/catalog/quantity";
import { ConversionFactor } from "../../shared/catalog/conversion";
import { COUNT_ACTUALS_BATCH_LIMIT } from "../../shared/inventory/operation-schemas";
import type { CountActualChange, CountSessionDetail, OperationInput } from "../../shared/inventory/operations";
import { useSession } from "../session-context";
import { EXACT_COUNT_NOTICE, failureCode, warehouseError } from "../warehouses/model";
import type { indexInventoryLocations } from "../warehouses/inventory-locations";
import type { loadStockItemDirectory } from "./directory";
import { CountQuantities } from "./operation-details";
import type { OperationDetail } from "./operation-history";
import { useInventoryRequest } from "./request";

type Line = OperationInput<"updateDraft">["lines"][number];
type Kind = "receipt" | "issue" | "transfer" | "adjustment" | "count";

const kinds = {
  receipt: "RECEIPT", issue: "ISSUE", transfer: "TRANSFER", adjustment: "ADJUSTMENT",
} as const;

function savedCountLines(session: CountSessionDetail, location: string): Line[] {
  return session.lines.flatMap(({ item, actual }) => actual ? [{
    item, location, quantity: actual.quantity, ...(actual.packaging ? { packaging: actual.packaging } : {}),
  }] : []);
}

function countChanges(saved: ReadonlyMap<string, Line>, lines: readonly Line[]): CountActualChange[] {
  const remaining = new Set(saved.keys());
  const changes: CountActualChange[] = [];
  for (const { item, quantity, packaging } of lines) {
    remaining.delete(item);
    const prior = saved.get(item);
    if (!prior || prior.quantity !== quantity || prior.packaging !== packaging) {
      changes.push({ item, quantity, ...(packaging ? { packaging } : {}) });
    }
  }
  for (const item of remaining) changes.push({ item, remove: true });
  return changes;
}

export function isVersionConflict(error: unknown) {
  return failureCode(error) === "VERSION_CONFLICT" || (error instanceof Error && error.message.includes("تغيّرت البيانات"));
}

function sameActual(left?: Pick<Line, "quantity" | "packaging">, right?: Pick<Line, "quantity" | "packaging">) {
  return left?.quantity === right?.quantity && left?.packaging === right?.packaging;
}

export function useOperationEditor({ directory, eligibleLabels, itemLabel, setMessage, showCount, refreshHistory }: {
  directory?: Awaited<ReturnType<typeof loadStockItemDirectory>>;
  eligibleLabels: ReadonlyMap<string, string>;
  itemLabel: (id: string) => string;
  setMessage: (message: string) => void;
  showCount: (id: string) => void;
  refreshHistory: (target: "document" | "count") => void;
}) {
  const { can } = useSession();
  const { inventory: api, catalog } = window.warehouse;
  const [kind, setKind] = useState<Kind>(() => !can("draft") && can("count") ? "count" : "receipt");
  const [lines, setLines] = useState<Line[]>([]);
  const [editing, setEditing] = useState<OperationDetail | null>(null);
  const [lineIndex, setLineIndex] = useState<number | null>(null);
  const [item, setItem] = useState("");
  const [location, setLocation] = useState("");
  const [dest, setDest] = useState("");
  const [qty, setQty] = useState("1");
  const [packaging, setPackaging] = useState("");
  const [direction, setDirection] = useState<"INCREASE" | "DECREASE">("INCREASE");
  const [reason, setReason] = useState("");
  const savedActuals = useRef(new Map<string, Line>());
  const [countSaveProgress, setCountSaveProgress] = useState("");
  const [countNeedsReload, setCountNeedsReload] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const itemInfo = directory?.items.get(item);
  const unitRequest = useInventoryRequest(itemInfo ? item : null, async signal => {
    if (!itemInfo) throw new Error("Missing stock item");
    const info = itemInfo;
    const product = await catalog.products.get({ id: info.productId });
    signal.throwIfAborted();
    const variant = info.variantId ? await catalog.variants.get({ id: info.variantId }) : null;
    return {
      baseUnitId: variant?.baseUnitId ?? product.product.baseUnitId,
      allowDecimal: product.product.allowDecimalQuantity,
      packages: variant?.packaging ?? product.packaging,
    };
  });
  const unitInfo = unitRequest.state.status === "success" ? unitRequest.state.data : null;
  const packages = (unitInfo?.packages ?? []).filter(pack => {
    const unit = directory?.units.get(pack.unitId);
    const base = directory?.units.get(unitInfo?.baseUnitId ?? "");
    return pack.status === "active" && unit?.status === "active" && unit.dimension === base?.dimension && unit.dimension !== "other";
  });
  const selectedPackage = packages.find(pack => pack.id === packaging);
  let preview = "";
  let quantityError = "";
  if (item && qty && unitInfo) {
    try {
      const entered = Quantity.parse(qty, unitInfo.allowDecimal, kind === "count");
      const base = !selectedPackage || entered.isZero() ? entered
        : entered.toBase(ConversionFactor.of(selectedPackage.numerator, selectedPackage.denominator), unitInfo.allowDecimal);
      preview = base.toDecimalString();
    } catch (error) { quantityError = warehouseError(error); }
  }

  const unitLabel = useCallback((id: string) => directory?.units.get(id)?.name ?? unitInfo?.packages.find(pack => pack.id === id)?.unitName ?? id, [directory, unitInfo]);
  const sourceEligible = eligibleLabels.has(location);
  const destinationEligible = eligibleLabels.has(dest);
  const countEditing = editing?.kind === "count" ? editing.detail : null;
  const actuals = useMemo(() => new Map(lines.map(line => [line.item, line])), [lines]);
  const canEdit = can("draft");
  const canCount = can("count");
  function clearEditor() {
    setLines([]);
    setEditing(null);
    setLineIndex(null);
    setReason("");
    savedActuals.current.clear();
    setCountSaveProgress("");
    setCountNeedsReload(false);
  }

  const selectLine = useCallback((line: Line, index: number | null) => {
    setItem(line.item);
    setLocation(line.location);
    setDest(line.destination ?? "");
    setQty(line.quantity);
    setPackaging(line.packaging ?? "");
    setDirection(line.adjustment ?? "INCREASE");
    setLineIndex(index);
  }, []);

  function addLine() {
    const line: Line = {
      item, location, quantity: qty,
      ...(kind === "transfer" ? { destination: dest } : {}),
      ...(packaging ? { packaging } : {}),
      ...(kind === "adjustment" ? { adjustment: direction } : {}),
    };
    const index = kind === "count" ? lines.findIndex(entry => entry.item === item) : lineIndex ?? -1;
    setLines(index < 0 ? [...lines, line] : lines.map((entry, current) => index === current ? line : entry));
    setLineIndex(null);
  }

  async function edit(target: "document" | "count", id: string, keepCountChanges = false) {
    if (target === "count") {
      const session = await api.getCountSession({ session: id });
      if (!session || session.status !== "DRAFT" || !session.location) {
        if (keepCountChanges) setMessage("لم تعد جلسة الجرد قابلة للتعديل. بقيت الكميات غير المحفوظة في المحرر.");
        return;
      }
      const location = session.location;
      const changes = keepCountChanges ? countChanges(savedActuals.current, lines) : [];
      const stored = savedCountLines(session, location);
      const previousActuals = savedActuals.current;
      savedActuals.current = new Map(stored.map(line => [line.item, line]));
      const merged = new Map(savedActuals.current);
      const overlaps: string[] = [];
      for (const change of changes) {
        const current = savedActuals.current.get(change.item);
        if (!sameActual(previousActuals.get(change.item), current) &&
            !sameActual("remove" in change ? undefined : change, current)) {
          overlaps.push(`${itemLabel(change.item)} (${current?.quantity ?? "غير معدود"})`);
        }
        if ("remove" in change) merged.delete(change.item);
        else merged.set(change.item, { ...change, location });
      }
      setEditing({ kind: "count", detail: session });
      setKind("count");
      setLocation(location);
      setDest("");
      if (!keepCountChanges) {
        setPackaging("");
        setQty("");
      }
      setLines([...merged.values()]);
      setCountNeedsReload(false);
      setCountSaveProgress(keepCountChanges ? "تم تحميل النسخة الحالية مع إبقاء تعديلاتك غير المحفوظة." : "");
      if (overlaps.length) {
        setMessage(`تغيّرت كميات أصناف عدّلتها أيضًا. القيم المحفوظة حاليًا: ${overlaps.join("، ")}. راجع تعديلاتك قبل الحفظ.`);
      }
    } else {
      const doc = await api.getDocument({ document: id });
      if (!doc || doc.status !== "DRAFT") return;
      clearEditor();
      setEditing({ kind: "document", detail: doc });
      setKind(doc.type.toLowerCase() as Kind);
      setLocation(doc.lines[0]?.location ?? "");
      setDest(doc.lines[0]?.destination ?? "");
      setLines(doc.lines.map(line => ({
        item: line.item, location: line.location ?? "", quantity: line.quantity,
        ...(line.destination ? { destination: line.destination } : {}),
        ...(line.packaging ? { packaging: line.packaging } : {}),
        ...(line.direction ? { adjustment: line.direction } : {}),
      })));
      setReason(doc.reason ?? "");
    }
    setLineIndex(null);
  }

  async function save() {
    let saved: { id: string };
    if (editing?.kind === "count") {
      const session = editing.detail.id;
      let version = editing.detail.version;
      const changes = countChanges(savedActuals.current, lines);
      let committed = 0;
      const progress = () => `تم حفظ ${committed} من ${changes.length} تعديلات الجرد.`;
      if (changes.length) setCountSaveProgress(progress());
      try {
        while (committed < changes.length) {
          const batch = changes.slice(committed, committed + COUNT_ACTUALS_BATCH_LIMIT);
          const result = await api.saveCountActualsBatch({ session, version, changes: batch });
          if (!active.current) return;
          version = result.version;
          for (const change of batch) {
            if ("remove" in change) savedActuals.current.delete(change.item);
            else savedActuals.current.set(change.item, { ...change, location });
          }
          committed += batch.length;
          setCountSaveProgress(progress());
        }
      } catch (error) {
        if (isVersionConflict(error)) setCountNeedsReload(true);
        setEditing({ kind: "count", detail: { ...editing.detail, version } });
        setCountSaveProgress(`${progress()} بقي ${changes.length - committed} تعديل دون حفظ.`);
        refreshHistory("count");
        throw error;
      }
      saved = { id: session };
      clearEditor();
      setMessage(changes.length ? progress() : "لا توجد تعديلات للحفظ.");
      refreshHistory("count");
      return;
    } else if (editing) {
      saved = await api.updateDraft({ document: editing.detail.id, version: editing.detail.version, lines, ...(kind === "adjustment" ? { reason } : {}) });
    } else if (kind === "count") {
      saved = await api.startCountSession({ location });
      showCount(saved.id);
    } else {
      saved = await api.createDraft(kind === "adjustment" ? { type: "ADJUSTMENT", lines, reason } : { type: kinds[kind], lines });
    }
    clearEditor();
    setMessage(saved.id);
    refreshHistory(kind === "count" ? "count" : "document");
  }

  return { kind, setKind, lines, setLines, editing, lineIndex, setLineIndex, item, setItem, location, setLocation,
    dest, setDest, qty, setQty, packaging, setPackaging, direction, setDirection, reason, setReason, countSaveProgress,
    countNeedsReload, itemInfo, unitRequest, packages, selectedPackage, preview, quantityError, sourceEligible,
    destinationEligible, countEditing, actuals, canEdit, canCount, clearEditor, selectLine, addLine, edit, save, unitLabel };
}

export function OperationEditor({ editor, directory, indexedPlaces, itemLabel, placeLabel, perform }: {
  editor: ReturnType<typeof useOperationEditor>;
  directory?: Awaited<ReturnType<typeof loadStockItemDirectory>>;
  indexedPlaces: ReturnType<typeof indexInventoryLocations>;
  itemLabel: (id: string) => string;
  placeLabel: (id: string) => string;
  perform: (operation: () => Promise<void>) => Promise<void>;
}) {
  const { kind, setKind, lines, setLines, editing, lineIndex, setLineIndex, item, setItem, location, setLocation,
    dest, setDest, qty, setQty, packaging, setPackaging, direction, setDirection, reason, setReason, countNeedsReload,
    itemInfo, unitRequest, packages, selectedPackage, preview, quantityError, sourceEligible, destinationEligible,
    countEditing, actuals, canEdit, canCount, clearEditor, selectLine, addLine, save, unitLabel } = editor;
  const eligibleLabels = indexedPlaces.labels;
  const locationOptions = useMemo(() => <>
    <option value="">اختر موقعًا قابلًا للتخزين</option>
    {indexedPlaces.options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
  </>, [indexedPlaces]);
  const unavailableOption = (id: string) => id && !eligibleLabels.has(id) ? <option value={id} disabled>{placeLabel(id)}</option> : null;
  const packageOption = (pack: PackagingView) => <option key={pack.id} value={pack.id}>{pack.unitName} · {pack.factorLabel}</option>;
  const canEnter = canEdit || canCount;
  const blocked = !itemInfo?.active || !sourceEligible || !qty.trim() || Boolean(quantityError)
    || (Boolean(packaging) && !selectedPackage)
    || (kind === "count" && !countEditing)
    || (kind === "transfer" && (!destinationEligible || location === dest));

  const inactiveItem = itemInfo?.active === false ? itemInfo : undefined;
  const itemOptions = useMemo(() => [...(directory?.items.values() ?? [])]
    .filter(info => info.active || info === inactiveItem)
    .map(info => <option key={info.id} value={info.id} disabled={!info.active}>{info.sku} · {info.name}</option>),
  [directory, inactiveItem]);
  const editActual = useCallback((id: string) => <button onClick={() => selectLine(actuals.get(id) ?? { item: id, location, quantity: "" }, null)}>تسجيل الفعلي</button>, [actuals, location, selectLine]);
  const lineList = useMemo(() => <ul className="inventory-lines">
    {lines.map((line, index) => <li key={kind === "count" ? line.item : index}>
      <span>{itemLabel(line.item)} · {line.quantity}{line.packaging && ` · ${unitLabel(line.packaging)}`}
        {line.adjustment && ` · ${line.adjustment === "INCREASE" ? "زيادة" : "نقص"}`}
        <small className="warehouse-secondary">{placeLabel(line.location)}{line.destination && ` ← ${placeLabel(line.destination)}`}</small>
      </span>
      <button onClick={() => selectLine(line, index)}>تعديل السطر</button>
      <button onClick={() => { setLines(current => current.filter(entry => entry !== line)); setLineIndex(null); }}>حذف</button>
    </li>)}
  </ul>, [lines, kind, itemLabel, unitLabel, placeLabel, selectLine, setLines, setLineIndex]);
  return canEnter ? <>
    <div className="inventory-entry">
      <label>العملية<select disabled={Boolean(editing)} value={kind} onChange={event => {
        setKind(event.target.value as Kind);
        clearEditor();
      }}>
        {canEdit && <>
          <option value="receipt">استلام</option>
          <option value="issue">صرف</option>
          <option value="transfer">تحويل</option>
          <option value="adjustment">تسوية</option>
        </>}
        {canCount && <option value="count">جرد</option>}
      </select></label>
      <label>{kind === "transfer" ? "الموقع المصدر" : "الموقع"}<select value={location}
        disabled={Boolean(countEditing)} onChange={event => setLocation(event.target.value)}>
        {locationOptions}{unavailableOption(location)}
      </select></label>
      {kind === "transfer" && <label>الموقع الوجهة<select value={dest} onChange={event => setDest(event.target.value)}>
        {locationOptions}{unavailableOption(dest)}
      </select></label>}
      <label>الصنف<select value={item} onChange={event => { setItem(event.target.value); setPackaging(""); }}>
        <option value="">اختر</option>
        {itemOptions}
        {item && !itemInfo && <option value={item} disabled>{item}</option>}
      </select></label>
      <label>{packaging ? "الكمية بوحدة التعبئة" : "الكمية بالوحدة الأساسية"}<input value={qty} inputMode="decimal" maxLength={40}
        onChange={event => setQty(event.target.value)} /></label>
      <label>الوحدة<select value={packaging} onChange={event => setPackaging(event.target.value)}>
        <option value="">{itemInfo?.unit ?? "الوحدة الأساسية"}</option>
        {packages.map(packageOption)}{packaging && !selectedPackage && <option disabled value={packaging}>{packaging}</option>}
      </select></label>
      {kind === "adjustment" && <>
        <label>اتجاه التسوية<select value={direction} onChange={event => setDirection(event.target.value as typeof direction)}>
          <option value="INCREASE">زيادة</option><option value="DECREASE">نقص</option>
        </select></label>
        <label>سبب التسوية<input maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      </>}
      <button disabled={blocked || (kind !== "count" && !canEdit)} onClick={addLine}>
        {lineIndex !== null ? "تحديث السطر" : "إضافة سطر"}
      </button>
      {preview && <output>الكمية الأساسية <bdi>{preview}</bdi> {itemInfo?.unit}</output>}
      {quantityError && <div role="status">{quantityError}</div>}
      {unitRequest.state.status === "error" && <div role="status">{unitRequest.state.message} <button onClick={unitRequest.retry}>إعادة المحاولة</button></div>}
    </div>
    {kind === "count" && <p className="notice inventory-feedback">{EXACT_COUNT_NOTICE} يمنع الجرد المفتوح العمليات المخزنية المتعارضة في الموقع.</p>}
    {location && !sourceEligible && <p className="notice notice-error">{placeLabel(location)}. راجع الموقع قبل تسجيل سطور جديدة.</p>}
    {countEditing && <CountQuantities count={countEditing} itemLabel={itemLabel} unitLabel={unitLabel} actuals={actuals}
      edit={editActual} />}
    {lineList}
    <button disabled={
      kind === "count" ? !canCount || countNeedsReload || (!editing && !sourceEligible)
        : !canEdit || (!editing && !lines.length) || (kind === "adjustment" && !reason.trim())
    } onClick={() => void perform(save)}>
      {editing ? "حفظ التعديل" : kind === "count" ? "بدء الجرد وقفل الموقع" : "حفظ مسودة"}
    </button>
    {editing && <button onClick={clearEditor}>إغلاق تعديل المسودة</button>}
  </> : null;
}
