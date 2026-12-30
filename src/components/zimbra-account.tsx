import { useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { DButton, DChip, SectionLabel, Surface } from "@/desktop/ui";
import type { Account } from "@/lib/accounts";
import { useMailStore } from "@/lib/store";
import { cn } from "@/lib/utils";

export { zimbraAccountOf } from "@/lib/zimbra";

export function useZimbraAccount(): {
  accounts: Account[];
  zimbra: Account[];
  account: Account | null;
  select: (id: string) => void;
} {
  const { accounts } = useMailStore();
  const zimbra = accounts.filter((account) => !account.oauth);
  const [selected, setSelected] = useState<string | null>(null);
  const account = zimbra.find((entry) => entry.id === selected) ?? zimbra[0] ?? null;
  return { accounts, zimbra, account, select: setSelected };
}

export function ZimbraAccountHeader({
  title,
  reloadLabel,
  chipPrefix,
  icon,
  zimbraAccounts,
  account,
  loading,
  hintClass,
  hintText,
  onReload,
  onSelect,
}: {
  title: string;
  reloadLabel: string;
  chipPrefix: string;
  icon: ReactNode;
  zimbraAccounts: Account[];
  account: Account | null;
  loading: boolean;
  hintClass: string;
  hintText: string;
  onReload: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const accountId = account?.id ?? null;
  return (
    <Surface className="p-3.5">
      <div className="flex items-center gap-2">
        <SectionLabel>{title}</SectionLabel>
        <DButton
          size="sm"
          variant="plain"
          className="ml-auto"
          aria-label={reloadLabel}
          disabled={loading || !accountId}
          onClick={() => accountId && onReload(accountId)}
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} strokeWidth={2.4} />
          {loading ? "Lecture…" : "Relire"}
        </DButton>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {zimbraAccounts.map((entry) => (
          <DChip
            key={entry.id}
            active={entry.id === accountId}
            onClick={() => onSelect(entry.id)}
            aria-label={`${chipPrefix} ${entry.label}`}
          >
            {icon}
            {entry.label}
          </DChip>
        ))}
      </div>
      <p className={cn("mt-2 font-medium text-ink-muted", hintClass)}>
        {account?.email} · {hintText}
      </p>
    </Surface>
  );
}

export function ZimbraStatusNotices({
  readFailed,
  writeFailed,
  notice,
}: {
  readFailed: string | null;
  writeFailed: string | null;
  notice: string | null;
}) {
  return (
    <>
      {readFailed ? (
        <p role="status" aria-live="polite" className="text-[11.5px] font-semibold text-red-700 dark:text-red-300">
          {readFailed}
        </p>
      ) : null}
      {writeFailed ? (
        <p role="alert" className="text-[11.5px] font-semibold text-red-700 dark:text-red-300">
          {writeFailed}
        </p>
      ) : null}
      {notice ? (
        <p role="status" aria-live="polite" className="text-[11.5px] font-semibold text-ink-muted">
          {notice}
        </p>
      ) : null}
    </>
  );
}
