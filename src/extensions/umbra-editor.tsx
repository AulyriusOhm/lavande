import { useState } from "react";
import { AtSign, Dices, Globe2, Plus, Save, Sparkles } from "lucide-react";
import { Switch } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { field, primary, secondary, subtle } from "./styles";
import { AliasAdvice } from "./umbra-advice";
import type { Alias, AliasFilter, Capabilities, UmbraSession } from "./umbra-api";
import { useUmbraAction } from "./umbra-manager-action";

export function CreateAlias({ session: { binding, invoke }, onCreated, onCancel }: {
  session: UmbraSession;
  onCreated: (alias: Alias) => void;
  onCancel: () => void;
}) {
  const [custom, setCustom] = useState(false);
  const [local, setLocal] = useState("");
  const [domains, setDomains] = useState<string[]>();
  const [domain, setDomain] = useState("");
  const [description, setDescription] = useState("");
  const { busy, run, feedback } = useUmbraAction();
  const invalid = custom && !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(local);

  function loadDomains() {
    void run(async () => {
      const result = await invoke("domains", { binding });
      setDomains(result.domains);
      setDomain(result.domains.includes(domain) ? domain : result.default_domain);
    });
  }

  return (
    <form autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      if (invalid || !domain.trim()) return;
      void run(async () => {
        const alias = await invoke("create", {
          binding, domain: domain.trim(), ...(custom && { local_part: local }), description: description.trim(),
        });
        onCreated(alias);
      });
    }}>
      <fieldset disabled={busy} className="min-w-0 space-y-3" aria-busy={busy}>
        <legend className="mb-2 font-bold text-ink">Nouvel alias</legend>
        <div className="@container grid grid-cols-2 gap-1 rounded-2xl bg-surface-2 p-1">
          <button type="button" className={cn(custom ? subtle : secondary, "px-1")} aria-pressed={!custom} onClick={() => setCustom(false)}>
            <Dices aria-hidden size={16} className="hidden @min-[19rem]:block" />Aléatoire
          </button>
          <button type="button" className={cn(custom ? secondary : subtle, "px-1")} aria-pressed={custom} onClick={() => setCustom(true)}>
            <AtSign aria-hidden size={16} className="hidden @min-[19rem]:block" />Personnalisé
          </button>
        </div>
        {custom && (
          <label className="block">Nom avant le @
            <input className={field} required maxLength={64} autoCapitalize="none" spellCheck={false} dir="ltr"
              placeholder="boutique" value={local} aria-invalid={!!local && invalid} onChange={(event) => setLocal(event.target.value)} />
          </label>
        )}
        {invalid && local && <p role="alert">Utilisez des lettres sans accent, des chiffres ou . _ - sans point initial, final ou doublé.</p>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-[1_1_10rem]">Domaine
            {domains ? (
              <select className={field} value={domain} onChange={(event) => setDomain(event.target.value)}>
                {domains.map((name) => <option key={name}>{name}</option>)}
              </select>
            ) : (
              <input className={field} required maxLength={253} autoCapitalize="none" spellCheck={false} dir="ltr" inputMode="url"
                placeholder="exemple.fr" value={domain} onChange={(event) => setDomain(event.target.value)} />
            )}
          </label>
          {!domains && <button className={secondary} type="button" onClick={loadDomains}><Globe2 aria-hidden size={16} />Mes domaines</button>}
        </div>
        <label className="block">Description (facultatif)
          <input className={field} maxLength={512} placeholder="Achats en ligne" value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        {feedback}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={invalid || !domain.trim()}><Plus aria-hidden size={16} />Créer l’alias</button>
          <button type="button" className={secondary} onClick={onCancel}>Annuler</button>
        </div>
      </fieldset>
    </form>
  );
}

const counters = [
  ["emails_forwarded", "Transférés"], ["emails_blocked", "Bloqués"],
  ["emails_replied", "Réponses"], ["emails_sent", "Envoyés"],
] as const;

type DetailsProps = {
  session: UmbraSession;
  alias: Alias;
  capabilities: Capabilities;
  onChange: (alias: Alias) => void;
  llmConfigured?: boolean;
  action?: ReturnType<typeof useUmbraAction>;
  account?: string;
};

export function AliasDetails(props: DetailsProps) {
  return <Details key={JSON.stringify([props.session.binding, props.alias.id])} {...props} />;
}

function Details({ session, alias, capabilities, onChange, llmConfigured, action, account }: DetailsProps) {
  const { binding, invoke } = session;
  const [draft, setDraft] = useState<string>();
  const [filter, setFilter] = useState<AliasFilter>();
  const localAction = useUmbraAction();
  const { busy, run, clear, feedback } = action ?? localAction;
  const description = draft ?? alias.description ?? "";
  const changed = description.trim() !== (alias.description ?? "");
  const stats = counters.filter(([key]) => alias[key] != null);
  const target = { binding, id: alias.id };

  return (
    <fieldset disabled={busy} className="@container min-w-0 space-y-3 [overflow-wrap:anywhere]" aria-busy={busy}>
      {!!stats.length && (
        <dl aria-label="Statistiques" className={cn("gap-2",
          stats.length === 4 ? "grid grid-cols-2 @min-[23rem]:grid-cols-4" : "flex flex-wrap")}>
          {stats.map(([key, title]) => (
            <div key={key} className="flex min-w-0 flex-[1_1_5rem] flex-col-reverse rounded-xl bg-surface px-2 py-1.5 text-center">
              <dt className="text-xs text-ink-muted">{title}</dt>
              <dd className="text-base font-bold text-ink tabular-nums">{alias[key]?.toLocaleString("fr-FR")}</dd>
            </div>
          ))}
        </dl>
      )}
      <AliasAdvice alias={alias} account={account} />
      <form className="flex flex-wrap items-end gap-2" autoComplete="off" onSubmit={(event) => {
        event.preventDefault();
        if (!changed) return;
        void run(async () => {
          const saved = await invoke("update", { ...target, description: description.trim() });
          onChange(saved);
          setDraft(undefined);
          return "Description enregistrée.";
        });
      }}>
        <label className="min-w-0 flex-[1_1_12rem]">Description
          <input className={field} maxLength={512} placeholder="Ajouter une description" value={description}
            onChange={(event) => { clear(); setDraft(event.target.value); }} />
        </label>
        <button className={secondary} disabled={!changed} aria-label="Enregistrer la description" title="Enregistrer la description">
          <Save size={16} aria-hidden />
        </button>
      </form>
      {capabilities.llm_filter && (filter ? (
        <FilterEditor filter={filter} llmConfigured={llmConfigured} onEdit={clear} onSave={(next) => run(async () => {
          setFilter(await invoke("save_filter", { ...target, filter: next }));
          return "Filtre IA enregistré.";
        })} />
      ) : (
        <button type="button" className={secondary} onClick={() => run(async () => setFilter(await invoke("filter", target)))}>
          <Sparkles aria-hidden size={16} className="text-accent" />Afficher le filtre IA
        </button>
      ))}
      {!action && feedback}
    </fieldset>
  );
}

function FilterEditor({ filter, llmConfigured, onEdit, onSave }: {
  filter: AliasFilter;
  llmConfigured?: boolean;
  onEdit: () => void;
  onSave: (filter: AliasFilter) => void;
}) {
  const [enabled, setEnabled] = useState(filter.enabled);
  const [prompt, setPrompt] = useState(filter.prompt);
  return (
    <form className="space-y-2 border-t border-line pt-2" autoComplete="off" onChange={onEdit} onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      onSave({
        enabled, prompt: prompt.trim(), threshold: Number(data.get("threshold")),
        on_error: data.get("on_error") === "forward" ? "forward" : "quarantine", bypass_replies: data.has("bypass_replies"),
      });
    }}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 font-bold text-ink"><Sparkles aria-hidden size={16} className="text-accent" />Filtre IA</h4>
        <Switch label="Activer le filtre IA" checked={enabled} onChange={(value) => { onEdit(); setEnabled(value); }} />
      </div>
      {llmConfigured === false ? (
        <p className="rounded-xl bg-amber-500/10 p-2">Aucun fournisseur IA configuré dans Umbra.</p>
      ) : <p className="text-xs text-ink-muted">Si le filtre est actif, le fournisseur IA configuré dans Umbra analyse les messages de cet alias.</p>}
      <label className="block">Consignes de transfert
        <textarea name="prompt" required={enabled} value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} maxLength={4000} className={field}
          placeholder="Transférer uniquement les confirmations de commande et les factures." />
      </label>
      <div className="grid gap-2 @min-[21rem]:grid-cols-[1fr_1.5fr]">
        <label className="min-w-0">Seuil de transfert
          <input className={field} type="number" required name="threshold" step="any" min={0.05} max={0.95} defaultValue={filter.threshold} />
        </label>
        <label className="min-w-0">En cas d’erreur
          <select className={field} name="on_error" defaultValue={filter.on_error}>
            <option value="quarantine">Mettre en quarantaine</option>
            <option value="forward">Transférer</option>
          </select>
        </label>
      </div>
      <p className="text-xs text-ink-muted">Sous ce seuil (0,05 à 0,95), le message est mis en quarantaine.</p>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" className="size-4 shrink-0 accent-accent" name="bypass_replies" defaultChecked={filter.bypass_replies} />
        Ne pas filtrer les réponses
      </label>
      <p className="text-xs text-ink-soft">Enregistrer peut remplacer le profil partagé par des réglages propres à cet alias. Les autres règles sont conservées.</p>
      {enabled && !prompt.trim() && <p role="alert">Précisez quels messages transférer avant d’activer le filtre.</p>}
      <button disabled={enabled && !prompt.trim()} className={cn(primary, "w-full @min-[21rem]:w-auto")}><Save size={16} aria-hidden />Enregistrer le filtre</button>
    </form>
  );
}
