# Plan de correction UI/UX — Guide d'exécution autonome pour LLM

> **Document source** : [AUDIT_UI_USER_STORIES.md](./AUDIT_UI_USER_STORIES.md) (10 décembre 2026, `v0.9.10`)  
> **Objectif** : Spécification technique exhaustive permettant à un agent / LLM de corriger **les 79 constats** de l'audit UI/UX lot par lot (`P0` → `P3`), sans ambiguïté, sans régression et avec tests automatisés.

---

## 0. Contexte, invariants & protocole d'exécution

### 0.1 Stack & architecture front
- **Front** : React 19 · TypeScript · Vite 7 · Tailwind CSS v4 (`@theme inline` dans `src/index.css`) · `motion/react` · `lucide-react` · TipTap (`src/components/ui/rich-editor.tsx`).
- **Hôtes** : Desktop Tauri v2 (`src/desktop/*`), Mobile Android Tauri v2 (`src/mobile/phone-app.tsx` + `src/screens/*`), Webmail (`npm run build:webmail`, même UI responsive).
- **Modes d'exécution** : local (`lavande-maild`), serveur distant (`isRemote()`), webmail (`isWebmail()`), démo, distribution (`VITE_DISTRIBUTION === "1"`).

### 0.2 Helpers partagés à réutiliser (NE PAS réimplémenter)
- `PgpNotice` : `src/components/ui/pgp-badge.tsx:82` — `PgpNotice({ status, className })`
- `messagePgpStatus` : `src/lib/pgp.ts:96` — calcule `{ kind: "verified" | "unverified" | "invalid" | ... }`
- `DetachedMailSnapshot` : `src/lib/mail-window-bus.ts:4`
- `useEscapeLayer` : `src/desktop/escape.ts:7` — `useEscapeLayer(active: boolean, run: () => void)` (pile LIFO sur PC/Webmail)
- `useBackLayer` : `src/lib/back.ts:7` — `useBackLayer(active: boolean, run: () => void)` (bouton Retour matériel Android)
- `Switch` & `ToggleRow` : `src/components/ui/primitives.tsx:99, 122` (intègre une zone tactile 44×44 px)
- `SignatureEditor` : `src/components/signature-editor.tsx:36`
- `visibleKanbanStates`, `columnLabelFor` : `src/lib/kanban.ts:120, 125`
- `applySystemBars` : `src/lib/system-bars.ts`

### 0.3 Règles impératives (à respecter sur chaque commit)
1. **Jamais** de `window.confirm`, `window.alert` ou `window.prompt`.
2. **Toujours** tutoyer l'utilisateur dans toute nouvelle microcopy française (`tu / ton / tes`), zéro jargon technique de dev (`démon`, `lavande-server`, `mode remote`, `scripts/mail-service.sh`).
3. **Cibles tactiles Mobile** : tout bouton / puce / contrôle cliquable en vue mobile ou composant partagé (`variant="mobile"` ou `max-sm:`) doit faire au moins `44×44 px` (`min-h-11` / `size-11`).
4. **Modales & feuilles** : toute modale ou sheet doit utiliser `bg-scrim` (cf. `P0-2`), `role="dialog"`, `aria-modal="true"`, `useEscapeLayer` ET `useBackLayer`, et un focus trap clavier (cf. `P1-2`).
5. **Un commit propre par sous-lot ou par lot** — ne jamais mélanger des refactorings non demandés.
6. **Validation obligatoire avant de clore chaque lot** :
   ```bash
   npx tsc --noEmit
   npm run typecheck:tests
   npx vitest run <fichiers_tests_impactes>
   npm run build
   npm run build:webmail
   ```
   En fin de session (avant livraison finale) : lancer la suite complète `npx vitest run`.

---

## LOT P0 — Sécurité, confiance, bugs bloquants & non-perte de données

> **Priorité absolue**. Chaque ticket de ce lot corrige un bug critique, une faille visuelle de sécurité ou un risque de perte de données utilisateur.

---

### P0-1 · Bandeau PGP trompeur sur Desktop & fenêtre détachée (`US-3.1`)
- **Fichiers** :
  - `src/desktop/inbox.tsx:4047-4064`
  - `src/desktop/mail-reader-page.tsx:354-365`
  - Référence correcte : `src/screens/message-screen.tsx:257, 779-789`
- **Bug actuel** : Les deux fichiers testent uniquement `mail.pgp !== "none"` et affichent systématiquement un bandeau vert émeraude *« Signature vérifiée »* (même si la signature est invalide ou de clé inconnue), avec en plus `shortFingerprint(myKey.fingerprint)` (notre clé au lieu de celle de l'expéditeur).
- **Correction exacte** :
  1. Importer `PgpNotice` (`@/components/ui/pgp-badge`) et `messagePgpStatus` (`@/lib/pgp`).
  2. Calculer `const pgpStatus = messagePgpStatus(mail);` et remplacer les blocs hardcodés par :
     ```tsx
     {pgpStatus.kind !== "none" ? <PgpNotice status={pgpStatus} className="mb-3" /> : null}
     ```
  3. Dans `src/lib/mail-window-bus.ts` (`DetachedMailSnapshot`), vérifier que tous les champs PGP nécessaires à `messagePgpStatus` (`pgp`, `pgpVerified`, `pgpSigner`, `pgpError`, etc.) sont bien inclus dans le snapshot passé à `DesktopMailPage`.
- **Tests** : `src/desktop/pgp-banner.test.tsx` — ajouter des tests vérifiant qu'un mail `pgp: "signed"` non vérifié ou invalide n'affiche **jamais** « Signature vérifiée » en vert sur Desktop ni sur `DesktopMailPage`.
- **Critère d'acceptation** : Rendu PGP strictement identique entre Mobile, Desktop et Fenêtre détachée pour les 3 états (`verified`, `unverified`, `invalid`).

---

### P0-2 · Backdrops en `bg-ink/25` → voile blanc laiteux en Sombre/AMOLED (`US-6.3`) + `bg-tint` inexistant (`US-6.5`)
- **Fichiers** :
  - `src/index.css` (`:root`, `.dark`, `.dark.amoled`, `@theme inline`)
  - 17 occurrences `bg-ink/25` ou `bg-ink/30` sur des backdrops :
    `src/components/backend-status.tsx:107,130`, `src/components/devices-settings.tsx:77`, `src/components/mcp-approval.tsx:24`, `src/components/shortcuts-overlay.tsx:33`, `src/components/category-manager-sheet.tsx:361`, `src/components/mail-context-menu.tsx:153`, `src/desktop/search.tsx:155`, `src/desktop/desktop-shell.tsx:349,372`, `src/desktop/inbox.tsx:2676,4339`, `src/desktop/calendar.tsx:1877`, `src/desktop/planning.tsx:1420`, `src/screens/event-detail-sheet.tsx:196`, `src/screens/planning-screen.tsx:550`, `src/screens/compose-screen.tsx:1159`.
  - 4 occurrences de classes inexistantes `bg-tint` / `hover:bg-tint-hover` :
    `src/components/backup-settings.tsx:67,567,701`, `src/components/migration-wizard.tsx:255`.
- **Correction exacte** :
  1. Dans `src/index.css`, ajouter le token `--scrim` :
     - `:root` : `--scrim: rgba(27, 21, 35, 0.28);`
     - `.dark` : `--scrim: rgba(0, 0, 0, 0.58);`
     - `.dark.amoled` : `--scrim: rgba(0, 0, 0, 0.74);`
     - `@theme inline` : `--color-scrim: var(--scrim);`
  2. Remplacer les 17 `bg-ink/25` / `bg-ink/30` de backdrops par `bg-scrim` (garder `backdrop-blur-*` si présent).
  3. Remplacer `bg-tint/50`, `bg-tint/35`, `bg-tint/45` par `bg-surface-2/60` et `hover:bg-tint-hover/40` par `hover:bg-surface-2/70`.
  4. Vérifier par `grep -rn "bg-tint" src/` qu'il reste 0 occurrence.
- **Critère d'acceptation** : En `.dark` et `.dark.amoled`, les backdrops assombrissent réellement le fond ; les encarts Sauvegarde/Migration ont un fond visible.

---

### P0-3 · Événements « Journée entière » bloqués sur PC et impossibles à créer sur Mobile (`US-5.1`)
- **Fichiers** :
  - `src/desktop/calendar.tsx:1716-1717, 1761, 1930-1980`
  - `src/screens/new-event-sheet.tsx:66, 269-290`
- **Bug actuel** :
  - Sur PC (`NewEventForm`), `invalid = !title.trim() || end <= start || missingCaldavHref` bloque dès que `start === ""` et `end === ""` (`"" <= ""` est `true`).
  - Sur Mobile (`NewEventSheet`), `allDay` est uniquement dérivé de `Boolean(event) && !event?.start`, sans contrôle interactif.
- **Correction exacte** :
  1. Ajouter un état `const [allDay, setAllDay] = useState<boolean>(() => Boolean(initial && !initial.start));` dans `NewEventForm` (PC) et `NewEventSheet` (Mobile).
  2. Afficher un `ToggleRow` ou `Switch` « Journée entière » juste au-dessus des champs d'heure.
  3. Lorsque `allDay === true` :
     - Masquer (ou désactiver) les champs heure de début / heure de fin / durée.
     - Exempter `end <= start` dans `invalid` : `const invalid = !title.trim() || (!allDay && end <= start) || missingCaldavHref;`.
     - À la soumission, envoyer `start: ""` et `end: ""` (ou `undefined` selon le type `CalendarEvent` existant — vérifier le format attendu par `addEvent`/`updateEvent` et CalDAV).
  4. Lorsque l'utilisateur désactive `allDay` alors que `start`/`end` sont vides, réinitialiser `start` à `"09:00"` et `end` à `"10:00"`.
- **Tests** : `src/desktop/calendar.test.tsx` & `src/screens/new-event-sheet.test.tsx` — tester création et édition d'un événement journée entière.

---

### P0-4 · Contrôles factices ou morts sur Mobile (`US-6.1`, `US-6.2`, `US-5.2`)
- **Ticket A — « Aperçu du texte » notifications (`US-6.1`)** :
  - Fichier : `src/screens/settings-screen.tsx:275, 1318-1358`.
  - Action : Vérifier si `Prefs` (`src/lib/prefs.tsx`) ou le backend Android/push supporte `notificationPreview: "always" | "unlocked" | "never"`.
    - **Si le backend ne le lit pas encore** : retirer temporairement ce bloc factice de `settings-screen.tsx` (et mettre à jour le test `settings-notifications.test.tsx` si besoin) afin de ne pas créer un faux sentiment de confidentialité.
    - **Si le backend le supporte** : persister dans `usePrefs()` et synchroniser.
- **Ticket B — Éditeur de signatures absent sur Mobile (`US-6.2`)** :
  - Fichier : `src/screens/settings-screen.tsx:187, 546-549`.
  - Référence PC : `src/desktop/settings.tsx:1742-1772`.
  - Action : Importer `SignatureEditor` depuis `@/components/signature-editor`. Remplacer le `<span>` inerte « Signature e-mail » par un vrai bouton (ou une carte / sous-vue drill-in dans le groupe `comptes`) qui ouvre `<SignatureEditor />` pour le compte sélectionné (avec sélecteur de compte si plusieurs comptes).
- **Ticket C — Bouton mort « Rattacher un mail » (`US-5.2`)** :
  - Fichier : `src/screens/task-screen.tsx:400-406`.
  - Action : Retirer ce bouton non branché (ou afficher un texte neutre « Aucun mail lié » sans icône d'action ni `<button>` inerte).
- **Tests** : `src/screens/settings-notifications.test.tsx`, `src/screens/settings-navigation.test.tsx`, `src/screens/planning-screen.test.tsx`.

---

### P0-5 · Mode vertical (portrait) PC : tiroir bloqué ouvert (`US-2.1`) & `SelectionBar` mal placée (`US-2.2`)
- **Fichiers** :
  - `src/desktop/inbox.tsx:1616, 2760-2922, 2996-3002, 3347, 3514-3527`
  - `src/desktop/selection-bar.tsx:61`
- **Correction exacte** :
  1. Enregistrer `useEscapeLayer(portrait && portraitDrawerOpen, () => setPortraitDrawerOpen(false));` dans `DesktopInbox`.
  2. Dans tous les `onClick` de sélection de compte, dossier, dossier masqué ou boîte unifiée du tiroir `<aside>` (lignes ~2800, 2810, 2895, 2916), ajouter `if (portrait) setPortraitDrawerOpen(false);`.
  3. Dans `src/desktop/selection-bar.tsx`, ajouter une prop optionnelle `bottomClass?: string` (défaut `"bottom-24"`). Dans `src/desktop/inbox.tsx`, passer `bottomClass={portrait && Boolean(mail) ? "bottom-3" : "bottom-24"}` et ajuster le padding bas de `listRef` (`pb-16` quand `portrait && Boolean(mail)` au lieu de `pb-[104px]`).
- **Tests** : `src/desktop/ui-refonte.test.tsx` & `src/desktop/inbox-selection.test.tsx` — vérifier fermeture du tiroir au clic et sur `Escape`, et classe `bottom-3` de `SelectionBar` en portrait avec mail ouvert.

---

### P0-6 · Fenêtre de lecture détachée : alertes sécurité phishing / injection IA (`US-3.2`)
- **Fichiers** :
  - `src/lib/mail-window-bus.ts` (`DetachedMailSnapshot`)
  - `src/desktop/inbox.tsx` (construction du snapshot à l'ouverture de fenêtre détachée)
  - `src/desktop/mail-reader-page.tsx:253-324, 404-464`
- **Correction exacte** :
  1. Ajouter dans `DetachedMailSnapshot` : `phishingAlert?: boolean`, `promptInjectionAlert?: boolean`, `pgpLocked?: boolean`, `securityReason?: string`.
  2. Renseigner ces champs lors de l'envoi du snapshot depuis `DesktopInbox`.
  3. Dans `DesktopMailPage` :
     - Afficher les bandeaux d'alerte phishing / injection de prompt / `pgpLocked` (en factorisant si possible le rendu partagé avec `DesktopInbox`).
     - Passer `injectionWarning={Boolean(snapshot.promptInjectionAlert)}` à `<SelectionPromptBar />` (ligne 305).
- **Tests** : `src/desktop/multi-mail-and-ai.test.tsx` — vérifier que `injectionWarning` et les alertes s'affichent dans `DesktopMailPage`.

---

### P0-7 · Protection contre la perte de données accidentelle (`US-4.2`, `US-4.6`, `US-6.6`, `US-1.6`)
1. **Cc / Cci dans `ComposeScreen` (`US-4.2`)** — `src/screens/compose-screen.tsx:638-667` :
   - Ne **plus** appeler `update({ cc: "" })` / `update({ cci: "" })` lors du repli (`setShowCc(false)` / `setShowCci(false)`).
   - Afficher un point/compteur discret sur le bouton `Cc` / `Cci` si le champ est replié mais non vide (pour signaler qu'il contient des destinataires).
   - Ajouter un petit bouton `×` « Vider » à l'intérieur du champ si l'utilisateur veut explicitement effacer.
2. **Pilule de brouillon réduit (`US-4.6`)** — `src/desktop/compose.tsx:273-296, 361-370` & `src/mobile/phone-app.tsx:655-662` :
   - Lorsque l'utilisateur clique `×` sur la pilule réduite et que le brouillon est non vide (`hasDraftContent(draft)`), sauvegarder automatiquement en brouillon (ou rouvrir le compose sur `confirmClose`) au lieu de jeter le texte silencieusement.
   - Ajouter `role="dialog" aria-label="Rédaction"` sur la fenêtre flottante `desktop-compose` (`compose.tsx:284-296`).
3. **Suppression d'archive `.lavande` (`US-6.6`)** — `src/components/backup-settings.tsx:438-449, 1125-1132` :
   - Introduire `const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null);`.
   - Au 1er clic sur la corbeille, afficher inline deux boutons `Confirmer` / `Annuler` (pattern identique à `src/screens/pgp-screen.tsx:343-364`).
4. **Déconnexion du serveur (`US-1.6`)** — `src/components/server-connection.tsx:170-198` :
   - Exiger une confirmation en 2 temps (`confirmDisconnect` → « Confirmer la déconnexion (redémarre l'app) » + « Annuler ») avant `disconnectFromServer()`.
   - Reformuler les badges techniques : `remote · serveur` → `Connecté au serveur`, `local · démon embarqué` → `Mode local`.
- **Tests** : `src/screens/compose-screen.test.tsx`, `src/desktop/compose-close.test.tsx`, `src/components/backup-settings.test.tsx`, `src/components/server-connection.test.tsx`.

---

## LOT P1 — Design System, Z-index, Modales unifiées & Accessibilité clavier/tactile

> Ce lot pose des fondations propres qui éliminent d'un coup toute une classe de bugs transverses.

---

### P1-1 · Échelle `z-index` centralisée (`US-6.4`)
- **Fichier** : `src/index.css` (`:root`) + composants overlays.
- **Échelle cible** :
  ```css
  --z-sticky: 20;
  --z-banner: 35;      /* BackendBanner, ReadOnlyBanner */
  --z-sheet: 45;       /* Sheets mobiles, tiroirs */
  --z-modal: 60;       /* Modales standard (CategoryManager, Devices, Update, Dialogs) */
  --z-alert: 70;       /* Alertes prioritaires (TotpPopup, ReauthPopup, McpApproval) */
  --z-menu: 80;        /* AnchoredMenu, MailContextMenu */
  --z-toast: 90;       /* Notice / toasts (toujours visibles au-dessus des sheets & modales) */
  ```
- **Actions** :
  1. Passer `src/components/ui/notice.tsx:42` de `z-[44]` à `z-[90]`.
  2. Passer `BackendBanner` / `ReadOnlyBanner` (`src/components/backend-status.tsx:17,167`) de `z-[60]` à `z-[35]`.
  3. Passer `CategoryManagerSheet` (`src/components/category-manager-sheet.tsx:356`) de `z-50` à `z-[60]`.
  4. Passer `TotpPopup` (`src/components/totp-popup.tsx:65`), `ReauthPopup`, `McpApprovalDialog` à `z-[70]`.
  5. Passer `AnchoredMenu` / `MailContextMenu` à `z-[80]`.

---

### P1-2 · Composant `ModalDialog` unifié + Focus Trap + `Escape`/`Back` (`US-6.8`, `US-3.4`, `US-4.3`, `US-5.13`, `US-5.17`)
- **Nouveau fichier recommandé** : `src/components/ui/modal-dialog.tsx` (ou hook `useFocusTrap(containerRef, active)`).
- **Contrat minimal du hook `useFocusTrap`** :
  1. À l'activation (`active === true`), mémoriser `document.activeElement` (`previousFocus`), puis focaliser le 1er élément focalisable (ou le conteneur `tabIndex={-1}`).
  2. Intercepter `Tab` / `Shift+Tab` pour boucler entre le premier et le dernier élément focalisable du conteneur.
  3. À la fermeture (`active === false` ou démontage), restaurer le focus sur `previousFocus` s'il est encore dans le DOM.
- **Composants à brancher** :
  - `src/components/category-manager-sheet.tsx:146,353` : ajouter `useEscapeLayer(open, onClose)` + `useFocusTrap`.
  - `src/components/devices-settings.tsx:63` : ajouter `useBackLayer(open, onClose)` + `useFocusTrap`.
  - `src/components/backend-status.tsx:61` : activer `useEscapeLayer` et `useBackLayer` pour `dialog` ET `sheet` + `useFocusTrap`.
  - `src/components/mcp-approval.tsx:11-76` : ajouter `useEscapeLayer`, `useBackLayer` + `useFocusTrap`.
  - `src/components/shortcuts-overlay.tsx:7-83` : ajouter `useEscapeLayer`, `useFocusTrap`.
  - `src/screens/assist-sheet.tsx:14-70` (`Sheet` utilisé par `ReplySuggestSheet` et `RewriteSheet`) : ajouter `useEscapeLayer(open, onClose)`, `useBackLayer(open, onClose)`, `role="dialog"`, `aria-modal="true"`, `useFocusTrap` (résout le bug où `Escape` réduisait tout `DesktopCompose`).
  - `src/mobile/phone-app.tsx:723-746` & `src/components/selection-ai.tsx:139-163, 289-309` (`SelectionPromptBar` & `AiActionPlanPanel`) : sur mobile, ajouter un backdrop `bg-scrim` fermant au tap, `role="dialog" aria-modal="true"`, `pb-[calc(env(safe-area-inset-bottom,0px)+1rem)]`, `useBackLayer`, et boutons `max-sm:min-h-11 max-sm:min-w-11`.
  - `src/screens/event-detail-sheet.tsx:37-43, 190-239` : ajouter `useEscapeLayer(true, () => confirming ? setConfirming(false) : onClose())`, `useBackLayer`, et entourer `await onDelete(event)` d'un `try { ... } catch (err) { setError(...); } finally { setDeleting(false); }`.
  - `src/desktop/planning.tsx:932-948, 1387-1430` (`NewTaskDialog` & `Panel`) : remplacer `window.addEventListener("keydown")` par `useEscapeLayer(true, onClose)`, ajouter `max-h-[calc(100%-32px)] max-w-[calc(100%-32px)] overflow-y-auto` sur `NewTaskDialog`, et `role="dialog" aria-label={label}` + focus initial sur `Panel`.

---

### P1-3 · Accessibilité clavier & WAI-ARIA (`US-4.4`, `US-3.3`, `US-2.6`, `US-5.5`, `US-5.8`, `US-6.11`)
1. **`RichEditor` (`US-4.4`)** — `src/components/ui/rich-editor.tsx:209, 287-303, 378-410` :
   - Accepter `id?: string` et `ariaLabel?: string` en props et les injecter dans `editorProps.attributes` (`id: id ?? "compose-body"`, `"aria-label": ariaLabel ?? "Message"`).
   - Dans le popover de lien (`l. 389`) : appeler `event.stopPropagation()` sur `Escape` (ou utiliser `useEscapeLayer(linkOpen, () => setLinkOpen(false))`).
   - Dans `applyLink` (`l. 302`) : si `editor.state.selection.empty`, insérer `<a href={href}>{href}</a>` via `editor.chain().focus().insertContent(...)` au lieu d'un `setLink` sans effet.
2. **Onglets multi-mails (`US-3.3`)** — `src/desktop/inbox.tsx:3585-3645` :
   - Sortir le bouton de fermeture `×` hors du `role="tab"` (ex. wrapper `<div className="flex items-center">` contenant `<button role="tab" aria-selected={active} tabIndex={active ? 0 : -1} ...>` + `<button aria-label="Fermer l'onglet" className="size-6 ...">`).
   - Gérer `ArrowLeft`, `ArrowRight`, `Home`, `End` sur le conteneur `role="tablist"`.
3. **Recherche globale PC (`US-2.6`)** — `src/desktop/search.tsx:132-144, 350-366` :
   - Dans `onPanelKeyDown`, n'intercepter `Enter` que si `event.target instanceof HTMLInputElement`.
   - Après `mailAction("archive" | "delete", ...)` depuis un résultat, retirer immédiatement l'entrée du state local `results` (`setResults((prev) => prev.filter((m) => m.id !== target.id))`).
4. **Suppression des `<button>` imbriqués dans `<div role="button">`** :
   - `src/desktop/calendar.tsx:290-354` (`MonthView`) : remplacer `<div role="button">` par un `<div>` neutre avec un `<button>` sur l'en-tête/numéro du jour.
   - `src/desktop/planning.tsx:791-916` (`TaskCard`) : retirer `role="button"` du wrapper ; placer un `<button>` sur le titre/corps principal, ajouter une action clavier « Colonne précédente » (quand `prevState` existe), et rendre les actions visibles sur `@media (hover: none)` (ex. `[@media(hover:none)]:opacity-100`).
   - `src/screens/planning-screen.tsx:323-494` : même séparation des boutons imbriqués, gérer `Space` en plus de `Enter`, ajouter `Escape` sur la sheet d'état (`l. 544-583`) et filtrer `suggestions` sur `s.kind !== "event"`.
5. **Restaurer le focus clavier sur les champs `outline-none` (`US-6.11`)** :
   - Sur `environments-settings.tsx`, `antispam-settings.tsx`, `local-auth-settings.tsx`, `webmail-auth-gate.tsx` : supprimer `outline-none` ou ajouter `focus-ring`.
   - Sur les inputs borderless (`compose-screen.tsx:614,634,681,699,758`, `search-screen.tsx:116`, `desktop/search.tsx:184`, `assist-sheet.tsx:192`) : poser `focus-within:ring-2 focus-within:ring-accent focus-within:ring-offset-1` sur le conteneur parent.
6. **`aria-current` (`US-2.10`)** :
   - `src/desktop/dock.tsx:61`, `src/components/dock.tsx:86`, `src/desktop/inbox.tsx:376` : remplacer `aria-current={isActive}` par `aria-current={isActive ? "page" : undefined}`.

---

### P1-4 · Cibles tactiles ≥ 44 px sur Mobile (`US-6.7`, `US-3.9`, `US-5.14`, `US-5.20`, `US-5.21`, `US-6.16`)
- **Règle** : Sur mobile (`variant="mobile"` ou `max-sm:`), garantir `min-h-11` (44 px) et `min-w-11` sur les boutons icônes.
- **Fichiers & ajustements précis** :
  - `src/components/environments-settings.tsx` : remplacer le switch maison (`l. 37`) par `Switch` de `@/components/ui/primitives` ; passer pastilles couleur (`l. 277,324`), boutons supprimer (`l. 292,627`), jours (`l. 645`) et chips (`l. 378,396,458,476,559`) à `max-sm:min-h-11 max-sm:min-w-11` (ou `min-h-11` quand `variant="mobile"`).
  - `src/components/antispam-settings.tsx:64,199,211,371` : utiliser `Switch` de `primitives.tsx` et `max-sm:min-h-11` sur Tester / seuils.
  - `src/screens/settings-screen.tsx:1541,1603,1632,1697,1710,1782,1811,1945,2086,2234,2536,2597,2687,2708,2832` : passer `min-h-9`/`min-h-10`/`py-1` à `min-h-11`.
  - `src/screens/pgp-screen.tsx:351,359,553`, `src/components/devices-settings.tsx:264`, `src/components/backup-settings.tsx:720,732`, `src/components/update-popup.tsx:17-18` : `min-h-11` en mobile.
  - `src/components/invitation-banner.tsx:180-197` : `max-sm:min-h-11` + `aria-pressed={mine?.partstat === status}` sur les boutons RSVP.
  - `src/components/message-tags.tsx:163-245` : `max-sm:min-h-11` sur « Étiqueter » et pastilles, gérer `Enter` sur l'input de création et `Escape` + clic extérieur pour fermer le popover.
  - `src/components/event-suggestion-row.tsx:33-93` : passer les actions (`Accepter`, `Ignorer`, `Ouvrir le mail`) sur une seconde ligne sous le texte et `min-h-11 min-w-11` sur le bouton Mail.
  - `src/screens/new-event-sheet.tsx:168,275-285`, `src/screens/new-task-sheet.tsx:74,134`, `src/screens/task-screen.tsx:179,216,234`, `src/components/assignee-picker.tsx:32`, `src/components/guest-free-busy.tsx:115-128`, `src/mobile/phone-app.tsx:922-929` : `min-h-11` sur tous les boutons/puces mobiles + `aria-label` sur `<input type="time">` dans `NewEventSheet`.

---

## LOT P2 — Parité PC / Mobile, Fiabilité fonctionnelle & Parcours clés

---

### P2-1 · Onboarding & Connexion (`US-1.1`, `US-1.2`, `US-1.4`, `US-1.5`, `US-1.7`, `US-1.8`)
1. **`ConnectScreen` OAuth2 (`US-1.1`, `US-1.4`, `US-1.5`)** — `src/screens/connect-screen.tsx` :
   - Si `preset.authHint === "google" || preset.authHint === "microsoft"`, replier les champs `Identifiant`/`Mot de passe` + bouton `Prévisualiser les dossiers` dans un `<details>` / accordéon fermé « Connexion manuelle (mot de passe d'application) » et faire du bouton OAuth2 le CTA principal (y compris sur `Entrée` dans le champ e-mail).
   - Étape 1 du stepper (`l. 783`) : `done: step === "folders" || (email.trim().includes("@") && Boolean(imapHost.trim()))`.
   - Compte mot de passe (`l. 664-671`, `src/lib/store.tsx:3462`) : passer le périmètre choisi à `createAccount` (ou appeler `setAccountPerimeter` avant la sync initiale) afin qu'un compte avec « Mails » décoché ne lance pas de sync mail, et afficher le même court écran de confirmation que OAuth2.
2. **`WebmailAuthGate` (`US-1.2`)** — `src/components/webmail-auth-gate.tsx:319-338` :
   - Afficher un état de chargement (spinner + « Génération du QR code… ») tant que `payload === null && !error`.
3. **`ReauthPopup` (`US-1.7`)** — `src/components/reauth-popup.tsx:45-123` :
   - Ajouter `const [busy, setBusy] = useState(false);` au clic « Se reconnecter » et afficher un compte à rebours basé sur `device.expiresAt`.
4. **`MigrationWizard` (`US-1.8`)** — `src/components/migration-wizard.tsx:214,264-288,453` :
   - Ajouter `aria-pressed`, `focus-ring`, `role="alert"` sur les erreurs et mentionner le redémarrage automatique sur le texte des CTA finaux.

---

### P2-2 · Boîte de réception, Recherche & Nettoyage (`US-2.3`, `US-2.4`, `US-2.5`, `US-2.7`, `US-2.8`, `US-2.9`)
1. **PC paysage `<= 1099 px` (`US-2.3`)** — `src/desktop/inbox.tsx:2760-2937, 3050-3092` :
   - Lorsque `!portrait && tier !== "wide"`, exposer le bouton menu ouvrant le tiroir latéral (identique au mode portrait) afin que `DesktopEnvironmentBar`, `EmptyTrashButton`, `HiddenFoldersRail` et `OutboxBadge` restent accessibles.
2. **Mobile `MobileEnvironmentPill` (`US-2.4`)** — `src/screens/inbox-screen.tsx:786, 1771-1819` :
   - Afficher `MobileEnvironmentPill` (version compacte) dans `barRef` lorsqu'un environnement est activé, afin qu'il reste accessible après repli du hero et dans tous les dossiers.
3. **Recherche Mobile (`US-2.5`)** — `src/screens/search-screen.tsx:50-57, 230-266` :
   - Appeler `commitRecent(trimmed)` avant `onOpen(thread.primary)`.
   - Transformer chaque ligne de `scope === "Contacts"` en `<button>` qui filtre la recherche sur `from:${contact.email}` (ou ouvre la liste filtrée).
   - Brancher `searchHasMore` + bouton « Charger plus » (`loadMoreSearch`) comme dans `DesktopSearch:373-382`, et `autoFocus` sur l'input.
4. **`CategoryManagerSheet` (`US-2.7`)** — `src/components/category-manager-sheet.tsx:327-337, 428-430, 456-463, 684-704` :
   - Ajouter une confirmation 2 temps avant `handleDelete`, appeler `setChanged(true)` après suppression, masquer le slug technique `cat.id`, et différencier les icônes des 3 `ToggleRow` (ex. `Filter`, `BellOff`, `Sparkles`).
5. **`CleanupScreen` (`US-2.8`)** — `src/desktop/inbox.tsx:1819-1827`, `src/screens/inbox-screen.tsx:430-438`, `src/screens/cleanup-screen.tsx:423,635,685` :
   - Passer les vrais `reviews` et `protectedSenders` au calcul de `cleanupCount` pour synchroniser le badge.
   - Désactiver ou masquer le bouton « Analyser 50 mails plus anciens » (ou afficher un message explicite) quand `untriaged.length === 0`.
   - Corriger l'accord pluriel (`conservé(s)`) et le vouvoiement l. 423.
6. **Filtres BAL (`US-2.9`)** — `src/screens/inbox-screen.tsx:63-72, 1463-1483` :
   - Ajouter le filtre `Fichiers` (`attachments`) sur Mobile et aligner le regroupement repliable des catégories IA secondaires.

---

### P2-3 · Lecture & Rédaction (`US-3.5`, `US-3.6`, `US-3.7`, `US-4.1`, `US-4.3`, `US-4.5`, `US-4.7`, `US-4.8`, `US-4.9`, `US-4.10`)
1. **Bouton « Ajouter une image » → inline (`US-4.1`)** — `src/screens/compose-screen.tsx:568-598` :
   - Dans `imageInput` `onChange`, appeler `richEditorRef.current?.insertImages(Array.from(files))` (avec fallback `addFiles` si l'éditeur n'est pas monté).
2. **`RewriteSheet` & `ReplySuggestSheet` (`US-4.3`)** — `src/screens/assist-sheet.tsx:154-167, 292-301` :
   - Dans `RewriteSheet`, stocker l'erreur dans `aiError` et l'afficher avec un bouton « Réessayer » (au lieu de tomber silencieusement sur la réécriture heuristique). Supprimer le `setTimeout(..., 450)` artificiel dans `ReplySuggestSheet` et annuler la requête au démontage.
3. **Validation destinataires & `preSendGuard` (`US-4.5`)** — `src/screens/compose-screen.tsx:455-466, 706-710, 1050` :
   - Ne signaler `Adresse invalide` que sur les tokens terminés (séparés par `,`/`;`/espace) ou au `onBlur`.
   - Faire appeler `runGuardAndSend()` par le bouton « Envoyer » de la bannière `confirmSend`.
4. **`QuotedBlock` sélectionnable & `ConversationPanel` (`US-4.7`, `US-4.10`)** :
   - `src/components/quoted-block.tsx:29` : retirer `pointer-events-none`.
   - `src/components/conversation-panel.tsx:49-70, 191-201` : ajouter un état `loading` dédié pour éviter le flash vers `QuotedBlock`, ajouter `focus-ring` aux boutons, et remplacer « Répondre à ce message » par un badge « Cible de ta réponse » quand `mail.id === draft.replyTargetId`.
5. **`isReply`, PJ transfert & `Ctrl/Cmd+Entrée` (`US-4.8`, `US-4.9`, `US-4.10`)** :
   - `src/screens/compose-screen.tsx:177` : `const isReply = /^re\s*:/i.test(draft.subject) || Boolean(draft.quoted?.trim() || draft.threadId || draft.replyTargetId);`.
   - Compacter les PJ de transfert pour ne pas afficher le même fichier deux fois (dans `Pièces jointes` ET dans `Pièces jointes du message transféré`).
   - Ajouter le raccourci `Ctrl+Enter` / `Cmd+Enter` pour déclencher `requestSend()` et afficher le total Mo / 25 Mo dès qu'au moins une PJ est présente.
   - `src/desktop/compose-page.tsx:158-160` : afficher `setSent(true)` avant `closeSelf` en mode démo orphelin.
6. **Lecteur PC & `AnalysePanel` (`US-3.5`, `US-3.6`, `US-3.7`)** :
   - `src/components/analyse-panel.tsx:87-154,178-185` : ajouter un état `addedEventKeys: Set<string>` sur `EventCard`, transformer les créneaux libres en boutons pré-remplissant le formulaire RDV, et activer `Escape` sur Desktop.
   - `src/desktop/inbox.tsx:3584-4038` : fermer `AnalysePanel` quand `SelectionPromptBar` s'ouvre (et inversement) pour éviter l'empilement `sticky`, afficher PJ + `PgpNotice` dans `messageCard` et `leadReply`, et rendre l'en-tête expéditeur dépliable si tronqué.

---

### P2-4 · Agenda & Kanban (`US-5.3` à `US-5.19`)
1. **`GuestFreeBusy` (`US-5.3`)** :
   - `src/desktop/calendar.tsx:998` : passer `key={detail.id}` sur `<GuestFreeBusy />`.
   - `src/components/guest-free-busy.tsx:81-111` : ne pas faire `setGuests([])` dans le `catch` et afficher un bouton « Réessayer » quand `failed !== null`.
2. **Kanban Mobile branché sur `usePrefs().kanban` (`US-5.6`)** :
   - `src/screens/planning-screen.tsx` & `src/screens/task-screen.tsx` : importer `usePrefs()`, utiliser `visibleKanbanStates(kanban)`, `columnLabelFor(kanban, state.id)`, `kanban.defaultSort`, `kanban.showProgress`, `kanban.showSuggestions`.
3. **Protection `defaultState` masqué (`US-5.7`)** :
   - `src/components/kanban-settings.tsx:39-64` : si la colonne masquée est `kanban.defaultState`, basculer `defaultState` sur `remaining[0].id`.
   - `src/desktop/planning.tsx:1018, 1502` : filtrer les colonnes proposées sur `visibleKanbanStates(kanban)` (en conservant l'état actuel d'une tâche existante s'il est masqué).
4. **État vide `PlanningScreen` (`US-5.9`)** :
   - `src/screens/planning-screen.tsx:499-514` : afficher « Aucune suggestion… » uniquement si `filter === "suggestion"` ; sinon « Aucune tâche… », et afficher « Réinitialiser les filtres » dès que `filter !== "all" || activeAssignee !== null` (en réinitialisant les deux).
5. **Parité Mobile Agenda & Planif (`US-5.4`, `US-5.10`)** :
   - `CalendarScreen` : ajouter barre de recherche, bascule Mois / Liste (À venir), sélecteur de calendriers visibles et bouton d'actualisation des sources externes.
   - `NewEventSheet` : ajouter champ `Description`, sélecteur de collection CalDAV si multi-collections, et retour explicite sur invités non-e-mail.
   - `PlanningScreen` / `TaskScreen` : séparer visuellement filtres d'état et d'assignés, ajouter recherche/tri, ajout/suppression de sous-tâches dans `TaskScreen`, badge d'environnement en vue « Tous », et `key={`${subtask.title}-${index}`}` (`l. 335`).
6. **Correctifs Agenda PC (`US-5.5`, `US-5.11`, `US-5.12`, `US-5.15`, `US-5.16`, `US-5.19`)** :
   - Bande « Journée entière » en tête de `Timeline` et `timeRange(event)` dans `ListView` (`calendar.tsx:467,683-686`).
   - Action « Annuler » (undo) dans le toast de suppression locale (`calendar.tsx:1350-1358`).
   - Compteurs de filtres indépendants (`calendar.tsx:1258-1268`, inclure `event.mailId`).
   - Conserver la durée `end - start` quand `start` change dans `NewEventForm` (`calendar.tsx:1943-1946`).
   - Ajouter `catch` + bouton « Réessayer » dans `CaldavCollectionPicker` (`caldav-collection-picker.tsx:41-59`).
   - Harmoniser l'échéance par défaut des nouvelles tâches et ajouter les raccourcis « Aujourd'hui / Demain / Sans échéance » dans `NewTaskDialog` PC (`planning.tsx:1368-1372`).

---

## LOT P3 — Voix produit, AMOLED, Parité Réglages & Micro-polissage

---

### P3-1 · Voix produit unique (tutoiement), zéro jargon dev & placeholders génériques (`US-1.3`, `US-6.9`, `US-6.10`, `US-6.14`)
1. **`BackendBanner` (`US-1.3`)** — `src/components/backend-status.tsx:24-30` :
   - Si `isRemote()` : *« Impossible de joindre le serveur Lavande. Vérifie ta connexion ou réessaie. »*
   - Sinon si `import.meta.env.VITE_DISTRIBUTION === "1"` : *« Le service d'arrière-plan de Lavande ne répond pas. Redémarre l'application ou réessaie. »*
   - Garder la mention `scripts/mail-service.sh start` uniquement en mode dev (`!VITE_DISTRIBUTION && !isRemote()`).
2. **Harmonisation tutoiement (`US-6.9`)** :
   - Remplacer les ~15 occurrences de vouvoiement dans :
     `src/desktop/settings.tsx:1802,1813,3519,3580,3623-3624`, `src/screens/settings-screen.tsx:790,804`, `src/components/antispam-settings.tsx:285`, `src/components/sync-settings.tsx:115-117`, `src/components/webmail-auth-gate.tsx` (tout le fichier), `src/screens/cleanup-screen.tsx:423`, `src/lib/store.tsx:1325`, `src/desktop/calendar.tsx:1450`, `src/screens/new-event-sheet.tsx:366`, `src/lib/sync/engine.ts:220,473`.
3. **Jargon technique (`US-6.10`)** :
   - Remplacer « le démon » → « le service Lavande », « mode remote » → « serveur distant », « lavande-server » → « serveur Lavande », déplacer `/learnspam`, `DMARC_POLICY_REJECT`, `ASCII armor` et `React 19 · Vite 7…` en détail discret ou info-bulle.
4. **Placeholders personnels (`US-6.14`)** :
   - Remplacer `Roman FELDEN`, `DSI de l'ENSAG`, `romain`, `Roman` dans `src/desktop/settings.tsx:749,1806,1817,1830`, `src/screens/settings-screen.tsx:796,810,823`, `src/screens/pgp-screen.tsx:455` par des exemples neutres (`Camille Laurent`, `Responsable projet`, `camille`).

---

### P3-2 · Thème AMOLED & Barres système Android (`US-6.12`, `US-6.14`, `US-6.17`)
- `src/index.css:87-95` : remonter `--line` en `.dark.amoled` de `#22202b` à `#2c2938` pour préserver la lisibilité des bordures de cartes.
- `src/lib/theme.tsx:190` & `src/lib/system-bars.ts:9-13` : transmettre `amoled: dark && amoled` à `applySystemBars(dark, dark && amoled)` (vérifier la commande Tauri Android `set_bars_appearance` si elle accepte un paramètre optionnel ou la couleur de barre `#000000`).
- `src/desktop/settings.tsx:1944-1957` & `src/screens/settings-screen.tsx:1053-1068` : remplacer la `<input type="checkbox">` native par `ToggleRow`, et indiquer clairement « Actif uniquement en mode Sombre » (ou activer le mode Sombre au clic) lorsque `themeMode === "light"`.

---

### P3-3 · Finitions UX diverses (`US-2.10`, `US-3.8`, `US-3.10`, `US-5.22`, `US-6.13`, `US-6.15`, `US-6.18`, `US-6.19`)
1. **`EnvironmentsSettings` (`US-6.19`)** — `src/components/environments-settings.tsx:261-264` : gérer le renommage avec un état brouillon local et valider/restaurer au `onBlur` pour permettre d'effacer tout le texte avant de retaper.
2. **`MailBody` (`US-3.8`)** — `src/components/mail-body.tsx:635-680` : démarrer l'iframe à `height ?? 120` (au lieu de `"65vh"`) pour supprimer les sauts de mise en page, n'afficher le bandeau « Images masquées » que si des images distantes ont réellement été bloquées, et passer ses boutons à `max-sm:min-h-11`.
3. **`AnchoredMenu` (`US-6.18`)** — `src/components/anchored-menu.tsx:85` : ignorer les événements `scroll` dont `panelRef.current?.contains(event.target as Node)` est vrai, et fermer le menu sur `Tab`.
4. **Scrollbars hors `[data-desktop]` (`US-6.15`)** — `src/index.css:148-150` : supprimer la règle globale `::-webkit-scrollbar { display: none; }` et ne s'appuyer que sur la classe utilitaire `.no-scrollbar` déjà existante.
5. **Raccourci `⌘K` & bouton `+` compte PC (`US-2.10`)** — `src/desktop/dock.tsx:90,93`, `src/desktop/inbox.tsx:2795-2816,3046` : utiliser le helper `mod` (`Ctrl+K` hors macOS) et ajouter un bouton discret `+` dans l'en-tête « Comptes » du rail PC.
6. **Microcopy & icône Kanban (`US-3.10`, `US-5.22`)** :
   - Accorder `{openTasks} ouverte${openTasks > 1 ? "s" : ""}` dans `src/desktop/planning.tsx:302` et `src/screens/planning-screen.tsx:165`.
   - Remplacer `<UserRound />` par `<BarChart2 />` ou `<Gauge />` dans `src/components/kanban-settings.tsx:257`.
   - Afficher le domaine exact (`Faire confiance à @${domain}`) dans les alertes sécurité lecteur (`src/desktop/inbox.tsx:4179-4187`).
7. **Parité Réglages Mobile (`US-6.13`)** — `src/screens/settings-screen.tsx` : ajouter le renommage de compte, les horaires de résumés périodiques / fenêtre tâches, et un champ de recherche rapide en tête des réglages Mobile (et sur PC `< 900 px`).

---

## Checklist de suivi pour l'agent exécutant

```markdown
- [ ] Lot P0 — P0-1 PGP Desktop, P0-2 --scrim & bg-tint, P0-3 Journée entière, P0-4 Contrôles morts Mobile, P0-5 Portrait PC, P0-6 Fenêtre détachée sécurité, P0-7 Non-perte de données
- [ ] Lot P1 — P1-1 Échelle z-index, P1-2 ModalDialog + FocusTrap + Escape/Back, P1-3 ARIA & clavier, P1-4 Cibles tactiles 44 px
- [ ] Lot P2 — P2-1 Onboarding/Auth, P2-2 Boîte/Recherche/Nettoyage, P2-3 Lecture/Rédaction, P2-4 Agenda/Kanban
- [ ] Lot P3 — P3-1 Voix produit/jargon/placeholders, P3-2 AMOLED & Android bars, P3-3 Finitions UX
- [ ] Validation finale : tsc --noEmit + typecheck:tests + vitest run (100% verts) + build + build:webmail
```
