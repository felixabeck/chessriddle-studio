import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import { createZodStorage } from "./utils";

/**
 * Whether an evaluation puzzle's "What the numbers mean" is open: closed until the user opens it,
 * then open for later puzzles on this computer, as on the website.
 */
export const evaluationRangesOpenAtom = atomWithStorage(
    "training-evaluation-ranges-open",
    false,
    createZodStorage(z.boolean(), localStorage),
    { getOnInit: true },
);
