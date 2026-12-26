import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Switch } from "@/components/ui/primitives";
import type { Invoke } from "@/extensions/sdk";
import { field, primary, secondary } from "@/extensions/styles";
import { errorText, type ApiRspamdProbeReply } from "@/lib/api";

type Settings = {
  threshold: number;
  moveToSpam: boolean;
  phishingAlerts: boolean;
  learnOnMove: boolean;
};

type RspamdActions = {
  settings: { input: Record<string, never>; output: Settings };
  save: { input: { settings: Settings }; output: Settings };
  probe: { input: Record<string, never>; output: ApiRspamdProbeReply };
};

const options = [
  ["moveToSpam", "Déplacer vers Spam", "Déplacer automatiquement les messages qui atteignent le seuil."],
  ["phishingAlerts", "Alertes de phishing", "Me prévenir en cas de tentative d’hameçonnage."],
  ["learnOnMove", "Apprendre de mes déplacements", "Utiliser mes déplacements vers ou depuis Spam pour entraîner Rspamd."],
] as const;

function checkedSettings(value: Settings) {
  if (!Number.isFinite(value?.threshold) || value.threshold < 0 || value.threshold > 50
    || options.some(([key]) => typeof value[key] !== "boolean")) {
    throw new Error("Réglages Rspamd invalides.");
  }
  return value;
}

export default function AntispamSettings({ invoke, signal }: { invoke: Invoke<RspamdActions>; signal: AbortSignal }) {
  const [settings, setSettings] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [probe, setProbe] = useState<ApiRspamdProbeReply>();

  useEffect(() => {
    if (signal.aborted) return;
    invoke("settings", {}).then(checkedSettings).then((value) => {
      if (!signal.aborted) setSettings(value);
    }).catch((reason) => {
      if (!signal.aborted) setError(errorText(reason));
    });
  }, [invoke, signal]);

  if (!settings) return error ? <p role="alert">{error}</p> : <p role="status">Chargement des réglages…</p>;
  const valid = settings.threshold >= 0 && settings.threshold <= 50;

  const change = (patch: Partial<Settings>) => {
    setSettings({ ...settings, ...patch });
    setSaved(false);
    setError("");
  };

  async function run(action: "save" | "probe") {
    if (!settings || busy || signal.aborted) return;
    setBusy(true);
    setSaved(false);
    setError("");
    setProbe(undefined);
    try {
      if (action === "probe") {
        const result = await invoke("probe", {});
        if (!signal.aborted) setProbe(result);
      } else {
        const value = checkedSettings(await invoke("save", { settings }));
        if (!signal.aborted) {
          setSettings(value);
          setSaved(true);
        }
      }
    } catch (reason) {
      if (!signal.aborted) setError(errorText(reason));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="min-w-0 space-y-3" aria-busy={busy}>
      <p>Rspamd est requis. Installez-le séparément sur cette instance : <code className="break-all">http://127.0.0.1:11333</code> (contrôleur : port 11334).</p>
      <button type="button" className={secondary} disabled={busy} onClick={() => run("probe")}>
        <RefreshCw size={15} aria-hidden />Tester Rspamd
      </button>
      {probe && (
        <div role="status" className="rounded-xl bg-surface-2 p-3">
          <p className="font-semibold text-ink">{probe.ok ? "Rspamd opérationnel" : "Rspamd injoignable"}{probe.latency_ms !== null && ` · ${probe.latency_ms} ms`}</p>
          <p>Contrôleur : {probe.controller_ok ? "prêt" : "injoignable"}</p>
          <p>Analysés : {probe.scored_count} · Spam : {probe.spam_count} · Phishing : {probe.phishing_count}</p>
          {probe.error && <p>{probe.error}</p>}
        </div>
      )}
      <label className="flex flex-wrap items-center justify-between gap-2 font-semibold text-ink">
        Seuil de spam
        <input type="number" inputMode="decimal" min={0} max={50} step="any" required disabled={busy}
          className={`${field} max-w-24 text-base`} aria-invalid={!valid}
          value={Number.isNaN(settings.threshold) ? "" : settings.threshold}
          onChange={(event) => change({ threshold: event.target.valueAsNumber })} />
      </label>
      <p className={valid ? "text-ink-muted" : "text-red-700 dark:text-red-300"}>De 0 à 50. Plus le seuil est bas, plus le filtre est strict. Par défaut : 6.</p>
      {options.map(([key, label, hint]) => (
        <div key={key} className="flex items-center gap-3 border-t border-line pt-3">
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">{label}</p>
            <p className="text-ink-muted">{hint}</p>
          </div>
          <Switch label={label} checked={settings[key]} disabled={busy} onChange={(value) => change({ [key]: value })} />
        </div>
      ))}
      <button type="button" className={`${primary} w-full sm:w-auto`} disabled={!valid || busy} onClick={() => run("save")}>Enregistrer</button>
      {saved && <p role="status">Réglages enregistrés.</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
