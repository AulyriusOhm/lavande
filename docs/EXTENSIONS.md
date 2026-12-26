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

### Quatre panneaux pris en charge

| `panel.kind` | Contrat |
| --- | --- |
| `template` | `label`, `button`, `template` avec exactement un `{input}`. Substitution texte, sans HTML ni permission. |
| `wasm` | `label`, `button`, `module.wasm` fourni au SDK de publication. Pas de permission. L’hôte écrit l’entrée UTF-8 à l’adresse 0 de `memory`, appelle `run(i32) -> i32` avec la longueur et lit la longueur retournée à la même adresse. |
| `aliases` | `infoPath`, `aliasesPath`, `activePath` sous `/api/` avec suffixes `/info`, `/aliases`, `/active-aliases`. Permissions dans l’ordre : `credentials`, `network`, `remote_write`. L’utilisateur choisit le domaine. L’hôte construit les requêtes et gère le jeton, jamais le paquet. |
| `rspamd` | Panneau sans paramètre réservé au paquet officiel `rspamd`. Permissions dans l’ordre : `mail_scan`, `spam_move`, `spam_learn`. L’hôte ne fournit aucun contenu de message au paquet. |

Le panneau texte reçoit au plus 4 096 octets. Wasmi interprète un binaire de 128 Kio maximum dans une instance neuve par appel : pas d’import, de WASI ni de fonction `start`, une mémoire de 1 à 16 pages de 64 Kio, sortie UTF-8 de 4 096 octets maximum, budget de 1 000 000 unités de calcul, limites de pile et de récursion. Le mode `portable-dispatch` est nécessaire, y compris en développement. Le budget borne le calcul, pas une durée murale précise. **Isolation logique dans le processus, pas de processus séparé.** Aucun accès des modules aux fichiers, à SQLite, au réseau, à Tauri, au DOM, aux messages ou au coffre. Un nouveau type de contribution nécessite un changement de l’hôte ; pas de thèmes, badges du lecteur ou script JavaScript arbitraire.

## Anti-spam & phishing — extension officielle facultative

Le dossier Spam, les déplacements manuels, les listes de confiance et les protections du lecteur restent dans Lavande. La rubrique **Anti-spam & phishing** n’existe que lorsque l’extension est active. **Aucune migration** : les anciens champs `rspamd_*`, l’API de configuration IA et les sauvegardes ne peuvent pas activer l’extension. Le champ public `rspamd_enabled` est seulement le reflet de l’autorisation effective. La sonde de l’ancienne route IA a été supprimée.

1. Installer le service Rspamd séparément, sur la machine du démon ou du serveur qui relève les messages. Pour Docker, voir [Auto-hébergement](SELFHOST.md#anti-spam-serveur-rspamd--valkey).
2. Dans **Découvrir**, installer **Anti-spam & phishing**. Dans **Installées**, activer l’extension après lecture des permissions. Aucun paquet tiers ne peut déclarer ce panneau ou utiliser ces permissions. Le paquet officiel est déclaratif : l’adaptateur Rust reste compilé avec l’hôte ; le panneau React est chargé à la demande. Aucune API générique de lecture du courrier n’est ouverte aux extensions.
3. Dans **Réglages → Anti-spam & phishing**, cliquer sur **Tester Rspamd** pour vérifier les deux services. Il n’y a pas de sonde automatique. Le démon d’analyse et son contrôleur sont limités à `127.0.0.1:11333` et `127.0.0.1:11334`, sans proxy ni redirection. Vérifier la configuration de ce service local avant d’autoriser l’analyse : ses propres modules peuvent interroger des services externes.
4. Régler le seuil (6 par défaut, de 0 à 50). Les nouveaux messages éligibles de 2 Mio au maximum sont transmis en brut à Rspamd. Le score peut neutraliser les notifications ; les alertes de phishing sont actives par défaut. Le déplacement automatique vers Spam et l’apprentissage sur les déplacements manuels sont deux options désactivées par défaut. Cliquer sur **Enregistrer**.

Les actions du panneau sont `settings`, `save` avec `settings: {threshold, moveToSpam, phishingAlerts, learnOnMove}`, et `probe`. Aucune ne prend d’URL ni de message. Le consentement, le signataire et les réglages sont contrôlés par l’hôte, y compris pour le traitement en arrière-plan. La désactivation attend la fin de l’opération protégée en cours, interdit les suivantes et conserve les préférences du panneau. La désinstallation supprime les préférences, pas le service Rspamd externe. Les messages déjà déplacés ne sont pas remis dans la boîte de réception ; les verdicts historiques ne sont pas effacés.

## Pilote Umbra / Addy.io

Le paquet fournit les chemins et métadonnées ; l’adaptateur d’alias et son interface sont natifs. Le panneau ne contacte pas le fournisseur à l’ouverture. `connect` et `list` détectent `/api/v1/umbra/info` (200 avec capacités, 404 pour Addy.io) et lisent `/api/v1/aliases`. `set_active` utilise `/api/v1/active-aliases` pour activer ou suspendre le transfert, jamais supprimer un alias. `status` et `disconnect` restent locaux. L’identifiant opaque `binding` empêche un ancien panneau d’agir sur une connexion remplacée.

Services et dépôts : nom de domaine HTTPS public sur le port 443, sans identifiant intégré, IP littérale, redirection ou proxy implicite. Vérification de toutes les adresses DNS puis épinglage, TLS normal, aucune URL de pagination suivie. Résolution 4 s, connexion 5 s, requête 10 s ; index et paquet 1 Mio chacun, réponse du fournisseur 2 Mio. Pas d’instance LAN. Vérifier le domaine et utiliser un jeton dédié. Filtres LLM, journaux du fournisseur et quarantaine restent hors périmètre. Le pilote reste expérimental jusqu’à décision explicite.

### Recette Umbra sans compte de production

Depuis la racine, avec Docker, Node.js 22 et une image **locale** Umbra 0.10.0 (CLI `umbra`, `sqlite3` et `nc`) :

```sh
UMBRA_TEST_IMAGE=umbra:0.10.0 node scripts/e2e/umbra.mjs
```

Remplacer le nom d’image par le tag local. Le script ne télécharge pas d’image. Il démarre uniquement le serveur Umbra, sans Postfix, dans un conteneur sans réseau, sans port publié et avec une base temporaire en mémoire. Il crée un compte, un jeton jetable et 28 alias `example.test`. Le test Rust utilise les routes de la boutique v2 pour vérifier le refus d’un mauvais jeton, la connexion, la pagination (25 + 3), la suspension et la réactivation avec relecture, puis l’effacement du jeton et le rejet d’une ancienne session.

La liaison HTTP sur boucle locale est réservée au binaire de test. Ce scénario ne valide ni le déploiement HTTPS ni la livraison SMTP. Pour une vérification sur une instance publique, utiliser un alias de test sans trafic et un jeton dédié, contrôler l’état depuis le fournisseur après chaque action, puis déconnecter Lavande et révoquer le jeton chez le fournisseur.

## API et maintenance

L’authentification habituelle s’applique : jeton de démon ou d’appareil, ou session webmail avec contrôle d’origine des écritures. Les corps de requêtes ne doivent pas être journalisés.

- `GET /api/extensions/store` : sources, offres, installations et journal, sans code ni secret.
- `POST /api/extensions/store` : `inspect_source`, `add_source`, `refresh`, `remove_source`, `inspect_file`, `install_file`, `install` (également mise à jour), `enable`, `uninstall`. Voir les types de `src/extensions/store.ts` et `Command` dans `crates/mail-api/src/extensions/store.rs`.
- `POST /api/extensions/store/{id}/actions` : `{sha256,request}`. Vérification de l’activation, de la source, du manifeste, de l’empreinte et de la signature avant exécution. Pour les deux panneaux texte, `{action:"run",input}` retourne `{output}`.
- Le registre natif v1 est distinct. `greeting` illustre les modules compilés en développement, sous **Installées → Modules de développement**. Un ancien serveur sans v2 conserve l’interface de compatibilité. Aucun jeton du prototype natif Umbra n’est réutilisé.

Pour renouveler l’instantané, générer `snapshot` depuis le catalogue vérifié avec la clé publique attendue, puis remplacer `crates/mail-api/src/extensions/store/official.json` après revue. Depuis la version 1.2.0, la clé publique du catalogue intégré est `AzQHpVbAqUKq17yBS6CACyEjwz7vMBzoC3oWuckUGbc=` (Ed25519). Ne pas utiliser la clé de développement pour une publication. Sauvegarder la clé privée hors ligne et ne jamais la commiter.

```sh
cargo test -p lavande-mail-api --lib extensions::
cargo test -p lavande-server --test extensions
npm test -- src/extensions settings-navigation
cargo build -p lavande-mail-api --bin lavande-maild
LAVANDE_MAILD=./target/debug/lavande-maild LAVANDE_EXT_DIR=../lavande-ext node scripts/e2e/extensions.mjs
```

Le dernier test utilise Chromium (`CHROMIUM_BIN` si nécessaire), un démon jetable et des clés temporaires. Il vérifie l’import et la mise à jour d’un paquet fabriqué dans l’autre dépôt, ainsi que l’activation d’Umbra, la connexion, la suspension, l’actualisation et la déconnexion avec des réponses d’alias simulées, les préférences de l’extension Rspamd et un calcul Wasm sur les interfaces PC et mobile.
