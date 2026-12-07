import tableSetCatalogDocument from "@/catalogs/tablebases.json?raw";
import tableSetCatalogSignature from "@/catalogs/tablebases.json.minisig?raw";
import { z } from "zod";
import { loadSignedCatalog } from "@/utils/signedCatalog";

/** One downloadable endgame table set of the bundled, detached-signed catalog. */
const tableSetSchema = z.object({
    id: z.string().regex(/^[a-z0-9-]{1,32}$/),
    title: z.string().min(1).max(200),
    description: z.string().max(1000),
    size: z.number().int().positive(),
    downloadLink: z.string().url(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    signature: z.string().min(1),
});

export type DownloadableTableSet = z.infer<typeof tableSetSchema>;

/** The extension every downloaded set file carries: `<set id>.tables`. */
export function tableSetFileName(id: string): string {
    return `${id}.tables`;
}

export function tableSetProgressId(id: string): string {
    return `endgame-table-set:${id}`;
}

/** Throws `CatalogVerificationError` when the catalog's signature does not verify. */
export async function getTableSetCatalog(): Promise<DownloadableTableSet[]> {
    return await loadSignedCatalog(
        tableSetCatalogDocument,
        tableSetCatalogSignature,
        z.array(tableSetSchema),
    );
}
