import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, LogOut, ShieldCheck, ShieldOff } from "lucide-react";
import {
  type LocalAuthInfo,
  type TotpSetupPayload,
  changeLocalPassword,
  disableTotp,
  enableTotp,
  getLocalAuthInfo,
  logoutSession,
  startTotpSetup,
} from "@/lib/local-auth";
import { AUTH_REQUIRED_EVENT } from "@/components/webmail-auth-gate";

/**
 * Carte Réglages → Sécurité pour la gestion du compte propriétaire local
 * (mot de passe maître + double authentification TOTP + déconnexion).
 * Ne s'affiche que si l'authentification locale est active sur le serveur
 * (totalement invisible sur une instance OIDC-only).
 */
export function LocalAuthSettings() {
  const [info, setInfo] = useState<LocalAuthInfo | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Changement de mot de passe
  const [showPassForm, setShowPassForm] = useState(false);
  const [currentPass, setCurrentPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [busyPass, setBusyPass] = useState(false);

  // Configuration / désactivation TOTP
  const [totpSetup, setTotpSetup] = useState<TotpSetupPayload | null>(null);
  const [totpQr, setTotpQr] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [disablePass, setDisablePass] = useState("");
  const [showDisableTotp, setShowDisableTotp] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busyTotp, setBusyTotp] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await getLocalAuthInfo();
      setInfo(next);
    } catch {
      setInfo(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!info || !info.configured) return null;

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setMessage(null);
    if (newPass.length < 10) {
      setError("Le nouveau mot de passe doit contenir au moins 10 caractères.");
      return;
    }
    if (newPass !== confirmPass) {
      setError("Les deux mots de passe ne correspondent pas.");
      return;
    }
    setBusyPass(true);
    try {
      await changeLocalPassword(currentPass, newPass);
      setCurrentPass("");
      setNewPass("");
      setConfirmPass("");
      setShowPassForm(false);
      setMessage("Mot de passe maître mis à jour. Les autres sessions Webmail ont été révoquées.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Échec de la mise à jour.");
    } finally {
      setBusyPass(false);
    }
  };

  const handleStartTotp = async () => {
    setError(null);
    setMessage(null);
    setBusyTotp(true);
    try {
      const res = await startTotpSetup();
      setTotpSetup(res);
      const qr = await import("qrcode");
      setTotpQr(await qr.toDataURL(res.otpauth_uri, { width: 180, margin: 1 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de générer la clé TOTP.");
    } finally {
      setBusyTotp(false);
    }
  };

  const handleEnableTotp = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusyTotp(true);
    try {
      await enableTotp(totpCode.trim());
      setTotpSetup(null);
      setTotpQr(null);
      setTotpCode("");
      setMessage("Double authentification TOTP activée.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Code invalide.");
    } finally {
      setBusyTotp(false);
    }
  };

  const handleDisableTotp = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusyTotp(true);
    try {
      await disableTotp(disablePass);
      setDisablePass("");
      setShowDisableTotp(false);
      setMessage("Double authentification TOTP désactivée.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mot de passe incorrect.");
    } finally {
      setBusyTotp(false);
    }
  };

  const handleLogout = async () => {
    await logoutSession();
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  };

  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface p-4 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[13px] font-bold text-ink">Compte propriétaire · {info.email}</p>
          <p className="text-[11.5px] font-medium text-ink-soft">
            {info.totp_enabled
              ? "Double authentification TOTP active"
              : "Double authentification TOTP inactive (recommandée)"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-canvas px-3 py-1.5 text-[11.5px] font-bold text-ink-soft hover:text-ink"
        >
          <LogOut className="size-3.5" />
          Déconnexion
        </button>
      </div>

      {message ? (
        <p className="rounded-xl bg-emerald-500/10 px-3 py-2 text-[12px] font-semibold text-emerald-700 dark:text-emerald-300">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-[12px] font-semibold text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {!info.totp_enabled && !totpSetup ? (
          <button
            type="button"
            disabled={busyTotp}
            onClick={() => void handleStartTotp()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:opacity-90 disabled:opacity-60"
          >
            <ShieldCheck className="size-3.5" />
            Activer la 2FA (TOTP)
          </button>
        ) : null}
        {info.totp_enabled && !showDisableTotp ? (
          <button
            type="button"
            onClick={() => setShowDisableTotp(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-canvas px-3 py-1.5 text-[12px] font-bold text-ink-soft hover:text-ink"
          >
            <ShieldOff className="size-3.5" />
            Désactiver la 2FA
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setShowPassForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-canvas px-3 py-1.5 text-[12px] font-bold text-ink-soft hover:text-ink"
        >
          <KeyRound className="size-3.5" />
          Changer le mot de passe
        </button>
      </div>

      {totpSetup ? (
        <form onSubmit={(e) => void handleEnableTotp(e)} className="space-y-3 rounded-xl border border-line bg-canvas p-3">
          {totpQr ? (
            <div className="flex justify-center rounded-xl bg-white p-2">
              <img src={totpQr} alt="QR code TOTP" className="size-40" />
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5">
            <code className="truncate font-mono text-[11px] font-semibold">{totpSetup.secret}</code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(totpSetup.secret);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-ink-soft hover:text-ink"
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copié" : "Copier"}
            </button>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              inputMode="numeric"
              placeholder="Code à 6 chiffres"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              className="flex-1 rounded-xl border border-line bg-surface px-3 py-1.5 font-mono text-[13px] tracking-widest outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={busyTotp || totpCode.trim().length < 6}
              className="rounded-xl bg-accent px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60"
            >
              Valider
            </button>
            <button
              type="button"
              onClick={() => {
                setTotpSetup(null);
                setTotpQr(null);
              }}
              className="rounded-xl border border-line px-3 py-1.5 text-[12px] font-bold text-ink-soft"
            >
              Annuler
            </button>
          </div>
        </form>
      ) : null}

      {showDisableTotp ? (
        <form onSubmit={(e) => void handleDisableTotp(e)} className="flex flex-wrap gap-2 rounded-xl border border-line bg-canvas p-3">
          <input
            type="password"
            required
            placeholder="Mot de passe maître"
            value={disablePass}
            onChange={(e) => setDisablePass(e.target.value)}
            className="flex-1 rounded-xl border border-line bg-surface px-3 py-1.5 text-[12.5px] outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={busyTotp}
            className="rounded-xl bg-red-600 px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60"
          >
            Confirmer la désactivation
          </button>
          <button
            type="button"
            onClick={() => setShowDisableTotp(false)}
            className="rounded-xl border border-line px-3 py-1.5 text-[12px] font-bold text-ink-soft"
          >
            Annuler
          </button>
        </form>
      ) : null}

      {showPassForm ? (
        <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-2 rounded-xl border border-line bg-canvas p-3">
          <input
            type="password"
            required
            placeholder="Mot de passe actuel"
            value={currentPass}
            onChange={(e) => setCurrentPass(e.target.value)}
            className="w-full rounded-xl border border-line bg-surface px-3 py-1.5 text-[12.5px] outline-none focus:border-accent"
          />
          <input
            type="password"
            required
            minLength={10}
            placeholder="Nouveau mot de passe (10 caractères min.)"
            value={newPass}
            onChange={(e) => setNewPass(e.target.value)}
            className="w-full rounded-xl border border-line bg-surface px-3 py-1.5 text-[12.5px] outline-none focus:border-accent"
          />
          <input
            type="password"
            required
            minLength={10}
            placeholder="Confirmer le nouveau mot de passe"
            value={confirmPass}
            onChange={(e) => setConfirmPass(e.target.value)}
            className="w-full rounded-xl border border-line bg-surface px-3 py-1.5 text-[12.5px] outline-none focus:border-accent"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPassForm(false)}
              className="rounded-xl border border-line px-3 py-1.5 text-[12px] font-bold text-ink-soft"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={busyPass}
              className="rounded-xl bg-accent px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60"
            >
              {busyPass ? "Enregistrement…" : "Mettre à jour"}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
