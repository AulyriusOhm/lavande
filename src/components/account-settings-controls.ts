import { useState } from "react";
import type { Account } from "@/lib/accounts";
import { errorText } from "@/lib/api";
import { EMPTY_TEAM_CONTEXT, teamContextOf, type AccountTeamContext, type TeamMember } from "@/lib/team";

export function useAccountPassword(updateAccountPassword: (id: string, password: string) => Promise<void>) {
  const [passwordAccount, setPasswordAccount] = useState<string | null>(null);
  const [passwordValue, setPasswordValue] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const changePassword = (value: string) => {
    setPasswordValue(value);
    setPasswordError(null);
  };
  const resetPassword = (accountId: string | null) => {
    setPasswordAccount(accountId);
    changePassword("");
    setPasswordVisible(false);
  };
  const cancelPasswordEdit = () => resetPassword(null);
  const togglePasswordEdit = (id: string) => resetPassword(passwordAccount === id ? null : id);
  const runUpdatePassword = async (id: string) => {
    if (!passwordValue) {
      setPasswordError("Saisis le nouveau mot de passe.");
      return;
    }
    setSavingPassword(true);
    setPasswordError(null);
    try {
      await updateAccountPassword(id, passwordValue);
      cancelPasswordEdit();
    } catch (failure) {
      setPasswordError(errorText(failure));
    } finally {
      setSavingPassword(false);
    }
  };
  return {
    passwordAccount, passwordValue, passwordVisible, savingPassword, passwordError,
    togglePasswordEdit, cancelPasswordEdit, changePassword, setPasswordVisible, runUpdatePassword,
  };
}

export function useTeamSettings(
  accounts: Account[],
  teamContext: Record<string, AccountTeamContext>,
  setTeamContext: (accountId: string, value: AccountTeamContext) => void,
  preferredAccount?: string,
) {
  const [teamAccount, setTeamAccount] = useState<string | null>(null);
  const teamTarget = accounts.find((item) => item.id === teamAccount)
    ?? accounts.find((item) => item.id === preferredAccount)
    ?? accounts[0]
    ?? null;
  const team = teamTarget ? teamContextOf({ teamContext }, teamTarget.id) : EMPTY_TEAM_CONTEXT;
  const updateTeam = (patch: Partial<AccountTeamContext>) => {
    if (teamTarget) setTeamContext(teamTarget.id, { ...team, ...patch });
  };
  const patchMember = (index: number, patch: Partial<TeamMember>) =>
    updateTeam({
      members: team.members.map((member, position) =>
        position === index ? { ...member, ...patch } : member,
      ),
    });
  const addMember = () => updateTeam({ members: [...team.members, { name: "", scope: "" }] });
  const removeMember = (index: number) =>
    updateTeam({ members: team.members.filter((_, position) => position !== index) });
  return { teamTarget, setTeamAccount, team, updateTeam, patchMember, addMember, removeMember };
}
