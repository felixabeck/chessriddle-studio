import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

export const COACH_SECTIONS = ["games", "profile", "notebook", "training"] as const;
export type CoachSection = (typeof COACH_SECTIONS)[number];

export const COACH_NOTEBOOK_KINDS = [
  "principle",
  "lesson",
  "note",
  "gameNote",
  "coachNote",
] as const;
export type CoachNotebookKind = (typeof COACH_NOTEBOOK_KINDS)[number];

export const COACH_TRAINING_VIEWS = ["week", "plan", "materials", "reviews"] as const;
export type CoachTrainingView = (typeof COACH_TRAINING_VIEWS)[number];
export const DEFAULT_COACH_TRAINING_VIEW: CoachTrainingView = "week";

export const coachSearchSchema = z
  .object({
    section: z.enum(COACH_SECTIONS).optional().catch(undefined),
    kind: z.enum(COACH_NOTEBOOK_KINDS).optional().catch(undefined),
    view: z.enum(COACH_TRAINING_VIEWS).optional().catch(undefined),
  })
  .catch({});

export type CoachSearch = z.infer<typeof coachSearchSchema>;

export function coachRouteSearch(
  section: CoachSection,
  kind?: CoachNotebookKind,
  view?: CoachTrainingView,
): CoachSearch {
  return {
    section: section === "games" ? undefined : section,
    kind: section === "notebook" ? kind : undefined,
    view: section === "training" ? view : undefined,
  };
}

export const Route = createFileRoute("/coach")({
  validateSearch: coachSearchSchema,
});
