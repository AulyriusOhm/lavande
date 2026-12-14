import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
const sendNotificationMock = vi.hoisted(() => vi.fn());
const isPermissionGrantedMock = vi.hoisted(() => vi.fn(async () => true));
const requestPermissionMock = vi.hoisted(() => vi.fn(async () => "granted"));
const channelsMock = vi.hoisted(() => vi.fn(async () => []));
const createChannelMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/plugin-notification", () => ({
  Importance: { High: 4 },
  channels: channelsMock,
  createChannel: createChannelMock,
  isPermissionGranted: isPermissionGrantedMock,
  requestPermission: requestPermissionMock,
  sendNotification: sendNotificationMock,
}));

function setShell(android: boolean) {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
    android ? "Mozilla/5.0 (Linux; Android 15) Mobile" : "Mozilla/5.0 (X11; Linux x86_64)",
  );
}

beforeEach(() => {
  vi.resetModules();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ shown: true });
  sendNotificationMock.mockReset();
  isPermissionGrantedMock.mockReset();
  isPermissionGrantedMock.mockResolvedValue(true);
  requestPermissionMock.mockReset();
  requestPermissionMock.mockResolvedValue("granted");
  channelsMock.mockReset();
  channelsMock.mockResolvedValue([]);
  createChannelMock.mockReset();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe("notifications de nouveau mail", () => {
  it("route une cible Android par le plugin lavandebgsync avec le localisateur", async () => {
    setShell(true);
    const { notifyNewMail } = await import("@/lib/notify");

    await notifyNewMail("Marc", "Sujet", {
      kind: "mail",
      account: "alpha",
      messageId: "<m9@x>",
      folderPath: "INBOX",
      uid: 9,
    });

    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|notify_mail", {
      title: "Marc",
      body: "Sujet",
      account: "alpha",
      messageId: "<m9@x>",
      threadId: "",
      folderPath: "INBOX",
      uid: 9,
    });
    expect(sendNotificationMock).not.toHaveBeenCalled();
  });

  it("remplace un message_id absent par une chaine vide, jamais le litteral null", async () => {
    setShell(true);
    const { notifyNewMail } = await import("@/lib/notify");

    await notifyNewMail("Marc", "Sujet", {
      kind: "mail",
      account: "alpha",
      folderPath: "INBOX",
      uid: 9,
    });

    expect(invokeMock).toHaveBeenCalledWith(
      "plugin:lavandebgsync|notify_mail",
      expect.objectContaining({ messageId: "", folderPath: "INBOX", uid: 9 }),
    );
  });

  it("garde le chemin desktop sans cible native", async () => {
    setShell(false);
    const { notifyNewMail } = await import("@/lib/notify");

    await notifyNewMail("Marc", "Sujet", {
      kind: "mail",
      account: "alpha",
      messageId: "<m9@x>",
    });

    expect(invokeMock).not.toHaveBeenCalled();
    expect(sendNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Marc", body: "Sujet" }),
    );
  });

  it("garde les codes TOTP sur sendNotification même sur Android", async () => {
    setShell(true);
    const { notifyTotpCode } = await import("@/lib/notify");

    await notifyTotpCode("Banque", "123456");

    expect(invokeMock).not.toHaveBeenCalled();
    expect(sendNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Code Banque : 123456" }),
    );
  });

  it("ne notifie pas sans permission ni quand la WebView a le focus", async () => {
    setShell(true);
    isPermissionGrantedMock.mockResolvedValue(false);
    requestPermissionMock.mockResolvedValue("denied");
    const { notifyNewMail } = await import("@/lib/notify");

    await notifyNewMail("Marc", "Sujet", { kind: "mail", account: "alpha", uid: 9 });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    await notifyNewMail("Marc", "Sujet", { kind: "mail", account: "alpha", uid: 9 });

    expect(invokeMock).not.toHaveBeenCalled();
    expect(sendNotificationMock).not.toHaveBeenCalled();
  });
});
