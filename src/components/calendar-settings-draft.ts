import { useState } from "react";
import type { ApiAccount, GoogleCalendar } from "@/lib/api";
import type { CalendarSourcesManager } from "@/lib/ics";

const EMPTY_CALDAV = { url: "", username: "", password: "" };

export function useCalendarDraft(sources: CalendarSourcesManager) {
  const [draftName, setDraftName] = useState("");
  const [draftTone, setDraftTone] = useState(0);
  const [draftUrl, setDraftUrl] = useState("");
  const [caldav, setCaldav] = useState(EMPTY_CALDAV);
  const [caldavHref, setCaldavHref] = useState("");
  const [caldavAccount, setCaldavAccount] = useState("");
  const [accountHref, setAccountHref] = useState("");
  const draft = { name: draftName, tone: draftTone };

  const addCalendar = () => {
    if (sources.addLocal(draft)) setDraftName("");
  };
  const addIcsFromUrl = async () => {
    if (await sources.subscribeIcs({ ...draft, url: draftUrl })) {
      setDraftName("");
      setDraftUrl("");
    }
  };
  const addIcsFromFile = async (file: File) => {
    if (await sources.importIcsFile({ ...draft, file })) setDraftName("");
  };
  const addCaldav = async () => {
    if (await sources.addCaldav({ ...caldav, ...draft, calendarHref: caldavHref })) {
      setDraftName("");
      setCaldav(EMPTY_CALDAV);
      setCaldavHref("");
    }
  };
  const addAccountCalendar = async () => {
    const account = sources.accounts.find((entry) => entry.id === caldavAccount);
    if (!account) return;
    if (await sources.addCaldavFromAccount(account, { ...draft, calendarHref: accountHref })) {
      setDraftName("");
      setCaldavAccount("");
      setAccountHref("");
    }
  };
  const addGoogleCalendar = async (account: ApiAccount, calendar: GoogleCalendar) => {
    if (await sources.addGoogle(account, calendar, draft)) setDraftName("");
  };

  return {
    draftName, setDraftName, draftTone, setDraftTone, draftUrl, setDraftUrl,
    caldav, setCaldav, caldavHref, setCaldavHref, caldavAccount, setCaldavAccount, accountHref, setAccountHref,
    addCalendar, addIcsFromUrl, addIcsFromFile, addCaldav, addAccountCalendar, addGoogleCalendar,
  };
}
