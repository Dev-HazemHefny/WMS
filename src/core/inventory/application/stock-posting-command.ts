import type { StockDocumentLine } from "../domain/StockDocument";
export type StockOperationKind = "receipt" | "issue" | "transfer" | "adjustment";

type DocumentTarget = { document: string };
type VersionedDocument = DocumentTarget & { version: number };

export type ReplayablePostingCommand =
  | (VersionedDocument & { op: "post"; command: string })
  | (DocumentTarget & { op: "reverse"; command: string });

export type PostingCommand =
  | { op: "draft"; kind: Exclude<StockOperationKind, "adjustment">; lines: readonly StockDocumentLine[] }
  | { op: "draft"; kind: "adjustment"; reason: string; lines: readonly StockDocumentLine[] }
  | { op: "count"; location: string }
  | (VersionedDocument & { op: "edit"; lines: readonly StockDocumentLine[]; reason?: string; expectedCountLocation?: string })
  | (VersionedDocument & { op: "cancel" })
  | (VersionedDocument & { op: "review" })
  | ReplayablePostingCommand;

export const postingPermission = {
  draft: "draft",
  edit: "draft",
  cancel: "draft",
  count: "count",
  review: "count",
  post: "post",
  reverse: "reverse",
} as const satisfies Record<PostingCommand["op"], string>;

export const countBatchPermissions = [postingPermission.edit, postingPermission.count] as const;
