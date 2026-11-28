#!/usr/bin/env node
/**
 * Phase 1 client–serveur : `lavande-server` (headless) derrière l'interface
 * React habituelle, sans modifier le front.
 *
 * Le front navigateur appelle `${BASE_URL}api`, proxifié par Vite : il suffit
 * de pointer le proxy (`MAIL_API`) sur le serveur headless et de lui donner le
 * répertoire de données dont le proxy lit le jeton Bearer qu'il injecte. Aucune
 * ligne de `src/` ne change, et l'authentification reste le jeton provisoire de
 * la Phase 1 (l'OIDC arrive en Phase 2).
 *
 *   npm run dev:server                 # seed des données classiques + serveur + Vite
 *   npm run dev:server -- --fresh      # serveur vierge, données classiques ignorées
 *   npm run dev:server -- --port 1430  # Vite sur 1430 (1420 est souvent pris)
 *   npm run dev:server -- --no-vite    # l'API seule, pour la tester au curl
 *   npm run dev:server -- --remote https://lavande.int.lanro.eu --port 1430
 *                                      # serveur déjà déployé : Vite seul ici, ni
 *                                      # build ni spawn ; le jeton du serveur
 *                                      # distant est lu dans ~/.local/share/lavande-remote
 *                                      # (ou LAVANDE_MAIL_DATA_DIR s'il est défini)
 */

import { spawn, spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(import.meta.dirname, "..");

// Port par défaut de `vite.config.ts` : `strictPort` s'applique, donc un port
// déjà pris est une erreur explicite à traduire en message clair.
const DEFAULT_VITE_PORT = 1420;
const HEALTH_TIMEOUT_MS = 500;
const SERVER_READY_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 200;
const EXIT_GRACE_MS = 5_000;

// Ces deux valeurs miroitent la configuration du démon local, seules références
// pour savoir s'il tourne et où il range ses données.
const CLASSIC_BIND = "127.0.0.1:8790";
const CLASSIC_PID_FILE = path.join(os.homedir(), ".cache/lavande/mail-service.pid");

// Fichiers d'état du démon local, copiés tels quels : le serveur headless lit
// exactement les mêmes. `daemon-token` est volontairement absent — le serveur
// crée le sien, et deux serveurs ne doivent pas partager un jeton.
const SEED_FILES = [
  "mail.db",
  "mail.db-wal",
  "mail.db-shm",
  "accounts.json",
  "secrets.enc",
  "secrets.key",
  "calendars.json",
  "decision.json",
];

const PRIVATE_FILES = ["secrets.key", "secrets.enc"];

class ExecError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function abort(message, code = 1) {
  throw new ExecError(message, code);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Miroir de `env_value` du Rust : une variable vide vaut absente. */
function envValue(name) {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function resolveServerDir() {
  return (
    envValue("LAVANDE_SERVER_DATA_DIR") ??
    (envValue("XDG_DATA_HOME")
      ? path.join(envValue("XDG_DATA_HOME"), "lavande-server")
      : path.join(os.homedir(), ".local/share/lavande-server"))
  );
}

function resolveClassicDir() {
  return (
    envValue("LAVANDE_MAIL_DATA_DIR") ??
    (envValue("XDG_DATA_HOME")
      ? path.join(envValue("XDG_DATA_HOME"), "lavande")
      : path.join(os.homedir(), ".local/share/lavande"))
  );
}

function parseArgs(argv) {
  const opts = { fresh: false, vite: true, port: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fresh") {
      opts.fresh = true;
    } else if (arg === "--no-vite") {
      opts.vite = false;
    } else if (arg === "--port" || arg.startsWith("--port=")) {
      const raw = arg === "--port" ? argv[(i += 1)] : arg.slice("--port=".length);
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        abort(`--port attend un numéro de port entre 1 et 65535 (reçu : ${raw ?? "rien"})`);
      }
      opts.port = port;
    } else if (arg === "--remote" || arg.startsWith("--remote=")) {
      const raw = arg === "--remote" ? argv[(i += 1)] : arg.slice("--remote=".length);
      if (!raw?.trim()) abort("--remote attend une URL (http://… ou https://…)");
      if (!/^https?:\/\//i.test(raw.trim())) {
        abort(`--remote attend une URL http:// ou https:// (reçu : ${raw})`);
      }
      // Sans la barre finale : les URLs sont concaténées avec « /api/… ».
      opts.remote = raw.trim().replace(/\/+$/, "");
    } else {
      abort(`option inconnue « ${arg} » (attendu : --fresh, --no-vite, --port N, --remote URL)`);
    }
  }
  // Le serveur distant a ses propres données : un seed local n'aurait aucun sens.
  if (opts.remote && opts.fresh) {
    abort("--remote est incompatible avec --fresh : le serveur distant a déjà ses données");
  }
  return opts;
}

async function healthStatus(baseUrl) {
  try {
    const response = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return response.status;
  } catch {
    return null;
  }
}

/**
 * Le démon local écrit son pid dans ~/.cache/lavande : un pid mort y traîne
 * après un arrêt brutal, donc on sonde le processus (signal 0, aucun effet).
 */
function classicDaemonPid() {
  let pid;
  try {
    pid = Number(readFileSync(CLASSIC_PID_FILE, "utf8").trim());
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    return error.code === "EPERM" ? pid : null;
  }
}

/**
 * Copier `mail.db` et les secrets d'un démon qui tourne produirait une base
 * incohérente (WAL non fusionné) : on refuse, en proposant --fresh.
 */
async function ensureClassicDaemonStopped() {
  const pid = classicDaemonPid();
  const health = await healthStatus(`http://${CLASSIC_BIND}`);
  if (pid !== null || health !== null) {
    abort(
      "le démon local tourne : arrête-le (scripts/mail-service.sh stop) avant de copier ses données, " +
        "ou relance avec --fresh",
    );
  }
}

async function seed(serverDir, classicDir, fresh) {
  if (fresh) {
    console.log(`--fresh : « ${classicDir} » n'est pas copié dans « ${serverDir} »`);
    return;
  }
  if (existsSync(path.join(serverDir, "accounts.json"))) {
    console.log(`données déjà présentes dans « ${serverDir} » : seed ignoré`);
    return;
  }
  if (!existsSync(path.join(classicDir, "accounts.json"))) {
    console.log(`serveur vierge : ajoute un compte dans l'interface (aucun accounts.json dans « ${classicDir} »)`);
    return;
  }
  if (path.resolve(serverDir) === path.resolve(classicDir)) {
    abort(
      "LAVANDE_SERVER_DATA_DIR désigne le répertoire de données du démon local : " +
        "le serveur headless doit avoir le sien (retire la variable ou pointe ailleurs)",
    );
  }

  await ensureClassicDaemonStopped();
  mkdirSync(serverDir, { recursive: true });

  // Noms de fichiers seulement : jamais le contenu (comptes, secrets).
  const copied = [];
  for (const name of SEED_FILES) {
    if (!existsSync(path.join(classicDir, name))) continue;
    copyFileSync(path.join(classicDir, name), path.join(serverDir, name));
    copied.push(name);
  }
  for (const name of PRIVATE_FILES) {
    const target = path.join(serverDir, name);
    if (existsSync(target)) chmodSync(target, 0o600);
  }
  console.log(`données copiées de « ${classicDir} » vers « ${serverDir} » : ${copied.join(", ")}`);
}

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function binaryPath() {
  const targetDir = envValue("CARGO_TARGET_DIR") ?? path.join(ROOT, "target");
  return path.join(path.resolve(ROOT, targetDir), "debug", "lavande-server");
}

function build() {
  const env = { ...process.env };
  // Cette machine passe par le wrapper zig local, exactement comme
  // scripts/mail-service.sh. Le `PATH` compte autant que `CC` : `zig cc`
  // compile avec UBSan, donc l'édition de liens doit repasser par lui (rustc
  // appelle `cc`), sinon les objets C de sqlite3/ring restent non résolus.
  const wrapper = path.join(os.homedir(), ".local/opt/lavande-cc");
  if (isExecutable(path.join(wrapper, "cc"))) {
    env.CC = path.join(wrapper, "cc");
    env.PATH = `${wrapper}:${env.PATH ?? ""}`;
  }
  if (isExecutable(path.join(wrapper, "c++"))) env.CXX = path.join(wrapper, "c++");

  console.log("build : cargo build -p lavande-server");
  const result = spawnSync("cargo", ["build", "-p", "lavande-server"], {
    cwd: ROOT,
    stdio: "inherit",
    env,
  });
  if (result.error) abort(`cargo n'a pas pu être lancé : ${result.error.message}`);
  if (result.status !== 0) {
    abort(`cargo build -p lavande-server a échoué (${result.signal ?? `code ${result.status}`})`);
  }
}

function spawnServer(binary, serverDir, bind) {
  return spawn(binary, [], {
    env: { ...process.env, LAVANDE_SERVER_DATA_DIR: serverDir, LAVANDE_SERVER_BIND: bind },
    stdio: "inherit",
  });
}

async function waitForHealth(state, apiUrl) {
  const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const exit = state.server.exitCode ?? state.server.signalCode;
    if (exit !== null) abort(`lavande-server s'est arrêté avant de répondre (${exit})`);
    if ((await healthStatus(apiUrl)) === 200) return;
    await sleep(HEALTH_POLL_MS);
  }
  abort(`lavande-server n'a pas répondu sur ${apiUrl}/api/health après ${SERVER_READY_TIMEOUT_MS / 1000} s`);
}

/** Une sonde qui écoute n'est pas un test de disponibilité : elle rend le port. */
function probePort(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false);
      else reject(new Error(`sonde du port ${port} impossible : ${error.message}`));
    });
    // Même interface que Vite (`--host 0.0.0.0`), pour voir les mêmes conflits.
    probe.listen(port, "0.0.0.0", () => probe.close(() => resolve(true)));
  });
}

function spawnVite(port, apiUrl, serverDir, forcedPort) {
  const vite = path.join(ROOT, "node_modules/.bin/vite");
  if (!existsSync(vite)) abort("node_modules/.bin/vite introuvable : lance `npm install`");

  const args = ["--host", "0.0.0.0"];
  if (forcedPort) args.push("--port", String(port));
  // Le proxy Vite lit donc le jeton DU SERVEUR headless, jamais celui du démon
  // local : c'est tout le mécanisme, sans changement du front.
  return spawn(vite, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      MAIL_API: apiUrl,
      LAVANDE_MAIL_DATA_DIR: serverDir,
      // node_modules/.vite peut appartenir à root (build conteneur) : Vite ne
      // saurait le purger quand la config change, on lui donne un cache séparé.
      VITE_CACHE_DIR: path.join(ROOT, "node_modules/.vite-dev-server"),
    },
  });
}

function waitExit(child, timeoutMs) {
  if (child === null || child.exitCode !== null || child.signalCode !== null) return Promise.resolve("exited");
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve("exited");
    });
  });
}

const state = { server: null, vite: null, stopping: false };

async function shutdown(code) {
  if (state.stopping) return;
  state.stopping = true;
  const children = [state.vite, state.server].filter((child) => child !== null);
  for (const child of children) child.kill("SIGTERM");
  const exits = await Promise.all(children.map((child) => waitExit(child, EXIT_GRACE_MS)));
  children.forEach((child, index) => {
    if (exits[index] === "timeout") child.kill("SIGKILL");
  });
  process.exit(code);
}

/** Un enfant qui meurt tout seul emporte l'autre : plus rien ne sert à rien. */
function trackChild(label, child) {
  child.on("exit", (code, signal) => {
    if (state.stopping) return;
    console.error(`dev:server — ${label} s'est arrêté (${code === null ? signal : code})`);
    void shutdown(code ?? 1);
  });
}

async function run(opts) {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      console.log(`\n${signal} : arrêt des processus`);
      void shutdown(0);
    });
  }

  if (opts.remote) return runRemote(opts);

  const serverDir = resolveServerDir();
  const classicDir = resolveClassicDir();
  const bind = envValue("LAVANDE_SERVER_BIND") ?? "127.0.0.1:8795";
  const apiUrl = `http://${bind}`;
  const vitePort = opts.port ?? DEFAULT_VITE_PORT;

  await seed(serverDir, classicDir, opts.fresh);
  build();

  // Pas de réutilisation silencieuse : un serveur déjà là a ses propres données.
  if ((await healthStatus(apiUrl)) !== null) {
    abort(`un serveur écoute déjà sur ${bind} : arrête-le ou change LAVANDE_SERVER_BIND`);
  }

  const binary = binaryPath();
  if (!existsSync(binary)) abort(`binaire absent après le build : ${binary}`);

  state.server = spawnServer(binary, serverDir, bind);
  trackChild("lavande-server", state.server);
  await waitForHealth(state, apiUrl);

  if (opts.vite) {
    // On ne libère jamais le port soi-même : il peut appartenir à un autre
    // service (c'est le cas de 1420 sur cette machine).
    if (!(await probePort(vitePort))) {
      abort(`le port ${vitePort} est occupé (Vite ou un autre service) : relance avec --port <autre>`);
    }
    state.vite = spawnVite(vitePort, apiUrl, serverDir, opts.port !== null);
    trackChild("vite", state.vite);
  }

  console.log(
    `\nLavande client–serveur (Phase 1) — ${
      opts.vite ? `interface http://localhost:${vitePort}` : "interface désactivée (--no-vite)"
    } · API ${apiUrl} · données : ${serverDir}\n`,
  );
}

/**
 * Mode distant : le serveur headless tourne déjà (CT 150), rien à builder ni à
 * lancer ici. Seul Vite démarre, avec `MAIL_API` sur l'URL publique ; le proxy
 * y ajoute le jeton du serveur distant, lu dans le répertoire de données
 * classique — le navigateur ne porte donc jamais de secret.
 */
async function runRemote(opts) {
  // Le jeton distant vit par défaut dans lavande-remote (copie du daemon-token
  // du CT, distincte du démon local) ; LAVANDE_MAIL_DATA_DIR explicite prime.
  const dedicated = path.join(os.homedir(), ".local/share/lavande-remote");
  const tokenDir =
    envValue("LAVANDE_MAIL_DATA_DIR") ??
    (existsSync(path.join(dedicated, "daemon-token")) ? dedicated : resolveClassicDir());
  const apiUrl = opts.remote;
  const vitePort = opts.port ?? DEFAULT_VITE_PORT;

  // Rien à lancer en ignorant Vite : mieux vaut le dire que sortir en silence.
  if (!opts.vite) abort("--no-vite n'a rien à lancer avec --remote : retire l'un des deux");

  const tokenFile = path.join(tokenDir, "daemon-token");
  if (!existsSync(tokenFile)) {
    abort(
      `daemon-token absent de « ${tokenDir} » : sans lui le proxy ne peut pas ` +
        `s'authentifier auprès de ${apiUrl}. Copie celui du serveur distant dans ${tokenFile} ` +
        "(ex. Nihyl sftp_download /var/lib/lavande-server/daemon-token, puis 0600). Voir " +
        "deploy/lavande-server/README.md",
    );
  }

  if (!(await probePort(vitePort))) {
    abort(`le port ${vitePort} est occupé (Vite ou un autre service) : relance avec --port <autre>`);
  }
  state.vite = spawnVite(vitePort, apiUrl, tokenDir, opts.port !== null);
  trackChild("vite", state.vite);

  console.log(
    `\nLavande client–serveur (Phase 1) — interface http://localhost:${vitePort} · ` +
      `serveur distant ${apiUrl} · jeton : ${tokenDir}\n`,
  );
}

// parseArgs abandonne aussi : passé dans une promesse pour que ces messages
// sortent comme les autres, sans trace de pile.
void Promise.resolve()
  .then(() => run(parseArgs(process.argv.slice(2))))
  .catch((error) => {
    console.error(`dev:server — ${error instanceof ExecError ? error.message : (error.stack ?? error)}`);
    void shutdown(error.code ?? 1);
  });
