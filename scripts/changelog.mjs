#!/usr/bin/env node
/**
 * Validation et extraction des notes de version depuis `CHANGELOG.md`.
 *
 *   node scripts/changelog.mjs --check                      # valide tout CHANGELOG.md
 *   node scripts/changelog.mjs --check --version 0.9.2      # vérifie aussi la présence de 0.9.2
 *   node scripts/changelog.mjs --extract 0.9.2              # imprime le bloc prêt pour latest.json
 *
 * Utilisé par `scripts/release.sh` (avant les builds longs) et par
 * `scripts/release-updater.mjs` pour alimenter `latest.json` sans ressaisie.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_CHANGELOG_PATH = path.join(ROOT, "CHANGELOG.md");

export const ALLOWED_CATEGORIES = ["Nouveautés", "Améliorations", "Correctifs", "Sécurité"];

const HEADER_RE = /^##\s+\[(\d+\.\d+\.\d+)\]\s+—\s+(\d{4}-\d{2}-\d{2})(?:\s+—\s+(.+))?$/;
const ANY_RELEASE_HEADER_RE = /^##\s+/;
const CATEGORY_RE = /^###\s+(.+)$/;
const BULLET_RE = /^-\s+(.+)$/;
const STRUCTURED_ITEM_RE = /^\*\*(.+?)\*\*\s+—\s+(.+)$/;

const BANNED_PATTERNS = [
  { re: /\bCT\s*150\b/i, reason: "jargon d'infrastructure interne (« CT 150 »)" },
  { re: /\bSHA256\s+publics?\b/i, reason: "note de publication interne (« SHA256 publics »)" },
  { re: /\bcommit\s+`?[0-9a-f]{7,40}`?\b/i, reason: "hash de commit interne" },
  { re: /\bvitest\b/i, reason: "détail de suite de tests interne (« vitest »)" },
  { re: /\bclippy\b/i, reason: "détail d'outillage interne (« clippy »)" },
];

function stripHtmlComments(markdown) {
  return markdown.replace(/<!--[\s\S]*?-->/g, "");
}

function compareSemverDesc(a, b) {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10));
  const pb = b.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pb[i] - pa[i];
  }
  return 0;
}

export function parseAndValidateChangelog(markdown, options = {}) {
  const { targetVersion } = options;
  const cleaned = stripHtmlComments(markdown).replace(/\r\n/g, "\n");
  const lines = cleaned.split("\n");
  const errors = [];
  const releases = [];
  const seenVersions = new Set();

  let current = null;
  let currentCategory = null;

  const finalizeRelease = () => {
    if (!current) return;
    if (current.categories.length === 0) {
      errors.push(
        `v${current.version} : aucune catégorie (attendu au moins une parmi : ${ALLOWED_CATEGORIES.join(", ")})`,
      );
    }
    for (const cat of current.categories) {
      if (cat.items.length === 0) {
        errors.push(`v${current.version} › ${cat.name} : section vide`);
      }
    }
    releases.push(current);
    current = null;
    currentCategory = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const trimmed = lines[index].trim();
    if (!trimmed) continue;
    if (!current && /^#\s+/.test(trimmed)) continue;

    if (ANY_RELEASE_HEADER_RE.test(trimmed)) {
      finalizeRelease();
      const match = trimmed.match(HEADER_RE);
      if (!match) {
        errors.push(
          `ligne ${lineNumber} : en-tête de version invalide « ${trimmed} » (attendu : ## [X.Y.Z] — YYYY-MM-DD — Titre court)`,
        );
        continue;
      }
      const [, version, date, title] = match;
      if (seenVersions.has(version)) {
        errors.push(`ligne ${lineNumber} : version ${version} déclarée en double`);
      }
      seenVersions.add(version);
      if (releases.length > 0) {
        const previous = releases[releases.length - 1].version;
        if (compareSemverDesc(previous, version) >= 0) {
          errors.push(
            `ligne ${lineNumber} : ordre des versions invalide (${version} après ${previous}, attendu du plus récent au plus ancien)`,
          );
        }
      }
      current = {
        version,
        date,
        title: title?.trim() || "",
        summaryLines: [],
        categories: [],
        seenCategories: new Set(),
        lastCategoryRank: -1,
      };
      currentCategory = null;
      continue;
    }

    if (!current) {
      errors.push(`ligne ${lineNumber} : contenu hors section de version (« ${trimmed.slice(0, 60)} »)`);
      continue;
    }

    const catMatch = trimmed.match(CATEGORY_RE);
    if (catMatch) {
      const name = catMatch[1].trim();
      const rank = ALLOWED_CATEGORIES.indexOf(name);
      if (rank === -1) {
        errors.push(
          `v${current.version} (ligne ${lineNumber}) : catégorie « ${name} » non autorisée (utiliser uniquement : ${ALLOWED_CATEGORIES.join(", ")})`,
        );
      } else {
        if (current.seenCategories.has(name)) {
          errors.push(`v${current.version} (ligne ${lineNumber}) : catégorie « ${name} » en double`);
        }
        if (rank < current.lastCategoryRank) {
          errors.push(
            `v${current.version} (ligne ${lineNumber}) : catégorie « ${name} » mal ordonnée (ordre attendu : ${ALLOWED_CATEGORIES.join(" → ")})`,
          );
        }
        current.seenCategories.add(name);
        current.lastCategoryRank = rank;
      }
      currentCategory = { name, items: [] };
      current.categories.push(currentCategory);
      continue;
    }

    if (trimmed.startsWith("#")) {
      errors.push(
        `v${current.version} (ligne ${lineNumber}) : niveau de titre inattendu « ${trimmed} » (utiliser ### Catégorie)`,
      );
      continue;
    }

    const bulletMatch = trimmed.match(BULLET_RE);
    if (bulletMatch) {
      if (!currentCategory) {
        errors.push(
          `v${current.version} (ligne ${lineNumber}) : puce trouvée avant toute catégorie ### (${ALLOWED_CATEGORIES.join(", ")})`,
        );
        continue;
      }
      const body = bulletMatch[1].trim();
      const itemMatch = body.match(STRUCTURED_ITEM_RE);
      if (!itemMatch) {
        errors.push(
          `v${current.version} › ${currentCategory.name} (ligne ${lineNumber}) : puce mal formatée — attendu « - **Titre court** — Explication claire. » (reçu : « ${body.slice(0, 70)} »)`,
        );
      } else {
        const [, itemTitle, itemDesc] = itemMatch;
        if (itemTitle.trim().length < 3 || itemTitle.trim().length > 90) {
          errors.push(
            `v${current.version} › ${currentCategory.name} (ligne ${lineNumber}) : titre de puce trop court ou trop long (« ${itemTitle.trim()} »)`,
          );
        }
        if (itemDesc.trim().length < 15) {
          errors.push(
            `v${current.version} › ${currentCategory.name} (ligne ${lineNumber}) : description trop courte pour « ${itemTitle.trim()} »`,
          );
        }
      }
      for (const banned of BANNED_PATTERNS) {
        if (banned.re.test(body)) {
          errors.push(
            `v${current.version} › ${currentCategory.name} (ligne ${lineNumber}) : éviter le ${banned.reason}`,
          );
        }
      }
      currentCategory.items.push(body);
      continue;
    }

    if (!currentCategory) {
      current.summaryLines.push(trimmed);
      for (const banned of BANNED_PATTERNS) {
        if (banned.re.test(trimmed)) {
          errors.push(`v${current.version} (ligne ${lineNumber}) : résumé contient ${banned.reason}`);
        }
      }
    } else {
      errors.push(
        `v${current.version} › ${currentCategory.name} (ligne ${lineNumber}) : chaque changement doit être sur une ligne commençant par « - **Titre** — Explication »`,
      );
    }
  }

  finalizeRelease();

  if (releases.length === 0) {
    errors.push("CHANGELOG.md ne contient aucune section de version `## [X.Y.Z] — YYYY-MM-DD`.");
  }

  if (targetVersion) {
    const normalized = targetVersion.replace(/^v/i, "");
    if (!seenVersions.has(normalized)) {
      errors.push(
        `Version ${normalized} absente de CHANGELOG.md : ajoute une section « ## [${normalized}] — YYYY-MM-DD — Titre court » en haut du fichier avant de publier.`,
      );
    }
  }

  return { valid: errors.length === 0, errors, releases };
}

/** Formate le contenu d'une release prêt à être injecté dans `latest.json` (`notes`). */
export function formatReleaseNotesForManifest(release) {
  const blocks = [];
  if (release.summaryLines.length > 0) {
    blocks.push(release.summaryLines.join(" "));
  }
  for (const category of release.categories) {
    blocks.push([`### ${category.name}`, ...category.items.map((item) => `- ${item}`)].join("\n"));
  }
  return blocks.join("\n\n");
}

/** Extrait et valide les notes d'une version précise depuis `CHANGELOG.md`. */
export function extractReleaseNotes(version, changelogPath = DEFAULT_CHANGELOG_PATH) {
  const normalized = version.replace(/^v/i, "");
  if (!fs.existsSync(changelogPath)) {
    throw new Error(`CHANGELOG.md introuvable : ${changelogPath}`);
  }
  const markdown = fs.readFileSync(changelogPath, "utf8");
  const result = parseAndValidateChangelog(markdown, { targetVersion: normalized });
  if (!result.valid) {
    throw new Error(
      `CHANGELOG.md invalide pour la ${normalized} :\n  - ${result.errors.join("\n  - ")}`,
    );
  }
  const entry = result.releases.find((release) => release.version === normalized);
  if (!entry) {
    throw new Error(`Version ${normalized} introuvable dans ${changelogPath}`);
  }
  return {
    entry,
    notes: formatReleaseNotesForManifest(entry),
  };
}

// Exécution directe CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const idx = args.indexOf(`--${name}`);
    return idx === -1 ? undefined : args[idx + 1];
  };

  if (args.includes("-h") || args.includes("--help") || args.length === 0) {
    console.log(
      [
        "usage : node scripts/changelog.mjs [options]",
        "",
        "  --check                 valide l'ensemble de CHANGELOG.md",
        "  --version <X.Y.Z>       avec --check : exige que cette version existe",
        "  --extract <X.Y.Z>       valide et imprime les notes formatées pour latest.json",
        "  --file <chemin>         autre fichier changelog (défaut : CHANGELOG.md)",
      ].join("\n"),
    );
  } else {
    const file = path.resolve(ROOT, option("file") ?? "CHANGELOG.md");
    const extractVersion = option("extract");

    if (extractVersion) {
      try {
        const { notes } = extractReleaseNotes(extractVersion, file);
        process.stdout.write(`${notes}\n`);
      } catch (error) {
        console.error(`changelog : ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    } else if (args.includes("--check")) {
      if (!fs.existsSync(file)) {
        console.error(`changelog : fichier introuvable : ${file}`);
        process.exitCode = 1;
      } else {
        const markdown = fs.readFileSync(file, "utf8");
        const targetVersion = option("version");
        const result = parseAndValidateChangelog(markdown, { targetVersion });
        if (!result.valid) {
          console.error(`changelog : ${result.errors.length} erreur(s) dans ${path.relative(ROOT, file)} :`);
          for (const err of result.errors) console.error(`  - ${err}`);
          process.exitCode = 1;
        } else {
          console.log(
            `changelog : OK (${result.releases.length} versions validées${targetVersion ? `, v${targetVersion} présente` : ""})`,
          );
        }
      }
    } else {
      console.error("changelog : précisez --check ou --extract <version> (voir --help)");
      process.exitCode = 1;
    }
  }
}
