import { AlertTriangle, Check, Download, RefreshCw } from "lucide-react";
import { Card, ToggleRow } from "@/components/ui/primitives";
import { Badge, DButton, DChip, SectionLabel, Surface } from "@/desktop/ui";
import { ReleaseHistory, ReleaseNotesGroups } from "@/components/release-notes";
import { parseStructuredReleaseNotes } from "@/lib/changelog";
import {
  UPDATE_INTERVALS,
  updateIntervalLabel,
  type UpdatesPrefs,
} from "@/lib/prefs";
import {
  phaseLabel,
  type UpdateTone,
  type useUpdater,
} from "@/lib/updater";
import { cn } from "@/lib/utils";

const MOBILE_LABEL = "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";

const UPDATE_TONES: Record<UpdateTone, string> = {
  neutral: "bg-surface-2 text-ink-muted",
  accent: "bg-accent-soft text-accent-ink",
  green: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  amber: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  rose: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
};

export function UpdateSettingsCard({
  variant,
  installedVersion,
  updater,
  updates,
  setUpdates,
}: {
  variant: "desktop" | "mobile";
  installedVersion: string;
  updater: ReturnType<typeof useUpdater>;
  updates: UpdatesPrefs;
  setUpdates: (patch: Partial<UpdatesPrefs>) => void;
}) {
  const desktop = variant === "desktop";
  const updateState = phaseLabel(updater.phase);

  const progressAndNotes = (
    <>
      {updater.phase.kind === "available" && updater.phase.installNotice ? (
        <p className={cn(desktop && "mt-2", "text-[12px] text-ink-soft")}>
          {updater.phase.installNotice}
        </p>
      ) : null}
      {updater.phase.kind === "downloading" ? (
        <div className={cn(desktop && "mt-2.5", "h-1.5 overflow-hidden rounded-full bg-surface-2")}>
          <div
            className={cn(
              "h-full rounded-full bg-accent transition-[width] duration-300",
              updater.phase.percent === null && "animate-pulse",
            )}
            style={{ width: `${updater.phase.percent ?? 35}%` }}
          />
        </div>
      ) : null}
      {updater.phase.kind === "available" && updater.phase.notes ? (
        <div className={cn(desktop && "mt-3", "max-h-64 overflow-y-auto pr-1")}>
          <ReleaseNotesGroups {...parseStructuredReleaseNotes(updater.phase.notes)} />
        </div>
      ) : null}
      {updater.phase.kind === "error" ? (
        <p
          className={cn(
            "flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 font-semibold",
            desktop
              ? "mt-2.5 text-[10.5px] text-rose-600 dark:text-rose-300"
              : "text-[11px] text-rose-700 dark:text-rose-300",
          )}
        >
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          {updater.phase.message}
        </p>
      ) : null}
    </>
  );

  const autoCheckBlock = (
    <div className={cn("border-t border-line/70", desktop ? "mt-3 pt-2" : "pt-1")}>
      <ToggleRow
        icon={<RefreshCw className="size-4" />}
        label="Vérification automatique"
        hint="Fréquence de vérification ci-dessous"
        checked={updates.autoCheck}
        onChange={(value) => setUpdates({ autoCheck: value })}
      />
      {updates.autoCheck ? (
        <div className={cn("px-3.5", desktop ? "pt-2" : "pt-1")}>
          {desktop ? (
            <SectionLabel>Fréquence de vérification</SectionLabel>
          ) : (
            <p className={MOBILE_LABEL}>Fréquence de vérification</p>
          )}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {UPDATE_INTERVALS.map((hours) =>
              desktop ? (
                <DChip
                  key={hours}
                  active={updates.intervalHours === hours}
                  onClick={() => setUpdates({ intervalHours: hours })}
                >
                  {updateIntervalLabel(hours)}
                </DChip>
              ) : (
                <button
                  key={hours}
                  type="button"
                  aria-pressed={updates.intervalHours === hours}
                  onClick={() => setUpdates({ intervalHours: hours })}
                  className={cn(
                    "focus-ring min-h-10 rounded-full px-3 text-[11.5px] font-bold transition-colors",
                    updates.intervalHours === hours
                      ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                      : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                  )}
                >
                  {updateIntervalLabel(hours)}
                </button>
              ),
            )}
          </div>
        </div>
      ) : null}
    </div>
  );

  if (desktop) {
    return (
      <>
        <Surface className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="leading-tight">
              <SectionLabel>Version installée</SectionLabel>
              <p className="mt-1 text-[15px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                v{installedVersion}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <DButton
                variant="soft"
                size="sm"
                disabled={!updater.supported || updater.busy}
                onClick={() => void updater.check()}
              >
                <RefreshCw
                  className={cn("size-3.5", updater.phase.kind === "checking" && "animate-spin")}
                />
                Vérifier les mises à jour
              </DButton>
              {updater.canInstall ? (
                <DButton
                  variant="primary"
                  size="sm"
                  disabled={updater.busy}
                  onClick={() => void updater.install()}
                >
                  <Download className="size-3.5" />
                  Installer et redémarrer
                </DButton>
              ) : null}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge tone={updateState.tone}>{updateState.label}</Badge>
            {updater.phase.kind === "current" ? (
              <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-ink-muted">
                <Check className="size-3" strokeWidth={3} />
                Aucune version plus récente sur le serveur.
              </span>
            ) : null}
          </div>

          {progressAndNotes}
          {autoCheckBlock}

          <p className="mt-3 text-[10.5px] leading-relaxed font-semibold text-ink-muted">
            {updater.supported
              ? "Le paquet est signé et vérifié avant installation ; l'application redémarre ensuite sur la nouvelle version."
              : "La mise à jour automatique n'existe que dans l'application installée (bureau ou Android), pas dans le navigateur."}
          </p>
        </Surface>

        <Surface className="mt-3 p-4">
          <ReleaseHistory installedVersion={installedVersion} variant="desktop" />
        </Surface>
      </>
    );
  }

  return (
    <>
      <Card className="mx-5 space-y-3 p-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="leading-tight">
            <p className={MOBILE_LABEL}>Version installée</p>
            <p className="mt-1 text-[17px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
              v{installedVersion}
            </p>
          </div>
          {updater.supported ? (
            <span
              className={cn(
                "inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[10.5px] font-bold",
                UPDATE_TONES[updateState.tone],
              )}
            >
              {updateState.label}
            </span>
          ) : null}
        </div>

        {updater.supported ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={updater.busy}
                onClick={() => void updater.check()}
                className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[11.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:pointer-events-none disabled:opacity-45"
              >
                <RefreshCw
                  className={cn("size-3.5", updater.phase.kind === "checking" && "animate-spin")}
                />
                Vérifier les mises à jour
              </button>
              {updater.canInstall ? (
                <button
                  type="button"
                  disabled={updater.busy}
                  onClick={() => void updater.install()}
                  className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-full bg-accent px-3 text-[11.5px] font-bold text-accent-contrast disabled:pointer-events-none disabled:opacity-45"
                >
                  <Download className="size-3.5" />
                  Installer
                </button>
              ) : null}
            </div>

            {progressAndNotes}

            <p className="text-[11px] leading-relaxed font-medium text-ink-muted">
              L'APK signé est vérifié avant installation, puis Android installe et relance
              Lavande sur la nouvelle version.
            </p>
          </>
        ) : null}

        {autoCheckBlock}
      </Card>

      <Card className="mx-5 mt-3 p-3.5">
        <ReleaseHistory installedVersion={installedVersion} variant="mobile" />
      </Card>
    </>
  );
}
