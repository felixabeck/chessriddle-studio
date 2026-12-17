import { z } from "zod";

const HEX_COLOR = /^#[0-9a-f]{6}$/;

/** A `#rrggbb` colour; upper-case digits are stored lower-case. */
export const hexColorSchema = z
    .string()
    .transform((value) => value.toLowerCase())
    .pipe(z.string().regex(HEX_COLOR));

/** Returns the lower-case colour when `value` is a complete `#rrggbb` colour, otherwise null. */
export function parseHexColor(value: string): string | null {
    const parsed = hexColorSchema.safeParse(value.trim());
    return parsed.success ? parsed.data : null;
}
