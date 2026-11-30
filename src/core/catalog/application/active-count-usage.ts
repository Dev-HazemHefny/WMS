import type { CatalogCountUsage } from "../public";
import { DomainError } from "../domain/errors";

export function assertNoActiveCountUsage(
  usage: CatalogCountUsage | undefined,
  kind: Parameters<CatalogCountUsage["hasActiveCountUsage"]>[0],
  id: string,
) {
  if (usage?.hasActiveCountUsage(kind, id)) {
    throw new DomainError("CATALOG_IN_ACTIVE_COUNT", "هذا التعريف مستخدم في جرد مفتوح. أكمل الجرد أو ألغِه قبل تغيير التعريف.");
  }
}
