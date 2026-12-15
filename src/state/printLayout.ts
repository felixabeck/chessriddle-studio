import { z } from "zod";

export const PRINT_SIZES = ["small", "medium", "large"] as const;
export type PrintSize = (typeof PRINT_SIZES)[number];

/** How a printed game is laid out: the Print dialog's options, remembered between prints. */
export type PrintLayout = {
    columns: 1 | 2;
    variations: boolean;
    diagrams: boolean;
    boardSize: PrintSize;
    textSize: PrintSize;
    pageNumbers: boolean;
};

export const PRINT_LAYOUT_DEFAULT: PrintLayout = {
    columns: 2,
    variations: true,
    diagrams: true,
    boardSize: "medium",
    textSize: "medium",
    pageNumbers: true,
};

const size = z.enum(PRINT_SIZES);

/**
 * Each field falls back to its own default when it is missing or unreadable, so a value stored by
 * an older or newer version keeps every option it can still read.
 */
export const printLayoutSchema: z.ZodType<PrintLayout, z.ZodTypeDef, unknown> = z.object({
    columns: z.union([z.literal(1), z.literal(2)]).catch(PRINT_LAYOUT_DEFAULT.columns),
    variations: z.boolean().catch(PRINT_LAYOUT_DEFAULT.variations),
    diagrams: z.boolean().catch(PRINT_LAYOUT_DEFAULT.diagrams),
    boardSize: size.catch(PRINT_LAYOUT_DEFAULT.boardSize),
    textSize: size.catch(PRINT_LAYOUT_DEFAULT.textSize),
    pageNumbers: z.boolean().catch(PRINT_LAYOUT_DEFAULT.pageNumbers),
});
