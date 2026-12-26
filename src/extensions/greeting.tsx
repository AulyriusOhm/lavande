import { useEffect, useState } from "react";
import { errorText } from "@/lib/api";
import { defineExtension, type Invoke } from "./sdk";

type Greeting = { name: string; message: string };
type Actions = {
  read: { input: Record<string, never>; output: Greeting };
  greet: { input: { name: string }; output: Greeting };
};

function GreetingPanel({ invoke }: { invoke: Invoke<Actions> }) {
  const [greeting, setGreeting] = useState<Greeting>();
  const [error, setError] = useState("");
  useEffect(() => {
    invoke("read", {}).then(setGreeting).catch((reason) => setError(errorText(reason)));
  }, [invoke]);
  return (
    <form className="space-y-2" onSubmit={async (event) => {
      event.preventDefault();
      const name = String(new FormData(event.currentTarget).get("name"));
      setError("");
      try {
        setGreeting(await invoke("greet", { name }));
      } catch (reason) {
        setError(errorText(reason));
      }
    }}>
      {greeting && (
        <div className="flex flex-wrap gap-2">
          <input className="min-w-0 rounded-xl border border-line p-2" name="name" aria-label="Prénom"
            defaultValue={greeting.name} maxLength={64} required />
          <button className="focus-ring min-h-11 font-bold text-accent">Dire bonjour</button>
        </div>
      )}
      {greeting?.name && <p role="status">{greeting.message}</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export const greeting = defineExtension<Actions>("greeting", "Mémoriser un prénom sans appeler de service externe.", GreetingPanel);
