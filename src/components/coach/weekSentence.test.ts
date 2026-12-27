import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import { weekSentence } from "./weekSentence";

const t = ((key: string, values: object) =>
    `${key.split(".").at(-1)}${JSON.stringify(values)}`) as unknown as TFunction;

const FIX = { name: "Fix", logged: 150, target: 79 };
const PLAY = { name: "Play", logged: 45, target: 131 };
const STUDY = { name: "Study", logged: 150, target: 157 };

test("names the area furthest over its target and the one furthest from it", () => {
    expect(weekSentence(t, [STUDY, PLAY, FIX], 345, false)).toBe(
        'OfTarget{"trained":345,"target":367} Over{"area":"Fix","minutes":71} Open{"area":"Play","minutes":86}',
    );
    expect(weekSentence(t, [PLAY], 45, true)).toBe(
        'OfTarget{"trained":45,"target":131} Short{"area":"Play","minutes":86}',
    );
});

test("an area close to its target is on it, and a week without targets only counts", () => {
    expect(weekSentence(t, [STUDY], 150, true)).toBe('OfTarget{"trained":150,"target":157}');
    expect(weekSentence(t, [{ name: "Study", logged: 20, target: null }], 20, false)).toBe(
        'Trained{"trained":20}',
    );
});
