import {
  ArrowRight,
  CalendarDays,
  Columns3,
  Lock,
  Mail,
  Server,
  Sparkles,
} from "lucide-react";
import { inTauriShell } from "@/lib/connection";
import { useMailStore } from "@/lib/store";
import { MeshGlow } from "@/components/ui/backdrops";
import { BlurFade } from "@/components/ui/blur-fade";
import { ShimmerButton } from "@/components/ui/shimmer-button";
import { cn } from "@/lib/utils";

const WELCOME_STORAGE_KEY = "lavande.onboarding.welcomed.v1";

export function hasCompletedWelcome(): boolean {
  try {
    return window.localStorage.getItem(WELCOME_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markWelcomeCompleted(): void {
  try {
    window.localStorage.setItem(WELCOME_STORAGE_KEY, "1");
  } catch {
    /* stockage privé ou indisponible */
  }
}

const PILLARS = [
  {
    icon: Mail,
    title: "Tes boîtes réunies",
    body: "Gmail, Outlook, OVH, Zimbra ou tout serveur IMAP/SMTP dans une seule boîte, sans intermédiaire.",
  },
  {
    icon: CalendarDays,
    title: "Agenda & Kanban intégrés",
    body: "Transforme un mail en tâche ou en rendez-vous en un geste, avec lien direct vers le message d'origine.",
  },
  {
    icon: Lock,
    title: "Chez toi, à ta main",
    body: "Identifiants dans ton trousseau local, PGP par compte, IA optionnelle sur le modèle de ton choix.",
  },
];

export function WelcomeOnboarding({
  variant = "mobile",
  onAddAccount,
  onConnectServer,
}: {
  variant?: "mobile" | "desktop";
  onAddAccount: () => void;
  onConnectServer?: () => void;
}) {
  const desktop = variant === "desktop";
  const { useDemo } = useMailStore();
  const showServerOption = inTauriShell() && Boolean(onConnectServer);

  const startAccount = () => {
    markWelcomeCompleted();
    onAddAccount();
  };

  const startServer = () => {
    markWelcomeCompleted();
    onConnectServer?.();
  };

  return (
    <div
      data-testid="welcome-onboarding"
      className={cn(
        "relative flex h-full w-full flex-col overflow-y-auto bg-canvas no-scrollbar",
        desktop ? "justify-center px-10 py-10" : "px-6 pt-10 pb-8",
      )}
    >
      <MeshGlow className={desktop ? "h-60" : "h-44"} />

      <div className={cn("relative mx-auto w-full", desktop ? "max-w-[680px]" : "max-w-[420px]")}>
        <BlurFade yOffset={10}>
          <div className="flex items-center gap-3.5">
            <span
              aria-hidden="true"
              className="grid size-12 shrink-0 place-items-center rounded-[16px] shadow-[0_14px_34px_-14px_var(--accent)]"
              style={{
                background:
                  "linear-gradient(135deg, #cfc0ff 0%, #8b7cf6 52%, #5a45cb 100%)",
              }}
            >
              <Mail className="size-5 text-white" strokeWidth={2.4} />
            </span>
            <div>
              <p className="text-[10.5px] font-bold tracking-[0.18em] text-accent-ink uppercase">
                Première mise en route
              </p>
              <h1
                className={cn(
                  "mt-0.5 leading-tight font-extrabold tracking-[-0.04em] text-ink",
                  desktop ? "text-[30px]" : "text-[24px]",
                )}
              >
                Bienvenue dans Lavande
              </h1>
            </div>
          </div>

          <p className="mt-4 max-w-[54ch] text-[13.5px] leading-relaxed font-medium text-ink-soft">
            Un espace unique pour lire tes mails, préparer ta semaine et suivre tes tâches — en
            local sur ton appareil ou relié à ton serveur Lavande.
          </p>
        </BlurFade>

        <BlurFade delay={0.06}>
          <div className={cn("mt-6 grid gap-3", desktop ? "grid-cols-3" : "grid-cols-1")}>
            {PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <article
                  key={pillar.title}
                  className="rounded-2xl border border-line bg-surface/85 p-4"
                >
                  <span className="grid size-9 place-items-center rounded-xl bg-accent-soft text-accent-ink">
                    <Icon className="size-4" strokeWidth={2.3} />
                  </span>
                  <h2 className="mt-3 text-[13px] font-extrabold tracking-[-0.02em] text-ink">
                    {pillar.title}
                  </h2>
                  <p className="mt-1 text-[11.5px] leading-relaxed font-medium text-ink-muted">
                    {pillar.body}
                  </p>
                </article>
              );
            })}
          </div>
        </BlurFade>

        <BlurFade delay={0.1}>
          <div className="mt-5 flex flex-wrap items-center gap-2 rounded-2xl border border-line/80 bg-surface-2/50 px-4 py-3 text-[11.5px] font-semibold text-ink-soft">
            <Columns3 className="size-4 shrink-0 text-accent-ink" />
            <span>
              Mise en route rapide : saisis ton adresse, Lavande détecte tes serveurs automatiquement
              puis te laisse choisir les dossiers à synchroniser.
            </span>
          </div>
        </BlurFade>

        <BlurFade delay={0.14}>
          <div
            className={cn(
              "mt-6 flex gap-2.5",
              desktop ? "flex-row flex-wrap items-center" : "flex-col",
            )}
          >
            <ShimmerButton
              type="button"
              onClick={startAccount}
              shimmerDuration={4}
              className={desktop ? "px-6" : "w-full"}
            >
              Ajouter ma première boîte mail
              <ArrowRight className="size-4" />
            </ShimmerButton>

            {showServerOption ? (
              <button
                type="button"
                onClick={startServer}
                className="focus-ring inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-line bg-surface px-4 text-[12px] font-bold text-ink transition-colors hover:border-accent-ring hover:text-accent-ink"
              >
                <Server className="size-4" />
                Connecter un serveur Lavande
              </button>
            ) : null}

            {import.meta.env.VITE_DISTRIBUTION === "1" ? null : (
              <button
                type="button"
                onClick={() => {
                  markWelcomeCompleted();
                  useDemo();
                }}
                className="focus-ring inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-3 text-[11.5px] font-bold text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
              >
                <Sparkles className="size-3.5" />
                Explorer avec la démo
              </button>
            )}
          </div>
        </BlurFade>
      </div>
    </div>
  );
}
