import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposeDraft, DraftAttachment } from "@/lib/draft";
import {
  MAX_ATTACHMENT_BYTES,
  attachmentsSize,
  base64Size,
  baseDraft,
  emptyDraft,
  firstRecipient,
  formatBytes,
  mimeOf,
  persistedDraft,
  readBase64,
  retargetDraft,
} from "@/lib/draft";
import {
  clearForwardAttachmentCache,
  extractForwardAttachments,
  loadForwardAttachment,
  mergeForwardAttachments,
} from "@/lib/forward-attachments";
import { buildQuotedHtml, htmlToText, splitQuotedBody, textToHtml } from "@/lib/rich-text";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import type { Mail, MailSource } from "@/lib/mail";
import { poolMap } from "@/lib/utils";
import { activeSignature, resolvePgp, usePrefs, type Prefs } from "@/lib/prefs";
import { mailApi, errorText } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { accountDecrypts, messageToMail, sendInputOf, threadMails } from "@/lib/mail-backend";
import {
  isComposeWindow,
  loadPersistedCompose,
  openComposeBus,
  persistCompose,
} from "@/lib/compose-bus";
import type { ComposeBus, ComposeState } from "@/lib/compose-bus";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

type Options = Pick<MailStoreValue, "mode" | "account" | "accounts" | "accountById" | "mails" | "folderRecords"> & {
  pgpPrefs: Pick<Prefs, "pgpEncrypt" | "pgpSign" | "pgpAccounts">;
  fullThread: Mail[] | null;
  setMails: React.Dispatch<React.SetStateAction<Mail[]>>;
  setRevision: React.Dispatch<React.SetStateAction<number>>;
  notify: Notify;
  readOnlyBlocked: () => boolean;
};

export function useMailCompose({
  mode, account, accounts, accountById, pgpPrefs, mails, fullThread, folderRecords, setMails,
  setRevision, notify, readOnlyBlocked,
}: Options) {
  const prefs = usePrefs();
  const [composeOpen, setComposeOpen] = useState(false);
  const [persistedCompose] = useState(loadPersistedCompose);
  const [composeDraft, setComposeDraftState] = useState<ComposeDraft | null>(
    persistedCompose?.draft ?? null,
  );
  const [composeTitle, setComposeTitle] = useState(persistedCompose?.title ?? "Nouveau message");
  const [composeDetached, setComposeDetached] = useState(false);
  const [composeSending, setComposeSending] = useState(false);
  const [composeSendError, setComposeSendError] = useState<string | null>(null);
  const [composeForwardLoadingIds, setComposeForwardLoadingIds] = useState<string[]>([]);
  const [composeForwardScanning, setComposeForwardScanning] = useState(false);
  const forwardRunRef = useRef(0);
  const dismissedForwardIdsRef = useRef(new Set<string>());
  const [draftSource, setDraftSource] = useState<MailSource | null>(
    persistedCompose?.draftSource ?? null,
  );
  const resumedDraftId = useRef<string | null>(null);

  const composeBus = useRef<ComposeBus | null>(null);
  const composeStateRef = useRef<ComposeState>({ draft: null, title: "Nouveau message", detached: false });
  const lastPostedCompose = useRef("");
  const sendDraftRef = useRef<(draft: ComposeDraft) => void>(() => {});
  const composeSendingRef = useRef(false);

  const setComposeDraft = useCallback((value: ComposeDraft | null) => {
    setComposeDraftState((previous) => {
      if (!value) {
        dismissedForwardIdsRef.current.clear();
        return null;
      }
      const prevIds = new Set(
        (previous?.attachments ?? [])
          .map((file) => file.sourceId)
          .filter((id): id is string => Boolean(id)),
      );
      const nextIds = new Set(
        (value.attachments ?? [])
          .map((file) => file.sourceId)
          .filter((id): id is string => Boolean(id)),
      );
      for (const id of prevIds) {
        if (!nextIds.has(id)) dismissedForwardIdsRef.current.add(id);
      }
      for (const id of nextIds) {
        dismissedForwardIdsRef.current.delete(id);
      }
      return value;
    });
    setComposeSendError(null);
  }, []);

  const resetForwardState = useCallback(() => {
    forwardRunRef.current += 1;
    dismissedForwardIdsRef.current.clear();
    clearForwardAttachmentCache();
    setComposeForwardLoadingIds([]);
    setComposeForwardScanning(false);
  }, []);

  const cancelForwardAttachment = useCallback((sourceId: string) => {
    dismissedForwardIdsRef.current.add(sourceId);
    setComposeForwardLoadingIds((current) => current.filter((id) => id !== sourceId));
  }, []);

  /** Reprise remplacée ou abandonnée : plus rien à supprimer côté serveur. */
  const resetDraftSource = useCallback(() => {
    resumedDraftId.current = null;
    setDraftSource(null);
  }, []);

  /** Supprime l'ancien brouillon serveur uniquement après réenregistrement ou envoi. */
  const forgetDraftSource = useCallback(
    (source: MailSource | null) => {
      const demoId = resumedDraftId.current;
      resumedDraftId.current = null;
      setDraftSource(null);
      if (demoId) setMails((current) => current.filter((entry) => entry.id !== demoId));
      if (!source) return;
      if (!source.uidValidity) {
        notify("Ancien brouillon conservé : l’identité du dossier n’est pas connue.");
        return;
      }
      mailApi
        .deleteMessage(source.accountId, { folder_path: source.folderPath, uidvalidity: source.uidValidity, uid: source.uid })
        .catch((error: unknown) => notify(`Ancien brouillon conservé · ${errorText(error)}`));
    },
    [notify, setMails],
  );

  const minimizeCompose = useCallback(() => setComposeOpen(false), []);

  const closeCompose = useCallback(() => {
    setComposeOpen(false);
    setComposeDraft(null);
    resetDraftSource();
    resetForwardState();
  }, [resetDraftSource, resetForwardState, setComposeDraft]);

  /** Reprise d'un brouillon : signature déjà présente (`includeSignature: false`). */
  const resumeDraft = useCallback(
    (mail: Mail) => {
      if (readOnlyBlocked()) return;
      const open = (draft: ComposeDraft, source: MailSource | null) => {
        resetForwardState();
        resumedDraftId.current = source ? null : mail.id;
        setDraftSource(source);
        setComposeDraft(draft);
        setComposeTitle("Brouillon");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
        notify("Brouillon repris");
      };

      const start = () => {
        const source = mode === "api" ? mail.source : undefined;
        if (!source) {
          const pgp = resolvePgp(pgpPrefs, mail.account);
          const attachments = (mail.attachments ?? []).flatMap((file) =>
            file.data
              ? [
                  {
                    filename: file.name,
                    mime: file.mime || mimeOf(file.name),
                    data_base64: file.data,
                    size: base64Size(file.data),
                  },
                ]
              : [],
          );
          open(
            {
              ...baseDraft(mail.account, pgp.encrypt, pgp.sign, mail.threadId),
              to: mail.to ?? "",
              subject: mail.subject === "(sans objet)" ? "" : mail.subject,
              body: mail.body.join("\n"),
              includeSignature: false,
              attachments: attachments.length ? attachments : undefined,
            },
            null,
          );
          return;
        }

        void (async () => {
          try {
            const message = await mailApi.message(source.accountId, source.folderPath, source.uid);
            if (message.uidvalidity !== source.uidValidity) {
              notify("Le dossier a changé. Actualise-le avant de reprendre ce brouillon.");
              return;
            }
            const pgp = resolvePgp(pgpPrefs, source.accountId);
            const full = message.body_html ?? textToHtml(message.body_text ?? "");
            const { body, quoted } = splitQuotedBody(full);
            const attachments: DraftAttachment[] = [];
            for (const [index, file] of message.attachments.entries()) {
              if (file.inline) continue;
              if (file.size > MAX_ATTACHMENT_BYTES) {
                notify(
                  `« ${file.filename} » non reprise · ${formatBytes(MAX_ATTACHMENT_BYTES)} maximum par fichier.`,
                );
                continue;
              }
              try {
                const blob = await mailApi.attachment(
                  source.accountId,
                  source.folderPath,
                  source.uid,
                  index,
                );
                attachments.push({
                  filename: file.filename,
                  mime: file.mime || mimeOf(file.filename),
                  data_base64: await readBase64(blob),
                  size: file.size,
                });
              } catch (error) {
                notify(`« ${file.filename} » non reprise · ${errorText(error)}`);
              }
            }
            open(
              {
                ...baseDraft(source.accountId, pgp.encrypt, pgp.sign, message.thread_id),
                to: message.to.map((address) => address.email).join(", "),
                cc: message.cc.map((address) => address.email).join(", "),
                subject: message.subject === "(sans objet)" ? "" : message.subject,
                body,
                ...(quoted ? { quoted } : {}),
                includeSignature: false,
                attachments: attachments.length ? attachments : undefined,
                inReplyTo: message.in_reply_to ?? undefined,
                references: message.references,
              },
              source,
            );
          } catch (error) {
            notify(`Brouillon non repris · ${errorText(error)}`);
          }
        })();
      };

      if (composeDraft && !emptyDraft(composeDraft)) {
        notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: start });
        return;
      }
      start();
    },
    [composeDetached, composeDraft, mode, notify, pgpPrefs, readOnlyBlocked],
  );

  const saveToDrafts = useCallback(
    async (draft: ComposeDraft): Promise<boolean> => {
      if (readOnlyBlocked()) return false;
      const source = draftSource;
      if (mode !== "api") {
        forgetDraftSource(null);
        notify("Brouillon enregistré (démo)");
        return true;
      }
      try {
        await mailApi.saveDraft(draft.account, sendInputOf(draft));
        if (source) forgetDraftSource(source);
        notify("Brouillon enregistré");
        setRevision((value) => value + 1);
        return true;
      } catch (error) {
        notify(`Brouillon non enregistré · ${errorText(error)}`);
        return false;
      }
    },
    [draftSource, forgetDraftSource, mode, notify, readOnlyBlocked, setRevision],
  );

  const detachCompose = useCallback(() => {
    setComposeDetached(true);
    setComposeOpen(false);
  }, []);

  const dockCompose = useCallback(() => {
    setComposeDetached(false);
    setComposeOpen(true);
  }, []);

  const detachClosed = useCallback(() => setComposeDetached(false), []);

  useEffect(() => {
    if (isComposeWindow()) return;
    const bus = openComposeBus((message) => {
      switch (message.kind) {
        case "hello":
          composeBus.current?.post({ kind: "state", state: composeStateRef.current });
          break;
        case "edit":
          if (!composeStateRef.current.draft) break;
          setComposeDraft(message.draft);
          if (message.title) setComposeTitle(message.title);
          break;
        case "send":
          if (composeStateRef.current.draft) sendDraftRef.current(message.draft);
          else composeBus.current?.post({ kind: "send-failed", message: "Brouillon absent de la fenêtre principale" });
          break;
        case "closed":
          setComposeDetached(false);
          if (message.discard) {
            setComposeOpen(false);
            setComposeDraft(null);
            setDraftSource(null);
          }
          break;
        case "dock":
          setComposeDetached(false);
          setComposeOpen(true);
          break;
      }
    });
    composeBus.current = bus;
    return () => {
      bus?.close();
      composeBus.current = null;
    };
  }, []);

  useEffect(() => {
    if (isComposeWindow()) return;
    const state: ComposeState = {
      draft: composeDraft,
      title: composeTitle,
      detached: composeDetached,
      draftSource,
    };
    composeStateRef.current = state;
    persistCompose(
      composeDraft ? persistedDraft(composeDraft) : null,
      composeTitle,
      composeDraft ? draftSource : null,
    );
    const json = JSON.stringify(state);
    if (json !== lastPostedCompose.current) {
      lastPostedCompose.current = json;
      composeBus.current?.post({ kind: "state", state });
    }
  }, [composeDraft, composeTitle, composeDetached, draftSource]);

  const blankDraft = useCallback(() => {
    const sender = account === ALL_ACCOUNTS || !account ? accounts[0]?.id ?? "" : account;
    const pgp = resolvePgp(pgpPrefs, sender);
    return baseDraft(sender, pgp.encrypt, pgp.sign);
  }, [account, accounts, pgpPrefs]);

  const startBlankDraft = useCallback(() => {
    if (readOnlyBlocked()) return;
    resetForwardState();
    setComposeDraft(blankDraft());
    setComposeTitle("Nouveau message");
    setComposeOpen(true);
    resetDraftSource();
  }, [blankDraft, readOnlyBlocked, resetDraftSource, resetForwardState, setComposeDraft]);

  const openComposer = useCallback(() => {
    if (readOnlyBlocked()) return;
    if (composeDetached) {
      composeBus.current?.post({ kind: "focus" });
      if (!composeDraft || emptyDraft(composeDraft)) startBlankDraft();
      return;
    }
    if (composeOpen) return;
    if (composeDraft && !emptyDraft(composeDraft)) {
      notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: startBlankDraft });
      return;
    }
    startBlankDraft();
  }, [composeDetached, composeDraft, composeOpen, notify, readOnlyBlocked, startBlankDraft]);

  const resumeCompose = useCallback(() => {
    if (readOnlyBlocked()) return;
    setComposeOpen(true);
  }, [readOnlyBlocked]);

  const replyTo = useCallback(
    (mail: Mail, all = false, body?: string) => {
      if (readOnlyBlocked()) return;
      const start = () => {
        resetDraftSource();
        resetForwardState();
        const pgp = resolvePgp(pgpPrefs, mail.account);
        setComposeDraft({
          ...retargetDraft(
            baseDraft(mail.account, pgp.encrypt, pgp.sign),
            mail,
            all,
            accountById(mail.account)?.email,
          ),
          body: body ? textToHtml(body) : "",
        });
        setComposeTitle(all ? "Répondre à tous" : "Répondre");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
      };
      if (composeDraft && !emptyDraft(composeDraft)) {
        notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: start });
        return;
      }
      start();
    },
    [accountById, composeDetached, composeDraft, notify, pgpPrefs, readOnlyBlocked, resetDraftSource],
  );

  /** Change la cible de réponse d'un brouillon en conservant corps, PJ et compte. */
  const setReplyTarget = useCallback(
    (mail: Mail, all = false) => {
      if (readOnlyBlocked()) return;
      const current = composeDraft;
      if (!current) {
        replyTo(mail, all);
        return;
      }
      const account = current.account || mail.account;
      setComposeDraft(retargetDraft(current, mail, all, accountById(account)?.email));
      setComposeTitle(all ? "Répondre à tous" : "Répondre");
      setComposeOpen(true);
      if (composeDetached) composeBus.current?.post({ kind: "focus" });
    },
    [accountById, composeDetached, composeDraft, readOnlyBlocked, replyTo],
  );

  /** Réponse pré-remplie par l'IA : sauvegarde d'abord un éventuel brouillon non vide. */
  const openReplyWithBody = useCallback(
    (mail: Mail, body: string, all = false) => {
      if (readOnlyBlocked()) return;
      const start = () => {
        resetDraftSource();
        resetForwardState();
        const pgp = resolvePgp(pgpPrefs, mail.account);
        setComposeDraft({
          ...retargetDraft(
            baseDraft(mail.account, pgp.encrypt, pgp.sign),
            mail,
            all,
            accountById(mail.account)?.email,
          ),
          body: body ? textToHtml(body) : "",
        });
        setComposeTitle(all ? "Répondre à tous" : "Répondre");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
      };

      if (!composeDraft || emptyDraft(composeDraft)) {
        start();
        return;
      }

      const previous = composeDraft;
      const previousSource = draftSource;
      if (mode !== "api") {
        forgetDraftSource(null);
        start();
        notify("Brouillon précédent enregistré dans Brouillons (démo)");
        return;
      }

      const targetAccount = previous.account || accounts[0]?.id || mail.account;
      void (async () => {
        try {
          await mailApi.saveDraft(targetAccount, sendInputOf(previous));
          if (previousSource) forgetDraftSource(previousSource);
          setRevision((value) => value + 1);
          start();
          notify("Brouillon précédent enregistré dans Brouillons");
        } catch (error) {
          notify(`Brouillon précédent non enregistré · ${errorText(error)}`, {
            label: "Remplacer quand même",
            run: start,
          });
        }
      })();
    },
    [
      accountById,
      accounts,
      composeDetached,
      composeDraft,
      draftSource,
      forgetDraftSource,
      mode,
      notify,
      pgpPrefs,
      readOnlyBlocked,
      resetDraftSource,
      resetForwardState,
      setComposeDraft,
      setRevision,
    ],
  );

  const forwardMail = useCallback(
    (mail: Mail) => {
      if (readOnlyBlocked()) return;
      const buildQuoted = (target: Mail) =>
        buildQuotedHtml(
          "Message transféré",
          textToHtml(
            `De : ${target.name} <${target.email}>\nDate : ${target.date ?? target.time}\nObjet : ${
              target.subject
            }\n\n${target.body.join("\n")}`,
          ),
        );

      const start = () => {
        resetDraftSource();
        resetForwardState();
        const run = forwardRunRef.current;
        const pgp = resolvePgp(pgpPrefs, mail.account);
        const knownThread = mail.threadId
          ? [
              ...(fullThread ?? []),
              ...mails.filter(
                (entry) => entry.account === mail.account && entry.threadId === mail.threadId,
              ),
            ]
          : [];
        const initialCandidates = extractForwardAttachments(mail, knownThread);

        if (mode !== "api" || !mail.source) {
          const initialAttachments: DraftAttachment[] = [];
          let totalBytes = 0;
          for (const item of initialCandidates) {
            if (!item.fromTarget) continue;
            if (item.size > MAX_ATTACHMENT_BYTES || totalBytes + item.size > MAX_ATTACHMENT_BYTES) {
              notify(`« ${item.filename} » non jointe · ${formatBytes(MAX_ATTACHMENT_BYTES)} maximum.`);
              continue;
            }
            initialAttachments.push({
              filename: item.filename,
              mime: item.mime,
              data_base64: item.data_base64 ?? "",
              size: item.size,
              sourceId: item.id,
            });
            totalBytes += item.size;
          }
          setComposeDraft({
            ...baseDraft(mail.account, pgp.encrypt, pgp.sign),
            subject: /^tr\s*:/i.test(mail.subject.trim()) ? mail.subject : `Tr: ${mail.subject}`,
            body: "",
            quoted: buildQuoted(mail),
            ...(initialAttachments.length ? { attachments: initialAttachments } : {}),
            ...(initialCandidates.length ? { forwardAttachments: initialCandidates } : {}),
          });
          setComposeTitle("Transférer");
          setComposeOpen(true);
          if (composeDetached) composeBus.current?.post({ kind: "focus" });
          return;
        }

        const initialTargetIds = initialCandidates
          .filter((item) => item.fromTarget)
          .map((item) => item.id);
        setComposeDraft({
          ...baseDraft(mail.account, pgp.encrypt, pgp.sign),
          subject: /^tr\s*:/i.test(mail.subject.trim()) ? mail.subject : `Tr: ${mail.subject}`,
          body: "",
          quoted: buildQuoted(mail),
          ...(initialCandidates.length ? { forwardAttachments: initialCandidates } : {}),
        });
        setComposeTitle("Transférer");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
        if (initialTargetIds.length) setComposeForwardLoadingIds(initialTargetIds);
        setComposeForwardScanning(true);

        const source = mail.source;
        void (async () => {
          try {
            let resolvedTarget = mail;
            if (
              !mail.bodyFetched &&
              !(mail.pgp === "encrypted" && !accountDecrypts(mail.account))
            ) {
              try {
                const fetched = await mailApi.message(
                  source.accountId,
                  source.folderPath,
                  source.uid,
                );
                if (forwardRunRef.current !== run) return;
                resolvedTarget = messageToMail(fetched, folderRecords);
                if (mail.body.length === 0 && resolvedTarget.body.length > 0) {
                  const refreshedQuoted = buildQuoted(resolvedTarget);
                  setComposeDraftState((current) =>
                    current ? { ...current, quoted: refreshedQuoted } : current,
                  );
                }
              } catch {
                // Corps indisponible : on continue avec les métadonnées déjà chargées.
              }
            }

            const targetCandidates = extractForwardAttachments(resolvedTarget, knownThread);
            if (forwardRunRef.current !== run) return;
            if (targetCandidates.length > 0) {
              setComposeDraftState((current) =>
                current
                  ? {
                      ...current,
                      forwardAttachments: mergeForwardAttachments(
                        current.forwardAttachments,
                        targetCandidates,
                      ),
                    }
                  : current,
              );
            }

            const toAutoAttach = targetCandidates.filter(
              (item) => item.fromTarget && !dismissedForwardIdsRef.current.has(item.id),
            );
            setComposeForwardLoadingIds(toAutoAttach.map((item) => item.id));

            for (const item of toAutoAttach) {
              if (forwardRunRef.current !== run) return;
              if (dismissedForwardIdsRef.current.has(item.id)) {
                setComposeForwardLoadingIds((current) => current.filter((id) => id !== item.id));
                continue;
              }
              try {
                const loaded = await loadForwardAttachment(item);
                if (forwardRunRef.current !== run) return;
                if (dismissedForwardIdsRef.current.has(item.id)) continue;
                let exceeded = false;
                setComposeDraftState((current) => {
                  if (!current) return current;
                  const existing = current.attachments ?? [];
                  if (existing.some((file) => file.sourceId === item.id)) return current;
                  if (attachmentsSize(existing) + loaded.size > MAX_ATTACHMENT_BYTES) {
                    exceeded = true;
                    return current;
                  }
                  return { ...current, attachments: [...existing, loaded] };
                });
                if (exceeded) {
                  notify(
                    `« ${item.filename} » non jointe · ${formatBytes(MAX_ATTACHMENT_BYTES)} au total maximum.`,
                  );
                }
              } catch (error) {
                if (forwardRunRef.current !== run) return;
                notify(`« ${item.filename} » non jointe · ${errorText(error)}`);
              } finally {
                if (forwardRunRef.current === run) {
                  setComposeForwardLoadingIds((current) => current.filter((id) => id !== item.id));
                }
              }
            }

            if (resolvedTarget.source && resolvedTarget.threadId) {
              let threadMessages = knownThread;
              try {
                threadMessages = await threadMails(
                  resolvedTarget.source.accountId,
                  resolvedTarget.threadId,
                  folderRecords,
                );
              } catch {
                // Repli sur les messages déjà chargés en mémoire.
              }
              if (forwardRunRef.current !== run) return;

              const unfetchedPrevious = threadMessages
                .filter((entry) => {
                  if (!entry.source || entry.bodyFetched) return false;
                  if (entry.id === resolvedTarget.id) return false;
                  if (entry.folder === "drafts") return false;
                  if (entry.pgp === "encrypted" && !accountDecrypts(entry.account)) return false;
                  if (
                    resolvedTarget.timestamp !== undefined &&
                    entry.timestamp !== undefined &&
                    entry.timestamp > resolvedTarget.timestamp
                  ) {
                    return false;
                  }
                  return true;
                })
                .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
                .slice(0, 10);

              if (unfetchedPrevious.length > 0) {
                const fetched = await poolMap(unfetchedPrevious, 2, async (entry) => {
                  try {
                    const full = await mailApi.message(
                      entry.source!.accountId,
                      entry.source!.folderPath,
                      entry.source!.uid,
                    );
                    return messageToMail(full, folderRecords);
                  } catch {
                    return entry;
                  }
                });
                if (forwardRunRef.current !== run) return;
                const byId = new Map(fetched.map((entry) => [entry.id, entry]));
                threadMessages = threadMessages.map((entry) => byId.get(entry.id) ?? entry);
              }

              const allCandidates = extractForwardAttachments(resolvedTarget, threadMessages);
              if (forwardRunRef.current !== run) return;
              if (allCandidates.length > 0) {
                setComposeDraftState((current) =>
                  current
                    ? {
                        ...current,
                        forwardAttachments: mergeForwardAttachments(
                          current.forwardAttachments,
                          allCandidates,
                        ),
                      }
                    : current,
                );
              }
            }
          } finally {
            if (forwardRunRef.current === run) {
              setComposeForwardScanning(false);
              setComposeForwardLoadingIds([]);
            }
          }
        })();
      };
      if (composeDraft && !emptyDraft(composeDraft)) {
        notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: start });
        return;
      }
      start();
    },
    [
      composeDetached,
      composeDraft,
      folderRecords,
      fullThread,
      mails,
      mode,
      notify,
      pgpPrefs,
      readOnlyBlocked,
      resetDraftSource,
      resetForwardState,
      setComposeDraft,
    ],
  );

  const sendDraft = useCallback(
    (draft: ComposeDraft) => {
      if (readOnlyBlocked() || composeSendingRef.current) return;
      const source = draftSource;
      if (mode === "api") {
        composeSendingRef.current = true;
        setComposeSending(true);
        setComposeSendError(null);
        mailApi
          .send(draft.account, sendInputOf(draft, activeSignature(prefs.signatures, draft.account)))
          .then(() => {
            composeSendingRef.current = false;
            setComposeSending(false);
            setComposeOpen(false);
            setComposeDraft(null);
            resetForwardState();
            if (source) forgetDraftSource(source);
            haptic("success");
            notify("Message envoyé");
            setRevision((value) => value + 1);
            composeBus.current?.post({ kind: "sent" });
          })
          .catch((error: unknown) => {
            const message = `Envoi impossible · ${errorText(error)}`;
            composeSendingRef.current = false;
            setComposeSending(false);
            setComposeSendError(message);
            haptic("error");
            notify(message);
            composeBus.current?.post({ kind: "send-failed", message });
          });
        return;
      }

      const sender = accounts.find((entry) => entry.id === draft.account) ?? accounts[0];
      if (!sender) return;
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const body = htmlToText(draft.body).split("\n").filter((line) => line.trim() !== "");
      const preview = body.find((line) => line.trim() !== "---" && !line.startsWith(">")) ?? "";
      const mail: Mail = {
        id: `sent-${now.getTime()}`,
        account: sender.id,
        folder: "sent",
        threadId: draft.threadId,
        name: sender.label,
        email: sender.email,
        subject: draft.subject.trim() || "(sans objet)",
        to: firstRecipient([draft.to, draft.cc, draft.cci].filter(Boolean).join(",")) || undefined,
        preview,
        body,
        time,
        date: `${new Intl.DateTimeFormat("fr-FR", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        }).format(now)} · ${time}`,
        unread: false,
        starred: false,
        pgp: draft.pgpEncrypt ? "encrypted" : draft.pgpSign ? "signed" : "none",
        attachments: draft.attachments?.map((file) => ({
          name: file.filename,
          size: formatBytes(file.size),
          mime: file.mime,
        })),
        tone: sender.tone,
      };
      setMails((current) => [mail, ...current]);
      setComposeOpen(false);
      setComposeDraft(null);
      resetForwardState();
      forgetDraftSource(null);
      haptic("success");
      notify("Message envoyé");
      composeBus.current?.post({ kind: "sent" });
    },
    [
      accounts,
      draftSource,
      forgetDraftSource,
      mode,
      notify,
      prefs.signatures,
      readOnlyBlocked,
      setComposeDraft,
      setMails,
      setRevision,
    ],
  );
  sendDraftRef.current = sendDraft;

  return {
    setComposeDraft, composeOpen, composeDraft, composeTitle, composeDetached,
    composeSending, composeSendError, composeForwardLoadingIds, composeForwardScanning,
    cancelForwardAttachment, draftSource, setComposeTitle, startBlankDraft, resumeDraft,
    openComposer, resumeCompose, minimizeCompose, closeCompose, detachCompose, dockCompose,
    detachClosed, replyTo, setReplyTarget, forwardMail, openReplyWithBody, sendDraft, saveToDrafts,
  };
}
