import { atom, useSetAtom } from "jotai";
import { useEffect } from "react";
import { useSWRConfig } from "swr";
import type { WorkspaceListingCache } from "@/utils/workspaceListing";

/**
 * The application's listing cache, for work that is not rendered but adds a file to the
 * Library, such as the Coach creating a repertoire file (d-20261220-20). Held only while the app
 * is mounted; never persisted.
 */
export const libraryListingCacheAtom = atom<WorkspaceListingCache | null>(null);

/** Mounted application-wide, next to the other listing refreshes. */
export function useLibraryListingCache() {
    const { cache, mutate } = useSWRConfig();
    const setListingCache = useSetAtom(libraryListingCacheAtom);
    useEffect(() => {
        setListingCache({ cache, mutate });
        return () => setListingCache(null);
    }, [cache, mutate, setListingCache]);
}
