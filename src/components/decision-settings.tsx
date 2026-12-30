import { useState } from "react";
import { Bell, KeyRound, Loader2, Lock, PlugZap, Sparkles } from "lucide-react";
import {
  DECISION_PROVIDERS,
  NOTIFIABLE_TAGS,
  RECENT_MAILS_MAX,
  RECENT_MAILS_MIN,
  TAG_LABELS,
  THRESHOLD_PRESETS,
  clampRecentMailCount,
  decisionReady,
  tagNotificationDefault,
  type DecisionAuthHeader,
  type DecisionProtocol,
  type NotifFilterMode,
  type ThresholdPresetId,
} from "@/lib/decision";
import { INBOX_VIEWS } from "@/lib/triage";
import { useDecisionSettings } from "@/components/ai-settings-controls";
import type { AiSettingsSource } from "@/components/ai-settings-source";
import { categoryColorStyle } from "@/components/category-manager-sheet";
import { TrustedWhitelistSection } from "@/components/trusted-whitelist";
import { ImagesAllowedSection } from "@/components/images-allowed";
import { Card, ToggleRow } from "@/components/ui/primitives";
import { Badge, DButton, SectionLabel, Surface, TextInput } from "@/desktop/ui";
import { cn } from "@/lib/utils";

const THRESHOLD_SLIDERS = [
  { key: "llmEscalate", label: "Escalade vers le LLM", min: 0.2, max: 0.9 },
  { key: "category", label: "Catégories & badges", min: 0.3, max: 0.95 },
  { key: "security", label: "Bouclier sécurité", min: 0.5, max: 0.98 },
  { key: "folder", label: "Suggestion de dossier", min: 0.5, max: 0.98 },
] as const;

const AUTH_HEADERS: { id: DecisionAuthHeader; label: string }[] = [
  { id: "bearer", label: "Bearer" },
  { id: "api_key", label: "Api-Key" },
  { id: "x_goog_api_key", label: "x-goog" },
  { id: "none", label: "Aucune" },
];

const NOTIF_MODES: { id: NotifFilterMode; label: string }[] = [
  { id: "all", label: "Toutes" },
  { id: "smart", label: "Intelligentes" },
  { id: "urgent_only", label: "Urgentes & TOTP" },
];

const MOBILE_FIELD =
  "focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";

export function DecisionSettingsCard({
  ai,
  daemon,
  readOnly,
  variant,
  onOpenCategories,
}: {
  ai: AiSettingsSource;
  daemon: boolean;
  readOnly: boolean;
  variant: "desktop" | "mobile";
  onOpenCategories: () => void;
}) {
  const { decision } = ai;
  const {
    updateDecision,
    pickDecisionProvider,
    applyThresholdPreset,
    decisionPreset,
    activeThresholdPreset,
    decisionProbing,
    decisionProbeState,
    runDecisionProbe,
  } = useDecisionSettings(ai, daemon);
  const [thresholdsOpen, setThresholdsOpen] = useState(false);

  const desktop = variant === "desktop";
  const labelCls = desktop
    ? "text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase"
    : "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";
  const pillCls = (active: boolean) =>
    cn(
      "focus-ring rounded-full border px-3 text-[12px] font-bold transition-colors",
      desktop ? "h-8" : "min-h-11",
      active
        ? "border-accent bg-accent-soft text-accent-ink"
        : cn("border-line bg-surface text-ink-soft", desktop && "hover:bg-surface-2"),
    );
  const renderInput = (props: React.InputHTMLAttributes<HTMLInputElement>) =>
    desktop ? (
      <TextInput {...props} />
    ) : (
      <input
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        {...props}
        className={cn(MOBILE_FIELD, props.className)}
      />
    );

  const toggleRow = (
    <ToggleRow
      icon={<Sparkles className="size-4" />}
      label="Activer le modèle de décision"
      hint={
        decisionReady(decision)
          ? `${decision.model} · triage et filtres actifs`
          : "Configure un endpoint (ex. NeuralWatt mammoth-1)"
      }
      checked={decision.enabled}
      onChange={(value) => updateDecision({ enabled: value })}
    />
  );

  const body = (
    <>
      {desktop ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionLabel>Modèle de décision · Système 1</SectionLabel>
          <Badge tone={decisionReady(decision) ? "green" : "neutral"}>
            {decisionReady(decision) ? "actif · rapide" : "inactif"}
          </Badge>
        </div>
      ) : null}
      <p className={desktop ? "text-[12px] font-semibold leading-relaxed text-ink-soft" : "text-[12px] leading-relaxed font-medium text-ink-muted"}>
        Triage ultra-rapide, catégories, détection TOTP, sécurité anti-phishing et filtrage avant LLM. Sans modèle de
        décision, les modes intelligents automatiques sont désactivés ; seules la réécriture, la correction et l'analyse
        manuelle LLM restent actives.
      </p>
      {desktop ? <div className="overflow-hidden rounded-2xl border border-line">{toggleRow}</div> : toggleRow}
      <div
        role="group"
        aria-label="Fournisseur du modèle de décision"
        className={desktop ? "flex flex-wrap gap-1.5" : "grid grid-cols-2 gap-1.5 sm:grid-cols-3"}
      >
        {DECISION_PROVIDERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={decision.provider === entry.id}
            onClick={() => pickDecisionProvider(entry.id)}
            className={
              desktop
                ? pillCls(decision.provider === entry.id)
                : cn(
                    "focus-ring min-h-11 rounded-xl border px-2 text-[12px] font-semibold wrap-anywhere transition-colors",
                    decision.provider === entry.id
                      ? "border-accent bg-accent-soft text-accent-ink"
                      : "border-line bg-surface text-ink-soft",
                  )
            }
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div className={desktop ? "grid gap-2.5" : "space-y-3"}>
        <label className={desktop ? "grid gap-1" : "block"}>
          <span className={labelCls}>
            {decision.provider === "vertex" ? "Endpoint décision (optionnel)" : "Endpoint décision"}
          </span>
          {renderInput({
            "aria-label": "Endpoint du modèle de décision",
            type: "text",
            placeholder:
              decision.provider === "vertex"
                ? "Auto (Express Mode ou projet / région)"
                : "https://api.neuralwatt.com/v1/systemone",
            value: decision.endpoint,
            onChange: (event) => updateDecision({ endpoint: event.target.value }),
            className: desktop ? undefined : "mt-1.5",
          })}
        </label>
        {decision.provider === "vertex" ? (
          <div className={desktop ? "grid gap-2.5 md:grid-cols-2" : "grid grid-cols-2 gap-2"}>
            <label className={desktop ? "grid gap-1" : "block"}>
              <span className={labelCls}>{desktop ? "Projet Google Cloud (optionnel)" : "Projet (optionnel)"}</span>
              {renderInput({
                "aria-label": "Projet Google Cloud Vertex (décision)",
                type: "text",
                placeholder: desktop ? "Vide = Express Mode" : "Express Mode",
                value: decision.vertexProject ?? "",
                onChange: (event) => updateDecision({ vertexProject: event.target.value }),
                className: desktop ? undefined : "mt-1.5",
              })}
            </label>
            <label className={desktop ? "grid gap-1" : "block"}>
              <span className={labelCls}>{desktop ? "Région Vertex" : "Région"}</span>
              {renderInput({
                "aria-label": "Région Vertex (décision)",
                type: "text",
                list: "vertex-locations",
                placeholder: "global",
                value: decision.vertexLocation ?? "",
                onChange: (event) => updateDecision({ vertexLocation: event.target.value }),
                className: desktop ? undefined : "mt-1.5",
              })}
            </label>
          </div>
        ) : null}
        <label className={desktop ? "grid gap-1" : "block"}>
          <span className={labelCls}>Modèle décision</span>
          {renderInput({
            "aria-label": "Nom du modèle de décision",
            type: "text",
            list: "decision-models",
            placeholder: "mammoth-1",
            value: decision.model,
            onChange: (event) => updateDecision({ model: event.target.value }),
            className: desktop ? undefined : "mt-1.5",
          })}
          <datalist id="decision-models">
            {decisionPreset.models.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </label>
        {decision.provider === "custom" ? (
          <div className={desktop ? "grid gap-2.5 md:grid-cols-2" : "grid grid-cols-2 gap-2"}>
            <div>
              <span className={labelCls}>Protocole</span>
              <div className={cn("mt-1.5 flex", desktop ? "gap-1.5" : "gap-1")}>
                {(["systemone", "jev", "google"] as DecisionProtocol[]).map((proto) => (
                  <button
                    key={proto}
                    type="button"
                    aria-pressed={decision.protocol === proto}
                    onClick={() => updateDecision({ protocol: proto })}
                    className={cn(
                      "focus-ring flex-1 rounded-xl border px-2 text-[11.5px] font-bold",
                      desktop ? "h-9" : "min-h-11",
                      decision.protocol === proto
                        ? "border-accent bg-accent-soft text-accent-ink"
                        : "border-line bg-surface text-ink-soft",
                    )}
                  >
                    {proto === "systemone" ? "SystemOne" : proto === "jev" ? "Jev" : "Google"}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className={labelCls}>En-tête Auth</span>
              <div className={cn("mt-1.5 flex", desktop ? "gap-1.5" : "gap-1")}>
                {AUTH_HEADERS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={decision.authHeader === opt.id}
                    onClick={() => updateDecision({ authHeader: opt.id })}
                    className={cn(
                      "focus-ring flex-1 rounded-xl border font-bold",
                      desktop ? "h-9 px-2 text-[11.5px]" : "min-h-11 px-1.5 text-[11px]",
                      decision.authHeader === opt.id
                        ? "border-accent bg-accent-soft text-accent-ink"
                        : "border-line bg-surface text-ink-soft",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}
        {decision.authHeader !== "none" ? (
          <div className={desktop ? "grid gap-1" : "block"}>
            <span className={labelCls}>
              {decision.provider === "vertex"
                ? decision.daemonHasKey
                  ? "Clé API ou compte de service JSON (enregistré)"
                  : "Clé API ou compte de service JSON"
                : decision.daemonHasKey
                  ? ai.webmail
                    ? "Clé API décision (enregistrée sur le serveur)"
                    : "Clé API décision (enregistrée au trousseau)"
                  : "Clé API décision"}
            </span>
            <div className={cn("flex items-center gap-2", !desktop && "mt-1.5")}>
              {renderInput({
                "aria-label": "Clé API du modèle de décision",
                type: "password",
                placeholder: decision.daemonHasKey
                  ? "•••••••• (remplacer)"
                  : decision.provider === "vertex"
                    ? "AQ.… ou JSON de compte de service"
                    : "nw-…",
                value: decision.apiKey,
                onChange: (event) => updateDecision({ apiKey: event.target.value }),
                className: desktop ? undefined : "min-w-0 flex-1 w-auto",
              })}
              {decision.provider === "vertex" ? (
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
                      void file.text().then((content) => updateDecision({ apiKey: content.trim() }));
                    }}
                  />
                </label>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {desktop ? (
        <div className="flex flex-wrap items-center gap-2">
          <DButton
            variant="primary"
            size="sm"
            disabled={!decisionReady({ ...decision, enabled: true }) || decisionProbing}
            onClick={() => void runDecisionProbe()}
          >
            {decisionProbing ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />}
            {decisionProbing ? "Test en cours…" : "Tester le modèle de décision"}
          </DButton>
          {decisionProbeState ? (
            <Badge tone={decisionProbeState.ok ? "green" : "rose"}>
              {decisionProbeState.ok ? "connexion établie" : "échec"}
            </Badge>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          disabled={!decisionReady({ ...decision, enabled: true }) || decisionProbing}
          onClick={() => void runDecisionProbe()}
          className="focus-ring min-h-11 w-full rounded-full bg-accent px-4 text-[12.5px] font-bold text-accent-contrast transition-opacity disabled:opacity-40"
        >
          {decisionProbing ? "Test en cours…" : "Tester le modèle de décision"}
        </button>
      )}
      {decisionProbeState ? (
        <p
          className={cn(
            "leading-relaxed font-semibold break-words",
            desktop ? "rounded-xl px-2.5 py-2 text-[12.5px]" : "rounded-2xl px-3 py-2 text-[12px]",
            decisionProbeState.ok
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "bg-rose-500/10 text-rose-600 dark:text-rose-300",
          )}
        >
          {decisionProbeState.ok
            ? `Modèle de décision · ${decisionProbeState.text}`
            : `Échec décision · ${decisionProbeState.text}`}
        </p>
      ) : null}
      <div className="space-y-2 border-t border-line/70 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className={labelCls}>Seuils de confiance</span>
          <button
            type="button"
            onClick={() => setThresholdsOpen((open) => !open)}
            className="focus-ring rounded-full border border-line px-2.5 py-1 text-[11px] font-bold text-ink-soft hover:bg-surface-2"
          >
            {thresholdsOpen ? "Masquer le détail" : "Ajuster"}
          </button>
        </div>
        <div role="group" aria-label="Profil de seuils de décision" className="flex flex-wrap gap-1.5">
          {(["prudent", "balanced", "strict"] as ThresholdPresetId[]).map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed={activeThresholdPreset === preset}
              onClick={() => applyThresholdPreset(preset)}
              className={pillCls(activeThresholdPreset === preset)}
            >
              {THRESHOLD_PRESETS[preset].label}
            </button>
          ))}
          {activeThresholdPreset === "custom" ? (
            <span
              className={cn(
                "inline-flex items-center rounded-full border border-accent/40 bg-accent-soft/50 px-3 text-[11.5px] font-bold text-accent-ink",
                desktop ? "h-8" : "min-h-11",
              )}
            >
              Personnalisé
            </span>
          ) : null}
        </div>
        {thresholdsOpen ? (
          <div className={cn("rounded-2xl bg-surface-2/60 p-3", desktop ? "grid gap-2.5 md:grid-cols-2" : "space-y-2.5")}>
            {THRESHOLD_SLIDERS.map((slider) => (
              <label key={slider.key} className="block space-y-1">
                <div className="flex items-center justify-between text-[11.5px] font-semibold text-ink-soft">
                  <span>{slider.label}</span>
                  <span className="font-mono text-ink">{`${Math.round(decision.thresholds[slider.key] * 100)} %`}</span>
                </div>
                <input
                  aria-label={slider.label}
                  type="range"
                  min={slider.min}
                  max={slider.max}
                  step={0.05}
                  value={decision.thresholds[slider.key]}
                  onChange={(event) =>
                    updateDecision({
                      thresholds: { ...decision.thresholds, [slider.key]: Number(event.target.value) },
                    })
                  }
                  className="w-full accent-[var(--accent)]"
                />
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className="space-y-1.5 border-t border-line/70 pt-3">
        <span className={labelCls}>Vue par défaut de la boîte</span>
        <div role="group" aria-label="Vue par défaut de la boîte" className="flex flex-wrap gap-1.5">
          {[
            ...INBOX_VIEWS,
            ...decision.customCategories.map((cat) => ({ id: `custom:${cat.id}`, label: cat.name })),
          ].map((view) => (
            <button
              key={view.id}
              type="button"
              aria-pressed={decision.defaultInboxFilter === view.id}
              onClick={() => updateDecision({ defaultInboxFilter: view.id })}
              className={pillCls(decision.defaultInboxFilter === view.id)}
            >
              {view.label}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1.5 border-t border-line/70 pt-3">
        <span className={labelCls}>Filtrage des notifications</span>
        <div role="group" aria-label="Filtrage des notifications" className="flex flex-wrap gap-1.5">
          {NOTIF_MODES.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={decision.notifMode === opt.id}
              onClick={() => updateDecision({ notifMode: opt.id })}
              className={pillCls(decision.notifMode === opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1.5 border-t border-line/70 pt-3">
        <span className={labelCls}>Notifications par catégorie</span>
        <div className="divide-y divide-line/70 overflow-hidden rounded-2xl border border-line">
          {NOTIFIABLE_TAGS.map((tag) => (
            <ToggleRow
              key={tag}
              icon={<Bell className="size-4" />}
              label={TAG_LABELS[tag]}
              hint=""
              checked={decision.notifTags[tag] ?? tagNotificationDefault(tag, decision.notifMode)}
              onChange={(value) => updateDecision({ notifTags: { ...decision.notifTags, [tag]: value } })}
            />
          ))}
        </div>
        <p className={desktop ? "text-[10.5px] font-semibold text-ink-muted" : "text-[12px] leading-relaxed font-medium text-ink-muted"}>
          Un réglage explicite l'emporte sur le mode ; sinon le mode et l'urgence décident. Codes TOTP toujours notifiés,
          spam jamais.
        </p>
      </div>
      <div className="space-y-1.5 border-t border-line/70 pt-3">
        <label className="grid gap-1">
          <span className={labelCls}>Mails récents analysés</span>
          {renderInput({
            "aria-label": "Nombre de mails récents analysés par le modèle de décision",
            type: "number",
            min: RECENT_MAILS_MIN,
            max: RECENT_MAILS_MAX,
            value: decision.recentMailCount,
            onChange: (event) => updateDecision({ recentMailCount: clampRecentMailCount(Number(event.target.value)) }),
          })}
        </label>
        <p className={desktop ? "text-[10.5px] font-semibold text-ink-muted" : "text-[12px] leading-relaxed font-medium text-ink-muted"}>
          Les {decision.recentMailCount} mails les plus récents passés au modèle de décision (10–200)
        </p>
      </div>
      <div className="divide-y divide-line/70 overflow-hidden rounded-2xl border border-line">
        <ToggleRow
          icon={<KeyRound className="size-4" />}
          label="Popup TOTP instantané"
          hint="Affiche les codes de vérification dès réception pour les copier"
          checked={decision.totpPopup}
          onChange={(value) => updateDecision({ totpPopup: value })}
        />
        <ToggleRow
          icon={<Lock className="size-4" />}
          label="Garde-fou avant envoi (Pre-send Guard)"
          hint="Vérifie pièce jointe oubliée, question sans réponse et secrets en clair"
          checked={decision.preSendGuard}
          onChange={(value) => updateDecision({ preSendGuard: value })}
        />
      </div>
      <div className="space-y-2 border-t border-line/70 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className={labelCls}>Catégories personnalisées</span>
          <span className="text-[11px] font-semibold text-ink-muted">{decision.customCategories.length} / 8</span>
        </div>
        {decision.customCategories.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {decision.customCategories.map((cat) => {
              const style = categoryColorStyle(cat.color);
              return (
                <span
                  key={cat.id}
                  className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold", style.pill)}
                >
                  <span className={cn("size-2 rounded-full", style.dot)} />
                  {cat.name}
                </span>
              );
            })}
          </div>
        ) : (
          <p className="text-[11.5px] font-medium text-ink-muted">
            Aucune catégorie personnalisée · ajoute Factures, Colis, Banque…
          </p>
        )}
        {desktop ? (
          <DButton variant="ghost" size="sm" onClick={onOpenCategories}>
            Gérer les catégories personnalisées
          </DButton>
        ) : (
          <button
            type="button"
            onClick={onOpenCategories}
            className="focus-ring min-h-10 w-full rounded-full border border-line bg-surface px-4 text-[12px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink"
          >
            Gérer les catégories personnalisées
          </button>
        )}
      </div>
      <TrustedWhitelistSection
        trustedSenders={decision.trustedSenders}
        trustedDomains={decision.trustedDomains}
        onUpdate={updateDecision}
      />
      <ImagesAllowedSection readOnly={readOnly} />
    </>
  );

  return desktop ? (
    <Surface className="space-y-3 p-4">{body}</Surface>
  ) : (
    <Card className="mx-5 space-y-3 p-3.5">{body}</Card>
  );
}
