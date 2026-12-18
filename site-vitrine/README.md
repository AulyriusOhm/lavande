# Lavande · site public

Vite, React et TypeScript, quatre pages servies à la racine de `https://lavande.lanro.eu/`. Le site ne contient ni webmail ni service de mise à jour. Tout ce qui suit se lance **à la racine du dépôt** avec Node 22.

```sh
npm ci                            # outils de capture et de recette du dépôt
npm --prefix site-vitrine ci
npm --prefix site-vitrine run dev
```

## Méthode de mise à jour pour les prochains contributeurs et agents

1. Lire `AGENTS.md` à la racine et la tâche Outline. Définir ce qui change pour la personne qui installe Lavande : action, plateforme, prérequis, limites. Distinguer une fonction livrée d’un projet. Pour un travail uniquement vitrine, ne pas modifier le client, le serveur, la version de l’application ni `CHANGELOG.md`.
2. Vérifier la fonction dans la version distribuée. Pour chaque changement d’écran, se demander quelles captures refaire. Vérifier les conséquences sur les quatre pages et leurs balises `title`, description et Open Graph. Ne pas mettre un bouton vers un fichier ou un dépôt inaccessible.
3. Modifier la source indiquée ci-dessous, pas `dist/`. Écrire en français courant, vouvoyer, expliquer l’usage avant le protocole. Présenter l’IA par ses fonctions et un exemple de résultat, sans insister sur son caractère facultatif. Réserver les détails aux rubriques dépliables et aux pages dédiées. Pas de chiffres de performance invérifiables, de témoignages inventés, de promesse absolue sur les données, de CDN ou de suivi d’audience.
4. Refaire les captures concernées, exécuter la recette locale, inspecter les rendus et vérifier les liens publics si la version est déjà publiée. Documenter les écarts. Mettre à jour la tâche Outline en distinguant **préparé** et **publié**.

### Où modifier quoi ?

| Besoin | Source de vérité et fichier à modifier |
| --- | --- |
| Accroche, mode autonome et mode client-serveur | `site-vitrine/src/App.tsx`. Vérifier `docs/CLIENT_SERVER.md` et `docs/SELFHOST.md`. |
| Légendes, écrans, zoom, texte sur l’IA | `src/components/gallery.tsx` dans la vitrine. Vérifier `src/lib/llm.ts`, `src/desktop/settings.tsx` et `src/screens/settings-screen.tsx` du **client**. Ne pas confondre modèle de décision et LLM de rédaction. |
| Formats, architectures et ordre | `src/components/download.tsx` : `recommended` (DEB, RPM, APK) et `others` (AppImage, Windows moins testé). Vérifier les noms dans `scripts/release.sh` et `scripts/release-updater.mjs`. |
| Version distribuée | `site-vitrine/package.json`, synchronisé par `scripts/release.sh`. Les URL et le cache des images reprennent cette version. Pas de numéro en dur dans le JSX. |
| Notes | `CHANGELOG.md` à la racine, format `docs/PATCHNOTES.md`. L’accueil et `/notes/` lisent `src/lib/changelog.ts`. Ne pas recopier une note dans le JSX. Préserver `/notes/#vX.Y.Z`, la recherche et les quatre filtres. |
| Hébergement | `src/components/selfhost-page.tsx`, à confronter à `docs/SELFHOST.md` et `docker-compose.yml`. Le serveur nécessite les sources ; le dépôt n’est pas encore ouvert. Lors de son ouverture (#95), vérifier l’accès **sans session**, puis actualiser cette page et ajouter le lien au téléchargement. |
| Données et droits | `src/components/privacy.tsx`. Revoir stockage autonome et serveur, OAuth, fournisseurs IA et flux externes. Dater toute modification de fond. |
| Navigation et identité | `src/components/layout.tsx`, `src/styles.css`, `src/lib/theme-constants.ts`. Le thème est initialisé par `vite.config.ts` avant le rendu via `<!--theme-boot-->`. Conserver cette balise dans les quatre HTML. |

## Captures reproductibles

Prérequis : Chromium (Playwright du dépôt ou `CHROMIUM_BIN`), polices système, FFmpeg avec `libwebp` (`FFMPEG` si hors PATH). Pour un environnement minimal, `scripts/e2e/lib.mjs` accepte `PLAYWRIGHT_LD_PATH` et `FONTCONFIG_FILE`.

```sh
node scripts/capture-vitrine.mjs
# Ou, uniquement pour une vue qui change :
SHOTS_FILTER=pc-inbox,mobile-inbox node scripts/capture-vitrine.mjs
```

- Le script lance le vrai front local en mode données fictives, via `?desktop` ou `?app`, dans des contextes vierges. Ne jamais utiliser un compte ou un serveur réel. Les appels API et les requêtes distantes sont bloqués. Ne pas capturer l’écran du poste de travail.
- Les PNG de contrôle restent dans `artifacts/vitrine-shots/`. Versionner les WebP de `site-vitrine/public/shots/` pour les deux thèmes : `pc-*` en 1600 × 1000, `mobile-*` en 780 × 1688. Vérifier absence d’erreur, d’informations privées, de menus flottants involontaires et de texte tronqué par le cadrage. « Orchidée » est le thème sombre de l’application.
- Pour ajouter un écran : créer un scénario dans `PC_SHOTS` ou `MOBILE_SHOTS`, attendre un élément accessible propre à la vue, puis l’inscrire dans `views` (paire ordinateur/Android) ou `shots` (écran seul) de `gallery.tsx`. Le contrôle compare les fichiers au contenu réellement parcouru. Pour `pc-assistant`, Playwright intercepte la requête du « Prompt IA » et fournit trois propositions fictives au vrai panneau de Lavande. Garder la consigne de `gallery.tsx` en accord avec le scénario de `scripts/capture-vitrine.mjs`. Vérifier le recadrage `.assistant-example` dans `styles.css` ; la visionneuse doit toujours montrer l’écran entier.
- Ne pas réintroduire l’iframe de démonstration. La construction du site exclut l’éventuel ancien `public/demo/`. Les illustrations locales jour/nuit sont `public/valensole*.webp` et `public/soir*.webp`. Les polices Fraunces et Plus Jakarta Sans sont sous SIL OFL, licences dans `public/fonts/`.

## Recette et publication

```sh
npm run check:changelog
npm --prefix site-vitrine run build
node scripts/check-vitrine-site.mjs
npm --prefix site-vitrine audit --omit=dev --audit-level=high
# Si les paquets de cette version sont déjà publics :
CHECK_PUBLIC=1 node scripts/check-vitrine-site.mjs
```

Le contrôle sert `site-vitrine/dist/` en local, parcourt les captures, vérifie les thèmes et le clavier, les téléchargements, les ancres, les notes et les quatre pages de 320 à 1440 px. Examiner `artifacts/vitrine-site-{light,dark,mobile}.png`, puis tester les animations sans réduction de mouvement avec `npm --prefix site-vitrine run preview`. `CHECK_PUBLIC=1` compare aussi la version au manifeste public et envoie des requêtes HEAD aux paquets et à la clé GPG. Cela ne vérifie pas les signatures.

Windows : `scripts/release.sh` définit `VITE_WINDOWS_AVAILABLE=1` uniquement si l’installeur de **cette** version est dans le staging. Pour une vitrine seule, n’activer cette variable au build **et** au contrôle que si le fichier `Lavande_X.Y.Z_x64-setup.exe` est réellement publié. Sinon l’interface indique son indisponibilité, sans lien cassé.

Une publication du site seul ne nécessite **aucune release**. Après accord, sauvegarder la vitrine existante, transférer uniquement le contenu de `site-vitrine/dist/` à la racine web via Nihyl. Ne jamais supprimer la racine ni synchroniser avec `--delete` : `/updates/` est indépendant. Ne pas toucher au webmail. Vérifier ensuite les quatre pages, leurs bundles et images, les liens de téléchargement, le manifeste inchangé et les éventuels caches de `/shots/`. Le retrait de l’ancienne route `/demo/` sur le serveur est une opération distincte.
