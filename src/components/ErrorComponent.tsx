import { useRouterState } from "@tanstack/react-router";
import CrashView from "./CrashView";
import { routePlace } from "./crashReport";

/** The router's error page: it stands in place of a page until a navigation has finished. */
export default function ErrorComponent({ error }: { error: unknown }) {
  const place = useRouterState({ select: (state) => routePlace(state.matches) });
  return <CrashView error={error} place={place} />;
}
