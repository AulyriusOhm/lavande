import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GuestFreeBusy } from "@/components/guest-free-busy";
import type { ZimbraFreeBusyUser } from "@/lib/api";

vi.stubEnv("VITE_MAIL_BACKEND", "local");

const reply = (payload: unknown) =>
  ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }) as unknown as Response;

const BUSY: ZimbraFreeBusyUser[] = [
  {
    email: "camille@exemple.tld",
    slots: [{ start: new Date("2026-03-15T14:30:00").getTime(), end: new Date("2026-03-15T15:30:00").getTime(), status: "busy" }],
  },
];

const FREE: ZimbraFreeBusyUser[] = [{ email: "camille@exemple.tld", slots: [] }];

const panel = () => screen.getByTestId("guest-free-busy");

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("VITE_MAIL_BACKEND", "local");
});

describe("disponibilités des invités · créneau modifié", () => {
  it("relit les disponibilités quand la date ou les invités changent", async () => {
    const fetchMock = vi.fn(async () => reply(BUSY));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(
      <GuestFreeBusy accountId="pro" attendees={["camille@exemple.tld"]} date="2026-03-15" start="14:00" end="15:00" />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Disponibilités des invités" }));
    await waitFor(() => expect(panel().textContent).toContain("occupé"));

    fetchMock.mockImplementation(async () => reply(FREE));
    rerender(
      <GuestFreeBusy accountId="pro" attendees={["camille@exemple.tld"]} date="2026-03-16" start="09:00" end="10:00" />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [, secondInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(String(secondInit.body))).toMatchObject({
      from: new Date("2026-03-16T09:00:00").getTime(),
      to: new Date("2026-03-16T10:00:00").getTime(),
    });
    await waitFor(() => expect(panel().textContent).toContain("libre"));
    expect(panel().textContent).not.toContain("occupé");
  });
});
