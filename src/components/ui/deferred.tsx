import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useEscapeLayer } from "@/desktop/escape";
import { useFocusTrap } from "@/components/ui/modal-dialog";

function PendingDialog({ onCancel }: { onCancel: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useFocusTrap(dialog, true);
  useEscapeLayer(true, onCancel);
  return (
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="Chargement" className="absolute inset-0 z-[60] grid place-items-center bg-scrim">
      <button type="button" className="focus-ring rounded-xl bg-surface px-4 py-3 text-sm" onClick={onCancel}>
        Annuler le chargement
      </button>
    </div>
  );
}

/** Attend la première ouverture puis garde le contenu monté (état des onglets, sortie des dialogues). */
export function Deferred({ when = true, onCancel, children }: {
  when?: boolean;
  onCancel?: () => void;
  children: ReactNode;
}) {
  const [visited, setVisited] = useState(when);
  useEffect(() => {
    if (when) setVisited(true);
  }, [when]);
  if (!when && !visited) return null;

  const pending = onCancel ? <PendingDialog onCancel={onCancel} /> : (
    <div role="status" className="grid h-full place-items-center text-sm text-ink-muted">Chargement…</div>
  );
  return <Suspense fallback={when ? pending : null}>{children}</Suspense>;
}
