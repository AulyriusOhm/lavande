# Audit UI/UX — Lavande (par User Stories)

> **Date** : 10 décembre 2026  
> **Version auditée** : `v0.9.10` (`HEAD`)  
> **Périmètre** : PC paysage, PC portrait (écran vertical), Mobile (Android / WebView), Webmail ; thèmes Clair, Sombre et Noir AMOLED (Orchidée).  
> **Méthode** : Revue statique exhaustive des écrans, composants partagés, feuilles de style et parcours clavier/tactile, structurée autour de **6 User Stories** couvrant l'intégralité du cycle de vie utilisateur.

---

## 1. Synthèse exécutive

L'interface de Lavande dispose d'une base visuelle et technique très saine : aucun appel natif `window.confirm`/`alert`/`prompt`, prise en charge complète de `prefers-reduced-motion` (CSS + `MotionConfig`), calcul dynamique du contraste de l'accent (`>= 4.5:1`), règle `:focus-visible` globale et richesse fonctionnelle remarquable.

En revanche, l'évolution rapide du produit (multi-onglets, mode vertical, Kanban avancé, environnements, AMOLED, auto-hébergement) a laissé **7 anomalies critiques** (dont une faille visuelle de sécurité PGP sur Desktop, des contrôles inertes/factices sur Mobile et un voile blanc laiteux sur les modales en mode Sombre/AMOLED) ainsi que des **écarts de parité PC/Mobile** et une **fragmentation des modales/z-index**.

### Bilan chiffré par User Story

| User Story | Critiques | Majeurs | Modérés | Mineurs | Total |
|---|---:|---:|---:|---:|---:|
| **US-1** · Onboarding, Auth & Connexion | 0 | 3 | 4 | 1 | **8** |
| **US-2** · Boîte, Navigation, Vertical, Recherche & Nettoyage | 1 | 5 | 3 | 1 | **10** |
| **US-3** · Lecture, Fils, Multi-onglets & Fonctions IA | 1 | 4 | 4 | 1 | **10** |
| **US-4** · Rédaction, Réponse, Transfert, PJ & IA | 0 | 4 | 4 | 2 | **10** |
| **US-5** · Agenda & Planification (Kanban) | 2 | 8 | 9 | 3 | **22** |
| **US-6** · Réglages, Design System, Thèmes & Accessibilité | 3 | 5 | 6 | 5 | **19** |
| **Total (dédupliqué)** | **7** | **29** | **30** | **13** | **79** |

### Top 7 — Constats critiques à traiter en priorité

1. **Bandeau PGP trompeur sur Desktop & fenêtre détachée** *(US-3)* — Toute signature PGP (même invalide ou de clé inconnue) s'affiche en vert « Signature vérifiée » avec l'empreinte de *notre* clé au lieu de celle de l'expéditeur (`src/desktop/inbox.tsx:4047-4064`, `src/desktop/mail-reader-page.tsx:354-365`).
2. **Backdrops de modales en `bg-ink/25` → voile blanc laiteux en Sombre & AMOLED** *(US-6)* — `--ink` étant quasi blanc en mode sombre (`#f4f1fa`), 17 modales/overlays éclairent l'écran noir au lieu de l'assombrir (`src/index.css:65`).
3. **Événements « Journée entière » impossibles à créer ou enregistrer** *(US-5)* — Sur PC `end <= start` (`"" <= ""`) bloque la sauvegarde ; sur Mobile aucun interrupteur « Journée entière » n'existe (`src/desktop/calendar.tsx:1716-1717`, `src/screens/new-event-sheet.tsx:66`).
4. **Réglage mobile « Aperçu du texte » (notifications) purement factice** *(US-6)* — Simple `useState` local jamais persisté ni branché : faux sentiment de confidentialité sur écran verrouillé (`src/screens/settings-screen.tsx:275,1318-1358`).
5. **Éditeur de signatures absent sur Mobile malgré un badge « Signature e-mail »** *(US-6)* — Annoncé dans la description du groupe Comptes et affiché comme un badge crayon non cliquable (`src/screens/settings-screen.tsx:187,546-549`).
6. **Bouton mort « Rattacher un mail » sur les tâches Mobile** *(US-5)* — Affiché sur toute tâche manuelle sans gestionnaire `onClick` (`src/screens/task-screen.tsx:400-406`).
7. **Mode vertical PC : le tiroir dossiers ne se ferme ni au clic ni avec `Échap`** *(US-2)* — À chaque changement de compte/dossier en mode portrait, le tiroir reste ouvert par-dessus la liste (`src/desktop/inbox.tsx:2760-2922`).

### Points forts constatés
- **Zéro dialogue navigateur natif** : aucune occurrence de `window.confirm`, `window.alert` ou `window.prompt` dans `src/`.
- **Mouvement réduit respecté** : `@media (prefers-reduced-motion: reduce)` en CSS (`src/index.css:304-313`) + `<MotionConfig reducedMotion="user">` dans `src/App.tsx:65`.
- **Accessibilité de base soignée** : règle globale `:focus-visible`, contraste de l'accent calculé dynamiquement (`>= 4.5:1`), navigation clavier `ArrowUp`/`ArrowDown`/`Escape` dans `AnchoredMenu`, QR code d'appairage rendu sur fond blanc en mode sombre.

---

## 2. Audit détaillé par User Story

---

### US-1 — Premier lancement, authentification & connexion de compte

> **User Story** : *En tant que nouvel utilisateur (ou utilisateur qui appaire un nouvel appareil), je veux découvrir l'application, m'authentifier sur mon serveur ou ajouter ma première boîte mail sans ambiguïté technique afin d'accéder rapidement à mes messages.*

**Verdict** : Le nouvel écran de bienvenue (`WelcomeOnboarding`) et les presets fournisseurs posent une bonne structure, mais le formulaire d'ajout de compte mélange encore visuellement OAuth2 et mot de passe, le Webmail présente une rupture de ton et un vide lors du chargement QR 2FA, et un message de développement (`scripts/mail-service.sh start`) fuite en production.

#### Majeurs

- **[US-1.1] Conflit de parcours OAuth2 vs Mot de passe dans `ConnectScreen`** *(Tous)*  
  `src/screens/connect-screen.tsx:1150-1294, 1308-1322, 1475-1484`  
  Même lorsqu'un preset OAuth2 (« Google / Gmail » ou « Outlook / M365 ») est sélectionné, les champs `Identifiant`, `Mot de passe` (`required`) et le bouton principal `Prévisualiser les dossiers` restent visibles sous le bloc OAuth2. Appuyer sur `Entrée` dans le champ e-mail soumet le `<form>` mot de passe au lieu de lancer OAuth2.  
  **Impact** : Confusion forte pour les utilisateurs Gmail/Outlook (risque de saisie de leur mot de passe classique, rejeté) et formulaire très long sur mobile.  
  **Recommandation** : Replier les champs IMAP/mot de passe dans un accordéon secondaire « Connexion manuelle » dès que `authHint` est `"google"` ou `"microsoft"`, et faire du bouton OAuth2 le CTA principal unique.

- **[US-1.2] `WebmailAuthGate` : pas d'état de chargement QR TOTP, vouvoiement isolé et focus clavier discret** *(Webmail)*  
  `src/components/webmail-auth-gate.tsx:61-73, 191-260, 319-381, 417-477`  
  Pendant la génération asynchrone du QR code (`PostSetupTotpScreen`, l. 319-338), aucun loader n'est affiché (formulaire vide avec CTA désactivé). L'écran vouvoie intégralement alors que le reste de l'onboarding tutoie. Les boutons/liens n'utilisent pas `focus-ring`.  
  **Impact** : Impression d'écran cassé au 1er lancement 2FA, rupture de voix produit et navigation clavier peu lisible.  
  **Recommandation** : Ajouter un skeleton/spinner tant que `payload === null && !error`, harmoniser le ton (tutoiement) et appliquer `focus-ring`.

- **[US-1.3] Message développeur exposé dans `BackendBanner` hors contexte dev** *(PC / Mobile)*  
  `src/components/backend-status.tsx:24-30`  
  Lorsque `phase === "offline"`, la bannière affiche : *« Le service mail local ne répond pas. Démarre-le avec `scripts/mail-service.sh start`. »* — y compris en build distribution (`VITE_DISTRIBUTION === "1"`), sur Android, ou en mode serveur distant (`isRemote()`).  
  **Impact** : Instruction impossible à suivre et anxiogène pour un utilisateur final.  
  **Recommandation** : Adapter le message si `isRemote()` (« Impossible de joindre le serveur Lavande ») et masquer la commande shell en build distribution.

#### Modérés

- **[US-1.4] Stepper d'ajout de compte coché « fait » avant la saisie de l'e-mail** *(Tous)*  
  `src/screens/connect-screen.tsx:782-803` — L'étape 1 valide `done` dès que `imapHost.trim()` est renseigné : cliquer sur un preset coche immédiatement l'étape « Adresse » alors que le champ e-mail est vide. Conditionner à `email.trim().includes("@") && Boolean(imapHost.trim())`.
- **[US-1.5] Périmètre « Mails » ignoré à la création d'un compte mot de passe & fin de flux asymétrique** *(Tous)*  
  `src/screens/connect-screen.tsx:664-683`, `src/lib/store.tsx:3462` — `applyAccountSetup` est appelé *après* `createAccount`, qui lance déjà la synchro mail avant que le périmètre choisi à l'étape 3 soit enregistré ; de plus, aucun écran de confirmation bref n'apparaît contrairement à OAuth2.
- **[US-1.6] Déconnexion serveur sans confirmation et jargon interne dans `ServerConnection`** *(PC / Mobile)*  
  `src/components/server-connection.tsx:170-198` — « Déconnecter du serveur » déclenche immédiatement déconnexion + redémarrage au premier clic ; badges `remote · serveur`, `local · démon embarqué`, `lavande-server`. Ajouter une confirmation et vulgariser les libellés.
- **[US-1.7] `ReauthPopup` sans état `busy` ni compte à rebours du code Microsoft** *(Tous)*  
  `src/components/reauth-popup.tsx:45-123` — Cliquer sur « Se reconnecter » ne désactive pas le bouton pendant le flux ; `device.expiresAt` est reçu mais jamais affiché (contrairement à `ConnectScreen:1267`).

#### Mineurs

- **[US-1.8] Accessibilité & redémarrage non annoncé dans `MigrationWizard` / `ServerConnection`** *(PC / Mobile)*  
  `src/components/migration-wizard.tsx:214,264-288,453`, `src/components/server-connection.tsx:260` — Boutons « Fusionner » / « Remplacer » sans `aria-pressed`/`focus-ring`, erreurs sans `role="alert"`, et redémarrage automatique non mentionné avant le clic final.

---

### US-2 — Boîte de réception, navigation, mode vertical, recherche & nettoyage

> **User Story** : *En tant qu'utilisateur quotidien sur PC (large, demi-écran ou écran vertical) et sur Mobile, je veux naviguer entre mes comptes, environnements, dossiers et catégories, filtrer/rechercher mes messages et nettoyer ma boîte sans friction.*

**Verdict** : L'organisation globale est riche, mais les formats intermédiaires (PC portrait, fenêtre `< 1100 px`, mobile après repli du hero) perdent des contrôles critiques (tiroir qui reste bloqué ouvert, environnements inaccessibles, barre de sélection mal placée) et la recherche présente plusieurs bugs UX sur PC et Mobile.

#### Critiques

- **[US-2.1] Mode vertical PC : le tiroir dossiers ne se ferme ni à la sélection ni avec `Échap`** *(PC Portrait)*  
  `src/desktop/inbox.tsx:1616, 2760-2922` (clics l. `2800, 2810, 2895, 2916`)  
  Cliquer sur un compte ou un dossier dans le tiroir `<aside>` ne rappelle jamais `setPortraitDrawerOpen(false)`, et aucun `useEscapeLayer` n'est branché sur `portraitDrawerOpen`.  
  **Impact** : En mode écran vertical, le tiroir reste collé au-dessus de la liste après chaque changement de dossier/compte.  
  **Recommandation** : Fermer le tiroir à toute sélection en mode portrait et enregistrer `useEscapeLayer(portraitDrawerOpen, () => setPortraitDrawerOpen(false))`.

#### Majeurs

- **[US-2.2] Mode vertical PC : `SelectionBar` mal positionnée quand un mail est ouvert** *(PC Portrait)*  
  `src/desktop/inbox.tsx:2996-3002, 3514-3527`, `src/desktop/selection-bar.tsx:61`  
  `SelectionBar` est fixée à `bottom-24` (96 px) pour éviter le dock. En split vertical, la liste est dans le panneau *supérieur* (jusqu'à 140 px de haut) : la barre flotte alors en plein milieu de la liste et recouvre les messages/filtres.  
  **Recommandation** : Passer `bottom-3` quand `portrait && Boolean(mail)` et adapter le `pb-[104px]` de la liste.

- **[US-2.3] PC paysage `<= 1099 px` : perte des Environnements, Corbeille, Dossiers masqués et Boîte d'envoi** *(PC / Webmail)*  
  `src/desktop/inbox.tsx:2760-2773, 2911-2937, 3050-3092`  
  Quand `tier !== "wide"` en paysage, le rail `<aside>` est `hidden` et la barre de repli `inbox-scope` n'expose que les sélecteurs Compte/Dossier : `DesktopEnvironmentBar`, `EmptyTrashButton`, `HiddenFoldersRail` et `OutboxBadge` disparaissent complètement.  
  **Recommandation** : Activer le tiroir latéral sur `medium`/`narrow` (comme en portrait) ou remonter Environnements, Corbeille et Boîte d'envoi dans l'en-tête.

- **[US-2.4] Mobile : sélecteur d'environnement inaccessible après repli du hero ou hors Boîte de réception** *(Mobile)*  
  `src/screens/inbox-screen.tsx:342-350, 754-791, 1771-1819`  
  `MobileEnvironmentPill` n'existe que dans `heroRef`, qui se replie automatiquement après quelques secondes (ou immédiatement avec `prefers-reduced-motion`). Il est absent de la barre compacte `barRef`, et hors Boîte de réception aucun bouton ne permet de ré-ouvrir le hero.  
  **Recommandation** : Afficher `MobileEnvironmentPill` dans la barre compacte `barRef` et/ou dans `AccountSwitchSheet`.

- **[US-2.5] Recherche mobile : historique jamais enregistré, Contacts inertes, pas de pagination, bouton Fermer < 44 px** *(Mobile)*  
  `src/screens/search-screen.tsx:50-57, 230-266`, `src/mobile/phone-app.tsx:922-929`  
  1) `commitRecent` n'est jamais appelé à l'ouverture d'un résultat (historique toujours vide).  
  2) L'onglet `Contacts` rend des `<div>` non cliquables.  
  3) `searchHasMore` / `loadMoreSearch` ne sont pas branchés.  
  4) Le bouton « Fermer » dans `PhoneApp` mesure ~28 px de haut (`py-1.5`) sans `focus-ring`.  
  **Recommandation** : Appeler `commitRecent` à l'ouverture, rendre les lignes Contacts cliquables (filtrer les mails de ce contact), câbler « Charger plus » et passer « Fermer » à `min-h-11 focus-ring`.

- **[US-2.6] Recherche globale PC : `Enter` intercepté sur les boutons et résultats non rafraîchis après Archiver/Supprimer** *(PC / Webmail)*  
  `src/desktop/search.tsx:132-144, 350-366`  
  `onPanelKeyDown` capture `Enter` sur tout le dialogue (empêchant d'activer au clavier « Effacer », « Charger plus » ou les actions de ligne). De plus, `Archiver`/`Supprimer` ne retirent pas le message du state local `results`.  
  **Recommandation** : Limiter l'interception `Enter` à `event.target instanceof HTMLInputElement` et mettre à jour `results` localement après action.

#### Modérés

- **[US-2.7] `CategoryManagerSheet` : suppression immédiate sans confirmation ni proposition de retriage, slug `cat.id` exposé** *(Tous)*  
  `src/components/category-manager-sheet.tsx:327-337, 428-430, 456-463, 684-704` — Supprimer une catégorie ne demande pas confirmation, n'active pas `setChanged(true)` (pas d'invitation à retrier), affiche le slug technique `cat.id` en monospace et réutilise l'icône `<Tag />` sur les 3 `ToggleRow`.
- **[US-2.8] Nettoyage (`CleanupScreen`) : badge désynchronisé, bouton « Analyser 50 mails » silencieux si rien à trier** *(Tous)*  
  `src/desktop/inbox.tsx:1819-1827`, `src/screens/inbox-screen.tsx:430-438`, `src/screens/cleanup-screen.tsx:423,635,685` — Le compteur passé au badge ignore `reviews` et `protectedSenders` (reste élevé même après nettoyage) ; `handleScanMoreCleanup` ne charge pas d'anciens mails et reste muet quand `untriaged.length === 0` ; microcopy « 3 conservé » sans pluriel + vouvoiement isolé l. 423.
- **[US-2.9] Parité & densité de la barre de filtres en boîte de réception** *(PC / Mobile)*  
  `src/desktop/inbox.tsx:250, 3094-3234` vs `src/screens/inbox-screen.tsx:63-72, 1463-1483` — Le filtre `Fichiers` (PJ) manque sur Mobile ; les catégories IA secondaires ne sont pas regroupées en dossier repliable sur Mobile ; sur PC, `flex-wrap` peut empiler 3 à 5 rangées de puces au-dessus de la liste.

#### Mineurs

- **[US-2.10] `aria-current`, raccourci `⌘K` codé en dur hors macOS, et bouton `+` compte absent du rail PC** *(PC / Mobile)*  
  `src/desktop/dock.tsx:61,90,93`, `src/components/dock.tsx:86`, `src/desktop/inbox.tsx:376,2795-2816,3046` — Utiliser `aria-current={isActive ? "page" : undefined}`, afficher `Ctrl+K` hors macOS via `mod`, et ajouter un accès rapide `+` dans le rail Comptes PC.

---

### US-3 — Lecture de mail, fils de discussion, multi-onglets & fonctions IA

> **User Story** : *En tant qu'utilisateur lisant mes mails (seuls, en fil, en multi-onglets ou en fenêtre détachée), je veux vérifier la sécurité du message, consulter les pièces jointes et exploiter l'IA (analyse, prompt sur sélection) de manière claire et fiable.*

**Verdict** : L'expérience de lecture segmentée et les actions IA sont très riches, mais **le bandeau PGP sur Desktop comporte un bug critique de sécurité visuelle**, la fenêtre détachée perd les garde-fous anti-phishing/injection, et les panneaux IA souffrent d'empilement `sticky` sur PC et d'absence de sheet/Retour Android sur Mobile.

#### Critiques

- **[US-3.1] Bandeau PGP trompeur sur Desktop et fenêtre détachée (signature invalide affichée en vert « Signature vérifiée »)** *(PC / Webmail)*  
  `src/desktop/inbox.tsx:4047-4064`, `src/desktop/mail-reader-page.tsx:354-365` (vs `src/screens/message-screen.tsx:779-789`)  
  Contrairement au Mobile qui utilise `<PgpNotice status={messagePgpStatus(mail)} />`, Desktop et `DesktopMailPage` testent uniquement `mail.pgp !== "none"` et affichent systématiquement un bandeau vert émeraude « Signature vérifiée » (y compris si la signature est invalide ou non vérifiée), avec en prime l'empreinte de *notre propre clé* (`myKey.fingerprint`) au lieu de celle du signataire.  
  **Impact** : Faux sentiment de sécurité majeur sur un mail falsifié ou non vérifié.  
  **Recommandation** : Remplacer immédiatement ces bandeaux par `<PgpNotice status={messagePgpStatus(mail)} />`.

#### Majeurs

- **[US-3.2] Fenêtre de lecture détachée (`DesktopMailPage`) : perte des alertes phishing / injection IA et parité réduite** *(PC / Webmail)*  
  `src/desktop/mail-reader-page.tsx:253-324, 404-464`  
  Ni `phishingAlert`, ni `promptInjectionAlert`, ni `pgpLocked` ne sont affichés, et `injectionWarning` n'est pas passé à `<SelectionPromptBar>`. Les autres messages du fil (`otherMessages`) n'affichent ni PJ, ni PGP, ni actions Répondre/Transférer.  
  **Recommandation** : Inclure les indicateurs sécurité dans `DetachedMailSnapshot`, afficher les bandeaux d'alerte et transmettre `injectionWarning`.

- **[US-3.3] Barre d'onglets multi-mails : ARIA `tablist` invalide, navigation clavier absente et croix 16×16 px** *(PC / Webmail)*  
  `src/desktop/inbox.tsx:3585-3645`  
  Chaque onglet est un `<div role="tab">` imbriquant deux `<button>` sans `tabIndex`, sans `ArrowLeft`/`ArrowRight`/`Home`/`End`, avec un bouton fermer `size-4` (16 px). Aucun indice visuel dans le lecteur ne révèle l'existence du multi-onglets avant d'en ouvrir un second.  
  **Recommandation** : Corriger le pattern WAI-ARIA (roving `tabIndex`, flèches clavier, croix sortie du `role="tab"`), agrandir la cible `×` à `size-6` minimum.

- **[US-3.4] Mobile : `SelectionPromptBar` et `AiActionPlanPanel` sans backdrop, sans `role="dialog"`, sans `safe-bottom` ni Retour Android** *(Mobile)*  
  `src/mobile/phone-app.tsx:723-746`, `src/components/selection-ai.tsx:139-163, 289-309, 342-349`  
  Posés en `absolute bottom-0` sans backdrop, sans `useBackLayer`, sans marge gestuelle basse (`safe-bottom`) et avec des boutons `size-7`/`size-6` (24–28 px).  
  **Impact** : Le bouton Retour Android ferme le mail au lieu du panneau IA ; boutons bas rognés par la barre système.  
  **Recommandation** : Unifier avec le pattern sheet de `AnalysePanel` (backdrop, `role="dialog"`, `safe-bottom`, `useBackLayer`, cibles `min-h-11`).

- **[US-3.5] `AnalysePanel` : pas d'état « Ajouté » sur les RDV, créneaux libres non cliquables, `Escape` inactif sur PC** *(Tous)*  
  `src/components/analyse-panel.tsx:87-154, 178-185, 253-267, 307-332`  
  `EventCard` ne passe jamais en état « Ajouté » (risque de doublons, contrairement à `TaskCard`), les pills de créneaux libres sont des `<span>` inertes, et `Escape` ne ferme pas le panneau sur Desktop (`if (!mobile) return`).  
  **Recommandation** : Ajouter l'état `added` sur `EventCard`, rendre les créneaux cliquables et uniformiser `Escape` + focus initial.

#### Modérés

- **[US-3.6] Surcharge verticale `sticky` dans le lecteur Desktop & deux entrées IA proches** *(PC / Webmail)*  
  `src/desktop/inbox.tsx:3584-3927` — Ouvrir simultanément `AnalysePanel` (`max-h-[48vh]`) et `SelectionPromptBar`/`AiActionPlanPanel` dans le bloc `sticky top-0` écrase le corps du mail ; les boutons `Analyse` (`Sparkles`) et `Prompt IA` (`WandSparkles`) manquent de différenciation. Rendre les panneaux mutuellement exclusifs et clarifier les libellés.
- **[US-3.7] Parité PC vs Mobile dans le lecteur (PJ/PGP de l'historique et détails expéditeur)** *(PC / Mobile)*  
  `src/desktop/inbox.tsx:2470-2531, 3938-4038` vs `src/screens/message-screen.tsx:283-303, 432-449, 733-777` — Sur PC, `messageCard` et `leadReply` n'affichent ni PJ ni PGP, et l'adresse expéditeur longue est tronquée sans tiroir dépliable. Sur Mobile, les PJ n'ont que « Télécharger » (sans « Ouvrir » distinct).
- **[US-3.8] `MailBody` : hauteur initiale `65vh` (sauts de mise en page) & bandeau « Images masquées » systématique** *(Tous)*  
  `src/components/mail-body.tsx:635-680` — `height ?? "65vh"` provoque un grand saut visuel sur les mails courts ; le bandeau « Images masquées » apparaît même sans image distante bloquée, avec des boutons `10.5px` trop petits sur Mobile.
- **[US-3.9] `InvitationBanner` et `MessageTags` : cibles tactiles < 44 px et clavier incomplet** *(Tous)*  
  `src/components/invitation-banner.tsx:180-197`, `src/components/message-tags.tsx:163-245` — Boutons RSVP à `h-7` (28 px) sans `aria-pressed` ; `MessageTags` avec bouton `h-6`, pastilles `size-5`, pas de validation `Enter` ni fermeture `Escape`/clic extérieur.

#### Mineurs

- **[US-3.10] Microcopy des actions lecteur et alertes sécurité** *(Tous)*  
  `src/desktop/inbox.tsx:3820-3858, 4179-4187` — Mélange d'infinitifs/noms/abréviations (« Répondre », « Analyse », « + Agenda »), et bouton « Faire confiance au domaine » qui gagnerait à nommer explicitement le domaine (`Faire confiance à @exemple.fr`).

---

### US-4 — Rédaction, réponse, transfert, pièces jointes & assistance IA

> **User Story** : *En tant qu'utilisateur rédigeant un nouveau mail, répondant à un fil ou transférant un message avec pièces jointes, je veux formater mon texte, insérer images/fichiers et utiliser l'assistance IA sans risque de perte de brouillon ni comportement inattendu.*

**Verdict** : Le glisser-déposer intelligent et le choix des pièces jointes au transfert sont des atouts majeurs, mais plusieurs pièges d'interaction exposent l'utilisateur à des pertes de données (clic sur Cc/Cci, fermeture de pilule brouillon sans confirmation, `Escape` réduisant toute la rédaction) et l'insertion d'image inline est bloquée sur Mobile.

#### Majeurs

- **[US-4.1] Bouton « Ajouter une image » trompeur : joint en PJ au lieu d'insérer inline** *(Tous — critique Mobile)*  
  `src/screens/compose-screen.tsx:568-598`, `src/components/ui/rich-editor.tsx:312-370`  
  Le bouton `Image` de l'en-tête appelle `addFiles(...)` (identique au trombone `Paperclip`) au lieu d'appeler `richEditorRef.current.insertImages(...)`, et `RichEditor` n'a aucun bouton image dans sa barre d'outils.  
  **Impact** : Impossible d'insérer une image dans le corps du mail sur Mobile (où le drag-and-drop n'existe pas).  
  **Recommandation** : Brancher `imageInput` sur `richEditorRef.current.insertImages(...)` (ou ajouter le bouton dans la toolbar de `RichEditor`).

- **[US-4.2] Cliquer sur les boutons « Cc » / « Cci » actifs efface silencieusement les destinataires** *(Tous)*  
  `src/screens/compose-screen.tsx:638-667`  
  `if (showCc) update({ cc: "" }); setShowCc(false);` — Les boutons ressemblent à des bascules d'affichage mais vident définitivement le champ sans confirmation.  
  **Recommandation** : Replier sans effacer (ou ne vider qu'avec confirmation / bouton `×` explicite dans le champ).

- **[US-4.3] `ReplySuggestSheet` & `RewriteSheet` : conflit `Escape`, pas de Retour Android, erreur IA silencieuse** *(Tous)*  
  `src/screens/assist-sheet.tsx:14-70, 154-167, 292-301`, `src/desktop/compose.tsx:95`  
  `Sheet` n'a ni `useEscapeLayer` ni `useBackLayer` : sur PC, `Escape` réduit toute la fenêtre de rédaction au lieu de fermer la sheet IA. Dans `RewriteSheet`, une erreur réseau/LLM est avalée (`catch(() => setAiText(null))`) et remplacée silencieusement par une réécriture locale basique.  
  **Recommandation** : Brancher `useEscapeLayer` + `useBackLayer` dans `Sheet`, afficher explicitement l'erreur IA avec « Réessayer » dans `RewriteSheet`, et retirer le `setTimeout(..., 450)` artificiel dans `ReplySuggestSheet`.

- **[US-4.4] `RichEditor` : champ sans nom accessible, `Escape` dans le popover de lien réduit la fenêtre, lien sur sélection vide inerte** *(Tous)*  
  `src/screens/compose-screen.tsx:934-961`, `src/components/ui/rich-editor.tsx:209, 287-303, 378-410`  
  `<label htmlFor="compose-body">` ne correspond à aucun `id="compose-body"` sur l'élément `contenteditable`. `Escape` dans le popover de lien ne stoppe pas sa propagation (`DesktopCompose` réduit la rédaction). Insérer un lien sans texte sélectionné ne fait rien.  
  **Recommandation** : Poser `id="compose-body"` + `aria-label="Message"` via `editorProps.attributes`, stopper `Escape` sur le popover, et insérer l'URL comme texte cliquable si la sélection est vide.

#### Modérés

- **[US-4.5] Confirmation « Objet/message vide » contournant `preSendGuard` & erreur d'adresse rouge dès la 1re lettre** *(Tous)*  
  `src/screens/compose-screen.tsx:455-466, 706-710, 1032-1057` — Confirmer l'envoi sans objet appelle `send()` directement sans passer par `runGuardAndSend()` ; l'alerte rouge `Adresse invalide` apparaît dès la première lettre tapée dans À/Cc/Cci avant toute sélection. Valider au séparateur/blur et chaîner `runGuardAndSend()`.
- **[US-4.6] Pilule de brouillon réduit : `×` supprime le brouillon sans confirmation ; fenêtre flottante sans `role="dialog"`** *(Tous)*  
  `src/desktop/compose.tsx:273-296, 361-370`, `src/mobile/phone-app.tsx:655-662` — Cliquer `×` sur la pilule réduite appelle directement `closeCompose` sans confirmation ni sauvegarde en brouillon. Sauvegarder en brouillon avec toast (ou demander confirmation) et ajouter `role="dialog"`.
- **[US-4.7] `QuotedBlock` non sélectionnable (`pointer-events-none`) & flash de chargement dans `ConversationPanel`** *(Tous)*  
  `src/components/quoted-block.tsx:29`, `src/components/conversation-panel.tsx:49-70, 105` — Impossible de copier une référence dans le message cité pendant la rédaction ; flash visuel à l'ouverture de la conversation et boutons sans `focus-ring`.
- **[US-4.8] « Suggestion de réponse » masqué si l'objet est modifié & doublon visuel des PJ au transfert** *(Tous)*  
  `src/screens/compose-screen.tsx:177, 762-895, 1127-1138` — `isReply` devrait vérifier `Boolean(draft.threadId || draft.replyTargetId)` ; les PJ transférées cochées apparaissent simultanément dans deux listes superposées.

#### Mineurs

- **[US-4.9] Raccourci `Ctrl+Entrée` / `Cmd+Entrée` absent pour envoyer & cumul taille PJ non affiché** *(PC / Webmail)*  
  `src/screens/compose-screen.tsx`, `src/components/recipient-suggestions.tsx:87` — Brancher `Ctrl/Cmd+Enter` pour appeler `requestSend()` et afficher le poids cumulé des PJ par rapport à la limite.
- **[US-4.10] `ConversationPanel` & `DesktopComposePage` orphelin** *(Tous / PC)*  
  `src/components/conversation-panel.tsx:191-201`, `src/desktop/compose-page.tsx:158-160` — Remplacer le bouton « Répondre à ce message » par un badge sur le message déjà ciblé ; afficher « Envoyé » avant fermeture en mode démo orphelin.

---

### US-5 — Agenda & Planification (Kanban / Tâches)

> **User Story** : *En tant qu'utilisateur organisant mon emploi du temps et mes tâches issues de mes mails ou créées manuellement, je veux consulter/créer des événements (y compris journée entière) et piloter mon Kanban de façon cohérente entre PC et Mobile.*

**Verdict** : Sur PC, l'Agenda et le Kanban 5 colonnes sont complets et bien pensés, mais souffrent de 2 bugs critiques (journée entière bloquée, bouton mort sur Mobile), d'un gros déficit de parité Mobile (réglages Kanban ignorés, pas de vue Liste/recherche Agenda, pas d'ajout de sous-tâches) et de violations WAI-ARIA sur les cartes/cellules cliquables.

#### Critiques

- **[US-5.1] Impossible de créer ou sauvegarder un événement « Journée entière »** *(PC & Mobile)*  
  `src/desktop/calendar.tsx:1716-1717, 1761`, `src/screens/new-event-sheet.tsx:66, 269-272`  
  Sur PC, `invalid = !title.trim() || end <= start || missingCaldavHref` bloque l'enregistrement dès que `start === ""` et `end === ""` (`"" <= ""` vaut `true`). Sur Mobile, aucun interrupteur « Journée entière » ne permet d'en créer un.  
  **Impact** : Impossible d'enregistrer un congé, salon ou anniversaire, ni de modifier le titre d'un événement journée entière existant sur PC.  
  **Recommandation** : Ajouter un interrupteur « Journée entière » sur PC et Mobile et exempter la règle `end <= start` lorsque coché.

- **[US-5.2] Bouton mort « Rattacher un mail » dans `TaskScreen` Mobile** *(Mobile)*  
  `src/screens/task-screen.tsx:400-406`  
  Affiché avec une icône `ArrowUpRight` sur toute tâche sans mail lié, mais **dépourvu de gestionnaire `onClick`**.  
  **Impact** : Action visible et cliquable qui ne produit aucun effet.  
  **Recommandation** : Implémenter le sélecteur de mail à rattacher ou masquer ce bouton tant qu'il n'est pas branché.

#### Majeurs

- **[US-5.3] `GuestFreeBusy` affiche les disponibilités de l'événement précédent & se bloque après une erreur réseau** *(PC)*  
  `src/desktop/calendar.tsx:998-1004`, `src/components/guest-free-busy.tsx:81-111`  
  Monté sans `key={detail.id}`, `<GuestFreeBusy>` conserve son cache quand on passe d'un événement A à un événement B. En cas d'erreur, `setGuests([])` empêche tout nouvel essai sans bouton « Réessayer ».

- **[US-5.4] Parité Agenda Mobile fortement réduite (`CalendarScreen` & `NewEventSheet`)** *(Mobile)*  
  `src/screens/calendar-screen.tsx:49-362`, `src/screens/new-event-sheet.tsx`  
  Sur Mobile : aucune recherche, aucune vue Liste/Semaine/Jour, aucun filtrage par calendrier, aucun bouton d'actualisation des sources externes, pas de champ `Description`, pas de sélecteur de collection CalDAV multi-calendriers, et les invités non-e-mail sont ignorés silencieusement.

- **[US-5.5] Accessibilité Agenda PC (`MonthView` & `Timeline`) et rendu « Journée entière » cassé en Semaine/Jour/Liste** *(PC)*  
  `src/desktop/calendar.tsx:290-354, 413-480, 683-686`  
  `MonthView` imbrique des `<button>` dans un `<div role="button">` ; `Timeline` ne permet la création de créneau qu'au clic souris (`clientY`) ; les événements journée entière affichent `–` ou `→ ` vide faute de bande dédiée et d'appel à `timeRange(event)`.

- **[US-5.6] Réglages Kanban (`KanbanSettings`) ignorés sur Mobile** *(Mobile)*  
  `src/screens/planning-screen.tsx:134-140`, `src/screens/task-screen.tsx:296-315`  
  `PlanningScreen` n'importe pas `usePrefs()` : colonnes masquées, renommages, limites WIP, densité, tri par défaut et visibilité de la progression/suggestions configurés dans *Réglages* sont sans effet sur Mobile. `TaskScreen` ignore aussi `columnLabelFor`.

- **[US-5.7] Masquer la colonne `defaultState` dans `KanbanSettings` fait disparaître les nouvelles tâches** *(PC)*  
  `src/components/kanban-settings.tsx:39-64, 198-209`, `src/desktop/planning.tsx:1018, 1502`  
  Masquer la colonne définie par défaut ne bascule pas `defaultState` sur une colonne visible, et `NewTaskForm`/`TaskDetail` proposent encore toutes les colonnes masquées : une tâche créée ou déplacée dedans disparaît du plateau.

- **[US-5.8] Accessibilité Kanban PC : boutons imbriqués dans `role="button"`, pas de recul clavier direct, actions invisibles au tactile** *(PC)*  
  `src/desktop/planning.tsx:791-916`  
  `TaskCard` est un `<div role="button" draggable>` contenant des `<button>` (violation WAI-ARIA), n'offre pas d'action rapide « Colonne précédente » au clavier, et masque ses boutons hors `:hover` (invisibles sur écran tactile).

- **[US-5.9] État vide trompeur dans `PlanningScreen` Mobile (« Aucune suggestion » au lieu de « Aucune tâche »)** *(Mobile)*  
  `src/screens/planning-screen.tsx:499-514`  
  Quand `filter === "all"` et qu'aucune tâche ne correspond (ex. filtre assigné vide), le message affiche *« Aucune suggestion pour l'instant. »* et le bouton « Réinitialiser le filtre » n'apparaît pas (et ne réinitialise pas `assigneeFilter`).

- **[US-5.10] Parité Planification Mobile : pas de recherche/tri, pas d'ajout/suppression de sous-tâches, pas de badge d'environnement** *(Mobile)*  
  `src/screens/planning-screen.tsx:175-284, 456-492`, `src/screens/task-screen.tsx`  
  Filtres d'état et d'assignés mélangés visuellement dans une même rangée ; impossible d'ajouter/supprimer une sous-tâche, d'ajuster la progression manuellement ou de voir l'environnement d'une tâche en vue « Tous ».

#### Modérés

- **[US-5.11] Suppression d'événement local sans confirmation ni Undo sur PC** (`src/desktop/calendar.tsx:1350-1358`) — Contrairement à CalDAV et au Mobile.
- **[US-5.12] Compteurs de filtres Agenda PC mutuellement exclusifs** (`src/desktop/calendar.tsx:1258-1268`) — Un événement issu d'un mail + en conflit + avec invités n'incrémente que « Depuis un mail ».
- **[US-5.13] `EventDetailSheet` : état `deleting` bloqué sur exception & `Escape` non géré** (`src/screens/event-detail-sheet.tsx:37-43, 190-239`).
- **[US-5.14] `EventSuggestionRow` surchargé sur 360 px et bouton « Mail » de 12 px** (`src/components/event-suggestion-row.tsx:33-93`).
- **[US-5.15] `CaldavCollectionPicker` sans `catch` ni bouton Réessayer** (`src/components/caldav-collection-picker.tsx:41-59`).
- **[US-5.16] Changement d'heure de début réinitialisant la durée à 60 min dans `NewEventForm`** (`src/desktop/calendar.tsx:1943-1946`).
- **[US-5.17] `NewTaskDialog` PC : hauteur non scrollable (CTA coupé sur petit écran) & conflit `Escape` avec `TaskDetail`** (`src/desktop/planning.tsx:932-948, 1387-1430`).
- **[US-5.18] `PlanningScreen` Mobile : `role="button"` imbriquant des `<button>`, pas de `Space`, feuille d'état sans `Escape`, `suggestions` non filtré sur `kind !== "event"`** (`src/screens/planning-screen.tsx:323-583`).
- **[US-5.19] Échéance par défaut divergente (Demain PC vs Aujourd'hui Mobile) et absence des raccourcis « Sans échéance » sur PC** (`src/desktop/planning.tsx:1368-1372` vs `src/screens/new-task-sheet.tsx:34, 124-157`).

#### Mineurs

- **[US-5.20] Accessibilité & cibles tactiles `NewEventSheet` / `GuestFreeBusy` + conflit masqué jusqu'au clic « Créer »** (`src/screens/new-event-sheet.tsx:168, 275-295, 358-369`, `src/components/guest-free-busy.tsx:115-128`).
- **[US-5.21] Cibles tactiles < 44 px dans `NewTaskSheet` / `TaskScreen` / `AssigneePicker` & `key={subtask.title}` risquant collision** (`src/screens/new-task-sheet.tsx:74,134`, `src/screens/task-screen.tsx:179,216,335`, `src/components/assignee-picker.tsx:32`).
- **[US-5.22] Microcopy & icône Kanban** — `1 ouvertes` sans accord (`planning.tsx:302`, `planning-screen.tsx:165`), icône `<UserRound />` sur l'option « Barre de progression » (`kanban-settings.tsx:257`).

---

### US-6 — Réglages, Design System, Thèmes (Clair / Sombre / AMOLED) & Accessibilité transverse

> **User Story** : *En tant qu'utilisateur configurant mes préférences (apparence, notifications, sauvegardes, environnements, sécurité) sur PC, Mobile ou Webmail, je veux des réglages fiables, cohérents visuellement dans tous les thèmes et confortables au clavier comme au tactile.*

**Verdict** : Le socle de tokens CSS est propre, mais **le mode Sombre/AMOLED est visuellement dégradé par des backdrops en `bg-ink/25`**, deux réglages Mobile font une promesse non tenue (Aperçu notifications factice, Signature absente), plusieurs classes Tailwind n'existent pas (`bg-tint`), et les couches `z-index` / modales méritent une standardisation urgente.

#### Critiques

- **[US-6.1] Paramètre mobile « Aperçu du texte » (notifications) factice — jamais persisté ni branché** *(Mobile)*  
  `src/screens/settings-screen.tsx:275, 1318-1358`  
  `useState<PreviewMode>("unlocked")` local uniquement : le choix est perdu à la fermeture de l'écran et n'influence jamais les notifications.  
  **Impact** : Faux sentiment de confidentialité sur écran verrouillé.  
  **Recommandation** : Persister `notifications.preview` dans `usePrefs()` et le brancher au système de notifications, ou retirer le contrôle tant qu'il n'est pas fonctionnel.

- **[US-6.2] Éditeur de signatures absent sur Mobile malgré une promesse explicite dans l'UI** *(Mobile)*  
  `src/screens/settings-screen.tsx:187, 546-549` (vs `src/desktop/settings.tsx:1742-1772`)  
  La description du groupe annonce *« Boîtes mail, environnements, signatures »* et affiche un badge *« Signature e-mail »* avec icône crayon qui est un simple `<span>` inerte ; `SignatureEditor` n'est jamais importé sur Mobile.  
  **Recommandation** : Intégrer `SignatureEditor` dans `SettingsScreen` (ou ouvrir un sous-écran dédié au clic sur ce badge).

- **[US-6.3] Backdrops de modales en `bg-ink/25` / `bg-ink/30` → voile blanc laiteux en Sombre & AMOLED** *(Tous — Sombre & AMOLED)*  
  `src/index.css:65` + 17 occurrences (`backend-status.tsx`, `devices-settings.tsx`, `mcp-approval.tsx`, `shortcuts-overlay.tsx`, `category-manager-sheet.tsx`, `mail-context-menu.tsx`, `desktop/search.tsx`, `desktop-shell.tsx`, `desktop/inbox.tsx`, `desktop/calendar.tsx`, `desktop/planning.tsx`, `event-detail-sheet.tsx`, `planning-screen.tsx`, `compose-screen.tsx`).  
  En mode sombre/AMOLED, `--ink` vaut `#f4f1fa` : un scrim `bg-ink/30` éclaircit le fond noir pur en gris laiteux au lieu de l'assombrir.  
  **Recommandation** : Créer un token `--scrim` (`rgba(27,21,35,0.28)` clair, `rgba(0,0,0,0.58)` sombre, `rgba(0,0,0,0.72)` AMOLED) et remplacer les 17 occurrences.

#### Majeurs

- **[US-6.4] Collisions de `z-index` entre bannières, toasts, sheets et modales** *(Tous)*  
  `src/components/ui/notice.tsx:42` (`z-[44]`) passe *sous* les sheets mobile (`z-[45]` dans `phone-app.tsx:1010-1142`) ; `CategoryManagerSheet` (`z-50`) et `TotpPopup` (`z-[55]`) passent sous `BackendBanner` / `ReadOnlyBanner` (`z-[60]`), qui partagent `z-[60]` avec `UpdatePopup` et `DevicesSettings`.  
  **Recommandation** : Centraliser une échelle `--z-*` dans `src/index.css` (bannières `35` < sheets `45` < modales `60` < alertes `70` < menus `80` < toasts `90`).

- **[US-6.5] Classes Tailwind inexistantes `bg-tint` / `hover:bg-tint-hover` dans Sauvegarde & Migration** *(Tous)*  
  `src/components/backup-settings.tsx:67, 567, 701`, `src/components/migration-wizard.tsx:255`  
  Absentes de `@theme inline` (`src/index.css:97-127`) : aucun CSS généré, perte des fonds d'encart et retours au survol. Remplacer par `bg-surface-2/*`.

- **[US-6.6] Suppression d'archive `.lavande` sans confirmation** *(Tous)*  
  `src/components/backup-settings.tsx:438-449, 1125-1132`  
  L'icône corbeille à côté de « Restaurer » appelle directement `backupDeleteFile(filename)` sans confirmation (contrairement à PGP, Appareils et Calendriers). Ajouter une confirmation en 2 temps.

- **[US-6.7] Cibles tactiles < 44 px dans les réglages Mobile et composants partagés** *(Mobile)*  
  `environments-settings.tsx` (pastilles `size-6` 24 px, supprimer/jours `size-8` 32 px, switch local `h-7`), `antispam-settings.tsx` (`ChainToggle` `h-5` 20 px, seuils `py-1`), `settings-screen.tsx` (multiples `min-h-9` 36 px et `py-1`), `pgp-screen.tsx` (`min-h-9`), `devices-settings.tsx` (`h-8`), `backup-settings.tsx` (`py-1`).  
  **Recommandation** : Utiliser systématiquement `Switch` de `primitives.tsx` (zone tactile 44×44 px) et imposer `min-h-11` en contexte mobile.

- **[US-6.8] Fragmentation des modales/dialogs : `useEscapeLayer`, `useBackLayer` et focus trap incomplets** *(Tous)*  
  `category-manager-sheet.tsx` (pas d'Escape), `devices-settings.tsx` (pas de Retour Android), `backend-status.tsx` (pas de Retour Android en sheet), `mcp-approval.tsx` (ni Escape ni Retour), et **aucun focus trap** sur les modales (Tab sort derrière le backdrop).  
  **Recommandation** : Factoriser un `ModalDialog` / `BottomSheet` unique gérant `--scrim`, `useEscapeLayer`, `useBackLayer`, `aria-modal` et focus trap.

#### Modérés

- **[US-6.9] Mélange tutoiement / vouvoiement dans toute l'application** *(Tous)*  
  Exemples marquants : `settings.tsx:1802-1839` (« Votre nom / Votre rôle » suivi 3 lignes plus bas de « ton rôle et ton équipe »), `settings.tsx:3519-3644`, `antispam-settings.tsx:285`, `sync-settings.tsx:115`, `webmail-auth-gate.tsx`, `cleanup-screen.tsx:423`, `calendar.tsx:1450`, `store.tsx:1325`. Acter le tutoiement partout (~90 % déjà en place) et harmoniser les ~15 exceptions.
- **[US-6.10] Jargon technique exposé dans les Réglages** *(Tous)*  
  « démon », « lavande-server », « mode remote », « ASCII armor », « `/learnspam`, `/learnham` », « `DMARC_POLICY_REJECT` », « `React 19 · Vite 7 · Tailwind 4 · Tauri v2` » (`settings.tsx:3977`). Vulgariser les libellés principaux et reléguer les détails techniques en info-bulle/accordéon.
- **[US-6.11] `outline-none` supprimant l'indicateur de focus clavier sur de nombreux champs** *(Tous)*  
  `compose-screen.tsx`, `search-screen.tsx`, `desktop/search.tsx`, `assist-sheet.tsx`, `rich-editor.tsx`, `environments-settings.tsx`, `antispam-settings.tsx`, `local-auth-settings.tsx`, `webmail-auth-gate.tsx`. Remplacer par `.focus-ring` ou `focus-within:ring-2 focus-within:ring-accent` sur le conteneur parent.
- **[US-6.12] Contraste AMOLED (`--line/60` quasi invisible) & barres système Android non adaptées à AMOLED** *(Mobile / AMOLED)*  
  `src/index.css:87-95`, `src/lib/theme.tsx:190`, `src/lib/system-bars.ts:9-12` — En AMOLED, `--line` à 60 % disparaît sur `#000000`, et `applySystemBars(dark)` ne transmet pas `amoled` (les barres Android restent gris foncé `#0e0c13`).
- **[US-6.13] Parité Réglages PC vs Mobile** *(Mobile / PC)*  
  Absents sur Mobile : renommage de compte, dossiers synchronisés par compte (`AccountFolderPicker`), horaires des résumés périodiques & fenêtre tâches, et recherche dans les réglages (qui disparaît aussi sur PC `< 900 px`).
- **[US-6.14] Placeholders personnels codés en dur + option AMOLED active en mode Clair** *(PC & Mobile)*  
  `placeholder="Roman FELDEN"`, `DSI de l'ENSAG`, `romain`, `Roman` (`settings.tsx:749,1806-1830`, `settings-screen.tsx:796-823`, `pgp-screen.tsx:455`) à remplacer par des noms génériques. La case AMOLED (`settings.tsx:1944`, `settings-screen.tsx:1053`) devrait indiquer qu'elle nécessite le mode Sombre (ou basculer automatiquement en Sombre).

#### Mineurs

- **[US-6.15] Scrollbars masquées globalement hors `[data-desktop]`** (`src/index.css:148-150`) — Limiter le masquage à `.no-scrollbar` afin de ne pas cacher les scrollbars des modales `fixed` (`UpdatePopup`, `CategoryManagerSheet`).
- **[US-6.16] `UpdatePopup` boutons `h-10` (40 px) sur mobile** (`src/components/update-popup.tsx:17-18`) — Passer à `min-h-11`.
- **[US-6.17] Checkbox native sur « Mode nuit AMOLED »** (`settings.tsx:1945`, `settings-screen.tsx:1055`) — Remplacer par `ToggleRow` pour la cohérence visuelle.
- **[US-6.18] `AnchoredMenu` se ferme au moindre `scroll` interne & Tab ne ferme pas le menu** (`src/components/anchored-menu.tsx:85`).
- **[US-6.19] `EnvironmentsSettings` empêche d'effacer la dernière lettre lors du renommage** (`src/components/environments-settings.tsx:261-264`) — Garder un brouillon local et valider au `onBlur`.

---

## 3. Plan d'action priorisé

### Lot P0 — Sécurité, confiance & bugs bloquants (à traiter en premier)
1. **PGP Desktop** (`US-3.1`) : remplacer les bandeaux codés en dur par `<PgpNotice status={messagePgpStatus(mail)} />` dans `DesktopInbox` et `DesktopMailPage` + alertes phishing/injection dans `DesktopMailPage` (`US-3.2`).
2. **Backdrops Sombre/AMOLED** (`US-6.3`) : introduire `--scrim` et remplacer les 17 `bg-ink/25` / `bg-ink/30` + remplacer les classes inexistantes `bg-tint` (`US-6.5`).
3. **Événements « Journée entière »** (`US-5.1`) : débloquer la validation PC et ajouter le toggle PC + Mobile.
4. **Contrôles factices/morts Mobile** : brancher ou masquer « Aperçu du texte » (`US-6.1`), intégrer `SignatureEditor` sur Mobile (`US-6.2`), retirer/brancher « Rattacher un mail » (`US-5.2`).
5. **Mode vertical PC** : fermer le tiroir au clic et sur `Échap` (`US-2.1`) + corriger la position de `SelectionBar` (`US-2.2`).
6. **Confirmations & non-perte de données** : ne plus vider Cc/Cci au clic repli (`US-4.2`), confirmer avant suppression d'archive `.lavande` (`US-6.6`), déconnexion serveur (`US-1.6`) et fermeture de pilule brouillon (`US-4.6`).

### Lot P1 — Socle Design System, Modales, Z-index & Clavier/Accessibilité
1. **Échelle `z-index` unifiée** (`US-6.4`) pour que les toasts ne passent jamais sous les sheets et les modales jamais sous les bannières.
2. **Wrapper `ModalDialog` / `BottomSheet` commun** (`US-6.8`) : `useEscapeLayer`, `useBackLayer`, `aria-modal`, focus trap (corrige aussi `US-3.4`, `US-4.3`, `US-5.13`, `US-5.17`).
3. **Accessibilité clavier & ARIA** : `RichEditor` `id="compose-body"` + `Escape` lien (`US-4.4`), onglets multi-mails (`US-3.3`), recherche PC `Enter` (`US-2.6`), suppression des `<button>` imbriqués dans `role="button"` (`US-5.5`, `US-5.8`), remplacement des `outline-none` nus (`US-6.11`).
4. **Cibles tactiles 44 px sur Mobile** : généraliser `Switch` (`primitives.tsx`) et `min-h-11` sur les réglages et feuilles mobiles (`US-6.7`, `US-3.9`, `US-5.14`, `US-5.20`, `US-5.21`).

### Lot P2 — Parité PC / Mobile & Finitions fonctionnelles
1. **Rédaction** : bouton « Ajouter une image » vers `insertImages` (`US-4.1`), `Ctrl/Cmd+Entrée` (`US-4.9`), validation destinataires au séparateur/blur + `preSendGuard` (`US-4.5`), `QuotedBlock` sélectionnable (`US-4.7`).
2. **Kanban & Agenda Mobile** : brancher `usePrefs().kanban` sur Mobile (`US-5.6`), protéger `defaultState` masqué (`US-5.7`), fixer `GuestFreeBusy` (`US-5.3`) et état vide `PlanningScreen` (`US-5.9`), ajouter recherche/vues Agenda et sous-tâches Mobile (`US-5.4`, `US-5.10`).
3. **Boîte & Recherche** : Environnements accessibles en PC `< 1100 px` (`US-2.3`) et Mobile barre compacte (`US-2.4`), historique/Contacts/pagination Recherche Mobile (`US-2.5`), compteur `CleanupScreen` (`US-2.8`), `ConnectScreen` OAuth2 épuré (`US-1.1`).

### Lot P3 — Voix produit, AMOLED & micro-polissage
1. **Voix produit unique (tutoiement)** (`US-6.9`, `US-1.2`) et **suppression du jargon dev/technique** (`US-1.3`, `US-6.10`) + **placeholders génériques** (`US-6.14`).
2. **AMOLED** : contraste `--line` relevé + `applySystemBars(dark, amoled)` sur Android (`US-6.12`) + clarification du toggle AMOLED en mode Clair (`US-6.14`, `US-6.17`).
3. **Détails UX** : `EnvironmentsSettings` renommage (`US-6.19`), `MailBody` hauteur initiale + bandeau images (`US-3.8`), `AnalysePanel` état « Ajouté » & créneaux cliquables (`US-3.5`).
