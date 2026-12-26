import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ComposeDraft, DraftAttachment, ForwardAttachment } from "@/lib/draft";
import { MAX_ATTACHMENT_BYTES, attachmentsSize, emptyDraft, formatBytes, readAttachment } from "@/lib/draft";
import { attachmentDisplaySize, loadForwardAttachment } from "@/lib/forward-attachments";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Ellipsis,
  Image,
  PenLine,
  Loader2,
  Lock,
  Minus,
  Paperclip,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  WandSparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useMailStore } from "@/lib/store";
import { decisionReady } from "@/lib/decision";
import { runPreSendGuard, type PreSendWarning } from "@/lib/guards";
import {
  aiComposeReply,
  composeReply,
  replySuggestions,
  sentSamples,
  styleProfile,
  threadConversation,
  userPart,
  type ReplySuggestion,
} from "@/lib/assist";
import { teamContextOf, teamPromptBlock } from "@/lib/team";
import { aiServerMode } from "@/lib/ai-server";
import { ensureServerLlmReady, llmReady } from "@/lib/llm";
import { ReplySuggestSheet, RewriteSheet } from "@/screens/assist-sheet";
import { IconButton } from "@/components/ui/primitives";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { SignatureEditor } from "@/components/signature-editor";
import { UmbraComposeButton } from "@/extensions/umbra-compose";
import { isNativeShell, shellLayout } from "@/lib/native";
import { useEscapeLayer } from "@/desktop/escape";
import { useBackLayer } from "@/lib/back";
import { ShimmerButton } from "@/components/ui/shimmer-button";
import type { RichEditorHandle } from "@/components/ui/rich-editor";
import { RichEditor } from "@/components/ui/lazy-rich-editor";
import {
  extractDroppedFiles,
  hasDraggedFiles,
  partitionDroppedFiles,
  type ComposeDropZone,
} from "@/lib/compose-drop";
import { ensureHtml, extractImageTokens, htmlToText, restoreImageTokens, textToHtml, isHtmlEmpty, sanitizeHtml } from "@/lib/rich-text";
import { activeSignature, resolvePgp, usePrefs } from "@/lib/prefs";
import { ConversationPanel } from "@/components/conversation-panel";
import { QuotedBlock } from "@/components/quoted-block";
import { splitAddresses } from "@/lib/mail";
import type { Mail, MailSource } from "@/lib/mail";
import {
  RecipientSuggestions,
  useRecipientAutocomplete,
  type RecipientField,
} from "@/components/recipient-suggestions";

export type { ComposeDraft };

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

const invalidRecipients = (draft: ComposeDraft) =>
  [...splitAddresses(draft.to), ...splitAddresses(draft.cc), ...splitAddresses(draft.cci)].filter(
    (token) => !EMAIL.test(token),
  );

function hasDesktopDraft(
  draft: ComposeDraft,
  title: string,
  { prefs, draftSource }: { prefs?: Parameters<typeof resolvePgp>[0]; draftSource?: MailSource | null } = {},
) {
  if (draftSource || (title && title !== "Nouveau message") || draft.threadId || draft.replyTargetId ||
      draft.inReplyTo || draft.references?.length || draft.quoted?.trim() || draft.forwardAttachments?.length ||
      draft.includeSignature === false || /<hr\b/i.test(draft.body) || !emptyDraft(draft)) return true;
  if (!prefs) return false;
  const pgp = resolvePgp(prefs, draft.account);
  return draft.pgpEncrypt !== pgp.encrypt || draft.pgpSign !== pgp.sign;
}

export function useDraftPill(desktop: boolean) {
  const {
    composeDraft, composeTitle, draftSource, composeSending, composeSendError,
    composeForwardScanning, composeForwardLoadingIds, minimizeCompose, closeCompose, saveToDrafts,
  } = useMailStore();
  const prefs = usePrefs();
  const keepDraft = () => composeDraft && (
    composeSending || composeSendError || composeForwardScanning || composeForwardLoadingIds?.length ||
    hasDesktopDraft(composeDraft, composeTitle, { prefs, draftSource })
  );
  const minimize = () => desktop && !keepDraft() ? closeCompose() : minimizeCompose();
  const closePillSafely = async () => {
    if (!composeDraft || !keepDraft() || await saveToDrafts(composeDraft)) closeCompose();
  };
  return { keepDraft, minimize, closePillSafely };
}

function MoreActions({ label, children, formatting = false }: { label: string; children: ReactNode; formatting?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={trigger} type="button" title={label} aria-label={label} aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(!open)}
        className="focus-ring grid h-8 w-11 place-items-center rounded-lg border border-line bg-surface text-ink-soft hover:bg-surface-2"
      >
        <Ellipsis className="size-5" />
      </button>
      {open && (
        <div
          role="group" aria-label={label}
          onClick={(event) => { if ((event.target as Element).closest("button")) setOpen(false); }}
          className={cn(
            "absolute top-full z-30 mt-1 cursor-default rounded-xl border border-line bg-surface p-1.5 shadow-lg",
            formatting ? "right-0 grid grid-cols-5 gap-1" : "-right-20 w-60 [&_button]:flex [&_button]:w-full [&_button]:gap-2 [&_button]:rounded-lg [&_button]:px-2 [&_button]:text-xs [&_button]:font-semibold [&_button]:after:content-[attr(aria-label)]",
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function ComposeScreen({
  onClose,
  draft,
  onDraftChange,
  onSend,
  onMinimize,
  title = "Nouveau message",
  sent = false,
  sending = false,
  sendError,
  headerActions,
  onHeaderPointerDown,
  onHeaderDoubleClick,
  onRetarget,
  variant = shellLayout() === "desktop" ? "desktop" : "mobile",
}: {
  onClose: () => void;
  draft: ComposeDraft;
  onDraftChange: (draft: ComposeDraft) => void;
  onSend?: (draft: ComposeDraft) => void;
  onMinimize?: () => void;
  title?: string;
  sent?: boolean;
  sending?: boolean;
  sendError?: string | null;
  headerActions?: ReactNode;
  onHeaderPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  onHeaderDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onRetarget?: (mail: Mail) => void;
  variant?: "mobile" | "desktop";
}) {
  const {
    mailAccounts,
    mails,
    openMail,
    openThread,
    saveToDrafts,
    mode,
    folderRecords,
    readOnly,
    setReplyTarget,
    composeForwardLoadingIds = [],
    composeForwardScanning = false,
    cancelForwardAttachment,
  } = useMailStore();
  const retarget = onRetarget ?? setReplyTarget;
  const prefs = usePrefs();
  const { signatures, llm, aiReplyEnabled, threadView } = prefs;
  const accountSignature = activeSignature(signatures, draft.account);
  const desktop = variant === "desktop";
  const sender = mailAccounts.find((entry) => entry.id === draft.account);
  const umbraReply = useMemo(() => {
    if (mode !== "api" || !draft.replyTargetId) return false;
    if (draft.umbraReply) return true;
    const matches = (mail: Mail) => mail.id === draft.replyTargetId && Boolean(mail.umbra);
    return Boolean((openMail && matches(openMail)) || openThread?.messages.some(matches) || mails?.some(matches));
  }, [mode, draft.replyTargetId, draft.umbraReply, openMail, openThread, mails]);
  const signatureDialog = useRef<HTMLDivElement>(null);
  const [signatureOpen, setSignatureOpen] = useState(false);
  useFocusTrap(signatureDialog, signatureOpen);
  useEscapeLayer(signatureOpen, () => setSignatureOpen(false));
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    const panel = root.current;
    if (!desktop || !panel || typeof ResizeObserver === "undefined") return;
    setWidth(panel.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(panel);
    return () => observer.disconnect();
  }, [desktop]);
  const compact = desktop && width < 480;
  const [showCc, setShowCc] = useState(Boolean(draft.cc.trim()));
  const [showCci, setShowCci] = useState(Boolean(draft.cci.trim()));
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  const [guardWarnings, setGuardWarnings] = useState<PreSendWarning[]>([]);
  const [checkingGuard, setCheckingGuard] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSaveError, setDraftSaveError] = useState<string | null>(null);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [loadingForwardIds, setLoadingForwardIds] = useState<string[]>([]);
  const cancelledForwardIds = useRef(new Set<string>());
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const richEditorRef = useRef<RichEditorHandle | null>(null);
  const bodyDropRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const [dragZone, setDragZone] = useState<ComposeDropZone | null>(null);
  const [dragShift, setDragShift] = useState(false);
  const [editorReady, setEditorReady] = useState(() => !isNativeShell());

  const forwardList = draft.forwardAttachments ?? [];
  const attachedSourceIds = useMemo(
    () =>
      new Set(
        (draft.attachments ?? [])
          .map((file) => file.sourceId)
          .filter((id): id is string => Boolean(id)),
      ),
    [draft.attachments],
  );
  const activeForwardLoading = useMemo(
    () => new Set([...composeForwardLoadingIds, ...loadingForwardIds]),
    [composeForwardLoadingIds, loadingForwardIds],
  );
  const forwardBusy = activeForwardLoading.size > 0;
  const attachedForwardCount = forwardList.filter((item) => attachedSourceIds.has(item.id)).length;
  const hasPreviousForward = forwardList.some((item) => !item.fromTarget);
  const allForwardAttached = forwardList.length > 0 && attachedForwardCount === forwardList.length;

  useEffect(() => {
    if (editorReady) return;
    const id = window.setTimeout(() => setEditorReady(true), 260);
    return () => window.clearTimeout(id);
  }, [editorReady]);

  const suggestions = useMemo(
    () => replySuggestions({ subject: draft.subject, to: draft.to, body: htmlToText(draft.body) }),
    [draft.subject, draft.to, draft.body],
  );
  const isReply =
    /^re\s*:/i.test(draft.subject) ||
    Boolean(draft.quoted?.trim() || draft.threadId || draft.replyTargetId);
  const { text: rewriteText, images: rewriteImages } = useMemo(() => extractImageTokens(draft.body), [draft.body]);

  const update = (patch: Partial<ComposeDraft>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    onDraftChange(next);
  };

  const setRecipient = (field: RecipientField, value: string) =>
    update(field === "to" ? { to: value } : field === "cc" ? { cc: value } : { cci: value });

  const autocomplete = useRecipientAutocomplete(
    { to: draft.to, cc: draft.cc, cci: draft.cci },
    setRecipient,
  );

  const suggestionsFor = (field: RecipientField) =>
    autocomplete.field === field && autocomplete.open ? (
      <RecipientSuggestions
        options={autocomplete.options}
        active={autocomplete.active}
        onPick={autocomplete.pick}
      />
    ) : null;

  const attachLoaded = (incoming: DraftAttachment[]): string | null => {
    const latest = draftRef.current;
    const existing = latest.attachments ?? [];
    const fresh = incoming.filter(
      (file) => !file.sourceId || !existing.some((entry) => entry.sourceId === file.sourceId),
    );
    if (fresh.length === 0) return null;
    if (attachmentsSize([...existing, ...fresh]) > MAX_ATTACHMENT_BYTES) {
      return `Pièces jointes trop lourdes : ${formatBytes(MAX_ATTACHMENT_BYTES)} au total maximum, « ${fresh
        .map((file) => file.filename)
        .join(", ")} » n'a pas été ajouté.`;
    }
    const next = { ...latest, attachments: [...existing, ...fresh] };
    draftRef.current = next;
    onDraftChange(next);
    return null;
  };

  const addFiles = async (files: FileList | readonly File[] | null) => {
    const list = files ? Array.from(files) : [];
    if (list.length === 0) return;
    const added: DraftAttachment[] = [];
    let failure: string | null = null;
    for (const file of list) {
      try {
        added.push(await readAttachment(file));
      } catch (error) {
        failure ??= error instanceof Error ? error.message : `lecture de « ${file.name} » impossible`;
      }
    }
    const sizeError = added.length > 0 ? attachLoaded(added) : null;
    setAttachmentError(sizeError ?? failure);
  };

  const resetDrag = () => {
    dragDepthRef.current = 0;
    setDragZone(null);
    setDragShift(false);
  };

  const resolveDropZone = (target: EventTarget | null, shiftKey: boolean): ComposeDropZone => {
    if (shiftKey) return "attachment";
    if (target instanceof Node && bodyDropRef.current?.contains(target)) return "body";
    return "attachment";
  };

  const handleComposeDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (sent || !hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragShift(event.shiftKey);
    setDragZone(resolveDropZone(event.target, event.shiftKey));
  };

  const handleComposeDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (sent || !hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const nextZone = resolveDropZone(event.target, event.shiftKey);
    if (nextZone !== dragZone) setDragZone(nextZone);
    if (event.shiftKey !== dragShift) setDragShift(event.shiftKey);
  };

  const handleComposeDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!dragZone) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) resetDrag();
  };

  const handleComposeDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (sent || !hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    const zone = resolveDropZone(event.target, event.shiftKey);
    const files = extractDroppedFiles(event.dataTransfer);
    resetDrag();
    if (files.length === 0) return;
    const { inlineImages, attachments } = partitionDroppedFiles(files, zone, event.shiftKey);
    if (inlineImages.length > 0) {
      if (richEditorRef.current) void richEditorRef.current.insertImages(inlineImages);
      else void addFiles(inlineImages);
    }
    if (attachments.length > 0) void addFiles(attachments);
  };

  const removeAttachment = (index: number) => {
    setAttachmentError(null);
    const target = (draft.attachments ?? [])[index];
    if (target?.sourceId) {
      cancelledForwardIds.current.add(target.sourceId);
      cancelForwardAttachment?.(target.sourceId);
    }
    update({ attachments: (draft.attachments ?? []).filter((_, position) => position !== index) });
  };

  const toggleForwardAttachment = async (item: ForwardAttachment) => {
    if (activeForwardLoading.has(item.id)) {
      cancelledForwardIds.current.add(item.id);
      cancelForwardAttachment?.(item.id);
      setLoadingForwardIds((current) => current.filter((id) => id !== item.id));
      return;
    }
    if (attachedSourceIds.has(item.id)) {
      setAttachmentError(null);
      cancelledForwardIds.current.add(item.id);
      cancelForwardAttachment?.(item.id);
      update({
        attachments: (draft.attachments ?? []).filter((file) => file.sourceId !== item.id),
      });
      return;
    }
    setAttachmentError(null);
    cancelledForwardIds.current.delete(item.id);
    setLoadingForwardIds((current) => (current.includes(item.id) ? current : [...current, item.id]));
    try {
      const loaded = await loadForwardAttachment(item);
      if (cancelledForwardIds.current.has(item.id)) return;
      const sizeError = attachLoaded([loaded]);
      if (sizeError) setAttachmentError(sizeError);
    } catch (error) {
      if (cancelledForwardIds.current.has(item.id)) return;
      const detail = error instanceof Error ? error.message : String(error);
      setAttachmentError(`Impossible de joindre « ${item.filename} » · ${detail}`);
    } finally {
      setLoadingForwardIds((current) => current.filter((id) => id !== item.id));
    }
  };

  const attachAllForward = async () => {
    const pending = forwardList.filter(
      (item) => !attachedSourceIds.has(item.id) && !activeForwardLoading.has(item.id),
    );
    if (!pending.length) return;
    setAttachmentError(null);
    for (const item of pending) cancelledForwardIds.current.delete(item.id);
    setLoadingForwardIds((current) => [
      ...current,
      ...pending.map((item) => item.id).filter((id) => !current.includes(id)),
    ]);
    let failure: string | null = null;
    for (const item of pending) {
      if (cancelledForwardIds.current.has(item.id)) {
        setLoadingForwardIds((current) => current.filter((id) => id !== item.id));
        continue;
      }
      try {
        const loaded = await loadForwardAttachment(item);
        if (cancelledForwardIds.current.has(item.id)) continue;
        failure ??= attachLoaded([loaded]);
      } catch (error) {
        if (cancelledForwardIds.current.has(item.id)) continue;
        const detail = error instanceof Error ? error.message : String(error);
        failure ??= `Impossible de joindre « ${item.filename} » · ${detail}`;
      } finally {
        setLoadingForwardIds((current) => current.filter((id) => id !== item.id));
      }
    }
    if (failure) setAttachmentError(failure);
  };

  const removeAllForward = () => {
    setAttachmentError(null);
    const ids = new Set(forwardList.map((item) => item.id));
    for (const id of ids) {
      cancelledForwardIds.current.add(id);
      cancelForwardAttachment?.(id);
    }
    setLoadingForwardIds((current) => current.filter((id) => !ids.has(id)));
    update({
      attachments: (draft.attachments ?? []).filter(
        (file) => !file.sourceId || !ids.has(file.sourceId),
      ),
    });
  };

  const invalid = invalidRecipients(draft);
  const recipientGroups = [
    { label: "À", addresses: splitAddresses(draft.to) },
    { label: "Cc", addresses: splitAddresses(draft.cc) },
    { label: "Cci", addresses: splitAddresses(draft.cci) },
  ].filter((group) => group.addresses.length > 0);
  const recipientCount = recipientGroups.reduce((total, group) => total + group.addresses.length, 0);
  const recipientSummary = recipientGroups
    .map((group) => `${group.addresses.length} ${group.label}`)
    .join(" · ");
  const hasRecipient = [draft.to, draft.cc, draft.cci].some((value) =>
    splitAddresses(value).some((token) => EMAIL.test(token)),
  );
  const validRecipients = hasRecipient && invalid.length === 0;
  const dirty = desktop ? hasDesktopDraft(draft, title) : !emptyDraft(draft);
  const recipientHint = invalid.length ? "Adresse invalide" : !hasRecipient ? "Destinataire manquant" : null;

  const send = () => {
    if (sending || sent) return;
    setConfirmSend(false);
    setGuardWarnings([]);
    onSend?.(draftRef.current);
    if (!onSend) onClose();
  };

  const parentBodyForGuard = () => {
    if (draft.threadId && mails?.length) {
      const threadMessages = mails.filter((entry) => entry.threadId === draft.threadId);
      const latest = threadMessages.at(-1);
      if (latest) {
        const text = latest.body.join("\n").trim() || latest.preview.trim();
        if (text) return text;
      }
    }
    if (draft.quoted?.trim()) {
      const text = htmlToText(draft.quoted).trim();
      if (text) return text;
    }
    return undefined;
  };

  const runGuardAndSend = async () => {
    setCheckingGuard(true);
    try {
      const result = await runPreSendGuard(
        prefs.decision,
        {
          to: [draft.to, draft.cc, draft.cci].filter(Boolean).join(", "),
          subject: draft.subject,
          body: htmlToText(draft.body),
          attachmentCount: draft.attachments?.length ?? 0,
          pgpEncrypted: draft.pgpEncrypt,
          parentBody: parentBodyForGuard(),
        },
        { useDaemon: mode === "api", timeoutMs: 1500 },
      );
      if (result.warnings.length > 0) {
        setGuardWarnings(result.warnings);
        return;
      }
    } finally {
      setCheckingGuard(false);
    }
    send();
  };

  const confirmEmptyAndSend = () => {
    setConfirmSend(false);
    if (decisionReady(prefs.decision) && prefs.decision?.preSendGuard) {
      void runGuardAndSend();
      return;
    }
    send();
  };

  const requestSend = () => {
    if (!validRecipients || sent || sending || checkingGuard || forwardBusy) return;
    if (!draft.subject.trim() || isHtmlEmpty(draft.body)) {
      setConfirmSend(true);
      return;
    }
    if (decisionReady(prefs.decision) && prefs.decision?.preSendGuard) {
      void runGuardAndSend();
      return;
    }
    send();
  };

  const cancelClose = () => {
    setConfirmClose(false);
    setDraftSaveError(null);
  };

  useEscapeLayer(confirmClose, cancelClose);
  useBackLayer(confirmClose, cancelClose);

  const requestClose = () => {
    if (dirty && !sent) {
      setDraftSaveError(null);
      setConfirmClose(true);
      return;
    }
    onClose();
  };

  const minimize = () => {
    cancelClose();
    onMinimize?.();
  };

  const handleSaveDraft = async () => {
    if (savingDraft) return;
    setSavingDraft(true);
    setDraftSaveError(null);
    const saved = await saveToDrafts(draft);
    if (saved) {
      onClose();
      return;
    }
    setSavingDraft(false);
    setDraftSaveError("Brouillon non enregistré · réessaie, ou supprime le message.");
  };

  const applySuggestion = (suggestion: ReplySuggestion) => {
    const suggestionHtml = textToHtml(suggestion.text);
    update({
      body: isHtmlEmpty(draft.body) ? suggestionHtml : suggestionHtml + ensureHtml(draft.body),
    });
    setSuggestOpen(false);
  };

  const imageButton = (
    <IconButton
      aria-label="Ajouter une image" disabled={sent}
      className="disabled:pointer-events-none disabled:opacity-40"
      onClick={() => imageInput.current?.click()}
    >
      <Image className="size-4.5" />
    </IconButton>
  );
  const minimizeButton = onMinimize && (
    <IconButton aria-label="Réduire le brouillon" onClick={minimize}>
      <Minus className="size-4.5" />
    </IconButton>
  );

  return (
    <div
      ref={root}
      className="relative flex h-full flex-col bg-canvas"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          requestSend();
        }
      }}
      onDragEnter={handleComposeDragEnter}
      onDragOver={handleComposeDragOver}
      onDragLeave={handleComposeDragLeave}
      onDrop={handleComposeDrop}
    >
      {dragZone ? (
        <div
          data-testid="compose-drop-banner"
          className={cn(
            "pointer-events-none mx-4 mt-2 flex items-center justify-between gap-2 rounded-2xl border-2 border-dashed px-3.5 py-2 text-[12px] font-bold transition-colors",
            dragZone === "attachment"
              ? "border-accent bg-accent-soft/85 text-accent-ink"
              : "border-line bg-surface-2/85 text-ink-soft",
          )}
        >
          <span className="flex items-center gap-2">
            <Paperclip className="size-3.5 shrink-0" />
            {dragZone === "attachment"
              ? dragShift
                ? "Shift maintenu · déposer ici en pièce jointe"
                : "Relâche ici pour joindre en pièce jointe"
              : "Zone pièces jointes · dépose en haut (ou maintiens Shift) pour joindre une image en fichier"}
          </span>
        </div>
      ) : null}
      {variant === "mobile" ? <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" /> : null}
      <div
        className={cn(
          "flex shrink-0 items-center gap-2 border-b border-line bg-sidebar px-3 pb-2",
          compact ? "gap-1 py-1.5 pl-3 pr-2" : desktop ? "pt-3 pr-4 pl-6" : "pt-2",
          onHeaderPointerDown && "cursor-grab touch-none select-none active:cursor-grabbing",
        )}
        onPointerDown={onHeaderPointerDown}
        onDoubleClick={onHeaderDoubleClick}
      >
        <IconButton aria-label="Fermer" onClick={requestClose} className={variant === "desktop" ? "order-last" : undefined}>
          <X className="size-5" />
        </IconButton>
        <h2 className={cn("min-w-0 truncate font-bold tracking-tight text-ink", compact ? "text-[15px]" : "text-[16px]")}>{title}</h2>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {compact && (
            <MoreActions label="Plus d’actions de rédaction">
              {imageButton}
              {headerActions}
            </MoreActions>
          )}
          {!desktop && headerActions}
          {(!desktop || compact) && minimizeButton}
          <IconButton
            aria-label="Joindre un fichier"
            disabled={sent}
            className="disabled:pointer-events-none disabled:opacity-40"
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip className="size-4.5" />
          </IconButton>
          {!compact && imageButton}
          {desktop && !compact && (
            <div className="ml-1 flex items-center gap-1 border-l border-line pl-2">
              {minimizeButton}
              {headerActions}
            </div>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="compose-attach-input"
            onChange={(event) => {
              void addFiles(event.target.files);
              event.target.value = "";
            }}
          />
          <input
            ref={imageInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            data-testid="compose-image-input"
            onChange={(event) => {
              const files = event.target.files ? Array.from(event.target.files) : [];
              if (files.length > 0) {
                if (richEditorRef.current) {
                  void richEditorRef.current.insertImages(files);
                } else {
                  void addFiles(files);
                }
              }
              event.target.value = "";
            }}
          />
        </div>
      </div>

      <div className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto no-scrollbar", compact ? "px-3.5" : "px-5")}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line py-3">
          <label htmlFor="compose-from" className="text-[12px] font-bold tracking-[0.1em] text-ink-muted uppercase">
            De
          </label>
          <select
            id="compose-from"
            value={draft.account}
            onChange={(event) => {
              const pgp = resolvePgp(prefs, event.target.value);
              update({ account: event.target.value, pgpEncrypt: pgp.encrypt, pgpSign: pgp.sign });
            }}
            className="focus-ring min-w-0 flex-1 cursor-pointer rounded bg-transparent text-[13px] font-semibold text-ink"
          >
            {mailAccounts.map((entry) => (
              <option key={entry.id} value={entry.id} className="bg-surface text-ink">
                {entry.label} · {entry.email}
              </option>
            ))}
          </select>
          {mode === "api" && !readOnly && !sent && !sending && !checkingGuard && (
            <UmbraComposeButton reply={umbraReply} />
          )}
        </div>

        <div className={cn("flex items-center gap-2 border-b border-line", compact ? "py-1.5" : "py-3")}>
          <label htmlFor="compose-to" className="text-[12px] font-bold tracking-[0.1em] text-ink-muted uppercase">
            À
          </label>
          <div className="relative min-w-0 flex-1">
            <input
              id="compose-to"
              {...autocomplete.bind("to")}
              value={draft.to}
              placeholder="Nom ou adresse e-mail"
              className="focus-ring w-full rounded bg-transparent text-[13.5px] font-medium text-ink placeholder:text-ink-soft"
            />
            {suggestionsFor("to")}
          </div>
          <button
            type="button"
            onClick={() => setShowCc((value) => !value)}
            aria-pressed={showCc}
            aria-label={showCc ? "Masquer le champ Cc" : "Afficher le champ Cc"}
            className={cn(
              "relative inline-flex h-8 items-center justify-center gap-1 rounded-full px-3 text-[11px] font-bold transition-colors before:absolute before:-inset-y-2 before:-inset-x-1 before:rounded-full before:content-['']",
              showCc ? "bg-accent text-accent-contrast" : "bg-accent-soft text-accent-ink",
            )}
          >
            Cc
            {!showCc && draft.cc.trim() ? (
              <span aria-hidden className="size-1.5 rounded-full bg-accent" />
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setShowCci((value) => !value)}
            aria-pressed={showCci}
            aria-label={showCci ? "Masquer le champ Cci" : "Afficher le champ Cci"}
            className={cn(
              "relative inline-flex h-8 items-center justify-center gap-1 rounded-full px-3 text-[11px] font-bold transition-colors before:absolute before:-inset-y-2 before:-inset-x-1 before:rounded-full before:content-['']",
              showCci ? "bg-accent text-accent-contrast" : "bg-accent-soft text-accent-ink",
            )}
          >
            Cci
            {!showCci && draft.cci.trim() ? (
              <span aria-hidden className="size-1.5 rounded-full bg-accent" />
            ) : null}
          </button>
        </div>

        {showCc && (
          <div className="flex items-center gap-2 border-b border-line py-3">
            <label htmlFor="compose-cc" className="text-[12px] font-bold tracking-[0.1em] text-ink-muted uppercase">
              Cc
            </label>
            <div className="relative min-w-0 flex-1">
              <input
                id="compose-cc"
                {...autocomplete.bind("cc")}
                value={draft.cc}
                placeholder="copie@mail.com"
                className="focus-ring w-full rounded bg-transparent text-[13.5px] font-medium text-ink placeholder:text-ink-soft"
              />
              {suggestionsFor("cc")}
            </div>
            {draft.cc.trim() ? (
              <button
                type="button"
                onClick={() => update({ cc: "" })}
                aria-label="Vider le champ Cc"
                className="focus-ring grid size-7 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-surface-2 hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        )}

        {showCci && (
          <div className="flex items-center gap-2 border-b border-line py-3">
            <label htmlFor="compose-cci" className="text-[12px] font-bold tracking-[0.1em] text-ink-muted uppercase">
              Cci
            </label>
            <div className="relative min-w-0 flex-1">
              <input
                id="compose-cci"
                {...autocomplete.bind("cci")}
                value={draft.cci}
                placeholder="copie cachée@mail.com"
                className="focus-ring w-full rounded bg-transparent text-[13.5px] font-medium text-ink placeholder:text-ink-soft"
              />
              {suggestionsFor("cci")}
            </div>
            {draft.cci.trim() ? (
              <button
                type="button"
                onClick={() => update({ cci: "" })}
                aria-label="Vider le champ Cci"
                className="focus-ring grid size-7 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-surface-2 hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        )}

        {invalid.length > 0 && (
          <p role="alert" className="border-b border-line py-2 text-[11.5px] font-semibold text-red-600 dark:text-red-300">
            Adresse{invalid.length > 1 ? "s" : ""} invalide{invalid.length > 1 ? "s" : ""} : {invalid.join(", ")}
          </p>
        )}

        {recipientCount > 0 && (
          <div className="border-b border-line">
            <button
              type="button"
              data-testid="compose-recipients"
              aria-expanded={recipientsOpen}
              onClick={() => setRecipientsOpen((value) => !value)}
              className="inline-flex min-h-11 items-center gap-1.5 text-[11.5px] font-semibold text-ink-muted transition-colors hover:text-ink"
            >
              <ChevronDown
                className={cn("size-3.5 shrink-0 transition-transform", recipientsOpen && "rotate-180")}
              />
              {`${recipientCount} destinataire${recipientCount > 1 ? "s" : ""}`}
              <span className="text-ink-soft">{` · ${recipientSummary}`}</span>
            </button>

            {recipientsOpen && (
              <dl data-testid="compose-recipients-detail" className="space-y-1.5 pb-2 pl-5">
                {recipientGroups.map((group) => (
                  <div key={group.label} className="flex gap-2 text-[11.5px] font-medium">
                    <dt className="w-5 shrink-0 font-bold text-ink-muted">{group.label}</dt>
                    <dd className="min-w-0 flex-1">
                      <ul className="space-y-0.5 text-ink-soft">
                        {group.addresses.map((address, index) => (
                          <li key={`${address}-${index}`} className="break-all">
                            {address}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}

        <div className={cn("border-b border-line", compact ? "py-2" : "py-3")}>
          <label htmlFor="compose-subject" className="sr-only">
            Objet
          </label>
          <input
            id="compose-subject"
            value={draft.subject}
            onChange={(event) => update({ subject: event.target.value })}
            placeholder="Objet du message"
            className="focus-ring w-full rounded bg-transparent text-[15px] font-bold tracking-tight text-ink placeholder:font-semibold placeholder:text-ink-soft"
          />
        </div>

        {draft.attachments?.length ? (
          <ul aria-label="Pièces jointes" className="flex flex-wrap gap-1.5 border-b border-line py-2">
            {draft.attachments.map((file, index) => (
              <li
                key={`${file.filename}-${index}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1"
              >
                <Paperclip className="size-3 shrink-0 text-ink-muted" />
                <span className="min-w-0 truncate text-[11.5px] font-semibold text-ink-soft">{file.filename}</span>
                <span className="shrink-0 text-[10.5px] font-medium text-ink-muted">
                  {attachmentDisplaySize(file, draft.forwardAttachments)}
                </span>
                <button
                  type="button"
                  aria-label={`Retirer ${file.filename}`}
                  onClick={() => removeAttachment(index)}
                  className="relative grid size-6 shrink-0 place-items-center rounded-full text-ink-muted transition-colors before:absolute before:-inset-2.5 before:rounded-full before:content-[''] hover:text-ink"
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {forwardList.length > 0 || composeForwardScanning ? (
          <section
            data-testid="forward-attachments"
            aria-label={
              hasPreviousForward
                ? "Pièces jointes des messages précédents"
                : "Pièces jointes du message transféré"
            }
            className="border-b border-line py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold text-ink-muted">
                <Paperclip className="size-3.5 text-accent-ink" />
                {hasPreviousForward
                  ? "Pièces jointes des messages précédents"
                  : "Pièces jointes du message transféré"}
                {forwardList.length > 0 ? (
                  <span className="font-semibold text-ink-soft">
                    · {attachedForwardCount}/{forwardList.length}
                  </span>
                ) : null}
              </span>
              {composeForwardScanning ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted">
                  <Loader2 className="size-3 animate-spin" />
                  Recherche dans le fil…
                </span>
              ) : null}
              {forwardList.length > 0 ? (
                <div className="ml-auto flex items-center gap-1.5">
                  {!allForwardAttached ? (
                    <button
                      type="button"
                      disabled={sent}
                      onClick={() => void attachAllForward()}
                      className="rounded-full bg-accent-soft px-2.5 py-1 text-[11px] font-bold text-accent-ink transition-colors hover:bg-accent-soft/80 disabled:pointer-events-none disabled:opacity-40"
                    >
                      Tout joindre
                    </button>
                  ) : null}
                  {attachedForwardCount > 0 || activeForwardLoading.size > 0 ? (
                    <button
                      type="button"
                      disabled={sent}
                      onClick={removeAllForward}
                      className="rounded-full border border-line px-2.5 py-1 text-[11px] font-bold text-ink-muted transition-colors hover:border-accent-ring hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                    >
                      Tout retirer
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            {forwardList.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {forwardList.map((item) => {
                  const isAttached = attachedSourceIds.has(item.id);
                  const isLoading = activeForwardLoading.has(item.id);
                  return (
                    <li key={item.id} className="max-w-full">
                      <button
                        type="button"
                        disabled={sent}
                        aria-pressed={isAttached}
                        aria-label={
                          isLoading
                            ? `Annuler le chargement de ${item.filename}`
                            : isAttached
                              ? `Retirer la pièce jointe d'origine ${item.filename}`
                              : `Joindre ${item.filename}`
                        }
                        onClick={() => void toggleForwardAttachment(item)}
                        className={cn(
                          "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-left transition-colors disabled:pointer-events-none disabled:opacity-40",
                          isAttached
                            ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                            : isLoading
                              ? "border border-accent-ring/50 bg-accent-soft/50 text-accent-ink"
                              : "border border-line bg-surface text-ink-soft hover:border-accent-ring hover:text-ink",
                        )}
                      >
                        {isLoading ? (
                          <Loader2 className="size-3 shrink-0 animate-spin" />
                        ) : isAttached ? (
                          <Check className="size-3 shrink-0" strokeWidth={2.6} />
                        ) : (
                          <Plus className="size-3 shrink-0" strokeWidth={2.6} />
                        )}
                        <span className="min-w-0 truncate text-[11.5px] font-semibold">
                          {item.filename}
                        </span>
                        {item.sizeLabel ? (
                          <span className="shrink-0 text-[10.5px] font-medium opacity-75">
                            {item.sizeLabel}
                          </span>
                        ) : null}
                        {hasPreviousForward ? (
                          <span className="max-w-[140px] shrink-0 truncate text-[10.5px] font-medium opacity-70">
                            · {item.fromTarget ? "Ce message" : item.fromLabel}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        ) : null}

        {attachmentError && (
          <p role="alert" className="border-b border-line py-2 text-[11.5px] font-semibold text-red-600 dark:text-red-300">
            {attachmentError}
          </p>
        )}

        <div className={cn("flex flex-wrap gap-2", compact ? "mt-2" : "mt-3")}>
          <button
            type="button"
            onClick={() => update({ pgpEncrypt: !draft.pgpEncrypt })}
            aria-pressed={draft.pgpEncrypt}
            className={cn(
              "relative inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-colors before:absolute before:-inset-y-1.5 before:inset-x-0 before:rounded-full before:content-['']",
              draft.pgpEncrypt
                ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                : "border border-line text-ink-muted",
            )}
          >
            <Lock className="size-3" strokeWidth={2.6} />
            Chiffrer à l’envoi
          </button>
          <button
            type="button"
            onClick={() => update({ pgpSign: !draft.pgpSign })}
            aria-pressed={draft.pgpSign}
            className={cn(
              "relative inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-colors before:absolute before:-inset-y-1.5 before:inset-x-0 before:rounded-full before:content-['']",
              draft.pgpSign
                ? "bg-emerald-500/12 text-emerald-800 dark:text-emerald-300 ring-1 ring-emerald-500/30"
                : "border border-line text-ink-muted",
            )}
          >
            <ShieldCheck className="size-3" strokeWidth={2.6} />
            Signer à l’envoi
          </button>
        </div>

        <label htmlFor={desktop ? "desktop-compose-body" : "compose-body"} className="sr-only">
          Message
        </label>
        <div
          ref={bodyDropRef}
          data-testid="compose-body-dropzone"
          className={cn(
            "relative flex flex-1 flex-col rounded-2xl transition-all",
            compact ? "mt-2" : "mt-3",
            dragZone === "body" && "bg-accent-soft/25 p-2 ring-2 ring-dashed ring-accent",
          )}
        >
          {dragZone === "body" ? (
            <div className="pointer-events-none mb-2 flex items-center gap-2 rounded-xl bg-accent-soft px-3 py-1.5 text-[11.5px] font-bold text-accent-ink">
              <Image className="size-3.5 shrink-0" />
              Relâche dans le message : images intégrées au texte · autres fichiers en pièce jointe
            </div>
          ) : null}
          {editorReady ? (
            <RichEditor
              ref={richEditorRef}
              id={desktop ? "desktop-compose-body" : "compose-body"}
              renderOverflow={desktop && width < 720 ? (tools) => (
                <MoreActions label="Plus de mise en forme" formatting>{tools}</MoreActions>
              ) : undefined}
              value={ensureHtml(draft.body)}
              onChange={(html) => update({ body: html })}
              onDropAttachments={(files) => void addFiles(files)}
              onDropHandled={resetDrag}
              placeholder="Écris ton message…"
              minHeight={compact ? "7rem" : "11rem"}
              className="flex-1"
            />
          ) : (
            <div
              aria-hidden
              className="flex-1 text-[13.5px] leading-[1.7] font-medium text-ink-soft"
              style={{ minHeight: "11rem" }}
            >
              {isHtmlEmpty(draft.body)
                ? "Écris ton message…"
                : htmlToText(draft.body)}
            </div>
          )}
        </div>

        {accountSignature && draft.includeSignature !== false ? (
          <div className="mt-2 border-t border-line/60 pt-2.5" data-testid="signature-preview">
            <div
              className="text-[12.5px] leading-relaxed text-ink-soft [&_a]:text-accent-ink [&_img]:max-w-full"
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(accountSignature) }}
            />
          </div>
        ) : null}

        {threadView === "tidy" ? (
          <ConversationPanel
            draft={draft}
            mode={mode}
            records={folderRecords}
            onRetarget={retarget}
            readOnly={readOnly}
          />
        ) : (
          <QuotedBlock quoted={draft.quoted} />
        )}

        <div className={cn("flex flex-wrap items-center gap-2", compact ? "pb-1" : "pb-4")}>
          {accountSignature ? (
            <button
              type="button"
              onClick={() => update({ includeSignature: draft.includeSignature === false })}
              aria-pressed={draft.includeSignature !== false}
              title={
                draft.includeSignature !== false
                  ? "Retirer la signature de ce message"
                  : "Ajouter la signature à ce message"
              }
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-bold transition-colors",
                draft.includeSignature !== false
                  ? "bg-accent-soft text-accent-ink"
                  : "border border-line text-ink-muted",
              )}
            >
              <PenLine className="size-3.5" strokeWidth={2.6} />
              {draft.includeSignature !== false ? "Signature activée" : "Signature désactivée"}
            </button>
          ) : desktop && sender ? (
            <button type="button" aria-haspopup="dialog" onClick={() => setSignatureOpen(true)}
              className="focus-ring inline-flex items-center gap-1 rounded-lg py-1.5 text-xs font-semibold text-ink-muted hover:text-accent-ink">
              <Plus className="size-3.5" /> Ajouter une signature
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[11.5px] font-semibold text-ink-muted">
              <PenLine className="size-3.5" strokeWidth={2.6} />
              Aucune signature · à créer dans les réglages
            </span>
          )}
        </div>
      </div>

      <div className={cn("safe-bottom shrink-0 border-t border-line bg-surface", compact ? "px-3.5 py-1.5" : "px-5 py-3 sm:pb-4")}>
        {sendError && (
          <p role="alert" className="mb-2 rounded-2xl bg-red-500/10 px-3 py-2 text-[11.5px] font-semibold text-red-600 dark:text-red-300">
            {sendError}
          </p>
        )}
        {confirmSend && (
          <div
            role="alertdialog"
            aria-label="Confirmer l'envoi sans objet ou sans message"
            className="mb-2 flex items-center gap-2 rounded-2xl bg-surface-2 px-3 py-2"
          >
            <p className="min-w-0 flex-1 text-[11.5px] font-semibold text-ink-soft">
              Objet ou message vide. Envoyer quand même ?
            </p>
            <button
              type="button"
              onClick={() => setConfirmSend(false)}
              className="inline-flex min-h-11 items-center rounded-full px-3 text-[12px] font-bold text-ink-soft"
            >
              Annuler
            </button>
            <button
              type="button"
              onClick={confirmEmptyAndSend}
              disabled={sending || checkingGuard}
              className="inline-flex min-h-11 items-center rounded-full bg-accent px-3 text-[12px] font-bold text-accent-contrast disabled:pointer-events-none disabled:opacity-50"
            >
              Envoyer
            </button>
          </div>
        )}

        {guardWarnings.length > 0 && (
          <div
            role="alertdialog"
            aria-label="Alertes avant envoi"
            className="mb-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                strokeWidth={2.4}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-[12px] font-bold text-ink">Vérification avant envoi</p>
                <ul className="space-y-1">
                  {guardWarnings.map((warning) => (
                    <li key={warning.kind} className="text-[11.5px] leading-snug text-ink-soft">
                      <span className="font-bold text-ink">{warning.label}</span>
                      {warning.detail ? ` · ${warning.detail}` : null}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setGuardWarnings([])}
                className="inline-flex min-h-11 items-center rounded-full px-3 text-[12px] font-bold text-ink-soft"
              >
                Corriger
              </button>
              <button
                type="button"
                onClick={send}
                disabled={sending}
                className="inline-flex min-h-11 items-center rounded-full bg-accent px-3 text-[12px] font-bold text-accent-contrast disabled:pointer-events-none disabled:opacity-50"
              >
                Envoyer quand même
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2">
          <ShimmerButton
            className={compact ? "mr-auto shrink-0 rounded-xl px-3" : desktop ? "mr-auto rounded-xl px-6" : "flex-1 rounded-xl"}
            aria-describedby={desktop && recipientHint ? "compose-send-hint" : undefined}
            disabled={!validRecipients || sent || sending || checkingGuard || forwardBusy}
            aria-label={validRecipients ? "Envoyer le message" : "Envoyer, destinataire valide requis"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={requestSend}
          >
            {sent ? (
              <Check className="size-4" />
            ) : sending || checkingGuard || forwardBusy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Send className="size-4" />
            )}
            {sent
              ? "Envoyé"
              : sending
                ? "Envoi…"
                : checkingGuard
                  ? "Vérification…"
                  : forwardBusy
                    ? "Pièces jointes…"
                    : "Envoyer"}
          </ShimmerButton>
          {desktop && (
            <span id="compose-send-hint" role="status" className="text-right text-[11.5px] font-semibold text-ink-soft">
              {recipientHint}
            </span>
          )}
          {isReply && (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label="Suggestion de réponse"
              title="Suggestion de réponse"
              onClick={() => setSuggestOpen(true)}
              className="grid size-11 shrink-0 place-items-center rounded-full border border-accent-ring bg-accent-soft text-accent-ink transition-transform active:scale-95"
            >
              <Sparkles className="size-4.5" />
            </button>
          )}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label="Corriger ou reformuler le message"
            title="Corriger / reformuler"
            disabled={!userPart(htmlToText(draft.body)).trim() || sent}
            onClick={() => setRewriteOpen(true)}
            className="grid size-11 shrink-0 place-items-center rounded-full border border-line bg-surface text-ink-soft transition-transform active:scale-95 disabled:pointer-events-none disabled:opacity-40"
          >
            <WandSparkles className="size-4.5" />
          </button>
        </div>
      </div>

      {signatureOpen && sender && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-scrim p-3"
          onClick={(event) => { if (event.target === event.currentTarget) setSignatureOpen(false); }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setSignatureOpen(false);
            if (event.key === "Enter" || event.key === "Escape") event.stopPropagation();
          }}>
          <div ref={signatureDialog} role="dialog" aria-modal="true" aria-label="Signature du compte"
            className="max-h-full w-full max-w-xl overflow-y-auto rounded-2xl bg-surface p-3 shadow-xl">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-bold text-ink">Signature du compte</h2>
              <button type="button" className="focus-ring rounded-lg px-3 py-2 text-sm font-bold text-accent-ink" onClick={() => setSignatureOpen(false)}>Terminer</button>
            </div>
            <SignatureEditor account={sender} />
          </div>
        </div>
      )}

      {confirmClose && (
        <div className="absolute inset-0 z-50 grid place-items-center p-4">
          <div
            aria-hidden
            data-testid="compose-close-backdrop"
            onClick={cancelClose}
            className="absolute inset-0 bg-scrim backdrop-blur-[2px]"
          />
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Enregistrer ou supprimer le brouillon"
            aria-describedby="compose-close-help"
            className="relative w-full max-w-[380px] rounded-[26px] border border-line bg-surface p-4 shadow-[0_44px_96px_-48px_var(--accent)]"
          >
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent-ink">
                <PenLine className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h2
                  id="compose-close-question"
                  className="text-[15px] leading-tight font-extrabold tracking-[-0.02em] text-ink"
                >
                  Enregistrer ce message avant de fermer ?
                </h2>
                <p
                  id="compose-close-help"
                  className="mt-1 text-[11.5px] leading-relaxed font-semibold text-ink-muted"
                >
                  Brouillons garde le message · Supprimer le jette · Annuler revient à la rédaction.
                </p>
              </div>
            </div>
            {draftSaveError && (
              <p
                role="alert"
                className="mt-3 rounded-2xl bg-red-500/10 px-3 py-2 text-[11.5px] font-semibold text-red-600 dark:text-red-300"
              >
                {draftSaveError}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={cancelClose}
                className="inline-flex min-h-11 items-center rounded-full px-3 text-[12px] font-bold text-ink-soft"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 items-center rounded-full px-3 text-[12px] font-bold text-rose-700 dark:text-rose-300"
              >
                Supprimer
              </button>
              <button
                type="button"
                disabled={savingDraft}
                aria-busy={savingDraft}
                onClick={() => void handleSaveDraft()}
                className="inline-flex min-h-11 items-center rounded-full bg-accent px-3 text-[12px] font-bold text-accent-contrast disabled:pointer-events-none disabled:opacity-60"
              >
                Brouillons
              </button>
            </div>
          </div>
        </div>
      )}

      <ReplySuggestSheet
        open={suggestOpen}
        suggestions={suggestions}
        generate={async (brief) => {
          const input = { subject: draft.subject, to: draft.to, body: htmlToText(draft.body) };
          if (!aiReplyEnabled) return composeReply({ ...input, brief });
          const ready = aiServerMode() ? await ensureServerLlmReady() : llmReady(llm);
          if (!ready) return composeReply({ ...input, brief });
          const conversation = threadConversation(openThread?.messages, mails ?? [], draft.threadId);
          const team = teamPromptBlock(teamContextOf(prefs, draft.account));
          const style = await styleProfile(llm, draft.account, await sentSamples(draft.account));
          return aiComposeReply(llm, { ...input, conversation }, brief, { team, style });
        }}
        onPick={applySuggestion}
        onClose={() => setSuggestOpen(false)}
      />
      <RewriteSheet
        open={rewriteOpen}
        body={rewriteText}
        onApply={(text) => {
          update({ body: restoreImageTokens(text, rewriteImages) });
          setRewriteOpen(false);
        }}
        onClose={() => setRewriteOpen(false)}
      />
    </div>
  );
}
