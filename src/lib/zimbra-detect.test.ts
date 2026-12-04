import { describe, expect, it } from "vitest";
import type { Account } from "@/lib/accounts";
import { hasZimbraAccount, isZimbraAccount, zimbraAccountOf } from "@/lib/zimbra";

const account = (over: Partial<Account>): Account =>
  ({
    id: "a",
    label: "A",
    email: "a@x.fr",
    provider: "custom",
    color: "#000",
    tone: 0,
    synced: "jamais",
    ...over,
  }) as Account;

describe("détection Zimbra réelle (#92)", () => {
  it("sonde confirmée prioritaire sur le type d'auth", () => {
    expect(isZimbraAccount(account({ zimbra: true }))).toBe(true);
    // Mot de passe mais sonde négative (imap.lanro.eu) : pas Zimbra.
    expect(isZimbraAccount(account({ oauth: false, zimbra: false }))).toBe(false);
    expect(isZimbraAccount(account({ oauth: true, zimbra: false }))).toBe(false);
  });

  it("repli « mot de passe » tant que la sonde n'a pas répondu", () => {
    expect(isZimbraAccount(account({ oauth: false }))).toBe(true);
    expect(isZimbraAccount(account({ oauth: true }))).toBe(false);
    expect(isZimbraAccount(undefined)).toBe(false);
  });

  it("hasZimbraAccount / zimbraAccountOf ignorent un compte mot de passe non Zimbra", () => {
    const accounts = [
      account({ id: "perso", oauth: false, zimbra: false }),
      account({ id: "gmail", oauth: true }),
    ];
    expect(hasZimbraAccount(accounts)).toBe(false);
    expect(zimbraAccountOf(accounts)).toBeNull();

    const withZimbra = [...accounts, account({ id: "pro", oauth: false, zimbra: true })];
    expect(hasZimbraAccount(withZimbra)).toBe(true);
    expect(zimbraAccountOf(withZimbra)?.id).toBe("pro");
  });
});