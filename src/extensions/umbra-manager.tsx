import { useState } from "react";
import { AtSign, ChevronDown, MailPlus, Plus, RefreshCw, Search, Unplug, X } from "lucide-react";
import { Switch } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { danger, field, primary, secondary, subtle } from "./styles";
import { useAliasAdvice } from "./umbra-advice";
import type { Alias, Page, UmbraSession } from "./umbra-api";
import { UmbraComposer } from "./umbra-compose";
import { AliasDetails, CreateAlias } from "./umbra-editor";
import { AliasLogs } from "./umbra-logs";
import { useUmbraAction } from "./umbra-manager-action";

export function AliasManager({ session, advanced, initialPage, disconnect }: {
  session: UmbraSession;
  advanced: boolean;
  initialPage?: Page;
  disconnect?: () => void;
}) {
  const { binding, invoke, destination } = session;
  const advice = useAliasAdvice();
  const [page, setPage] = useState(initialPage);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Alias>();
  const [expanded, setExpanded] = useState<string>();
  const [writing, setWriting] = useState<string>();
  const { busy, run, clear, feedback } = useUmbraAction();
  const capabilities = advanced ? page?.capabilities : undefined;

  function load(number: number, term = search) {
    void run(async () => {
      const next = await invoke("list", { binding, page: number, ...(term && { search: term }) });
      if (next.binding !== binding || next.destination !== destination) throw new Error("Connexion modifiée. Rouvrez Umbra.");
      setPage(next);
      setQuery(term);
      setSearch(term);
      setCreated(undefined);
      setExpanded(undefined);
      setWriting(undefined);
    });
  }

  function update(alias: Alias) {
    if (created?.id === alias.id) setCreated(alias);
    else setPage((current) => current && {
      ...current, aliases: current.aliases.map((item) => item.id === alias.id ? alias : item),
    });
  }

  function toggle(alias: Alias, active: boolean) {
    void run(async () => {
      const changed = await invoke("set_active", { binding, id: alias.id, active });
      if (changed.id !== alias.id || changed.active !== active) throw new Error("État de l’alias non confirmé.");
      update({ ...alias, active });
    });
  }

  function row(alias: Alias) {
    const open = expanded === alias.id;
    return (
      <li key={alias.id} className="min-w-0 py-1">
        <div className="flex items-center justify-between gap-2">
          {advanced ? (
            <button type="button" aria-expanded={open} aria-label={`Détails de ${alias.email}`}
              className="focus-ring flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg py-1 text-left hover:text-accent"
              onClick={() => setExpanded(open ? undefined : alias.id)}>
              <ChevronDown aria-hidden size={16} className={cn("shrink-0 text-accent transition-transform", open && "rotate-180")} />
              <span className="min-w-0">
                <bdi dir="ltr" className={cn("block font-semibold break-all", alias.active ? "text-ink" : "text-ink-muted")}>{alias.email}</bdi>
                {!open && alias.description && <bdi className="block truncate text-xs text-ink-muted">{alias.description}</bdi>}
                {!open && alias.active && advice(alias) && (
                  <span className="inline-block rounded-full bg-amber-500/10 px-2 text-xs font-semibold text-amber-800 dark:text-amber-300">À vérifier</span>
                )}
              </span>
            </button>
          ) : <span className="min-w-0 break-all text-ink">{alias.email}</span>}
          {alias.active && capabilities?.compose && (
            <button type="button" aria-label={`Écrire avec ${alias.email}`} title="Écrire avec cet alias" className={cn(subtle, "shrink-0")}
              onClick={() => setWriting(alias.id)}><MailPlus aria-hidden size={17} /></button>
          )}
          <Switch checked={alias.active} disabled={busy || writing === alias.id} label={alias.email} onChange={(active) => toggle(alias, active)} />
        </div>
        {writing === alias.id && <UmbraComposer session={session} alias={alias} onClose={() => setWriting(undefined)} />}
        {open && capabilities && (
          <div className="my-2 rounded-xl bg-surface-2 p-3">
            <AliasDetails session={session} alias={alias} capabilities={capabilities} llmConfigured={page?.llm_configured} onChange={update} />
          </div>
        )}
      </li>
    );
  }

  return (
    <div className="@container min-w-0 space-y-3">
      <div className="flex items-center gap-2">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><AtSign aria-hidden size={18} /></span>
        <p className="min-w-0 flex-1 font-semibold break-all text-ink">{page && `${page.provider} · `}{destination}</p>
        {disconnect && (
          <button type="button" className={cn(danger, "shrink-0")} onClick={disconnect} title="Déconnecter et effacer le jeton">
            <Unplug aria-hidden size={16} /><span className="sr-only @min-[32rem]:not-sr-only">Déconnecter et effacer le jeton</span>
          </button>
        )}
      </div>
      {feedback}
      {!page && <button type="button" className={primary} onClick={() => load(1)}>Afficher les alias</button>}
      {creating && (
        <CreateAlias session={session} onCancel={() => setCreating(false)} onCreated={(alias) => {
          setCreated(alias);
          setExpanded(alias.id);
          setCreating(false);
        }} />
      )}
      {page && !creating && (
        <AliasLogs session={session} capabilities={capabilities}>
          <div className="flex flex-wrap gap-2">
            {advanced && (
              <form role="search" className="flex min-w-0 flex-[1_1_13rem] gap-1" onSubmit={(event) => {
                event.preventDefault();
                load(1, query.trim());
              }}>
                <input type="search" aria-label="Rechercher un alias" maxLength={256} className={field} placeholder="Adresse ou description"
                  value={query} onChange={(event) => setQuery(event.target.value)} />
                <button className={cn(secondary, "shrink-0")} aria-label="Rechercher" title="Rechercher"><Search aria-hidden size={16} /></button>
              </form>
            )}
            <button type="button" className={secondary} title="Actualiser les alias" onClick={() => load(page.page)}>
              <RefreshCw aria-hidden size={16} /><span className={advanced ? "sr-only" : undefined}>Actualiser les alias</span>
            </button>
            {advanced && (
              <button type="button" className={primary} onClick={() => { clear(); setCreating(true); setWriting(undefined); }}>
                <Plus aria-hidden size={16} />Nouvel alias
              </button>
            )}
          </div>
          {search && (
            <button type="button" className={cn(subtle, "bg-accent-soft")} onClick={() => load(1, "")} aria-label="Effacer la recherche">
              <bdi className="truncate">{search}</bdi><X aria-hidden size={14} className="shrink-0" />
            </button>
          )}
          {created && (
            <div className="rounded-xl border border-accent-ring px-2 pt-2">
              <p role="status" className="px-1 text-xs font-semibold text-accent">Alias créé</p>
              <ul>{row(created)}</ul>
            </div>
          )}
          {page.aliases.length > 0 || created ? (
            <p className="text-xs text-ink-muted">Désactiver un alias interrompt le transfert de ses messages.</p>
          ) : <p>{search ? "Aucun alias ne correspond à cette recherche." : "Aucun alias sur cette page."}</p>}
          <ul className="divide-y divide-line">{page.aliases.map(row)}</ul>
          {(page.page > 1 || page.more) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className={secondary} disabled={page.page === 1} onClick={() => load(page.page - 1)}>Précédente</button>
              <span>Page {page.page}</span>
              <button type="button" className={secondary} disabled={!page.more} onClick={() => load(page.page + 1)}>Suivante</button>
            </div>
          )}
        </AliasLogs>
      )}
    </div>
  );
}
