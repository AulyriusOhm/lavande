import { Layers } from "lucide-react";
import type { Account } from "@/lib/accounts";
import { receptionPaths } from "@/lib/mail-backend";
import { DEFAULT_MERGED_FOLDER_LABEL, usePrefs } from "@/lib/prefs";
import { useMailStore } from "@/lib/store";
import { FolderCheckboxList, useAccountFolders } from "@/components/ai-folders-picker";

export function MergedFoldersPicker({
  account,
  variant = "desktop",
}: {
  account: Account;
  variant?: "desktop" | "mobile";
}) {
  const { mode, notify } = useMailStore();
  const { mergedFolders, setMergedFolder } = usePrefs();
  const { folders, error } = useAccountFolders(account.id, mode);

  if (mode !== "api") return null;

  const list = folders ?? [];
  const current = mergedFolders[account.id];
  const enabled = current?.enabled ?? false;
  const label = current?.label ?? DEFAULT_MERGED_FOLDER_LABEL;
  const selected = current?.folders ?? [];

  const statusText = !enabled
    ? "Désactivé"
    : selected.length === 0
      ? "Aucun dossier"
      : `${label} · ${selected.length} dossier${selected.length > 1 ? "s" : ""}`;

  const save = (next: { enabled?: boolean; label?: string; folders?: string[] }) =>
    setMergedFolder(account.id, {
      enabled: next.enabled ?? enabled,
      label: next.label ?? (label.trim() || DEFAULT_MERGED_FOLDER_LABEL),
      folders: next.folders ?? selected,
    });

  const toggleEnabled = () => {
    const nextEnabled = !enabled;
    save({ enabled: nextEnabled, folders: nextEnabled && selected.length === 0 ? receptionPaths(list) : selected });
    notify(`Dossier fusionné ${nextEnabled ? "activé" : "désactivé"} · ${account.label}`);
  };

  const togglePath = (path: string) =>
    save({ folders: selected.includes(path) ? selected.filter((entry) => entry !== path) : [...selected, path] });

  return (
    <div className="pb-1.5">
      <div className="flex items-center gap-2 px-3.5 pt-1.5 pb-1">
        <Layers className="size-4 shrink-0 text-ink-muted" />
        <p className="min-w-0 flex-1 truncate text-[12px] font-bold text-ink">Dossier fusionné</p>
        <p className="shrink-0 text-[11.5px] font-semibold text-ink-muted">{statusText}</p>
        <input
          type="checkbox"
          aria-label={`Activer le dossier fusionné pour ${account.label}`}
          className="size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          checked={enabled}
          onChange={toggleEnabled}
        />
      </div>

      {enabled ? (
        <div className="space-y-1.5 px-3.5 pt-1">
          <p className="text-[11px] font-medium text-ink-muted">
            Réunit plusieurs dossiers au même endroit, en tête du compte.
          </p>
          <label className="flex items-center gap-2 text-[11.5px] font-semibold text-ink-soft">
            <span className="shrink-0">Nom :</span>
            <input
              type="text"
              aria-label={`Nom du dossier fusionné pour ${account.label}`}
              value={current?.label ?? DEFAULT_MERGED_FOLDER_LABEL}
              placeholder={DEFAULT_MERGED_FOLDER_LABEL}
              maxLength={40}
              onChange={(event) => save({ label: event.target.value })}
              className="w-full max-w-[180px] rounded-lg border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-ink focus:border-[var(--accent)] focus:outline-none"
            />
          </label>

          {folders === null ? (
            <p className="py-1 text-[11px] font-semibold text-ink-muted">Dossiers…</p>
          ) : (
            <FolderCheckboxList
              folders={list}
              checked={selected}
              variant={variant}
              ariaLabel={(folder) => `Inclure ${folder.name} dans ${label}`}
              onToggle={togglePath}
            />
          )}

          {folders !== null && selected.length < 2 ? (
            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
              Coche au moins 2 dossiers à rassembler (ex. Réception + Informatique).
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="px-3.5 pt-1 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">{error}</p>
      ) : null}
    </div>
  );
}
