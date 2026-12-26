import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { preview } from "vite";
import { launchBrowser } from "./e2e/lib.mjs";

const site = "site-vitrine";
const { version } = JSON.parse(readFileSync(`${site}/package.json`, "utf8"));
const versions = [...readFileSync("CHANGELOG.md", "utf8").matchAll(/^## \[([\d.]+)\]/gm)].map(
  (match) => match[1],
);
assert.equal(version, versions[0], "Version de la vitrine différente du dernier changelog");
assert(!existsSync(`${site}/dist/demo`), "La démo ne doit pas être publiée");
mkdirSync("artifacts", { recursive: true });
const server = await preview({
  root: site,
  configFile: false,
  preview: { host: "127.0.0.1", port: 4180, strictPort: true },
});
const base = server.resolvedUrls.local[0];
const browser = await launchBrowser();
const errors = [];

try {
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("request", (request) => {
    if (!request.url().startsWith(base)) errors.push(request.url());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const go = async (path) => {
    await page.goto(base + path);
    await page.locator("main h1").waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  const shot = async (name) => {
    await page.locator("#ia .capture").scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      await Promise.all([...document.images].filter((img) => img.offsetWidth).map((img) => img.decode()));
      window.scrollTo(0, 0);
    });
    await page.screenshot({ path: `artifacts/vitrine-site-${name}.png`, fullPage: true });
  };
  await go("");
  assert.equal(await page.locator("iframe").count(), 0);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await shot("light");
  await button("Passer en thème sombre").click();
  await page.reload();
  await page.locator(".screens .desktop img.dark").waitFor();
  await shot("dark");
  await button("Passer en thème clair").click();
  await button("Agenda").click();
  await button("Agrandir : Agenda sur ordinateur").click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const seen = new Set();
  const allShots = readdirSync(`${site}/dist/shots`).filter((file) => file.endsWith(".webp"));
  for (let i = 0; i < allShots.length / 2; i++) {
    for (const mode of ["light", "dark"]) {
      const img = dialog.locator(`img[src*="-${mode}.webp"]`);
      await img.waitFor();
      const name = await img.evaluate(async (element) => {
        await element.decode();
        return new URL(element.src).pathname.split("/").at(-1);
      });
      seen.add(name);
      assert((await dialog.getByRole("link").getAttribute("href")).includes(name));
      await button("Changer le thème de la capture").click();
    }
    await page.keyboard.press("ArrowRight");
  }
  assert.deepEqual([...seen].sort(), allShots.sort());
  await page.keyboard.press("ArrowLeft");
  await button("Capture suivante").click();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
    "Agrandir : Agenda sur ordinateur",
  );
  console.log(`Galerie : ${seen.size} captures décodées, thèmes, navigation, focus et fermeture OK`);

  await page.locator("#ia .capture").click();
  await dialog.locator('img[src*="pc-assistant-light"]').waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#ia summary").filter({ hasText: "MCP" }).click();
  assert(await page.locator("#ia details[open] p").isVisible());
  await page.locator(".hero .btn").click();
  await page.waitForURL("**/#telecharger");
  assert(Math.abs((await page.locator("#telecharger").boundingBox()).y) < 70);
  const packages = page.locator(".packages a:visible");
  const hrefs = () => packages.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const recommended = [
    `/updates/Lavande_${version}_amd64.deb`,
    `/updates/Lavande-${version}-1.x86_64.rpm`,
    "/updates/Lavande.apk",
  ];
  assert.deepEqual(await hrefs(), recommended);
  await page.locator(".rpm-help summary").click();
  const help = await page.locator(".rpm-help").innerText();
  assert(help.includes("AA96 E189 D444 4573 BE20 9658 94AF C143 FFA1 8D0C"));
  assert(help.includes("sudo rpmkeys --import lavande-release.asc"));
  await page.locator(".download summary").filter({ hasText: "Autres formats" }).click();
  const expected = [...recommended, `/updates/Lavande_${version}_amd64.AppImage`];
  if (process.env.VITE_WINDOWS_AVAILABLE === "1") expected.push(`/updates/Lavande_${version}_x64-setup.exe`);
  assert.deepEqual(await hrefs(), expected);
  assert(!(await page.locator('a[href*="git.lanro.eu"]').count()));
  if (process.env.CHECK_PUBLIC === "1") {
    const origin = "https://lavande.lanro.eu";
    const remote = await fetch(`${origin}/updates/latest.json`);
    assert.equal((await remote.json()).version, version);
    for (const path of [...expected, "/updates/lavande-release.asc"]) {
      const response = await fetch(origin + path, { method: "HEAD" });
      assert.equal(response.status, 200, path);
      assert(!response.headers.get("content-type")?.includes("text/html"), path);
    }
  }
  console.log(`Distribution : ${version}, ${expected.length} paquets, priorités OK`);
  await page.locator(".latest a").click();
  await page.waitForURL(`**/notes/#v${version}`);
  await page.locator("article").first().waitFor();
  assert.deepEqual(
    await page.locator("article").evaluateAll((items) => items.map((item) => item.id)),
    versions.map((v) => `v${v}`),
  );
  await button("Sécurité").click();
  const headings = await page.locator("article h3").allTextContents();
  assert(headings.length && headings.every((title) => title === "Sécurité"));
  const search = page.getByRole("searchbox");
  await search.fill("aucun-resultat-attendu");
  await page.getByRole("status").waitFor();
  await button("Tout").click();
  await search.fill(`v${version}`);
  assert.equal(await page.locator("article").first().getAttribute("id"), `v${version}`);
  console.log(`Notes : ${versions.length} versions, ancres, recherche et filtres OK`);

  for (const path of ["", "auto-hebergement/", "confidentialite/", "notes/"]) {
    await go(path);
    for (const width of [320, 390, 620, 640, 768, 861, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Débordement : /${path} ${width}px`,
      );
      if (width === 390 && !path) {
        await shot("mobile");
        await button("Ouvrir le menu").click();
        await page.locator("nav a[href='/#ia']").click();
        await page.waitForURL("**/#ia");
        assert(!(await page.locator("nav").isVisible()));
        await button("Planification").click();
        await button("Agrandir : Planification sur Android").click();
        await dialog.locator('img[src*="mobile-planning-light"]').waitFor();
        await button("Fermer").click();
      }
    }
  }
  await go("confidentialite/#ia");
  assert(await page.locator("#ia").evaluate((el) => el.getBoundingClientRect().top < innerHeight));
  await go("#telecharger");
  assert(await page.locator("#telecharger").evaluate((el) => el.getBoundingClientRect().top < innerHeight));
  assert.deepEqual(errors, []);
  console.log("4 pages × 8 largeurs, menu mobile, liens profonds, aucune erreur console ni requête tierce");
} finally {
  await browser.close();
  server.httpServer.close();
}
