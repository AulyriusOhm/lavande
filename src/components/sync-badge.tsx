import { usePlanning } from "@/lib/planning-store";
import type { SyncPhase } from "@/lib/sync/engine";
import { cn } from "@/lib/utils";

const TONE: Record<SyncPhase, { dot: string; ring: string; surface: string; ink: string; label: string }> = {
  unconfigured: {
    dot: "bg-line",
    ring: "ring-line/60",
    surface: "bg-surface",
    ink: "text-ink-muted",
    label: "Locale",
  },
  offline: {
    dot: "bg-sync-offline-dot",
    ring: "ring-sync-offline-dot/30",
    surface: "bg-sync-offline-soft",
    ink: "text-sync-offline-ink",
    label: "Hors ligne",
  },
  syncing: {
    dot: "bg-accent",
    ring: "ring-accent/25",
    surface: "bg-accent-soft",
    ink: "text-accent-ink",
    label: "Synchro…",
  },
  synced: {
    dot: "bg-sync-ok-dot",
    ring: "ring-sync-ok-dot/30",
    surface: "bg-sync-ok-soft",
    ink: "text-sync-ok-ink",
    label: "À jour",
  },
  error: {
    dot: "bg-sync-error-dot",
    ring: "ring-sync-error-dot/30",
    surface: "bg-sync-error-soft",
    ink: "text-sync-error-ink",
    label: "Erreur",
  },
  read_only: {
    dot: "bg-sync-error-dot",
    ring: "ring-sync-error-dot/30",
    surface: "bg-sync-error-soft",
    ink: "text-sync-error-ink",
    label: "Lecture seule",
  },
};

export function syncBadgeLabel(phase: SyncPhase, pending: number): string {
  const tone = TONE[phase];
  if (pending > 0 && phase !== "read_only") {
    return `${pending} en attente`;
  }
  return tone.label;
}

export function SyncBadge({ onOpen, className }: { onOpen?: () => void; className?: string }) {
  const { sync } = usePlanning();
  if (sync.phase === "synced" && sync.pending === 0) return null;
  const tone = TONE[sync.phase];
  const text = syncBadgeLabel(sync.phase, sync.pending);
  const interactive = onOpen !== undefined;

  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!interactive}
      title={
        sync.lastSyncAt === undefined
          ? "Planification synchronisée — jamais synchronisée"
          : `Planification synchronisée — ${new Date(sync.lastSyncAt).toLocaleString("fr-FR")}`
      }
      aria-label={`Synchronisation : ${text}`}
      className={cn(
        "relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ring-1 transition-transform",
        tone.surface,
        tone.ring,
        tone.ink,
        interactive &&
          "before:absolute before:-inset-y-2.5 before:-inset-x-1 before:rounded-full before:content-[''] active:scale-95",
        !interactive && "cursor-default",
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", tone.dot)} />
      {text}
    </button>
  );
}
