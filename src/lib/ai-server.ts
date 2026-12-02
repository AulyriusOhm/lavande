import { mailApi } from "@/lib/api";
import { isRemote } from "@/lib/connection";

/**
 * Le serveur calcule l'IA et tient ses réglages : webmail, et poste appairé en
 * mode remote (le transport du démon route alors vers `lavande-server`). Ces
 * deux modes partagent `/api/ai/*` et le worker qui les fait tourner ; seul le
 * mode classique (démon local, coquille Tauri) calcule sur l'appareil.
 */
export function aiServerMode(): boolean {
  return mailApi.webmail || isRemote();
}
