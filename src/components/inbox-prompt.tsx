import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, ShieldCheck, Sparkles, X } from "lucide-react";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { useEscapeLayer } from "@/desktop/escape";
import { DButton, DIconButton, TextArea } from "@/desktop/ui";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import { aiServerMode } from "@/lib/ai-server";
import { errorText } from "@/lib/api";
import { useBackLayer } from "@/lib/back";
import { baseDraft, replyFields } from "@/lib/draft";
import {
  INBOX_PROMPT_LIMIT, PREVIEW_LIMIT, inboxPromptContext, promptExcerpt, runInboxPrompt,
  type InboxProposal, type PromptPeriod,
} from "@/lib/inbox-prompt";
import { llmDomain } from "@/lib/llm";
import type { Mail } from "@/lib/mail";
import { resolvePgp, usePrefs } from "@/lib/prefs";
import { textToHtml } from "@/lib/rich-text";
import { useMailStore } from "@/lib/store";
import type { EventDraft, NewTaskDraft } from "@/lib/tasks";
import type { Thread } from "@/lib/threads";
import type { DecisionIndex } from "@/lib/triage";

const FIELD = "focus-ring h-10 min-w-0 max-w-full rounded-xl border border-line bg-surface px-2 text-[13px] font-semibold text-ink";

type ReviewedProposal = InboxProposal & { sender?: string };
type ReviewedPlan = { context: string; note: string; actions: ReviewedProposal[] };

type PromptProps = {
  threads: Thread[];
  decisions: DecisionIndex;
  selected?: Mail[];
  onTask?: (draft: NewTaskDraft) => void;
  onEvent?: (draft: EventDraft) => void;
};

export function InboxPromptButton({ mobile, ...props }: PromptProps & { mobile?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<{ key: string; scope: string; plan: ReviewedPlan } | null>(null);
  const { account, folder, mailAccounts } = useMailStore();
  const selected = props.selected?.length ? props.selected : undefined;
  const key = open || pending ? JSON.stringify([account, folder, mailAccounts.map((a) => a.id), selected?.map((m) => m.id)]) : "";
  const remaining = pending?.key === key ? pending : null;
  useEffect(() => {
    if (pending && !remaining) setPending(null);
  }, [pending, remaining]);
  return (
    <>
      <button
        type="button" title="Assistant IA" aria-label="Assistant IA" aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={mobile
          ? "focus-ring grid size-[34px] shrink-0 place-items-center rounded-full border border-accent-ring bg-accent-soft text-accent-ink"
          : "focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-accent-ring bg-accent-soft px-2.5 text-xs font-bold text-accent-ink hover:bg-accent-ring/40"}
      >
        <Sparkles className="size-4" />
        {!mobile && <span className="hidden @[500px]:inline">Assistant IA</span>}
      </button>
      {open && createPortal(
        <PromptDialog
          key={key} {...props} selected={selected} initial={remaining}
          onClose={() => { setOpen(false); setPending(null); }}
          onPause={(scope, plan) => { setOpen(false); setPending({ key, scope, plan }); }}
        />,
        document.body,
      )}
    </>
  );
}

function PromptDialog({ threads, selected, decisions, onTask, onEvent, initial, onClose, onPause }: PromptProps & {
  initial: { scope: string; plan: ReviewedPlan } | null;
  onClose: () => void;
  onPause: (scope: string, plan: ReviewedPlan) => void;
}) {
  const prefs = usePrefs();
  const store = useMailStore();
  const { account, folder, mailAccounts, hasMore } = store;
  const accounts = useMemo(() => mailAccounts.filter((entry) =>
    (account === ALL_ACCOUNTS || entry.id === account) && (!selected || selected.some((mail) => mail.account === entry.id)),
  ), [account, mailAccounts, selected]);
  const [scope, setScope] = useState(initial?.scope ?? (accounts.length === 1 ? accounts[0].id : account));
  const [range, setPeriod] = useState<PromptPeriod>("none");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<ReviewedPlan | null>(initial?.plan ?? null);
  const controller = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const warningId = useId();
  const transmissionId = useId();
  useFocusTrap(dialog, true);
  useEffect(() => {
    if (!plan) dialog.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, [plan]);
  useEscapeLayer(true, onClose);
  useBackLayer(true, onClose);
  useEffect(() => () => controller.current?.abort(), []);

  const source = selected ? "de la sélection" : "de la liste filtrée";
  const date = range === "yesterday" ? " d’hier" : range === "today" ? " d’aujourd’hui" : "";
  const { mails, total } = useMemo(
    () => inboxPromptContext({ threads, selected, decisions, folder, accounts, account: scope, period: range, prefs }),
    [threads, selected, decisions, folder, accounts, scope, range, prefs],
  );
  const count = `${mails.length} extrait${mails.length > 1 ? "s" : ""}${total > mails.length ? ` sur ${total}` : ""}`;
  const noMatch = range !== "none" && !mails.length;
  const senderFor = (action: ReviewedProposal) =>
    accounts.find((entry) => entry.id === (scope === ALL_ACCOUNTS ? action.sender : scope));
  const provider = aiServerMode() ? "du serveur" : llmDomain(prefs.llm);
  const composerBusy = Boolean(store.composeDraft || store.composeOpen || store.composeDetached || store.composeSending);

  async function prepare() {
    if (!prompt.trim() || noMatch || controller.current || store.readOnly) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError("");
    try {
      const result = await runInboxPrompt({
        llm: prefs.llm, prompt: prompt.trim(), mails, signal: request.signal,
        calendarEnabled: prefs.calendarEnabled && Boolean(onEvent),
        planningEnabled: prefs.planningEnabled && Boolean(onTask),
      });
      if (!request.signal.aborted) {
        const label = scope === ALL_ACCOUNTS ? "Tous les comptes affichés" : store.accountById(scope)?.email;
        const context = mails.length ? `${label} · ${count} · Pages chargées uniquement.` : "Consigne seule, sans mail.";
        setPlan({ ...result, context });
      }
    } catch (failure) {
      if (!request.signal.aborted) setError(errorText(failure));
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function confirm(action: ReviewedProposal) {
    if (store.readOnly) return;
    if (action.kind === "compose") {
      const from = senderFor(action);
      if (!from || composerBusy) return;
      const pgp = resolvePgp(prefs, from.id);
      store.openComposer();
      store.setComposeDraft({
        ...baseDraft(from.id, pgp.encrypt, pgp.sign),
        to: action.to, subject: action.subject, body: textToHtml(action.body),
      });
    } else if (action.kind === "reply") {
      if (composerBusy) return;
      store.replyTo(action.mail, action.replyAll, action.body);
    } else if (action.kind === "task") {
      onTask?.(action.draft);
    } else {
      onEvent?.(action.draft);
    }
    if (plan && plan.actions.length > 1) {
      onPause(scope, { ...plan, actions: plan.actions.filter((item) => item !== action) });
    } else {
      onClose();
    }
  }

  return (
    <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/35 p-3 backdrop-blur-sm" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key !== "Tab" && event.key !== "Escape") event.stopPropagation();
        }}
        className="flex max-h-[88dvh] w-full max-w-xl flex-col rounded-[22px] border border-line bg-surface text-ink shadow-2xl">
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-3">
          <Sparkles className="size-5 text-accent-ink" />
          <h2 id={titleId} className="flex-1 text-[17px] font-extrabold">Assistant IA</h2>
          <DIconButton label="Fermer l’assistant IA" onClick={onClose}><X className="size-4" /></DIconButton>
        </div>
        <div className="space-y-3 overflow-y-auto overscroll-contain p-5 text-[13px] [overflow-wrap:anywhere]">
          <p id={warningId} className="flex items-start gap-2 text-xs font-semibold text-ink-soft">
            <ShieldCheck className="size-4 shrink-0 text-accent-ink" />
            Aucun envoi ni aucune action automatique. Chaque proposition ouvre un formulaire à valider.
          </p>
          {!plan ? (
            <>
              <TextArea aria-label="Consigne IA" rows={3} maxLength={1000} value={prompt} disabled={busy}
                data-initial-focus aria-describedby={`${warningId} ${transmissionId}`}
                className="min-h-24 bg-canvas text-sm" placeholder="Que veux-tu préparer ?"
                onChange={(event) => setPrompt(event.target.value)} />
              <div className="flex flex-wrap gap-2">
                <DButton size="sm" variant="soft" disabled={busy} onClick={() => { setPeriod("yesterday"); setPrompt("Résume les mails d’hier."); }}>
                  Résumer les mails d’hier
                </DButton>
                <DButton size="sm" variant="soft" disabled={busy} onClick={() => { setPeriod("none"); setPrompt("Prépare un nouveau mail à "); }}>
                  Rédiger un mail
                </DButton>
              </div>
              <div className="grid gap-2 text-xs font-bold sm:grid-cols-2">
                <label className="grid min-w-0 gap-1.5">
                  Comptes
                  <select className={FIELD} value={scope} disabled={busy} onChange={(event) => setScope(event.target.value)}>
                    {accounts.length > 1 && <option value={ALL_ACCOUNTS}>Tous les comptes affichés</option>}
                    {accounts.map((entry) => <option key={entry.id} value={entry.id}>{entry.email}</option>)}
                  </select>
                </label>
                <label className="grid min-w-0 gap-1.5">
                  Mails à inclure
                  <select className={FIELD} value={range} disabled={busy} onChange={(event) => setPeriod(event.target.value as PromptPeriod)}>
                    <option value="none">Aucun</option>
                    <option value="loaded">{selected ? "Sélection" : "Liste filtrée"}</option>
                    <option value="yesterday">Hier</option>
                    <option value="today">Aujourd’hui</option>
                  </select>
                </label>
              </div>
              <div className="space-y-1.5 rounded-2xl bg-accent-soft p-3 text-xs leading-snug text-ink">
                <p id={transmissionId} aria-live="polite">
                  {range === "none" && `Seule ta consigne sera transmise au modèle IA ${provider || "configuré"}. Aucun mail ne sera joint.`}
                  {noMatch && `Aucun envoi au modèle IA ${provider || "configuré"} : aucun mail${date} ${source} ne correspond.`}
                  {mails.length > 0 && `Le modèle IA ${provider || "configuré"} recevra ta consigne et ${count} ${source}${date} (date, expéditeur, objet, aperçu de ${PREVIEW_LIMIT} caractères max.).`}
                </p>
                {range !== "none" && <>
                  <p>{selected ? "Sélection uniquement" : "Liste filtrée"} · {INBOX_PROMPT_LIMIT} mails les plus récents au maximum, pages chargées uniquement. {hasMore && "Fais défiler la boîte pour en charger plus."}</p>
                  {!noMatch && (
                    <details>
                      <summary className="cursor-pointer font-bold text-accent-ink">Vérifier les extraits</summary>
                      <p className="mt-2">{selected && "Message principal de chaque fil sélectionné. "}Réception et dossiers personnels autorisés pour l’IA. Aucun mail chiffré ou signalé pour phishing ou injection. Aucune pièce jointe.</p>
                      {mails.map(promptExcerpt).map((item) => (
                        <p key={item.source} className="mt-2"><b>{item.date} · {item.de} · {item.objet}</b><br />{item.extrait}</p>
                      ))}
                    </details>
                  )}
                </>}
              </div>
              {error && <p role="alert" className="text-rose-600 dark:text-rose-300">{error}</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <DButton onClick={onClose}>Annuler</DButton>
                <DButton variant="primary" disabled={busy || !prompt.trim() || noMatch} onClick={prepare}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                  {busy ? "Préparation…" : "Préparer la proposition"}
                </DButton>
              </div>
            </>
          ) : (
            <>
              <p className="text-xs font-semibold text-ink-muted">{plan.context}</p>
              {plan.note && <p role="status" className="whitespace-pre-line leading-relaxed">{plan.note}</p>}
              {plan.actions.length > 1 && <p className="text-xs text-ink-soft">Rouvre l’assistant IA pour retrouver les propositions restantes.</p>}
              {plan.actions.map((action, index) => {
                const message = action.kind === "compose" || action.kind === "reply";
                const from = senderFor(action);
                const reply = action.kind === "reply" ? replyFields(action.mail, action.replyAll, store.accountById(action.mail.account)?.email) : null;
                return (
                  <section key={index} className="space-y-2 rounded-2xl border border-accent-ring bg-accent-soft/40 p-3">
                    {action.kind === "compose" && (
                      <>
                        {scope === ALL_ACCOUNTS ? (
                          <select aria-label="Expéditeur du brouillon" className={FIELD} value={action.sender ?? ""}
                            onChange={(event) => {
                              const sender = event.target.value;
                              setPlan({ ...plan, actions: plan.actions.map((item) => item === action ? { ...item, sender } : item) });
                            }}
                          >
                            <option value="">Choisir l’expéditeur</option>
                            {accounts.map((entry) => <option key={entry.id} value={entry.id}>{entry.email}</option>)}
                          </select>
                        ) : <p>De : {from?.email}</p>}
                        <p>À : {action.to || "à compléter dans le brouillon"}</p>
                        <strong>{action.subject}</strong>
                      </>
                    )}
                    {reply && <p>Réponse à : {reply.to}{reply.cc && ` · Cc : ${reply.cc}`}<br />{reply.subject}</p>}
                    {message ? <p className="whitespace-pre-line">{action.body}</p> : (
                      <>
                        <strong>{action.draft.title}</strong>
                        <p>{action.kind === "task" ? [action.draft.dueDate, action.draft.assignee].filter(Boolean).join(" · ")
                          : [action.draft.date, action.draft.start, action.draft.end, action.draft.location, action.draft.attendees?.join(", ")].filter(Boolean).join(" · ")}</p>
                        <p>{action.draft.description}</p>
                        <p className="text-xs text-ink-muted">Source : {action.mail.subject}</p>
                      </>
                    )}
                    {message && composerBusy && <p>Termine d’abord le brouillon en cours.</p>}
                    <DButton variant="primary" disabled={(message && composerBusy) || (action.kind === "compose" && !from)} onClick={() => confirm(action)}>
                      {message ? "Ouvrir le brouillon" : action.kind === "task" ? "Vérifier la tâche" : "Vérifier le rendez-vous"}
                    </DButton>
                  </section>
                );
              })}
              <DButton onClick={() => setPlan(null)}>{prompt ? "Modifier la demande" : "Nouvelle demande"}</DButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
