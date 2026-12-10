import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ThreadRow, accountChipFont } from "@/components/thread-row";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider, accountLabelInk, contrastRatio } from "@/lib/theme";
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

function renderRow(thread = THREAD) {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>{children}</MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>
  );
  render(<ThreadRow thread={thread} showAccount onOpen={() => {}} onToggleStar={() => {}} />, { wrapper });
}

function mount() {
  renderRow();
  return screen.getByText(ACCOUNT.label);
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
  it("rend une encre calculée, plus jamais l'hexadécimal figé", () => {
    const label = mount();
    const style = label.getAttribute("style") ?? "";

    expect(rgbToHex(label.style.color)).toBe(accountLabelInk(ACCOUNT.color, false));
    expect(style).not.toContain("#241b3a");
    expect(style).toContain("color-mix(");
    expect(style).toContain("16%");
  });

  it("atteint 4,5:1 sur fond clair", () => {
    const label = mount();

    expect(contrastRatio(rgbToHex(label.style.color), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(rgbToHex(label.style.color), "#f6f3fd")).toBeGreaterThanOrEqual(4.5);
  });

  it("garde la plus grande taille pour un libellé court, dans la largeur de la colonne", () => {
    const label = mount();

    expect(label.className).toContain("text-[10.5px]");
    expect(label.className).toContain("tracking-[0.06em]");
    expect(label.className).toContain("max-w-[60px]");
    expect(label.className).toContain("text-clip");
    expect(label.className).not.toContain("truncate");
    expect(label.className).not.toContain("-ml-1");
    expect(label.getAttribute("title")).toBe(ACCOUNT.label);
  });

  it("rétrécit la police à mesure que le libellé s'allonge", () => {
    expect(accountChipFont("Perso")).toBe("text-[10.5px] tracking-[0.06em]");
    expect(accountChipFont("Studio")).toBe("text-[10.5px] tracking-[0.06em]");
    expect(accountChipFont("POLARIS")).toBe("text-[10px] tracking-[0.04em]");
    expect(accountChipFont("POLARIS07")).toBe("text-[9.5px] tracking-[0.02em]");
    expect(accountChipFont("POLARIS07-XL")).toBe("text-[9.5px] tracking-[0.01em]");
  });
});
