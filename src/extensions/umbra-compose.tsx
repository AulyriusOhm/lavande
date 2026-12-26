import { lazy, Suspense, useEffect, useId, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { ShieldCheck, X } from "lucide-react";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { useEscapeLayer } from "@/desktop/escape";
import { ApiError } from "@/lib/api";
import { useBackLayer } from "@/lib/back";
import { field, primary, secondary, subtle } from "./styles";
import type { Alias, AliasActions, Page, UmbraSession } from "./umbra-api";
import { useUmbra } from "./use-umbra";

const CreateAlias = lazy(() => import("./umbra-editor").then(({ CreateAlias }) => ({ default: CreateAlias })));

type ComposerProps = {
  session: UmbraSession;
  alias?: Alias;
  to?: string;
  subject?: string;
  onClose: () => void;
};

export function UmbraComposeButton({ reply = false }: { reply?: boolean }) {
  const session = useUmbra();
  if (!session) return null;
  return (
    <>
      <ConnectedButton key={JSON.stringify([session.destination, session.binding])} session={session} />
      {reply && (
        <p className="basis-full rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
          L’envoi depuis ce brouillon révèle votre adresse réelle. Pour la masquer, revenez au message reçu et choisissez « Répondre avec l’alias ».
        </p>
      )}
    </>
  );
}

function ConnectedButton({ session }: { session: UmbraSession }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-label="Écrire avec un alias Umbra"
        title="Nouveau message séparé avec un alias Umbra" onClick={() => setOpen(true)}
        className="focus-ring inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2.5 text-xs font-bold text-accent-ink">
        <ShieldCheck className="size-4" aria-hidden />Alias Umbra
      </button>
      {open && <UmbraComposer session={session} onClose={() => setOpen(false)} />}
    </>
  );
}

function AliasPicker({ session, onSelect, onCancel }: {
  session: UmbraSession;
  onSelect: (alias: Alias) => void;
  onCancel?: () => void;
}) {
  const { binding, destination, invoke } = session;
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ page: 1, search: "" });
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    setPage(undefined);
    setError("");
    invoke("list", { binding, page: query.page, ...(query.search && { search: query.search }) }).then((result) => {
      if (!current) return;
      if (result.binding !== binding || result.destination !== destination) {
        setError("Connexion modifiée. Fermez ce message et rouvrez Umbra.");
      } else if (result.capabilities.compose !== true) {
        setError("Ce service ne permet pas l’envoi depuis un alias Umbra.");
      } else {
        setPage(result);
      }
    }).catch(() => {
      if (current) setError("Impossible de charger les alias Umbra.");
    });
    return () => { current = false; };
  }, [binding, destination, invoke, query]);

  const cancel = onCancel && <button type="button" className={secondary} onClick={onCancel}>Annuler le changement d’alias</button>;
  if (error) return <><p role="alert">{error}</p>{cancel}</>;
  if (creating) return (
    <Suspense fallback={<p role="status">Chargement du formulaire…</p>}>
      <CreateAlias session={session} onCreated={onSelect} onCancel={() => setCreating(false)} />
    </Suspense>
  );
  const active = page?.aliases.filter((item) => item.active);
  return (
    <>
      {cancel}
      <form className="flex flex-wrap gap-2" autoComplete="off" onSubmit={(event) => {
        event.preventDefault();
        setQuery({ page: 1, search: search.trim() });
      }}>
        <input type="search" maxLength={256} className={`${field} flex-1 basis-44`} aria-label="Rechercher un alias actif"
          placeholder="Rechercher un alias actif" value={search} onChange={(event) => setSearch(event.target.value)} />
        <button className={secondary} disabled={!page}>Rechercher</button>
      </form>
      {!page ? <p role="status">Chargement des alias…</p> : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold">Choisir l’alias d’envoi</h3>
            <button type="button" className={subtle} onClick={() => setCreating(true)}>Créer un alias</button>
          </div>
          {active?.length ? (
            <ul className="divide-y divide-line">
              {active.map((item) => (
                <li key={item.id}>
                  <button type="button" className="focus-ring min-h-11 w-full rounded-lg px-2 py-2 text-left hover:bg-accent-soft"
                    onClick={() => onSelect(item)}>
                    <bdi dir="ltr" className="font-semibold text-accent-ink">{item.email}</bdi>
                    {item.description && <span className="block text-xs text-ink-muted">{item.description}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p>Aucun alias actif sur cette page.</p>}
          {(page.page > 1 || page.more) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className={secondary} disabled={page.page === 1}
                onClick={() => setQuery({ ...query, page: page.page - 1 })}>Précédente</button>
              <span>Page {page.page}</span>
              <button type="button" className={secondary} disabled={!page.more}
                onClick={() => setQuery({ ...query, page: page.page + 1 })}>Suivante</button>
            </div>
          )}
        </>
      )}
    </>
  );
}

const encoder = new TextEncoder();

function validRecipient(address: string) {
  const match = /^([a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})@([a-z0-9.-]+)$/.exec(address);
  if (!match || address.length > 254 || /^\.|\.$|\.\./.test(match[1])) return false;
  const labels = match[2].split(".");
  return labels.length > 1 && labels.every((label) => label.length > 0 && label.length <= 63 && !label.startsWith("-") && !label.endsWith("-"));
}

function validationError(message: AliasActions["send"]["input"]) {
  if (message.to && !validRecipient(message.to)) return "Indiquez une seule adresse e-mail valide, sans nom ni séparateur.";
  if (/[\p{Cc}\u2028\u2029]/u.test(message.subject)) return "L’objet doit tenir sur une seule ligne.";
  if ([...message.subject].length > 512) return "L’objet dépasse 512 caractères.";
  if (/(?![\t\r\n])\p{Cc}/u.test(message.body)) return "Le message contient un caractère de contrôle non autorisé.";
  if (encoder.encode(message.body).length > 20 * 1024) return "Le message dépasse 20 Kio en UTF-8.";
  // L’enveloppe du magasin et les échappements JSON comptent aussi dans la limite HTTP.
  const payload = { sha256: "0".repeat(64), request: { ...message, action: "send" } };
  if (encoder.encode(JSON.stringify(payload)).length > 32 * 1024) return "Envoi trop volumineux. Raccourcissez l’objet ou le message.";
  return "";
}

function blockDrop(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export function UmbraComposer(props: ComposerProps) {
  const { session, alias, to, subject } = props;
  const key = JSON.stringify([session.destination, session.binding, alias?.id, alias?.email, alias?.active, to, subject]);
  return <ComposerDialog key={key} {...props} />;
}

function ComposerDialog({ session, alias, to = "", subject = "", onClose }: ComposerProps) {
  const [identity, setIdentity] = useState(alias);
  const [recipient, setRecipient] = useState(to);
  const [title, setTitle] = useState(subject);
  const [body, setBody] = useState("");
  const [step, setStep] = useState<"pick" | "edit" | "review" | "sending" | "sent" | "uncertain">(alias ? "edit" : "pick");
  const attempted = useRef(false);
  const dialog = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = () => { if (step !== "sending") onClose(); };
  useFocusTrap(dialog, true);
  useEscapeLayer(true, close);
  useBackLayer(true, close);
  useEffect(() => {
    if (content.current) content.current.scrollTop = 0;
    if (step !== "edit") content.current?.focus();
  }, [identity, step]);

  const message = {
    binding: session.binding, id: identity?.id ?? "", email: identity?.email ?? "",
    to: recipient.trim().toLowerCase(), subject: title.trim(), body,
  };
  const error = validationError(message);
  const ready = identity?.active && message.to && message.subject && body.trim() && !error;

  async function send() {
    if (!ready || step !== "review" || attempted.current) return;
    attempted.current = true;
    setStep("sending");
    try {
      const result = await session.invoke("send", message);
      setStep(result?.sent === true ? "sent" : "uncertain");
    } catch (reason) {
      if (reason instanceof ApiError && reason.kind === "alias_inactive") {
        attempted.current = false;
        setIdentity({ ...identity, active: false });
        setStep("edit");
      } else {
        setStep("uncertain");
      }
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[170] flex items-center justify-center bg-scrim pt-[env(safe-area-inset-top)] pb-[max(var(--ime-bottom),env(safe-area-inset-bottom))] backdrop-blur-sm sm:px-4"
      onClick={(event) => event.stopPropagation()} onSubmit={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()} onContextMenu={(event) => event.stopPropagation()}
      onDragEnter={blockDrop} onDragOver={blockDrop} onDragLeave={blockDrop} onDrop={blockDrop}
      onKeyDown={(event) => {
        if (event.key !== "Tab" && event.key !== "Escape") event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") event.preventDefault();
      }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="flex h-full max-h-full w-full max-w-xl flex-col bg-surface text-sm text-ink shadow-2xl sm:h-auto sm:max-h-[min(90dvh,100%)] sm:rounded-3xl">
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2">
          <ShieldCheck className="size-5 shrink-0 text-accent-ink" aria-hidden />
          <h2 id={titleId} className="flex-1 text-base font-bold">Message privé · Umbra</h2>
          <button type="button" aria-label="Fermer le message Umbra" disabled={step === "sending"} onClick={close} className={subtle}>
            <X className="size-5" aria-hidden />
          </button>
        </header>
        <div ref={content} tabIndex={-1} className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 outline-none [overflow-wrap:anywhere] sm:p-5">
          <div className="space-y-1 rounded-2xl bg-accent-soft p-3 text-xs leading-relaxed">
            <p className="font-bold">Service : <bdi dir="ltr">{session.destination}</bdi></p>
            <p>Message séparé du brouillon habituel, sans sauvegarde automatique. Texte brut, sans signature ni pièce jointe. Envoi uniquement via Umbra.</p>
          </div>
          {step === "pick" && (
            <AliasPicker session={session} onSelect={(next) => { setIdentity(next); setStep("edit"); }}
              onCancel={identity ? () => setStep("edit") : undefined} />
          )}
          {identity && step === "edit" && (
            <form autoComplete="off" className="space-y-3" onSubmit={(event) => {
              event.preventDefault();
              if (ready) setStep("review");
            }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>De : <bdi dir="ltr" className="font-bold">{identity.email}</bdi></p>
                {!alias && <button type="button" className={subtle} onClick={() => setStep("pick")}>Changer d’alias</button>}
              </div>
              {!identity.active && (
                <p role="alert" className="rounded-xl bg-amber-500/10 p-3 font-semibold">
                  Message non envoyé : cet alias est inactif. {alias ? "Copiez votre texte avant de fermer ce message." : "Choisissez un alias actif pour continuer."}
                </p>
              )}
              <label className="block">Destinataire unique
                <input type="email" required className={field} dir="ltr" autoCapitalize="none" spellCheck={false} value={recipient}
                  onChange={(event) => setRecipient(event.target.value)} />
              </label>
              <label className="block">Objet
                <input required className={field} value={title} onChange={(event) => setTitle(event.target.value)} />
              </label>
              <label className="block">Message en texte brut
                <textarea required rows={7} className={field} value={body} onChange={(event) => setBody(event.target.value)} />
              </label>
              {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
              <button className={primary} disabled={!ready}>Vérifier avant l’envoi</button>
            </form>
          )}
          {identity?.active && step !== "edit" && step !== "pick" && (
            <>
              {step === "review" && <h3 className="font-bold">Vérifiez l’identité et le destinataire</h3>}
              {step === "sending" && <p role="status">Envoi via Umbra…</p>}
              {step === "sent" && <p role="status">Envoi confirmé par Umbra.</p>}
              {step === "uncertain" && (
                <p role="alert" className="rounded-xl bg-amber-500/10 p-3 font-semibold">
                  Envoi non confirmé. Le message a peut-être déjà été envoyé. Vérifiez dans Umbra avant tout nouvel envoi. Aucune nouvelle tentative automatique.
                </p>
              )}
              <div className="space-y-1">
                <p>De : <bdi dir="ltr" className="font-bold">{identity.email}</bdi></p>
                <p>À : <bdi dir="ltr" className="font-bold">{message.to}</bdi></p>
                <p>Objet : <bdi>{message.subject}</bdi></p>
              </div>
              <p className="whitespace-pre-wrap rounded-xl bg-surface-2 p-3">{body}</p>
              {step === "review" && (
                <div className="flex flex-wrap justify-between gap-2">
                  <button type="button" className={secondary} onClick={() => setStep("edit")}>Modifier</button>
                  <button type="button" className={primary} onClick={(event) => { if (event.detail < 2) void send(); }}>
                    Confirmer l’envoi via Umbra
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>, document.body,
  );
}
