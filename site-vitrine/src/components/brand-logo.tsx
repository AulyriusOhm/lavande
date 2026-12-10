import { cn } from "@/lib/utils";

export function BrandLogo({ className }: { className?: string }) {
  const base = import.meta.env.BASE_URL;
  return (
    <>
      <img
        src={`${base}brand/lavande-logo.png`}
        alt=""
        aria-hidden="true"
        className={cn("[[data-theme='dark']_&]:hidden", className)}
      />
      <img
        src={`${base}brand/orchidee-logo.png`}
        alt=""
        aria-hidden="true"
        className={cn("hidden [[data-theme='dark']_&]:block", className)}
      />
    </>
  );
}
