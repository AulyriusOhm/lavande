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
  return (
    <section aria-label={`Extension ${name}`} className="h-full overflow-y-auto overscroll-contain bg-canvas text-[13px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
      <div className="mx-auto max-w-5xl space-y-4 px-3 pt-5 pb-24 sm:px-7 sm:pt-8">
        <header className="flex items-center gap-3 px-1">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent-ink"><Icon aria-hidden size={23} /></span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[22px] leading-tight font-extrabold tracking-[-0.035em] text-ink"><bdi>{name}</bdi></h1>
            <p className="text-xs text-ink-muted">Extension · <bdi>{author}</bdi></p>
          </div>
          <button type="button" className={subtle} title="Masquer l’onglet sans désactiver l’extension" onClick={() => setExtensionTab(null)}>
            <PinOff aria-hidden size={17} /><span className="sr-only sm:not-sr-only">Masquer l’onglet</span>
          </button>
        </header>
        <div className={card}>
          <PanelBoundary><NativePanel item={item} standalone /></PanelBoundary>
        </div>
      </div>
    </section>
  );
}
