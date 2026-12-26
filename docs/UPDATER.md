# Mises à jour de l'application

Deux chaînes, un seul manifeste public et une seule clé minisign.

**Bureau** — `tauri-plugin-updater` : l'app interroge le manifeste, télécharge le
paquet correspondant à son installation, vérifie la signature minisign, installe
puis redémarre.

**Android** — le plugin est desktop-only, donc l'app fait la même chose elle-même :
elle lit `platforms.android` du manifeste, télécharge l'APK (plugin Kotlin
`lavandeupdater`), en vérifie la signature minisign **côté Rust**
(`verify_android_update`, même clé que le bureau), puis le confie à
`PackageInstaller` (confirmation système) — voir [`android.md`](./android.md#mises-à-jour-apk).

## Clés

| Quoi | Où | Versionné |
| --- | --- | --- |
| Clé privée (signe les releases) | `.tauri/lavande-updater.key` | **non** (`.gitignore` : `.tauri/*.key`) |
| Clé publique correspondante | `.tauri/lavande-updater.key.pub` | oui (référence) |
| Clé publique utilisée par l'app | `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` | oui |
| Clé GPG (signe le RPM et l'AppImage) | trousseau `$LAVANDE_GPG_HOME`, empreinte dans `LAVANDE_GPG_KEY_ID` | **non** — voir [`SIGNING.md`](./SIGNING.md) |

Générer une nouvelle paire (casse la chaîne de mise à jour : toutes les
installations existantes refuseront les paquets signés avec l'ancienne clé) :

```bash
npx tauri signer generate -w .tauri/lavande-updater.key --ci -f
# puis recopier le contenu de .tauri/lavande-updater.key.pub dans plugins.updater.pubkey
```

Sauvegarder la clé privée hors du dépôt (gestionnaire de secrets, sauvegarde
chiffrée). Perdue, elle oblige à republier un installeur complet.

## Endpoint

```json
"plugins": {
  "updater": {
    "pubkey": "…",
    "endpoints": ["https://lavande.lanro.eu/updates/latest.json"],
    "requireSignedVersion": true
  }
}
```

- Par défaut : `https://lavande.lanro.eu/updates/latest.json` (à héberger : un
  simple serveur statique HTTPS suffit, aucun code serveur).
- Changer d'hébergement = changer l'URL ici. Variantes possibles :
  - Gitea : `https://git.lanro.eu/Roman/lavande/releases/download/updater/latest.json`
    (tag réutilisé à chaque release, assets remplacés).
  - GitHub : `https://github.com/<owner>/lavande/releases/latest/download/latest.json`.
- HTTPS obligatoire (le plugin refuse `http://` sauf
  `dangerousInsecureTransportProtocol`).
- `requireSignedVersion` (`true`) : la version annoncée par le manifeste doit
  être celle qui a été signée — sans cela un manifeste falsifié pourrait
  associer un numéro de version récent à un ancien paquet valide.

Le même dossier public doit contenir les artefacts, puisque les URLs du
manifeste sont relatives à `--url-base` (par défaut le dossier de l'endpoint).

Quand `artifacts/apk/Lavande.apk` existe au moment de la release, le script y
ajoute `platforms.android`, signé minisign comme les paquets de bureau :

```json
"platforms": {
  "android": { "signature": "dW50cnVzdGVk…", "url": "https://lavande.lanro.eu/updates/Lavande.apk" }
}
```

Sans cet APK, la release reste valable pour le bureau : le script avertit
bruyamment et n'écrit aucune entrée `android`.

## Publier une release

1. Rédiger la nouvelle section en haut de `CHANGELOG.md` en suivant le format strict
   de [`PATCHNOTES.md`](./PATCHNOTES.md) (4 catégories autorisées : `Nouveautés`,
   `Améliorations`, `Correctifs`, `Sécurité` ; une puce `- **Titre** — Explication`
   par tâche), puis valider :

   ```bash
   node scripts/changelog.mjs --check --version <version>
   ```

2. Incrémenter la version dans `src-tauri/tauri.conf.json` (le manifeste la
   reprend) et `package.json`.
3. Construire les paquets : `npx tauri build --bundles rpm,appimage`.
   Le verrou distribution n'est pas à poser : `beforeBuildCommand` pointe sur
   `npm run build:distribution` (`VITE_DISTRIBUTION=1`), donc les fixtures de
   maquette et l'aperçu n'entrent dans aucun paquet. `node
   scripts/release-updater.mjs --build` fait le même build et exporte la variable
   explicitement ; sans `--build`, le script avertit si les binaires réutilisés
   ne l'ont pas. L'AppImage demande `linuxdeploy`/`appimagetool`, téléchargés par
   le bundler.

   Le RPM se construit dans le conteneur local `lavande-rpm-builder` (Debian bookworm,
   node 22, rust, `libwebkit2gtk-4.1-dev`, `rpm`) : dépôt monté en `/src:ro`, copié dans
   `/work`, puis `npx tauri build --bundles rpm`. Le RPM sort dans
   `src-tauri/target/release/bundle/rpm/` (dans le conteneur :
   `/work/src-tauri/target/release/bundle/rpm/`, copié vers `/out`). `.env.production`
   est copié explicitement : il porte `VITE_OAUTH_CLIENT_ID`, sans lequel le build
   conteneur perdrait l'identifiant OAuth.

```bash
mkdir -p artifacts/rpm && docker run --rm \
  -v "$PWD":/src:ro \
  -v "$PWD/artifacts/rpm":/out \
  -v "$HOME/.cargo/registry":/root/.cargo/registry \
  -w /work lavande-rpm-builder:latest bash -lc '
set -e
mkdir -p /work /out && cd /work
cp -a /src/package.json /src/package-lock.json /src/index.html /src/tsconfig.json /src/vite.config.ts /src/vitest.config.ts /src/Cargo.toml /src/Cargo.lock /src/app-icon.svg /src/.env.production /src/CHANGELOG.md /work/
tar -C /src --exclude=target --exclude=gen --exclude=node_modules -cf - src src-tauri crates | tar -xf - -C /work
npm ci --no-audit --no-fund >/dev/null 2>&1
npx tauri build --bundles rpm
cp src-tauri/target/release/bundle/rpm/*.rpm /out/
chown $(stat -c %u /src/package.json):$(stat -c %g /src/package.json) /out/*.rpm
ls -la /out/*.rpm
'
```

   Le RPM sort **non signé** ; il se signe sur l'hôte, après le conteneur — les clés
   privées n'entrent pas dans un conteneur, et `rpmsign` ne demande que le paquet
   `rpm` :

   ```bash
   sudo apt install rpm                     # rpmsign, rpm -K
   export LAVANDE_GPG_KEY_ID=<empreinte>
   bash scripts/sign-artifacts.sh artifacts/rpm/*.rpm
   cp artifacts/rpm/*.rpm src-tauri/target/release/bundle/rpm/   # là où release-updater le cherche
   ```

   Sans `LAVANDE_GPG_KEY_ID`, le script refuse de continuer (pas de signature
   silencieuse). Création de la clé, publication de la clé publique, vérification :
   [`SIGNING.md`](./SIGNING.md).

4. Générer le manifeste et signer (les notes sont extraites et validées automatiquement depuis `CHANGELOG.md`) :

```bash
export LAVANDE_GPG_KEY_ID=<empreinte>       # clé GPG de release (RPM + AppImage)
npm run release:updater
# ou, en une fois, build + signature :
node scripts/release-updater.mjs --build
# release stricte : échoue si la clé GPG est absente
npm run release:updater -- --require-gpg
```

Le script (`scripts/release-updater.mjs`) :

- lit la version de `src-tauri/tauri.conf.json` ;
- vérifie que `plugins.updater.pubkey` correspond bien à
  `.tauri/lavande-updater.key.pub` (sinon les mises à jour seraient rejetées) ;
- prend `src-tauri/target/release/bundle/rpm/*.rpm`,
  `src-tauri/target/release/bundle/deb/*.deb` et
  `src-tauri/target/release/bundle/appimage/*.AppImage` (publiée directement en `.AppImage`
  exécutable : `tauri-plugin-updater` v2 supporte le binaire ELF directement, sans `.tar.gz`) ;
- signe chaque paquet avec `tauri signer sign --app-version <version>`
  (la version signée est vérifiée à l'installation) ;
- si `LAVANDE_GPG_KEY_ID` est défini, signe d'abord le `.rpm` (`rpmsign --addsign`, via
  `scripts/sign-artifacts.sh`), le `.deb` et le `.AppImage` (`gpg --detach-sign` → `.asc`) :
  l'ordre est imposé, `rpmsign` réécrit le paquet et une signature minisign posée
  avant porterait sur d'autres octets. Sans la clé, avertissement explicite ;
  `--require-gpg` le transforme en échec (voir [`SIGNING.md`](./SIGNING.md)) ;
- écrit `artifacts/updater/latest.json` et copie les `.sig`.

4. Déposer dans le dossier public **tous** les fichiers listés par le script :
   `latest.json`, les paquets, leurs `.sig` et les `.asc` GPG. Ajouter
   `lavande-release.asc` (clé publique GPG) ; l'app compare sa version à `version` et
   télécharge l'entrée `linux-x86_64-rpm` / `linux-x86_64-appimage` / `linux-x86_64`.

Exemple de manifeste :

```json
{
  "version": "0.2.0",
  "notes": "Correctifs de synchronisation",
  "pub_date": "2026-11-11T19:30:27.057Z",
  "platforms": {
    "linux-x86_64-rpm": {
      "signature": "dW50cnVzdGVkIGNvbW1lbnQ6…",
      "url": "https://lavande.lanro.eu/updates/Lavande-0.2.0-1.x86_64.rpm"
    },
    "linux-x86_64-appimage": {
      "signature": "dW50cnVzdGVkIGNvbW1lbnQ6…",
      "url": "https://lavande.lanro.eu/updates/Lavande_0.2.0_amd64.AppImage.tar.gz"
    },
    "linux-x86_64": { "signature": "…", "url": "…/Lavande-0.2.0-1.x86_64.rpm" }
  }
}
```

## Côté application

- `src/lib/updater.ts` : états (`idle`, `checking`, `current`, `available`,
  `downloading`, `installing`, `error`, `unsupported`), `checkForUpdate`,
  `installAndRelaunch`, backend Tauri réel et hook `useUpdater`.
  Hors coquille Tauri (navigateur, maquette) : aucun plugin
  n'est chargé, tout répond « non pris en charge ».
- **État partagé** : la phase, la version installée et la mise à jour en attente
  vivent dans un store de module (`useSyncExternalStore`), pas dans chaque
  composant. Une seule vérification et une seule installation à la fois pour
  tous les consommateurs ; une vérification lancée depuis les réglages s'affiche
  donc dans la popup, et réciproquement.
- **Planification** : si la vérification automatique est activée, Android vérifie
  à chaque démarrage, le bureau uniquement à l'échéance ou au premier lancement.
  `lavande:updater-last-check` dans `localStorage` (ms) date le dernier succès
  sur Android et la dernière tentative sur le bureau. Android rattrape une
  échéance à la reprise de l'app et réessaie après un échec au bout de 5 minutes
  ou dès la reprise de l'app ou du réseau. Les erreurs de fond restent silencieuses.
  Un seul minuteur est partagé par tous les `useUpdater()` et s'arrête au dernier
  démontage.
- **Réglages → Mise à jour** (PC, mobile et webmail) : version installée, « Vérifier les
  mises à jour », état, barre de progression, « Installer et redémarrer », réglages de
  **Vérification automatique** (`updates` : `{ autoCheck, intervalHours }`, défauts `true` / `24`),
  et **Historique des versions** en accordéon intégré (alimenté par `CHANGELOG.md`, version installée
  dépliée par défaut, filtrable par catégorie, accessible même dans le webmail).
- **Popup** : montée au démarrage (`src/App.tsx`), elle affiche la version
  disponible et son patchnote en cartes séparées par catégorie (`Nouveautés`, `Améliorations`,
  `Correctifs`, `Sécurité`), avec « Installer la mise à jour » et
  « Plus tard » (renvoi mémorisé pour la session, par version).
- Permissions Tauri : `updater:default` + `process:default` dans
  `src-tauri/capabilities/default.json` ; plugins initialisés dans
  `src-tauri/src/lib.rs`.

## Limites connues

- **Installation RPM** : le client transmet l’identifiant de la mise à jour Tauri au code natif, jamais une commande ni un chemin. Le code natif borne le téléchargement HTTPS à 256 Mio puis le plugin vérifie la signature Minisign et la version annoncée. Un seul appel à `pkexec` transmet les octets à l’outil installé par le RPM. Ce dernier contrôle la signature RPM avec la clé Lavande embarquée, ajoute cette clé au trousseau système si nécessaire, puis lance `rpm -U`. Un refus, une annulation ou un échec ne relance pas de demande via `sudo`. Voir [Fedora 45 et NOKEY](./SIGNING.md#fedora-45--première-installation-ou-déblocage-de-nokey) pour les anciennes versions.
- **AppImage** : mise à jour en place du fichier `.AppImage` ; c'est le format
  le plus fiable pour l'auto-update Linux.
- **Android** : pas d'auto-update Tauri, mais une chaîne dédiée (voir
  [`android.md`](./android.md#mises-à-jour-apk)) : l'installation passe par la
  confirmation système de `PackageInstaller` et exige que l'APK soit signé par la
  **même clé** que l'installation existante (`~/.android/lavande-release.jks`).
- `bundle.createUpdaterArtifacts` reste `false` : un `tauri build` sans clé
  continue de fonctionner (build RPM du conteneur inclus) ; c'est le script de
  release qui signe. Si on préfère la signature automatique du bundler, passer
  l'option à `true` **et** fournir `TAURI_SIGNING_PRIVATE_KEY` à chaque build,
  sinon le build échoue.
- Aucune limite de débit ni authentification côté serveur : le manifeste est
  public, les paquets sont signés.

### Fedora Atomic / Bazzite

- **Détection.** La commande Tauri `update_host` (`src-tauri/src/lib.rs`) renvoie
  `{ immutable, bundle }` : `immutable` est la présence de `/run/ostree-booted`
  (marqueur d'un hôte ostree), `bundle` le type de paquet compilé dans le binaire
  (`tauri::utils::platform::bundle_type()`, formaté en minuscules : `rpm`, `deb`,
  `appimage`, ou `null` hors binaire empaqueté).
- **Pourquoi `rpm -U` ne peut pas aboutir.** L'installation RPM réécrit des
  fichiers sous `/usr`, monté en lecture seule sur un hôte ostree : elle échoue
  après trois invitations polkit/sudo. Quand `immutable` est vrai **et** que
  `bundle` vaut `rpm`, `tauriUpdater()` renvoie la mise à jour avec un `install()`
  qui échoue immédiatement (`OSTREE_RPM`) sans rien télécharger ; le message
  s'affiche dans la popup de mise à jour et les deux écrans de réglages, sans UI
  supplémentaire. Si la commande échoue, le flux normal reprend : la garde est
  purement additive.
- **AppImage = seule mise à jour en place.** C'est le format à installer sur ces
  systèmes : l'updater remplace le fichier `.AppImage` lui-même, sans toucher au
  système. Sous Fedora 41+, `libfuse2` n'est plus fourni : si l'AppImage refuse de
  démarrer, lancer `APPIMAGE_EXTRACT_AND_RUN=1 ./Lavande_<version>_amd64.AppImage`.
- **Voie manuelle, non automatisée.** `rpm-ostree install ./Lavande-<version>-1.x86_64.rpm`
  puis redémarrage : le paquet est intégré à la nouvelle deployment au reboot.
  L'updater ne tente aucune automatisation `rpm-ostree`.

## Ce qui manque pour activer l'auto-updater (à faire)

Le code est en place, mais **aucune mise à jour ne peut encore être distribuée**
tant que les points ci-dessous ne sont pas faits :

1. **Héberger l'endpoint.** `https://lavande.lanro.eu/updates/` n'existe pas. Choisir
   un hébergement (serveur statique HTTPS, ou releases Gitea/GitHub — voir
   « Endpoint »), y déposer les fichiers, et au besoin mettre à jour
   `plugins.updater.endpoints` dans `src-tauri/tauri.conf.json`.
2. **Sauvegarder les clés privées.** `.tauri/lavande-updater.key`, la clé GPG de release
   (`LAVANDE_GPG_KEY_ID`) et le keystore APK ne sont que sur ce poste. Les copier
   dans un gestionnaire de secrets / une sauvegarde chiffrée hors ligne — inventaire
   et procédure : [`SIGNING.md`](./SIGNING.md). Perdue, la clé de l'updater casse la
   chaîne de mise à jour (réinstallateur complet à republier).
3. **Publier une première release.** Incrémenter la version (`tauri.conf.json` +
   `package.json`, ex. 0.1.0 → 0.2.0), construire les paquets, lancer
   `npm run release:updater -- --notes "…"`, puis déposer `latest.json` + paquets +
   `.sig` sur l'endpoint. Sans une version supérieure publiée, l'app restera « à jour ».
4. **Construire l'AppImage.** L'AppImage est construite et publiée depuis la 0.2.x
   (`scripts/release.sh`, clé `linux-x86_64-appimage` dans le manifeste produit par
   `scripts/release-updater.mjs`). C'est le format le plus fiable pour l'auto-update
   Linux (mise à jour en place). Le bundler télécharge `linuxdeploy`/`appimagetool`
   (réseau requis au build).
5. **Tester le flux de bout en bout.** Vérifier avec une vraie mise à jour hébergée :
   détection → téléchargement → vérification de signature → installation →
   redémarrage. Pas encore fait.
6. **Prérequis d'installation RPM.** Le poste cible doit avoir `rpmkeys`, `pkexec` et un agent Polkit graphique. Sur système immuable, privilégier l’AppImage. Pour vérifier le chemin RPM, lancer `scripts/test-rpm-update.sh ancien.rpm nouveau.rpm` avec deux versions officielles successives. Le test construit une image Fedora 45 puis utilise un conteneur jetable sans réseau. Il reproduit `NOKEY`, refuse une clé modifiée et un RPM tronqué, puis vérifie la mise à jour et l’import. `pkexec` est exécuté en root dans le conteneur ; la fenêtre de l’agent KDE reste à tester sur poste.
7. **(Optionnel) Notification système.** La vérification part désormais au
   lancement puis à la fréquence réglée (voir « Côté application »), mais une
   mise à jour trouvée ne s'annonce que par la popup : on peut ajouter une
   notification système en complément.
