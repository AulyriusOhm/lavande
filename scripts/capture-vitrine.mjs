import { chromium } from "playwright-core";
import { launchBrowser } from "./e2e/lib.mjs";
import { createServer } from "vite";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.VITE_MAIL_BACKEND = "demo";
delete process.env.VITE_DISTRIBUTION;

const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
const RAW_DIR = "artifacts/vitrine-shots";
const OUT_DIR = "site-vitrine/public/shots";
const PORT = 1426;
const CACHE_DIR = mkdtempSync(join(tmpdir(), "lavande-vite-capture-"));
const BASE = `http://127.0.0.1:${PORT}`;
const SETTLE = 400;
const QUALITIES = [90, 85, 80, 75, 70];

mkdirSync(RAW_DIR, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

const results = [];
const THEMES = ["dark", "light"];

const PC = { viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5, width: 1600, maxKb: 250 };
const MOBILE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, width: 780, maxKb: 120 };

function encode(rawPath, outPath, width, maxKb) {
  let size = 0;
  let quality = QUALITIES[0];
  for (const attempt of QUALITIES) {
    quality = attempt;
    execFileSync(FFMPEG, [
      "-y",
      "-loglevel",
      "error",
      "-i",
      rawPath,
      "-vf",
      `scale=${width}:-2:flags=lanczos`,
      "-c:v",
      "libwebp",
      "-preset",
      "text",
      "-q:v",
      String(attempt),
      outPath,
    ]);
    size = statSync(outPath).size;
    if (size / 1024 <= maxKb) break;
  }
  return { kb: Math.round(size / 1024), quality, ok: size / 1024 <= maxKb };
}

const images = [];

async function capture(context, name, theme, spec, ready, act, hash = "") {
  const url = `${BASE}/?${spec === PC ? "desktop" : "app"}${hash}`;
  const raw = `${RAW_DIR}/${name}-${theme}.png`;
  const out = `${OUT_DIR}/${name}-${theme}.webp`;
  let lastError = "";

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== BASE || url.pathname.startsWith("/api/")) return route.abort();
        return route.continue();
      });
      if (name === "pc-assistant") await prepareAssistant(page);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForSelector(ready, { timeout: 15_000 });
      if (await page.locator("vite-error-overlay").count()) throw new Error("overlay d'erreur Vite");
      if (act) await act(page);
      await page.waitForTimeout(SETTLE);
      if (await page.locator("vite-error-overlay").count()) throw new Error("overlay d'erreur Vite");
      if ((await page.evaluate(() => document.body.innerText.length)) < 150) throw new Error("page vide");
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: raw, animations: "disabled" });
      const encoded = encode(raw, out, spec.width, spec.maxKb);
      images.push({ file: out, ...encoded });
      const detail = `q${encoded.quality}${attempt > 1 ? ` · essai ${attempt}` : ""}${errors.length ? ` · erreurs JS : ${errors[0]}` : ""}`;
      const line = `${encoded.ok && errors.length === 0 ? "PASS" : "FAIL"} · ${name}-${theme} · ${encoded.kb} Ko · ${detail}`;
      results.push(line);
      console.log(line);
      return;
    } catch (error) {
      lastError = String(error).split("\n")[0];
      await page.waitForTimeout(400);
    } finally {
      await page.close();
    }
  }
  const failLine = `FAIL · ${name}-${theme} · ${lastError}`;
  results.push(failLine);
  console.log(failLine);
}

async function clickUntil(page, act, selector, attempts = 3) {
  let missing = "";
  for (let index = 0; index < attempts; index += 1) {
    await act();
    try {
      await page.waitForSelector(selector, { timeout: 4000 });
      return;
    } catch (error) {
      missing = String(error).split("\n")[0];
      await page.waitForTimeout(600);
    }
  }
  throw new Error(`${selector} jamais affiché · ${missing}`);
}

const openMail = async (page) => {
  await page
    .locator('[data-mail-row][aria-label*="Maquettes mobiles"]')
    .first()
    .click({ timeout: 15_000 });
  await page.waitForSelector('[aria-label="Panneau de lecture"] h1', { timeout: 15_000 });
};

async function prepareAssistant(page) {
  await page.clock.setFixedTime(new Date("2026-11-10T12:00:00Z"));
  await page.addInitScript(() => {
    const llm = { endpoint: `${location.origin}/api/demo`, apiKey: "demo", model: "demo" };
    localStorage.setItem("lavande.prefs", JSON.stringify({ llm }));
  });
  const tool_calls = [
    {
      name: "prepare_reply_draft",
      arguments: { body: "Avec plaisir, Léa ! Jeudi à 12 h 30, c’est parfait. Tu peux réserver." },
    },
    {
      name: "prepare_calendar_event",
      arguments: {
        title: "Déjeuner avec Léa",
        date: "2026-11-12",
        start: "12:30",
        end: "13:30",
        location: "Café rue des Lilas",
      },
    },
    { name: "prepare_task", arguments: { title: "Rapporter son livre à Léa", due_date: "2026-11-12" } },
  ].map((tool) => ({ id: tool.name, type: "function", function: tool }));
  await page.route(`${BASE}/api/demo/chat/completions`, (route) =>
    route.fulfill({ json: { choices: [{ message: { tool_calls } }] } }),
  );
}

const PC_SHOTS = [
  {
    name: "pc-inbox",
    ready: '[data-mail-row], [aria-label="Panneau de lecture"]',
    act: openMail,
  },
  {
    name: "pc-agenda",
    hash: "#calendar",
    ready: '[data-testid="view-week"]',
    act: async (page) => {
      await page.getByTestId("view-week").click({ timeout: 6000 });
      await page.waitForTimeout(SETTLE);
    },
  },
  {
    name: "pc-planning",
    hash: "#planning",
    ready: '[data-testid="column-doing"]',
  },
  {
    name: "pc-assistant",
    ready: '[data-mail-row][aria-label*="Déjeuner jeudi"]',
    act: async (page) => {
      await page.locator('[data-mail-row][aria-label*="Déjeuner jeudi"]').first().click();
      await page.getByRole("button", { name: "Prompt IA pour ce message", exact: true }).click();
      const bar = page.getByTestId("selection-prompt-bar");
      await bar.getByRole("textbox").fill(
        "Confirme à Léa pour jeudi, ajoute le déjeuner à mon agenda et rappelle-moi de lui rapporter son livre.",
      );
      await bar.getByRole("button", { name: "Préparer" }).click();
      for (const kind of ["reply", "calendar", "task"]) {
        await page.getByTestId(`ai-action-${kind}`).waitFor({ timeout: 5000 });
      }
    },
  },
  {
    name: "pc-compose",
    ready: "[data-mail-row]",
    act: async (page) => {
      await page.getByRole("button", { name: /Nouveau message/ }).click({ timeout: 6000 });
      await page.waitForSelector('[data-testid="desktop-compose"]', { timeout: 10_000 });
      await page.locator("#compose-to").fill("camille@studio-lilas.fr");
      await page.locator('input[placeholder="Objet du message"]').fill("Planning phase 2 — accès serveur");
      const body = page.locator('[data-testid="desktop-compose"] .ProseMirror');
      await body.click();
      await page.keyboard.insertText(
        "Salut Camille,\n\nMerci pour l'avenant signé. Je démarre la phase 2 lundi : je t'envoie le planning détaillé et les accès serveur dans la journée.\n\nÀ lundi,\nRoman",
      );
    },
  },
];

const MOBILE_SHOTS = [
  { name: "mobile-inbox", ready: "[data-mail-row]" },
  {
    name: "mobile-agenda",
    ready: "[data-mail-row]",
    act: async (page) => {
      await clickUntil(
        page,
        () => page.getByRole("button", { name: /Agenda/ }).first().click({ timeout: 6000 }),
        '[aria-label="Mois suivant"]',
      );
    },
  },
  {
    name: "mobile-planning",
    ready: "[data-mail-row]",
    act: async (page) => {
      await clickUntil(
        page,
        () => page.getByRole("button", { name: /Planif/ }).first().click({ timeout: 6000 }),
        "text=Planification",
      );
    },
  },
  {
    name: "mobile-settings",
    ready: "[data-mail-row]",
    act: async (page) => {
      await clickUntil(
        page,
        () => page.getByRole("button", { name: /Réglages/ }).first().click({ timeout: 6000 }),
        "text=Réglages",
        2,
      );
      await clickUntil(
        page,
        () => page.getByRole("button", { name: /^Comptes/ }).first().click({ timeout: 6000 }),
        '[aria-label="Retour aux réglages"]',
      );
    },
  },
];

const server = await createServer({
  configFile: "vite.config.ts",
  root: process.cwd(),
  cacheDir: CACHE_DIR,
  plugins: [{
    name: "vitrine-sans-api",
    configResolved(config) { delete config.server.proxy; },
  }],
  server: { host: "127.0.0.1", port: PORT, strictPort: true },
});
await server.listen();

const browser = process.env.CDP_URL
  ? await chromium.connectOverCDP(process.env.CDP_URL)
  : await launchBrowser();

const filterSet = process.env.SHOTS_FILTER
  ? new Set(process.env.SHOTS_FILTER.split(",").map((s) => s.trim()).filter(Boolean))
  : null;
const wanted = (shot) => !filterSet || filterSet.has(shot.name);

try {
  for (const theme of THEMES) {
    const init = (mode) => {
      try {
        window.localStorage.setItem("lavande.theme", JSON.stringify({ mode }));
      } catch {
        // stockage indisponible : thème par défaut
      }
    };

    const pcShots = PC_SHOTS.filter(wanted);
    if (pcShots.length > 0) {
      const pc = await browser.newContext({ ...PC, reducedMotion: "reduce", colorScheme: theme });
      await pc.addInitScript(init, theme);
      for (const shot of pcShots) await capture(pc, shot.name, theme, PC, shot.ready, shot.act, shot.hash ?? "");
      await pc.close();
    }

    const mobileShots = MOBILE_SHOTS.filter(wanted);
    if (mobileShots.length > 0) {
      const mobile = await browser.newContext({ ...MOBILE, reducedMotion: "reduce", colorScheme: theme });
      await mobile.addInitScript(init, theme);
      for (const shot of mobileShots) await capture(mobile, shot.name, theme, MOBILE, shot.ready, shot.act, shot.hash ?? "");
      await mobile.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
  rmSync(CACHE_DIR, { recursive: true, force: true });
}

console.log(
  images
    .map((image) => `${image.file} · ${image.kb} Ko · q${image.quality}${image.ok ? "" : " · TROP LOURD"}`)
    .join("\n"),
);
console.log("");
console.log(results.join("\n"));
process.exit(results.some((line) => line.startsWith("FAIL")) ? 1 : 0);
