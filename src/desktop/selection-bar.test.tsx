import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SelectionBar } from "@/desktop/selection-bar";
import type { Mail } from "@/lib/mail";

function mail(overrides: Partial<Mail> = {}): Mail {
  return {
    id: "m1",
    account: "perso",
    folder: "inbox",
    name: "Alice",
    email: "alice@exemple.fr",
    subject: "Sujet",
    preview: "Aperçu",
    body: ["Corps"],
    time: "10:00",
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
    ...overrides,
  };
}

const baseProps = {
  count: 1,
  folder: "inbox" as const,
  allSelected: false,
  onAction: () => {},
  onSelectAll: () => {},
  onClear: () => {},
};

describe("SelectionBar", () => {
  it("ne rend rien sans message sélectionné", () => {
    const { container } = render(<SelectionBar {...baseProps} mails={[]} count={0} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole("toolbar", { name: "Sélection multiple" })).toBeNull();
  });

  it("propose de marquer non lu et d'étoiler un message lu non étoilé", () => {
    render(<SelectionBar {...baseProps} mails={[mail()]} />);
    expect(screen.getByRole("button", { name: "Marquer non lu" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Étoiler" })).toBeTruthy();
  });

  it("propose de retirer les étoiles quand tous les messages le sont", () => {
    const onAction = vi.fn();
    render(
      <SelectionBar
        {...baseProps}
        count={2}
        onAction={onAction}
        mails={[mail({ starred: true }), mail({ id: "m2", starred: true })]}
      />,
    );
    expect(screen.getByRole("button", { name: "Retirer les étoiles" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Marquer non lu" })).toBeTruthy();
  });
});
