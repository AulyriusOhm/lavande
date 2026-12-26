import { useContext } from "react";
import { ShieldAlert } from "lucide-react";
import { AliasDecisionContext } from "@/lib/alias-decisions";
import type { Alias } from "./umbra-api";

export function useAliasAdvice() {
  return useContext(AliasDecisionContext);
}

export function AliasAdvice({ alias, account }: { alias: Alias; account?: string }) {
  const signal = useAliasAdvice()(alias, account);
  if (!alias.active || !signal) return null;
  return (
    <aside className="flex gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-ink">
      <ShieldAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div>
        <p className="font-bold">{signal.domains.size >= 3 ? "Diffusion possible de l’alias" : "Indésirables fréquents"}</p>
        <p>Sur {signal.total} messages chargés sur un même compte ces 30 derniers jours, Lavande en a classé {signal.suspicious} comme spam ou hameçonnage.</p>
        {signal.domains.size >= 3 && <p>Ils indiquent {signal.domains.size} domaines d’origine différents. Si cet alias était réservé à un seul site, vérifiez qui l’utilise.</p>}
        <p>Envisagez de filtrer ces messages ou de suspendre l’alias si vous n’attendez plus de courrier.</p>
      </div>
    </aside>
  );
}
