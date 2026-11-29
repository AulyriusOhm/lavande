#!/usr/bin/env node
/**
 * Phase 2b client–serveur : jetons d'appareil, appairage par code court et
 * révocation, vérifiés sur un `lavande-server` réel.
 *
 * Le serveur est lancé sur un port libre avec un répertoire de données jetable
 * (comme `scripts/dev-server.mjs`, mais `--fresh` et sans Vite) : le
 * `daemon-token` est celui qu'il crée lui-même, ce qui évite de partager un
 * jeton entre deux serveurs. Aucun OIDC : ces routes sont justement celles qui
 * ne dépendent pas d'Authentik.
 *
 *   node scripts/e2e-server.mjs
 *   LAVANDE_SERVER_BIN=target/debug/lavande-server node scripts/e2e-server.mjs
 *
 * Le script nettoie le processus et le répertoire, et sort en code non nul dès
 * qu'un assert échoue.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(import.meta.dirname, "..");
const READY_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 100;
const EXIT_GRACE_MS = 5_000;
const CLOSE_DEADLINE_MS = 5_000;

// Base publique du service : le serveur la lit dans `LAVANDE_MAIL_PUBLIC_URL` et
// la recopie dans le QR. Avec sa barre finale, pour vérifier qu'elle est retirée.
const PUBLIC_URL = "https://lavande.e2e.test/";

// Le code d'appairage se recopie sur un téléphone : ni I, ni L, ni O, ni 0, ni 1.
const PAIRING_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const DEVICE_TOKEN_RE = /^lvd_[0-9a-f]{64}$/;

let failures = 0;
let checks = 0;

function ok(label, detail) {
  checks += 1;
  console.log(`ok   ${label}${detail === undefined ? "" : ` — ${detail}`}`);
}

function fail(label, detail) {
  checks += 1;
  failures += 1;
  console.log(`FAIL ${label} — ${detail}`);
}

async function check(label, fn) {
  try {
    ok(label, await fn());
  } catch (error) {
    fail(label, error instanceof Error ? error.message : String(error));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function envValue(name) {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function abort(message) {
  throw new Error(message);
}

async function request(method, url, options = {}) {
  const headers = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  if (options.headers !== undefined) Object.assign(headers, options.headers);

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    abort(`${url} injoignable (${error instanceof Error ? error.message : String(error)})`);
  }

  const raw = await response.text();
  let json = null;
  if (raw !== "") {
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
  }
  return { status: response.status, json, raw, headers: response.headers };
}

function expectStatus(result, expected, label) {
  if (result.status !== expected) {
    throw new Error(`${label} : HTTP ${result.status} au lieu de ${expected} (${result.raw.slice(0, 200)})`);
  }
}

function expectEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} : ${JSON.stringify(actual)} au lieu de ${JSON.stringify(expected)}`);
  }
}

function expectTrue(condition, label) {
  if (!condition) throw new Error(label);
}

/** Un port libre : le serveur refuse de démarrer sur un port déjà pris. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error) => reject(new Error(`sonde de port : ${error.message}`)));
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function binaryPath() {
  const targetDir = envValue("CARGO_TARGET_DIR") ?? path.join(ROOT, "target");
  return envValue("LAVANDE_SERVER_BIN") ?? path.join(path.resolve(ROOT, targetDir), "debug", "lavande-server");
}

/**
 * Environnement du serveur : ni OIDC ni propriétaire, pour que la sonde décrive
 * exactement le mode testé. Chrome de `process.env` → un `LAVANDE_OIDC_*` resté
 * dans le shell du développeur changerait le scénario.
 */
function serverEnv(dataDir, bind) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^LAVANDE_(OIDC|OWNER)_/.test(name)) continue;
    env[name] = value;
  }
  return {
    ...env,
    LAVANDE_SERVER_DATA_DIR: dataDir,
    LAVANDE_SERVER_BIND: bind,
    LAVANDE_MAIL_PUBLIC_URL: PUBLIC_URL,
  };
}

async function waitForHealth(binary, child, baseUrl) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const exit = child.exitCode ?? child.signalCode;
    if (exit !== null) abort(`${binary} s'est arrêté avant de répondre (${exit})`);
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(500) });
      if (response.status === 200) return response.json();
    } catch {
      // Pas encore à l'écoute : c'est le cas normal au démarrage.
    }
    await sleep(HEALTH_POLL_MS);
  }
  abort(`${binary} n'a pas répondu sur ${baseUrl}/api/health après ${READY_TIMEOUT_MS / 1000} s`);
}

/**
 * Ouvre un flux SSE et rend de quoi lire une trame, ou constater sa fermeture.
 * `fetch` remplace `EventSource` : lui seul sait porter l'en-tête `Authorization`.
 */
async function openStream(url, token) {
  const response = await fetch(url, {
    headers: { accept: "text/event-stream", authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  const reader = response.body.getReader();
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    /**
     * Attend la prochaine lecture. `done` signifie que le serveur a fermé le
     * flux ; un dépassement du délai est une erreur explicite.
     */
    async read(timeoutMs) {
      const timer = new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`aucune trame ni fermeture en ${timeoutMs} ms`)), timeoutMs),
      );
      return Promise.race([reader.read(), timer]);
    },
    cancel() {
      return reader.cancel().catch(() => {});
    },
  };
}

async function waitExit(child, timeoutMs) {
  if (child === null || child.exitCode !== null || child.signalCode !== null) return "exited";
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve("exited");
    });
  });
}

async function scenario(baseUrl, token) {
  const publicUrl = PUBLIC_URL.replace(/\/+$/, "");
  const daemon = token;
  const at = (name) => `${baseUrl}${name}`;

  await check("health : mode serveur, capacité devices", async () => {
    const health = await request("GET", at("/api/health"));
    expectStatus(health, 200, "health");
    expectEqual(health.json?.mode, "server", "mode");
    expectEqual(health.json?.capabilities?.devices, true, "capabilities.devices");
    return `version ${health.json?.version}`;
  });

  await check("sans authentification, l'API refuse", async () => {
    const result = await request("GET", at("/api/accounts"));
    expectStatus(result, 401, "accounts");
    expectEqual(result.json?.kind, "auth", "kind");
    return result.json?.error;
  });

  await check("/api/server/me reconnaît le jeton du démon", async () => {
    const result = await request("GET", at("/api/server/me"), { token: daemon });
    expectStatus(result, 200, "me");
    expectEqual(result.json?.mode, "server", "mode");
    expectEqual(result.json?.auth, "daemon", "auth");
    expectEqual(result.json?.owner, undefined, "aucun propriétaire sans session");
    return result.json?.auth;
  });

  let pairing;
  await check("pairing/create avec le jeton du démon émet un code de 6 caractères", async () => {
    const result = await request("POST", at("/api/server/pairing/create"), { token: daemon, body: {} });
    expectStatus(result, 200, "pairing/create");
    expectTrue(PAIRING_CODE_RE.test(result.json?.code ?? ""), `code ${JSON.stringify(result.json?.code)}`);
    expectEqual(result.json?.ttl_seconds, 180, "ttl_seconds");
    const payload = JSON.parse(result.json?.qr_payload ?? "null");
    expectEqual(payload?.code, result.json?.code, "qr_payload.code");
    expectEqual(payload?.server, publicUrl, "qr_payload.server");
    pairing = result.json;
    return `${pairing.code}, expire dans ${pairing.ttl_seconds} s`;
  });

  await check("redeem d'un mauvais code : 400 config", async () => {
    const result = await request("POST", at("/auth/pairing/redeem"), {
      body: { code: "ZZZZZZ", name: "PC e2e", kind: "pc" },
    });
    expectStatus(result, 400, "redeem");
    expectEqual(result.json?.kind, "config", "kind");
    return result.json?.error;
  });

  await check("un nom vide ou un type inconnu sont refusés sans brûler le code", async () => {
    expectTrue(pairing !== undefined, "aucun code d'appairage obtenu");
    for (const body of [
      { code: pairing.code, name: "   ", kind: "pc" },
      { code: pairing.code, name: "PC e2e", kind: "tablette" },
    ]) {
      const result = await request("POST", at("/auth/pairing/redeem"), { body });
      expectStatus(result, 400, `redeem ${JSON.stringify(body)}`);
      expectEqual(result.json?.kind, "config", "kind");
    }
    return "deux refus, code toujours valable";
  });

  let device;
  await check("redeem du bon code : jeton lvd_ et appareil enregistré", async () => {
    expectTrue(pairing !== undefined, "aucun code d'appairage obtenu");
    const result = await request("POST", at("/auth/pairing/redeem"), {
      body: { code: pairing.code.toLowerCase(), name: "PC e2e", kind: "pc" },
    });
    expectStatus(result, 200, "redeem");
    expectTrue(DEVICE_TOKEN_RE.test(result.json?.device_token ?? ""), "jeton au format lvd_ + 64 hex");
    expectEqual(result.json?.name, "PC e2e", "name");
    expectEqual(result.json?.kind, "pc", "kind");
    expectTrue(/^[0-9a-f]{16}$/.test(result.json?.device_id ?? ""), "device_id sur 16 hex");
    device = result.json;
    return `appareil ${device.device_id}`;
  });

  await check("le même code ne sert qu'une fois : 400 config", async () => {
    const result = await request("POST", at("/auth/pairing/redeem"), {
      body: { code: pairing.code, name: "PC e2e", kind: "pc" },
    });
    expectStatus(result, 400, "re-redeem");
    expectEqual(result.json?.kind, "config", "kind");
    return result.json?.error;
  });

  await check("un jeton d'appareil ouvre l'API", async () => {
    const result = await request("GET", at("/api/accounts"), { token: device.device_token });
    expectStatus(result, 200, "accounts");
    return "comptes lus";
  });

  await check("/api/server/me répond auth « device »", async () => {
    const result = await request("GET", at("/api/server/me"), { token: device.device_token });
    expectStatus(result, 200, "me");
    expectEqual(result.json?.mode, "server", "mode");
    expectEqual(result.json?.auth, "device", "auth");
    expectEqual(result.json?.device?.id, device.device_id, "device.id");
    expectEqual(result.json?.device?.name, "PC e2e", "device.name");
    return `appareil ${result.json?.device?.kind}`;
  });

  await check("la liste des appareils est réservée au démon ou au Webmail", async () => {
    const withDevice = await request("GET", at("/api/server/devices"), { token: device.device_token });
    expectStatus(withDevice, 403, "devices avec lvd_");
    expectEqual(withDevice.json?.kind, "auth", "kind");
    const withDaemon = await request("GET", at("/api/server/devices"), { token: daemon });
    expectStatus(withDaemon, 200, "devices avec le démon");
    const listed = withDaemon.json?.devices?.find((entry) => entry.id === device.device_id);
    expectTrue(listed !== undefined, "l'appareil appairé manque dans la liste");
    expectEqual(listed.revoked_at, null, "revoked_at");
    return `${withDaemon.json.devices.length} appareil(s)`;
  });

  await check("/api/server/devices/current se reconnaît au jeton d'appareil", async () => {
    const result = await request("GET", at("/api/server/devices/current"), { token: device.device_token });
    expectStatus(result, 200, "current");
    expectEqual(result.json?.id, device.device_id, "id");
    const withDaemon = await request("GET", at("/api/server/devices/current"), { token: daemon });
    expectStatus(withDaemon, 403, "current avec le démon");
    return `appareil ${result.json?.kind}`;
  });

  await check("le SSE accepte le jeton d'appareil en en-tête, jamais en query", async () => {
    const stream = await openStream(at("/api/events"), device.device_token);
    expectStatus(stream, 200, "events");
    expectTrue(
      (stream.contentType ?? "").startsWith("text/event-stream"),
      `content-type ${stream.contentType}`,
    );
    await stream.cancel();
    const inQuery = await request("GET", at(`/api/events?token=${device.device_token}`));
    expectStatus(inQuery, 401, "events?token=");
    return "Bearer accepté, ?token= refusé";
  });

  let watched;
  await check("ouvrir un flux SSE d'appareil", async () => {
    watched = await openStream(at("/api/events"), device.device_token);
    expectStatus(watched, 200, "events");
    return "flux ouvert";
  });

  await check("la révocation ferme le flux SSE de l'appareil", async () => {
    expectTrue(watched !== undefined, "aucun flux ouvert");
    const revoked = await request("DELETE", at(`/api/server/devices/${device.device_id}`), { token: daemon });
    expectStatus(revoked, 204, "DELETE device");
    expectEqual(revoked.raw, "", "corps du 204");
    const started = Date.now();
    const read = await watched.read(CLOSE_DEADLINE_MS);
    expectTrue(read.done === true, "le flux a rendu une trame au lieu de se fermer");
    return `flux fermé en ${Date.now() - started} ms`;
  });

  await check("après révocation, le jeton d'appareil est refusé", async () => {
    const result = await request("GET", at("/api/accounts"), { token: device.device_token });
    expectStatus(result, 401, "accounts");
    expectEqual(result.json?.kind, "auth", "kind");
    expectTrue((result.json?.error ?? "").includes("révoqué"), result.json?.error);
    return result.json?.error;
  });

  await check("la révocation reste idempotente", async () => {
    const again = await request("DELETE", at(`/api/server/devices/${device.device_id}`), { token: daemon });
    expectStatus(again, 204, "seconde révocation");
    return "204";
  });

  await check("révoquer un appareil inconnu : 404 config", async () => {
    const result = await request("DELETE", at("/api/server/devices/0123456789abcdef"), { token: daemon });
    expectStatus(result, 404, "DELETE inconnu");
    expectEqual(result.json?.kind, "config", "kind");
    return result.json?.error;
  });
}

async function main() {
  const binary = binaryPath();
  if (!existsSync(binary)) abort(`binaire absent : ${binary} (cargo build -p lavande-server)`);

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "lavande-e2e-server-"));
  console.log(`lavande-server e2e — ${binary} sur ${baseUrl} (données : ${dataDir})`);

  let child = null;
  let code = 0;
  try {
    child = spawn(binary, [], {
      env: serverEnv(dataDir, `127.0.0.1:${port}`),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-2000);
    });

    let health;
    try {
      health = await waitForHealth(binary, child, baseUrl);
    } catch (error) {
      abort(`${error.message}\n${stderr}`);
    }
    expectEqual(health.mode, "server", "mode de la sonde");

    // Le serveur crée son propre `daemon-token` au premier lancement : on le lit
    // plutôt que de l'écrire, un second serveur ne doit pas partager le même.
    const tokenPath = path.join(dataDir, "daemon-token");
    const token = readFileSync(tokenPath, "utf8").trim();
    if (token === "") abort(`${tokenPath} est vide`);

    await scenario(baseUrl, token);
  } catch (error) {
    fail("scénario", error instanceof Error ? error.message : String(error));
  } finally {
    if (child !== null) {
      child.kill("SIGTERM");
      if ((await waitExit(child, EXIT_GRACE_MS)) === "timeout") child.kill("SIGKILL");
      await waitExit(child, EXIT_GRACE_MS);
    }
    rmSync(dataDir, { recursive: true, force: true });
  }

  if (failures > 0) code = 1;
  console.log(`\n${checks - failures}/${checks} vérifications`);
  process.exit(code);
}

await main();
