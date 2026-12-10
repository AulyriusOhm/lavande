import { useOptionalTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/**
 * Logo de l'application : bascule automatiquement entre Lavande (thème clair)
 * et Orchidée (thème sombre).
 */
export function BrandMark({
  size = 24,
  className,
}: {
  size?: number;
  className?: string;
}) {
  const theme = useOptionalTheme();
  const dark = theme ? theme.dark : typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const brand = theme ? theme.brand : dark ? "Orchidée" : "Lavande";
  const base = import.meta.env.BASE_URL ?? "/";
  const src = `${base}brand/${dark ? "orchidee-logo.png" : "lavande-logo.png"}`;

  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      data-brand-logo={dark ? "orchidee" : "lavande"}
      title={brand}
      className={cn("shrink-0 select-none object-contain", className)}
      style={{ width: size, height: size }}
    />
  );
}
