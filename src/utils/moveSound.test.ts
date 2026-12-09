import { beforeEach, expect, test, vi } from "vitest";

const playSound = vi.hoisted(() => vi.fn());
vi.mock("./sound", () => ({ playSound }));

import { playMoveSound } from "./moveSound";

beforeEach(() => playSound.mockClear());

test.each([
    ["Nf3", false, false],
    ["exd5", true, false],
    ["Qh5+", false, true],
    ["Bxf7+", true, true],
    ["Qxf7#", true, true],
    ["Rh8#", false, true],
])("%s sounds as capture %s, check %s", (san, capture, check) => {
    playMoveSound(san);
    expect(playSound).toHaveBeenCalledWith(capture, check);
});
