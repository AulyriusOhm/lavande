import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { mailApi } from "@/lib/api";
import { columnLabelFor, visibleKanbanStates } from "@/lib/kanban";
import { llmReady } from "@/lib/llm";
import type { Mail } from "@/lib/mail";
import { PlanningContext } from "@/lib/planning-store";
import { usePrefs } from "@/lib/prefs";
import { MailStoreContext } from "@/lib/store";
import {
  detectAllTaskReplyUpdates,
  findTaskForMail,
  suggestTaskReplyWithLlm,
  taskReplyHintKey,
  type TaskReplyLlmHint,
} from "@/lib/task-reply-updates";
import { sortTasks, type Task, type TaskState } from "@/lib/tasks";
import type { Thread } from "@/lib/threads";

function parseMailId(mailId: string): { accountId: string; folderPath: string; uid: number } | null {
  const first = mailId.indexOf(":");
  const last = mailId.lastIndexOf(":");
  if (first <= 0 || last <= first) return null;
  const accountId = mailId.slice(0, first);
  const folderPath = mailId.slice(first + 1, last);
  const uid = Number.parseInt(mailId.slice(last + 1), 10);
  if (!accountId || !folderPath || !Number.isFinite(uid)) return null;
  return { accountId, folderPath, uid };
}

/**
 * Hook partagé entre le lecteur de mail (PC/mobile) et la Planification (PC/mobile) :
 * - Combine `receptionMails` + `mails` (+ résolution paresseuse des mails liés hors page)
 * - Détecte instantanément les réponses postérieures aux mails liés aux tâches ouvertes
 * - Enrichit en arrière-plan via LLM (optionnel, 100 % consultatif) le bouton recommandé
 * - Fournit les actions manuelles en 1 clic (avec toast Annuler)
 */
const EMPTY_TASKS: Task[] = [];
const EMPTY_MAILS: Mail[] = [];
const EMPTY_ACCOUNTS: import("@/lib/accounts").Account[] = [];
const NOOP_SET_TASKS: React.Dispatch<React.SetStateAction<Task[]>> = () => {};
const NOOP_NOTIFY = () => {};

export function useTaskReplyUpdates(options?: { enableLlm?: boolean }) {
  const enableLlm = options?.enableLlm ?? true;
  const planning = useContext(PlanningContext);
  const mailStore = useContext(MailStoreContext);
  const tasks = planning?.tasks ?? EMPTY_TASKS;
  const setTasks = planning?.setTasks ?? NOOP_SET_TASKS;
  const mode = mailStore?.mode ?? "demo";
  const accounts = mailStore?.accounts ?? EMPTY_ACCOUNTS;
  const mails = mailStore?.mails ?? EMPTY_MAILS;
  const receptionMails = mailStore?.receptionMails ?? EMPTY_MAILS;
  const notify = mailStore?.notify ?? NOOP_NOTIFY;
  const { kanban, teamContext, llm } = usePrefs();

  const [extraMails, setExtraMails] = useState<Mail[]>([]);
  const [llmHints, setLlmHints] = useState<Map<string, TaskReplyLlmHint>>(() => new Map());
  const fetchedRef = useRef<Set<string>>(new Set());
  const llmRequestedRef = useRef<Set<string>>(new Set());

  const allMails = useMemo(() => {
    const byId = new Map<string, Mail>();
    for (const mail of mails) byId.set(mail.id, mail);
    for (const mail of receptionMails) {
      if (!byId.has(mail.id)) byId.set(mail.id, mail);
    }
    for (const mail of extraMails) {
      if (!byId.has(mail.id)) byId.set(mail.id, mail);
    }
    return Array.from(byId.values());
  }, [mails, receptionMails, extraMails]);

  const mailIndex = useMemo(() => new Map(allMails.map((mail) => [mail.id, mail])), [allMails]);

  // Résolution paresseuse des tâches ouvertes dont le mail lié n'est pas dans la page courante.
  useEffect(() => {
    if (mode !== "api") return;
    const missing = tasks
      .filter((task) => task.state !== "done" && task.mailId && !mailIndex.has(task.mailId))
      .map((task) => task.mailId!)
      .filter((id) => !fetchedRef.current.has(id))
      .slice(0, 8);
    if (missing.length === 0) return;

    let cancelled = false;
    for (const id of missing) fetchedRef.current.add(id);

    void Promise.allSettled(
      missing.map(async (mailId) => {
        const parsed = parseMailId(mailId);
        if (!parsed) return [] as Mail[];
        const msg = await mailApi.message(parsed.accountId, parsed.folderPath, parsed.uid);
        if (!msg.thread_id) return [] as Mail[];
        const thread = await mailApi.thread(parsed.accountId, msg.thread_id);
        return thread.messages.map((entry) => ({
          id: `${entry.account_id}:${entry.folder_path}:${entry.uid}`,
          account: entry.account_id,
          folder: entry.folder_path.toUpperCase() === "INBOX" ? "inbox" : entry.folder_path.toLowerCase().includes("sent") ? "sent" : "other",
          folderName: entry.folder_path,
          threadId: entry.thread_id,
          name: entry.from.name || entry.from.email,
          email: entry.from.email,
          subject: entry.subject,
          preview: entry.preview,
          body: [],
          time: entry.date ? new Date(entry.date).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "",
          timestamp: entry.date ? Date.parse(entry.date) : undefined,
          unread: entry.flags.unread,
          starred: entry.flags.starred,
          answered: entry.flags.answered,
          pgp: entry.pgp,
          tone: 0,
          source: { accountId: entry.account_id, folderPath: entry.folder_path, uid: entry.uid },
        })) as Mail[];
      }),
    ).then((results) => {
      if (cancelled) return;
      const loaded = results.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      );
      if (loaded.length > 0) {
        setExtraMails((current) => {
          const map = new Map(current.map((entry) => [entry.id, entry]));
          for (const entry of loaded) map.set(entry.id, entry);
          return Array.from(map.values());
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [mode, tasks, mailIndex]);

  const visibleStates = useMemo(
    () => visibleKanbanStates(kanban).map((entry) => entry.id),
    [kanban],
  );

  const updatesByTaskId = useMemo(
    () =>
      detectAllTaskReplyUpdates(tasks, allMails, {
        accounts,
        teamContext,
        visibleStates,
        llmHints,
      }),
    [tasks, allMails, accounts, teamContext, visibleStates, llmHints],
  );

  const updatesList = useMemo(() => Array.from(updatesByTaskId.values()), [updatesByTaskId]);

  // Enrichissement IA asynchrone (strictement consultatif : met en avant le bouton recommandé).
  useEffect(() => {
    if (!enableLlm || mode !== "api" || !llmReady(llm) || updatesList.length === 0) return;
    const candidates = updatesList
      .filter((update) => {
        const task = tasks.find((entry) => entry.id === update.taskId);
        if (!task || !update.replyPreview) return false;
        const key = taskReplyHintKey(task.id, update.replyId, task.state);
        return !llmHints.has(key) && !llmRequestedRef.current.has(key);
      })
      .slice(0, 4);
    if (candidates.length === 0) return;

    const controller = new AbortController();
    for (const update of candidates) {
      const task = tasks.find((entry) => entry.id === update.taskId);
      if (!task) continue;
      const key = taskReplyHintKey(task.id, update.replyId, task.state);
      llmRequestedRef.current.add(key);
      void suggestTaskReplyWithLlm(llm, task, update, controller.signal).then((hint) => {
        if (!hint || controller.signal.aborted) return;
        setLlmHints((current) => {
          const next = new Map(current);
          next.set(key, hint);
          return next;
        });
      });
    }

    return () => controller.abort();
  }, [enableLlm, mode, llm, updatesList, tasks, llmHints]);

  const taskForMail = useCallback(
    (mail: Mail | null | undefined, thread?: Pick<Thread, "messages"> | null): Task | null =>
      findTaskForMail(tasks, mail, thread),
    [tasks],
  );

  const applyReplyState = useCallback(
    (task: Task, targetState: TaskState, replyId: string) => {
      const previousState = task.state;
      const previousAck = task.mailReplyAck;
      setTasks((current) =>
        sortTasks(
          current.map((entry) =>
            entry.id === task.id
              ? { ...entry, state: targetState, mailReplyAck: replyId }
              : entry,
          ),
        ),
      );
      notify(`Tâche passée en « ${columnLabelFor(kanban, targetState)} »`, {
        label: "Annuler",
        run: () =>
          setTasks((current) =>
            sortTasks(
              current.map((entry) =>
                entry.id === task.id
                  ? { ...entry, state: previousState, mailReplyAck: previousAck }
                  : entry,
              ),
            ),
          ),
      });
    },
    [kanban, notify, setTasks],
  );

  const applyReplyAssignee = useCallback(
    (task: Task, assignee: string) => {
      const previousAssignee = task.assignee;
      setTasks((current) =>
        current.map((entry) => (entry.id === task.id ? { ...entry, assignee } : entry)),
      );
      notify(`Tâche assignée à ${assignee}`, {
        label: "Annuler",
        run: () =>
          setTasks((current) =>
            current.map((entry) =>
              entry.id === task.id ? { ...entry, assignee: previousAssignee } : entry,
            ),
          ),
      });
    },
    [notify, setTasks],
  );

  const dismissReplyUpdate = useCallback(
    (task: Task, replyId: string) => {
      const previousAck = task.mailReplyAck;
      setTasks((current) =>
        current.map((entry) =>
          entry.id === task.id ? { ...entry, mailReplyAck: replyId } : entry,
        ),
      );
      notify("Proposition ignorée pour cette réponse", {
        label: "Annuler",
        run: () =>
          setTasks((current) =>
            current.map((entry) =>
              entry.id === task.id ? { ...entry, mailReplyAck: previousAck } : entry,
            ),
          ),
      });
    },
    [notify, setTasks],
  );

  return {
    mailIndex,
    updatesByTaskId,
    updatesList,
    taskForMail,
    applyReplyState,
    applyReplyAssignee,
    dismissReplyUpdate,
  };
}
