import { lazy, Suspense, useState } from "react";
import { AtSign, ChevronDown, Pause, Play, Reply } from "lucide-react";
import { replySubject } from "@/lib/draft";
import type { Mail } from "@/lib/mail";
import { danger, primary, secondary } from "./styles";
import type { AliasActions, UmbraSession } from "./umbra-api";
import { useUmbraAction } from "./umbra-manager-action";
import { useUmbra } from "./use-umbra";

const AliasDetails = lazy(() => import("./umbra-editor").then((m) => ({ default: m.AliasDetails })));
const UmbraComposer = lazy(() => import("./umbra-compose").then((m) => ({ default: m.UmbraComposer })));

type Hint = NonNullable<Mail["umbra"]>;
type Details = AliasActions["inspect_alias"]["output"];

export function UmbraReader({ mail }: { mail: Mail }) {
  const session = useUmbra();
  const hint = mail.umbra;
  if (!session || !hint || hint.email.toLowerCase() !== mail.email.toLowerCase()) return null;
  return <ReaderActions key={JSON.stringify([session.binding, mail.id, hint])}
    session={session} hint={hint} subject={mail.subject} account={mail.source?.accountId} />;
}

function ReaderActions({ session, hint, subject, account }: { session: UmbraSession; hint: Hint; subject: string; account?: string }) {
  const [details, setDetails] = useState<Details>();
  const [confirm, setConfirm] = useState(false);
  const [reply, setReply] = useState(false);
  const action = useUmbraAction();
  const { busy, run, feedback, clear } = action;
  const target = { binding: session.binding, id: hint.id };

  function toggleDetails() {
    clear();
    setConfirm(false);
    if (details) {
      setDetails(undefined);
      return;
    }
    void run(async () => {
      // Les en-têtes sont déclaratifs : vérifier l’identité chez ce fournisseur avant toute action.
      const verified = await session.invoke("inspect_alias", target);
      if (verified.alias.id !== hint.id || verified.alias.email.toLowerCase() !== hint.email.toLowerCase()) {
        throw new Error("Cet alias ne correspond pas au compte Umbra connecté.");
      }
      setDetails(verified);
    });
  }

  async function toggleActive(current: Details) {
    const active = !current.alias.active;
    const result = await session.invoke("set_active", { ...target, active });
    if (result.id !== hint.id || result.active !== active) throw new Error("État de l’alias non confirmé.");
    setDetails((state) => state && { ...state, alias: { ...state.alias, active } });
    setConfirm(false);
    return active ? "Transfert réactivé." : "Transfert suspendu.";
  }

  return (
    <div className="my-2 min-w-0 space-y-2 text-[13px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
      <button type="button" className="focus-ring inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full bg-accent-soft px-3 text-left text-xs font-bold text-accent-ink"
        title={`Vérifier cet alias auprès de ${session.destination}`} disabled={busy} aria-expanded={!!details} onClick={toggleDetails}>
        <AtSign aria-hidden size={15} className="shrink-0" />
        <span>Alias · <bdi dir="ltr">{hint.email}</bdi></span>
        <ChevronDown aria-hidden size={14} className={details ? "shrink-0 rotate-180" : "shrink-0"} />
      </button>
      {feedback}
      {details && (
        <fieldset className="min-w-0 space-y-3 rounded-xl border border-line bg-surface-2 p-3" disabled={busy}>
          <p className="text-xs">{details.alias.active ? "Transfert actif" : "Transfert suspendu"} · <bdi>{session.destination}</bdi></p>
          {confirm ? (
            <div className="space-y-2">
              <p>Les nouveaux messages de <bdi>{details.alias.email}</bdi> ne seront plus transférés. Suspendre cet alias ?</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={danger} onClick={() => run(() => toggleActive(details))}>Confirmer la suspension</button>
                <button type="button" className={secondary} onClick={() => setConfirm(false)}>Annuler</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {details.alias.active && details.capabilities.compose && hint.replyTo && (
                <button type="button" className={primary} onClick={() => setReply(true)}>
                  <Reply aria-hidden size={16} />Répondre avec l’alias
                </button>
              )}
              {details.alias.active ? (
                <button type="button" className={secondary} onClick={() => setConfirm(true)}>
                  <Pause aria-hidden size={16} />Suspendre l’alias
                </button>
              ) : (
                <button type="button" className={secondary} onClick={() => run(() => toggleActive(details))}>
                  <Play aria-hidden size={16} />Réactiver l’alias
                </button>
              )}
            </div>
          )}
          {details.capabilities.compose && details.alias.active && (
            <p className="text-xs">{hint.replyTo
              ? <>Destinataire indiqué par le message : <bdi dir="ltr">{hint.replyTo}</bdi>. Vérifiez cette adresse avant l’envoi.</>
              : "Adresse de réponse non vérifiable. Réponse par alias indisponible."}</p>
          )}
          <Suspense fallback={<p role="status">Ouverture…</p>}>
            <AliasDetails session={session} action={action} account={account} alias={details.alias} capabilities={details.capabilities}
              llmConfigured={details.llm_configured} onChange={(alias) => setDetails((state) => state && { ...state, alias })} />
            {reply && <UmbraComposer session={session} alias={details.alias} to={hint.replyTo}
              subject={replySubject(subject)} onClose={() => setReply(false)} />}
          </Suspense>
        </fieldset>
      )}
    </div>
  );
}
