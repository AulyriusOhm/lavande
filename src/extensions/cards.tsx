import { useState, type ReactNode } from "react";
import {
  ArrowUpCircle, BadgeCheck, Check, Cpu, Download, FileText, KeyRound, MailCheck,
  RefreshCw, Settings2, ShieldCheck, Trash2, Unplug,
} from "lucide-react";
import { Switch } from "@/components/ui/primitives";
import { access as sdkAccess } from "./sdk";
import type { Inspection, Installed, Manifest, Mutate, Offer, Source } from "./store";
import { card, danger, primary, secondary, subtle } from "./styles";

const access = {
  ...sdkAccess,
  mail_scan: "Autoriser Rspamd, installé séparément sur cette instance, à lire le contenu brut des nouveaux mails en local pour filtrer les notifications.",
  spam_move: "Déplacer automatiquement les indésirables vers Spam, si vous activez cette option.",
  spam_learn: "Apprendre de vos déplacements vers ou depuis Spam, si vous activez cette option.",
};

function Permissions({ manifest }: { manifest: Manifest }) {
  if (!manifest.permissions.length) return <p>Aucune permission requise. Traitement sans accès réseau.</p>;
  return (
    <ul className="space-y-1">
      {manifest.permissions.map((key) => (
        <li key={key} className="flex items-start gap-2"><ShieldCheck aria-hidden className="mt-0.5 shrink-0 text-accent" size={16} />{manifest.id === "umbra" && key === "remote_write"
          ? "À votre demande : gérer les alias et leurs filtres, libérer des messages et envoyer du texte depuis un alias."
          : access[key]}</li>
      ))}
    </ul>
  );
}

export const panelIcons = { aliases: MailCheck, template: FileText, wasm: Cpu, rspamd: ShieldCheck };

function Identity({ manifest, source, children }: { manifest: Manifest; source?: Source; children?: ReactNode }) {
  const Icon = panelIcons[manifest.panel.kind];
  return (
    <div className="flex items-start gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><Icon aria-hidden size={21} /></span>
      <div className="min-w-0 flex-1">
        <h3 className="text-[15px] leading-snug font-bold text-ink"><bdi>{manifest.name}</bdi></h3>
        <p className="text-xs text-ink-muted"><bdi>{manifest.author}</bdi> · v{manifest.version}</p>
        {source && (
          <p className="mt-1 flex items-center gap-1 text-xs font-medium text-ink-soft">
            {source.official && <BadgeCheck className="shrink-0 text-accent" aria-label="Source officielle" size={15} />}
            <bdi>{source.name}</bdi>
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

function Confirm({ label, onConfirm, onCancel, destructive, children }: {
  label: string; onConfirm: () => void; onCancel: () => void; destructive?: boolean; children: ReactNode;
}) {
  return (
    <div className="space-y-3 rounded-xl bg-surface-2 p-3">
      {children}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={destructive ? danger : primary} onClick={onConfirm}>{label}</button>
        <button type="button" className={secondary} onClick={onCancel}>Annuler</button>
      </div>
    </div>
  );
}

export function OfferCard({ offer, source, current, update, mutate, manage }: {
  offer: Offer; source: Source; current?: Installed; update: boolean; mutate: Mutate; manage: () => void;
}) {
  const { manifest, sourceId, sha256 } = offer;
  const [confirm, setConfirm] = useState(false);
  const install = () => mutate({ action: "install", sourceId, id: manifest.id, sha256 });
  const conflict = current && (current.sourceId !== sourceId || current.publicKey !== source.publicKey);
  return (
    <article className={`${card} flex flex-col`}>
      <Identity manifest={manifest} source={source} />
      <p className="flex-1"><bdi>{manifest.description}</bdi></p>
      {confirm && current ? (
        <Confirm label="Confirmer la mise à jour" onCancel={() => setConfirm(false)} onConfirm={install}>
          <p>v{current.manifest.version} → v{manifest.version} · Après la mise à jour, vous devrez réactiver l’extension.</p>
          <Permissions manifest={manifest} />
        </Confirm>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-muted">{manifest.category}</span>
          {!current && <button type="button" className={primary} onClick={install}><Download aria-hidden size={15} />Installer</button>}
          {conflict && <span>Identifiant déjà utilisé par une autre source ou clé.</span>}
          {update && <button type="button" className={primary} onClick={() => setConfirm(true)}><ArrowUpCircle aria-hidden size={16} />Mettre à jour</button>}
          {current && !conflict && !update && <button type="button" className={subtle} onClick={manage}><Check aria-hidden size={16} />Installée</button>}
        </div>
      )}
    </article>
  );
}

export function InstalledCard({ item, source, mutate, open }: {
  item: Installed; source?: Source; mutate: Mutate; open: () => void;
}) {
  const [confirm, setConfirm] = useState<"enable" | "uninstall">();
  const { manifest, sha256, enabled, sourceId } = item;
  const { id, permissions } = manifest;
  const missing = sourceId !== null && source?.publicKey !== item.publicKey;
  const cancel = () => setConfirm(undefined);
  function toggle(enabled: boolean) {
    cancel();
    mutate({ action: "enable", id, sha256, enabled, permissions });
  }
  return (
    <article className={card}>
      <Identity manifest={manifest} source={missing ? undefined : source}>
        <Switch label={manifest.name} checked={enabled} disabled={!!confirm || (missing && !enabled)}
          onChange={(value) => value ? setConfirm("enable") : toggle(false)} />
      </Identity>
      {missing && <p>Source absente ou clé différente. Rétablissez la source d’origine pour réactiver cette extension.</p>}
      {sourceId === null && <p className="text-xs text-ink-muted">Importée depuis un fichier</p>}
      {confirm === "enable" && (
        <Confirm label="Autoriser et activer" onCancel={cancel} onConfirm={() => toggle(true)}>
          <p className="font-bold text-ink">Activer <bdi>{manifest.name}</bdi> sur tous les appareils de cette instance ?</p>
          <Permissions manifest={manifest} />
        </Confirm>
      )}
      {enabled && !missing && !confirm && (
        <div className="space-y-2">
          <button type="button" className={secondary} onClick={open}>
            <Settings2 aria-hidden size={16} />Ouvrir les réglages
          </button>
          {permissions.includes("credentials") && <p className="text-xs text-ink-muted">Désactiver efface le jeton de Lavande. Pour le révoquer, utilisez le site du fournisseur.</p>}
        </div>
      )}
      {confirm === "uninstall" ? (
        <Confirm label="Confirmer la suppression" destructive onCancel={cancel}
          onConfirm={() => mutate({ action: "uninstall", id, sha256 })}>
          <p>Supprimer <bdi>{manifest.name}</bdi> de cette instance et retirer ses autorisations ?</p>
        </Confirm>
      ) : !confirm && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <details className="min-w-0 flex-1 space-y-2">
            <summary className="focus-ring cursor-pointer py-3 font-semibold text-accent">Détails et permissions</summary>
            <p>{manifest.description}</p>
            <Permissions manifest={manifest} />
            <p className="text-xs">{id} · Clé publique</p>
            <code className="block break-all text-xs">{item.publicKey}</code>
          </details>
          <button type="button" className={danger} onClick={() => setConfirm("uninstall")}><Trash2 aria-hidden size={15} />Supprimer</button>
        </div>
      )}
    </article>
  );
}

export function SourceCard({ source, mutate }: { source: Source; mutate: Mutate }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <article className={card}>
      <div className="flex items-center gap-2">
        {source.official && <BadgeCheck aria-label="Source officielle" className="shrink-0 text-accent" size={19} />}
        <h3 className="text-[15px] font-bold text-ink"><bdi>{source.name}</bdi></h3>
      </div>
      <p>{source.url ?? "Catalogue intégré · hors ligne"}</p>
      <details>
        <summary className="focus-ring cursor-pointer py-2 font-semibold text-accent">Clé publique</summary>
        <code className="break-all text-xs">{source.publicKey}</code>
      </details>
      {confirm ? (
        <Confirm label="Confirmer le retrait" destructive onCancel={() => setConfirm(false)}
          onConfirm={() => mutate({ action: "remove_source", sourceId: source.id })}>
          <p>Retirer cette source désactive toutes ses extensions sans les désinstaller.</p>
        </Confirm>
      ) : (
        <div className="flex flex-wrap gap-2">
          {source.url && <button type="button" className={secondary} onClick={() => mutate({ action: "refresh", sourceId: source.id })}>
            <RefreshCw aria-hidden size={15} />Actualiser
          </button>}
          {!source.official && <button type="button" className={danger} onClick={() => setConfirm(true)}><Unplug aria-hidden size={15} />Retirer</button>}
        </div>
      )}
    </article>
  );
}

export function KeyCheck({ review, cancel, mutate }: { review: Inspection; cancel: () => void; mutate: Mutate }) {
  const [checked, setChecked] = useState(false);
  const publicKey = review.kind === "source" ? review.source.publicKey : review.item.publicKey;
  return (
    <section className={card}>
      {review.kind === "source" ? (
        <><h3 className="font-bold text-ink"><bdi>{review.source.name}</bdi></h3><p>{review.url}</p></>
      ) : (
        <>
          <Identity manifest={review.item.manifest} />
          <p>{review.item.manifest.description}</p>
          <Permissions manifest={review.item.manifest} />
          <p>Installation désactivée, sans ajouter de source de confiance. Une mise à jour nécessite une nouvelle activation.</p>
        </>
      )}
      <div className="space-y-2 rounded-xl bg-surface-2 p-3">
        <p className="flex items-center gap-2 font-bold text-ink"><KeyRound size={16} aria-hidden />Clé publique Ed25519</p>
        <code dir="ltr" className="block select-all break-all text-ink">{publicKey}</code>
        <p>Comparez cette clé avec celle fournie par l’éditeur via un autre canal de confiance.</p>
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-2">
        <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        J’ai vérifié la clé publique et elle correspond.
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!checked} onClick={() => {
          if (review.kind === "source") mutate({ action: "add_source", url: review.url, publicKey });
          else mutate({ action: "install_file", file: review.file, sha256: review.item.sha256, publicKey });
        }}>{review.kind === "source" ? "Ajouter la source" : "Installer le fichier"}</button>
        <button type="button" className={secondary} onClick={cancel}>Annuler</button>
      </div>
    </section>
  );
}
