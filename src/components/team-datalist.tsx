import { allAssignablePeople } from "@/lib/team";
import { usePrefs } from "@/lib/prefs";

export function TeamDatalist({ id }: { id: string }) {
  const prefs = usePrefs();
  return (
    <datalist id={id}>
      {allAssignablePeople(prefs).map((person) => (
        <option
          key={`${person.isMe ? "me" : "member"}:${person.name}`}
          value={person.name}
          label={person.isMe ? `${person.name} (Moi)` : person.scope || undefined}
        />
      ))}
    </datalist>
  );
}
