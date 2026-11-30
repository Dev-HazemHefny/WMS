import { z } from "zod";
import { COUNT_ACTUALS_BATCH_LIMIT } from "./stock-input";
import { STOCK_LINE_LIMIT, stockId, stockQuantity, stockVersion } from "./stock-validation";

export { COUNT_ACTUALS_BATCH_LIMIT } from "./stock-input";

const id = stockId.refine(value => value === value.trim());
const item = id.refine(value => /^(p:|v:)\S/.test(value));
const quantity = stockQuantity.min(1);
const actual = z.object({ item, quantity, packaging: id.optional() }).strict();
const line = actual.extend({
  location: id,
  destination: id.optional(),
  adjustment: z.enum(["INCREASE", "DECREASE"]).optional(),
});
const lines = z.array(line).max(STOCK_LINE_LIMIT);
const reason = z.string().trim().min(1).max(2000);
const document = z.object({ document: id }).strict();
const version = stockVersion.safe();
const versioned = document.extend({ version });
const session = z.object({ session: id }).strict();
const versionedSession = session.extend({ version });
const command = id;
const page = z.object({
  cursor: z.string().regex(/^[1-9]\d{0,18}$/).refine(value => BigInt(value) < 2n ** 63n).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  search: z.string().trim().max(160).optional(),
}).strict();
const date = z.string().date();
const countActualChange = z.union([actual, z.object({ item, remove: z.literal(true) }).strict()]);
const countActualChanges = z.array(countActualChange).min(1).max(COUNT_ACTUALS_BATCH_LIMIT);

export const operationSchemas = {
  listDocuments: page.extend({
    type: z.enum(["RECEIPT", "ISSUE", "TRANSFER", "ADJUSTMENT"]).optional(),
    status: z.enum(["DRAFT", "POSTED", "CANCELLED", "REVERSED"]).optional(),
    from: date.optional(),
    to: date.optional(),
  }).refine(input => !input.from || !input.to || input.from <= input.to),
  getDocument: document,
  createDraft: z.discriminatedUnion("type", [
    z.object({ type: z.enum(["RECEIPT", "ISSUE", "TRANSFER"]), lines: lines.min(1) }).strict(),
    z.object({ type: z.literal("ADJUSTMENT"), lines, reason }).strict(),
  ]),
  updateDraft: versioned.extend({ lines, reason: reason.optional() }),
  cancelDraft: versioned,
  postDocument: versioned.extend({ command }),
  reverseDocument: document.extend({ command }),
  listCountSessions: page.extend({
    status: z.enum(["DRAFT", "REVIEW", "POSTED", "CANCELLED"]).optional(),
  }),
  getCountSession: session,
  startCountSession: z.object({ location: id }).strict(),
  updateCountActuals: versionedSession.extend({ location: id, actuals: z.array(actual).max(STOCK_LINE_LIMIT) }),
  saveCountActualsBatch: versionedSession.extend({
    changes: z.custom<z.input<typeof countActualChanges>>(value =>
      Array.isArray(value) && value.length > 0 && value.length <= COUNT_ACTUALS_BATCH_LIMIT,
    ).pipe(countActualChanges),
  }),
  reviewCountSession: versionedSession,
  postCountSession: versionedSession.extend({ command }),
  cancelCountSession: versionedSession,
};
