import type { StockBalanceDelta, StockMovement } from "../domain/StockMovementPlan";
import type { StockDocumentLine } from "../domain/StockDocument";
import type { ReplayablePostingCommand, StockOperationKind } from "./stock-posting-command";

export type StoredStockDocumentType = StockOperationKind;
export type StoredDocumentState = "draft" | "review" | "posted" | "cancelled" | "reversed";

export interface StoredDocument {
  id: string;
  kind: StoredStockDocumentType | "count" | "reversal";
  state: StoredDocumentState;
  version: number;
  lines: readonly StockDocumentLine[];
  location: string | null;
}

export interface StockPostingRepository {
  findDocument(id: string): StoredDocument | undefined;
  findCountHeader(id: string): Pick<StoredDocument, "id" | "state" | "version" | "location"> | undefined;
  saveCountActuals(id: string, lines: readonly StockDocumentLine[], removals: readonly string[]): void;
  findReceipt(command: ReplayablePostingCommand): { document: string; matches: boolean } | undefined;
  createDocument(document: { id: string; kind: StoredStockDocumentType; lines: readonly StockDocumentLine[] }): void;
  createCompensation(id: string, original: string): void;
  adjustmentReason(id: string): string | undefined;
  saveAdjustmentReason(actor: string, id: string, reason: string): void;
  updateDraft(id: string, state: StoredDocumentState, lines?: readonly StockDocumentLine[]): void;
  hasCompensation(id: string): boolean;
  movementsForCompensation(id: string): readonly (StockBalanceDelta & Pick<StockMovement, "line" | "snapshot">)[];
  balanceDeltas(id: string): Iterable<StockBalanceDelta>;
  insertMovement(id: string, movement: StockMovement, preserveConversion: boolean): void;
  readBalance(itemId: string, locationId: string): bigint;
  writeBalance(itemId: string, locationId: string, quantity: bigint): void;
  markPosted(id: string): void;
  saveReceipt(command: ReplayablePostingCommand, document: string): void;
  audit(actor: string, action: string, id: string): void;
  isLockedByAnotherCount(owner: string | undefined, location: string): boolean;
  findCountLocation(id: string): string | undefined;
  openCount(id: string, location: string): void;
  prepareCountPosting(id: string, lines: readonly StockDocumentLine[]): void;
  completeCount(id: string): void;
  releaseCountLock(id: string): void;
  snapshotExpected(id: string, location: string): void;
  expectedCounts(id: string): ReadonlyMap<string, bigint>;
  countBalancesMatch(id: string, location: string): boolean;
  reviewedCounts(id: string): ReadonlyMap<string, { base: bigint; snapshot: string }>;
  saveReviewedCount(id: string, item: string, base: bigint, snapshot: string): void;
}

export interface StockPostingTransaction {
  immediate<T>(work: () => T): T;
}
