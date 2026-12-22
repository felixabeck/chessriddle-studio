/**
 * The folders a Move dialog offers: the root first, then the other folders by their path. The
 * item's current place is left out, and for a folder the folder itself and everything below it.
 */
export function moveDestinations<Destination extends { key: string; label: string }>(
    root: Destination,
    folders: readonly Destination[],
    { current, blocked }: { current: string; blocked: ReadonlySet<string> },
): Destination[] {
    return [
        root,
        ...folders
            .filter((folder) => !blocked.has(folder.key))
            .sort((left, right) => left.label.localeCompare(right.label)),
    ].filter((entry) => entry.key !== current);
}
