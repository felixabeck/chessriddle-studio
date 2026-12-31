import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { NAME_SEARCH_DEBOUNCE_MS } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";

export type DatabaseNameSearchSource<T extends { id: number }> = {
    /** Label of a stored id, or `undefined` when the record has no name to show. */
    lookup: (file: DatabaseHandle, id: number, signal: AbortSignal) => Promise<string | undefined>;
    /** Suggestions for typed text, newest request wins. */
    search: (file: DatabaseHandle, text: string, signal: AbortSignal) => Promise<T[]>;
    label: (record: T) => string;
};

/**
 * The text, suggestions and selection of a database name search field whose value is a record id.
 * Every lookup and suggestion request carries a version and an abort signal, so a late answer for
 * an older value, older text or another database is dropped; unmount and a database switch cancel
 * whatever is still running.
 */
export function useDatabaseNameSearch<T extends { id: number }>({
    file,
    value,
    setValue,
    source,
}: {
    file: DatabaseHandle;
    value: number | undefined;
    setValue: (value: number | undefined) => void;
    source: DatabaseNameSearchSource<T>;
}) {
    const { t } = useTranslation();
    const [text, setText] = useState("");
    const [data, setData] = useState<T[]>([]);
    const sourceRef = useRef(source);
    sourceRef.current = source;
    // A listing refresh hands over an equal handle as a new object; that is not another database.
    const fileKey = capabilityKey(file);
    const fileRef = useRef(file);
    fileRef.current = file;
    const lookupVersion = useRef(0);
    const lookupController = useRef<AbortController | null>(null);
    const searchVersion = useRef(0);
    // Set when typing clears a chosen id, so the value effect keeps the typed text instead of
    // emptying the field for the now undefined value.
    const keepTypedTextOnClear = useRef(false);
    // The id a pick or an exact match just chose; its label is already shown, so the value
    // effect does not read it again (a failed re-read would blank a label that is correct).
    const chosenId = useRef<number | undefined>(undefined);
    const searchController = useRef<AbortController | null>(null);
    const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    function cancelLookup() {
        lookupVersion.current += 1;
        lookupController.current?.abort();
        lookupController.current = null;
    }

    function cancelSearch() {
        searchVersion.current += 1;
        searchController.current?.abort();
        searchController.current = null;
        clearTimeout(searchTimer.current);
    }

    useEffect(
        () => () => {
            cancelLookup();
            cancelSearch();
        },
        [],
    );

    useEffect(() => {
        cancelLookup();
        cancelSearch();
        keepTypedTextOnClear.current = false;
        chosenId.current = undefined;
        setData([]);
    }, [fileKey]);

    useEffect(() => {
        cancelLookup();
        const version = lookupVersion.current;
        const preserveTypedText = value === undefined && keepTypedTextOnClear.current;
        keepTypedTextOnClear.current = false;
        // Consumed by every run, so it only ever describes the change that set it.
        const justChosen = value !== undefined && chosenId.current === value;
        chosenId.current = undefined;
        if (!preserveTypedText) cancelSearch();
        if (value === undefined) {
            if (!preserveTypedText) setText("");
            return;
        }
        if (justChosen) return;

        const controller = new AbortController();
        lookupController.current = controller;
        sourceRef.current
            .lookup(fileRef.current, value, controller.signal)
            .then((label) => {
                if (lookupVersion.current !== version) return;
                // No label leaves the field empty rather than naming an earlier value.
                setText(label ?? "");
            })
            .catch((cause) => {
                if (lookupVersion.current !== version) return;
                setText("");
                notifyUnlessCancelled(t("Common.Error"), cause);
            });
    }, [fileKey, t, value]);

    /** Typed text: clears a chosen value unless `match` names a suggestion, and refreshes suggestions. */
    function change(typed: string, match?: T) {
        cancelLookup();
        cancelSearch();
        const version = searchVersion.current;
        const controller = new AbortController();
        searchController.current = controller;
        setText(typed);
        if (match) {
            // Choosing the current value again starts no value effect, so it sets no marker.
            if (match.id !== value) chosenId.current = match.id;
            setValue(match.id);
        } else if (value !== undefined) {
            keepTypedTextOnClear.current = true;
            setValue(undefined);
        }
        if (typed.trim().length === 0) {
            setData([]);
            return;
        }

        searchTimer.current = setTimeout(async () => {
            if (searchVersion.current !== version || controller.signal.aborted) return;
            try {
                const records = await sourceRef.current.search(
                    fileRef.current,
                    typed,
                    controller.signal,
                );
                if (searchVersion.current === version && !controller.signal.aborted)
                    setData(records);
            } catch (cause) {
                if (searchVersion.current === version && !controller.signal.aborted) {
                    // Suggestions for earlier text must not stay pickable for this text.
                    setData([]);
                    notifyUnlessCancelled(t("Common.Error"), cause);
                }
            }
        }, NAME_SEARCH_DEBOUNCE_MS);
    }

    /** A suggestion chosen from the list. */
    function pick(record: T) {
        cancelLookup();
        cancelSearch();
        setText(sourceRef.current.label(record));
        if (record.id !== value) chosenId.current = record.id;
        setValue(record.id);
    }

    return { text, data, change, pick };
}
