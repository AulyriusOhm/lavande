import { describe, expect, it } from "vitest";
import {
  activeMergedFolder,
  asMergedFolders,
  DEFAULT_MERGED_FOLDER_LABEL,
  normalizeMergedFolder,
} from "@/lib/prefs";
import { folderTargets, type FolderRecord } from "@/lib/mail-backend";
import { threadsInFolder } from "@/lib/threads";
import type { Mail } from "@/lib/mail";

function makeMail(overrides: Partial<Mail>): Mail {
  return {
    id: "m1",
    account: "zimbra",
    folder: "inbox",
    folderName: "Réception",
    name: "Alice",
    email: "alice@example.com",
    subject: "Sujet",
    preview: "Extrait",
    body: ["Bonjour"],
    time: "10:00",
    timestamp: 1000,
    unread: true,
    starred: false,
    pgp: "none",
    tone: 0,
    ...overrides,
  };
}

describe("mergedFolders prefs & helpers", () => {
  it("normalizes label, deduplicates folders and validates enabled state", () => {
    expect(
      normalizeMergedFolder({
        enabled: true,
        label: "  ",
        folders: ["INBOX", "Informatique", "INBOX", ""],
      }),
    ).toEqual({
      enabled: true,
      label: DEFAULT_MERGED_FOLDER_LABEL,
      folders: ["INBOX", "Informatique"],
    });

    const parsed = asMergedFolders({
      zimbra: { enabled: true, label: "Tous", folders: ["INBOX", "Informatique"] },
      perso: { enabled: false, label: "Tous", folders: ["INBOX"] },
    });
    expect(activeMergedFolder(parsed, "zimbra")).toEqual({
      enabled: true,
      label: "Tous",
      folders: ["INBOX", "Informatique"],
    });
    expect(activeMergedFolder(parsed, "perso")).toBeNull();
  });

  it("resolves folderTargets for a merged virtual folder", () => {
    const records: FolderRecord[] = [
      { accountId: "zimbra", path: "INBOX", name: "Réception", role: "inbox" },
      { accountId: "zimbra", path: "Informatique", name: "Informatique", role: "other" },
      { accountId: "zimbra", path: "Sent", name: "Envoyés", role: "sent" },
    ];
    const merged = {
      zimbra: { enabled: true, folders: ["INBOX", "Informatique", "Inexistant"] },
    };
    expect(folderTargets(records, ["zimbra"], "merged", undefined, merged)).toEqual([
      { accountId: "zimbra", path: "INBOX" },
      { accountId: "zimbra", path: "Informatique" },
    ]);
    expect(folderTargets(records, ["zimbra"], "merged", undefined, {})).toEqual([]);
  });

  it("threadsInFolder merges inbox and custom folder threads sorted by latest activity", () => {
    const mails: Mail[] = [
      makeMail({ id: "m-inbox", folder: "inbox", folderName: "Réception", timestamp: 1000 }),
      makeMail({ id: "m-info", folder: "other", folderName: "Informatique", timestamp: 2000 }),
    ];
    const threads = threadsInFolder(mails, "merged", "zimbra");
    expect(threads.map((t) => t.primary.id)).toEqual(["m-info", "m-inbox"]);
  });
});
