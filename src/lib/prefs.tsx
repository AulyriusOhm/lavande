import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

export type SwipeActionId = "none" | "delete" | "archive" | "reply" | "star" | "read";

export const SWIPE_ACTIONS: { id: SwipeActionId; label: string }[] = [
  { id: "delete", label: "Supprimer" },
  { id: "archive", label: "Archiver" },
  { id: "reply", label: "Répondre" },
  { id: "star", label: "Étoile" },
  { id: "read", label: "Lu / non lu" },
  { id: "none", label: "Aucune" },
];

/** Affichage de la conversation dans la rédaction : panneau repliable ou citation classique. */
export type ThreadView = "tidy" | "inline";

export const THREAD_VIEWS: { id: ThreadView; label: string; hint: string }[] = [
  { id: "tidy", label: "Bien rangé", hint: "Le fil repliable dans la rédaction" },
  { id: "inline", label: "Tout dans le même mail", hint: "La citation classique, repliable" },
];

/** Densité de la liste des mails : carte confortable ou ligne compacte. */
export type MailDensity = "cozy" | "compact";

export const MAIL_DENSITIES: { id: MailDensity; label: string; hint: string }[] = [
  { id: "cozy", label: "Confort", hint: "Carte aérée avec aperçu configurable" },
  { id: "compact", label: "Compact", hint: "Lignes serrées avec aperçu configurable" },
];

/** Troisième ligne de la liste : extrait du message, description du modèle, rien. */
export type MailPreview = "excerpt" | "ai" | "none";

export const MAIL_PREVIEWS: { id: MailPreview; label: string; hint: string }[] = [
  { id: "excerpt", label: "Extrait", hint: "Aperçu du message, comme aujourd'hui." },
  { id: "ai", label: "Description IA", hint: "La description du modèle de décision remplace l'aperçu." },
  { id: "none", label: "Aucun", hint: "Aucun aperçu : expéditeur et objet seulement." },
];

/** Style de la description IA : étiquettes de signaux ou phrase de synthèse. */
export type MailPreviewStyle = "signaux" | "phrase";

export const MAIL_PREVIEW_STYLES: { id: MailPreviewStyle; label: string; hint: string }[] = [
  {
    id: "signaux",
    label: "Signaux",
    hint: "Étiquettes courtes : urgence, réponse attendue, code de vérification…",
  },
  {
    id: "phrase",
    label: "Description rapide",
    hint: "Phrase de synthèse générée par le LLM configuré dans les Réglages IA.",
  },
];

const STORAGE_KEY = "lavande.prefs";

import { errorText, mailApi } from "@/lib/api";
import { connectionReady, isRemote } from "@/lib/connection";
import { subscribeEvents } from "@/lib/sse";
import { recordDecisionUsage, recordUsage } from "@/lib/ai-stats";
import { refreshCopilotSession } from "@/lib/copilot";
import {
  DEFAULT_DECISION,
  asNotifTags,
  clampPreloadBodyCount,
  clampRecentMailCount,
  clampThresholds,
  setDecisionUsageSink,
  type CustomCategory,
  type DecisionAuthHeader,
  type DecisionConfig,
  type DecisionProtocol,
  type DecisionProvider,
  type NotifFilterMode,
} from "@/lib/decision";
import { DEMO_CUSTOM_CATEGORIES, DEMO_DECISIONS_ON } from "@/lib/demo-decisions";
import { EMPTY_LLM, llmDomain, refreshServerLlmReady, setUsageSink, type LlmConfig } from "@/lib/llm";
import { demoReadOnly } from "@/lib/mail-backend";
import { setMcpRights } from "@/lib/mcp";
import { DEFAULT_AI_TASKS, DEFAULT_SUMMARY, type AiTasksConfig, type SummaryConfig } from "@/lib/summary";
import {
  EMPTY_TEAM_CONTEXT,
  TEAM_MEMBERS_MAX,
  type AccountTeamContext,
  type TeamMember,
} from "@/lib/team";
import {
  DEFAULT_KANBAN,
  parseKanbanPrefs,
  type KanbanPrefs,
} from "@/lib/kanban";
export type {
  KanbanColumnPref,
  KanbanDefaultAssignee,
  KanbanDensity,
  KanbanPrefs,
  KanbanSortMode,
} from "@/lib/kanban";
export { DEFAULT_KANBAN } from "@/lib/kanban";
import {
  DEFAULT_ACTIVE_ENVIRONMENT,
  DEFAULT_ENVIRONMENTS,
  ENVIRONMENTS_EVENT,
  buildManualSelection,
  hasActiveSchedule,
  parseActiveEnvironment,
  parseEnvironmentsConfig,
  resolveActiveEnvironment,
  type ActiveEnvironmentState,
  type EnvironmentsConfig,
  type ResolvedEnvironment,
} from "@/lib/environments";

export type AccountSignature = { html: string; enabled: boolean };

/** Interrupteur PGP d'un compte : maître, chiffrement, signature. */
export type AccountPgp = { enabled: boolean; encrypt: boolean; sign: boolean };

/** Domaines dont la synchronisation peut être coupée indépendamment. */
export type SyncPrefs = {
  enabled: boolean;
  mails: boolean;
  calendar: boolean;
  kanban: boolean;
};

export const DEFAULT_SYNC: SyncPrefs = { enabled: true, mails: true, calendar: true, kanban: true };

/** Ce qu'un compte synchronise : mails, agenda, contacts. */
export type AccountPerimeter = { mails: boolean; calendar: boolean; contacts: boolean };

export const DEFAULT_PERIMETER: AccountPerimeter = { mails: true, calendar: true, contacts: false };

/** Ce que le carnet d'un compte apporte à la saisie : rien à régler, une synchro à lancer. */
export const CONTACTS_HINT = "Carnet CardDAV du compte : synchronisé à l'ouverture, ou à la demande";

/** Le périmètre a changé : les calendriers relisent la liste sans passer par le contexte. */
export const PERIMETER_EVENT = "lavande:perimeter-changed";

/** Notifications système : maître, un interrupteur par compte, rappels d'agenda. */
export type NotificationPrefs = {
  enabled: boolean;
  /** Un compte absent est notifié : seul `false` coupe ses notifications. */
  accounts: Record<string, boolean>;
  calendar: boolean;
  /** Délai du rappel avant le début d'un rendez-vous, en minutes. */
  calendarMinutes: number;
};

export const DEFAULT_NOTIFICATIONS: NotificationPrefs = {
  enabled: true,
  accounts: {},
  calendar: true,
  calendarMinutes: 10,
};

/** Vérification automatique des mises à jour : interrupteur et période, en heures. */
export type UpdatesPrefs = { autoCheck: boolean; intervalHours: number };

export const DEFAULT_UPDATES: UpdatesPrefs = { autoCheck: true, intervalHours: 24 };

/** Fréquences proposées dans les réglages, en heures. */
export const UPDATE_INTERVALS = [1, 6, 12, 24, 48, 168] as const;

export const updateIntervalLabel = (hours: number): string => (hours === 168 ? "7 j" : `${hours} h`);

/** Délais de rappel proposés avant un rendez-vous, en minutes. */
export const CALENDAR_LEAD_MINUTES = [0, 5, 10, 15, 30] as const;

/** Largeur des colonnes dossiers et liste de la boîte PC, en pixels. */
export type InboxPanes = { rail: number; list: number };

export const DEFAULT_INBOX_PANES: InboxPanes = { rail: 248, list: 420 };

export type Prefs = {
  swipeLeft: SwipeActionId;
  swipeRight: SwipeActionId;
  pgpEncrypt: boolean;
  pgpSign: boolean;
  attachPublicKey: boolean;
  mcpConfirmSend: boolean;
  calendarEnabled: boolean;
  planningEnabled: boolean;
  mcpEnabled: Record<string, boolean>;
  /** Types d'action MCP dispensés de demande d'approbation. */
  mcpAlwaysAllow: Record<string, boolean>;
  signatures: Record<string, AccountSignature>;
  /** Réglages PGP explicites : un compte absent suit les défauts globaux. */
  pgpAccounts: Record<string, AccountPgp>;
  /** « Moi et mon équipe » : identité, rôle et équipe propres à chaque boîte. */
  teamContext: Record<string, AccountTeamContext>;
  llm: LlmConfig;
  /** Modèle de décision (Système 1) : strictement séparé du LLM conversationnel. */
  decision: DecisionConfig;
  /** Suggestions de réponse générées par le LLM (sinon repli local). */
  aiReplyEnabled: boolean;
  summary: SummaryConfig;
  /** Suggestions de tâches extraites des mails récents par le LLM. */
  aiTasks: AiTasksConfig;
  /** Interrupteurs de synchronisation : maître + un par domaine. */
  sync: SyncPrefs;
  /** Dossiers personnalisés masqués de la liste, par compte (chemins IMAP). */
  hiddenFolders: Record<string, string[]>;
  /** Ordre d'affichage local des dossiers, par compte (chemins IMAP). */
  folderOrder: Record<string, string[]>;
  /** Dossier fusionné virtuel par compte (ex. « Tous » = Réception + Informatique). */
  mergedFolders: Record<string, MergedFolderConfig>;
  /** Domaines synchronisés de chaque compte ; un compte absent suit les défauts. */
  perimeters: Record<string, AccountPerimeter>;
  /** Notifications système : nouveaux mails et rappels d'agenda. */
  notifications: NotificationPrefs;
  /** Mises à jour : vérification automatique et sa fréquence. */
  updates: UpdatesPrefs;
  /** Conversation dans la rédaction : panneau repliable ou citation dans le mail. */
  threadView: ThreadView;
  /** Densité de la liste des mails. */
  mailDensity: MailDensity;
  /** Contenu de la troisième ligne de la liste : extrait, description IA ou rien. */
  mailPreview: MailPreview;
  /** Style de la description IA : signaux ou phrase. */
  mailPreviewStyle: MailPreviewStyle;
  /** Expéditeurs dont les images distantes s'affichent d'office sur cet appareil. */
  imagesAllowedSenders: string[];
  /** Largeurs des trois colonnes de la boîte PC, ajustées à la souris. */
  inboxPanes: InboxPanes;
  /** Environnements (« Perso », « Travail », personnalisés) et bascule automatique. */
  environments: EnvironmentsConfig;
  /** Environnement actif sur cet appareil (reste local à l'appareil). */
  activeEnvironment: ActiveEnvironmentState;
  /** Réglages du Kanban de planification (colonnes, WIP, tri, densité, défauts). */
  kanban: KanbanPrefs;
};

const DEFAULTS: Prefs = {
  swipeLeft: "delete",
  swipeRight: "reply",
  pgpEncrypt: false,
  pgpSign: false,
  attachPublicKey: false,
  mcpConfirmSend: true,
  calendarEnabled: true,
  planningEnabled: true,
  mcpEnabled: {},
  mcpAlwaysAllow: {},
  signatures: {},
  pgpAccounts: {},
  teamContext: {},
  llm: EMPTY_LLM,
  decision: DEMO_DECISIONS_ON
    ? { ...DEFAULT_DECISION, customCategories: DEMO_CUSTOM_CATEGORIES }
    : DEFAULT_DECISION,
  aiReplyEnabled: true,
  summary: DEFAULT_SUMMARY,
  aiTasks: DEFAULT_AI_TASKS,
  sync: DEFAULT_SYNC,
  hiddenFolders: {},
  folderOrder: {},
  mergedFolders: {},
  perimeters: {},
  notifications: DEFAULT_NOTIFICATIONS,
  updates: DEFAULT_UPDATES,
  threadView: "tidy",
  mailDensity: "cozy",
  mailPreview: "ai",
  mailPreviewStyle: "signaux",
  imagesAllowedSenders: [],
  inboxPanes: DEFAULT_INBOX_PANES,
  environments: DEFAULT_ENVIRONMENTS,
  activeEnvironment: DEFAULT_ACTIVE_ENVIRONMENT,
  kanban: DEFAULT_KANBAN,
};

/** Champs synchronisés sur le serveur (`/api/prefs`) ; le reste demeure local à l'appareil. */
const SERVER_FIELDS = [
  "pgpEncrypt",
  "pgpSign",
  "attachPublicKey",
  "calendarEnabled",
  "planningEnabled",
  "signatures",
  "pgpAccounts",
  "teamContext",
  "aiReplyEnabled",
  "summary",
  "aiTasks",
  "hiddenFolders",
  "folderOrder",
  "mergedFolders",
  "perimeters",
  "notifications",
  "environments",
  "kanban",
] as const satisfies readonly (keyof Prefs)[];

/** Le PUT attend la fin d'une rafale de réglages : une requête par frappe serait du bruit. */
const SERVER_PREFS_DELAY = 500;

type PrefsContextValue = Prefs & {
  resolvedEnvironment: ResolvedEnvironment;
  setSwipe: (side: "left" | "right", action: SwipeActionId) => void;
  setAttachPublicKey: (value: boolean) => void;
  setCalendarEnabled: (value: boolean) => void;
  setPlanningEnabled: (value: boolean) => void;
  setMcpEnabled: (serverId: string, value: boolean) => void;
  setMcpAlwaysAllow: (type: string, value: boolean) => void;
  resetMcpAllowances: () => void;
  setSignature: (accountId: string, patch: Partial<AccountSignature>) => void;
  setAccountPgp: (accountId: string, patch: Partial<AccountPgp>) => void;
  setTeamContext: (accountId: string, value: AccountTeamContext) => void;
  setLlm: (patch: Partial<LlmConfig>) => void;
  setDecision: (patch: Partial<DecisionConfig>) => void;
  setAiReplyEnabled: (value: boolean) => void;
  setSummary: (patch: Partial<SummaryConfig>) => void;
  setAiTasks: (patch: Partial<AiTasksConfig>) => void;
  setSync: (patch: Partial<SyncPrefs>) => void;
  setFolderHidden: (accountId: string, path: string, hidden: boolean) => void;
  setFolderOrder: (accountId: string, paths: string[]) => void;
  setMergedFolder: (accountId: string, config: MergedFolderConfig | null) => void;
  setAccountPerimeter: (accountId: string, patch: Partial<AccountPerimeter>) => void;
  setNotifications: (patch: Partial<NotificationPrefs>) => void;
  setUpdates: (patch: Partial<UpdatesPrefs>) => void;
  setAccountNotification: (accountId: string, value: boolean) => void;
  setThreadView: (value: ThreadView) => void;
  setMailDensity: (value: MailDensity) => void;
  setMailPreview: (value: MailPreview) => void;
  setMailPreviewStyle: (value: MailPreviewStyle) => void;
  setImagesAllowedSenders: (value: string[]) => void;
  setInboxPanes: (patch: Partial<InboxPanes>) => void;
  setKanban: (
    next: Partial<KanbanPrefs> | ((current: KanbanPrefs) => KanbanPrefs),
  ) => void;
  resetKanban: () => void;
  setEnvironments: (
    next: EnvironmentsConfig | ((current: EnvironmentsConfig) => EnvironmentsConfig),
  ) => void;
  selectEnvironment: (id: string) => void;
  resumeEnvironmentSchedule: () => void;
  cycleEnvironment: () => void;
};

const PrefsContext = createContext<PrefsContextValue | null>(null);

export function mergeFlags(defaults: Record<string, boolean>, stored: Record<string, boolean>) {
  return { ...defaults, ...stored };
}

const asSwipe = (value: unknown, fallback: SwipeActionId): SwipeActionId =>
  SWIPE_ACTIONS.some((action) => action.id === value) ? (value as SwipeActionId) : fallback;

const asBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

export const asThreadView = (value: unknown): ThreadView => (value === "inline" ? "inline" : "tidy");

export const asMailDensity = (value: unknown): MailDensity =>
  value === "compact" ? "compact" : "cozy";

export const asMailPreview = (value: unknown): MailPreview =>
  value === "excerpt" || value === "none" ? value : "ai";

export const asMailPreviewStyle = (value: unknown): MailPreviewStyle =>
  value === "phrase" ? "phrase" : "signaux";

const asFlags = (value: unknown): Record<string, boolean> =>
  value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([, enabled]) => typeof enabled === "boolean"))
    : {};

const asSignatures = (value: unknown): Record<string, AccountSignature> => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, AccountSignature> = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { html, enabled } = entry as { html?: unknown; enabled?: unknown };
    if (typeof html !== "string") continue;
    out[id] = { html, enabled: typeof enabled === "boolean" ? enabled : true };
  }
  return out;
};

export const asPgpAccounts = (
  value: unknown,
  fallback: { encrypt: boolean; sign: boolean },
): Record<string, AccountPgp> => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, AccountPgp> = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { enabled, encrypt, sign } = entry as {
      enabled?: unknown;
      encrypt?: unknown;
      sign?: unknown;
    };
    if (typeof enabled !== "boolean" && typeof encrypt !== "boolean" && typeof sign !== "boolean") {
      continue;
    }
    out[id] = {
      enabled: asBoolean(enabled, true),
      encrypt: asBoolean(encrypt, fallback.encrypt),
      sign: asBoolean(sign, fallback.sign),
    };
  }
  return out;
};

const asTeamText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const asTeamMember = (value: unknown): TeamMember | null => {
  if (!value || typeof value !== "object") return null;
  const { name, scope, email } = value as Record<string, unknown>;
  const trimmed = asTeamText(name, 80);
  if (!trimmed) return null;
  const normalizedEmail = asTeamText(email, 160).toLowerCase();
  return {
    name: trimmed,
    scope: asTeamText(scope, 160),
    ...(normalizedEmail ? { email: normalizedEmail } : {}),
  };
};

export const asTeamContext = (value: unknown): Record<string, AccountTeamContext> => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, AccountTeamContext> = {};
  for (const [accountId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { identity, role, context, members, sharedMailbox } = entry as Record<string, unknown>;
    out[accountId] = {
      ...EMPTY_TEAM_CONTEXT,
      identity: asTeamText(identity, 80),
      role: asTeamText(role, 120),
      context: asTeamText(context, 2000),
      members: (Array.isArray(members) ? members : [])
        .map(asTeamMember)
        .filter((member): member is TeamMember => member !== null)
        .slice(0, TEAM_MEMBERS_MAX),
      ...(sharedMailbox === true ? { sharedMailbox: true } : {}),
    };
  }
  return out;
};

export const asLlm = (value: unknown): LlmConfig => {
  if (!value || typeof value !== "object") return EMPTY_LLM;
  const { provider, endpoint, apiKey, model, copilotClientId, vertexProject, vertexLocation } =
    value as Record<string, unknown>;
  return {
    provider:
      provider === "openai" || provider === "copilot" || provider === "vertex" ? provider : "custom",
    endpoint: typeof endpoint === "string" ? endpoint : "",
    apiKey: typeof apiKey === "string" ? apiKey : "",
    model: typeof model === "string" ? model : "",
    copilotClientId: typeof copilotClientId === "string" ? copilotClientId : "",
    vertexProject: typeof vertexProject === "string" ? vertexProject : "",
    vertexLocation: typeof vertexLocation === "string" ? vertexLocation : "",
  };
};

const asCustomCategory = (value: unknown): CustomCategory | null => {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim().slice(0, 40) : "";
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 40) : "";
  const description = typeof raw.description === "string" ? raw.description.trim().slice(0, 200) : "";
  if (!id || !name || !description) return null;
  const folder = typeof raw.folder === "string" ? raw.folder.trim().slice(0, 32) : "";
  return {
    id,
    name,
    description,
    color: typeof raw.color === "string" && raw.color.trim() ? raw.color.trim() : "accent",
    excludeFromPriority: asBoolean(raw.excludeFromPriority, false),
    allowNotifications: asBoolean(raw.allowNotifications, true),
    cleanupEligible: asBoolean(raw.cleanupEligible, false),
    ...(folder ? { folder } : {}),
  };
};

const asTrustedList = (value: unknown, stripAt: boolean): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    let normalized = item.trim().toLowerCase();
    if (stripAt) {
      normalized = normalized.replace(/^@+/, "").trim();
    } else {
      const match = normalized.match(/<([^>]+)>/);
      if (match?.[1]) normalized = match[1].trim();
    }
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
};

export const asDecision = (value: unknown): DecisionConfig => {
  if (!value || typeof value !== "object") return { ...DEFAULT_DECISION };
  const raw = value as Record<string, unknown>;
  const provider: DecisionProvider =
    raw.provider === "neuralwatt" ||
    raw.provider === "baseten" ||
    raw.provider === "jev" ||
    raw.provider === "google" ||
    raw.provider === "vertex" ||
    raw.provider === "custom"
      ? raw.provider
      : DEFAULT_DECISION.provider;
  const protocol: DecisionProtocol =
    raw.protocol === "jev" || raw.protocol === "systemone" || raw.protocol === "google"
      ? raw.protocol
      : DEFAULT_DECISION.protocol;
  const authHeader: DecisionAuthHeader =
    raw.authHeader === "api_key" ||
    raw.authHeader === "x_goog_api_key" ||
    raw.authHeader === "none" ||
    raw.authHeader === "bearer"
      ? raw.authHeader
      : DEFAULT_DECISION.authHeader;
  const notifMode: NotifFilterMode =
    raw.notifMode === "smart" || raw.notifMode === "urgent_only" || raw.notifMode === "all"
      ? raw.notifMode
      : DEFAULT_DECISION.notifMode;
  const notifTags = asNotifTags(raw.notifTags);
  const thresholds =
    raw.thresholds && typeof raw.thresholds === "object"
      ? clampThresholds(raw.thresholds as Record<string, unknown>)
      : { ...DEFAULT_DECISION.thresholds };
  const customCategories = (Array.isArray(raw.customCategories) ? raw.customCategories : [])
    .map(asCustomCategory)
    .filter((item): item is CustomCategory => item !== null)
    .slice(0, 8);
  const defaultInboxFilter =
    typeof raw.defaultInboxFilter === "string" && raw.defaultInboxFilter.trim()
      ? raw.defaultInboxFilter.trim()
      : DEFAULT_DECISION.defaultInboxFilter;
  const recentMailCount =
    typeof raw.recentMailCount === "number"
      ? clampRecentMailCount(raw.recentMailCount)
      : DEFAULT_DECISION.recentMailCount;
  const preloadBodyCount =
    typeof raw.preloadBodyCount === "number"
      ? clampPreloadBodyCount(raw.preloadBodyCount)
      : DEFAULT_DECISION.preloadBodyCount;

  return {
    enabled: asBoolean(raw.enabled, DEFAULT_DECISION.enabled),
    provider,
    protocol,
    endpoint: typeof raw.endpoint === "string" ? raw.endpoint : DEFAULT_DECISION.endpoint,
    model: typeof raw.model === "string" ? raw.model : DEFAULT_DECISION.model,
    authHeader,
    ...(typeof raw.vertexProject === "string" && raw.vertexProject.trim()
      ? { vertexProject: raw.vertexProject.trim() }
      : {}),
    ...(typeof raw.vertexLocation === "string" && raw.vertexLocation.trim()
      ? { vertexLocation: raw.vertexLocation.trim() }
      : {}),
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    daemonHasKey: asBoolean(raw.daemonHasKey, false),
    thresholds,
    customCategories,
    defaultInboxFilter,
    notifMode,
    notifTags,
    preSendGuard: asBoolean(raw.preSendGuard, DEFAULT_DECISION.preSendGuard),
    totpPopup: asBoolean(raw.totpPopup, DEFAULT_DECISION.totpPopup),
    spamEnabled: asBoolean(raw.spamEnabled, DEFAULT_DECISION.spamEnabled),
    trustedSenders: asTrustedList(raw.trustedSenders, false),
    trustedDomains: asTrustedList(raw.trustedDomains, true),
    recentMailCount,
    preloadBodyCount,
    rspamdEnabled: asBoolean(raw.rspamdEnabled, DEFAULT_DECISION.rspamdEnabled ?? false),
    rspamdUrl:
      typeof raw.rspamdUrl === "string" && raw.rspamdUrl.trim()
        ? raw.rspamdUrl.trim()
        : (DEFAULT_DECISION.rspamdUrl ?? "http://127.0.0.1:11333"),
    rspamdThreshold:
      typeof raw.rspamdThreshold === "number" && Number.isFinite(raw.rspamdThreshold)
        ? Math.min(50, Math.max(0, raw.rspamdThreshold))
        : (DEFAULT_DECISION.rspamdThreshold ?? 6),
    rspamdMoveToSpam: asBoolean(raw.rspamdMoveToSpam, true),
    rspamdPhishingAlerts: asBoolean(raw.rspamdPhishingAlerts, true),
    rspamdLearnOnMove: asBoolean(raw.rspamdLearnOnMove, true),
  };
};

const hour = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23 ? value : fallback;

const asSummary = (value: unknown): SummaryConfig => {
  if (!value || typeof value !== "object") return { ...DEFAULT_SUMMARY };
  const { enabled, llmConsent, mode, rollingDays, morningStart, middayStart, eveningStart, lookbackHours } =
    value as Record<string, unknown>;
  return {
    enabled: asBoolean(enabled, DEFAULT_SUMMARY.enabled),
    llmConsent: asBoolean(llmConsent, DEFAULT_SUMMARY.llmConsent),
    mode: mode === "rolling" ? "rolling" : "period",
    rollingDays:
      typeof rollingDays === "number" && Number.isFinite(rollingDays)
        ? Math.min(90, Math.max(1, Math.round(rollingDays)))
        : DEFAULT_SUMMARY.rollingDays,
    morningStart: hour(morningStart, DEFAULT_SUMMARY.morningStart),
    middayStart: hour(middayStart, DEFAULT_SUMMARY.middayStart),
    eveningStart: hour(eveningStart, DEFAULT_SUMMARY.eveningStart),
    lookbackHours:
      typeof lookbackHours === "number" && Number.isFinite(lookbackHours) && lookbackHours > 0
        ? Math.min(72, Math.round(lookbackHours))
        : DEFAULT_SUMMARY.lookbackHours,
  };
};

const asAccountIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && id !== ""))]
    : [];

const asAiTasks = (value: unknown): AiTasksConfig => {
  if (!value || typeof value !== "object") return { ...DEFAULT_AI_TASKS };
  const { enabled, windowHours, excludedAccounts, events } = value as Record<string, unknown>;
  return {
    enabled: asBoolean(enabled, DEFAULT_AI_TASKS.enabled),
    windowHours:
      typeof windowHours === "number" && Number.isFinite(windowHours) && windowHours >= 1
        ? Math.min(168, Math.round(windowHours))
        : DEFAULT_AI_TASKS.windowHours,
    excludedAccounts: asAccountIds(excludedAccounts),
    events: asBoolean(events, DEFAULT_AI_TASKS.events),
  };
};

export const asSync = (value: unknown): SyncPrefs => {
  if (!value || typeof value !== "object") return { ...DEFAULT_SYNC };
  const { enabled, mails, calendar, kanban } = value as Record<string, unknown>;
  return {
    enabled: asBoolean(enabled, DEFAULT_SYNC.enabled),
    mails: asBoolean(mails, DEFAULT_SYNC.mails),
    calendar: asBoolean(calendar, DEFAULT_SYNC.calendar),
    kanban: asBoolean(kanban, DEFAULT_SYNC.kanban),
  };
};

const asPanes = (value: unknown): InboxPanes => {
  if (!value || typeof value !== "object") return { ...DEFAULT_INBOX_PANES };
  const { rail, list } = value as Record<string, unknown>;
  const width = (raw: unknown, fallback: number) =>
    typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : fallback;
  return {
    rail: width(rail, DEFAULT_INBOX_PANES.rail),
    list: width(list, DEFAULT_INBOX_PANES.list),
  };
};

export const asNotifications = (value: unknown): NotificationPrefs => {
  if (!value || typeof value !== "object") return { ...DEFAULT_NOTIFICATIONS, accounts: {} };
  const { enabled, accounts, calendar, calendarMinutes } = value as Record<string, unknown>;
  return {
    enabled: asBoolean(enabled, DEFAULT_NOTIFICATIONS.enabled),
    accounts: asFlags(accounts),
    calendar: asBoolean(calendar, DEFAULT_NOTIFICATIONS.calendar),
    calendarMinutes:
      typeof calendarMinutes === "number" && Number.isFinite(calendarMinutes) && calendarMinutes >= 0
        ? Math.min(120, Math.round(calendarMinutes))
        : DEFAULT_NOTIFICATIONS.calendarMinutes,
  };
};

export const asUpdates = (value: unknown): UpdatesPrefs => {
  if (!value || typeof value !== "object") return { ...DEFAULT_UPDATES };
  const { autoCheck, intervalHours } = value as Record<string, unknown>;
  return {
    autoCheck: asBoolean(autoCheck, DEFAULT_UPDATES.autoCheck),
    intervalHours:
      typeof intervalHours === "number" && Number.isFinite(intervalHours)
        ? Math.min(168, Math.max(1, Math.round(intervalHours)))
        : DEFAULT_UPDATES.intervalHours,
  };
};

/** Un compte ne reçoit de notification que si le maître et son propre interrupteur sont ouverts. */
export function notificationsForAccount(
  notifications: NotificationPrefs,
  accountId: string | null | undefined,
): boolean {
  if (!notifications.enabled) return false;
  return accountId ? notifications.accounts[accountId] !== false : true;
}

export const asPerimeters = (value: unknown): Record<string, AccountPerimeter> => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, AccountPerimeter> = {};
  for (const [accountId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { mails, calendar, contacts } = entry as Record<string, unknown>;
    if (typeof mails !== "boolean" && typeof calendar !== "boolean" && typeof contacts !== "boolean") {
      continue;
    }
    out[accountId] = {
      mails: asBoolean(mails, DEFAULT_PERIMETER.mails),
      calendar: asBoolean(calendar, DEFAULT_PERIMETER.calendar),
      contacts: asBoolean(contacts, DEFAULT_PERIMETER.contacts),
    };
  }
  return out;
};

/** Périmètre d'un compte ; un compte jamais réglé suit les défauts (migration douce). */
export function perimeterOf(
  perimeters: Record<string, AccountPerimeter>,
  accountId: string | null | undefined,
): AccountPerimeter {
  return (accountId && perimeters[accountId]) || { ...DEFAULT_PERIMETER };
}

/** Listes de chemins IMAP par compte : dossiers masqués comme ordre d'affichage. */
const asPathLists = (value: unknown): Record<string, string[]> => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [accountId, paths] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(paths)) continue;
    const kept = [
      ...new Set(paths.filter((path): path is string => typeof path === "string" && path !== "")),
    ];
    if (kept.length > 0) out[accountId] = kept;
  }
  return out;
};

export const asHiddenFolders = asPathLists;

export const asFolderOrder = asPathLists;

export const DEFAULT_MERGED_FOLDER_LABEL = "Tous";

export type MergedFolderConfig = {
  enabled: boolean;
  label: string;
  folders: string[];
};

export function normalizeMergedFolder(raw: unknown): MergedFolderConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const enabled = typeof entry.enabled === "boolean" ? entry.enabled : false;
  const label =
    typeof entry.label === "string" && entry.label.trim().length > 0
      ? entry.label.trim().slice(0, 40)
      : DEFAULT_MERGED_FOLDER_LABEL;
  const folders = Array.isArray(entry.folders)
    ? Array.from(
        new Set(
          entry.folders
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      )
    : [];
  return { enabled, label, folders };
}

export function asMergedFolders(value: unknown): Record<string, MergedFolderConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, MergedFolderConfig> = {};
  for (const [accountId, raw] of Object.entries(value)) {
    const normalized = normalizeMergedFolder(raw);
    if (normalized) result[accountId] = normalized;
  }
  return result;
}

/** Retourne le dossier fusionné actif d'un compte (activé avec au moins un dossier). */
export function activeMergedFolder(
  mergedFolders: Record<string, MergedFolderConfig>,
  accountId: string,
): MergedFolderConfig | null {
  const entry = mergedFolders[accountId];
  if (!entry || !entry.enabled || entry.folders.length === 0) return null;
  return entry;
}

/** Un dossier masqué l'est pour un compte et un chemin IMAP précis. */
export function isFolderHidden(
  hiddenFolders: Record<string, string[]>,
  accountId: string,
  path: string,
): boolean {
  return (hiddenFolders[accountId] ?? []).includes(path);
}

export function activeSignature(
  signatures: Record<string, AccountSignature>,
  accountId: string,
): string | null {
  const entry = signatures[accountId];
  if (!entry || !entry.enabled || !entry.html.trim()) return null;
  return entry.html;
}

/** Réglage PGP explicite d'un compte ; sans réglage, PGP reste désactivé par défaut. */
export function accountPgp(
  prefs: Pick<Prefs, "pgpEncrypt" | "pgpSign" | "pgpAccounts">,
  accountId: string | null | undefined,
): AccountPgp {
  const entry = accountId ? prefs.pgpAccounts[accountId] : undefined;
  if (entry) return { ...entry };
  return { enabled: false, encrypt: prefs.pgpEncrypt, sign: prefs.pgpSign };
}

/** PGP effectif d'un compte : l'interrupteur maître coupe chiffrement, signature et déchiffrement. */
export function resolvePgp(
  prefs: Pick<Prefs, "pgpEncrypt" | "pgpSign" | "pgpAccounts">,
  accountId: string | null | undefined,
): AccountPgp {
  const entry = accountPgp(prefs, accountId);
  return {
    enabled: entry.enabled,
    encrypt: entry.enabled && entry.encrypt,
    sign: entry.enabled && entry.sign,
  };
}

/** Le document local tel qu'il est rangé : `{}` quand il manque ou qu'il est illisible. */
function readStored(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Relit un document brut champ par champ : une valeur douteuse retombe sur son défaut. */
function parsePrefs(stored: Record<string, unknown>): Prefs {
  const pgpEncrypt = asBoolean(stored.pgpEncrypt, DEFAULTS.pgpEncrypt);
  const pgpSign = asBoolean(stored.pgpSign, DEFAULTS.pgpSign);
  return {
    swipeLeft: asSwipe(stored.swipeLeft, DEFAULTS.swipeLeft),
    swipeRight: asSwipe(stored.swipeRight, DEFAULTS.swipeRight),
    pgpEncrypt,
    pgpSign,
    attachPublicKey: asBoolean(stored.attachPublicKey, DEFAULTS.attachPublicKey),
    mcpConfirmSend: asBoolean(stored.mcpConfirmSend, DEFAULTS.mcpConfirmSend),
    calendarEnabled: asBoolean(stored.calendarEnabled, DEFAULTS.calendarEnabled),
    planningEnabled: asBoolean(stored.planningEnabled, DEFAULTS.planningEnabled),
    mcpEnabled: asFlags(stored.mcpEnabled),
    mcpAlwaysAllow: asFlags(stored.mcpAlwaysAllow),
    signatures: asSignatures(stored.signatures),
    pgpAccounts: asPgpAccounts(stored.pgpAccounts, { encrypt: pgpEncrypt, sign: pgpSign }),
    teamContext: asTeamContext(stored.teamContext),
    llm: asLlm(stored.llm),
    decision: asDecision(stored.decision),
    aiReplyEnabled: asBoolean(stored.aiReplyEnabled, DEFAULTS.aiReplyEnabled),
    summary: asSummary(stored.summary),
    aiTasks: asAiTasks(stored.aiTasks),
    sync: asSync(stored.sync),
    hiddenFolders: asHiddenFolders(stored.hiddenFolders),
    folderOrder: asFolderOrder(stored.folderOrder),
    mergedFolders: asMergedFolders(stored.mergedFolders),
    perimeters: asPerimeters(stored.perimeters),
    notifications: asNotifications(stored.notifications),
    updates: asUpdates(stored.updates),
    threadView: asThreadView(stored.threadView),
    mailDensity: asMailDensity(stored.mailDensity),
    mailPreview: asMailPreview(stored.mailPreview),
    mailPreviewStyle: asMailPreviewStyle(stored.mailPreviewStyle),
    imagesAllowedSenders: asTrustedList(stored.imagesAllowedSenders, false),
    inboxPanes: asPanes(stored.inboxPanes),
    environments: parseEnvironmentsConfig(stored.environments),
    activeEnvironment: parseActiveEnvironment(stored.activeEnvironment),
    kanban: parseKanbanPrefs(stored.kanban),
  };
}

/** Périmètres rangés, lisibles hors React par les sources de l'agenda. */
export function storedPerimeters(): Record<string, AccountPerimeter> {
  return asPerimeters(readStored().perimeters);
}

/** Configuration des environnements, lisible hors React par les calendriers. */
export function storedEnvironments(): EnvironmentsConfig {
  return parseEnvironmentsConfig(readStored().environments);
}

/** Environnement actif résolu, lisible hors React par les calendriers. */
export function storedResolvedEnvironment(now: Date = new Date()): ResolvedEnvironment {
  const stored = readStored();
  return resolveActiveEnvironment(
    parseEnvironmentsConfig(stored.environments),
    parseActiveEnvironment(stored.activeEnvironment),
    now,
  );
}

function read(): Prefs {
  return parsePrefs(readStored());
}

/** Le sous-ensemble qui appartient au serveur : ce qui part dans un PUT. */
function serverSlice(prefs: Prefs): Record<string, unknown> {
  return Object.fromEntries(SERVER_FIELDS.map((field) => [field, prefs[field]]));
}

/** Fusionne un document serveur validé dans l'état courant sans toucher aux champs locaux. */
function withServerFields(current: Prefs, incoming: Record<string, unknown>): Prefs {
  const parsed = parsePrefs({ ...current, ...incoming });
  return Object.assign({ ...current }, serverSlice(parsed));
}

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(read);
  /** Dernier document connu du serveur : ce qui lui a été envoyé, ou ce qu'il a rendu. */
  const serverRef = useRef<string | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  // En webmail le local garde un cache des champs serveur : l'écran ne clignote
  // pas au montage, même si le serveur est lent à répondre.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      /* quota plein : les préférences restent en mémoire */
    }
  }, [prefs]);

  /** Remontée serveur uniquement sur changement local de la part synchronisée (évite la boucle SSE). */
  useEffect(() => {
    if (!mailApi.webmail && !isRemote()) return;
    const document = serverSlice(prefs);
    const serialized = JSON.stringify(document);
    if (serverRef.current === null) {
      serverRef.current = serialized;
      return;
    }
    if (serverRef.current === serialized) return;
    const timer = window.setTimeout(() => {
      const previous = serverRef.current;
      serverRef.current = serialized;
      void mailApi.serverPrefsPut(document).catch((error: unknown) => {
        if (serverRef.current === serialized) serverRef.current = previous;
        console.warn(`préférences non enregistrées sur le serveur : ${errorText(error)}`);
      });
    }, SERVER_PREFS_DELAY);
    return () => window.clearTimeout(timer);
  }, [prefs]);

  /** Vrai en webmail et en remote (poste appairé) où le serveur fait foi. */
  useEffect(() => {
    let stream: { close: () => void } | null = null;
    let closed = false;

    const merge = (incoming: Record<string, unknown>) => {
      const next = withServerFields(prefsRef.current, incoming);
      const serialized = JSON.stringify(serverSlice(next));
      if (serialized === serverRef.current) return;
      prefsRef.current = next;
      serverRef.current = serialized;
      setPrefs(next);
    };

    const reload = async () => {
      try {
        const { prefs: incoming } = await mailApi.serverPrefsGet();
        if (!closed && incoming) merge(incoming);
      } catch (error) {
        console.warn(`préférences du serveur illisibles : ${errorText(error)}`);
      }
    };

    void connectionReady.then(() => {
      if (closed) return;
      if (!mailApi.webmail && !isRemote()) {
        if (prefsRef.current.llm.provider === "vertex") void refreshServerLlmReady();
        return;
      }
      void reload();
      void refreshServerLlmReady();
      stream = subscribeEvents({
        handlers: {
          "prefs-updated": () => void reload(),
          "llm-config-updated": () => void refreshServerLlmReady(),
        },
      });
    });
    return () => {
      closed = true;
      stream?.close();
    };
  }, []);

  useEffect(() => {
    setMcpRights({
      enabled: prefs.mcpEnabled,
      alwaysAllow: prefs.mcpAlwaysAllow,
      confirmSend: prefs.mcpConfirmSend,
    });
  }, [prefs.mcpEnabled, prefs.mcpAlwaysAllow, prefs.mcpConfirmSend]);

  useEffect(() => {
    setUsageSink((usage) => recordUsage(prefs.llm.model, llmDomain(prefs.llm), usage));
    return () => setUsageSink(null);
  }, [prefs.llm.model, prefs.llm.endpoint, prefs.llm.provider]);

  useEffect(() => {
    setDecisionUsageSink((event) =>
      recordDecisionUsage(event.model, event.domain, event.usage, {
        latencyMs: event.latencyMs,
        energyJoules: event.energyJoules,
      }),
    );
    return () => setDecisionUsageSink(null);
  }, []);

  useEffect(() => {
    if (prefs.llm.provider !== "copilot") return;
    void refreshCopilotSession().catch(() => undefined);
  }, [prefs.llm.provider]);

  /** Démo vitrine : les réglages s'affichent mais ne s'écrivent pas. */
  const write = useCallback((update: (current: Prefs) => Prefs) => {
    if (demoReadOnly) return;
    setPrefs(update);
  }, []);

  const patch = useCallback(
    <K extends keyof Prefs>(key: K, value: Prefs[K]) => write((current) => ({ ...current, [key]: value })),
    [write],
  );

  const setSwipe = useCallback(
    (side: "left" | "right", action: SwipeActionId) =>
      patch(side === "left" ? "swipeLeft" : "swipeRight", action),
    [patch],
  );
  const setAttachPublicKey = useCallback((value: boolean) => patch("attachPublicKey", value), [patch]);
  const setCalendarEnabled = useCallback((value: boolean) => patch("calendarEnabled", value), [patch]);
  const setPlanningEnabled = useCallback((value: boolean) => patch("planningEnabled", value), [patch]);
  const setMcpEnabled = useCallback(
    (serverId: string, value: boolean) =>
      write((current) => ({
        ...current,
        mcpEnabled: { ...current.mcpEnabled, [serverId]: value },
      })),
    [],
  );
  const setMcpAlwaysAllow = useCallback(
    (type: string, value: boolean) =>
      write((current) => ({
        ...current,
        mcpAlwaysAllow: { ...current.mcpAlwaysAllow, [type]: value },
      })),
    [],
  );
  const resetMcpAllowances = useCallback(
    () => write((current) => ({ ...current, mcpAlwaysAllow: {}, mcpConfirmSend: DEFAULTS.mcpConfirmSend })),
    [],
  );
  const setSignature = useCallback(
    (accountId: string, patch: Partial<AccountSignature>) =>
      write((current) => ({
        ...current,
        signatures: {
          ...current.signatures,
          [accountId]: { ...(current.signatures[accountId] ?? { html: "", enabled: true }), ...patch },
        },
      })),
    [],
  );

  const setAccountPgp = useCallback(
    (accountId: string, patch: Partial<AccountPgp>) =>
      write((current) => ({
        ...current,
        pgpAccounts: {
          ...current.pgpAccounts,
          [accountId]: { ...accountPgp(current, accountId), ...patch },
        },
      })),
    [],
  );

  const setTeamContext = useCallback(
    (accountId: string, value: AccountTeamContext) =>
      write((current) => ({
        ...current,
        teamContext: { ...current.teamContext, [accountId]: value },
      })),
    [],
  );

  const setLlm = useCallback(
    (patch: Partial<LlmConfig>) =>
      write((current) => ({ ...current, llm: { ...current.llm, ...patch } })),
    [],
  );

  const setDecision = useCallback(
    (patch: Partial<DecisionConfig>) =>
      write((current) => ({ ...current, decision: { ...current.decision, ...patch } })),
    [],
  );

  const setAiReplyEnabled = useCallback((value: boolean) => patch("aiReplyEnabled", value), [patch]);

  const setSummary = useCallback(
    (patch: Partial<SummaryConfig>) =>
      write((current) => ({ ...current, summary: { ...current.summary, ...patch } })),
    [],
  );

  const setAiTasks = useCallback(
    (patch: Partial<AiTasksConfig>) =>
      write((current) => ({ ...current, aiTasks: { ...current.aiTasks, ...patch } })),
    [],
  );

  const setSync = useCallback(
    (patch: Partial<SyncPrefs>) =>
      write((current) => ({ ...current, sync: { ...current.sync, ...patch } })),
    [],
  );

  const setFolderHidden = useCallback(
    (accountId: string, path: string, hidden: boolean) =>
      write((current) => {
        const own = current.hiddenFolders[accountId] ?? [];
        const next = hidden
          ? own.includes(path)
            ? own
            : [...own, path]
          : own.filter((entry) => entry !== path);
        const hiddenFolders = { ...current.hiddenFolders };
        if (next.length === 0) delete hiddenFolders[accountId];
        else hiddenFolders[accountId] = next;
        return { ...current, hiddenFolders };
      }),
    [],
  );

  const setFolderOrder = useCallback(
    (accountId: string, paths: string[]) =>
      write((current) => {
        const folderOrder = { ...current.folderOrder };
        if (paths.length === 0) delete folderOrder[accountId];
        else folderOrder[accountId] = paths;
        return { ...current, folderOrder };
      }),
    [],
  );

  const setMergedFolder = useCallback(
    (accountId: string, config: MergedFolderConfig | null) =>
      write((current) => {
        const mergedFolders = { ...current.mergedFolders };
        const normalized = config ? normalizeMergedFolder(config) : null;
        if (!normalized) delete mergedFolders[accountId];
        else mergedFolders[accountId] = normalized;
        return { ...current, mergedFolders };
      }),
    [],
  );

  const setAccountPerimeter = useCallback(
    (accountId: string, patch: Partial<AccountPerimeter>) =>
      write((current) => ({
        ...current,
        perimeters: {
          ...current.perimeters,
          [accountId]: { ...perimeterOf(current.perimeters, accountId), ...patch },
        },
      })),
    [],
  );

  useEffect(() => {
    window.dispatchEvent(new Event(PERIMETER_EVENT));
  }, [prefs.perimeters]);

  const setNotifications = useCallback(
    (patch: Partial<NotificationPrefs>) =>
      write((current) => ({ ...current, notifications: { ...current.notifications, ...patch } })),
    [],
  );

  const setUpdates = useCallback(
    (patch: Partial<UpdatesPrefs>) =>
      write((current) => ({ ...current, updates: { ...current.updates, ...patch } })),
    [],
  );

  const setAccountNotification = useCallback(
    (accountId: string, value: boolean) =>
      write((current) => ({
        ...current,
        notifications: {
          ...current.notifications,
          accounts: { ...current.notifications.accounts, [accountId]: value },
        },
      })),
    [],
  );

  const setThreadView = useCallback((value: ThreadView) => patch("threadView", value), [patch]);

  const setMailDensity = useCallback((value: MailDensity) => patch("mailDensity", value), [patch]);

  const setMailPreview = useCallback((value: MailPreview) => patch("mailPreview", value), [patch]);

  const setMailPreviewStyle = useCallback(
    (value: MailPreviewStyle) => patch("mailPreviewStyle", value),
    [patch],
  );

  const setImagesAllowedSenders = useCallback(
    (value: string[]) => patch("imagesAllowedSenders", asTrustedList(value, false)),
    [patch],
  );

  const setInboxPanes = useCallback(
    (patch: Partial<InboxPanes>) =>
      write((current) => ({ ...current, inboxPanes: { ...current.inboxPanes, ...patch } })),
    [],
  );

  // Horloge légère uniquement quand la bascule automatique par créneaux est active :
  // recalcule à la transition suivante (plafonnée à 60 s pour encaisser une mise en veille).
  const [envClock, setEnvClock] = useState<number>(() => Date.now());
  const scheduleActive = hasActiveSchedule(prefs.environments);
  const resolvedEnvironment = useMemo(
    () => resolveActiveEnvironment(prefs.environments, prefs.activeEnvironment, new Date(envClock)),
    [prefs.environments, prefs.activeEnvironment, envClock],
  );

  useEffect(() => {
    if (!scheduleActive) return;
    const nextAt = resolvedEnvironment.nextTransitionAt;
    const delay =
      nextAt !== null ? Math.max(1_000, Math.min(60_000, nextAt - Date.now() + 250)) : 60_000;
    const checkTransition = () => {
      const now = Date.now();
      const next = resolveActiveEnvironment(prefs.environments, prefs.activeEnvironment, new Date(now));
      if (
        next.id !== resolvedEnvironment.id ||
        next.nextTransitionAt !== resolvedEnvironment.nextTransitionAt
      ) {
        setEnvClock(now);
      } else {
        scheduleNext();
      }
    };
    let timer = 0;
    const scheduleNext = () => {
      window.clearTimeout(timer);
      const wait =
        nextAt !== null ? Math.max(1_000, Math.min(60_000, nextAt - Date.now() + 250)) : 60_000;
      timer = window.setTimeout(checkTransition, wait);
    };
    timer = window.setTimeout(checkTransition, delay);
    const refresh = () => {
      if (document.visibilityState !== "hidden") checkTransition();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [
    scheduleActive,
    prefs.environments,
    prefs.activeEnvironment,
    resolvedEnvironment.id,
    resolvedEnvironment.nextTransitionAt,
    envClock,
  ]);

  useEffect(() => {
    window.dispatchEvent(new Event(ENVIRONMENTS_EVENT));
  }, [prefs.environments, resolvedEnvironment.id]);

  const setEnvironments = useCallback(
    (next: EnvironmentsConfig | ((current: EnvironmentsConfig) => EnvironmentsConfig)) =>
      write((current) => ({
        ...current,
        environments: typeof next === "function" ? next(current.environments) : next,
      })),
    [write],
  );

  const selectEnvironment = useCallback(
    (id: string) => {
      const now = new Date();
      setEnvClock(now.getTime());
      write((current) => ({
        ...current,
        activeEnvironment: buildManualSelection(current.environments, id, now),
      }));
    },
    [write],
  );

  const resumeEnvironmentSchedule = useCallback(() => {
    const now = new Date();
    setEnvClock(now.getTime());
    write((current) => ({
      ...current,
      activeEnvironment: { id: current.activeEnvironment.id },
    }));
  }, [write]);

  const cycleEnvironment = useCallback(() => {
    const now = new Date();
    setEnvClock(now.getTime());
    write((current) => {
      if (!current.environments.enabled || current.environments.items.length === 0) return current;
      const resolved = resolveActiveEnvironment(current.environments, current.activeEnvironment, now);
      const ids = current.environments.items.map((item) => item.id);
      const idx = ids.indexOf(resolved.id);
      const nextId = idx === -1 ? ids[0] : ids[(idx + 1) % ids.length];
      return {
        ...current,
        activeEnvironment: buildManualSelection(current.environments, nextId, now),
      };
    });
  }, [write]);

  const setKanban = useCallback(
    (next: Partial<KanbanPrefs> | ((current: KanbanPrefs) => KanbanPrefs)) =>
      write((current) => ({
        ...current,
        kanban: parseKanbanPrefs(
          typeof next === "function" ? next(current.kanban) : { ...current.kanban, ...next },
        ),
      })),
    [write],
  );

  const resetKanban = useCallback(
    () =>
      write((current) => ({
        ...current,
        kanban: parseKanbanPrefs(undefined),
      })),
    [write],
  );

  const value = useMemo<PrefsContextValue>(
    () => ({
      ...prefs,
      resolvedEnvironment,
      setSwipe,
      setAttachPublicKey,
      setCalendarEnabled,
      setPlanningEnabled,
      setMcpEnabled,
      setMcpAlwaysAllow,
      resetMcpAllowances,
      setSignature,
      setAccountPgp,
      setTeamContext,
      setLlm,
      setDecision,
      setAiReplyEnabled,
      setSummary,
      setAiTasks,
      setSync,
      setFolderHidden,
      setFolderOrder,
      setMergedFolder,
      setAccountPerimeter,
      setNotifications,
      setUpdates,
      setAccountNotification,
      setThreadView,
      setMailDensity,
      setMailPreview,
      setMailPreviewStyle,
      setImagesAllowedSenders,
      setInboxPanes,
      setKanban,
      resetKanban,
      setEnvironments,
      selectEnvironment,
      resumeEnvironmentSchedule,
      cycleEnvironment,
    }),
    [
      prefs,
      resolvedEnvironment,
      setSwipe,
      setAttachPublicKey,
      setCalendarEnabled,
      setPlanningEnabled,
      setMcpEnabled,
      setMcpAlwaysAllow,
      resetMcpAllowances,
      setSignature,
      setAccountPgp,
      setTeamContext,
      setLlm,
      setDecision,
      setAiReplyEnabled,
      setSummary,
      setAiTasks,
      setSync,
      setFolderHidden,
      setFolderOrder,
      setMergedFolder,
      setAccountPerimeter,
      setNotifications,
      setUpdates,
      setAccountNotification,
      setThreadView,
      setMailDensity,
      setMailPreview,
      setMailPreviewStyle,
      setImagesAllowedSenders,
      setInboxPanes,
      setKanban,
      resetKanban,
      setEnvironments,
      selectEnvironment,
      resumeEnvironmentSchedule,
      cycleEnvironment,
    ],
  );

  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs() {
  const context = useContext(PrefsContext);
  if (!context) throw new Error("usePrefs must be used inside <PrefsProvider>");
  return context;
}
