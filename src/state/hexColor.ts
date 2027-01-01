import { z } from "zod";

const HEX_COLOR = /^#[0-9a-f]{6}$/;

/** A `#rrggbb` colour; upper-case digits are stored lower-case. */
export const hexColorSchema = z
    .string()
    .transform((value) => value.toLowerCase())
    .pipe(z.string().regex(HEX_COLOR));

const LENIENT_HEX_COLOR = /^#?(?:[0-9a-f]{6}|[0-9a-f]{3})$/;

/** Returns the lower-case colour when `value` is a complete `#rrggbb` colour, otherwise null. */
export function parseHexColor(value: string): string | null {
    const parsed = hexColorSchema.safeParse(value.trim());
    return parsed.success ? parsed.data : null;
}

/** Accepts `#rrggbb`, `rrggbb`, `#rgb`, or `rgb` (expanding 3-digit shorthands) on commit. */
export function parseLenientHexColor(value: string): string | null {
    const normalized = value.trim().toLowerCase();
    if (!LENIENT_HEX_COLOR.test(normalized)) return null;
    const digits = normalized.startsWith("#") ? normalized.slice(1) : normalized;
    if (digits.length === 3) {
        return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`;
    }
    return `#${digits}`;
}
