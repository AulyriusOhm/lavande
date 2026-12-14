# Brise — référence v18

[Éditeur](https://plasma.int.lanro.eu:8443/editor_web/e/lavande-brise-desktop-et-mobile), version 18, et non le ZIP v11. Captures locales dans `artifacts/brise/` : `ref` et `before`, 1440 × 900, 1024 × 768 et 390 × 844. Les données de démonstration des deux interfaces diffèrent. Comparer les alignements, les états et les actions, pas les compteurs. Ne pas ouvrir automatiquement un message non lu pour imiter la sélection de la démo.

| Parcours | Base Lavande | Cible Brise |
| --- | --- | --- |
| Navigation | DesktopApp, PhoneApp, préférences, raccourcis, historique | barre haute sur PC, onglets bas et création séparée sur téléphone, maintien des modules désactivés |
| Comptes et dossiers | environnement, arborescence, compteurs, séparateurs | sélecteur compact, création visible, erreurs de synchro uniquement hors activité |
| Liste et recherche | triage, catégories, résumé, recherche, sélection, clic droit, gestes | onglets, filtres, résumé compact, lignes plates, état sélectionné |
| Lecture | MailBody, ConversationPanel, images autorisées, pièces jointes, invitation, PGP, IA sur sélection | actions en tête, carte du message ; résumé du fil distinct du résumé de boîte, sans exposer de contenu chiffré |
| Rédaction | éditeur existant, Cc/Cci, signatures, PJ, brouillons et file d’envoi | fenêtre normale et agrandie ; ne jamais imiter une signature ou un envoi |
| Agenda et planification | suggestions, RSVP, calendrier, tâches et lien source | vues, navigation et détails ; vérifier les conflits et les états configurables |
| Réglages | écrans PC et téléphone, appareils, TOTP, IA, PGP, synchronisation | groupes Brise selon capacités, sans MCP sur Android |
| Nettoyage | classement par expéditeur, protections, catégories, revue | distinguer volume estimé et suppression confirmée ; pas de compteur fictif |

## Recette et écarts

- Les écrans utilisent les comptes, dossiers, catégories et droits réels. Pas de badge PGP, de profil IA ou de résumé simulé pour reproduire une capture. Le résumé de conversation nécessite une action explicite, un fournisseur prêt et le consentement. Il est limité aux 12 derniers messages autorisés d’un compte et masqué si le périmètre contient un message protégé ou signalé comme dangereux.
- La vue tableau/liste conserve la recherche. Sur téléphone, la liste reste la vue initiale. En tableau, les suggestions sont accessibles via leur filtre. Les tests de calendrier et de planification couvrent les conflits, les invitations avec réponses simulées, la création depuis une suggestion, le lien au message source et la persistance.
- Nettoyage : le compteur, l’analyse de 50 messages au maximum et la revue suivent le compte choisi. Les lots sont confirmés avant archivage ou mise à la corbeille. Une protection indisponible bloque la revue. Un déplacement non confirmé ne valide pas le lot ; les requêtes refusées passent dans la file de synchronisation. Le volume est estimé, pas récupéré. En mode serveur, restaurer depuis le dossier de destination : les identifiants IMAP d’origine ne permettent pas d’annuler le déplacement en sécurité.
- `npm run e2e:ui` : 74 contrôles sur GreenMail, en bureau et téléphone. Les contrôles de réception distinguent le message reçu de sa copie dans les envois. Les captures Chromium utilisent des données de démonstration, sans service de comptes ni de clés PGP.
- `npm run perf:mobile -- --json artifacts/brise/final.json --baseline artifacts/brise/before.json` : CPU ×4, deux cycles. Navigation : 60,5 i/s contre 61 ; p95 16,8 ms contre 16,7 ; travail moyen par transition 101,8 ms contre 122,6. Pire image à 50 ms contre 33,3 initialement ; un premier passage à 66,7 ms a dépassé le budget. Surveiller le premier passage Courrier → Agenda. Les fichiers `before-*.json` mesurent deux images après clic en développement et non la synchronisation.
- À valider hors Chromium : Tauri Linux, WebView Android, gestes et clavier natifs, grands dossiers, reprise après déconnexion, acceptation d’une invitation et relecture depuis un autre appareil sur un vrai serveur CalDAV. Aucune publication.
