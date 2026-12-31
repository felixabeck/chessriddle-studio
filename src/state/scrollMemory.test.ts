import { expect, test } from "vitest";
import { createScrollMemory } from "./scrollMemory";

test("offsets are kept per key, forgotten one by one, and never touch web storage", () => {
    const memory = createScrollMemory();
    memory.record("board", 240, memory.generation());
    memory.record("search:font", 120, memory.generation());
    expect(memory.read("board")).toBe(240);
    expect(memory.read("search:font")).toBe(120);

    memory.forget("board");
    expect(memory.read("board")).toBeUndefined();
    expect(memory.read("search:font")).toBe(120);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
});

test("clear drops every offset and ignores a late write of the closed page", () => {
    const memory = createScrollMemory();
    const closedPage = memory.generation();
    memory.record("board", 240, closedPage);

    memory.clear();
    expect(memory.read("board")).toBeUndefined();
    memory.record("board", 300, closedPage);
    expect(memory.read("board")).toBeUndefined();

    memory.record("board", 80, memory.generation());
    expect(memory.read("board")).toBe(80);
});

test("an offset that is not a position is ignored, and only the 64 latest views are kept", () => {
    const memory = createScrollMemory();
    memory.record("view", Number.NaN, memory.generation());
    memory.record("view", -1, memory.generation());
    expect(memory.read("view")).toBeUndefined();

    for (let view = 0; view < 64; view++) memory.record(`${view}`, view, memory.generation());
    // Recording a view again makes it the latest.
    memory.record("0", 5, memory.generation());
    memory.record("64", 64, memory.generation());
    expect(memory.read("0")).toBe(5);
    expect(memory.read("1")).toBeUndefined();
    expect(memory.read("2")).toBe(2);
});

test("two memories do not share offsets or lifetimes", () => {
    const first = createScrollMemory();
    const second = createScrollMemory();
    first.record("board", 10, first.generation());
    second.record("board", 20, second.generation());
    first.clear();
    expect(second.read("board")).toBe(20);
});
