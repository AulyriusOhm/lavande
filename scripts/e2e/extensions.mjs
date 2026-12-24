// Exécuter avec un checkout de lavande-ext et un démon de développement déjà compilé.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { launchBrowser, startDaemon } from "./lib.mjs";

const sdk = resolve(process.env.LAVANDE_EXT_DIR ?? "../lavande-ext", "scripts/sdk.mjs");
const dir = mkdtempSync(join(tmpdir(), "lavande-ext-e2e-"));
function cli(...args) {
  return execFileSync(process.execPath, [sdk, ...args], { cwd: dir, encoding: "utf8" }).trim();
}
function createPackages() {
  cli("keygen", "--key", "test.pem");
  const path = join(dir, cli("init", "salutation"));
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  return ["1.0.0", "1.1.0"].map((version) => {
    manifest.version = version;
    manifest.panel.template = `Bonjour {input} ! (${version})`;
    writeFileSync(path, JSON.stringify(manifest));
    return join(dir, cli("pack", "extensions/salutation", "--key", "test.pem"));
  });
}

async function exercise(page, mode, files) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const card = (name) => page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
  async function enable(name) {
    const toggle = page.getByRole("switch", { name, exact: true });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    await button("Autoriser et activer").click();
  }
  async function remove(name) {
    await card(name).getByText("Supprimer", { exact: true }).click();
    await button("Confirmer la suppression").click();
    await card(name).waitFor({ state: "detached" });
    await button("Découvrir").click();
  }
  await page.goto(`http://127.0.0.1:1439/?${mode}`);
  const spam = "Anti-spam & phishing";
  const spamRequests = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/extensions/store/rspamd/actions")) spamRequests.push(req.postDataJSON().request.action);
  });
  await button("Réglages").first().click();
  const extensions = page.getByRole("button", { name: /^Extensions/ }).first();
  await extensions.waitFor();
  assert.equal(await button(spam).count(), 0);
  await extensions.click();
  await card("Umbra").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-${mode}.png` });
  await card(spam).getByText("Installer", { exact: true }).click();
  await enable(spam);
  const threshold = page.getByRole("spinbutton", { name: "Seuil de spam" });
  await threshold.waitFor();
  assert.equal(await threshold.inputValue(), "6");
  assert.ok(spamRequests.length && spamRequests.every((action) => action === "settings"));
  const move = page.getByRole("switch", { name: "Déplacer vers Spam" });
  assert.equal(await move.getAttribute("aria-checked"), "false");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-rspamd-${mode}.png` });
  await threshold.fill("8");
  await move.click();
  await card(spam).getByRole("button", { name: "Enregistrer", exact: true }).click();
  await page.getByText("Réglages enregistrés.").waitFor();
  await page.getByRole("switch", { name: spam, exact: true }).click();
  await threshold.waitFor({ state: "detached" });
  // Le panneau disparaît dès le clic, avant que le serveur confirme la révocation.
  await page.getByRole("switch", { name: spam, exact: true, checked: false }).waitFor();
  await enable(spam);
  assert.equal(await threshold.inputValue(), "8");
  assert.equal(await move.getAttribute("aria-checked"), "true");
  assert.ok(!spamRequests.includes("probe"));
  await remove(spam);
  await card("Umbra").getByText("Installer", { exact: true }).click();
  await enable("Umbra");
  await page.getByLabel("Jeton API dédié").waitFor();
  await remove("Umbra");
  await card("Majuscules ASCII").getByText("Installer", { exact: true }).click();
  await enable("Majuscules ASCII");
  await card("Majuscules ASCII").locator("textarea").fill("café");
  await button("Convertir").click();
  await page.getByText("CAFé", { exact: true }).waitFor();
  await remove("Majuscules ASCII");
  for (const [i, file] of files.entries()) {
    await page.getByLabel("Importer un fichier").setInputFiles(file);
    await page.getByLabel(/J’ai vérifié la clé/).check();
    await button("Installer le fichier").click();
    await enable("salutation");
    await card("salutation").locator("textarea").fill("Léa");
    await button("Rédiger").click();
    await page.getByText(`Bonjour Léa ! (1.${i}.0)`, { exact: true }).waitFor();
    if (!i) await button("Découvrir").click();
  }
  await remove("salutation");
  console.log(`${mode} : Rspamd optionnel, Umbra, Wasm, import externe, mise à jour, nouveau consentement et suppression OK`);
}

let daemon, server, browser, page;
try {
  const files = createPackages();
  daemon = await startDaemon({ port: 18873, bin: process.env.LAVANDE_MAILD });
  process.env.MAIL_API = daemon.base;
  process.env.LAVANDE_MAIL_DATA_DIR = daemon.dataDir;
  process.env.VITE_MAIL_BACKEND = "demo";
  server = await createServer({ cacheDir: join(dir, "vite"), server: { host: "127.0.0.1", port: 1439, strictPort: true } });
  await server.listen();
  browser = await launchBrowser();
  for (const [mode, width, height] of [["desktop", 1366, 880], ["app", 360, 800]]) {
    page = await browser.newPage({ viewport: { width, height }, isMobile: mode === "app", hasTouch: mode === "app" });
    page.setDefaultTimeout(12_000);
    await exercise(page, mode, files);
    await page.close();
  }
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(-1400));
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await daemon?.stop();
  rmSync(dir, { recursive: true, force: true });
}
