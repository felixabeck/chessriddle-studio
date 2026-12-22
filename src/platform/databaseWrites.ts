import type { DatabaseHandle } from "@/bindings";
import { createWriteRevisions } from "./writeRevisions";

export const {
    record: recordDatabaseWrite,
    revision: databaseWriteRevision,
    sumOfRevisions: databaseWritesRevision,
    subscribe: subscribeDatabaseWrites,
    useRevision: useDatabaseWriteRevision,
    useSumOfRevisions: useDatabaseWritesRevision,
} = createWriteRevisions<DatabaseHandle>();
