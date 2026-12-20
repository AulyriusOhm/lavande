import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, Loader2, Trash2 } from "lucide-react";
import { errorText, mailApi, type OAuthProviderStatus } from "@/lib/api";
import { OAuthGuide } from "@/components/oauth-guide";
import { cn } from "@/lib/utils";

const FIELD =
  "focus-ring h-9 w-full rounded-xl border border-line bg-surface-2 px-3 text-[12px] font-semibold text-ink placeholder:font-medium placeholder:text-ink-muted";

export function OAuthProviderSettings({ compact = false }: { compact?: boolean }) {
  const [loading, setLoading] = useState(true);
  const [redirectUri, setRedirectUri] = useState("");
  const [google, setGoogle] = useState<OAuthProviderStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    mailApi
      .oauthProviders()
      .then((res) => {
        if (cancelled) return;
        setRedirectUri(res.redirect_uri);
        const found = res.providers.find((entry) => entry.provider === "google") ?? null;
        setGoogle(found);
        if (found?.source === "saved" && found.client_id) {
          setClientId(found.client_id);
        }
      })
      .catch(() => {
        if (!cancelled) setGoogle(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const copyUri = () => {
    if (!redirectUri) return;
    navigator.clipboard?.writeText(redirectUri).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      },
      () => setCopied(false),
    );
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!clientId.trim()) {
      setNotice({ tone: "err", text: "Renseigne l'identifiant client Google (client_id)." });
      return;
    }
    if (!google?.has_secret && !clientSecret.trim()) {
      setNotice({ tone: "err", text: "Renseigne le secret du client Google (client_secret)." });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await mailApi.saveOAuthProvider("google", {
        client_id: clientId.trim(),
        client_secret: clientSecret.trim() || undefined,
      });
      setGoogle(updated);
      setClientSecret("");
      setNotice({ tone: "ok", text: "Identifiants Google enregistrés dans le coffre du serveur." });
    } catch (failure: unknown) {
      setNotice({ tone: "err", text: errorText(failure) });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setNotice(null);
    try {
      const updated = await mailApi.deleteOAuthProvider("google");
      setGoogle(updated);
      setClientId("");
      setClientSecret("");
      setNotice({ tone: "ok", text: "Identifiants Google enregistrés supprimés." });
    } catch (failure: unknown) {
      setNotice({ tone: "err", text: errorText(failure) });
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[12px] font-medium text-ink-muted">
        <Loader2 className="size-3.5 animate-spin" />
        Vérification des identifiants OAuth…
      </div>
    );
  }

  const badge =
    google?.source === "env"
      ? { label: "Configuré (serveur)", tone: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" }
      : google?.source === "saved"
        ? { label: "Configuré (coffre)", tone: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" }
        : { label: "Non configuré", tone: "bg-amber-500/12 text-amber-800 dark:text-amber-300" };

  return (
    <div className={cn("space-y-3", compact ? "p-3.5" : "p-4")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink">
            <KeyRound className="size-4" strokeWidth={2.2} />
          </span>
          <div>
            <p className="text-[13px] font-bold text-ink">Google / Gmail (Application Web)</p>
            <p className="text-[11.5px] font-medium text-ink-muted">
              Requis pour ajouter des comptes Gmail en mode serveur ou webmail.
            </p>
          </div>
        </div>
        <span className={cn("rounded-full px-2.5 py-0.5 text-[11px] font-bold", badge.tone)}>
          {badge.label}
        </span>
      </div>

      {redirectUri ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2">
          <div className="min-w-0">
            <p className="text-[10px] font-bold tracking-[0.08em] text-ink-muted uppercase">
              URI de redirection autorisée
            </p>
            <p className="truncate font-mono text-[11.5px] font-semibold text-ink">{redirectUri}</p>
          </div>
          <button
            type="button"
            onClick={copyUri}
            className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-[11px] font-bold text-ink transition-colors hover:border-accent-ring"
          >
            {copied ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
            {copied ? "Copié" : "Copier"}
          </button>
        </div>
      ) : null}

      {google?.source === "env" ? (
        <p className="text-[12px] leading-relaxed font-medium text-ink-soft">
          Défini par les variables d'environnement <code>LAVANDE_MAIL_GOOGLE_CLIENT_ID</code> et{" "}
          <code>LAVANDE_MAIL_GOOGLE_CLIENT_SECRET</code> sur le serveur.
        </p>
      ) : (
        <form onSubmit={(event) => void handleSave(event)} className="space-y-2.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="oauth-google-client-id" className="text-[11px] font-bold text-ink-soft">
                Client ID (Application Web)
              </label>
              <input
                id="oauth-google-client-id"
                className={cn(FIELD, "mt-1")}
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                placeholder="xxxx.apps.googleusercontent.com"
                autoComplete="off"
              />
            </div>
            <div>
              <label htmlFor="oauth-google-client-secret" className="text-[11px] font-bold text-ink-soft">
                Client secret {google?.has_secret ? "(inchangé si vide)" : "(obligatoire)"}
              </label>
              <input
                id="oauth-google-client-secret"
                type="password"
                className={cn(FIELD, "mt-1")}
                value={clientSecret}
                onChange={(event) => setClientSecret(event.target.value)}
                placeholder={google?.has_secret ? "••••••••••••" : "GOCSPX-…"}
                autoComplete="new-password"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={saving || deleting}
              className="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[12px] font-bold text-[var(--accent-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              Enregistrer
            </button>
            {google?.source === "saved" ? (
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={saving || deleting}
                className="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-[12px] font-bold text-rose-600 transition-colors hover:border-rose-400 disabled:opacity-50 dark:text-rose-400"
              >
                {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                Supprimer
              </button>
            ) : null}
          </div>

          {redirectUri ? <OAuthGuide redirectUri={redirectUri} /> : null}
        </form>
      )}

      {notice ? (
        <p
          role="status"
          className={cn(
            "text-[12px] font-semibold",
            notice.tone === "ok"
              ? "text-emerald-700 dark:text-emerald-300"
              : "text-rose-600 dark:text-rose-400",
          )}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
