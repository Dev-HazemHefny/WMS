import { createContext, useContext } from "react";
import { useKeyedRequest, useRequestError } from "../shared/hooks/use-keyed-request";
import { failureCode } from "../warehouses/model";

export type AccessError = "AUTH_REQUIRED" | "FORBIDDEN";

export const InventoryAccessContext = createContext<(code: AccessError) => void>(() => {});

function requestError(error: unknown) {
  const code = failureCode(error);
  if (code === "STOCK_ITEM_NOT_FOUND" || (error instanceof Error && error.message === "صنف المخزون غير موجود")) {
    return "صنف المخزون غير موجود.";
  }
  if (code === "VALIDATION_ERROR") return "بيانات الطلب غير صالحة. راجع عوامل التصفية.";
  return "تعذّر تحميل بيانات المخزون. حاول مرة أخرى.";
}

type RequestState<T> =
  | { status: "loading" }
  | { status: "success"; data: T }
  | { status: "error"; message: string };

export type InventoryRequest<T> = RequestState<T> | { status: "idle" };

export function useInventoryRequest<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const onDenied = useContext(InventoryAccessContext);
  const request = useKeyedRequest(key, load);
  useRequestError(request.state, error => {
    const code = failureCode(error);
    if (code === "AUTH_REQUIRED" || code === "FORBIDDEN") onDenied(code);
  });
  const state: InventoryRequest<T> = request.state.status === "error"
    ? { status: "error", message: requestError(request.state.error) }
    : request.state;
  return { ...request, state };
}
