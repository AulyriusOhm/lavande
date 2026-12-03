import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PlanningProvider } from "@/lib/planning-store";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { PrefsProvider } from "@/lib/prefs";
import { MAIL_SUGGESTIONS, TASKS } from "@/lib/tasks";
import { NOTICE_EVENT } from "@/lib/open-external";
import { promotedTaskId } from "@/lib/sync/merge";
import { createMemoryStorage } from "@/lib/sync/storage";
import { threadsInFolder } from "@/lib/threads";

// Ce fichier teste les tâches et suggestions semées : il tourne en mode démo.
vi.stubEnv("VITE_MAIL_BACKEND", "demo");

function mount() {
  const storage = createMemoryStorage();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={storage}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  return { storage, ...renderHook(() => useMailStore(), { wrapper }) };
}

describe("MailStoreProvider branché sur la planification", () => {
  it("expose les tâches et suggestions amorcées par le provider", () => {
    const { result } = mount();

    expect(result.current.tasks.map((task) => task.id).sort()).toEqual(TASKS.map((task) => task.id).sort());
    expect(result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length);
    expect(result.current.suggestions.every((suggestion) => suggestion.id.startsWith("sg:"))).toBe(true);
  });

  it("propage setTasks jusqu'aux tâches exposées par le store", () => {
    const { result } = mount();

    act(() => {
      result.current.setTasks((current) =>
        current.map((task) => (task.id === "t10" ? { ...task, state: "review" as const } : task)),
      );
    });

    expect(result.current.tasks.find((task) => task.id === "t10")?.state).toBe("review");
    expect(result.current.tasks).toHaveLength(TASKS.length);
  });

  it("ajoute une tâche par promotion de suggestion et retire la suggestion", () => {
    const { result } = mount();
    const suggestion = result.current.suggestions[0];
    const taskId = promotedTaskId(suggestion.id);

    act(() => {
      result.current.addSuggestion(suggestion);
    });

    const created = result.current.tasks.find((task) => task.id === taskId);
    expect(created?.title).toBe(suggestion.proposal);
    expect(created?.mailId).toBe(suggestion.mailId);
    expect(result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(false);
    expect(result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length - 1);
    expect(result.current.notices.at(-1)?.message).toBe("Tâche ajoutée à la planification");
  });

  it("annule une promotion depuis la notification", () => {
    const { result } = mount();
    const suggestion = result.current.suggestions[0];
    const taskId = promotedTaskId(suggestion.id);

    act(() => {
      result.current.addSuggestion(suggestion);
    });

    const notice = result.current.notices.at(-1);
    expect(notice?.actionLabel).toBe("Annuler");

    act(() => {
      notice?.onAction?.();
    });

    expect(result.current.tasks.some((task) => task.id === taskId)).toBe(false);
    expect(result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(true);
    expect(result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length);
  });

  it("affiche en notice un message signalé sur window", () => {
    const { result } = mount();

    act(() => {
      window.dispatchEvent(new CustomEvent(NOTICE_EVENT, { detail: "Lien non ouvert · boom" }));
    });

    expect(result.current.notices.at(-1)?.message).toBe("Lien non ouvert · boom");
  });

  it("masque une suggestion sans toucher aux tâches", () => {
    const { result } = mount();
    const suggestion = result.current.suggestions[0];

    act(() => {
      result.current.dismissSuggestion(suggestion);
    });

    expect(result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(false);
    expect(result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length - 1);
    expect(result.current.tasks).toHaveLength(TASKS.length);
    expect(result.current.notices.at(-1)?.message).toBe("Suggestion masquée");
  });
});

describe("suppression d'un mail ouvert (#101)", () => {
  function openedThreads() {
    const mounted = mount();
    const { result } = mounted;
    const threads = threadsInFolder(result.current.mails, result.current.folder, result.current.account);
    return { ...mounted, threads };
  }

  it("supprimer le mail ouvert charge le fil suivant de la liste", () => {
    const { result, threads } = openedThreads();
    const target = threads[0].primary;
    const next = threads[1].primary;

    act(() => result.current.openMessage(target));
    act(() => result.current.mailAction("delete", target));

    expect(result.current.openMail?.id).toBe(next.id);
  });

  it("archiver le mail ouvert charge le fil suivant", () => {
    const { result, threads } = openedThreads();
    const target = threads[0].primary;
    const next = threads[1].primary;

    act(() => result.current.openMessage(target));
    act(() => result.current.mailAction("archive", target));

    expect(result.current.openMail?.id).toBe(next.id);
  });

  it("supprimer le dernier fil ouvert charge le précédent", () => {
    const { result, threads } = openedThreads();
    const target = threads[threads.length - 1].primary;
    const previous = threads[threads.length - 2].primary;

    act(() => result.current.openMessage(target));
    act(() => result.current.mailAction("delete", target));

    expect(result.current.openMail?.id).toBe(previous.id);
  });

  it("supprimer le dernier fil restant ferme le lecteur", () => {
    const { result, threads } = openedThreads();
    for (const thread of threads.slice(1)) {
      for (const message of thread.messages) {
        act(() => result.current.mailAction("delete", message));
      }
    }
    const target = threads[0].primary;

    act(() => result.current.openMessage(target));
    act(() => result.current.mailAction("delete", target));

    expect(result.current.openMail).toBeNull();
  });

  it("supprimer un mail non ouvert laisse le lecteur intact", () => {
    const { result, threads } = openedThreads();
    const opened = threads[0].primary;
    const other = threads[1].primary;

    act(() => result.current.openMessage(opened));
    act(() => result.current.mailAction("delete", other));

    expect(result.current.openMail?.id).toBe(opened.id);
  });

  it("le corps du mail supprimé ne reste pas résolu", () => {
    const { result, threads } = openedThreads();
    const target = threads[0].primary;

    act(() => result.current.openMessage(target));
    act(() => result.current.mailAction("delete", target));

    expect(result.current.openMail?.id).not.toBe(target.id);
    expect(result.current.openThread?.messages.some((message) => message.id === target.id)).toBe(false);
  });
});
