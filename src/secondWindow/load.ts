import { createLazyModuleLoader } from "@/utils/lazyModule";

// Rarely needed, so neither the start nor the board carries it.
export const loadSecondWindow = createLazyModuleLoader(() => import("./lifecycle"));
