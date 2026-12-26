import { useCallback, useEffect, useRef } from "react";
import type { Mail } from "@/lib/mail";
import { outboxGeneration, sendOrQueue, sourcePath, startOutbox, type OutboxJob } from "@/lib/outbox";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

/** Ce qu'annonce une mutation que le réseau n'a pas pu transmettre. */
const OUTBOX_NOTICE = "En attente de synchronisation";

type Options = Pick<MailStoreValue, "mode"> & {
  notify: Notify;
  setOpenMail: React.Dispatch<React.SetStateAction<Mail | null>>;
  setRevision: React.Dispatch<React.SetStateAction<number>>;
};

export function useMailWrites({ mode, notify, setOpenMail, setRevision }: Options) {
  // Un fil encore ouvert relancerait automatiquement le marquage lu refusé.
  const closeStaleThread = useCallback((jobs: OutboxJob[]) => {
    setOpenMail((current) => {
      const source = current?.source;
      if (!source) return current;
      const stale = jobs.some((job) => job.accountId === source.accountId &&
        job.payload.uidvalidity === source.uidValidity && sourcePath(job) === source.folderPath);
      return stale ? null : current;
    });
  }, [setOpenMail]);

  /** Rejeu des mutations en outbox : rafraîchit liste et compteurs sans écraser l'UI optimiste. */
  useEffect(() => {
    if (mode !== "api") return;
    return startOutbox(
      (job, outcome) => {
        if (outcome === "stale") closeStaleThread([job]);
        if (outcome !== "sent") notify("Une action en attente n’a pas pu être appliquée. Vérifie le dossier.");
        setRevision((value) => value + 1);
      },
      () => notify("Certaines anciennes actions en attente ont été annulées. Vérifie tes dossiers avant de les refaire."),
    );
  }, [closeStaleThread, mode, notify, setRevision]);

  /** Mutation optimiste : un refus réseau met l'opération en outbox sans annuler l'UI. */
  const flagWrites = useRef(new Map<string, Promise<unknown>>());
  /** Sérialise les écritures de drapeaux (simples et groupées) d'un même dossier. */
  const serializedWrite = useCallback(
    <T,>(generation: number, job: OutboxJob, send: () => Promise<T>): Promise<T> => {
      const key = JSON.stringify([generation, job.accountId, sourcePath(job), job.payload.uidvalidity]);
      const writes = flagWrites.current;
      const previous = writes.get(key);
      const pending = previous ? previous.catch(() => undefined).then(send) : send();
      if (job.kind !== "flags" && job.kind !== "bulkFlags") return pending;
      writes.set(key, pending);
      const cleanup = () => {
        if (writes.get(key) === pending) writes.delete(key);
      };
      void pending.then(cleanup, cleanup);
      return pending;
    },
    [],
  );
  const commitAll = useCallback(
    async (jobs: OutboxJob[], onSent?: () => void, onSettled?: () => void) => {
      const generation = outboxGeneration();
      const results = await Promise.all(
        jobs.map((job) => serializedWrite(generation, job, () => sendOrQueue(job, generation))),
      );
      onSettled?.();
      if (generation !== outboxGeneration()) return false;
      if (results.includes("stale")) {
        closeStaleThread(jobs.filter((_, index) => results[index] === "stale"));
        notify("Le dossier a changé. Actualise-le avant de refaire l’action.");
        setRevision((value) => value + 1);
        return false;
      }
      if (results.includes("queued")) {
        notify(OUTBOX_NOTICE);
        return false;
      }
      onSent?.();
      return true;
    },
    [closeStaleThread, notify, serializedWrite, setRevision],
  );

  const commit = useCallback(
    (job: OutboxJob, onSent?: () => void, onSettled?: () => void) => {
      void commitAll([job], onSent, onSettled);
    },
    [commitAll],
  );

  return { commit, commitAll };
}
