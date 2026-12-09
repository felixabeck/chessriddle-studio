import { createContext } from "react";
import type { DatabaseViewStoreApi } from "@/state/store/database";

export const DatabaseViewStateContext = createContext<DatabaseViewStoreApi | null>(null);
