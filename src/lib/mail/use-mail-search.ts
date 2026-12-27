import { useCallback, useEffect, useRef, useState } from "react";
import { MAILS, mailMatches } from "@/lib/mail";
import type { Mail } from "@/lib/mail";
import { hasCriteria, mergeCriteria, parseSearchQuery } from "@/lib/search-query";
import type { SearchCriteria, SearchFilter } from "@/lib/search-query";
import { mailApi } from "@/lib/api";
import { messageToMail } from "@/lib/mail-backend";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

/** Une page de recherche par compte : le démon plafonne à 200. */
const SEARCH_PAGE = 50;

/** Tri global des résultats, tous comptes confondus, dédoublonnés par messageId. */
function orderSearchResults(mails: Mail[]): Mail[] {
  const seen = new Set<string>();
  return mails
    .filter((mail) => {
      const key = mail.messageId ?? mail.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
}

type Options = Pick<MailStoreValue, "mode" | "mailAccounts" | "folderRecords"> & {
  notify: Notify;
  offline: boolean;
  liveMails: React.RefObject<Mail[]>;
};

export function useMailSearch({ mode, mailAccounts, folderRecords, notify, offline, liveMails }: Options) {
  const [searchResults, setSearchResults] = useState<Mail[]>([]);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const searchResultsRef = useRef<Mail[]>([]);
  /** Jeton de la recherche courante : une réponse antérieure ne s'affiche pas. */
  const searchSeq = useRef(0);
  const searchCriteria = useRef<SearchCriteria | null>(null);
  const searchOffset = useRef(0);

  const applySearchResults = useCallback((next: Mail[]) => {
    searchResultsRef.current = next;
    setSearchResults(next);
  }, []);

  const scope = JSON.stringify(mailAccounts.map(({ id, email }) => [id, email]));
  useEffect(() => {
    searchSeq.current += 1;
    searchCriteria.current = null;
    setSearchHasMore(false);
    applySearchResults([]);
  }, [scope, mode, offline, applySearchResults]);

  const mapSearchResults = useCallback((update: (mail: Mail) => Mail) => {
    if (searchResultsRef.current.length) applySearchResults(searchResultsRef.current.map(update));
  }, [applySearchResults]);

  const searchPage = useCallback(
    async (criteria: SearchCriteria, offset: number): Promise<{ mails: Mail[]; full: boolean }> => {
      const { text, ...filters } = criteria;
      const results = await Promise.allSettled(
        mailAccounts.map((entry) =>
          mailApi.search(entry.id, text ?? "", SEARCH_PAGE, { ...filters, offset }),
        ),
      );
      const mails: Mail[] = [];
      let full = false;

      results.forEach((result, index) => {
        if (result.status === "rejected") {
          const entry = mailAccounts[index];
          notify(`Recherche incomplète : le compte ${entry.label || entry.id} n'a pas répondu`);
          return;
        }
        if (result.value.length >= SEARCH_PAGE) full = true;
        mails.push(...result.value.map((message) => messageToMail(message, folderRecords)));
      });

      return { mails, full };
    },
    [folderRecords, mailAccounts, notify],
  );

  const searchMails = useCallback(
    async (input: string | SearchCriteria, filters: SearchFilter = {}): Promise<Mail[]> => {
      const criteria = mergeCriteria(
        typeof input === "string" ? parseSearchQuery(input) : input,
        filters,
      );
      searchSeq.current += 1;
      const seq = searchSeq.current;
      searchOffset.current = 0;
      searchCriteria.current = hasCriteria(criteria) ? criteria : null;

      if (!searchCriteria.current) {
        applySearchResults([]);
        setSearchHasMore(false);
        return [];
      }

      if (mode !== "api" || offline) {
        const visible = new Set(mailAccounts.map((entry) => entry.id));
        const pool = mode === "api" ? liveMails.current : MAILS;
        if (mode === "api") notify("Hors ligne · recherche limitée aux messages du dossier affiché");
        const found = pool.filter(
          (mail) => visible.has(mail.account) && mailMatches(mail, criteria),
        );
        setSearchHasMore(false);
        applySearchResults(orderSearchResults(found));
        return searchResultsRef.current;
      }

      const page = await searchPage(criteria, 0);
      if (seq !== searchSeq.current) return [];
      searchOffset.current = SEARCH_PAGE;
      setSearchHasMore(page.full);
      applySearchResults(orderSearchResults(page.mails));
      return searchResultsRef.current;
    },
    [applySearchResults, liveMails, mailAccounts, mode, notify, offline, searchPage],
  );

  const loadMoreSearch = useCallback(async (): Promise<Mail[]> => {
    const criteria = searchCriteria.current;
    if (!criteria || mode !== "api" || offline) return searchResultsRef.current;
    const seq = searchSeq.current;
    const page = await searchPage(criteria, searchOffset.current);
    if (seq !== searchSeq.current) return searchResultsRef.current;
    searchOffset.current += SEARCH_PAGE;
    setSearchHasMore(page.full);
    applySearchResults(orderSearchResults([...searchResultsRef.current, ...page.mails]));
    return searchResultsRef.current;
  }, [applySearchResults, mode, offline, searchPage]);

  return {
    mapSearchResults, searchResults, searchMails, loadMoreSearch, searchHasMore,
  };
}
