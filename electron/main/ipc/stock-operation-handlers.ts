import type { z } from "zod";
import type { createInventory } from "@core/inventory/infrastructure/sqlite-inventory";
import { countBatchPermissions, postingPermission as commandPermission } from "@core/inventory/application/stock-posting-command";
import { stockReadPermission } from "@core/inventory/application/stock-operation-reads";
import { AppError } from "@core/shared/errors/app-error";
import type { StockOperationsApi } from "@shared/inventory/operations";
import { stockOperationErrors } from "@shared/inventory/operation-errors";
import { operationSchemas } from "@shared/inventory/operation-schemas";
import { IPC_CHANNELS } from "@shared/ipc/channels";
import { registerScope } from "./dispatch";

type Operations = ReturnType<typeof createInventory>["stockOperations"];
const kinds = { RECEIPT: "receipt", ISSUE: "issue", TRANSFER: "transfer" } as const;
const permissions = {
  listDocuments: [stockReadPermission], getDocument: [stockReadPermission],
  createDraft: [commandPermission.draft], updateDraft: [commandPermission.edit], cancelDraft: [commandPermission.cancel],
  postDocument: [commandPermission.post], reverseDocument: [commandPermission.reverse],
  listCountSessions: [stockReadPermission], getCountSession: [stockReadPermission],
  startCountSession: [commandPermission.count], updateCountActuals: countBatchPermissions,
  reviewCountSession: [commandPermission.review], saveCountActualsBatch: countBatchPermissions,
  postCountSession: [commandPermission.post, commandPermission.count],
  cancelCountSession: [commandPermission.cancel, commandPermission.count],
} satisfies Record<keyof StockOperationsApi, readonly string[]>;

export function registerStockOperationHandlers(
  operations: Operations,
  currentActor: (windowId: number) => string,
  authorize: (actor: string, permission: string) => void,
) {
  return registerScope(({ bind }) => {
    function register<K extends keyof StockOperationsApi>(
      method: K,
      schema: z.ZodType<Parameters<StockOperationsApi[K]>[0], z.ZodTypeDef, unknown>,
      run: (actor: string, input: Parameters<StockOperationsApi[K]>[0]) => Awaited<ReturnType<StockOperationsApi[K]>>,
    ) {
      bind(IPC_CHANNELS.inventory[method], schema, (input, windowId) => {
        try {
          const actor = currentActor(windowId);
          for (const permission of permissions[method]) authorize(actor, permission);
          return run(actor, input);
        } catch (error) {
          if (error instanceof AppError && Object.hasOwn(stockOperationErrors, error.code)) {
            throw new AppError(stockOperationErrors[error.code], error.code);
          }
          if (error instanceof Error && "code" in error && typeof error.code === "string" && /^SQLITE_(BUSY|LOCKED)/.test(error.code)) {
            throw new AppError(stockOperationErrors.DATABASE_BUSY, "DATABASE_BUSY");
          }
          throw error;
        }
      }, () => ({ code: "VALIDATION_ERROR", message: "بيانات الطلب غير صالحة" }));
    }

    const s = operationSchemas;
    register("listDocuments", s.listDocuments, (actor, input) => operations.pageDocuments(actor, input));
    register("getDocument", s.getDocument, (actor, { document }) => operations.getDocument(actor, document) ?? null);
    register("createDraft", s.createDraft, (actor, input) => ({ id: operations.execute(actor, input.type === "ADJUSTMENT"
      ? { op: "draft", kind: "adjustment", lines: input.lines, reason: input.reason }
      : { op: "draft", kind: kinds[input.type], lines: input.lines }, "document").id }));
    register("updateDraft", s.updateDraft, (actor, input) => ({ id: operations.execute(actor, { op: "edit", ...input }, "document").id }));
    register("cancelDraft", s.cancelDraft, (actor, input) => ({ id: operations.execute(actor, { op: "cancel", ...input }, "document").id }));
    register("postDocument", s.postDocument, (actor, input) => ({ id: operations.execute(actor, { op: "post", ...input }, "document").id }));
    register("reverseDocument", s.reverseDocument, (actor, input) => ({ id: operations.execute(actor, { op: "reverse", ...input }, "document").id }));
    register("listCountSessions", s.listCountSessions, (actor, input) => operations.pageCountSessions(actor, input));
    register("getCountSession", s.getCountSession, (actor, { session }) => operations.getCountSession(actor, session) ?? null);
    register("startCountSession", s.startCountSession, (actor, input) => ({ id: operations.execute(actor, { op: "count", ...input }, "count").id }));
    register("updateCountActuals", s.updateCountActuals, (actor, { session, version, location, actuals }) => ({
      id: operations.execute(actor, { op: "edit", document: session, version,
        expectedCountLocation: location, lines: actuals.map(line => ({ ...line, location })) }, "count").id,
    }));
    register("reviewCountSession", s.reviewCountSession, (actor, { session, version }) => ({
      id: operations.execute(actor, { op: "review", document: session, version }, "count").id,
    }));
    register("saveCountActualsBatch", s.saveCountActualsBatch, operations.saveCountActualsBatch);
    register("postCountSession", s.postCountSession, (actor, { session, version, command }) => {
      const result = operations.execute(actor, { op: "post", document: session, version, command }, "count");
      if (!result.countSessionId || !result.adjustmentDocumentId) throw new AppError("INVALID_COUNT_STATE", "INVALID_COUNT_STATE");
      return { id: result.id, countSessionId: result.countSessionId, adjustmentDocumentId: result.adjustmentDocumentId };
    });
    register("cancelCountSession", s.cancelCountSession, (actor, { session, version }) => ({
      id: operations.execute(actor, { op: "cancel", document: session, version }, "count").id,
    }));
  });
}
