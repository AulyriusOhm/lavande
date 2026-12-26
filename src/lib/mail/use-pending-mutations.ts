import { useCallback, useRef } from "react";
import type { Mail } from "@/lib/mail";
import { isPendingRemoval, pendingFlagsOf } from "@/lib/outbox";

export function mutationKey(mail: Mail): string {
  return `${mail.id}\u0000${mail.source?.uidValidity ?? ""}`;
}

export function usePendingMutations() {
  // Empêche un GET /threads ou SSE de réafficher un mail dont la suppression est en vol ou en outbox.
  const inFlightRemovalsRef = useRef<Map<string, number>>(new Map());
  const mutationEpochRef = useRef(0);
  const removedAtEpochRef = useRef<Map<string, number>>(new Map());
  // Empêche un GET /threads ou cache antérieur d'écraser un changement de drapeau encore en vol.
  type FlagPatch = { unread?: boolean; starred?: boolean };
  const inFlightFlagsRef = useRef<Map<string, { count: number; patch: FlagPatch }>>(new Map());
  const flagsAtEpochRef = useRef<Map<string, { epoch: number; patch: FlagPatch }>>(new Map());

  const beginRemoval = useCallback((ids: Iterable<string>) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      inFlightRemovalsRef.current.set(id, (inFlightRemovalsRef.current.get(id) ?? 0) + 1);
      removedAtEpochRef.current.set(id, epoch);
    }
  }, []);

  const endRemoval = useCallback((ids: Iterable<string>) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      const next = (inFlightRemovalsRef.current.get(id) ?? 0) - 1;
      if (next <= 0) inFlightRemovalsRef.current.delete(id);
      else inFlightRemovalsRef.current.set(id, next);
      removedAtEpochRef.current.set(id, epoch);
    }
  }, []);

  const beginFlag = useCallback((ids: Iterable<string>, patch: FlagPatch) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      const current = inFlightFlagsRef.current.get(id);
      const merged: FlagPatch = { ...(current?.patch ?? {}), ...patch };
      inFlightFlagsRef.current.set(id, { count: (current?.count ?? 0) + 1, patch: merged });
      const prevEpoch = flagsAtEpochRef.current.get(id);
      flagsAtEpochRef.current.set(id, {
        epoch,
        patch: { ...(prevEpoch?.patch ?? {}), ...patch },
      });
    }
  }, []);

  const endFlag = useCallback((ids: Iterable<string>) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      const current = inFlightFlagsRef.current.get(id);
      if (current) {
        if (current.count <= 1) inFlightFlagsRef.current.delete(id);
        else inFlightFlagsRef.current.set(id, { ...current, count: current.count - 1 });
      }
      const prevEpoch = flagsAtEpochRef.current.get(id);
      if (prevEpoch) {
        flagsAtEpochRef.current.set(id, { epoch, patch: prevEpoch.patch });
      }
    }
  }, []);

  const filterPendingRemovals = useCallback((list: Mail[], fetchEpoch: number): Mail[] => {
    const out: Mail[] = [];
    for (const mail of list) {
      const key = mutationKey(mail);
      if (inFlightRemovalsRef.current.has(key)) continue;
      const removedAt = removedAtEpochRef.current.get(key);
      if (removedAt !== undefined && removedAt > fetchEpoch) continue;
      if (
        mail.source &&
        isPendingRemoval(mail.source.accountId, mail.source.folderPath, mail.source.uid, mail.source.uidValidity)
      ) {
        continue;
      }
      let next = mail;
      const queued = mail.source
        ? pendingFlagsOf(mail.source.accountId, mail.source.folderPath, mail.source.uid, mail.source.uidValidity)
        : null;
      if (queued && (next.unread !== queued.unread || next.starred !== queued.starred)) {
        next = { ...next, unread: queued.unread, starred: queued.starred };
      }
      const recent = flagsAtEpochRef.current.get(key);
      if (recent && recent.epoch > fetchEpoch) {
        const u = recent.patch.unread ?? next.unread;
        const s = recent.patch.starred ?? next.starred;
        if (u !== next.unread || s !== next.starred) {
          next = { ...next, unread: u, starred: s };
        }
      }
      const inFlight = inFlightFlagsRef.current.get(key);
      if (inFlight) {
        const u = inFlight.patch.unread ?? next.unread;
        const s = inFlight.patch.starred ?? next.starred;
        if (u !== next.unread || s !== next.starred) {
          next = { ...next, unread: u, starred: s };
        }
      }
      out.push(next);
    }
    return out;
  }, []);

  const clearSettled = useCallback((fetchEpoch: number) => {
    // Nettoie les entrées expirées de removedAtEpochRef / flagsAtEpochRef une fois un chargement
    // postérieur terminé.
    for (const [id, epoch] of removedAtEpochRef.current) {
      if (epoch <= fetchEpoch && !inFlightRemovalsRef.current.has(id)) {
        removedAtEpochRef.current.delete(id);
      }
    }
    for (const [id, entry] of flagsAtEpochRef.current) {
      if (entry.epoch <= fetchEpoch && !inFlightFlagsRef.current.has(id)) {
        flagsAtEpochRef.current.delete(id);
      }
    }
  }, []);

  return {
    beginFlag, endFlag, beginRemoval, endRemoval, mutationEpochRef, filterPendingRemovals,
    clearSettled,
  };
}
