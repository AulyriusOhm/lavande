import { useCallback, useEffect, useRef, useState } from "react";
import type { MailSelectionContext } from "@/components/mail-body";
import { errorText } from "@/lib/api";
import type { Mail } from "@/lib/mail";
import { usePrefs } from "@/lib/prefs";
import {
  runSelectionAi,
  type PreparedAction,
  type SelectionAiPlan,
} from "@/lib/selection-actions";
import { useMailStore } from "@/lib/store";
import type { EventDraft, NewTaskDraft } from "@/lib/tasks";
import { teamContextOf, teamPromptBlock } from "@/lib/team";

export function useMailSelectionAi({
  mail,
  readOnly,
  onOpenReply,
  onOpenNewTask,
  onOpenNewEvent,
}: {
  mail: Mail | null;
  readOnly: boolean;
  onOpenReply: (mail: Mail, body: string, replyAll: boolean) => void;
  onOpenNewTask?: (draft: NewTaskDraft) => void;
  onOpenNewEvent?: (draft: EventDraft) => void;
}) {
  const prefs = usePrefs();
  const { events, notify } = useMailStore();

  const [selectionMenu, setSelectionMenu] = useState<MailSelectionContext | null>(null);
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptExcerpt, setPromptExcerpt] = useState<string | undefined>(undefined);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<SelectionAiPlan | null>(null);
  const [appliedIds, setAppliedIds] = useState<Set<string>>(() => new Set());
  const abortRef = useRef<AbortController | null>(null);

  const mailId = mail?.id ?? null;
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSelectionMenu(null);
    setPromptOpen(false);
    setPromptExcerpt(undefined);
    setBusyLabel(null);
    setError(null);
    setPlan(null);
    setAppliedIds(new Set());
  }, [mailId]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusyLabel(null);
  }, []);

  const applyAction = useCallback(
    (action: PreparedAction) => {
      if (!mail || readOnly) return;
      if (action.kind === "reply") {
        onOpenReply(mail, action.body, action.replyAll);
      } else if (action.kind === "task") {
        onOpenNewTask?.(action.draft);
      } else if (action.kind === "calendar") {
        onOpenNewEvent?.(action.draft);
      }
      setAppliedIds((current) => {
        const next = new Set(current);
        next.add(action.id);
        return next;
      });
    },
    [mail, onOpenNewEvent, onOpenNewTask, onOpenReply, readOnly],
  );

  const run = useCallback(
    async (mode: "calendar" | "task" | "prompt", selection?: string, prompt?: string) => {
      if (!mail || readOnly) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setError(null);
      setPlan(null);
      setAppliedIds(new Set());
      setBusyLabel(
        mode === "calendar"
          ? "Préparation du rendez-vous avec l'IA…"
          : mode === "task"
            ? "Préparation de la tâche avec l'IA…"
            : "Préparation des actions avec l'IA…",
      );

      try {
        const teamSection = teamPromptBlock(teamContextOf(prefs, mail.account));
        const result = await runSelectionAi({
          mail,
          selection,
          prompt,
          mode,
          llm: prefs.llm,
          events,
          calendarEnabled: prefs.calendarEnabled && Boolean(onOpenNewEvent),
          planningEnabled: prefs.planningEnabled && Boolean(onOpenNewTask),
          teamSection: teamSection || undefined,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        // Direct si 1 action, récapitulatif si plusieurs (ou note seule).
        if (result.actions.length === 1) {
          setPromptOpen(false);
          setPromptExcerpt(undefined);
          applyAction(result.actions[0]);
          return;
        }
        setPromptOpen(false);
        setPlan(result);
      } catch (failure) {
        if (controller.signal.aborted) return;
        const message = errorText(failure);
        if (mode === "prompt") {
          setError(message);
        } else {
          notify(`Action IA impossible · ${message}`);
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setBusyLabel(null);
        }
      }
    },
    [applyAction, events, mail, notify, onOpenNewEvent, onOpenNewTask, prefs, readOnly],
  );

  const copySelection = useCallback(
    (text: string) => {
      void navigator.clipboard?.writeText(text).then(
        () => notify("Texte copié"),
        () => notify("Copie impossible"),
      );
    },
    [notify],
  );

  const openPrompt = useCallback((excerpt?: string) => {
    setError(null);
    setPromptExcerpt(excerpt?.trim() || undefined);
    setPromptOpen(true);
  }, []);

  const closePrompt = useCallback(() => {
    cancel();
    setError(null);
    setPromptOpen(false);
    setPromptExcerpt(undefined);
  }, [cancel]);

  const dismissAction = useCallback((id: string) => {
    setPlan((current) => {
      if (!current) return null;
      const remaining = current.actions.filter((entry) => entry.id !== id);
      if (remaining.length === 0 && !current.note) return null;
      return { ...current, actions: remaining };
    });
  }, []);

  return {
    selectionMenu,
    setSelectionMenu,
    promptOpen,
    promptExcerpt,
    busyLabel,
    error,
    plan,
    appliedIds,
    calendarEnabled: prefs.calendarEnabled && Boolean(onOpenNewEvent),
    planningEnabled: prefs.planningEnabled && Boolean(onOpenNewTask),
    copySelection,
    openPrompt,
    closePrompt,
    runCalendar: (text: string) => void run("calendar", text),
    runTask: (text: string) => void run("task", text),
    runPrompt: (prompt: string) => void run("prompt", promptExcerpt, prompt),
    cancel,
    applyAction,
    dismissAction,
    closePlan: () => setPlan(null),
  };
}
