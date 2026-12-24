import { describe, expect, test } from "vitest";
import { parseTypedFullDate, parseTypedPgnDate } from "./typedPgnDate";

describe("typed dates", () => {
    test.each([
        ["2024.05.12", "2024.05.12"],
        ["2024-05-12", "2024.05.12"],
        ["2024/5/1", "2024.05.01"],
        [" 24.12.2024 ", "2024.12.24"],
        ["1.5.2024", "2024.05.01"],
        ["2024.02.29", "2024.02.29"],
        ["1972", "1972.??.??"],
        ["1972.??.??", "1972.??.??"],
        ["1972.?.?", "1972.??.??"],
        ["1972-05", "1972.05.??"],
        ["197?.??.??", "197?.??.??"],
        ["197?.02.29", "197?.02.29"],
    ])("%s is %s", (typed, date) => {
        expect(parseTypedPgnDate(typed)).toBe(date);
    });

    test.each([
        "",
        "????.??.??",
        "19",
        "197",
        "0202.05.12",
        "24/12/2024",
        "24-12-2024",
        "24.12",
        "24.12.24",
        "2024.05-12",
        "2024.13.01",
        "2024.00.01",
        "2024.05.00",
        "00.05.2024",
        "2024.??.32",
        "2024.04.31",
        "2023.02.29",
        "31.04.2024",
        "1?72.05.12",
        "2024.05.123",
        "2024.05.",
        "May 2024",
        "2024-05-12T00:00:00Z",
    ])("%j is no date", (typed) => {
        expect(parseTypedPgnDate(typed)).toBeNull();
    });

    test("a field for complete dates takes no partial one", () => {
        expect(parseTypedFullDate("24.12.2024")).toBe("2024-12-24");
        expect(parseTypedFullDate("2024-05-12")).toBe("2024-05-12");
        expect(parseTypedFullDate("1972")).toBeNull();
        expect(parseTypedFullDate("1972.05.??")).toBeNull();
        expect(parseTypedFullDate("24/12/2024")).toBeNull();
    });
});
