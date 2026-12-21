import { warn } from "@/platform/native";
import i18n from "@/i18n";
import equal from "fast-deep-equal";
import { atom, type WritableAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type {
    AsyncStorage,
    AsyncStringStorage,
    SyncStorage,
    SyncStringStorage,
} from "jotai/vanilla/utils/atomWithStorage";
import { z } from "zod";
import {
    decodeCompressedOrJson,
    deserializeStorageValue,
    serializeStorageValue,
} from "./store/debouncedStorage";
import { reportPersistError } from "./persistError";
import { storageErrorCause } from "./storageError";

/** Keep the underlying atom's mount, subscription and write contracts intact. */
export function initializeBeforeUse<Value, Args extends unknown[], Result>(
    stored: WritableAtom<Value, Args, Result>,
    initialize: () => void,
) {
    return atom(
        (get) => {
            initialize();
            return get(stored);
        },
        (_get, set, ...args: Args) => {
            initialize();
            return set(stored, ...args);
        },
    );
}

/** One declaration-ordered initial snapshot, shared by every store in this document. */
export function createDocumentStorageAtoms(initializeDocument: () => void) {
    const initializers: (() => void)[] = [];
    let initialized = false;
    return {
        initialize() {
            for (const initialize of initializers) initialize();
            initialized = true;
        },
        atomWithStorage<Value>(key: string, initialValue: Value, storage: SyncStorage<Value>) {
            let stored: ReturnType<typeof atomWithStorage<Value>> | undefined;
            const create = () => {
                stored ??= atomWithStorage(key, initialValue, storage, { getOnInit: true });
            };
            initializers.push(create);
            // A module of `state/atoms/` evaluated after the snapshot hydrates its own atoms at once.
            if (initialized) create();
            // The document initializer establishes every initial value before any store reads.
            return initializeBeforeUse(
                atom(
                    (get) => get(stored!),
                    (_get, set, update: Parameters<NonNullable<typeof stored>["write"]>[2]) =>
                        set(stored!, update),
                ),
                initializeDocument,
            );
        },
    };
}

let preferenceSaveFailureCount = 0;

/**
 * How many preference writes have failed so far. A write's storage keeps its failure to itself, so
 * a caller that must know whether one write was stored compares the count before and after it.
 */
export function preferenceSaveFailures(): number {
    return preferenceSaveFailureCount;
}

export function reportPreferenceStorageFailure(
    operation: "read" | "repair" | "save",
    cause: unknown,
) {
    if (operation === "save") preferenceSaveFailureCount += 1;
    const safeCause = storageErrorCause(cause);
    const message =
        operation === "read"
            ? i18n.t("Common.PreferenceReadFailed", { cause: safeCause })
            : operation === "repair"
              ? i18n.t("Common.PreferenceRepairFailed", { cause: safeCause })
              : i18n.t("Common.PreferenceSaveFailed", { cause: safeCause });
    reportPersistError(new Error(message, { cause }));
}

export function parseAndRepairStoredValue<Value>(
    storage: SyncStringStorage,
    key: string,
    storedValue: string,
    schema: z.ZodType<Value, z.ZodTypeDef, unknown>,
    initialValue: Value,
    onRepairFailed?: (value: Value) => void,
): Value {
    const repair = (value: Value) => {
        try {
            storage.setItem(key, JSON.stringify(value));
        } catch (error) {
            reportPreferenceStorageFailure("repair", error);
            onRepairFailed?.(value);
        }
    };
    try {
        const rawValue = JSON.parse(storedValue);
        const parsedValue = schema.parse(rawValue);
        if (!equal(rawValue, parsedValue)) {
            repair(parsedValue);
        }
        return parsedValue;
    } catch {
        warn(`Invalid persisted value for ${key}`);
        repair(initialValue);
        return initialValue;
    }
}

export function createZodStorage<Value>(
    schema: z.ZodType<Value, z.ZodTypeDef, unknown>,
    storage: SyncStringStorage,
): SyncStorage<Value> {
    return {
        getItem(key, initialValue) {
            let storedValue: string | null;
            try {
                storedValue = storage.getItem(key);
            } catch (error) {
                warn(`Unable to read persisted value for ${key}`);
                reportPreferenceStorageFailure("read", error);
                return initialValue;
            }
            if (storedValue === null) {
                return initialValue;
            }
            return parseAndRepairStoredValue(storage, key, storedValue, schema, initialValue);
        },
        setItem(key, value) {
            try {
                storage.setItem(key, JSON.stringify(value));
            } catch (error) {
                reportPreferenceStorageFailure("save", error);
            }
        },
        removeItem(key) {
            try {
                storage.removeItem(key);
            } catch (error) {
                reportPreferenceStorageFailure("save", error);
            }
        },
    };
}

/**
 * A preference's storage that fails closed: a stored value that cannot be read, parsed or
 * validated reads as `unreadable` and is left as it is, never repaired to the default nor
 * overwritten by the sentinel. Only an absent value reads as the default. The schema maps a value
 * it rejects to the sentinel; writes go through `createZodStorage`, which reports a failed save.
 */
export function createFailClosedStorage<Value extends { unreadable?: true }>(
    schema: z.ZodType<Value, z.ZodTypeDef, unknown>,
    unreadable: Value,
    storage: SyncStringStorage,
): SyncStorage<Value> {
    const writer = createZodStorage(schema, storage);
    return {
        getItem(key, initialValue) {
            let stored: string | null;
            try {
                stored = storage.getItem(key);
            } catch {
                return unreadable;
            }
            if (stored === null) return initialValue;
            try {
                return schema.parse(JSON.parse(stored));
            } catch {
                return unreadable;
            }
        },
        // The unreadable sentinel is never written: the stored bytes stay as they are until reset.
        setItem(key, value) {
            if (value.unreadable) return;
            writer.setItem(key, value);
        },
        removeItem: writer.removeItem,
    };
}

function schemaForDefault(value: unknown): z.ZodTypeAny {
    if (typeof value === "string") return z.string();
    if (typeof value === "number") return z.number().finite();
    if (typeof value === "boolean") return z.boolean();
    if (value === null) return z.null();
    if (Array.isArray(value)) {
        // Arrays without exactly one exemplar get no element validation.
        // Domain-shaped values need a dedicated schema at their declaration.
        return z.array(value.length === 1 ? schemaForDefault(value[0]) : z.unknown());
    }
    if (typeof value === "object") {
        const shape = Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, schemaForDefault(item)]),
        );
        return Object.keys(shape).length > 0 ? z.object(shape) : z.record(z.unknown());
    }
    return z.unknown();
}

/**
 * Baseline validation for simple user preferences. Domain-shaped records use a
 * dedicated schema at their declaration; this prevents raw atomWithStorage
 * values from crashing module initialization or leaking stale scalar types.
 */
export function createPreferenceStorage<Value>(
    initialValue: Value,
    storage: SyncStringStorage = localStorage,
): SyncStorage<Value> {
    return createZodStorage(
        schemaForDefault(initialValue) as z.ZodType<Value, z.ZodTypeDef, unknown>,
        storage,
    );
}

export function createAsyncZodStorage<Input, Output>(
    schema: z.ZodType<Output, z.ZodTypeDef, Input>,
    storage: AsyncStringStorage,
): AsyncStorage<Output> {
    return {
        async getItem(key, initialValue) {
            try {
                const storedValue = await storage.getItem(key);
                if (storedValue === null) {
                    return initialValue;
                }
                const rawValue = decodeCompressedOrJson(storedValue);
                if (rawValue === null) {
                    throw new Error("unreadable persisted value");
                }
                const isLegacy = deserializeStorageValue(storedValue) === null;
                const res = schema.safeParse(rawValue);
                if (res.success) {
                    if (isLegacy || !equal(rawValue, res.data)) {
                        await this.setItem(key, res.data);
                    }
                    return res.data;
                }
                warn(`Invalid persisted value for ${key}`);
                await this.setItem(key, initialValue);
                return initialValue;
            } catch {
                warn(`Unable to read persisted value for ${key}`);
                return initialValue;
            }
        },
        async setItem(key, value) {
            await storage.setItem(key, serializeStorageValue(value));
        },
        async removeItem(key) {
            storage.removeItem(key);
        },
    };
}

const MAX_NOTICE_CONNECTIONS = 64;
/** A Coach connection handle is a 36-char UUID; 64 leaves room while keeping stored state small. */
export const MAX_COACH_HANDLE_CHARS = 64;

/**
 * The stored shape of a per-connection notice list: connection handles, bounded in length and
 * count. Shared by the lists themselves and by the read-only check of earlier notice keys.
 */
export const noticeAcceptedSchema = z
    .array(z.string().max(MAX_COACH_HANDLE_CHARS))
    .max(MAX_NOTICE_CONNECTIONS);

/** Creates a bounded, schema-validated per-connection notice acceptance atom. */
export function createNoticeAcceptedAtom(key: string, options?: { getOnInit?: boolean }) {
    return atomWithStorage<string[]>(
        key,
        [],
        createZodStorage(noticeAcceptedSchema, localStorage),
        options,
    );
}

/** Appends a connection handle to a bounded notice-acceptance list, newest last. */
export function withNoticeAccepted(accepted: readonly string[], connection: string) {
    return [...accepted.filter((handle) => handle !== connection), connection].slice(
        -MAX_NOTICE_CONNECTIONS,
    );
}
