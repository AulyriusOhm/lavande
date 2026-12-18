import { describe, expect, it, vi } from "vitest";
import { ApiError, errorText, mailApi } from "@/lib/api";

const response = (payload: unknown, status = 200): Response =>
  ({
    ok: status < 400,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }) as unknown as Response;

const noContent = (): Response => ({ ok: true, status: 204 }) as unknown as Response;

describe("mailApi · renommage de compte", () => {
  it("envoie un PATCH avec le nouveau libellé", async () => {
    const fetchMock = vi.fn(async () => response({ id: "a1", label: "Bureau" }));
    vi.stubGlobal("fetch", fetchMock);

    await mailApi.renameAccount("a 1", "Bureau");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/a%201");
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe(JSON.stringify({ label: "Bureau" }));
  });

  it("accepte une réponse 204 sans corps", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => noContent()));

    await expect(mailApi.renameAccount("a1", "Bureau")).resolves.toBeUndefined();
  });

  it("remonte l'erreur du démon", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "libellé vide", kind: "config" }, 400)),
    );

    await expect(mailApi.renameAccount("a1", "")).rejects.toThrow("libellé vide");
  });
});

describe("mailApi · mise à jour du mot de passe", () => {
  it("envoie un PATCH sur /password avec le nouveau mot de passe", async () => {
    const fetchMock = vi.fn(async () =>
      response({ id: "a1", label: "Travail", needs_reauth: false }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const summary = await mailApi.updateAccountPassword("a 1", "nouveau-secret");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/a%201/password");
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe(JSON.stringify({ password: "nouveau-secret" }));
    expect(summary.needs_reauth).toBe(false);
  });
});

describe("mailApi · choix des dossiers synchronisés", () => {
  it("envoie la sélection en PATCH sur /sync-folders", async () => {
    const fetchMock = vi.fn(async () =>
      response({ id: "a1", folders: 2, synced_folders: ["INBOX"] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const summary = await mailApi.setSyncFolders("a 1", ["INBOX"]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/a%201/sync-folders");
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe(JSON.stringify({ folders: ["INBOX"] }));
    expect(summary.synced_folders).toEqual(["INBOX"]);
  });

  it("envoie null pour revenir au choix par défaut", async () => {
    const fetchMock = vi.fn(async () => response({ id: "a1", folders: 2, synced_folders: null }));
    vi.stubGlobal("fetch", fetchMock);

    const summary = await mailApi.setSyncFolders("a1", null);

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ folders: null }));
    expect(summary.synced_folders).toBeNull();
  });

  it("accepte une liste vide : aucun dossier", async () => {
    const fetchMock = vi.fn(async () => response({ id: "a1", folders: 2, synced_folders: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const summary = await mailApi.setSyncFolders("a1", []);

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ folders: [] }));
    expect(summary.synced_folders).toEqual([]);
  });

  it("remonte un dossier inconnu refusé par le démon", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "dossier « Zzz » inconnu", kind: "config" }, 400)),
    );

    await expect(mailApi.setSyncFolders("a1", ["Zzz"])).rejects.toThrow("dossier « Zzz » inconnu");
  });
});

describe("mailApi · interrupteur PGP du compte", () => {
  it("envoie le booléen en PATCH sur /pgp", async () => {
    const fetchMock = vi.fn(async () => response({ id: "a1", folders: 2, pgp: false }));
    vi.stubGlobal("fetch", fetchMock);

    const summary = await mailApi.setAccountPgp("a 1", false);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/a%201/pgp");
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe(JSON.stringify({ enabled: false }));
    expect(summary.pgp).toBe(false);
  });

  it("remonte un compte inconnu refusé par le démon", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "compte « absent » inconnu", kind: "store" }, 404)),
    );

    await expect(mailApi.setAccountPgp("absent", true)).rejects.toThrow("compte « absent » inconnu");
  });
});

describe("mailApi · suppression d'un dossier", () => {
  it("supprime le dossier avec le chemin encodé", async () => {
    const fetchMock = vi.fn(async () => noContent());
    vi.stubGlobal("fetch", fetchMock);

    await mailApi.deleteFolder("a1", "Projets 2026");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/a1/folders/Projets%202026");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });

  it("remonte le refus du serveur", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "serveur IMAP : refusé", kind: "imap" }, 502)),
    );

    await expect(mailApi.deleteFolder("a1", "INBOX")).rejects.toThrow("serveur IMAP : refusé");
  });
});

describe("mailApi · désynchronisation d'un dossier", () => {
  it("supprime le cache local avec le chemin encodé", async () => {
    const fetchMock = vi.fn(async () => noContent());
    vi.stubGlobal("fetch", fetchMock);

    await mailApi.desyncFolder("a1", "[Gmail]/Tous les mails");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/a1/folders/%5BGmail%5D%2FTous%20les%20mails/local");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });
});

describe("mailApi · prévisualisation des dossiers", () => {
  const input = {
    id: "a1",
    label: "Perso",
    email: "prenom@domaine.fr",
    username: "prenom@domaine.fr",
    imap: { host: "imap.domaine.fr", port: 993, encryption: "tls" as const },
    smtp: { host: "smtp.domaine.fr", port: 465, encryption: "tls" as const },
    auth: { kind: "password" as const, password: "secret" },
  };

  it("poste le compte sur /accounts/preview sans rien créer", async () => {
    const fetchMock = vi.fn(async () =>
      response([
        {
          account_id: "a1",
          path: "INBOX/Travail",
          name: "Travail",
          role: "other",
          uidvalidity: 1,
          uidnext: 2,
          last_sync_at: null,
          delimiter: "/",
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const folders = await mailApi.previewFolders(input);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/preview");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(input);
    expect(folders[0].delimiter).toBe("/");
  });

  it("transmet la sélection de dossiers à la création", async () => {
    const fetchMock = vi.fn(async () => response({ id: "a1", folders: 1 }, 201));
    vi.stubGlobal("fetch", fetchMock);

    await mailApi.createAccount({ ...input, synced_folders: ["INBOX"] });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts");
    expect(JSON.parse(init.body as string).synced_folders).toEqual(["INBOX"]);
  });
});

describe("mailApi · invitations agenda", () => {
  it("lit l'invitation d'un message par son dossier et son uid", async () => {
    const fetchMock = vi.fn(async () => response({ method: "REQUEST", uid: "reunion-42" }));
    vi.stubGlobal("fetch", fetchMock);

    await mailApi.invitation("perso", "Boîte/INBOX", 7);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/perso/folders/Bo%C3%AEte%2FINBOX/messages/7/invitation");
    expect(init.method).toBe("GET");
  });

  it("accepte un message sans invitation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response(null)));

    await expect(mailApi.invitation("perso", "INBOX", 7)).resolves.toBeNull();
  });

  it("répond avec le PARTSTAT choisi", async () => {
    const fetchMock = vi.fn(async () => response({ via: "caldav", invitation: { uid: "reunion-42" } }));
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await mailApi.rsvp("perso", "INBOX", 7, "TENTATIVE");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/perso/folders/INBOX/messages/7/invitation/rsvp");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ status: "TENTATIVE" }));
    expect(outcome.via).toBe("caldav");
  });

  it("remonte le refus du démon", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "l'invitation ne liste pas « moi » parmi ses invités", kind: "calendar" }, 400)),
    );

    await expect(mailApi.rsvp("perso", "INBOX", 7, "DECLINED")).rejects.toThrow("parmi ses invités");
  });
});

describe("mailApi · carnet CardDAV", () => {
  it("synchronise le carnet du compte et lit le rapport", async () => {
    const fetchMock = vi.fn(async () => response({ count: 12, skipped: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const report = await mailApi.syncCarddav("perso");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/accounts/perso/carddav/sync");
    expect(init.method).toBe("POST");
    expect(report).toEqual({ count: 12, skipped: 1 });
  });

  it("remonte le refus du serveur de contacts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "serveur de contacts : refusé", kind: "carddav" }, 502)),
    );

    await expect(mailApi.syncCarddav("perso")).rejects.toThrow("refusé");
  });
});

describe("mailApi · appareils du serveur", () => {
  it("liste les appareils appairés", async () => {
    const devices = [
      {
        id: "dev-1",
        name: "Portable",
        kind: "pc",
        created_at: 1_760_000_000,
        last_seen_at: 1_760_000_600,
        revoked_at: null,
      },
    ];
    const fetchMock = vi.fn(async () => response({ devices }));
    vi.stubGlobal("fetch", fetchMock);

    const answer = await mailApi.serverDevices();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/server/devices");
    expect(init.method).toBe("GET");
    expect(answer.devices).toEqual(devices);
  });

  it("révoque un appareil en DELETE et accepte un 204 sans corps", async () => {
    const fetchMock = vi.fn(async () => noContent());
    vi.stubGlobal("fetch", fetchMock);

    await expect(mailApi.serverRevokeDevice("dev 1")).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/server/devices/dev%201");
    expect(init.method).toBe("DELETE");
  });

  it("remonte un appareil inconnu", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ error: "appareil inconnu", kind: "config" }, 404)),
    );

    await expect(mailApi.serverRevokeDevice("dev-9")).rejects.toThrow("appareil inconnu");
  });

  it("crée un code d'appairage avec un corps vide", async () => {
    const pairing = {
      code: "ABC123",
      expires_at: 1_760_000_180,
      ttl_seconds: 180,
      qr_payload: '{"code":"ABC123"}',
    };
    const fetchMock = vi.fn(async () => response(pairing));
    vi.stubGlobal("fetch", fetchMock);

    await expect(mailApi.serverPairingCreate()).resolves.toEqual(pairing);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/server/pairing/create");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({}));
  });

  it("lit le mode et l'authentification de la session", async () => {
    const fetchMock = vi.fn(async () => response({ mode: "server", auth: "session" }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(mailApi.serverMe()).resolves.toEqual({ mode: "server", auth: "session" });

    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/server/me");
  });
});

describe("errorText", () => {
  it("rend le message d'une erreur", () => {
    expect(errorText(new Error("connexion refusée"))).toBe("connexion refusée");
  });

  it("rend la chaîne levée par le plugin HTTP", () => {
    expect(errorText("error sending request for url (https://lavande.exemple/api/health)")).toBe(
      "error sending request for url (https://lavande.exemple/api/health)",
    );
  });

  it("rend le message d'un objet non-Error", () => {
    expect(errorText({ message: "error trying to connect: dns error" })).toBe(
      "error trying to connect: dns error",
    );
  });

  it("rend « erreur inconnue » pour une valeur sans message", () => {
    expect(errorText(null)).toBe("erreur inconnue");
    expect(errorText(undefined)).toBe("erreur inconnue");
    expect(errorText({})).toBe("erreur inconnue");
    expect(errorText("   ")).toBe("erreur inconnue");
    expect(errorText({ message: 42 })).toBe("erreur inconnue");
  });

  it("garde le rendu des ApiError", () => {
    expect(errorText(new ApiError("délai dépassé", "network", 0))).toBe("délai dépassé");
    expect(errorText(new ApiError("délai dépassé", "timeout", 0))).toBe("délai dépassé");
    expect(errorText(new ApiError("requête annulée", "aborted", 0))).toBe("requête annulée");
    expect(errorText(new ApiError("introuvable", "store", 404))).toBe("store · introuvable");
  });
});

describe("mailApi · annulation appelante", () => {
  it("rend un kind distinct quand l'appelant annule", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_, reject) => {
            const abort = () => reject(new DOMException("requête annulée", "AbortError"));
            if (init.signal?.aborted) abort();
            else init.signal?.addEventListener("abort", abort);
          }),
      ),
    );
    const controller = new AbortController();
    const pending = mailApi.aiChat({ messages: [] }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "aborted", status: 0 });
  });

  it("traduit un AbortError du transport en délai dépassé", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("délai dépassé", "AbortError");
      }),
    );
    await expect(mailApi.aiChat({ messages: [] })).rejects.toMatchObject({
      kind: "timeout",
      status: 0,
    });
  });
});
