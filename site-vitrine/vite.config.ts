import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
