import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OutboxBadge } from "@/components/outbox-badge";

const box = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { count: 0 };
  return {
    listeners,
    state,
    set(count: number) {
      state.count = count;
      for (const cb of [...listeners]) cb();
    },
  };
});

vi.mock("@/lib/outbox", () => ({
  pendingCount: () => box.state.count,
  subscribeOutbox: (cb: () => void) => {
    box.listeners.add(cb);
    return () => {
      box.listeners.delete(cb);
    };
  },
}));

beforeEach(() => {
  box.listeners.clear();
  box.state.count = 0;
});

describe("rail · badge de l'outbox", () => {
  it("n'affiche rien quand la file est vide", () => {
    const { container } = render(<OutboxBadge />);

    expect(container.innerHTML).toBe("");
    expect(box.listeners.size).toBe(1);
  });

  it("affiche le nombre d'actions en attente", () => {
    const { container, getByRole } = render(<OutboxBadge />);

    act(() => box.set(3));

    expect(container.textContent).toBe("3 en attente");
    expect(getByRole("status").getAttribute("aria-label")).toBe(
      "3 actions mail en attente de rejeu",
    );
  });

  it("accorde le libellé accessible au singulier", () => {
    const { getByRole } = render(<OutboxBadge />);

    act(() => box.set(1));

    expect(getByRole("status").getAttribute("aria-label")).toBe(
      "1 action mail en attente de rejeu",
    );
  });

  it("disparaît quand la file se vide", () => {
    const { container } = render(<OutboxBadge />);

    act(() => box.set(2));
    expect(container.textContent).toBe("2 en attente");

    act(() => box.set(0));
    expect(container.innerHTML).toBe("");
  });

  it("se désabonne au démontage", () => {
    const { unmount } = render(<OutboxBadge />);

    unmount();

    expect(box.listeners.size).toBe(0);
  });
});
