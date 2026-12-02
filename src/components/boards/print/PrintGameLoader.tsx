import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PrintGameProps } from "./PrintGame";
import { logPrintFailure, notifyPrintFailure, PrintErrorBoundary } from "./printFailure";

/** Testable seam for the print feature's chunk, loaded the first time the user opens Print. */
export const printGameLoader = { load: () => import("./PrintGame") };

/**
 * Keeps printing out of the board's own chunk: the dialog and its controller load the first time
 * Print opens and then stay mounted, so a printed document can outlive its dialog. A chunk or
 * render failure closes the dialog, notifies, and lets the next opening load afresh.
 */
export function PrintGameLoader({ store, session, onClose }: PrintGameProps) {
  const { t } = useTranslation();
  const [mounted, setMounted] = useState(false);
  // A rejected chunk stays rejected inside one `lazy`; each attempt loads afresh.
  const [load, setLoad] = useState(() => ({
    attempt: 0,
    PrintGame: lazy(() => printGameLoader.load()),
  }));
  // The dialog session a failure ended: it never loads again, only a new opening does.
  const [failedSession, setFailedSession] = useState<number | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => {
    if (session !== null && session !== failedSession) setMounted(true);
  }, [session, failedSession]);

  const failPrint = useCallback(
    (error: Error) => {
      logPrintFailure("Print failed", error);
      notifyPrintFailure(t);
      setMounted(false);
      setFailedSession(sessionRef.current);
      setLoad((current) => ({
        attempt: current.attempt + 1,
        PrintGame: lazy(() => printGameLoader.load()),
      }));
      onClose();
    },
    [onClose, t],
  );

  if (!mounted && (session === null || session === failedSession)) return null;
  const { PrintGame } = load;
  return (
    <PrintErrorBoundary key={load.attempt} onError={failPrint}>
      <Suspense fallback={null}>
        <PrintGame store={store} session={session} onClose={onClose} />
      </Suspense>
    </PrintErrorBoundary>
  );
}
