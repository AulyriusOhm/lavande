# Guide de rédaction des notes de version (patchnotes)

> **Source unique : `CHANGELOG.md` à la racine du dépôt.**
> Ce fichier alimente automatiquement :
> 1. la **popup de mise à jour** (`latest.json` généré par `scripts/release-updater.mjs`),
> 2. l'**historique des versions** dans *Réglages → Mise à jour* (PC, mobile et webmail),
> 3. le **site vitrine** (`lavande.lanro.eu` : aperçu dans *Téléchargement* + page `/notes/`).

Ne jamais passer une phrase unique via `--notes "…"` lors d'une release : rédiger d'abord la section dans `CHANGELOG.md`, la valider, puis lancer `bash scripts/release.sh <version>` sans `--notes`.

---

## Format strict (vérifié automatiquement)

```markdown
## [0.10.0] — 2026-12-15 — Titre court résumant la version

Une phrase d'introduction (1 à 2 lignes max) qui résume l'essentiel pour l'utilisateur.

### Nouveautés
- **Titre court de la fonctionnalité** — Explication concrète de ce que l'utilisateur peut désormais faire et où cela se trouve.
- **Autre fonctionnalité distincte** — Une seule tâche par puce, toujours séparée.

### Améliorations
- **Titre court de l'amélioration** — Ce qui est plus rapide, plus clair ou plus confortable au quotidien.

### Correctifs
- **Problème visible corrigé** — Décrire le symptôme qui a disparu, pas le détail d'implémentation.

### Sécurité
- **Mesure de sécurité ou durcissement** — Ce qui est mieux protégé pour l'utilisateur.
```

---

## Règles obligatoires

1. **Ordre des versions** : la nouvelle version s'ajoute **tout en haut** de `CHANGELOG.md`, juste après le bloc de commentaire d'en-tête (ordre semver strictement décroissant).
2. **En-tête exact** : `## [X.Y.Z] — YYYY-MM-DD — Titre court` (tiret cadratin `—` entouré d'espaces).
3. **4 catégories maximum, dans cet ordre exact** :
   - `### Nouveautés` — nouvelles fonctionnalités visibles
   - `### Améliorations` — évolutions ergonomiques, visuelles ou de performance sur l'existant
   - `### Correctifs` — bugs corrigés
   - `### Sécurité` — chiffrement, authentification, durcissement, filtrage anti-phishing/exécutables
   Omettre les catégories vides. Ne jamais inventer d'autre titre de section.
4. **Une puce = une seule tâche** : ne jamais coller 3 sujets dans la même phrase séparés par des virgules ou des `+`.
5. **Format de chaque puce** : `- **Titre court (3–90 car.)** — Explication claire (≥ 15 car.).`
   - Le titre en gras sert d'accroche scannable dans les cartes de la popup et de l'historique.
   - La description après `—` explique le bénéfice concret pour l'utilisateur.
6. **Langue et ton** : français naturel, direct, orienté utilisateur final (tutoiement ou neutre, cohérent avec le reste de Lavande).
7. **À bannir absolument** :
   - hashes de commit (`commit 4c5bbd5`),
   - noms de fichiers, composants ou fonctions internes (`store.tsx`, `useLlmReady`, `ai_workers.rs`),
   - compteurs de tests ou outils CI (`Vitest 2411/2411`, `clippy -D warnings`, `tsc`),
   - notes d'infrastructure ou de déploiement (`CT 150`, `SHA256 publics`, `staging`, `index-XYZ.js`).

---

## Exemples : mauvais vs bon

**À ne pas faire** (ce qui rendait la popup illisible) :
```markdown
Disponibilité LLM serveur / Copilot, pièces jointes au transfert et fix suppression rafale (commits 4c5bbd5, 6cda89a, 2411 tests verts)
```

**À faire** :
```markdown
## [0.9.2] — 2026-12-07 — Disponibilité IA serveur et Copilot

Synchronisation en direct du statut Copilot et messages d'erreur clairs lorsque la génération IA échoue.

### Correctifs
- **Statut Copilot synchronisé en direct** — La connexion ou déconnexion Copilot met immédiatement à jour la disponibilité de l'IA sur le webmail et les clients connectés, sans écraser le fournisseur du serveur par les réglages locaux.
- **Erreurs de génération IA explicites** — Un échec lors de la génération d'une suggestion de réponse affiche désormais un message clair au lieu de rester silencieux.
```

---

## Validation et prévisualisation

Avant toute release :

```bash
# Valider l'ensemble de CHANGELOG.md
npm run check:changelog

# Valider spécifiquement la version à publier
node scripts/changelog.mjs --check --version 0.10.0

# Vérifier exactement ce qui sera injecté dans latest.json
node scripts/changelog.mjs --extract 0.10.0
```

`scripts/release.sh` exécute automatiquement `--check --version <VERSION>` dès l'étape 1 (avant la compilation Docker/Android) et interrompt la release si la section est absente ou non conforme.
