import type { Key, SWRConfiguration } from "swr";
import useSWRImmutable from "swr/immutable";

/**
 * A read that runs again when its database changes, while the answer before stays shown: the
 * view keeps its filters, its open menus and its scroll position. `key` names the content and
 * `subject` what it is about, for example one player in one database. The answer about another
 * subject is never returned. `isLoading` stays true while an older answer is shown. `reread` reads
 * the same key again.
 */
export function useSameSubjectSWR<K extends Key, Data>(
    key: K,
    subject: string,
    read: (key: NonNullable<K>) => Promise<Data>,
    options?: Pick<SWRConfiguration, "shouldRetryOnError" | "onError">,
) {
    const { data, isLoading, error, mutate } = useSWRImmutable(
        key,
        async (requested: NonNullable<K>) => ({ subject, answer: await read(requested) }),
        { ...options, keepPreviousData: true },
    );
    return {
        data: data?.subject === subject ? data.answer : undefined,
        isLoading,
        error: error as unknown,
        reread: () => void mutate(),
    };
}
