import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ApiError, mailApi } from "@/lib/api";
import { isPhishing, isPromptInjection } from "@/lib/decision";
import { columnLabelFor, visibleKanbanStates } from "@/lib/kanban";
import { llmReady } from "@/lib/llm";
import type { Mail } from "@/lib/mail";
import { messageToMail, PREVIEW_PENDING, RECEPTION_ROLES, threadToMails, type FolderRecord } from "@/lib/mail-backend";
import { PlanningContext } from "@/lib/planning-store";
import { activeMergedFolder, isFolderHidden, usePrefs } from "@/lib/prefs";
import { MailStoreContext } from "@/lib/store";
import {
  detectAllTaskReplyUpdates,
  findTaskForMail,
  indexTaskMails,
  suggestTaskReplyWithLlm,
  taskReplyHintKey,
  type TaskReplyLlmHint,
} from "@/lib/task-reply-updates";
import { sortTasks, type Task, type TaskState } from "@/lib/tasks";
import type { Thread } from "@/lib/threads";
import { triageDecisionFor } from "@/lib/triage";
import { poolMap } from "@/lib/utils";

function parseMailId(mailId: string): { accountId: string; folderPath: string; uid: number } | null {
  const first = mailId.indexOf(":");
  const last = mailId.lastIndexOf(":");
  if (first <= 0 || last <= first) return null;
  const accountId = mailId.slice(0, first);
  const folderPath = mailId.slice(first + 1, last);
  const uid = Number(mailId.slice(last + 1));
  if (!folderPath || !Number.isSafeInteger(uid) || uid <= 0) return null;
  return { accountId, folderPath, uid };
}

// Courrier et Planification partagent les mêmes dossiers du store. Repartir
// de zéro quand le store recharge les dossiers et leurs rôles.
const REFRESH_MS = 60_000;
const BATCH_SIZE = 8;
const BATCH_PAUSE_MS = 1_000;
type ReplySnapshot = { batchId: symbol; threadId?: string; messages: Mail[] };
type ReplyBatch = {
  id: symbol;
  revision: Mail[];
  expires: number;
  origins: Map<string, Promise<Mail>>;
  threads: Map<string, Promise<Mail[]>>;
};
const batches = new WeakMap<FolderRecord[], ReplyBatch>();

function replyBatch(folders: FolderRecord[], revision: Mail[]): ReplyBatch {
  const current = batches.get(folders);
  if (current && current.expires > Date.now()) return current;
  const batch = {
    id: Symbol(),
    revision,
    expires: Date.now() + REFRESH_MS,
    origins: new Map<string, Promise<Mail>>(),
    threads: new Map<string, Promise<Mail[]>>(),
  };
  batches.set(folders, batch);
  return batch;
}

function sharedRequest<T>(requests: Map<string, Promise<T>>, key: string, fetch: () => Promise<T>) {
  let request = requests.get(key);
  if (!request) {
    // Partager aussi les échecs jusqu'au prochain lot : pas de rafale en panne.
    request = fetch();
    requests.set(key, request);
  }
  return request;
}

type ReplyTarget = {
  id: string;
  accountId: string;
  folderPath: string;
  uid: number;
  threadId?: string;
};

async function loadTarget(
  { id, accountId, folderPath, uid, threadId }: ReplyTarget,
  previous: Mail[] | undefined,
  folders: FolderRecord[],
  batch: ReplyBatch,
  signal: AbortSignal,
): Promise<Mail[]> {
  let origin = previous?.find((mail) => mail.id === id);
  try {
    // Même visible, l'origine peut être seule sur la page du dossier.
    if (!threadId && !origin?.threadId) {
      origin = await sharedRequest(batch.origins, id, async () =>
        messageToMail(await mailApi.messageHeader(accountId, folderPath, uid), folders),
      );
      if (signal.aborted || origin.id !== id) return [];
    }
    const thread = threadId || origin?.threadId;
    if (!thread) return origin ? [origin] : [];
    const messages = await sharedRequest(batch.threads, `${accountId}:${thread}`, async () =>
      threadToMails(await mailApi.thread(accountId, thread), folders),
    );
    return origin && !messages.some((mail) => mail.id === id) ? [...messages, origin] : messages;
  } catch (error) {
    // Un fil disparu doit être résolu à nouveau depuis le mail d'origine.
    if (error instanceof ApiError && error.status === 404) return [];
    return previous ?? (origin ? [origin] : []);
  }
}

const EMPTY_FOLDERS: FolderRecord[] = [];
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
  const opened = mailStore?.openThread?.messages ?? EMPTY_MAILS;
  const folders = mailStore?.folderStructure ?? EMPTY_FOLDERS;
  const mailAccounts = mailStore?.mailAccounts ?? accounts;
  const syncing = mailStore?.syncing;
  const notify = mailStore?.notify ?? NOOP_NOTIFY;
  const { kanban, teamContext, llm, summary, aiTasks, mergedFolders, hiddenFolders, decision } = usePrefs();
  const decisions = mailStore?.decisions;
  const canAnalyze = enableLlm && mode === "api" && !mailStore?.readOnly &&
    summary.enabled && summary.llmConsent && aiTasks.enabled && llmReady(llm);

  const [llmHints, setLlmHints] = useState<Map<string, TaskReplyLlmHint>>(() => new Map());
  const listed = useMemo(
    () => indexTaskMails([...mails, ...receptionMails, ...opened]),
    [mails, receptionMails, opened],
  );
  const targets = useMemo(() => {
    if (mode !== "api") return [];
    const allowed = new Set(mailAccounts.map((account) => account.id));
    const ids = new Set<string>();
    for (const task of tasks) {
      if (task.state !== "done" && task.mailId) ids.add(task.mailId);
    }
    return Array.from(ids).sort().flatMap((id) => {
      const source = parseMailId(id);
      if (!source || !allowed.has(source.accountId)) return [];
      const mail = listed.get(id);
      return [{ id, ...source, threadId: mail?.threadId, answered: mail?.answered }];
    });
  }, [mode, tasks, mailAccounts, listed]);
  const targetKey = JSON.stringify(targets);
  const [snapshots, setSnapshots] = useState(() => new Map<string, ReplySnapshot>());

  // La réception est renouvelée à chaque révision du store, même si la page
  // affichée n'a pas changé. Le résultat du chargement ne doit pas le relancer.
  useEffect(() => {
    if (!targets.length) {
      if (snapshots.size) setSnapshots(new Map());
      return;
    }
    if (syncing) return;
    const controller = new AbortController();
    const { signal } = controller;
    const latest = new Map<string, ReplySnapshot>();
    for (const { id } of targets) {
      const previous = snapshots.get(id);
      if (previous) latest.set(id, previous);
    }
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      const batch = replyBatch(folders, receptionMails);
      // Une révision dans la fenêtre est regroupée, pas perdue : la dernière
      // relance une lecture à l'échéance, sans sondage si la boîte reste calme.
      if (batch.revision !== receptionMails) {
        refresh = setTimeout(load, batch.expires - Date.now());
      }
      // Après une révision en plein chargement, reprendre les lots non publiés.
      const pending = targets.filter(({ id, threadId }) => {
        const known = latest.get(id);
        return known?.batchId !== batch.id || known.threadId !== threadId;
      });
      const run = async (offset: number) => {
        if (signal.aborted || batches.get(folders) !== batch) return;
        const page = pending.slice(offset, offset + BATCH_SIZE);
        const loaded = await poolMap(page, 4, async (target) => {
          if (signal.aborted) return [];
          return loadTarget(target, latest.get(target.id)?.messages, folders, batch, signal);
        });
        if (signal.aborted || batches.get(folders) !== batch) return;
        page.forEach(({ id, threadId }, index) => {
          latest.set(id, { batchId: batch.id, threadId, messages: loaded[index] });
        });
        setSnapshots(new Map(latest));
        if (offset + page.length < pending.length) {
          timer = setTimeout(() => run(offset + page.length), BATCH_PAUSE_MS);
        }
      };
      if (pending.length) void run(0);
    };
    let timer = setTimeout(load, 100);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(refresh);
    };
  }, [targetKey, receptionMails, syncing, folders]);

  const mailIndex = useMemo(() => {
    const extra = new Set(targets.map(({ id }) => snapshots.get(id)?.messages ?? EMPTY_MAILS));
    return indexTaskMails([...listed.values(), ...Array.from(extra).flat()]);
  }, [listed, snapshots, targets]);
  const allMails = useMemo(() => Array.from(mailIndex.values()), [mailIndex]);

  const visibleStates = useMemo(
    () => visibleKanbanStates(kanban).map((entry) => entry.id),
    [kanban],
  );

  // Le titre de la tâche peut provenir de l'origine. Vérifier les deux mails,
  // y compris les dossiers hors page rapportés par le fil complet.
  const allowLlm = useCallback((origin: Mail, reply: Mail) => {
    if (!canAnalyze || aiTasks.excludedAccounts.includes(origin.account)) return false;
    if (!reply.timestamp || reply.timestamp < Date.now() - aiTasks.windowHours * 3_600_000) return false;
    const account = mailAccounts.find((entry) => entry.id === origin.account);
    if (!account) return false;
    const selected = account.aiFolders ?? activeMergedFolder(mergedFolders, account.id)?.folders;
    return [origin, reply].every((mail) => {
      if (mail.account !== account.id || mail.source?.accountId !== account.id) return false;
      const path = mail.source.folderPath;
      const record = folders.find((entry) => entry.accountId === account.id && entry.path === path);
      if (!record || record.role === "drafts" || isFolderHidden(hiddenFolders, account.id, path)) return false;
      if (selected ? !selected.includes(path) : !RECEPTION_ROLES.includes(record.role)) return false;
      const verdict = decisions && triageDecisionFor(mail, decisions);
      return !verdict || (!isPromptInjection(verdict, decision.thresholds) && !isPhishing(verdict, decision.thresholds));
    });
  }, [canAnalyze, aiTasks, mailAccounts, mergedFolders, hiddenFolders, folders, decisions, decision.thresholds]);

  const updatesByTaskId = useMemo(
    () =>
      detectAllTaskReplyUpdates(tasks, allMails, {
        accounts,
        teamContext,
        visibleStates,
        llmHints,
        allowLlm,
      }),
    [tasks, allMails, accounts, teamContext, visibleStates, llmHints, allowLlm],
  );

  const updatesList = useMemo(() => Array.from(updatesByTaskId.values()), [updatesByTaskId]);

  // Enrichissement IA asynchrone (strictement consultatif : met en avant le bouton recommandé).
  const candidates = useMemo(() => {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    return updatesList.flatMap((update) => {
      if (!update.llmAllowed || !update.replyPreview || update.replyPreview === PREVIEW_PENDING) return [];
      const task = byId.get(update.taskId);
      if (!task) return [];
      const key = taskReplyHintKey(task.id, update.replyId, task.state);
      return [{ task, update, key }];
    });
  }, [tasks, updatesList]);
  // Ne pas annuler les autres analyses lorsqu'un premier résultat arrive.
  const candidateKey = JSON.stringify(candidates.map(({ key, update }) => [key, update.replyPreview]));
  useEffect(() => {
    if (!candidates.length) return;
    const controller = new AbortController();
    void poolMap(candidates, 4, async ({ task, update, key }) => {
      if (controller.signal.aborted || llmHints.has(key)) return;
      const hint = await suggestTaskReplyWithLlm(llm, task, update, controller.signal);
      if (hint && !controller.signal.aborted) {
        setLlmHints((current) => new Map(current).set(key, hint));
      }
    });
    return () => controller.abort();
  }, [candidateKey, llm]);

  const taskForMail = useCallback(
    (mail: Mail | null | undefined, thread?: Pick<Thread, "messages"> | null): Task | null =>
      findTaskForMail(tasks, mail, thread, mailIndex),
    [tasks, mailIndex],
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
