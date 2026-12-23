import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider, useTranslation } from "react-i18next";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SupportedLocale } from "@/i18n";
import type { AppErrorCategory } from "@/platform/errors";
import * as errors from "@/platform/errors";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import { listingFailure, rootFailureMessage } from "./listingFailure";

afterEach(() => vi.restoreAllMocks());

describe("listing failure presentation", () => {
    test.each(["changed", "missing", "unusable", "permission", "too-large"] as const)(
        "%s uses only the root label",
        (rootFailure) => {
            expect(
                listingFailure({
                    tag: "backend-error",
                    category: "io",
                    message: "unrelated",
                    rootFailure,
                }),
            ).toBe(rootFailure === "too-large" ? "tooLarge" : rootFailure);
        },
    );
    test.each(["conflict", "missing-resource", "permission", "resource-limit", "io"])(
        "%s without a label retries",
        (category) => {
            expect(
                listingFailure({
                    tag: "backend-error",
                    category,
                    message: "workspace root changed",
                }),
            ).toBe("retry");
        },
    );
    test.each([
        "cancelled",
        "network",
        "not-found",
        "applied-despite-error",
        "permission",
        "validation",
        "unexpected",
    ] satisfies AppErrorCategory[])(
        "renderer category %s without backendCategory retries",
        (category) => {
            expect(listingFailure({ category, message: "visible failure" })).toBe("retry");
            expect(
                listingFailure({ category, message: "visible failure", rootFailure: "changed" }),
            ).toBe("changed");
        },
    );
    test("plain errors retry and cancellation is silent", () => {
        expect(listingFailure(new Error("root changed"))).toBe("retry");
        for (const failure of ["", false, 0]) expect(listingFailure(failure)).toBe("retry");
        for (const error of [
            undefined,
            new Error("Cancellation"),
            new DOMException("Cancellation", "AbortError"),
            {
                tag: "backend-error",
                category: "cancellation",
                message: "Cancellation",
                rootFailure: "changed",
            },
        ]) {
            expect(listingFailure(error)).toBe("silent");
        }
    });
    test("the presentation never reads the normalized message", () => {
        vi.spyOn(errors, "errorUnlessCancelled").mockReturnValue({
            category: "unexpected",
            rootFailure: "permission",
            get message(): string {
                throw new Error("message was read by presentation");
            },
        });
        expect(listingFailure(new Error("input"))).toBe("permission");
        const t = ((key: string) => key) as import("i18next").TFunction;
        expect(rootFailureMessage("database", new Error("input"), t)).toBe(
            "Databases.LoadError.RootPermission",
        );
    });
});

const keys = [
    "Files.LoadFailed.Changed",
    "Files.LoadFailed.Missing",
    "Files.LoadFailed.Unusable",
    "Files.LoadFailed.Permission",
    "Files.LoadFailed.TooLarge",
    "Databases.LoadError.Changed",
    "Databases.LoadError.RootMissing",
    "Databases.LoadError.Unusable",
    "Databases.LoadError.RootPermission",
    "Databases.LoadError.TooLarge",
    "Databases.LoadError.InterruptedMove",
    "Databases.ChooseFolder",
    "Puzzle.LoadError.Changed",
    "Puzzle.LoadError.RootMissing",
    "Puzzle.LoadError.Unusable",
    "Puzzle.LoadError.RootPermission",
    "Puzzle.LoadError.InterruptedMove",
    "Engines.LoadError.Changed",
    "Engines.LoadError.RootMissing",
    "Engines.LoadError.Unusable",
    "Engines.LoadError.RootPermission",
    "Engines.LoadError.InterruptedMove",
    "Endgames.TableSet.LoadError.Changed",
    "Endgames.TableSet.LoadError.Missing",
    "Endgames.TableSet.LoadError.Unusable",
    "Endgames.TableSet.LoadError.Permission",
];
const catalogues = shippedCatalogues();
function Sentence({ translationKey }: { translationKey: string }) {
    const { t } = useTranslation();
    return createElement("span", null, t(translationKey));
}
test.each(catalogues)(
    "renders every new key from $locale without fallback",
    async ({ locale, translation: values }) => {
        const i18n = await catalogueI18n(locale as SupportedLocale);
        for (const key of keys) {
            const markup = renderToStaticMarkup(
                createElement(
                    I18nextProvider,
                    { i18n },
                    createElement(Sentence, { translationKey: key }),
                ),
            );
            const node = document.createElement("div");
            node.innerHTML = markup;
            expect(node.textContent).toBe(values[key]);
            expect(values[key]).toBeTruthy();
        }
    },
);

test.each(
    (["en-US", "en-GB"] as const).flatMap((locale) =>
        (["database", "puzzle", "engine", "files"] as const).map(
            (domain) => [domain, locale] as const,
        ),
    ),
)(
    "%s maps every supported label in %s and leaves fallback presentation to the caller",
    async (domain, locale) => {
        const i18n = await catalogueI18n(locale);
        const folder = domain === "files" ? "collection" : `${domain} folder`;
        const another = `another${domain === "puzzle" || domain === "engine" ? " in Settings" : ""}.`;
        const recovery = `Choose ${another}`;
        for (const [rootFailure, sentence] of [
            ["changed", `This ${folder} was replaced. Choose it again or choose ${another}`],
            ["missing", `This ${folder} is no longer available. ${recovery}`],
            ["unusable", `This ${folder} cannot be opened. ${recovery}`],
            ["permission", `ChessRiddle Studio is not allowed to read this ${folder}. ${recovery}`],
            [
                "too-large",
                domain === "database" || domain === "files"
                    ? `This ${folder} is too large to list. ${recovery}`
                    : undefined,
            ],
            [
                "interrupted-move",
                domain === "files"
                    ? undefined
                    : `${domain === "engine" ? "An" : "A"} ${folder} move was interrupted. ChessRiddle Studio will finish it on the next start.`,
            ],
        ] as const) {
            expect(
                rootFailureMessage(
                    domain,
                    {
                        tag: "backend-error",
                        category: "io",
                        message: "unrelated diagnostic",
                        rootFailure,
                    },
                    i18n.t,
                ),
            ).toBe(sentence);
        }
        for (const error of [
            undefined,
            new Error("root changed"),
            { tag: "backend-error", category: "conflict", message: "root changed" },
            new Error("Cancellation"),
        ]) {
            expect(rootFailureMessage(domain, error, i18n.t)).toBeUndefined();
        }
    },
);
test.each(catalogues.filter(({ locale }) => !locale.startsWith("en-")))(
    "$locale translates each new key instead of copying English",
    (catalogue) => {
        for (const key of keys)
            expect(catalogue.translation[key]).not.toBe(
                catalogues.find(({ locale }) => locale === "en-US")!.translation[key],
            );
    },
);

test("the table-set domain names its own folder and never asks for another one", async () => {
    const i18n = await catalogueI18n("en-US");
    for (const [rootFailure, sentence] of [
        ["changed", "The endgame tables folder changed during the download. Try again."],
        ["missing", "The endgame tables folder is no longer available. Try again."],
        ["unusable", "The endgame tables folder cannot be opened. Try again."],
        ["permission", "ChessRiddle Studio is not allowed to write the endgame tables folder."],
        ["too-large", undefined],
    ] as const) {
        expect(
            rootFailureMessage(
                "tableSet",
                { tag: "backend-error", category: "io", message: "unrelated", rootFailure },
                i18n.t,
            ),
        ).toBe(sentence);
    }
});
