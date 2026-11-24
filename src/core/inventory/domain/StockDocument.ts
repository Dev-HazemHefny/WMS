import { AppError } from "../../shared/errors/app-error";

export type StockDocumentType = "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";
export type StockDocumentStatus = "DRAFT" | "POSTED" | "CANCELLED" | "REVERSED";

export interface StockDocumentLine {
  readonly item: string;
  readonly location: string;
  readonly destination?: string;
  readonly quantity: string;
  readonly packaging?: string;
  readonly adjustment?: "INCREASE" | "DECREASE";
}

export interface StockDocument {
  readonly id: string;
  readonly type: StockDocumentType;
  readonly status: StockDocumentStatus;
  readonly version: number;
  readonly lines: readonly StockDocumentLine[];
}

type DocumentAction = "edit" | "cancel" | "post" | "reverse";

export const StockDocumentLifecycle = {
  transition(status: StockDocumentStatus, action: DocumentAction): StockDocumentStatus {
    if (action === "reverse") {
      if (status === "POSTED") return "REVERSED";
      throw new AppError("INVALID_REVERSAL", "INVALID_REVERSAL");
    }
    if (status !== "DRAFT") throw new AppError("INVALID_STATE", "INVALID_STATE");
    if (action === "post") return "POSTED";
    if (action === "cancel") return "CANCELLED";
    return "DRAFT";
  },

  assertNonEmpty(lines: readonly StockDocumentLine[]): void {
    if (lines.length === 0) throw new AppError("EMPTY_DOCUMENT", "EMPTY_DOCUMENT");
  },
};

export function assertStockLineDestination(
  type: StockDocumentType,
  { location, destination }: Pick<StockDocumentLine, "location" | "destination">,
): void {
  const valid = type === "TRANSFER" ? destination && destination !== location : !destination;
  if (!valid) throw new AppError("INVALID_DESTINATION", "INVALID_DESTINATION");
}
