import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

export const COACH_SECTIONS = ["games", "notebook"] as const;
export type CoachSection = (typeof COACH_SECTIONS)[number];

export const COACH_NOTEBOOK_KINDS = ["principle", "lesson", "note", "gameNote"] as const;
export type CoachNotebookKind = (typeof COACH_NOTEBOOK_KINDS)[number];

export const coachSearchSchema = z
  .object({
    section: z.enum(COACH_SECTIONS).optional().catch(undefined),
    kind: z.enum(COACH_NOTEBOOK_KINDS).optional().catch(undefined),
  })
  .catch({});

export type CoachSearch = z.infer<typeof coachSearchSchema>;

export function coachRouteSearch(section: CoachSection, kind?: CoachNotebookKind): CoachSearch {
  return {
    section: section === "games" ? undefined : section,
    kind: section === "notebook" ? kind : undefined,
  };
}

export const Route = createFileRoute("/coach")({
  validateSearch: coachSearchSchema,
});
