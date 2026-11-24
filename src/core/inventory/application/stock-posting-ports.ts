import type { StockBalanceDelta, StockMovement } from "../domain/StockMovementPlan";

export type StoredStockDocumentType = "receipt" | "issue" | "transfer";
export type StoredDocumentState = "draft" | "review" | "posted" | "cancelled";

export interface StoredDocument {
  id: string;
  kind: StoredStockDocumentType | "count" | "reversal";
  state: StoredDocumentState;
  version: number;
  lines: string;
}

interface CommandReceipt {
  document: string;
  fingerprint: string;
}

export interface StockPostingRepository {
  findDocument(id: string): StoredDocument | undefined;
  findReceipt(command: string): CommandReceipt | undefined;
  createDocument(document: Pick<StoredDocument, "id" | "kind" | "lines">, original?: string): void;
  updateDraft(id: string, state: StoredDocumentState, lines: string): void;
  hasCompensation(id: string): boolean;
  movementsForCompensation(id: string): readonly (StockBalanceDelta & Pick<StockMovement, "line" | "snapshot">)[];
  balanceDeltas(id: string): Iterable<StockBalanceDelta>;
  insertMovement(id: string, movement: StockMovement): void;
  readBalance(itemId: string, locationId: string): bigint;
  writeBalance(itemId: string, locationId: string, quantity: bigint): void;
  markPosted(id: string): void;
  saveReceipt(command: string, receipt: CommandReceipt): void;
  audit(actor: string, action: string, id: string): void;
  isLockedByAnotherCount(id: string, location: string): boolean;
  findCountLocation(id: string): string | undefined;
  openCount(id: string, location: string): void;
  releaseCountLock(id: string): void;
  snapshotExpected(id: string, location: string): void;
  expectedItems(id: string): readonly string[];
  findCountSnapshot(id: string, item: string): string | undefined;
  saveReviewedCount(id: string, item: string, base: bigint, snapshot: string): void;
}

export interface StockPostingTransaction {
  immediate<T>(work: () => T): T;
}
