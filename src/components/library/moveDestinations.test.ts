import { expect, test } from "vitest";
import { moveDestinations } from "./moveDestinations";

const root = { key: "root", label: "Root" };
const folders = [
    { key: "b", label: "B" },
    { key: "a-x", label: "A / X" },
    { key: "a", label: "A" },
];

test("the root leads and folders follow by path, without the current place or blocked folders", () => {
    const keys = (current: string, blocked: string[] = []) =>
        moveDestinations(root, folders, { current, blocked: new Set(blocked) }).map(
            (entry) => entry.key,
        );
    expect(keys("a")).toEqual(["root", "a-x", "b"]);
    expect(keys("root", ["a", "a-x"])).toEqual(["b"]);
});
