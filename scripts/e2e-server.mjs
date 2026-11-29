#!/usr/bin/env node
/**
 * Phases 2b et 3 client–serveur : jetons d'appareil, appairage par code court et
 * révocation, puis planification, préférences, agenda, widget et réveil push,
 * vérifiés sur un `lavande-server` réel.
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
    // Aucun ntfy dans le scénario : le répartiteur ne doit joindre aucun réseau,
    // et une variable laissée dans le shell du développeur changerait le test.
    LAVANDE_NTFY_URL: "",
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

/**
 * Lit le flux jusqu'à l'événement dont le DATA satisfait `predicate`, et rend son
 * JSON. Le nom de la trame SSE n'est pas regardé : le contrat client porte sur le
 * `type` du DATA (`planning-updated`, `prefs-updated`…).
 */
async function readEvent(stream, predicate, timeoutMs) {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const read = await stream.read(Math.max(1_000, deadline - Date.now()));
    if (read.done === true) abort("le flux SSE s'est fermé avant l'événement attendu");
    buffer += decoder.decode(read.value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("\n");
      if (data === "") continue;
      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (predicate(parsed)) return parsed;
    }
  }
  abort(`aucun événement attendu en ${timeoutMs} ms`);
}

/** Appaire un appareil neuf : code court puis échange, comme le fera le client. */
async function pairDevice(baseUrl, token, name) {
  const created = await request("POST", `${baseUrl}/api/server/pairing/create`, { token, body: {} });
  expectStatus(created, 200, "pairing/create");
  const redeemed = await request("POST", `${baseUrl}/auth/pairing/redeem`, {
    body: { code: created.json?.code, name, kind: "android" },
  });
  expectStatus(redeemed, 200, "redeem");
  return redeemed.json;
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

  // --- Phase 3 : planification, préférences, agenda, widget, réveil push ---

  let suggestionId;
  await check("planning : PUT puis GET rendent la tâche écrite", async () => {
    const task = {
      id: "ts:e2e",
      title: "Répondre à Marc",
      meta: "Aujourd'hui",
      state: "todo",
      due: "late",
      dueTone: "late",
      subtasks: [{ title: "Relire", done: false }],
    };
    const written = await request("PUT", at("/api/planning/tasks/ts:e2e"), { token: daemon, body: task });
    expectStatus(written, 200, "PUT task");
    expectEqual(written.json?.task?.title, "Répondre à Marc", "task.title");
    expectEqual(written.json?.task?.subtasks?.length, 1, "task.subtasks");
    const listed = await request("GET", at("/api/planning/tasks"), { token: daemon });
    expectStatus(listed, 200, "GET tasks");
    const found = listed.json?.tasks?.find((entry) => entry.id === "ts:e2e");
    expectTrue(found !== undefined, "la tâche écrite manque dans la liste");
    expectEqual(found.state, "todo", "state");
    return `${listed.json.tasks.length} tâche(s)`;
  });

  await check("planning : état inconnu ou identifiant discordant refusés en 400 config", async () => {
    const unknownState = await request("PUT", at("/api/planning/tasks/ts:e2e"), {
      token: daemon,
      body: { id: "ts:e2e", state: "archived" },
    });
    expectStatus(unknownState, 400, "état inconnu");
    expectEqual(unknownState.json?.kind, "config", "kind");
    const mismatch = await request("PUT", at("/api/planning/tasks/ts:autre"), {
      token: daemon,
      body: { id: "ts:e2e", state: "todo" },
    });
    expectStatus(mismatch, 400, "identifiant discordant");
    expectEqual(mismatch.json?.kind, "config", "kind");
    return mismatch.json?.error;
  });

  await check("planning : DELETE rend 204 puis 404 config", async () => {
    const deleted = await request("DELETE", at("/api/planning/tasks/ts:e2e"), { token: daemon });
    expectStatus(deleted, 204, "DELETE tâche");
    expectEqual(deleted.raw, "", "corps du 204");
    const again = await request("DELETE", at("/api/planning/tasks/ts:e2e"), { token: daemon });
    expectStatus(again, 404, "DELETE tâche inconnue");
    expectEqual(again.json?.kind, "config", "kind");
    return again.json?.error;
  });

  await check("suggestion : création, dédup par identifiant, restamp", async () => {
    const suggestion = {
      mailId: "uid-42",
      account: "perso",
      from: "Marc",
      subject: "Devis",
      proposal: "Envoyer le devis.",
      due: "late",
      dueTone: "late",
      tone: 0,
      description: "",
      timestamp: 1,
    };
    const created = await request("POST", at("/api/planning/suggestions"), {
      token: daemon,
      body: { suggestion },
    });
    expectStatus(created, 200, "POST suggestion");
    expectEqual(created.json?.created, true, "created");
    expectTrue((created.json?.id ?? "").startsWith("sg:"), `id ${created.json?.id}`);
    expectEqual(created.json?.id.length, 3 + 22, "identifiant sg: + 22 caractères");
    suggestionId = created.json.id;

    // Même proposition écrite autrement : même identifiant, donc pas de doublon.
    const duplicate = await request("POST", at("/api/planning/suggestions"), {
      token: daemon,
      body: { suggestion: { ...suggestion, id: undefined, proposal: "  envoyer le devis !!  " } },
    });
    expectStatus(duplicate, 200, "POST doublon");
    expectEqual(duplicate.json?.created, false, "created du doublon");
    expectEqual(duplicate.json?.id, suggestionId, "même identifiant");

    const restamped = await request("POST", at("/api/planning/suggestions"), {
      token: daemon,
      body: { suggestion: { ...suggestion }, restamp: true },
    });
    expectStatus(restamped, 200, "POST restamp");
    expectEqual(restamped.json?.created, false, "created du restamp");

    const listed = await request("GET", at("/api/planning/suggestions"), { token: daemon });
    expectStatus(listed, 200, "GET suggestions");
    const found = listed.json?.suggestions?.find((entry) => entry.id === suggestionId);
    expectTrue(found !== undefined, "la suggestion créée manque dans la liste");
    expectEqual(found.status, "pending", "status");
    expectEqual(found.proposal, "Envoyer le devis.", "proposition conservée");
    return `${suggestionId} (${listed.json.suggestions.length} suggestion(s))`;
  });

  await check("suggestion : accept écrit la tâche, unpromote la retire", async () => {
    expectTrue(suggestionId !== undefined, "aucune suggestion créée");
    const bare = suggestionId.slice("sg:".length);
    const task = {
      id: `ts:${bare}`,
      title: "Envoyer le devis",
      meta: "Demain",
      state: "todo",
      due: "soon",
      dueTone: "soon",
    };
    const accepted = await request("POST", at(`/api/planning/suggestions/${suggestionId}/accept`), {
      token: daemon,
      body: { task },
    });
    expectStatus(accepted, 200, "accept");
    expectEqual(accepted.json?.task?.id, task.id, "task.id");
    const tasks = await request("GET", at("/api/planning/tasks"), { token: daemon });
    expectTrue(
      (tasks.json?.tasks ?? []).some((entry) => entry.id === task.id),
      "la tâche acceptée manque dans la liste",
    );
    const afterAccept = await request("GET", at("/api/planning/suggestions"), { token: daemon });
    const acceptedEntry = afterAccept.json?.suggestions?.find((entry) => entry.id === suggestionId);
    expectEqual(acceptedEntry?.status, "accepted", "status après acceptation");
    expectEqual(acceptedEntry?.task_id, task.id, "task_id de la suggestion");

    const unpromoted = await request("POST", at(`/api/planning/suggestions/${suggestionId}/unpromote`), {
      token: daemon,
      body: {},
    });
    expectStatus(unpromoted, 204, "unpromote");
    const tasksAfter = await request("GET", at("/api/planning/tasks"), { token: daemon });
    expectTrue(
      !(tasksAfter.json?.tasks ?? []).some((entry) => entry.id === task.id),
      "la tâche dépromue est restée dans la liste",
    );
    const afterUnpromote = await request("GET", at("/api/planning/suggestions"), { token: daemon });
    const pendingEntry = afterUnpromote.json?.suggestions?.find((entry) => entry.id === suggestionId);
    expectEqual(pendingEntry?.status, "pending", "status après dépromotion");
    expectEqual(pendingEntry?.task_id, undefined, "task_id effacé");

    const unknown = await request("POST", at("/api/planning/suggestions/sg:inconnu/accept"), {
      token: daemon,
      body: { task },
    });
    expectStatus(unknown, 404, "accept d'une suggestion inconnue");
    expectEqual(unknown.json?.kind, "config", "kind");
    return "accepted → pending";
  });

  await check("suggestion : dismiss passe en dismissed", async () => {
    expectTrue(suggestionId !== undefined, "aucune suggestion créée");
    const dismissed = await request("POST", at(`/api/planning/suggestions/${suggestionId}/dismiss`), {
      token: daemon,
      body: {},
    });
    expectStatus(dismissed, 204, "dismiss");
    const listed = await request("GET", at("/api/planning/suggestions"), { token: daemon });
    const found = listed.json?.suggestions?.find((entry) => entry.id === suggestionId);
    expectEqual(found?.status, "dismissed", "status");
    const unknown = await request("POST", at("/api/planning/suggestions/sg:inconnu/dismiss"), {
      token: daemon,
      body: {},
    });
    expectStatus(unknown, 404, "dismiss d'une suggestion inconnue");
    return found?.status;
  });

  await check("prefs : objet vide au départ, puis écriture et relecture", async () => {
    const empty = await request("GET", at("/api/prefs"), { token: daemon });
    expectStatus(empty, 200, "GET prefs");
    expectEqual(JSON.stringify(empty.json?.prefs), "{}", "préférences initiales");
    const written = await request("PUT", at("/api/prefs"), {
      token: daemon,
      body: { prefs: { theme: "sombre", langue: "fr" } },
    });
    expectStatus(written, 200, "PUT prefs");
    expectEqual(written.json?.prefs?.theme, "sombre", "prefs.theme");
    const read = await request("GET", at("/api/prefs"), { token: daemon });
    expectEqual(read.json?.prefs?.langue, "fr", "prefs.langue relue");
    const refused = await request("PUT", at("/api/prefs"), { token: daemon, body: { theme: "sombre" } });
    expectStatus(refused, 400, "PUT sans « prefs »");
    expectEqual(refused.json?.kind, "config", "kind");
    return "thème conservé";
  });

  await check("push : topic d'appareil enregistré, refusé s'il est illisible", async () => {
    const pushDevice = await pairDevice(baseUrl, daemon, "Téléphone e2e");
    const topic = "lavande-e2e-topic-1";
    const subscribed = await request("PUT", at("/api/server/devices/current/push"), {
      token: pushDevice.device_token,
      body: { topic },
    });
    expectStatus(subscribed, 204, "PUT push");
    expectEqual(subscribed.raw, "", "corps du 204");
    const current = await request("GET", at("/api/server/devices/current"), { token: pushDevice.device_token });
    expectStatus(current, 200, "current");
    expectEqual(current.json?.push_topic, topic, "push_topic");
    for (const body of [{ topic: "court" }, { topic: "lavande/topic" }, { topic: 42 }, {}]) {
      const refused = await request("PUT", at("/api/server/devices/current/push"), {
        token: pushDevice.device_token,
        body,
      });
      expectStatus(refused, 400, `PUT push ${JSON.stringify(body)}`);
      expectEqual(refused.json?.kind, "config", "kind");
    }
    const withDaemon = await request("PUT", at("/api/server/devices/current/push"), {
      token: daemon,
      body: { topic },
    });
    expectStatus(withDaemon, 403, "PUT push avec le démon");
    expectEqual(withDaemon.json?.kind, "auth", "kind");
    const cleared = await request("PUT", at("/api/server/devices/current/push"), {
      token: pushDevice.device_token,
      body: { topic: null },
    });
    expectStatus(cleared, 204, "PUT push null");
    const afterClear = await request("GET", at("/api/server/devices/current"), {
      token: pushDevice.device_token,
    });
    expectEqual(afterClear.json?.push_topic, null, "push_topic après désinscription");
    return "topic posé, refusé en 400 puis effacé";
  });

  await check("widget : résumé {mail, agenda} sans compte ni réseau", async () => {
    const started = Date.now();
    const result = await request("GET", at("/api/widget/summary"), { token: daemon });
    expectStatus(result, 200, "widget/summary");
    expectTrue(Array.isArray(result.json?.mail?.accounts), "mail.accounts absent");
    expectTrue(Array.isArray(result.json?.mail?.mails), "mail.mails absent");
    expectEqual(result.json?.mail?.unread, 0, "mail.unread");
    expectTrue(Array.isArray(result.json?.agenda?.today), "agenda.today absent");
    expectEqual(result.json?.agenda?.free_today, true, "agenda.free_today");
    expectEqual(result.json?.agenda?.next, null, "agenda.next");
    return `réponse en ${Date.now() - started} ms`;
  });

  await check("agenda : cache vide puis rafraîchissement sans source", async () => {
    const cached = await request("GET", at("/api/calendar/events"), { token: daemon });
    expectStatus(cached, 200, "calendar/events");
    expectEqual(JSON.stringify(cached.json?.sources), "[]", "sources du cache");
    const refreshed = await request("POST", at("/api/calendar/refresh"), { token: daemon, body: {} });
    expectStatus(refreshed, 200, "calendar/refresh");
    expectEqual(refreshed.json?.refreshed, 0, "refreshed sans source");
    return "0 source, 0 rafraîchie";
  });

  await check("SSE : une mutation de planification porte planning-updated", async () => {
    const stream = await openStream(at("/api/events"), daemon);
    expectStatus(stream, 200, "events");
    try {
      const written = await request("PUT", at("/api/planning/tasks/ts:sse"), {
        token: daemon,
        body: { id: "ts:sse", title: "Tâche SSE", state: "todo", due: "soft", dueTone: "soft", meta: "" },
      });
      expectStatus(written, 200, "PUT task SSE");
      const event = await readEvent(stream, (data) => data.type === "planning-updated", 5_000);
      expectEqual(event.type, "planning-updated", "type de l'événement");
      expectEqual(event.account_id, "", "account_id");
      expectEqual((event.new_mails ?? []).length, 0, "new_mails");
      return "planning-updated reçu";
    } finally {
      await stream.cancel();
    }
  });

  // --- Phase 4c : routes IA, sans modèle configuré (repli) ---

  await check("IA : le résumé sans modèle vient du repli, jamais du LLM", async () => {
    const requested = await request("POST", at("/api/ai/summary"), { token: daemon, body: {} });
    expectStatus(requested, 200, "POST summary");
    expectTrue(
      ["fallback", "decision"].includes(requested.json?.source),
      `source ${JSON.stringify(requested.json?.source)}`,
    );
    expectEqual(requested.json?.mailCount, 0, "mailCount sans compte");
    expectEqual(JSON.stringify(requested.json?.mailIds), "[]", "mailIds");
    expectTrue(typeof requested.json?.headline === "string", "headline absent");

    const read = await request("GET", at("/api/ai/summary"), { token: daemon });
    expectStatus(read, 200, "GET summary");
    expectEqual(read.json?.source, requested.json?.source, "même source relue");
    expectEqual(read.json?.period?.id, requested.json?.period?.id, "même période");
    expectEqual(read.json?.mailCount, 0, "mailCount relu");
    return `source ${requested.json?.source}, période ${requested.json?.period?.id}`;
  });

  await check("IA : les compteurs d'usage partent de zéro sans modèle", async () => {
    const result = await request("GET", at("/api/ai/stats"), { token: daemon });
    expectStatus(result, 200, "ai/stats");
    expectEqual(typeof result.json?.prompt, "number", "prompt");
    expectEqual(typeof result.json?.completion, "number", "completion");
    expectEqual(result.json?.prompt, 0, "aucun prompt sans modèle");
    expectEqual(result.json?.completion, 0, "aucune complétion sans modèle");
    expectEqual(result.json?.since_restart, true, "since_restart");
    return `${result.json?.prompt} / ${result.json?.completion}`;
  });

  await check("IA : le résumé régénéré publie summary-updated", async () => {
    const stream = await openStream(at("/api/events"), daemon);
    expectStatus(stream, 200, "events");
    try {
      const requested = await request("POST", at("/api/ai/summary"), { token: daemon, body: {} });
      expectStatus(requested, 200, "POST summary");
      const event = await readEvent(stream, (data) => data.type === "summary-updated", 5_000);
      expectEqual(event.type, "summary-updated", "type de l'événement");
      return "summary-updated reçu";
    } finally {
      await stream.cancel();
    }
  });

  await check("IA : choix de nettoyage écrits, relus puis supprimés", async () => {
    const review = { mailKey: "perso:INBOX:9", messageId: "<9@example.com>", action: "trashed" };
    const written = await request("POST", at("/api/ai/cleanup/reviews"), {
      token: daemon,
      body: review,
    });
    expectStatus(written, 200, "POST cleanup/reviews");
    expectEqual(written.json?.action, "trashed", "action");
    expectEqual(written.json?.mailKey, review.mailKey, "mailKey");

    const listed = await request("GET", at("/api/ai/cleanup/reviews"), { token: daemon });
    expectStatus(listed, 200, "GET cleanup/reviews");
    expectTrue(Array.isArray(listed.json), "liste absente");
    const found = listed.json.find((entry) => entry.mailKey === review.mailKey);
    expectTrue(found !== undefined, "le choix écrit manque dans la liste");
    expectEqual(found.messageId, review.messageId, "messageId relu");

    const refused = await request("POST", at("/api/ai/cleanup/reviews"), {
      token: daemon,
      body: { mailKey: review.mailKey, action: "supprime" },
    });
    expectStatus(refused, 400, "action inconnue");
    expectEqual(refused.json?.kind, "config", "kind");

    const deleted = await request(
      "DELETE",
      at(`/api/ai/cleanup/reviews?mailKey=${encodeURIComponent(review.mailKey)}`),
      { token: daemon },
    );
    expectStatus(deleted, 204, "DELETE cleanup/reviews");
    expectEqual(deleted.raw, "", "corps du 204");
    const again = await request(
      "DELETE",
      at(`/api/ai/cleanup/reviews?mailKey=${encodeURIComponent(review.mailKey)}`),
      { token: daemon },
    );
    expectStatus(again, 404, "DELETE d'un choix inconnu");
    expectEqual(again.json?.kind, "config", "kind");
    return "écrit, relu, supprimé";
  });

  await check("IA : expéditeurs protégés posés puis relus", async () => {
    const sender = "Banque@Example.com";
    const written = await request("PUT", at("/api/ai/cleanup/protected-senders"), {
      token: daemon,
      body: { sender, protected: true },
    });
    expectStatus(written, 200, "PUT protected-senders");
    expectEqual(written.json?.sender, sender.toLowerCase(), "adresse normalisée");
    expectEqual(written.json?.protected, true, "protected");

    const listed = await request("GET", at("/api/ai/cleanup/protected-senders"), { token: daemon });
    expectStatus(listed, 200, "GET protected-senders");
    expectEqual(JSON.stringify(listed.json), JSON.stringify([sender.toLowerCase()]), "liste");

    const refused = await request("PUT", at("/api/ai/cleanup/protected-senders"), {
      token: daemon,
      body: { sender: "   ", protected: true },
    });
    expectStatus(refused, 400, "PUT sans adresse");
    expectEqual(refused.json?.kind, "config", "kind");

    await request("PUT", at("/api/ai/cleanup/protected-senders"), {
      token: daemon,
      body: { sender, protected: false },
    });
    const afterClear = await request("GET", at("/api/ai/cleanup/protected-senders"), {
      token: daemon,
    });
    expectEqual(JSON.stringify(afterClear.json), "[]", "liste après déprotection");
    return "posé puis déprotégé";
  });

  await check("IA : la description d'un mail inconnu est refusée, sans modèle", async () => {
    // Aucun compte ni mail dans ce répertoire jetable : la route s'arrête au mail
    // avant le modèle, et c'est cette borne qu'un serveur réel montre. Le repli
    // `{ phrase: null }` (aucun modèle configuré) se vérifie sur un `mail.db`
    // peuplé, dans les tests Rust.
    const unknown = await request("POST", at("/api/ai/description"), {
      token: daemon,
      body: { account: "perso", folder: "INBOX", uid: 1 },
    });
    expectStatus(unknown, 404, "description d'un mail inconnu");
    expectEqual(unknown.json?.kind, "config", "kind");
    return unknown.json?.error;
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
