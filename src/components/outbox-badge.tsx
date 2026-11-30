import { useSyncExternalStore } from "react";
import { pendingCount, subscribeOutbox } from "@/lib/outbox";
import { cn } from "@/lib/utils";

/** Pastille du rail : combien d'actions mail attendent leur rejeu. Rien quand la file est vide. */
export function OutboxBadge({ className }: { className?: string }) {
  const pending = useSyncExternalStore(subscribeOutbox, pendingCount);

  if (pending === 0) return null;

  const label = `${pending} action${pending > 1 ? "s" : ""} mail en attente de rejeu`;

  return (
    <div
      role="status"
      aria-label={label}
      title={label}
      className={cn(
        "mb-2 inline-flex items-center gap-1.5 rounded-full bg-sync-offline-soft px-2.5 py-1 text-[11px] font-bold text-sync-offline-ink ring-1 ring-sync-offline-dot/30",
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-sync-offline-dot" />
      {pending} en attente
    </div>
  );
}
