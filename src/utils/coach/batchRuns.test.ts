import { expect, test } from "vitest";
import { batchFailure, itemErrors, MAX_ITEM_FAILURES_IN_A_ROW } from "./batchRuns";

test("an overloaded service or a request too long for the model fails one item and the run goes on, as an unexpected answer does", () => {
    const codes = itemErrors("scoresheetUnreadable");
    for (const code of ["providerOverloaded", "requestTooLong", "providerFailure"] as const) {
        expect(batchFailure(code, codes, 0)).toEqual({ failuresInARow: 1, outcome: "goOn" });
        expect(batchFailure(code, codes, MAX_ITEM_FAILURES_IN_A_ROW - 1)).toEqual({
            failuresInARow: MAX_ITEM_FAILURES_IN_A_ROW,
            outcome: "failuresInARow",
        });
    }
    expect(batchFailure("keyRejected", codes, 0)).toEqual({ failuresInARow: 0, outcome: "error" });
});
