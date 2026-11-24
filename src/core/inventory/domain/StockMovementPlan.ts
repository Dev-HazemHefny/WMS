import { Quantity } from "@shared/catalog/quantity";
import { AppError } from "../../shared/errors/app-error";
import { assertStockLineDestination, type StockDocumentLine, type StockDocumentType } from "./StockDocument";
import type { StockIdentity } from "./StockIdentity";

export interface StockMovement {
  readonly line: number;
  readonly identity: StockIdentity;
  readonly delta: bigint;
  readonly snapshot: string;
}

export type StockMovementPlan =
  | { readonly kind: "STOCK_DOCUMENT" | "COUNT"; readonly movements: Iterable<StockMovement> }
  | { readonly kind: "COMPENSATION"; readonly originalDocumentId: string; readonly movements: Iterable<StockMovement> };

interface ResolvedLine {
  readonly source: StockIdentity;
  readonly destination?: StockIdentity;
  readonly base: bigint;
  readonly snapshot: string;
  readonly adjustment?: StockDocumentLine["adjustment"];
}

function fail(code: string): never {
  throw new AppError(code, code);
}

export function planStockLine(type: StockDocumentType, line: number, resolved: ResolvedLine): StockMovement[] {
  const { source, destination, adjustment, snapshot } = resolved;
  assertStockLineDestination(type, { location: source.locationId, destination: destination?.locationId });
  if (destination && source.itemId !== destination.itemId) fail("INVALID_MOVEMENT");
  if (type === "ADJUSTMENT" ? adjustment !== "INCREASE" && adjustment !== "DECREASE" : adjustment !== undefined) {
    fail("INVALID_MOVEMENT");
  }
  // Catalog validates precision and whole-unit policy on both the entered and converted quantities.
  const quantity = Quantity.fromScaled(resolved.base);
  if (quantity.minor <= 0n) fail("INVALID_QUANTITY");

  const positive = type === "RECEIPT" || adjustment === "INCREASE";
  const movements: StockMovement[] = [{ line, identity: source, delta: positive ? quantity.minor : -quantity.minor, snapshot }];
  if (destination) movements.push({ line, identity: destination, delta: quantity.minor, snapshot });
  return movements;
}

export function planCompensation(originalDocumentId: string, original: Iterable<StockMovement>): StockMovementPlan {
  function* inverse() {
    for (const movement of original) {
      const delta = Quantity.fromScaled(-movement.delta).minor;
      yield { ...movement, delta };
    }
  }
  return { kind: "COMPENSATION", originalDocumentId, movements: inverse() };
}

export interface StockBalanceDelta {
  readonly itemId: string;
  readonly locationId: string;
  readonly delta: bigint;
}

export function aggregateStockMovements(movements: Iterable<StockBalanceDelta>): Iterable<StockBalanceDelta> {
  const totals = new Map<string, StockBalanceDelta>();
  for (const { itemId, locationId, delta } of movements) {
    const key = JSON.stringify([itemId, locationId]);
    totals.set(key, { itemId, locationId, delta: (totals.get(key)?.delta ?? 0n) + delta });
  }
  return totals.values();
}

export function projectStockBalance(current: bigint, delta: bigint): bigint {
  const next = current + delta;
  if (next < 0n) fail("INSUFFICIENT_STOCK");
  if (next > 9223372036854775807n) fail("QUANTITY_OVERFLOW");
  return next;
}
