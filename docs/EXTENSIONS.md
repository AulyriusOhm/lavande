# Extensions Lavande — boutique et SDK v2

Dans **Réglages → Extensions**, une extension peut être installée sans recompiler Lavande. L’installation concerne le démon local ou, en mode client-serveur, **tous les appareils autorisés de l’instance mono-utilisateur**, webmail compris. Les traitements ont lieu sur cette instance. La démo publique reste en lecture seule.

## Utiliser la boutique

- **Découvrir** : rechercher et filtrer les paquets par catégorie. L’instantané intégré fonctionne hors ligne avec Remerciement, Majuscules ASCII et Umbra. Aucun catalogue public n’est configuré par défaut. L’ouverture de la boutique ne contacte ni les dépôts tiers ni les fournisseurs d’alias.
- **Importer un fichier** : sélectionner un `.lavande-ext` signé (1 Mio au maximum). Comparer la clé publique affichée avec celle communiquée par l’auteur **par un autre canal fiable** avant de confirmer. L’import ne crée pas de source de confiance.
- **Sources** : saisir l’URL complète `https://exemple.org/extensions/lavande-store.json`. Vérifier la clé de la même façon. L’instance relit l’index à la confirmation avec cette clé, puis l’exige à chaque actualisation. Retirer une source désactive ses paquets sans les désinstaller. Pour les réactiver, rétablir la même adresse et la même clé.
- **Installées** : ouvrir l’interrupteur, vérifier les autorisations et confirmer. La désactivation bloque les actions suivantes et efface le jeton local. Elle ne révoque pas le jeton sur le site du fournisseur et n’annule pas une action déjà transmise. La suppression retire le paquet. Le journal garde les 100 derniers événements (date, identifiant, action et résultat), sans texte saisi, alias ou jeton.
- **Mises à jour** : actualiser la source dans **Sources** puis examiner la nouvelle version. Pour un fichier indépendant, importer sa nouvelle version. La mise à jour exige le même identifiant, la même source, la même clé et un numéro supérieur. **Toute installation ou mise à jour laisse l’extension désactivée**, même si ses permissions n’ont pas changé. Une mise à jour efface aussi le jeton. L’instantané intégré est renouvelé avec Lavande ; les sources HTTPS sont indépendantes de son cycle de publication.

Une signature prouve l’origine par rapport à une clé connue, pas la fiabilité d’un auteur. Les noms et descriptions sont déclaratifs. Ne jamais coller de secret dans un champ texte d’extension. Un changement de clé demande une vérification indépendante et une réinstallation, pas une mise à jour silencieuse.

## Créer sa première extension

Dans le dépôt séparé `lavande-ext`, avec Node.js 22 ou plus récent :

```sh
node scripts/sdk.mjs keygen --key ../ma-cle.pem
node scripts/sdk.mjs init salutation --src mes-extensions
# Adapter mes-extensions/salutation/lavande-extension.json avant de signer.
node scripts/sdk.mjs pack mes-extensions/salutation --key ../ma-cle.pem --out sortie
```

Importer `sortie/packages/salutation-1.0.0.lavande-ext` et comparer avec la clé publique affichée par `keygen`. Garder la clé privée hors des dépôts. Pour publier sa propre source, utiliser `build --src mes-extensions --key ../ma-cle.pem --out catalogue` dans un dossier vide, vérifier le résultat avec `verify catalogue --public-key <clé-publique>`, puis servir uniquement `catalogue/` en HTTPS. Ne pas reprendre le paquet réservé `umbra` dans un dépôt tiers. Le README de `lavande-ext` décrit les commandes, les exemples et la publication manuelle.

### Contrat de distribution

- Un manifeste `lavande-extension.json` déclare `id`, `name`, `author`, `description`, `category`, `version` (trois entiers décimaux `X.Y.Z`), `sdk: 2`, `permissions` et `panel`. Identifiants ASCII `[a-z][a-z0-9-]{0,47}` ; `greeting` et le préfixe `lavande-` sont réservés. La clé de l’instantané est requise pour `umbra`.
- `lavande-store.json` et les paquets `packages/<id>-<version>.lavande-ext` sont des enveloppes JSON `{publicKey,payload,signature}` en base64 standard avec padding. Ed25519 signe les octets UTF-8 décodés du `payload`, sans normalisation. Index : `{format:"lavande-store/2",name,packages:[{manifest,sha256}]}`. Paquet : `{format:"lavande-ext/2",manifest,wasm?}`. Le SHA-256 hexadécimal minuscule couvre l’enveloppe exacte du paquet. Clé commune à l’index et aux paquets, manifeste identique exigé. Pas d’archive, de script distant ni de chemin de téléchargement libre.
- Limites : huit sources externes, cent offres par source, trente-deux installations. État privé `extension-store-v2.json`, écrit par remplacement atomique ; secrets dans le coffre de l’instance. Les fichiers locaux de l’instance et le processus hôte doivent rester de confiance.

### Trois panneaux pris en charge

| `panel.kind` | Contrat |
| --- | --- |
| `template` | `label`, `button`, `template` avec exactement un `{input}`. Substitution texte, sans HTML ni permission. |
| `wasm` | `label`, `button`, `module.wasm` fourni au SDK de publication. Pas de permission. L’hôte écrit l’entrée UTF-8 à l’adresse 0 de `memory`, appelle `run(i32) -> i32` avec la longueur et lit la longueur retournée à la même adresse. |
| `aliases` | `infoPath`, `aliasesPath`, `activePath` sous `/api/` avec suffixes `/info`, `/aliases`, `/active-aliases`. Permissions dans l’ordre : `credentials`, `network`, `remote_write`. L’utilisateur choisit le domaine. L’hôte construit les requêtes et gère le jeton, jamais le paquet. |

Le panneau texte reçoit au plus 4 096 octets. Wasmi interprète un binaire de 128 Kio maximum dans une instance neuve par appel : pas d’import, de WASI ni de fonction `start`, une mémoire de 1 à 16 pages de 64 Kio, sortie UTF-8 de 4 096 octets maximum, budget de 1 000 000 unités de calcul, limites de pile et de récursion. Le mode `portable-dispatch` est nécessaire, y compris en développement. Le budget borne le calcul, pas une durée murale précise. **Isolation logique dans le processus, pas de processus séparé.** Aucun accès des modules aux fichiers, à SQLite, au réseau, à Tauri, au DOM, aux messages ou au coffre. Un nouveau type de contribution nécessite un changement de l’hôte ; pas de thèmes, badges du lecteur ou script JavaScript arbitraire.

## Pilote Umbra / Addy.io

Le paquet fournit les chemins et métadonnées ; l’adaptateur d’alias et son interface sont natifs. Le panneau ne contacte pas le fournisseur à l’ouverture. `connect` et `list` détectent `/api/v1/umbra/info` (200 avec capacités, 404 pour Addy.io) et lisent `/api/v1/aliases`. `set_active` utilise `/api/v1/active-aliases` pour activer ou suspendre le transfert, jamais supprimer un alias. `status` et `disconnect` restent locaux. L’identifiant opaque `binding` empêche un ancien panneau d’agir sur une connexion remplacée.

Services et dépôts : nom de domaine HTTPS public sur le port 443, sans identifiant intégré, IP littérale, redirection ou proxy implicite. Vérification de toutes les adresses DNS puis épinglage, TLS normal, aucune URL de pagination suivie. Résolution 4 s, connexion 5 s, requête 10 s ; index et paquet 1 Mio chacun, réponse du fournisseur 2 Mio. Pas d’instance LAN. Vérifier le domaine et utiliser un jeton dédié. Les tests simulent le fournisseur : une recette réelle reste nécessaire avant officialisation. Filtres LLM, journaux du fournisseur et quarantaine restent hors périmètre.

## API et maintenance

L’authentification habituelle s’applique : jeton de démon ou d’appareil, ou session webmail avec contrôle d’origine des écritures. Les corps de requêtes ne doivent pas être journalisés.

- `GET /api/extensions/store` : sources, offres, installations et journal, sans code ni secret.
- `POST /api/extensions/store` : `inspect_source`, `add_source`, `refresh`, `remove_source`, `inspect_file`, `install_file`, `install` (également mise à jour), `enable`, `uninstall`. Voir les types de `src/extensions/store.ts` et `Command` dans `crates/mail-api/src/extensions/store.rs`.
- `POST /api/extensions/store/{id}/actions` : `{sha256,request}`. Vérification de l’activation, de la source, du manifeste, de l’empreinte et de la signature avant exécution. Pour les deux panneaux texte, `{action:"run",input}` retourne `{output}`.
- Le registre natif v1 est distinct. `greeting` illustre les modules compilés en développement, sous **Installées → Modules de développement**. Un ancien serveur sans v2 conserve l’interface de compatibilité. Aucun jeton du prototype natif Umbra n’est réutilisé.

Pour renouveler l’instantané, générer `snapshot` depuis le catalogue vérifié avec la clé publique attendue, puis remplacer `crates/mail-api/src/extensions/store/official.json` après revue. **La clé actuelle est une clé de développement locale** ; choisir et sécuriser la clé de production avant publication. Ne pas commiter de clé privée.

```sh
cargo test -p lavande-mail-api --lib extensions::
cargo test -p lavande-server --test extensions
npm test -- src/extensions settings-navigation
cargo build -p lavande-mail-api --bin lavande-maild
LAVANDE_MAILD=./target/debug/lavande-maild LAVANDE_EXT_DIR=../lavande-ext node scripts/e2e/extensions.mjs
```

Le dernier test utilise Chromium (`CHROMIUM_BIN` si nécessaire), un démon jetable et des clés temporaires. Il vérifie l’import et la mise à jour d’un paquet fabriqué dans l’autre dépôt, ainsi que l’activation du pilote et un calcul Wasm, sur les interfaces PC et mobile.
