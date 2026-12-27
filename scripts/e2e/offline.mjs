// Redémarrage de la coquille avec le même stockage, sans accès à une vraie boîte.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchBrowser, startVite } from "./lib.mjs";

const dataDir = mkdtempSync(join(tmpdir(), "lavande-offline-"));
const account = {
  id: "alpha", label: "Bureau", email: "alpha@example.org", folders: 1,
  imap: { host: "imap.example.org", port: 993, encryption: "tls" },
};
const folder = { account_id: account.id, path: "INBOX", role: "inbox", name: "INBOX", uidvalidity: 17 };
const initialMessage = {
  account_id: account.id, folder_path: folder.path, uid: 3, uidvalidity: 17, thread_id: "topic",
  from: { name: "Lou", email: "lou@example.org" }, to: [], cc: [], date: new Date().toISOString(),
  subject: "Projet Tulipe", preview: "Prévisualisation", body_text: "Contenu enregistré sur cet appareil",
  flags: { unread: true, starred: false, answered: false }, pgp: "none", attachments: [],
};

async function exercise(page, url) {
  let offline = false;
  const message = structuredClone(initialMessage);
  const writes = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(35_000);
  await page.route(new URL("/api/**", url).href, (route) => {
    if (offline) return route.abort("internetdisconnected");
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.resourceType() === "eventsource") return route.fulfill({ status: 204 });
    const json = (body) => route.fulfill({ json: body });
    if (path === "/api/accounts") return json([account]);
    if (path.endsWith("/folders")) return json([folder]);
    if (path.endsWith("/threads")) return json([{ id: "topic", primary: message, messages: [message] }]);
    if (path.endsWith("/threads/topic")) return json({ id: "topic", primary: message, messages: [message] });
    if (path.endsWith("/messages/3")) return json(message);
    if (/\/flags(-bulk)?$/.test(path)) {
      const flags = request.postDataJSON();
      writes.push(flags);
      message.flags.unread = flags.unread;
      message.flags.starred = flags.starred;
    }
    if (path.endsWith("/sync")) return json({ reports: [] });
    return json([]);
  });
  await page.goto(url);
  const row = page.locator('[data-mail-row][aria-label*="Projet Tulipe"], [data-mail-row] [aria-label*="Projet Tulipe"]').first();
  await row.waitFor();
  await page.evaluate(async () => {
    const cache = await import("/src/lib/offline-cache.ts");
    if (!cache.setOfflineBodiesEnabled(true)) throw new Error("Stockage indisponible");
  });
  await page.reload();
  await page.waitForFunction(() => localStorage.getItem("lavande.bodies.v1")?.includes("Contenu enregistré"));
  await page.waitForFunction(() => localStorage.getItem("lavande.lists.v1"));
  offline = true;
  await page.reload();
  const banner = page.getByText(/Courrier hors ligne/);
  await banner.waitFor();
  await row.click();
  await page.getByText(message.body_text, { exact: true }).first().waitFor();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("lavande.outbox.v1") ?? "[]").length > 0);
  assert.equal(writes.length, 0);
  const refreshed = page.waitForResponse((response) => writes.length > 0 && response.url().includes("/INBOX/threads?") && response.ok());
  offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await banner.waitFor({ state: "hidden" });
  await refreshed;
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem("lavande.outbox.v1") ?? "[]").length);
  assert.deepEqual(writes, [{ folder_path: "INBOX", uid: 3, uidvalidity: 17, unread: false, starred: false }]);
  assert.deepEqual(errors, []);
}

let vite, browser;
try {
  vite = await startVite({ dataDir, apiBase: "http://127.0.0.1:1", port: 1443 });
  browser = await launchBrowser();
  for (const [mode, width] of [["desktop", 1366], ["app", 390]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      await exercise(page, `${vite.baseUrl}/?${mode}`);
      console.log(`${mode} : lecture hors ligne et synchronisation unique du statut lu OK`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await vite?.close();
  rmSync(dataDir, { recursive: true, force: true });
}
