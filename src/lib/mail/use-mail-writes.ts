import { useCallback, useEffect, useMemo, useRef } from "react";
import { mailServerKey } from "@/lib/offline-cache";
import type { Mail } from "@/lib/mail";
import { outboxGeneration, outboxPersisted, reconcileOutbox, retryOutbox, sendOrQueue, sourcePath, startOutbox, type OutboxJob } from "@/lib/outbox";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

/** Ce qu'annonce une mutation que le réseau n'a pas pu transmettre. */
const OUTBOX_NOTICE = "En attente de synchronisation";

type Options = Pick<MailStoreValue, "mode" | "phase" | "accounts"> & {
  notify: Notify;
  setOpenMail: React.Dispatch<React.SetStateAction<Mail | null>>;
  setRevision: React.Dispatch<React.SetStateAction<number>>;
};

export function useMailWrites({ mode, phase, accounts, notify, setOpenMail, setRevision }: Options) {
  const owners = useMemo(() => new Map(accounts.map((a) => [
    a.id, JSON.stringify([mailServerKey(), a.id, a.email, a.provider]),
  ])), [accounts]);
  const wasOffline = useRef(false);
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
    if (mode !== "api" || phase === "loading") return;
    if (phase === "offline") {
      if (owners.size) reconcileOutbox(owners);
      wasOffline.current = true;
      return;
    }
    reconcileOutbox(owners);
    if (wasOffline.current) retryOutbox();
    wasOffline.current = false;
    return startOutbox(
      (job, outcome) => {
        if (outcome === "stale") closeStaleThread([job]);
        if (outcome !== "sent") notify("Une action en attente n’a pas pu être appliquée. Vérifie le dossier.");
        setRevision((value) => value + 1);
      },
      () => notify("Certaines anciennes actions en attente ont été annulées. Vérifie tes dossiers avant de les refaire."),
    );
  }, [closeStaleThread, mode, notify, owners, phase, setRevision]);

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
        jobs.map((job) => {
          const owner = owners.get(job.accountId);
          if (!owner) return "stale";
          return serializedWrite(generation, job, () => sendOrQueue(job, generation, owner, phase === "offline"));
        }),
      );
      onSettled?.();
      if (generation !== outboxGeneration() || results.includes("cancelled")) return false;
      if (results.includes("queued") && !outboxPersisted()) {
        notify("Stockage local indisponible ou plein. Les actions en attente risquent d’être perdues à la fermeture. Garde Lavande ouvert jusqu’à la synchronisation.");
        return false;
      }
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
    [closeStaleThread, notify, owners, phase, serializedWrite, setRevision],
  );

  const commit = useCallback(
    (job: OutboxJob, onSent?: () => void, onSettled?: () => void) => {
      void commitAll([job], onSent, onSettled);
    },
    [commitAll],
  );

  return { commit, commitAll };
}
