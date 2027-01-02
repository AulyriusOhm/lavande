# Notes de version — Lavande

<!--
FORMAT STRICT — SOURCE UNIQUE LUE PAR L'APPLICATION, LA VITRINE ET `scripts/release-updater.mjs`.
Vérifier avant toute release : `npm run check:changelog` (ou `node scripts/changelog.mjs --check --version X.Y.Z`).

Règles de rédaction (notamment pour les LLM lors d'une release) :
1. Une section par version, de la plus récente à la plus ancienne :
   `## [X.Y.Z] — YYYY-MM-DD — Titre court orienté utilisateur`
   (le titre court après la date est fortement recommandé, surtout pour les versions majeures/mineures).
2. Un résumé éditorial optionnel sur 1 à 2 lignes directement sous `## [...]` pour situer l'essentiel.
3. Uniquement les 4 catégories autorisées (dans cet ordre, omettre celles qui sont vides) :
   - `### Nouveautés`
   - `### Améliorations`
   - `### Correctifs`
   - `### Sécurité`
4. Chaque changement est une puce indépendante au format strict :
   `- **Titre court et concret** — Explication claire orientée utilisateur.`
   - Une puce = une seule tâche ou fonctionnalité (ne jamais regrouper plusieurs sujets sur une ligne).
   - Pas de hashes de commit, pas de noms de fichiers/fonctions internes, pas de compteurs de tests, pas de notes d'infrastructure serveur.
-->

## [1.5.5] — 2027-01-02 — Des notifications plus discrètes sur mobile

Choisis les mails qui peuvent te prévenir sur ton téléphone, même quand Lavande est fermée.

### Nouveautés
- **Mails importants uniquement** — Dans Réglages → Synchronisation → Notifications, active ce mode pour limiter les alertes aux mails classés urgents, aux alertes de connexion et aux codes de vérification. Les mails non classés restent silencieux.

### Améliorations
- **Boîte de réception** — Les filtres sont plus faciles à toucher et les objets des mails ont plus de place dans la liste.
- **Lecture sur petit écran** — L’adresse du compte reste lisible quand les informations du fil passent sur plusieurs lignes. Le bouton Répondre se repère plus facilement.
- **Réglages mobiles** — Les rubriques sont regroupées par thème. Le bouton de retour reste à portée de main et tu retrouves ta position dans la liste.

### Correctifs
- **Notifications en arrière-plan** — Android respecte désormais la désactivation des notifications pour tous les comptes ou pour une seule boîte, sans la masquer dans le widget.
- **Alertes sans message** — Une arrivée de mails ne déclenche plus de notification générique quand tous les messages ont été filtrés.

## [1.5.4] — 2026-12-28 — La date du jour en grand dans le widget Agenda

Sur Android, le widget Agenda garde la date du jour bien visible, même quand ton prochain rendez-vous est dans plusieurs semaines.

### Améliorations
- **Deux jours libres** — Si rien n’est prévu aujourd’hui ni demain, la date du jour s’affiche en grand. Le prochain rendez-vous reste indiqué en bas, ou le widget affiche « Rien de prévu » si l’agenda est vide.
- **Rendez-vous du lendemain** — Après le dernier rendez-vous du jour, la date de demain apparaît à côté de chaque horaire sans remplacer celle d’aujourd’hui en haut du widget.

### Correctifs
- **Ouverture du bon jour** — Quand le prochain rendez-vous est lointain, touche la grande date pour ouvrir l’agenda d’aujourd’hui ou le rendez-vous en bas pour afficher sa fiche.

## [1.5.3] — 2026-12-28 — Le courrier et l’agenda sur ton écran d’accueil

Les widgets Android s’adaptent à la place disponible et préparent ta journée du lendemain dès la fin du dernier rendez-vous.

### Nouveautés
- **Raccourcis sur l’écran d’accueil** — Agrandis tes widgets pour ouvrir un message ou un rendez-vous, écrire un mail ou créer un événement sans passer par les menus.
- **Le programme de demain** — L’agenda garde les rendez-vous en cours et ceux de ce soir, puis affiche ceux de demain quand ta journée est terminée.

### Améliorations
- **Widgets plus lisibles** — Le nombre de mails non lus et l’heure du prochain rendez-vous ressortent dans les deux formats, avec les couleurs du système dès Android 12.

### Correctifs
- **Aperçus des widgets Android** — Lavande fournit désormais un aperçu distinct pour la réception et l’agenda aux lanceurs qui affichaient seulement le logo.

## [1.5.2] — 2026-12-28 — Un onglet Umbra plus sobre

La liste des alias laisse plus de place à tes adresses et retrouve les arrondis de Lavande sur Android.

### Améliorations
- **Navigation Umbra** — Le bouton pour masquer l’onglet quitte la bannière. Tu peux toujours choisir de l’afficher dans les réglages de l’extension.
- **Liste des alias** — Le rappel sur le transfert et l’adresse du serveur ne s’affichent plus sous la liste.

### Correctifs
- **Arrondis sur Android** — Le haut de l’onglet Umbra reprend les mêmes coins arrondis que les autres onglets sous la barre d’état.

## [1.5.1] — 2026-12-28 — L’activité de tes alias Umbra

Retrouve tes alias et compare leur activité sans ouvrir chaque adresse.

### Nouveautés
- **Statistiques Umbra** — Consulte les totaux des transferts, envois, réponses et blocages pour les alias affichés, selon les compteurs disponibles.
- **Comparaison par alias** — Repère les adresses les plus utilisées grâce aux compteurs de transferts et d’envois, accompagnés de barres sur grand écran.
- **Copie rapide** — Copie une adresse alias directement depuis la liste.

### Améliorations
- **Onglet Umbra** — Une nouvelle présentation distingue les alias actifs et suspendus sur ordinateur et téléphone.

## [1.5.0] — 2026-12-27 — Ton courrier hors ligne et le suivi de tes rendez-vous

Retrouve tes messages quand la connexion coupe et transforme tes rendez-vous en tâches de préparation ou de suivi.

### Nouveautés
- **Lecture hors ligne** — Dans Réglages → Synchronisation, active la conservation de tes messages sur ordinateur ou téléphone pour relire jusqu’à 60 mails sans réseau, hors pièces jointes et messages chiffrés.
- **Recherche sans réseau** — Retrouve un message parmi ceux du dossier affiché, y compris dans les textes conservés sur l’appareil.
- **Suivi depuis un mail** — Lorsque tu transformes un mail en rendez-vous, coche l’option de suivi pour demander aussi la création d’une tâche dans Planification.
- **Tâches de rendez-vous** — Depuis l’agenda, prépare une réunion ou planifie son suivi en un geste. Lavande propose une échéance en évitant le week-end et garde le lien vers le mail d’origine.

### Améliorations
- **Reprise de la synchronisation** — Retrouve les dernières listes consultées au démarrage et le nombre d’actions en attente sur mobile. Les modifications en attente sont renvoyées au retour de la connexion.
- **Installation sur ton serveur** — Un assistant vérifie la configuration du serveur et du webmail et t’aide à créer ton compte en privé avant la mise en ligne.
- **Compatibilité des extensions** — La boutique et le serveur appliquent les mêmes contrôles aux informations et aux autorisations déclarées par les extensions.

### Sécurité
- **Copies locales** — La conservation du contenu des mails est désactivée par défaut. La désactiver efface les copies hors ligne de ces contenus sur l’appareil.

## [1.2.1] — 2026-12-26 — Mises à jour RPM sous Fedora 45

Si Fedora refuse d’installer cette version faute de clé, suis les instructions de la page de téléchargement de Lavande. Une fois la 1.2.1 installée, Lavande prend en charge la clé pour les mises à jour suivantes.

### Correctifs
- **Une seule demande d’autorisation** — Si une mise à jour RPM échoue ou si tu l’annules, Lavande ne redemande plus ton mot de passe dans une autre fenêtre.
- **Erreurs d’installation plus précises** — Lavande indique si le problème vient de l’autorisation, de la clé de confiance ou de la signature du paquet.

### Sécurité
- **Clé de confiance pour Fedora** — Avec ton autorisation, Lavande vérifie le paquet avec sa clé publique intégrée et ajoute cette clé au trousseau du système uniquement si elle manque.

## [1.2.0] — 2026-12-26 — Tes alias Umbra et une boutique d’extensions

Installe Umbra dans Réglages → Extensions pour gérer tes alias sans quitter Lavande. Si tu utilisais Rspamd, installe et active Anti-spam & phishing pour reprendre le filtrage : tes anciens réglages ne sont pas repris.

### Nouveautés
- **Boutique d’extensions** — Découvre les extensions disponibles, consulte les accès demandés et gère leurs mises à jour dans Réglages → Extensions.
- **Autres catalogues** — Ajoute une source de confiance ou importe une extension signée depuis ton appareil.
- **Onglet Umbra facultatif** — Active « Afficher dans la navigation » dans Réglages → Umbra pour retrouver tes alias à côté de Planification. Tu peux masquer cet onglet sur un appareil sans désactiver l’extension.
- **Gestion des alias** — Crée une adresse, consulte ses statistiques ou suspends son transfert depuis Umbra. Une pastille donne accès aux actions depuis les messages reconnus.
- **Écrire avec un alias** — Choisis un alias Umbra pour envoyer un message ou répondre en texte simple, sans ajouter ta signature personnelle ni citer le message reçu.
- **Filtres et quarantaine** — Ajuste le filtre IA de chaque alias, consulte les décisions d’Umbra et libère les messages retenus après vérification.
- **Outils de rédaction** — Essaie Remerciement pour préparer un court message ou Majuscules ASCII pour convertir du texte en local.

### Améliorations
- **Réglages des extensions** — Chaque extension active a sa propre rubrique sur ordinateur, mobile et webmail.
- **Anti-spam au choix** — L’extension Anti-spam & phishing permet de régler le seuil de détection et le déplacement automatique avec Rspamd. Le dossier Spam et le signalement manuel restent disponibles sans extension.
- **Démarrage du webmail** — Les écrans secondaires se chargent à la première ouverture pour alléger le démarrage.

### Correctifs
- **Reprise hors ligne** — Si le serveur a réattribué les identifiants des messages pendant la déconnexion, Lavande évite d’appliquer une action en attente au mauvais mail.
- **Comptes Zimbra** — La détection des fonctions du serveur ne recharge plus les pages de courrier déjà ouvertes.

### Sécurité
- **Activation explicite** — Les extensions restent désactivées après installation ou mise à jour. Vérifie les accès demandés avant de les autoriser.
- **Origine vérifiée** — Lavande contrôle la signature des extensions et refuse les mises à jour qui changent de source ou de clé de signature.

## [1.1.1] — 2026-12-24 — Plus de place pour lire, même en petite fenêtre

Réduis la fenêtre de Lavande pour retrouver la navigation mobile. Rouvre-la en grand pour revenir aux colonnes, sans perdre le message en cours de lecture.

### Nouveautés
- **Navigation en petite fenêtre** — Sous 800 pixels de large, les onglets passent en bas de l’écran et les messages s’ouvrent en pleine page.
- **Filtres de recherche** — Choisis un expéditeur, un destinataire, un objet, une date ou les mails avec pièce jointe sans avoir à mémoriser les commandes.

### Améliorations
- **Lecture du courrier** — Les colonnes s’adaptent à l’espace disponible. Les actions secondaires passent dans le menu Plus pour laisser toute la largeur à l’objet.
- **Sélection multiple** — Les commandes remplacent les filtres au-dessus de la liste sans masquer les conversations.
- **Suivi des réponses** — Lis le message avant de décider si tu veux changer le statut de la tâche liée.
- **Planification** — Le tableau garde ses cinq colonnes sur un portable et propose une liste quand la place manque.
- **Rédaction** — Les commandes de mise en forme se regroupent dans un menu en petite fenêtre. Une indication près d’Envoyer précise ce qui manque.
- **Réglages** — La recherche reste accessible à côté du sélecteur de rubriques quand le volet latéral se replie.
- **Assistant IA** — Vérifie quels extraits accompagneront ta consigne avant de demander une proposition. Par défaut, aucun mail n’est joint.

### Correctifs
- **Résultats de recherche** — Entrée n’ouvre plus un résultat de la recherche précédente. La conversation choisie au clavier reste visible.
- **Agenda** — L’heure actuelle ne recouvre plus les rendez-vous de la semaine. Dans le mois, un compteur signale les événements qui ne tiennent pas dans une case.
- **Formulaires** — Les champs de création de tâche et de rendez-vous restent accessibles lorsque tu réduis la fenêtre.
- **Navigation au clavier** — Tab reste dans la recherche ou le formulaire ouvert. À la fermeture, le clavier revient à la commande de départ.
- **Brouillons vides** — Réduire un nouveau message vide ne laisse plus de pastille sur les autres écrans.

## [1.1.0] — 2026-12-24 — Prompt IA et suivi des réponses dans la planification

Depuis la boîte de réception, demande un résumé ou prépare un brouillon. Quand une réponse arrive dans un fil lié à une tâche, Lavande te propose de mettre son statut à jour. Tu gardes la main sur chaque action.

### Nouveautés
- **Prompt IA dans la boîte de réception** — Sur PC et mobile, choisis un compte et une période ou sélectionne des messages. Tu peux demander une synthèse ou préparer un mail, une tâche ou un rendez-vous. Rien n’est envoyé ni enregistré sans ta validation.
- **Réponses liées aux tâches** — Un bandeau dans Planification signale les nouvelles réponses, même si le mail d’origine n’est plus dans la liste affichée. Consulte l’extrait, change le statut de la tâche ou ignore la proposition.

### Améliorations
- **Résumé plus lisible** — Les messages à traiter et leurs échéances apparaissent en premier. Déplie les autres groupes à la demande ou réduis le résumé à ses compteurs.
- **Résumé facultatif** — Désactive les résumés dans Réglages → IA pour retrouver la liste des mails juste sous les filtres. Le bouton Prompt IA reste disponible.
- **Clés PGP par compte** — Choisis une adresse pour repérer les clés qui lui correspondent, vérifier leur validité ou créer une clé sans activer automatiquement la signature ni le chiffrement.
- **Connexion à Gmail** — L’écran d’ajout précise quand utiliser un mot de passe d’application pour le courrier et quand choisir la connexion Google avancée pour l’agenda et les couleurs des libellés.
- **Confirmations de suppression** — Les suppressions successives ne prolongent plus indéfiniment le même bandeau. Une nouvelle action à annuler conserve tout son délai.

### Correctifs
- **Notifications Android** — Un appui recherche le message dans le bon compte, même si la boîte n’est pas encore à jour. Si le message reste introuvable, Lavande ouvre la réception de ce compte.
- **Couleurs des libellés Gmail** — Les couleurs se mettent à jour progressivement sur les comptes connectés avec Google. Une interruption de la connexion ne les efface plus.
- **Sélection multiple sur PC** — La barre flottante s’adapte à la largeur de la liste pour garder ses boutons accessibles dans une colonne étroite.
- **En-tête sur PC** — Le fond derrière le logo Lavande reste identique quand tu passes du courrier à l’agenda, à la planification ou aux réglages.
- **Bouton Répondre** — Le reflet qui faisait clignoter le bouton pendant la lecture a été retiré.

### Sécurité
- **Extraits partagés avec l’IA** — Tu peux vérifier les extraits avant de lancer un prompt. Lavande retient au maximum 20 messages déjà chargés et exclut les pièces jointes, les mails chiffrés et les messages signalés pour hameçonnage ou tentative de manipulation de l’IA.
- **Renouvellement des clés PGP** — Les clés expirées ou révoquées sont écartées à l’envoi, mais restent disponibles pour lire les anciens messages.
- **Signature indépendante du chiffrement** — Choisir de chiffrer un message ne le signe plus automatiquement lorsqu’une clé privée est disponible.

## [1.0.5] — 2026-12-23 — Protections PGP désactivées par défaut

Les comptes sans configuration PGP n'activent plus le chiffrement ni la signature par défaut lors de la rédaction d'un message.

### Correctifs
- **Protections PGP désactivées par défaut à l'envoi** — Ouvrir un nouveau message, répondre ou transférer depuis un compte sans clé PGP activée n'enclenche plus automatiquement « Chiffrer à l'envoi » ni « Signer à l'envoi », évitant les échecs d'envoi sur les comptes sans clé secrète.
- **Activation PGP explicite par compte** — Dans Réglages → Sécurité & PGP, un compte sans réglage explicite apparaît désormais désactivé par défaut tant que tu n'actives pas PGP pour cette boîte.

## [1.0.4] — 2026-12-22 — Notifications respectant le périmètre des comptes

Un compte dont les mails sont désactivés dans son périmètre (par exemple un compte Google ajouté uniquement pour l'agenda) ne déclenche plus aucune notification sur téléphone.

### Correctifs
- **Notifications coupées quand les mails d'un compte sont désactivés** — Désactiver le périmètre Mails d'un compte (à l'ajout ou depuis les réglages sur PC, mobile ou webmail) coupe immédiatement les notifications mobiles, les alertes de code de connexion et le réveil push pour ce compte.
- **Veille et synchronisation de fond alignées sur le périmètre** — Les comptes sans dossier de réception synchronisé ou dont les mails sont désactivés ne maintiennent plus de veille en arrière-plan ni de relevé inutile de la boîte de réception.

## [1.0.3] — 2026-12-20 — Couleurs des libellés Gmail et connexion simplifiée

Les libellés Gmail affichent désormais leurs couleurs dans les dossiers et sur tes messages. En mode serveur ou webmail, ajouter un compte Gmail se fait directement avec un mot de passe d'application, sans configuration Google Cloud.

### Nouveautés
- **Couleurs des libellés Gmail** — Les libellés colorés définis dans Gmail s'affichent avec leur couleur d'origine dans la liste des dossiers et sous forme de pastilles sur les conversations et dans le lecteur, sur PC, mobile et webmail.
- **Identifiants OAuth Google dans les réglages avancés** — Les administrateurs d'un serveur Lavande peuvent enregistrer ou retirer un client Google « Application Web » directement depuis les options avancées de Réglages → Comptes, sans modifier la configuration du serveur.

### Améliorations
- **Ajout d'un compte Gmail simplifié en mode serveur** — Lorsque le serveur ne dispose pas de client Google Cloud configuré, l'assistant propose directement la connexion par mot de passe d'application avec un lien vers la page Google dédiée, et replie l'option OAuth2 avancée.

## [1.0.2] — 2026-12-19 — Nouvel accueil et menus plus lisibles

Dès le premier lancement, choisis entre ajouter une boîte mail et connecter ton serveur Lavande. Les réglages et les menus restent lisibles même sur les petits écrans.

### Améliorations
- **Accueil illustré** — Le paysage passe du jour à la nuit selon ton thème. Les deux choix de connexion sont visibles sans faire défiler l’écran, même sur un petit téléphone.
- **Ajout de compte simplifié** — Choisis ton fournisseur pour voir les options de connexion adaptées. Pour Gmail et Outlook, la saisie d’un mot de passe d’application reste accessible sur demande.
- **Connexion à un serveur Lavande** — Les instructions indiquent où trouver le code dans le webmail. Les libellés de l’adresse et du code restent visibles pendant la saisie.
- **Aperçu de la couleur d’accent** — Dans Réglages → Apparence, un exemple de boîte de réception montre la couleur choisie sur le texte, l’icône et le compteur de messages.
- **Actions des mails sur mobile** — Après un appui long, la liste des actions défile sans masquer le sujet ni le bouton Annuler.

### Correctifs
- **Code Microsoft sur petit écran** — Le code reste sur une ligne et le bouton pour ouvrir le site de Microsoft ne dépasse plus du cadre.
- **Menu des dossiers sur PC** — La commande « Marquer les messages chargés comme lus » s’affiche en entier et le menu reste dans la fenêtre quand tu la redimensionnes.
- **Nom du compte sur mobile** — Quand la place manque, le bouton de signature passe sous le nom du compte au lieu de le couper.
- **Historique des versions** — Les titres longs passent à la ligne sous la date et le numéro de version au lieu d’être tronqués.

## [1.0.1] — 2026-12-19 — Détection OVH Pro, assistant de connexion et barre compacte

Correctifs issus des premiers retours sur la 1.0 : détection fiable des serveurs OVH Email Pro / Exchange, assistant de connexion plus lisible et annulable, barre supérieure affinée et fin du zoom excessif sur les mails en texte simple.

### Améliorations
- **Barre supérieure affinée et mode compact réduit** — La barre de navigation sur PC est nettement moins haute au quotidien et se resserre encore davantage lorsque la densité compacte est activée dans les réglages.
- **Assistant de connexion plus sobre et annulable** — Le bouton de vérification est renommé « Tester et continuer », un bouton « Annuler » permet d'interrompre immédiatement une tentative de connexion sans attendre le délai d'expiration, et les effets lumineux excessifs autour de la fenêtre ont été retirés.

### Correctifs
- **Détection automatique des comptes OVH Email Pro et Exchange** — La détection identifie désormais les serveurs de cluster OVH (`proX.mail.ovh.net` / `exX.mail.ovh.net`) au lieu d'imposer l'ancien serveur `ssl0.ovh.net`, associe le bon chiffrement TLS au port 465 et n'écrase plus le libellé du compte par « Configuration trouvée ».
- **Mise en page et état d'erreur de l'assistant de connexion** — Les cartes IMAP et SMTP ne s'affichent plus en même temps que le bandeau résumé, leurs marges et bordures sont alignées, le bandeau n'affiche plus « Serveurs prêts » en cas d'erreur et modifier un champ efface immédiatement l'erreur précédente.
- **Taille du texte dans les mails en texte simple ou préformatés** — Les messages sans mise en page à largeur fixe (notifications système, blocs préformatés, réponses courtes) ne sont plus agrandis à près de 200 % dans le lecteur.

## [1.0.0] — 2026-12-18 — Première version stable

Lavande passe en version 1.0 : une grande passe de stabilisation sur le courrier, l'agenda, la planification, l'IA et le mode client-serveur sur PC, Android et webmail.

### Améliorations
- **Notifications de suppression regroupées** — Supprimer plusieurs mails à la suite regroupe les confirmations en un seul bandeau avec compteur, qui disparaît rapidement au lieu de s'empiler.
- **En-tête harmonisé dans Agenda, Planification et Réglages** — L'arrière-plan derrière le logo et le nom Lavande en haut à gauche suit désormais proprement la barre supérieure sur tous les onglets.
- **Échéances de planification toujours à jour** — Les tâches dont la date limite est dépassée passent automatiquement en retard et apparaissent dans le filtre « En retard » sans devoir les réenregistrer.
- **Suggestions d'agenda reliées au mail d'origine** — Accepter une suggestion de rendez-vous conserve désormais la description et le lien direct vers le message source.

### Correctifs
- **Saisie et démarrage Google Cloud Vertex AI en mode local** — La saisie d'une clé API Vertex AI ou de décision ne s'efface plus en cours de frappe et reste active dès le redémarrage de l'application.
- **Notifications push sans modèle de décision** — Les alertes push fonctionnent désormais même lorsque le triage automatique est désactivé ou temporairement indisponible.
- **Raccourcis clavier cantonnés à la boîte de réception** — Les flèches, « Entrée » et « Tout sélectionner » n'interfèrent plus avec l'Agenda, la Planification, les Réglages ou les fenêtres ouvertes, et les actions groupées répondent après une sélection multiple.
- **Sélecteur de dossiers en fenêtre étroite** — Le menu déroulant des dossiers affiche et sélectionne correctement tous les dossiers standards lorsque la fenêtre est réduite.
- **Étoiles et état lu fiabilisés** — L'ouverture d'un message n'écrase plus son étoile ni son statut répondu, et le marquage étoilé fonctionne aussi depuis l'historique d'une conversation.
- **Navigation et notifications sur mobile** — Le bouton Retour Android ferme le menu d'actions de la boîte sans quitter l'application, toucher une notification ferme les tiroirs ouverts, et « Ouvrir le mail » depuis un rendez-vous affiche bien le message au premier plan.
- **Rédaction détachée et brouillons** — Supprimer ou enregistrer un brouillon depuis une fenêtre détachée ne le laisse plus ouvert en pilule dans la fenêtre principale, et fermer une pilule vide n'enregistre plus de brouillon blanc.
- **Protection des événements CalDAV récurrents et formulaires d'agenda** — Les séries récurrentes CalDAV sont protégées contre l'écrasement accidentel, les calendriers en lecture seule ne sont plus proposés à la création et la vue Jour reste synchronisée avec la date choisie.
- **Édition de tâches fluide en mode serveur** — La saisie rapide dans le titre ou la description d'une tâche en mode serveur ou webmail ne provoque plus de retours en arrière.
- **Restauration de sauvegarde complète** — La fusion d'une archive conserve désormais les réglages projet/région Vertex AI et reconstruit correctement le chaînage des conversations.

### Sécurité
- **Clichés temporaires de sauvegarde protégés** — Les fichiers temporaires créés lors de l'export ou de la restauration d'une archive sont strictement limités au propriétaire du compte.
- **Routage des jetons Vertex AI et OAuth2 durci** — Les jetons Google Cloud ne peuvent plus partir vers un ancien endpoint tiers lors d'un test de connexion, et le renouvellement OAuth2 dispose d'un délai d'attente borné.

## [0.9.24] — 2026-12-18 — Google Cloud Vertex AI et installeur Windows

Lavande prend désormais en charge Google Cloud Vertex AI pour l'assistant et le triage automatique, et propose un installeur Windows prêt à télécharger.

### Nouveautés
- **Google Cloud Vertex AI pour l'assistant IA** — Utilise les modèles Gemini via Vertex AI (mode Express par clé API ou compte de service JSON avec renouvellement automatique) depuis les réglages IA sur PC, mobile et webmail.
- **Vertex AI pour le modèle de décision** — Le triage automatique, la détection de codes de connexion et le bouclier sécurité acceptent désormais Vertex AI avec import direct du fichier JSON de compte de service.
- **Installeur Windows signé** — L'installeur Windows 64 bits est maintenant publié et vérifiable directement depuis la page de téléchargement et le service de mise à jour.

### Améliorations
- **Auto-hébergement clarifié et licence libre** — Le guide d'auto-hébergement détaille désormais la compilation native sans Docker, précise la distinction entre le serveur tout-en-un et l'ancien serveur de synchronisation, et le projet adopte la licence GNU AGPL-3.0.

## [0.9.23] — 2026-12-18 — Fiabilité, sécurité et confort au quotidien

Une grande passe de fiabilité sur toute l'application : des échanges et calendriers mieux protégés, moins de bugs silencieux et une interface plus juste au quotidien.

### Améliorations
- **Étoiles et « lu » sans conflit** — Marquer un fil lu pendant qu'une étoile est posée n'efface plus l'un ou l'autre côté serveur.
- **Fermeture d'onglet fiable** — Fermer l'onglet du message ouvert affiche toujours le bon message suivant.
- **Marquer tout lu plus clair** — L'action depuis un dossier s'appelle désormais « Marquer les messages chargés comme lus » et ne touche qu'au compte et au dossier concernés.
- **Widget agenda toujours à jour** — Le widget d'accueil actualise régulièrement le résumé du jour (journée libre, compte à rebours) même sans changement d'événements.
- **Synchronisation qui conserve son point de reprise** — Les dossiers ne repartent plus en rattrapage complet à chaque passe, et les notifications de nouveaux mails sont rétablies.
- **Envoi depuis une fenêtre détachée** — Un envoi sans réponse affiche une erreur claire au bout de 30 secondes au lieu de rester bloqué sur « Envoi… ».
- **Sélecteur de calendrier CalDAV** — Changer de compte dans les réglages repart bien de la liste du nouveau compte et n'utilise plus le chemin de l'ancien.
- **Raccourci « Demain » juste partout** — La date proposée par la planification tient compte des fuseaux horaires éloignés.
- **Timeline d'agenda en direct** — L'indicateur « maintenant » avance chaque minute sans recharger l'écran.
- **Alertes phishing notifiées** — Une alerte phishing déclenche bien une notification, y compris en mode intelligent.
- **Triage automatique des mails récents** — Le triage automatique examine désormais les mails les plus récents plutôt que les plus anciens.
- **Clé API effacée au changement de fournisseur** — Choisir un autre fournisseur de décision n'envoie plus l'ancienne clé API au nouvel endpoint.
- **Endpoint du bon fournisseur** — La requête IA part vers l'endpoint du fournisseur choisi, même si la configuration enregistrée en désigne un autre.
- **Sessions Copilot conformes au consentement** — La session GitHub Copilot dure aussi longtemps que le temps de consentement annoncé par GitHub.
- **Annulation distincte du délai dépassé** — Une requête annulée par l'utilisateur n'est plus signalée comme un timeout ni relancée automatiquement.
- **Brouillons préservés pendant le chargement d'une pièce jointe** — La saisie et les pièces jointes ajoutées pendant la lecture d'un fichier ne sont plus perdues.
- **Restauration de sauvegarde fiable** — Une sauvegarde restaurée redémarre correctement la synchronisation sans perdre les documents restaurés.
- **Trousseau PGP en sécurité** — Importer plusieurs clés en même temps ne s'écrase plus dans le trousseau.

### Correctifs
- **Calendrier et mail mal formés sans plantage** — Un fuseau horaire inhabituel dans un calendrier reçu ou certains caractères dans un sujet de mail ne font plus planter le service.
- **Téléchargements de pièces jointes simultanés** — Deux téléchargements en même temps ne mélangent plus les indicateurs ni les chemins.
- **Réimport d'une sauvegarde** — Le même fichier de sauvegarde peut être sélectionné deux fois de suite.
- **Message vide mieux détecté** — Un message contenant seulement une balise vide déclenche bien la confirmation « Objet ou message vide ».
- **« Charger plus » ne reste plus bloqué** — La pagination de la recherche se réactive après une erreur.
- **Annuler dans le Nettoyage** — La touche « z » seule n'annule plus une action par erreur.
- **Échap depuis Réglages ou Agenda** — Fermer un panneau avec Échap ne ferme plus le message en arrière-plan ; les menus se ferment une seule fois.
- **Import PGP** — Un bloc de clé privée est refusé avec un message clair au lieu d'être accepté comme clé publique.
- **Fenêtre qui suit le curseur** — Un glisser ou un redimensionnement interrompu ne laisse plus la fenêtre collée au pointeur.
- **Compteur « Sans calendrier » filtré** — Le compteur suit désormais les filtres et la recherche comme les autres compteurs du rail.
- **Compteurs des comptes en échec conservés** — Un compte momentanément injoignable ne fait plus retomber ses décomptes de non-lus à zéro.
- **Barre de sélection cohérente** — La barre propose les bonnes actions quand rien n'est sélectionné et ne garde plus d'identifiants périmés.
- **Bascule manuelle d'environnement** — Choisir un environnement à la main n'est plus ignoré quand aucun changement planifié n'est prévu.
- **Carnet CardDAV** — Un échec passager de synchronisation du carnet n'empêche plus les synchronisations suivantes.
- **Vérification des mises à jour** — Un échec réseau au démarrage ne bloque plus les vérifications pendant 24 h.

### Sécurité
- **Connexion Microsoft protégée** — Le service refuse une adresse de test fournie par une application pour le flux de connexion.
- **Import de calendrier par URL** — Les adresses internes et privées sont bloquées, y compris après redirection.
- **Limites de tentatives par adresse** — Mot de passe, double authentification et appairage sont soumis à la même limite, et un en-tête d'adresse falsifié ne la contourne plus.
- **Identifiants CardDAV** — Les identifiants ne suivent plus une redirection vers un autre hôte.
- **Liens dans les messages** — Seuls les liens http(s) et mailto sont acceptés ; les schémas javascript: et data: sont neutralisés.
- **Domaines de configuration validés** — Les domaines fournis pour la configuration automatique sont strictement vérifiés.
- **Publication des versions** — Le jeton GitHub n'apparaît plus dans la ligne de commande des outils de publication.

## [0.9.22] — 2026-12-17 — Google Decisions, envoi instantané et fiabilité

Envoi de mails sans attente, arrivée de Google dans les modèles de décision, déclinaison visuelle de la vague Brise et deux correctifs clés sur le statut lu et la reconnexion au démarrage.

### Nouveautés
- **Google en fournisseur de modèle de décision** — Choisis Google (Gemini Decisions 1 et 2) dans Réglages → IA pour le triage rapide de tes messages sur ordinateur, téléphone et webmail.

### Améliorations
- **Envoi de mails beaucoup plus rapide** — L’éditeur se ferme dès que le message est accepté par le serveur d’envoi ; la copie dans Envoyés et le marquage de réponse se terminent ensuite en arrière-plan.
- **Vague Brise déclinée dans l’application** — L’onde visuelle du résumé IA habille désormais aussi l’analyse IA, les suggestions d’agenda et de planification, les actions préparées, la fenêtre de mise à jour, l’accueil et le lecteur vide sur ordinateur.

### Correctifs
- **Fils de discussion toujours marqués comme lus** — Ouvrir une conversation ou la marquer comme lue met désormais à jour tous les messages non lus du fil dans le dossier, sans qu’un rafraîchissement simultané ne les repasse en non lus.
- **Reconnexion automatique après mise à jour ou redémarrage** — L’application attend la disponibilité du service local ou distant et reprend toute seule la connexion sans rester bloquée sur le bandeau d’erreur.

## [0.9.21] — 2026-12-16 — Fin des blocages de synchronisation et réactivité sur gros comptes

L’application reste fluide en permanence, même pendant le rattrapage initial de dossiers contenant des dizaines de milliers de messages.

### Améliorations
- **Rattrapage progressif des très gros dossiers** — La synchronisation automatique limite le volume importé par passe (les messages les plus récents en premier) afin qu’un dossier volumineux ne retarde pas les autres dossiers ou comptes.
- **Journalisation locale du démon** — L’application enregistre désormais un journal tournant sur disque pour faciliter le diagnostic en cas d’incident réseau ou de synchronisation.

### Correctifs
- **Suppression des blocages pendant la synchronisation** — Le rattachement des réponses dans les fils de discussion est désormais indexé, ce qui élimine les gels de plusieurs dizaines de secondes lors de l’import de gros dossiers.
- **Navigation fluide pendant la synchronisation** — Lire ses dossiers, ouvrir un message ou lancer une recherche ne se bloque plus lorsqu’une synchronisation écrit en arrière-plan.

## [0.9.20] — 2026-12-16 — Performances générales, chargement instantané et fluidité

Démarrage plus rapide, bascule instantanée entre les vues et les dossiers, échanges réseau compressés et allégés, et synchronisation locale accélérée.

### Améliorations
- **Affichage instantané des dossiers et messages récents** — Les dossiers déjà consultés s’affichent immédiatement au changement de vue, et les messages récemment ouverts se rouvrent sans attente grâce au cache en mémoire.
- **Échanges réseau plus légers et compressés** — Les listes de conversations et les résultats de recherche ne transfèrent plus inutilement le contenu complet des messages avant leur ouverture, et les réponses du serveur sont désormais compressées (Brotli et Gzip).
- **Démarrage et actualisations plus fluides** — L’ouverture de l’application n’attend plus la détection Zimbra, les lectures simultanées d’un même dossier sont regroupées en une seule requête et les rafales de notifications temps réel sont lissées.
- **Bascule instantanée sur ordinateur** — Passer de la boîte de réception à l’agenda, la planification ou les réglages conserve la boîte prête en mémoire pour un retour immédiat, sans recharger la liste.
- **Listes et lecture de mails plus réactives** — Réduction des recalculs d’interface sur ordinateur et mobile, suppression des animations coûteuses sur les lignes et redimensionnement plus fluide des messages HTML.
- **Base locale et synchronisation accélérées** — Les en-têtes et aperçus synchronisés s’enregistrent par lots dans une seule transaction, avec des index dédiés pour accélérer les compteurs de dossiers, les conversations et la recherche.

## [0.9.19] — 2026-12-16 — Lecture à une main et copie des conversations

Sur mobile, les actions courantes restent à portée du pouce. Sur ordinateur comme sur téléphone, tu peux copier tout un échange en texte brut.

### Nouveautés
- **Copier la conversation** — Dans le menu « Plus d’actions » d’un mail, copie les messages dans l’ordre chronologique avec leurs en-têtes et les noms des pièces jointes.

### Améliorations
- **Lecture à une main** — Supprimer, Analyse IA, Agenda et Répondre sont regroupés en bas du message, comme dans la barre de navigation de la boîte.
- **Suivi des tâches sur mobile** — Après une réponse, touche le statut souhaité dans la liste pour mettre à jour la tâche liée au mail.
- **Nouveau message plus compact** — Sur ordinateur, le bouton d’écriture prend moins de place au-dessus des dossiers.
- **Barre latérale allégée** — Sur ordinateur, les détails de la clé PGP restent dans les réglages et ne prennent plus de place sous les dossiers.

### Correctifs
- **Retour en haut de la boîte** — Sur mobile, le bandeau se déplie progressivement au lieu de reprendre sa hauteur d’un coup.

## [0.9.18] — 2026-12-16 — Dossiers fusionnés, synchro multi-dossiers et planification liée aux mails

Les dossiers entrants se rafraîchissent désormais automatiquement en arrière-plan, le résumé IA couvre l’ensemble de ta réception et tes tâches de planification suivent les réponses reçues par mail.

### Nouveautés
- **Dossier fusionné configurable par compte** — Réunis plusieurs dossiers d’un même compte au même endroit (par exemple Réception et Informatique dans un dossier « Tous »), configurable dans *Réglages → Comptes* sur ordinateur et mobile.
- **Planification liée aux réponses par mail** — Lorsqu’un mail est rattaché à une tâche, son statut s’affiche directement dans l’en-tête du message ; si une réponse arrive ensuite dans le fil, Lavande propose en un clic d’actualiser le statut (avec suggestion IA optionnelle) ou d’assigner la tâche au collègue qui a répondu.

### Améliorations
- **Rafraîchissement automatique de tous les dossiers entrants** — Les mails routés automatiquement vers d’autres dossiers que la boîte de réception se synchronisent désormais en arrière-plan sur serveur et en local, avec mise à jour en direct et notifications.
- **Résumé IA multi-dossiers** — Le résumé IA analyse désormais tous les dossiers entrants (ou ceux de ton dossier fusionné) plutôt que la seule boîte de réception principale.

## [0.9.17] — 2026-12-15 — Défilement continu et mises à jour Android

Les conversations plus anciennes se chargent pendant le défilement. Sur Android, une coupure de réseau ne retarde plus d’une journée la recherche de mises à jour.

### Améliorations
- **Chargement au fil du défilement** — Sur ordinateur et mobile, Lavande prépare les conversations suivantes avant que tu arrives en bas de la liste, sans attendre un clic sur « Charger plus ».
- **Dossiers riches en pièces jointes** — Lavande charge les informations sur les pièces jointes des conversations affichées plutôt que celles de tout le dossier.

### Correctifs
- **Mises à jour Android au démarrage** — Si la vérification automatique est activée, Lavande recherche une nouvelle version à chaque démarrage. En cas d’échec, l’application réessaie au retour du réseau, à la reprise ou après cinq minutes.

## [0.9.16] — 2026-12-15 — Fiabilité mobile, sécurité PGP et corbeille en un geste

Une version centrée sur le confort mobile au quotidien, avec une connexion distante plus résiliente, un bouton de suppression accessible en un geste dans les messages et un durcissement cryptographique.

### Améliorations
- **Suppression en un geste depuis un message mobile** — Le bouton poubelle est désormais directement accessible dans la barre supérieure du lecteur de mail sur téléphone, sans ouvrir le menu d’actions.

### Correctifs
- **Connexion distante plus fiable sur téléphone** — Les actualisations en mode serveur lissent désormais les requêtes simultanées et relancent automatiquement les lectures interrompues par une coupure passagère, mettant fin aux erreurs réseau intermittentes.
- **Coins arrondis propres dans le lecteur de mail mobile** — L’arrière-plan teinté de la barre supérieure reste continu derrière les coins arrondis des vues plein écran, sans zones noires sous la barre d’état.

### Sécurité
- **Validation OpenPGP renforcée** — Mise à jour du moteur OpenPGP pour bloquer l’acceptation de clés publiques non signées.
- **Effacement mémoire des secrets et sauvegardes** — Les clés de chiffrement et données déchiffrées du coffre et des archives sont désormais effacées de la mémoire dès la fin de leur utilisation.

## [0.9.15] — 2026-12-14 — Interface mobile affinée, fluidité et ouverture depuis les notifications

Une expérience mobile plus apaisée et plus fluide grâce à la règle des couleurs 60/30/10, un en-tête qui se replie au défilement, un menu d’actions dédié et l’ouverture directe d’un mail depuis sa notification Android.

### Nouveautés
- **Feuille « Actions de la boîte » sur mobile** — Regroupe dans un panneau dédié le nettoyage intelligent avec son compteur, la gestion des tags et catégories, l’affichage compact et l’affichage des filtres et statistiques.
- **En-tête mobile repliable au défilement** — La barre supérieure laisse place au nom du dossier dès que tu parcours tes conversations, libérant davantage d’espace pour la lecture de la liste.
- **Ouverture directe depuis une notification Android** — Toucher une notification de nouveau message ouvre désormais directement la conversation correspondante dans l’application.

### Améliorations
- **Équilibre visuel 60/30/10 en clair, sombre et AMOLED** — Arrière-plan apaisé, surfaces structurées (dont la barre d’onglets inférieure), bande supérieure teintée à coins courbés et couleur d’accent réservée aux actions et états actifs.
- **Identité Lavande et Orchidée dans la barre mobile** — Affiche le logo et le titre typographique Lavande en thème clair et Orchidée en thème sombre et AMOLED, sans police externe chargée par le réseau.
- **Fluidité renforcée sur téléphone** — Rendu paresseux des lignes de messages et des cartes de planification, défilement passif sans blocage et transitions allégées dans l’application mobile.
- **Reprise réseau et rafraîchissement de boîte plus fiables** — La boîte se resynchronise proprement au retour de veille ou après une coupure réseau sans multiplier les requêtes inutiles.

### Correctifs
- **En-tête de l’Agenda mobile désencombré** — Le titre du mois, l’année et les flèches de navigation ne se chevauchent plus sur les écrans étroits.
- **Vue Tableau (Kanban) mobile pleine hauteur** — Les colonnes occupent désormais toute la hauteur disponible avec défilement indépendant, tout en conservant les puces de statut visibles pour sauter directement vers une colonne.
- **Lisibilité du titre de la boîte sur mobile** — Le titre *Boîte de réception* reste lisible sans troncature et les pastilles techniques superflues sont retirées des en-têtes mobiles.

## [0.9.14] — 2026-12-14 — Interface Brise sur PC et mobile, résumé de fil et nettoyage intelligent

Une nouvelle présentation plus claire et cohérente sur ordinateur comme sur téléphone, avec une navigation fixe en haut sur PC, une barre d’onglets épurée sur mobile, le résumé de conversation à la demande et un nettoyage intelligent configurable.

### Nouveautés
- **Navigation Brise sur PC et mobile** — Barre haute unifiée sur ordinateur (logo, onglets fixes et recherche globale) et barre d’onglets plate avec bouton d’action flottant sur téléphone.
- **Résumé de fil à la demande** — Résume l’ensemble d’une conversation en un clic depuis le lecteur PC ou mobile lorsqu’un fournisseur IA est configuré et autorisé, sans jamais exposer les messages chiffrés ou signalés comme dangereux.
- **Réglages du nettoyage intelligent** — Choisis les catégories supplémentaires proposées au nettoyage et gère la liste des expéditeurs protégés directement depuis *Réglages → Nettoyage intelligent*.

### Améliorations
- **Boîte de réception et lecteur harmonisés** — Liste de conversations plus lisible, résumé du jour compact dépliable à la demande, et actions principales placées en tête du lecteur sur PC comme sur téléphone.
- **Nettoyage par compte avec confirmation** — Le compteur, l’analyse et la revue suivent le compte sélectionné, avec confirmation préalable des lots avant archivage ou mise à la corbeille.
- **Rédaction et planification affinées** — Fenêtre de rédaction PC redimensionnable et agrandissable sans perdre sa géométrie, recherche complète des tâches sur mobile et contraste renforcé en mode sombre et AMOLED.

### Correctifs
- **Compteur de nettoyage mobile à jour** — Le badge *Nettoyage* se rafraîchit immédiatement après fermeture de la revue.
- **Défilement du lecteur mobile** — Déplier le résumé d’un fil ne crée plus de zone de défilement imbriquée dans le corps du message.
- **Finitions d’interface** — Correction de l’accord pluriel dans la barre d’annulation du nettoyage et de la recherche vide en vue tableau mobile.

## [0.9.13] — 2026-12-12 — Boîte plus légère et synchronisation plus fiable

Parcours les longues listes de mails sans recharger les conversations déjà affichées. Les actions hors ligne et les mises à jour de l’agenda suivent mieux tes dernières modifications.

### Améliorations
- **Chargement des conversations** — Quand tu demandes la suite d’un dossier, Lavande récupère uniquement la page suivante et limite les animations des longues listes sur PC et mobile.
- **Éditeur à la demande** — Le navigateur charge les outils de mise en forme au moment de rédiger un message ou de modifier une signature.
- **Mises à jour en direct** — La boîte, les réglages et l’agenda partagent la même connexion pour recevoir les changements du serveur.

### Correctifs
- **Étoiles hors ligne** — Si tu changes plusieurs fois l’étoile d’un même message hors connexion, la dernière valeur est conservée à la reprise.
- **Changement de serveur** — Les actions encore en attente cessent de partir lorsque tu changes de connexion.
- **Dernier calendrier supprimé** — Un autre appareil à jour ne recrée plus le calendrier que tu viens de supprimer sur un serveur à jour.
- **Planification à jour** — Une réponse tardive ne remplace plus les tâches et rendez-vous reçus plus récemment.

## [0.9.12] — 2026-12-11 — Modification du mot de passe d'un compte et connexions IMAP apaisées

Mets à jour le mot de passe d'une boîte mail existante sans la supprimer ni perdre son historique, et profite de connexions IMAP plus sobres qui évitent les blocages anti-bruteforce des serveurs stricts.

### Nouveautés
- **Modification du mot de passe d'un compte existant** — Change directement le mot de passe d'une boîte IMAP depuis *Réglages → Comptes* (sur PC, mobile et webmail) ou depuis l'alerte dédiée, avec test de connexion préalable et conservation complète des dossiers et messages en cache.

### Améliorations
- **Synchronisation IMAP plus sobre en connexions** — La synchronisation de fond et la récupération des aperçus réutilisent la session déjà authentifiée au lieu d'ouvrir une nouvelle connexion par dossier, réduisant fortement la charge sur les serveurs mail stricts.

### Correctifs
- **Arrêt automatique sur mot de passe refusé** — Lorsqu'un serveur refuse tes identifiants, Lavande met immédiatement en pause la veille et les synchronisations de fond pour ne plus envoyer de tentatives répétées, affiche un bandeau « Mot de passe requis » et reprend dès le nouveau mot de passe validé.
- **Fin des doubles échecs d'authentification** — Sur un mot de passe invalide, Lavande ne retente plus immédiatement une seconde méthode de connexion avec le même secret, évitant de déclencher les protections anti-bruteforce.

## [0.9.11] — 2026-12-10 — Corrections UI/UX, sécurité PGP, mode AMOLED et accessibilité

Grande passe de fiabilisation de l'interface sur PC, mobile et webmail : bandeau PGP fidèle sur bureau, événements journée entière, signatures sur mobile, mode sombre/AMOLED corrigé, accessibilité clavier/tactile et protection contre la perte de données.

### Nouveautés
- **Éditeur de signatures sur mobile** — Configure et active la signature e-mail de chacun de tes comptes directement depuis *Réglages → Comptes* sur mobile.
- **Événements « Journée entière » sur PC et mobile** — Active l'interrupteur *Journée entière* lors de la création ou l'édition d'un rendez-vous ; ils s'affichent désormais dans une bande dédiée en tête des vues Semaine, Jour et Liste.
- **Raccourci d'envoi clavier** — Appuie sur `Ctrl+Entrée` (ou `⌘+Entrée` sur Mac) dans la fenêtre de rédaction pour envoyer directement ton message.
- **Filtre « Fichiers » sur mobile** — Filtre en un geste les conversations contenant des pièces jointes depuis la boîte de réception mobile.

### Améliorations
- **Mode sombre et AMOLED véritablement sombres** — Les voiles d'arrière-plan des fenêtres et feuilles assombrissent désormais l'écran au lieu d'afficher un voile clair, les bordures AMOLED gagnent en lisibilité et les barres système Android s'adaptent au noir pur.
- **Navigation PC sur petits écrans et écrans verticaux** — Le tiroir des dossiers et environnements est accessible sur les fenêtres étroites, se ferme automatiquement à la sélection ou avec `Échap`, et la barre de sélection multiple ne recouvre plus les messages en split vertical.
- **Recherche mobile enrichie** — L'historique des recherches est mémorisé, les contacts trouvés sont cliquables pour filtrer leurs messages et le bouton *Charger plus* étend les résultats.
- **Accessibilité clavier et confort tactile** — Navigation par flèches dans les onglets multi-mails, piégeage du focus dans les dialogues, touche `Échap` et bouton Retour Android unifiés, et cibles tactiles d'au moins 44 px sur mobile.
- **Parcours de connexion et voix produit harmonisés** — Connexion Google/Microsoft mise en avant sans mélanger les champs mot de passe, chargement explicite du QR code 2FA, tutoiement uniforme et messages clairs sans jargon technique.
- **Réglages Kanban appliqués sur mobile** — Tes colonnes visibles, renommages, barres de progression et suggestions configurés dans *Réglages* s'appliquent désormais aussi dans la planification mobile.

### Correctifs
- **Insertion d'image inline depuis le bouton Image** — Le bouton *Ajouter une image* de la rédaction insère désormais l'image directement dans le corps du message (notamment sur mobile) au lieu de la joindre en fichier séparé.
- **Protection contre la perte accidentelle de données** — Masquer *Cc* ou *Cci* n'efface plus les destinataires saisis, fermer la pilule d'un brouillon réduit l'enregistre en brouillon, et la suppression d'une sauvegarde, d'une catégorie ou la déconnexion du serveur demandent désormais confirmation.
- **Double défilement mobile et sauts de hauteur** — Suppression du double défilement sur mobile dans le corps des messages HTML et réduction des sauts de mise en page à l'ouverture.
- **Retrait des contrôles inactifs sur mobile** — Suppression du bouton non fonctionnel *Rattacher un mail* dans les tâches mobile et du réglage factice d'aperçu de notification.
- **Disponibilités invités et calendriers CalDAV** — Changement de rendez-vous sans conserver le cache précédent et ajout d'un bouton *Réessayer* en cas d'erreur réseau.
- **Priorité d'affichage des notifications** — Les bannières de confirmation (toasts) restent toujours visibles au-dessus des feuilles mobiles et des fenêtres modales.

### Sécurité
- **Statut PGP fidèle sur PC et fenêtre détachée** — Le bandeau de lecture affiche désormais l'état réel de la signature (vérifiée, non vérifiée ou invalide) et l'identité du signataire au lieu d'indiquer systématiquement « Signature vérifiée ».
- **Alertes de sécurité en fenêtre détachée** — Les bandeaux d'alerte hameçonnage, d'injection de prompt IA et de message chiffré verrouillé s'affichent désormais aussi lorsqu'un mail est ouvert dans une fenêtre séparée.

## [0.9.10] — 2026-12-10 — Affichage des nouveaux logos sur PC et cache d'icônes Linux

Correctif garantissant l'affichage des nouveaux logos Lavande et Orchidée dans les paquets installés et le rafraîchissement automatique de l'icône système après mise à jour sous Linux.

### Correctifs
- **Logos Lavande et Orchidée visibles dans les paquets installés** — Les nouveaux logos clair et sombre sont désormais embarqués directement dans le paquet de l'application afin de s'afficher correctement partout (PC, mobile et webmail) sans icône manquante.
- **Rafraîchissement automatique de l'icône système sous Linux** — L'installation ou la mise à jour d'un paquet RPM ou DEB actualise désormais automatiquement le cache d'icônes du bureau afin que le nouveau logo apparaisse dans la barre des tâches et le lanceur d'applications.

## [0.9.9] — 2026-12-10 — Refonte de l'interface, nouveaux logos, mode vertical, AMOLED et Kanban avancé

Nouvelle identité visuelle Lavande et Orchidée, lecteur de mail segmenté, mode écran vertical redimensionnable, thème nuit AMOLED, dossiers de catégories repliables, Kanban entièrement configurable et autodétection serveur renforcée.

### Nouveautés
- **Mode nuit AMOLED pour Orchidée** — Nouvelle case à cocher dans *Réglages → Apparence* (PC et mobile) pour activer un fond noir pur lorsque le thème sombre Orchidée est actif.
- **Mode écran vertical redimensionnable sur PC** — Sur un écran au format portrait, les comptes s'affichent en entier sans troncature et toutes les conversations occupent la hauteur par défaut ; ouvrir un mail active un partage vertical ajustable à la souris ou au clavier avec bouton de fermeture rapide.
- **Dossiers de catégories repliables** — Regroupe tes catégories personnalisées dans des dossiers depuis le gestionnaire de catégories, et retrouve les catégories IA secondaires réunies dans un dossier repliable dédié pour alléger la liste.
- **Réglages du Kanban et assignation Moi + équipe** — Personnalise les colonnes du tableau (visibilité, noms, limites de tâches en cours), la densité, le tri et les valeurs par défaut dans *Réglages → Apparence → Kanban* (PC et mobile), et assigne une tâche en un clic à toi-même ou à n'importe quel membre de ton équipe.
- **Écran de bienvenue et ajout de boîte guidé** — Assistant d'accueil au premier lancement et configuration guidée en trois étapes avec préréglages en un clic (Google, Microsoft 365, OVHcloud, iCloud, IMAP) et réglages techniques repliés par défaut.

### Améliorations
- **Nouveaux logos Lavande et Orchidée** — Nouvelle identité visuelle haute définition qui bascule automatiquement entre Lavande (clair) et Orchidée (sombre) dans l'application, l'onglet du navigateur, le site vitrine et les icônes adaptatives Android.
- **Sélecteur d'environnement compact** — Le bandeau supérieur plein écran laisse place à un sélecteur discret placé juste au-dessus du logo dans la colonne gauche (et dans l'en-tête d'*Agenda*, *Planification* et *Réglages*), toujours invisible si les environnements sont désactivés.
- **Lecteur de mail segmenté et épuré** — Chaque message est présenté dans une carte en trois zones distinctes (*Expéditeur*, *Pièces jointes* et *Corps*) avec objet dynamique multi-lignes jamais tronqué, retrait du badge inutile à côté du logo et rangement du bouton *Étiqueter* dans le menu `···` (PC et mobile).
- **Catégorie « Pour info » repliée par défaut dans les résumés IA** — Les messages informatifs restent condensés sur une ligne compacte avec compteur et aperçu des expéditeurs, dépliable au clic sur PC et mobile.
- **Tableau Kanban PC enrichi** — Recherche texte, filtres rapides *En retard* et *Avec mail*, tri multi-critères, ajout rapide par colonne, actions au survol, gestion complète des sous-tâches avec progression automatique et vidage de *Fait* annulable.
- **AppImage Linux exécutable directement** — Le paquet Linux AppImage est désormais distribué et mis à jour directement sans archive intermédiaire.

### Correctifs
- **Sauvegarde automatique du brouillon lors d'un Prompt IA** — Lorsqu'un brouillon est déjà ouvert ou réduit et que le Prompt IA ou l'Analyse prépare une réponse, l'ancien brouillon est automatiquement enregistré dans *Brouillons* avant d'ouvrir la nouvelle réponse générée.
- **Autodétection OVHcloud et serveurs mail par DNS** — La détection automatique IMAP/SMTP fonctionne désormais sur les domaines hébergés chez OVHcloud et s'appuie en complément sur les enregistrements DNS SRV et MX (Microsoft 365, Google Workspace, Infomaniak, Gandi, iCloud, Fastmail, Zoho).
- **Compatibilité Microsoft Exchange renforcée** — Authentification OAuth2 harmonisée entre IMAP et SMTP, lecture élargie de l'adresse Entra ID et détection automatique des domaines Microsoft 365.

## [0.9.8] — 2026-12-10 — Multi-mails PC, actions IA sur sélection, suivi d'équipe et auto-hébergement

Ouvre plusieurs mails en parallèle sur PC, pilote brouillons, tâches et rendez-vous directement depuis le texte d'un mail, repère les réponses de tes collègues d'un coup d'œil et héberge ton propre serveur Lavande clé en main.

### Nouveautés
- **Multi-mails en onglets et fenêtres séparées sur PC** — Ouvre jusqu'à 12 mails en parallèle dans la barre d'onglets du lecteur (clic milieu, double-clic, Alt+clic ou clic droit, fermeture via `Ctrl+W`) et détache n'importe quel mail dans sa propre fenêtre dédiée pour comparer côte à côte ou sur un second écran.
- **Actions IA sur sélection de texte et prompt multi-actions** — Sélectionne un passage (date, demande, extrait) et fais un clic droit pour copier, ajouter directement à l'agenda ou à la planification, ou utilise le bouton *Prompt IA* pour préparer plusieurs actions en une seule demande (brouillon de réponse, tâche et rendez-vous) toujours soumises à ta validation humaine avant tout envoi ou enregistrement.
- **Suivi intelligent des réponses et de l'équipe** — Ajoute l'adresse e-mail de tes collègues dans *Réglages → Moi et mon équipe* pour voir immédiatement « Répondu » ou « Répondu par Prénom » dans la liste et le lecteur, avec la dernière réponse affichée directement en tête au-dessus du message d'origine et retrait automatique de la vue *À répondre*.
- **Glisser-déposer intelligent de fichiers et d'images** — Glisse directement des documents ou images depuis ton ordinateur dans la fenêtre de rédaction : les images déposées dans le corps s'intègrent au texte, les autres fichiers deviennent des pièces jointes, et un dépôt dans l'en-tête (ou en maintenant `Shift`) joint tout en fichier.
- **Auto-hébergement clé en main avec authentification locale et 2FA** — Déploie ton propre serveur Lavande via Docker sans dépendance externe obligatoire, avec création du compte administrateur au premier lancement, protection par mot de passe et double authentification TOTP dans *Réglages → Sécurité*, et nouveau guide dédié sur `lavande.lanro.eu/auto-hebergement/`.

## [0.9.7] — 2026-12-08 — Environnements et bascule automatique horaire

Sépare tes boîtes mail, agendas et tâches entre plusieurs environnements personnalisables (Perso, Travail…) avec bascule à la volée et planning horaire automatique.

### Nouveautés
- **Environnements personnalisables** — Crée, renomme et colore tes environnements (Perso, Travail ou sur mesure) dans *Réglages → Comptes → Environnements*, puis affecte tes boîtes mail, tes calendriers et tes tâches de planification.
- **Bascule instantanée sur PC et mobile** — Change d'environnement d'un clic depuis la barre supérieure sur PC (raccourci clavier inclus) ou depuis la pilule d'en-tête sur mobile, avec une vue « Tous » toujours accessible ; sans activation, rien n'apparaît dans l'interface.
- **Bascule automatique par jours et horaires** — Programme une ou plusieurs plages horaires par jour de la semaine pour passer automatiquement d'un environnement à l'autre, tout en gardant la priorité temporaire en cas de changement manuel.
- **Sourdine des notifications inactives** — Coupe automatiquement les notifications de nouveaux mails et les rappels d'agenda des environnements inactifs (désactivable dans les réglages).

## [0.9.6] — 2026-12-08 — Export et import des sauvegardes volumineuses

Correctif permettant d'exporter et d'importer des sauvegardes chiffrées dépassant 25 Mo (notamment avec le cache des mails inclus), sur PC, Android et serveur.

### Correctifs
- **Export des sauvegardes de plus de 25 Mo sur PC et Android** — L'enregistrement d'une archive `.lavande` n'utilise plus le plafond de 25 Mo réservé aux pièces jointes : transfert binaire direct sans plafond arbitraire sur PC et jusqu'à 1 Go avec feuille de partage dédiée sur Android.
- **Import de sauvegardes volumineuses sur serveur** — Le serveur accepte désormais l'analyse et la restauration d'archives volumineuses jusqu'à 2 Go (4 Go décompressés) avec délais étendus sans erreur de taille.

## [0.9.5] — 2026-12-08 — Sauvegarde chiffrée et migration vers le serveur

Sauvegarde et restaure toutes tes données Lavande dans une archive chiffrée, programme des sauvegardes automatiques et migre sereinement un poste local vers un serveur Lavande.

### Nouveautés
- **Sauvegarde et restauration sélective** — Exporte tes comptes mail, réglages IA, catégories, agendas, planification, clés PGP, préférences et en option le cache des mails depuis *Réglages → Sauvegarde* (PC, mobile et webmail), puis réimporte tout ou partie en mode fusion ou remplacement.
- **Sauvegarde automatique planifiée** — Programme des sauvegardes chiffrées périodiques avec rotation automatique (en local comme sur ton serveur Lavande), consultables, téléchargeables et restaurables directement depuis les réglages.
- **Assistant de migration local → serveur** — Lors de l'appairage d'un poste déjà configuré en local vers un serveur Lavande (vierge ou déjà peuplé), coche précisément les comptes et fonctionnalités à transférer et fusionner avant de basculer.

### Sécurité
- **Archives protégées par mot de passe** — Chaque sauvegarde est compressée et chiffrée de bout en bout (identifiants, jetons OAuth, clés API et clés PGP privées compris) ; le mot de passe des sauvegardes automatiques reste isolé dans le coffre sécurisé de l'appareil.
- **Reconnexion OAuth guidée après migration** — Les comptes Google transférés entre un poste local et un serveur sont automatiquement signalés pour une reconnexion en un clic dans *Réglages → Comptes* afin d'utiliser les identifiants OAuth propres au serveur.

## [0.9.3] — 2026-12-08 — Refonte des notes de version et historique

Notes de version plus lisibles dans la popup de mise à jour, historique complet consultable dans l'application et nouvelle page dédiée sur le site vitrine.

### Nouveautés
- **Historique complet dans *Réglages → Mise à jour*** — Consulte toutes les versions publiées directement depuis l'application (PC, mobile et webmail), avec la version installée dépliée par défaut, accordéon repliable et filtres par catégorie.
- **Page Notes de version sur lavande.lanro.eu** — Nouvelle page `/notes/` regroupant l'ensemble des mises à jour avec recherche et filtres, complétée par un aperçu de la dernière version dans la section Téléchargement.

### Améliorations
- **Popup de mise à jour par cartes de catégorie** — Les changements sont désormais regroupés en cartes distinctes (*Nouveautés*, *Améliorations*, *Correctifs*, *Sécurité*) avec compteurs et séparation claire entre le titre et l'explication de chaque tâche.
- **Notes de version unifiées et vérifiées** — Un seul fichier `CHANGELOG.md` alimente désormais la popup de mise à jour, l'historique intégré et le site vitrine, avec contrôle automatique du format avant chaque publication.

## [0.9.2] — 2026-12-07 — Disponibilité IA serveur et Copilot

Synchronisation en direct du statut Copilot et messages d'erreur clairs lorsque la génération IA échoue.

### Correctifs
- **Statut Copilot synchronisé en direct** — La connexion ou déconnexion Copilot met immédiatement à jour la disponibilité de l'IA sur le webmail et les clients connectés, sans écraser le fournisseur du serveur par les réglages locaux.
- **Erreurs de génération IA explicites** — Un échec lors de la génération d'une suggestion de réponse affiche désormais un message clair au lieu de rester silencieux.

## [0.9.1] — 2026-12-07 — Pièces jointes au transfert

Contrôle complet des pièces jointes lors du transfert d'un mail ou d'une conversation, sur PC comme sur mobile.

### Nouveautés
- **Choix des pièces jointes au transfert** — Les pièces jointes du message transféré sont jointes par défaut et retirables en un clic, tandis que celles des messages précédents du fil sont proposées juste dessous avec leur origine et des actions « Tout joindre » / « Tout retirer ».

### Améliorations
- **Téléchargement sécurisé avant envoi** — Le bouton d'envoi se verrouille pendant le chargement des pièces jointes transférées, avec mise en cache pour éviter les re-téléchargements IMAP et garde limite à 25 Mo.

## [0.9.0] — 2026-12-06 — Catégories IA, assistant compte et boîtes partagées

Catégories plus intelligentes, assistant d'ajout de compte unifié et meilleure gestion des boîtes partagées.

### Nouveautés
- **Apprentissage automatique des catégories** — Lavande propose des catégories adaptées à partir de tes mails récents et exclut désormais les catégories personnalisées de la vue Prioritaire par défaut.
- **Assistant d'ajout de compte unifié** — Périmètre (mails, agenda, contacts CardDAV), utilisation de l'IA et dossiers affichés se configurent dès la connexion, en mot de passe comme en OAuth.

### Améliorations
- **Résumé IA adapté aux boîtes partagées** — Les mails reçus en Cc, sur une liste de diffusion ou sur une boîte d'équipe ne génèrent plus de fausses actions personnelles ; un réglage dédié « Boîte partagée ou adresse générique » est disponible dans *Contexte & équipe*.

### Correctifs
- **Suppression en rafale sans réapparition** — Animations de sortie fluides sur PC et mobile et verrou empêchant un mail supprimé rapidement de réapparaître lors d'une synchronisation en cours.
- **Barre de sélection multiple dégagée** — La barre flottante d'actions groupées s'affiche désormais au-dessus du dock principal sur PC.

### Sécurité
- **OAuth Google dédié en mode client/serveur** — Les installations client/serveur utilisent un client Web OAuth propre au serveur pour connecter ou reconnecter Gmail sans erreur de redirection.

## [0.8.2] — 2026-12-04 — Détection Zimbra fiable et préchargement serveur

Détection réelle des comptes Zimbra et activation complète du préchargement des mails récents sur le serveur.

### Correctifs
- **Détection réelle des serveurs Zimbra** — Les fonctionnalités Zimbra (étiquettes, filtres, absence, annuaire) ne s'affichent plus sur un compte IMAP classique à mot de passe qui n'est pas Zimbra.
- **Préchargement des corps sur le webmail** — Le serveur embarque désormais le préchargement des mails récents en base pour un affichage instantané.

## [0.8.1] — 2026-12-04 — Synchronisation IMAP Microsoft stabilisée

Fin des refus d'authentification temporaires liés aux connexions simultanées sur les comptes Hotmail et Outlook.

### Correctifs
- **Connexions IMAP sérialisées par compte** — L'établissement de session IMAP est désormais régulé par compte et les synchronisations parallèles sont bornées pour éviter le throttling Microsoft.
- **Reprise automatique sur blocage temporaire** — Les refus transitoires Microsoft déclenchent un nouvel essai progressif au lieu d'afficher une erreur permanente.

## [0.8.0] — 2026-12-04 — Confort quotidien, notifications par catégorie et pièces jointes

Grande fournée de 9 évolutions touchant les pièces jointes, les notifications, le cache des mails récents et la navigation.

### Nouveautés
- **Ouverture directe des pièces jointes** — Un clic sur « Ouvrir » lance le fichier dans l'application par défaut sur PC sans passer par le dossier Téléchargements.
- **Notifications réglables par catégorie** — 13 interrupteurs permettent de choisir précisément quelles catégories notifient ; les codes TOTP notifient toujours et le spam jamais.
- **Préchargement réglable des mails récents** — Le corps des mails récents peut être préchargé en arrière-plan (de 0 à 500 messages, 50 par défaut) depuis *Réglages → Synchronisation*.
- **Premier lancement directement sur serveur Lavande** — Il est désormais possible de se connecter à un serveur Lavande dès le premier démarrage sans ajouter de boîte mail locale.

### Améliorations
- **Interface Zimbra conditionnelle** — Les options propres à Zimbra disparaissent automatiquement lorsqu'aucun compte Zimbra n'est configuré.
- **Navigation mobile uniquement via le dock** — Le geste de balayage horizontal entre onglets a été retiré pour éviter les changements d'onglet involontaires.

### Correctifs
- **Enchaînement fluide à la suppression du mail ouvert** — Supprimer ou archiver le message affiché ferme son contenu avec animation et charge automatiquement le fil suivant.
- **Réponses RSVP sur sources multi-calendriers** — Accepter ou refuser une invitation CalDAV retrouve automatiquement le bon calendrier sans erreur de collection.
- **Liste de confiance anti-spam préservée** — Cliquer sur « Faire confiance au domaine » ajoute le domaine à la liste existante au lieu d'écraser les entrées précédentes.

### Sécurité
- **Blocage des exécutables à l'ouverture directe** — Les scripts et fichiers exécutables sont refusés à l'ouverture directe depuis une pièce jointe et invitent à les enregistrer pour inspection.

## [0.7.0] — 2026-12-03 — Onglet dédié Anti-spam & phishing

Interface dédiée à l'anti-spam et au phishing avec déplacement automatique vers les indésirables et statistiques claires.

### Nouveautés
- **Onglet dédié Anti-spam & phishing** — Réglages complets pour consulter l'état du moteur Rspamd, ajuster les seuils et gérer les expéditeurs ou domaines de confiance.
- **Déplacement automatique vers Spam** — Les messages identifiés comme indésirables peuvent être déplacés automatiquement avec compteur de spams filtrés.

### Correctifs
- **Connexions webmail fluidifiées** — Meilleure gestion du multiplexage HTTP/2 et des sondes serveur pour éviter les blocages prolongés.

## [0.6.9] — 2026-12-03 — Moteur anti-spam et anti-phishing Rspamd

Introduction d'un véritable moteur anti-spam multi-couches (SPF, DKIM, DMARC, listes de réputation et apprentissage) côté serveur.

### Nouveautés
- **Analyse anti-spam Rspamd** — Chaque nouveau message est scoré automatiquement sans bloquer la réception, et les indésirables ne déclenchent plus de notification.
- **Détection de phishing et apprentissage** — Alertes visuelles sur les signaux de phishing et apprentissage spam/légitime depuis les actions utilisateur.

## [0.6.8] — 2026-12-02 — Stabilisation et sécurité client-serveur

Correctifs de démarrage en mode serveur, reconnexion Microsoft et durcissement de l'authentification.

### Améliorations
- **Démarrage fluide en mode serveur** — L'application attend la détection de connexion avant de charger planning, agenda et triage, et purge les caches lors d'un changement de mode.
- **Reconnexion Microsoft simplifiée** — Renouvellement d'un compte Microsoft expiré directement via le flux par code depuis la bannière de reconnexion.
- **Widgets et push Android en mode serveur** — Mise à jour du widget Agenda et gestion complète de l'inscription aux réveils push sur Android.

### Correctifs
- **File hors-ligne (outbox) fiabilisée** — Fin des collisions d'identifiants après un rechargement de l'application.
- **Cache agenda nettoyé** — Les sources d'agenda supprimées sont immédiatement purgées du cache serveur.

### Sécurité
- **Durcissement serveur et déconnexion** — Limitation du débit sur l'appairage, protection CSRF à la déconnexion, en-têtes CSP renforcés et validation stricte des URLs ICS.

## [0.6.7] — 2026-12-02 — IA centralisée et notifications mobile affinées

L'IA des clients connectés à un serveur Lavande passe entièrement par le serveur, et les notifications mobiles deviennent plus précises.

### Nouveautés
- **IA centralisée pour clients PC et Android** — Configuration, clés LLM, résumés, analyses et décisions sont désormais partagés par le serveur et synchronisés en direct, tout en préservant intact le mode local autonome.

### Correctifs
- **Notifications mobiles sur mails non lus uniquement** — Un message déjà lu ou filtré comme indésirable ne déclenche plus de notification sur téléphone.
- **Messages d'erreur réseau explicites** — Les problèmes DNS, TLS ou de connexion affichent la cause réelle au lieu d'une erreur générique.

## [0.6.6] — 2026-12-02 — Connexion Microsoft sans configuration Azure

Connexion aux comptes Microsoft simplifiée sur PC, Android et webmail grâce au flux par code prêt à l'emploi.

### Améliorations
- **Flux par code Microsoft intégré** — Plus besoin de créer une application Azure dédiée pour ajouter un compte Outlook ou Hotmail sur PC, Android ou webmail.

## [0.6.5] — 2026-11-30 — Agenda centralisé, CardDAV standard et suivi hors-ligne

Synchronisation centralisée des agendas côté serveur, découverte CardDAV universelle et visibilité sur la file d'attente hors-ligne.

### Nouveautés
- **Agenda centralisé côté serveur** — Les sources d'agenda et le cache ICS sont stockés et rafraîchis sur le serveur, puis diffusés en direct aux clients connectés et au webmail.
- **Indicateur d'actions en attente** — Un badge discret en bas du rail PC signale le nombre d'opérations mail en attente d'envoi lorsque tu es hors ligne.

### Correctifs
- **Découverte CardDAV RFC 6764** — Les carnets d'adresses CardDAV non-Zimbra fonctionnent désormais via `/.well-known/carddav` sans erreur 405.

## [0.6.4] — 2026-11-30 — Connexion Microsoft par code (device flow)

Ajout des comptes Microsoft par simple saisie d'un code sur microsoft.com/devicelogin, compatible webmail et mode serveur.

### Nouveautés
- **Authentification Microsoft par code** — Écran dédié affichant le code à saisir dans le navigateur avec détection automatique de la validation et rafraîchissement continu du jeton côté serveur.

### Améliorations
- **Guide OAuth adaptatif** — Les instructions d'inscription OAuth s'adaptent automatiquement au mode webmail ou bureau/mobile.

## [0.6.3] — 2026-11-29 — Correctif détection du mode serveur

Correction de la lecture de configuration après bascule vers un serveur Lavande.

### Correctifs
- **Mode serveur reconnu au redémarrage** — Les informations de connexion au serveur sont désormais correctement interprétées par l'interface après appairage.

## [0.6.2] — 2026-11-29 — Correctif appairage client-serveur

Résolution des blocages CORS lors de la validation du code d'appairage.

### Correctifs
- **Validation du code d'appairage fiabilisée** — L'échange du code d'appairage passe désormais par le client HTTP natif avec prise en charge complète des requêtes cross-origin.

## [0.6.1] — 2026-11-29 — Correctif requêtes réseau en mode serveur

Contournement des restrictions WebView empêchant les clients PC Linux de joindre un serveur Lavande.

### Correctifs
- **Transport réseau natif en mode serveur** — Les appels API et le flux temps réel SSE passent désormais par le client HTTP natif de l'application au lieu de la WebView.

## [0.6.0] — 2026-11-29 — Architecture client-serveur et webmail

Lavande peut désormais tourner en mode client-serveur auto-hébergé avec webmail PWA, tout en conservant le mode local classique.

### Nouveautés
- **Serveur Lavande et webmail SSO** — Nouveau serveur autonome hébergeant mails, planification, préférences et agenda, accessible depuis un navigateur en PWA avec authentification OIDC.
- **Appairage par QR code ou code à 6 caractères** — Connexion sécurisée des apps PC et Android au serveur, avec gestion et révocation immédiate des appareils dans *Réglages → Sécurité*.
- **Notifications push et mode hors-ligne** — Réveil instantané via UnifiedPush/ntfy sans exposer le contenu des mails, flux temps réel rejouable et file d'actions optimiste hors-ligne.

## [0.5.12] — 2026-11-27 — Fluidité mobile

Optimisations ciblées des animations et interactions tactiles sur téléphone.

### Améliorations
- **Interactions mobiles plus fluides** — Dock, gestes de balayage, résumé IA et feuilles modales optimisés pour maintenir une fluidité constante sur Android.

## [0.5.11] — 2026-11-27 — Contrastes et finitions visuelles

Passe de polissage sur la lisibilité des couleurs d'accent et l'ergonomie tactile.

### Correctifs
- **Contrastes d'accents et cibles tactiles** — Meilleur contraste des teintes d'accent sur PC et mobile, alignements ajustés et zones cliquables agrandies.

## [0.5.10] — 2026-11-27 — Ajout direct en planification avec choix d'état

Création de tâche plus rapide depuis l'analyse IA d'un mail.

### Nouveautés
- **Choix direct de la colonne Kanban** — Depuis l'analyse IA d'un message, il est désormais possible d'ajouter la tâche directement dans l'état souhaité (À faire, En cours, En attente…).

## [0.5.9] — 2026-11-27 — Correctifs analyse IA et liens mail-tâche

Fiabilisation du passage entre l'analyse d'un mail et la planification.

### Correctifs
- **Bouton « Ajouter à la planif » rétabli** — La création d'une tâche depuis l'analyse IA aboutit de façon fiable.
- **Ouverture du mail lié depuis la planification** — Cliquer sur le mail associé à une tâche ouvre directement la bonne conversation.

## [0.5.8] — 2026-11-27 — Sécurité, concurrence et performances

Durcissement interne de l'application et chargement plus léger de l'interface.

### Améliorations
- **Chargement découpé (code-splitting)** — L'interface charge ses modules à la demande pour un démarrage plus rapide et un bundle allégé.

### Sécurité
- **Durcissement sécurité et concurrence** — Renforcement des contrôles de sécurité et de la gestion concurrente des opérations sur les données locales.

## [0.5.7] — 2026-11-26 — Réglages PC repensés et description IA par le LLM

Navigation rapide dans les réglages sur ordinateur et résumés courts générés par le modèle principal.

### Nouveautés
- **Navigation et recherche dans les réglages PC** — Barre latérale structurée et champ de recherche instantanée pour retrouver n'importe quel réglage en quelques frappes.

### Améliorations
- **Description rapide par le LLM de l'app** — Les aperçus synthétiques des mails peuvent désormais être générés directement par le modèle LLM principal.

## [0.5.6] — 2026-11-24 — 13 catégories de triage précises

Remplacement de la catégorie fourre-tout « Notification » par un classement fin et utile.

### Améliorations
- **13 tags de triage par défaut** — Classement automatique plus pertinent des messages (alertes, factures, livraisons, sécurité, social, newsletter…) pour mieux filtrer la boîte.

## [0.5.5] — 2026-11-24 — Liste de mails repensée et aperçu IA

Lisibilité accrue de la liste de messages avec aperçus configurables.

### Nouveautés
- **Aperçu configurable et description IA** — Choix du niveau de détail affiché dans la liste de mails, avec possibilité d'afficher une courte description générée par IA.

### Améliorations
- **Hiérarchie visuelle de la liste de mails** — Espacement, typographie et mise en avant des informations clés revisités pour un scan plus rapide.

## [0.5.2] — 2026-11-24 — Correctifs agenda, analyse IA et résumés

Trois correctifs ciblés sur la création d'événements et la navigation depuis les résumés.

### Correctifs
- **Choix du calendrier de destination CalDAV** — Lorsqu'une source CalDAV propose plusieurs agendas, le choix de destination est demandé et mémorisé avant la création d'un rendez-vous.
- **Propositions de rendez-vous toujours visibles** — « Proposer à l'agenda » depuis l'analyse IA reste disponible même sur un message ancien ou déjà répondu.
- **Ouverture des mails du résumé hors dossier** — Cliquer sur un objet dans le Résumé IA ouvre la conversation même si le mail n'est pas dans le dossier actuellement ouvert.

## [0.5.1] — 2026-11-24 — Dossiers analysés par compte et volume de triage

Contrôle fin des dossiers inclus dans l'IA et du nombre de mails analysés.

### Nouveautés
- **Choix des dossiers analysés par compte** — Sélection précise des dossiers pris en compte pour le Résumé IA, les suggestions et le triage automatique.
- **Volume de décision réglable** — Possibilité de choisir entre 10 et 200 messages analysés par passe selon le rythme de la boîte.

## [0.5.0] — 2026-11-23 — Densité compacte, images et mises à jour planifiées

Personnalisation poussée de l'affichage de la boîte, gestion des images distantes et fréquence de vérification des mises à jour.

### Nouveautés
- **Mode d'affichage compact** — Option de densité compacte pour voir davantage de conversations à l'écran sur PC et mobile.
- **Autorisation des images par expéditeur** — Déblocage ponctuel ou permanent des images distantes pour les expéditeurs de confiance.
- **Résumé IA sur fenêtre glissante** — Le résumé couvre une période glissante configurable au lieu d'être figé à la journée.
- **Fréquence de vérification des mises à jour** — Choix de l'intervalle de recherche automatique (de 1 h à 7 j) dans *Réglages → Mise à jour*.

## [0.4.2] — 2026-11-23 — Correctif SOAP Zimbra (absence et étiquettes)

Correction de la lecture des réponses serveur Zimbra sur les étiquettes et messages d'absence.

### Correctifs
- **Parsing SOAP Zimbra fiabilisé** — Le message d'absence et les étiquettes Zimbra se chargent correctement sans erreur de format.

## [0.4.1] — 2026-11-23 — Correctif synchronisation des contacts Zimbra

Résolution d'une erreur serveur lors de la récupération du carnet d'adresses Zimbra.

### Correctifs
- **Synchronisation CardDAV Zimbra corrigée** — Fin des erreurs HTTP 400 lors de l'actualisation des contacts Zimbra.

## [0.4.0] — 2026-11-22 — Intégration complète Zimbra et agenda avancé

Prise en charge native des fonctionnalités avancées Zimbra (SOAP, filtres, étiquettes, annuaire) et des agendas professionnels.

### Nouveautés
- **Récurrences et fuseaux horaires dans l'agenda** — Prise en charge complète des événements récurrents et des fuseaux horaires.
- **Invitations de rendez-vous (iTIP / RSVP)** — Bannière Accepter / Peut-être / Refuser directement dans les mails d'invitation avec mise à jour de l'agenda.
- **Contacts CardDAV et autocomplétion** — Synchronisation du carnet d'adresses et suggestions de destinataires à la rédaction.
- **Agendas partagés et disponibilité des invités** — Consultation des agendas partagés et vérification libre/occupé lors de la planification d'une réunion.
- **Filtres, message d'absence, étiquettes et annuaire Zimbra** — Gestion des règles serveur, du répondeur d'absence, des tags et des listes de diffusion GAL directement depuis Lavande.

## [0.3.1] — 2026-11-21 — Correctifs UI, reconnexion OAuth et confidentialité

Corrections rapides sur la suppression, le spam et l'authentification, accompagnées de la page de confidentialité.

### Nouveautés
- **Politique de confidentialité** — Page dédiée détaillant le fonctionnement local-first et la gestion des données sur le site vitrine.

### Correctifs
- **Suppression sans clignotement** — Fin du scintillement visuel lors de la suppression d'un message.
- **Interrupteur spam et reconnexion OAuth** — Correction du basculement spam et de la reconnexion sur jeton OAuth expiré.

## [0.3.0] — 2026-11-21 — IA hybride (Système 1 + Système 2)

Nouvelle architecture IA en deux étages alliant triage instantané, protection anti-phishing, codes TOTP et mode Nettoyage.

### Nouveautés
- **Triage rapide et catégories automatiques** — Classification des nouveaux messages en arrière-plan pour ne solliciter le grand modèle LLM que sur les mails importants.
- **Popup instantané pour les codes TOTP** — Les codes de connexion à usage unique reçus par mail sont proposés dès leur arrivée pour être copiés en un clic.
- **Mode Nettoyage (« Inbox Detox »)** — Regroupe newsletters, anciens codes et notifications en cartes à garder, archiver ou supprimer, sans jamais supprimer automatiquement.
- **Garde-fou avant envoi** — Alerte avant l'envoi en cas de pièce jointe mentionnée mais oubliée ou de question restée sans réponse.
- **Filtrage intelligent des notifications** — Choix entre toutes les notifications, intelligentes, ou urgentes et codes TOTP uniquement.

### Améliorations
- **Résumé IA incrémental et compact** — Seuls les nouveaux mails sont analysés grâce au cache par message, avec mise en page compacte, actions rapides et rendu progressif.

### Correctifs
- **Défilement et interactions du Résumé** — Suppression du double défilement sur PC et mobile et rétablissement des clics sur mobile.

## [0.2.25] — 2026-11-21 — Finitions Android

Polissage visuel de l'application Android et automatisation de la compilation mobile.

### Améliorations
- **En-tête mobile harmonisé et cartes rendez-vous** — Haut d'écran uni mieux intégré à la barre de statut et cartes d'événements clarifiées dans l'agenda mobile.

## [0.2.24] — 2026-11-20 — Rendu HTML fidèle et écrans larges

Rendu beaucoup plus fidèle des newsletters et mails complexes, avec meilleure adaptation aux grands écrans.

### Améliorations
- **Rendu HTML élargi et zoom adaptatif** — Meilleure préservation de la mise en page des mails HTML, volets PC redimensionnables sur une plage plus large et adaptation aux écrans ultrawide.

### Correctifs
- **Chargement des styles dans les mails** — Correction d'un blocage CSP qui empêchait certains styles d'e-mails de s'appliquer correctement.

## [0.2.23] — 2026-11-20 — Liens dans les mails sur Linux

Correction finale permettant aux liens dans le corps des mails d'ouvrir le navigateur sur bureau Linux.

### Correctifs
- **Clics sur les liens des mails rétablis** — Le gestionnaire de clic fonctionne désormais dans la vue isolée des messages sur Linux.

## [0.2.22] — 2026-11-20 — Ouverture du navigateur sous Wayland / KDE

Fiabilisation du passage au premier plan du navigateur sur Fedora et KDE Plasma Wayland.

### Correctifs
- **Activation de la fenêtre navigateur sous Wayland** — L'ouverture d'un lien depuis Lavande lance et active directement le navigateur système sur KDE Plasma.

## [0.2.21] — 2026-11-20 — Gestion fiable des liens externes

Détection réelle des échecs d'ouverture de lien avec message d'information clair.

### Correctifs
- **Repli automatique à l'ouverture des liens** — En cas d'échec du portail système, Lavande bascule sur les lanceurs alternatifs et informe l'utilisateur si aucun navigateur ne répond.

## [0.2.20] — 2026-11-20 — Modèles GitHub Copilot dynamiques

Liste automatique des modèles réellement disponibles sur l'abonnement GitHub Copilot connecté.

### Améliorations
- **Sélecteur de modèles Copilot à jour** — Les modèles proposés dans les réglages IA reflètent ceux de ton abonnement actif, avec repli hors-ligne.

## [0.2.19] — 2026-11-19 — Connexion GitHub Copilot et liens Android

Déblocage de l'accès à l'API Copilot et amélioration de l'ouverture de liens sur Android.

### Correctifs
- **Authentification GitHub Copilot rétablie** — Correction de l'en-tête client qui provoquait une erreur 403 lors des appels Copilot.
- **Ouverture du navigateur sur Android** — Les liens externes s'ouvrent proprement via le navigateur système Android.

## [0.2.18] — 2026-11-19 — Diagnostics Copilot explicites

Messages plus clairs lorsque l'accès à un modèle Copilot est refusé par GitHub.

### Améliorations
- **Refus Copilot expliqués** — En cas de modèle non autorisé ou de limite atteinte, Lavande affiche le compte utilisé et la raison renvoyée par GitHub.

## [0.2.17] — 2026-11-19 — Recherche refondue, contacts auto et fournisseurs IA

Recherche plus rapide et précise, mémorisation automatique des contacts et nouveaux fournisseurs IA.

### Nouveautés
- **Recherche refondue** — Interface de recherche clarifiée avec filtres rapides et résultats plus lisibles.
- **Contacts automatiques** — Les adresses auxquelles tu écris sont mémorisées automatiquement pour l'autocomplétion.
- **Fournisseurs IA GitHub Copilot et OpenAI** — Connexion directe à GitHub Copilot et aux API compatibles OpenAI depuis les réglages IA.

### Améliorations
- **Réponse IA ciblée** — Les suggestions de réponse prennent mieux en compte le message précis auquel tu réponds.

## [0.2.16] — 2026-11-19 — Pièces jointes, retour arrière Android et haptique

Série d'améliorations ergonomiques sur les pièces jointes, les réponses et le retour haptique mobile.

### Améliorations
- **Retour haptique sur mobile** — Légère vibration tactile sur les actions principales (archiver, supprimer, navigation dock).
- **Résumé IA plus compact sur PC** — Carte de synthèse affinée avec retour immédiat lorsqu'une tâche ou un rendez-vous est déjà ajouté.

### Correctifs
- **Badge « Répondu » et fils de réponse** — Les réponses envoyées apparaissent immédiatement liées au mail d'origine.
- **Enregistrement et ouverture des pièces jointes** — Affichage du chemin et bouton « Ouvrir le dossier » sur PC, ouverture directe sur Android.
- **Bouton Retour Android** — Le geste retour ferme désormais la feuille ou le volet ouvert au lieu de quitter l'écran.
- **Systèmes Linux immuables (Bazzite / Fedora Atomic)** — Message clair invitant à utiliser l'AppImage lorsqu'une mise à jour RPM ne peut pas s'appliquer sur un système en lecture seule.

## [0.2.15] — 2026-11-19 — Assistance IA et contexte d'équipe

L'IA devient réellement utile au quotidien avec le briefing structuré, l'analyse de mail et le contexte d'équipe.

### Nouveautés
- **Briefing structuré du Résumé IA** — Résumé clair mis en cache regroupant priorités, actions attendues et informations clés.
- **Analyse de mail avec détection de conflits agenda** — Un bouton « Analyser » résume un fil, vérifie les créneaux disponibles dans ton agenda et prépare une réponse adaptée à ton style.
- **Contexte « Moi et mon équipe »** — Renseigne ton rôle et tes collègues par compte pour des suggestions IA et assignations Kanban pertinentes.

## [0.2.14] — 2026-11-18 — Popup de mise à jour et fidélité HTML

Annonce visuelle des nouvelles versions au démarrage et correctifs issus des premiers retours d'usage.

### Nouveautés
- **Popup de mise à jour au démarrage** — Notification dédiée dès qu'une nouvelle version signée est disponible, avec installation en un clic ou report à plus tard.

### Correctifs
- **Libellés Gmail et accents décodés** — Les noms de dossiers IMAP contenant des caractères accentués s'affichent correctement.
- **Lisibilité des mails HTML en thème sombre** — Correction des contenus illisibles (texte sombre sur fond sombre) dans les messages HTML.
- **Confirmation à la fermeture d'un brouillon** — Fermer la fenêtre de rédaction demande confirmation de manière fiable pour éviter de perdre un message en cours.

## [0.2.13] — 2026-11-18 — Ouverture du navigateur sous KDE Plasma

Correctif dédié à l'ouverture des liens externes sous Linux Wayland.

### Correctifs
- **Ouverture de lien sous KDE Plasma Wayland** — Repli automatique sur les lanceurs bureau lorsque le portail XDG ne répond pas.

## [0.2.12] — 2026-11-18 — Boîte de réception PC enrichie

Améliorations majeures de productivité sur la boîte mail bureau.

### Nouveautés
- **Panneaux redimensionnables** — Ajuste librement la largeur de la liste des dossiers, de la liste des fils et du lecteur de mail.
- **Sélection multiple et actions groupées** — Sélectionne plusieurs conversations pour les archiver, marquer comme lues ou supprimer en une fois.
- **Menu contextuel sur les dossiers** — Accès rapide aux actions de dossier au clic droit.

### Améliorations
- **Non-lus mis en avant et aperçus automatiques** — Les messages non lus ressortent nettement et les aperçus des mails récents se chargent automatiquement.

## [0.2.11] — 2026-11-17 — Notifications par mail reçu

Notifications détaillées pour chaque nouveau message et correctifs sur Exchange et l'appui long mobile.

### Nouveautés
- **Une notification par mail reçu** — Affiche l'expéditeur et l'objet pour chaque nouveau message, application ouverte comme en arrière-plan sur Android.

### Correctifs
- **Messages supprimés dans la boîte unifiée (Exchange)** — Les messages supprimés ne réapparaissent plus temporairement lors de la synchronisation suivante.
- **Appui long sur mobile** — Le menu contextuel n'interagit plus involontairement avec l'arrière-plan.

## [0.2.10] — 2026-11-16 — Boîte unifiée, vue conversation et recherche IMAP

Grande mise à jour de l'organisation des dossiers, des conversations complètes et de la recherche serveur.

### Nouveautés
- **Boîte de réception unifiée** — Tous les comptes réunis en une vue claire, sans mélanger la corbeille ni les spams.
- **Vue conversation complète** — Lecture de tout le fil chronologique (y compris les réponses envoyées) et choix entre affichage groupé ou classique à la rédaction.
- **Réorganisation locale des dossiers** — Glisser-déposer sur PC et mode réordonner sur mobile pour ranger les dossiers à ta guise.
- **Menu contextuel clic droit / appui long** — Actions rapides sur chaque conversation, sur PC comme sur téléphone.
- **Recherche IMAP côté serveur** — Repli automatique sur la recherche serveur pour retrouver des messages anciens absents du cache local.

### Améliorations
- **Visibilité des destinataires À et Cc** — Affichage lisible des destinataires dans le lecteur et récapitulatif repliable dans la rédaction.

## [0.2.9] — 2026-11-16 — Synchronisation récente d'abord et suivi IA

Synchronisation plus rapide des boîtes volumineuses, agenda Zimbra et suivi de consommation IA.

### Nouveautés
- **Agenda Zimbra intégré** — Synchronisation des événements CalDAV Zimbra directement dans l'onglet Agenda.
- **Choix du modèle IA et statistiques de tokens** — Sélection du modèle dans les réglages avec suivi des jetons consommés.

### Améliorations
- **Synchronisation des mails récents en priorité** — Les derniers messages arrivent d'abord et les anciens corps sont purgés automatiquement pour garder un cache léger.
- **Liens automatiques et images intégrées (CID)** — Détection automatique des liens dans les mails texte et affichage fiable des images embarquées.

## [0.2.8] — 2026-11-16 — Fiabilité d'envoi et gestion des comptes

Sécurisation de l'envoi des messages et du cycle de vie des comptes.

### Correctifs
- **Verrou anti-double envoi** — Empêche l'envoi accidentel d'un même message en double lors d'un double-clic.
- **Suppression et ré-ajout de compte fiabilisés** — Nettoie proprement l'état local pour permettre de reconnecter un compte sans conflit.

## [0.2.7] — 2026-11-15 — Agenda Google automatique

Connexion simplifiée entre les comptes Gmail et l'onglet Agenda.

### Nouveautés
- **Ajout automatique de Google Agenda** — Connecter un compte Google propose et raccorde automatiquement son agenda associé.

## [0.2.6] — 2026-11-15 — Correctif widget agenda Android

Correction d'autorisation permettant au widget agenda de se rafraîchir sur Android.

### Correctifs
- **Mise à jour du widget agenda Android** — Les événements du jour s'actualisent correctement dans le widget d'écran d'accueil.

## [0.2.5] — 2026-11-15 — Widgets Android mails et agenda

Premiers widgets natifs Material You pour consulter mails et journée d'un coup d'œil sur téléphone.

### Nouveautés
- **Widgets Android 2×2 Mails et Agenda** — Aperçu direct des messages récents et des prochains rendez-vous depuis l'écran d'accueil, aux couleurs du thème système.

## [0.2.4] — 2026-11-13 — Correctif cartes de compte PC et automatisation release

Correction de mise en page des cartes de comptes et mise en place de la chaîne de release signée.

### Correctifs
- **Actions de compte sur PC** — La rangée d'actions des cartes de compte passe à la ligne proprement au lieu d'être rognée sur les fenêtres étroites.

## [0.2.3] — 2026-11-13 — Calendriers externes, réglages rangés et résumé IA en cache

Première release complète consolidant calendriers externes, réglages structurés et confort mobile.

### Nouveautés
- **Calendriers externes** — Prise en charge des agendas CalDAV, Google et ICS (fichier ou URL) indépendamment des comptes mail, avec périmètre configurable par compte.
- **Suggestions de rendez-vous dans l'agenda** — Les événements détectés par l'IA s'affichent directement dans l'agenda PC et mobile pour être acceptés en un clic.

### Améliorations
- **Réglages organisés en 7 groupes** — Navigation plus claire sur PC et en sous-écrans sur mobile.
- **Résumé IA mis en cache et filtrable par compte** — Sélection de la boîte résumée, aperçu des pièces jointes et exclusion de comptes pour les suggestions IA.

### Correctifs
- **Affichage mobile et liens externes** — Recadrage des mails HTML sur téléphone, étiquettes de compte dynamiques et ouverture des liens dans le navigateur système.
