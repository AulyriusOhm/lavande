import { PinOff } from "lucide-react";
import { NativePanel } from "@/extensions/native";
import { panelIcons } from "@/extensions/panel-icons";
import { PanelBoundary } from "@/extensions/sdk";
import type { Installed } from "@/extensions/store";
import { card, subtle } from "@/extensions/styles";
import { usePrefs } from "@/lib/prefs";

export default function ExtensionScreen({ item }: { item: Installed }) {
  const { setExtensionTab } = usePrefs();
  const { name, author, panel } = item.manifest;
  const Icon = panelIcons[panel.kind];
  const umbra = item.manifest.id === "umbra" && panel.kind === "aliases";
  return (
    <section aria-label={`Extension ${name}`} className="h-full overflow-y-auto overscroll-contain bg-canvas text-[13px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
      <div className="mx-auto max-w-5xl space-y-4 px-3 pt-5 pb-24 sm:px-7 sm:pt-8">
        <header className={umbra ? "relative isolate flex items-center gap-3 overflow-hidden rounded-3xl bg-[#302656] px-5 py-5 text-white sm:px-7 sm:py-7" : "flex items-center gap-3 px-1"}>
          {umbra ? (
            <>
              <svg aria-hidden viewBox="0 0 640 160" preserveAspectRatio="xMidYMid slice" className="absolute inset-y-0 right-0 -z-10 h-full w-[68%] [mask-image:linear-gradient(to_right,transparent,black_25%)]">
                <circle cx="356" cy="86" r="78" fill="#494073" />
                <circle cx="356" cy="86" r="61" fill="#7663a5" />
                <circle cx="356" cy="86" r="46" fill="#ffdfa9" />
                <circle cx="366" cy="79" r="44" fill="#382c62" />
                <path fill="#8872b6" d="M0 160Q130 150 245 110T450 98T640 50V160Z" />
                <path fill="#594789" d="M0 160Q100 86 315 127T640 78V160Z" />
                <path fill="#40336c" d="M0 160Q210 156 385 124T640 113V160Z" />
                <path fill="#fff1cd" d="M237 39l2 7 7 2-7 2-2 7-2-7-7-2 7-2zM450 60l1 5 5 1-5 1-1 5-1-5-5-1 5-1zM170 82h3v3h-3zM265 74h3v3h-3zM414 16h3v3h-3z" />
              </svg>
              <div className="flex-1">
                <h1 className="font-brand text-3xl font-semibold sm:text-4xl">Umbra</h1>
                <p className="mt-1 text-xs text-[#e2dafa] sm:text-sm">Mes adresses alias</p>
              </div>
            </>
          ) : (
            <>
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent-ink"><Icon aria-hidden size={23} /></span>
              <div className="min-w-0 flex-1">
                <h1 className="text-[22px] leading-tight font-extrabold tracking-[-0.035em] text-ink"><bdi>{name}</bdi></h1>
                <p className="text-xs text-ink-muted">Extension · <bdi>{author}</bdi></p>
              </div>
            </>
          )}
          <button type="button" className={umbra ? "focus-ring inline-flex size-11 items-center justify-center rounded-full bg-black/20 hover:bg-black/40" : subtle} title="Masquer l’onglet sans désactiver l’extension" onClick={() => setExtensionTab(null)}>
            <PinOff aria-hidden size={17} /><span className={umbra ? "sr-only" : "sr-only sm:not-sr-only"}>Masquer l’onglet</span>
          </button>
        </header>
        <div className={umbra ? "min-w-0" : card}>
          <PanelBoundary><NativePanel item={item} standalone /></PanelBoundary>
        </div>
      </div>
    </section>
  );
}
