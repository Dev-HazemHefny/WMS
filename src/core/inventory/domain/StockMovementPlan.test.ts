import { ConversionFactor } from "@shared/catalog/conversion";
import { Quantity } from "@shared/catalog/quantity";
import { StockIdentity } from "./StockIdentity";
import { aggregateStockMovements, planCompensation, planStockLine, projectStockBalance } from "./StockMovementPlan";

const itemId = "p:product";
const source = StockIdentity.create(itemId, { id: "bin-a", warehouseId: "west" }, { id: "west" });
const destination = StockIdentity.create(itemId, { id: "bin-b", warehouseId: "east" }, { id: "east" });
const resolved = { source, base: 1250n, snapshot: '{"base":"1250"}' };

it.each([
  ["RECEIPT", undefined, 1250n],
  ["ISSUE", undefined, -1250n],
  ["ADJUSTMENT", "INCREASE", 1250n],
  ["ADJUSTMENT", "DECREASE", -1250n],
] as const)("plans a %s movement with direction %s", (type, adjustment, delta) => {
  expect(planStockLine(type, 0, { ...resolved, adjustment })).toEqual([
    { line: 0, identity: source, delta, snapshot: resolved.snapshot },
  ]);
});

it("plans a transfer between exact locations of the same stock item", () => {
  expect(planStockLine("TRANSFER", 3, { ...resolved, destination })).toEqual([
    { line: 3, identity: source, delta: -1250n, snapshot: resolved.snapshot },
    { line: 3, identity: destination, delta: 1250n, snapshot: resolved.snapshot },
  ]);
});

it("rejects invalid destination and adjustment patterns", () => {
  const otherItem = StockIdentity.create("v:other", { id: "bin-b", warehouseId: "east" }, { id: "east" });
  expect(() => planStockLine("TRANSFER", 0, resolved)).toThrow("INVALID_DESTINATION");
  expect(() => planStockLine("TRANSFER", 0, { ...resolved, destination: source })).toThrow("INVALID_DESTINATION");
  expect(() => planStockLine("TRANSFER", 0, { ...resolved, destination: otherItem })).toThrow("INVALID_MOVEMENT");
  expect(() => planStockLine("ISSUE", 0, { ...resolved, destination })).toThrow("INVALID_DESTINATION");
  expect(() => planStockLine("RECEIPT", 0, { ...resolved, adjustment: "INCREASE" })).toThrow("INVALID_MOVEMENT");
  expect(() => planStockLine("ADJUSTMENT", 0, resolved)).toThrow("INVALID_MOVEMENT");
});

it.each([0n, -1n])("rejects invalid base quantity %s", base => {
  expect(() => planStockLine("RECEIPT", 0, { ...resolved, base })).toThrow("INVALID_QUANTITY");
});

it("plans converted packaging quantities exactly and rejects an inexact conversion", () => {
  const factor = ConversionFactor.of(3, 2);
  const base = Quantity.parse("1.250", true).toBase(factor, true).minor;
  expect(planStockLine("RECEIPT", 0, { ...resolved, base })[0].delta).toBe(1875n);
  expect(() => Quantity.parse("0.001", true).toBase(factor, true)).toThrow(
    expect.objectContaining({ code: "INEXACT_CONVERSION" }),
  );
});

it("enforces whole-unit policy on both the entry and its conversion before planning", () => {
  const half = ConversionFactor.of(1, 2);
  expect(() => Quantity.parse("1.500", false)).toThrow(expect.objectContaining({ code: "DECIMAL_NOT_ALLOWED" }));
  expect(() => Quantity.parse("1", false).toBase(half, false)).toThrow(
    expect.objectContaining({ code: "DECIMAL_NOT_ALLOWED" }),
  );
  const base = Quantity.parse("2", false).toBase(half, false).minor;
  expect(planStockLine("ISSUE", 0, { ...resolved, base })[0].delta).toBe(-1000n);
});

it("aggregates all lines per item and exact location before validating balances", () => {
  const moves = [
    ...planStockLine("TRANSFER", 0, { ...resolved, destination }),
    ...planStockLine("TRANSFER", 1, { ...resolved, source: destination, destination: source }),
  ];
  const totals = [...aggregateStockMovements([
    ...moves.map(({ identity, delta }) => ({ ...identity, delta })),
    { itemId: "p:other", locationId: source.locationId, delta: 1000n },
  ])];
  expect(totals).toEqual([
    { itemId, locationId: source.locationId, delta: 0n },
    { itemId, locationId: destination.locationId, delta: 0n },
    { itemId: "p:other", locationId: source.locationId, delta: 1000n },
  ]);
  expect(projectStockBalance(0n, totals[0].delta)).toBe(0n);
});

it("rejects negative and overflowing projected balances using bigint totals", () => {
  const max = 9223372036854775807n;
  const [first] = [...aggregateStockMovements([
    { itemId, locationId: source.locationId, delta: max },
    { itemId, locationId: source.locationId, delta: 1n },
  ])];
  expect(projectStockBalance(max, 0n)).toBe(max);
  expect(() => projectStockBalance(0n, first.delta)).toThrow("QUANTITY_OVERFLOW");
  expect(() => projectStockBalance(1n, -2n)).toThrow("INSUFFICIENT_STOCK");
});

it("compensates persisted deltas without changing the historical conversion snapshots", () => {
  const snapshot = '{"quantity":"0.5","numerator":5,"denominator":2,"base":"1250"}';
  const original = [
    { line: 7, identity: destination, delta: 1250n, snapshot },
    { line: 7, identity: source, delta: -1250n, snapshot },
  ];
  const plan = planCompensation("posted-transfer", original);
  expect(plan).toMatchObject({ kind: "COMPENSATION", originalDocumentId: "posted-transfer" });
  expect([...plan.movements]).toEqual([
    { line: 7, identity: destination, delta: -1250n, snapshot },
    { line: 7, identity: source, delta: 1250n, snapshot },
  ]);
  expect(original.map(move => move.delta)).toEqual([1250n, -1250n]);
});
