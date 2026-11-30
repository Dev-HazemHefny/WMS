import type { StockCommand, StockLine, StockResult } from "../../src/shared/ipc/stock";
import type { SiteCode } from "./facilities";

type Packaging = readonly { id: string; unitId: string }[];
export type OpeningItem = {
  sku: string;
  item: string;
  site: SiteCode;
  zone: string;
  onHand: string;
  packaging: Packaging;
};
type MovementLine = readonly [sku: string, quantity: string, unit?: string];
type Dispatch = { site: SiteCode; reference: string; lines: readonly MovementLine[] };

const packagedReceipts: Partial<Record<string, readonly [quantity: string, unit: string]>> = {
  "RICE-WHT-001": ["18.5", "TON"],
  "WHEAT-DURUM": ["12450750", "G"],
  "RICE-NILE-1K": ["850", "CTN"],
  "PASTA-SPAG-400G": ["725", "CTN"],
  "FLOUR-NILE-25K": ["23", "PLT"],
  "BAG-RICE-1K": ["25", "CTN"],
  SANITIZER: ["85750", "ML"],
};

const reserveStock: readonly MovementLine[] = [
  ["RICE-PADDY-001", "3200"], ["WHEAT-LOCAL", "2680"], ["RICE-PREM-1K", "460"],
  ["PASTA-PENNE-400G", "1584"], ["BAG-RICE-5K", "2500"],
];

const dispatches: readonly Dispatch[] = [
  { site: "RM", reference: "rice-to-preparation", lines: [["RICE-WHT-001", "1.25", "TON"], ["RICE-BRK-001", "250"]] },
  { site: "RM", reference: "flour-and-semolina-to-operations", lines: [["FLOUR-RAW", "800"], ["SEMOLINA-DURUM", "525.500"]] },
  { site: "PKG", reference: "materials-to-packing", lines: [["BAG-RICE-1K", "3", "CTN"], ["CTN-PASTA", "250"], ["LABEL-LOT", "2", "ROLL"]] },
  { site: "FG", reference: "finished-goods-for-distribution", lines: [["RICE-NILE-1K", "100", "CTN"], ["PASTA-SPAG-400G", "60", "CTN"]] },
  { site: "SUP", reference: "cleaning-and-safety-supplies", lines: [["SANITIZER", "10.250"], ["GLOVE-FOOD", "2", "PKG"]] },
  { site: "CAI", reference: "greater-cairo-retail-dispatch", lines: [["SUGAR-1K", "120"], ["RICE-NILE-5K", "40"]] },
  { site: "ALX", reference: "alexandria-wholesale-dispatch", lines: [["PASTA-ORZO-400", "96"], ["FLOUR-BAKE-25K", "20"]] },
];

export function seedStock(
  opening: readonly OpeningItem[],
  bins: Record<SiteCode, Map<string, string[]>>,
  unitIds: Record<string, string>,
  execute: (command: StockCommand) => StockResult,
) {
  const receipts = new Map<SiteCode, StockLine[]>();
  const items = new Map(opening.map(item => [item.sku, item]));

  function line(fixture: OpeningItem, site: SiteCode, quantity: string, unit?: string, binIndex = 0): StockLine {
    const location = bins[site].get(fixture.zone)?.[binIndex];
    if (!location) throw new Error(`Missing stock location for ${fixture.sku} at ${site}/${fixture.zone}`);
    const packaging = fixture.packaging.find(pack => pack.unitId === unitIds[unit ?? ""]);
    if (unit && !packaging) throw new Error(`Missing ${unit} packaging for ${fixture.sku}`);
    return { item: fixture.item, location, quantity, packaging: packaging?.id };
  }

  function openingItem(sku: string) {
    const fixture = items.get(sku);
    if (!fixture) throw new Error(`Missing stock item ${sku}`);
    return fixture;
  }

  function receive(site: SiteCode, stockLine: StockLine) {
    if (!receipts.has(site)) receipts.set(site, []);
    receipts.get(site)!.push(stockLine);
  }

  function post(kind: "receipt" | "issue", lines: StockLine[], reference: string) {
    const { id } = execute({ op: "draft", kind, lines });
    if (!id) throw new Error("Missing seed stock document ID");
    execute({ op: "post", document: id, version: 1, command: `factory-${reference}` });
  }

  for (const fixture of opening) {
    if (fixture.onHand === "0") continue; // This label is stocked and fully consumed by its dispatch below.
    const [quantity, unit] = packagedReceipts[fixture.sku] ?? [fixture.onHand];
    receive(fixture.site, line(fixture, fixture.site, quantity, unit));
    if (fixture.site === "FG") {
      // Regional warehouses carry shallower stock than the factory.
      const onHand = Number(fixture.onHand);
      receive("CAI", line(fixture, "CAI", String(Math.max(4, Math.floor(onHand / 5)))));
      receive("ALX", line(fixture, "ALX", String(Math.max(3, Math.floor(onHand / 9)))));
    }
  }
  for (const [sku, quantity] of reserveStock) {
    const fixture = openingItem(sku);
    receive(fixture.site, line(fixture, fixture.site, quantity, undefined, 1));
  }
  for (const [site, lines] of receipts) post("receipt", lines, `opening-receipt-${site.toLowerCase()}`);

  for (const { site, reference, lines } of dispatches) {
    const stockLines = lines.map(([sku, quantity, unit]) => line(openingItem(sku), site, quantity, unit));
    post("receipt", stockLines, `replenishment-${reference}`);
    post("issue", stockLines, `issue-${reference}`);
  }
  if (execute({ op: "reconcile" }).rows?.length !== 0) throw new Error("Seed stock failed ledger reconciliation");
}
