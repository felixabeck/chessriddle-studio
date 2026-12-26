/*
 * How a Library file is named and told apart from others of its name. Its own module, without
 * imports: the repertoire index is part of the start of the app and must not bring the Library's
 * projection (`libraryData.ts`) with it.
 */

/** "Openings / White": the path of the entry `name` in the folder at path `parent` ("" for the root). */
export function childPath(parent: string, name: string): string {
    return parent ? `${parent} / ${name}` : name;
}

/** `files`, each with the label that tells it apart: its name, or its path when the name repeats. */
export function withLabels<F extends { name: string; path: string }>(
    files: readonly F[],
): (F & { label: string })[] {
    const uses = new Map<string, number>();
    for (const { name } of files) uses.set(name, (uses.get(name) ?? 0) + 1);
    return files.map((file) => ({
        ...file,
        label: uses.get(file.name) === 1 ? file.name : file.path,
    }));
}
