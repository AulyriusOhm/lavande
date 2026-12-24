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

const BUTTON =
  "focus-ring inline-flex size-7 shrink-0 items-center justify-center gap-1 rounded-lg text-[11.5px] font-bold whitespace-nowrap transition-colors hover:bg-accent-soft @[305px]:size-8 @[370px]:size-9 @[820px]:w-auto @[820px]:px-2";
const SOFT = cn(BUTTON, "text-ink-soft hover:text-accent-ink");
const DANGER = cn(BUTTON, "text-rose-600 hover:bg-rose-500/10 dark:text-rose-300");

type SelectionAction = { label: string; icon: LucideIcon; kind: BulkKind };

export function SelectionBar({
  count,
  mails,
  folder,
  allSelected,
  onAction,
  onSelectAll,
  onClear,
}: {
  count: number;
  mails: Mail[];
  folder: FolderId;
  allSelected: boolean;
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
    <div className="@container mt-2 border-b border-accent-ring">
      <div
        role="toolbar"
        aria-label="Sélection multiple"
        className="flex min-h-10 flex-wrap items-center text-[12px] font-bold text-accent-ink @[370px]:gap-0.5"
      >
        <span aria-live="polite" className="mr-1 whitespace-nowrap">
          <span className="tabular-nums">{count}</span> {count > 1 ? "fils" : "fil"}
          <span className="sr-only @[305px]:not-sr-only"> {count > 1 ? "sélectionnés" : "sélectionné"}</span>
        </span>
        {!allSelected && (
          <button
            type="button"
            onClick={onSelectAll}
            aria-label="Tout sélectionner"
            title="Tout sélectionner"
            className={cn(BUTTON, "w-auto px-1 @[305px]:w-auto @[370px]:w-auto @[370px]:px-2")}
          >
            <CheckCheck className="hidden size-4 @[270px]:block" />
            Tout
          </button>
        )}
        <span aria-hidden className="ml-auto h-4 w-px bg-line" />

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
    </div>
  );
}
