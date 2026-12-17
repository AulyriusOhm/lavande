import { connectionReady, isRemote, remoteServerUrl, subscribeConnection } from "@/lib/connection";
import { READ_ONLY_NOTICE, demoReadOnly } from "@/lib/demo-mode";
import { remoteFetch, withTimeout } from "@/lib/fetch";
import type { AnalyseResult } from "@/lib/analyse";
import type { CalendarEvent } from "@/lib/calendar";
import type { CalendarDef } from "@/lib/calendars";
import type { CleanupReview } from "@/lib/decision-db";
import { searchParams } from "@/lib/search-query";
import type { SearchFilter } from "@/lib/search-query";
import type { SummaryPeriodId, SummaryResult } from "@/lib/summary";
import type { MailSuggestion, Task } from "@/lib/tasks";

/**
 * Client HTTP du démon mail local (`lavande-maild`).
 *
 * Le contrat est celui exposé par `crates/mail-api` : les corps sont les
 * structures de `crates/mail-core/src/model.rs`, sérialisées telles quelles.
 */

export type Encryption = "tls" | "start_tls" | "plain";

export type ApiFolderRole =
  | "inbox"
  | "sent"
  | "drafts"
  | "archive"
  | "trash"
  | "spam"
  | "other";

export type ApiPgpState = "none" | "signed" | "encrypted";

export type BackupScope = {
  accounts: boolean;
  account_ids?: string[] | null;
  llm: boolean;
  decision: boolean;
  calendars: boolean;
  planning: boolean;
  pgp: boolean;
  prefs: boolean;
  mail_cache: boolean;
};

export type MergeStrategy = "merge" | "replace";

export type BackupSourceKind = "local" | "server";

export type BackupInventoryAccount = {
  id: string;
  label: string;
  email: string;
  auth_kind: "password" | "oauth2" | string;
  oauth_provider?: "google" | "microsoft" | "custom" | string | null;
  client_id?: string | null;
  needs_reauth: boolean;
};

export type BackupInventory = {
  source_kind: BackupSourceKind;
  public_url: string;
  oauth_providers: string[];
  accounts: BackupInventoryAccount[];
  has_llm: boolean;
  llm_provider?: string | null;
  has_decision: boolean;
  custom_categories_count: number;
  calendar_sources_count: number;
  calendar_definitions_count: number;
  planning_tasks_count: number;
  planning_suggestions_count: number;
  planning_events_count: number;
  pgp_keys_count: number;
  has_prefs: boolean;
  mail_cache_messages: number;
  mail_cache_bytes: number;
};

export type InspectedBackupAccount = {
  id: string;
  label: string;
  email: string;
  auth_kind: string;
  oauth_provider?: string | null;
  already_exists: boolean;
  needs_reauth_on_target: boolean;
  reauth_reason?: string | null;
};

export type BundleInspection = {
  version: number;
  created_at: string;
  app_version: string;
  source_kind: BackupSourceKind;
  source_public_url?: string | null;
  accounts: InspectedBackupAccount[];
  has_llm: boolean;
  has_decision: boolean;
  custom_categories_count: number;
  calendar_sources_count: number;
  calendar_definitions_count: number;
  planning_tasks_count: number;
  planning_suggestions_count: number;
  planning_events_count: number;
  pgp_keys_count: number;
  has_prefs: boolean;
  has_mail_cache: boolean;
  mail_cache_messages: number;
  mail_cache_bytes: number;
};

export type BackupReauthNotice = {
  id: string;
  label: string;
  email: string;
  oauth_provider?: string | null;
  reason: string;
};

export type ClientBackupData = {
  prefs?: Record<string, unknown>;
  llm?: {
    config: {
      endpoint: string;
      model: string;
      provider: "custom" | "openai" | "copilot";
      copilotClientId?: string;
    };
    api_key?: string;
  };
  calendar_definitions?: CalendarDef[];
  planning?: {
    tasks: Record<string, unknown>[];
    suggestions: Record<string, unknown>[];
    events: Record<string, unknown>[];
  };
};

export type BackupImportReport = {
  accounts_imported: number;
  accounts_updated: number;
  accounts_skipped: number;
  accounts_needing_reauth: BackupReauthNotice[];
  llm_imported: boolean;
  decision_imported: boolean;
  calendar_sources_imported: number;
  calendar_definitions_imported: number;
  planning_tasks_imported: number;
  planning_suggestions_imported: number;
  planning_events_imported: number;
  pgp_keys_imported: number;
  prefs_imported: boolean;
  mail_cache_restored: boolean;
  client_restore?: ClientBackupData | null;
};

export type BackupScheduleConfig = {
  enabled: boolean;
  interval_hours: number;
  retention: number;
  directory?: string | null;
  scope: BackupScope;
  last_run_at?: string | null;
  last_error?: string | null;
};

export type PublicBackupSchedule = {
  config: BackupScheduleConfig;
  has_passphrase: boolean;
  resolved_directory: string;
};

export type BackupFileInfo = {
  filename: string;
  size_bytes: number;
  created_at: string;
};

export type LavandeBundle = {
  version: number;
  created_at: string;
  app_version: string;
  source_kind: BackupSourceKind;
  source_public_url?: string | null;
  sections: Record<string, unknown>;
};

export type ApiErrorKind =
  | "config"
  | "auth"
  | "imap"
  | "smtp"
  | "tls"
  | "oauth"
  | "oauth_revoked"
  | "store"
  | "mime"
  | "calendar"
  | "caldav"
  | "carddav"
  | "soap"
  | "zimbra";

export type ApiEndpoint = {
  host: string;
  port: number;
  encryption: Encryption;
};

export type ApiAddress = {
  name: string | null;
  email: string;
};

export type ApiFlags = {
  unread: boolean;
  starred: boolean;
  answered: boolean;
};

export type ApiAttachment = {
  filename: string;
  mime: string;
  size: number;
  inline: boolean;
};

export type ApiPgpDetail = {
  verified: boolean | null;
  signer: string | null;
  decrypted: boolean;
  error: string | null;
};

export type ApiMessage = {
  account_id: string;
  folder_path: string;
  uid: number;
  uidvalidity: number;
  thread_id: string;
  message_id: string | null;
  in_reply_to: string | null;
  references: string[];
  from: ApiAddress;
  to: ApiAddress[];
  cc: ApiAddress[];
  subject: string;
  date: string | null;
  flags: ApiFlags;
  size: number;
  pgp: ApiPgpState;
  pgp_detail?: ApiPgpDetail | null;
  preview: string;
  body_text: string | null;
  body_html: string | null;
  attachments: ApiAttachment[];
};

export type ApiThread = {
  id: string;
  account_id: string;
  messages: ApiMessage[];
  primary: ApiMessage;
  count: number;
  unread: number;
  starred: boolean;
  encrypted: number;
  attachments: number;
  participants: string[];
  subject: string;
  preview: string;
  sent_reply?: ApiMessage | null;
};

export type ApiFolder = {
  account_id: string;
  path: string;
  name: string;
  role: ApiFolderRole;
  uidvalidity: number;
  uidnext: number;
  last_sync_at: string | null;
  /** Délimiteur de hiérarchie IMAP ; `null` quand le serveur n'en publie pas. */
  delimiter?: string | null;
};

export type ApiFolderCount = {
  path: string;
  total: number;
  unread: number;
};

/** Un contact déduit du courrier échangé, tous comptes fusionnés. */
export type ApiContact = {
  email: string;
  name: string | null;
  received: number;
  sent: number;
  last_seen: string | null;
};

export type ApiAccount = {
  id: string;
  label: string;
  email: string;
  username: string;
  imap: ApiEndpoint;
  smtp: ApiEndpoint;
  folders: number;
  /** `null` : tous les dossiers à rôle connu ; `[]` : aucun. */
  synced_folders?: string[] | null;
  /** `null`/absent : la réception (INBOX + dossiers perso) ; `[]` : aucun. */
  ai_folders?: string[] | null;
  /** Interrupteur PGP du compte : `false` laisse les corps chiffrés fermés. */
  pgp?: boolean;
  /** Le refresh token a été refusé : le consentement OAuth est à refaire. */
  needs_reauth?: boolean;
  auth_kind?: "password" | "oauth2";
};

export type ZimbraFilterCondition = "anyof" | "allof";

export type ZimbraFilterComparison =
  | "contains"
  | "notcontains"
  | "is"
  | "notis"
  | "matches"
  | "notmatches";

export type ZimbraAddressPart = "all" | "localpart" | "domain";

export type ZimbraFilterTest =
  | { kind: "header"; header: string; comparison: ZimbraFilterComparison; value: string }
  | {
      kind: "address";
      header: string;
      part: ZimbraAddressPart;
      comparison: ZimbraFilterComparison;
      value: string;
    }
  | { kind: "size"; comparison: "over" | "under"; size: string }
  | { kind: "date"; comparison: "before" | "after"; date: string };

export type ZimbraFilterAction =
  | { kind: "keep" }
  | { kind: "discard" }
  | { kind: "stop" }
  | { kind: "file_into"; folder_path: string }
  | { kind: "tag"; tag_name: string }
  | { kind: "flag"; flag_name: string }
  | { kind: "redirect"; address: string };

/** Une règle de filtrage du serveur. `read_only` marque celles que le démon ne réécrit pas. */
export type ZimbraFilter = {
  name: string;
  active: boolean;
  condition: ZimbraFilterCondition;
  tests: ZimbraFilterTest[];
  actions: ZimbraFilterAction[];
  read_only: boolean;
};

/** Une règle telle que le formulaire l'envoie : `read_only` ne vient que du serveur. */
export type ZimbraFilterInput = Omit<ZimbraFilter, "read_only">;

export type ZimbraFilterChange =
  | { action: "add" | "modify"; rule: ZimbraFilterInput }
  | { action: "delete"; rule: { name: string } };

/** Une collection CalDAV d'un compte ou d'une source : `href` est son URL. */
export type CaldavCollection = {
  href: string;
  name: string;
  description?: string;
  color?: string;
};

/** Un créneau de disponibilité d'un invité, en millisecondes depuis l'époque. */
export type ZimbraFreeBusySlot = {
  start: number;
  end: number;
  status: "busy" | "tentative" | "free" | "out" | "unknown";
};

export type ZimbraFreeBusyUser = {
  email: string;
  slots: ZimbraFreeBusySlot[];
};

/** Une étiquette du compte Zimbra : `color` est le numéro du serveur (0 = aucune). */
export type ZimbraTag = {
  id: string;
  name: string;
  color: number;
  count?: number;
};

/** Une entrée de l'annuaire d'entreprise : un contact, une liste de diffusion ou une ressource. */
export type ZimbraGalEntry = {
  email: string;
  name: string;
  kind: "contact" | "group";
};

/** Réponse d'absence : le serveur la garde, le démon l'écrit avec son mot de passe. */
export type ZimbraVacation = {
  enabled: boolean;
  message: string;
  from?: string | null;
  until?: string | null;
};

export type ApiHealth = {
  status: string;
  version: string;
  public_url?: string;
  oauth_providers?: string[];
};

export type FolderReport = {
  folder_path: string;
  inserted: number;
  flags_updated: number;
  removed: number;
  uidvalidity_changed: boolean;
  uidnext: number;
};

export type SyncResult = {
  reports: FolderReport[];
};

export type NewAccount = {
  id: string;
  label: string;
  email: string;
  username: string;
  imap: ApiEndpoint;
  smtp: ApiEndpoint;
  auth: { kind: "password"; password: string };
  /** `null`/absent : dossiers à rôle connu ; `[]` : aucun ; liste : ces chemins-là. */
  synced_folders?: string[] | null;
};

export type DiscoverySource =
  | "ispdb"
  | "autoconfig"
  | "well_known"
  | "dns_srv"
  | "mx"
  | "guess";

export type ApiDiscoveryEndpoint = ApiEndpoint & { username: string };

export type ApiOAuthStart = {
  session: string;
  auth_url: string;
  redirect_uri: string;
};

export type ApiOAuthStatus = {
  status: "pending" | "code_received" | "done" | "failed";
  account_id?: string;
  error?: string;
};

/**
 * Device code flow : l'utilisateur saisit un code sur la page du fournisseur,
 * aucune adresse de retour n'est à déclarer (webmail, poste distant).
 */
export type DeviceStartResponse = {
  session: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
};

export type DevicePollResponse = {
  status: "pending" | "done" | "failed";
  account_id?: string;
  error?: string;
};

/** Device flow GitHub Copilot : le démon garde les jetons, le front ne voit que le code. */
export type ApiCopilotStart = {
  session: string;
  verification_uri: string;
  user_code: string;
  interval: number;
  expires_in: number;
};

export type ApiCopilotStatus = {
  status: "pending" | "done" | "failed" | "expired";
  interval: number;
  error?: string;
  login?: string | null;
};

export type ApiCopilotSession = { connected: boolean; login: string | null };

export type ApiCopilotModel = { id: string; name: string };

export type AiChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type AiToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type AiToolCall = {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string | Record<string, unknown>;
  };
};

/**
 * Corps de `/ai/chat` : la forme OpenAI brute (`messages`), ou le dialogue que
 * le serveur compose lui-même (`system` puis `user`). Modèle et fournisseur
 * omis laissent le serveur appliquer sa configuration (`llm.json`).
 */
export type AiChatInput = {
  model?: string;
  messages?: AiChatMessage[];
  system?: string;
  user?: string;
  provider?: ApiLlmProvider;
  temperature?: number;
  max_tokens?: number;
  tools?: AiToolDefinition[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
};

export type AiChatReply = {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: AiToolCall[];
    };
  }[];
  usage?: unknown;
};

/** Mêmes trois valeurs que `LlmProvider` du front (le serveur les nomme ainsi). */
export type ApiLlmProvider = "custom" | "openai" | "copilot";

/** Réglages du fournisseur LLM côté serveur, sans la clé : elle reste au coffre. */
export type ApiLlmConfig = {
  endpoint: string;
  model: string;
  provider: ApiLlmProvider;
  copilotClientId?: string;
};

export type ApiPublicLlmConfig = {
  config: ApiLlmConfig;
  has_api_key: boolean;
  ready: boolean;
};

export type ApiLlmConfigUpdate = {
  config: ApiLlmConfig;
  api_key?: string;
  clear_api_key?: boolean;
};

export type ApiLlmModel = { id: string; name: string };

/** Un échec d'appel revient ici (`ok: false`) : tester un réglage n'est pas une erreur HTTP. */
export type ApiLlmProbeReply = {
  ok: boolean;
  model?: string;
  latency_ms?: number;
  error?: string;
};

/** Jetons consommés par le modèle depuis le démarrage du serveur. */
export type ApiAiStats = { prompt: number; completion: number; since_restart: boolean };

/**
 * Résumé d'une portée : `period` omis laisse le serveur appliquer la plage
 * courante de ses propres réglages (`prefs.summary`), `force` refait la passe
 * même quand son cache est valide.
 */
export type ServerSummaryParams = {
  account?: string;
  period?: SummaryPeriodId;
  force?: boolean;
  context?: string;
};

/** Analyse à la demande : le serveur relit le mail dans son store et son cache d'agenda. */
export type ServerAnalyseParams = {
  account: string;
  folder: string;
  uid: number;
  team?: string;
  style?: string;
  conversation?: string;
};

export type ServerAssistParams = {
  account: string;
  folder: string;
  uid: number;
  brief: string;
  team?: string;
  style?: string;
};

export type OAuthStartInput = {
  provider: "google" | "microsoft" | "custom";
  email: string;
  label: string;
  id?: string;
  imap: ApiEndpoint;
  smtp: ApiEndpoint;
  client_id?: string;
  client_secret?: string;
  scope?: string;
  token_endpoint?: string;
  auth_endpoint?: string;
};

export type LiveMail = {
  id: string;
  account: string;
  label: string;
  subject: string;
  from: string;
  date: number | null;
  unread: boolean;
  message_id?: string | null;
  decision_category?: string;
  decision_urgency?: number;
  category?: string;
  urgency?: number;
  should_notify?: boolean;
  totp_code?: string;
  totp_service?: string;
};

export type LiveEvent = {
  type: string;
  account_id: string;
  folder_path: string;
  report?: { folder_path: string; inserted: number; flags_updated: number; removed: number };
  new_mails?: LiveMail[];
};

export type ApiDiscovery = {
  found: boolean;
  source: DiscoverySource | null;
  url?: string;
  provider?: string;
  display_name?: string;
  incoming?: ApiDiscoveryEndpoint;
  outgoing?: ApiDiscoveryEndpoint;
  auth?: ("password" | "oauth2")[];
  reason?: string;
};

export type FlagsInput = {
  folder_path: string;
  uid: number;
  unread: boolean;
  starred: boolean;
};

export type MoveInput = {
  from_path: string;
  uid: number;
  to_path: string;
};

export type DeleteInput = {
  folder_path: string;
  uid: number;
};

export type PurgeInput = {
  folder_path: string;
};

export type PurgeResult = {
  removed: number;
};

export type FlagsBulkInput = {
  folder_path: string;
  uids: number[];
  unread: boolean;
  starred: boolean;
};

export type MoveBulkInput = {
  from_path: string;
  uids: number[];
  to_path: string;
};

export type DeleteBulkInput = {
  folder_path: string;
  uids: number[];
};

export type ApiDecisionThresholds = {
  llm_escalate: number;
  category: number;
  security: number;
  folder: number;
};

export type ApiCustomCategory = {
  id: string;
  name: string;
  description: string;
  color: string;
  exclude_from_priority: boolean;
  allow_notifications: boolean;
  cleanup_eligible: boolean;
  folder?: string;
};

export type ApiDecisionConfig = {
  enabled: boolean;
  provider: "neuralwatt" | "baseten" | "jev" | "google" | "custom";
  protocol: "systemone" | "jev" | "google";
  endpoint: string;
  model: string;
  auth_header: "bearer" | "api_key" | "x_goog_api_key" | "none";
  thresholds: ApiDecisionThresholds;
  custom_categories: ApiCustomCategory[];
  default_inbox_filter: string;
  notif_mode: "all" | "smart" | "urgent_only";
  pre_send_guard: boolean;
  totp_popup: boolean;
  spam_enabled: boolean;
  trusted_senders: string[];
  trusted_domains: string[];
  /** Mails les plus récents passés au modèle de décision (10 à 200). */
  recent_mail_count: number;
  /** Réglage explicite de notification par tag (vrai = notifie, faux = muet). */
  notif_tags?: Record<string, boolean>;
  /** Corps des mails récents préchargés après la synchro (0 à 500, 0 = jamais). */
  preload_body_count?: number;
  /** Anti-spam & phishing Rspamd local (opt-in). */
  rspamd_enabled?: boolean;
  rspamd_url?: string;
  rspamd_threshold?: number;
  rspamd_move_to_spam?: boolean;
  rspamd_phishing_alerts?: boolean;
  rspamd_learn_on_move?: boolean;
};

export type ApiRspamdProbeReply = {
  ok: boolean;
  url: string;
  controller_ok: boolean;
  controller_url: string;
  latency_ms: number | null;
  scored_count: number;
  spam_count: number;
  phishing_count: number;
  error: string | null;
};

export type ApiDecisionPublicConfig = ApiDecisionConfig & {
  has_api_key: boolean;
  ready: boolean;
};

export type ApiDecisionConfigUpdate = ApiDecisionConfig & {
  api_key?: string;
  clear_api_key?: boolean;
};

export type ApiDecisionProbeInput = {
  provider?: ApiDecisionConfig["provider"];
  protocol?: ApiDecisionConfig["protocol"];
  endpoint?: string;
  model?: string;
  auth_header?: ApiDecisionConfig["auth_header"];
  api_key?: string;
};

export type ApiDecisionUsage = {
  prompt_tokens: number;
  completion_tokens: number;
};

export type ApiDecisionEnergy = {
  energy_joules: number;
  energy_kwh: number;
  avg_power_watts: number;
  duration_seconds: number;
};

export type ApiDecisionProbeReply = {
  ok: boolean;
  model: string;
  latency_ms: number;
  answer: number;
  usage: ApiDecisionUsage;
  energy?: ApiDecisionEnergy;
};

export type ApiDecisionDecideInput = {
  state: unknown;
  questions: Record<string, unknown>;
  timeout_ms?: number;
};

export type ApiDecisionOutput = {
  model: string;
  answers: Record<
    string,
    {
      type: string;
      choice?: string;
      noul?: number;
      score?: number;
      probabilities?: Record<string, number>;
      confidence?: number;
    }
  >;
  usage: ApiDecisionUsage;
  energy?: ApiDecisionEnergy;
  latency_ms: number;
};

export type ApiMailDecision = {
  account_id: string;
  folder_path: string;
  uid: number;
  message_id?: string | null;
  content_hash: string;
  schema_version: number;
  model: string;
  description?: string | null;
  category: string;
  category_conf: number;
  category_probs: Record<string, number>;
  urgency: number;
  needs_reply: number;
  has_task: number;
  has_event: number;
  security: string;
  security_conf: number;
  cleanup_score: number;
  assignee?: string | null;
  assignee_conf?: number | null;
  totp_code?: string | null;
  totp_service?: string | null;
  suggested_folder?: string | null;
  suggested_folder_conf?: number | null;
  decided_at: number;
  source: "local" | "synced" | string;
};

export type ApiTriageBatchInput = {
  targets: { account_id: string; folder_path: string; uid: number }[];
  team_members?: string[];
  force?: boolean;
};

export type ApiTriageBatchReply = {
  results: {
    decision: ApiMailDecision;
    cached: boolean;
    usage?: ApiDecisionUsage;
    energy?: ApiDecisionEnergy;
    latency_ms?: number;
  }[];
  errors: string[];
};

/** Ce qu'une synchronisation du carnet CardDAV a rapporté. */
export type CarddavSyncReport = {
  /** Adresses retenues du carnet. */
  count: number;
  /** Cartes illisibles, ignorées. */
  skipped: number;
};

/** Corps HTML relu à la demande, images distantes comprises (déjà assaini par le service). */
export type HtmlImages = {
  html: string;
};

/**
 * Un `VEVENT` tel que le démon le projette : jour et heures murales, une entrée
 * par occurrence. `recurrence_id` distingue les occurrences d'une même série.
 */
export type ExternalEvent = {
  uid: string | null;
  title: string;
  date: string;
  start: string | null;
  end: string | null;
  all_day: boolean;
  timezone: string | null;
  location: string | null;
  description: string | null;
  recurring: boolean;
  /** Instant UTC du créneau de l'occurrence (`AAAAMMJJTHHMMSSZ`) ; absent hors série. */
  recurrence_id?: string | null;
  /** Adresse de l'organisateur, `mailto:` retiré. */
  organizer?: string | null;
  /** Adresses des invités, `mailto:` retiré. */
  attendees?: string[] | null;
  etag?: string | null;
  source: string | null;
};

/** Qui convie un événement reçu (`ORGANIZER` du VEVENT iTIP). */
export type InvitationParty = {
  name: string | null;
  email: string;
};

/** Un invité d'une invitation, avec la réponse qu'il a donnée. */
export type InvitationGuest = {
  email: string;
  name: string | null;
  /** `NEEDS-ACTION`, `ACCEPTED`, `TENTATIVE`, `DECLINED`… */
  partstat: string;
  role: string | null;
};

/** La pièce `text/calendar` d'un message, telle que le démon la projette. */
export type Invitation = {
  /** `REQUEST`, `CANCEL`, `REPLY`… : `REQUEST` quand le producteur l'a omis. */
  method: string | null;
  uid: string | null;
  summary: string;
  date: string;
  start: string | null;
  end: string | null;
  all_day: boolean;
  timezone: string | null;
  organizer: InvitationParty | null;
  attendees: InvitationGuest[];
  sequence: number | null;
};

/** Les trois réponses qu'un lecteur peut donner, en `PARTSTAT`. */
export type RsvpStatus = "ACCEPTED" | "TENTATIVE" | "DECLINED";

/** Comment la réponse est partie : serveur CalDAV, ou mail à l'organisateur. */
export type RsvpOutcome = {
  via: "caldav" | "mail";
  invitation: Invitation;
};

/** Un événement que le démon vient d'écrire : ses champs et l'etag de la ressource. */
export type WrittenExternalEvent = ExternalEvent & { etag?: string | null };

/** Champs éditables d'un événement CalDAV ; `start` absent : journée entière. */
export type CaldavEventInput = {
  title: string;
  date: string;
  start?: string;
  end?: string;
  location?: string;
  description?: string;
  /** Invités : le démon écrit `ORGANIZER`/`ATTENDEE`, le serveur envoie les invitations. */
  attendees?: string[];
  /** ETag détenu par l'appelant : un etag périmé est refusé par le serveur (412). */
  etag?: string;
};

/** `content` (fichier) ou `url` (abonnement) : jamais les deux. */
export type IcsImport = {
  content?: string;
  url?: string;
  source?: string;
};

/** Une source CalDAV rangée par le démon : les identifiants restent dans son coffre, jamais ici. */
export type CaldavSource = {
  id: string;
  name: string;
  url: string;
  calendar_href?: string;
  /** Compte mail dont la source emprunte les identifiants (agenda Zimbra). */
  account_id?: string;
};

/** Un calendrier du compte Google connecté : le démon le relit avec son refresh token. */
export type GoogleCalendar = {
  id: string;
  summary: string;
  description?: string | null;
  /** Calendrier principal du compte (agenda par défaut) : auto-ajouté à la connexion. */
  primary?: boolean;
};

/** Fenêtre demandée à Google, en RFC 3339 ; absente, c'est Google qui la choisit. */
export type GoogleEventsInput = {
  calendar_id: string;
  time_min?: string;
  time_max?: string;
};

/**
 * Une source du cache d'agenda du serveur : un CalDAV de `calendars.json` (son
 * identifiant), un calendrier Google (`google:<compte>:<calendrier>`) ou un
 * abonnement ICS (`ics:<id de la définition>`).
 */
export type ServerCalendarSource = {
  id: string;
  name: string;
  kind: "caldav" | "google" | "ics";
  /** Secondes Unix de la dernière relecture réussie : le client en déduit l'âge. */
  refreshed_at: number;
  events: ExternalEvent[];
};

/** Le cache d'agenda tel que `calendar_poller` le tient, ICS compris. */
export type ServerCalendarCache = { sources: ServerCalendarSource[] };

/**
 * Secrets de la synchronisation E2EE : ils vivent dans le coffre du démon
 * (trousseau système ou fichier chiffré), plus dans le `localStorage` du front.
 * `null` : le coffre n'en a pas encore.
 */
export type SyncDeviceKey = { private_key: string | null };

export type SyncAccountToken = { token: string | null };

/** Les identifiants ne voyagent qu'une fois, à la création de la source. */
export type CaldavSourceInput = {
  url: string;
  username: string;
  password: string;
  name?: string;
  calendar_href?: string;
};

export type SendInput = {
  to: ApiAddress[];
  cc: ApiAddress[];
  bcc: ApiAddress[];
  subject: string;
  text: string;
  html?: string;
  pgp_encrypt?: boolean;
  pgp_sign?: boolean;
  in_reply_to?: string;
  references?: string[];
  attachments?: { filename: string; mime: string; data_base64: string }[];
};

/** Appareil appairé au serveur : les dates sont des secondes Unix. */
export type ServerDevice = {
  id: string;
  name: string;
  kind: "pc" | "android";
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
};

/** Code d'appairage à usage unique ; `qr_payload` s'encode tel quel dans le QR. */
export type ServerPairing = {
  code: string;
  expires_at: number;
  ttl_seconds: number;
  qr_payload: string;
};

/** Qui parle au serveur : une session OIDC, un appareil appairé ou le démon local. */
export type ServerMe = {
  mode: string;
  auth: "session" | "device" | "daemon";
};

/** `kind` reprend les familles du serveur ; `network` et `timeout` viennent du client. */
export type FailureKind = ApiErrorKind | "network" | "timeout";

/**
 * Une suggestion telle que le serveur la garde : le statut et la tâche promue
 * s'ajoutent aux champs du front, que le serveur ne relit pas.
 */
export type ServerSuggestion = MailSuggestion & {
  status: "pending" | "accepted" | "dismissed";
  task_id?: string;
};

export class ApiError extends Error {
  readonly kind: FailureKind;
  readonly status: number;

  constructor(message: string, kind: FailureKind, status: number) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}

const inShell = typeof window !== "undefined" && ("isTauri" in window || "__TAURI_INTERNALS__" in window);

/** Dans la coquille Tauri (desktop/mobile) le démon est embarqué sur la boucle locale. */
const LOCAL_BASE = "http://127.0.0.1:8790/api";

/**
 * Base des appels : le serveur appairé en mode remote, le démon embarqué dans la
 * coquille locale, le proxy du site en webmail. Synchrone : l'appelant a déjà
 * attendu `connectionReady`.
 */
function base(): string {
  const remote = isRemote() ? remoteServerUrl() : null;
  if (remote !== null) return `${remote}/api`;
  return inShell ? LOCAL_BASE : `${import.meta.env.BASE_URL}api`;
}

/** Base de l'API une fois le mode connu, pour les flux qui n'utilisent pas `request`. */
export async function apiBase(): Promise<string> {
  await connectionReady;
  return base();
}

/**
 * Webmail servi par lavande-server : la session vit dans un cookie OIDC posé
 * par le serveur, le front ne porte aucun jeton. Jamais dans la coquille Tauri.
 */
export const isWebmail = !inShell && import.meta.env.VITE_WEBMAIL === "1";
/**
 * Une seule redirection par fenêtre : si /auth/login échoue aussi (OIDC non
 * configuré côté serveur), l'erreur reste affichée au lieu de boucler.
 */
const LOGIN_REDIRECT_WINDOW = 10_000;
let lastLoginRedirect = 0;

/**
 * Un 401 en webmail = session absente ou expirée : on notifie `WebmailAuthGate`
 * qui affiche l'écran de connexion locale ou redirige vers `/auth/login` si
 * seul OIDC est configuré.
 */
function loginRedirect(error: ApiError): ApiError {
  if (!isWebmail || error.status !== 401 || error.kind !== "auth") return error;
  const now = Date.now();
  if (now - lastLoginRedirect < LOGIN_REDIRECT_WINDOW) return error;
  lastLoginRedirect = now;
  window.dispatchEvent(new Event("lavande:auth-required"));
  return error;
}
const SHORT_TIMEOUT = 15_000;
const LONG_TIMEOUT = 180_000;
/** Le démon borne un appel Copilot à 60 s : la marge laisse la réponse arriver. */
const AI_TIMEOUT = 90_000;

/**
 * Jeton porté par les appels. En remote c'est le jeton d'appareil `lvd_` rendu
 * par l'appairage ; dans la coquille locale, le jeton du démon que la commande
 * Rust lit dans le répertoire de données ; en webmail, rien : le proxy (Vite ou
 * nginx) s'en charge et la session vit dans un cookie.
 */
let tokenCache: { command: string; token: Promise<string> } | null = null;
subscribeConnection(() => {
  tokenCache = null;
});
export async function apiToken(): Promise<string> {
  await connectionReady;
  const remote = isRemote();
  if (!remote && !inShell) return "";
  const command = remote ? "device_token" : "mail_daemon_token";
  if (tokenCache?.command !== command) {
    // Le mode peut changer par appairage : le cache suit la commande, pas le mode.
    tokenCache = {
      command,
      token: import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke<string>(command))
        .catch((error: unknown) => {
          tokenCache = null;
          throw error;
        }),
    };
  }
  return tokenCache.token;
}

const KINDS: readonly ApiErrorKind[] = [
  "config",
  "auth",
  "imap",
  "smtp",
  "tls",
  "oauth",
  "oauth_revoked",
  "store",
  "mime",
  "calendar",
  "caldav",
  "carddav",
  "soap",
  "zimbra",
];

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  timeout?: number;
  signal?: AbortSignal;
};

function isErrorKind(value: unknown): value is ApiErrorKind {
  return typeof value === "string" && KINDS.some((kind) => kind === value);
}

async function envelope(response: Response): Promise<ApiError> {
  let message = `le service a répondu ${response.status}`;
  let kind: ApiErrorKind = "config";
  try {
    const payload: unknown = await response.json();
    if (payload && typeof payload === "object") {
      const { error, kind: raw } = payload as { error?: unknown; kind?: unknown };
      if (typeof error === "string" && error.trim()) message = error;
      if (isErrorKind(raw)) kind = raw;
    }
  } catch {
    message = `${message} (${response.statusText || "sans corps"})`;
  }
  return new ApiError(message, kind, response.status);
}

function transport(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    const label = isRemote() || isWebmail ? "le serveur mail" : "le service mail local";
    return new ApiError(`délai dépassé : ${label} ne répond pas`, "timeout", 0);
  }
  return new ApiError(error instanceof Error ? error.message : "échec réseau", "network", 0);
}

const GET_RETRY_DELAYS_MS = [250, 750] as const;

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("requête annulée", "AbortError"));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("requête annulée", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isTransientNetworkError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 502 || error.status === 503 || error.status === 504;
  }
  if (error instanceof DOMException && error.name === "AbortError") return false;
  return true;
}

async function daemonFetch<T>(
  path: string,
  options: RequestOptions,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  if (demoReadOnly) throw new ApiError(READ_ONLY_NOTICE, "config", 0);
  await connectionReady;
  const controller = new AbortController();
  const relay = () => controller.abort();
  if (options.signal?.aborted) relay();
  else options.signal?.addEventListener("abort", relay);

  const method = (options.method ?? "GET").toUpperCase();
  const maxRetries =
    method === "GET" || method === "HEAD" ? GET_RETRY_DELAYS_MS.length : 0;

  const run = async (): Promise<T> => {
    const token = await apiToken();
    const headers: Record<string, string> = {};
    if (token) headers["authorization"] = `Bearer ${token}`;
    const url = `${base()}${path}`;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const request: RequestInit = {
      method,
      headers,
      body: JSON.stringify(options.body),
      signal: controller.signal,
    };
    // En remote le serveur est d'une autre origine que le webview : le fetch du
    // webview échouerait sur le CORS, la requête part donc côté Rust. Les
    // lectures idempotentes tolèrent deux courtes reprises sur coupure réseau
    // transitoire ou redémarrage du service (démarrage démon, 502/503/504,
    // sortie de veille Android, bascule Wi-Fi/4G, reset TLS).
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = isRemote() ? await remoteFetch(url, request) : await fetch(url, request);
        if (!response.ok) throw await envelope(response);
        return await consume(response);
      } catch (error) {
        if (
          attempt >= maxRetries ||
          controller.signal.aborted ||
          !isTransientNetworkError(error)
        ) {
          throw error;
        }
        await sleepAbortable(GET_RETRY_DELAYS_MS[attempt], controller.signal);
      }
    }
  };

  try {
    return await withTimeout(run(), options.timeout ?? SHORT_TIMEOUT, () => controller.abort());
  } catch (error) {
    throw loginRedirect(transport(error));
  } finally {
    options.signal?.removeEventListener("abort", relay);
  }
}

const inFlightGets = new Map<string, Promise<unknown>>();

subscribeConnection((reason) => {
  if (reason === "change") inFlightGets.clear();
});

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  if (method === "GET" && !options.signal) {
    await connectionReady;
    const key = `${base()}${path}`;
    const existing = inFlightGets.get(key);
    if (existing) return existing as Promise<T>;
    const pending = daemonFetch(path, options, async (response) => {
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }).finally(() => {
      if (inFlightGets.get(key) === pending) inFlightGets.delete(key);
    });
    inFlightGets.set(key, pending);
    return pending;
  }
  return daemonFetch(path, options, async (response) => {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  });
}

/** Même jeton et même enveloppe d'erreur, mais le corps reste binaire. */
async function requestBlob(path: string, options: RequestOptions = {}): Promise<Blob> {
  return daemonFetch(path, options, (response) => response.blob());
}

const accountPath = (id: string) => `/accounts/${encodeURIComponent(id)}`;

export const mailApi = {
  /**
   * Le webmail parle à lavande-server : seuls ses réglages partent sur
   * `/api/prefs`, que le démon embarqué ne sert pas. Faux dans la coquille.
   */
  webmail: isWebmail,

  health: () => request<ApiHealth>("/health"),

  accounts: () => request<ApiAccount[]>("/accounts"),

  discover: (email: string) =>
    request<ApiDiscovery>(`/discover?email=${encodeURIComponent(email)}`, { timeout: 20_000 }),

  createAccount: (input: NewAccount) =>
    request<ApiAccount>("/accounts", { method: "POST", body: input }),

  /** Connexion testée, dossiers listés : rien n'est créé côté démon. */
  previewFolders: (input: NewAccount) =>
    request<ApiFolder[]>("/accounts/preview", { method: "POST", body: input, timeout: LONG_TIMEOUT }),


  renameAccount: (id: string, label: string) =>
    request<ApiAccount | void>(accountPath(id), { method: "PATCH", body: { label } }),

  /** Met à jour le mot de passe d'un compte existant après test IMAP côté service. */
  updateAccountPassword: (id: string, password: string, username?: string) =>
    request<ApiAccount>(`${accountPath(id)}/password`, {
      method: "PATCH",
      body: username?.trim() ? { password, username: username.trim() } : { password },
      timeout: LONG_TIMEOUT,
    }),

  /** `null` : tous les dossiers à rôle connu ; `[]` : aucun. */
  setSyncFolders: (id: string, folders: string[] | null) =>
    request<ApiAccount>(`${accountPath(id)}/sync-folders`, {
      method: "PATCH",
      body: { folders },
    }),

  /** Dossiers analysés par l'IA : `null` = réception (INBOX + dossiers perso), `[]` = aucun. */
  setAiFolders: (id: string, folders: string[] | null) =>
    request<ApiAccount>(`${accountPath(id)}/ai-folders`, {
      method: "PATCH",
      body: { folders },
    }),

  /**
   * Interrupteur PGP du compte. Fermé, le démon ne déchiffre plus rien pour lui
   * et efface de la base ce qui avait été déchiffré de messages chiffrés.
   */
  setAccountPgp: (id: string, enabled: boolean) =>
    request<ApiAccount>(`${accountPath(id)}/pgp`, { method: "PATCH", body: { enabled } }),

  deleteAccount: (id: string) => request<void>(accountPath(id), { method: "DELETE" }),

  folders: (id: string) => request<ApiFolder[]>(`${accountPath(id)}/folders`),

  /** Purge le cache local d'un dossier ; le prochain sync le relit sur le serveur. */
  desyncFolder: (id: string, folderPath: string) =>
    request<void>(`${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/local`, {
      method: "DELETE",
    }),

  /** Supprime un dossier personnalisé : le serveur d'abord, le cache local ensuite. */
  deleteFolder: (id: string, folderPath: string) =>
    request<void>(`${accountPath(id)}/folders/${encodeURIComponent(folderPath)}`, {
      method: "DELETE",
    }),

  folderCounts: (id: string) => request<ApiFolderCount[]>(`${accountPath(id)}/folder-counts`),

  /** Carnet déduit du courrier échangé : `q` filtre le nom ou l'adresse, vide pour tout. */
  contacts: (query = "", limit = 20) =>
    request<ApiContact[]>(`/contacts?q=${encodeURIComponent(query)}&limit=${limit}`),

  sync: (id: string, folderPath?: string) =>
    request<SyncResult>(`${accountPath(id)}/sync`, {
      method: "POST",
      body: folderPath === undefined ? {} : { folder_path: folderPath },
      timeout: LONG_TIMEOUT,
    }),

  threads: (id: string, folderPath: string, limit = 100, offset = 0) =>
    request<ApiThread[]>(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/threads?limit=${limit}&offset=${offset}`,
    ),

  /**
   * Les aperçus manquants d'une liste : le démon relit les messages concernés
   * sur le serveur et ne rend que ceux qu'il a pu remplir.
   */
  previews: (id: string, folderPath: string, uids: number[]) =>
    request<{ uid: number; preview: string }[]>(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/previews`,
      { method: "POST", body: { uids }, timeout: LONG_TIMEOUT },
    ),

  /** Le fil complet, tous dossiers du compte confondus : corps compris en base seulement. */
  thread: (id: string, threadId: string) =>
    request<ApiThread>(`${accountPath(id)}/threads/${encodeURIComponent(threadId)}`),

  search: (id: string, query: string, limit = 50, filter: SearchFilter & { offset?: number } = {}) =>
    request<ApiMessage[]>(`${accountPath(id)}/search?${searchParams(query, limit, filter)}`),

  message: (id: string, folderPath: string, uid: number) =>
    request<ApiMessage>(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/messages/${uid}?fetch_body=true`,
      { timeout: LONG_TIMEOUT },
    ),

  /** Lit le carnet CardDAV du compte (annuaire Zimbra) dans la liste des contacts. */
  syncCarddav: (id: string) =>
    request<CarddavSyncReport>(`${accountPath(id)}/carddav/sync`, {
      method: "POST",
      body: {},
      timeout: LONG_TIMEOUT,
    }),

  /** L'invitation iTIP du message (`null` quand il n'en porte pas). */
  invitation: (id: string, folderPath: string, uid: number) =>
    request<Invitation | null>(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/messages/${uid}/invitation`,
      { timeout: LONG_TIMEOUT },
    ),

  /** Répond à une invitation : CalDAV d'abord, mail à l'organisateur en repli. */
  rsvp: (id: string, folderPath: string, uid: number, status: RsvpStatus) =>
    request<RsvpOutcome>(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/messages/${uid}/invitation/rsvp`,
      { method: "POST", body: { status }, timeout: LONG_TIMEOUT },
    ),

  /** Les octets d'une pièce jointe : le démon les relit sur le serveur IMAP. */
  attachment: (id: string, folderPath: string, uid: number, index: number) =>
    requestBlob(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/messages/${uid}/attachments/${index}`,
      { timeout: LONG_TIMEOUT },
    ),

  /**
   * Le corps HTML relu sur le serveur, images distantes comprises : masquées par
   * défaut, elles ne s'affichent que sur ce choix explicite. Le service renvoie
   * un markup ré-assaini (même liste blanche, plus `img` en http(s)).
   */
  htmlImages: (id: string, folderPath: string, uid: number) =>
    request<HtmlImages>(
      `${accountPath(id)}/folders/${encodeURIComponent(folderPath)}/messages/${uid}/html-images`,
      { timeout: LONG_TIMEOUT },
    ),

  setFlags: (id: string, input: FlagsInput) =>
    request<void>(`${accountPath(id)}/flags`, { method: "POST", body: input }),

  move: (id: string, input: MoveInput) =>
    request<void>(`${accountPath(id)}/move`, { method: "POST", body: input }),

  deleteMessage: (id: string, input: DeleteInput) =>
    request<void>(`${accountPath(id)}/delete`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  purgeFolder: (id: string, input: PurgeInput) =>
    request<PurgeResult>(`${accountPath(id)}/purge`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  bulkFlags: (id: string, input: FlagsBulkInput) =>
    request<void>(`${accountPath(id)}/flags-bulk`, { method: "POST", body: input }),

  bulkMove: (id: string, input: MoveBulkInput) =>
    request<void>(`${accountPath(id)}/move-bulk`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  bulkDelete: (id: string, input: DeleteBulkInput) =>
    request<void>(`${accountPath(id)}/delete-bulk`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /** Lecture seule : le démon analyse le fichier ou télécharge l'URL, rien n'est enregistré chez lui. */
  importIcs: (input: IcsImport) =>
    request<ExternalEvent[]>("/calendars/ics", {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  caldavSources: () => request<CaldavSource[]>("/calendars/caldav/sources"),

  /** Le démon teste la connexion avant de ranger la source ; le mot de passe ne revient jamais. */
  addCaldavSource: (input: CaldavSourceInput) =>
    request<CaldavSource>("/calendars/caldav/sources", {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /** Agenda d'un compte mail connecté (Zimbra) : le démon lit son CalDAV avec le mot de passe du compte. */
  addCaldavSourceFromAccount: (accountId: string, calendarHref?: string) =>
    request<CaldavSource>("/calendars/caldav/sources/from-account", {
      method: "POST",
      body: calendarHref ? { account_id: accountId, calendar_href: calendarHref } : { account_id: accountId },
      timeout: LONG_TIMEOUT,
    }),

  /** Collections d'un serveur CalDAV : les identifiants passent dans le corps. */
  caldavCollections: (input: { url: string; username: string; password: string }) =>
    request<CaldavCollection[]>("/calendars/caldav/collections", {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /** Collections du serveur CalDAV d'un compte : le mot de passe reste au coffre. */
  accountCaldavCollections: (id: string) =>
    request<CaldavCollection[]>(`/accounts/${encodeURIComponent(id)}/caldav/collections`, {
      timeout: LONG_TIMEOUT,
    }),

  /** Collections du serveur d'une source déjà rangée, relues avec ses identifiants. */
  sourceCaldavCollections: (id: string) =>
    request<CaldavCollection[]>(`/calendars/caldav/sources/${encodeURIComponent(id)}/collections`, {
      timeout: LONG_TIMEOUT,
    }),

  /** Change la collection d'une source ; `null` relit tous les calendriers découverts. */
  updateCaldavSource: (id: string, input: { calendar_href: string | null }) =>
    request<CaldavSource>(`/calendars/caldav/sources/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  removeCaldavSource: (id: string) =>
    request<void>(`/calendars/caldav/sources/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /** Lecture seule : le démon relit la source avec ses propres identifiants. */
  caldavSourceEvents: (id: string) =>
    request<ExternalEvent[]>(`/calendars/caldav/sources/${encodeURIComponent(id)}/events`, {
      method: "POST",
      timeout: LONG_TIMEOUT,
    }),

  /** Écriture : le démon signe la requête avec les identifiants de son coffre. */
  caldavCreateEvent: (sourceId: string, input: CaldavEventInput) =>
    request<WrittenExternalEvent>(
      `/calendars/caldav/sources/${encodeURIComponent(sourceId)}/events/create`,
      { method: "POST", body: input, timeout: LONG_TIMEOUT },
    ),

  caldavUpdateEvent: (sourceId: string, uid: string, input: CaldavEventInput) =>
    request<WrittenExternalEvent>(
      `/calendars/caldav/sources/${encodeURIComponent(sourceId)}/events/${encodeURIComponent(uid)}`,
      { method: "PUT", body: input, timeout: LONG_TIMEOUT },
    ),

  /** `etag` connu rend la suppression conditionnelle : un serveur qui a bougé répond 412. */
  caldavDeleteEvent: (sourceId: string, uid: string, etag?: string) =>
    request<void>(
      `/calendars/caldav/sources/${encodeURIComponent(sourceId)}/events/${encodeURIComponent(uid)}${
        etag ? `?etag=${encodeURIComponent(etag)}` : ""
      }`,
      { method: "DELETE", timeout: LONG_TIMEOUT },
    ),

  /** Le compte doit être connecté en OAuth2 Google : aucun identifiant ne passe ici. */
  googleCalendars: (accountId: string) =>
    request<GoogleCalendar[]>(`/calendars/google/${encodeURIComponent(accountId)}/calendars`, {
      timeout: LONG_TIMEOUT,
    }),

  /** Lecture seule : le refresh token du compte reste au démon. */
  googleEvents: (accountId: string, input: GoogleEventsInput) =>
    request<ExternalEvent[]>(`/calendars/google/${encodeURIComponent(accountId)}/events`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /**
   * En webmail : le cache d'agenda du serveur, lu sans réseau. Ailleurs la route
   * n'existe pas — le client relit lui-même ses sources.
   */
  serverCalendarEvents: () => request<ServerCalendarCache>("/calendar/events"),

  /** Relit toutes les sources du serveur maintenant ; le cache est ensuite à relire. */
  serverCalendarRefresh: () =>
    request<{ refreshed: number }>("/calendar/refresh", {
      method: "POST",
      timeout: LONG_TIMEOUT,
    }),

  /** Les définitions que le serveur tient : `[]` sur un serveur neuf. */
  serverCalendarDefinitionsGet: () =>
    request<{ definitions: CalendarDef[]; initialized?: boolean }>("/calendar/definitions"),

  /** Remplace la liste entière : le serveur publie `calendars-updated` s'il l'a changée. */
  serverCalendarDefinitionsPut: (definitions: CalendarDef[]) =>
    request<{ definitions: CalendarDef[] }>("/calendar/definitions", {
      method: "PUT",
      body: { definitions },
    }),

  oauthStart: (input: OAuthStartInput) =>
    request<ApiOAuthStart>("/oauth/start", { method: "POST", body: input }),

  /** Même corps que `oauthStart`, sans redirection : le serveur rend le code à saisir. */
  oauthDeviceStart: (input: OAuthStartInput) =>
    request<DeviceStartResponse>("/oauth/device/start", { method: "POST", body: input }),

  /** `done` porte l'identifiant du compte créé par le serveur ; `pending` invite à réessayer. */
  oauthDevicePoll: (session: string) =>
    request<DevicePollResponse>("/oauth/device/poll", { method: "POST", body: { session } }),

  /** Nouveau consentement pour un compte déjà connecté : le refresh token est remplacé. */
  oauthReconnect: (accountId: string) =>
    request<ApiOAuthStart>("/oauth/reconnect", { method: "POST", body: { account_id: accountId } }),

  /** Réautorisation par flux appareil (Microsoft, sans redirect URI). */
  oauthDeviceReconnect: (accountId: string) =>
    request<DeviceStartResponse>("/oauth/device/reconnect", {
      method: "POST",
      body: { account_id: accountId },
    }),

  syncDeviceKey: () => request<SyncDeviceKey>("/sync/secrets/device"),

  setSyncDeviceKey: (privateKey: string) =>
    request<void>("/sync/secrets/device", { method: "PUT", body: { private_key: privateKey } }),

  syncAccountToken: (accountId: string) =>
    request<SyncAccountToken>(`/sync/secrets/accounts/${encodeURIComponent(accountId)}`),

  setSyncAccountToken: (accountId: string, token: string) =>
    request<void>(`/sync/secrets/accounts/${encodeURIComponent(accountId)}`, {
      method: "PUT",
      body: { token },
    }),

  deleteSyncAccountToken: (accountId: string) =>
    request<void>(`/sync/secrets/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" }),

  oauthStatus: (session: string) =>
    request<ApiOAuthStatus>(`/oauth/status?session=${encodeURIComponent(session)}`),

  copilotStart: (clientId?: string) =>
    request<ApiCopilotStart>("/ai/copilot/start", {
      method: "POST",
      body: clientId?.trim() ? { client_id: clientId.trim() } : {},
    }),

  copilotStatus: (session: string) =>
    request<ApiCopilotStatus>(`/ai/copilot/status?session=${encodeURIComponent(session)}`),

  /** Jamais de jeton : seulement le drapeau et le login GitHub. */
  copilotSession: () => request<ApiCopilotSession>("/ai/copilot/session"),

  /** Modèles que l'abonnement Copilot du compte connecté peut réellement servir. */
  copilotModels: () => request<ApiCopilotModel[]>("/ai/copilot/models"),

  copilotLogout: () => request<{ ok: boolean }>("/ai/copilot/logout", { method: "POST" }),

  /** Réponse au format OpenAI, obtenue par le proxy du démon. */
  aiChat: (input: AiChatInput, signal?: AbortSignal) =>
    request<AiChatReply>("/ai/chat", { method: "POST", body: input, timeout: AI_TIMEOUT, signal }),

  /**
   * Fournisseur LLM du serveur (Phase 4) : le front webmail n'a ni endpoint ni
   * clé à tenir, il lit les réglages publics et laisse `ready` faire foi.
   */
  serverLlmConfig: () => request<ApiPublicLlmConfig>("/ai/llm/config"),

  serverLlmPutConfig: (payload: ApiLlmConfigUpdate) =>
    request<ApiPublicLlmConfig>("/ai/llm/config", { method: "PUT", body: payload }),

  /** Test de connexion côté serveur, borné à 20 s ; l'échec revient dans `ok`. */
  serverLlmProbe: () =>
    request<ApiLlmProbeReply>("/ai/llm/probe", { method: "POST", timeout: AI_TIMEOUT }),

  /** Modèles du fournisseur réglé côté serveur ; liste vide quand il n'en propose aucun. */
  serverLlmModels: () => request<ApiLlmModel[]>("/ai/llm/models", { timeout: AI_TIMEOUT }),

  /** Le résumé de la portée demandée : hybrid, LLM, décisions et cache sont côté serveur. */
  serverSummary: (params: ServerSummaryParams = {}) =>
    request<SummaryResult>("/ai/summary", { method: "POST", body: params, timeout: AI_TIMEOUT }),

  serverAnalyse: (params: ServerAnalyseParams) =>
    request<AnalyseResult>("/ai/analyse", {
      method: "POST",
      body: params,
      timeout: AI_TIMEOUT,
    }),

  /** Rédaction d'une réponse en une phrase de consigne : le brouillon revient brut. */
  serverAssist: (params: ServerAssistParams) =>
    request<{ text: string }>("/ai/assist", {
      method: "POST",
      body: params,
      timeout: AI_TIMEOUT,
    }),

  /** `phrase` vaut `null` quand le serveur n'a pas de modèle : le client garde son aperçu. */
  serverDescription: (params: { account: string; folder: string; uid: number }) =>
    request<{ phrase: string | null }>("/ai/description", {
      method: "POST",
      body: params,
      timeout: AI_TIMEOUT,
    }),

  serverAiStats: () => request<ApiAiStats>("/ai/stats"),

  /** Choix du mode Nettoyage et expéditeurs protégés : le serveur en est la source. */
  serverCleanupReviews: () => request<CleanupReview[]>("/ai/cleanup/reviews"),

  serverPutCleanupReview: (review: CleanupReview) =>
    request<CleanupReview>("/ai/cleanup/reviews", { method: "POST", body: review }),

  serverDeleteCleanupReview: (mailKey: string) =>
    request<void>(`/ai/cleanup/reviews?mailKey=${encodeURIComponent(mailKey)}`, {
      method: "DELETE",
    }),

  serverProtectedSenders: () => request<string[]>("/ai/cleanup/protected-senders"),

  serverSetSenderProtected: (sender: string, protectedFlag: boolean) =>
    request<{ sender: string; protected: boolean }>("/ai/cleanup/protected-senders", {
      method: "PUT",
      body: { sender, protected: protectedFlag },
    }),

  /** Configuration du modèle de décision (Système 1) côté démon : la clé reste au trousseau. */
  decisionConfig: () => request<ApiDecisionPublicConfig>("/ai/decision/config"),

  saveDecisionConfig: (input: ApiDecisionConfigUpdate) =>
    request<ApiDecisionPublicConfig>("/ai/decision/config", { method: "PUT", body: input }),

  decisionProbe: (input: ApiDecisionProbeInput = {}) =>
    request<ApiDecisionProbeReply>("/ai/decision/probe", {
      method: "POST",
      body: input,
      timeout: AI_TIMEOUT,
    }),

  rspamdProbe: (input: { url?: string; threshold?: number } = {}) =>
    request<ApiRspamdProbeReply>("/ai/rspamd/probe", {
      method: "POST",
      body: input,
      timeout: 30_000,
    }),

  decisionDecide: (input: ApiDecisionDecideInput, signal?: AbortSignal) =>
    request<ApiDecisionOutput>("/ai/decision/decide", {
      method: "POST",
      body: input,
      timeout: AI_TIMEOUT,
      signal,
    }),

  listDecisions: (params?: { accountId?: string; folderPath?: string; limit?: number }) => {
    const query = new URLSearchParams();
    if (params?.accountId) query.set("account_id", params.accountId);
    if (params?.folderPath) query.set("folder_path", params.folderPath);
    if (params?.limit) query.set("limit", String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return request<ApiMailDecision[]>(`/ai/decisions${suffix}`);
  },

  clearDecisions: (accountId?: string) =>
    request<{ removed: number }>(
      accountId ? `/ai/decisions?account_id=${encodeURIComponent(accountId)}` : "/ai/decisions",
      { method: "DELETE" },
    ),

  triageDecisions: (input: ApiTriageBatchInput) =>
    request<ApiTriageBatchReply>("/ai/decisions/triage", {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  importDecisions: (decisions: ApiMailDecision[]) =>
    request<{ imported: number; skipped: number }>("/ai/decisions/import", {
      method: "POST",
      body: { decisions },
    }),

  oauthComplete: (session: string) =>
    request<ApiOAuthStatus>("/oauth/complete", {
      method: "POST",
      body: { session },
      timeout: LONG_TIMEOUT,
    }),

  /** Sonde Zimbra : GetInfo du serveur. Un échec = le compte n'est pas Zimbra. */
  zimbraInfo: (id: string) =>
    request<unknown>(`${accountPath(id)}/zimbra/info`, { timeout: LONG_TIMEOUT }),

  /** Filtres du serveur Zimbra du compte : le serveur en est la seule source. */
  zimbraFilters: (id: string) =>
    request<ZimbraFilter[]>(`${accountPath(id)}/zimbra/filters`, { timeout: LONG_TIMEOUT }),

  /** Le démon relit la liste, l'amende, puis renvoie la liste entière au serveur. */
  zimbraModifyFilter: (id: string, change: ZimbraFilterChange) =>
    request<void>(`${accountPath(id)}/zimbra/filters`, {
      method: "POST",
      body: change,
      timeout: LONG_TIMEOUT,
    }),

  zimbraVacation: (id: string) =>
    request<ZimbraVacation>(`${accountPath(id)}/zimbra/vacation`, { timeout: LONG_TIMEOUT }),

  zimbraSetVacation: (id: string, vacation: ZimbraVacation) =>
    request<void>(`${accountPath(id)}/zimbra/vacation`, {
      method: "PUT",
      body: vacation,
      timeout: LONG_TIMEOUT,
    }),

  /** Étiquettes du compte, telles que le serveur les garde. */
  zimbraTags: (id: string) =>
    request<ZimbraTag[]>(`${accountPath(id)}/zimbra/tags`, { timeout: LONG_TIMEOUT }),

  zimbraCreateTag: (id: string, input: { name: string; color: number }) =>
    request<ZimbraTag>(`${accountPath(id)}/zimbra/tags`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  zimbraModifyTag: (id: string, tagId: string, input: { name?: string; color?: number }) =>
    request<void>(`${accountPath(id)}/zimbra/tags/${encodeURIComponent(tagId)}`, {
      method: "PATCH",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  zimbraDeleteTag: (id: string, tagId: string) =>
    request<void>(`${accountPath(id)}/zimbra/tags/${encodeURIComponent(tagId)}`, {
      method: "DELETE",
      timeout: LONG_TIMEOUT,
    }),

  /** Étiquettes d'un message : le démon le retrouve par son `Message-ID`. */
  zimbraMessageTags: (id: string, folder: string, uid: number) =>
    request<ZimbraTag[]>(
      `${accountPath(id)}/zimbra/message-tags?folder=${encodeURIComponent(folder)}&uid=${uid}`,
      { timeout: LONG_TIMEOUT },
    ),

  /** Pose ou retire une étiquette, et rend les étiquettes du message après coup. */
  zimbraTagMessage: (id: string, input: { folder: string; uid: number; tag_id: string; add: boolean }) =>
    request<ZimbraTag[]>(`${accountPath(id)}/zimbra/message-tags`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /** Annuaire de l'entreprise (GAL) : contacts, listes de diffusion, ressources. */
  zimbraGal: (id: string, query: string, limit = 8) =>
    request<ZimbraGalEntry[]>(
      `${accountPath(id)}/zimbra/gal?q=${encodeURIComponent(query)}&limit=${limit}`,
      { timeout: LONG_TIMEOUT },
    ),

  /** Disponibilités des invités : le serveur Zimbra du compte répond pour ses agendas. */
  zimbraFreeBusy: (id: string, input: { emails: string[]; from: number; to: number }) =>
    request<ZimbraFreeBusyUser[]>(`${accountPath(id)}/zimbra/freebusy`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /** Appareils appairés au serveur — la session webmail ne voit que les siens. */
  serverDevices: () => request<{ devices: ServerDevice[] }>("/server/devices"),

  /** Révoque l'appareil ; le serveur ferme aussi son flux SSE. */
  serverRevokeDevice: (id: string) =>
    request<void>(`/server/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /** Code à usage unique, valable trois minutes, à saisir sur PC ou Android. */
  serverPairingCreate: () =>
    request<ServerPairing>("/server/pairing/create", { method: "POST", body: {} }),

  /** Mode et nature de l'authentification de la session courante. */
  serverMe: () => request<ServerMe>("/server/me"),

  /** Réglages partagés entre les appareils de l'utilisateur ; `{}` sur un serveur neuf. */
  serverPrefsGet: () => request<{ prefs: Record<string, unknown> }>("/prefs"),

  /** Remplace le document entier : le dernier client qui écrit gagne, sans fusion partielle. */
  serverPrefsPut: (prefs: Record<string, unknown>) =>
    request<{ prefs: Record<string, unknown> }>("/prefs", { method: "PUT", body: { prefs } }),

  /**
   * Planification (Phase 3 pour les tâches et suggestions, Phase 5 pour les
   * rendez-vous) : le serveur garde le JSON du front tel quel, le Webmail lit et
   * écrit donc sa planification sans passer par le moteur CRDT.
   */
  planningTasks: () => request<{ tasks: Task[] }>("/planning/tasks"),

  /** Corps = tâche entière, `id` du corps égal au chemin (sinon `400 config`). */
  planningPutTask: (task: Task) =>
    request<{ task: Task }>(`/planning/tasks/${encodeURIComponent(task.id)}`, {
      method: "PUT",
      body: task,
    }),

  planningDeleteTask: (id: string) =>
    request<void>(`/planning/tasks/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /** Toutes les suggestions avec leur statut ; le front n'affiche que `pending`. */
  planningSuggestions: () =>
    request<{ suggestions: ServerSuggestion[] }>("/planning/suggestions"),

  /**
   * Propose une suggestion extraite d'un mail. Sans identifiant `sg:`, le serveur
   * calcule le sien (dédup par mail et intitulé) et le rend. `restamp` repose
   * une suggestion encore en attente en tête de liste.
   */
  planningProposeSuggestion: (suggestion: MailSuggestion, restamp = false) =>
    request<{ created: boolean; id: string }>("/planning/suggestions", {
      method: "POST",
      body: { suggestion, restamp },
    }),

  /** Accepte la suggestion et écrit la tâche qu'elle devient, en une transaction. */
  planningAcceptSuggestion: (id: string, task: Task) =>
    request<{ task: Task }>(`/planning/suggestions/${encodeURIComponent(id)}/accept`, {
      method: "POST",
      body: { task },
    }),

  planningDismissSuggestion: (id: string) =>
    request<void>(`/planning/suggestions/${encodeURIComponent(id)}/dismiss`, {
      method: "POST",
      body: {},
    }),

  /** Défait la promotion : la tâche `ts:` disparaît, la suggestion redevient à décider. */
  planningUnpromoteSuggestion: (id: string) =>
    request<void>(`/planning/suggestions/${encodeURIComponent(id)}/unpromote`, {
      method: "POST",
      body: {},
    }),

  planningEvents: () => request<{ events: CalendarEvent[] }>("/planning/events"),

  /** Même contrat que les tâches : rendez-vous entier, `id` du corps égal au chemin. */
  planningPutEvent: (event: CalendarEvent) =>
    request<{ event: CalendarEvent }>(`/planning/events/${encodeURIComponent(event.id)}`, {
      method: "PUT",
      body: event,
    }),

  planningDeleteEvent: (id: string) =>
    request<void>(`/planning/events/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /**
   * `EventSource` ne porte pas d'en-tête : dans la coquille locale, le jeton
   * passe en query. En remote le flux passe par `subscribeEvents` (fetch
   * streaming), le jeton reste dans `Authorization`.
   */
  eventsUrl: async () => {
    const baseUrl = await apiBase();
    if (isRemote()) return `${baseUrl}/events`;
    const token = await apiToken();
    return token ? `${baseUrl}/events?token=${encodeURIComponent(token)}` : `${baseUrl}/events`;
  },

  send: (id: string, input: SendInput) =>
    request<void>(`${accountPath(id)}/send`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),
  saveDraft: (id: string, input: SendInput) =>
    request<void>(`${accountPath(id)}/drafts`, {
      method: "POST",
      body: input,
      timeout: LONG_TIMEOUT,
    }),

  /** Sauvegarde & migration (#106 / #107) — contrat unifié local et serveur. */
  backupInventory: () => request<BackupInventory>("/backup/inventory"),

  backupExport: (passphrase: string, scope: BackupScope, client_data?: ClientBackupData) =>
    requestBlob("/backup/export", {
      method: "POST",
      body: { passphrase, scope, ...(client_data ? { client_data } : {}) },
      timeout: 600_000,
    }),

  backupBundle: (scope: BackupScope, client_data?: ClientBackupData) =>
    request<LavandeBundle>("/backup/bundle", {
      method: "POST",
      body: { scope, ...(client_data ? { client_data } : {}) },
      timeout: 600_000,
    }),

  backupInspect: (input: { passphrase: string; archive_base64?: string; filename?: string }) =>
    request<BundleInspection>("/backup/inspect", {
      method: "POST",
      body: input,
      timeout: 300_000,
    }),

  backupImport: (input: {
    passphrase: string;
    archive_base64?: string;
    filename?: string;
    scope: BackupScope;
    strategy: MergeStrategy;
  }) =>
    request<BackupImportReport>("/backup/import", {
      method: "POST",
      body: input,
      timeout: 600_000,
    }),

  backupImportBundle: (input: {
    bundle: LavandeBundle;
    scope: BackupScope;
    strategy: MergeStrategy;
  }) =>
    request<BackupImportReport>("/backup/import-bundle", {
      method: "POST",
      body: input,
      timeout: 600_000,
    }),

  backupScheduleGet: () => request<PublicBackupSchedule>("/backup/schedule"),

  backupSchedulePut: (input: {
    config: BackupScheduleConfig;
    passphrase?: string;
    clear_passphrase?: boolean;
  }) =>
    request<PublicBackupSchedule>("/backup/schedule", {
      method: "PUT",
      body: input,
    }),

  backupFiles: () => request<{ directory: string; files: BackupFileInfo[] }>("/backup/files"),

  backupDownloadFile: (filename: string) =>
    requestBlob(`/backup/files/${encodeURIComponent(filename)}`, { timeout: 600_000 }),

  backupDeleteFile: (filename: string) =>
    request<void>(`/backup/files/${encodeURIComponent(filename)}`, { method: "DELETE" }),

  backupRun: (client_data?: ClientBackupData) =>
    request<{ file: BackupFileInfo; path: string }>("/backup/run", {
      method: "POST",
      body: client_data ? { client_data } : {},
      timeout: 600_000,
    }),

  backupPutClientSnapshot: (snapshot: ClientBackupData) =>
    request<void>("/backup/client-snapshot", {
      method: "PUT",
      body: snapshot,
    }),
};

/**
 * Suit le consentement jusqu'à son issue : le code reçu est échangé, puis la
 * session est réinterrogée. Rend `failed` au bout de cinq minutes sans retour.
 */
export async function waitForOAuthSession(session: string): Promise<ApiOAuthStatus> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = await mailApi.oauthStatus(session);
    if (status.status === "code_received") {
      await mailApi.oauthComplete(session).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    if (status.status !== "pending") return status;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return { status: "failed", error: "délai de consentement dépassé" };
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "network" || error.kind === "timeout") return error.message;
    return `${error.kind} · ${error.message}`;
  }
  if (error instanceof Error) return error.message;
  if (typeof error === "string" && error.trim() !== "") return error;
  if (error && typeof error === "object" && "message" in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === "string" && m.trim() !== "") return m;
  }
  return "erreur inconnue";
}
