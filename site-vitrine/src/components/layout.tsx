import { ArrowDownToLine, Menu, Moon, Sun, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SITE_KEY, THEME_COLORS, type Theme } from "@/lib/theme-constants";

const links = [
  ["/#fonctionnalites", "L’application"],
  ["/#ia", "IA & modèles"],
  ["/#serveur", "Client-serveur"],
  ["/notes/", "Notes de version"],
] as const;

function Logo() {
  return (
    <a className="logo" href="/" aria-label="Lavande, accueil">
      <img width="39" height="39" src="/brand/lavande-logo.png" alt="" />
      Lavande
    </a>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [theme, setTheme] = useState<Theme>(
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const dark = theme === "dark";
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
    try {
      localStorage.setItem(SITE_KEY, theme);
    } catch {
      /* Navigation sans stockage */
    }
  }, [theme]);

  useEffect(() => {
    if (location.hash)
      document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: "instant" });
  }, []);

  return (
    <>
      <a className="skip" href="#contenu">
        Aller au contenu
      </a>
      <header
        className="masthead"
        onKeyDown={(event) => {
          if (menu && event.key === "Escape") {
            setMenu(false);
            menuButton.current?.focus();
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false);
        }}
      >
        <div className="wrap bar">
          <Logo />
          <button
            ref={menuButton}
            className="icon menu"
            aria-controls="navigation"
            aria-expanded={menu}
            aria-label={menu ? "Fermer le menu" : "Ouvrir le menu"}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X /> : <Menu />}
          </button>
          <nav id="navigation" aria-label="Navigation principale" data-open={menu}>
            {links.map(([href, label]) => (
              <a key={href} href={href} onClick={() => setMenu(false)}>
                {label}
              </a>
            ))}
          </nav>
          <div className="actions">
            <button
              className="icon"
              aria-label={`Passer en thème ${dark ? "clair" : "sombre"}`}
              onClick={() => setTheme(dark ? "light" : "dark")}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
            <a className="btn small" href="/#telecharger" onClick={() => setMenu(false)}>
              <ArrowDownToLine />
              Télécharger
            </a>
          </div>
        </div>
      </header>
      <main id="contenu">{children}</main>
      <footer className="wrap">
        <Logo />
        <a href="/auto-hebergement/">Auto-hébergement</a>
        <a href="/notes/">Notes de version</a>
        <a href="/confidentialite/">Confidentialité</a>
        <a href="mailto:lavande@lanro.eu">Contact</a>
      </footer>
    </>
  );
}
