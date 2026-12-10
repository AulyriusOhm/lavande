import lavandeLogo from "@/assets/brand/lavande-logo.png";
import orchideeLogo from "@/assets/brand/orchidee-logo.png";
import { useOptionalTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/**
 * Logo de l'application : bascule automatiquement entre Lavande (thème clair)
 * et Orchidée (thème sombre). Importé depuis `src/assets/brand/` pour être
 * systématiquement embarqué par Vite même quand `publicDir` est coupé en
 * build distribution.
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
  const src = dark ? orchideeLogo : lavandeLogo;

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
