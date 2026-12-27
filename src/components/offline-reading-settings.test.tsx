import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OfflineReadingSettings } from "@/components/offline-reading-settings";
import { hydrateBodies, offlineBodiesEnabled, rememberBodies } from "@/lib/offline-cache";
import type { Mail } from "@/lib/mail";

const mail: Mail = {
  id: "alpha:INBOX:1", account: "alpha", folder: "inbox", name: "Camille", email: "camille@test.fr",
  source: { accountId: "alpha", folderPath: "INBOX", uid: 1, uidValidity: 3 },
  subject: "Réunion", preview: "Bonjour", time: "10:00", unread: true, starred: false,
  pgp: "none", tone: 0, body: ["Notes privées"], bodyFetched: true,
};
const preview = { ...mail, body: [], bodyFetched: false };

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
});

it("exige un accord local et efface les corps à la désactivation, même après réactivation", () => {
  rememberBodies([mail]);
  const view = render(<OfflineReadingSettings />);
  const toggle = () => fireEvent.click(screen.getByRole("switch", { name: /Lire les mails hors ligne/ }));
  expect(offlineBodiesEnabled()).toBe(false);
  toggle();
  expect(hydrateBodies([preview])[0].body).toEqual([]);
  rememberBodies([mail]);
  view.unmount();
  render(<OfflineReadingSettings />);
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  expect(hydrateBodies([preview])[0].body).toEqual(mail.body);
  toggle();
  toggle();
  expect(hydrateBodies([preview])[0].body).toEqual([]);
});

it("n’offre pas la conservation des corps dans le webmail", () => {
  vi.stubEnv("VITE_WEBMAIL", "1");
  render(<OfflineReadingSettings />);
  expect(screen.queryByRole("switch")).toBeNull();
});

it("ne confirme pas l’activation quand le stockage est saturé", () => {
  render(<OfflineReadingSettings />);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Quota"); });
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.getByRole("alert").textContent).toContain("stockage local");
  expect(offlineBodiesEnabled()).toBe(false);
});
