import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { lazy, Suspense, useEffect } from "react";
import { normalizeError, warnSafely } from "@/platform/errors";
import { fileWorkspaceAtom } from "@/state/atoms";
import {
  chessDbNoticeAcceptedAtom,
  repertoireCheckAtom,
  repertoireCheckProgressAtom,
  repertoireCheckResumeAtom,
  wantedRepertoireCheckAtom,
} from "@/state/atoms/repertoireCheck";
import type { RepertoireCheckPhase } from "@/state/repertoireCheck";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";

const ChessDbNotice = lazy(() => import("./ChessDbNotice"));

type LoadChecker = () => Promise<typeof import("@/utils/coach/repertoireChecker")>;
const loadProductionChecker: LoadChecker = () => import("@/utils/coach/repertoireChecker");

/**
 * Runs the stored ChessDB check while it is `running` and the notice is accepted, and shows the
 * notice for a check that waits for it. Mounted once in the root layout: a pause, a stop, another
 * check, another Library folder and closing the window each abort the run.
 */
export default function RepertoireCheckHost({
  loadChecker = loadProductionChecker,
}: {
  loadChecker?: LoadChecker;
}) {
  const atoms = useStore();
  const check = useAtomValue(repertoireCheckAtom);
  const workspace = useAtomValue(fileWorkspaceAtom);
  const accepted = useAtomValue(chessDbNoticeAcceptedAtom);
  const resumed = useAtomValue(repertoireCheckResumeAtom);
  const runningId = accepted && check?.status === "running" ? check.id : null;
  const workspaceKey = workspace && fileWorkspaceKey(workspace);

  useEffect(() => {
    if (runningId === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => {
      const stored = atoms.get(repertoireCheckAtom);
      return stored?.id === runningId && stored.status === "running" ? stored : null;
    };
    // An earlier check's counts may still be there.
    const stopAt = (phase: RepertoireCheckPhase) =>
      atoms.set(repertoireCheckProgressAtom, (progress) => {
        const { done, total } = progress?.id === runningId ? progress : { done: null, total: null };
        return { id: runningId, phase, done, total };
      });
    const run = async () => {
      const running = current();
      if (!running) return;
      const { runRepertoireCheck, windowCheckerDeps } = await loadChecker();
      if (signal.aborted) return;
      const outcome = await runRepertoireCheck(
        running,
        windowCheckerDeps(running, () => atoms.get(fileWorkspaceAtom), {
          mayAsk: () => current() !== null && atoms.get(chessDbNoticeAcceptedAtom),
          onProgress: (progress) => {
            if (!signal.aborted) atoms.set(repertoireCheckProgressAtom, progress);
          },
        }),
        signal,
      );
      if (signal.aborted || outcome.kind === "aborted") return;
      if (outcome.kind === "stopped") {
        stopAt(outcome.phase);
        return;
      }
      const finished = current();
      if (!finished) return;
      atoms.set(repertoireCheckAtom, {
        ...finished,
        status: "finished",
        failed: outcome.failed,
        partial: outcome.partial,
      });
    };
    void run().catch((cause: unknown) => {
      if (signal.aborted) return;
      warnSafely(`ChessDB check: the run failed: ${normalizeError(cause).message}`);
      stopAt("startFailed");
    });
    return () => controller.abort();
  }, [atoms, loadChecker, resumed, runningId, workspaceKey]);

  return <WantedCheckNotice />;
}

function WantedCheckNotice() {
  const [wanted, setWanted] = useAtom(wantedRepertoireCheckAtom);
  const setAccepted = useSetAtom(chessDbNoticeAcceptedAtom);
  const setCheck = useSetAtom(repertoireCheckAtom);
  if (!wanted) return null;
  return (
    <Suspense fallback={null}>
      <ChessDbNotice
        onCancel={() => setWanted(null)}
        onAccept={() => {
          setAccepted(true);
          setCheck(wanted);
          setWanted(null);
        }}
      />
    </Suspense>
  );
}
