import type { StockLineInput } from "../../shared/inventory/stock-input";

export interface StockItemDirectory {
  /** Resolves a simple product or variant even when it is inactive. */
  findStockItem(itemId: string): { baseUnitId: string } | null;
}

export interface StockCatalog {
  resolveStockItem(
    line: StockLineInput,
    allowZero: boolean,
  ): { base: bigint; snapshot: string };
  resolveBarcode(code: string): { item: string; packaging: string | null };
}

/** Supplied by Inventory on the same connection as the Catalog unit of work. */
export interface CatalogCountUsage {
  hasActiveCountUsage(kind: "product" | "variant" | "unit" | "packaging", id: string): boolean;
}
