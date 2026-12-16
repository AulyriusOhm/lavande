import { useEffect, useState } from "react";
import { Layers } from "lucide-react";
import { errorText, mailApi, type ApiFolder } from "@/lib/api";
import type { Account } from "@/lib/accounts";
import { receptionPaths } from "@/lib/mail-backend";
import { DEFAULT_MERGED_FOLDER_LABEL, usePrefs } from "@/lib/prefs";
import { useMailStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const SHAPES = {
  desktop: "px-1.5 py-1 text-[11.5px]",
  mobile: "px-2.5 py-2 text-[12.5px]",
} as const;

/**
 * Dossier fusionné configurable par compte (ex. « Tous » = Réception + Informatique).
 * Stocké dans `prefs.mergedFolders` (synchronisé PC, mobile et webmail).
 */
export function MergedFoldersPicker({
  account,
  variant = "desktop",
}: {
  account: Account;
  variant?: "desktop" | "mobile";
}) {
  const { mode, notify } = useMailStore();
  const { mergedFolders, setMergedFolder } = usePrefs();
  const [folders, setFolders] = useState<ApiFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "api") return;
    let cancelled = false;
    mailApi
      .folders(account.id)
      .then((found) => {
        if (!cancelled) setFolders(found);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(errorText(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [account.id, mode]);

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

  const toggleEnabled = () => {
    if (!enabled) {
      const initialFolders = selected.length > 0 ? selected : receptionPaths(list);
      setMergedFolder(account.id, {
        enabled: true,
        label: label.trim() || DEFAULT_MERGED_FOLDER_LABEL,
        folders: initialFolders,
      });
      notify(`Dossier fusionné activé · ${account.label}`);
    } else {
      setMergedFolder(account.id, {
        enabled: false,
        label: label.trim() || DEFAULT_MERGED_FOLDER_LABEL,
        folders: selected,
      });
      notify(`Dossier fusionné désactivé · ${account.label}`);
    }
  };

  const updateLabel = (nextLabel: string) => {
    setMergedFolder(account.id, {
      enabled,
      label: nextLabel,
      folders: selected,
    });
  };

  const togglePath = (path: string) => {
    const next = selected.includes(path)
      ? selected.filter((entry) => entry !== path)
      : [...selected, path];
    setMergedFolder(account.id, {
      enabled,
      label: label.trim() || DEFAULT_MERGED_FOLDER_LABEL,
      folders: next,
    });
  };

  return (
    <div className="pb-1.5">
      <div className="flex items-center gap-2 px-3.5 pt-1.5 pb-1">
        <Layers className="size-4 shrink-0 text-ink-muted" />
        <p className="min-w-0 flex-1 truncate text-[12px] font-bold text-ink">
          Dossier fusionné
        </p>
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
              onChange={(event) => updateLabel(event.target.value)}
              className="w-full max-w-[180px] rounded-lg border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-ink focus:border-[var(--accent)] focus:outline-none"
            />
          </label>

          {folders === null ? (
            <p className="py-1 text-[11px] font-semibold text-ink-muted">Dossiers…</p>
          ) : (
            <div className="max-h-44 overflow-y-auto">
              {list.map((folder) => (
                <label
                  key={folder.path}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-xl font-semibold text-ink-soft hover:bg-surface-2",
                    SHAPES[variant],
                  )}
                >
                  <input
                    type="checkbox"
                    aria-label={`Inclure ${folder.name} dans ${label}`}
                    className="size-3.5 shrink-0 accent-[var(--accent)]"
                    checked={selected.includes(folder.path)}
                    onChange={() => togglePath(folder.path)}
                  />
                  <span className="truncate">{folder.name}</span>
                  <span className="ml-auto truncate text-[12px] font-medium text-ink-muted">
                    {folder.path}
                  </span>
                </label>
              ))}
            </div>
          )}

          {folders !== null && selected.length < 2 ? (
            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
              Coche au moins 2 dossiers à rassembler (ex. Réception + Informatique).
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="px-3.5 pt-1 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
          {error}
        </p>
      ) : null}
    </div>
  );
}
