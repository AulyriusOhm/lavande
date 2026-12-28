import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repo = process.cwd();
const generator = path.join(repo, "scripts", "patch-android.mjs");
let root = "";
let kotlinDir = "";

const read = (name: string) => readFileSync(path.join(kotlinDir, name), "utf8");

function runGenerator() {
  const result = spawnSync(process.execPath, [generator], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`generator failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "lavande-android-"));
  const main = path.join(root, "src-tauri", "gen", "android", "app", "src", "main");
  const source = path.join(main, "java", "mail", "lavande", "app");
  mkdirSync(source, { recursive: true });
  mkdirSync(path.join(main, "res", "values"), { recursive: true });
  mkdirSync(path.join(main, "res", "mipmap-mdpi"));
  writeFileSync(path.join(main, "res", "mipmap-mdpi", "ic_launcher_foreground.png"), "Tauri");
  writeFileSync(
    path.join(source, "MainActivity.kt"),
    `package mail.lavande.app\n\nimport android.os.Bundle\n\nclass MainActivity : TauriActivity() {\n}\n`,
  );
  writeFileSync(
    path.join(main, "res", "values", "colors.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n`,
  );
  writeFileSync(
    path.join(main, "AndroidManifest.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="Lavande">\n        <activity android:name=".MainActivity" />\n    </application>\n</manifest>\n`,
  );
  kotlinDir = source;
  runGenerator();
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("glue Android des notifications (générateur sur un projet temporaire)", () => {
  it("est idempotent au second passage", () => {
    const first = runGenerator();
    const second = runGenerator();
    expect(first.trim().length).toBeGreaterThan(0);
    expect(second).toContain("aucune modification nécessaire");
  });

  it("remplace les icônes Tauri et installe toutes les variantes Lavande claires et sombres", () => {
    const icons = path.join(repo, "src-tauri", "icons", "android");
    const res = path.join(root, "src-tauri", "gen", "android", "app", "src", "main", "res");
    const files = readdirSync(icons, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".png"),
    );
    expect(files).toHaveLength(30);
    for (const file of files) {
      const expected = readFileSync(path.join(icons, file));
      expect(readFileSync(path.join(res, file)).equals(expected), file).toBe(true);
    }
  });

  it("fournit deux aperçus anonymes et une image de repli aux lanceurs Android", () => {
    const main = path.join(root, "src-tauri/gen/android/app/src/main");
    const res = (name: string) => readFileSync(path.join(main, "res", name), "utf8");
    const manifest = readFileSync(path.join(main, "AndroidManifest.xml"), "utf8");
    for (const [kind, widget, example] of [
      ["mail", "lavande_widget", "Camille Roy"],
      ["agenda", "lavande_agenda_widget", "Point équipe"],
    ]) {
      const info = res(`xml/${widget}_info.xml`);
      const preview = `lavande_${kind}_preview`;
      expect(info).toContain(`android:previewLayout="@layout/${preview}"`);
      expect(info).toContain(`android:previewImage="@drawable/${preview}"`);
      expect(manifest).toContain(`android:label="@string/lavande_${kind}_label"`);
      expect(res(`layout/${preview}.xml`)).toContain(example);
      expect(res(`layout/${widget}.xml`)).not.toContain(example);
      expect(res(`layout/lavande_${kind}_wide.xml`)).toContain("@+id/row2");
      const png = readFileSync(path.join(main, "res/drawable-nodpi", `${preview}.png`));
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    }
    for (const variant of ["values-v31", "values-night-v31"]) {
      expect(res(`${variant}/lavande_widget_colors.xml`)).toContain("@android:color/system_accent1_");
    }
  });

  it("réserve la grande date aux jours libres et une date distincte à chaque rendez-vous du lendemain", () => {
    const layout = (name: string) => readFileSync(
      path.join(root, "src-tauri/gen/android/app/src/main/res/layout", `lavande_agenda_${name}.xml`), "utf8",
    );
    for (const name of ["free", "free_wide"]) {
      const xml = layout(name);
      for (const id of ["day_number", "month", "free_footer", "title", "subtitle"]) {
        expect(xml).toContain(`@+id/${id}`);
      }
      expect(xml).not.toContain("@+id/row1");
    }
    expect(layout("free_wide")).toContain("@+id/next_date");
    expect(layout("free_wide")).toContain("@+id/create");
    expect(layout("wide")).toContain("@+id/date1");
    expect(layout("wide")).toContain("@+id/date2");
    expect(layout("widget")).toContain("@+id/unit");
  });

  it("donne à chaque mail son contentIntent avec l'identité compte + message", () => {
    const worker = read("LavandeSyncWorker.kt");
    expect(worker).not.toContain("val open = contentIntent(context)");
    expect(worker).toContain("mailContentIntent(context, mail, key.hashCode())");
    expect(worker).toContain("inboxContentIntent(context)");
    expect(worker).toContain('jsonText(mail, "message_id")');
    expect(worker).toContain('jsonText(mail, "id")');
    expect(worker).toContain('if (!mail.has(key) || mail.isNull(key)) "" else mail.optString(key, "").trim()');
    expect(worker).toContain("LavandeMailNotify.build(");
    expect(worker).toContain("LavandeMailNotify.ensureChannel(manager)");
  });

  it("authentifie les intents, valide le localisateur INBOX et ne transporte que des identifiants", () => {
    const open = read("LavandeNotificationOpen.kt");
    expect(open).toContain("EXTRA_TOKEN");
    expect(open).toContain("MessageDigest.isEqual");
    expect(open).toContain("ACTION_OPEN_MAIL");
    expect(open).toContain("ACTION_OPEN_INBOX");
    expect(open).toContain("EXTRA_FOLDER_PATH");
    expect(open).toContain("EXTRA_UID");
    expect(open).toContain("LavandeBgPrefs.muted(context).contains(account)");
    expect(open).toContain('uid > 0L && uid <= MAX_UID && folderPath.equals("INBOX", ignoreCase = true)');
    expect(open).toContain("putString(KEY_PENDING, payload.toString()).commit()");
    expect(open).not.toMatch(/putExtra\([^)]*(subject|from|body|label)/i);
    expect(open).not.toContain("subject");
    expect(open).not.toContain("body");
    expect(open).not.toContain("from");
    const builder = read("LavandeMailNotify.kt");
    expect(builder).toContain("object LavandeMailNotify");
    expect(builder).toContain("fun jsonText(json: JSONObject, key: String)");
    expect(builder).toContain("if (!json.has(key) || json.isNull(key))");
    expect(builder).toContain("fun notifyMail(");
    expect(builder).toContain("fun build(");
  });

  it("capture une seule fois, survit jusqu'à consommation et expose les commandes du plugin", () => {
    const main = read("MainActivity.kt");
    expect(main).toContain("override fun onCreate");
    expect(main).toContain("savedInstanceState == null");
    expect(main).toContain("LavandeNotificationOpen.capture(applicationContext, intent)");
    expect(main).toContain("intent.action = null");
    expect(main).toContain("override fun onNewIntent(intent: Intent)");
    expect(main).toContain("lavande:open-target");
    expect(main).toContain("lavande:app-resume");
    const plugin = read("BackgroundSyncPlugin.kt");
    expect(plugin).toContain("fun consumePendingOpen(invoke: Invoke)");
    expect(plugin).toContain("LavandeNotificationOpen.consume(activity)");
    expect(plugin).toContain('result.put("folderPath", pending.optString("folderPath"))');
    expect(plugin).toContain("fun notifyMail(invoke: Invoke)");
    expect(plugin).toContain("LavandeMailNotify.notifyMail(");
    expect(plugin).toContain("class NotifyMailArgs");
    const build = readFileSync(path.join(repo, "src-tauri", "build.rs"), "utf8");
    expect(build).toContain('"notify_mail"');
    const lib = readFileSync(path.join(repo, "src-tauri", "src", "lib.rs"), "utf8");
    expect(lib).toContain("pub async fn notify_mail");
    expect(lib).toContain('"notifyMail"');
    expect(lib).toContain("android_commands::notify_mail");
  });
});
