import { Check } from "lucide-react";
import type { Account } from "@/lib/accounts";
import { accountPgp, usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";

export function PgpAccountPicker({
  accounts,
  selected,
  onSelect,
  disabled,
}: {
  accounts: Account[];
  selected: Account;
  onSelect: (id: string) => void;
  disabled: boolean;
}) {
  const prefs = usePrefs();
  return (
    <div role="group" aria-label="Compte PGP" className="flex flex-wrap gap-1.5">
      {accounts.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={selected.id === item.id}
          disabled={disabled}
          onClick={() => {
            if (selected.id !== item.id) onSelect(item.id);
          }}
          className={cn(
            "focus-ring inline-flex min-h-11 max-w-full items-center gap-2 rounded-xl border px-3 py-1 text-left text-[11.5px] font-bold transition-colors disabled:opacity-60",
            selected.id === item.id
              ? "border-accent-ring bg-accent-soft text-accent-ink"
              : "border-line bg-surface text-ink-soft",
          )}
        >
          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
          <span className="min-w-0 break-all">
            {item.label}
            {item.label !== item.email && <span className="block text-[11px] font-medium">{item.email}</span>}
          </span>
          {accountPgp(prefs, item.id).enabled && (
            <Check aria-label="PGP activé" className="size-3 shrink-0" strokeWidth={3} />
          )}
        </button>
      ))}
    </div>
  );
}
