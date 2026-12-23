import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PrefsProvider } from "@/lib/prefs";
import type { MailDecision } from "@/lib/decision";
import type { Mail } from "@/lib/mail";
import type { Thread } from "@/lib/threads";

const { attachment, saveBlob } = vi.hoisted(() => ({
  attachment: vi.fn(),
  saveBlob: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  mailApi: { attachment, zimbraMessageTags: async () => [] },
  errorText: (error: unknown) => (error instanceof Error ? error.message : "erreur inconnue"),
}));

vi.mock("@/lib/download", () => ({ saveBlob }));

const { MessageScreen } = await import("@/screens/message-screen");

const MAIL: Mail = {
  id: "perso:INBOX:12",
  account: "perso",
  folder: "inbox",
  source: { accountId: "perso", folderPath: "INBOX", uid: 12 },
  name: "Camille Rousseau",
  email: "camille@studio-lilas.fr",
  subject: "Factures de mars",
  preview: "Les factures du mois.",
  body: ["Les factures du mois."],
  time: "09:41",
  unread: false,
  starred: false,
  pgp: "none",
  attachments: [
    { name: "facture.pdf", size: "5 o", mime: "application/pdf", index: 0 },
    { name: "capture.png", size: "9 o", mime: "image/png", index: 1 },
  ],
  tone: 0,
};

const THREAD: Thread = {
  id: "t-factures",
  messages: [MAIL],
  primary: MAIL,
  count: 1,
  unread: 0,
  starred: false,
  encrypted: 0,
  attachments: 2,
  participants: ["Camille Rousseau"],
  subject: MAIL.subject,
  preview: MAIL.preview,
  time: "09:41",
  order: 0,
};

function renderScreen(mail: Mail = MAIL, onOpenPgp?: () => void) {
  const thread: Thread = { ...THREAD, messages: [mail], primary: mail };
  render(
    <PrefsProvider>
      <MessageScreen
        thread={thread}
        onClose={() => {}}
        onToggleStar={() => {}}
        onReply={() => {}}
        onOpenPgp={onOpenPgp}
      />
    </PrefsProvider>,
  );
}

const BANNER = "Message chiffré · PGP désactivé pour ce compte";

function disablePgp(accountId = "perso") {
  window.localStorage.setItem(
    "lavande.prefs",
    JSON.stringify({ pgpAccounts: { [accountId]: { enabled: false, encrypt: true, sign: true } } }),
  );
}

beforeEach(() => {
  attachment.mockReset();
  saveBlob.mockReset();
  window.localStorage.clear();
});

describe("bandeau PGP coupé", () => {
  it("explique pourquoi le corps chiffré reste vide", () => {
    disablePgp();
    renderScreen({ ...MAIL, pgp: "encrypted" });

    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(
      screen.getByText("Active PGP pour ce compte dans les réglages pour le déchiffrer."),
    ).toBeTruthy();
  });

  it("disparaît quand le compte a PGP activé", () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({ pgpAccounts: { perso: { enabled: true, encrypt: false, sign: false } } }),
    );
    renderScreen({ ...MAIL, pgp: "encrypted" });

    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("disparaît pour un message non chiffré", () => {
    disablePgp();
    renderScreen(MAIL);

    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("disparaît une fois le corps chargé", () => {
    disablePgp();
    renderScreen({ ...MAIL, pgp: "encrypted", bodyFetched: true });

    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it("ouvre les réglages depuis le bouton", () => {
    disablePgp();
    const onOpenPgp = vi.fn();
    renderScreen({ ...MAIL, pgp: "encrypted" }, onOpenPgp);

    fireEvent.click(screen.getByText("Ouvrir les réglages"));

    expect(onOpenPgp).toHaveBeenCalledTimes(1);
  });

  it("reste informatif sans bouton quand la navigation n'est pas câblée", () => {
    disablePgp();
    renderScreen({ ...MAIL, pgp: "encrypted" });

    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(screen.queryByText("Ouvrir les réglages")).toBeNull();
  });
});

describe("corps à la demande", () => {
  it("montre le chargement tant que le corps n'est pas revenu", () => {
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          bodyFetching={MAIL.id}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    expect(screen.getByText("Chargement du message…")).toBeTruthy();
    expect(screen.queryByTitle("Contenu du message")).toBeNull();
  });

  it("affiche le corps une fois chargé", () => {
    renderScreen();

    expect(screen.queryByText("Chargement du message…")).toBeNull();
    expect(screen.getByText("Les factures du mois.")).toBeTruthy();
  });

  it("demande le corps d'un message antérieur déplié", () => {
    const onFetchBody = vi.fn();
    const older: Mail = {
      ...MAIL,
      id: "perso:INBOX:9",
      source: { accountId: "perso", folderPath: "INBOX", uid: 9 },
      name: "Marc Delaunay",
      preview: "Aperçu sans corps",
      body: [],
      bodyFetched: false,
      attachments: [],
    };
    const thread: Thread = {
      ...THREAD,
      messages: [older, MAIL],
      count: 2,
      participants: ["Marc Delaunay", "Camille Rousseau"],
    };
    render(
      <PrefsProvider>
        <MessageScreen
          thread={thread}
          onFetchBody={onFetchBody}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.click(screen.getByLabelText("Afficher le message de Marc Delaunay"));

    expect(onFetchBody).toHaveBeenCalledWith(older);
  });

  it("montre le chargement du message antérieur en cours de lecture", () => {
    const older: Mail = {
      ...MAIL,
      id: "perso:INBOX:9",
      source: { accountId: "perso", folderPath: "INBOX", uid: 9 },
      name: "Marc Delaunay",
      body: [],
      bodyFetched: false,
      attachments: [],
    };
    const thread: Thread = {
      ...THREAD,
      messages: [older, MAIL],
      count: 2,
      participants: ["Marc Delaunay", "Camille Rousseau"],
    };
    render(
      <PrefsProvider>
        <MessageScreen
          thread={thread}
          bodyFetching={older.id}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.click(screen.getByLabelText("Afficher le message de Marc Delaunay"));

    expect(screen.getByText("Chargement du message…")).toBeTruthy();
  });
});

describe("marque « répondu »", () => {
  it("signale le mail auquel on a déjà répondu", () => {
    renderScreen({ ...MAIL, answered: true });

    expect(screen.getByText("Répondu")).toBeTruthy();
  });

  it("ne dit rien d'un mail sans réponse", () => {
    renderScreen();

    expect(screen.queryByText("Répondu")).toBeNull();
  });
});

describe("ancre le mail ouvert dans le fil", () => {
  const REPLY: Mail = {
    ...MAIL,
    id: "perso:Sent:13",
    folder: "sent",
    source: { accountId: "perso", folderPath: "Sent", uid: 13 },
    name: "Roman Lavande",
    email: "roman@lavande.mail",
    preview: "Ma réponse",
    body: ["Ma réponse"],
    time: "10:12",
    attachments: [],
  };

  const renderThread = () =>
    render(
      <PrefsProvider>
        <MessageScreen
          thread={{ ...THREAD, messages: [MAIL, REPLY], primary: MAIL, count: 2 }}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

  it("met la réponse plus récente directement devant le message ouvert", () => {
    renderThread();

    const replyCard = screen.getByTestId("lead-reply-card");
    expect(within(replyCard).getByText("Ta réponse")).toBeTruthy();
    expect(screen.getByText("Les factures du mois.")).toBeTruthy();
    expect(screen.queryByLabelText("Afficher le message de Camille Rousseau")).toBeNull();
    expect(screen.queryByLabelText("Déplier les 1 message antérieur")).toBeNull();
    expect(screen.queryByLabelText("Déplier les 1 message suivant")).toBeNull();
  });
});

describe("téléchargement des pièces jointes", () => {
  it("récupère les octets du démon et enregistre le fichier", async () => {
    const blob = new Blob(["hello"], { type: "application/pdf" });
    attachment.mockResolvedValue(blob);
    renderScreen();

    fireEvent.click(screen.getByLabelText("Télécharger facture.pdf (5 o)"));

    await waitFor(() => expect(attachment).toHaveBeenCalledWith("perso", "INBOX", 12, 0));
    expect(saveBlob).toHaveBeenCalledWith(blob, "facture.pdf");
    expect(await screen.findByText("« facture.pdf » téléchargé")).toBeTruthy();
  });

  it("demande l'index de la pièce jointe cliquée", async () => {
    attachment.mockResolvedValue(new Blob(["x"]));
    renderScreen();

    fireEvent.click(screen.getByLabelText("Télécharger capture.png (9 o)"));

    await waitFor(() => expect(attachment).toHaveBeenCalledWith("perso", "INBOX", 12, 1));
  });

  it("affiche l'erreur du démon sans rien enregistrer", async () => {
    attachment.mockRejectedValue(new Error("serveur IMAP : connexion refusée"));
    renderScreen();

    fireEvent.click(screen.getByLabelText("Télécharger facture.pdf (5 o)"));

    expect(await screen.findByText("Téléchargement impossible · serveur IMAP : connexion refusée")).toBeTruthy();
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it("dit qu'une pièce jointe de la maquette n'a pas d'octets", async () => {
    renderScreen({
      ...MAIL,
      source: undefined,
      attachments: [{ name: "inbox-v3.fig", size: "4,2 Mo" }],
    });

    fireEvent.click(screen.getByLabelText("Télécharger inbox-v3.fig (4,2 Mo)"));

    expect(await screen.findByText(/vient de la maquette/)).toBeTruthy();
    expect(attachment).not.toHaveBeenCalled();
    expect(saveBlob).not.toHaveBeenCalled();
  });
});

describe("en-tête du lecteur mobile", () => {
  it("sépare les commandes du corps et applique les actions au message ouvert", () => {
    const mail = { ...MAIL, to: "roman@test.fr, equipe@test.fr" };
    const onReply = vi.fn();
    const onToggleStar = vi.fn();
    const onDelete = vi.fn();
    const actions = {
      "Répondre à tous": vi.fn(),
      Transférer: vi.fn(),
      "Prompt IA": vi.fn(),
      Archiver: vi.fn(),
    };
    render(
      <PrefsProvider>
        <MessageScreen
          thread={{ ...THREAD, messages: [mail], primary: mail }}
          selfEmail="roman@test.fr"
          onClose={() => {}}
          onToggleStar={onToggleStar}
          onReply={onReply}
          onReplyAll={actions["Répondre à tous"]}
          onForward={actions.Transférer}
          onPromptAi={actions["Prompt IA"]}
          onArchive={actions.Archiver}
          onDelete={onDelete}
        />
      </PrefsProvider>,
    );

    const bar = within(screen.getByRole("banner"));
    expect(bar.queryByRole("button", { name: "Répondre" })).toBeNull();
    const dock = within(screen.getByRole("contentinfo", { name: "Actions du message" }));
    fireEvent.click(dock.getByRole("button", { name: "Répondre" }));
    expect(onReply).toHaveBeenCalledWith(mail);
    expect(bar.queryByRole("button", { name: "Supprimer" })).toBeNull();
    fireEvent.click(dock.getByRole("button", { name: "Supprimer" }));
    expect(onDelete).toHaveBeenCalledWith(mail);
    fireEvent.click(screen.getByLabelText("Marquer d'une étoile"));
    expect(onToggleStar).toHaveBeenCalledOnce();
    const more = bar.getByRole("button", { name: "Plus d’actions" });
    for (const [name, handler] of Object.entries(actions)) {
      fireEvent.click(more);
      fireEvent.click(bar.getByRole("button", { name }));
      expect(handler).toHaveBeenCalledWith(mail);
      expect(more.getAttribute("aria-expanded")).toBe("false");
    }
    expect(within(screen.getByRole("article")).getByText(MAIL.body[0])).toBeTruthy();
  });

  it("ferme les actions avec Échap et rend le focus au bouton", () => {
    renderScreen();
    const more = screen.getByRole("button", { name: "Plus d’actions" });
    fireEvent.click(more);
    expect((screen.getByRole("button", { name: "Transférer" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByText("Transférer")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("permet de retrouver l’objet complet et l’adresse dans le détail de l’expéditeur", () => {
    renderScreen();
    expect(screen.getByRole("heading", { name: MAIL.subject })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Afficher le détail de l'expéditeur"));
    expect(screen.getByText(`${MAIL.name} <${MAIL.email}>`)).toBeTruthy();
    expect(screen.getByText("Objet").nextElementSibling?.textContent).toBe(MAIL.subject);
    fireEvent.click(screen.getByLabelText("Masquer le détail de l'expéditeur"));
    expect(screen.queryByText("Objet")).toBeNull();
  });
});

describe("reprise d'un brouillon", () => {
  const renderDraft = (onResume: (mail: Mail) => void) => {
    const draft: Mail = { ...MAIL, folder: "drafts", to: "marc@test.fr" };
    render(
      <PrefsProvider>
        <MessageScreen
          thread={{ ...THREAD, messages: [draft], primary: draft }}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          onResume={onResume}
        />
      </PrefsProvider>,
    );
    return draft;
  };

  it("remplace « Répondre » par la reprise du brouillon", () => {
    const onResume = vi.fn();
    const draft = renderDraft(onResume);

    fireEvent.click(screen.getByRole("button", { name: "Reprendre le brouillon" }));

    expect(onResume).toHaveBeenCalledWith(draft);
    expect(screen.queryAllByLabelText("Répondre")).toHaveLength(0);
  });
});

describe("analyse à la demande", () => {
  const renderWithAnalyse = (
    mail: Mail = MAIL,
    options: { onAnalyse?: (mail: Mail) => void; readOnly?: boolean } = {},
  ) => {
    render(
      <PrefsProvider>
        <MessageScreen
          thread={{ ...THREAD, messages: [mail], primary: mail }}
          readOnly={options.readOnly}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          onAnalyse={options.onAnalyse}
        />
      </PrefsProvider>,
    );
  };

  it("propose Analyse IA à côté de Répondre dans la barre du bas", () => {
    const onAnalyse = vi.fn();
    renderWithAnalyse(MAIL, { onAnalyse });

    const bar = within(screen.getByRole("contentinfo", { name: "Actions du message" }));
    expect(bar.getByText("Répondre")).toBeTruthy();
    fireEvent.click(bar.getByText("Analyse IA"));

    expect(onAnalyse).toHaveBeenCalledWith(MAIL);
  });

  it("garde le bouton inactif sans gestionnaire", () => {
    renderWithAnalyse();

    expect((screen.getByLabelText("Analyse") as HTMLButtonElement).disabled).toBe(true);
  });

  it("masque le bouton Analyse en lecture seule", () => {
    renderWithAnalyse(MAIL, { onAnalyse: vi.fn(), readOnly: true });

    expect(screen.queryByLabelText("Analyse")).toBeNull();
    expect(screen.queryByLabelText("Plus d’actions")).toBeNull();
    expect(screen.queryByLabelText("Marquer d'une étoile")).toBeNull();
    expect(screen.queryByText("Répondre")).toBeNull();
  });

  it("masque le bouton Analyse sur un brouillon", () => {
    renderWithAnalyse({ ...MAIL, folder: "drafts" }, { onAnalyse: vi.fn() });

    expect(screen.queryByLabelText("Analyse")).toBeNull();
  });
});

describe("destinataires du message", () => {
  it("affiche les À et Cc du message reçu", () => {
    renderScreen({ ...MAIL, to: "roman@lavande.mail", cc: "marc@test.fr, copie@test.fr" });

    const recipients = within(screen.getByTestId("mail-recipients"));
    expect(recipients.getByText("À")).toBeTruthy();
    expect(recipients.getByText("roman@lavande.mail")).toBeTruthy();
    expect(recipients.getByText("Cc")).toBeTruthy();
    expect(recipients.getByText("marc@test.fr, copie@test.fr")).toBeTruthy();
  });

  it("cache la ligne Cc quand le message n'en a pas", () => {
    renderScreen({ ...MAIL, to: "roman@lavande.mail" });

    const recipients = within(screen.getByTestId("mail-recipients"));
    expect(recipients.getByText("À")).toBeTruthy();
    expect(recipients.queryByText("Cc")).toBeNull();
  });

  it("n'affiche aucun bloc sans destinataire connu", () => {
    renderScreen();

    expect(screen.queryByTestId("mail-recipients")).toBeNull();
  });
});

describe("actions par message du fil", () => {
  const OLDER: Mail = {
    ...MAIL,
    id: "perso:INBOX:9",
    source: { accountId: "perso", folderPath: "INBOX", uid: 9 },
    name: "Marc Delaunay",
    email: "marc@test.fr",
    to: "roman@lavande.mail, equipe@test.fr",
    body: ["Premier mot"],
    attachments: [],
  };
  const NEWER: Mail = {
    ...MAIL,
    id: "perso:Sent:13",
    folder: "sent",
    source: { accountId: "perso", folderPath: "Sent", uid: 13 },
    name: "Roman Lavande",
    email: "roman@lavande.mail",
    to: "camille@studio-lilas.fr",
    body: ["Ma réponse"],
    attachments: [],
  };

  const renderFil = (options: { readOnly?: boolean; handlers?: Record<string, unknown> } = {}) => {
    return render(
      <PrefsProvider>
        <MessageScreen
          thread={{ ...THREAD, messages: [OLDER, MAIL, NEWER], primary: MAIL, count: 3 }}
          readOnly={options.readOnly}
          selfEmail="roman@lavande.mail"
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          {...options.handlers}
        />
      </PrefsProvider>,
    );
  };

  it("sépare antérieurs et promeut la réponse envoyée devant le message ouvert", () => {
    renderFil();

    expect(screen.getByLabelText("Déplier les 1 message antérieur")).toBeTruthy();
    const replyCard = screen.getByTestId("lead-reply-card");
    expect(within(replyCard).getByText("Ma réponse")).toBeTruthy();
  });

  it("répond au message déplié, pas au dernier du fil", () => {
    const onReply = vi.fn();
    renderFil({ handlers: { onReply } });

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.click(screen.getByLabelText("Afficher le message de Marc Delaunay"));
    fireEvent.click(screen.getByLabelText("Répondre au message de Marc Delaunay"));

    expect(onReply).toHaveBeenCalledWith(OLDER);
  });

  it("répond à tous, transfère et ouvre depuis la barre d'un message", () => {
    const onReplyAll = vi.fn();
    const onForward = vi.fn();
    const onOpen = vi.fn();
    renderFil({ handlers: { onReplyAll, onForward, onOpen } });

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.click(screen.getByLabelText("Afficher le message de Marc Delaunay"));
    fireEvent.click(
      screen.getByLabelText("Répondre à tous les destinataires du message de Marc Delaunay"),
    );
    fireEvent.click(screen.getByLabelText("Transférer le message de Marc Delaunay"));
    fireEvent.click(screen.getByLabelText("Ouvrir le message de Marc Delaunay"));

    expect(onReplyAll).toHaveBeenCalledWith(OLDER);
    expect(onForward).toHaveBeenCalledWith(OLDER);
    expect(onOpen).toHaveBeenCalledWith(OLDER);
  });

  it("n'offre pas « répondre à tous » sans autre destinataire", () => {
    render(
      <PrefsProvider>
        <MessageScreen
          thread={{
            ...THREAD,
            messages: [{ ...OLDER, to: "roman@lavande.mail" }, MAIL],
            primary: MAIL,
            count: 2,
          }}
          selfEmail="roman@lavande.mail"
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          onReplyAll={() => {}}
        />
      </PrefsProvider>,
    );

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.click(screen.getByLabelText("Afficher le message de Marc Delaunay"));

    expect(screen.queryByLabelText(/Répondre à tous les destinataires/)).toBeNull();
  });

  it("ouvre le menu d'un message à l'appui long sur son en-tête", () => {
    const onOpenMenu = vi.fn();
    renderFil({ handlers: { onOpenMenu } });

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.contextMenu(screen.getByLabelText("Afficher le message de Marc Delaunay"));

    expect(onOpenMenu).toHaveBeenCalledWith(OLDER);
  });

  it("nettoie l'appui long au démontage et avant de réarmer", () => {
    const onOpenMenu = vi.fn();
    const view = renderFil({ handlers: { onOpenMenu } });
    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    const header = screen.getByLabelText("Afficher le message de Marc Delaunay");

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(header);
      vi.advanceTimersByTime(200);
      fireEvent.pointerDown(header);
      vi.advanceTimersByTime(500);
      expect(onOpenMenu).toHaveBeenCalledTimes(1);

      onOpenMenu.mockClear();
      fireEvent.pointerDown(header);
      vi.advanceTimersByTime(100);
      view.unmount();
      vi.advanceTimersByTime(600);
      expect(onOpenMenu).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cache les actions par message en démo lecture seule", () => {
    renderFil({ readOnly: true });

    fireEvent.click(screen.getByLabelText("Déplier les 1 message antérieur"));
    fireEvent.click(screen.getByLabelText("Afficher le message de Marc Delaunay"));

    expect(screen.queryByLabelText("Répondre au message de Marc Delaunay")).toBeNull();
    expect(screen.queryByLabelText("Transférer le message de Marc Delaunay")).toBeNull();
    expect(screen.queryByLabelText("Ouvrir le message de Marc Delaunay")).toBeNull();
    expect(screen.queryByLabelText("Répondre à tous")).toBeNull();
  });
});

describe("bouclier sécurité et rangement par dossier", () => {
  const BASE_DECISION: MailDecision = {
    accountId: "perso",
    folderPath: "INBOX",
    uid: 12,
    contentHash: "h12",
    schemaVersion: 1,
    model: "mammoth-1",
    category: "important",
    categoryConf: 0.9,
    categoryProbs: { important: 0.9 },
    urgency: 1,
    needsReply: 0.2,
    hasTask: 0.1,
    hasEvent: 0.0,
    security: "safe",
    securityConf: 0.95,
    cleanupScore: 0.05,
    decidedAt: Date.now(),
    source: "local",
  };

  it("affiche un bandeau anti-phishing quand security=phishing dépasse le seuil", () => {
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          decision={{ ...BASE_DECISION, security: "phishing", securityConf: 0.92 }}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Alerte hameçonnage (phishing)");
    expect(alert.textContent).toContain("liens");
    expect(alert.textContent).toContain("pièces jointes");
  });

  it("n'affiche pas le bandeau anti-phishing sous le seuil", () => {
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          decision={{ ...BASE_DECISION, security: "phishing", securityConf: 0.45 }}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    expect(screen.queryByText("Alerte hameçonnage (phishing)")).toBeNull();
  });

  it("affiche l'isolation IA et demande confirmation avant Analyse sur prompt_injection", () => {
    const onAnalyse = vi.fn();
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          decision={{ ...BASE_DECISION, security: "prompt_injection", securityConf: 0.91 }}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          onAnalyse={onAnalyse}
        />
      </PrefsProvider>,
    );

    expect(screen.getByText("Mail isolé des automatismes IA")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Analyse"));
    expect(onAnalyse).not.toHaveBeenCalled();

    const dialog = screen.getByRole("alertdialog", {
      name: "Confirmer l'analyse malgré l'injection de prompt",
    });
    expect(dialog.textContent).toContain(
      "Ce mail semble contenir une tentative d'injection de prompt. Analyser quand même ?",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(onAnalyse).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Analyse"));
    fireEvent.click(
      within(
        screen.getByRole("alertdialog", {
          name: "Confirmer l'analyse malgré l'injection de prompt",
        }),
      ).getByRole("button", { name: "Analyser quand même" }),
    );
    expect(onAnalyse).toHaveBeenCalledWith(MAIL);
  });

  it("propose la puce « Ranger dans <Dossier> » depuis decision et déplace en 1 clic", () => {
    const onMoveToFolder = vi.fn();
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          decision={{
            ...BASE_DECISION,
            suggestedFolder: "Compta/Factures",
            suggestedFolderConf: 0.92,
          }}
          customFolders={[{ path: "Compta/Factures", label: "Factures" }]}
          onMoveToFolder={onMoveToFolder}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    const chip = screen.getByRole("button", { name: "Ranger dans Factures" });
    expect(onMoveToFolder).not.toHaveBeenCalled();
    fireEvent.click(chip);
    expect(onMoveToFolder).toHaveBeenCalledWith(MAIL, "Compta/Factures");
  });

  it("résout une suggestion via onSuggestFolder quand absente de decision", async () => {
    const onMoveToFolder = vi.fn();
    const onSuggestFolder = vi.fn(async () => ({
      folderPath: "Banque",
      folderLabel: "Banque",
      confidence: 0.9,
    }));
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          customFolders={[{ path: "Banque", label: "Banque" }]}
          onSuggestFolder={onSuggestFolder}
          onMoveToFolder={onMoveToFolder}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    const chip = await screen.findByRole("button", { name: "Ranger dans Banque" });
    fireEvent.click(chip);
    expect(onMoveToFolder).toHaveBeenCalledWith(MAIL, "Banque");
  });

  it("ne propose pas de ranger dans le dossier où le mail se trouve déjà", () => {
    const alreadyInFactures: Mail = {
      ...MAIL,
      folder: "other",
      folderName: "Factures",
      source: { accountId: "perso", folderPath: "Compta/Factures", uid: 12 },
    };
    render(
      <PrefsProvider>
        <MessageScreen
          thread={{ ...THREAD, messages: [alreadyInFactures], primary: alreadyInFactures }}
          decision={{
            ...BASE_DECISION,
            suggestedFolder: "Compta/Factures",
            suggestedFolderConf: 0.95,
          }}
          customFolders={[{ path: "Compta/Factures", label: "Factures" }]}
          onMoveToFolder={vi.fn()}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    expect(screen.queryByRole("button", { name: /Ranger dans/ })).toBeNull();
  });

  it("délègue l'approbation au store en 1 clic sur une alerte phishing (#100)", () => {
    const onTrustSender = vi.fn();
    const onTrustDomain = vi.fn();
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          decision={{ ...BASE_DECISION, security: "phishing", securityConf: 0.92 }}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          onTrustSender={onTrustSender}
          onTrustDomain={onTrustDomain}
        />
      </PrefsProvider>,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pas suspect" }));
    expect(onTrustSender).toHaveBeenCalledWith(MAIL);
  });

  it("propose Planifier et + Agenda dans les actions du message", () => {
    const onPlan = vi.fn();
    const onSchedule = vi.fn();
    render(
      <PrefsProvider>
        <MessageScreen
          thread={THREAD}
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
          onPlan={onPlan}
          onSchedule={onSchedule}
        />
      </PrefsProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Plus d’actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Planifier" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Agenda" }));
    expect(onPlan).toHaveBeenCalledWith(MAIL);
    expect(onSchedule).toHaveBeenCalledWith(MAIL);
  });
});
