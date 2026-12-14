export type RefreshRequestOptions = { force?: boolean };

export type RefreshGate = {
  request: (now?: number, options?: RefreshRequestOptions) => boolean;
  settle: (now?: number, success?: boolean) => void;
  readonly pending: boolean;
};

/**
 * Déduplique les rechargements de liste : un seul chargement en vol, les
 * demandes rapprochées ou déjà fraîches sont ignorées.
 */
export function createRefreshGate(
  staleAfterMs = 30_000,
  minIntervalMs = 1_000,
): RefreshGate {
  let lastLoadedAt: number | null = null;
  let pending = false;
  let lastRequestAt = -Infinity;
  return {
    request(now = Date.now(), options: RefreshRequestOptions = {}): boolean {
      const force = options.force === true;
      if (pending) return false;
      if (!force) {
        if (lastLoadedAt !== null && now - lastLoadedAt < staleAfterMs) return false;
        if (now - lastRequestAt < minIntervalMs) return false;
      }
      lastRequestAt = now;
      pending = true;
      return true;
    },
    settle(now = Date.now(), success = true): void {
      pending = false;
      if (success) lastLoadedAt = now;
    },
    get pending(): boolean {
      return pending;
    },
  };
}
