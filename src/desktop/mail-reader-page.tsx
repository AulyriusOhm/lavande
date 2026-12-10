import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppWindow,
  CalendarPlus,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Download,
  ExternalLink,
  ListTodo,
  Loader2,
  Lock,
  Paperclip,
  ReplyAll,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { InvitationBanner } from "@/components/invitation-banner";
import { MailBody, MailBodyLoading } from "@/components/mail-body";
import { MailRecipients } from "@/components/mail-recipients";
import { MessageTags } from "@/components/message-tags";
import {
  AiActionPlanPanel,
  SelectionAiBusyBanner,
  SelectionContextMenu,
  SelectionPromptBar,
} from "@/components/selection-ai";
import { Notice } from "@/components/ui/notice";
import { Avatar } from "@/components/ui/primitives";
import { ShimmerButton } from "@/components/ui/shimmer-button";
import { useMailSelectionAi } from "@/components/use-selection-ai";
import { NewEventDialog, type NewEventInit } from "@/desktop/calendar";
import { NewTaskDialog, type NewTaskDraft } from "@/desktop/planning";
import { Badge, DButton, DIconButton } from "@/desktop/ui";
import { errorText, mailApi } from "@/lib/api";
import { downloadAttachment, openAttachment } from "@/lib/attachments";
import { canReplyAll, folderLabel, type Mail, type MailAttachment } from "@/lib/mail";
import { messageToMail } from "@/lib/mail-backend";
import {
  clearDetachedMail,
  loadDetachedMail,
  mailWindowIdFromHash,
  openMailWindowBus,
  type DetachedMailSnapshot,
  type MailWindowBus,
} from "@/lib/mail-window-bus";
import { isTauriShell } from "@/lib/open-external";
import { useMailStore } from "@/lib/store";
import { eventDraftFromMail, taskDraftFromMail } from "@/lib/triage";

export function DesktopMailPage() {
  const { mode, folderRecords, readOnly, notices, notify, dismissNotice } = useMailStore();
  const [winId] = useState<string | null>(() => mailWindowIdFromHash());
  const [snapshot, setSnapshot] = useState<DetachedMailSnapshot | null>(() =>
    winId ? loadDetachedMail(winId) : null,
  );
  const [bodyLoading, setBodyLoading] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [pendingTaskDraft, setPendingTaskDraft] = useState<NewTaskDraft | undefined>(undefined);
  const [newEventOpen, setNewEventOpen] = useState(false);
  const [pendingEventDraft, setPendingEventDraft] = useState<NewEventInit | undefined>(undefined);
  const busRef = useRef<MailWindowBus | null>(null);
  const closingRef = useRef(false);

  const mail = snapshot?.mail ?? null;
  const threadMessages = snapshot?.threadMessages ?? [];
  const otherMessages = mail ? threadMessages.filter((entry) => entry.id !== mail.id) : [];

  const closeSelf = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (winId) clearDetachedMail(winId);
    if (isTauriShell()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().close())
        .catch(() => {});
    } else {
      window.close();
    }
  }, [winId]);

  useEffect(() => {
    const bus = openMailWindowBus(() => {});
    busRef.current = bus;
    const cleanup = () => {
      if (winId) clearDetachedMail(winId);
    };
    window.addEventListener("pagehide", cleanup);
    let unlisten: (() => void) | undefined;
    if (isTauriShell()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested(cleanup))
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener("pagehide", cleanup);
      unlisten?.();
      bus?.close();
      busRef.current = null;
    };
  }, [winId]);

  useEffect(() => {
    const title = `${mail?.subject.trim() || "Message"} — Lavande`;
    document.title = title;
    if (isTauriShell()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
        .catch(() => {});
    }
  }, [mail?.subject]);

  // Charge le corps complet si l'instantané n'avait encore que les en-têtes.
  useEffect(() => {
    if (mode !== "api" || !mail?.source || mail.bodyFetched) return;
    let active = true;
    setBodyLoading(true);
    mailApi
      .message(mail.source.accountId, mail.source.folderPath, mail.source.uid)
      .then((loaded) => {
        if (!active) return;
        const fetched = messageToMail(loaded, folderRecords);
        setSnapshot((current) =>
          current
            ? {
                ...current,
                mail: { ...fetched, folder: current.mail.folder, unread: false },
              }
            : current,
        );
      })
      .catch((failure: unknown) => {
        if (active) notify(`Corps du message indisponible · ${errorText(failure)}`);
      })
      .finally(() => {
        if (active) setBodyLoading(false);
      });
    return () => {
      active = false;
    };
  }, [folderRecords, mail?.bodyFetched, mail?.source, mode, notify]);

  const openNewTask = useCallback(
    (draft: NewTaskDraft) => {
      if (readOnly) return;
      setPendingTaskDraft(draft);
      setNewTaskOpen(true);
    },
    [readOnly],
  );

  const openNewEvent = useCallback(
    (draft: NewEventInit) => {
      if (readOnly) return;
      setPendingEventDraft(draft);
      setNewEventOpen(true);
    },
    [readOnly],
  );

  const delegateReply = useCallback(
    (target: Mail, body?: string, replyAll = false) => {
      if (readOnly) return;
      if (!busRef.current) {
        notify("La fenêtre principale n'est plus joignable pour ouvrir le brouillon.");
        return;
      }
      busRef.current.post({ kind: "reply", mail: target, all: replyAll, body });
      notify("Brouillon ouvert dans la fenêtre principale");
    },
    [notify, readOnly],
  );

  const delegateForward = useCallback(
    (target: Mail) => {
      if (readOnly) return;
      if (!busRef.current) {
        notify("La fenêtre principale n'est plus joignable pour transférer ce mail.");
        return;
      }
      busRef.current.post({ kind: "forward", mail: target });
      notify("Transfert ouvert dans la fenêtre principale");
    },
    [notify, readOnly],
  );

  const dockBack = useCallback(() => {
    if (mail) busRef.current?.post({ kind: "dock", mail });
    closeSelf();
  }, [closeSelf, mail]);

  const selectionAi = useMailSelectionAi({
    mail,
    readOnly,
    onOpenReply: (target, body, replyAll) => delegateReply(target, body, replyAll),
    onOpenNewTask: openNewTask,
    onOpenNewEvent: openNewEvent,
  });

  const runOpenAttachment = async (target: Mail, file: MailAttachment) => {
    setDownloading(`${target.id}:${file.name}`);
    const result = await openAttachment(target, file);
    notify(result.message);
    setDownloading(null);
  };

  const runDownloadAttachment = async (target: Mail, file: MailAttachment) => {
    setDownloading(`${target.id}:${file.name}`);
    const result = await downloadAttachment(target, file);
    notify(result.message);
    setDownloading(null);
  };

  if (!mail) {
    return (
      <div className="grid h-full w-full place-items-center bg-canvas text-[13px] font-semibold text-ink-muted">
        Message introuvable ou fenêtre expirée.
      </div>
    );
  }

  return (
    <div
      data-desktop
      data-testid="detached-mail-page"
      className="relative flex h-full w-full flex-col overflow-hidden bg-canvas text-ink"
    >
      <div className="sticky top-0 z-20 shrink-0">
        <header className="flex items-start gap-3 bg-surface px-6 pt-4 pb-3">
          <div className="min-w-0 flex-1">
            <h1 className="break-words text-[20px] leading-[1.28] font-extrabold tracking-[-0.03em] text-ink">
              {mail.subject}
            </h1>
            <p className="mt-1 truncate text-[12px] font-semibold text-ink-muted">
              {folderLabel(mail.folder)}
              {snapshot?.accountLabel ? ` · ${snapshot.accountLabel}` : ""}
              {otherMessages.length > 0 ? ` · ${otherMessages.length + 1} messages` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <DIconButton label="Rattacher à la fenêtre principale" onClick={dockBack}>
              <AppWindow className="size-4" />
            </DIconButton>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-6 py-2.5">
          {readOnly ? (
            <p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ink-muted">
              <Lock className="size-3.5" strokeWidth={2.4} />
              Démo · lecture seule
            </p>
          ) : (
            <>
              <ShimmerButton
                size="sm"
                onClick={() => delegateReply(mail)}
                shimmerDuration={4}
                className="h-8 rounded-lg px-3 text-[12px]"
              >
                <CornerUpLeft className="size-3.5" />
                Répondre
              </ShimmerButton>
              {canReplyAll(mail, snapshot?.accountEmail) ? (
                <DButton variant="ghost" size="sm" onClick={() => delegateReply(mail, undefined, true)}>
                  <ReplyAll className="size-3.5" />
                  Répondre à tous
                </DButton>
              ) : null}
              <DButton variant="ghost" size="sm" onClick={() => delegateForward(mail)}>
                <CornerUpRight className="size-3.5" />
                Transférer
              </DButton>
              <DButton variant="ghost" size="sm" onClick={() => selectionAi.openPrompt()}>
                <Sparkles className="size-3.5" />
                Prompt IA
              </DButton>
              {selectionAi.planningEnabled ? (
                <DButton variant="ghost" size="sm" onClick={() => openNewTask(taskDraftFromMail(mail))}>
                  <ListTodo className="size-3.5" />
                  Planifier
                </DButton>
              ) : null}
              {selectionAi.calendarEnabled ? (
                <DButton variant="ghost" size="sm" onClick={() => openNewEvent(eventDraftFromMail(mail))}>
                  <CalendarPlus className="size-3.5" />
                  + Agenda
                </DButton>
              ) : null}
            </>
          )}
        </div>

        {selectionAi.busyLabel && !selectionAi.promptOpen ? (
          <SelectionAiBusyBanner label={selectionAi.busyLabel} onCancel={selectionAi.cancel} />
        ) : null}

        {selectionAi.promptOpen ? (
          <SelectionPromptBar
            excerpt={selectionAi.promptExcerpt}
            busy={Boolean(selectionAi.busyLabel)}
            error={selectionAi.error}
            onSubmit={selectionAi.runPrompt}
            onCancel={selectionAi.cancel}
            onClose={selectionAi.closePrompt}
          />
        ) : null}

        {selectionAi.plan ? (
          <AiActionPlanPanel
            plan={selectionAi.plan}
            appliedIds={selectionAi.appliedIds}
            onApply={selectionAi.applyAction}
            onDismissAction={selectionAi.dismissAction}
            onClose={selectionAi.closePlan}
          />
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-reader-canvas px-6 py-5">
        <article className="overflow-hidden rounded-[18px] border border-line bg-surface shadow-[0_1px_2px_rgba(27,21,35,0.04),0_8px_22px_-16px_rgba(27,21,35,0.14)]">
          <div className="px-5 py-4">
            <div className="flex items-center gap-3">
              <Avatar
                name={mail.folder === "sent" ? "Moi" : mail.name}
                tone={mail.tone}
                size={40}
                rounded="rounded-full"
              />
              <div className="min-w-0 flex-1 leading-tight">
                <div className="flex items-center gap-2">
                  <p className="truncate text-[14px] font-extrabold text-ink">
                    {mail.folder === "sent" ? "Moi" : mail.name}
                  </p>
                  {snapshot?.accountLabel ? <Badge tone="accent">{snapshot.accountLabel}</Badge> : null}
                </div>
                <p className="mt-0.5 truncate text-[12.5px] font-medium text-ink-muted">
                  {mail.folder === "sent"
                    ? (mail.date ?? mail.time)
                    : `${mail.email} · ${mail.date ?? mail.time}`}
                </p>
              </div>
            </div>

            <MailRecipients mail={mail} className="mt-2" />
            <MessageTags source={mail.source} zimbra={Boolean(snapshot?.accountZimbra)} />

            {mail.pgp !== "none" ? (
              <div className="mt-3.5 flex items-center gap-2.5 rounded-[14px] border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-emerald-700 dark:text-emerald-300">
                {mail.pgp === "encrypted" ? (
                  <Lock className="size-4 shrink-0" strokeWidth={2.6} />
                ) : (
                  <ShieldCheck className="size-4 shrink-0" strokeWidth={2.6} />
                )}
                <p className="text-[12.5px] font-semibold">
                  {mail.pgp === "encrypted" ? "Chiffré de bout en bout" : "Signature vérifiée"}
                </p>
              </div>
            ) : null}
          </div>

          {mail.attachments?.length ? (
            <div className="flex flex-wrap gap-2 border-t border-line bg-surface-2/55 px-5 py-3">
              {mail.attachments.map((file, index) => {
                const busy = downloading === `${mail.id}:${file.name}`;
                return (
                  <div key={`${file.name}-${index}`} className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runOpenAttachment(mail, file)}
                      className="flex items-center gap-2 rounded-[12px] border border-line bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-soft transition-colors hover:border-accent-ring disabled:opacity-60"
                    >
                      <Paperclip className="size-3.5 shrink-0 text-ink-muted" />
                      <span>{file.name}</span>
                      <span className="text-[11px] text-ink-muted">{file.size}</span>
                      {busy ? (
                        <Loader2 className="size-3.5 animate-spin text-ink-muted" />
                      ) : (
                        <ExternalLink className="size-3.5 text-ink-muted" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runDownloadAttachment(mail, file)}
                      aria-label={`Télécharger ${file.name}`}
                      className="focus-ring grid size-8 place-items-center rounded-[10px] border border-line bg-surface text-ink-muted transition-colors hover:border-accent-ring hover:text-ink disabled:opacity-60"
                    >
                      <Download className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="border-t border-line bg-surface px-5 py-5">
            {mail.source ? (
              <InvitationBanner
                accountId={mail.source.accountId}
                folderPath={mail.source.folderPath}
                uid={mail.source.uid}
                attachments={mail.attachments}
                selfEmail={snapshot?.accountEmail}
                readOnly={readOnly}
              />
            ) : null}

            {bodyLoading ? (
              <MailBodyLoading className="max-w-[80ch] text-[14.5px] leading-[1.78]" />
            ) : (
              <MailBody
                className="w-full text-[14.5px] leading-[1.78]"
                html={mail.html}
                paragraphs={mail.body}
                source={mail.source}
                senderEmail={mail.email}
                encrypted={mail.pgp === "encrypted"}
                onSelectionContextMenu={selectionAi.setSelectionMenu}
              />
            )}
          </div>
        </article>

        {otherMessages.length > 0 ? (
          <section className="mt-8 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              className="focus-ring flex items-center gap-1.5 text-[12px] font-bold text-ink-muted hover:text-ink"
            >
              {historyOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
              {otherMessages.length} autre{otherMessages.length > 1 ? "s" : ""} message
              {otherMessages.length > 1 ? "s" : ""} dans la conversation
            </button>
            {historyOpen ? (
              <div className="mt-3 space-y-3">
                {otherMessages.map((entry) => (
                  <article key={entry.id} className="rounded-2xl border border-line bg-surface p-4">
                    <p className="text-[12.5px] font-bold text-ink">
                      {entry.name} · <span className="font-medium text-ink-muted">{entry.date ?? entry.time}</span>
                    </p>
                    <MailBody
                      className="mt-3 text-[13.5px] leading-[1.68]"
                      html={entry.html}
                      paragraphs={entry.body}
                      source={entry.source}
                      senderEmail={entry.email}
                      encrypted={entry.pgp === "encrypted"}
                      onSelectionContextMenu={selectionAi.setSelectionMenu}
                    />
                  </article>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>

      {selectionAi.selectionMenu ? (
        <SelectionContextMenu
          selection={selectionAi.selectionMenu}
          readOnly={readOnly}
          calendarEnabled={selectionAi.calendarEnabled}
          planningEnabled={selectionAi.planningEnabled}
          onCopy={selectionAi.copySelection}
          onAddCalendar={selectionAi.runCalendar}
          onAddTask={selectionAi.runTask}
          onOpenPrompt={selectionAi.openPrompt}
          onClose={() => selectionAi.setSelectionMenu(null)}
        />
      ) : null}

      <NewTaskDialog
        open={newTaskOpen}
        draft={pendingTaskDraft}
        onClose={() => {
          setNewTaskOpen(false);
          setPendingTaskDraft(undefined);
        }}
      />
      <NewEventDialog
        open={newEventOpen}
        event={null}
        draft={pendingEventDraft}
        onClose={() => {
          setNewEventOpen(false);
          setPendingEventDraft(undefined);
        }}
      />
      <Notice notice={notices[0] ?? null} onClose={dismissNotice} />
    </div>
  );
}
