import { expect, test, vi } from "vitest";
import { playerOpeningLine } from "./playerOpeningLine";

vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

test("a line that ends with castling marks the king's squares", () => {
    const line = playerOpeningLine(
        ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O"],
        "white",
    );
    expect(line.sans.at(-1)).toBe("O-O");
    expect(line.lastMove).toEqual(["e1", "g1"]);
});
