import { type ReactNode, useMemo, useState } from "react";
import { ChevronDown, RefreshCw, Sparkles } from "lucide-react";
import type { Mail } from "@/lib/mail";
import { currentPeriod, ISO_DAY, summarySourceLabel, type SummaryGroups, type SummaryRef, type SummaryResult } from "@/lib/summary";
import { formatDueDate } from "@/lib/tasks";
import { usePrefs } from "@/lib/prefs";
import { clockOf, cn } from "@/lib/utils";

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
