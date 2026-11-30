import type { CountSessionDetail, CountSessionSummary, DocumentDetail, DocumentSummary, OperationInput, OperationPage } from "../../../shared/inventory/operations";
import { AppError } from "../../shared/errors/app-error";

export const stockReadPermission = "read";

export interface StockOperationReader {
  getDocument(id: string): DocumentDetail | undefined;
  listDocuments(limit: number, offset: number): readonly DocumentSummary[];
  getCountSession(id: string): CountSessionDetail | undefined;
  listCountSessions(limit: number, offset: number): readonly CountSessionSummary[];
  pageDocuments(input: OperationInput<"listDocuments">): OperationPage<DocumentSummary>;
  pageCountSessions(input: OperationInput<"listCountSessions">): OperationPage<CountSessionSummary>;
}

export function createStockOperationReads(
  reader: StockOperationReader,
  authorize: (actor: string, action: string) => void,
  read: <T>(work: () => T) => T,
) {
  function page(limit: number, offset: number) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new AppError("INVALID_PAGINATION", "INVALID_PAGINATION");
    }
    return [limit, offset] as const;
  }
  return {
    getDocument(actor: string, id: string) {
      authorize(actor, stockReadPermission);
      return read(() => reader.getDocument(id));
    },
    listDocuments(actor: string, limit = 200, offset = 0) {
      authorize(actor, stockReadPermission);
      return reader.listDocuments(...page(limit, offset));
    },
    getCountSession(actor: string, id: string) {
      authorize(actor, stockReadPermission);
      return read(() => reader.getCountSession(id));
    },
    listCountSessions(actor: string, limit = 200, offset = 0) {
      authorize(actor, stockReadPermission);
      return reader.listCountSessions(...page(limit, offset));
    },
    pageDocuments(actor: string, input: OperationInput<"listDocuments">) {
      authorize(actor, stockReadPermission);
      return reader.pageDocuments(input);
    },
    pageCountSessions(actor: string, input: OperationInput<"listCountSessions">) {
      authorize(actor, stockReadPermission);
      return reader.pageCountSessions(input);
    },
  };
}
