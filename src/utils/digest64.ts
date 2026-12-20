/** A 64-bit non-cryptographic digest of `text` as 16 hexadecimal digits (two seeded 32-bit mixes). */
export function digest64(text: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const hex = (value: number) => (value >>> 0).toString(16).padStart(8, "0");
    return hex(h2) + hex(h1);
}

/** What `digest64` returns; a stored key is checked against it. */
export const DIGEST64 = /^[0-9a-f]{16}$/;
