// Recette du pilote contre une image locale Umbra 0.10.0, sans réseau ni données persistantes.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

const image = process.env.UMBRA_TEST_IMAGE;
if (!image || image.startsWith("-")) throw new Error("Indiquez l’image Docker locale dans UMBRA_TEST_IMAGE.");
const name = `lavande-umbra-${randomUUID()}`;
const token = randomBytes(32).toString("hex");
const digest = createHash("sha256").update(token).digest("hex");
const tests = ["test", "--locked", "-p", "lavande-mail-api", "--lib", "disposable_umbra_round_trip"];
execFileSync("cargo", [...tests, "--no-run"], { stdio: "inherit" });

// La CLI crée l’utilisateur mais pas de jeton. Seule l’empreinte entre dans SQLite.
const seed = `set -eu
export UMBRA_SECRET=$(head -c 32 /dev/urandom | base64)
umbra init-db
umbra create-user --username pilote --email pilote@example.org
sqlite3 -bail /data/umbra.db <<'SQL'
INSERT INTO personal_access_tokens(id, user_id, name, token_hash, created_at, updated_at)
SELECT '${randomUUID()}', id, 'test', '${digest}', datetime('now'), datetime('now') FROM users;
WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n < 28)
INSERT INTO aliases(id, user_id, local_part, domain, email, active, created_at, updated_at)
SELECT lower(hex(randomblob(16))), id, 'alias'||n, 'example.test', 'alias'||n||'@example.test',
       1, datetime('now', '-'||n||' seconds'), datetime('now') FROM users CROSS JOIN numbers;
SQL
exec umbra serve`;

// Ne publier aucun port Docker : ce relais éphémère ne dessert que le serveur du test.
const bridge = createServer((socket) => {
  const relay = spawn("docker", ["exec", "-i", name, "nc", "127.0.0.1", "8080"], { stdio: ["pipe", "pipe", "inherit"] });
  socket.pipe(relay.stdin);
  relay.stdout.pipe(socket);
  relay.stdin.on("error", () => socket.destroy());
  socket.on("error", () => socket.destroy());
  socket.on("close", () => relay.kill());
});

async function ready(service) {
  const lines = createInterface({ input: service.stdout });
  const deadline = setTimeout(() => lines.close(), 20_000);
  try {
    for await (const line of lines) {
      if (line.includes("Umbra server listening")) return;
    }
    throw new Error("Démarrage d’Umbra impossible dans le délai imparti.");
  } finally {
    clearTimeout(deadline);
    service.stdout.resume();
  }
}

const service = spawn("docker", [
  "run", "--rm", "--pull=never", "--network=none", "--name", name, "--user", "umbra",
  "--tmpfs", "/data:rw,mode=700,uid=1000,gid=1000", "-e", "UMBRA_DOMAIN=example.test",
  "-e", "UMBRA_APP_URL=http://127.0.0.1:8080", "--entrypoint", "/bin/sh", image, "-c", seed,
], { stdio: ["ignore", "pipe", "inherit"] });
try {
  await ready(service);
  bridge.listen(0, "127.0.0.1");
  await once(bridge, "listening");
  const run = spawn("cargo", [...tests, "--", "--ignored"], {
    stdio: "inherit",
    env: {
      ...process.env,
      LAVANDE_TEST_UMBRA_URL: `http://127.0.0.1:${bridge.address().port}`,
      LAVANDE_TEST_UMBRA_TOKEN: token,
    },
  });
  const [code] = await once(run, "exit");
  if (code !== 0) throw new Error("Échec de la recette Umbra.");
} finally {
  bridge.close();
  if (service.exitCode === null) execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}
