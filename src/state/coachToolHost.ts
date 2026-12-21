import { atom, useSetAtom } from "jotai";
import { useEffect } from "react";
import { useSWRConfig } from "swr";
import type { WorkspaceListingCache } from "@/utils/workspaceListing";

/** Shows a route of the app, as a link to it would. */
export type StudioNavigate = (target: {
    to: string;
    search?: Record<string, string>;
}) => Promise<unknown>;

/**
 * What the Coach's tools that the window serves need from the mounted app (d-20261220-20): the
 * listing cache, so a file the Coach creates shows in the Library, and navigation, so what it
 * opens is shown. Held only while the app is mounted; never persisted.
 */
export type CoachToolHost = {
    listingCache: WorkspaceListingCache;
    navigate: StudioNavigate;
};

export const coachToolHostAtom = atom<CoachToolHost | null>(null);

/** Mounted application-wide, with the app's router. */
export function useCoachToolHost(navigate: StudioNavigate) {
    const { cache, mutate } = useSWRConfig();
    const setHost = useSetAtom(coachToolHostAtom);
    useEffect(() => {
        setHost({ listingCache: { cache, mutate }, navigate });
        return () => setHost(null);
    }, [cache, mutate, navigate, setHost]);
}
