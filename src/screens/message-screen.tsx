import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  ArrowLeft,
  Archive,
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  CornerUpRight,
  Download,
  FolderInput,
  ListTodo,
  Loader2,
  Lock,
  Paperclip,
  PenLine,
  ReplyAll,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Star,
  Trash2,
  WandSparkles,
} from "lucide-react";
import { downloadAttachment } from "@/lib/attachments";
import { isPhishing, isPromptInjection, type MailDecision } from "@/lib/decision";
import { applyTrustRules, senderDomain } from "@/lib/triage";
import type { Mail, MailAttachment } from "@/lib/mail";
import { canReplyAll, folderLabel } from "@/lib/mail";
import { messagePgpStatus } from "@/lib/pgp";
import { resolvePgp, usePrefs } from "@/lib/prefs";
import {
  replyBadgeLabel,
  threadLeadReply,
  threadReplyStatus,
} from "@/lib/reply-status";
import { teamContextOf } from "@/lib/team";
import type { Thread } from "@/lib/threads";
import { cn } from "@/lib/utils";
import { Avatar, IconButton } from "@/components/ui/primitives";
import { BlurFade } from "@/components/ui/blur-fade";
import { MailBody, MailBodyLoading, type MailSelectionContext } from "@/components/mail-body";
import { MailRecipients } from "@/components/mail-recipients";
import { MessageTags } from "@/components/message-tags";
import { PgpNotice, PgpStatusBadge } from "@/components/ui/pgp-badge";
import { ShimmerButton } from "@/components/ui/shimmer-button";
import { InvitationBanner } from "@/components/invitation-banner";
import { MeshGlow } from "@/components/ui/backdrops";

export function MessageScreen({
  thread,
  onClose,
  onToggleStar,
  onReply,
  onForward,
  onAnalyse,
  onResume,
  onArchive,
  onDelete,
  onNotSpam,
  onRestore,
  onOpenPgp,
  onFetchBody,
  onReplyAll,
  onOpen,
  onOpenMenu,
  selfEmail,
  accountZimbra = false,
  bodyFetching = null,
  readOnly = false,
  decision = null,
  customFolders,
  onMoveToFolder,
  onSuggestFolder,
  onPlan,
  onSchedule,
  onPromptAi,
  onSelectionContextMenu,
  onTrustSender,
  onTrustDomain,
}: {
  thread: Thread;
  onClose: () => void;
  onToggleStar: () => void;
  onReply: (mail: Mail) => void;
  onForward?: (mail: Mail) => void;
  /** Analyse à la demande du mail ouvert. */
  onAnalyse?: (mail: Mail) => void;
  onResume?: (mail: Mail) => void;
  onArchive?: (mail: Mail) => void;
  onDelete?: (mail: Mail) => void;
  onNotSpam?: (mail: Mail) => void;
  onRestore?: (mail: Mail) => void;
  onOpenPgp?: () => void;
  /** Lit le corps d'un message antérieur déplié, resté en-têtes seuls. */
  onFetchBody?: (mail: Mail) => void;
  /** Réponse à tous depuis un message du fil, pas forcément le dernier. */
  onReplyAll?: (mail: Mail) => void;
  /** Ouvre un autre message du fil dans ce lecteur. */
  onOpen?: (mail: Mail) => void;
  /** Clic droit ou appui long sur l'en-tête d'un message : menu de ce message. */
  onOpenMenu?: (mail: Mail) => void;
  /** Adresse du compte : elle ne compte pas comme un autre destinataire. */
  selfEmail?: string;
  /** Compte Zimbra confirmé : sinon pas d'étiquettes sur ce lecteur. */
  accountZimbra?: boolean;
  /** Message dont le corps est en cours de lecture sur le serveur. */
  bodyFetching?: string | null;
  /** Démo vitrine : le lecteur affiche, il ne modifie rien. */
  readOnly?: boolean;
  /** Décision Système 1 associée au mail ouvert (sécurité & suggestion de dossier). */
  decision?: MailDecision | null;
  /** Dossiers personnalisés disponibles pour le rangement assisté. */
  customFolders?: { path: string; label: string }[];
  /** Déplace le mail vers le dossier choisi par l'utilisateur. */
  onMoveToFolder?: (mail: Mail, folderPath: string) => void;
  /** Résout une suggestion de dossier à la demande si absente de `decision`. */
  onSuggestFolder?: (
    mail: Mail,
  ) => Promise<{ folderPath: string; folderLabel: string; confidence: number } | null>;
  onPlan?: (mail: Mail) => void;
  onSchedule?: (mail: Mail) => void;
  onPromptAi?: (mail: Mail) => void;
  onSelectionContextMenu?: (selection: MailSelectionContext) => void;
  onTrustSender?: (mail: Mail) => void;
  onTrustDomain?: (mail: Mail) => void;
}) {
  const prefs = usePrefs();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [followingOpen, setFollowingOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [download, setDownload] = useState<{ mailId: string; file: string } | null>(null);
  const [hint, setHint] = useState<{ mailId: string; text: string } | null>(null);
  const [confirmAnalyseInjection, setConfirmAnalyseInjection] = useState(false);
  const [asyncFolderSuggestion, setAsyncFolderSuggestion] = useState<{
    mailId: string;
    folderPath: string;
    folderLabel: string;
    confidence: number;
  } | null>(null);

  const mail = thread.primary;
  const effectiveDecision = decision ? applyTrustRules(decision, mail.email, prefs.decision) : null;
  const securityThresholds = prefs.decision.thresholds;
  const phishingAlert = Boolean(effectiveDecision && isPhishing(effectiveDecision, securityThresholds));
  const promptInjectionAlert = Boolean(
    effectiveDecision && isPromptInjection(effectiveDecision, securityThresholds),
  );
  const folderThreshold = securityThresholds.folder;
  const trustedDomain = senderDomain(mail.email);

  // L'approbation passe par le store (onTrustSender/onTrustDomain) : lui seul
  // relit la config serveur avant d'ajouter, sans écraser la whitelist (#100).
  const handleTrustSender = () => onTrustSender?.(mail);
  const handleTrustDomain = () => onTrustDomain?.(mail);

  const isAlreadyInFolder = (path: string, label?: string) => {
    const currentPath = mail.source?.folderPath;
    if (currentPath && currentPath === path) return true;
    if (mail.folderName && (mail.folderName === path || (label && mail.folderName === label))) {
      return true;
    }
    return false;
  };

  const decisionFolderSuggestion = (() => {
    if (!effectiveDecision?.suggestedFolder) return null;
    if ((effectiveDecision.suggestedFolderConf ?? 0) < folderThreshold) return null;
    const match = customFolders?.find(
      (folder) =>
        folder.path === effectiveDecision.suggestedFolder ||
        folder.label === effectiveDecision.suggestedFolder,
    );
    const folderPath = match?.path ?? effectiveDecision.suggestedFolder;
    const labelText =
      match?.label ??
      (effectiveDecision.suggestedFolder.split(/[/.]/).filter(Boolean).pop() ||
        effectiveDecision.suggestedFolder);
    if (isAlreadyInFolder(folderPath, labelText)) return null;
    return {
      folderPath,
      folderLabel: labelText,
      confidence: effectiveDecision.suggestedFolderConf ?? 0,
    };
  })();

  useEffect(() => {
    setConfirmAnalyseInjection(false);
  }, [mail.id]);

  useEffect(() => {
    if (readOnly || decisionFolderSuggestion || !onSuggestFolder) return;
    if (customFolders !== undefined && customFolders.length === 0) return;
    let cancelled = false;
    void onSuggestFolder(mail).then((result) => {
      if (cancelled || !result) return;
      if (result.confidence < folderThreshold) return;
      if (isAlreadyInFolder(result.folderPath, result.folderLabel)) return;
      setAsyncFolderSuggestion({ mailId: mail.id, ...result });
    });
    return () => {
      cancelled = true;
    };
  }, [mail, readOnly, decisionFolderSuggestion, onSuggestFolder, customFolders, folderThreshold]);

  const activeFolderSuggestion =
    !readOnly
      ? (decisionFolderSuggestion ??
        (asyncFolderSuggestion?.mailId === mail.id ? asyncFolderSuggestion : null))
      : null;

  const handleAnalyseClick = () => {
    if (!onAnalyse) return;
    if (promptInjectionAlert) {
      setConfirmAnalyseInjection(true);
      return;
    }
    onAnalyse(mail);
  };
  const bodyLoading = bodyFetching === mail.id;
  /* Le fil est chronologique : ce qui précède le message ouvert est antérieur,
     ce qui le suit est postérieur. */
  const openIndex = thread.messages.findIndex((message) => message.id === mail.id);
  const earlier =
    openIndex >= 0
      ? thread.messages.slice(0, openIndex)
      : thread.messages.filter((message) => message.id !== mail.id);
  const rawLater = openIndex >= 0 ? thread.messages.slice(openIndex + 1) : [];
  const replyStatus =
    mail.folder === "sent" || mail.folder === "drafts"
      ? null
      : threadReplyStatus(thread, {
          selfEmail,
          team: teamContextOf(prefs, mail.account),
        });
  const leadReply = threadLeadReply(thread, mail, replyStatus);
  const later = leadReply ? rawLater.filter((message) => message.id !== leadReply.id) : rawLater;
  const fetchedLeadRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!leadReply || leadReply.bodyFetched || !onFetchBody) return;
    if (fetchedLeadRef.current.has(leadReply.id)) return;
    fetchedLeadRef.current.add(leadReply.id);
    onFetchBody(leadReply);
  }, [leadReply, onFetchBody]);
  const oldest = thread.messages[0];
  const folderMail = thread.messages.find((message) => message.folder !== "sent") ?? mail;
  const inSpam = folderMail.folder === "spam";
  const inTrash = folderMail.folder === "trash";
  const inArchive = folderMail.folder === "archive";

  const mailPgp = messagePgpStatus(mail);
  const pgpLocked =
    mail.pgp === "encrypted" && !mail.bodyFetched && !resolvePgp(prefs, mail.account).enabled;

  const pgpBanner = (message: Mail) => {
    const status = messagePgpStatus(message);
    return status ? <PgpNotice status={status} /> : null;
  };

  const runDownload = async (message: Mail, file: MailAttachment) => {
    setDownload({ mailId: message.id, file: file.name });
    setHint({ mailId: message.id, text: `Téléchargement de « ${file.name} »…` });
    const result = await downloadAttachment(message, file);
    setHint({ mailId: message.id, text: result.message });
    setDownload(null);
  };

  const attachmentList = (message: Mail) => {
    if (!message.attachments?.length) return null;
    const hintText = hint?.mailId === message.id ? hint.text : null;

    return (
      <div className="mt-4 space-y-2">
        {message.attachments.map((file, index) => {
          const busy = download?.mailId === message.id && download.file === file.name;
          return (
            <button
              key={`${file.name}-${index}`}
              type="button"
              disabled={busy}
              onClick={() => void runDownload(message, file)}
              aria-label={`Télécharger ${file.name} (${file.size})`}
              className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-accent-ring disabled:opacity-60"
            >
              <span className="grid size-9 place-items-center rounded-xl bg-accent-soft text-accent-ink">
                <Paperclip className="size-4" />
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate text-[12.5px] font-bold text-ink">{file.name}</span>
                <span className="block text-[11px] text-ink-muted">{file.size}</span>
              </span>
              {busy ? (
                <Loader2 className="size-4 animate-spin text-ink-muted" />
              ) : (
                <Download className="size-4 text-ink-muted" />
              )}
            </button>
          );
        })}
        {hintText ? (
          <p role="status" aria-live="polite" className="px-1 text-[12px] leading-snug font-medium text-ink-muted">
            {hintText}
          </p>
        ) : null}
      </div>
    );
  };

  const pressTimer = useRef(0);
  const menuFired = useRef(false);

  /* Clic droit ou appui long sur l'en-tête : le menu du message, pas du fil. */
  const menuHandlers = (message: Mail) => ({
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      onOpenMenu?.(message);
    },
    onPointerDown: () => {
      if (!onOpenMenu) return;
      menuFired.current = false;
      pressTimer.current = window.setTimeout(() => {
        menuFired.current = true;
        onOpenMenu(message);
      }, 500);
    },
    onPointerUp: () => window.clearTimeout(pressTimer.current),
    onPointerLeave: () => window.clearTimeout(pressTimer.current),
    onPointerCancel: () => window.clearTimeout(pressTimer.current),
  });

  const messageActions = (message: Mail) => {
    const label = message.name;
    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onReply(message)}
          aria-label={`Répondre au message de ${label}`}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[12px] font-bold text-ink-soft"
        >
          <CornerUpLeft className="size-4" />
          Répondre
        </button>
        {canReplyAll(message, selfEmail) ? (
          <button
            type="button"
            onClick={() => onReplyAll?.(message)}
            disabled={!onReplyAll}
            aria-label={`Répondre à tous les destinataires du message de ${label}`}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[12px] font-bold text-ink-soft disabled:opacity-40"
          >
            <ReplyAll className="size-4" />
            Répondre à tous
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onForward?.(message)}
          disabled={!onForward}
          aria-label={`Transférer le message de ${label}`}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[12px] font-bold text-ink-soft disabled:opacity-40"
        >
          <CornerUpRight className="size-4" />
          Transférer
        </button>
        <button
          type="button"
          onClick={() => onOpen?.(message)}
          disabled={!onOpen}
          aria-label={`Ouvrir le message de ${label}`}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[12px] font-bold text-ink-soft disabled:opacity-40"
        >
          <CornerUpLeft className="size-4 -scale-x-100" />
          Ouvrir
        </button>
      </div>
    );
  };

  const messageCard = (message: Mail) => {
    const expanded = expandedId === message.id;
    return (
      <div key={message.id} className="overflow-hidden rounded-2xl border border-line bg-surface">
        <button
          type="button"
          onClick={() => {
            if (menuFired.current) {
              menuFired.current = false;
              return;
            }
            setExpandedId(expanded ? null : message.id);
            if (!expanded) onFetchBody?.(message);
          }}
          {...menuHandlers(message)}
          aria-expanded={expanded}
          aria-label={
            expanded ? `Replier le message de ${message.name}` : `Afficher le message de ${message.name}`
          }
          className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2.5 text-left"
        >
          <Avatar name={message.name} tone={message.tone} size={34} rounded="rounded-full" />
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-[12px] font-bold text-ink">
              {message.folder === "sent" ? "Moi" : message.name} · {message.time}
            </span>
            <span className="block truncate text-[12.5px] text-ink-muted">{message.body[0]}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-ink-muted transition-transform",
              expanded && "rotate-180",
            )}
          />
        </button>

        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="px-3 pb-3">
                {pgpBanner(message)}
                {bodyFetching === message.id ? (
                  <MailBodyLoading className="mt-2" />
                ) : message.body.length > 0 || message.html ? (
                  <MailBody
                    className="mt-2 text-[13px] leading-[1.7] font-medium text-ink-soft"
                    html={message.html}
                    paragraphs={message.body}
                    source={message.source}
                    senderEmail={message.email}
                    encrypted={message.pgp === "encrypted"}
                  />
                ) : message.pgp === "encrypted" && !resolvePgp(prefs, message.account).enabled ? (
                  <p className="mt-2 text-[12.5px] leading-snug font-medium text-ink-muted">
                    Message chiffré · PGP désactivé pour ce compte
                  </p>
                ) : null}
                {attachmentList(message)}
                {readOnly ? null : messageActions(message)}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const participantTones = thread.participants.map(
    (name) => thread.messages.find((message) => message.name === name)?.tone ?? 0,
  );

  return (
    <div className="relative flex h-full flex-col bg-canvas">
      <MeshGlow className="h-40" />

      <header className="relative z-10 flex items-center gap-1 px-2.5 pt-3 pb-1">
        <IconButton aria-label="Retour" onClick={onClose}>
          <ArrowLeft className="size-4.5" />
        </IconButton>
        <div className={cn("ml-auto flex items-center", readOnly && "hidden")}>
          {inTrash ? (
            onRestore && (
              <IconButton aria-label="Restaurer" onClick={() => onRestore(mail)}>
                <RotateCcw className="size-4.5" />
              </IconButton>
            )
          ) : inSpam ? (
            onNotSpam && (
              <IconButton aria-label="Non spam" onClick={() => onNotSpam(mail)}>
                <ShieldCheck className="size-4.5" />
              </IconButton>
            )
          ) : inArchive ? (
            onRestore && (
              <IconButton aria-label="Désarchiver" onClick={() => onRestore(mail)}>
                <RotateCcw className="size-4.5" />
              </IconButton>
            )
          ) : (
            onArchive && (
              <IconButton aria-label="Archiver" onClick={() => onArchive(mail)}>
                <Archive className="size-4.5" />
              </IconButton>
            )
          )}
          {onDelete && (
            <IconButton
              aria-label={inTrash ? "Supprimer définitivement" : "Supprimer"}
              onClick={() => onDelete(mail)}
            >
              <Trash2 className="size-4.5" />
            </IconButton>
          )}
          <IconButton
            aria-label={mail.starred ? "Retirer l'étoile" : "Marquer d'une étoile"}
            aria-pressed={mail.starred}
            onClick={onToggleStar}
            className={mail.starred ? "text-amber-400" : undefined}
          >
            <Star className={cn("size-4.5", mail.starred && "fill-amber-400")} />
          </IconButton>
        </div>
      </header>

      <div className="relative min-h-0 flex-1 overflow-y-auto no-scrollbar px-5 pb-6">
        <BlurFade yOffset={6}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-accent-soft px-2.5 py-1 text-[10.5px] font-bold text-accent-ink">
              {folderLabel(folderMail.folder)}
            </span>
            {replyStatus ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-bold",
                  replyStatus.kind === "colleague"
                    ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                    : "bg-accent-soft text-accent-ink",
                )}
              >
                <CornerUpLeft className="size-3" />
                {replyBadgeLabel(replyStatus)}
              </span>
            ) : mail.answered ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-[10.5px] font-semibold text-ink-muted">
                <CornerUpLeft className="size-3" />
                Répondu
              </span>
            ) : null}
            {thread.attachments > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-[10.5px] font-semibold text-ink-soft">
                <Paperclip className="size-3" />
                {thread.attachments} pièce{thread.attachments > 1 ? "s" : ""} jointe
                {thread.attachments > 1 ? "s" : ""}
              </span>
            ) : null}
            {activeFolderSuggestion ? (
              <button
                type="button"
                onClick={() => onMoveToFolder?.(mail, activeFolderSuggestion.folderPath)}
                className="inline-flex items-center gap-1 rounded-full border border-accent-ring/60 bg-accent-soft px-2.5 py-1 text-[10.5px] font-bold text-accent-ink transition-transform active:scale-95"
              >
                <FolderInput className="size-3" />
                Ranger dans {activeFolderSuggestion.folderLabel}
              </button>
            ) : null}
          </div>

          <h1 className="mt-3 text-[22px] leading-[1.25] font-extrabold tracking-[-0.02em] text-ink">
            {thread.subject}
          </h1>
        </BlurFade>

        {leadReply && replyStatus ? (
          <BlurFade delay={0.03}>
            <section
              data-testid="lead-reply-card"
              aria-label={replyStatus.kind === "colleague" ? `Réponse de ${replyStatus.colleagueName}` : "Ta réponse"}
              className={cn(
                "mt-3.5 rounded-[22px] border p-4",
                replyStatus.kind === "colleague"
                  ? "border-emerald-500/35 bg-emerald-500/[0.06]"
                  : "border-accent-ring/50 bg-accent-soft/35",
              )}
            >
              <div className="flex items-center gap-2.5">
                <Avatar
                  name={replyStatus.kind === "colleague" ? replyStatus.colleagueName : "Moi"}
                  tone={leadReply.tone}
                  size={34}
                  rounded="rounded-full"
                />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="flex items-center gap-1.5 text-[13px] font-extrabold text-ink">
                    <CornerUpLeft className="size-3.5 shrink-0 text-accent-ink" />
                    <span className="truncate">
                      {replyStatus.kind === "colleague"
                        ? `Réponse de ${replyStatus.colleagueName}`
                        : "Ta réponse"}
                    </span>
                  </p>
                  <p className="mt-0.5 truncate text-[11.5px] font-medium text-ink-muted">
                    {leadReply.date ?? leadReply.time}
                  </p>
                </div>
              </div>
              {bodyFetching === leadReply.id ? (
                <MailBodyLoading className="mt-3" />
              ) : leadReply.body.length > 0 || leadReply.html ? (
                <MailBody
                  className="mt-3 text-[13.5px] leading-[1.68]"
                  html={leadReply.html}
                  paragraphs={leadReply.body}
                  source={leadReply.source}
                  senderEmail={leadReply.email}
                  encrypted={leadReply.pgp === "encrypted"}
                  onSelectionContextMenu={onSelectionContextMenu}
                />
              ) : leadReply.preview ? (
                <p className="mt-3 whitespace-pre-line text-[13.5px] leading-[1.68] text-ink-soft">
                  {leadReply.preview}
                </p>
              ) : null}
              {leadReply.attachments?.length ? attachmentList(leadReply) : null}
            </section>
            <p className="mt-4 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
              Message d'origine
            </p>
          </BlurFade>
        ) : null}

        {earlier.length > 0 && (
          <BlurFade delay={0.04}>
            <button
              type="button"
              onClick={() => setHistoryOpen((value) => !value)}
              aria-expanded={historyOpen}
              aria-label={
                historyOpen
                  ? "Replier les messages antérieurs"
                  : `Déplier les ${earlier.length} message${earlier.length > 1 ? "s" : ""} antérieur${
                      earlier.length > 1 ? "s" : ""
                    }`
              }
              className="mt-3 flex w-full items-center gap-3 rounded-2xl border border-line bg-surface-2/70 px-3 py-2.5 text-left"
            >
              <span className="flex shrink-0 items-center">
                {thread.participants.slice(0, 2).map((name, index) => (
                  <Avatar
                    key={name}
                    name={name}
                    tone={participantTones[index]}
                    size={28}
                    rounded="rounded-full"
                    className={index > 0 ? "-ml-2 ring-2 ring-surface-2" : undefined}
                  />
                ))}
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block text-[12.5px] font-bold text-ink">
                  {earlier.length} message{earlier.length > 1 ? "s" : ""} antérieur
                  {earlier.length > 1 ? "s" : ""}
                </span>
                <span className="block truncate text-[10.5px] font-medium text-ink-muted">
                  {thread.participants.join(", ")} · depuis {oldest.time.toLowerCase()}
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 shrink-0 text-ink-muted transition-transform duration-300",
                  historyOpen && "rotate-180",
                )}
              />
            </button>

            <AnimatePresence initial={false}>
              {historyOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <div className="mt-2 space-y-1.5">{earlier.map(messageCard)}</div>
                </motion.div>
              )}
            </AnimatePresence>
          </BlurFade>
        )}

        {later.length > 0 && (
          <BlurFade delay={0.05}>
            <button
              type="button"
              onClick={() => setFollowingOpen((value) => !value)}
              aria-expanded={followingOpen}
              aria-label={
                followingOpen
                  ? "Replier les messages suivants"
                  : `Déplier les ${later.length} message${later.length > 1 ? "s" : ""} suivant${
                      later.length > 1 ? "s" : ""
                    }`
              }
              className="mt-3 flex w-full items-center gap-3 rounded-2xl border border-line bg-surface-2/70 px-3 py-2.5 text-left"
            >
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block text-[12.5px] font-bold text-ink">
                  {later.length} message{later.length > 1 ? "s" : ""} suivant{later.length > 1 ? "s" : ""}
                </span>
                <span className="block truncate text-[10.5px] font-medium text-ink-muted">
                  {folderLabel(later[later.length - 1].folder)} · {later[later.length - 1].time}
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 shrink-0 text-ink-muted transition-transform duration-300",
                  followingOpen && "rotate-180",
                )}
              />
            </button>

            <AnimatePresence initial={false}>
              {followingOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <div className="mt-2 space-y-1.5">{later.map(messageCard)}</div>
                </motion.div>
              )}
            </AnimatePresence>
          </BlurFade>
        )}
        <BlurFade delay={0.06}>
          <article className="mt-4 overflow-hidden rounded-[20px] border border-line bg-surface shadow-[0_1px_2px_rgba(27,21,35,0.04)]">
            <div className="px-4 py-3.5">
              <div className="flex items-center gap-3">
                <Avatar name={mail.name} tone={mail.tone} size={40} rounded="rounded-full" />
                <button
                  type="button"
                  onClick={() => setDetailsOpen((value) => !value)}
                  aria-expanded={detailsOpen}
                  aria-label={
                    detailsOpen ? "Masquer le détail de l'expéditeur" : "Afficher le détail de l'expéditeur"
                  }
                  className="min-w-0 flex-1 text-left leading-tight"
                >
                  <span className="flex items-center gap-1">
                    <span className="truncate text-[13px] font-bold text-ink">{mail.name}</span>
                    <ChevronDown
                      className={cn(
                        "size-3.5 shrink-0 text-ink-muted transition-transform",
                        detailsOpen && "rotate-180",
                      )}
                    />
                  </span>
                  <span className="block break-all text-left text-[12px] font-medium text-ink-muted">
                    {mail.time}
                  </span>
                </button>
              </div>

              <MailRecipients mail={mail} className="mt-2" />
              <MessageTags source={mail.source} zimbra={accountZimbra} />

              {detailsOpen && (
                <dl className="mt-2 space-y-1 rounded-2xl bg-surface-2/70 px-3 py-2 text-[11.5px] font-medium text-ink-soft">
                  <div className="flex gap-2">
                    <dt className="shrink-0 font-bold text-ink-muted">De</dt>
                    <dd className="min-w-0 break-all">
                      {mail.name} &lt;{mail.email}&gt;
                    </dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="shrink-0 font-bold text-ink-muted">À</dt>
                    <dd className="min-w-0 break-all">{mail.to ?? "moi"}</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="shrink-0 font-bold text-ink-muted">Date</dt>
                    <dd className="min-w-0">{mail.date ?? mail.time}</dd>
                  </div>
                </dl>
              )}

              {mailPgp && (
                <div className="mt-3">
                  <div className="flex items-center gap-2">
                    <PgpStatusBadge status={mailPgp} />
                    <span className="text-[10.5px] font-semibold text-ink-muted">
                      {mail.pgp === "encrypted" ? "message chiffré" : "message signé"}
                    </span>
                  </div>
                  <PgpNotice status={mailPgp} />
                </div>
              )}
            </div>

            {mail.attachments?.length ? (
              <div className="border-t border-line bg-surface-2/55 px-4 py-3">
                {attachmentList(mail)}
              </div>
            ) : null}

            <div className="border-t border-line bg-surface px-4 py-4">
              {pgpLocked ? (
                <div
                  role="status"
                  className="mb-3 flex items-start gap-2.5 rounded-2xl border border-accent-ring/50 bg-surface-2 px-3.5 py-3"
                >
                  <ShieldOff className="mt-0.5 size-4 shrink-0 text-accent-ink" strokeWidth={2.4} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] leading-snug font-bold text-ink">
                      Message chiffré · PGP désactivé pour ce compte
                    </p>
                    <p className="mt-1 text-[11.5px] leading-snug font-medium text-ink-soft">
                      Active PGP pour ce compte dans les réglages pour le déchiffrer.
                    </p>
                    {onOpenPgp ? (
                      <button
                        type="button"
                        onClick={onOpenPgp}
                        className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-accent-soft px-3 text-[12px] font-bold text-accent-ink transition-transform duration-200 active:scale-95"
                      >
                        Ouvrir les réglages
                        <ChevronRight className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {mail.source ? (
                <InvitationBanner
                  variant="mobile"
                  accountId={mail.source.accountId}
                  folderPath={mail.source.folderPath}
                  uid={mail.source.uid}
                  attachments={mail.attachments}
                  selfEmail={selfEmail}
                  readOnly={readOnly}
                />
              ) : null}

              {phishingAlert && (
                <div
                  role="alert"
                  className="mb-3 flex items-start gap-2.5 rounded-2xl border border-red-500/40 bg-red-500/10 px-3.5 py-3 text-red-700 dark:text-red-300"
                >
                  <ShieldAlert className="mt-0.5 size-4.5 shrink-0" strokeWidth={2.4} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] leading-snug font-bold">
                      Alerte hameçonnage (phishing)
                    </p>
                    <p className="mt-1 text-[11.5px] leading-snug font-medium">
                      Ce message présente des signes d'hameçonnage. Ne clique pas sur les liens et n'ouvre pas les pièces jointes.
                    </p>
                    {!readOnly ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleTrustSender}
                          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-red-500/30 bg-surface px-2.5 text-[11px] font-bold text-ink transition-colors hover:border-accent-ring"
                        >
                          <ShieldCheck className="size-3.5" strokeWidth={2.2} />
                          Pas suspect
                        </button>
                        {trustedDomain ? (
                          <button
                            type="button"
                            onClick={handleTrustDomain}
                            className="inline-flex min-h-8 items-center rounded-full border border-red-500/20 bg-surface/75 px-2.5 text-[11px] font-semibold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
                          >
                            Faire confiance au domaine
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              )}

              {promptInjectionAlert && (
                <div
                  role="status"
                  className="mb-3 flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2.4} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] leading-snug font-bold">
                      Mail isolé des automatismes IA
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug font-medium">
                      Tentative d'injection de prompt détectée · exclu des résumés et extractions automatiques.
                    </p>
                    {!readOnly ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleTrustSender}
                          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-amber-500/30 bg-surface px-2.5 text-[11px] font-bold text-ink transition-colors hover:border-accent-ring"
                        >
                          <ShieldCheck className="size-3.5" strokeWidth={2.2} />
                          Pas suspect
                        </button>
                        {trustedDomain ? (
                          <button
                            type="button"
                            onClick={handleTrustDomain}
                            className="inline-flex min-h-8 items-center rounded-full border border-amber-500/20 bg-surface/75 px-2.5 text-[11px] font-semibold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
                          >
                            Faire confiance au domaine
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              )}

              {bodyLoading ? (
                <MailBodyLoading />
              ) : (
                <MailBody
                  html={mail.html}
                  paragraphs={mail.body}
                  source={mail.source}
                  senderEmail={mail.email}
                  encrypted={mail.pgp === "encrypted"}
                  onSelectionContextMenu={onSelectionContextMenu}
                />
              )}
            </div>
          </article>
        </BlurFade>
      </div>

      <div className="relative border-t border-line/80 px-5 py-3 glass safe-bottom sm:pb-5">
        {confirmAnalyseInjection && (
          <div
            role="alertdialog"
            aria-label="Confirmer l'analyse malgré l'injection de prompt"
            className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-3 py-2"
          >
            <p className="min-w-0 flex-1 text-[11.5px] font-semibold text-ink">
              Ce mail semble contenir une tentative d'injection de prompt. Analyser quand même ?
            </p>
            <button
              type="button"
              onClick={() => setConfirmAnalyseInjection(false)}
              className="inline-flex min-h-11 items-center rounded-full px-3 text-[12px] font-bold text-ink-soft"
            >
              Annuler
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmAnalyseInjection(false);
                onAnalyse?.(mail);
              }}
              className="inline-flex min-h-11 items-center rounded-full bg-amber-600 px-3 text-[12px] font-bold text-white"
            >
              Analyser quand même
            </button>
          </div>
        )}
        {readOnly ? (
          <p className="flex items-center justify-center gap-1.5 text-[11.5px] font-semibold text-ink-muted">
            <Lock className="size-3.5" strokeWidth={2.4} />
            Démo · données d'exemple
          </p>
        ) : (
        <>
        {mail.folder !== "drafts" && (onPlan || onSchedule || onPromptAi) ? (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {onPromptAi ? (
              <button
                type="button"
                onClick={() => onPromptAi(mail)}
                className="relative inline-flex h-9 items-center gap-1.5 rounded-full border border-accent-ring/60 bg-accent-soft px-3 text-[11.5px] font-bold text-accent-ink transition-colors before:absolute before:-inset-y-1 before:inset-x-0 before:rounded-full before:content-[''] hover:border-accent-ring"
              >
                <WandSparkles className="size-3.5" strokeWidth={2.3} />
                Prompt IA
              </button>
            ) : null}
            {onPlan ? (
              <button
                type="button"
                onClick={() => onPlan(mail)}
                className="relative inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[11.5px] font-bold text-ink-soft transition-colors before:absolute before:-inset-y-1 before:inset-x-0 before:rounded-full before:content-[''] hover:border-accent-ring hover:text-accent-ink"
              >
                <ListTodo className="size-3.5" strokeWidth={2.3} />
                Planifier
              </button>
            ) : null}
            {onSchedule ? (
              <button
                type="button"
                onClick={() => onSchedule(mail)}
                className="relative inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[11.5px] font-bold text-ink-soft transition-colors before:absolute before:-inset-y-1 before:inset-x-0 before:rounded-full before:content-[''] hover:border-accent-ring hover:text-accent-ink"
              >
                <CalendarPlus className="size-3.5" strokeWidth={2.3} />
                + Agenda
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          {mail.folder === "drafts" ? (
            <ShimmerButton
              onClick={() => onResume?.(mail)}
              className="flex-1"
              shimmerDuration={4}
              disabled={!onResume}
            >
              <PenLine className="size-4" />
              Reprendre le brouillon
            </ShimmerButton>
          ) : (
            <>
              <ShimmerButton onClick={() => onReply(mail)} className="flex-1" shimmerDuration={4}>
                <CornerUpLeft className="size-4" />
                Répondre
              </ShimmerButton>
              {canReplyAll(mail, selfEmail) ? (
                <button
                  type="button"
                  onClick={() => onReplyAll?.(mail)}
                  disabled={!onReplyAll}
                  className="grid size-11 place-items-center rounded-full border border-line bg-surface text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:pointer-events-none disabled:opacity-40"
                  aria-label="Répondre à tous"
                >
                  <ReplyAll className="size-4.5" />
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => onForward?.(mail)}
                disabled={!onForward}
                className="grid size-11 place-items-center rounded-full border border-line bg-surface text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:pointer-events-none disabled:opacity-40"
                aria-label="Transférer"
              >
                <CornerUpRight className="size-4.5" />
              </button>
              <button
                type="button"
                onClick={handleAnalyseClick}
                disabled={!onAnalyse}
                className="grid size-11 place-items-center rounded-full border border-line bg-surface text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:pointer-events-none disabled:opacity-40"
                aria-label="Analyse"
              >
                <Sparkles className="size-4.5" />
              </button>
            </>
          )}
        </div>
        </>
        )}
      </div>
    </div>
  );
}
