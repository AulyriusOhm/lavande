import type { Mail } from "@/lib/mail";

export const MAX_MAIL_TABS = 12;

export type MailTabsResult = {
  tabs: Mail[];
  activeId: string | null;
  nextMail: Mail | null;
};

/**
 * Ouvre un mail dans l'onglet actif (ou bascule vers son onglet s'il est déjà ouvert).
 * Avec 0 ou 1 onglet, le lecteur reste identique au mode mono-mail.
 */
export function openMailInCurrentTab(
  tabs: readonly Mail[],
  activeId: string | null,
  mail: Mail,
): { tabs: Mail[]; activeId: string } {
  const existingIndex = tabs.findIndex((entry) => entry.id === mail.id);
  if (existingIndex >= 0) {
    const next = [...tabs];
    next[existingIndex] = mail;
    return { tabs: next, activeId: mail.id };
  }
  if (tabs.length === 0) {
    return { tabs: [mail], activeId: mail.id };
  }
  const activeIndex = activeId ? tabs.findIndex((entry) => entry.id === activeId) : tabs.length - 1;
  const target = activeIndex >= 0 ? activeIndex : tabs.length - 1;
  const next = [...tabs];
  next[target] = mail;
  return { tabs: next, activeId: mail.id };
}

/** Ouvre un mail dans un nouvel onglet (ou active son onglet existant), plafonné à MAX_MAIL_TABS. */
export function openMailInNewTab(
  tabs: readonly Mail[],
  mail: Mail,
  activeId: string | null = null,
): { tabs: Mail[]; activeId: string } {
  const existingIndex = tabs.findIndex((entry) => entry.id === mail.id);
  if (existingIndex >= 0) {
    const next = [...tabs];
    next[existingIndex] = mail;
    return { tabs: next, activeId: mail.id };
  }
  let next = [...tabs];
  if (next.length >= MAX_MAIL_TABS) {
    const evictIndex = next.findIndex((entry) => entry.id !== activeId);
    next.splice(evictIndex >= 0 ? evictIndex : 0, 1);
  }
  next = [...next, mail];
  return { tabs: next, activeId: mail.id };
}

/** Ferme un onglet et calcule le mail voisin à activer si c'était l'onglet courant. */
export function closeMailTab(
  tabs: readonly Mail[],
  activeId: string | null,
  id: string,
): MailTabsResult {
  const index = tabs.findIndex((entry) => entry.id === id);
  if (index < 0) return { tabs: [...tabs], activeId, nextMail: null };
  const remaining = tabs.filter((entry) => entry.id !== id);
  if (id !== activeId) {
    return { tabs: remaining, activeId, nextMail: null };
  }
  if (remaining.length === 0) {
    return { tabs: [], activeId: null, nextMail: null };
  }
  const nextMail = remaining[Math.min(index, remaining.length - 1)];
  return { tabs: remaining, activeId: nextMail.id, nextMail };
}

/** Rafraîchit les instantanés des onglets ouverts dès qu'une copie plus récente existe. */
export function syncMailTabs(
  tabs: readonly Mail[],
  liveMails: readonly Mail[],
  openMail: Mail | null,
): Mail[] {
  if (tabs.length === 0) return [];
  const byId = new Map<string, Mail>();
  for (const entry of liveMails) byId.set(entry.id, entry);
  if (openMail) byId.set(openMail.id, openMail);

  let changed = false;
  const next = tabs.map((tab) => {
    const fresh = byId.get(tab.id);
    if (!fresh || fresh === tab) return tab;
    changed = true;
    return fresh;
  });
  return changed ? next : (tabs as Mail[]);
}
