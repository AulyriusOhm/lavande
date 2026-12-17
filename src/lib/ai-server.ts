import { mailApi } from "@/lib/api";
import { isRemote } from "@/lib/connection";

/** Vrai quand l'IA et ses réglages sont portés par `lavande-server` (webmail ou poste appairé). */
export function aiServerMode(): boolean {
  return mailApi.webmail || isRemote();
}
