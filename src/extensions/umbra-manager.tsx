import { useState } from "react";
import { AtSign, ChevronDown, Copy, MailPlus, Plus, RefreshCw, Search, Unplug, X } from "lucide-react";
import { Switch } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { danger, field, primary, secondary, subtle } from "./styles";
import { useAliasAdvice } from "./umbra-advice";
import type { Alias, Page, UmbraSession } from "./umbra-api";
import { UmbraComposer } from "./umbra-compose";
import { AliasDetails, CreateAlias } from "./umbra-editor";
import { AliasOverview, AliasTraffic } from "./umbra-stats";
import { AliasLogs } from "./umbra-logs";
import { useUmbraAction } from "./umbra-manager-action";

const tones = ["bg-accent-soft text-accent-ink", "bg-teal-500/10 text-teal-800 dark:text-teal-300", "bg-amber-500/15 text-amber-800 dark:text-amber-300", "bg-sky-500/10 text-sky-800 dark:text-sky-300"];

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

  const visible = page ? (created ? [created, ...page.aliases] : page.aliases) : [];
  const maximum = visible.reduce((max, alias) => Math.max(max, alias.emails_forwarded ?? 0, alias.emails_sent ?? 0), 1);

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
    const initial = alias.email.slice(0, 1).toUpperCase();
    return (
      <li key={alias.id} className={cn("min-w-0", advanced ? "px-2 py-2 @min-[32rem]:px-4" : "py-1", open && "bg-accent-soft/30")}>
        <div className="flex items-center justify-between gap-1 @min-[32rem]:gap-3">
          {advanced ? (
            <button type="button" aria-expanded={open} aria-label={`Détails de ${alias.email}`}
              className="focus-ring flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg py-1 text-left hover:text-accent"
              onClick={() => setExpanded(open ? undefined : alias.id)}>
              <span aria-hidden className={cn("mr-1 hidden size-10 shrink-0 place-items-center rounded-2xl font-brand text-lg @min-[26rem]:grid", alias.active ? tones[alias.email.charCodeAt(0) % tones.length] : "bg-surface-2 text-ink-muted")}>{initial}</span>
              <span className="min-w-0 flex-1">
                <bdi dir="ltr" className={cn("block font-semibold break-all", alias.active ? "text-ink" : "text-ink-muted")}>{alias.email}</bdi>
                {!open && alias.description && <bdi className="mt-0.5 block truncate text-xs text-ink-muted">{alias.description}</bdi>}
                {!open && <AliasTraffic alias={alias} maximum={maximum} />}
                {!alias.active && <span className="text-xs text-ink-muted @min-[36rem]:hidden">Suspendu</span>}
                {!open && alias.active && advice(alias) && (
                  <span className="inline-block rounded-full bg-amber-500/10 px-2 text-xs font-semibold text-amber-800 dark:text-amber-300">À vérifier</span>
                )}
              </span>
              <ChevronDown aria-hidden size={15} className={cn("shrink-0 text-ink-muted transition-transform", open && "rotate-180")} />
            </button>
          ) : <span className="min-w-0 break-all text-ink">{alias.email}</span>}
          {advanced && (
            <>
              <span className="hidden w-24 items-center justify-center gap-1.5 text-xs font-semibold text-ink-soft @min-[36rem]:flex">
                <span className={cn("size-2 rounded-full", alias.active ? "bg-emerald-500" : "bg-ink-muted/60")} />
                {alias.active ? "Actif" : "Suspendu"}
              </span>
              <button type="button" className={cn(subtle, "size-11 shrink-0 px-0 text-ink-soft")} title="Copier l’adresse"
                aria-label={`Copier ${alias.email}`} onClick={() => run(async () => {
                  if (!navigator.clipboard) throw new Error("Copie indisponible. Sélectionnez l’adresse pour la copier.");
                  await navigator.clipboard.writeText(alias.email);
                  return "Adresse copiée.";
                })}><Copy aria-hidden size={16} /></button>
            </>
          )}
          {alias.active && capabilities?.compose && (
            <button type="button" aria-label={`Écrire avec ${alias.email}`} title="Écrire avec cet alias" className={cn(subtle, "size-11 shrink-0 px-0")}
              onClick={() => setWriting(alias.id)}><MailPlus aria-hidden size={17} /></button>
          )}
          {!alias.active && capabilities?.compose && <span aria-hidden className="hidden size-11 shrink-0 @min-[36rem]:block" />}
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
      {disconnect && <div className="flex items-center gap-2">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><AtSign aria-hidden size={18} /></span>
        <p className="min-w-0 flex-1 font-semibold break-all text-ink">{page && `${page.provider} · `}{destination}</p>
        <button type="button" className={cn(danger, "shrink-0")} onClick={disconnect} title="Déconnecter et effacer le jeton">
          <Unplug aria-hidden size={16} /><span className="sr-only @min-[32rem]:not-sr-only">Déconnecter et effacer le jeton</span>
        </button>
      </div>}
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
          {advanced && <AliasOverview aliases={visible} filtered={!!search && !created} paginated={!!created || page.page > 1 || page.more} />}
          <div className="flex flex-wrap gap-2">
            {advanced && (
              <form role="search" className="flex min-w-0 basis-full gap-1 @min-[28rem]:flex-1" onSubmit={(event) => {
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
              <button type="button" className={cn(primary, "flex-1 @min-[28rem]:flex-none")} onClick={() => { clear(); setCreating(true); setWriting(undefined); }}>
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
          {page.aliases.length > 0 && <ul className={cn("divide-y divide-line", advanced && "rounded-2xl border border-line bg-surface")}>{page.aliases.map(row)}</ul>}
          {page.aliases.length > 0 || created ? (
            <p className="text-xs text-ink-muted">Désactiver un alias interrompt le transfert de ses messages.</p>
          ) : <p className="rounded-2xl border border-dashed border-line p-6 text-center">{search ? "Aucun alias ne correspond à cette recherche." : "Aucun alias sur cette page."}</p>}
          {(page.page > 1 || page.more) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className={secondary} disabled={page.page === 1} onClick={() => load(page.page - 1)}>Précédente</button>
              <span>Page {page.page}</span>
              <button type="button" className={secondary} disabled={!page.more} onClick={() => load(page.page + 1)}>Suivante</button>
            </div>
          )}
        </AliasLogs>
      )}
      {!disconnect && <p className="flex items-center gap-1.5 text-xs text-ink-muted"><AtSign aria-hidden size={14} />{destination}</p>}
    </div>
  );
}
