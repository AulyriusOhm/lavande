import { useEffect, useRef } from "react";
import { ApiError } from "@/lib/api";
import type { BackendPhase } from "@/lib/store";

const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

export function isTransientBackendFailure(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return (
    error.kind === "network" ||
    error.kind === "timeout" ||
    error.status === 502 ||
    error.status === 503 ||
    error.status === 504
  );
}

/**
 * Reprise automatique de la boîte lorsque le service (démon local en cours de
 * démarrage/mise à jour, ou serveur distant / webmail en redémarrage) échoue
 * de manière transitoire. Réessaie en backoff exponentiel plafonné à 30 s,
 * ainsi qu'au retour réseau / premier plan.
 */
export function useMailboxRecovery(
  phase: BackendPhase | null,
  error: unknown,
  retry: () => Promise<void>,
): void {
  const attempts = useRef(0);

  useEffect(() => {
    if (phase === "ready" || phase === "empty" || phase === null) attempts.current = 0;
    if (phase !== "offline") return;
    if (!isTransientBackendFailure(error)) {
      attempts.current = 0;
      return;
    }
    let started = false;
    let timer: number | null = null;
    const wake = () => {
      if (started) return;
      started = true;
      if (timer !== null) window.clearTimeout(timer);
      attempts.current += 1;
      void retry();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") wake();
    };
    window.addEventListener("online", wake);
    window.addEventListener("lavande:app-resume", wake);
    document.addEventListener("visibilitychange", onVisibility);
    const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(attempts.current, 5));
    timer = window.setTimeout(wake, delay);
    return () => {
      window.removeEventListener("online", wake);
      window.removeEventListener("lavande:app-resume", wake);
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [phase, error, retry]);
}
