/**
 * Environnements (« Perso », « Travail », ou personnalisés) :
 * isole à la volée les boîtes mail, agendas, tâches de planification et,
 * en option, les notifications des environnements inactifs.
 *
 * Bascule manuelle instantanée ou automatique selon des plages jours/horaires ;
 * un clic manuel pendant une bascule automatique prime jusqu'au prochain
 * changement de plage.
 */

export const ALL_ENVIRONMENTS = "all";

export const ENVIRONMENTS_EVENT = "lavande:environments-changed";

export type EnvironmentTone = "emerald" | "sky" | "violet" | "amber" | "rose" | "slate";

export type EnvironmentToneStyle = {
  id: EnvironmentTone;
  label: string;
  dot: string;
  activeBg: string;
  activeText: string;
  activeBorder: string;
  chip: string;
};

export const ENVIRONMENT_TONES: readonly EnvironmentToneStyle[] = [
  {
    id: "emerald",
    label: "Émeraude",
    dot: "bg-emerald-500",
    activeBg: "bg-emerald-500/14",
    activeText: "text-emerald-800 dark:text-emerald-300",
    activeBorder: "border-emerald-500/45",
    chip: "border-emerald-500/45 bg-emerald-500/14 text-emerald-800 dark:text-emerald-300",
  },
  {
    id: "sky",
    label: "Azur",
    dot: "bg-sky-500",
    activeBg: "bg-sky-500/14",
    activeText: "text-sky-800 dark:text-sky-300",
    activeBorder: "border-sky-500/45",
    chip: "border-sky-500/45 bg-sky-500/14 text-sky-800 dark:text-sky-300",
  },
  {
    id: "violet",
    label: "Lavande",
    dot: "bg-accent",
    activeBg: "bg-accent-soft",
    activeText: "text-accent-ink",
    activeBorder: "border-accent-ring",
    chip: "border-accent-ring bg-accent-soft text-accent-ink",
  },
  {
    id: "amber",
    label: "Ambre",
    dot: "bg-amber-500",
    activeBg: "bg-amber-500/16",
    activeText: "text-amber-800 dark:text-amber-300",
    activeBorder: "border-amber-500/45",
    chip: "border-amber-500/45 bg-amber-500/16 text-amber-800 dark:text-amber-300",
  },
  {
    id: "rose",
    label: "Rose",
    dot: "bg-rose-500",
    activeBg: "bg-rose-500/14",
    activeText: "text-rose-800 dark:text-rose-300",
    activeBorder: "border-rose-500/45",
    chip: "border-rose-500/45 bg-rose-500/14 text-rose-800 dark:text-rose-300",
  },
  {
    id: "slate",
    label: "Ardoise",
    dot: "bg-slate-500",
    activeBg: "bg-slate-500/14",
    activeText: "text-slate-800 dark:text-slate-300",
    activeBorder: "border-slate-500/45",
    chip: "border-slate-500/45 bg-slate-500/14 text-slate-800 dark:text-slate-300",
  },
] as const;

const TONE_MAP = new Map<EnvironmentTone, EnvironmentToneStyle>(
  ENVIRONMENT_TONES.map((entry) => [entry.id, entry]),
);

export function environmentToneStyle(tone: EnvironmentTone | undefined): EnvironmentToneStyle {
  return (tone ? TONE_MAP.get(tone) : undefined) ?? ENVIRONMENT_TONES[2];
}

export function isEnvironmentTone(value: unknown): value is EnvironmentTone {
  return typeof value === "string" && TONE_MAP.has(value as EnvironmentTone);
}

/** Jour de la semaine JS : 0 = dimanche, 1 = lundi, …, 6 = samedi. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const WEEKDAYS_ORDERED: readonly { id: Weekday; short: string; label: string }[] = [
  { id: 1, short: "L", label: "Lundi" },
  { id: 2, short: "M", label: "Mardi" },
  { id: 3, short: "M", label: "Mercredi" },
  { id: 4, short: "J", label: "Jeudi" },
  { id: 5, short: "V", label: "Vendredi" },
  { id: 6, short: "S", label: "Samedi" },
  { id: 0, short: "D", label: "Dimanche" },
] as const;

export type EnvironmentDef = {
  id: string;
  name: string;
  tone: EnvironmentTone;
};

export type EnvironmentScheduleRule = {
  id: string;
  environmentId: string;
  days: Weekday[];
  /** Heure de début au format `HH:MM`. */
  start: string;
  /** Heure de fin au format `HH:MM` (si `end < start`, traverse minuit). */
  end: string;
  enabled: boolean;
};

export type EnvironmentScheduleConfig = {
  enabled: boolean;
  /** Environnement appliqué hors de toute plage active. */
  fallbackId: string;
  rules: EnvironmentScheduleRule[];
};

export type EnvironmentsConfig = {
  /** Désactivé par défaut : rien dans l'interface tant que l'utilisateur ne l'active pas. */
  enabled: boolean;
  items: EnvironmentDef[];
  /** Comptes mail → liste d'IDs d'environnements. Absent ou vide = commun (visible partout). */
  accounts: Record<string, string[]>;
  /** Calendriers → liste d'IDs d'environnements. Absent ou vide = hérite du compte lié, sinon commun. */
  calendars: Record<string, string[]>;
  /** Coupe les notifications mails et rappels d'agenda des environnements inactifs. */
  muteInactiveNotifications: boolean;
  schedule: EnvironmentScheduleConfig;
};

/** Sélection active sur cet appareil (reste locale : pas de conflit entre PC et mobile). */
export type ActiveEnvironmentState = {
  id: string;
  /** Horodatage (ms) jusqu'auquel une bascule manuelle prime sur le planning automatique. */
  overrideUntil?: number;
};

export const DEFAULT_ENVIRONMENT_ITEMS: EnvironmentDef[] = [
  { id: "perso", name: "Perso", tone: "emerald" },
  { id: "work", name: "Travail", tone: "sky" },
];

export const DEFAULT_SCHEDULE_RULE: EnvironmentScheduleRule = {
  id: "work-hours",
  environmentId: "work",
  days: [1, 2, 3, 4, 5],
  start: "08:30",
  end: "18:00",
  enabled: true,
};

export const DEFAULT_ENVIRONMENTS: EnvironmentsConfig = {
  enabled: false,
  items: DEFAULT_ENVIRONMENT_ITEMS,
  accounts: {},
  calendars: {},
  muteInactiveNotifications: true,
  schedule: {
    enabled: false,
    fallbackId: "perso",
    rules: [DEFAULT_SCHEDULE_RULE],
  },
};

export const DEFAULT_ACTIVE_ENVIRONMENT: ActiveEnvironmentState = {
  id: "perso",
};

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseTimeMinutes(hhmm: string): number | null {
  const match = HH_MM.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function validIdSet(config: EnvironmentsConfig): Set<string> {
  return new Set(config.items.map((item) => item.id));
}

function validEnvIds(config: EnvironmentsConfig, raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const known = validIdSet(config);
  return raw.filter((id) => known.has(id));
}

/** Règles réellement opérantes : activées, environnement connu, au moins un jour, plage non vide. */
export function activeScheduleRules(config: EnvironmentsConfig): EnvironmentScheduleRule[] {
  if (!config.schedule.enabled) return [];
  const known = validIdSet(config);
  return config.schedule.rules.filter((rule) => {
    if (!rule.enabled || !known.has(rule.environmentId) || rule.days.length === 0) return false;
    const start = parseTimeMinutes(rule.start);
    const end = parseTimeMinutes(rule.end);
    return start !== null && end !== null && start !== end;
  });
}

/** Indique si la bascule automatique est réellement active (au moins une plage valide). */
export function hasActiveSchedule(config: EnvironmentsConfig): boolean {
  return config.enabled && activeScheduleRules(config).length > 0;
}

function ruleMatchesAt(rule: EnvironmentScheduleRule, day: Weekday, minutes: number): boolean {
  const start = parseTimeMinutes(rule.start);
  const end = parseTimeMinutes(rule.end);
  if (start === null || end === null || start === end) return false;
  if (start < end) {
    return rule.days.includes(day) && minutes >= start && minutes < end;
  }
  // Plage à cheval sur minuit (ex. 22:00 → 06:00).
  const prevDay = ((day + 6) % 7) as Weekday;
  return (rule.days.includes(day) && minutes >= start) || (rule.days.includes(prevDay) && minutes < end);
}

/** Environnement prévu par le planning à l'instant `now` (hors override manuel). */
export function scheduledEnvironmentAt(config: EnvironmentsConfig, now: Date = new Date()): string {
  const known = validIdSet(config);
  const rules = activeScheduleRules(config);
  const day = now.getDay() as Weekday;
  const minutes = now.getHours() * 60 + now.getMinutes();
  for (const rule of rules) {
    if (ruleMatchesAt(rule, day, minutes)) return rule.environmentId;
  }
  if (known.has(config.schedule.fallbackId)) return config.schedule.fallbackId;
  return config.items[0]?.id ?? ALL_ENVIRONMENTS;
}

/**
 * Prochain instant exact (ms) où le planning change d'environnement, sur les 8
 * prochains jours. Retourne `null` si le planning reste constant.
 */
export function nextScheduleTransition(config: EnvironmentsConfig, now: Date = new Date()): number | null {
  const rules = activeScheduleRules(config);
  if (rules.length === 0) return null;
  const current = scheduledEnvironmentAt(config, now);
  const nowMs = now.getTime();

  const boundaryMinutes = new Set<number>();
  for (const rule of rules) {
    const start = parseTimeMinutes(rule.start);
    const end = parseTimeMinutes(rule.end);
    if (start !== null) boundaryMinutes.add(start);
    if (end !== null) boundaryMinutes.add(end);
  }
  const sortedMinutes = [...boundaryMinutes].sort((a, b) => a - b);

  const baseYear = now.getFullYear();
  const baseMonth = now.getMonth();
  const baseDate = now.getDate();

  for (let offset = 0; offset <= 8; offset += 1) {
    for (const minute of sortedMinutes) {
      const candidate = new Date(
        baseYear,
        baseMonth,
        baseDate + offset,
        Math.floor(minute / 60),
        minute % 60,
        0,
        0,
      );
      if (candidate.getTime() <= nowMs) continue;
      if (scheduledEnvironmentAt(config, candidate) !== current) {
        return candidate.getTime();
      }
    }
  }
  return null;
}

export type ResolvedEnvironment = {
  /** ID actif (`"all"` si désactivé ou vue globale sélectionnée). */
  id: string;
  /** Définition correspondante (`null` si `"all"`). */
  env: EnvironmentDef | null;
  /** `true` si la bascule automatique a au moins une plage active. */
  auto: boolean;
  /** `true` si l'utilisateur a pris la main sur le planning automatique. */
  overridden: boolean;
  /** Prochain basculement prévu par le planning (ms), ou `null`. */
  nextTransitionAt: number | null;
  /** Environnement prévu par le planning en ce moment (utile pour « Reprendre auto »). */
  scheduledId: string | null;
};

export function resolveActiveEnvironment(
  config: EnvironmentsConfig,
  selection: ActiveEnvironmentState,
  now: Date = new Date(),
): ResolvedEnvironment {
  if (!config.enabled || config.items.length === 0) {
    return {
      id: ALL_ENVIRONMENTS,
      env: null,
      auto: false,
      overridden: false,
      nextTransitionAt: null,
      scheduledId: null,
    };
  }
  const byId = new Map(config.items.map((item) => [item.id, item]));
  const isValid = (id: string) => id === ALL_ENVIRONMENTS || byId.has(id);

  if (hasActiveSchedule(config)) {
    const scheduledId = scheduledEnvironmentAt(config, now);
    const nextTransitionAt = nextScheduleTransition(config, now);
    const hasOverride =
      typeof selection.overrideUntil === "number" &&
      Number.isFinite(selection.overrideUntil) &&
      now.getTime() < selection.overrideUntil &&
      isValid(selection.id) &&
      selection.id !== scheduledId;
    const id = hasOverride ? selection.id : scheduledId;
    return {
      id,
      env: byId.get(id) ?? null,
      auto: true,
      overridden: hasOverride,
      nextTransitionAt,
      scheduledId,
    };
  }

  const id = isValid(selection.id) ? selection.id : config.items[0].id;
  return {
    id,
    env: byId.get(id) ?? null,
    auto: false,
    overridden: false,
    nextTransitionAt: null,
    scheduledId: null,
  };
}

/** Construit le prochain `ActiveEnvironmentState` lors d'un clic utilisateur sur un environnement. */
export function buildManualSelection(
  config: EnvironmentsConfig,
  targetId: string,
  now: Date = new Date(),
): ActiveEnvironmentState {
  if (!hasActiveSchedule(config)) {
    return { id: targetId };
  }
  const scheduledId = scheduledEnvironmentAt(config, now);
  if (targetId === scheduledId) {
    return { id: targetId };
  }
  const nextAt = nextScheduleTransition(config, now);
  return nextAt !== null ? { id: targetId, overrideUntil: nextAt } : { id: targetId };
}

/** Format court d'un horaire de transition : « 18:00 » si aujourd'hui, « lun. 08:30 » sinon. */
export function formatTransitionTime(timestamp: number, now: Date = new Date()): string {
  const target = new Date(timestamp);
  const hh = String(target.getHours()).padStart(2, "0");
  const mm = String(target.getMinutes()).padStart(2, "0");
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const day = new Intl.DateTimeFormat("fr-FR", { weekday: "short" }).format(target);
  return `${day} ${hh}:${mm}`;
}

/** Génère un identifiant unique pour un nouvel environnement. */
export function nextEnvironmentId(name: string, existing: readonly EnvironmentDef[]): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "env";
  const taken = new Set([ALL_ENVIRONMENTS, ...existing.map((e) => e.id)]);
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

export function nextScheduleRuleId(existing: readonly EnvironmentScheduleRule[]): string {
  const taken = new Set(existing.map((r) => r.id));
  let index = 1;
  while (taken.has(`rule-${index}`)) index += 1;
  return `rule-${index}`;
}

/* ── Appartenance & filtrage ──────────────────────────────────────────────── */

/** Un compte mail est visible s'il n'est pas restreint, ou s'il inclut l'environnement actif. */
export function accountInEnvironment(
  config: EnvironmentsConfig,
  activeId: string,
  accountId: string | undefined,
): boolean {
  if (!config.enabled || activeId === ALL_ENVIRONMENTS || !accountId) return true;
  const assigned = validEnvIds(config, config.accounts[accountId]);
  if (assigned.length === 0) return true;
  return assigned.includes(activeId);
}

/**
 * Un calendrier est visible s'il a sa propre affectation qui inclut `activeId`,
 * sinon il hérite de l'affectation du compte mail lié (Google / CalDAV), sinon
 * il est commun (visible dans tous les environnements).
 */
export function calendarInEnvironment(
  config: EnvironmentsConfig,
  activeId: string,
  calendarId: string | undefined,
  linkedAccountId?: string,
): boolean {
  if (!config.enabled || activeId === ALL_ENVIRONMENTS) return true;
  if (calendarId) {
    const direct = validEnvIds(config, config.calendars[calendarId]);
    if (direct.length > 0) return direct.includes(activeId);
  }
  if (linkedAccountId) {
    return accountInEnvironment(config, activeId, linkedAccountId);
  }
  return true;
}

/**
 * Une tâche sans environnement (ou rattachée à un environnement supprimé) reste
 * visible partout pour ne jamais perdre de tâches existantes.
 */
export function taskInEnvironment(
  config: EnvironmentsConfig,
  activeId: string,
  task: { environment?: string },
): boolean {
  if (!config.enabled || activeId === ALL_ENVIRONMENTS) return true;
  if (!task.environment) return true;
  if (!config.items.some((item) => item.id === task.environment)) return true;
  return task.environment === activeId;
}

export function suggestionInEnvironment(
  config: EnvironmentsConfig,
  activeId: string,
  suggestion: { account?: string },
): boolean {
  if (!config.enabled || activeId === ALL_ENVIRONMENTS) return true;
  if (!suggestion.account) return true;
  return accountInEnvironment(config, activeId, suggestion.account);
}

export function shouldNotifyAccountInEnvironment(
  config: EnvironmentsConfig,
  activeId: string,
  accountId: string | undefined,
): boolean {
  if (!config.enabled || !config.muteInactiveNotifications || activeId === ALL_ENVIRONMENTS) {
    return true;
  }
  return accountInEnvironment(config, activeId, accountId);
}

export function shouldNotifyCalendarInEnvironment(
  config: EnvironmentsConfig,
  activeId: string,
  calendarId: string | undefined,
  linkedAccountId?: string,
): boolean {
  if (!config.enabled || !config.muteInactiveNotifications || activeId === ALL_ENVIRONMENTS) {
    return true;
  }
  return calendarInEnvironment(config, activeId, calendarId, linkedAccountId);
}

/** Retourne l'environnement unique d'un compte mail, si celui-ci n'appartient qu'à un seul. */
export function soleEnvironmentOfAccount(
  config: EnvironmentsConfig,
  accountId: string | undefined,
): string | undefined {
  if (!config.enabled || !accountId) return undefined;
  const assigned = validEnvIds(config, config.accounts[accountId]);
  return assigned.length === 1 ? assigned[0] : undefined;
}

/** Parseur défensif pour relire `environments` depuis localStorage ou `/api/prefs`. */
export function parseEnvironmentsConfig(raw: unknown): EnvironmentsConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_ENVIRONMENTS;
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_ENVIRONMENTS.enabled;

  const items: EnvironmentDef[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(obj.items)) {
    for (const entry of obj.items) {
      if (!entry || typeof entry !== "object") continue;
      const { id, name, tone } = entry as Record<string, unknown>;
      if (typeof id !== "string" || !id.trim() || id === ALL_ENVIRONMENTS) continue;
      if (typeof name !== "string" || !name.trim()) continue;
      const cleanId = id.trim();
      if (seenIds.has(cleanId)) continue;
      seenIds.add(cleanId);
      items.push({
        id: cleanId,
        name: name.trim().slice(0, 32),
        tone: isEnvironmentTone(tone) ? tone : "violet",
      });
    }
  }
  const safeItems = items.length > 0 ? items : DEFAULT_ENVIRONMENT_ITEMS;
  const known = new Set(safeItems.map((entry) => entry.id));

  const parseMap = (input: unknown): Record<string, string[]> => {
    if (!input || typeof input !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (!key || !Array.isArray(value)) continue;
      const clean = [...new Set(value.filter((v): v is string => typeof v === "string" && known.has(v)))];
      if (clean.length > 0) out[key] = clean;
    }
    return out;
  };

  const accounts = parseMap(obj.accounts);
  const calendars = parseMap(obj.calendars);
  const muteInactiveNotifications =
    typeof obj.muteInactiveNotifications === "boolean"
      ? obj.muteInactiveNotifications
      : DEFAULT_ENVIRONMENTS.muteInactiveNotifications;

  const rawSchedule = obj.schedule && typeof obj.schedule === "object"
    ? (obj.schedule as Record<string, unknown>)
    : null;
  const scheduleEnabled =
    rawSchedule && typeof rawSchedule.enabled === "boolean"
      ? rawSchedule.enabled
      : DEFAULT_ENVIRONMENTS.schedule.enabled;
  const rawFallback = rawSchedule && typeof rawSchedule.fallbackId === "string" ? rawSchedule.fallbackId : "";
  const fallbackId = known.has(rawFallback) ? rawFallback : safeItems[0].id;

  const rules: EnvironmentScheduleRule[] = [];
  const seenRuleIds = new Set<string>();
  if (rawSchedule && Array.isArray(rawSchedule.rules)) {
    for (const entry of rawSchedule.rules) {
      if (!entry || typeof entry !== "object") continue;
      const r = entry as Record<string, unknown>;
      const id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : nextScheduleRuleId(rules);
      if (seenRuleIds.has(id)) continue;
      const envId = typeof r.environmentId === "string" && known.has(r.environmentId)
        ? r.environmentId
        : safeItems[Math.min(1, safeItems.length - 1)].id;
      const days = Array.isArray(r.days)
        ? ([
            ...new Set(
              r.days.filter(
                (d): d is Weekday => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6,
              ),
            ),
          ] as Weekday[])
        : [];
      const start = typeof r.start === "string" && parseTimeMinutes(r.start) !== null ? r.start : "08:30";
      const end = typeof r.end === "string" && parseTimeMinutes(r.end) !== null ? r.end : "18:00";
      const ruleEnabled = typeof r.enabled === "boolean" ? r.enabled : true;
      seenRuleIds.add(id);
      rules.push({ id, environmentId: envId, days, start, end, enabled: ruleEnabled });
    }
  } else if (!rawSchedule) {
    rules.push(DEFAULT_SCHEDULE_RULE);
  }

  return {
    enabled,
    items: safeItems,
    accounts,
    calendars,
    muteInactiveNotifications,
    schedule: {
      enabled: scheduleEnabled,
      fallbackId,
      rules,
    },
  };
}

export function parseActiveEnvironment(raw: unknown): ActiveEnvironmentState {
  if (!raw || typeof raw !== "object") return DEFAULT_ACTIVE_ENVIRONMENT;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : DEFAULT_ACTIVE_ENVIRONMENT.id;
  const overrideUntil =
    typeof obj.overrideUntil === "number" && Number.isFinite(obj.overrideUntil)
      ? obj.overrideUntil
      : undefined;
  return overrideUntil !== undefined ? { id, overrideUntil } : { id };
}
