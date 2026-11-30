import type { StockBalanceRequest, StockItemRequest } from "./query-contracts";
import type { StockDocumentType, StockOperationEvent } from "../../../shared/inventory/operations";

export interface MovementQuery extends StockItemRequest {
  locationId?: string;
  beforeMovementId?: bigint;
  limit: number;
  includeDocument?: boolean;
}

export interface InventoryLedgerReader {
  listMovements(query: MovementQuery): readonly (StockBalanceRequest & {
    movementId: bigint;
    documentId: string;
    delta: bigint;
    documentType?: StockDocumentType | null;
    posted?: StockOperationEvent | null;
  })[];
  verifyBalance(identity: StockBalanceRequest): { onHand: bigint | null; ledger: bigint | null } | null;
}
