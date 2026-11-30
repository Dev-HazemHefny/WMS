/** Entered stock line before Catalog conversion or location resolution. */
export interface StockLineInput {
  readonly item: string;
  readonly location: string;
  readonly destination?: string;
  readonly quantity: string;
  readonly packaging?: string;
  readonly adjustment?: "INCREASE" | "DECREASE";
}

export type CountActualChange =
  | Pick<StockLineInput, "item" | "quantity" | "packaging">
  | { readonly item: string; readonly remove: true };

export const COUNT_ACTUALS_BATCH_LIMIT = 250;
