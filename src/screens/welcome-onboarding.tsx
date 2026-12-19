import { ArrowRight, Server } from "lucide-react";
import valley from "@/assets/lavande-valley.svg";
import { BrandMark } from "@/components/brand-mark";
import { inTauriShell } from "@/lib/connection";
import { useMailStore } from "@/lib/store";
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
  const start = (action: () => void) => {
    markWelcomeCompleted();
    action();
  };

  return (
    <div
      data-testid="welcome-onboarding"
      className={cn("flex h-full flex-col overflow-y-auto bg-surface", desktop && "min-[780px]:flex-row")}
    >
      <img
        src={valley}
        alt=""
        className={cn(
          "h-[clamp(112px,35svh,360px)] w-full shrink-0 object-cover object-[50%_53%] scheme-light dark:scheme-dark",
          desktop && "min-[780px]:h-auto min-[780px]:w-[44%]",
        )}
      />
      <div
        className={cn(
          "m-auto w-full max-w-[440px] shrink-0 px-6 py-[clamp(20px,4svh,44px)]",
          desktop && "min-[780px]:w-[56%] min-[780px]:px-10",
        )}
      >
        <BrandMark size={44} className="mb-5 [@media(max-height:700px)_and_(max-width:779px)]:hidden" />
        <h1 className="text-[clamp(27px,8vw,36px)] leading-[1.14] font-extrabold tracking-[-0.045em] text-ink">
          Bienvenue dans{" "}
          <span className="block font-brand text-[1.14em] font-semibold tracking-[-0.04em] text-accent-ink">
            Lavande
          </span>
        </h1>
        <p className="mt-3 text-[14px] leading-relaxed font-medium text-balance text-ink-soft">
          Retrouve tes mails, ton agenda et tes tâches au même endroit.
        </p>
        <div className="mt-[clamp(20px,4svh,36px)] space-y-3">
          <button
            type="button"
            onClick={() => start(onAddAccount)}
            className="focus-ring flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent px-3 py-3 text-[14px] font-bold text-accent-contrast hover:brightness-105"
          >
            Ajouter ma première boîte mail
            <ArrowRight className="size-4 shrink-0" />
          </button>
          {inTauriShell() && onConnectServer ? (
            <button
              type="button"
              onClick={() => start(onConnectServer)}
              className="focus-ring flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-line px-3 py-3 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-2"
            >
              <Server className="size-4 shrink-0 text-ink-soft" />
              Connecter un serveur Lavande
            </button>
          ) : null}
          {import.meta.env.VITE_DISTRIBUTION !== "1" && (
            <button
              type="button"
              onClick={() => start(useDemo)}
              className="focus-ring min-h-11 w-full rounded-xl text-[13px] font-semibold text-accent-ink hover:bg-surface-2"
            >
              Explorer avec la démo
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
