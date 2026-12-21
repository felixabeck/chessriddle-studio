import { atom } from "jotai";

/**
 * Session-only revision counter bumped whenever the personal Coach changes or undoes notebook
 * entries, or when "Open" targets the Notebook, so an already-mounted NotebookSection reloads,
 * and when the store recorded a practice session's end, whose training-log pass may have written
 * an entry (#21). Its own module, so the trainers'
 * session recorder bumps it without loading the Coach page's state.
 */
export const coachNotebookRevisionAtom = atom<number>(0);
