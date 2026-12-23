import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Notice, noticeDuration } from "@/components/ui/notice";

const LONG =
  "connexion chiffrée : outlook.office365.com (52.101.73.14:993) : délai dépassé";

describe("Notice", () => {
  it("affiche le message entier", () => {
    render(<Notice notice={{ id: 1, message: LONG }} onClose={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe(LONG);
  });

  it("se ferme au clic sur le message", () => {
    const onClose = vi.fn();
    render(<Notice notice={{ id: 1, message: LONG }} onClose={onClose} />);
    fireEvent.click(screen.getByRole("status"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ne double pas la fermeture quand on clique sur l'action", () => {
    const onClose = vi.fn();
    const run = vi.fn();
    render(
      <Notice
        notice={{ id: 1, message: LONG, actionLabel: "Réessayer", onAction: run }}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reste affichée plus longtemps quand le message est long", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<Notice notice={{ id: 1, message: LONG }} onClose={onClose} />);
    act(() => vi.advanceTimersByTime(4200));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(10_000));
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("ne repousse pas l’échéance lors de suppressions successives", () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      const notice = { id: 1, message: "Message déplacé vers la corbeille" };
      const view = render(<Notice notice={notice} onClose={onClose} />);
      for (let count = 2; count <= 6; count++) {
        act(() => vi.advanceTimersByTime(500));
        view.rerender(<Notice notice={{ ...notice, count }} onClose={onClose} />);
      }
      expect(onClose).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(100));
      expect(onClose).toHaveBeenCalledTimes(1);

      view.rerender(<Notice notice={{ ...notice, id: 2, brief: true }} onClose={onClose} />);
      act(() => vi.advanceTimersByTime(2500));
      expect(onClose).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(100));
      expect(onClose).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("laisse le délai complet pour annuler une nouvelle action groupée", () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      const notice = { id: 1, message: "Tâche ajoutée", actionLabel: "Annuler", onAction: vi.fn() };
      const view = render(<Notice notice={notice} onClose={onClose} />);
      act(() => vi.advanceTimersByTime(4100));
      const onAction = vi.fn();
      view.rerender(<Notice notice={{ ...notice, count: 2, onAction }} onClose={onClose} />);
      act(() => vi.advanceTimersByTime(4100));
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
      expect(onAction).toHaveBeenCalledOnce();
      expect(notice.onAction).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("affiche le compteur groupé et se referme plus vite sans action", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <Notice
        notice={{ id: 1, message: "Message déplacé vers la corbeille", count: 5 }}
        onClose={onClose}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("×5");
    act(() => vi.advanceTimersByTime(2600));
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("noticeDuration", () => {
  it("garde 4,2 s pour un message court et plafonne à 10 s", () => {
    expect(noticeDuration("Message envoyé")).toBe(4200);
    expect(noticeDuration("x".repeat(500))).toBe(10_000);
  });

  it("respecte la durée fournie comme base", () => {
    expect(noticeDuration("Message envoyé", 2000)).toBe(2000);
  });
});
