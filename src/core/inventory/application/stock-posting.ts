import type { StockCatalog } from "../../catalog/public";
import { AppError } from "../../shared/errors/app-error";
import type { LocationOperation, WarehouseLocationPolicy } from "../../warehouses/public";
import { COUNT_ACTUALS_BATCH_LIMIT, type CountActualChange } from "../../../shared/inventory/stock-input";
import { formatScaledQuantity } from "../../../shared/catalog/quantity";
import {
  assertStockLineDestination,
  StockDocumentLifecycle,
  type StockDocument,
  type StockDocumentLine,
  type StockDocumentStatus,
} from "../domain/StockDocument";
import { StockIdentity } from "../domain/StockIdentity";
import {
  aggregateStockMovements,
  planCompensation,
  planStockLine,
  projectStockBalance,
  type StockMovement,
  type StockMovementPlan,
} from "../domain/StockMovementPlan";
import type { StockPostingRepository, StockPostingTransaction, StoredDocument, StoredStockDocumentType } from "./stock-posting-ports";
import { countBatchPermissions, postingPermission, type PostingCommand, type ReplayablePostingCommand } from "./stock-posting-command";

export type { PostingCommand } from "./stock-posting-command";
export type PostingResult = { id: string; countSessionId?: string; adjustmentDocumentId?: string };
type PostingTarget = "document" | "count";
type NewDraftCommand = Extract<PostingCommand, { op: "draft" | "count" }>;
type DraftChange = Extract<PostingCommand, { op: "edit" | "cancel" | "review" }>;

const documentTypes = { receipt: "RECEIPT", issue: "ISSUE", transfer: "TRANSFER", adjustment: "ADJUSTMENT" } as const;
const documentStatuses = { draft: "DRAFT", posted: "POSTED", cancelled: "CANCELLED", reversed: "REVERSED" } as const;

function fail(code: string): never {
  throw new AppError(code, code);
}

function adjustmentReason(value: string | undefined) {
  const reason = value?.trim();
  if (!reason) fail("ADJUSTMENT_REASON_REQUIRED");
  return reason;
}

function asStockDocument(
  document: StoredDocument,
  kind: StoredStockDocumentType,
  status: StockDocumentStatus,
): StockDocument {
  return { id: document.id, type: documentTypes[kind], status, version: document.version, lines: document.lines };
}

export function createStockPostingService(deps: {
  repository: StockPostingRepository;
  transaction: StockPostingTransaction;
  authorize: (actor: string, action: string) => void;
  catalog: Pick<StockCatalog, "resolveStockItem">;
  warehouses: Pick<WarehouseLocationPolicy, "assertLocationUsable" | "resolveLocation" | "countLocationIds" | "forStockTransaction">;
  newDocumentId: () => string;
}) {
  const { repository, transaction, authorize, catalog, warehouses, newDocumentId } = deps;

  type LocationContext = ReturnType<typeof warehouses.assertLocationUsable>;
  type ValidateLocation = (id: string, operation: LocationOperation) => LocationContext;
  function transactionLocations(): ValidateLocation {
    const policy = warehouses.forStockTransaction?.() ?? warehouses;
    const validated = new Map<LocationOperation, Map<string, LocationContext>>();
    return (id, operation) => {
      let locations = validated.get(operation);
      if (!locations) {
        locations = new Map();
        validated.set(operation, locations);
      }
      if (!locations.has(id)) locations.set(id, policy.assertLocationUsable(id, operation));
      return locations.get(id);
    };
  }

  function identity(item: string, locationId: string, context: LocationContext): StockIdentity {
    const { location, warehouse } = context ?? warehouses.resolveLocation(locationId);
    return StockIdentity.create(item, location, warehouse);
  }

  function validateLocations(validate: ValidateLocation, kind: Exclude<LocationOperation, "reversal">, lines: readonly StockDocumentLine[], countedLocation?: string) {
    return lines.map(line => {
      if (kind === "count" && line.location !== countedLocation) fail("INVALID_COUNT_LINE");
      const source = validate(line.location, kind);
      if (kind === "count") {
        if (line.destination) fail("INVALID_DESTINATION");
        if (line.adjustment !== undefined) fail("INVALID_COUNT_LINE");
      } else {
        assertStockLineDestination(documentTypes[kind], line);
      }
      const destination = line.destination ? validate(line.destination, kind) : undefined;
      return { source, destination };
    });
  }

  function countLocation(document: Pick<StoredDocument, "id" | "location">): string {
    const location = document.location;
    if (!location || repository.findCountLocation(document.id) !== location) fail("INVALID_COUNT_STATE");
    warehouses.countLocationIds(location);
    return location;
  }

  function ordinaryPlan(validate: ValidateLocation, doc: StockDocument, kind: StoredStockDocumentType): StockMovementPlan {
    const locations = validateLocations(validate, kind, doc.lines);
    function* movements() {
      for (const [index, line] of doc.lines.entries()) {
        const resolved = catalog.resolveStockItem(line, false);
        const { source, destination } = locations[index];
        yield* planStockLine(doc.type, index, {
          ...resolved,
          source: identity(line.item, line.location, source),
          destination: line.destination ? identity(line.item, line.destination, destination) : undefined,
          adjustment: line.adjustment,
        });
      }
    }
    return { kind: "STOCK_DOCUMENT", movements: movements() };
  }

  function countPlan(validate: ValidateLocation, doc: StoredDocument) {
    if (doc.state !== "review") fail("INVALID_STATE");
    const location = countLocation(doc);
    const expected = repository.expectedCounts(doc.id);
    const actuals = resolveActuals(validate, location, doc.lines, expected);
    const reviewed = repository.reviewedCounts(doc.id);
    if (reviewed.size !== actuals.size) fail("COUNT_REVIEW_CHANGED");
    if (!repository.countBalancesMatch(doc.id, location)) fail("COUNT_BALANCE_CHANGED");
    const lines: StockDocumentLine[] = [];
    for (const [item, { base, snapshot }] of actuals) {
      const saved = reviewed.get(item);
      if (!saved || saved.snapshot !== snapshot || saved.base !== base) fail("COUNT_REVIEW_CHANGED");
      const variance = saved.base - (expected.get(item) ?? 0n);
      if (variance !== 0n) lines.push({
        item, location,
        quantity: formatScaledQuantity(variance > 0n ? variance : -variance),
        adjustment: variance > 0n ? "INCREASE" : "DECREASE",
      });
    }
    return lines;
  }

  function compensationPlan(validate: ValidateLocation, doc: StoredDocument): StockMovementPlan {
    if (doc.kind === "reversal" || doc.state === "review") fail("INVALID_REVERSAL");
    StockDocumentLifecycle.transition(documentStatuses[doc.state], "reverse");
    if (repository.hasCompensation(doc.id)) fail("INVALID_REVERSAL");
    // Historical zero-variance counts are reversible, with the same location checks.
    if (doc.kind === "count" && doc.location) {
      validate(doc.location, "reversal");
      if (repository.isLockedByAnotherCount(undefined, doc.location)) fail("LOCATION_LOCKED");
    }
    for (const line of doc.lines) {
      validate(line.location, "reversal");
      if (line.destination) validate(line.destination, "reversal");
    }
    function* originalMovements(): Iterable<StockMovement> {
      for (const move of repository.movementsForCompensation(doc.id)) {
        const context = validate(move.locationId, "reversal");
        yield { ...move, identity: identity(move.itemId, move.locationId, context) };
      }
    }
    return planCompensation(doc.id, originalMovements());
  }

  function persistPosting(
    actor: string,
    command: ReplayablePostingCommand,
    doc: StoredDocument,
    plan: StockMovementPlan,
    countLines?: readonly StockDocumentLine[],
  ): PostingResult {
    let id = doc.id;
    if (plan.kind === "COMPENSATION") {
      id = newDocumentId();
      repository.createCompensation(id, plan.originalDocumentId);
    }
    if (countLines) repository.prepareCountPosting(id, countLines);
    for (const movement of plan.movements) {
      if (repository.isLockedByAnotherCount(countLines ? doc.id : undefined, movement.identity.locationId)) fail("LOCATION_LOCKED");
      repository.insertMovement(id, movement, plan.kind === "COMPENSATION");
    }
    for (const { itemId, locationId, delta } of aggregateStockMovements(repository.balanceDeltas(id))) {
      const next = projectStockBalance(repository.readBalance(itemId, locationId), delta);
      repository.writeBalance(itemId, locationId, next);
    }
    repository.markPosted(id);
    if (countLines) {
      repository.completeCount(doc.id);
      repository.releaseCountLock(doc.id);
    }
    repository.saveReceipt(command, id);
    repository.audit(actor, command.op, id);
    return countLines ? { id, countSessionId: doc.id, adjustmentDocumentId: id } : { id };
  }

  function resolveActuals(validate: ValidateLocation, location: string, lines: readonly StockDocumentLine[], expected?: ReadonlyMap<string, bigint>) {
    validateLocations(validate, "count", lines, location);
    const actuals = new Map<string, ReturnType<typeof catalog.resolveStockItem>>();
    for (const line of lines) {
      if (actuals.has(line.item)) fail("INVALID_COUNT_LINE");
      actuals.set(line.item, catalog.resolveStockItem(line, true));
    }
    if (expected) {
      for (const item of expected.keys()) {
        if (!actuals.has(item)) fail("INCOMPLETE_COUNT");
      }
    }
    return actuals;
  }

  function validateAdjustmentLines(validate: ValidateLocation, lines: readonly StockDocumentLine[]) {
    validateLocations(validate, "adjustment", lines);
    for (const line of lines) {
      if (line.adjustment !== "INCREASE" && line.adjustment !== "DECREASE") fail("INVALID_MOVEMENT");
      catalog.resolveStockItem(line, false);
    }
  }

  function validateNamedDraftLines(lines: readonly StockDocumentLine[]) {
    for (const line of lines) {
      if (line.adjustment !== undefined) fail("INVALID_MOVEMENT");
      catalog.resolveStockItem(line, false);
    }
  }

  function createDraft(actor: string, command: NewDraftCommand, validate: ValidateLocation, named: boolean): PostingResult {
    const id = newDocumentId();
    if (command.op === "draft") {
      const reason = command.kind === "adjustment" ? adjustmentReason(command.reason) : undefined;
      if (reason !== undefined) validateAdjustmentLines(validate, command.lines);
      else {
        StockDocumentLifecycle.assertNonEmpty(command.lines);
        validateLocations(validate, command.kind, command.lines);
        if (named) validateNamedDraftLines(command.lines);
      }
      repository.createDocument({ id, kind: command.kind, lines: command.lines });
      if (reason !== undefined) repository.saveAdjustmentReason(actor, id, reason);
    } else {
      warehouses.countLocationIds(command.location);
      if (repository.isLockedByAnotherCount(undefined, command.location)) fail("LOCATION_LOCKED");
      repository.openCount(id, command.location);
      repository.snapshotExpected(id, command.location);
      for (const item of repository.expectedCounts(id).keys()) {
        catalog.resolveStockItem({ item, location: command.location, quantity: "0" }, true);
      }
    }
    repository.audit(actor, command.op, id);
    return { id };
  }

  function finishPosting(actor: string, command: ReplayablePostingCommand, doc: StoredDocument, validate: ValidateLocation): PostingResult {
    const saved = repository.findReceipt(command);
    if (saved) {
      if (!saved.matches) fail("COMMAND_CONFLICT");
      return doc.kind === "count" && command.op === "post"
        ? { id: saved.document, countSessionId: doc.id, adjustmentDocumentId: saved.document }
        : { id: saved.document };
    }
    if (command.op === "reverse") return persistPosting(actor, command, doc, compensationPlan(validate, doc));
    if (doc.version !== command.version) fail("VERSION_CONFLICT");
    if (doc.kind === "count") {
      const lines = countPlan(validate, doc);
      const adjustment: StockDocument = { id: doc.id, type: "ADJUSTMENT", status: "DRAFT", version: doc.version, lines };
      return persistPosting(actor, command, doc, ordinaryPlan(validate, adjustment, "adjustment"), lines);
    }
    if (doc.kind === "reversal" || doc.state === "review") fail("INVALID_STATE");
    const status = documentStatuses[doc.state];
    StockDocumentLifecycle.transition(status, "post");
    const stockDocument = asStockDocument(doc, doc.kind, status);
    StockDocumentLifecycle.assertNonEmpty(stockDocument.lines);
    if (doc.kind === "adjustment") adjustmentReason(repository.adjustmentReason(doc.id));
    return persistPosting(actor, command, doc, ordinaryPlan(validate, stockDocument, doc.kind));
  }

  function changeDraft(actor: string, command: DraftChange, doc: StoredDocument, validate: ValidateLocation, named: boolean): PostingResult {
    if (doc.version !== command.version) fail("VERSION_CONFLICT");
    if (doc.kind === "count") {
      if (doc.state !== "draft" && !(command.op === "cancel" && doc.state === "review")) fail("INVALID_STATE");
    } else {
      if (command.op === "review" || doc.kind === "reversal" || doc.state === "review") fail("INVALID_STATE");
      StockDocumentLifecycle.transition(documentStatuses[doc.state], command.op);
    }
    if (command.op === "review") {
      const actuals = resolveActuals(validate, countLocation(doc), doc.lines, repository.expectedCounts(doc.id));
      for (const [item, { base, snapshot }] of actuals) repository.saveReviewedCount(doc.id, item, base, snapshot);
    }
    if (command.op === "edit") {
      if (doc.kind === "count") {
        const location = countLocation(doc);
        if (command.expectedCountLocation !== undefined && command.expectedCountLocation !== location) fail("INVALID_COUNT_LINE");
        resolveActuals(validate, location, command.lines);
      } else if (doc.kind === "adjustment") {
        if (command.reason !== undefined) {
          repository.saveAdjustmentReason(actor, doc.id, adjustmentReason(command.reason));
        }
        validateAdjustmentLines(validate, command.lines);
      } else {
        if (named && command.reason !== undefined) fail("INVALID_MOVEMENT");
        StockDocumentLifecycle.assertNonEmpty(command.lines);
        validateLocations(validate, doc.kind, command.lines);
        if (named) validateNamedDraftLines(command.lines);
      }
    }
    const state = command.op === "review" ? "review" : command.op === "cancel" ? "cancelled" : "draft";
    repository.updateDraft(doc.id, state, command.op === "edit" ? command.lines : undefined);
    if (command.op === "cancel") repository.releaseCountLock(doc.id);
    repository.audit(actor, command.op, doc.id);
    return { id: doc.id };
  }

  function execute(actor: string, command: PostingCommand, target?: PostingTarget): PostingResult {
    authorize(actor, postingPermission[command.op]);
    const validate = transactionLocations();
    if (command.op === "draft" || command.op === "count") return createDraft(actor, command, validate, target !== undefined);

    const doc = repository.findDocument(command.document) ?? fail("DOCUMENT_NOT_FOUND");
    const isCount = doc.kind === "count";
    if (isCount) authorize(actor, postingPermission.count);
    if ((target === "count" && !isCount) ||
        (target === "document" && isCount && (command.op !== "reverse" || doc.state !== "posted"))) {
      fail("DOCUMENT_NOT_FOUND");
    }
    if (command.op === "post" || command.op === "reverse") return finishPosting(actor, command, doc, validate);
    return changeDraft(actor, command, doc, validate, target !== undefined);
  }

  return {
    execute: (actor: string, command: PostingCommand, target?: PostingTarget) =>
      transaction.immediate(() => execute(actor, command, target)),
    saveCountActualsBatch: (actor: string, { session, version, changes }: { session: string; version: number; changes: readonly CountActualChange[] }) =>
      transaction.immediate(() => {
        for (const permission of countBatchPermissions) authorize(actor, permission);
        const doc = repository.findCountHeader(session) ?? fail("DOCUMENT_NOT_FOUND");
        if (doc.version !== version) fail("VERSION_CONFLICT");
        if (doc.state !== "draft") fail("INVALID_STATE");
        const location = countLocation(doc);
        if (!changes.length || changes.length > COUNT_ACTUALS_BATCH_LIMIT) fail("INVALID_COUNT_LINE");
        const seen = new Set<string>();
        const lines: StockDocumentLine[] = [];
        const removals: string[] = [];
        for (const change of changes) {
          if (seen.has(change.item)) fail("INVALID_COUNT_LINE");
          seen.add(change.item);
          if ("remove" in change) removals.push(change.item);
          else lines.push({ item: change.item, quantity: change.quantity, ...(change.packaging ? { packaging: change.packaging } : {}), location });
        }
        resolveActuals(transactionLocations(), location, lines);
        repository.saveCountActuals(session, lines, removals);
        repository.updateDraft(session, "draft");
        repository.audit(actor, "edit", session);
        return { id: session, version: version + 1 };
      }),
  };
}
