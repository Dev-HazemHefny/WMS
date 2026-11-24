import { StockDocumentLifecycle, type StockDocumentStatus } from "./StockDocument";

describe("StockDocumentLifecycle", () => {
  it.each([
    ["DRAFT", "edit", "DRAFT"],
    ["DRAFT", "post", "POSTED"],
    ["DRAFT", "cancel", "CANCELLED"],
    ["POSTED", "reverse", "REVERSED"],
  ] as const)("transitions %s with %s to %s", (status, action, next) => {
    expect(StockDocumentLifecycle.transition(status, action)).toBe(next);
  });

  it.each<StockDocumentStatus>(["POSTED", "CANCELLED", "REVERSED"])("rejects edit, post, and cancel from %s", status => {
    for (const action of ["edit", "post", "cancel"] as const) {
      expect(() => StockDocumentLifecycle.transition(status, action)).toThrow(
        expect.objectContaining({ code: "INVALID_STATE" }),
      );
    }
  });

  it.each<StockDocumentStatus>(["DRAFT", "CANCELLED", "REVERSED"])("rejects reversal from %s", status => {
    expect(() => StockDocumentLifecycle.transition(status, "reverse")).toThrow(
      expect.objectContaining({ code: "INVALID_REVERSAL" }),
    );
  });

  it("rejects stock documents with no lines", () => {
    expect(() => StockDocumentLifecycle.assertNonEmpty([])).toThrow(expect.objectContaining({ code: "EMPTY_DOCUMENT" }));
  });
});
