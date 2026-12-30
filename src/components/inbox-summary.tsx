import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FolderInput,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Mail } from "@/lib/mail";
import {
  currentPeriod,
  ISO_DAY,
  summarySourceLabel,
  type SummaryGroups,
  type SummaryRef,
  type SummaryResult,
} from "@/lib/summary";
import {
  DEFAULT_DECISION_THRESHOLDS,
  type CustomCategory,
  type DecisionThresholds,
} from "@/lib/decision";
import {
  INBOX_FILTER_TAGS,
  applyTrustRules,
  asDecisionIndex,
  inboxGroup,
  summaryDecisionMeta,
  triageDecisionFor,
  type DecisionLookup,
} from "@/lib/triage";
import { formatTotpCode } from "@/components/totp-popup";
import { dueToneFor, formatDueDate } from "@/lib/tasks";
import { openExternal } from "@/lib/open-external";
import { usePrefs } from "@/lib/prefs";
import { categoryColorStyle } from "@/components/category-manager-sheet";
import { Badge } from "@/desktop/ui";
import { clockOf, cn, initials } from "@/lib/utils";

export type InboxFilter =
  | "all"
  | "unread"
  | "starred"
  | "encrypted"
  | "attachments"
  | "priority"
  | "needs_reply"
  | `group:${string}`
  | `tag:${string}`
  | `custom:${string}`;

export function resolveDefaultFilter(
  configured: string,
  smartActive: boolean,
  customCategories: readonly CustomCategory[],
): InboxFilter {
  if (!configured || configured === "all" || !smartActive) return "all";
  if (configured === "priority" || configured === "needs_reply") return configured;
  if (configured.startsWith("group:")) {
    return inboxGroup(configured.slice("group:".length)) ? (configured as InboxFilter) : "all";
  }
  const tag = configured.startsWith("tag:") ? configured.slice("tag:".length) : configured;
  if (INBOX_FILTER_TAGS.has(tag)) return `tag:${tag}`;
  if (configured.startsWith("custom:")) {
    const id = configured.slice("custom:".length);
    if (customCategories.some((cat) => cat.id === id)) return `custom:${id}`;
  }
  return "all";
}

export type SummaryRow = { ref: SummaryRef; mail: Mail };

export function useSummaryRows(summary: SummaryResult | null, mails: Mail[]) {
  return useMemo(() => {
    const byId = new Map(mails.map((mail) => [mail.id, mail]));
    const missing: SummaryGroups = { actions: [], infos: [], notifications: [] };
    let read = 0;
    const resolve = (group: keyof SummaryGroups): SummaryRow[] => {
      const rows: SummaryRow[] = [];
      for (const ref of summary?.groups[group] ?? []) {
        const mail = byId.get(ref.mailId);
        if (!mail) missing[group].push(ref);
        else if (mail.unread) rows.push({ ref, mail });
        else read++;
      }
      return rows;
    };
    const actions = resolve("actions");
    const infos = resolve("infos");
    const notifications = resolve("notifications");
    const hasRows = actions.length + infos.length + notifications.length > 0;
    const unavailable = !hasRows && missing.actions.length + missing.infos.length + missing.notifications.length > 0;
    return { actions, infos, notifications, hasRows, missing: unavailable ? missing : null, allRead: !hasRows && !unavailable && read > 0 };
  }, [summary, mails]);
}

function MissingSummaryRows({ groups }: { groups: SummaryGroups }) {
  const sections = [
    ["À traiter", groups.actions],
    ["Pour info", groups.infos],
    ["Notifications & listes", groups.notifications],
  ] as const;
  return (
    <>
      {sections.map(([label, refs]) => refs.length > 0 && (
        <section key={label}>
          <SummaryGroupTitle label={label} count={refs.length} />
          {refs.map((ref) => {
            const due = ref.due && ISO_DAY.test(ref.due) ? formatDueDate(ref.due) : null;
            return (ref.reason || due) && (
              <p key={ref.mailId} className="px-1 text-xs leading-5 text-ink-soft [overflow-wrap:anywhere]">
                {ref.reason}{ref.reason && due && " · "}{due}
              </p>
            );
          })}
        </section>
      ))}
      <p className="px-1 text-xs text-ink-soft">Les messages de ce résumé ne sont pas disponibles.</p>
    </>
  );
}

export function InboxSummaryCard({
  mobile = false,
  open,
  loading,
  summary,
  unread,
  attachments,
  encrypted,
  actionCount,
  rows,
  onToggle,
  onRefresh,
  children,
}: {
  mobile?: boolean;
  open: boolean;
  loading: boolean;
  summary: SummaryResult | null;
  unread: number;
  attachments: number;
  encrypted: number;
  actionCount: number;
  rows: ReturnType<typeof useSummaryRows>;
  onToggle: () => void;
  onRefresh: () => void;
  children: ReactNode;
}) {
  const { summary: config } = usePrefs();
  const label = summary?.period.label ?? currentPeriod(config).label;
  const suffix = mobile ? "-mobile" : "";
  const showStats = !open || mobile || !summary;
  const showHeadline = summary?.headline && !rows.allRead && (!rows.hasRows || summary.source !== "decision");
  const actions = rows.missing?.actions.length ?? actionCount;

  return (
    <div
      data-testid={`morning-summary${suffix}`}
      className={cn(
        "@container overflow-hidden rounded-2xl border border-accent-ring/60 bg-surface",
        mobile && "mx-[17px] mt-2 mb-1.5",
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-label={mobile ? undefined : `${open ? "Replier" : "Déplier"} le ${label.toLowerCase()}`}
        aria-expanded={open}
        className="brise-wave-subtle focus-ring flex min-h-11 w-full items-center gap-2.5 bg-accent-soft/70 px-3 py-2 text-left transition-colors hover:bg-accent-soft focus-visible:-outline-offset-2"
      >
        <span className="hidden size-8 shrink-0 place-items-center rounded-[10px] bg-accent text-accent-contrast @[270px]:grid">
          <Sparkles className={cn("size-[17px]", loading && "motion-safe:animate-pulse")} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="text-[13.5px] leading-5 font-bold text-ink">{label}</span>{" "}
            {summary && (
              <span
                data-testid={`summary-source${suffix}`}
                className="shrink-0 rounded-md bg-surface/90 px-1.5 text-[10.5px] leading-[17px] font-bold text-accent-ink"
              >
                {summarySourceLabel(summary.source)}
              </span>
            )}
          </span>{" "}
          {loading ? (
            <span data-testid={`summary-loading${suffix}`} role="status" className="block text-xs text-accent-ink">
              Enrichissement…
            </span>
          ) : showStats ? (
            <span className="block truncate text-xs leading-4 font-medium text-ink-soft tabular-nums">
              {unread} non lu{unread > 1 ? "s" : ""}
              {summary && !mobile && ` · ${summary.mailCount} analysé${summary.mailCount > 1 ? "s" : ""}`}
              {summary && (mobile || actions > 0) && <span className="font-semibold text-accent-ink"> · {actions} à traiter</span>}
            </span>
          ) : null}
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-accent-ink motion-safe:transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="bg-surface-2/40 px-2.5 pt-2">
          {!summary && (
            <p className="px-1 text-xs leading-5 text-ink-soft">
              {unread} conversation{unread > 1 ? "s" : ""} non lue{unread > 1 ? "s" : ""}, {attachments} avec des pièces jointes, {encrypted} chiffrée{encrypted > 1 ? "s" : ""}.
            </p>
          )}
          {summary && showHeadline && (
            <p className="mb-2 px-1 text-[13px] leading-5 font-medium text-ink [overflow-wrap:anywhere]">
              {summary.headline}
            </p>
          )}
          {summary && (
            <div data-testid={`summary-attachments${suffix}`} className="space-y-2">
              {rows.hasRows && children}
              {rows.missing && <MissingSummaryRows groups={rows.missing} />}
              {rows.allRead && (
                <p className="py-2 text-center text-xs font-medium text-ink-soft">Tout a été lu sur la période.</p>
              )}
              {!rows.hasRows && !rows.missing && !rows.allRead && !showHeadline && (
                <p className="px-1 text-xs text-ink-soft">{summary.mailCount} mail{summary.mailCount > 1 ? "s" : ""} sur la période.</p>
              )}
            </div>
          )}
          <div
            data-testid={`summary-footer${suffix}`}
            className="flex items-center justify-between gap-2 pl-1 text-[11.5px] font-medium text-ink-muted tabular-nums"
          >
            <span>{loading ? "Mise à jour…" : summary ? `Généré à ${clockOf(summary.generatedAt)}` : "Aucun résumé disponible."}</span>
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Régénérer le résumé"
              className={cn("focus-ring grid place-items-center rounded-full text-accent-ink hover:bg-accent-soft", mobile ? "size-10" : "size-8")}
            >
              <RefreshCw className={cn("size-3.5", loading && "motion-safe:animate-spin")} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function SummaryGroupTitle({ label, count }: { label: string; count: number }) {
  return (
    <h3 className="mb-1 flex items-center gap-1.5 px-1 text-xs font-bold text-ink">
      <span>{label}</span>{" "}
      <span className="rounded-md bg-accent-soft px-1.5 text-[11px] leading-[18px] text-accent-ink tabular-nums">
        {count}
      </span>
    </h3>
  );
}

export function SummarySubject({ subject, reason, onOpen }: { subject: string; reason?: string; onOpen: () => void }) {
  return (
    <>
      <button
        type="button"
        onClick={onOpen}
        className="focus-ring block min-w-0 max-w-full truncate text-left text-[13px] leading-[19px] font-semibold text-accent-ink underline-offset-2 hover:underline"
      >
        {subject}
      </button>
      {reason && reason !== subject && (
        <p className="text-xs leading-[17px] font-medium text-ink-soft [overflow-wrap:anywhere]">{reason}</p>
      )}
    </>
  );
}

export function SummaryFold({
  label,
  rows,
  renderRow,
}: {
  label: string;
  rows: SummaryRow[];
  renderRow: (row: SummaryRow) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;
  const counts = new Map<string, number>();
  for (const { mail } of rows) counts.set(mail.name, (counts.get(mail.name) ?? 0) + 1);
  const preview = [...counts].slice(0, 2).map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(", ");

  return (
    <section className="rounded-xl border border-line bg-surface">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-xl px-2.5 text-left text-xs hover:bg-accent-soft/50 pointer-coarse:min-h-11"
      >
        <span className="shrink-0 font-bold text-ink">{label}</span>{" "}
        <span className="shrink-0 font-semibold text-accent-ink tabular-nums">· {rows.length}</span>{" "}
        <span className="min-w-0 flex-1 truncate font-medium text-ink-soft">{preview}{counts.size > 2 && "…"}</span>
        <ChevronDown className={cn("size-3.5 shrink-0 text-ink-muted motion-safe:transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="divide-y divide-line border-t border-line">{rows.map(renderRow)}</div>}
    </section>
  );
}

const SUMMARY_DUE_BADGE: Record<ReturnType<typeof dueToneFor>, "rose" | "amber" | "green"> = {
  late: "rose",
  soon: "amber",
  soft: "green",
  none: "green",
};

const SUMMARY_DUE_PILL: Record<ReturnType<typeof dueToneFor>, string> = {
  late: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
  soon: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  soft: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  none: "bg-surface-2 text-ink-muted",
};

function summaryClock(mail: Mail): string {
  return typeof mail.timestamp === "number" ? clockOf(mail.timestamp) : mail.time;
}

export function MorningSummary({
  mobile = false,
  open,
  unread,
  attachments,
  encrypted,
  summary,
  mails,
  loading,
  decisions,
  decisionThresholds = DEFAULT_DECISION_THRESHOLDS,
  customCategories = [],
  trustedSenders = [],
  trustedDomains = [],
  onToggle,
  onOpen,
  onRefresh,
  onReply,
  onPropose,
  onProposeEvent,
  onPlanMail,
  onScheduleMail,
  onTrustSender,
  onDelete,
  onArchive,
  onMoveToFolder,
}: {
  mobile?: boolean;
  open: boolean;
  unread: number;
  attachments: number;
  encrypted: number;
  summary: SummaryResult | null;
  mails: Mail[];
  loading: boolean;
  decisions?: DecisionLookup;
  decisionThresholds?: DecisionThresholds;
  customCategories?: readonly CustomCategory[];
  trustedSenders?: readonly string[];
  trustedDomains?: readonly string[];
  onToggle: () => void;
  onOpen: (id: string, mail: Mail) => void;
  onRefresh: () => void;
  onReply: (mail: Mail) => void;
  onPropose: (ref: SummaryRef) => "added" | "existing";
  onProposeEvent?: (ref: SummaryRef) => "added" | "existing";
  onPlanMail?: (ref: SummaryRef, mail: Mail) => void;
  onScheduleMail?: (ref: SummaryRef, mail: Mail) => void;
  onTrustSender?: (mail: Mail) => void;
  onDelete?: (mail: Mail) => void;
  onArchive?: (mail: Mail) => void;
  onMoveToFolder?: (mail: Mail, folderPath: string) => void;
}) {
  const [proposed, setProposed] = useState<Record<string, "added" | "existing">>({});
  const [proposedEvents, setProposedEvents] = useState<Record<string, "added" | "existing">>({});
  const [copiedCodes, setCopiedCodes] = useState<Record<string, boolean>>({});
  const copyTimers = useRef<Record<string, number>>({});
  useEffect(
    () => () => {
      for (const timer of Object.values(copyTimers.current)) window.clearTimeout(timer);
    },
    [],
  );
  const copyTotp = (mailId: string, code: string) => {
    try {
      void Promise.resolve(navigator.clipboard?.writeText(code)).catch(() => {});
    } catch {
      // presse-papiers indisponible
    }
    setCopiedCodes((current) => ({ ...current, [mailId]: true }));
    if (copyTimers.current[mailId]) window.clearTimeout(copyTimers.current[mailId]);
    copyTimers.current[mailId] = window.setTimeout(() => {
      setCopiedCodes((current) => {
        const next = { ...current };
        delete next[mailId];
        return next;
      });
      delete copyTimers.current[mailId];
    }, 2000);
  };

  const chip = mobile
    ? "focus-ring relative inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[10.5px] font-bold text-ink-soft transition-colors duration-200 before:absolute before:-inset-y-2 before:inset-x-0 before:rounded-full before:content-['']"
    : "focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[10.5px] font-bold text-ink-soft transition-colors duration-200 hover:border-accent-ring hover:text-ink";
  const chipFilled = mobile
    ? "focus-ring relative inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent px-2.5 text-[10.5px] font-bold text-accent-contrast transition-colors duration-200 before:absolute before:-inset-y-2 before:inset-x-0 before:rounded-full before:content-['']"
    : "focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-accent px-2.5 text-[10.5px] font-bold text-accent-contrast transition-colors duration-200 hover:bg-accent-ink";
  const chipDone = mobile
    ? "inline-flex h-7 shrink-0 cursor-default items-center gap-1 rounded-full border border-accent-ring/60 bg-accent-soft px-2.5 text-[10.5px] font-bold text-accent-ink"
    : "inline-flex h-6 shrink-0 cursor-default items-center gap-1 rounded-full border border-accent-ring/60 bg-accent-soft px-2.5 text-[10.5px] font-bold text-accent-ink";
  const iconBtn = cn(
    "focus-ring grid size-6 shrink-0 place-items-center rounded-full text-ink-muted transition-colors",
    mobile && "relative before:absolute before:-inset-2.5 before:rounded-full before:content-['']",
  );

  const decisionLookup = useMemo(() => (decisions ? asDecisionIndex(decisions) : null), [decisions]);
  const rows = useSummaryRows(summary, mails);
  const metaFor = (mail: Mail) => {
    const rawDec = decisionLookup
      ? triageDecisionFor(mail, decisionLookup.byKey, decisionLookup.byMessageId)
      : undefined;
    const dec = rawDec
      ? applyTrustRules(rawDec, mail.email, {
          trustedSenders: [...trustedSenders],
          trustedDomains: [...trustedDomains],
        })
      : undefined;
    return summaryDecisionMeta(mail, dec, decisionThresholds, customCategories);
  };
  const authRows: SummaryRow[] = [];
  const actions: SummaryRow[] = [];
  for (const row of rows.actions) {
    const meta = metaFor(row.mail);
    if (!meta.suspect && (meta.totpCode || meta.authLink)) authRows.push(row);
    else actions.push(row);
  }

  const infoRow = ({ ref, mail }: SummaryRow) => {
    const meta = metaFor(mail);
    return (
      <div
        key={ref.mailId}
        className={cn(
          "flex flex-wrap items-center gap-1.5",
          mobile ? "min-h-11 px-2 py-1" : "min-h-9 px-2.5 py-1.5 transition-colors hover:bg-surface-2/45",
        )}
      >
        <span
          className={cn(
            "grid size-5 shrink-0 place-items-center rounded-[6px] bg-surface-2 font-bold text-ink-soft",
            mobile ? "text-[8.5px]" : "text-[9px]",
          )}
        >
          {initials(mail.name)}
        </span>
        {!mobile ? (
          <span className="hidden max-w-[120px] shrink-0 truncate text-[11.5px] font-bold text-ink @[420px]:inline">
            {mail.name}
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => onOpen(mail.id, mail)}
          className={cn(
            "focus-ring min-w-0 truncate text-left text-[12.5px] font-semibold text-ink",
            mobile ? "flex-[1_0_7rem]" : "flex-[1_0_8rem] hover:text-accent-ink hover:underline",
          )}
        >
          {mail.subject}
        </button>
        {meta.customCategory ? (
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-0.5 font-bold",
              mobile ? "text-[9px]" : "text-[9.5px]",
              categoryColorStyle(meta.customCategory.color).pill,
            )}
          >
            {meta.customCategory.name}
          </span>
        ) : meta.noiseTag ? (
          <span
            className={cn(
              "shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 font-bold text-ink-muted",
              mobile ? "text-[9px]" : "text-[9.5px]",
            )}
          >
            {meta.noiseTag}
          </span>
        ) : null}
        {meta.folderSuggestion && onMoveToFolder ? (
          <button
            type="button"
            onClick={() => onMoveToFolder(mail, meta.folderSuggestion!.path)}
            className={
              mobile
                ? "focus-ring inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full border border-accent-ring/60 bg-surface px-1.5 text-[9.5px] font-bold text-accent-ink"
                : "focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-accent-ring/60 bg-accent-soft px-2 text-[10px] font-bold text-accent-ink transition-colors hover:border-accent-ring"
            }
          >
            <FolderInput className={mobile ? "size-2.5" : "size-3"} />
            Ranger dans {meta.folderSuggestion.label}
          </button>
        ) : null}
        {onArchive ? (
          <button
            type="button"
            aria-label="Archiver"
            onClick={() => onArchive(mail)}
            className={cn(iconBtn, "hover:bg-surface-2 hover:text-ink")}
          >
            <Archive className={mobile ? "size-3" : "size-3.5"} />
          </button>
        ) : null}
        {onDelete ? (
          <button
            type="button"
            aria-label="Supprimer"
            onClick={() => onDelete(mail)}
            className={cn(iconBtn, "hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300")}
          >
            <Trash2 className={mobile ? "size-3" : "size-3.5"} />
          </button>
        ) : null}
        <span
          className={cn(
            "shrink-0 font-semibold text-ink-muted tabular-nums",
            mobile ? "text-[9.5px]" : "text-[10.5px]",
          )}
        >
          {summaryClock(mail)}
        </span>
      </div>
    );
  };

  const renderAuthBanner = ({ ref, mail }: SummaryRow, meta: ReturnType<typeof metaFor>) => {
    const copied = Boolean(copiedCodes[ref.mailId]);
    const badgeLabel = meta.totpCode
      ? meta.totpService
        ? `Code · ${meta.totpService}`
        : "Code"
      : meta.totpService
        ? `Accès · ${meta.totpService}`
        : "Vérification";

    const codeControls = meta.totpCode ? (
      <>
        <span
          data-testid={mobile ? "summary-totp-code-mobile" : "summary-totp-code"}
          className="inline-flex h-6 items-center rounded-lg border border-accent-ring/50 bg-accent-soft px-2 font-mono text-[12.5px] font-extrabold tracking-[0.14em] text-ink tabular-nums select-all"
        >
          {formatTotpCode(meta.totpCode)}
        </span>
        <button
          type="button"
          onClick={() => copyTotp(ref.mailId, meta.totpCode!)}
          className={copied ? chipDone : chipFilled}
        >
          {copied ? <Check className="size-3" strokeWidth={2.8} /> : <Copy className="size-3" strokeWidth={2.4} />}
          {copied ? "Copié !" : "Copier"}
        </button>
      </>
    ) : meta.authLink ? (
      <button type="button" onClick={() => openExternal(meta.authLink!)} className={chipFilled}>
        <ExternalLink className="size-3" strokeWidth={2.4} />
        Ouvrir le lien
      </button>
    ) : null;

    return (
      <article
        key={ref.mailId}
        className={cn(
          "flex flex-col gap-1.5 rounded-[12px] border border-accent-ring/55 bg-surface px-2.5 py-1.5",
          !mobile && "min-h-[38px] @[480px]:flex-row @[480px]:items-center @[480px]:justify-between @[480px]:gap-3",
        )}
      >
        <div className={cn("flex min-w-0 items-center gap-2", !mobile && "flex-1")}>
          <span className="grid size-[22px] shrink-0 place-items-center rounded-[7px] border border-accent-ring bg-accent-soft text-accent-ink">
            <KeyRound className="size-3" strokeWidth={2.4} />
          </span>
          {mobile ? (
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 truncate text-[11px] font-bold text-ink">{mail.name}</span>
                <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-accent-soft px-1.5 text-[9.5px] font-bold text-accent-ink">
                  {badgeLabel}
                </span>
                <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums">
                  {summaryClock(mail)}
                </span>
              </div>
              <SummarySubject subject={mail.subject} onOpen={() => onOpen(mail.id, mail)} />
            </div>
          ) : (
            <>
              <Badge tone="accent">{badgeLabel}</Badge>
              <SummarySubject subject={mail.subject} onOpen={() => onOpen(mail.id, mail)} />
              <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums @[480px]:ml-0">
                {summaryClock(mail)}
              </span>
            </>
          )}
        </div>
        <div className={cn("flex flex-wrap items-center gap-1.5", mobile ? "pl-[30px]" : "shrink-0")}>
          {codeControls}
          {onDelete ? (
            mobile ? (
              <button type="button" onClick={() => onDelete(mail)} className={chip}>
                <Trash2 className="size-3" strokeWidth={2.4} />
                Supprimer
              </button>
            ) : (
              <button
                type="button"
                aria-label="Supprimer"
                onClick={() => onDelete(mail)}
                className={cn(iconBtn, "hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300")}
              >
                <Trash2 className="size-3.5" />
              </button>
            )
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <InboxSummaryCard
      mobile={mobile}
      open={open}
      loading={loading}
      summary={summary}
      unread={unread}
      attachments={attachments}
      encrypted={encrypted}
      actionCount={actions.length}
      rows={rows}
      onToggle={onToggle}
      onRefresh={onRefresh}
    >
      {open && (
        <>
          {authRows.length > 0 ? (
            <section>
              <SummaryGroupTitle label="Vérification & accès" count={authRows.length} />
              <div className="space-y-1">{authRows.map((row) => renderAuthBanner(row, metaFor(row.mail)))}</div>
            </section>
          ) : null}
          {actions.length > 0 ? (
            <section>
              <SummaryGroupTitle label="À traiter" count={actions.length} />
              <div className="space-y-1">
                {actions.map(({ ref, mail }) => {
                  const due = ref.due && ISO_DAY.test(ref.due) ? ref.due : null;
                  const meta = metaFor(mail);

                  if (meta.suspect) {
                    const suspectReason =
                      ref.reason ||
                      (meta.phishing
                        ? "Hameçonnage détecté · Ne cliquez sur aucun lien"
                        : "Alerte sécurité · injection détectée");
                    return (
                      <article
                        key={ref.mailId}
                        className={cn(
                          "flex flex-col gap-1.5 rounded-[12px] border px-2.5 py-1.5",
                          mobile
                            ? cn("bg-surface", meta.phishing ? "border-rose-500/35" : "border-amber-500/35")
                            : cn(
                                "min-h-[44px] @[480px]:flex-row @[480px]:items-center @[480px]:justify-between @[480px]:gap-3",
                                meta.phishing
                                  ? "border-rose-500/35 bg-rose-500/[0.04]"
                                  : "border-amber-500/35 bg-amber-500/[0.04]",
                              ),
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span
                            className={cn(
                              "grid size-[22px] shrink-0 place-items-center rounded-[7px]",
                              meta.phishing
                                ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                            )}
                          >
                            <ShieldAlert className="size-3.5" strokeWidth={2.4} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={cn(
                                  "min-w-0 truncate font-bold text-ink",
                                  mobile ? "text-[11px]" : "text-[11.5px]",
                                )}
                              >
                                {mail.name}
                              </span>
                              {mobile ? (
                                <span
                                  className={cn(
                                    "inline-flex h-4 shrink-0 items-center rounded-full px-1.5 text-[9.5px] font-bold",
                                    meta.phishing
                                      ? "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                                      : "bg-amber-500/14 text-amber-700 dark:text-amber-300",
                                  )}
                                >
                                  {meta.phishing ? "Suspect · Phishing" : "Injection IA"}
                                </span>
                              ) : (
                                <Badge tone={meta.phishing ? "rose" : "amber"}>
                                  {meta.phishing ? "Suspect · Phishing" : "Injection IA"}
                                </Badge>
                              )}
                              <span
                                className={cn(
                                  "ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums",
                                  !mobile && "@[480px]:ml-0",
                                )}
                              >
                                {summaryClock(mail)}
                              </span>
                            </div>
                            <SummarySubject
                              subject={mail.subject}
                              reason={suspectReason}
                              onOpen={() => onOpen(mail.id, mail)}
                            />
                          </div>
                        </div>
                        {onDelete || onTrustSender ? (
                          <div
                            className={cn(
                              "flex flex-wrap items-center",
                              mobile ? "gap-1.5 pl-[30px]" : "shrink-0 gap-1 @[480px]:justify-end",
                            )}
                          >
                            {onDelete ? (
                              <button
                                type="button"
                                onClick={() => onDelete(mail)}
                                className={
                                  mobile
                                    ? "focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-rose-600 px-2 text-[10px] font-bold text-white"
                                    : "focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-rose-600 px-2.5 text-[10.5px] font-bold text-white transition-colors hover:bg-rose-700"
                                }
                              >
                                <Trash2 className="size-3" strokeWidth={2.4} />
                                Supprimer
                              </button>
                            ) : null}
                            {onTrustSender ? (
                              <button type="button" onClick={() => onTrustSender(mail)} className={chip}>
                                <ShieldCheck className="size-3" strokeWidth={2.4} />
                                Pas suspect
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  }

                  return (
                    <article
                      key={ref.mailId}
                      className={cn(
                        "flex flex-col gap-2 rounded-xl border border-line bg-surface px-2.5 py-2",
                        !mobile && "@[640px]:flex-row @[640px]:items-center",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span
                          className={cn(
                            "grid size-[22px] shrink-0 place-items-center rounded-[7px] text-[9.5px] font-bold text-accent-ink",
                            mobile ? "bg-accent/15" : "border border-accent-ring bg-accent-soft",
                          )}
                        >
                          {initials(mail.name)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                "min-w-0 truncate font-bold text-ink",
                                mobile ? "text-[11px]" : "text-[11.5px]",
                              )}
                            >
                              {mail.name}
                            </span>
                            {meta.urgent ? (
                              mobile ? (
                                <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-rose-500/12 px-1.5 text-[9.5px] font-bold text-rose-700 dark:text-rose-300">
                                  Urgent
                                </span>
                              ) : (
                                <Badge tone="rose">Urgent</Badge>
                              )
                            ) : null}
                            {meta.customCategory ? (
                              <span
                                className={cn(
                                  "inline-flex shrink-0 items-center font-bold",
                                  mobile
                                    ? "h-4 rounded-full px-1.5 text-[9.5px]"
                                    : "rounded-md px-1.5 py-0.5 text-[10px]",
                                  categoryColorStyle(meta.customCategory.color).pill,
                                )}
                              >
                                {meta.customCategory.name}
                              </span>
                            ) : null}
                            {due ? (
                              mobile ? (
                                <span
                                  className={cn(
                                    "inline-flex h-4 shrink-0 items-center rounded-md px-1.5 text-[9.5px] font-bold",
                                    SUMMARY_DUE_PILL[dueToneFor(due)],
                                  )}
                                >
                                  {formatDueDate(due)}
                                </span>
                              ) : (
                                <Badge tone={SUMMARY_DUE_BADGE[dueToneFor(due)]}>{formatDueDate(due)}</Badge>
                              )
                            ) : null}
                            <span
                              className={cn(
                                "ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums",
                                !mobile && "@[480px]:ml-0",
                              )}
                            >
                              {summaryClock(mail)}
                            </span>
                          </div>
                          <SummarySubject
                            subject={mail.subject}
                            reason={ref.reason}
                            onOpen={() => onOpen(mail.id, mail)}
                          />
                        </div>
                      </div>
                      <div
                        className={cn(
                          "flex flex-wrap items-center gap-1.5",
                          !mobile && "@[640px]:max-w-[52%] @[640px]:justify-end",
                        )}
                      >
                        {!onPlanMail && proposed[ref.mailId] ? (
                          <button type="button" disabled className={chipDone}>
                            <Check className="size-3 shrink-0" strokeWidth={2.8} />
                            {proposed[ref.mailId] === "added" ? "Ajouté" : "Déjà proposé"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (onPlanMail) {
                                onPlanMail(ref, mail);
                                return;
                              }
                              const outcome = onPropose(ref);
                              setProposed((current) => ({ ...current, [ref.mailId]: outcome }));
                            }}
                            className={chipFilled}
                          >
                            <Plus className="size-3" strokeWidth={2.8} />
                            Planification
                          </button>
                        )}
                        {meta.hasEvent && (onScheduleMail || onProposeEvent) ? (
                          !onScheduleMail && proposedEvents[ref.mailId] ? (
                            <button type="button" disabled className={chipDone}>
                              <Check className="size-3 shrink-0" strokeWidth={2.8} />
                              {proposedEvents[ref.mailId] === "added" ? "Ajouté" : "Déjà proposé"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (onScheduleMail) {
                                  onScheduleMail(ref, mail);
                                  return;
                                }
                                if (!onProposeEvent) return;
                                const outcome = onProposeEvent(ref);
                                setProposedEvents((current) => ({ ...current, [ref.mailId]: outcome }));
                              }}
                              className={chip}
                            >
                              + Agenda
                            </button>
                          )
                        ) : null}
                        <button type="button" onClick={() => onReply(mail)} className={chip}>
                          {meta.needsReply ? (
                            <Sparkles className="size-3 text-accent-ink" strokeWidth={2.4} />
                          ) : (
                            <CornerUpLeft className="size-3" strokeWidth={2.4} />
                          )}
                          Répondre
                        </button>
                        {meta.folderSuggestion && onMoveToFolder ? (
                          <button
                            type="button"
                            onClick={() => onMoveToFolder(mail, meta.folderSuggestion!.path)}
                            className={chip}
                          >
                            <FolderInput className="size-3" strokeWidth={2.4} />
                            Ranger dans {meta.folderSuggestion.label}
                          </button>
                        ) : null}
                        {onArchive || onDelete ? (
                          <div className={mobile ? "ml-auto flex items-center gap-0.5" : "contents"}>
                            {onArchive ? (
                              <button
                                type="button"
                                aria-label="Archiver"
                                onClick={() => onArchive(mail)}
                                className={cn(iconBtn, "hover:bg-surface-2 hover:text-ink")}
                              >
                                <Archive className={mobile ? "size-3" : "size-3.5"} />
                              </button>
                            ) : null}
                            {onDelete ? (
                              <button
                                type="button"
                                aria-label="Supprimer"
                                onClick={() => onDelete(mail)}
                                className={cn(
                                  iconBtn,
                                  "hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300",
                                )}
                              >
                                <Trash2 className={mobile ? "size-3" : "size-3.5"} />
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}

          <SummaryFold label="Pour info" rows={rows.infos} renderRow={infoRow} />
          <SummaryFold label="Notifications & listes" rows={rows.notifications} renderRow={infoRow} />
        </>
      )}
    </InboxSummaryCard>
  );
}
