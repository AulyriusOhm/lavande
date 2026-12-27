# Extensions Lavande — boutique et SDK v2

Dans **Réglages → Extensions**, une extension peut être installée sans recompiler Lavande. L’installation concerne le démon local ou, en mode client-serveur, **tous les appareils autorisés de l’instance mono-utilisateur**, webmail compris. Les traitements ont lieu sur cette instance. La démo publique reste en lecture seule.

## Utiliser la boutique

- **Découvrir** : rechercher et filtrer les paquets par catégorie. L’instantané intégré fonctionne hors ligne avec Remerciement, Majuscules ASCII, Umbra et Anti-spam & phishing. Aucun catalogue public n’est configuré par défaut. L’ouverture de la boutique ne contacte ni les dépôts tiers ni les fournisseurs d’alias.
- **Importer un fichier** : sélectionner un `.lavande-ext` signé (1 Mio au maximum). Comparer la clé publique affichée avec celle communiquée par l’auteur **par un autre canal fiable** avant de confirmer. L’import ne crée pas de source de confiance.
- **Sources** : saisir l’URL complète `https://exemple.org/extensions/lavande-store.json`. Vérifier la clé de la même façon. L’instance relit l’index à la confirmation avec cette clé, puis l’exige à chaque actualisation. Retirer une source désactive ses paquets sans les désinstaller. Pour les réactiver, rétablir la même adresse et la même clé.
- **Installées** : ouvrir l’interrupteur, vérifier les autorisations et confirmer. La désactivation bloque les actions suivantes et efface le jeton local. Elle ne révoque pas le jeton sur le site du fournisseur et n’annule pas une action déjà transmise. La suppression retire le paquet. Le journal garde les 100 derniers événements (date, identifiant, action et résultat), sans texte saisi, alias ou jeton.
- **Mises à jour** : actualiser la source dans **Sources** puis examiner la nouvelle version. Pour un fichier indépendant, importer sa nouvelle version. La mise à jour exige le même identifiant, la même source, la même clé et un numéro supérieur. **Toute installation ou mise à jour laisse l’extension désactivée**, même si ses permissions n’ont pas changé. Une mise à jour efface aussi le jeton. L’instantané intégré est renouvelé avec Lavande ; les sources HTTPS sont indépendantes de son cycle de publication.

Une signature prouve l’origine par rapport à une clé connue, pas la fiabilité d’un auteur. Les noms et descriptions sont déclaratifs. Ne jamais coller de secret dans un champ texte d’extension. Un changement de clé demande une vérification indépendante et une réinstallation, pas une mise à jour silencieuse.

## Accéder aux réglages d’une extension

Une fois activée, chaque extension SDK 2 a sa propre rubrique dans **Réglages**. Sur ordinateur et dans le webmail, cherchez son nom dans **Extensions actives** ou utilisez la recherche des réglages. Sur mobile, la rubrique apparaît après **Sécurité & PGP**. Les panneaux ne s’ouvrent pas automatiquement quand on consulte la boutique.

- Depuis la fiche **Installées**, **Ouvrir les réglages** mène à cette rubrique. **Gérer l’extension** ramène à la liste des installations.
- La désactivation, une mise à jour, la suppression ou le retrait de la source font disparaître la rubrique. Pour la retrouver après une mise à jour, vérifiez les permissions et réactivez l’extension.
- Le manifeste signé déclare déjà tout le nécessaire : `id` fournit un identifiant isolé (`extension:<id>`), `name` le titre et `panel.kind` le panneau et son icône. `category` reste le filtre de la boutique. Pas de nouvelle permission, de chemin ni de code de navigation fourni par le paquet. Les paquets existants fonctionnent sans nouvelle signature.

## Épingler une extension dans la navigation

Une extension active qui propose un onglet peut rejoindre **Courrier · Agenda · Planification · Réglages**. Dans **Réglages → Umbra**, par exemple, choisissez **Afficher dans la navigation**. On retrouve le même choix dans **Apparence → Modules**. Sur PC, mobile et webmail, un seul emplacement est disponible avant **Réglages**. Remplacer un autre onglet d’extension demande confirmation.

L’onglet est masqué par défaut. Le choix reste sur l’appareil, associé à l’identifiant et à la clé publique du paquet. **Masquer l’onglet** ramène au courrier sans désactiver l’extension ni effacer son jeton. L’onglet disparaît si l’extension n’est plus active ou si sa source n’est plus valide. Sa rubrique de réglages et ses permissions restent indépendantes de ce choix.

Côté SDK 2, déclarer `"mainTab": true` à la racine du manifeste signé. `false` ou l’absence du champ ne proposent aucun onglet ; `null` est invalide. L’ancien pilote officiel Umbra 1.0.0 intégré reste éligible sans modifier son paquet signé. L’hôte reprend le titre, l’icône et le panneau existants. Aucune URL, aucun script et aucun droit supplémentaire. Les anciens démons stricts refusent les catalogues contenant le nouveau champ : les mettre à jour avant de diffuser ces paquets.

## Créer sa première extension

Dans le dépôt séparé `lavande-ext`, avec Node.js 22 ou plus récent :

```sh
node scripts/sdk.mjs keygen --key ../ma-cle.pem
node scripts/sdk.mjs init salutation --src mes-extensions
# Adapter mes-extensions/salutation/lavande-extension.json avant de signer.
node scripts/sdk.mjs pack mes-extensions/salutation --key ../ma-cle.pem --out sortie
```

Importer `sortie/packages/salutation-1.0.0.lavande-ext` et comparer avec la clé publique affichée par `keygen`. Garder la clé privée hors des dépôts. Pour publier sa propre source, utiliser `build --src mes-extensions --key ../ma-cle.pem --out catalogue` dans un dossier vide, vérifier le résultat avec `verify catalogue --public-key <clé-publique>`, puis servir uniquement `catalogue/` en HTTPS. Ne pas reprendre les paquets réservés `umbra` et `rspamd` dans un dépôt tiers. Le README de `lavande-ext` décrit les commandes, les exemples et la publication manuelle.

### Contrat de distribution

- Un manifeste `lavande-extension.json` déclare `id`, `name`, `author`, `description`, `category`, `version` (trois entiers décimaux `X.Y.Z`), `sdk: 2`, `permissions` et `panel`. Identifiants ASCII `[a-z][a-z0-9-]{0,47}` ; `greeting` et le préfixe `lavande-` sont réservés. La clé de l’instantané est requise pour `umbra` et `rspamd`.
- `lavande-store.json` et les paquets `packages/<id>-<version>.lavande-ext` sont des enveloppes JSON `{publicKey,payload,signature}` en base64 standard avec padding. Ed25519 signe les octets UTF-8 décodés du `payload`, sans normalisation. Index : `{format:"lavande-store/2",name,packages:[{manifest,sha256}]}`. Paquet : `{format:"lavande-ext/2",manifest,wasm?}`. Le SHA-256 hexadécimal minuscule couvre l’enveloppe exacte du paquet. Clé commune à l’index et aux paquets, manifeste identique exigé. Pas d’archive, de script distant ni de chemin de téléchargement libre.
- Limites : huit sources externes, cent offres par source, trente-deux installations. État privé `extension-store-v2.json`, écrit par remplacement atomique ; secrets dans le coffre de l’instance. Les fichiers locaux de l’instance et le processus hôte doivent rester de confiance.

### Contrat vérifiable du SDK 2

Le [corpus de compatibilité](sdk-v2.json) contient un manifeste `base` et deux listes de substitutions **de premier niveau** (`accepted` et `rejected`). Remplacer `panel` en entier, ne pas fusionner ses champs. Ces cas concernent la structure d’une offre, pas l’autorisation d’installer un paquet réservé. Le même corpus passe dans le validateur de l’éditeur, dans un index signé vérifié en Rust et dans la réponse de boutique consommée par le client. Le test Rust exige aussi que la sérialisation préserve exactement les champs, notamment l’absence de `mainTab`.

Pour produire un paquet portable : JSON UTF-8 sans doublon ni champ inconnu, `sdk` entier littéral `2`, versions sans zéro initial, chaque composante entre `0` et `18446744073709551615`. Textes non blancs sans caractères de contrôle ; maxima en points de code : nom, auteur, libellé et bouton 80, catégorie 40, description 300, modèle 500. Éviter `<` et `>` dans les libellés, boutons et modèles (le SDK refuse les deux, l’hôte historique tolère `>`). Chemins d’alias : 128 caractères au plus, `^/api/[a-zA-Z0-9_/-]+$`, sans `//`, avec le suffixe correspondant. Pour Wasm, déclarer explicitement le maximum de mémoire ; le limiteur de l’hôte protège aussi les anciens modules sans maximum. La validation de l’éditeur ne garantit pas l’exécution dans Wasmi.

Ne pas étendre silencieusement le format : toute évolution ajoute des cas partagés et une recette avec les anciens paquets. Si un ancien lecteur ne comprend plus l’index, conserver un catalogue compatible séparé ou mettre à jour les hôtes avant diffusion. Un nouveau panneau ou droit ne peut pas être activé par le seul SDK. Les API natives de développement et les actions privilégiées des deux paquets réservés ne constituent pas une API tierce.

### Quatre panneaux pris en charge

| `panel.kind` | Contrat |
| --- | --- |
| `template` | `label`, `button`, `template` avec exactement un `{input}`. Substitution texte, sans HTML ni permission. |
| `wasm` | `label`, `button`, `module.wasm` fourni au SDK de publication. Pas de permission. L’hôte écrit l’entrée UTF-8 à l’adresse 0 de `memory`, appelle `run(i32) -> i32` avec la longueur et lit la longueur retournée à la même adresse. |
| `aliases` | `infoPath`, `aliasesPath`, `activePath` sous `/api/` avec suffixes `/info`, `/aliases`, `/active-aliases`. Permissions dans l’ordre : `credentials`, `network`, `remote_write`. L’utilisateur choisit le domaine. L’hôte construit les requêtes et gère le jeton, jamais le paquet. |
| `rspamd` | Panneau sans paramètre réservé au paquet officiel `rspamd`. Permissions dans l’ordre : `mail_scan`, `spam_move`, `spam_learn`. L’hôte ne fournit aucun contenu de message au paquet. |

Le panneau texte reçoit au plus 4 096 octets. Wasmi interprète un binaire de 128 Kio maximum dans une instance neuve par appel : pas d’import, de WASI ni de fonction `start`, une mémoire de 1 à 16 pages de 64 Kio, sortie UTF-8 de 4 096 octets maximum, budget de 1 000 000 unités de calcul, limites de pile et de récursion. Le mode `portable-dispatch` est nécessaire, y compris en développement. Le budget borne le calcul, pas une durée murale précise. **Isolation logique dans le processus, pas de processus séparé.** Aucun accès des modules aux fichiers, à SQLite, au réseau, à Tauri, au DOM, aux messages ou au coffre. Un nouveau type de contribution nécessite un changement de l’hôte. Un paquet ne peut pas injecter de thème, de badge ou de JavaScript dans le lecteur.

## Anti-spam & phishing — extension officielle facultative

Le dossier Spam, les déplacements manuels, les listes de confiance et les protections du lecteur restent dans Lavande. La rubrique **Anti-spam & phishing** n’existe que lorsque l’extension est active. **Aucune migration** : les anciens champs `rspamd_*`, l’API de configuration IA et les sauvegardes ne peuvent pas activer l’extension. Le champ public `rspamd_enabled` est seulement le reflet de l’autorisation effective. La sonde de l’ancienne route IA a été supprimée.

1. Installer le service Rspamd séparément, sur la machine du démon ou du serveur qui relève les messages. Pour Docker, voir [Auto-hébergement](SELFHOST.md#anti-spam-serveur-rspamd--valkey).
2. Dans **Découvrir**, installer **Anti-spam & phishing**. Dans **Installées**, activer l’extension après lecture des permissions. Aucun paquet tiers ne peut déclarer ce panneau ou utiliser ces permissions. Le paquet officiel est déclaratif : l’adaptateur Rust reste compilé avec l’hôte ; le panneau React est chargé à la demande. Aucune API générique de lecture du courrier n’est ouverte aux extensions.
3. Dans **Réglages → Anti-spam & phishing**, cliquer sur **Tester Rspamd** pour vérifier les deux services. Il n’y a pas de sonde automatique. Le démon d’analyse et son contrôleur sont limités à `127.0.0.1:11333` et `127.0.0.1:11334`, sans proxy ni redirection. Vérifier la configuration de ce service local avant d’autoriser l’analyse : ses propres modules peuvent interroger des services externes.
4. Régler le seuil (6 par défaut, de 0 à 50). Les nouveaux messages éligibles de 2 Mio au maximum sont transmis en brut à Rspamd. Le score peut neutraliser les notifications ; les alertes de phishing sont actives par défaut. Le déplacement automatique vers Spam et l’apprentissage sur les déplacements manuels sont deux options désactivées par défaut. Cliquer sur **Enregistrer**.

Les actions du panneau sont `settings`, `save` avec `settings: {threshold, moveToSpam, phishingAlerts, learnOnMove}`, et `probe`. Aucune ne prend d’URL ni de message. Le consentement, le signataire et les réglages sont contrôlés par l’hôte, y compris pour le traitement en arrière-plan. La désactivation attend la fin de l’opération protégée en cours, interdit les suivantes et conserve les préférences du panneau. La désinstallation supprime les préférences, pas le service Rspamd externe. Les messages déjà déplacés ne sont pas remis dans la boîte de réception ; les verdicts historiques ne sont pas effacés.

## Pilote Umbra / Addy.io

Le paquet fournit les chemins et métadonnées ; l’adaptateur d’alias et son interface sont natifs. L’ouverture des réglages et l’épinglage ne contactent pas le fournisseur. L’ouverture de l’onglet principal charge la première page d’alias si le compte est déjà connecté. `connect` et `list` détectent `/api/v1/umbra/info` (200 avec capacités, 404 pour Addy.io) et lisent `/api/v1/aliases`. `set_active` utilise `/api/v1/active-aliases` pour activer ou suspendre le transfert, jamais supprimer un alias. `status` et `disconnect` restent locaux. L’identifiant opaque `binding` empêche un ancien panneau d’agir sur une connexion remplacée.

Services et dépôts : nom de domaine HTTPS public sur le port 443, sans identifiant intégré, IP littérale, redirection ou proxy implicite. Vérification de toutes les adresses DNS puis épinglage, TLS normal, aucune URL de pagination suivie. Résolution 4 s, connexion 5 s, requête 10 s ; index et paquet 1 Mio chacun, réponse du fournisseur 2 Mio. Pas d’instance LAN. Vérifier le domaine et utiliser un jeton dédié. Le pilote reste expérimental jusqu’à décision explicite.

### Utiliser Umbra dans Lavande

Installer le paquet **Umbra** depuis **Réglages → Extensions → Découvrir**, l’activer puis ouvrir sa rubrique. Renseigner l’origine HTTPS du service et un jeton dédié. Les fonctions étendues sont réservées au paquet signé `umbra` et au démon mis à jour. Elles n’ouvrent aucun accès aux messages pour les extensions tierces.

- **Alias** : afficher les alias à la demande, rechercher une adresse ou une description, créer une adresse aléatoire ou personnalisée et en modifier la description. Le signe `+` est réservé au routage des réponses et ne peut pas faire partie du nom personnalisé. Déplier une ligne pour les statistiques disponibles. L’interrupteur coupe ou rétablit le transfert, sans supprimer l’adresse.
- **Filtre IA** : ouvrir les détails d’un alias puis **Afficher le filtre IA**. L’analyse a lieu dans Umbra, pas dans le modèle de Lavande. Configurer les consignes, le seuil, les réponses et le comportement en cas d’erreur. L’enregistrement concerne cet alias : Umbra peut remplacer un profil partagé par une règle individuelle. Les règles avancées ne sont pas envoyées par Lavande.
- **Journal et quarantaine** : selon les capacités annoncées par Umbra, parcourir les décisions et filtrer par alias. La quarantaine inclut les messages retenus après une erreur IA. La pagination parcourt le journal complet : si une page ne contient que des messages déjà libérés, utiliser **Charger la suite**. Libérer un message après confirmation le transmet aux destinataires configurés chez Umbra. Aucune libération automatique.
- **Lecture** : Lavande reconnaît `X-Umbra-Alias-Id` et `X-Umbra-Alias` lorsque l’adresse correspond à l’expéditeur unique. Ces en-têtes ne prouvent pas l’origine du message. La pastille ouvre les actions après comparaison de l’identifiant et de l’adresse avec le compte Umbra connecté. L’ouverture du courrier seule ne contacte pas le fournisseur. Les anciens messages sans ces métadonnées devront être relus depuis IMAP pour en bénéficier.
- **Rédaction** : choisir **Alias Umbra** à côté de l’expéditeur, ou **Répondre avec l’alias** dans la pastille. La réponse propose l’adresse décodée du `Reply-To` inverse uniquement si le nom et le domaine correspondent à l’alias. Toujours contrôler le destinataire proposé. C’est un nouveau message, sans citation ni en-têtes de fil. La réponse habituelle reste un envoi depuis le compte réel.
- **Envoi** : formulaire distinct, un destinataire, objet et texte brut de 20 Kio au plus (enveloppe JSON de 32 Kio maximum). Pas de signature personnelle, de copie automatique dans les envoyés IMAP, de pièce jointe, de brouillon sauvegardé ni de rejeu hors ligne. Après confirmation, le démon vérifie l’alias actif avant d’utiliser `/api/v1/aliases/compose` sur Umbra à partir de la version 0.10.0. Aucun repli SMTP sur le compte réel. Si le résultat est incertain, vérifier dans Umbra avant de renvoyer.
- **Suggestions** : calcul local par compte sur les messages chargés des 30 derniers jours, avec les seuils et les expéditeurs de confiance du serveur. Au moins trois messages distincts classés spam ou hameçonnage aux seuils configurés, représentant au moins la moitié des messages de l’alias, déclenchent un conseil. Trois domaines d’origine suspects distincts suggèrent une possible diffusion de l’adresse, pas une preuve de fuite. Ni le contenu ni les décisions de Lavande ne sont envoyés à Umbra. Aucune suspension automatique.

### Recette Umbra sans compte de production

Depuis la racine, avec Docker, Node.js 22 et une image **locale** Umbra 0.10.0 ou 0.15.1 (CLI `umbra`, `sqlite3` et `nc`) :

```sh
UMBRA_TEST_IMAGE=registry.begou.dev/root/umbra:v0.15.1 node scripts/e2e/umbra.mjs
```

Remplacer le nom d’image par le tag local. Le script ne télécharge pas d’image. Il démarre uniquement le serveur Umbra, sans Postfix, dans un conteneur sans réseau, sans port publié et avec une base temporaire en mémoire. Il crée un compte, un jeton jetable et 28 alias `example.test`. Le test Rust utilise les routes de la boutique v2 pour vérifier le refus d’un mauvais jeton, la connexion, la pagination (25 + 3), la suspension et la réactivation avec relecture, la création, la modification, la recherche, le filtre et le journal, puis l’effacement du jeton et le rejet d’une ancienne session. Un collecteur SMTP jetable interne au conteneur reçoit l’envoi fictif et contrôle l’expéditeur, le destinataire et le contenu.

La liaison HTTP sur boucle locale est réservée au binaire de test. Ce scénario ne valide ni le déploiement HTTPS ni la livraison SMTP sur Internet. Pour une vérification sur une instance publique, utiliser un alias de test sans trafic et un jeton dédié, contrôler l’état depuis le fournisseur après chaque action, puis déconnecter Lavande et révoquer le jeton chez le fournisseur.

## API et maintenance

L’authentification habituelle s’applique : jeton de démon ou d’appareil, ou session webmail avec contrôle d’origine des écritures. Les corps de requêtes ne doivent pas être journalisés.

- `GET /api/extensions/store` : sources, offres, installations et journal, sans code ni secret.
- `POST /api/extensions/store` : `inspect_source`, `add_source`, `refresh`, `remove_source`, `inspect_file`, `install_file`, `install` (également mise à jour), `enable`, `uninstall`. Voir les types de `src/extensions/store.ts` et `Command` dans `crates/mail-api/src/extensions/store.rs`.
- `POST /api/extensions/store/{id}/actions` : `{sha256,request}`. Vérification de l’activation, de la source, du manifeste, de l’empreinte et de la signature avant exécution. Pour les deux panneaux texte, `{action:"run",input}` retourne `{output}`.
- Le registre natif v1 est distinct. `greeting` illustre les modules compilés en développement, sous **Installées → Modules de développement**. Un ancien serveur sans v2 conserve l’interface de compatibilité. Aucun jeton du prototype natif Umbra n’est réutilisé.

Pour renouveler l’instantané, générer `snapshot` depuis le catalogue vérifié avec la clé publique attendue, puis remplacer `crates/mail-api/src/extensions/store/official.json` après revue. Depuis la version 1.2.0, la clé publique du catalogue intégré est `AzQHpVbAqUKq17yBS6CACyEjwz7vMBzoC3oWuckUGbc=` (Ed25519). Ne pas utiliser la clé de développement pour une publication. Sauvegarder la clé privée hors ligne et ne jamais la commiter.

### Recette avant publication

Depuis Lavande, avec Node 22+, les dépendances du projet, Rust et un checkout **de confiance** de `lavande-ext` (ses outils sont exécutés). Aucun secret de publication requis. Ajuster les deux chemins si nécessaire.

```sh
export LAVANDE_EXT_DIR=../lavande-ext
export LAVANDE_MAILD="${CARGO_TARGET_DIR:-./target}/debug/lavande-maild"
npm run check:extensions
cargo test --locked -p lavande-server --test extensions
npm test -- src/extensions settings-navigation
npm run typecheck:tests
cargo build --locked -p lavande-mail-api --bin lavande-maild
node scripts/e2e/extensions.mjs --api-only
node scripts/e2e/extensions.mjs
```

`check:extensions` vérifie le corpus, reconstitue le catalogue intégré octet pour octet et le fait relire par `snapshot` avec la clé épinglée dans `scripts/check-extensions.mjs`. Il reconstruit ensuite les quatre exemples dans un dossier temporaire avec une clé jetable, vérifie le catalogue et compare les contenus décodés (y compris le binaire Wasm), pas les signatures ni les empreintes qui changent avec la clé. Références : `majuscules`, `remerciement`, `rspamd` 1.0.0 et `umbra` 1.1.0. Une divergence bloque la recette : examiner les deux révisions avant de modifier la liste ou la clé. Les tests Rust et Vitest restent exécutables séparément sans le dépôt voisin.

`--api-only` utilise le démon jetable sur `127.0.0.1:18873`, sans navigateur ni fournisseur externe. Pour chaque exemple : installation, refus avant consentement (403), activation, résultat local attendu, désactivation, nouveau refus et suppression. Il importe aussi deux versions signées d’un modèle tiers et exige un nouveau consentement après mise à jour. Le test serveur couvre le partage appareil/webmail, l’authentification et le contrôle d’origine.

Le dernier test utilise Chromium (`CHROMIUM_BIN` si nécessaire), un démon jetable et des clés temporaires. Il vérifie la substitution littérale dans Remerciement, l’import et la mise à jour d’un paquet fabriqué dans l’autre dépôt, l’épinglage de l’onglet Umbra et d’une extension tierce, la persistance et le masquage de l’onglet, ainsi que l’activation d’Umbra, la connexion, l’ouverture du compositeur, le filtre IA, la quarantaine, la suspension, l’actualisation et la déconnexion avec des réponses d’alias simulées, les préférences de l’extension Rspamd et un calcul Wasm sur les interfaces PC et mobile.

#### Chromium sur un poste Linux sans bibliothèques ni polices système

Avec les ressources locales de Maquette Editor et Playwright Chromium 1254, cette commande a validé les deux parcours **desktop 1366 × 880** et **app 360 × 800**. Conserver `LAVANDE_EXT_DIR` et `LAVANDE_MAILD` définis plus haut. Adapter la révision du navigateur à celle installée.

```sh
PLAYWRIGHT_LD_PATH="$HOME/.local/share/maquette-editor/chromium/lib" \
FONTCONFIG_FILE="$HOME/.local/share/maquette-editor/chromium/fonts.conf" \
CHROMIUM_BIN="$HOME/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell" \
node scripts/e2e/extensions.mjs
```

`PLAYWRIGHT_LD_PATH` fournit notamment `libatk-1.0.so.0`. Sans configuration Fontconfig, Skia peut interrompre le rendu. Le binaire Headless Shell évite l’erreur `Socket path too long` du navigateur complet quand `TMPDIR` pointe dans un worktree profond.

### Décision de diffusion

**GO pour les essais locaux ; NO-GO pour une publication publique tant que la recette complète n’est pas attestée.** Consigner les deux révisions, les résultats et les cas ignorés. Rejouer les tests du dépôt éditeur (`node --test` depuis ce dépôt), les parcours Chromium et la recette Umbra isolée ci-dessus. Vérifier aussi sur un appareil Android et une session webmail réelle l’import, le retrait du consentement et la disparition de l’onglet. Les vues Chromium ne valident pas le WebView natif.

Avant autorisation manuelle, faire relire la provenance et les permissions, vérifier la sauvegarde de la clé hors ligne et son annonce indépendante, puis contrôler sur une préproduction HTTPS publique l’ajout de source, l’actualisation, la mise à jour avec réactivation explicite et le retrait. Conserver l’index précédent et les paquets immuables ; en cas d’incident retirer l’offre, désactiver les installations concernées et distribuer un correctif de version supérieure (restaurer l’index ne rétrograde pas les installations). Aucun de ces tests ne publie de catalogue.
