import { expect, test } from "vitest";
import { shippedCatalogues } from "@/tests/catalogues";
import {
    ANNOTATION_INFO,
    BASIC_ANNOTATIONS,
    isMajorMistakeAnnotation,
    isMistakeAnnotation,
    momentAnnotationColor,
} from "../annotation";

test("every offered annotation has a catalogue translation", () => {
    const catalogues = shippedCatalogues();
    for (const [glyph, info] of Object.entries(ANNOTATION_INFO)) {
        if (glyph === "") continue; // the None sentinel is never offered as a symbol
        expect({ glyph, translationKey: info.translationKey }).toEqual({
            glyph,
            translationKey: expect.stringMatching(/\S/),
        });
        const key = `Annotate.${info.translationKey}`;
        for (const { locale, translation } of catalogues) {
            expect({ locale, key, value: translation[key] }).toEqual({
                locale,
                key,
                value: expect.stringMatching(/\S/),
            });
        }
    }
});

test("isMistakeAnnotation matches only ?!, ?, and ??", () => {
    expect(isMistakeAnnotation("?!")).toBe(true);
    expect(isMistakeAnnotation("?")).toBe(true);
    expect(isMistakeAnnotation("??")).toBe(true);

    for (const nonMistake of ["!", "!!", "!?", "□", "+-", "", "unknown", null, undefined]) {
        expect(isMistakeAnnotation(nonMistake)).toBe(false);
    }
});

test("isMajorMistakeAnnotation matches only ? and ??", () => {
    expect(isMajorMistakeAnnotation("?")).toBe(true);
    expect(isMajorMistakeAnnotation("??")).toBe(true);

    for (const other of ["?!", "!", "!!", "!?", "□", "+-", "", "unknown", null, undefined]) {
        expect(isMajorMistakeAnnotation(other)).toBe(false);
    }
});

test("momentAnnotationColor returns each basic mark's hue and gives □ the hue of !", () => {
    for (const mark of BASIC_ANNOTATIONS) {
        expect(momentAnnotationColor(mark)).toBe(ANNOTATION_INFO[mark].color);
    }
    expect(momentAnnotationColor("□")).toBe(ANNOTATION_INFO["!"].color);
});
