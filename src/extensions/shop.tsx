import { useState, type ReactNode } from "react";
import {
  ArrowUpCircle, Blocks, BookOpen, CheckCircle2, Compass, FileUp, History, Library,
  LoaderCircle, PackageOpen, Plus, RefreshCw, Search, XCircle,
} from "lucide-react";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/utils";
import { InstalledCard, KeyCheck, OfferCard, SourceCard } from "./cards";
import { canUpdate, inspect, type Inspection, type Log, type Mutation, type Snapshot } from "./store";
import { card, field, primary, subtle } from "./styles";

const sections = [
  { id: "discover", label: "Découvrir", Icon: Compass },
  { id: "installed", label: "Installées", Icon: Blocks },
  { id: "updates", label: "Mises à jour", Icon: ArrowUpCircle },
  { id: "sources", label: "Sources", Icon: Library },
] as const;
export type ShopSection = typeof sections[number]["id"];

const events = new Map(Object.entries({
  install: "Installation", install_file: "Import de fichier", update: "Mise à jour", uninstall: "Suppression",
  enable: "Activation", disable: "Désactivation", add_source: "Ajout de source", remove_source: "Retrait de source",
  refresh: "Actualisation", run: "Exécution", connect: "Connexion", disconnect: "Déconnexion",
  settings: "Consultation des réglages", save: "Enregistrement des réglages", probe: "Test de Rspamd",
  list: "Consultation des alias", set_active: "État d’un alias", status: "État de la connexion",
  inspect_alias: "Vérification d’un alias", domains: "Consultation des domaines", create: "Création d’un alias",
  update_alias: "Description d’un alias", filter: "Consultation du filtre IA", save_filter: "Modification du filtre IA",
  logs: "Consultation du journal de filtrage", release: "Sortie de quarantaine", send: "Envoi depuis un alias",
}));

function Journal({ audit, reload }: { audit: Log[]; reload: () => void }) {
  return (
    <details className={cn(card, "py-1")}>
      <summary className="focus-ring cursor-pointer py-3 font-semibold text-ink">
        <History aria-hidden className="mr-2 inline text-accent" size={17} />Journal d’activité
      </summary>
      <button type="button" className={subtle} onClick={reload}><RefreshCw aria-hidden size={15} />Actualiser le journal</button>
      {!audit.length && <p className="pb-3">Aucune activité enregistrée.</p>}
      <ol className="max-h-72 divide-y divide-line overflow-y-auto">
        {audit.map(({ at, id, event, success }, index) => (
          <li key={`${at}-${index}`} className="flex items-start gap-2 py-2">
            {success ? <CheckCircle2 size={16} aria-label="Réussite" className="mt-0.5 shrink-0 text-accent" />
              : <XCircle size={16} aria-label="Échec" className="mt-0.5 shrink-0 text-red-600 dark:text-red-300" />}
            <div className="min-w-0 flex-1">
              <p><strong className="text-ink">{events.get(event) ?? event}</strong> · <bdi>{id}</bdi></p>
              <time className="text-xs text-ink-muted" dateTime={at}>{new Date(at).toLocaleString("fr-FR")}</time>
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-line px-4 py-6 text-center">
      <PackageOpen aria-hidden size={24} className="mx-auto mb-2 text-ink-muted" />{children}
    </div>
  );
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function Shop({ data, signal, section, setSection, update, pending, open, children }: {
  data: Snapshot;
  signal: AbortSignal;
  section: ShopSection;
  setSection: (section: ShopSection) => void;
  update: (body?: Mutation, fileId?: string) => Promise<Snapshot | undefined>;
  pending: boolean;
  open: (id: string) => void;
  children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const busy = pending || inspecting;
  const [review, setReview] = useState<Inspection>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const { sources, installed, available, audit } = data;
  const categories = [...new Set(available.map(({ manifest }) => manifest.category))].sort((a, b) => a.localeCompare(b, "fr"));
  const offers = available.map((offer) => {
    const source = sources.find((source) => source.id === offer.sourceId)!;
    const current = installed.find((item) => item.manifest.id === offer.manifest.id);
    return { offer, source, current, update: !!current && canUpdate(current, offer, source.publicKey) };
  });
  const updates = offers.filter(({ update }) => update);
  const term = normalize(query.trim());
  const visible = section === "updates" ? updates : offers.filter(({ offer: { manifest: m }, source }) =>
    (!category || category === m.category) && [m.name, m.author, m.description, m.category, source.name, m.id]
      .some((value) => normalize(value).includes(term)));

  function navigate(next: ShopSection) {
    setSection(next);
    setReview(undefined);
    setError("");
    setNotice("");
  }

  async function verify(input: string | File) {
    if (busy || signal.aborted) return;
    setInspecting(true);
    setNotice("");
    setError("");
    try {
      const result = await inspect(input, signal);
      if (result.kind === "file") {
        const current = installed.find(({ manifest }) => manifest.id === result.item.manifest.id);
        if (current && !canUpdate(current, result.item, result.item.publicKey)) {
          throw new Error("Une mise à jour exige la même source, la même clé et une version supérieure.");
        }
      }
      if (!signal.aborted) setReview(result);
    } catch (reason) {
      if (!signal.aborted) setError(errorText(reason));
    } finally {
      setInspecting(false);
    }
  }

  async function mutate(body?: Mutation) {
    if (busy || signal.aborted) return;
    setError("");
    setNotice("");
    try {
      const fileId = body?.action === "install_file" && review?.kind === "file" ? review.item.manifest.id : undefined;
      const next = await update(body, fileId);
      if (!next) return;
      setReview(undefined);
      if (!next.available.some(({ manifest }) => manifest.category === category)) setCategory("");
      switch (body?.action) {
        case "install":
        case "install_file":
          setSection("installed");
          setNotice("Extension installée et désactivée. Utilisez son interrupteur pour l’activer.");
          break;
        case "uninstall": setNotice("Extension supprimée."); break;
        case "add_source": setNotice("Source ajoutée. Retrouvez ses extensions dans Découvrir."); break;
        case "remove_source": setNotice("Source retirée et extensions associées désactivées."); break;
        case "refresh": setNotice("Source actualisée."); break;
      }
    } catch (reason) {
      if (!signal.aborted) setError(errorText(reason));
    }
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3" aria-busy={busy}>
      <nav aria-label="Boutique d’extensions" className="grid grid-cols-2 gap-1 rounded-2xl bg-surface-2 p-1 @min-[32rem]:grid-cols-4">
        {sections.map(({ id, label, Icon }) => (
          <button key={id} type="button" aria-pressed={section === id} onClick={() => navigate(id)}
            className={cn("focus-ring flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-1 text-[12.5px] font-semibold transition-colors",
              section === id ? "bg-surface text-accent shadow-sm" : "text-ink-soft hover:text-ink")}>
            <Icon size={16} aria-hidden className="shrink-0" />{label}
            {id === "updates" && updates.length > 0 && <span className="rounded-full bg-accent px-1.5 text-[11px] text-accent-contrast">{updates.length}</span>}
          </button>
        ))}
      </nav>
      {busy && <p role="status" className="flex items-center gap-2"><LoaderCircle aria-hidden size={15} className="animate-spin" />Opération en cours…</p>}
      {notice && <p role="status" className="rounded-xl bg-accent-soft px-3 py-2 text-ink">{notice}</p>}
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      {review && <KeyCheck review={review} cancel={() => setReview(undefined)} mutate={mutate} />}
      {!review && section === "discover" && (
        <>
          <div className="flex flex-wrap gap-2">
            <label className="relative min-w-0 flex-[2_1_13rem]">
              <Search size={16} aria-hidden className="pointer-events-none absolute top-3.5 left-3 text-ink-muted" />
              <input aria-label="Rechercher une extension" type="search" placeholder="Rechercher une extension" className={cn(field, "pl-9")}
                value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <select className={cn(field, "flex-[1_1_10rem]")} aria-label="Catégorie" value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">Toutes les catégories</option>
              {categories.map((name) => <option key={name}>{name}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <p className="text-xs text-ink-muted">{visible.length} extension{visible.length > 1 ? "s" : ""}</p>
            <label className={`${subtle} relative cursor-pointer focus-within:ring-2 focus-within:ring-accent`}>
              <FileUp size={16} aria-hidden />Importer un fichier
              <input type="file" accept=".lavande-ext" className="sr-only" onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void verify(file);
              }} />
            </label>
          </div>
          {!visible.length && <Empty>Aucune extension ne correspond à cette sélection.</Empty>}
        </>
      )}
      {section === "updates" && (
        <>
          {!updates.length && <Empty>Aucune mise à jour disponible dans les catalogues actuels.</Empty>}
          <button type="button" className={subtle} onClick={() => navigate("sources")}><RefreshCw aria-hidden size={15} />Actualiser les sources</button>
        </>
      )}
      {!review && (section === "discover" || section === "updates") && (
        <div className="grid gap-3 @min-[34rem]:grid-cols-2 @min-[54rem]:grid-cols-3">
          {visible.map((props) => <OfferCard key={`${section}:${props.offer.sourceId}:${props.offer.sha256}`} {...props}
            mutate={mutate} manage={() => navigate("installed")} />)}
        </div>
      )}
      {section === "installed" && (
        <>
          {!installed.length && <Empty>Aucune extension installée.<br />
            <button type="button" className={subtle} onClick={() => navigate("discover")}><BookOpen size={16} aria-hidden />Parcourir la boutique</button>
          </Empty>}
          {installed.map((item) => <InstalledCard key={`${item.manifest.id}:${item.sha256}:${item.enabled}`} item={item}
            source={sources.find(({ id }) => id === item.sourceId)} open={() => open(item.manifest.id)} mutate={mutate} />)}
          <Journal audit={audit} reload={() => void mutate()} />
          {children}
        </>
      )}
      {!review && section === "sources" && (
        <>
          <form className={card} onSubmit={(event) => {
            event.preventDefault();
            void verify(String(new FormData(event.currentTarget).get("url")).trim());
          }}>
            <label className="block font-semibold text-ink">Ajouter une source
              <input className={`${field} mt-2 font-normal`} name="url" type="url" required pattern="https://.+" maxLength={1024}
                placeholder="https://exemple.fr/lavande-store.json" autoCapitalize="none" spellCheck={false} />
            </label>
            <button className={primary}><Plus size={16} aria-hidden />Vérifier la source</button>
          </form>
          {sources.map((source) => <SourceCard key={source.id} source={source} mutate={mutate} />)}
        </>
      )}
    </fieldset>
  );
}
