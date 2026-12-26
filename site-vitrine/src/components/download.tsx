import { ArrowDownToLine, ArrowUpRight } from "lucide-react";
import { version } from "../../package.json";
import { Brand, type BrandName } from "@/components/brand";

interface Package {
  name: string;
  brand: BrandName;
  info: string;
  format: string;
  file: string | null;
}

const recommended: Package[] = [
  {
    name: "Debian, Ubuntu, Mint",
    brand: "linux",
    info: "Linux · x86-64",
    format: ".deb",
    file: `Lavande_${version}_amd64.deb`,
  },
  {
    name: "Fedora, RHEL",
    brand: "linux",
    info: "Linux · x86-64",
    format: ".rpm",
    file: `Lavande-${version}-1.x86_64.rpm`,
  },
  {
    name: "Android",
    brand: "android",
    info: "Téléphone ou tablette · ARM64",
    format: ".apk",
    file: "Lavande.apk",
  },
];

const others: Package[] = [
  {
    name: "AppImage",
    brand: "linux",
    info: "Linux · x86-64 · à rendre exécutable",
    format: ".AppImage",
    file: `Lavande_${version}_amd64.AppImage`,
  },
  {
    name: "Windows",
    brand: "windows",
    info: "Windows 10 et 11 · x64 · peu testé",
    format: ".exe",
    file: import.meta.env.VITE_WINDOWS_AVAILABLE === "1" ? `Lavande_${version}_x64-setup.exe` : null,
  },
];

function PackageRows({ packages }: { packages: Package[] }) {
  return (
    <ul className="packages">
      {packages.map(({ name, brand, info, format, file }) => (
        <li key={format}>
          <Brand name={brand} width={30} />
          <div>
            <strong>{name}</strong>
            <small>{info}</small>
          </div>
          {file ? (
            <a href={`/updates/${file}`} download aria-label={`Télécharger ${format} pour ${name}`}>
              {format} <ArrowDownToLine />
            </a>
          ) : (
            <small>Indisponible en {version}</small>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Download() {
  return (
    <section className="wrap spread download" id="telecharger">
      <div>
        <p className="kicker">Version {version}</p>
        <h2>
          Télécharger <em>Lavande.</em>
        </h2>
        <p>
          Choisissez le paquet de votre distribution Linux ou téléchargez l’APK pour Android. Une fois
          l’application installée, ajoutez vos comptes mail habituels ou connectez-vous à votre serveur
          Lavande.
        </p>
        <div className="verification">
          <a href="/updates/lavande-release.asc">
            Clé GPG <ArrowUpRight />
          </a>
          <a href="/updates/latest.json">
            Manifeste de mise à jour <ArrowUpRight />
          </a>
        </div>
        <details className="rpm-help">
          <summary>Fedora · première installation ou erreur NOKEY</summary>
          <p>
            Téléchargez la clé GPG ci-dessus. Dans le dossier du fichier, vérifiez qu’une seule clé
            est affichée par <code>gpg --show-keys --fingerprint lavande-release.asc</code> et que son
            empreinte correspond exactement à celle de Lavande :
          </p>
          <code>AA96 E189 D444 4573 BE20 9658 94AF C143 FFA1 8D0C</code>
          <p>
            Si elle correspond, ajoutez-la au trousseau du système avec{" "}
            <code>sudo rpmkeys --import lavande-release.asc</code>, puis relancez l’installation.
          </p>
        </details>
      </div>
      <div>
        <h3>Versions recommandées</h3>
        <PackageRows packages={recommended} />
        <details>
          <summary>Autres formats · AppImage et Windows</summary>
          <PackageRows packages={others} />
        </details>
      </div>
    </section>
  );
}
