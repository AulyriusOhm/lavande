# SDK d’extensions Lavande — v1

Une extension de confiance est compilée avec Lavande. Elle ajoute un panneau dans **Réglages → Extensions** et des actions JSON exécutées par le démon local ou le serveur. Ni téléchargement de code, ni magasin, ni accès aux messages dans cette version. Les modules Rust et React ont les privilèges du processus : les capacités rendent les accès explicites et limitent les services du SDK, **ce n’est pas une sandbox**. Examiner le code avant de l’enregistrer.

## Contrat

- Un manifeste par module : `id` stable (1 à 48 caractères, minuscules ASCII, chiffres, tiret, première lettre alphabétique), `name`, `apiVersion: 1`, `capabilities`. Pas de doublons. Seule la version 1 est acceptée. Une évolution incompatible nécessite une nouvelle version du SDK prise en charge par l’hôte et le client avant de changer les manifestes.
- `settings` : lecture et écriture de la configuration privée du module, sans secret. `credentials` : un identifiant de connexion (destination + jeton) dans le coffre de l’instance. `network` : lectures du service choisi via le client de l’hôte. `remote_write` : autorise en plus les POST/DELETE sur ce service ; exige `network`. Ces capacités ne donnent aucun accès à la boîte mail.
- Côté Rust, enregistrer le manifeste et un gestionnaire asynchrone recevant un `Context` limité à l’extension et une requête désérialisable. Répondre par des données JSON publiques ou une `ApiError` sans donnée sensible. Ne jamais renvoyer le jeton enregistré, le corps brut d’un fournisseur ou ses en-têtes.
- Côté TypeScript, enregistrer le panneau et son contrat d’actions typées. Le panneau reçoit un client lié à son identifiant et utilise le transport Lavande, jamais directement le fournisseur. Les contributions inconnues ou incompatibles ne sont pas exécutées.

## Créer un module : Bonjour

L’exemple `greeting` est réservé au développement (Rust `debug_assertions`, Vite `DEV`). Il ne dépend d’aucun fournisseur. Avec le démon de développement et `npm run dev`, ouvrir Réglages → Extensions, activer **Exemple · Bonjour**, saisir un prénom, cliquer sur **Dire bonjour** et rouvrir le panneau. Le prénom survit au rechargement.

1. Copier `crates/mail-api/src/extensions/greeting.rs`. Choisir un identifiant unique, déclarer uniquement les capacités nécessaires et décrire les actions par une énumération Serde marquée `action`. `Context::settings()` et `save_settings()` ne prennent aucun chemin. Pour une intégration réseau, créer une connexion avec `context.prepare(url, token)` et, après validation du service, appeler `connection.save().await`. Retrouver la connexion opaque avec `context.connection().await`, envoyer des requêtes à des chemins relatifs via `connection.request(...)`, puis oublier le jeton avec `context.clear_credential().await`.
2. Déclarer le module dans `crates/mail-api/src/extensions/mod.rs` et ajouter `mon_module::module()` à `modules()`. Le registre valide les manifestes ; aucune route supplémentaire ni modification de `mail-core` n’est nécessaire.
3. Copier `src/extensions/greeting.tsx`. Faire correspondre chaque nom d’action et ses types `input`/`output` au JSON Rust. Appeler `defineExtension<Actions>` avec le même identifiant et ajouter la contribution dans `src/extensions/registry.ts`. Les types ne valident pas les réponses d’un fournisseur externe : les décoder côté Rust avant exposition.
4. Tester avec `cargo test -p lavande-mail-api --lib extensions::` et `npm test -- src/extensions`. Couvrir au minimum les actions refusées, la persistance et la désactivation. L’exemple échange `{"action":"greet","name":"Léa"}` contre `{"name":"Léa","message":"Bonjour Léa !"}` à l’intérieur de l’enveloppe ci-dessous.

## Transport et cycle de vie

Les routes utilisent l’authentification existante (jeton local, appareil ou session webmail) et le format d’erreur `{ "error": "…", "kind": "…" }`.

| Requête | Résultat |
| --- | --- |
| `GET /api/extensions` | Tableau des manifestes avec `enabled`. Aucun appel fournisseur. |
| `PUT /api/extensions/{id}` avec `{ "enabled": true, "apiVersion": 1, "capabilities": […] }` | Accepte les accès affichés ou désactive le module (`false`) ; retourne le manifeste avec son nouvel état. |
| `POST /api/extensions/{id}/actions` avec `{ "apiVersion": 1, "request": { "action": "…", … } }` | Réponse propre à l’action. Module inconnu : 404 ; version de requête incompatible : 409 ; module inactif ou consentement périmé : 403 ; action invalide : 400. |

Tout est désactivé par défaut. L’activation concerne **l’instance** : elle est partagée par tous les clients d’un même serveur, distincte sur chaque démon autonome. Une modification de version ou des capacités impose une nouvelle activation. La désactivation attend la fin de l’action en cours, bloque les suivantes, puis supprime le jeton du coffre. Si le trousseau est indisponible, le refus est déjà enregistré et une nouvelle activation exige d’abord la suppression de l’ancien jeton. Les réglages non sensibles sont conservés. Une désactivation n’annule pas une action déjà transmise et **ne révoque pas le jeton chez le fournisseur**. Un serveur antérieur au SDK reste utilisable sans extensions.

## Vérification de sécurité et limites

| Risque | Protection v1 et risque résiduel |
| --- | --- |
| Code non fiable | Registres Rust et React statiques. Aucun chargeur de code ni URL de script dans les manifestes. La liste du serveur ne peut pas installer de code sur le client. Ne jamais intégrer un module non audité. Un module compilé malveillant pourrait contourner le SDK ; pour les tiers, exiger une isolation de processus avec capacités imposées par l’hôte, sans accès ambiant au réseau, au système, à Tauri ou au DOM de Lavande. |
| Droits implicites | Activation explicite après affichage des accès. Vérification côté serveur de la version et de la liste complète des capacités. Les actions ne sont pas exécutées si le consentement est absent ou périmé. Le serveur est mono-utilisateur : **tout appareil autorisé** peut gérer les extensions. Révoquer les appareils perdus. Les écritures avec session webmail passent par la vérification d’origine habituelle. |
| Lecture croisée ou fuite | Fichier de réglages privé par identifiant, jeton lié à l’origine et à l’instance dans le coffre, pas de getter du jeton enregistré. Le champ de saisie est vidé à l’envoi. Le jeton en clair passe nécessairement par le formulaire et le gestionnaire de connexion initiale. Ne pas journaliser les corps de requêtes, même côté proxy. Audit applicatif : identifiant du module et résultat des actions ou changement d’activation, sans contenu. |
| Détournement réseau | Origine HTTPS publique, nom DNS et port 443 uniquement ; ni identifiants URL, ni IP littérale, ni redirection, ni proxy implicite. Vérification de toutes les adresses et épinglage de la résolution pour l’action, validation TLS normale. Même origine obligatoire ; aucune URL de pagination suivie. Un fournisseur autorisé reçoit son propre jeton : vérifier le domaine et choisir un jeton dédié aux seuls droits nécessaires. |
| Indisponibilité | Entrées HTTP limitées à 16 Kio ; réponses fournisseur limitées à 2 Mio. DNS 4 s, connexion 5 s, requête 10 s. Actions sérialisées par module et panneau isolé des erreurs de rendu. Pas de garantie contre un module natif défectueux qui bloquerait le processus. |

Tests : `cargo test -p lavande-server --test extensions` (session, origine, appareil et révocation), `cargo test -p lavande-mail-api --lib extensions::` (services, permissions, stockage et fournisseur simulé), `npm test -- src/extensions settings-navigation` (consentement, erreurs et navigation).

## Évaluation d’Umbra

**Recommandation : conserver le pilote en extension expérimentale.** Le contrat suffit à la gestion des alias sans ajouter de dépendance à `mail-core`, sans recevoir de message ni modifier le schéma SQLite. L’activation et l’ouverture du panneau n’appellent pas le fournisseur. Les actions `connect` et `list` détectent `/api/v1/umbra/info` (200 avec capacités, 404 pour la compatibilité Addy.io, toute autre réponse est une erreur) et lisent `/api/v1/aliases`. `set_active` utilise uniquement `/api/v1/active-aliases` ; aucune suppression d’alias. `status` et `disconnect` restent locaux à l’instance. Les actions sur une connexion exigent son identifiant opaque `binding` : un panneau périmé ne peut pas modifier la nouvelle connexion, même sur le même domaine.

Avant officialisation, valider sur une **instance de recette** l’API effective, la pagination, les droits du jeton et sa révocation. Les tests simulés ne prouvent pas la compatibilité d’un déploiement réel. La v1 exclut les services LAN et les chemins de base personnalisés. Les filtres LLM, journaux et la quarantaine demanderaient des autorisations distinctes. Un futur badge hors ligne dans le lecteur nécessiterait une API générique de métadonnées minimales : ne jamais considérer les en-têtes SMTP comme fiables ni déclencher une mutation sur leur seule présence.
