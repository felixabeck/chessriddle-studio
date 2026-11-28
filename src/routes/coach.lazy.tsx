import { createLazyFileRoute } from "@tanstack/react-router";
import CoachPage from "@/components/coach/CoachPage";

export const Route = createLazyFileRoute("/coach")({ component: CoachPage });
