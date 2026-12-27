// Exécuter avec un checkout de lavande-ext et un démon de développement déjà compilé.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { apiClient, launchBrowser, startDaemon } from "./lib.mjs";

const sdk = resolve(process.env.LAVANDE_EXT_DIR ?? "../lavande-ext", "scripts/sdk.mjs");
const dir = mkdtempSync(join(tmpdir(), "lavande-ext-e2e-"));
function cli(...args) {
  return execFileSync(process.execPath, [sdk, ...args], { cwd: dir, encoding: "utf8", env: {} }).trim();
}
function createPackages() {
  cli("keygen", "--key", "test.pem");
  const path = join(dir, cli("init", "salutation"));
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  return ["1.0.0", "1.1.0"].map((version) => {
    manifest.version = version;
    if (version === "1.1.0") manifest.mainTab = true;
    manifest.panel.template = `Bonjour {input} ! (${version})`;
    writeFileSync(path, JSON.stringify(manifest));
    return join(dir, cli("pack", "extensions/salutation", "--key", "test.pem"));
  });
}

async function exerciseApi(daemon, files) {
  const api = apiClient(daemon.base, daemon.token);
  const store = "/api/extensions/store";
  async function post(body, status = 200, path = store) {
    const response = await api(path, { method: "POST", body });
    assert.equal(response.status, status, `${path} : ${response.raw.slice(0, 200)}`);
    return response.json;
  }
  const checks = {
    remerciement: [{ action: "run", input: "Léa {input}" }, { output: "Merci pour votre retour, Léa {input} !" }],
    majuscules: [{ action: "run", input: "café" }, { output: "CAFé" }],
    umbra: [{ action: "status" }, null],
    rspamd: [{ action: "settings" }, { threshold: 6, moveToSpam: false, phishingAlerts: true, learnOnMove: false }],
  };
  const { available } = (await api(store)).json;
  assert.deepEqual(available.map(({ manifest }) => manifest.id).sort(), Object.keys(checks).sort());
  for (const { manifest: { id, permissions }, sha256 } of available) {
    const [request, expected] = checks[id];
    const run = (status) => post({ sha256, request }, status, `${store}/${id}/actions`);
    await post({ action: "install", sourceId: "official", id, sha256 });
    await run(403);
    await post({ action: "enable", id, sha256, enabled: true, permissions });
    assert.deepEqual(await run(200), expected, id);
    await post({ action: "enable", id, sha256, enabled: false, permissions });
    await run(403);
    await post({ action: "uninstall", id, sha256 });
  }
  for (const path of files) {
    const file = readFileSync(path, "utf8");
    const { manifest, sha256, publicKey } = await post({ action: "inspect_file", file });
    const { installed } = await post({ action: "install_file", file, sha256, publicKey });
    assert.equal(installed[0].enabled, false);
    await post({ action: "enable", id: manifest.id, sha256, enabled: true, permissions: [] });
    const result = await post({ sha256, request: { action: "run", input: "Léa" } }, 200, `${store}/salutation/actions`);
    assert.deepEqual(result, { output: `Bonjour Léa ! (${manifest.version})` });
  }
  console.log("API : quatre panneaux officiels, consentement, import SDK et mise à jour OK");
}

async function exercise(page, mode, files) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const toggle = (name, state = {}) => page.getByRole("switch", { name, exact: true, ...state });
  const card = (name) => page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const mobile = mode === "app";
  const active = page.getByRole("group", { name: "Extensions actives", exact: true });
  const entry = (name) => mobile
    ? page.getByRole("button", { name: new RegExp(`^${name}`) }).and(page.locator("button:not(nav[aria-label='Navigation principale'] button)"))
    : active.getByRole("button", { name, exact: true });
  const open = (name) => card(name).getByRole("button", { name: "Ouvrir les réglages", exact: true });
  const manage = button("Gérer l’extension");
  const threshold = page.getByRole("spinbutton", { name: "Seuil de spam" });
  const token = page.getByLabel("Jeton API dédié");
  const input = page.locator('textarea[name="input"]');
  function panelField(name) {
    if (name === spam) return threshold;
    if (name === "Umbra") return token;
    return input;
  }
  async function checkWidth() {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function checkPanel(name) {
    await page.getByRole("heading", { level: mobile ? 1 : 2, name, exact: true }).waitFor();
    await manage.waitFor();
    await panelField(name).waitFor();
    assert.equal(await page.getByRole("article").count(), 0);
    await checkWidth();
  }
  async function backToShop(name) {
    await manage.click();
    await page.getByRole("button", { name: "Installées", exact: true, pressed: true }).waitFor();
    await open(name).waitFor();
    assert.equal(await panelField(name).count(), 0);
    await checkWidth();
  }
  async function enable(name, before = spamRequests.length) {
    const control = toggle(name, { checked: false });
    await control.waitFor();
    assert.equal(await open(name).count(), 0);
    await control.click();
    await button("Autoriser et activer").click();
    await open(name).waitFor();
    await checkWidth();
    assert.equal(await panelField(name).count(), 0);
    assert.equal(spamRequests.length, before);
    if (name === "Umbra") assert.deepEqual(umbraRequests, []);
    await open(name).click();
    await checkPanel(name);
  }
  async function checkMenu(name) {
    if (mobile) await button("Retour aux réglages").click();
    else await backToShop(name);
    await entry(name).click();
    await checkPanel(name);
    await backToShop(name);
  }
  async function remove(name) {
    await card(name).getByText("Supprimer", { exact: true }).click();
    await button("Confirmer la suppression").click();
    await card(name).waitFor({ state: "detached" });
    await button("Découvrir").click();
  }
  const destination = "https://alias.example.invalid";
  const binding = "umbra-e2e";
  const alias = { id: "al_1", email: "boutique@example.invalid", active: true, emails_forwarded: 32, emails_blocked: 4, emails_replied: 2, emails_sent: 1 };
  const filter = { enabled: true, prompt: "Factures uniquement", on_error: "forward", threshold: 0.6, bypass_replies: true };
  const umbraRequests = [];
  let connected = false;
  const nav = page.getByRole("navigation", { name: "Navigation principale" });
  const tab = (name) => nav.getByRole("button", { name, exact: true });
  const pin = page.getByRole("switch", { name: /^Afficher dans la navigation/ });
  const confirmation = Promise.withResolvers();
  await page.route(`${destination}/**`, (route) => {
    umbraRequests.push({ action: "direct", url: route.request().url() });
    return route.abort();
  });
  await page.route("**/api/extensions/store/umbra/actions", async (route) => {
    const { request } = route.request().postDataJSON();
    umbraRequests.push(request);
    switch (request.action) {
      case "status":
        if (connected) return route.fulfill({ json: { binding, destination } });
        return route.continue(); // Lecture locale du coffre, sans appel fournisseur.
      case "connect":
      case "list":
        return route.fulfill({ json: {
          destination, binding, provider: "Umbra", aliases: [alias], page: 1, more: false,
          capabilities: { llm_filter: true, quarantine: true, filter_logs: true, compose: true },
        } });
      case "filter":
        return route.fulfill({ json: filter });
      case "logs":
        return route.fulfill({ json: { data: [{ id: "log_1", alias_id: alias.id, alias_address: alias.email,
          subject: "Offre du mois", from: "promo@shop.invalid", received_at: "2026-12-24T11:00:00Z",
          decision: "quarantined", llm_reason: "Publicité", releasable: true, released_at: null,
        }], next_cursor: null } });
      case "set_active":
        await confirmation.promise;
        alias.active = request.active;
        return route.fulfill({ json: { id: alias.id, active: alias.active } });
      case "disconnect":
        return route.fulfill({ contentType: "application/json", body: "null" });
      default:
        return route.abort();
    }
  });
  async function checkUmbra() {
    const address = page.getByLabel(/Adresse du service/);
    const fakeToken = "jeton-fictif-e2e";
    const email = page.getByText(alias.email, { exact: true });
    const suspended = toggle(alias.email, { checked: false, disabled: false });
    await address.fill(destination);
    await token.fill(fakeToken);
    assert.ok(umbraRequests.length && umbraRequests.every(({ action }) => action === "status"));
    const before = umbraRequests.length;
    await button("Connecter et afficher les alias").click();
    await page.getByText(`Umbra · ${destination}`, { exact: true }).waitFor();
    await email.waitFor();
    assert.equal(await token.count(), 0);
    await checkWidth();
    await button(`Écrire avec ${alias.email}`).click();
    await page.getByRole("dialog", { name: /Umbra/ }).waitFor();
    await checkWidth();
    await button("Fermer le message Umbra").click();
    await button(`Détails de ${alias.email}`).click();
    await button("Afficher le filtre IA").click();
    assert.equal(await page.getByLabel("Consignes de transfert").inputValue(), filter.prompt);
    await checkWidth();
    if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-umbra-${mode}.png` });
    await button("Quarantaine").click();
    await button("Libérer").click();
    await button("Confirmer la libération").waitFor();
    await checkWidth();
    await button("Annuler").click();
    await button("Alias").click();
    await toggle(alias.email, { checked: true }).click();
    await toggle(alias.email, { checked: true, disabled: true }).waitFor();
    confirmation.resolve();
    await suspended.waitFor();
    await button("Actualiser les alias").click();
    await suspended.waitFor();
    await button("Déconnecter et effacer le jeton").click();
    await token.waitFor();
    assert.equal(await token.inputValue(), "");
    assert.equal(await address.inputValue(), "");
    assert.equal(await email.count(), 0);
    assert.deepEqual(umbraRequests.slice(before), [
      { action: "connect", url: destination, token: fakeToken },
      { action: "filter", binding, id: alias.id },
      { action: "logs", binding },
      { action: "set_active", binding, id: alias.id, active: false },
      { action: "list", binding, page: 1 },
      { action: "disconnect", binding },
    ]);
  }
  async function checkUmbraTab() {
    assert.equal(await tab("Umbra").count(), 0);
    const before = umbraRequests.length;
    connected = true;
    alias.active = true;
    await pin.click();
    await tab("Umbra").waitFor();
    assert.equal(umbraRequests.length, before);
    assert.equal(await nav.getByRole("button").count(), 5);
    await tab("Umbra").click();
    await button(`Détails de ${alias.email}`).click();
    await button("Afficher le filtre IA").waitFor();
    assert.equal(await tab("Umbra").getAttribute("aria-current"), "page");
    // StrictMode peut répéter la lecture locale du coffre, jamais l’appel au fournisseur.
    assert.deepEqual(umbraRequests.slice(before).filter(({ action }) => action !== "status"), [{ action: "list", binding, page: 1 }]);
    await checkWidth();
    if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-tab-${mode}.png` });
    await page.getByLabel("Description", { exact: true }).fill("Modification locale");
    await nav.getByRole("button", { name: /^Boîte/ }).click();
    await tab("Umbra").click();
    assert.equal(await page.getByLabel("Description", { exact: true }).inputValue(), "Modification locale");
    assert.equal(umbraRequests.slice(before).filter(({ action }) => action === "list").length, 1);
    await page.reload();
    await tab("Umbra").waitFor();
    if (mobile) await tab("Umbra").click();
    await button(`Détails de ${alias.email}`).waitFor();
    await button("Masquer l’onglet").click();
    await tab("Umbra").waitFor({ state: "detached" });
    await nav.getByRole("button", { name: /^Boîte/ }).and(page.locator('[aria-current="page"]')).waitFor();
    connected = false;
    await tab("Réglages").click();
    await entry("Umbra").click();
    await checkPanel("Umbra");
    assert.equal(await pin.getAttribute("aria-checked"), "false");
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
  assert.equal(await entry(spam).count(), 0);
  await extensions.click();
  await card("Umbra").waitFor();
  await checkWidth();
  if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-${mode}.png` });
  await card(spam).getByText("Installer", { exact: true }).click();
  await enable(spam, 0);
  assert.equal(await threshold.inputValue(), "6");
  assert.ok(spamRequests.length && spamRequests.every((action) => action === "settings"));
  const move = toggle("Déplacer vers Spam");
  assert.equal(await move.getAttribute("aria-checked"), "false");
  await checkWidth();
  if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-rspamd-${mode}.png` });
  await threshold.fill("8");
  await move.click();
  await button("Enregistrer").click();
  await page.getByText("Réglages enregistrés.").waitFor();
  await checkMenu(spam);
  await threshold.waitFor({ state: "detached" });
  await toggle(spam).click();
  await toggle(spam, { checked: false }).waitFor();
  await open(spam).waitFor({ state: "detached" });
  if (mobile) {
    await button("Retour aux réglages").click();
    await extensions.waitFor();
  }
  await entry(spam).waitFor({ state: "detached" });
  if (mobile) {
    await extensions.click();
    await button("Installées").click();
  }
  await enable(spam);
  assert.equal(await threshold.inputValue(), "8");
  assert.equal(await move.getAttribute("aria-checked"), "true");
  assert.ok(!spamRequests.includes("probe"));
  await backToShop(spam);
  await button("Découvrir").click();
  await card("Umbra").getByText("Installer", { exact: true }).click();
  const reads = spamRequests.length;
  await enable("Umbra");
  await checkUmbra();
  await checkUmbraTab();
  await checkMenu("Umbra");
  assert.equal(spamRequests.length, reads);
  if (mobile) await button("Retour aux réglages").click();
  await entry(spam).waitFor();
  await entry("Umbra").waitFor();
  await checkWidth();
  if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-menu-${mode}.png` });
  await entry(spam).click();
  await checkPanel(spam);
  if (process.env.LAVANDE_CAPTURE) await page.screenshot({ path: `${process.env.LAVANDE_CAPTURE}-active-${mode}.png` });
  assert.equal(await token.count(), 0);
  await backToShop(spam);
  await remove(spam);
  await button("Installées").click();
  await remove("Umbra");
  await card("Remerciement").getByText("Installer", { exact: true }).click();
  await enable("Remerciement");
  await input.fill("Léa {input}");
  await button("Rédiger").click();
  await page.getByText("Merci pour votre retour, Léa {input} !", { exact: true }).waitFor();
  await checkMenu("Remerciement");
  await remove("Remerciement");
  await card("Majuscules ASCII").getByText("Installer", { exact: true }).click();
  await enable("Majuscules ASCII");
  await input.fill("café");
  await button("Convertir").click();
  await page.getByText("CAFé", { exact: true }).waitFor();
  await checkMenu("Majuscules ASCII");
  await remove("Majuscules ASCII");
  for (const [i, file] of files.entries()) {
    await page.getByLabel("Importer un fichier").setInputFiles(file);
    await page.getByLabel(/J’ai vérifié la clé/).check();
    await button("Installer le fichier").click();
    await enable("salutation");
    await input.fill("Léa");
    await button("Rédiger").click();
    await page.getByText(`Bonjour Léa ! (1.${i}.0)`, { exact: true }).waitFor();
    if (i) {
      await pin.click();
      await tab("salutation").waitFor();
    } else assert.equal(await pin.count(), 0);
    await checkMenu("salutation");
    if (!i) await button("Découvrir").click();
  }
  await remove("salutation");
  await tab("salutation").waitFor({ state: "detached" });
  console.log(`${mode} : onglets Umbra et SDK, Rspamd, Remerciement, Wasm, import, mise à jour et suppression OK`);
}

let daemon, server, browser, page;
try {
  const files = createPackages();
  daemon = await startDaemon({ port: 18873, bin: process.env.LAVANDE_MAILD });
  if (process.argv.includes("--api-only")) await exerciseApi(daemon, files);
  else await exerciseBrowser(files);
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(-1400));
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await daemon?.stop();
  rmSync(dir, { recursive: true, force: true });
}

async function exerciseBrowser(files) {
  process.env.MAIL_API = daemon.base;
  process.env.LAVANDE_MAIL_DATA_DIR = daemon.dataDir;
  process.env.VITE_MAIL_BACKEND = "demo";
  server = await createServer({ cacheDir: join(dir, "vite"), server: { host: "127.0.0.1", port: 1439, strictPort: true } });
  await server.listen();
  browser = await launchBrowser();
  for (const [mode, width, height] of [["desktop", 1366, 880], ["app", 360, 800]]) {
    page = await browser.newPage({
      viewport: { width, height }, isMobile: mode === "app", hasTouch: mode === "app",
      reducedMotion: process.env.LAVANDE_CAPTURE ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(12_000);
    await exercise(page, mode, files);
    await page.close();
  }
}
