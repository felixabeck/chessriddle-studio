import { DEFAULT_THEME, getPrimaryShade, mergeMantineTheme } from "@mantine/core";
import { describe, expect, test } from "vitest";
import { ANNOTATION_INFO } from "@/utils/annotation";
import {
    ANNOTATION_FILLS,
    ANNOTATION_HUES,
    appCssVariablesResolver,
    chessRiddleTokens,
    type ChessRiddleScheme,
    createAppTheme,
    dimCssVariableOverrides,
    dimThemeCss,
    scaleBreakpoint,
} from "./theme";

function resolvedScheme(theme: ReturnType<typeof mergeMantineTheme>, scheme: ChessRiddleScheme) {
    if (scheme === "dim") {
        return {
            ...appCssVariablesResolver(theme).dark,
            ...dimCssVariableOverrides(theme),
        };
    }
    return appCssVariablesResolver(theme)[scheme];
}

const fileSystemModule = "node:fs";
const readCss = await (
    import(fileSystemModule) as Promise<{
        readFileSync(path: string, encoding: "utf8"): string;
    }>
).then((fs) => (path: string) => fs.readFileSync(path, "utf8"));

function cssRuleBody(css: string, selector: string): string {
    const start = css.indexOf(selector);
    if (start < 0) {
        throw new Error(`missing selector ${selector}`);
    }
    const brace = css.indexOf("{", start);
    if (brace < 0) {
        throw new Error(`missing block for ${selector}`);
    }
    let depth = 0;
    for (let index = brace; index < css.length; index++) {
        const character = css[index];
        if (character === "{") {
            depth += 1;
        } else if (character === "}") {
            depth -= 1;
            if (depth === 0) {
                return css.slice(brace + 1, index);
            }
        }
    }
    throw new Error(`unclosed block for ${selector}`);
}

describe("scaled theme breakpoints", () => {
    test("preserves Mantine's default breakpoints at 100%", () => {
        expect(createAppTheme({ spellCheck: false, fontSize: 100 }).breakpoints).toEqual(
            DEFAULT_THEME.breakpoints,
        );
    });

    test.each([
        [50, { xs: "18em", sm: "24em", md: "31em", lg: "37.5em", xl: "44em" }],
        [200, { xs: "72em", sm: "96em", md: "124em", lg: "150em", xl: "176em" }],
        [110, { xs: "39.6em", sm: "52.8em", md: "68.2em", lg: "82.5em", xl: "96.8em" }],
    ])(
        "scales every default breakpoint at %s%% without floating-point noise",
        (fontSize, expected) => {
            expect(createAppTheme({ spellCheck: false, fontSize }).breakpoints).toEqual(expected);
        },
    );
});

test.each([
    [48, 110, "52.8em"],
    [30, 110, "33em"],
    [50, 110, "55em"],
    [37.5, 50, "18.75em"],
])("scales %sem at %s%% to %s", (widthEm, fontSize, expected) => {
    expect(scaleBreakpoint(widthEm, fontSize)).toBe(expected);
});

describe("ChessRiddle foundation", () => {
    const theme = mergeMantineTheme(
        DEFAULT_THEME,
        createAppTheme({ spellCheck: false, fontSize: 100 }),
    );
    test("fixes gold at the exact scheme-specific primary while retaining board palettes", () => {
        expect(theme.primaryColor).toBe("gold");
        // Switches, checkboxes and radios show the pointer on track and label.
        expect(theme.cursorType).toBe("pointer");
        expect(theme.primaryShade).toEqual({ light: 8, dark: 4 });
        expect(theme.colors.gold[8]).toBe("hsl(45 76% 24%)");
        expect(theme.colors.gold[4]).toBe("hsl(42 53.2% 54.7%)");
        for (const [name, palette] of Object.entries(DEFAULT_THEME.colors).filter(
            ([name]) => name !== "dark",
        )) {
            expect(theme.colors[name]).toEqual(palette);
        }
        expect(theme.colors.danger[8]).toBe("hsl(0 55% 50%)");
        expect(theme.colors.success[8]).toBe("hsl(135 45% 40%)");
        expect(theme.colors.warning[8]).toBe("hsl(30 80% 55%)");
        expect(theme.colors.info[8]).toBe("hsl(210 50% 50%)");
    });

    test.each([
        ["light", "hsl(48 29% 97.1%)", "hsl(0 0% 100%)", "hsl(40 25% 91%)", "hsl(0 0% 16.5%)"],
        [
            "dark",
            "hsl(20 11.1% 5.8%)",
            "hsl(30 8.5% 13.5%)",
            "hsl(30 10% 22%)",
            "hsl(40 20.7% 88.6%)",
        ],
        ["dim", "hsl(30 6% 16%)", "hsl(30 6% 22%)", "hsl(30 6% 29%)", "hsl(30 6% 92%)"],
    ] as const)(
        "publishes all tokens and three surface tiers in %s",
        (scheme, background, card, inset, foreground) => {
            const resolved = resolvedScheme(theme, scheme);
            expect(resolved["--cf-background"]).toBe(background);
            expect(resolved["--cf-card"]).toBe(card);
            expect(resolved["--cf-surface-inset"]).toBe(inset);
            expect(resolved["--mantine-color-body"]).toBe(background);
            expect(resolved["--mantine-color-text"]).toBe(foreground);
            expect(resolved["--mantine-color-default-border"]).toBe(
                chessRiddleTokens[scheme].border,
            );
            for (const [name, value] of Object.entries(chessRiddleTokens[scheme])) {
                expect(resolved[`--cf-${name}`]).toBe(value);
            }
        },
    );

    test("emits only dim-vs-dark variable diffs under the dim selector", () => {
        const overrides = dimCssVariableOverrides(theme);
        const darkResolved = appCssVariablesResolver(theme).dark;
        const darkVars = darkResolved as Record<string, string>;
        expect(
            Object.entries(overrides)
                .filter(([name]) => name in darkVars)
                .every(([name, value]) => value !== darkVars[name]),
        ).toBe(true);
        expect(overrides["--cf-background"]).toBe("hsl(30 6% 16%)");
        expect(overrides["--cf-bar-hover"]).toBe("hsl(30 6% 38%)");
        expect(overrides["--mantine-color-dark-6"]).toBe("hsl(30 6% 22%)");
        expect(overrides["--mantine-color-dark-7"]).toBe("hsl(30 6% 16%)");
        const css = dimThemeCss(theme);
        expect(
            css.startsWith(
                ':root[data-mantine-color-scheme="dark"][data-cf-theme-variant="dim"] {',
            ),
        ).toBe(true);
        expect(css).toContain("--cf-background: hsl(30 6% 16%);");
        expect(css).not.toContain("--cf-primary:");
    });

    test("uses the self-hosted families and dimension-based radius scale", () => {
        expect(theme.fontFamily).toContain("Inter");
        expect(theme.fontFamilyMonospace).toContain("JetBrains Mono");
        expect(theme.headings.fontFamily).toBe(theme.fontFamily);
        expect(theme.defaultRadius).toBe("lg");
        expect(theme.radius).toMatchObject({
            xs: "4px",
            sm: "8px",
            md: "12px",
            lg: "16px",
            xl: "9999px",
        });
    });
});

describe("notation mark colours", () => {
    const theme = mergeMantineTheme(
        DEFAULT_THEME,
        createAppTheme({ spellCheck: false, fontSize: 100 }),
    );
    type Rgb = readonly [number, number, number];
    const hex = (value: string): Rgb => {
        // Mantine's black and white are the short forms #000 and #fff.
        const full = /^#[\da-f]{3}$/i.test(value)
            ? `#${[...value.slice(1)].map((digit) => digit + digit).join("")}`
            : value;
        if (!/^#[\da-f]{6}$/i.test(full)) throw new Error(`unparsed ${value}`);
        return [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
    };
    const hsl = (value: string): Rgb => {
        const match = value.match(/^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/);
        if (!match) throw new Error(`unparsed ${value}`);
        const [h, s, l] = [+match[1], +match[2] / 100, +match[3] / 100];
        const k = (n: number) => (n + h / 30) % 12;
        const a = s * Math.min(l, 1 - l);
        const f = (n: number) => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
        return [f(0), f(8), f(4)];
    };
    const mix = (top: Rgb, below: Rgb, share: number): Rgb =>
        top.map((value, i) => value * share + below[i] * (1 - share)) as unknown as Rgb;
    const linear = (value: number) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (rgb: Rgb) => {
        const [r, g, b] = rgb.map(linear);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: Rgb, b: Rgb) => {
        const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (high + 0.05) / (low + 0.05);
    };
    /** OKLab, where the distance between two colours follows how different they look. */
    const oklab = (color: Rgb) => {
        const [r, g, b] = color.map(linear);
        const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * b);
        const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b);
        const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
        return [
            0.2105 * l + 0.7936 * m - 0.0041 * s,
            1.978 * l - 2.4286 * m + 0.4506 * s,
            0.0259 * l + 0.7828 * m - 0.8087 * s,
        ];
    };
    /** Resolves a palette shade, or one mixed with black or white. */
    const resolve = (value: string): Rgb => {
        const shade = value.match(/var\(--mantine-color-(\w+)-(\d)\)/);
        if (!shade) throw new Error(`unparsed ${value}`);
        const color = hex(theme.colors[shade[1]][+shade[2]]);
        const mixed = value.match(
            /^color-mix\(in srgb, var\(--mantine-color-\w+-\d\) (\d+)%, (black|white)\)$/,
        );
        if (mixed) {
            return mix(color, mixed[2] === "black" ? [0, 0, 0] : [255, 255, 255], +mixed[1] / 100);
        }
        if (value === shade[0]) return color;
        throw new Error(`unparsed ${value}`);
    };

    /** One token mixed with another. */
    const TOKEN_MIX = /^color-mix\(in srgb, (hsl\([^)]+\)) (\d+)%, (hsl\([^)]+\))\)$/;
    /** The secondary text colour: one token, or two mixed. */
    const dimmedColor = (scheme: ChessRiddleScheme): Rgb => {
        const value = resolvedScheme(theme, scheme)["--mantine-color-dimmed"];
        const mixed = value.match(TOKEN_MIX);
        return mixed ? mix(hsl(mixed[1]), hsl(mixed[3]), +mixed[2] / 100) : hsl(value);
    };

    test.each(["light", "dark", "dim"] as const)(
        "every mark hue reaches 4.5:1 on the card, inset blocks and the 10% gold fill in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const card = hsl(tokens.card);
            const inset = hsl(tokens["surface-inset"]);
            const primary = hsl(tokens.primary);
            // A previewed engine-line move: --cf-primary at 10% (MoveCell.module.css).
            const backgrounds = {
                card,
                inset,
                currentOnCard: mix(primary, card, 0.1),
                currentOnInset: mix(primary, inset, 0.1),
            };
            const resolved = resolvedScheme(theme, scheme);
            const below: string[] = [];
            for (const hue of ANNOTATION_HUES) {
                const text = resolve(resolved[`--cf-annotation-${hue}-text`]);
                for (const [name, background] of Object.entries(backgrounds)) {
                    const ratio = contrast(text, background);
                    if (ratio < 4.5) below.push(`${hue} on ${name}: ${ratio.toFixed(2)}`);
                }
            }
            expect(below).toEqual([]);
        },
    );

    // Smallest OKLab distances (black to white is 1). The former shades, which Felix could hardly
    // see in the text, had 0.145 to 0.188 from it for four hues, and 0.060 between cyan and teal.
    // Two marks may be closer than a mark and the text: their glyphs tell them apart as well.
    const MIN_DISTANCE_FROM_TEXT = 0.2;
    const MIN_DISTANCE_BETWEEN_MARKS = 0.065;

    test("the mark hues stand apart from the text around them and from each other in light", () => {
        const resolved = resolvedScheme(theme, "light");
        const marks = ANNOTATION_HUES.map((hue) => ({
            hue,
            color: oklab(resolve(resolved[`--cf-annotation-${hue}-text`])),
        }));
        const text = oklab(hsl(chessRiddleTokens.light.foreground));
        const distance = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
        const tooClose: string[] = [];
        marks.forEach(({ hue, color }, index) => {
            const fromText = distance(color, text);
            if (fromText < MIN_DISTANCE_FROM_TEXT)
                tooClose.push(`${hue} and text: ${fromText.toFixed(3)}`);
            for (const other of marks.slice(index + 1)) {
                const apart = distance(color, other.color);
                if (apart < MIN_DISTANCE_BETWEEN_MARKS)
                    tooClose.push(`${hue} and ${other.hue}: ${apart.toFixed(3)}`);
            }
        });
        expect(tooClose).toEqual([]);
    });

    test.each(["light", "dark", "dim"] as const)(
        "the open-variation mark reads as text on the card, the page and inset blocks in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const value = resolvedScheme(theme, scheme)["--cf-open-variation"];
            const mixed = value.match(
                /^color-mix\(in srgb, (hsl\([^)]+\)) (\d+)%, (black|white)\)$/,
            );
            if (!mixed) throw new Error(`unparsed ${value}`);
            // The warm brown hue: no move-quality mark uses it.
            expect(mixed[1]).toBe(tokens["chart-4"]);
            const mark = mix(
                hsl(mixed[1]),
                mixed[3] === "black" ? [0, 0, 0] : [255, 255, 255],
                +mixed[2] / 100,
            );
            const card = hsl(tokens.card);
            const inset = hsl(tokens["surface-inset"]);
            const primary = hsl(tokens.primary);
            // The count is text on the card and the page; the frame sits on inset blocks.
            const text = { card, page: hsl(tokens.background), inset };
            // A framed move can be the current one: the frame is a graphic there, at 3:1.
            const graphic = {
                currentOnCard: mix(primary, card, 0.1),
                currentOnInset: mix(primary, inset, 0.1),
            };
            const below: string[] = [];
            for (const [minimum, backgrounds] of [
                [4.5, text],
                [3, graphic],
            ] as const) {
                for (const [name, background] of Object.entries(backgrounds)) {
                    const ratio = contrast(mark, background);
                    if (ratio < minimum) below.push(`${name}: ${ratio.toFixed(2)}`);
                }
            }
            expect(below).toEqual([]);
        },
    );

    test.each(["light", "dark", "dim"] as const)(
        "a Coach comment reads as text on the card, the page and inset blocks in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const coach = hsl(resolvedScheme(theme, scheme)["--cf-coach-comment"]);
            const backgrounds = {
                card: hsl(tokens.card),
                page: hsl(tokens.background),
                inset: hsl(tokens["surface-inset"]),
            };
            const below = Object.entries(backgrounds)
                .map(([name, background]) => [name, contrast(coach, background)] as const)
                .filter(([, ratio]) => ratio < 4.5)
                .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`);
            expect(below).toEqual([]);
        },
    );

    const blackOrWhite = (value: string): Rgb => {
        if (value === "var(--mantine-color-black)") return hex(theme.black);
        if (value === "var(--mantine-color-white)") return hex(theme.white);
        throw new Error(`unparsed ${value}`);
    };

    test.each(["light", "dark", "dim"] as const)(
        "the glyph on every mark's fill reaches 4.5:1 at rest and on hover in %s",
        (scheme) => {
            const card = hsl(chessRiddleTokens[scheme].card);
            const resolved = resolvedScheme(theme, scheme);
            const below: string[] = [];
            for (const fill of ANNOTATION_FILLS) {
                const filled = hex(
                    theme.colors[fill][
                        getPrimaryShade(theme, scheme === "light" ? "light" : "dark")
                    ],
                );
                const glyph = blackOrWhite(resolved[`--cf-annotation-${fill}-on-fill`]);
                const surfaces: Record<string, Rgb> = { filled };
                // The active Annotate button's hover: the fill at 90% over the panel card.
                if (fill !== "gray") surfaces.hover = mix(filled, card, 0.9);
                for (const [name, background] of Object.entries(surfaces)) {
                    const ratio = contrast(glyph, background);
                    if (ratio < 4.5) below.push(`${fill} ${name}: ${ratio.toFixed(2)}`);
                }
            }
            expect(below).toEqual([]);
        },
    );

    test.each(ANNOTATION_HUES)(
        "an active Annotate button in %s draws its label in the on-fill colour",
        (hue) => {
            const variant = theme.variantColorResolver({ color: hue, variant: "filled", theme });
            expect(variant.color).toBe(`var(--cf-annotation-${hue}-on-fill)`);
            expect(variant.hover).toBe(
                `color-mix(in srgb, var(--mantine-color-${hue}-filled) 90%, transparent)`,
            );
        },
    );

    test.each(["light", "dark", "dim"] as const)(
        "selected 10% gold-pill labels reach 4.5:1 on card, popover, interactive and inset in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            // Accordion / Combobox / Menu sit on card or popover; TrainingSettings chips on
            // interactive; Tabs on inset. All keep --cf-foreground on --cf-primary at 10%.
            const text = hsl(tokens.foreground);
            const primary = hsl(tokens.primary);
            const surfaces = {
                card: tokens.card,
                popover: tokens.popover,
                interactive: tokens.interactive,
                inset: tokens["surface-inset"],
            };
            const below: string[] = [];
            for (const [name, surface] of Object.entries(surfaces)) {
                const ratio = contrast(text, mix(primary, hsl(surface), 0.1));
                if (ratio < 4.5) below.push(`${name}: ${ratio.toFixed(2)}`);
            }
            expect(below).toEqual([]);
        },
    );

    test.each([
        ["src/styles/Accordion.module.css", ".control[data-active]"],
        ["src/styles/Combobox.module.css", ".option[data-combobox-active]"],
        ["src/styles/Menu.module.css", '.item[aria-selected="true"]'],
        ["src/styles/RadioCard.module.css", "&[data-checked]"],
    ] as const)("selected pill in %s sets color to --cf-foreground", (file, selector) => {
        const body = cssRuleBody(readCss(file), selector);
        expect(body).toMatch(/^\s*color:\s*var\(--cf-foreground\);/m);
        expect(body).not.toMatch(/^\s*color:\s*var\(--cf-primary\);/m);
    });

    test("a disabled filled button drops the on-gold text, and a loading one keeps its fill", () => {
        const body = cssRuleBody(
            readCss("src/styles/Button.module.css"),
            '.root[data-variant="filled"]:where(:disabled, [data-disabled]):where(:not([data-loading]))',
        );
        expect(body).toMatch(/^\s*background:\s*var\(--cf-interactive\);/m);
        expect(body).toMatch(/^\s*color:\s*var\(--cf-foreground\);/m);
        // Without this default, a button that names no variant carries no `data-variant` to match.
        expect(
            createAppTheme({ spellCheck: false, fontSize: 100 }).components?.Button?.defaultProps,
        ).toMatchObject({ variant: "filled" });
    });

    test("a disabled icon button is dimmed, and a pending one is not", () => {
        const css = readCss("src/styles/ActionIcon.module.css");
        const dimmed = css.match(/(\.root[^{}]*)\{\s*opacity:\s*0\.5;\s*\}/);
        if (!dimmed) throw new Error("missing the 50% opacity rule in ActionIcon.module.css");
        const selector = dimmed[1].trim().replace(".root", "button");
        const button = document.createElement("button");
        expect(button.matches(selector)).toBe(false);
        button.disabled = true;
        expect(button.matches(selector)).toBe(true);
        // IconAction marks a pending action busy and disables it.
        button.setAttribute("aria-busy", "true");
        expect(button.matches(selector)).toBe(false);

        const markedDisabled = document.createElement("button");
        markedDisabled.dataset.disabled = "true";
        expect(markedDisabled.matches(selector)).toBe(true);
    });

    test.each(["light", "dark", "dim"] as const)(
        "board clock digits reach 4.5:1 on their papers in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const light = hsl(tokens["eval-bar-light"]);
            const darkPaper = hsl(tokens["eval-bar-dark"]);
            expect(contrast(darkPaper, light)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(light, darkPaper)).toBeGreaterThanOrEqual(4.5);
        },
    );

    test.each(["light", "dark"] as const)(
        "Overview result-bar labels reach 4.5:1 on success and gray fills in %s",
        (scheme) => {
            const success = hsl(theme.colors.success[getPrimaryShade(theme, scheme)]);
            const gray = hex(DEFAULT_THEME.colors.gray[scheme === "light" ? 8 : 4]);
            const black = hex(theme.black);
            const white = hex(theme.white);
            expect(contrast(black, success)).toBeGreaterThanOrEqual(4.5);
            const draw = scheme === "light" ? white : black;
            expect(contrast(draw, gray)).toBeGreaterThanOrEqual(4.5);
        },
    );

    test.each(["light", "dark", "dim"] as const)(
        "opening-tree draw labels reach 4.5:1 on chart-4 in %s",
        (scheme) => {
            expect(
                contrast(hex(theme.black), hsl(chessRiddleTokens[scheme]["chart-4"])),
            ).toBeGreaterThanOrEqual(4.5);
        },
    );

    test.each(["light", "dark", "dim"] as const)(
        "dimmed secondary text reaches 4.5:1 on the card, page, inset and row hover in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const text = dimmedColor(scheme);
            const below = (["card", "background", "surface-inset", "interactive-hover"] as const)
                .map((name) => [name, contrast(text, hsl(tokens[name]))] as const)
                .filter(([, ratio]) => ratio < 4.5)
                .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`);
            expect(below).toEqual([]);
        },
    );

    test("dimmed secondary text reaches 4.5:1 on the dim card, page, inset and current-move fill", () => {
        const tokens = chessRiddleTokens.dim;
        const value = resolvedScheme(theme, "dim")["--mantine-color-dimmed"];
        const mixed = value.match(TOKEN_MIX);
        if (!mixed) throw new Error(`unparsed ${value}`);
        expect(mixed[1]).toBe(tokens["muted-foreground"]);
        expect(mixed[3]).toBe(tokens.foreground);
        const text = dimmedColor("dim");
        const card = hsl(tokens.card);
        const inset = hsl(tokens["surface-inset"]);
        const primary = hsl(tokens.primary);
        const backgrounds = {
            card,
            page: hsl(tokens.background),
            inset,
            currentOnCard: mix(primary, card, 0.1),
            currentOnInset: mix(primary, inset, 0.1),
        };
        const below: string[] = [];
        for (const [name, background] of Object.entries(backgrounds)) {
            const ratio = contrast(text, background);
            if (ratio < 4.5) below.push(`${name}: ${ratio.toFixed(2)}`);
        }
        expect(below).toEqual([]);
    });

    test.each(["light", "dark", "dim"] as const)(
        "an OFF switch label reaches 4.5:1 on the translucent track over the card, page, inset and a default button in %s",
        (scheme) => {
            // Switch.module.css: the unchecked track is --cf-switch-track, its label --cf-foreground.
            const tokens = chessRiddleTokens[scheme];
            const track = tokens["switch-track"].match(
                /^(hsl\([\d.]+ [\d.]+% [\d.]+%) \/ ([\d.]+)\)$/,
            );
            if (!track) throw new Error(`unparsed ${tokens["switch-track"]}`);
            const trackColor = hsl(`${track[1]})`);
            const label = hsl(tokens.foreground);
            const below: string[] = [];
            for (const surface of ["card", "background", "surface-inset", "interactive"] as const) {
                const ratio = contrast(label, mix(trackColor, hsl(tokens[surface]), +track[2]));
                if (ratio < 4.5) below.push(`${surface}: ${ratio.toFixed(2)}`);
            }
            expect(below).toEqual([]);
        },
    );

    test.each(["light", "dark", "dim"] as const)(
        "the border of an empty checkbox or radio button reaches 3:1 on every surface in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const resolved = resolvedScheme(theme, scheme);
            const border = resolved["--cf-box-border"].match(
                /^color-mix\(in srgb, var\(--mantine-color-dimmed\) (\d+)%, transparent\)$/,
            );
            if (!border) throw new Error(`unparsed ${resolved["--cf-box-border"]}`);
            const color = dimmedColor(scheme);
            const below = (
                ["card", "background", "surface-inset", "interactive", "interactive-hover"] as const
            )
                .map((name) => {
                    const surface = hsl(tokens[name]);
                    return [
                        name,
                        contrast(mix(color, surface, +border[1] / 100), surface),
                    ] as const;
                })
                .filter(([, ratio]) => ratio < 3)
                .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`);
            expect(below).toEqual([]);
        },
    );

    test.each([
        [
            "src/styles/Checkbox.module.css",
            ".input",
            /^\s*border: 2px solid var\(--cf-box-border\);/m,
        ],
        [
            "src/styles/Radio.module.css",
            ".radio:not(:checked, :disabled)",
            /^\s*border-color: var\(--cf-box-border\);/m,
        ],
    ] as const)("the empty box in %s has that border and no fill", (file, selector, border) => {
        const body = cssRuleBody(readCss(file), selector);
        expect(body).toMatch(border);
        expect(body).toMatch(/^\s*background: transparent;/m);
    });

    /** Follows variables to an opaque colour: a token, or one mixed with black or white. */
    const opaque = (value: string, variables: Record<string, string>): Rgb => {
        const reference = value.match(/^var\((--[\w-]+)\)$/);
        if (reference) {
            if (value.endsWith("-black)") || value.endsWith("-white)")) return blackOrWhite(value);
            const next = variables[reference[1]];
            if (!next) throw new Error(`missing ${value}`);
            return opaque(next, variables);
        }
        const mixed = value.match(/^color-mix\(in srgb, (hsl\([^)]+\)) (\d+)%, (black|white)\)$/);
        if (!mixed) return hsl(value);
        return mix(
            hsl(mixed[1]),
            mixed[3] === "black" ? [0, 0, 0] : [255, 255, 255],
            +mixed[2] / 100,
        );
    };

    test.each(["light", "dark", "dim"] as const)(
        "semantic text, light and outline variants and input errors reach 4.5:1 on every surface, a default button and their hue's light tint in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const resolved = resolvedScheme(theme, scheme);
            const card = hsl(tokens.card);
            const page = hsl(tokens.background);
            const palettes = {
                gold: tokens.primary,
                danger: tokens.destructive,
                success: tokens["chart-2"],
                warning: tokens.warning,
                info: tokens["chart-6"],
            } as const;
            const below: string[] = [];
            const measure = (variable: string, token: Rgb) => {
                // A light variant sits on its own hue at 10% (`-light`) over the card or the page.
                const backgrounds = {
                    card,
                    page,
                    inset: hsl(tokens["surface-inset"]),
                    // A default button labelled in the hue, at rest and under the pointer.
                    interactive: hsl(tokens.interactive),
                    interactiveHover: hsl(tokens["interactive-hover"]),
                    tintOnCard: mix(token, card, 0.1),
                    tintOnPage: mix(token, page, 0.1),
                    // A hovered light variant and a current marked move (`-light-hover`).
                    hoverTintOnCard: mix(token, card, 0.2),
                };
                const color = opaque(`var(${variable})`, resolved);
                for (const [name, background] of Object.entries(backgrounds)) {
                    const ratio = contrast(color, background);
                    if (ratio < 4.5) below.push(`${variable} on ${name}: ${ratio.toFixed(2)}`);
                }
            };
            for (const [palette, token] of Object.entries(palettes)) {
                for (const suffix of ["text", "light-color", "outline"] as const) {
                    measure(`--mantine-color-${palette}-${suffix}`, hsl(token));
                }
            }
            measure("--mantine-color-error", hsl(tokens.destructive));
            expect(below).toEqual([]);
        },
    );

    /** The variables a component's theme entry writes on its root for these props. */
    const rootVariables = (component: "Button" | "Badge", props: Record<string, string>) => {
        const styles = theme.components[component]?.styles;
        if (typeof styles !== "function") throw new Error(`no styles for ${component}`);
        return styles(theme, props, {}).root as Record<string, string>;
    };

    test.each(["light", "dark", "dim"] as const)(
        "the labels of coloured buttons reach 4.5:1 at rest and under the pointer in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const resolved = resolvedScheme(theme, scheme);
            const below: string[] = [];
            const measure = (name: string, color: Rgb, background: Rgb) => {
                const ratio = contrast(color, background);
                if (ratio < 4.5) below.push(`${name}: ${ratio.toFixed(2)}`);
            };
            const surfaces = ["card", "background", "surface-inset", "interactive"] as const;
            for (const color of ["danger", "success", "warning", "info"] as const) {
                const quiet = rootVariables("Button", { color, variant: "light" });
                const secondary = opaque(quiet["--cf-button-secondary-color"], resolved);
                const ghost = opaque(quiet["--cf-button-ghost-color"], resolved);
                measure(`${color} light`, secondary, hsl(tokens.interactive));
                measure(`${color} light hover`, secondary, hsl(tokens["interactive-hover"]));
                for (const surface of surfaces) {
                    const background = hsl(tokens[surface]);
                    measure(`${color} subtle on ${surface}`, ghost, background);
                    // Button.module.css: a hovered subtle button is --cf-muted at 80%.
                    measure(
                        `${color} subtle hover on ${surface}`,
                        secondary,
                        mix(hsl(tokens.muted), background, 0.8),
                    );
                }

                const filled = rootVariables("Button", { color, variant: "filled" });
                const variant = theme.variantColorResolver({ color, variant: "filled", theme });
                const label = opaque(
                    filled["--cf-button-foreground"].replace("var(--button-color)", variant.color),
                    resolved,
                );
                const fill = opaque(`var(--mantine-color-${color}-filled)`, resolved);
                measure(`${color} filled`, label, fill);
                const hover = resolved[`--mantine-color-${color}-filled-hover`];
                expect(variant.hover).toBe(`var(--mantine-color-${color}-filled-hover)`);
                const faded = hover.match(
                    /^color-mix\(in srgb, (hsl\([^)]+\)) (\d+)%, transparent\)$/,
                );
                if (faded) {
                    for (const surface of surfaces) {
                        measure(
                            `${color} filled hover on ${surface}`,
                            label,
                            mix(hsl(faded[1]), hsl(tokens[surface]), +faded[2] / 100),
                        );
                    }
                } else {
                    measure(`${color} filled hover`, label, opaque(hover, resolved));
                }

                // A filled badge takes the same label through --badge-color.
                const badge = rootVariables("Badge", { color, variant: "filled" });
                measure(
                    `${color} filled badge`,
                    opaque(
                        badge["--cf-badge-foreground"].replace("var(--badge-color)", variant.color),
                        resolved,
                    ),
                    fill,
                );
            }
            expect(below).toEqual([]);
        },
    );

    test.each(["light", "dark", "dim"] as const)(
        "the labels of coloured badges reach 4.5:1 on their own tint in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const resolved = resolvedScheme(theme, scheme);
            const below: string[] = [];
            for (const color of ["gold", "danger", "success", "warning", "info"] as const) {
                const badge = rootVariables("Badge", { color, variant: "light" });
                const tint = badge["--cf-badge-background"].match(/ (\d+)%, transparent\)$/);
                if (!tint) throw new Error(`unparsed ${badge["--cf-badge-background"]}`);
                const label = opaque(badge["--cf-badge-text"], resolved);
                const tone = opaque(badge["--cf-badge-tone"], resolved);
                for (const surface of ["card", "background", "surface-inset"] as const) {
                    const ratio = contrast(label, mix(tone, hsl(tokens[surface]), +tint[1] / 100));
                    if (ratio < 4.5) below.push(`${color} on ${surface}: ${ratio.toFixed(2)}`);
                }
            }
            expect(below).toEqual([]);
        },
    );

    test.each([
        ["Button", '.root[data-variant="filled"] {', "--cf-button-foreground, var(--button-color)"],
        ["Button", '.root[data-variant="default"],', "--cf-button-secondary-color"],
        ["Button", '.root[data-variant="light"] {', "--cf-button-secondary-color"],
        ["Button", '.root[data-variant="subtle"],', "--cf-button-ghost-color"],
        ["Button", '.root[data-variant="transparent"] {', "--cf-button-ghost-color"],
        ["Button", '.root[data-variant="subtle"]:hover', "--cf-button-secondary-color"],
        ["Button", '.root[data-variant="transparent"]:hover', "--cf-button-secondary-color"],
        ["Badge", '.root[data-variant="light"],', "--cf-badge-text"],
        ["Badge", '.root[data-variant="outline"] {', "--cf-badge-text"],
        ["Badge", '.root[data-variant="filled"] {', "--cf-badge-foreground, var(--badge-color)"],
    ] as const)("%s %s takes its label colour from %s", (component, selector, variable) => {
        const body = cssRuleBody(readCss(`src/styles/${component}.module.css`), selector);
        expect(body).toMatch(/^\s*color: /m);
        expect(body).toContain(` color: var(${variable});`);
    });

    test.each(["light", "dark", "dim"] as const)(
        "text on the strongest tally fill and on a trained month day reaches 4.5:1 in %s",
        (scheme) => {
            const tokens = chessRiddleTokens[scheme];
            const css = readCss("src/components/coach/CoachPage.module.css");
            const share = (selector: string) => {
                const found = cssRuleBody(css, selector).match(/ (\d+)%,\s*var\(--cf-card\)/);
                if (!found) throw new Error(`no share of the card in ${selector}`);
                return +found[1] / 100;
            };
            const card = hsl(tokens.card);
            const text = hsl(tokens.foreground);
            const fills: Record<string, Rgb> = {
                tally: mix(hsl(tokens["chart-6"]), card, share('.tallyHeat[data-level="3"]')),
            };
            const month = share(".monthTrained .dayPart");
            fills["month without an area"] = mix(hsl(tokens["muted-foreground"]), card, month);
            // Training areas take the chart colours by their place in the plan.
            for (const chart of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
                fills[`month chart-${chart}`] = mix(hsl(tokens[`chart-${chart}`]), card, month);
            }
            const below = Object.entries(fills)
                .map(([name, fill]) => [name, contrast(text, fill)] as const)
                .filter(([, ratio]) => ratio < 4.5)
                .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`);
            expect(below).toEqual([]);
        },
    );

    test("the pattern editor's red cross reads at 3:1 or better on both fixed square colours", () => {
        const css = readCss("src/components/databases/GamePatternEditor.module.css");
        const hexProp = (selector: string, property: string) => {
            const body = cssRuleBody(css, selector);
            const match = body.match(
                new RegExp("(?:^|[;\\s])" + property + ":\\s*(#[0-9a-f]{3,6})\\b", "i"),
            );
            if (!match) throw new Error(`missing fixed hex ${property} in ${selector}`);
            return hex(match[1]);
        };
        const lightSquare = hexProp(".square", "background");
        const darkSquare = hexProp(".square[data-dark]", "background");
        const bothCross = hexProp('.cross[data-colour="both"]', "color");
        expect(contrast(bothCross, lightSquare)).toBeGreaterThanOrEqual(3);
        expect(contrast(bothCross, darkSquare)).toBeGreaterThanOrEqual(3);
    });

    test("every hue a mark carries has a published text colour", () => {
        const hues = new Set(
            Object.values(ANNOTATION_INFO)
                .map(({ color }) => color)
                .filter((color) => color !== undefined && color !== "gray"),
        );
        expect([...hues].sort()).toEqual([...ANNOTATION_HUES].sort());
    });
});
