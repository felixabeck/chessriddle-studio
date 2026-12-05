/**
 * Characters of `value` as the native side counts them (`chars().count()`): Unicode code points,
 * not UTF-16 units. Its own module so a component counts without loading a domain module.
 */
export function charCount(value: string): number {
    let count = 0;
    for (const _ of value) {
        count += 1;
    }
    return count;
}
