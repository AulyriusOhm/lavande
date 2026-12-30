import { Loader2, PlugZap, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { LLM_PROVIDERS, VERTEX_LOCATIONS, VERTEX_MODELS, providerOf } from "@/lib/llm";
import { DEFAULT_COPILOT_CLIENT_ID, copilotModels } from "@/lib/copilot";
import { openExternal } from "@/lib/open-external";
import { formatTokens, resetAiStats } from "@/lib/ai-stats";
import { useAiUsageSummary, type useLlmSettings } from "@/components/ai-settings-controls";
import type { AiSettingsSource } from "@/components/ai-settings-source";
import { Card } from "@/components/ui/primitives";
import { Badge, DButton, Surface, TextInput } from "@/desktop/ui";
import { cn } from "@/lib/utils";

const LLM_FIELDS: {
  key: "endpoint" | "model" | "apiKey";
  label: string;
  aria: string;
  placeholder: string;
  password?: boolean;
}[] = [
  { key: "endpoint", label: "Endpoint", aria: "Endpoint du modèle", placeholder: "https://api.openai.com/v1" },
  { key: "model", label: "Modèle", aria: "Nom du modèle", placeholder: "gpt-4o-mini" },
  { key: "apiKey", label: "Clé API", aria: "Clé API", placeholder: "sk-…", password: true },
];

const MOBILE_FIELD =
  "focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";

export function SettingsTextInput({
  desktop,
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { desktop: boolean }) {
  return desktop ? (
    <TextInput {...props} className={className} />
  ) : (
    <input
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      {...props}
      className={cn(MOBILE_FIELD, className)}
    />
  );
}

export function VertexProjectRegionFields({
  desktop,
  labelCls,
  project,
  location,
  onProjectChange,
  onLocationChange,
  ariaSuffix = "",
}: {
  desktop: boolean;
  labelCls: string;
  project: string;
  location: string;
  onProjectChange: (value: string) => void;
  onLocationChange: (value: string) => void;
  ariaSuffix?: string;
}) {
  return (
    <div className={desktop ? "grid gap-2.5 md:grid-cols-2" : "grid grid-cols-2 gap-2"}>
      <label className={desktop ? "grid gap-1" : "block"}>
        <span className={labelCls}>
          {desktop ? "Projet Google Cloud (optionnel)" : "Projet (optionnel)"}
        </span>
        <SettingsTextInput
          desktop={desktop}
          aria-label={`Projet Google Cloud Vertex${ariaSuffix}`}
          type="text"
          placeholder={desktop ? "Vide = Express Mode" : "Express Mode"}
          value={project}
          onChange={(event) => onProjectChange(event.target.value)}
          className={desktop ? undefined : "mt-1.5"}
        />
      </label>
      <label className={desktop ? "grid gap-1" : "block"}>
        <span className={labelCls}>{desktop ? "Région Vertex" : "Région"}</span>
        <SettingsTextInput
          desktop={desktop}
          aria-label={`Région Vertex${ariaSuffix}`}
          type="text"
          list="vertex-locations"
          placeholder="global"
          value={location}
          onChange={(event) => onLocationChange(event.target.value)}
          className={desktop ? undefined : "mt-1.5"}
        />
      </label>
    </div>
  );
}

export function VertexJsonImportButton({
  desktop,
  onImport,
}: {
  desktop: boolean;
  onImport: (text: string) => void;
}) {
  return (
    <label
      className={cn(
        "focus-ring inline-flex shrink-0 cursor-pointer items-center rounded-xl border border-line bg-surface px-3 font-bold text-ink-soft",
        desktop ? "h-9 text-[11.5px] hover:bg-surface-2" : "min-h-11 text-[12px]",
      )}
    >
      {desktop ? "Importer JSON" : "JSON"}
      <input
        type="file"
        accept=".json,application/json"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          void file.text().then((text) => onImport(text.trim()));
        }}
      />
    </label>
  );
}

export function LlmSettingsCard({
  ai,
  ctrl,
  variant,
}: {
  ai: AiSettingsSource;
  ctrl: ReturnType<typeof useLlmSettings>;
  variant: "desktop" | "mobile";
}) {
  const { llm } = ai;
  const {
    copilot,
    copilotProvider,
    vertexProvider,
    isLlmReady,
    models,
    loadingModels,
    modelsError,
    loadModels,
    updateLlm,
    pickProvider,
    probing,
    probe,
    runProbe,
  } = ctrl;
  const desktop = variant === "desktop";
  const labelCls = desktop
    ? "text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase"
    : "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";
  const renderInput = (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <SettingsTextInput desktop={desktop} {...props} />
  );

  const content = (
    <>
      <p className={desktop ? "text-[12px] font-semibold leading-relaxed text-ink-soft" : "text-[12px] leading-relaxed font-medium text-ink-muted"}>
        {copilotProvider
          ? "GitHub Copilot répond par le démon, qui garde les jetons : connecte ton compte GitHub, puis choisis un modèle."
          : vertexProvider
            ? "Google Cloud Vertex AI répond par le démon (clé API Express Mode ou compte de service JSON avec jeton OAuth2 auto-renouvelé)."
            : desktop
              ? "Branche un modèle compatible OpenAI pour les suggestions de réponse et la réécriture. Sans configuration, Lavande propose des réponses locales."
              : "Branche un modèle compatible OpenAI pour les suggestions de réponse, la réécriture et les résumés. Sans configuration, Lavande propose des réponses locales."}
      </p>
      <div
        role="group"
        aria-label="Fournisseur du modèle IA"
        className={desktop ? "mt-3 flex flex-wrap gap-1.5" : "grid grid-cols-2 gap-1.5 sm:grid-cols-3"}
      >
        {LLM_PROVIDERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={providerOf(llm) === entry.id}
            onClick={() => pickProvider(entry.id)}
            className={
              desktop
                ? cn(
                    "focus-ring h-8 rounded-full border px-3 text-[12px] font-bold transition-colors",
                    providerOf(llm) === entry.id
                      ? "border-accent bg-accent-soft text-accent-ink"
                      : "border-line bg-surface text-ink-soft hover:bg-surface-2",
                  )
                : cn(
                    "focus-ring min-h-11 rounded-xl border px-2 text-[12px] font-semibold wrap-anywhere transition-colors",
                    providerOf(llm) === entry.id
                      ? "border-accent bg-accent-soft text-accent-ink"
                      : "border-line bg-surface text-ink-soft",
                  )
            }
          >
            {entry.label}
          </button>
        ))}
      </div>
      {copilotProvider ? (
        <div className={desktop ? "mt-3 grid gap-2.5" : "space-y-3"}>
          <div className={cn("border border-line bg-surface-2/60 p-3", desktop ? "rounded-xl" : "rounded-2xl")}>
            {copilot.connected ? (
              <div className={desktop ? "flex flex-wrap items-center justify-between gap-2" : "space-y-2"}>
                <p className="text-[12.5px] font-semibold text-ink">{`Connecté · ${copilot.login ?? "GitHub"}`}</p>
                {desktop ? (
                  <DButton variant="soft" size="sm" disabled={copilot.busy} onClick={() => copilot.disconnect()}>
                    Se déconnecter
                  </DButton>
                ) : (
                  <button
                    type="button"
                    disabled={copilot.busy}
                    onClick={() => copilot.disconnect()}
                    className="focus-ring min-h-11 w-full rounded-full border border-line bg-surface px-4 text-[12.5px] font-bold text-ink-soft disabled:opacity-40"
                  >
                    Se déconnecter
                  </button>
                )}
              </div>
            ) : copilot.userCode ? (
              <div className={desktop ? "grid gap-2" : "space-y-2"}>
                <p className={desktop ? "text-[12.5px] font-semibold text-ink-soft" : "text-[12px] font-semibold text-ink-soft"}>
                  Recopie ce code sur la page GitHub ouverte :
                </p>
                <p className={cn("font-mono font-bold tracking-[0.18em] text-ink", desktop ? "text-[20px]" : "text-center text-[22px]")}>
                  {copilot.userCode}
                </p>
                {desktop ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <DButton
                      variant="soft"
                      size="sm"
                      onClick={() => copilot.verificationUri && openExternal(copilot.verificationUri)}
                    >
                      Ouvrir la page GitHub
                    </DButton>
                    <Badge tone="sky">en attente de validation…</Badge>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => copilot.verificationUri && openExternal(copilot.verificationUri)}
                      className="focus-ring min-h-11 w-full rounded-full border border-line bg-surface px-4 text-[12.5px] font-bold text-ink-soft"
                    >
                      Ouvrir la page GitHub
                    </button>
                    <p className="text-center text-[11.5px] font-semibold text-ink-muted">en attente de validation…</p>
                  </>
                )}
              </div>
            ) : (
              <div className={desktop ? "flex flex-wrap items-center justify-between gap-2" : "space-y-2"}>
                <p className={desktop ? "text-[12.5px] font-semibold text-ink-soft" : "text-[12px] font-semibold text-ink-soft"}>
                  Aucun compte GitHub connecté.
                </p>
                {desktop ? (
                  <DButton variant="primary" size="sm" disabled={copilot.busy} onClick={() => copilot.connect()}>
                    {copilot.busy ? "Connexion…" : "Se connecter à GitHub"}
                  </DButton>
                ) : (
                  <button
                    type="button"
                    disabled={copilot.busy}
                    onClick={() => copilot.connect()}
                    className="focus-ring min-h-11 w-full rounded-full bg-accent px-4 text-[12.5px] font-bold text-accent-contrast disabled:opacity-40"
                  >
                    {copilot.busy ? "Connexion…" : "Se connecter à GitHub"}
                  </button>
                )}
              </div>
            )}
            {copilot.error ? (
              <p
                className={cn(
                  "mt-2 leading-relaxed font-semibold break-words bg-rose-500/10 text-rose-600 dark:text-rose-300",
                  desktop ? "rounded-xl px-2.5 py-2 text-[12.5px]" : "rounded-2xl px-3 py-2 text-[12px]",
                )}
              >
                {copilot.error}
              </p>
            ) : null}
          </div>
          <label className={desktop ? "grid gap-1" : "block"}>
            <span className={labelCls}>Modèle</span>
            {renderInput({
              "aria-label": "Nom du modèle",
              list: "copilot-models",
              placeholder: "gpt-4o",
              value: llm.model,
              onChange: (event) => updateLlm("model", event.target.value),
              className: desktop ? undefined : "mt-1.5",
            })}
            <datalist id="copilot-models">
              {(models.length > 0 ? models : copilotModels()).map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </label>
          <label className={desktop ? "grid gap-1" : "block"}>
            <span className={labelCls}>Client ID GitHub Copilot</span>
            {renderInput({
              "aria-label": "Client ID GitHub Copilot",
              placeholder: DEFAULT_COPILOT_CLIENT_ID,
              value: llm.copilotClientId ?? "",
              onChange: (event) => updateLlm("copilotClientId", event.target.value),
              className: desktop ? undefined : "mt-1.5",
            })}
            <span className={cn("text-[11px] font-medium text-ink-muted", !desktop && "mt-1 block")}>
              Vide · l'application Copilot par défaut est utilisée.
            </span>
          </label>
        </div>
      ) : (
        <div className={desktop ? "mt-3 grid gap-2.5" : "space-y-3"}>
          {vertexProvider ? (
            <VertexProjectRegionFields
              desktop={desktop}
              labelCls={labelCls}
              project={llm.vertexProject ?? ""}
              location={llm.vertexLocation ?? ""}
              onProjectChange={(value) => updateLlm("vertexProject", value)}
              onLocationChange={(value) => updateLlm("vertexLocation", value)}
            />
          ) : null}
          {LLM_FIELDS.map((field) => (
            <div key={field.key} className={desktop ? "grid gap-1" : "block"}>
              <span className={labelCls}>
                {vertexProvider && field.key === "endpoint"
                  ? "Endpoint personnalisé (optionnel)"
                  : vertexProvider && field.key === "apiKey"
                    ? "Clé API ou compte de service JSON"
                    : field.label}
              </span>
              <div className={cn("flex items-center gap-2", !desktop && "mt-1.5")}>
                {renderInput({
                  "aria-label": field.aria,
                  type: field.password ? "password" : "text",
                  list: field.key === "model" ? "llm-models" : undefined,
                  placeholder:
                    field.key === "apiKey" && ai.llmHasKey
                      ? vertexProvider
                        ? "•••••••• (remplacer)"
                        : "•••••••• (remplacer la clé)"
                      : vertexProvider && field.key === "endpoint"
                        ? "Auto (Express Mode ou projet / région)"
                        : vertexProvider && field.key === "model"
                          ? VERTEX_MODELS[0]
                          : vertexProvider && field.key === "apiKey"
                            ? "AQ.… ou JSON de compte de service"
                            : field.placeholder,
                  value: llm[field.key],
                  onChange: (event) => updateLlm(field.key, event.target.value),
                  className: desktop ? undefined : "min-w-0 flex-1 w-auto",
                })}
                {vertexProvider && field.key === "apiKey" ? (
                  <VertexJsonImportButton
                    desktop={desktop}
                    onImport={(text) => updateLlm("apiKey", text)}
                  />
                ) : null}
              </div>
            </div>
          ))}
          {ai.webmail || vertexProvider ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-ink-muted">
                {ai.llmHasKey
                  ? ai.webmail
                    ? "Clé enregistrée sur le serveur"
                    : "Identifiant enregistré au trousseau"
                  : ai.webmail
                    ? "Aucune clé enregistrée sur le serveur"
                    : "Aucun identifiant enregistré au trousseau"}
              </span>
              {ai.llmHasKey ? (
                desktop ? (
                  <DButton variant="ghost" size="sm" onClick={() => ai.clearLlmKey()}>
                    <Trash2 className="size-3.5" />
                    Effacer la clé
                  </DButton>
                ) : (
                  <button
                    type="button"
                    onClick={() => ai.clearLlmKey()}
                    className="focus-ring min-h-11 rounded-full border border-line bg-surface px-3 text-[12px] font-bold text-ink-soft"
                  >
                    Effacer la clé
                  </button>
                )
              ) : null}
            </div>
          ) : null}
          <datalist id="llm-models">
            {(vertexProvider && models.length === 0 ? [...VERTEX_MODELS] : models).map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
          <datalist id="vertex-locations">
            {VERTEX_LOCATIONS.map((loc) => (
              <option key={loc} value={loc} />
            ))}
          </datalist>
        </div>
      )}
      {desktop ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <DButton variant="primary" size="sm" disabled={!isLlmReady || probing} onClick={() => void runProbe()}>
            {probing ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />}
            {probing ? "Test en cours…" : "Tester la connexion"}
          </DButton>
          {copilotProvider || vertexProvider ? null : (
            <DButton
              variant="soft"
              size="sm"
              disabled={!llm.endpoint.trim() || (!llm.apiKey.trim() && !ai.llmHasKey) || loadingModels}
              onClick={() => void loadModels()}
            >
              {loadingModels ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              {loadingModels ? "Chargement…" : "Charger les modèles"}
            </DButton>
          )}
          {probe ? <Badge tone={probe.ok ? "green" : "rose"}>{probe.ok ? "connexion établie" : "échec"}</Badge> : null}
          {models.length > 0 ? <Badge tone="sky">{`${models.length} modèle(s) disponible(s)`}</Badge> : null}
        </div>
      ) : (
        <>
          <button
            type="button"
            disabled={!isLlmReady || probing}
            onClick={() => void runProbe()}
            className="focus-ring min-h-11 w-full rounded-full bg-accent px-4 text-[12.5px] font-bold text-accent-contrast transition-opacity disabled:opacity-40"
          >
            {probing ? "Test en cours…" : "Tester la connexion"}
          </button>
          {copilotProvider || vertexProvider ? null : (
            <button
              type="button"
              disabled={!llm.endpoint.trim() || (!llm.apiKey.trim() && !ai.llmHasKey) || loadingModels}
              onClick={() => void loadModels()}
              className="focus-ring min-h-11 w-full rounded-full border border-line bg-surface px-4 text-[12.5px] font-bold text-ink-soft transition-colors disabled:opacity-40"
            >
              {loadingModels ? "Chargement…" : "Charger les modèles"}
            </button>
          )}
        </>
      )}
      {modelsError ? (
        <p
          className={cn(
            "leading-relaxed font-semibold break-words bg-rose-500/10 text-rose-600 dark:text-rose-300",
            desktop ? "mt-2 rounded-xl px-2.5 py-2 text-[12.5px]" : "rounded-2xl px-3 py-2 text-[12px]",
          )}
        >
          {`Liste indisponible · ${modelsError}`}
        </p>
      ) : null}
      {probe ? (
        <p
          className={cn(
            "leading-relaxed font-semibold break-words",
            desktop ? "mt-2 rounded-xl px-2.5 py-2 text-[12.5px]" : "rounded-2xl px-3 py-2 text-[12px]",
            probe.ok
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "bg-rose-500/10 text-rose-600 dark:text-rose-300",
          )}
        >
          {probe.ok
            ? copilotProvider
              ? probe.text
              : `Réponse du modèle · ${probe.text}`
            : `Échec · ${probe.text}`}
        </p>
      ) : null}
      <p className={desktop ? "mt-2.5 text-[12.5px] leading-snug font-semibold text-ink-muted" : "text-[11.5px] leading-relaxed font-medium text-ink-muted"}>
        {isLlmReady
          ? "IA active · les propositions utilisent le modèle configuré."
          : "IA inactive · propositions locales uniquement."}
      </p>
    </>
  );

  return desktop ? (
    <Surface className="mt-3 p-4">{content}</Surface>
  ) : (
    <Card className="mx-5 space-y-3 p-3.5">{content}</Card>
  );
}

export function AiUsageCard({ variant }: { variant: "desktop" | "mobile" }) {
  const { aiUsage, aiDays, aiPeak, aiModels, decisionAvgLatency } = useAiUsageSummary();
  const desktop = variant === "desktop";
  const scopeLabel = aiUsage.devices > 1 ? `tous appareils · ${aiUsage.devices}` : "cet appareil";

  const content = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            desktop
              ? "text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase"
              : "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase"
          }
        >
          Consommation
        </span>
        {desktop ? (
          <Badge tone={aiUsage.devices > 1 ? "accent" : "neutral"}>{scopeLabel}</Badge>
        ) : (
          <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-muted">
            {scopeLabel}
          </span>
        )}
      </div>
      <dl className={cn("grid grid-cols-3 gap-2 text-center", desktop && "mt-3")}>
        {[
          { label: "Appels LLM", value: formatTokens(aiUsage.combined.total.calls) },
          { label: "Entrée", value: formatTokens(aiUsage.combined.total.prompt) },
          { label: "Sortie", value: formatTokens(aiUsage.combined.total.completion) },
        ].map((metric) => (
          <div key={metric.label} className="rounded-xl bg-surface-2 px-2 py-2">
            <dt className="text-[10px] font-bold tracking-[0.1em] text-ink-muted uppercase">{metric.label}</dt>
            <dd className="text-[15px] font-extrabold text-ink">{metric.value}</dd>
          </div>
        ))}
      </dl>
      <dl className={cn("grid grid-cols-3 gap-2 text-center", desktop && "mt-2")}>
        {[
          { label: "Décisions", value: formatTokens(aiUsage.combined.decision.calls) },
          { label: "LLM évités", value: formatTokens(aiUsage.combined.decision.llmSaved) },
          {
            label: aiUsage.combined.decision.energyJoules > 0 ? "Énergie" : "Latence",
            value:
              aiUsage.combined.decision.energyJoules > 0
                ? `${aiUsage.combined.decision.energyJoules.toFixed(0)} J`
                : `${decisionAvgLatency} ms`,
          },
        ].map((metric) => (
          <div key={metric.label} className="rounded-xl bg-accent-soft/45 px-2 py-2">
            <dt className="text-[10px] font-bold tracking-[0.1em] text-accent-ink uppercase">{metric.label}</dt>
            <dd className="text-[15px] font-extrabold text-ink">{metric.value}</dd>
          </div>
        ))}
      </dl>
      {aiModels.length > 0 ? (
        <ul className={cn("space-y-1", desktop && "mt-3")}>
          {aiModels.map((entry) => (
            <li key={entry.model} className="flex items-center justify-between gap-2 text-[12px] font-semibold text-ink-soft">
              <span className="truncate">{entry.model}</span>
              <span className="shrink-0 text-ink-muted">
                {`${formatTokens(entry.usage.calls)} appel(s) · ${formatTokens(entry.usage.prompt + entry.usage.completion)} tokens`}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={desktop ? "mt-3 text-[12px] font-semibold text-ink-muted" : "text-[12px] leading-relaxed font-medium text-ink-muted"}>
          Aucun appel enregistré · les tokens sont comptés à chaque réponse du modèle.
        </p>
      )}
      <div className={cn("flex items-end justify-between gap-1.5", desktop && "mt-3")}>
        {aiDays.map((entry) => (
          <div key={entry.day} className="flex flex-1 flex-col items-center gap-1">
            <div
              className="w-full rounded-t-md bg-accent/70"
              style={{ height: `${Math.max(3, (entry.usage.calls / aiPeak) * 40)}px` }}
              title={`${entry.day} · ${entry.usage.calls} appel(s)`}
            />
            <span className="text-[9.5px] font-bold text-ink-muted">{entry.day.slice(8)}</span>
          </div>
        ))}
      </div>
      <div className={cn("flex items-center justify-between gap-2", desktop && "mt-3")}>
        <span className={desktop ? "text-[11.5px] font-semibold text-ink-muted" : "text-[11px] font-semibold text-ink-muted"}>
          7 derniers jours · 90 jours conservés
        </span>
        {desktop ? (
          <DButton variant="ghost" size="sm" aria-label="Réinitialiser la consommation" onClick={() => resetAiStats()}>
            <RotateCcw className="size-3.5" />
            Réinitialiser
          </DButton>
        ) : (
          <button
            type="button"
            aria-label="Réinitialiser la consommation"
            onClick={() => resetAiStats()}
            className="focus-ring rounded-full border border-line px-3 py-1.5 text-[11.5px] font-bold text-ink-soft"
          >
            Réinitialiser
          </button>
        )}
      </div>
    </>
  );

  return desktop ? (
    <Surface className="mt-3 p-4">{content}</Surface>
  ) : (
    <Card className="mx-5 mt-3 space-y-3 p-3.5">{content}</Card>
  );
}
