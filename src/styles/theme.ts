import {
    type ActionIcon,
    type Accordion,
    type Autocomplete,
    type Badge,
    type Button,
    type Card,
    type Checkbox,
    type Combobox,
    type CSSVariablesResolver,
    createTheme,
    DEFAULT_THEME,
    defaultVariantColorsResolver,
    getPrimaryShade,
    getThemeColor,
    isLightColor,
    type Input,
    type Menu,
    type Modal,
    type Notification,
    type NumberInput,
    type Paper,
    type PasswordInput,
    type Popover,
    type Progress,
    type Radio,
    type RadioCard,
    type RangeSlider,
    type SegmentedControl,
    type Select,
    type Slider,
    type Switch,
    type Tabs,
    type Textarea,
    type TextInput,
    type Tooltip,
    type MantineColorsTuple,
    type MantineTheme,
} from "@mantine/core";
import "./fonts.css";
import buttonClasses from "./Button.module.css";
import actionIconClasses from "./ActionIcon.module.css";
import paperClasses from "./Paper.module.css";
import tabsClasses from "./Tabs.module.css";
import segmentedControlClasses from "./SegmentedControl.module.css";
import inputClasses from "./Input.module.css";
import comboboxClasses from "./Combobox.module.css";
import menuClasses from "./Menu.module.css";
import popoverClasses from "./Popover.module.css";
import checkboxClasses from "./Checkbox.module.css";
import switchClasses from "./Switch.module.css";
import badgeClasses from "./Badge.module.css";
import tooltipClasses from "./Tooltip.module.css";
import sliderClasses from "./Slider.module.css";
import progressClasses from "./Progress.module.css";
import accordionClasses from "./Accordion.module.css";
import modalClasses from "./Modal.module.css";
import notificationClasses from "./Notification.module.css";
import radioClasses from "./Radio.module.css";
import radioCardClasses from "./RadioCard.module.css";

/** Copied from ChessRiddle's executable globals.css. Keep values here, not at call sites. */
const light = {
    background: "hsl(48 29% 97.1%)",
    foreground: "hsl(0 0% 16.5%)",
    card: "hsl(0 0% 100%)",
    "card-foreground": "hsl(0 0% 16.5%)",
    popover: "hsl(0 0% 100%)",
    "popover-foreground": "hsl(0 0% 16.5%)",
    "surface-inset": "hsl(40 25% 91%)",
    primary: "hsl(45 76% 24%)",
    "primary-foreground": "hsl(0 0% 100%)",
    "primary-text": "hsl(45 76% 23.5%)",
    secondary: "hsl(40 20% 95.3%)",
    "secondary-foreground": "hsl(30 18% 25%)",
    muted: "hsl(40 22% 93%)",
    "muted-foreground": "hsl(0 0% 53.3%)",
    // Unchecked switch track: muted-foreground at 30% over whatever surface the switch sits on.
    "switch-track": "hsl(0 0% 53.3% / 0.3)",
    accent: "hsl(40 20% 95.3%)",
    "accent-foreground": "hsl(30 18% 25%)",
    destructive: "hsl(0 55% 50%)",
    "destructive-hover": "hsl(0 55% 45%)",
    "destructive-foreground": "hsl(0 0% 100%)",
    "destructive-text": "hsl(0 60% 40%)",
    border: "hsl(42 22.2% 90.6%)",
    "border-strong": "hsl(42 18% 79%)",
    input: "hsl(42 25% 88.2%)",
    ring: "hsl(45 76% 24%)",
    radius: "0.75rem",
    "chart-1": "hsl(42 60% 45%)",
    "chart-2": "hsl(135 45% 40%)",
    "move-correct": "hsl(161 94% 30%)",
    "move-incorrect": "hsl(0 72% 51%)",
    "chart-3": "hsl(0 55% 50%)",
    "chart-4": "hsl(30 25.2% 50.2%)",
    "chart-5": "hsl(43 76.5% 30.8%)",
    "chart-6": "hsl(210 50% 50%)",
    "chart-7": "hsl(280 55% 45%)",
    "chart-8": "hsl(175 55% 35%)",
    "shadow-elevated": "0 8px 24px hsl(0 0% 0% / 0.08)",
    "resize-handle": "hsl(0 0% 0% / 0.5)",
    warning: "hsl(30 80% 55%)",
    "warning-foreground": "hsl(0 0% 100%)",
    "tier-expert": "hsl(199 89% 48%)",
    "tier-skilled": "hsl(45 93% 47%)",
    "tier-apprentice": "hsl(215 14% 58%)",
    "tier-novice": "hsl(26 70% 42%)",
    "eval-bar-dark": "hsl(37 5% 23%)",
    "eval-bar-light": "hsl(37 10% 68%)",
    "eval-bar-center": "hsl(48 91% 44%)",
    interactive: "hsl(40 20% 96%)",
    "interactive-hover": "hsl(40 22% 93%)",
    "bar-hover": "hsl(40 20% 80%)",
    inset: "hsl(40 25% 50% / 0.08)",
    "square-highlight-correct": "hsl(120 50% 60% / 0.6)",
    "square-highlight-wrong": "hsl(0 80% 70% / 0.6)",
    "square-highlight-ring": "hsl(0 0% 100% / 0.8)",
    "shadow-card": "0 2px 8px rgba(0, 0, 0, 0.04)",
    "shadow-card-dark": "0 2px 8px rgba(0, 0, 0, 0.2)",
    "shadow-gold": "0 4px 12px rgba(201, 165, 78, 0.25)",
    "radius-xs": "4px",
    "radius-sm": "8px",
    "radius-md": "12px",
    "radius-lg": "16px",
    "radius-pill": "20px",
    "radius-full": "9999px",
} as const;

const dark = {
    background: "hsl(20 11.1% 5.8%)",
    foreground: "hsl(40 20.7% 88.6%)",
    card: "hsl(30 8.5% 13.5%)",
    "card-foreground": "hsl(40 20.7% 88.6%)",
    popover: "hsl(30 8.5% 13.5%)",
    "popover-foreground": "hsl(40 20.7% 88.6%)",
    "surface-inset": "hsl(30 10% 22%)",
    primary: "hsl(42 53.2% 54.7%)",
    "primary-foreground": "hsl(0 0% 4%)",
    "primary-text": "hsl(42 60% 66.5%)",
    secondary: "hsl(30 8.5% 13.5%)",
    "secondary-foreground": "hsl(40 20.7% 88.6%)",
    muted: "hsl(30 10% 17%)",
    "muted-foreground": "hsl(0 0% 53.3%)",
    // Unchecked switch track: muted-foreground at 30% over whatever surface the switch sits on.
    "switch-track": "hsl(0 0% 53.3% / 0.3)",
    accent: "hsl(30 8.5% 13.5%)",
    "accent-foreground": "hsl(42 53.2% 54.7%)",
    destructive: "hsl(0 46.8% 56.5%)",
    "destructive-hover": "hsl(0 46.8% 62%)",
    "destructive-foreground": "hsl(20 11.1% 5.8%)",
    "destructive-text": "hsl(0 80% 78.5%)",
    border: "hsl(30 10.5% 24%)",
    "border-strong": "hsl(30 10% 34%)",
    input: "hsl(30 10.5% 24%)",
    ring: "hsl(42 53.2% 54.7%)",
    radius: "0.75rem",
    "chart-1": "hsl(42 53.2% 54.7%)",
    "chart-2": "hsl(135 26.8% 48.2%)",
    "move-correct": "hsl(158 64% 52%)",
    "move-incorrect": "hsl(0 91% 71%)",
    "chart-3": "hsl(0 46.8% 56.5%)",
    "chart-4": "hsl(30 25.2% 50.2%)",
    "chart-5": "hsl(41 49.2% 36.3%)",
    "chart-6": "hsl(210 40% 55%)",
    "chart-7": "hsl(280 60% 65%)",
    "chart-8": "hsl(175 50% 52%)",
    "shadow-elevated": "0 8px 24px hsl(0 0% 0% / 0.3)",
    "resize-handle": "hsl(0 0% 0% / 0.5)",
    warning: "hsl(30 70% 50%)",
    "warning-foreground": "hsl(0 0% 100%)",
    "tier-expert": "hsl(199 89% 58%)",
    "tier-skilled": "hsl(30 90% 55%)",
    "tier-apprentice": "hsl(215 14% 68%)",
    "tier-novice": "hsl(15 50% 45%)",
    "eval-bar-dark": "hsl(37 5% 23%)",
    "eval-bar-light": "hsl(37 10% 68%)",
    "eval-bar-center": "hsl(48 91% 44%)",
    interactive: "hsl(30 10% 17.5%)",
    "interactive-hover": "hsl(30 12% 24%)",
    "bar-hover": "hsl(30 10% 38%)",
    inset: "hsl(40 20.7% 88.6% / 0.08)",
    "square-highlight-correct": "hsl(120 50% 60% / 0.6)",
    "square-highlight-wrong": "hsl(0 80% 70% / 0.6)",
    "square-highlight-ring": "hsl(0 0% 100% / 0.8)",
    "shadow-card": "0 2px 8px rgba(0, 0, 0, 0.04)",
    "shadow-card-dark": "0 2px 8px rgba(0, 0, 0, 0.2)",
    "shadow-gold": "0 4px 12px rgba(201, 165, 78, 0.25)",
    "radius-xs": "4px",
    "radius-sm": "8px",
    "radius-md": "12px",
    "radius-lg": "16px",
    "radius-pill": "20px",
    "radius-full": "9999px",
} as const;

/** Dim is a variant of dark: ChessRiddle `.dark.dim` surface and text overrides, same accents. */
const dim = {
    ...dark,
    background: "hsl(30 6% 16%)",
    foreground: "hsl(30 6% 92%)",
    card: "hsl(30 6% 22%)",
    "card-foreground": "hsl(30 6% 92%)",
    popover: "hsl(30 6% 22%)",
    "popover-foreground": "hsl(30 6% 92%)",
    "surface-inset": "hsl(30 6% 29%)",
    secondary: "hsl(30 6% 22%)",
    "secondary-foreground": "hsl(30 6% 92%)",
    muted: "hsl(30 6% 20%)",
    "muted-foreground": "hsl(30 6% 75%)",
    // Dim's light muted-foreground at 30% lifts the track over surface-inset (29%) to 4.3:1 under
    // the foreground OFF label (f-20261204-02). 20% keeps it at >= 4.5:1 on every surface up to 33%.
    "switch-track": "hsl(30 6% 75% / 0.2)",
    accent: "hsl(30 6% 22%)",
    "primary-text": "hsl(44 75% 77%)",
    "destructive-text": "hsl(0 80% 84.5%)",
    border: "hsl(30 6% 33%)",
    "border-strong": "hsl(30 6% 42%)",
    input: "hsl(30 6% 33%)",
    "shadow-elevated": "0 8px 24px hsl(0 0% 0% / 0.5)",
    "eval-bar-dark": "hsl(30 5% 14%)",
    interactive: "hsl(30 6% 25%)",
    "interactive-hover": "hsl(30 6% 31%)",
    // Warm step above dim surface-inset (29%) while keeping foreground at >= 4.5:1 (5.05:1).
    "bar-hover": "hsl(30 6% 38%)",
    inset: "hsl(30 6% 92% / 0.08)",
} as const;

/** The Coach comment colour per scheme (`--cf-coach-comment`). */
const COACH_COMMENT_COLOR = {
    light: "hsl(217 44% 41%)",
    dark: "hsl(215 48% 67%)",
    dim: "hsl(215 55% 78%)",
} as const;

export const chessRiddleTokens = { light, dark, dim } as const;
export type ChessRiddleScheme = keyof typeof chessRiddleTokens;

/** The hues of the move-quality marks (`ANNOTATION_INFO` in `src/utils/annotation.ts`). */
export const ANNOTATION_HUES = ["cyan", "teal", "lime", "yellow", "orange", "red"] as const;
export type AnnotationHue = (typeof ANNOTATION_HUES)[number];

function isAnnotationHue(color: string): color is AnnotationHue {
    return (ANNOTATION_HUES as readonly string[]).includes(color);
}

/**
 * The palette shade of a mark's light-scheme text and how much of it is left after mixing with
 * black. Each hue keeps as much of its colour as 4.5:1 allows on the darkest background, the 10%
 * gold fill over an inset block, so a marked move stands out from the dark text around it. Yellow
 * stays at shade 6: its darker shades turn into the orange of `?`.
 */
const LIGHT_ANNOTATION_TEXT: Record<AnnotationHue, { shade: number; share: number }> = {
    cyan: { shade: 9, share: 92 },
    teal: { shade: 9, share: 86 },
    lime: { shade: 9, share: 71 },
    yellow: { shade: 6, share: 50 },
    orange: { shade: 7, share: 64 },
    red: { shade: 9, share: 91 },
};

/**
 * Text in a mark's hue keeps its meaning (DESIGN.md) but must read at WCAG AA 4.5:1 on the card,
 * the surface-inset variation blocks and the 10% gold current-move fill. Light takes
 * `LIGHT_ANNOTATION_TEXT`, dark shade 3. Dim uses the dark shade except red, which falls below
 * 4.5:1 on the 10% gold fill over dim inset and is mixed toward white.
 */
function annotationTextShade(hue: AnnotationHue, scheme: ChessRiddleScheme) {
    if (scheme === "light") {
        const { shade, share } = LIGHT_ANNOTATION_TEXT[hue];
        return `color-mix(in srgb, var(--mantine-color-${hue}-${shade}) ${share}%, black)`;
    }
    if (scheme === "dim" && hue === "red") {
        return "color-mix(in srgb, var(--mantine-color-red-3) 85%, white)";
    }
    return `var(--mantine-color-${hue}-3)`;
}

/** The palettes a mark's board badge or active Annotate button fills: its hue, gray without one. */
export const ANNOTATION_FILLS = [...ANNOTATION_HUES, "gray"] as const;
export type AnnotationFill = (typeof ANNOTATION_FILLS)[number];

/**
 * The glyph or label drawn on a mark's filled colour: black or white, whichever contrasts more with
 * the filled shade (`primaryShade`, light 8 and dark 4). White on these light hues measured down to
 * 1.43:1 (f-20261124-01), and no darker shade lifts yellow above 3:1 under white (d-20261124-03).
 * `isLightColor`'s default threshold is the luminance at which black and white contrast equally.
 */
function annotationFillForeground(
    theme: MantineTheme,
    fill: AnnotationFill,
    scheme: ChessRiddleScheme,
) {
    return isLightColor(
        theme.colors[fill][getPrimaryShade(theme, scheme === "light" ? "light" : "dark")],
    )
        ? "var(--mantine-color-black)"
        : "var(--mantine-color-white)";
}

/** The semantic palettes and the token each one is built from. */
const SEMANTIC_PALETTE_TOKENS = {
    gold: "primary",
    danger: "destructive",
    success: "chart-2",
    warning: "warning",
    info: "chart-6",
} as const;
type SemanticPalette = keyof typeof SEMANTIC_PALETTE_TOKENS;

function isSemanticPalette(color: string): color is SemanticPalette {
    return Object.hasOwn(SEMANTIC_PALETTE_TOKENS, color);
}

/**
 * How much of each semantic hue its text keeps (100 = the exact token), mixed with black in light
 * and with white in dark and Dim. Text in these hues (`c="success"`, button labels, light and
 * outline variants) must read at WCAG AA 4.5:1 on the card, the page, inset blocks, a default
 * button at rest and hovered, the hue's own 10% light-variant tint over the card or the page, and
 * the 20% tint of a hovered light variant over the card.
 * Each share is the least change that clears them all, in steps of 5; `theme.test.ts` measures
 * them. Red has no share: its text is ChessRiddle's `destructive-text` token.
 */
const SEMANTIC_TEXT_SHARE: Record<
    ChessRiddleScheme,
    Record<Exclude<SemanticPalette, "danger">, number>
> = {
    light: { gold: 100, success: 75, warning: 65, info: 80 },
    dark: { gold: 100, success: 75, warning: 75, info: 70 },
    dim: { gold: 70, success: 50, warning: 55, info: 50 },
};

function textMix(color: string, share: number, scheme: ChessRiddleScheme) {
    if (share === 100) return color;
    return `color-mix(in srgb, ${color} ${share}%, ${scheme === "light" ? "black" : "white"})`;
}

function semanticTextColor(palette: SemanticPalette, scheme: ChessRiddleScheme) {
    const tokens = chessRiddleTokens[scheme];
    if (palette === "danger") return tokens["destructive-text"];
    return textMix(
        tokens[SEMANTIC_PALETTE_TOKENS[palette]],
        SEMANTIC_TEXT_SHARE[scheme][palette],
        scheme,
    );
}

/**
 * The label of a green or orange badge, published as `--cf-badge-<palette>-text`. A badge tints its
 * background with 20% of its hue, twice a light variant's tint, and an orange one takes chart-4, so
 * the text shades above fall below 4.5:1 there. Red, info and gold badges take the
 * `destructive-text` and `primary-text` tokens.
 */
const BADGE_TEXT_SHARE: Record<ChessRiddleScheme, Record<"success" | "warning", number>> = {
    light: { success: 70, warning: 65 },
    dark: { success: 60, warning: 55 },
    dim: { success: 40, warning: 40 },
};

/** A badge's hue (border and tint) and its readable label. */
function badgeColors(color: string, theme: MantineTheme) {
    switch (color.split(".")[0]) {
        case "gray":
            return { tone: "var(--mantine-color-dimmed)", text: "var(--mantine-color-dimmed)" };
        case "gold":
            return { tone: "var(--cf-primary)", text: "var(--cf-primary-text)" };
        case "info":
            return { tone: "var(--cf-chart-1)", text: "var(--cf-primary-text)" };
        case "danger":
            return { tone: "var(--cf-destructive)", text: "var(--cf-destructive-text)" };
        case "success":
            return { tone: "var(--cf-chart-2)", text: "var(--cf-badge-success-text)" };
        case "warning":
            return { tone: "var(--cf-chart-4)", text: "var(--cf-badge-warning-text)" };
        default: {
            const tone = getThemeColor(color, theme);
            return { tone, text: tone };
        }
    }
}

function schemeVariables(theme: MantineTheme, scheme: ChessRiddleScheme) {
    const tokens = chessRiddleTokens[scheme];
    const variables: Record<string, string> = Object.fromEntries(
        Object.entries(tokens).map(([name, value]) => [`--cf-${name}`, value]),
    );
    Object.assign(variables, {
        "--mantine-color-body": tokens.background,
        "--mantine-color-text": tokens.foreground,
        // The copied muted token stays exact. Secondary text reads at AA 4.5:1 on the card, the
        // page, inset blocks and the opaque row hover; a gold-tinted row needs the foreground.
        "--mantine-color-dimmed":
            scheme === "light"
                ? "hsl(0 0% 40%)"
                : `color-mix(in srgb, ${tokens["muted-foreground"]} 62%, ${tokens.foreground})`,
        "--mantine-color-placeholder": "var(--mantine-color-dimmed)",
        "--mantine-color-default": tokens.interactive,
        "--mantine-color-default-hover": tokens["interactive-hover"],
        "--mantine-color-default-color": tokens.foreground,
        "--mantine-color-default-border": tokens.border,
        // Input error messages are text on the card: the readable danger shade, not the token.
        "--mantine-color-error": semanticTextColor("danger", scheme),
        "--mantine-color-anchor": tokens.primary,
        "--mantine-color-disabled": tokens.muted,
        "--mantine-color-disabled-color": "var(--mantine-color-dimmed)",
        "--mantine-color-disabled-border": tokens.border,
    });
    for (const palette of Object.keys(SEMANTIC_PALETTE_TOKENS) as SemanticPalette[]) {
        const color = tokens[SEMANTIC_PALETTE_TOKENS[palette]];
        const text = semanticTextColor(palette, scheme);
        Object.assign(variables, {
            [`--mantine-color-${palette}-filled`]: color,
            // The dark label of a red button falls below 4.5:1 on a faded fill, so red has its own.
            [`--mantine-color-${palette}-filled-hover`]:
                palette === "danger"
                    ? tokens["destructive-hover"]
                    : `color-mix(in srgb, ${color} 90%, transparent)`,
            [`--mantine-color-${palette}-light`]: `color-mix(in srgb, ${color} 10%, transparent)`,
            [`--mantine-color-${palette}-light-hover`]: `color-mix(in srgb, ${color} 20%, transparent)`,
            [`--mantine-color-${palette}-light-color`]: text,
            [`--mantine-color-${palette}-outline`]: text,
            [`--mantine-color-${palette}-outline-hover`]: `color-mix(in srgb, ${color} 10%, transparent)`,
            [`--mantine-color-${palette}-text`]: text,
        });
    }
    for (const palette of ["success", "warning"] as const) {
        variables[`--cf-badge-${palette}-text`] = textMix(
            tokens[palette === "success" ? "chart-2" : "chart-4"],
            BADGE_TEXT_SHARE[scheme][palette],
            scheme,
        );
    }
    for (const hue of ANNOTATION_HUES) {
        variables[`--cf-annotation-${hue}-text`] = annotationTextShade(hue, scheme);
    }
    // The open-variation mark and its count: the warm brown chart-4 hue, which no
    // move-quality mark uses, shaded to read as text at 4.5:1 on the card, the page
    // and the inset variation blocks. Light mixes 75% with black so the mark still
    // clears inset; Dim inset is lighter than dark, so the mix leans further toward white.
    variables["--cf-open-variation"] = textMix(
        tokens["chart-4"],
        { light: 75, dark: 70, dim: 55 }[scheme],
        scheme,
    );
    // A Coach comment and the icon on a Coach variation: a muted blue-grey that no
    // move-quality mark uses, at 4.5:1 on the card, the page and the inset variation blocks.
    variables["--cf-coach-comment"] = COACH_COMMENT_COLOR[scheme];
    // The border of an empty checkbox or radio button, the only sign that it can be ticked: 3:1 on
    // the card, the page, inset blocks and a default button at rest and hovered.
    variables["--cf-box-border"] =
        "color-mix(in srgb, var(--mantine-color-dimmed) 80%, transparent)";
    for (const fill of ANNOTATION_FILLS) {
        variables[`--cf-annotation-${fill}-on-fill`] = annotationFillForeground(
            theme,
            fill,
            scheme,
        );
    }
    return variables;
}

export const appCssVariablesResolver: CSSVariablesResolver = (theme) => ({
    variables: {},
    light: schemeVariables(theme, "light"),
    dark: schemeVariables(theme, "dark"),
});

const DIM_SELECTOR = ':root[data-mantine-color-scheme="dark"][data-cf-theme-variant="dim"]';

const darkMantineScale: MantineColorsTuple = [
    dark.foreground,
    "#c8c0b4",
    dark["muted-foreground"],
    dark["border-strong"],
    dark.border,
    dark["surface-inset"],
    dark.card,
    dark.background,
    "#0d0b0a",
    "#0a0908",
];

/** Mantine `colors.dark` rebuilt from dim surface tokens. */
const dimMantineScale: MantineColorsTuple = [
    dim.foreground,
    "hsl(30 6% 84%)",
    dim["muted-foreground"],
    dim["border-strong"],
    dim.border,
    dim["surface-inset"],
    dim.card,
    dim.background,
    "hsl(30 6% 12%)",
    "hsl(30 6% 9%)",
];

/** Variables whose dim value differs from dark, including Mantine's dark scale. */
export function dimCssVariableOverrides(theme: MantineTheme): Record<string, string> {
    const darkVariables = schemeVariables(theme, "dark");
    const dimVariables = schemeVariables(theme, "dim");
    const overrides: Record<string, string> = {};
    for (const [name, value] of Object.entries(dimVariables)) {
        if (darkVariables[name] !== value) {
            overrides[name] = value;
        }
    }
    dimMantineScale.forEach((value, index) => {
        if (value !== darkMantineScale[index]) {
            overrides[`--mantine-color-dark-${index}`] = value;
        }
    });
    return overrides;
}

export function dimThemeCss(theme: MantineTheme): string {
    const declarations = Object.entries(dimCssVariableOverrides(theme))
        .map(([name, value]) => `${name}: ${value};`)
        .join(" ");
    return `${DIM_SELECTOR} { ${declarations} }`;
}

/** Media-query em uses the initial font size, so scale it with the app's root font. */
export function scaleBreakpoint(widthEm: number, fontSize: number): string {
    return `${Number((widthEm * (fontSize / 100)).toFixed(10))}em`;
}

/** Shades 8 (light) and 4 (dark) are the exact semantic colours. Named board palettes stay default. */
function semanticPalette(light: string, dark: string): MantineColorsTuple {
    return [
        `color-mix(in srgb, ${light} 8%, white)`,
        `color-mix(in srgb, ${light} 16%, white)`,
        `color-mix(in srgb, ${light} 32%, white)`,
        `color-mix(in srgb, ${dark} 80%, white)`,
        dark,
        `color-mix(in srgb, ${dark} 90%, black)`,
        `color-mix(in srgb, ${light} 80%, white)`,
        `color-mix(in srgb, ${light} 90%, white)`,
        light,
        `color-mix(in srgb, ${light} 80%, black)`,
    ];
}

/** Sole application theme factory. Only behavioural preferences are injected here.
 * Mantine's extend is an identity function. Type-check its input directly to avoid importing
 * every control implementation at startup. Restore the calls if Mantine adds runtime work. */
export function createAppTheme({
    spellCheck,
    fontSize,
}: {
    spellCheck: boolean;
    fontSize: number;
}) {
    const light = chessRiddleTokens.light;
    const dark = chessRiddleTokens.dark;
    const inputClassNames = { input: inputClasses.input };
    return createTheme({
        primaryColor: "gold",
        // Switches, checkboxes and radios are clickable including their labels.
        cursorType: "pointer",
        primaryShade: { light: 8, dark: 4 },
        variantColorResolver: (input) => {
            const resolved = defaultVariantColorsResolver(input);
            const color = input.color ?? "gold";
            if (input.variant === "filled" && color === "gold") {
                return { ...resolved, color: "var(--cf-primary-foreground)" };
            }
            if (input.variant === "filled" && color === "danger") {
                return { ...resolved, color: "var(--cf-destructive-foreground)" };
            }
            if (
                input.variant === "filled" &&
                (color === "success" || color === "warning" || color === "info")
            ) {
                // White stays below 4.5:1 on these fills in every scheme; black clears 5:1.
                return { ...resolved, color: "var(--mantine-color-black)" };
            }
            if (input.variant === "filled" && isAnnotationHue(color)) {
                // Every filled control in a mark hue (today only the active Annotate button) takes
                // the mark's on-fill foreground. The darker default hover shade drops black under
                // 4.5:1 for cyan, teal and red in light, so the hover fades the fill toward the
                // surface the way gold's does.
                return {
                    ...resolved,
                    hover: `color-mix(in srgb, var(--mantine-color-${color}-filled) 90%, transparent)`,
                    color: `var(--cf-annotation-${color}-on-fill)`,
                };
            }
            return resolved;
        },
        fontFamily: 'Inter, "Inter Fallback", system-ui, sans-serif',
        fontFamilyMonospace: '"JetBrains Mono", "JetBrains Mono Fallback", monospace',
        fontSizes: { xs: "0.75rem", sm: "0.875rem", md: "1rem", lg: "1.125rem", xl: "1.25rem" },
        lineHeights: { xs: "1.5", sm: "1.625", md: "1.625", lg: "1.375", xl: "1.375" },
        headings: {
            fontFamily: 'Inter, "Inter Fallback", system-ui, sans-serif',
            fontWeight: "600",
            sizes: {
                h1: { fontSize: "2.25rem", fontWeight: "700", lineHeight: "1.25" },
                h2: { fontSize: "1.875rem", fontWeight: "700", lineHeight: "1.25" },
                h3: { fontSize: "1.5rem", fontWeight: "700", lineHeight: "1.25" },
                h4: { fontSize: "1.25rem", lineHeight: "1.375" },
                h5: { fontSize: "1.125rem", lineHeight: "1.375" },
                h6: { fontSize: "0.875rem", lineHeight: "1.5" },
            },
        },
        radius: {
            xs: light["radius-xs"],
            sm: light["radius-sm"],
            md: light["radius-md"],
            lg: light["radius-lg"],
            xl: light["radius-full"],
        },
        defaultRadius: "lg",
        shadows: {
            xs: "var(--cf-shadow-card)",
            sm: "var(--cf-shadow-card)",
            md: "var(--cf-shadow-elevated)",
            lg: "var(--cf-shadow-elevated)",
            xl: "var(--cf-shadow-elevated)",
        },
        breakpoints: Object.fromEntries(
            Object.entries(DEFAULT_THEME.breakpoints).map(([key, value]) => [
                key,
                scaleBreakpoint(Number.parseFloat(value), fontSize),
            ]),
        ),
        colors: {
            gold: semanticPalette(light.primary, dark.primary),
            danger: semanticPalette(light.destructive, dark.destructive),
            success: semanticPalette(light["chart-2"], dark["chart-2"]),
            warning: semanticPalette(light.warning, dark.warning),
            info: semanticPalette(light["chart-6"], dark["chart-6"]),
            dark: darkMantineScale,
        },
        components: {
            Button: {
                // Mantine fills a button without a variant but leaves out `data-variant`, which the
                // filled rules in Button.module.css match.
                defaultProps: { variant: "filled" },
                classNames: { root: buttonClasses.root, label: buttonClasses.label },
                styles: (_theme, props) => {
                    const color = props.color?.split(".")[0] ?? "gold";
                    const accent = color === "gold" || color === "gray";
                    const tone = accent ? "var(--cf-primary)" : getThemeColor(props.color!, _theme);
                    // The exact hue is for borders; as text it misses 4.5:1.
                    const text = isSemanticPalette(color)
                        ? `var(--mantine-color-${color}-text)`
                        : tone;
                    return {
                        root: {
                            "--cf-button-tone": tone,
                            "--cf-button-foreground":
                                color === "gold"
                                    ? "var(--cf-primary-foreground)"
                                    : color === "danger"
                                      ? "var(--cf-destructive-foreground)"
                                      : "var(--button-color)",
                            "--cf-button-secondary-color": accent ? "var(--cf-foreground)" : text,
                            "--cf-button-ghost-color": accent
                                ? "color-mix(in srgb, var(--cf-foreground) 70%, transparent)"
                                : text,
                            "--cf-button-shadow":
                                color === "gold" ? "var(--cf-shadow-gold)" : "none",
                        },
                    };
                },
            } satisfies Parameters<typeof Button.extend>[0],
            ActionIcon: {
                defaultProps: { variant: "transparent", color: "gray" },
                classNames: { root: actionIconClasses.root },
                vars: (_theme, props) =>
                    props.color === "gray"
                        ? { root: { "--ai-color": "var(--cf-foreground)" } }
                        : { root: {} },
            } satisfies Parameters<typeof ActionIcon.extend>[0],
            Card: { classNames: { root: paperClasses.root } } satisfies Parameters<
                typeof Card.extend
            >[0],
            Paper: { classNames: { root: paperClasses.root } } satisfies Parameters<
                typeof Paper.extend
            >[0],
            Tabs: { classNames: tabsClasses } satisfies Parameters<typeof Tabs.extend>[0],
            SegmentedControl: { classNames: segmentedControlClasses } satisfies Parameters<
                typeof SegmentedControl.extend
            >[0],
            Radio: { classNames: { radio: radioClasses.radio } } satisfies Parameters<
                typeof Radio.extend
            >[0],
            RadioCard: { classNames: { card: radioCardClasses.card } } satisfies Parameters<
                typeof RadioCard.extend
            >[0],
            Input: {
                classNames: inputClassNames,
                defaultProps: {
                    // Mantine forwards the native attribute but omits it from its generic Input type.
                    // @ts-expect-error Mantine forwards native input attributes.
                    spellCheck,
                },
            } satisfies Parameters<typeof Input.extend>[0],
            InputWrapper: {
                classNames: { label: inputClasses.label, description: inputClasses.description },
            },
            TextInput: {
                defaultProps: { spellCheck },
                classNames: inputClassNames,
            } satisfies Parameters<typeof TextInput.extend>[0],
            Textarea: {
                defaultProps: { spellCheck },
                classNames: inputClassNames,
            } satisfies Parameters<typeof Textarea.extend>[0],
            Autocomplete: {
                defaultProps: { spellCheck },
                // Its Combobox resolves classNames under the "Autocomplete" selector, so the
                // shared option styles reach it only through this entry, as for Select.
                classNames: { ...comboboxClasses, ...inputClassNames },
            } satisfies Parameters<typeof Autocomplete.extend>[0],
            NumberInput: { classNames: inputClassNames } satisfies Parameters<
                typeof NumberInput.extend
            >[0],
            PasswordInput: { classNames: inputClassNames } satisfies Parameters<
                typeof PasswordInput.extend
            >[0],
            // Style the dates package without pulling its calendar into the startup bundle.
            DateInput: { classNames: inputClassNames },
            Select: {
                classNames: { ...comboboxClasses, input: inputClasses.trigger },
            } satisfies Parameters<typeof Select.extend>[0],
            Combobox: { classNames: comboboxClasses } satisfies Parameters<
                typeof Combobox.extend
            >[0],
            Menu: { classNames: menuClasses } satisfies Parameters<typeof Menu.extend>[0],
            Popover: { classNames: popoverClasses } satisfies Parameters<typeof Popover.extend>[0],
            Checkbox: { classNames: checkboxClasses } satisfies Parameters<
                typeof Checkbox.extend
            >[0],
            Switch: { classNames: switchClasses } satisfies Parameters<typeof Switch.extend>[0],
            Badge: {
                defaultProps: { variant: "light", color: "gray" },
                classNames: badgeClasses,
                styles: (_theme, props) => {
                    const color = props.color?.split(".")[0] ?? "gold";
                    const { tone, text } = badgeColors(props.color ?? "gold", _theme);
                    return {
                        root: {
                            "--cf-badge-tone": tone,
                            "--cf-badge-text": text,
                            "--cf-badge-background":
                                color === "gray"
                                    ? "var(--cf-muted)"
                                    : color === "gold"
                                      ? "color-mix(in srgb, var(--cf-primary) 10%, transparent)"
                                      : "color-mix(in srgb, var(--cf-badge-tone) 20%, transparent)",
                            "--cf-badge-border":
                                color === "gray"
                                    ? "transparent"
                                    : `color-mix(in srgb, var(--cf-badge-tone) ${color === "gold" ? 20 : 30}%, transparent)`,
                            "--cf-badge-foreground":
                                color === "gold"
                                    ? "var(--cf-primary-foreground)"
                                    : "var(--badge-color)",
                        },
                    };
                },
            } satisfies Parameters<typeof Badge.extend>[0],
            Tooltip: { classNames: tooltipClasses } satisfies Parameters<typeof Tooltip.extend>[0],
            Slider: { classNames: sliderClasses } satisfies Parameters<typeof Slider.extend>[0],
            RangeSlider: { classNames: sliderClasses } satisfies Parameters<
                typeof RangeSlider.extend
            >[0],
            Progress: { classNames: progressClasses } satisfies Parameters<
                typeof Progress.extend
            >[0],
            Accordion: { classNames: accordionClasses } satisfies Parameters<
                typeof Accordion.extend
            >[0],
            Modal: { classNames: modalClasses } satisfies Parameters<typeof Modal.extend>[0],
            Notification: { classNames: notificationClasses } satisfies Parameters<
                typeof Notification.extend
            >[0],
        },
    });
}
