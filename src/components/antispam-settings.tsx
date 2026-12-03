import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderInput,
  GraduationCap,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  XCircle,
} from "lucide-react";

import { mailApi, type ApiRspamdProbeReply } from "@/lib/api";
import type { DecisionConfig } from "@/lib/decision";
import { cn } from "@/lib/utils";
import { TrustedWhitelistSection } from "@/components/trusted-whitelist";

type Props = {
  decision: DecisionConfig;
  onUpdate: (patch: Partial<DecisionConfig>) => void;
};

type ChainToggleProps = {
  icon: React.ReactNode;
  step: number;
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
};

function ChainToggle({ icon, step, label, hint, checked, disabled, onChange }: ChainToggleProps) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 px-3.5 py-3 transition-opacity",
        disabled && "opacity-50",
      )}
    >
      <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-soft">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-4 items-center justify-center rounded-full bg-accent/15 text-[10px] font-bold text-accent">
            {step}
          </span>
          <p className="text-[12.5px] font-bold text-ink">{label}</p>
        </div>
        <p className="mt-0.5 text-[11.5px] leading-snug text-ink-muted">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-1 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
          checked ? "border-accent bg-accent" : "border-line bg-surface-2",
          disabled && "cursor-not-allowed",
        )}
      >
        <span
          className={cn(
            "inline-block size-3.5 rounded-full bg-white shadow-sm transition-transform",
            checked ? "translate-x-4" : "translate-x-0.5",
          )}
        />
      </button>
    </div>
  );
}

const THRESHOLD_PRESETS = [
  { label: "Strict", value: 4, hint: "Filtre plus agressivement" },
  { label: "Équilibré", value: 6, hint: "Recommandé" },
  { label: "Souple", value: 10, hint: "Très peu de faux positifs" },
] as const;

export function AntispamSettings({ decision, onUpdate }: Props) {
  const enabled = Boolean(decision.rspamdEnabled);
  const url = decision.rspamdUrl ?? "http://127.0.0.1:11333";
  const threshold = decision.rspamdThreshold ?? 6;
  const moveToSpam = decision.rspamdMoveToSpam ?? true;
  const phishingAlerts = decision.rspamdPhishingAlerts ?? true;
  const learnOnMove = decision.rspamdLearnOnMove ?? true;

  const [probe, setProbe] = useState<ApiRspamdProbeReply | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  const runProbe = useCallback(
    async (targetUrl?: string, targetThreshold?: number) => {
      setProbing(true);
      setProbeError(null);
      try {
        const result = await mailApi.rspamdProbe({
          url: targetUrl ?? url,
          threshold: targetThreshold ?? threshold,
        });
        setProbe(result);
      } catch (err) {
        setProbe(null);
        setProbeError(err instanceof Error ? err.message : "Test impossible");
      } finally {
        setProbing(false);
      }
    },
    [url, threshold],
  );

  const probedOnce = useRef(false);
  useEffect(() => {
    if (probedOnce.current) return;
    probedOnce.current = true;
    void runProbe();
  }, [runProbe]);

  const statusTone = !enabled
    ? "neutral"
    : probing && !probe
      ? "neutral"
      : probe?.ok
        ? "ok"
        : "error";

  return (
    <div className="space-y-3">
      {/* Carte d'état en direct + compteurs */}
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div
              className={cn(
                "flex size-9 items-center justify-center rounded-xl",
                statusTone === "ok" && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
                statusTone === "error" && "bg-rose-500/12 text-rose-600 dark:text-rose-400",
                statusTone === "neutral" && "bg-surface-2 text-ink-muted",
              )}
            >
              {statusTone === "ok" ? (
                <ShieldCheck className="size-5" />
              ) : statusTone === "error" ? (
                <XCircle className="size-5" />
              ) : (
                <ShieldOff className="size-5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[13.5px] font-bold text-ink">Protection Rspamd</h3>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold",
                    statusTone === "ok" &&
                      "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
                    statusTone === "error" && "bg-rose-500/15 text-rose-700 dark:text-rose-300",
                    statusTone === "neutral" && "bg-surface-2 text-ink-muted",
                  )}
                >
                  {probing && !probe ? (
                    <>
                      <Loader2 className="size-3 animate-spin" />
                      Vérification…
                    </>
                  ) : !enabled ? (
                    "Désactivé"
                  ) : probe?.ok ? (
                    <>
                      <CheckCircle2 className="size-3" />
                      Opérationnel{probe.latency_ms !== null ? ` · ${probe.latency_ms} ms` : ""}
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-3" />
                      Injoignable
                    </>
                  )}
                </span>
              </div>
              <p className="mt-0.5 text-[11.5px] text-ink-muted">
                Analyse technique locale (SPF, DKIM, DMARC, DNSBL, bayésien) — aucun mail n&apos;est
                jamais supprimé.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void runProbe()}
              disabled={probing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[11.5px] font-semibold text-ink transition-colors hover:bg-surface disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3.5", probing && "animate-spin")} />
              Tester
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Activer la protection Rspamd"
              onClick={() => onUpdate({ rspamdEnabled: !enabled })}
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
                enabled ? "border-accent bg-accent" : "border-line bg-surface-2",
              )}
            >
              <span
                className={cn(
                  "inline-block size-4 rounded-full bg-white shadow-sm transition-transform",
                  enabled ? "translate-x-5" : "translate-x-0.5",
                )}
              />
            </button>
          </div>
        </div>

        {(probeError || (enabled && probe && !probe.ok && probe.error)) && (
          <p className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/[0.06] px-3 py-2 text-[11.5px] font-medium text-rose-700 dark:text-rose-300">
            {probeError ?? probe?.error}
          </p>
        )}

        {/* Compteurs + état contrôleur */}
        <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-line/70 bg-surface-2/60 px-3 py-2">
            <p className="text-[10.5px] font-semibold text-ink-muted">Mails analysés</p>
            <p className="mt-0.5 text-[15px] font-bold text-ink">
              {probe ? probe.scored_count : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-line/70 bg-surface-2/60 px-3 py-2">
            <p className="text-[10.5px] font-semibold text-ink-muted">Spams détectés</p>
            <p className="mt-0.5 text-[15px] font-bold text-ink">
              {probe ? probe.spam_count : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-line/70 bg-surface-2/60 px-3 py-2">
            <p className="text-[10.5px] font-semibold text-ink-muted">Alertes phishing</p>
            <p className="mt-0.5 text-[15px] font-bold text-ink">
              {probe ? probe.phishing_count : "—"}
            </p>
          </div>
        </div>

        {probe && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-muted">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "size-2 rounded-full",
                  probe.ok ? "bg-emerald-500" : "bg-rose-500",
                )}
              />
              Worker analyse ({probe.url})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "size-2 rounded-full",
                  probe.controller_ok ? "bg-emerald-500" : "bg-amber-500",
                )}
              />
              Apprentissage bayésien ({probe.controller_url}) :{" "}
              {probe.controller_ok ? "prêt" : "injoignable"}
            </span>
          </div>
        )}
      </div>

      {/* Chaîne de traitement étape par étape */}
      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-xs">
        <div className="border-b border-line px-3.5 py-2.5">
          <p className="text-[11px] font-bold tracking-[0.12em] text-ink-muted uppercase">
            Chaîne de traitement (étapes activables)
          </p>
          <p className="mt-0.5 text-[11.5px] text-ink-muted">
            Chaque mail entrant est analysé localement. Vous recevez toujours tous vos mails : un
            spam est simplement catégorisé, rendu muet et rangé dans Spam.
          </p>
        </div>

        <div className="divide-y divide-line/80">
          <div className={cn("flex items-start gap-3 px-3.5 py-3", !enabled && "opacity-50")}>
            <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-soft">
              <ShieldCheck className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-4 items-center justify-center rounded-full bg-accent/15 text-[10px] font-bold text-accent">
                  1
                </span>
                <p className="text-[12.5px] font-bold text-ink">
                  Analyse technique &amp; catégorisation Spam
                </p>
              </div>
              <p className="mt-0.5 text-[11.5px] leading-snug text-ink-muted">
                Vérifie SPF, DKIM, DMARC, DNSBL et bayésien sur les mails reçus (hors Envoyés,
                Brouillons et expéditeurs approuvés). Au-dessus du seuil, le mail est catégorisé{" "}
                <strong className="font-semibold text-ink">Spam</strong> et coupé des notifications.
              </p>
            </div>
            <span className="mt-1 shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] font-semibold text-ink-muted">
              {enabled ? "Actif" : "Coupé"}
            </span>
          </div>

          <ChainToggle
            step={2}
            icon={<FolderInput className="size-4" />}
            label="Déplacer automatiquement dans le dossier Spam"
            hint="Range le mail dans le dossier Spam IMAP (jamais supprimé) pour garder la boîte de réception propre tout en permettant de le retrouver."
            checked={moveToSpam}
            disabled={!enabled}
            onChange={(value) => onUpdate({ rspamdMoveToSpam: value })}
          />

          <ChainToggle
            step={3}
            icon={<ShieldAlert className="size-4" />}
            label="Bouclier Phishing (alerte visuelle)"
            hint="Affiche un bandeau « Suspect · Phishing » et bloque l'analyse IA automatique en cas de signal PHISHING, DMARC_POLICY_REJECT ou usurpation d'expéditeur."
            checked={phishingAlerts}
            disabled={!enabled}
            onChange={(value) => onUpdate({ rspamdPhishingAlerts: value })}
          />

          <ChainToggle
            step={4}
            icon={<GraduationCap className="size-4" />}
            label="Apprentissage automatique (spam / non-spam)"
            hint="Déplacer un mail vers Spam entraîne Rspamd (/learnspam) ; sortir un faux positif de Spam vers la boîte de réception l'entraîne en légitime (/learnham)."
            checked={learnOnMove}
            disabled={!enabled}
            onChange={(value) => onUpdate({ rspamdLearnOnMove: value })}
          />
        </div>
      </div>

      {/* Sensibilité & adresse du démon */}
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="size-4 text-ink-soft" />
          <p className="text-[11px] font-bold tracking-[0.12em] text-ink-muted uppercase">
            Sensibilité &amp; connexion
          </p>
        </div>

        <div className="mt-3 space-y-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-ink">Seuil de détection spam</span>
              <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[12px] font-bold text-ink">
                {threshold.toFixed(1)}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {THRESHOLD_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => onUpdate({ rspamdThreshold: preset.value })}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors",
                    Math.abs(threshold - preset.value) < 0.05
                      ? "border-accent bg-accent/12 text-accent"
                      : "border-line bg-surface-2/60 text-ink-soft hover:text-ink",
                  )}
                >
                  {preset.label} ({preset.value})
                </button>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-3">
              <input
                type="range"
                min={1}
                max={20}
                step={0.5}
                value={Math.min(20, Math.max(1, threshold))}
                onChange={(e) => {
                  const parsed = Number.parseFloat(e.target.value);
                  if (Number.isFinite(parsed)) onUpdate({ rspamdThreshold: parsed });
                }}
                className="flex-1 accent-[var(--accent)]"
              />
              <input
                type="number"
                min={0}
                max={50}
                step={0.5}
                aria-label="Seuil spam Rspamd"
                value={threshold}
                onChange={(e) => {
                  const parsed = Number.parseFloat(e.target.value);
                  if (Number.isFinite(parsed)) {
                    onUpdate({ rspamdThreshold: Math.min(50, Math.max(0, parsed)) });
                  }
                }}
                className="w-20 rounded-lg border border-line bg-surface-2 px-2 py-1 text-right font-mono text-[12px] font-semibold text-ink outline-none focus:border-accent"
              />
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-[12px] font-semibold text-ink">Adresse du démon Rspamd</span>
            <input
              type="url"
              value={url}
              onChange={(e) => onUpdate({ rspamdUrl: e.target.value })}
              placeholder="http://127.0.0.1:11333"
              className="w-full rounded-lg border border-line bg-surface-2 px-3 py-1.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
            />
          </label>
        </div>
      </div>

      {/* Expéditeurs & domaines de confiance */}
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
        <TrustedWhitelistSection
          trustedSenders={decision.trustedSenders}
          trustedDomains={decision.trustedDomains}
          onUpdate={(patch) => onUpdate(patch)}
        />
      </div>
    </div>
  );
}
