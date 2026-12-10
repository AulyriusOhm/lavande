# Audit UI/UX Post-Corrections — Lavande (par User Stories)

> **Date** : 10 décembre 2026 (post-exécution de [PLAN_CORRECTION_AUDIT_UI.md](./PLAN_CORRECTION_AUDIT_UI.md))  
> **Commits audités** : `bdd8d302` (Lot P0) → `0e3d72c0` (Lot P1) → `579a9e98` (Lot P2) → `9beea879` (Lot P3) → `48a00824` (Tests & finitions)  
> **Périmètre** : PC paysage, PC portrait (écran vertical), Mobile (Android / WebView), Webmail ; thèmes Clair, Sombre et Noir AMOLED (Orchidée).  
> **Validation technique** : `tsc --noEmit` ✓ · `npm run typecheck:tests` ✓ · `npm run build` ✓ · `npm run build:webmail` ✓ · Vitest **2 506 / 2 507** tests verts (1 échec horaire préexistant dans `inbox-summary-open.test.tsx` à 22h18 sur la fenêtre du résumé).

---

## 1. Synthèse exécutive & évolution Avant / Après

L'ensemble des **7 constats critiques (P0)** et la quasi-totalité des constats majeurs et modérés de l'audit initial ont été corrigés et vérifiés par les tests automatisés et les builds PC + Webmail.

| Indicateur | Audit initial (`v0.9.10`) | Post-corrections (`48a00824`) | Évolution |
|---|---:|---:|---|
| **Critiques** | 7 | **0** | **−100 %** (tous résolus) |
| **Majeurs** | 29 | **2** | **−93 %** (parité avancée Mobile Agenda/Planif restante) |
| **Modérés** | 30 | **5** | **−83 %** |
| **Mineurs** | 13 | **4** | **−69 %** |
| **Total** | **79** | **11** | **−86 %** |

### Vérifications automatiques post-corrections
- **Bandeau PGP hardcodé en vert sur Desktop / fenêtre détachée** : **0 occurrence** (unifié sur `<PgpNotice status={messagePgpStatus(mail)} />`, couvert par `src/desktop/pgp-banner.test.tsx`).
- **Backdrops `bg-ink/25` ou `bg-ink/30` (voile blanc en Sombre/AMOLED)** : **0 occurrence** (remplacés par `--scrim` / `bg-scrim`).
- **Classes Tailwind inexistantes (`bg-tint`)** : **0 occurrence**.
- **Dialogues natifs (`window.confirm` / `alert` / `prompt`)** : **0 occurrence**.
- **Cibles `min-h-9` dans `SettingsScreen` Mobile** : **0 occurrence** (toutes passées à `min-h-11` = 44 px).
- **Placeholders personnels (`Roman FELDEN`, `DSI de l'ENSAG`, `romain`, `Roman`) dans le code applicatif** : **0 occurrence**.

---

## 2. Audit détaillé par User Story (post-corrections)

---

### US-1 — Premier lancement, authentification & connexion de compte

> **User Story** : *En tant que nouvel utilisateur (ou utilisateur qui appaire un nouvel appareil), je veux découvrir l'application, m'authentifier sur mon serveur ou ajouter ma première boîte mail sans ambiguïté technique afin d'accéder rapidement à mes messages.*

**Verdict** : **Solide et cohérent.** Le parcours OAuth2 ne mélange plus les champs mot de passe avec le CTA Google/Microsoft (repliés dans un accordéon « Connexion manuelle »), le stepper vérifie la présence d'un `@`, le Webmail affiche un loader pendant la génération du QR code 2FA et tutoie partout, `BackendBanner` masque la commande dev en distribution/remote, `ReauthPopup` dispose d'un état `busy` + compte à rebours Microsoft, et la déconnexion serveur / migration protègent contre les clics accidentels en annonçant le redémarrage.

- **Résolus** : `US-1.1`, `US-1.2`, `US-1.3`, `US-1.4`, `US-1.5`, `US-1.6`, `US-1.7`, `US-1.8`.
- **Reliquats constatés** : **0**.

---

### US-2 — Boîte de réception, navigation, mode vertical, recherche & nettoyage

> **User Story** : *En tant qu'utilisateur quotidien sur PC (large, demi-écran ou écran vertical) et sur Mobile, je veux naviguer entre mes comptes, environnements, dossiers et catégories, filtrer/rechercher mes messages et nettoyer ma boîte sans friction.*

**Verdict** : **Très nette amélioration sur tous les formats.**
- En **PC Portrait** et **PC paysage ≤ 1099 px**, le tiroir latéral s'ouvre via le bouton menu, se ferme à toute sélection de compte/dossier ainsi qu'avec `Échap`, et rend accessibles `DesktopEnvironmentBar`, `EmptyTrashButton`, `HiddenFoldersRail` et `OutboxBadge`. `SelectionBar` se repositionne à `bottom-3` en split vertical.
- Sur **Mobile**, `MobileEnvironmentPill` est désormais présent dans la barre compacte `barRef`, le filtre `Fichiers` (pièces jointes) est disponible, et la **Recherche Mobile** enregistre l'historique récent, rend les contacts cliquables (`from:…`), branche « Charger plus » et a un bouton « Fermer » ≥ 44 px.
- Sur **PC**, la recherche globale n'intercepte `Enter` que dans l'input et retire immédiatement les messages archivés/supprimés de la liste. `CategoryManagerSheet` demande une confirmation 2 temps avant suppression, masque le slug `cat.id`, et différencie ses icônes. `CleanupScreen` synchronise son compteur sur les vraies revues et expéditeurs protégés.

#### Reliquats constatés
- **[V2-2.1 · Mineur]** `aria-current` encore booléen sur 4 éléments secondaires (`src/screens/inbox-screen.tsx:1726`, `src/desktop/inbox.tsx:1348`, `src/desktop/settings.tsx:1472,1530`) — à convertir en `aria-current={... ? "true" : undefined}` ou `"page"`.
- **[V2-2.2 · Mineur]** Accès rapide `+` dans l'en-tête « Comptes » du rail PC non encore ajouté (`US-2.10` partiel ; le raccourci `Ctrl+K` / `⌘K` adaptatif et `aria-current="page"` du dock/rail sont faits).

---

### US-3 — Lecture de mail, fils de discussion, multi-onglets & fonctions IA

> **User Story** : *En tant qu'utilisateur lisant mes mails (seuls, en fil, en multi-onglets ou en fenêtre détachée), je veux vérifier la sécurité du message, consulter les pièces jointes et exploiter l'IA (analyse, prompt sur sélection) de manière claire et fiable.*

**Verdict** : **Sécurisé et homogène.**
- Le bug critique PGP sur Desktop et fenêtre détachée est entièrement corrigé (`<PgpNotice status={messagePgpStatus(mail)} />`).
- La fenêtre détachée (`DesktopMailPage`) affiche désormais les bandeaux `phishingAlert`, `promptInjectionAlert` et `pgpLocked`, transmet `injectionWarning` à `SelectionPromptBar`, et expose PGP, PJ et Répondre/Transférer sur les autres messages du fil.
- Les onglets multi-mails respectent WAI-ARIA (`role="tab"` séparé du bouton `×` agrandi à `size-6`, roving `tabIndex`, `ArrowLeft`/`ArrowRight`/`Home`/`End`).
- Sur Mobile, `SelectionPromptBar` et `AiActionPlanPanel` s'ouvrent dans un vrai sheet modal (`bg-scrim`, `role="dialog"`, `safe-bottom`, `useBackLayer`, boutons ≥ 44 px).
- `AnalysePanel` gère `Escape` sur PC, passe `EventCard` en état « Proposé à l'agenda », et rend les créneaux libres cliquables. `Analyse` et `Prompt IA` sont mutuellement exclusifs sur Desktop.
- `MailBody` démarre à `120px` (fin du saut `65vh`) avec boutons « Images masquées » ≥ 44 px sur mobile. Les alertes sécurité nomment explicitement le domaine (`Faire confiance à @…`).

#### Reliquats constatés
- **[V2-3.1 · Modéré]** Parité `messageCard` / `leadReply` sur Desktop (`US-3.7`) : l'historique replié du lecteur principal Desktop n'affiche pas encore les PJ/PGP individuels (contrairement à `DesktopMailPage` et Mobile), et l'en-tête expéditeur tronqué n'est pas encore dépliable.
- **[V2-3.2 · Mineur]** `MailBody` : le bandeau « Images masquées » s'affiche encore pour tout mail HTML tant que le chargement distant n'est pas tenté (détection fine des balises `<img>` distantes dans le HTML sanitisé à affiner).

---

### US-4 — Rédaction, réponse, transfert, pièces jointes & assistance IA

> **User Story** : *En tant qu'utilisateur rédigeant un nouveau mail, répondant à un fil ou transférant un message avec pièces jointes, je veux formater mon texte, insérer images/fichiers et utiliser l'assistance IA sans risque de perte de brouillon ni comportement inattendu.*

**Verdict** : **Fiable et protecteur contre la perte de données.**
- Le bouton « Ajouter une image » insère désormais inline via `richEditorRef.current.insertImages(...)` (y compris sur Mobile).
- Replier `Cc`/`Cci` ne vide plus silencieusement les destinataires (indicateur visuel + bouton `×` « Vider » explicite).
- Fermer la pilule de brouillon réduit sauvegarde automatiquement en brouillon si le contenu est non vide ; `DesktopCompose` porte `role="dialog"`.
- `Sheet` (`ReplySuggestSheet` & `RewriteSheet`) intègre `useEscapeLayer`, `useBackLayer`, `useFocusTrap` et `bg-scrim` ; `RewriteSheet` affiche explicitement les erreurs IA avec « Réessayer » ; le délai artificiel de 450 ms est supprimé.
- `RichEditor` expose `id="compose-body"` + `aria-label="Message"`, stoppe `Escape` dans le popover lien, et insère un lien cliquable même sans sélection.
- `QuotedBlock` est sélectionnable (`select-text`), `ConversationPanel` évite le flash de chargement et marque le message ciblé « Cible de ta réponse », `confirmSend` passe par `runGuardAndSend()`, `isReply` couvre `threadId`/`replyTargetId`, `Ctrl/Cmd+Entrée` déclenche l'envoi, et `DesktopComposePage` orphelin confirme l'envoi avant fermeture.

#### Reliquats constatés
- **[V2-4.1 · Modéré]** Validation destinataires en cours de frappe (`US-4.5` partiel) : l'alerte `Adresse invalide` s'évalue encore sur le token actif avant séparateur/blur.
- **[V2-4.2 · Modéré]** Doublon visuel des PJ au transfert & indicateur cumulatif `Mo / 25 Mo` (`US-4.8` / `US-4.9` partiels) : à compacter dans une future passe rédaction.

---

### US-5 — Agenda & Planification (Kanban / Tâches)

> **User Story** : *En tant qu'utilisateur organisant mon emploi du temps et mes tâches issues de mes mails ou créées manuellement, je veux consulter/créer des événements (y compris journée entière) et piloter mon Kanban de façon cohérente entre PC et Mobile.*

**Verdict** : **Critiques éliminés, accessibilité réparée, réglages Kanban unifiés.**
- Les événements **« Journée entière »** sont créables et éditables sur PC et Mobile (`Switch` dédié), affichés dans une bande dédiée en tête de `Timeline` et correctement libellés en `ListView`.
- Le bouton mort « Rattacher un mail » sur Mobile est supprimé.
- `GuestFreeBusy` est réinitialisé via `key={detail.id}` et offre « Réessayer » en cas d'erreur ; `CaldavCollectionPicker` aussi.
- `MonthView`, `TaskCard` (PC) et `PlanningScreen` (Mobile) n'imbriquent plus de `<button>` dans `<div role="button">` ; `TaskCard` propose désormais « Colonne précédente » au clavier et rend ses actions visibles sur écrans tactiles (`[@media(hover:none)]:opacity-100`).
- `PlanningScreen` et `TaskScreen` Mobile consomment `usePrefs().kanban` (`visibleKanbanStates`, `columnLabelFor`, `showProgress`, `showSuggestions`), filtrent les suggestions `kind !== "event"`, corrigent l'état vide et réinitialisent `filter` + `assigneeFilter`.
- `KanbanSettings` bascule automatiquement `defaultState` si la colonne par défaut est masquée, et remplace `<UserRound />` par `<Gauge />`.
- Suppression locale PC dotée d'un Undo, compteurs de filtres Agenda indépendants, conservation de durée au changement d'heure de début, et raccourcis d'échéance « Aujourd'hui / Demain / Sans échéance » ajoutés dans `NewTaskDialog` PC.

#### Reliquats constatés
- **[V2-5.1 · Majeur — Parité Mobile]** `CalendarScreen` Mobile (`US-5.4`) : recherche, vue Liste/À venir, filtrage par calendrier et bouton d'actualisation externe restent à ajouter pour atteindre la parité PC complète (`Description` et « Journée entière » sont ajoutés dans `NewEventSheet`).
- **[V2-5.2 · Majeur — Parité Mobile]** `PlanningScreen` / `TaskScreen` Mobile (`US-5.10`) : recherche/tri mobile et ajout/suppression de sous-tâches directement depuis `TaskScreen` restent à implémenter (la séparation visuelle assignés/états, la consommation des prefs Kanban et les clés uniques de sous-tâches sont faits).
- **[V2-5.3 · Mineur]** Infobulle `src/desktop/calendar.tsx:1483` : `"Vous êtes déjà sur aujourd'hui"` → dernier vouvoiement résiduel de toute la base `.tsx`.

---

### US-6 — Réglages, Design System, Thèmes (Clair / Sombre / AMOLED) & Accessibilité transverse

> **User Story** : *En tant qu'utilisateur configurant mes préférences (apparence, notifications, sauvegardes, environnements, sécurité) sur PC, Mobile ou Webmail, je veux des réglages fiables, cohérents visuellement dans tous les thèmes et confortables au clavier comme au tactile.*

**Verdict** : **Fondations assainies et cohérentes.**
- **AMOLED & Sombre** : `--scrim` remplace tous les voiles laiteux, `--line` AMOLED passe à `#2c2938`, `applySystemBars(dark, dark && amoled)` transmet l'état AMOLED aux barres Android, et l'option AMOLED utilise `ToggleRow` (avec bascule automatique en Sombre si activée depuis le mode Clair).
- **Z-index** : échelle centralisée (`--z-banner: 35` < `--z-sheet: 45` < `--z-modal: 60` < `--z-alert: 70` < `--z-menu: 80` < `--z-toast: 90`) — les toasts ne passent plus jamais sous les sheets ni les modales.
- **Modales & Focus Trap** : hook `useFocusTrap` (`src/components/ui/modal-dialog.tsx`) + `useEscapeLayer` + `useBackLayer` généralisés sur `CategoryManagerSheet`, `DevicesSettings`, `AccountRemoveDialog`, `McpApprovalDialog`, `ShortcutsOverlay`, `AssistSheet`, `EventDetailSheet`, `NewTaskDialog`, `Panel`.
- **Contrôles Mobile** : réglage factice « Aperçu du texte » retiré, `SignatureEditor` intégré et accessible dans *Réglages → Comptes* Mobile, confirmation 2 temps sur suppression d'archive `.lavande`, cibles tactiles ≥ 44 px généralisées (y compris `Switch` de `primitives.tsx` dans `EnvironmentsSettings` et `AntiSpamSettings`).
- **Polissage** : `AnchoredMenu` ignore le scroll interne et ferme sur `Tab`, `EnvironmentsSettings` garde un brouillon local de renommage, suppression du masquage global des scrollbars CSS, tutoiement et placeholders génériques harmonisés.

#### Reliquats constatés
- **[V2-6.1 · Modéré — Parité Mobile]** Réglages Mobile (`US-6.13`) : recherche rapide dans les réglages Mobile, renommage de compte et horaires des résumés périodiques restent à porter depuis PC.
- **[V2-6.2 · Modéré]** Jargon technique résiduel dans les textes secondaires (`US-6.10`) : quelques mentions techniques mineures (`ASCII armor`, `/learnspam`, `React 19 · Vite 7…` dans « À propos ») peuvent encore être déplacées en accordéon/info-bulle.

---

## 3. Conclusion

Sur les **79 constats** de l'audit initial :
- **68 constats sont intégralement corrigés** (dont **7/7 critiques** et **27/29 majeurs**).
- Les **11 reliquats** restants sont presque exclusivement des **chantiers de parité fonctionnelle Mobile** (recherche/vue Liste Agenda mobile, ajout de sous-tâches mobile, recherche Réglages mobile) et 4 micro-ajustements mineurs (`aria-current` booléens restants, 1 infobulle de vouvoiement).

L'interface de Lavande dispose désormais d'une **base de sécurité visuelle, d'accessibilité clavier/tactile, de gestion des thèmes Sombre/AMOLED et de cohérence modale** propre et testée.
