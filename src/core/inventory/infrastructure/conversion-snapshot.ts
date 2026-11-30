function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Snapshot text remains authoritative even when older records omitted conversion fields. */
export function readConversionSnapshot(snapshot: string | null, fallbackBase: bigint | null) {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = snapshot === null ? null : JSON.parse(snapshot);
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    // The ledger can still supply the exact quantity for older opaque snapshots.
  }
  const numerator = positiveInteger(data.numerator);
  const denominator = positiveInteger(data.denominator);
  const base = typeof data.base === "string" && /^\d+$/.test(data.base)
    ? BigInt(data.base)
    : typeof data.base === "number" && Number.isSafeInteger(data.base) && data.base >= 0
      ? BigInt(data.base)
      : fallbackBase;
  if (base !== null && (base > 9223372036854775807n || (fallbackBase !== null && base !== fallbackBase))) {
    throw new Error("snapshot base quantity disagrees with persisted quantity");
  }
  return {
    enteredUnit: typeof data.enteredUnit === "string" ? data.enteredUnit : null,
    baseUnit: typeof data.baseUnit === "string" ? data.baseUnit : null,
    numerator: denominator === null ? null : numerator,
    denominator: numerator === null ? null : denominator,
    base,
    snapshot,
  };
}
