import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { version } from "./package.json";
import { DEFAULT_THEME, SITE_KEY, THEME_COLORS } from "./src/lib/theme-constants";

const themeBoot = `<meta name="application-version" content="Version ${version}" />
<meta name="theme-color" content="${THEME_COLORS[DEFAULT_THEME]}" />
<script>
  (() => {
    let theme = '${DEFAULT_THEME}';
    try {
      const saved = localStorage.getItem('${SITE_KEY}');
      if (saved === 'dark' || saved === 'light') theme = saved;
    } catch {}
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]').content = ${JSON.stringify(THEME_COLORS)}[theme];
  })();
</script>`;

export default defineConfig({
  plugins: [
    react(),
    {
      name: "lavande-theme-boot",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          if (!html.includes("<!--theme-boot-->")) throw new Error("Marqueur du thème absent");
          return html.replace("<!--theme-boot-->", themeBoot);
        },
      },
    },
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { fs: { allow: [".."] } },
  build: {
    rollupOptions: {
      input: ["index.html", "confidentialite/index.html", "notes/index.html", "auto-hebergement/index.html"],
    },
  },
});
