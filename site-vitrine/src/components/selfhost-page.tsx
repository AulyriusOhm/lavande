import { useState } from "react";

import { Icon } from "@/components/icons";
import { useTheme } from "@/hooks/useTheme";
import { container } from "@/lib/layout";

function CodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      {label ? (
        <div className="flex items-center justify-between border-b border-line px-4 py-2 text-xs font-semibold text-ink-muted">
          <span>{label}</span>
          <button
            type="button"
            onClick={copy}
            className="rounded-lg border border-line bg-canvas px-2.5 py-1 text-[11px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
          >
            {copied ? "Copié ✓" : "Copier"}
          </button>
        </div>
      ) : null}
      <pre className="overflow-x-auto p-4 font-mono text-[0.84rem] leading-relaxed text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const QUICKSTART_CMD = `git clone https://git.lanro.eu/Roman/lavande.git
cd lavande
cp docker/.env.example .env
# Éditez .env avec votre domaine (LAVANDE_DOMAIN / LAVANDE_MAIL_PUBLIC_URL)
docker compose --profile caddy up -d`;

const ENV_SNIPPET = `LAVANDE_DOMAIN=mail.exemple.fr
LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr`;

const FULL_PROFILES_CMD = `docker compose --profile caddy --profile rspamd --profile ntfy up -d`;

export function SelfhostPage() {
  const { theme, toggle } = useTheme();
  const nextTheme = theme === "dark" ? "clair" : "sombre";

  return (
    <>
      <a
        href="#contenu"
        className="sr-only rounded-b-xl bg-accent-strong px-4 py-2.5 text-sm font-bold text-white no-underline focus:not-sr-only focus:fixed focus:top-0 focus:left-1/2 focus:z-[70] focus:-translate-x-1/2"
      >
        Aller au contenu
      </a>

      <header className="border-b border-line">
        <div className={`${container} flex min-h-[4.4rem] items-center gap-3`}>
          <a href="/" className="inline-flex items-center gap-2.5 text-ink no-underline">
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt=""
              aria-hidden="true"
              className="size-9 rounded-xl shadow-[0_8px_20px_-8px_var(--glow)]"
            />
            <span className="text-[1.05rem] font-extrabold tracking-[-0.025em]">Lavande</span>
          </a>

          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={toggle}
              aria-pressed={theme === "light"}
              aria-label={`Passer en thème ${nextTheme}`}
              title={`Thème ${nextTheme}`}
              className="grid size-10 place-items-center rounded-full border border-line bg-surface/80 text-ink-soft transition-colors hover:border-accent-ring hover:bg-surface-2 hover:text-ink"
            >
              <Icon name={theme === "dark" ? "sun" : "moon"} className="size-[1.05rem]" />
            </button>
            <a
              href="/"
              className="inline-flex h-10 items-center rounded-full border border-line bg-surface px-4 text-sm font-bold text-ink no-underline transition-colors hover:border-accent-ring hover:bg-surface-2"
            >
              ← Retour au site
            </a>
          </div>
        </div>
      </header>

      <main id="contenu" className={`${container} py-12 md:py-16`}>
        <div className="max-w-3xl">
          <span className="inline-flex items-center rounded-full border border-accent-ring/50 bg-accent-soft px-3 py-1 text-xs font-bold tracking-wide text-accent-ink uppercase">
            Auto-hébergement
          </span>
          <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
            Déployez votre serveur Lavande en 5 minutes
          </h1>
          <p className="mt-4 text-base leading-relaxed text-ink-soft">
            Une seule instance Docker embarque le serveur Rust, le Webmail compilé et une
            authentification locale Argon2id + TOTP 2FA. Vos boîtes sont relevées 24h/24, vos
            résumés IA sont calculés une seule fois et vos apps PC/Android s'appairent en un QR code.
          </p>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-line bg-surface/60 p-5">
            <h2 className="text-sm font-extrabold text-ink">Zéro dépendance externe</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">
              SQLite WAL + coffre chiffré XChaCha20-Poly1305 généré automatiquement dans un seul
              volume <code className="font-mono text-xs">/data</code>.
            </p>
          </div>
          <div className="rounded-2xl border border-line bg-surface/60 p-5">
            <h2 className="text-sm font-extrabold text-ink">Auth locale ou SSO OIDC</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">
              Assistant de premier lancement (mot de passe maître + 2FA TOTP) prêt à l'emploi, ou
              Authentik/Authelia/Pocket ID en option.
            </p>
          </div>
          <div className="rounded-2xl border border-line bg-surface/60 p-5">
            <h2 className="text-sm font-extrabold text-ink">Profils modulaires</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">
              Ajoutez HTTPS automatique (Caddy), anti-spam serveur (Rspamd) et push Android
              instantané (ntfy) d'un seul drapeau Compose.
            </p>
          </div>
        </div>

        <div className="mt-12 max-w-3xl space-y-10">
          <section className="space-y-4">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">
              1. Lancer avec Docker Compose
            </h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Prérequis : Docker Compose sur un NAS, mini-PC, Raspberry Pi ou VPS, et un nom de
              domaine pointant vers votre machine.
            </p>
            <CodeBlock label="Terminal" code={QUICKSTART_CMD} />
            <CodeBlock label=".env (configuration minimale)" code={ENV_SNIPPET} />
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">
              2. Premier lancement et double authentification
            </h2>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-soft">
              <li>
                Ouvrez <code className="font-mono text-xs">https://mail.exemple.fr</code> dans votre
                navigateur : l'assistant de premier démarrage s'affiche automatiquement.
              </li>
              <li>
                Définissez votre e-mail et votre mot de passe maître (10 caractères min., haché en
                Argon2id).
              </li>
              <li>
                Scannez le QR code proposé pour activer la 2FA TOTP (Aegis, Ente Auth, Bitwarden,
                Google Authenticator…), puis ajoutez votre première boîte mail.
              </li>
            </ol>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">
              3. Appairer vos apps PC et Android
            </h2>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-soft">
              <li>
                Dans le Webmail, ouvrez{" "}
                <strong className="font-semibold text-ink">
                  Réglages → Sécurité → Appareils connectés → Ajouter un appareil
                </strong>
                .
              </li>
              <li>
                Scannez le QR code depuis Android (ou recopiez le code à 6 caractères sur PC) :
                l'appareil reçoit un jeton révocable stocké dans le trousseau natif.
              </li>
            </ol>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">
              4. Activer l'anti-spam Rspamd et le push Android (optionnel)
            </h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Les profils Compose sont cumulables : <code className="font-mono text-xs">rspamd</code>{" "}
              déploie Rspamd + Valkey sur le réseau interne (<code className="font-mono text-xs">http://rspamd:11333</code>),
              et <code className="font-mono text-xs">ntfy</code> active le réveil push instantané
              sans fuite de contenu sur Android.
            </p>
            <CodeBlock label="Pile complète (Caddy + Rspamd + ntfy)" code={FULL_PROFILES_CMD} />
          </section>

          <section className="rounded-2xl border border-line bg-surface/60 p-6">
            <h2 className="text-base font-extrabold text-ink">Aller plus loin</h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Reverse proxy Nginx ou Traefik, intégration SSO OIDC (Authentik, Authelia, Pocket ID),
              OAuth2 Google/Microsoft en mode serveur, sauvegardes et mises à jour sont détaillés
              dans le guide complet.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <a
                href="https://git.lanro.eu/Roman/lavande/src/branch/main/docs/SELFHOST.md"
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-bold text-white no-underline transition-opacity hover:opacity-90"
              >
                Lire docs/SELFHOST.md
                <Icon name="external" className="size-3.5" />
              </a>
              <a
                href="/#telecharger"
                className="inline-flex items-center rounded-full border border-line bg-canvas px-4 py-2 text-sm font-bold text-ink no-underline transition-colors hover:border-accent-ring"
              >
                Télécharger les apps PC &amp; Android
              </a>
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t border-line py-8 text-center text-xs text-ink-muted">
        <div className={container}>
          © {new Date().getFullYear()} Lavande · auto-hébergé ·{" "}
          <a href="/" className="font-semibold text-ink-soft no-underline hover:text-ink">
            Accueil
          </a>{" "}
          ·{" "}
          <a href="/notes/" className="font-semibold text-ink-soft no-underline hover:text-ink">
            Notes de version
          </a>
        </div>
      </footer>
    </>
  );
}
