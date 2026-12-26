import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import { normalize } from "@/lib/mail";
import type { Mail } from "@/lib/mail";
import type { MailSuggestion, Task, TaskState } from "@/lib/tasks";
import { dueToneFor, formatDueDate, isoToday, sortTasks } from "@/lib/tasks";
import {
  currentPeriod,
  generateSummary,
  readSummaryCache,
  recentMails,
  summaryScope,
  summarySignature,
  suggestEvents,
  suggestTasks,
  writeSummaryCache,
} from "@/lib/summary";
import type {
  SummaryEvent,
  SummaryMailInput,
  SummaryRef,
  SummaryResult,
  SummaryTask,
} from "@/lib/summary";
import { analyseMail } from "@/lib/analyse";
import type { AnalyseTask } from "@/lib/analyse";
import { sentSamples, styleProfile, threadConversation } from "@/lib/assist";
import { EMPTY_LLM, llmReady } from "@/lib/llm";
import { llmDescription } from "@/lib/description-llm";
import { ALL_ENVIRONMENTS, soleEnvironmentOfAccount, suggestionInEnvironment } from "@/lib/environments";
import { usePrefs } from "@/lib/prefs";
import { suggestionsInWindow, usePlanning } from "@/lib/planning-store";
import { teamContextOf, teamPromptBlock } from "@/lib/team";
import type { MailDecision } from "@/lib/decision";
import { decisionDb, decisionMailKey } from "@/lib/decision-db";
import { extractAuthLink, filterMailsForLlm, toApiDecision, triageDecisionFor } from "@/lib/triage";
import { mailApi, errorText } from "@/lib/api";
import { demoReadOnly, messageToMail } from "@/lib/mail-backend";
import { isComposeWindow } from "@/lib/compose-bus";
import type { useMailDecisions } from "@/lib/mail/use-mail-decisions";
import type { MailAnalyse, MailStoreValue } from "@/lib/store";
import type { Notify } from "@/lib/mail/use-mail-notices";

const SUMMARY_TICK_MS = 5 * 60_000;
/** Mails décrits par le LLM par passage : la liste reste réactive. */
const LLM_DESCRIPTION_BATCH = 6;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Stockage du cache de résumé : absent (SSR, stockage bloqué) = pas de cache. */
function summaryStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Une tâche proposée par le résumé devient une suggestion EN ATTENTE, jamais une tâche. */
function summarySuggestion(task: SummaryTask, mail: Mail | undefined, period: string): MailSuggestion {
  const day = ISO_DAY.test(task.due) ? task.due : "";
  const suggestion: MailSuggestion = {
    id: `summary:${task.mailId ?? "sans-mail"}:${normalize(task.title)}`,
    mailId: task.mailId ?? "",
    account: mail?.account ?? "",
    ai: true,
    from: task.from || mail?.name || "Résumé",
    subject: mail?.subject ?? "",
    proposal: task.title,
    due: day ? formatDueDate(day) : "",
    dueTone: day ? dueToneFor(day) : "none",
    tone: mail?.tone ?? 0,
    description: day ? `${period} · échéance ${formatDueDate(day)}` : period,
  };
  if (task.assignee) suggestion.assignee = task.assignee;
  if (typeof mail?.timestamp === "number") suggestion.timestamp = mail.timestamp;
  return suggestion;
}

type DuplicateCandidate = { mailId: string; title: string; when: string };

const tokensOf = (value: string): string[] =>
  normalize(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);

/** Même mail, même échéance et intitulé proche (égal, contenu ou >= 60 % de mots communs). */
function nearDuplicate(existing: DuplicateCandidate[], candidate: DuplicateCandidate): boolean {
  if (!candidate.mailId) return false;
  const title = normalize(candidate.title);
  if (!title) return false;
  const tokens = new Set(tokensOf(candidate.title));
  return existing.some((entry) => {
    if (entry.mailId !== candidate.mailId || entry.when !== candidate.when) return false;
    const other = normalize(entry.title);
    if (!other) return false;
    if (other === title || other.includes(title) || title.includes(other)) return true;
    const others = new Set(tokensOf(entry.title));
    if (tokens.size === 0 || others.size === 0) return false;
    const shared = [...tokens].filter((token) => others.has(token)).length;
    return shared / new Set([...tokens, ...others]).size >= 0.6;
  });
}

/** Mail auquel l'utilisateur a déjà répondu : plus rien à en tirer. */
const alreadyReplied = (mail: Mail | undefined): boolean => mail?.answered === true;

const AI_RUNS_KEY = "lavande.ai.runs.v1";
const AI_RUNS_MAX = 16;
type AiRunKind = "tasks" | "events";
type AiRuns = Record<AiRunKind, Record<string, number>>;

function numberMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof at === "number" && Number.isFinite(at)) out[key] = at;
  }
  return out;
}

/** Passages IA déjà payés sur ce poste : un remontage ne rappelle pas le modèle. */
function readAiRuns(): AiRuns {
  try {
    const raw = window.localStorage.getItem(AI_RUNS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return { tasks: {}, events: {} };
    const stored = parsed as Record<string, unknown>;
    return { tasks: numberMap(stored.tasks), events: numberMap(stored.events) };
  } catch {
    return { tasks: {}, events: {} };
  }
}

function aiRunDone(kind: AiRunKind, runKey: string): boolean {
  return readAiRuns()[kind][runKey] !== undefined;
}

function markAiRun(kind: AiRunKind, runKey: string): void {
  try {
    const runs = readAiRuns();
    const entries = { ...runs[kind], [runKey]: Date.now() };
    const keys = Object.keys(entries);
    if (keys.length > AI_RUNS_MAX) {
      keys
        .sort((left, right) => entries[left] - entries[right])
        .slice(0, keys.length - AI_RUNS_MAX)
        .forEach((key) => delete entries[key]);
    }
    window.localStorage.setItem(AI_RUNS_KEY, JSON.stringify({ ...runs, [kind]: entries }));
  } catch {
    // stockage plein ou indisponible : la mémoire de session suffit
  }
}

/** Un rendez-vous extrait devient une suggestion d'AGENDA en attente, jamais un événement. */
function eventSuggestion(event: SummaryEvent, mail: Mail | undefined, label: string): MailSuggestion {
  const day = ISO_DAY.test(event.date) ? event.date : "";
  const hours = event.start ? (event.end ? `${event.start}–${event.end}` : event.start) : "";
  const when = [day ? formatDueDate(day) : "", hours].filter(Boolean).join(" ");
  const suggestion: MailSuggestion = {
    id: `event:${event.mailId ?? "sans-mail"}:${event.date}:${normalize(event.title)}`,
    kind: "event",
    mailId: event.mailId ?? "",
    account: mail?.account ?? "",
    ai: true,
    from: event.from || mail?.name || "Résumé",
    subject: mail?.subject ?? "",
    proposal: event.title,
    due: day ? formatDueDate(day) : "",
    dueTone: day ? dueToneFor(day) : "none",
    tone: mail?.tone ?? 0,
    description: [label, when, event.location].filter(Boolean).join(" · "),
    date: event.date,
    start: event.start,
    end: event.end,
  };
  if (event.location) suggestion.location = event.location;
  if (typeof mail?.timestamp === "number") suggestion.timestamp = mail.timestamp;
  return suggestion;
}

type Options = Pick<MailStoreValue,
  "mode" | "phase" | "account" | "accountById" | "mails" | "folderRecords" | "events"
> & {
  aiSourceMails: Mail[];
  decisionState: ReturnType<typeof useMailDecisions>;
  notify: Notify;
  readOnlyBlocked: () => boolean;
};

export function useMailIntelligence({
  mode, phase, account, accountById, aiSourceMails, mails, folderRecords, events, decisionState,
  notify, readOnlyBlocked,
}: Options) {
  const prefs = usePrefs();
  const activeEnvId = prefs.resolvedEnvironment.id;
  const planning = usePlanning();
  const { suggestions: storedSuggestions, setTasks } = planning;
  const {
    decisions, hasDecisionLayer, decisionIndex, isDecisionReady, triageMails, mergeDecisions, publishDecisionSync,
  } = decisionState;
  const [summary, setSummary] = useState<SummaryResult | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const summaryRun = useRef<string | null>(null);
  const summaryRunning = useRef(false);

  const autoTriagedKeys = useRef(new Set<string>());
  const llmDescribedKeys = useRef(new Set<string>());

  const [analyse, setAnalyse] = useState<MailAnalyse | null>(null);
  const analyseRun = useRef<string | null>(null);
  const analyseRunning = useRef(false);
  const taskRun = useRef<string | null>(null);
  const taskRunning = useRef(false);
  const eventRun = useRef<string | null>(null);
  const eventRunning = useRef(false);

  const addSuggestion = useCallback(
    (suggestion: MailSuggestion) => {
      if (readOnlyBlocked()) return;
      const envId =
        soleEnvironmentOfAccount(prefs.environments, suggestion.account) ??
        (prefs.environments.enabled && activeEnvId !== ALL_ENVIRONMENTS ? activeEnvId : undefined);
      planning.addSuggestion(suggestion, envId);
      notify("Tâche ajoutée à la planification", {
        label: "Annuler",
        run: () => planning.unpromote(suggestion),
      });
    },
    [activeEnvId, notify, planning, prefs.environments, readOnlyBlocked],
  );

  const dismissSuggestion = useCallback(
    (suggestion: MailSuggestion) => {
      if (readOnlyBlocked()) return;
      planning.dismissSuggestion(suggestion);
      notify("Suggestion masquée");
    },
    [notify, planning, readOnlyBlocked],
  );

  /**
   * Mails de la réception d'un compte : les dossiers analysés par l'IA en mode
   * API, la boîte de réception des fixtures en démo.
   */
  const receptionMails = useMemo(
    () => (mode === "api" ? aiSourceMails : mails.filter((mail) => mail.folder === "inbox")),
    [mode, aiSourceMails, mails],
  );

  const inboxIndex = useMemo(
    () => new Map(receptionMails.map((mail) => [mail.id, mail])),
    [receptionMails],
  );

  /** Mails réellement analysés par le résumé affiché : base de l'aperçu des pièces jointes. */
  const summaryMails = useMemo(() => {
    if (!summary || summary.mailIds.length === 0) return [];
    // La liste affichée prime : elle porte les drapeaux et pièces jointes à jour.
    const byId = new Map([...receptionMails, ...mails].map((mail) => [mail.id, mail]));
    return summary.mailIds.flatMap((id) => {
      const mail = byId.get(id);
      return mail ? [mail] : [];
    });
  }, [mails, receptionMails, summary]);

  /** Comptes coupés des suggestions : leurs mails ne sont ni analysés ni proposés. */
  const excludedAccounts = useMemo(
    () => new Set(prefs.aiTasks.excludedAccounts),
    [prefs.aiTasks.excludedAccounts],
  );

  const aiMails = useMemo(
    () =>
      excludedAccounts.size === 0
        ? receptionMails
        : receptionMails.filter((mail) => !excludedAccounts.has(mail.account)),
    [excludedAccounts, receptionMails],
  );

  /** Suggestions affichées : celles de la fenêtre, hors comptes exclus, environnement actif et mails déjà traités, sauf proposition explicite. */
  const suggestions = useMemo(() => {
    const visible = suggestionsInWindow(storedSuggestions, prefs.aiTasks.windowHours).filter(
      (suggestion) => suggestionInEnvironment(prefs.environments, activeEnvId, suggestion),
    );
    const kept =
      excludedAccounts.size === 0
        ? visible
        : visible.filter(
            (suggestion) => suggestion.explicit === true || !excludedAccounts.has(suggestion.account),
          );
    return kept.filter(
      (suggestion) => suggestion.explicit === true || !alreadyReplied(inboxIndex.get(suggestion.mailId)),
    );
  }, [activeEnvId, excludedAccounts, inboxIndex, prefs.aiTasks.windowHours, prefs.environments, storedSuggestions]);

  /** Entrée minimale du moteur : expéditeur, destinataires, objet, aperçu et horodatage. */
  const summaryInputs = useCallback(
    (list: Mail[]): SummaryMailInput[] =>
      list.flatMap((mail) => {
        if (typeof mail.timestamp !== "number") return [];
        const acct = accountById(mail.account);
        const shared = teamContextOf(prefs, mail.account).sharedMailbox === true;
        return [
          {
            id: mail.id,
            from: mail.name,
            email: mail.email,
            subject: mail.subject,
            snippet: mail.preview,
            timestamp: mail.timestamp,
            unread: mail.unread,
            ...(mail.messageId ? { messageId: mail.messageId } : {}),
            ...(mail.source ? { source: mail.source } : {}),
            ...(extractAuthLink(mail) ? { hasAuthLink: true } : {}),
            ...(mail.to ? { to: mail.to } : {}),
            ...(mail.cc ? { cc: mail.cc } : {}),
            ...(acct?.email ? { accountEmail: acct.email } : {}),
            ...(shared ? { sharedMailbox: true } : {}),
          },
        ];
      }),
    [accountById, prefs],
  );

  /** Dédup par mail + intitulé puis proximité d'intitulé à échéance égale. */
  const proposeTasks = useCallback(
    (proposed: SummaryTask[], byId: Map<string, Mail>, label: string): number => {
      const known = new Set([
        ...planning.suggestions.map((entry) => `${entry.mailId}:${normalize(entry.proposal)}`),
        ...planning.tasks.map((entry) => `${entry.mailId ?? ""}:${normalize(entry.title)}`),
      ]);
      const existing: DuplicateCandidate[] = [
        ...planning.suggestions.map((entry) => ({
          mailId: entry.mailId,
          title: entry.proposal,
          when: entry.due,
        })),
        ...planning.tasks.map((entry) => ({
          mailId: entry.mailId ?? "",
          title: entry.title,
          when: entry.due,
        })),
      ];
      let added = 0;
      for (const task of proposed) {
        const mail = task.mailId ? byId.get(task.mailId) : undefined;
        if (alreadyReplied(mail)) continue;
        const suggestion = summarySuggestion(task, mail, label);
        const key = `${suggestion.mailId}:${normalize(suggestion.proposal)}`;
        if (known.has(key)) continue;
        const candidate = { mailId: suggestion.mailId, title: suggestion.proposal, when: suggestion.due };
        if (nearDuplicate(existing, candidate)) continue;
        known.add(key);
        existing.push(candidate);
        if (planning.proposeSuggestion(suggestion)) added += 1;
      }
      return added;
    },
    [planning],
  );

  /** Une action du briefing : une suggestion à valider, passée par le même circuit de dédup. */
  const proposeSummaryAction = useCallback(
    (ref: SummaryRef): "added" | "existing" => {
      const mail = inboxIndex.get(ref.mailId);
      const added = proposeTasks(
        [
          {
            title: ref.reason.trim() || mail?.subject || "Action à traiter",
            due: ref.due && ref.due !== "aucune" ? ref.due : "aucune",
            from: mail?.name ?? "",
            mailId: ref.mailId,
          },
        ],
        inboxIndex,
        summary?.period.label ?? "Résumé",
      );
      return added > 0 ? "added" : "existing";
    },
    [inboxIndex, proposeTasks, summary?.period.label],
  );

  /** Contexte d'équipe fiable envoyé au modèle : la boîte visée, ou l'union des boîtes. */
  const teamContextFor = useCallback(
    (scope: string = ALL_ACCOUNTS): string => {
      const accounts = scope === ALL_ACCOUNTS ? Object.keys(prefs.teamContext) : [scope];
      return accounts
        .map((id) => teamPromptBlock(teamContextOf(prefs, id)))
        .filter(Boolean)
        .join("\n\n");
    },
    [prefs.teamContext],
  );


  const refreshSummary = useCallback(
    async (force = false) => {
      if (!prefs.summary.enabled) {
        setSummary(null);
        return;
      }
      if (summaryRunning.current) return;
      const now = new Date();
      const period = currentPeriod(prefs.summary, now);
      const scope = summaryScope(account && account !== ALL_ACCOUNTS ? account : null);
      const scoped =
        scope === ALL_ACCOUNTS
          ? receptionMails
          : receptionMails.filter((mail) => mail.account === scope);
      const inputs = summaryInputs(scoped);
      const decisionCount = Object.keys(decisions).length;
      const baseSig = summarySignature(inputs, prefs.summary);
      const signature = hasDecisionLayer ? `${baseSig}:d${decisionCount}` : `${baseSig}:no-dec`;
      const runKey = `${scope}:${period.id}:${signature}`;
      if (!force && summaryRun.current === runKey) return;
      if (!force && (hasDecisionLayer || mode === "demo")) {
        const cached = readSummaryCache(
          summaryStorage(),
          scope,
          period.id,
          mode === "demo" ? baseSig : signature,
        );
        if (cached) {
          summaryRun.current = runKey;
          setSummary(cached);
          return;
        }
      }
      summaryRunning.current = true;
      setSummaryLoading(true);
      try {
        const result = await generateSummary(
          mode === "demo" ? { ...prefs.summary, llmConsent: false } : prefs.summary,
          prefs.llm,
          inputs,
          now,
          undefined,
          teamContextFor(scope),
          {
            hybrid: true,
            decisionReady: mode === "demo" ? false : hasDecisionLayer,
            decisions: decisionIndex,
            thresholds: prefs.decision.thresholds,
            customCategories: prefs.decision.customCategories,
            trustedSenders: prefs.decision.trustedSenders,
            trustedDomains: prefs.decision.trustedDomains,
            llmCache: decisionDb(),
            force,
            onPartial: (partial) => setSummary(partial),
          },
        );
        setSummary(result);
        if (result.mailCount > 0) summaryRun.current = runKey;
        if ((result.source === "hybrid" || result.source === "llm") && hasDecisionLayer) {
          writeSummaryCache(summaryStorage(), scope, result.period.id, signature, result);
        }
        proposeTasks(
          result.tasks.filter((task) => {
            const mail = task.mailId ? inboxIndex.get(task.mailId) : undefined;
            return !mail || !excludedAccounts.has(mail.account);
          }),
          inboxIndex,
          result.period.label,
        );
      } catch (error) {
        notify(`Résumé indisponible · ${errorText(error)}`);
      } finally {
        summaryRunning.current = false;
        setSummaryLoading(false);
      }
    },
    [
      account,
      decisionIndex,
      decisions,
      excludedAccounts,
      hasDecisionLayer,
      inboxIndex,
      mode,
      notify,
      prefs.decision.customCategories,
      prefs.decision.thresholds,
      prefs.decision.trustedDomains,
      prefs.decision.trustedSenders,
      prefs.llm,
      prefs.summary,
      proposeTasks,
      receptionMails,
      summaryInputs,
      teamContextFor,
    ],
  );

  const refreshSummaryRef = useRef(refreshSummary);
  useEffect(() => {
    refreshSummaryRef.current = refreshSummary;
  }, [refreshSummary]);

  /** Dédup par mail + intitulé + jour puis proximité d'intitulé (suggestions et événements existants). */
  const proposeEvents = useCallback(
    (proposed: SummaryEvent[], byId: Map<string, Mail>, label: string, explicit = false): number => {
      const key = (mailId: string, title: string, date: string) => `${mailId}:${normalize(title)}:${date}`;
      const known = new Set([
        ...planning.suggestions.map((entry) => key(entry.mailId, entry.proposal, entry.date ?? "")),
        ...planning.events.map((entry) => key(entry.mailId ?? "", entry.title, entry.date)),
      ]);
      const existing: DuplicateCandidate[] = [
        ...planning.suggestions.map((entry) => ({
          mailId: entry.mailId,
          title: entry.proposal,
          when: entry.date ?? "",
        })),
        ...planning.events.map((entry) => ({
          mailId: entry.mailId ?? "",
          title: entry.title,
          when: entry.date,
        })),
      ];
      let added = 0;
      for (const event of proposed) {
        const mail = event.mailId ? byId.get(event.mailId) : undefined;
        if (!explicit && alreadyReplied(mail)) continue;
        const dedup = key(event.mailId ?? "", event.title, event.date);
        if (known.has(dedup)) {
          if (!explicit) continue;
          const match = planning.suggestions.find(
            (entry) =>
              entry.kind === "event" &&
              entry.mailId === (event.mailId ?? "") &&
              normalize(entry.proposal) === normalize(event.title) &&
              (entry.date ?? "") === event.date,
          );
          if (
            match !== undefined &&
            planning.proposeSuggestion({ ...match, timestamp: Date.now(), explicit: true }, true)
          ) {
            added += 1;
          }
          continue;
        }
        const candidate = { mailId: event.mailId ?? "", title: event.title, when: event.date };
        if (nearDuplicate(existing, candidate)) continue;
        known.add(dedup);
        existing.push(candidate);
        const suggestion = eventSuggestion(event, mail, label);
        if (explicit) {
          suggestion.timestamp = Date.now();
          suggestion.explicit = true;
        }
        if (planning.proposeSuggestion(suggestion)) added += 1;
      }
      return added;
    },
    [planning],
  );

  const proposeSummaryEvent = useCallback(
    (ref: SummaryRef): "added" | "existing" => {
      const mail = inboxIndex.get(ref.mailId);
      const date = ref.due && ISO_DAY.test(ref.due) ? ref.due : isoToday(0);
      const subject = mail?.subject?.trim() ?? "";
      const reason = ref.reason.trim();
      const title =
        subject || (reason && reason !== "Rendez-vous proposé" ? reason : "Rendez-vous proposé");
      const added = proposeEvents(
        [
          {
            title,
            date,
            start: "",
            end: "",
            from: mail?.name ?? "",
            mailId: ref.mailId,
          },
        ],
        inboxIndex,
        summary?.period.label ?? "Résumé",
      );
      return added > 0 ? "added" : "existing";
    },
    [inboxIndex, proposeEvents, summary?.period.label],
  );

  const refreshAiSuggestions = useCallback(
    async (kind: AiRunKind) => {
      const config = prefs.aiTasks;
      const enabled =
        kind === "tasks"
          ? config.enabled && prefs.planningEnabled
          : config.enabled && config.events && prefs.calendarEnabled;
      const run = kind === "tasks" ? taskRun : eventRun;
      const running = kind === "tasks" ? taskRunning : eventRunning;
      if (!enabled) {
        run.current = null;
        return;
      }
      if (mode !== "api" || !hasDecisionLayer || !llmReady(prefs.llm) || running.current) return;
      const recent = recentMails(summaryInputs(aiMails), config.windowHours);
      if (recent.length === 0) return;
      const { kept } = filterMailsForLlm(
        recent,
        decisionIndex,
        prefs.decision.thresholds,
        kind,
        {
          trustedSenders: prefs.decision.trustedSenders,
          trustedDomains: prefs.decision.trustedDomains,
        },
      );
      const signature = `${config.windowHours}:${recent.map((mail) => mail.id).join(",")}:d${Object.keys(decisions).length}:k${kept.map((mail) => mail.id).join(",")}`;
      if (run.current === signature) return;
      if (kept.length > 0 && aiRunDone(kind, signature)) {
        run.current = signature;
        return;
      }
      running.current = true;
      try {
        const options = {
          hybrid: true,
          decisionReady: hasDecisionLayer,
          decisions: decisionIndex,
          thresholds: prefs.decision.thresholds,
          llmCache: decisionDb(),
        };
        if (kind === "tasks") {
          const proposed = await suggestTasks(
            { windowHours: config.windowHours },
            prefs.llm,
            recent,
            new Date(),
            undefined,
            teamContextFor(),
            options,
          );
          if (proposed === null) return;
          run.current = signature;
          if (kept.length > 0) markAiRun(kind, signature);
          if (proposed.length === 0) return;
          proposeTasks(proposed, inboxIndex, "Suggestion IA");
          return;
        }
        const proposed = await suggestEvents(
          { windowHours: config.windowHours },
          prefs.llm,
          recent,
          new Date(),
          undefined,
          teamContextFor(),
          options,
        );
        if (proposed === null) return;
        run.current = signature;
        if (kept.length > 0) markAiRun(kind, signature);
        if (proposed.length === 0) return;
        proposeEvents(proposed, inboxIndex, "Rendez-vous IA");
      } finally {
        running.current = false;
      }
    },
    [
      aiMails,
      decisionIndex,
      decisions,
      hasDecisionLayer,
      inboxIndex,
      mode,
      prefs.aiTasks,
      prefs.calendarEnabled,
      prefs.decision.thresholds,
      prefs.llm,
      prefs.planningEnabled,
      proposeEvents,
      proposeTasks,
      summaryInputs,
      teamContextFor,
    ],
  );
  const refreshTaskSuggestions = useCallback(
    () => refreshAiSuggestions("tasks"),
    [refreshAiSuggestions],
  );
  const refreshEventSuggestions = useCallback(
    () => refreshAiSuggestions("events"),
    [refreshAiSuggestions],
  );

  const refreshTaskSuggestionsRef = useRef(refreshTaskSuggestions);
  useEffect(() => {
    refreshTaskSuggestionsRef.current = refreshTaskSuggestions;
  }, [refreshTaskSuggestions]);

  const runAnalyse = useCallback(
    async (mail: Mail, force = false) => {
      if (analyseRunning.current) return;
      analyseRunning.current = true;
      const mailId = mail.id;
      analyseRun.current = mailId;
      setAnalyse({ mailId, status: "loading", result: null, error: null });
      const storage = summaryStorage();
      const llm = mode === "demo" ? EMPTY_LLM : prefs.llm;
      const decision = triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
      try {
        let body = mail.body.join("\n");
        const source = mail.source;
        if (!body.trim() && mode === "api" && source) {
          const message = await mailApi.message(source.accountId, source.folderPath, source.uid);
          body = messageToMail(message, folderRecords).body.join("\n");
        }
        const samples = mode === "demo" ? [] : await sentSamples(mail.account);
        const style = await styleProfile(llm, mail.account, samples, storage);
        const result = await analyseMail(
          llm,
          {
            mailId,
            from: mail.name,
            subject: mail.subject,
            body,
            conversation: threadConversation(undefined, mails, mail.threadId),
          },
          events,
          {
            team: teamContextFor(mail.account),
            style,
            force,
            storage,
            decision,
            thresholds: prefs.decision.thresholds,
          },
        );
        if (analyseRun.current !== mailId) return;
        if (result.source === "local" && llmReady(llm)) {
          setAnalyse({
            mailId,
            status: "error",
            result: null,
            error: "Le modèle n'a rien renvoyé d'exploitable.",
          });
          return;
        }
        setAnalyse({ mailId, status: "ready", result, error: null });
      } catch (error) {
        if (analyseRun.current !== mailId) return;
        setAnalyse({ mailId, status: "error", result: null, error: errorText(error) });
      } finally {
        analyseRunning.current = false;
      }
    },
    [decisionIndex, events, folderRecords, mails, mode, prefs.decision.thresholds, prefs.llm, teamContextFor],
  );

  /** Ajout explicite : le clic vaut validation, la tâche est créée directement dans l'état choisi. */
  const acceptAnalyseTask = useCallback(
    (task: AnalyseTask, state: TaskState): boolean => {
      if (readOnlyBlocked()) return false;
      const title = task.title.trim();
      if (!title) return false;
      const mailId = task.mailId ?? "";
      const duplicate = planning.tasks.some(
        (entry) => (entry.mailId ?? "") === mailId && normalize(entry.title) === normalize(title),
      );
      if (duplicate) {
        notify("Tâche déjà dans la planification");
        return false;
      }
      const mail = mailId ? inboxIndex.get(mailId) : undefined;
      const from = task.from || mail?.name || "";
      const day = ISO_DAY.test(task.due) ? task.due : "";
      const id = `t-${Date.now()}`;
      const envId =
        soleEnvironmentOfAccount(prefs.environments, mail?.account) ??
        (prefs.environments.enabled && activeEnvId !== ALL_ENVIRONMENTS ? activeEnvId : undefined);
      const created: Task = {
        id,
        title,
        meta: from ? `mail · ${from}` : "mail",
        state,
        due: day ? formatDueDate(day) : "sans échéance",
        dueTone: day ? dueToneFor(day) : "none",
        ...(day ? { dueDate: day } : {}),
        description: "Analyse IA",
        ...(mailId ? { mailId } : {}),
        ...(task.assignee ? { assignee: task.assignee } : {}),
        ...(envId ? { environment: envId } : {}),
      };
      setTasks((current) => sortTasks([created, ...current]));
      const matching = planning.suggestions.find(
        (entry) =>
          entry.kind !== "event" &&
          entry.mailId === mailId &&
          normalize(entry.proposal) === normalize(title),
      );
      if (matching) planning.dismissSuggestion(matching);
      notify("Tâche ajoutée à la planification", {
        label: "Annuler",
        run: () => setTasks((current) => current.filter((entry) => entry.id !== id)),
      });
      return true;
    },
    [activeEnvId, inboxIndex, notify, planning, prefs.environments, readOnlyBlocked, setTasks],
  );

  const acceptAnalyseEvent = useCallback(
    (event: SummaryEvent) => {
      const added = proposeEvents([event], inboxIndex, "Analyse IA", true);
      notify(added > 0 ? "Rendez-vous proposé dans l'agenda" : "Rendez-vous déjà proposé dans l'agenda");
    },
    [inboxIndex, notify, proposeEvents],
  );

  const closeAnalyse = useCallback(() => setAnalyse(null), []);

  const refreshEventSuggestionsRef = useRef(refreshEventSuggestions);
  useEffect(() => {
    refreshEventSuggestionsRef.current = refreshEventSuggestions;
  }, [refreshEventSuggestions]);

  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || !isDecisionReady || isComposeWindow()) return;
    const pending = receptionMails
      .filter((mail) => {
        if (!mail.source) return false;
        const key = decisionMailKey(mail.source.accountId, mail.source.folderPath, mail.source.uid);
        if (autoTriagedKeys.current.has(key)) return false;
        return !triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
      })
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .slice(0, prefs.decision.recentMailCount);
    if (pending.length === 0) return;
    for (const mail of pending) {
      if (mail.source) {
        autoTriagedKeys.current.add(
          decisionMailKey(mail.source.accountId, mail.source.folderPath, mail.source.uid),
        );
      }
    }
    void triageMails(pending);
  }, [
    decisionIndex,
    prefs.decision.recentMailCount,
    receptionMails,
    isDecisionReady,
    mode,
    phase,
    triageMails,
  ]);

  // Description rapide : la phrase vient du LLM du front, une fois par mail.
  useEffect(() => {
    if (mode !== "api" || demoReadOnly || isComposeWindow()) return;
    if (prefs.mailPreviewStyle !== "phrase" || !llmReady(prefs.llm)) return;
    const batch: { key: string; mail: Mail; decision: MailDecision }[] = [];
    for (const mail of receptionMails) {
      if (batch.length >= LLM_DESCRIPTION_BATCH) break;
      if (!mail.source) continue;
      const key = decisionMailKey(mail.source.accountId, mail.source.folderPath, mail.source.uid);
      if (llmDescribedKeys.current.has(key)) continue;
      const decision = triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
      if (!decision || decision.description?.trim()) continue;
      batch.push({ key, mail, decision });
    }
    if (batch.length === 0) return;
    for (const entry of batch) llmDescribedKeys.current.add(entry.key);
    void (async () => {
      const phrases = await Promise.all(
        batch.map((entry) =>
          llmDescription(prefs.llm, {
            name: entry.mail.name,
            subject: entry.mail.subject,
            preview: entry.mail.preview,
          }),
        ),
      );
      for (const [index, phrase] of phrases.entries()) {
        if (!phrase) continue;
        const updated: MailDecision = { ...batch[index].decision, description: phrase };
        mergeDecisions([updated]);
        void decisionDb().putDecisions([updated]).catch(() => {});
        publishDecisionSync(updated);
        void mailApi.importDecisions([toApiDecision(updated)]).catch(() => {});
      }
    })();
  }, [
    decisionIndex,
    mergeDecisions,
    mode,
    prefs.mailPreviewStyle,
    prefs.llm,
    publishDecisionSync,
    receptionMails,
  ]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    summaryRun.current = null;
    void refreshSummaryRef.current();
    const timer = window.setInterval(() => void refreshSummaryRef.current(), SUMMARY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [account, mode, phase, prefs.summary]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshSummaryRef.current();
  }, [decisions, hasDecisionLayer, receptionMails.length, phase]);

  useEffect(() => {
    taskRun.current = null;
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshTaskSuggestionsRef.current();
    const timer = window.setInterval(() => void refreshTaskSuggestionsRef.current(), SUMMARY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [mode, phase, prefs.aiTasks]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshTaskSuggestionsRef.current();
  }, [decisions, hasDecisionLayer, receptionMails.length, phase]);

  useEffect(() => {
    eventRun.current = null;
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshEventSuggestionsRef.current();
    const timer = window.setInterval(() => void refreshEventSuggestionsRef.current(), SUMMARY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [mode, phase, prefs.aiTasks, prefs.calendarEnabled]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshEventSuggestionsRef.current();
  }, [decisions, hasDecisionLayer, receptionMails.length, phase]);

  return {
    suggestions, summary, summaryLoading, summaryMails, receptionMails, refreshSummary,
    proposeSummaryAction, proposeSummaryEvent, analyse, runAnalyse, closeAnalyse, acceptAnalyseTask,
    acceptAnalyseEvent, addSuggestion, dismissSuggestion,
  };
}
