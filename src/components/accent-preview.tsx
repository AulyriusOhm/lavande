import { Mail } from "lucide-react";

export function AccentPreview() {
  return (
    <div className="mt-4 flex items-center gap-2.5 rounded-xl bg-accent-soft px-3 py-3 text-accent-ink">
      <Mail className="size-4 shrink-0" />
      <span className="flex-1 text-[12.5px] font-bold">Boîte de réception</span>
      <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-accent text-[12px] font-bold text-accent-contrast">
        3
      </span>
    </div>
  );
}
