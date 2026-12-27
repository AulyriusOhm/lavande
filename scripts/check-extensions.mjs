import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sdk = resolve(process.env.LAVANDE_EXT_DIR ?? "../lavande-ext");
const { validerManifeste } = await import(pathToFileURL(join(sdk, "scripts/format.mjs")));
const pinned = "AzQHpVbAqUKq17yBS6CACyEjwz7vMBzoC3oWuckUGbc=";
const versions = { majuscules: "1.0.0", remerciement: "1.0.0", rspamd: "1.0.0", umbra: "1.1.0" };
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const payload = (raw) => JSON.parse(Buffer.from(JSON.parse(raw).payload, "base64").toString());
const corpus = read("docs/sdk-v2.json");
for (const patch of corpus.accepted) validerManifeste({ ...corpus.base, ...patch });
for (const patch of corpus.rejected) {
  assert.throws(() => validerManifeste({ ...corpus.base, ...patch }), JSON.stringify(patch));
}

const bundle = read("crates/mail-api/src/extensions/store/official.json");
assert.equal(bundle.publicKey, pinned);
assert.deepEqual(Object.keys(bundle.packages).sort(), Object.keys(versions));
const dir = mkdtempSync(join(tmpdir(), "lavande-sdk-"));
function cli(...args) {
  return execFileSync(process.execPath, [join(sdk, "scripts/sdk.mjs"), ...args], {
    cwd: dir, encoding: "utf8", env: {},
  }).trim();
}
try {
  mkdirSync(join(dir, "official/packages"), { recursive: true });
  writeFileSync(join(dir, "official/lavande-store.json"), bundle.index);
  for (const [id, version] of Object.entries(versions)) {
    writeFileSync(join(dir, `official/packages/${id}-${version}.lavande-ext`), bundle.packages[id]);
  }
  cli("snapshot", "official", "--public-key", pinned, "--out", "official.json");
  assert.deepEqual(read(join(dir, "official.json")), bundle);

  const key = cli("keygen", "--key", "test.pem");
  cli("build", "--src", join(sdk, "extensions"), "--key", "test.pem", "--public-key", key);
  cli("verify", "dist", "--public-key", key);
  cli("snapshot", "dist", "--public-key", key);
  const rebuilt = read(join(dir, "snapshot.json"));
  assert.equal(rebuilt.publicKey, key);
  assert.deepEqual(Object.keys(rebuilt.packages).sort(), Object.keys(versions));
  assert.equal(payload(rebuilt.index).name, payload(bundle.index).name);
  for (const id of Object.keys(versions)) {
    assert.deepEqual(payload(rebuilt.packages[id]), payload(bundle.packages[id]), id);
  }
  console.log(`SDK 2 : ${corpus.accepted.length + corpus.rejected.length} cas, catalogue signé et quatre exemples conformes.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
