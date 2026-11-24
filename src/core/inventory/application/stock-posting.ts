import type { StockCatalog } from "../../catalog/public";
import { AppError } from "../../shared/errors/app-error";
import type { LocationOperation, WarehouseLocationPolicy } from "../../warehouses/public";
import type { StockCommand, StockLine } from "../../../shared/ipc/stock";
import {
  assertStockLineDestination,
  StockDocumentLifecycle,
  type StockDocument,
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

const permissions = {
  draft: "draft", edit: "draft", cancel: "draft", count: "count", review: "count", post: "post", reverse: "reverse",
} as const;

type PostingCommand = Extract<StockCommand, { op: keyof typeof permissions }>;
export function isStockPostingCommand(command: StockCommand): command is PostingCommand {
  return Object.prototype.hasOwnProperty.call(permissions, command.op);
}

const documentTypes = { receipt: "RECEIPT", issue: "ISSUE", transfer: "TRANSFER" } as const;
const documentStatuses = { draft: "DRAFT", posted: "POSTED", cancelled: "CANCELLED" } as const;

function fail(code: string): never {
  throw new AppError(code, code);
}

function asStockDocument(
  document: StoredDocument,
  kind: StoredStockDocumentType,
  status: StockDocumentStatus,
): StockDocument {
  return { id: document.id, type: documentTypes[kind], status, version: document.version, lines: JSON.parse(document.lines) };
}

export function createStockPostingService(deps: {
  repository: StockPostingRepository;
  transaction: StockPostingTransaction;
  authorize: (actor: string, action: string) => void;
  catalog: Pick<StockCatalog, "resolveStockItem">;
  warehouses: Pick<WarehouseLocationPolicy, "assertLocationUsable" | "resolveLocation" | "countLocationIds">;
  newDocumentId: () => string;
}) {
  const { repository, transaction, authorize, catalog, warehouses, newDocumentId } = deps;

  type LocationContext = ReturnType<typeof warehouses.assertLocationUsable>;
  function identity(item: string, locationId: string, context: LocationContext): StockIdentity {
    const { location, warehouse } = context ?? warehouses.resolveLocation(locationId);
    return StockIdentity.create(item, location, warehouse);
  }

  function validateLocations(kind: Exclude<LocationOperation, "reversal">, lines: readonly StockLine[], countedLocation?: string) {
    return lines.map(line => {
      if (kind === "count" && line.location !== countedLocation) fail("INVALID_COUNT_LINE");
      const source = warehouses.assertLocationUsable(line.location, kind);
      if (kind === "count") {
        if (line.destination) fail("INVALID_DESTINATION");
      } else {
        assertStockLineDestination(documentTypes[kind], line);
      }
      const destination = line.destination ? warehouses.assertLocationUsable(line.destination, kind) : undefined;
      return { source, destination };
    });
  }

  function countLocation(document: string): string {
    const location = repository.findCountLocation(document) ?? fail("INVALID_COUNT_STATE");
    warehouses.countLocationIds(location);
    return location;
  }

  function ordinaryPlan(doc: StockDocument, kind: StoredStockDocumentType): StockMovementPlan {
    const locations = validateLocations(kind, doc.lines);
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

  function countPlan(doc: StoredDocument): StockMovementPlan {
    if (doc.state !== "review") fail("INVALID_STATE");
    const lines: StockLine[] = JSON.parse(doc.lines);
    const locations = validateLocations("count", lines, countLocation(doc.id));
    function* movements() {
      for (const [index, line] of lines.entries()) {
        const { base, snapshot } = catalog.resolveStockItem(line, true);
        if (repository.findCountSnapshot(doc.id, line.item) !== snapshot) fail("COUNT_REVIEW_CHANGED");
        yield {
          line: index,
          identity: identity(line.item, line.location, locations[index].source),
          delta: base - repository.readBalance(line.item, line.location),
          snapshot,
        };
      }
    }
    return { kind: "COUNT", movements: movements() };
  }

  function compensationPlan(doc: StoredDocument): StockMovementPlan {
    if (doc.kind === "reversal" || doc.state === "review") fail("INVALID_REVERSAL");
    StockDocumentLifecycle.transition(documentStatuses[doc.state], "reverse");
    if (repository.hasCompensation(doc.id)) fail("INVALID_REVERSAL");
    // Include count lines whose zero variance produced no movement.
    for (const line of JSON.parse(doc.lines) as StockLine[]) {
      warehouses.assertLocationUsable(line.location, "reversal");
      if (line.destination) warehouses.assertLocationUsable(line.destination, "reversal");
    }
    function* originalMovements(): Iterable<StockMovement> {
      for (const move of repository.movementsForCompensation(doc.id)) {
        const context = warehouses.assertLocationUsable(move.locationId, "reversal");
        yield { ...move, identity: identity(move.itemId, move.locationId, context) };
      }
    }
    return planCompensation(doc.id, originalMovements());
  }

  function persistPosting(
    actor: string,
    command: Extract<PostingCommand, { op: "post" | "reverse" }>,
    fingerprint: string,
    doc: StoredDocument,
    plan: StockMovementPlan,
  ): { id: string } {
    let id = doc.id;
    if (plan.kind === "COMPENSATION") {
      id = newDocumentId();
      repository.createDocument({ id, kind: "reversal", lines: doc.lines }, plan.originalDocumentId);
    }
    for (const movement of plan.movements) {
      if (repository.isLockedByAnotherCount(id, movement.identity.locationId)) fail("LOCATION_LOCKED");
      if (movement.delta !== 0n) repository.insertMovement(id, movement);
    }
    for (const { itemId, locationId, delta } of aggregateStockMovements(repository.balanceDeltas(id))) {
      const next = projectStockBalance(repository.readBalance(itemId, locationId), delta);
      repository.writeBalance(itemId, locationId, next);
    }
    repository.markPosted(id);
    repository.releaseCountLock(id);
    repository.saveReceipt(command.command, { document: id, fingerprint });
    repository.audit(actor, command.op, id);
    return { id };
  }

  function reviewCount(doc: StoredDocument) {
    const lines: StockLine[] = JSON.parse(doc.lines);
    const location = countLocation(doc.id);
    validateLocations("count", lines, location);
    const counted = new Set<string>();
    for (const line of lines) {
      if (counted.has(line.item)) fail("INVALID_COUNT_LINE");
      const { base, snapshot } = catalog.resolveStockItem(line, true);
      repository.saveReviewedCount(doc.id, line.item, base, snapshot);
      counted.add(line.item);
    }
    for (const item of repository.expectedItems(doc.id)) {
      if (!counted.has(item)) fail("INCOMPLETE_COUNT");
    }
  }

  function execute(actor: string, command: PostingCommand): { id: string } {
    authorize(actor, permissions[command.op]);
    if (command.op === "draft" || command.op === "count") {
      const id = newDocumentId();
      if (command.op === "draft") {
        StockDocumentLifecycle.assertNonEmpty(command.lines);
        validateLocations(command.kind, command.lines);
        repository.createDocument({ id, kind: command.kind, lines: JSON.stringify(command.lines) });
      } else {
        warehouses.countLocationIds(command.location);
        repository.createDocument({ id, kind: "count", lines: "[]" });
        repository.openCount(id, command.location);
        repository.snapshotExpected(id, command.location);
      }
      repository.audit(actor, command.op, id);
      return { id };
    }

    const doc = repository.findDocument(command.document) ?? fail("DOCUMENT_NOT_FOUND");
    const isCount = doc.kind === "count";
    if (isCount) authorize(actor, "count");

    if (command.op === "post" || command.op === "reverse") {
      const fingerprint = JSON.stringify(command);
      const saved = repository.findReceipt(command.command);
      if (saved) {
        if (saved.fingerprint !== fingerprint) fail("COMMAND_CONFLICT");
        return { id: saved.document };
      }
      if (command.op === "reverse") return persistPosting(actor, command, fingerprint, doc, compensationPlan(doc));
      if (doc.version !== command.version) fail("VERSION_CONFLICT");
      if (doc.kind === "count") return persistPosting(actor, command, fingerprint, doc, countPlan(doc));
      if (doc.kind === "reversal" || doc.state === "review") fail("INVALID_STATE");
      const status = documentStatuses[doc.state];
      StockDocumentLifecycle.transition(status, "post");
      const stockDocument = asStockDocument(doc, doc.kind, status);
      StockDocumentLifecycle.assertNonEmpty(stockDocument.lines);
      return persistPosting(actor, command, fingerprint, doc, ordinaryPlan(stockDocument, doc.kind));
    }

    if (doc.version !== command.version) fail("VERSION_CONFLICT");
    if (isCount) {
      if (doc.state !== "draft" && !(command.op === "cancel" && doc.state === "review")) fail("INVALID_STATE");
    } else {
      if (command.op === "review" || doc.kind === "reversal" || doc.state === "review") fail("INVALID_STATE");
      StockDocumentLifecycle.transition(documentStatuses[doc.state], command.op);
    }
    if (command.op === "review") reviewCount(doc);
    if (command.op === "edit") {
      if (!isCount) StockDocumentLifecycle.assertNonEmpty(command.lines);
      if (doc.kind === "reversal") fail("INVALID_STATE");
      validateLocations(doc.kind, command.lines, isCount ? countLocation(doc.id) : undefined);
    }
    const state = command.op === "review" ? "review" : command.op === "cancel" ? "cancelled" : "draft";
    repository.updateDraft(doc.id, state, command.op === "edit" ? JSON.stringify(command.lines) : doc.lines);
    if (command.op === "cancel") repository.releaseCountLock(doc.id);
    repository.audit(actor, command.op, doc.id);
    return { id: doc.id };
  }

  return (actor: string, command: PostingCommand) => transaction.immediate(() => execute(actor, command));
}
