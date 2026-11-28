import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

export const COACH_SECTIONS = ["games", "notebook"] as const;
export type CoachSection = (typeof COACH_SECTIONS)[number];

export const coachSearchSchema = z
  .object({
    section: z.enum(COACH_SECTIONS).optional().catch(undefined),
  })
  .catch({});

export type CoachSearch = z.infer<typeof coachSearchSchema>;

export function coachRouteSearch(section: CoachSection): CoachSearch {
  return {
    section: section === "games" ? undefined : section,
  };
}

export const Route = createFileRoute("/coach")({
  validateSearch: coachSearchSchema,
});
