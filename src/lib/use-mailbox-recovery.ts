import { useEffect, useRef } from "react";
import { ApiError } from "@/lib/api";
import { isRemote } from "@/lib/connection";
import type { BackendPhase } from "@/lib/store";

const BASE_DELAY_MS = 1_000;
const MAX_TIMER_ATTEMPTS = 6;

export function useMailboxRecovery(
  phase: BackendPhase | null,
  error: unknown,
  retry: () => Promise<void>,
): void {
  const attempts = useRef(0);

  useEffect(() => {
    if (phase === "ready" || phase === "empty" || phase === null) attempts.current = 0;
    if (phase !== "offline") return;
    const transient =
      error instanceof ApiError && (error.kind === "network" || error.kind === "timeout");
    if (!transient) {
      attempts.current = 0;
      return;
    }
    if (!isRemote()) return;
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
    if (attempts.current < MAX_TIMER_ATTEMPTS) {
      timer = window.setTimeout(wake, BASE_DELAY_MS * 2 ** attempts.current);
    }
    return () => {
      window.removeEventListener("online", wake);
      window.removeEventListener("lavande:app-resume", wake);
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [phase, error, retry]);
}
