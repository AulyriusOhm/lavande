import { Download, Reply, Send, ShieldMinus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Alias } from "./umbra-api";

export const counters = [
  { key: "emails_forwarded", label: "Transférés", Icon: Download, tone: "bg-accent-soft text-accent-ink" },
  { key: "emails_sent", label: "Envoyés", Icon: Send, tone: "bg-teal-500/10 text-teal-800 dark:text-teal-300" },
  { key: "emails_replied", label: "Réponses", Icon: Reply, tone: "bg-sky-500/10 text-sky-800 dark:text-sky-300" },
  { key: "emails_blocked", label: "Bloqués", Icon: ShieldMinus, tone: "bg-amber-500/15 text-amber-800 dark:text-amber-300" },
] as const;

export function AliasOverview({ aliases, filtered, paginated }: {
  aliases: Alias[]; filtered: boolean; paginated: boolean;
}) {
  const available = counters.filter(({ key }) => aliases.some(alias => alias[key] != null));
  if (!available.length) return null;
  const scope = filtered ? "Résultats affichés" : paginated ? "Alias de cette page" : "Tous les alias";
  return (
    <section aria-label="Vue d’ensemble" className="space-y-3 py-1">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className="text-lg font-bold tracking-tight text-ink">Vue d’ensemble</h2>
        <p className="text-xs text-ink-muted">{scope} · Cumul</p>
      </div>
      <dl className="grid grid-cols-2 gap-2 @min-[42rem]:grid-cols-4 @min-[42rem]:gap-3">
        {available.map(({ key, label, Icon, tone }) => {
          const complete = aliases.every(alias => alias[key] != null);
          const total = aliases.reduce((sum, alias) => sum + (alias[key] ?? 0), 0);
          return (
            <div key={key} className="relative min-w-0 rounded-2xl border border-line bg-surface p-3 @min-[22rem]:pl-14 @min-[48rem]:p-4 @min-[48rem]:pl-16">
              <dt className="text-xs font-medium text-ink-muted">
                <span className={cn("absolute top-1/2 left-3 hidden size-9 -translate-y-1/2 place-items-center rounded-xl @min-[22rem]:grid @min-[48rem]:left-4", tone)}><Icon aria-hidden size={19} /></span>
                {label}
              </dt>
              <dd className="mt-1 text-xl leading-tight font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
                {complete ? total.toLocaleString("fr-FR") : <span className="text-xs font-medium text-ink-muted">Incomplet</span>}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

export function AliasTraffic({ alias, maximum }: { alias: Alias; maximum: number }) {
  if (alias.emails_forwarded == null && alias.emails_sent == null) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-medium text-ink-soft tabular-nums">
      {counters.slice(0, 2).map(({ key, label, Icon }) => {
        const value = alias[key];
        if (value == null) return null;
        const incoming = key === "emails_forwarded";
        return (
          <span key={key} title={label} className="inline-flex items-center gap-1">
            <Icon aria-hidden size={13} className={incoming ? "text-accent" : "text-teal-700 dark:text-teal-300"} />
            <span className="sr-only">{label} : </span>{value.toLocaleString("fr-FR")}
            <span aria-hidden className="ml-1 hidden h-1.5 w-16 overflow-hidden rounded-full bg-surface-2 @min-[44rem]:block">
              <span className={cn("block h-full rounded-full", incoming ? "bg-accent" : "bg-teal-500")} style={{ width: `${100 * value / maximum}%` }} />
            </span>
          </span>
        );
      })}
    </span>
  );
}
