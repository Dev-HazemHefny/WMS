import type { z } from "zod";
import type { operationSchemas } from "./operation-schemas";

export type StockDocumentType = "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";
export type StockDocumentStatus = "DRAFT" | "POSTED" | "CANCELLED" | "REVERSED";
export type CountStatus = "DRAFT" | "REVIEW" | "POSTED" | "CANCELLED";

export interface StockOperationEvent {
  actorId: string;
  at: string;
}

export interface DocumentSummary {
  id: string;
  type: StockDocumentType;
  status: StockDocumentStatus;
  version: number;
  isCompensation: boolean;
  originalDocumentId: string | null;
  compensationDocumentId: string | null;
  countSessionId: string | null;
}

export interface DocumentLineDetail {
  ordinal: number;
  item: string;
  itemInfo: StockItemInfo | null;
  location: string | null;
  destination: string | null;
  sourceLocationId: string | null;
  destinationLocationId: string | null;
  quantity: string;
  packaging: string | null;
  direction: "INCREASE" | "DECREASE" | null;
  enteredUnit: string | null;
  baseUnit: string | null;
  numerator: string | null;
  denominator: string | null;
  baseThousandths: string | null;
  snapshot: string | null;
}

export interface StockItemInfo {
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  sku: string;
}

export interface DocumentDetail extends DocumentSummary {
  lines: readonly DocumentLineDetail[];
  movements: readonly { item: string; location: string; deltaThousandths: string }[];
  reason: string | null;
  created: StockOperationEvent | null;
  posted: StockOperationEvent | null;
  cancelled: StockOperationEvent | null;
  reversed: StockOperationEvent | null;
}

export interface CountSessionSummary {
  id: string;
  status: CountStatus;
  version: number;
  location: string | null;
  adjustmentDocumentId: string | null;
  adjustmentStatus: StockDocumentStatus | null;
}

export interface CountLineDetail {
  item: string;
  itemInfo: StockItemInfo | null;
  expectedThousandths: string;
  actual: { quantity: string; packaging: string | null } | null;
  reviewedThousandths: string | null;
  reviewedSnapshot: string | null;
  reviewedUnitId: string | null;
  reviewedBaseUnitId: string | null;
  varianceThousandths: string | null;
}

export interface CountSessionDetail extends CountSessionSummary {
  warehouseId: string | null;
  adjustmentHasMovements: boolean | null;
  lines: readonly CountLineDetail[];
  started: StockOperationEvent | null;
  reviewed: StockOperationEvent | null;
  posted: StockOperationEvent | null;
  cancelled: StockOperationEvent | null;
}

export type OperationInput<K extends keyof typeof operationSchemas> = z.input<typeof operationSchemas[K]>;
export interface OperationPage<T> { items: readonly T[]; nextCursor: string | null }
export interface OperationId { id: string }
export type CountActualChange = OperationInput<"saveCountActualsBatch">["changes"][number];
export interface CountPostResult extends OperationId { countSessionId: string; adjustmentDocumentId: string }

type OperationResults = {
  listDocuments: OperationPage<DocumentSummary>;
  getDocument: DocumentDetail | null;
  createDraft: OperationId;
  updateDraft: OperationId;
  cancelDraft: OperationId;
  postDocument: OperationId;
  reverseDocument: OperationId;
  listCountSessions: OperationPage<CountSessionSummary>;
  getCountSession: CountSessionDetail | null;
  startCountSession: OperationId;
  updateCountActuals: OperationId;
  saveCountActualsBatch: OperationId & { version: number };
  reviewCountSession: OperationId;
  postCountSession: CountPostResult;
  cancelCountSession: OperationId;
};

export type StockOperationsApi = { [K in keyof OperationResults]: (input: OperationInput<K>) => Promise<OperationResults[K]> };
