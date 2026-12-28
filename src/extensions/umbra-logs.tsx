import { useState, type ReactNode } from "react";
import { AtSign, History, RefreshCw, ShieldAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { primary, secondary, subtle } from "./styles";
import type { Capabilities, LogEntry, UmbraSession } from "./umbra-api";
import { useUmbraAction } from "./umbra-manager-action";

const sections = [
  { id: "aliases", label: "Alias", Icon: AtSign },
  { id: "journal", label: "Journal", Icon: History },
  { id: "quarantine", label: "Quarantaine", Icon: ShieldAlert },
] as const;

type View = {
  section: "journal" | "quarantine";
  alias?: { id: string; email: string };
  entries: LogEntry[];
  cursor: string | null;
};

const decisions = new Map([
  ["forwarded", "Transféré"], ["quarantined", "En quarantaine"], ["error", "Erreur"], ["blocked", "Bloqué"],
]);

export function AliasLogs({ session: { binding, invoke }, capabilities, children }: {
  session: UmbraSession;
  capabilities?: Capabilities;
  children: ReactNode;
}) {
  const [view, setView] = useState<View>();
  const [confirm, setConfirm] = useState<string>();
  const { run, feedback, clear } = useUmbraAction();
  if (!capabilities?.filter_logs) return children;

  function load(section: View["section"], alias?: View["alias"], cursor?: string | null) {
    setConfirm(undefined);
    void run(async () => {
      const result = await invoke("logs", {
        binding,
        ...(alias && { alias_id: alias.id }), ...(cursor && { cursor }),
      });
      // Umbra retient aussi les erreurs IA. Un seul curseur conserve l’ordre des deux décisions.
      const entries = section === "journal" ? result.data : result.data.filter((entry) =>
        !entry.released_at && (entry.decision === "quarantined" || entry.decision === "error"));
      setView({ section, alias, cursor: result.next_cursor, entries: cursor && view ? [...view.entries, ...entries] : entries });
    });
  }

  function release(current: View, id: string) {
    setConfirm(undefined);
    void run(async () => {
      const result = await invoke("release", { binding, id });
      if (!result.released && !result.already_released) throw new Error("Libération non confirmée. Actualisez le journal.");
      const entries = current.section === "quarantine" ? current.entries.filter((entry) => entry.id !== id)
        : current.entries.map((entry) => entry.id === id ? { ...entry, releasable: false, decision: "forwarded" } : entry);
      setView({ ...current, entries });
      return result.already_released ? "Ce message avait déjà été libéré." : "Message libéré.";
    });
  }

  const selected = view?.section ?? "aliases";
  return (
    <>
      <nav aria-label="Activité des alias" className="flex gap-1 border-b border-line @min-[32rem]:gap-5">
        {sections.map(({ id, label, Icon }) => (id !== "quarantine" || capabilities.quarantine) && (
          <button type="button" key={id} aria-pressed={id === selected} onClick={() => {
            if (id === selected) return;
            if (id !== "aliases") return load(id);
            clear();
            setView(undefined);
            setConfirm(undefined);
          }} className={cn("focus-ring -mb-px flex min-h-11 min-w-0 flex-auto items-center justify-center gap-1.5 border-b-2 px-1 text-xs font-semibold @min-[32rem]:flex-none @min-[32rem]:px-3 @min-[32rem]:text-sm",
            selected === id ? "border-accent text-accent" : "border-transparent text-ink-soft hover:text-ink")}>
            <Icon aria-hidden size={16} className="hidden shrink-0 @min-[21rem]:block" />{label}
          </button>
        ))}
      </nav>
      {feedback}
      {!view ? children : (
        <section className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {view.alias ? (
              <button type="button" className={cn(subtle, "bg-accent-soft")} aria-label="Tous les alias" onClick={() => load(view.section)}>
                <bdi className="break-all">{view.alias.email}</bdi><X aria-hidden size={15} className="shrink-0" />
              </button>
            ) : <h3 className="font-bold text-ink">{view.section === "journal" ? "Journal du filtre" : "Messages en quarantaine"}</h3>}
            <button type="button" className={secondary} onClick={() => load(view.section, view.alias)}>
              <RefreshCw aria-hidden size={15} />Actualiser
            </button>
          </div>
          {!view.entries.length && <p>{view.cursor ? "Aucun résultat sur les pages chargées. Consultez la suite du journal."
            : view.section === "journal" ? "Aucune décision enregistrée." : "Aucun message en quarantaine."}</p>}
          <ol className="divide-y divide-line">
            {view.entries.map((entry) => {
              const { id, alias_address, alias_id, subject, from, received_at, decision } = entry;
              return (
                <li key={id} className="min-w-0 space-y-1 py-3 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <span className={cn("rounded-full px-2 py-0.5 font-semibold", decision === "forwarded" ? "bg-accent-soft text-accent-ink" : "bg-amber-500/10 text-amber-800 dark:text-amber-300")}>
                      {decisions.get(decision) ?? decision}
                    </span>
                    <time className="text-ink-muted" dateTime={received_at}>{new Date(received_at).toLocaleString("fr-FR")}</time>
                  </div>
                  <p className="font-semibold text-ink"><bdi>{subject || "(Sans objet)"}</bdi></p>
                  <p><bdi dir="ltr">{from}</bdi> → {alias_address && !view.alias ? (
                    <button className="focus-ring max-w-full rounded text-left font-medium break-all text-accent hover:underline" type="button"
                      aria-label={`Filtrer par ${alias_address}`} onClick={() => load(view.section, { id: alias_id, email: alias_address })}>
                      <bdi dir="ltr">{alias_address}</bdi>
                    </button>
                  ) : <bdi dir="ltr">{alias_address ?? "Alias indisponible"}</bdi>}</p>
                  {entry.llm_reason && <p className="text-xs text-ink-muted"><bdi>{entry.llm_reason}</bdi></p>}
                  {capabilities.quarantine && entry.releasable && !entry.released_at && decision !== "forwarded" && (
                    confirm === id ? (
                      <div className="space-y-2 rounded-xl bg-surface-2 p-3">
                        <p>Transférer ce message aux destinataires de l’alias malgré la décision du filtre ?</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={primary} onClick={() => release(view, id)}>Confirmer la libération</button>
                          <button type="button" className={secondary} onClick={() => setConfirm(undefined)}>Annuler</button>
                        </div>
                      </div>
                    ) : <button type="button" className={secondary} onClick={() => { clear(); setConfirm(id); }}>Libérer</button>
                  )}
                </li>
              );
            })}
          </ol>
          {view.cursor && (
            <button type="button" className={secondary} onClick={() => load(view.section, view.alias, view.cursor)}>Charger la suite</button>
          )}
        </section>
      )}
    </>
  );
}
