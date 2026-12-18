import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { DEFAULT_THEME, DEMO_KEY, SITE_KEY, THEME_COLORS } from "./src/lib/theme-constants";

// Thème posé avant le premier rendu (pas de flash) : source unique pour les
// 4 pages HTML, injectée à l'emplacement `<!--theme-boot-->`.
const THEME_BOOT = `<meta name="theme-color" content="${THEME_COLORS[DEFAULT_THEME]}" />
    <script>
      (function () {
        var SITE_KEY = ${JSON.stringify(SITE_KEY)};
        var DEMO_KEY = ${JSON.stringify(DEMO_KEY)};
        var LIGHT = ${JSON.stringify(THEME_COLORS.light)};
        var DARK = ${JSON.stringify(THEME_COLORS.dark)};
        var root = document.documentElement;
        var theme = ${JSON.stringify(DEFAULT_THEME)};
        try {
          var stored = localStorage.getItem(SITE_KEY);
          if (stored === "light" || stored === "dark") theme = stored;
        } catch (error) {}
        root.setAttribute("data-theme", theme);
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", theme === "light" ? LIGHT : DARK);
        try {
          var demo = {};
          var raw = localStorage.getItem(DEMO_KEY);
          if (raw) demo = JSON.parse(raw) || {};
          demo.mode = theme;
          localStorage.setItem(DEMO_KEY, JSON.stringify(demo));
        } catch (error) {}
      })();
    </script>`;

function themeBoot(): Plugin {
  return {
    name: "lavande-theme-boot",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => {
        if (!html.includes("<!--theme-boot-->")) {
          throw new Error("page HTML sans emplacement <!--theme-boot--> pour le thème");
        }
        return html.replace("<!--theme-boot-->", THEME_BOOT);
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), themeBoot()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    fs: { allow: [".."] },
  },
  build: {
    outDir: "dist",
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        confidentialite: fileURLToPath(new URL("./confidentialite/index.html", import.meta.url)),
        notes: fileURLToPath(new URL("./notes/index.html", import.meta.url)),
        autoHebergement: fileURLToPath(new URL("./auto-hebergement/index.html", import.meta.url)),
      },
    },
  },
});
