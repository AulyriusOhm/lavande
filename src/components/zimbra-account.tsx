import { useState } from "react";
import type { Account } from "@/lib/accounts";
import { useMailStore } from "@/lib/store";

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
