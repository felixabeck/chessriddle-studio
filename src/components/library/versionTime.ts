import { localTimestamp } from "@/utils/format";

/** A file-name-safe local timestamp ("2026-12-01 14.05") for a copy's name. */
export function versionNameStamp(createdAt: string): string {
    return localTimestamp(createdAt).replace(":", ".");
}
