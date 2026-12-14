import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ThreadRow } from "@/components/thread-row";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";
import { MAILS } from "@/lib/mail";
import { threadsInFolder } from "@/lib/threads";
import { ACCOUNTS } from "@/lib/accounts";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

const THREAD = threadsInFolder(MAILS, "inbox")[0]!;
const ACCOUNT = ACCOUNTS.find((entry) => entry.id === THREAD.primary.account) ?? ACCOUNTS[0]!;

const rgbToHex = (value: string) => {
  const parts = value.match(/\d+/g) ?? [];
  return `#${parts
    .slice(0, 3)
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("")}`;
};

function renderRow(thread = THREAD, showAccount = true) {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>{children}</MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>
  );
  render(<ThreadRow thread={thread} showAccount={showAccount} onOpen={() => {}} onToggleStar={() => {}} />, { wrapper });
}

describe("ligne de mail · marque répondu", () => {
  it("signale d'une flèche le mail auquel on a répondu", () => {
    renderRow({ ...THREAD, primary: { ...THREAD.primary, answered: true } });

    const mark = screen.getByLabelText("Répondu");
    expect(mark.getAttribute("title")).toBe("Répondu");
    expect(mark.className).toContain("text-accent-ink");
  });

  it("n'ajoute aucune marque sans réponse", () => {
    renderRow();

    expect(screen.queryByLabelText("Répondu")).toBeNull();
  });
});

describe("étiquette de compte de la ligne de mail", () => {
  it("réserve la couleur du compte au point et garde un libellé lisible", () => {
    renderRow();
    const label = screen.getByText(ACCOUNT.label);
    const chip = label.closest("[data-account-chip]")!;
    const dot = chip.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    expect(rgbToHex(dot.style.backgroundColor)).toBe(ACCOUNT.color);
    expect(chip.className).toContain("text-ink-muted");
    expect(label.getAttribute("title")).toBe(ACCOUNT.label);
    expect(label.className).toContain("truncate");
  });

  it("masque le compte dans une boîte individuelle", () => {
    renderRow(THREAD, false);
    expect(screen.queryByText(ACCOUNT.label)).toBeNull();
  });

  it("lit le compte et l'état de décision fournis par la liste, sans le store", () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <PrefsProvider>
        <ThemeProvider>{children}</ThemeProvider>
      </PrefsProvider>
    );
    render(
      <ThreadRow
        thread={THREAD}
        showAccount
        accountById={(id) => (id === ACCOUNT.id ? ACCOUNT : undefined)}
        decisionReady
        onOpen={() => {}}
        onToggleStar={() => {}}
      />,
      { wrapper },
    );
    expect(screen.getByText(ACCOUNT.label)).toBeTruthy();
  });
});
