import {
  Archive,
  CheckCheck,
  Mail as MailIcon,
  MailOpen,
  RotateCcw,
  Star,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { FolderId, Mail } from "@/lib/mail";
import type { BulkKind } from "@/lib/store";
import { cn } from "@/lib/utils";
import { BlurFade } from "@/components/ui/blur-fade";

const BUTTON =
  "focus-ring inline-flex h-8 w-8 min-w-6 items-center justify-center gap-1.5 rounded-full text-[11.5px] font-bold whitespace-nowrap transition-colors @[300px]:size-9 @[820px]:w-auto @[820px]:px-2.5";
const SOFT = cn(BUTTON, "text-canvas/90 hover:bg-canvas/15 hover:text-canvas");
const DANGER = cn(BUTTON, "bg-rose-600 text-white hover:bg-rose-700");

type SelectionAction = { label: string; icon: LucideIcon; kind: BulkKind };

export function SelectionBar({
  count,
  mails,
  folder,
  allSelected,
  bottomClass = "bottom-24",
  onAction,
  onSelectAll,
  onClear,
}: {
  count: number;
  mails: Mail[];
  folder: FolderId;
  allSelected: boolean;
  bottomClass?: string;
  onAction: (kind: BulkKind) => void;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  if (mails.length === 0) return null;

  const restoring = folder === "trash" || folder === "archive";
  const actions: SelectionAction[] = [
    mails.some((mail) => mail.unread)
      ? { label: "Marquer lu", icon: MailOpen, kind: "read" }
      : { label: "Marquer non lu", icon: MailIcon, kind: "unread" },
    mails.every((mail) => mail.starred)
      ? { label: "Retirer les étoiles", icon: Star, kind: "unstar" }
      : { label: "Étoiler", icon: Star, kind: "star" },
    restoring
      ? { label: "Restaurer", icon: RotateCcw, kind: "restore" }
      : { label: "Archiver", icon: Archive, kind: "archive" },
    {
      label: folder === "trash" ? "Supprimer définitivement" : "Corbeille",
      icon: Trash2,
      kind: "delete",
    },
  ];

  return (
    <div className={cn("@container pointer-events-none absolute inset-x-0 z-30 flex justify-center px-1.5", bottomClass)}>
      <BlurFade yOffset={16} className="pointer-events-auto min-w-0 max-w-full">
        <div
          role="toolbar"
          aria-label="Sélection multiple"
          className="flex max-w-full items-center gap-0.5 rounded-full bg-ink p-1 text-canvas shadow-[0_8px_24px_-8px_rgba(0,0,0,0.45)] @[300px]:gap-1 @[300px]:p-1.5"
        >
          <span aria-live="polite" className="flex shrink-0 items-baseline gap-1 px-2 text-[11.5px] font-bold whitespace-nowrap">
            <span className="text-[13px] tabular-nums">{count}</span>
            <span className="sr-only @[420px]:not-sr-only">{count > 1 ? "sélectionnés" : "sélectionné"}</span>
          </span>
          <span aria-hidden className="mr-0.5 h-5 w-px shrink-0 bg-canvas/25" />

          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              onClick={() => onAction(action.kind)}
              aria-label={action.label}
              title={action.label}
              className={action.kind === "delete" ? DANGER : SOFT}
            >
              <action.icon className="size-4" />
              <span className="hidden @[820px]:inline">{action.label}</span>
            </button>
          ))}

          {allSelected ? null : (
            <button
              type="button"
              onClick={onSelectAll}
              aria-label="Tout sélectionner"
              title="Tout sélectionner"
              className={SOFT}
            >
              <CheckCheck className="size-4" />
              <span className="hidden @[820px]:inline">Tout</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClear}
            aria-label="Annuler la sélection"
            title="Annuler la sélection"
            className={SOFT}
          >
            <X className="size-4" />
          </button>
        </div>
      </BlurFade>
    </div>
  );
}
