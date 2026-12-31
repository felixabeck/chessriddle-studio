import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

/**
 * `topic` is absent for the first topic. Any text passes: the page knows the loaded topics and shows
 * the first one for an unknown id.
 */
export const guideSearchSchema = z
  .object({ topic: z.string().optional().catch(undefined) })
  .catch({});

export const Route = createFileRoute("/guide")({ validateSearch: guideSearchSchema });
