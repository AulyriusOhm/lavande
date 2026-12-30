import { useEffect, useState } from "react";
import { FolderTree } from "lucide-react";
import { errorText, mailApi, type ApiFolder } from "@/lib/api";
import type { Account } from "@/lib/accounts";
import { isReceptionSelection, receptionPaths } from "@/lib/mail-backend";
import { useMailStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const SHAPES = {
  desktop: "px-1.5 py-1 text-[11.5px]",
  mobile: "px-2.5 py-2 text-[12.5px]",
} as const;

export function useAccountFolders(accountId: string, mode: string) {
  const [folders, setFolders] = useState<ApiFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (mode !== "api") return;
    let cancelled = false;
    mailApi
      .folders(accountId)
      .then((found) => {
        if (!cancelled) setFolders(found);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(errorText(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, mode]);
  return { folders, error, setError };
}

export function FolderCheckboxList({
  folders,
  checked,
  variant,
  disabled,
  className,
  ariaLabel,
  onToggle,
}: {
  folders: ApiFolder[];
  checked: string[];
  variant: "desktop" | "mobile";
  disabled?: boolean;
  className?: string;
  ariaLabel: (folder: ApiFolder) => string;
  onToggle: (path: string) => void;
}) {
  return (
    <div className={cn("max-h-44 overflow-y-auto", className)}>
      {folders.map((folder) => (
        <label
          key={folder.path}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded-xl font-semibold text-ink-soft hover:bg-surface-2",
            SHAPES[variant],
          )}
        >
          <input
            type="checkbox"
            aria-label={ariaLabel(folder)}
            className="size-3.5 shrink-0 accent-[var(--accent)]"
            checked={checked.includes(folder.path)}
            disabled={disabled}
            onChange={() => onToggle(folder.path)}
          />
          <span className="truncate">{folder.name}</span>
          <span className="ml-auto truncate text-[12px] font-medium text-ink-muted">{folder.path}</span>
        </label>
      ))}
    </div>
  );
}

/** `null` = réception (INBOX + dossiers perso), `[]` = aucun. */
export function AiFoldersPicker({
  account,
  variant = "desktop",
}: {
  account: Account;
  variant?: "desktop" | "mobile";
}) {
  const { mode, notify, applyAiFolders } = useMailStore();
  const { folders, error, setError } = useAccountFolders(account.id, mode);
  const [saving, setSaving] = useState(false);

  if (mode !== "api") return null;

  const list = folders ?? [];
  const chosen = account.aiFolders ?? null;
  const checked = chosen === null ? receptionPaths(list) : chosen;
  const scope =
    checked.length === 0
      ? "Aucun dossier analysé"
      : chosen === null
        ? "Réception (INBOX + dossiers perso)"
        : `${checked.length} dossier${checked.length > 1 ? "s" : ""} analysé${checked.length > 1 ? "s" : ""}`;

  const togglePath = (path: string) => {
    const next = checked.includes(path) ? checked.filter((entry) => entry !== path) : [...checked, path];
    setSaving(true);
    setError(null);
    mailApi
      .setAiFolders(account.id, isReceptionSelection(next, list) ? null : next)
      .then((summary) => {
        applyAiFolders(account.id, summary.ai_folders ?? null);
        notify(`Dossiers analysés par l'IA · ${account.label}`);
      })
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="pb-1.5">
      <div className="flex items-center gap-2 px-3.5 pt-1.5 pb-1">
        <FolderTree className="size-4 shrink-0 text-ink-muted" />
        <p className="min-w-0 flex-1 truncate text-[12px] font-bold text-ink">Dossiers analysés par l'IA</p>
        <p className="shrink-0 text-[11.5px] font-semibold text-ink-muted">{scope}</p>
      </div>
      {folders === null ? (
        <p className="px-3.5 py-1.5 text-[11px] font-semibold text-ink-muted">Dossiers…</p>
      ) : (
        <FolderCheckboxList
          folders={list}
          checked={checked}
          variant={variant}
          disabled={saving}
          className="mt-1 px-2"
          ariaLabel={(folder) => `Analyser ${folder.name}`}
          onToggle={togglePath}
        />
      )}
      {error ? (
        <p className="px-3.5 pt-1 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">{error}</p>
      ) : null}
    </div>
  );
}
